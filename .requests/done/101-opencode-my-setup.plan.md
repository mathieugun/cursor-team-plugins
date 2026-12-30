# 101. Plan and results

Read 101-opencode-my-setup.md first, its section "Rules added after the checks" above all. It wins over this plan. Then read 02-shared-code.md,
04-simple-rules.md and the OpenCode parts of `docs/code-shape.md`. Cursor's version is in `lib/setupTree.js` and, for Undo, `extension.js` (`offeredUndo` to `untickActive`).

Baseline (43b5362, macOS, Node 24): 1787 tests, 1775 pass, 12 skipped, 0 fail, 46 s.

## Who writes what

- **Implementer**: `lib/setupTree.js`, `lib/setup.js`, `extension.js` (only to use what moved), `opencode/` (code, GUI and README), `docs/development.md`, `docs/code-shape.md`, `test/`.
- **Main model, meanwhile**: `scripts/`, `AGENTS.md`, the request and this plan. The implementer doesn't touch them.

## 1. Shared logic (`lib/`)

Cursor's texts and behaviour stay as they are: its existing tests pass unchanged.

- `lib/setupTree.js`: take the grouping out of `activeGroups`: `groupItems([{ id, kind, name, repo, plugin, ... }])` gives, in the order of `GROUPS`, the kinds that have items, each sorted as
  today, each item with `source`: the repository, then the plugin when two rows of the group would look the same. `activeGroups` uses it.
- `buildCustomizationsNode` serves both hosts. An optional `unused` (Set of ids that the host can't load) adds the line `Not used in OpenCode` to a row's tooltip.
- `lib/setup.js`: the parts of Undo that are still in `extension.js` move here, and Cursor calls them:
  - `captureUndo(data, key, catalog, id)`: before the change. The `read` of `untickActive`, without the view's part. `null` when the id isn't an item of the catalog.
  - `offeredUndo(undo, { key, setup, catalog })`: `null` or `{ ...undo, currentId, label }`. Pure: `setup` is what `setupOf` gives now.

## 2. The server part

A new `opencode/setupView.js` works out what the panel shows of a project, from plain data. `opencode/manager.js` is long: it only calls it.

`opencode/index.js`, `getContextInfo`:
- `loadedItems` gets `kind`, `name`, `repoName`, `pluginId` and `pluginName` beside the ref, for the rules too. Today they are refs only, and what isn't in the catalog can't be named.
- `delivered`: whether each kind that `ctx` has a transform for has run once (`given[kind].key !== null`).

`getState` of a project gains `setup`. The settings page and an answer with `configError` have none.

```js
setup: {
  active: null | { total, groups: [{ kind, label, items: [{ key, id, name, source, note, help, checked, openable, gone }] }] },
  customizations: null | { added, excluded, help, items: [{ id, label, detail, help }] },
  problems: [{ key, name, text, source, help, reveal, retry }],   // source: the repository, '' for a repository's own row
  // reveal: { repo, plugin, item }, what is known of it; retry: the ref of a server
  undo: null | { id, label },
}
```

and each repository and plugin gains `counts: { active, available, other }`, `null` while `active` is `null`. **OpenCode refuses to send `undefined`** (request 100): leave a key out or give `null`.

- **Active**: one entry per loaded item. **Trap**: map each loaded ref to its id of now one by one (`currentIds([item])`), so that a renamed repository keeps its box and two repositories with one name aren't mixed.
  One that isn't in the catalog now is `gone`: from the names it was given with, key `<repoKey>|<id>`, no box, no file, no reveal, help `It is no longer in the repository. It stops when the repository can be published again.`
  - `note`: `still loaded` (unticked), `previous version in use` (a paused agent or server, or an item that can't load any more), `1 script paused` (`pausedScripts` whose `skill` is the item).
  - `help`: plugin, repository, `Added in this project` or `On in <preset>`, then what the note means.
- **Counts**: `active` is the entries of that repository or plugin, `gone` ones included. `available` is the items OpenCode can load plus the entries that are not among them, so it is never less than `active`.
  `other`: the rest. The sum over repositories is `total`, except for entries whose repository was removed.
- **Problems**, in the order of the request. `difference` and `connectionNote` of `opencode/gui/tree.js` already say why an item isn't loaded or connected: export and use them, as `opencode/marks.js` does with `treeRows`. Don't write a second version.
  - A repository has a row when it is a `problem` (`repoStatus`): an error, a conflict, or not loaded because of its name. Its items then get none, but for what waits for a review.
  - A failure of the whole list (`failedRepos` with `repoKey: ''`) is one row, `All repositories`, not one per repository.
  - Ticked, published, not loaded, without a name taken or a refusal: the reload failed. All of these make one row (`3 items`, or the item's name for one).
  - A server: `failed` and `needs_auth` only.
  - `not published yet` without an error of its repository: a row of its item, unless it only waits for a script that has its own row.
- **Undo**: the manager keeps one in memory. `toggleItem` takes `undo: true` with an untick: `captureUndo` under the lock, before the tick, `after` from `setupOf` after it, kept once the file is written, also when
  the publication then fails. Every other `toggleItem` leaves it alone: `offeredUndo` finds that the setup differs.
- New RPC method `undoUntick`, `{ project, id }`, through `target`: `id` is the one shown. Under the lock of `setup.json`: `restoreUndoProject`, else `stale`. It calls nothing that accepts code. Answer `{ generation, id, kind }`, the item's id of now.
- `resetChoices` exists since request 99 and gets its first callers.

`rowsToOpen` (`opencode/marks.js`) goes on with the rows of the catalog only.

## 3. The GUI

`opencode/gui/` can't require files outside it, and its script engine isn't Node: no `globalThis`. A new file `opencode/gui/setupRows.js` makes the rows of My setup, as `tree.js` makes those of the catalog. `init.js` draws them.

**One list.** Everything below the header is one `ui.virtualList`, on the settings page too, so that a row can be scrolled to. This worked in 2.7.0:

```js
ui.frame({ key: 'rows', direction: 'col', w: 'full', role: 'list', label: 'Team plugins', focusGroup: true }, [
  ui.virtualList({ key: 'list', w: 'full', scrollY: false, count: rows.length, estimatedRowHeight: 28, version, rowKey: (i) => rows[i].key,
    renderRow: (i) => drawRow(rows[i], target), ...(at === undefined ? {} : { scrollToIndex: at }) }),
])
// to go to a row: set `at` to its index, refresh; 80 ms later Layout.Focus(row.key), forget `at` (or a second time to the same row does nothing) and refresh
```

- **Trap**: rows are only drawn again when `version` differs. Count it up at every drawing.
- `renderRow` runs later than the drawing that made it: it uses the rows and the target of its own drawing, never those of another project that came meanwhile.
- `Layout.Focus` is called only for what the user just did (reveal, undo), never on a refresh: it would take the keyboard from the chat.
- After an untick OpenCode gives the focus to the next row by itself. Nothing to do.
- After Undo the row comes back once the item is loaded: remember its key, focus it when it is drawn in that project, forget it after 2 s, at the next action of the user or when another project is drawn.

**Panel**, exact labels, which the live test uses:

| Row | Key | Text |
| --- | --- | --- |
| Header, not in the list | | folder, and the icon button `Team Plugins settings` |
| `My setup` | `section:setup` | heading, folds |
| the preset | `preset` | as today |
| `Needs attention` | `attention` | the number; open at first; absent when empty |
| a problem | `problem:<key>` | name, text; a click reveals its row; `Try again` on a server |
| `Project customizations` | `customizations` | `+3 −2`; folded at first; absent when empty; action `Reset project customizations…`, which asks first |
| one | `choice:<id>` | the label of `buildCustomizationsNode`; action `Remove customization` |
| `Active items` | `active` | the number, or `loading…`; folded at first |
| | `undo` | first below it: `Undo: <name> removed`, a click undoes |
| a kind | `active-group:<kind>` | `Skills`, its number; folded at first |
| an item | `active:<id>` | box, name, `source · note`; a click opens the file; action `Reveal in Catalog` |
| `Catalog` | `section:catalog` | heading, folds; action `Sync now` |
| the banner | `updates` | as today, with `Mark all seen` |
| the tree | as today | |
| `Manage repositories…` | `manage` | opens the settings page |

- When Undo is all there is, `Active items` still unfolds.
- Repositories start folded, in both places. `openMarked` still unfolds the parents of what is newly marked or paused.
- Repository rows of the panel: `8/74`, then only what is worth knowing: another branch, a state other than `up to date`, `1 paused`, `2 updated`. Action `Sync` only. Every plugin row says `8/12`. The tooltip: `8 loaded, of 74 that OpenCode can load. 5 others can't be loaded in OpenCode.`
- Settings page: repository rows as today (state, sync time, `Remove`), without counts, and plugin rows without `5/6`.
- **Try again**, everywhere: help `Try again. Starts it in every open project where it isn't connected.`
- `mobile: { title: 'Team Plugins', order: 50, kind: 'menu', icon: 'cube' }`. It shows as an entry of **More…** below 768 points.
- A project that is loading, an error and `configError` show as today.

## 4. Tests

New files (`test/opencode-setup-view.test.js`, `test/opencode-setup-gui.test.js`), with the cached fixtures of `test/opencode-helpers.js`. The fake `ui` of the GUI tests needs a `virtualList` that calls `renderRow`. Break each of these in a copy and see a test fail:

| Behaviour | Case |
| --- | --- |
| What runs is listed | A skill deleted by the team while the repository keeps its previous version: listed, counted, no box. Today 3 run and 2 show |
| Once each | An item ticked by itself and by its plugin; a repository renamed after the load; two repositories of one name |
| Counts | Sum over repositories = total. A loaded rule that isn't always applied any more: `active` is never more than `available`. Paused with no version loaded: 0 |
| Equal names | Two team skills of one name: one loaded, the other a problem that names the winner. A project's own command: a problem in A only, gone once unticked there |
| Loading | `delivered: false`: `loading…`, no counts, no problem of "not loaded" |
| Problems | One row for a repository error with 5 ticked items; one for a failed reload of several; none for a starting or turned-off server, offline, a waiting update; still there with nothing active |
| Undo | Restores exactly: an addition, an exclusion, nothing, a project without an entry in `setup.json`. Gone after another tick, a reset, a preset switch or an edit of the preset. Follows a recorded rename; not offered for another item at the old id. Another project's key, or another id: refused, nothing written. Code that changed since the untick comes back paused. The accepted record is the same byte for byte |
| Customizations | A redundant one says so; an unavailable one stays and can be removed; reset leaves the preset and other projects |
| GUI | Reveal unfolds, scrolls, focuses, and works twice; no `Layout.Focus` on a refresh; Undo's focus dropped after a change of project; a late answer; the project of the drawing is sent after a change of chat; folds stay over refreshes; `version` differs at each drawing |
| Settings | No counts, no My setup, `setup` absent from its answer |
| Secrets | A server's arguments and variables are in no answer (extend the test of request 75 or 86) |
| Undefined | The test over all answers of request 100 also covers `undoUntick` and the new state |

## 5. Documentation

- `opencode/README.md`: the panel's two parts, what the counts mean, Needs attention, removing and resetting customizations, Undo, Reveal, **More…** in a narrow window, the scope of **Accept** and **Try again**. Take out what
  no longer holds (buttons that left the panel, open repositories). `test/opencode-readme.test.js` checks the README.
- `docs/development.md`: modules, RPC, tests. `docs/code-shape.md`: the reasons and the request's table of probes, in short entries.

## Not to be done

No temporary additions (102), token estimate or composer control (103), first-use screen (104). No search. No change to Cursor's behaviour or texts, to pausing, or to what is published. No new dependency.

## Results (2026-12-30, OpenCode 2.7.0, macOS)

Built as planned. What differs:

- A problem names its repository (`review-pr`, `name already used · other`): two teams' items of one name gave two rows that looked the same.
- The error of a repository hides only what it explains (`not loaded in this project`, `not published yet`). A taken name, an item that OpenCode refused and a server that failed keep their rows.
- A repository that isn't loaded because another one has its name is a problem too. One replaced by a local clone isn't.
- Undo ends for good with the next change of the project's setup, also when a later change brings the same setup back (`endUndos`). It unfolds the group of its item.
- An active item has an **Open file** button too. The banner and **Manage repositories…** fold with Catalog, and Catalog unfolds for a new mark.

Found only in the real app: the banner was built once and drawn later by the list, and OpenCode showed "a node from an earlier render can't be reused" in its place. The fake lists of the tests
now draw each row twice and refuse the same node.

| Check | Result |
| --- | --- |
| Suite, macOS | 1821 tests, 1809 pass, 12 skipped, 0 fail |
| Suite, Linux | 1821 tests, 1793 pass, 28 skipped, 0 fail |
| Live, `main` (41 steps), `presets`, `setup` (new, 9 steps) | all pass; `main` was adapted to the new panel |
| Broken in a copy | the implementer's list of section 4, then 11 more after the live run and the review: a test fails for each |

**Review**: agy (gemini-4-neon-high), approved in round 2 of 2. Round 1 had 2 majors (Undo didn't unfold the group; the repository with a taken name) and 4 minors (an Undo that came back to life, three gaps in the tests), all
fixed in one commit that round 2 saw. Its `breaks:` line: "5 run, 0 noticed, 20 seconds; suspected only: 1".

Not tested: Windows (CI does, after the push), a screen reader, a real MCP sign-in, an item that is gone from its repository in the real app (a test covers it).
The picture of the panel in `opencode/README.md` is older than request 99: take a new one once 102 to 104 are in.
