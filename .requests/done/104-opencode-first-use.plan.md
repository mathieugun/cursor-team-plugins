# 104. Plan and results

Read 104-opencode-first-use.md first: its "Tested before the plan" and "Decided before the plan" win over this plan. Then 02-shared-code.md, 04-simple-rules.md and, in `docs/code-shape.md`, the entry "OpenCode project scope".

Baseline (9cbb024, macOS, Node 24): 1,894 tests, 1,882 pass, 12 skipped, 0 fail, 38 s. The five live scenarios pass, `main` in 139 s and the others in under 30 s.

## Who writes what

- **Implementer**: `opencode/` except its README, `test/`, `docs/development.md` (modules and behaviour), `docs/code-shape.md`.
- **Main model, meanwhile**: `scripts/`, `opencode/README.md`, `docs/media/`, `AGENTS.md`, the request and this plan. The implementer doesn't touch them.

`lib/` and `extension.js` stay as they are: `isEmptySetup` of `lib/setupTree.js` is used, not changed. Cursor's behaviour and texts don't change.

## 1. The state

`getState` answers `start`, always a text (never `undefined`: OpenCode refuses to send it):

| Value | In a project | In the settings |
| --- | --- | --- |
| `repository` | no repository or local clone in the list | the same |
| `choose` | `isEmptySetup` | there is a repository; no project has a preset, a tick, an untick or a temporary addition; and the default preset is empty |
| `''` | else, also before the first load (`delivered` false) with a repository | else |

- `setupView` works out the project's value, from what it has: `active` is `{ size }` of the loaded entries, or null when not delivered; `paused` may be left out, as `problems` has a row for each. `manager.js` puts it at the top of the answer.
- With an invalid configuration there is no `start`, as there is no `repositories` either: the page keeps its sentence about the file.

## 2. The panel (`opencode/gui/setupRows.js`)

Exact texts, which the live test and the README use.

`choose`: **My setup** has these rows, and none of the preset, **Active items**, **Needs attention**, customizations. Catalog is as always.

| Key | Text | Press |
| --- | --- | --- |
| `start` (`wrapped`) | `Nothing is chosen for this project yet.` | |
| `start-preset` | `Choose a preset…`, icon `sliders` | `preset-pick`, with `state` |
| `start-browse` | `Browse catalog`, icon `folder` | `reveal`, `to: { repo }`: the first repository that has a plugin, else the first |
| `add-temporary` | the row there is | as today |

`repository`: **My setup** has, and there is no Catalog:

| Key | Text | Press |
| --- | --- | --- |
| `start` (`wrapped`) | `No repository is configured yet. Your team's plugins come from a Git repository, or from a clone of it on this computer.` | |
| `start-settings` | `Add a repository in Settings…`, icon `settings-gear` | `settings` |

Then, only when there is something: the preset if the project doesn't follow the default, **Needs attention**, customizations, **Temporary** with its entries, **Active items** when its total isn't 0 or an Undo is offered. Without entries there is no **Add temporarily…**, as there is nothing to add.

- **Trap**: `reveal` in `init.js` unfolds the repository and gives its row the focus. It is enough: no new action.
- **Trap**: the wrapped row's left padding is made for depth 2 (`drawRow`). Look at it at depth 1.
- `panelRows` gets `start` from the state. An older answer without it (tests) draws the usual rows.

## 3. Settings (`opencode/gui/init.js`)

- `repository`: the first row of the list, above **My presets**, is a drawn one, key `start`: the text `Add the Git repository that holds your team's plugins, or the folder of a clone that you have. Then choose what each project uses, in the Team Plugins panel beside its chat.`, and below it
  the buttons `start-add-repository` (`Add repository`) and `start-add-local-clone` (`Add local clone`). They do what the buttons of the header do, which stay. It replaces `No repositories configured yet.`
- `choose`: the first row is the text `No project uses anything yet. Open a chat in a project and choose Open as panel: there you choose what it uses.` No button: **Open as panel** is in the header.
- **Trap**: a drawn row is built inside `draw`, at each drawing: OpenCode refuses a node made before (`drawList`).
- `openPanel` without a `sessionId`: `Open a chat in your project and send a first message. The Team Plugins panel shows beside it.` The same for no tab at all. It never picks another tab.

## 4. Adding a repository

`addRepository` answers `results: [{ key, url, kind, message }]`, for one that isn't there:

```json
{"key":"nothing-e410b106","generation":1,"results":[{"key":"nothing-e410b106","url":"/…/nothing.git","kind":"error","message":"repository /…/nothing.git not found, or you have no access to it. Check its URL in team-plugins.json."}],"waiting":[]}
```

- After either add, the window reads the settings' state again, and the row of the new repository says whether it can be used: not with a `problem`, nor `offline`. Then `The repository was added, but it can't be used yet: <the row's reason>` (`The local clone…`), and no team presets are offered. Nor after a failed sync that the row hides, as a local clone of the same name does. Else `Repository added`. A state that can't be read counts as a failure, with its reason. (Changed after the review: the sync's result says nothing of a catalog that can't be read or of a name that is taken, and a conflict has no message.)

## 5. Presets

- A copy or a new preset saved from the settings (`!flow.project`): `Saved <name> in My presets. Choose it in the Team Plugins panel of a project.` From a project: as today.
- `opencode/presets.js`, `default`: `Every project that didn't choose a preset switches from Default to Front, also one that you open later or on the command line.` The line on those that keep theirs stays.

## 6. Tests

The files that have the subject: `opencode-setup-view`, `opencode-setup-gui`, `opencode-gui`, `opencode-presets-gui`, `opencode-presets`, `opencode-current-setup-gui` when it changes. The cached fixtures of `test/opencode-helpers.js`. Break each of these in a copy of the repository and see a test fail:

| Behaviour | Case |
| --- | --- |
| `start` in a project | Nothing chosen: `choose`. Before everything was delivered: `''`. After a tick, with an exclusion, an addition, an Undo, a problem, an explicit empty preset, a default that isn't empty: `''`. After the untick through Catalog: `''`, as the project keeps the exclusion (a rule shared with Cursor); after **Reset project customizations…**: `choose` again. No repository: `repository`, also with a customization or an addition left |
| `start` in the settings | No repository; nothing chosen; a project with a choice, an untick, a temporary addition or an empty preset that was chosen; after a reset; a default that isn't empty |
| The panel, `choose` | The rows and their order; no preset or **Active items**; the picker opens for the project of the drawing; Browse unfolds and focuses the first repository that has a plugin |
| The panel, `repository` | The row opens the settings; no Catalog; an explicit preset, a customization, an addition, a still loaded item and the failure of the whole list each keep their rows |
| Settings | Both texts, the buttons do what the header's do, the drawn row survives two drawings, nothing of it with an invalid configuration |
| A failed add | The message has the reason and no credentials; no offer; a success and a local clone as before; a local clone with a problem |
| Texts | `Open as panel` in no tab, an unsent chat in the home folder, an unsent chat in a project, with a sent chat in another tab: nothing opens. The two saved messages. **Make default** |
| Answers | The tests over all answers (`undefined`, secrets) cover `start` |

## 7. The live scenario and the README (main model)

`scripts/opencode-live-first.js`, scenario `first`, with the demo repository plus the OpenCode versions of its agent and of a server whose program isn't there. It makes the README's pictures and compares its figures. Its steps:

1. `opencode run` before Desktop: nothing of the team in the request, no folder. Then Desktop, approval, Settings, **Open as panel** in the unsent chat.
2. An address with a mistake, removed; the demo repository; **Skip**; the panel; **Browse catalog**; one tick; Desktop and server restarted; preview, **Reveal in Catalog**, untick, **Undo**, untick from Catalog (kept as an exclusion), reset, empty again after another chat.
3. Copy `backend` in Settings, choose it in `acme-web` and `acme-api`, leave one tool out of `acme-web`.
4. **Add temporarily…** from the control in `acme-api`: `debugging`, the cost before and after, keep `trace-requests`, clear.
5. An update changes the agent: held. The unsupported rule, the server that isn't connected.
6. For each project: what the host lists (names, paths in the snapshot, the texts there against the repository's commit) and what a model is sent from the command line, against the panel's list and the control's number.
7. **Make default**, then a third folder that nobody opened, from the command line on a server of its own. The team repository and the project folders are clean.

Where the request's list is tested already:

| Request | Tests |
| --- | --- |
| 1. Start small | new: `first` 1 and 2 |
| 2. Reuse | live `presets`; `first` 3 and 7; `opencode-projects`, `opencode-presets` |
| 3. Debug | live `temporary` (two chats, shared and independent servers, collision, Desktop exit, server restart); `first` 4; `opencode-additions`, `opencode-temporary` |
| 4. Protect | `first` 1; live `main` (paused server, scripts, agents, **Update now**, local clone, secrets); `opencode-projects` (closed project), `opencode-manager` (writers), `opencode-manager-sync` (interrupted publication) |
| 5. The UI | live `setup` (keyboard, narrow, switch of chat), `current`; `opencode-current-setup-gui` (slow or failing answers, equal names, no control in the host); `opencode-presets-gui` (a flow keeps its project) |
| 6. Both hosts | the suites on macOS and Linux, lint, tarball, `main --npm`, Cursor live scenarios `first-use` and `startup` |

## Not to be done

No version change, no release. No change to what an action turns on, saves or accepts. No new setting or stored state: `start` is worked out at each question. No tour, no sample catalog in OpenCode. No change to the control or its menu. No new dependency. A bug found elsewhere is reported, not fixed.

## Results (2026-12-30, OpenCode 2.7.0)

Reviewer codex (GPT-6.3 Astra, high), 2 rounds, ended with `FINAL_FIXES`: no blocker, question or dispute is open. The fixes of its second round (`e102d64`) were then read by a second reviewer, agy (Gemini Neon High), 1 round on the whole branch: approved on `67ac1ba`, with two minor findings, both fixed (a missing test case, and the settings picture taken before round 1's change).

| Check | Result |
| --- | --- |
| macOS, Node 24.24.0 | 1,908 tests, 1,896 passed, 12 skipped |
| Local OrbStack Arch Linux | 1,908 tests, 1,880 passed, 28 skipped |
| OpenCode Desktop live | `main`, `presets`, `setup`, `temporary`, `current` and the new `first` (14 steps) passed on the last code; `main --npm` before the review's fixes |
| Cursor live | `first-use` and `startup` passed |
| Cursor extension syntax, Biome, Python utility suites, tarball | Passed |

- The README's journey runs as written: two projects, one tool left out, an addition of which one item is kept, a paused agent, the command line. Its six figures and three pictures come from `first`.
- An item that is ticked and unticked through Catalog leaves an exclusion, as in Cursor, so the usual rows stay until a reset. This plan had it wrong.

Changed after the review:
- Round 1: what an added repository's row says decides the message, for a repository and a local clone alike. Before, one that git cloned but that can't be read, has a taken name or a conflict was announced as added. `first` now compares the agent's instructions, hidden project files and the README's sentences. Settings says where to choose whenever nothing is on now, and the request says which repository **Browse catalog** goes to (both decided by the user).
- Round 2: a failed sync is said also when a local clone of the same name hides the row, a mistake of round 1's fix. A refresh that failed is said with its own reason.
- Nothing is said about a repository that another window is still downloading (decided by the user).

By hand by the user in the real app with 1.0.0 (2026-12-31): a clone added through the folder picker of **Add local clone**, and with two windows open a timed update showed its message once, in the window used last.

Not tested: Windows (the CI run after the push), a sign-in that git can't do yet and a screen reader.
