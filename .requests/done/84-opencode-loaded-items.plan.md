# 84. Plan and results

Read 84-opencode-loaded-items.md first, **Measured** and **Decisions** above all. They win over this plan.

## Changes

### `opencode/index.js`

- For each kind (skills, commands, agents, servers) keep in memory what its transform last had: `key`, the text of the list it worked from (ids,
  names, order, content, paths, permissions; for agents the folders too, as their rules name them), `items`, what OpenCode took, and `refused`.
  Only the kind's own transform writes them. The keys hold servers as they are written, never expanded.
- A kind is reloaded when its reload failed, or when the wanted key differs from the one its transform had and from the one last asked for. `asked` is
  there because the MCP reload isn't awaited: until its transform runs, a check must not ask again. A run of the transform clears it.
- `check(again)`: `again` is a manual sync. It ignores `asked` and also reloads a kind with something refused.
- Rules need no reload. What the windows were last told (`listed`, `failed`, rules) is kept apart from `state`, which any transform refreshes.
- `reload(force)` reloads every kind, as before. One turn at a time, as before. `behind` becomes the set of kinds whose reload failed.
- No error leaves a transform. An agent that can't be given is removed from the editor. `putRulesLast` notes the agents it failed for, and the
  context hook refuses their messages.

### Others

- `opencode/manager.js`: `getState` takes `refusedItems` and gives `refused: true` on those items.
- `opencode/gui/tree.js`: the refused text; the checkbox of a row that can't load; the reason stays in the tooltip of a paused one.
- `lib/openCode.js`: `isTimeout`.
- `opencode/README.md`, `docs/code-shape.md`.

## Traps

- OpenCode's errors about a server are never logged or answered: they can hold expanded values.
- An agent left half made would run with fewer rules than its file has.
- A fake whose `transform` never runs its function isn't what OpenCode does: `asked` must keep it from being reloaded at each check.

## Tests

| Behaviour | Where |
| --- | --- |
| Late MCP transform after a skill edit, then the watcher's check or **Sync now**: the skill editor gets the new text; the next checks reload nothing | local-watch |
| The same for an agent's permissions, and for two projects with different collisions | local-watch |
| A skill edit doesn't reload the servers; a rule edit reloads nothing and tells the windows | local-watch |
| Refused once: the other server is there, the row says so, a manual sync gives it; a timed one and a check don't try | servers |
| Refused each time: one try for each manual sync; unticked before the retry: no try | servers |
| A late transform, a rejected reload, one that never ends; no secret anywhere | servers |
| A skill, a command and an agent that are refused don't stop the others; rules that can't be put last fail that agent's messages | index |
| `disabled: true` pushed: old body active, checkbox, untick with the approval record and siblings unchanged; whole plugin and single tick | manager-agents |
| The rows | gui |
| `timeout` | openCode |
| The checkbox in the real Desktop | `scripts/opencode-live-test.js` |

Baseline: 1,558 passed, 12 skipped (macOS, Node 24.24.0, 30 s).

## Not to do

No shared manager, no stored field, no reorganization of `opencode/manager.js`, no Git, lock, sync or watcher in a command-line session.

## Results

2026-12-27, macOS, Node 24.24.0, OpenCode 2.6.7.

- Suite: 1,580 passed, 12 skipped (1,558 and 12 before). Linux: 1,564 passed, 28 skipped. Lint clean.
- `scripts/opencode-live-test.js`: all passed, with two new steps: the checkbox of a disabled agent whose old version runs, and a server that
  OpenCode refuses (an unknown `protocol`), after which the others stay up and later changes still load.
- 25 rules were broken in copies, one at a time: a test failed each time. One needed a new test first (a path that changes alone).
- Beyond the plan: a transform that hasn't run yet is never behind, as its first run reads the list as it is then.
- The code was written by the main model, not handed over: it is about the order of events.
- agy, one round: approved, with seven minor gaps in the tests. All have a test now. The code didn't change after the review; agy has not seen
  the new tests.
- Not tested: Windows, the `--npm` live variant, and Cursor's live scenarios (no Cursor on this Mac). Cursor is only concerned by the check of `timeout`.
