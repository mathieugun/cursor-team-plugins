# 83. Plan and results

Read 83-opencode-sync.md first, **Decisions** above all. It wins over this plan.

## Changes

### `lib/configured.js`: `selectionWith`

`selectionWith({ entries, key, catalog, user, project })`: `entries` are `{ desc, catalog }` of the repositories in use, already named; that of `key`
gets `catalog` instead. Merges them (`repos.mergeCatalogs`) and returns `{ merged, ...selectionOf(...) }`. Reads and writes nothing. It comes
from the inner `selectionWith` of `pauseCheck` in `extension.js`, which now calls it, with the same filter (`isActive`) and the same result.

### `lib/sync.js`: `prepare` on a switch

- `prepare` is called inside `switchInPlace`, once the target is fetched and the checks for links and local changes passed, and before
  the last `validateCheckout`. It gets `{ head, tip, tree: tip, switching: true }`, `head` being '' for an unborn branch.
- A list that isn't empty makes the switch wait: `{ kind: 'waiting', head, upstream: tip, items }`, nothing changed in the clone. `prepare` that throws
  gives the same error as for an update. Without `prepare` (a manual sync) it switches.
- Cursor's `pauseCheck` answers `[]` on a switch, after it wrote the baseline. That order stays, so Cursor behaves as before.
- Update the comment above `syncManaged`. The fetched target stays in `refs/team-plugins/switch` while it waits, which `blockingChanges` counts as known.

### `lib/checkout.js`: `branchOf(head)`

The branch in what `headOf` returns: `refs/heads/a/b <commit>` and `refs/heads/a/b` give `a/b`; a detached commit and '' give ''.

### `opencode/manager.js`

- `serversToRestart`: `codeOf` of `head` and of `tree` (its `catalog` too), then `configured.selectionWith` for each, with `before.activeEntries`
  and `before.user`. Same early answer as now without a connected server. The rule is the one in **Decisions**; the file check uses the folders active in
  the clone (`before.rawEff`) and after the update. Compare folders through `fold`, names as they are. Keep the keys compared as now
  (`keysOf`), and add "not selected after the update". An error is thrown, as today. `head` '' answers `[]`.
- `prepare`: a switch with `desc.branch` set answers `[]`; one without goes through `serversToRestart`.
- Skipping: a small function beside `lastResultOf` gives the requested branch (`desc.branch`, else `defaultBranch` of the state file) and the one the
  clone is on (`branchOf(headOf(dir))`; a read error reads as unknown). Skip only if `recentlySynced`, the result isn't `waiting`, and both are known
  and equal. `recentlySynced` itself doesn't change: Cursor uses it.
- `getState`: for a cloned managed repository with both known and different, add `onBranch` and `requestedBranch`, and turn kind `ok` into kind
  `pending` with the text `waiting to switch`. `branch` stays.

### `opencode/gui/tree.js`

The branch part of the row is `${onBranch} (${requestedBranch} requested)` when they are there, else `branch`, as now.

### Documents

`opencode/README.md` (restarts: the plugins of the marketplace, the default branch; the row while a switch waits), `docs/code-shape.md` (why commits are
compared, why a switch is checked after the fetch, why a `waiting` result isn't recent, the limits' reasons), `docs/development.md` (**Known limits**),
`AGENTS.md` (`selectionWith`, `branchOf`). **`AGENTS.md` has 23,938 bytes and must stay under 24,000**: shorten a sentence there if needed.

## Traps

- `codeOf(...).catalog` has absolute paths below the resolved `repoDir`; use `updates.pluginPath`.
- Ids in `runningServers` start with the repository's name; ids in `code` don't, those of the merged catalog do.
- The state file is written after `prepare`: during a sync it still holds the previous default branch. Don't use it to guess who changed the branch.
- Windows: fold paths with `keyOfDisk`; no new git call per plugin.

## Tests

Build on the cached fixtures (`makeManager`, `watching`). A new file for the switch and row cases if `opencode-manager-servers.test.js` passes about 20 tests.

| Behaviour | Test that must fail without it |
| --- | --- |
| `docs` leaves the marketplace: startup and timed wait, one question, the repeat has none, manual installs; checkout, snapshot path and expanded command checked | servers |
| A ticked `docs` comes back; `docs` without a manifest renamed with a record | servers |
| Not waiting: `docs` unticked, descriptions, a new marketplace name, only a root-independent server, nothing connected | servers |
| A server connected in a second project only (two `openProject`-like instances, or `runningServers` of the manager) | servers |
| A skill ticked by hand in the clone doesn't make an unrelated update ask | servers |
| A renamed plugin with a root-independent server still waits | servers |
| Default branch `main` -> `trunk` with other text waits, asks once, manual switches; same commit switches without a question; a named branch never asks | new or servers |
| Startup and timed after `main` -> `topic` and back: row, checkout, loaded text. The same target is skipped, with a second manager too | sync |
| Missing branch: error, row `main (gone requested)`, the old text still loaded | sync |
| A recent `waiting` result is not skipped: pin another branch and go back, the row is clean after one automatic sync | sync |
| Interval 0: timed does nothing, startup syncs | sync |
| The row's texts | `opencode-gui` |
| `prepare` on a switch: gets the tip, waits, changes nothing; throws; unborn head | `sync` |
| `selectionWith`, `branchOf` | `configured`, `checkout` |

`test/sync.test.js` "a branch switch calls it and ignores its list" states the old rule: change it to the new one. No other assertion is to change.

`scripts/opencode-live-test.js`: a step after "a timed update that would restart a running server asks first": tick `docs`, make sure `lint` runs, push a
marketplace without `docs`, wait for the question and one more timed sync, check with `isAlive` that the process that ran before is still the one running
and no other started, then **Update now** and see it start from another folder. Leave the state the next step expects.

Baseline: 1,531 passed, 12 skipped (macOS, Node 24.24.0, 28 s).

## Not to do

No branch picker, no new restart control, no stored field, no change to Cursor's behaviour or to the CLI's loading, no code for the known limits.

## Results

2026-12-27, macOS, Node 24.24.0.

- Suite: 1,558 passed, 12 skipped (1,531 and 12 before). Linux: 1,542 passed, 28 skipped. Lint clean.
- `scripts/opencode-live-test.js`: all passed, with a new step: a plugin leaves the marketplace, the server's process stays up while the question
  is open, and **Update now** starts it from another folder.
- Each important rule was broken in a copy: a test failed every time.
- Departures from the plan: `selectionWith` gets the settings as written, not the ids already brought up to date with the present catalog. The early
  answer for servers that all use their plugin's folder is gone, as both commits are read anyway.
- codex, three rounds on the code. Fixed: a file deleted in the clone while a switch was being checked came back with the target; a plugin with a
  slash in its name made every update ask; four gaps in tests. By the user's decision: local changes are said before the question, and a
  marketplace name that a leftover tick matches is a known limit.
- By the user's decision after the last round, so not seen by codex: a connected server that is no longer ticked waits also when an item of another
  plugin has the same full id (a plugin named `docs/mcp/custom`). Left as it is: when the check of a switch fails while a file is being saved in the
  clone, only the local changes are said; the other error comes at the next sync.
- Not tested: Windows, and Cursor's live scenarios (no Cursor on this Mac). Cursor uses the changed `lib/sync.js` and `selectionWith`, which the suite covers.
