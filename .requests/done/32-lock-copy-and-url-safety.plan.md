# Plan 32: Fix stale-lock takeover, unlocked partial-copy creation, and URL credential handling

## Context

- Repository: `cursor-team-plugins`
- Request: `32-lock-copy-and-url-safety.md` (P1 items 1–3 from `03-bugs.md`)
- Workflow notes: `.claude/implement.md`
- Version: `0.9.3` (unchanged on this branch; version bumps happen on `main` at release)
- Files involved:
  - `lib/sync.js`: `acquireLock` (lines 51–84), `releaseLock` (lines 86–92), `withLock` (lines 122–147), `withLockSync` (lines 150–160)
  - `lib/materialize.js`: new helpers `syncCopyLocked` and `createCopyRetry` (near exports, lines 1042–1052)
  - `lib/remoteErrors.js`: `TRANSPORT` (line 202), `withoutCredentials` (lines 222–227), exports (line 254)
  - `lib/repos.js`: `normalizeUrl` (lines 20–51), `listRepos` (lines 174–237)
  - `lib/newRepo.js`: `isLocalPath` (lines 974–979), `urlError` (lines 982–1004)
  - `extension.js`: `rawRepos` (lines 202–218), `doApply` (lines 685–748), `scheduleCopyRetry` (lines 871–885), `syncPartials` (lines 1462–1505), `stopCopyWatcher` (lines 1557–1570), `testIdle` (lines 4762–4793)
  - Tests: `test/sync.test.js`, `test/materialize.test.js`, `test/repos.test.js`, `test/newRepo.test.js`, `test/live/selection.live.js`
  - Docs: `docs/code-shape.md`, `docs/development.md`, `AGENTS.md`

## Measured facts (don't measure them again)

- **Stale-lock takeover race reproduced** (Node 24, Windows, 2026-11-29):
  With a backdated stale lock file `x.lock`, injecting a replacement `fs.unlinkSync(lock); fs.writeFileSync(lock, 'caller-a-fresh')` inside `fs.statSync` right after caller B observes the stale `mtimeMs`:
  `RACE_REPRO: { callerBGotLock: true, lockContent: '17152 2026-11-29T11:10:51.270Z' }` — caller B deleted caller A's fresh lock and acquired its own.
- **URL credential leaks and validation bypasses reproduced** (Node 24, 2026-11-29):
  - `https://u:p@ss@host/o/r` -> `withoutCredentials`: `https://host/o/r`, current `normalizeUrl`: `ss@host/o/r` (leaks password suffix).
  - `https::https://u:p@host/o/r` -> `withoutCredentials`: `https::https://host/o/r`, current `normalizeUrl`: `https/:https:/u:p@host/o/r`, current `urlError`: `""`.
  - `https::https:/u:p@host/o/r` -> `withoutCredentials`: `https::https:/host/o/r`, current `normalizeUrl`: `https/:https:/u:p@host/o/r`, current `urlError`: `""`.
  - `https:///u:p@host/o/r` -> `withoutCredentials`: `https:///host/o/r`, current `normalizeUrl`: `https/u:p@host/o/r`, current `urlError`: `""`.
  - `https::https://u:p@ss@host/o/r` -> `withoutCredentials`: `https::https://host/o/r`, current `normalizeUrl`: `https/:https:/u:p@ss@host/o/r`, current `urlError`: `""`.
  - `ssh://user@corp:pass@host/r.git` -> `withoutCredentials`: `ssh://user@corp@host/r.git`, current `normalizeUrl`: `ssh/user@corp:pass@host/r`, current `urlError`: `""`.
  - `ssh://user@corp@host/r.git` -> `withoutCredentials`: `ssh://user@corp@host/r.git`, current `normalizeUrl`: `corp@host/r`, current `urlError`: `""`.
  - `ssh://user:p@ss@host/r.git` -> `withoutCredentials`: `ssh://user@host/r.git`, current `normalizeUrl`: `ss@host/r`.
  - `ext::ssh://git:pw@host/r.git` -> `withoutCredentials`: `ext::ssh://git@host/r.git`, current `normalizeUrl`: `ext/:ssh:/git:pw@host/r`, current `urlError`: `""`.
  - `ext::ssh://user@corp:pw@host/r.git` -> `withoutCredentials`: `ext::ssh://user@corp@host/r.git`, current `normalizeUrl`: `ext/:ssh:/user@corp:pw@host/r`, current `urlError`: `""`.
  - `myhost:/srv/git/r.git` -> current `normalizeUrl`: `myhost/srv/git/r` (must remain unchanged).
  - `C:/dir@work/r.git` -> current `normalizeUrl(..., 'win32')`: `file:c:/dir@work/r.git` (must remain unchanged).
- **Project facts that apply (from `.claude/implement.md`):**
  - `seenWatcher` (`extension.js:2053`) watches `*.json`, so `*.json.lock.recover` does not trigger spurious watcher events.
  - `syncCopy` builds a missing copy into a temporary staging folder and renames it into place, so `fs.existsSync(copyRoot)` stays `false` until the initial copy exists.
  - `testIdle` (`extension.js:4777`) waits while a copy-retry timer is pending.
  - Standalone Biome 2.6.9 runs with `--error-on-warnings`: zero warnings allowed.

## Design

### 1. Ownership-safe stale-lock recovery (`lib/sync.js`)

Add `const crypto = require('crypto');` at top of `lib/sync.js`.

Add internal helpers:
- `makeLockToken()`: returns `${process.pid} ${new Date().toISOString()} ${crypto.randomBytes(8).toString('hex')}`.
- `writeLockFile(file, content)`: opens `file` with `fs.openSync(file, 'wx')`, writes `content` with `fs.writeSync`, closes `fd` in `finally`.
- `isStaleLock(file, staleMs)`:
  - Calls `fs.statSync(file)`.
  - On catch: returns `'vanished'` if `err.code === 'ENOENT'`, else `'fresh'` (never delete on `EPERM` or other stat errors).
  - Returns `Date.now() - st.mtimeMs > staleMs ? 'stale' : 'fresh'`.
- `acquireRecoveryLock(recoverFile, staleMs)`:
  - Creates `recoverToken = makeLockToken()`.
  - Loops up to 2 attempts:
    1. Tries `writeLockFile(recoverFile, recoverToken)` -> returns `recoverToken`.
    2. On `err`: if `err.code !== 'EEXIST'` returns `null`.
    3. Checks `const state = isStaleLock(recoverFile, staleMs)`:
       - `'vanished'` -> `continue`.
       - `'fresh'` -> returns `null` (another caller is actively recovering).
       - `'stale'` -> `fs.unlinkSync(recoverFile)` (ignoring `ENOENT`; on any other error returns `null`), then continues to second attempt.
  - Returns `null` if both attempts fail.
- `acquireLockToken(lockFile, staleMs = 10 * 60 * 1000)`:
  - Creates `token = makeLockToken()`.
  - Loops `for (let attempt = 0; attempt < 3; attempt++)`:
    1. Tries `writeLockFile(lockFile, token)` -> returns `token`.
    2. On `err`: if `err.code !== 'EEXIST'` throws `err`.
    3. `const state = isStaleLock(lockFile, staleMs)`:
       - `'vanished'` -> `continue` (never deletes a lock that vanished between `open` and `stat`).
       - `'fresh'` -> returns `null`.
    4. Stale lock recovery under exclusive `${lockFile}.recover`:
       - `const recoverFile = `${lockFile}.recover`;`
       - `const recoverToken = acquireRecoveryLock(recoverFile, staleMs);`
       - If `!recoverToken`, returns `null`.
       - Inside `try ... finally { releaseLock(recoverFile, recoverToken); }`:
         a. Re-check `const recheck = isStaleLock(lockFile, staleMs)`.
         b. If `recheck === 'fresh'`, returns `null` (another caller replaced it with a fresh lock; do not touch `lockFile`).
         c. If `recheck === 'stale'`, `fs.unlinkSync(lockFile)` (ignoring `ENOENT`; on any other error, returns `null`).
         d. Claim `lockFile` while still holding `recoverFile`: try `writeLockFile(lockFile, token)` -> returns `token`. On `EEXIST`, returns `null` (a live caller claimed `lockFile` in the gap; leave it untouched). Rethrow non-`EEXIST` errors.
  - After loop, returns `null`.

Public functions (backwards-compatible signatures):
- `acquireLock(lockFile, staleMs = 10 * 60 * 1000)`: returns `acquireLockToken(lockFile, staleMs) !== null`.
- `releaseLock(lockFile, token)`:
  - If `token !== undefined`: reads `fs.readFileSync(lockFile, 'utf8')`; if content !== `token`, returns without unlinking (catch read errors and return).
  - Unlinks `lockFile` inside `try/catch` (errors ignored).
- `withLock({ lockFile, repo, log = () => {}, heartbeatMs = LOCK_HEARTBEAT_MS }, fn)`:
  - Calls `const token = acquireLockToken(lockFile); if (!token) return { kind: 'busy' };`.
  - Heartbeat callback checks `fs.readFileSync(lockFile, 'utf8') !== token` before calling `fs.utimesSync(lockFile, now, now)` (all inside `try/catch`).
  - `finally` clears interval and calls `releaseLock(lockFile, token)`.
- `withLockSync(lockFile, fn)`:
  - Calls `const token = acquireLockToken(lockFile); if (!token) return { kind: 'busy' };`.
  - `finally` calls `releaseLock(lockFile, token)`.

### 2. Locked initial partial-copy build and `doApply` retry escalation (`lib/materialize.js`, `extension.js`)

In `lib/materialize.js`:
- Require `{ removeTree, withLockSync: defaultWithLockSync }` from `./sync` (replace existing `const { removeTree } = require('./sync');`).
- Define `const LOCKED_CODES = ['EBUSY', 'EPERM', 'EACCES'];`.
- Export `syncCopyLocked({ lockFile, copyRoot, syncOne, keep, withLockSync = defaultWithLockSync, existsSync = fs.existsSync, lockedCodes = LOCKED_CODES })`:
  - Inside `try`:
    - `const locked = withLockSync(lockFile, syncOne);`
    - If `locked.kind === 'done'`: return `{ path: locked.value, retry: '', retryApply: false, error: null }`.
    - If `existsSync(copyRoot)`: return `{ path: keep(), retry: 'another window holds the sync lock', retryApply: false, error: null }`.
    - Return `{ path: null, retry: 'another window holds the sync lock', retryApply: true, error: null }` (never calls `syncOne()` or `keep()`).
  - Inside `catch (err)`:
    - `const retryable = lockedCodes.includes(err.code);`
    - If `!existsSync(copyRoot)`: return `{ path: null, retry: retryable ? err.code : '', retryApply: retryable, error: err }`.
    - Return `{ path: keep(), retry: retryable ? err.code : '', retryApply: false, error: err }`.
- Export `createCopyRetry({ delayMs, maxRetries, onSync, onApply, log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout })`:
  - State: `let timer = null; let retries = 0; let needsApply = false;`.
  - `schedule(reason, { apply = false } = {})`:
    - If `apply`, `needsApply = true`.
    - If `timer`, return (existing armed timer will escalate to `onApply` if `needsApply` is now `true`).
    - If `retries >= maxRetries`:
      - `log(\`partial-copy sync still failing after \${maxRetries} retries (\${reason}): the next change retries it\`);`
      - `retries = 0; needsApply = false; return;`
    - `retries++;`
    - `timer = setTimer(() => { timer = null; const runApply = needsApply; needsApply = false; (runApply ? onApply : onSync)(); }, delayMs);`
  - `finishApply({ retry = '', retryApply = false } = {})`:
    - If `retryApply`: `schedule(retry || 'another window holds the sync lock', { apply: true });`
    - Else if `retry`: `needsApply = false; schedule(retry, { apply: false });`
    - Else: `stop();`
  - `finishSync({ retry = '' } = {})`:
    - If `retry`: `schedule(retry, { apply: false });` (keeps `needsApply` if `doApply` previously set it).
    - Else if `!needsApply`: `retries = 0;` (does not cancel a pending `doApply` retry for a deferred initial copy).
  - `stop()`:
    - If `timer`: `clearTimer(timer); timer = null;`
    - `retries = 0; needsApply = false;`
  - `pending()`: returns `timer !== null`.
  - Return `{ schedule, finishApply, finishSync, stop, pending }`.

In `extension.js`:
- Import `syncCopyLocked` and `createCopyRetry` from `./lib/materialize`.
- Replace module-level `copyRetryTimer` and `copyRetries` (lines 130–131) and `scheduleCopyRetry` (lines 871–885) with:
  ```js
  const copyRetry = createCopyRetry({
    delayMs: COPY_RETRY_MS,
    maxRetries: COPY_RETRY_MAX,
    onSync: () => enqueue(syncPartials),
    onApply: () => enqueue(doApply),
    log,
  });
  ```
- In `doApply` (lines 688–729):
  - Track `let retry = ''; let retryApply = false;`.
  - Inside the `desiredRegistrations` callback, replace the `try/catch` block (lines 706–725) with:
    ```js
    const res = syncCopyLocked({
      lockFile: d.lockFile,
      copyRoot,
      syncOne,
      keep,
      lockedCodes: LOCKED_CODES,
    });
    if (res.error) {
      log(`cannot build the filtered copy of ${plugin.name}: ${res.error.message}`);
    }
    if (res.retry) {
      retry = res.retry;
    }
    if (res.retryApply) {
      retryApply = true;
    }
    return res.path;
    ```
  - After `desiredRegistrations`: call `copyRetry.finishApply({ retry, retryApply });`.
- In `syncPartials` (lines 1491–1495): replace the `if (retry) { scheduleCopyRetry(retry); } else { copyRetries = 0; }` block with `copyRetry.finishSync({ retry });`.
- In `stopCopyWatcher` (lines 1566–1569): replace clearing `copyRetryTimer` with `copyRetry.stop();`.
- In `testIdle` (line 4777): replace `copyRetryTimer ||` with `copyRetry.pending() ||`.

### 3. URL credential stripping, validation, and clone preservation (`lib/remoteErrors.js`, `lib/repos.js`, `lib/newRepo.js`, `extension.js`)

1. **`lib/remoteErrors.js`**:
   - Export `TRANSPORT` (line 202, `/^[a-z][a-z0-9+.-]*::/i`) alongside existing exports in `module.exports`.

2. **`lib/repos.js`**:
   - Import `{ withoutCredentials, TRANSPORT }` from `./remoteErrors`.
   - `normalizeUrl(url, platform = process.platform)`:
     - Start with `let s = withoutCredentials(String(url || '').trim());`.
     - `const hasTransport = TRANSPORT.test(s);`
     - `if (hasTransport) { s = s.replace(TRANSPORT, ''); }`
     - Keep `file://` and local path handling unchanged (lines 22–34).
     - Scheme regex:
       ```js
       const schemeRe = hasTransport
         ? /^([a-z][a-z0-9+.-]*):\/+(?:[^/?#]*@)?([^/:?#]+)(?::\d+)?(\/.*)?$/i
         : /^([a-z][a-z0-9+.-]*):\/\/+(?:[^/?#]*@)?([^/:?#]+)(?::\d+)?(\/.*)?$/i;
       ```
       - Matches `https://`, `https:///`, `ssh://user@corp@host/...`, and (after stripping `TRANSPORT`) `https:/host/...`.
       - Leaves SCP `myhost:/srv/git/r.git` untouched (`hasTransport === false` and only one `/`).
       - Greedy `(?:[^/?#]*@)?` strips any remaining `@`-containing username (e.g. `ssh://user@corp@host/r.git`).
     - Keep SCP fallback and path cleanup (`rest = rest.replace(...)`, `${host.toLowerCase()}/${rest}`) unchanged.
   - `listRepos({ repositories, localRepositories, drafts = '', pluginsRoot, storage, legacyOrigin = '', existingClones = [], platform = process.platform })`:
     - Build `existingKeys = new Set()` and `existingByNormalized = new Map()` from `existingClones` (`{ key, origin }`), sorting by `key` (lexicographic) so key selection is deterministic across windows:
       - Ignore entries with missing/empty `key` or `key === 'repo'` or `key === 'drafts'` or `key.startsWith('dup-')` or `key.includes('.tmp-')`.
       - Add valid `c.key` to `existingKeys`.
       - If `c.origin`, compute `n = normalizeUrl(c.origin, platform)` and append `c.key` to `existingByNormalized.get(n)`.
     - Maintain `takenKeys = new Set(['drafts', 'repo'])`.
     - For each non-duplicate managed repo that did not match `legacy`:
       ```js
       const canonical = `${safeFs(baseName(item.source)).slice(0, 40)}-${sha8(normalized)}`;
       if (existingKeys.has(canonical) && !takenKeys.has(canonical)) {
         key = canonical;
       } else {
         const match = (existingByNormalized.get(normalized) || []).find((k) => !takenKeys.has(k));
         key = match || canonical;
       }
       takenKeys.add(key);
       dir = P.join(pluginsRoot, 'repos', key);
       ```
     - Priority order for a managed repo:
       1. Duplicate of earlier configured repo (`dup-<i>`).
       2. 0.4 legacy clone `<pluginsRoot>/repo` when `legacy === normalized && !legacyTaken`.
       3. Existing clone at `canonical` key.
       4. Existing clone in `existingClones` whose `normalizeUrl(origin, platform) === normalized` (preserves unpublished work when a previously cloned URL's key changed).
       5. Fresh `canonical` key.

3. **`extension.js` (`rawRepos`)**:
   - Add helper `readExistingClones(pluginsRoot)`:
     - Reads directory entries of `path.join(pluginsRoot, 'repos')` with `{ withFileTypes: true }` (returns `[]` on error).
     - Skips non-directories, names containing `.tmp-`, and names starting with `dup-`.
     - For each directory, reads `path.join(reposDir, e.name, '.git', 'config')` (utf8, inside `try/catch`), extracts `origin = originUrl(cfgText)`, and if non-empty pushes `{ key: e.name, origin }`.
     - Sorts by `key` lexicographically and returns the array.
   - Pass `existingClones: readExistingClones(pluginsRoot)` to `listRepos(...)` in `rawRepos()`.

4. **`lib/newRepo.js`**:
   - Import `{ remoteResult, TRANSPORT }` from `./remoteErrors`.
   - `isLocalPath(t)`:
     ```js
     function isLocalPath(t) {
       return !TRANSPORT.test(t) && !SCHEME_URL.test(t) && !SCP_LIKE.some((re) => re.test(t));
     }
     ```
   - `urlError(text)`:
     - Keep empty check (`'Enter a Git URL'`) and leading `-` check (`"A Git URL can't start with -"`).
     - Replace the two credential regex checks (lines 990–996) with:
       ```js
       const core = t.replace(TRANSPORT, '');
       const auth = /^([a-z][a-z0-9+.-]+):\/+([^/?#]*)@/i.exec(core);
       if (auth) {
         const scheme = auth[1].toLowerCase();
         if (scheme === 'http' || scheme === 'https') {
           return 'Leave the user name and password out of the URL: git gets them from your credential manager.';
         }
         if (scheme !== 'file' && auth[2].includes(':')) {
           return 'Leave the password out of the URL: git gets it from your SSH agent or credential manager.';
         }
       }
       ```
     - Keep `[?#]` check and `isLocalPath(t) && !path.isAbsolute(t)` check unchanged.

## Impact

- `lib/sync.js` callers (`extension.js`, `lib/contribute.js`, `lib/updates.js`, `test/sync.test.js`, `test/contribute.test.js`, `test/remote.test.js`):
  - `acquireLock` still returns boolean; `releaseLock(lockFile)` still works with 1 argument; `withLock` and `withLockSync` return the same shapes. No caller changes needed.
- `lib/materialize.js` callers (`extension.js`, `test/materialize.test.js`):
  - Existing exports unchanged; two new exports (`syncCopyLocked`, `createCopyRetry`) wired into `extension.js`.
- `lib/remoteErrors.js` callers (`lib/repos.js`, `lib/newRepo.js`, `lib/sync.js`, `extension.js`):
  - Adding `TRANSPORT` to exports is purely additive.
- `lib/repos.js` callers (`extension.js`, `test/repos.test.js`):
  - `listRepos` defaults `existingClones = []`, so existing callers and tests without `existingClones` continue working unchanged. `extension.js:rawRepos` passes `existingClones`.
  - `normalizeUrl` produces identical outputs for all normal URLs, so existing normal clone keys, `state/`, `seen/`, `repo-names.json`, and deduplication are unaffected.
- `lib/newRepo.js` callers (`extension.js:3472`, `test/newRepo.test.js`):
  - `urlError` returns the same message strings for rejected URLs and `''` for valid URLs. No caller changes needed.

## Not handled

- P2/P3 bugs from `03-bugs.md` (IPv6 bracketed hosts in `normalizeUrl`, `LC_ALL=C` for localized git, `frontmatterField`, `createTeamRepository` re-entrancy, `writeState` temp filename, etc.) — out of scope for request 32.
- `addRepository` input validation (`extension.js:4093`) — settings keep user-typed URLs as documented in `docs/code-shape.md` and `docs/development.md`; credentials are stripped by `withoutCredentials`, `redactUrls`, and now `normalizeUrl`.

## Tests

Existing tests and fixtures must keep passing without modifying their expectations. Add regression tests:

1. **`test/sync.test.js`**:
   - **Deterministic stale-lock takeover race**: create a backdated stale `x.lock`; patch `fs.statSync` so that on the first stat of `x.lock` (when caller B sees it is stale), simulate caller A replacing `x.lock` with a fresh lock containing `'caller-a-fresh'`; assert `sync.acquireLock(lock)` returns `false`, `x.lock` still contains `'caller-a-fresh'`, and `x.lock.recover` does not exist.
   - **Mid-recovery gap race**: create a backdated stale `x.lock`; patch `fs.unlinkSync` so that right after unlinking `x.lock`, another caller creates a fresh `x.lock` containing `'caller-c-fresh'`; assert `sync.acquireLock(lock)` returns `false`, `x.lock` still contains `'caller-c-fresh'`, and `x.lock.recover` does not exist.
   - **Stale `.recover` lock recovery**: create both a backdated stale `x.lock` and a backdated stale `x.lock.recover`; assert `sync.acquireLock(lock)` returns `true`, `x.lock` exists, and `x.lock.recover` does not exist.
   - **Fresh `.recover` lock blocks takeover**: create a backdated stale `x.lock` and a fresh `x.lock.recover`; assert `sync.acquireLock(lock)` returns `false`, `x.lock` is untouched, and `x.lock.recover` still exists.
   - **Multi-process stale-lock race**: create a backdated stale `x.lock`; spawn 6 concurrent child `node` processes (`process.execPath`, `-e`) that all call `acquireLock(lock)` simultaneously, and if acquired, hold the lock briefly (~80 ms) while exclusively creating and removing an `active` sentinel file (failing if `active` already exists) and printing `ACQUIRED`. Assert zero child errors, at least 1 and at most 1 concurrent holder (zero overlap), and neither `x.lock` nor `x.lock.recover` remains afterwards.
   - **Ownership-safe `withLock` release and heartbeat**: inside `withLock({ lockFile, heartbeatMs: 20 })`, overwrite `lockFile` with `'other-owner'` and backdate its mtime; wait ~80 ms and exit `withLock`; assert `lockFile` still exists with content `'other-owner'` and its backdated mtime was not refreshed.

2. **`test/materialize.test.js`**:
   - **`syncCopyLocked`**:
     - Acquired lock (`withLockSync` runs `syncOne`) -> returns `{ path: copyRoot, retry: '', retryApply: false, error: null }`, does not call `keep`.
     - Busy lock + missing `copyRoot` (`existsSync` false) -> does NOT call `syncOne` and does NOT call `keep`; returns `{ path: null, retry: 'another window holds the sync lock', retryApply: true, error: null }`.
     - Busy lock + existing `copyRoot` (`existsSync` true) -> does NOT call `syncOne`, calls `keep`; returns `{ path: copyRoot, retry: 'another window holds the sync lock', retryApply: false, error: null }`.
     - `syncOne` throws `EBUSY` + missing `copyRoot` -> returns `{ path: null, retry: 'EBUSY', retryApply: true, error }`.
     - `syncOne` throws non-lock error (`EINVAL`) + missing `copyRoot` -> returns `{ path: null, retry: '', retryApply: false, error }`.
     - `syncOne` throws `EPERM` + existing `copyRoot` -> calls `keep`, returns `{ path: copyRoot, retry: 'EPERM', retryApply: false, error }`.
   - **`createCopyRetry`** (with fake timer callbacks):
     - `finishApply({ retry: 'busy', retryApply: true })` -> `pending()` is true; firing timer calls `onApply` (not `onSync`); clean `finishApply()` resets retries and clears timer.
     - Escalation: `finishSync({ retry: 'busy' })` arms timer, then `finishApply({ retry: 'busy', retryApply: true })` escalates the already-armed timer so firing it calls `onApply` (not `onSync`).
     - No premature cancel: `finishApply({ retry: 'busy', retryApply: true })` arms timer, then a clean `finishSync({ retry: '' })` leaves `pending()` true and firing timer still calls `onApply`.
     - Existing-copy retry: `finishApply({ retry: 'busy', retryApply: false })` fires `onSync`; clean `finishSync({ retry: '' })` resets retries.
     - Max retries cap: after `maxRetries` schedules, logs once and stops scheduling until next trigger.
     - `stop()` cancels pending timer and resets state.

3. **`test/repos.test.js`**:
   - **`normalizeUrl`**:
     - `https://u:p@ss@host/o/r` -> `'host/o/r'` (and equals `normalizeUrl('https://host/o/r')`)
     - `https::https://u:p@host/o/r` -> `'host/o/r'`
     - `https::https:/u:p@host/o/r` -> `'host/o/r'`
     - `https:///u:p@host/o/r` -> `'host/o/r'`
     - `https::https://u:p@ss@host/o/r` -> `'host/o/r'`
     - `ssh://user@corp:pass@host/r.git` -> `'host/r'`
     - `ssh://user@corp@host/r.git` -> `'host/r'`
     - `ssh://user:p@ss@host/r.git` -> `'host/r'`
     - `ext::ssh://git:pw@host/r.git` -> `'host/r'`
     - `ext::ssh://user@corp:pw@host/r.git` -> `'host/r'`
     - `https::git@host:o/r.git` -> `'host/o/r'`
     - `myhost:/srv/git/r.git` -> `'myhost/srv/git/r'` (unchanged)
     - `https://host/o/@scope/r.git` -> `'host/o/@scope/r'` (unchanged)
     - `file:///alice@work/team.git` (linux) -> `'file:/alice@work/team.git'` (unchanged)
     - Verify none of the normalized strings or keys contain any password/secret token.
   - **Normal URL key stability**: verify exact `key` values for `https://github.com/org/plugins.git`, `git@github.com:org/plugins.git`, `ssh://git@GitHub.com:22/org/plugins/` match expected `plugins-<sha8('github.com/org/plugins')>` (unchanged).
   - **`listRepos` with `existingClones`**:
     - Previously cloned `https://u:p@ss@host/o/r` on disk under an old key `{ key: 'r-deadbeef', origin: 'https://u:p@ss@host/o/r' }`: `listRepos` reuses `key: 'r-deadbeef'` and `dir` ending in `repos\\r-deadbeef` (both when configured with the credential URL and when configured with the cleaned URL `https://host/o/r`).
     - Previously cloned `https::https://u:p@host/o/r` under `{ key: 'r-cafe1234', origin: 'https::https://u:p@host/o/r' }`: reuses `key: 'r-cafe1234'`.
     - When the canonical key ALREADY exists in `existingClones` alongside another old clone, the canonical key wins.
     - When `legacyOrigin` matches, legacy `repo` still wins over `existingClones`.
     - Ignored entries in `existingClones` (`repo`, `drafts`, `dup-0`, `r-12345678.tmp-1`) are never reused.
     - Deduplication: configuring both `https://u:p@ss@host/o/r` and `https::https://u:p@host/o/r` marks the second as `duplicateOf` the first.

4. **`test/newRepo.test.js`**:
   - **`urlError`**:
     - Rejects transport-prefixed HTTP(S) credentials with the HTTP message:
       - `https::https://u:p@host/r.git`
       - `https::https://tok@host/r.git`
       - `https::https:/u:p@host/r.git`
       - `https:///u:p@host/r.git`
       - `git::http://u:p@ss@host/r.git`
     - Rejects non-HTTP URLs with a password even when username or password contains `@` or a transport prefix, with the SSH/password message:
       - `ssh://user@corp:pass@host/r.git`
       - `ssh://user:p@ss@host/r.git`
       - `ssh://user@corp:p@ss@host/r.git`
       - `ext::ssh://git:pw@host/r.git`
       - `ext::ssh://user@corp:pw@host/r.git`
       - `git+ssh://user@corp:pass@host/r.git`
     - Allows valid credential-free URLs (returns `''`):
       - `ssh://git@host/r.git`
       - `ssh://user@corp@host/r.git`
       - `git@host:o/r.git`
       - `https::https://host/r.git`
       - `ext::ssh://git@host/r.git`
       - `https://host/o/@scope/r.git`
       - `file:///alice:bob@work/r.git`

5. **`test/live/selection.live.js`**:
   - After the existing steps (where `team-test:review` is registered from a filtered copy `copy` with `security-check` excluded):
     1. Obtain the repo key from `hook.states()[0].key` and build `lockFile = path.join(hook.storage, 'locks', `${key}.lock`)` and `filteredRoot = path.join(hook.storage, '.cursor', 'plugins', 'filtered')`.
     2. Record existing folders in `filteredRoot` (`before = new Set(fs.readdirSync(filteredRoot))`).
     3. Hold the lock (`fs.writeFileSync(lockFile, 'held-by-live-test')`).
     4. Untick `item:team-test:review/rules/style.mdc` via `await hook.check('item:team-test:review/rules/style.mdc', false)`.
     5. Wait for `doApply` to run while locked: `await t.waitFor(() => !hook.registrations()['team-test:review'], 'review unregistered while initial copy build is deferred')`.
     6. Assert no new folder was created in `filteredRoot` (`fs.readdirSync(filteredRoot).filter((n) => !before.has(n))` is empty).
     7. Release the lock (`fs.unlinkSync(lockFile)`).
     8. Wait for retry `doApply` to build and register the new filtered copy: `copy2 = await t.waitFor(() => { const p = hook.registrations()['team-test:review']; return p && p !== copy && p.includes(`${path.sep}filtered${path.sep}`) ? p : null; }, 'review registered from deferred filtered copy')`.
     9. Assert `fs.existsSync(path.join(copy2, 'skills', 'code-review', 'SKILL.md'))`, `!fs.existsSync(path.join(copy2, 'rules', 'style.mdc'))`, and `Cursor Plugins.log` contains `Registered extension plugin: review from ${copy2}`.
     10. Call `await t.idle()`. (Ensure `lockFile` is removed in a `try/finally` so a failure never leaves a stray lock.)

## Keep in step

- **`docs/code-shape.md`**:
  - Update the `acquireLock` bullet (lines 66–67) to mention that stale-lock recovery is serialized under an exclusive `<lock>.recover` lock, re-checks staleness before unlinking, and `withLock`/`withLockSync` verify lock ownership tokens before refreshing or releasing.
  - Update the lock/partial-copy note (lines 55–58) to note that `doApply` never builds an initial partial copy while the repository lock is held; it defers registration and escalates the retry timer to run `doApply` once the lock clears.
  - Update the repository storage/key bullet (lines 88–91) to note that `normalizeUrl` runs `withoutCredentials` and strips `<transport>::` prefixes first, and `listRepos` reuses an existing clone folder under `repos/` whose normalized `origin` matches when the canonical key does not exist on disk.
- **`docs/development.md`**:
  - Update the `normalizeUrl` / managed clone bullets (lines 112–121) and `withoutCredentials` bullet (lines 259–266) to mention that `normalizeUrl` strips credentials and `<transport>::` prefixes and that existing clones under `repos/` whose normalized `origin` matches are preserved rather than re-cloned.
  - Update the partial-copy retry sentence (line 158) to note that an initial partial-copy build encountering a busy lock is deferred and retried via apply.
- **`AGENTS.md`**:
  - Update `lib/materialize` summary (line 32) to include `syncCopyLocked` and `createCopyRetry`, and `lib/remoteErrors` (line 43) to include `TRANSPORT`. Keep `AGENTS.md` under 24,000 bytes.
- **`README.md`** and **`package.json`**: no changes needed (no user-facing settings, commands, or version bump).

## Commands

```
node --check extension.js
node scripts/test.js
python scripts/live_check_test.py
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js selection
```

## Hand checks

None. The concurrency race, locked initial partial-copy deferral/retry, URL normalization/validation, and clone preservation have no visual/UI-only or Remote-SSH-only behaviour beyond what the unit tests (including multi-process lock contention) and the isolated Cursor scenario `test/live/selection.live.js` directly verify.

## Don't

- Never commit.
- Do not edit `.requests/32-lock-copy-and-url-safety.md` or `.requests/32-lock-copy-and-url-safety.plan.md`.
- Do not touch files outside those listed above without reporting them.
- Never run `cursor --install-extension` or launch the user's own Cursor (`node scripts/live-test.js selection` is isolated and allowed).
- Do not add npm dependencies, TypeScript, or a bundler.
- Do not use `sed -i` or file-rewriting scripts: edit files with `edit_file`/`write_file`.
- Do not fix unrelated P2/P3 findings from `03-bugs.md`.
- Ensure `biome lint --error-on-warnings extension.js lib scripts test` passes with zero warnings and `AGENTS.md` stays under 24,000 bytes.

## Changes after review

After reviewing commit `a60bc75`, three follow-up refinements were applied and folded into the branch commit:

1. **Atomic lock publication and PID-exit-confirmed stale takeover (`lib/sync.js`, `test/sync.test.js`)**:
   - `writeLockFile` now loops `fs.writeSync` until the full UTF-8 buffer of the owner record (`<pid> <iso> <hex16> <host>`) is written, publishes it atomically via `fs.linkSync` (verified on Windows and Linux `gnosis` Node v24.22.1: fails with `EEXIST` without overwriting, never exposing an empty file), and always removes the temporary file in `finally` (including on write failure).
   - `parseLockOwner` validates the exact known formats (2-token legacy `<pid> <ISO-8601 UTC>` or 4-token `<pid> <ISO-8601 UTC> <16-hex token> <host>`). Empty, malformed (including `<pid> incomplete`), unreadable, foreign-host, and live-PID lock/claim records are always treated as busy regardless of age. A lock or recovery claim is reclaimed only when `Date.now() - Number(st.mtimeMs) > staleMs` and its local owner PID is confirmed exited (`process.kill(pid, 0)` throws `ESRCH`).
   - Replaced the mutable `<lock>.recover` file with immutable generation-chained claims (`<lock>.recover-<fingerprint>-<gen>`), advancing to `gen + 1` without deleting earlier claims only after confirming the previous claim's owner exited, and sweeping the chain only after replacing the stale main lock.
   - Updated `test/sync.test.js` (`sync lock` test and new tests covering unknown/malformed/live/foreign owners, short `writeSync` and write-failure temp cleanup, creator paused before `linkSync`, Worker A paused after final check before `unlinkSync`, and dead `claim-0` multi-process race).
2. **Previous-release clone priority and sibling-clone warning (`lib/repos.js`, `lib/treeModel.js`, `extension.js`, `test/repos.test.js`, `test/treeModel.test.js`)**:
   - `listRepos` computes the `0.9.3` key when it differs from the canonical key and prefers an existing clone at that previous-release key (whose normalized `origin` matches) even when a canonical clone folder also exists on disk.
   - Any unchosen sibling clones matching the same normalized URL are returned in `desc.otherClones`, surfaced as a warning in the repository view (`repoStatus` `warning`/`problem`, `buildRepoNode` description + tooltip naming active and sibling folders) and status bar tooltip, and logged once per set in `extension.js`.
3. **Backoff past 60 s for deferred initial partial-copy builds (`lib/materialize.js`, `test/materialize.test.js`)**:
   - `createCopyRetry` keeps the 30-attempt (60 s) cap for existing-copy `syncPartials` retries, keeps retrying missing initial copies (`needsApply === true`) with capped exponential backoff (`maxBackoffMs = 30000`) past 60 s until `doApply` succeeds or a selection change drops the deferred work, and preserves `needsApply` while a queued `doApply` is in flight so an intervening `finishSync` cannot reset the backoff.
   - Added fake-timer regression tests releasing the lock after > 60 s, verifying selection changes during backoff, and verifying an intervening `finishSync` between timer firing and `finishApply` preserves backoff.
