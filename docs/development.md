# Team plugins: development notes

Notes for people working on the extension: how it works inside, platform details and known limits that the README
leaves out. The code-level reasons ("why the code is shaped this way") are in `code-shape.md`, the test commands in
`AGENTS.md`.

## Building and releasing

- Install Node 24, the major version inside Cursor's runtime and the one CI uses. On Windows, the exact match for
  Cursor 3.31: `winget install --id OpenJS.NodeJS.24 --version 24.22.1 --exact`.
- Build the VSIX: `node scripts/package.js` (writes `dist/cursor-team-plugins-<version>.vsix`).
- Changes are made on a branch and merged into `main` when ready (see `AGENTS.md`). Before the merge, the suite
  passes on Windows and on Linux: `python scripts/live_check.py test --host <ssh host>` runs it on this machine and on
  a Linux host at once, on the working tree, and fails if either run fails; the lint runs in the pre-commit hook. The
  branch is not pushed: CI on `main` only confirms. When CI fails where both runs passed, find out why the
  environments differ before changing anything on `main`.
- Release from `main` after the merge and local checks. Bump `version` in `package.json`, commit with subject
  `Release: v<version>`, and create the tag (`git tag v<version>`). Push both refs in one operation
  (`git push --atomic origin refs/heads/main refs/tags/v<version>`). This uses the maintainer's Git credentials
  for commits that update `.github/workflows/`. The `main` push starts one workflow run. After both check jobs
  pass, it calls `.github/workflows/release.yml` in that run. A tag push alone starts no workflow.
- The release job matches the commit subject to the version in `package.json` and builds the VSIX with Node 24.22.1
  so retries use the same ZIP compressor. `scripts/check_vsix.py` checks that file before anything is published: a
  problem stops the job. `scripts/release.py` checks that the tested commit is on `origin/main`,
  including when `main` has advanced, and that the remote version tag points to that exact commit. If the branch
  push omitted the tag, push the tag and rerun the failed release job. The helper uses `GITHUB_TOKEN` to create the
  GitHub release if needed and uploads the VSIX if missing. It publishes an existing draft once the asset is
  available. If an asset with that filename already
  exists, the helper checks its upload state, size and SHA-256 digest, downloading the asset when GitHub gives no
  digest. An incomplete or different asset stops the job for inspection. The workflow then publishes to Open VSX,
  which Cursor's marketplace mirrors (a new extension appeared there about 7 minutes after Open VSX listed it;
  new versions of existing extensions show up at once). When the Open VSX step fails (outage, expired `OVSX_PAT`),
  re-run the job. The existing GitHub asset stays in place and the fresh build goes to Open VSX after verification.
  `python scripts/release_test.py` exercises these decisions on a local bare Git remote with stubbed GitHub commands.
- Open VSX setup (done once): an open-vsx.org account signed in with GitHub, linked to an Eclipse Foundation account
  with the publisher agreement accepted; the namespace `mathieugun` (equal to `publisher` in `package.json`); an access
  token stored as the repository secret `OVSX_PAT`. Without the secret the workflow only makes the GitHub release.
- The README is the extension's details page in Cursor and on Open VSX: a change reaches users with the next release.

## JavaScript lint

- Download standalone Biome 2.6.9. Use `biome-win32-x64.exe` on Windows x64 or `biome-linux-x64` on Linux x64.
  On another supported architecture, choose the matching asset. Rename it to `biome.exe` on Windows or `biome` on
  Linux. On Linux, run `chmod +x biome` in the directory containing the binary. Put that directory on `PATH` and
  check the version with `biome --version`. [Biome 2.6.9 release](https://github.com/biomejs/biome/releases/tag/%40biomejs%2Fbiome%402.6.9)
- Run `biome lint --error-on-warnings extension.js lib opencode scripts test` from the repository root. This read-only check
  uses Biome's recommended correctness rules, with undeclared variables and unused bindings treated as errors.
  Warnings, such as unused function parameters, fail the check too: remove the parameter, or prefix it with `_` when
  its position is needed.
- Enable the pre-commit hook once per clone (its worktrees share the setting): `git config core.hooksPath .githooks`.
  It needs Python 3 on `PATH`, as `python3` or as `python` (the hook picks `python3` first, so Windows, where only
  `python` is there, works too), lints the files on disk (not only what is staged), and does nothing on a branch that
  has no `.githooks` folder.
- Claude Code runs the pre-commit hook too when an agent or a subagent is about to finish (`.claude/settings.json`,
  `.claude/hooks/lint.py`): a failure is handed back to the agent, once per stop, so it can't loop.
- `.github/workflows/checks.yml` runs the same lint command on Ubuntu on every branch push, including releases. CI
  verifies the Linux binary's SHA-256 before running it. Lint still runs after a test failure unless the job is
  cancelled. The last step, `Python checks`, runs `scripts/live_check_test.py`, `scripts/check_vsix_test.py` and
  `scripts/release_test.py` on the three systems.

## Tests

- **Unit tests** (`scripts/test.js`, `test/*.test.js`): one file per module, `node:test`, only local bare git
  repositories, no network. Repeated git fixtures are built once per test file and copied (`copyFixture` in
  `test/helpers.js`): a template folder made by a build function the first time a key is asked for, then for each test
  an `fs.cpSync` copy in its own temporary folder, with the template's folder name replaced in every file outside the
  folders named `objects` (remote URLs, reflogs), so no git call is made. Not supported in a fixture, since a copy would
  still point into the template: a working-tree folder named `objects` that holds a path, `objects/info/alternates`
  (`git clone --shared` or `--reference`), and symbolic links (copied with their target unchanged). The templates are removed when the test process
  exits. An interrupted run (Ctrl+C, a killed process) leaves its `team-plugins-*` folders behind: `scripts/test.js`
  first removes those in the temporary folder that are more than an hour old (`removeOldTempDirs`), so a suite running
  at the same time keeps its own. A copy's index holds stale stat data: porcelain commands refresh it, `git diff-files`/`diff-index` need
  `git update-index --refresh` first. Heavy git suites are split so `node --test` runs them in parallel:
  `contribute` (`contribute`, `contribute-branch`, `contribute-links`, `contribute-links-sync`, `contribute-merge`,
  with `contribute-helpers.js` and `contribute-links-helpers.js`), `sync` (`sync`, `sync-files`, `sync-server`, with
  `sync-helpers.js`), and OpenCode (`opencode-manager`, `opencode-manager-sync`, `opencode-manager-safety`,
  `opencode-local`, `opencode-local-watch`, with `opencode-helpers.js`). Git process starts are 7–10× slower on
  Windows, and the slowest file sets the suite's wall time. By default `scripts/test.js` orders test files largest
  first (tie-broken by name) so the heaviest files start right away and Node's round-robin `--test-shard` balances
  shards without a manual file list, and runs at least 8 files at once (`--test-concurrency`, Node's default is one
  less than the cores). On Windows CI (`checks.yml`), the suite is sharded across two runners (`--test-shard=1/2`,
  `2/2`), `TEMP`/`TMP` point into `$RUNNER_TEMP` (on the local `D:` SSD instead of the slower `C:` OS disk; 2–3.4×
  faster file I/O), native `Git\ucrt64\bin` is prepended to `PATH` (skipping the `Git\bin\git.exe` launcher shim,
  saving ~7 ms per git call), and the three Python test scripts run in parallel. CI runs checks on Ubuntu
  and Windows with Node 24 on branch pushes, including releases. Not on macOS: on 2026-12-29 and 2026-12-30 GitHub had
  no macOS machine to give, cancelled the job after 15 minutes without starting it, and so failed the run, which would
  also stop a release. The maintainer's Mac covers it: `live_check.py test` there runs the suite on macOS and Linux.
  **Keeping tests fast when adding new ones:** avoid spawning Git in unit tests when pure JS or filesystem fixtures
  suffice. When multiple tests share the same starting Git state (bare origin, work clone, initial commit/push, synced
  managed clone), cache the template with `copyFixture` (`test/helpers.js`) or reuse `cachedTestRepo`/`cachedClone`
  (`test/opencode-helpers.js`) rather than rebuilding it from scratch in every test (only tests whose subject is the
  initial clone/init itself should build from scratch). Keep individual Git-heavy test files modest (~15–20 tests or
  under ~1,000 Git spawns); split by topic before one file becomes the critical-path bottleneck on Windows.
  `scripts/test.js` is the only entry point (full and focused runs, CI and `live_check.py test`). It requires git (it
  exits 1 with a message otherwise, so no test skips for a missing git) and runs the files with a test-owned global git
  config and without any inherited `GIT_*` variable. The config holds only `maintenance.auto = false` (a push starts a
  background maintenance whose `objects/maintenance.lock` could vanish while `copyFixture` copies the repository), and
  `core.excludesFile` and `core.attributesFile`, pointed at a missing file, because git reads the XDG `ignore` and `attributes` files whatever
  `GIT_CONFIG_GLOBAL` says; `XDG_CONFIG_HOME` is also set to a missing folder, so a test that supplies its own global
  config (the identity tests, `test/remote-helpers.js`) doesn't read them either. It has no identity, as on CI; the
  system config stays, as users have it. `node scripts/test.js contribute sync --test-name-pattern=push` runs two
  files with a filter (test files by name or path; Node's flags that take a value as `--flag=value`, refused without
  the `=`). A direct `node --test test/x.test.js` skips that setup.
- **`scripts/check_vsix.py`** (stdlib Python, not packaged) checks a VSIX on its own: the ZIP and its CRCs, that
  `[Content_Types].xml` and `extension.vsixmanifest` are well-formed XML, that every asset and the icon the manifest
  names are in the file, and that every entry has a content type. Without an argument it builds the working tree's
  VSIX first. `scripts/zip.js`'s `readZip` doesn't check CRCs, so a ZIP writer that emitted zero CRCs passed
  `test/package.test.js` (which keeps the required-file and excluded-file checks). CI runs
  `scripts/check_vsix_test.py` (its `unittest`, with one broken copy per check) in the Python step, and the release job runs
  the checker on the VSIX it is about to publish.
- **`test/remote.test.js`** stands in for a real server, with real git: a fake ssh script (`test/fake-ssh.js`, set
  through `core.sshCommand`; it prints the real ssh messages for an unknown or changed host key and a refused login, or
  stays silent) and a node `http` server that runs `git http-backend` behind basic auth (`test/remote-helpers.js`). It
  covers the classified failures, the idle limit (`idleMs`, shortened to 1.5 s) and the process tree kill, a missing or
  refused credential, a wrong URL or branch, an offline server (`127.0.0.1:1`), a valid clone and update, and a push
  refused by a hook or by a read-only server. git is isolated from the user's configuration through environment
  variables (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL`, `HOME`), so Git Credential Manager and `known_hosts` are never
  used. The server runs in the test process: a synchronous git against it would deadlock, use only `makeGit`.
- **`scripts/live-test.js`** runs scenarios in isolated Cursor instances (own profile with Cursor's updates off, own extensions folder, nothing
  installed, the user's profile untouched). A scenario is `test/live/<name>.live.js`, exporting `{ timeoutSec?,
  launch?, setup(ctx), run(t) }`: `setup` runs in the script's process (it builds repositories with `ctx.makeTestRepo`
  and returns the `settings` written to the profile, optional `workspaceSettings`, `folders` (`[{ name, settings }]`: a
  multi-root workspace, opened as `ws/team.code-workspace` with `workspaceFileSettings` as its settings; a scenario
  never removes the first folder, which restarts the extension host; it requires `launch: 'own'`), `env` (also git
  settings for the launch, e.g. `url.<bare>.insteadOf` so that a hosting URL stays local: `merge-default`) and `data`)
  and `run` runs in Cursor's extension host, where `test/live/runner.js` gives it `t` (`vscode`, `assert`, `hook`,
  `data`, `step`, `waitFor`, `idle`, `find`, `git`, `messages`, `noSpinner`, and the readers of Cursor's own logs:
  `pluginsLog`, `mcpLogs`). `waitFor` polls its predicate every 50 ms, and waits 200 ms after a poll that ran `t.git`
  (a git process per poll). `launch: 'own'` keeps the scenario alone in its Cursor launch (a multi-root scenario:
  a launch can't switch its workspace), `launch: 'first'` lets it run only as the first scenario of a launch
  (`startup`: it checks a real start, and `t.mcpLogs()` of a later scenario would hide logs that already exist); any
  other value is a usage error. The window closes when the runner finishes, and Cursor exits with code 0 even when it
  fails, so the runner writes `result.json` of each scenario run.
  - **Shared launches**: each worker keeps its Cursor (a launch) and runs scenarios one after another. After a passing
    scenario the runner shuts the extension instance down (`hook.shutdown()`), asks the launcher through `w<M>/ch`
    (`ask-<n>.json`, answered by `answer-<n>.json`, both polled every 100 ms) for the next scenario that can join, and
    restarts the extension in place: the environment restored and set (on Windows a variable is the same in any case),
    the user settings set (the tracked `teamPlugins.*` keys, `git.path` and the keys of both scenarios' `settings`: any
    other is cleared), the workspace settings waited for (the `resource` keys and both scenarios' `workspaceSettings`), the editors closed, the modules reloaded and `activate` called with a substitute
    context. A storage folder per scenario (`ud/User/globalStorage/<publisher>.<name>-<NN>`), because a registered
    plugin folder stays locked until Cursor exits. A failed or timed-out scenario ends its launch (the kill timer covers
    the scenario running now) and the queue goes on in a new one. The first scenario of each launch is a real start. A
    later scenario's `env` reaches only the extension host (`process.env`), not Cursor's main process or the MCP
    servers it starts: a scenario that needs that declares `launch: 'first'`. From the second scenario of a launch on,
    `t.pluginsLog()` and `t.mcpLogs()` return only what its own instance logged.
  - Root: `%TEMP%\tp-live` (short: under a long path git hits MAX_PATH), with `gitconfig` and `durations.json` (the
    seconds of each scenario's last passing launch) and one folder `s<N>` per run slot. A slot's `lock` holds the pid
    of the run using it, so two invocations at the same time use `s1` and `s2` and never share folders; the lock of a
    run that is gone is taken over. In a slot, `w<M>/` is one worker's `ud` and `ext` (profile), `repos/<NN>` (one
    fixture folder per scenario run), `ws` (the workspace folder, emptied before each later scenario of a launch) and
    `ch` (the ask/answer files), all wiped before each launch, and `out/` (wiped at the start of the run) holds
    `<NN>-<name>/` per scenario run (`NN` its position in the requested list, so a scenario given twice has two
    folders) with `result.json`, `data.json` and, on failure, `logs/` (Cursor's newest session), `cursor.log` (the
    launch's output) in the folder of the launch's first scenario, and `summary.json` of the run. The paths are
    fixed, never random, because of the next point.
  - Outside the temp folder it writes only `~/.cursor/projects/<slug of each worker's ws>` (Cursor makes it for any
    workspace path; leave it): the fixed paths bound it to one folder per slot and worker.
  - Usage: `scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>] [--visible]`; Cursor is `CURSOR_EXE`,
    else the runtime that runs the script, else the default install (Windows; macOS as `Cursor.app` or `Grok Build.app`).
    `--jobs` (default `DEFAULT_JOBS` in the
    script) runs that many workers at once, each with its own folders and Cursor instance, longest first by
    `durations.json` (else the scenario's `timeoutSec`, else 90 s); `--jobs 1` keeps the requested order except that
    `launch: 'first'` scenarios go first (with any `--jobs`), for diagnosis. `--timeout` overrides the `timeoutSec` of
    every scenario. On Windows each worker launches Cursor on its
    own hidden Win32 desktop (`tp-live-<slot>-<worker>`) through `scripts/win_desktop_run.py` (stdlib Python, Job Object
    with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` for clean process-tree teardown), so Cursor windows don't appear or steal
    focus. On macOS each run launches a copy of Cursor that can't take the focus and shows no window
    (`scripts/mac-background-app.js`: `LSBackgroundOnly` in its `Info.plist`, signed locally), made in the slot's `app`
    folder and removed at the end; the installed app is only read. `--visible` runs on the user's desktop for diagnosing
    a scenario by eye (no-op on Linux). The launcher
    kills Cursor at the timeout of the scenario running now and tells the runner a deadline `min(10 s, 25%)` earlier
    (`TEAM_PLUGINS_LIVE_DEADLINE`, and `deadline` in the answer of a later scenario), so the runner can save its result
    first. Ctrl+C on the launcher leaves the Cursor windows open and the slot's lock
    behind (the next run takes it over once the pid is gone).
  - Results and timings: every scenario run gets a token (`TEAM_PLUGINS_LIVE_RUN`, or `run` in the answer of a later
    scenario) that the runner writes into its `result.json` as `run`. A missing or unparsable result, one that isn't a
    runner result, one with another run's token (a leftover of an earlier run can't pass), a passing one with a
    `shutdownError` (the instance could not be shut down) or a Cursor that can't start each fail that run. The `PASS`
    line splits the time into setup (wipes, fixtures), start (the spawn to the scenario's `run`: Cursor, the extension's
    activation and the scenario's loading; `restart` instead from the second scenario of a launch on, from the answer
    to `run`), steps and shutdown. What a scenario does before its first `t.step` is a step of its own,
    `(before the first step)`, in the timings only (a failure line names the scenario's own last step). At the end
    `Slowest steps:` lists the five longest steps of
    all runs (`idle`, `wait` and `git` are the time spent in `t.idle`, `t.waitFor` and `t.git`; a `git` inside a
    `waitFor` counts in both; a step with several idle calls lists them: `idle 1.6 = 0.7 + 0.9`) and the last line
    the wall time, workers and launches; `out/summary.json` has the same per run (each step's `idleCount` and
    `idleCalls` in ms too), with its `launch` (`<slot>-w<M>-<k>`) and `position` in the launch.
  - Git environment: `gitconfig` is the test-owned global git config for the fixtures built by `setup` and for
    Cursor (`GIT_CONFIG_GLOBAL`). `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>` and
    `GIT_CONFIG_PARAMETERS` of the caller are removed (Cursor drops empty values and then fails with `missing config
    value`); the system config stays. A scenario's `env` wins over the launcher's.
  - Profile (2026-12-07, Cursor 3.33.23, `branches` and `updates`): `t.idle()` took 1.4-1.8 s per call (the watcher's
    1 s debounce, the apply, then 300 ms quiet in the hook's `idle`), 17 of the 31 s of `branches` and 12.5 of the 21 s
    of `updates`; `t.git` is at most 0.5 s per step. Since request 53 the runner sets the debounces to 200 ms (apply)
    and 100 ms (plugin copies) through the hook's `debounce`, and `idle` also waits for a pending watcher restart
    (docs/code-shape.md says why): an idle call now takes 0.3-1.1 s. Full suite with `--jobs 3` (Cursor 3.33.34,
    2026-12-09, 21/21 in every run): 84.4, 83.3 and 83.9 s before (88 s of the 175 s of summed step time in
    `t.idle()`), 70.1, 70.0 and 69.8 s after (51 of 136 s); 55.8 s with `--jobs 5` (62.7 s before).
    Request 54 (same machine and Cursor, 2026-12-09, `--jobs 3`, 21/21 in every run, medians of 8 runs before and 3
    after): polling `t.waitFor` every 50 ms took the summed wait time from 46.0 to 40.2 s and the wall time from 68.7
    to 68.2 s (68.2, 67.7, 69.4); with the work before the first step counted as a step, `hooks-and-scripts`' restart
    went from 1.3 to 0.1 s and `create-repo`'s from 0.6 to 0.15 s. Turning off Cursor's built-in extensions the
    scenarios don't use (`--disable-extension`) saved 0.13 s per launch at most and broke `walkthrough` (`vscode.git`
    registers `git.path`), so it isn't done (numbers in `.claude/implement.md`). The scenarios keep their idle waits: each one left guards
    a command or an assertion that nothing else happened, and `t.git` keeps using `git` (a native `git.exe` would test
    another Git than the one users run).
    Full suite, same machine (16 logical cores, Windows, Cursor 3.33.23, 2026-12-07), 19/19 in every run: 264.9 s
    with `--jobs 1`; 137.8, 136.9 and 138.6 s with `--jobs 2`; 101.8 and 102.0 s with `--jobs 3` on the visible desktop,
    and 94.0 s with `--jobs 3` on hidden desktops. Three windows at once add about 0.8 s to each launch's start (5.1 s
    to 5.9 s for `startup`). With shared launches (Cursor 3.33.34, 2026-12-09, 21 scenarios, 21/21 in every run): 84.0,
    84.9 and 84.8 s with `--jobs 3` (4 launches); 71.1 and 70.1 s with `--jobs 4`; 62.7 s with `--jobs 5` (6 launches),
    hence `DEFAULT_JOBS = 5`. One launch per scenario on the same day, before the change: 118.0, 119.2 and 119.7 s
    with `--jobs 3`, 100.0 s with `--jobs 4`. A restart between two scenarios takes 0.1-0.6 s instead of a 5-8 s
    boot. On another machine (or a CI runner) measure again and pass `--jobs`.
  - Two runs that take over the same dead slot lock in the same instant can both end up in that slot (one removes
    the stale lock just after the other created its own): only right after a crashed run, within milliseconds.
  - To add a scenario: create `test/live/<name>.live.js` (it must not `require('vscode')`; `run` gets it as `t.vscode`).
    It must leave nothing that influences the next scenario of the same launch: restore what it changes in
    `process.env` and `hook.respond`, close its servers and keep no module-level state; a scenario that fails only
    after another one is fixed (the scenario or the reset in `test/live/runner.js`), not isolated with `launch`.
    Answer dialogs with `t.hook.respond(fn)` and read what was shown with `t.messages(kind)`: use **Sync now**
    (`teamPlugins.syncNow`) to get an error message reliably (a sync that isn't user-initiated shows it once, and the
    check after a settings change only when the window has focus).
  - The hook (`activate`'s return value in Test mode only): `calls`, `reveals` (tree node ids revealed by `revealRepo` and by
    **Show**), `toggles` (`+<id>` / `-<id>` of the rows opened and closed), `viewVisible`,
    `selection` (the ids selected in the view), `refreshDuringReveal` (the next `reveal` of `lib/revealRow.js` is
    followed by a refresh),
    `clearCalls`, `setupTree` (the rows of My setup, as `tree` has those of Catalog), `setupVisible`,
    `setupSelection`, `invoke` (runs a command on a row of either view), `respond` (the scripted answers of
    the recorder that replaces `ui`, including `writeClipboard`), `handleUri` (delivers a URI string to the registered
    URI handler), `idle` (nothing in flight for 300 ms), `debounce` (`{ applyMs, copyMs }`: the watcher debounces,
    set by the runner after each start), `shutdown` (ends the instance for the next scenario of the
    launch: idle, `deactivate`, the subscriptions disposed in reverse), `tree` (labels, descriptions, tooltips,
    icons, checkbox states), `open` (runs a node's file-opening command), `check` (ticks or unticks a node like a
    click), `registrations`, `diagnostics` (the
    problems published to the Problems panel, by path), `decoration`, `rowColor` (the colour of a row, by id), `badge` (the
    number on the view's icon), `updates` (a repository's counts, marks and removed items), `states` (per repository),
    `status` (the status bar entry: text, tooltip, accessible label and command), `logLines`, `gitCheck` (the result of the last **Check git**), `storage` and `logUri`.
  - Scenario `my-setup`: two repositories with a skill of the same name. Active items and the counts against the
    registered folders, a window that starts while another one syncs, Untick and Undo in My setup, Reveal in Catalog
    with everything collapsed, a repository that opens once for its first local change (and never reads its changes
    as none while git runs), a conflict and a pause followed from Needs attention, and an Undo of a server that an
    update changed meanwhile.
  - Scenario `status-bar`: the entry and its picker against My setup's rows, with one preset and more, additions of one
    name, a sync that never ends, offline, paused code, a conflict, a failed copy, a damaged setup, the first sync of a
    window, nothing configured and drafts only. The test `ui` records `focusEditor`, so it shows when the focus is
    taken, not where it goes on screen. No API has no scenario: `test/statusBar.test.js` covers its text and label.
  - Scenario `temporary` covers an overlapping team and personal preset, exclusions, Keep, a team edit,
    changing the base, the copies Cursor received, cancellation, a pending edit, a fresh session and a paused server.
  - Scenario `walkthrough`: **Get started** opens the walkthrough tab (`Walkthrough: Team plugins`, run again until it
    shows: Cursor registers the walkthrough a few seconds after startup, and before that the command opens the generic
    Welcome tab), then **Check git** with the machine's git and with a `git.path` that doesn't exist. Step completion
    can't be tested live: with `--extensionTestsPath` Cursor keeps its storage in memory, so a scenario can't read
    the walkthrough's progress.
  - Scenario `sample`: **Try the sample catalog** follows the bundled catalog as a local repository (copied into
    storage, row revealed, message and button), ticking `review` registers it, trying again keeps an edited file and
    restores a deleted one, **Open the sample project** reaches `ui.openFolder`, **Remove repository** unregisters it.
  - Scenario `create-repo`: **Create team repository** over the open folder and a second project (a variant rule that is
    compared then merged by hand, an identical skill, an MCP server with a token), pushed to an empty bare repository
    created with `-b trunk`, then **Replace the originals**; a second run is cancelled at the list. The preview tab
    shows a moment after `markdown.showPreview` resolves (the scenario waits for it). The files moved to the trash go to
    the real recycle bin (the isolated instance shares the user's home).
  - Scenario `invite-link`: **Copy invite link** copies a `cursor://` link (`writeClipboard`), opening it while already
    configured reports it without duplicating settings, opening a new repository's link can be cancelled or confirmed
    (cloning with plugins unticked), and invalid links warn without changing settings. The link also carries `preset`
    (the modal names it, the picker after the clone shows it first); the same link for a repository already followed
    opens the picker instead of the "already configured" message, and an unknown preset says so in the picker.
  - Scenario `presets` covers copying a team preset, reviewing new servers, saving and replacing a team
    preset after preview, removal, invite links and the picker after adding a repository or a local clone.
    `test/live/open-git-server.js` serves the repository for this scenario and `invite-link`.
  - Scenario `personal-presets` opens the picker from the active name, copies a team preset, saves a
    cross-repository selection and receives an update to the original. It exercises management and
    cancellation with another project recorded in the same setup file.
  - Scenario `first-use` exercises the empty profile, sample catalog, invite link skipping the preset picker, single
    skill selection, reopening, Reveal in Catalog, untick and Undo, keeping an empty selection empty, showing
    customizations/paused/diagnostics when nothing is active, **Browse catalog…**, and inline preset save.
  - Scenario `upgrade` exercises importing 1.1.0/1.2.0 `teamPlugins.enabled`/`excluded` into **Default** across two
    projects, preserving `teamPlugins.projectRepositories` branch pins, ignoring retired
    `teamPlugins.projectEnabled`/`projectDisabled`, never re-importing after **Default** is changed or emptied, and
    starting with an empty **Default** on fresh profiles.
  - Scenario `upgrade-single` starts from the settings, clone and ticks of 0.4: the clone
    is used where it is, and the choices move to **Default** with their repository's name.
  - Scenario `neutral-cursor`: a neutral repository followed by URL and as a local clone. What Cursor registers, a partial selection, an agent
    created in each copy, a branch switch with an unsent edit and a conflict, each at its path under `cursor/`.
  - Scenario `neutral-authoring`: New plugin, agent and server in a neutral repository, a team preset for each host, a conversion beside a native file, a rename, and a
    marketplace that is broken and then repaired.
- **By hand** (`test/manual-remote-checks.md`): what needs a real server or the real ssh and credential manager, and
  the look of the view (icons, colours). `python scripts/live_check.py` helps there: `install` (package and install
  in the Cursor you use, or with `--host` on a Remote-SSH host), `status --since install` (installed files against
  the working tree, the Team Plugins log and Cursor's plugin registrations since the install, across reloads) and
  `settings backup|diff|restore <dir>` around a test that changes `teamPlugins.*` settings. Its `test --host <ssh
  host>` runs the unit suite here and on a Linux host before a merge (see Building and releasing). Over SSH it
  extracts a tar archive of the host's logs: `safe_extract` refuses, before extracting anything, a member that is
  absolute, has a drive or a `..` part (tarfile creates the parent folders from the name as written, even when the
  resolved path comes back inside), resolves outside the destination (checked by path components), is anything but a
  regular file or a folder, would overwrite the archive itself, or on Windows has a device name (`NUL`, `COM1`, `COM¹`,
  with any extension). `python
  scripts/live_check_test.py` (stdlib `unittest`, run by CI on the three systems: the device-name cases run only on
  Windows) tests it, and also `working_tree_archive` (line endings, the index left alone, `export-ignore` refused) and
  a stalled run: `cmd_test`'s `local_command` and `ssh_command` arguments put fakes in place of node and ssh.

## How it works

- Every repository of `teamPlugins.repositories` has a managed clone in the extension's global storage, in
  `.cursor/plugins/repos/<key>` where the key is `<base>-<sha1:8>` (`<base>`: the last part of the URL, characters other
  than letters, digits, `.`, `_` and `-` replaced by `_`, at most 40; `<sha1:8>`: the first 8 hex digits of the SHA-1 of
  the normalised URL). The `.cursor/plugins` part of the path matters: Cursor lists a `SKILL.md` as a skill only below
  such a folder. A clone that a project pinned to a branch has the key `<key>+<sha1:8 of the branch>`.
- URLs are compared after normalisation (`lib/repos.js` `normalizeUrl`): credentials (`withoutCredentials`),
  `<transport>::` prefixes, scheme, user, port and a final `.git` are dropped and the host is lower-cased, so
  `https://h/org/a.git` and `git@h:org/a` are one repository. Bracketed IPv6 hosts keep their brackets, so
  `ssh://[::1]:22/r.git` and `[::1]:/r.git` both become `[::1]/r`. On POSIX `h:/srv/team.git` and
  `git@h:/srv/team.git` both become `h/srv/team`. A local path becomes `file:<resolved path>`
  (lower-cased on Windows). Two entries with the same normalised URL are one repository (the later one is `listed twice`, key
  `dup-<index>`, never cloned).
- The state file also records `defaultBranch`, the server's default branch (`writeState` keeps the last known one across
  results that have none: offline, errors). Every sync starts with `checkRemote` (one `git ls-remote --symref`, also
  before a clone): it gives the default branch and checks that the followed branch exists.
- `refs/team-plugins/upstream` holds the last known upstream tip of the followed branch (saved before every
  `fetch --prune`: at each sync start, by `blockingChanges` and before Commit and push's fetch): the commits it reaches
  count as pushed, so a branch the server deleted after a squash or rebase merge doesn't block the switch to the
  default branch. `refs/team-plugins/old/<branch>` (`/` written `%2F`, `%` written `%25`) holds the tip of each local
  branch a switch deleted (the log names the ref and the hash): recover it by hand with `git branch <name> <that ref>`
  in the clone (`git for-each-ref refs/team-plugins/old/` lists them). An upstream tip pruned before it was saved (a
  hand `git fetch --prune` before a sync, or a clone from before this version) still blocks the switch once.
- **Switch branch…** (`teamPlugins.switchBranch`, `lib/sync.js` `listRemoteBranches`) lists the server's branches and
  writes the choice to the user-level `teamPlugins.repositories` (`lib/repos.js` `withBranch`); the settings change makes
  every window sync its own clone onto it. It refuses a clone with local changes (`blockingChanges`) before writing,
  unless the clone already is on the branch picked (only the setting changes). **Create new branch…** is
  **Push to a new branch…** (see below): with local changes it carries them (one `createBranch`). It writes the
  setting only after the push succeeds, so no window tries a branch that doesn't exist yet. Without local changes it
  refuses when the clone is not on the followed branch (a switch not done yet) and when the followed branch is gone
  from the server; both modes refuse a detached `HEAD` and a repository that is not in the user settings (checked
  before the push). Not handled: the two `ls-remote` calls after a settings change (the check of `syncRepo` and the sync's
  own).
- Each repository has its own lock (`locks/<key>.lock`) and its own state file (`state/<key>.json`), so repositories
  sync in parallel and a long clone of one never blocks another. Local repositories have a lock too (the copies
  of their plugins are synced under it).
- The layout (`lib/layout.js`): a repository with `.team-plugins/marketplace.json` is neutral, any other is a Cursor repository. Its plugins keep
  what only Cursor uses in `cursor/` (`agents/`, `hooks/`, `mcp.json` or `.mcp.json`) and what only OpenCode uses in `opencode/`. `marketplaceFile` gives the file or throws,
  `readCatalog` returns that error as `error` (and `neutral`), and each host reads its own `view`. Both plugins and items carry `neutral` or `host` where it applies.
  `cursorPath` and `publishedPath` translate between the plugin and its Cursor copy. In a neutral repository the ids below have the host's folder:
  `<repository>:<plugin>/cursor/agents/<path>`, `/cursor/mcp/<server>`, `/cursor/hooks`. OpenCode's items are `/opencode/agents/<path>` and `/opencode/mcp/<server>`
  in both layouts. The reasons are in `docs/code-shape.md`.
- The names: a repository is named by the `name` of its marketplace, else the last part of its URL. The catalogs
  of the repositories that are loaded are merged (`mergeCatalogs`) into one: a plugin is `<repository>:<plugin>`, its
  items `<repository>:<plugin>/skills/<folder>`, `/rules/<file>`, `/commands/<relative file path>`, `/agents/<relative file path>` and
  `/mcp/<server>`, so the selection code works on the merged catalog unchanged (a new kind is just more children). Of
  two repositories with the same name the first loads (locals come first, then the list's order) and the other is `hiddenBy` it. An id
  without its repository stands for nothing.
- For each selected plugin the extension calls `vscode.cursor.plugins.addPlugin({ path })` in every window, at startup
  and whenever the selection or a repository changes. Cursor does not persist these registrations.
- If Cursor rejects a removal, `Registrar` keeps the registration, reports the error and retries on the next apply.
  A replacement for that name or resolved path waits for removal to succeed. Cursor deduplicates by real path
  (Cursor 3.32.10 agent host code, 2026-11-28). The registrar remembers that path when registering, so it can
  remove the same folder if an alias disappears or is redirected. The old copy's holder stays protected
  while the registration is tracked. Direct removal before Move or Rename rejects with Cursor's reason.
- Cursor keys registrations by path but names a plugin after its folder (measured on Cursor 3.31.15: two plugins in
  folders of the same name, `a/same` and `b/same`, both load and both are named `same` for the agent). So no two
  registered plugins may have the same folder name: when a plugin's folder name is taken (compared without case) by an
  earlier plugin of the merged catalog, it gets the folder `<folder>-<repository>` (then `-2`, `-3`...) and is always
  registered from a copy under that name, even when fully selected.
- Every active plugin of a managed repository, and a partly ticked one of a local clone or the drafts, runs from `.cursor/plugins/filtered/<name>-<hash>/<plugin folder>`.
  The view opens source files in the clone. Cursor sees changes when the extension syncs the copy.
  A full selection copies ordinary files including MCP and hook configs verbatim. Keep scripts and
  dependencies inside the plugin since paths to siblings of the plugin resolve against the holder.
  Fully selected local plugins and drafts run from source unless they need a different folder
  name or a saved hook exclusion, or temporary additions supply part of that selection.
- A holder's name depends on the qualified plugin name, canonical source directory, registration folder
  and project window slot. A project branch has its own source directory. Selection changes, new items
  and hook changes update the existing folder. The first project to need the old shared holder from
  1.1.0 or 1.2.0 takes it over under the repository lock, with pending edits and conflicts.
- Each holder has a `README.md` beside the registered plugin folder. The note names the repository and the absolute
  source folder, explains two-way edits and lists the generated MCP and hook files to edit at the source. It is created
  with the copy and refreshed when its text changes. The `.team-plugins-sync.json` record keeps the optional
  `source` path and `note` filename.
  For a neutral plugin it also gives the paths of Cursor's files on both sides and the folders that stop the sync (`ECOPYLAYOUT`).
- Syncs run in parallel, one per repository. An apply (catalog, copies, registrations) follows each one as soon
  as it ends, and applies never overlap. While a repository is syncing, applies keep using the catalog read before its
  sync (its folder is changing under git), and its local changes are not read.
- `enqueue` returns the operation's promise to its caller. A separate promise logs a rejection and lets the queue
  continue, including work from timers and watchers. Registered commands show the reason as an error through `ui`.
  Move and Rename apply again if a write throws after unregistering a plugin.
- The copy and the clone are kept in sync both ways, with a `.team-plugins-sync.json` record next to the copy (the
  content hash of each file at the last sync): a change on one side only, new files and deletions included, is carried
  to the other side; a file changed on both sides is a conflict that waits for the user's choice. A sync reads a file
  again only when its size or timestamps changed. A copy sync that meets a locked file or a busy lock is retried every
  2 seconds for a minute. A copy update that is not attempted (the lock is busy, a sync is running, the settings or
  the catalog moved) is retried via apply, continuing with capped exponential backoff past 60 seconds until the lock
  clears or the selection changes. A copy that can't be updated keeps its plugin running (`keepsCopy` in
  `lib/copyState.js`) while the repository is busy. A failed copy update unregisters the plugin when an item
  or hooks had to go off. A first registration always waits for a successful sync because the selected preset
  may have changed since the project was last open. Nothing is flushed from a kept copy before an apply
  succeeds. A copy that fails holds back only its own plugin: the others of the repository still sync and resolve
  conflicts, but the commands that flush first (a commit) stop. The status bar warns of a copy not updated, and its
  tooltip says `Plugin copies not updated: <names> (see the log)`. When a whole plugin is unticked, its copy is synced
  once more with nothing selected, so an edit not sent yet becomes a conflict as for a single item. A folder whose
  listing fails (either side, any error, the plugin folder itself included: a plugin folder deleted while the catalog
  is still the old one) is reported and nothing below it is copied, deleted or rewritten; its record entries stay until
  a complete listing (`listFiles`'s `unreadable`). In a managed repository it fails the whole copy sync instead. A conflict is resolved only if it is still
  in the record and both sides still hash to what the dialog showed (`conflictVersions`, taken before the dialog;
  `resolveConflict` checks under the lock and copies or deletes from those versions). Only a missing file
  (`ENOENT`/`ENOTDIR`) is a deleted side: a side that can't be read stops the choice. When either side looks names up without case (`caseInsensitive` of `lib/fsUtil.js`: an entry of
  the folder looked up with its case swapped is the same file; Windows sets case sensitivity per folder, so the probe
  is a name inside the folder, and only an empty folder is judged through its parent) paths that differ only in case
  are one file everywhere (the file loop, the record, skipped and unreadable folders, excluded prefixes, conflicts),
  and a spelling that differs between the two sides is carried by a rename through an intermediate name, in the
  direction the record tells (the side whose spelling differs from the record's was renamed), else logged (`notes`).
  The record keeps `foldCase: true` so `markCopySynced` and `resolveConflict` compare as the sync did, and a conflict
  side is found as it is spelled on that side (`findPath`). Two names of one side that differ only in case are left
  out, the first build included. A conflict below a folder that can't be listed stays in the record until a complete
  scan judges it. A managed item ticked again while its edit is saved aside goes back in place: the saved edit (or a
  file written in the copy while the path was left out) is written into the copy, the conflict is listed there and the
  record entry is `"unresolved"` (`UNRESOLVED` in `lib/reconcile.js`), a base that matches neither side, so a deletion
  on one side never settles it and an edit of the copy never overwrites the repository's file. The saved file is
  removed once the record without it is written. While the repository's file is missing the edit stays saved aside,
  and a file written in the copy at that path is saved as displaced: it would otherwise reach the repository while the
  conflict is still listed.
  `unsentEdits` (`lib/materialize.js`) lists the files of a copy that differ from its record, for a copy no
  plugin of the catalog uses any more: the warning for such a copy counts them with its conflicts.
- A damaged copy repairs itself at the next sync. A holder without its plugin folder is rebuilt in the same
  holder, with its saved edits and their conflicts kept. A missing or damaged record leaves every base unknown: a file
  that differs between the sides becomes a conflict, except a file that already holds the generated text, and the
  edits saved earlier are named in the log. Once listed, such a conflict, or one on a file
  added on both sides, has the base `"unresolved"` (in any copy): deleting one side leaves it listed, until the
  user picks a version. Cleanup (`gcFiltered`) renames a holder before deleting it and keeps one
  that holds any saved edit, or a plugin folder without its record.
- The executable bit of a copy is synced (not on Windows): `executable` in the record lists the files that
  had it at the last sync. A change of it alone goes from the copy when the copy's differs from the record and the
  repository's doesn't, else from the repository.
- Commands and agents are owned by their exact file paths below `commands/` and `agents/`. Each can be left out of
  the copy without affecting siblings. MCP servers share a file (`.mcp.json`, `mcp.json`),
  so `readCatalog` records each plugin's `mcpFiles` (file name -> server names) and `mcpPlan` (in `lib/materialize.js`)
  tells what the selection does to each file: no server
  left out, the file is a normal two-way file; every server left out, the file is never copied (handled like an
  unselected rule); some left out, the copy holds a file generated by `filterMcpJson` (repository -> copy only, never
  a conflict). The record tracks generated paths separately (`projected`). Re-enabling a server restores the source
  content without writing a filtered version back to the clone. An edit of a generated file in a copy is saved beside
  the registered tree, the location logged, and the generated text put back; `markCopySynced` needs nothing special.
- Hooks (`lib/hooks.js`) are one selectable item at `<plugin>/hooks`. The catalog lists recognized, nonempty events
  from the default `hooks/hooks.json`, a manifest's relative hook path, or a manifest's inline hook configuration.
  The group and event rows open the original file. File rows list every file of a skill's folder but its `SKILL.md`
  (none for a root skill; a nested skill's folder is left out), plus a plugin's `scripts/` under a `scripts` folder
  row. They nest as folder rows, folders first; names starting with `.`, `node_modules` and `__pycache__` are skipped;
  links are followed inside the plugin only and cycles stop; after 500 files a `more files not shown` row ends the
  list. They have no selection IDs and follow their owner (a copy already carries the whole skill folder).
  In a managed repository a plugin also lists the scripts of its other folders (`pluginFileRows`, from the code of the
  commit), so that a script an update can pause has its row before and after. What the listing skips has one only while paused.
  Hook rows stay out of the update summary because an inline hook can share a manifest with unrelated settings.
- Copies suppress hooks when the group is off and there is a candidate hook configuration or a saved
  exclusion. Candidates include declarations shadowed by another manifest. `syncCopy` strips the hook
  table from the default file so other data, such as MCP servers, stays available. Hook-only files are omitted.
  Manifest copies substitute `hooks: {}` for hook declarations. These generated files go from the repository to the copy.
  A default hook file or a manifest with no hooks to strip is an ordinary file: an edit of it goes both ways, and hooks
  added in the copy reach the repository before the next sync strips them from the copy. A file that was generated and
  has nothing to strip any more is restored from the repository in one sync.
  Custom hook files and scripts remain available according to their file or skill ownership. A selected custom hook file inside an omitted
  skill folder is copied on its own. A shared MCP config keeps its hook configuration while omitting unchecked servers.
  A saved hook exclusion continues to request a filtered copy while its hook configuration is temporarily absent.
- What Cursor does with these (measured on Cursor 3.31, 2026-11-25, agent host `cursor-agent-host/dist/7361.js` and a
  live probe with a local repository): a registered extension plugin loads its skills, rules, commands, agents, MCP
  servers and hooks. When `plugin.json` declares `agents`, `commands`, `rules` or `skills` (any value), Cursor reads
  those paths instead of the default folder; otherwise commands are the files of `commands/` ending in `.md`, `.mdc`,
  `.markdown` or `.txt` and agents those of `agents/` ending in `.md`, `.mdc` or `.markdown`, both recursive. MCP
  servers come from `plugin.json`'s `mcpServers` (inline object, path or array), which override by name the servers of
  `.mcp.json` then `mcp.json` (the first file naming a server wins); a file's servers are its `mcpServers` object when
  it has at least one key, else its top-level entries that are objects with `command` or `url` (`author`, `owner`,
  `source`, `metadata` are metadata). A server that leaves the registered folder's file leaves Cursor's server list
  (the agent's tools) within a few seconds, without a re-registration; deleting the file or unregistering the plugin
  does the same for all its servers. Its process is stopped a fixed 30 s after it left the list (measured twice:
  30.0 s and 30.3 s). A server that keeps its name keeps running with its
  old configuration even when its `args` change or the plugin is registered again from another folder. A reload
  picks up the changes, as does re-enabling after Cursor observes removal. Checked live with 0.6.0: a partial selection runs
  only the selected servers, the copy's `mcp.json` follows a repository change at once, and ticking the whole plugin
  starts the server that was left out. For declared `skills` and `rules` (measured on Cursor 3.32.10, 2026-11-29,
  `cursor-agent-host/dist/4846.js` modules 72467, 75761, 2976): the active manifest is the first usable one of
  `.cursor-plugin/plugin.json`, `.claude-plugin/plugin.json`, `plugin.json` (strict JSON, valid metadata, not a link);
  a declared kind replaces its default folder (and a root `SKILL.md`), per kind, even `[]`; a `skills` string scans
  direct subfolders holding `SKILL.md`, while a `skills` array entry reads that skill folder or `SKILL.md` file (else
  its direct subfolders); a `rules` string walks recursively for `.md`, `.mdc` or `.markdown` (case-sensitive), while a
  `rules` array lists files only (any extension); an entry with `..`, an absolute path, `://` or a link leaving the
  plugin skips that entry only; items are de-duplicated per plugin by normalised name (first wins).
- Default commands and agents use a recursive, case-sensitive extension check, including `.markdown` for both and
  `.txt` for commands. The catalog skips `.git` and link cycles and follows links inside the plugin. The files are
  sorted by their path relative to the kind folder, which also gives the flat row and update name after stripping
  the extension. Distinct logical paths keep their own IDs so users can choose which files reach a copy.
- A symlink or junction in a team plugin is an error of its repository (`lib/teamLinks.js`). Every commit is checked before
  the managed clone moves to it or it is pushed (`codeVersions.refusedLink`): in `syncManaged` (clone, update, switch),
  `commitAndPush` (before its rebase; both check what a rebase in a temporary worktree gives, `rebasedTree`), `createBranch` (when it carries changes) and `mergeDefault`. Discard and
  `resetPushedCheckout` go back to the last commit without one (`cleanTip`), or stay when there is none. `repoLink` looks on disk, for a link made by
  hand and for local clones and drafts. `SKIPPED` names the folders where links are allowed (the folder itself can't be one,
  and a `SKILL.md`, in any case, directly in it is refused like a link); a local clone and the drafts also skip a folder that can be
  neither listed nor entered (`local`). In a copy such links are left out (see the log). A file created in a copy at the
  path of an excluded skill or rule never syncs automatically to the repository.
- Each window holds a slot in `window-copies/<project key>/<number>/` for its activation (`lib/windowCopies.js`).
  Slot 0 uses the original project key for `holderName` and takes over any old shared copy. Extra slots use
  `[projectKey, number]`. A local owner known to have exited gives up its slot immediately. One that can't be known to
  (a reused PID, a foreign host) gives it up once another open window saw ten minutes pass without its heartbeat; with
  no other window open for that long, its slot stays busy. An extension host that hangs that long while another window runs
  also loses its slot: it goes on in another one. A slot whose files can't be read or written is logged and passed over. Under the repository lock, `recoverCopies` claims idle
  slots briefly, checks their copies for unsent edits, and passes edits through the same sync before the current
  window's copy is built. A copy that fails is logged and doesn't stop the others. Idle conflicts are tracked by holder and
  can be resolved while the slot stays free.
  Every open window marks the copies it uses
  hourly. Unused holders are eligible for cleanup after a week, except those that hold a
  conflict, a saved edit or an edit that never reached the repository. A copy whose plugin leaves the catalog,
  or runs from another copy, is never synced again: when the window drops it, a warning counts its conflicts and its
  edits that never reached the repository (`unsentEdits`) and offers to open the files.
  The holder's name uses the plugin name with characters other than letters,
  digits, `.`, `_` and `-` replaced by `_` (the plugin's own folder name, which Cursor uses, is unchanged).
- Each apply reads the selected preset and choices for its project from the private setup. Under the repository
  lock, copy updates and queued flushes compare that serialized setup with the latest read and also check the
  catalog, checkout and identity of the in-memory temporary list. Changes in another project's setup matter only if they edit the preset this window
  follows. An outdated plan waits for a new apply. Commands that flush copies or resolve conflicts run a pending
  or outdated apply first (`applyIfStale`). `headOf` in `lib/checkout.js` reads the checkout commit from ref files.
- Several windows share one clone: a lock file serialises every operation that changes it (sync, commit and push, push
  to a new branch, discard and copy syncs, including copy syncs of local clones and drafts), and the other
  windows notice the new state through the files of `state/`. Discard resets this
  window's copies (`markCopySynced`) under that lock, in the `onReset` of `discardLocalChanges`, so no other window
  can send the copies' edits back in between. An edit in a managed clone
  (another window's copy, or by hand) normally reaches this window's copies and view within a second.
- **Push to a new branch…** and **Create new branch…** are one flow (`newBranchFlow`) and one lib function
  (`createBranch`): with local changes (`blockingChanges`) it commits them when needed and pushes that commit, else the
  followed branch's remote tip, both with `--force-with-lease=refs/heads/<new>:` and the commit's hash as source; only
  after the push it sets the current branch's upstream to `origin/<new>` and renames it (`git branch -m`), so the
  working tree, index and untracked files are untouched (edits saved during the push stay local changes on the new
  branch); a local branch that already had the name is kept as `refs/team-plugins/old/<name>` and deleted first; a
  failed step is logged (`followError`) and the sync after the settings write switches the clone instead (the clone
  keeps its old name whatever failed). Given a repository (a button, a menu), the command skips the "Nothing to push"
  check: a clean clone gets the Create new branch prompt. The setting is written after the
  push; two cases are not handled: another window syncing between the push and the write may switch the clone back to
  the old branch once (it is clean then; `switchInPlace` keeps tips, and the next sync goes forward again), and a
  settings write that throws leaves the branch on the server and the clone on it until the next sync puts it back on
  the branch the setting names. For a project-pinned branch, `createBranch` runs with `follow: false` (building any
  carried commit via a temporary `GIT_INDEX_FILE` + `commit-tree`) so the shared project-branch checkout is never
  renamed or retargeted; after `.vscode/settings.json` is updated, `resetPushedCheckout` resets the old checkout only
  if `HEAD` and the working tree still match what was pushed (preserving any edits saved during the push), and a sync
  activates the new branch through its own allocated checkout. Plugin copies need no `markCopySynced`: normal three-way
  sync reverts carried files and turns any unsynced copy edits into conflicts instead of overwriting them.
- Push to a new branch returns the page from `pullRequest.pullRequestPage`: built from the repository URL for `github.com`
  (`compare/<target>...<branch>?quick_pull=1`), `gitlab.com`
  (`-/merge_requests/new?merge_request[source_branch]=…&merge_request[target_branch]=…`) and Azure DevOps
  (`dev.azure.com`, `ssh.dev.azure.com`, `*.visualstudio.com`, `vs-ssh.visualstudio.com`:
  `…/_git/<repo>/pullrequestcreate?sourceRef=…&targetRef=…`), with the followed branch as the target; otherwise the
  first `remote:` URL of the push output that names the branch (GitHub Enterprise, self-hosted GitLab, Bitbucket Cloud
  and Azure DevOps Services print one); the URL is logged. The target is the branch the clone was on. A refused Commit
  and push offers **Open a pull request** (Push to a new branch, then the page opens at once).
- **Merge default branch into this branch** (`contribute.mergeDefault`, request 43) is offered on a managed repository
  that follows a branch other than the team's known default branch: the row's `contextValue` is `repo.managed` or
  `repo.managed.projectBranch`, then `.otherBranch` when the default branch is known and not the followed one, then
  `.pullRequest` when `pullRequestPage` builds the page from the URL (the `when` clauses of `package.json` match
  these suffixes). Under the lock it checks, in this order: git 2.38 or later, fetch, the clone is on the followed
  branch, its upstream is `origin/<branch>`, `origin/<default>` exists, the clone is clean (untracked files included)
  and level with its upstream, `origin/<default>` is not already an ancestor of `HEAD`. A branch whose tip is an
  ancestor of `origin/<default>` is fast-forwarded to it (no merge commit); otherwise `git merge-tree --write-tree`
  finds the conflicts (reported with the files, nothing changed) or the tree, `git commit-tree` makes the merge commit
  (with `-S` when `commit.gpgSign` is true: `commit-tree` does not read that setting; it runs no hook) and the commit's
  hash is pushed (`<hash>:refs/heads/<branch>` with `--force-with-lease=refs/heads/<branch>:<HEAD>`: a branch moved or
  deleted on the server since the fetch gives `(stale info)`, reported like a rejected push, and is never overwritten
  or created again). The clone is untouched until the push has succeeded, so a refused push leaves no merge commit and
  nothing to undo; then `git merge --ff-only <hash>` brings it level. When that fails (a file saved in the clone during
  the push, in a path the merge changes), the result says `cloneBehind`, no state is written (an `upToDate` record
  would make timed syncs skip the clone) and the command syncs that repository at once, which puts the edit back on
  top of the merge or reports a conflict. If the checkout or candidate changes during the push, validation
  stops the fast-forward and the immediate sync. The message confirms the successful push and suggests
  **Sync now**. The merge never rebases because the branch's pushed commits are shared with the other
  machines. Picked from the palette, both commands say so when no repository follows another branch, and nothing when
  the pick is cancelled. **Open pull request** is the command `teamPlugins.openPullRequest`; on a host
  whose page only comes from the push output (GitHub Enterprise, self-hosted GitLab, Bitbucket) the row has no such
  item and the palette command explains.
- `lib/refresh.js` starts syncs in parallel. The first completion queues a pass immediately. Other completions
  can join until that pass starts, even when it is waiting for an earlier pass. A slow repository never holds
  up the first pass. Widely spaced completions can still require one pass per repository.

  Request 63 measured simultaneous completions on Windows with Node 24.22.1 (2026-12-12). Two runs per
  version used separate copies of the team fixture and counted calls in catalog reads, change checks and
  update summaries. Git returned a fixed HEAD and an empty tree. Seen data stayed in memory. Counts below
  exclude sync, UI and plugin copies. They measure work for this burst, not elapsed time.

  | Repositories | Passes before → after | Catalog reads | Directory scans | Git calls at startup | Git calls on refresh |
  | ---: | ---: | ---: | ---: | ---: | ---: |
  | 5 | 5 → 1 | 25 → 5 | 200 → 40 | 90 → 30 | 75 → 15 |
  | 10 | 10 → 1 | 100 → 10 | 800 → 80 | 330 → 60 | 300 → 30 |
  | 25 | 25 → 1 | 625 → 25 | 5000 → 200 | 1950 → 150 | 1875 → 75 |

- `lib/checkout.js` captures the repository root, origin identity, local branch, HEAD and incoming revision
  in memory. Sync, branch switches, contribution commands and Discard validate the candidate under the
  repository lock before applying incoming files. Discard releases the lock while the user decides.
  Validation compares local refs. It does not poll the server for newer commits. Discard binds to the
  existing checkout even when the configured URL changes. For a different URL spelling, Git's
  `ls-remote --get-url` can verify an alias against the effective fetch and push destinations without
  contacting a server. A normalized clone key alone is insufficient because it drops the port and user.
  Sync checks the intended upstream before returning `upToDate`, including when the wrong branch is level.
- `for-each-ref` reads the branch, commit and upstream mapping together. `remote -v` reads effective URLs
  in the C locale. A Windows fixture with one changed file, a passing check and no rebase used 38 Git
  calls for Commit and push after batching, down from 57 with separate queries (request 63, 2026-12-12).
  The same fixture used 20 calls before checkout validation.
- The team's new commits are rebased under the local changes. Before rebasing, `git merge-tree --write-tree`
  (Git 2.38 or later) checks for conflicts with tracked changes. Untracked paths are compared with the untrimmed
  NUL-delimited list of changed upstream paths. If that query fails, the update stops and reports the Git error.
  With several windows open, only one fetches per interval (a timed update leaves out each repository that another
  window synced less than half an interval ago, by its state file). The update interval has a floor of 5 minutes.
- A branch change of an entry switches its managed clone in place (an error naming the machine if it has local changes:
  commits that were pushed don't count, see `refs/team-plugins/upstream`). A URL change is
  another repository: a new clone, and the old one stays in the storage. An entry without a branch follows the
  repository's default branch, resolved at each sync, also when the team changes it.
- Project branch pins still use `teamPlugins.projectRepositories`. A `branch` entry overrides the global branch
  with an isolated clone `<canonical>+<sha8(projectBranch)>`. **Use global branch** removes the pin and leaves
  the unused clone on disk. Setup actions write private storage. Legacy shared selection settings and
  branchless recommendation entries are ignored.
- git runs without prompts (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`); a network command is stopped (with the
  processes it started) only after 2 minutes without output, so a long first clone works while data arrives. A
  `.git/index.lock` older than a minute (left by a killed git) is removed before the next operation, and leftover
  `<key>.tmp-*` folders of a failed clone at the next sync.
- The credentials of URLs (the whole user info of an `https://user:token@host` URL; only the password of an `ssh://`
  one; a one-letter scheme is a drive, so `C://dir@x` stays) are removed by two functions of `lib/remoteErrors.js`:
  - `withoutCredentials(url)`, for one URL: the user info is everything up to the last `@` before the first `/`, `?`
    or `#` after the scheme's slashes (curl accepts any other character in a password, spaces, quotes and angle
    brackets included; git reads `https:///user:pw@host`, `https::https://user:pw@host` and `https::https:/user:pw@host`
    as HTTPS URLs with that user info), and nothing after the authority is touched (a URL in the path or the query
    stays). A `file:` URL has no credentials and is never changed (`file:///alice@work/x` is a path). Used by the project settings writer,
    `normalizeUrl` (which also strips `<transport>::` prefixes), `remoteHost` (no part of a password can end up in a message's host)
    and `baseName` (a URL without a path would put the token in the repository name, the clone's folder and the state
    file).
  - `redactUrls(text)`, for free text: a URL may start anywhere and its user info runs to the last `@` before a line
    break, `/`, `?` or `#` (a password pasted with a space is still removed), so it may remove more than the user info
    (`https://a.test and b@c.test/x` -> `https://c.test/x`) but never less. Used by the Team Plugins log (each git command `logged` writes, and `log()`),
    the messages and state files the lib returns, and every notification and modal `detail` (`redactingUi`).

  The view and the settings keep the URL as typed. Not covered: logs and state files written by versions up to 0.8.7,
  and credentials outside a URL (an `http.extraHeader`, a credential helper's output).
- An unreachable server (offline) is quiet while a clone exists, never counts as a sync, and is retried after 5
  minutes. A background sync error is shown once, and again only after a sync succeeded (Sync now always shows it).
- Drafts: `<storage>/.cursor/plugins/drafts` is a repository of `kind: 'drafts'` (key `drafts`, `listRepos`'s `drafts`
  argument), listed first when the folder exists and named `drafts` by `baseName`. It has no git and no sync
  (`syncRepo` only records the check), its own lock (`locks/drafts.lock`, taken by the copy syncs and the
  authoring writes like any repository's) and a plain folder watcher. The view hides it while it holds no plugin and
  no conflict (`isEmptyDrafts`). It is never deleted: it is the parent of the registered plugin folders, and Windows
  refuses to delete or rename that parent; only a draft plugin's own folder is removed (`movePlugin`). Another window
  starts watching a folder created elsewhere at its next apply (`draftsWatched`, checked at the end of `doApply`), not
  at once.
- Authoring (`lib/authoring.js`): the files are written in the repository's folder (`plugin.dir`), never in a plugin
  copy (the copy follows through `syncCopy`), under that repository's lock inside the operation queue. In a neutral repository
  agents, hooks and servers go to `cursor/`, a new plugin gets a `README.md` and no manifest, and Move translates the paths of a draft (one with custom
  manifest fields or a `cursor/` folder of its own is refused). A plugin without anything for Cursor has no row, so the palette commands list it from
  the `all` view (`authoringPlugins`). `createPlugin`
  and `movePlugin` add an entry to `marketplace.json` only when it has a `plugins` array (honouring
  `metadata.pluginRoot`), and refuse a folder or plugin name already taken. A new item is added to the selection
  (`enableNew`) only when it is not already included: a fully enabled plugin takes it by itself. A kind whose paths
  `plugin.json` declares (`customPaths` of the catalog's plugins) gets no scaffold: Cursor would ignore the default
  folder. **Move to a repository** first unregisters the draft in this window (`Registrar.remove`): on Windows a folder
  deleted while Cursor watches it as a registered plugin is only "delete pending" (still listed, `lstat` fails with
  EPERM) until that window unregisters it or reloads (seen live with 0.7.0 before this order). `movePlugin` then copies
  the folder (`fs.cpSync`), adds the marketplace entry and deletes the draft (a draft folder still listed afterwards,
  pending or not, is reported as `leftover`). The window drops the draft's entry from `pluginCopies` so it can't
  carry files back into the deleted folder. The current project's customization IDs follow the move before
  the next apply. Names follow Cursor's own rule for plugin names
  (`/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/`, at most 64 characters), used for skills, rules, commands and agents too.
  A plugin folder built from repository data (`metadata.pluginRoot`, a new name) is checked by
  `authoring.pluginDirError` before any write: it must be inside the repository, with no link on the way, and never the
  repository root. New plugin, Move to a repository (through `placePlugin`, so the draft is never copied nor deleted
  when it fails) and Rename (the new folder) all use it. `authoring.destinationError` is the same check for any path
  that is written: the item file of New item, the MCP file of Add MCP server, the destination of Share, the
  marketplace file of New plugin, Move and the record of Rename, the files Rename of an item or a plugin changes
  (any link between the repository folder and the file is refused before anything is written; the repository folder itself
  can be reached through one); `pluginDirError` uses it.
  Existing files are rewritten through `authoring.publishFile`: Rename's files and its restores, the MCP file of
  Add MCP server, and the marketplace entry of New plugin and Move to a repository. It writes a temporary file beside
  the file and renames it over it, so a failed write leaves the old bytes. A failed Rename undoes its steps, latest
  first, and its error lists what it could not undo (`Not undone: ...`, paths relative to the repository). A crash
  between two files of one rename can still leave the set half-renamed (each file whole).
- MCP files and frontmatter values written by the extension: `mcp.json` is JSONC, so Add MCP server
  (`authoring.addMcpServer`) and Rename of a server (`renameItem`) edit its text with `lib/jsonc.js` instead of
  writing `JSON.stringify` of the parsed object, which would drop the comments. `tokens` reads the text (BOM, comments
  and strings skipped); `addMember` adds a member at the end of an object, indented like the members already there, with
  the comma added where missing (a compact object stays compact, a multi-line one gets the member on its own lines,
  line endings kept); `renameKey` replaces only the key tokens. The callers parse with `checks.parseJsonc` first.
  `yamlScalar` writes a value plain only when it starts with a letter, has no `:`, `#` or control character and is not a
  boolean or null word (`true`, `no`, `on`, `y`, ...), else as a JSON string: a date, a number or `true` would be read
  back as another type and the description would be lost. Names go through it too (`itemFile`, `renameSkillName`).
  In a file whose servers are at the top level (no non-empty `mcpServers`), `topLevelNameError` refuses the name
  `mcpServers` (it would hold the whole list), the metadata keys (`author`, `owner`, `source`, `metadata`) and a key the
  file already has, in Add MCP server and in Rename.
- Rename (`lib/rename.js`, `renameCommand`; F2 or right-click): `renamePlugin` refuses a plugin whose folder is the
  repository root (`source: "."`: renaming it would move the clone, and Cursor names the plugin after that folder, so
  renaming only the metadata would not change what Cursor shows) or the `metadata.pluginRoot` folder (it would move
  every plugin below it), before any write. Otherwise it renames the plugin folder (Cursor names a
  registered plugin after its folder), sets `plugin.json`'s `name` and the marketplace entry (found by its resolved
  source; the source is rewritten as `./<path from the plugin root>`); `renameItem` renames a skill folder or a rule,
  command or agent file (extension kept) and a `name:` frontmatter that equalled the old name (`renameSkillName`), or an
  MCP server key in place in every MCP file that has it. For a nested command or agent, Rename shows the full path
  in the prompt and edits the leaf stem. The file stays with its siblings, which are checked for a clash across that
  kind's supported extensions under the repository lock. Both recorded IDs include the subfolder and extension.
  Rename refuses a file with multiple selectable paths through directory links because moving that directory entry
  changes every alias at once.
  Every check comes before the first change and a failure
  puts back what was done. Measured in the isolated Cursor 3.32.4: a registered plugin folder and the items inside
  it can be renamed with `fs.renameSync`, registered or not, so there is no copy-and-delete; the plugin is still
  unregistered first (like **Move to a repository**) and its plugin copy is dropped from `pluginCopies`, and
  `flushCopies` runs before so pending copy edits reach the repository. The record is `"renamed": { "<old id>":
  "<new id>" }` in the repository's `marketplace.json` (created as just that key when the file is missing: with no
  `plugins` and no `name` it changes neither the repository's name nor how its plugins are found), ids without the
  repository name, written for managed and local clones, never for drafts (only this user's lists hold their ids).
  `recordRename` keeps the map flat (older entries pointing at the old id follow to the new one, the new id's own key
  is dropped, an entry that points to itself is dropped). Cursor's own `marketplace.json` reader ignores unknown keys
  (its zod schemas never call `.strict()`), so the key is safe in a repository also imported as a Cursor marketplace.
  `readCatalog` returns `renamed`; `mergeCatalogs` prefixes it with the repository name (a `Map`) and builds
  `formerNames`; `normalizeIds` runs every id through `followRenames`: an id that exists in the catalog is never
  redirected (a hand-made reuse of an old name, which the view reports); else the repository's former name is replaced, then the records are
  followed (the exact id, else its plugin part, up to 10 steps, never twice through one id, and to an agent, a server,
  hooks or a plugin only from an id that can't be another kind of item). Personal presets and
  project choices follow recorded renames when they are read, and an edit keeps the names as they were written
  (`selection.preserveAliases`). An old name is therefore not given to something else: `authoring.oldNameError` refuses a new,
  shared, moved or renamed plugin or item whose id is a key of `renamed`, except to undo that rename, and `readCatalog` warns
  about one made by hand (also before a push). Moving or renaming a draft carries the current project's
  choices to the new IDs. A repository renamed
  through its `marketplace.json`'s `name` is detected by `rememberNames` against `<storage>/repo-names.json`
  (`{ "<key>": { name, former } }`, written by `doApply` under `repo-names.json.lock` and replaced atomically;
  deliberately not under `state/`, whose watcher would apply again on every write): its old names are
  `desc.formerNames`.
- Private setup (`lib/setup.js` and `lib/selection.js`): one `setup.json` per extension host's global storage.
  The project key hashes the workspace file URI, the folder URI for a single-folder window, or an identity shared
  by no-folder windows; the URI is lower-cased on Windows and macOS. A project without a preset id follows the current default.
  Upgrading from 1.1.0/1.2.0 (`92-project-selection.md`): the first write imports `teamPlugins.enabled` and
  `teamPlugins.excluded` into **Default** atomically under `setup.json.lock`, even when several windows open together;
  an existing file is read without the lock (`loadSetup`). The old settings are left untouched with a
  `deprecationMessage`, retired `teamPlugins.projectEnabled`/`projectDisabled` settings are ignored without touching
  workspace files, and `teamPlugins.projectRepositories` branch pins are preserved. Writes replace `setup.json`
  atomically, and open windows watch it for replacements. An intentionally emptied **Default** stays empty and never
  re-imports, and fresh profiles start with an empty **Default**. A file that can't be read is never replaced: `openSetup`
  shows one error, a message above the view and the status bar's warning, leaves what is registered alone, and reads it
  again when it changes (a damaged file) or on the copy retry timer (any other error).
- `editSetup` writes `setup.json` at once, outside the queue, one edit after the other (`setupEdits`), and queues only the
  apply. `presetSession` captures the project, setup and catalog. Before the first apply, `reposAndCatalogs` reads
  catalogs from disk and resolves former names against that same snapshot so a rename cannot hide servers or
  hooks from the confirmation. It computes the aliases in memory. Only `doApply` records the names in
  `repo-names.json`. During a sync, personal preset commands use the last catalog read. Copying a team preset
  requires its source repository to finish syncing first. Under the setup lock, `presetActions.applyAction`
  checks the current project, preset list, default and, for deletion, the number of explicit users.
  Unrelated project ticks remain intact. A replacement keeps explicit choices explicit.
- A project stores additions and exclusions independently of its preset, even when a choice duplicates what the
  preset already does. An item customization takes precedence over its plugin, and deliberately ticking or
  unticking a whole plugin replaces its item customizations. Removing a customization falls back to the preset
  and resetting clears the project's customizations together. `lib/personal.js` snapshots the everyday
  selection, with whole plugins expanded into current items by default. A known empty plugin contributes
  no items in this mode. A plugin without items that declares commands, agents or MCP servers in `plugin.json`
  stays whole. The summary counts these plugins separately and the team preview links to their manifests.
  A missing plugin retains its saved choice because it cannot be expanded.
  The editor has one separate future-items choice per plugin. It lists unavailable selections and
  exclusions separately. A newly selected item uses its current spelling when it has no stored alias,
  so it can be unavailable on another branch until that branch has the item or the matching rename.
  Explicitly saving customizations keeps whole-plugin choices and clears the current project's overrides
  in that same write. `presetActions.preview` compares the two presets for a shared change and includes
  project overrides for a switch. It uses this window's catalog. Other branches can have different items.
- Team presets (`lib/presets.js`, `offerPresets` and the three commands in `extension.js`): a top-level `"teamPresets": {
  "<name>": { "description", "enable": ["<id>", ...] } }` in the repository's `marketplace.json` (ids without the
  repository name, plugins and items; Cursor's reader ignores the key like `renamed`). `readCatalog` returns `presets`
  (`parsePresets`: valid presets in the file's order, unknown ids dropped) and adds a warning, and a `problems` entry of
  severity `warning` at line 0 of `marketplace.json`, for each thing it skipped (so the view, the diagnostics and
  `pushProblems` show them). The picker offers an independent personal copy, optionally switching to
  it after review. An invite moves its suggestion to the top of a single-choice list. The next step
  previews the contents. After **Add repository**, **Add local repository** and an
  invite link, `pendingPresets` (normalized URL or folder -> `{ preset, synced }`, preset `''` for none) holds the
  repository until a `doApply` reads its catalog outside a sync; a managed clone also waits until `doRefresh` has
  synced it in this window (`synced`), as a clone left on disk from an earlier add may hold old presets.
  `openPendingPresets` then starts `offerPresets` from a `setTimeout`, outside the queue: the picker waits for the user,
  and every apply and sync would wait behind it. A clone that failed stays pending until a later apply reads it in this
  window; a window reload before that loses it (**Browse team presets…** remains). An invite link with `preset` for a
  repository already followed opens the picker at once, or, when Cursor started the extension for the link and no
  catalog is read yet, leaves it pending (`link`), so that the first apply opens the picker or says what the running
  extension would have said (already configured, or not loaded). `offerPresets` refuses a repository that is not loaded (`isActive`: listed
  twice, or hidden by another of the same name, whose plugins its prefixed ids would tick). Before copying, it checks that the source
  and declaration still match the preview. The invite link's `preset` parameter is encoded twice like `url`
  and validated with the plugin name rule; **Copy invite link** asks for one when the repository declares presets.
  Before the first apply, **Save as team preset…** and **Remove team preset…** use the same snapshot as the
  picker to find the repository. Writes wait behind the sync and recheck the repository and the selected
  entry under its lock. **Save as team preset…** previews `presetOfSelection` for that repository only, including unavailable
  choices and exclusions that the format cannot express. Only an explicit whole plugin without exclusions
  is saved by plugin name, and an active plugin without items, which has nothing else to save. It writes with
  `savePreset` and **Remove team preset…** with
  `removePreset`, which edit the file with `lib/jsonc.js` (`setMember` replaces a preset where it stands and keeps the
  comments, `addMember` adds one, removing the last one removes `teamPresets`; with two members of one name `setMember`
  replaces the last, the one `JSON.parse` keeps) under the repository lock after `flushCopies`; a missing file is
  created, one with conflict markers or invalid JSON is refused (`editableMarketplace`). `renamePlugin` and `renameItem`
  rewrite the ids of the presets in the same write as the `renamed` record (`renamePresetIds`).
- Share with team (`lib/share.js`, `shareCommand`): copies a project's (or `~/.cursor`'s) rule, skill, command or agent
  into a plugin. `shareKind` is the text test behind the Explorer menu's `when` regexes (`share.test.js` keeps the two in
  step). The Explorer passes `(clicked, selected)` to the command but evaluates the `when` on the clicked item only, so
  the command filters the selection itself (`shareableItem`). `resourcePath` is `uri.fsPath` for a `file:` URI
  (backslashes on Windows) and `uri.path` otherwise (Remote-SSH), hence `[\\/]` in the regexes. The copy goes to
  `plugin.dir` under the repository lock, like the other authoring writes. A skill is copied with `fs.cpSync` and a
  filter on `lstat` that leaves links out (reported); a skill folder that is itself a link is copied through
  `realpath`. A rule from a subfolder of `.cursor/rules` is flattened into the plugin's `rules` (plugins read rules only
  directly there). A renamed skill gets its frontmatter `name:` rewritten when it equalled the old folder name
  (`renameSkillName`). The original is moved to the trash (`useTrash`); in a remote window (`vscode.env.remoteName`
  set) the file system has no trash, so the button reads **Delete the original(s)** and deletes for good after a modal
  confirmation (`removeSharedOriginals`).

### My setup and Catalog

Request 94. Two tree views over two providers (`RowTree` in `extension.js` draws the rows and keeps the ids): My setup
(`lib/setupTree.js`) and Catalog (`lib/treeModel.js`), plus Outside team plugins. `refreshViews` refreshes the first two
and redraws the status bar entry.

- **Status bar** (`lib/statusBar.js`): the entry, the tooltip's first lines and the picker's rows start from
  `setupState`, the argument of `buildSetupTree`, so they can't disagree with My setup. The picker is
  `teamPlugins.currentSetup`; from the entry it passes `fromStatusBar`, which gives the focus to the editor before the
  action. `nothingConfigured` is `teamPlugins.nothingToShow` answered before the first apply too.

- **Received** (`receivedItems`): what Cursor holds, selected or not. The picker of temporary additions uses it, as a busy repository keeps an
  unticked item in its copy.
- **Active** (`activeItems`): selected, not paused, and in what Cursor received: the plugin is registered and, from a
  copy, the item is in the entry's `ids`. The list, the counts of the repositories, the cost of Active items and the
  status bar use it, computed at each draw from the selection as it is now and the registrations and copies of the last
  apply. Unknown (`loading…`) until the first apply of the window that registers something or meets no repository held by a
  sync or another window (`knowsActive`).
- **Needs attention** (`problems`): one row per cause, placed above **Project customizations** so a few customizations
  don't push it out of the section's visible rows. A repository row stands for its link errors, a failed copy plan
  for its plugins, no plugin API for all of them. `EBUSY` and `ESTALECOPY` pass by themselves and get none. In Catalog,
  plugin row counts exclude paused items while keeping the plugin checkbox ticked from the raw selection (so ticking
  it won't silently accept paused code).
- **Undo** holds the setup as written (`after`): offered only while the setup and the project are still those.
- `teamPlugins.nothingToShow` hides My setup while Catalog has no repository, so that only the welcome text shows.
  It is false while unknown.
- **First-use empty state and preset row menu**: `isEmptySetup` (`lib/setupTree.js`) returns true only when `preset.id`
  is set, `followsDefault` is true, `active` is known and empty, and there are no problems, paused items, project
  customizations, preset choices, temporary additions or undo row. `buildSetupTree` then returns `[]` and
  `teamPlugins.emptySetup` is set to true (left unset at startup so the welcome never flashes while loading) so Cursor
  displays the `viewsWelcome` on `teamPlugins.setup` (**Choose a preset…**, **Browse catalog…** and **Add
  temporarily…**; `teamPlugins.browseCatalog` focuses **Catalog** and reveals the first repository). The `active-preset`
  row carries `contextValue` `preset` or `preset.customized` with an inline **Save current setup as…** action and
  context menu entries for switching, saving as a new preset, and (when customized) saving customizations to the
  current preset.

### Temporary additions

`lib/temporary.js` expands each available choice to specific ids and repository keys. A plugin with no
children matches only while it has none. Ids follow the renames that their repository recorded, and `moveEntries` those of a draft.
`overlay` gives each entry its label of now and a `currentId`, by which `isAdded` knows a renamed item again.
Missing items remain listed as unavailable. Removing and adding an
entry again takes a fresh snapshot. `overlay` combines these ids with the project's lasting selection before
pauses. It keeps the suppliers of each id for both views. For both pickers, `choices` sorts the ids of an entry into extra, blocked (with a reason) and active, and
`arrange` orders the rows by section without what was added. Each host says why an item can't come on: Cursor from the pauses,
OpenCode (`temporaryList`) from the names in the project and from what a publication would load. Something chosen that isn't
loaded is blocked, never active. `lib/orderedPick.js` is Cursor's list. The estimates of extra items use what is eligible after pauses,
and removal estimates use the active inventory. `costDifference` rounds the two context buckets separately
before and after each change. Shared items only contribute to savings when the final supplier goes away.
In OpenCode every view of a project takes names from `runningNames` (`opencode/effective.js`), over the items of `asPublished`
(`manager.js`): an update that waits has another name and other permissions than what runs. `getState` always asks for them: a plugin
that nobody ticks lists no pause, and would still run the versions accepted before.
An agent's `name:` can differ from its file, and a skill's from its folder, which is its ID (`opencode/skills.js`). So `shownName` gives
`file (name)` or `ID (label)`, `shownNames` the names of the version that runs for each agent and skill (none while its repository can't be read), and `shownCatalog` a copy of the catalog with those, for the labels that `lib/` makes
from it. It is a copy, only to display: publication, classification and git keep the names of the files. **Active items** takes the
name that the project loaded (`loadedOf` in `index.js`), which a failed reload leaves behind.

`presetSession` checks the preview again under the setup lock. Adding leaves the stored setup untouched.
`selectionChanges` supplies the same executable confirmation as switching presets. Keep writes a single
project choice without accepting code. The slot's optional `selection.json` advertises ids bound to the
current `owner.lock` token. Only shared review checks read those ids (`allSelections` in `extension.js`).
They become irrelevant on release or host exit. The window's own entries live only in memory.

### Outside team plugins

- `teamPlugins.outside` is a second tree in the Team Plugins container. `OutsideTree` scans on first expansion and
  visibility changes, explicit Refresh and workspace-folder changes while visible. It holds a memory-only snapshot.
  `doApply` uses `selection.effective` to update the snapshot's marks while visible. It doesn't reread loose files.
- `lib/outside.js` reads the open file-backed roots and the extension host's home. The workspace scan covers
  root `AGENTS.md`, recursive `.cursor/rules/**/*.mdc`, `.cursor/skills/**/SKILL.md`, lowercase `.md` and `.txt`
  commands, `.md`, `.mdc` and `.markdown` subagents with frontmatter and a body, and `.cursor/mcp.json`.
  Subagent extensions ignore case. Skill, command and subagent recursion stops at ten subdirectories; rules have no
  depth limit. Skill and subagent walks skip dot folders and `node_modules`, `__pycache__`, `dist` and `build`. One
  scan visits at most `MAX_FOLDERS` (2,000) folders across all sources, then adds a "Stopped after" note: the scan is
  synchronous on the extension host. The Personal scan covers skills, subagents, MCP and commands in local windows.
  Open uses the source URI's scheme and authority. A source with nothing to list is left out of the tree.
- Links follow Cursor's loaders (see `docs/code-shape.md`). Rule and skill walks follow directory links wherever
  they point, including a linked `.cursor` or `.cursor/skills`, and `.cursor/mcp.json` is read through links.
  Subagent and command walks keep every folder inside the source root; when the kind's folder itself resolves
  outside, its group shows a ".cursor/<folder> links outside this folder" note. For subagents this matches Cursor
  (the `subagents_discovery_allow_external_symlinks` gate is off by default); for commands Cursor's behaviour is
  not probed. Relative paths and root identities distinguish aliases and same-named items. Ancestor physical paths
  stop cycles. A direct file link can supply a row. Team physical matches use catalog paths and the same relative
  paths under registered copies.
- Name matches compare within a kind and use the active items after project customizations and pauses.
  Rules and skills compare the loose basename or folder label with the team's normalized frontmatter
  name or stem. Subagents compare their normalized frontmatter names or stems. The loose command key retains
  its path and multi-root folder prefix, while the team command key uses the filename. MCP compares exact keys.
  A match describes names or file identities. The inventory has no access to chat precedence or MCP enablement.
- Loose MCP parsing accepts JSONC and reads only the `mcpServers` table, keeping valid siblings and one fixed error
  for invalid entries. The tree receives paths and keys plus fixed metadata. It never carries command, URL, arguments,
  environment, or parser output.
- **Other plugins** (`buildOtherPlugins` in `lib/outside.js`): discovers plugins from three sources under the extension
  host's `os.homedir()` (the remote home in Remote-SSH, matching `cursor-agent-host`):
  - **User-local** (`~/.cursor/plugins/local/`): direct non-dot subfolders whose `realpath` stays inside `local/`
    (external symlinks/junctions are rejected).
  - **Cached marketplace** (`~/.cursor/plugins/cache/<slug>/<pluginId>/<version>/`): requires `.cache-complete` inside
    `<version>/`; when multiple complete versions exist, picks the one with the newest `.cache-complete` `mtimeMs` and
    notes older versions in the tooltip. Because Cursor's enabled marketplace list is in-memory only, a note reminds the
    user that disabled marketplace plugins stay cached on disk.
  - **Claude Code** (`~/.claude/plugins/installed_plugins.json`): resolves `enabledPlugins` from `~/.claude/settings.json`
    and each open workspace's `.claude/settings.json` merged with `.claude/settings.local.json` (project/local scope
    matched by slash-normalized `projectPath` with uppercased Windows drive letters, falling back to `user` scope;
    `false` in any workspace disables across workspaces). Adds a note that third-party plugin import must be enabled in
    Cursor.
  Each discovered plugin is parsed with `catalog.readPlugin(..., { includeDeclared: true, budget })` so declared
  `skills`/`rules`/`commands`/`agents`/`mcpServers`, root `SKILL.md`, recursive default `rules/`, and `hooks` are listed
  while sharing the `MAX_FOLDERS` budget. Item rows (`pluginItemRow`) and `match` (`teamKey`) reuse each child's
  `meta` and `context` from `readPlugin` / `readCatalog` instead of re-reading the file. MCP rows keep only server names
  and fixed error strings (never `command`,
  `url`, `args`, `env`, or raw parser errors). `match` traverses nested nodes recursively, skips name-matching for
  `hooks`/`hookEvent`, and matches `linked` physical paths for hooks too. Items under **Other plugins** are open-only
  (`contextValue: 'outsideFile'`, no `shareable`). Bundled skill files and `scripts/`, per-chat precedence, context
  cost totals, and loose `.claude/` files remain out of scope.
- Share revalidates the snapshot row and passes the logical path through the regular copying and enablement flow.
  Nested commands and subagents use the leaf filename. Uppercase agent extensions become lowercase in the plugin.
  Share materializes a skill's directly linked `SKILL.md`, skips its other internal links, and offers to remove
  eligible originals. Originals reached through linked parent directories (a linked `.cursor` included) can be
  shared but stay in place. Share rechecks the parent before deletion. The aggregate `.cursor/skills/SKILL.md` is
  open-only.
- The inventory reflects the first-release scope checked against Cursor 3.32.10 (see `docs/code-shape.md` for the
  probes). It omits Cursor's ancestor and descendant root searches, compatibility paths such as `.claude`, other
  plugin sources, and per-chat context costs. Remote home paths follow the installed path getters and remote agent
  loader wiring inspected in 3.32.4 and 3.31.15. A Remote-SSH hand check from Cursor 3.32.10 on a Linux host
  (2026-11-29) listed and opened project `AGENTS.md`, a rule and a nested skill over `ssh-remote+<host>` with focus
  kept in the tree, and showed the Personal User Rules and local-window commands notes against the remote
  `~/.cursor`. Remote personal skills, subagents and MCP rows were not exercised with fixture files.

### Walkthrough

- `contributes.walkthroughs` has one walkthrough, `gettingStarted` (`WALKTHROUGH_ID`), with five steps and their
  `completionEvents`: `checkGit` (`onContext:teamPlugins.gitReady`), `createRepository`
  (`onSettingChanged:teamPlugins.repositories`, as the creation ends by adding the repository), `addRepository`
  (`onSettingChanged:teamPlugins.repositories` and `...localRepositories`), `pickPlugins`
  (`onContext:teamPlugins.hasSelection`) and `tryChat` (`onCommand:teamPlugins.openSampleProject`). No `onCommand:`
  event for the first four: it would tick Check git even when git is missing, and Add repository when the input is
  cancelled; and it fires only for a command that goes through the workbench (palette, menu, command link), not for
  `executeCommand` from the extension host. `tryChat` uses it because its only action is the command link, which goes
  through the workbench, and there is nothing to cancel.
- `teamPlugins.gitReady` is set only by **Check git** (`checkGitCommand`: true for a git 2.38 or later that runs), never
  at activation or on a settings change. A context key that already matches when Cursor registers the walkthrough
  never completes the step in that session: its `onContext` registration puts the event in `sessionEvents` and
  `progressByEvent` skips events already there (read in `workbench.desktop.main.js`, Cursor 3.32.4). Registration
  happens at startup and may wait up to 5 s, so it races with the `onStartupFinished` activation. As a result a step
  does not tick for someone who is already set up: **Mark Done** is there.
- **Get started** calls `workbench.action.openWalkthrough` with the object form `{ category:
  '<extensionId>#gettingStarted', step: '<extensionId>#gettingStarted#checkGit' }, false`: the string form of the
  category opens the generic Welcome page (a string with `#<stepId>` logs `Could not find category with ID`). Called
  in the first seconds after startup, before the walkthrough is registered, it opens the Welcome page too.
- The media pages are files in `resources/` (`walkthrough-git.md`, `-create.md`, `-repository.md`, `-plugins.md`,
  `-chat.md`); `scripts/package.js` packages `resources/` recursively (the sample under `resources/sample/`). Their
  links are `https:` only (`package.test.js`).
- Cursor opens a walkthrough by itself only when the extension was installed in this session (not with a
  `skipWalkthrough` install context), the walkthrough id is seen for the first time, the window had the last focus and
  `workbench.welcomePage.walkthroughs.openOnInstall` is on. `updateAll` installs without `skipWalkthrough`, so an update
  probably counts as an install (read in the bundle, not probed). With `--extensionDevelopmentPath` nothing opens.
- Remote-SSH is not probed for the walkthrough: Check git runs on the remote machine, like every git command, and its
  message names that machine.

### Sample catalog

- The sample lives in `resources/sample/catalog` (marketplace `sample`: plugins `review` with skill `code-review`,
  `writing` with skill `commit-message`) and `resources/sample/project` (`README.md` and `cart.js` with three planted
  bugs). **Try the sample catalog** and **Open the sample project** copy them with `lib/sample.js` `copyMissing` into
  `<globalStorage>/.cursor/plugins/sample-catalog` and `<globalStorage>/sample-project`. The copier checks each
  directory below global storage with `lstat`, including directories another window creates, and refuses links,
  junctions and non-directory entries on the path. On failure the command reports the path before adding a catalog
  or opening the project. It restores only missing files. `lstat` preserves even a dangling file link and
  `COPYFILE_EXCL` preserves files created meanwhile. The directory checks and writes are separate filesystem operations.
- Storage, not the install folder: a registered plugin locks its parent folder on Windows, and an extension update
  replaces the install folder. The catalog sits under `.cursor/plugins`, beside the clones, because Cursor lists a
  `SKILL.md` as a skill only below such a folder (a whole plugin is registered from the catalog itself).
  Nothing there removes an unknown folder (`removeLeftovers` only takes a clone's `*.tmp-*` siblings).
- When **Try** runs again for a catalog already in the settings and restores files (or the whole folder, deleted by
  hand), it restarts that folder's watcher (Cursor only notices the new folder at its next poll) and awaits an apply before revealing. The catalog is an ordinary `teamPlugins.localRepositories` entry with no git
  (`syncRepo` reads a local repository's head, which fails without git and gives no update marks), revealed after its
  first sync through `pendingRevealRepos`. The command ticks nothing: the user ticks `review`.
- The project's README opens by itself, as a text tab: at activation `showSampleReadme` asks `readmeToShow` whether
  the first workspace folder is the sample project and no tab is already named `README.md` or `Preview README.md`.
  Not `markdown.showPreview`: a preview opened at startup in a window that closed before the preview loaded was
  restored by the next window as a broken tab ("An unexpected error occurred while restoring the Markdown preview.";
  the Markdown extension's `deserializeWebviewPanel` read `resource` of an undefined state; hand check, Cursor 3.33,
  2026-12-09). Text tabs restore reliably.
- **Open the sample project** goes through `ui.openFolder`, not `vscode.openFolder` directly: under
  `--extensionTestsPath` that command makes the isolated Cursor quit, so Test mode records the call (`openFolder`
  record with the `path`). Scenario `sample` covers the whole flow.
- Not handled: an edited sample is never refreshed by a newer extension version (only missing files are copied back);
  when the storage sits inside a git work tree (a home folder under git), `git rev-parse HEAD` in the sample catalog
  answers with that repository's head and the update marks may look odd; the sample files stay in storage after
  **Remove repository**, as for any local clone. Whether Cursor's agent picks the skill is checked by hand only.

### Create team repository

The repository it builds has the neutral layout. The scanned items are Cursor's, so an MCP server goes to `cursor/mcp.json`.

`lib/newRepo.js` (pure) and, in `extension.js`, `createTeamRepositoryCommand` (the steps), `decideVariant` and
`replaceOriginals`. Request 26 holds the decisions: a read-only Markdown preview, quick picks, Cursor's diff editor to
compare and a scratch copy edited in a diff editor to merge by hand, and no webview (a webview would be a second
interface to maintain for a one-off command).

- **Other projects.** The new plugin is turned on in this project only. When an original to remove is personal, outside the
  open folders or in a workspace file's folder (`originals.servesOtherProjects`), `keepForOtherProjects` asks before anything is removed, as Share does:
  **Turn on everywhere** adds the plugin to every personal preset (`setup.turnOnEverywhere`), Esc removes nothing.
  What replaces an original must still be on right before the removal (`isOnNow`). Limit: a folder opened alone can't tell that
  a workspace file has it too, as `setup.json` holds only hashes, so nothing is asked there.
- **Staging.** Everything is built in `<storage>/new-repository/<time>-<pid>` (`repo/`, `merge/`, `compare/`, the
  preview, `.alive`), never in a project or in `.cursor/plugins`. `.alive` is touched every minute; a run removes the
  other folders whose `.alive` (else folder) is older than 24 hours. The folder is removed at every exit (after the scratch
  tabs are closed: the preview and the text and diff tabs of its files that are not dirty). Scratch paths carry an index
  (`compare/<group>-<version>.json`, `merge/<group>/`), never a name from the scanned files. The quick picks use
  `ignoreFocusOut` (a click elsewhere must not cancel the run) and a quick pick stays on top of the editor area, so none
  opens while the user reads: the list of what to import waits for **Continue** after the preview, and the variant pick
  comes back after **Compare** only on **Back to the choices** (hand check, request 26: reopened at once, it covered
  the top of the diff). The originals in the compare and merge diffs are `team-plugins-readonly:` documents
  (`readonlyUri`; a content-provider document is read-only in the editor; the provider serves only the files
  registered during the run, `readonlyFiles`, cleared at the end): a `file:` side would be editable, and in a hand check
  an edit typed in the Compare tab, whose sides were the real originals, changed a project file instead of the merge.
  Only the merge file (`file:`, right side, titled "your merge (edit this side)") is editable; Done on a merge still
  equal to its starting version asks first (`Use it as is` / `Back to editing`). The scratch-tab cleanup also closes
  the read-only tabs. A skill merge gets an empty
  placeholder inside `merge/<group>/` for each file only another version has (the right side of its diff), removed at
  Done when still empty, so a file the user fills in is part of the merge.
- **Fingerprints.** The scan reads each item into a `contentKey` (`lib/originals.js`; sha1 of the bytes: text is compared with its BOM and CRLF
  normalised, anything that is not valid UTF-8 or holds a NUL byte as raw bytes; a skill adds the relative paths; links
  inside a skill are left out like Share does). An MCP server's fingerprint is the sha1 of its **original** entry (never
  shown or logged); the group key is the canonical JSON of the **redacted** entry, so two entries that differ only in a
  secret value are one version. `stillSame` checks the fingerprint before the URL prompt, right before the build and
  right after it (the build reads the files again, so what is published is what was previewed), and again before each
  removal.
- **Secrets.** An `env` value or a header whose name has a secret word (Cursor's list: CREDENTIAL(S), KEY, PASSPHRASE,
  PASSWORD, SECRET, TOKEN, plus AUTHORIZATION and APIKEY; names split like Cursor's agent host does) and a literal value
  becomes `${env:NAME}`. Cursor's agent host (3.32, `dist/4846.js`) collects `${env:NAME}`, `${NAME}` and
  `${NAME:-default}` of a plugin's MCP config into a per-plugin settings schema and replaces ${CURSOR_PLUGIN_ROOT}.
  **Live probe** (isolated instance, signed out, Cursor 3.32.10, 2026-11-28, three runs): a server of an
  extension-registered plugin gets `${env:VAR}` and `${VAR}` replaced from **Cursor's own process environment** in
  `args` and `env` (VAR unset: `${env:VAR}` becomes `""` and the server still starts, `${VAR}` stays literal);
  not tested: `url`, `headers`, `command`, a signed-in Cursor with a per-plugin settings value (the README says headers
  are not checked). So the messages say that the server reads the environment variable and that Cursor must be
  restarted after setting it. A reference with a non-empty default (`${X:-value}`) counts as a literal. A split server
  (Keep each under its own name) gets its replaced variables renamed after it (`splitVariable`: `<SERVER>_<VARIABLE>`),
  in the entry, the confirmation and Replace's reasons. Every text file of a skill is scanned for token shapes, and a
  `.env` file in a skill is a suspect; `redactServer`'s `hidden` fields are never shown as references. Other suspected secrets
  (user info or a secret-named parameter in a URL, a secret-named flag, a known token shape anywhere in the entry or in an
  item's text) only leave the item unticked; the preview, the log and the messages never hold a value, and a JSONC parse
  error (whose message quotes the input) is replaced by `not valid JSONC`.
- **References** (`itemReferences`, `serverReferences`) are a heuristic: Markdown links, `mdc:` links (from the project
  root), `@path` mentions, and the paths of an MCP entry (`${workspaceFolder}`, relative, absolute). They are reported in
  the preview and counted in the list, never rewritten.
- **The empty remote.** Measured (git 2.47, local bare repository): `git ls-remote <url>` and `--symref <url> HEAD` of an
  empty repository print nothing and exit 0, so its default branch is unknown before the first push; after pushing
  `main` to a bare repository whose HEAD names `trunk`, `ls-remote --symref <url> HEAD` prints nothing either (HEAD is
  dangling) and a `syncManaged` without a branch would clone nothing. So emptiness is tested with `ls-remote` and no
  pattern, and the new entry of `teamPlugins.repositories` names the pushed branch unless `checkRemote` reports it as
  the default. The branch is `init.defaultBranch` when `git check-ref-format --branch` accepts it (it rejects `HEAD`,
  `release/ends.`, `release/component.lock/next`), else `main`. Without any identity configured `git var
  GIT_AUTHOR_IDENT` exits 128, so `gitReady` checks it before anything is asked (`IDENTITY_MESSAGE`, shared with
  `commitAll`).
- **Before the push.** `initAndCommit` compares `git ls-tree -r -z --name-only HEAD` with the files that were built (a
  `.gitignore` in a copied skill leaves files out of `git add -A`) and refuses to push on a difference. The URL rules:
  no user info in an http(s) URL, no password in any URL (an SSH user name is fine), no `?` or `#`, an absolute path for
  a local repository; the emptiness is checked again after the confirmation. The last rule and the refusal of a
  leading `-` are `repoUrlError` (`lib/repos.js`), which every way of adding a repository applies too: the **Add
  repository** input box and `addRepositoryEntry` refuse a `~` or relative path.
- **Push retry.** After a failed push, **Try again** first asks the server what the branch holds (`remoteBranchState`): at
  our commit it counts as pushed (the failure was after the push), absent it pushes again, anything else stops. A
  repository pushed but not added to the settings is reported with its own **Try again**.
- **Replace the originals.** Order: the list; in a remote window the delete-for-good confirmation; at least one ticked
  original still unchanged, saved and inside its source (else nothing is ticked or touched); the new plugin cloned with
  every imported item (up to 120 s); the clone's HEAD holding the pushed commit with the plugin folder unchanged since it
  (`git merge-base --is-ancestor <head> HEAD`, `git diff --quiet <head> HEAD -- <folder>`); the plugin ticked and
  registered (up to 30 s); then each original checked again right before it is touched. So the agent never loses an
  item before the plugin provides it, and nothing gets ticked when nothing can be replaced. The list ticks only originals the repository fully
  represents (not another version, not a merge, not a skill with links, not an item Cursor would drop, not an MCP server
  whose secret was replaced). Files and folders go to the trash (`workspace.fs.delete`; deleted for good in a remote
  window, after a modal confirmation). An MCP server is removed from `mcp.json` with `jsonc.removeMember` (text edit that
  keeps comments); `removeServers` decides the table once (`mcpServers` when it holds a server, else the top level) and
  parses the result: the servers that stay must be exactly the old ones minus the removed (removing the last entry of
  `mcpServers` would turn top-level entries into servers). The file is first copied to `<storage>/replaced-originals/
  <time>-<pid>/<n>-mcp.json` (flag `wx`, mode 0600, with a `.source` file naming it), read again (a change in between
  skips it), then replaced through a temporary file and a rename that keep the file's mode (a 0600 `mcp.json` stays
  0600 under a 022 umask); a link is never edited. Only the servers whose fingerprint matches in the same read that
  prepares the edit are removed and counted.

### Update summary

- What the user has seen is one file per repository, `<storage>/seen/<key>.json` (`{ version: 1, items: { <local id>: {
  oid, commit, path, kind, name } } }`): the item's fingerprint when last seen, HEAD then (the left side of its diff)
  and what it needs to list the item when it is gone. It lives outside `state/` and has its own watcher in
  `startWatchers` (`state/*.json` triggers a full apply too, but this one only needs the marks again): marking an item
  seen in one window applies in every window. Automatic marks and acknowledgments use `updateSeen` to read and
  update the record under `seen/<key>.json.lock`. `writeSeen` publishes changed JSON by renaming a unique temporary
  file in the same directory. A missing, damaged or other-version file is "never seen": a baseline.
- Fingerprints (`lib/updates.js`) are read at HEAD, so uncommitted edits never mark: the object id of a skill's folder,
  rule, command or agent file (`git ls-tree -r -t -z`), and for an MCP server the SHA-1 of its entry in the MCP file
  (`git show <commit>:<file>`; two servers of a file change independently). The tree, file contents and history use
  one resolved commit hash.
- The git pass is cached per HEAD (and per set of MCP files) in `s.updates.git`: the tree, the MCP files, the last 1000
  commits with their paths (`git log -z --name-only`, parsed by `parseLog`), and the user's email. A plain `rev-parse
  HEAD` runs at every apply. "Own" changes are those whose author email equals `git var GIT_AUTHOR_IDENT`'s: it honours
  the `GIT_AUTHOR_*` environment, unlike `git config user.email`; with no identity (exit 128) nothing is own.
- `computeMarks` compares fingerprints with the record. Baseline (no record, or a clone or a branch switch, flagged
  `updatesBaseline` by `syncRepo`): everything is recorded, nothing marked. The repositories sync in parallel and each
  sync ends with an apply, so one apply can keep a repository's catalog from before its sync and reach
  `refreshUpdates` after that sync ended. `doApply` records each repository's `syncs` (syncs ended in this window)
  when it reads its catalog outside a sync, and `refreshUpdates` skips a repository whose count has moved since (or
  that was syncing during the read); the apply that follows the sync computes its marks and shows its notification.
  A stale catalog made a first clone's baseline from no item (every item `new`, request 51 hand check), a branch
  switch's from the old branch's items, and a pull's marks without the items it added or removed. `updateRepo` also
  skips a catalog of a missing folder (`readCatalog`'s `missing`, a clone another window is making) and clears its
  marks. Otherwise an item whose fingerprint
  differs is `updated`, one without a record is `new`, and a change whose last commit is the user's own is recorded
  instead of marked. A missing working item is `removed` when HEAD confirms the absence of its recorded file,
  skill document or named MCP entry. This checks both standard MCP filenames and preserves the record when evidence
  is unavailable. A committed `renamed` entry moves the record when HEAD confirms both sides of the move.
  If the content changed, the record's optional `seenPath` and `seenName` carry the location and name at the last-seen
  commit. The latest path and name are retained for checking removals. For a moved skill, the diff pairs files by
  their relative path inside each version's skill folder.
- A non-root skill keeps a per-file seen state. `readSummary` runs `fileChanges` for each `updated` skill: the seen
  tree (listed with `git ls-tree -r -z <oid>`, cached per tree id for one pass in `summary.trees`) against HEAD's
  files (`skillFiles`, from `git.tree`). The entry's optional `files` holds overrides `{ oid, mode, tree }` written
  by `seeFiles` when the user sees some of the changed files (`oid` and `mode` are `null` for a deleted file); the
  entry folds back into a plain one once every file matches HEAD, in `seeFiles` or in the update pass. When the seen
  tree cannot be read there are no file marks and the skill is one unit. A skill whose tree is back to the recorded
  one still goes through `fileChanges` while its entry holds overrides (`computeMarks` marks it `updated`), so a
  revert of a file seen one by one is marked and stale overrides fold away. Marked file and folder rows carry a
  `team-plugins:/<item key>?<encoded rel>` resourceUri (the badge); file rows carry the contextValues `skillFile`,
  `skillFile.new` and `skillFile.updated`, folder rows none. A `new` skill and a root skill are not split.
- The sync's notification is not shown by `notifyAfterSync` any more: it only stores `s.updateNotice` (`from`, `to`,
  the commit count, the kept files). `refreshUpdates` shows it once the marks of the apply that follows are computed,
  naming the marked items whose last commit is in `from..to`, the enabled ones first (`noticeEntries`, `noticeText`).
  Commits that touch no item keep the old text, without a button; commits that are all the user's own show nothing.
  Only the window that synced shows it; the marks show in every window.
- **What changed** (`whatChangedCommand`) and **Show changes** (`showChangesCommand`) open diffs through
  `team-plugins-git:` documents. The content provider serves `git show <rev>:<path>` for `HEAD` or a full object id
  (a commit, or a tree; `revFileArgs`; an empty rev is an absent side) of any managed or local repository, and, when the request has a
  `server`, only that server's entry (`serverText`). A skill with several files opens `vscode.changes(title, [[label,
  left, right], ...])`: the handler wants both sides of every entry, so an absent side is a `team-plugins-git:` URI
  with an empty rev (Cursor 3.32, VS Code 1.147). `vscode.diff` is used for a single file. A skill diff lists only
  the files that differ (`changedFiles`; the seen side is read with tree ids as revisions): one file opens
  `vscode.diff` titled `<skill>/<file>` (just the skill for SKILL.md), none shows "No file of ... differs". **Show
  changes** on an unmarked file row shows the last commit that touched that file.
  Accepting a paused row counts as seeing it, in both hosts (`approvedChanges`): an item's mark goes, and a script is
  seen as one file of its skill, which stays marked while another file of it is unseen. Nothing else of the update is
  acknowledged, and a mark that can't be written never stops the approval (it is logged).
  Acknowledgments use the entries and commit shown. Under the seen lock, they merge into the latest record when
  HEAD and the corresponding seen entries still match the snapshot.
- Marks are file decorations too (`itemDecoration`): the badge holds at most two characters (`FileDecoration.validate`
  throws on more), so a project item with a mark reads `PN` or `PM`. A decoration has no tooltip: Cursor appends it to
  the row's own tooltip after ` • `, which already carries the project and mark lines (the mark line showed twice,
  request 51 hand check). The number on the view's icon is `TreeView.badge`, set after every `refreshUpdates`.

### Pausing

Request 60. What an update changed that runs code does not run until the user accepts it. `lib/codeVersions.js` reads the
code a commit holds (`codeOf`: reads the commit tree with `git ls-tree -r -l -z` and fetches the needed metadata and item
blobs with `git cat-file --batch` into an in-memory `fs` passed to `readCatalog`, with no temporary checkout on disk unless
`.gitattributes` names a git filter;
`readCode` keeps the last 8 commits in `<storage>/code/<key>.json`).
`lib/pausing.js` decides and holds the record.

- **Components and keys**, from content only: `server:` (sha1 of the entry), `hooks:` (sha1 of version and hooks; a manifest
  with inline hooks: only the hooks), `script:` (git object id; a script is a file with a known extension or the executable
  bit) and `declared:` (the `mcpServers` of a manifest, the files it names and the plugin's own `.mcp.json` and `mcp.json`,
  which Cursor merges below a declaration although the view doesn't list them; also with an empty declaration). Nothing
  tells which hook, server or skill runs a script. A script notes the innermost skill whose folder holds it (`skill`) only
  because the copy leaves out the folder of a skill that is off.
- **The record** `<storage>/accepted/<sha1 of the normalised URL, 16>.json`: `accepted` keys with dates, `items` per clone
  (the last commit at which a server, hook group, script or declaring plugin was accepted: only wording and the diff), `asked`, and a `revision` that changes only with
  `accepted`. Missing: the baseline accepts every component of every clone on disk (also written before the first update
  after installing this version). Damaged: nothing accepted. Every apply re-reads it under the copy lock.
- **Deciding** (`pausedItems`, `applyPauses`): a server or hook group the raw selection turns on pauses when its version is
  not accepted (`added` when no clone knew it, else `changed`), and a plugin with declared servers pauses as a whole for
  them; the rest of it is then listed once it is back. A script of an active plugin is an entry of its own (kind `script`,
  id `<plugin id>/script/<path>`), unless its skill is off. `applyPauses` takes the paused items out of the selection, leaves
  it alone for scripts, and keeps the selection before the pauses in `raw`: the view ticks a plugin from it, and
  counts only what isn't paused.
  `heldScripts` lists the unaccepted scripts of every plugin, also one that is off, each with the last accepted version when
  what runs it is on (`acceptedVersion`, shared with OpenCode): a copy must not receive them. OpenCode uses the `held` of
  `pausedItems`.
- **The view** (`lib/treeModel.js`): a paused script is paused on its file row (`pauseFileRow`: box, icon, text, context
  value `script.paused`, the entry's id as `key`), and the folders and the skill above it count it (`pausedBelow`). Those
  and every paused row have the colour `teamPlugins.pausedItemForeground`, which wins over the marks and the project
  colours; the `N`/`M` badge stays. After each refresh the tree opens the rows above what is paused or marked and was not
  before (`rowsToShow`, `rowsNotShown`, `PluginTree.showRowsSoon`), only while the view is visible.
- **Own commits** (`trustOwn`): a component is accepted when every commit since an accepted version is the user's (author
  email of `git var GIT_AUTHOR_IDENT`). Up to 500 commits; a moved unaccepted file, more commits or no email: paused.
  `pausedBeyondOwn` repeats it until it finds no more: a plugin paused as a whole hides its hooks and scripts.
- **The copies**: `syncCopy(..., held)` never copies the repository's version of a held file: the copy keeps the version it
  has, and one that has none (a new project's copy, a skill turned on again) gets the last accepted version, or none when no
  version was accepted. It carries no executable bit from the repository for it; a plugin
  paused as a whole is `frozen`: only its conflicts are read. `plan.accepted` is the record's revision, re-read under the lock
  and in `checkManagedPlan` (a different one is `staleCopyError`). A watcher on `accepted/` applies when another window's
  revision differs.
- **Asking** (`syncManaged`'s `prepare`): called under the checkout lock before the rebase, and before a switch once its
  target is fetched (Cursor only records its baseline then, and never asks). With `ask`
  (activation, timer, offline retry, a changed source except a new URL or branch) it computes what the update would pause
  (`tree`: the tip, or what the rebase of the clone's own commits gives, `rebasedTree`) and a non-empty
  answer gives `{ kind: 'waiting', items }`: nothing changes, the row says `Update available`, one message a day per
  repository (`asked`) offers **Update now**. The clone serves every project, so it counts what any project of `setup.json`
  has on (`configured.selectionOfAll`); the message marks what only others have on (`elsewhere`). **Sync now**, Discard, Merge default and **Update now** never ask.
- **Accepting** (`acceptPaused`, `acceptTurnedOn`) handles explicit actions. A paused row reviews only its own
  component. `componentsToAccept` identifies the scripts of a skill or the scripts outside skills and declared
  servers of a plugin. The record serves every project, so what one of them already has on is not newly on: it stays paused
  until its row is ticked. The other clones of the repository are read too (`onInOtherClones`, `keysOn`): a project on another
  branch can have the same code under another name. When one can't be read, the tick accepts nothing. A plugin or item with code that was never accepted can't be
  renamed, on or off (`unreviewed`, checked again under the repository lock): the pause names the old id and path, so the code
  would run under the new ones.
- **Known limits**: see the README; the question before an update reads the choices of other projects with this window's
  branches; a hand-made uncommitted rename of a
  paused item's folder is the user's own work; an edit of a held script in the copy is a conflict like any other.
- Live scenarios: `pausing.live.js` (rows, copy, a real server that only starts once ticked, notification, Show changes,
  ticking, team preset, personal preset switch and reset), `pausing-ask.live.js` (the question, Later, once a day, Update now, silent text updates
  and own commits, Sync now, the sync of a start, a clone moved by another window, another project's items) and `pausing-commands.live.js` (Commit and
  push, Merge default, Discard, a branch switch, two accepted branches). Storage folders: `accepted/`, `code/`, `incoming/`.

### Checks

- `lib/checks.js` (pure) finds what Cursor silently drops or misreads. A problem is `{ file, line, severity, message }`
  (`error`: dropped or ignored; `warning`: loaded but degraded). `readCatalog` computes them per file it reads: an item
  carries `problems` (frontmatter, description, agent body, conflict markers, same name as an earlier skill or rule), a
  plugin carries those of its `plugin.json` and MCP files, the catalog those of `marketplace.json` and of the warnings
  that are not about one loaded plugin. `warnings` keep their texts (they are logged).
- A skill whose `name:` isn't its folder's name has a warning (`nameProblem`, in Cursor only), as Cursor's documentation wants them the same.
  It has `push: false`, and `pushProblems` leaves it out: Cursor loads the skill, and two names are right in OpenCode.
- `pushProblems` (before **Commit and push** and **Push to a new branch…**, `confirmChecks` in `extension.js`) keeps the
  repository-level problems, those of the plugins that contain a path the push carries (`sync.changedPaths`: the status
  files, and the files of the unpushed commits) and, for a changed file outside any item, a conflict marker check. The
  modal offers **Push anyway** and **Open files**. If the check throws, including a failed diff of unpushed commits,
  a modal gives the reason and requires **Push anyway** before the push flow continues.
- `doApply` ends with `updateDiagnostics`: every problem with a file goes to one `DiagnosticCollection` ("Team plugins"),
  mirrored on the same file of a working copy (the path an agent edits). The collection is replaced only when its content
  changed.
- Why our own YAML checker: Cursor reads each item with gray-matter 4.0.3 (js-yaml 3 `safeLoad`) inside a `try`, so a
  throw drops the item without a log line, and the checker needs no dependency. It is line based and was calibrated
  against Cursor's own gray-matter on 86 frontmatter texts (0 false positives; 1 known miss: a plain value with a ` #`
  comment followed by an indented `b: c` line). Facts measured on Cursor 3.32.4 (2026-11-26, the agent host's loader run
  on probe plugins):
  - A frontmatter gray-matter can't parse drops a skill, rule, command or agent. No frontmatter, an empty one, a missing,
    empty or non-string `description`, a folded `>` value, a BOM or CRLF load fine. A `---` that is never closed makes
    the whole file the frontmatter (dropped unless it holds only `key: value` lines). Tabs in indentation are valid
    (js-yaml 3), `yes` is a string, `12`, `2024-01-01`, `true` are not.
  - A skill without a description is listed to the agent by path only; skills of a plugin are de-duplicated by their
    normalised name (frontmatter `name`, else the folder), rules too; an agent with an empty body is dropped. A rule
    without `description`, `globs` or `alwaysApply` is manual only: not flagged (it can be intended).
  - `plugin.json` and `marketplace.json` are read with strict `JSON.parse` (a comment, a trailing comma or a BOM makes
    Cursor ignore the file); `mcp.json` and `.mcp.json` with jsonc-parser (comments and trailing commas are fine), so the
    catalog reads them as JSONC (`parseJsonc`).
  - Diagnostics: the agent's `ReadLints` tool takes absolute paths and reads the workbench's marker service without a
    workspace filter, so an extension's diagnostics of a file outside the workspace reach it (code reading of the
    Cursor 3.32.4 bundles; not yet seen live: the hand check of 0.8.5 confirmed the Problems panel, on the clone and
    the copy paths, but couldn't run the agent); only errors and warnings are returned, and for an open document markers older than its version
    are dropped. A marker records the open document's version when it is set, so `updateDiagnostics` (at every apply)
    compares the problems together with the open documents' versions and sets the collection again when either changed.

### Context cost

- `lib/context.js` (pure; requires `checks` only, because `catalog` requires it) estimates what the selection puts in
  every chat, at 4 characters per token. `itemContext` runs in `readCatalog` (`itemChild`) for each skill and rule and
  stores `context` on the child: `{ apply, chars, globs? }` with `apply` `always`, `globs`, `agent` or `manual` for a
  rule, `always`, `description` or `hidden` for a skill. Estimating these items requires valid frontmatter when it is
  present. It reads the frontmatter keys through `lintFrontmatter`, whose
  `keys` entries carry `end` (the 0-based line just after the value) so a `globs` list over several lines can be read.
- `itemChild` stores `instructionChars` for commands and agents with a nonempty trimmed body and no item error.
  `itemLine` rounds it up at four characters per token for the item tooltip. Workbench sends a command's body after
  argument expansion, and the agent host supplies a subagent's body as its prompt with the description carried
  separately. The estimate covers the source body before expansion, prompt assembly, or tokenization.
- `itemChild` also stores a compact `meta` summary (`checks.itemMeta`: readability, content/frontmatter/body flags,
  frontmatter `name`) reused by `lib/outside.js` (`pluginItemRow` and `teamKey`) without retaining raw file text.
- `costOf` sums a set of children into buckets (always-applied, descriptions, matching files) and rounds each bucket to
  tokens once; `costLines` writes the tooltip lines, `itemLine` an item's line, `selectionCost` the cost of the ticked
  items of the active plugins (the preset pickers). `buildTree` shows a plugin's cost in its row and tooltip and an
  item's line in its tooltip. The row **Active items** and the status bar tooltip total the active items
  (`lib/setupTree.js` `activeCost`).
- Facts measured on Cursor 3.32.4 (2026-11-27), read in the agent host bundle
  (`resources/app/extensions/cursor-agent-host/dist/4846.js`) and the YAML values run through Cursor's own gray-matter
  4.0.3:
  1. A plugin rule's type: `alwaysApply` the boolean `true` -> always; else a non-empty `globs` -> for matching files;
     else a non-empty string `description` -> the agent fetches it; else manual (only when mentioned).
  2. `alwaysApply` must be a boolean (`true`, `True`, `TRUE` are; `yes` and `"true"` are strings). `globs` is a string
     split on commas outside `{...}`, or an array of strings; anything else is ignored. `description` counts only as a
     string. The rule's content is the whole file text.
  3. Skills go through the same function: a skill with `alwaysApply: true` becomes an always-applied rule with its whole
     content and is left out of the skill list; every other skill is sent with its description and a
     `disableModelInvocation` flag (`disable-model-invocation: true`).
  4. Descriptions of skills and agent-requested rules are cut at 1536 characters.
  5. Cursor builds the prompt on its server: how a description is wrapped, whether a `disable-model-invocation` skill is
     listed and whether subagent descriptions are in every chat can't be seen, hence an estimate.
- Per-chat totals omit MCP tool definitions, subagent descriptions and instructions, command instructions, the
  project's own rules and skills, user rules, `globs` on a skill, and a non-string `description` (read as text).

### Convert to OpenCode

- A plugin's OpenCode agents and servers are in `<plugin>/opencode/`: `agents/<path>.md`, `mcp.json` (`{ "servers": { ... } }`, OpenCode's own structure) and
  `converted.json`, which holds for each item a hash of the Cursor source it was made from and one of what was written. `lib/catalog.js` reads
  them through `lib/openCode.js`, so both extensions show the same state. A plugin without the folder gets no new field, row or problem.
- Only an entry in `converted.json` makes a file or server the version of a Cursor item. Without one it is `Native`: a row of its own in OpenCode, none in Cursor.
  Converting a plugin skips native items and never offers to delete them. Converting the Cursor item of the same name asks first.
- Conversion is one way and explicit. Nothing is translated when OpenCode loads a plugin, and a source that changes makes its version "Outdated"
  until someone converts it again or marks it as up to date. OpenCode uses the outdated version meanwhile.
- The command (`convertToOpenCodeCommand`) sends the waiting edits of the copies first, plans, asks, then applies: every file or none. It never
  commits. The state shows as an item's problems do, so the check before a push covers it: "Invalid" is an error, the others are warnings.
- Rename moves the version and its entry in `converted.json` in the same undo.
- Out of reach: agents and servers whose paths `plugin.json` declares, as they have no row.

## Remote windows (Remote-SSH)

- Cursor's agent runs on the remote machine, so the extension (`extensionKind: ["workspace"]`) runs there too and must
  be installed there.
- The managed clone and the plugin copies are in the remote extension storage
  (`~/.cursor-server/data/User/globalStorage/mathieugun.cursor-team-plugins`). git runs on that machine (2.38 or later,
  on its PATH or `git.path` in the remote settings), with that machine's credentials and SSH keys.
- Repositories and the update interval are application settings shared by local and remote windows.
  `teamPlugins.localRepositories` is a machine setting and contains paths on the remote machine in a remote
  window. `teamPlugins.projectRepositories` pins branches in the remote workspace settings. Personal presets and
  project customizations live in the remote extension storage.
- Each machine has its own clones: an agent's edit in a remote window lands in that machine's clone and shows in its
  Local changes; it is committed and pushed from a window on that machine. Several windows on the same remote machine
  share its clone, as local windows do.
- Windows on the same SSH host and project share lasting choices. Each has its own temporary additions and plugin copies.
- The status bar tooltip shows `Machine: <host> (remote window)`, and the error messages name the machine. In a remote
  window, **Output > Team Plugins** and Cursor's own plugin log are on the remote machine.

## Platform notes

- SSH: git's bundled ssh fails fast without a console (unknown host key, passphrase without agent). Windows' own
  OpenSSH and PuTTY's plink wait silently for a question the extension can't show: git is stopped after 2 minutes
  without output and the message suggests a terminal.
- SSH keys with a passphrase are not supported: the background git can't unlock them, and an agent started in a
  terminal (`ssh-agent`, `ssh-add`) is not visible to Cursor (`SSH_AUTH_SOCK` exists only in that terminal). Only
  Windows' agent service with `core.sshCommand` set to Windows' OpenSSH would work (not tested).
- On Linux and macOS (and on remote machines), git keeps HTTPS credentials only with a credential helper
  (`credential.helper store`, `gh auth setup-git`, ...).
- Forwarding local credentials or an SSH agent to the git of a remote machine is not supported (agent forwarding is not
  tested).
- WSL and dev containers are not tested; they should work the same way (install the extension on that side). A dev
  container rebuild loses the clone, which is cloned again at the next start.
- The view's checkboxes have two states (`TreeItemCheckboxState` is `Unchecked`/`Checked` in Cursor 3.31, VS Code
  1.128): a partly enabled plugin stays unticked, with a `pie-chart` icon and a checkbox tooltip giving the count.
- The view uses file decorations for update marks and conflicts. The **Conflicts** group and its files carry
  `team-plugins://conflict/<id>` with `teamPlugins.conflictForeground`. Custom tree views apply
  `explorer.decorations.colors` and `explorer.decorations.badges`. Cursor uses the selection foreground for the
  selected row while the view has keyboard focus.

## Known limits (details)

- After a reload Cursor can leave the Team Plugins view blank (see `docs/code-shape.md`). **Open Team Plugins** in the status bar
  entry's picker, the notifications, the walkthrough and the commands that open the view repair it; the view's icon and Cursor's own
  **View: Show Team Plugins** can't: the extension isn't told about them. Not repaired either when the view was moved to
  the other side bar than the Explorer's: the detour through the Explorer then changes nothing there
  (from Cursor's code, not tested).
- Marketplace entries whose source is not a folder of the repository (GitHub or URL sources) are skipped.
- Custom component paths declared in `plugin.json` are read for hooks, `skills` and `rules` as Cursor reads them
  (`skills` and `rules` get ids `<plugin>/skills/<path>` and `<plugin>/rules/<path>`, a declared root skill gets
  `skills/SKILL.md`, and outside paths are flagged). Declared `commands`, `agents` and `mcpServers` are still not
  selectable: their files always come with the plugin. Not handled for declared `skills`/`rules`: a root `SKILL.md` when
  `skills` is not declared; nested files of the default `rules/` folder (stay flat); links in the default
  `skills/`/`rules/` folders that point outside the plugin (still listed); `"skills": ["."]` with a root `SKILL.md`
  unticked (the copy has no `SKILL.md`, so Cursor's fallback scans the root's subfolders); a file that is both a
  skill and a rule (kept in the copy when either is ticked); a declared `rules` entry pointing at an MCP file (`mcp.json`)
  when an MCP server in it is selected and the rule is unticked (the file stays in the copy for the server and `plugin.json`
  is not rewritten, so the rule stays active); a declared skill folder holding nested skill folders (its
  fingerprint and diff include the nested files); duplicate tie-break order inside one folder scan (Cursor follows
  filesystem `readdir` order, we sort); and a declared path that does not exist (gives no problem, as Cursor is silent).
- Cursor's agent host keeps the first normalized invocation name, using frontmatter `name` or the file stem and
  visiting files before descending into subfolders. The workbench also deduplicates commands by filename. The view
  keeps all paths selectable, including those Cursor shadows while another file is enabled.
- The selector applies to the entire Hooks group. Plugin assets stay available whenever the plugin is registered.
- An MCP file with some servers left out is generated in the copy (rewritten as `JSON.stringify(..., 2)`): it
  only goes from the repository to the copy. Edits there never reach the repository and are saved aside.
  Deleting the generated copy causes the extension to regenerate it.
- An MCP file is read as JSONC like Cursor (comments, trailing commas), so the servers of such a file are selectable
  and a copy of it (generated) loses its comments. One that doesn't parse even so gives a warning and a
  problem; its servers are not selectable and the file always comes with the plugin.
- Checks: the YAML checker flags only the forms it knows (a plain value with `: `, a value starting with `*`, `[`, `@`,
  `` ` ``, `%`, `!`, text after a closing quote or bracket, a quote or bracket never closed, a duplicate key, bad
  indentation) and may miss rarer errors (a plain value with a ` #` comment followed by an indented `key: value` line,
  errors inside nested maps beyond a plain `key: value`). A rule without a description that is neither `alwaysApply`
  nor glob-attached and a command without a description are not flagged. Relative links to missing files are not checked. Hooks, scripts and other assets get only the conflict marker
  check, and only in changed files at push time. Diagnostics and
  `ReadLints` were not probed in a Remote-SSH window. The problems of a repository that is not loaded (listed twice,
  hidden by name) are not shown or published.
- With a local repository outside a `.cursor/plugins` folder, Cursor may list the skills among the rules; the agent
  still gets them.
- Enterprise teams whose admin turned off "Allow Local Plugin Imports": not tested whether it also blocks extension
  plugins.
- A conflict between a working copy and the repository is resolved by keeping one of the two
  versions. A real conflict with the team's commits is never merged by the extension.
- A file that can't be read makes the copy sync fail (`cannot sync the plugin copy of ...` in the log), and so does a
  folder that can't be read, except in the source of a local clone or the drafts, where it is left out.
  A copy edit made between Discard's confirmation and its reset is discarded with the rest.
- The warning for an unreadable folder shows once per folder and reason per window, not again after it recovers and
  fails later.
- The commit includes every change of the managed clone (`git add -A`); there is no per-file choice.
- A clone of a local or network-share path that copies for more than 2 minutes without output is stopped.
- Switching a managed clone to an empty repository (no branch yet) is an error.
- The getting started walkthrough was not probed in a Remote-SSH window. A sync that fails because git can't be
  started doesn't point to **Check git**.
- Automatic adoption covers the neutral 1.1.0 and 1.2.0 holders. Cleanup keeps older holders with pending edits
  and conflicts.
- A symlink or junction created inside a copy is left out of the sync (see the log), never followed. One that stands
  where an unticked item, a generated file or turned off hooks would be fails the sync.
- A git filter is seen when a `.gitattributes` of the commit or the clone's `.git/info/attributes` names it, not when only the
  user's global attributes file does: a server in such a file is then read as git stores it.
- Symbolic links in a team plugin: a local clone gets the check on disk only, so a link that git wrote as a text file shows
  once the commit is refused on the managed clones. In a managed clone, such a file outside the plugins isn't seen when an
  uncommitted edit of `marketplace.json` makes its folder a plugin: the copy gets a file holding the link's target, and Commit and
  push refuses the edit. A plugin with a link
  made by hand is off in a new window until it is removed, and most actions on the repository wait for it. That is
  so for every plugin that runs from a copy. In a local clone or the drafts, a link stops the copy of the plugin that
  holds it: an unticked item turns that plugin off until the repair, more ticks leave it running as it was, and an edit
  waits in the copy. A conflict choice is refused while the plugin, or the path of the copy's file, has a link.
- In the extension's storage, only the files inside a plugin may be changed by hand (`04-simple-rules.md`). A copy's folder
  replaced by a link isn't supported: the extension may read its record, list or hash its files, offer them as unsent
  edits, or change the date of the link's target.
- A sync that stops halfway (a locked file) can leave an item just ticked in the copy: unticked before a retry succeeds, it
  stays on until then. A locked sync record is met first, before the copy changes.
- A sync that stops halfway (a locked file in the copy, Cursor killed) has updated files that its record doesn't have yet. A
  retry settles it. If the source goes back to its former version first (`git checkout other`, then `git checkout main`
  before a retry succeeds), the next sync takes those files for edits of the copy: it writes the other branch's version in
  the clone, or deletes a file there, without a conflict. Git doesn't fail, since the locked file isn't in the clone.
  `git status` shows the changes and `git restore` undoes them: a branch switch only touches committed files. A plugin that
  runs in place has no copy, so it isn't concerned.
- Rare cases that can lose a change waiting in a copy (each needs it made before the sync, normally half a second):
  - A draft deleted by hand, then created again with the same name, gets the former copy and what waits in it: a new file is
    added to the draft, and a file deleted in the copy is deleted in the draft if it has exactly its former content. A managed
    plugin that leaves the catalog and comes back does the same.
  - A folder of a local clone or a draft that nobody can open, with a change waiting below it in the copy: when the last
    item is ticked, the change stays in the copy until the plugin runs from it again. A file deleted there whose item is unticked comes
    back when the item is ticked again.
  - A change of the executable bit alone, in an item that is unticked before the sync, is forgotten.
- Case is compared with JavaScript's `toLowerCase`: equal to NTFS for ASCII names, approximate for some other characters
  (two names NTFS treats as one may still read as two).
- Windows git (`core.ignorecase`) does not record a case-only rename: a spelling carried into the clone is not pushed
  (the team keeps the old spelling).
- Assumed: every folder of a repository, and of the extension's storage, looks names up with the same case rule as its
  root (case sensitivity is set per folder on Windows, but a mix inside one tree takes a deliberate `fsutil file
  setCaseSensitiveInfo`, or a folder created from WSL in a clone made by Windows). The rule is probed at the two roots
  only, so a nested folder with another rule is not handled.
- When only one side is case-insensitive (the repository and the copy on different filesystems: a clone made from WSL
  on the Windows drive, a local repository on a FAT drive of a Linux machine), a spelling difference is reported in the
  log, never renamed. A side with two names that differ only in case leaves both out; an item left out of the selection
  never matches a selected one that differs only in case; a conflict that two spellings of one folder match, or that
  goes through a folder that can't be listed, is refused rather than guessed. Not handled there: a non-item folder
  named like an excluded item in another case (`skills/UP/notes.txt` beside the excluded skill `skills/up`) is left out
  of the copy with it, and a file and a folder whose names differ only in case (`cache` and `Cache/`) make the first
  build of the copy fail (logged, nothing lost).
- A case rename where each side renamed a different part (a folder on one side, a file name on the other) is reported,
  not merged.
- A frontmatter description written as a quoted string over several lines shows only as written on the first line.
- After the window that did the timed fetches closes, the next timed update in another window can be up to half an
  interval late.
- Update summary: MCP servers in the same `mcp.json` / `.mcp.json` are attributed per server by walking touching
  commits; when history is truncated (older than the last 1000 commits) or unreadable, the server is treated as
  uncertain and keeps its update mark rather than auto-marking seen. A rename (recorded in `marketplace.json`) moves the record, but the
  renamed item usually shows as updated. An item whose last change is older than the last 1000 commits has no "Last
  changed by" line. A version that a force-push made unreachable (and git pruned) diffs against an empty left side. The
  notification shows only in the window that synced; the marks show in every window.
- A plugin with the same name installed from a marketplace conflicts with the one this extension registers.
- A company index repository (one entry that lists the team repositories) and per-repository update intervals are not
  done: follow-ups.
- Following two branches of one repository is not possible: the second entry is `listed twice`. In a multi-root window,
  two folders cannot follow two branches of the same repository at once (the first matching `projectRepositories`
  `branch` wins).
- The clone of a repository removed from the list, and an unused `<canonical>+<sha8>` project-branch clone after
  **Use global branch**, are not deleted (they stay in `repos/` in the extension's storage).
- Two URLs of one repository that differ only in the case of the path are two repositories (two clones).
- Renaming a repository (its `marketplace.json` `name`) is followed through `repo-names.json` (read and written under its lock) for the people who already
  follow it; someone who starts following it after the rename reads a project's old `<old name>:...` ids as unknown (the
  project's items are added again once). No command renames a repository: edit its `marketplace.json`.
- Rename: references to the old name inside other files (a skill naming another, a rule linking a file) are not
  updated. The records are never pruned (delete them by hand once every teammate has synced). A case-only rename of a
  folder named by hand (`Review` -> `review` on Windows) is refused as "already exists". An editor open on a renamed file is not reopened on the new path. The F2 binding is not
  tested by the live scenarios (key presses can't be automated): without a tree element the command takes
  `treeView.selection[0]`.
- `filterMcpJson` drops the comments of the generated MCP file (it is never written back to the
  repository).
- A JSONC `mcp.json` that `parseJsonc` rejects is refused by Add MCP server and skipped by Rename.
- Pull requests from a fork (a user with no write access at all) are not supported: the message says to ask for write
  access.
- The page of a branch pushed earlier (after the notification closed) is offered again by **Open pull request** on the
  repository row, for GitHub, GitLab and Azure DevOps; other hosts still only get the URL in the log.
- Hosts other than GitHub, GitLab and Azure DevOps get a page only when the server prints one on the push (Bitbucket
  Server, Azure DevOps Server and Gitea without the message get none: the message says to open the pull request on the
  hosting service). A printed page targets the server's default branch, not necessarily the branch the clone follows.
- An SSH host alias (`github.com-work` in `~/.ssh/config`) is an unknown host: only a printed URL is used.
- The Azure DevOps page form (`pullrequestcreate?sourceRef=&targetRef=`) is not confirmed by Microsoft's docs
  (2026-11-26): check it on a real Azure DevOps repository.
- Upgrades are handled from the releases before 24 December 2026, up to 1.1.0 (request 107): the settings and ids of 0.4
  (`importRepositories`, `setup.qualifyImportedIds`), its single clone, and the copies of 1.0.18 with the edits in them (`adoptSharedCopy`).
  Exception: the clone folders that 0.9.3 named otherwise (a URL with `@` in its password, a `<transport>::` prefix, an IPv6 or one-letter
  host). Such a repository is cloned again; the old folder stays on disk, with any edit in it.
- The neutral layout needs 2.2.1 of the Cursor extension and 1.2.0 of the OpenCode plugin. An older one finds no
  marketplace and shows no plugin. Nothing moves a repository from one layout to the other.
- Upgrade from 1.1.0 to v2.0.0 (`92-project-selection.md`): `teamPlugins.enabled` and `teamPlugins.excluded`
  are imported once into the personal **Default** preset (left untouched with `deprecationMessage`). Retired
  `teamPlugins.projectEnabled`/`projectDisabled` are ignored without modifying workspace files, while
  `teamPlugins.projectRepositories` branch pins remain active. Emptying **Default** never triggers another import.
- Writing a plugin rewrites the `marketplace.json` or `mcp.json` it edits with `JSON.stringify(obj, null, 2)`: their
  formatting (indentation, key layout) changes.
- Drafts live on the extension host, with no backup or cross-machine sync. A drafts folder created by another
  window appears on the next apply.
- Share with team: a Remote-SSH window's file system has no trash (`vscode.workspace.fs.delete` with `useTrash` fails
  with "Unable to delete file ... via trash because provider does not support it", live test 0.8.0 on a Linux host),
  hence the confirmed permanent delete there. A personal `~/.cursor` item is addressed with `Uri.file` in a remote
  window: deleting it there was not tried live (a failure is shown, nothing else is deleted). The command palette lists only the `.cursor` folders at the root of each workspace folder and `~/.cursor` (its skills, commands
  and agents, no rules); the Explorer's right-click works on any `.cursor` folder.
- OpenCode, what an automatic update doesn't ask about (the reasons are in `docs/code-shape.md`):
  - Two ticked plugins of a repository have a server of the same name, both accepted. A rename of one plugin that keeps its
    folder can change which one comes first: the other server takes over without a question.
  - The only ticked item of a plugin is one added by hand in the clone. When the team removes that plugin from the
    marketplace and puts it back, the repository's servers restart without a question, as no commit has that item.
  - A server that writes a file beside its script restarts at the next publication, with or without an update, also while a
    question is open: the snapshot is repaired. Python's cache is the exception.
  - An update that gives a repository the name of another one, or a former name that ticks still use, can hide that other
    repository or untick its plugins: its servers stop. Only the servers of the repository that is updated are checked.
  - A new marketplace name that a leftover tick in the settings already uses (`company:docs`) turns that plugin on, and the
    repository's servers restart without a question.
- OpenCode: when the Git server's default branch no longer exists and the settings go back to the default, the clone stays
  where it is, and the row goes on saying `waiting to switch`.

## OpenCode plugin (`opencode/`)

- Lives under `opencode/` with its own `opencode/package.json` (`@mathieugun/opencode-team-plugins`, version `1.4.0`,
  plain CommonJS, zero dependencies). Requires shared modules via `../lib/...` directly (`lib/` is never duplicated).
- `node scripts/opencode-live-test.js [main | first | presets | setup | temporary | current | native] [--npm] [--keep]` (macOS, about 2.5 min: without a name, all scenarios at the
  same time, each in an app of its own; `presets` alone takes 20 s) runs the packed plugin in the real OpenCode Desktop
  (`OPENCODE_APP`, else `/Applications/OpenCode.app`, only read) with no window: a copy with its own home folder, in a
  sandbox without the window server, the Keychain, the internet or the user's OpenCode files. `presets`
  (`scripts/opencode-live-presets.js`) covers personal and team presets, `setup` (`scripts/opencode-live-setup.js`) My setup and Catalog in the panel,
  `temporary` (`scripts/opencode-live-temporary.js`) addition lifetime, overlap, confirmation and project isolation, and `current`
  (`scripts/opencode-live-current.js`) the control above the message box and its estimate against what a model is sent. `native`
  (`scripts/opencode-live-native.js`) a neutral repository without Cursor files: its agent and servers, an update that waits, a rename that waits and a restart. `first`
  (`scripts/opencode-live-first.js`) is the journey of `opencode/README.md` on the demo of `scripts/make-demo.js`, from an OpenCode without any
  setup to two projects, a restart, a paused agent and the command line. It checks the README's numbers and leaves its pictures (`settings.png`,
  `control.png` and `panel.png`, copied by hand to `docs/media/opencode-*.png`) in the run's folder with `--keep`; `TMPDIR=/private/tmp` gives
  shorter paths in them. `main` covers an invalid
  `team-plugins.json` and its recovery, adding and removing a repository, the tree (dash, folding, keyboard, hover buttons,
  right-click menu, the panel in a session), loading, pausing and accepting a script and an agent (also with an update that arrives meanwhile), an unreadable clone, two projects open
  at once with other choices (a change meant for the other one refused, a damaged `setup.json`, a tick that leaves the servers of the other one running, a
  project opened through a link), one reload for a tick, a local clone (added through RPC, as the folder picker is a system dialog), update marks and their message, and a new update interval then turned
  off. The installed copy has shorter limits in its `lib/polling.js`, so that this takes seconds, and notes each reload in `reloads.log`. Then it stops the app and starts the app's command-line program: the skills and
  commands of each project, a rule and a command's arguments in the requests to a fake model on this machine, the description of a hidden skill in none of them, a read-only team agent under a
  global `shell: allow`, and a repository that can't be read. A failure keeps the run's folder (log, screenshot, elements on screen). The run's
  `service.json` gives its background server a port of its own, so it can run beside the user's OpenCode, whose server stays up
  after the app is closed, and beside another run: on the same port, the second server waits without a word.
  With `--npm` (needs `npm`), the plugin is installed as a user would: `npm publish` to a registry that the test runs on this
  machine, then `opencode plugin add`. Run it before a release, and after a change to `scripts/package-opencode.js`.
- `opencode/gui/` (`plugin.toml`, `app.js`, `init.js`, `tree.js`, `setupRows.js`, `currentSetup.js`, `presets.js`, `presetDialog.js`, `temporaryDialog.js`) is self-contained for OpenCode Desktop's sandbox (no `../../lib/`
  requires: they fail there). `app.js` runs once per Desktop process for startup and periodic syncs; `init.js` runs per window for
  the settings page, the side panel, diff dialogs, and live reloads via `rpc.team-plugins.stateChanged`. `tree.js` turns the answer
  of `getState` into rows, as plain data; `setupRows.js` puts My setup above them in a project's panel; `init.js` draws them all in one
  `ui.virtualList`, so that a row can be scrolled to. `presets.js` has the flows of the presets
  and their one dialog (a stack of views), `presetDialog.js` draws the views.
- Presets (request 100): `opencode/presets.js` works out the library, the editor, the team preset and the last look; the rules are those
  of Cursor (`lib/personal.js`, `lib/presetActions.js`) with `usable`, the items that OpenCode can load. RPC: `getPreset`,
  `previewPreset` (returns a view and a token, writes nothing) and `savePreset` (works out the same again under the lock of
  `setup.json` and refuses another token). An action that changes one project's setup names it. Tests:
  `test/opencode-presets.test.js` (server) and `test/opencode-presets-gui.test.js` (window, with a server that answers as asked);
  `actOnPreset` of `test/opencode-helpers.js` does both calls.
- My setup (request 101): `opencode/setupView.js` works out a project's `setup` (active items, customizations, problems, Undo) and the
  `counts` of repositories and plugins from the answer of `getState` and what the project gave to OpenCode (`loadedItems`, `delivered`,
  from `getContextInfo`). The grouping, the list of customizations and the Undo rules are those of Cursor (`lib/setupTree.js`,
  `lib/setup.js`). RPC: `toggleItem` takes `undo: true`, `undoUntick` takes back that untick, `resetChoices` removes customizations. Tests:
  `test/opencode-setup-view.test.js` (server) and `test/opencode-setup-gui.test.js` (window).
- Rows (request 110): an action with `words` is the button of its row, all others are behind **…** (`withWords` in `gui/tree.js`). `panelRows` and
  `settingsRows` (`gui/setupRows.js`) give the rows of the two pages. What a failed sync is called in a few words (`shortCause` in
  `lib/remoteErrors.js`, `repoCause` and `canSyncAgain` in `lib/treeModel.js`) is shared with Cursor. Tests: `test/opencode-rows.test.js`.
- Temporary additions (request 102): `opencode/additions.js` holds records by project in server memory. `lib/temporary.js` captures membership,
  follows renames within the supplying repository, and computes overlap. The manager publishes snapshots for the union of lasting and temporary
  choices; individual temporary items and local clone entries stay in their records, outside `resolved.json`. The session reads that project's
  records after its lasting items. RPC methods are `listTemporary`, `previewTemporary`, `addTemporary`, `removeTemporary` and `keepTemporary`.
  The add token covers the choice and its preview, and removal drops the in-memory record before waiting for a publication. Tests are in
  `test/opencode-additions.test.js`, `test/opencode-temporary.test.js` and `test/opencode-presets-gui.test.js`.
- Current setup and the estimate (request 103): `opencode/cost.js` (pure) says what an item adds to a request and words a cost; sums
  and rounding are those of `lib/context.js`. `convert.js` and `opencode/index.js` set `context` on catalog and loaded items. The
  state and parts of the control are those of Cursor's entry (`lib/statusBar.js`), worked out in `setupView.js`;
  `gui/currentSetup.js` draws the control and its menu from them, and `init.js` wires the composer pill, the command and the focus.
  Tests: `test/opencode-cost.test.js` and `test/opencode-current-setup-gui.test.js`.
- First use (request 104): `getState` answers `start`, which is worked out at each question and not stored: `repository` without any
  repository or local clone, `choose` while nothing is chosen, else `''`. In a project `setupView.js` decides with `isEmptySetup`
  (`lib/setupTree.js`, as Cursor's first use; `''` before the first load); in the settings it is `choose` while no project has a
  preset, a choice or a temporary addition and the default preset is empty. `setupRows.js` draws the ways to start in place of the preset and Active items,
  and no Catalog without a repository; `init.js` adds the first row of the settings, and says a repository that was added but can't
  be used (the problem of its row, read after the add) instead of offering its presets. Tests:
  `test/opencode-setup-view.test.js`, `test/opencode-setup-gui.test.js` and `test/opencode-presets-gui.test.js`.
- Two OpenCode servers with a Desktop window each can share the same data folder. Each guards approvals for its own additions, so a tick on one
  server can accept changed code that is temporarily active only on the other server. A single Desktop instance shares one server.
- MCP servers (request 75): the manager publishes a server with its entry of `opencode/mcp.json` as written; `opencode/index.js`
  expands the variables (`opencode/servers.js`) and gives it to OpenCode through `ctx.mcp.transform`. Pausing and marks use
  the kind `openCodeServer`; the catalog item and its row stay `mcp`. An automatic sync that would restart a connected server
  waits (`prepare` of `lib/sync.js`) and `syncNow` answers with `questions`, at most once a day per repository; the start of
  a repaired configuration doesn't ask, as no window reads its answer. This covers a change of the marketplace's plugins and
  of the server's default branch too, not a switch to a branch named in the settings. A startup or timed sync is left out for
  being recent only when the clone is on the wanted branch and the last result didn't wait.
- What each project ticks (request 99) is in `setup.json` of the data folder, in the format of `lib/setup.js`, with the sha256 of the
  project's folder as its key. `resolved.json` (version 2) holds the union of the items once, and for the default and each project which of
  them it uses. A change from a window names the project it was drawn for, and another instance refuses it. There is no code for what 0.1.x
  stored (`enabled` and `excluded` of `team-plugins.json` are unknown keys).
- Local clones are read where they are by each session (`opencode/localClones.js`); the steps from the settings to the merged
  catalog and selection are shared with Cursor (`lib/configured.js`).
- Update marks (`opencode/marks.js`): `readSummary` (`lib/updates.js`) gives both extensions the marks of a repository. OpenCode passes the
  items that it can load only, and keeps its records in its own `seen/<key>.json`. `getState` reads them, sends each repository's counts
  with their commit, and says which rows to open (`rowsToOpen`, with `rowsToShow` and `rowsNotShown` of `lib/treeModel.js`) from what the
  window's views opened themselves at (`shown`). `markSeen` takes the commits that were shown. `syncNow` answers with `notices`; `app.js`
  passes those of a sync that nobody clicked to the windows, and one of them shows the message.
- By hand before a release, in the real app: the folder picker of **Add local clone**, once; and with two windows open, a timed
  update shows its message once, in the window used last.
- Build and verify the self-contained npm tarball:
  `node scripts/package-opencode.js` (writes `dist/opencode-team-plugins-<version>.tgz` with `package/opencode/` and
  `package/lib/` side by side) and `node scripts/package-opencode.js --verify <tgz>`.
- Release from `main`: bump `version` in both `opencode/package.json` and `opencode/gui/plugin.toml`, commit with
  subject `Release: opencode-v<version>`, tag `opencode-v<version>`, and push both refs atomically.
  `.github/workflows/checks.yml` calls `.github/workflows/release-opencode.yml`, which verifies the tarball, creates the
  GitHub release via `scripts/release.py` (`RELEASE_ASSET`), and publishes to npm when `NPM_TOKEN` is set.
- Runtime paths follow XDG defaults and can be overridden for tests or live trials with
  `OPENCODE_TEAM_PLUGINS_CONFIG` and `OPENCODE_TEAM_PLUGINS_DATA`.
- Cursor's `scripts/package.js` packages nothing from `opencode/`.
