# 49. Extend the Cursor integration scenarios and test live_check.py

## Problem

On 9a52266 the Windows Node suite reported 95.3% line and 91.5% branch coverage of the modules it loaded. It did not
load extension.js, which only the isolated Cursor scenarios of test/live/ exercise. Some command paths of
extension.js have no scenario yet: a stale conflict choice, overrides across several workspace roots, cancelling a
merge of the default branch, and the pull request page the extension builds itself. scripts/live_check.py runs the
suite on the Linux host before each merge, but its Python tests cover only archive extraction.

No Cursor runs in CI: the full scenario suite stays a local check (scripts/live-test.js), Linux is covered through the
Remote-SSH host only, and the real-provider checks stay in test/manual-remote-checks.md.

## Cursor scenarios

- Add a conflict scenario through the registered commands. Create a partial-copy conflict and open the diff
  (teamPlugins.openConflict). Run Keep repository version or Keep copy version, and edit a side while its
  confirmation is open: the Test mode responder may change a file before it answers. Verify that the stale choice
  leaves both files untouched and shows the "changed since you chose" warning. The extension syncs the partial copies
  after a stale choice: confirm again on the conflict as that sync leaves it, then check the chosen content, the
  cleared conflict and the visible state. The library-level stale-hash tests in test/materialize.test.js already cover
  the lower-level guard.
- Extend the project-overrides scenario to two workspace roots with conflicting overrides. scripts/live-test.js opens
  a single folder today: let a scenario open a multi-root workspace, each folder with its own .vscode/settings.json.
  Apply an override from the second root and check what README.md documents: Enable and Disable in this project
  clear the conflicting overrides of the other folders. Then remove the second root and verify each folder's settings
  file, the active selection and the registration. Remove the second root, not the first: VS Code restarts the
  extension host when the first workspace folder changes, which would end the scenario.
- Extend the merge-default scenario:
  - Cancel the Merge and push confirmation and check that local and remote refs are unchanged.
  - Give the repository a recognized hosting URL (a GitHub URL) and run Open pull request directly. Check that the
    recorded openExternal call has the followed branch as source and the default branch as target. The test-owned git
    configuration maps that URL to the local bare repository (url.<bare>.insteadOf), so the Git operations stay
    local. test/live/pull-request.live.js covers the URL printed by a push; this covers the one lib/pullRequest.js
    builds.

## live_check.py tests

- Test working_tree_archive on a temporary Git repository: added, edited and deleted files arrive as intended,
  checkout attributes produce LF where expected, and the original index is preserved.
- Test a stalled run of the test command with a fake child or SSH process: the run ends within its time limit and
  reports useful local and remote results. The time limit and kill already exist; this tests them. A fake ssh on
  PATH is not used on Windows: the SSH constant takes Windows' own OpenSSH by its full path when it exists, and Python
  would not start a .cmd shim without a shell anyway. An override of the ssh command for tests is simpler.
