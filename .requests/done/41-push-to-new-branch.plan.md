# Plan 41: Push to a new branch and follow it

## Context

- Repository: cursor-team-plugins (plain JavaScript, CommonJS, no dependency, no build). Read `AGENTS.md` and
  `docs/code-shape.md` first.
- Request: `.requests/41-push-to-new-branch.md`, with its "Decisions at design" section. Branch:
  `request/41-push-to-new-branch` (already checked out). Version stays 1.0.7 (`package.json`): bumped at release, not
  here.
- Builds on request 40 (`.requests/done/40-switch-and-create-branch.plan.md`): `createBranch`, `branchNameError`,
  `blockingChanges`, `rememberUpstream`, `switchBranchCommand`, `createBranchFlow`, `setRepositoryBranch`,
  `warnLocalChanges`.
- Files and functions involved (lines as of the branch start):
  - `lib/contribute.js`: imports (1-16), `commitAll` (33), `pushToBranch` (134-250, goes), `branchNameError` (254),
    `createBranch` (262-330), exports (332).
  - `lib/sync.js`: `oldBranchRef` (686, internal today), `rememberUpstream` (513), `blockingChanges` (524), exports
    (944).
  - `lib/remoteErrors.js`: `pushRejected` case (137-147).
  - `lib/treeModel.js`: `buildChangesNode` (296-345).
  - `extension.js`: `ACTIONS` (539-561), conflict notice in `notifyAfterSync` (659-683), the `buildChangesNode` call
    (2016), `setRepositoryBranch` (2703), `warnLocalChanges` (2718-2734), `switchBranchCommand` (2738-2810),
    `createBranchFlow` (2813-2894), command registration `teamPlugins.pushToBranch` (4940), `askCommitMessage`
    (5097), `openPullRequest` (5106), `reportContribution` (5111-5185), `pickToContribute` (5189), `confirmChecks`,
    `commitAndPushCommand`, `pushToBranchCommand` (5338-5386), `flushPartials` (1585), `BUSY_TEXT` (70).
  - `package.json`: command `teamPlugins.pushToBranch` (306), its `view/item/context` menu (484, unchanged).

## Measured facts (don't measure them again)

Git 2.47.0.windows.1, scratch repositories, 2026-12-06:

1. `git push --progress origin --force-with-lease=refs/heads/wip/x: <commit hash>:refs/heads/wip/x` (a raw hash as the
   source) creates the branch (`* [new branch] <hash> -> wip/x`, exit 0) and updates `refs/remotes/origin/wip/x` in
   the pushing clone.
2. In a clone on `main` with a modified tracked file, a staged new file and an untracked file,
   `git branch -M main wip/x` exits 0: `HEAD` becomes `refs/heads/wip/x`, `git status --porcelain` is unchanged
   (` M a.txt`, `A  staged.txt`, `?? untracked.txt`), and the config moves to `branch.wip/x.remote origin` /
   `branch.wip/x.merge refs/heads/main`. After `git config branch.wip/x.merge refs/heads/wip/x`,
   `git rev-list --count @{u}..HEAD` and `git rev-list --count --branches --not --remotes --glob=refs/team-plugins/*`
   both give 0.
3. `git branch -M` overwrites an existing local branch of the new name without a word (a local `wip/x` at `HEAD~1`
   was replaced). `git branch -M solo solo/y` (a name below the current one) and `git branch -M wip/z/q wip/z` (above)
   both work when no other branch is in the way. `git branch -M x x` exits 0.
4. On a detached `HEAD`, `git rev-parse --abbrev-ref HEAD` prints `HEAD` and `git branch -M HEAD zz` fails
   (`fatal: invalid branch name: 'HEAD'`).
5. The empty lease push of a commit the server's branch **already points at** prints `Everything up-to-date` and
   exits 0 (no "stale info"). Only reachable when the name exists on the server at that very commit; the extension
   rejects names the server already has before pushing.
6. From request 40's plan, not checked again: a lease push to a branch that exists at another commit exits 1 with
   `(stale info)`; the Test mode `ui.showInputBox` never runs `validateInput`; writing `teamPlugins.repositories`
   makes every window sync (the settings handler); `t.find(id)` in live scenarios returns `tooltip`/`description`.
7. `lib/pullRequest.js` `pullRequestPage({ url, branch, target, pushOutput })` returns `null` without `branch` or
   `target`, `{ url, target }` built from a known host, else `{ url: <first remote: URL naming the branch>, target: null }`
   or `null`.

## Design

### A. `lib/sync.js`

Export `oldBranchRef` (no change to it). Nothing else changes.

### B. `lib/contribute.js`

1. Delete `pushToBranch` and its comment; drop the now unused imports (`writeState` if unused, `localChanges` if
   unused, `redactUrls` if unused, `caseInsensitive`; keep what `commitAndPush` still uses). Import `oldBranchRef`
   from `./sync`. Remove `pushToBranch` from the exports.
2. **`createBranch({ run, repo, branch, from = '', message = '', lockFile, repoUrl, log = () => {} })`**, still under
   `withLock({ lockFile, repo, log }, ...)` with `git = logged(run, log)`, result through `redacted(...)`. Steps, in
   this order:
   1. `branchNameError` -> `{ kind: 'error', step: 'branch', message }` (as today).
   2. `blockingChanges({ run: git, repo })`; a throw -> `{ kind: 'error', step: 'status', message: err.message }`.
      `carry = files > 0 || unpushed > 0`.
   3. `current = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).stdout`.
   4. Without carry, when `from && current !== from`: the existing `step: 'from'` error, unchanged wording
      (`the managed clone is on ${current || 'no branch'}, not ${from}: sync it first, then create the branch`).
   5. When `current === 'HEAD' || current === ''` (both modes):
      `{ kind: 'error', step: 'from', message: 'the managed clone is on no branch (a detached HEAD): sync it first, then create the branch' }`.
   6. Source of the push:
      - Without carry: `refs/remotes/origin/<current>` must resolve (`rev-parse --verify --quiet`), else the existing
        `step: 'upstream'` error; `source` = that hash (as today).
      - With carry: when `files > 0`: an empty `message` (after `trim()`) ->
        `{ kind: 'error', step: 'commit', message: 'new local changes appeared in the managed clone: try again to give them a commit message' }`
        (nothing committed); else `commitAll(git, repo, message)` and return its error when it fails. Then
        `source = (await git(['rev-parse', 'HEAD'], repo)).stdout`.
   7. The push, as today but from `source` (a hash in both modes):
      `['push', '--progress', 'origin', \`--force-with-lease=refs/heads/${branch}:\`, \`${source}:refs/heads/${branch}\`]`
      with `{ idleMs: NETWORK_IDLE_MS }`. Failures mapped exactly as today (`(stale info)` -> `branchExists` with the
      same message; others `remoteResult(..., op: 'branch')`, `step: 'push'`). A failed push after a commit leaves
      the commit in the clone (it shows as an unpushed commit, as with Commit and push).
   8. Follow the new branch (only after the push succeeded), steps in order, the first failure stops the rest:
      - when `current !== branch`: `rev-parse --verify --quiet refs/heads/<branch>`; when it prints a hash:
        `update-ref <oldBranchRef(branch)> <hash>` and log
        `` `kept local branch ${branch} (was ${hash}) as ${oldBranchRef(branch)} before following the new branch` ``;
        then `branch -M <current> <branch>`;
      - `config branch.<branch>.remote origin`, `config branch.<branch>.merge refs/heads/<branch>`;
      - `rememberUpstream(git, repo)` (its own failures ignored, as always).
      A failing step: `followError = <that command's stderr, or 'git <args> failed'>`, logged as
      `` `the managed clone still follows ${current}: ${followError} (the next sync switches it)` ``. Never undo the
      push. (Fact 3: `-M` would overwrite a local branch of that name: the tip is kept first. Fact 2: nothing in the
      working tree, index or untracked files changes.)
   9. Result: `{ kind: 'created', branch, from: current, head: source, carried }`, plus
      `pullRequest: pullRequestPage({ url: repoUrl, branch, target: current, pushOutput: push.stderr })` when
      `carried` (key absent otherwise), plus `followError` only when set. No state file write (the sync that follows
      the settings change writes it).
3. Update the comment above `createBranch` to say what it now does (both modes, the rename, the kept tip).

### C. `lib/remoteErrors.js`

`pushRejected` with `op !== 'branch'`: the message's end becomes
`` `... a protected branch or a server rule. Open a pull request instead: your changes go to a new branch that this repository then follows, and the hosting service's page to propose them opens.` ``
(the part before `Open a pull request` unchanged). Actions unchanged.

### D. `lib/treeModel.js` `buildChangesNode(changes, repoKey, machine = '')`

Tooltip of the normal node (not the error node):
`` `Changes in the managed clone on ${machine || 'this machine'} only: your other machines, your Remote-SSH windows and your team don't have them until you push them. Commit and push sends them to the branch this repository follows; Push to a new branch… puts them on a new branch that every Cursor window then follows.` ``

### E. `extension.js`

1. **`ACTIONS.pushToBranch.label`**: `'Push to a new branch…'`. `ACTIONS.pullRequest` unchanged (label
   `Open a pull request`, runs `teamPlugins.pushToBranch` with `openPullRequest: true`).
2. **Conflict notice** (`notifyAfterSync`, case `conflict`): text
   `` `Team plugins: ${result.behind} new commit(s) of ${name} conflict with your changes in ${shown}${more}, so its updates are paused. Push your changes to a new branch (this repository then follows it, and you can open a pull request), or discard them.` ``;
   button `'Push to a new branch…'` instead of `'Push to a branch'` (same command), the other two unchanged.
3. **`warnLocalChanges`**: text ends `... switching now would leave it blocked. Push them to a new branch, or discard them first.`;
   button `'Push to a new branch…'` instead of `'Push to a branch'`.
4. **`reportContribution`**: remove the `pushedBranch` case (no result has that kind any more). Its `conflict` case
   (from Commit and push): button `'Push to a new branch…'` instead of `'Push to a branch'`. Update its comment
   (only `commitAndPush` now).
5. The tree's `buildChangesNode(s.changes, d.key)` call passes `remoteMachine()` as the third argument.
6. **`createBranchFlow` becomes `newBranchFlow(d, { run, list = null, wantsPage = false })`**, the one flow for every
   entry point. Steps, in order:
   1. Not cloned (`!fs.existsSync(path.join(d.dir, '.git'))`): the existing "is not cloned yet" error, return.
   2. `await flushPartials()`; then `blockingChanges` under the repository lock exactly as `switchBranchCommand`
      does today (busy -> `ui.showInformationMessage(BUSY_TEXT)`, a throw -> `ui.showErrorMessage(\`Team plugins (${labelOf(d)}): ${err.message}\`)`,
      return on both). `carry = files > 0 || unpushed > 0`.
   3. When `carry`: `if (!(await confirmChecks(d))) return;`.
   4. When `list` is null: `listRemoteBranches({ run, cwd: storage, repoUrl: d.url })` inside the same progress
      notification `switchBranchCommand` uses (`Team plugins: reading the branches…`); not reachable ->
      `showRemoteError(list, d)` and return.
   5. `currentName = d.branch || list.defaultBranch`. Without carry: the existing "no longer exists on the server" /
      "has no default branch on the server" refusal when `!list.branches.includes(currentName)`.
   6. Name box. `problem(value)`: `branchNameError` (cwd `d.dir`), else when `list.branches` includes the trimmed
      name: without carry the existing `Branch ${name} already exists: pick it in the list instead`, with carry
      `` `Branch ${name} already exists on the server: choose another name` ``. Box options: `value` and
      `ignoreFocusOut` as today; prompt:
      - without carry: the existing `New branch for ${labelOf(d)}, created on the server from ${currentName}. Every Cursor window, local or Remote-SSH, then follows it.`
      - with carry: `` `New branch for your local changes to ${labelOf(d)}. They are pushed there, and every Cursor window, local or Remote-SSH, then follows it.` ``
      Cancelled -> return. Check the trimmed answer again with `problem` (fact 6); a failure ->
      `ui.showErrorMessage(\`Team plugins: ${invalid}\`)` and return.
   7. When `carry && files > 0`: `askCommitMessage(d)`; cancelled -> return; `message = typed.trim()`.
   8. The existing user-settings check (`withBranch(...)` null -> the existing "add it there before creating a branch"
      error, return).
   9. `contribute.createBranch({ run, repo: d.dir, branch: name, from: carry ? '' : currentName, message, lockFile: d.lockFile, repoUrl: d.url, log })`
      through `enqueue` and a progress notification titled `` `Team plugins: pushing your changes to branch ${name}…` ``
      with carry, the existing `Team plugins: creating branch ${name}…` without.
   10. Result:
       - `created`: `if (await setRepositoryBranch(d, name))` then `result.carried ? reportPushedBranch(result, d, wantsPage) : <the existing "created branch … from …" info message>`.
       - `busy`: `ui.showInformationMessage(BUSY_TEXT)`.
       - other: as today (`result.actions` -> `showRemoteError(result, d)`, else `ui.showErrorMessage(\`Team plugins (${labelOf(d)}): ${result.message}\`)`).
       The `localChanges` case goes (no such result any more).
   11. After any `createBranch` result: `await refresh({ sync: false })`.
7. **New `reportPushedBranch(result, d, openPage)`** (fire and forget, from the old `pushedBranch` case). `B` =
   `result.branch`, `L` = `labelOf(d)`, `page = result.pullRequest`, `into = page && page.target ? \` into ${page.target}\` : ''`,
   `mergeText = \`git fetch origin && git merge origin/${B}\``, clipboard text `` `git fetch origin\ngit merge origin/${B}` ``.
   Log `` `pull request page for ${B}: ${page.url}` `` when `page`. Always `ui.showInformationMessage`:
   - `openPage && page`: `openPullRequest(result)` first; text
     `` `Pushed your changes to branch ${B} and opened the page to propose them as a pull request${into}. ${L} now follows ${B} in every Cursor window.` ``;
     buttons `Open pull request`, `Copy merge commands`.
   - `page`: `` `Pushed your changes to branch ${B}: ${L} now follows it in every Cursor window. Open a pull request to have them reviewed and merged${into}, or merge it in your own clone: ${mergeText}` ``;
     buttons `Open pull request`, `Copy merge commands`.
   - no page: `` `Pushed your changes to branch ${B}: ${L} now follows it in every Cursor window. Open a pull request from it on the hosting service, or merge it in your own clone: ${mergeText}` ``;
     button `Copy merge commands`.
   Button handling as in the old case (`Open pull request` -> `openPullRequest(result)`, `Copy merge commands` ->
   `vscode.env.clipboard.writeText(...)`, failures logged `branch action failed: ...`). Update the comment of
   `openPullRequest` (result of `createBranch`).
8. **`pushToBranchCommand(arg)`**: `wantsPage = !!(arg && arg.openPullRequest)`;
   `d = await pickToContribute(arg, { placeHolder: 'Repository to push to a new branch', nothingText: 'Nothing to push.' })`;
   none -> return; then `await newBranchFlow(d, { run: makeGit(gitPath()), wantsPage })`. Everything else of the old
   body goes (its checks, prompts and the `refresh({ sync: true, ... })` are in the flow).
9. **`switchBranchCommand`**: the Create pick calls `await newBranchFlow(d, { run, list })` (drop `currentName` and
   `cloned` from the call; the local `cloned` stays for the existing-branch path).

### F. `package.json`

Command `teamPlugins.pushToBranch`: `"title": "Push to a new branch…"` (id, icon, menus unchanged).

## Impact

- `pushToBranch` callers: `extension.js` `pushToBranchCommand` (rewritten), `test/contribute.test.js`,
  `test/remote.test.js` (ported, below). No other caller (grep `pushToBranch(`).
- `createBranch` callers: `createBranchFlow` (becomes `newBranchFlow`) and its tests. Its clean-mode result gains
  `carried: false` and the clone is now renamed onto the new branch: the existing test "createBranch creates the branch
  on the server from the followed branch and changes nothing here" changes (design change, not a weakening). The
  `localChanges` result disappears: the test "createBranch refuses a clone with local changes and creates nothing"
  is replaced by the carry tests.
- The settings change after `created` starts a sync in every window; on this machine it now finds the clone already
  on the branch (`upToDate`), no `switchInPlace`. Other machines switch with `switchInPlace` as before.
- `reportContribution` loses `pushedBranch`; `commitAndPushCommand` still uses it (kinds `pushed`, `nothing`,
  `busy`, `conflict`, errors).
- `lib/remoteErrors.js` message change: `test/remoteErrors.test.js` lines 132 and 191 assert the old text: update
  them to the new text.
- `buildChangesNode` gains an optional parameter; `test/treeModel.test.js` callers keep working.
- Live scenarios `test/live/pull-request.live.js`, `test/live/checks.live.js`, `test/live/branches.live.js` answer
  the old prompt (`^Branch to push…`), the old message (`Pushed your changes to branch X. `) or the old buttons, and
  now see the setting and the clone move: changes below.
- `test/manual-remote-checks.md` case 4 describes the old flow: update (Keep in step).

## Not handled

- Another window of the same machine syncing between the end of `createBranch` (lock released) and the settings write
  may switch the clone back to the old branch once (it is clean then), and forward again after the write. Nothing is
  lost (`switchInPlace` keeps tips). docs/development.md says so.
- A settings write that throws after a successful push: the branch stays on the server, and the next sync puts the
  clone back on the branch the setting names (docs/development.md).
- A name that exists on the server at the very commit pushed (fact 5): the push "succeeds" and the clone follows that
  branch. The extension refuses names the server lists before pushing.
- Local changes that appear after the name prompt in a clone that was clean: the lib refuses with
  `new local changes appeared…` instead of committing with an empty message.

## Tests

All with local bare repositories (`test/helpers.js`), `node:test`, as the existing files do. Remove every test of
`pushToBranch`'s reset (`resetSkipped`: "keeps an edit and a new file saved during the push", the seven "leaves the
clone as it is…" / "compares the ignored files…" tests) and the imports that become unused (`caseInsensitive`, ...).
Keep the helper `writeAfterPush` (used below).

`test/contribute.test.js` (`f` = the existing `setup(t)`; `url = fwd(f.origin)`):
1. **A push refused on main goes through Push to a new branch** (port of the existing test, same hook printing the
   page): after the refused `commitAndPush`, `createBranch({ ...f.args, branch: 'team-plugins/x' })` (`f.args`'
   message goes unused: the commit is already made) -> `kind: 'created'`, `carried: true`, `from: 'main'`,
   `pullRequest` deepEqual `{ url: 'https://git.example.test/o/r/pull/new/team-plugins/x', target: null }`; the
   origin's `team-plugins/x` equals the clone's `HEAD`; the clone's branch is `team-plugins/x`, `@{u}` resolves to
   `refs/remotes/origin/team-plugins/x` (`git rev-parse --symbolic-full-name @{u}`), and
   `git rev-list --count @{u}..HEAD` is `0`.
2. **createBranch reports a refused new branch** (port, same hook): uncommitted `g.md`, `message: 'mine'` ->
   `step: 'push'`, `reason: 'pushRejected'`, actions `['pushToBranch', 'showLog']`, message includes
   `the server refused the new branch team-plugins/y`; the clone is still on `main` and its commit `mine` is there
   (`git log -1 --format=%s` = `mine`).
3. **Leak test** (existing "a push and a fetch that fail never leak…"): replace both `pushToBranch` calls by one
   `createBranch({ ...common, run: failing(['push']), branch: 'team-plugins/leak' })` -> `step: 'push'`; keep the
   secret checks over all results and the log.
4. **createBranch carries the changes out of a conflict**: as the old "gets out of a conflict" up to the `conflict`
   sync; `createBranch({ ...f.args, message: 'mine', branch: 'team-plugins/t1', repoUrl: url })` -> `created`,
   `carried: true`; origin `team-plugins/t1` log subject `mine`, first line of `f.md` there `mine`; the clone's status
   is empty, its branch `team-plugins/t1`, `HEAD` equals `@{u}`; then
   `sync.syncManaged({ ...f.sargs, branch: 'team-plugins/t1' })` -> `kind: 'upToDate'`.
5. **createBranch keeps edits saved during the push**: uncommitted `g.md` edit; `run = writeAfterPush(f, () => {...})`
   where the callback writes `f.md` (a new line 1), writes a new file `new.md`, writes `staged.md` and stages it
   (`git add staged.md` with the helpers' `git`); `createBranch({ ...f.args, run, message: 'mine', branch: 'wip/keep', repoUrl: url })`
   -> `created`; clone branch `wip/keep`; in the clone `git diff --name-only` is `f.md`, `git diff --cached --name-only`
   is `staged.md`, `git ls-files --others --exclude-standard` is `new.md` (the helpers' `git` trims its output: don't
   compare `status --porcelain` lines that start with a space); origin `wip/keep:f.md` is the old `f.md` (the edit
   isn't in the push).
6. **createBranch keeps the tip of a local branch that has the new name**: in the clone `git checkout -b wip/x`,
   commit a file `side.md` (with `OPTS`), `git checkout main`; uncommitted `g.md` edit;
   `createBranch({ ...f.args, branch: 'wip/x', repoUrl: url })` -> `created`;
   `refs/team-plugins/old/wip%2Fx` equals the side commit; the clone's `wip/x` equals the origin's `wip/x` (the pushed
   commit, whose parent is the old `main`, not the side commit).
7. **createBranch pushes unpushed commits without a new commit**: commit `g.md` in the clone (with `OPTS`), no
   uncommitted file; `createBranch({ ...f.args, message: '', branch: 'wip/ahead', repoUrl: url })` -> `created`,
   `carried: true`, `head` equals that commit (no extra commit).
8. **createBranch refuses a detached HEAD**: `git checkout -q --detach` in the clone, uncommitted `g.md` edit ->
   `{ kind: 'error', step: 'from', message: 'the managed clone is on no branch (a detached HEAD): sync it first, then create the branch' }`;
   no `refs/heads/wip` on the origin; `g.md` still modified.
9. **createBranch needs a message for uncommitted files**: uncommitted `g.md`, `message: '  '` ->
   `{ kind: 'error', step: 'commit', message: 'new local changes appeared in the managed clone: try again to give them a commit message' }`;
   nothing committed (`git rev-list --count @{u}..HEAD` = `0`), nothing on the origin.
10. **createBranch with local changes never moves an existing branch**: origin branch `stable` at the first commit
    (as the existing test makes it); uncommitted `g.md`, `message: 'mine'`, `branch: 'stable'` -> `reason: 'branchExists'`,
    the existing message; origin `stable` unchanged; the clone is on `main` with the commit `mine` (unpushed 1).
11. **A failed follow leaves the clone for the next sync**: a `run` that answers `{ code: 1, stdout: '', stderr: 'boom' }`
    to an argument list starting `['branch', '-M']` (else `f.run`); uncommitted `g.md`, `message: 'mine'`,
    `branch: 'wip/fail'` -> `created`, `followError` includes `boom`; the clone is still on `main`; origin has
    `wip/fail`; then `sync.syncManaged({ ...f.sargs, branch: 'wip/fail' })` -> `kind: 'switched'` and the clone is on
    `wip/fail`.
12. **Clean clone** (replaces "…changes nothing here"): `createBranch({ ...f.args, branch: 'wip/x', repoUrl: url })`
    deepEqual `{ kind: 'created', branch: 'wip/x', from: 'main', head: <origin main>, carried: false }`; the clone's
    only local branch is `wip/x` (`for-each-ref refs/heads/`), `@{u}` is `refs/remotes/origin/wip/x`,
    `refs/team-plugins/upstream` equals `head`.
13. Existing tests kept as they are: "never moves an existing branch…" (clean), "refuses a clone that is not on the
    branch the user was told, or on no branch" (clean: both its messages stay, the from-check runs before the detached
    check), "reports an invalid name, a branch with no remote branch and a refused push", "starts from the last fetched
    tip…" (add `assert.equal(r.carried, false)`), "a second Commit and push after a squash merge…".
14. "a failing status is an error, not "nothing"": replace the `pushToBranch` call by `createBranch({ ...f.args, run, branch: 'dev/mine' })`
    -> `step: 'status'`, message matching `/git status/`.
15. Delete "pushToBranch refuses bad or taken branch names and has nothing to push on a clean clone" (bad names: test
    13's invalid name; taken names: test 10 and the clean one).

`test/remote.test.js`: in "http: a push refused by a server rule" replace `pushToBranch({ ...push, branch: 'live/x' })`
by `createBranch({ ...push, branch: 'live/x' })` -> `kind: 'created'`, `carried: true`; in "http: a push denied by a
read-only server" `createBranch({ ...push, branch: 'live/y' })` -> `kind: 'error'`, `reason: 'denied'`, actions
`['showLog']`. Fix the import.

`test/remoteErrors.test.js`: lines 132 and 191 -> the new `pushRejected` text.

`test/treeModel.test.js`: `buildChangesNode({ files: [{ path: 'a.md', status: 'modified' }], ahead: 0 }, 'k')` ->
tooltip starts `Changes in the managed clone on this machine only:` and includes `Push to a new branch…`; with
`'gnosis'` as third argument -> starts `Changes in the managed clone on gnosis only:`.

Live scenarios (`node scripts/live-test.js <name>`):
- `test/live/pull-request.live.js`:
  - step "a refused Commit and push…": the branch prompt regex becomes `/^New branch for your local changes to/`; the
    opened message `startsWith('Pushed your changes to branch live/pr and opened the page to propose them as a pull request.')`
    still holds; also assert the message includes `now follows live/pr in every Cursor window`. After "check the team
    repository": wait until the user-level `teamPlugins.repositories` equals `[{ url: <bare>, branch: 'live/pr' }]`
    (read it as `branches.live.js` does) and the clone's branch is `live/pr`.
  - step "Push to a branch offers the page…" (rename the step "Push to a new branch offers the page, without opening
    it"): prompt regex `/^New branch for your local changes to/`; message regex
    `/^Pushed your changes to branch live\/pr2: /`; assert it includes
    `Open a pull request to have them reviewed and merged, or merge it in your own clone:` and
    `now follows it in every Cursor window`; buttons unchanged; the page still opens on the button; then the setting's
    branch is `live/pr2` and the clone is on `live/pr2`.
- `test/live/checks.live.js`: the branch prompt regex `/^Branch to push/` -> `/^New branch for/`. After "push to a
  branch anyway…" the repository follows `live-check`: wait for the clone on `live-check` (`rev-parse --abbrev-ref HEAD`
  in the clone) before the next step; the step "commit and push anyway…" then lands on `live-check`: assert
  `log -1 --format=%s refs/heads/live-check` = `Live check override commit` instead of `main`. Rename that step's
  title "push to a new branch anyway after the check fails".
- `test/live/branches.live.js`:
  - `answer(pick, input, message)` also answers `showInputBox` prompts matching `/^Commit message for your changes to/`
    with `message` (when given).
  - Step "a clone with local changes refuses…" becomes "a clone with local changes refuses to switch": keep the
    `main` pick and its assertions with buttons `['Push to a new branch…', 'Show changes']`; delete the `CREATE` /
    `live/dirty` part (old lines 86-91); keep the restore and the wait.
  - New step after "Create new branch creates it on the server, then follows it": **"Create new branch carries local
    changes"**: append a line to `skill`; wait for the Local changes node; `answer(CREATE, 'live/carry', 'Carried')`;
    run `switchBranch`; then: the bare `refs/heads/live/carry` log subject is `Carried` and its parent
    (`live/carry^`) equals the bare `live/new`; an information message starts
    `Pushed your changes to branch live/carry: ` and includes `now follows it in every Cursor window`; the setting is
    `[{ url: bare, branch: 'live/carry' }]`; the clone is on `live/carry`; the Local changes node goes;
    `await t.idle()`.
  - Last step "a branch deleted on the server…": use `live/carry` instead of `live/new` everywhere (the commit pushed
    to `origin live/carry`, the bare branch deleted, the error text `branch live/carry not found`, and the kept ref
    `refs/team-plugins/old/live%2Fcarry`).
  - Update the file's header comment (a clone with local changes refuses to switch; Create new branch carries them).

## Keep in step

- `README.md`:
  - line 18: `**Commit and push** or **Push to a new branch…** and open a pull request.`
  - line 82 (table): `**Push to a new branch…** + PR` instead of `**Push to a branch** + PR`.
  - "Improving a team skill": after "appear under **Local changes** …" add: `They stay on this machine (the remote host
    in a Remote-SSH window) until you push them.` Replace the **Push to a branch** bullet with: `**Push to a new
    branch…** commits your local changes (an agent's edits and new files included), pushes them to a new branch and
    keeps the repository on it: every Cursor window, local or Remote-SSH, then follows that branch, so you can go on
    there and push more with **Commit and push**. It offers **Open pull request** (GitHub, GitLab, Azure DevOps, or any
    server that prints a PR URL). **Switch branch…** takes you back to the team's default branch.`
  - "updates pause until you push to a branch or discard" -> "until you push to a new branch or discard".
  - "Following another branch": `**Create new branch…** creates one on the server from the branch you follow` ->
    `… from the branch you follow, with your local changes if you have any (the same as **Push to a new branch…**)`;
    `With local changes, push or discard them first: the switch is refused until then.` -> `With local changes, a switch
    to an existing branch is refused until you push or discard them.`
  - Troubleshooting "The server refused the push": `use **Open a pull request** (pushes to a new branch and follows
    it)`.
  - Known limitations "No three-way merge": `resolved by pushing to a new branch or discarding`.
- `docs/development.md`:
  - the **Switch branch…** paragraph (around line 142-153): Create with local changes now carries them (one
    `createBranch`, see below); remove "With local changes it is refused for now (carrying them over: request 41)".
  - replace the "Push to a branch commits, pushes, then runs `git reset --keep @{u}`…" paragraph (272-281) with:
    **Push to a new branch…** and **Create new branch…** are one flow (`newBranchFlow`) and one lib function
    (`createBranch`): with local changes (`blockingChanges`) it commits them when needed and pushes that commit, else
    the followed branch's remote tip, both with `--force-with-lease=refs/heads/<new>:` and the commit's hash as
    source; only after the push it renames the local branch (`git branch -M`) and sets its upstream to
    `origin/<new>`, so the working tree, index and untracked files are untouched (edits saved during the push stay
    local changes on the new branch); a local branch that already had the name is kept as
    `refs/team-plugins/old/<name>` first; a failed rename is logged (`followError`) and the sync after the settings
    write switches the clone instead. The setting is written after the push; the two cases of Not handled (another
    window syncing between the push and the write; a failed write). The partial copies need nothing: no file changes.
  - "Push to a branch returns the page…" -> "Push to a new branch returns the page…", target = the branch the clone
    was on; "A refused Commit and push offers **Open a pull request** (Push to a new branch, then the page opens at
    once)".
  - line 644: `**Push to a branch**` -> `**Push to a new branch…**`.
  - line 800: drop ", and an edit made while the `git reset --keep` of Push to a branch runs is not covered".
- `docs/code-shape.md` line 39: replace the `reset --keep` bullet with: the clone follows a branch it just pushed by
  renaming its local branch (`git branch -M`, then `branch.<name>.merge`), not by a checkout or a reset: editors and
  agents write to the clone during the push, and a rename touches no file, staged change or untracked file; `-M`
  overwrites a local branch of that name, so its tip is kept under `refs/team-plugins/old/` first; the push source is
  the commit's hash, never `HEAD` (git 2.47 probe, 2026-12-06, facts 1-3).
- `AGENTS.md` layout: `contribute` exports without `pushToBranch`; `sync` gains `oldBranchRef`. Keep it under 24,000
  bytes.
- `test/manual-remote-checks.md` case 4: expected buttons **Open a pull request** and **Show log**; Fix:
  `**Open a pull request**: the branch is pushed, the repository follows it (the setting gains its branch) and the
  page opens.`; Restore: `unprotect main; **Switch branch…** back to the default branch; delete the pushed branch.`
- `package.json`: the title of E/F. No version change.

## Commands

```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js pull-request checks branches
node scripts/live-test.js
```

(`scripts/live-test.js` may be run without asking: isolated profile, nothing installed.)

## Hand checks

Run alone by the user in step 7, in their own Cursor with the installed build (template
`.claude/hand-check-template.md`). They cover only the look (the menu title and the tooltip come from `package.json`
and the tree, which the live scenarios don't show); the scenarios check the behaviour. A Remote-SSH window following
the branch is not covered: no repository URL both machines reach (request 40 plan, fact 8), and the path that switches
a remote window's clone (`switchInPlace` after the settings change) is unchanged here.

Setup (done before the user starts):
- Package and install the build in the user's Cursor (`python scripts/live_check.py install`), `settings backup`.
- Fixture: `node scripts/make-test-repo.js <scratchpad>/team-plugins.git`; `teamPlugins.repositories` set to that path
  alone, `teamPlugins.enabled` `["team-test:review"]`.

**Ready for you**: in Cursor press `Ctrl+Shift+P`, run `Developer: Reload Window`, then open the Team Plugins view and
wait for the `team-test` row to read `up to date`.

**Ping me**: send `ready for test 1`. Then I set a git identity in the managed clone's own `.git/config` and append a
line to `review/skills/code-review/SKILL.md` there (the clone only exists after the reload).

Test 1: Local changes and Push to a new branch
1. Expand the `team-test` row and hover the `Local changes` row under it.
2. Right-click `Local changes`.
3. Pick `Push to a new branch…`.
4. Replace the proposed name with `hand/push`.
5. Press `Enter`.
6. Type `Hand push` as the commit message and press `Enter`.

Expected:
- 👁 The tooltip says the changes are in the managed clone on this machine only, until you push them, and names
  `Commit and push` and `Push to a new branch…`.
- 👁 The menu shows `Push to a new branch…` (no `Push local changes to a branch`).
- 👁 The name box says the local changes are pushed to the new branch and every Cursor window, local or Remote-SSH,
  then follows it.
- 👁 A notification: `Pushed your changes to branch hand/push: team-test now follows it in every Cursor window. …`
  with `Copy merge commands`.
- 👁 The `Local changes` row goes and the `team-test` row reads `hand/push · up to date`.
- 📋 The fixture has `refs/heads/hand/push` with the commit `Hand push`; `teamPlugins.repositories` holds
  `{ "url": "<fixture>", "branch": "hand/push" }`; the clone is on `hand/push` with an empty `git status`.

Cleanup: `settings diff` (only `teamPlugins.repositories` and `teamPlugins.enabled`), `settings restore`,
`settings diff` (no difference), the fixture removed. The installed build stays.

## Changes after review

- Own review: new test "createBranch carries the changes of a clone a blocked switch left on another branch" (the
  from-check is skipped with local changes).
- Antigravity review (gemini-4-neon-medium), round 1:
  1. Fixed: the follow order. The upstream is now set on the current branch (`branch.<current>.remote/merge`) before
     `git branch -m`, which carries it along. Set after, a failed `git config` left a branch named like the new one
     still tracking the old one: the sync never repairs it (names match) and Commit and push would push to the old
     branch. A local branch already named like the new one is kept as an old ref and **deleted** (`branch -D`), then
     the rename uses `-m`: `branch -M` over it merges its config into the renamed branch's (two `merge` values; git
     2.47 scratch repository). Tests: "a failed follow (…)" for each of the three steps.
  2. Fixed: `rev-parse --verify HEAD` checked before a carry push (an empty source would be the deletion refspec
     `:refs/heads/<new>`); error step `commit`.
  3. Declined: an unpushed commit on another local branch makes `createBranch` carry and push `HEAD` only. Only
     hand-made branches can hold one (a switch deletes the others); nothing is lost (it keeps blocking the switch).
  4. Fixed: `pushToBranchCommand` given a managed repository (a button, the Local changes menu) goes straight to
     `newBranchFlow`, which reads the changes itself: a clean clone (another name after a refused Create new branch)
     or unpushed commits whose upstream was pruned no longer read as "Nothing to push". Live step in
     `test/live/branches.live.js`. The sync's "has local changes" message says "push them to a new branch".
  5. Fixed: tests for a new branch named like the current one, files and unpushed commits together, and a known host's
     pull request page (`target: 'main'`).
  6. and 7. Fixed: docs/code-shape.md (the Create new branch push bullet, the follow order) and docs/development.md
     (detached `HEAD` refused in both modes; the follow order; the command given a repository).

## Don't

- No commit, no push, no branch change. Don't edit `.requests/41-push-to-new-branch.md` or this plan.
- Don't change files outside those named here without reporting it (tests named in Impact included).
- Don't run `cursor --install-extension` or launch the user's Cursor; `scripts/live-test.js` is fine.
- No dependency, no TypeScript, no bundler; nothing under `lib/` requires `vscode`.
- Edit with the Edit tool, not `sed -i` (CRLF working copies).
- `extension.js` splits some dialog calls over two lines (`ui` then `.showErrorMessage(`): search with a multiline
  pattern (`ui\s*\.\s*show`, `vscode\.window\s*\.\s*show`) when changing or counting call sites.
- Don't touch `projectRepoEntry` or `inviteTarget` (request 42), nor the merge of the default branch (43).
- Never push `HEAD` by name in `createBranch` (push the hash read after the commit), and never rename the local branch
  before the push succeeded.
- Don't weaken an existing assertion to make a test pass; a changed existing test needs the reason from Impact.
