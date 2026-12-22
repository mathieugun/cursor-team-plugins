# 69. Shared pausing orchestration in `lib/`

## Context

Request: `69-shared-pausing-lib.md` (prerequisite for `70-opencode-server-plugin.md` and
`71-opencode-mcp-and-desktop.md`). Base commit: `main` (`f95bf95`, v1.1.0). Keep `package.json` version `1.1.0`.

Today `lib/pausing.js` holds the pure pausing record and decision functions (`recordFile`, `readRecord`, `writeRecord`,
`updateRecord`, `itemKey`, `acceptedItems`, `baselineRecord`, `accepting`, `recordingItems`, `pausedItems`, `applyPauses`,
`componentsToAccept`, `trustOwn`, `pausedBeyondOwn`, and message helpers), while the orchestration (`commitOf`, `selfOf`,
`codeAt`, `writeBaseline`, `changeRecord`, `loadPauses`, `acceptKeys`, `acceptPaused`, `acceptTurnedOn`) and the pre-copy
commit/record staleness check (`headOf(d.dir) === plan.checkout` and `(record ? record.revision : null) === plan.accepted`)
live in `extension.js` lines 839–1000, 1137–1145, and 1215–1223, outside `node scripts/test.js`.

## Design

### 1. Host-supported `kinds` filtering (`lib/pausing.js`)

Define:

```js
const ALL_KINDS = Object.freeze(['declared', 'mcp', 'hooks', 'script']);
```

Helper `kindSet(kinds)`:
- When `kinds === undefined || kinds === null`, return `DEFAULT_KINDS` (`new Set(ALL_KINDS)`).
- Otherwise return `kinds instanceof Set ? kinds : new Set(kinds)`.

Apply `hasKind(set, kind)` consistently across:
- `acceptedItems(code, record, commit, kinds)`:
  - `item.kind === 'mcp'`: include only when `set.has('mcp')`.
  - `item.kind === 'hooks'`: include only when `set.has('hooks')`.
  - `plugin.scripts`: include only when `set.has('script')`.
  - `plugin.whole`: include only when `set.has('declared')`.
- `allKeys(code, kinds)`:
  - Collect keys only from the components whose kind is in `set` (`whole` -> `'declared'`, `scripts` -> `'script'`,
    `items` -> `item.kind` `'mcp'`/`'hooks'`).
- `baselineRecord(clones, now = new Date(), kinds)`:
  - Uses `allKeys(code, kinds)` and `acceptedItems(code, record, commit, kinds)`.
  - Preserves exact 2-arg call `baselineRecord(clones, now)` (Cursor passes 1 or 2 args → defaults to `ALL_KINDS`).
  - When OpenCode Request 70 baselines with `['script']`, MCP server keys are not added to `accepted` or `items`; when
    Request 71 upgrades `kinds` to `['mcp', 'script']`, MCP servers on already-ticked plugins automatically pause as
    `'added'` until reviewed.
- `recordingItems(record, cloneKey, commit, code, kinds)`:
  - Passes `kinds` to `acceptedItems(code, record, commit, kinds)`.
- `pausedItems({ code, record, eff, prefix, kinds })`:
  - `scripts`: only when `set.has('script')` (otherwise `[]`, so `held` is not populated either).
  - `declared` (`plugin.whole`): only when `set.has('declared')` (otherwise never pauses the whole plugin and never
    short-circuits `continue`).
  - `item`: only when `set.has(item.kind)` (e.g. `'mcp'` or `'hooks'`).
- `pausedBeyondOwn({ run, repoDir, revs, selfOf, code, record, eff, prefix, kinds })`:
  - Passes `kinds` to both `pausedItems` calls.
- `componentsToAccept({ code, eff, prefix, ids, kinds })`:
  - `turnedOn` items: collect `item.own` only for items where `set.has(item.kind)`.
  - `comesOn` (`plugin.whole`): collect only when `set.has('declared')`.
  - `plugin.scripts`: collect only when `set.has('script')`.
  - Note: even when `'mcp'` is excluded from `kinds`, `turnedOn` still tracks turned-on skills so `skills` set accurately
    identifies scripts inside skills being turned on when `'script'` IS in `kinds`! Keep `turnedOn` filtering over all
    `plugin.items` for `skills` and `comesOn`, and filter only what gets pushed to `components` by `set.has(item.kind)`.

### 2. Shared orchestration helpers (`lib/pausing.js`)

Require `{ headOf }` from `./checkout`, `{ codeOf, readCode }` from `./codeVersions`, and `{ parseIdent, parseLsTree }`
from `./updates` (all pure of `vscode`, no circular dependency: `codeVersions` requires `updates`/`catalog`/`hooks`/`fsUtil`,
`checkout` requires only `fs`/`path`, `updates` does not require `pausing`).

Add and export:

1. `commitOf(checkout)`:
   - Extracts `/(?:^|\s)([0-9a-f]{40,64})$/` from `String(checkout || '')`, returning the hex hash or `''`.
2. `selfOf(run, repoDir)`:
   - Runs `await run(['var', 'GIT_AUTHOR_IDENT'], repoDir)` and returns `r.code === 0 ? parseIdent(r.stdout) : ''`.
3. `codeAt({ run, repoDir, commit, cacheFile, workRoot })`:
   - Calls `readCode({ file: cacheFile, commit, compute: async () => (await codeOf({ run, repoDir, rev: commit, workRoot })).code })`.
4. `writeBaseline({ dirs, primaryDir, run, cacheFile, workRoot, recordFile, kinds, readHead = headOf, onCloneError })`:
   - Deduplicates `dirs` (preserving order, ensuring `primaryDir` is included if provided).
   - For each `dir` that has `fs.existsSync(path.join(dir, '.git'))`:
     - Reads `commit = commitOf(readHead(dir))`; if non-empty, awaits `codeAt({ run, repoDir: dir, commit, cacheFile, workRoot })` and appends `{ cloneKey: path.basename(dir), commit, code }`.
     - If reading throws: rethrows when `dir === primaryDir`, else calls `onCloneError?.(dir, err)`.
   - Calls `const record = await updateRecord(recordFile, (current) => current || baselineRecord(clones, undefined, kinds))`.
   - Returns `{ record, count: clones.length }`.
5. `changeRecord(recordFile, fn)`:
   - Wraps `updateRecord(recordFile, (current) => { if (!current) { throw new Error('the record of accepted versions is missing'); } const r = fn(current); return r.changed ? r.record : undefined; })`.
6. `loadPauses({ run, repoDir, cloneKey, checkout, cacheFile, workRoot, recordFile, rawEff, prefix, selfOf: readSelf, kinds, cachedCode, writeBaseline: createBaseline })`:
   - `const commit = commitOf(checkout)`. If `!commit`, returns `{ commit: '', code: null, record: null }`.
   - `const code = cachedCode && cachedCode.commit === commit ? cachedCode.code : await codeAt({ run, repoDir, commit, cacheFile, workRoot })`.
   - `let record = readRecord(recordFile)`. If `!record`, creates baseline via `createBaseline ? await createBaseline() : (await writeBaseline({ dirs: [repoDir], primaryDir: repoDir, run, cacheFile, workRoot, recordFile, kinds })).record`.
   - Calls `pausedBeyondOwn({ run, repoDir, revs: [commit], selfOf: readSelf || (() => selfOf(run, repoDir)), code, record, eff: rawEff, prefix, kinds })`.
   - If `trusted.length > 0`, updates `record = await changeRecord(recordFile, (current) => accepting(current, trusted))`.
   - If `!record.damaged && recordingItems(record, cloneKey, commit, code, kinds).changed`, updates `record = await changeRecord(recordFile, (current) => recordingItems(current, cloneKey, commit, code, kinds))`.
   - Returns `{ commit, code, record }`.
7. `acceptKeys({ recordFile, cloneKey, commit, code, keys, kinds })`:
   - If `!keys || keys.length === 0 || !code`, returns `null`.
   - Calls `changeRecord(recordFile, (current) => { const accepted = accepting(current, keys); const items = recordingItems(accepted.record, cloneKey, commit, code, kinds); return { record: items.record, changed: accepted.changed || items.changed }; })`.
8. `acceptPaused({ recordFile, cloneKey, commit, code, paused, ids, kinds })`:
   - Extracts `keys = ids.flatMap((id) => (paused.get(id)?.components || []).map((c) => c.key))`.
   - Calls `acceptKeys({ recordFile, cloneKey, commit, code, keys, kinds })`.
9. `acceptTurnedOn({ recordFile, cloneKey, commit, code, rawEff, prefix, ids, kinds })`:
   - Computes `components = componentsToAccept({ code, eff: rawEff, prefix, ids, kinds })`.
   - Calls `acceptKeys({ recordFile, cloneKey, commit, code, keys: components.map((c) => c.key), kinds })`.
10. `pauseStateMatches({ repoDir, checkout, recordFile, acceptedRevision, readHead = headOf })`:
    - Returns `false` when `readHead(repoDir) !== checkout`.
    - Reads `record = readRecord(recordFile)` and returns `(record ? record.revision : null) === acceptedRevision`.

### 3. `extension.js` refactor (zero behaviour change)

- Replace local `commitOf`, `selfOf`, `codeAt`, `writeBaseline`, `changeRecord`, `loadPauses`, `acceptKeys`, `acceptPaused`,
  `acceptTurnedOn` in `extension.js` (lines 839–1000) with thin wrappers calling `pausing.*`:
  - `writeBaseline(d, run)` gathers Cursor's `dirs` (`d.dir`, `d.globalDir`, `d.otherClones`, matching `readExistingClones`)
    and delegates to `pausing.writeBaseline({ dirs, primaryDir: d.dir, run, cacheFile: codeCacheOf(d), workRoot: path.join(storage, 'incoming'), recordFile: recordFileOf(d), onCloneError })`, then logs the same message (`the versions of ... present now are accepted (${count} clone(s) read)`) and returns `record`.
  - `loadPauses(d, checkout, rawEff)` delegates to `pausing.loadPauses(...)` and stores `s.code = result.code ? { commit: result.commit, code: result.code } : null` and `s.record = result.record`.
  - `acceptKeys(d, keys)` delegates to `pausing.acceptKeys(...)` and updates `s.record` when non-null.
  - `acceptPaused(d, ids)` delegates to `pausing.acceptPaused(...)` and updates `s.record` when non-null.
  - `acceptTurnedOn(ids)` loops active managed `descs` with `s.code && s.record` and delegates to `pausing.acceptTurnedOn(...)`, updating `s.record` when non-null.
- In `checkManagedPlan` (lines 1135–1145) and `prepareManagedCopies` (lines 1213–1223), replace the duplicated
  `headOf(d.dir) !== plan.checkout` + `pausing.readRecord(recordFileOf(d))` revision check with
  `!pausing.pauseStateMatches({ repoDir: d.dir, checkout: plan.checkout, recordFile: recordFileOf(d), acceptedRevision: plan.accepted })`.
  (Keep exact error throwing: `staleCopyError()` and exact ordering of checks so `matchesCopyRepo` / `syncing` / `catalogKey`
  still run before `pauseStateMatches` or identically to before — note `readRecord` throws on non-ENOENT I/O errors just as
  before, which happens only after the cheap in-memory/catalog checks pass.)

## Tests (`test/pausing.test.js`)

Add comprehensive tests without breaking any existing test:

1. **`kinds` filtering**:
   - `pausedItems` with `kinds: ['script']`: changed/added MCP server, hooks, and `plugin.json`-declared `mcpServers`
     produce zero pauses (and plugin is NOT paused as a whole), while changed/added scripts still pause and populate `held`.
   - `pausedItems` with `kinds: ['mcp', 'script']`: changed/added hooks and declared `mcpServers` produce zero pauses, while
     MCP servers and scripts pause normally.
   - `pausedItems` with `kinds: ['mcp']`: scripts produce neither `paused` nor `held`.
   - `componentsToAccept` with `kinds: ['script']`: turning on a skill from off accepts its scripts (even though `'mcp'` /
     `'hooks'` / `'declared'` are excluded) and returns zero server/hook/declared components.
   - **70 → 71 upgrade scenario**: `baselineRecord(clones, NOW, ['script'])` records only script keys; evaluating
     `pausedItems` with `kinds: ['mcp', 'script']` pauses an active plugin's MCP servers with `reason: 'added'` while
     leaving its baselined scripts unpaused.
   - `pausedBeyondOwn` with `kinds: ['script']`: ignores unaccepted hooks/declared/MCP changes and still trusts own script
     commits.
2. **Orchestration helpers**:
   - `commitOf` with `ref hash`, bare `hash`, 64-char SHA-256, empty/null string.
   - `selfOf` against a temp git repo with configured `user.email` and without.
   - `codeAt` caches by commit in `cacheFile` (second call does not need git / hits cache).
   - `writeBaseline`: single clone, multiple clones on different branches, first-writer-wins race when record already exists,
     non-primary clone error tolerated via `onCloneError`, primary clone error thrown, respects `kinds`.
   - `changeRecord`: throws when record file is missing; writes only when `changed` is true.
   - `loadPauses`:
     - empty checkout returns `{ commit: '', code: null, record: null }`.
     - first run creates baseline and records items.
     - subsequent run with `cachedCode` for same commit reuses it.
     - teammate commit pauses new/changed component; user's own commit auto-trusts and writes accepted record.
     - damaged record pauses everything until accepted without crashing `recordingItems`.
     - respects `kinds` filter.
   - `acceptKeys`, `acceptPaused`, `acceptTurnedOn`:
     - `acceptKeys` updates `accepted` and `items` under lock; no-op returning `null` for empty `keys` or missing `code`.
     - `acceptPaused` accepts only the named paused IDs and leaves sibling paused items paused.
     - `acceptTurnedOn` accepts only newly turned-on items (honouring `kinds`), never accepting already-paused siblings.
   - `pauseStateMatches`:
     - returns `true` when checkout and `record.revision` both match (and `true` when both `record` is missing and
       `acceptedRevision === null`).
     - returns `false` when `headOf` changed (simulated pull), when `record.revision` changed (another window accepted), or
       when record appeared/disappeared.
     - propagates non-ENOENT read errors from `readRecord`.

## Files to change

- `lib/pausing.js`
- `extension.js`
- `test/pausing.test.js`
- `AGENTS.md` (update `lib/pausing` summary; keep under 24,000 bytes)

## Verification

1. `node --check extension.js`
2. `node scripts/test.js pausing`
3. `node scripts/test.js` (full unit test suite)
4. `biome lint --error-on-warnings extension.js lib scripts test`
5. `wc -c AGENTS.md` (< 24,000 bytes)
