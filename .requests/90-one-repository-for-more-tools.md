# 90. One team repository for Claude Code and Codex too

**Status.** Draft, 2026-12-28. Not agreed: the questions at the end are open. Takes the top pick of `ideas.md` ("One repository for Cursor and
Claude Code"), whose question was how far the formats match. They match more than expected: measured below.

## Problem

A team that also uses Claude Code or Codex can't add its team repository there as it is, or gets only a part of it without being told.

Example: `/plugin marketplace add` with the team's repository fails in Claude Code: "Marketplace file not found at
`.claude-plugin/marketplace.json`". In Codex it is accepted, the plugin installs, and its MCP servers are missing.

## Measured

macOS, 2026-12-28. Copies of `test/fixtures/team-repo` in throwaway configuration folders. Claude Code 2.1.358, Codex 0.180.0. Installed, not run
in a chat: "yes" means listed as a component of the installed plugin, or present in the installed files for Codex's skills.

| In the repository | Claude Code | Codex |
| --- | --- | --- |
| Only `.cursor-plugin/marketplace.json` (today) | Refused | Accepted |
| The same content in `.claude-plugin/marketplace.json`, with no `owner` | Refused: `owner` is required | Not tried |
| The same content there, with an `owner` | Accepted | Accepted, and this file is the one it reads |
| Skills | Yes | Yes |
| Commands | Yes, listed as skills | Yes, turned into skills at the install |
| Agents | Yes | The file is copied. Whether it is used wasn't seen |
| Rules (`.mdc`) | Not listed | The file is copied. Whether it is used wasn't seen |
| Hooks in Cursor's format | "unknown hook event; entry ignored at runtime" | Not tried |
| Servers in `mcp.json` | No | No |
| Servers in `mcp.json`, named by `"mcpServers": "./mcp.json"` in the plugin's entry | Yes | No |
| Servers in `.mcp.json` | Yes | Yes |
| `teamPresets`, which only we read | Ignored, with a warning of the validator | Accepted |

**So two small things are missing: a second list with an `owner`, and the name `.mcp.json`.** Cursor already reads a plugin's `.mcp.json` before its
`mcp.json` (`docs/code-shape.md`), and so do we (`lib/catalog.js`).

Read, not tried:

- The Grok Build terminal reads `.claude-plugin/marketplace.json` too, from any Git address:
  https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/09-plugins.md
- Cursor's reference also marks `owner` as required in `.cursor-plugin/marketplace.json`. **Create team repository** (`buildRepository`,
  `lib/newRepo.js`) doesn't write one. Our extension and the editor don't mind, but an import into a team marketplace might refuse it (not tried):
  https://docs.grok.com/build/agents-window/reference/plugins
- Variables differ. Claude Code has no `${env:NAME}` in its documentation but `${NAME}`, and `${CLAUDE_PLUGIN_ROOT}` in place of `${CURSOR_PLUGIN_ROOT}`.
  Cursor's reference says that it fills `${CLAUDE_PLUGIN_ROOT}` as well.

## Proposed

1. **A command on a repository: Make available to Claude Code and Codex.** It writes `.claude-plugin/marketplace.json` from
   `.cursor-plugin/marketplace.json`, and an `owner` in both when it is missing (asked once, proposed from the repository's name). The files show under
   **Local changes**, and nothing is pushed.
2. **`.cursor-plugin/marketplace.json` stays the only list that people edit.** When the second file exists, whatever changes the first from the extension
   (new plugin, move, rename) writes the second in the same edit. If someone changed one of them elsewhere, the view and the check before a push
   say that they differ, and the command writes it again. No stored state: the files are compared.
3. **New plugins put their servers in `.mcp.json`.** An existing `mcp.json` isn't renamed unasked: the command offers it, as its servers are missing elsewhere
   without that.
4. **Say what doesn't carry over**, with the message of **Convert to OpenCode** as a model: rules, hooks, and the servers whose variables only Cursor
   fills. Nothing is translated.
5. **Create team repository** writes `owner` from the start, and offers the second list.
6. The README says how a teammate adds the repository in each tool, in a line each.

## Not in this request

- Syncing, ticking, pausing or updating inside those tools: they have their own installer and updates. A teammate there sees whole plugins, and what an
  update changes is not paused by us. The README must say so.
- Translating rules, hooks or variables.
- Reading a repository that has only `.claude-plugin/`, or the Agent Plugins layout (in `ideas.md`).

## To check before the plan

1. In a chat of each tool: a skill, a command, an agent and a server with a variable.
2. `${CLAUDE_PLUGIN_ROOT}` in a server registered by our extension. If it is filled, one spelling works everywhere, and authoring can write it.
   `opencode/servers.js` only knows `CURSOR_PLUGIN_ROOT` and would have to take both.
3. That `.mcp.json` is still read first by the current editor (3.36), and by the Agents Window.
4. The Grok Build terminal, if it may be installed on the Mac for the test.
5. `source` as an object, `metadata.pluginRoot` and a repository that is itself one plugin: Claude Code's rules on paths are stricter (`./` in front, no `..`).
6. Symbolic links: the check of 03-team-repository-symlinks.md covers `.cursor-plugin/marketplace.json`. The second file needs the same.

## Questions

1. **Does someone in your team use Claude Code or Codex?** If nobody does, this is for adoption by other teams, and 88-mcp-server-readiness.md helps yours more.
2. **Rename `mcp.json` in existing repositories?** Proposed: offered by the command, never by itself. The rename makes each of its servers look moved: check first
   that no teammate's server is paused by it.
3. **By default in Create team repository?** Proposed: yes, as a ticked choice. One small file, and it is hard to know later that it is missing.
