# 76. OpenCode update marks and notices

Needs 75-opencode-mcp-and-desktop.md first. Numbered 72 until 2026-12-23, then 75 for part of that day.

## Goal

Show OpenCode Desktop users what team repository updates added or changed (reusing `lib/updates.js`), as **New** /
**Updated** badges, an update summary banner with **Mark all seen**, and a deduplicated toast/notification when updates
arrive — without ever accepting paused items by viewing or marking updates seen.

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
  - Tracks added and updated items across skills (including supporting files), `alwaysApply` rules, commands, agents, and
    MCP servers; unsupported items are not surfaced as actionable marks.
  - Uses `updateSeen` under its lock file so multiple open Desktop windows never lose seen state.
- **Marks follow the file that OpenCode runs.** For an agent or a server that is its version in `<plugin>/opencode/`
  (73-convert-to-opencode.md), not Cursor's. Today `updateItems` (`lib/updates.js`) takes the path of the Cursor file, so a change
  made only in `opencode/agents/` or `opencode/mcp.json` would run without a mark, and a change of the Cursor file alone would show
  **Updated** although nothing that runs changed. That last case is 73's "Outdated" state, not a mark. Cursor keeps following its
  own files.
- CLI sessions ignore `seen/` (no update marks or notices in the terminal).

### Server RPC & Desktop UI

- Extend `getState` RPC response with:
  - Per-item and per-plugin `mark` (`"new"` | `"updated"` | `null`) and last-change summary (author, date, commit subject
    from `lib/updates.js`).
  - Unread `notice` summary (`noticeMessage` + count of newly paused items, if any) and a monotonically increasing
    `noticeRevision`.
- Add `markSeen` RPC method (`{ repoKey?, ids? }` — omitting arguments marks all unread updates as seen).
- In `opencode/gui/init.js`:
  - Show **New** and **Updated** as the coloured letter at the end of the rows of 72-opencode-tree-view.md, on plugins and
    items, in the settings page and the side panel (**P** wins, matching Cursor's rule in `60-review-executable-updates.md`).
  - Show an update summary banner above the tree, in the settings page and the side panel, when unread updates exist,
    with a **Mark all seen** button.
  - **Multi-window toast coordination**: track the last toasted `noticeRevision` in shared `Store` (or show the toast only
    in the window that initiated the sync / the currently focused window, verified against the Desktop multi-window model
    from the pre-plan probe) so opening N projects never fires N duplicate toasts/notifications. Use `Toast.Info` (or
    `Notifications.Notify` when unfocused) with an action opening the Team Plugins settings page.
  - Use RPC `events` (if supported by the pre-plan probe) to push state/notice updates to the settings page instead of
    relying solely on timer polling.
- **Security invariant**: looking at an update summary, inspecting a diff, or clicking **Mark all seen** never accepts any
  paused MCP server or script.

## Done when

- Unit tests cover a change only in `opencode/agents/`, only in `opencode/mcp.json` and only in the Cursor file, seen baselining,
  marks on added/updated items (including skill files), own-commit skipping, cross-window `seen/` updates, `markSeen` RPC,
  multi-window toast deduplication, and the invariant that `markSeen` never modifies `accepted/<hash>.json`.
- Verified live in OpenCode Desktop on macOS against `scripts/make-test-repo.js`: push a commit by another author (e.g.
  Alice) adding a skill and editing an existing one, confirm a single toast/banner and **New** / **Updated** badges appear,
  click **Mark all seen**, and confirm badges clear while any paused item remains paused.
- `opencode/README.md`, `docs/development.md`, and `AGENTS.md` updated.
