# 52. Run several live scenarios in one Cursor launch

## Problem

`scripts/live-test.js` starts one isolated Cursor per scenario (48-live-test-isolation-and-performance.md kept that
model on purpose; it is no longer a hard rule). Cursor's own startup is now the largest single cost of the suite.

Measured on 2026-12-08 at 4b42365 (Cursor 3.33.34, Windows 11, 16 logical cores, 21 scenarios, every run 21/21):

| Workers | Wall time | Cursor boot, summed | Steps, summed | All phases, summed |
| ---: | ---: | ---: | ---: | ---: |
| 3 (default) | 120.7 s | 135.4 s | 187.1 s | 353.7 s |
| 4 | 99.3 s | 158.5 s | 192.9 s | 385.3 s |
| 5 | 89.4 s | 185.9 s | 197.8 s | 424.8 s |
| 6 | 84.7 s | 234.1 s | 202.2 s | 483.8 s |

- One run per row. "Cursor boot" is spawn to the runner's `run()` (from `result.json`'s `timings.started` and the
  launcher's `startMs`); the other phases are setup (9-17 s summed), activation and scenario load (16-21 s) and
  shutdown (6-9 s).
- Uncontended, a boot takes 4.8 s (`startup` three times with `--jobs 1`); it averages 6.4 s with 3 workers and
  11.1 s with 6, while the steps barely change: the Cursor instances compete for the CPU while they start.
- The longest-first order already packs well: 120.7 s against 353.7 / 3 = 117.9 s.
- Timeline of one boot (`create-repo`, two other instances starting at the same time): spawn to Cursor's main log
  0.45 s, main to renderer 1.9 s, renderer to extension host process 0.3 s, `Loading development extension` to
  extension host ready 2.6 s, then 1.0 s to the runner; the extension activates in 20 ms.
- docs/development.md records 94.0 s with 3 workers (2026-12-07, Cursor 3.33.23, 19 scenarios). Since then
  `conflicts` and `project-overrides-multiroot` were added and `updates` gained steps (request 51); the 3-worker
  run was done once, so the rest of the gap (machine load or the newer Cursor) is not settled.

Running a batch of scenarios in one Cursor would pay the boot once per batch instead of once per scenario.

## What was tested (probes, 2026-12-08, Cursor 3.33.34)

Probe scenarios under `test/live/` (removed after the probes; the extension's test hook exposed `context` for the
last probe, reverted), run with `scripts/live-test.js` on the hidden desktop.

**Restarting the window or the extension host ends the run.** Phase 1 of the probe registered a plugin, changed
`teamPlugins.enabled`, wrote a marker and ran the restart without awaiting it (awaited, its promise is cancelled and
the runner records the failure); phase 2 would have checked the new settings.

| Restart | Result |
| --- | --- |
| `workbench.action.restartExtensionHost` | Cursor quits 0.1 s after the extension host exits (code 0) |
| `workbench.action.reloadWindow` | same |
| `vscode.openFolder` (`forceReuseWindow`) | same |

With `--extensionTestsPath` Cursor quits when the extension host exits, so none of these can chain scenarios, and a
scenario can't switch workspace inside a shared launch.

**Restarting the extension in place works.** In one extension host the probe ran three "scenarios": the fixture's
`review`, then `docs` of the same repository, then `review` of a second repository (`makeTestRepo` with `--name
other-team`). Between them:

1. `hook.idle()`, the old module's `deactivate()`, then every subscription of the old context disposed, in reverse
   order;
2. the user settings of the next scenario through `getConfiguration('teamPlugins').update(key, value | undefined,
   Global)` for every key of either scenario;
3. every `require.cache` entry under the repository root deleted except `test/live/` (26 modules), then
   `require(extension.js).activate(context)` with a substitute context: `{ extension, extensionMode,
   globalStorageUri, logUri, subscriptions: [] }` (the only fields `extension.js` reads).

| | Restart 1 (same repository, other plugin) | Restart 2 (other repository) |
| --- | --- | --- |
| Teardown and `activate()` | 12 ms | 23 ms |
| Whole switch, including the idle wait and the settings | 0.4-0.6 s | 0.4-0.6 s |
| `activate()` to the plugin registered | 0.7 s (storage wiped and reused), 2.2 s (fresh folder) | 0.7 s, 2.4 s |
| Left over | nothing | nothing |

- Cursor's `Cursor Plugins.log` shows the old plugin unregistered and the new one registered; the tree, the
  repository states (only the new repository's key), `teamPlugins.syncNow` and the URI handler all belonged to the new
  instance, with no "command already exists" error.
- A fresh launch's first registration takes 2.1 s (activation to `review` registered), the same as the restart
  with a fresh storage folder. Why the reused folder registered in 0.7 s is unexplained.
- **A registered plugin folder can't be deleted until Cursor exits.** Emptying the storage in place: the `review`
  folder (the plugin with the MCP servers `lint` and `tickets`) stayed locked for 3.8 s in one run; `docs` (no MCP
  server) was removed at once. With a fresh storage folder per scenario, the old `review` folder was still locked
  (`EPERM` on `scandir`) after 30 s of retries: the "delete pending until that window reloads" behaviour in
  docs/code-shape.md. So a shared launch gives each scenario its own storage folder, and the launcher removes them
  after Cursor exits (it already wipes `ud` before each launch).
- `fs.rmSync` failed with `EPERM` on the clone's read-only git files (docs/code-shape.md: use `sync.removeTree`).

## To plan

- **Batches.** A worker keeps its Cursor and runs scenarios one after another: either a batch assigned up front
  (longest-first over `durations.json`, as today) or the worker's queue served to the runner through files in the
  slot folder (the runner asks for the next scenario, the launcher answers with its folders and data, or "done").
  The plan picks one; the second balances better and keeps the current queue.
- **Setup** stays in the launcher's process (it builds the fixtures with the launcher's git environment); each
  scenario gets its own `repos/<NN>-<name>` and output folder, so their paths never collide.
- **Reset between scenarios**, all in the runner: idle, deactivate, dispose, reload the modules, activate with a
  fresh storage folder (for example a sibling of `globalStorage/mathieugun.cursor-team-plugins` named after the
  launch); user settings replaced key by key (or the file rewritten, then waiting until `getConfiguration` reflects
  it); the workspace folder's contents wiped and `workspaceSettings` written again; `workbench.action.closeAllEditors`
  (`walkthrough` and `create-repo` open tabs).
- **Test hook.** The runner needs the activation context, or a Test-mode-only `restart`/`dispose` in the hook that
  disposes the context's subscriptions and calls `deactivate()`. Nothing changes outside Test mode.
- **Environment.** A scenario's `env` is set in the extension host's `process.env` for that scenario and restored
  after: git is spawned with `process.env` at each call (lib/git.js) and `TEAM_PLUGINS_OUTSIDE_FIXTURE_HOME` is read at
  each scan (`extension.js`, Test mode). Check that no other variable is read once at startup.
- **Cursor's logs** are shared by the batch: `t.pluginsLog()` and `t.mcpLogs()` return only what came after the
  scenario started.
- **At the end** the runner deactivates the last instance (Cursor deactivates only the original copy at exit).
- **Own launch.** A scenario that returns `folders` (`project-overrides-multiroot`) needs its own workspace file, so
  its own launch. The first scenario of every launch is a real start; `startup` goes first in a batch, or declares that
  it needs a fresh launch.
- **Failures.** A failed or timed-out scenario ends its launch: its logs are copied as today, and the scenarios left
  in the batch continue in a new launch, so a broken state can't spread. The deadline becomes per scenario, and the
  launcher's kill timer covers the scenario running now.
- **Diagnosis.** An option keeps one launch per scenario (today's behaviour), beside `--jobs 1` and `--visible`.
- **Report.** The `PASS` line of a scenario that didn't start Cursor shows its restart time instead of `start`;
  `summary.json` records which launch ran each scenario.

## Default number of workers

`DEFAULT_JOBS` in `scripts/live-test.js` is 3, measured with one launch per scenario on Cursor 3.33.23. On 3.33.34
the single runs above gave 99.3 s with 4 workers, 89.4 s with 5 and 84.7 s with 6. Beyond 5 each boot slows to about
11 s for 5 s gained. Shared launches change that balance (fewer boots compete for the CPU), so the default is chosen
again once they work, from three full runs per `--jobs` value (3 to 6), in both modes. The comment beside
`DEFAULT_JOBS` and docs/development.md give the new measurement. If this request is set aside, raising the default to
5 alone is worth doing, after the same three runs per value with one launch per scenario.

## Expected gain (estimate, not measured)

3 batches plus `project-overrides-multiroot` make 4 boots instead of 21, and 17 restarts of about 0.6 s: about
110 s less of the 354 s summed, so about 80 s with 3 workers instead of 121 s. With 4 boots instead of 21, more
workers no longer slow every start: about 50 s with 5 workers. The batch holding `branches` (about 33 s of steps
plus one boot) sets a floor of about 40 s.

## Acceptance

- The full suite passes three times in shared mode and three times in the one-launch-per-scenario mode, with the
  same scenarios and assertions; timings in the same form as above for `--jobs` 3 to 6, and `DEFAULT_JOBS` chosen
  again from them.
- A scenario that fails or times out in the middle of a batch is reported with its own logs, and the next scenario
  passes in a new launch (a fake Cursor in test/live-test.test.js, and one live check with a deliberately failing
  probe scenario, not kept).
- Two simultaneous runs still use separate slots and report their own launches.
- docs/development.md (live tests section, timings), docs/code-shape.md (the restart facts: restarts end a
  `--extensionTestsPath` run; a registered plugin folder stays locked until Cursor exits) and the facts of
  `.claude/implement.md` are updated.

## Decisions (2026-12-09)

- **Shared queue**, not fixed batches: after each passing scenario the runner asks the launcher for the next scenario
  that can join (ask/answer files in the worker folder). The handshake is needed either way (each setup writes into the
  launch's one workspace folder, so it runs after the previous scenario ended); the queue keeps today's packing.
- **No option for one launch per scenario.** Running a scenario by name already gives it a fresh Cursor. The
  one-launch-per-scenario timings for the default-jobs choice are measured on `main` before the change.
- **Scenarios must not leave state that influences the next ones.** A scenario that fails only after another one in
  the same launch is fixed (the scenario or the reset), never isolated with `launch: 'first'` or `'own'` to hide it.
- Scenario declarations: `launch: 'own'` (alone in its launch: a scenario whose setup returns `folders`) and
  `launch: 'first'` (only as the first scenario of a launch: `startup`, which checks a real start).
- A failed shutdown of the extension instance after a passing scenario fails that scenario and ends the launch.
