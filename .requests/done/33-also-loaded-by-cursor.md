# 33. Also loaded by Cursor

Raised on 2026-11-29 in a brainstorm. The approved first release is described below. See
33-also-loaded-by-cursor.plan.md for the design, probes and verification.

## Request

Show, in one place, the rules, skills, commands, agents and MCP servers that Cursor loads from outside the team
plugins, with a quick way to open each file. Today the view shows only the team side. Cursor's settings spread the rest
over several pages and don't say where each item comes from, so "why did the agent do that?" has no single answer.

## Brainstorm (2026-11-29)

- **A second view, collapsed by default.** Add it to the `teamPlugins` container in `package.json`, next to
  `teamPlugins.plugins`, with `"visibility": "collapsed"`. That is the Outline/Timeline pattern of the Explorer:
  declared after `teamPlugins.plugins`, so when collapsed it is only a header pinned to the bottom of the side bar, and
  the Plugins tree takes all the height above it. Expanded, it shares the height with the tree, with a sash between
  them. It gets its own header, Refresh action and tree provider. The user can hide it from the container's `…` menu, and
  VS Code remembers whether it is open. Side effect: with two views, the existing tree gets its own "Plugins" header.
- **Name: "Also loaded by Cursor"** (or "Outside team plugins"), not "active". Some items load only on a condition:
  rules with globs or "agent decides", skills the agent picks by description, MCP servers switched on or off in
  Cursor's internal state, which the extension can't read cleanly. Show each item's trigger instead (always, globs,
  on request).
- **Only what the extension doesn't manage.** The team plugins' copies are already in the tree above. List the
  project's `.cursor/`, the personal `~/.cursor/`, plugins from other sources and, if Cursor 3.31 still reads them, the
  Claude-compatible locations (`.claude/skills`, `AGENTS.md`).
- **Grouped by source, then by kind**: Project, Personal (`~/.cursor`), Other plugins. Where an item comes from is
  what explains a surprise.
- **Read-only, apart from Open and Share.** Each item opens its file. **Share into team plugin…** reuses
  `lib/share.js`, which makes the view a way into contributing. No enable or disable toggles: they would mean writing
  to Cursor's state, which is fragile across versions.
- **Name clashes**: mark a project or personal skill (or command, agent, rule, MCP server) that has the same name as an
  enabled team item. Cursor keeps only one of them, silently.
- **Context cost**: `lib/context.js` estimates the team selection. Adding these items gives the total of what is
  loaded, which is the number people want. It could come after the first version.
- **No watcher.** VS Code doesn't ask a collapsed view for its content, so a closed view costs nothing. Build the list
  when the view is first expanded, rebuild it when the view becomes visible again (`onDidChangeVisibility`), and offer
  Refresh in its title bar.
- **Optional, depending on the probe below:** if Cursor reads an item only when the window loads, keep the list taken
  at activation and mark items that changed on disk since then ("reload the window to apply"). That answers "why isn't
  my edited skill picked up?" with no watcher.
- **Existing code to reuse**: `lib/newRepo.js` `scanSource` already reads the project's and `~/.cursor`'s items and
  `mcp.json` for **Create team repository**, through `share.projectItems`.

## First version

Add **Outside team plugins** as a collapsed second view. List supported `.cursor/` files in each open folder and
the applicable personal locations, plus `AGENTS.md` at each workspace root. Click a row to open the file. The
existing **Share with team...** flow copies rules, skills, commands and subagents, enables the copy and offers to
remove the original. MCP and `AGENTS.md` rows can be opened.

Keep linked rows visible and show their team plugin when known. Mark names also found in the effective team
selection. Both markers describe the inventory. Refresh on opening the view or by clicking **Refresh**.

Remote-SSH windows show project files and the remote home's personal skills, subagents and MCP config. A hint
points to a local window for personal commands. User Rules have a hint pointing to Cursor Settings.

The first scan boundary is the workspace root and its `.cursor/` directories. Cursor can also discover rules and
instructions from ancestors and `.cursor/` roots deeper in the workspace. Other plugins, compatibility paths,
Cursor's per-chat precedence and context totals are outside this release.

## Original probe questions

- When Cursor re-reads each kind from disk: on each new chat, through its own watcher, or only at window reload.
  The maintainer's understanding is "only at window reload". That decides the optional "changed since load" mark.
- Which locations it loads: the project's `.cursor/`, `~/.cursor/`, `.claude/skills`, `AGENTS.md` and
  `CLAUDE.md`, nested `.cursor/rules` in subfolders, and where plugins from other sources are installed.
- Which item wins on a name clash between a team plugin and a project or personal item, kind by kind.
- Whether an MCP server's on/off state can be read without depending on Cursor's internal storage.
