"""Verify the checked commit and its remote tag before preparing a GitHub release."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


RELEASES = 'repos/{owner}/{repo}/releases'


class ReleaseError(Exception):
    pass


def require_commit_on_main(run):
    run(['git', 'fetch', '--no-tags', 'origin', 'refs/heads/main'], check=True)

    def is_ancestor(ancestor, descendant):
        result = run(['git', 'merge-base', '--is-ancestor', ancestor, descendant])
        if result.returncode == 1:
            return False
        result.check_returncode()
        return True

    if is_ancestor('HEAD', 'FETCH_HEAD'):
        print('The checked commit is on origin/main.')
    elif is_ancestor('FETCH_HEAD', 'HEAD'):
        raise ReleaseError('origin/main is behind the checked commit. Push main from your authenticated checkout, '
                           'then rerun this release.')
    else:
        raise ReleaseError('The checked commit and origin/main have diverged. Check the branch and tag before retrying.')


def require_tag_at_head(run, tag):
    run(['git', 'fetch', '--no-tags', 'origin', f'refs/tags/{tag}'], check=True)
    result = run(['git', 'rev-parse', 'HEAD', 'FETCH_HEAD^{commit}'], check=True, stdout=subprocess.PIPE)
    head, tagged = result.stdout.splitlines()
    if head != tagged:
        raise ReleaseError(f'Tag {tag} on origin points to a different commit than the one checked by CI.')


def find_record(run, endpoint, field, value):
    result = run(['gh', 'api', '--paginate', '--slurp', endpoint], check=True, stdout=subprocess.PIPE)
    try:
        pages = json.loads(result.stdout)
    except (ValueError, UnicodeError) as err:
        raise ReleaseError(f'Cannot read GitHub metadata for {endpoint}. Check the API response before retrying.') from err
    if not isinstance(pages, list) or not all(isinstance(page, list) for page in pages):
        raise ReleaseError(f'Unexpected GitHub metadata for {endpoint}. Check the API response before retrying.')

    matching = []
    for page in pages:
        for record in page:
            if not isinstance(record, dict) or not isinstance(record.get(field), str):
                raise ReleaseError(f'Missing {field} in GitHub metadata for {endpoint}. Check the API response before retrying.')
            if record[field] == value:
                matching.append(record)
    if len(matching) > 1:
        raise ReleaseError(f'GitHub returned multiple records for {value}. Inspect the release before retrying.')
    return matching[0] if matching else None


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_asset(run, tag, vsix, asset):
    def invalid(reason):
        return ReleaseError(f'Cannot reuse {vsix.name} on {tag}: {reason}. Inspect the asset on GitHub before retrying.')

    if asset.get('state') != 'uploaded':
        raise invalid('the asset is not fully uploaded')
    size = vsix.stat().st_size
    if type(asset.get('size')) is not int or asset['size'] != size:
        raise invalid(f'GitHub reports size {asset.get("size")!r}, but the packaged VSIX is {size} bytes')

    expected = digest(vsix)
    reported = asset.get('digest')
    if reported is None:
        with tempfile.TemporaryDirectory() as temp:
            downloaded = Path(temp) / vsix.name
            run(['gh', 'release', 'download', tag, '--pattern', vsix.name, '--output', str(downloaded)], check=True)
            actual = digest(downloaded)
    else:
        if not isinstance(reported, str) or not re.fullmatch(r'sha256:[a-fA-F0-9]{64}', reported):
            raise invalid('GitHub returned a malformed SHA-256 digest')
        actual = reported.removeprefix('sha256:').lower()
    if actual != expected:
        raise invalid('the SHA-256 digest differs from the packaged VSIX')
    print(f'Reusing {vsix.name} on {tag}.')


def publish_tag(tag, vsix, run=subprocess.run):
    require_commit_on_main(run)
    require_tag_at_head(run, tag)
    release = find_record(run, RELEASES, 'tag_name', tag)
    if release is None:
        run(['gh', 'release', 'create', tag, str(vsix), '--verify-tag', '--title', tag, '--generate-notes'], check=True)
        return

    release_id = release.get('id')
    if type(release_id) is not int or release_id <= 0 or not isinstance(release.get('draft'), bool):
        raise ReleaseError(f'Malformed GitHub release metadata for {tag}. Inspect the release before retrying.')
    endpoint = f'{RELEASES}/{release_id}'
    asset = find_record(run, f'{endpoint}/assets', 'name', vsix.name)
    if asset is None:
        run(['gh', 'release', 'upload', tag, str(vsix)], check=True)
    else:
        verify_asset(run, tag, vsix, asset)
    if release['draft']:
        run(['gh', 'api', '--method', 'PATCH', endpoint, '-F', 'draft=false', '--silent'], check=True)


if __name__ == '__main__':
    try:
        asset = Path(os.environ.get('RELEASE_ASSET') or os.environ['VSIX'])
        publish_tag(os.environ['RELEASE_TAG'], asset)
    except (KeyError, OSError, ReleaseError, subprocess.CalledProcessError) as error:
        sys.exit(f'Release failed: {error}')
