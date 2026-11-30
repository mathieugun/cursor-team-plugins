'use strict';

const fs = require('fs');
const path = require('path');
const checks = require('./checks');
const { inside } = require('./catalog');
const { splitFrontmatter, frontmatterField } = require('./frontmatter');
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

function fileRow(source, kind, file) {
  const rel = toPosix(path.relative(source.dir, file));
  const physical = real(file);
  return {
    id: idOf(source.id, kind, rel), source: source.id, kind, rel, file, physical,
    linked: Boolean(physical) && canonicalDrive(physical) !== canonicalDrive(file),
  };
}

const commandKey = (name) => name.replace(/\.(md|txt|mcp)$/i, '').toLowerCase();
const agentName = (name) => name.trim().replace(/[\s_]+/g, '-');
const stem = (file) => path.basename(file, path.extname(file));

function itemRow(source, kind, file, label, shareable) {
  const row = { ...fileRow(source, kind, file), label };
  const text = readText(file);
  if (text === null) {
    return { ...row, error: 'Could not read file' };
  }
  const shareFields = shareable ? { shareable, outsideRow: row.id } : {};
  if (kind === 'command') {
    return text.trim() ? { ...row, ...shareFields, key: label.toLowerCase(), trigger: 'Manual' } : null;
  }
  const { frontmatter, body } = splitFrontmatter(text);
  const metadata = frontmatter && checks.lintFrontmatter(frontmatter.lines);
  if (frontmatter && (!frontmatter.closed || metadata.error)) {
    return { ...row, error: 'Invalid frontmatter' };
  }
  if (kind === 'agent') {
    if (!frontmatter || !body.trim()) {
      return null;
    }
    const name = frontmatterField(text, 'name').trim() || agentName(label);
    const trigger = metadata.unknown ? undefined : 'On request';
    return { ...row, ...shareFields, label: name, key: checks.skillKey(agentName(name)), trigger };
  }
  const context = itemContext(kind, text);
  return { ...row, ...shareFields, key: checks.skillKey(label), trigger: TRIGGERS[context?.apply], globs: context?.globs };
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
    case 'agent':
      return checks.skillKey(agentName(frontmatterField(readText(child.file) ?? '', 'name') || stem(child.file)));
    case 'skill':
    case 'rule':
      return checks.skillKey(frontmatterField(readText(child.file) ?? '', 'name') || child.name);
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

// Enrich a snapshot without touching any loose items. Registrations may point at filtered copies.
function match(groups, catalog, effective, registrations) {
  const rows = groups.flatMap((group) => (group.children || []).flatMap((kind) => kind.children || []));
  const kindsToMatch = new Set(rows.filter((row) => row.key !== undefined).map((row) => row.kind));
  const linkedPaths = new Set(rows.filter((row) => row.linked).map((row) => row.physical));
  const byName = new Map();
  const byRealPath = new Map();
  for (const plugin of catalog.plugins) {
    const selected = effective.get(plugin.name)?.included;
    const copy = registrations.get(plugin.name);
    for (const child of plugin.children) {
      if (!child.file || !KINDS.some(([kind]) => child.kind === kind)) {
        continue;
      }
      if (kindsToMatch.has(child.kind) && selected?.has(child.id)) {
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
    const enabled = byName.get(idOf(row.kind, row.key));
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
