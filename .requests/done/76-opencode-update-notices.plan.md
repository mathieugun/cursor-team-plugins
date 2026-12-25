# Plan: 76. OpenCode update marks and notices

Request: `76-opencode-update-notices.md` (its Measured section has the probes). Branch: `request/76-opencode-update-notices`.
Baseline (macOS, 2026-12-25): suite 1348 tests, 1338 pass, 0 fail, 10 skipped, 17 s; `opencode-live-test.js` passes (57 s); Cursor's
`updates`, `pausing`, `local-copies` and `selection` scenarios pass.

## Steps

### 1. Shared code, Cursor unchanged

`lib/updates.js` (never requires `vscode`):

- `readSummary({ run, repoDir, seenFile, plugins, items, baseline, previous })`: the body of `updateRepo` (`extension.js`), moved, with
  its comments. `items` defaults to `updateItems(plugins, repoDir)`; `baseline` replaces `s.updatesBaseline`, `previous` replaces
  `s.updates` (its `git` and `trees` caches). Returns the summary, `counts` included (`updateCounts` moves too), or null. A caller that
  passes fewer `items` gets marks and a record for those only.
- `acknowledge({ run, repoDir, seenFile, summary, changes })`: the locked part of `writeSeenChanges` (nothing is written when HEAD is no
  longer the summary's). Returns whether HEAD was still the same.
- `seenChanges(summary, entries)`: the `{ id, previous, entry }` list that `markItemsSeen` builds.

`updateRepo`, `writeSeenChanges` and `markItemsSeen` keep only what is Cursor's: the missing catalog, `stateOf`, messages, `apply`.
Trap: `updateRepo` clears `s.updatesBaseline` only when there is a summary.

`lib/treeModel.js`:

- `rowsToShow`: a node with neither pause nor mark but with `warning: true` has the state `warning`. Cursor's nodes have no such field.
- `rowsNotShown`: a row is listed when it isn't in `shown`, or when its state is now more important than the one shown: warning, then new
  and updated (equal), then paused. The present tests must pass as they are.

### 2. The marks in `opencode/manager.js`

- `seenDir` in `opencode/paths.js`; the record is `seen/<key>.json`.
- A `Map` key -> summary per manager, given back as `previous`.
- Read the marks in `getState`, for each active repository: a managed one whose clone was read without error, isn't locked, and isn't
  being synced by this instance (else keep the last summary); a local one only when its folder has its own `.git` (file or folder) and
  its catalog was read. A failure of git or of the lock is logged and gives no marks: never an error of the repository.
- A managed clone can move between the read of its catalog and this one. When the commit of `checkouts.get(key)` (`pausing.commitOf`)
  isn't the summary's head, show no marks and write nothing (the check must come before the record is written: give `readSummary` an
  optional `expectedHead`). Otherwise a baseline could be made from the old catalog.
- `items`: those that OpenCode can load (`supported` in `convert.classifyPlugin`), ticked or not. The summary uses the repository's own ids
  (`review/skills/x`): use the repository's catalog, not the merged one, whose ids start with `<name>:`.
- `syncNow`: after the syncs and before the publication, a `cloned` or `switched` repository is recorded as seen (`baseline: true`): the
  publication tells the windows, which ask at once. After the publication, each `updated` one gives a notice.
- Notice: `rangeHashes`, `noticeEntries`, `noticeMessage` as `showUpdateNotice` does; `enabled` is what is ticked. `paused` names the scripts that
  this sync paused: compare with what was paused before it, evaluated at the start of `syncNow` for clones that exist. A failure of
  that evaluation stops nothing. `syncNow` answers with `notices: [{ repoKey, text }]`, `[]` when there is none.
- `markSeen({ seen })`: `seen` is an object of repository key -> commit. For each one that is still at that commit, everything marked or
  removed is acknowledged; the others are left alone. Then `onStateChanged(generation, { changed: false })`, as `setUpdateInterval` does.
  A bad `seen` is a `validation` error. It must not touch `accepted/`.
- `removeRepository` deletes the record, for a managed and a local one, and forgets the summary.

`getState` adds: to items `mark` (`'new' | 'updated' | null`) and `last` (`{ author, date, subject }` or null); to plugins the same (`mark`: `new`
when every item that can load is new, `updated` when any is marked, as `fileRows` does for folders); to repositories
`updates: { new, updated, removed, head }` or null.

### 3. The rows to open

- The server computes them: `treeRows` of `opencode/gui/tree.js` with everything open gives the rows; turn them into nested nodes for
  `rowsToShow` (only rows of depth 2 have a state, as in `markedRows` today). `opencode/` may require `gui/tree.js`; the reverse is impossible.
- `getState` takes `shown`, a list of objects row key -> state, and answers `marked` (row key -> state) and `open` (the keys of the rows to
  unfold: those above each row that `rowsNotShown` gives for every object of the list; an empty list gives them all).
  `rpc.js` passes `shown` on: today `getState` drops its input.
- `init.js`: `view.marked` is the `marked` of its last answer. It sends its own and those of the views that aren't stale, and unfolds
  `open`. `markedRows` and the comparison in `openMarked` go away.

### 4. The window

- `tree.js`: `letter` is P, else N or M; add what color it has (N `status-success`, M `status-info`, P `status-warning`). A warning keeps its
  detail and tone. The tooltip gets "New since you last looked" or "Updated since you last looked", and who changed it last, when, with
  the subject. The accessible label of a marked row ends its detail with `new` or `updated`.
- Banner above the rows, in both places, when the counts of all repositories aren't all zero: "2 new, 1 updated, 1 removed" (only the
  parts that aren't zero) and the button **Mark all seen** (key `mark-seen`), which sends the `head` of each repository that has any.
- Message: `app.js` alone runs the syncs that nobody clicked. When `syncNow` answers with notices, it sets
  `Store.Memory('update-message', null)` to `{ id, lines }`, `id` different each time. It shows no toast itself: a button there fails.
- `init.js`: at setup and at each `Changed` of that value, unless `Store.Memory('update-message-shown', '')` holds its id: the window
  that had the focus last shows it at once; any other waits 300 ms and shows it if nobody did. Read and set the shown id with nothing awaited
  between. So a window that was closed or reloaded never keeps a message from showing.
- Focus: on `ctx.FocusChanged(true)`, set `Store.Memory('front-window', '')` to this window's own random id.
- `Toast.Show({ title: 'Team plugins updated', description: <lines>, actions: [{ label: 'Open Team Plugins', run }] })`; `run` calls
  `Layout.OpenSettings(SETTINGS_PAGE_ID)`. No `duration`: it is ignored.
- The mocks of `test/opencode-gui.test.js` need `Store`, `FocusChanged` and `Toast.Show`. The code must work with a missing `Store` or
  `FocusChanged` (no message, no error).

### 5. A pull in a local clone (`opencode/index.js`)

`onEdit` ignores everything in `.git`. A pull that changes only unticked items, or whose HEAD moves after the check, would leave old
marks on screen. An event for `.git/logs/HEAD` (git writes it at each move of HEAD) also starts the check, and the windows are told
even when no loaded item changed. Other events in `.git` stay ignored. A worktree, whose `.git` is a file, isn't covered: a known limit.
Only the Desktop part gets here: a command-line session has no watcher, never reads `seen/` and never runs git.

### 6. Documents

`opencode/README.md` (marks, banner, message, git reads local clones), `docs/development.md`, `docs/code-shape.md` (the probes; the difference
with Cursor: no marks in a subfolder clone), 02-shared-code.md (the rows done), `AGENTS.md` (under 24,000 bytes: it has 23,840). 73 and 75 get the
rule for the field of the kinds covered. **The main model writes these and `scripts/opencode-live-test.js`.**

## Tests

Each must fail when its guard is removed. Real git, through `makeManager` and the fixtures of `test/opencode-helpers.js`; new manager tests in a
new file `test/opencode-updates.test.js`. The user of the fixtures and Alice have different emails: check it, or every change is "own".

| Guard | Test |
| --- | --- |
| First look, new clone, switched branch | no mark; the next commit of Alice is marked |
| Own commit | no mark, and recorded |
| Items | new and updated skill, a skill's other file, rule, command; an agent and a server change without a mark or an entry |
| A rule made `alwaysApply` | new |
| HEAD moved since the catalog was read | nothing written |
| Notices | who did what, a paused script named once, none for a first clone, for own commits, or when nothing came |
| `markSeen` | clears marks and removed items; a newer commit keeps its marks; `accepted/` has the same bytes; the script stays paused |
| Two managers | what one marks seen is seen in the other |
| Refused update (a link) | record and marks unchanged, no notice; after the repair, compared with the version last seen |
| Local clone | Alice's pulled commit marked, own and uncommitted not, no notice; no file of the clone changed; no git, a subfolder and a failing git: no marks, and it loads |
| `.git/logs/HEAD` | a pull of an unticked item tells the windows; another event in `.git` doesn't |
| Command line | loads with no manager, no `seen/` |
| Rows | `lib`: warning, mark, pause in order; window: opens at new and updated, not again once folded, again when paused, not twice in two places, nothing folds on **Mark all seen** |
| Mark and warning on one row | letter of the mark, text and tone of the warning; P wins |
| Message | several windows show one; the one in front shows it; a front window that is gone: another does; one opened later doesn't show it again; the button opens the page |

## Not to be done

No change of Cursor's behaviour. No fix of Cursor's marks in a subfolder clone. No system notification, no stored notice. No new
dependency. No field for the kinds covered.

## Result (2026-12-25)

Built as planned, with a new module, `opencode/marks.js`. A new clone or branch is recorded right after its own sync, not after all of them.
`markSeen` isn't queued behind a sync.

An independent review found defects, each reproduced, then fixed with a test that fails without the fix:

- Git downloaded objects in a partial local clone, and could run the `gpg.program` of its settings.
- A lock left by a killed OpenCode delayed the page by 5 s for 10 minutes, and hid the marks.
- An uncommitted edit that makes a rule or skill load marked it as new.
- A new clone or branch whose first look failed was compared with the old one.
- A row folded while another view loaded opened again, as did one whose marks couldn't be read once.
- Without a readable history, the user's own commits were marked. An empty `.git` folder in a larger repository did the same.
- A local clone removed, then added again, could start with its old record.

Kept as they are: a branch switched by hand in a local clone is marked, as in Cursor. The message is lost (the marks aren't) when the
publication after a sync fails, or for the sync that follows a repaired `team-plugins.json`. When only unloaded items changed, the
message still says how many commits came.

Checks on macOS, with the final code: the suite, 1380 tests, none failed, 10 skipped; `scripts/opencode-live-test.js`, all steps; Cursor's
`updates`, `pausing`, `pausing-ask`, `local-copies` and `selection` scenarios (all 29 before the review's fixes). 17 breaks of the fixes and of what
the review found untested: a test failed for each.

On a Linux host, the suite: 1380 tests, none failed, 26 skipped, once the filter test of `test/codeVersions.test.js` no longer needed `node` on
`PATH` (its own commit).

Found while installing it by hand: OpenCode's background server outlives the app and keeps the old plugin in memory, so new files in the
same folder need `opencode service restart` (now in `opencode/README.md`).

First try by the user in the real app: the marks and the banner came, the message wasn't seen (it closed after 5 s), and the letter alone was too
discreet. So the message stays until it is closed or the next one comes. As in Cursor, a marked name has the color of its letter, and the repository's row says the
counts. Suite and `scripts/opencode-live-test.js` passed again after that.

The user then confirmed the message in their own OpenCode, with a timed update. Not tested before the merge: Windows, which CI covers.
