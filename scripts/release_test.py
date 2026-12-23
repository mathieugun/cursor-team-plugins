"""Exercise the release workflow against local Git history and a stubbed GitHub CLI."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from release import RELEASES, ReleaseError, publish_tag


TAG = 'v1.0.14'
ASSETS = f'{RELEASES}/21/assets'
PACKAGE = b'packaged sample'


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.remote = root / 'remote.git'
        self.work = root / 'work'
        self.work.mkdir()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        self.env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL='file')
        self.git('init', '-q', '--bare', str(self.remote))
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Release Test')
        self.git('config', 'user.email', 'release@example.test')
        self.git('remote', 'add', 'origin', str(self.remote))
        workflow = self.work / '.github' / 'workflows' / 'checks.yml'
        workflow.parent.mkdir(parents=True)
        workflow.write_text('name: Old checks\n', encoding='utf-8')
        self.git('add', '--', '.github/workflows/checks.yml')
        self.git('commit', '-qm', 'base')
        self.base = self.git('rev-parse', 'HEAD')
        self.git('push', '-q', 'origin', 'main')
        workflow.write_text('name: Checks\n', encoding='utf-8')
        self.git('commit', '-qam', 'tagged')
        self.git('tag', TAG)
        self.tagged = self.git('rev-parse', 'HEAD')
        self.vsix = root / 'extension.vsix'
        self.vsix.write_bytes(PACKAGE)
        self.calls = []
        self.releases = [[]]
        self.assets = [[]]
        self.download = PACKAGE
        self.failure = None

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.work, env=self.env, text=True).strip()

    def remote_head(self):
        return self.git('--git-dir', str(self.remote), 'rev-parse', 'refs/heads/main')

    def run_command(self, args, *, check=False, stdout=None):
        self.calls.append(args)
        if args[0] == 'git':
            self.assertIn(args[1], ('fetch', 'merge-base', 'rev-parse'), 'The release job can only read remote Git refs')
            return subprocess.run(args, cwd=self.work, env=self.env, check=check, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE)
        self.assertEqual(args[0], 'gh')
        result = subprocess.CompletedProcess(args, 0)
        if args[:len(self.failure or [])] == self.failure:
            result.returncode = 1
        elif args[1:4] == ['api', '--paginate', '--slurp']:
            self.assertEqual(stdout, subprocess.PIPE)
            self.assertEqual(len(args), 5)
            result.stdout = json.dumps({RELEASES: self.releases, ASSETS: self.assets}[args[4]]).encode()
        elif args[1:3] == ['release', 'download']:
            self.assertEqual(args[3:7], [TAG, '--pattern', self.vsix.name, '--output'])
            Path(args[7]).write_bytes(self.download)
        elif args[1:3] == ['release', 'create']:
            self.assertEqual(args[3:], [TAG, str(self.vsix), '--verify-tag', '--title', TAG, '--generate-notes'])
            self.assertEqual(self.remote_head(), self.tagged)
        elif args[1:3] == ['release', 'upload']:
            self.assertEqual(args[3:], [TAG, str(self.vsix)])
        else:
            self.assertEqual(args[1:], ['api', '--method', 'PATCH', f'{RELEASES}/21', '-F', 'draft=false', '--silent'])
        if check:
            result.check_returncode()
        return result

    def run_release(self, *, push_main_and_tag=True):
        if push_main_and_tag:
            self.git('push', '-q', '--atomic', 'origin', 'refs/heads/main', f'refs/tags/{TAG}')
        self.git('checkout', '-q', '--detach', self.tagged)
        publish_tag(TAG, self.vsix, self.run_command)

    def existing_release(self, draft=False):
        self.releases = [[{'tag_name': 'v1.0.13', 'id': 20, 'draft': False}],
                         [{'tag_name': TAG, 'id': 21, 'draft': draft}]]

    def existing_asset(self, **changes):
        self.assets = [[{'name': 'other.txt'}], [{'name': self.vsix.name, 'state': 'uploaded', 'size': len(PACKAGE),
                                                  'digest': f'sha256:{hashlib.sha256(PACKAGE).hexdigest()}', **changes}]]

    def github_actions(self):
        return [args[1:3] for args in self.calls if args[0] == 'gh' and '--paginate' not in args]

    def test_first_release_with_workflow_changes_publishes_after_maintainer_push(self):
        self.run_release()
        self.assertEqual(self.remote_head(), self.tagged)
        self.assertEqual(self.github_actions(), [['release', 'create']])

    def test_release_requires_checked_commit_on_main(self):
        self.git('push', '-q', 'origin', f'refs/tags/{TAG}')
        with self.assertRaisesRegex(ReleaseError, 'Push main from your authenticated checkout'):
            self.run_release(push_main_and_tag=False)
        self.assertEqual(self.remote_head(), self.base)
        self.assertTrue(all(args[0] == 'git' for args in self.calls))

    def test_missing_remote_tag_stops_until_tag_is_pushed(self):
        self.git('push', '-q', 'origin', 'main')
        with self.assertRaises(subprocess.CalledProcessError) as error:
            self.run_release(push_main_and_tag=False)
        self.assertEqual(error.exception.cmd, ['git', 'fetch', '--no-tags', 'origin', f'refs/tags/{TAG}'])
        self.assertTrue(all(args[0] == 'git' for args in self.calls))

        self.git('push', '-q', 'origin', f'refs/tags/{TAG}')
        self.run_release(push_main_and_tag=False)
        self.assertEqual(self.github_actions(), [['release', 'create']])

    def test_tag_at_another_commit_stops_before_touching_github(self):
        self.git('tag', '-f', TAG, self.base)
        with self.assertRaisesRegex(ReleaseError, 'points to a different commit'):
            self.run_release()
        self.assertTrue(all(args[0] == 'git' for args in self.calls))

    def test_annotated_tag_at_checked_commit_can_publish(self):
        self.git('tag', '-af', '-m', 'Release', TAG)
        self.run_release()
        self.assertEqual(self.github_actions(), [['release', 'create']])

    def test_older_tag_keeps_main_and_reuses_uploaded_asset(self):
        self.git('commit', '-qm', 'ahead', '--allow-empty')
        later = self.git('rev-parse', 'HEAD')
        self.existing_release()
        self.existing_asset()
        self.run_release()
        self.assertEqual(self.remote_head(), later)
        self.assertEqual(self.github_actions(), [])

    def test_existing_release_uploads_missing_asset_and_preserves_others(self):
        self.existing_release()
        self.assets = [[{'name': 'other.txt'}]]
        self.run_release()
        self.assertEqual(self.github_actions(), [['release', 'upload']])

    def test_divergence_stops_before_touching_github(self):
        self.git('checkout', '-qb', 'unrelated', self.base)
        self.git('commit', '-qm', 'divergent', '--allow-empty')
        divergent = self.git('rev-parse', 'HEAD')
        self.git('push', '-q', 'origin', 'HEAD:refs/heads/main')
        with self.assertRaisesRegex(ReleaseError, 'diverged'):
            self.run_release(push_main_and_tag=False)
        self.assertEqual(self.remote_head(), divergent)
        self.assertTrue(all(args[0] == 'git' for args in self.calls))

    def test_downloads_asset_when_digest_is_unavailable(self):
        self.existing_release()
        self.existing_asset(digest=None)
        self.run_release()
        self.assertEqual(self.github_actions(), [['release', 'download']])

    def test_mismatching_download_stops_release(self):
        self.existing_release()
        self.existing_asset(digest=None)
        self.download = b'x' * len(PACKAGE)
        with self.assertRaisesRegex(ReleaseError, 'digest differs'):
            self.run_release()
        self.assertEqual(self.github_actions(), [['release', 'download']])

    def test_malformed_incomplete_and_mismatching_assets_are_left_in_place(self):
        self.existing_release(draft=True)
        for changes, reason in [({'digest': 'sha256:' + '0' * 64}, 'digest differs'),
                                ({'digest': 'corrupt'}, 'malformed SHA-256'),
                                ({'size': 1}, 'reports size'), ({'state': 'starter'}, 'not fully uploaded')]:
            with self.subTest(changes=changes):
                self.existing_asset(**changes)
                with self.assertRaisesRegex(ReleaseError, reason):
                    self.run_release()
                self.assertEqual(self.github_actions(), [])

    def test_finishes_draft_only_after_uploading_its_asset(self):
        self.existing_release(draft=True)
        self.run_release()
        self.assertEqual(self.github_actions(), [['release', 'upload'], ['api', '--method']])

    def test_upload_error_leaves_draft_unpublished(self):
        self.existing_release(draft=True)
        self.failure = ['gh', 'release', 'upload']
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_release()
        self.assertEqual(self.github_actions(), [['release', 'upload']])

    def test_lookup_error_does_not_create_release(self):
        self.failure = ['gh', 'api']
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_release()
        self.assertEqual(self.github_actions(), [])

    def test_release_asset_env_is_supported_in_cli(self):
        asset = self.work / 'opencode-team-plugins-0.1.0.tgz'
        asset.write_bytes(b'tgz-data')
        env = dict(self.env, RELEASE_TAG=TAG, RELEASE_ASSET=str(asset))
        env.pop('VSIX', None)
        proc = subprocess.run(
            [os.environ.get('PYTHON', 'python3'), str(Path(__file__).with_name('release.py'))],
            cwd=self.work,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        # Fails cleanly at origin/main check rather than KeyError: 'VSIX'.
        self.assertNotEqual(proc.returncode, 0)
        self.assertNotIn("KeyError", proc.stderr)
        self.assertNotIn("'VSIX'", proc.stderr)


if __name__ == '__main__':
    unittest.main()
