# 89. Use the ticked plugins in the Agents Window too

**Status.** Agreed with the user on 2026-12-28 ("Decided"). No plan yet: "To check before the plan" comes first. This is A of 87-agents-window.md, put on
hold there the same day, in a smaller form: an option that is off by default. Checked in chats the same day ("Measured in chats"): in the rewritten window
everything in `plugins/local` applies, except hooks.

## Why look at it again

87-agents-window.md was written from what the windows load. What the vendor says makes the gap larger (read on 2026-12-28):

- The announcement of Grok Build calls the Agents Window "the primary interface for coding with agents", no longer built on VS Code's
  internals, to be "rolled out more broadly in the coming weeks": https://grok.com/news/cursor-is-now-grok-build
- "Every user has the Agents Window by default", and "both stay supported": the editor isn't going away.
  https://docs.grok.com/build/agents-window/agent/agents-window
- Some accounts were moved to the rewritten window on December 1 with no setting to go back:
  https://forum.cursor.com/t/new-agents-window-forced-on-no-opt-out-no-browser-tools-in-remote-ssh-agent-chats-3-32-24-3-32-25/179807

The warning in the README is right today. For a team whose agents run in that window, it says that the extension isn't for them.

## Problem

Example: a teammate ticks `review` in the editor and starts an agent in the Agents Window. No `code-review` skill, no style rule, no `tickets`
server, and nothing says so there.

## Proposed

1. **A setting, off by default**: use my plugins in the Agents Window too. Whoever leaves it off keeps today's behaviour exactly.
2. **When it is on**, the plugins ticked for all projects are put in `~/.cursor/plugins/local`, and are no longer registered by the extension:
   the editor loads a plugin twice when it gets it both ways. Every window then loads the same folder.
3. **What a project adds** (`projectEnabled`) is still registered by the extension, in editor windows only, when the plugin isn't already in the
   folder.
4. **What a project changes in a plugin that is already in the folder** can't be honoured while the option is on: turning it or one of its items off
   (`projectDisabled`), adding an item to it, or following another branch (`projectRepositories`). It stays as ticked for all projects, and its row
   says so.
5. **Turning it off** removes our folders and registers the plugins again.
6. **Hooks are not promised.** The setting's text and the README say that a plugin's hooks may not run in the Agents Window. A plugin whose hooks guard
   something (block a command, for example) gives no protection there.
7. **Pausing and unsent edits keep their rules.** What is paused never reaches the folder. An agent's edit made there comes back to the
   repository as from a copy today.

The difference with A: only those who choose it lose something, and a plugin that a project adds as a whole still works in the editor.

## What it costs

- It rests on a folder that the vendor documents for testing plugins, "in the editor, the legacy CLI and on self-hosted workers". The Agents
  Window isn't in that list, though both versions loaded it. It can stop without notice.
- Off by default for Enterprise teams (**Allow local plugin imports**): the option must say when nothing was loaded, if that can be seen.
- Updates arrive only while an editor window runs. An Agents Window that has just been started takes a tick or an untick when the first chat is sent, not
  before.
- A second place for copies, in a folder that the user and other tools also use. A name that is taken there is refused, never replaced.
- **The plugins stay when the extension goes.** Today they are registered by each window and are gone when it closes. In the folder they stay active, servers
  included, after the extension is disabled or uninstalled, and nothing updates or pauses them any more. See "Decided", 5.
- **Every plugin in the folder is a copy.** A fully ticked plugin of a local clone or of the drafts is read in place today. With the option on, it runs from a
  copy like the others, so an edit in the clone arrives with the next copy sync.
- **The copies need another layout.** Today each has its own parent folder, with a note and the sync record beside the plugin
  (`filtered/<name>-<hash>/<plugin folder>`). In `plugins/local` each direct subfolder is taken for a plugin, so the note and the record go elsewhere.
- **Outside team plugins** must leave our folders out.

## The other way: the vendor's own import

**Customize > From GitHub Repository** imports a repository with a `.cursor-plugin/marketplace.json`, on an individual plan too
(https://docs.grok.com/build/agents-window/skills). A team repository already has that file. Nothing to build, and it should reach cloud agents. Missing
there: single items, pausing, local edits, a project's choice, and a refresh button (a forum answer names a command).
It wasn't tried with one of our repositories. If it works, the README can name it whatever is decided here.

**From Local Repository** isn't local only: read in the code (3.36.16, `importLocal` in `engine.cjs`), it registers the repository on the account: its
address, the commit, and the names and descriptions of the plugins and their items. No file content was seen in what it sends.

## Measured in chats

2026-12-28, 3.36.16, macOS, signed in, in a separate copy of the app with its own profile. Test plugins in `~/.cursor/plugins/local`, each item answering
with its own code. The transcripts show no file search. The user sent the prompts: these windows take no background input.

| Item | Rewritten Agents Window | Editor |
| --- | --- | --- |
| Skill | Applied | Applied |
| Rule with `alwaysApply` | Applied, in a subagent too | Applied |
| MCP server | Applied | Applied |
| Command, agent | Applied | Not tried |
| Hooks `beforeSubmitPrompt`, `stop` | **Not run** | Run |
| Hook `preToolUse` | **Not run** alone; run by the editor's process when an editor window was open on the same folder | Run |
| Hook `sessionStart` | Not run | Not run either: nothing to conclude |

- The first chat had no editor window open, and none of its hooks ran. In the second one an editor was open on the same folder. The app's code speaks of
  "the window that runs this session's hooks", which fits; why the rewritten window doesn't run them itself wasn't found. Hooks outside a plugin
  (`~/.cursor/hooks.json`) weren't tried.
- **Edits**: a skill and a rule changed while the window was open applied, in their new version, in the next new chat.
- **Ticks and unticks** (a folder added or removed), in the rewritten window:
  - no chat sent since it started: nothing in 41, 26 and 42 seconds, the last time with an editor window open too. In the first of these runs the
    plugin was loaded by the time the first chat used it;
  - after a chat: a new plugin's server started at once, a removed plugin's server stopped, and a server added to a plugin started within 3 seconds.
    A removed skill was "not available" in the next new chat.
  That a chat makes the difference fits every run, but it wasn't read in the code.
- **Built-in Agents Window**: a new plugin's server, and one added to a plugin, each started in 2 seconds. No chat was tried there.

## To check before the plan

1. The import above, with a test repository that has an online address, on a signed-in account.
2. A chat in the built-in Agents Window, hooks included. The rewritten one is done ("Measured in chats").
3. Whether the folder can hold copies kept in step both ways (`lib/materialize.js`) while Cursor scans it. A link from it to our copies isn't
   loaded (measured), so they have to live there.
4. Windows, and a Remote-SSH host: which computer's folder the Agents Window reads.
5. Hooks again, in a later version of the app.
6. Whether the app runs a `vscode:uninstall` script.

## Not in this request

- A view of the plugins inside the Agents Window: it runs no extension of ours.
- Cloud agents: they read the account's plugins, not a folder of this computer.

## Decided

By the user, 2026-12-28:

1. **Worth doing**: nobody in the team runs agents in the Agents Window yet, but the extension should be ready, since the vendor seems about to push the new
   window.
2. **Without hooks**: yes, and the setting's text and the README say so. No mark on the rows of plugins that have hooks.
3. **A project that turns a plugin off** isn't honoured, and the row says so.
4. **The option isn't suggested** by a notification: only the README and the walkthrough name it.
5. **Uninstalling**: the README says to turn the option off first, and an uninstall script (`vscode:uninstall` in `package.json`) removes our folders, if a
   test shows that the app runs it. It keeps a folder that holds an edit not sent yet. An extension that is only disabled can't clean up: the README
   says it.

Already true in the code, so nothing to decide: `teamPlugins.enabled` and `teamPlugins.excluded` have the scope `application`, so every window wants the same
folder; and two plugins with the same folder name already get different ones (`<folder>-<repository>`).
