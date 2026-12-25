# Plan: 80. One copy system

Request: `80-one-copy-system.md` (read "The rules" and "Settled with the user" first). Branch: `request/80-one-copy-system` from `main`
at 57f9211.

## What the checks showed

macOS, 2026-12-24, `syncCopy` on throwaway folders with `managed: true` set on the plugin of a local clone:

- Ticking, conflicts, generated `mcp.json` and a re-created plugin folder work as they are.
- Synced with every item ticked, a copy sends its waiting edit to the clone. Unticked later, it takes what changed in the clone meanwhile,
  deletions included, without a conflict. So a plugin read in place can be treated as a copy that is not registered.
- A folder that can't be opened, on either side, fails the sync (EPROJECTION). With the two checks on the *source* side removed, a ticked item
  there is left alone and an unticked one leaves the copy. On the copy side the failure must stay: an unreadable folder of an unticked item
  would otherwise be saved as a deletion.
- Four blocks that only serve local copies hold about 130 lines.

## Design

### `lib/materialize.js`: no `managed` left

1. `holderName(plugin)`: only the managed formula. The two other parameters go, also in the callers and the tests.
2. `syncCopy(plugin, includedIds, holderDir, hooksDisabled, held, { skipUnreadable = false } = {})`. `skipUnreadable` (a local clone, the
   drafts): a folder of the **source** that can't be opened is left out instead of failing. It is passed to `linkOnDisk` as `local`, and it is
   the condition of the two `listed.unreadable` checks (first build and `scan`). An unreadable folder of the **copy** always throws, so
   `copyUnreadable` goes.
3. Everywhere else keep the managed branch and delete the other: the first build, `trackModes` (`process.platform !== 'win32'`), `held`,
   strict reads, the record's fields, the `!managed && hookSource` block. Then delete what can't be reached any more. In the last loop every
   excluded path and every filtered MCP file is already in `managedTasks`: **check this in the code before deleting** (the `continue`s of the
   first loop), then remove the two blocks, `excludedSkipped`, `leftOut`, `generate`, `MCP_LEFT_OUT`, and `decideLeftOut` and `decideGenerated`
   of `lib/reconcile.js` with their tests.
4. `writeManifest` always writes with `writeFileAtomic` and throws; `markCopySynced` passes the folder it found, also without a record.
5. `syncCopyLocked` goes, with its tests. The part of its second test on a reset that keeps an unsent edit stays, on `syncCopy`.
6. `flushPartialEntries` and `flushBlockMessage` lose `managed`; the text is "plugin copy".

### `lib/selection.js`, `lib/treeModel.js`

`desiredRegistrations` passes `withCopyOverrides(plugin, project)` for every plugin. `fromSource` keeps its `!plugin.managed`.
`buildConflictsNode` has one tooltip, the one for managed copies.

### `extension.js`

1. **One plan per active repository**, not per managed one: `observe`, `mayApply`, `plans` and `entries` take every repository without
   `duplicateOf`. `checkouts` and `loadPauses` stay for managed ones.
2. **What only Git knows is in one place.** The conditions that `checkManagedPlan` and `prepareManagedCopies` both have (repository still configured,
   not syncing, same catalog, same accepted versions) become one function, and only there `isManaged(d) && !pausing.pauseStateMatches(...)`. The
   `state.syncs !== readAt.get(d.key)` check stays where it is.
3. **The callback of `desiredRegistrations`** only adds the copy and returns null. Its local half (42 lines) goes.
4. **A plugin that doesn't run from a copy has an inactive entry.** One loop over `catalog.plugins` after `desiredRegistrations`: read in place
   (`desired` is `plugin.dir`) -> entry with its included ids; off -> entry with no ids, as today. `active` is false in both. The existing code of
   inactive entries then does the rest: `justUnticked` syncs the copy once, `keep` marks it `unsent` and an apply retries it, conflicts
   are read. The existing rule for links on plugins read in place comes after, in the same loop, so that the entry is there anyway.
5. `syncCopy` is called with `{ skipUnreadable: !plugin.managed }`, in its two places.
6. **No repository-wide stop on a link for copies**: the two `!managed && stateOf().link` throws go (`syncPartials`, `resolveConflictCommand`), as
   `syncCopy` and `conflictPaths` check the plugin. The view, the diagnostics and the plugins read in place keep using `stateOf().link`.
7. `warnDroppedCopies(before, current)`: warns only for a holder that is not in `current` any more. Every plugin of the catalog has an entry
   now, so the other case only served local copies.
8. GC keeps the holders of every conflict, not only managed ones. The ` (partial)` suffix of the status bar follows `entry.partial`.
9. One text for each message, the managed one. No user-visible "partial copy" left: view, log, messages, `package.json`.
10. Last, rename what now lies: `partialCopies` -> `pluginCopies`, `managedCopyPlans` -> `copyPlans`, `managedCopyState` -> `copySelections`,
    `checkManagedPlan` -> `checkCopyPlan`, `prepareManagedCopies` -> `prepareCopies`, `addManagedCopy` -> `addCopy`, `syncPartials` -> `syncCopies`,
    `flushPartials` -> `flushCopies`, `resetPartialCopies` -> `resetCopies`, `flushPartialEntries` -> `flushCopyEntries`, `managedTasks` ->
    `projectionTasks`; comments too.

## Steps

1. **`lib/`** and its tests. Tests on managed copies change only where a name or a signature did: if one needs another expectation, stop and
   say so. Local tests take the managed expectation where the rules say so: an edit of an unticked item, or of a generated `mcp.json`, is saved
   as a conflict or set aside instead of staying in place. Delete a local test only when a managed one covers the same thing, and list
   them. New tests:
   - `skipUnreadable`: a ticked and an unticked folder of the source, at the first build and later, delete nothing and send nothing; without the
     option both fail; a folder of the copy fails with and without it, and nothing is recorded as deleted.
   - every item ticked with an edit and a conflict in the copy, then an item unticked after changes in the source.
   - a draft folder re-created under its name: nothing of the old copy reaches it; an edit held before shows as a conflict.
   - `desiredRegistrations`: a full local plugin in place, a partial one with `copyOverrides`.
2. **`extension.js`**, `node --check`, lint.
3. **Live**: new `test/live/local-copies.live.js`, with a local clone (`localRepositories`) and a draft (written in
   `<storage>/.cursor/plugins/drafts`), both partly ticked. The held edits use `hook.debounce` as `copy-edits.live.js` does.
   - each kind of item ticked and unticked: one registered folder all along, and its files follow;
   - an edit in the copy reaches the clone and the draft;
   - an edit held in the copy, its item unticked: under **Conflicts**, the item gone from the copy;
   - the last item ticked with an edit held: registered from the clone, the edit is there; unticked again: the same copy, up to date;
   - a conflict in the copy, then the last item ticked: still under **Conflicts**, and resolved from there;
   - a branch switched by hand in the local clone: the copy follows, nothing goes to the clone (`git status` clean);
   - not on Windows: a folder nobody can open in the partly ticked plugin, also in a new window: it stays loaded.
   `links.live.js`: with the link only in `local-docs`, an edit in the copy of `local-review` still reaches the clone; the present step with a link in
   `local-review` stays.
4. **Docs**: README (the sentence on unticking a conflicted item is no longer for managed plugins only), `docs/development.md`,
   `docs/code-shape.md` (why one system, and why in place is an inactive entry), `AGENTS.md` (function lists, scenario list, under 24,000 bytes),
   `.claude/implement.md`, "Still open" of `04-simple-rules.md`. Request and plan move to `done/`.

## Checks

- `git diff --numstat main -- extension.js lib`: more lines removed than added, about 100 net. If not, stop and report.
- `grep -n managed lib/materialize.js` prints nothing. `grep -rni "partial.cop" extension.js lib package.json README.md docs` prints nothing.
- The suite, the lint, `scripts/live-test.js` in full; `local-copies`, `copy-edits`, `conflicts` and `links` several times.
- Before the merge: the suite on Linux (`live_check.py test --host gnosis`) and on Windows.
