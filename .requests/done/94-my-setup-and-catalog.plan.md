# 94. My setup and Catalog

See 94-my-setup-and-catalog.md ("Decisions" is the contract), 02-shared-code.md, 04-simple-rules.md and
docs/code-shape.md (the notes on the tree, `reveal` and `openView`). Baseline on `main` at b383fa6: 1,639 tests, 1,627
pass, 12 skipped.

## Shape

- `lib/setupTree.js` (new, pure): what is active, and the rows of My setup. `lib/treeModel.js` keeps the rows of
  Catalog. `extension.js` only collects the inputs, draws the rows and runs the commands.
- Two tree views with two providers. The drawing of a row (`getTreeItem`) is shared by both, and so is the parent and
  id index.

### `lib/setupTree.js`

1. `activeItems({ catalog, eff, registered, copies })` -> Set of item ids. `eff` is the selection with the pauses
   applied. `registered`: Map plugin name -> path (`registrar.current`). `copies`: Map plugin name -> the entry of
   `pluginCopies`. An item is active when `eff` includes it and its plugin is registered: from `plugin.dir`, any item
   of it; from a copy, those in the entry's `ids`. A registered copy without an entry has none. `extension.js` keeps
   the result of the last apply as `null` until the first one has ended (`null`: loading). Compute it at each draw
   from the state of the last apply, so that an untick leaves the list at once.
2. `problems({...})` -> the rows of Needs attention, in the order of the spec: { id, kind, label, description,
   tooltip, target }. `target` is `{ paused: id }`, `{ row: id }` (a conflict) or `log`. One cause, one row:
   - no plugin API: one row, and no row for any plugin;
   - a repository whose `repoStatus(...).problem` is true: one row. Its plugins that failed with `ETEAMLINK` get none;
   - `plan.problem` of a repository (not `ESTALECOPY`, not `EBUSY`: both pass by themselves and are retried): one row
     for the repository;
   - otherwise one row per plugin of `plan.failed`: "not up to date" when it is still registered, else "not loaded";
   - a failed registration: "not loaded"; a failed unregistration: "could not be unloaded". `Registrar.apply` returns
     errors as { path, message }: add `name` and `action` ('add' or 'remove') to each;
   - `changes.error` of a repository: "local changes cannot be read".
3. `buildSetupTree({ preset, followsDefault, project, catalog, active, eff, paused, problems, undo })` -> roots:
   `active-preset`, `project-customizations`, `needs-attention`, `active-items`. The first two keep their ids, and
   `buildCustomizationsNode` moves here with the text `+3 −2` and the words in the tooltip.
   - ids: `active-group:<kind>`, `active:<item id>`, `active-undo`, `problem:<...>`. An item row has `key` (the merged
     id), `file`, `kind`, `checked: true` and the context value `activeItem`, so the click, the badge and the colour
     are those of Catalog.
   - the reason in the tooltip: "Added in this project" when the project names the item or its plugin, else "On in
     <preset>".
   - paused scripts of an item: count and tooltip lines from the `paused` map (`kind: 'script'`, `skill` is the item's
     id, `reason` 'changed' or 'added'). A script with `skill: null` belongs to the plugin and shows only in Needs
     attention.
4. `nextAfterUntick(roots, id)` -> the id of the row to select: the next item of the group, else the previous one,
   else `active-undo`.

### `lib/treeModel.js`

- `buildRepositoryTree` returns the repositories, then the row `add-repository`, and no row at all when there is no
  repository to show. It takes `active` (Set or null) for the counts. A repository has counts when it is loaded, has
  at least one item, and `active` isn't null.
- `buildRepoNode`: counts, branch (as today, a pinned one always), state unless it is "up to date", `N local changes`
  (files plus unpushed commits), new, updated, removed, problems. The tooltip keeps `State: up to date`.
- `rowsToShow` also takes the `changes` (without an error) and `conflicts` rows, with a rank equal to the marks, so
  that the existing `_shown` gives "once, until they are gone". `opencode/marks.js` uses the same function: its rows
  have no such kinds, and its tests must stay as they are.

### `extension.js`

- A repository row is always `Collapsed`, unless `_above` has it. The Conflicts and Local changes groups stay
  expanded.
- **Trap:** `refreshChanges` sets `s.changes = null` and then waits for git. A refresh in between would take the rows
  for gone, and expand the repository again. Assign the new value after the `await` only.
- Refresh both trees from one place. `openView`'s `isVisible` counts all three sections. It still focuses Catalog.
- The context key `teamPlugins.nothingToShow` hides My setup (`when` of the view). It is set at the end of each apply
  and of a start with a setup that can't be read, and is false while anything is unknown, so the section doesn't
  appear late.
- `treeView.message` for the setup problem goes to My setup. The descriptions of both sections are empty.
- The cost in the status bar and in Active items: `contextCost.costOf` over the active items. Remove what is left
  unused.
- Untick in My setup: read the previous choice from the normalized project (`true`, `false` or `undefined`), then the
  same path as a tick (`applyTicks`). The undo is `{ projectKey, id, label, previous, after }`, with `after` = the
  serialized `currentSetup` right after the write. It is offered only while `after` and `projectKey` still match, so
  no other place has to clear it.
- Undo: `selection.customize(project, id, previous)` through `editSetup`, **without** `acceptTurnedOn`. Code that
  changed between the untick and the undo must come back paused, as after Remove customization.
- Selecting after an untick happens right after the write, not after the apply (a sync can hold the queue for
  minutes). After an undo it waits for the apply. Never select in a section that is not visible, as `reveal` would
  bring it up. Use a second `createRowRevealer` for My setup.
- Commands: `teamPlugins.revealInCatalog` (icon and menu of `activeItem`), `teamPlugins.undoUntick`,
  `teamPlugins.showProblem`. None in the Command Palette. Conflicts are revealed in Catalog as `showPausedRow` does
  it.

### `package.json`

- Views: `teamPlugins.setup` "My setup" (`initialSize` 1), `teamPlugins.plugins` "Catalog" (8), `teamPlugins.outside`
  (1, closed).
- Title of Catalog: `commitAndPush` and `syncNow` as icons, the others in the `…` menu. The menus of customizations
  move to `teamPlugins.setup`. A new command for `Add repository…` is not needed: the row runs
  `teamPlugins.addRepository`.

## Tests

Node (`test/setupTree.test.js`, and the changed ones in `treeModel`, `registrar`, `package`). Each line must fail when
its rule is broken:

- active: in place, from a copy, an item ticked but not in the copy's `ids`, an unticked one still in it, a plugin not
  registered, a paused server, null while loading; the sum of the repositories' counts equals the total;
- same name in two repositories, and twice in one repository; a Hooks row named after its plugin; a changed and an
  added script; a plugin script;
- problems: the order, each cause with one row, `EBUSY` and `ESTALECOPY` silent, a plugin without items that failed;
- `nextAfterUntick` in the middle, at the end, alone in its group, alone in the list; the undo row;
- the text of a repository row in each state of the spec; no row at all without a repository or a draft; drafts only;
- `rowsToShow` with local changes and conflicts: once, and again after they were gone;
- `package.json`: every command of a menu on `activeItem`, the three views and their sizes.

Live (`test/live/my-setup.live.js`, new): two repositories that both have a skill `code-review` (`makeTestRepo`,
`--name`). Untick one in My setup: its registration changes, the other stays. Undo. Reveal in Catalog with everything
collapsed. A pause and a conflict listed and followed. Counts and cost against `hook.registrations()`. An undo after
an update that changed a server: it must come back paused. A local change expands its repository once. The existing
scenarios find rows of both trees through `t.find` (`runner.js` walks both). The hook gets `setupTree()`, and
`viewDescription()` goes: `context` and `declared-paths` read the row `active-items` instead.

## Docs

README.md (the sections on the view, costs and troubleshooting; screenshots wait for 97-setup-walkthrough.md),
docs/development.md, docs/code-shape.md (the measurements of the spec, the undo without acceptance, the `s.changes`
trap), AGENTS.md (it has 148 bytes left below its limit of 24,000: shorten another line first). User texts say Catalog
and My setup, never "the Plugins section".

## Not to be done

No search or filter, no temporary additions, no new status bar text, no change to what is paused, copied or accepted,
no change in `opencode/`, no dependency, no version bump. A bug found outside this request is reported, not fixed.

## Result (2026-12-29, macOS, Cursor 3.36.16)

- Node suite: 1,659 tests. macOS 1,647 passed and 12 skipped, Linux 1,631 passed and 28 skipped. Syntax, Biome and the
  Python checks passed. **Not run on Windows.**
- Live: 35 of 35 scenarios in 85 s.
- Broken on purpose in a copy, each noticed by a test: an item not in the copy, a failed registration, the neighbour
  after an untick, one cause with several rows (three causes), counts on a repository that isn't loaded, local changes
  that don't expand, an Undo that accepts changed code, `s.changes` null while git runs, a menu bound to the other
  view, the wording of a failed copy, the order of the groups.
- The look, in the maintainer's signed-in Cursor with a renamed copy of the extension: My setup at five rows,
  repositories collapsed with their counts first, a pause, a conflict and local changes that expand their repositories,
  the Undo row and the next item selected.
- Review by agy (gemini-4-neon-high): round 1 found one major and three minors. The major: a window that starts while a
  sync or another window holds its repositories said 0 active items instead of `loading…`. Now `knowsActive` decides,
  and the scenario `my-setup` failed before the fix. Round 2 approved, nothing open.

Departures from the plan: an off plugin whose copy failed says "not up to date"; Needs attention keeps its rows during a
sync; My setup computes the badges of the item rows while Catalog is collapsed.

After the review, at the user's request (no reviewer has seen these): Needs attention above Project customizations, a
plugin row no longer counts a paused item, and `scripts/live-test.js` turns Cursor's updates off in its profiles (before,
a run on macOS could update the installed app). Each has a test that failed before the change.

Not tested: keyboard-only navigation, clicks by hand in Cursor (background clicks didn't reach it; the live scenarios
run the same commands), a narrow sidebar in Cursor (seen in VS Code).

Seen, left as it is:
- When local changes go and come back while Catalog is collapsed, the repository may not expand again.
