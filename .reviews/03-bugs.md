# Bugs and correctness review, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `extension.js`, `lib/`, and `scripts/`, then cross-checked and re-ranked after a verification pass. Related reviews from the same pass: `04-architecture.md`, `05-code-smells.md`, `06-tests.md`. Earlier reviews: `01-review.md`, `02-review.md`. The three P1 items below are tracked in `32-lock-copy-and-url-safety.md`.

## P1 — Concurrency races, data integrity, and credential handling

1. **Stale-lock takeover race (`lib/sync.js:51-84`).**
   `acquireLock` checks whether an existing lock is older than `staleMs` (`fs.statSync`) and then calls `fs.unlinkSync(lockFile)`. If two callers see the same stale lock simultaneously, caller A unlinks and creates a fresh lock, and caller B then unlinks caller A's fresh lock and acquires its own — allowing two concurrent writers into the same managed clone or seen record.
   - Note: renaming the stale lock to a tombstone *after* `statSync` has the same race between `stat` and `rename`. The fix needs an ownership-safe stale-lock recovery (for example, serializing stale-lock cleanup via an exclusive recovery lock or verifying lock identity before removing, without deleting a fresh lock).

2. **Unlocked initial partial-copy build (`extension.js:689-725`, `extension.js:871-885`).**
   When a filtered copy does not exist yet and `sync.withLockSync(d.lockFile, syncOne)` reports the lock is held, `extension.js:715` falls through to `return syncOne()` without the lock. Although building writes only under `filtered/`, it reads from `d.dir` while Git may be rebasing or checking out files there, risking a half-written copy getting registered.
   - Note: `scheduleCopyRetry` (`extension.js:871-885`) calls `syncPartials`, which only visits copies already present in `partialCopies`. Deferring an initial build therefore cannot just call `scheduleCopyRetry`; it needs a retry path that re-runs `doApply` (or builds and registers the deferred copy once the lock clears).

3. **Credentials in Git URLs (`lib/repos.js:20-51`, `lib/newRepo.js:982-1004`).**
   - `lib/repos.js:20-51`: `normalizeUrl` does not strip credentials with `withoutCredentials` first. A password containing `@` (e.g. `https://u:p@ss@host/o/r`) fails `[^@/]*@` and retains its suffix in the normalized key/deduplication string. A git `<transport>::` prefix (`https::https://u:p@host/o/r`) also retains credentials in the normalized form.
   - `lib/newRepo.js:982-1004`: `urlError` misses transport-prefixed URLs (`https::https://u:p@host/r.git`) and non-HTTP URLs whose username contains `@` (`ssh://user@corp:pass@host/r.git`).
   - Constraint: changing `normalizeUrl` changes derived clone folder keys (`<base>-<sha1:8>`). Any normalization change must account for existing clone keys so it does not strand existing managed clones that hold unpublished local changes.

## P2 — Functional bugs and re-entry hazards

4. **IPv6 URL normalization (`lib/repos.js:37-48`).**
   `normalizeUrl` matches hosts with `[^/:]+`, which stops at the first `:` inside bracketed IPv6 addresses (`ssh://[::1]:22/r.git`). Fix alongside URL parsing cleanup while keeping existing clone-key compatibility in mind.

5. **Localized `git` output breaks error classification and push cleanup reporting (`lib/git.js:69-75`, `lib/contribute.js:217-231`).**
   `makeGit` sets `GIT_TERMINAL_PROMPT: '0'` and `GCM_INTERACTIVE: 'never'`, but omits `LC_ALL: 'C'` (and `LANG: 'C'`). `lib/remoteErrors.js`, `lib/contribute.js:31`, `lib/contribute.js:222-223`, and `lib/sync.js` match English Git output. Under localized Git builds, error classification falls through to generic failures and `pushToBranch` loses the list of paths that blocked `reset --keep` (though `reset --keep` itself still refuses safely).

6. **`frontmatterField` diverges from `splitFrontmatter` (`lib/catalog.js:52-98`).**
   `frontmatterField` requires exact `---\n` (line 54) and `line === '---'` (line 60), whereas `lib/checks.js:35-49` (`splitFrontmatter`) allows trailing spaces after `---` and lone `\r` newlines. A closing `---   ` causes `frontmatterField` to scan into the markdown body (reading body lines as `description`). Plain scalars also keep inline `# comment` text (unlike `lintFrontmatter` and `lib/context.js`), polluting names and descriptions.

7. **`Create team repository` wizard non-reentrancy (`extension.js:3568-3590`).**
   Invoking `Create team repository` while another run is open causes shared cleanup in `finally` (`readonlyFiles.clear()`, `closeScratchTabs`) to clear the active run's read-only guard and close its tabs, and `makeStaging` uses `${Date.now()}-${process.pid}` without a counter/random suffix. Guard the command against concurrent re-entry and add a unique suffix to staging directories.

## P3 — Edge cases and minor correctness issues

8. **Missing `extensions.json` unpack crash in developer helper (`scripts/live_check.py:182-201`).**
   `installed()` returns `(None, None)` at line 186 instead of a 3-tuple `(None, None, None)`, causing `v, folder, when = installed(...)` at line 201 to raise `ValueError`. Confined to the developer helper script.

9. **Post-rebase `git diff -z` trims stdout and ignores exit code (`lib/sync.js:612-619`).**
   `git(['diff', '--name-only', '--diff-filter=U', '-z'], managedRepo)` omits `{ trim: false }` (mangling a leading space in the first reported unmerged filename) and does not check `unmerged.code !== 0`. Fix both together. (Separate site from the already-fixed `checkConflicts` diff finding in `02-review.md`.)

10. **Containment checks reject valid `..foo` names (`lib/catalog.js:102-105`, `lib/materialize.js:14-17`, `extension.js:1355`, `extension.js:1541`).**
    `!rel.startsWith('..')` falsely rejects files or folders legitimately named `..foo` inside the root. Use the component-boundary check already in `lib/hooks.js:135-138` (`rel !== '..' && !rel.startsWith('..' + path.sep)`).

11. **Uncaught `fs.statSync` TOCTOU race in new-repository scan (`lib/newRepo.js:508`).**
    `if (fs.existsSync(file) && fs.statSync(file).isFile())` is outside `try/catch`. A dangling symlink alone does not trigger it (`existsSync` returns `false`), but deletion between the two calls throws and aborts the scan instead of recording an entry in `errors`.

12. **Fixed temp filename in `writeState` (`lib/sync.js:200-209`).**
    `writeState` writes to `${stateFile}.tmp` rather than a unique per-write temp filename (unlike `writeManifest` and `writeSeen`). Concurrent writers can lose a sync-status update.

13. **Case-sensitive and boundary-unsafe `startsWith(filteredRoot)` (`extension.js:639-641`, `extension.js:1637`).**
    `filteredHolders` and `updateStatus` check `p.startsWith(filteredRoot)` without a path separator boundary or Windows case folding.

14. **Unhandled promise rejections in notification callbacks (`extension.js:518`, `576`, `601`, `927`, `1438`, `1456`, `4399`, `4420`).**
    Fire-and-forget `notify(...).then(async (choice) => ...)` chains lack `.catch()` handlers if a button action throws.

15. **BOM inconsistency when reading committed `marketplace.json` (`lib/updates.js:490`).**
    `JSON.parse(market.stdout)` does not strip a UTF-8 BOM, whereas `lib/catalog.js:14` strips BOMs when reading `marketplace.json`, causing committed BOM-prefixed manifests to lose rename evidence in update tracking.

## Dropped / skipped standalone work

- `selectedPrefixes` hooks filter (`lib/materialize.js:220-225`): hooks already have explicit handling in `syncCopy`, and there is no failing selection case. Revisit only if a failing case appears.
- `decorationEmitter` / `PluginTree._emitter` disposal and session `Set` growth (`extension.js:1671`, `1725`): no demonstrated lifecycle problem in normal single-activation Cursor sessions; fix opportunistically if touching activation/tree setup.
- Extra `await apply()` on failed child rename (`extension.js:2688`): harmless small recovery cost; not worth standalone work.
