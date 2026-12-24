# @mathieugun/opencode-team-plugins

Keeps a team's Cursor plugins (skills, `alwaysApply: true` rules and commands) in sync with team Git repositories inside
OpenCode. Plain CommonJS, zero dependencies.

## Install

From npm or a packaged tarball (`dist/opencode-team-plugins-<version>.tgz`):

```bash
opencode plugin add @mathieugun/opencode-team-plugins
```

Or unpack the tarball into `~/.config/opencode/plugins/team-plugins/` and enable both exports (`.` and
`./gui-experimental`).

> **Approval note:** OpenCode loads the server plugin immediately on install, while OpenCode Desktop prompts for
> approval for the `./gui-experimental` desktop extension. All mutable state lives outside the plugin folder, so syncs
> never trigger re-approval (only plugin upgrades do).

## Desktop vs CLI

- **OpenCode Desktop** is the only place to add/remove repositories and local clones, choose the update interval, trigger syncs, tick/untick plugins or items,
  inspect diffs for paused scripts, and accept paused scripts: see **The tree** below.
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
- **P**, in the warning color: an update changed a script, which is paused. **Show changes** and **Accept** are on its row.
- **Faint rows** aren't loaded in OpenCode. The tooltip says why.
- A row also says when what you ticked isn't what runs: not published yet, or not loaded in this project.
- The tree opens by itself at an item that needs attention (one in the warning color). Fold it, and it stays folded until another does.
- **Sync** and **Remove** show when the pointer is on a repository, and in its right-click menu. A local clone has **Remove** only.
- A repository's row says whether it is up to date, offline or in error, and when it was last synced.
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
`code-cache/`, `incoming/`, `repo-names.json`, `user-folders.json`, and `load-errors.log`.

Each update of a repository gets a new folder under `snapshots/`, so an open chat keeps the files it started with. A replaced
one is deleted after 7 days, except the latest. After an update, start a new chat (Desktop) or a new session (CLI).

OpenCode asks nothing about these folders by default. If your own `opencode.json` asks about folders outside the project, it
would ask again after each update; allow the snapshots once instead, with the full path of your storage folder:

```json
{ "permission": { "external_directory": { "*": "ask", "/Users/me/.local/share/opencode/team-plugins/snapshots/*": "allow" } } }
```

If `team-plugins.json` contains invalid JSON, the last valid `resolved.json` stays active, the tree's place shows the
place of the error (line and column) and the config path, and config-mutating actions (**Add repository**, **Remove**, checkboxes) are blocked until the file is
fixed. OpenCode Desktop then syncs at once. Removing a repository deletes its clone and snapshots immediately while keeping its `enabled`/`excluded`
IDs in `team-plugins.json`.

## Local clones

**Add local clone** asks for a folder that holds a clone of a team repository (or any folder laid out like one): its plugins
are used from there, where you edit them. `localRepositories` in `team-plugins.json` lists these folders, as absolute paths.

- A local clone replaces the configured repository of the same name (its row says "replaced by your local clone").
- The folder is yours: the plugin never runs git in it, syncs it, or writes or deletes a file there. **Remove** only forgets
  the path.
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
| Agent (`agents/*.md\|mdc\|markdown`) | Not yet | Cursor's agent syntax differs from OpenCode's. Shown as a faint row, "not converted". |
| MCP servers (`.mcp.json` / `mcp.json`) | Not yet | Shown as a faint row. |
| Hooks & `plugin.json`-declared `commands`/`agents`/`mcpServers` | No | Shown as a faint row. |

## Script pausing

When an update changes or adds a script (by extension or executable bit) from another author, that script is paused:

- Changed scripts keep their last accepted version in the snapshot (never exposing the unaccepted `HEAD` script).
- Newly added scripts are omitted from the snapshot until accepted.
- Text edits (skills, rules, commands) update normally even while a script is paused.
- Inspect changes with **Show changes** (native diff viewer) and approve with **Accept**.
- Your own commits (matching Git author email) are trusted automatically, and so are edits you make by hand in a clone
  under `repos/`.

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
