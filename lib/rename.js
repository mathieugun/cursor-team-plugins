'use strict';

// Renaming a plugin or one of its items (skill, rule, command, agent, MCP server) inside a repository, and the record
// of the rename in the repository's marketplace.json ("renamed": { "<old id>": "<new id>" }, ids without the repository
// name; the ids a preset of "teamPresets" names follow the rename too). Pure: never requires vscode. Errors are
// returned as { error: '<message>' }, never thrown; every check is made before the first file changes, and a failure
// after that puts back what was changed, and the error names what could not be put back.

const fs = require('fs');
const path = require('path');
const { actionFiles, inside, listPluginNames, mcpServerNames, serverTable } = require('./catalog');
const {
  KINDS,
  itemNameError,
  clashError,
  oldNameError,
  pluginLocation,
  pluginDirError,
  destinationError,
  topLevelNameError,
  exists,
  readJson,
  publishFile,
  repoRelative,
} = require('./authoring');
const { marketplaceFile, cursorPath } = require('./layout');
const { parseJsonc } = require('./checks');
const jsonc = require('./jsonc');
const oc = require('./openCode');
const { renamePresetIds } = require('./presets');
const { renameSkillName } = require('./share');

const SAME_NAME = 'That is already its name.';
const MCP_FILES = ['.mcp.json', 'mcp.json'];

function namePrefixLength(kind, name) {
  return kind === 'command' || kind === 'agent' ? name.lastIndexOf('/') + 1 : 0;
}

// The text of an item's file after its rename: its `name` follows when it was the old one.
function renamedText(text, oldName, newName) {
  return oldName ? renameSkillName(text, oldName, newName) : text;
}

// Directory aliases expose the same directory entry under multiple selection IDs. File links are separate entries.
function hasActionAlias(pluginDir, file) {
  let manifest;
  try {
    manifest = readJson(path.join(pluginDir, '.cursor-plugin', 'plugin.json'));
  } catch {
    // The catalog uses the default paths when this manifest cannot be read.
  }
  const root = fs.realpathSync(pluginDir);
  const parent = fs.realpathSync(path.dirname(file));
  return ['commands', 'agents'].some((folder) => manifest?.[folder] === undefined &&
    actionFiles(pluginDir, root, folder).some((candidate) =>
      path.relative(file, candidate) !== '' && path.basename(candidate) === path.basename(file) &&
      path.relative(parent, fs.realpathSync(path.dirname(candidate))) === ''));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function posix(p) {
  return p.split(path.sep).join('/');
}

const rel = (root, p) => posix(path.relative(root, p));

const { CHILD_SUFFIX } = require('./repos');

// The map of renames after oldId became newId (ids without the repository name), as a new object:
// 1. every entry but the key newId (that id is live again), 2. a value equal to oldId, or an item of oldId
// (when renaming a plugin and not claimed by another plugin), follows to newId,
// 3. an entry whose value is now its key is dropped (a rename back), 4. oldId -> newId.
function recordRename(renamed, oldId, newId, { isPlugin = true, otherPlugins = [] } = {}) {
  const others = otherPlugins.filter((p) => p !== oldId);
  const claimedByOther = (v) => others.some((p) => v === p || (v.startsWith(`${p}/`) && CHILD_SUFFIX.test(v.slice(p.length + 1))));
  const out = {};
  for (const [key, value] of Object.entries(renamed || {})) {
    if (key === newId) {
      continue;
    }
    let v = value;
    if (v === oldId) {
      v = newId;
    } else if (isPlugin && typeof v === 'string' && !claimedByOther(v) && v.startsWith(`${oldId}/`) && CHILD_SUFFIX.test(v.slice(oldId.length + 1))) {
      v = newId + v.slice(oldId.length);
    }
    if (v !== key) {
      out[key] = v;
    }
  }
  out[oldId] = newId;
  return out;
}

function renamedError(obj) {
  return obj.renamed !== undefined && !isPlainObject(obj.renamed) ? 'marketplace.json: "renamed" is not an object' : '';
}

// The marketplace.json to record a rename in: { file, obj } ({} when the file is missing) or { error }.
function readForRecord(repoDir) {
  let file;
  try {
    file = marketplaceFile(repoDir);
  } catch (err) {
    return { error: err.message };
  }
  const badFile = destinationError(repoDir, file);
  if (badFile) {
    return { error: badFile };
  }
  let obj = {};
  if (exists(file)) {
    try {
      obj = readJson(file);
    } catch (err) {
      return { error: `marketplace.json: ${err.message}` };
    }
    if (!isPlainObject(obj)) {
      return { error: 'marketplace.json is not a JSON object' };
    }
  }
  const bad = renamedError(obj);
  return bad ? { error: bad } : { file, obj };
}

// Writes marketplace.json, the last write of a rename (nothing after it can fail, so it has no undo step). A folder it
// had to create is removed again when the write fails.
function writeMarketplace(file, obj) {
  const dir = path.dirname(file);
  const madeDir = !exists(dir);
  fs.mkdirSync(dir, { recursive: true });
  try {
    publishFile(file, JSON.stringify(obj, null, 2) + '\n');
  } catch (err) {
    if (madeDir) {
      try {
        fs.rmdirSync(dir);
      } catch {
        // not empty (a temporary file left behind is reported) or gone
      }
    }
    throw err;
  }
}

// Puts back what a rename changed (latest first) and builds its error: { error }.
// undo: steps { run, left }: run() puts one change back, left() says what stays changed when run threw (called once
// every step has run: a path may depend on a later step); a step that moved a folder or file also has
// moved: { now, back } (where it is, where run() puts it).
function failure(err, undo, repo) {
  const failed = [];
  const undone = [];
  for (const step of [...undo].reverse()) {
    try {
      step.run();
      undone.push(step);
    } catch (e) {
      failed.push({ step, e });
    }
  }
  // where a temporary file is now: a folder moved back took it along
  const where = (p) => {
    const move = !exists(p) && undone.find((s) => s.moved && inside(s.moved.now, p));
    return move ? path.join(move.moved.back, path.relative(move.moved.now, p)) : p;
  };
  const temp = (e) => (e.tempFile ? [`temporary file ${repoRelative(repo, where(e.tempFile))} was left behind`] : []);
  const left = [...temp(err), ...failed.flatMap(({ step, e }) => [step.left(), ...temp(e)])];
  return {
    error: left.length === 0
      ? `Rename failed, nothing was changed: ${err.message}`
      : `Rename failed: ${err.message}. Not undone: ${left.join('; ')}.`,
  };
}

// The text of an OpenCode version after its agent's rename: { text } or { error }. Its name changes when it was the old one, and
// nothing else ever does.
function renamedVersion(text, oldName, newName) {
  const { agent } = oc.parseAgent(text);
  if (!agent || !agent.name || agent.name !== oldName) {
    return { text };
  }
  const next = renameSkillName(text, oldName, newName);
  const same = JSON.stringify({ ...agent, name: newName }) === JSON.stringify(oc.parseAgent(next).agent);
  return same ? { text: next } : { error: `write its name as \`name: ${oldName}\` first` };
}

// What the rename of an agent or a server changes in the plugin's `opencode/` folder, every check made: { error } or
// { move: [from, to] or null, writes: [{ file, buf (as it is), text }] }, with `file` where the file is after the move.
// Nothing for a plugin without the files. The hashes of converted.json follow only when they were those of the files before
// the rename: an outdated or hand-edited version stays so. from, to: the agent's Cursor file before and after.
function openCodeRename({ pluginDir, repo, kind, name, oldName, newName, from, to, neutral }) {
  const at = (rel) => path.join(pluginDir, ...rel.split('/'));
  const agent = kind === 'agent';
  const recordFile = at(oc.RECORD_FILE);
  const serversFile = at(oc.SERVERS_FILE);
  const relOld = agent ? oc.agentRel(pluginDir, from, neutral) : name;
  const relNew = agent ? oc.agentRel(pluginDir, to, neutral) : newName;
  const versionOld = agent ? at(oc.agentOutput(relOld)) : serversFile;
  const versionNew = agent ? at(oc.agentOutput(relNew)) : serversFile;
  if (!exists(at(oc.FOLDER))) {
    return { move: null, writes: [] };
  }
  for (const file of [at(oc.FOLDER), versionOld, versionNew, recordFile]) {
    const bad = destinationError(repo, file);
    if (bad) {
      return { error: bad };
    }
  }
  const read = (file) => (exists(file) ? fs.readFileSync(file) : null);
  const taken = (file) => ({ error: `${rel(repo, file)} ${agent ? 'already exists' : `already has a server named ${newName}`}` });

  let record = null;
  let recordBuf = null;
  let move = null;
  const writes = [];
  try {
    recordBuf = read(recordFile);
    if (recordBuf) {
      const parsed = oc.parseRecord(recordBuf.toString('utf8'));
      if (parsed.error) {
        return { error: `${rel(repo, recordFile)} can't be used: ${parsed.error}. Fix or delete it first.` };
      }
      record = parsed.record;
    }
    const table = agent ? 'agents' : 'servers';
    const entry = record && Object.prototype.hasOwnProperty.call(record[table], relOld) ? record[table][relOld] : null;
    if (record && Object.keys(record[table]).some((key) => key !== relOld &&
      (agent ? oc.outputKey(key) === oc.outputKey(relNew) : key === relNew))) {
      return { error: `${relNew} already has a conversion record. Resolve that conversion first.` };
    }
    if (!entry) {
      return { move, writes };
    }
    let { source, written } = entry;
    if (agent) {
      const misnamed = oc.spellingError(fs, pluginDir, oc.agentOutput(relOld)) ||
        oc.spellingError(fs, pluginDir, oc.agentOutput(relNew), oc.agentOutput(relOld));
      if (misnamed) {
        return { error: `${misnamed}. Fix it first.` };
      }
      // the same file, when only the case changes on a disk that ignores it
      if (oc.outputKey(relOld) !== oc.outputKey(relNew) && exists(versionNew)) {
        return taken(versionNew);
      }
      const newText = renamedText(fs.readFileSync(from, 'utf8'), oldName, newName);
      if (source === oc.textHash(fs.readFileSync(from, 'utf8'))) {
        source = oc.textHash(newText);
      }
      const buf = read(versionOld);
      if (buf) {
        const text = buf.toString('utf8');
        const { error, text: next } = renamedVersion(text, oldName, newName);
        if (error) {
          return { error: `${rel(repo, versionOld)}: ${error}` };
        }
        move = [versionOld, versionNew];
        if (next !== text) {
          writes.push({ file: versionNew, buf, text: next });
          if (written === oc.textHash(text)) {
            written = oc.textHash(next);
          }
        }
      }
    } else {
      const buf = read(serversFile);
      if (buf) {
        const text = buf.toString('utf8');
        const parsed = oc.parseServersFile(text);
        if (parsed.error) {
          return { error: `${rel(repo, serversFile)}: ${parsed.error}. Fix it first.` };
        }
        if (Object.prototype.hasOwnProperty.call(parsed.servers, newName)) {
          return taken(serversFile);
        }
        if (Object.prototype.hasOwnProperty.call(parsed.servers, name)) {
          writes.push({ file: serversFile, buf, text: jsonc.renameKey(text, ['servers'], name, newName) });
        }
      }
    }
    // A server's hashes are of its entry, which a rename leaves as it is.
    const rest = Object.entries(record[table]).filter(([key]) => key !== relOld);
    const next = { ...record, [table]: Object.fromEntries([...rest, [relNew, { source, written }]]) };
    writes.push({ file: recordFile, buf: recordBuf, text: oc.recordText(next) });
  } catch (err) {
    return { error: err.message };
  }
  return { move, writes };
}

// Renames a skill, rule, command, agent or MCP server of a plugin: { id, file } (id without the repository name; file:
// the item's new file) or { error }.
// item: { pluginDir, pluginName, kind, name, file }; record: write the record in marketplace.json.
function renameItem(item, newNameRaw, { repoDir, record } = {}) {
  const { pluginDir, pluginName, kind, name, file } = item;
  const repo = repoDir || pluginDir; // the repository every written path must stay in
  const actionFile = kind === 'command' || kind === 'agent';
  const oldName = name.slice(namePrefixLength(kind, name));
  const newName = String(newNameRaw).trim();
  const bad = itemNameError(kind, newName);
  if (bad) {
    return { error: bad };
  }
  if (newName === oldName) {
    return { error: SAME_NAME };
  }

  const location = pluginLocation(repo);
  if (location.error) {
    return location;
  }
  const { neutral } = location;
  let oldId;
  let newId;
  let from;
  let to;
  let mcpTargets = [];
  if (kind === 'mcp') {
    const prefix = neutral ? `${pluginName}/cursor/mcp` : `${pluginName}/mcp`;
    oldId = `${prefix}/${name}`;
    newId = `${prefix}/${newName}`;
    const parsed = [];
    for (const fileName of MCP_FILES) {
      const full = path.join(pluginDir, cursorPath(fileName, neutral));
      if (!exists(full)) {
        continue;
      }
      let buf;
      let text;
      let obj;
      try {
        buf = fs.readFileSync(full);
        text = buf.toString('utf8');
        obj = parseJsonc(text);
      } catch {
        continue; // the catalog skipped it too
      }
      if (!isPlainObject(obj)) {
        continue;
      }
      parsed.push({ fileName, full, buf, text, obj });
    }
    for (const p of parsed) {
      if (mcpServerNames(p.obj).includes(newName)) {
        return { error: `${p.fileName} already has a server named ${newName}` };
      }
    }
    mcpTargets = parsed.filter((p) => mcpServerNames(p.obj).includes(name));
    if (mcpTargets.length === 0) {
      return { error: `no MCP file of ${pluginName} has a server named ${name}` };
    }
    for (const t of mcpTargets) {
      const badName = topLevelNameError(t.fileName, t.obj, newName);
      if (badName) {
        return { error: badName };
      }
    }
    for (const t of mcpTargets) {
      const badDest = destinationError(repo, t.full);
      if (badDest) {
        return { error: badDest };
      }
    }
  } else {
    const folder = cursorPath(KINDS[kind].folder, neutral);
    const kindDir = path.join(pluginDir, folder);
    if (actionFile && !inside(kindDir, path.dirname(file))) {
      return { error: `The ${kind} file must be inside ${folder}/.` };
    }
    const subfolder = actionFile ? posix(path.relative(kindDir, path.dirname(file))) : '';
    const newLocalName = subfolder ? `${subfolder}/${newName}` : newName;
    const clash = clashError(pluginDir, kind, newLocalName, neutral);
    if (clash) {
      return { error: clash };
    }
    if (kind === 'skill') {
      from = path.dirname(file);
      const oldFolder = path.basename(from);
      to = path.join(pluginDir, 'skills', newName);
      oldId = `${pluginName}/skills/${oldFolder}`;
      newId = `${pluginName}/skills/${newName}`;
    } else {
      from = file;
      const base = path.basename(file);
      const ext = path.extname(base) || (oldName === '' && base.startsWith('.') ? base : '');
      to = path.join(path.dirname(file), `${newName}${ext}`);
      const prefix = subfolder ? `${pluginName}/${folder}/${subfolder}/` : `${pluginName}/${folder}/`;
      oldId = `${prefix}${base}`;
      newId = `${prefix}${newName}${ext}`;
    }
    // a skill's SKILL.md is rewritten after the move: a link there would lead the write outside
    const written = kind === 'skill' ? [from, to, path.join(from, 'SKILL.md')] : [from, to];
    for (const p of written) {
      const badDest = destinationError(repo, p);
      if (badDest) {
        return { error: badDest };
      }
    }
    if (actionFile) {
      try {
        if (!fs.statSync(from).isFile()) {
          return { error: `The ${kind} source must be a file.` };
        }
        if (hasActionAlias(pluginDir, from)) {
          return { error: `Rename would also change another path to this ${kind} through a directory link.` };
        }
      } catch (err) {
        return { error: err.message };
      }
    }
  }

  let openCode = { move: null, writes: [] };
  if (kind === 'agent' || kind === 'mcp') {
    openCode = openCodeRename({ pluginDir, repo, kind, name, oldName, newName, from, to, neutral });
    if (openCode.error) {
      return { error: openCode.error };
    }
  }

  let market = null;
  let paired;
  if (record) {
    market = readForRecord(repoDir);
    const error = market.error || oldNameError(repoDir, [newId], oldId);
    if (error) {
      return { error };
    }
    if (openCode.writes.length) {
      const outputId = (file, server) => kind === 'agent'
        ? `${pluginName}/${oc.agentOutput(oc.agentRel(pluginDir, file, neutral))}`
        : `${pluginName}/opencode/mcp/${server}`;
      paired = [outputId(from, name), outputId(to, newName)];
      const old = oldNameError(repoDir, [paired[1]], paired[0]);
      if (old) {
        return { error: old };
      }
    }
  }

  const undo = [];
  let resultFile;
  try {
    if (kind === 'mcp') {
      for (const t of mcpTargets) {
        publishFile(t.full, jsonc.renameKey(t.text, serverTable(t.obj) ? ['mcpServers'] : [], name, newName));
        undo.push({
          run: () => publishFile(t.full, t.buf),
          left: () => `${rel(repo, t.full)} has the server named ${newName}`,
        });
      }
      resultFile = mcpTargets[0].full;
    } else {
      fs.renameSync(from, to);
      undo.push({
        run: () => fs.renameSync(to, from),
        moved: { now: to, back: from },
        left: () => `${rel(repo, to)} was not moved back to ${rel(repo, from)}`,
      });
      const textFile = kind === 'skill' ? path.join(to, 'SKILL.md') : to;
      const backFile = kind === 'skill' ? path.join(from, 'SKILL.md') : from; // where it is once the move is undone
      const buf = fs.readFileSync(textFile);
      const text = buf.toString('utf8');
      const next = renamedText(text, kind === 'skill' ? path.basename(from) : oldName, newName);
      if (next !== text) {
        publishFile(textFile, next);
        undo.push({
          run: () => publishFile(textFile, buf),
          left: () => `${rel(repo, exists(textFile) ? textFile : backFile)} still has the name ${newName}`,
        });
      }
      resultFile = textFile;
    }
    if (openCode.move) {
      const [was, now] = openCode.move;
      fs.renameSync(was, now);
      undo.push({
        run: () => fs.renameSync(now, was),
        moved: { now, back: was },
        left: () => `${rel(repo, now)} was not moved back to ${rel(repo, was)}`,
      });
    }
    for (const { file: written, buf, text } of openCode.writes) {
      publishFile(written, text);
      undo.push({
        run: () => publishFile(written, buf),
        left: () => `${rel(repo, written)} still names ${newName}`,
      });
    }
    if (market) {
      for (const [before, after] of [[oldId, newId], ...(paired ? [paired] : [])]) {
        market.obj.renamed = recordRename(market.obj.renamed, before, after, { isPlugin: false });
        if (market.obj.teamPresets !== undefined) {
          market.obj.teamPresets = renamePresetIds(market.obj.teamPresets, before, after, { isPlugin: false });
        }
      }
      writeMarketplace(market.file, market.obj);
    }
  } catch (err) {
    return failure(err, undo, repo);
  }
  return { id: newId, file: resultFile };
}

// Renames a plugin: its folder, its plugin.json name and its marketplace.json entry: { id, dir } (id without the
// repository name) or { error }. plugin: { dir, pluginName }.
function renamePlugin(plugin, newNameRaw, { repoDir, record } = {}) {
  const newName = String(newNameRaw).trim();
  const bad = itemNameError('plugin', newName);
  if (bad) {
    return { error: bad };
  }
  if (newName === plugin.pluginName) {
    return { error: SAME_NAME };
  }
  const location = pluginLocation(repoDir);
  if (location.error) {
    return { error: location.error };
  }
  const real = (p) => {
    let r;
    try {
      r = fs.realpathSync(p);
    } catch {
      r = path.resolve(p);
    }
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  if (real(plugin.dir) === real(repoDir)) {
    return {
      error: `${plugin.pluginName} is the repository's root folder (source "." in marketplace.json): renaming it would move the whole clone, and Cursor names a plugin after its folder, so it can't be renamed.`,
    };
  }
  if (real(plugin.dir) === real(location.root)) {
    return {
      error: `${plugin.pluginName} is the folder of metadata.pluginRoot in marketplace.json: renaming it would move every plugin below it, so it can't be renamed.`,
    };
  }
  const newDir = path.join(path.dirname(plugin.dir), newName);
  const badDir = pluginDirError(repoDir, newDir);
  if (badDir) {
    return { error: badDir };
  }
  if (exists(newDir)) {
    return { error: `${posix(path.relative(repoDir, newDir))} already exists` };
  }
  const listed = location.marketplace && location.marketplace.obj.plugins.some((e) => e && e.name === newName);
  if (listed || listPluginNames(repoDir).includes(newName)) {
    return { error: `a plugin named ${newName} already exists in this repository` };
  }
  const old = record ? oldNameError(repoDir, [newName], plugin.pluginName) : '';
  if (old) {
    return { error: old };
  }

  const manifestFile = path.join(plugin.dir, '.cursor-plugin', 'plugin.json');
  let manifest = null;
  if (exists(manifestFile)) {
    const badFile = destinationError(repoDir, manifestFile);
    if (badFile) {
      return { error: badFile };
    }
    try {
      manifest = readJson(manifestFile);
    } catch (err) {
      return { error: `plugin.json: ${err.message}` };
    }
    if (!isPlainObject(manifest)) {
      return { error: 'plugin.json is not a JSON object' };
    }
  }

  let market = null;
  if (location.marketplace) {
    const badFile = destinationError(repoDir, location.marketplace.file);
    if (badFile) {
      return { error: badFile };
    }
    market = { file: location.marketplace.file, obj: location.marketplace.obj };
    const badRenamed = record ? renamedError(market.obj) : '';
    if (badRenamed) {
      return { error: badRenamed };
    }
    const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    const entry = market.obj.plugins.find((e) => {
      if (!isPlainObject(e)) {
        return false;
      }
      const src = typeof e.source === 'string' ? e.source : isPlainObject(e.source) ? e.source.path : undefined;
      return typeof src === 'string' && key(path.resolve(location.root, src)) === key(plugin.dir);
    });
    if (!entry) {
      return { error: `marketplace.json has no entry for ${path.basename(plugin.dir)}` };
    }
    entry.name = newName;
    const source = `./${posix(path.relative(location.root, newDir))}`;
    if (isPlainObject(entry.source)) {
      entry.source.path = source;
    } else {
      entry.source = source;
    }
  } else if (record) {
    market = readForRecord(repoDir);
    if (market.error) {
      return { error: market.error };
    }
  }
  const otherPlugins = market
    ? (Array.isArray(market.obj.plugins) ? market.obj.plugins.map((p) => (typeof p?.name === 'string' ? p.name : '')).filter(Boolean) : [])
    : [];
  if (record) {
    market.obj.renamed = recordRename(market.obj.renamed, plugin.pluginName, newName, { otherPlugins });
  }
  if (market && market.obj.teamPresets !== undefined) {
    market.obj.teamPresets = renamePresetIds(market.obj.teamPresets, plugin.pluginName, newName, { otherPlugins });
  }

  const undo = [];
  try {
    fs.renameSync(plugin.dir, newDir);
    undo.push({
      run: () => fs.renameSync(newDir, plugin.dir),
      moved: { now: newDir, back: plugin.dir },
      left: () => `${rel(repoDir, newDir)} was not moved back to ${rel(repoDir, plugin.dir)}`,
    });
    if (manifest) {
      const next = Object.prototype.hasOwnProperty.call(manifest, 'name') ? { ...manifest, name: newName } : { name: newName, ...manifest };
      const movedManifest = path.join(newDir, '.cursor-plugin', 'plugin.json');
      const buf = fs.readFileSync(movedManifest);
      publishFile(movedManifest, JSON.stringify(next, null, 2) + '\n');
      undo.push({
        run: () => publishFile(movedManifest, buf),
        left: () => `${rel(repoDir, exists(movedManifest) ? movedManifest : manifestFile)} still names ${newName}`,
      });
    }
    if (market) {
      writeMarketplace(market.file, market.obj);
    }
  } catch (err) {
    return failure(err, undo, repoDir);
  }
  return { id: newName, dir: newDir };
}

module.exports = { namePrefixLength, recordRename, renameItem, renamePlugin };
