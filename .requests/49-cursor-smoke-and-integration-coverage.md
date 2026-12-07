# 49. Run Cursor smoke tests in CI and extend integration coverage

## Problem

On 9a52266 the Windows Node suite reported 95.3% line and 91.5% branch coverage of the modules it loaded.
It did not load extension.js. The Checks workflow runs the Node suite, lint and Python tests. The 19 isolated
Cursor scenarios passed locally with Cursor 3.33.23 after clearing inherited Git config overrides.

## Cursor coverage

- Add a small CI smoke job using a known Cursor version in an isolated profile. Start with `startup` and
  `selection`, which exercise activation, real plugin registration and deferred partial-copy creation.
  Reuse the runner isolation from 48-live-test-isolation-and-performance.md. Keep the full scenario command
  available for local verification and keep the real-provider checks in test/manual-remote-checks.md.
- Add a conflict scenario through the registered commands. Create a partial-copy conflict, open the diff,
  and edit a side while confirmation is open. Verify that the stale choice leaves both files untouched, then
  confirm again and check the chosen content, cleared conflict and visible state. The library-level stale-hash
  tests in test/materialize.test.js already cover the lower-level guard.
- Extend the project-overrides scenario to two workspace roots with conflicting settings. Apply an override
  from one root and remove that root. Verify each folder's settings file, active selection and registration.
- Extend the merge-default scenario with cancellation and a recognized hosting URL. Check that cancellation
  preserves local and remote refs and that the direct Open pull request command sends the correct source
  and target to the recorded external-open action. A local bare repository can still provide Git operations.

## Linux test handoff

Use a temporary Git repository to test `working_tree_archive` in scripts/live_check.py. Check that added, edited
and deleted files arrive as intended, checkout attributes produce LF where expected, and the original index is
preserved. Add a fake child or SSH process test for a stalled run, with a bounded exit and useful local and remote
results. The existing Python tests primarily cover archive extraction.
