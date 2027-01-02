# 110. Plan and results

Read 110-opencode-ui-polish.md first: its section "Design" says what to build and wins over this plan. Then `AGENTS.md`, and what
`docs/code-shape.md` and `docs/development.md` say about the files you change.

Baseline on `main` (873c257, macOS, Node 24): 1977 tests, 1965 pass, 12 skipped, 0 fail, 41 s. Lint: 276 files, nothing. The live scenario `first` passes.

Already on the branch: `shortCause` (`lib/remoteErrors.js`), `repoCause` and `canSyncAgain` (`lib/treeModel.js`), with tests. Causes are lower case
(`sign-in needed`, `SSH host key`); Cursor shows them with a capital.

## Who writes what

Two implementers at the same time, in the same working tree. Neither touches a file of the other.

- **OpenCode**: `opencode/**` (without `opencode/README.md`), `scripts/opencode-live-*.js`, `test/opencode-*.test.js`.
- **Cursor**: `extension.js`, `lib/setupTree.js`, `lib/treeModel.js`, `test/setupTree.test.js`, `test/treeModel.test.js`, `test/live/*.live.js`. `lib/treeModel.js` is
  read by OpenCode's background part: nothing that it uses (`repoStatus`, `rowsToShow`, `rowsNotShown`, `repoCause`, `canSyncAgain`) changes.
- **Main model**: everything else (README files, `docs/`, `AGENTS.md`, `.requests/`, pictures), the live runs in both apps, the commits.

Because the other one is at work, run the test files that cover your part while you work, and the whole suite once at the end. A failure in a file of the
other one is not yours: say so in the report.

## OpenCode

### The prototype

`/private/tmp/claude-501/s/320891370921/scratchpad/probe/opencode/gui/{init,setupRows,tree}.js` and its `opencode/setupView.js` draw most of the panel and the settings
page as designed, in the real app (pictures: `../out/110-settings-and-panel-light.png`, `../out/110-narrow.png`). It is a throwaway: it shows which `ui.*` calls
give the look. Don't copy it over. It has test hooks (`-customer-portal-frontend`, ` with debugging tools`, `trusted-security-audit`), one-letter
names, and lacks the table of buttons, the accessible names, the focus rules, **Clear all**, **Keep**, **Sync again**, the Current setup menu and the dialogs.

### Rows as data (`tree.js`, `setupRows.js`)

- Keep the split: rows are plain data, `init.js` draws. One function decides the button of a row from its state (the table of the design), so
  that Catalog, Settings and My setup can't differ. An action that gets it is marked in the row's data (`words: true` in the prototype).
- `letterOf`, `MARK_LETTERS`, `LETTER_COLORS` and `alwaysShowActions` go when nothing uses them any more.
- `treeRows` keeps its row keys, the `depth` of its rows and the meaning of `tone`: `rowsToOpen` (`opencode/marks.js`) and `openMarked` (`init.js`) go by them.
  Headings, lines and the interval are added around its rows, never by it. `libraryRows` may move out of it.
- My presets and Team presets become headings; **Repositories** is one without a fold.
- Same names: one pure function for a group of rows, used for Needs attention, Active items and the customizations. `groupItems` (`lib/setupTree.js`) already adds
  the plugin in Active items: keep that.

### Background part (`manager.js`, `setupView.js`)

- A repository in the answer of `getState` also has `cause` (`repoCause`), `again` (`canSyncAgain` with its last result) and `syncing`. What it has today stays.
- The row of a repository in Needs attention must not come and go while a sync runs: it goes by `cause`, not by the status that `updating…` replaces.
- A problem gets what its button needs: `paused: { id, componentKey }` with the title parts that `getDiff` needs, `sync: <repository key>`, or `syncAll: true` for the
  whole list. `reveal` is null for a row without a place. **Show changes** in Needs attention goes through `getDiff`, as in Catalog, so that **Accept** there
  sends the version that was shown.
- Offline is no problem: no row, and `entry.state` stays as it is.

### Drawing (`init.js`, `currentSetup.js`, `presetDialog.js`, `temporaryDialog.js`)

- `PanelProps.width` gives the width of the panel. The settings page gets none: look in `/Applications/OpenCode.app/Contents/Resources/plugin-types/opencode.d.ts` for what a page can ask
  (`View`); when there is nothing, use the window's. Say in the report which one you used.
- Icon names are checked against that file: a wrong one draws a folder, silently. `dot-grid` is **…**, `layout-right` a panel.
- `globalThis` doesn't exist in the sandbox of `opencode/gui/`, and nothing there requires `../../lib`.
- The tint: a pinned `ui.box` behind the row (see the prototype), 0.5 in dark and 1 in light (`IsDark()` of the service `Theme`; without it, 0.5).
- Focus: the design says where it goes. `Menu.OpenAsync` gives it back to its `anchorKey` by itself. What is left to do is a row or a button that the action
  removed: `Layout.Focus` with a row's key, once the new rows are drawn (`FOCUS_WAIT_MS` shows how `reveal` does it). Only after an action of the user, never
  after a refresh.
- **Clear all** sends the ids of the additions that were drawn (`removeTemporary` takes `ids`), in the panel and in the menu.
- `actCurrent` and `currentSetup.js` share `removeFromMenu`: keep the guard against a second press.
- The dialogs change their look only: no text, order or flow.

### Tests

Change an expectation only where the design changes the text, the order or the place of something, and list each one in the report. New tests, each of which
must fail when its rule is taken out:

1. The table of buttons, row by row, with the combinations: a marked server that isn't connected has **Try again** and its click still opens the changes; a paused
   server that isn't connected has **Show changes**; an addition of one item has **Remove** with **Keep in this project** in **…**; an item that two additions supply still has **Keep**;
   a local clone that fails and a repository whose name is taken have none; an offline one has **Sync again** in Catalog and no row in Needs attention.
2. No action of today is lost: for each kind of row, button plus **…** hold every action id it had before, and the right-click menu has them all. **…** is left out when it
   would be empty.
3. **Accept** is not in Needs attention nor in Active items, and it sends the `componentKey` that was shown.
4. Needs attention: `getState` of a repository with an expired token says `sign-in needed` and offers **Sync again**, also while it syncs (disabled then); a catalog that can't be read after a good
   sync has no button; the whole-list failure has its whole reason, **Sync now** and no Reveal.
5. Narrow: a width of 439 puts the secondary text below, 440 doesn't; a row with only **…** stays on one line; two names and same names don't.
6. The header: normal, nothing chosen, no repository, no repository with a customization left, folded, following the default.
7. Settings without a repository: each way to add one is drawn once, no Repositories heading, no interval. With one: the order of the design.
8. Accessible names: `Show changes for reviewer, acme`, `More actions for reviewer, acme`, `Switch preset, backend`, the path in that of the project.
9. Clear all only from two additions, and with the ids that were shown.
10. `rowsToOpen` gives the same answer as before for the same state (a test that compares it with fixed output).
11. Focus after **Undo**, **Remove** and **Accept**: on the row, or on the one in its place; none moves after a `stateChanged` event.

The live scenarios (`scripts/opencode-live-*.js`) match the labels of rows and buttons: change them with the design, never by making a pattern looser than it has to be, and
run each (`node scripts/opencode-live-test.js <name>`, 20 to 150 s, no window, several at the same time).

## Cursor

- `lib/setupTree.js`, `problems()`: the description is the short cause, what tells two rows apart, and the cue: `Paused · Show in Catalog`, `Conflict · <plugin> · Show in
  Catalog`, `<cause> · Show log`. The cue follows `target`: the log or the Catalog, decided in one place. Causes of today that are short stay, with a capital
  (`Plugins not updated`, `Not loaded`, `Local changes cannot be read`, `Update Cursor`). A repository has `repoCause`.
- Same names: repository, else plugin, else path inside the plugin, in the description of the rows that need it; the tooltip has the plugin, the repository and, for a script, its
  whole path (`rel`, which is not in it today). For a repository: the end of its path or URL that differs, without credentials (`withoutCredentials`), the whole of it in the tooltip (it has it).
- `lib/treeModel.js`: an item in Catalog says its problem or its pause first, then the kind, then `always`, then the mark: `Paused: changed by update · MCP server · updated`. The words stay
  (`README.md` quotes them). Scripts and files: the pause before the mark. Plugin and repository rows stay.
- `lib/setupTree.js`, Active items: paused scripts and `temporary` or `also temporary` before the repository. `showTemporary` puts its text last today and is shared with Catalog: there it
  comes right after a pause or a problem.
- The name of the scope: a pure function beside `projectKey` in `lib/setup.js` would be natural, but `lib/setup.js` is not in your list: put `scopeName({ workspaceFile, workspaceFolders })` in
  `lib/setupTree.js`, with the same order as `projectKey` and a comment that names it. Measured: `workspace.name` is `ws`, `team (Workspace)` and undefined, so it is not used. `workspaceFile` is a
  URI (`file:///…/team.code-workspace`, or `untitled:`): its decoded base name without `.code-workspace`. The folder's name is `workspaceFolders[0].name`.
- `extension.js`: `setupView.description` at the start and on `onDidChangeWorkspaceFolders` (a listener exists: use it). A member of the test hook reads it. The command of a row in Needs attention has
  the title of its cue (`Show in Catalog`, `Show log`).

Tests: `test/setupTree.test.js` and `test/treeModel.test.js` for each text, for three rows with the same name in another repository, plugin and path, for a long sync error (its
description stays under 60 characters and ends with `Show log`) and for `scopeName` (folder, two folders, workspace file with 0, 1 and 2 folders, a name with a space and
`%20`, unsaved, nothing). Live, in the background copy of Cursor (`node scripts/live-test.js <names> --jobs 3`): the description of the view in `my-setup` (a folder) and
`project-overrides-multiroot` (a workspace file), and every scenario whose text changed. Say which scenarios you ran.

## Not to do

No commit, branch or push. No edit of the request, this plan, README files, `docs/` or `AGENTS.md`. No new dependency. No search box. No change to the command line, to what is selected,
accepted or synced, except which ids **Clear all** sends. No assertion made weaker, no wait made longer. A bug outside this request is reported, not fixed.

## Results

2027-01-02, macOS, OpenCode Desktop 2.7.0 and Cursor 3.36.19 (the same version after the runs). Before the review:

- Suite: 2000 tests, 1988 pass, 12 skipped, 0 fail (1977 before the change). Lint: 277 files, clean.
- OpenCode, all seven live scenarios pass: `main`, `first`, `presets`, `setup`, `temporary`, `current`, `native`.
- Cursor, 13 of 13 live scenarios pass: `my-setup`, `setup-review`, `first-use`, `conflicts`, `pausing`, `project-overrides-multiroot`, `temporary`,
  `checks`, `updates`, `context`, `subfolder`, `status-bar`, `neutral-cursor`.
- Pictures of the real panel at 562, 394, 302 and 304 points and of the settings page in windows of 1280, 800 and 420, light and dark, with a paused agent, a server
  that doesn't connect, a name already used, an addition and a repository that is gone: no button over another, reasons whole.
- Focus, in the real app: after **Remove**, **Sync again** (still failing, then working) and **Accept** in the dialog, it is on the row that is there or takes its place.
- Changed after looking at the pictures, each with a test: the heading of **Needs attention** stays on one line in a narrow panel, and the buttons of all rows end at the
  same place. Without a test: the space above a wrapped `updated`.

Departures: a row whose button is its only action has no **…**; the settings page goes by `Layout.Narrow()`, as it isn't told its width; with a broken
`team-plugins.json` it doesn't offer **Sync now** and **Add** at all (they were disabled).

Not tested: the look of Cursor's narrow sidebar (its hidden window can't be photographed); an untitled workspace and a window without a folder in
the real Cursor; the narrow view of a team preset in pictures (the other dialogs were looked at); a screen reader.

### Reviews

- Codex (GPT-6.3 Astra, high), one round on 82b4d31: 6 majors, 5 minors, all right, all fixed in baee941. Its second round didn't run (usage limit), and the
  user chose agy instead. `breaks: 5 run, 0 noticed, 37 seconds`.
- agy (Gemini Neon High), two rounds on the whole change, the fixes for Codex included: 2 majors, 5 minors, all right, all fixed in f6cdcdd, then APPROVED.
  `breaks: 5 run, 1 noticed, 19 seconds`.
- What changed: each temporary addition in OpenCode has an id of its own; the focus finds its place in more cases; rows of one name say where they differ in every
  group of both editors; two plugins of a repository with one displayed name have their folder name after it; a repository that can't be read while offline says
  so; **Try again** says its scope in menus. Each fix has a test that fails without it, tried in a copy.

After the last change to the code (f6cdcdd): 2014 tests; macOS 2002 pass, 12 skipped; Linux 1986 pass, 28 skipped; 0 fail. Lint clean. OpenCode 7 of 7 and Cursor
13 of 13 live scenarios pass. Windows: CI on `main` only.
