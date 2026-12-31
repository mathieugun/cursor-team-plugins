'use strict';

// What code a commit holds (request 60): the components of each item of a repository's plugins that can be accepted
// (an MCP server entry, a hook configuration, a script, the MCP servers a manifest declares, an agent's OpenCode
// permissions, a server's OpenCode entry), each with a key made from its content only, but for those of OpenCode: the file
// counts too. Pure logic and git readers (they take `run`, like lib/updates.js); never requires `vscode`.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readCatalog, catalogFolders, catalogForView } = require('./catalog');
const { catFiles } = require('./git');
const { MANIFEST_FILES, manifestOptions, normalizeDeclaredPath } = require('./hooks');
const { removeTree, caseInsensitive, foldName, writeFileAtomic } = require('./fsUtil');
const { MARKETPLACES, NEUTRAL_MARKETPLACE, publishedPath } = require('./layout');
const { AGENTS, SERVERS_FILE, RECORD_FILE, agentKey, openCodeServerKey, parseAgent, parseServer, serverIn } = require('./openCode');
const updates = require('./updates');
const { SKIPPED, linkError, inFolders } = require('./teamLinks');

// Bump it when the keys, the script list or the shape of the code change: the cache of codeOf's results (readCode) then
// starts again.
const CODE_VERSION = 6;
const CACHE_COMMITS = 8;
const WORK_MAX_AGE_MS = 60 * 60 * 1000;
const SUBMODULE = '160000';
const LINK_MODE = '120000';
const NEUTRAL_METADATA = foldName(path.posix.dirname(NEUTRAL_MARKETPLACE));
const hasNeutralMetadata = (entries) => [...entries.keys()].some((file) => {
  const rel = foldName(file);
  return rel === NEUTRAL_METADATA || rel.startsWith(`${NEUTRAL_METADATA}/`);
});
const MCP_FILES = ['.mcp.json', 'mcp.json'];
const FIRST_MAX_BYTES = 1024 * 1024;

function refusedSkillFolder(file) {
  const [name, folder] = file.split('/').reverse();
  return name.toLowerCase() === 'skill.md' && SKIPPED.has(folder) ? folder : '';
}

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
  const fold = (p) => p.normalize('NFC').toLowerCase();
  const spelled = (rel) => {
    const wanted = path.posix.join(pluginPath, rel);
    if (tree.has(wanted)) {
      return wanted;
    }
    // Windows and macOS find the file whatever the case (and macOS across NFC/NFD)
    const target = fold(wanted);
    return [...tree.keys()].find((p) => fold(p) === target) ?? wanted;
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

function parseLsTreeLong(stdout) {
  const entries = new Map();
  const tree = new Map();
  const modes = new Map();
  const sizeOf = new Map();
  const links = [];
  for (const record of stdout.split('\0')) {
    const m = /^(\d+) (\w+) ([0-9a-f]+) +(-|\d+)\t([\s\S]+)$/.exec(record);
    if (!m) {
      continue;
    }
    const [, mode, , oid, rawSize, file] = m;
    const size = rawSize === '-' ? 0 : Number(rawSize);
    entries.set(file, { file, oid, mode, size });
    if (mode !== SUBMODULE) {
      tree.set(file, oid);
      sizeOf.set(oid, size);
    }
    modes.set(file, mode);
    if (mode === LINK_MODE || refusedSkillFolder(file)) {
      links.push({ path: file });
    }
  }
  return { entries, tree, modes, sizeOf, links };
}

function fsError(code, message) {
  return Object.assign(new Error(message), { code });
}

// The upper case of one character as NTFS has it: always one character (`ß` stays) and only for a pair that also maps
// back, which leaves out `ı`, `ſ` and `ς`.
function upperOnNtfs(char) {
  const upper = char.toUpperCase();
  return upper.length === 1 && upper.toLowerCase() === char ? upper : char;
}

// keyOf(path), which is the same for two paths that the disk of `dir` takes for one: names that differ only in case on
// case-insensitive disks, and in Unicode normalization (NFC/NFD) on every macOS disk (Windows NTFS keeps NFC and NFD apart).
// Two names that the disk keeps apart must not be refused as one (treeNodes).
function keyOfDisk(dir) {
  const foldsCase = caseInsensitive(dir);
  if (process.platform === 'darwin') {
    return foldsCase
      ? foldName
      : (file) => file.normalize('NFD');
  }
  return !foldsCase
    ? (file) => file
    : (file) => file.replace(/[a-z]+/g, (part) => part.toUpperCase()).replace(/[^ -~]/g, upperOnNtfs);
}

// The files and folders of a tree as a disk would hold them: Map keyOf(path) -> { rel, name, kind, entry, children }. Folders
// with the same key are merged, and two such files are an error, since only one of them would be there. A submodule is an
// empty folder.
function treeNodes(entries, keyOf) {
  const nodes = new Map([['', { rel: '', name: '', kind: 'dir', entry: null, children: [] }]]);
  const add = (file, kind, entry) => {
    const key = keyOf(file);
    const found = nodes.get(key);
    if (found) {
      if (kind === 'dir' && found.kind === 'dir') {
        return found;
      }
      throw fsError('EEXIST', `${found.rel} and ${file} have the same name on this computer`);
    }
    const slash = file.lastIndexOf('/');
    const parent = add(file.slice(0, Math.max(slash, 0)), 'dir', null);
    const name = file.slice(slash + 1);
    const node = { rel: parent.rel ? `${parent.rel}/${name}` : name, name, kind, entry, children: [] };
    parent.children.push(node);
    nodes.set(key, node);
    return node;
  };
  for (const [file, entry] of entries) {
    add(file, entry.mode === LINK_MODE ? 'link' : entry.mode === SUBMODULE ? 'dir' : 'file', entry);
  }
  return nodes;
}

// The part of `fs` that the catalog reads with, over a tree placed at `root`. A file whose content isn't in `blobs` fails to
// read, and its entry is added to `missing`.
function createTreeFs(root, nodes, keyOf, blobs, missing) {
  const absent = (p) => fsError('ENOENT', `ENOENT: no such file or directory, '${p}'`);
  const contentOf = (node) => {
    const buf = blobs.get(node.entry);
    if (!buf) {
      missing.add(node.entry);
      throw fsError('EIO', `EIO: ${node.rel} is not loaded`);
    }
    return buf;
  };
  // The node at `p`, or { outside: path } when a link leads out of the tree.
  const resolve = (p, followLast, seen = new Set()) => {
    const abs = path.resolve(p);
    const rel = path.relative(root, abs);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return { outside: abs };
    }
    const parts = rel === '' ? [] : rel.split(path.sep);
    let node = nodes.get('');
    for (let i = 0; i < parts.length; i++) {
      const parent = node;
      node = nodes.get(keyOf(parent.rel ? `${parent.rel}/${parts[i]}` : parts[i]));
      if (!node) {
        throw absent(p);
      }
      const last = i === parts.length - 1;
      if (node.kind === 'link' && (!last || followLast)) {
        if (seen.has(node)) {
          throw fsError('ELOOP', `ELOOP: too many levels of symbolic links, '${p}'`);
        }
        seen.add(node);
        const target = path.resolve(root, parent.rel, contentOf(node).toString('utf8'));
        return resolve(path.join(target, ...parts.slice(i + 1)), followLast, seen);
      }
      if (!last && node.kind !== 'dir') {
        throw absent(p);
      }
    }
    return node;
  };
  const inTree = (p, followLast) => {
    const node = resolve(p, followLast);
    if (node.outside) {
      throw absent(p);
    }
    return node;
  };
  const statOf = (node) => ({
    name: node.name,
    size: node.entry ? (blobs.get(node.entry)?.length ?? node.entry.size) : 0,
    mode: node.entry?.mode === '100755' ? 0o755 : 0o644, // only what readers look at: whether a file is executable
    isDirectory: () => node.kind === 'dir',
    isFile: () => node.kind === 'file',
    isSymbolicLink: () => node.kind === 'link',
  });
  return {
    lstatSync(p, { throwIfNoEntry = true } = {}) {
      try {
        return statOf(inTree(p, false));
      } catch (err) {
        if (err.code === 'ENOENT' && !throwIfNoEntry) {
          return undefined;
        }
        throw err;
      }
    },
    statSync: (p) => statOf(inTree(p, true)),
    realpathSync(p) {
      const node = resolve(p, true);
      return node.outside || path.join(root, node.rel);
    },
    // always as with `withFileTypes`
    readdirSync(p) {
      const node = inTree(p, true);
      if (node.kind !== 'dir') {
        throw fsError('ENOTDIR', `ENOTDIR: not a directory, '${p}'`);
      }
      return node.children.map(statOf);
    },
    readFileSync(p, encoding) {
      const node = inTree(p, true);
      if (node.kind !== 'file') {
        throw fsError('EISDIR', `EISDIR: illegal operation on a directory, '${p}'`);
      }
      return contentOf(node).toString(encoding);
    },
  };
}

// The content of `entries` as git stores it: Map entry -> Buffer.
async function storedContents({ run, repoDir, sizeOf, entries }) {
  const loaded = await catFiles(run, repoDir, entries.map((entry) => entry.oid), sizeOf);
  return new Map(entries.map((entry) => {
    if (!loaded.has(entry.oid)) {
      throw new Error(`git cat-file --batch: missing object ${entry.oid}`);
    }
    return [entry, loaded.get(entry.oid)];
  }));
}

// The environment that makes git run the clone's filter commands from the clone, without the GIT_ paths set for this call: git runs
// them in its work tree, the empty folder of filteredContents, where a command such as `./bin/decrypt.sh` isn't found. The scripts
// are those of the clone, never those of the commit that is read.
async function filtersFromClone(run, repoDir) {
  // not --get-regexp: it exits with 1 when nothing matches, as `run` does for a git that was stopped or didn't start
  const settings = await gitOut(run, repoDir, ['config', '-z', '--list'], { trim: false });
  const commands = new Map(); // the last value of a setting wins
  for (const record of settings.split('\0')) {
    const end = record.indexOf('\n');
    const key = record.slice(0, Math.max(end, 0));
    if (/^filter\..*\.(smudge|process)$/.test(key)) {
      commands.set(key, record.slice(end + 1));
    }
  }
  const env = { TEAM_PLUGINS_CLONE: path.resolve(repoDir).replaceAll(path.sep, '/') };
  let count = Number(process.env.GIT_CONFIG_COUNT) || 0; // after the settings the user's environment gives
  for (const [key, command] of commands) {
    if (command.trim() !== '') { // git takes an empty command for none
      env[`GIT_CONFIG_KEY_${count}`] = key;
      env[`GIT_CONFIG_VALUE_${count}`] =
        `cd "$TEAM_PLUGINS_CLONE" || exit 1; unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE; ${command}`;
      count++;
    }
  }
  return { ...env, GIT_CONFIG_COUNT: String(count) };
}

// The content of `entries` (files, no link) as the clone's disk gets it, through git's filters: Map entry -> Buffer. They are
// written below `workRoot` with a temporary index and GIT_WORK_TREE pointing at the empty temp folder so git reads
// `.gitattributes` from `rev`'s index rather than the clone's current working tree; the clone stays as it is and the temp
// folder is removed at the end.
async function filteredContents({ run, repoDir, rev, workRoot, entries }) {
  if (entries.length === 0) {
    return new Map();
  }
  const base = workRoot || os.tmpdir();
  const folder = path.join(base, `team-plugins-filter-${crypto.randomBytes(6).toString('hex')}`);
  const dir = path.join(folder, 'files');
  fs.mkdirSync(dir, { recursive: true });
  try {
    let gitDir = '';
    const direct = path.join(repoDir, '.git');
    try {
      if (fs.lstatSync(direct).isDirectory()) {
        gitDir = direct;
      }
    } catch {
      // fall back to rev-parse for linked worktrees or bare repos
    }
    if (!gitDir) {
      gitDir = path.resolve(repoDir, await gitOut(run, repoDir, ['rev-parse', '--git-dir']));
    }
    const env = {
      ...(await filtersFromClone(run, repoDir)),
      GIT_DIR: gitDir,
      GIT_WORK_TREE: dir,
      GIT_INDEX_FILE: path.join(folder, 'index'),
      GIT_LFS_SKIP_SMUDGE: '1',
    };
    await gitOut(run, repoDir, ['-c', 'core.longpaths=true', 'read-tree', rev], undefined, env);
    const input = entries.map((entry) => `${entry.file}\0`).join('');
    await gitOut(run, repoDir, ['-c', 'core.longpaths=true', 'checkout-index', '-z', '--stdin'], { input }, env);
    return new Map(entries.map((entry) => [entry, fs.readFileSync(path.join(dir, ...entry.file.split('/')))]));
  } finally {
    try {
      removeTree(folder);
    } catch {
      // a folder that can't be removed now is removed by a later codeOf (cleanOldFolders)
    }
  }
}

const isAttributes = ({ file, mode }) => mode !== LINK_MODE && mode !== SUBMODULE && /(^|\/)\.gitattributes$/.test(file);
// git-lfs doesn't count: its files are never downloaded here, so they stay the pointer that git stores; comment lines don't either
const FILTER = /^(?!\s*#).*\sfilter=(?!lfs(\s|$))/m;

// Whether attributes give some file a filter (git-crypt...): those of the tree (`texts`) or the clone's own.
function usesFilter(repoDir, texts) {
  let own = '';
  try {
    own = fs.readFileSync(path.join(repoDir, '.git', 'info', 'attributes'), 'utf8');
  } catch {
    // none
  }
  return [own, ...texts].some((text) => FILTER.test(text.toString('utf8')));
}

// The result of `read(fs, root)`, a synchronous reader of the tree `rev`. It runs again as long as it asked for files that
// weren't loaded, so what it returns never rests on a file taken for a missing one. The content is what the clone's disk would
// hold: a server in an encrypted file would otherwise be missing, and never be paused. keyOf: keyOfDisk of the clone. first: the
// entries to load before the first run, only a guess that saves git calls. workRoot: used only with a filter. Throws on any
// git failure.
async function readTree({ run, repoDir, rev, workRoot, parsed, keyOf, first, read }) {
  const root = path.resolve(repoDir);
  const nodes = treeNodes(parsed.entries, keyOf);
  const attributes = [...parsed.entries.values()].filter(isAttributes);
  const blobs = new Map();
  const add = (contents) => contents.forEach((content, entry) => blobs.set(entry, content));
  let filtered = null; // not known before the attributes are read
  let wanted = new Set([...first, ...attributes]);
  for (;;) {
    const entries = [...wanted];
    const isFiltered = (entry) => filtered === true && entry.mode !== LINK_MODE;
    add(await storedContents({ run, repoDir, sizeOf: parsed.sizeOf, entries: entries.filter((entry) => !isFiltered(entry)) }));
    filtered ??= usesFilter(repoDir, attributes.map((entry) => blobs.get(entry)));
    add(await filteredContents({ run, repoDir, rev, workRoot, entries: entries.filter(isFiltered) }));
    wanted = new Set();
    let result;
    let error = null;
    try {
      result = read(createTreeFs(root, nodes, keyOf, blobs, wanted), root);
    } catch (err) {
      error = err;
    }
    if (wanted.size === 0) {
      if (error) {
        throw error;
      }
      return result;
    }
  }
}

// Whether codeOf loads a file before it knows the plugins: most of what a catalog reads. A big one is only loaded when a
// plugin has it.
function isLikelyRead({ file, mode, size }) {
  if (mode === LINK_MODE) {
    return true;
  }
  return mode !== SUBMODULE && size <= FIRST_MAX_BYTES &&
    (MARKETPLACES.includes(file) || isManifestFile(file) || file === RECORD_FILE || file.endsWith(`/${RECORD_FILE}`)
      || /(^|\/)(\.?mcp|hooks)\.json$|\.(md|mdc|markdown|txt)$/i.test(file));
}

// What one plugin runs: `whole` (the MCP servers its manifest declares), `scripts` (every script below its folder; `skill`:
// the innermost skill whose folder holds it, only to know whether the copy has that folder) and the items, with the
// component of a server, a hook group or an agent in `own`. An OpenCode agent has its own path, with a second file in its
// history only for a recorded conversion. agentFiles: every file that OpenCode could take for an agent. scripts: those of
// the whole tree ([{ file, oid, key: keyOf(file) }]). A folder may be spelled in another case in marketplace.json or
// plugin.json than in git, so a script is matched by keyOf.
function componentsOfPlugin({ plugin, repoDir, tree, scripts: allScripts, keyOf, fs: fsImpl }) {
  const pluginPath = updates.pluginPath(plugin, repoDir);
  const isBelow = (key, folder) => folder === '' || key.startsWith(`${keyOf(folder)}/`);
  const active = !plugin.neutral && manifestOptions(plugin.dir, { fs: fsImpl });
  const textOf = (rel) => {
    try {
      return fsImpl.readFileSync(path.join(repoDir, ...rel.split('/')), 'utf8');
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
    ...(child.host === 'opencode' ? { version: child.openCode } : {}),
  }));
  let byKey = null;
  // a file of the catalog as git spells it: a plugin's folder can be spelled in another case in marketplace.json
  const spelledInTree = (file) => {
    const rel = path.relative(repoDir, file).split(path.sep).join('/');
    byKey ||= new Map([...tree.keys()].map((p) => [keyOf(p), p]));
    return byKey.get(keyOf(rel)) ?? rel;
  };
  const folders = items.filter((i) => i.kind === 'skill' && !i.root);
  const scripts = [];
  for (const { file, oid, key } of allScripts) {
    if (!isBelow(key, pluginPath)) {
      continue;
    }
    let skill = null;
    for (const o of folders) {
      if (isBelow(key, o.path) && (!skill || o.path.length > skill.path.length)) {
        skill = o;
      }
    }
    const rel = pluginPath ? file.split('/').slice(pluginPath.split('/').length).join('/') : file;
    const openCodeOnly = plugin.neutral && publishedPath(rel, true) === null;
    scripts.push({ key: scriptKey(oid), type: 'script', file, ...(skill ? { skill: skill.id } : {}), ...(openCodeOnly ? { openCodeOnly } : {}) });
  }
  for (const item of items) {
    if (item.kind === 'mcp') {
      if (item.version) {
        if (item.version.server) {
          const file = spelledInTree(item.version.file);
          item.openCode = { path: file, own: [{
            key: openCodeServerKey(file, item.name, item.version.server), type: 'openCodeServer', file, name: item.name,
          }] };
        }
      } else {
        const entry = updates.serverEntry(textOf(item.path), item.name);
        if (entry !== undefined) {
          item.own.push({ key: serverKey(entry), type: 'server', file: item.path, name: item.name });
        }
      }
    } else if (item.kind === 'hooks') {
      const text = textOf(item.path);
      const key = text === null ? null : hooksKey(text, isManifestFile(item.path));
      if (key !== null) {
        item.own.push({ key, type: 'hooks', file: item.path });
      }
    } else if (item.kind === 'agent' && item.version?.agent) {
      const file = spelledInTree(item.version.file);
      const text = textOf(file);
      if (text !== null) {
        const source = item.version.sourceFile;
        item.own.push({
          key: agentKey(file, text), type: 'agent', file,
          ...(source ? { files: [file, spelledInTree(source)] } : {}),
        });
        item.path = file;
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
  const agentsFolder = pluginPath ? `${pluginPath}/${AGENTS}` : AGENTS;
  const serversKey = keyOf(pluginPath ? `${pluginPath}/${SERVERS_FILE}` : SERVERS_FILE);
  const byPath = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  return {
    id: plugin.name,
    path: pluginPath,
    whole,
    scripts: scripts.sort(byPath),
    agentFiles: [...tree.keys()].filter((file) => /\.md$/i.test(file) && isBelow(keyOf(file), agentsFolder)).sort(),
    serverFiles: [...tree.keys()].filter((file) => keyOf(file) === serversKey),
    items: items.map(({ root: _root, version: _version, ...item }) => item),
  };
}

// The code a commit or tree of a repository holds: { code, catalog } (the catalog is readCatalog of the files).
// `rev`: a commit or a tree; throws on any git failure or file that can't be read.
async function codeOf({ run, repoDir, rev, workRoot, view = 'cursor' }) {
  if (workRoot) {
    cleanOldFolders(workRoot);
  }
  const parsed = parseLsTreeLong(await gitOut(run, repoDir, ['ls-tree', '-r', '-l', '-z', rev], { trim: false }));
  const first = [...parsed.entries.values()].filter(isLikelyRead);
  // Keep the neutral tree's original spelling so directory aliases cannot disappear before layout validation.
  const keyOf = hasNeutralMetadata(parsed.entries) ? (file) => file : keyOfDisk(repoDir);
  return readTree({
    run, repoDir, rev, workRoot, parsed, keyOf, first,
    read: (treeFs, root) => {
      const catalog = readCatalog(root, { fs: treeFs, view: 'all' });
      if (catalog.error) {
        throw catalog.error;
      }
      const { tree, modes } = parsed;
      const scripts = [...tree].filter(([file]) => isScript(file, modes.get(file))).map(([file, oid]) => ({ file, oid, key: keyOf(file) }));
      const plugins = catalog.plugins.map((plugin) => componentsOfPlugin({ plugin, repoDir: root, tree, scripts, keyOf, fs: treeFs }));
      return { code: { plugins }, catalog: catalogForView(catalog, view) };
    },
  });
}

// Why a commit or tree can't be installed or pushed: its layout or a link it can't publish. A merge of two clean branches
// can break the rule. Legacy trees without links need only one `git ls-tree`.
async function refusedLink({ run, repoDir, treeish, workRoot }) {
  try {
    const listed = await run(['ls-tree', '-r', '-l', '-z', treeish], repoDir, undefined, { trim: false });
    if (listed.code !== 0) {
      throw new Error(`git ls-tree failed: ${listed.stderr || listed.stdout}`);
    }
    const parsed = parseLsTreeLong(listed.stdout);
    const neutral = hasNeutralMetadata(parsed.entries);
    if (!neutral && parsed.links.length === 0) {
      return null;
    }
    const keyOf = neutral ? (file) => file : keyOfDisk(repoDir);
    const [direct] = inFolders(parsed.links, [], keyOf);
    if (direct) {
      return linkError(direct.path, 'git');
    }
    const first = [...parsed.entries.values()].filter(({ file, mode }) => mode === LINK_MODE || MARKETPLACES.includes(file));
    const folders = await readTree({
      run, repoDir, rev: treeish, workRoot, parsed, keyOf, first, read: (treeFs, root) => catalogFolders(root, { fs: treeFs }),
    });
    const [found] = inFolders(parsed.links, folders, keyOf);
    return found ? linkError(found.path, 'git') : null;
  } catch (err) {
    return ['ETEAMLAYOUT', 'ETEAMLINK'].includes(err.code) ? err : new Error(`cannot check for symbolic links: ${err.message}`);
  }
}

// The key the file of `component` gives at `rev` for the same type (and server name), or null when it isn't there.
async function keyAt({ run, repoDir, rev, component }) {
  const { type, file } = component;
  const listed = await gitOut(run, repoDir, ['ls-tree', '-z', rev, '--', file], { trim: false });
  const found = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(listed.split('\0')[0] ?? '');
  if (!found || found[1] === SUBMODULE || found[1] === LINK_MODE) {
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
  if (type === 'agent') {
    const source = component.files?.[1];
    if (found[1] === '100755' || !parseAgent(text).agent) {
      return null;
    }
    if (source) {
      const entry = await gitOut(run, repoDir, ['ls-tree', '-z', rev, '--', source], { trim: false });
      if (!/^100\d+ blob /.test(entry)) {
        return null;
      }
    }
    return agentKey(file, text);
  }
  // Cursor's file isn't looked at: a teammate's entry stays theirs when the user adds the Cursor server
  if (type === 'openCodeServer') {
    const entry = serverIn(text, component.name);
    return entry !== undefined && parseServer(entry).server ? openCodeServerKey(file, component.name, entry) : null;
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
  keyOfDisk,
  codeOf,
  refusedLink,
  keyAt,
  readCode,
};
