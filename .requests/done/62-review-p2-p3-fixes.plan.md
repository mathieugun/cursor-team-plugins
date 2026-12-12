# Plan: 62-review-p2-p3-fixes

## Context

- **Repository**: `cursor-team-plugins`
- **Request**: `62-review-p2-p3-fixes.md` (items 4 and 6 from `09-full-code-review.md`: P2.2, P2.3, P2.5, P2.6, P2.7, P3.1)
- **Workflow notes**: `.claude/implement.md`
- **Version**: `1.0.16` (unchanged; bumped only on `main` at release)
- **Files involved**:
  - `lib/checks.js` (`pushProblems`, lines 503–543)
  - `lib/contribute.js` (`commitAll`, `commitAndPush`, `createBranch`, `worktreeTreeHash`, lines 37–383)
  - `lib/materialize.js` (`syncCopy`, `createCopyRetry` — add pure per-repository flush helper `flushCopies` or `summarizeCopyFlush`)
  - `lib/updates.js` (`lastChanges`, `computeMarks`, `mergeSeen`, `readGitData`, `seeFiles`, lines 247–386, 549–770)
  - `lib/polling.js` (new tiny pure module for polling interval validation/clamping and timer/offline-retry scheduling)
  - `lib/presets.js` (`parsePresets`, `renamePresetIds`, lines 63–74, 174–209)
  - `extension.js` (`syncPartials`, `flushPartials`, `confirmChecks`, `commitAndPushCommand`, `newBranchFlow`, `pickToContribute`, `mergeDefaultCommand`, `editMarketplace`, `moveDraftCommand`, `renameCommand`, `discardLocalChanges`, `updateRepo`, `markFilesSeen`, `startTimer`, `scheduleOfflineRetry`, config change handler)
  - `package.json` (`teamPlugins.updateIntervalMinutes`, lines 76–82)
  - Docs: `README.md`, `docs/development.md`, `docs/code-shape.md`, `AGENTS.md`
  - Tests: `test/contribute.test.js`, `test/contribute-branch.test.js`, `test/materialize.test.js`, `test/updates.test.js`, `test/polling.test.js` (new), `test/presets.test.js`, `test/checks.test.js`

## Measured facts (don't measure them again)

- Node 24.22.1 `setInterval(..., 43200 * 60000)` emits `TimeoutOverflowWarning: 2592000000 does not fit into a 32-bit signed integer. Timeout duration was set to 1.` The 32-bit signed integer limit is `2147483647` ms, so the maximum safe interval in whole minutes is `Math.floor(2147483647 / 60000) === 35791` minutes (`2147460000` ms).
- `extension.js:6384` uses `testChangedPaths || sync.changedPaths` in `confirmChecks(d)` (set via `testHook` for live scenarios, per `.claude/implement.md` line 146). Keep this hook working.
- `git.js` trims stdout by default; any call reading `git show` or `git status -z` MUST pass `{ trim: false }`.
- `extension.js` is not covered by `node scripts/test.js`: keep all testable decision logic in `lib/` and verify `extension.js` with `node --check extension.js` and `biome lint`.

## Design

### 1. P2.2 — Bind contribution checks to committed content (`lib/checks.js`, `lib/contribute.js`, `extension.js`)

- In `lib/checks.js`:
  - Export `problemsKey(problems)`: returns a deterministic string encoding the sorted problems (`problems.map((p) => `${p.file || ''}|${p.line || 0}|${p.severity || ''}|${p.message || ''}`).join('\n')`).
- In `lib/contribute.js`:
  - Add an optional `beforeCommit` callback parameter to `commitAndPush` and `createBranch`:
    - Signature: `async beforeCommit({ git, repo, tree, changed })` -> returns `{ ok: true }` to proceed, or `{ ok: false, problems, key, tree, message? }` to stop.
  - **When `beforeCommit` runs (under `withLock`, right before creating the commit or pushing unpushed commits):**
    - In `commitAndPush`:
      - After `localChanges` confirms `files.length > 0 || ahead > 0`:
      - Compute the candidate `tree`: if `files.length > 0`, build it with `worktreeTreeHash(git, repo)` (temp index, leaves working tree and real index clean if validation stops!). If `files.length === 0` (only `ahead > 0`), read `HEAD^{tree}`.
      - Compute `changed` via `changedPaths({ run: git, repo })` (already exported by `lib/sync.js`).
      - Call `await beforeCommit({ git, repo, tree, changed })`.
      - If it returns `{ ok: false, ... }`: return `{ kind: 'checksChanged', problems: res.problems || [], key: res.key || '', tree, message: res.message || '' }` immediately — **do not stage, commit, rebase, or push**.
      - Note: if `files.length > 0`, only AFTER `beforeCommit` succeeds does `commitAll` run — wait: between `worktreeTreeHash` and `commitAll` we still hold the repo lock, AND to guarantee the exact tree checked is the exact tree committed (even if an external editor writes during `beforeCommit`), build the commit from the exact `tree` or verify `git write-tree` after `git add -A` equals `tree` (if it differs, `git reset -q` and return `{ kind: 'checksChanged', reason: 'contentChanged' }` so the caller rechecks!). Checking `write-tree` after `git add -A` and resetting on mismatch is simple, keeps `git commit` hooks intact, and closes the race completely.
    - In `createBranch`:
      - When `carry` is true (`blocking.files > 0 || blocking.unpushed > 0`) and `beforeCommit` is provided:
      - Compute `tree` (via `worktreeTreeHash(git, repo)` when `blocking.files > 0`, else `HEAD^{tree}`) and `changed` (via `changedPaths({ run: git, repo })`).
      - Call `await beforeCommit({ git, repo, tree, changed })`.
      - If `{ ok: false, ... }`, return `{ kind: 'checksChanged', problems: res.problems || [], key: res.key || '', tree, message: res.message || '' }` without committing or pushing.
      - When `follow: false` and `blocking.files > 0`, reuse that exact `tree` for `commit-tree` (no second `worktreeTreeHash` needed!).
      - When `follow: true` and `blocking.files > 0`, verify `write-tree` after `git add -A` matches `tree`; on mismatch, `git reset -q` and return `{ kind: 'checksChanged', reason: 'contentChanged' }`.
- In `extension.js`:
  - Update `confirmChecks(d, precomputed)` to return `{ ok: boolean, key: string, tree: string, approved: boolean }` (where `precomputed` optionally carries `{ problems, key, tree }` from a `checksChanged` result so we don't re-scan unnecessarily, or computes fresh problems using `testChangedPaths || sync.changedPaths` + `checks.pushProblems`).
  - When `confirmChecks` runs before the commit-message / branch-name dialog, it records `checked = { key, tree, approved }`.
  - Pass `beforeCommit` to `contribute.commitAndPush` and `contribute.createBranch`:
    - Inside `beforeCommit({ git, repo, tree, changed })`:
      - Run `checks.pushProblems({ catalog: readCatalog(repo), repoDir: repo, changed, readFile: readSmallText })` (using `testChangedPaths ? await testChangedPaths({ run: git, repo }) : changed`).
      - Compute `key = checks.problemsKey(problems)`.
      - If `problems.length === 0`: return `{ ok: true }`.
      - If `checked.approved && key === checked.key && (!checked.tree || tree === checked.tree)`: return `{ ok: true }` (the user explicitly approved this exact tree and problem set).
      - Otherwise: return `{ ok: false, problems, key, tree }`.
  - In `commitAndPushCommand` and `newBranchFlow`:
    - If `contribute.commitAndPush` / `contribute.createBranch` returns `{ kind: 'checksChanged', ... }`:
      - Re-run `confirmChecks(d, result.problems ? { problems: result.problems, key: result.key, tree: result.tree } : null)`.
      - If the user cancels or picks **Open files**, stop.
      - If the user picks **Push anyway** (or if the fresh check finds no problems), update `checked` and retry the commit/push call (bound retries, e.g. loop while `checksChanged` up to 3 times before reporting that files keep changing).

### 2. P2.3 — Per-repository partial-copy flush status and dependent-command gating (`lib/materialize.js`, `extension.js`)

- In `lib/materialize.js`:
  - Add and export `flushPartialEntries({ entries, lockOf, syncOne, withLockSync, lockedCodes = [] })`:
    - Pure orchestration over an iterable of partial-copy entries (`{ plugin, ids, holder, hooksDisabled }`).
    - Returns `{ repos: Map<repoKey, RepoFlushResult>, toSource: boolean, retry: string }`.
    - Each `RepoFlushResult` has:
      - `status`: `'ok' | 'conflict' | 'busy' | 'error'` (severity order: `'error'` > `'busy'` > `'conflict'` > `'ok'`).
      - `toSource`: boolean
      - `plugins`: array of plugin names touched
      - `conflicts`: array of `{ plugin: string, files: string[] }` (populated when `conflicts.length > 0`)
      - `errors`: array of `{ plugin: string, message: string, code: string }`
      - `busy`: array of plugin names whose repo lock was busy
    - When `withLockSync` returns `{ kind: 'busy' }`: record `busy` for that repo, set `retry = 'another window holds the sync lock'`, and continue to other repositories (do not abort the loop!).
    - When `syncOne(entry)` throws `err`: record `{ plugin: entry.plugin.name, message: err.message, code: err.code || '' }` for that repo; if `lockedCodes.includes(err.code)` set `retry = err.code`; continue to other repositories.
  - Add and export `flushBlockMessage(repoResult, { action, allowConflicts = false } = {})`:
    - Returns `null` when `!repoResult || repoResult.status === 'ok'` or (`allowConflicts && repoResult.status === 'conflict'`).
    - Otherwise returns a clear user-facing error message naming the affected plugin(s) and file(s) / reason:
      - `busy`: `Cannot ${action}: another Cursor window holds the sync lock for ${plugins}. Try again in a moment.`
      - `error`: `Cannot ${action}: pending edits in ${plugins} could not be synced to the repository (${firstError}). Fix the issue and try again.`
      - `conflict`: `Cannot ${action}: unresolved partial-copy conflicts in ${plugins} (${listedFiles}). Resolve them first.`
- In `extension.js`:
  - `syncPartials()` delegates to `flushPartialEntries(...)`, calls `copyRetry.finishSync({ retry })`, updates conflicts/status/changes as before, and returns `{ repos, toSource, retry }`.
  - `flushPartials()` returns `await enqueue(syncPartials)` (the `{ repos, toSource, retry }` object).
  - Add helper `ensureFlushed(flushed, repoKey, opts)`: calls `flushBlockMessage(flushed?.repos?.get(repoKey), opts)`; if non-null, logs it, shows `ui.showErrorMessage('Team plugins: ' + msg)`, and returns `false`; else `true`.
  - Gate all 7 `flushPartials()` callers on **only their target repository** (so unrelated repositories stay usable):
    1. `pickToContribute`: save `const flushed = await flushPartials()`, then after `d` is chosen, `if (!ensureFlushed(flushed, d.key, { action: 'commit and push' })) return undefined;`.
    2. `newBranchFlow`: if `flushCopies`, `const flushed = await flushPartials(); if (!ensureFlushed(flushed, d.key, { action: 'create a branch' })) return '';`.
    3. `mergeDefaultCommand`: `const flushed = await flushPartials(); if (!ensureFlushed(flushed, d.key, { action: 'merge the default branch' })) return;`.
    4. `editMarketplace`: `const flushed = await flushPartials(); if (!ensureFlushed(flushed, d.key, { action: 'edit marketplace.json', allowConflicts: true })) return null;` (or return `{ error: msg }`).
    5. `moveDraftCommand`: `const flushed = await flushPartials(); if (!ensureFlushed(flushed, plugin.repoKey, { action: 'move this draft' })) return;`.
    6. `renameCommand`: `const flushed = await flushPartials(); if (!ensureFlushed(flushed, repo.key, { action: 'rename' })) return;`.
    7. `discardLocalChanges`: `const flushed = await flushPartials();` then after `d` is chosen, `if (!ensureFlushed(flushed, d.key, { action: 'discard local changes', allowConflicts: true })) return;`.

### 3. P2.5 — Per-server MCP authorship (`lib/updates.js`, `extension.js`)

- In `lib/updates.js`:
  - Add helper `mcpServerCommit({ run, repoDir, item, commits, cache })`:
    - `paths = mcpPaths(item.path)` (e.g. `['plugins/review/mcp.json', 'plugins/review/.mcp.json']`).
    - Filter `commits` (newest first, from `git.commits`) to those that touched any file in `paths`.
    - Helper `readEntryAt(rev)`: for each `p` in `paths`, read `${rev}:${p}` via `git show` (`{ trim: false }`), caching results in `cache` (a `Map<string, { ok: boolean, text: string | null }>` keyed by `${rev}:${p}`). Note: if `git show` fails because the path did not exist at `rev` (exit code 128 with `does not exist` / `exists on disk, but not in` / `Path .* not in`), cache `{ ok: true, text: null }` (absent); for any other error, cache `{ ok: false, text: null }`.
      - Return `{ ok: true, entry: serverEntry(text, item.name) }` (first file in `paths` that defines `item.name`, else `undefined`), or `{ ok: false }` if any file read failed unexpectedly.
    - Walk the touching commits from newest to oldest:
      - For commit `c`:
        - Read `after = await readEntryAt(c.hash)`. If `!after.ok`, return `{ commit: null, uncertain: true }`.
        - Check parent: run `git rev-parse --verify --quiet ${c.hash}^` (or inspect parents; if no parent — root commit — `before = { ok: true, entry: undefined }`, else `before = await readEntryAt(`${c.hash}^`)`). If `!before.ok`, return `{ commit: null, uncertain: true }`.
        - Compare `after.entry` and `before.entry` with `isDeepStrictEqual`.
        - If they differ: return `{ commit: c, uncertain: false }`! That commit is the newest commit that actually added, edited, or removed this specific MCP server!
    - If no commit in `commits` (up to `LOG_LIMIT`) changed `item.name`: return `{ commit: null, uncertain: true }`.
  - Export `resolveMcpChanges({ run, repoDir, mcpItems, commits })`:
    - Runs `mcpServerCommit` for each MCP item in `mcpItems` (sharing one `cache` Map so each `rev:path` is read at most once!).
    - Returns `Map<id, commit>` (setting `id -> commit` only when `!uncertain && commit`, and deleting/omitting `id` when uncertain so `computeMarks` does NOT attribute it to `self`!).
  - In `extension.js` (`updateRepo`):
    - After `const last = updates.lastChanges(paths, git.commits);`:
    - Collect MCP items that need per-server attribution:
      - Any current MCP item in `items` whose `fps.get(item.id)` differs from `record?.items?.[item.id]?.oid` (or is new), OR any removed MCP item in `record?.items` not in `items`, OR any MCP item whose `last.get(id)` is from `git.commits` where another server exists in the same file (actually: running `resolveMcpChanges` for all MCP items whose `mcpPaths` were touched by `git.commits` when `record` exists — or for all changed/new/removed MCP items plus any MCP item with a commit in `last` — is very fast because `cache` reads each `commit:mcp.json` once! To keep it fast and exact for both tooltips and `computeMarks`, run `resolveMcpChanges` for all MCP items in `items` and removed MCP items in `record?.items` when `git.commits.length > 0`, and cache the resulting `mcpLast` on `git` by `head` so repeated applies at the same `HEAD` do zero extra git calls!).
    - Merge `mcpLast` into `last`: for each MCP item id, if `mcpLast.has(id)` set `last.set(id, mcpLast.get(id))`, else `last.delete(id)` (so uncertain ownership never falsely matches `self`!).

### 4. P2.6 — Merge compatible per-file skill acknowledgements (`lib/updates.js`, `extension.js`)

- In `lib/updates.js`:
  - Add helper `sameSkillBase(a, b)`:
    - Returns true when both `a` and `b` are non-null objects and have equal `oid`, `commit`, `path`, `kind`, `name`, `root` (`Boolean(a.root) === Boolean(b.root)`), `seenPath`, `seenName` (ignoring `files`).
  - Extend `mergeSeen(record, changes)`:
    - Existing change shape `{ id, previous, entry }` continues to work identically.
    - New change shape `{ id, previous, seeFiles: { item, rels, seen, headFiles, headTree, head } }`:
      - Look up `current = items[id]`.
      - If `!current`: skip (item was removed or baseline reset).
      - If `current.oid === headTree && !hasOverrides(current, item)`: skip (skill is already completely seen at `headTree`; never revive a completed entry!).
      - If `!sameSkillBase(current, previous)`: skip (entry was superseded by a different base revision or rename; keep revision guard!).
      - Compute `latestChanges = fileChanges({ seen, seenTree: current.oid, head: headFiles, files: current.files })`.
      - If `latestChanges.size === 0`: fold to `items[id] = entryOf(item, headTree, head)`, set `changed = true`, continue.
      - If `!rels.some((rel) => latestChanges.has(rel))`: skip (all requested `rels` were already acknowledged by another window).
      - Compute `next = seeFiles({ entry: current, item, rels, changes: latestChanges, headTree, head })`.
      - If `!isDeepStrictEqual(current, next)`: `items[id] = next; changed = true;`.
- In `extension.js` (`markFilesSeen`):
  - Pass `{ id: item.id, previous: u.record.items[item.id], seeFiles: { item, rels, seen: u.trees.get(u.record.items[item.id].oid), headFiles: updates.skillFiles(u.git.tree, u.git.modes, item.path), headTree: u.fps.get(item.id), head: u.git.head } }` to `writeSeenChanges`.
  - Guard: if `u.trees.get(u.record.items[item.id]?.oid)` is missing (fallback), keep the existing direct `entry: updates.seeFiles(...)` path.

### 5. P2.7 — Bound polling interval and cancel offline retry (`package.json`, `lib/polling.js`, `extension.js`)

- In `package.json`:
  - Add `"maximum": 10080` to `teamPlugins.updateIntervalMinutes` (7 days). Update description to note the range (0 = disabled; 5 to 10080 minutes when enabled).
- Create `lib/polling.js`:
  - Constants:
    - `MIN_INTERVAL_MINUTES = 5`
    - `MAX_TIMER_MS = 2147483647` (32-bit signed max)
    - `MAX_INTERVAL_MINUTES = Math.floor(MAX_TIMER_MS / 60000)` (`35791`)
    - `OFFLINE_RETRY_MS = 5 * 60 * 1000`
  - `normalizeIntervalMinutes(raw)`:
    - Convert `Number(raw)`. If `!Number.isFinite(n) || n <= 0`, return `0`.
    - Clamp to `[MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES]`: `Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, Math.floor(n)))` (or `Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, n))` — wait: keep fractional values like `5.5` or floor? `Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, n))` and `Math.min(MAX_TIMER_MS, Math.round(minutes * 60000))` guarantees `delayMs <= MAX_TIMER_MS` even for `35791.9`!).
  - `pollDelayMs(raw)`:
    - Returns `0` when disabled (`normalizeIntervalMinutes(raw) === 0`), else `Math.min(MAX_TIMER_MS, Math.round(normalizeIntervalMinutes(raw) * 60000))`.
  - `createPollingController({ setIntervalFn, clearIntervalFn, setTimeoutFn, clearTimeoutFn, offlineRetryMs = OFFLINE_RETRY_MS })`:
    - Manages `timer` and `offlineTimer` cleanly with methods `update({ minutes, hasManaged, hasOffline, onTick })` and `dispose()`:
      - Always clears existing `timer`.
      - When `pollDelayMs(minutes) === 0` or `!hasManaged`: clears `offlineTimer` too and returns!
      - When enabled (`delayMs > 0` and `hasManaged`): starts `timer = setIntervalFn(() => onTick(delayMs), delayMs)`.
      - `scheduleOffline({ minutes, hasOffline, onTick })`: clears existing `offlineTimer`; only schedules a new `offlineTimer` if `pollDelayMs(minutes) > 0 && hasOffline`.
- In `extension.js`:
  - Replace raw `timer` / `offlineTimer` management in `startTimer()`, `scheduleOfflineRetry()`, `deactivate()`, and the `teamPlugins.updateIntervalMinutes` config listener with `lib/polling.js`.
  - Ensure changing `teamPlugins.updateIntervalMinutes` to `0` stops BOTH `timer` and `offlineTimer` immediately!

### 6. P3.1 — Normalize preset IDs in `renamePresetIds` (`lib/presets.js`)

- In `lib/presets.js`:
  - Add `const normalizeId = (id) => id.trim();`
  - Use `normalizeId` in `parsePresets` (already does `entry.trim()`).
  - In `renamePresetIds(raw, oldId, newId)`:
    - Normalize `from = String(oldId).trim()` and `to = String(newId).trim()`.
    - For each string `entry` in `v.enable`:
      - `const id = entry.trim();`
      - If `id === from`: return `to`.
      - If `id.startsWith(`${from}/`)`: return `to + id.slice(from.length)`.
      - Otherwise: return `id` (or keep `entry`? Wait: if `" docs "` wasn't renamed, normalizing or keeping `id` makes `seen` deduplicate `" review "` and `"review"` cleanly! Wait: for non-matching entries, if `seen` tracks `entry.trim()`, then `" docs "` and `"docs"` deduplicate without unnecessarily rewriting unrelated whitespace, OR normalizing to `id` ensures consistency. Let's deduplicate by `entry.trim()` and for renamed entries emit the trimmed `to` / `to + id.slice(from.length)`!).

## Impact

- `lib/contribute.js`: `commitAndPush` and `createBranch` gain an optional `beforeCommit` callback; existing callers passing no `beforeCommit` behave identically.
- `lib/materialize.js`: adds `flushPartialEntries` and `flushBlockMessage`; `syncCopy` itself is unchanged.
- `lib/updates.js`: `mergeSeen` gains support for the `seeFiles` change shape while keeping `{ id, previous, entry }` backwards-compatible; adds `resolveMcpChanges`.
- `lib/polling.js`: new pure module, zero `vscode` dependency.
- `lib/presets.js`: `renamePresetIds` now matches trimmed IDs and deduplicates by trimmed ID.
- `extension.js`: updates the 7 `flushPartials` call sites, `confirmChecks` / `commitAndPushCommand` / `newBranchFlow`, `updateRepo` / `markFilesSeen`, and `startTimer` / `scheduleOfflineRetry` / `deactivate`.

## Not handled

- Architecture B (shared checkout gate for `60-review-executable-updates.md`), Architecture C (extracting untouched `extension.js` workflows), and Architecture D (refresh coalescing / catalog reuse): deferred to a follow-up request per user decision.
- Version bump (`package.json` stays `1.0.16`).

## Tests

1. `test/checks.test.js`:
   - `problemsKey` produces deterministic, order-preserving keys and distinguishes different files, lines, severities, and messages.
2. `test/contribute.test.js` & `test/contribute-branch.test.js`:
   - `commitAndPush` with `beforeCommit` returning `{ ok: false, problems, key }` stops before staging/committing/pushing, leaves index clean, and returns `{ kind: 'checksChanged', problems, key, tree }`.
   - `commitAndPush` where a file with conflict markers is added after the initial check stops for a fresh decision and does not push it; once approved for that exact tree, succeeds.
   - `createBranch` (both `follow: true` and `follow: false`) with `beforeCommit` returning `{ ok: false }` stops without committing or pushing and leaves the checkout untouched.
3. `test/materialize.test.js`:
   - `flushPartialEntries` with one repo busy (`withLockSync` returns `{ kind: 'busy' }`) and another repo healthy: busy repo reports `status: 'busy'`, healthy repo reports `status: 'ok'` and still syncs.
   - `flushPartialEntries` with a file read error (`syncOne` throws `EACCES`/`ENOENT`): reports `status: 'error'` with plugin name and error message; retry after fixing succeeds and carries pending edit.
   - `flushPartialEntries` with conflicts reports `status: 'conflict'` with affected plugin and files; `flushBlockMessage` blocks contribution/rename/move/branch/merge and allows discard (`allowConflicts: true`) while still blocking discard on `busy`/`error`.
4. `test/updates.test.js`:
   - P2.5: two commits by different authors touching different servers (`lint` by Alice, then `tickets` by Bob where `self === bob@example.com`) in the same `mcp.json`: `resolveMcpChanges` attributes `lint` to Alice and `tickets` to Bob; `computeMarks` keeps `lint` marked `updated` (and its seen record stays at the last version Bob saw so its diff starts there) while auto-marking `tickets` seen.
   - P2.5 uncertain ownership (truncated commit history or unreadable commit): `resolveMcpChanges` omits the server so `computeMarks` keeps the update mark instead of auto-marking seen.
   - P2.6: `mergeSeen` with `seeFiles` from two windows starting from the same summary at the same `HEAD`:
     - Window 1 acknowledges file A, Window 2 acknowledges file B -> both A and B are acknowledged, third unseen file C stays unmarked (in both orders A-then-B and B-then-A).
     - Acknowledging the last remaining file C folds the entry back into a plain `entryOf(item, headTree, head)`.
     - After completion, a stale `seeFiles` for A does NOT revive the completed entry.
     - If the base entry changed (superseded `oid`/`commit`), `mergeSeen` skips the update.
5. `test/polling.test.js` (new):
   - `pollDelayMs`: `0` -> `0`, negative -> `0`, `NaN` -> `0`, `Infinity` -> `0`, `1` -> `300000` (5 min), `5` -> `300000`, `35791` -> `2147460000`, `43200` -> `2147460000` (clamped, no overflow), `1e9` -> `2147460000`.
   - `createPollingController`: disabling polling (`minutes: 0`) clears both the periodic interval AND any pending offline retry timer; re-enabling starts the interval without overflow.
6. `test/presets.test.js`:
   - `renamePresetIds` with surrounding spaces on plugin ID (`" review "`) and item ID (`" review/skills/code-review "`): both are renamed cleanly.
   - Duplicates after normalization (`[" review ", "review"]` or `[" review ", "reviewed"]` when renaming `review` -> `reviewed`): deduplicated to a single `"reviewed"`.

## Keep in step

- `package.json`: add `"maximum": 10080` to `teamPlugins.updateIntervalMinutes` and mention the range in its description.
- `README.md`: update the `teamPlugins.updateIntervalMinutes` row/description to mention the valid range (5–10080 minutes when enabled, `0` disables polling and retries).
- `docs/development.md`: update line 1106 (replace the old MCP attribution limitation with the new per-server attribution behavior and note that truncated/unreadable history keeps the mark).
- `docs/code-shape.md`: note per-repository partial-copy flush gating, under-lock pre-commit validation, and polling timer clamping.
- `AGENTS.md`: add `polling` (`normalizeIntervalMinutes`, `pollDelayMs`, `createPollingController`) and `materialize` (`flushPartialEntries`, `flushBlockMessage`) and `updates` (`resolveMcpChanges`) to the Layout section, keeping `AGENTS.md` under 24,000 bytes.

## Commands

```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js
```

## Hand checks

None: all 6 fixes are pure logic or extension orchestration fully covered by the Node unit tests (`node scripts/test.js`) and the isolated Cursor live scenarios (`node scripts/live-test.js`). No new live scenario is needed because existing `contribute`, `updates`, `presets`, and `partial-copy` scenarios exercise the live extension wiring while the new edge cases (busy lock, read failure, concurrent seen merge, timer overflow, per-server git history, trimmed preset rename) are deterministic and directly tested in Node.

## Don't

- Do not commit.
- Do not edit `.requests/62-review-p2-p3-fixes.md` or `.requests/62-review-p2-p3-fixes.plan.md`.
- Do not change files outside those listed in Context/Tests/Keep in step without reporting it.
- Do not require `vscode` anywhere under `lib/` or `scripts/`.
- Do not bump `package.json` version (stays `1.0.16`).
- Fix all Biome lint warnings (no unused variables/parameters; prefix unused positional parameters with `_`).

## Changes after review

- `extension.js` (`updateRepo`): fixed removed MCP item filter from `!paths.has(id)` (always false because `paths` already included removed entries) to `!items.some((i) => i.id === id)` and keyed `git.mcpLast` by `mcpLastKey`.
- `extension.js` (`confirmChecks`, `makeBeforeCommit`): preserved `checkFailedApproved` and caught errors inside `makeBeforeCommit` so a pre-approved `changedPaths` failure does not reject inside `withLock`.
- `extension.js` (`pickToContribute`, `discardLocalChanges`): included repositories with a blocking partial-copy flush failure in `pickRepo`'s filter so command-palette invocations report the flush failure even when no clone changes exist yet.
- Claude CLI review follow-up fixes:
  - `lib/contribute.js` & `extension.js` (M1, L1): preserved `problems: undefined` when `beforeCommit` fails with an error message, showed the error modal (`Push anyway`) in `confirmChecks`, and stopped prompting on the final retry attempt (`attempt === 2`).
  - `lib/updates.js` & `extension.js` (M2): skipped `resolveMcpChanges` on baselines (`record === null`) and unchanged MCP items, and stopped history walks at `record.items[id].commit` (`stopAt`).
  - `lib/polling.js` & `test/polling.test.js` & `docs/code-shape.md` (L2): aligned runtime `MAX_INTERVAL_MINUTES` to `10080` matching `package.json` and `README.md`.
  - `README.md`, `AGENTS.md`, `docs/code-shape.md` (L3, L4, L5 note): documented partial-copy flush refusals, added `problemsKey` to `AGENTS.md`, and noted initial `problemsKey` binding / rare index states.
  - `test/contribute.test.js`, `test/contribute-branch.test.js`, `test/materialize.test.js`, `test/updates.test.js` (M3): added tests for `write-tree` mismatch (`contentChanged`), `beforeCommit` error without `problems`, `follow: false` exact tree check, real `syncCopy` + `withLockSync` flush retry, and P2.5 removed-server / `.mcp.json` pair / non-root add / unreadable `git show` / `stopAt` cases.
