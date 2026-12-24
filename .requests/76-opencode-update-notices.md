# 76. OpenCode update marks and notices

Comes after 77-show-during-refresh.md, as Cursor's live scenarios must pass here. Depends on no other open request:
it covers what loads in OpenCode today, skills, `alwaysApply` rules and commands. It waited for 75-opencode-mcp-and-desktop.md until 2026-12-23. The marks of agents come with 73-convert-to-opencode.md and those of MCP servers with
75, if this request is done before them; otherwise with this one. Numbered 72 until 2026-12-23, then 75 for part of that day.

## Goal

Show OpenCode Desktop users what team repository updates added or changed (reusing `lib/updates.js`), as **New** /
**Updated** badges that the tree opens itself at, an update summary banner with **Mark all seen**, and a deduplicated
toast/notification when updates arrive — without ever accepting paused items by viewing or marking updates seen.

From the user (2026-12-23, trying the tree of request 72 with a sample repository), on being told that an item that simply arrives
doesn't open its plugin, because OpenCode's tree has no such marks:

> we should write a request to support that

## Shared code to move first

From 02-shared-code.md. Before the new behaviour, these move to `lib/`, used by both extensions, with Cursor's behaviour unchanged:

- the steps of `updateRepo` (`extension.js`), which join the functions of `lib/updates.js` listed below into the marks of a repository.
  They exist only there, and OpenCode must not get a second version of them;
- the rule for opening rows: `rowsToShow` and `rowsNotShown` (`lib/treeModel.js`) decide for both, in place of the version in
  `markedRows` and `openMarked`. `opencode/gui/` can't use `lib/`: a probe in the real app (OpenCode 2.6.7, 2026-12-23) failed
  with `require path escapes script folder`, so the server part sends what the window needs.

## Specification

### Shared update tracking (`lib/updates.js`)

- Store per-repository seen records under `$XDG_DATA_HOME/opencode/team-plugins/seen/<key>.json` (default
  `~/.local/share/opencode/team-plugins/seen/<key>.json`), separate from Cursor's seen records so reading an update in one
  tool does not hide it in the other.
- Reuse `lib/updates.js` (`readGitData`, `baselineRecord`, `computeMarks`, `noticeEntries`, `noticeMessage`, `updateSeen`,
  `markSeen`, `readHead`, `parseIdent`):
  - First clone of a repository baselines all current items as seen (no noisy "everything is new" notice on first install).
  - The user's own commits (matching git author email via `git var GIT_AUTHOR_IDENT`) are recorded as seen without a mark or
    notice.
  - Tracks added and updated items across skills (including supporting files), `alwaysApply` rules and commands. What
    OpenCode doesn't load has no mark and **isn't in the seen record**: see the next point.
  - Uses `updateSeen` under its lock file so multiple open Desktop windows never lose seen state.
- **A kind that starts to load later is recorded as seen first.** `computeMarks` marks as new every item that an existing record
  doesn't hold, so the first version that loads agents (73) or servers (75) would mark all of them as new at once. The record says
  which kinds it covers, and a kind it doesn't cover yet is added as it is now, with no mark or notice.
- **Marks follow the file that OpenCode runs**: for 73 and 75, or here if they are done. For an agent or a server that is its version in `<plugin>/opencode/`
  (73-convert-to-opencode.md), not Cursor's. Today `updateItems` (`lib/updates.js`) takes the path of the Cursor file, so a change
  made only in `opencode/agents/` or `opencode/mcp.json` would run without a mark, and a change of the Cursor file alone would show
  **Updated** although nothing that runs changed. That last case is 73's "Outdated" state, not a mark. Cursor keeps following its
  own files.
- CLI sessions ignore `seen/` (no update marks or notices in the terminal).
- **Local clones have marks too, by Cursor's rule** (the user's choice, 2026-12-24, after a file added to a local clone loaded without
  opening its folded plugin). `tracksUpdates` (`extension.js`) covers them, and `computeMarks` compares what is committed at `HEAD`:
  - commits of someone else that the user pulls into the clone are marked, and the tree opens at them;
  - the user's own commits are recorded as seen, with no mark;
  - an uncommitted new item or edit has no mark and doesn't open the tree, although it loads at once. The tree would otherwise
    unfold while its user works in the clone;
  - no summary banner or toast: a local clone is never synced, and Cursor's notice comes from a sync;
  - a folder without git has no marks.

  This needs git in the clone, which request 78 excluded (`opencode/README.md`: "the plugin never runs git in it"); the user agreed to it on 2026-12-24. Only the
  Desktop part reads it, with commands that write nothing there (no fetch, no index refresh), and the README then says so. Sessions
  still never run git, and a clone where git fails loads as before, without marks.
- Once 79-refuse-team-symlinks.md is in place, keep the seen record unchanged for a rejected repository update.
  Test that it generates no new item marks or notice and that a valid update after repair is compared with the
  last seen version. If 76 lands first, include this test in 79.

### Server RPC & Desktop UI

- Extend `getState` RPC response with:
  - Per-item and per-plugin `mark` (`"new"` | `"updated"` | `null`) and last-change summary (author, date, commit subject
    from `lib/updates.js`).
  - Unread `notice` summary (`noticeMessage` + count of newly paused items, if any) and a monotonically increasing
    `noticeRevision`.
- Add `markSeen` RPC method (`{ repoKey?, ids? }` — omitting arguments marks all unread updates as seen).
- In `opencode/gui/init.js`:
  - Show **New** and **Updated** as the coloured letter at the end of the rows of 72-opencode-tree-view.md, on plugins and
    items, in the settings page and the side panel (**P**, for paused, wins).
    **N** for new and **M** for updated are Cursor's (`itemDecoration`, `lib/treeModel.js`). **P** isn't: in Cursor it means a project
    override, and a pause is only a colour. OpenCode has no project override, so its **P** stays.
  - A mark and a warning can be on the same row (new, and "script to accept"): the letter gives the mark, the detail and its
    colour keep the warning.
  - **The tree opens itself at a new or updated item**, with the rule it already has for warnings and paused scripts
    (`markedRows` in `opencode/gui/tree.js`, `openMarked` in `opencode/gui/init.js`; in Cursor, `rowsToShow` and `rowsNotShown`):
    - the rows above it unfold, the repository included;
    - a row that the user folded stays folded until something else is marked below it, or an item already marked becomes paused;
    - a mark that the settings page already shows isn't new in the panel, and the other way round;
    - **Mark all seen** folds nothing.
  - Show an update summary banner above the tree, in the settings page and the side panel, when unread updates exist,
    with a **Mark all seen** button.
  - **Multi-window toast coordination**: track the last toasted `noticeRevision` in shared `Store` (or show the toast only
    in the window that initiated the sync / the currently focused window, verified against the Desktop multi-window model
    from the pre-plan probe) so opening N projects never fires N duplicate toasts/notifications. Use `Toast.Info` (or
    `Notifications.Notify` when unfocused) with an action opening the Team Plugins settings page.
  - Use RPC `events` (if supported by the pre-plan probe) to push state/notice updates to the settings page instead of
    relying solely on timer polling.
- **Security invariant**: looking at an update summary, inspecting a diff, or clicking **Mark all seen** never accepts any
  paused script (or MCP server, from 75 on).

## Done when

- The marks and the rule for opening rows are each worked out by one function in `lib/`, with tests, and Cursor's tests and live
  scenarios still pass.
- Unit tests cover seen baselining, a kind added to an existing record without marks, nothing marked for an agent or a server that
  doesn't load,
  marks on added/updated items (including skill files), own-commit skipping, cross-window `seen/` updates, `markSeen` RPC,
  a local clone (a pulled commit marked, an own commit and an uncommitted item not, nothing written in the clone, no git),
  multi-window toast deduplication, the tree opening at a new and at an updated item but not again once folded, a row with both a
  mark and a warning, and the invariant that `markSeen` never modifies `accepted/<hash>.json`.
- Verified live in OpenCode Desktop on macOS against `scripts/make-test-repo.js`: push a commit by another author (e.g.
  Alice) adding a skill and editing an existing one, confirm a single toast/banner and **New** / **Updated** badges appear,
  with the folded plugin that holds them now open,
  click **Mark all seen**, and confirm badges clear while any paused item remains paused.
- `opencode/README.md`, `docs/development.md`, and `AGENTS.md` updated.
