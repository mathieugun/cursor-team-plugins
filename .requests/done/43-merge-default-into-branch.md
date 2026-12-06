# 43. Merge team updates into a non-default branch and open pull request

Drafted on 2026-12-06. Part 4 of 4 for the personal plugin branches workflow across local and Remote-SSH windows
(builds on 40-switch-and-create-branch.md and 41-push-to-new-branch.md).

## Problem

While working on a personal branch across local and Remote-SSH windows, the team's default branch continues to move
forward. Today there is no way inside the extension to pull those team updates into the personal branch without
opening a terminal in the managed clone, nor is there a direct way to open a pull request for the current non-default
branch once the work is ready (after the initial push notification has been dismissed).

## Desired behaviour

### Merge `<default>` into `<branch>`

- On a managed repository currently following a non-default branch, offer **Merge `<default>` into `<branch>`** (or
  **Update from `<default>`** — confirm final wording during design) in the repository context menu.
- Because every non-default branch is treated the same, this can push straight to a shared branch such as `stable`.
  Ask for confirmation first, naming the branch that will be pushed (for example "Merge main into stable and push
  stable?").
- Under the repository lock (`withLock`):
  1. Fetch `origin` (`git fetch --progress --prune origin`) and confirm both the current branch's upstream and the
     remote default branch exist.
  2. Refuse cleanly unless the clone has a clean working tree **and** is level with its upstream (ahead 0, behind 0):
     run a normal sync first. Behind means the other machine pushed, and the push after the merge would be rejected;
     ahead means unpushed commits the merge push would publish unasked. Never leave half-merged conflict markers in the
     clone.
  3. Check if `origin/<default>` is already an ancestor of `HEAD` (`already up to date` -> report and stop).
  4. Pre-check for conflicts with `git merge-tree --write-tree --name-only HEAD origin/<default>` (reusing the git 2.38
     check from `lib/sync.js` `checkConflicts`) before touching the working tree. If there are conflicts, leave the
     clone untouched and report the conflicting files clearly (with **Open repository folder** for manual resolution).
  5. Run `git merge --no-edit origin/<default>` and push to `origin/<branch>` so the other machine (local or
     Remote-SSH) fast-forwards cleanly on its next sync. The merge commit needs a git identity: without one, report it
     with `IDENTITY_MESSAGE` (`lib/contribute.js`). When the push fails (rejected, protected branch, offline: reuse
     `lib/remoteErrors.js`), undo the merge (`git reset --keep` to the head before it), so no unpushed merge commit is
     left in the clone.
  6. Update the repository state file and refresh the view.

### Open pull request

- On a managed repository currently following a non-default branch, offer **Open pull request** in the repository
  context menu when `lib/pullRequest.js` (`pullRequestPage`) recognizes the hosting service, opening the new PR page
  targeting the team's default branch.

## Design decisions

- **Merge instead of rebase:** Both local and Remote-SSH windows follow the same personal branch. Rebasing rewrites
  history and requires `git push --force-with-lease` (often blocked on shared remotes), and leaves the other machine's
  clone diverged (`ahead > 0` and `behind > 0`), which can trigger false conflicts on its next sync even with no local
  edits. `git merge origin/<default>` only moves history forward: normal `git push` works everywhere and the other
  machine fast-forwards cleanly.
- **Clean landing back into the default branch:** When the personal branch is later merged via PR (**Squash and merge**,
  **Merge commit**, or **Rebase and merge**), the intermediate merges from `<default>` stay clean (collapsing into a
  single commit under squash-merge). Document the recommended habit in `README.md`: delete the personal branch after
  merging and switch back to the default branch (rather than reusing a squash-merged branch). That switch back works
  only because 40-switch-and-create-branch.md stops counting pushed commits as unpushed once their branch is gone.

## Decisions (design review, 2026-12-06)

- Merge, never rebase (confirmed by the user): the branch's pushed commits are never rewritten.
- The clone is not touched until the push has succeeded: the merge commit is built from `git merge-tree --write-tree`
  with `git commit-tree` (`-S` when `commit.gpgSign` is true) and pushed by its hash; only then the clone
  fast-forwards to it (`git merge --ff-only`). Nothing to undo when the push fails (no `git reset --keep`).
- When the branch has nothing of its own (its tip is an ancestor of `origin/<default>`), it is fast-forwarded to
  `origin/<default>`: no merge commit.
- Refused unless the clone is clean (untracked files included), level with its upstream and on the branch it follows.
- Wording: menu **Merge default branch into this branch**, confirmation "Merge main into stable and push stable?" with
  **Merge and push**; menu **Open pull request**, shown only when `pullRequestPage` builds the page from the URL
  (GitHub, GitLab, Azure DevOps). Both are shown only when the clone follows a branch that is not the team's known
  default branch.

## Out of scope

- Resolving merge conflicts interactively inside the extension (report the conflicting files and point to **Open
  repository folder**).
- Deleting remote branches from the extension.
- Automatic background merging of `<default>` into a non-default branch (always explicit user action).
