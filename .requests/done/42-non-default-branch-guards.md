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
  invite link or `.vscode/settings.json` (except as superseded by **Decisions at design** below).
- Adding a separate "personal branch" metadata flag in `teamPlugins.repositories`.

## Decisions at design (2026-12-06)

Replaced the prompt-based guards above with a global-plus-project-override branch model:

- **Global branch overridden per project (`teamPlugins.projectRepositories`):** A managed repository follows its global
  `branch` from `teamPlugins.repositories` unless `teamPlugins.projectRepositories` (workspace settings first, then
  workspace folders in order) has an entry matching `normalizeUrl(url)` with a non-empty `"branch"`, which wins in that
  window (`desc.projectBranch`).
- **Isolated clone and partial copy when overridden:** A project branch override uses clone key
  `<canonical>+<sha8(projectBranch)>` (separate clone, lock, state, and `seen` file; ignored by `existingClones` for
  global clone matching and `otherClones` warnings) and includes `\0branch:${plugin.projectBranch}` in
  `lib/materialize.js` `holderName`, so windows on global vs. project branches never fight over one checkout or leak
  files through shared partial copies.
- **Enable in this project (`projectRepoEntry`), Use default (`withoutProjectRepo`), and Add repository:**
  - **Enable in this project** always writes `{ name, url }` without `branch` (no prompt); existing
    `projectRepositories` entries (including any with `branch`) stay untouched.
  - **Use default** / unticking (`withoutProjectRepo`) keeps a `projectRepositories` entry after the last
    `projectEnabled` item for that repo is removed when the entry still has a `branch` override.
  - Clicking **Add repository** on a project's missing repository adds `{ url }` without `branch` to global
    `teamPlugins.repositories`, while this project's `projectRepositories` `branch` overrides this window.
- **Copy invite link (`inviteTarget`):** Always omits `branch=` (`branch: ''`) with no prompt. (`parseInviteUri` and
  `buildInviteLink` still accept an explicit `branch` for incoming or hand-built links.)
- **Tree display, `Switch branch…`, and `Use global branch`:**
  - Repository row shows `${desc.branch} (project)` first in its description and `(set in this project...)` in its
    tooltip; `contextValue` is `repo.managed.projectBranch`.
  - When a workspace folder is open, `Switch branch…` first asks scope: `Global` vs. `This project` (plus
    `$(close) Use global branch` right in that first picker when `d.projectBranch` is set, working without a network
    call, and also at the top of the `This project` branch list).
  - Direct command `teamPlugins.useGlobalBranch` (`Use global branch`, on `repo.managed.projectBranch` and in the
    Command Palette) checks `blockingChanges` on the project clone if present, then removes `branch` from matching
    `projectRepositories` entries in workspace and folder `.vscode/settings.json` files (dropping the entry when no
    `projectEnabled` / `projectPlugins` IDs use that repo).
  - `Switch to default branch` on `branchNotFound` clears the project override when `d.projectBranch` is set, else
    clears global `teamPlugins.repositories`; `Push to a new branch…` on a project-overridden clone notes in the branch
    prompt that `.vscode/settings.json` will follow the new branch and updates the project override after the push.
