# 78. OpenCode: local clones and the update interval

Comes after 72-opencode-tree-view.md, 77-show-during-refresh.md (Cursor's live scenarios must pass here) and
79-refuse-team-symlinks.md (the shared check for team repositories), and
**before** 73-convert-to-opencode.md, whatever its number: the others kept theirs. Split from 75-opencode-mcp-and-desktop.md on 2026-12-23, after a review of the requests; MCP servers stay there.

## Why before 73

Request 73 writes OpenCode files from Cursor. With a local clone, the person who converts can try the result in OpenCode before
pushing it to the team. The other way is to push first, or to edit the clone that OpenCode manages.

## Local clones

- `localRepositories` in `team-plugins.json`: absolute paths. A local clone replaces a managed repository of the same name
  (`lib/repos.js`, as in Cursor). It is never changed by Git and never paused.
- Its files are read where they are, never copied into a snapshot. The managed repositories still come from `resolved.json`.
- Apply 03-team-repository-symlinks.md on every local load, including the CLI and Desktop refreshes. An internal
  symlink fails the clone just like an external one. Name the path and load the other repositories.
- **Add local clone** (`addLocalRepository`), next to **Add repository**, asks for the folder with `Workspace.PickDirectoryAsync`.
  **Remove** only forgets the path, and says so: the folder stays.
- In the tree, the repository's detail says "local clone", as in Cursor.
- The path is the user's own: it is kept in their configuration file and in `resolved.json`, both on their machine, and never sent
  anywhere.

**The user's folder is never at risk.** `opencode/manager.js` was written for managed repositories only: `removeRepository` deletes the
folder of the repository it finds, and `syncNow` runs Git in every one. Once local clones are in the same list, syncing, deleting a
folder and pausing must each accept managed repositories only, as `isManaged` does in `extension.js`. The check is next to the
deletion itself, not only in the window.

## Update interval and repository details

- The update interval can be chosen in the settings page (`setUpdateInterval`, bounded by `lib/polling.js`), above the tree.
- **A new interval takes effect without waiting for the old one**, which can be a week, and 0 stops the timed syncs. `opencode/gui/app.js`
  has the timer and receives no server event (`docs/code-shape.md`). The simplest way is probably to ask for the state every 5
  minutes in every case, as it already does while it has no timer. The plan decides, and says how long a change may take.
- A managed repository's row also shows when it was last synced, and that it is offline.

## Shared code to move first

From 02-shared-code.md. Before the new behaviour, these move to `lib/`, used by both extensions, with Cursor's behaviour unchanged:

- listing the clones on disk (`readExistingClones` in `extension.js`, `listExistingClones` in `opencode/manager.js`);
- remembering repository names (`rememberRepoNames`, and `updateRepoNames` in `opencode/config.js`);
- the steps from the settings to the merged catalog and the selection (`doApply` and `reposAndCatalogs`, `loadCatalogsAndSelection`).
  OpenCode's strict reading and Cursor's skipping of a repository that is syncing both stay. `opencode/manager.js` then builds its
  list of repositories in one place instead of four;
- the state of a repository: OpenCode uses `repoStatus` (`lib/treeModel.js`), which already has "local clone" and "offline".

The server part sends the window the delay between syncs, so `opencode/gui/app.js` loses its copy of the limits of `lib/polling.js`.

## To settle in the plan

- **Three differences between the extensions** that look accidental. Keep one behaviour, or explain the difference in
  `docs/code-shape.md`:
  - a clone folder whose origin can't be read: Cursor leaves it out, so another clone of the same repository is used; OpenCode keeps it
    and uses it. Cursor's behaviour looks right;
  - a sync held by another process is normal in Cursor and an error in OpenCode;
  - with the names file locked, Cursor still follows a rename for that refresh and OpenCode doesn't.

- **How an edit reaches the open sessions**: the files change with no publication, so nothing tells OpenCode to reload. Watch the
  folder, or reload on **Sync now**; and what a command-line session does.
- **A file read while it is being written**, or a folder that is gone: the error must name the clone, and the other repositories
  must load.
- **What each project may read**: OpenCode asks before reading outside the project, and `opencode/README.md` gives a rule for the
  snapshots folder. A clone is elsewhere.
- **Storage safety**. A checkout can overlap the plugin's storage even with no links in its Git tree. Protect the
  user's folder against Git operations and cleanup. The storage folder itself may be a link (`~/.local/share/opencode` on another
  disk): compare real paths. Links that someone makes inside the storage aren't handled.

## Done when

- The code listed in "Shared code to move first" exists once, in `lib/`, with tests, and Cursor's tests and live scenarios still pass.
- Tests cover: a local clone alone, one that replaces a managed repository of the same name, one removed, a missing folder, a path
  that isn't absolute, and a script changed in a clone that isn't paused.
- Tests prove that the user's folder is safe: with uncommitted, untracked and unpushed work in a local clone, **Remove** leaves every file
  and the Git state as they were, and so does a sync, at startup, timed or asked for.
- A test covers a clone folder without a readable origin next to another clone of the same repository.
- Tests cover a link added after publication, failure in Desktop and the CLI, and recovery after replacing it with a
  regular file. Personal and project plugins keep their existing behaviour.
- In the real app, a change of an active interval takes effect within the time that the plan gives, and so does turning it off.
- In the real app (`scripts/opencode-live-test.js`): add a clone, tick a skill, edit it, and OpenCode has the new text; a
  command-line session loads it too.
- `opencode/README.md`, `docs/development.md`, `docs/code-shape.md` and `AGENTS.md` (under 24,000 bytes) are updated.
