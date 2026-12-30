# 99. Plan and results

Read 99-opencode-project-selection.md first. It wins over this plan. Then read 02-shared-code.md, 04-simple-rules.md and the
OpenCode parts of `docs/code-shape.md`.

Baseline on `main` (190e054, macOS, Node 24): 1718 tests, 1706 pass, 12 skipped, 0 fail, 31 s.

## Who writes what

- **Implementer**: `lib/setup.js`, `extension.js` (only to call what moves to `lib/`), `opencode/*.js`, `opencode/gui/*.js`, `opencode/README.md`,
  `docs/development.md`, `docs/code-shape.md`, `test/`.
- **Main model, meanwhile**: `scripts/opencode-live-test.js`, `AGENTS.md`, the request and this plan. The implementer doesn't touch them.

## 1. Shared steps, moved from `extension.js` to `lib/setup.js`

Cursor keeps its behaviour. Move, with Cursor calling them from there:

- `normalizedSetup(catalog, { preset, project })`: what `normalizedSetup` in `extension.js` does.
- `setProjectChoices(data, key, catalog, choices)`.
- `tickProject(data, key, catalog, ticks, accept)`: the order that `applyTicks` has. First every `selection.customize` (it throws on an ambiguous
  owner), then `await accept(the ids ticked on)`, then `setProjectChoices`. So a tick that can't be made accepts nothing.
- `resetProject(data, key, catalog, id)`: `changeCustomization`. Without an id, all.
- `allSetups` gives each entry its project's `key` (`''` for the default).

Look for a cycle of `require` first (`configured` → `treeModel` → …).

## 2. The choices: `setup.json`

- `paths.setupFile`: `<data folder>/setup.json`, in the format of `lib/setup.js`. `initialSetup` with empty lists when it isn't there. Reading never
  creates it, the first change does.
- `projectKey(directory)` in `opencode/paths.js`: sha256 of the folder. `index.js` gives it `ctx.location.project?.directory || ctx.location.directory`.
  `projectDir` stays `ctx.location.directory` for all that it does today (collisions, variables). Real samples:

  ```text
  {"directory":"/r/link-to-repo","project":{"id":"2cb2…","directory":"/r/GitRepo","canonical":"/r/GitRepo"}}
  {"directory":"/r/tree","project":{"id":"2cb2…","directory":"/r/Tree","canonical":"/r/GitRepo"}}        (worktree, other case)
  {"directory":"/r/Plain Folder/sub","project":{"id":"5e86…","directory":"/r/Plain Folder/sub","canonical":"/r/Plain Folder/sub"}}
  ```

- `enabled` and `excluded` leave `opencode/config.js`: no default, no check, no normalisation. As any unknown key, they are kept as written by a save.
- One read of both files (`{ ok, file, error, config, parsedRepositories, setup, raw }`, `raw` being both texts), used wherever the manager and
  `followInvalidConfig` read the configuration today. A `setup.json` that is damaged or can't be read gives the same answer as an invalid
  team-plugins.json: `configError` with **its** path, nothing synced, published or saved. The message says that correcting it is enough, and that
  deleting it makes every project start again from an empty default. It quotes nothing of the file.
- A project whose preset is missing (only a change by hand can do that) runs nothing, and its `getState` says so as a `configError` of `setup.json`.
- An error of `updateSetup` for a lock that is held has the code `busy`.

## 3. The publication

`resolved.json`, `RESOLVED_VERSION = 2`:

```js
{
  version: 2, generation, updatedAt,
  items: [ … ],                    // what at least one setup uses, in today's order, each once
  local: [ { repoKey, repoName, formerNames?, dir } ],
  default: { items: [0, 3], local: { preset: { enabled, excluded }, project: { enabled, excluded } } },
  projects: { '<key>': { … the same } },   // each key of setup.json
  snapshots: { '<repository key>/<plugin folder>': id },
  retired: { '<repository key>/<plugin folder>/<id>': when }, errors,
}
```

- `items` of a setup: positions in the list. An id isn't enough: two repositories can have one name over time.
- `local` of a setup: its ids that belong to one of the clones listed, brought up to date with the catalog. Only those, so that a choice elsewhere
  doesn't show as a change. A session reads a clone only when its own setup has an enabled id for it, and computes with `configured.selectionOf`
  (`user`: the preset, `project`), as everywhere. A clone is listed when some setup has an enabled id for it.
- A clone that can't be read keeps the name it had in the previous publication, as today. Ids written with its folder's name or a former name
  are published with that name. The function `still` in `localEntries` goes: each session works out its own ticks.
- `loadActiveFromResolved({ projectKey })` takes `projects[projectKey]`, else `default`, **before** it reads any file: an item of another project that
  can't be read must not fail this one. Then collisions, as today. A list whose setups are missing or malformed is damaged.
- The generation moves when any of these changes, also when only a setup does.
- A file of version 1 is a damaged one, as any unknown version. No code for it.

**Pauses and snapshots are decided on the union** (`configured.selectionOfAll` with `setup.allSetups`), in `rebuildAndPublish`, `getDiff`, `acceptPaused`,
`pausesNow` and `noticesOf`. The union is never what one project gets.

**A repository that can't be read** keeps its previous items, for each setup those it still wants. Don't write a second rule of precedence: make a
small catalog of the previous items (`{ ...merged, plugins }`, their ids brought up to date) and give it to `configured.selectionOf` with each setup.
`stillTicked` goes. An item stays in the list when some setup wants it, and its plugin's snapshot with it.

**One snapshot per plugin**: `snapshots/<repository key>/<plugin folder>/<id>/`, the plugin's files directly in it. All those of a repository are made under
one checkout lock. If one fails, the whole repository keeps what it had. `retiredSnapshots` keeps the latest of each **plugin** that has a current one.
`allAsRetired`, `listSnapshots` and `removeOtherSnapshots` go one level deeper and still enter no link. `acceptedVersion`'s `current` is the plugin's
own current folder.

Before publishing, both files are compared with what was read at the start, as the configuration is today.

## 4. Changes

- `toggleItem({ project, id, checked })`, `resetChoices({ project, id })` (no id: all) and `choosePreset({ project, presetId })` (`null`: follow the
  default; an unknown one is `not_found`). All through `setup.updateSetup`, then a publication. No control calls the last two yet.
- The instance compares `project` with its own key: missing → `validation`, another → `stale`, and nothing is written. The manager gets the key
  as an argument and never guesses it.
- `toggleItem` accepts with `rawEff` = the union computed from the data **read under the lock**. What another project already has on, paused or not,
  isn't turned on here, so it isn't accepted.

## 5. `getState`

- `{ settings: true }` (Settings and `app.js`): the default's setup. Its answer has `project: null`. Paused rows: those of the union, as this
  is where everything can be reviewed. `published`: the union. It says **nothing** of what is loaded, as it stands beside no chat: `loaded` is `selected && published`,
  with no connection, refusal, collision with the project's own files, or `Not loaded in this project`.
- Otherwise the project of the instance: `project: { key, directory, preset: { id, name }, followsDefault, choices: { enabled, excluded } }`, with the choices as they
  are written, redundant and unavailable ones too. Paused rows, `published` and `loaded` are those of this project.
- `whole` of a plugin: the project's choice on the plugin when it has one, else the preset's.
- Give the RPC answer plain values: OpenCode can't encode `ctx.location` (`Server failed to encode its response`).

## 6. `opencode/index.js`

- After a publication every instance runs `check()`, which reloads only the kinds that differ for its project. Today `reload(true)` reloads everything
  everywhere. `check` also notes the generation as loaded, or the `reload` that every window sends after `stateChanged` would reload everything again.
  `reload` without `force` does the same as `check` when the generation is another one, or something failed.
- `state.folders` (what a team agent may open): the snapshots folder, and only the clones **this project** uses.
- `runningServers` gives each server with the `project` key it runs in. `allRunningServers` keeps one entry per project and id.
- **Trap**: each instance has its own copy of `index.js`. What is for the process stays on `globalThis`.

## 7. Does an update restart a server (`serversToRestart`)

For each running server, with the setup of **its** project (`configured.selectionWith`): it restarts when its entry changes or goes in that project (as
today), or when it uses the plugin root and **its own plugin's** folder has a changed file, or moves. Another plugin that changes, comes or goes
doesn't count any more. Its plugin is that of the merged catalog which has its id. When none does, it counts as restarting.

## 8. The window

- `treeRows`: no `box` on any row when `state.project` is null. Nothing else in the tree differs between the two places.
- The panel shows `state.project.directory` above the tree, wrapped.
- A checkbox sends the location and `project.key` of the state it was **drawn** from (`{ directory }`), not of whatever is in front when it is pressed.
  After a `stale` answer the views are read again.
- Accept, in the viewer and in the help of its button: `Accepting it counts for every project that uses it.`
- Settings' description: `Team plugin repositories. Choose what a project uses in the Team Plugins panel beside its chat.`
- The confirmation of **Remove** no longer names `team-plugins.json` for the ticks: `What you ticked is kept.`

## 9. Tests

Break each of these in a copy and see the named kind of test fail.

| Behaviour | Test, in Node |
| --- | --- |
| Two projects, different subsets of one plugin | Each loads its own from one file. A third key gets the default |
| An item moves from A to B, the union unchanged | The generation moves, both reload that kind, a third project reloads nothing |
| Precedence | Item over plugin over preset, a redundant choice kept, reset of one and of all, last child ticked doesn't tick the plugin, a renamed item |
| Union isn't a selection | What only B has is absent from A's load, folders and servers |
| Ticking another plugin of the repository | The path of the first plugin's snapshot is the same, and its server isn't given again |
| A repository that can't be read | An item excluded in A goes from A and stays in B. One ticked in A that B had comes to A |
| A changed server pending in B, its plugin ticked in A | The record is unchanged, neither gets it, and Accept gives it to both |
| An automatic update against a server that runs in a project that isn't the default's | Waits. An update of another plugin doesn't |
| Wrong target | No `project` and another key: refused, `setup.json` byte for byte the same. Settings calls leave `projects` empty |
| Damaged `setup.json`, one that is a folder, one that is repaired | Nothing published, the previous items stay, then a sync by itself |
| `setup.json` changed while snapshots are built | The older build isn't published |
| A preset edited while B is closed, then B loads | Gets the new one, reading `resolved.json` only (no git, no lock, no write) |
| Link and real folder with one `project.directory` | One stored project, both instances updated |
| An unreadable file of an item that only B uses | A loads everything and reports nothing |
| Snapshot retention | Latest of each plugin and 7 days, and those of a removed repository go |
| `enabled` in team-plugins.json, right or malformed | Never read, kept by a save |

Existing tests that ticked through `team-plugins.json` or `toggleItem({ id })`: give `test/opencode-helpers.js` one helper that writes the default preset, and
one that ticks in a project, and use these. An assertion changes only when the behaviour above does: list each one in the report.
Follow the rules on fast tests in `AGENTS.md`: no new `git init` or clone per test.

## 10. Documentation

- `opencode/README.md`: first use (tick in the panel, per project), the comparison table, configuration (`enabled` and `excluded` go, where the choices are kept, a
  damaged file), what Accept covers, a subfolder outside Git is its own project and each worktree too, and the troubleshooting rows that change. The default can't be
  changed from the screen yet: say so in one sentence, as request 100 replaces it.
- `docs/development.md` and `docs/code-shape.md`: the publication, one snapshot per plugin and why, the union, the target check, why Settings says nothing of loading.
  Correct what is no longer true, in place.

## Not to be done

No import or check of 0.1.x. No preset editor or picker, list of choices or reset button. No list of projects. No removal of the choices of folders that are gone. No
change of what Cursor does. No new dependency.

# Results (2026-12-30)

**Suite**: 1746 tests. macOS: 1734 pass, 12 skipped, 0 fail. Linux: 1718 pass, 28 skipped, 0 fail. Windows wasn't run: CI is its first check.

**In the real OpenCode Desktop 2.7.0** (`scripts/opencode-live-test.js`, 41 steps, 136 s, all passed on the final code), with new steps for: no checkbox in Settings, the
panel that names its project, two projects with other items of one plugin, a change meant for the other project, a damaged `setup.json` and
its repair without a click, one reload in the project that is ticked and none elsewhere, a tick that leaves the MCP servers of the other project running,
a plugin that leaves the marketplace without stopping another one's server, a project opened through a link, and command-line sessions in a second project and in a
folder never opened.

**In Cursor** (isolated instances, `scripts/live-test.js`): the 11 scenarios that go through the steps moved to `lib/setup.js` pass.

**Departures from the plan**

- A session reads a project's own missing preset as an error, and `followInvalidConfig` asks with the project's key: else it would sync in a loop.
- Settings says nothing of name collisions, also between two team items: a name is taken in a project.
- The path in the panel may wrap after each folder (a zero-width space): OpenCode wraps at a space or a hyphen only.
- The live test's step on a plugin that leaves the marketplace now expects no question, as each plugin has its own snapshot.

**Left as it is**: a project whose preset is missing, which only a change by hand can cause, says what is wrong, and then the usual sentence that active plugins stay
loaded, although it runs nothing. Request 100, which deletes presets, has to keep that state from existing.

**Review**: agy (Gemini Neon High), approved in round 2 of 2, no question and nothing open. Round 1 found one major: a local clone of the
default that a project leaves out was still looked at there, and its folder opened to that project's team agents. Fixed, and tests added for that and for five
behaviours that no test noticed.

**Not tested live**: two worktrees and a folder typed in another case. The probe measured their identity, and Node tests cover two spellings of one project.
