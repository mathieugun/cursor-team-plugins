# 38. Per-project enable and disable

Drafted on 2026-12-01.

## Problem

Today a project can only add plugins or items on top of the user's global default (`teamPlugins.projectPlugins`, via
**Add to this project**). There is no way to disable a globally enabled plugin or single item (skill, rule, command,
agent, MCP server, or hooks) in a specific project where it is not relevant or gets in the way.

## Desired behaviour

### Settings (`.vscode/settings.json`)

Use a symmetric pair of workspace/folder settings as a delta on top of the user's global default (`teamPlugins.enabled`
and `teamPlugins.excluded`):

- `teamPlugins.projectEnabled`: plugins or single items (`<repository>:<plugin>`, `<repository>:<plugin>/skills/...`,
  `/hooks`, etc.) enabled in this project.
- `teamPlugins.projectDisabled`: plugins or single items disabled in this project even if enabled in the global default.
- `teamPlugins.projectPlugins`: deprecated fallback kept for backward compatibility (read alongside `projectEnabled`,
  marked deprecated in `package.json`; UI edits write to `projectEnabled` and clean up matching entries from
  `projectPlugins` when overridden or reset).

Effective selection in a window:
- Start from the global default (`enabled` minus `excluded`).
- Apply project overrides (`projectEnabled` / legacy `projectPlugins` enable; `projectDisabled` disables).
- Whole-plugin and single-item overrides compose cleanly: e.g., a plugin enabled globally with one skill in
  `projectDisabled` stays active as a partial plugin without that skill; a plugin in `projectDisabled` with one skill in
  `projectEnabled` runs only that skill.
- `projectDisabled` does not add entries to `teamPlugins.projectRepositories`.
- Multi-root workspaces read both settings from workspace and folder scopes, just like `projectPlugins` today.
- `normalizeIds` and `followRenames` cover `projectEnabled` and `projectDisabled` alongside `projectPlugins`.

### Tree view and commands

Keep checkboxes simple: **no view scope toggle** (no mode to forget). Checkboxes always edit the global default, and
right-click actions manage per-project overrides:

- **Enable in this project** (replaces **Add to this project**): adds the plugin or item to `projectEnabled` (removing
  it from `projectDisabled` if present) and updates `projectRepositories` as today.
- **Disable in this project**: adds the plugin or item to `projectDisabled` (removing it from `projectEnabled` /
  `projectPlugins` if present).
- **Use default** (replaces **Remove from this project**): removes the plugin or item from `projectEnabled`,
  `projectPlugins` and `projectDisabled` so it falls back to the global default.

Checkbox interaction with project overrides:
- Unticking a project-enabled item also removes it from `projectEnabled` / `projectPlugins` (existing behaviour).
- Ticking a project-disabled item also removes it from `projectDisabled`, so clicking a checkbox always reflects the
  requested state in the current window.

Visual cues in the tree:
- Items enabled by this project keep their project highlight (`teamPlugins.projectItemForeground`) and tooltip
  (`Enabled in this project (.vscode/settings.json)`).
- Items disabled by this project appear unticked with a clear cue (description/tooltip indicating `disabled in this project`
  and a distinct decoration/colour) so it is obvious why a globally enabled item is inactive in this window.

## Out of scope

- A view-level scope toggle (`Default` / `This project`) for checkboxes: adds mode complexity for little gain over the
  context menu.
- Separate personal vs. shared project storage (`workspaceState` or `.cursor/`): `.vscode/settings.json` already serves
  both depending on whether the project commits or gitignores it.
