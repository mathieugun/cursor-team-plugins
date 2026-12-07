# 45. Windows CI test step under 60 s

Drafted on 2026-12-07, after request 44.

## Problem

Request 44 (44-faster-windows-tests.md) copied the git fixtures from per-file templates and split
`test/contribute.test.js` and `test/sync.test.js` in three files each. Locally the suite fell from 80.9 s to 25.4 s
on Windows (16 cores) and from 36.4 s to 31.5 s on Linux. In CI the Windows Test step fell less and is still above
the 60 s target:

| `node scripts/test.js` step | v1.0.10 (run 47714921515) | after request 44 (run 47770111589) |
| --- | ---: | ---: |
| `windows-latest` | 134 s | 86 s |
| `ubuntu-latest` | 16 s | 12 s |

Request 44 estimated 60-65 s for Windows: about 185 s of summed test time over the 3 files `node --test` runs at
once on a 4-vCPU runner (`os.availableParallelism() - 1`). The real figure is higher, so either the summed time on
the runner is larger than estimated or the files run less in parallel than assumed.

## Leads to measure

1. **Which git the runner starts.** If `git` resolves to `C:\Program Files\Git\cmd\git.exe` (a shim that starts
   `mingw64\bin\git.exe`), every git call costs two process starts. An earlier draft (request 37, never committed,
   an untracked file in the Codex worktree) measured locally, on 2026-12-01: suite 47.4 s with the shim first on
   `PATH`, 40.6 s with `mingw64\bin\git.exe` first; median `git --version` 16 ms -> 7.5 ms, `git status --porcelain`
   31 ms -> 16 ms. Check `where git` on the runner, then try `mingw64\bin` first on `PATH` in `checks.yml` (a
   runner setting, not code: the extension still finds git the way users have it).
2. **More files at once.** `--test-concurrency` above the default 3 in `scripts/test.js` (or only in CI), in case
   process starts on the runner wait more than they compute. Measure 3, 4 and 6.
3. **Where the time goes on the runner.** The per-file summed durations of the Windows run (from the job log's test
   durations) against the local ones: which files now set the wall time, and whether one file is still far above the
   rest.

Windows Defender or other runner settings stay out unless the measurements point there.

## Local measurements after request 44

The 2026-12-07 test audit repeated the launcher comparison at 9a52266 on Windows with Node 24.22.1 and Git
2.47.0.windows.1. In one paired full-suite run, the default launcher took 27.8 s and the native executable
took 23.4 s, about 16% faster. Both runs had 698 passes and the same two filesystem skips. Over 12 alternating
samples per executable, median `git --version` took 12.8 ms with the launcher and 6.1 ms with the native
executable. This is local evidence for lead 1. Repeat the comparison on the hosted runner before setting PATH.

`sync-server` and `contribute-merge` each accounted for about 26 s of summed test time in a separate 28 s run.
The test tree has 129 call sites for `gitAvailable()`, and 24 of 28 fixture `commitAll()` call sites discard the
SHA obtained with `rev-parse`. If launcher and concurrency changes leave a gap, measure a single entry-point
probe and skip the fixture SHA lookup where callers only need the commit. Keep Git operations that are
the behavior under test. Coordinate the entry-point change with 47-test-assertions-and-repetition.md.

## Constraints

- A CI number needs a push, and every push needs the maintainer's explicit OK. `checks.yml` runs on every branch push:
  measuring on a throwaway branch (pushed with OK, deleted afterwards) avoids pushing experiments to `main`.
- Same suite on both systems, no slower Linux run, no new dependency, tests still on local bare repositories only.
- The code under test (the lib's own git calls) stays out of scope, as in request 44.
- Record each CI run measured (run id, Windows and Ubuntu Test step times) in the plan.

## Measurements (2026-12-07)

On a throwaway branch `measure/45-ci-timing` cut from 9a52266, pushed with the maintainer's OK and deleted afterwards.
`windows-latest`: 4 vCPUs (`os.availableParallelism()` 4), Git 2.56.1.windows.1. `where git` lists
`Git\bin\git.exe`, `Git\cmd\git.exe`, then `Git\ucrt64\bin\git.exe`: the native executable is in `ucrt64\bin`, not
`mingw64\bin` (`git --exec-path`: `C:/Program Files/Git/ucrt64/libexec/git-core`).

- Run 47770111589 (main, before): Windows Test step 86 s, Ubuntu 12 s; summed test time 224 s on Windows. Slowest
  files: `contribute-branch` 38 s, `contribute-merge` 36 s.
- Runs 47913918931 (Measure) and 47913918490 (Checks): the "native" jobs added `mingw64\bin`, which doesn't exist on
  the runner, so every job used the launcher. Windows suite wall times at 3/4/6 files at once: 79, 69, 111, 94 /
  101, 77, 84, 100 / 89, 56, 64, 71 s; Checks 100 s. Ubuntu 12.5 / 10.3 / 10.4 s.
- Runs 47915227691 (Measure) and 47915227614 (Checks), native folder from `git --exec-path`: median `git --version`
  27.5 ms (`bin`), 27.8 ms (`cmd`), 19.0 ms (`ucrt64\bin`); `git status --porcelain` 30.9 / 31.3 / 22.6 ms. Windows
  wall times, launcher at 3/6/8: 71, 72, 114 / 89, 88, 66 / 78, 68, 68 s; native at 3/6/8: 86, 89, 67 / 81, 80, 74 /
  62, 73, 47 s; Checks 79 s. Ubuntu at 8: 10.0 s. All 39 jobs passed (698 tests on Windows, 682 on Ubuntu).
- The summed test time grows with the concurrency (about 200 s at 3, 300-460 s at 6, 420-490 s at 8): the runner's
  processors are saturated, and the same configuration varies by about ±30% between runners.
- The suite starts 2,833 git processes (counted locally with a `child_process` hook): `contribute-branch` 627,
  `contribute-merge` 494, `sync` 447, `sync-server` 345, `sync-files` 300.
- Node's `--test-shard=1/2` splits the files round-robin: 104 s against 45 s of summed time locally.

## Decision

Option A, chosen by the maintainer: `scripts/test.js` passes `--test-concurrency=max(availableParallelism() - 1, 8)`
(pooled Windows medians: 82 s at 3, 77 s at 6, 68 s at 8). Not done: native git first on `PATH` in CI (about 8 ms per
call, within the runner noise, and CI would no longer start git as users do), splitting the Windows tests over two
runners (a hand-kept file list to rebalance as tests are added), Defender. The Windows step stays above 60 s at the
median; the remaining work (fewer git processes per test) goes with 47-test-assertions-and-repetition.md.
