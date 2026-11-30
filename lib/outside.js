'use strict';

const fs = require('fs');
const path = require('path');
const checks = require('./checks');
const { inside, readPlugin } = require('./catalog');
const { frontmatterField } = require('./frontmatter');
const { itemContext } = require('./context');

// [kind, folder, label, extension, depth, policy]. `follow`: links are followed wherever they point (Cursor's rule and
// skill loaders); otherwise every folder must resolve inside the source root. `skip`: dot folders and SKIPPED names are
// not entered (Cursor's skill and subagent walker).
const KINDS = [
  ['rule', 'rules', 'Rules', /\.mdc$/, Infinity, { follow: true }],
  ['skill', 'skills', 'Skills', undefined, 10, { follow: true, skip: true }],
  ['command', 'commands', 'Commands', /\.(md|txt)$/, 10, {}],
  ['agent', 'agents', 'Subagents', /\.(md|mdc|markdown)$/i, 10, { skip: true }],
  ['mcp', null, 'MCP servers'],
];
const SKIPPED = new Set(['node_modules', '__pycache__', 'dist', 'build']);
// The scan runs on the extension host: past this many folders it stops and says so.
const MAX_FOLDERS = 2000;
const TRIGGERS = {
  always: 'Always',
  globs: 'Matching files',
  agent: 'Agent decides',
  description: 'Agent decides',
  manual: 'Manual',
  hidden: 'Manual',
};
const toPosix = (p) => p.split(path.sep).join('/');
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const idOf = (...parts) => JSON.stringify(parts);

function real(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function entries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// realpath uses the on-disk spelling, including the drive letter. Keep case in every other component.
const canonicalDrive = (file) => process.platform === 'win32' ? file.replace(/^[a-z]:/i, (drive) => drive.toUpperCase()) : file;

function insideRealRoot(root, file) {
  const base = canonicalDrive(root);
  const target = canonicalDrive(file);
  return target === base || target.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

function linkInfo(file) {
  const physical = real(file);
  return { physical, linked: Boolean(physical) && canonicalDrive(physical) !== canonicalDrive(file) };
}

function fileRow(source, kind, file) {
  const rel = toPosix(path.relative(source.dir, file));
  return { id: idOf(source.id, kind, rel), source: source.id, kind, rel, file, ...linkInfo(file) };
}

const commandKey = (name) => name.replace(/\.(md|txt|mcp)$/i, '').toLowerCase();
const agentName = (name) => name.trim().replace(/[\s_]+/g, '-');
const stem = (file) => path.basename(file, path.extname(file));

function classifyMeta(row, kind, meta, { label, shareFields = {}, keyOf, contextOf, agentFallback }) {
  if (meta.unreadable) {
    return { ...row, label, error: 'Could not read file' };
  }
  if (kind === 'command') {
    return meta.hasContent ? { ...row, label, ...shareFields, key: keyOf(), trigger: 'Manual' } : null;
  }
  if (meta.frontmatterInvalid) {
    return { ...row, label, error: 'Invalid frontmatter' };
  }
  if (kind === 'agent') {
    if (!meta.hasFrontmatter || !meta.hasBody) {
      return null;
    }
    const name = meta.name.trim() || agentName(agentFallback);
    const trigger = meta.frontmatterUnknown ? undefined : 'On request';
    return { ...row, ...shareFields, label: name, key: checks.skillKey(agentName(name)), trigger };
  }
  const context = contextOf();
  return { ...row, label, ...shareFields, key: keyOf(), trigger: TRIGGERS[context?.apply], globs: context?.globs };
}

function itemRow(source, kind, file, label, shareable) {
  const row = fileRow(source, kind, file);
  const shareFields = shareable ? { shareable, outsideRow: row.id } : {};
  const text = readText(file);
  const parsed = text === null ? null : checks.parseItemFrontmatter(text);
  const meta = checks.itemMeta(text, parsed);
  return classifyMeta(row, kind, meta, {
    label,
    shareFields,
    agentFallback: label,
    keyOf: () => (kind === 'command' ? label.toLowerCase() : checks.skillKey(label)),
    contextOf: () => itemContext(kind, text, parsed),
  });
}

// Follow directory aliases on this branch only (ancestors stop cycles). `walker.root` is null for a kind whose links
// are followed anywhere; `walker.budget` counts the folders left for the whole scan.
function walk(dir, walker, depth, add, ancestors = new Set()) {
  const physical = real(dir);
  if (!physical || ancestors.has(physical) || (walker.root && !insideRealRoot(walker.root, physical))) {
    return;
  }
  if (walker.budget.left <= 0) {
    walker.budget.exhausted = true;
    return;
  }
  walker.budget.left--;
  if (walker.kind === 'skill') {
    const entry = path.join(dir, 'SKILL.md');
    if (isFile(entry)) {
      add(entry, path.basename(dir), ancestors.size > 0);
    }
  }
  ancestors.add(physical);
  for (const entry of entries(dir)) {
    const file = path.join(dir, entry.name);
    if (walker.extension?.test(entry.name) && (entry.isFile() || (entry.isSymbolicLink() && isFile(file)))) {
      add(file, stem(file), true);
    } else if (depth > 0 && (entry.isDirectory() || entry.isSymbolicLink())) {
      if (!(walker.skip && (entry.name.startsWith('.') || SKIPPED.has(entry.name)))) {
        walk(file, walker, depth - 1, add, ancestors);
      }
    }
  }
  ancestors.delete(physical);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mcpRows(source, file) {
  const row = fileRow(source, 'mcp', file);
  const error = (message) => ({ ...row, label: message, error: message });
  const text = readText(file);
  if (text === null) {
    return [error('Could not read MCP configuration')];
  }
  let table;
  try {
    table = checks.parseJsonc(text)?.mcpServers;
  } catch {
    return [error('Invalid MCP configuration')];
  }
  if (!isObject(table)) {
    return [error('Invalid MCP configuration')];
  }
  const rows = [];
  let invalid = false;
  for (const [key, entry] of Object.entries(table)) {
    const endpoint = isObject(entry) && (entry.command || entry.url);
    if (typeof endpoint === 'string' && endpoint.trim()) {
      rows.push({ ...row, id: idOf(source.id, 'mcp', row.rel, key), key, label: key });
    } else {
      invalid = true;
    }
  }
  if (invalid) {
    rows.push(error('Invalid MCP configuration'));
  }
  return rows;
}

function sourceKinds(source, multiRoot, remote, budget) {
  const root = real(source.dir);
  if (!root) {
    return [];
  }
  const cursor = path.join(source.dir, '.cursor');
  const kinds = [];
  for (const [kind, folder, label, extension, depth, policy] of KINDS) {
    const rows = [];
    let note = null;
    if (kind === 'rule' && !source.personal) {
      const file = path.join(source.dir, 'AGENTS.md');
      if (isFile(file)) {
        const row = { ...fileRow(source, kind, file), label: 'AGENTS.md', trigger: 'Always' };
        rows.push(readText(file) === null ? { ...row, trigger: undefined, error: 'Could not read file' } : row);
      }
    }
    if (!(source.personal && (kind === 'rule' || (remote && kind === 'command')))) {
      if (kind === 'mcp') {
        const file = path.join(cursor, 'mcp.json');
        if (isFile(file)) {
          rows.push(...mcpRows(source, file));
        }
      } else {
        const base = path.join(cursor, folder);
        const realBase = real(base);
        if (realBase && !policy.follow && !insideRealRoot(root, realBase)) {
          note = { id: idOf(source.id, kind, 'outside'), label: `.cursor/${folder} links outside this folder: not listed.` };
        }
        const walker = { root: policy.follow ? null : root, kind, extension, skip: policy.skip, budget };
        walk(base, walker, depth, (file, name, shareable) => {
          const key = kind === 'command'
            ? (multiRoot && !source.personal ? `${source.name}/` : '') + toPosix(path.relative(base, file)).replace(extension, '')
            : name;
          const row = itemRow(source, kind, file, key, shareable);
          if (row) {
            rows.push(row);
          }
        });
      }
    }
    if (rows.length > 0 || note) {
      rows.sort((a, b) => compare(a.rel, b.rel) || compare(a.key ?? '', b.key ?? ''));
      kinds.push({ id: idOf(source.id, kind), label, kind, children: note ? [note, ...rows] : rows });
    }
  }
  return kinds;
}

const message = (id, label) => ({ id, label });

const KIND_ORDER = { rule: 0, skill: 1, command: 2, agent: 3, mcp: 4, hooks: 5 };
const ORIGIN_ORDER = { local: 0, marketplace: 1, claude: 2 };

function consumeFolder(budget) {
  if (budget.left <= 0) {
    budget.exhausted = true;
    return false;
  }
  budget.left--;
  return true;
}

function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function normalizeWorkspacePath(p) {
  const norm = String(p).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  return process.platform === 'win32' ? norm.replace(/^[a-z]:(?=\/|$)/i, (d) => d.toUpperCase()) : norm;
}

function readJsonObject(file) {
  const text = readText(file);
  if (text === null) {
    return null;
  }
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function compareVersion(a, b) {
  const pa = String(a).split(/(\d+)/);
  const pb = String(b).split(/(\d+)/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const sa = pa[i] ?? '';
    const sb = pb[i] ?? '';
    if (sa === sb) {
      continue;
    }
    if (/^\d+$/.test(sa) && /^\d+$/.test(sb)) {
      const diff = BigInt(sa) - BigInt(sb);
      if (diff !== 0n) {
        return diff < 0n ? -1 : 1;
      }
    }
    return compare(sa, sb);
  }
  return 0;
}

function sortedEntries(dir) {
  return entries(dir).sort((a, b) => compare(a.name, b.name));
}

function localPlugins(home, budget) {
  const localDir = path.join(home, '.cursor', 'plugins', 'local');
  const localReal = real(localDir);
  if (!localReal || !isDir(localReal) || !consumeFolder(budget)) {
    return [];
  }
  const out = [];
  for (const entry of sortedEntries(localDir)) {
    if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) {
      continue;
    }
    const dir = path.join(localDir, entry.name);
    const dirReal = real(dir);
    if (!dirReal || !isDir(dirReal) || !insideRealRoot(localReal, dirReal)) {
      continue;
    }
    out.push({ origin: 'local', id: idOf('other', 'local', entry.name), dir, fallbackName: entry.name });
  }
  return out;
}

function marketplacePlugins(home, budget) {
  const cacheDir = path.join(home, '.cursor', 'plugins', 'cache');
  const cacheReal = real(cacheDir);
  if (!cacheReal || !isDir(cacheReal) || !consumeFolder(budget)) {
    return [];
  }
  const out = [];
  for (const slugEntry of sortedEntries(cacheDir)) {
    if (slugEntry.name.startsWith('.') || (!slugEntry.isDirectory() && !slugEntry.isSymbolicLink())) {
      continue;
    }
    const slugDir = path.join(cacheDir, slugEntry.name);
    const slugReal = real(slugDir);
    if (!slugReal || !isDir(slugReal) || !insideRealRoot(cacheReal, slugReal)) {
      continue;
    }
    if (!consumeFolder(budget)) {
      return out;
    }
    for (const pluginEntry of sortedEntries(slugDir)) {
      if (pluginEntry.name.startsWith('.') || (!pluginEntry.isDirectory() && !pluginEntry.isSymbolicLink())) {
        continue;
      }
      const pluginIdDir = path.join(slugDir, pluginEntry.name);
      const pluginIdReal = real(pluginIdDir);
      if (!pluginIdReal || !isDir(pluginIdReal) || !insideRealRoot(cacheReal, pluginIdReal)) {
        continue;
      }
      if (!consumeFolder(budget)) {
        return out;
      }
      const complete = [];
      for (const verEntry of sortedEntries(pluginIdDir)) {
        if (verEntry.name.startsWith('.') || (!verEntry.isDirectory() && !verEntry.isSymbolicLink())) {
          continue;
        }
        const verDir = path.join(pluginIdDir, verEntry.name);
        const verReal = real(verDir);
        if (!verReal || !isDir(verReal) || !insideRealRoot(cacheReal, verReal)) {
          continue;
        }
        const marker = path.join(verDir, '.cache-complete');
        if (!isFile(marker)) {
          continue;
        }
        const markerReal = real(marker);
        if (!markerReal || !insideRealRoot(cacheReal, markerReal)) {
          continue;
        }
        let mtimeMs;
        try {
          mtimeMs = fs.statSync(marker).mtimeMs;
        } catch {
          continue;
        }
        complete.push({ version: verEntry.name, dir: verDir, mtimeMs });
      }
      if (complete.length > 0) {
        complete.sort((a, b) => b.mtimeMs - a.mtimeMs || compareVersion(b.version, a.version));
        const best = complete[0];
        out.push({
          origin: 'marketplace',
          id: idOf('other', 'marketplace', slugEntry.name, pluginEntry.name),
          dir: best.dir,
          fallbackName: pluginEntry.name,
          marketplace: slugEntry.name,
          cacheVersion: best.version,
          olderVersions: complete.length - 1,
        });
      }
    }
  }
  return out;
}

function claudePlugins(home, projects, budget) {
  const installed = readJsonObject(path.join(home, '.claude', 'plugins', 'installed_plugins.json'));
  if (!isObject(installed?.plugins)) {
    return [];
  }
  const userSettings = readJsonObject(path.join(home, '.claude', 'settings.json'));
  const userEnabled = isObject(userSettings?.enabledPlugins) ? userSettings.enabledPlugins : {};

  const workspaces = [];
  const seenWs = new Set();
  for (const project of projects) {
    const wsDir = path.resolve(project.dir);
    const wsNorm = normalizeWorkspacePath(wsDir);
    if (seenWs.has(wsNorm)) {
      continue;
    }
    seenWs.add(wsNorm);
    const wsSettings = readJsonObject(path.join(wsDir, '.claude', 'settings.json'));
    const wsLocal = readJsonObject(path.join(wsDir, '.claude', 'settings.local.json'));
    const wsEnabled = {
      ...(isObject(wsSettings?.enabledPlugins) ? wsSettings.enabledPlugins : {}),
      ...(isObject(wsLocal?.enabledPlugins) ? wsLocal.enabledPlugins : {}),
    };
    workspaces.push({ wsNorm, wsEnabled });
  }

  const disabled = new Set();
  for (const { wsEnabled } of workspaces) {
    for (const [pluginId, value] of Object.entries(wsEnabled)) {
      if (value === false) {
        disabled.add(pluginId);
      }
    }
  }

  const resolveFor = (wsNorm, wsEnabled) => {
    const out = [];
    for (const [pluginId, list] of Object.entries(installed.plugins)) {
      if (!Array.isArray(list) || list.length === 0) {
        continue;
      }
      if (wsNorm !== undefined && Object.hasOwn(wsEnabled, pluginId) && wsEnabled[pluginId] === false) {
        continue;
      }
      let entry = null;
      if (wsNorm !== undefined && Object.hasOwn(wsEnabled, pluginId) && wsEnabled[pluginId] === true) {
        entry =
          list.find(
            (e) =>
              isObject(e) &&
              (e.scope === 'project' || e.scope === 'local') &&
              typeof e.projectPath === 'string' &&
              e.projectPath &&
              normalizeWorkspacePath(e.projectPath) === wsNorm,
          ) || null;
      }
      if (!entry && Object.hasOwn(userEnabled, pluginId) && userEnabled[pluginId] === true) {
        entry = list.find((e) => isObject(e) && e.scope === 'user') || null;
      }
      if (entry && typeof entry.installPath === 'string' && entry.installPath.trim()) {
        out.push({ pluginId, installPath: entry.installPath });
      }
    }
    return out;
  };

  let resolved;
  if (workspaces.length === 0) {
    resolved = resolveFor(undefined, {});
  } else {
    resolved = [];
    const seenIds = new Set();
    for (const { wsNorm, wsEnabled } of workspaces) {
      for (const item of resolveFor(wsNorm, wsEnabled)) {
        if (disabled.has(item.pluginId) || seenIds.has(item.pluginId)) {
          continue;
        }
        seenIds.add(item.pluginId);
        resolved.push(item);
      }
    }
  }

  const out = [];
  for (const { pluginId, installPath } of resolved) {
    const dir = path.resolve(installPath);
    if (!isDir(dir) || !consumeFolder(budget)) {
      continue;
    }
    out.push({ origin: 'claude', id: idOf('other', 'claude', pluginId), dir, fallbackName: pluginId });
  }
  return out;
}

function pluginItemRow(candidate, home, child) {
  const rel = toPosix(path.relative(candidate.dir, child.file));
  const fullRel = inside(home, child.file) ? toPosix(path.relative(home, child.file)) : child.file;
  const { physical, linked } = linkInfo(child.file);
  const base = {
    id: idOf(candidate.id, child.kind, rel, child.kind === 'mcp' ? child.name : ''),
    source: 'other',
    kind: child.kind,
    rel,
    fullRel,
    file: child.file,
    physical,
    linked,
  };
  if (child.kind === 'mcp') {
    return { ...base, label: child.name, key: child.name };
  }
  if (child.kind === 'hooks') {
    const count = child.events.length === 1 ? '1 event' : `${child.events.length} events`;
    return {
      ...base,
      label: 'Hooks',
      trigger: count,
      events: child.events,
      children: child.events.map((event) => ({
        id: idOf(candidate.id, 'hookEvent', rel, event),
        source: 'other',
        kind: 'hookEvent',
        label: event,
        rel,
        fullRel,
        file: child.file,
        physical,
        linked,
      })),
    };
  }
  return classifyMeta(base, child.kind, child.meta, {
    label: child.name,
    agentFallback: stem(child.file),
    keyOf: () =>
      child.kind === 'command'
        ? commandKey(path.basename(child.file))
        : checks.skillKey(child.meta.name || child.name),
    contextOf: () => child.context,
  });
}

function buildOtherPlugins(projects, home, budget) {
  const candidates = [
    ...localPlugins(home, budget),
    ...marketplacePlugins(home, budget),
    ...claudePlugins(home, projects, budget),
  ];
  if (candidates.length === 0) {
    return null;
  }
  const plugins = [];
  for (const candidate of candidates) {
    const plugin = readPlugin(candidate.dir, {
      fallbackName: candidate.fallbackName,
      includeDeclared: true,
      budget,
    });
    const items = [];
    for (const child of plugin.children) {
      const row = pluginItemRow(candidate, home, child);
      if (row) {
        items.push(row);
      }
    }
    const seenErr = new Set();
    for (const mcpErr of plugin.mcpErrors) {
      const errKey = `${mcpErr.file}\0${mcpErr.kind}`;
      if (seenErr.has(errKey)) {
        continue;
      }
      seenErr.add(errKey);
      const rel = toPosix(path.relative(candidate.dir, mcpErr.file));
      const fullRel = inside(home, mcpErr.file) ? toPosix(path.relative(home, mcpErr.file)) : mcpErr.file;
      const msg = mcpErr.kind === 'read' ? 'Could not read MCP configuration' : 'Invalid MCP configuration';
      items.push({
        id: idOf(candidate.id, 'mcpError', rel, msg),
        source: 'other',
        kind: 'mcp',
        label: msg,
        error: msg,
        rel,
        fullRel,
        file: mcpErr.file,
        ...linkInfo(mcpErr.file),
      });
    }
    items.sort((a, b) => (KIND_ORDER[a.kind] ?? 99) - (KIND_ORDER[b.kind] ?? 99) || compare(a.rel, b.rel) || compare(a.label, b.label));

    const version = plugin.version || candidate.cacheVersion || '';
    const originLabel =
      candidate.origin === 'local'
        ? 'local'
        : candidate.origin === 'marketplace'
          ? `cached \u00b7 ${candidate.marketplace}`
          : 'Claude Code';
    const description = [originLabel, version ? `v${version}` : '', items.length === 0 ? 'no items' : '']
      .filter(Boolean)
      .join(' \u00b7 ');
    const displayDir = inside(home, candidate.dir) ? toPosix(path.relative(home, candidate.dir)) : candidate.dir;
    const header =
      (candidate.origin === 'marketplace' ? `${candidate.marketplace}/${candidate.fallbackName}` : plugin.name) +
      (version ? ` v${version}` : '');
    const caveat =
      candidate.origin === 'local'
        ? 'User-local plugin.'
        : candidate.origin === 'marketplace'
          ? 'Cached marketplace plugin (may be disabled in Cursor).'
          : 'Claude Code plugin (requires third-party plugin import in Cursor).';
    const olderNote =
      candidate.olderVersions > 0
        ? `${candidate.olderVersions} older cached ${candidate.olderVersions === 1 ? 'version' : 'versions'} also on disk`
        : '';
    const tooltip = [header, olderNote, displayDir, caveat].filter(Boolean).join('\n');
    plugins.push({
      id: candidate.id,
      kind: 'plugin',
      origin: candidate.origin,
      label: plugin.displayName || plugin.name,
      description,
      tooltip,
      dir: candidate.dir,
      displayDir,
      children: items,
    });
  }
  plugins.sort(
    (a, b) =>
      (ORIGIN_ORDER[a.origin] ?? 99) - (ORIGIN_ORDER[b.origin] ?? 99) ||
      compare(a.label.toLowerCase(), b.label.toLowerCase()) ||
      compare(a.id, b.id),
  );
  const notes = [];
  if (plugins.some((p) => p.origin === 'marketplace')) {
    notes.push(message('marketplaceCache', 'Marketplace plugins stay cached on disk after being disabled.'));
  }
  if (plugins.some((p) => p.origin === 'claude')) {
    notes.push(message('claudeImport', 'Claude Code plugins require third-party plugin import to be enabled in Cursor.'));
  }
  return { id: idOf('other'), label: 'Other plugins', children: [...notes, ...plugins] };
}

// The caller supplies file-backed sources and stable root identities. Logical paths are kept for display and actions.
function scan(projects, home, remote = false, { maxFolders = MAX_FOLDERS } = {}) {
  const sources = [...projects, { id: 'personal', dir: home, personal: true }];
  const multiRoot = projects.length > 1;
  const budget = { left: maxFolders, exhausted: false };
  let found = false;
  const groups = [];
  for (const source of sources) {
    const children = sourceKinds(source, multiRoot, remote, budget);
    found ||= children.length > 0;
    if (source.personal) {
      children.push(message('userRules', 'Manage User Rules in Cursor Settings.'));
      if (remote) {
        children.push(message('localCommands', 'Open a local Cursor window to see your personal commands.'));
      }
    }
    // A project with nothing to list is left out rather than shown as an empty row.
    if (children.length > 0) {
      groups.push({ id: idOf(source.id), label: source.personal ? 'Personal' : multiRoot ? source.name : 'Project', children });
    }
  }
  const other = buildOtherPlugins(projects, home, budget);
  if (other) {
    found = true;
    groups.push(other);
  }
  const notes = [];
  if (budget.exhausted) {
    notes.push(message('budget', `Stopped after ${maxFolders} folders: some items may be missing.`));
  }
  if (!found) {
    notes.push(message('empty', 'No supported files found.'));
  }
  return [...notes, ...groups];
}

function teamKey(child) {
  switch (child.kind) {
    case 'command':
      return commandKey(path.basename(child.file));
    case 'agent': {
      const fmName = child.meta ? child.meta.name : frontmatterField(readText(child.file) ?? '', 'name');
      return checks.skillKey(agentName(fmName || stem(child.file)));
    }
    case 'skill':
    case 'rule': {
      const fmName = child.meta ? child.meta.name : frontmatterField(readText(child.file) ?? '', 'name');
      return checks.skillKey(fmName || child.name);
    }
    case 'mcp':
      return child.name;
    default:
      return null;
  }
}

function indexPlugin(index, key, plugin) {
  if (!index.has(key)) {
    index.set(key, new Set());
  }
  index.get(key).add(plugin);
}

function collectRows(nodes, out = []) {
  for (const node of nodes || []) {
    if (node.file) {
      out.push(node);
    }
    if (node.children) {
      collectRows(node.children, out);
    }
  }
  return out;
}

// Enrich a snapshot without touching any loose items. Registrations may point at filtered copies.
function match(groups, catalog, effective, registrations) {
  const rows = collectRows(groups);
  const kindsToMatch = new Set(rows.filter((row) => row.key !== undefined).map((row) => row.kind));
  const linkedPaths = new Set(rows.filter((row) => row.linked).map((row) => row.physical));
  const byName = new Map();
  const byRealPath = new Map();
  for (const plugin of catalog.plugins) {
    const selected = effective.get(plugin.name)?.included;
    const copy = registrations.get(plugin.name);
    for (const child of plugin.children) {
      const isNamedKind = KINDS.some(([kind]) => child.kind === kind);
      if (!child.file || (!isNamedKind && child.kind !== 'hooks')) {
        continue;
      }
      if (isNamedKind && kindsToMatch.has(child.kind) && selected?.has(child.id)) {
        indexPlugin(byName, idOf(child.kind, teamKey(child)), plugin.name);
      }
      if (!linkedPaths.size) {
        continue;
      }
      const paths = [child.file];
      if (copy && copy !== plugin.dir && inside(plugin.dir, child.file)) {
        paths.push(path.join(copy, path.relative(plugin.dir, child.file)));
      }
      for (const file of paths) {
        const physical = real(file);
        if (linkedPaths.has(physical) && isFile(physical)) {
          indexPlugin(byRealPath, physical, plugin.name);
        }
      }
    }
  }
  const marks = new Map();
  for (const row of rows) {
    const enabled = row.key !== undefined ? byName.get(idOf(row.kind, row.key)) : undefined;
    const linked = row.linked && byRealPath.get(row.physical);
    if (enabled || linked) {
      marks.set(row.id, { enabled: [...(enabled || [])].sort(), linked: [...(linked || [])].sort() });
    }
  }
  return marks;
}

// Re-check the current file before handing an inventory row to Share. Keep its logical path.
function shareItem(row, sourceDir) {
  if (!row?.shareable || !sourceDir || !isFile(row.file)) {
    return null;
  }
  const src = row.kind === 'skill' ? path.dirname(row.file) : row.file;
  const root = real(sourceDir);
  const parent = real(path.dirname(src));
  // A row reached through a link outside the root can still be copied; only removal needs the parent to be its own.
  if (!root || !parent || !itemRow({ id: row.source, dir: sourceDir }, row.kind, row.file, row.label, true)?.shareable) {
    return null;
  }
  const expectedParent = path.join(root, path.relative(sourceDir, path.dirname(src)));
  const originalParent = canonicalDrive(parent) === canonicalDrive(expectedParent) ? parent : null;
  return row.kind === 'skill'
    ? { kind: row.kind, name: path.basename(src), ext: '', src, entryFile: row.file, originalParent }
    : { kind: row.kind, name: stem(src), ext: path.extname(src).toLowerCase(), src, originalParent };
}

function canRemoveOriginal(item) {
  return Boolean(item.originalParent) && real(path.dirname(item.src)) === item.originalParent;
}

module.exports = { scan, match, isFile, shareItem, canRemoveOriginal };
