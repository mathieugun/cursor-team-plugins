# 103. Plan and results

Read 103-opencode-current-setup.md first: its "Tested before the plan" and "Decided before the plan" win over this plan. Then 02-shared-code.md, 04-simple-rules.md, the OpenCode entries
of `docs/code-shape.md` (from "OpenCode project scope") and 102-opencode-temporary-additions.plan.md. Cursor's version: `lib/statusBar.js`, `lib/setupTree.js`, `extension.js` (`updateStatus`, `currentSetupCommand`).

Baseline (b1e57e7, macOS, Node 24): 1,852 tests, 1,840 pass, 12 skipped, 0 fail, 37 s.

## Who writes what

- **Implementer**: `lib/statusBar.js`, `lib/context.js`, `lib/temporary.js` (only if needed), `opencode/` (code, GUI, README), `docs/development.md`, `docs/code-shape.md`, `test/`. `extension.js` only when a shared function changes its form.
- **Main model, meanwhile**: `scripts/`, `AGENTS.md`, the request and this plan. The implementer doesn't touch them.

Cursor's texts and behaviour stay as they are: `test/statusBar.test.js`, `test/context.test.js`, `test/setupTree.test.js` and `test/temporary.test.js` pass unchanged.

## 1. What an item costs: new `opencode/cost.js` (pure)

`contextOf(item)` gives the `context` that `lib/context.js` counts, `{ apply, chars }`, or null. `item` has the form that a session gives to OpenCode (`convert.withContent`):

| Item | context |
| --- | --- |
| rule | `always`, the length of its trimmed body |
| skill | `description`: 85 + twice the length of `openCodeName` + the length of the description, also when that is empty |
| skill with `autoinvoke: false` | `hidden`, 0 |
| agent, unless its mode is `primary` or it is hidden | `description`: 5 + `openCodeName` + description. Without a mode it counts, as OpenCode's default is `all` |
| other agents, commands, servers | null |

A real skill entry (2.7.0), which the 85 comes from, and a real agent line:

```text
  <skill>\n    <id>security-check</id>\n    <name>security-check</name>\n    <description>Check a change for secrets, injections and unsafe defaults.</description>\n  </skill>\n
- reviewer: Reviews a diff for the live test.\n
```

- `convert.classifyChild` adds `context` to a supported item, from the text that it reads anyway, through the same `contextOf`. **Trap**: `lib/context.js` `itemContext` is Cursor's (1,536 characters, the body of an `alwaysApply` skill): a catalog
  child's own `context` is never counted in OpenCode, only read by `ruleUnsupportedReason`. A test compares both ways, `classifyChild` and `withContent`, for every kind of item, a folded description and one of 3,500 characters.
- `loadedOf` (`opencode/index.js`) adds `context`: the loaded version's, so that a previous version counts as it is. For the rules too.
- Sums, rounding and texts are `costOf`, `costDifference`, `costLines` and `formatTokens` of `lib/context.js`. No second formula. `perChat` gets the unit as an optional argument.
- `opencode/cost.js` also has the texts: `line(cost)`: `~180 tokens in each request of a new chat`, or `No team instructions in each request of a new chat` for a known zero. `breakdown(cost, notCounted)`: `costLines` with the prefix
  `In each request of a new chat`, then `Not counted: MCP servers and their tools, commands, and the text of skills and agents. An agent that may not use a skill or another agent gets less.`

## 2. Before and after: one function

`change({ loaded, contexts, before, after })` in `opencode/cost.js` gives `{ from, to }`, two costs.
- `loaded`: Map item id of now (or the key of one that is gone) -> its loaded context. `from` is their cost: the control's number.
- `before` and `after`: the ids that get their name in the project's selection before and after, from `collisions.resolveCollisions` over `namingOrder`, so that an item that takes a freed name comes on.
- `to`: the loaded ones without those of `before` that aren't in `after`, plus those of `after` that aren't in `before` and aren't loaded.
- Names and contexts are those of the items as a publication would have them: one whose file is held has its last accepted version, or isn't loaded when there is none. (Corrected after review round 1: the plan said that an item that waits is never loaded.)
- An item that was chosen before and isn't loaded stays out on both sides.

Used by the view of an action **in a project** (`comparison` with `here`, and `temporaryAddition`) and by what each addition saves (the layer without that entry). The project's `loadedItems` and `delivered` come through `projectContext` in
`opencode/rpc.js` and `presetContext`. Not delivered: no number at all.

- The view gets `cost`: `~180 → ~240 tokens in each request of a new chat`, or `Stays at ~180 tokens…` when both read the same. **Trap**: the token is a hash of the view, and what is loaded can change between the look and the save:
  `cost` is added after the token is worked out, or a sync would refuse a change that is what was shown.
- An action of the settings page (`edit`, `absorb`, `default`, `delete`) and `absorb` compare the presets themselves from the catalog: `~180 → ~240 tokens in each request of a new chat, before a project's own changes`. Actions that turn nothing on (`copy`, `save`) say the
  new preset's own estimate.

## 3. The state

`getState` of a project, in `setup`:
- `cost`: null until `delivered`, else `{ total, text, line, lines }`. `text` is `~180`, `''` for zero. No `undefined` in any answer: OpenCode refuses to send it, after the change was made.
- `entry`: `{ state, label, title }`, from `lib/statusBar.js`.
- `temporary.entries[].saves`: `Saves ~120 tokens`, `Saves nothing now`, `''` while unknown. In the settings of the panel and the menu.
- Each active item's `help` says what it costs, `In each request: its description (~45 tokens)`, `the whole rule (~11 tokens)`, `its line for the model (~20 tokens)`, `Not offered to the model`.

`project.home`: whether the project is the home folder (compare real paths; `home` is what `createManager` has).

`presets.mine[]` and `presets.team[]`: `cost`, the text of the preset's own estimate, from the usable items of the catalog.

`lib/statusBar.js`: `entry` is split, so that both hosts share which state applies (`entryState`), which parts there are and how a name is shortened: `parts({ preset, onlyPreset, additions, cost, nameMax })` gives `{ name, additions, cost }`, and the accessible label is
made in one place with the unit and the words of the host. Cursor passes 24, OpenCode 18. OpenCode: `api` is true, `configured` is "a repository or an addition", `attention` the rows of Needs attention, `syncing` and `offline` a repository of that kind.
OpenCode's label is `Backend · ◷ 2 · ~180`; `title`: `Team plugins: needs attention, preset Backend, 2 temporary additions, ~180 tokens in each request of a new chat`, with the full name.

## 4. The control and its menu: new `opencode/gui/currentSetup.js`

Self-contained, plain data first (`pillOf`, `menuOf`), then `drawMenu(ui, menu, act)`. `init.js` has the wiring. `view` is that of `viewOf(directory)`.

| Case | Control | Menu |
| --- | --- | --- |
| no state yet | `Team plugins` | `Loading…` |
| an error and no state | `Team plugins`, `warning` | `Team Plugins isn't available in this chat: <error>`, **Try again**, settings |
| an error after a state | as before, `warning` | the rows, above them `Couldn't be read again: <error>. This is what was last known.` and **Try again** |
| `configError` | `Team plugins`, `warning` | the panel's sentence about the file, settings |
| `project.home` and no `sessionId` | `Team plugins` | `This chat has no project yet. Choose one below the message, or open a chat of a project.`, settings |
| no repository | `Team plugins: not configured` | `No repository is configured yet.`, settings |
| else | `setup.entry` | the rows |

Icons: `cube`; `loading` while syncing, also by this window; `warning` with tone `warning`; `offline`.

Rows of the last case, in this order. Exact labels, which the live test uses:

| Row | Key | Text |
| --- | --- | --- |
| heading | | `acme-api · Backend · 12 active items` (`loading…` in place of the number), wrapped, the full name |
| cost | | `setup.cost.line`, or `Estimate: loading…`; `help`: the breakdown |
| scope, with additions only | | `Temporary for all chats in this project on this server. An open chat keeps the skills it started with.` |
| add | `current:add` | `Add temporarily…` |
| each addition | `current:remove:<id>` | `Remove <label>`, second line `<source> · <saves>`; `label` holds both |
| clear, with additions only | `current:clear` | `Clear all temporary additions` |
| switch | `current:switch` | `Switch preset…` |
| panel | `current:panel` | `Open Team Plugins panel`, at its end `1 needs attention`; without a `sessionId` `Send a first message to open it` on a second line, and it isn't a button |
| settings | `current:settings` | `Team Plugins settings` |

- `ctx.AddComposerPill({ id: 'current-setup', show, renderMenu })`. `show` is synchronous: it reads the view, and starts `load` only when it is stale and not loading, as `drawTree` does. Nothing else in it, no timer. Without `AddComposerPill` the rest works.
- `refreshViews` also refreshes the control and the open dialog, so they follow every event though the panel was never opened.
- The command `current-setup`, `Team Plugins: Current setup…`, no key: a dialog (`current-setup`, size `small`) with the same menu, for the active tab of `Tabs.List()`, its `directory` and `sessionId` kept. No active tab: `Open a chat first: Current setup is that of a chat's project.`, as `openPanel` does.
- Every action sends the project of the menu that was drawn (`directory`, `project.key`), whatever is in front later. A second press while one is under way does nothing.
- Remove and Clear all leave the menu open; it draws the new state in place. The other rows close it. In the dialog: `Dialog.Close()` first. In the popover: a dialog closes it; for the panel and the settings nothing in the API does, so our empty dialog is opened and closed at
  once (measured: closed, and the panel opens). Say so in a comment.
- **Focus**: OpenCode leaves it nowhere after a dialog of a plugin is closed. A flow that started here (`flow.composer`) gives it to `Composer.Focus()` at its end, also after Cancel, Escape and `SelectAsync` without a choice. Never at a refresh, nor for a flow that started in the panel or the settings.
- `Composer` through `ctx.GetService` with a guard, as `Tabs` has.

The rest of the GUI:
- **Active items**: `12 · ~180 tokens`, `help` with the breakdown. The entries of **Temporary**: `saves` after the source.
- `Temporary` picker: `+3 items · ~+120 tokens · source`, unknown: without it. `costDifference` once over what is loaded, so that 600 rows stay linear.
- The look view draws `cost` below `about`.
- Preset lists (Settings, the panel's picker): `12 items · ~180 tokens`. In Settings `help`: `Estimate for a new chat, from the repositories as they are now. A project's own files, names and loaded versions can change it.` Team presets keep their description too.

## 5. Tests

New: `test/opencode-cost.test.js`, `test/opencode-current-setup-gui.test.js`; additions to the files that have the subject. The cached fixtures of `test/opencode-helpers.js`. Break each of these in a copy of the repository and see a test fail:

| Behaviour | Case |
| --- | --- |
| What counts | The table of section 1; `classifyChild` and `withContent` agree; an `alwaysApply` skill counts its entry and not its body; 3,500 characters aren't cut |
| What is loaded counts | A previous version kept, a refused item, a shadowed one, a paused agent, an item that is gone from the catalog |
| Unknown and zero | Not delivered: `cost` null, `loading…`, no number anywhere. Delivered with nothing: the words, no number in the control |
| Before and after | Two suppliers of one item: removing one saves nothing. The winner of a name goes: the other one's cost comes on. A switch that costs less. An agent that waits isn't counted. `from` equals `setup.cost` |
| The token | What is loaded changes between the look and the save: accepted. The items change: `stale` |
| The state | Each state and the order; one preset; 18 and 19 characters, an emoji at the cut; `title` with the full name |
| The control | Each row of the table of section 4; no question in a second drawing, nor after a failed one; a change of directory shows nothing of the other project, also when its answer comes late |
| The menu | Two additions of one name, told apart, and the right `ids` sent with the project of the drawing; a double press sends one; stays open; no removal rows without additions |
| The command | From a chat, a draft, the home folder, no tab; the control missing in the host |
| Focus | `Composer.Focus()` once after the picker, the preset picker and the look, chosen or cancelled, from here; never from the panel or at a refresh |
| Undefined, secrets | The two tests over all answers cover the new fields |

## 6. Documentation

- `opencode/README.md`: a section **Current setup** (the control, its menu, the command), what the estimate counts, leaves out and why it is higher than Cursor's, an open chat; the two rows of the comparison table; **Temporary additions** and **Presets** where they change.
- `docs/development.md`: modules and tests. `docs/code-shape.md`: the measurements of the request and the differences from Cursor. Short entries.

## Not to be done

No first-use screen (104): the menu without a repository or a project is a sentence and a button. No key for the command. No estimate for servers or commands. No timer. No change to what an action turns on, saves or accepts, nor to Cursor. No new dependency. A bug found elsewhere is reported, not fixed.

## Results (2026-12-30, OpenCode 2.7.0)

Reviewer agy (Gemini Neon High), 2 rounds: approved on `de2c401`. Its last, minor finding is fixed in `2b05cb9`, which no reviewer has seen.

| Check | Result |
| --- | --- |
| macOS, Node 24.24.0 | 1,894 tests, 1,882 passed, 12 skipped |
| Local OrbStack Arch Linux, Node 26.15.1 | 1,894 tests, 1,866 passed, 28 skipped |
| OpenCode Desktop live | `main`, `presets`, `setup`, `temporary` and the new `current` passed on the last code |
| Cursor extension syntax, Biome, Python utility suites, tarball | Passed |

- The estimate equals what a fake model was sent, in two projects and with an addition: skill entries, the agent's line and the rule.
- Speed: with 600 skills, 300 of them loaded, and 10 additions `getState` takes 60 ms (56 before). The picker takes 57 ms more when 60 agents were changed by an update.

Changed after the implementation:
- Live test: `2 need attention`, a title for the warnings without a state, `0` in place of `~0`, and a long path wraps in the menu.
- Round 1: a changed agent that waits for a review loads in its last accepted version, which this plan got wrong. The picker, the last look and the savings now use the items as a publication would have them (`asPublished`). An unsent chat's menu has the count of problems. Tests for the dialog's rows and refreshes, the home folder's link, held files and an unticked item that is still loaded.
- Round 2: the earlier text of a held skill or rule is judged by itself.

Departures: the icons are `refresh` (syncing) and `circle-ban-sign` (offline), as OpenCode has no `loading` or `offline` icon.

Not tested: Windows (the CI run after the push). The offline icon, a failed reading with **Try again**, two windows and a screen reader were not seen in the real app; the first two have unit tests. A `team-plugins.json` edited by hand shows in an open window only after a sync or another change, as in the panel before.
