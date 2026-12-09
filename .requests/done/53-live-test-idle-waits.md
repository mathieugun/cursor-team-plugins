# 53. Shorten the live tests' idle waits

## Problem

`t.idle()` is half the step time of the live suite. Full run on 2026-12-08 at 4b42365 (Cursor 3.33.34, Windows 11,
3 workers, 21/21): the steps took 187.1 s summed, of which 94.2 s in `t.idle()` (70 calls in the scenarios, about
1.35 s each), 51.4 s in `t.waitFor` (162 calls) and 4.5 s in `t.git`.

| Scenario | Steps | `t.idle()` | Calls in the source |
| --- | ---: | ---: | ---: |
| branches | 30.3 s | 17.9 s | 11 |
| updates | 27.9 s | 15.9 s | 8 |
| remote-errors | 11.1 s | 8.7 s | 5 |
| invite-link | 11.1 s | 8.0 s | 5 |
| merge-default | 9.6 s | 5.8 s | 4 |
| conflicts | 6.4 s | 5.0 s | 3 |

An idle call that follows a file event waits for the watcher's debounce (`debouncedApply` in `extension.js`, 1 s,
fed by the state, seen and repository watchers), then the apply, then 300 ms with nothing in flight (`testIdle`). One
that follows nothing costs about 0.35 s. The partial-copy watcher has its own 500 ms debounce (`copyDebounce`).
docs/code-shape.md gives no reason for 1 s. In `remote-errors`, 4 s of an idle step are Windows itself: a connection
to a closed port on localhost takes about 2 s (SYN retries), paid by the check after the settings change and again
by Sync now. That cost stays.

48-live-test-isolation-and-performance.md left the scenarios unchanged (the user's choice then; no longer a hard rule)
and recorded that removing an idle risks racing a pending apply (`.claude/implement.md`).

## 1. A shorter debounce in Test mode

The runner sets shorter intervals through the test hook before the scenario runs (for example 200 ms for the apply,
100 ms for the copies); production keeps 1 s and 500 ms. Nothing outside Test mode changes.

- A shorter debounce applies more often during a burst of file events (a checkout writes many files), but `t.idle()`
  still waits until nothing is in flight, so the scenarios check the same end states. They exercise more applies, not
  fewer.
- Keep the 300 ms quiet window of `testIdle`: it covers watcher events that arrive after the action. Measure first how
  long Cursor's file watcher takes from a write in the clone to the event in the extension (a probe scenario, several
  writes), and keep the quiet window above it.
- Estimate (not measured): about 0.8 s less per idle that follows a file event, so 40-55 s less of the summed step
  time and 13-18 s of wall time with 3 workers.

## 2. Targeted waits instead of generic idle

After 1, find the idle calls that still cost the most and replace those that only wait for a state the scenario can
name.

- The runner counts idle calls per step (`idleCount`, like `gitCount`) and records each call's duration, so the
  `Slowest steps:` report shows where the time goes call by call.
- Candidates: `branches` (11 calls) and `updates` (8). Typical shape: `waitFor(the clone on the branch)`, `idle()`,
  `waitFor(the row shows it)`. An idle stays where the next action needs the extension settled (a command run right
  after, a `hook.clearCalls()` before reading new messages); it goes where a `waitFor` of the asserted state follows
  and nothing else depends on the extension being quiet.
- Each change keeps the assertion and says, in a comment where it isn't obvious, which state it waits for.

## Relation to the other requests

52-shared-live-launches.md calls `hook.idle()` before each in-place restart: a shorter debounce makes that cheaper
too. The two requests touch different code (the runner and the hook here, the launcher and the reset there) and can
be done in either order. 54-live-test-small-gains.md holds the smaller items (the `t.waitFor` polling interval among
them).

## Decisions (2026-12-09)

- 1: the hook's `debounce({ applyMs, copyMs })`, called by `test/live/runner.js` after every start (200 ms and 100 ms).
  The 300 ms quiet window stays: Cursor's watcher took 77-160 ms from a write to the event (probe scenario, idle and
  beside the full suite with 5 workers). With 100 ms for the copies `updates` failed 5 times in 18 runs: a write made
  during a `watchTree` restart is lost, and the 500 ms debounce had hidden it. `testIdle` therefore also waits for the
  pending restarts, after which `updates` passed 12 in 12.
- The gap itself, a production bug too (approved by the user after the review): a restarted `watchTree` keeps the
  replaced watcher for 1 s (`RESTART_OVERLAP_MS`) instead of disposing it at once. `updates` passed 18 in 18 with
  `testIdle` not waiting for the restarts (13 in 18 before the overlap). The wait stays: a pending restart is
  something in flight, and on a Linux remote the restart is what makes a new folder's subfolders watched.
- 2: the runner records each idle call (`idleCalls`, `idleCount` in `summary.json`, listed in `Slowest steps:`). After
  1 an idle call costs 0.3-1.1 s, and no idle meets the rule (a `waitFor` of the asserted state follows and nothing
  needs the extension settled). Each one left guards a command or an assertion that nothing else happened. `branches`
  line 80's `waitFor` of the row checks a tooltip the settings already give before the sync ends. So no idle is removed.
- Review (agy): `branches` appends to a skill in the clone, then commits and pushes. Those write only below `.git`, which
  the watcher ignores, and with 200 ms the apply started by the append can read the clone between them, which would
  leave the Local changes node behind. The scenario now writes the same content again after the push, so an apply
  runs after both.
- Timings, `--jobs 3`, 21/21 in every run: before 84.4, 83.3, 83.9 s wall (idle 88.5, 88.3, 87.8 s of 177.1, 172.8,
  176.8 s summed step time); after 70.1, 70.0, 69.8 s wall (idle 51.1, 50.0, 50.6 s of 136.6, 135.6, 135.2 s). With
  the default `--jobs 5`: 55.8 s (62.7 s before, docs/development.md).

## Acceptance

- The full suite passes three times with the shorter debounce, timings in the same form as above (per scenario:
  steps, idle, calls), before and after each of 1 and 2.
- The chosen intervals and the watcher-latency measurement are in docs/code-shape.md (why Test mode differs) and
  docs/development.md (the Profile bullet of the live tests); the `t.idle()` fact of `.claude/implement.md` is
  updated.
- No assertion is dropped: a scenario that loses an idle keeps every check it had.
