# 39. Branch visibility, switch branch, and create branch

Drafted on 2026-12-06. Part 1 of 4 for the personal plugin branches workflow across local and Remote-SSH windows
(followed by 40-push-to-new-branch.md, 41-non-default-branch-guards.md and 42-merge-default-into-branch.md).

## Problem

Both local and Remote-SSH Cursor windows read the same `application`-scoped `teamPlugins.repositories` setting, while
each machine keeps its own managed clone. Today, switching a managed repository to another branch (a personal WIP
branch, or a shared branch such as `stable` or `beta`) requires editing `settings.json` by hand, and the repository
row in the Team Plugins view does not show which branch the clone is on. When a clone cannot switch because of local
changes, the error does not identify which machine's clone is blocked, and when a followed branch is deleted on the
remote (for example after a PR is merged), recovery also requires editing `settings.json`.

## Desired behaviour

### Branch visibility on managed repositories

- Show the followed branch on the managed repository row (`lib/treeModel.js` `buildRepoNode`) when it is not the
  team's default branch (for example `branch · up to date`), so it is immediately obvious when a repository is off the
  default branch.
- Show both the current branch and the team's default branch in the repository row's tooltip (working offline from
  local git / cached state without requiring a network call on every tree render).
- Cache/record the remote's default branch (already discovered by `lib/sync.js` `checkRemote` via `ls-remote --symref`)
  so the view and commands know what the team's default branch is even when `teamPlugins.repositories` pins a branch.

### Switch branch and Create new branch

- Add **Switch branch** on managed repositories (`repo.managed` context menu).
- Opening **Switch branch** queries the remote (`ls-remote --symref --heads`) and presents a quick pick containing:
  - The team's default branch (explicitly marked as default; selecting it clears `branch` in `teamPlugins.repositories`
    so the repository tracks the server's default branch again).
  - Existing remote branches (such as `stable`, `beta`, or an existing personal branch), marking the currently followed
    branch.
  - **Create new branch…**: prompts for a branch name (validated with `git check-ref-format --branch`, rejected if it
    already exists on the remote), creates and pushes the new branch on `origin` from the base branch (the team's
    default branch, or current `HEAD` when starting from a branch — confirm during design), and **only after the push
    succeeds** updates `teamPlugins.repositories` so the other machine never tries to switch to a branch that does not
    exist yet.
- Make it clear in the picker/prompt that switching or creating a branch updates the shared user setting and affects
  both local and Remote-SSH windows.
- After updating `teamPlugins.repositories`, trigger a sync in the current window so the switch happens right away;
  other windows (local or Remote-SSH) pick up the setting change and switch their own clones in place.

### Dirty-clone reporting and deleted-branch recovery

- When `syncLocked` (`lib/sync.js`) refuses to switch a managed clone because it has uncommitted edits or unpushed
  commits, keep those edits untouched and include the machine identity (local vs remote host name) in the error
  message so the user knows which machine's clone could not switch. Once the user pushes or discards those changes,
  the next sync completes the switch.
- When `syncLocked` reports `branchNotFound` (e.g. a personal branch was merged and deleted on the remote), offer a
  one-click **Switch to default branch** action that clears `branch` in `teamPlugins.repositories` and syncs.

## Design decisions

- **Push immediately on Create branch:** Local and Remote-SSH windows have separate clones and share only user settings
  and the Git remote. Pushing the new branch to `origin` before writing `teamPlugins.repositories` is the only way for
  the remote machine to fetch it reliably without racing or failing on a missing ref.
- **No heuristic distinguishing personal vs shared branches:** Treat any non-default branch uniformly (no prefix-based
  guessing). The picker works the same for personal WIP branches and shared branches like `stable` or `beta`.
- **Per-machine dirty-clone reporting only:** Because `extensionKind: ["workspace"]` runs separately on each host with
  no cross-host filesystem access, each window reports its own clone's blocked switch cleanly rather than writing
  transient clone state into `settings.json`.

## Out of scope

- Pushing uncommitted local changes to a new branch (40-push-to-new-branch.md).
- Keeping non-default branches out of `.vscode/settings.json` and invite links (41-non-default-branch-guards.md).
- Merging team updates into a non-default branch or opening a PR from the repository row
  (42-merge-default-into-branch.md).
- Prompting to switch/create a branch before authoring commands (`New plugin`, `New skill`, `Rename`, etc.): decided
  against as unnecessary friction once 40-push-to-new-branch.md lets users move local edits to a branch in one step.
