# Plan 55: presets in `marketplace.json`

## Context

- Repository: cursor-team-plugins (Cursor extension, plain CommonJS, no dependency, no build step). Read `AGENTS.md` and
  `docs/code-shape.md` first.
- Request: 55-presets.md (its "Decisions" and "Decisions (design review, 2026-12-09)" sections are the spec; this plan
  makes them exact). Where they differ, the design review wins (applying ticks fully; no "None" row).
- Version: `package.json` stays 1.0.12 (releases bump it in their own commit).
- Branch: `request/55-presets` (already checked out). Do not commit.
- Files and functions involved (line numbers as of the plan):
  - `lib/catalog.js`: `discoverCandidates` (795-890) reads `marketplace.json` (`renamed` at 830-839); `readCatalog`
    (915-999) returns `{ name, plugins, renamed, warnings, problems }`; the missing-folder return at 919-928.
  - `lib/jsonc.js`: `tokens`, `findObject`, `members`, `addMember`, `removeMember` (exports at 235).
  - `lib/invite.js`: `buildInviteLink` (55-71), `parseInviteUri` (73-113).
  - `lib/rename.js`: `renameItem` writes the record at 325-328, `renamePlugin` at 434-436 and `writeMarketplace` at
    455-457.
  - `lib/selection.js`: `effective` (13), `toggle` (104). `lib/context.js`: `costOf` (161), `formatTokens` (17).
  - `lib/authoring.js`: `nameError`, `NAME_RULE`, `publishFile`, `destinationError`. `lib/checks.js`:
    `conflictMarkerLine`.
  - `extension.js`: `pendingRevealRepos` (102), `catalogs` (116), `userSelection` (355), `doRefresh` reveal after the
    first sync (477-482), `doApply` (770-, catalog merged at 795), `addRepositoryEntry` (2758), `copyInviteLinkCommand`
    (2819), `handleInviteUri` (2845), `addLocalRepositoryCommand` (2885), `authoringTargets` (3500), `withRepoLock`
    (3513), `warnProjectDisabled` (3536), `enableNew` (3561, the "tick unless ticked" pattern to follow), the end of the
    rename command (3995-4020, the message pattern to follow), command registrations (5431-5450), the test `ui` seam's
    `showQuickPick` (6208-6219).
  - `package.json`: `contributes.commands`, `contributes.menus["view/item/context"]` (repository entries in group
    `1_repo`, e.g. `teamPlugins.copyInviteLink` at `1_repo@3`).
  - `scripts/make-test-repo.js`: `makeTestRepo(target, { name })`.

## Measured facts (don't measure them again)

- `jsonc.addMember(text, [], 'teamPresets', {...})` adds the key at the end of a `marketplace.json` with the file's
  indentation; `addMember(text, ['teamPresets'], 'data', {...})` and `removeMember(text, ['teamPresets'], 'backend')`
  work inside it (node run on a sample file, 2026-12-09). Removing the last member leaves `"teamPresets": {}`.
- Item ids in one repository (from `lib/catalog.js`): plugin `P`; items `P/skills/<dir>`, `P/rules/<file>`,
  `P/commands/<rel>`, `P/agents/<rel>`, `P/mcp/<server>`, `P/hooks` (kind `hooks`, present when the plugin has a hook
  configuration). `mergeCatalogs` prefixes plugin names and child ids with `<repo name>:`.
- The test fixture (`test/fixtures/team-repo`, repository `team-test`): `review` = `review/skills/code-review`,
  `review/skills/security-check`, `review/rules/style.mdc`, `review/commands/review-pr.md`,
  `review/agents/reviewer.md`, `review/mcp/lint`, `review/mcp/tickets`; `docs` = `docs/skills/write-readme`. No hooks.
- `marketplace.json` is read with strict `JSON.parse` after removing a BOM (`readJson` in `lib/catalog.js`).
- The test `ui` seam's `showQuickPick` already accepts an array answer (labels or items) for `canPickMany`; its record
  holds `placeHolder` and item labels only.
- `selection.toggle(catalog, user, id, true)` on a plugin removes every child id (and `P/hooks`) from `enabled` and
  `excluded` and adds `P`; on an item of an enabled plugin it removes the item from `excluded`; else adds the item (and
  folds a fully ticked plugin into `P`). `enableNew` (extension.js 3561) calls it only when the id is not already ticked.
- Module cycle: `lib/authoring.js` destructures `require('./catalog')` at load time. So `lib/catalog.js` must not
  require a module that requires `authoring` at its top: catalog requires `./presets` lazily, inside `readCatalog`
  (reasoned from the code, not run).
- From the notes, not checked again: Cursor decodes the `cursor://` query once, hence the double encoding of invite
  values (docs/code-shape.md, request 29); Cursor's `marketplace.json` reader ignores unknown keys.
- Baseline: `node scripts/test.js`: 782 pass, 0 fail, 3 skipped (2026-12-09).

## Design

### Format

```jsonc
"teamPresets": {
  "reviewer": { "description": "Code review helpers", "enable": ["review"] },
  "writer":   { "description": "Documentation", "enable": ["docs", "review/skills/code-review"] }
}
```

A top-level key of `.cursor-plugin/marketplace.json`. Ids are relative to the repository (no `<repo>:` prefix). Preset
names follow `authoring.nameError`. `description` is optional.

### `lib/presets.js` (new, pure, never requires `vscode`)

Top-level requires: `./authoring` (`nameError`, `NAME_RULE`), `./jsonc`, `./selection`, `./context`, `./checks`
(`conflictMarkerLine`). Exports: `PRESETS_KEY` (`'teamPresets'`), `parsePresets`, `presetChanges`, `rowDetail`,
`confirmText`, `presetOfSelection`, `renamePresetIds`, `editableMarketplace`, `savePreset`, `removePreset`.

1. `parsePresets(raw, plugins)` -> `{ presets, problems }`. `raw`: the `teamPresets` value (`undefined` when absent);
   `plugins`: the repository's `readCatalog` plugins (unprefixed). `presets`: `[{ name, description, enable }]` in the
   file's key order, valid presets only; `problems`: message strings, in this order of checks:
   - `raw === undefined` -> `{ presets: [], problems: [] }`.
   - `raw` not a plain object -> `marketplace.json: "teamPresets" is not an object`, no presets.
   - per key `name`, value `v`:
     - `nameError(name)` -> `marketplace.json: preset "<name>": invalid name. <NAME_RULE>`; skipped.
     - `v` not a plain object -> `marketplace.json: preset "<name>" is not an object`; skipped.
     - `v.enable` not an array of strings (missing included) -> `marketplace.json: preset "<name>": "enable" is not a
       list of strings`; skipped.
     - `v.description` present and not a string -> `marketplace.json: preset "<name>": "description" is not a string`;
       the preset is kept with description `''`.
     - each `enable` entry (trimmed) that is neither a plugin name nor a child id of `plugins` -> `marketplace.json:
       preset "<name>": no plugin or item "<id>" in this repository`; the entry is dropped from the preset.
     - `enable` keeps the known ids, trimmed, de-duplicated (first wins), in the file's order. A preset left with no id
       is still listed (its row says it adds nothing).
   - `description` is trimmed.
2. `presetChanges(catalog, user, ids)` -> `{ user, items, plugins }`. `catalog`: the merged catalog; `user`:
   `{ enabled, excluded }` (global selection, prefixed ids); `ids`: prefixed ids. For each id in order: find its owner
   (a plugin whose `name` is the id, or that has a child with that id); skip an unknown id; with
   `e = selection.effective(catalog, current, null).get(owner.name)`, call `current = selection.toggle(catalog,
   current, id, true)` only when the id is not ticked (plugin id: `!e.full`; item id: `!e.included.has(id)`). Then diff
   `effective(catalog, user, null)` and `effective(catalog, current, null)`: `items` = the child objects included after
   and not before (catalog order); `plugins` = the merged plugin objects that were inactive before and active after
   (this catches plugins without children). Returned `user` is `current`.
3. `rowDetail(pluginNames, changes)` -> the quick pick row's `detail` string. `pluginNames`: the `pluginName`s (no repo
   prefix) of the plugins the preset names (an id's owner), in catalog order, de-duplicated. With
   `cost = context.costOf(changes.items)`:
   - nothing new (`items` and `plugins` empty): `<names> · already enabled`
   - else `<names> · adds <n> item(s)` where n = `items.length` (word `item` when 1), then ` · ~<formatTokens(cost.total)>
     tokens per chat` when `cost.total > 0`, then ` · runs commands (MCP servers or hooks)` when any item has kind
     `mcp` or `hooks`.
   - `<names>`: joined with `, `; when the list is empty, `nothing in this repository`.
   Example: `review · adds 7 items · ~120 tokens per chat · runs commands (MCP servers or hooks)`.
4. `confirmText(presetNames, repoLabel, changes)` -> `null` when no item of `changes.items` has kind `mcp` or `hooks`;
   else `{ message, detail }`:
   - `message`: `Enable <presetNames joined ", "> from <repoLabel>?`
   - `detail`: lines joined with `\n`: `MCP servers it turns on: <ids>` (only when some; ids = each mcp item's id
     without the `<repo>:` prefix, joined `, `, e.g. `review/mcp/lint, review/mcp/tickets`); `Hooks it turns on: <plugin
     names>` (only when some; the `pluginName` of each hooks item's plugin); then `They run commands on your machine.`
5. `presetOfSelection(catalog, user, repoKey)` -> unprefixed ids. For each merged plugin with `plugin.repoKey ===
   repoKey`, in catalog order, with `e = selection.effective(catalog, user, null).get(plugin.name)`: `e.full` -> push
   `plugin.pluginName`; else when `e.active` -> push each included child id (catalog order) with the `<repo>:` prefix
   removed (`id.slice(id.indexOf(':') + 1)`). `[]` when nothing is ticked.
6. `renamePresetIds(raw, oldId, newId)` -> the `teamPresets` value after a rename (unprefixed ids). `raw` not a plain
   object -> returned as is. Otherwise a new object with the same keys in the same order; for a value that is a plain
   object whose `enable` is an array: a string entry equal to `oldId` becomes `newId`, one starting with `oldId + '/'`
   becomes `newId + entry.slice(oldId.length)`, then string duplicates are dropped (first wins); non-string entries and
   every other field stay as they are. Other values are copied as they are.
7. `editableMarketplace(text)` -> `{ obj }` or `{ error }`. `text`: the file's content, or `null` when the file does
   not exist (-> `{ obj: {} }`). Checks in order:
   - `checks.conflictMarkerLine(text) > 0` -> `marketplace.json has conflict markers from a merge: resolve them first.`
   - `JSON.parse` of the text without a leading BOM throws -> `marketplace.json is not valid JSON (<err.message>): fix
     it first.`
   - not a plain object -> `marketplace.json is not a JSON object: fix it first.`
   - `teamPresets` present and not a plain object -> `marketplace.json: "teamPresets" is not an object: fix it first.`
8. `savePreset(text, name, value)` -> the new text. `value`: `{ description, enable }` with `description` omitted when
   empty (key order: `description`, `enable`). `text` `null` -> `JSON.stringify({ teamPresets: { [name]: value } },
   null, 2) + '\n'`; no `teamPresets` member -> `jsonc.addMember(text, [], 'teamPresets', { [name]: value })`; else
   `jsonc.setMember(text, ['teamPresets'], name, value)`.
9. `removePreset(text, name)` -> `jsonc.removeMember(text, ['teamPresets'], name)`; when the parsed result's
   `teamPresets` has no key left, also `jsonc.removeMember(out, [], 'teamPresets')`.

### `lib/jsonc.js`: `setMember(text, pathKeys, name, value)` (new export)

No member `name` in the object at `pathKeys` -> `addMember(text, pathKeys, name, value)`. Else replace the value of
the **last** such member (the one `JSON.parse` keeps) in place: the span from the value's first token start to its last
token end (`valueEnd`) becomes `JSON.stringify(value, null, 2)` with each `\n` replaced by `<nl><indent>`, where `<nl>`
is `\r\n` when the text contains `\r\n` (as `addMember`) and `<indent>` the leading whitespace of the key's line.
Everything else (comments, other members, the key itself) stays. Update the file's top comment if needed.

### `lib/catalog.js`

- `discoverCandidates`: when `readMetadata` and the file parses, also return `teamPresets: market.teamPresets` (the raw
  value; `undefined` when absent, unparseable or missing folder). Add it to both returns.
- `readCatalog`: after the plugin loop, `const { parsePresets } = require('./presets');` (lazy, with a one-line comment:
  presets -> authoring -> catalog would be a cycle at load time), `parsed = parsePresets(found.teamPresets, plugins)`;
  for each message: `warnings.push(message)` and `problems.push({ file: <marketplace.json path>, line: 0, severity:
  'warning', message })`. Return `presets: parsed.presets` too; the missing-folder return gets `presets: []`. Update the
  comment above `readCatalog` (`{ name, plugins, renamed, presets, ... }`).
- Nothing in `mergeCatalogs`: the extension reads `catalogs.get(d.key).presets`.

### `lib/invite.js`

- `buildInviteLink({ ..., preset = '' })`: `preset` trimmed; non-empty and `nameError(preset)` -> throw
  `new Error('Invalid preset name')`; non-empty -> append `&preset=<enc(preset)>` after `branch` (same double
  encoding).
- `parseInviteUri`: read `preset` (trimmed) like `branch`; non-empty and `nameError(preset)` -> `{ ok: false, error:
  'Invalid preset name.' }`. Return `{ ok: true, url, branch, preset }` (`preset` `''` when absent).
- Require `nameError` from `./authoring` (no cycle: authoring does not require invite).

### `lib/rename.js`

- `renameItem`, where it writes the record (325-328): before `writeMarketplace`, when `market.obj.teamPresets !==
  undefined`, set `market.obj.teamPresets = renamePresetIds(market.obj.teamPresets, oldId, newId)`.
- `renamePlugin`: when `market` is set (marketplace entry or record) and `market.obj.teamPresets !== undefined`, set it
  to `renamePresetIds(market.obj.teamPresets, plugin.pluginName, newName)` before the write (next to the
  `recordRename` line, outside the `if (record)` so a plugin listed in `plugins` is covered too).
- Update the file's top comment (it names the `renamed` record) to say renamed ids are followed in `teamPresets`.

### `scripts/make-test-repo.js`

- `makeTestRepo(target, { name, presets })`: `presets` (an object) is written as the copy's `marketplace.json`
  `teamPresets` (same rewrite as `name`; both can be given).
- Export `SAMPLE_PRESETS`: exactly the two presets of **Format** above (`reviewer`, `writer`).
- CLI: `--presets` (no value) writes `SAMPLE_PRESETS`. Update the usage line and the top comment.

### `extension.js`

1. State: `const pendingPresets = new Map(); // normalized URL or folder -> preset name to pre-select ('' for none),
   added from this window: the picker opens once its catalog can be read` next to `pendingRevealRepos`.
2. `offerPresets(d, { preselect = '', quiet = false } = {})` (async; never called inside `enqueue`). `d`: a descriptor
   with `name` (from `descs`, or `listConfigured()`).
   - `presets = (catalogs.get(d.key) || {}).presets || []`. Empty: when `!quiet`,
     `ui.showInformationMessage(\`Team plugins: ${labelOf(d)} declares no presets.\`)`; return.
   - `user = userSelection()`; per preset: `ids = preset.enable.map((id) => \`${d.name}:${id}\`)`,
     `changes = presets.presetChanges(catalog, user, ids)`, plugin names = the owners' `pluginName`s of `ids` that are
     in `catalog` (catalog order); item `{ label: preset.name, description: preset.description, detail:
     presets.rowDetail(names, changes), picked: preset.name === preselect, preset }`.
   - `placeHolder`: `Presets of <label> to enable (Esc: pick plugins in the view yourself)`; when `preselect` is
     non-empty and no preset has that name: `<label> has no preset named <preselect>. Presets to enable (Esc: pick
     plugins in the view yourself)`.
   - `picked = await ui.showQuickPick(items, { canPickMany: true, placeHolder, ignoreFocusOut: true })`; `undefined` or
     empty -> return.
   - `names = picked.map((i) => i.preset.name)`; `ids` = the union of their prefixed ids (first occurrence wins);
     `before = userSelection()`; `changes = presets.presetChanges(catalog, before, ids)`.
   - No change (`items` and `plugins` empty): `ui.showInformationMessage(\`Team plugins: everything in ${names.join(',
     ')} is already enabled.\`)`; return.
   - `confirm = presets.confirmText(names, labelOf(d), changes)`; when non-null: `ui.showWarningMessage(confirm.message,
     { modal: true, detail: confirm.detail }, 'Enable')`; anything but `'Enable'` -> return.
   - Write `enabled` and `excluded` that differ from `before` with `cfg().update(key, value, Global)` (as `enableNew`).
     Log `applied preset(s) <names> of <label>`. Then the ids that `selection.isDisabledByProject(catalog,
     selection.effective(catalog, changes.user, projectOverrides()), id)` -> `warnProjectDisabled(list)` when any; else
     `ui.showInformationMessage(\`Team plugins: enabled ${names.join(', ')} from ${labelOf(d)}.\`)`.
3. Pending after an add: in `doApply`, right after the line that merges the catalog (795), for each `d` of `descs` with
   `!d.duplicateOf`, `d.normalized`, `pendingPresets.has(d.normalized)`, `!stateOf(d.key).syncing`, and
   `catalogs.get(d.key)` present with `!missing`: take the preselect value, `pendingPresets.delete(d.normalized)`, and
   when that catalog has presets, start `offerPresets(d, { preselect, quiet: true })` without awaiting it (outside the
   queue: `setTimeout(() => offerPresets(...).catch((err) => log(\`cannot offer the presets of ${labelOf(d)}:
   ${err.message}\`)), 0)`). Comment why: the picker waits for the user, and applying a preset needs the queue. A
   repository whose clone failed stays pending until a later apply reads it in this window.
4. Where repositories are added (set the entry before the settings update, delete it when the update throws, as
   `pendingRevealRepos` in `handleInviteUri`):
   - `teamPlugins.addRepository` (5431): `pendingPresets.set(normalizeUrl(value.trim()), '')`. Only when
     `addRepositoryEntry` really adds it: make `addRepositoryEntry` return `true` when it added the entry, `false` when
     it was already there (other callers ignore the value), and delete the pending entry on `false`.
   - `handleInviteUri`: `pendingPresets.set(normalized, parsed.preset)` next to `pendingRevealRepos.add`, same
     try/catch.
   - `addLocalRepositoryCommand`: `pendingPresets.set(normalized, '')` before its `config.update`, deleted on throw.
   - Not for `teamPlugins.addProjectRepository`, the project-repository notification, or Create team repository.
5. `handleInviteUri`, repository already followed: when `parsed.preset` is non-empty and that repository's catalog has
   presets (`descs.find((x) => x.key === existing.key)` for the name), after `revealRepo` call `await offerPresets(desc,
   { preselect: parsed.preset })` instead of the "already configured" message. Otherwise the message as today.
6. `handleInviteUri`, new repository: when `parsed.preset` is non-empty, add the line `Preset: <preset>` after the
   branch line; the last line becomes `Team plugins will clone this repository with your git credentials. Its plugins
   stay unticked until you pick a preset or enable them in the Team Plugins view.` (with or without a preset).
7. `copyInviteLinkCommand`: after the target check, when `(catalogs.get(d.key) || {}).presets` is non-empty:
   `ui.showQuickPick([{ label: 'No preset', description: 'your teammate still sees every preset' }, ...presets.map((p)
   => ({ label: p.name, description: p.description, preset: p.name }))], { placeHolder: \`Preset the invite link to
   ${labelOf(d)} pre-selects\` })`; `undefined` -> return. Pass `preset` to `buildInviteLink`. The message becomes
   `Team plugins: copied invite link for <label> (preset <name>) to the clipboard.` with a preset, unchanged without.
8. `teamPlugins.applyPreset` -> `applyPresetCommand(arg)`: `d = await pickRepo(arg, { filter: (x) => x.kind !==
   'drafts' && isActive(x), placeHolder: 'Repository to apply a preset of' })`; none -> return;
   `offerPresets(descs.find((x) => x.key === d.key) || d)`.
9. `teamPlugins.savePreset` -> `savePresetCommand(arg)`:
   - `d = await pickRepo(arg, { filter: (x) => authoringTargets().some((t) => t.key === x.key), placeHolder:
     'Repository to save a preset in' })`; none -> return. Use the matching `authoringTargets()` descriptor.
   - `ids = presets.presetOfSelection(catalog, userSelection(), d.key)`; empty -> info `Team plugins: nothing of
     <label> is ticked. Tick its plugins or items, then save them as a preset.`; return.
   - `file = path.join(d.dir, '.cursor-plugin', 'marketplace.json')`; `text` = its content or `null` when missing
     (`fs.readFileSync(file, 'utf8')`); `m = presets.editableMarketplace(text)`; error -> `ui.showErrorMessage(\`Team
     plugins: ${m.error}\`)`; return.
   - `existing = Object.keys(m.obj.teamPresets || {})`. When non-empty, a quick pick: `existing.map((n) => ({ label:
     \`Replace ${n}\`, description: <its description when a string>, name: n }))` then `{ label: 'New preset…' }`,
     `placeHolder: \`Save your selection of ${labelOf(d)} (${ids.length} plugin(s) or item(s)) as\``; `undefined` ->
     return.
   - New: `ui.showInputBox({ prompt: \`Name of the new preset in ${labelOf(d)}\`, ignoreFocusOut: true, validateInput:
     (v) => authoring.nameError(v.trim()) || null })`; `undefined` -> return. A taken name (in `existing`) asks
     `ui.showWarningMessage(\`Replace the preset ${name} of ${labelOf(d)}?\`, { modal: true }, 'Replace')`; not
     `'Replace'` -> return.
   - Description: `ui.showInputBox({ prompt: \`Description of the preset ${name} (optional)\`, value: <the existing
     description when replacing, else ''>, ignoreFocusOut: true })`; `undefined` -> return.
   - Write: `await flushPartials()`, then `enqueue(() => withRepoLock(d, () => { ... }))`: `authoring.destinationError(
     d.dir, file)` -> `{ error }`; re-read the text (null when missing), re-run `editableMarketplace` (error -> return
     it); `fs.mkdirSync(path.dirname(file), { recursive: true })`; `authoring.publishFile(file, presets.savePreset(text,
     name, value))`; return `{}`. Catch a thrown error into `{ error: err.message }`.
   - Result `null` (busy, already warned) -> return; `error` -> `ui.showErrorMessage(\`Team plugins: ${error}\`)`.
     Then `await apply()`, log `saved preset <name> in <label>`, and the message as the end of the rename command:
     managed -> `Saved the preset ${name} in ${labelOf(d)}: it is in the repository's Local changes. Commit and push to
     share it.` with button `Commit and push` (runs `teamPlugins.commitAndPush` with `{ repo: d.key }`); local -> `Saved
     the preset ${name} in your clone ${d.dir}: commit and push it with your own git tools.` Factor the two messages of
     the rename command and these into one helper `offerPublish(d, what)` (`what`: `Renamed X to Y` / `Saved the preset
     N` / `Removed the preset N`) so the three share it.
10. `teamPlugins.removePreset` -> `removePresetCommand(arg)`: same repository pick (`placeHolder: 'Repository to remove
    a preset from'`), read and `editableMarketplace` as Save; no preset -> info `Team plugins: <label> declares no
    presets.`; quick pick of the names (`description`: their description), `placeHolder: 'Preset to remove'`; confirm
    `ui.showWarningMessage(\`Remove the preset ${name} from ${labelOf(d)}?\`, { modal: true, detail: 'People who
    already applied it keep what it enabled.' }, 'Remove')`; write `presets.removePreset(text, name)` the same way
    (the name gone from the re-read file -> `{ error: \`${name} is no longer in marketplace.json.\` }`); then
    `apply()`, log, `offerPublish(d, \`Removed the preset ${name}\`)`.
11. Register the three commands next to `teamPlugins.copyInviteLink` (5442).
12. Test seam (`showQuickPick`, 6208-6219): add `picked: items.filter((i) => i && i.picked).map(pickLabel)` and
    `canPickMany: !!(options && options.canPickMany)` to the record (both only for the live scenarios).

### `package.json`

- Commands (category `Team Plugins`): `teamPlugins.applyPreset` "Apply preset…", `teamPlugins.savePreset` "Save my
  selection as preset…", `teamPlugins.removePreset` "Remove preset…".
- `view/item/context`: the three, with the `when` of `teamPlugins.copyInviteLink` (managed and local repositories), in
  a new group `1_presets` (`@1` Apply, `@2` Save, `@3` Remove).

## Impact

- `readCatalog`'s new `presets` field and warnings: callers that compare whole catalogs or warning lists in tests
  (`test/catalog.test.js`, `test/make-test-repo.test.js` `assertBaseline` checks `warnings` is `[]`: the fixture has no
  `teamPresets`, so unchanged). `confirmChecks` (extension.js 5850) gets the preset warnings through
  `catalog.problems` with no change. The view's repository problems and diagnostics (extension.js 2268) show them with
  no change.
- `parseInviteUri`'s result gains `preset`: `test/invite.test.js` cases that `deepEqual` the result need `preset: ''`.
- `addRepositoryEntry` returns a boolean: its other callers (952, 2877, 5113, 5447) ignore it; no change.
- The rename command's two closing messages move into `offerPublish`: same texts and button (check `test/live/
  rename.live.js` still matches).
- `test/live/invite-link.live.js`: the team-two bare gets presets (below), so its confirm step now meets the picker
  after the clone; the responder returns `undefined` for quick picks there, so "starts unticked" still holds.

## Not handled

- Drafts (no menu entries, `pickRepo` filters); presets spanning repositories; applying to a project; following a
  preset after it is applied; an `exclude` list; a Presets node in the tree. README says presets enable once and that
  later changes need **Apply preset…** again.
- A pending picker is in memory: a window reload before the first successful read loses it (Apply preset… remains).
- Duplicate keys inside `teamPresets`: `setMember` replaces the last one (as `JSON.parse` reads it); earlier copies
  stay.

## Tests

`test/presets.test.js` (new). Build catalogs with `mergeCatalogs` over the fixture's `readCatalog` (repository name
`team-test`) or small hand-made catalogs.

- `parsePresets`:
  - `undefined` -> `{ presets: [], problems: [] }`; `[]` and `"x"` -> one problem `marketplace.json: "teamPresets" is
    not an object`.
  - the **Format** sample on the fixture -> both presets, enable as written, no problem.
  - `{ "Bad_Name": { "enable": ["review"] } }` -> no preset, the invalid-name message (with `NAME_RULE`).
  - `{ "a": 3 }`, `{ "a": { "enable": "review" } }`, `{ "a": {} }`, `{ "a": { "enable": [1] } }` -> no preset, the
    matching message.
  - `{ "a": { "description": 5, "enable": ["review"] } }` -> preset `a`, description `''`, the description message.
  - `{ "a": { "enable": [" docs ", "docs", "api", "review/mcp/lint"] } }` -> enable `["docs", "review/mcp/lint"]`,
    one problem `marketplace.json: preset "a": no plugin or item "api" in this repository`.
  - key order kept (`writer` before `reviewer` when written so).
- `presetChanges` (fixture merged as `team-test`):
  - empty selection, `["team-test:review"]` -> `user.enabled` `["team-test:review"]`, 7 items, plugins `[review]`.
  - `review` enabled with `review/skills/security-check` excluded, ids `["team-test:review"]` -> `excluded` `[]`,
    items = only `security-check`, plugins `[]` (design review: ticks fully).
  - `review` enabled with `review/skills/code-review` excluded, ids `["team-test:review/skills/code-review"]` ->
    `excluded` `[]`, `enabled` still `["team-test:review"]`.
  - other exclusions untouched: `review` enabled, `security-check` and `style.mdc` excluded, ids
    `["team-test:review/skills/security-check"]` -> `excluded` `["team-test:review/rules/style.mdc"]`.
  - already ticked -> `user` equal to the input, `items` and `plugins` empty.
  - unknown id `team-test:api` -> skipped, no change.
  - never unticks: `docs` enabled, ids `["team-test:review/skills/code-review"]` -> `docs` still enabled.
  - a plugin without children (hand-made catalog) -> listed in `plugins`, `items` empty.
- `rowDetail`: nothing new -> `review · already enabled`; 7 items with MCP servers -> starts `review · adds 7 items`,
  contains `tokens per chat` when the cost is above 0, ends ` · runs commands (MCP servers or hooks)`; one item ->
  `adds 1 item`; empty names -> starts `nothing in this repository`.
- `confirmText`: items without mcp/hooks -> `null`; the reviewer change -> message `Enable reviewer from team-test?`,
  detail `MCP servers it turns on: review/mcp/lint, review/mcp/tickets\nThey run commands on your machine.`; a hooks
  item (hand-made child `{ id: 'r:p/hooks', kind: 'hooks' }` in plugin `p`) -> a `Hooks it turns on: p` line.
- `presetOfSelection`: `review` fully ticked + `docs/skills/write-readme` ticked -> `["review", "docs"]` (docs has one
  item, so it is full); `review` enabled with `security-check` excluded -> the 6 other review ids (catalog order,
  unprefixed); nothing ticked -> `[]`; ids of another repository (second merged catalog `team-two`) are left out.
- `renamePresetIds`: `review` -> `critique` rewrites `review` and `review/skills/code-review`, not `reviewer/x`;
  item rename `docs/skills/write-readme` -> `docs/skills/readme` exact; a rename that makes a duplicate drops it; a
  malformed preset (`3`, `{ enable: "x" }`) and a non-object `raw` come back unchanged; key order kept.
- `editableMarketplace`: `null` -> `{ obj: {} }`; conflict markers, invalid JSON, `[]`, `{"teamPresets": []}` -> the
  four errors in the order given (a text with both markers and invalid JSON gives the markers error); BOM + valid
  JSON -> ok.
- `savePreset`: `null` -> exactly `{\n  "teamPresets": {\n    "a": {\n      "enable": [\n        "review"\n      ]\n    }\n  }\n}\n`;
  no `teamPresets` -> added at the end, the rest of the text unchanged; replacing `writer` in the sample keeps `writer`
  where it was and `reviewer` byte-identical; empty description -> no `description` key; CRLF text -> CRLF kept.
- `removePreset`: one of two removed (the other unchanged); the last one removed -> no `teamPresets` key, and the
  result parses to the original object without it.

`test/jsonc.test.js` (add): `setMember` adds when absent (same as `addMember`); replaces a nested object value in place
with the key line's indentation; keeps a `//` comment before the member and a `/* */` comment after it; CRLF text keeps
CRLF; two members with the same name -> the last replaced, the first unchanged.

`test/catalog.test.js` (add): a temporary copy of the fixture whose `marketplace.json` has the sample presets plus
`"x": { "enable": ["api"] }` -> `presets` names `["reviewer", "writer", "x"]`, `x.enable` `[]`, and a `problems` entry
`{ file: <marketplace.json>, line: 0, severity: 'warning', message: 'marketplace.json: preset "x": no plugin or item
"api" in this repository' }`; the fixture as is -> `presets` `[]`; a missing folder -> `presets` `[]`.

`test/checks.test.js` (add): `pushProblems` on that catalog includes the preset warning with `changed: []`.

`test/invite.test.js` (add/adjust): `buildInviteLink({ url, preset: 'writer' })` ends `&preset=writer`; with branch
and preset, `branch` comes first; `preset: 'Bad_Name'` throws `Invalid preset name`; round trip through
`parseInviteUri` (a uri object whose query is decoded once, as the existing tests build it) gives `preset: 'writer'`;
a link without preset -> `preset: ''`; `preset=Bad_Name` -> `{ ok: false, error: 'Invalid preset name.' }`.

`test/rename.test.js` (add): a repository copy whose `marketplace.json` has `teamPresets` `{ "p": { "enable":
["review", "review/skills/code-review", "docs"] } }`: `renamePlugin` review -> critique rewrites them to `critique`,
`critique/skills/code-review`, `docs`, beside the `renamed` record; `renameItem` of skill `code-review` -> `review-code`
rewrites only that entry. A marketplace without `teamPresets` gets no such key.

`test/make-test-repo.test.js` (add): `makeTestRepo(target, { presets: SAMPLE_PRESETS })` -> the clone's catalog has
the two presets and no warning; with `name` too, both apply.

`test/live/presets.live.js` (new scenario, `timeoutSec: 180`):
- setup: `team.git` = `makeTestRepo(..., { presets: SAMPLE_PRESETS })` (`team-test`), configured in
  `teamPlugins.repositories`, `teamPlugins.enabled: []`; `team-two.git` = `{ name: 'team-two', presets:
  SAMPLE_PRESETS }` (not configured); `team-three.git` = `{ name: 'team-three', presets: SAMPLE_PRESETS }` cloned with
  git into `<ctx.repos>/team-three` (a working folder, for Add local repository). Return the paths in `data`.
- steps (each with `hook.clearCalls()` first and `t.idle()` after a change):
  1. Apply preset… (`teamPlugins.applyPreset` with `{ kind: 'repo', key }`), answer the quick pick with `['writer']`:
     the record has `canPickMany: true`, items `['reviewer', 'writer']`, placeholder `Presets of team-test to enable
     (Esc: pick plugins in the view yourself)`; no `showWarningMessage`; `enabled` contains `team-test:docs` and
     `team-test:review/skills/code-review`; an info message `Team plugins: enabled writer from team-test.`
  2. Apply `reviewer`, answer the modal with `undefined`: modal `Enable reviewer from team-test?` whose detail contains
     `review/mcp/lint, review/mcp/tickets`; settings unchanged. Again with `Enable`: `enabled` contains
     `team-test:review`, `t.find('plugin:team-test:review').checked === true`.
  3. Set `excluded` to `['team-test:review/skills/security-check']`, apply `reviewer` (answer `Enable` if asked):
     `excluded` is `[]`. Apply `reviewer` again: info `Team plugins: everything in reviewer is already enabled.`
  4. Save my selection as preset… answering `New preset…`, name `mine`, description `Mine`: the clone's
     `marketplace.json` has `teamPresets.mine` = `{ description: 'Mine', enable: ['review', 'docs'] }`, `reviewer` and
     `writer` unchanged; info message starts `Saved the preset mine in team-test` with buttons `['Commit and push']`;
     `t.waitFor` the node `change:<key>|.cursor-plugin/marketplace.json`.
  5. Save again answering `Replace mine`, description input record `value` is `Mine`, answer `Mine 2`: description
     updated, `mine` still after `writer` (key order `reviewer, writer, mine`).
  6. Remove preset… answering `mine` and `Remove`: no `mine` key; `reviewer` and `writer` still there.
  7. Copy invite link, answer the preset pick with `writer`: the pick items are `['No preset', 'reviewer', 'writer']`;
     the clipboard text ends `&preset=writer`.
  8. Add repository (`teamPlugins.addRepository`, input box answered with the `team-two.git` path), answer the
     preset pick with `['reviewer']` and the modal with `Enable`: `t.waitFor` `enabled` containing `team-two:review`;
     the pick's placeholder names `team-two`.
  9. Add local repository (`teamPlugins.addLocalRepository`, `showOpenDialog` answered with `[vscode.Uri.file(<the
     team-three folder>)]`), answer the preset pick with `undefined`: the pick was shown (placeholder names
     `team-three`), `enabled` has no `team-three:` id.
- Add the scenario to `docs/development.md`'s scenario list.

`test/live/invite-link.live.js` (adjust): `team-two.git` built with `presets: SAMPLE_PRESETS`.
- The confirm step uses `buildInviteLink({ url: repoTwoUrl, preset: 'writer' })`; the modal detail contains `Preset:
  writer`; after the clone a quick pick is recorded with `picked` `['writer']` (answered `undefined`), and the plugins
  start unticked as before.
- New step: the same link again (team-two now followed): no "already configured" message; a quick pick with `picked`
  `['writer']`, answered with `['writer']`: `enabled` contains `team-two:docs` and `team-two:review/skills/code-review`.
- New step: `buildInviteLink({ url: repoTwoUrl, preset: 'nope' })` -> the pick's placeholder starts `team-two has no
  preset named nope.` (answer `undefined`).
- Update its top comment.

## Keep in step

- `README.md`: a **Presets** subsection after **Invite link** (what a preset is; the picker after Add repository,
  Add local repository and invite links; **Apply preset…**; the confirmation for MCP servers and hooks; applying only
  adds and ticks the preset's plugins and items fully, enables once, rerun to get a preset's newer contents; champions:
  **Save my selection as preset…** / **Remove preset…** write `marketplace.json`, then **Commit and push**; the
  `teamPresets` format with the sample). In **Invite link**: the link can pre-select a preset (Copy invite link asks),
  and "with plugins unticked" -> "with plugins unticked unless you pick a preset". In **Getting started** step 4 add
  "or pick one of the repository's presets".
- `docs/development.md`: presets internals near the `renamed` record (lines ~536-556): `lib/presets.js`, `readCatalog`
  `presets` and the warnings, the pending picker (`pendingPresets`, opened from `doApply` outside the queue), the
  lazy require, `setMember`, renames rewriting `teamPresets`; the `presets` scenario and the `invite-link` change in
  the scenario list (~216); the `preset` parameter next to the invite link description.
- `docs/code-shape.md`: in the invite-link paragraph (~343-352), `preset` is double-encoded like `url` and validated
  with the plugin name rule, and a link for a followed repository opens the picker (still confirmed); a new line on
  why `catalog.js` requires `presets` lazily and why the picker starts outside `enqueue`.
- `AGENTS.md` layout: add `presets` to the `lib/` list (`parsePresets`, `presetChanges`, `rowDetail`, `confirmText`,
  `presetOfSelection`, `renamePresetIds`, `editableMarketplace`, `savePreset`, `removePreset`: the repository's
  presets), `setMember` in `jsonc`, `presets` in `readCatalog`'s description, `make-test-repo.js` `--presets`, the
  `presets.live.js` scenario if scenarios are listed. Keep it under 24,000 bytes.
- `package.json`: commands and menus above. No version change.

## Commands

```
node --check extension.js
node scripts/test.js
node scripts/test.js presets jsonc catalog checks invite rename make-test-repo
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js presets invite-link rename
```

By hand: `node -e "const p=require('./lib/presets');console.log(p.savePreset(null,'a',{enable:['review']}))"`.

## Hand checks

Only the look the scenarios can't show. The setup installs the build in the test Cursor (no OK needed), backs up its
settings, builds `<scratchpad>/team-plugins.git` with `node scripts/make-test-repo.js <scratchpad>/team-plugins.git
--presets` and `<scratchpad>/team-two.git` with `--name team-two --presets`, serves the first over HTTP (a node script
calling `startOpenGitServer` of `test/live/open-git-server.js` on the scratch folder, left running in a terminal tab:
**Copy invite link** refuses a local path) and puts only its `http://127.0.0.1:<port>/team-plugins.git` URL in
`teamPlugins.repositories` (`teamPlugins.enabled` empty). Corrected during the hand check: the first setup configured
the local path and Test 2 stopped at "Invite links only support network Git URLs".

### Test 1: the preset picker and its confirmation
Window: any
1. In the Team Plugins view, right-click the `team-test` row.
2. Pick `Apply preset…`.
3. Look at the two rows, then tick `reviewer` and press `Enter`.
4. Click `Enable` in the dialog.

Expected:
- 👁 The menu groups Apply preset…, Save my selection as preset…, Remove preset… together.
- 👁 Each row shows the name, its description beside it, and a second line like `review · adds 7 items · ~… tokens per
  chat · runs commands (MCP servers or hooks)`; the rows have checkboxes.
- 👁 The dialog asks `Enable reviewer from team-test?` and lists `review/mcp/lint, review/mcp/tickets`.
- 👁 `review` is ticked in the view.
- 📋 `teamPlugins.enabled` contains `team-test:review`.

### Test 2: an invite link pre-selects its preset
Window: any
1. Right-click the `team-test` row and pick `Copy invite link`.
2. Pick `writer`.
3. In a terminal, run `cursor --open-url "<paste the link>"` (Ctrl+V).
4. Answer Cursor's "Allow … to open this URI?" with `Open` if it asks.

Expected:
- 👁 The preset picker opens with `writer` already ticked (no "already configured" message).
- 👁 Press `Esc`: nothing changes.
- 📋 The log has no `applied preset` line after step 4.

### Test 3: saving and removing a preset
Window: any
1. Right-click the `team-test` row and pick `Save my selection as preset…`.
2. In the list, pick `New preset…` (don't type anything in the list).
3. In the box `Name of the new preset in team-test`, type `mine`, press `Enter`.
4. In the box `Description of the preset mine (optional)`, type `My set`, press `Enter`.
   (Split during the hand check: one step held three actions, and the name went into the list's filter.)
4. Look at the `Local changes` group of `team-test`.
5. Right-click the `team-test` row, pick `Remove preset…`, pick `mine`, click `Remove`.

Expected:
- 👁 After step 3 a message `Saved the preset mine in team-test: …` with a `Commit and push` button (don't click it).
- 👁 `Local changes` lists `.cursor-plugin/marketplace.json` after step 4.
- 👁 After step 5 a message `Removed the preset mine …`; the `Local changes` entry goes away.
- 📋 The clone's `marketplace.json` has no `mine` and equals the committed file (`git diff` empty).

### Test 4: the picker after Add repository
Window: any
1. Click `+` (Add repository) in the view's title bar.
2. Paste the `team-two.git` path from Ready for you, press `Enter`.
3. Wait for the clone; when the preset picker opens, press `Esc`.

Expected:
- 👁 The picker opens by itself once `team-two` appears, placeholder `Presets of team-two to enable (Esc: pick plugins
  in the view yourself)`.
- 👁 `team-two`'s plugins stay unticked.

Cleanup: `settings diff` (only the test's repositories and `enabled`), `settings restore`, `settings diff` (no
difference), remove the two bare repositories; `git status` in the managed clone of `team-test` is gone with the
settings (its storage folder may stay).

## Don't

- No commit, no push, no branch change. Don't edit the request or this plan.
- No change outside the files listed here without reporting it (`extension.js`, `package.json`, `lib/presets.js`,
  `lib/catalog.js`, `lib/jsonc.js`, `lib/invite.js`, `lib/rename.js`, `scripts/make-test-repo.js`, the tests named,
  `test/live/presets.live.js`, `test/live/invite-link.live.js`, `README.md`, `docs/development.md`,
  `docs/code-shape.md`, `AGENTS.md`).
- No dependency, no TypeScript, no bundler; nothing under `lib/` or `scripts/` requires `vscode`.
- Don't require `./presets` at the top of `lib/catalog.js` (load-time cycle through `authoring`).
- Never call `offerPresets` from inside `enqueue` (it waits for the user; a deadlock once applying needs the queue).
- Edit files with the Edit tool, never `sed -i` (CRLF working copies).
- Don't run the hand checks. Run the live scenarios named in **Commands** (allowed without asking).
- Fix every Biome warning before finishing (an unused parameter is removed or prefixed with `_`).

## Changes after review

Review by the main session and by Antigravity (agy, gemini-4-neon-medium), 2026-12-09; the code now does this:

- Not a deadlock (the **Don't** line above and the plan's wording): applying a preset writes settings and doesn't wait
  for the queue; a picker inside `enqueue` would make every apply and sync wait behind it. The code comment and
  docs/code-shape.md say so.
- `lib/presets.js` strips a BOM with a `stripBom` helper (the implementer had written a literal BOM inside regexes).
- `pendingPresets` values are `{ preset, synced }`. `doRefresh` sets `synced` once it has synced the repository, and
  `openPendingPresets` makes a managed repository wait for it: a clone left on disk from an earlier add could open the
  picker with old presets before the sync. Local repositories don't wait.
- `offerPresets` refuses a repository that is not loaded (`!isActive(d)`: listed twice, or hidden by another of the
  same name, whose plugins its prefixed ids would tick), with an info message unless `quiet`; `openPendingPresets` drops
  a hidden repository's pending entry. `pickRepo` skips its filter when the menu passes the repository, so Apply
  preset… relies on this.
- After the MCP/hooks confirmation, `offerPresets` reads `userSelection()` again and recomputes `presetChanges` on the
  catalog the dialog was built from (another window may have changed the lists while the dialog was open; a sync in
  between must not enable what the dialog didn't name).
- `handleInviteUri`, repository already followed, with `preset`: when the repository's catalog isn't read yet (Cursor
  started the extension for the link), the preset goes to `pendingPresets` (`synced: true`) instead of the "already
  configured" message. New repository: when `addRepositoryEntry` returns `false` (added meanwhile in another window),
  both pending entries are cleared.
- Second agy round (same conversation): the five fixes above hold; one gap from the cold-start one. A pending entry
  from such a link carries `link: { branch }`; `openPendingPresets` then shows the "already configured" message when
  the repository declares no presets, and calls `offerPresets` without `quiet` otherwise (so a hidden repository gets
  the "not loaded" message), as the warm path does.
- `editMarketplace` reports a write failure with `authoring.publishError` (names a temporary file left behind).
- `rowDetail` returns just `nothing in this repository` when the preset names nothing the repository has.
- Tests added: `parsePresets` with valid presets beside skipped ones, `savePreset` on an empty `teamPresets`, an
  unconditional token-cost check in the `rowDetail` test; in `presets.live.js`, Save refused while nothing is ticked,
  `reviewer` and `writer` picked together (union, combined confirmation and message), and a new preset with a taken
  name declined at the replace question.
- Not covered by a test (needs Cursor started by a link, or two repositories of one name in a live run): the cold-start
  pending entry and the hidden-repository refusal.
- `test/live/open-git-server.js` (implementer's deviation): the HTTP git server moved out of `invite-link.live.js`, as
  Copy invite link needs a network URL.
