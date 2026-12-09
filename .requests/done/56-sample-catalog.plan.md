# Plan 56: sample catalog and sample project

## Context

- Repository: cursor-team-plugins (Cursor extension, plain CommonJS, no dependency, no build). Branch
  `request/56-sample-catalog`. Request: `56-sample-catalog.md`. Version stays 1.0.13 (bumped at release, not here).
- Goal: someone with no team repository can try the extension. **Team Plugins: Try the sample catalog** copies a
  bundled catalog into the extension's storage and follows it as a local repository; **Team Plugins: Open the sample
  project** opens a bundled project in a new window, where the user asks a new chat to review `cart.js` with the
  sample `code-review` skill ticked.
- Files and functions involved:
  - `extension.js`: `realUi` (line 84) and `makeTestUi` (line 6546, `openExternal` recorder at line 6628), `storage`
    (line 146, set in `activate` line 6837 to `context.globalStorageUri.fsPath`), `cfg()`, `samePath` (347),
    `globalList` (2764), `parseLocalRepositories` (used at 278), `addLocalRepositoryCommand` (2938: the model for
    adding a local entry), `pendingRevealRepos` (103, consumed at 490 after a repository's sync: works for local
    repositories, which go through `syncRepo` too), `revealRepo` (2811), `teamPlugins.openRepo` (5786: the existing
    `vscode.openFolder` call with `forceNewWindow`), command registrations (`reg(...)` around 5798), `activate`
    (6832), `VIEW_COMMAND` (72).
  - `lib/repos.js` `normalizeUrl` (folder comparison, as `addLocalRepositoryCommand` uses it).
  - `scripts/package.js` `filesOf` (line 54: lists one folder, non-recursive) and `vsixEntries` (65).
  - `package.json`: `contributes.commands` (around line 253), `viewsWelcome` (line 749), `walkthroughs` (756).
  - `resources/`: walkthrough media pages (`walkthrough-*.md`).
  - Tests: `test/package.test.js` (VSIX entries, walkthrough links), new `test/sample.test.js`, new
    `test/live/sample.live.js`.

## Measured facts (don't measure them again)

- A VSIX entry inside a dot folder survives install: a probe VSIX built with `scripts/package.js`'s `vsixEntries` plus
  `extension/resources/sample/.cursor-plugin/marketplace.json` and `extension/resources/sample/review/skills/code-review/SKILL.md`,
  installed with `cursor.cmd --extensions-dir <scratch>/ext --install-extension probe.vsix` ("successfully
  installed"), left both files under `ext/mathieugun.cursor-team-plugins-1.0.13/resources/sample/` (2026-12-09, Cursor
  3.33).
- A local repository needs no git: `syncRepo` calls `sync.localStatus` (`lib/sync.js` 939: `git rev-parse HEAD`, a
  failure gives `{ kind: 'local', head: null }`); `updates.readGitData` returns `null` with no head (`lib/updates.js`
  549-553); local repositories get no Local changes or commit UI (`changes` is null for them, extension.js 126). Read,
  not run: the new live scenario is the first one that follows a `teamPlugins.localRepositories` entry (no scenario
  uses it today), so it is also the check that a plain local folder is registered.
- `vscode.openFolder` (and `reloadWindow`, `restartExtensionHost`) under `--extensionTestsPath` makes the isolated Cursor
  quit 0.1 s later (facts for plans, request 52): the live scenario must never reach the real `vscode.openFolder`, hence
  the `ui.openFolder` seam below.
- `t.find(id)` in a live scenario returns a snapshot (`id`, `label`, `description`, `tooltip`, `icon`, `checked`,
  `contextValue`, `children`); a command taking a node is called with `{ kind, key }` built by hand (facts for plans).
- Walkthrough: no `onCommand:` completion event is used today (docs/development.md "Walkthrough": it would tick Check
  git when git is missing, Add repository when the input is cancelled). A command link in a step description goes
  through the workbench, so `onCommand:` of that command does fire when the link is clicked. Step completion can't be
  read in a live scenario (storage in memory).
- On Windows the parent of a registered plugin folder can't be deleted or renamed: the sample is copied into the
  extension's storage, never registered from the extension's install folder (an extension update replaces that
  folder).
- Live scenario timings: `t.idle()` costs 0.3-1.1 s per call; keep the ones that guard a command or a "nothing else
  happened" assertion only.

## Design

### Bundled files (new, under `resources/sample/`)

Only `.md`, `.json` and `.js` files (the VSIX `[Content_Types].xml` in `scripts/package.js` maps those). Write them
exactly as below, LF line endings, each ending with a newline.

`resources/sample/catalog/.cursor-plugin/marketplace.json`:

```json
{
  "name": "sample",
  "plugins": [
    { "name": "review", "source": "./review", "description": "Code review with the team's checklist (sample)" },
    { "name": "writing", "source": "./writing", "description": "Commit messages in the team's style (sample)" }
  ]
}
```

`resources/sample/catalog/review/.cursor-plugin/plugin.json`:

```json
{ "name": "review", "displayName": "Review (sample)", "version": "1.0.0", "description": "Code review with the team's checklist." }
```

`resources/sample/catalog/review/skills/code-review/SKILL.md`:

```markdown
---
name: code-review
description: Review code for bugs, risky patterns and unclear names. Use when the user asks for a review of a file, a function or a change.
---
# Code review (sample team skill)

Start your answer with this exact line, so the user sees which skill answered:

Reviewed with the team's code-review skill (sample catalog).

Then:

1. Read the whole file or change before writing anything.
2. List each finding as `line N - bug|risk|style - what is wrong - the fix`, bugs first.
3. Check loop bounds, equality (`==` against `===`), money computed with floating point or rounded too early, and
   input that is never validated.
4. End with one line: `Verdict: ship it`, `Verdict: fix first` or `Verdict: rewrite`.

Don't change the files: the user decides what to fix.
```

`resources/sample/catalog/writing/.cursor-plugin/plugin.json`:

```json
{ "name": "writing", "displayName": "Writing (sample)", "version": "1.0.0", "description": "Commit messages in the team's style." }
```

`resources/sample/catalog/writing/skills/commit-message/SKILL.md`:

```markdown
---
name: commit-message
description: Write a commit message for the staged changes in the team's style. Use when the user asks for a commit message.
---
# Commit message (sample team skill)

1. Read the staged diff (`git diff --cached`).
2. Subject: imperative mood, at most 60 characters, no final period ("Fix the cart total for empty carts").
3. A blank line, then the body: why the change was needed, in short lines of plain sentences.
4. Name the issue or request it closes on the last line, when the user mentioned one.
```

`resources/sample/project/README.md`:

```markdown
# Try Team plugins

This project is a sample for the Team plugins extension: one file, `cart.js`, with a few planted bugs.

1. Open the **Team Plugins** view in the activity bar and tick `review` under `sample`.
2. Open a new chat: `Ctrl+L` (`Cmd+L` on macOS). Plugins reach the agent in new chats only.
3. Type `Review cart.js` and send it.

The answer starts with "Reviewed with the team's code-review skill (sample catalog).": the agent used the shared
skill you ticked, from the sample catalog, with no repository to clone.

When you are done, untick `review`, or right-click `sample` in the view and pick **Remove repository**.
```

`resources/sample/project/cart.js`:

```js
'use strict';

// Sample for Team plugins: ask a new chat to review this file.

function cartTotal(items, discountCode) {
  let total = 0;
  for (let i = 0; i <= items.length; i++) {
    total += items[i].price * items[i].quantity;
  }
  if (discountCode == 'SAVE10') {
    total = total - (total * 10) / 100;
  }
  return Math.round(total);
}

module.exports = { cartTotal };
```

(The planted bugs: `<=` reads past the end, `==` instead of `===`, `Math.round` drops the cents. Keep them.)

### `scripts/package.js`

`filesOf(dir)` becomes recursive: files of `dir` and of every subfolder (dot folders included), each level sorted by
name as today, files and folders in the same sorted order (a folder's files listed where the folder sorts). Paths use
`/`. Only `resources` changes in practice (`lib` has no subfolder; check it, and report if it has one).

### `lib/sample.js` (new, no `vscode`)

```js
// The bundled sample: a catalog followed as a local repository and a project to try it in, copied from
// resources/sample into the extension's storage so that nothing is registered from the install folder.
const CATALOG_DIR = 'sample-catalog'; // under the extension's storage
const PROJECT_DIR = 'sample-project';
const README = 'README.md';
```

- `samplePaths(storage, extensionRoot)` -> `{ catalogSource, projectSource, catalogDir, projectDir }`:
  `<extensionRoot>/resources/sample/catalog`, `<extensionRoot>/resources/sample/project`, `<storage>/sample-catalog`,
  `<storage>/sample-project`.
- `copyMissing(sourceDir, targetDir)` -> the relative paths written (with `/`, sorted). Walks `sourceDir` recursively
  (dot folders included); for each file whose target doesn't exist, creates the parent folders and copies it
  (`fs.copyFileSync`); an existing target file is never overwritten, extra target files are left. A source entry that
  is neither a file nor a folder is skipped. A missing `sourceDir` throws (`ENOENT`, as `fs.readdirSync` throws). An
  existing target path that is a folder where the source has a file is left (counted as existing).
- `readmeToShow(folderPath, projectDir, openTabLabels, platform = process.platform)` -> the README's full path or
  `null`. `null` when `folderPath` is empty, when it isn't the project folder (compare `path.resolve` of both, case
  insensitive when `platform === 'win32'`), when the README doesn't exist, or when `openTabLabels` contains
  `README.md` or `Preview README.md` (already open, for instance restored by Cursor).
- Export `{ CATALOG_DIR, PROJECT_DIR, samplePaths, copyMissing, readmeToShow }`.

### `extension.js`

- `realUi` gets `openFolder: (fsPath) => vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(fsPath), { forceNewWindow: true })`.
  `makeTestUi` records it like `openExternal`: `openFolder: make('openFolder', (args) => ({ record: { path: args[0] } }))`
  (follow the `openExternal` recorder; the call resolves `undefined` and opens nothing). `redactingUi`
  (`lib/remoteErrors.js` 277) spreads `...base`, so `openFolder` passes through unchanged: no change there.
- Keep `extensionRoot = context.extensionPath` in a module variable set in `activate` (next to `storage`).
- `trySampleCommand()`:
  1. `const p = sample.samplePaths(storage, extensionRoot)`; `copyMissing(p.catalogSource, p.catalogDir)` then
     `copyMissing(p.projectSource, p.projectDir)`. On an error: `log(`cannot copy the sample: ${err.message}`)`,
     `ui.showErrorMessage(`Team plugins: cannot copy the sample: ${err.message}`)`, return. Log
     `sample: copied N files` when N > 0.
  2. `normalized = normalizeUrl(p.catalogDir)`. If no `parseLocalRepositories(cfg().get('localRepositories'))` entry
     normalizes to it: `pendingRevealRepos.add(normalized)`, then
     `cfg().update('localRepositories', [...globalList(config, 'localRepositories'), p.catalogDir], Global)`; on a
     throw, delete it from `pendingRevealRepos` and rethrow (as `addLocalRepositoryCommand` does with
     `pendingPresets`). The settings change syncs it and `pendingRevealRepos` reveals its row.
     Already listed: find `descs.find((d) => d.normalized === normalized && !d.duplicateOf)`; if found
     `await revealRepo(d.key)`, else `await vscode.commands.executeCommand(VIEW_COMMAND)`.
  3. Await the message, so the command's promise covers the button:
     `const choice = await ui.showInformationMessage('Team plugins: sample catalog added. Tick review in the Team Plugins view, then open the sample project and ask a new chat to review cart.js.', 'Open sample project')`;
     `if (choice === 'Open sample project') await openSampleProjectCommand();`.
     When it was already listed, the message is the same except the first words: `Team plugins: the sample catalog is already added.` then the same rest.
- `openSampleProjectCommand()`: `copyMissing(p.projectSource, p.projectDir)` (same error handling and message as above),
  then `await ui.openFolder(p.projectDir)`. It does not add the catalog (the README says what to tick; a user who
  removed the sample can run Try again).
- Register both: `reg('teamPlugins.trySample', trySampleCommand)`, `reg('teamPlugins.openSampleProject', openSampleProjectCommand)`.
- README preview at activation: once activation has set up the view (anywhere after `storage` and `extensionRoot` are
  set; not inside the queue), compute
  `sample.readmeToShow(first workspace folder's uri.fsPath or '', samplePaths(...).projectDir, labels of every tab in vscode.window.tabGroups.all)`;
  when it returns a path, `vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(readme))`, errors
  logged (`cannot open the sample README: ...`), never shown. Only the first workspace folder counts.

### `package.json`

- `contributes.commands` (after `teamPlugins.addLocalRepository`):
  `{ "command": "teamPlugins.trySample", "title": "Try the sample catalog", "category": "Team Plugins" }`,
  `{ "command": "teamPlugins.openSampleProject", "title": "Open the sample project", "category": "Team Plugins" }`.
  Both stay in the command palette.
- `viewsWelcome` contents: insert before `New here? ...` the line
  `Just looking? [Try the sample catalog](command:teamPlugins.trySample)\n`.
- Walkthrough `addRepository` step description, appended after the local clone sentence:
  `\nNo access to one yet? [Try the sample catalog](command:teamPlugins.trySample): a small catalog bundled with the extension, nothing to clone.`
  Its completion events stay (the sample's `localRepositories` change completes it).
- New last step after `pickPlugins`:

  ```json
  {
    "id": "tryChat",
    "title": "Try it in a new chat",
    "description": "Plugins reach the agent in new chats: open one with Ctrl+L (Cmd+L on macOS) and ask for something a plugin you ticked covers.\nWith the sample catalog, open its project and ask the chat to review cart.js:\n[Open the sample project](command:teamPlugins.openSampleProject)",
    "media": { "markdown": "resources/walkthrough-chat.md" },
    "completionEvents": ["onCommand:teamPlugins.openSampleProject"]
  }
  ```

### `resources/walkthrough-chat.md` (new)

Follow the style of `resources/walkthrough-plugins.md` (read it first; same heading level and length). Content: a
heading `Try it in a new chat`; that plugins are read when a chat starts, so a chat opened before ticking doesn't see
them; that the sample project holds `cart.js` with planted bugs and a README; that asking `Review cart.js` with
`review` ticked gives an answer starting with "Reviewed with the team's code-review skill (sample catalog)."; how to
remove the sample (**Remove repository** on `sample`). Links, if any, `https:` only (`package.test.js` checks it).

## Impact

- `scripts/package.js` `filesOf`: callers are `vsixEntries` for `lib` and `resources`; `lib` has no subfolder, so only
  `resources/sample/**` is added. `scripts/check_vsix.py` checks content types: the new files are `.md`, `.json`,
  `.js`, all mapped. Run `python scripts/check_vsix_test.py` and `python scripts/check_vsix.py dist/<vsix>` if it takes
  a path (read its usage).
- `ui` seam: `redactingUi` wraps `realUi` and the test ui and spreads `...base`: `openFolder` passes through.
- `teamPlugins.openRepo` keeps its own direct `vscode.openFolder` call (out of scope).
- The sample catalog is a normal local repository after it is added: tree row (`local clone` description), Remove
  repository (`Your clone is not touched`), selection ids `sample:review`, `sample:review/skills/code-review`. No code
  path treats it specially; nothing else changes.
- docs/development.md says the walkthrough media pages are flat because packaging is non-recursive: that reason goes
  (see Keep in step).

## Not handled

- An edited sample is never refreshed by a newer extension version: only missing files are copied back. Write it in
  docs/development.md (sample section) and, in one clause, in the README.
- When the extension's storage sits inside a git work tree (a home folder under git), `git rev-parse HEAD` in the
  sample catalog answers with that repository's HEAD; the update marks may look odd. docs/development.md only.
- The sample files are left in storage after **Remove repository** (as for any local clone). docs/development.md.
- Whether Cursor's agent picks the skill can't be tested automatically: optional hand check.

## Tests

`test/sample.test.js` (new; use `tmpDir`/`rmDir` from `test/helpers.js`):

1. `copyMissing` into an empty target: source `a.txt`, `.hidden/b.json`, `sub/c.md` -> returns
   `['.hidden/b.json', 'a.txt', 'sub/c.md']`, the three files equal the source bytes.
2. `copyMissing` again after editing the target's `a.txt` to `edited` and deleting `sub/c.md`, plus an extra target file
   `mine.txt` -> returns `['sub/c.md']`; `a.txt` is still `edited`; `mine.txt` is still there.
3. `copyMissing` with a missing source folder throws (`code === 'ENOENT'`), and writes nothing.
4. `readmeToShow`: project folder with `README.md`:
   - same folder, no tabs -> the README path;
   - same folder spelled in another case with `platform 'win32'` -> the README path; with `platform 'linux'` -> `null`;
   - same folder with tabs `['README.md']` -> `null`; with `['Preview README.md']` -> `null`; with `['cart.js']` -> the path;
   - another folder -> `null`; `''` -> `null`;
   - same folder without `README.md` on disk -> `null`.
5. `samplePaths('/s', '/e')` -> the four paths built with `path.join` (compare with `path.join`, not literals).
6. The bundled catalog is clean: `readCatalog(path.join(ROOT, 'resources/sample/catalog'))` -> `name` `sample`,
   `warnings` `[]`, plugins `[['review', 'Review (sample)'], ['writing', 'Writing (sample)']]`, children ids
   `['review/skills/code-review']` and `['writing/skills/commit-message']`, no child has `problems`, and the
   `code-review` description is the one in the SKILL.md above.
7. The bundled project holds exactly `README.md` and `cart.js` (`fs.readdirSync`, sorted), and `cart.js` still has
   its planted `i <= items.length` (a guard against someone "fixing" the sample).

`test/package.test.js`, test `buildVsix`: add to the list
`extension/resources/walkthrough-chat.md`, `extension/resources/sample/catalog/.cursor-plugin/marketplace.json`,
`extension/resources/sample/catalog/review/skills/code-review/SKILL.md`,
`extension/resources/sample/catalog/writing/skills/commit-message/SKILL.md`, `extension/resources/sample/project/README.md`,
`extension/resources/sample/project/cart.js`. The walkthrough test already checks the new step's media file and command
links once `package.json` lists the commands.

`test/live/sample.live.js` (new scenario; follow `test/live/presets.live.js` and `selection.live.js` for the API):
setup with no repository (`settings: {}`). Steps:

1. `try the sample`: respond `undefined` to the information message; run `teamPlugins.trySample`. Wait until the tree
   has `repo:<key>` for a repository named `sample` (`hook.states()` gives keys), with plugin rows
   `plugin:sample:review` and `plugin:sample:writing`, both unchecked. Assert
   `teamPlugins.localRepositories` (global value) is exactly `[<hook.storage>/sample-catalog]` (compare with
   `path.join(hook.storage, 'sample-catalog')`), the files `sample-catalog/review/skills/code-review/SKILL.md` and
   `sample-project/cart.js` exist under `hook.storage`, and the message was shown once with the text in the design and
   the button `['Open sample project']`. Assert the repository row was revealed (the test hook's reveals, or the
   recorded list the hook exposes for `testReveals`; read the runner to find it).
2. `tick review`: `hook.check('plugin:sample:review', true)`; wait for `hook.registrations()['sample:review']` to be
   the folder `<hook.storage>/sample-catalog/review` (case-insensitive on Windows) and for Cursor's log line
   `Registered extension plugin: review from <that folder>` (as `selection.live.js` does).
3. `try again keeps edits`: write `edited` into `<hook.storage>/sample-project/cart.js`, delete
   `<hook.storage>/sample-catalog/writing/skills/commit-message/SKILL.md`; respond `Open sample project`; run
   `teamPlugins.trySample`. Assert the message starts with `Team plugins: the sample catalog is already added.`,
   `localRepositories` still has one entry, `cart.js` is still `edited`, the deleted SKILL.md is back, and one
   `openFolder` call was recorded with `path` equal to `path.join(hook.storage, 'sample-project')`.
4. `open the sample project`: clear calls; run `teamPlugins.openSampleProject`; one `openFolder` record with that path.
5. `remove`: run `teamPlugins.removeRepository` with the argument `repoFromArg` (extension.js, used by `pickRepo` at
   2738) accepts for a repository row (read it and build it by hand; with one repository configured `pickRepo` also
   returns it without asking), answering `Remove` to the modal; wait until `sample:review` is no longer
   registered and `localRepositories` is `[]`. The files stay in storage (assert `sample-catalog` still exists).

Name the scenario in docs/development.md's list of scenarios (next to `walkthrough`), one line as the others.

## Keep in step

- `README.md`, section "Getting started": after the numbered list (or as part of step 3), a short paragraph: no team
  repository to follow yet? **Team Plugins: Try the sample catalog** adds a small catalog bundled with the extension
  (plugins `review` and `writing`) and offers a sample project: tick `review`, open a new chat in that project and ask
  `Review cart.js`; remove it with **Remove repository**. One clause: an edited sample keeps your edits. Add the two
  commands wherever the README lists commands (search for `Add a local clone` and `Check git` to find such lists).
- `docs/development.md`:
  - "Walkthrough": five steps now; the new `tryChat` step and why it uses `onCommand:` (its only action is the command
    link, which goes through the workbench, and there is nothing to cancel); the media pages are no longer flat for
    a packaging reason: replace "because `scripts/package.js` packages `resources/` non-recursively" with
    "`scripts/package.js` packages `resources/` recursively (the sample under `resources/sample/`)".
  - A new subsection "Sample catalog" after "Walkthrough": where the files live (`resources/sample/{catalog,project}`,
    copied to `<globalStorage>/sample-catalog` and `sample-project` by `lib/sample.js` `copyMissing`, never
    overwriting), why storage and not the install folder (a registered plugin locks its parent folder on Windows, and
    an update replaces the install folder), that the catalog is an ordinary `teamPlugins.localRepositories` entry with
    no git, the README preview at activation (`readmeToShow`), the `ui.openFolder` seam (the live test's Cursor
    quits on `vscode.openFolder`), and the three Not handled items.
  - The live scenario list: `sample`.
- `AGENTS.md`, Layout: add `sample` to the `lib/` module list (`sample` (`samplePaths`, `copyMissing`,
  `readmeToShow`: the bundled sample catalog and project copied into storage)), `resources/sample/` under a mention of
  resources if one exists (else one clause after `lib/`), and `sample.live.js` to the `test/live/` sentence. Check the
  file stays under 24,000 bytes (`wc -c AGENTS.md`).
- `.claude/implement.md`, "Facts for plans": replace the line "`scripts/package.js` packages `resources/`
  non-recursively: a new resource goes directly in `resources/` (request 14, read in `vsixEntries`)." with
  "`scripts/package.js` packages `resources/` recursively since request 56 (dot folders included; a dot folder in a
  VSIX survives `cursor --install-extension`, probe 2026-12-09)."
- `.requests/ideas.md`: remove the "Try it with a sample project" entry (two lines).
- `package.json`: commands, viewsWelcome, walkthrough as in the design. No version change.

## Commands

```
node --check extension.js
node scripts/test.js
node scripts/test.js sample package
biome lint --error-on-warnings extension.js lib scripts test
node scripts/package.js
python scripts/check_vsix_test.py
node scripts/live-test.js sample walkthrough
```

By hand: `node -e "console.log(require('./scripts/package').vsixEntries().map(e=>e.name).filter(n=>n.includes('sample')).join('\n'))"`
lists the six sample files.

## Hand checks

Setup: `python scripts/live_check.py install` (local, no OK needed), `python scripts/live_check.py settings backup <scratchpad>/settings-backup`,
remove any `teamPlugins.repositories` and `teamPlugins.localRepositories` entries from the user settings so the view
shows its welcome text (they come back at restore), and make sure
`$APPDATA/Cursor/User/globalStorage/mathieugun.cursor-team-plugins/.cursor/plugins/sample-catalog` and
`$APPDATA/Cursor/User/globalStorage/mathieugun.cursor-team-plugins/sample-project` don't exist
yet (delete them if they do). Ready for you: reload the window (`Ctrl+Shift+P`, `Developer: Reload Window`).

### Test 1: the walkthrough offers the sample
Window: any.
1. Press `Ctrl+Shift+P` and run `Team Plugins: Get started`.
2. Click the step `Add a team repository`.

Expected:
- 👁 The step's text ends with "No access to one yet? Try the sample catalog: a small catalog bundled with the
  extension, nothing to clone.", with `Try the sample catalog` as a link.
- 👁 The walkthrough has a fifth step, `Try it in a new chat`, with an `Open the sample project` link.

### Test 2: try the sample catalog
Window: the same.
1. In the `Add a team repository` step, click `Try the sample catalog`.

Expected:
- 👁 The Team Plugins view opens with a `sample` repository selected and expanded, plugins `review` and `writing`,
  both unticked.
- 👁 A notification: "Team plugins: sample catalog added. Tick review in the Team Plugins view, then open the sample
  project and ask a new chat to review cart.js." with the button `Open sample project`.
- 👁 The walkthrough step `Add a team repository` is ticked.
- 📋 `teamPlugins.localRepositories` in the user settings is the storage's `sample-catalog` folder, and both sample
  folders exist in storage.

### Test 3: tick review
1. In the Team Plugins view, tick `review` under `sample`.

Expected:
- 👁 `review` shows ticked.
- 📋 `live_check.py status --since install` shows `Registered extension plugin: review from ...sample-catalog\review`.

### Test 4: open the sample project
1. Click `Open sample project` in the notification (if it is gone: `Ctrl+Shift+P`, `Team Plugins: Open the sample project`).

Expected:
- 👁 A new Cursor window opens on the folder `sample-project`, with `README.md` and `cart.js` in the explorer.
- 👁 The README's preview opens by itself, titled `Preview README.md`, starting with "Try Team plugins".
- 👁 Note whether Cursor asks to trust the folder (not a failure either way; say which).
- 👁 In that window, the Team Plugins view shows `review` ticked under `sample`.

### Test 5: README not opened twice
1. In the sample project window, press `Ctrl+Shift+P` and run `Developer: Reload Window`.

Expected:
- 👁 After the reload there is one README preview (the restored one), not two.

### Test 6: remove the sample
Window: the first window.
1. In the Team Plugins view, right-click `sample` and pick `Remove repository`.
2. Click `Remove` in the dialog.

Expected:
- 👁 The view shows its welcome text again, including "Just looking? Try the sample catalog".
- 📋 `Unregistered extension plugin: ...sample-catalog\review` in the status log; `teamPlugins.localRepositories` is
  `[]`.

### Optional: needs Cursor usage (skip unless you have some)

### Test 7: the agent uses the shared skill
Before it: run `Team Plugins: Try the sample catalog` again, tick `review`, click `Open sample project`.
In Cursor's chat panel (`Ctrl+L` in Cursor), not this Claude session, in the sample project window:
1. Type `Review cart.js` and press `Enter`.

Expected:
- 👁 The answer starts with "Reviewed with the team's code-review skill (sample catalog).", lists the loop bound
  (`<=`), `==` and the rounding, and ends with a `Verdict:` line.

Cleanup: close the sample project window; `settings diff`, `settings restore`, `settings diff` (no difference);
reload the first window; then delete the storage's `.cursor/plugins/sample-catalog` and `sample-project` folders (only after the
reload, when `review` is no longer registered) and check with `ls` that they are gone.

## Don't

- No commit. Don't edit the request or plan files.
- No change outside the listed files without reporting it. No dependency, no TypeScript, no bundler; nothing under
  `lib/` or `scripts/` requires `vscode`.
- Edit files with the Edit/Write tools, not `sed -i` (CRLF working copies).
- Don't touch the user's Cursor (no install, no settings): the live test is `scripts/live-test.js` only.
- Count dialog calls with a multiline search (`vscode\.window\s*\.\s*show`) if you need to; some are split over two
  lines.
- Don't fix the planted bugs in `resources/sample/project/cart.js`.
- Lint must pass with no warning (an unused parameter is removed or prefixed with `_`).

## Changes after review

- The catalog is copied to `<storage>/.cursor/plugins/sample-catalog`, not `<storage>/sample-catalog`: Cursor lists a
  `SKILL.md` as a skill only below a `.cursor/plugins` folder (docs/code-shape.md), and a whole ticked plugin is
  registered from the catalog itself (agy review, finding 1). The project stays at `<storage>/sample-project`. The
  paths above that name `<storage>/sample-catalog` predate this.
- **Try** again for a catalog already in the settings: when `copyMissing` wrote catalog files, `startWatchers()` and
  `await apply()` before the reveal (a watcher made on a missing folder never fires; agy finding 2). `copySampleFiles`
  returns `{ catalogFiles }` or `null`. The live scenario waits for the deleted skill to leave the tree and asserts it
  is back when Try returns (fails 3 of 3 with the fix disabled).
- `copyMissing` checks with `lstat` (a dangling link counts as there) and copies with `COPYFILE_EXCL`, ignoring
  `EEXIST` (agy finding 3); new test "copyMissing never writes through a dangling link".
- The catalog test also checks the catalog's `problems` (`[]`) and each plugin's (`undefined`) (agy finding 4).
- `extensionRoot` is `context.extension.extensionPath`: the live runner's substitute context of a chained scenario has
  no `extensionPath` (the scenario failed at position 2 of a launch).
- The hand command lists seven sample files plus `lib/sample.js`, not six.
- The sample project's README opens as a text tab (`showTextDocument`, `preview: true`), not with
  `markdown.showPreview`: in the hand check a preview opened at startup in a window that closed 2 s later was restored
  by the next window as a broken tab ("An unexpected error occurred while restoring the Markdown preview.", the
  Markdown extension's `deserializeWebviewPanel` failing on an undefined state). User's choice, 2026-12-09. Hand
  test 4 now expects a `README.md` text tab.
