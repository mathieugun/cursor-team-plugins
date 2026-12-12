# 64. Architecture follow-ups: plan

## Context

- Repository: this one, branch `request/64-architecture-follow-ups` from `main` e6003d1. Request:
  64-architecture-follow-ups.md. Version stays `1.0.16` (no user-visible change; release later).
- A refactor: behaviour stays the same except part 5 (`repo-names.json` locked and atomic). Every existing test must
  pass unchanged except the ones this plan moves to another file (named below), which keep their bodies and only
  change their `require`s and the module they call.
- Files and functions involved (lines at e6003d1):
  - `lib/materialize.js`: `syncCopy` 536-1042 (decisions at 877-1024), `caseCache`/`swapCase`/`sameFile`/
    `caseInsensitive` 137-193, `writeHolderText` 385-408, `require('./sync')` line 7.
  - `lib/sync.js`: `removeTree` 20-52, lock code 54-345 (`makeLockToken`, `parseLockOwner`, `isProcessAlive`,
    `writeLockFile`, `inspectLock`, `sweepRecoveryClaims`, `acquireRecoveryClaim`, `acquireLockToken`, `acquireLock`,
    `releaseLock`, `withLock`, `withLockSync`, constants `HOSTNAME`, `MAX_RECOVERY_GEN`, `ISO_UTC`, `HEX_TOKEN`,
    `LOCK_HEARTBEAT_MS`), `removeStaleIndexLock` 284-299, `writeState` 392-422, exports 1016-1047.
  - `lib/updates.js`: `writeSeen`, `updateSeen` (~560-600), `require('./sync')` line 16.
  - `lib/share.js`: `realOf`, `skillKeyWithEntry`, `snapshotOriginal`, `expectedDestinationKey`,
    `canRemoveSharedOriginal` 234-356 (lazy `require('./newRepo')` at 243, 272, 307, 319).
  - `lib/newRepo.js`: `normalizeText`, `isText`, `keyBytes`, `byRel`, `skillFiles`, `skillLinks`, `contentKey` 203-277;
    `stillSame` 631-643 (stays), `require('./share')` line 17.
  - `lib/authoring.js` 14-41: `NAME`, `SERVER_NAME`, `NAME_RULE`, `SERVER_RULE`, `nameError`, `serverNameError`.
  - `lib/presets.js` line 8, `lib/invite.js` line 3, `lib/catalog.js` line 1005 (lazy `require('./presets')`).
  - `extension.js`: `stringList` 224, `projectSettingValues` 368, `projectOverrides` 380, `projectRepositories` 388,
    `doApply` 772-800, `rememberRepoNames` 889-919, `readProjectScope` 2399, `clearOtherProjectScopes` 2452,
    `updateAllProjectScopes` 2530, `setProjectRepositoryBranch` 3188, `clearProjectBranch` 3216, Share
    4710-4875 (`snapshotOriginal` call 4716, `canRemoveSharedOriginal` 4795, `removeOriginals` 4835), replace originals
    of Create team repository 5850-5935, `sync.removeTree` calls (4931, 5166, 5193, 5212, 5268, 5526), `sync.withLock`
    3145, `sync.withLockSync` 1797, 3744, 4420, 6309, `newRepo.skillFiles` 5147, 5246.
  - `scripts/live-test.js` 27, `scripts/make-demo.js` 13, `scripts/make-test-repo.js` 12 (`removeTree` from sync).
  - Tests: `test/sync.test.js` (lock and removeTree tests), `test/materialize.test.js` (`caseInsensitive` test at 1185),
    `test/newRepo.test.js` 111-147 (content keys), `test/share.test.js` 286-450 (P1.3 removal checks),
    `test/helpers.js` 42 (`require('../lib/sync').removeTree`).

## Measured facts (don't measure them again)

- Baseline: `node scripts/test.js --test-reporter=dot` exits 0 on this branch before any change (2026-12-12, Windows,
  Node 24).
- Require cycles in `lib/` today (script reading every `require('./x')` of `lib/*.js` and walking the graph):
  `authoring -> catalog -> presets -> authoring` (hidden by the lazy require in `catalog`) and
  `share -> newRepo -> share` (hidden by four lazy requires in `share`). No other cycle.
- `presets` takes only `nameError` and `NAME_RULE` from `authoring`; `invite` takes only `nameError`. `extension.js`
  calls `authoring.nameError` (4056, 4174, 4262, 4508, 5630) and `authoring.serverNameError` (4262, 4508).
- `share`'s four lazy requires of `newRepo` serve only `snapshotOriginal`, `skillKeyWithEntry`,
  `expectedDestinationKey` and `canRemoveSharedOriginal`; `newRepo` uses `share.suggestName`, `share.projectItems`,
  `share.shareItem`, `share.renameSkillName`.
- `repo-names.json` lies directly in the storage folder. No watcher covers the storage root: watchers are on
  `state/*.json`, `seen/*.json` and each clone's tree (`startWatchers`, extension.js 2628-2662). A lock or temporary
  file next to `repo-names.json` triggers no apply.
- `doApply` runs in the operation queue; `rememberRepoNames` is called synchronously in it today, between
  `descs = assignNames(...)` and `descs = descs.map(... formerNames ...)`.
- The four project-scope walks of `extension.js` differ in two ways that must be kept: reads
  (`projectSettingValues`, `projectRepositories`) read the workspace value first, then each folder; writes
  (`clearOtherProjectScopes`, `updateAllProjectScopes`, the branch helpers) go through the folders first, then the
  workspace. The branch helpers include the workspace scope only when `vscode.workspace.workspaceFile` is set; the
  other two writers always include it (from notes, not checked again: in a single-folder workspace both scopes are
  the same `.vscode/settings.json`). Keep both behaviours exactly.
- From the project notes, not checked again: with Cursor's runtime on Windows `fs.rmSync` throws EPERM on git's
  read-only files (why `removeTree` exists); `writeHolderText` retries a rename on EPERM/EACCES/EBUSY because an open
  target can refuse it on Windows.

## Design

Six parts. New modules are plain CommonJS under `lib/`, never require `vscode`, and each gets its own test file
(`test/<module>.test.js`). No re-export shims are left behind except the one named in part 4: callers and tests import
from the new module.

### 1. `lib/reconcile.js`: the partial-copy decisions

Pure functions over hashes (strings). In every argument `undefined` means the file is absent and, for a baseline,
that the record has no entry; `''` as a baseline means "unknown" (v1 record or no record).

```js
// The three-way decision for an ordinary file. -> { action, base }
// action: 'same' | 'toCopy' | 'toSource' | 'conflict'; base: the record's next hash (undefined: no entry)
function decideFile({ source, copy, base })
```
Rules, in this order (exactly the code at lib/materialize.js 1008-1024):
1. `source === copy` -> `{ action: 'same', base: source }`.
2. `base === ''`: `source === undefined` -> `{ 'toSource', base: copy }`; `copy === undefined` ->
   `{ 'toCopy', base: source }`; else `{ 'conflict', base: '' }`.
3. `copy === base` -> `{ 'toCopy', base: source }`.
4. `source === base` -> `{ 'toSource', base: copy }`.
5. else `{ 'conflict', base }`.

```js
// A copy file the sync leaves out (outside the selection, an outside-plugin link, a generated file whose source is
// gone): 'delete' when it is still what the last sync wrote, else 'keep'.
function decideLeftOut({ copy, base })
```
`'delete'` when `copy !== undefined && base && copy === base` (truthy base: `''` and `undefined` never delete), else
`'keep'`. Used at the three places that test this today: the outside-action branch (878), the excluded branch (898)
and the filtered-MCP branch with no source file (953).

```js
// A generated copy file (a filtered mcp.json) whose source exists: { write, keep, base }
function decideGenerated({ generated, copy, base })
```
When `copy === undefined || copy === generated || (base && copy === base)`: `{ write: copy !== generated, keep: false,
base: generated }`; else `{ write: false, keep: true, base }` (the code at 965-973).

In `syncCopy`, replace those expressions by calls; the caller keeps everything else (which rel the record uses:
`rel` for `same`, `recordRel` for the others, as today; `copyFile`/`deleteFile` calls; `actions` entries; `conflicts`;
`excludedSkipped` reasons; `generated.push`). The `toCopy`/`toSource`/`conflict` closures stay, driven by the action.
Hashes stay lazily computed only where the code computes them today (e.g. `hashFile(cFile)` only when `cFile`).
`materialize` exports nothing new. Identity checks (`ESOURCEMISMATCH`, the holder guard) stay ahead of any write.

### 2. `lib/fsUtil.js` and `lib/lock.js`

`lib/fsUtil.js` (requires only `fs`, `path`, `crypto`):
- `removeTree`: moved unchanged from `lib/sync.js`.
- `caseInsensitive` with its `caseCache`, `swapCase`, `sameFile`: moved unchanged from `lib/materialize.js`
  (the comment block too).
- `writeFileAtomic(target, text)`: new, from `writeHolderText`'s body: write `${target}.tmp-${process.pid}-<8 hex>`
  (`crypto.randomBytes(4)`) with `{ flag: 'wx' }`, rename it over `target` retrying up to 5 attempts on `EPERM`,
  `EACCES`, `EBUSY` with a 10 ms `Atomics.wait` between; on any failure remove the temporary file (`fs.rmSync(tmp,
  { force: true })`, errors ignored) and rethrow the original error. Does not create the parent folder.
- Users: `writeHolderText` becomes `try { writeFileAtomic(target, text); return true; } catch { return false; }`.
  `writeSeen` (updates) keeps its "same text: return false" check and `mkdirSync`, then calls `writeFileAtomic` (its
  temporary name changes from `.tmp-<uuid>` to `.tmp-<pid>-<hex>`: nothing reads it). `writeState` (sync) keeps its
  `mkdirSync` and its swallowed error, calling `writeFileAtomic` inside its `try`. `publishFile` (authoring) and
  `writeLockFile` keep their own code (mode/symlink handling; hard-link publication).
- `removeTree` callers switch to `require('./fsUtil')` (`../lib/fsUtil` from scripts and tests): `lib/authoring.js`,
  `lib/materialize.js`, `lib/share.js`, `lib/sync.js` (its own internal calls), `extension.js` (`sync.removeTree` ->
  `fsUtil.removeTree`), `scripts/live-test.js`, `scripts/make-demo.js`, `scripts/make-test-repo.js`,
  `test/helpers.js`. `caseInsensitive` callers: `lib/materialize.js` and `test/materialize.test.js`.

`lib/lock.js` (requires `fs`, `os`, `path`, `crypto`): the interprocess lock, moved unchanged from `lib/sync.js`:
constants, `makeLockToken`, `parseLockOwner`, `isProcessAlive`, `writeLockFile`, `inspectLock`,
`sweepRecoveryClaims`, `acquireRecoveryClaim`, `acquireLockToken`, `acquireLock`, `releaseLock`, `withLockSync`, and
`withLock` **without** the `repo`/`log` options: `withLock({ lockFile, heartbeatMs = LOCK_HEARTBEAT_MS }, fn)` (the
heartbeat and token checks as today). New:

```js
// withLock, tried `attempts` times `delayMs` apart while another process holds it.
// -> { kind: 'done', value } or { kind: 'busy' } after the last attempt.
async function withLockRetry({ lockFile, attempts = 100, delayMs = 50 }, fn)
```
Exports: `acquireLock`, `releaseLock`, `withLock`, `withLockSync`, `withLockRetry`, `LOCK_HEARTBEAT_MS`.

`lib/sync.js` keeps the Git side: `removeStaleIndexLock` and a renamed repository lock:

```js
// The lock of a checkout: withLock of lib/lock.js, then the stale index.lock of `repo` removed before fn runs.
async function withCheckoutLock({ lockFile, repo, log = () => {}, heartbeatMs }, fn)
```
Same order as today (lock acquired, heartbeat started, `removeStaleIndexLock(repo, log)` when `repo` is given, then
`fn`). Its callers: `lib/sync.js` (434, 984, 990), `lib/contribute.js` (75, 282, 516, 592, and its import at line 7),
`extension.js` 3145. `sync` no longer exports `removeTree`, `acquireLock`, `releaseLock`, `withLock`, `withLockSync`.
`updates.updateSeen` uses `lock.withLockRetry` (100 attempts, 50 ms; busy -> throws the same
`'the seen record is busy in another window'`). `materialize`'s default `withLockSync` and `extension.js`'s three
`sync.withLockSync` calls use `lock.withLockSync`. `extension.js` 1797 keeps its wrapper shape.

### 3. `lib/originals.js`: content keys and original removal

Moved unchanged (with their comments):
- From `lib/newRepo.js`: `normalizeText`, `isText`, `keyBytes`, `skillFiles`, `skillLinks`, `contentKey` (and the
  `byRel` comparator they need; `newRepo` keeps its own `byRel`/`byString` if it still uses them).
- From `lib/share.js`: `realOf`, `skillKeyWithEntry`, `snapshotOriginal`, `expectedDestinationKey`,
  `canRemoveSharedOriginal`; their lazy `require('./newRepo')` become top-level uses of the moved functions.
  `originals` requires `./share` for `renameSkillName` only.

New, the removal loop both workflows share:

```js
// Removes the entries one by one: recheck(entry) right before each removal (false -> left), then await
// remove(entry) (throws -> failed). -> { removed: [entry], left: [entry], failed: [{ entry, error }] }, input order.
async function removeOriginals(entries, { recheck, remove })
```

Requires after the move: `newRepo` requires `./originals` (and keeps `./share`); `share` requires neither
`./newRepo` nor `./originals`. `newRepo` stops exporting the six moved functions; `extension.js` 5147 and 5246 call
`originals.skillFiles`. `newRepo.stillSame` and `serverKeyIn` stay in `newRepo` (they need `canonicalJson`).

`extension.js`:
- Share: `share.snapshotOriginal` / `share.expectedDestinationKey` / `share.canRemoveSharedOriginal` ->
  `originals.*`.
- One helper replaces the duplicated delete-and-report code of both flows:
  ```js
  // Moves an original to the trash, or deletes it in a remote window (no trash there).
  async function trashOriginal(uri, src, remote) {
    await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: !remote });
    log(`${remote ? 'deleted' : 'moved to the trash'}: ${src}`);
  }
  // `Team plugins: could not delete <src>: <message>` / `... could not move <src> to the trash: <message>`
  function removeFailedMessage(src, remote, err)
  ```
  The messages are today's, character for character.
- Share's `removeOriginals(shared, pluginName, remote, checkRemovable)` keeps its prefilter, its empty-candidates
  message and its remote confirmation; its loop becomes `originals.removeOriginals(candidates, { recheck:
  checkRemovable, remove: (e) => trashOriginal(e.item.uri, e.item.src, remote) })`; each `failed` shows
  `ui.showErrorMessage(removeFailedMessage(...))`; `left` adds `entry.item.src` to its `left` list, then the final
  `leftOriginalsMessage` as today. Rename the extension's function `removeSharedOriginals` so that it doesn't shadow
  the module's name.
- Create team repository (5895-5916): split `chosen` into `files = chosen.filter((o) => o.src)` and servers. Servers
  keep today's loop (`movable` check -> `left`, else grouped `byFile`). Files go through
  `originals.removeOriginals(files, { recheck: movable, remove: (o) => trashOriginal(o.uri, o.src, remote) })`:
  `removed += r.removed.length`, `left.push(...r.left.map((o) => o.where))`, each failure
  `notify('showErrorMessage', removeFailedMessage(o.src, remote, error))`. Run the files first, then the server loop
  (servers were already removed after the loop today; `left` order may change from interleaved to files-then-servers,
  which only affects the order of names in the final message).

### 4. `lib/names.js`: name rules without dependencies

Moved from `lib/authoring.js`: `NAME`, `SERVER_NAME`, `NAME_RULE`, `SERVER_RULE`, `nameError`, `serverNameError`.
Exports `NAME_RULE`, `SERVER_RULE`, `nameError`, `serverNameError`. `authoring` requires them and keeps exporting
`NAME_RULE`, `SERVER_RULE`, `nameError`, `serverNameError` (as it does today), so `extension.js` and the
authoring tests stay as they are. `presets` and `invite` require `./names` instead of `./authoring`. `catalog`
requires `./presets` at the top (`const { parsePresets } = require('./presets');`) and the lazy require at 1005 goes.
Afterwards no `lib/` module is in a require cycle (checked by a test, below).

### 5. `repo-names.json` under a lock, written atomically

```js
// The last names of the repositories `named` holds ... (comment as today)
async function rememberRepoNames(named) {
  const file = path.join(storage, 'repo-names.json');
  const readable = (d) => catalogs.has(d.key) && fs.existsSync(d.dir);
  const compute = () => { /* read file (missing or damaged: {}), return rememberNames(memory, named, readable) */ };
  let result = null;
  try {
    fs.mkdirSync(storage, { recursive: true });
    const locked = await lock.withLockRetry({ lockFile: `${file}.lock` }, () => {
      const r = compute();
      if (r.changed) {
        fsUtil.writeFileAtomic(file, JSON.stringify(r.memory, null, 2));
      }
      return r;
    });
    if (locked.kind === 'done') {
      result = locked.value;
    } else {
      log('cannot write repo-names.json: another window holds its lock');
    }
  } catch (err) {
    log(`cannot write repo-names.json: ${err.message}`);
  }
  if (!result) {
    result = compute(); // this refresh still uses the names it can tell
  }
  // renamed log lines and the `former` map: as today
}
```
In `doApply`: `const named = assignNames(list, catalogNames(list)); const formerNames = await
rememberRepoNames(named); descs = named.map(...)`, so `descs` is assigned once, after the await (no reader sees the
names without `formerNames`). The renamed log lines come only from `result.renamed` as today (when the locked
attempt failed and `compute()` ran, they may be logged again by the next apply: accepted).

### 6. `lib/projectSettings.js`: project settings scopes

```js
// moved from extension.js
function stringList(value)
// The scopes that hold project settings, in write order: each folder (except `except`, compared by
// uri.toString()), then the workspace when `withWorkspace`.
// -> [{ config, valueKey: 'workspaceFolderValue' | 'workspaceValue', target, folder (null for the workspace) }]
function projectScopes({ folders = [], configOf, workspaceConfig, targets, except = null, withWorkspace = true })
// The values of `key` in `scopes`, the workspace scope first, then the folders in order:
// parse(scope.config.inspect(key)?.[scope.valueKey]) concatenated.
function projectValues(scopes, key, parse = stringList)
// One scope's project selection (extension.js readProjectScope, with normalize(ids) in place of normalizeIds):
// { enabled, legacy, disabled, hasEnabled, hasLegacy, hasDisabled }
function readProjectScope(config, valueKey, normalize = (ids) => ids)
```
`configOf(folder)` is called once per listed folder (not for `except`). `extension.js`:
```js
function settingScopes({ except = null, withWorkspace = true } = {}) {
  return projectScopes({
    folders: vscode.workspace.workspaceFolders || [],
    configOf: (f) => vscode.workspace.getConfiguration(SECTION, f.uri),
    workspaceConfig: cfg(),
    targets: { folder: vscode.ConfigurationTarget.WorkspaceFolder, workspace: vscode.ConfigurationTarget.Workspace },
    except,
    withWorkspace,
  });
}
```
- `projectSettingValues(key)` -> `projectValues(settingScopes(), key)`.
- `projectRepositories()` -> `projectValues(settingScopes(), 'projectRepositories', parseProjectRepositories)`.
- `readProjectScope(config, valueKey)` -> `projectSettings.readProjectScope(config, valueKey, (ids) =>
  normalizeIds(catalog, ids))` (keep a one-line wrapper or inline at its callers).
- `clearOtherProjectScopes`: `for (const s of settingScopes({ except: chosenFolder })) await clearScope(s.config,
  s.valueKey, s.target);`.
- `updateAllProjectScopes`: `for (const s of settingScopes()) await forLevel(s.config, s.valueKey, s.target);`.
- `setProjectRepositoryBranch`: the chosen folder's call stays; the others become `settingScopes({ except: folder,
  withWorkspace: Boolean(vscode.workspace.workspaceFile) })` with branch `''`.
- `clearProjectBranch`: `settingScopes({ withWorkspace: Boolean(vscode.workspace.workspaceFile) })`.
- `stringList` in `extension.js` comes from the module (its other callers 362, 363, 924, 925, 934, 4357 keep working).

## Impact

- `syncCopy`: same results; covered by the existing materialize tests plus the new decision table.
- Everything that required `removeTree`, lock functions or `caseInsensitive` from their old modules: listed in parts
  2; a missed one fails at load time, so `node --check extension.js` is not enough: run the suite and
  `node -e "require('./lib/<each module>')"` for every lib file (command below).
- `contribute.js` and `sync.js` callers of `withLock({ lockFile, repo, log })` -> `withCheckoutLock` with the same
  options. `updates.updateSeen` and the seen tests: unchanged behaviour (busy message identical).
- Temporary file names of `writeSeen` change (`.tmp-<uuid>` -> `.tmp-<pid>-<hex>`); the seen watcher watches
  `*.json` only, so neither name triggers it.
- `catalog` now loads `presets` (and through it `checks`, `context`, `jsonc`, `selection`, `names`) at require time:
  `selection` requires `repos`, which requires `sync` and `remoteErrors`; none of these requires `catalog`.
- `doApply`: one more await (the lock). The queue already serialises applies.
- Live scenarios: unaffected in behaviour; they run as the final check.

## Not handled

- Git URL parsing (kept in ideas.md), branch-management and contribution-command extraction, refresh measurements.
- `publishFile` and `writeLockFile` keep their own atomic writes (different semantics).
- The single-folder double pass of `clearOtherProjectScopes`/`updateAllProjectScopes` stays as it is (part 6 keeps it
  on purpose).
- No doc for users changes: README untouched.

## Tests

New files (each `node:test`, the style of the neighbouring tests, fixtures from `test/helpers.js`):

- `test/reconcile.test.js`:
  - `decideFile`, a table over `h1`, `h2`, `h3`, `''`, `undefined` (write each as a row):
    | source | copy | base | -> action, base |
    | --- | --- | --- | --- |
    | h1 | h1 | h2 | same, h1 |
    | undefined | undefined | h1 | same, undefined |
    | h1 | h2 | '' | conflict, '' |
    | undefined | h1 | '' | toSource, h1 |
    | h1 | undefined | '' | toCopy, h1 |
    | h2 | h1 | h1 | toCopy, h2 |
    | undefined | h1 | h1 | toCopy, undefined (deleted in the repository) |
    | h1 | h2 | h1 | toSource, h2 |
    | h1 | undefined | h1 | toSource, undefined (deleted in the copy) |
    | h1 | undefined | undefined | toCopy, h1 (new in the repository) |
    | undefined | h1 | undefined | toSource, h1 (new in the copy) |
    | h1 | h2 | undefined | conflict, undefined |
    | h1 | h2 | h3 | conflict, h3 |
    | h1 | h1 | '' | same, h1 |
  - `decideLeftOut`: (h1, h1) delete; (h1, h2) keep; (h1, '') keep; (h1, undefined) keep; (undefined, h1) keep.
  - `decideGenerated` (generated g, copy, base): (g, undefined, undefined) write, base g; (g, g, h1) no write, base g;
    (g, h1, h1) write, base g; (g, h1, h2) keep, base h2; (g, h1, '') keep, base ''; (g, h1, undefined) keep,
    base undefined.
- `test/fsUtil.test.js`: the three `removeTree` tests moved from `test/sync.test.js` (501, 526, 556) and the
  `caseInsensitive` test moved from `test/materialize.test.js` (1185-1196), bodies unchanged (the other
  `caseInsensitive(...)` calls in `test/materialize.test.js`, about 15, stay there and import it from `lib/fsUtil`). New for
  `writeFileAtomic`: writes and replaces a file's text; leaves no `*.tmp-*` beside it; when `renameSync` throws EPERM
  twice then succeeds (mock `fs.renameSync`), the text is written; when it throws `EISDIR` (or any other code) the
  error is rethrown and no temporary file is left.
- `test/lock.test.js`: every lock test moved from `test/sync.test.js` (`acquireLock / releaseLock` 227, `withLock`
  296, `withLockSync` 328, `a vanished lock is tried again, never deleted` 371, and 788-1082: the owner-record,
  `writeLockFile`, recovery-claim and multi-process tests, the heartbeat test at 1067) with their helpers
  (`writeDeadLock`, `lockFingerprint`, `raceForLock`, `assertOneHolderAtATime`, `leftoverLockFiles`, ...), calling
  `lock.*` and spawning workers that require `lib/lock.js` (no moved test passes `repo`). New: `withLockRetry` returns `{ kind: 'done', value }` at once when
  free; returns `{ kind: 'busy' }` after `attempts` tries when another token holds the lock (`attempts: 3,
  delayMs: 1`); gets the lock when it is released between attempts (release it from a `setTimeout`).
- `test/sync.test.js`: keeps `removeStaleIndexLock removes only an old index.lock`; new: `withCheckoutLock` removes an
  index.lock older than a minute in `repo` before `fn` runs and leaves a fresh one (set mtimes with `fs.utimesSync`),
  and returns `{ kind: 'busy' }` without calling `fn` when the lock is held.
- `test/originals.test.js`: the content-key tests moved from `test/newRepo.test.js` (111-147) and the P1.3 test moved
  from `test/share.test.js` (286-450), calling `originals.*`. `test/newRepo.test.js` 578 (`n.skillLinks`) calls
  `originals.skillLinks`. New for `removeOriginals`: three entries, `recheck` false for the second, `remove` throws
  for the third -> removed [1st], left [2nd], failed [3rd with the error]; `recheck` is called right before each
  `remove` (record the call order: recheck1, remove1, recheck2, recheck3, remove3).
- `test/names.test.js`: `nameError` accepts `a`, `a1`, `a.b-c`, a 64-character name; rejects `''`, `A`, `-a`, `a-`,
  `a_b`, a 65-character name (returns `NAME_RULE`); `serverNameError` accepts `A_b.c-1`, rejects `_a`, `''`, a
  65-character name (returns `SERVER_RULE`). And `authoring.nameError === names.nameError`.
- `test/projectSettings.test.js` with fake configs (`{ inspect: (key) => ({ workspaceValue, workspaceFolderValue }) }`
  objects, folders `{ uri: { toString: () => 'file:///a' } }`):
  - `projectScopes` lists folders a, b then the workspace; `except` a -> b, workspace; `withWorkspace: false` ->
    folders only; no folders -> workspace only; `configOf` not called for `except`; targets come from `targets`.
  - `projectValues`: workspace `['w']`, folder a `['a', 3]`, folder b missing -> `['w', 'a']` (workspace first, then
    folders, non-strings dropped); with `parse` given, `parse` gets each raw value.
  - `readProjectScope`: arrays and missing values -> lists and `has*` flags; `normalize` applied to each list.
  - `stringList`: non-array -> `[]`; drops non-strings.
- A cycle test, in `test/names.test.js` or a new `test/modules.test.js`: read every `lib/*.js`, collect
  `require('./x')` (top-level and lazy), walk the graph and assert no cycle. Also assert that `lib/catalog.js` has no
  `require(` inside a function body for `./presets` (a plain text check: the only `require('./presets')` is at top
  level).
- `rememberRepoNames` lives in `extension.js` (not unit-tested); `repos.rememberNames` tests stay. The live scenarios
  that rename a repository cover it (`node scripts/live-test.js` runs them all).

Existing tests moved are listed above; no existing assertion changes.

## Keep in step

- `AGENTS.md` layout: add `fsUtil` (`removeTree`, `caseInsensitive`, `writeFileAtomic`), `lock` (`acquireLock`,
  `releaseLock`, `withLock`, `withLockSync`, `withLockRetry`: generic interprocess locks), `reconcile` (`decideFile`,
  `decideLeftOut`, `decideGenerated`: partial-copy decisions), `originals` (`contentKey`, `skillFiles`, `skillLinks`,
  `snapshotOriginal`, `expectedDestinationKey`, `canRemoveSharedOriginal`, `removeOriginals`: content keys and original
  removal shared by Share and Create team repository), `names` (`nameError`, `serverNameError`, `NAME_RULE`,
  `SERVER_RULE`), `projectSettings` (`stringList`, `projectScopes`, `projectValues`, `readProjectScope`). In the
  existing entries: remove `caseInsensitive` from `materialize`; `sync`: replace `withLock`, `withLockSync` by
  `withCheckoutLock`; `share`: remove `snapshotOriginal`, `expectedDestinationKey`, `canRemoveSharedOriginal`;
  `presets`: drop "`catalog` requires it lazily"; `authoring`: say `nameError`, `serverNameError` come from `names`.
  Test layout: mention the new test files only if the section lists per-file tests (it says one per module: no
  change). Keep the file under 24,000 bytes (`wc -c AGENTS.md`; 17,376 today).
- `docs/code-shape.md`: line 124-126 and 145: `withLock` -> `withCheckoutLock` (sync, commit and push, push to a new
  branch, discard) on top of `lock.withLock`; `withLockSync` from `lib/lock.js`; 151: `sync.removeTree` ->
  `fsUtil.removeTree`; 89: `caseInsensitive` now in `lib/fsUtil.js`; 267: add that `repo-names.json` is read and
  written under `repo-names.json.lock` and replaced atomically (two windows applying at once can't lose a name).
  Add one line where `syncCopy` is described (around 68): the three-way decisions are `lib/reconcile.js`'s, the
  filesystem work stays in `syncCopy`.
- `docs/development.md`: 344 (`caseInsensitive`), 617 and 1151 (`repo-names.json`: locked and atomic), 816
  (`contentKey` now in `lib/originals.js`): update the module names where they appear; nothing else.
- `.claude/implement.md` line 87: `sync.removeTree` -> `fsUtil.removeTree`.
- No `package.json`, README or version change.

## Commands

```
node --check extension.js
for f in lib/*.js; do node -e "require('./$f')" || echo "FAIL $f"; done
node scripts/test.js --test-reporter=dot
node scripts/test.js reconcile fsUtil lock originals names projectSettings sync materialize share newRepo updates presets catalog
biome lint --error-on-warnings extension.js lib scripts test
node scripts/package.js
```
(The last one checks the VSIX includes the new `lib/` files: `test/package.test.js` runs in the suite too.)

## Hand checks

None: nothing changes for users. The unit tests cover the moved code and the new decisions; the 23 live scenarios
(`node scripts/live-test.js --jobs 3`, run by the main agent after review) cover Share, Create team repository,
project overrides, branch pins and repository renames end to end. No new scenario: no behaviour to observe.

## Changes after review

- `projectScopes` takes `workspaceConfigOf` (a function) instead of `workspaceConfig`, and each scope's `config` is a
  getter that calls `configOf(folder)` / `workspaceConfigOf()` when read. A configuration is a snapshot: built up
  front, the workspace scope of a single-folder workspace would be read before the folder write of the same pass,
  where 1.0.16 read it after (the implementer's open question). Test: `projectScopes asks for a configuration each
  time it is read`.
- `removeServersFromFile`'s parameter `originals` is now `servers` (it shadowed the new module).
- Antigravity review: docs named `removeOriginals` for the remote-window confirmation (now `removeSharedOriginals`,
  and `replaceOriginals` in code-shape); new tests for `writeFileAtomic` giving up after five EPERM renames and for
  `withLockRetry` with a throwing `fn`. The plan checker: the busy test of `withLockRetry` now holds the lock with a
  live owner (`acquireLock`) instead of the text `other`.

## Don't

- No commit. No change outside the files this plan lists without reporting it. Don't edit the request or plan files.
- Don't change any behaviour, message text or log text other than part 5 and the log line it adds. Don't rename
  anything not named here.
- Don't leave re-export shims (other than `authoring`'s name exports) or a function in both its old and new module.
- Don't edit `extension.js` with `sed -i` (CRLF working copy): use the Edit tool.
- Don't use a single-line grep to find split calls (`vscode.window` then `.show...` on the next line): search with a
  multiline pattern where it matters.
- Run the lint and fix every warning (an unused import after a move is the likely one).
