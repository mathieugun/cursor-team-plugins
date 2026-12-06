# Plan 43: merge the default branch into a non-default branch, and Open pull request

## Context

- Repository: cursor-team-plugins (Cursor extension, plain CommonJS, no dependency). Request:
  43-merge-default-into-branch.md (read its "Decisions" section: they override the "Desired behaviour" steps where
  they differ).
- Version: `package.json` stays 1.0.9 (the version is bumped by the separate release commit, not by a request).
- Branch: `request/43-merge-default-into-branch` (already created; never commit).
- Files and functions involved:
  - `lib/contribute.js`: `commitAndPush` (line 59, the pattern to follow: lock, `rememberUpstream`, fetch, steps,
    `writeState`, `redacted`), `createBranch` (line 154), `IDENTITY_MESSAGE` (line 29), exports (line 292).
  - `lib/sync.js`: `withLock`, `logged`, `redacted`, `rememberUpstream`, `writeState`, `gitVersionOf`,
    `NETWORK_IDLE_MS` (all exported already; `checkConflicts` line 578 shows how the git version is checked and how
    `merge-tree` output is read).
  - `lib/remoteErrors.js`: `describeRemote` (line 97), cases `pushRejected` (line 137), `notFastForward` (line 148),
    `denied` (line 150).
  - `lib/pullRequest.js`: `pullRequestPage` (line 88).
  - `lib/treeModel.js`: `buildRepoNode` (line 459), its `contextValue` (line 523).
  - `extension.js`: `ACTIONS` (line 565), `defaultBranchOf` (line 273), `repoFromArg`/`pickRepo` (line 2504),
    `flushPartials` (line 1614), `refreshChanges` (line 984), `openPullRequest`/`reportPushedBranch` (line 5494),
    `reportContribution` (line 5542), `commitAndPushCommand` (line 5685), `pushToBranchCommand` (line 5733),
    registrations `reg('teamPlugins.commitAndPush', …)` (line 5326). Where `buildRepoNode` is called: search
    `buildRepoNode(` (it gets the state with `defaultBranch`).
  - `package.json`: `contributes.commands` (around line 268), `menus.view/item/context` (around line 527),
    `menus.commandPalette` (line 615).

## Measured facts (don't measure them again)

All in scratch repositories with git 2.47.0.windows.1, 2026-12-06:

- `git merge-tree --write-tree --name-only HEAD origin/main`: clean merge -> exit 0, stdout one line (the tree hash).
  Conflict -> exit 1, stdout: tree hash, then one conflicting path per line, then an empty line, then messages
  (`Auto-merging f.md`, `CONFLICT (content): …`). Unrelated histories -> exit 128,
  `fatal: refusing to merge unrelated histories`.
- `git merge-base --is-ancestor A B`: exit 0 when A is an ancestor of B, 1 when not.
- `git commit-tree <tree> -p HEAD -p origin/main -m "Merge branch 'main' into stable"` prints the new commit hash. With
  no identity it exits 128 and stderr contains `Author identity unknown` and `*** Please tell me who you are.` (the
  regex `commitAll` already uses matches). `commit-tree` does not read `commit.gpgSign` (its docs list only
  `-S`/`--gpg-sign`/`--no-gpg-sign`): pass `-S` when `git config --bool commit.gpgSign` prints `true`.
- `git push --progress origin <hash>:refs/heads/stable` (plain, not forced) succeeded and updated
  `refs/remotes/origin/stable` in the pushing clone (`status -sb` then showed `[behind 2]`); `git merge --ff-only <hash>`
  in that clean clone then made it level.
- The other clone of `stable` (no local commits), after `fetch` and the sync's `git rebase --autostash @{u}`, was
  fast-forwarded onto the merge commit with the merge kept (`log --graph` identical).
- A push to a branch someone else moved meanwhile fails with ` ! [rejected]        HEAD -> stable (fetch first)`, which
  `remoteErrors.classify` reports as `notFastForward`.
- From the project's facts for plans: Git Bash `sed -i` rewrites CRLF files with LF: edit with the Edit tool.
  The live runner's `GIT_CONFIG_GLOBAL` has `user.name = test`, `user.email = test@example.com`, `commit.gpgsign =
  false` (`scripts/live-test.js` line 239), so the extension can commit in a live scenario.
- `t.find(id)` in a live scenario returns `id`, `label`, `description`, `tooltip`, `icon`, `checked`, `contextValue`,
  `children` (no `kind`/`key`): call commands with `{ repo: key }`.

## Design

### 1. `lib/contribute.js`: `mergeDefault`

```js
async function mergeDefault({ run, repo, branch, defaultBranch, lockFile, stateFile, repoUrl, log = () => {} })
```

`branch`: the branch the repository follows (the extension's `d.branch`), `defaultBranch`: the team's default branch
the user was shown. Returns (after `redacted`, like `commitAndPush`) one of:

- `{ kind: 'busy' }` (from `withLock`),
- `{ kind: 'upToDate' }`,
- `{ kind: 'notLevel', files, ahead, behind }` (numbers),
- `{ kind: 'conflict', files }` (sorted paths),
- `{ kind: 'merged', head, commits, fastForward }` (`commits`: number of commits of `origin/<default>` the branch did
  not have, counted before the push; `fastForward`: boolean),
- `{ kind: 'error', step, message, … }` (with `reason` and `actions` for a classified network failure).

Steps, inside `withLock({ lockFile, repo, log }, async () => { const git = logged(run, log); … })`, in this order,
the first failure returning:

1. Arguments: `branch === ''` or `defaultBranch === ''` or `branch === defaultBranch` -> `{ kind: 'error', step: 'branch',
   message: 'the repository follows the team\'s default branch: there is nothing to merge into' }`.
2. Git version: `git version`, `gitVersionOf`; below 2.38 -> `{ kind: 'error', step: 'git', message: 'git 2.38 or
   later is needed to merge the default branch (it finds conflicts with git merge-tree --write-tree); this git is
   X.Y.Z: update git' }`. Unreadable version: go on (as `checkConflicts` does).
3. `rememberUpstream(git, repo)`, then `git fetch --progress --prune origin` with `{ idleMs: NETWORK_IDLE_MS }` and
   timeout `0`. Failure -> `{ ...remoteResult(fetch, { url, op: 'read' }, \`git fetch failed: ${fetch.stderr}\`), kind:
   'error', step: 'fetch' }` (copy from `commitAndPush`; `url = repoUrl || 'the team repository'`).
4. Current branch: `git rev-parse --abbrev-ref HEAD`; not equal to `branch` -> `{ kind: 'error', step: 'branch',
   message: \`the managed clone is on ${current || 'no branch'}, not ${branch}: sync it first (Sync now), then merge
   again\` }`.
5. Upstream: `git rev-parse --abbrev-ref --symbolic-full-name @{u}`; failing, or not equal to `origin/${branch}` ->
   `{ kind: 'error', step: 'upstream', message: \`branch ${branch} has no remote branch on ${url}: sync it first\` }`.
6. Default branch on the server: `git rev-parse --verify --quiet refs/remotes/origin/${defaultBranch}`; failing or empty
   -> `{ kind: 'error', step: 'default', message: \`branch ${defaultBranch} not found on ${url}: sync first (Sync now),
   then merge again\` }`. Keep its hash as `theirs`.
7. Level check: `git status --porcelain -uall` (code ≠ 0 -> `{ kind: 'error', step: 'status', message: \`git status
   failed: ${stderr}\` }`), count non-empty lines as `files`; `git rev-list --left-right --count HEAD...@{u}` (code ≠ 0
   -> step 'upstream' error as in 5), `ahead` = first number, `behind` = second. Any of the three > 0 ->
   `{ kind: 'notLevel', files, ahead, behind }`.
8. `HEAD` hash: `git rev-parse HEAD` as `ours`. `git merge-base --is-ancestor ${theirs} ${ours}` exit 0 ->
   `{ kind: 'upToDate' }`.
9. `commits` = `git rev-list --count ${ours}..${theirs}` (Number, 0 when unreadable).
10. Fast-forward case: `git merge-base --is-ancestor ${ours} ${theirs}` exit 0 -> `target = theirs`,
    `fastForward = true`; go to step 13.
11. Conflict check: `git -c core.quotePath=false merge-tree --write-tree --name-only ${ours} ${theirs}`.
    Exit 1: the conflicting paths are the stdout lines after the first one up to the first empty line ->
    `{ kind: 'conflict', files: [...new Set(paths)].sort() }`. Exit other than 0 and 1 -> `{ kind: 'error', step:
    'merge', message: \`git merge-tree failed: ${stderr}\` }` (unrelated histories land here). Exit 0: `tree` = first
    stdout line.
12. Merge commit: `git config --bool commit.gpgSign` printing `true` -> extra argument `-S`. Run
    `git commit-tree ${tree} -p ${ours} -p ${theirs} -m "Merge branch '${defaultBranch}' into ${branch}"` (with `-S`
    before `tree` when set). Failure: stderr matches `/Author identity unknown|Please tell me who you are/` ->
    `{ kind: 'error', step: 'commit', message: IDENTITY_MESSAGE }`, else `{ kind: 'error', step: 'commit', message:
    \`git commit-tree failed: ${stderr}\` }`. Success: `target` = stdout, `fastForward = false`.
13. Push: `git push --progress origin ${target}:refs/heads/${branch}` (timeout 0, `{ idleMs: NETWORK_IDLE_MS }`).
    Failure -> `{ ...remoteResult(push, { url, branch, op: 'merge' }, \`git push failed: ${push.stderr}\`), kind:
    'error', step: 'push' }`. The clone is untouched at this point.
14. Bring the clone level: `git merge --ff-only ${target}`. On failure, log
    `merged and pushed ${target}, but the fast-forward of the managed clone failed: ${stderr} (the next sync brings it)`
    and still return `merged` (the next sync fast-forwards: the clone is behind its upstream with nothing local).
15. `rememberUpstream(git, repo)`; `head` = `git rev-parse HEAD` stdout;
    `writeState(stateFile, { kind: 'upToDate', head })`; return `{ kind: 'merged', head: target, commits, fastForward }`.

Wrap with `return redacted(result)` like `commitAndPush`. Export `mergeDefault`. Above the function, a comment saying
why the clone is untouched until the push succeeded (nothing to undo; a failed push leaves no merge commit) and why it
never rebases (the branch's pushed commits are shared with the user's other machines).

### 2. `lib/remoteErrors.js`: `op: 'merge'`

Extend the `describeRemote` comment: `'merge'` (push of a merge of the default branch into the followed branch).
Cases (keep every other op's text unchanged):

- `pushRejected`, `op === 'merge'`: message `` `the server refused the push to ${B}${D}: a protected branch or a server
  rule. Nothing was merged in your clone: propose the merge as a pull request on the hosting service instead.` ``,
  actions `['showLog']`.
- `notFastForward`, `op === 'merge'`: `` `someone pushed to ${B} in the meantime: nothing was merged in your clone. Sync
  now, then merge again.` ``, actions `['retry']`.
- `denied`, `op === 'merge'`: `` `you have no write access to ${url}${D}: nothing was merged in your clone. Ask for write
  access.` ``, actions `['showLog']`.

### 3. `lib/treeModel.js`: context value suffixes

In `buildRepoNode`, for `desc.kind === 'managed'`: `otherBranch = !onDefault && defaultBranch !== ''` (with
`desc.branch` non-empty, which `followsDefault` already implies). The context value is the base
(`repo.managed` or `repo.managed.projectBranch`, as today) followed by `.otherBranch` when `otherBranch`, followed by
`.pullRequest` when `otherBranch` and `pullRequestPage({ url: desc.url, branch: desc.branch, target: defaultBranch })`
returns a page (no `pushOutput`: only a page built from the URL counts). Require `pullRequestPage` from
`./pullRequest` (pure). Values: `repo.managed`, `repo.managed.otherBranch`, `repo.managed.otherBranch.pullRequest`,
`repo.managed.projectBranch`, `repo.managed.projectBranch.otherBranch`,
`repo.managed.projectBranch.otherBranch.pullRequest`. Update the function's leading comment to list them.

### 4. `package.json`

- Commands (after `teamPlugins.useGlobalBranch`):
  - `teamPlugins.mergeDefault`, title `Merge default branch into this branch`, category `Team Plugins`.
  - `teamPlugins.openPullRequest`, title `Open pull request`, category `Team Plugins`.
- `view/item/context` menus: every `when` that matches a managed repository row with
  `viewItem =~ /^repo\\.managed(\\.projectBranch)?$/` or `/^repo\\.(managed(\\.projectBranch)?|local)$/` (and the
  `drafts` variant) must also match the new suffixes: allow an optional `(\\.otherBranch(\\.pullRequest)?)?` before the
  closing `)$` of the managed part, e.g. `/^repo\\.(managed(\\.projectBranch)?(\\.otherBranch(\\.pullRequest)?)?|local)$/`.
  Check every entry of `view/item/context` (and `view/item/inline`, if any) that names `repo.managed`.
  `useGlobalBranch` (`viewItem == repo.managed.projectBranch`) becomes
  `viewItem =~ /^repo\\.managed\\.projectBranch(\\.otherBranch(\\.pullRequest)?)?$/`.
- New menu group `1_branch` for the branch actions, before `1_repo` (groups sort by name: `1_branch` < `1_repo`):
  `switchBranch` `1_branch@0`, `useGlobalBranch` `1_branch@1` (both moved from `1_repo`), `mergeDefault` `1_branch@2`
  with `viewItem =~ /^repo\\.managed(\\.projectBranch)?\\.otherBranch/`, `openPullRequest` `1_branch@3` with
  `viewItem =~ /\\.pullRequest$/`. The remaining `1_repo` entries keep their order numbers.
- Both new commands stay in the command palette (no `commandPalette` entry): without an argument they pick a
  repository (see 5).

### 5. `extension.js`

- `ACTIONS`: nothing new (`retry` = Sync now, `showLog` exist).
- `mergeDefaultCommand(arg)`:
  1. `d = await pickRepo(arg, { filter: (x) => isManaged(x) && onOtherBranch(x), placeHolder: 'Repository to merge the
     default branch into' })`, where the helper `onOtherBranch(d)` is `!!d.branch && !!defaultBranchOf(d) &&
     d.branch !== defaultBranchOf(d)`. No repository -> `ui.showInformationMessage('No repository follows a branch other
     than the team\'s default branch.')`. A given repository that fails `isManaged`/`onOtherBranch` -> the same message.
  2. `def = defaultBranchOf(d)`, `b = d.branch`.
  3. `await flushPartials(); await refreshChanges();` (edits waiting in partial copies reach the clone, so the level
     check sees them).
  4. Confirmation: `ui.showWarningMessage(\`Merge ${def} into ${b} and push ${b}?\`, { modal: true, detail: \`Brings the
     team's latest ${def} into ${b} and pushes ${b} to ${d.url}: every Cursor window that follows ${b} gets it at its
     next sync.\` }, 'Merge and push')`; anything else than `'Merge and push'` -> return.
  5. `result = await enqueue(() => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title:
     \`Team plugins: merging ${def} into ${b}…\` }, () => contribute.mergeDefault({ run: makeGit(gitPath()), repo: d.dir,
     branch: b, defaultBranch: def, lockFile: d.lockFile, stateFile: d.stateFile, repoUrl: d.url, log })))`.
  6. `reportMerge(result, d, def)` then `await refresh({ sync: false })` (as `commitAndPushCommand`: `doApply` updates
     the partial copies and registrations from the clone's new files).
- `reportMerge(result, d, def)` (fire and forget, like `reportContribution`; `b = d.branch`, `label = labelOf(d)`):
  - `merged`, `fastForward` false: info `` `Merged ${def} into ${b} (${n} commit${n === 1 ? '' : 's'}) and pushed ${b}:
    your other Cursor windows get it at their next sync.` ``
  - `merged`, `fastForward` true: info `` `${b} had nothing of its own: it now points at ${def} (${n} commit${…}),
    pushed. Your other Cursor windows get it at their next sync.` ``
  - both `merged` cases: button `Open pull request` when `pullRequestPage({ url: d.url, branch: b, target: def })`
    returns a page; the button opens it with `ui.openExternal(page.url)` and logs `pull request page for ${b}: ${url}`.
  - `upToDate`: info `` `${b} already has everything of ${def}: nothing to merge.` ``
  - `notLevel`: when `files > 0 || ahead > 0`: warning `` `${label} has local changes or unpushed commits: Commit and push
    or discard them first, so the merge doesn't publish them.` `` (no button); else (behind): warning `` `${b} has new
    commits on the server: sync first, then merge again.` `` with button `Sync now` (runs `teamPlugins.syncNow`).
  - `conflict`: warning `` `${def} and ${b} change the same lines in ${files.join(', ')}: nothing was merged. Merge them by
    hand in the repository folder (git merge origin/${def}), then Commit and push.` `` with button
    `Open repository folder` (runs `teamPlugins.openRepo` with `{ repo: d.key }`).
  - `busy`: `ui.showWarningMessage(BUSY_TEXT)`.
  - anything else: `showRemoteError(result, d)` (it shows `result.message` with the actions).
  - Every `.then` chain ends with `.then(undefined, (err) => log(\`merge action failed: ${err.message}\`))`.
- `openPullRequestCommand(arg)`: `d` picked like `mergeDefaultCommand` (placeHolder `Repository to open a pull request
  for`); `page = pullRequestPage({ url: d.url, branch: d.branch, target: defaultBranchOf(d) })`; with a page: log it and
  `ui.openExternal(page.url)`; without: `ui.showInformationMessage(\`Open a pull request from ${d.branch} into ${def}
  on the hosting service of ${d.url}: the extension only knows the page of GitHub, GitLab and Azure DevOps.\`)`.
  Require `pullRequestPage` from `./lib/pullRequest` at the top (next to the other requires).
- Register both next to `commitAndPush`: `reg('teamPlugins.mergeDefault', mergeDefaultCommand);`
  `reg('teamPlugins.openPullRequest', openPullRequestCommand);`.
- `d.url` may carry credentials: messages go through `redactingUi` already (check that `ui` is the redacting one, as
  for the other messages); `log` redacts.

## Impact

- `buildRepoNode`'s `contextValue` changes for managed rows on a non-default branch: every `when` clause in
  `package.json` that compares it (section 4), `test/treeModel.test.js` (lines 865, 874: the pinned `stable` row becomes
  `repo.managed.projectBranch.otherBranch`; the pinned `main` row stays `repo.managed.projectBranch`), and
  `test/live/branches.live.js` line 219 (`repo.managed.projectBranch` -> `repo.managed.projectBranch.otherBranch`; lines
  246 and 289 compare `repo.managed` on `main`: unchanged). Search `extension.js` for `contextValue` /
  `repo.managed` comparisons too (none found when planning; check again).
- `describeRemote` gains an op: existing ops' messages unchanged (`test/remoteErrors.test.js` must still pass as is).
- `contribute.js` exports grow: `AGENTS.md` layout line lists them.
- `refresh({ sync: false })` after the merge: `doApply` re-reads the catalog and syncs partial copies from the clone's
  new files (as after `commitAndPush`'s rebase). No other change needed.

## Not handled

- Resolving conflicts inside the extension (the message names the files and the hand merge). README says so.
- A repository whose default branch is not known yet (never synced in any window): the items are hidden.
- Commit hooks: `commit-tree` runs none (the managed clone has none of its own). docs/development.md says so.
- Hosts whose page only comes from push output (GitHub Enterprise, self-hosted GitLab, Bitbucket): no Open pull request
  item (the palette command explains). docs/development.md.

## Tests

`test/contribute.test.js` (reuse `setup(t)`; add a helper that creates `stable` from `main` on the origin, a work
clone commit on `stable`, and a managed clone following `stable` via `sync.syncManaged({ ...sargs, branch: 'stable' })`
in its own store, or switches the existing one; `teamPush` pushes to `main`). Call
`mergeDefault({ run, repo: clone, branch: 'stable', defaultBranch: 'main', lockFile, stateFile, repoUrl })`:

1. stable has its own commit (g.md), main has a new commit (f.md line 1) -> `merged`, `fastForward` false, `commits` 1;
   origin's `stable` tip is a commit with two parents (`git rev-list --parents -n1 stable` in the origin: 3 hashes),
   subject `Merge branch 'main' into stable`; the clone's `HEAD` equals origin's `stable`; `status --porcelain` empty;
   the state file's `kind` is `upToDate` and `head` that hash; `origin/main` is an ancestor of `HEAD`.
2. stable has no commit of its own, main moved -> `merged`, `fastForward` true; origin's `stable` equals origin's
   `main`; the clone's `HEAD` too.
3. Nothing new on main -> `upToDate`; origin's `stable` unchanged.
4. Same lines changed on both (f.md line 1 on stable and on main) -> `conflict`, `files` `['f.md']`; origin's `stable`
   unchanged; clone's `HEAD` unchanged; `status --porcelain` empty; no `MERGE_HEAD` in `.git`.
5. Not level: (a) an uncommitted edit -> `notLevel` with `files` 1; (b) an untracked file -> `notLevel` `files` 1;
   (c) a local unpushed commit -> `ahead` 1; (d) a teammate pushed to stable after the managed clone's last sync ->
   `behind` 1 (the function fetches first, so push from another clone of stable). In each, origin's `stable` unchanged.
6. Push refused because someone pushed to stable between the fetch and the push: simulate with a `run` wrapper that,
   when it sees `args` containing `push`, first pushes a commit to `stable` from a work clone, then calls the real git
   -> `kind` `error`, `step` `push`, `reason` `notFastForward`, message starting `someone pushed to stable in the
   meantime: nothing was merged in your clone.`, actions `['retry']`; the clone's `HEAD` is the hash it had before
   the call and `status --porcelain` is empty.
7. Missing identity (copy the environment setup of 'commitAndPush says how to set a missing git identity', with the
   identity-free `run` for the `mergeDefault` call only) -> `error`, `step` `commit`, `message` `IDENTITY_MESSAGE`;
   origin's `stable` unchanged.
8. Wrong current branch: call with `branch: 'stable'` on the clone following `main` -> `error`, step `branch`; and
   `branch === defaultBranch` -> `error`, step `branch`.
9. Default branch missing on the server: `defaultBranch: 'nope'` -> `error`, step `default`.
10. Busy: hold the lock (as 'commitAndPush is busy while the lock is held') -> `busy`.
11. Unrelated history: push an orphan branch `other` to the origin, `defaultBranch: 'other'` with stable having its own
    commit -> `error`, step `merge`, message starting `git merge-tree failed:`.
12. Old git: copy 'commitAndPush reports an old git' (a `run` that answers `git version 2.37.0`) -> `error`, step `git`.

`test/remoteErrors.test.js`: `describeRemote` with `op: 'merge'` for `pushRejected`, `notFastForward`, `denied`: exact
messages and actions as in Design 2 (branch `stable`, url `https://h/o/r.git`).

`test/treeModel.test.js`:
- `{ ...MANAGED, branch: 'stable' }` with `defaultBranch: 'main'` and `MANAGED`'s non-recognised URL ->
  `repo.managed.otherBranch`.
- the same with `url: 'https://github.com/o/r.git'` -> `repo.managed.otherBranch.pullRequest`.
- branch `stable`, default unknown (`defaultBranch` absent) -> `repo.managed`.
- branch `main`, default `main` -> `repo.managed`.
- project-pinned `stable`, default `main`, github URL -> `repo.managed.projectBranch.otherBranch.pullRequest`.
- update the two existing assertions (Impact).

Live: new scenario `test/live/merge-default.live.js` (pattern of `branches.live.js`): setup builds the test repo,
creates `stable` from `main` in the bare (`git --git-dir <bare> branch stable main`), settings
`teamPlugins.repositories: [{ url: bare, branch: 'stable' }]`, `teamPlugins.enabled: ['team-test:review']`. Run:
1. wait for `review` registered and idle; row `contextValue` is `repo.managed.otherBranch` (wait for it: the default
   branch is known after the sync).
2. a teammate commit on `main` in a work clone of the bare (new file `review/skills/code-review/extra.md`) pushed with
   the scenario's identity flags; a commit on `stable` (edit `README.md` or another file not under `review/`) pushed from
   another work clone, then `teamPlugins.syncNow` and idle (so the managed clone is level with `stable`).
3. respond `Merge and push` to the modal whose message is `Merge main into stable and push stable?`, run
   `teamPlugins.mergeDefault` with `{ repo: key }`; wait for the info message starting `Merged main into stable (1
   commit) and pushed stable`; the bare's `stable` has two parents; the managed clone's `HEAD` equals it; the new
   file exists in the clone.
4. run `teamPlugins.mergeDefault` again (answer `Merge and push`) -> info `stable already has everything of main:
   nothing to merge.`
5. `teamPlugins.openPullRequest` with `{ repo: key }` -> info starting `Open a pull request from stable into main on the
   hosting service of` (local bare: no page), and no `openExternal` call recorded.
6. `t.noSpinner()`.

## Keep in step

- `README.md`, section "Following another branch" (after the paragraph on Switch branch / Create new branch): a
  paragraph: right-click the repository row while it follows another branch: **Merge default branch into this branch**
  brings the team's latest default branch into it and pushes it (after a confirmation naming the branch; it needs a
  clean clone level with the server: commit and push, discard or sync first; on conflicting lines nothing is merged and
  the message names the files to merge by hand in the repository folder). It merges, never rebases, so your other
  windows simply fast-forward. **Open pull request** (GitHub, GitLab, Azure DevOps) opens the page to propose the branch
  into the default branch. Then the habit: once the pull request is merged, delete the branch on the hosting service and
  **Switch branch…** back to the default branch rather than reusing it. Also in "Improving a team skill", the
  **Push to a new branch…** bullet: nothing to change unless it says the page can't be reopened.
- `docs/development.md`:
  - after the "Push to a new branch…" bullet (around line 271): a bullet on `mergeDefault`: order of checks (fetch,
    branch, upstream, default branch, clean and level, already contained, fast-forward, `merge-tree`, `commit-tree`
    with `-S` when `commit.gpgSign`, push by hash, then `merge --ff-only`); the clone is untouched until the push
    succeeds (nothing to undo); never a rebase (shared branch); `commit-tree` runs no hooks; a failed fast-forward after
    the push is left to the next sync.
  - the tree view part that documents `contextValue` values, if any (search `repo.managed`): add the suffixes.
  - Known limits (around line 865): "The page of a branch pushed earlier (after the notification closed) is not
    offered again" -> now offered by **Open pull request** on the repository row for GitHub, GitLab and Azure DevOps;
    other hosts still only get the URL in the log.
- `AGENTS.md`: the `contribute` entry of the layout list adds `mergeDefault` (keep the file under 24,000 bytes).
- `docs/code-shape.md`: a short entry: why `mergeDefault` builds the merge with `merge-tree` + `commit-tree` and pushes
  it before touching the clone, and why it merges rather than rebases (cite request 43).
- `package.json` (section 4). No version change.

## Commands

```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js merge-default branches
```

By hand: `node -e "console.log(Object.keys(require('./lib/contribute')))"` lists `mergeDefault`;
`node -e "const p=require('./package.json');console.log(p.contributes.menus['view/item/context'].filter(m=>/repo/.test(m.when)).map(m=>m.command+' '+m.group+' '+m.when).join('\n'))"`.

## Hand checks

One check the live scenarios can't show: the menu visibility (`when` clauses). The main agent writes it into the
checklist in step 7; the implementer doesn't run it.

Setup: the build installed in the user's Cursor (with the user's OK), settings backed up, a fixture team repository
built with `scripts/make-test-repo.js` with a `stable` branch, configured as `{ url, branch: 'stable' }` in
`teamPlugins.repositories`; the clone synced.

Test 1, menus on another branch:
1. In the Team Plugins view, right-click the `team-test` row (it shows `stable · …`).
- 👁 The menu has a group with **Switch branch…**, **Merge default branch into this branch**, then a separator and
  **Open repository folder** etc. No **Open pull request** (local fixture: no known host).
2. Press `Escape`, then `Ctrl+Shift+P`, type `Team Plugins: Merge default branch`, press `Enter`.
- 👁 A modal asks `Merge main into stable and push stable?` with **Merge and push**. Press `Escape` (nothing merged).
- 📋 The fixture's `stable` tip is unchanged (git in the bare).

Test 2 (Ping me: `switch to main`, the agent sets the branch back to the default in the settings), then:
1. Right-click the `team-test` row.
- 👁 Neither **Merge default branch into this branch** nor **Open pull request** is shown; **Switch branch…** is.

Cleanup: settings diff/restore, fixture removed.

## Don't

- No commit, no `git` command that changes this repository's branches or index.
- No change outside the files listed here (report any you need). Don't edit the request or this plan.
- Never run `cursor --install-extension` or launch the user's Cursor; `node scripts/live-test.js` is allowed.
- No dependency, no TypeScript, no bundler; nothing under `lib/` or `scripts/` requires `vscode`.
- Edit files with the Edit tool, not `sed -i` (CRLF working copies).
- Don't change the text of existing messages of other ops in `remoteErrors.js`.
- Biome must pass with `--error-on-warnings` (unused parameter: remove it, or `_` prefix when its position matters).

## Changes after review

From the Antigravity review (agy, gemini-4-neon-medium, 2026-12-06), all approved by the user:

1. `pickOtherBranchRepo` (extension.js): the "No repository follows a branch other than the team's default branch."
   message is shown only when no repository qualifies (checked before the pick); a cancelled pick says nothing.
2. A `git merge --ff-only` that fails after the push returns `merged` with `cloneBehind: true` and writes no state
   (an `upToDate` record would make timed syncs skip a clone that is behind); `cloneBehind: false` otherwise. The
   command then syncs that repository (`refresh({ sync: true, keys })`) and the message adds that a file saved during
   the push was in the way and the clone is synced now, keeping the edit on top.
3. The push is `--force-with-lease=refs/heads/<branch>:<ours>`: a branch moved or deleted on the server since the
   fetch is refused with `(stale info)`, mapped to `reason: 'notFastForward'` with the `op: 'merge'` message, which is
   now `someone changed <branch> on the server in the meantime: nothing was merged in your clone. Sync now, then merge
   again.` (was "someone pushed to <branch> in the meantime: …").
4. Tests added in test/contribute.test.js: `-S` passed only when `commit.gpgSign` is true; no upstream and remote branch
   deleted (step `upstream`); a branch deleted between fetch and push is not created again; a failed fast-forward
   keeps the edit, leaves the state file as it was, and the next sync brings the clone level with the edit on top.
   Finding 7 (credentials through `mergeDefault`) was left: the result goes through the same `redacted()` as
   `commitAndPush`, which has that test.
