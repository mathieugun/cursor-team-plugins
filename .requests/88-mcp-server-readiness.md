# 88. Say what a team MCP server is missing

**Status.** Draft, 2026-12-28. Not agreed: the questions at the end are open.

## Problem

A ticked server that misses its token, its file or its program doesn't work, and its row in the Team Plugins view looks like any other.
Cursor reports a server that can't start, but a missing token is often no such failure: the server starts with an empty or a meaningless value.

Example: a teammate joins and ticks `review`. The `tickets` server wants `TICKETS_TOKEN`, which they haven't set. It starts, and every call
fails.

## Measured before writing

Cursor 3.36.4, macOS, 2026-12-28. An editor window of a background copy of the app, signed out, with its own `HOME`, profile and extensions
folder. A probe extension registered a plugin with ten servers.

| In the server's entry | What the server gets |
| --- | --- |
| `envFile: ${userHome}/.cursor/team.env`, the file is there | The value |
| `envFile: ./local.env`, a file in the plugin | Nothing |
| `envFile: ${CURSOR_PLUGIN_ROOT}/local.env` | Nothing |
| `envFile` that names a missing file | Nothing. It starts |
| `env` with `${env:NAME}`, not set | An empty text. It starts |
| `env` with `${NAME}`, not set | The text `${NAME}`. It starts |
| `env` with `${NAME}`, declared in `variables` of `plugin.json` | The text `${NAME}`. It starts |

So `variables`, which an admin fills in Cursor's dashboard for a team marketplace, aren't filled for a plugin that an extension registers
(signed out).

What Cursor records for a server that fails, under `~/.cursor/projects/<workspace>/mcps/plugin-<plugin>-<server>/` and in the session's log
`mcp-server-plugin-<plugin>-<server>.log`:

| Case | Folder | Log |
| --- | --- | --- |
| Works | `tools/` | |
| Program not found | `STATUS.md`: "errored", no reason | `Command "<name>" not found. Install it, or set "command" to its full path.` |
| Ends at its start | `STATUS.md` | Its line on stderr, then `Server exited during startup` |
| Nothing listens at its `url` | Neither `STATUS.md` nor `tools/` | `fetch failed` |

## Already there

- OpenCode: `expandServer` (`opencode/servers.js`) names the variables that aren't set, and request 86 shows a server's state.
- **Create team repository** replaces secrets with `${env:NAME}`.

## Proposed

1. **Check each ticked server before it matters**, in `lib/`, for both extensions: a variable it names that isn't set and that no `envFile`
   gives, an `envFile` that isn't there, a program that isn't on `PATH`. The row gets a warning, and the tooltip names the variable, file or
   program. Never a value.
2. **A variable that only the dashboard fills** gets its own text: set it as a variable of your computer, or install this plugin from the team
   marketplace.
3. The guide says what to do: set the variable, then quit and reopen Cursor.

## Not in this request

- Showing that a server failed while running. It would read Cursor's own files and logs, which are undocumented. Cursor shows it itself.

## To check before the plan

1. That the extension sees the same environment and `PATH` as the server's process.
2. `${env:NAME}` in `url` and `headers`, and `command`.
3. Windows: how a program is found (`.cmd`, `.exe`). A Remote-SSH window.
4. A signed-in account: whether `variables` are then filled.
5. The rewritten Agents Window starts servers in its own process. A forum report (December 2026) says it expands variables differently:
   https://forum.cursor.com/t/project-cursor-mcp-json-fails-to-expand-workspacefolder-when-molten-agents-window-is-enabled-windows/179785

## Questions

1. **A file for tokens?** `envFile: ${userHome}/.cursor/team.env` works, so a team could keep one file per person instead of variables of the
   computer, and authoring could suggest it. But OpenCode has no `envFile`: **Convert to OpenCode** reports it as lost, and the server would
   miss its token there. Taking it in means that the OpenCode plugin reads the file itself. Proposed: not in this request.
2. **OpenCode first or both at once?** Proposed: both, since the check is shared.
