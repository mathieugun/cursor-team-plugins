# Plan: 51. Update marks and focused diffs for the files inside a skill folder

## Context
- Repo: `cursor-team-plugins` (plain JavaScript CommonJS, no dependency, no build step).
- Request: `51-skill-file-update-marks-and-diff.md` (read its **Decisions** section: they are final).
- Workflow notes: `.claude/implement.md`.
- Version: `1.0.11`, unchanged (versions are bumped at release, not in request commits).
- Files involved:
  - `lib/updates.js`: `treeFiles` (line 642, replaced), `computeMarks` (line 288, rename carry at 311-313), new pure
    helpers, exports (650).
  - `lib/treeModel.js`: `fileRows` (line 44), the item-row mapping in `buildTree` (lines ~224-276), `MARK_LINES` (25).
  - `extension.js`: `updateRepo` (1093), `markItemsSeen` (1215), `updateItemOf` (1238), `openItemDiff` (1256),
    `openSeenDiff` (1284), `showChangesCommand` (1371), `itemUri` / `updateProjectStates` / `projectDecorations`
    (1778-1822), the `upd` object passed to `buildTree` (~2048), `getTreeItem` (~2090-2138), the `teamPlugins.openItem`
    handler (5240), the test hook's `decoration` and `updates` (~6156-6163).
  - `package.json`: the `teamPlugins.showChanges` view/item/context menu entry (line ~534).
  - Tests: `test/updates.test.js`, `test/treeModel.test.js`, `test/live/updates.live.js`.
  - Docs: `README.md` ("Staying up to date", ~221), `docs/development.md` (update summary bullets, ~705-745),
    `docs/code-shape.md` (seen record bullets, ~249-257), `AGENTS.md` (the `updates` export list in Layout).

## Measured facts (don't measure them again)
- `git ls-tree -r -z <tree id>` lists the blobs of that tree with paths relative to it; `git ls-tree -r -z
  HEAD:<dir>` the same; `git ls-tree -r -z HEAD:<missing>` exits 128 (`fatal: Not a valid object name`); `git show
  <tree id>:<rel>` prints that blob (git 2.47, scratch repository, 2026-12-08). Output lines: `<mode> <type>
  <oid>\t<path>`, so `parseLsTree(stdout, modes)` reads them.
- `sync.revFileArgs` (lib/sync.js:623) accepts a `rev` of `HEAD` or 40/64 hex characters and a non-empty `path`, and
  returns `['show', '<rev>:<path>']`: a tree id with a path relative to it passes as is. An empty rev is an absent side
  (the content provider serves '').
- `readGitData` runs `git ls-tree -r -t -z <head>`: `git.tree` maps every path from the repository root to its object
  id (trees included) and `git.modes` to its mode (`040000` for a tree). So HEAD's blob id and mode of every file of a
  skill are already there.
- A seen record entry (`entryOf`) is `{ oid, commit, path, kind, name, root? }`, plus `seenPath` / `seenName` after a
  committed rename with changed content. For a non-root skill `oid` is the skill folder's tree id when last seen.
  `readSeen` checks only `version === 1` and that `items` is an object; `mergeSeen` replaces an entry only when the
  stored one deep-equals the displayed one (`isDeepStrictEqual`), so an added field is covered.
- Item rows carry a `team-plugins:/<merged key>` `resourceUri` (only rows with `checked !== undefined`); the
  decoration provider looks states up by `uri.toString()`. File rows (`fileRows`) have no key, mark, contextValue or
  resourceUri today; their click runs `teamPlugins.openItem` with the node.
- `t.find(id)` in a live scenario returns `{ id, label, description, tooltip, icon, checked, contextValue, children }`
  (no `kind`, `key`, `item`, `rel`): a command is called with a node built by hand.
- In the live scenario `updates.live.js`, the first teammate commit edits `SKILL.md` and adds `checklist.md` to
  `code-review`; tabs are checked with `tabStarting('code-review (Alice, ')` and
  `tabStarting('code-review: last change (Alice, ')`. The local id of the skill is `review/skills/code-review`, its
  merged key `team-test:review/skills/code-review`.
- Baseline: `node scripts/test.js` 763 pass, 0 fail, 3 skipped (2026-12-08, this branch before any change).

## Design

Terms: in a non-root skill, **SKILL.md** is the skill row's own file; the **files** of a skill are every blob below its
folder, SKILL.md included. `rel` is a file's POSIX path relative to the skill folder.

### 1. lib/updates.js (pure helpers + one git reader)

Add, export, and document each in a one-line comment like the neighbours:

- `HEX_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/` (module constant, not exported).
- `treeEntries({ run, repoDir, treeish })` replaces `treeFiles` (delete `treeFiles` and its export; its only caller is
  `openItemDiff`). `treeish === ''` → `new Map()` without running git. Else `run(['ls-tree', '-r', '-z', treeish],
  repoDir, undefined, { trim: false })`; exit code ≠ 0 → `null`; else a `Map rel -> { oid, mode }` of every entry
  whose mode is not `040000`, in git's order (use `parseLsTree(stdout, modes)`).
- `skillFiles(tree, modes, dir)`: from `git.tree` / `git.modes` → `Map rel -> { oid, mode }` of every path that starts
  with `${dir}/` and whose mode is not `040000`, `rel` = the path without that prefix. A sibling `dir2/x` is not
  included.
- `changedFiles(left, right)`: the sorted (`.sort()`) array of the rels present in either map whose presence, `oid` or
  `mode` differ.
- `validOverride(o)` (not exported): `o` is a non-null non-array object, `HEX_ID.test(o.tree)`, `o.oid` is `null` or
  passes `HEX_ID`, `o.mode` is `null` or a string matching `/^\d{6}$/`, and `(o.oid === null) === (o.mode === null)`.
- `fileChanges({ seen, seenTree, head, files })`: `seen` = `treeEntries` of the entry's `oid`, `seenTree` = that oid,
  `head` = `skillFiles(...)` at HEAD, `files` = the entry's `files` (may be undefined or invalid). Returns a
  `Map rel -> { mark, seenTree, oid, mode }`, keys in sorted order, for each rel of `seen`, `head` and the valid
  overrides:
  - the **seen version** is the valid override `files[rel]` when there is one (absent when its `oid` is `null`), else
    `seen.get(rel)` (absent when missing); its tree is the override's `tree`, else `seenTree`.
  - both absent, or both present with equal `oid` and `mode`: no entry.
  - seen absent → `mark: 'new'`, `seenTree: ''`; HEAD absent → `mark: 'deleted'`; else `mark: 'updated'`.
  - `seenTree` = the seen version's tree (`''` for `new`); `oid` / `mode` = HEAD's (`null` for `deleted`).
- `seeFiles({ entry, item, rels, changes, headTree, head })`: the entry after the user saw the files `rels` (a rel
  not in `changes` is ignored).
  - When every key of `changes` is in `rels` → `entryOf(item, headTree, head)` (a plain entry: no `files`,
    `seenPath` or `seenName`).
  - Else `{ ...entry, files }` where `files` holds the valid overrides of `entry.files` (invalid ones are dropped),
    then for each seen rel in `changes`: `{ oid: c.oid, mode: c.mode, tree: headTree }`.
- `computeMarks`, rename carry (line 313): when the content changed, the carried entry keeps `prior.files` when it is
  present: `{ ...entryOf(...), seenPath, seenName, ...(prior.files ? { files: prior.files } : {}) }`. The other branch
  (`prior.oid === fps.get(to)`) is unchanged.
- The record stays version 1: older builds ignore `files`, so the record stays compatible both ways. A record with
  `files` read by an older build only has its file marks back.

### 2. extension.js: the update pass

In `updateRepo`, inside the `updateSeen` callback, right after `computeMarks` and before `summary`:

```
const trees = new Map(); // tree id -> treeEntries, for this pass
const files = new Map(); // local id -> fileChanges
for (const item of items) {
  if (item.kind !== 'skill' || item.root || result.marks.get(item.id) !== 'updated') continue;
  const entry = result.record.items[item.id];
  let seen = trees.get(entry.oid) ?? s.updates?.trees?.get(entry.oid);
  if (!seen) seen = await updates.treeEntries({ run, repoDir: d.dir, treeish: entry.oid });
  if (!seen) continue;                       // git failed: no file marks, the skill stays one unit
  trees.set(entry.oid, seen);
  const changes = updates.fileChanges({ seen, seenTree: entry.oid, head: updates.skillFiles(git.tree, git.modes, item.path), files: entry.files });
  if (changes.size === 0) {                  // every file already seen one by one: fold the entry
    result.marks.delete(item.id);
    result.record.items[item.id] = updates.entryOf(item, fps.get(item.id), git.head);
    result.changed = true;
    continue;
  }
  files.set(item.id, changes);
}
```

`HEX_ID`-invalid `entry.oid` cannot reach git as an option: guard with `typeof entry.oid === 'string' &&
/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(entry.oid)` before `treeEntries` (skip otherwise). `summary` gains `files` and
`trees` (the map of this pass only, so it never grows). `counts` is computed after the loop (it already is: keep
`updateCounts(result.marks, ...)` after the loop).

### 3. extension.js: marking seen

- Split `markItemsSeen`: its body from `const run = ...` becomes `writeSeenChanges(d, u, changes)`; `markItemsSeen`
  builds the changes as today and calls it.
- New `markFilesSeen(d, u, item, rels)`: `const changes = u.files?.get(item.id)`; return when there are none or no rel
  of `rels` is in them; else `writeSeenChanges(d, u, [{ id: item.id, previous: u.record.items[item.id], entry:
  updates.seeFiles({ entry: u.record.items[item.id], item, rels, changes, headTree: u.fps.get(item.id), head:
  u.git.head }) }])`.

### 4. extension.js: diffs

`openItemDiff(d, item, { leftRev, rightRev, leftItem = item, title, pairs })`: `title` is now a function
`(label) => string`; update both existing callers (`openSeenDiff`: `(label) => commitTitle(label, u.last.get(entry.id))`;
the last change in `showChangesCommand`: ``(label) => `${label}: last change (${commit.author}, ${updates.ago(commit.date,
new Date())})` ``).
- Not a skill, or a root skill on either side: `vscode.diff(side(leftRev, leftItem), side(rightRev, item),
  title(item.name))`, as today.
- A skill without `pairs`: `left = (await updates.treeEntries({ run, repoDir: d.dir, treeish: leftRev ?
  `${leftRev}:${leftItem.path}` : '' })) || new Map()`, `right` the same with `rightRev` / `item.path` (a failed read,
  for example a folder absent at that revision, counts as empty). `pairs = updates.changedFiles(left, right).map((rel)
  => ({ rel, left: left.has(rel) ? { rev: leftRev, path: `${leftItem.path}/${rel}` } : null, right: right.has(rel) ?
  { rev: rightRev, path: `${item.path}/${rel}` } : null }))`.
- Then, for a skill (the given or computed `pairs`), with `uri = (p, s) => (p[s] ? gitUri(d.dir, p[s].rev, p[s].path) :
  gitUri(d.dir, '', (p.right || p.left).path))`:
  - 0 pairs: `ui.showInformationMessage(`No file of ${item.name} differs between these versions.`)`.
  - 1 pair: `vscode.diff(uri(p, 'left'), uri(p, 'right'), title(p.rel === 'SKILL.md' ? item.name : `${item.name}/${p.rel}`))`.
  - 2 or more: `vscode.changes(title(item.name), pairs.map((p) => [uri(p, p.right ? 'right' : 'left'), uri(p, 'left'), uri(p, 'right')]))`.
  The SKILL.md fallback goes away. Keep the comment on why an absent side is a URI with an empty rev.
- `openSeenDiff(d, u, entry)`: when `entry.verb === 'updated'` and `u.files?.has(entry.id)`, pass `pairs` built from
  the changes: for each `[rel, c]`: `left: c.mark === 'new' ? null : { rev: c.seenTree, path: rel }`, `right: c.mark
  === 'deleted' ? null : { rev: u.git.head, path: `${entry.path}/${rel}` }`. Otherwise as today (`leftRev` /
  `leftItem` from the record). Then `markItemsSeen(d, u, [entry])` as today (the whole skill: every unseen file was
  just shown).

### 5. extension.js: the file rows' commands

- `skillFileOf(node)`: when `node && node.kind === 'file' && typeof node.item === 'string' && typeof node.rel ===
  'string'`: `const found = updateItemOf({ key: node.item })`; return `{ ...found, rel: node.rel }` when found and
  `found.item.kind === 'skill' && !found.item.root`, else `null`.
- `fileCommit(u, item, rel)`: `updates.lastChanges(new Map([['f', `${item.path}/${rel}`]]), u.git.commits).get('f')`.
- `showChangesCommand(node)`: first, `if (node && node.kind === 'file') { await showFileChanges(node); return; }`.
- `showFileChanges(node)`: `found = skillFileOf(node)`; none → return. `label = `${item.name}/${rel}``,
  `commit = fileCommit(u, item, rel)`, `c = u.files?.get(item.id)?.get(rel)`.
  - `c` (marked): `openItemDiff(d, item, { pairs: [{ rel, left: c.mark === 'new' ? null : { rev: c.seenTree, path:
    rel }, right: c.mark === 'deleted' ? null : { rev: u.git.head, path: `${item.path}/${rel}` } }], title: (l) =>
    commitTitle(l, commit) })`, then `markFilesSeen(d, u, item, [rel])`.
  - not marked, no commit: `ui.showInformationMessage(`No commit of ${labelOf(d)} has changed ${label} yet.`)`.
  - not marked: `parent = rev-parse ${commit.hash}^` (as the item case does); `openItemDiff(d, item, { pairs: [{ rel,
    left: parent.code === 0 ? { rev: parent.stdout, path: full } : null, right: { rev: u.git.head, path: full } }],
    title: (l) => `${l}: last change (${commit.author}, ${updates.ago(commit.date, new Date())})` })` with `full =
    `${item.path}/${rel}``.
- `teamPlugins.openItem` (5240), after `showTextDocument`, replace the marking with:
  - a skill file row (`skillFileOf(node)` found): `markFilesSeen(d, u, item, [rel])` when `u.files?.get(item.id)?.has(rel)`.
  - else an item row that is marked (`found && found.u.marks.has(found.item.id)`): when `found.u.files?.get(id)` exists
    (an updated skill with file marks), `markFilesSeen(..., ['SKILL.md'])` only when it has `SKILL.md` (else
    nothing: opening SKILL.md does not see the other files); otherwise `markItemsSeen` as today (a `new` skill, any
    other kind, or no file marks).

### 6. Tree rows and decorations

- `lib/treeModel.js` `fileRows(owner, base, files = [], more = false, prefix = '', marks)`: `marks` is given (a `Map
  rel -> mark`, possibly empty) only for the files of a non-root skill in a repository whose update summary is known;
  `undefined` keeps today's rows exactly (no new property).
  - With `marks`, every file row gets `item: owner`, `rel: name`, `mark` (`marks.get(name)` when it is `new` or
    `updated`, else `null`), `contextValue: mark ? `skillFile.${mark}` : 'skillFile'`, and when marked `description:
    mark` and `tooltip: `${file}\n${MARK_LINES[mark]}``.
  - With `marks`, every folder row gets `item: owner`, `rel: <folder path>`, and `mark`: `new` when every file row
    below it (at any depth, in this listing) is `new`, else `updated` when any is marked, else `null`; when marked
    also `description: mark` and the tooltip line `MARK_LINES[mark]` after the path. No contextValue.
  - The `more` row and the plugin `scripts/` rows are unchanged.
- `buildTree` item rows: `updates.files` is a `Map mergedId -> Map rel -> mark` (marks include `deleted`). For a
  non-root skill when `updates` is given, call `fileRows(..., updates.files?.get(c.id) || new Map())`. For an `updated`
  skill with a non-empty map, the tooltip's mark line is `Updated since you last looked: <names>` instead of
  `MARK_LINES.updated`: names in the map's order, `<rel>` or `<rel> (deleted)`, the first 5 joined by `, `, then
  ` and <n> more` when there are more. The description (`skill · updated`) and the decoration are unchanged.
- `extension.js` (~2048): the `upd` object gains `files: new Map([...(summary.files || [])].map(([id, ch]) => [prefix
  + id, new Map([...ch].map(([rel, c]) => [rel, c.mark]))]))`.
- `fileUri(key, rel)` next to `itemUri`: `vscode.Uri.from({ scheme: ITEM_SCHEME, path: `/${key}`, query:
  encodeURIComponent(rel) })` (the query keeps it apart from any item key).
- `getTreeItem`: a `file` or `folder` node with `node.mark && node.item` gets `item.resourceUri = fileUri(node.item,
  node.rel)` (its icon stays the explicit ThemeIcon).
- `updateProjectStates`: also walk, recursively, the children of each item row: a node with `mark && item` adds
  `fileUri(c.item, c.rel).toString() -> { project: null, mark }`. `itemDecoration(null, mark)` then gives `N` / `M`.
- Test hook: `decoration: (key, rel) => ...provideFileDecoration(rel === undefined ? itemUri(key) : fileUri(key,
  rel))`; `updates` adds `files: Object.fromEntries([...(s.files || [])].map(([id, ch]) => [id,
  Object.fromEntries([...ch].map(([rel, c]) => [rel, c.mark]))]))`.

### 7. package.json

The `teamPlugins.showChanges` entry of `view/item/context` (line ~534): `"when": "view == teamPlugins.plugins &&
viewItem =~ /^(child(\\.project(Enabled|Disabled))?|skillFile(\\.(new|updated))?)$/"`. The palette entry stays hidden.

## Impact
- `openItemDiff` callers: `openSeenDiff` (What changed, Show changes on a marked item), `showChangesCommand` (last
  change): both pass `title` as a function now. A rule, command, agent or MCP diff is unchanged.
- A removed skill (`verb: 'removed'`) and a `new` skill keep the computed pairs (right or left side empty): every file
  is listed, as before.
- `markItemsSeen` callers (`openSeenDiff`, Mark all as seen, `openItem`): unchanged behaviour except the `openItem`
  rule above. Mark all as seen writes plain entries (no `files`).
- `computeMarks` callers: only `updateRepo`. `baselineRecord`, `markSeen`, `mergeSeen`: unchanged.
- `updateCounts`, the view badge, the repository row's counts and the notification count skills, not files:
  unchanged.
- The live scenario's existing tab and tooltip assertions still hold (two files changed in the first commit: a
  multi-file diff titled `code-review (Alice, `; the last change also touched two files).
- `test/treeModel.test.js` "a skill and a plugin list their files..." passes no `updates`: its rows keep
  `contextValue === undefined`.

## Not handled
- Root skills, plugin `scripts/` files, symlinks leaving a skill folder (request's Out of scope).
- A `new` skill's file rows carry no mark; it is seen as a whole.
- No "Last changed by" line in file row tooltips.
- The own-commit rule stays per skill: a commit of the user's own that touches a skill records the whole skill seen
  (as today).
- When git cannot list the seen tree, the skill has no file marks and behaves as one unit (as today).

## Tests

`test/updates.test.js` (ids: use 40-hex strings such as `'a'.repeat(40)`; modes `'100644'`, `'100755'`):
- Replace the `treeFiles` part of "readGitData, rangeHashes and treeFiles on a repository" (rename it "...and
  treeEntries..."): `treeEntries({ treeish: 'HEAD:review/skills/code-review' })` → keys `['SKILL.md',
  'checklist.md']`, each `{ oid, mode: '100644' }` with `oid === git(['rev-parse',
  'HEAD:review/skills/code-review/checklist.md'])`; with the tree id `fps.get('review/skills/code-review')` → the same
  map; `${first}:review/skills/code-review` → keys `['SKILL.md']`; `''` → empty map; `'nope'` → `null`.
- `skillFiles`: tree with `s` (040000), `s/SKILL.md`, `s/sub` (040000), `s/sub/x.md`, `s2/y.md` → keys `['SKILL.md',
  'sub/x.md']` with their oid and mode.
- `changedFiles`: left `{ a: A, b: B, c: C/100644 }`, right `{ a: A, b: B2, c: C/100755, d: D }` → `['b', 'c', 'd']`;
  a rel only in left is listed too.
- `fileChanges`:
  1. no overrides: seen `{ SKILL.md: A, checklist.md: B, old.md: C }`, head `{ SKILL.md: A, checklist.md: B2, new.md:
     D }`, seenTree `T` → exactly `checklist.md: { mark: 'updated', seenTree: T, oid: B2, mode: '100644' }`,
     `new.md: { mark: 'new', seenTree: '', oid: D, ... }`, `old.md: { mark: 'deleted', seenTree: T, oid: null, mode:
     null }`, in that key order.
  2. override `checklist.md: { oid: B2, mode: '100644', tree: T2 }` → no `checklist.md` entry.
  3. override `old.md: { oid: null, mode: null, tree: T2 }` → no `old.md` entry.
  4. override `checklist.md: { oid: B2, ..., tree: T2 }` with head at `B3` → `updated` with `seenTree: T2`.
  5. invalid overrides (`tree: 'x'`; `oid: null` with a mode; `files: 'junk'`) → same result as case 1.
  6. only the mode differs → `updated`.
  7. override `new.md: { oid: D, mode, tree: T2 }` (seen one by one after it was added) → no `new.md` entry.
- `seeFiles` (item `{ id, kind: 'skill', name: 's', path: 'p/s' }`, entry `entryOf(item, T, C1)`):
  1. changes of case 1, rels `['checklist.md']` → `{ ...entry, files: { 'checklist.md': { oid: B2, mode: '100644',
     tree: H } } }` (`oid`, `commit`, `path` unchanged).
  2. rels `['old.md']` → `files['old.md']` is `{ oid: null, mode: null, tree: H }`.
  3. rels = every key → deep-equals `entryOf(item, H, C2)` (no `files`).
  4. an entry with an earlier valid override and an invalid one, rels `['new.md']` → keeps the valid one, drops the
     invalid one, adds `new.md`.
  5. a rel not in changes (`['nope']`) → `files` holds no `nope`.
- `computeMarks: a rename moves the record`: add a case where the prior entry has `files` and different content → the
  carried entry has the same `files` beside `seenPath` / `seenName`.

`test/treeModel.test.js` (new tests next to "a skill and a plugin list their files..."):
- A skill with files `forms.md`, `checklist.md`, `references/api.md`, `references/b.md`, `new/one.md`,
  `new/deep/two.md`, built with `updates = { marks: new Map([[id, 'updated']]), last: new Map(), now: new Date(),
  files: new Map([[id, new Map([['checklist.md', 'updated'], ['new/deep/two.md', 'new'], ['new/one.md', 'new'],
  ['old.md', 'deleted'], ['references/api.md', 'new']])]]) }`:
  - `checklist.md` row: `mark 'updated'`, `description 'updated'`, `contextValue 'skillFile.updated'`, `item: id`,
    `rel 'checklist.md'`, tooltip `<file>\nUpdated since you last looked`.
  - `forms.md` row: `mark null`, `contextValue 'skillFile'`, no `description`, tooltip `<file>`.
  - `references` folder: `mark 'updated'`, `description 'updated'`, `rel 'references'`; its `api.md`: `new`,
    `skillFile.new`; its `b.md`: unmarked.
  - `new` folder: `mark 'new'`; `new/deep` folder: `mark 'new'`.
  - the skill row: description `skill · updated`; tooltip contains `Updated since you last looked: checklist.md,
    new/deep/two.md, new/one.md, old.md (deleted), references/api.md` and not the plain line alone.
- Seven changed files → the tooltip line ends `, <5th name> and 2 more`.
- A marked `updated` skill with `updates` but no `files` entry: file rows have `contextValue 'skillFile'`, no mark, and
  the tooltip has the plain `Updated since you last looked` line.
- The existing test (no `updates`) is unchanged: `contextValue` stays `undefined`, no `item` / `rel` / `mark`
  property (`assert.equal(row.mark, undefined)` for one row).

`test/live/updates.live.js`: update the header comment, then:
- In "the view marks the two items": also assert `tooltip.includes('Updated since you last looked: SKILL.md,
  checklist.md')` and `t.find('file:team-test:review/skills/code-review:checklist.md').description === 'new'`.
- New steps right after "Show changes on a seen item shows its last change" and before "delete the seen skill through a
  partial copy" (`ITEM = 'team-test:review/skills/code-review'`, `SEEN = path.join(hook.storage, 'seen',
  `${key}.json`)`, `seenEntry = () => JSON.parse(fs.readFileSync(SEEN, 'utf8')).items['review/skills/code-review']`):
  1. `a teammate changes only checklist.md and adds a reference`: in `work`, append to `checklist.md`, create
     `references/api.md`, commit as Alice (`Update the checklist`), push; `syncNow`; wait for the code-review
     description `skill · updated`; `t.idle()`. Assert: the tooltip contains `Updated since you last looked:
     checklist.md, references/api.md`; row `file:<ITEM>:checklist.md` has description `updated` and contextValue
     `skillFile.updated`; row `folder:<ITEM>:references` description `new`; row `file:<ITEM>:references%2Fapi.md`
     contextValue `skillFile.new`; `hook.decoration(ITEM, 'checklist.md').badge === 'M'`, `hook.decoration(ITEM,
     'references').badge === 'N'`; `hook.badge().value === 1`; `hook.updates(key).files['review/skills/code-review']`
     deep-equals `{ 'checklist.md': 'updated', 'references/api.md': 'new' }`.
  2. `Show changes on a file row opens that file alone`: `executeCommand('teamPlugins.showChanges', { kind: 'file',
     item: ITEM, rel: 'checklist.md' })`; wait for a tab starting `code-review/checklist.md (Alice, `; wait for the
     checklist row's contextValue `skillFile`; then the skill is still `skill · updated`, `hook.badge().value === 1`,
     and `seenEntry().files['checklist.md']` exists.
  3. `opening the last changed file clears the skill`: `executeCommand('teamPlugins.openItem', { kind: 'file', file:
     path.join(clone, 'review', 'skills', 'code-review', 'references', 'api.md'), item: ITEM, rel:
     'references/api.md' })`; wait for the description `skill`; `hook.badge() === null`; `seenEntry().files ===
     undefined`.
  4. `a skill diff with one changed file names that file`: `workbench.action.closeAllEditors`; Alice appends to
     `checklist.md` again, commits, pushes; `syncNow`; wait for `skill · updated`; `executeCommand(
     'teamPlugins.showChanges', { kind: 'skill', key: ITEM })`; wait for a tab starting `code-review/checklist.md (Alice, `;
     assert no tab starts with `code-review (Alice, `; wait for the description `skill` and `hook.badge() === null`.
- The rest of the scenario must still pass unchanged.

## Keep in step
- `README.md`, "Staying up to date": after the sentence on N / M marks, say that the files inside a skill are marked
  too, that **Show changes** on a file shows that file's diff, that a skill stays marked until each of its changed
  files is seen (its tooltip lists them), and that its own **Show changes** opens only the files that changed;
  "opening a diff or file marks it seen" stays true (a file marks only itself). Keep it short (two sentences).
- `docs/development.md`, update summary bullets: one new bullet after the `computeMarks` bullet: per-file seen state
  of a non-root skill (`fileChanges` against the seen tree listed with `git ls-tree -r -z <oid>`, cached per tree id
  for one pass, HEAD side from `git.tree`; the entry's `files` overrides `{ oid, mode, tree }` written by
  `seeFiles`, folded back into a plain entry once every file matches HEAD, by `seeFiles` or by the update pass;
  no file marks when the seen tree cannot be read; file and folder rows carry a `team-plugins:/<item key>?<rel>`
  resourceUri and the contextValues `skillFile`, `skillFile.new`, `skillFile.updated`). In the **What changed** /
  **Show changes** bullet: a skill diff lists only the files that differ (`changedFiles`; tree ids as revisions for the
  seen side), one file opens `vscode.diff` titled with `<skill>/<file>` (just the skill for SKILL.md), none shows
  "No file of … differs"; Show changes on an unmarked file row shows the last commit that touched that file.
- `docs/code-shape.md`, after the `seenPath` bullet: per-file seen state lives inside the skill's entry (`files`) so
  the record stays version 1 and older builds keep reading it; the seen side of a file diff is `<tree id>:<rel>`, which
  does not depend on where the skill was at the time.
- `AGENTS.md`, Layout, the `updates` export list: replace `treeFiles` with `treeEntries`, add `skillFiles`,
  `changedFiles`, `fileChanges`, `seeFiles`. Keep the file under 24,000 bytes (14,882 now).
- `package.json`: the menu `when` above. Version unchanged.

## Commands
```
node --check extension.js
node scripts/test.js updates treeModel
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js updates
```
(`live-test.js` is pre-approved: isolated profile, nothing installed. Run it after the unit suite passes.)

## Hand checks
Setup: install the build (`python scripts/live_check.py install`), `settings backup`, a fixture repository built with
`scripts/make-test-repo.js <scratchpad>/team-plugins.git` added to `teamPlugins.repositories` with `review` enabled,
and a work clone of it in the scratchpad with a git identity (Alice). Before the user reloads, Alice's first commit
adds `review/skills/code-review/checklist.md` and is pushed, so the window's first sync records it (a baseline marks
nothing).

### Test 1: a changed file inside a skill shows its own mark
Window: any.
1. Open the **Team Plugins** view and expand `review`, then `code-review`.

**Ping me**: `ready for test 1` (I push a commit by Alice that edits `checklist.md` and adds `references/api.md` under
`code-review`: it can only happen after the window has seen the current version).

2. Press `Sync now` in the view title (or wait for the notification).
3. Hover the `code-review` row.
4. Look at the file rows under `code-review`.

Expected:
- 👁 `code-review` shows `skill · updated` and the `M` badge; its tooltip says `Updated since you last looked:` with
  the file names.
- 👁 The changed file row shows `updated` and an `M` badge in the updated colour; the added file row and its folder
  show `new` and an `N` badge in the new colour.
- 📋 `live_check.py status --since install` shows no error from Team Plugins.

### Test 2: Show changes on a file row
1. Right-click the `updated` file row and choose `Show changes`.

Expected:
- 👁 A diff opens titled `code-review/<file> (Alice, …)` showing only that file; the row loses its mark, `code-review`
  stays `updated`.
- 📋 The seen record holds a `files` entry for that file.

Cleanup: `settings diff`, `settings restore`, `settings diff` (no difference); the fixture repository and work clone
removed. The installed build stays.

## Don't
- No commit. No change outside the files listed above without reporting it (the request and plan files are not yours
  to edit).
- Don't run `cursor --install-extension` or start the user's Cursor; `node scripts/live-test.js` is allowed.
- Don't add a dependency; nothing under `lib/` may require `vscode`.
- Edit files with the Edit tool, not `sed -i` (line endings: see `.claude/implement.md`).
- Don't change the seen record's version, `baselineRecord`, `mergeSeen` or the own-commit rule.
- Count dialog call sites with a multiline search (`vscode\.window\s*\.\s*show`) if you need to.

## Changes after review
Antigravity review (`gemini-4-neon-high`, 2026-12-08) and the plan check:
- `computeMarks` no longer skips a skill whose tree is back to the recorded one while its entry holds valid per-file
  overrides (`hasOverrides`): it is marked `updated` (or recorded, for an own change) so the file pass shows a revert of
  a file seen one by one, or folds the stale overrides away. The rename carry keeps `files` in that case too.
- `validOverride` checks that `tree`, `oid` and `mode` are strings before testing them.
- `treeEntries` refuses any tree-ish but `HEAD` or a full object id with an optional `:<path>` (it returns `null`);
  `updateRepo` drops its duplicate id regex. `skillFileOf` refuses an empty `rel`.
- Docs: only marked file and folder rows carry the resourceUri, folder rows have no contextValue; `revFileArgs` serves
  a full object id (commit or tree) — `docs/development.md` and the comment in `lib/sync.js`. The `buildTree` comment
  names `updates.files`.
- Tests added: the revert and rename-back cases, non-string overrides, an override-only deleted file, a file seen
  deleted then added back, `treeEntries` refusing options and short names, a `new` skill's plain file rows, folder rows
  without a contextValue, the skill tooltip without the plain line; live steps for opening the skill row (only SKILL.md
  seen) and Show changes on an unmarked file row (its last change).
- Declined: a file named `__proto__` in `seeFiles` (a null-prototype object would upset `mergeSeen`'s deep equality).

Hand check, first run (2026-12-08), two older bugs fixed here with the user's approval:
- A first clone could finish during the apply that read its catalog from the missing folder; `updateRepo` then made
  the baseline from that empty catalog (the record held `"items": {}`) and every item showed `new`. `readCatalog`
  now returns `missing: true` for a missing folder and `updateRepo` skips such a catalog (test in
  `test/catalog.test.js`).
- Cursor appends a `FileDecoration`'s tooltip to a tree row's own tooltip on its last line, so the mark line showed
  twice (`New since you last looked • New since you last looked`). `itemDecoration` returns `{ badge, color }` and the
  provider passes no tooltip (the rows' tooltips already carry the project and mark lines).
- Docs: `docs/development.md` (baseline bullet, decorations bullet), `docs/code-shape.md`, `AGENTS.md` (`catalog`'s
  `missing`).

Second Antigravity round (`gemini-4-neon-high`, 2026-12-08), all agreed and fixed:
- The `missing` guard covered only the first clone of a wider race: an apply started by another repository's sync
  could keep a catalog from before this repository's sync (`syncing && catalogs.has`) and reach `refreshUpdates`
  after that sync ended, so a branch switch's baseline or a pull's marks mixed the old catalog with the new HEAD.
  Each repository state now counts its ended syncs (`syncs`, incremented in `syncRepo`'s `finally`); `doApply`
  records the count for each catalog it reads outside a sync and `refreshUpdates(readAt)` skips a repository whose
  count differs (the notification waits for the next apply too). The `missing` guard stays for a clone another window
  is making.
- `updateRepo` clears `s.updates` when it skips a missing folder (marks and badge no longer stay stuck).
- `hasOverrides(entry, item)` applies only to a non-root skill; `DECORATION_TOOLTIPS` renamed `PROJECT_STATES`; the
  decoration docs say "carries"; a comment in `updateRepo`; `test/catalog.test.js` asserts `missing` once and its
  absence for an existing folder; a unit test for overrides on a rule and a root skill.
- Not unit-tested: the `readAt` skip (in `extension.js`); the live scenarios cover the sync paths it gates.

Third Antigravity round (`gemini-4-neon-high`, 2026-12-08): every second-round fix checked, the `syncs` / `readAt`
skip audited (local repositories, drafts, duplicates, busy or failed syncs, added or removed repositories, the first
apply, notifications); no new finding.
