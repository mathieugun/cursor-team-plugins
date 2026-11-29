# Plan: 30. Declared skill and rule paths

## Context

- Repository: cursor-team-plugins (plain JavaScript, CommonJS, no dependency, no build step).
- Request: `30-declared-skill-and-rule-paths.md`. Branch: `request/30-declared-skill-and-rule-paths` (from `main`).
- Workflow notes: `.claude/implement.md`. Developer notes: `AGENTS.md`, `docs/code-shape.md`, `docs/development.md`.
- Version: `package.json` stays `0.9.3` (bumped only at release, on `main`).
- Files and functions involved (lines as of `main` 35a5b4f):
  - `lib/catalog.js`: `readChildren` (283-385: default `skills/` 297-312, default `rules/` 313-327, `markDuplicates` 261-281,
    `itemChild` 246-259, `readScripts` 128-160), `readCatalog` (389-548: manifest read 487-506, `customPaths` 540-544).
  - `lib/hooks.js`: `manifestOptions` (176-201, not exported), `readHooks` (217-241), exports (273).
  - `lib/materialize.js`: `excludedPrefixes` (206-217), `selectedPrefixes` (220-225), `syncCopy` (428-...: `excluded`
    452-464, `source()` 465-477).
  - `lib/updates.js`: `itemPath` (64-66), `committedPresence` (152-169).
  - `extension.js`: `openItemDiff` (1182-1207), `renameCommand` (2638-2732), `newItemCommand` (2401-2523, uses
    `declaredPathsError` at 2420), share command (2824-2830).
  - `lib/authoring.js`: `declaredPathsError` (84-90).

## Measured facts (don't measure them again)

Cursor 3.32.10 (`resources/app/package.json`), Node 24.22.1, Windows, 2026-11-29. Method: read
`resources/app/extensions/cursor-agent-host/dist/4846.js` (modules 34846, 72467, 75761, 2976, 66401) and ran Cursor's own
extension-plugin loader (`72467.Y_`, which `_loadExtensionPluginContent` calls as `Y_(dir, basename, {...})`) under Node 24
on fixture plugins; two runs gave identical output.

1. **Declared kinds replace the default folder, per kind.** `75761.discoverAllComponents`: `void 0 !== n?.skills ?
   discoverFromManifestPaths(...) : o.has("skills") ? discoverSkills("skills") : []` and the same for `rules`. Any valid
   declared `skills` (string, array, `[]`, missing path) ignores `skills/` and a root `SKILL.md`; `rules/` is unaffected,
   and the reverse for `rules`.
2. **Manifest**: candidates `.cursor-plugin/plugin.json`, `.claude-plugin/plugin.json`, `plugin.json` in that order
   (`2976.X7`), strict `JSON.parse` (a BOM or a comment fails), zod schema (`name` required and matching
   `/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/`, metadata validated, `skills`/`rules` must be `string | string[]`, unknown keys
   allowed). An invalid file, a symlinked file, or one with only `name` (or only `name` + `version`/`homepage`/`repository`)
   falls through to the next candidate; with no usable one, the default folders. This is what `lib/hooks.js`
   `manifestOptions` already implements (request 28): reuse it, don't reimplement it.
3. **String vs array** (`75761.discoverFromManifestPaths`; leading `./` stripped once with `/^\.\//`, a trailing `/`
   stripped):
   - `skills` string `"<dir>"`: the direct subfolders of `<dir>` holding a `SKILL.md` (one level, not recursive). A
     single-skill folder or a `SKILL.md` path gives nothing. `""`, `"."`, `"./"` = the direct subfolders of the plugin root.
   - `skills` array entry `<e>`: `f = e.endsWith("SKILL.md") ? e : "<e without trailing />/SKILL.md"`; if `f` is a file,
     that one skill (its subfolders are not scanned); else the direct subfolders of `<e>` holding a `SKILL.md`.
     A root `SKILL.md` reached through `["."]` is named `frontmatter name || "."`; reached through `["./SKILL.md"]`,
     `["SKILL.md"]` or `["./"]` it loads **only** when its frontmatter has a non-empty `name:`.
   - `rules` string `"<dir>"`: every file below `<dir>`, recursively, whose name ends with `.md`, `.mdc` or `.markdown`
     (case-sensitive: `.MDC`, `.txt` are not read). A file path gives nothing. `""`, `"."` = the whole plugin folder.
   - `rules` array entry: a file path only (a folder entry is skipped silently), any extension.
4. **Outside paths** (`2976.B9`: `!p.includes("..") && !isAbsolute(p) && !p.includes("://")`; `72467.L` + `66401.z`
   realpath containment): an entry containing `..` (even `./has..dots`), an absolute path (POSIX or Windows, even one
   pointing inside), a URL, or a link resolving outside the plugin folder is skipped; in an array only that entry, the
   valid siblings still load; the default folder is not used instead. Links resolving inside the plugin folder are
   followed (a visited set stops loops).
5. **Duplicates**: discovered skills and rules are de-duplicated per plugin by normalised name
   (`frontmatter name || fallback`, lower-cased like `checks.skillKey`), first seen wins. A rule's fallback is its file
   name without `/\.(md|mdc|markdown|txt)$/i`; a skill's is its folder name.
6. Backslashes in a declared path work on Windows only (`path.join`); not tested elsewhere.
7. A file can be both a skill and a rule (`"rules": "."` also reads every `SKILL.md`).
8. From notes, not checked again: Cursor watches a registered folder (no re-registration on an edit); a partial copy is a
   registered folder of its own.

## Design

### D1. Which manifest

- Export `manifestOptions` from `lib/hooks.js` and make it also return the parsed `manifest` of the file it picks:
  `{ file, manifest, hooks, candidate }` (and `{ candidate }` when none). `readHooks` is unchanged otherwise.
- `readCatalog` keeps reading `.cursor-plugin/plugin.json` as today (BOM stripped) for `name`, `displayName`, `version`,
  `description`, and for the `commands`, `agents`, `mcpServers` checks of `readChildren` (unchanged: out of scope).
- For `skills` and `rules` it uses `active = manifestOptions(folder)`: the kind is **declared** when
  `active.manifest && active.manifest[kind] !== undefined`. Otherwise the default folder is read exactly as today.
- `plugin.customPaths`: a kind is listed when the `.cursor-plugin/plugin.json` read today declares it **or**, for `skills`
  and `rules`, when `active.manifest` declares it. Keep the order `['skills', 'rules', 'commands', 'agents', 'mcpServers']`.

### D2. Reading a declared path (new code in `lib/catalog.js`)

For each declared kind, the entries are `[value]` for a string, the array for an array. For each entry `raw`, in order:

1. **Refused** when `typeof raw !== 'string'` (cannot happen after `manifestOptions`; skip silently) or when
   `raw.includes('..') || raw.includes('://') || path.isAbsolute(raw) || path.posix.isAbsolute(raw) ||
   path.win32.parse(raw).root !== ''`.
2. `rel = raw.replace(/^\.\//, '').replace(/\/$/, '')`; `target = path.join(dir, rel)`. Refused when `target` is not
   inside `dir` lexically (`catalog.inside`, or equal to `dir`), or when `fs.realpathSync(target)` succeeds and is not
   inside (or equal to) `realpathSync(dir)`. A broken link at `target` (lstat succeeds, realpath fails) is refused too.
   A path that does not exist (lstat ENOENT) is skipped **without** a problem.
3. A refused entry adds the warning `${pluginName}: plugin.json: ${kind} path "${raw}" is outside the plugin folder, so
   Cursor skips it` and the plugin problem `{ file: active.file, line: 0, severity: 'error', message: '${kind} path
   "${raw}" is outside the plugin folder, so Cursor skips it' }` (`kind` is `skills` or `rules`). Nothing else from it.
4. What it reads (fact 3), with these helpers:
   - `skillFolders(base)`: the entries of `base` sorted with `byName`, that are a folder or a link to a folder, whose
     realpath is inside the plugin's realpath, and that hold a `SKILL.md` file. Not recursive.
   - `ruleFiles(base)`: walk `base` recursively, entries sorted with `byName` at each level (files and folders together,
     a folder walked where it sorts), skipping `.git`, skipping any entry whose realpath is outside the plugin's
     realpath, skipping a folder whose realpath was already visited (loops); keep files (or links to files) whose name
     ends with `.md`, `.mdc` or `.markdown` (case-sensitive).
   - skills string: `skillFolders(target)`. skills array: `f = rel.endsWith('SKILL.md') ? target : path.join(target,
     'SKILL.md')`; if `f` is a file (and its realpath is inside): that one skill; else `skillFolders(target)`.
   - rules string: `ruleFiles(target)` (only when `target` is a folder). rules array: `target` when it is a file (or a
     link to one, realpath inside), else nothing.
5. **Same file twice** (overlapping entries, e.g. `["./a", "./a/s1"]`): keep the first, drop later ones silently. The key
   is the plugin-relative POSIX path of the item's file (`SKILL.md` for a skill, the file for a rule).

### D3. Ids, names, root skill

- Default folders unchanged: `<plugin>/skills/<folder>`, name `<folder>`; `<plugin>/rules/<file>`, name = file without
  `.mdc`/`.md`.
- Declared skill: id `<plugin>/skills/<relDir>` where `relDir` is the plugin-relative POSIX folder of its `SKILL.md`;
  name = the folder's base name. `"skills": "./skills"` therefore gives `<plugin>/skills/skills/<folder>` (accepted
  trade-off, decided with the user).
- Declared root skill (`SKILL.md` directly in the plugin folder, through an array entry only): id
  `<plugin>/skills/SKILL.md`, child property `root: true`, name = frontmatter `name` (via `frontmatterField(text,
  'name').trim()`) or `.` when the entry was `"."`. When the entry was `"./SKILL.md"`, `"SKILL.md"` or `"./"` and the
  frontmatter has no non-empty `name`, it is **not** listed (Cursor drops it). No `scripts` on the root skill (the plugin's
  own `scripts` row already lists them).
- Declared rule: id `<plugin>/rules/<relFile>` (plugin-relative POSIX path, extension kept); name = base name without
  `/\.(md|mdc|markdown|txt)$/i`.
- Declared skills keep their skill-folder `scripts` (`readScripts(path.dirname(file), pluginRoot)`) as today.
- `markDuplicates` runs per kind over the declared list too (after D2.5), in discovery order. Label of the first item:
  default skill = its folder name (as today), default rule = its file name (as today), **declared** skill or rule = its
  plugin-relative POSIX path (`a/dup` for a skill, `rules/style.mdc` for a rule). The stem passed for a declared rule is
  the name above. Message stays `Same name as ${label} ("${key}"), so Cursor loads only one of them`.
- Children order: skills (default or declared, in discovery order), then rules, then commands, agents, MCP, hooks as today.

### D4. Partial copies (`lib/materialize.js`)

- An item's prefix: a skill's folder (`path.dirname(c.file)`), except a `root` skill whose prefix is `SKILL.md` (its file);
  any other item's file. (Today the root skill would give `''` = the whole plugin.)
- Replace the "any excluded prefix matches" rule of `excluded(rel)` with **most specific owner wins**:
  1. A file that is the `c.file` of a selected item (skill `SKILL.md`, rule, command, agent) is never excluded.
  2. Else find the items whose prefix matches `rel` (`rel === p || rel.startsWith(p + '/')`; the case-folded comparison
     and its tie-break stay as today: a folded match counts only when no selected item's prefix has the same folded key
     with another spelling — keep the behaviour the current tests pin down). The longest matching prefix decides:
     excluded when that item is not selected, kept when it is.
  3. Else the dropped MCP files (`plan.dropped`) are excluded as today; anything else is kept.
  `selectedHookFile` keeps its priority. `excludedPrefixes`/`selectedPrefixes` may be replaced by one list of
  `{ prefix, selected, file }` owners (MCP and hooks children have none).
- `source()`'s unreadable filter: also keep (report) an unreadable folder when a selected item's prefix is below it
  (`belowFolder(keyOf(prefix), keyOf(u.rel))`).
- Nothing else changes: `plugin.json` and declared folders are normal two-way files of the copy; Cursor skips a declared
  entry that the copy lacks without falling back to the default folder (fact 1).

### D5. Update summary and diffs

- `lib/updates.js` `itemPath`: `item.kind === 'skill' && !item.root ? path.dirname(item.file) : item.file`.
- `committedPresence`: a skill whose `path` is `SKILL.md` or ends with `/SKILL.md` is checked as that file (no
  `/SKILL.md` appended); every other case unchanged.
- `extension.js` `openItemDiff`: such a skill (same path test) opens a single-file `vscode.diff` like a rule.
- Fingerprints, `lastChanges`, context cost (`itemContext` per child), diagnostics and the tree need no change: they read
  `child.file` / `itemPath`.

### D6. Authoring and Rename

- `authoring.declaredPathsError(plugin, kind, action = 'add')`: same test; message
  `${plugin.name} sets the paths of its ${label}s in plugin.json: ${action === 'rename' ? 'rename' : 'add'} the file there
  by hand.` (the `add` text is unchanged).
- `extension.js` `renameCommand`: after `child` is resolved and before the input box, when `child` is set,
  `authoring.declaredPathsError(plugin, child.kind, 'rename')` non-empty -> `ui.showErrorMessage(\`Team plugins:
  ${declared}\`)` and return. Renaming the plugin itself is unchanged.
- New skill / New rule / Share already refuse a declared kind (unchanged).

## Impact

- `readChildren` callers: `readCatalog` only. `readCatalog` callers: `extension.js` (catalogs), `authoring.placePlugin`,
  `rename.renamePlugin`, `checks.pushProblems` input: they read names and plugins only; new ids/children flow through.
- `selection.js`, `treeModel.js`, `context.js`, `repos.mergeCatalogs` (spreads children: `root` is kept): no change.
- `hooks.readHooks`: unchanged behaviour; `manifestOptions` gains the `manifest` field.
- `materialize.syncCopy`: the `excluded` rule changes (D4); existing tests must stay green as they are.
- `updates.updateItems` / `fingerprints` / `computeMarks`: via `itemPath`/`committedPresence` (D5).
- `extension.js` `updateDiagnostics` (1351): mirrors by `path.relative(plugin.dir, file)`: works for declared paths.
- Saved selections: ids of default folders are unchanged; a plugin that already declared `skills`/`rules` gets new ids
  (its old default-folder ids pointed at items Cursor never loaded): no migration.

## Not handled (say so in `docs/development.md` Known limits)

- Declared `commands`, `agents`, `mcpServers` stay non-selectable (unchanged); nested commands/agents are request 31.
- A root `SKILL.md` when `skills` is not declared; nested files of the default `rules/` folder (stay flat).
- Links in the **default** `skills/`/`rules/` folders that point outside the plugin are still listed (Cursor skips them):
  unchanged, out of scope.
- `"skills": ["."]` with a root `SKILL.md` unticked: the partial copy has no `SKILL.md`, so Cursor's fallback scans the
  root's subfolders (would load a subfolder skill that is ticked anyway or present for another reason). Not rewritten.
- A file that is both a skill and a rule: kept in the copy when either is ticked.
- A declared skill folder holding nested skill folders: its fingerprint and diff include the nested files.
- Which of two duplicates Cursor keeps inside one folder scan depends on the filesystem's `readdir` order; we sort.
- A declared path that does not exist gives no problem (Cursor is silent too).

## Tests

Run with `node scripts/test.js`. Use `makePlugin` / `writeFile` from `test/helpers.js`; write `plugin.json` through
`extra['.cursor-plugin/plugin.json']`. Existing tests stay unchanged and green (in particular the two `customPaths` tests in
`test/catalog.test.js` and all of `test/materialize.test.js`).

`test/catalog.test.js` (ids of `plugins[0].children` unless said):

1. `{"name":"p","skills":"./custom"}`, files `custom/a/SKILL.md`, `custom/b/SKILL.md`, `custom/deep/x/SKILL.md`,
   `skills/d/SKILL.md`, `rules/r.mdc` -> `['p/skills/custom/a', 'p/skills/custom/b', 'p/rules/r.mdc']`; names `a`, `b`.
2. `"skills": ["./one", "./c"]`, files `one/SKILL.md`, `one/child/SKILL.md`, `c/x/SKILL.md` ->
   `['p/skills/one', 'p/skills/c/x']`.
3. `"skills": []` with `skills/d/SKILL.md`, `rules/r.mdc` -> `['p/rules/r.mdc']`; `customPaths` `['skills']`.
4. `"skills": ""` with `sub/SKILL.md`, `skills/d/SKILL.md` -> `['p/skills/sub']` (the `skills` folder has no `SKILL.md` of
   its own, so `skills/d` is not listed).
5. Root skill: `"skills": ["."]`, `SKILL.md` without `name` -> one child `{ id: 'p/skills/SKILL.md', name: '.', root: true }`,
   no `scripts` even with `scripts/run.sh` present (that file is in `plugins[0].scripts`). `"skills": ["./SKILL.md"]`
   without `name` -> no skill; with `name: Root helper` -> name `Root helper`, id `p/skills/SKILL.md`.
6. `"rules": "./r"`, files `r/a.mdc`, `r/c.markdown`, `r/d.txt`, `r/E.MDC`, `r/sub/b.md` ->
   `['p/rules/r/a.mdc', 'p/rules/r/c.markdown', 'p/rules/r/sub/b.md']`; names `a`, `c`, `b`.
7. `"rules": ["./r/a.mdc", "./r/d.txt", "./r"]` (same files) -> `['p/rules/r/a.mdc', 'p/rules/r/d.txt']`, name of the
   second `d`.
8. `"rules": "."` with `style.mdc` and `rules/style.mdc` (no other `.md` file in the plugin) ->
   `['p/rules/rules/style.mdc', 'p/rules/style.mdc']`; the second has the problem
   `Same name as rules/style.mdc ("style"), so Cursor loads only one of them`.
9. Outside: `"skills": ["../x", "/abs", "C:\\abs", "https://h/x", "./has..dots", "./ok"]` with `ok/s/SKILL.md` and
   `has..dots/t/SKILL.md` -> skills `['p/skills/ok/s']`; `plugins[0].problems` holds 5 errors on the
   `.cursor-plugin/plugin.json` file, line 0, e.g. `skills path "../x" is outside the plugin folder, so Cursor skips it`;
   `warnings` holds `p: plugin.json: skills path "../x" is outside the plugin folder, so Cursor skips it` (and the others).
10. Link: a junction `p/linked` -> a folder outside `p` holding `s/SKILL.md`, `"skills": "./linked"` -> no skill, one
    problem `skills path "./linked" is outside the plugin folder, so Cursor skips it`. A junction `p/custom/out` -> outside
    folder holding `SKILL.md`, `"skills": "./custom"` -> `out` not listed, no problem. A junction `p/in` -> `p/real`
    (inside) holding `s/SKILL.md`, `"skills": "./in"` -> `['p/skills/in/s']`. A junction loop `p/r/loop` -> `p/r` with
    `"rules": "./r"` and `r/a.mdc` -> `['p/rules/r/a.mdc']` (terminates).
11. Same file twice: `"skills": ["./a", "./a/s1"]` with `a/s1/SKILL.md` -> `['p/skills/a/s1']`, no problem.
12. Same name in two folders: `"skills": ["./a", "./b"]` with `a/dup/SKILL.md`, `b/dup/SKILL.md` (both without `name`) ->
    both listed; `p/skills/b/dup` has `Same name as a/dup ("dup"), so Cursor loads only one of them`.
13. Manifest choice: `.cursor-plugin/plugin.json` = BOM + `{"name":"p","skills":"./c"}` with `c/x/SKILL.md`,
    `skills/d/SKILL.md` -> skills `['p/skills/d']` (Cursor ignores the file), `customPaths` includes `skills`.
    `.cursor-plugin/plugin.json` `{"name":"p"}` + `.claude-plugin/plugin.json` `{"name":"p","skills":"./c"}` ->
    `['p/skills/c/x']`. `{"name":"p","skills":3}` -> `['p/skills/d']`.
14. A declared rule carries `context` like a default one (`"rules": ["./x/always.mdc"]` with `alwaysApply: true` ->
    `{ apply: 'always', chars: ... }`).

`test/hooks.test.js`: 15. the exported `manifestOptions(dir)` returns `manifest` (the parsed object) and `file` of the
chosen candidate (`.claude-plugin/plugin.json` case from 13), and `{ candidate: false }` with no manifest.

`test/materialize.test.js` (build the catalog with `readCatalog`, sync with `syncCopy`, list the copy):

16. `"skills": "./custom"` with `custom/a`, `custom/b`; only `p/skills/custom/a` selected -> the copy holds
    `.cursor-plugin/plugin.json` and `custom/a/SKILL.md`, not `custom/b/...`; an edit of the copy's `custom/a/SKILL.md`
    reaches the source at the next `syncCopy` (action `toSource`).
17. Root skill `"skills": ["."]` + `rules/r.mdc` + `README.md`: only the rule selected -> copy has `rules/r.mdc`,
    `README.md`, `.cursor-plugin/plugin.json`, no `SKILL.md`; only the root skill selected -> `SKILL.md` and `README.md`,
    no `rules/r.mdc`.
18. Nested rule in a skill: `"skills": ["./c/x"]`, `"rules": ["./c/x/notes.mdc"]`; rule only -> `c/x/notes.mdc` copied,
    `c/x/SKILL.md` not; skill only -> `c/x/SKILL.md` copied, `c/x/notes.mdc` not.
19. Shared file: `"skills": ["./s"]`, `"rules": ["./s/SKILL.md"]`; skill selected, rule not -> `s/SKILL.md` in the copy.
20. Nested skills: `"skills": ["./parent", "./parent/child"]` with `parent/SKILL.md`, `parent/child/SKILL.md`; child only
    -> `parent/child/SKILL.md`, not `parent/SKILL.md`; parent only -> `parent/SKILL.md`, not `parent/child/SKILL.md`.

`test/updates.test.js`:

21. `itemPath({ kind: 'skill', root: true, file: <repo>/p/SKILL.md }, <repo>)` -> `p/SKILL.md`; a declared skill
    `<repo>/p/custom/a/SKILL.md` -> `p/custom/a`.
22. `computeMarks` with a recorded root skill `{ kind: 'skill', path: 'p/SKILL.md', ... }` missing from `items`: tree
    holding `p/SKILL.md` -> not in `removed`; tree without it -> in `removed`.

`test/authoring.test.js`: 23. `declaredPathsError({ name: 'r:p', customPaths: ['skills'] }, 'skill', 'rename')` ->
`r:p sets the paths of its skills in plugin.json: rename the file there by hand.`; the existing `add` cases unchanged.

Live scenario `test/live/declared-paths.live.js` (follow `test/live/context.live.js` and
`test/live/hooks-and-scripts.live.js` for a seeded repository): one repository (`marketplace.json` name `team-test`
or another generic name) with plugin `layout`: `.cursor-plugin/plugin.json`
`{"name":"layout","skills":"./custom-skills","rules":["./custom-rules/style.mdc","../outside.mdc"]}`,
`custom-skills/alpha/SKILL.md`, `custom-skills/beta/SKILL.md` (with descriptions), `custom-rules/style.mdc`,
`skills/ignored/SKILL.md`, `rules/ignored.mdc`. Settings enable only `<repo>:layout/skills/custom-skills/alpha` and the
rule. Steps: the plugin row's children are exactly alpha, beta, style (no `ignored`); the plugin row shows a problem
(`skills`/`rules` path outside); the registration is a partial copy holding `custom-skills/alpha/SKILL.md` and
`custom-rules/style.mdc` and not `custom-skills/beta`; the view description shows a token total (> 0); an edit of the
copy's `custom-skills/alpha/SKILL.md` reaches the clone (the file in the clone changes, Local changes lists it).

## Keep in step

- `README.md`: "The team repository" (after the paragraph at line 137-140): one sentence: when `plugin.json` sets
  `skills` or `rules`, the view lists what those paths hold (the way Cursor reads them) instead of `skills/` and `rules/`,
  and a path that leaves the plugin folder is flagged. "Known limitations" (486-488): drop the `skills`/`rules` sentence;
  keep the `commands`/`agents`/`mcpServers` one.
- `docs/development.md`: "What Cursor does" (202-217): add the measured string/array rules (facts 1-5, Cursor 3.32.10).
  "Context cost" Not counted (584-586): remove "the paths a `plugin.json` declares for skills or rules (the default folders
  are read, as in the view)". "Known limits (details)" (637-640): rewrite: `skills`/`rules` paths are read as Cursor reads
  them (ids `<plugin>/skills/<path>` / `<plugin>/rules/<path>`, root skill `skills/SKILL.md`, outside paths flagged);
  `commands`, `agents`, `mcpServers` still not selectable; add the Not handled items above.
- `docs/code-shape.md` (13-17): replace "a kind whose paths `plugin.json` declares is not selectable (Cursor reads those
  paths instead of the default folder)" with: declared `skills`/`rules` are read the way Cursor's loader reads them
  (string vs array differ), through `hooks.manifestOptions` (the manifest Cursor picks); declared `commands`, `agents`,
  `mcpServers` are not selectable. Add one bullet: partial copies pick the most specific owner of a path (a declared rule
  can live in a skill folder, a skill in another's).
- `AGENTS.md` Layout: in `catalog`, after `customPaths`, add "(declared `skills`/`rules` read as Cursor does)"; in `hooks`,
  add `manifestOptions`; `test/live/` needs no line. Stay under 24,000 bytes.
- `.claude/implement.md` "Facts for plans": add these lines verbatim:

  ```
  - Declared `skills`/`rules` (Cursor 3.32.10, 2026-11-29, request 30; `cursor-agent-host/dist/4846.js` modules 72467,
    75761, 2976 read, and `72467.Y_` run under Node 24 on fixtures): a declared kind replaces its default folder (and a
    root `SKILL.md`), per kind, even `[]`; `skills` string = direct subfolders with `SKILL.md`, array entry = that skill
    folder or `SKILL.md` file, else its direct subfolders; `rules` string = recursive `.md`/`.mdc`/`.markdown`
    (case-sensitive), array = files only, any extension; `..`, absolute, `://` or a link leaving the plugin skips that
    entry only; de-duplicated by normalised name, first wins. The manifest is the one `lib/hooks.js` `manifestOptions`
    picks.
  ```

## Commands

```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js declared-paths
```

## Hand checks

None: the rows, icons and problem markers are the existing ones, and the isolated live scenario shows the tree, the
partial copy, the registration and the sync; what Cursor loads from declared paths was measured on its own loader.

## Don't

- No commit, no push, no `cursor --install-extension`, never launch the user's own Cursor (`scripts/live-test.js` is
  allowed).
- No change outside the listed files without reporting it; don't edit `.requests/30-*` files.
- No dependency, no TypeScript, no bundler. Nothing under `lib/` requires `vscode`.
- Don't change the default-folder behaviour, the ids of default-folder items, or the declared `commands`/`agents`/
  `mcpServers` behaviour.
- Edit files with the edit tool, not `sed -i` (CRLF working copy).
- Fix every Biome warning (an unused parameter is removed or prefixed with `_`).

## Changes after review

- Shared rule/MCP file (`lib/materialize.js`): moved any `plan.dropped` MCP file also owned by a selected rule into
  `plan.filtered` (stripping unchecked servers while keeping the file), and excluded active MCP files from being
  dropped by an unchecked rule.
- Symlink boundary for declared paths (`lib/catalog.js`, `lib/materialize.js`): recorded accepted declared paths on
  `plugin.declaredPaths` and enforced `plugin.dir` containment in `listFiles` for links under those paths so partial
  copies never materialize links outside the plugin folder that the catalog skipped.
- Manifest-only removals (`lib/hooks.js`, `lib/updates.js`): exported pure `manifestFromEntries`, read committed
  plugin manifests at `HEAD` in `readGitData`, and checked them in `committedPresence` so removing a path from
  `plugin.json` while keeping the file in git is reported as removed.
- Root-skill flag (`lib/updates.js`, `extension.js`): carried `root: true` through `updateItems`, `entryOf`,
  `computeMarks`, `changedEntries`, `openSeenDiff`, and `showChangesCommand`, checking `item.root` instead of the
  `/SKILL.md` path suffix so a skill folder literally named `SKILL.md` is not mistaken for a root skill file.
- Manifest reuse (`lib/hooks.js`, `lib/catalog.js`): passed the already-resolved `active` manifest into
  `readHooks(dir, active)`.
- Second and third review fixes:
  - Extracted shared `normalizeDeclaredPath` and `matchesDeclaredComponent` in `lib/hooks.js` and reused them across
    `hooks.js`, `catalog.js`, `materialize.js`, and `updates.js` (note: `readHooks` now also normalises via
    `normalizeDeclaredPath`, stripping a trailing `/` and mapping `.` to `''`); defaulted `readChildren`'s `active`
    parameter to `manifestOptions(dir)`.
  - Stored declared `{ skills?, rules? }` on `plugin.declaredPaths` and filtered out-of-plugin linked files in
    `listFiles` only when Cursor's declared scan would load them, so refused/ancestor links never leak rules/skills
    while unrelated repo-internal links (such as `scripts/` under `"rules": "."`) stay copied.
  - Kept shared `rules: ["./mcp.json"]` simple (no `plugin.json` rewrite; documented under known limits).
  - Based `customPaths` for `skills`/`rules` on `active.manifest` only so default-folder items remain renameable when
    `.cursor-plugin/plugin.json` has a BOM or invalid schema (test 13 updated).
  - Passed catalog `pluginDirs` into `readGitData`, parsed each plugin's committed manifest once per `HEAD`, required
    committed discovery in `fingerprints` and `computeMarks`, checked for a shadowing parent `SKILL.md` in
    `committedManifestMatches`, added `withRoot` helper for the `root` flag, and attributed manifest-only and
    parent-shadowed removals via `updates.removalPaths` (returning `[]` on invalid input).
