# 35. Other plugins in Outside team plugins

Raised on 2026-11-30 after noticing that plugins enabled from a Cursor marketplace do not appear in **Outside team
plugins**. Approved design below; see 35-outside-other-plugins.plan.md for the specification and verification.

## Request

**Outside team plugins** (`lib/outside.js`, introduced in 33-also-loaded-by-cursor.md) currently scans only loose
project and personal files (`AGENTS.md` and `.cursor/{rules,skills,commands,agents,mcp.json}`). Other plugins were left
out of that first release, so plugins installed from a Cursor marketplace (including team marketplaces at work) or from
`~/.cursor/plugins/local/` do not show up.

Show plugins from outside Team Plugins in **Outside team plugins**, with their items (rules, skills, commands,
subagents, MCP servers and hooks), click-to-open, and team-plugin name-clash marks so a user can see what else is
providing items alongside their team repositories.

## Findings so far (Cursor 3.32.10)

Code reading of `cursor-agent-host` (`4846.js`, `7943.js`) and `workbench.desktop.main.js`:

- **Marketplace plugins** are extracted to `~/.cursor/plugins/cache/<marketplaceSlug>/<pluginId>/<version>/` and marked
  complete with a `.cache-complete` file.
- **User-local / imported plugins** live under `~/.cursor/plugins/local/<name>/` (dot-prefixed folders skipped).
- **Claude Code plugins** (when third-party plugin import is on) come from `~/.claude/plugins/installed_plugins.json`
  filtered by `enabledPlugins` in `~/.claude/settings.json` and project `.claude/settings*.json`.
- **Disabled marketplace plugins stay on disk.** Cursor gets the enabled marketplace list from its backend
  (`getEffectiveUserPlugins()`, cached only in memory in the workbench's `_replicaCache`), and `vscode.cursor.plugins`
  has no read API. `pruneOldVersions` only removes older versions of plugins that are still enabled; `removeAllVersions`
  is only called by `cursor.unpublishSkill.removePluginCache` (when unpublishing a personal skill). Disabling or
  uninstalling a marketplace plugin does not delete its folder from `~/.cursor/plugins/cache/`, so the cache can hold
  plugins that are no longer active.

## Approved design (2026-11-30)

- **Sources**: include all three external plugin sources under the extension host's home (local and Remote-SSH):
  - User-local plugins: `~/.cursor/plugins/local/<name>/` (direct non-dot subfolders; external symlinks/junctions rejected).
  - Marketplace cache: `~/.cursor/plugins/cache/<marketplaceSlug>/<pluginId>/<version>/` requiring `.cache-complete`.
    When multiple complete versions exist for one `<marketplaceSlug>/<pluginId>`, show only the newest by
    `.cache-complete` mtime (tie-break: version descending) and note older cached versions in the plugin tooltip.
  - Claude Code plugins: `~/.claude/plugins/installed_plugins.json` filtered by `enabledPlugins` from
    `~/.claude/settings.json` and open workspaces' `.claude/settings.json` + `.claude/settings.local.json` (assuming
    Cursor's internal third-party plugin import toggle is on).
- **Tree layout**: one top-level **Other plugins** group after **Personal** (omitted when empty), with caveat note rows
  when cached marketplace plugins or Claude Code plugins are present. Each plugin is a collapsed row (`local`,
  `cached · <marketplaceSlug>`, or `Claude Code`) with flat item rows underneath (rules, skills, commands, subagents,
  MCP servers, and expandable **Hooks** with event children).
- **Catalog reuse & markers**: reuse `lib/catalog.js` via a single-plugin reader supporting declared component paths
  (skills, rules, commands, agents, MCP servers, hooks) while keeping team-plugin `readCatalog` unchanged and keeping
  outside MCP rows free of commands, URLs, arguments, environment, or parser output. Show **Also in enabled team
  plugin** and **Linked to team plugin** marks on item rows.
- **Actions**: open-only (`outsideFile`, no **Share with team...**).
- **Docs**: update `README.md`, `docs/development.md`, `docs/code-shape.md`, and `AGENTS.md`.
