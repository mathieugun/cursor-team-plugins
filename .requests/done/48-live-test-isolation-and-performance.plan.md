# Plan 48: isolate live test launches, record timings, run scenarios in parallel

## Context

- Repository: cursor-team-plugins. Request: 48-live-test-isolation-and-performance.md. Version stays 1.0.10
  (developer tooling only, nothing packaged changes).
- Branch: `request/48-live-test-isolation-and-performance` (already created; never commit).
- Files involved:
  - `scripts/live-test.js` (257 lines): `findCursor` (l. 23), `wipe` (l. 41), `killTree` (l. 55), `newestSession`
    (l. 71), `readJson` (l. 83), `runScenario` (l. 91-199), `main` (l. 201-252).
  - `test/live/runner.js` (141 lines): `result` (l. 34), `t.step` (l. 56), `t.waitFor` (l. 60), `t.idle` (l. 78),
    `t.git` (l. 106), the scenario limit (l. 116-125).
  - New: `test/live-test.test.js`, `test/fixtures/live-fake/cursor.js`, `test/fixtures/live-fake/scenarios/*.live.js`.
  - Docs: `docs/development.md` (l. 72-86), `AGENTS.md` (l. 67, l. 114, the `test/` paragraph).

## Measured facts (don't measure them again)

- Duplicate names give a false pass: every launch of a scenario writes `out/<name>/result.json` and nothing removes
  the previous file before the next launch (read in `runScenario`, l. 92 and l. 146; reproduced with a fake Cursor
  by the request's author).
- `--timeout` is ignored for every scenario with `timeoutSec` (`scenario.timeoutSec || timeoutOpt || 90`, l. 143),
  and the runner computes its own limit `(scenario.timeoutSec || 90) - 10` from its own start (runner l. 116).
- Fixture setup (`scenario.setup` -> `makeTestRepo` -> `spawnSync('git')`, `scripts/make-test-repo.js` l. 18) runs
  in the launcher's process with the user's global Git config: only Cursor's env gets `GIT_CONFIG_GLOBAL` (l. 136).
  Inherited `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>` reach Cursor, which drops empty values
  (`missing config value GIT_CONFIG_VALUE_0`, request 48 audit and the Facts for plans in `.claude/implement.md`).
- Cursor creates `~/.cursor/projects/<slug of the workspace path>` in the real home for every workspace path
  (`c-Users-<user>-AppData-Local-Temp-tp-live-ws`); the audits' random roots already left 13 such folders. So
  workspace paths must come from a small fixed set, never a random name per run.
- Longer roots than the new ones passed all 19 scenarios (`%TEMP%\tp-audit-xxxxxxxx\tp-live\ws`, request 48 audit),
  so `%TEMP%\tp-live\s1\w2\ws` is short enough for git's MAX_PATH.
- Two simultaneous isolated Cursor instances (separate `--user-data-dir`, `--extensions-dir`, workspace) passed all
  19 scenarios in 129.9 s against 245.9 s serial (request 48, from the request, not checked again).
- Profile (2026-12-07, Cursor 3.33.23, `branches` and `updates` with a scratch runner that timed each step):
  `t.idle()` takes 1.4-1.8 s per call (1 s watcher debounce `debouncedApply`, the apply, then 300 ms quiet in
  `testIdle`), 17 of 31 s of `branches` steps and 12.5 of 21 s of `updates`; `t.git` totals at most 0.5 s per step;
  the first step starts 0.4-0.8 s after the runner's `run()`. Decision: no scenario changes (user's choice).
- Node on Windows: `process.kill(<dead pid>, 0)` throws `ESRCH`, `process.kill(process.pid, 0)` succeeds;
  `fs.openSync(file, 'wx')` on an existing file throws `EEXIST` (checked with Node 24, 2026-12-07).
- `scripts/test.js` runs every `test/*.test.js` with `node --test` (each file in its own process); CI runs the suite
  on Ubuntu and Windows, so the new test must pass on both. `test/` is not packaged (`scripts/package.js`
  `vsixEntries`).
- No scenario reads `ctx.root`; scenarios use `ctx.repos`, `ctx.ws`, `ctx.makeTestRepo`, `ctx.fakeSshCommand`,
  `ctx.url` (grep of `test/live/*.live.js`). `remote-errors` passes `GIT_SSH_COMMAND`/`GIT_SSH_VARIANT` through
  `s.env`, `outside` passes `TEAM_PLUGINS_OUTSIDE_FIXTURE_HOME`: scenario env must still win over the launcher's.

## Design

### Layout

```
<tmp>/tp-live/                 <tmp> = os.tmpdir() (runAll option `tmp` in tests)
  gitconfig                    test-owned global Git config, shared by every slot
  durations.json               { "<scenario>": <seconds of its last passing launch> }
  s<N>/                        one run slot, N = 1..8
    lock                       the pid of the run holding the slot
    w<M>/ud, ext, repos, ws    one worker's profile, extensions, fixtures and workspace (wiped before each launch)
    out/                       wiped at the start of the run
      <NN>-<name>/             one launch: data.json, result.json, cursor.log, logs/ on failure
      summary.json             the run's results and timings
```

- `NN` is the launch's 1-based position in the requested list, two digits (`01-startup`, `02-startup`).
- Old layout leftovers: after taking a slot, `wipe` `<tmp>/tp-live/{ud,ext,repos,ws,out}` when they exist.

### Slots (simultaneous invocations)

`acquireSlot(base)` for `n` = 1..8, `dir = base/s<n>`, `mkdirSync(dir, { recursive: true })`:
1. `fs.openSync(dir/lock, 'wx')`, write `String(process.pid)`, close: the slot is ours.
2. On `EEXIST`, read the lock: content that is a positive integer pid is alive when `process.kill(pid, 0)` succeeds
   or throws `EPERM`; empty or other content is alive when the lock's `mtimeMs` is under 10 s old (a run between
   open and write), else stale. Alive: next `n`. Stale: unlink it and try step 1 once more for this `n` (a second
   `EEXIST`: next `n`).
3. No slot: throw `Error('all 8 run slots of <base> are in use')`.

Returns `{ name: 's<n>', dir, release }`; `release()` unlinks the lock only if it still holds our pid. `runAll`
releases in a `finally`. A lock held by the same pid in the same process (the in-process tests) counts as alive.

### Git environment

`gitEnv(base, globalConfig)` returns a new object (input not mutated): a copy of `base` without every key matching
`/^GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/i`, with `GIT_CONFIG_GLOBAL = globalConfig`. Everything else
(system config, `GIT_CONFIG_NOSYSTEM`, `PATH`, `GIT_SSH_*`) is kept.

`runAll`, before any setup: writes `<base>/gitconfig` when its content differs from
`'[user]\n\tname = test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n'` (write a temp file in the same
folder, then `renameSync`), then applies `gitEnv` to `process.env` in place (delete the matching keys, set
`GIT_CONFIG_GLOBAL`), so fixture creation in `setup` uses it too.

Cursor's env per launch, in this order (later wins):
`{ ...gitEnv(process.env, gitconfig), ...s.env, TEAM_PLUGINS_LIVE_SCENARIO, TEAM_PLUGINS_LIVE_RESULT,
TEAM_PLUGINS_LIVE_DATA, TEAM_PLUGINS_LIVE_LAUNCH, TEAM_PLUGINS_LIVE_DEADLINE }`, then `delete env.ELECTRON_RUN_AS_NODE`.
A scenario's own `GIT_*` in `s.env` wins over the launcher's (today `GIT_CONFIG_GLOBAL` overrode it).

### Timeout and deadline

- `timeoutSec = opts.timeoutSec || scenario.timeoutSec || 90` (an explicit `--timeout` wins: user's decision).
- `graceMs(timeoutMs) = Math.min(10000, Math.floor(timeoutMs / 4))`.
- At spawn: `spawnAt = Date.now()`; the launcher kills the tree at `spawnAt + timeoutMs` (as today: `killed = true`,
  `killTree(child.pid)`, only when `child.pid` is set); `TEAM_PLUGINS_LIVE_DEADLINE = String(spawnAt + timeoutMs -
  graceMs)`.
- Runner: `const deadline = Number(process.env.TEAM_PLUGINS_LIVE_DEADLINE)`; `limitMs = deadline > 0 ?
  Math.max(0, deadline - Date.now()) : ((scenario.timeoutSec || 90) - 10) * 1000`; the rejection message becomes
  `scenario still running at its deadline (${Math.round(limitMs / 1000)} s after the runner started)`.

### Launch identity and result check

- Launch id: `` `${slot.name}-${NN}-${crypto.randomBytes(4).toString('hex')}` ``, passed as `TEAM_PLUGINS_LIVE_LAUNCH`.
- Runner: `result.launch = process.env.TEAM_PLUGINS_LIVE_LAUNCH || null`.
- Launcher, after exit (`readJson(resultFile)` as today), the failure in this order of checks:
  1. spawn `error` event: `cannot start Cursor: ${err.message}` (the `error` handler keeps the error; it resolves
     the exit promise as today).
  2. no result file or unparsable JSON: `killed ? 'timed out after ${timeoutSec} s' : 'no result (Cursor exited
     with code ${code}; see ${cursor.log path})'` (as today).
  3. not an object, or `typeof result.ok !== 'boolean'`: `invalid result (not a runner result)`.
  4. `result.launch !== launchId`: `invalid result (written by another launch)`.
  5. `!result.ok || killed`: as today (first line of `error`, `last step: ...`, `timed out after N s`, joined by
     `; `, else `failed`).
- On any failure: copy `newestSession(<worker>/ud/logs)` to `<out>/logs` as today (before the worker's next launch
  wipes `ud`), print `FAIL <name> (<total> s): <failure>` and `  details: <out>`.

### Timings

Runner (`test/live/runner.js`):
- `result.timings = { started: Date.now(), activated: null, ended: null, steps: [] }` at the start of `run`;
  `activated = Date.now()` right after `activate()` resolves; `ended = Date.now()` in the `finally`, before `save()`.
- `step(text)`: unchanged push to `result.steps`, plus `result.timings.steps.push({ text, at: Date.now(), idleMs: 0,
  waitMs: 0, gitMs: 0, gitCount: 0 })`.
- `waitFor`, `idle` and `git` add their elapsed milliseconds to the last entry of `timings.steps` (if any): `waitMs`,
  `idleMs`, `gitMs` and `gitCount += 1`. Write `waitFor` as a closure (`const waitFor = async (...) => ...; t.waitFor
  = waitFor`), not a method using `this`. A `git` inside a `waitFor` counts in both (documented as overlapping).

Launcher, from a result that passed checks 3 and 4 (else `timings` is `null`):
- `setupMs = spawnAt - launchStart` (wipes, setup, settings files), `startMs = steps[0].at - spawnAt` (`null` without
  steps), each step `ms = next.at - at` (the last: `ended - at`), `stepsMs` = their sum, `shutdownMs = exitAt -
  ended`, `totalMs = exitAt - launchStart`. Steps keep `text`, `idleMs`, `waitMs`, `gitMs`, `gitCount`.
- Line: `PASS <name> (35.4 s: setup 0.4, start 3.8, steps 30.6, shutdown 0.6)` (seconds, one decimal; a `null`
  part prints `-`). Without timings: `PASS <name> (35.4 s)`. `<total>` is now from the start of the launch
  (setup included), not from the spawn.
- At the end, in this order:
  - `Slowest steps:` then up to 5 lines over every launch, by `ms` descending:
    `  4.5 s  branches: <step text> (idle 3.3, wait 0.9, git 0.1)`.
  - `<passed>/<total> scenarios passed in <wall> s (<workers> worker(s))`.
- `out/summary.json`: `{ started: <ISO>, wallSeconds, workers, timeoutSec: opts.timeoutSec || null, results: [{
  index, name, launch, ok, failure, seconds, out, timings }] }` in requested order.
- `durations.json`: read (missing or invalid: `{}`), set `<name>` to `seconds` for every passing launch (a duplicate
  name: the later launch), write to a temp file in the same folder, `renameSync`.

### Workers (`--jobs`)

- `--jobs <n>`: integer >= 1; default `DEFAULT_JOBS = 2` (a constant at the top; the main agent sets its final value
  from the step 7 measurements: keep it as written).
- `workers = Math.min(jobs, launches.length)`; worker `M` (1-based) uses `<slot>/w<M>`. Workers take the next launch
  from one shared queue; each launch wipes and recreates `ud`, `ext`, `repos`, `ws` of its worker (`wipe` as today),
  then `ud/User`.
- Queue order: `jobs === 1` (or one worker): the requested order. Otherwise by expected seconds descending:
  `durations[name]`, else `scenario.timeoutSec || 90`; ties by requested position (stable sort).
- `runAll` returns `{ passed, total, results, order, wallSeconds, slot }`: `results` in requested order (one per
  launch), `order` the requested indexes (1-based) in the order launches started.

### Structure of `scripts/live-test.js`

- Keep `findCursor`, `wipe`, `killTree`, `newestSession`, `readJson`.
- New exports: `module.exports = { parseArgs, gitEnv, acquireSlot, graceMs, runAll, DEFAULT_JOBS }`; `main()` runs
  only when `require.main === module`.
- `parseArgs(argv)` -> `{ names, jobs, timeoutSec }` (`timeoutSec` 0 when absent); throws `UsageError` (a small
  `class UsageError extends Error`) on `--jobs` not an integer >= 1, `--timeout` not a number > 0, either option
  without a value.
- `runAll({ names = [], jobs = DEFAULT_JOBS, timeoutSec = 0, cursor, liveDir = LIVE_DIR, tmp = os.tmpdir(), log =
  console.log })`, `cursor = { command, args }` (the real run: `{ command: findCursor(), args: [] }`; Cursor's
  arguments are appended to `cursor.args`). Unknown names: `throw new UsageError('no scenario <n> (have: ...)')`.
  The check that `<tmp>/tp-live` is inside `<tmp>` stays.
- `runScenario` becomes `runLaunch(launch, { cursor, worker, gitconfig, timeoutSec, log })` (one launch); `ctx.root`
  is the worker folder.
- `main()`: `parseArgs` (on `UsageError`: print it and
  `usage: node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>]`, exit 2); `runAll`; exit 0
  when every launch passed, else 1; `UsageError` from `runAll`: `live-test: <message>`, exit 2; other errors as
  today (exit 2).
- Update the header comment (usage line, one launch per scenario, slots and workers).

## Impact

- `test/live/*.live.js`: no change. `ctx.root` now points at the worker folder (unused). Scenario `env` now wins
  over `GIT_CONFIG_GLOBAL` (none sets it).
- `test/live/runner.js`: `result` gains `launch` and `timings`; `steps` unchanged (the launcher still reads its
  last entry).
- `scripts/live_check.py`, CI workflows: don't call `live-test.js` (grep): no change.
- `extension.js`: no change.
- Docs that describe the old root (`%TEMP%\tp-live\{ud,ext,repos,ws,out}`) and the usage line: see Keep in step.

## Not handled

- Ctrl+C on the launcher leaves open Cursor windows and the slot lock (as today); the next run takes the lock over
  once the pid is dead. Say so in `docs/development.md`.
- No scenario changes (idle waits kept), no native `git.exe` (it would test another Git than users run): say both in
  `docs/development.md` with the profile numbers.
- Clearing `~/.cursor/projects/<slug>` folders: the fixed paths bound them to 8 slots x workers (in practice
  `s1`/`s2` x `w1`..`w3`).
- An older launcher running from another checkout at the same time may lose its old-layout folders.

## Tests

New `test/live-test.test.js` (`node:test`, `tmpDir`/`rmDir` from `./helpers`, each test its own `tmpDir()` passed
as `tmp`, `log` collecting lines into an array). The fake Cursor is `{ command: process.execPath, args:
[path.join(__dirname, 'fixtures', 'live-fake', 'cursor.js')] }` and `liveDir` is
`test/fixtures/live-fake/scenarios`.

`test/fixtures/live-fake/cursor.js` (plain Node, no `vscode`): reads `--user-data-dir=<ud>` from its argv,
`TEAM_PLUGINS_LIVE_DATA` (JSON) for `behaviour`, writes `<ud>/logs/session/marker.txt` containing
`TEAM_PLUGINS_LIVE_LAUNCH` first, then by `behaviour`:
- `pass`: result `{ ok: true, launch, error: null, steps: ['one', 'two'], timings: { started, activated, ended,
  steps: [{ text: 'one', at, idleMs: 5, waitMs: 0, gitMs: 0, gitCount: 0 }, { text: 'two', ... }] }, data, env: {
  GIT_CONFIG_COUNT, GIT_CONFIG_KEY_0, GIT_CONFIG_VALUE_0, GIT_CONFIG_GLOBAL, TP_FAKE_VAR, deadline:
  TEAM_PLUGINS_LIVE_DEADLINE } }` with about 30 ms between `started`, the two steps and `ended` (missing env values
  as `null`); exit 0.
- `fail`: `{ ok: false, launch, error: 'Error: boom\n    at here', steps: ['one'] }`, exit 0.
- `none`: no result, exit 0. `crash`: no result, exit 3.
- `stale`: `{ ok: true, launch: 'another-launch', steps: [] }`, exit 0.
- `hang`: no result, stays alive (`setInterval`). `hang-after-pass`: writes the `pass` result, then stays alive.

Scenario fixtures (`test/fixtures/live-fake/scenarios/<name>.live.js`, `setup` returns `{ data: { behaviour } }`,
`run` unused): `pass`, `fail`, `none`, `crash`, `stale`, `hang` (`timeoutSec: 1`), `hang-after-pass`
(`timeoutSec: 1`), `slow-hang` (behaviour `hang`, `timeoutSec: 60`), `flaky` (a module-level counter: the first
setup returns `pass`, later ones `none`), `env` (behaviour `pass`; setup records `setupGitConfigCount:
process.env.GIT_CONFIG_COUNT ?? null` and `setupGitConfigGlobal: process.env.GIT_CONFIG_GLOBAL` in `data`, returns
`env: { TP_FAKE_VAR: 'kept' }`).

Cases (input -> expected):
1. `parseArgs(['a', '--jobs', '3', '--timeout', '30', 'b'])` -> `{ names: ['a', 'b'], jobs: 3, timeoutSec: 30 }`;
   `parseArgs([])` -> `{ names: [], jobs: DEFAULT_JOBS, timeoutSec: 0 }`; `--jobs 0`, `--jobs x`, `--jobs 1.5`,
   `--timeout 0`, a trailing `--timeout`, a trailing `--jobs` -> throws (the message names the option).
2. `gitEnv({ PATH: 'p', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '', git_config_parameters:
   "'x.y'", GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: 's' }, 'g')` -> `{ PATH: 'p', GIT_CONFIG_NOSYSTEM: '1',
   GIT_SSH_COMMAND: 's', GIT_CONFIG_GLOBAL: 'g' }`; the input object is unchanged.
3. `graceMs(90000)` -> 10000, `graceMs(1000)` -> 250.
4. Duplicate names, failed second launch: `names: ['flaky', 'flaky'], jobs: 1` -> `passed` 1, `total` 2,
   `results[0].ok` true, `results[1].ok` false with `failure` starting `no result (Cursor exited with code 0`;
   `results[0].out` and `results[1].out` end with `01-flaky` and `02-flaky`; the two `launch` ids differ.
5. `stale` -> `failure === 'invalid result (written by another launch)'`.
6. `crash` -> `failure` starts `no result (Cursor exited with code 3`.
7. `hang` -> `failure === 'timed out after 1 s'`; `hang-after-pass` -> `failure` ends with `timed out after 1 s`
   and `ok` false.
8. `--timeout` wins: `slow-hang` with `timeoutSec: 1` -> `failure === 'timed out after 1 s'` (the test finishes in
   a few seconds, not 60).
9. `fail` -> `failure === 'Error: boom; last step: one'`; `<out>/logs/marker.txt` equals that result's `launch`;
   the log has `FAIL fail (` and `  details: <out>`.
10. Timings: `pass` -> `results[0].timings` has `setupMs >= 0`, `startMs >= 0`, `shutdownMs >= 0`, two steps
    `one`/`two` with `ms >= 0` and `idleMs` 5; the log has a line matching `/^PASS pass \(\d+\.\d s: setup /`,
    `Slowest steps:` and `1/1 scenarios passed in `; `<slot>/out/summary.json` lists one result named `pass`;
    `<tmp>/tp-live/durations.json` has a number for `pass`.
11. Git environment: with `process.env.GIT_CONFIG_COUNT = '1'`, `GIT_CONFIG_KEY_0 = 'core.x'`,
    `GIT_CONFIG_VALUE_0 = ''` set before `runAll({ names: ['env'] })` (restore them after, in `t.after`): the
    result's `data.setupGitConfigCount` is `null`, `data.setupGitConfigGlobal` and `env.GIT_CONFIG_GLOBAL` equal
    `<tmp>/tp-live/gitconfig`, `env.GIT_CONFIG_COUNT`/`KEY_0`/`VALUE_0` are `null`, `env.TP_FAKE_VAR === 'kept'`,
    `Number(env.deadline)` is greater than the time before `runAll` and at most `Date.now()` after it +
    `90000`. Restore `process.env.GIT_CONFIG_GLOBAL` too (runAll sets it).
12. Simultaneous invocations: `Promise.all([runAll({ names: ['pass', 'fail'], jobs: 1, ... }), runAll({ names:
    ['pass', 'pass'], jobs: 1, ... })])` with the same `tmp` -> slots `s1` and `s2` (one each), passed 1/2 and 2/2,
    every result's `launch` starts with its own run's slot name; afterwards no `lock` file in `s1` or `s2`.
13. Two workers: `names: ['pass', 'fail', 'pass', 'none'], jobs: 2` -> `results` names in requested order
    (`pass`, `fail`, `pass`, `none`) with `ok` true, false, true, false, `w1` and `w2` exist under the slot, `order`
    is a permutation of `[1, 2, 3, 4]`. (Only case 4 uses `flaky`: its counter is per process.)
14. Queue order by durations: write `<tmp>/tp-live/durations.json` `{ "pass": 1, "fail": 50, "none": 40 }`, run
    `names: ['pass', 'fail', 'none'], jobs: 2` -> `order` starts `[2, 3]`; with `jobs: 1` -> `order` `[1, 2, 3]`.
15. Stale lock: `<tmp>/tp-live/s1/lock` holding the pid of a finished child (`spawnSync(process.execPath, ['-e',
    ''])` -> `.pid`) -> the run takes `s1`. Live lock: `s1/lock` holding `process.pid` -> the run takes `s2`, and
    `s1/lock` still holds `process.pid` afterwards.
16. Spawn failure: `cursor: { command: path.join(tmp, 'no-such-cursor.exe'), args: [] }`, `names: ['pass']` ->
    `failure` starts `cannot start Cursor: `.
17. Unknown name: `runAll({ names: ['nope'], ... })` rejects with a `UsageError`-named error whose message starts
    `no scenario nope (have: `.

Existing tests affected: none (`make-test-repo.test.js` uses `makeTestRepo` directly).

## Keep in step

- `docs/development.md`, the `scripts/live-test.js` bullet (l. 72-86):
  - Root bullet: the layout above (`%TEMP%\tp-live\s<N>` slot with a pid `lock`, workers `w<M>` with `ud`, `ext`,
    `repos`, `ws` wiped before each launch, `out/<NN>-<name>/` per launch with `result.json`, `cursor.log`,
    `data.json` and `logs/` on failure, `out/summary.json`; `gitconfig` and `durations.json` in `tp-live`); fixed
    paths because of the next bullet; a dead run's lock is taken over.
  - Outside bullet: `~/.cursor/projects/<slug>` of each worker's `ws` (fixed paths, so at most one folder per slot
    and worker).
  - Usage bullet: `scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>]`; `--jobs` (default
    `DEFAULT_JOBS`) runs launches in parallel, longest first by `durations.json`; `--jobs 1` keeps the requested
    order for diagnosis; `--timeout` overrides every scenario's `timeoutSec`; the runner stops `min(10 s, 25%)`
    before the deadline so the host saves its result.
  - New bullet "Results and timings": the launch id check (a result from another launch, a missing or invalid
    result, a failed spawn each fail that launch), the timing line, `Slowest steps:`, `summary.json`, and the Git
    environment (test-owned `gitconfig` for setup and Cursor, inherited `GIT_CONFIG_COUNT/KEY_*/VALUE_*/PARAMETERS`
    removed, system config kept, scenario `env` wins).
  - New bullet "Profile" (the measured fact above: idle 1.4-1.8 s per call and why; git polling negligible; no idle
    trimming and no native `git.exe`, and why), plus the serial and parallel timings the main agent measures in
    step 7 (leave a line `Timings: see Changes after review` if they are not in the plan yet: the main agent fills it).
  - Ctrl+C note (Not handled).
- `AGENTS.md`: l. 67 `live-test.js` (isolated-Cursor scenario runner, one launch per scenario, parallel workers
  with `--jobs`, root `%TEMP%\tp-live`); the command line l. 114 becomes
  `node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>]`; in the `test/` paragraph add
  `live-test.test.js` runs the launcher against a fake Cursor (`fixtures/live-fake/`). Keep `AGENTS.md` under
  24,000 bytes.
- README: nothing (developer tooling). `package.json`: nothing.

## Commands

```
node --check scripts/live-test.js
node --check test/live/runner.js
node --test test/live-test.test.js
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js startup startup --jobs 1
```

The last one (an isolated Cursor, allowed without asking) must print two `PASS startup (` lines with timings and
`2/2 scenarios passed`. Don't run the full live suite: the main agent measures it.

## Hand checks

None: the launcher is developer tooling and the fake-Cursor tests plus the main agent's full live runs (serial and
parallel) show everything. No live scenario is added: the runner itself is what changes.

## Don't

- No commit. No change outside the files listed (report it instead); the request and plan files are not yours.
- Don't change any `test/live/*.live.js` scenario, `extension.js` or `lib/`.
- Don't run `cursor --install-extension` or the user's own Cursor; only `scripts/live-test.js` as listed above.
- No dependency, no TypeScript. Edit files with the Edit/Write tools, not `sed -i` (CRLF working copy).
- Fix every Biome warning (an unused parameter is removed or prefixed with `_`).
- Keep the fake Cursor and fixtures free of `vscode` and of any network access; they must pass on Ubuntu and Windows.

## Changes after review

- `DEFAULT_JOBS = 3`, from the step 7 measurements (16 logical cores, Windows, Cursor 3.33.23, 2026-12-07; every run
  19/19): `--jobs 1` 264.9 s; `--jobs 2` 137.8, 136.9, 138.6 s; `--jobs 3` 101.8, 102.0 s. Written in
  `docs/development.md` (Profile bullet) and beside the constant.
- `docs/development.md` names a known limit of `acquireSlot`: two runs taking over the same dead lock at the same
  instant can share a slot (one unlinks the other's fresh lock).
- Choices the plan left open, kept: the summary prints `1 worker`/`N workers`; `Slowest steps:` is omitted without
  timed steps; an unexpected error in a launch ends the run after the launches in progress.
- Hidden windows (asked by the user after review): `windowsHide: true` hid the window but its hidden window still
  became the foreground window; a SW_SHOWMINNOACTIVE start through a Python shim was ignored (visible, foreground).
  Kept `windowsHide: false`, with the reason beside it; the probe is a fact in `.claude/implement.md`.
