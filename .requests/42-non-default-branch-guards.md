# 42. Keep non-default branches out of project settings and invite links

Drafted on 2026-12-06. Part 3 of 4 for the personal plugin branches workflow across local and Remote-SSH windows
(follows 40-switch-and-create-branch.md and 41-push-to-new-branch.md; followed by 43-merge-default-into-branch.md).

## Problem

Today, both **Enable in this project** (`lib/repos.js` `projectRepoEntry`) and **Copy invite link** (`lib/invite.js`
`inviteTarget`) copy `desc.branch` verbatim from the user's configured repository. Once users routinely follow a
personal branch across local and Remote-SSH windows, running **Enable in this project** would write that personal
branch into `.vscode/settings.json` (`teamPlugins.projectRepositories`), and **Copy invite link** would send teammates
an invite pointing at the personal branch instead of the team's default branch.

## Desired behaviour

### Enable in this project (`teamPlugins.projectRepositories`)

- When a managed repository is following a non-default branch (`desc.branch` is set and differs from the team's default
  branch), do **not** silently write that branch into `.vscode/settings.json`.
- Write the `projectRepositories` entry **without `branch`** by default (so teammates follow the team's default
  branch). Only when the followed branch is non-default, offer a quick choice between the team's default branch
  (first, no `branch`) and the followed branch (`branch: <current>`, for intentionally pinning a shared branch such as
  `stable` or `beta`).
- A `branch` that names the team's default branch (`branch: main` when `main` is the default) counts as the default:
  no question, and no `branch` written.
- The team's default branch comes from the state file recorded by 40-switch-and-create-branch.md. When it was never
  recorded, treat any set branch as non-default and ask. The same holds for **Copy invite link** below.
- Keep existing behaviour unchanged when `desc.branch` is empty (default branch) or when the repository is already
  listed in `teamPlugins.projectRepositories`.

### Copy invite link

- When copying an invite link for a managed repository that is following a non-default branch, do not silently include
  the personal branch in the `cursor://` URL.
- Offer a quick choice between the **team's default branch** (recommended/first, omitting `branch=` from the link) and
  the **current branch** (`branch=<current>`, for intentionally sharing a branch such as `beta` or `stable`).

## Design decisions

- **Treat all non-default branches uniformly (Option A):** Rather than trying to guess whether a branch name is a
  "personal" branch (`wip/...`, `team-plugins/...`) vs a shared release branch (`stable`, `beta`), guard *any*
  non-default branch with the safe default (team's default branch) while still allowing explicit pinning when desired.

## Out of scope

- Changing how `parseInviteUri` or `missingRepos` handle an explicit `branch` that *was* intentionally written in an
  invite link or `.vscode/settings.json`.
- Adding a separate "personal branch" metadata flag in `teamPlugins.repositories`.
