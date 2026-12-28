# 87. Team plugins in the Agents Window

**Status.** 2026-12-28: B chosen, as a warning at the top of `README.md`. The walkthrough and the team marketplace advice aren't in
it. A is on hold, and the questions at the end are open for it (89-agents-window-opt-in.md has a smaller form of it).

**Checked again the same day**: the conclusion holds. Corrected: the built-in window does run some extensions that aren't Cursor's, from a list that
ours isn't on; and the rewritten window's code was read. See "Checked again".

## Problem

In Cursor's Agents Window, nothing from Team plugins is there, and nothing says so.

Example: a teammate ticks `review` in the editor, then does their work in the Agents Window. The agent has no `code-review` skill, no
style rule and no `tickets` server. The Team Plugins view still shows them ticked.

Cursor has two Agents Windows: a built-in one (`glass` in the code) and a rewritten one (`molten`, open beta). Neither loads the plugin.
The rewritten one is turned on by account: the signed-in test account got it, with no setting to go back.

## Measured

macOS, 2026-12-28. A copy of the app (installed as `Grok Build.app`) with its own `HOME`, profile and extensions folder, a probe
extension and probe plugins, each with a skill and an MCP server. Three routes: registered by an extension (what Team plugins does), a
real folder in `~/.cursor/plugins/local`, and a `workspaceOpen` hook that returns `pluginPaths`.

| Window | Registered by an extension | `plugins/local` | `workspaceOpen` hook |
| --- | --- | --- | --- |
| Editor (control) | Loaded | Loaded | Loaded |
| Built-in Agents Window, signed out (3.36.4) | Not loaded | Loaded | The hook is read and never run |
| Built-in Agents Window, signed in (3.36.4) | Not loaded | Loaded | Not run |
| Rewritten Agents Window, signed in (3.36.16) | Not loaded | Loaded | Not loaded |

- Both Agents Windows were opened from an editor window where the extension had already registered its plugin, the most favourable case.
- The evidence in the rewritten window is which MCP servers it started and logged (`<user data>/molten/logs/mcp/`), and a count of one
  plugin skill. It doesn't take background clicks, so nothing was read on its screen.
- The reason in each window is under "Checked again".
- A server added to a `plugins/local` plugin: the rewritten window had not started it about three minutes later (the editor did in two
  seconds), and started it after a restart. The built-in window, signed out, started it without a reload. Measured again later the same day: the
  rewritten window does start it, within 3 seconds, once a chat has been sent since the window started (89-agents-window-opt-in.md).
- A link in `plugins/local` that points outside that folder isn't loaded (signed out, built-in window).
- With the same plugin both registered by an extension and in `plugins/local`, the editor loads it twice.

## Checked again

Asked by the user on 2026-12-28: is it true that the Agents Window doesn't support extensions? **As a general sentence, no. For ours, yes.**

**Built-in window (3.36.16, signed out).** Run again with a new probe extension that writes a line each time a window activates it:

| Window | Probe activated | What Cursor's log says of plugins |
| --- | --- | --- |
| Editor (control) | Yes | `2 plugins loaded (1 extension, ...)` |
| Agents Window, opened alone (`--glass`) | No | `1 plugins loaded (0 extension, ...)`: the one of `plugins/local` |
| Agents Window, opened from an editor that had registered its plugin | No | The same |

- It has an extension host, and runs only the extensions of a list in the code (`workbench.glass.main.js`): Cursor's own, Git, themes, the remote ones, the Vim,
  Neovim and Emacs keys, and about 75 language extensions of others (Python, ESLint, rust-analyzer...), the last ones only when language support is on for the
  workspace. Any other is left out before it starts. No setting that adds one was found, and ours isn't in it.
- The names in that file change with each build (`NSp` in 3.36.4 is something else in 3.36.16): search for `"asvetliakov.vscode-neovim"` to find the list.
- A plugin registered by an extension is kept in memory by the window that registered it (`registerExtensionPlugin`,
  `extensions/cursor-agent-exec`). That is why opening the Agents Window from the editor doesn't help.

**Rewritten window (3.36.16).** Its code was read, and it wasn't run again: that needs a signed-in account.

- No extension host was found in its files (`molten/`), and the announcement says that it is no longer built on VS Code's internals:
  https://grok.com/news/cursor-is-now-grok-build
- Its plugin loader (`molten/dist/engine/plugins-loader.cjs`) reads `~/.cursor/plugins/local`, marketplace plugins and Claude Code's. This agrees with the
  measurement above.
- It knows a plugin source named `extension`, and has the text "This plugin is managed by a VS Code extension". Nothing found in it creates such a plugin. It may be
  a leftover shared with the editor, or a sign of what comes: worth looking at again in later versions.

Chats in the rewritten window, the same day: a skill, a rule, a command, an agent and a server from `plugins/local` apply, and the plugin's hooks don't run
unless an editor window is open on the same folder, and then only `preToolUse` did. Details in 89-agents-window-opt-in.md.

Not checked again: the `workspaceOpen` hook in the built-in window, its signed-in row, and the double loading in the editor.

## Said elsewhere

Read on 2026-12-28.

- The documentation says that `plugins/local` loads "in the editor, the legacy CLI (`cursor-agent`), and on self-hosted workers". The
  Agents Window isn't in that list, though both loaded it here: **https://docs.grok.com/build/agents-window/plugins**.
- It sends those who want VS Code extensions to the editor: https://docs.grok.com/build/agents-window/agent/agents-window. Cursor's staff
  said the same on the forum (April 2026), and that the new window aims to avoid VS Code's constraints:
  https://forum.cursor.com/t/extensions-in-agent-window/156603
- The extension API page documents `vscode.cursor.plugins.registerPath`, which doesn't exist (checked again in 3.36.16: extensions get
  `addPlugin` and `removePlugin`), and names no window. Its address has `agents-window` in it, as has all of this documentation: that doesn't mean that the window runs
  extensions: https://docs.grok.com/build/agents-window/extension-api
- Cursor's staff on another kind of extension (source control, August 2026): it works in the editor, there is "no official way" for the Agents Window, and no
  date: https://forum.cursor.com/t/support-extension-contributed-scm-providers-in-the-agents-window/164012
- A forum answer (December 2026) says that the rewritten window loads plugins from a repository-backed team marketplace, not those made
  in the dashboard: https://forum.cursor.com/t/cursor-3-31-3-32-causes-team-plugins-to-not-work/181170
- Accounts moved to the rewritten window by the rollout have no **Agents Window Type** setting:
  https://forum.cursor.com/t/new-agents-window-forced-on-no-opt-out-no-browser-tools-in-remote-ssh-agent-chats-3-32-24-3-32-25/179807
- Enterprise teams have local plugin imports off by default (**Allow local plugin imports**).
- Nothing found, in the documentation, the forum or Reddit, about plugins registered by an extension reaching the rewritten window. Some
  search engines didn't answer.

## Proposed

- **A. Publish to `plugins/local`.** The extension in an editor window writes the ticked plugins there, and registers them no other way.
  Every window loads them today. Updates arrive while an editor window runs; without one, the last version stays.
- **B. Say it.** The README and the walkthrough say that Team plugins works in editor windows only, and that a team working in the Agents
  Window can add the same repository as a Cursor team marketplace (check that this works before writing it). Small, and nothing else
  changes.

Proposed: **B now, A on hold.** A depends on something the documentation doesn't promise, and costs the per-project choice.

### What A costs

- **One choice per computer.** `plugins/local` is read by every window of every project, so a project's own `projectEnabled` and
  `projectDisabled` can't be honoured. This is the largest loss.
- The copies that the agent edits, and their sync back, move to a folder that Cursor scans.
- **Outside team plugins** lists `plugins/local`: ours must be left out.
- A name in `plugins/local` may be taken by a plugin of the user.
- It doesn't work where an Enterprise team hasn't allowed local plugins.
- An update may wait for a restart of the rewritten window.
- Cursor can stop loading it in the Agents Window without breaking anything it documents.

## Not tested

- In a chat: that skills, rules, commands, agents and hooks apply. Only loading, an MCP server and a skill list were measured. A hook
  might run when a chat starts in the rewritten window.
- An edit of a skill or rule being picked up without a restart.
- Windows, and a Remote-SSH host.
- Adding a team repository as a Cursor team marketplace.

## Questions

1. Does your team work in the Agents Window?
2. With A, is it acceptable that a project's own choice has no effect?
3. Must plugins keep updating for someone who never opens an editor window? A doesn't do that.

## Probing again

A copy of the app on macOS shares the updater of the installed one: on 2026-12-28 the test copy downloaded an update and installed it over
`/Applications/Grok Build.app` when it quit (3.36.4 to 3.36.16). Set `update.mode` to `none` in the test profile's settings first.

To open the built-in window in a test: the switch `--glass` on a first launch, or the command `cursor.openOrFocusGlassWindow` from an extension. `--glass` given to a copy
that already runs opened nothing.
