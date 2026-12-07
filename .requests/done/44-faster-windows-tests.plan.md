# Plan 44: faster unit tests on Windows

## Context

- Repository: cursor-team-plugins (plain JavaScript, CommonJS, `node:test`, no dependency). Request:
  44-faster-windows-tests.md (read it first, including its **Decisions** section).
- Version: stays 1.0.10 (test-only change, no release).
- Branch: `request/44-faster-windows-tests` (already created and checked out).
- Files involved:
  - `test/helpers.js` (60 lines): `tmpDir()` (`fs.mkdtempSync(path.join(os.tmpdir(), 'team-plugins-'))`), `rmDir()`
    (`lib/sync.js` `removeTree`), `writeFile`, `makePlugin`, `git` (`spawnSync`), `gitAvailable`, `commitAll`,
    `IDENTITY`.
  - `test/contribute.test.js` (1063 lines, 53 tests): `makeRun` (line 25), `setup(t)` (line 31, async: bare origin,
    work clone with one commit pushed, managed clone made by `sync.syncManaged`, `core.autocrlf=false` in work and
    clone; returns `{ root, origin, work, clone, args, sargs, teamPush, run }`), `writeAfterPush` (line 297),
    `setupStable(t, { own })` (line 720: `setup` plus `stable` on the origin, a clone `other` on `stable`,
    `stablePush`, an optional commit on stable, and the managed clone switched to `stable`; returns
    `{ ...f, other, stablePush, merge, tip }`).
  - `test/sync.test.js` (1846 lines, 78 tests): `makeRun` (line 18), `makeOrigin(root, name)` (line 24),
    `setup(t)` (line 39, **synchronous**: `makeOrigin(root)` only, no clone; returns `{ root, store, origin, work, args }`),
    `pushCommit` (line 55), `refsOf` (100), `addMarker` (103), `pushDev` (110), `EIGHT` (334), `setupFiles(t)`
    (line 337, async: `setup` + a commit of `a.md`, `b.md`, `f.md` pushed + `syncManaged` clone +
    `core.autocrlf=false` in the clone, adds `f.clone` and `f.read`), `stashes` (352), `lines` (353),
    `wipMergedAndDeleted` (963), and many file-level constants used by a few tests each.
  - `docs/development.md` (Tests section, line 48) and `AGENTS.md` (Layout, the `test/` paragraph).

## Measured facts (don't measure them again)

Local Windows 11, Node 24.22.1, Git for Windows 2.47.0, 16 logical cores (`os.availableParallelism()` = 16), on
2026-12-07.

- Whole suite before: `node scripts/test.js` 78.1 s wall (`duration_ms 78124`), 691 tests, 689 pass, 2 skipped, 0 fail.
- Alone: `node --test test/contribute.test.js` 75.6 s (53 pass); `node --test test/sync.test.js` 65.0 s (77 pass).
- Per-test cost of the fixtures, from the per-test durations of those runs: contribute `setup` about 0.5 s (`commitAndPush
  is busy while the lock is held`: 0.47 s, nearly all setup), `setupStable` about 1.2 s; sync `setup` about 0.4 s (`a
  failing clone leaves nothing behind`: 0.40 s), `setupFiles` about 1.0 s.
- Prototype of the template copy on contribute's `setup` fixture (script in the scratchpad, not kept): building it took
  512 ms; `fs.cpSync(template, copy, { recursive: true })` plus the basename rewrite below took about 70 ms per copy
  (10 copies, measured while the full suite ran beside it). The fixture holds 74 files outside `objects` folders (mostly
  git's sample hooks); only 5 of them held the template's folder name: `store/repo/.git/config`,
  `store/repo/.git/logs/HEAD`, `store/repo/.git/logs/refs/heads/main`, `store/repo/.git/logs/refs/remotes/origin/HEAD`,
  `work/.git/config`. `store/state.json` holds no path
  (`{"kind":"cloned","head":"…","defaultBranch":"main","at":"…"}`).
- In the copy, after the rewrite: `git status --porcelain` in the managed clone was empty; `git remote get-url origin`
  named the copy's origin; a commit pushed from the copy's `work` was then fetched by `syncManaged` on the copy's
  clone (`updated`); the template's origin log still had only `initial`; `rmDir` removed both copy and template.
- **Trap**: in a copy, `git diff-files --name-only` (no index refresh) lists every tracked file as modified (`f.md`,
  `g.md`): the index's stat data (ctime, mtime, inode) no longer matches. Porcelain commands (`status`, `diff`, `stash`,
  `rebase`, `merge`, `checkout`, `switch`) refresh first. `grep -n "diff-index\|diff-files\|update-index" lib/*.js`
  finds nothing, so the code under test never reads the stale stat data. `preserveTimestamps` would not fix it: ctime
  changes on every copy, on Windows and Linux. A test must not call `diff-files`/`diff-index` on a copied
  repository without `git update-index --refresh` first.
- `mkdtempSync` adds exactly 6 characters: every `tmpDir()` basename is `team-plugins-` + 6 characters, so the template's
  and the copy's basenames always have the same length, and both have the same parent folder (`os.tmpdir()`).
- `node --test` runs test files in parallel, each in its own process (default isolation `process`), at most
  `os.availableParallelism() - 1` at once; the tests of one file run one after another. The CI `windows-latest` runner
  has 4 vCPU (so 3 files at once): from the request, not checked again.
- `scripts/live_check.py test` sends uncommitted and untracked files too (its docstring, line 20): new test files are
  covered before they are committed.
- From the project notes, not checked again: with Cursor's runtime on Windows, `fs.rmSync` throws EPERM on git's
  read-only object files, so removal goes through `rmDir` (`removeTree`); two repositories built the same way within
  one second get identical commit hashes.

## Design

### 1. `copyFixture(t, key, build)` in `test/helpers.js`

Add and export `copyFixture`. Behaviour, exactly:

- A module-level `Map` of templates, by key. The first call for a key creates the template folder with `tmpDir()`,
  records its path for removal, and stores (before awaiting anything) the promise of `await build(templateRoot)`. Every
  call, the first one included, awaits that promise, then:
  1. `const root = tmpDir();` and `t.after(() => rmDir(root));` (registered before the copy, so a failing copy is still
     cleaned up);
  2. `fs.cpSync(templateRoot, root, { recursive: true });` (no `preserveTimestamps`);
  3. replaces `path.basename(templateRoot)` by `path.basename(root)` in the files of `root` (below);
  4. returns `root` (a string).
- `build(root)` may be synchronous or async; its return value is ignored. It must not keep closures or paths: the
  caller computes everything from the returned root.
- A build that throws: the rejected promise stays in the map, so every later call for that key rejects with the same
  error without running `build` again (the first test reports the real failure; the others fail fast).
- Removal of the templates: the first time a template is created, register once
  `process.once('exit', () => { for (const dir of templateRoots) { try { rmDir(dir); } catch {} } })`. `exit` runs after
  a normal end, after failing tests and after an uncaught exception; `rmDir` is synchronous, as an `exit` handler needs.
- The rewrite (a private function, e.g. `renameInFiles(root, from, to)`):
  - throws `Error('copyFixture: folder names of different lengths')` if `Buffer.byteLength(from) !==
    Buffer.byteLength(to)`;
  - walks `root` recursively with `fs.readdirSync(dir, { withFileTypes: true })`, skips every directory named `objects`
    (git's compressed objects never hold a plain path), visits only regular files (`entry.isFile()`; links are not
    followed);
  - reads each file as a Buffer; if it contains `from`, overwrites every occurrence in place with `to`
    (`buf.indexOf(fromBuf, i)` in a loop, `toBuf.copy(buf, i)`) and writes the Buffer back. Same length, so binary
    files are safe. Files without an occurrence are not written.
- Doc comment above `copyFixture` (short): what it returns, that `build` runs once per process and key, that the
  template's folder name is replaced in every file outside `objects` folders (git URLs, reflogs) so no git call is made,
  that the index's stat data is stale in a copy (porcelain commands refresh; `diff-files`/`diff-index` need
  `update-index --refresh` first), and that templates are removed when the process exits.

### 2. Fixtures built through `copyFixture`

Each `setup*` keeps its name, arguments and returned object (same keys, same values, computed from the copy's root),
so test bodies don't change, except `setup(t)` -> `await setup(t)` in the sync files. The build function contains
exactly the git and file steps the old `setup*` did, with the same asserts; the closures (`teamPush`, `stablePush`,
`merge`, `tip`, `f.read`, `run`) are built after the copy, from the copy's root.

- contribute `setup(t)`: key `'setup'`. Build: everything from `fs.mkdirSync(origin)` to the
  `git(['config', 'core.autocrlf', 'false'], clone)` after `syncManaged` (it needs a `run` and the `sargs` of the
  template's root: build them inside the build from its `root` with the same helper used afterwards, e.g. a local
  `paths(root)` / `syncArgs(root, run)` function, so the two can't drift). After the copy: `run = makeRun()`, `sargs`,
  `args`, `teamPush`, the same returned object.
- contribute `setupStable(t, { own })`: keys `'stable'` and `'stable-own'` (one template each). Build: the contribute
  setup build into the same root, then the `stable` push, the `other` clone, the `stable g` commit when `own`, and the
  `syncManaged({ ...sargs, branch: 'stable' })` switch with its assert. The template does **not** reuse the `'setup'`
  template (a template built from scratch, inside the build). After the copy: the fields of `setup`'s object plus
  `other`, `stablePush`, `merge`, `tip`, as today.
- sync `setup(t)`: becomes `async`, key `'origin'`. Build: `makeOrigin(root)`. After the copy: `store`, `args` (with
  a new `makeRun()`), `origin` = `fwd(path.join(root, 'origin.git'))`, `work` = `path.join(root, 'origin-work')`, the
  same returned object `{ root, store, origin, work, args }`. Every caller becomes `await setup(t)`, including
  `setupFiles` and `wipMergedAndDeleted`.
- sync `setupFiles(t)`: key `'files'`. Build: `makeOrigin(root)`, the `files` commit and push, `syncManaged` (expects
  `cloned`), `core.autocrlf=false` in the clone. After the copy: the `setup` object of the copy's root plus `clone` and
  `read`, as today. It does not call `setup(t)` (that would make a second copy).
- Unchanged: `makeOrigin(f.root, 'other')` calls inside tests, `wipMergedAndDeleted` (beyond `await setup(t)`), every
  test that builds its own repositories, and `test/updates.test.js`, `test/newRepo.test.js`, `test/remote.test.js`.
- A sync test whose subject is the first clone still clones for real: the `'origin'` template holds no clone.

### 3. Split the two big files

Moved tests keep their name, body and order (only `setup(t)` -> `await setup(t)` changes). Shared code goes to a
helper module; a helper or constant used by one file only moves with its tests into that file; one used by two or
more files goes to the helper module. Each file then requires only what it uses (Biome flags unused imports and
variables).

- `test/contribute-helpers.js` (new, not a `*.test.js`): `fwd`, `EIGHT`, `withLine`, `OPTS`, `makeRun`, `setup`, and
  whatever else ends up shared by the rule above. CommonJS `module.exports = { ... }`.
- `test/contribute-merge.test.js` (new): every test whose name starts with `mergeDefault` (today lines 747-1063),
  with `setupStable` and its comment.
- `test/contribute-branch.test.js` (new): every test whose name starts with `createBranch`, the `for` loop of
  `a failed follow (${what}) leaves the clone for the next sync` with its comment, `a push refused on main goes through
  Push to a new branch`, `a second Commit and push after a squash merge keeps the pushed commits from blocking the
  switch`, and `writeAfterPush` with its comment.
- `test/contribute.test.js` keeps the rest: the `commitAndPush …` tests, `nothing to push on a clean clone`, `a push and
  a fetch that fail never leak the credentials of the URL`, `defaultBranchName`, `a failing status is an error, not
  "nothing"`, `branchNameError accepts what git accepts and prints back unchanged`.
- `test/sync-helpers.js` (new): `fwd`, `OPTS`, `makeRun`, `makeOrigin`, `setup`, `pushCommit`, and whatever else ends
  up shared (likely `refsOf`, `pushDev`, `EIGHT`).
- `test/sync-files.test.js` (new): the tests that call `setupFiles` (today the tests starting at lines 355, 370, 383,
  402, 418, 435, 448, 462, 494, 530, 635, 655, 679, 1114: from `a local edit survives an update of other files` to
  `sync stops before rebasing when the upstream path diff fails`, then `localChanges lists modified, untracked and
  deleted files and the unpushed commits`, `a stale index.lock no longer blocks the sync`, `discard is busy while the
  lock is held`, `a new team commit changes the conflict upstream`, `an old git is reported before an update`,
  `changedPaths lists what a push carries, once each and sorted`), with `setupFiles`, `stashes`, `lines`,
  `withGitVersion`, `MIN2_AGO` if only these use them (rule above).
- `test/sync-server.test.js` (new): every test from `a missing branch at the first clone is reported` through `the kept
  tips of dev and dev/x live side by side` (today lines 797-1112, all of them, the pure `writeState keeps the default
  branch across results that have none` included), with `wipMergedAndDeleted` and its comment.
- `test/sync.test.js` keeps the rest (lifecycle and switches, locks, `removeTree`, the credential tests, the pure tests
  outside the two ranges above, `post-rebase git diff -z …`, `writeState uses a unique temp filename …`).
- `scripts/test.js` needs no change (it passes every `test/*.test.js`; the helper modules don't match).

## Impact

- `scripts/test.js`, `scripts/live_check.py test`: pick up the new `*.test.js` files with no change.
- `biome.json` lints `test/`: the new files are linted; unused imports after the split must go.
- `test/remote.test.js`, `test/remote-helpers.js`: untouched (remote-helpers already shows the `*-helpers.js` naming).
- Commit hashes: every copy of a template has the template's commit hashes and commit times (the template was built
  earlier in the run). A test that builds a second origin from scratch (`makeOrigin(f.root, 'other')`) now gets a
  different hash from the copied origin more often than before (built in another second). If a test fails only
  because of that, stop and report it with the test name; don't change its assertions.
- `state.json` in a copy carries the template's `at` time: no test reads it as "recent" (`recentlySynced` is tested
  with literal states only).

## Not handled

- The lib's own git calls, `test/git.test.js` (timers), CI runner settings, `--test-concurrency`: out of scope
  (request).
- `teamPush`/`commitAll`/`pushCommit` stay as they are (request **Decisions**).
- The CI target (Windows Test step under 60 s) can only be measured after the change reaches GitHub; the plan records
  the local times only. Not said in the docs (a measurement, not behaviour).

## Tests

New `test/helpers.test.js` (`node:test`, skip each git case with `if (!gitAvailable()) return t.skip('git is not
available');` as the other files do):

1. **build runs once, copies are separate**: a `build` that counts its calls and makes `root/origin.git` (bare, `-b
   main`) and `root/work` (one commit, `remote add origin <fwd(origin)>`, pushed). Two `copyFixture(t, 'k1', build)`
   calls -> the count is 1; the two roots differ, both exist, neither equals the template root (record the template
   root inside `build`).
2. **paths point into the copy**: in a copy, `git remote get-url origin` in `work` ->
   `fwd(path.join(root, 'origin.git'))`; no file of the copy outside `objects` folders contains the template's basename
   (walk and check).
3. **the template is untouched**: commit and push from the copy's `work` -> `git log --format=%s main` in the copy's
   origin lists two commits; in the template's origin, one.
4. **binary-safe, same length**: a `build` that writes a file of bytes `[0, 255, ...Buffer.from(templateBasename),
   0]` (it gets the root, so it knows the basename) -> in the copy the file is `[0, 255, ...Buffer.from(copyBasename),
   0]`, same length; a file under `root/x/objects/` holding the basename is left unchanged.
5. **the copy is removed after its test**: a subtest (`await t.test('inner', async (st) => { inner = await
   copyFixture(st, 'k1', build); })`) -> after it, `fs.existsSync(inner)` is false.
6. **a failing build**: a `build` that throws `Error('boom')` under key `'bad'` -> both calls reject with `boom`, and
   `build` ran once.
7. **templates are removed at process exit, also after a failure**: two child runs with `spawnSync(process.execPath,
   ['-e', script], { encoding: 'utf8' })`. The script requires `test/helpers.js` by absolute path
   (`JSON.stringify(require.resolve('./helpers'))`), calls `copyFixture({ after() {} }, 'k', (root) => {
   console.log(root); fs.writeFileSync(path.join(root, 'a'), 'x'); })`, prints the copy root, then (a) ends normally,
   (b) `throw new Error('fail')` after printing. In both: the template root printed by `build` no longer exists after
   the child exits; the copy root still exists (its fake `t.after` did nothing): the parent removes it with `rmDir`.
   (b) exits non-zero.

Existing tests: all 691 keep passing (same count: the split moves tests, it adds none), plus the new ones. No test is
removed or changed beyond `await setup(t)` and moving.

Measure after: `node scripts/test.js` wall time (`duration_ms` at the end) and each of the six contribute/sync files
alone with `node --test test/<file>`; report the numbers.

## Keep in step

- `docs/development.md`, Tests section, the **Unit tests** bullet: add, after "only local bare git repositories, no
  network.": "Repeated git fixtures are built once per test file and copied (`copyFixture` in `test/helpers.js`): a
  template folder made by a build function the first time a key is asked for, then for each test an `fs.cpSync` copy in
  its own temporary folder, with the template's folder name replaced in every file outside git's `objects` folders
  (remote URLs, reflogs), so no git call is made; the templates are removed when the test process exits. A copy's index
  holds stale stat data: porcelain commands refresh it, `git diff-files`/`diff-index` need `git update-index --refresh`
  first. `contribute` and `sync` are split into several files (`contribute-branch`, `contribute-merge`, `sync-files`,
  `sync-server`, with `contribute-helpers.js` and `sync-helpers.js`) so `node --test` runs them in parallel: git process
  starts are about ten times slower on Windows, and the slowest file sets the suite's wall time."
- `AGENTS.md`, Layout, the `test/` bullet: change "one test file per module (`*.test.js`, `node:test`), `helpers.js` for
  fixtures." to "one test file per module (`*.test.js`, `node:test`; `contribute` and `sync` are split in three each,
  their shared code in `contribute-helpers.js` and `sync-helpers.js`), `helpers.js` for fixtures (`copyFixture`: a git
  fixture built once per file and copied for each test)." Keep the file under 24,000 bytes (13,701 now).
- `package.json` version: unchanged. README: unchanged (nothing user-visible).

## Commands

```
node --check test/helpers.js
node scripts/test.js
node --test test/helpers.test.js
node --test test/contribute.test.js
node --test test/contribute-branch.test.js
node --test test/contribute-merge.test.js
node --test test/sync.test.js
node --test test/sync-files.test.js
node --test test/sync-server.test.js
biome lint --error-on-warnings extension.js lib scripts test
```

Leftover check (Git Bash): `ls -d "$TEMP"/team-plugins-* 2>/dev/null | wc -l` before and after `node scripts/test.js`:
the count after is not higher (other runs may already have left folders; compare, don't expect zero).

## Hand checks

None: a test-only change; the unit tests show everything, and no live scenario applies (nothing in the extension
changes).

## Don't

- No commit, no push. Don't edit the request or this plan.
- No change outside: `test/helpers.js`, `test/helpers.test.js`, `test/contribute.test.js`,
  `test/contribute-branch.test.js`, `test/contribute-merge.test.js`, `test/contribute-helpers.js`, `test/sync.test.js`,
  `test/sync-files.test.js`, `test/sync-server.test.js`, `test/sync-helpers.js`, `docs/development.md`, `AGENTS.md`.
  Anything else needed: stop and report.
- Don't touch `lib/`, `extension.js`, `scripts/`, or the untracked `.codex/` folder.
- Don't change a test's assertions or names. A test that fails after the change: find out why; if the cause is the copy
  (hashes, times, stale index) rather than a bug in your code, stop and report it with the evidence.
- No dependency. Edit files with the Edit/Write tools, not `sed -i` (CRLF working copies). Never run `cursor
  --install-extension` or launch Cursor.
- Biome must pass with `--error-on-warnings` (an unused parameter is removed, or prefixed with `_` when its position is
  needed).

## Changes after review

- Leftovers of interrupted runs (user's request after the review, 2026-12-07; the exit handler can't run on Ctrl+C or a
  kill): `test/helpers.js` exports `removeOldTempDirs({ dir, maxAgeMs, now })`, which removes the folders directly in
  `dir` (default `os.tmpdir()`) named `team-plugins-` + 6 letters or digits and last modified more than `maxAgeMs`
  (default one hour) ago, through `rmDir`, skipping any it can't remove, and returns the count. `scripts/test.js` calls
  it before starting `node --test` and prints `Removed N leftover test folder(s)` when N > 0. The hour keeps the folders
  of a suite running at the same time (another worktree, `live_check.py test`). Test: `removeOldTempDirs removes only
  the old folders tmpDir made` in `test/helpers.test.js`. Docs: `docs/development.md` (Unit tests) and `AGENTS.md`
  (`scripts/`).
- Limits of `copyFixture` written down (Antigravity review, findings 1 and 3, 2026-12-07): the rewrite skips every
  folder named `objects` (a working-tree one too, and `objects/info/alternates`, which holds a path) and never follows
  or rewrites symbolic links. No fixture has any of them; `docs/development.md` and the `copyFixture` comment say to keep
  them out of fixtures. Finding 2 (Ctrl+C or a kill skips the exit handler) is handled by `removeOldTempDirs` above.
