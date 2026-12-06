# Plan 40: branch visibility, Switch branch and Create new branch

## Context

- Repository: cursor-team-plugins (plain JavaScript, CommonJS, no dependency, no build). Read `AGENTS.md` and
  `docs/code-shape.md` first.
- Request: `.requests/40-switch-and-create-branch.md` (with its "Decisions at design" section). Branch:
  `request/40-switch-and-create-branch` (already checked out). Version stays 1.0.6 (`package.json`): the version is
  bumped at release, not here.
- Files and functions involved (lines as of the branch start):
  - `lib/sync.js`: `writeState` (383), `syncManaged` (402), `checkRemote` (597-618), `switchInPlace` (620-665),
    `syncLocked` (667-822), exports (847).
  - `lib/contribute.js`: `defaultBranchName` (9), `upstream` (39), `pushToBranch` (125), exports (239).
  - `lib/repos.js`: `parseRepositories` (160), exports.
  - `lib/remoteErrors.js`: `describeRemote` case `branchNotFound` (166-170).
  - `lib/treeModel.js`: `buildRepoNode` (441-497).
  - `extension.js`: `stateOf` (162), `syncRepo` (451-525), `ACTIONS` (528-548), `remoteMachine` (555),
    `showRemoteError` (559), `readStateFile` (2361), `globalList` / `addRepositoryEntry` (2495-2510), the tree's
    `buildRepoNode` call (2028), command registrations (around 4627), `pushToBranchCommand` (5120, for the prompt
    style), `testTree` (5331).
  - `package.json`: `contributes.commands` (around 263), `contributes.menus` `view/item/context` (around 518-531).

## Measured facts (don't measure them again)

Git 2.47.0.windows.1, scratch repositories, 2026-12-06:

1. `git ls-remote --symref -- <url> HEAD 'refs/heads/*'` (the pattern passed as one argument, no shell) prints
   `ref: refs/heads/main\tHEAD`, `<hash>\tHEAD`, then `<hash>\trefs/heads/<name>` per branch, and no tags. With
   `--heads` the `ref: ... HEAD` line is missing: don't use `--heads` here.
2. `git push --force-with-lease=refs/heads/<new>: origin <src>:refs/heads/<new>` (empty expected value after the
   colon) creates the branch when it is absent (`* [new branch]`, exit 0). When the branch exists on the server, even
   one the push would fast-forward, it exits 1 with `! [rejected]        <src> -> <new> (stale info)` and changes
   nothing.
3. `git check-ref-format --branch <name>`, run in a clone: `wip/x`, `Wip`, `ü-é`, `origin/main`, `refs/heads/x`, `@`
   exit 0 and print the name; `-x`, `HEAD`, `a..b`, `a b`, `a.lock`, `feat/`, `x~1` exit 128; `@{-1}` exits 0 and
   prints **another branch's name** (the previously checked-out branch). So a name is valid only when the exit code
   is 0 **and** stdout equals the name.
4. After a push of commit C to `wip`, `git update-ref refs/team-plugins/upstream @{u}`, a squash merge of `wip` into
   `main` on the server, deletion of `wip` there and `git fetch --prune origin` in the clone: `origin/wip` is gone,
   `refs/team-plugins/upstream` is kept (fetch --prune only prunes `refs/remotes/origin/*`), and
   `git rev-list --count --branches --not --remotes` gives 1 while
   `git rev-list --count --branches --not --remotes --glob=refs/team-plugins/*` gives 0. A new local commit on top
   makes the second count 1. `git rev-parse @{u}` then fails ("ambiguous argument").
5. A push (`git push origin HEAD:refs/heads/wip`) updates `refs/remotes/origin/wip` in the pushing clone: right after
   it the unpushed count is 0.
6. In the live runner, `t.find(id)` returns `description` and `tooltip` too (`testTree`, extension.js 5331); the `ui`
   seam's `showInputBox` never runs `validateInput` (the responder's answer is returned as is), so every input is
   validated again after the box closes.
7. From the notes, not checked again: `teamPlugins.repositories` is application scope, one value for every window
   (local and Remote-SSH); a change fires `onDidChangeConfiguration` in each window, whose handler
   (extension.js 5546-5565) syncs every repository with `check` for a changed URL or branch. So writing the setting
   is enough to make this window (and the others) sync: no explicit sync call.
8. A Linux Remote-SSH host can't reach a fixture repository on this machine, and the host `gnosis` has no SSH server
   reachable from itself (port 22 refused): no shared fixture URL for a two-machine hand check (2026-12-06).

## Design

### A. `lib/sync.js`

1. **`checkRemote`**: unchanged arguments. Its `branchNotFound` result also carries `defaultBranch` (the server
   answered). Reachable result unchanged (`{ kind: 'reachable', defaultBranch, empty }`).
2. **New `listRemoteBranches({ run, cwd, repoUrl, idleMs = NETWORK_IDLE_MS })`**: runs
   `['ls-remote', '--symref', '--', repoUrl, 'HEAD', 'refs/heads/*']` (`run(args, cwd, 0, { idleMs })`, like
   `checkRemote`). Failure: `redacted(remoteResult(r, { url: repoUrl, op: 'read' }, \`cannot reach ${repoUrl}: ${r.stderr}\`))`.
   Success: `{ kind: 'reachable', defaultBranch, branches }`: `defaultBranch` parsed as in `checkRemote`;
   `branches` = the names after `\trefs/heads/` on each line, sorted with `<` / `>` (byte order, as elsewhere), once
   each. An empty repository gives `{ kind: 'reachable', defaultBranch: '', branches: [] }`.
3. **New `rememberUpstream(git, repo)`** (internal helper, exported for tests): `rev-parse --verify --quiet @{u}`;
   on exit 0 with a non-empty stdout, `update-ref refs/team-plugins/upstream <that hash>`. Any failure is ignored (no
   upstream yet, empty repository). Returns nothing.
4. **New `blockingChanges({ run, repo })`**: calls `rememberUpstream(run, repo)` first, then
   `status --porcelain` and `rev-list --count --branches --not --remotes --glob=refs/team-plugins/*` (the existing
   arguments of `syncLocked`, lines 739-750). Returns `{ files, unpushed }` (numbers: non-empty lines of the status,
   the count). A failing git command throws `Error(redactUrls(\`git ${args.join(' ')} failed: ${r.stderr}\`))`, never
   reads as clean. `syncLocked`'s mismatch branch uses it (keeping its `cannot(...)` wording: catch and return
   `{ kind: 'error', message: \`cannot check the managed clone: ${err.message}\` }`).
5. **`syncLocked({ run, managedRepo, repoUrl, branch, log, idleMs, machine = '' })`**:
   1. `removeLeftovers` as today.
   2. When the clone exists and `remote get-url origin` succeeded: `rememberUpstream(git, managedRepo)`.
   3. **Always** `checkRemote({ run: git, cwd, repoUrl, branch, idleMs })` (cwd: `managedRepo` when it exists, else
      its parent, created first with `mkdirSync(..., { recursive: true })` as `clone` does), **before** the clone
      too. Not reachable (offline, `branchNotFound`, any error): return that result. Then
      `defaultBranch = check.defaultBranch`, and `desired = branch || defaultBranch` (replaces lines 720-729).
   4. Every result `syncLocked` returns after a reachable check carries `defaultBranch` (cloned, switched, upToDate,
      updated, conflict, and the errors after it). Simplest: wrap the rest in an inner function and add
      `defaultBranch` to its result when the result has none.
   5. The "has local changes" error (line 751-756) becomes:
      `{ kind: 'error', reason: 'localChanges', message: \`the managed clone on ${machine || 'this machine'} follows ${remote.stdout} (${current}) and has local changes, so it can't switch to ${desired || 'the default branch'}: push them to a branch or discard them first\` }`.
      The message stays redacted by `syncManaged` as today.
   6. The fallback `branchNotFound` after the fetch (lines 773-784) stays: the branch can go between the check and the
      fetch.
6. **`switchInPlace`**: before `branch -D <b>` of each other local branch, keep its tip:
   `rev-parse --verify refs/heads/<b>` then `update-ref refs/team-plugins/old/<b> <hash>` (a failure of either returns
   `failed(r)` like the other steps: never delete a branch whose tip wasn't kept), then `branch -D`, then
   `log(\`deleted local branch ${b} of the managed clone (was ${hash}, kept as refs/team-plugins/old/${b})\`)`.
   `switchInPlace` receives `log` from `syncLocked` (add the parameter). The tip of a branch name that already has an
   old ref is overwritten (the last one wins).
7. **`writeState(stateFile, result)`**: before writing, read the previous file (ignore any read/parse error); when
   `result.defaultBranch` is missing or empty and the previous record has a non-empty string `defaultBranch`, write
   it too. Returns the record it wrote (`{ ...result, defaultBranch?, at }`), or that record even when the write
   failed (the state file is informative only). `syncManaged` returns `writeState`'s record (so this window's
   `lastResult` has the kept default branch); `busy` results are still returned as they are, unwritten. `syncManaged`
   takes and passes `machine` (default `''`).

### B. `lib/contribute.js`

1. **New `branchNameError({ run, cwd, name })`** (async): `''` or whitespace-only -> `'Enter a branch name'`;
   `run(['check-ref-format', '--branch', name], cwd)`: exit 0 and `stdout === name` -> `null`, else
   `` `${name} is not a valid branch name` ``. (`pushToBranch` keeps its own check: request 41 merges them.)
2. **New `createBranch({ run, repo, branch, lockFile, repoUrl, log = () => {} })`**, under
   `withLock({ lockFile, repo, log }, ...)` with `git = logged(run, log)`, result `redacted(...)`:
   1. `branchNameError` -> `{ kind: 'error', step: 'branch', message }`.
   2. `blockingChanges({ run: git, repo })` (a throw -> `{ kind: 'error', step: 'status', message: err.message }`);
      `files > 0 || unpushed > 0` -> `{ kind: 'localChanges', files, unpushed }` and nothing else happens (request
      41 replaces this branch).
   3. `rev-parse --abbrev-ref HEAD` -> `current`; `rev-parse --verify --quiet refs/remotes/origin/<current>` must
      succeed, else `{ kind: 'error', step: 'upstream', message: \`the managed clone has no remote branch ${current} to start from: sync it first\` }`.
   4. `git push --progress origin --force-with-lease=refs/heads/<branch>: refs/remotes/origin/<current>:refs/heads/<branch>`
      (`run(args, repo, 0, { idleMs: NETWORK_IDLE_MS })`). Failure whose stderr matches `/\(stale info\)/` ->
      `{ kind: 'error', step: 'push', reason: 'branchExists', message: \`branch ${branch} already exists on ${url}: pick it in Switch branch, or choose another name\` }`
      (`url = repoUrl || 'the team repository'`). Other failures:
      `{ ...remoteResult(push, { url, branch, op: 'branch' }, \`git push failed: ${push.stderr}\`), kind: 'error', step: 'push' }`.
   5. Success: `{ kind: 'created', branch, from: current, head: <hash of refs/remotes/origin/<current>> }`. No state
      write (the sync that follows the settings change writes it).
   Export both.

### C. `lib/repos.js`

1. **New `followsDefault(branch, defaultBranch)`**: `true` when `branch` is empty, or when `defaultBranch` is a
   non-empty string equal to `branch`; else `false` (default never recorded and a branch set: non-default). Request
   42 reuses it.
2. **New `withBranch(value, normalized, branch, platform = process.platform)`**: `value` is the raw user-level list
   (`globalList(config, 'repositories')`); returns a new array where the **first** entry whose URL normalises
   (`normalizeUrl(url, platform)`) to `normalized` is replaced, other entries kept as they are (same objects,
   unknown keys kept). Replacement: `branch` non-empty -> an object `{ ...entry, url: <entry's url>, branch }` (a
   string entry becomes `{ url: <the string, trimmed>, branch }`); `branch` empty -> a string entry stays as it is, an
   object entry loses its `branch` key (`{ url }` and any other keys). Returns `null` when no entry matches (entries
   that aren't strings or objects with a string `url` never match).

### D. `lib/remoteErrors.js`

`describeRemote('branchNotFound', { url, branch })`:
- message: `` `branch ${B} not found on ${url}: deleted after a merge, or misspelt. Switch to the default branch, or check its branch in teamPlugins.repositories.` `` (`B` as the other cases build it);
- actions: `['switchToDefault', 'repositories']` when `branch` is non-empty, else `['repositories']`.

### E. `lib/treeModel.js` `buildRepoNode`

For a managed repository (`desc.kind === 'managed'`), with `defaultBranch = s.defaultBranch || ''`:
- The first tooltip line becomes `Repository: ${desc.source}` (no parenthesis), followed by a branch line:
  - `desc.branch` empty, default known: `Branch: ${defaultBranch} (team's default branch)`;
  - `desc.branch` empty, default unknown: `Branch: team's default branch`;
  - `desc.branch` set and `followsDefault`: `Branch: ${desc.branch} (team's default branch)`;
  - `desc.branch` set, not default, default known: `Branch: ${desc.branch} (team's default branch: ${defaultBranch})`;
  - `desc.branch` set, default unknown: `Branch: ${desc.branch}`.
- When `!followsDefault(desc.branch, defaultBranch)`, `desc.branch` is the **first** part of the description
  (`stable · up to date`, `stable · error: ...`). Local and drafts rows unchanged.

### F. `extension.js`

1. **Default branch per repository**: `stateOf` gains `defaultBranch: undefined`. Helper
   `noteDefaultBranch(s, result)`: when `result && typeof result.defaultBranch === 'string' && result.defaultBranch`,
   set `s.defaultBranch`. Called in `syncRepo` after every assignment of `s.lastResult` (both the check path and
   `syncManaged`), and in `readStateFile`. The tree (`buildRepoNode` call, 2028) gets the state with the default
   branch filled lazily: before building, when `s.defaultBranch === undefined` for a managed repository, read the state
   file once (`readState(d.stateFile)`) and set `s.defaultBranch` to its `defaultBranch` or `''`.
2. **`syncRepo`** passes `machine: remoteMachine()` to `sync.syncManaged`.
3. **`ACTIONS.switchToDefault`**: label `Switch to default branch`, run: `setRepositoryBranch(d, '')`.
4. **New `setRepositoryBranch(d, branch)`** (async): `next = withBranch(globalList(cfg(), 'repositories'), d.normalized, branch)`;
   `null` -> `ui.showErrorMessage(\`Team plugins: ${d.url} is not in your user settings (teamPlugins.repositories): change its branch there.\`)`
   and return false; else `await cfg().update('repositories', next, vscode.ConfigurationTarget.Global)`, log
   `` `${labelOf(d)} now follows ${branch || 'the default branch'} (teamPlugins.repositories)` `` and return true. The
   settings change event syncs every window (fact 7).
5. **New command `teamPlugins.switchBranch`** (`switchBranchCommand(arg)`), registered next to
   `teamPlugins.removeRepository`:
   1. `d = await pickRepo(arg, { filter: isManaged, placeHolder: 'Repository whose branch to switch' })`; none ->
      return.
   2. `listRemoteBranches({ run: makeGit(gitPath()), cwd: storage, repoUrl: d.url })` inside
      `vscode.window.withProgress({ location: Notification, title: 'Team plugins: reading the branches…' }, ...)`.
      Not reachable -> `showRemoteError(result, d)` and return. No branch -> info
      `` `Team plugins: ${d.url} has no branch yet.` `` and return.
   3. `followed = d.branch || list.defaultBranch`. Quick pick items, in this order:
      - default: `{ label: list.defaultBranch, description: "team's default branch" + (followed === default ? ' · followed' : ''), target: '' }`;
      - every other branch: `{ label: name, description: name === followed ? 'followed' : '', target: name }`;
      - `{ label: '', kind: vscode.QuickPickItemKind.Separator }`;
      - `{ label: '$(add) Create new branch…', create: true }`.
      Options: `{ title: \`Switch branch: ${labelOf(d)}\`, placeHolder: 'Saved in your user settings: every Cursor window, local or Remote-SSH, follows this branch', ignoreFocusOut: true }`.
      Nothing picked -> return.
   4. Existing branch picked: `target === d.branch` (both `''` included) -> info
      `` `Team plugins: ${labelOf(d)} already follows ${picked.label}.` `` and return. Otherwise, when the clone
      exists (`fs.existsSync(path.join(d.dir, '.git'))`): `blockingChanges` under the repository lock
      (`sync.withLock({ lockFile: d.lockFile, repo: d.dir, log }, ...)`; `busy` -> the usual "another Cursor window is
      syncing the team plugins: try again in a moment" info; a throw -> `ui.showErrorMessage(\`Team plugins (${labelOf(d)}): ${err.message}\`)`).
      Changes -> `warnLocalChanges(d, files, unpushed)` and return. Then `setRepositoryBranch(d, target)`.
   5. Create picked: `currentName = d.branch || list.defaultBranch`; input box:
      `{ prompt: \`New branch for ${labelOf(d)}, created on the server from ${currentName}. Every Cursor window, local or Remote-SSH, then follows it.\`, value: contribute.defaultBranchName(<git config user.name in d.dir>, new Date()), ignoreFocusOut: true, validateInput }`,
      where `validateInput(v)` returns `branchNameError(...)` (cwd `d.dir`) or, when `list.branches` includes
      `v.trim()`, `` `Branch ${v.trim()} already exists: pick it in the list instead` ``. Cancelled -> return. After
      the box (fact 6) run the same two checks on the trimmed value; a failure ->
      `ui.showErrorMessage(\`Team plugins: ${message}\`)` and return.
      Then `contribute.createBranch(...)` through `enqueue` and a progress notification
      `Team plugins: creating branch <name>…` (as `pushToBranchCommand` does). Results:
      - `created` -> `setRepositoryBranch(d, name)`; when true, info
        `` `Team plugins: created branch ${name} from ${result.from}. ${labelOf(d)} now follows it in every Cursor window.` ``;
      - `localChanges` -> `warnLocalChanges(d, result.files, result.unpushed)`;
      - `error` with `actions` (classified) -> `showRemoteError(result, d)`; other `error` ->
        `ui.showErrorMessage(\`Team plugins (${labelOf(d)}): ${result.message}\`)`.
6. **New `warnLocalChanges(d, files, unpushed)`**: warning
   `` `Team plugins: the managed clone of ${labelOf(d)} on ${remoteMachine() || 'this machine'} has local changes (${files} uncommitted file(s), ${unpushed} unpushed commit(s)): switching now would leave it blocked. Push them to a branch or discard them first.` ``
   with buttons `Push to a branch` (-> `teamPlugins.pushToBranch` with `{ repo: d.key }`) and `Show changes`
   (-> `VIEW_COMMAND`). Handle the promise like `notifyAfterSync` does (fire and forget, log a failed action).
7. **`package.json`**: command `{ "command": "teamPlugins.switchBranch", "title": "Switch branch…", "category": "Team Plugins", "icon": "$(git-branch)" }`;
   menu `view/item/context`: `{ "command": "teamPlugins.switchBranch", "when": "view == teamPlugins.plugins && viewItem == repo.managed", "group": "1_repo@0" }`.
   Leave the palette entry visible (the command picks a repository itself). Check whether `package.json` has
   `commandPalette` `when` rules for repository commands and follow them.

## Impact

- `syncLocked` callers: `syncManaged` only. Every sync now runs one `ls-remote` before the fetch (and before a
  clone); unit tests with a fake `run` (`test/sync.test.js`) and the remote tests (`test/remote.test.js`, fake ssh and
  `git http-backend`) that count or script git calls must accept the extra `ls-remote` (add it to the fakes; don't
  weaken what they check).
- Tests that assert `refsOf(clone, 'refs/team-plugins') === ''` (test/sync.test.js 135, 203, 761) now see
  `refs/team-plugins/upstream`: assert instead that `refs/team-plugins/switch` is absent (the reason those checks
  exist: an interrupted switch's ref is gone).
- Tests matching `/has local changes/` (test/sync.test.js 233, 280, 1164) still match; add the machine assertions in
  one of them.
- `describeRemote('branchNotFound')` test (test/remoteErrors.test.js 202-207): new message and actions.
- `syncRepo`'s check path calls `checkRemote` and `syncManaged` calls it again on a settings change: two `ls-remote`
  then. Accepted (not handled).
- `contribute.commitAndPush` / `pushToBranch` write `{ kind: 'upToDate', head }`: `writeState` now keeps the default
  branch there too; nothing to change in them.
- `recentlySynced` reads `kind` and `at` only: unaffected.
- `readStateFile` sets `lastResult` to the record (now with `defaultBranch`): unaffected otherwise.
- The tooltip's first line changes for managed repositories: update the `treeModel` tests that assert it.
- `lib/repos.js` `projectRepoEntry` and `lib/invite.js` `inviteTarget` still copy `desc.branch`: request 42, not here.

## Not handled

- Carrying local changes into **Create new branch…** (request 41): refused for now (documented in the README's
  Switch branch text: "with local changes, push or discard them first").
- Project settings and invite links on a non-default branch (42), merging the default branch in and opening a pull
  request from the row (43).
- Two `ls-remote` calls after a settings change (above).
- Recovering a kept old branch from the extension: `refs/team-plugins/old/<branch>` is for a hand recovery
  (`git branch <name> refs/team-plugins/old/<name>` in the clone), named in `docs/development.md`.
- Upstream tips pruned before this version, or by a hand `git fetch --prune` before a sync saved them: their pushed
  commits still block a switch once (docs/development.md).

## Tests

All with local bare repositories (`test/helpers.js`), `node:test`, as the existing files do.

`test/sync.test.js`:
1. `listRemoteBranches` on an origin with `main` (default) and `stable` and a tag `v1` -> `{ kind: 'reachable', defaultBranch: 'main', branches: ['main', 'stable'] }`;
   empty bare repository -> `{ kind: 'reachable', defaultBranch: '', branches: [] }`; missing repository ->
   `kind: 'error'`, `reason: 'notFound'`.
2. `checkRemote` with a missing branch -> `branchNotFound` result has `defaultBranch: 'main'`.
3. A sync with `branch: 'stable'` (clone already on stable, up to date) -> `upToDate` with `defaultBranch: 'main'`;
   the state file holds `defaultBranch: 'main'`.
4. First clone with `branch: 'stable'` -> `cloned`, `defaultBranch: 'main'`.
5. `writeState` keeps the default branch: write `{ kind: 'upToDate', head: 'a', defaultBranch: 'main' }`, then
   `{ kind: 'offline', message: 'x' }` -> the file and the returned record have `defaultBranch: 'main'`; then
   `{ kind: 'upToDate', head: 'b', defaultBranch: 'trunk' }` -> `trunk`. A broken previous file (`{`) -> written
   without `defaultBranch`, no throw.
6. `syncManaged` offline (an unreachable URL as the existing offline test does) after a successful sync -> the
   returned result has the earlier `defaultBranch`.
7. **Pushed commits don't block a switch** (fact 4, end to end): clone follows `wip`; commit C in the clone, push it
   to `wip` (helpers' git with an identity); sync (saves the upstream); on the origin side squash-merge `wip` into
   `main` and delete `wip`; sync with `branch: 'wip'` -> `branchNotFound`; sync with `branch: ''` -> `switched` to
   `main`; `refs/team-plugins/old/wip` points at C; the log has `deleted local branch wip`.
8. **Local commits after the pushed tip still block**: as 7, plus a local commit D after the push -> the sync with
   `branch: ''` returns `kind: 'error'`, `reason: 'localChanges'`, message contains `on this machine` and
   `so it can't switch to main`; the clone is still on `wip` with D.
9. `machine: 'gnosis'` in the same refusal -> message contains `the managed clone on gnosis follows`.
10. `blockingChanges`: clean clone -> `{ files: 0, unpushed: 0 }`; one modified and one untracked file -> `files: 2`;
    a failing git (fake run returning code 128 for `status`) -> throws.
11. A switch keeps the left branch's tip: clone on `stable`, switch to `main` -> `refs/team-plugins/old/stable` equals
    the old `stable` tip.
12. Interrupted switch still completes (existing tests): keep them passing with the new check.

`test/contribute.test.js`:
1. `branchNameError`: `''` -> `'Enter a branch name'`; `'a..b'` -> `'a..b is not a valid branch name'`;
   `'wip/x'` -> `null`; `'@{-1}'` in a clone that switched branches once -> `'@{-1} is not a valid branch name'`.
2. `createBranch` on a clean clone following `main` -> `{ kind: 'created', branch: 'wip/x', from: 'main', head: <origin main> }`;
   the origin has `refs/heads/wip/x` at that hash; the clone's `HEAD` is unchanged.
3. `createBranch` with an unpushed local commit -> `{ kind: 'localChanges', files: 0, unpushed: 1 }` and the origin
   has no new branch; with an uncommitted file -> `files: 1`.
4. `createBranch` to an existing branch that `main` would fast-forward (origin `stable` behind `main`) ->
   `reason: 'branchExists'`, message `branch stable already exists on <url>: pick it in Switch branch, or choose another name`;
   origin `stable` unchanged.
5. `createBranch` starts from the last fetched tip: a commit pushed to the origin's `main` by another clone after the
   last fetch -> the new branch is at the clone's `refs/remotes/origin/main`, not at the origin's new tip.

`test/repos.test.js`:
1. `followsDefault('', '')` true; `('', 'main')` true; `('main', 'main')` true; `('stable', 'main')` false;
   `('stable', '')` false.
2. `withBranch(['u1', { url: 'U2', branch: 'x', extra: 1 }], normalizeUrl('u2'), 'y')` (URLs that normalise equal)
   -> `['u1', { url: 'U2', branch: 'y', extra: 1 }]`; with `''` -> `['u1', { url: 'U2', extra: 1 }]`;
   `withBranch(['u1'], normalizeUrl('u1'), 'y')` -> `[{ url: 'u1', branch: 'y' }]`; `withBranch(['u1'], normalizeUrl('u1'), '')`
   -> `['u1']`; no match -> `null`; two entries with the same URL -> only the first changes; the input array is not
   mutated.

`test/remoteErrors.test.js`: the `branchNotFound` case with branch -> new message, actions
`['switchToDefault', 'repositories']`; without branch -> `['repositories']`.

`test/treeModel.test.js`: one case per tooltip line of E (five), and the description: `branch: 'stable'`,
`defaultBranch: 'main'`, `lastResult: { kind: 'upToDate' }` -> description `stable · up to date`; `branch: 'main'`
with default `main` -> `up to date`; `branch: 'stable'`, default unknown -> `stable · up to date`; local repository
-> no branch line.

`test/live/branches.live.js` (new scenario; follow `test/live/pull-request.live.js`):
- setup: `ctx.makeTestRepo(path.join(ctx.repos, 'team.git'))`, then a branch `stable` at `main` in the bare
  repository (`git --git-dir=<bare> branch stable main` with `child_process.execFileSync`); settings
  `teamPlugins.repositories: [bare]`, `teamPlugins.enabled: ['team-test:review']`.
- run, one `t.step` each:
  1. Wait for `review` registered; the repository row's tooltip contains `Branch: main (team's default branch)`, its
     description doesn't start with `main`.
  2. `teamPlugins.switchBranch` `{ repo: key }`, answering the quick pick `stable`: the recorded pick lists
     `['main', 'stable', '', '$(add) Create new branch…']` (or whatever `pickLabel` gives the separator: assert on the
     non-empty labels) and its placeHolder mentions `Remote-SSH`; the user-level `teamPlugins.repositories` becomes
     `[{ url: bare, branch: 'stable' }]`; wait until the clone's branch is `stable` and the row's description
     starts with `stable · ` and its tooltip contains `Branch: stable (team's default branch: main)`.
  3. Edit a skill file of the clone; wait for the Local changes node; `switchBranch` answering `main` -> a warning
     matching `/on this machine has local changes \(1 uncommitted file\(s\), 0 unpushed commit\(s\)\)/` with buttons
     `['Push to a branch', 'Show changes']`; the setting is unchanged. Same with `$(add) Create new branch…` (the
     input box answered `live/dirty`) -> the same warning, no `live/dirty` on the bare repository. Restore the file
     (`git checkout -- <file>` in the clone) and wait for the Local changes node to go.
  4. `switchBranch` -> `$(add) Create new branch…`, input `stable` -> an error message containing
     `Branch stable already exists`; setting unchanged.
  5. `switchBranch` -> `$(add) Create new branch…`, input `live/new` -> the bare repository has `refs/heads/live/new`
     at `stable`'s hash; info message starting `Team plugins: created branch live/new from stable.`; the setting's
     branch is `live/new`; wait for the clone on `live/new`.
  6. In the clone, commit a change (with `-c user.name=Live -c user.email=live@example.test`) and push it to
     `origin live/new`; then delete `live/new` in the bare repository; run `teamPlugins.syncNow`, answering the error
     message that contains `branch live/new not found` with `Switch to default branch` (assert its buttons start with
     `Switch to default branch`); the setting's entry has no branch; wait for the clone on `main`;
     `refs/team-plugins/old/live/new` exists in the clone and points at the pushed commit.

## Keep in step

- `README.md`: in the section about contributing/branches (near line 170) and the settings table (line 300): a short
  **Switch branch…** paragraph: on a managed repository's row; lists the server's branches (the team's default
  first), **Create new branch…** creates one on the server from the branch you follow; the choice is saved in your
  user settings (`teamPlugins.repositories`), so every Cursor window, local or Remote-SSH, follows it; with local
  changes, push or discard them first; the row shows the branch when it isn't the team's default; after a branch is
  deleted on the server (a merged pull request), the error offers **Switch to default branch**. Update the
  troubleshooting row "Branch not found" (line 327) to mention **Switch to default branch**, and the limit line 343
  only if it now reads wrong (it stays true: one branch per repository at a time).
- `docs/development.md`: near line 132 (state files): the state file records `defaultBranch` (kept by `writeState`
  across results without one); every sync starts with `checkRemote` (one `ls-remote`, also before a clone);
  `refs/team-plugins/upstream` (the last known upstream tip, saved at each sync start and by `blockingChanges`) and
  `refs/team-plugins/old/<branch>` (tips of local branches a switch deleted; hand recovery with
  `git branch <name> refs/team-plugins/old/<name>`); the Switch branch command and Create new branch (lease push from
  `refs/remotes/origin/<current>`, setting written after the push); the limits of Not handled.
- `docs/code-shape.md`: three bullets: why the upstream tip is kept under `refs/team-plugins/` (squash/rebase merges
  rewrite pushed commits and `fetch --prune` drops the remote branch; fact 4); why Create new branch pushes with
  `--force-with-lease=refs/heads/<new>:` from the remote-tracking ref (never `HEAD`, never fast-forwards an existing
  branch; fact 2); why branch names need `check-ref-format` output equal to the input (fact 3).
- `AGENTS.md` layout: add the new exports (`sync`: `listRemoteBranches`, `blockingChanges`, `rememberUpstream`;
  `contribute`: `branchNameError`, `createBranch`; `repos`: `followsDefault`, `withBranch`) and `branches.live.js`
  is not needed there (scenarios aren't listed one by one, except `outside.live.js`: leave as is). Keep the file
  under 24,000 bytes (13,347 now).
- `package.json`: the command and menu of F.7. No version change.

## Commands

```
node --check extension.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js branches
node scripts/live-test.js
```

(`scripts/live-test.js` may be run without asking: isolated profile, nothing installed.)

## Hand checks

Run alone by the user in step 7, in their own Cursor with the installed build (template
`.claude/hand-check-template.md`). They cover only the look; the live scenario checks the behaviour.

Setup (done before the user starts):
- Package and install the build in the user's Cursor (`python scripts/live_check.py install`), `settings backup`.
- Fixture: `node scripts/make-test-repo.js <scratchpad>/team-plugins.git`, plus a branch `stable` at `main` in it
  (`git --git-dir=<scratchpad>/team-plugins.git branch stable main`); `teamPlugins.repositories` set to that path
  alone, `teamPlugins.enabled` `["team-test:review"]`.

**Ready for you**: in Cursor press `Ctrl+Shift+P`, run `Developer: Reload Window`, then open the Team Plugins view.

Test 1: the picker and the row
1. Right-click the `team-test` repository row.
2. Pick `Switch branch…`.
3. Read the list, then pick `stable`.
4. Hover the `team-test` row.

Expected:
- 👁 The list shows `main` with "team's default branch · followed", then `stable`, a separator line, then
  `Create new branch…` with a plus icon; the hint text says the branch is saved in your user settings and followed by
  every Cursor window, local or Remote-SSH.
- 👁 After a moment the row reads `stable · up to date`.
- 👁 The tooltip has `Branch: stable (team's default branch: main)`.
- 📋 `teamPlugins.repositories` holds `{ "url": "<fixture>", "branch": "stable" }`; the clone is on `stable`.

Test 2: Create new branch
1. Right-click the `team-test` row.
2. Pick `Switch branch…`.
3. Pick `Create new branch…`.
4. Replace the proposed name with `hand/new`.
5. Press `Enter`.

Expected:
- 👁 The input box says the branch is created on the server from `stable` and that every Cursor window, local or
  Remote-SSH, then follows it; the proposed name looks like `team-plugins/<name>-<date>-<time>`.
- 👁 A notification: `created branch hand/new from stable. team-test now follows it in every Cursor window.`
- 👁 The row reads `hand/new · up to date`.
- 📋 The fixture has `refs/heads/hand/new` at `stable`'s commit; the setting's branch is `hand/new`.

**Ping me**: send `ready for test 3`. Then I delete `hand/new` in the fixture (it stands for a merged pull request
whose branch the server deleted; it can't be prepared earlier because test 2 creates it).

Test 3: a deleted branch
1. Click the `Sync now` icon in the Team Plugins view title.
2. In the error notification, click `Switch to default branch`.

Expected:
- 👁 The error says branch `hand/new` was not found (deleted after a merge, or misspelt) and offers
  `Switch to default branch` first.
- 👁 After a moment the row reads `up to date` with no branch name, and its tooltip says
  `Branch: main (team's default branch)`.
- 📋 The setting's entry has no branch; the clone is on `main`; `refs/team-plugins/old/hand%2Fnew` exists in it.

Not covered by hand: a Remote-SSH window following the switch (fact 8: no repository URL both machines reach; the
settings-change path that switches a remote window's clone is the existing one, unchanged here).

Cleanup: `settings diff` (only `teamPlugins.repositories` and `teamPlugins.enabled`), `settings restore`,
`settings diff` (no difference), the fixture removed. The installed build stays.

## Changes after review

- The kept tip of a deleted local branch is `refs/team-plugins/old/<branch>` with `%` written `%25` and `/` written
  `%2F` (`oldBranchRef` in `lib/sync.js`): kept as is, `old/wip` makes `old/wip/x` impossible (git refuses a ref
  below another) and that switch failed at every sync. New test "the kept tips of dev and dev/x live side by side";
  the live scenario checks `refs/team-plugins/old/live%2Fnew`.
- Antigravity review, round 1 (all fixed, with unit tests):
  - `commitAndPush` saves the upstream tip before its `fetch --prune` (`rememberUpstream`): without it, a second
    Commit and push after a squash merge pruned `origin/<branch>` while the saved tip predated the last push, and the
    pushed commits blocked every switch (test "a second Commit and push after a squash merge…", which fails without
    the call).
  - `createBranch` takes `from` (the branch the prompt names) and refuses with step `from` when the clone is on
    another branch or detached; `createBranchFlow` refuses when the followed branch is gone from the server, and checks
    that the repository is in the user settings before pushing.
  - `switchBranchCommand` skips the local-changes check when the clone already is on the branch picked (a pinned
    default branch cleared, or going back while a switch is blocked).
  - `blockingChanges` uses `status --porcelain -uall` (each untracked file counts, as in Local changes).
  - The fallback `branchNotFound` after the fetch leaves out `switchToDefault` when no branch is set.
  - Not taken: commits on a detached `HEAD` aren't counted by `blockingChanges` (as before this change; only reachable
    by hand git commands).
- Antigravity review, round 2: no bug left; one wording nit fixed (the "no longer exists" error when the server's
  `HEAD` names no branch says "has no default branch on the server" instead of a blank name).
- `createBranchFlow` refuses when the clone doesn't exist yet ("is not cloned yet: sync it first, then create the
  branch"), and a `busy` result shows the usual busy message (implementer additions, kept).

## Don't

- No commit, no push, no branch change. Don't edit `.requests/40-switch-and-create-branch.md` or this plan.
- Don't change files outside those named here without reporting it (tests named in Impact included).
- Don't run `cursor --install-extension` or launch the user's Cursor; `scripts/live-test.js` is fine.
- No dependency, no TypeScript, no bundler; nothing under `lib/` requires `vscode`.
- Edit with the Edit tool, not `sed -i` (CRLF working copies).
- `extension.js` splits some dialog calls over two lines (`ui` then `.showErrorMessage(`): search with a multiline
  pattern when counting call sites.
- Don't touch `pushToBranch`'s behaviour (request 41 replaces it), `projectRepoEntry` or `inviteTarget` (42).
- Never delete a local branch in `switchInPlace` whose tip wasn't kept under `refs/team-plugins/old/`.
