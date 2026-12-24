'use strict';

// What code a commit holds (request 60): the components of each item of a repository's plugins that can be accepted
// (an MCP server entry, a hook configuration, a script, the MCP servers a manifest declares), each with a key made from
// its content only. Pure logic and git readers (they take `run`, like lib/updates.js); never requires `vscode`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('./catalog');
const { MANIFEST_FILES, manifestOptions, normalizeDeclaredPath } = require('./hooks');
const { removeTree, writeFileAtomic } = require('./fsUtil');
const { readStrictly } = require('./strictRead');
const updates = require('./updates');
const { linkError, linksInTree, inFolders } = require('./teamLinks');

// Bump it when the keys, the script list or the shape of the code change: the cache of codeOf's results (readCode) then
// starts again.
const CODE_VERSION = 2;
const CACHE_COMMITS = 8;
const WORK_MAX_AGE_MS = 60 * 60 * 1000;
const SUBMODULE = '160000';
const MCP_FILES = ['.mcp.json', 'mcp.json'];

const SCRIPT_EXTENSIONS = [
  '.sh', '.bash', '.zsh', '.fish', '.ksh', '.command', '.ps1', '.psm1', '.psd1', '.bat', '.cmd', '.vbs', '.vbe', '.wsf',
  '.wsh', '.hta', '.ahk', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.py', '.pyw', '.pyz', '.rb',
  '.pl', '.pm', '.php', '.lua', '.r', '.jl', '.tcl', '.awk', '.groovy', '.kts', '.nu', '.applescript', '.scpt', '.exe',
  '.dll', '.so', '.dylib', '.com', '.msi', '.jar', '.class', '.wasm', '.node',
];

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// JSON with the keys of every object sorted, so that the order and the spacing of a file never change a key.
function canonical(value) {
  const sorted = (v) => {
    if (Array.isArray(v)) {
      return v.map(sorted);
    }
    if (isObject(v)) {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
    }
    return v;
  };
  return JSON.stringify(sorted(value));
}

// A script is a file with a known script extension or Git's executable bit, never a submodule.
function isScript(file, mode) {
  if (mode === SUBMODULE) {
    return false;
  }
  if (mode === '100755') {
    return true;
  }
  const name = String(file).toLowerCase();
  return SCRIPT_EXTENSIONS.some((ext) => name.endsWith(ext));
}

// ---- keys --------------------------------------------------------------------------------------------------------

const serverKey = (entry) => `server:${sha1(canonical(entry))}`;
const scriptKey = (oid) => `script:${oid}`;

const isManifestFile = (file) => MANIFEST_FILES.some((rel) => file === rel || file.endsWith(`/${rel}`));

// The key of a hook configuration read from `text`: the manifest's inline `hooks` object (null when it has none), else
// the parsed hook file (version and hooks). A file that doesn't parse: the hash of its text.
function hooksKey(text, manifest) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return `hooks:${sha1(text.replace(/\r\n/g, '\n'))}`; // codeOf reads a checkout (CRLF on Windows), keyAt the object
  }
  if (manifest) {
    return isObject(obj) && isObject(obj.hooks) ? `hooks:${sha1(canonical({ hooks: obj.hooks }))}` : null;
  }
  return `hooks:${sha1(canonical(isObject(obj) ? { version: obj.version, hooks: obj.hooks } : obj))}`;
}

const emptyDeclaration = (value) =>
  value === null || (Array.isArray(value) ? value.length === 0 : isObject(value) && Object.keys(value).length === 0);

// The component of the MCP servers of a manifest (`file`) that has a `mcpServers` field: the declaration, the files it
// names (strings, alone or in an array) and the plugin's own MCP files, which Cursor still merges below a declaration
// while the view lists none of their servers. null when there is no server to run. tree: Map path -> object id.
// `files`: every file a change of the key can come from.
function declaredComponent(mcpServers, file, pluginPath, tree) {
  const spelled = (rel) => {
    const wanted = path.posix.join(pluginPath, rel);
    if (tree.has(wanted)) {
      return wanted;
    }
    // Windows and macOS find the file whatever the case
    return [...tree.keys()].find((p) => p.toLowerCase() === wanted.toLowerCase()) ?? wanted;
  };
  const oidOf = (p) => tree.get(p) ?? null;
  const named = (Array.isArray(mcpServers) ? mcpServers : [mcpServers])
    .filter((spec) => typeof spec === 'string')
    .map(normalizeDeclaredPath)
    .filter((rel) => rel !== null)
    .map(spelled);
  const own = MCP_FILES.map(spelled);
  const ownIds = own.map(oidOf).filter((oid) => oid !== null);
  if (emptyDeclaration(mcpServers) && ownIds.length === 0) {
    return null;
  }
  return {
    key: `declared:${sha1(canonical([mcpServers, named.map(oidOf), ownIds]))}`,
    type: 'declared',
    file,
    files: [...new Set([file, ...named, ...own])],
  };
}

function pluginPathOfManifest(file) {
  const rel = MANIFEST_FILES.find((m) => file === m || file.endsWith(`/${m}`));
  return rel === undefined ? '' : file.slice(0, file.length - rel.length).replace(/\/$/, '');
}

// ---- reading a commit --------------------------------------------------------------------------------------------

async function gitOut(run, repoDir, args, options, env) {
  const r = await run(args, repoDir, undefined, { ...options, ...(env ? { env } : {}) });
  if (r.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  }
  return r.stdout;
}

function cleanOldFolders(workRoot, now = Date.now()) {
  let names;
  try {
    names = fs.readdirSync(workRoot);
  } catch {
    return;
  }
  for (const name of names) {
    const full = path.join(workRoot, name);
    try {
      if (now - fs.statSync(full).mtimeMs > WORK_MAX_AGE_MS) {
        removeTree(full);
      }
    } catch {
      // left for the next call
    }
  }
}

// Writes the files of a commit or tree to <folder>/<basename of repoDir> without touching the clone (its index, its files
// and `git status` stay as they are): a temporary index and `checkout-index --prefix`.
async function writeTree({ run, repoDir, rev, folder }) {
  const dir = path.join(folder, path.basename(repoDir));
  fs.mkdirSync(dir, { recursive: true });
  const env = { GIT_INDEX_FILE: path.join(folder, 'index'), GIT_LFS_SKIP_SMUDGE: '1' };
  await gitOut(run, repoDir, ['-c', 'core.longpaths=true', 'read-tree', rev], undefined, env);
  await gitOut(run, repoDir, ['-c', 'core.longpaths=true', 'checkout-index', '-a', `--prefix=${dir}/`], undefined, env);
  return dir;
}

// What one plugin runs: `whole` (the MCP servers its manifest declares), `scripts` (every script below its folder; `skill`:
// the innermost skill whose folder holds it, only to know whether the copy has that folder) and the items, with the
// component of a server or a hook group in `own`. Nothing here tells which script a hook or a server runs.
function componentsOfPlugin(plugin, repoDir, tree, modes) {
  const pluginPath = updates.pluginPath(plugin, repoDir);
  const prefix = pluginPath === '' ? '' : `${pluginPath}/`;
  const active = manifestOptions(plugin.dir);
  const textOf = (rel) => {
    try {
      return fs.readFileSync(path.join(repoDir, ...rel.split('/')), 'utf8');
    } catch {
      return null;
    }
  };
  const items = plugin.children.map((child) => ({
    id: child.id,
    path: updates.itemPath(child, repoDir),
    kind: child.kind,
    name: child.name,
    own: [],
    root: child.root === true,
  }));
  const folders = items.filter((i) => i.kind === 'skill' && !i.root);
  const scripts = [];
  for (const [file, oid] of tree) {
    if (!file.startsWith(prefix) || !isScript(file, modes.get(file))) {
      continue;
    }
    let skill = null;
    for (const o of folders) {
      if (file.startsWith(`${o.path}/`) && (!skill || o.path.length > skill.path.length)) {
        skill = o;
      }
    }
    scripts.push({ key: scriptKey(oid), type: 'script', file, ...(skill ? { skill: skill.id } : {}) });
  }
  for (const item of items) {
    if (item.kind === 'mcp') {
      const entry = updates.serverEntry(textOf(item.path), item.name);
      if (entry !== undefined) {
        item.own.push({ key: serverKey(entry), type: 'server', file: item.path, name: item.name });
      }
    } else if (item.kind === 'hooks') {
      const text = textOf(item.path);
      const key = text === null ? null : hooksKey(text, isManifestFile(item.path));
      if (key !== null) {
        item.own.push({ key, type: 'hooks', file: item.path });
      }
    }
  }
  const whole = [];
  const declared = active.manifest?.mcpServers;
  if (declared !== undefined) {
    const file = path.relative(repoDir, active.file).split(path.sep).join('/');
    const component = declaredComponent(declared, file, pluginPath, tree);
    if (component) {
      whole.push(component);
    }
  }
  const byPath = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  return {
    id: plugin.name,
    path: pluginPath,
    whole,
    scripts: scripts.sort(byPath),
    items: items.map(({ root: _root, ...item }) => item),
  };
}

// The code a commit or tree of a repository holds: { code, catalog } (the catalog is readCatalog of the files).
// `rev`: a commit or a tree; throws on any git failure or file that can't be read. The files are written to
// <workRoot>/<random>/<repo folder> and that folder is removed at the end, whatever happens.
async function codeOf({ run, repoDir, rev, workRoot }) {
  fs.mkdirSync(workRoot, { recursive: true });
  cleanOldFolders(workRoot);
  const listed = await gitOut(run, repoDir, ['ls-tree', '-r', '-z', rev], { trim: false });
  const modes = new Map();
  const tree = updates.parseLsTree(listed, modes);
  const folder = path.join(workRoot, crypto.randomBytes(6).toString('hex'));
  try {
    fs.mkdirSync(folder, { recursive: true });
    const dir = await writeTree({ run, repoDir, rev, folder });
    // a marketplace.json that can't be read must not pass for one that isn't there: other folders would be the plugins
    const catalog = readStrictly(() => readCatalog(dir));
    const plugins = catalog.plugins.map((plugin) => componentsOfPlugin(plugin, dir, tree, modes));
    return { code: { plugins }, catalog };
  } finally {
    try {
      removeTree(folder);
    } catch {
      // a folder that can't be removed now is removed by a later call (it is older than an hour by then)
    }
  }
}

// Why a commit or tree can't be installed or pushed, as an error: a symbolic link in one of its plugins, a skill in a folder
// with a refused name (lib/teamLinks.js), or a check that failed; else null. The plugin folders are those of that tree, as a
// merge of two clean branches can break the rule. They are read (in `workRoot`) only when the tree records a link at all,
// so most checks cost one `git ls-tree`.
async function refusedLink({ run, repoDir, treeish, workRoot }) {
  try {
    const links = await linksInTree(run, repoDir, treeish);
    if (links.length === 0) {
      return null;
    }
    const { catalog } = await codeOf({ run, repoDir, rev: treeish, workRoot });
    const [found] = inFolders(links, catalog.folders);
    return found ? linkError(found.path, 'git') : null;
  } catch (err) {
    return new Error(`cannot check for symbolic links: ${err.message}`);
  }
}

// The key the file of `component` gives at `rev` for the same type (and server name), or null when it isn't there.
async function keyAt({ run, repoDir, rev, component }) {
  const { type, file } = component;
  const listed = await gitOut(run, repoDir, ['ls-tree', '-z', rev, '--', file], { trim: false });
  const found = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(listed.split('\0')[0] ?? '');
  if (!found || found[1] === SUBMODULE) {
    return null;
  }
  const oid = found[2];
  if (type === 'script') {
    return isScript(file, found[1]) ? scriptKey(oid) : null; // the executable bit alone can make it one
  }
  const text = await gitOut(run, repoDir, ['cat-file', 'blob', oid], { trim: false });
  if (type === 'server') {
    const entry = updates.serverEntry(text, component.name);
    return entry === undefined ? null : serverKey(entry);
  }
  if (type === 'hooks') {
    return hooksKey(text, isManifestFile(file));
  }
  if (type === 'declared') {
    let manifest;
    try {
      manifest = JSON.parse(text);
    } catch {
      return null;
    }
    if (!isObject(manifest) || manifest.mcpServers === undefined) {
      return null;
    }
    const pluginPath = pluginPathOfManifest(file);
    const below = pluginPath === '' ? [] : ['--', pluginPath];
    const tree = updates.parseLsTree(await gitOut(run, repoDir, ['ls-tree', '-r', '-z', rev, ...below], { trim: false }));
    return declaredComponent(manifest.mcpServers, file, pluginPath, tree)?.key ?? null;
  }
  return null;
}

// ---- the cache ---------------------------------------------------------------------------------------------------

function readCache(file) {
  try {
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isObject(cache) && cache.version === CODE_VERSION && isObject(cache.commits)) {
      return cache;
    }
  } catch {
    // missing or damaged: an empty cache
  }
  return { version: CODE_VERSION, commits: {} };
}

// The code of a commit from the cache file (the 8 last commits it was asked for), else `compute()`'s result, which is
// kept. A failing write is ignored. Trees are never cached: call `compute` directly.
async function readCode({ file, commit, compute }) {
  const cache = readCache(file);
  if (isObject(cache.commits[commit])) {
    return cache.commits[commit];
  }
  const code = await compute();
  const commits = { ...cache.commits, [commit]: code };
  const names = Object.keys(commits);
  for (const old of names.slice(0, Math.max(0, names.length - CACHE_COMMITS))) {
    delete commits[old];
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify({ version: CODE_VERSION, commits }));
  } catch {
    // the cache is only a speed-up
  }
  return code;
}

module.exports = {
  CODE_VERSION,
  SCRIPT_EXTENSIONS,
  isScript,
  canonical,
  codeOf,
  refusedLink,
  keyAt,
  readCode,
};
