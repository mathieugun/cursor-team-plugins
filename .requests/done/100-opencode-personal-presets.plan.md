# 100. Plan and results

Read 100-opencode-personal-presets.md first. It wins over this plan. Then read 02-shared-code.md, 04-simple-rules.md and the
OpenCode parts of `docs/code-shape.md`. Cursor's version of the same workflow is in `extension.js` (`presetSession` to `copyTeamPreset`).

Baseline (b7f4a5f, macOS, Node 24): 1746 tests, 1734 pass, 12 skipped, 0 fail, 33 s.

## Who writes what

- **Implementer**: `lib/personal.js`, `lib/presetActions.js`, `opencode/` (code, GUI and README), `docs/development.md`, `docs/code-shape.md`, `test/`.
- **Main model, meanwhile**: `scripts/opencode-live-test.js`, `AGENTS.md`, the request and this plan. The implementer doesn't touch them.

## 1. Shared logic (`lib/`)

Cursor's texts and behaviour stay as they are: its existing tests pass unchanged.

`lib/personal.js`: `snapshot`, `editorRows`, `editedSelection` and `summary` take one more option, `usable(child)`, whether the host loads an item.
Without it, everything is usable.

- `snapshot`, not following: a whole plugin becomes its included items that are usable. An item that is also ticked by itself stays, usable or not. The
  `onlyWhole` exemption is Cursor's: with `usable`, such a plugin has nothing to list and goes.
- A **team copy** first drops what isn't a plugin or a usable item, then is a snapshot. Its value never has an unusable item, also when following.
- `editorRows`: an unusable item is a row only when the preset names it in `enabled`. Give the others apart, for the list shown without a box.
- `editedSelection`: **trap**. An item without a row isn't "unticked": with **Follow** on, it would be written as excluded. Its written exclusion, if it
  has one, stays, and nothing else is written for it.
- Counts as data (usable items on, others on, unavailable selections and exclusions), from which `summary` makes Cursor's text.

`lib/presetActions.js`:

- `selectionChanges` and `preview` split into data and Cursor's text. With `usable`, only usable items count, and nothing is said of hooks or of
  servers that `plugin.json` declares. Follows, stops following and unavailable choices stay.
- `applyAction` split into its check (Cursor's, against what it showed) and the change itself, which OpenCode calls after its own check.

## 2. The server part

A new `opencode/presets.js` works everything out, without a lock or a write. `opencode/manager.js` is already long: it only gets the calls.
The setup lock, the catalogs, the pauses and the publication stay there.

**Usable** comes from `convert.classifyPlugin`, through `effective.effectivePlugins`, once per answer for the whole catalog.

`getState` gains `presets`, for the settings page and for a project:

```js
{ mine: [{ id, name, isDefault, projects, items, unused, unavailable }], // projects: how many chose it (presetActions.usage)
  team: [{ repoKey, repoName, name, description, items, unused }] }      // from the `presets` of each active catalog
```

RPC, replacing `choosePreset` (one way to change a preset; its tests move to `use`):

| Method | Input | Answer |
| --- | --- | --- |
| `getPreset` | `{ id }`, `{}` for a new one, or `{ team: { repoKey, name } }` | For the editor: `{ name, version, plugins: [{ id, name, repoName, follow, items: [{ id, name, kind, on }], unused: [{ id, name, kind, reason }] }], unavailable: [{ choice, id }] }`. For a team preset: its description, usable items, and the rest with reasons |
| `previewPreset` | `{ project?, action }` | `{ view, token }` |
| `savePreset` | `{ project?, action, token? }` | `{ generation, presetId }` |

`action.type`:

| Type | More | Project | Shown first |
| --- | --- | --- | --- |
| `create` | `name`, `changes`, `version` | | |
| `duplicate` | `id`, `name`: the exact written choices | | |
| `rename` | `id`, `name` | | |
| `copy` | `team`, `name`, `follow`, `use` | with `use` | yes |
| `save` | `name`, `follow`: the current setup, the project stays on its preset | yes | yes |
| `edit` | `id`, `changes`, `version` | | yes |
| `absorb` | the project's preset takes its choices, which are cleared in the same write | yes | yes |
| `default` | `id` | | yes |
| `delete` | `id`, `replacement` when it is in use | | yes |
| `use` | `id`, or `null` to follow the default | yes | yes |

- `changes`: `[{ choice: 'item' | 'follow' | 'enabled' | 'excluded', id, on }]`, only what the user changed in the editor (`enabled` and `excluded`: the
  unavailable ones). `version`: a hash of the written preset and of the rows that `getPreset` gave. Another one now is `stale`: without it, a skill that
  arrives while the editor is open would be written as excluded.
- `token`: a hash of the action, of what it would write and of the view. `savePreset` reads the configuration, `setup.json` and the catalogs **under the lock of
  `setup.json`**, works the action out again, and refuses with `stale` when the token differs or is missing for a type that is shown first.
  A refusal writes, publishes and accepts nothing.
- A project action goes through `target` in `opencode/rpc.js`, as `toggleItem` does. Without a project, `savePreset` refuses the types that need one, and
  `projects` in `setup.json` stays as it is.
- Names: `presetActions.nameError`, trimmed, `validation`. An unknown preset or replacement: `not_found`.
- The only preset can't be deleted. A preset in use needs another one as replacement, also when it became in use after the view.
- Nothing here calls `acceptTurnedOn`, `acceptPaused` or `acceptKeys`.

`view` is data, and its texts are written here, not in the GUI:
`{ title, about: [text], sections: [{ title, items: [text], tone? }], follow: { plugins: [name] } | null, confirm }`. `follow` is given for `copy` and `save` when the
source has a whole plugin; not following is the default. Sections, each left out when empty:

- **Turns on**: agents, each with what it may do without a question; MCP servers; scripts; then the other items. **Turns off**, servers named first.
- **Waits for your review**: what would be paused after the change and isn't paused now, from `pausing.pausedItems` on the selection after it, with the code and record that
  `evaluatePauses` gave for the selection of now. Never evaluate the pauses with a selection that isn't saved: `loadPauses` writes in the record.
- **Follows new items of**, **Stops following**, what is unavailable, and **Not used in OpenCode**.
- A local clone that something is turned on from: `Changes in <folder> take effect without a review.`

`edit`, `default`, `delete`: compare the presets themselves, so that this project's exclusions hide nothing. `about` says who follows: how many projects chose it, and,
for the default, every project that didn't choose one. `use`, `copy` with `use`: compare this project's setup before and after. `absorb`: the presets, and that this project's
choices are cleared. When nothing changes, say so.

Scripts turned on: `pausing.componentsToAccept` gives them (a pure function), with the selection of before. An agent's rights: the last rule for `edit` and for `shell`
whose resource is `*` (`agents.matches`), as `can edit files`, `asks before it edits files`, `can't edit files`, and the same for commands; `in some cases` when a rule
for another resource follows; nothing for an action without a rule.

## 3. The GUI

New files under `opencode/gui/`, as `init.js` is long: the dialog and its flows apart from the drawing of rows. The window's script engine isn't Node: no
`globalThis`, no `require` out of the folder. Stay with the language and the calls that `init.js` and `tree.js` use already. Real samples from 2.7.0:

- `Dialog.PromptAsync({ title, body, initial })` -> the text, or `null`. `Dialog.SelectAsync({ title, placeholder, value, options: [{ value, label, description, group }] })` ->
  a `value`, or `null`. Both, and `ConfirmAsync`, open over our dialog and leave it open. `Dialog.Open` of another dialog of ours closes the first.
- A filter: `const editor = ctx.CreateEditor('')` once, `ui.field({ key, editor, label, placeholder })`, `editor.Changed.Connect(fn)`, `editor.Text()`, `editor.SetText('')`.
- `ctx.AddDialog(...)` returns a contribution with `Refresh()`. In a `large` dialog: `ui.col({ w: 'full', h: 'full' }, [head, ui.col({ grow: 1, minH: 0, w: 'full', scrollY: true }, rows), buttons])`.

**One dialog**, id `presets`, `size: 'large'`, with a stack of views: a list of team presets, a team preset, a file, the editor, the last look. Back returns to the view before
with everything as it was. Esc closes it all and changes nothing. While a save runs, its button is loading and pressed once. A late answer of a view that is gone is ignored.
After `stale`, the message shows in the dialog and the view is asked again: in the editor the user's changes stay, those whose row is gone excepted, and
the last look must be read again.

Exact labels, which the live test uses:

- **Settings**, above the repositories, in the same list of rows (`treeRows`, same folds and keyboard):
  - `My presets`, with the action `New preset…`. Each preset: name, then `default · 3 items · 2 projects` (parts that don't apply are left out; `1 project`; `, 2 not used in OpenCode`
    and `1 unavailable` when there are some). A click is **Edit…**. Actions: `Edit…`, `Duplicate…`, `Rename…`, `Make default` (not on the default), `Delete…`.
  - `Team presets`, only when there are some: name, then `<repository> · 3 items`. A click opens it.
- **Panel**: one row above the tree, key `preset`, name: the preset's; detail: `default` when it follows it. A click opens a `SelectAsync` titled `Preset for <folder name>`:
  groups `My presets` (each with `in use`, `default`, counts), then `Use default`, `Team presets`, `This project` (`Save current setup as…`, and
  `Save customizations to <name>…` when there are choices), then `Manage presets…`, which opens the settings page.
- Team preset: `Make a personal copy…`, `Copy and use in this project…` (only from a panel), `Close`. A click on an item shows its file, with `Back`.
- Last look: two radios when there is `follow`: `Only the items of today` and `Also new items of <plugins>`. A pick asks for the view again. Buttons: `Cancel` (or `Back`), and `view.confirm`:
  `Save`, `Make default`, `Delete`, `Use in this project`, `Copy and use`.
- Editor: `Filter`, then each plugin with the box `Follow new items of <plugin>` and its items, the unused ones faint with their reason and no box, then
  `Unavailable`. Buttons `Save` (`create`) or `Save…` (`edit`), and `Cancel`.
- After **Add repository** or **Add local clone**, when the new repository has team presets, the dialog lists them under `Presets of <repository>`, with `Skip`.

A flow keeps the location and the project that it started in, whatever tab is in front later. An action of the settings page sends no project.

## 4. Tests

Node, in new files (`test/opencode-presets.test.js`, and one for the GUI), with the cached fixtures of `test/opencode-helpers.js`. Break each of these in a copy and see a test fail:

| Behaviour | Case |
| --- | --- |
| Finite copy | Mixed preset (glob rule, hooks, Cursor-only server, converted agent): only usable items, a new item doesn't come. Following: it does, exclusions kept |
| Copy apart from the team's list | The list changes afterwards: the copy is the same |
| Own save | An unusable item ticked by itself stays, its unusable neighbours from a whole plugin don't |
| Editor | Unusable items without a row write no exclusion when follow is on, off, turned on and turned off. The last tick doesn't follow the plugin. Unavailable and aliased ids keep their spelling. Names with a slash (`@org` and `@org/review`) |
| New item while the editor is open | `stale`, nothing written |
| Stale | Changed meanwhile: the team's declaration, the preset, the project's choices (`absorb`), a new user of a preset being deleted, the default. Each refused with `setup.json`, `resolved.json` and the accepted record byte for byte the same. A tick of another project passes |
| Preview | Changes nothing on disk, the record included. A changed server and a new agent are listed as waiting. Hooks and Cursor-only servers are never said to start. This project's exclusion hides nothing of a shared edit |
| No approval | `use`, `copy`, `edit`, `absorb`, `default` leave a paused agent, server and script paused |
| Followers | Rename: both users follow. Default: only followers move. Delete: an explicit user stays explicit, a follower follows the new default, no project is left without a preset |
| `absorb` | Written into the preset and cleared here in one write, B's choices untouched, a redundant minus handled |
| Target | A project action without or with another project's key is refused. A settings action leaves `projects` as it was |
| Secrets | An MCP server's arguments and variables are in no answer |
| GUI | Each flow's calls; Esc and Back change nothing; a late answer; a double press saves once; the project of the start is sent after a tab change; `Skip`; changes kept after `stale` |

## 5. Documentation

- `opencode/README.md`: presets in the first use, a section on them (default, choosing, copying, today's items or following, saving, what waits), the comparison table, the scope of each action. Remove
  that they aren't used and that the default can't be changed. Projects are counted, folders that are gone included.
- `docs/development.md`: modules, RPC, tests. `docs/code-shape.md`: the reasons and the probe's findings (the request's table), in short entries.

## Not to be done

No temporary additions (102), token estimate (103), list of customizations or reset button (101). No project names or paths stored. No change to Cursor's behaviour, no
write in a team repository, no import from 0.1.x, no new dependency.

# Results (2026-12-30)

**Suite**: 1787 tests. macOS: 1775 pass, 12 skipped, 0 fail. Linux: 1759 pass, 28 skipped, 0 fail. Windows wasn't run: CI is its first check.

**In the real OpenCode Desktop 2.7.0** (`scripts/opencode-live-test.js`, all passed on the final code): the 41 steps of `main`, and a second scenario, `presets`
(`scripts/opencode-live-presets.js`, 10 steps, 23 s), run at the same time in an app of its own. It adds a repository and skips its presets, looks at a team preset and a
file, copies it, edits the copy over two repositories with the filter, uses it in two projects, changes the team's list, adds an item and changes a server (which waits, also
after a switch), refuses a last look that is out of date, saves customizations for both projects, edits in a window of 900 x 600 while the preset changes,
renames, changes the default with a third project that follows it, and deletes a preset in use.

**In Cursor** (isolated instances, `scripts/live-test.js`): the scenarios presets, personal-presets, temporary, setup-file, upgrade and first-use pass.

**Found in the real app**

- **Use default** was saved, then said to have failed: OpenCode refuses to send an answer with an `undefined` value. Fixed, with a test over all answers.
- The picker shows about four entries at a time, so what a project can do with its setup was out of sight. **Save current setup as…**, **Save customizations to …** and
  **Manage presets…** are now buttons of the panel's preset row, and in its right-click menu.
- The row said `Default default`: its detail is now `default preset`, or `preset`.

**Departures from the plan**

- The GUI is two new files: the flows (`presets.js`) and the drawing (`presetDialog.js`).
- Names already taken in the project are shown apart, in the last look and in a team preset.
- A plugin that can't be read is an error for every preset answer: else a copy would lose its items without a word.
- A preset that comes into use after its deletion was shown is `stale`, and the window then asks for a replacement.

**Review**: agy (Gemini Neon High), approved in round 2 of 2, nothing open. Round 1 found two majors, fixed: an agent that may edit some files was said not to edit files,
and a followed plugin that was renamed couldn't be followed in a save. **Copy and use** now also names what OpenCode leaves out, and five behaviours that no
test noticed have one. Its question, whether a switch is refused when the preset changed behind this project's own choices, is answered by the request: neither what
loads nor what was shown differs, so it passes.

**Not tested live**: adding a local clone (its folder picker is a dialog of the system) and what the dialog says of one, and a name taken in a project. Node tests cover them.
