# 47. Verify test outcomes and trim repeated coverage

## Assertions that currently pass with a broken outcome

- In test/contribute.test.js, the test named `commitAndPush commits files and pushes them` passed with a temporary
  Git ignore rule for SKILL.md. The commit subject and clean status still matched when the skill was absent from
  the pushed commit. Assert the contents of both files directly from the pushed ref in the bare remote.
- All four tests in test/package.test.js passed when the ZIP writer was made to emit zero CRCs. Python's
  `zipfile.testzip()` detected the invalid archive. Add an independent ZIP and XML check to the existing Python CI
  step, keeping the required-file and excluded-file checks. Demonstrate that it fails for the same CRC fault.

## Tests to simplify

- Replace the deferred-initial-copy test in test/materialize.test.js with focused retry assertions and a
  selection check through the real extension in test/live/selection.live.js. The current 138-line test
  recreates the apply controller and registrar wiring. Preserve retry past the initial limit with backoff,
  registration on release, latest selection winning, and clearing a pending selection. The existing test for
  a clean sync interrupting a queued apply still covers that distinct sequence.
- In test/live/checks.live.js, keep cancellation for both push commands, one successful override after
  injecting the failure, and the separate malformed-frontmatter case. Drop the second successful override
  of the same injected pre-push check failure. Both commands call the same confirmation helper.
- Give each clone-compatibility case in test/repos.test.js a name and a shared fixture. Use explicit historical
  keys for the old layouts. Retain the precedence cases for canonical, previous-release and legacy keys,
  ignored paths, and deduplication.
- Share the worker program and result collection for the two multi-process stale-lock tests in test/sync.test.js.
  Keep both starting states, with and without a dead recovery claim. The test that pauses a live worker before
  unlinking the lock keeps its separate synchronization.
- Remove the standalone `clashError` and `copyRootOf is the copy root that syncCopy returns` cases after confirming
  that the create-item collision and expected copy paths are asserted through their callers. In the scaffold
  and Git-message tests, keep paths, parsed fields and available actions. Use exact wording where it is part of
  the contract.

## Shared test entry point

With Git hidden from PATH, test/contribute.test.js exited successfully with 14 of 15 tests skipped. A temporary
global ignore rule for all Markdown files also broke fixture creation. Require Git once at the full-suite entry
point, use a test-owned config, and clear inherited Git overrides. Keep deliberate config tests able to supply
their own settings. Forward test selection and Node reporter and coverage flags through scripts/test.js so focused
runs use the same setup as CI. See 45-windows-ci-time.md for measuring process-launch changes on Windows.

## Decisions (2026-12-07)

- The entry point replaces only git's global config (a test-owned file that also points `core.excludesFile` and
  `core.attributesFile` at a missing file, since git reads the XDG `ignore` and `attributes` files whatever
  `GIT_CONFIG_GLOBAL` says) and keeps the installation's system config, as users and CI have it. Every inherited
  `GIT_*` variable is cleared. The per-test `gitAvailable()` skips go.
- `scripts/test.js` takes test file names (`contribute`) or paths, and forwards every `--flag=value` to `node --test`.
- The ZIP and XML check is a new stdlib `scripts/check_vsix.py` with its own `unittest` file, run in the existing
  Python CI step. The required-file and excluded-file checks stay in `test/package.test.js`.
- The scaffold and Git-message tests are `itemFile`, the four `gitCheckMessage` tests and four `remoteErrors` tests.
- Timing is compared locally (paired runs), with no CI push.
