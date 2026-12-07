# 48. Isolate live test launches and reduce suite wall time

## What grew

On 2026-12-07, all 19 scenarios at 9a52266 passed on Windows with Cursor 3.33.23 in 245.9 s. The wall time
includes fixture setup and cleanup between scenarios. The printed scenario times sum to 240.3 s and start just
before Cursor is launched.

| Checkout | Scenarios | Scenarios added since the previous row |
| --- | ---: | --- |
| v1.0.4, December 1 | 16 | |
| v1.0.6, December 2 | 17 | project-overrides |
| 9a52266, December 7 | 19 | branches, merge-default |

Those three additions took 8.9 s, 35.1 s and 12.2 s in the December 7 run, a combined 56.2 s. The other 16
scenarios accounted for 184.1 s of the printed timings. That is a subtotal from the current run. Older release
wall times were not measured under the same conditions. The launcher has kept the same sequential one-Cursor-launch
per scenario model since its introduction. Several existing scenarios have also gained steps since v1.0.4.

## Timed pilot

On the same Windows checkout, the same four scenarios passed in each configuration. The two-run trial used two
instances of the current launcher with separate short temp directories and test homes. One ran `startup` and
`branches`. The other ran `updates` and `merge-default`.

| Launcher configuration | Wall time | Scenarios passed |
| --- | ---: | ---: |
| Serial, default Git launcher | 77.0 s | 4/4 |
| Serial, native Git executable | 72.9 s | 4/4 |
| Two simultaneous runs, native Git executable | 41.8 s | 4/4 |

Using native Git saved about 5% in this pilot. Running two isolated groups saved 43% against the serial run
with the same Git executable.

With the default Git launcher, outer fixture setup took about 0.3–0.4 s per scenario. The first step began about
3.8 s after each Cursor launch. The `branches` and `updates` scenario bodies took 30.7 s and 18.7 s. The slowest
steps were switching a project to a separate clone (4.8 s), switching after a server branch was deleted (4.5 s),
and pushing and syncing a renamed rule's removal (5.1 s). Those timings include the Git and watcher waits within
each step. They do not isolate either cost. Two simultaneous runs increased time to the first step to about
4.4–4.6 s per launch and still shortened the total wall time.

## Full-suite two-group check

On the same Windows checkout, the same Cursor version and default Git launcher passed all 19 scenarios
in 129.9 s across two simultaneous runs, compared with 245.9 s in the earlier serial run. This was about 47%
less wall time. The groups used separate temporary directories and test homes. The groups were balanced by
the preceding serial scenario times.

| Group | Scenarios, in launch order | Result |
| --- | --- | --- |
| 1 | branches, checks, remote-errors, contribute, selection, rename, outside, nested-actions, walkthrough | 9/9 in 129.8 s |
| 2 | updates, pull-request, invite-link, merge-default, hooks-and-scripts, context, create-repo, project-overrides, declared-paths, startup | 10/10 in 126.6 s |

This was one full-suite parallel run using two invocations of the existing launcher. Repeat the check with the
implemented worker runner before choosing its default concurrency.

## Correctness before parallel execution

- The launcher uses one temp root named tp-live and clears its shared profile and output. Concurrent invocations
  using the same temp directory can overwrite each other's data. Each run gets a short unique root and each
  launch its own workspace, profile, extensions directory and report files. Keep paths short on Windows.
- Requesting `startup startup` reproduced a false pass with a fake Cursor. The first launch wrote a pass and the
  second failed before writing a result. The launcher reported two passes using the first result twice. A failed
  spawn, missing result or invalid result belongs to that launch and fails that launch. Test duplicate names and
  simultaneous invocations with a fake launcher.
- Resolve `--timeout` once and use that deadline for both processes, leaving time for the host to save diagnostics.
  Keep the Cursor process tree and logs attributable to that launch.
- Use a test-owned Git configuration for fixture creation and the extension host, and remove inherited
  `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_*` and `GIT_CONFIG_VALUE_*` overrides. During the audit, Cursor dropped
  inherited empty values and Git failed with `missing config value GIT_CONFIG_VALUE_0`. Preserve scenario-specific
  configuration and checks that deliberately change Git settings. Coordinate with 47-test-assertions-and-repetition.md.

## Performance changes to measure

1. Report fixture setup, time to first scenario step, step intervals and shutdown separately. Keep the timings in
   each scenario's result and report the slowest steps at the end of the run. Compare on the same Cursor, Git and
   machine. Avoid replacing condition-based waits with shorter deadlines.
2. Compare one and two concurrent launches, then try three only if two is stable and reduces wall time. Keep a
   serial mode for diagnosis. Run the full suite several times and retain the same scenarios and assertions.
   Check for interference through Cursor's home, focus, Git config and temp paths. Keep one Cursor launch per
   scenario so activation, registration and settings start from the intended state.
3. Profile long paths in `branches` and `updates`. Where the expected ref is fixed, compute it once before
   polling the clone. Replace repeated generic idle waits only when the scenario can wait for the exact state it
   asserts. Scope commits and pushes to the behavior each scenario covers. Keep the trim in
   47-test-assertions-and-repetition.md in step.
4. Compare the native Git executable on Windows and reuse fixture setup only if profiling shows a meaningful
   gain. Keep the Git work that the scenarios exercise. Request 45-windows-ci-time.md measures the separate
   unit-test CI step.

## Acceptance

- Two simultaneous runs and two launches of one scenario each report the outcome of their own launch.
  Probes cover a failed second launch, timeout and missing result. Failure reports retain the correct logs.
- Publish same-machine serial and bounded-concurrency timings with the same scenario count and pass and skip
  results. Keep any faster default only after repeated runs pass. Use the runner for the smaller CI suite in
  49-cursor-smoke-and-integration-coverage.md.
