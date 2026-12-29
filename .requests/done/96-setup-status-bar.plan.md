# 96. Status bar entry and picker: plan

Spec: 96-setup-status-bar.md. Read its **Measured** and **Decided** sections first: they win over this plan.
Baseline (macOS, Node 24): 1,691 tests, 1,679 pass, 12 skipped. Lint clean.

## Shape

`setupState()` in `extension.js` gathers what `SetupTree.getChildren` gathers today (the argument of `buildSetupTree`).
My setup, the entry and the picker all start from it, so they can't disagree. The decisions go in a new
`lib/statusBar.js`, which never requires `vscode`.

### lib/statusBar.js

- `entryState({ api, configured, setupProblem, syncing, attention, offline })`: the first that applies of `noApi`,
  `unconfigured`, `syncing`, `warning` (`attention > 0` or `setupProblem`), `offline`, `ok`.
- `entry({ state, preset, onlyPreset, additions, cost })` gives `{ text, label }`.

  | State | Text |
  | --- | --- |
  | `noApi` | `$(error) Team plugins` |
  | `unconfigured` | `$(plug) Team plugins: not configured` |
  | others | `<icon> <name> · $(clock) 2 · ~1.8k`, each part only when it has something to say |

  Icons: `$(sync~spin)`, `$(warning)`, `$(debug-disconnect)`, `$(plug)`. Name: "Team plugins" when `!preset.id` or `onlyPreset`,
  else the preset's name, over 24 characters (code points) cut to 23 and "…". `cost` is null while the active items are unknown.
  Label, for example: `Team plugins: warning, preset Backend, 2 temporary additions, ~1.8k tokens per chat`. Full name there.
  State words: `updating`, `needs attention`, `offline`, `not configured`, `plugins cannot be loaded`; nothing for `ok`.
- `headLines({ preset, followsDefault, additions, cost })`: the first tooltip lines. `Preset: <full name> (following default)`, then
  `Temporary in this window:` with one line `<label> · <source>` each, then `contextCost.statusLines(cost)`.
- `picker({ roots, preset, active, cost, setupProblem })` gives `{ title, rows }`. `roots` is what `buildSetupTree` returned: the
  removal rows take label, description and `temporaryId` from the children of `temporary` that have a `temporaryId`, **Switch
  preset…** needs the `active-preset` root, the count is the number of children of `needs-attention`.
  Title: `Backend · 31 active items · ~1.8k tokens per chat`, without what is unknown (no preset, `loading…`, no cost).
  Rows, each `{ label, description, action, temporaryId }`:
  `$(add) Add temporarily…`, `$(close) Remove <label>`…, `$(clear-all) Clear all temporary additions`, a separator (the
  caller's `kind`: pass `QuickPickItemKind.Separator` in), `$(list-selection) Switch preset…`, `$(plug) Open Team Plugins`. The last
  one becomes `$(warning) Open Team Plugins` with `3 need attention` / `1 needs attention` or `your setup can't be read`.

Share the text of the cost (`~1.8k tokens per chat`) with `buildSetupTree` instead of writing it twice.

### extension.js

- `updateStatus` keeps today's tooltip lines after `headLines`, without the cost lines and the count it had. The line
  `Active: a, b` becomes `Registered plugins (2): a, b`, still `none` when empty.
- `refreshViews` calls `updateStatus` at its end. Remove the calls to `updateStatus` that stood beside a `refreshViews`; keep the ones
  that stand alone. `activate` also refreshes when `openSetup` fails, and no longer writes `statusItem.text` for a missing API:
  it sets `apiMissing` and calls `updateStatus`.
- The API state is `apiMissing`, not `!api`: before the check nothing is said.
- `nothingConfigured()`: `!setupProblem && !additions.length && descs.every(isEmptyDrafts)` as in `setNothingToShow`, and no
  repository in `rawRepos()` other than drafts (`descs` is empty until the first apply ends). `setNothingToShow` keeps its own timing:
  read its comment. Don't call `listConfigured` here, it reads the catalogs from disk at each redraw.
- Syncing: any state of `repoStates`, not of `descs`, for the same reason.
- `onlyPreset`: whether `setup.json` has one personal preset. Set where `currentSetup` is set from the file (`openSetup`, `editSetup`),
  reset with `NO_SETUP`. Don't put it in `currentSetup`: `undo` compares that as JSON.
- Command `teamPlugins.currentSetup`, titled `Current setup…`, in the palette. `statusItem.command` is an object with
  `arguments: [{ fromStatusBar: true }]`. Steps: nothing configured: `openView()`. Else the picker. Nothing picked: return, touch no
  focus. **Open Team Plugins**: `openView()`. Else, only from the status bar, `await ui.focusEditor()` **before** the action, then the
  existing functions: `addTemporarily()`, `removeTemporary({ temporaryId })`, `removeAdditions([])`, `pickPreset(await presetSession())`.
- `ui.focusEditor` (`workbench.action.focusActiveEditorGroup`) goes in `realUi` and in `makeTestUi`, so that a scenario sees when it is called. `makeTestUi` also records the `title` of a quick pick. `hook.status()` also gives `label` and `command`.

## Traps

- `[].every(...)` is true: that is today's wrong "not configured" at the start.
- `undefined` from `showQuickPick` is Escape or a click elsewhere, impossible to tell apart. Never focus then.
- `removeAdditions` resolves after the apply, which can wait minutes for a sync. Nothing that takes the focus may come after it.
- `extension.js` has two identical `dispose()` in `PluginTree`. Leave them: outside this request.
- `test/live/context.live.js`, `my-setup.live.js` and `setup-file.live.js` read the tooltip and `/warning/` in the text: they must pass unchanged.
- AGENTS.md must stay under 24,000 bytes and has 19 left. Its new entry for `statusBar` needs an equal cut elsewhere in the Layout.

## Tests

`test/statusBar.test.js`, each with the case in which it must fail:

1. `entryState`: every state, and the order when several apply (syncing with a warning, no API with nothing configured).
2. `entry`: one preset, two presets, no preset id, 24 and 25 characters, an emoji at the cut, no cost, zero cost, additions, each state's label.
3. `headLines`: the full long name, two additions of one name with different sources, no cost.
4. `picker` on the result of the real `buildSetupTree`: two additions of one name keep their own `temporaryId` and source; the
   savings equal My setup's; no removal rows without additions; no Switch preset without its root; the count; the unreadable setup.
5. `test/package.test.js`: the command exists and is in the palette.

`test/live/status-bar.live.js` (model: `temporary.live.js`, through `hook.status()` and the recorded picker), comparing with My setup's rows after each step:

1. Two presets that overlap, remove one, switch the preset, clear all, all through `teamPlugins.currentSetup`.
2. A single preset says "Team plugins"; a second one with a name over 24 characters shows its short name, and the tooltip the full one.
3. Two additions with the same name (a team and a personal preset): the picker removes the right one.
4. A repository that never answers (the silent server of `temporary.live.js`): the entry keeps the clock and changes at once when an addition
   goes, and `focusEditor` is recorded before the apply ends. Then a server that refuses: the offline icon, additions still shown.
5. From the status bar: `focusEditor` once for a removal, none for **Open Team Plugins**, a dismissal or the command.
6. A changed server that is paused: the warning icon, and the count in the picker equals Needs attention's.
7. `hook.startupSync()` with a repository that doesn't answer: never "not configured". No repository at all: "not configured", and the
   command opens the view without a picker. The same with one draft: the picker.

## Docs

README.md (context cost, Troubleshooting: the status bar entry, the blank view with its new click path **Open Team Plugins**, the
picker near temporary additions), `resources/walkthrough-plugins.md` (its status bar line), docs/development.md (the hook's `status`, My setup
and Catalog, the blank view line), docs/code-shape.md (what was measured on the entry's width, the focus and the label), AGENTS.md.

## Review of the spec

agy (Gemini Neon High), 2 rounds, approved: seven findings, all fixed in the spec. The user decided that paused code shows the warning icon.

## Not to be done

No version bump, no change to `opencode/`, no new setting, no background colour, nothing of request 97.

## Result (2026-12-29)

- Departures from this plan: `setup.json`'s watcher also applies when only the number of presets changed (another window's second preset
  left "Team plugins" in the entry). `nothingConfigured` reads the drafts folder itself before the first apply. `updateStatus` is called by
  `refreshViews` only. The tooltip has no "Team plugins" heading when a preset is known.
- Code review: agy (Gemini Neon High), approved in round 1 with three minors, all fixed: `!api` in the tooltip while the API is not
  looked for yet, and two cases without a unit test. No reviewer has seen these fixes. The first has no test: `extension.js` has no
  unit tests, and a scenario starts too late to see it.
- Tests: 1,701, on macOS 1,689 pass and 12 skipped, on Linux 1,673 pass and 28 skipped. All 37 live scenarios in isolated Cursor 3.36.19 on
  macOS. Syntax, lint, Python checks and VSIX verification.
- Broken on purpose in a copy, each noticed by a test: the order of the states, the cut of the name, the sources, the ids and
  the count in the picker, the focus after the action or on a dismissal, the first sync, the redraw with My setup.
- On screen (macOS, Cursor 3.36.19, a signed-in throwaway profile): the entry with a short preset name, and with a 64-character
  one, cut at 24 with "…" on one line with the cost after it; it changed by itself when `setup.json` changed; the Team
  Plugins view with the same preset and cost. Clicks sent by the agent did not reach the window, so the picker, its focus and the
  tooltip were not checked by it.
- The user tried the click, noticed that it no longer opens the view, and chose to keep the menu, with Open Team Plugins last.
- Not tested: where the focus really lands, the tooltip on screen, how the label is read, the blank view through the new click
  path, two real windows, and Windows.
