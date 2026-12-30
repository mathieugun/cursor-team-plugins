# 102. Plan and results

Read 102-opencode-temporary-additions.md first; its section "Decided before the plan" wins over this plan. Then 02-shared-code.md, 04-simple-rules.md and the OpenCode
entries of `docs/code-shape.md` (from "OpenCode project scope" to "My setup in the panel"). Cursor's version is in `lib/temporary.js`, `lib/setupTree.js` (`buildTemporaryNode`), `lib/treeModel.js`
(`showTemporary`) and `extension.js` (3228 to 3345).

Baseline (669aabc, macOS, Node 24): 1821 tests, 1809 pass, 12 skipped, 0 fail, 34 s.

## Who writes what

- **Implementer**: `lib/temporary.js`, `lib/setupTree.js`, `extension.js` (only to use what moved), `opencode/` (code, GUI, README), `docs/development.md`, `docs/code-shape.md`, `test/`.
- **Main model, meanwhile**: `scripts/`, `AGENTS.md`, the request and this plan. The implementer doesn't touch them.

## 1. Shared logic (`lib/`)

Cursor's texts and behaviour stay as they are: its existing tests pass unchanged.

- `presetEntry`, `catalogEntry`: an optional last argument `{ usable }`, a function of a child. With it an entry holds only usable children, and never the id of a plugin without children. Without it, as today.
- Out of `picker`: `extraItems(catalog, layer, allowed)` returns `(entry) => children` that the entry would add. `allowed(plugin, child)` is a function. `picker` uses it with the selection that it is given today.
- Out of `withSavings`: `onlyFrom(catalog, layer, active)` returns Map entry id -> the children that would go if the entry went now (one supplier, no lasting choice, in `active`). `withSavings` uses it.
- Out of `buildTemporaryNode`: `temporaryMembers({ catalog, paused, temporary }, entry)` returns `[{ key, plugin, item, pause, kept }]`, the facts, and each host writes its own text.
- `keepItem(data, key, catalog, entries, id)`: the body of `keepInProject`. It writes the lasting choice only when the item is supplied and isn't in the lasting selection. It never accepts code. `extension.js` calls it.

## 2. Where the additions live

A new `opencode/additions.js`, one store for each data folder, on `globalThis` (`Symbol.for('opencode.teamPlugins.additions')`), as `index.js` does for its registry: each instance runs its own copy of
`index.js` and has its own manager, and a location reload replaces them all. `createManager` and `setup` take an `additions` option for the tests (another store = another server); the default is that of the data folder.

```js
// project key -> its records, in the order they were added: { entry, items: [], local: [] }
open(dataDir) -> { of(projectKey), all(), add(projectKey, entry), remove(projectKey, ids /* null: all */) }
scopeText(directory) // the text of the request, with the folder's name
```

`entry` is what `lib/temporary.js` made. `items` and `local` are what the last publication worked out for it (section 3), empty until then.

- **A record owns its result.** A publication writes `record.items` on the records it read at its start. A record that was removed meanwhile is no longer in the store, so what is written there reaches nobody. That
  is the whole protection against a late publication: no revision number, no retry. Don't copy records.
- Nothing of this is written to disk: not in `setup.json`, `resolved.json`'s items, setups or local clones, `accepted/`, nor the log.

## 3. The publication (`opencode/manager.js`)

`loadCatalogsAndSelection`: `rawEff` becomes the union of all setups **and of all additions of this store**: `temporary.overlay(merged, union, entries of all projects).raw`. As an overlay only adds, one overlay over the
union is the same as one per project. Also return the union without them as `lasting`. With that alone, pauses, snapshots, held versions, notices and the acceptance of a tick count the additions.

`toggleItem` works out its own union for `acceptTurnedOn`: it needs the same overlay. **Trap**: without it, ticking the plugin accepts an agent that is only temporary and still waits for a review.

`rebuildAndPublishUnlocked`:
- Read the records once per attempt, together with the settings.
- `items` of `resolved.json`: only those in `lasting` (on the kept catalog for a repository that keeps its previous version). `snapshots` names the snapshots of all plugins in use, temporary ones included: it names
  folders, it activates nothing, and the snapshot is then neither deleted nor built twice. `local` as today, without additions.
- For each record: `items`, the published form of what its entry supplies, in the order of the list, **also those that a lasting choice has too** (the user can untick that one while the addition stays). `local`, one per
  clone in which it has ids: `{ ...entry of the clone, setups: [{ preset: { enabled: ids, excluded: [] }, project: { enabled: [], excluded: [] } }] }`, with the ids named as `localChoices` does, and only ids whose
  repository in the entry is that clone.
- A paused server isn't published for an addition either: same filter.
- **A repository that keeps its previous version** (`keepPrevious`, `wait`): what it keeps comes from `prevManifest.items` and from the records' `items`, which `resolved.json` doesn't have. The kept catalog needs `repoKey` on
  its plugins, as `overlay` compares it. **Trap**: without it a busy checkout drops the temporary tools.
- `confirmEmpty` also when only records have items of that repository.
- Write the records right after `writeResolved` and before `removeOtherSnapshots`.
- When an attempt is stale or throws, the records keep what they had.

`serversToRestart`: the ticks of a server's project include its additions.

## 4. A session (`opencode/resolved.js`, `opencode/index.js`)

`loadActiveFromResolved({ ..., additions = [] })`, records of the project. It reads the lasting items first, as today, then those of the records, each once and only when no lasting item has the same `repoKey` and `id`, and
gives them to `resolveCollisions` **after** the lasting ones. The first one wins a name there, so the everyday item keeps it. What can't be read among the additions is in `failed` and drops only
additions, never the lasting items of the same repository. `dirs` and `listed` include their clones.

`index.js`: `refreshLocalState` passes `additions.of(projectKey)`, read anew each time, so that a late transform finds what is there now. `localDirs` (what is watched) also has the clones of all records of the
data folder. A command-line process has an empty store. It reads, never writes, and makes no git call: as today.

## 5. Actions

RPC methods, all through `target` (they name their project):

| Method | Input | Answer |
| --- | --- | --- |
| `listTemporary` | | `{ scope, rows: [{ source, label, detail, added, items: n, names: [], skipped: [{ name, reason }] }] }` |
| `previewTemporary` | `source` | `{ view, token, runsCode }` |
| `addTemporary` | `source`, `token` | `{ generation }` |
| `removeTemporary` | `ids`, or null for all | `{ generation }` |
| `keepTemporary` | `id` of an item | `{ generation }` |

- `source`: `{ kind: 'personal', id }`, `{ kind: 'team', repoKey, name }`, `{ kind: 'plugin' | 'item', repoKey, id }`, and in the rows of the picker `version`, a hash of the entry's ids and repositories: when it differs from
  now, the answer is `stale`, as the user saw other items.
- Rows in Cursor's order: my presets, team presets, plugins, items. One without a usable item isn't listed, except a preset (0 items, with what it skips). `skipped`: not used in OpenCode with its reason, and a name
  already used with its winner. `items` and `names` leave the skipped ones out. Work on the whole list must stay linear: 600 rows answer in well under a second (read the project's own files once, not per row).
- The preview is the view of a preset action (`comparison`, `opencode/presets.js`) from the project's present selection with its additions to the one with this entry too. Title `Add <label> temporarily?`, first line the scope, button
  `Add temporarily`. `runsCode`: an agent, a server or a script comes on, or the pauses of its repository can't be told. In a local clone, which has no pauses, a skill with a file that `isScript` (`child.files`,
  by its name) or `moreFiles`.
- `addTemporary` always works the token out again, in the queue, and refuses with `stale` when it differs. Already added (`isAdded`): `validation`, `<label> is already added. Remove it first to choose its current contents.` No usable
  item: `validation`. Nothing is awaited between the last check and `additions.add`.
- `removeTemporary` doesn't wait in the queue, which a sync can hold for minutes: it removes from the store at once, tells every instance (`onStateChanged`), and then publishes in the queue. A failure of that publication
  is logged, not answered: the tools are gone already, and the next one cleans up.
- `addTemporary`: when the publication fails the record stays, listed as `not published yet`, and the error is answered, as for a tick.
- `keepTemporary`: `changeChoices` with `keepItem`. The addition stays; the item is then `also temporary`.
- **No undefined** in an answer: OpenCode refuses to send it, after the change was made.

Presets: with additions in the project, `comparison` with `here` overlays them on both sides, so that a preset switch doesn't say `Turns off` of a tool that stays. Names taken are worked out with the lasting items first.

## 6. The state (`getState`, `setupView.js`)

- `selected` stays the project's lasting tick. An item that additions supply gets `temporary: [entry ids]`, absent otherwise. One helper `wanted(item)` in `opencode/gui/tree.js` (`selected` or `temporary`) replaces `selected`
  wherever the question is "should it run": `difference`, `statesOf`' callers, `collisionOf`, `unset`, `unusableInGit`, the paused scripts, `itemProblems`, `activeItem`. The boxes of items and plugins stay on `selected`. **Trap**: go through every
  use of `selected` in `manager.js`, `setupView.js`, `marks.js` and `gui/`.
- `published` counts the project's records. The settings page stays about lasting choices, but the paused items there are those of the union, so that they can be reviewed.
- Unticked, not temporary and still loaded: `still loaded`, help `Not chosen any more, but still loaded. Sync now tries again.`
- `setup.temporary`: `{ scope, entries: [{ id, label, source, kind, single, count, removes, items: [{ id, name, kind, detail, help, temporaryOnly, openable }] }] }`, always there in a project's answer. `label` and `source` are those of
  now (`overlay`). An item's `detail`: `unavailable`, paused, `name already used`, `also in this project`, then its kind and plugin. `removes`: how many loaded items would go with it (`onlyFrom` over what is loaded).
- Active items: `temporary` or `also temporary` in the note, with the number of suppliers when there are several, their names in the help. A temporary-only one has no box. A lasting one says in the help of its box: `Unticking changes
  this project only. A temporary addition still supplies it.`

## 7. The GUI

`opencode/gui/` can't require files outside it.

My setup, between **Project customizations** and **Active items**, as in Cursor. Exact labels, which the live test uses:

| Row | Key | Text |
| --- | --- | --- |
| nothing added | `add-temporary` | `Add temporarily…`, icon `plus`, the scope as its help |
| the group | `temporary` | `Temporary`, the number of entries; open at first; actions `Add temporarily…` and `Clear all`, always shown |
| the scope | `temporary-scope` | first below it, wrapped text, not a button |
| an entry | `temporary:<id>` | icon `clock`, label, `N items · source`; folds, except for a single item, which has its item's state in place of the number; help: `Removing it turns off N items now.`; actions `Keep in this project` (a single temporary-only item) and `Remove temporary addition` |
| an item of it | `temporary-item:<entry id>:<id>` | name, detail; a click opens its file; actions `Keep in this project` when temporary-only, `Reveal in Catalog` |
| | `add-temporary` | last |

- In Active items and Catalog an item that is only temporary has a `clock` in the place of its box, and the actions `Keep in this project` and `Remove temporary addition`. One that is also ticked keeps its box and has the
  second action. Several suppliers: `Dialog.SelectAsync`, `Remove which temporary addition?`, with label and source.
- Catalog: `Add temporarily…` on a plugin and on an item that can be loaded and isn't on yet. Preset picker: a last option `Add temporarily…`, `Keep this setup and add tools to it`. Team preset view: a button
  `Add temporarily`. The settings page has none of it: it stands beside no project.
- **The picker** is a view of the presets dialog (`presets.js` has its stack, its loading and its late answers), drawn in a new `opencode/gui/temporaryDialog.js`: title `Add temporarily`, the scope, the filter, and
  `ui.frame({ focusGroup: true, role: 'list' }, [ui.virtualList(...)])`, which held 600 rows in 2.7.0. A row: label, `+3 items · source`, then the names; `2 not used in OpenCode`, `1 name already used` with the reasons in the
  help; `Already added` isn't a button. The filter looks at label, source and names. `renderRow` builds a new node each time, and `version` counts up.
- Choosing: `previewTemporary`; without `runsCode` it is added at once with that token, else the look view opens, whose button adds. After a refusal the view is asked again, as for presets. A second press while the first is
  under way does nothing.
- After adding, the dialog closes and a message says `Added <label> temporarily` with the scope. Every action sends the project of its drawing, whatever is in front later.
- Clear all doesn't ask: it is quickly undone by adding again, and it is what the user should do when done.

## 8. Tests

New: `test/opencode-additions.test.js` (store, publication, session), `test/opencode-temporary.test.js` (actions, state), `test/opencode-temporary-gui.test.js`. Cached fixtures of `test/opencode-helpers.js`; tests that need no git use none. Keep
each under ~20 tests. Break each of these in a copy of the repository and see a test fail:

| Behaviour | Case |
| --- | --- |
| Overlap | Request, check 1, first half: A on, B excluded, Debugging (A, B, C), Performance (C, D); remove, keep, clear. B's exclusion and `setup.json` byte for byte at each step but Keep |
| Everyday name wins | A lasting skill and a temporary one of the same name, whose repository comes **first** in the settings: the lasting one is loaded, the other is `skipped` in the row, in the preview and in the list. Unticked: the temporary one takes the name |
| Isolation | Another project, another store on the same data folder, a command-line read: never loaded. `resolved.json` has the snapshot, and no item, setup or clone |
| Reload | An instance ends and another starts for the same project: still there. Then removed: gone in both spellings of the folder |
| Late publication | Clear while a publication is stopped after it read the records: nothing comes back, in the next check either |
| Clear at once | A sync that holds the queue: Clear unloads before the sync ends. A publication that fails: Clear still unloads, without an error |
| Failed unload | OpenCode refuses the reload: `still loaded`, and Sync now unloads it |
| Fixed contents | A new item in the plugin or preset, a preset edited or deleted, an item that becomes usable, a repository replaced by one of the same name: nothing new runs. A recorded rename: followed |
| Keeps its version | A checkout held by another process, an unreadable clone: the temporary items stay |
| Pauses | A temporary agent that an update added: waits, and add, keep, clear and **ticking its plugin** accept nothing (compare `accepted/`). An update of a temporary agent: the version before stays. Accept: the new one |
| Servers | An automatic sync that would restart a temporary server asks first. Another project's server isn't restarted by add or clear |
| Local clone | Used only by an addition: loaded, edited (watched), its folder open to a team agent, not in `resolved.json`. A skill with a script asks first |
| Preview only for code | Skill, rule and command: `runsCode` false. Agent, server, a skill with a script: true, and `addTemporary` without its token is refused. An update between preview and add: `stale` |
| Preset switch | The look doesn't say `Turns off` for a tool that an addition supplies, and the addition survives |
| State | `selected` false and `temporary` set: no box, no `still loaded`, the counts and Needs attention include it. Keep: `also temporary`. A plugin's box ignores additions |
| Picker | 600 items: linear. A stale `version` is refused |
| GUI | Labels and keys of section 7; one supplier, several suppliers; the project of the drawing is sent after a change of chat; a double press adds once; Cancel adds nothing; the settings page has no such action |
| Undefined, secrets | The two tests over all answers (requests 75 and 100) cover the new methods and the new state |
| Cursor | Its tests unchanged |

## 9. Documentation

- `opencode/README.md`: a section **Temporary additions** (add, scope, what ends it, the CLI, Keep, Clear all, what waits for a review, an equal name) and the comparison table, whose row says `Not available`. Say that removing a tool
  doesn't take back what a chat was already told. `test/opencode-readme.test.js` checks the README.
- `docs/development.md`: module, RPC, tests. `docs/code-shape.md`: the reasons, the measurements of the request, the differences from Cursor (memory of the server, not a window; the everyday name wins) and the two
  servers on one data folder. Short entries.

## Not to be done

No token estimate and no composer control (103), no first-use screen (104). No timer that ends an addition. No file of additions. No change to Cursor's behaviour or texts, nor to what an update or a tick accepts. No new dependency. A bug found
elsewhere is reported, not fixed.

## Implementation notes

- The temporary picker and confirmation tests use the window harness in `test/opencode-presets-gui.test.js`. The live scenario checks two
  projects, an independent server, shared command-line chats, conflict-free Keep and Clear, name collisions, paused code and location reloads.
  It stops and relaunches the isolated Desktop process, verifies that the same server still has the addition, then kills the server and checks
  that the replacement has the project's saved choices alone.
- The code preview checks skill files on disk as well as committed scripts. This covers uncommitted scripts in a managed clone that the
  snapshot can carry, and scripts in a local clone, which has no pause record.

## Antigravity review fixes

- Confirmations refresh stale membership with a new preview and token. Single-item rows show their state and source once. Keep refuses
  an item that has become unsupported, and the panel removes that action while still offering removal of the temporary supplier.
- The state shows a missing temporary-only checkout before the next publication. When it cannot rebuild that checkout, publication
  preserves the exact snapshot directories the retained items use, including those absent from the previous manifest.
- The temporary picker and preview resolve equal names in the session's repository order. Tests cover a pair of repositories for which
  plugin-name order reports the wrong winner, plus the confirmation retry, supplier choice, Keep, Clear and temporary clock rows.

## Results (2026-12-30, OpenCode 2.7.0)

Antigravity reported no remaining findings in round 2 on `0b74654`.

| Check | Result |
| --- | --- |
| macOS, Node 24.24.0 | 1,852 tests, 1,840 passed, 12 skipped |
| Local OrbStack Arch Linux, Node 26.15.1 | 1,852 tests, 1,824 passed, 28 skipped |
| OpenCode Desktop live | `main`, `setup` and `temporary` passed. `presets` passed alone after a timeout in the parallel run. |
| Cursor extension syntax, Biome and Python utility suites | Passed |

Windows verification is the post-push CI run. The temporary-additions live scenario stops the offscreen Desktop process directly,
then checks that the same server still has the addition and that a replacement server starts without it.
