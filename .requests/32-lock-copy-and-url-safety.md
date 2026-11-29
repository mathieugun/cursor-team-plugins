# 32. Fix stale-lock takeover, unlocked partial-copy creation, and URL credential handling

From `03-bugs.md` (P1 items 1–3, verified at `800ae35`). Three correctness and security bugs to fix first, each starting with failing regression tests.

## 1. Stale-lock takeover race in `acquireLock` (P1)

In `lib/sync.js:51-84`, `acquireLock` handles an existing lock by checking `Date.now() - fs.statSync(lockFile).mtimeMs > staleMs` and then calling `fs.unlinkSync(lockFile)`. When two callers (e.g. two windows) inspect the same stale lock at the same time, caller A can unlink it and create a fresh lock, and caller B then unlinks caller A's fresh lock and acquires its own. Both callers proceed concurrently inside the same managed clone or seen record.

Note: renaming the stale lock to a tombstone *after* `statSync` has the same race between `stat` and `rename`. Stale-lock recovery must not unlink or rename a lock file that another caller just created (for example, serialize stale-lock recovery under an exclusive recovery lock or use an ownership-verified lock protocol).

Expected outcome. Two callers racing on a stale lock never both acquire it, and neither caller ever deletes a fresh lock owned by another live caller. Normal lock acquisition, heartbeat refresh (`withLock`), and stale-lock recovery after a crashed process continue to work on Windows and Linux.

## 2. Unlocked initial partial-copy build while the repository lock is held (P1)

In `extension.js:689-725`, `doApply` calls `sync.withLockSync(d.lockFile, syncOne)` for each partial copy. When the lock is busy and `copyRoot` does not exist yet, line 715 falls through to `return syncOne()` without holding the lock. Even though building writes only under `filtered/`, it reads files from `d.dir` while Git (in this window or another window) may be rebasing, switching branches, or checking out files there — risking a half-written copy getting built and registered.

Note: `scheduleCopyRetry` (`extension.js:871-885`) runs `syncPartials`, which only visits copies already present in `partialCopies`. Simply deferring a missing copy with `scheduleCopyRetry` would never build or register it; a deferred initial build needs a retry path that re-runs `doApply` (or builds and registers the missing copy once the lock clears).

Expected outcome. `doApply` never builds a new partial copy from a managed clone whose lock is held. When the lock is busy during initial creation, the missing copy is skipped for that pass and retried via a path that builds and registers it once the lock is released, without losing existing copies or leaving the plugin permanently unregistered.

## 3. Credentials leaking through `normalizeUrl` and bypassing `urlError` (P1)

Two related credential-handling gaps:

- `lib/repos.js:20-51` (`normalizeUrl`): does not strip credentials with `withoutCredentials` before parsing.
  - A URL whose password contains `@` (e.g. `https://u:p@ss@host/o/r`) fails `[^@/]*@` and retains part of the credential in the normalized string (and therefore in the derived repository key/dedup identity).
  - A Git transport-prefixed URL (e.g. `https::https://u:p@host/o/r`) bypasses the scheme regex and retains the full URL including credentials in its normalized form.
- `lib/newRepo.js:982-1004` (`urlError`):
  - Transport-prefixed URLs with credentials (e.g. `https::https://u:p@host/r.git`) get past the wizard's validation.
  - Non-HTTP URLs whose username contains `@` alongside a password (e.g. `ssh://user@corp:pass@host/r.git`) bypass `[^/?#@]*:[^/?#@]*@`.

Constraint on `normalizeUrl`: repository clone folders, lock files, and state files are keyed by a hash of `normalizeUrl` (`docs/code-shape.md`). Changing `normalizeUrl` for existing non-credential URLs (or migrating an already-cloned credential URL) must not silently strand an existing managed clone that holds unpublished local changes. Preserve existing keys for normal URLs (and account for any existing clone on disk if a previously stored URL's normalized key changes).

Expected outcome.
- `urlError` rejects transport-prefixed URLs carrying credentials and non-HTTP URLs with a password even when the username or password contains `@` (while still allowing plain SSH usernames like `ssh://git@host/r.git` and `git@host:o/r.git`).
- `normalizeUrl` strips credentials (including passwords with `@` and transport-prefixed URLs) so no secret ever enters a normalized key, folder name, or deduplication comparison, without breaking existing clone keys for normal URLs or stranding unpublished work in an existing clone.

## Acceptance

- Regression tests fail before the fixes and pass after:
  - `test/sync.test.js`: concurrent stale-lock race cannot let two callers enter or unlink a freshly acquired lock.
  - `test/` (unit test for the extracted/isolated lock-retry decision or `test/live/`): busy lock during initial partial-copy build does not read the locked clone and retries until the copy is built and registered.
  - `test/repos.test.js` and `test/newRepo.test.js`: transport-prefixed credential URLs, passwords containing `@`, usernames containing `@` with a password, and unchanged keys for existing normal URLs (plus clone-preservation behavior if an existing clone's URL had credentials).
- Existing unit tests (`node scripts/test.js`), `python scripts/live_check_test.py`, and Biome lint pass on Windows and Linux.
