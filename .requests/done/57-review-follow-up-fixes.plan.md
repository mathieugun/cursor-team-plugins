# Plan 57. Repository URLs, sample destinations, and release retries

## Context

- Request `57-review-follow-up-fixes.md` covers the three findings in `08-sample-and-follow-ups.md` and the IPv6
  finding in `03-bugs.md`. Project workflow notes are `.claude/implement.md`. Base `3d49d02`, branch
  `request/57-review-follow-up-fixes`. The design was approved on 2026-12-10.
- Current and target version are 1.0.14. A separate release commit changes `package.json`'s version.
- Add repository and the project repository add path call `repoUrlError`. Create team repository calls the same
  validator through `newRepo.urlError` and then applies its own credential and query/fragment rules. `rawRepos`
  supplies `listRepos` with existing clone keys and origins. Both sample commands use `copySampleFiles`.

## Measured facts

- Node 24.22.1 on Windows reproduced the bare-host SCP rejection, acceptance of `\repos\team.git`, and three
  different normalized strings for the request's example IPv6 URLs. Git 2.47 for Windows invoked an echo-only
  SSH stub for `git.example.com:/srv/team.git`, `[::1]:/srv/team.git`, and `git@[::1]:/srv/team.git`. For
  `h:/srv/team.git` it chose the local transport. No network connection was needed.
- The old keys for `ssh://[::1]:22/r.git`, `ssh://[::1]/r.git`, and `[::1]:/r.git` were `r-c843db67`,
  `r-9e00cdf9`, and `r-f53231df`. Source inspection showed that `listRepos` indexes canonicalized origins for
  global clones, while pinned project clones use an isolated branch suffix. `rawRepos` reads origins for both.
- In a temporary Windows fixture, `lstatSync` reported a junction as a symbolic link. Current `copyMissing`
  copied `README.md` and `cart.js` to the junction target. Creating the junction required the unrestricted test
  shell on this machine.
- `git merge-base --is-ancestor v1.0.14 origin/main` returned 0 and the reverse returned 1 for the local remote
  tracking ref. GitHub's release API documents release asset name, state, size and digest. `gh` 2.105.0 help
  confirms pagination, download to a path, and verified-tag creation. Workflow tests use stubs for GitHub.
- Focused baseline `node scripts/test.js repos newRepo remoteErrors sample --test-reporter=dot`, extension syntax,
  Biome 2.6.9, and both existing Python suites passed. Sandboxed Python stall tests hit Windows file and process
  restrictions. The unrestricted rerun passed all 26 tests.

## Design and impact

### Repository URLs

- Recognize `[user@]host:/remote/path` with ordinary and bracketed hosts, retaining other supported SCP, scheme,
  `file://`, and explicit transport forms. Preserve Git for Windows' drive-letter interpretation. A local path
  on Windows needs an absolute drive prefix or a complete UNC root. Keep the existing validation messages for
  invalid input. Keep `newRepo.destination` from converting SCP destinations into local paths.
- In `normalizeUrl`, parse a bracketed IPv6 host as a unit in the scheme and SCP forms. Keep brackets and apply
  the current lowercasing and scheme, user, port, slash, and `.git` normalization rules. Retain the old normalizer
  for its existing compatibility purpose. Keep credential cleanup and the rest of the non-IPv6 identity rules.
- Resolve existing global clones using their normalized origin and the existing preference order. When there is
  a project branch override, prefer its canonical key. For bracketed IPv6 origins, also reuse a key with a matching
  origin and the same branch suffix if the canonical project folder is absent. Project clones must remain
  isolated from global clone selection and from pins for other branches. Keep the selected folder, lock and state
  filenames. Retain the existing sync safeguards for local changes when the configured URL spelling changes.

### Sample copy

- Pass the extension storage boundary to the copier from `copySampleFiles`. Check each directory component beneath
  storage down through the destination root and sample subdirectories. Use `lstat` for existing entries. Reject
  linked directories, including junctions, and paths blocked by non-directories. Create missing directories one
  component at a time and check the existing entry if another window wins the creation race. Check directories
  before using them for copy and preserve exclusive creation for destination files. Keep existing files and file
  links, including dangling file links. A missing source still fails without populating the destination.
- Surface refusal through the current `Team plugins: cannot copy the sample: …` path. `Try the sample catalog`
  adds no repository if copying fails. `Open the sample project` makes no open-folder request if copying fails.
  Extension storage is the boundary for directory checks. Portable Node pathname APIs do not make directory
  checks and later writes atomic against a concurrent external directory replacement.

### Release

- Move the branch and GitHub release decisions into a standard-library Python helper under `scripts/`, called by
  the tag workflow after the existing version and package steps. Fetch current `origin/main`, compare it with
  the tagged commit checked out as `HEAD`, and skip if the tag is reachable. Fast-forward behind `main` by a
  regular non-force push. Stop for divergence or Git errors before touching GitHub release assets.
- Discover the tag's release using authenticated GitHub release metadata. Honor lookup errors and handle an
  existing draft for the pushed tag, if present. Create a missing release with verified tag, generated notes
  and VSIX, or upload the VSIX to an existing release that lacks the matching filename. If completing a draft,
  publish it only after the asset is available. If an asset exists, check that it is uploaded and matches the
  packaged VSIX using size and digest (download to a temporary file to compare if the digest is absent). A malformed,
  incomplete, or mismatching same-named asset stops with an actionable error. Preserve the existing assets on
  every path. A failed upload stops the job and can be retried.
- Keep `GITHUB_TOKEN` checkout authentication and `GH_TOKEN`, and leave the Open VSX step and its two token cases
  in place. The workflow reaches Open VSX only after the GitHub asset is available. Add the Python regression
  tests to the shared checks workflow.

## Tests

- `test/repos.test.js` and `test/newRepo.test.js`: positive SCP variants on both simulated platforms, complete
  Windows paths and incomplete local paths, destination spelling, examples of equivalent and distinct IPv6
  keys, credentials and explicit transport cases. Seed old clone keys with matching origins and verify existing
  folder, lock, and state reuse for a different URL spelling, including a project pin. Verify different origins
  and project branches are excluded and existing non-IPv6 selection tests pass.
- `test/sample.test.js`: use a temporary POSIX directory symlink or a Windows junction for a target root,
  a component between storage and target, and a nested destination. The linked-to directory stays empty and the
  operation throws. Keep existing file link, ordinary retry, and missing source coverage. Extend `sample.live.js`
  to drive both refusal paths before the existing successful flow and check the error, settings, and open calls.
- Release Python tests: create real temporary local Git history and a bare remote. Stub GitHub commands. Cover
  the first release with `main` behind, an older tag with `main` ahead and the asset present, an existing release
  with no asset, and divergent history before any GitHub call. Exercise download verification without a digest,
  mismatched asset and upload error handling, and ensure the tests cannot publish to an external service.

## Keep in step

- Explain Windows repository path syntax and sample linked-directory errors in `README.md`. Update the release,
  managed clone identity, and sample sections in `docs/development.md` and the clone and filesystem rationale in
  `docs/code-shape.md`. Update the relevant layout and test entries in `AGENTS.md` within its size limit.
- The main agent owns archival of the request, plan, and resolved review findings after verification. Keep the
  wider architecture item on URL parser consolidation open where callers outside this request still differ.

## Commands

- Baseline above. After changes: `node --check extension.js`, `node scripts/test.js`,
  `biome lint --error-on-warnings extension.js lib scripts test`, `python scripts/live_check_test.py`,
  `python scripts/check_vsix_test.py`, the new release Python test, and `git diff --check`.
- Run `node scripts/live-test.js --jobs 3` in isolated Cursor. Windows may require the unrestricted shell to
  create the junction. Run `python scripts/live_check.py test --host <ssh host>` before a merge to verify Linux as well.
  No hand checks are required. The sample command outcomes are observable in isolated Cursor, and release
  decisions are reproducible without a hosted publish.

## Don't

- No changes to invite-link acceptance or hosting-service pull request behavior. No dependencies or version bump.
- Use the patch tool, keep line endings and encoding, and leave commits, archive moves, merge, tag and push to
  the main agent. A temporary bare Git remote is allowed in release tests. Never push to a hosted remote or
  publish a package as part of this verification.

## Changes after review

- The sample copier recreates a missing storage root after reading the source, preserving the prior retry behavior
  when the storage folder was removed in an open window. A fixture covers this case.
- The validator accepts a single-letter bare host with an absolute SCP path on POSIX. Git 2.47 checks for a DOS
  drive prefix on Windows, so `h:/srv/team.git` remains a drive path there. The POSIX case is based on Git's
  `url_is_local_not_ssh` and `has_dos_drive_prefix` source. Both the shared validator and Create team repository's
  destination tests cover the distinction.
- The release helper uses SHA-256 APIs available on Python 3.10, the Windows maintainer environment.
- The independent Claude review found that accepting `h:/srv/team.git` on POSIX exposed a second identity for the
  same SSH repository. Normalize it like `git@h:/srv/team.git`, with tests for deduplication and reuse of earlier
  global and project-pinned clone keys. Both new tests reproduced the error before the fix.
- The review also identified a potential retry failure if the Node version changed the compressed bytes between
  builds. The release workflow pins Node 24.22.1 and the maintainer docs describe the byte comparison before
  sending the fresh build to Open VSX.

## Final verification

- `python scripts/live_check.py test --host <ssh host>` passed on Windows and Linux with Node 24.22.1. Windows had
  844 passes and 3 platform skips, and Linux had 828 passes and 19 platform skips after the review fixes.
- `node scripts/live-test.js --jobs 3` passed all 23 scenarios in 73.4 seconds after the review fixes. The `sample` scenario
  verified both refusal messages, unchanged repository settings, no folder open, and an empty junction target.
- `python scripts/live_check_test.py`, `python scripts/check_vsix_test.py`, and `python scripts/release_test.py` passed
  17, 9, and 10 tests respectively. The release tests used local Git history and stubbed GitHub commands.
- Extension syntax, Biome 2.6.9, and `git diff --check` passed.
- Two local VSIX builds from the same tree with the pinned Node version produced identical SHA-256 digests.
