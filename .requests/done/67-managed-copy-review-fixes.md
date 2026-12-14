# 67. Fix managed-copy review findings from request 66

Follow-up fixes from the code review of `66-run-plugins-from-copies.md` (`a03fe42`, verified on `4178c02` / `v1.0.19`). Needed before `60-review-executable-updates.md` builds on `copyCheckout` and managed-copy sync guards.

## 1. Keep saved conflicts isolated on re-enable and update active copies on resolution (P1)

In `lib/materialize.js`, when an excluded item with an unresolved saved conflict (`m.saved[rel]`) is re-enabled before the conflict is resolved, `managedTasks` copies the repository version into `copyRoot/rel` and sets `m.files[rel]` to the repository hash while removing `rel` from `m.projected` and keeping `m.saved[rel]` and `m.conflicts`:

- **Silent overwrite of uncommitted clone edits:** A subsequent edit to `copyRoot/rel` falls through to `decideFile`, sees `source === base`, and writes `toSource`, overwriting the clone file while `rel` is still in `m.conflicts`.
- **Stale copy on resolution:** `resolveConflict` treats any `savedRel !== undefined` as still omitted from `copyRoot`. Keeping the copy writes only to `src`, leaving `copyRoot/rel`, `m.files[rel]` and `m.executable` stale (`resolveConflictCommand` in `extension.js` does not re-sync `copyRoot`). Keeping the repository returns `action: 'deletedInCopy'` even though the file remains in `copyRoot`.
- **Permanent displaced backup on re-untick:** If `src` moves while re-enabled and the item is unticked again without editing `copyRoot`, `pendingProjectionEdit` in `lib/reconcile.js` triggers solely because `conflict` is true and `source !== copy`, writing a `.team-plugins-displaced-*` file of unedited repository content that permanently prevents `gcFiltered` from removing the holder.

Requirements:
- Keep an unresolved saved conflict protected against two-way overwrites after its item is re-enabled (either restore the saved conflict back into `copyRoot` as a normal in-place conflict with unknown base when re-enabled, or guard `saved` paths from ordinary `toSource` writes and update `copyRoot`, `m.files` and `m.executable` inside `resolveConflict` when the file is active).
- Do not create `.team-plugins-displaced-*` backups for unedited repository files on re-untick.
- Return an accurate action from `resolveConflict` when keeping the repository version of an active file.

## 2. Flush managed plugin copies before branch switches (P1)

In `extension.js`, `switchBranchCommand` and `clearProjectBranch` call `readBlocking` without calling `flushPartials()` and `ensureFlushed(...)` first. Because every managed plugin now runs from a copy buffered behind `copyDebounceMs`, retries, or conflicts:

- A global branch switch (`switchInPlace`) can see a clean clone and switch `d.dir` in place while an edit is pending in the copy; the next `doApply` reconciles the same holder against the new branch, silently carrying the old branch's edit into the new branch (or stranding it if the plugin does not exist on the new branch).
- A project branch switch or **Use global branch** can leave unsent edits or conflicts stranded in the pinned clone's holder without warning.

Requirements:
- Call `flushPartials()` and `ensureFlushed(...)` before `readBlocking` in `switchBranchCommand` (for the active checkout: project-branch switch and global switch when `!d.projectBranch`) and `clearProjectBranch`.
- Block the switch with the existing flush block message when the repository's copies have unresolved conflicts, a busy lock, or a sync error.

## 3. Resolve symbolic `HEAD` to its commit ID in `copyCheckout` (P2)

In `extension.js`, `copyCheckout(d)` reads `.git/HEAD` directly. On a normal branch checkout, `.git/HEAD` is `"ref: refs/heads/<branch>"` and never changes when commits are pulled, committed, merged, or reset on the same branch.

- Today, if another window pulls a commit on the same branch that changes file contents without changing `catalogKey` while this window yields in `doApply` (`rememberRepoNames` / `migrateIds`), `copyCheckout(d) !== plan.checkout` does not detect the move, leaving stale catalog metadata/diagnostics and mismatched `catalog` vs `HEAD` in `refreshUpdates`.
- For `60-review-executable-updates.md`, `checkManagedPlan` in `syncPartials` must refuse to sync a copy once the clone's commit has moved in another window.

Requirements:
- Resolve symbolic `ref: ...` entries in `copyCheckout(d)` to the referenced commit hash (reading `.git/<ref>` with fallback to `.git/packed-refs`), returning a value that changes whenever the branch or checked-out commit changes.

## 4. Surface unsent copy edits when a managed plugin disappears from the catalog (P2)

In `extension.js`, `doApply` builds managed `entries` only from `catalog.plugins`. If a previously active managed plugin in `partialCopies` disappears from `catalog.plugins` (for example, renamed or deleted by an upstream pull while the repository lock blocked the copy watcher's flush, or hidden by a local repository), it is never synced with `ids = []` and `warnDroppedConflicts` skips it because `entry.conflicts` is empty. Its unsent edit stays silently in `filtered/`.

Requirements:
- Detect unsent work in managed holders dropped from `catalog.plugins` (either by syncing the dropped holder once with `ids = []` or checking `holderHasWork` before dropping) and surface it via Conflicts or `warnDroppedConflicts`.

## 5. Fix `adoptCopySelection` scope and `flushPartials` stale-plan handling (P2)

In `extension.js` and `lib/copyState.js`:

- `doApply` calls `managedCopyState.observe(d.key)` for all `list.filter(isManaged)` (including clones that are still `missing`, hidden, or on another branch pin), while `adoptCopySelection()` only calls `managedCopyState.adopt(key)` for keys currently in `managedCopyPlans` (`active.filter(isManaged)`). A repo observed before entering `managedCopyPlans` can keep a stale `observed` revision across a tick and get stuck on `ECOPYSELECTION` with no retry.
- `flushPartials()` only runs `adoptCopySelection(); await doApply();` when `plan.problem?.code === 'ECOPYSELECTION'`. If another computer updated `copy-selection/<key>.json` during the `applyDebounceMs` window (before `doApply` set `plan.problem`), or if a recent catalog change (such as a newly created skill flushed `toSource`) left `debounceTimer` pending, `flushPartials()` fails immediately with `ESTALECOPY`. In addition, `syncPartials()` calling `debouncedApply()` on `needsApply` resets an already-pending `debounceTimer`, starving `doApply` during frequent edits.

Requirements:
- Adopt all observed keys in `lib/copyState.js` (e.g. `adoptAll()`) when user ticks change, not only keys in `managedCopyPlans`.
- In `flushPartials()`, flush a pending `debounceTimer` (`doApply`) and adopt/apply when a managed plan's selection revision no longer matches before running `syncPartials()`.
- When `syncPartials()` sets `needsApply`, do not reset an already-scheduled `debounceTimer`.

## 6. Run `markCopySynced` inside `discardLocalChanges`'s repository lock (P3)

In `extension.js` and `lib/sync.js`, `sync.discardLocalChanges` releases `d.lockFile` before `resetPartialCopies(d.key)` re-acquires it. Another window grabbing the lock in that gap makes `resetPartialCopies` fail with `busy` after the clone is already reset.

Requirements:
- Run the copy reset callback inside `discardLocalChanges`'s checkout lock before releasing `d.lockFile`.

## 7. Do not treat hookless `hooks/hooks.json` or hook-removed `plugin.json` as generated files (P3)

In `lib/materialize.js` and `lib/hooks.js`:

- With a saved hook exclusion (`hooksDisabled = true`), `withoutDefaultHooks(text)` returns `text` when `hooks/hooks.json` has no `hooks` key (for example when used solely as an MCP config with all servers ticked). `projection()` then treats `hooks/hooks.json` as generated/one-way and displaces copy edits instead of syncing them `toSource`.
- When `hooks` is removed from `.cursor-plugin/plugin.json` in the source while `hooksDisabled = true` remains set, `projection()` returns `wanted = text` instead of `undefined`, keeping `plugin.json` in `m.projected` (and listed as generated in `README.md`) for an extra cycle and displacing copy edits made during that cycle.

Requirements:
- Return `undefined` (ordinary file) from `projection()` when `hooks/hooks.json` has no `hooks` key to strip and no MCP servers are filtered out.
- In managed mode, let `projection()` return `undefined` when `withoutHooks(sourceText)` is `null` and no MCP servers are filtered out, relying on `prior` in `managedTasks` to restore the ordinary source file cleanly in one sync.

## Decisions (2026-12-13)

- Finding 1: an item ticked again gets the user's edit back in the copy, as a normal conflict in place (not the
  repository's version with the edit saved aside). An unknown base (`''`) is not enough for it: it settles a deletion on
  one side by itself, so the record needs a base that matches neither side.
- Finding 2 also covers pinning a branch in a project for the first time.
- Added by the user, found while checking the request:
  - **Switch to default branch**, on the "branch not found" error, flushes the copies before it changes the branch.
  - Local and draft copies no longer overwrite an edit to a `hooks/hooks.json` that holds no hooks.
  - The extension's background `git status` no longer holds `index.lock`, which made a git command the user ran in the
    clone at that moment fail (added 2026-12-14).
  - A file in conflict that the user deletes on one side stays in conflict: when the last sync was unknown, or the
    file was added on both sides, the next sync put the deleted file back (added 2026-12-14).

## Acceptance

- Unit tests in `test/materialize.test.js` and `test/reconcile.test.js` cover re-enabling a saved conflict (editing `copyRoot` while unresolved, resolving with `copy` and `source`, and re-unticking after source changes), plus hookless `hooks/hooks.json` and hook-removed `plugin.json` with `hooksDisabled = true`.
- Unit tests in `test/copyState.test.js` cover `adoptAll()` for a repository observed before it became active.
- Unit tests in `test/sync.test.js` (or `test/sync-discard.test.js`) cover running the post-discard copy reset callback under the same checkout lock.
- Isolated Cursor live tests cover switching branches with a pending managed-copy edit, and verify `copyCheckout` invalidation when another checkout commit advances on the same branch.
- `node --check extension.js`, `biome lint --error-on-warnings extension.js lib scripts test`, `node scripts/test.js`, Python test scripts, and `node scripts/live-test.js` pass.
