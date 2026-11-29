# Bugs and correctness review, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `extension.js`, `lib/`, and `scripts/`. Related reviews from the same pass: `04-architecture.md`, `05-code-smells.md`, `06-tests.md`. Earlier reviews: `01-review.md`, `02-review.md`.

## P1 — Crashes, data/security leaks, and broken core behavior

1. **Unpack crash when `extensions.json` is missing (`scripts/live_check.py:182-201`).**
   `installed()` returns a 2-tuple `(None, None)` at `scripts/live_check.py:186`, while lines 192–193 return a 3-tuple `(version, folder, when)`. `print_installed()` unpacks `v, folder, when = installed(...)` at `scripts/live_check.py:201`, raising `ValueError: not enough values to unpack`.
   - Fix: return `(None, None, None)` at line 186 and update the docstring on line 183.

2. **Localized `git` output breaks error classification and push cleanup (`lib/git.js:71`).**
   `makeGit` sets `GIT_TERMINAL_PROMPT: '0'` and `GCM_INTERACTIVE: 'never'`, but does not set `LC_ALL: 'C'` (or `LANG: 'C'`). Several modules match English Git messages — `lib/remoteErrors.js`, `lib/contribute.js:31` (`Author identity unknown`), `lib/contribute.js:222-223` (`Entry '...' not uptodate`), and `lib/sync.js`. On non-English locales, error classification falls through to generic failures and `pushToBranch` cannot extract skipped paths from `git reset --keep`.
   - Fix: add `LC_ALL: 'C'` (and `LANG: 'C'`) to the child environment in `lib/git.js:71`.

3. **Missing `{ trim: false }` on `git diff -z` drops leading spaces (`lib/sync.js:612`).**
   `git(['diff', '--name-only', '--diff-filter=U', '-z'], managedRepo)` omits `{ trim: false }`. Because `makeGit` trims stdout by default, a leading space on the first unmerged filename is stripped before reporting leftover conflict markers. (Separate site from the already-fixed `checkConflicts` diff finding in `02-review.md`.)
   - Fix: pass `{ trim: false }` to the `git diff -z` call at `lib/sync.js:612`.

4. **Credential, IPv6, and transport-prefix bugs in `normalizeUrl` and `urlError` (`lib/repos.js:20-51`, `lib/newRepo.js:990-996`).**
   - `lib/repos.js:20-51`: `normalizeUrl` does not call `withoutCredentials` first. A password containing `@` (e.g. `https://u:p@ss@host/o/r`) fails the `[^@/]*@` capture and leaks the password into the normalized key/deduplication string. It also fails on IPv6 URLs (`ssh://[::1]:22/r.git`, because `[^/:]+` stops at the first `:`) and git `<transport>::` prefixes (`https::https://...`).
   - `lib/newRepo.js:990-996`: `urlError` uses `[^/?#@]*:[^/?#@]*@`, which fails to reject non-HTTP URLs whose password contains `@` (e.g. `ssh://git:p@ss@host/r.git`), and line 990 misses `https::https://user:pass@host/r.git`.
   - Fix: unify URL parsing/credential stripping (see `04-architecture.md`), strip credentials with `withoutCredentials` before normalizing, and handle IPv6 brackets and `<transport>::` prefixes consistently.

5. **Containment checks reject valid `..foo` names (`lib/catalog.js:102-105`, `lib/materialize.js:14-17`, `extension.js:1355`, `extension.js:1541`).**
   `inside(root, dir)` checks `!rel.startsWith('..') && !path.isAbsolute(rel)`. Any file or folder legitimately named `..foo` inside the root is falsely treated as outside. `lib/hooks.js:135-138` already implements the exact check (`rel !== '..' && !rel.startsWith('..' + path.sep)`).
   - Fix: replace all `startsWith('..')` containment checks with one shared helper using the component-boundary check from `lib/hooks.js:135-138`.

6. **Uncaught `fs.statSync` aborts new-repository scan (`lib/newRepo.js:508`).**
   `if (fs.existsSync(file) && fs.statSync(file).isFile())` is outside `try/catch`. A broken symlink or concurrent deletion at `.cursor/mcp.json` throws and aborts the entire scan instead of pushing an entry to `errors`.
   - Fix: wrap the `statSync` check in `try/catch` and record `{ file, message: err.code || 'unreadable' }` (or ignore `ENOENT`).

## P2 — Concurrency races, state corruption, and subtle behavioral bugs

7. **Lock bypass while syncing in `doApply` (`extension.js:707-716`).**
   When a filtered copy does not exist yet and `sync.withLockSync(d.lockFile, syncOne)` reports the lock is held (either by another window or by an in-progress sync), line 715 falls through to `return syncOne()` without the lock. Although building writes only under `filtered/`, it reads from `d.dir` while Git may be rebasing or checking out files there, risking a half-written copy.
   - Fix: defer building a missing copy when the lock is busy (via `scheduleCopyRetry`), just as updates to an existing copy are deferred at lines 711–714.

8. **Cross-window concurrency hazards in `lib/sync.js` (`lib/sync.js:66-80`, `lib/sync.js:203`).**
   - `acquireLock` (`lib/sync.js:66-80`): classic TOCTOU on stale-lock cleanup. If two windows simultaneously inspect a lock older than 10 minutes, window A can unlink and recreate it, and window B can immediately unlink A's fresh lock.
   - `writeState` (`lib/sync.js:203`): writes to a fixed `${stateFile}.tmp` filename instead of a unique per-write temp name (unlike `writeManifest` and `writeSeen`), risking cross-window clobbering or `ENOENT` on rename.
   - Fix: use a unique temp filename (`${stateFile}.${process.pid}.${...}.tmp`) in `writeState`. For stale locks, rename the stale lock to a unique tombstone before unlinking, or verify inode/mtime ownership before releasing.

9. **`frontmatterField` diverges from `splitFrontmatter` and builds an unescaped `RegExp` (`lib/catalog.js:52-98`).**
   - `frontmatterField` requires exact `---\n` (line 54) and `line === '---'` (line 60), whereas `lib/checks.js:35-49` (`splitFrontmatter`) allows trailing spaces after `---` and lone `\r` line endings. A file closed with `---   ` causes `frontmatterField` to read past frontmatter into the body.
   - Plain scalars do not strip inline `# comment` (unlike `lintFrontmatter` and `lib/context.js`), polluting `description` and `name` (which also affects duplicate detection).
   - Line 63 compiles `new RegExp('^' + key + ...)` on every line in the loop without escaping `key`.
   - Fix: share a single frontmatter parser between `catalog`, `checks`, and `context` (see `04-architecture.md`).

10. **Case-sensitive and boundary-unsafe `startsWith(filteredRoot)` (`extension.js:639-641`, `extension.js:1637`).**
    `filteredHolders` (`extension.js:640`) and `updateStatus` (`extension.js:1637`) test `p.startsWith(filteredRoot)` without a trailing path separator or Windows case folding (contrast with `samePath`/`insideFolded` elsewhere in `extension.js`). A sibling directory with the same prefix matches, and a drive-letter case mismatch on Windows misses.
    - Fix: use the shared path-containment helper with case folding on Windows.

11. **`selectedPrefixes` does not exclude `hooks` children (`lib/materialize.js:220-225`).**
    `excludedPrefixes` (`lib/materialize.js:210`) skips both `c.kind === 'mcp'` and `c.kind === 'hooks'`, but `selectedPrefixes` (`lib/materialize.js:223`) only filters `c.kind !== 'mcp'`. When a hooks child points at `.cursor-plugin/plugin.json` or `hooks/hooks.json`, it leaks into `selectedPrefixes`.
    - Fix: filter `c.kind !== 'mcp' && c.kind !== 'hooks'` in `selectedPrefixes`.

12. **Shared mutable state and non-reentrancy in `createTeamRepositoryCommand` (`extension.js:3575-3589`).**
    - `finally` at `extension.js:3582` calls `readonlyFiles.clear()` globally: invoking `Create team repository` while another run is active clears the active run's read-only guard.
    - `makeStaging` uses `${Date.now()}-${process.pid}` without a random/counter suffix, risking a collision if triggered twice in the same millisecond.
    - Fix: either guard the command against re-entry or track per-run readonly files and remove only that run's paths in `finally`, and add a monotonic counter or random suffix to staging directory names.

## P3 — Resource lifecycle, unhandled rejections, and minor inconsistencies

13. **Disposable lifecycle leaks and unbounded `Set`s (`extension.js:1671`, `extension.js:1725`, `extension.js:4936`).**
    - `decorationEmitter` is created at module scope (`extension.js:1671`) and pushed to `context.subscriptions` (`extension.js:4936`); reactivating in the same extension host reuses a disposed emitter.
    - `PluginTree._emitter` (`extension.js:1725`) is never added to `context.subscriptions` or disposed.
    - `loggedWarnings`, `conflictShown`, and `missingNotified` grow without bound over a session.
    - Fix: construct emitters inside `activate()`, dispose `PluginTree._emitter` in `context.subscriptions`, and clear/reset session state on `deactivate()`.

14. **Unhandled promise rejections in notification callbacks (`extension.js:518`, `576`, `601`, `927`, `1438`, `1456`, `4399`, `4420`).**
    Multiple fire-and-forget `notify(...).then(async (choice) => ...)` chains have no `.catch()` handler. If a command invoked from a notification button throws, it surfaces as an unhandled rejection in the extension host.
    - Fix: route notification callbacks through a small helper that logs rejections.

15. **BOM inconsistency when reading committed `marketplace.json` (`lib/updates.js:490`).**
    `JSON.parse(market.stdout)` does not strip a UTF-8 BOM, whereas `lib/catalog.js:14` strips BOMs when reading `marketplace.json` (while `checkJsonText` still warns that Cursor rejects BOMs, per `docs/code-shape.md`). If a committed `marketplace.json` has a BOM, `catalog.renamed` is loaded but `updates.readGitData` silently discards `renamed`.
    - Fix: strip a leading BOM (`\uFEFF`) before `JSON.parse` at `lib/updates.js:490` for consistency with `lib/catalog.js:14`.

16. **Unnecessary `apply()` in `renameCommand` catch block (`extension.js:2688`).**
    When renaming a child item (not a plugin), no plugin was unregistered before the write, yet a caught error still triggers `await apply()`.
    - Fix: only call `await apply()` in the catch block if a plugin was actually unregistered.
