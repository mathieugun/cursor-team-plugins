# Plan: 79. Refuse symbolic links in team plugins

Request: `79-refuse-team-symlinks.md`. Branch: `request/79-refuse-team-symlinks` from `main`.

## What the checks showed

macOS, 2026-12-23, on throwaway repositories, and by reading the code where marked:

- **Without symlink support, replacing the text by the real file doesn't repair anything.** With `core.symlinks=false`, git writes a link
  as a text file holding its target. Put the script's content in it, `git add -A`, and git still records mode `120000`: the team would get
  a broken link. Deleting the file works, and so does `git rm --cached` before adding it. So the push check is needed, and its message
  must say to delete the file first.
- **Such a text file has the same blob id as the link** in `git ls-tree`. That tells an untouched one from a file being repaired.
- **The catalog alone misses linked plugin folders.** With `alias`, `broken` and `ext` as links in `marketplace.json`, `ext` (to the
  outside) is listed as a plugin, `broken` is only "folder not found", and `alias` is dropped as a duplicate name. When `marketplace.json`
  lists no plugins, a linked folder at the root isn't seen as a plugin at all: nothing to refuse.
- **It costs little**: 2 ms to walk 5,000 files, about 10 ms for `git ls-tree -r` here, once per commit.
- **Two clean branches can make a bad merge**: one has a link in an ordinary folder, the other lists that folder as a plugin.
  `codeVersions.codeOf` on the merged tree gives the right plugins.
- **A destination can be a link too.** `destinationError` accepts one that stays inside the repository: a rule shared into plugin `a`
  landed in plugin `b`, and Move wrote through a linked `metadata.pluginRoot`, then deleted the draft.
- **A plugin folder replaced by a broken link leaves the catalog**, and its running copy would go with it.
- `unsentEdits` misses a `chmod +x` in a copy, which a normal sync sends.
- Read in the code: `share.shareItem` already leaves the links of its source out, and Create team repository uses it. Only `movePlugin`
  copies them. The extension never pushes a local clone.
- Read in the code: a repository whose copies can't be synced refuses commit, discard, branch switch and merge (`ensureFlushed`). Fine for
  a lock held a moment, not for a link that stays for days.

## Design

1. **`lib/teamLinks.js`**, for both hosts:
   - `linkOnDisk(repoDir, folders)`: the first link in the plugin folders, on the way to them, or at `marketplace.json`; else null. By
     `lstat`, never through a link. Skips the folder names of the design, exported as `SKIPPED`. A folder that can't be listed throws.
   - `linkOnPath(repoDir, file)`: the same for one path only.
   - `linksInTree(run, repoDir, treeish)`: every entry with mode `120000`, `[{ path, oid }]`, and `inFolders(links, folders)`: those the
     rule covers.
   - `stillText(repoDir, links)`: those that are on disk as a text file with the same blob id.
   - `linkError(path, how)`: the error, code `ETEAMLINK`. On disk: "review/skills/a/x.sh is a symbolic link. Replace it with an ordinary
     file." Written as text or found in a push: "git records … as a symbolic link. Delete it and commit, then add an ordinary file."
2. **`readCatalog` also returns `folders`**: every folder that `marketplace.json` names inside the repository, also a missing one or a
   duplicate, or the plugins found by the scan. The paths are relative to the repository, as `codeOf` reads a tree in a temporary folder
   that is gone afterwards. Nothing else changes in `lib/catalog.js`.
3. **The state of a repository**: the link on disk, else a link of the current commit that is `stillText`. All the links of a commit are
   kept in memory by commit, and `inFolders` is applied at each refresh: an uncommitted edit of `marketplace.json` changes the folders and
   not the commit. A local clone and the drafts get the disk check only.
4. **A link doesn't block the user.** While a repository has a link, an action is refused only when a copy holds an edit that isn't sent
   yet (`unsentEdits`) or a conflict. Discard goes on with a conflict, as today. Otherwise discard, branch switch and merge stay possible:
   they can be the way out. `unsentEdits` compares the executable bit too, as the sync does. The warning about a plugin that left the
   catalog uses it as well, and so gets better.
5. **In Cursor, a repository with a link keeps the last catalog this window read without one.** So a plugin or an item that the link hides
   stays listed and running, and isn't taken for an unticked one. The user's ticks still apply. The check itself always uses the folders
   of the catalog on disk. Limit: a window opened after a plugin folder became a broken link has no earlier catalog, and that plugin is
   off until the repair. OpenCode doesn't need this: it keeps published items that the catalog no longer lists.

## Steps

Each one ends with the suite passing.

### 1. The module and `folders`

`lib/teamLinks.js`, its tests, and `folders` in `lib/catalog.js`. `gitBlobOid` moves from `opencode/snapshots.js` to it.

### 2. Cursor

- `doApply`: right after a repository's catalog is read, its link is looked for and kept in its state (`link`). With one, decision 5
  chooses the catalog.
  - Managed: the link becomes `plan.problem`, and `prepareManagedCopies` keeps the copies. The code given to `keepsCopy` depends on the
    copy, and `keepsCopy` doesn't change:
    - this window knows what it holds: `ETEAMLINK`. It keeps running, unless one of its items was unticked meanwhile;
    - it doesn't (a new window): null. It keeps running, at each refresh. With `ETEAMLINK`, the second refresh would drop it.
  - Local clones and drafts: a partial copy stays as it is (the error path of `syncCopyLocked`). A plugin that runs from the user's folder
    is taken out of `desired`.
  - No quick retry for `ETEAMLINK`, as for `ECOPYSELECTION`: a file change or the next refresh looks again.
- `reposAndCatalogs` takes the same catalog as `doApply`. `pauseCheck` reads the current one itself, as today.
- `syncCopy` starts with `linkOnDisk` for its plugin, `conflictPaths` with `linkOnPath` for its file. This covers the calls that come
  between two applies, for the three kinds of repository.
- `syncPartials`: decision 4.
- `repoStatus` (`lib/treeModel.js`) shows `state.link` as an error of the repository, before "local clone" and "only on this machine". The
  file also gets a diagnostic.
- `pauseCheck` and `lib/codeVersions.js` don't change.

### 3. What enters a team repository

- `lib/contribute.js`: `linksInTree` on the tree to commit in `commitAndPush`, before the commit, and on the head after its rebase, before
  the push; in `createBranch` when it carries changes; in `mergeDefault` on the merged tree. An error, with no **Push anyway**. A new
  branch without changes isn't checked: it can be where the repair is made.
- The plugin folders come from the tree itself, read by `codeOf`, and only when `linksInTree` finds a link: most pushes cost one
  `git ls-tree`. The caller passes the work folder that `codeOf` needs (`incoming/`).
- **`destinationError` refuses any link between the repository and the target**, with `linkOnPath`. All its callers write into a team
  repository, so this covers Share, Move, new items and servers, renames and `marketplace.json`. The code that works out where a link
  leads goes away. The repository folder itself can still be reached by a link.
- `authoring.movePlugin` refuses a draft with a link before copying anything.

### 4. OpenCode

- `evaluateRepoPauses` (`opencode/manager.js`) throws the link error. `evaluatePauses` turns it into the repository's error, without its
  "Cannot read this repository's clone" in front, and the publication keeps the previous snapshot as it does today.
- `listSourceFiles` (`opencode/snapshots.js`) throws on a link, which covers one created since. It checks the plugin folder and those
  above it first, with `linkOnPath`: listing a folder that became a link would follow it. It skips `teamLinks.SKIPPED`: `.venv` and `venv`
  are no longer copied into a snapshot.

### 5. Removal

- `lib/materialize.js`: the following of links in `listFiles` with its options `root`, `declaredPaths`, `customPaths` and `foldActions`,
  `outsideActions`, `outsideFolders`, the `outsideAction` branch of `syncCopy`, `OUTSIDE_PLUGIN`, the `destinationError` checks of
  `conflictPaths` and then `matchesDeclaredFile`. A link in a skipped folder is left out, as on the copy's side.
- `opencode/snapshots.js`: `realRel`, `ancestors`, `LEADS_NOWHERE`; `linkOnPath` replaces the check of the plugin folder.
  `buildHeldLookup` takes one path. `opencode/manager.js`: `realRel` in `heldOf`.
- Before each removal, search for another use. `plugin.declaredPaths` and `customPaths` stay: `copyState.catalogKey` reads them.

## Tests

- `test/teamLinks.test.js`: a link inside, to the outside, broken, a linked plugin folder and a folder above it, `marketplace.json`,
  `.mcp.json`, `rules/.name.mdc`; nothing for a root `CLAUDE.md`, `node_modules/.bin`, `.venv`, `venv`; a plugin at the root of the
  repository; a junction on Windows; the text form with `core.symlinks=false`, untouched, edited and deleted (runs on every platform); a
  folder listed since, with the same commit.
- `test/catalog.test.js`: `folders` with a missing and a duplicate plugin. The tests of links stay, for plugins from outside the team.
- `test/materialize.test.js`: a link stops `syncCopy` and `resolveConflict` before any write, for a managed plugin, a local clone and a
  draft, and the target is untouched. The tests of followed links go.
- `test/materialize.test.js` also: `unsentEdits` sees a `chmod +x` and a `chmod -x` (not on Windows).
- `test/copyState.test.js`: the choices of step 2 over **several refreshes in a row** with the same link: a new window with the same
  ticks, a known copy with the same ticks, with one more, and with one less.
- `test/contribute*.test.js`: a push refused with nothing committed; a link that comes with the rebase; the repair by deleting, and the
  edited text file refused with its message; a link only in an older commit; a new branch without changes; a merge that makes a link
  forbidden although neither branch breaks the rule.
- `test/sync.test.js`: an update that brings a link is installed, and so is the one that removes it, also when no record of accepted
  versions exists.
- `test/authoring.test.js`, `test/share.test.js`, `test/rename.test.js`: a draft with a link isn't moved and stays whole; a linked
  `rules/`, a linked `metadata.pluginRoot` and a linked file refuse every write, and nothing changes behind them. A repository reached by
  a link still works.
- `test/opencode-snapshots.test.js`, `test/opencode-manager.test.js`: the previous snapshot stays, the second repository is updated, the
  error names the path, and the repair is published. A plugin folder that becomes a link between the check and the snapshot publishes
  nothing from behind it. The commands linked to scripts (around line 1194) become an error.
- `test/treeModel.test.js`: the text of the row for the three kinds.
- `test/live/links.live.js`: a teammate pushes a link: the plugin still runs, the row shows the error, an edit in its copy is kept, the
  other repository is updated. Several refreshes and a new window change nothing. A plugin folder replaced by a broken link keeps its
  plugin running. The switch to a clean branch works once that edit is gone. The repair is pushed: everything runs, and an edit reaches
  the clone again. Then a local clone, ticked in full: off with a link, back after.
- `scripts/opencode-live-test.js`: a pushed link keeps the skill's previous text, and the repair brings the new one.
- A shared `scripts/` helper with either skill ticked, in both hosts: from the existing fixtures if they cover it.

Then the suite on macOS, both hosts' live scenarios, and before the merge the suite on Windows and Linux.

## Docs

- `README.md` and `opencode/README.md`: no links in a team plugin, the shared `scripts/` folder instead, and how to repair one on Windows.
- `docs/development.md`: the lines on links in copies and snapshots (around 401, 420, 461, 464, 1280). `docs/code-shape.md`: the same
  (around 35, 166, 621, 666), and why the catalog is still read, why a text link is compared by blob id, decisions 4 and 5.
- `AGENTS.md`: `teamLinks` in the layout, under 24,000 bytes. 02-shared-code.md: its row done.

## What the build changed

- `repoLink` in `lib/teamLinks.js` holds the whole decision for both hosts.
- `linkOnDisk` can leave out a folder it can't list (`skipUnlistable`), for `syncCopy` only, which reports such a folder itself.
- A repository without the check before a commit is also held to the tree that was checked: an edit made in between asks again.
- `isDefaultActionPath` and two parameters of `matchesDeclaredComponent` had no use left and are gone.
- `test/sync.test.js` got no case, as `lib/sync.js` doesn't change: `links.live.js` covers an update that brings a link and one that removes it.
- Changed ticks on a partial copy of a local clone, during a link: accepted as a limit (`docs/development.md`).
- After two reviews: a copy's record holds what it was built with, and a window compares its ticks with it (`builtWith`,
  `nothingOff`), so `keepCode` is gone. The pauses stay those from before the link. The commit is checked again before a
  push, as a commit hook can add a link. OpenCode records the accepted versions of a repository added with a link. A link
  named like a skipped folder is an error.
- Checked on macOS (the suite, all Cursor scenarios, the OpenCode real-app test) and Linux (the suite). Windows: before the
  merge.
