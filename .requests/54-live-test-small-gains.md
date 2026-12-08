# 54. Small speed-ups and a timing fix for the live tests

## Problem

The large costs of the live suite are covered elsewhere: Cursor's boot and the number of workers in
52-shared-live-launches.md, the idle waits in 53-live-test-idle-waits.md. Three smaller items came out of the same
measurements (2026-12-08 at 4b42365, Cursor 3.33.34, Windows 11, 16 logical cores, 3 workers, 21/21 in 120.7 s). None
of them is worth more than a few seconds of wall time on its own, and one of them is unmeasured.

## 1. Poll `t.waitFor` faster

`t.waitFor` in test/live/runner.js polls every 200 ms. The scenarios call it 162 times (in the source) and spent
51.4 s summed in it. A condition that becomes true just after a check waits up to 200 ms more, about 100 ms on
average.

- Poll every 50 ms. Most predicates read the hook (`hook.tree()`, `hook.registrations()`, `hook.calls()`), which is
  cheap.
- 6 predicates in `branches` are async and run `t.git` (`branchOf`): they spawn git on every poll. They keep 200 ms
  (a `waitFor` option, or an interval the predicate's kind decides); the plan picks how.
- Estimate (not measured): at most about 15 s less of the summed wait time, a few seconds of wall time.

## 2. Turn off Cursor's built-in extensions the scenarios don't use (probe first)

The extension host activates about 30 extensions at every launch (`exthost.log` of a launch: `cursor-retrieval`,
`cursor-always-local` (Tab), `cursor-computer-use`, `cursor-browser-automation`, `cursor-shadow-workspace`,
`vscode.typescript-language-features`, `vscode.emmet` among them), and 2.6 s pass between `Loading development
extension` and the extension host being ready. `--disable-extension <id>` (repeatable) could shorten the boot, and
fewer background extensions compete less with the other workers.

- Probe: `startup` three times with `--jobs 1`, and the full suite with 3 workers, with and without a list of
  disabled extensions; compare the boot (spawn to `run()`) and the step times.
- Must keep working: plugin registration and `Cursor Plugins.log` (`anysphere.cursor-agent-exec`), the MCP servers of
  registered plugins (`anysphere.cursor-mcp`, `t.mcpLogs()`), the Markdown preview (`create-repo`), the walkthrough
  (`walkthrough`). Any extension whose role is unclear stays enabled.
- Drop the idea if the boot doesn't get shorter by at least half a second per launch, or if a scenario changes
  behaviour.
- The list lives in `scripts/live-test.js` beside the other Cursor arguments, with the measurement in a comment, and
  `--visible` keeps it (or an option turns it off for diagnosis).

## 3. Count the work before the first step as a step

The launcher's `start` phase runs from the spawn to the scenario's first `t.step`. A scenario that waits before its
first step puts that wait into `start`: `hooks-and-scripts` waits 2.2 s for its plugin to register before
`t.step(...)`, and `create-repo` does 0.5 s of work. That inflates the reported boot and hides the time from
`Slowest steps:`.

- Either the runner opens an implicit first step (`(before the first step)`) when `run()` starts, or the two
  scenarios start with a `t.step`. The runner change covers future scenarios too.
- `start` then measures Cursor and the activation only, which is what 52-shared-live-launches.md compares with the
  restart time.

## Acceptance

- The full suite passes three times after 1 and 3, timings in the same form as request 48's runs (per scenario and
  `Slowest steps:`), compared with the 2026-12-08 run above.
- 2 is either kept, with the probe's numbers in docs/development.md and the list of disabled extensions with its
  reasons, or dropped with the numbers recorded in `.claude/implement.md` (facts) so that it isn't probed again.
- docs/development.md (live tests: `t.waitFor`, the start phase) is updated.
