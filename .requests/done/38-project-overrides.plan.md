# Plan: 38. Per-project enable and disable

## Context
- Repo: `cursor-team-plugins`
- Request: `38-project-overrides.md`
- Workflow notes: `.claude/implement.md`
- Version: `1.0.4` (unchanged on the request branch; bumped on release from `main`)
- Files and functions involved:
  - `lib/selection.js`: `effective` (L11–49), `addToProject` (L110–134), `removeFromProject` (L136–161), `desiredRegistrations` (L163–175), exports (L177)
  - `lib/treeModel.js`: `PROJECT_LINES` (L8–11), `buildTree` (L56–176), `itemDecoration` (L413–433)
  - `extension.js`: `projectList` / `projectRepositories` (L327–348), `doApply` (L752–804), `checkProjectRepositories` (L874–899), `updateStatus` (L1690), `updateProjectStates` / `projectDecorations` (L1730–1771), `OutsideProvider.refresh` (L1831), `PluginTree.getChildren` (L1980–2005), `onCheckboxChange` (L2090–2115), `addToProjectCommand` / `removeFromProjectCommand` (L2119–2190), `enableNew` (L2622–2640), `registerCommands` (L4492–4493), `onDidChangeConfiguration` (L5426–5433)
  - `package.json`: `contributes.configuration.properties` (L101–132), `contributes.colors` (L156–166), `contributes.commands` (L244–254), `contributes.menus.view/item/context` (L420–428, L474–478), `contributes.menus.commandPalette` (L556–564)
  - `scripts/make-demo.js`: demo workspace settings (L265)
  - Tests: `test/selection.test.js`, `test/treeModel.test.js`, `test/hooks.test.js`, `test/live/project-overrides.live.js`
  - Docs: `README.md`, `docs/development.md`, `docs/code-shape.md`, `AGENTS.md`

## Measured facts (don't measure them again)
- `FileDecoration` badges accept at most 2 characters (`docs/code-shape.md`, verified by `test/treeModel.test.js` L440–445).
- Tree checkboxes have only two states (`Unchecked`/`Checked`); partial plugins stay unticked with a `pie-chart` icon (`docs/code-shape.md` L133–134).
- A selected row in the focused view loses its foreground colour due to Cursor's stylesheet (`.monaco-list:focus .selected .monaco-icon-label { color: inherit !important }`); this is expected (`docs/code-shape.md` L136–138).
- In `test/live/`, `t.find(id)` returns the snapshot (`id`, `label`, `description`, `tooltip`, `icon`, `checked`, `contextValue`, `children`) with no `kind` or `key`: commands that take a node are called with `{ kind, key }` built by hand (`.claude/implement.md` L169–171).
- `scripts/live-test.js` writes `s.workspaceSettings` to `<ws>/.vscode/settings.json` before launch (`scripts/live-test.js` L114–117).
- `vscode.workspace.getConfiguration(SECTION, folder.uri).inspect(key)` returns `workspaceFolderValue` and `cfg().inspect(key)` returns `workspaceValue`; `normalizeIds` deduplicates and sorts, and runs `followRenames` (`lib/repos.js` L456–470).

## Design

### 1. Settings (`package.json`)
- Add `teamPlugins.projectEnabled`:
  - `type: "array"`, `items: { type: "string" }`, `default: []`, `scope: "resource"`
  - `description`: `"Plugins or single items (`<repository>:<plugin>`, ...) enabled in this project (commit `.vscode/settings.json`). Read from workspace and folder settings only."`
- Add `teamPlugins.projectDisabled`:
  - `type: "array"`, `items: { type: "string" }`, `default: []`, `scope: "resource"`
  - `description`: `"Plugins or single items (`<repository>:<plugin>`, ...) disabled in this project even if enabled globally (commit `.vscode/settings.json`). Read from workspace and folder settings only."`
- Deprecate `teamPlugins.projectPlugins`:
  - Keep `scope: "resource"`, `default: []`.
  - Add `"deprecationMessage": "Replaced by teamPlugins.projectEnabled (still read alongside it)."`
- Update `teamPlugins.projectRepositories` description to reference `teamPlugins.projectEnabled` and `"Enable in this project"`.
- Add theme colour `teamPlugins.projectDisabledItemForeground`:
  - `description`: `"Colour of the plugins and items that the project disables (teamPlugins.projectDisabled) in the Team Plugins view."`
  - `defaults`: `{ dark: "disabledForeground", light: "disabledForeground", highContrast: "disabledForeground", highContrastLight: "disabledForeground" }`
- Update `teamPlugins.projectItemForeground` description to reference `teamPlugins.projectEnabled`.

### 2. Selection model (`lib/selection.js`)
#### `effective(catalog, user, project)`
Accept `project` as either `{ enabled?: string[], disabled?: string[] }` or a legacy `string[]` (treated as `{ enabled: project, disabled: [] }`).

For each `plugin` in `catalog.plugins`, let `name = plugin.name`, `ids = childIds(plugin)`, `hooks = `${name}/hooks``:
- Sets: `uEnabled = new Set(user.enabled || [])`, `uExcluded = new Set(user.excluded || [])`, `pEnabled = new Set(proj.enabled || [])`, `pDisabled = new Set(proj.disabled || [])`.
- Helper `itemProjectState(id)` (specificity: item > plugin; at same specificity: disable > enable):
  1. `pDisabled.has(id)` -> `'disabled'`
  2. `pEnabled.has(id)` -> `'enabled'`
  3. `pDisabled.has(name)` -> `'disabled'`
  4. `pEnabled.has(name)` -> `'enabled'`
  5. else -> `null`
- `hooksState = itemProjectState(hooks)`:
  - `hooksDisabled`:
    - if `hooksState === 'disabled'` -> `true`
    - else if `hooksState === 'enabled'` -> `false`
    - else -> `uExcluded.has(hooks) && (uEnabled.has(name) || !uEnabled.has(hooks))`
- Leaf plugin (`ids.length === 0`):
  - `projectDisabled = pDisabled.has(name)`
  - `projectPlugin = !projectDisabled && pEnabled.has(name)`
  - `active = projectDisabled ? false : projectPlugin ? true : uEnabled.has(name)`
  - Entry:
    ```js
    {
      active,
      full: active,
      included: new Set(),
      fromProject: projectPlugin ? new Set([name]) : new Set(),
      disabledByProject: projectDisabled ? new Set([name]) : new Set(),
      projectPlugin,
      projectDisabled,
      hooksDisabled,
    }
    ```
- Plugin with children (`ids.length > 0`):
  - For each `i` of `ids`:
    - `st = itemProjectState(i)`
    - If `st === 'disabled'`: add `i` to `disabledByProject`; NOT in `included`.
    - Else if `st === 'enabled'`: add `i` to `fromProject` and `included`.
    - Else: if `(uEnabled.has(name) ? !uExcluded.has(i) : uEnabled.has(i))`, add `i` to `included`.
  - `projectDisabled = pDisabled.has(name) && fromProject.size === 0` (or `disabledByProject.size === ids.length` — wait: keep `projectDisabled = pDisabled.has(name)` and `projectPlugin = !pDisabled.has(name) && pEnabled.has(name)` so callers can see whole-plugin overrides directly, while `fromProject` and `disabledByProject` hold the exact per-child sets!).
  - `active = included.size > 0`, `full = active && included.size === ids.length`.
  - Entry: `{ active, full, included, fromProject, disabledByProject, projectPlugin, projectDisabled, hooksDisabled }`.

#### Project edit helpers (`lib/selection.js`)
Keep existing `addToProject` and `removeFromProject` (still exported and used by tests), and add three pure helpers operating on `{ enabled, legacy, disabled }` (all arrays of normalized IDs, returning `{ enabled, legacy, disabled }` each `uniqSorted`):

1. `enableInProject(catalog, state, id)`:
   - `enabled = new Set(state.enabled || [])`, `legacy = new Set(state.legacy || [])`, `disabled = new Set(state.disabled || [])`.
   - `owner = findOwner(catalog, id)`.
   - If `!owner`: `enabled.add(id); disabled.delete(id); legacy.delete(id)`.
   - Else with `{ plugin, child } = owner`, `P = plugin.name`, `ids = childIds(plugin)`, `allChildren = [...ids, `${P}/hooks`]`:
     - If `child === null` (whole plugin):
       - `enabled.add(P)`
       - Delete `P` and every `i` in `allChildren` from `disabled` and `legacy`; delete every `i` in `allChildren` from `enabled`.
     - Else (single item `child`):
       - `disabled.delete(child)` (do NOT expand `P` if `P` is in `disabled`, so whole-plugin disable + single-item enable stays compact)
       - `legacy.delete(child)`
       - If `!enabled.has(P) && !legacy.has(P)`: `enabled.add(child)`
       - If `ids.length > 0 && ids.every((i) => enabled.has(i) || legacy.has(i))` (note: if `legacy.has(P)` was true, `enabled` didn't add `child`, only `disabled.delete(child)` ran; if `enabled.has(P)` was true, only `disabled.delete(child)` ran):
         - Collapse to `P`: delete every `i` in `allChildren` from `enabled`, `legacy`, `disabled`; delete `P` from `disabled`, `legacy`; `enabled.add(P)`.

2. `disableInProject(catalog, state, id)`:
   - Symmetric to `enableInProject`:
   - If `!owner`: `disabled.add(id); enabled.delete(id); legacy.delete(id)`.
   - Else:
     - If `child === null` (whole plugin):
       - `disabled.add(P)`
       - Delete `P` and every `i` in `allChildren` from `enabled` and `legacy`; delete every `i` in `allChildren` from `disabled`.
     - Else (single item `child`):
       - `enabled.delete(child)` and `legacy.delete(child)` (do NOT expand `P` if `P` is in `enabled`/`legacy`, so whole-plugin enable + single-item disable stays compact)
       - If `!disabled.has(P)`: `disabled.add(child)`
       - If `ids.length > 0 && ids.every((i) => disabled.has(i))`:
         - Collapse to `P`: delete every `i` in `allChildren` from `disabled`, `enabled`, `legacy`; delete `P` from `enabled`, `legacy`; `disabled.add(P)`.

3. `resetProjectOverride(catalog, state, id)`:
   - Clears `id` from `enabled`, `legacy`, and `disabled` so it falls back to global default:
   - If `!owner`: delete `id` from `enabled`, `legacy`, `disabled`.
   - Else:
     - If `child === null` (whole plugin):
       - Delete `P` and every `i` in `allChildren` from `enabled`, `legacy`, `disabled`.
     - Else (single item `child`):
       - For `disabled`: if `disabled.has(P)`, delete `P` and add every `i` of `ids` where `i !== child`; else delete `child`.
       - For `enabled` / `legacy`:
         - If `legacy.has(P)`: delete `P` from `legacy`, and add every `i` of `ids` where `i !== child` to `enabled` (migrates expanded remainder out of deprecated `projectPlugins`).
         - Else: `legacy.delete(child)`.
         - If `enabled.has(P)`: delete `P` from `enabled`, and add every `i` of `ids` where `i !== child` to `enabled`.
         - Else: `enabled.delete(child)`.

4. Also export `removeProjectEnabled(catalog, state, id)` (for checkbox untick: removes `id` from `enabled` and `legacy` using the same expansion rule as `resetProjectOverride`, leaving `disabled` untouched) and `removeProjectDisabled(catalog, list, id)` (which is `removeFromProject(catalog, list, id)` — also clears `${P}/hooks` when `child === null`). Update `removeFromProject` so when `child === null` it also deletes `${plugin.name}/hooks`.

Export `{ effective, toggle, addToProject, removeFromProject, enableInProject, disableInProject, resetProjectOverride, removeProjectEnabled, desiredRegistrations }` from `lib/selection.js`.

### 3. Tree model & decorations (`lib/treeModel.js`)
#### `PROJECT_LINES`
```js
const PROJECT_LINES = {
  all: 'Enabled in this project (.vscode/settings.json)',
  some: 'Partly enabled in this project (.vscode/settings.json)',
  disabled: 'Disabled in this project (.vscode/settings.json)',
  someDisabled: 'Partly disabled in this project (.vscode/settings.json)',
  mixed: 'Overridden in this project (.vscode/settings.json)',
};
```
#### `buildTree(catalog, eff, project, { draft = false, updates = null } = {})`
Accept `project` as `{ enabled?: string[], disabled?: string[] }` or legacy `string[]`.
For each plugin:
- `disabledByProject = e.disabledByProject || new Set()`
- `fromProject = e.fromProject || new Set()`
- Determine plugin `projectState`:
  - If `plugin.children.length === 0`:
    - `disabledByProject.size > 0` -> `'disabled'`
    - else if `fromProject.size > 0` -> `'all'`
    - else -> `null`
  - Else (`plugin.children.length > 0`):
    - `hasEnabled = fromProject.size > 0`, `hasDisabled = disabledByProject.size > 0`
    - If `hasEnabled && hasDisabled` -> `'mixed'`
    - Else if `hasDisabled`: `disabledByProject.size === plugin.children.length` ? `'disabled'` : `'someDisabled'`
    - Else if `hasEnabled`: `[...e.included].every((id) => fromProject.has(id))` ? `'all'` : `'some'`
    - Else -> `null`
- Plugin `parts` (description):
  - When `projectState === 'disabled'`, push `'disabled in this project'` (after version, before marks/problems).
- Plugin `contextValue` (when `!draft`):
  - `allEnabled = plugin.children.length === 0 ? fromProject.size > 0 : fromProject.size === plugin.children.length`
  - `allDisabled = plugin.children.length === 0 ? disabledByProject.size > 0 : disabledByProject.size === plugin.children.length`
  - `anyOverride = fromProject.size > 0 || disabledByProject.size > 0 || pEnabled.has(plugin.name) || pDisabled.has(plugin.name) || plugin.children.some((c) => pEnabled.has(c.id) || pDisabled.has(c.id))`
  - If `allEnabled && disabledByProject.size === 0` -> `'plugin.projectEnabled'`
  - Else if `allDisabled && fromProject.size === 0` -> `'plugin.projectDisabled'`
  - Else if `anyOverride` -> `'plugin.projectMixed'`
  - Else -> `'plugin'`
- Child item `childProject`:
  - `disabledByProject.has(c.id)` -> `'disabled'`
  - else if `fromProject.has(c.id)` -> `'all'`
  - else -> `null`
- Child item `description`:
  - Append ` · disabled in this project` when `childProject === 'disabled'` (after `always`, before `mark` and `problems`).
- Child item `contextValue` (when `!draft`):
  - `childProject === 'all'` -> `${context}.projectEnabled`
  - `childProject === 'disabled'` -> `${context}.projectDisabled`
  - else -> `context`

#### `itemDecoration(project, mark)`
- `project` is `'all' | 'some' | 'disabled' | 'someDisabled' | 'mixed' | null`; `mark` is `'new' | 'updated' | null`.
- Badge (always ≤ 2 characters):
  - `markChar = mark === 'new' ? 'N' : mark === 'updated' ? 'M' : ''`
  - If `project === 'disabled' || project === 'someDisabled'`:
    - `badge = markChar ? '-' + markChar : 'P-'` (`P-`, `-N`, `-M`)
  - Else if `project` (`'all' | 'some' | 'mixed'`):
    - `badge = 'P' + markChar` (`P`, `PN`, `PM`)
  - Else:
    - `badge = markChar` (`N`, `M`)
- Tooltip prefix:
  - `'all'`: `'Enabled in this project'`
  - `'some'`: `'Partly enabled in this project'`
  - `'disabled'`: `'Disabled in this project'`
  - `'someDisabled'`: `'Partly disabled in this project'`
  - `'mixed'`: `'Overridden in this project'`
- Colour:
  - `mark === 'new'` -> `'teamPlugins.newItemForeground'`
  - `mark === 'updated'` -> `'teamPlugins.updatedItemForeground'`
  - `project === 'all'` -> `'teamPlugins.projectItemForeground'`
  - `project === 'disabled'` -> `'teamPlugins.projectDisabledItemForeground'`
  - else -> `null`

### 4. Commands, menus, and settings wiring (`extension.js`, `package.json`)
- Commands in `package.json` (all hidden from `commandPalette` with `"when": "false"`):
  - `teamPlugins.enableInProject` — `"Enable in this project"`
  - `teamPlugins.disableInProject` — `"Disable in this project"`
  - `teamPlugins.useProjectDefault` — `"Use default"`
- `view/item/context` in `package.json`:
  - `teamPlugins.enableInProject`: `"when": "view == teamPlugins.plugins && viewItem =~ /^(plugin|child|hooks)(\\.projectDisabled|\\.projectMixed)?$/"`
  - `teamPlugins.disableInProject`: `"when": "view == teamPlugins.plugins && viewItem =~ /^(plugin|child|hooks)(\\.projectEnabled|\\.projectMixed)?$/"`
  - `teamPlugins.useProjectDefault`: `"when": "view == teamPlugins.plugins && viewItem =~ /\\.project(Enabled|Disabled|Mixed)$/"`
  - `teamPlugins.showChanges`: `"when": "view == teamPlugins.plugins && viewItem =~ /^child(\\.project(Enabled|Disabled))?$/"`
- `extension.js`:
  - Extract `projectSettingValues(key)` reading `cfg().inspect(key).workspaceValue` and each workspace folder's `workspaceFolderValue`.
  - Replace `projectList()` with `projectOverrides()` returning `{ enabled: normalizeIds(catalog, [...projectSettingValues('projectEnabled'), ...projectSettingValues('projectPlugins')]), disabled: normalizeIds(catalog, projectSettingValues('projectDisabled')) }`.
  - `checkProjectRepositories(project.enabled)` (only enabled IDs, never `project.disabled`).
  - Helper `writeProjectScope(config, target, before, after, repoName, { addRepo })`:
    - Updates `projectEnabled`, `projectPlugins` (writing `undefined` when it becomes empty if it was previously an array), and `projectDisabled` only when each changed.
    - For `projectEnabled` / `projectDisabled`, if the list was not previously set and stays empty, skip writing; if it becomes empty after previously being an array, write `undefined` (removes the empty array cleanly from `.vscode/settings.json`).
    - If `addRepo`: adds `projectRepoEntry` via `withProjectRepo` (same as `addToProjectCommand` today).
    - Else if `enabled` or `legacy` changed: cleans `projectRepositories` via `withoutProjectRepo(current, repoName, [...after.enabled, ...after.legacy])` (writing `undefined` if it becomes empty? Keep `nextRepos` or `nextRepos.length ? nextRepos : undefined` — writing `nextRepos.length ? nextRepos : undefined` keeps `.vscode/settings.json` tidy).
  - `enableInProjectCommand(node)` and `disableInProjectCommand(node)`: pick folder (error if no folder open, `showWorkspaceFolderPick` if > 1), read that folder's `workspaceFolderValue` for `projectEnabled`/`projectPlugins`/`projectDisabled` (normalized with `normalizeIds`), apply `selection.enableInProject` / `selection.disableInProject`, write back (`addRepo: true` for enable, `addRepo: false` for disable).
  - `useProjectDefaultCommand(node)`: iterate every folder (`workspaceFolderValue`) and workspace (`workspaceValue`), read and normalize any arrays present, apply `selection.resetProjectOverride`, write back any changed keys (`addRepo: false`).
  - `onCheckboxChange(e)`:
    - Toggle global `enabled`/`excluded` as today.
    - For each `unchecked` node: iterate every folder + workspace scope and apply `selection.removeProjectEnabled`, writing changed `projectEnabled`/`projectPlugins` and cleaning `projectRepositories`.
    - For each `checked` node: iterate every folder + workspace scope and remove `node.key` from `projectDisabled` via `selection.removeFromProject`, writing if changed.
  - `onDidChangeConfiguration`: add `e.affectsConfiguration('teamPlugins.projectEnabled')` and `e.affectsConfiguration('teamPlugins.projectDisabled')` to the `apply()` branch.

## Impact
- `extension.js` callers of `projectList()` (L752 `doApply`, L1111 `registerAll`/apply helper, L1690 `updateStatus`, L1831 `outsideProvider`, L1980 `PluginTree.getChildren`, L2629 `enableNew`): update all to `projectOverrides()`. `checkProjectRepositories` receives `project.enabled`.
- `extension.js` `registerCommands`: replace `teamPlugins.addToProject` / `teamPlugins.removeFromProject` with `teamPlugins.enableInProject`, `teamPlugins.disableInProject`, `teamPlugins.useProjectDefault`.
- `test/treeModel.test.js`: existing assertions on `contextValue` (`plugin.project`, `child.project`), `PROJECT_LINES` (`Enabled by this project` -> `Enabled in this project`), and `itemDecoration` tooltips (`Enabled by this project` -> `Enabled in this project`) must be updated to the new strings/context values.
- `test/hooks.test.js`: keeps working (passes array to `effective` and calls `addToProject`/`removeFromProject`), plus add project-disable hooks coverage.
- `test/live/selection.live.js`: unaffected (only uses checkboxes and global settings).

## Not handled
- View-level scope toggle (`Default` / `This project`) for checkboxes (out of scope per request; noted in `README.md` / `docs/development.md`).
- Separate personal vs. shared project storage (`workspaceState` or `.cursor/`): `.vscode/settings.json` serves both.

## Tests
1. `test/selection.test.js`:
   - `effective` with `{ enabled, disabled }`:
     - Global whole plugin + project disables whole plugin -> `active: false`, `disabledByProject` has all children.
     - Global whole plugin + project disables one skill -> `active: true`, `full: false`, `included` has the other items, `disabledByProject` has that skill.
     - Project disables whole plugin + project enables one skill -> `active: true`, `full: false`, `included` has only that skill, `fromProject` has that skill, `disabledByProject` has the other items.
     - Project enables whole plugin + project disables one skill -> `active: true`, `full: false`, `included` has all except that skill.
     - Same item in both `project.enabled` and `project.disabled` -> disabled wins.
     - Same plugin in both `project.enabled` and `project.disabled` -> disabled wins.
     - Leaf plugin (`P3`): global enabled + project disabled -> `active: false`, `disabledByProject: {'P3'}`; project enabled + project disabled -> `active: false`.
     - `desiredRegistrations`: globally enabled plugin with one skill in `projectDisabled` registers a filtered copy; globally enabled plugin in `projectDisabled` is omitted from `desired`.
   - `enableInProject`, `disableInProject`, `resetProjectOverride`, `removeProjectEnabled`:
     - Enable whole plugin clears plugin + children + hooks from `disabled` and `legacy`.
     - Enable single item when whole plugin is in `disabled` keeps plugin in `disabled` and adds item to `enabled`; enabling remaining items collapses to whole plugin in `enabled` and clears `disabled`.
     - Disable whole plugin clears plugin + children + hooks from `enabled` and `legacy`.
     - Disable single item when whole plugin is in `enabled` (or `legacy`) keeps plugin in `enabled` (or `legacy`) and adds item to `disabled`; disabling remaining items collapses to whole plugin in `disabled` and clears `enabled` and `legacy`.
     - `resetProjectOverride` on whole plugin clears all three lists (including hooks); on single item expands whole plugin in `disabled` or `enabled`/`legacy` (moving expanded legacy remainder to `enabled`).
     - `removeProjectEnabled` removes from `enabled` and `legacy` without touching `disabled`.
2. `test/hooks.test.js`:
   - `projectDisabled: ['example/hooks']` disables hooks (`hooksDisabled: true`, excluded from `included`, even when hook config is temporarily missing/invalid).
   - `projectDisabled: ['example']` with `projectEnabled: ['example/skills/s1']` keeps `hooksDisabled: true`.
3. `test/treeModel.test.js`:
   - Update existing assertions for `plugin.projectEnabled` / `child.projectEnabled` / `Enabled in this project`.
   - Add tests for:
     - Whole plugin disabled by project: `checked: false`, `project: 'disabled'`, description has `disabled in this project`, tooltip has `Disabled in this project (.vscode/settings.json)`, `contextValue: 'plugin.projectDisabled'`, children have `project: 'disabled'`, `contextValue: 'child.projectDisabled'`, description has `disabled in this project`.
     - Single item disabled in globally enabled plugin: plugin `project: 'someDisabled'`, `contextValue: 'plugin.projectMixed'`, `partial: true`; disabled child unticked with `disabled in this project`.
     - Whole plugin disabled + single item enabled: plugin `project: 'mixed'`, `contextValue: 'plugin.projectMixed'`, `partial: true`; enabled child has `project: 'all'`, `contextValue: 'child.projectEnabled'`; other children have `project: 'disabled'`, `contextValue: 'child.projectDisabled'`.
     - Leaf plugin disabled by project: `project: 'disabled'`, `contextValue: 'plugin.projectDisabled'`, description `disabled in this project`.
     - `itemDecoration` for all `project` values (`null`, `'all'`, `'some'`, `'disabled'`, `'someDisabled'`, `'mixed'`) × all `mark` values (`null`, `'new'`, `'updated'`), asserting exact badges, tooltips, colours, and `[...d.badge].length <= 2`.
4. `test/live/project-overrides.live.js`:
   - Isolated Cursor scenario with `team-test` fixture (`review`, `docs`), global `enabled: ['team-test:review']`, workspace `.vscode/settings.json` with `projectPlugins: ['team-test:docs']` (verifies legacy fallback) and `projectDisabled: ['team-test:review/skills/security-check']`.
   - Verifies:
     - `docs` is registered (via legacy `projectPlugins`), `review` is registered from a filtered copy without `security-check` (`code-review` present, `security-check` absent), tree shows `security-check` unticked with `disabled in this project` and `contextValue === 'child.projectDisabled'`.
     - Running `teamPlugins.disableInProject` on `{ kind: 'plugin', key: 'team-test:docs' }` unregisters `docs`, writes `projectDisabled: [..., 'team-test:docs']`, cleans `docs` out of `projectPlugins`, and does not add to `projectRepositories`.
     - Running `teamPlugins.enableInProject` on `{ kind: 'skill', key: 'team-test:docs/skills/write-readme' }` while `docs` is in `projectDisabled` registers `docs` (with `write-readme`), writes `projectEnabled` and `projectRepositories`.
     - Ticking `item:team-test:review/skills/security-check` via `hook.check(..., true)` removes it from `projectDisabled` and registers full `review` from source.
     - Running `teamPlugins.useProjectDefault` on `{ kind: 'plugin', key: 'team-test:docs' }` clears `docs` overrides from `projectEnabled` and `projectDisabled`, unregisters `docs`, and cleans `projectRepositories`.

## Keep in step
- `package.json`: settings (`projectEnabled`, `projectDisabled`, deprecated `projectPlugins`, updated `projectRepositories`), colour `teamPlugins.projectDisabledItemForeground`, updated `projectItemForeground` description, commands, `view/item/context` and `commandPalette` menus.
- `README.md`: update "Plugins a project needs" section (rename to per-project enable/disable, show `projectEnabled` / `projectDisabled` example, mention **Enable in this project**, **Disable in this project**, **Use default**, checkbox behavior, purple `P` and muted `P-` / `disabled in this project` cues) and Settings table (`projectEnabled`, `projectDisabled`, mark `projectPlugins` deprecated, update `projectRepositories`). No history/changelog wording, only current behaviour, only `http`/`https`/`mailto` links.
- `docs/development.md`: update Projects bullet (L274–278), Remote-SSH settings bullet (L693), and FileDecoration bullet (L716–727) for `projectEnabled`, `projectDisabled`, `projectDisabledItemForeground`, `P-` badge, and deprecated `projectPlugins`.
- `docs/code-shape.md`: update L134–138 to mention `projectEnabled`/`projectDisabled` and checkbox clearing both directions.
- `AGENTS.md`: keep under 24,000 bytes; update `selection` summary if needed.
- `scripts/make-demo.js`: update `'teamPlugins.projectPlugins'` to `'teamPlugins.projectEnabled'`.

## Commands
```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js project-overrides selection
python scripts/live_check_test.py
```

## Hand checks
Because `test/live/project-overrides.live.js` verifies registration, partial-copy filtering, settings writes, context values, and checkbox clearing in isolated Cursor, the hand check only needs to confirm the visual look (context menu labels, muted colour and `P-` badge for disabled items, purple `P` for enabled items) in the user's Cursor.

### Setup
- `python scripts/live_check.py install`
- `python scripts/live_check.py settings backup <scratchpad>/settings-backup`
- Build fixture: `node scripts/make-test-repo.js <scratchpad>/team-plugins.git`
- Configure `teamPlugins.repositories` with `<scratchpad>/team-plugins.git` and `teamPlugins.enabled` with `["team-test:review"]`
- Create project folder `<scratchpad>/proj-overrides` with empty `.vscode/settings.json` (`{}`)

### Test 1: Disable and re-enable a globally enabled item in a project
Window: `<scratchpad>/proj-overrides`
1. Open the **Team Plugins** view and expand `team-test` > `review`.
2. Right-click `security-check` and choose `Disable in this project`.
3. Click away from the row (e.g. click `review`) so the selection highlight moves off `security-check`.
4. Hover `security-check` and `review`.
5. Right-click `security-check` and choose `Use default`.

Expected:
- 👁 After step 2–3: `security-check` is unticked, shows `skill · disabled in this project` in muted grey with a `P-` badge; `review` shows a `pie-chart` icon and `6/7`.
- 👁 At step 4: `security-check` tooltip includes `Disabled in this project (.vscode/settings.json)`; `review` tooltip includes `Partly disabled in this project (.vscode/settings.json)`.
- 👁 After step 5: `security-check` returns to ticked with no `P-` badge, and `review` returns to fully ticked.
- 📋 `<scratchpad>/proj-overrides/.vscode/settings.json` has no `teamPlugins.projectDisabled` or `teamPlugins.projectRepositories` entries left; `live_check.py status --since install` shows `review` registered from a filtered copy during step 2 and back from source after step 5.

### Test 2: Enable in this project + checkbox clears project disable
Window: `<scratchpad>/proj-overrides`
1. Right-click `docs` and choose `Enable in this project`. Click away from `docs`.
2. Right-click `review` and choose `Disable in this project`. Click away from `review`.
3. Tick the checkbox of `review`.

Expected:
- 👁 After step 1: `docs` is ticked, purple with a `P` badge.
- 👁 After step 2: `review` is unticked, muted grey with `disabled in this project` and a `P-` badge.
- 👁 After step 3: `review` becomes ticked with no `P-` badge.
- 📋 `<scratchpad>/proj-overrides/.vscode/settings.json` has `teamPlugins.projectEnabled` containing `team-test:docs`, `teamPlugins.projectRepositories` listing `team-test`, and no `teamPlugins.projectDisabled`.

### Cleanup
- `python scripts/live_check.py settings diff <scratchpad>/settings-backup` (only test changes)
- `python scripts/live_check.py settings restore <scratchpad>/settings-backup`
- `python scripts/live_check.py settings diff <scratchpad>/settings-backup` (no difference)
- Remove `<scratchpad>/team-plugins.git`, `<scratchpad>/proj-overrides`, `<scratchpad>/settings-backup`

## Don't
- Do not commit.
- Do not edit `.requests/37-project-overrides.md` or `.requests/37-project-overrides.plan.md`.
- Do not run `cursor --install-extension` or launch the user's own Cursor (`scripts/live-test.js` is allowed).
- Do not add npm dependencies, TypeScript, or a bundler.
- Do not leave any Biome lint warnings (`biome lint --error-on-warnings extension.js lib scripts test` must exit 0).
- Keep `AGENTS.md` under 24,000 bytes.
- Do not add relative file links in `README.md` (`package.test.js` rejects them).

## Changes after review
- Updated remaining references to **Add to this project** in `docs/development.md` (drafts limit) and `resources/walkthrough-plugins.md`.
- Added the remaining 5 exact `(project, mark)` assertions to `itemDecoration` in `test/treeModel.test.js`.
- Renumbered request and branch from 37 to 38 (`request/38-project-overrides`, `38-project-overrides.md`, `38-project-overrides.plan.md`) to avoid colliding with `request/37-windows-ci-test-performance`.
- Finding 1: `enableInProjectCommand` also clears conflicting `projectDisabled` entries across other workspace/folder scopes via `selection.clearDisabledOverride` (without expanding a whole-plugin disable when enabling a single item).
- Finding 2: `enableNew` checks the effective state after toggling global settings; if the new/shared item is still disabled by this project, it warns with an **Enable in this project** button and returns `false`, and `shareWithTeamCommand` skips offering to trash/delete the original.
- Finding 3: Moved project-scope write planning (`before` -> `after` -> `{ key, value }[]`) into `selection.projectScopeUpdates` in `lib/selection.js` with unit tests; `extension.js` only runs the `config.update` loop.
- Finding 4: Removed unused `addToProject` and legacy array-shape branches from `effective` and `buildTree`, migrated tests to the `{ enabled, disabled }` object shape and `enableInProject`, and extracted `withSets` in `lib/selection.js`.
- Finding 5: Derived `PROJECT_LINES` from `DECORATION_TOOLTIPS` in `lib/treeModel.js` and renamed `plugin.projectMixed` to `plugin.projectPartial`.
- Finding 6: Tightened `test/live/project-overrides.live.js` to assert exact `projectEnabled: ['team-test:docs']` and that `projectDisabled` no longer lists `team-test:docs`.
- Finding 7: Added checkbox tooltip `'Disabled in this project. Tick to enable in every project.'` on project-disabled plugin and item rows.
- Round 2, Finding 9: `disableInProjectCommand` also clears conflicting `projectEnabled` / `projectPlugins` entries across other workspace/folder scopes via `selection.clearEnabledOverride` (without expanding a whole-plugin enable when disabling a single item), and cleans `projectRepositories`.
- Round 2, Finding 10: Added `selection.isDisabledByProject` with unit tests; `enableNew` accepts `{ warn }` so `shareWithTeamCommand` shows a single consolidated warning for all blocked items.
- Round 2, Finding 11: Documented multi-root override clearing and Share's disabled-target warning in `README.md`.
