# 105. Plan and results

Read 105-temporary-picker.md first. Baseline (7347a8d, macOS, Node 24): 1,908 tests, 1,896 pass, 12 skipped, 0 fail, 37 s.

## Build

- `lib/temporary.js`: `choices(catalog, layer, loaded)` gives `(entry, reasonOf) => { group, extra, blocked }`, the one decision for both
  hosts. Every id of an entry is active, extra or blocked with a reason. `arrange(rows)` leaves out what was added, orders the sections and
  names them. `picker` (Cursor's text) uses it; `extraItems` goes.
- `lib/orderedPick.js`: a quick pick that keeps the order of its rows during a search. If a later version refuses `sortByLabel`, the
  picker still opens, sorted as before.
- `extension.js`: headings, what is paused and what is loaded for `picker`.
- `opencode/presets.js` `temporaryList`: what waits for a review comes from `asPublished`, which has the last accepted versions. Each row
  has its `section`. A name that is taken comes first among the reasons, as accepting wouldn't help.
- `opencode/gui/temporaryDialog.js`: headings as rows of the same virtual list, without focus.

## Traps, and the test that fails without the guard

| Trap | Test |
| --- | --- |
| Paused and chosen reads as active | `temporary.test.js`, `opencode-temporary.test.js` |
| Chosen, not loaded reads as active | the same two |
| A chosen item that lost its name reads as active | `opencode-temporary.test.js` |
| Zero tokens reads as active | `temporary.test.js` |
| A search changes the order in Cursor | `temporary.live.js`, with the real picker |
| A renamed addition is offered again | `temporary.test.js` |

## Not to be done

No change to what an addition turns on, accepts or saves, nor to the confirmations, the Catalog's actions or the lifetimes.

## Results (2026-12-31, Cursor 3.36.19 on macOS, OpenCode 2.7.0)

Reviewer codex (GPT-6.3 Astra, high), 5 rounds, those after the second at the user's request. No blocker in any round. Majors found: 4, 4,
1, 1 and 2, of which one became 106-opencode-names-and-waiting-text.md; all others are fixed, and every question is answered. The fixes of the
fifth round (R5-1, major, and R5-3, minor) were read by no reviewer. Codex broke the code 5, 5 and 1 times in rounds 1 to 3; a test
noticed 0, 5 and 1 of them. Each fix has a test that failed with the fix taken out.

| Check, on the last code | Result |
| --- | --- |
| macOS, Node 24 | 1,926 tests, 1,914 passed, 12 skipped |
| Local OrbStack Arch Linux | 1,926 tests, 1,898 passed, 28 skipped |
| OpenCode Desktop live | `main`, `first`, `presets`, `setup`, `temporary`, `current` |
| Cursor live | 40 of 40 scenarios, before the fixes of round 5, which touch only `opencode/` |
| Biome, extension syntax | Passed |

- Catalog with 300 agents that wait: 94 ms, 87 before; nothing waits: 83 ms in both.
- With all Cursor scenarios running beside the OpenCode ones, one OpenCode scenario timed out in each of two runs (`presets`, `setup`). Neither
  came back in repeats, nor in later complete runs without Cursor beside them. Load is the likely cause, not a proven one.

Changed after the review:
- Round 1: names and counts are those of the versions that run, what is loaded decides what is active, and a mixed row names what is blocked.
- Round 2: an item that a busy repository keeps in Cursor's copy is active, an empty declaration offers nothing, a held agent runs as its
  snapshot has it.
- Round 3: a repository that can't be verified offers only what was published or added before and takes no name; an agent that waits says when
  its sibling would keep the name; an empty plugin has no items, also when ticked.
- After round 3, at the user's request, bugs from before this request: the preview of an addition, a preset switch, **Copy and use**, a team
  preset and Catalog took names from an update that waits. All share `runningNames` (`opencode/effective.js`).
- Round 4: permissions too are those of the version that runs.
- Round 5: a preset switch says that an accepted agent comes on while an update that turns it off waits.

Not tested: Windows (the CI run after the push), and the look of the headings in Cursor's picker (their order is checked, no picture was taken).
