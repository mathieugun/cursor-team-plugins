# @mathieugun/opencode-team-plugins

Keeps a team's Cursor plugins (skills, `alwaysApply: true` rules, commands, agents and
MCP servers) in sync with team Git repositories
inside OpenCode. Plain CommonJS, zero dependencies.

## Install

From npm:

```bash
opencode plugin add @mathieugun/opencode-team-plugins
```

To update it, run `opencode plugin update`, then `opencode service restart`, and restart OpenCode Desktop.

Without npm, unpack the tarball of a [release](https://github.com/mathieugun/cursor-team-plugins/releases)
(`opencode-team-plugins-<version>.tgz`) into the plugins folder. `opencode plugin add` doesn't take a tarball.

```bash
mkdir -p ~/.config/opencode/plugins/team-plugins
tar xzf opencode-team-plugins-<version>.tgz -C ~/.config/opencode/plugins/team-plugins --strip-components 1
```

To update an unpacked copy, replace its files, then restart both as above.

The background server keeps running when you quit OpenCode Desktop, with the old version in memory: that is why it is restarted too.
The restart interrupts chats that are still working.

**Install it one way only.** With both, OpenCode uses the unpacked copy and the npm one fails with `Duplicate plugin ID:
team-plugins`. Before you install from npm, delete `~/.config/opencode/plugins/team-plugins`: your repositories and what you ticked are
kept, as they are stored elsewhere.

> **Approval note:** OpenCode loads the server plugin immediately on install, while OpenCode Desktop prompts for
> approval for the `./gui-experimental` desktop extension. All mutable state lives outside the plugin folder, so syncs
> never trigger re-approval (only plugin upgrades do).

## Desktop vs CLI

- **OpenCode Desktop** is the only place to add/remove repositories and local clones, choose the update interval, trigger syncs, tick/untick plugins or items,
  inspect diffs for paused scripts, agents and MCP servers, and accept them: see **The tree** below.
- **OpenCode CLI** only reads the active setup from `resolved.json`, the snapshots and your local clones at startup. It never
  runs git, syncs, locks, or pause calculations. Changes made in Desktop take effect on the next CLI start, and an edit in a
  local clone at the next start too.
- **A repository whose files can't be read** is skipped and the others load. Desktop shows it in the settings page. OpenCode
  has no place for a plugin's message in a CLI session: look in `load-errors.log`, in the storage folder below.
- **Per-project collisions:** OpenCode built-ins and personal/project items (`.opencode`, `.claude`, `.agents`,
  `opencode.json`/`opencode.jsonc`, global config, managed config) always win over team plugin items. A CLI session may
  skip an item shown active in Desktop if that project defines a local item with the same name. Between two selected
  team items of the same kind and name, deterministic order wins (repository order, then plugin name, then item ID).

## The tree

![Team Plugins beside a chat](https://raw.githubusercontent.com/mathieugun/cursor-team-plugins/main/docs/media/opencode-panel.png)

**Settings → Team Plugins** (command **Open Team Plugins settings**) and a panel beside a chat (**Open as panel**, or the command
**Open Team Plugins panel**) show the same tree: repositories, their plugins, and the items of each. The panel needs an open session.

- **A plugin's checkbox** is ticked when you chose the whole plugin: its future items come on by themselves. A dash means that
  you left some items out, or ticked items one by one; its tooltip says whether new items will come on. Click a dash to choose the
  whole plugin.
- **P**, in blue: an update changed a script, an agent or an MCP server, which is paused. **Show changes** and **Accept**
  are on its row.
- **N** (new, green) and **M** (updated, yellow): what others added or changed since you last looked, ticked or not, their name in the color of the letter. The tooltip says who and when. The
  line above the tree counts them, with what was removed, and **Mark all seen** clears them. It accepts nothing that is paused. When
  a plugin has something paused, its row shows **P** instead. Your own commits aren't marked, nor is what is there when you add a repository.
- When an update comes by itself, a message says what changed, in the window you used last. It stays until you close it or the next one
  comes.
- **Faint rows** aren't loaded in OpenCode. The tooltip says why. One has a checkbox while an earlier version of it still runs, as when
  a teammate disabled an agent and you haven't accepted that yet: untick it to stop that version. You can tick it again once the
  repository has a version that loads.
- A row also says when what you ticked isn't what runs: not published yet, not loaded in this project, or refused by OpenCode. An
  item that OpenCode refuses probably has to be corrected in the repository; **Sync now** gives it once more, automatic syncs don't.
- Click a marked item to see what changed since you last looked: every changed file of a skill, or the whole text of a new one. The item then
  counts as seen. Its **Show last change** button keeps the last change within reach. Click any other item to read its file, also
  one that OpenCode can't load. Files open for reading only.
- The tree opens by itself at an item that needs attention (paused, new, updated, or with a warning). Fold it, and it stays folded until another does.
- **Sync** and **Remove** show when the pointer is on a repository, and in its right-click menu. A local clone has **Remove** only.
- A repository's row says whether it is up to date, offline or in error, and when it was last synced. While its clone isn't on the
  branch that you want (the one in the settings, else the server's default), it names both, as in `main (topic requested)`.
- **Update interval**, above the tree in the settings page (the panel doesn't have it): how often repositories are synced while OpenCode Desktop runs, from 5 minutes to a week, or
  off. A shorter or longer interval takes effect within 5 minutes; off takes effect at once.
- **Keyboard**: Up and Down move between rows, Left and Right fold them, Tab goes to the checkbox and the buttons of a row, and
  Space presses them.

## Configuration

Config lives at `$XDG_CONFIG_HOME/opencode/team-plugins.json` (default `~/.config/opencode/team-plugins.json`,
overridable via `OPENCODE_TEAM_PLUGINS_CONFIG`):

```json
{
  "repositories": [
    "https://github.com/org/team-plugins.git",
    { "url": "git@github.com:org/team-plugins.git", "branch": "main" }
  ],
  "localRepositories": ["/Users/me/work/team-plugins"],
  "updateIntervalMinutes": 60,
  "enabled": [],
  "excluded": []
}
```

Runtime storage lives at `$XDG_DATA_HOME/opencode/team-plugins/` (default `~/.local/share/opencode/team-plugins/`,
overridable via `OPENCODE_TEAM_PLUGINS_DATA`): `repos/`, `snapshots/`, `resolved.json`, `locks/`, `state/`, `accepted/`,
`code-cache/`, `incoming/`, `seen/`, `repo-names.json`, `user-folders.json`, and `load-errors.log`.

Each update of a repository gets a new folder under `snapshots/`, so an open chat keeps the files it started with. A replaced
one is deleted after 7 days, except the latest. After an update, start a new chat (Desktop) or a new session (CLI).

OpenCode asks nothing about these folders by default. If your own `opencode.json` asks about folders outside the project, it
would ask again after each update; allow the snapshots once instead, with the full path of your storage folder:

```json
{ "permission": { "external_directory": { "*": "ask", "/Users/me/.local/share/opencode/team-plugins/snapshots/*": "allow" } } }
```

If `team-plugins.json` can't be used, the plugins loaded last stay active, no repository is synced, and the tree's place shows
the config path and what to correct. **Add repository**, **Remove**, the checkboxes and the interval are blocked until the file is
fixed. OpenCode Desktop then syncs at once. The file can't be used when:

- it isn't valid JSON (the message gives the line and column);
- a setting has the wrong type, such as a text in place of the `excluded` list, or a list has an empty or unusable entry (the
  message names it, as in `excluded[2]`). A setting you leave out has its default;
- a repository's URL holds a user name or a password, such as `https://name:token@host/path`. Remove the part before the `@`, and
  let a [Git credential helper](https://git-scm.com/doc/credential-helpers) keep the password. The next sync also removes it from
  the clone. **Add repository** refuses such a URL, also one with a user name alone (Azure DevOps and Bitbucket offer these): the
  URL works without that part. SSH URLs such as `git@host:org/repo.git` are fine;
- the file, or a folder above it, is a symbolic link to something that isn't there.

The file can be a symbolic link, for example to a folder where you keep all your settings: changes made in Desktop are saved in the
file it leads to.

Removing a repository deletes its clone and snapshots immediately while keeping its `enabled`/`excluded`
IDs in `team-plugins.json`.

## Local clones

**Add local clone** asks for a folder that holds a clone of a team repository (or any folder laid out like one): its plugins
are used from there, where you edit them. `localRepositories` in `team-plugins.json` lists these folders, as absolute paths.

- A local clone replaces the configured repository of the same name (its row says "replaced by your local clone").
- The folder is yours: the plugin never syncs it, or writes or deletes a file there. **Remove** only forgets the path.
- OpenCode Desktop reads its git history to mark what you pulled from others (**N** and **M**). What you haven't committed has no
  mark. Switching to another branch there marks the differences too. There are no marks without git, or when the folder is only a part of a larger repository. Command-line sessions never run git.
- **Its scripts are never paused**: what is in the folder is what runs.
- An edit is loaded by the open sessions of OpenCode Desktop without a sync. If that doesn't happen, **Sync now** looks again.
- A symbolic link in one of its plugins fails the whole clone: replace it with an ordinary file. The links that Python makes in
  an environment named `.venv` or `venv` are fine, and a folder that you have no access to is skipped.
- A clone must not be inside the storage folder below. If one is, all updates stop, and the plugins loaded last stay active,
  until you move it (removing its line isn't enough, as the next cleanup would delete it).
- OpenCode reads the files of the clone, outside your project. If your own `opencode.json` asks about folders outside the
  project, allow the clone as you would the snapshots (below), for example `"/Users/me/work/team-plugins/*": "allow"`.

## What loads

Nothing is translated from Cursor's syntax to OpenCode's, and nothing is written to the repository.

| Cursor item | Loaded? | Notes |
| --- | --- | --- |
| Skill (`skills/<name>/SKILL.md` or declared `skills`) | Yes | Registered from the snapshot with frontmatter-stripped body; supporting files preserved minus paused scripts. |
| Rule with `alwaysApply: true` | Yes | Injected as `{ type: "text", text }` via the session context hook; updates apply on the next turn. |
| Other rules (`globs`, `description`-only, manual) | No | Shown as a faint row. |
| Command (`commands/*.md\|mdc\|markdown\|txt`) | Yes | Expands `$ARGUMENTS` and `$1..$N` (single-pass); appends args when no placeholder is present. Quotes group words; a backslash is kept, as in `C:\docs\a.md`, except before a quote or a space (`my\ file`). `` !`cmd` `` stays literal and is never executed. |
| Agent (`agents/*.md\|mdc\|markdown`) | With an OpenCode version | See **Agents** below. Without one it is a faint row, "not converted". |
| MCP servers (`.mcp.json` / `mcp.json`) | With an OpenCode version | See **MCP servers** below. Without one it is a faint row, "not converted". |
| Hooks & `plugin.json`-declared `commands`/`agents`/`mcpServers` | No | Shown as a faint row. |

## Agents

Cursor's agent files don't work in OpenCode. A plugin's `opencode/agents/` folder holds an OpenCode version of each, at the
same path as under `agents/`. In Cursor, **Team Plugins: Convert to OpenCode** writes them; you review, edit and commit them.
The plugin uses them as they are:

- A version whose Cursor file changed since it was made is still used, and its row says "outdated".
- An invalid one isn't loaded, nor an executable file, one whose name or folder has other capitals than its Cursor agent's, or one with `disabled: true`. The row says why, as it does for a version whose Cursor agent
  is gone.
- An agent of yours, of the project or of OpenCode with the same name wins: the team's is left out.
- Your own settings come first and the agent's permissions after them, as for an agent file of yours: a team agent that may
  not run commands stays so, even if you allow them everywhere.
- A team agent may read the folders that team plugins are used from without a question, unless it or your settings deny them.

## MCP servers

OpenCode runs a team server from its OpenCode version: its entry in the plugin's `opencode/mcp.json`, which **Team Plugins:
Convert to OpenCode** writes in Cursor. You review, edit and commit it. As for agents, an outdated version is still used,
and an invalid one, one with `disabled: true` or one whose Cursor server is gone isn't loaded; its row says why.

- **Variables** are filled in when a project loads the server, and are never written to a file: `${env:NAME}`, `${NAME}`,
  `${NAME:-default}` (the default when `NAME` is unset or empty), `${CURSOR_PLUGIN_ROOT}` (the plugin's folder), `${userHome}`,
  `${workspaceFolder}`, `${workspaceFolderBasename}`, `${pathSeparator}` and `${/}`. They work in the command, `cwd`, the
  address and the values of `environment` and `headers`.
- **Environment variables are those of OpenCode's process**, which in Desktop isn't your terminal's shell: a variable or a
  `PATH` entry set only in a shell profile may be missing there. A ticked server's row warns when a variable that it names
  isn't set.
- **Put secrets in `environment` or `headers` only**: OpenCode writes the command line of a server that fails to start to
  its log.
- A server of yours or of the project with the same name wins, also a disabled one. Between two team servers of one name,
  the first in order is loaded.
- **An update restarts** the servers that run from the plugin's folder (`${CURSOR_PLUGIN_ROOT}`), as each update gets a new
  folder, and those whose entry changed. A plugin that you ticked and that the team removes from the marketplace, adds back or
  renames there also gives a new folder. A restart stops what the server is doing. When an automatic update would restart or
  stop a server that is connected, it waits: a message asks, with **Update now**, and the repository's row says
  "Update available". **Sync now** installs it too.
- A change of the server's default branch, or going back to it by editing the settings by hand, waits in the same way. A branch
  that you name in the settings is loaded without a question.
- `timeout` is an object of whole milliseconds, such as `{ "startup": 5000 }`. OpenCode refuses a number alone, so such an entry is invalid.
- A server should keep its data outside the plugin's folder, which is replaced at each update.
- In a local clone, editing a script doesn't restart the server that runs it: it runs the old code until it restarts.

## Pausing

When an update changes or adds a script (by extension or executable bit) from another author, that script is paused:

- Changed scripts keep their last accepted version in the snapshot (never exposing the unaccepted `HEAD` script).
- Newly added scripts are omitted from the snapshot until accepted.
- Text edits (skills, rules, commands) update normally even while something is paused.
- Inspect changes with **Show changes** (native diff viewer) and approve with **Accept**.
- Your own commits (matching Git author email) are trusted automatically, and so are edits you make by hand in a clone
  under `repos/`.

An agent is paused the same way, when an update changes anything in its OpenCode file, its instructions included, or brings a new
agent into a plugin that you had ticked. Until you accept it, the version you had keeps running; a new agent isn't loaded. A version
that you accepted before, and that comes back with a revert or on another branch, waits again, and so does an agent that was
deleted and comes back.

An MCP server is paused the same way, when an update changes anything in its entry of `opencode/mcp.json` or adds a server
to a plugin that you had ticked. A paused server doesn't run at all, also not in its version from before. **Show changes**
shows its entry only.

**Accept** takes what **Show changes** showed: if another update arrived meanwhile, look again.

## When a repository can't be read

Its row shows the error, and the version it last loaded stays active. The other repositories keep syncing. A local clone is
read where it is, so it has no earlier version: nothing of it loads until it can be read again.

A commit with a symbolic link in a plugin is never installed, as in the Cursor extension: a team plugin is made of ordinary
files and folders. Replace the link in the repository. For a file that several skills use, keep it at the root of the plugin
(`scripts/analyze.py`) and refer to it from each skill (`../../scripts/analyze.py`). If the message says that git records
the file as a link, delete it and commit, then add an ordinary file. `node_modules`, `__pycache__`, `.venv`, `venv` and
`.direnv` may hold links: those aren't copied. A Python environment under another name is
refused. Links outside the plugin folders don't matter.

A skill's folder can't have one of those five names: such a skill is an error of its repository too, until the folder is renamed.
