# 41. Push to a new branch and follow it

Drafted on 2026-12-06. Part 2 of 4 for the personal plugin branches workflow across local and Remote-SSH windows
(builds on 40-switch-and-create-branch.md; followed by 42-non-default-branch-guards.md and
43-merge-default-into-branch.md).

## Problem

Today, **Push local changes to a branch** (`lib/contribute.js` `pushToBranch`) commits and pushes local edits to a new
branch for review, then resets the managed clone back to `@{u}` (`git reset --keep @{u}`). That works for one-off PR
submissions, but it does not support continuing work on that branch or picking up work in progress (including edits
made directly by an agent or new untracked plugins) in a Remote-SSH window. Having a second separate "Publish work in
progress" command alongside the existing "Push local changes to a branch" would also make the UI cumbersome and
confusing.

## Desired behaviour

### Unified "Push to a new branch…" flow

Replace the reset-back `pushToBranch` flow with a single flow (**Push to a new branch…**) that commits, pushes a new
branch, and **stays on it**:

1. Runs the same pre-push checks (`lib/checks.js` `pushProblems`) as today.
2. Prompts for the new branch name (pre-filled with `defaultBranchName`, validated with `git check-ref-format --branch`
   and checked against `origin` so an existing remote branch is not overwritten) and commit message (when there are
   uncommitted files), making it clear that this repository will switch to the new branch in both local and Remote-SSH
   windows.
3. Commits all local changes (including edits made directly by an agent and new untracked files/plugins) and pushes
   `HEAD:refs/heads/<branch>` to `origin`.
4. **Only after the push succeeds:**
   - Switches the authoring managed clone onto `<branch>` in place, tracking `origin/<branch>` (without resetting back
     to the team branch, and without losing any edits made while the push was running).
   - Updates the repository's entry in `teamPlugins.repositories` to `{ url, branch }` so other windows (including
     Remote-SSH) switch to `<branch>` on their next sync.
5. Keeps the **Open pull request** action in the success notification (when `lib/pullRequest.js` can build the PR URL).
6. Subsequent edits on either machine use the existing **Commit and push** and sync flows.

This is the same flow as **Create new branch…** in **Switch branch** (40-switch-and-create-branch.md): one name prompt
and one lib function, which commits and pushes local changes when there are any and otherwise pushes the followed
branch's remote tip.

### Entry points

Use this unified flow everywhere `pushToBranch` is offered today:
- **Local changes** context menu (replacing **Push local changes to a branch** with **Push to a new branch…**).
- Protected-branch fallback when **Commit and push** is rejected by the server.
- Conflict recovery when a sync on the team branch hits a conflict: pushing `HEAD` (with the local edits) to a new
  branch and staying on it resolves the blocked clone immediately; the user can switch back to the default branch via
  **Switch branch** whenever they want.

These change meaning in `extension.js` and must all move to the new flow: the `pushToBranch` and `pullRequest`
entries of `ACTIONS` (labels **Push to a branch** and **Open a pull request**, around line 536), and the conflict
recovery that runs `teamPlugins.pushToBranch` (around lines 661 and 4954).

### Code and docs that go away

The new flow never resets the clone back, so all of the `resetSkipped` handling in `lib/contribute.js` `pushToBranch`
(the staged-file, ignored-file and `reset --keep @{u}` checks, around lines 180-231) is removed, with its tests and
the README text about the clone being left as it is.

### Machine-local clarity on Local changes

- Update the **Local changes** node tooltip (`lib/treeModel.js` `buildChangesNode`) to make it clear that uncommitted
  or unpushed changes live **only on this machine** until pushed (using **Commit and push**, or **Push to a new
  branch…** to also pick them up in Remote-SSH).

## Design decisions

- **One push-to-branch flow instead of two:** Keeping both a "push and reset" flow and a "push and stay" flow adds
  menu clutter and forces users to remember the difference. Staying on the new branch is strictly better for WIP,
  Remote-SSH, follow-up PR review commits, and conflict recovery — and removes the fragile `git reset --keep @{u}` /
  `resetSkipped` cleanup path in `lib/contribute.js`. Returning to the default branch is one click via **Switch
  branch** (40-switch-and-create-branch.md).
- **Keep Drafts as-is:** Drafts remain the local-only scratchpad for users without a team repository, with read-only
  repo access, or who want a private space before pushing to a shared Git remote. Moving a draft into a managed
  repository (**Move to a repository**) followed by **Push to a new branch…** bridges drafts to Remote-SSH.
- **No cross-host dirty-clone warning in Remote-SSH:** Because `extensionKind: ["workspace"]` runs on the remote host
  with no access to the local clone's disk, a Remote-SSH window cannot inspect uncommitted edits on the local machine
  without writing transient dirty state into `settings.json`. Making the `Local changes` tooltip explicit on the
  editing machine gives the reminder cleanly with no settings churn.

## Decisions at design (2026-12-06)

- `lib/contribute.js` `createBranch` is the one lib function (`pushToBranch` goes): with local changes (uncommitted
  files or unpushed commits) it commits them when needed and pushes that commit with the same lease as Create; without,
  it pushes the followed branch's remote tip as today. The "clone must be on the followed branch" check applies only
  without local changes, so a clone blocked on another branch can push its work to a new branch and get unblocked.
- After the push, in both cases, the clone follows the new branch by renaming its local branch in place
  (`git branch -M`, then the upstream config): working tree, index and untracked files stay untouched. A local branch
  that already has the new name is kept under `refs/team-plugins/old/` first. A detached `HEAD` is refused.
- The command id stays `teamPlugins.pushToBranch`, titled **Push to a new branch…**; the buttons that ran it get the
  same label. The success message after pushing local changes keeps **Open pull request** and **Copy merge commands**.
- The Local changes tooltip names the machine (the remote host in a Remote-SSH window).
- Not handled: another window of the same machine syncing between the push and the settings write (it may switch the
  clone back once, then forward again); a failed settings write after the push (the next sync puts the clone back on
  the branch the setting names).

## Out of scope

- Authoring branch prompts before `New plugin`, `New skill`, `Rename`, `Share with team`, or `Move to a repository`:
  skipped to avoid friction on quick edits, since **Push to a new branch…** moves existing local changes to a branch in
  one step.
- Guarding project settings and invite links when on a non-default branch (42-non-default-branch-guards.md).
- Merging team updates into a non-default branch (43-merge-default-into-branch.md).
