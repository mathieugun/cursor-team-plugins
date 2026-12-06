# Plan 42: global branch with per-project override, Use global branch, and branch-free project/invite sharing

## Context

- Repository: cursor-team-plugins (plain JavaScript, CommonJS, no dependency, no build). Read `AGENTS.md` and
  `docs/code-shape.md` first.
- Request: `.requests/42-non-default-branch-guards.md` (with its "Decisions at design" section, which supersedes the
  earlier prompt-based draft).
- Workflow notes: `.claude/implement.md`.
- Branch: `request/42-non-default-branch-guards` (already checked out). Version stays `1.0.8` (`package.json`): the
  version is bumped at release, not here.
- Files and functions involved (lines as of the branch start):
  - `lib/repos.js`: `listRepos` (216-338), `mergeCatalogs` (368-414), `projectRepoEntry` (556-561),
    `withProjectRepo` (563-571), `withoutProjectRepo` (574-580), exports (619-643).
  - `lib/invite.js`: `inviteTarget` (116-138).
  - `lib/materialize.js`: `holderName` (207-216).
  - `lib/treeModel.js`: `branchLine` (440-448), `buildRepoNode` (452-516).
  - `extension.js`: imports from `./lib/repos` (47-65), `rawRepos` (251-268), `managedSources` (316-318),
    `projectRepositories` (354-363), `ACTIONS.switchToDefault` (545), `checkProjectRepositories` (893-918),
    `PluginTree.getChildren` `defaultBranch` read (2006-2010), `readProjectScope` / `writeProjectScope` (2155-2194),
    `copyInviteLinkCommand` (2581-2605), `setRepositoryBranch` (2708-2716), `warnLocalChanges` (2718-2734),
    `switchBranchCommand` (2738-2810), `newBranchFlow` (2815-2948), `registerCommands` (around 4895-4903),
    `onDidChangeConfiguration` / `onDidChangeWorkspaceFolders` (5779-5815).
  - `package.json`: `contributes.commands` (around 266-294), `contributes.menus` `view/item/context` (514-547).

## Measured facts (don't measure them again)

1. `safeFs` (`lib/repos.js` 113-115) replaces every character outside `[A-Za-z0-9._-]` with `_`, and `sha8` emits
   `[0-9a-f]{8}`. Therefore no canonical key (`<base>-<sha8>`), previous-release key, `'repo'`, `'drafts'`, or
   `'dup-*'` ever contains `'+'`: `key.includes('+')` uniquely identifies a project-branch clone key
   `<canonical>+<sha8(projectBranch)>`.
2. From `.claude/implement.md`: two Cursor windows on one machine share `globalStorage` (`repos/` and `filtered/`). A
   partial-copy holder (`lib/materialize.js` `holderName`) hashes `${plugin.name}\n${includedIds}${marker}`; without
   including `plugin.projectBranch`, two windows following different branches of one repository with the same partial
   selection would sync each other's branch files into their clones via two-way `syncCopy`.
3. In `scripts/live-test.js`, the isolated Cursor instance opens with one workspace folder (`<root>/ws`,
   `vscode.workspace.workspaceFolders.length === 1`). So `teamPlugins.switchBranch` in a live scenario sees an open
   workspace folder and opens the scope quick pick (`Global` / `This project`) first.
4. `makeTestUi().showQuickPick` (`extension.js` 5499-5511) records `{ placeHolder, items: items.map(pickLabel) }` (where
   a `QuickPickItemKind.Separator` has `label: ''`) and matches a string responder answer by `item.label`.
5. `withProjectRepo(['https://h/o/r.git'], { name: 'n', url: 'git@h:o/r' })` returns `[{ url: 'https://h/o/r.git' }]`
   (checked with Node 24: `parseProjectRepositories` parses both string and `{ name, url, branch }` entries).
6. On Windows the parent of a registered plugin folder cannot be deleted while registered (EPERM, `.claude/implement.md`):
   leaving an unused `<canonical>+<sha8>` clone in `repos/` when a project branch override is cleared avoids deleting a
   registered parent.

## Design

### A. `lib/repos.js`

1. **`listRepos` gains `projectRepositories = []`**:
   - Before iterating `items`, build a lookup `projectBranchByNorm = new Map()` from
     `parseProjectRepositories(projectRepositories)`: for each entry with a non-empty `e.branch`, compute
     `n = normalizeUrl(e.url, platform)` and, if `!projectBranchByNorm.has(n)`, set `projectBranchByNorm.set(n, e.branch)`
     (first non-empty `branch` wins: workspace settings come before workspace folders in `extension.js`).
   - In the `sortedExisting` loop (lines 235-256), also skip `c.key.includes('+')` (alongside `'repo'`, `'drafts'`,
     `dup-`, `.tmp-`), so project-branch clones are never added to `existingKeys` or `existingByNormalized` and never
     appear in `otherClones` or hijack a global clone.
   - For each managed item (`item.kind === 'managed'`) that is **not** a duplicate (`!earlier`):
     - Compute the global key and directory first (`globalKey`, `globalDir`, `globalOtherClones`) using the exact
       existing `legacy` / `canonical` / `previousKey` / `matching` rules (lines 293-318), recording `globalKey` in
       `takenKeys`. Also compute `canonical = \`${safeFs(baseName(item.source)).slice(0, 40)}-${sha8(normalized)}\``.
     - Look up `projectBranch = projectBranchByNorm.get(normalized) || ''`.
     - When `projectBranch` is empty:
       `key = globalKey`, `dir = globalDir`, `otherClones = globalOtherClones`, `branch = item.branch`.
     - When `projectBranch` is non-empty:
       `key = \`${canonical}+${sha8(projectBranch)}\``, `takenKeys.add(key)`, `dir = P.join(pluginsRoot, 'repos', key)`,
       `otherClones = []`, `branch = projectBranch`.
     - Add to `desc` for managed repositories (`!earlier`):
       `globalBranch: item.branch`,
       `projectBranch`,
       `globalDir`,
       `globalLockFile: P.join(storage, 'locks', \`${globalKey}.lock\`)`.
       (For duplicates, `local`, and `drafts`: `globalBranch: ''`, `projectBranch: ''`.)
2. **`mergeCatalogs` (lines 396-408)**:
   - When `desc.projectBranch` is non-empty, include `projectBranch: desc.projectBranch` on the `merged` plugin object
     (omit or leave `undefined` when empty, so existing `mergeCatalogs` deepEqual assertions in unit tests stay
     unchanged!).
3. **`projectRepoEntry(desc, localOrigin)` (lines 556-561)**:
   - Never include `branch`:
     - `desc.kind === 'managed'` -> `clean({ name: desc.name, url: withoutCredentials(desc.url) })`.
     - `desc.kind === 'local'` -> `localOrigin ? clean({ name: desc.name, url: withoutCredentials(localOrigin) }) : null`.
     - Any other `desc.kind` -> `null`.
4. **`withoutProjectRepo(list, name, projectIds)` (lines 574-580)**:
   - Keep entries that carry a project branch override even when no `projectIds` reference `name`:
     `return items.filter((e) => e.name !== name || Boolean(e.branch));`
5. **New `withProjectBranch(list, { name = '', url = '' }, branch, projectIds = [], platform = process.platform)`**:
   - `items = parseProjectRepositories(list).map(clean)`.
   - `targetNorm = normalizeUrl(url, platform)`, `cleanName = str(name)`, `cleanUrl = withoutCredentials(str(url))`,
     `cleanBranch = str(branch)`.
   - Match predicate: `matches = (e) => (cleanName && e.name === cleanName) || normalizeUrl(e.url, platform) === targetNorm`.
   - When `cleanBranch` is non-empty (setting/updating a project branch override):
     - If an entry matches (first match at `idx`): replace `items[idx]` with
       `clean({ name: items[idx].name || cleanName, url: withoutCredentials(items[idx].url) || cleanUrl, branch: cleanBranch })`
       and drop `branch` from any later duplicate matches if present; return the new array.
     - Otherwise return `[...items, clean({ name: cleanName, url: cleanUrl, branch: cleanBranch })]`.
   - When `cleanBranch` is empty (removing a project branch override):
     - Let `usedByIds = (projectIds || []).some((id) => cleanName && repoOfId(id) === cleanName)`.
     - Map/filter `items`: for any non-matching entry keep as is; for a matching entry:
       - if `usedByIds` (or `e.name && (projectIds || []).some((id) => repoOfId(id) === e.name)`), keep it **without
         `branch`** (`clean({ name: e.name || cleanName, url: withoutCredentials(e.url) })`);
       - otherwise drop the entry altogether.
   - Export `withProjectBranch`.

### B. `lib/invite.js`

1. **`inviteTarget(d, { readOrigin } = {})` (lines 116-138)**:
   - Keep kind and `isNetworkGitUrl` validation unchanged.
   - Always return `{ ok: true, url, branch: '' }` (never copy `d.branch` into an invite link).

### C. `lib/materialize.js`

1. **`holderName(plugin, includedIds, hooksDisabled = false)` (lines 207-216)**:
   - Add `const branchMarker = plugin && plugin.projectBranch ? \`\\0branch:${plugin.projectBranch}\` : '';`
   - Hash `${plugin.name}\n${[...includedIds].sort().join('\n')}${marker}${branchMarker}` (unchanged hash when
     `plugin.projectBranch` is absent or `''`).

### D. `lib/treeModel.js`

1. **`branchLine(branch, defaultBranch, onDefault, projectBranch = '')` (lines 440-448)**:
   - When `projectBranch` is non-empty:
     - `onDefault`: `` `Branch: ${branch} (set in this project; team's default branch)` ``
     - `!onDefault && defaultBranch`: `` `Branch: ${branch} (set in this project; team's default branch: ${defaultBranch})` ``
     - `!onDefault && !defaultBranch`: `` `Branch: ${branch} (set in this project)` ``
   - When `projectBranch` is empty: unchanged.
2. **`buildRepoNode(desc, state, children, counts, problems)` (lines 452-516)**:
   - Pass `desc.projectBranch || ''` to `branchLine`.
   - Description prefix (lines 496-498):
     - When `desc.kind === 'managed' && desc.projectBranch`: `parts.unshift(\`${desc.branch} (project)\`)` (even when
       `onDefault` is true, so pinning `main` in a project while your global branch is `wip/x` is visible).
     - Else when `desc.kind === 'managed' && !onDefault`: `parts.unshift(desc.branch)` (unchanged).
   - `contextValue` (line 513):
     - `desc.kind === 'managed'` -> `desc.projectBranch ? 'repo.managed.projectBranch' : 'repo.managed'`
     - `desc.kind === 'drafts'` -> `'repo.drafts'`, else `'repo.local'`.

### E. `extension.js`

1. **Imports & repository discovery**:
   - Import `withProjectBranch` from `./lib/repos`.
   - In `rawRepos()` (lines 259-267), pass `projectRepositories: projectRepositories()` to `listRepos(...)`.
   - Extract `defaultBranchOf(d)`:
     ```js
     function defaultBranchOf(d) {
       if (!isManaged(d)) {
         return '';
       }
       const s = stateOf(d.key);
       if (s.defaultBranch === undefined) {
         const recorded = readState(d.stateFile);
         s.defaultBranch = recorded && typeof recorded.defaultBranch === 'string' ? recorded.defaultBranch : '';
       }
       return s.defaultBranch;
     }
     ```
     Use `defaultBranchOf(d)` in `PluginTree.getChildren()` (replacing lines 2006-2010).
2. **Missing repository `Add repository` omits `branch`**:
   - Line 908 (`checkProjectRepositories`): `addRepositoryEntry({ url: e.url })` (no `branch`).
   - Line 4899 (`teamPlugins.addProjectRepository`): `addRepositoryEntry({ url: node.url })` (no `branch`).
   - (`handleInviteUri` keeps passing `{ url, branch }` from an incoming `cursor://` URI.)
3. **Configuration and workspace-folder listeners (`onDidChangeConfiguration` & `onDidChangeWorkspaceFolders`, lines 5783-5815)**:
   - Extract helper `syncChangedSources()` that compares `now = managedSources()` against `knownSources`:
     ```js
     const now = managedSources();
     const changed =
       now.size !== knownSources.size || [...now].some((entry) => !knownSources.has(entry));
     ```
   - When `e.affectsConfiguration('teamPlugins.repositories') || e.affectsConfiguration('teamPlugins.localRepositories') || e.affectsConfiguration('git.path')`, run the existing `check` + `startWatchers()` + `startTimer()` + `refresh({ sync: true, check })` path unconditionally (as today: `localRepositories` and `git.path` aren't in `managedSources()`).
   - When `e.affectsConfiguration('teamPlugins.projectRepositories')`: if `changed` is true (`managedSources()` differs from `knownSources`), run the same `check` + `knownSources = now` + `startWatchers()` + `startTimer()` + `refresh({ sync: true, check })` path; otherwise call `apply()`.
   - In `onDidChangeWorkspaceFolders`: call `outsideProvider.refresh()`, then if `managedSources()` differs from `knownSources`, run the same `check` + `knownSources = now` + `startWatchers()` + `startTimer()` + `refresh({ sync: true, check })` path; otherwise call `apply()`.
4. **Project branch helpers (`setProjectRepositoryBranch` & `clearProjectBranch`)**:
   - Helper `updateScopeProjectBranch(config, valueKey, target, d, branch)`:
     - Inspect `prevRepos = config.inspect('projectRepositories')?.[valueKey]`.
     - When `branch === ''` and `!Array.isArray(prevRepos)`: return `false` (nothing to clear).
     - `scope = readProjectScope(config, valueKey)`.
     - `next = withProjectBranch(prevRepos, { name: labelOf(d), url: d.url }, branch, [...scope.enabled, ...scope.legacy])`.
     - Compare `JSON.stringify(next) === JSON.stringify(prevRepos || [])`: if equal (and `branch !== '' || !Array.isArray(prevRepos)`), return `false`.
     - `await config.update('projectRepositories', next.length > 0 ? next : undefined, target)` and return `true`.
   - `setProjectRepositoryBranch(folder, d, branch)`:
     - Calls `updateScopeProjectBranch` on `folder` (`workspaceFolderValue`, `ConfigurationTarget.WorkspaceFolder`) with `branch`.
     - Clears any conflicting `branch` on matching entries in every other workspace folder and in `cfg()` (`workspaceValue`, `ConfigurationTarget.Workspace`) by calling `updateScopeProjectBranch(..., d, '')`.
     - Logs `` `${labelOf(d)} now pins branch ${branch} in this project (.vscode/settings.json)` ``.
   - `clearProjectBranch(d, { checkDirty = true } = {})`:
     - When `!d || !d.projectBranch`: `ui.showInformationMessage(\`Team plugins: ${d ? labelOf(d) : 'this repository'} has no project branch override in this window.\`)` and return `false`.
     - When `checkDirty && fs.existsSync(path.join(d.dir, '.git'))`: run `sync.blockingChanges` under `sync.withLock({ lockFile: d.lockFile, repo: d.dir, log }, ...)` (`makeGit(gitPath())`). On throw -> `ui.showErrorMessage(\`Team plugins (${labelOf(d)}): ${err.message}\`)`, return `false`; on `busy` -> `ui.showInformationMessage(BUSY_TEXT)`, return `false`; on `files > 0 || unpushed > 0` -> `warnLocalChanges(d, blocking.files, blocking.unpushed)`, return `false`.
     - Call `updateScopeProjectBranch(..., d, '')` across every workspace folder (`workspaceFolderValue`, `WorkspaceFolder`) and `cfg()` (`workspaceValue`, `Workspace`).
     - Log `` `${labelOf(d)} now uses your global branch in this project (.vscode/settings.json)` `` and return `true`.
5. **New command `teamPlugins.useGlobalBranch` (`useGlobalBranchCommand(arg)`)**:
   - Registered in `registerCommands` next to `teamPlugins.switchBranch`.
   - If `arg` resolves via `repoFromArg(arg)`: use that `d`; else look at `overridden = listConfigured().filter((x) => isManaged(x) && Boolean(x.projectBranch))`: if `overridden.length === 0`, `ui.showInformationMessage('Team plugins: no repository has a project branch override in this window.')` and return; else `d = await pickRepo(arg, { filter: (x) => isManaged(x) && Boolean(x.projectBranch), placeHolder: 'Repository whose project branch override to remove' })`.
   - If `!d`, return; else `await clearProjectBranch(d)`.
6. **`ACTIONS.switchToDefault` (line 545)**:
   - `run: (d) => (d.projectBranch ? clearProjectBranch(d) : setRepositoryBranch(d, ''))`.
7. **`switchBranchCommand(arg)` (lines 2738-2810)**:
   - `d = await pickRepo(arg, { filter: isManaged, placeHolder: 'Repository whose branch to switch' })`; none -> return.
   - `folders = vscode.workspace.workspaceFolders || []`.
   - Determine `scope`:
     - When `folders.length === 0`: `scope = 'global'`.
     - When `folders.length > 0`:
       - Compute `def = defaultBranchOf(d)`.
       - `globalCurrent = d.globalBranch || def || "team's default branch"`.
       - Build scope items:
         1. `{ label: 'Global', description: \`user settings (every local and Remote-SSH window) · currently ${globalCurrent}\`, scope: 'global' }`
         2. `{ label: 'This project', description: \`.vscode/settings.json · ${d.projectBranch ? \`currently ${d.projectBranch}\` : 'uses global branch'}\`, scope: 'project' }`
         3. When `d.projectBranch` is non-empty, append:
            `{ label: '', kind: vscode.QuickPickItemKind.Separator }`,
            `{ label: '$(close) Use global branch', description: \`remove ${d.projectBranch} from .vscode/settings.json\`, scope: 'clear' }`.
       - `chosenScope = await ui.showQuickPick(scopeItems, { title: \`Switch branch: ${labelOf(d)}\`, placeHolder: 'Where should this branch choice apply?', ignoreFocusOut: true })`.
       - If `!chosenScope`, return.
       - If `chosenScope.scope === 'clear'`, `await clearProjectBranch(d)` and return (no network call!).
       - `scope = chosenScope.scope`.
   - When `scope === 'project'`:
     - Pick `folder = folders.length > 1 ? await ui.showWorkspaceFolderPick() : folders[0]`; if `!folder`, return.
     - Query `list = await vscode.window.withProgress(..., () => sync.listRemoteBranches({ run, cwd: storage, repoUrl: d.url }))`; handle `list.kind !== 'reachable'` and `list.branches.length === 0` exactly as today.
     - Build project branch items:
       - If `d.projectBranch`:
         `{ label: '$(close) Use global branch', description: \`remove ${d.projectBranch} from .vscode/settings.json\`, clearProject: true }`,
         `{ label: '', kind: vscode.QuickPickItemKind.Separator }`.
       - If `list.defaultBranch`:
         `{ label: list.defaultBranch, description: \`team's default branch${d.projectBranch === list.defaultBranch ? ' · pinned in this project' : ''}\`, target: list.defaultBranch }`.
       - For each `name` of `list.branches.filter((b) => b !== list.defaultBranch)`:
         `{ label: name, description: d.projectBranch === name ? 'pinned in this project' : '', target: name }`.
     - `picked = await ui.showQuickPick(items, { title: \`Switch branch (this project): ${labelOf(d)}\`, placeHolder: 'Saved in .vscode/settings.json (teamPlugins.projectRepositories): overrides your global branch in this project', ignoreFocusOut: true })`.
     - If `!picked`, return.
     - If `picked.clearProject`, `await clearProjectBranch(d)` and return.
     - If `picked.target === d.projectBranch`, `ui.showInformationMessage(\`Team plugins: ${labelOf(d)} already pins ${picked.label} in this project.\`)` and return.
     - If `d.projectBranch && fs.existsSync(path.join(d.dir, '.git'))`: check `blockingChanges` on `d.dir` under `d.lockFile` (same error/busy/`warnLocalChanges` handling); if dirty, return.
     - `await setProjectRepositoryBranch(folder, d, picked.target)` and return.
   - When `scope === 'global'`:
     - Query `list = await vscode.window.withProgress(..., () => sync.listRemoteBranches(...))`; handle error/empty as today.
     - `followed = d.globalBranch || list.defaultBranch` (note `d.globalBranch`, not `d.branch`, because `d.branch` is `d.projectBranch` when overridden!).
     - Same branch list + `$(add) Create new branch…` and options as today.
     - If `picked.create`:
       - When `d.projectBranch` is set and `!fs.existsSync(path.join(d.globalDir, '.git'))`:
         `ui.showErrorMessage(\`Team plugins: the global clone of ${labelOf(d)} is not synced on this machine yet (this window uses project branch ${d.projectBranch}): click Use global branch first, or create the branch from a window using your global branch.\`)` and return.
       - Pass `{ ...d, dir: d.globalDir, lockFile: d.globalLockFile, branch: d.globalBranch, projectBranch: '' }` to `newBranchFlow(..., { run, list, flushCopies: !d.projectBranch })` (and if `d.projectBranch` was active on `d` and the branch was created, also show the non-blocking info note below!).
       - Return.
     - If `picked.target === d.globalBranch`:
       `ui.showInformationMessage(\`Team plugins: ${labelOf(d)} already follows ${picked.label}${d.projectBranch ? ' globally' : ''}.\`)` and return.
     - Check `blockingChanges` on `globalDir = d.globalDir || d.dir` (with `globalLock = d.globalLockFile || d.lockFile`):
       - `cloned = fs.existsSync(path.join(globalDir, '.git'))`.
       - `onBranch = cloned ? (await run(['rev-parse', '--abbrev-ref', 'HEAD'], globalDir)).stdout : ''`.
       - When `cloned && (picked.target || list.defaultBranch) !== onBranch`: run `blockingChanges` under `withLock({ lockFile: globalLock, repo: globalDir, log }, ...)`. When `files > 0 || unpushed > 0`:
         - If `!d.projectBranch`: `warnLocalChanges(d, blocking.files, blocking.unpushed)` (unchanged).
         - If `d.projectBranch`: `ui.showWarningMessage(\`Team plugins: the global clone of ${labelOf(d)} on ${remoteMachine() || 'this machine'} has local changes (${blocking.files} uncommitted file(s), ${blocking.unpushed} unpushed commit(s)): push or discard them in a window using the global branch before switching.\`)`.
         - Return.
     - If `await setRepositoryBranch(d, picked.target)` and `d.projectBranch`:
       fire-and-forget `ui.showInformationMessage(\`Team plugins: ${labelOf(d)} now follows ${picked.target || list.defaultBranch || 'the default branch'} globally. This project still pins branch ${d.projectBranch} in .vscode/settings.json.\`, 'Use global branch')` -> when `'Use global branch'` is clicked, `clearProjectBranch(d)`.
8. **`newBranchFlow(d, { run, list = null, wantsPage = false, flushCopies = true })` (lines 2815-2948)**:
   - Only run `await flushPartials()` when `flushCopies` is true.
   - When `d.projectBranch` is non-empty (invoked via **Push to a new branch…** / **Open a pull request** on a project-overridden clone):
     - Pick `folder = await pickProjectFolder()` up front; if `!folder`, return.
     - InputBox `prompt`:
       - `carry`: `` `New branch for your local changes to ${labelOf(d)}. They are pushed there, and this project's .vscode/settings.json then pins it (replacing ${d.projectBranch}).` ``
       - `!carry`: `` `New branch for ${labelOf(d)}, created on the server from ${currentName}. This project's .vscode/settings.json then pins it (replacing ${d.projectBranch}).` ``
     - Skip the `withBranch(globalList(cfg(), 'repositories'), ...)` pre-check (lines 2900-2905) when `d.projectBranch` is set (the target is `folder`'s `.vscode/settings.json`, not global `repositories`).
     - On `result.kind === 'created'`: call `await setProjectRepositoryBranch(folder, d, name)` instead of `setRepositoryBranch(d, name)`; for `result.carried` call `reportPushedBranch(result, d, wantsPage, { inProject: true })` (where `inProject: true` says `${labelOf(d)} now pins it in this project (.vscode/settings.json)` instead of `now follows it in every Cursor window`), else `ui.showInformationMessage(\`Team plugins: created branch ${name} from ${result.from}. ${labelOf(d)} now pins it in this project (.vscode/settings.json).\`)`.
   - When `d.projectBranch` is empty: completely unchanged!

### F. `package.json`

1. **`contributes.commands`**: add right after `teamPlugins.switchBranch`:
   `{ "command": "teamPlugins.useGlobalBranch", "title": "Use global branch", "category": "Team Plugins" }`.
2. **`contributes.menus` `view/item/context`** (lines 514-547):
   - Update `repo.managed` `when` rules so managed rows with `.projectBranch` keep all repository commands:
     - `teamPlugins.whatChanged` (515): `view == teamPlugins.plugins && viewItem =~ /^repo\.(managed(\.projectBranch)?|local)$/`
     - `teamPlugins.switchBranch` (525): `view == teamPlugins.plugins && viewItem =~ /^repo\.managed(\.projectBranch)?$/`, `"group": "1_repo@0"`
     - Add `{ "command": "teamPlugins.useGlobalBranch", "when": "view == teamPlugins.plugins && viewItem == repo.managed.projectBranch", "group": "1_repo@1" }`
     - Shift `openRepo`, `copyInviteLink`, `removeRepository` to `1_repo@2`, `1_repo@3`, `1_repo@4`, updating `copyInviteLink` and `removeRepository` to `^repo\.(managed(\.projectBranch)?|local)$` and `newPlugin` to `^repo\.(managed(\.projectBranch)?|local|drafts)$`.
3. **`contributes.configuration` (`teamPlugins.projectRepositories`, around line 183)**:
   - Update the setting's `description` to note that an entry's optional `"branch"` overrides your global branch for that repository in this project.

## Impact

- `lib/repos.js` `projectRepoEntry` test (`test/repos.test.js` 312-320): previously asserted `{ name: 'n', url: 'u', branch: 'dev' }`; now asserts `{ name: 'n', url: 'u' }` without `branch` even when `desc.branch` is `'dev'`.
- `lib/invite.js` `inviteTarget` test (`test/invite.test.js` 192-196): previously asserted `branch: 'dev'`; now asserts `branch: ''` even when `d.branch` is `'dev'`.
- `lib/repos.js` `mergeCatalogs`: only sets `projectBranch` on merged plugins when `desc.projectBranch` is non-empty, so existing `mergeCatalogs` tests are unaffected.
- `lib/materialize.js` `holderName`: unchanged output when `plugin.projectBranch` is absent/`''`, so all existing `materialize.test.js` cases are unaffected.
- `test/live/branches.live.js`: `teamPlugins.switchBranch` now shows the `Global` / `This project` scope quick pick first (fact 3). Update `answer(...)` to reply `'Global'` when `c.items.includes('Global')`, adjust the quick-pick assertion in step 2 (`t.messages('showQuickPick')[0]` is `['Global', 'This project']` and `[1]` is the branch list), and add the new steps for per-project branch override, `Enable in this project` omitting `branch`, `Use global branch`, and deleted project branch recovery.
- `test/live/invite-link.live.js`: add a step verifying `teamPlugins.copyInviteLink` omits `&branch=` when following a non-default branch.

## Not handled

- Overriding `teamPlugins.localRepositories` per project (`localRepositories` are user-owned checkouts on disk).
- Loading two different branches of one repository simultaneously in two folders of a single multi-root window (the first matching `projectRepositories` entry with a `branch` wins for the window; switching a folder's branch clears conflicting `branch` entries in the other folders of that workspace).
- Automatically deleting unused `<canonical>+<sha8>` project-branch clones from `repos/` when an override is removed (fact 6; documented in `docs/development.md` alongside removed repositories' clones).

## Tests

`test/repos.test.js`:
1. `projectRepoEntry`: `{ kind: 'managed', name: 'n', url: 'u', branch: 'dev' }` -> `{ name: 'n', url: 'u' }` (`!('branch' in entry)`); `drafts` -> `null`; credential stripping cases still pass.
2. `withoutProjectRepo`: keeps `{ name: 'a', url: 'u', branch: 'stable' }` when `projectIds` no longer uses `'a'`, while still removing `{ name: 'a', url: 'u' }` without `branch`.
3. `withProjectBranch`:
   - adds `{ name: 'a', url: 'https://h/a.git', branch: 'stable' }` (stripping URL credentials) when absent;
   - updates `branch` in place on a matching entry (matched by `name` or `normalizeUrl(url)`, string entries included);
   - clearing `branch` (`''`) while `projectIds` has `'a:p'` keeps `{ name: 'a', url: 'https://h/a.git' }` without `branch`;
   - clearing `branch` (`''`) when `projectIds` has no `'a:*'` removes the entry completely.
4. `listRepos` with `projectRepositories`:
   - without a `branch` in `projectRepositories`, `desc.key` is canonical, `desc.branch` is global, `desc.projectBranch` is `''`;
   - with `{ url: 'git@github.com:org/plugins.git', branch: 'stable' }` matching `https://github.com/org/plugins.git` (global `branch: 'wip/me'`), `desc.branch` is `'stable'`, `desc.globalBranch` is `'wip/me'`, `desc.projectBranch` is `'stable'`, `desc.key` is `<canonical>+<sha8('stable')>`, `desc.globalDir` is `<pluginsRoot>/repos/<canonical>`, `desc.otherClones` is `undefined`;
   - an existing `<canonical>+<sha8>` directory in `existingClones` is ignored when resolving the global clone (neither reused as the global key nor reported in `otherClones`);
   - when two `projectRepositories` entries match the same URL with non-empty branches, the first wins;
   - `mergeCatalogs` sets `plugin.projectBranch = 'stable'` when `desc.projectBranch` is `'stable'` and omits it when empty.

`test/invite.test.js`:
1. `inviteTarget`: managed repository with `branch: 'dev'` returns `{ ok: true, url: 'https://github.com/org/team.git', branch: '' }`; `buildInviteLink` with that target contains no `branch=`. (`buildInviteLink` and `parseInviteUri` explicit-branch tests remain unchanged.)

`test/materialize.test.js`:
1. `holderName`: `holderName({ ...plugin, projectBranch: 'stable' }, ids)` differs from `holderName(plugin, ids)` and from `holderName({ ...plugin, projectBranch: 'beta' }, ids)`; `holderName({ ...plugin, projectBranch: '' }, ids)` equals `holderName(plugin, ids)`.

`test/treeModel.test.js`:
1. `buildRepoNode` with `projectBranch: 'stable'`, `branch: 'stable'`, `defaultBranch: 'main'`, `lastResult: { kind: 'upToDate' }`:
   - `description` is `'stable (project) · up to date'`;
   - `contextValue` is `'repo.managed.projectBranch'`;
   - tooltip branch line is `"Branch: stable (set in this project; team's default branch: main)"`.
2. `buildRepoNode` with `projectBranch: 'main'`, `branch: 'main'`, `defaultBranch: 'main'`:
   - `description` is `'main (project) · up to date'` (still shown when pinning the default branch over a global branch);
   - tooltip branch line is `"Branch: main (set in this project; team's default branch)"`.
3. `buildRepoNode` with `projectBranch: 'stable'`, `branch: 'stable'`, `defaultBranch` unknown:
   - tooltip branch line is `'Branch: stable (set in this project)'`.

`test/live/branches.live.js`:
- Update existing `Switch branch` calls for the `Global` / `This project` scope quick pick.
- Add steps after the global branch steps:
  1. Switch global to `stable`, run `teamPlugins.enableInProject` on `team-test:docs`: `.vscode/settings.json` gets `teamPlugins.projectRepositories: [{ name: 'team-test', url: bare }]` **without** `branch`, with zero quick picks shown; global stays on `stable`.
  2. Switch `Global` back to `main`, then run `teamPlugins.switchBranch` -> `This project` -> `stable`:
     - `.vscode/settings.json` has `teamPlugins.projectRepositories: [{ name: 'team-test', url: bare, branch: 'stable' }]` while global `teamPlugins.repositories` stays `[{ url: bare }]`;
     - a separate clone `<canonical>+...` is created and checked out on `stable` while the global clone stays on `main`;
     - the repository row has `contextValue === 'repo.managed.projectBranch'`, `description` starting with `'stable (project) · '`, and tooltip containing `"Branch: stable (set in this project; team's default branch: main)"`.
  3. Run `teamPlugins.useProjectDefault` on `team-test:docs`: `projectEnabled` is removed, while `projectRepositories` **keeps** `{ name: 'team-test', url: bare, branch: 'stable' }`!
  4. Run `teamPlugins.useGlobalBranch` on `{ repo: projectKey }`: `projectRepositories` is removed altogether from `.vscode/settings.json`, and the repository row returns to the global clone (`contextValue === 'repo.managed'`, `main`).
  5. Set `teamPlugins.projectRepositories: [{ name: 'team-test', url: bare, branch: 'missing-proj' }]` in `.vscode/settings.json`, wait for the `branch missing-proj not found` error and answer `'Switch to default branch'`: `projectRepositories` is cleared in `.vscode/settings.json` and the window returns cleanly to `main`.

`test/live/invite-link.live.js`:
- Create a `stable` branch on `team.git` in `setup`. Add a step switching `team-test` to `stable`, running `teamPlugins.copyInviteLink`, and asserting zero quick picks and no `branch=` in the copied `cursor://` URL, then switching back to default before later steps if needed (or placing the step cleanly after the existing `team-test` step).

## Keep in step

- `README.md`:
  - Under **Invite link** (around line 63): note that copied invite links always point to the team's default branch.
  - Under **Per-project enable and disable** (around lines 124-146): note that **Enable in this project** records `{ "name", "url" }` in `teamPlugins.projectRepositories` without a branch, and that setting `"branch"` on an entry in `teamPlugins.projectRepositories` (or choosing **This project** in **Switch branch…**) pins that branch for this project only, overriding your global branch (**Use global branch** removes the override).
  - Under **Switch branch…** (around lines 215-230) and the **Settings** table (`teamPlugins.projectRepositories`, line 323): mention the `Global` vs. `This project` choice when a folder is open and **Use global branch**.
  - Check that no relative links are introduced (`package.test.js` enforces `http`/`https`/`mailto` only).
- `docs/development.md`:
  - Update line 151 (remove "project settings and invite links on a non-default branch" from Switch branch's Not handled) and lines 301-307 (Projects: **Enable in this project** records `{ name, url }` without `branch`; an optional `branch` in `projectRepositories` overrides the global branch for this window using isolated clone `<canonical>+<sha8(projectBranch)>` and `holderName` branch marker; **Add repository** on a missing project repository adds `{ url }` without `branch` to global `repositories`; **Use global branch** removes the override while leaving the clone on disk).
  - Under **Known limits (details)** (around line 840): note that two folders of one multi-root window cannot follow two branches of the same repository at once (first matching `projectRepositories` `branch` wins), and unused `<canonical>+<sha8>` clones stay in `repos/` on disk.
- `docs/code-shape.md`:
  - Add one bullet explaining why a project branch override uses clone key `<canonical>+<sha8(projectBranch)>` (`+` never emitted by `safeFs`, ignored by `existingClones`) and adds `\0branch:<projectBranch>` to `holderName` (so windows on global vs. project branches neither ping-pong one checkout nor cross-contaminate through two-way `syncCopy`).
- `AGENTS.md`:
  - Add `withProjectBranch` to the `repos` export list in Layout (around line 35). Keep `AGENTS.md` well under 24,000 bytes.
- `package.json`:
  - Command `teamPlugins.useGlobalBranch`, updated `view/item/context` rules, and `teamPlugins.projectRepositories` description (section F). Version stays `1.0.8`.

## Commands

```
node --check extension.js
node scripts/test.js
python scripts/live_check_test.py
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js branches invite-link project-overrides
node scripts/live-test.js
```

(`scripts/live-test.js` may be run without asking: isolated profile, nothing installed.)

## Hand checks

Run alone by the user in step 7, in their own Cursor with the installed build (template
`.claude/hand-check-template.md`). Covers the look and menus in a real Cursor window; the live scenarios check the full
mechanics.

Setup (done before the user starts):
- Package and install the build in the user's Cursor (`python scripts/live_check.py install`), `settings backup`.
- Fixture: `node scripts/make-test-repo.js <scratchpad>/team-plugins.git`, plus branches `stable` and `wip/demo` at
  `main` (`git --git-dir=<scratchpad>/team-plugins.git branch stable main` and `branch wip/demo main`), plus an empty
  project folder `<scratchpad>/proj-a`; `teamPlugins.repositories` set to `[{ "url": "<fixture>", "branch": "wip/demo" }]`,
  `teamPlugins.enabled` set to `["team-test:review"]`.

**Ready for you**: open `<scratchpad>/proj-a` in Cursor (`Ctrl+R` or `File > Open Folder`), press `Ctrl+Shift+P`, run
`Developer: Reload Window`, then open the Team Plugins view.

Test 1: Enable in this project omits your personal branch, and Switch branch pins a project branch
Window: `<scratchpad>/proj-a`
1. Expand `team-test`, right-click `docs`, and pick `Enable in this project`.
2. Right-click the `team-test` repository row and pick `Switch branch…`.
3. Read the first picker, pick `This project`, then pick `stable`.
4. Hover the `team-test` row and right-click it to inspect its menu.

Expected:
- 👁 Step 1 enables `docs` in this project immediately with **no** branch picker.
- 👁 Step 2's first picker offers `Global` (showing `wip/demo`) and `This project` (showing `uses global branch`).
- 👁 After picking `stable`, the `team-test` row reads `stable (project) · up to date`, its tooltip says
  `Branch: stable (set in this project; team's default branch: main)`, and right-clicking it shows `Use global branch`
  right below `Switch branch…`.
- 📋 `<scratchpad>/proj-a/.vscode/settings.json` has `"teamPlugins.projectRepositories": [{ "name": "team-test", "url": "<fixture>", "branch": "stable" }]`, while global `teamPlugins.repositories` still has `"branch": "wip/demo"`, and two separate clones exist on disk (`wip/demo` and `stable`).

Test 2: Removing the project branch override (`Use global branch`)
Window: `<scratchpad>/proj-a`
1. Right-click the `team-test` row and pick `Use global branch`.
2. Hover the `team-test` row.

Expected:
- 👁 With no network wait, the row switches back to `wip/demo · up to date`, its tooltip says
  `Branch: wip/demo (team's default branch: main)`, and `Use global branch` is gone from its right-click menu.
- 📋 `<scratchpad>/proj-a/.vscode/settings.json` keeps `"teamPlugins.projectRepositories": [{ "name": "team-test", "url": "<fixture>" }]` **without** `"branch"` (because `docs` is still enabled in `proj-a`).

Cleanup: `settings diff` (only `teamPlugins.repositories` and `teamPlugins.enabled`), `settings restore`,
`settings diff` (no difference), `<scratchpad>/team-plugins.git` and `<scratchpad>/proj-a` removed. The installed build
stays.

## Changes after review

- `setProjectRepositoryBranch` and `clearProjectBranch` (`extension.js`): guard `ConfigurationTarget.Workspace` clears
  with `if (vscode.workspace.workspaceFile)`. In a single-folder workspace (`workspaceFile === undefined`),
  `ConfigurationTarget.Workspace` targets the same `.vscode/settings.json` as `ConfigurationTarget.WorkspaceFolder`, so
  an unconditional `Workspace` clear erased the folder write (caught by `implementer` in `branches.live.js`).
- `withProjectBranch` (`lib/repos.js`, tested in `test/repos.test.js`): when an entry matches by `name` alone with a
  stale `url` whose `normalizeUrl` differs from the repository's, update `url` to the repository's cleaned URL so
  `listRepos` (keyed by `normalizeUrl`) applies the override.
- `defaultBranchOf` (`extension.js`) and `listRepos` (`lib/repos.js`): include `globalStateFile` on managed descriptors
  and fall back to it when a newly created project-branch clone has no state file yet.
- `switchBranchCommand` / `newBranchFlow` (`extension.js`): pass `stillPinnedInProject` when `Create new branch…` runs on
  `Global` while a project branch override is active, combining the created and project-still-pinned notices into one
  message instead of two back-to-back popups.

## Don't

- No commit, no push, no branch change. Don't edit `.requests/42-non-default-branch-guards.md` or this plan.
- Don't change files outside those named here without reporting it.
- Don't run `cursor --install-extension` or launch the user's Cursor; `scripts/live-test.js` is fine.
- No dependency, no TypeScript, no bundler; nothing under `lib/` or `scripts/` may require `vscode`.
- Edit with the Edit tool, not `sed -i` (CRLF working copies).
- Fix every Biome lint warning (`biome lint --error-on-warnings extension.js lib scripts test` fails on warnings).
