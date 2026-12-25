# 76. OpenCode update marks and notices

Comes after 77-show-during-refresh.md, as Cursor's live scenarios must pass here. Depends on no other open request:
it covers what loads in OpenCode today, skills, `alwaysApply` rules and commands. It waited for 75-opencode-mcp-and-desktop.md until 2026-12-23. The marks of agents come with 73-convert-to-opencode.md and those of MCP servers with
75, if this request is done before them; otherwise with this one. Numbered 72 until 2026-12-23, then 75 for part of that day.

## Goal

Show OpenCode Desktop users what team repository updates added or changed (reusing `lib/updates.js`): **New** / **Updated** marks that
the tree opens itself at, a banner with **Mark all seen**, and one short message when a timed update arrives. Looking at updates or
marking them seen never accepts a paused script.

From the user (2026-12-23, trying the tree of request 72 with a sample repository), on being told that an item that simply arrives
doesn't open its plugin, because OpenCode's tree has no such marks:

> we should write a request to support that

## Shared code to move first

From 02-shared-code.md. Before the new behaviour, these move to `lib/`, used by both extensions, with Cursor's behaviour unchanged:

- the steps of `updateRepo` (`extension.js`), which join the functions of `lib/updates.js` into the marks of a repository.
  They exist only there, and OpenCode must not get a second version of them;
- the rule for opening rows: `rowsToShow` and `rowsNotShown` (`lib/treeModel.js`) decide for both, in place of the version in
  `markedRows` and `openMarked`. `opencode/gui/` can't use `lib/`: a probe in the real app (OpenCode 2.6.7, 2026-12-23) failed
  with `require path escapes script folder`, so the server part sends what the window needs.
  OpenCode's rows have one more state, a warning. One rule for both: a row opens again when its state becomes more important (warning,
  then new or updated, then paused). Cursor has no warnings there, so nothing changes for it.

## Decisions (with the user, 2026-12-25)

- **The message has a button, in the window in use.** The window that had the focus last shows it, or the first one when none is known.
- **No system notification**, as in Cursor. The banner waits until the user opens Team Plugins.
- **Local clones count in the banner**, so that **Mark all seen** can clear their marks. No message for them, and no pausing: git changes
  the files where OpenCode reads them, so nothing could be held back. This replaces "no summary banner" of 2026-12-24.
- An independent reviewer agent checks the code before the commit.

## Measured (OpenCode 2.6.7, macOS, sandboxed copy, 2026-12-25)

- A toast from `app.js` appears, but its button fails: `function belongs to a previous VM`, also when it is shown after an RPC answer or
  its function is made at setup. `app.js` has no `Layout` service. A toast from `init.js` has a working button.
- A toast closed after 5.1 s although `duration` was 40.
- A `Store.Memory` value set in `app.js` fires `Changed` in the window.
- `ctx.FocusChanged` exists in a window and can be connected. It never fired in the sandbox, whose window has no focus to gain.
  **Two windows were not tested**: the sandboxed copy didn't open a second one. This needs a check by hand.
- The readers of `lib/updates.js` wrote nothing in a local clone. A colleague's commit was marked; the user's own commit and an
  uncommitted skill were not. In a clone that is a subfolder of a larger repository, the user's own commit was marked too: `git log` gives
  paths from the root of the repository, the items have theirs from the folder. Cursor calls the same functions: reported, not fixed here.

## Specification

### Marks (server part)

- One seen record per repository in OpenCode's own storage (`seen/<key>.json`), apart from Cursor's, written under its lock.
- The first look at a repository, a new clone and a switched branch record everything as seen. The user's own commits are recorded as seen.
  So nothing is marked after upgrading from a version without marks. Removing a repository deletes its record.
- Only what OpenCode loads is marked and recorded: skills (with their files), `alwaysApply` rules and commands, ticked or not. An item that
  starts to load later, such as a rule made `alwaysApply`, is new.
- The record doesn't say which kinds it covers. 73 and 75 add that field with the kinds they bring: a record without it covers skills,
  rules and commands, and a kind that it doesn't cover is recorded as seen first. Marks for the files in `<plugin>/opencode/` come with them.
- Local clones: what is committed at `HEAD`, by the same rule. A folder without its own `.git` (no git, or a subfolder of a larger
  repository) has no marks. Git only reads there and never fetches. If git fails, the clone loads as before, without marks.
- A refused update (79-refuse-team-symlinks.md) leaves the record alone; the repaired one is compared with what was last seen.
- Command-line sessions never read `seen/` and never run git.

### State and RPC

- `getState` adds to each item and plugin its `mark` and who changed it last, when, and the commit's subject; to each repository the
  number of new, updated and removed items; and which rows to open.
- `markSeen` takes the commit that the window showed for each repository. One that moved since keeps its marks: the user hasn't seen them.
- `syncNow` answers with the text of what it brought (`noticeMessage`, with what it paused), for updates only, not for a first clone.
  No notice and no revision number is stored: the banner is worked out from the marks.

### Window

- **N** (new) and **M** (updated) at the end of the rows of plugins and items, in the settings page and the panel. **P** (paused) wins. A row
  with a mark and a warning has the letter of the mark, and the text and color of the warning. The tooltip says who changed it.
- The tree opens itself at a marked item, the repository included. A row that the user folded stays folded until something else below it is
  marked, or a marked item becomes paused. What one place showed isn't new in the other. **Mark all seen** folds nothing.
- A banner above the tree in both places while anything is marked or removed, such as "2 new, 1 updated, 1 removed", with
  **Mark all seen**. Removed items have no row, so the banner is where they show.
- One message for each timed or startup sync that brought something, whatever the number of windows and repositories. A sync that the user
  clicked shows none: the tree and its banner are on screen.

## Done when

- The marks and the rule for opening rows are each worked out by one function in `lib/`, with tests; Cursor's tests and live scenarios pass.
- Unit tests cover each rule above, among them: `markSeen` after a newer commit arrived, `markSeen` never changing `accepted/`, nothing
  marked for an agent or a server, a subfolder clone, nothing written in a local clone, one message with several windows, and the choice
  of the window by focus.
- In the real app (`scripts/opencode-live-test.js`): Alice adds a skill and edits another; one message appears and its button opens the
  page, **N** and **M** show with their plugin open, **Mark all seen** clears them, and a paused script stays paused.
- By hand: two real windows, and the message shows once, in the one in use.
- `opencode/README.md` (git now reads local clones), `docs/development.md`, `docs/code-shape.md`, 02-shared-code.md and `AGENTS.md` are updated.
