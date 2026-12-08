# Plan 52: several live scenarios in one Cursor launch

## Context

- Repository: cursor-team-plugins (plain JavaScript, CommonJS, no dependency). Request: 52-shared-live-launches.md
  (read its **Decisions** section: it overrides the "To plan" list where they differ). Version stays 1.0.12 (developer
  tooling only, nothing users see).
- Branch `request/52-shared-live-launches` (already created). Don't commit.
- Files involved:
  - `scripts/live-test.js`: `runLaunch` (lines 318-483) runs one scenario per Cursor launch; `runAll` (525-637) holds
    the queue (`queue`, longest-first at 579-583) and the workers (`work`, 588-603); `launchTimings` (291-316).
  - `test/live/runner.js`: `exports.run` (33-182) activates the extension, runs one scenario, writes `result.json`.
  - `extension.js`: `testHook(context, uriHandler)` (6285-6387), `activate` (6389-6544), `deactivate` (6546-6557),
    `testIdle` (6215).
  - `test/live/startup.live.js`, `test/live/project-overrides-multiroot.live.js`: get a `launch` declaration.
  - `test/fixtures/live-fake/cursor.js` (the fake Cursor) and `test/fixtures/live-fake/scenarios/*.live.js`,
    `test/live-test.test.js`.
  - Docs: `docs/development.md` (lines 94-160, the `scripts/live-test.js` bullet), `docs/code-shape.md` (after the
    bullet "The isolated instance exits 0 even when the runner fails", line 241), `AGENTS.md` (line 68).

## Measured facts (don't measure them again)

From the request's probes (2026-12-08, Cursor 3.33.34, isolated instance through `scripts/live-test.js`):

- `workbench.action.restartExtensionHost`, `workbench.action.reloadWindow` and `vscode.openFolder` each end the run:
  with `--extensionTestsPath` Cursor quits 0.1 s after the extension host exits. So scenarios can only be chained by
  restarting the extension **inside** one extension host, and a launch can't switch its workspace.
- Restart in place works (3 scenarios, 2 repositories): `hook.idle()`, the old module's `deactivate()`, every
  subscription of the old context disposed in reverse order; settings through
  `getConfiguration().update(key, value | undefined, ConfigurationTarget.Global)`; every `require.cache` entry under the
  repository root deleted, then `require(extension.js).activate(context)` with the substitute context
  `{ extension, extensionMode, globalStorageUri, logUri, subscriptions: [] }` (the only fields `extension.js` reads:
  `context.extension.id`, `extensionMode`, `globalStorageUri`, `logUri`, `subscriptions`; checked again by grep for
  this plan). Teardown plus `activate()` 12-23 ms; whole switch 0.4-0.6 s. Cursor's log showed the old plugin
  unregistered and the new one registered; tree, repository states, commands and the URI handler belonged to the new
  instance, no "command already exists" error, nothing left over.
- A registered plugin folder can't be deleted until Cursor exits (`review`, the plugin with MCP servers, stayed
  `EPERM` after 30 s of retries). So each scenario after the first in a launch gets its **own storage folder**; the
  launcher already wipes `ud` (which holds all of them) before each launch.
- `fs.rmSync` fails with `EPERM` on a clone's read-only git files: use `removeTree` / the script's `wipe`.

Checked for this plan (2026-12-09, Cursor 3.33.34, temporary probe scenario run twice through `scripts/live-test.js
--jobs 1`, removed after):

- `ws/.vscode/settings.json` rewritten from outside while Cursor runs: `getConfiguration('teamPlugins', folderUri)
  .inspect(key).workspaceValue` shows the new value after 0.2-0.4 s (polled every 200 ms); the whole `.vscode` folder
  deleted: `undefined` after 0.4 s; recreated with another key: 0.4 s. A Global `update()` resolves in about 30 ms and
  `inspect().globalValue` shows it at once.
- `lib/git.js:71` spawns git with `{ ...process.env, ... }` at every call; the only other environment variable the
  extension reads is `TEAM_PLUGINS_OUTSIDE_FIXTURE_HOME`, at every `OutsideTree.scan()` (`extension.js:2047`). So a
  scenario's `env` set in the extension host's `process.env` before its instance starts reaches everything the
  scenarios use. The fixture's MCP servers are `url` servers (no env).
- The scenarios' settings use only `teamPlugins.*` keys; `package.json` contributes 12 such keys (scopes: 4 `resource`:
  `projectEnabled`, `projectDisabled`, `projectPlugins`, `projectRepositories`; the rest `application` or `machine`).
- `extension.js` keeps no `globalState`/`workspaceState`/`secrets` use; its timers and watchers are stopped by
  `deactivate()` or are disposables in `context.subscriptions`.

From the project notes (not checked again): settings written with `update` persist in the profile's
`User/settings.json` (the launcher writes it fresh before each launch); Cursor keeps a folder in the real home per
opened workspace path (keep the fixed `ws` path); `GIT_CONFIG_*` of the caller must not reach Cursor (`gitEnv`).

## Design

### Words

- **Run**: one scenario run (one entry of the requested list). Its token, `<slot>-<NN>-<8 hex>` (today's launch id
  format), is what its `result.json` must carry, in the field `run` (renamed from `launch`); environment variable
  `TEAM_PLUGINS_LIVE_RUN` (renamed from `TEAM_PLUGINS_LIVE_LAUNCH`).
- **Launch**: one Cursor process. Id `<slot>-<worker>-<k>` (`k` counts the launches of that worker from 1, e.g.
  `s1-w2-3`). **Position**: 1 for the scenario that started the launch, 2, 3... for the next ones.

### Scenario declaration `launch`

- A scenario module may export `launch: 'first'` or `launch: 'own'`; anything else (when present) is a `UsageError`
  when `runAll` loads the chosen scenarios: `scenario <name>: launch must be 'first' or 'own', got <JSON value>`.
- `'first'`: only ever the first scenario of a launch (others may follow it). `test/live/startup.live.js` declares
  it (it checks a real start, and `t.mcpLogs()` of a later scenario would hide logs that already exist).
- `'own'`: alone in its launch (nothing joins it). `test/live/project-overrides-multiroot.live.js` declares it.
- A setup that returns a non-empty `folders` array in a scenario without `launch: 'own'` throws
  `new Error(\`scenario ${name}: setup returned folders, so it must declare launch: 'own'\`)` (an unexpected error: it
  ends the run like any setup error today).
- Add a comment line on each declaration saying why (the reasons above).

### Queue (in `runAll`)

- `queue` is built as today (longest-first when more than one worker), then the scenarios with `launch: 'first'` are
  moved to its front, keeping their relative order (with any `--jobs`).
- A worker loop: while no unexpected error happened and `queue` is not empty, `queue.shift()` starts a **new launch**
  on this worker; that launch then serves the runner's asks.
- **Joining**: when the runner of a launch asks for the next scenario, the launcher answers with the first scenario of
  `queue` (in order) whose `launch` is undefined, removing it from `queue`; it answers `done` when there is none, when
  the launch's first scenario is `'own'`, when the scenario just finished failed, or when an unexpected error happened
  in the run (`failed` set).
- `order` keeps recording the 1-based index of every scenario when it starts (new launch or join).

### Worker folders

- `w<M>/` keeps `ud`, `ext`, `repos`, `ws` and gets `ch` (the ask/answer channel). At the start of each launch all five
  are wiped and recreated (as `runLaunch` does today for four).
- Each run gets its own fixture folder `repos/<NN>` (created before its setup; `ctx.repos` is that folder; `<NN>` only,
  no name, to keep fixture paths short under MAX_PATH).
- Before the setup of a scenario at position 2 or more, every entry inside `ws` is removed with `wipe` (the folder
  itself stays: Cursor has it open).
- Out folder per run as today: `out/<NN>-<name>/` with `data.json`, `result.json`, `logs/` on failure. `cursor.log` (the
  launch's stdout and stderr) is written in the out folder of the launch's first scenario; every record of that launch
  points to it (`cursorLog`).
- Storage folder of a scenario at position 2 or more:
  `ud/User/globalStorage/<publisher>.<name>-<NN>` (`mathieugun.cursor-team-plugins-<NN>`; read publisher and name from
  `package.json`). Position 1 uses Cursor's own `globalStorageUri`, as today.

### Setup of one run (shared by both positions)

As in `runLaunch` today, extracted into a function: `ctx` (`root` = worker folder, `repos` = `repos/<NN>`, `ws`,
`repoRoot`, `makeTestRepo`, `fakeSshCommand`, `url`), `s = (await scenario.setup(ctx)) || {}`, the `folders` check above,
`workspaceSettings` written to `ws/.vscode/settings.json` (as today), `folders` handled as today (only position 1 can
have them, since `'own'` scenarios always start a launch), `data.json` written. Position 1 also writes
`ud/User/settings.json` from `s.settings` (as today); for a later position the settings travel in the answer.

### Spawn (position 1)

As today, with `TEAM_PLUGINS_LIVE_RUN` instead of `TEAM_PLUGINS_LIVE_LAUNCH` and one more variable,
`TEAM_PLUGINS_LIVE_CHANNEL` = the worker's `ch` folder. `base = gitEnv(process.env, gitconfig)` (without `ELECTRON_RUN_AS_NODE`) is kept
for the restores below; the spawn env stays `{ ...base, ...s.env, TEAM_PLUGINS_LIVE_* }`.

### Ask/answer protocol (files in `ch`, both sides poll every 100 ms, both write atomically: `<file>.tmp` then rename)

- After a scenario **passed** and its instance was shut down (see Runner), the runner writes `ask-<n>.json`
  (`n` = 1, 2, ... per launch) with `{ "after": "<run token of that scenario>" }`.
- The launcher answers with `answer-<n>.json`, either `{ "done": true }` or:

  ```json
  {
    "done": false,
    "scenario": "<absolute path of the .live.js>",
    "result": "<out>/result.json",
    "data": "<out>/data.json",
    "run": "<run token>",
    "deadline": 1765000000000,
    "storage": "<ud>/User/globalStorage/mathieugun.cursor-team-plugins-<NN>",
    "settings": { "...": "s.settings or {}" },
    "workspaceSettings": { "...": "s.workspaceSettings or {}" },
    "restore": { "KEY": "base value, or null to delete" },
    "env": { "...": "s.env or {}" }
  }
  ```

  `restore` holds every key of the env the runner currently has set for the previous scenario (position 1: its
  `s.env`; later: the previous answer's `env`), with `base[key]` or `null` when `base` has no such key.
- The runner waits at most 120 s for an answer; without one it returns (Cursor then exits).

### Launcher side of one launch (replaces `runLaunch`)

The launch keeps `current` (the run given to Cursor and not yet recorded), its `setupStart`, `startAt` (spawn or answer
time), and a kill timer.

1. Wipe the folders, set up the first run, spawn (as today; record `cursorLog`). Arm the kill timer with that run's
   timeout (`timeoutSec option || scenario.timeoutSec || DEFAULT_TIMEOUT_SEC`); the deadline given to the runner is
   `armAt + timeoutMs - graceMs(timeoutMs)` (as today, `armAt` = spawn time).
2. Wait for `ch/ask-<n>.json` **or** Cursor's exit, whichever comes first.
3. On an ask: clear the timer; `endAt = now`; read and classify `current`'s result exactly as today (missing,
   invalid, another run's token: `invalid result (written by another run)`, `ok: false`), then record it (below).
   - `current` failed, or no scenario can join (see Queue): write `{ "done": true }` and go to 2 (only the exit can
     follow).
   - Otherwise take the joining scenario, empty `ws`, run its setup (setupStart = the ask time), write the answer,
     arm the timer for it (`armAt` = answer time, deadline in the answer as in step 1), make it `current`, `n++`, go
     to 2.
   - If that setup throws: write `{ "done": true }`, wait for the exit, then rethrow (the run ends as today on an
     unexpected error; the scenario whose setup threw gets no record).
4. On exit: clear the timer; if there is a `current`, classify it with today's rules (`spawnError`, missing result:
   `timed out after <n> s` when the timer killed Cursor, else `no result (Cursor exited with code <code>; see
   <cursorLog>)`; `ok: false` or killed), with one more rule after the token check: a result with `ok: true` and a
   `shutdownError` field fails with `instance shutdown failed: <first line of shutdownError>`. Record it with
   `endAt` = exit time. The launch is over.
5. When the kill timer fires: mark killed, `killTree(child.pid)` (as today); the exit then arrives at step 4 and the
   run in `current` is the one that timed out.

On a failed record: copy Cursor's newest log session into the run's `out/<NN>-<name>/logs` (as today) and print the
`FAIL` and `details:` lines (as today).

### Records, timings and report

- Record per run: `{ index, name, run, launch, position, ok, failure, seconds, out, cursorLog, timings }`.
- `launchTimings` becomes per run, from `{ setupStart, startAt, endAt, position }`:
  `setupMs = startAt - setupStart`; `startMs = since(startAt, steps[0].at)` at position 1, else `null`;
  `restartMs` the same at position 2 or more, else `null`; `stepsMs` as today; `shutdownMs = since(rec.ended, endAt)`;
  `totalMs = endAt - setupStart`; `steps` as today. `seconds = (endAt - setupStart) / 1000` (one decimal, as today);
  `durations.json` keeps storing `seconds` of passing runs.
  Position 1: `setupStart` = the launch's start (before the wipes), `startAt` = spawn. Later: `setupStart` = the ask,
  `startAt` = the answer. `endAt` = the next ask, or the exit.
- `PASS` line: `PASS <name> (<total> s: setup <a>, start <b>, steps <c>, shutdown <d>)` at position 1;
  `restart <b>` instead of `start <b>` at a later position. `FAIL` lines unchanged.
- Last line: `<passed>/<total> scenarios passed in <wall> s (<w> worker(s), <l> launch(es))`, singular for 1
  (`1 worker`, `1 launch`).
- `summary.json`: as today plus `"launches": <count>`; each result carries `run`, `launch`, `position`, `cursorLog`.
- `runAll` also returns `launches` (the count) beside today's fields.

### Runner (`test/live/runner.js`)

Restructure `exports.run` into a loop over runs. Per run, everything the current body does stays (the `result`
object, `timed`, `save`, `waitFor`, `t`, the deadline race, the `finally` that reads `hook.calls()` and
`hook.logLines()`), with these changes:

- `result.run` = the run token (position 1: `TEAM_PLUGINS_LIVE_RUN`; later: the answer's `run`). The result, data
  and scenario files and the deadline come from the environment at position 1 and from the answer later (never read
  `TEAM_PLUGINS_LIVE_*` after the first run: they stay set in `process.env` for the whole launch).
- `timings.started` = when the runner starts this run (position 1: entry of `run()`; later: when the answer was
  read). Starting the instance (position 1: `vscode.extensions.getExtension(EXTENSION_ID).activate()`; later:
  `restart(answer)` below) is inside the run's `try`, so its failure is that run's error (as an activation failure is
  today), and `timings.activated` is set after it.
- Logs of the run (positions 2+ only): right before the new instance is activated (inside `restart`, after the
  settings and the editors), record the size of every `Cursor Plugins.log` under the session folder and the set of
  `mcp-server-plugin-*` names in `window1`. `t.pluginsLog()` returns, per file, only the bytes after the recorded size
  (a file that is new or smaller than recorded: all of it), joined with `\n` as today; `t.mcpLogs()` returns only names
  not in the recorded set. At position 1 both return everything, as today (the extension may have registered plugins
  before `run()` was called).
- After the run (result saved): if `result.ok` is false or `TEAM_PLUGINS_LIVE_CHANNEL` is unset, return. Otherwise
  `await hook.shutdown()`; if it throws, set `result.shutdownError = err.stack || String(err)`, save, and return.
  Then write `ask-<n>.json`, wait for the answer; `done` (or no answer in 120 s): return; else the next run.
- `restart(answer)`, in this order:
  1. Environment: for each `[key, value]` of `answer.restore`: `value === null` deletes `process.env[key]`, else sets
     it; then each `[key, value]` of `answer.env` is set.
  2. User settings: the keys are every property of `package.json`'s `contributes.configuration` (an object or an
     array of objects; read with `require(path.join(ext.extensionPath, 'package.json'))`) plus the keys of
     `answer.settings`. For each key, target = `answer.settings[key]` (or `undefined` when absent); skip the key when
     `util.isDeepStrictEqual(config.inspect(key)?.globalValue, target)`, else
     `await vscode.workspace.getConfiguration().update(key, target, vscode.ConfigurationTarget.Global)`.
  3. Workspace settings (the launcher wrote the file): with `uri = vscode.workspace.workspaceFolders[0].uri`, the keys
     are the contributed keys whose `scope` is `resource` plus the keys of `answer.workspaceSettings`; poll every
     100 ms, at most 10 s, until for every key `util.isDeepStrictEqual(
     vscode.workspace.getConfiguration(undefined, uri).inspect(key)?.workspaceValue, answer.workspaceSettings[key])`
     (absent: `undefined`). At the limit throw `workspace settings not applied after 10 s: <key> is <JSON or
     undefined>, expected <JSON or undefined>` (the first key that differs).
  4. `await vscode.commands.executeCommand('workbench.action.closeAllEditors')` (`walkthrough`, `create-repo` and
     `updates` open tabs).
  5. Record the log offsets (above).
  6. Delete every `require.cache` key inside `ext.extensionPath` (path.relative does not start with `..` and is not
     absolute) except `__filename` (the runner itself). Scenario modules are reloaded too.
  7. `const mod = require(path.join(ext.extensionPath, ext.packageJSON.main))`, then
     `hook = mod.activate({ extension: ext, extensionMode: vscode.ExtensionMode.Test, globalStorageUri:
     vscode.Uri.file(answer.storage), logUri: vscode.Uri.file(firstHook.logUri), subscriptions: [] })` where
     `firstHook` is the hook of position 1 (all hooks report the same `logUri`). No hook: throw `no test hook: the
     extension did not start in Test mode` (as today).
- The scenario module is `require`d per run as today (after step 6 it is a fresh copy).

Keep the header comment of `runner.js` accurate (it now runs a sequence of scenarios when the launcher passes a
channel).

### Test hook (`extension.js`, `testHook`)

Add one member (Test mode only, nothing changes outside it), after `idle`:

```js
    // ends this instance so the live runner can start the next scenario in the same extension host (request 52)
    shutdown: async () => {
      await testIdle();
      await deactivate();
      const errors = [];
      for (const d of context.subscriptions.splice(0).reverse()) {
        try {
          d.dispose();
        } catch (err) {
          errors.push(err);
        }
      }
      if (errors.length) {
        throw errors[0];
      }
    },
```

### Header comment of `scripts/live-test.js`

Rewrite it for the new model: a worker keeps its Cursor and runs scenarios one after another (the runner asks for the
next one through `ch`), `launch: 'first' | 'own'`, folders `w<M>/` (`ud`, `ext`, `repos/<NN>`, `ws`, `ch`), `out/<NN>-<name>`
per run, a result believed only when it carries the run's token.

## Impact

- `runAll`'s callers: `main()` (unchanged apart from reading `summary`), `test/live-test.test.js`. Its return value gains
  `launches`; records gain `run`, `position`, `cursorLog` and `launch` changes meaning (launch id, no longer the token).
- `durations.json`: later-position runs record shorter `seconds` (no boot). Only the longest-first order reads it;
  no change needed.
- `scripts/live_check.py` and CI don't run `live-test.js` (check with grep; if one does, report it).
- Scenarios: `ctx.repos` is now `repos/<NN>` instead of `repos` (no scenario relies on the folder's name; they join
  paths under it). `t.pluginsLog()`/`t.mcpLogs()` return only the run's own part at positions 2+.
- `extension.js` outside Test mode: unchanged (the new member lives in the object only Test mode returns).

## Not handled

- A later scenario's `env` reaches only the extension host (`process.env`), not Cursor's main process or the MCP
  servers it starts. None of today's scenarios needs that; a scenario that does declares `launch: 'first'`. Say so in
  docs/development.md.
- Context keys set with `setContext` by an earlier instance stay until the next instance sets them; scenarios run
  commands directly, so `when` clauses don't matter.
- A Cursor that exits right after an answer was written: that run is reported as `no result`, not run again.
- A scenario that fails only after another one: per the request's decisions, the scenario or the reset gets fixed.
  The implementer reports it (see Don't), doesn't fix it.
- The new `DEFAULT_JOBS`, its comment and the timings in docs/development.md: measured and written at the final tests
  (not by the implementer).

## Tests

All in `test/live-test.test.js` against the fake Cursor (`test/fixtures/live-fake/`). Node's `test` runner, the
existing `setup(t)` helper.

### Fake Cursor (`test/fixtures/live-fake/cursor.js`)

Rewrite it to follow the runner's protocol:

- `current` = `{ result: TEAM_PLUGINS_LIVE_RESULT, data: TEAM_PLUGINS_LIVE_DATA, run: TEAM_PLUGINS_LIVE_RUN,
  deadline: TEAM_PLUGINS_LIVE_DEADLINE }`; `answer` = `null` at position 1. The marker file
  (`<user-data-dir>/logs/session/marker.txt`) holds the first run's token.
- Loop: read `current`'s data; act on `data.behaviour`:
  - `pass`: write today's passing result with `run` instead of `launch`, plus `pid: process.pid`,
    `storage: answer ? answer.storage : null`, `settings: answer ? answer.settings : null`,
    `workspaceSettings: answer ? answer.workspaceSettings : null`, and `env` as today (its `deadline` is `current.deadline`).
    Then, if `TEAM_PLUGINS_LIVE_CHANNEL` is set: write `ask-<n>.json` (atomically), poll `answer-<n>.json` every 50 ms
    for at most 30 s; `done` or none: exit 0; else apply `restore` then `env` to `process.env` (as the runner does),
    `current` = the answer's `result`/`data`/`run`/`deadline`, `answer` = the answer, `n++`, loop. Without a channel:
    exit 0.
  - `fail`, `none`, `crash`, `stale` (a result whose `run` is `another-run`), `hang`, `hang-after-pass`: as today, and
    none of them asks (the fake stops, exits or hangs as today).
  - `shutdown-fail` (new): write the passing result plus `shutdownError: 'Error: dispose failed\n    at here'`, then exit 0.
- Header comment: list the behaviours and the protocol in one or two lines each.

### Fixture scenarios (`test/fixtures/live-fake/scenarios/`)

- `multiroot.live.js`: add `launch: 'own'`.
- New `first.live.js`: `launch: 'first'`, behaviour `pass`.
- New `settings.live.js`: setup returns `settings: { 'teamPlugins.enabled': ['a:b'] }`,
  `workspaceSettings: { 'teamPlugins.projectPlugins': ['x'] }`, `data: { behaviour: 'pass', repos: ctx.repos }`.
- New `folders-undeclared.live.js`: setup returns `folders: [{ name: 'a' }]`, `data: { behaviour: 'pass' }`, no `launch`.
- New `bad-launch.live.js`: `launch: 'sometimes'`, behaviour `pass`.
- New `shutdown-fail.live.js`: behaviour `shutdown-fail`.
- Each with the one-line header comment the others have.

### Existing tests to adapt

- `a duplicate name cannot pass on the result of its first launch` → rename to `a scenario given twice cannot pass on
  the result of its first run`: `['flaky', 'flaky']`, `jobs: 1`: passed 1 of 2; `results[1].failure` matches
  `/^no result \(Cursor exited with code 0/`; out folders end with `01-flaky` and `02-flaky`; `results[0].run !==
  results[1].run`; `results[0].launch === results[1].launch`; positions `[1, 2]`.
- `a result written by another launch is invalid` → `... another run ...`; failure `invalid result (written by another run)`.
- `a failure names the last step...`: the marker equals `result.run`.
- `timings: ...`: also `timings.restartMs === null`, and the last line is `1/1 scenarios passed in <x> s (1 worker, 1 launch)`
  (match `/^1\/1 scenarios passed in \d+\.\d s \(1 worker, 1 launch\)$/`); `summary.launches === 1`.
- `two simultaneous runs take different slots`: both `result.run` and `result.launch` start with `<slot>-`.
- `a scenario with folders opens a code-workspace...`: unchanged expectations (multiroot now declares `'own'`).
- The others keep their expectations; run them and keep them green.

### New tests (input -> expected)

1. `scenarios share one Cursor launch, each with its own storage and fixtures`: `['pass', 'pass', 'settings']`,
   `jobs: 1` -> passed 3; one `launch` value for all three; positions `[1, 2, 3]`; the three `result.json` have the same
   `pid`; `storage` of run 1 is `null`, of runs 2 and 3 ends with `mathieugun.cursor-team-plugins-02` / `-03`;
   run 3's `settings` deep-equals `{ 'teamPlugins.enabled': ['a:b'] }` and `workspaceSettings` deep-equals
   `{ 'teamPlugins.projectPlugins': ['x'] }`; `<slot>/w1/ws/.vscode/settings.json` deep-equals
   `{ 'teamPlugins.projectPlugins': ['x'] }`; run 3's `data.repos` equals `<slot>/w1/repos/03`; run 3's `env.deadline`
   is greater than run 2's `timings.ended` (a deadline per scenario); `summary.launches === 1`; the log has
   one line matching `/^PASS pass \(\d+\.\d s: setup [\d.]+, start /` and one matching
   `/^PASS pass \(\d+\.\d s: setup [\d.]+, restart /`; record 2's `timings.startMs === null` and `restartMs >= 0`.
2. `the environment of a scenario does not reach the next one in its launch`: `['env', 'pass']`, `jobs: 1` -> run 2's
   `env.TP_FAKE_VAR === null`, `env.GIT_CONFIG_GLOBAL` is the run's `gitconfig`; then `['pass', 'env']`, `jobs: 1` ->
   run 2's `env.TP_FAKE_VAR === 'kept'` and both runs share a launch.
3. `a failure in the middle of a launch ends it and the next scenario starts a new launch`: `['pass', 'fail', 'pass']`,
   `jobs: 1` -> `ok` `[true, false, true]`; `launch` of 1 and 2 equal, of 3 different; positions `[1, 2, 1]`;
   `<out of fail>/logs/marker.txt` equals `results[0].run`; `summary.launches === 2`.
4. `a timeout in the middle of a launch kills it and the next scenario starts a new launch`: `['pass', 'hang', 'pass']`,
   `jobs: 1` -> `results[1].failure === 'timed out after 1 s'`; `results[2].ok`; `results[2].launch !==
   results[1].launch`; total time under 30 s.
5. `launch: 'first' starts a launch and launch: 'own' runs alone`: `['pass', 'multiroot', 'first', 'pass']`, `jobs: 1`
   -> `order` `[3, 1, 4, 2]`; `first`, the first `pass` and the second `pass` share a launch with positions 1, 2, 3;
   `multiroot` has its own launch, position 1; `summary.launches === 2`.
6. `a scenario whose setup returns folders must declare launch: 'own'`: `runAll(['folders-undeclared'])` rejects with a
   message matching `/setup returned folders, so it must declare launch: 'own'/`.
7. `an invalid launch value is a usage error`: `runAll(['bad-launch'])` rejects with `err.name === 'UsageError'` and
   message `scenario bad-launch: launch must be 'first' or 'own', got "sometimes"`.
8. `a failed instance shutdown fails the scenario and ends its launch`: `['shutdown-fail', 'pass']`, `jobs: 1` ->
   `results[0].ok === false`, `results[0].failure === 'instance shutdown failed: Error: dispose failed'`;
   `results[1].ok`; different launches.

The hidden-desktop test (`pass`, `hang`, `crash`, `jobs: 2`) keeps its expectations: `hang` now joins `pass`'s launch
and still times out after 1 s.

## Keep in step

- `docs/development.md`, the `scripts/live-test.js` bullet (lines 94-160):
  - the scenario exports `{ timeoutSec?, launch?, setup(ctx), run(t) }` and what `launch: 'first' | 'own'` mean (and
    that `folders` requires `'own'`);
  - a new sub-bullet **Shared launches**: each worker keeps its Cursor; after a passing scenario the runner shuts the
    instance down (`hook.shutdown()`), asks the launcher through `w<M>/ch` for the next scenario that can join, and
    restarts the extension in place (env restored and set, the 12 `teamPlugins.*` user settings set, the workspace
    settings waited for, editors closed, the modules reloaded, a storage folder per scenario because a registered
    plugin folder stays locked until Cursor exits); a failed or timed-out scenario ends its launch and the queue goes
    on in a new one; the first scenario of each launch is a real start; a later scenario's `env` reaches only the
    extension host; `t.pluginsLog()`/`t.mcpLogs()` return only the run's own part from position 2;
  - the folder sub-bullet: `w<M>/` with `ch` and `repos/<NN>` per run, `ws` emptied before each later scenario, `out/<NN>-<name>`
    per run with `cursor.log` in the launch's first run;
  - usage: `--jobs 1` keeps the requested order except that `launch: 'first'` scenarios go first;
  - results and timings: the run token (`TEAM_PLUGINS_LIVE_RUN`, `run` in `result.json`), `restart` in the `PASS` line,
    `launch`/`position` in `summary.json`, the launches in the last line; the timeout is per scenario (the kill timer
    covers the scenario running now);
  - "To add a scenario": a scenario must leave nothing that influences the next one in the same launch (restore what it
    changes in `process.env` and `hook.respond`, close its servers, keep no module-level state); one that does is fixed;
  - the hook list: add `shutdown`.
  - Leave the measured timings paragraph (lines 141-145) as it is: it is rewritten at the final tests.
- `docs/code-shape.md`, after the bullet "The isolated instance exits 0 even when the runner fails..." (line 241), one
  bullet: with `--extensionTestsPath` restarting the extension host or reloading the window ends the run (Cursor quits
  when the extension host exits), so the live runner chains scenarios by restarting the extension in place
  (`hook.shutdown()`, modules reloaded, `activate` with a substitute context); a registered plugin folder stays locked
  until Cursor exits, hence a storage folder per scenario (request 52 probes, Cursor 3.33.34).
- `AGENTS.md` line 68: `live-test.js` (isolated-Cursor scenario runner, one launch per scenario, ...) -> (isolated-Cursor
  scenario runner, each worker's Cursor runs scenarios one after another, parallel workers with `--jobs`, ...). Keep
  the file under 24,000 bytes.
- No README change (developer tooling). No version change.

## Commands

From the repository root:

```
node --check extension.js
node --check test/live/runner.js
node scripts/test.js live-test
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js
```

`node scripts/live-test.js` (the full live suite, isolated Cursor, allowed without asking) must end with
`21/21 scenarios passed`; run it once after the unit tests pass and report its last 8 lines (the `Slowest steps` block
and the totals) and the `PASS`/`FAIL` lines.

## Hand checks

None: the live suite is the end-to-end check and runs without the user; the fake Cursor covers the protocol, failures
and timeouts.

## Don't

- No commit. No change outside the files listed in this plan (Context, Tests, Keep in step) without reporting it;
  the request and plan files are not yours to edit; don't touch `.claude/implement.md`, `DEFAULT_JOBS` or the measured
  timings in docs/development.md.
- Never run `cursor --install-extension` or start the user's own Cursor; `node scripts/live-test.js` is allowed.
- Don't add dependencies, TypeScript or a bundler.
- Edit files with the Edit/Write tools, not `sed -i` (it changes line endings on Windows).
- If a live scenario fails only in the shared mode (it passes when run alone: `node scripts/live-test.js <name>`),
  don't change the scenario or work around it: stop and report the scenario, the scenarios before it in the same
  launch (from `out/summary.json`: same `launch`, lower `position`), and its failure and `result.json` error.
- Don't declare `launch: 'first'` or `'own'` on any scenario other than `startup` and `project-overrides-multiroot`.

## Changes after review

- After a `{ "done": true }` answer (nothing to join, a failed scenario, or a joining scenario whose setup threw) the
  launcher re-arms the kill timer with the launch's first scenario timeout, so a Cursor that doesn't exit can't hang
  the run; that kill is no scenario's failure.
- A result missing at an ask (the runner asked without writing one, which it never does) fails the run with
  `no result (the runner went on without writing one; see <cursorLog>)`.
- The `launch` value is validated when the chosen scenarios are loaded, before the slot is taken.
- Antigravity review (2026-12-09): the env restore looks a base variable up in any case on Windows (`sameEnvKey`:
  `Path` restores `PATH`, which was deleted before); the runner also resets `git.path` (read by the extension) and the
  keys of the previous scenario's `settings` and `workspaceSettings` (sent in the answer as `previousSettings` and
  `previousWorkspaceSettings`); the `'own'` test checks a joinable scenario waiting behind it, and the shared-launch test
  checks that the deadlines increase from run to run.
- Default workers (user's call, 2026-12-09): instead of three runs per `--jobs` value from 3 to 6 in both modes, the
  measurement stopped after 3 workers (3 runs per mode) and 4 workers (2 shared, 1 separate), then one shared run with
  5 workers; 62.7 s beat the 70.1-71.1 s of 4, so `DEFAULT_JOBS = 5`. `--jobs 6` was not measured.
