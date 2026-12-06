# 40. Branch visibility, switch branch, and create branch

Drafted on 2026-12-06. Part 1 of 4 for the personal plugin branches workflow across local and Remote-SSH windows
(followed by 41-push-to-new-branch.md, 42-non-default-branch-guards.md and 43-merge-default-into-branch.md).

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
- Record the remote's default branch in the repository's state file, so the view and commands know what the team's
  default branch is even when `teamPlugins.repositories` sets a branch. Today `lib/sync.js` `syncLocked` asks the
  server (`checkRemote`, `ls-remote --symref`) only when `branch` is empty: with a branch set it only fetches. Make
  every sync call `checkRemote` with the branch: it stays one `ls-remote` call, returns the default branch and checks
  that the followed branch still exists.
- When the default branch was never recorded (for example offline since install), treat any set branch as
  non-default (42-non-default-branch-guards.md relies on this) and leave the default branch out of the tooltip.

### Switch branch and Create new branch

- Add **Switch branch** on managed repositories (`repo.managed` context menu).
- Opening **Switch branch** queries the remote (`ls-remote --symref --heads`) and presents a quick pick containing:
  - The team's default branch (explicitly marked as default; selecting it clears `branch` in `teamPlugins.repositories`
    so the repository tracks the server's default branch again).
  - Existing remote branches (such as `stable`, `beta`, or an existing personal branch), marking the currently followed
    branch.
  - **Create new branch…**: prompts for a branch name (validated with `git check-ref-format --branch`, rejected if it
    already exists on the remote), creates the new branch on `origin` from the remote tip of the branch the clone
    follows (`git push origin origin/<current>:refs/heads/<new>`, never local `HEAD`, which could publish unpushed
    commits), and **only after the push succeeds** updates `teamPlugins.repositories` so the other machine never tries
    to switch to a branch that does not exist yet.
  - **Create new branch…** and **Push to a new branch…** (41-push-to-new-branch.md) are one flow with one name
    prompt and one lib function: when the clone has local changes it commits and pushes them as 41 describes,
    otherwise it pushes the followed branch's remote tip as above. Both then follow the new branch the same way.
- When this machine's clone has uncommitted changes or unpushed commits, **Switch branch** refuses to switch to an
  existing branch *before* writing the shared setting (which would leave this clone blocked), and offers **Push to a
  new branch…** instead. **Create new branch…** is not refused: it carries the changes.
- Make it clear in the picker/prompt that switching or creating a branch updates the shared user setting and affects
  both local and Remote-SSH windows.
- After updating `teamPlugins.repositories`, trigger a sync in the current window so the switch happens right away;
  other windows (local or Remote-SSH) pick up the setting change and switch their own clones in place.

### Dirty-clone reporting and deleted-branch recovery

- When `syncLocked` (`lib/sync.js`) refuses to switch a managed clone because it has uncommitted edits or unpushed
  commits, keep those edits untouched and include the machine identity in the error message (`lib/sync.js` around
  line 754, "has local changes") so the user knows which machine's clone could not switch: this machine in a local
  window, the host name from `remoteMachine()` (`extension.js`) in a remote one. Once the user pushes or discards those
  changes, the next sync completes the switch.
- Commits that were pushed must never block a switch. Today the check (`--branches --not --remotes
  --glob=refs/team-plugins/*`) counts them as unpushed once their remote branch is gone: after a squash merge or a
  rebase merge, the server deletes the personal branch, `fetch --prune` removes `origin/<branch>`, and the branch's
  commits are in no remote branch (the merge rewrote them). **Switch to default branch** would then be refused with
  "has local changes" although everything was pushed. Keep the last fetched upstream tip of the followed branch under
  `refs/team-plugins/` (already excluded by the check), so only commits made after it count; local commits on top of it
  still block the switch.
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

## Decisions at design (2026-12-06)

- Until 41-push-to-new-branch.md lands, **Create new branch…** on a clone with uncommitted or unpushed changes is
  refused with the same warning as a switch to an existing branch (offering **Push to a branch** and **Show changes**);
  41 lifts the refusal.
- A switch deletes the local branch it leaves. Since pushed commits no longer block a switch, the tip of each deleted
  local branch is first kept as `refs/team-plugins/old/<branch>` (slashes written `%2F`, found at review) and its
  hash logged, so a branch deleted on the
  server without a merge can still be recovered.

## Out of scope

- Committing and pushing local changes in the shared new-branch flow, and its entry points
  (41-push-to-new-branch.md).
- Keeping non-default branches out of `.vscode/settings.json` and invite links (42-non-default-branch-guards.md).
- Merging team updates into a non-default branch or opening a PR from the repository row
  (43-merge-default-into-branch.md).
- Prompting to switch/create a branch before authoring commands (`New plugin`, `New skill`, `Rename`, etc.): decided
  against as unnecessary friction once 41-push-to-new-branch.md lets users move local edits to a branch in one step.
