# Plan 49: Cursor integration scenarios and live_check.py tests

## Context

- Repository: cursor-team-plugins. Request: 49-cursor-smoke-and-integration-coverage.md. Version stays 1.0.11
  (tests and test tooling only; no behaviour of the extension changes, as for request 47).
- Branch: `request/49-cursor-smoke-and-integration-coverage`.
- Files involved:
  - `scripts/live-test.js` `runLaunch` (about lines 320-380): writes the profile settings, the optional
    `workspaceSettings`, and opens `dirs.ws`.
  - `test/live/runner.js`: the `t` object of scenarios (no change needed).
  - `test/live/merge-default.live.js`, `test/live/pull-request.live.js`, `test/live/project-overrides.live.js` (left
    as is).
  - `test/live-test.test.js` and `test/fixtures/live-fake/` (`cursor.js`, `scenarios/*.live.js`): the launcher's tests
    against a fake Cursor.
  - `scripts/live_check.py`: `working_tree_archive` (line 405), `cmd_test` (line 548), `HOST_GRACE` (line 545), `SSH`
    (line 240), `summary` (line 448), `stop`/`begin_stop`.
  - `scripts/live_check_test.py`: today `SafeExtractTest` and `InstalledTest` only.
  - `extension.js` (read only): `openConflictCommand` / `resolveConflictCommand` (lines 5407-5490),
    `enableInProjectCommand` / `disableInProjectCommand` / `clearOtherProjectScopes` (lines 2234-2315),
    `mergeDefaultCommand` / `openPullRequestCommand` (lines 5768-5826), `testHook` (line 6090), `makeTestUi`
    (line 5936: the responder may be async and is awaited before the dialog returns).

## Measured facts (don't measure them again)

All from a live probe in the isolated Cursor (a scratch copy of the repository with temporary scenarios, Cursor 3.x
from the default Windows install, Node 24.22.1, 2026-12-07; each probe ran twice with the same result). The probe
scenarios are in `<scratchpad>/h49/repo/test/live/probe-h1.live.js`, `probe-h2.live.js`, `probe-h3.live.js` and its
launcher change in `<scratchpad>/h49/repo/scripts/live-test.js` (the delegation message gives the real path): read
them as working examples.

1. Multi-root (probe H1):
   - With `runLaunch` writing `<ws>/a/.vscode/settings.json`, `<ws>/b/.vscode/settings.json` and
     `<ws>/team.code-workspace` (`{ folders: [{ path: 'a' }, { path: 'b' }], settings: {...} }`) and passing the
     `.code-workspace` path instead of `<ws>` as Cursor's last argument: `workspaceFolders.length === 2`,
     `workspace.workspaceFile` set, the test hook active.
   - `hook.respond((c) => (c.kind === 'showWorkspaceFolderPick' ? vscode.workspace.workspaceFolders[1] : undefined))`
     works: the runner's folder object is accepted by the extension.
   - `enableInProject` `{ kind: 'plugin', key: 'team-test:docs' }` with folder b picked: b's file becomes
     `{ "teamPlugins.projectEnabled": ["team-test:docs"], "teamPlugins.projectRepositories": [{ "name": "team-test",
     "url": "<bare>" }] }`; a's file becomes `{}` (key removed); the workspace file becomes
     `{ "folders": [...], "settings": {} }`; docs registers.
   - `vscode.workspace.updateWorkspaceFolders(1, 1)` (removing the SECOND folder) returns true, keeps the same
     extension host (later steps run, result ok), `workspaceFolders` becomes `['a']`, docs unregisters, b's settings
     file is untouched, the workspace file becomes `{ "folders": [{ "path": "a" }], "settings": {} }`.
   - Not tested: removing the first folder (VS Code restarts the extension host then; never do it in a scenario).
2. GitHub URL through `insteadOf` (probe H2):
   - A scenario's `env` `{ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.<bare with forward slashes>.insteadOf',
     GIT_CONFIG_VALUE_0: 'https://github.com/example/team.git' }` reaches the extension host and its git (`runLaunch`
     spreads `s.env` after `gitEnv`): the repository `{ url: 'https://github.com/example/team.git', branch: 'stable' }`
     clones from the local bare (`ls-remote`, `clone` exit 0), `hook.states()[0].result.kind === 'cloned'`.
     `t.git` in the runner sees the same rewrite.
   - The repository row's contextValue is `repo.managed.otherBranch.pullRequest` (not `repo.managed.otherBranch`):
     wait with `startsWith('repo.managed.otherBranch')` or the exact `.pullRequest` value.
   - `teamPlugins.openPullRequest` `{ repo: key }` records exactly one call
     `{ kind: 'openExternal', url: 'https://github.com/example/team/compare/main...stable?quick_pull=1' }`, and the
     log has `pull request page for stable: <that url>`.
   - `teamPlugins.mergeDefault` with `hook.respond(() => undefined)` records one `showWarningMessage`
     `Merge main into stable and push stable?` (modal, buttons `['Merge and push']`, answer null) and changes no ref
     (bare `stable`, clone HEAD, clone `refs/remotes/origin/stable`). Probed only with `stable` equal to `main`; this
     plan cancels when there is something to merge.
3. Partial-copy conflict (probe H3):
   - Settings `teamPlugins.enabled: ['team-test:review']`, `teamPlugins.excluded:
     ['team-test:review/skills/security-check']`: review is registered from
     `<storage>/.cursor/plugins/filtered/team-test_review-<hash>/review` (path contains `<sep>filtered<sep>`).
   - The clone is `<storage>/.cursor/plugins/repos/<repo key>` (`hook.states()[0].key`). Find it as the probe did, or
     with `path.join(hook.storage, '.cursor', 'plugins', 'repos', key)`; check it exists.
   - Writing different content synchronously, back to back, to the clone's `review/skills/code-review/SKILL.md` and
     the copy's `skills/code-review/SKILL.md` makes `t.find('conflicts:<key>')` appear in about 0.6 s, with one child
     whose id is `conflict:<holder>|skills/code-review/SKILL.md` (holder = registration path without its last
     `review` part, no trailing separator; split with `/^conflict:(.+)\|(.+)$/`). Neither side was synced first.
   - `hook.open(<child id>)` runs `openConflict` without error (a diff tab `SKILL.md (repository ↔ partial copy)`).
   - `teamPlugins.keepRepositoryVersion` with node `{ kind: 'conflict', rel, holder, plugin: 'review' }` and a responder
     that, on the modal `Keep the repository version of review/skills/code-review/SKILL.md?` (detail
     `The partial copy's version is replaced.`, button `Keep repository version`), first writes new content to the copy
     file, then answers `Keep repository version`: records the non-modal warning
     `Team plugins: review/skills/code-review/SKILL.md changed since you chose (another window resolved it, or a side was edited again): nothing was replaced.`;
     after `t.idle()` the clone file keeps the clone edit, the copy file keeps the responder's edit, the conflict node
     is still there.
   - A second run with a responder that only answers `Keep repository version`: one modal, no "changed" and no
     "no longer in conflict" message; the copy file equals the clone file; `conflicts:<key>` is gone; `changes:<key>`
     exists with child `change:<key>|review/skills/code-review/SKILL.md`; it stays so after another idle.
4. `working_tree_archive` (probe in a scratch repository, `core.autocrlf=true`, attributes `*.txt text`,
   `*.bat text eol=crlf`, `*.bin -text`; git isolated with `GIT_CONFIG_GLOBAL=<empty file>`, `GIT_CONFIG_NOSYSTEM=1`,
   `XDG_CONFIG_HOME=<missing folder>`): after a commit, editing `edit.txt` to `new\r\n`, deleting `gone.txt`, adding
   untracked `added.txt` (`added\r\n`), the archive holds `added.txt` = `added\n`, `edit.txt` = `new\n`,
   `keep.txt` (`a\r\nb\r\n` on disk) = `a\nb\n`, `run.bat` = `echo\r\n`, `data.bin` = `1\r\n2\n` unchanged, no
   `gone.txt`, plus `.gitattributes`; the `.git/index` bytes and `git status --porcelain`
   (` M edit.txt`, ` D gone.txt`, `?? added.txt`) are unchanged. With `edit.txt export-ignore` added to
   `.gitattributes` it raises `SystemExit` whose message is `git archive leaves out (export-ignore?): edit.txt`.
5. From the project notes (not checked again): `t.idle()` costs 1.4-1.8 s; git reads `$XDG_CONFIG_HOME/git/ignore`
   and `attributes` even with `GIT_CONFIG_GLOBAL` set; with Windows' Python, `os.kill(pid, 0)` is not a probe (any
   signal other than CTRL events calls `TerminateProcess`): never use it to test whether a process lives.

## Design

### A. `scripts/live-test.js`: multi-root workspaces

In `runLaunch`, after the `workspaceSettings` block:
- When `s.folders` is a non-empty array of `{ name, settings? }`: for each, create `<ws>/<name>/.vscode/` and, when
  `settings` is given, write `<ws>/<name>/.vscode/settings.json` (`JSON.stringify(settings, null, 2)`). Then write
  `<ws>/team.code-workspace` = `JSON.stringify({ folders: s.folders.map((f) => ({ path: f.name })), settings:
  s.workspaceFileSettings || {} }, null, 2)` and open that file (last Cursor argument) instead of `dirs.ws`.
- Otherwise unchanged (`dirs.ws` opened). `workspaceSettings` and `folders` together: write both (no check needed).
- Update the header comment of `runLaunch`'s caller doc only if it lists what setup returns (it does not today: leave
  it). The workspace path stays fixed (`ws/team.code-workspace`), so Cursor still makes one `~/.cursor/projects` folder
  per worker.

### B. `test/live/conflicts.live.js` (new)

Header comment: a partial-copy conflict through the registered commands: Compare, a choice made stale by an edit
while its confirmation is open (nothing replaced, warned, synced), then the choice confirmed again. `timeoutSec: 120`.
- setup: bare from `ctx.makeTestRepo(path.join(ctx.repos, 'team.git'))`; settings `teamPlugins.repositories: [bare]`,
  `teamPlugins.enabled: ['team-test:review']`, `teamPlugins.excluded: ['team-test:review/skills/security-check']`;
  data `{ bare }`.
- Steps (`t.step` text in this spirit):
  1. `review is registered from a partial copy`: wait (60 s) for a registration containing `<sep>filtered<sep>`;
     `t.idle()`; key from `hook.states()`; the clone path (fact 3); assert both `SKILL.md` files exist and are equal.
  2. `the same file edited in the clone and in the copy is a conflict`: write `clone edit\n` + original to the clone
     file and `copy edit\n` + original to the copy file, back to back; wait for `t.find('conflicts:' + key)` with one
     child; parse holder and rel from the child id; assert rel `skills/code-review/SKILL.md`, holder equals
     `path.dirname(registration)`; assert both files still hold their own edit.
  3. `Compare opens the diff`: `hook.clearCalls()`; `await hook.open(childId)`; assert no `showErrorMessage` call.
  4. `a side edited while the choice is open: nothing is replaced`: responder as in fact 3 (writes `responder edit\n`
     + original to the copy, then answers `Keep repository version`; answer undefined for anything else);
     `executeCommand('teamPlugins.keepRepositoryVersion', node)`; `t.idle()`; assert one modal call with that message,
     the exact `changed since you chose` warning (fact 3 wording), clone file = clone edit, copy file = responder edit,
     the conflict child still present (`t.find(childId)`).
  5. `confirmed again, the repository version replaces the copy`: `hook.clearCalls()`; responder that answers
     `Keep repository version` to that modal only; run the command again; `t.idle()`; assert copy content === clone
     content (the clone edit), `t.find('conflicts:' + key)` undefined, `t.find('changes:' + key)` has a child
     `change:<key>|review/skills/code-review/SKILL.md`, no warning containing `changed since you chose` and no
     information message containing `no longer in conflict`; `t.noSpinner()`.

### C. `test/live/project-overrides-multiroot.live.js` (new)

Header comment: project overrides in a two-folder workspace: Enable and Disable in this project from the second folder
clear the conflicting overrides of the first folder and of the workspace file; removing the second folder drops its
overrides. Only the second folder is removed: changing the first restarts the extension host. `timeoutSec: 120`.
- setup: bare; settings `teamPlugins.repositories: [bare]`, `teamPlugins.enabled: ['team-test:review']`;
  `folders: [{ name: 'a', settings: { 'teamPlugins.projectDisabled': ['team-test:docs'], 'teamPlugins.projectEnabled':
  ['team-test:review'] } }, { name: 'b' }]`; `workspaceFileSettings: { 'teamPlugins.projectDisabled':
  ['team-test:docs'], 'teamPlugins.projectPlugins': ['team-test:review'] }`; data `{ bare }`.
- Helpers: `readJson(file)`; `folderSettings(name)` reads `<folder>/.vscode/settings.json` (`{}` when missing) where
  the folder is found by name in `vscode.workspace.workspaceFolders` for steps before the removal (save both fsPaths
  in step 1 for later); `workspaceFile()` reads `vscode.workspace.workspaceFile.fsPath`. `pickB` responder: answers
  `showWorkspaceFolderPick` with the folder named `b`, undefined otherwise.
- Steps:
  1. `two folders open, review registered, docs not`: assert `workspaceFolders.map(f => f.name)` deep-equals
     `['a', 'b']` and `workspaceFile` is set; wait (60 s) for review registered; `t.idle()`; assert docs not registered.
  2. `Enable in this project from folder b clears the disables of folder a and of the workspace file`: `pickB`;
     `executeCommand('teamPlugins.enableInProject', { kind: 'plugin', key: 'team-test:docs' })`; wait for docs
     registered; `t.idle()`. Assert a `showWorkspaceFolderPick` call was recorded; b: `projectEnabled` deep-equals
     `['team-test:docs']` and `projectRepositories` has an entry named `team-test`; a: no `teamPlugins.projectDisabled`
     key, `projectEnabled` still `['team-test:review']`; workspace file `settings`: no `teamPlugins.projectDisabled`,
     `teamPlugins.projectPlugins` still `['team-test:review']`.
  3. `Disable in this project from folder b clears the enables of folder a and of the workspace file`: `pickB`;
     `executeCommand('teamPlugins.disableInProject', { kind: 'plugin', key: 'team-test:review' })`; wait for review
     unregistered; `t.idle()`. Assert b: `projectDisabled` includes `team-test:review`, `projectEnabled` still
     `['team-test:docs']`; a: no `teamPlugins.projectEnabled` key; workspace file `settings`: no
     `teamPlugins.projectPlugins` key; `t.find('plugin:team-test:review').description` includes
     `disabled in this project`; docs still registered.
  4. `removing folder b drops its overrides`: snapshot b's settings file text; assert
     `vscode.workspace.updateWorkspaceFolders(1, 1)` is true; wait for `workspaceFolders.length === 1`; wait for review
     registered again and docs unregistered; `t.idle()`. Assert b's file text unchanged; a's settings has neither
     `projectEnabled` nor `projectDisabled`; workspace file `folders` deep-equals `[{ path: 'a' }]`;
     `t.find('plugin:team-test:review').description` does not include `disabled in this project`;
     `t.find('plugin:team-test:docs').checked` is not true (docs only global-off now: assert it is not registered,
     which is the essential check; the `checked` assertion only if the snapshot has it as `false`).

### D. `test/live/merge-default.live.js` (changed)

- setup: the repository becomes `{ url: 'https://github.com/example/team.git', branch: 'stable' }`; return
  `env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${ctx.url(bare)}.insteadOf`, GIT_CONFIG_VALUE_0:
  'https://github.com/example/team.git' }` (`ctx.url` turns the path into forward slashes). data keeps `bare` (the
  teammate clones and `bareRef` use the bare path directly, as now) and adds `url`.
- Header comment: say the repository has a GitHub URL that the test-owned git configuration maps to the local bare
  (`url.<bare>.insteadOf`), so Open pull request builds GitHub's page and git stays local.
- The row wait: `contextValue === 'repo.managed.otherBranch.pullRequest'`.
- New step after the teammate commits and the sync, before the merge:
  `cancelling Merge and push changes nothing`: record bare `refs/heads/stable`, bare `refs/heads/main`, the clone's
  `HEAD` and the clone's `refs/remotes/origin/stable`; `hook.clearCalls()`; `hook.respond(() => undefined)`;
  `executeCommand('teamPlugins.mergeDefault', { repo: key })`; `t.idle()`; assert one `showWarningMessage` with
  message `Merge main into stable and push stable?`, `modal: true`, buttons `['Merge and push']`, answer `null`; the
  four refs unchanged; no `showInformationMessage` starting with `Merged`.
- The merge step: `assert.deepEqual(merged.buttons, ['Open pull request'])` (was `[]`).
- The last step becomes `Open pull request opens the page GitHub uses for stable into main`: `hook.clearCalls()`;
  run `teamPlugins.openPullRequest` `{ repo: key }`; assert `t.messages('openExternal')` deep-equals one call whose
  `url` is `https://github.com/example/team/compare/main...stable?quick_pull=1` (compare `.map((c) => c.url)`), no
  `showInformationMessage` call; `t.noSpinner()`.

### E. `test/live/pull-request.live.js` (changed)

Append a last step `Open pull request has no page for a local repository`, moved from merge-default: the repository
follows `live/pr` (a branch other than main) at the end of this scenario. `hook.clearCalls()`; run
`teamPlugins.openPullRequest` `{ repo: key }`; assert a `showInformationMessage` starting with
`Open a pull request from live/pr into main on the hosting service of`; no `openExternal` call. Check first how the
scenario ends (it may already have cleared or changed the responder; make sure the repository is still on `live/pr`,
e.g. wait for its row contextValue to start with `repo.managed.otherBranch`). Update the header comment's last
sentence accordingly.

### F. `scripts/live_check.py`: command overrides for tests

`def cmd_test(args, local_command=("node", "scripts/test.js"), ssh_command=None):`
- `ssh_command` None means `[SSH]`; the ssh argument list becomes `[*ssh_command, "-T", "-o", ..., args.host, remote]`.
- The local version: `subprocess.run([local_command[0], "--version"], ...)` (was `["node", "--version"]`); the local
  Popen runs `list(local_command)`. Nothing else changes; `main()` calls `cmd_test(args)` as now (the dict dispatch
  stays). Docstring or a comment line: the overrides exist for `live_check_test.py`.

### G. `scripts/live_check_test.py`: new test classes

Module docstring: "Tests of live_check.py: the archive check (safe_extract), working_tree_archive and a stalled test
run. Standard library only: python scripts/live_check_test.py".

A helper that isolates git for a test: `mock.patch.dict(os.environ, { GIT_CONFIG_GLOBAL: <empty file in tmp>,
GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: <missing folder in tmp> })`, started in `setUp` with `addCleanup`; commits
with `-c user.name=t -c user.email=t@example.test -c commit.gpgsign=false`.

`WorkingTreeArchiveTest` (fact 4 setup, in a `TemporaryDirectory`):
- `test_changes_line_endings_and_index`: archive member contents exactly as fact 4 (read with `tarfile` from
  `io.BytesIO`; compare a dict name -> bytes of the regular files, `.gitattributes` included); `.git/index` bytes and
  `git status --porcelain` output unchanged.
- `test_export_ignore_refused`: add `edit.txt export-ignore` to `.gitattributes`; `assertRaises(SystemExit)` and the
  message contains `export-ignore?): edit.txt`.

`StalledRunTest` (fakes written by the test into its temp folder; a small git repository with one committed file as
`args.repo`, since `cmd_test` archives it first):
- Fake script `fake.py <log> <mode>`: prints `node v0-fake`, `ℹ tests 3`, `ℹ pass 2`, flushes; mode `pass` then
  prints `ℹ fail 0` and exits 0; mode `stall` starts a child `sys.executable -c <loop>` that appends a line to `<log>`
  every 0.1 s forever (its stdout to `DEVNULL`), then sleeps 600 s. The fake ignores any other argument (the ssh
  options and the remote script are appended after it). It reads nothing from stdin.
- Run with `args = argparse.Namespace(repo=<repo>, host='fakehost', timeout=2)`,
  `mock.patch.object(live_check, 'HOST_GRACE', 1)`, stdout captured with `contextlib.redirect_stdout(io.StringIO())`,
  `local_command=[sys.executable, fake, local_log, mode]`, `ssh_command=[sys.executable, fake, host_log, mode]`.
- `test_both_stall`: `assertRaises(SystemExit)` with code 1; elapsed (monotonic) < 2 + 1 + 20; output contains
  `== this machine: FAILED (stopped after 2 s)` and `== fakehost (Linux): FAILED (stopped after 3 s)`, and `ℹ tests 3`
  twice (the partial output of each). Then the children are gone: wait 1 s, read both log sizes, wait 1 s, assert the
  sizes did not change (never `os.kill` to probe a pid: fact 5).
- `test_local_stalls_host_passes`: host mode `pass`, local `stall`: `SystemExit` code 1; output contains
  `== this machine: FAILED (stopped after 2 s)` and `== fakehost (Linux): passed`; the local log stops growing.
- Both must pass on Windows (taskkill tree) and Linux (`start_new_session`, `killpg`). If the elapsed bound is too
  tight on this machine, report the measured time rather than widening it silently.

### H. `test/live-test.test.js` and the fake

- `test/fixtures/live-fake/cursor.js`: `passResult` adds `opened: process.argv[process.argv.length - 1]`.
- New fixture `test/fixtures/live-fake/scenarios/multiroot.live.js`: returns `folders: [{ name: 'a', settings: {
  'x.y': 1 } }, { name: 'b' }]`, `workspaceFileSettings: { 'x.z': 2 }`, `env: { GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'url.x.insteadOf', GIT_CONFIG_VALUE_0: 'https://example.test/x' }`, data `{ behaviour: 'pass' }`.
- New test `a scenario with folders opens a code-workspace with each folder's settings`: run `multiroot` (jobs 1);
  passed; `result.opened` ends with `team.code-workspace` (path.basename); that file parses to `{ folders: [{ path: 'a'
  }, { path: 'b' }], settings: { 'x.z': 2 } }`; `a/.vscode/settings.json` parses to `{ 'x.y': 1 }`;
  `b/.vscode/settings.json` does not exist but `b/.vscode` does; and the scenario's git variables reach Cursor
  (`result.env.GIT_CONFIG_COUNT === '1'`, `GIT_CONFIG_KEY_0 === 'url.x.insteadOf'`, `GIT_CONFIG_VALUE_0 ===
  'https://example.test/x'`). The workspace folder is the worker's `ws`: `path.dirname(result.opened)`.
- Existing tests must keep passing (a pass scenario still opens the `ws` folder: assert in the new test file's
  existing `timings` or a pass test? Add one line to an existing pass test: `path.basename(result.opened) === 'ws'`
  only if that test already reads `result.json`; otherwise skip).

## Impact

- `runLaunch`: only scenarios returning `folders` change; every existing scenario opens `ws` as before.
- `cmd_test` signature: `main()` passes only `args`; defaults keep today's behaviour (`node` on PATH, `SSH`).
- `merge-default.live.js`: the extension sees a GitHub URL, so its clone key changes (`team-<hash>` of the URL) and
  the row gets `.pullRequest`; nothing else in the scenario depends on the URL text (the teammate pushes to the bare
  path, which is the same repository).
- `pull-request.live.js`: one step appended; its earlier steps unchanged.
- `project-overrides.live.js`: unchanged (single-folder coverage stays).
- No `extension.js` or `lib/` change. If a scenario cannot pass without one, stop and report.

## Not handled

- Removing the first workspace folder (extension host restart): said in the multi-root scenario's header comment and
  in docs/development.md's scenario paragraph (one clause).
- Real hosting services, ssh and credential managers: stay in `test/manual-remote-checks.md` (no change).
- The host side of a stalled `live_check.py test` (the bash watchdog in `REMOTE_TEST`): not testable here; the
  stalled-run tests stand in for ssh with a local fake.

## Tests

Listed per part above (B, C, D, E as live scenarios; G and H as unit tests). Affected existing tests:
`test/live/merge-default.live.js`, `test/live/pull-request.live.js`, `test/live-test.test.js` (fake `cursor.js`
gains a field).

## Keep in step

- `AGENTS.md`: the `live_check_test.py` description (line ~71): "stdlib `unittest` of `live_check.py`'s archive check,
  `working_tree_archive` and a stalled test run (fake local and ssh commands)". Layout list of `test/`: if it names
  scenarios (it names `outside.live.js`), nothing to add unless natural. Keep the file under 24,000 bytes (now 14,805).
- `docs/development.md`:
  - line ~97 (`setup` returns ...): add `folders` (`[{ name, settings }]`, opened as `ws/team.code-workspace` with
    `workspaceFileSettings` as its settings) and that `env` may carry git settings for the launch (e.g.
    `url.<bare>.insteadOf` so a hosting URL stays local: merge-default).
  - line ~182 (`live_check_test.py` tests it): extend to `working_tree_archive` and the stalled run through
    `cmd_test`'s `local_command` / `ssh_command` overrides.
  - If a paragraph lists the scenarios and what they cover, add `conflicts` and `project-overrides-multiroot`
    (grep `merge-default` / `pull-request` in docs first).
- `README.md`: no change (no user-visible behaviour).
- `package.json`: no change (version stays 1.0.11).

## Commands

```
node --check extension.js
node scripts/test.js live-test
node scripts/test.js
python scripts/live_check_test.py
python scripts/check_vsix_test.py
node scripts/live-test.js conflicts project-overrides-multiroot merge-default pull-request --jobs 2
node scripts/live-test.js
biome lint --error-on-warnings extension.js lib scripts test
```

`scripts/live-test.js` is pre-approved (isolated profile under the temp folder, nothing installed). Run the four
changed or new scenarios first, then the full live suite once.

## Hand checks

None: the live scenarios and the unit tests show everything (no user-visible change, nothing installed).

## Don't

- No commit, no branch change. Don't edit the request or plan files.
- No change outside the files listed here without reporting it; no `extension.js` or `lib/` change.
- Never run `cursor --install-extension` or launch the user's own Cursor.
- No new dependency (Node or Python); Python stays standard library.
- Never `os.kill` a pid on Windows to test whether it lives.
- Edit files with the Edit/Write tools, not `sed -i` (line endings).
- Test names and data stay generic (`example`, `team`), no company names.

## Changes after review

- Part E: the scenario ends on `live/pr2`, not `live/pr` (its last Push to branch switches to `live/pr2`): the moved
  step expects `Open a pull request from live/pr2 into main on the hosting service of`.
- The stalled-run tests also pass on the Linux host (`python3 scripts/live_check_test.py`, git 2.56.1, 17 OK, 2 skipped),
  and fail when `stop`/`begin_stop` kill only the direct child (checked by hand, not kept as a test).
- After an Antigravity review: the Compare step waits for the diff tab `SKILL.md (repository ↔ partial copy)` (the
  no-error assertion alone could not fail); the stalled-run fake's child gives up after 60 s and closes its log each
  write (a broken `stop()` left it running); the stalled runs use a 5 s limit (`stopped after 5 s` / `6 s`), not 2 s,
  for slow CI runners; `GitIsolatedCase` drops every inherited `GIT_*` variable.
