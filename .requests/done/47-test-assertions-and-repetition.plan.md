# Plan: request 47, verify test outcomes and trim repeated coverage

## Context

- Repository: cursor-team-plugins (Cursor extension, plain CommonJS, no dependency). Branch
  `request/47-test-assertions-and-repetition`. Request: 47-test-assertions-and-repetition.md (read its
  **Decisions** section: they are final).
- Version stays 1.0.11: only tests, test tooling, CI and developer docs change; `extension.js` and `lib/` are not
  touched.
- Files involved:
  - `scripts/test.js` (30 lines): the suite entry point.
  - `test/helpers.js:78-81` `gitAvailable()` and its export (line 161); 129 identical skip blocks in 13 test files.
  - `test/contribute.test.js:20-37` `commitAndPush commits files and pushes them`.
  - `test/package.test.js` (unchanged), `scripts/zip.js`, `scripts/package.js` (unchanged), `.github/workflows/checks.yml`.
  - `test/materialize.test.js:757-761` (`copyRootOf is the copy root that syncCopy returns`), `1687-1823` (deferred
    initial copy test); `test/live/selection.live.js`.
  - `test/live/checks.live.js:157-171` (second override step).
  - `test/repos.test.js:607-751` (stable keys and clone-compatibility tests).
  - `test/sync.test.js:1029-1130` (two multi-process stale-lock tests).
  - `test/authoring.test.js:94-114` (`itemFile`), `152-159` (`clashError`).
  - `test/gitCheck.test.js:83-122` (four `gitCheckMessage` tests).
  - `test/remoteErrors.test.js:115-245` (`remoteResult`, the ruleset test, the merge test, the settings-name test).

## Measured facts (don't measure them again)

All on Windows 11, Node 24.22.1, Git 2.47.0.windows.1, 2026-12-07.

1. With `SKILL.md` listed in `$XDG_CONFIG_HOME/git/ignore`, `node --test --test-name-pattern="commits files and pushes"
   test/contribute.test.js` passes (`✔ commitAndPush commits files and pushes them`): the test doesn't see the skill
   missing from the pushed commit.
2. A VSIX built by `node scripts/package.js <file>` whose CRC fields were all set to 0 (central directory at +16,
   local headers at +14): Python `zipfile.ZipFile(f).testzip()` returns `'[Content_Types].xml'` (the first bad
   entry); the good file returns `None`; `scripts/zip.js` `readZip` reads all 37 entries of the zeroed file without
   error. The rewrite that worked (stdlib, from the end-of-central-directory record):
   ```python
   eocd = data.rfind(b'PK\x05\x06')
   count, size, off = struct.unpack_from('<HII', data, eocd + 10)
   p = off
   for _ in range(count):
       struct.pack_into('<I', data, p + 16, 0)              # central directory CRC
       local = struct.unpack_from('<I', data, p + 42)[0]
       struct.pack_into('<I', data, local + 14, 0)          # local header CRC
       n, m, k = struct.unpack_from('<HHH', data, p + 28)
       p += 46 + n + m + k
   ```
3. git reads `$XDG_CONFIG_HOME/git/ignore` and `$XDG_CONFIG_HOME/git/attributes` even when `GIT_CONFIG_GLOBAL` points
   at another file (`git status --porcelain --ignored` printed `!! a.md`; `git check-attr eol a.md` printed `crlf`). A
   global file with `core.excludesFile` and `core.attributesFile` set to a path that doesn't exist stops both (`?? a.md`,
   `eol: unspecified`). `GIT_CONFIG_GLOBAL` does replace `$XDG_CONFIG_HOME/git/config` (`git config user.name` exit 1).
4. The full suite passes as is, with `GIT_CONFIG_GLOBAL` set to such a file, and with `GIT_CONFIG_NOSYSTEM=1` too:
   720 tests, 718 pass, 2 skipped (filesystem cases), about 25 s each. That is also the baseline of this change.
5. Node 24: flags placed between `--test` and the file list work as expected: `--test-name-pattern=alpha` ran only
   the matching test of each file; `--test-reporter=dot` and `--experimental-test-coverage` work; an env passed to
   `spawnSync(process.execPath, ['--test', ...])` reaches the test files.
6. Live probe in the isolated Cursor (a temporary scenario, deleted): with the repository lock file written by the
   test, unticking an item defers the copy (review unregistered); changing the selection again while locked and then
   releasing the lock builds only the latest selection (one new folder in `filtered/`, with the latest selection's
   files). Ticking the whole plugin while a copy is deferred registers the plugin from the clone at once, and
   `t.idle()` returns in 0.3 s with the lock still held (so `copyRetry.pending()` is false: `testIdle` waits on it).
   The whole-plugin path equals the one `hook.registrations()['team-test:review']` gave at startup.
7. `selection.toggle(catalog, user, '<plugin>', true)` removes every item of the plugin from `enabled`/`excluded`
   (read in `lib/selection.js`): ticking the plugin row clears its exclusions.
8. The 129 `gitAvailable()` call sites are all the same three lines:
   ```js
     if (!gitAvailable()) {
       return t.skip('git is not available');
     }
   ```
9. Literal clone keys, checked with `listRepos` (platform `linux`): `https://host/o/r` -> `r-c4417432`;
   `https://github.com/org/plugins.git` -> `plugins-c335223c`; the 0.9.3 key of `https://u:p@ss@host/o/r` is
   `r-dd0c97f9` (sha8 of `ss@host/o/r`); the 0.9.3 key of `https::https://u:p@host/o/r` is `r-cc2468f0` (sha8 of
   `https/:https:/u:p@host/o/r`).
10. The callers already assert what the two removed standalone tests check: `createItem` collisions in
    `test/authoring.test.js:143-147` (`{ error: 'skills/code-review already exists' }`, rule, command); copy paths in
    `test/materialize.test.js:66` (`f.copyRoot === path.join(f.holder, 'p')`) and `:919-920` (renamed plugin,
    `copyRootOf(plugin, holder) === first.copyRoot`).
11. From the project notes, not checked again: GitHub's Windows runners use PowerShell 7 for `run:` (`&&` works there
    and in bash); the git config file syntax treats `\` as an escape inside values, so paths are written with `/`.

## Design

### 1. `scripts/test.js`: one entry point for full and focused runs

Restructure like `scripts/live-test.js`: pure functions exported, the run under `if (require.main === module)`.
Exports: `parseArgs`, `testEnv`, `gitConfigText`, `UsageError`.

- `parseArgs(argv, { cwd = process.cwd(), testDir = <repo>/test } = {})` returns `{ files, nodeArgs }`:
  - an argument that starts with `-` is a Node flag, kept in order, passed unchanged;
  - any other argument picks test files: if `path.resolve(cwd, arg)` is an existing file whose name ends with
    `.test.js`, that file; else if `arg` matches `/^[\w.-]+$/` and `<testDir>/<arg>.test.js` exists, that file; else
    throw `new UsageError(`unknown test file: ${arg} (give a file of test/, by name or path, and Node's flags as --flag=value)`)`;
  - no file argument: every `*.test.js` of `testDir`, sorted (as today); files are de-duplicated, first order kept;
  - `nodeArgs` = `['--test', <concurrency flag>, ...flags, ...files]`, where the concurrency flag is today's
    `--test-concurrency=${Math.max(os.availableParallelism() - 1, 8)}` (keep its comment) and is left out when a flag
    is `--test-concurrency` or starts with `--test-concurrency=`.
- `testEnv(base, globalConfig)` returns a copy of `base` without every variable whose name matches `/^GIT_/i`, plus
  `GIT_CONFIG_GLOBAL: globalConfig`. Comment: an outer git, Cursor's terminal (`GIT_ASKPASS`) or a hook would
  otherwise reach the tests (`GIT_DIR`, `GIT_CONFIG_*`, `GIT_SSH_COMMAND`, `GIT_AUTHOR_*`); the system config stays,
  as users and CI have it.
- `gitConfigText(dir)` returns exactly
  `[core]\n\texcludesFile = "<dir>/none"\n\tattributesFile = "<dir>/none"\n` with `<dir>` in forward slashes
  (`dir.split(path.sep).join('/')`), `none` never created. Comment: git reads `$XDG_CONFIG_HOME/git/ignore` and
  `attributes` (or `~/.config/git/...`) whatever `GIT_CONFIG_GLOBAL` says, so the test-owned config points both away;
  no identity, as on CI (the identity tests supply their own empty config).
- The run, in this order:
  1. `parseArgs(process.argv.slice(2))`; a `UsageError` prints its message and the usage line
     `usage: node scripts/test.js [<name> | <path to a .test.js file> ...] [--<node test flag>=<value> ...]` to
     stderr and exits 2.
  2. `removeOldTempDirs()` and its message, as today.
  3. `const dir = tmpDir()` (from `test/helpers.js`: its `team-plugins-` prefix lets `removeOldTempDirs` clean a
     leftover), write `path.join(dir, 'gitconfig')` with `gitConfigText(dir)`, `env = testEnv(process.env, that file)`.
  4. `spawnSync('git', ['--version'], { env, encoding: 'utf8' })`: on `error` or a non-zero status, print
     `git is required to run the tests: <error.message, or stderr trimmed>` to stderr, remove `dir`, exit 1.
  5. `spawnSync(process.execPath, nodeArgs, { stdio: 'inherit', env })`, then remove `dir` (`rmDir`, in a
     `try/finally`), exit with the child's status (`null` -> 1), as today.

### 2. Per-test git skips go

Remove the 129 skip blocks (fact 8) from the 13 test files, `gitAvailable` from `test/helpers.js` and from every
`require('./helpers')` destructuring. This is a mechanical change over many files: a short Python script in the
scratchpad may do it (regex on the exact three lines, files opened with `newline=''` so line endings are kept), then
delete the script. Where a test's `t` parameter is no longer used afterwards, drop it (`async (t) =>` ->
`async () =>`): Biome's `noUnusedFunctionParameters` warning fails the lint.

### 3. Commit test checks the pushed files

In `commitAndPush commits files and pushes them`, after the existing assertions add:

```js
assert.equal(git(['show', 'main:f.md'], f.origin), withLine(1, 'mine').trim());
assert.equal(git(['show', 'main:skills/new/SKILL.md'], f.origin), 'new');
```

(`helpers.git` trims stdout.)

### 4. Independent VSIX check (Python, stdlib)

New `scripts/check_vsix.py`, docstring first line `Checks a VSIX on its own: CRCs, XML files, manifest assets and
content types. Standard library only.` then the usage. Functions:

- `problems(path)` -> list of strings, empty when the file is good, in this order:
  1. `zipfile.ZipFile(path)` raising `zipfile.BadZipFile` -> `[f"not a ZIP file: {err}"]` and stop.
  2. duplicate entry names -> `f"duplicate entry: {name}"` each.
  3. `testzip()`: a returned name -> `f"bad CRC or data: {name}"`; an exception (`zipfile.BadZipFile`, `zlib.error`,
     `EOFError`, `OSError`) -> `f"unreadable entry data: {err}"`.
  4. `[Content_Types].xml` and `extension.vsixmanifest`: missing -> `f"missing {name}"`; else
     `xml.etree.ElementTree.fromstring(data)` raising `ParseError` -> `f"{name} is not well-formed XML: {err}"`.
  5. When the manifest parsed: every `Asset` element's `Path` attribute and the `Icon` element's text (namespace
     `http://schemas.microsoft.com/developer/vsx-schema/2011`) must name an entry -> `f"the manifest names {p}, which is not in the VSIX"`.
  6. When the content types parsed: every entry except `[Content_Types].xml` has an extension (`os.path.splitext` of
     its last path part, lowercase) listed as a `Default` element's `Extension` (lowercase; namespace
     `http://schemas.openxmlformats.org/package/2006/content-types`) -> `f"no content type for {name}"`.
- `build(dest_dir)`: runs `node scripts/package.js <dest_dir>/check.vsix` from the repository root (the script's
  parent's parent), `check=True`, and returns the path.
- `main()`: `python scripts/check_vsix.py [vsix]`; with no argument, builds into a `tempfile.TemporaryDirectory()`.
  Prints each problem on its own line and exits 1, else prints `VSIX ok: <n> entries (<path or "built from the
  working tree">)` and exits 0.

New `scripts/check_vsix_test.py` (stdlib `unittest`, style of `scripts/live_check_test.py`: docstring
`Tests of check_vsix.py. Standard library only: python scripts/check_vsix_test.py`, `sys.path.insert` then
`import check_vsix`). `setUpClass` builds one VSIX with `check_vsix.build(<temp dir>)`; each case writes a broken copy
in its own temp dir:

| case | how the copy is made | expected |
| --- | --- | --- |
| the working tree's VSIX is valid | the built file | `problems(...) == []` |
| zeroed CRCs (the ZIP writer fault) | fact 2's rewrite | a problem `"bad CRC or data: [Content_Types].xml"` |
| malformed manifest | rewrite the ZIP with `zipfile` (every entry copied, `extension.vsixmanifest` replaced by its text with the closing `</PackageManifest>` removed) | one problem starting `extension.vsixmanifest is not well-formed XML` |
| missing asset | copy without `extension/LICENSE.txt` | `"the manifest names extension/LICENSE.txt, which is not in the VSIX"` |
| unknown extension | copy plus an entry `extension/notes.yaml` | `"no content type for extension/notes.yaml"` |
| not a ZIP | a file holding `b"not a zip"` | one problem starting `not a ZIP file` |

`checks.yml`: the step `Test live_check.py` becomes `Python checks` (same `if:`, keep its comment) and runs
`py scripts/live_check_test.py && py scripts/check_vsix_test.py` with today's matrix expression for `py` (written
twice). `actions/setup-node` already runs before it.

### 5. Deferred-copy coverage: a focused unit test and two live steps

`test/materialize.test.js`: delete `deferred initial copy keeps retrying past 60 s with backoff and registers once the
lock clears` (lines 1687-1823) and put in its place:

```js
test('a deferred copy build keeps retrying past maxRetries with backoff, and a clean apply stops it', () => {
  const delays = [];
  let timer = null;
  const logs = [];
  let applies = 0;
  const retry = createCopyRetry({
    delayMs: 2000,
    maxRetries: 30,
    maxBackoffMs: 30000,
    onSync: () => assert.fail('a deferred build retries the apply, not the sync'),
    onApply: () => applies++,
    log: (m) => logs.push(m),
    setTimer: (fn, ms) => {
      delays.push(ms);
      timer = fn;
      return 1;
    },
    clearTimer: () => {
      timer = null;
    },
  });
  for (let i = 0; i < 35; i++) {
    retry.finishApply({ retry: 'another window holds the sync lock', retryApply: true });
    assert.equal(retry.pending(), true);
    const fire = timer;
    timer = null;
    fire();
  }
  assert.equal(applies, 35);
  assert.deepEqual(delays.slice(0, 30), Array(30).fill(2000));
  assert.deepEqual(delays.slice(30), [4000, 8000, 16000, 30000, 30000]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /after 30 retries \(another window holds the sync lock\): retrying with backoff/);
  // the lock is free: the apply built the copy, nothing is retried
  retry.finishApply({});
  assert.equal(retry.pending(), false);
  // a later busy apply starts again at the short delay
  retry.finishApply({ retry: 'another window holds the sync lock', retryApply: true });
  assert.equal(delays.at(-1), 2000);
  retry.stop();
});
```

Keep `intervening finishSync while a queued apply is in flight preserves backoff and one-time log` unchanged. Remove
imports that become unused (the deleted test required `../lib/registrar` inline; `syncCopyLocked`, `copyRootOf`,
`holderName` and `createCopyRetry` are still used elsewhere: check with the lint).

`test/live/selection.live.js`: keep every existing step. Keep the startup registration:
`const whole = await t.waitFor(...)` in the first step (today its value is dropped). Hoist `key`, `lockFile`,
`filteredRoot` so the new steps reuse them, and add after the existing last step (before the final `await t.idle()`,
which stays the last line):

```js
t.step('while the lock is held, the latest selection wins');
const lock = () => fs.writeFileSync(lockFile, 'held-by-live-test');
const unlock = () => fs.rmSync(lockFile, { force: true });
const filtered = (p) => p && p.includes(`${path.sep}filtered${path.sep}`);
const beforeLatest = new Set(fs.readdirSync(filteredRoot));
lock();
try {
  await hook.check('item:team-test:review/agents/reviewer.md', false);
  await t.waitFor(() => !hook.registrations()['team-test:review'], 'review unregistered while its copy is deferred');
  // in this order, so no step passes through a selection whose copy already exists (it would register at once)
  await hook.check('item:team-test:review/commands/review-pr.md', false);
  await hook.check('item:team-test:review/agents/reviewer.md', true);
  // longer than one retry (2 s): still nothing is built while the lock is held
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal(hook.registrations()['team-test:review'], undefined);
  assert.deepEqual(fs.readdirSync(filteredRoot).filter((n) => !beforeLatest.has(n)), []);
} finally {
  unlock();
}
const copy3 = await t.waitFor(() => {
  const p = hook.registrations()['team-test:review'];
  return filtered(p) && p !== copy2 ? p : null;
}, 'review registered from the latest selection');
assert.ok(fs.existsSync(path.join(copy3, 'agents', 'reviewer.md')));
assert.ok(!fs.existsSync(path.join(copy3, 'commands', 'review-pr.md')));
assert.ok(!fs.existsSync(path.join(copy3, 'rules', 'style.mdc')));
await t.idle();
assert.equal(fs.readdirSync(filteredRoot).filter((n) => !beforeLatest.has(n)).length, 1);

t.step('ticking the whole plugin drops a deferred copy');
const beforeWhole = new Set(fs.readdirSync(filteredRoot));
lock();
try {
  await hook.check('item:team-test:review/agents/reviewer.md', false);
  await t.waitFor(() => !hook.registrations()['team-test:review'], 'review unregistered while its copy is deferred');
  await hook.check('plugin:team-test:review', true);
  await t.waitFor(() => hook.registrations()['team-test:review'] === whole, 'review registered from the clone');
  // idle waits while a copy retry is pending: it returns with the lock still held
  await t.idle();
  assert.deepEqual(fs.readdirSync(filteredRoot).filter((n) => !beforeWhole.has(n)), []);
} finally {
  unlock();
}
```

(The existing lock step uses `fs.mkdirSync(path.dirname(lockFile), { recursive: true })` before its first write: keep
it there, before the new steps. Update the file's header comment: it now also covers a deferred copy while another
window holds the lock, the latest selection winning and the whole plugin dropping a deferred copy.)

### 6. `test/live/checks.live.js`: one override after the injected failure

Delete the step `commit and push anyway after the check fails` (from its `t.step` through the
`assert.equal(branchLog2.stdout, ...)` line, inside the `try`). Keep both cancellations, `push to a new branch anyway
after the check fails` and everything else. Update the header comment if it names the removed step (it doesn't today:
check).

### 7. `test/repos.test.js`: named clone-compatibility tests, literal keys

Add near the top (after the requires) a shared fixture:

```js
// one configured repository, with the paths and platform the clone-key tests share
const listOne = (url, opts = {}) =>
  listRepos({ repositories: [{ url, branch: '' }], localRepositories: [], pluginsRoot: '/p', storage: '/s', platform: 'linux', ...opts })[0];
```

`listRepos keeps stable keys for normal URLs`: use `listOne` and the literal `'plugins-c335223c'` (drop `crypto` and
`sha8`). Replace `listRepos preserves existingClones when normalized origin matches` by these tests (each the same
inputs and assertions as the block it comes from, with the keys of fact 9 written literally; `fresh.key` becomes
`'r-c4417432'`):

1. `existing clones: a credential URL and its cleaned form keep the old key` (the win32 block: keep its own
   `pluginsRoot: 'C:\\p'`, `storage: 'C:\\s'`, `platform: 'win32'` through `opts`).
2. `existing clones: a transport-prefixed URL keeps the old key`.
3. `existing clones: the canonical key wins for a clean URL, and the other clone is reported` (includes the check that
   a fresh `listOne('https://host/o/r')` has `key === 'r-c4417432'` and no `otherClones`).
4. `existing clones: the 0.9.3 key wins while the URL keeps its credentials` (`r-dd0c97f9`).
5. `existing clones: the 0.9.3 key wins while the URL keeps its transport prefix` (`r-cc2468f0`).
6. `existing clones: the legacy repo folder wins over the existing clones`.
7. `existing clones: ignored folders are never reused`.
8. `listRepos marks credential and transport variants of one URL as duplicates` (two repositories: call `listRepos`
   directly with the same paths).

### 8. `test/sync.test.js`: one worker program for the two stale-lock races

Add above the first of the two tests a helper and use it in both (the test names, the starting states and every
assertion stay):

```js
// Starts `count` node processes that race for `lock`; each holder creates `active` exclusively (a second holder at the
// same time would throw EEXIST), keeps it 80 ms, then releases. Resolves with each process's { code, out, err }.
function raceForLock(root, lock, count) { ... }
```

holding today's script text (with `syncPath`, `lock`, `active = path.join(root, 'active')`) and `runChild`. Each
test keeps its own setup (`writeDeadLock(lock)`, plus `writeDeadLock(claim0)` in the first) and its own count (4 and
6), then calls a second shared helper `assertOneHolderAtATime(results, root, lock)` with the five shared assertions
(exit code 0 and empty stderr for each, at least one `ACQUIRED`, lock gone, `leftoverLockFiles(root)` empty). The
paused-worker test (`acquireLock does not let Worker B take over ...`) is unchanged.

### 9. Remove the two standalone tests

- `test/authoring.test.js`: delete `clashError` (lines 152-159) and `clashError` from the import list.
- `test/materialize.test.js`: delete `copyRootOf is the copy root that syncCopy returns` (lines 757-761). Keep
  `copyRootOf uses the renamed folder`.

### 10. Scaffold and git-message tests: exact where the text is a contract

Rule: `level`, `reason`, `kind` and `actions` stay exact (`assert.equal` / `assert.deepEqual`). In messages, assert
with `includes` (or `startsWith` for the frontmatter) only these contract parts: the frontmatter block, a command the
user copies, a setting or file name, a URL, a host, a branch name, a version, a machine name, the server's or git's
quoted line. Drop assertions on the surrounding prose.

- `test/authoring.test.js` `itemFile`: for each of the four kinds, `assert.equal(r.rel, <today's rel>)`,
  `assert.ok(r.text.startsWith(<today's frontmatter block, through the closing "---\n">))`, and a non-empty body:
  `assert.ok(r.text.slice(<block length>).trim().length > 0)`. Keep the `"Fix: bugs"` line unchanged.
- `test/gitCheck.test.js`:
  - `git is missing`: `level` `'error'`, `actions` `['downloadGit']`; message includes `'git is not on PATH'` and
    `'2.38'`; the second call's message includes `'devbox'` and `'git.path is C:\\tools\\git.exe'`.
  - `git fails to run`: `level` `'error'`, `actions` `[]`, message includes `'fatal: x'`.
  - `git is too old`: `level` `'warning'`, `actions` `['downloadGit']`, message includes `'2.30.1'` and `'2.38'`.
  - `git is ready`: `level` `'info'`, `actions` `[]`, message includes `'2.47.0'` and `'devbox'`; without email, the
    message includes `'git config --global user.name "Your Name"'` and `'git config --global user.email "you@example.com"'`.
  - `the download page` stays as is.
- `test/remoteErrors.test.js`:
  - `remoteResult`: offline keeps `kind`, `reason`, `actions`; message includes `'h.example'` and
    `"Could not resolve host: h.example"`. `rejected`: `kind`, `actions`; message includes `'main'` and
    `'GitLab: You are not allowed to push code to protected branches on this project.'`. `refusedBranch`: `actions`;
    message includes `'team-plugins/x'` and the same GitLab line. `deniedBranch`: keep `actions`; message includes
    `'https://github.com/o/r.git'` (drop the two prose checks). `stalled`: `actions`; message includes `'h.example'` and
    `'120 s'`. The last `deepEqual` (fallback `{ kind: 'error', message: 'fb' }`) stays: `'fb'` is the caller's text.
  - `a push refused by a GitHub ruleset quotes the server, not the progress`: `reason`; message includes
    `'(error: GH013: Repository rule violations found for refs/heads/main.)'` and includes neither
    `'Enumerating objects'` nor `'Resolving deltas'`; add `assert.deepEqual(r.actions, ['pullRequest', 'showLog'])`.
  - `describeRemote with op merge ...`: `actions` as today; `rejected` message includes `'stable'`,
    `'(error: stable is protected)'` and matches `/nothing was merged in your clone/i`; `raced` includes `'stable'` and
    matches the same regex; `denied` includes `'https://h/o/r.git'` and matches it.
  - `the messages that point at a setting name teamPlugins.repositories`: `actions` as today; `denied` includes
    `'https://h/o/r.git'` and `'teamPlugins.repositories'`; `branch` includes `'nope'`, `'https://h/o/r.git'` and
    `'teamPlugins.repositories'`; `pinned` includes `'.vscode/settings.json (teamPlugins.projectRepositories)'` and
    not `'teamPlugins.repositories.'`; `missing` includes `'https://h/o/r.git'` and `'teamPlugins.repositories'`.

## Impact

- Every test file that required `gitAvailable` (13 files, list: `grep -l gitAvailable test/*.js`): import lists
  change; no behaviour change.
- Tests that set `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_NOSYSTEM`/`HOME` themselves (`test/contribute.test.js:219`,
  `test/contribute-merge.test.js:181`, `test/remote-helpers.js:25-27`, `test/newRepo.test.js:734-759`): they save and
  restore `process.env`, so they now restore the runner's test-owned value. No change.
- `test/live-test.test.js` tests `scripts/live-test.js`'s own `gitEnv`: untouched (that script has its own config).
- `scripts/live_check.py` (`test` command) runs `node scripts/test.js` with no argument on both machines: unchanged
  behaviour.
- `test/helpers.test.js` uses `gitAvailable` in three tests: their skips go too.
- Running a test file directly with `node --test test/x.test.js` still works but without the isolation; the docs
  point to `node scripts/test.js x` instead.

## Not handled

- No CI timing run (no push): local paired timings only (see Commands). The removed 129 `git --version` spawns are
  expected to save a little; the numbers go in the implementer's report, not in the docs unless they differ by more
  than a second.
- The other P3 items of 06-tests.md (`previewMarkdown`, token-cost prose, helper duplication) stay out; the review
  stays open.
- The fixture `commitAll()` SHA lookup mentioned in 45-windows-ci-time.md stays as is.
- `check_vsix.py` is not called by `scripts/live_check.py install` or by the release workflow directly (the release
  calls the shared checks, which run it).

## Tests

New `test/test-runner.test.js` (tests of `scripts/test.js`; `require('../scripts/test')` must not start a run):

| case | input | expected |
| --- | --- | --- |
| all files by default | `parseArgs([], { cwd: <repo>, testDir: <repo>/test })` | `files` = every `test/*.test.js`, sorted; `nodeArgs[0] === '--test'`, `nodeArgs[1]` starts with `--test-concurrency=`; then the files |
| a name and a flag | `parseArgs(['contribute', '--test-name-pattern=pushes'], ...)` | `files` = `[<repo>/test/contribute.test.js]`; `nodeArgs` = `['--test', <concurrency>, '--test-name-pattern=pushes', <that file>]` |
| a path, given twice | `parseArgs(['test/sync.test.js', 'sync'], { cwd: <repo>, ... })` | `files` = `[<repo>/test/sync.test.js]` (once) |
| own concurrency wins | `parseArgs(['--test-concurrency=2'], ...)` | no other `--test-concurrency` in `nodeArgs`; `'--test-concurrency=2'` present |
| unknown word | `parseArgs(['--test-reporter', 'dot'], ...)` | throws `UsageError`, message starts `unknown test file: dot` and mentions `--flag=value` |
| env cleared | `testEnv({ PATH: 'p', HOME: 'h', GIT_DIR: 'x', git_ssh_command: 'y', GIT_CONFIG_COUNT: '1', GIT_ASKPASS: 'a' }, '/g/gitconfig')` | `{ PATH: 'p', HOME: 'h', GIT_CONFIG_GLOBAL: '/g/gitconfig' }` |
| config text | `gitConfigText(path.join('C:', 'a b'))` on win32 / `'/t/a b'` elsewhere: build the input with `path.join` and compare with the forward-slash form | `'[core]\n\texcludesFile = "<fwd>/none"\n\tattributesFile = "<fwd>/none"\n'` |
| git missing | `spawnSync(process.execPath, ['scripts/test.js', 'helpers'], { cwd: <repo>, env: { ...process.env, PATH: <an empty temp dir> } })` (on Windows also set `Path` the same way, since env names are case-insensitive there: delete every key matching `/^path$/i` first, then set `PATH`) | status 1; stderr includes `git is required to run the tests`; no test output (`stdout` doesn't include `tests `) |
| the suite runs isolated | inside this test process | `process.env.GIT_CONFIG_GLOBAL` names an existing file whose text includes `excludesFile`; no key of `process.env` matches `/^GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG_COUNT|CONFIG_PARAMETERS|SSH_COMMAND|ASKPASS)$/i` |

Changed tests (see Design): `test/contribute.test.js` (commit test), `test/materialize.test.js` (deferred test
replaced, copyRootOf one-liner removed), `test/authoring.test.js`, `test/gitCheck.test.js`, `test/remoteErrors.test.js`,
`test/repos.test.js`, `test/sync.test.js`, `test/live/selection.live.js`, `test/live/checks.live.js`, every file of
Design 2. New Python tests: `scripts/check_vsix_test.py` (table in Design 4).

Expected test counts after the change: the unit suite loses the deferred test, `clashError` and the copyRootOf
one-liner (-3), gains 1 retry test, +7 repos tests (1 test split in 8) and 9 runner tests; the 2 filesystem skips stay
and no other test is skipped.

## Keep in step

- `docs/development.md`, section Tests, the **Unit tests** bullet: add that `scripts/test.js` is the only entry point
  (full and focused runs, CI and `live_check.py test`): it requires git (exits 1 with a message otherwise, so no test
  skips for a missing git), runs the files with a test-owned global git config (only `core.excludesFile` and
  `core.attributesFile`, pointed at a missing file, because git reads the XDG `ignore`/`attributes` files whatever
  `GIT_CONFIG_GLOBAL` says; no identity, as on CI; the system config stays, as users have it) and without any
  inherited `GIT_*` variable; `node scripts/test.js contribute sync --test-name-pattern=push` runs two files with a
  filter; Node's flags are given as `--flag=value`; a direct `node --test test/x.test.js` skips that setup. Add a
  short bullet on `scripts/check_vsix.py` (what it checks, why: `readZip` doesn't check CRCs, so a ZIP writer
  emitting zero CRCs passed `package.test.js`; run by CI in the Python step with `check_vsix_test.py`). Where
  development.md describes the CI steps (around line 40-46, the Python step), name both Python files.
- `AGENTS.md`:
  - Layout, `scripts/`: `test.js` (test runner: requires git, test-owned global git config, no inherited `GIT_*`
    variable, takes test file names or paths and Node's `--flag=value` flags; first removes `team-plugins-*` temp
    folders over an hour old); add `check_vsix.py` (stdlib Python, independent check of a VSIX: CRCs, XML,
    manifest assets, content types; not packaged) and `check_vsix_test.py` (its `unittest`, run by CI on Ubuntu and
    Windows). In `test/`: add `test-runner.test.js` (tests of `scripts/test.js`).
  - Commands block: `node scripts/test.js [name | path ...] [--node-test-flag=value ...]` and
    `python scripts/check_vsix_test.py` after `python scripts/live_check_test.py`.
  - `.github/workflows/checks.yml` bullet: tests on Ubuntu and Windows, lint on Ubuntu, and the Python checks.
  - Keep `AGENTS.md` under 24,000 bytes (14,231 today).
- `.requests/ideas.md`: nothing (this request was not an idea).
- No version change, no README change (nothing a Cursor user sees).

## Commands

```
node --check scripts/test.js
node scripts/test.js
node scripts/test.js test-runner contribute --test-name-pattern="commits files and pushes"
biome lint --error-on-warnings extension.js lib scripts test
python scripts/check_vsix_test.py
python scripts/check_vsix.py
python scripts/live_check_test.py
node scripts/live-test.js selection checks
```

Timing (report the numbers): run `git stash`-free paired timings: 3 runs of `node scripts/test.js` on the branch
working tree, and 3 runs at `main` (`git worktree add <scratchpad>/main-wt main`, run there, then
`git worktree remove`). Report each wall time (`date +%s` around the run, or `Measure-Command`).

By hand, the request's fault checks (report the output, revert each before going on; never commit them):

- Global ignore: create `<scratchpad>/xdg/git/ignore` holding `SKILL.md`, run
  `XDG_CONFIG_HOME=<scratchpad>/xdg node scripts/test.js contribute --test-name-pattern="commits files and pushes"`:
  it must pass (the runner's config points `core.excludesFile` away). Then run the same through plain
  `node --test --test-name-pattern="commits files and pushes" test/contribute.test.js` with that variable: it must
  fail at the new `git show main:skills/new/SKILL.md` assertion.
- Zero CRCs: in `scripts/zip.js` temporarily write `0` instead of `crc` into both headers, run
  `python scripts/check_vsix.py`: exit 1 with `bad CRC or data: [Content_Types].xml`; `node --test test/package.test.js`
  still passes (that is the gap); revert `scripts/zip.js` (`git diff scripts/zip.js` empty).
- Git missing: run the runner with a `PATH` (and `Path` on Windows) holding only an empty folder: exit 1 with
  `git is required to run the tests`.

## Hand checks

None: the unit tests, `check_vsix_test.py`, the live scenarios `selection` and `checks`, and the fault checks under
Commands show everything; nothing here is visible only in the user's Cursor.

## Don't

- No commit. No change outside the files listed here without reporting it; the request and plan files are not
  yours to edit.
- Never run `cursor --install-extension` or launch the user's own Cursor; `node scripts/live-test.js` is allowed.
- Don't change `extension.js`, `lib/` or `package.json`.
- Edit source and docs with the Edit/Write tools, not `sed -i` (it rewrites CRLF working copies with LF); the one
  mechanical script allowed is Design 2's.
- Don't add a dependency; the Python files use the standard library only.
- Leave `scripts/zip.js` unchanged at the end (the zero-CRC edit is a temporary fault check).
- Don't weaken an existing assertion beyond what Design 10 lists; don't touch other tests' wording.

## Changes after review

From the Antigravity review (2026-12-07), all small, done by the main session:

- `scripts/test.js`: `testEnv(base, globalConfig, xdgConfigHome)` also replaces `XDG_CONFIG_HOME` by a folder that is
  never created (`<dir>/xdg`): a test that supplies its own global config (the identity tests, `test/remote-helpers.js`)
  read the XDG `ignore`/`attributes` files again. Checked: with an outer `XDG_CONFIG_HOME/git/ignore` of `*.md`,
  `node scripts/test.js contribute contribute-merge` passes 31/31, while plain `node --test` fails the identity test.
- `parseArgs` refuses a value-taking Node test flag given without `=` (`give --x its value as --x=<value>`, exit 2):
  `--test-name-pattern contribute` used to take the test file's path as its pattern. The by-name lookup checks
  `isFile`; the git error says `exit code <n>` when git prints nothing.
- `scripts/check_vsix.py`: an unreadable file is a problem (`cannot read ...`), not a traceback; the manifest and
  content-types root elements are checked (a wrong namespace passed silently); an `Asset`/`Icon` without a path is
  reported; `Default Extension` is compared with or without its dot, `Override` parts and folder entries are accepted.
  Three cases added to `scripts/check_vsix_test.py` (9 in all).
- Tests: `gitCheckMessage: git is ready` asserts no `git config` advice when the name and email are set; the
  pinned-branch message must not contain `teamPlugins.repositories` at all; the isolation test checks every `GIT_*`
  name but `GIT_CONFIG_GLOBAL`, and `XDG_CONFIG_HOME`; a runner test for the bare-flag refusal (10 runner tests).
