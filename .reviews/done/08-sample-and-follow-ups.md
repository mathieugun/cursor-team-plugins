# Sample catalog and review follow-ups, 2026-12-10

Reviewed `a18edcd..59aa100` on version `1.0.14`. The presets addendum in `07-full-pass.md` covers `a18edcd`.
This pass covers `56-sample-catalog.md`, repository URL validation, and release retries. The older open reviews
record their status at `59aa100`.

All three findings were fixed and verified in `57-review-follow-up-fixes.md`. Its URL fix also covers `03-bugs.md` #1.

## 1. Add repository rejects valid SSH URLs

`lib/repos.js:19` classifies `git.example.com:/srv/team.git` as a local path because the no-user SCP-style pattern
excludes a slash immediately after the colon. `repoUrlError` rejects it, and both the Add repository input box
(`extension.js:5913`) and the project repository add path (`extension.js:2777`) call that validator. The same
check accepts `\repos\team.git` on Windows because `path.win32.isAbsolute` accepts paths relative to the current
drive. The earlier `~/…` and ordinary relative-path cases from `07-full-pass.md` are now rejected.

A Node probe confirmed the rejection and the Windows acceptance. A local Git trace with a stub SSH command
confirmed Git treats `git.example.com:/srv/team.git` as an SSH destination. The probe made no network connection.

Recognize absolute paths on the remote in Git's SCP-style syntax. Require a drive or UNC share for a fully
qualified Windows local path. Coordinate bracketed host handling with `03-bugs.md` #1 and `04-architecture.md` #4.

## 2. The sample copier can write through a linked parent directory

`lib/sample.js:36` checks only each destination file with `lstat`. When a destination directory is a link or
junction, a missing sample file under that directory still reaches `mkdirSync` and `copyFileSync` through the
link. For example, restoring a missing `cart.js` under a linked sample project folder creates the file in the
linked folder. Both sample commands use this copier. The existing test in `test/sample.test.js:51` covers a
dangling link at the destination file itself.

Verified by tracing the two sample commands through `copySampleFiles` and `copyMissing`. Check the destination
root and directory components before creating or copying files. Extend coverage to a linked parent directory
and assert the linked folder stays untouched.

## 3. A release retry can stop before Open VSX and remove a working download

The change for `07-full-pass.md` #2 lets a rerun proceed past an existing GitHub release. Two failure paths remain
in `.github/workflows/release.yml:43`.

- If `main` advances after the first publish attempt, rerunning the older tag fails at the initial push because
  it would move `main` backwards. The run stops before Open VSX even though `main` already contains the tag.
- If the rerun reaches `gh release upload --clobber`, the CLI deletes the existing VSIX before uploading its
  replacement. An upload failure can leave the GitHub release without a VSIX.

Verified from the workflow order, the tag's ancestry, and local `gh release upload --help`. The `v1.0.14` tag
points to `bbb1728`, two commits before `59aa100` and before the retry change. Skip the branch update when the
tagged commit is already reachable from `main`. Keep an existing valid asset and upload only when it is missing.

## Verification

- Windows Node suite passed with 832 passes and 3 skips. Both Python suites passed with 26 tests in total.
  Syntax, Biome, and diff checks passed. The first sandboxed runs hit process and filesystem restrictions,
  and the full Windows results came from reruns outside the sandbox.
- The isolated Cursor `sample`, `selection`, and `walkthrough` scenarios passed. The sample scenario checks
  registration, keeping an edited file, restoring a missing file, opening the project through the UI seam, and
  removal. This pass did not exercise the actual new window, README auto-open, or the agent's use of the skill.
- Linux and a hosted release retry were outside the verification for this pass.
