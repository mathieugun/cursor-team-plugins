# Plan: 77. Show does nothing while the view refreshes

Request: `77-show-during-refresh.md`. Branch: `request/77-show-during-refresh` from `main`.

## What the probes showed

Cursor 3.36.4, macOS 27.3, 2026-12-23: `reveal` called on nested rows with refreshes at chosen times, three runs of each, and Cursor's
own code read (`extensionHostProcess.js`, `reveal` and `resolveTreeNode`; `workbench.desktop.main.js`, `$reveal`).

| Refresh | `reveal` today | With `getParent` by ID |
| --- | --- | --- |
| none, or 10 ms after the call or later | selects the row | same |
| pending when `reveal` is called | **always fails**, "Cannot resolve tree item" | always selects the row |
| 0 to 5 ms after the call | often **resolves without an error and selects nothing** | same |

- **Cause of the error.** `reveal` first waits for the pending refresh. That refresh makes `PluginTree` build new node objects, and
  `getParent` looks the parent up by object: for the row it was given, now an old object, it finds none. Cursor takes the row for a
  root and doesn't find it. So the request's guess is close, but it is a refresh *before* the call that fails, and it is our bug.
- **An error isn't the only sign.** Trying again only after a failure would miss the last line: the selection has to be checked.
- The selection can arrive a moment after `reveal` resolves.
- `$reveal` opens the view each time it is called: a further try must first check that the view is still visible.
- With a prototype of the design below, `pausing` passed 3 of 3 (it failed every time before) and every timing ended with the row
  selected, in one or two tries. The rows above it were really open.
- Found during the implementation: with `getParent` by ID, `reveal` still failed once in `pausing`, called 1 ms after a refresh with two
  more refreshes about 145 ms later. The second try selected the row. "Always" in the table holds for the timings probed only.
- Not checked: Windows. Nothing here depends on the platform, only on timing.

## Design

1. **`PluginTree.getParent` by ID** (`extension.js`): `_parents` maps a node's `id` to its parent node. This also makes the reveals of
   `_showRows` work with a refresh pending. `_showRows` itself doesn't change.
2. **`lib/revealRow.js`**, no `vscode`: `createRowRevealer({ view, refreshes, log, sleep })` returns
   `revealRow(find, { focus = false })`, which resolves to the ID of the row selected, else null. Constants `TRIES = 5`,
   `WAIT_MS = 250` (Cursor groups refreshes over 200 ms), `POLL_MS = 25`. For each try:
   - `find()` gives the current node. None: the item is gone, return null, no log.
   - From the second try, return null with no log if the view is no longer visible, or if the last selection that
     `onDidChangeSelection` reported is another row (the user moved on). It is kept from the event, as `view.selection` reads as empty
     during a refresh. An event can be empty for the same reason: then `view.selection` is read before the next try (reviews).
   - `view.reveal(node, { select: true, focus, expand: true })`, with `focus` true on the first try only. An error is kept for the log.
   - Poll for up to `WAIT_MS`. Done once the call didn't fail, the row is selected, and either Cursor reported it during this try or
     `refreshes()` (a count) hasn't changed since before the call: after a refresh the old selection comes back by itself (reviews).
   - Two requests at once (reviews): the newest that found its row wins. An older one returns null at its next try, and the row that its
     call already made selects isn't taken for a choice of the user.
   - After the last try: log `cannot reveal <id>: <error of the last try, or "the view kept refreshing">`.
3. **`extension.js`**: one revealer, made next to `openView`. `PluginTree.refresh()` counts its calls. `showPausedRow` and `revealRepo`
   call `openView()` once, then the revealer with a `find` that keeps today's fallback (`getChildren()` when the row isn't in the index),
   and push the ID to `testReveals` in Test mode. `showPausedRow` keeps `focus: false`, `revealRepo` `focus: true`.
   The `find` of `showPausedRow` first checks `effectiveSelection().paused`: old rows still say paused after a tick (review).
4. **Test hook**: `selection()` (the IDs selected in the view) and `refreshDuringReveal()`: the next `reveal` of the revealer is
   followed by a refresh, `setTimeout(..., 0)` after the call. Test mode only.

## Tests

- `test/revealRow.test.js`, with a fake view and a fake `sleep`: selected at once (one try, no wait); an error then success, with a new
  node object from `find`; resolves without selecting, then success; selection that arrives late (one try); item gone at the start and
  after a failed try (no log); view hidden after the first try (no other `reveal`); another row selected meanwhile (same); selection
  empty for a moment (goes on); already selected and a refresh during the try (tries again); gives up after `TRIES` with one log line;
  `focus` on the first try only. From the reviews: an old selection back after a refresh; another row reported, then hidden by a
  refresh; an empty event; the target back by itself after a failed or a silent try; every call failing on a row already selected;
  two requests at once, with the older one retrying, with its call still in flight, and with the newer one's item gone.
- `test/live/pausing.live.js`: the check of the opened rows waits for them with `t.waitFor`, nothing else is weakened. After **Show**
  in both places, the item is the one selected. The last **Show** (the added script) runs with `refreshDuringReveal()`.
- `test/live/invite-link.live.js`: the first reveal of a repository runs with `refreshDuringReveal()` and ends selected.
- `pausing` five times in a row on macOS. Windows: before the merge, by the user.

## Docs

- `docs/code-shape.md`: why `getParent` goes by ID and why the selection is checked, next to the `treeView.reveal` entry; the "Open"
  note on `pausing` is removed; the invite link entry that mentions `getParent` stays right.
- `docs/development.md`: the two hook members. `AGENTS.md`: `revealRow` in the layout, under 24,000 bytes.
- README: nothing, the behaviour is what it already describes.
