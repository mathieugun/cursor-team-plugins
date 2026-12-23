# 78. OpenCode: local clones and the update interval

Comes after 72-opencode-tree-view.md and **before** 73-convert-to-opencode.md, whatever its number: the others kept theirs. Split
from 75-opencode-mcp-and-desktop.md on 2026-12-23, after a review of the requests; MCP servers stay there.

## Why before 73

Request 73 writes OpenCode files from Cursor. With a local clone, the person who converts can try the result in OpenCode before
pushing it to the team. The other way is to push first, or to edit the clone that OpenCode manages.

## Local clones

- `localRepositories` in `team-plugins.json`: absolute paths. A local clone replaces a managed repository of the same name
  (`lib/repos.js`, as in Cursor). It is never changed by Git and never paused.
- Its files are read where they are, never copied into a snapshot. The managed repositories still come from `resolved.json`.
- **Add local clone** (`addLocalRepository`), next to **Add repository**, asks for the folder with `Workspace.PickDirectoryAsync`.
  **Remove** only forgets the path, and says so: the folder stays.
- In the tree, the repository's detail says "local clone", as in Cursor.
- The path is the user's own: it stays in their configuration file and is never sent anywhere.

## Update interval and repository details

- The update interval can be chosen in the settings page (`setUpdateInterval`, bounded by `lib/polling.js`), above the tree.
- A managed repository's row also shows when it was last synced, and that it is offline.

## To settle in the plan

- **How an edit reaches the open sessions**: the files change with no publication, so nothing tells OpenCode to reload. Watch the
  folder, or reload on **Sync now**; and what a command-line session does.
- **A file read while it is being written**, or a folder that is gone: the error must name the clone, and the other repositories
  must load.
- **What each project may read**: OpenCode asks before reading outside the project, and `opencode/README.md` gives a rule for the
  snapshots folder. A clone is elsewhere.
- **Links that leave the folder**: a snapshot leaves them out, a folder read in place does not.

## Done when

- Tests cover: a local clone alone, one that replaces a managed repository of the same name, one removed, a missing folder, a path
  that isn't absolute, and a script changed in a clone that isn't paused.
- In the real app (`scripts/opencode-live-test.js`): add a clone, tick a skill, edit it, and OpenCode has the new text; a
  command-line session loads it too.
- `opencode/README.md`, `docs/development.md`, `docs/code-shape.md` and `AGENTS.md` (under 24,000 bytes) are updated.
