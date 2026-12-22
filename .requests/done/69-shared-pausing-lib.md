# 69. Shared pausing orchestration in `lib/`

Prerequisite for 70-opencode-server-plugin.md and 71-opencode-mcp-and-desktop.md (split from the original OpenCode plugin
request on 2026-12-22; updated after second review round on 2026-12-22).

## Problem

In `lib/pausing.js`, pure decision helpers (`pausedItems`, `pausedBeyondOwn`, `applyPauses`, `componentsToAccept`,
`baselineRecord`, `accepting`, `recordingItems`) already live in `lib/`, but the orchestration that drives them
(`commitOf`, `selfOf`, `codeAt`, `writeBaseline`, `changeRecord`, `loadPauses`, `acceptKeys`, `acceptPaused`,
`acceptTurnedOn`) and the pre-copy commit/record staleness check (`headOf(dir) === checkout` and
`record.revision === acceptedRevision`) live inside `extension.js`, which `node scripts/test.js` does not cover.

In addition, `pausedItems`, `componentsToAccept`, `baselineRecord`, and `acceptedItems` always consider every executable
kind (`declared`, `mcp`, `hooks`, `script`). A host that does not load some kinds — OpenCode does not load Cursor hooks or
`plugin.json`-declared `mcpServers`, and Request 70 loads scripts before MCP servers are added in Request 71 — needs two
guarantees:
1. Kinds the host does not load never pause a plugin or item (otherwise a plugin could become stuck paused with no accept
   control).
2. Baselining under Request 70 (`kinds: ['script']`) does not pre-accept MCP servers, so when Request 71 adds `'mcp'` to
   `kinds`, MCP servers on already-ticked plugins start paused until reviewed rather than silently starting.

## Specification

- **Host-supported kinds filter** in `lib/pausing.js`:
  - Export `ALL_KINDS` (`['declared', 'mcp', 'hooks', 'script']`) and accept an optional `kinds` filter (iterable or `Set`,
    defaulting to `ALL_KINDS` so Cursor's behaviour is unchanged) in:
    - `pausedItems`, `pausedBeyondOwn`, `componentsToAccept`
    - `acceptedItems`, `baselineRecord`, `recordingItems`
  - When a kind is omitted from `kinds`:
    - `'declared'` omitted: `plugin.whole` (`plugin.json` `mcpServers`) is ignored everywhere (never paused, never baselined,
      never recorded, never accepted by `componentsToAccept`).
    - `'hooks'` omitted: hook items are ignored everywhere.
    - `'mcp'` omitted: MCP server items are ignored everywhere.
    - `'script'` omitted: scripts are neither paused nor added to `held`, never baselined/recorded, and never collected by
      `componentsToAccept`.
- **Shared orchestration helpers** in `lib/pausing.js`:
  - Move the host-independent pausing orchestration out of `extension.js` into `lib/pausing.js` (pure of `vscode`, usable by
    both Cursor and OpenCode):
    - `commitOf(checkout)`: extracts the 40–64 hex commit hash from `headOf(dir)` output (or `''` for an empty repo).
    - `selfOf(run, repoDir)`: reads `git var GIT_AUTHOR_IDENT` and parses the lower-cased email via `updates.parseIdent`.
    - `codeAt({ run, repoDir, commit, cacheFile, workRoot })`: reads commit code via `codeVersions.readCode` +
      `codeVersions.codeOf`.
    - `writeBaseline({ dirs, primaryDir, run, cacheFile, workRoot, recordFile, kinds, readHead, onCloneError })`: builds
      the initial repository baseline across existing `.git` clones in `dirs` (throwing on `primaryDir` error, reporting
      non-primary errors to `onCloneError`) and publishes it atomically under lock with first-writer-wins semantics, returning
      `{ record, count }`.
    - `changeRecord(recordFile, fn)`: updates an existing record under lock via `updateRecord` (throws if missing).
    - `loadPauses({ run, repoDir, cloneKey, checkout, cacheFile, workRoot, recordFile, rawEff, prefix, selfOf, kinds, cachedCode, writeBaseline })`:
      reuses `cachedCode` when its commit matches `commitOf(checkout)`, reads or creates the baseline record, auto-trusts
      user-owned commits via `pausedBeyondOwn`, records accepted items via `recordingItems`, and returns
      `{ commit, code, record }`.
    - `acceptKeys({ recordFile, cloneKey, commit, code, keys, kinds })`: accepts keys and records items under lock.
    - `acceptPaused({ recordFile, cloneKey, commit, code, paused, ids, kinds })`: accepts the components of the named paused
      IDs.
    - `acceptTurnedOn({ recordFile, cloneKey, commit, code, rawEff, prefix, ids, kinds })`: accepts components newly turned
      on by `ids` (honouring `kinds`), leaving already-paused siblings untouched.
    - `pauseStateMatches({ repoDir, checkout, recordFile, acceptedRevision, readHead })`: returns whether `repoDir` is still
      on `checkout` and `recordFile` is still on `acceptedRevision` (used under the repository checkout lock before writing
      or refreshing copies so a concurrent pull or accept can never slip an unaccepted script into a copy).
- **Zero behaviour change in Cursor**:
  - `extension.js` delegates `commitOf`, `selfOf`, `codeAt`, `writeBaseline`, `changeRecord`, `loadPauses`, `acceptKeys`,
    `acceptPaused`, `acceptTurnedOn`, and its commit/accepted-revision checks in `checkManagedPlan` and
    `prepareManagedCopies` to `lib/pausing.js` with default `kinds`.
  - Cursor's ask-before-update flow (`pauseCheck`, `askAboutUpdate`), tree view, copy syncing, and diagnostics behave
    identically to before.

## Out of scope

- Any OpenCode plugin code (starts in 70-opencode-server-plugin.md).
- Any change to Cursor's user-facing behaviour, settings, or VSIX layout.

## Done when

- `extension.js` delegates the pausing orchestration and commit/accepted-revision staleness check to `lib/pausing.js`.
- `test/pausing.test.js` covers:
  - `kinds` filtering across `baselineRecord`, `acceptedItems`, `recordingItems`, `pausedItems`, `pausedBeyondOwn`, and
    `componentsToAccept` — including the 70 → 71 upgrade scenario (baselining with `['script']` then evaluating with
    `['mcp', 'script']` pauses active MCP servers as `'added'` without pausing scripts) and verifying hook/`declared` changes
    never pause when omitted from `kinds`.
  - `commitOf`, `selfOf`, `codeAt`, `writeBaseline` (single/multi clone, first-writer-wins race, non-primary error tolerated,
    primary error thrown), `changeRecord` (missing record throws), `loadPauses` (baseline, own-commit auto-trust, recording
    items, damaged record, cached code reuse, empty checkout), `acceptKeys`, `acceptPaused`, `acceptTurnedOn`, and
    `pauseStateMatches` (matching, moved checkout, changed record revision, missing/damaged record).
- `node --check extension.js`, `node scripts/test.js`, and `biome lint --error-on-warnings extension.js lib scripts test`
  all pass.
- `AGENTS.md` updated with the new `lib/pausing.js` exports (staying under 24,000 bytes).
