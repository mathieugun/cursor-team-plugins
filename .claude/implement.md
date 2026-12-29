# implement: cursor-team-plugins specifics

Read by the user-level `/implement` skill. Requests and plans follow the skill's default layout (`.requests/`,
`.requests/done/`, ideas in `.requests/ideas.md`; reviews in `.reviews/` and `.reviews/done/`).

## Checking assumptions
- Cursor behaviour (plugin API, what gets registered): a throwaway probe extension in the scratchpad, started with
  `"$LOCALAPPDATA/Programs/cursor/resources/app/bin/cursor.cmd" --new-window --extensionDevelopmentPath=<probe> <empty folder>`;
  the probe writes its results to a JSON file and closes its window (`workbench.action.closeWindow`).
- Without touching the user's Cursor (probe, Cursor 3.31, 2026-11-25): an isolated instance,
  `Cursor.exe --user-data-dir=<root>/ud --extensions-dir=<root>/ext --extensionDevelopmentPath=<repo or probe>
  --extensionTestsPath=<root>/runner/index.js --disable-workspace-trust --skip-welcome --skip-release-notes
  --new-window <root>/ws`, settings in `<root>/ud/User/settings.json`. Signed out it still registers extension plugins
  and starts their MCP servers (a sign-in screen shows, blocking nothing); the window closes when the runner's `run()`
  settles (7 s for a clone and two plugins). The exit code is 0 even when `run()` rejects: read a result file the
  runner writes. `<root>` must be short (`%TEMP%\tp1`): under the scratchpad git hits MAX_PATH in the managed clone.
  Its `Cursor Plugins.log` may be under `exthost/anysphere.cursor-agent-exec`: search `<root>/ud/logs`. No OK needed
  (the installed Cursor is a test-only install, see Don't).
- What Cursor did: `%APPDATA%\Cursor\logs\<latest session>\window<N>\exthost\anysphere.cursor-agent-host\Cursor Plugins.log`
  (`Registered extension plugin: <name> from <path>`, `Unregistered extension plugin: <path>`,
  `Plugins reload completed: N plugins loaded (M extension, ...)`).
- Only `vscode.cursor.plugins.addPlugin/removePlugin` are usable by a non-built-in extension; the rest of
  `vscode.cursor` throws "CANNOT use API proposal".

## Tests
`node scripts/test.js` (Node 24 on PATH). Before a merge into `main`, both platforms:
`python scripts/live_check.py test --host gnosis` (Windows here and Linux on gnosis at once; no user step).
On the user's Mac the same command (`python3`) covers macOS and Linux, not Windows: say so before the merge, and that CI on `main` is then
the first Windows check, unless the user runs the suite on the Windows machine. `scripts/opencode-live-test.js` runs only on the Mac.
Lint: `biome lint --error-on-warnings extension.js lib scripts test` (standalone Biome 2.6.9 on PATH, in
`~/.local/bin`; the pre-commit hook, CI and the agents' `Stop`/`SubagentStop` hook run the same, so a warning fails
them all): fix a warning (an unused parameter is removed, or prefixed with `_` when its position is needed).

## Keep in step
README.md (Cursor users: features, install, usage, main limits), docs/development.md (internals, platform notes,
detailed limits, releasing), docs/code-shape.md (why the code is shaped this way), AGENTS.md (layout, commands, rules;
under 24,000 bytes), `package.json` version and `contributes` (settings, commands, menus).

## Live test
Run `scripts/live-test.js` first (pre-approved: isolated profile, nothing installed). A request that changes behaviour
adds or updates a scenario in `test/live/`; the install in the user's Cursor is only for what the scenarios can't
show (the look, Remote-SSH).
The local install needs no OK (a test-only Cursor, see Don't); the install on a Remote-SSH host does. The team
repository is the fixture: build it with
`scripts/make-test-repo.js <scratchpad>/team-plugins.git` (plugins `review` and `docs`) and add the path it prints to
`teamPlugins.repositories` (a second one built with `--name team-two`). Test names stay generic: no company or team
names in fixtures, settings or test data.

Hand checks (the skill's checklist, step 7): template `.claude/hand-check-template.md`, file
`.requests/NN-<name>.live.md` (not committed). Run `scripts/live-test.js` first; the checklist holds only what the
scenarios can't show.
- 📋 lines are checked with `live_check.py status --since install` (logs and registrations across reloads), the
  files the plan names, or git.
- Setup: install, `settings backup`, every fixture repository the tests need configured together
  (`teamPlugins.repositories` is application scope: one list for every window, a project folder can't change it; each
  fixture its own `--name`), one project folder per project setup under the scratchpad (open it with `Ctrl+R`),
  and git identities in the test clones. Set up personal presets and project customizations in Cursor and verify
  them in the extension host's `setup.json`. A branch pin still uses `projectRepositories` in workspace settings.
  Windows on the same host share managed clones. Windows of the same project have separate plugin copies. Run tests
  that change them last.
- **Ping me** cases here: a teammate's push arriving, an edit of a registered copy or of the clone.
- The user is almost always out of Cursor usage: never ask. A test that needs Cursor's own agent goes in the optional
  group, named as "Cursor's chat panel (`Ctrl+L` in Cursor), not this Claude session".
- Cleanup: `settings diff` (only the test's changes), `settings restore`, `settings diff` (no difference), fixtures and
  project folders removed. The installed build stays.
- **Commit and push** is the view title's cloud icon or the Local changes row, not the repository row.

Tools (`python scripts/live_check.py`, from the repo root; `--host <ssh host>` for Remote-SSH):
- `status [--since install|host|10m|07:10] [--grep <regex>]`: the installed version and whether its files match the
  working tree, then per window the Team Plugins output lines and Cursor's plugin registrations since then (default:
  the current extension host; `install` reads across reloads). Check each hand step with it.
- `install [--no-package] [--dry-run]`: package, install (`cursor --install-extension --force`, or the Cursor
  server's CLI on the host), check the installed files; the user then reloads the window.
- `settings backup|diff|restore <dir>`: back up `%APPDATA%\Cursor\User\settings.json` before pointing
  `teamPlugins.repositories` at the fixture, `diff` to see only the test's own changes, `restore` at the end.
  `backup` refuses to overwrite an earlier backup (it may hold the real settings).

## Don't
The Cursor installed on this Windows machine is a near-stock install the user keeps only for testing extensions
(2026-12-09): installing the extension there, launching it (probe windows) and changing its settings (back them up
first with `live_check.py settings backup`, restore at the end) need no OK. A Remote-SSH host's Cursor server (install,
probe window) still does. `scripts/live-test.js` (isolated profile under the temp folder, nothing installed) may be run
without asking.

## Facts for plans
- Cursor names an extension plugin after its folder, not `plugin.json`'s `name` (a probe whose folder and name are
  equal can't tell them apart: give them different values).
- Two extension plugins in folders of the same name (`a/same`, `b/same`) both load and are both named `same`: Cursor
  keys registrations by path (probe, Cursor 3.31.15, 2026-11-24). Never register two plugins with one folder name.
- With Cursor's runtime on Windows, `fs.rmSync` throws EPERM on git's read-only object files: use `fsUtil.removeTree`.
- `git reset --hard @{u}` resets to the upstream as of the last fetch: a test expecting `updated` afterwards needs a
  new remote commit.

- Plugin copies sync both ways: Discard must also reset the copies (`resetCopies` → `markCopySynced`), or
  their newer edits flow back into the clone. Push to a branch must not: since the v2 record (content hashes) a pushed
  file equals its record entry and takes the team version anyway, while `markCopySynced` would overwrite a copy edit
  saved after the commit (request 19, 2026-11-28; the 0.2.0 rule dated from the mtime-based v1 record).
- On Windows the **parent** of a registered plugin folder cannot be deleted or renamed while the plugin is registered
  (EPERM, possibly left half-deleted), in any window that registered it; the registered folder itself, its files and
  subfolders can be edited and deleted, and after `removePlugin` the parent can be deleted at once (probe, Cursor
  3.31, 2026-11-22). Deleting the registered folder itself leaves it "delete pending" (still listed by `readdir`,
  `lstat` EPERM, `fs.existsSync` false) until the window unregisters it or reloads: a plan that deletes a registered
  folder unregisters it first, and checks deletion with `readdir` of the parent, not `existsSync` (live test 0.7.0,
  2026-11-25). The managed clone and the `filtered/<name>-<hash>` holders are such parents: update them in
  place; delete only unregistered ones.
- Remote-SSH: the extension runs in the remote extension host (UI-side addPlugin fails with ENOENT on the local
  path). Remote logs: `~/.cursor-server/data/logs/<session>/exthost<N>/`; the Cursor Plugins log is under
  `anysphere.cursor-agent-host` there. A remote probe window: `cursor.cmd --new-window --remote ssh-remote+<host>
  --extensionDevelopmentPath=vscode-remote://ssh-remote+<host>/<probe dir> <remote folder>` (needs the user's OK).
- Remote-SSH live test without a probe: `scp` the VSIX to the host and install it with the server's CLI
  (`~/.cursor-server/bin/linux-x64/<commit>/bin/cursor-server --install-extension <vsix> --force`), then a window
  reload. In a remote window `vscode.workspace.fs.delete(..., { useTrash: true })` fails ("provider does not support
  it"): a plan that deletes user files remotely needs another way (live test 0.8.0, Linux host, 2026-11-25).
- File watchers on a Linux remote miss subfolders that appear together with their parent (see `lib/treeWatcher.js` in
  docs/code-shape.md). Two watchers of one path with the same options are one watch: a second one started before the first
  is disposed restarts nothing, and a recursive one disposed while its start waits for a `stat` is never released
  (Cursor 3.34.8, 2026-12-13, read in `workbench.desktop.main.js`, `activeWatchers` and `$watch`; the first seen on a
  Linux host). The Windows live scenarios can't show it: test watcher changes on a Linux remote with `mkdir -p a/b` and
  a write in `b`, not only a write in an existing folder, and in a clone made by the running window.
- A Remote-SSH live test needs no hand step: a throwaway local profile (`--user-data-dir`, signed out) opens
  `--new-window --remote ssh-remote+<host> <folder>` on the hidden desktop (`scripts/win_desktop_run.py`), a helper
  extension installed on the host with the server's CLI runs reload and close commands from request files, ticks are
  edits of that profile's `settings.json`, and two profiles stand in for two computers. Close the windows before
  stopping the local Cursor, else the server's extension hosts linger (request 66 live tests, 2026-12-13).
- Run the suite on a Linux remote with `python scripts/live_check.py test --host <host>` (the Cursor server's node, the
  working tree with LF endings). A plain `git archive HEAD` sends CRLF files here (`core.autocrlf=true`): CI checks
  out LF, so the script archives with `core.autocrlf=false` (request 24, 2026-11-28: `patch` of an LF diff failed
  on the archived files with "different line endings").

- On Windows `revealFileInOS` opens Explorer behind the Cursor window, so the user sees nothing happen: open the
  files in an editor instead (`showTextDocument`).

- Two test repositories built the same way (`makeOrigin` in `test/sync.test.js`) within one second get identical
  commit hashes (same tree, identity and time): a test that needs them to differ pushes an extra commit to one.

- A VSIX rebuilt without a version change may not replace the installed one: check
  `%USERPROFILE%\.cursor\extensions\mathieugun.cursor-team-plugins-<version>\extension.js` after installing (`--force`).

- MCP servers of a registered plugin can be observed without a probe extension: add a local repository to
  `teamPlugins.localRepositories` of the user's Cursor (back up and restore `settings.json`), give the
  plugin stdio servers that are tiny node scripts run by `Cursor.exe` with `ELECTRON_RUN_AS_NODE=1` (answer
  `initialize` and `tools/list` with one tool named after an argument), then read
  `~/.cursor/projects/<workspace>/mcps/plugin-<plugin>-<server>/tools/` and the agent host's
  `Mcp FileSystem Writer.log` (`... left the lease` when a server goes). An edit of the registered folder's
  `mcp.json` takes effect within a few seconds for added or removed servers (a removed or unregistered server's
  process is killed a fixed 30 s after it leaves the lease: poll `Win32_Process` for `server.js` to time it); a server that keeps its name keeps its old
  config (new `args` are used only after a window reload), so test server changes by name, not by argument (probe,
  Cursor 3.31, 2026-11-25). Opening a probe window from an agent was refused by the auto-mode classifier (before the
  2026-12-09 rule in Don't): if it is refused again, ask the user to allow it.

- Git calls `ssh -G` first when `core.sshCommand` is set without a variant; `-c ssh.variant=ssh` (or
  `GIT_SSH_VARIANT=ssh`) skips it (probe, Cursor 3.31, 2026-11-25).
- A node `http` server in the test process that runs `git http-backend` serves git over HTTP; a synchronous git
  (`spawnSync`, `helpers.git`) against it blocks the event loop and deadlocks: use only async git (probe, Cursor 3.31,
  2026-11-25).
- Each extension has its own `vscode` object: a test runner in the extension host can't patch the extension's
  `vscode.window` (probe, Cursor 3.31, 2026-11-25); hence the `ui` seam in `extension.js`.
- Replacing `lib/sync.js`'s `changedPaths` export in a live scenario did not affect `confirmChecks`: the extension still
  reached the commit prompt (Cursor 3.32.10, 2026-11-28, request 22). Inject that failure through the Test mode hook.
- Settings written with `getConfiguration(...).update` from a runner persist in the isolated profile's
  `User/settings.json` for the next launch: write the file fresh before every launch (probe, Cursor 3.31, 2026-11-25).
- The isolated instance creates `~/.cursor/projects/<slug of the workspace path>/` in the real user home: keep one fixed
  workspace path and leave the folder (probe, Cursor 3.31, 2026-11-25). Random per-run roots left 13 such folders
  (`ls ~/.cursor/projects | grep tp-`, 2026-12-07): `scripts/live-test.js` keeps fixed slot and worker paths.
- An isolated Cursor launched with `windowsHide: true` (SW_HIDE) shows no window but its hidden window still becomes
  the foreground window; started with SW_SHOWMINNOACTIVE (Python `STARTUPINFO`) it shows normally and takes the
  foreground: Cursor activates its own window (probe: `GetForegroundWindow`/`EnumWindows` sampled every 0.2 s during
  a `startup` launch, Cursor 3.33.23, 2026-12-07, request 48). Untested: a separate desktop (`CreateDesktop`), or a
  process chain not started by the foreground app.
- In live scenarios `t.idle()` costs 0.3-1.1 s per call (the 200 ms Test-mode debounce, the apply, 300 ms quiet;
  1.4-1.8 s with the production 1 s debounce before request 53), still the largest part of the step time; `t.git`
  polling is negligible (Cursor 3.33.34, 2026-12-09, per-call times in `Slowest steps:` and `summary.json`). Removing
  an idle risks racing a pending apply or sync: the ones left guard a command or a "nothing else happened" assertion.
  Shortening a debounce can expose a race the longer wait hid: run the touched scenarios about 10 times
  (`node scripts/live-test.js <name> <name> ... --jobs 3`), not once (request 53: `updates` failed 5 in 18).
- Cursor's file watcher (outside the workspace) delivers an event 77-160 ms after the write, in steps of about 60 ms,
  idle or beside 5 workers; 1 of 15 appends to the same file got no event of its own (probe scenario with its own
  `createFileSystemWatcher`, Cursor 3.33.34, 2026-12-09, request 53). Not measured: Linux remote, macOS.
- `extension.js` splits some calls over two lines (`vscode.window` then `.showErrorMessage(` on the next line: 11 of the
  81 dialog calls, request 10 review, 2026-11-25): count or check call sites with a multiline search
  (`vscode\.window\s*\.\s*show`), never a single-line grep.

- On the maintainer's machine git has no global `user.name`/`user.email` (only this repository's `.git/config`): a
  live **Commit and push** of a managed clone stops at "git doesn't know your name and email" (live test 0.8.0,
  2026-11-25, `git config --global user.name` exit 1). To test a commit live, set an identity in the managed clone's
  own `.git/config` first, never the global one.

- Cursor's release build refuses debugger switches: `Cursor.exe ... --remote-debugging-port=0` prints
  `--remote-debugging-port is not supported in this build. Debugger switches work only in development builds.` and
  exits 1 in 0.2 s. `resources/app/out/main.js` (`electronFuses.js`) blocks `remote-debugging-port`,
  `remote-debugging-pipe` and every `--inspect*` argument unless the binary's inspect-arguments fuse is on, so no CDP
  to the workbench of an isolated instance (probe, Cursor 3.32.4, 2026-11-25, launcher in the scratchpad; request 11).

- A registered plugin folder, and a skill folder or rule file inside it, can be renamed in place with `fs.renameSync`,
  registered or not (probe scenario in the isolated Cursor, Cursor 3.32.4, 2026-11-25; request 12). Only its parent
  (clone, `filtered/` holder) is locked.
- Cursor's `marketplace.json` reader ignores unknown keys: its zod schemas in
  `resources/app/extensions/cursor-agent-host/dist/4846.js` never call `.strict()` on the marketplace objects (grep,
  Cursor 3.32.4, 2026-11-25).
- In a live scenario `t.find(id)` returns the test hook's snapshot of a tree node (`id`, `label`, `description`,
  `tooltip`, `icon`, `checked`, `contextValue`, `children`; `testTree` in `extension.js`), with no `kind` or `key`: a
  command that takes a node is called with `{ kind, key }` built by hand (request 12 review, 2026-11-25; fields
  re-read for request 40, 2026-12-06).

- A tree item whose click command opens a file with plain `showTextDocument` moves the focus to the editor: a view
  keybinding (`focusedView == ...`) then no longer fires, F2 goes to the editor. Open with `preserveFocus: true` (hand
  check, Cursor 3.32.4, 2026-11-26; request 12).

- `vscode.env.openExternal` given a **string** opens it exactly; a `Uri` is re-encoded with
  `encodeURI(uri.toString(true))` (decodes `%26`, `%2B`, `%23`). Read in the Cursor 3.32 bundles
  (`extensionHostProcess.js` `openUri`, `workbench.desktop.main.js` `$openUri`/`_doOpenExternal`), then checked by hand
  (installed 0.8.2, 2026-11-26): `https://example.com/pull/new?source=team-plugins%2Fa%2Bb%26c` reached the browser
  unchanged. The live scenarios record `ui.openExternal` and never open a browser.
- A hand check of a push needs a pre-receive hook in a local bare fixture (refuse `main`, print a URL on `remote:` lines);
  a hook's stderr reaches a local `git push --progress` as `remote:` lines, padded with trailing spaces (request 13,
  2026-11-26).
- A hand check of anything with invite links (Copy invite link, opening a link for a followed repository) needs the
  fixture configured by a network URL: `inviteTarget` refuses a local path ("Invite links only support network Git
  URLs"). Serve the bare fixture with `startOpenGitServer` (`test/live/open-git-server.js`) from a node script left
  running in a terminal tab, and configure `http://127.0.0.1:<port>/<name>.git` (hand check of request 55,
  2026-12-09: the plan configured the local path and Test 2 stopped).

- Walkthroughs (Cursor 3.32.4, 2026-11-26, request 14; isolated probe runs, storage `memento/gettingStartedService`
  read from `state.vscdb` + `-wal` of a run without `--extensionTestsPath`, plus the bundle read):
  `workbench.action.openWalkthrough` needs the object form `{ category: '<ext>#<id>', step: '<ext>#<id>#<step>' }`
  (tab `Walkthrough: <displayName>`); called before Cursor has registered the walkthrough (a few seconds after
  startup, registration may wait 5 s for the experiment service) it opens the generic Welcome tab. A step's
  `onContext` key already true at registration never completes it in that session; `onCommand:` of the extension's
  own command fires only through the workbench (link, palette, `runCommands`), not `executeCommand` from the extension
  host. With `--extensionTestsPath` storage is in memory: progress can't be read in a live scenario.
- `scripts/package.js` packages `resources/` recursively since request 56 (dot folders included; a dot folder in a
  VSIX survives `cursor --install-extension`, probe 2026-12-09).

- Cursor's logs: locally one `window*/exthost` per window in the newest `%APPDATA%\Cursor\logs\<session>` that has
  one (a `cursor --install-extension` run makes a newer folder without it), a new
  `output_logging_<local time>_<id>` folder per extension host (each reload), `Cursor Plugins.log` appended across
  reloads; on a Remote-SSH host each reload adds an `exthost<N>` under `~/.cursor-server/data/logs/<session>/`.
  Team Plugins lines carry a UTC `[...Z]` time, Cursor Plugins lines local time then a UTC `[...Z]`.
  `extensions.json` records `metadata.installedTimestamp` (ms) per extension (Cursor 3.32, 2026-11-26, read while
  writing `scripts/live_check.py`).
- From Python on Windows, Git for Windows' `ssh` hangs once a command prints more than a few kB (a 186 kB `tar` never
  arrived); `C:\Windows\System32\OpenSSH\ssh.exe` works and reads the same `~/.ssh/config` (`live_check.py` uses it;
  against gnosis, 2026-11-26).

- Cursor's own parsers can be run without a window: `resources/app/node_modules/gray-matter` (4.0.3, js-yaml 3.14.1,
  the same as the agent host's bundled module 70890) calibrates a frontmatter check against what Cursor loads; the
  agent host's loaders (`cursor-agent-host/dist/main.js` + chunks) run under `ELECTRON_RUN_AS_NODE=1 Cursor.exe` once
  webpack's `require` is captured (the entry module itself throws "Cannot convert object to primitive value"; ignore
  it). Request 16, Cursor 3.32.4, 2026-11-26.

- Extension plugin hooks (request 28, Cursor 3.32.10, 2026-11-28, direct call to bundled module 72467's `Y_`
  with Node 24): the loader uses `hooks/hooks.json` by default, accepts a manifest's relative JSON path or a directory
  containing `hooks.json`, and accepts an inline config. A manifest's `hooks: {}` suppresses default discovery.
  Native configs use strict JSON, a positive integer `version` and supported event names. An unknown native event
  rejects the entire config. The loader can also convert nested Claude Code hook groups to Cursor event names.

- How Cursor applies a plugin rule or skill (read in `cursor-agent-host/dist/4846.js`, Cursor 3.32.4, 2026-11-27;
  YAML values run through Cursor's gray-matter): `To` picks `alwaysApply` (boolean `true` only: `"true"`, `yes` are
  strings) > non-empty `globs` (string split on commas outside `{}`, or a list) > non-empty string `description` >
  manual; skills go through `To` too (an `alwaysApply` skill becomes a whole-text rule and leaves the skill list);
  descriptions are cut to 1536 characters; the prompt itself is built on Cursor's server (not observable: wrapping,
  `disable-model-invocation`, subagent descriptions). Find it with `grep -o ".\{300\}alwaysApply.\{300\}" 4846.js`.
- In Git Bash, `cd "$UNSET_VAR"` succeeds and stays in the current folder: a probe written after `cd "$X" || cd <scratch>`
  lands in the repository. Use the scratchpad's literal path (2026-11-27).
- On Windows with standalone Node 24.22.3, `fs.openSync` allowed removal of the draft directory while the open file
  handle could still read its contents. The old test assumed the open handle kept the directory listed. A native
  `CreateFileW` hold with only `FILE_SHARE_READ` blocked removal, and `movePlugin` returned `leftover` after copying
  the draft. The tests simulate both a removal error and a directory still listed after removal returns.

- A Windows folder can be made case-sensitive without admin rights (`fsutil.exe file setCaseSensitiveInfo <dir> enable`,
  inherited by new subfolders; worked on the maintainer's Windows 11, 2026-11-28, request 25): set `TEMP`/`TMP` to such
  a folder to run case-sensitive test cases on Windows. So never expect a platform to decide case sensitivity in a
  test: compare with what the folder itself does (write `a`, look for `A`). Looking up a folder's own name in another
  case tests its parent's rule, not the folder's (Codex review of request 25): probe a name inside the folder, and
  test mixed setups (case-sensitive folder inside a case-insensitive one) when a design depends on the probe.

- On Git 2.47 for Windows, `git ls-tree -r -t --name-only HEAD` still lists `SKILL.md` after a local deletion.
  After committing the deletion, it still lists the skill directory when another tracked file remains. Check for
  the committed document itself to distinguish those cases (request 23, 2026-11-28).

- An MCP server of an extension-registered plugin gets `${env:VAR}` and `${VAR}` replaced from Cursor's own process
  environment (the one it was started with), in `args` and `env`; `${CURSOR_PLUGIN_ROOT}` becomes the registered plugin
  folder. VAR unset: `${env:VAR}` -> `""`, `${VAR}` stays literal (live probe: a temporary `test/live` scenario whose
  server writes its env and argv to a file, `TP_ENV_PROBE` set in the shell running `scripts/live-test.js`, which passes
  its environment through; isolated instance, signed out, Cursor 3.32.10, 2026-11-28, request 26). Not tested: `url`,
  `headers`, `command`, a signed-in Cursor with a per-plugin settings value.

- Git Bash's `sed -i` rewrote `extension.js` (a CRLF working copy, `core.autocrlf=true`) with LF line endings
  (2026-11-28, request 26; `grep -c $'\r'` went to 0). Harmless for git (it stores LF and the diff stat stayed the
  same), but edit with the Edit tool rather than `sed -i`.
- Git Bash's `grep -c $'\r'` prints 0 for a CRLF working copy (request 46, 2026-12-07: `lib/rename.js` gave 0 while
  `git ls-files --eol` showed `w/crlf` and `od -c` showed `\r \n`), so the entry above may rest on a wrong reading. Check
  line endings with `git ls-files --eol <file>` or `file <file>`, never that grep.
- Declared `skills`/`rules` (Cursor 3.32.10, 2026-11-29, request 30; `cursor-agent-host/dist/4846.js` modules 72467,
  75761, 2976 read, and `72467.Y_` run under Node 24 on fixtures): a declared kind replaces its default folder (and a
  root `SKILL.md`), per kind, even `[]`; `skills` string = direct subfolders with `SKILL.md`, array entry = that skill
  folder or `SKILL.md` file, else its direct subfolders; `rules` string = recursive `.md`/`.mdc`/`.markdown`
  (case-sensitive), array = files only, any extension; `..`, absolute, `://` or a link leaving the plugin skips that
  entry only; de-duplicated by normalised name, first wins. The manifest is the one `lib/hooks.js` `manifestOptions`
  picks.
- Default commands and agents (Cursor 3.32.10, 2026-11-29, request 31): Node 24 ran `cursor-agent-host/dist/4846.js`
  module `72467.Y_` on scratch fixtures. Both folders are recursive, including links within the plugin. Targets
  outside the plugin are skipped and cycles terminate. Extensions are case-sensitive, with `.txt` accepted for
  commands only. Declared paths, even empty, replace the default folder. The loader visits files before child
  folders and keeps the first normalized frontmatter name or filename stem. Workbench source also deduplicates
  commands by filename and sends only selected command bodies with arguments expanded. Subagent bodies and
  descriptions go into structured request context. Client inspection cannot establish server-side token costs.
- Isolated Cursor from the Codex test shell (3.32.10, 2026-11-29, request 31): `git clone` can fail with
  `missing config value GIT_CONFIG_VALUE_0` when Cursor drops empty environment values. Passing the existing
  numbered config in Git's single-quoted `GIT_CONFIG_PARAMETERS` preserved it. `git config --list --null` matched
  before launch and all four isolated scenarios passed after the retry.
- Other plugins in Cursor (Cursor 3.32.24 & `gnosis` server `0d3b96e4`, 2026-11-30, request 35; bundle read of
  `cursor-agent-host/dist/{3185,4846}.js`, `workbench.desktop.main.js`, and Node 24 runs of `72467.Y_`/`72467.wp`):
  marketplace plugins cache at `~/.cursor/plugins/cache/<slug>/<pluginId>/<version>/` with `.cache-complete` and no
  on-disk enabled list (disabled plugins stay cached; fallback picks newest `.cache-complete` `mtimeMs`);
  `~/.cursor/plugins/local/<name>/` loads direct non-dot folders with any manifest or none and rejects external
  symlinks/junctions; Claude Code plugins read `~/.claude/plugins/installed_plugins.json` filtered by `enabledPlugins`
  in user and workspace `.claude/settings{.local,}.json` (gated by internal `storageService` key
  `thirdPartyExtensibilityEnabled`, not `workspace.getConfiguration()`); all three use `72467.Y_` and run under the
  remote `os.homedir()` on Remote-SSH.

- Git refuses a ref below another (`refs/x/wip` exists -> `update-ref refs/x/wip/y` fails "cannot lock ref ...
  exists"), on the server's branches too: a plan that keeps refs named after branches flattens the name (request 40
  review, 2026-12-06, git 2.47 `update-ref` in a scratch repository: `old/wip%2Fx` beside `old/wip` works).
- `git check-ref-format --branch @{-1}` exits 0 and prints the previous branch's name: a name is valid only when the
  output equals the input (request 40, git 2.47).
- `git branch -M <current> <new>` leaves the working tree, index and untracked files as they are, moves
  `branch.<old>.*` to `branch.<new>.*` (merge still names the old branch: set the upstream before the rename),
  silently overwrites a local `<new>` and merges that branch's config section into the moved one (two `merge` values:
  delete `<new>` first, then `-m`), and fails on a detached HEAD; a lease push of a raw hash (`<hash>:refs/heads/<new>`) updates `refs/remotes/origin/<new>`;
  the empty lease push of a commit the server's branch already has prints `Everything up-to-date`, exit 0 (request 41,
  git 2.47 scratch repositories, 2026-12-06).
- In a single-folder workspace (`vscode.workspace.workspaceFile === undefined`), `ConfigurationTarget.Workspace` and
  `ConfigurationTarget.WorkspaceFolder` read (`inspect(...).workspaceValue` / `workspaceFolderValue`) and write the same
  `<folder>/.vscode/settings.json`: clearing `workspaceValue` right after writing `workspaceFolderValue` erases what was
  just written unless guarded by `if (vscode.workspace.workspaceFile)` (request 42, isolated Cursor live run, 2026-12-06).
- `vscode.workspace.getConfiguration(...)` returns a snapshot: its `inspect()` doesn't see an `update()` made after it
  was created. A plan that walks settings scopes and writes as it goes must ask for each scope's configuration when it
  reaches it, not up front (request 64 review, 2026-12-12; from the VS Code API's documented behaviour, not probed).
- A project branch override always gets its own clone `<canonical>+<sha8(projectBranch)>`, even when it names the
  branch the global clone already follows: a project pinning `stable` while the global branch is `stable`, or pinning
  `main` while the global entry follows the default `main`, makes a second clone of the same branch beside the global
  one (and each pinned branch its own: `stable` then `beta` leaves two `+` clones). Nothing deletes them
  (request 42, `listRepos` probe, Node 24, 2026-12-06).
- Win32 secondary desktop (`CreateDesktopW` + `STARTUPINFOW.lpDesktop = "WinSta0\\<name>"` + Job Object with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) runs isolated Cursor without showing windows or needing GPU flags: 19/19 passed
  in 94.0 s with `--jobs 3` (Cursor 3.33.23, Windows 11, 2026-12-07, request 50). Agent shells on `exebox-*` desktops
  see `GetForegroundWindow() === 0`, so zero focus steal on `WinSta0\Default` requires a hand check from a normal
  terminal.

- git reads `$XDG_CONFIG_HOME/git/ignore` and `attributes` (else `~/.config/git/...`) even when `GIT_CONFIG_GLOBAL`
  points elsewhere; `GIT_CONFIG_GLOBAL` does replace `$XDG_CONFIG_HOME/git/config` (Git 2.47 for Windows, scratch repo
  with `git status --ignored` and `git check-attr`, 2026-12-07, request 47). `scripts/test.js` therefore sets
  `XDG_CONFIG_HOME` to a missing folder too: a test that swaps in its own global config stays isolated.

- Live scenarios (isolated Cursor 3.x, 2026-12-07, request 49 probes in a scratch copy, each run twice): a scenario's
  `folders` opens `ws/team.code-workspace`; a `showWorkspaceFolderPick` answered with the runner's
  `workspaceFolders[i]` is accepted by the extension; `updateWorkspaceFolders(1, 1)` keeps the extension host (removing
  folder 0 restarts it: not probed, never do it). `GIT_CONFIG_COUNT`/`KEY_0`/`VALUE_0` in a scenario's `env`
  (`url.<bare>.insteadOf`) reach the extension's git, so a hosting URL clones from a local bare; such a row's
  contextValue gets a `.pullRequest` suffix.

- Shared live launches (Cursor 3.33.34, 2026-12-08/09, request 52 probe scenarios through `scripts/live-test.js`):
  with `--extensionTestsPath`, `restartExtensionHost`, `reloadWindow` and `vscode.openFolder` all make Cursor quit
  0.1 s later, so scenarios chain only by restarting the extension in place (`hook.shutdown()`, `require.cache` under
  the repository dropped, `activate` with a substitute context: 12-23 ms, whole switch 0.4-0.6 s). A registered
  plugin folder (with MCP servers) stayed `EPERM` for 30 s after `removePlugin`: one storage folder per scenario.
  `ws/.vscode/settings.json` rewritten or deleted from outside shows in `inspect().workspaceValue` after 0.2-0.4 s
  (polled every 200 ms, two runs); a Global `update()` resolves in about 30 ms.

- A scenario chained after another in the same launch gets `activate` with the runner's substitute context
  (`test/live/runner.js`): only `extension`, `extensionMode`, `globalStorageUri`, `logUri` and `subscriptions`. Read
  the extension's folder as `context.extension.extensionPath`, never `context.extensionPath` (undefined there: request
  56's `sample` scenario passed alone and failed at position 2 of a launch, `node scripts/live-test.js sample x5 --jobs 3`,
  2026-12-09). Run a new scenario several times with `--jobs` so that some runs are chained.
- Disabling Cursor's built-in extensions in the live launches is not worth it (request 54 probe, Cursor 3.33.34,
  2026-12-09, a scratch worktree whose `scripts/live-test.js` added `--disable-extension <id>` per id; boot = spawn to
  the runner's `run()` from `summary.json` and `result.json`, 3 alternating `startup --jobs 1` runs per list, full
  suites with `--jobs 3`). The arguments take effect (`exthost.log`: 12 extensions activated instead of 24, no
  dependency errors). Disabling 14 (`cursor-retrieval`, `cursor-always-local`, `cursor-shadow-workspace`,
  `cursor-browser-automation`, `cursor-computer-use`, TypeScript, Emmet, `debug-auto-launch`, `markdown-math`,
  `extension-editing`, `github`, `github-authentication`, `git`, `git-base`): boot 4866 -> 4731 ms (-0.13 s), and
  `walkthrough` fails every time (`git.path is not a registered configuration`: `vscode.git` contributes `git.path`).
  Keeping `vscode.git` and `vscode.git-base` (`git` and `github` depend on it): 21/21 in 3 of 3 full suites but boot
  4854 ms (-0.01 s), wall time 67.2 s against 68.7 s (medians of 3 and 8 runs). Under the 0.5 s per launch bar:
  dropped, don't probe again unless Cursor's boot changes a lot.

- `normalizeUrl` resolves a relative path against the current folder (and, on Windows, `/x` against the current drive).
  To find which frozen outputs depend on it, run from two folders several levels deep on different drives: from
  `C:/Windows` and `D:/git`, `../a` gave the same `file:/a` and looked independent (request 65, Node 24, 2026-12-12).

- Managed copy probes (request 66, isolated Cursor 3.34.8 Windows, 2026-12-13, temporary startup scenarios).
  Cursor Plugins.log recorded 20/20 successful reloads 1.02–1.44 s after adding or removing individual
  skills, rules, commands, agents and hooks. Agent host dist/5675.js calls 48577.Y_ again. This establishes
  rediscovery only. A stdio server removed for 6.5 or 36.5 s then restored with changed arguments ran the
  new command within 1.2 s in four trials. Watch the MCP census and server markers. Cached tool JSON
  remained after the removed process got EOF at 31 s. Rapid changes before rediscovery remain untested.
  A sibling script at `${CURSOR_PLUGIN_ROOT}/../shared/run.py` launched twice from the original clone.
  Keep scripts inside each plugin so they travel with its copy.

- `t.git` in a live scenario never throws: check its `code`. A `git checkout` refused because the extension's `git status`
  held `.git/index.lock` failed in silence in 4 of 8 parallel runs and the scenario timed out later (request 67,
  2026-12-14; that status has `GIT_OPTIONAL_LOCKS=0` since).
- Cursor and the catalog take inline manifest hooks only as `hooks: { version: 1, hooks: { <event>: [...] } }`: a bare
  event table gives no `<plugin>/hooks` item (`readCatalog` in a script, request 67, 2026-12-14).
- `activate` runs its first `refresh({ sync: true })` before any apply: `descs`, `catalogs` and the fields of `stateOf()` that an
  apply fills are still empty in a sync callback. A plan that reads them there must say where the start gets them
  (request 60, read in the code; the live hook `startupSync()` reproduces it, 2026-12-14).
- A server that writes a marker shows what Cursor started: `command: 'node'`, `args: ['-e', <appendFileSync of argv>, marker, 'v1']`
  in a plugin's `mcp.json` ran within seconds in isolated Cursor, again after its entry changed (`pausing.live.js`, 2026-12-14).

## Implementer lessons
<!-- One line per project-specific mistake seen in review. -->

- A `continue` for "none of its items is listed" belongs inside the case the plan ties it to: placed after it, every plugin
  with declared MCP servers skipped its hooks and skills, and no test had such a plugin with another change (request 60).
- A window opened or reloaded after a push checks for updates and asks first: hand checks of an update need both windows open
  and reloaded before the push. `live_check.py status` shows when each window's extension host started (request 60, 2026-12-14).
- Release builds of Cursor refuse `--remote-debugging-port`: what the view draws can only be seen by the user or read through the
  hook (`toggles`, `rowColor`), not from the window (request 60, 2026-12-14).
- GitHub's `windows-latest` (4 vCPUs, Git 2.56.1, 2026-12-07) has native git in `Git\ucrt64\bin`, not `mingw64\bin`
  (a missing folder on `PATH` fails silently; find it with `git --exec-path`), and `Git\bin\git.exe` (a launcher) first
  on `PATH`. Suite timings there vary by about ±30% between runners with the same configuration: compare medians of
  several jobs, never one run (request 45, throwaway-branch runs 47913918931 and 47915227691).
- A live scenario cannot reproduce what Cursor does after a window reload: with `--extensionTestsPath` storage is in memory.
  Use a helper extension on `*` that runs `workbench.action.reloadWindow`, without `--extensionTestsPath`, on a hidden
  desktop (`scripts/win_desktop_run.py`); console errors show only with `--enable-logging=stderr` (request 68, Cursor
  3.34.14, 2026-12-14). `treeView.visible` stays false in a blank side bar and when the section is collapsed.
