# Plan 39: show a skill's other files in the tree

## Context

- Repository: cursor-team-plugins (Cursor extension, plain CommonJS, no dependency). Request: 39-skill-files.md.
- Version: stays 1.0.5 (the release bumps it after the merge, as for the previous requests).
- Today only the files of a `scripts/` folder show, flat, without a `scripts` folder row:
  - `lib/catalog.js` `readScripts(owner, pluginRoot)` (lines 67-97) walks `<owner>/scripts` recursively, follows
    links that resolve inside the plugin, stops cycles, skips only `.git`, returns `[{ name, file }]` with `name`
    relative to `scripts/`.
  - `readChildren` calls it per skill when `includeDeclared` is false: declared skills (lines 427-436), default
    `skills/<name>/` (lines 449-456), and sets `child.scripts` when non-empty; root skills never get it. At the end
    (line 662) `scripts: includeDeclared ? [] : readScripts(dir, pluginRoot)` for the plugin's own `scripts/`.
  - `readPlugin` returns `scripts: read.scripts` (line 736); `readCatalog` sets `plugin.scripts` only when non-empty
    (lines 911-913).
  - `lib/treeModel.js` `fileRow` / `scriptRows` (lines 27-41) and `buildTree` (lines 235-237): a skill's children are
    `scriptRows(c.id, c.scripts)`, the plugin's children end with `scriptRows(plugin.name, plugin.scripts)`. Row id
    `script:<owner>:<encodeURIComponent(name)>`, kind `script`, `tooltip` and `file` = the absolute path.
  - `extension.js`: `TREE_ICONS.script = 'file-code'` (line 1723); `getTreeItem` gives a click command
    `teamPlugins.openItem` to `node.kind === 'script'` rows with a `file` (line 2088). `getTreeItem` already makes any
    row with children `Collapsed` (line 2043), so folder rows need nothing more there.

## Measured facts (don't measure them again)

- A partial copy already carries the whole folder of a selected skill: `readPlugin` + `syncCopy` on a scratch plugin
  whose skill `a` holds `forms.md`, `references/api.md`, `references/deep/x.txt` copied all three
  (`skills/a/forms.md`, `skills/a/references/api.md`, `skills/a/references/deep/x.txt`, `skills/a/SKILL.md`), while
  `readPlugin` gave `scripts: undefined` on the skill child. `lib/materialize.js` line 241: "A skill owns its folder,
  except a root skill which owns only SKILL.md"; `lib/updates.js` `itemPath` (line 65) uses the skill folder too. So
  selection, copies, updates and diffs need no change: only the catalog's listing and the tree.
- The view re-reads the catalog on any file change below a clone (`extension.js` `watchTree` + `onRepoFile`, lines
  2397-2440): a file added to a skill appears without new watcher code.
- `test/hooks.test.js` line 121 writes `skills/check/references/example.js` and the test asserts the skill row lists
  only `check.py`: that expectation changes with this request.
- The live test hook finds nested rows (`testFindNode`, `extension.js` line 5349, walks children) and `hook.open(id)`
  runs the row's command: nested file rows work there unchanged.
- The outside view reads plugins with `includeDeclared: true` (`lib/outside.js` line 560), which skips the listing:
  it keeps showing no files, as decided.

## Design

### Catalog (`lib/catalog.js`)

Replace `readScripts` with one walker used for skills and for the plugin's `scripts/`:

```js
const FILE_LIMIT = 500;
// Hidden entries, installed packages and Python caches are never listed.
const unlisted = (name) => name.startsWith('.') || name === 'node_modules' || name === '__pycache__';

// The files below `folder` as [{ name, file }], `name` the POSIX path relative to `folder`, in tree order: in each
// folder its subfolders first, then its files, each sorted by name (`byName`). Each entry is resolved with
// realpathSync and must stay inside pluginRoot; a folder already on the current path (a link cycle) is not entered.
// `exclude(file, rel)` true leaves out that file or folder (rel: POSIX path relative to `folder`). Stops at FILE_LIMIT
// files: { files, more }, `more` true when another file was found after the limit.
function listFiles(folder, pluginRoot, exclude = () => false)
```

Rules, in this order for each entry of a folder:
1. `unlisted(name)` -> skipped (no stat).
2. `exclude(path.join(dir, name), rel)` -> skipped.
3. `realpathSync` fails, or the real path is not `inside(pluginRoot, real)`, or `statSync` fails -> skipped.
4. Directory: kept for the folder pass (entered only when its real path is not already in the ancestors set);
   file: kept for the file pass; anything else skipped.
Then the subfolders are visited (in name order), then the files are pushed (in name order). When a file would be the
501st, set `more = true` and stop the whole walk. `pluginRoot` missing, or `folder` not a directory -> `{ files: [],
more: false }`. The top folder's own real path goes into the ancestors set before its entries are read (so a link
back to the skill folder is not entered).

Skills: after all children are read (end of `readChildren`, before the MCP/hooks part or just before `return`, as
long as every skill child exists), when `includeDeclared` is false, for each child with `kind === 'skill'` and no
`root`:

```js
const skills = children.filter((c) => c.kind === 'skill' && !c.root);
const skillDirs = new Set(skills.map((c) => path.resolve(path.dirname(c.file))));
const own = path.resolve(path.dirname(child.file));
const { files, more } = listFiles(own, pluginRoot, (file, rel) =>
  rel.toLowerCase() === 'skill.md' || (path.resolve(file) !== own && skillDirs.has(path.resolve(file))));
if (files.length > 0) child.files = files;
if (more) child.moreFiles = true;
```

(`rel.toLowerCase() === 'skill.md'` only matches at the top level, since a deeper `rel` contains a `/`.) Remove the
two `readScripts` blocks of the skill loops; no child carries `scripts` any more.

Plugin scripts: `readChildren` returns `scripts` (array, `[]` when `includeDeclared`) and `moreScripts` (boolean)
from `listFiles(path.join(dir, 'scripts'), pluginRoot)`; `name` stays relative to `scripts/`. `readPlugin` returns
`scripts: read.scripts, moreScripts: read.moreScripts`; `readCatalog` sets `plugin.scripts` when non-empty (as now)
and `plugin.moreScripts = true` only when true.

### Tree (`lib/treeModel.js`)

Replace `scriptRows` (keep `fileRow`, still used for `hookEvent` rows) with:

```js
// Rows for files listed relative to `base` (absolute folder): a collapsed folder row per subfolder, in the listing's
// order (folders already come first). `prefix`: POSIX path of `base` relative to the owner's folder ('' or 'scripts/'),
// used in ids. `more`: add the 'more files not shown' row last.
function fileRows(owner, base, files = [], more = false, prefix = '')
```

Rows (all have `children` (array) and no `checked`, `contextValue` or `description`):
- folder: `{ id: 'folder:<owner>:<encodeURIComponent(rel)>', kind: 'folder', label: <last segment>,
  tooltip: path.join(base, <folder path relative to base>), children: [...] }`
- file: `{ id: 'file:<owner>:<encodeURIComponent(rel)>', kind: 'file', label: <last segment>, tooltip: file,
  file, children: [] }`
- more: `{ id: 'more:<owner>:<encodeURIComponent(prefix without trailing slash)>', kind: 'more',
  label: 'more files not shown', tooltip: 'Only the first 500 files of this folder are listed.', children: [] }`

`rel` is `prefix + <path relative to base>` (for example `references/deep` for a skill folder row, `scripts/tools/helper`
for a plugin script). Build the nesting by walking each file's segments and reusing a folder row already created
for the same path (a `Map` from folder path to row keeps insertion order, which is the listing's order).

`buildTree`:
- skill and other item rows: `children: hooks ? <unchanged hookEvent rows> : fileRows(c.id, path.dirname(c.file),
  c.files, c.moreFiles)` (items other than skills have no `files`, so they get `[]` as today).
- plugin: replace `.concat(scriptRows(plugin.name, plugin.scripts))` with one `scripts` folder row when
  `plugin.scripts` is non-empty: `{ id: 'folder:<plugin.name>:scripts', kind: 'folder', label: 'scripts',
  tooltip: path.join(plugin.dir, 'scripts'), children: fileRows(plugin.name, path.join(plugin.dir, 'scripts'),
  plugin.scripts, plugin.moreScripts, 'scripts/') }`. The more row then sits inside the `scripts` folder row with id
  `more:<plugin.name>:scripts`.

### Extension (`extension.js`)

- `TREE_ICONS`: remove `script`, add `folder: 'folder'`, `file: 'file'`, `more: 'ellipsis'`.
- Line 2088: the click command goes to `node.kind === 'file'` instead of `'script'` (keep `hookEvent`).
- Nothing else: the `more` and `folder` rows have no `file`, so no command.

## Impact

- `lib/treeModel.js` callers: only `extension.js` and the tests; the new row kinds have no `contextValue`, so no menu
  of `package.json` applies to them (no `viewItem` matches an undefined context). No change in `package.json`.
- `child.scripts` and `plugin.scripts` readers: only `lib/treeModel.js` (grep of `lib/` and `extension.js`).
  `child.scripts` disappears; `child.files` / `child.moreFiles` are new and read only by the tree.
- `lib/selection.js`, `lib/materialize.js`, `lib/updates.js`, `lib/context.js`, `lib/outside.js`: no change (they read
  `children` items, never the listing; ownership already covers the folder).
- Test-mode snapshot (`testTree`, `extension.js` line 5329): generic over children; no change.

## Not handled

- The outside view (loose project and personal skills, other plugins): no file rows, as for scripts today
  (`docs/development.md` already says bundled `scripts/` are out of scope there; say "skill files" instead).
- Files of rules, commands and agents (single files), files of a root skill, other plugin-level folders than `scripts/`.
- No update mark, problem or token count on file rows: the skill row carries them for its folder.

## Tests

`node scripts/test.js` runs everything. New and changed cases:

`test/catalog.test.js` (new tests, `makePlugin` / `writeFile` from `test/helpers.js`, `readCatalog`):
1. Skill listing. Plugin `p`, skill `a` (via `makePlugin(root, 'p', { skills: ['a', 'b'], extra })`) with extra files
   `skills/a/forms.md`, `skills/a/references/api.md`, `skills/a/references/deep/x.txt`, `skills/a/scripts/run.sh`,
   `skills/a/.hidden`, `skills/a/.cache/c.txt`, `skills/a/node_modules/m/index.js`,
   `skills/a/references/__pycache__/c.pyc`, `skills/a/references/.DS_Store` ->
   `children[a].files.map((f) => f.name)` deep-equals `['references/deep/x.txt', 'references/api.md', 'scripts/run.sh',
   'forms.md']`, each `file` equals `path.join(root, 'p/skills/a', name)` (with the platform separator), `moreFiles`
   undefined, `scripts` undefined; skill `b` (only `SKILL.md`) has `files` undefined.
2. Limit. Skill `a` with `refs/f000.md` ... `refs/f499.md` (500 files) -> 500 names, `moreFiles` undefined. Add
   `refs/f500.md` -> 500 names, last `refs/f499.md`, `moreFiles === true`.
3. Links (skip the test with `t.skip` on EPERM/ENOSYS from `fs.symlinkSync(..., 'junction')` as `test/hooks.test.js`
   line 270-285 does): skill `a` with `notes.md`, a link `skills/a/shared` -> `<root>/p/shared` (folder with `x.md`),
   a link `skills/a/out` -> a folder outside the plugin holding `y.md`, a link `skills/a/loop` -> `<root>/p/skills/a`
   -> names `['shared/x.md', 'notes.md']`.
4. Nested declared skills. `plugin.json` `{ "name": "p", "skills": ["./x", "./x/sub"] }`, files `x/SKILL.md`,
   `x/notes.md`, `x/sub/SKILL.md`, `x/sub/deep.md` (frontmatter `name`/`description` in both SKILL.md) -> skill `x`
   files `['notes.md']`, skill `sub` files `['deep.md']`.
5. Plugin scripts. Files `scripts/a.py`, `scripts/tools/helper`, `scripts/.env` -> `plugin.scripts` names
   `['tools/helper', 'a.py']`, `moreScripts` undefined on the `readCatalog` plugin.
Changed:
- `declared root SKILL.md follows Cursor naming rules and carries no scripts` (line 739): `p.children[0].files` is
  undefined (instead of `.scripts`); the rename of the test title to "... carries no files" is fine. `p.scripts`
  stays `['run.sh']`.
- `readPlugin respects budget and skips scripts walks when includeDeclared is true` (line 1173): also write
  `skills/s/notes.md`; assert `sp.children[0].files === undefined` (instead of `.scripts`) and
  `sp.moreScripts === false`.

`test/treeModel.test.js` (new test, hand-built catalog like the existing ones):
6. Plugin `F` (`dir: path.join(path.sep, 'repo', 'F')`) with one skill child `F/skills/s` whose `file` is
   `path.join(path.sep, 'repo', 'F', 'skills', 's', 'SKILL.md')` and `files` = `[{ name: 'references/deep/x.txt' },
   { name: 'references/api.md' }, { name: 'forms.md' }]` (each `file` = `path.join(<skill folder>, ...name.split('/'))`),
   `moreFiles: true`; plugin `scripts: [{ name: 'tools/helper', file }, { name: 'a.py', file }]`, `moreScripts: true`.
   Expected:
   - skill row children ids, in order: `folder:F/skills/s:references`, `file:F/skills/s:forms.md`,
     `more:F/skills/s:`; labels `references`, `forms.md`, `more files not shown`; kinds `folder`, `file`, `more`.
   - `references` children: `folder:F/skills/s:references%2Fdeep` (label `deep`, tooltip
     `path.join(<skill folder>, 'references', 'deep')`, one child `file:F/skills/s:references%2Fdeep%2Fx.txt`, label
     `x.txt`), then `file:F/skills/s:references%2Fapi.md` (label `api.md`, `file` and `tooltip` the absolute path).
   - no file/folder/more row has `checked` or `contextValue` (both `undefined`).
   - the plugin's last child: `folder:F:scripts`, label `scripts`, tooltip `path.join(plugin dir, 'scripts')`, children
     ids `folder:F:scripts%2Ftools` (child `file:F:scripts%2Ftools%2Fhelper`), `file:F:scripts%2Fa.py`,
     `more:F:scripts`.
   - a plugin without `scripts` has no `folder:` child (use plugin `P1` of the shared catalog: its children count
     stays 3).

`test/hooks.test.js`, `hook group and script rows respect their respective selection and file ownership` (line 116):
- `skill.children` -> one `references` folder row (child file `example.js`) then one `scripts` folder row (child file
  `check.py`, `file` = `skillScript`); assert labels, kinds and the nested `file`.
- the plugin's 4th child `script` becomes the `scripts` folder row: label `scripts`, kind `folder`, its child folder
  `tools` holds the file row `helper` with `file === pluginScript` and `checked === undefined`.
- `assert.equal(plugin.scripts, undefined)` at line 287 stays (no `scripts/` there).

Live scenario `test/live/hooks-and-scripts.live.js`:
- `SCRIPT` becomes `` `file:${PLUGIN}:${encodeURIComponent('scripts/tool.py')}` `` and `SKILL_SCRIPT`
  `` `file:${PLUGIN}/skills/check:${encodeURIComponent('scripts/check.py')}` ``.
- Add the seed file `'skills/check/references/guide.md': '# guide\n'` and a constant
  `SKILL_FILE = \`file:${PLUGIN}/skills/check:${encodeURIComponent('references/guide.md')}\``; add
  `[SKILL_FILE, 'skills/check/references/guide.md']` to the open loop (it asserts `checked === null` and the opened path).
- In the first step also assert: `t.find(\`folder:${PLUGIN}/skills/check:references\`)` has `icon === 'folder'`,
  `checked === null` and children labels `['guide.md']`; `t.find(\`folder:${PLUGIN}:scripts\`).icon === 'folder'`;
  `t.find(SKILL_FILE).icon === 'file'`; the skill row's children labels are `['references', 'scripts']`.
- After the partial copy is registered, also assert `fs.existsSync(path.join(partial, 'skills/check/references/guide.md'))`.

## Keep in step

- `README.md` line 91 ("... hook groups and scripts"): say "hook groups and the files bundled with skills"; line 262:
  replace "`scripts/` files appear as click-to-open rows" with: the other files of a skill's folder (references,
  templates, `scripts/`) and a plugin's `scripts/` folder appear as folders and click-to-open rows that follow their
  skill or plugin. Keep the sentence style of the surrounding text.
- `docs/development.md` line 201-202: replace "Script rows list the contents of plugin and skill `scripts/`
  directories. They follow their owner and have no selection IDs." with the rules: every file of a skill's folder but
  its `SKILL.md` (none for a root skill; a nested skill's folder left out), plus a plugin's `scripts/` under a
  `scripts` folder row; nested folder rows, folders first; names starting with `.`, `node_modules`, `__pycache__`
  skipped; links inside the plugin only, cycles stopped; 500 files then a `more files not shown` row; no selection ids,
  they follow their owner (a partial copy already carries the whole skill folder). Line 442: "Bundled `scripts/`" ->
  "Bundled skill files and `scripts/`".
- `docs/code-shape.md` line 107-108: "Script rows under a plugin's or skill's `scripts/` have no checkbox." -> "File
  rows (a skill's folder, a plugin's `scripts/`) have no checkbox: a skill owns its whole folder in copies and
  updates, so its files follow it."
- `AGENTS.md`: no change (`readScripts` was not listed there and `listFiles` stays private). Check the file stays under
  24,000 bytes if anything is touched.
- `package.json`: no change (version stays 1.0.5, no new command or menu).

## Commands

```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js hooks-and-scripts
```

## Hand checks

None: the live scenario checks the rows, their icons, nesting, no checkbox and click-to-open in an isolated Cursor;
folder and file icons are the standard theme icons, nothing the user's eye would judge differently.

## Changes after review

- `FILE_LIMIT` is exported by `lib/catalog.js` and used by the `more` row's tooltip in `lib/treeModel.js`, so the
  limit is written once.

## Don't

- No commit; no change outside the files listed here (`lib/catalog.js`, `lib/treeModel.js`, `extension.js`, the four
  test files, `README.md`, `docs/development.md`, `docs/code-shape.md`) without reporting it. Don't edit the request or
  plan files.
- Don't install the extension or launch the user's Cursor; `node scripts/live-test.js` is allowed.
- Edit with the Edit tool, not `sed -i` (CRLF working copies).
- No new dependency; nothing under `lib/` may require `vscode`.
- Don't change `lib/materialize.js`, `lib/updates.js`, `lib/selection.js` or `lib/outside.js`: ownership already covers
  the files.
