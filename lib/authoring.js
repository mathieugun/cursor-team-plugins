'use strict';

// Writing plugins: scaffolds for a new plugin, skill, rule, command, agent or MCP server, and moving a draft plugin
// into a repository. Pure: never requires vscode. Errors are returned as { error: '<message>' }, never thrown.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { listPluginNames, mcpServerNames, serverTable, inside, MCP_METADATA } = require('./catalog');
const { marketplaceFile, NEUTRAL_MARKETPLACE, CURSOR_MARKETPLACE, cursorPath, validateNeutralPlugin } = require('./layout');
const { removeTree } = require('./fsUtil');
const { parseJsonc } = require('./checks');
const jsonc = require('./jsonc');
const { NAME_RULE, SERVER_RULE, nameError, serverNameError } = require('./names');
const { SKIPPED, linkError, linkOnDisk, linkOnPath } = require('./teamLinks');

const PUBLISH_RETRY = ['EPERM', 'EACCES', 'EBUSY'];
// kind -> { folder, label }: folder is plugin.json's key for that kind and (except mcp) the default folder
const KINDS = {
  skill: { folder: 'skills', label: 'skill' },
  rule: { folder: 'rules', label: 'rule' },
  command: { folder: 'commands', label: 'command' },
  agent: { folder: 'agents', label: 'agent' },
  mcp: { folder: 'mcpServers', label: 'MCP server' },
};

// The names of the files that would clash with a new item of that kind (relative to the plugin folder).
const EXISTING = {
  skill: (n) => [`skills/${n}`],
  rule: (n) => [`rules/${n}.mdc`, `rules/${n}.md`],
  command: (n) => [`commands/${n}.md`, `commands/${n}.mdc`, `commands/${n}.markdown`, `commands/${n}.txt`],
  agent: (n) => [`agents/${n}.md`, `agents/${n}.mdc`, `agents/${n}.markdown`],
};

// A YAML scalar for a frontmatter value that reads back as the same string: plain only when it starts with a letter
// (so it is no number, date, `~` or indicator), has no `: ` or ` #` trouble (no colon, no #, no control character) and
// is no boolean or null word of YAML 1.1 or 1.2; else double-quoted (a JSON string is one).
function yamlScalar(text) {
  const t = String(text).trim();
  return /^[A-Za-z][^:#\x00-\x1f]*$/.test(t) && !/^(?:true|false|null|yes|no|on|off|y|n)$/i.test(t) ? t : JSON.stringify(t);
}

function title(name) {
  const t = name.replace(/[-.]+/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// { rel, text }: the path (with '/', from the plugin folder) and the text of the file for a new item.
function itemFile(kind, name, description) {
  const D = yamlScalar(description);
  switch (kind) {
    case 'skill':
      return {
        rel: `skills/${name}/SKILL.md`,
        text: `---\nname: ${yamlScalar(name)}\ndescription: ${D}\n---\n\n# ${title(name)}\n\nDescribe when the agent should use this skill and the steps to follow.\n`,
      };
    case 'rule':
      return {
        rel: `rules/${name}.mdc`,
        text: `---\ndescription: ${D}\nalwaysApply: false\n---\n\nWrite the rule here.\n`,
      };
    case 'command':
      return {
        rel: `commands/${name}.md`,
        text: `---\ndescription: ${D}\n---\n\nWrite what the agent does when this command runs.\n`,
      };
    case 'agent':
      return {
        rel: `agents/${name}.md`,
        text: `---\nname: ${yamlScalar(name)}\ndescription: ${D}\n---\n\nDescribe the agent's role and how it works.\n`,
      };
    default:
      throw new Error(`no file for the kind ${kind}`);
  }
}

// '' when the plugin can take a new or renamed item of that kind, else why not.
function declaredPathsError(plugin, kind, action = 'add') {
  if ((plugin.customPaths || []).includes(KINDS[kind].folder)) {
    const verb = action === 'rename' ? 'rename' : 'add';
    return `${plugin.name} sets the paths of its ${KINDS[kind].label}s in plugin.json: ${verb} the file there by hand.`;
  }
  return '';
}

// Anything but ENOENT counts as there: a folder that is "delete pending" on Windows (deleted while another process
// still has it open) fails lstat with EPERM but still takes its name.
function exists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    return err.code !== 'ENOENT';
  }
}

// Replaces (or creates) a file through a temporary file beside it renamed over it: the file holds its old bytes or its
// new ones, never part of the new ones. A link is followed (the file it leads to is replaced: renaming over the link
// would turn it into a plain file). Off Windows the file keeps its permission bits (the temporary file is created
// 0o600, so a private file is never readable by others meanwhile). On Windows a rename over a file another process has
// open fails (EPERM, EACCES, EBUSY): retried 5 times, 10 ms apart. On failure the temporary file is removed (with
// retries too) and the error thrown; err.tempFile is the temporary file's path when it is still there.
function publishFile(file, data) {
  let target = file;
  let mode;
  if (exists(file)) {
    if (fs.lstatSync(file).isSymbolicLink()) {
      target = fs.realpathSync(file);
    }
    mode = fs.statSync(target).mode & 0o777;
  }
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, data, mode === undefined ? { flag: 'wx' } : { flag: 'wx', mode: 0o600 });
    if (mode !== undefined && process.platform !== 'win32') {
      fs.chmodSync(tmp, mode);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        fs.renameSync(tmp, target);
        return;
      } catch (err) {
        if (attempt >= 5 || !PUBLISH_RETRY.includes(err.code)) {
          throw err;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  } catch (err) {
    if (err.code !== 'EEXIST') {
      // EEXIST: a file of that name was there before, not ours to remove (maxRetries needs recursive)
      try {
        fs.rmSync(tmp, { force: true, recursive: true, maxRetries: 5, retryDelay: 10 });
      } catch {
        // checked below
      }
      if (exists(tmp)) {
        err.tempFile = tmp;
      }
    }
    throw err;
  }
}

// `p` relative to the repository, with '/'. A path publishFile resolved through a link is real: when it is not below
// repoDir as given (a linked or Windows 8.3 short path), it is made relative to repoDir's real path.
function repoRelative(repoDir, p) {
  const r = inside(repoDir, p) ? path.relative(repoDir, p) : path.relative(realOr(repoDir), p);
  return r.split(path.sep).join('/');
}

// err.message, and the temporary file publishFile could not remove (relative to repoDir).
function publishError(err, repoDir) {
  return err.tempFile ? `${err.message} (temporary file ${repoRelative(repoDir, err.tempFile)} was left behind)` : err.message;
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readJson(file) {
  return JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// '' when an item of that kind, or a 'plugin', can have that name, else why not. The name of a skill or a plugin is its
// folder's, and lib/teamLinks.js refuses a SKILL.md directly in a folder with a skipped name (`venv` is the only one that
// nameError accepts).
function itemNameError(kind, name) {
  const bad = kind === 'mcp' ? serverNameError(name) : nameError(name);
  if (bad || !['skill', 'plugin'].includes(kind) || !SKIPPED.has(name)) {
    return bad;
  }
  return `A ${kind} can't be named ${name}: that name is for folders that npm, Python or direnv make.`;
}

// '' when the plugin has no file that a new item of that kind and name would clash with, else why not.
// A command or agent rename may prefix the validated leaf name with its existing POSIX subfolder.
function clashError(pluginDir, kind, name, neutral = false) {
  for (const raw of EXISTING[kind](name)) {
    const rel = cursorPath(raw, neutral);
    if (exists(path.join(pluginDir, ...rel.split('/')))) {
      return `${rel} already exists`;
    }
  }
  return '';
}

// Writes the file of a new skill, rule, command or agent in the plugin folder: { file } (absolute) or { error }.
// `repoDir` (default: the plugin folder) is the repository the file must stay in.
function createItem(pluginDir, kind, name, description, repoDir = pluginDir) {
  const bad = itemNameError(kind, name);
  if (bad) {
    return { error: bad };
  }
  const location = pluginLocation(repoDir);
  if (location.error) {
    return location;
  }
  const clash = clashError(pluginDir, kind, name, location.neutral);
  if (clash) {
    return { error: clash };
  }
  const { rel, text } = itemFile(kind, name, description);
  const file = path.join(pluginDir, cursorPath(rel, location.neutral));
  const badDest = destinationError(repoDir, file);
  if (badDest) {
    return { error: badDest };
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { flag: 'wx' });
  } catch (err) {
    return { error: err.message };
  }
  return { file };
}

// The words of a command line: split on whitespace, "..." keeps spaces together (backslashes are plain characters).
// null when a double quote is not closed.
function splitCommandLine(text) {
  const parts = [];
  let current = '';
  let has = false;
  let quoted = false;
  for (const c of String(text)) {
    if (c === '"') {
      quoted = !quoted;
      has = true;
    } else if (!quoted && /\s/.test(c)) {
      if (has) {
        parts.push(current);
        current = '';
        has = false;
      }
    } else {
      current += c;
      has = true;
    }
  }
  if (quoted) {
    return null;
  }
  if (has) {
    parts.push(current);
  }
  return parts;
}

// The entry of an MCP server: a url, or a command line (the caller validated it).
function mcpEntry({ command, url }) {
  if (url) {
    return { url };
  }
  const parts = splitCommandLine(command);
  return { command: parts[0], ...(parts.length > 1 ? { args: parts.slice(1) } : {}) };
}

// '' when `name` can be a new server key of the parsed MCP file `obj` (named `fileName` in messages), else why not.
// Only a file whose servers are at the top level (no non-empty `mcpServers` object) restricts names.
function topLevelNameError(fileName, obj, name) {
  if (serverTable(obj)) {
    return '';
  }
  if (name === 'mcpServers') {
    return `"mcpServers" can't name a server in ${fileName}: its servers are at the top level, where that key would hold the whole server list`;
  }
  if (MCP_METADATA.includes(name.toLowerCase())) {
    return `${name} is a reserved key of ${fileName}: pick another name`;
  }
  if (Object.prototype.hasOwnProperty.call(obj, name)) {
    return `${fileName} already has a top-level "${name}": pick another name`;
  }
  return '';
}

// Adds a server to the plugin's mcp.json (or .mcp.json when only that exists): { file } (absolute) or { error }.
// `repoDir` (default: the plugin folder) is the repository the file must stay in.
function addMcpServer(pluginDir, name, entry, repoDir = pluginDir) {
  const bad = serverNameError(name);
  if (bad) {
    return { error: bad };
  }
  const location = pluginLocation(repoDir);
  if (location.error) {
    return location;
  }
  const names = ['mcp.json', '.mcp.json'].map((f) => cursorPath(f, location.neutral));
  const files = names.filter((f) => exists(path.join(pluginDir, f)));
  const targetName = files[0] || names[0];
  const read = {};
  for (const fileName of files) {
    try {
      const text = fs.readFileSync(path.join(pluginDir, fileName), 'utf8');
      read[fileName] = { text, obj: parseJsonc(text) };
    } catch (err) {
      read[fileName] = { err };
      continue;
    }
    if (mcpServerNames(read[fileName].obj).includes(name)) {
      return { error: `${fileName} already has a server named ${name}` };
    }
  }
  const file = path.join(pluginDir, targetName);
  const badDest = destinationError(repoDir, file);
  if (badDest) {
    return { error: badDest };
  }
  let out = JSON.stringify({ mcpServers: { [name]: entry } }, null, 2) + '\n';
  if (files.length > 0) {
    const { text, obj, err } = read[targetName];
    if (err) {
      return { error: `${targetName}: ${err.message}` };
    }
    if (!isPlainObject(obj)) {
      return { error: `${targetName} is not a JSON object` };
    }
    const useTable = serverTable(obj) || mcpServerNames(obj).length === 0;
    if (useTable && Object.prototype.hasOwnProperty.call(obj, 'mcpServers') && !isPlainObject(obj.mcpServers)) {
      return { error: `${targetName}: "mcpServers" is not an object` };
    }
    const badName = useTable ? '' : topLevelNameError(targetName, obj, name);
    if (badName) {
      return { error: badName };
    }
    try {
      if (!useTable) {
        out = jsonc.addMember(text, [], name, entry);
      } else if (Object.prototype.hasOwnProperty.call(obj, 'mcpServers')) {
        out = jsonc.addMember(text, ['mcpServers'], name, entry);
      } else {
        out = jsonc.addMember(text, [], 'mcpServers', { [name]: entry });
      }
    } catch (e) {
      return { error: `${targetName}: ${e.message}` };
    }
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    publishFile(file, out);
  } catch (err) {
    return { error: publishError(err, repoDir) };
  }
  return { file };
}

// Where the plugins of a repository live: { root, marketplace: null | { file, obj } } or { error }. marketplace is set
// only when marketplace.json lists the plugins (then a new plugin needs an entry there).
// The ids (without the repository name) that an item of that kind and name can have in a plugin.
function itemIds(pluginName, kind, name, neutral = false) {
  const paths = kind === 'mcp' ? [`mcp/${name}`] : EXISTING[kind](name);
  return paths.map((rel) => `${pluginName}/${cursorId(rel, neutral)}`);
}

// Paths and ids coincide except for server names and the single Hooks row.
function cursorId(rel, neutral) {
  return neutral && /^(agents\/|mcp\/|hooks$)/.test(rel) ? `cursor/${rel}` : rel;
}

// '' when none of `ids` is the old name of something renamed (`renamed` in marketplace.json), else why it can't be used again:
// the ticks saved under the old name would turn on the new item. from: the id that is renamed, which may get its old name back.
function oldNameError(repoDir, ids, from = '') {
  let renamed;
  try {
    const file = marketplaceFile(repoDir);
    renamed = exists(file) ? readJson(file)?.renamed : undefined;
  } catch (err) {
    return `marketplace.json: ${err.message}`;
  }
  const old = isPlainObject(renamed) ? ids.find((id) => Object.prototype.hasOwnProperty.call(renamed, id) && renamed[id] !== from) : undefined;
  return old === undefined ? '' : `${old} is the old name of ${renamed[old]}, and saved ticks still use it: choose another name`;
}

function pluginLocation(repoDir) {
  let obj;
  let file;
  let neutral;
  try {
    file = marketplaceFile(repoDir);
    if (!exists(file)) {
      return { root: repoDir, marketplace: null };
    }
    neutral = file === path.resolve(repoDir, NEUTRAL_MARKETPLACE);
    obj = readJson(file);
  } catch (err) {
    const bad = ['ETEAMLAYOUT', 'ETEAMLINK'].includes(err.code) && destinationError(repoDir, path.join(repoDir, CURSOR_MARKETPLACE));
    return { error: bad || `marketplace.json: ${err.message}` };
  }
  if (!neutral && obj && obj.plugins === undefined) {
    return { root: repoDir, marketplace: null };
  }
  if (obj && Array.isArray(obj.plugins)) {
    const pluginRoot = obj.metadata && typeof obj.metadata.pluginRoot === 'string' ? obj.metadata.pluginRoot : '';
    return { root: pluginRoot ? path.join(repoDir, pluginRoot) : repoDir, marketplace: { file, obj }, ...(neutral ? { neutral } : {}) };
  }
  return { error: 'marketplace.json: "plugins" is not an array' };
}

function realOr(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// Where `target` is below the folder `repoDir`: { root, rel }, else null. The repository folder can be reached through a
// link, and each of the two can spell it its own way: `root` is `target`'s spelling of it.
function belowRepo(repoDir, target) {
  const full = path.resolve(target);
  const own = path.resolve(repoDir);
  if (inside(own, full)) {
    return { root: own, rel: path.relative(own, full) };
  }
  const real = realOr(own);
  // from the top down: a link inside the repository that leads back to it must not pass for it
  const above = [full];
  while (path.dirname(above[0]) !== above[0]) {
    above.unshift(path.dirname(above[0]));
  }
  const root = above.find((dir) => realOr(dir) === real);
  return root === undefined ? null : { root, rel: path.relative(root, full) };
}

// '' when writing `target` stays inside the repository `repoDir` with no symbolic link on the way, else why not.
function destinationError(repoDir, target) {
  const found = belowRepo(repoDir, target);
  const shown = (found ? found.rel : path.relative(repoDir, path.resolve(target))).split(path.sep).join('/');
  if (!found) {
    return `${shown} is outside the repository`;
  }
  try {
    const link = linkOnPath(found.root, target);
    return link === null ? '' : `${link} is a symbolic link: nothing is written through one`;
  } catch (err) {
    return `${shown} can't be checked for symbolic links (${err.code || err.message})`;
  }
}

// '' when `dir` can be a plugin folder of the repository, else why not: it is the repository root, or a file can't be
// written there (a `..` in metadata.pluginRoot or a name, or a link on the way).
function pluginDirError(repoDir, dir) {
  if (belowRepo(repoDir, dir)?.rel === '') {
    return 'the plugin folder would be the repository root';
  }
  return destinationError(repoDir, dir);
}

// The folder for a new plugin and the checks that nothing is in its way: { dir, location } or { error }.
function placePlugin(repoDir, folder, name) {
  const location = pluginLocation(repoDir);
  if (location.error) {
    return { error: location.error };
  }
  const dir = path.join(location.root, folder);
  const badDir = pluginDirError(repoDir, dir);
  if (badDir) {
    const hint = path.resolve(location.root) !== path.resolve(repoDir) ? ' (see metadata.pluginRoot in marketplace.json)' : '';
    return { error: `${badDir}${hint}` };
  }
  if (location.marketplace) {
    const badFile = destinationError(repoDir, location.marketplace.file);
    if (badFile) {
      return { error: badFile };
    }
  }
  if (exists(dir)) {
    return { error: `${path.relative(repoDir, dir).split(path.sep).join('/')} already exists` };
  }
  const listed = location.marketplace && location.marketplace.obj.plugins.some((e) => e && e.name === name);
  if (listed || listPluginNames(repoDir).includes(name)) {
    return { error: `a plugin named ${name} already exists in this repository` };
  }
  const old = oldNameError(repoDir, [name]);
  if (old) {
    return { error: old };
  }
  return { dir, location };
}

// Lists the plugin in marketplace.json, when that file lists the plugins (else the file is not touched).
function addMarketplaceEntry(location, name, description, folder = name) {
  if (!location.marketplace) {
    return;
  }
  const { file, obj } = location.marketplace;
  obj.plugins.push({ name, source: `./${folder}`, ...(description ? { description } : {}) });
  publishFile(file, JSON.stringify(obj, null, 2) + '\n');
}

// Git needs a file to keep a plugin's folder, and a neutral marketplace that names a missing folder is refused.
function writeReadme(dir, name, description) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n${description ? `\n${description}\n` : ''}`);
}

// A new plugin folder in the repository, with its plugin.json: { dir } or { error }.
function createPlugin(repoDir, { name, description }) {
  const bad = itemNameError('plugin', name);
  if (bad) {
    return { error: bad };
  }
  const placed = placePlugin(repoDir, name, name);
  if (placed.error) {
    return { error: placed.error };
  }
  const { dir, location } = placed;
  const desc = String(description || '').trim();
  try {
    if (location.neutral) {
      writeReadme(dir, name, desc);
    } else {
      fs.mkdirSync(path.join(dir, '.cursor-plugin'), { recursive: true });
      const manifest = { name, ...(desc ? { description: desc } : {}), version: '0.1.0' };
      fs.writeFileSync(path.join(dir, '.cursor-plugin', 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
    }
    addMarketplaceEntry(location, name, desc);
  } catch (err) {
    removeTree(dir);
    return { error: publishError(err, repoDir) };
  }
  return location.neutral ? { dir, neutral: true } : { dir };
}

// Copies a plugin folder (a draft) into the repository, lists it in marketplace.json when that lists the plugins, then
// deletes the source: { dir, leftover? } or { error }. leftover: the source folder that could not be deleted.
function movePlugin(srcDir, pluginName, description, repoDir) {
  const folder = path.basename(srcDir);
  const placed = placePlugin(repoDir, folder, pluginName);
  if (placed.error) {
    return { error: placed.error };
  }
  const { dir, location } = placed;
  try {
    // before anything is copied: the draft stays whole
    const link = linkOnPath(path.dirname(srcDir), srcDir) !== null ? '' : linkOnDisk(srcDir, ['']);
    if (link !== null) {
      return { error: linkError(link ? `${folder}/${link}` : folder).message };
    }
    if (location.neutral) {
      const manifest = path.join(srcDir, '.cursor-plugin', 'plugin.json');
      if (exists(manifest) && Object.keys(readJson(manifest)).some((k) => !['name', 'description', 'version'].includes(k))) {
        return { error: 'This draft uses custom plugin.json fields. Move it by hand to preserve their meaning.' };
      }
      if (exists(path.join(srcDir, 'cursor'))) {
        return { error: 'This draft already contains a cursor folder. Move its contents by hand first.' };
      }
      fs.cpSync(srcDir, dir, { recursive: true, errorOnExist: true, force: false, filter: (file) => file !== manifest });
      for (const name of ['agents', 'hooks', 'mcp.json', '.mcp.json']) {
        const source = path.join(dir, name);
        if (exists(source)) {
          fs.mkdirSync(path.join(dir, 'cursor'), { recursive: true });
          fs.renameSync(source, path.join(dir, 'cursor', name));
        }
      }
      const metadata = path.join(dir, '.cursor-plugin');
      if (exists(metadata) && fs.readdirSync(metadata).length === 0) {
        fs.rmdirSync(metadata);
      }
      if (!fs.readdirSync(dir, { recursive: true, withFileTypes: true }).some((e) => !e.isDirectory())) {
        writeReadme(dir, pluginName, String(description || '').trim());
      }
      validateNeutralPlugin(dir);
    } else {
      fs.cpSync(srcDir, dir, { recursive: true, errorOnExist: true, force: false });
    }
  } catch (err) {
    removeTree(dir);
    return { error: err.message };
  }
  try {
    addMarketplaceEntry(location, pluginName, String(description || '').trim(), folder);
  } catch (err) {
    removeTree(dir);
    return { error: publishError(err, repoDir) };
  }
  const moved = location.neutral ? { dir, neutral: true } : { dir };
  try {
    removeTree(srcDir);
  } catch {
    return { ...moved, leftover: srcDir };
  }
  let stillListed = false;
  try {
    stillListed = fs.readdirSync(path.dirname(srcDir)).includes(path.basename(srcDir)); // delete pending included
  } catch {
    // the parent is gone: so is the draft
  }
  return stillListed ? { ...moved, leftover: srcDir } : moved;
}

// The ids of a list of selected ids after the plugin `from` became `to`: its own id and its items' ids change.
function renameIds(list, from, to) {
  const out = list.map((id) => {
    if (id === from) {
      return to;
    }
    return id.startsWith(`${from}/`) ? `${to}/${id.slice(from.length + 1)}` : id;
  });
  return [...new Set(out)].sort();
}

module.exports = {
  KINDS,
  NAME_RULE,
  SERVER_RULE,
  nameError,
  serverNameError,
  itemNameError,
  itemIds,
  cursorId,
  oldNameError,
  yamlScalar,
  itemFile,
  clashError,
  createItem,
  splitCommandLine,
  mcpEntry,
  addMcpServer,
  topLevelNameError,
  pluginLocation,
  destinationError,
  pluginDirError,
  createPlugin,
  movePlugin,
  renameIds,
  declaredPathsError,
  publishFile,
  publishError,
  repoRelative,
  exists,
  readJson,
};
