# 60. Pause changed hooks, MCP servers and scripts after an update: plan

## Context

Request: 60-review-executable-updates.md (read it first, whole). Branch `request/60-review-executable-updates`. Version
stays 1.0.20 (the release commit bumps it). Read `docs/code-shape.md` before touching `extension.js` or `lib/`. Lines are
those of the branch before the change.

| File | What changes |
|---|---|
| `lib/codeVersions.js` (new) | what code a commit holds: the components of each item |
| `lib/pausing.js` (new) | the record of accepted versions, the pause decisions, own commits, message texts |
| `lib/materialize.js` | `syncCopy` (561): a `held` set of files |
| `lib/sync.js` | `syncManaged` (121), `syncChecked`, `switchInPlace` call: a `prepare` callback and the result kind `waiting` |
| `lib/treeModel.js` | `buildTree`, `repoStatus`, `buildRepoNode` |
| `lib/updates.js` | `noticeMessage` (624) |
| `extension.js` | `doApply` 942, `prepareManagedCopies` 845, `checkManagedPlan` 810, `syncPartials` 2075, `doRefresh` 466, `syncRepo` 521, `notifyAfterSync` 687, `refreshUpdates` 1342, `showUpdateNotice` 1521, `showChangesCommand` 1839, `updateStatus` 2284, `PluginTree` 2664, `onCheckboxChange` 2760, `enableInProjectCommand` 2859, `timedSync` 2957, `startWatchers` 3011, `enableNew` 4163, `offerPresets` 4231, `renameCommand` 4842, `syncChangedSources` 7638, activation 7699, `testHook` 7424 |
| `package.json` | `when` clauses of the view's menus |

Words used here: a **component** is one piece of code that can be accepted (an MCP server entry, a hook configuration, a
script, the MCP servers declared in `plugin.json`). It has a **key** made from its content only. The **record** lists the
accepted keys of one repository on this machine. **Raw selection**: `selection.effective` as today, before pauses.

## Measured facts (don't measure them again)

Scripts run in scratch repositories, 2026-12-14, Windows, git 2.47.0:

- With `GIT_INDEX_FILE=<temp file>`, `git read-tree <rev>` then `git checkout-index -a --prefix=<dir>/` writes the
  files of any commit to `<dir>`. The clone's index, files and `git status` don't change. 302 files: 0.26 s.
- `readCatalog` of such a folder equals `readCatalog` of the clone, whatever the folder is called (the test fixture, a
  plugin at the repository root, a marketplace without names).
- `git ls-tree` gives mode `100755` on Windows too; a commit that only changes the mode keeps the object id.
- `git merge-tree --write-tree HEAD <upstream>` prints first the tree that `git rebase --autostash <upstream>` then gives
  `HEAD`. `makeGit`'s `run(args, cwd, timeout, { env })` passes `env` on after removing inherited `GIT_*` variables.
- `git log <rev> -- <path>` lists a merge commit whose merge itself changed the path.
- `settings` changes: `syncChangedSources` refreshes every repository, not only the changed one.
- `readHooks(dir).file` is the manifest itself when the hooks are inline in `plugin.json`.

From notes, not checked again: Cursor follows an item added to or removed from a registered folder after 1.0 to 1.4 s, so a
hook that just went can still fire in that time; a removed then restored MCP server starts with its new arguments.

Baseline: `node scripts/test.js`: 1025 tests, 1019 pass, 6 skipped.

## Design

### 1. What code a commit holds (`lib/codeVersions.js`)

```js
codeOf({ run, repoDir, rev, workRoot }) -> { code, catalog }   // rev: a commit or a tree; throws on any git failure
```

- `git ls-tree -r -z <rev>` (reuse `parseLsTree` of `lib/updates.js` with its `modes` map).
- Write the files to `<workRoot>/<random>/<basename of repoDir>` with the two commands above (temp index in the same
  random folder, `-c core.longpaths=true`, env `GIT_LFS_SKIP_SMUDGE: '1'`), run `readCatalog` on it, compute the
  components, and delete the random folder in a `finally` with `fsUtil.removeTree`. A failing deletion is ignored.
- At each call, also remove folders of `workRoot` older than one hour (a window that stopped half-way).

`code` is plain JSON: `{ plugins: [{ id, path, whole: [component], shared: [component], items: [{ id, path, kind, name,
own: [component], usesShared: boolean }] }] }`, with the repository's own ids (no `<repo>:` prefix) and paths relative to the
repository, `/` separated. `path` of an item comes from `updates.itemPath` logic (hooks: the hook file).
A component: `{ key, type: 'server' | 'hooks' | 'script' | 'declared', file, name? }`.

Keys (`canonical(v)`: JSON with object keys sorted at every level; sha1 as elsewhere):

| type | key | file |
|---|---|---|
| `server` | `server:` + sha1(canonical(entry)), entry from `updates.serverEntry` | the MCP file |
| `hooks` | `hooks:` + sha1(canonical({ version, hooks })) of the hook configuration only: the manifest's `hooks` object when inline, else the parsed hook file; a file that doesn't parse: sha1 of its text | the hook file, or the manifest |
| `script` | `script:` + the object id | the script |
| `declared` | `declared:` + sha1(canonical([mcpServers value of the active manifest, object ids of the files it names])) | the manifest |

The server's name, the plugin's description and version, and every path stay out of the keys: a rename with the same
content is the same key.

- **Script**: an entry of mode `100755`, or whose name ends (lower-cased) with one of `.sh .bash .zsh .fish .ksh .command
  .ps1 .psm1 .psd1 .bat .cmd .vbs .vbe .wsf .wsh .hta .ahk .js .mjs .cjs .jsx .ts .mts .cts .tsx .py .pyw .pyz .rb .pl .pm
  .php .lua .r .jl .tcl .awk .groovy .kts .nu .applescript .scpt .exe .dll .so .dylib .com .msi .jar .class .wasm .node`.
  Never a submodule (mode `160000`). Export `SCRIPT_EXTENSIONS` and `isScript(path, mode)`.
- **Owner of a script**: the skill with the longest folder that contains it, a root skill (`child.root`) excepted. Any
  other script below the plugin's folder is **shared**.
- **Items**: a skill's `own` is its scripts; an MCP server's its `server` component; the hook group's its `hooks`
  component. `usesShared` is true for MCP servers, the hook group and a root skill. Rules, commands, agents: none.
- **Whole**: when the active manifest (`manifestOptions(dir).manifest`) declares `mcpServers` and it isn't empty (`{}` or
  `[]`), `whole` is its `declared` component; else empty. A plugin with a non-empty `whole` is paused as a whole for
  `whole` and for `shared`.

`readCode({ file, commit, compute })`: a disk cache `<storage>/code/<record key>.json`, `{ version, commits: { <commit>:
code } }`, the 8 last commits, written with `writeFileAtomic`. An unreadable file or another `version` is an empty
cache; a failing write is ignored. Trees are never cached. Bump `version` when the keys or the script list change (comment).

`keyAt({ run, repoDir, rev, component })` -> the key the component's file gives at `rev` for the same type (and server
`name`), or null when it isn't there. Shared code with `codeOf`, not a copy of the rules.

### 2. The record (`lib/pausing.js`)

`<storage>/accepted/<sha1(d.normalized), 16 characters>.json`: one per repository, shared by all its clones (a project's
branch clone has its own `d.key` but the same `d.normalized`).

```js
{ version: 1, revision, accepted: { <key>: <ISO date> }, items: { <clone key>: { <item path>: { commit, code } } }, asked }
```

- `revision`: a new `randomUUID()` whenever `accepted` changes, and only then.
- `items`: for each clone, the last commit at which the item was there with all its components accepted (an item without
  code too), and `code`, the sha1 of its sorted keys. It is written only when the entry is missing or `code` differs.
  **Per clone on purpose**: with one entry per item, two windows on two branches would overwrite each other at every apply,
  each write waking the other. It only serves the wording and the diff; it never decides a pause.
- `asked`: when a window last showed the question.

`readRecord(file)`: missing -> null; damaged or another shape -> `{ damaged: true, revision: 'damaged', accepted: {}, items:
{} }` (nothing is accepted: everything that runs code pauses, and a tick writes a good record); any other read error is
thrown. `updateRecord(file, fn)`: as `updates.updateSeen` (same lock options), `fn` gets `readRecord`'s result and returns
the new record or undefined.

**Baseline.** A missing record means the feature never ran for this repository here: every component of every clone of it
that exists now is accepted. The clones: `d.dir`, `d.globalDir`, `d.otherClones` and those of `readExistingClones` whose
origin normalises to `d.normalized`. Codes are computed before taking the lock; under the lock, a record that appeared
meanwhile wins. A clone whose `HEAD` can't be read (empty repository) is left out.

### 3. Deciding (`lib/pausing.js`, pure)

```js
pausedItems({ code, record, cloneKey, eff, prefix }) -> { paused: Map(id -> { reason, whole, name, kind, path, plugin, components }), held: Map(plugin id -> Set(path relative to the plugin folder)) }
applyPauses(eff, paused) -> a new Map in the shape of `selection.effective`
```

`eff` is the raw selection; ids in the results carry the `prefix` (`<repo>:`).

- A component is unaccepted when its key isn't in `record.accepted`.
- A plugin with a non-empty `whole`, raw active, with an unaccepted component in `whole` or `shared`: the plugin id is paused
  (`whole: true`), and none of its items is listed.
- Else each item the raw selection includes whose `own` (and `shared` when `usesShared`) has an unaccepted component is
  paused; `components` are the unaccepted ones. The hook group counts as on when its id is included and
  `hooksDisabled` is false.
- An item of the working tree that isn't in `code` (the user's own uncommitted work) is never paused.
- `reason`: `'added'` when no clone in `record.items` knows the item's path, else `'changed'`.
- `held`: for each plugin with a paused item that has an unaccepted **shared** component, the unaccepted shared
  scripts. Nothing is held when nothing is paused: there would be no tick to release it.

`applyPauses`: every entry keeps its raw values in `raw: { active, full, included, hooksDisabled }`. A paused item leaves
`included`; a paused hook group also sets `hooksDisabled`; `full` becomes false; `active` is false when nothing is left or
the plugin is paused as a whole (then `included` is empty). Entries without a pause are returned unchanged but for `raw`.

**Own commits.**

```js
trustOwn({ run, repoDir, revs, self, components, record }) -> Set of keys
```

For each unaccepted component (`self` empty: none):

1. `git log --topo-order -n 500 --format=%H%x00%P%x00%ae <revs> -- <file>`. No commit, or 500 of them: not trusted.
2. Go through them in order. Skip one listed in `behind`, or whose `keyAt` equals that of one of its parents (it touched
   another part of the file, such as another server).
3. `keyAt` is accepted there: add that commit's own history for the file (`git rev-list <commit> -- <file>`) to `behind` and
   go on. This is why it doesn't simply stop: a merge can hide a teammate's commit on the other side.
4. The author isn't `self`: not trusted.
5. The component isn't in any parent, but the file's object id is elsewhere in a parent's tree (`git ls-tree -r`): the
   user moved somebody's file without changing it: not trusted.
6. All commits passed: trusted.

Results that are "not trusted" are remembered in memory per repository for `(revs, key)`, so a paused item costs nothing at
each apply.

### 4. The rule of the copies

Unaccepted code of a paused item never enters a plugin copy.

`syncCopy(plugin, includedIds, holderDir, hooksDisabled, held = new Set())`, managed copies only (paths compared with `keyOf`):

- First build: a held file isn't copied and has no record entry.
- Ordinary decision loop: when the decision is `toCopy`, the source exists and the path is held, neither side is touched and
  the record keeps its entry (`setBase(baseEnt.rel, baseEnt.hash)` when there is one, as for a skipped path). Deletions
  (`source` undefined), `toSource`, `same` and `conflict` stay as they are.
- `syncExecutable` doesn't carry a mode from the repository for a held path.
- `resolveConflict` doesn't change: the user picked that version.

The next sync after the tick then sees an ordinary change on the repository's side.

A plugin paused **as a whole** stays out of `syncCopy` for as long as it is paused: `prepareManagedCopies` only reads its
conflicts (`readCopyConflicts`), and marks the entry `unsent: true` when it was on at the last apply, so an edit waiting in
the copy is sent once the plugin is back. Another window can still have the plugin registered: writing the new
`plugin.json` there would start the new servers.

### 5. The apply (`extension.js`)

`stateOf(d.key)` gets `code` (`{ commit, code }`), `record`, `paused` (Map), `announcePauses`, `knownPaused` (Set of ids).

In `doApply`, after `migrateIds` and before `selection.effective`, for each active managed repository whose checkout was
read: `await loadPauses(d, checkouts.get(d.key))`:

1. `s.code` for that commit (memory, then `readCode`).
2. The record, with the baseline when it is missing.
3. The paused items for the raw selection; `trustOwn` on their components with `revs: [commit]`; the trusted keys are
   accepted in the record.
4. `items` of this clone key, when something differs.
5. `s.record` is the record that was written or read.

A failure sets that plan's `problem` (so `keepAll` leaves the copies and registrations as they are), is logged, and makes
`retryApply` true. A repository whose `s.code` isn't for the checkout read must never be registered from a new copy.

`effectiveSelection(user = userSelection(), project = projectOverrides())` returns `applyPauses(selection.effective(...),
<paused of every managed repository>)` and `held`, computed from `s.code` and `s.record`. It replaces
`selection.effective` in `doApply`, `enabledLocalIds`, `updateStatus`, `outsideProvider.updateMatches` and
`PluginTree.getChildren`. `enableNew`, `offerPresets` and `lib/presets.js` keep the raw selection: for them a paused item is on.

- Managed entries carry `held` and `frozen` (paused as a whole); both `syncCopy` calls pass `held`.
- `plan.accepted = s.record.revision`. Under the lock in `prepareManagedCopies`, and in `checkManagedPlan`, the record is
  read again: another revision (or a missing file) throws `staleCopyError()`, like a moved `HEAD`.
- `partial` of an entry uses `raw.full` and `raw.hooksDisabled`.
- `startWatchers`: a watcher on `accepted/*.json` (as `seen/`) calls `debouncedApply()` only when the file's `revision`
  isn't the one of `s.record`.

### 6. Accepting (`extension.js`)

`acceptPaused(d, ids)` and `acceptTurnedOn(ids)` add component keys to the record, set `items` for the accepted items, and
store the result in `s.record`. They use `s.code`, the version the view shows. **They finish before any settings
write**: an apply in between would see the item on and unaccepted. When the record can't be written, show
`Team plugins: cannot accept the new version: <message>`, write no setting and refresh the view (the box goes back).

- `onCheckboxChange`: a ticked node whose key is paused is accepted (all its `components`: a shared script is then accepted for
  the others too) and **nothing else happens** for that node: no change of the user's selection, no project setting, then
  `apply()`. An unticked node, or any other ticked one, works as today.
- `acceptTurnedOn(ids)`: the items below the ids (a plugin id: its items, its hook group and `whole` + `shared` when it has a
  `whole`) that the raw selection, project included, doesn't include now. Items already on are left out, so a paused item
  stays paused. Called by `onCheckboxChange` (ticked nodes), `offerPresets` (the ids of `changes.items` and
  `changes.plugins`), `enableNew` and `enableInProjectCommand`. Never from a settings change.
- `renameCommand` on a paused item, or on a plugin with a paused item, stops with: `Team plugins: <name> is paused. Tick it to
  accept the new version, or untick its plugin, before renaming it.` (its uncommitted new id would escape the pause).

### 7. Asking before an automatic update

`syncManaged` takes `prepare({ head, tip, ahead })`, an async callback. It is called under the checkout lock, in
`syncChecked` right before the rebase (after the conflict check), and before `switchInPlace`. It returns the list of
items that would be paused, or `[]`. A non-empty list before the rebase gives `{ kind: 'waiting', head, upstream:
candidate.tip, behind, items }` and changes nothing. `switchInPlace` ignores the list. When it throws, the sync ends with
`{ kind: 'error', message: 'cannot check what the update would pause: <message>' }`.

The callback, in `extension.js`:

1. Always: write the baseline when the record is missing. Without it, the first update after installing this version would
   be accepted as "what was installed".
2. When the sync doesn't ask: `[]`.
3. When it asks: the tree is `tip`, or the first line of `git merge-tree --write-tree <head> <tip>` when the clone is ahead
   (a non-zero exit throws). `codeOf` of that tree; the raw selection of `mergeCatalogs` with this repository's catalog
   replaced by the incoming one (so renames are followed); `pausedItems`; `trustOwn` with `revs: [tip, head]` (its keys
   count as accepted for this answer and are not written). The answer is the paused ids that aren't already paused now.

`refresh`/`doRefresh`/`syncRepo` get `ask` (default false):

| Caller | `ask` |
|---|---|
| activation, `timedSync` (timer and offline retry) | true |
| `syncChangedSources` | true, except the repositories in `check` (their own URL or branch changed) |
| `syncNow`, Discard, after Merge default or a created branch, **Update now** | false |

`notifyAfterSync`, kind `waiting`: under the record's lock, when `asked` is missing, in the future or at least 24 hours old,
set it to now and show the message; otherwise log one line. The answer isn't awaited inside the queue. Texts (exact):

- `Team plugins: updating <label> will pause <n> items until you review them: <list>.`, for one: `... will pause 1 item until
  you review it: <list>.` Buttons `Update now`, `Later`.
- `<list>`: `MCP server <name>`, `hooks of <plugin>`, `skill <name>`, `plugin <name>` (paused as a whole), in catalog order,
  joined with `, `; five at most, then ` and <n> more`.
- **Update now**: `refresh({ sync: true, userInitiated: true, keys: new Set([d.key]) })`. Anything else: nothing.

`waiting` is a normal, successful check: `recentlySynced` accepts it, `errorShown` is reset, the status bar doesn't
warn. `repoStatus`: `{ text: 'Update available', icon: 'cloud-download', problem: false }` (through `withOtherClones`).
`buildRepoNode` adds the tooltip line `Waiting: it will pause <list>. Sync now installs it.`

### 8. Telling what was paused

`announcePauses` is set when this window moved the clone: `notifyAfterSync` for `cloned` (when the record already
existed), `updated` and `switched`, and after Commit and push, Push to a new branch, Merge default branch and Discard, before
their `refresh`. In `refreshUpdates`, when it is set: the new ones are the ids of `s.paused` not in `s.knownPaused`.

- An update notice is due: `noticeMessage` gets `paused` (the list) and appends ` <n> items are paused until you review them:
  <list>.` (one: ` 1 item is paused until you review it: <list>.`), and the buttons are `Show`, then `What changed` when it
  had it. With new pauses it never returns null: without a text of its own it is `Team plugins: <label> updated.` + that.
- No update notice: the message is `Team plugins: <label>: ` + that sentence without its leading space, with `Show`.
- `Show` opens the view and reveals the first paused row (as `revealRepo`).

`s.knownPaused` becomes the ids of `s.paused` after every apply.

### 9. The view

| Row | Change |
|---|---|
| A paused item | unticked; description ends with ` · Paused: changed by update` or ` · Paused: added by update`; icon `debug-pause` with the colour `list.warningForeground`; tooltip line `An update changed code this item runs. Show changes opens the diff. Tick it to accept this version.` (added: `An update added this item. ...`); checkbox tooltip `Paused: tick to accept this version and turn it on` |
| A plugin paused as a whole | the same on the plugin's row; its items show unticked |
| A plugin with paused items | ticked and counted from the raw selection, as before the pause; ` · <n> paused` in its description |
| Status bar tooltip | a line `Paused until you review them: <n>` |

The context cost counts only what runs (the paused selection). `contextValue`: a paused row gets the suffix `.paused`, last.
In `package.json`, every `when` that matches `plugin`, `child` or `hooks` with an end anchor accepts `(\\.paused)?`
before it, and **Show changes** also matches `^(plugin|child|hooks)(\\.project(Enabled|Disabled|Partial))?\\.paused$`.

**Show changes** on a paused row (checked first in `showChangesCommand`, whatever the marks say): the left side is the
commit of `record.items` for this clone and path, else that of another clone, when `git cat-file -e` finds it; else
empty. The right side is the commit of `s.code`. The pairs: a skill, its changed files (as `openItemDiff`); an MCP server, its
entry (`gitUri` with `server`); the hook group, its hook file; a whole plugin, its manifest and the files that names; then each
unaccepted shared script. One pair opens as a diff, several as a multi-file diff, titled `<name>: since the version you
accepted` (`<name>: added by update` without a left side). Nothing is accepted. An item with an update mark then counts as
seen, like today.

## Impact

- `lib/copyState.js`, `selectionKey`: no change. The revision check of section 5 covers two windows that read different
  records; `keepsCopy` compares `ids` and `hooksDisabled`, which a pause changes.
- `warnDroppedCopies`, `gcFiltered`: a frozen copy keeps its holder name, so it isn't "dropped". No change.
- `lib/context.js`, `lib/outside.js`: get the paused selection, no change.
- `lib/contribute.js`: no change. A push takes the clone, and a held file is never an edit of the copy.
- `resetPartialCopies` (`markCopySynced`): a held file is recorded with the hash it has in the copy, so it is still an
  ordinary repository change later. Check it with the test below.
- Every reader of `lastResult.kind` or of a state file: check each one for `waiting` (`grep -n "\.kind ==="`).
- Local repositories and drafts: never paused, never in `accepted/`.

## Not handled

The request's **Limits**, plus, each stated in `docs/development.md` (Known limits):

- Cursor loads a `SKILL.md` at the plugin's root that `plugin.json` doesn't declare. The view doesn't list it, so it can't
  be paused.
- Without an author email in git, the user's own commits pause.
- An item turned on by editing `settings.json` by hand, or by a synchronised settings file, is paused when its current
  code isn't accepted.
- A hand-made, uncommitted rename of a paused item's folder in the clone is the user's own work: not paused.
- An edit of a held script in the copy is a conflict, like any file changed on both sides.

## Tests

Unit tests, real scratch repositories through `test/helpers.js` (`copyFixture` for the base). Authors `Alice` and the user.

`test/codeVersions.test.js`
1. `isScript`: `a.sh`, `A.PS1`, `x.py` -> true; `run` with `100755` -> true; `run` with `100644`, `notes.md`, `data.json` ->
   false; any name with `160000` -> false.
2. A plugin with a script in a skill, one in a nested skill, one in `scripts/`, hooks and two servers -> each script in its
   innermost skill, the last one shared; servers and hooks `usesShared`.
3. A declared root skill: `usesShared`, no `own`. Undeclared root `SKILL.md`: no item.
4. `mcpServers` in `plugin.json` inline, and as a file name -> `whole`; `{}` -> no `whole`. The named file changes -> another key.
5. The key doesn't change: key order or spacing of `mcp.json`, server renamed, description or version of a manifest with
   inline hooks, script moved, mode of a `.sh`. It changes: an argument, a hook command, a script byte.
6. `codeOf` of an incoming commit leaves the clone's index, files and status alone, and removes its folder, also when
   `checkout-index` fails (a `run` that fails it) -> throws.
7. `codeOf` of a tree id equals `codeOf` of its commit.
8. `readCode`: second call doesn't compute; damaged file and another `version` compute again; the ninth commit drops the first.

`test/pausing.test.js`
9. Record: missing -> null, damaged -> nothing accepted, EISDIR-like read error -> throws; `revision` changes only with `accepted`.
10. Baseline with two clones on different branches accepts both; a record created meanwhile is kept.
11. One test per row of the request's table, plus: added server in a fully ticked plugin -> `added`; first hook of a text-only
    plugin -> `added`; first script of a skill that had none -> `changed`; removed server, text-only edit and renamed
    item with the same content -> nothing; off item -> nothing.
12. Shared script changed: hooks and both servers paused, `held` has it; accepting one server's components frees all; when
    a server's entry changed too, that one stays paused. Hooks and servers off: nothing paused, nothing held.
13. Back to an accepted version -> not paused. Two accepted branches, back and forth -> not paused.
14. `applyPauses`: one of three items; the last included item (inactive); hook group; whole plugin; `raw` intact.
15. `trustOwn`: own commit -> trusted; own commit on top of Alice's -> not; Alice's change of another server in the same file ->
    trusted; Alice's commit on a merged side branch with an accepted commit on the other -> not; own `git mv` of Alice's
    unaccepted script -> not; `self` empty -> not; a squash of own work by a merge commit -> trusted; 500 commits -> not.
16. Message texts: 1 item, 2 items, 7 items; each kind of name.

`test/materialize.test.js`
17. A held script: changed in the repository -> the copy and the record keep the old one; released -> `toCopy`, no conflict.
18. Held and missing in the copy -> not created; held and deleted in the repository -> deleted; first build without it.
19. Held, then edited in the copy -> conflict, neither side written. Held with an unchanged copy, `markCopySynced`, released -> `toCopy`.
20. Not on Windows: the executable bit alone isn't carried for a held file.

`test/sync.test.js`: `prepare` is called with the fetched tip and returns items -> `waiting`, `HEAD`, files and stash unchanged,
state file written; `[]` -> `updated`; throws -> `error`, nothing changed; not called when up to date, on a first clone or on
a conflict; called and its list ignored on a branch switch. `recentlySynced` accepts `waiting`.

`test/treeModel.test.js`, `test/updates.test.js`: sections 7 to 9, each row and text. `test/package.test.js` (or where menus are
tested today): each `when` regex against `child.paused`, `hooks.projectEnabled.paused`, `plugin.paused` and the old values.

Live scenarios (`test/live/`), using `t.git` pushes as `updates.live.js` does. `testHook` gets `timedSync()`
(`refresh({ sync: true, ask: true })`), `paused(key)`, `recordFile(key)`. MCP servers and hooks of the fixtures write a marker file
when they run, under the scenario's storage.

- `pausing.live.js`: plugin `full` ticked whole, `part` with only some items ticked, `text` without code. **Sync now** with a
  changed server, hook, skill script, shared script and declared server, an added server, the first hook of `text`, a removed server and a
  text edit. Check the rows, the registered copy (no changed code in it, the held script is the old one), the notification and its `Show`,
  no marker of the new versions; then Show changes; tick the plugin (still paused); tick the server (runs, the others
  freed by the shared script); a preset; a project-enabled item (the user's settings don't change).
- `pausing-ask.live.js`: `timedSync` -> message, `Later` -> nothing changed, row `Update available`; again -> no message;
  `asked` set back 25 hours -> message; `Update now` -> installed and paused; text-only update -> silent; a second repository
  updates meanwhile; **Sync now** after `Later`; Commit and push, Merge default, branch switch and Discard don't ask and
  pause; own commit doesn't pause.
- In one of them, "another window moved the clone": move the clone's `HEAD` with `t.git`, at once edit a file of the copy,
  and check that the copy never holds the changed code (stretch `debounce`, as `copy-edits.live.js`).

Existing scenarios push as another author with servers, hooks or scripts (`updates`, `hooks-and-scripts`, `copy-edits`,
`declared-paths`, `rename`...): the items they change now pause on **Sync now**. Change such a scenario only by ticking
the paused item (or by making the commit the user's own when the author isn't the point), and list each in the report.

## Keep in step

- `README.md`: a bullet in the feature list; a subsection **Reviewing code before it runs** in **Staying up to date** (what
  pauses, how to review and accept, Update now / Later, what never pauses); a **Known limitations** bullet from the request's
  Limits. Simple words, short sentences, only the current behaviour.
- `docs/development.md`: a section **Pausing** after **Update summary** (record, keys, baseline, own commits, the `waiting`
  result), the limits above, the two scenarios, the storage folders `accepted/`, `code/`, `incoming/`.
- `docs/code-shape.md`: why keys are content only; why `items` is per clone; why accepting comes before the settings write; why
  shared scripts are held and a whole plugin frozen (the 1 to 1.4 s, other windows); why `trustOwn` goes past an accepted commit.
- `AGENTS.md`: the two modules, the two scenarios, `held`; under 24,000 bytes.
- `.requests/ideas.md` line 34: the "after 60" note of **Pin and roll back updates** says it can be picked now.

## Commands

```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js pausing pausing-ask
node scripts/live-test.js --jobs 3
```

## Hand checks

Setup: the build installed (`live_check.py install`), `settings backup`, one fixture repository `pause-team` (plugin `tools`: an MCP
server, a hook group with a shared script, a skill with a script), ticked whole; a clone of it for the pushes;
`teamPlugins.updateIntervalMinutes` at 0, so that only **Sync now** fetches the push.

Before test 1: open Cursor, open a second window with `Ctrl+Shift+N`, and the **Team Plugins** view in both.

**Ping me: send `ready for test 1`** (a teammate's push that changes the server, the hook's script and the skill's script: it
must arrive while both windows are open, because a window that opens checks for updates and asks first).

Test 1: two windows, one update.
1. In the first window press `Ctrl+Shift+P` and run `Team Plugins: Sync now`.

Expected:
- 👁 In both windows `tools` opens by itself, and three rows in it are blue with a pause icon and say `Paused: changed by
  update`: the server `tickets` and the scripts `notify.js` and `report.js`, each on its file's row.
- 👁 In both windows the hooks and the skill `report` stay ticked, without a pause icon.
- 👁 The first window shows one message that names the three, with `Show`.
- 📋 The registered copy holds both old scripts, the hooks and no server (the files, `live_check.py status`).

Test 2: review and accept, one row at a time.
1. In the first window right-click the row `notify.js` and pick `Show changes`.
2. Tick the box of `notify.js`.
3. Right-click the row `tickets` and pick `Show changes`.
4. Tick the box of `tickets`.

Expected:
- 👁 Each diff shows the change of its own row and nothing else.
- 👁 After step 2 the row `notify.js` has no box, pause icon or colour in both windows; `tickets` and `report.js` are still paused.
- 👁 After step 4 `tickets` is ticked without a pause icon in both windows, and `report.js` is still paused.
- 📋 After step 2 the copy holds the new `notify.js` only; after step 4 the new server too; `report.js` is still the old one.

Cleanup: `settings diff`, `settings restore`, `settings diff`; the fixture and its clone removed.

## Changes after review

- Section 7: the callback doesn't use `descs`, `catalogs` and `s.paused`, which are empty at the first sync of a session
  (a start never asked). `reposAndCatalogs` reads them, and what is paused already is computed from the commit the clone
  is on. It also sets `s.knownPaused`, so a start's notice doesn't name items paused before. `testHook` gets `startupSync()`.
- Section 1: an unparsable hook file is hashed with LF line endings (a checkout has CRLF on Windows, the git object LF).
- Section 5, step 4: `items` isn't written to a damaged record; the next tick writes a good one.
- Sections 1 and 3 (agy review): a `declared` component also covers the plugin's own `.mcp.json` and `mcp.json`, exists for an
  empty declaration when one of them does, finds a named file whatever its case, and lists its `files`. `keyAt` gives null
  for a script that isn't one at that revision (the executable bit).
- Section 3, own commits (agy review): `git log` and `git rev-list` get every file of the component, and nothing is trusted
  unless one of the commits read gave that key.
- Section 4 (agy review): a held file that was left out or generated until now keeps its `projected` entry.
- Sections 5 and 7 (agy review): own commits count for what is paused already too (`pausedBeyondOwn`); the settings the
  plans are for are read with the selection, before the awaits.
- A third scenario, `pausing-commands.live.js`, checks Commit and push, Merge default, Discard and a branch switch. The
  marker file is written by one real server of `pausing.live.js`; hooks don't fire without an agent.
- Hand checks: both windows open before the push, and no timer. A window opened after it would show the question of section 7.
- **Scripts are paused by themselves** (the user's decision at the hand checks, 2026-12-14). This replaces what sections 1, 3,
  4, 6, 8 and 9 and the tests say about shared scripts, owners and `usesShared`:
  - Section 1: a plugin's code is `{ id, path, whole, scripts, items }`; `scripts` lists every script below its folder, with
    `skill`, the innermost skill that holds it. A skill has no component. `CODE_VERSION` is 2.
  - Section 3: an unaccepted script of an active plugin is an entry of its own: kind `script`, id `<plugin id>/script/<rel>`,
    with `rel` and `skill`. Not when its skill is off. `held` is every unaccepted script of an active plugin. `applyPauses`
    skips scripts: the hooks, servers and skills stay on. A plugin paused as a whole pauses for its declared servers only.
  - Section 6: a tick accepts its own row only. `componentsToAccept`: a skill turned on brings the scripts of its folder; a
    plugin that was off brings its scripts outside skills and its declared servers, whichever of its rows is ticked (before,
    ticking one item of such a plugin paused the plugin at once). Renaming is refused for a skill or a plugin with a paused
    script too.
  - Sections 7 and 8: a script is named `script <file name>`.
  - Section 9: a paused script is paused on its file row (context value `script.paused`), which is there before and after. The
    first version had a row only for the pause, which went away with the tick: "makes no sense for a user" (second hand
    run). Scripts outside `scripts/` and the skills get a permanent row too. **Show changes** opens that row's change alone.
  - Colour `teamPlugins.pausedItemForeground` (blue) for paused rows and what holds a paused script, over the marks' colours.
  - The view opens itself at the rows that became paused, new or updated (`rowsToShow`, `rowsNotShown`), and not again at the
    ones the user closed.
  - Own commits (agy review, round 3): `pausedBeyondOwn` is in `lib/pausing.js` and repeats until it finds no own commit:
    the user's commit of declared servers and a script had paused the script. The limit on an undeclared root `SKILL.md` is
    gone: its text never pauses, and its scripts pause like any other.

## Results (2026-12-14)

- Suite: Windows 1076 tests, 1069 passed, 0 failed, 7 skipped; Linux 1076 tests, 1056 passed, 0 failed, 20 skipped. Live
  scenarios 27/27 in 118.8 s with --jobs 3. Biome and `check_vsix.py` clean.
- agy review: six rounds over the first version, the script rule and the view; the last verdict is ready, with no finding left.
- Hand checks: three runs. The first led to the script rule, the second to the pause on the script's own row, the third passed in
  one window. Tests 1 and 2 ran in two windows in the second run, before the view change.
- Seen and not part of this request: the view sometimes opens empty from the status bar, until another view is shown and left.
  The user had seen it in earlier versions.

## Don't

- No commit, no change of the request or this plan, no new dependency, no `require('vscode')` outside `extension.js`.
- Don't install the extension or touch the user's Cursor settings. `scripts/live-test.js` may run freely.
- Don't weaken an existing test to make it pass: report it.
- Don't add a setting to switch pausing off: the request has none.
- Generic names in fixtures (`Alice`, `acme`): no company or team names.
- Edit files with the Edit tool, not with rewriting scripts; line endings stay as they are (`git ls-files --eol`).
- A bug found outside this plan is reported, not fixed.
