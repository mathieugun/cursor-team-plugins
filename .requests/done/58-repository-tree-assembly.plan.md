# Plan: 58-repository-tree-assembly

## Context

- Repository: `cursor-team-plugins`
- Request: `58-repository-tree-assembly.md` (implements `04-architecture.md` #1)
- Workflow notes: `.claude/implement.md`
- Version: `1.0.14` (unchanged; version is bumped on `main` at release)
- Files and functions involved:
  - `lib/treeModel.js`: existing row builders (`buildTree` L147-337, `buildChangesNode` L341-395, `buildConflictsNode` L399-431, `repoStatus` L446-482, `buildRepoNode` L508-584, `buildMissingNodes` L588-612, `itemDecoration` L617-642, exports L644-653).
  - `extension.js`: `require('./lib/treeModel')` (L19-28), `isActive` (L330-332), `isEmptyDrafts` (L339-345), `labelOf` (L348-350), `PluginTree.getChildren` (L2228-2294).
  - `test/treeModel.test.js`: unit tests for `lib/treeModel.js` (L1-998).
  - `AGENTS.md`: `## Layout` entry for `treeModel` (L39-40).

## Measured facts (don't measure them again)

- `lib/treeModel.js` is only imported by `extension.js`, `test/hooks.test.js` (`buildTree`), and `test/treeModel.test.js`.
- In `extension.js`, `buildTree`, `buildChangesNode`, `buildRepoNode`, and `buildMissingNodes` are called only inside `PluginTree.getChildren`. `buildConflictsNode` (L1726), `repoStatus` (L1879, L1900), and `itemDecoration` (L2013) are also called elsewhere in `extension.js` and must remain imported.
- `isEmptyDrafts` in `extension.js` (L339) is also called by the status bar tooltip (L1897), so it stays in `extension.js`.
- `baseName` is already imported in `lib/treeModel.js` from `./repos` (L5).
- `state.updates` (from `extension.js` L1213-1224) has shape `{ marks: Map<id, mark>, last: Map<id, commit>, files: Map<id, Map<rel, { mark, ... }>>, counts: { new, updated, removed }, ... }`, where `marks`, `last`, and `files` keys are repository-relative (unprefixed) IDs.

## Design

### 1. New export `buildRepositoryTree` in `lib/treeModel.js`

Add and export `buildRepositoryTree(options)` in `lib/treeModel.js`:

```js
function buildRepositoryTree({
  descs = [],
  catalog = { plugins: [] },
  catalogs = new Map(),
  states = new Map(),
  eff = new Map(),
  project = null,
  conflicts = [],
  missing = [],
  unlocated = [],
  machine = '',
  now = new Date(),
} = {})
```

Returns `{ roots, pluginNodes }`.

Exact rules (1:1 parity with `PluginTree.getChildren`):

1. **Empty-view rule**: If `!descs || descs.length === 0`, return `{ roots: [], pluginNodes: [] }` immediately (even if `missing` or `unlocated` are non-empty).
2. **Active helper**: `const isActive = (d) => !d.duplicateOf && !d.hiddenBy;`
3. **Empty drafts hiding**:
   ```js
   const catalogPlugins = (catalog && catalog.plugins) || [];
   const allConflicts = conflicts || [];
   const isEmptyDrafts = (d) =>
     d.kind === 'drafts' &&
     !catalogPlugins.some((p) => p.repoKey === d.key) &&
     !allConflicts.some((c) => c.repo === d.key);
   ```
   Filter `descs` with `!isEmptyDrafts(d)`. Drafts with at least one plugin OR at least one conflict stay visible.
4. **Per-repository assembly** (for each remaining `d` in `descs` order):
   - Resolve state: `const s = (states && states.get(d.key)) || {};`
   - Build leading groups in exact order:
     1. `buildConflictsNode(allConflicts.filter((c) => c.repo === d.key), d.key)`
     2. `buildChangesNode(s.changes, d.key, machine)`
     Filter out `null`/falsy results.
   - `let plugins = [];`
   - `const active = isActive(d);`
   - `const summary = active && d.kind !== 'drafts' ? s.updates : null;`
   - If `active`:
     - Scope `summary` to `${d.name}:` without mutating `summary`:
       ```js
       const prefix = `${d.name}:`;
       const upd = summary && {
         marks: new Map([...(summary.marks || [])].map(([id, mark]) => [prefix + id, mark])),
         last: new Map([...(summary.last || [])].map(([id, commit]) => [prefix + id, commit])),
         files: new Map(
           [...(summary.files || [])].map(([id, ch]) => [
             prefix + id,
             new Map([...ch].map(([rel, c]) => [rel, c.mark])),
           ]),
         ),
         now,
       };
       ```
     - Call `buildTree`:
       ```js
       plugins = buildTree({ plugins: catalogPlugins.filter((p) => p.repoKey === d.key) }, eff, project, {
         draft: d.kind === 'drafts',
         updates: upd,
       });
       pluginNodes.push(...plugins);
       children.push(...plugins);
       ```
   - Sync-error fallback (runs even when `!active` if `plugins.length === 0`, matching existing code):
     ```js
     if (plugins.length === 0 && s.lastResult && ['error', 'offline'].includes(s.lastResult.kind)) {
       children.push({
         id: `sync-error:${d.key}`,
         kind: 'error',
         label: `Sync failed: ${s.lastResult.message}`,
         description: '',
         tooltip: s.lastResult.message,
         contextValue: 'error',
         children: [],
       });
     }
     ```
   - Build repository row:
     ```js
     return buildRepoNode(
       { ...d, name: d.name || baseName(d.source) },
       s,
       children,
       summary ? summary.counts : undefined,
       active ? (catalogs && catalogs.get(d.key) ? catalogs.get(d.key).problems : undefined) : undefined,
     );
     ```
5. **Root order**:
   `const roots = [...buildMissingNodes(missing, unlocated), ...repoNodes];`
   Return `{ roots, pluginNodes }`.

Export `buildRepositoryTree` alongside the existing exports in `lib/treeModel.js`.

### 2. Delegate from `PluginTree.getChildren` in `extension.js`

- Update `require('./lib/treeModel')` in `extension.js`: import `buildRepositoryTree`, `buildConflictsNode`, `repoStatus`, `itemDecoration` (remove unused `buildTree`, `buildChangesNode`, `buildRepoNode`, `buildMissingNodes`).
- In `PluginTree.getChildren(node)`:
  - Keep `if (node) { return node.children; }`
  - Keep `if (descs.length === 0) { updateProjectStates([]); return []; }`
  - Compute `project = projectOverrides()` and `eff = selection.effective(catalog, userSelection(), project)`.
  - Build `states = new Map()` for `!isEmptyDrafts(d)` entries by calling `defaultBranchOf(d)` and `states.set(d.key, stateOf(d.key))`.
  - Call `const { roots, pluginNodes } = buildRepositoryTree({ descs, catalog, catalogs, states, eff, project, conflicts: copyConflicts, missing, unlocated, machine: remoteMachine() });`.
  - Call `updateProjectStates(pluginNodes)`.
  - Clear and re-index `this._parents` and `this._nodes` via `this._index(roots, undefined)`, and return `roots`.

## Impact

- `extension.js`: `PluginTree.getChildren` and its `require('./lib/treeModel')` imports. `PluginTree.getTreeItem`, `findById`, `getParent`, `updateProjectStates`, `isEmptyDrafts`, `labelOf`, `repoStatus`, `buildConflictsNode`, and `itemDecoration` callers are unchanged.
- `lib/treeModel.js`: existing exported functions (`KIND_LABELS`, `buildTree`, `itemDecoration`, `buildChangesNode`, `buildConflictsNode`, `repoStatus`, `buildRepoNode`, `buildMissingNodes`) remain exported with identical signatures and behavior.
- `test/hooks.test.js` and existing tests in `test/treeModel.test.js`: unaffected.

## Not handled

- No changes to `PluginTree.getTreeItem`, decoration computation, status bar, or individual row builders.
- No changes to `README.md`, `docs/development.md`, or `docs/code-shape.md` (pure internal refactor).
- No version bump.

## Tests

Add focused unit tests in `test/treeModel.test.js` importing `buildRepositoryTree`:

1. **Empty view**: `descs: []` with non-empty `missing` and `unlocated` returns `{ roots: [], pluginNodes: [] }`.
2. **Root and child ordering + `pluginNodes`**:
   - Given `missing`, `unlocated`, and a managed repo with both `conflicts` and `changes` and plugins (including a skill with file rows and project overrides), verify:
     - `roots` order is `[missing:..., unlocated:..., repo:<key>]`.
     - Repo's children order is `[conflicts:<key>, changes:<key>, plugin:...]`.
     - `changes` tooltip reflects `machine` parameter when provided.
     - `pluginNodes` contains the plugin rows (with their item and file children preserved for `updateProjectStates` decorations).
     - Repo `counts` and `catalogs.get(key).problems` appear in repo description/tooltip.
3. **Drafts handling**:
   - Empty drafts (`kind: 'drafts'`, no plugins, no conflicts) is omitted from `roots`.
   - Drafts with a plugin is shown, its plugin/item rows have `.draft` contextValues, and `state.updates` on drafts is ignored (no marks, no counts).
   - Drafts with no plugins but a conflict (`c.repo === d.key`) is shown with its `conflicts:<key>` child.
4. **Duplicate and shadowed repositories**:
   - A `duplicateOf` repo (with `name: ''` and `source: 'https://h/org/dup.git'`) stays in `roots` with label `'dup'`, hides its plugins even if `catalog.plugins` has entries with its `repoKey`, and omits `catalogs.get(key).problems` and `state.updates.counts`.
   - A `hiddenBy` repo (`reason: 'local'` and `reason: 'name'`) stays in `roots`, hides its plugins, and omits problems/counts.
   - `pluginNodes` does not include plugins from duplicate/shadowed repos.
5. **`sync-error:<key>` fallback**:
   - Repo with `lastResult: { kind: 'error', message: 'boom' }` and no plugin rows includes `{ id: 'sync-error:<key>', kind: 'error', label: 'Sync failed: boom', description: '', tooltip: 'boom', contextValue: 'error', children: [] }`.
   - Repo with `lastResult: { kind: 'offline', message: 'no network' }` and no plugin rows includes `sync-error:<key>`.
   - Repo with `lastResult: { kind: 'error', message: 'boom' }` (and `offline`) when plugin rows ARE present does NOT include `sync-error:<key>`.
   - Repo with `lastResult: { kind: 'upToDate' }` or `{ kind: 'conflict' }` and no plugin rows does NOT include `sync-error:<key>`.
6. **Two repositories with identical plugin and skill names (scoping & immutability)**:
   - Two active repos `alpha` and `beta` both have plugin `review` (`alpha:review`, `beta:review`) and skill `code-review` (`alpha:review/skills/code-review`, `beta:review/skills/code-review`) with a file `checklist.md`.
   - `alpha` has `summary` marking `review/skills/code-review` as `'updated'` with `last` by Alice and `files` marking `checklist.md` as `{ mark: 'updated' }`, plus `counts: { new: 0, updated: 1, removed: 0 }`.
   - `beta` has `summary` marking `review/skills/code-review` as `'new'` with `last` by Bob and empty `files`, plus `counts: { new: 1, updated: 0, removed: 0 }`.
   - Pass deterministic `now` `Date`.
   - Verify `alpha`'s rows get Alice's `lastLine`, `'updated'` mark, `checklist.md` file mark `'updated'`, and `1 updated` count; `beta`'s rows get Bob's `lastLine`, `'new'` mark, unmarked `checklist.md`, and `1 new` count.
   - Verify input `summary.marks`, `summary.last`, and `summary.files` for both repos retain their original repository-relative keys (`review`, `review/skills/code-review`, NOT `alpha:...` / `beta:...`).

## Keep in step

- `AGENTS.md`: add `buildRepositoryTree` to the `treeModel` list in `## Layout` (keep total file size under 24,000 bytes).

## Commands

- Syntax check: `node --check extension.js`
- Unit tests: `node scripts/test.js`
- Targeted test: `node scripts/test.js treeModel`
- Lint: `biome lint --error-on-warnings extension.js lib scripts test`
- Isolated Cursor integration check: `node scripts/live-test.js selection updates`

## Hand checks

None — pure internal refactor; unit tests in `test/treeModel.test.js` and the existing isolated Cursor `selection` and `updates` scenarios verify the tree assembly and provider integration. No new live scenario is added because `selection` and `updates` already exercise `PluginTree.getChildren` end-to-end.

## Don't

- Do not commit.
- Do not edit `.requests/58-repository-tree-assembly.md` or `.requests/58-repository-tree-assembly.plan.md`.
- Do not change files outside `lib/treeModel.js`, `extension.js`, `test/treeModel.test.js`, and `AGENTS.md` without reporting it.
- Do not add dependencies or touch `package.json`.
- Fix any Biome lint warnings (`biome lint --error-on-warnings extension.js lib scripts test` must pass cleanly).

## Changes after review

- Exported `isActive` and `isEmptyDrafts` from `lib/treeModel.js` so `extension.js` shares the same definitions instead of duplicating them; updated `AGENTS.md` to list both exports.
- Added a header comment on `buildRepositoryTree` (documenting inputs, `{ roots, pluginNodes }`, and single `now` sampling per build) and an empty-view rationale comment, and simplified `catalogs.get(d.key)` to a single lookup.
- Added unit-test coverage in `test/treeModel.test.js` for dropping an empty drafts entry among other configured repositories in order, and for the `sync-error:<key>` fallback on an inactive repository.

