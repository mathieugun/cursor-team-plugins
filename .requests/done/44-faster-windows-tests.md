# 44. Faster unit tests on Windows

Drafted on 2026-12-07.

## Problem

The unit test suite (`node scripts/test.js`) is about eight times slower on Windows than on Linux. In CI run
47714921515 (`v1.0.10`), the Test step took 134 s on `windows-latest` against 16 s on `ubuntu-latest`. Both runs had
691 tests. Locally on Windows, the suite takes 95 s.

The cost is in git process starts, which are about ten times slower on Windows. Tests that make no git calls run at
the same speed on both systems.

The wall time is set by the slowest test file. `node --test` runs files in parallel, but the tests inside one file run
one after another, and two files take most of the time:

| File (CI, summed test time) | Windows | Linux |
| --- | ---: | ---: |
| `test/contribute.test.js` | 125 s | 9.8 s |
| `test/sync.test.js` | 105 s | 8.6 s |
| `test/remote.test.js` | 19 s | 4.4 s |
| `test/git.test.js` (timers, same on both) | 11 s | 9.9 s |
| `test/updates.test.js` | 8 s | 0.6 s |
| `test/newRepo.test.js` | 7 s | 0.4 s |
| all files | 283 s | 35 s |

Locally, `test/contribute.test.js` takes 94 s on its own and the whole suite takes 95 s. In CI, the Windows wall time
of 134 s is that file's 125 s plus start-up.

### Where the git time goes (local Windows, Node 24, Git for Windows)

Every git spawn was timed and sorted by origin: building a test's fixture (`setup`, `setupStable`, `makeOrigin`, ...)
or the test itself (the code under test, plus the test's own `teamPush`, `pushCommit` and assertion calls).

| File | git calls | total git time | fixture building | test body: lib | test body: helpers |
| --- | ---: | ---: | ---: | ---: | ---: |
| `test/contribute.test.js` | 2,226 | 92.5 s | 47.8 s (52%) | 32.4 s | 12.3 s |
| `test/sync.test.js` | 1,504 | 75.2 s | 29.7 s (40%) | 34.4 s | 11.1 s |

A git start costs about 18 ms (`git --version`) to 30 ms (`git init`), and a push to a local bare repository about
180 ms. Every `setup()` in `test/contribute.test.js` runs the same steps: a bare origin, a work clone with one commit
pushed, a managed clone made by `syncManaged`, and `core.autocrlf` configuration calls. That is about 20 git starts and
two pushes, for exactly the same result every time.

### The template copy, measured

The fixture of `test/contribute.test.js`'s `setup()` was rebuilt ten times from scratch. It was then copied ten times
from one template with `fs.cpSync`, and the absolute paths in the copy were rewritten:

- from scratch: 562 ms per fixture
- copy and path rewrite: 48 ms per fixture (about 12 times faster)
- `rmDir` of a fixture: 12 ms

The only template files that name the template's own path are `.git/config` (the `origin` URL) in `work` and in
`store/repo`, plus the reflogs of `store/repo`. `state.json` names no path. After the rewrite, the copy's managed clone
reported a clean `git status` and fetched from its own origin.

## Desired behaviour

1. **Fixtures copied from a template.** Each test file builds a fixture once, the first time a test needs it, into a
   template folder. Every later test gets its own copy (`fs.cpSync`), with the template's root path replaced by the
   copy's root in the files that hold it, without any git call. The template folder is removed when the file's tests
   end. Each test still owns its whole fixture: no state is shared between tests.
   - Goes in `test/helpers.js` as one generic helper, with a key and a build function. Each file's `setup*`
     rebuilds its closures (`teamPush`, `stablePush`, `merge`, ...) from the copy's root.
   - First targets: `setup` and `setupStable` in `test/contribute.test.js`, and `makeOrigin`/`setup` and `setupFiles`
     in `test/sync.test.js`. Then `test/updates.test.js` (`makeRepo`), `test/newRepo.test.js` and
     `test/remote.test.js` (`makeServedRepo`), where the measurements show a gain.
   - A test whose subject is building the fixture keeps doing it from scratch. Example: the clone step of `sync
     lifecycle: clone, upToDate, updated, discard`, or anything that checks what `syncManaged` does on a first clone.
2. **The two big files no longer set the wall time.** After step 1, measure again. If one file still takes much longer
   than the rest, split `test/contribute.test.js` and `test/sync.test.js` along their existing groups (for example
   `mergeDefault`, `createBranch`, branch switching, locks), so `node --test` can run them in parallel.
   `scripts/test.js` already passes every `test/*.test.js`.
3. **Measured before and after.** The plan records the Windows CI Test step time and the local Windows suite time,
   before and after each step. Target: the Windows CI Test step under 60 s, with no slower Linux run.

## Design decisions to make

- How the rewrite finds the paths: rewrite a fixed list of files (`.git/config` of each repository in the fixture,
  plus any state file that names a path), or scan the small fixture for the template root. A fixed list fails loudly
  if a new path appears. The reflogs can stay unrewritten if nothing reads them.
- `fs.cpSync` does not keep modification times by default, so git re-checks the index on the first `git status` in a
  copy (still clean in the measurement). Decide whether `preserveTimestamps: true` is worth it and safe for the tests
  that set mtimes (`test/materialize.test.js` does not use git fixtures).
- Read-only git object files are copied read-only. `rmDir` (`removeTree`) already handles them, and the measurement
  removed copies without errors.
- Whether to also trim the test-body helpers, if it is cheap: `teamPush`/`pushCommit` cost about 12 s per big file
  through `add`, `commit`, `rev-parse` and `push`. One example is to skip `rev-parse HEAD` when its result is unused.

## Constraints

- Tests still use only local bare repositories, no network, and no new dependency.
- Same behaviour on Linux (CI and the `live_check.py test --host` run). No leftover template folders in the temp
  folder after a run, including a run that fails.
- `docs/development.md` (Tests section) and the `test/` paragraph of `AGENTS.md` describe the template helper.

## Decisions (2026-12-07)

- The copy rewrites the template folder's basename (same length as the copy's) in every file outside `objects`
  folders, rather than a fixed list of files; no `preserveTimestamps`.
- Templates for contribute's `setup`/`setupStable` and sync's `setup`/`setupFiles` only: `updates`, `newRepo` and
  `remote` show no gain worth it.
- Both big files are split into three now, without waiting for a measurement after step 1.
- The test-body helpers (`teamPush`, `commitAll`) are not trimmed.

## Out of scope

- The code under test: the lib's own git calls (about 33 s per big file locally) stay as they are.
- `test/git.test.js`, which is slow on both systems because of its timers.
- Windows Defender or other runner settings in CI.
