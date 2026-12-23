# 77. Show does nothing while the view refreshes

It depends on no other request, and comes first: 76-opencode-update-notices.md and 78-opencode-local-clones.md need Cursor's live
scenarios to pass. Numbered 74 until 2026-12-23, then 76 for part of that day.

**Status.** Done on 2026-12-23, checked on macOS (live) and Linux (suite). Still to run on Windows: the suite, and `pausing` five times in a
row. The question below about Cursor 3.35 on Windows is open too.

Found on 2026-12-23 by the `pausing` live scenario, the first time the live tests ran on a Mac. From the user (2026-12-23):

> write a request for that issue

## Problem

After an update that pauses something, a notification offers **Show**, which opens the view at the first paused item. Clicked while
the view is refreshing, it opens the view but doesn't go to the item or select it. Nothing says so, and nothing tries again.

Pausing itself is not affected in what was seen: the scenario checks that the right items are paused before it gets there.

## What is known

Cursor 3.35.19, macOS 27.3. `pausing` failed in all 12 runs that day, one of them in a visible window (`--visible`), so the
background copy of Cursor that live tests use on macOS is not the cause.

One run with temporary log lines, times from the refresh that brings the paused rows:

| Time | What happens |
| --- | --- |
| 0 and 92 ms | the view refreshes |
| 93 ms | **Show** calls `treeView.reveal` on the paused server (the scenario answers the notification at once) |
| 203 ms | the view calls `reveal` to open the changed rows (`_showRows`) |
| 242 ms | the view refreshes again, twice |
| 455 ms | both `reveal` calls fail: "Cannot resolve tree item for element ..." |
| 962 ms | `_showRows` has run again by itself: the changed rows are open |

- **The lasting problem is Show.** `showPausedRow` in `extension.js` logs `cannot reveal ...` and stops. With 4 s added to the
  scenario before it checks the rows, the rows were open, and it then failed waiting for **Show**.
- **The changed rows recover**, about half a second late. The scenario fails first there only because it checks them at once.
- `revealRepo` in `extension.js` calls `reveal` the same way, so it probably has the same problem. Not tried.
- A person needs longer than 93 ms to click, but refreshes also come from the timer, file changes and other windows. How often a
  user hits it is not known.

## Find out first

- Does it happen with Cursor 3.35 on Windows? The scenario passed there with earlier versions. This tells a change in Cursor from a
  difference in timing on the Mac.
- That a refresh during `reveal` causes the failure fits the times above, but is not proven. Show it by failing on purpose: a
  `reveal` with a refresh right after it.

## What should happen

- **Show** ends with the paused item visible and selected, also when the view refreshes meanwhile. The same for the commands that go
  through `revealRepo`.
- If the item is gone by then (accepted, or removed by another update), nothing is selected and no error shows.
- It tries a limited number of times, then logs why it gave up. It never takes the view back from a user who has moved on: after the
  first try, it doesn't open the view again.

A possible way: one function for both, which looks the row up again by its ID after a failure and tries again once the refresh is
over. The plan decides.

## Not in this request

- Fewer refreshes after an update (four within 250 ms here). Worth a look if the plan finds that they are the simpler fix.
- What is paused, and when.

## Done when

- `pausing` passes five times in a row on macOS and on Windows. Its check of the opened rows waits for them, with a time limit,
  instead of reading them at once. Its other checks are not weakened.
- A test makes a refresh arrive during **Show** and checks that the item ends up selected.
- `docs/code-shape.md` says what was found; its "Open" note on `pausing` is removed.
