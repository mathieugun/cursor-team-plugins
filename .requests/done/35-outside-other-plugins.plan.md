# Plan: 35. Other plugins in Outside team plugins

## Context

- Repository: `cursor-team-plugins` (branch `request/35-outside-other-plugins`)
- Request: 35-outside-other-plugins.md
- Workflow notes: `.claude/implement.md`
- Version: stays `1.0.2` in `package.json` on this branch (bumped to `1.1.0` at release on `main`).
- Files and functions involved:
  - `lib/catalog.js`: `markdownFiles` (L292-325), `skillFolders` (L277-290), `actionFiles` (L327-329), `readChildren` (L335-540), `readCatalog` (L544-717), exports (L719-730). Add and export `readPlugin`.
  - `lib/outside.js`: `KINDS` (L13-19), `scan` (L236-264), `teamKey` (L266-280), `match` (L290-330). Add discovery and row builders for user-local, cached marketplace, and Claude Code plugins; make `match` traverse nested nodes recursively.
  - `extension.js`: `OutsideTree` (`scan` L1809-1834, `getTreeItem` L1860-1886, `fileUri` L1888-1891). Render plugin and hookEvent rows and resolve URIs for outside plugin files locally and over Remote-SSH.
  - `test/catalog.test.js`, `test/outside.test.js`, `test/live/outside.live.js`.
  - Docs: `README.md`, `docs/development.md`, `docs/code-shape.md`, `AGENTS.md`.

## Measured facts (don't measure them again)

Verified on 2026-11-30 against installed Cursor **3.32.24** (`$LOCALAPPDATA/Programs/cursor/resources/app/extensions/cursor-agent-host/dist/{main,3185,4846}.js`, `workbench.desktop.main.js`), Node **24.22.1** runs of `4846.js` modules `72467.Y_` and `72467.wp` on scratch fixtures, and the Linux Cursor server (`0d3b96e4`) on `gnosis`:

1. **Marketplace cache (`~/.cursor/plugins/cache/`)**:
   - `4846.js` module `97659` (`CacheManager`): `<home>/.cursor/plugins/cache/<sanitizedSlug>/<sanitizedPluginId>/<sanitizedVersion>/` with a `.cache-complete` file inside `<version>/`. No on-disk active-version pointer or enabled/disabled file exists.
   - `listEnabledPlugins` (`3185.js`) gets enabled marketplace plugins from Cursor's backend (`getEffectiveUserPlugins()`, in memory). `pruneOldVersions` removes older versions only for plugins still enabled; disabling/uninstalling leaves `<version>/` on disk.
   - When multiple `.cache-complete` versions exist for one plugin, Cursor's fallback (`4846.js` `lZ`) picks the version whose `.cache-complete` has the newest `mtimeMs`.
   - `~/.cursor/plugins/marketplaces/` stores marketplace repo clones and `.comms-plugin-blocks.v1.json` (7-day TTL server security blocks), not enabled/disabled user state.
2. **User-local plugins (`~/.cursor/plugins/local/`)**:
   - `4846.js` `72467.wp` (`loadUserLocalPlugins`): reads direct non-dot subfolders of `<home>/.cursor/plugins/local/`. Symlinks/junctions whose `realpath` resolves outside `local/` are explicitly rejected (`I.z(localRealpath, targetRealpath)`).
   - No disabled list on disk: every valid folder in `local/` loads (gated only by internal `getAllowUserLocalPluginImports`). Accepts `.cursor-plugin/plugin.json`, `.claude-plugin/plugin.json`, root `plugin.json`, or no manifest at all.
3. **Claude Code plugins (`~/.claude/plugins/`)**:
   - `4846.js` `72467` (`k`, `_`, `C`, `f`, `pe`, `de`): reads `<home>/.claude/plugins/installed_plugins.json` expecting `{ plugins: { "<pluginId>": [{ scope, projectPath?, installPath }] } }`.
   - Reads `enabledPlugins` from `<home>/.claude/settings.json` and each open workspace's `<ws>/.claude/settings.json` merged with `<ws>/.claude/settings.local.json` (local overrides project).
   - Multi-root resolution (`pe`): if 0 workspaces, resolve `user` scope where `user.enabledPlugins[id] === true`. If >=1 workspaces, collect `disabled` = any `id` with `enabledPlugins[id] === false` in any workspace; then per workspace, prefer `project` or `local` scope where slash-normalized `projectPath` matches workspace and `ws.enabledPlugins[id] === true`, else fall back to `user` scope where `user.enabledPlugins[id] === true`; dedupe by `pluginId` (first workspace wins) and skip `disabled`.
   - Gated by internal `storageService` key `thirdPartyExtensibilityEnabled` (default `true`, not readable via `vscode.workspace.getConfiguration()`).
4. **Component loader (`72467.Y_`)**:
   - Marketplace (`he`), user-local (`loadUserLocalPlugins`), and Claude Code (`de`) plugins all use the same component/manifest/hooks loader as extension plugins.
   - Verified with Node 24 runs of `72467.Y_` on scratch fixtures:
     - Declared `commands`/`agents` replace defaults: string = recursive directory (`commands`: `.md`/`.mdc`/`.markdown`/`.txt`; `agents`: `.md`/`.mdc`/`.markdown`), array = **files only** (directories in array are skipped).
     - Declared `mcpServers` accepts string (JSON/JSONC file path), inline object (server table), or array of strings/objects, and **merges over** fallback `.mcp.json` + `mcp.json` (`manifestPrecedence: "override"`, manifest wins on duplicate server names).
     - Undeclared `skills` includes root `SKILL.md` in addition to `skills/<name>/SKILL.md`; undeclared `rules/` is recursive over `.md`/`.mdc`/`.markdown`.
5. **Remote-SSH**:
   - Confirmed in `3185.js`, `4846.js`, and on `gnosis` (`~/.cursor-server/bin/linux-x64/0d3b96e4.../extensions/cursor-agent-host/dist/4846.js` and `~/.cursor/plugins/`): `cursor-agent-host` runs on the remote server and reads `~/.cursor/plugins/cache/`, `~/.cursor/plugins/local/`, and `~/.claude/plugins/` under remote `os.homedir()` (same `os.homedir()` our workspace extension sees).
6. **Cross-plugin collisions**:
   - Commands collide by leaf filename (`basename`), subagents by plain agent `name`; MCP servers are namespaced per plugin (`plugin-<plugin>-<server>`) with `streamableHttp` deduped by URL; skills/rules and hooks are not client-deduped across plugins. Name-clash marks remain an inventory hint (matching loose `.cursor/mcp.json` policy).
7. **From `.claude/implement.md` (not re-tested)**:
   - `OutsideTree` opens files with `{ preview: true, preserveFocus: true }` so focus stays in the view.
   - On Windows, `realpathSync.native` returns on-disk drive casing; `canonicalDrive` uppercases the drive letter on `win32`.

## Design

### 1. Single-plugin reader in `lib/catalog.js`

Refactor `lib/catalog.js` to export `readPlugin(dir, { fallbackName = '', includeDeclared = false, budget = null } = {})` while keeping `readCatalog` behavior **100% unchanged** (`includeDeclared: false`, `budget: null`).

- **Budget support**:
  - Add an optional `budget` parameter (`{ left, exhausted }` or `null`) to `markdownFiles` and `skillFolders`.
  - Whenever entering a directory in `markdownFiles` or `skillFolders` (and the default `skills/` / `rules/` / `commands/` / `agents/` folders in `readChildren`), if `budget` is non-null: if `budget.left <= 0`, set `budget.exhausted = true` and return immediately; else decrement `budget.left`.
  - When `budget` is `null` (team plugins via `readCatalog`), no budget check runs.
- **`readPlugin(dir, { fallbackName, includeDeclared, budget })`**:
  - Read `active = manifestOptions(dir)` (checks `.cursor-plugin/plugin.json`, `.claude-plugin/plugin.json`, `plugin.json`).
  - Also read raw `.cursor-plugin/plugin.json` (same as `readCatalog`) as `cursorManifest` (for team plugin compatibility and when a manifest has metadata without passing `manifestFromEntries` strict schema).
  - For metadata when `includeDeclared` is `true`: prefer `active.manifest || cursorManifest`, falling back to `fallbackName` and `path.basename(dir)` for `name`, `displayName`, `version`, `description`.
  - Call `readChildren(pluginName, dir, cursorManifest, active, { includeDeclared, budget })`.
  - Return `{ name, displayName, version, description, dir, children, mcpFiles, warnings, problems, mcpErrors, hasHookConfig, scripts }`.
- **`readChildren(..., { includeDeclared = false, budget = null })`**:
  - **Skills**:
    - Declared (`activeManifest?.skills !== undefined`): existing logic (pass `budget` to `skillFolders`).
    - Undeclared: existing `skills/<name>/SKILL.md` scan (respecting `budget`), PLUS when `includeDeclared` is `true`: if root `path.join(dir, 'SKILL.md')` is a file resolving inside `pluginRoot`, read `fmName = frontmatterField(readText(file), 'name').trim()`, `skillName = fmName || pluginName`, add `itemChild(\`${pluginName}/skills/SKILL.md\`, 'skill', skillName, file)` with `child.root = true` before `markDuplicates`.
  - **Rules**:
    - Declared (`activeManifest?.rules !== undefined`): existing logic (pass `budget` to `markdownFiles`).
    - Undeclared & `!includeDeclared`: exact existing flat `rules/*.{mdc,md}` logic.
    - Undeclared & `includeDeclared`: recursive `markdownFiles(path.join(dir, 'rules'), pluginRoot, /\.(md|mdc|markdown)$/, false, budget)`, sorted by `relPosix`, stem = `path.posix.basename(relFile).replace(/\.(md|mdc|markdown)$/i, '')`, `itemChild(\`${pluginName}/rules/${relFile}\`, 'rule', stem, file)`, then `markDuplicates`.
  - **Commands & Agents**:
    - For `[folder, kind]` of `[['commands', 'command'], ['agents', 'agent']]`:
      - `const declared = includeDeclared ? activeManifest?.[folder] : manifest[folder];`
      - If `declared !== undefined`:
        - If `!includeDeclared`: `continue` (unchanged).
        - If `includeDeclared`:
          - `const seen = new Set();`
          - If `Array.isArray(declared)`: for each `raw` of `declared`, `res = declaredEntryTarget(dir, pluginRoot, raw)`; if `!res.refused && !res.skip && isFile(res.target)`, `relFile = relPosix(dir, res.target)`; if `!seen.has(relFile)` add to `seen` and push `itemChild(\`${pluginName}/${folder}/${relFile}\`, kind, relFile.replace(ACTION_EXTENSIONS[folder], ''), res.target).child`.
          - Else (string): `res = declaredEntryTarget(dir, pluginRoot, declared)`; if `!res.refused && !res.skip && isDir(res.target)`, collect `markdownFiles(res.target, pluginRoot, ACTION_EXTENSIONS[folder], false, budget)` sorted by `relPosix`, push `itemChild(\`${pluginName}/${folder}/${relFile}\`, kind, relPosix(res.target, file).replace(ACTION_EXTENSIONS[folder], ''), file).child`.
      - Else (undeclared): existing `actionFiles(dir, pluginRoot, folder, budget)` logic (sorted by `relPosix`).
  - **MCP servers**:
    - Track `mcpErrors = []` (`{ file, kind: 'read' | 'invalid' }`, no raw error message).
    - Helper `addMcpFile(file, override)` reads `file` (if read throws, records `{ file, kind: 'read' }` in `mcpErrors`; if `parseJsonc` throws, records warning/problems + `{ file, kind: 'invalid' }` in `mcpErrors`), extracts `names = mcpServerNames(obj)`, `table = serverTable(obj) || obj`, and adds to `servers` map (`if (override || !servers.has(n)) servers.set(n, { file, entry: table[n] })`).
    - When `!includeDeclared`: exact existing behavior (`if (manifest.mcpServers === undefined)` read `.mcp.json` then `mcp.json`).
    - When `includeDeclared`:
      1. Read fallback `.mcp.json` then `mcp.json` (`override = false`).
      2. If `activeManifest?.mcpServers !== undefined`: iterate `specs = Array.isArray(activeManifest.mcpServers) ? activeManifest.mcpServers : [activeManifest.mcpServers]`:
         - If `typeof spec === 'string'`: `res = declaredEntryTarget(dir, pluginRoot, spec)`; if `!res.refused && !res.skip && isFile(res.target)` call `addMcpFile(res.target, true)`.
         - Else if `isPlainObject(spec)`: extract `names = mcpServerNames(spec)`, `table = serverTable(spec) || spec`; for each `n` of `names`, `servers.set(n, { file: active.file, entry: table[n] })` (overrides fallback).
      3. Sort server names with `byName` and push `{ id: \`${pluginName}/mcp/${n}\`, kind: 'mcp', name: n, file, description: mcpDescription(entry) }`.
  - **Hooks**: existing `readHooks(dir, active)` (unchanged).

### 2. Plugin discovery & tree model in `lib/outside.js`

Keep `scan(projects, home, remote = false, { maxFolders = MAX_FOLDERS } = {})` signature compatible.

- **Helper `consumeFolder(budget)`**: returns `false` and sets `budget.exhausted = true` if `budget.left <= 0`; else decrements `budget.left` and returns `true`.
- **Helper `isDir(dir)`**: `try { return fs.statSync(dir).isDirectory(); } catch { return false; }`.
- **Helper `normalizeWorkspacePath(p)`**:
  - `const norm = String(p).replace(/\\/g, '/').replace(/\/+$/, '') || '/';`
  - On `win32`, uppercase a leading drive letter (`norm.replace(/^[a-z]:(?=\/|$)/i, (d) => d.toUpperCase())`) so VS Code `fsPath` (`c:\...`) and Claude's `installed_plugins.json` (`C:\...`) match.
- **Source 1: User-local plugins (`localPlugins(home, budget)`)**:
  - `localDir = path.join(home, '.cursor', 'plugins', 'local')`; `localReal = real(localDir)`; if `!localReal || !isDir(localReal)` return `[]`.
  - If `!consumeFolder(budget)` return `[]`.
  - Iterate `entries(localDir)` sorted by `name`:
    - Skip `entry.name.startsWith('.')` and `!entry.isDirectory() && !entry.isSymbolicLink()`.
    - `dir = path.join(localDir, entry.name)`; `dirReal = real(dir)`.
    - Require `dirReal && isDir(dirReal) && insideRealRoot(localReal, dirReal)` (rejects external symlinks/junctions, matching Cursor `72467.wp`).
    - Push `{ origin: 'local', id: idOf('other', 'local', entry.name), dir, fallbackName: entry.name }`.
- **Source 2: Cached marketplace plugins (`marketplacePlugins(home, budget)`)**:
  - `cacheDir = path.join(home, '.cursor', 'plugins', 'cache')`; `cacheReal = real(cacheDir)`; if `!cacheReal || !isDir(cacheReal)` return `[]`.
  - If `!consumeFolder(budget)` return `[]`.
  - Level 1 (`slug` in `entries(cacheDir)` sorted by `name`): skip dot-names; require `slugReal` is a dir inside `cacheReal` and `consumeFolder(budget)`.
  - Level 2 (`pluginId` in `entries(slugDir)` sorted by `name`): skip dot-names; require `pluginIdReal` is a dir inside `cacheReal` and `consumeFolder(budget)`.
  - Level 3 (`version` in `entries(pluginIdDir)` sorted by `name`): skip dot-names; require `verReal` is a dir inside `cacheReal`.
    - Check `marker = path.join(verDir, '.cache-complete')`: require `isFile(marker)`, `markerReal = real(marker)`, `markerReal && insideRealRoot(cacheReal, markerReal)`.
    - Read `mtimeMs = fs.statSync(marker).mtimeMs` (skip on stat error).
    - Collect `{ version: entry.name, dir: verDir, mtimeMs }`.
  - If complete versions exist for `(slug, pluginId)`:
    - Sort by `b.mtimeMs - a.mtimeMs || compare(b.version, a.version)`.
    - Pick `best = complete[0]`, `olderVersions = complete.length - 1`.
    - Push `{ origin: 'marketplace', id: idOf('other', 'marketplace', slug, pluginId), dir: best.dir, fallbackName: pluginId, marketplace: slug, cacheVersion: best.version, olderVersions }`.
- **Source 3: Claude Code plugins (`claudePlugins(home, projects, budget)`)**:
  - Helper `readJsonObject(file)`: `readText(file)` -> `JSON.parse` -> return value if `isObject(v)`, else `null`.
  - `installed = readJsonObject(path.join(home, '.claude', 'plugins', 'installed_plugins.json'))`; if `!isObject(installed?.plugins)` return `[]`.
  - `userSettings = readJsonObject(path.join(home, '.claude', 'settings.json'))`; `userEnabled = isObject(userSettings?.enabledPlugins) ? userSettings.enabledPlugins : {}`.
  - Build unique resolved workspace list from `projects` (deduped by `normalizeWorkspacePath(path.resolve(p.dir))`, preserving order). For each workspace, read `<ws>/.claude/settings.json` then `<ws>/.claude/settings.local.json`, merging `enabledPlugins` (local overrides project).
  - Collect `disabled = new Set()`: any `pluginId` where any workspace has `wsEnabled[pluginId] === false`.
  - Helper `resolveFor(wsNorm, wsEnabled)`:
    - For `[pluginId, list]` of `Object.entries(installed.plugins)`:
      - Skip if `!Array.isArray(list) || list.length === 0`.
      - If `wsNorm !== undefined && Object.hasOwn(wsEnabled, pluginId) && wsEnabled[pluginId] === false`, skip.
      - `let entry = null;`
      - If `wsNorm !== undefined && Object.hasOwn(wsEnabled, pluginId) && wsEnabled[pluginId] === true`:
        - `entry = list.find((e) => isObject(e) && (e.scope === 'project' || e.scope === 'local') && typeof e.projectPath === 'string' && e.projectPath && normalizeWorkspacePath(e.projectPath) === wsNorm) || null;`
      - If `!entry && Object.hasOwn(userEnabled, pluginId) && userEnabled[pluginId] === true`:
        - `entry = list.find((e) => isObject(e) && e.scope === 'user') || null;`
      - If `entry && typeof entry.installPath === 'string' && entry.installPath.trim()`, emit `{ pluginId, installPath: entry.installPath }`.
  - If `workspaces.length === 0`: `resolved = resolveFor(undefined, {})`.
  - Else: iterate `workspaces`, dedupe by `pluginId` (first workspace wins), skipping `disabled.has(pluginId)`.
  - For each `{ pluginId, installPath }`:
    - `dir = path.resolve(installPath)`; skip if `!isDir(dir)` or `!consumeFolder(budget)`.
    - Push `{ origin: 'claude', id: idOf('other', 'claude', pluginId), dir, fallbackName: pluginId }`.
- **Building plugin and item rows (`pluginItemRow`, `buildOtherPlugins`)**:
  - For each discovered candidate, call `readPlugin(candidate.dir, { fallbackName: candidate.fallbackName, includeDeclared: true, budget })`.
  - Convert each `child` of `plugin.children`:
    - `rel = toPosix(path.relative(candidate.dir, child.file))` (plugin-relative path for crisp description).
    - `fullRel = inside(home, child.file) ? toPosix(path.relative(home, child.file)) : child.file` (for tooltip).
    - `physical = real(child.file)`; `linked = Boolean(physical) && canonicalDrive(physical) !== canonicalDrive(child.file)`.
    - `base = { id: idOf(candidate.id, child.kind, rel, child.kind === 'mcp' ? child.name : ''), source: 'other', kind: child.kind, rel, fullRel, file: child.file, physical, linked }` (NO `shareable`, NO `outsideRow`).
    - Per kind:
      - `rule` / `skill`: read `text = readText(child.file)`:
        - `text === null`: `{ ...base, label: child.name, error: 'Could not read file' }`
        - `splitFrontmatter` + `checks.lintFrontmatter`: if invalid/unclosed -> `{ ...base, label: child.name, error: 'Invalid frontmatter' }`
        - else: `{ ...base, label: child.name, key: checks.skillKey(frontmatterField(text, 'name') || child.name), trigger: TRIGGERS[child.context?.apply], globs: child.context?.globs }`
      - `command`: read `text = readText(child.file)`:
        - `text === null`: `{ ...base, label: child.name, error: 'Could not read file' }`
        - `!text.trim()`: skip (`null`)
        - else: `{ ...base, label: child.name, key: commandKey(path.basename(child.file)), trigger: 'Manual' }`
      - `agent`: read `text = readText(child.file)`:
        - `text === null`: `{ ...base, label: child.name, error: 'Could not read file' }`
        - `splitFrontmatter` + `checks.lintFrontmatter`: if invalid/unclosed -> `{ ...base, label: child.name, error: 'Invalid frontmatter' }`
        - `!frontmatter || !body.trim()`: skip (`null`)
        - else: `name = frontmatterField(text, 'name').trim() || agentName(stem(child.file))`, `trigger = metadata.unknown ? undefined : 'On request'`, `{ ...base, label: name, key: checks.skillKey(agentName(name)), trigger }`
      - `mcp`: `{ ...base, label: child.name, key: child.name }` (**NEVER** copy `child.description`, `command`, `url`, `args`, `env`, or raw parser errors!).
      - `hooks`:
        - `count = child.events.length === 1 ? '1 event' : \`${child.events.length} events\``
        - `{ ...base, label: 'Hooks', trigger: count, events: child.events, children: child.events.map((event) => ({ id: idOf(candidate.id, 'hookEvent', rel, event), source: 'other', kind: 'hookEvent', label: event, rel, fullRel, file: child.file, physical, linked })) }` (NO `key`, so no name-clash mark).
  - For each `mcpErr` of `plugin.mcpErrors` (deduped by `file` + `kind`):
    - `rel = toPosix(path.relative(candidate.dir, mcpErr.file))`
    - `fullRel = inside(home, mcpErr.file) ? toPosix(path.relative(home, mcpErr.file)) : mcpErr.file`
    - `msg = mcpErr.kind === 'read' ? 'Could not read MCP configuration' : 'Invalid MCP configuration'`
    - Push `{ id: idOf(candidate.id, 'mcp', rel, msg), source: 'other', kind: 'mcp', label: msg, error: msg, rel, fullRel, file: mcpErr.file, physical: real(mcpErr.file), linked: ... }`.
  - Sort item rows: `KIND_ORDER = { rule: 0, skill: 1, command: 2, agent: 3, mcp: 4, hooks: 5 }`, then `compare(a.rel, b.rel)`, then `compare(a.label, b.label)`.
  - Build plugin node:
    - `version = plugin.version || candidate.cacheVersion || ''`
    - `originLabel = candidate.origin === 'local' ? 'local' : candidate.origin === 'marketplace' ? \`cached · ${candidate.marketplace}\` : 'Claude Code'`
    - `description = [originLabel, version ? \`v${version}\` : '', items.length === 0 ? 'no items' : ''].filter(Boolean).join(' · ')`
    - `displayDir = inside(home, candidate.dir) ? toPosix(path.relative(home, candidate.dir)) : candidate.dir`
    - `header = (candidate.origin === 'marketplace' ? \`${candidate.marketplace}/${candidate.fallbackName}\` : plugin.name) + (version ? \` v${version}\` : '')`
    - `caveat`:
      - `local`: `'User-local plugin.'`
      - `marketplace`: `'Cached marketplace plugin (may be disabled in Cursor).'`
      - `claude`: `'Claude Code plugin (requires third-party plugin import in Cursor).'`
    - `tooltip = [header, candidate.olderVersions > 0 ? \`${candidate.olderVersions} older cached ${candidate.olderVersions === 1 ? 'version' : 'versions'} also on disk\` : '', displayDir, caveat].filter(Boolean).join('\n')`
    - Node: `{ id: candidate.id, kind: 'plugin', origin: candidate.origin, label: plugin.displayName || plugin.name, description, tooltip, dir: candidate.dir, displayDir, children: items }`.
  - Sort plugins: `ORIGIN_ORDER = { local: 0, marketplace: 1, claude: 2 }`, then `compare(a.label.toLowerCase(), b.label.toLowerCase())`, then `compare(a.id, b.id)`.
  - If `plugins.length > 0`:
    - Build notes:
      - If any `origin === 'marketplace'`: `message('marketplaceCache', 'Marketplace plugins stay cached on disk after being disabled.')`
      - If any `origin === 'claude'`: `message('claudeImport', 'Claude Code plugins require third-party plugin import to be enabled in Cursor.')`
    - Group: `{ id: idOf('other'), label: 'Other plugins', children: [...notes, ...plugins] }`.
- **In `scan`**:
  - After building `groups` for `projects` and `personal`, call `other = buildOtherPlugins(projects, home, budget)`.
  - If `other`, set `found = true` and `groups.push(other)`.
- **In `match(groups, catalog, effective, registrations)`**:
  - Replace the 2-level `flatMap` with recursive `collectRows(groups)` returning all nodes where `Boolean(node.file)`.
  - For team `byRealPath`, also allow `child.kind === 'hooks'` (while `byName` only indexes `KINDS` — `rule`, `skill`, `command`, `agent`, `mcp`).
  - Guard `const enabled = row.key !== undefined ? byName.get(idOf(row.kind, row.key)) : undefined;` so `hooks` / `hookEvent` / `AGENTS.md` / error rows never produce false name matches.

### 3. Tree rendering & opening in `extension.js` (`OutsideTree`)

- In `OutsideTree.scan()`:
  - Save `this.remoteUri = remoteUri;` so `fileUri` can map any remote absolute path.
- In `OutsideTree.getTreeItem(node)`:
  - Collapsible state stays `node.children?.length ? node.kind ? states.Collapsed : states.Expanded : states.None` (`Other plugins` expanded; plugin rows and `Hooks` rows collapsed; empty plugin rows and leaf items `None`).
  - Icon stays `if (node.kind) item.iconPath = new vscode.ThemeIcon(TREE_ICONS[node.error ? 'error' : node.kind]);` (`TREE_ICONS` already has `plugin`, `hooks`, `hookEvent`, `skill`, `rule`, `command`, `agent`, `mcp`, `error`).
  - If `!node.file` and `(node.description || node.tooltip)`: set `item.description = node.description; item.tooltip = node.tooltip;` (renders plugin rows cleanly).
  - If `node.file`:
    - `mark = this.marks.get(node.id)`
    - `enabled = mark?.enabled.length ? 'Also in enabled team plugin' : ''`
    - `linked = mark?.linked.length ? 'Linked to team plugin' : ''`
    - For `node.kind === 'hookEvent'`:
      - `item.description = linked`
      - `item.tooltip = [node.fullRel || node.rel, linked && \`${linked}: ${mark.linked.join(', ')}\`].filter(Boolean).join('\n')`
    - Else:
      - `state = node.trigger || (node.error !== node.label ? node.error : '')`
      - `item.description = [state, enabled, linked, node.rel].filter(Boolean).join(' · ')`
      - `item.tooltip = [node.fullRel || node.rel, node.trigger, node.globs?.join(', '), node.error, enabled && \`${enabled}: ${mark.enabled.join(', ')}\`, linked && \`${linked}: ${mark.linked.join(', ')}\`].filter(Boolean).join('\n')`
    - `item.contextValue = node.shareable ? 'outsideShareable' : 'outsideFile';`
    - `item.command = { command: 'teamPlugins.openOutside', title: 'Open file', arguments: [node.id] };`
- In `OutsideTree.fileUri(row)`:
  - If `row.source === 'other'`:
    - `const fileUri = vscode.Uri.file(row.file);`
    - Return `this.remoteUri ? vscode.Uri.from({ scheme: this.remoteUri.scheme, authority: this.remoteUri.authority, path: fileUri.path }) : fileUri;`
  - Else: keep existing `source && vscode.Uri.joinPath(source.uri, ...row.rel.split('/'))`.

## Impact

- `lib/catalog.js` callers (`extension.js`, `lib/repos.js`, `lib/updates.js`, `lib/materialize.js`, `test/catalog.test.js`, `test/make-test-repo.test.js`): all call `readCatalog`, which passes `includeDeclared: false, budget: null`, so their outputs and shapes stay identical.
- `lib/outside.js` callers (`extension.js`, `test/outside.test.js`, `test/live/outside.live.js`):
  - `scan(projects, home, remote, opts)` keeps its exact signature; when `home` has no `.cursor/plugins/{local,cache}` and no `.claude/plugins/installed_plugins.json`, output is identical to before.
  - Existing tests in `test/outside.test.js` and `test/live/outside.live.js` use empty temp `home` folders -> unaffected unless extended.
- `extension.js`: `OutsideTree` already supports `shareWithTeam` only for `outsideShareable`, and `hook.outside()` already snapshots nested `children` recursively. No `package.json` changes needed (`viewItem == outsideShareable` already excludes `outsideFile` and plugin nodes).

## Not handled

- Detecting whether a cached marketplace plugin is currently enabled or disabled in Cursor (`getEffectiveUserPlugins()` is backend/in-memory only; noted in the view and docs).
- Reading Cursor's internal `thirdPartyExtensibilityEnabled` or `getAllowUserLocalPluginImports` toggles (not exposed in `vscode.workspace.getConfiguration()`; noted in the view and docs).
- **Share with team...** on other plugins' items (open-only by design).
- Bundled `scripts/` rows under other plugins, per-chat precedence, context cost totals, and loose `.claude/` files (`.claude/skills`, `CLAUDE.md`).
- Documented in `README.md` and `docs/development.md`.

## Tests

### 1. `test/catalog.test.js` (new cases for `readPlugin`)
- `readPlugin` with `includeDeclared: true` on `.claude-plugin/plugin.json` and root `plugin.json` (and manifestless folder): resolves `name`/`displayName`/`version`/`description` and `fallbackName`.
- Declared `commands` and `agents`: string path scans recursively; array path loads files only (skips directories); outside paths rejected.
- Declared `mcpServers`: string file, array of files/inline objects, inline object (with `file` pointing to manifest), merged over fallback `.mcp.json` + `mcp.json` with manifest overriding duplicate server names; unreadable/invalid JSONC recorded in `mcpErrors` with kind `'read'`/`'invalid'` and no raw error message.
- Undeclared root `SKILL.md` and recursive default `rules/` (`.md`/`.mdc`/`.markdown`) discovered when `includeDeclared: true`, while `readCatalog` (`includeDeclared: false`) keeps flat `rules/` and skips root `SKILL.md` and declared `commands`/`agents`/`mcpServers`.
- `budget` option caps directory traversal and sets `budget.exhausted = true`.

### 2. `test/outside.test.js` (new cases for other plugins)
- **User-local plugins (`~/.cursor/plugins/local/`)**:
  - Loads direct non-dot folders with `.cursor-plugin/plugin.json`, `.claude-plugin/plugin.json`, root `plugin.json`, and manifestless plugins; skips dot-folders (`.hidden`).
  - Rejects symlink/junction pointing outside `local/` (mirrors Cursor `72467.wp`).
  - Lists rules, skills, commands, subagents, MCP servers, and Hooks (with `hookEvent` children), sorted by kind then path; empty plugin shows `no items`; suppresses `No supported files found.` when only other plugins exist.
  - All items have `shareable` undefined (`shareItem(...) === null`).
- **Marketplace cache (`~/.cursor/plugins/cache/<slug>/<pluginId>/<version>/`)**:
  - Requires `.cache-complete`; ignores incomplete version folders without `.cache-complete` and dot-folders.
  - Multiple complete versions for one `<slug>/<pluginId>`: picks newest `.cache-complete` `mtimeMs` (verified using `fs.utimesSync`), sets tooltip with `N older cached version(s) also on disk`, and includes the `Marketplace plugins stay cached on disk after being disabled.` note.
  - Plugin description shows `cached · <slug> · v<version>` (falling back to cache version folder if manifest has no `version`).
- **Claude Code plugins (`~/.claude/plugins/installed_plugins.json`)**:
  - User scope enabled via `~/.claude/settings.json` (`enabledPlugins[id] === true`).
  - Project/local scope enabled via `<ws>/.claude/settings.json` and overridden by `<ws>/.claude/settings.local.json` (matching slash-normalized `projectPath`, including Windows drive-letter case difference).
  - Multi-root: a `false` in any workspace disables the plugin across workspaces; otherwise first matching workspace wins; missing `installPath` or malformed JSON skipped cleanly.
  - Includes the `Claude Code plugins require third-party plugin import to be enabled in Cursor.` note only when Claude plugins are listed.
- **Privacy & secret redaction**:
  - MCP servers in local, marketplace, and Claude plugins (including inline `mcpServers` and invalid JSONC containing a sentinel) NEVER leak `command`, `args`, `url`, `env`, or sentinel text anywhere in `JSON.stringify(scan(...))`.
  - Malformed frontmatter in an outside plugin shows fixed `Invalid frontmatter` without leaking file text.
- **Team-plugin matching (`match`)**:
  - Marks outside plugin rules, skills, commands, subagents, and MCP servers with `enabled: [plugin.name]` when matching the effective team selection (respecting exclusions and project additions).
  - Does NOT name-match `hooks` or `hookEvent` rows (even if a team plugin has hooks enabled); marks `linked: [plugin.name]` when an outside plugin file (or hooks file) is symlinked to a team plugin file or copy.
- **Folder budget**: `maxFolders` caps plugin scanning too and produces the `Stopped after N folders` note.

### 3. `test/live/outside.live.js` (extend existing scenario)
- Seed fixture `home` with:
  - One user-local plugin (`~/.cursor/plugins/local/local-tools/`) containing a skill matching `team-test:review`'s `code-review`, an MCP server with a secret sentinel, and `hooks/hooks.json` with a hook event.
  - One cached marketplace plugin (`~/.cursor/plugins/cache/acme/helper/1.0.0/` with `.cache-complete` and a rule, plus an older `0.9.0` with earlier `.cache-complete` mtime).
  - One Claude Code plugin (`~/.claude/plugins/installed_plugins.json` + `~/.claude/settings.json` pointing to a plugin folder outside `.cursor/plugins/` with a command).
- Verify in the isolated Cursor host:
  - `Other plugins` group appears with both caveat notes and all 3 plugins (only `1.0.0` shown for `helper`, tooltip mentions `1 older cached version also on disk`).
  - Opening a local plugin's hook/skill, marketplace plugin's rule, and Claude plugin's command via `hook.openOutside(...)` opens the exact files.
  - All outside-plugin item rows have `contextValue === 'outsideFile'` (not `outsideShareable`), and no sentinel appears anywhere in `JSON.stringify(hook.outside())` or `hook.logLines()`.
  - Enabling `team-test:review/skills/code-review` updates the local plugin's `code-review` row to include `Also in enabled team plugin` without rescanning (`hook.outside().scans` unchanged).

## Keep in step

- `README.md`: update **Outside team plugins** section to mention other plugins from `~/.cursor/plugins/local/`, cached marketplace plugins (`~/.cursor/plugins/cache/`, noting disabled marketplace plugins stay cached on disk), and enabled Claude Code plugins (`~/.claude/plugins/`, noting third-party plugin import in Cursor), plus open-only behavior and hooks/item listing.
- `docs/development.md`: update **Outside team plugins** subsection with discovery rules for local, marketplace cache (`.cache-complete`, newest-mtime version selection, caveat), Claude Code plugins (`installed_plugins.json` + user/workspace settings resolution), `catalog.readPlugin` declared-path reuse, secret redaction invariant, recursive `match`, Remote-SSH home behavior, and remaining omissions.
- `docs/code-shape.md`: add concise paragraph recording the verified Cursor 3.32.24 findings (marketplace cache layout & stale-after-disable behavior, `local/` external symlink rejection, `72467.Y_` declared `commands`/`agents`/`mcpServers` & merge rules, `installed_plugins.json` + internal `thirdPartyExtensibilityEnabled` gate, cross-plugin collision rules, and Remote-SSH `os.homedir()`).
- `AGENTS.md`: update the `catalog` and `outside` entries in **Layout** (mention `readPlugin`, other plugins from local/cache/Claude) and keep the file under 24,000 bytes.
- `package.json`: no version change on this branch; no new commands/menus/settings needed.

## Commands

- Syntax check: `node --check extension.js`
- Lint: `biome lint --error-on-warnings extension.js lib scripts test`
- Unit tests (targeted): `node --test test/catalog.test.js test/outside.test.js`
- Full unit suite: `node scripts/test.js`
- Python check tests: `python -B scripts/live_check_test.py`
- Both platforms (Windows + Linux `gnosis`): `python -B scripts/live_check.py test --host gnosis`
- Isolated Cursor live tests: `node scripts/live-test.js outside startup contribute create-repo`
- Package VSIX: `node scripts/package.js`

## Hand checks

The isolated scenario (`test/live/outside.live.js`) covers discovery, version picking, caveat notes, secret redaction, team name-clash updates without rescan, and clicking to open local, marketplace, and Claude Code plugin files. Only the visual rendering in a live workbench and real Remote-SSH opening of an outside plugin file need hand checks (requires user's explicit OK before installing the VSIX).

- Setup: package and install VSIX locally and on `gnosis` (with user's OK), back up settings (none changed by this test, so only fixture folders under `<scratchpad>` / temporary fixture plugins in `~/.cursor/plugins/local/` if user approves — or inspect existing cached/local plugins if present; create one temporary fixture plugin `tp-hand-check-local` in local `~/.cursor/plugins/local/` and one in `gnosis` `~/.cursor/plugins/local/`, removed in cleanup).
- Test 1 (Local visual layout & open):
  - Window: any workspace
  1. Expand **Outside team plugins** in the Team Plugins sidebar.
  2. Expand **Other plugins** and expand `tp-hand-check-local` (and any existing marketplace/Claude plugins).
  3. Click a rule/skill row and expand **Hooks** -> click an event row.
  - Expected:
    - 👁 `Other plugins` shows collapsed plugin rows with package icons and origin/version descriptions (`local`, `cached · <slug>`, or `Claude Code`), plus caveat note(s) if cached marketplace or Claude plugins are present.
    - 👁 Clicking an item or hook event opens the file in a preview tab while keeping focus in the sidebar; right-clicking an item under **Other plugins** does **not** show **Share with team...**.
    - 📋 `live_check.py status --since install` shows no extension errors.
- Test 2 (Remote-SSH discovery & open):
  - Window: Remote-SSH window on `gnosis`
  1. Reload the Remote-SSH window (`Ctrl+Shift+P`, `Developer: Reload Window`).
  2. Expand **Outside team plugins** -> **Other plugins** -> `tp-hand-check-local`.
  3. Click the fixture skill row.
  - Expected:
    - 👁 `tp-hand-check-local` from the remote `~/.cursor/plugins/local/` is listed and clicking its skill opens the remote file without error.
    - 📋 `live_check.py --host gnosis status --since install` shows the installed build matches the working tree with no errors.
- Cleanup: remove `tp-hand-check-local` from local and `gnosis` `~/.cursor/plugins/local/` and verify both directories no longer list it.

## Changes after review

- In `lib/catalog.js` `readPlugin(..., { includeDeclared: true })`, when `manifestOptions(dir)` returns no manifest
  (e.g., a minimal `.claude-plugin/plugin.json` or root `plugin.json` with only `name`/`version`) and
  `.cursor-plugin/plugin.json` has no `name`, fall back to reading metadata from `.claude-plugin/plugin.json` or
  root `plugin.json`, enforcing `resolveInside` on manifest reads when `includeDeclared` is true.
- In `lib/outside.js`, MCP error rows under other plugins use `'mcpError'` in `idOf(...)` so an error row cannot
  collide with an MCP server of the same label.
- Code review fixes (2026-11-30): skipped `readScripts` (plugin root and skill `scripts/`) when `includeDeclared` is
  true so large `scripts/node_modules` trees are never traversed synchronously; extracted shared `readCursorManifest` in
  `lib/catalog.js` and `linkInfo` / `classifyText` in `lib/outside.js`; used numeric-aware `compareVersion` for exact
  `.cache-complete` mtime ties; tightened `README.md` **Outside team plugins** prose and rewrapped `AGENTS.md`.

## Verification

- `node --check extension.js`, `biome lint --error-on-warnings extension.js lib scripts test` (79 files), `git diff --check`,
  and `python -B scripts/live_check_test.py` (13/13) all passed.
- `python -B scripts/live_check.py test --host gnosis`: Windows 616 passed / 2 skipped (618 total), Linux (`gnosis`)
  598 passed / 20 skipped (618 total), 0 failures.
- Isolated Cursor 3.32.24 scenarios (`node scripts/live-test.js outside startup contribute create-repo`): 4/4 passed.
- Built `dist/cursor-team-plugins-1.0.2.vsix` and completed hand checks locally and over Remote-SSH (`gnosis`): visual
  layout, icons/descriptions, preview-tab opening with focus preserved, open-only context menu, remote discovery and
  opening, and clean `live_check.py status --since install` logs on both hosts. Both temporary `tp-hand-check-local`
  fixture plugins were removed afterwards.

## Don't

- Never commit, push, merge, tag, or bump `package.json` version.
- Never edit `.requests/35-outside-other-plugins.md` or `.requests/35-outside-other-plugins.plan.md` (owned by coordinator).
- Never run `cursor --install-extension` or launch the user's Cursor (`scripts/live-test.js` is allowed).
- Never add npm dependencies, TypeScript, or a bundler.
- Never leak MCP `command`, `url`, `args`, `env`, or raw parser error strings into `outside.js` tree nodes.
- Never alter `readCatalog`'s behavior for team plugins (`includeDeclared: false`).
- Keep `AGENTS.md` under 24,000 bytes; follow Biome 2.6.9 rules (`--error-on-warnings`, no unused params).
