'use strict';

// One-way snapshots of managed clones: `snapshots/<repository key>/<plugin folder>/<id>/`, one per version of each ticked
// plugin, so that a change of one leaves the paths of the others, and what runs from them. A published one is never written
// to again: an update builds another, and resolved.json, replaced in one step, says which is current. Never writes back to clones; enforces pausing.pauseStateMatches and held-script safety.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { keyOfDisk } = require('../lib/codeVersions');
const { removeTree } = require('../lib/fsUtil');
const { makeGit } = require('../lib/git');
const pausing = require('../lib/pausing');
const repos = require('../lib/repos');
const { noteReadError, readStrictly } = require('../lib/strictRead');
const { SKIPPED, gitBlobOid, linkError, linkOnPath } = require('../lib/teamLinks');

const NOT_COPIED = new Set(['.git', 'node_modules', '__pycache__']);
const KEEP_MS = 7 * 24 * 60 * 60 * 1000; // how long a replaced snapshot stays, for the sessions that know its paths

function sha(algo, data) {
  return crypto.createHash(algo).update(data).digest('hex');
}

// The folder of a plugin in a snapshot.
function pluginFolder(pluginName) {
  const name = String(pluginName || '');
  return `${repos.safeFs(name).slice(0, 32) || 'plugin'}-${sha('sha1', name).slice(0, 8)}`;
}

// Never used twice: a session may still read the folder an earlier publication named.
function newId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

// The files below a plugin's folder: Map path -> { full, mode }. Throws when a folder or a file can't be read, and on a
// symbolic link, also one created since the repository was checked. The plugin folder and those above it are looked at
// first: listing a folder that became a link would follow it. A `venv` is left out only when it is a Python environment: a
// folder of ordinary files can have that name. The repository rule doesn't look below one (lib/teamLinks.js): a link there is left out.
function listSourceFiles(pluginDir, repoDir) {
  const above = linkOnPath(repoDir, pluginDir);
  if (above !== null) {
    throw linkError(above);
  }
  const files = new Map();
  const walk = (dir, relDir, linksAllowed) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isSymbolicLink() && e.name !== '.git') {
        if (!linksAllowed) {
          throw linkError(path.relative(repoDir, full).split(path.sep).join('/'));
        }
      } else if (NOT_COPIED.has(e.name)) {
        // never copied
      } else if (e.isDirectory()) {
        const unchecked = SKIPPED.has(e.name);
        if (!unchecked || !fs.existsSync(path.join(full, 'pyvenv.cfg'))) {
          walk(full, rel, linksAllowed || unchecked);
        }
      } else if (e.isFile()) {
        files.set(rel, { full, mode: fs.statSync(full).mode });
      }
    }
  };
  walk(pluginDir, '', false);
  return files;
}

function writeSnapshotFile(file, bytes, exec) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  if (process.platform !== 'win32') {
    fs.chmodSync(file, exec ? 0o755 : 0o644);
  }
}

function filesEqualAndModeMatches(dest, srcBytes, srcExec) {
  let existing;
  let stat;
  try {
    stat = fs.lstatSync(dest);
    if (!stat.isFile()) {
      return false;
    }
    existing = fs.readFileSync(dest);
  } catch {
    return false;
  }
  if (!existing.equals(srcBytes)) {
    return false;
  }
  if (process.platform !== 'win32') {
    const destExec = (stat.mode & 0o111) !== 0;
    if (destExec !== Boolean(srcExec)) {
      return false;
    }
  }
  return true;
}

// The paths of everything below a folder that isn't a folder. Python's cache is left out: a server writes one next to its
// script, and a new snapshot at each sync would restart it.
function listFiles(top) {
  const out = [];
  const walk = (dir, relDir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name !== '__pycache__') {
          walk(path.join(dir, e.name), rel);
        }
      } else {
        out.push(rel);
      }
    }
  };
  walk(top, '');
  return out;
}

// The path in `held` (as git spells it) of a file of the clone, or null. keyOf: keyOfDisk of the plugin's folder. The disk can
// spell it differently: macOS puts a file of `cafe\u0301/` and one of `caf\u00e9/` in the same folder.
function buildHeldLookup(held, keyOf) {
  if (!held || held.size === 0) {
    return null;
  }
  const byKey = new Map([...held].map((rel) => [keyOf(rel), rel]));
  return (rel) => byKey.get(keyOf(rel)) ?? null;
}

// The last accepted version of a held file, which a project gets in place of the clone's, or null (pausing.acceptedVersion).
// heldKey: its path in the plugin as git spells it. current: the file that the current snapshot has, if there is one.
function acceptedFile({ run, repoDir, plugin, record, cloneKey, heldKey, current = '' }) {
  const agentFile = plugin.heldAgents?.get(heldKey); // as git spells it, which its key counts
  return pausing.acceptedVersion({
    run,
    repoDir,
    record,
    cloneKey,
    repoRel: agentFile || (plugin.path ? `${plugin.path}/${heldKey}` : heldKey),
    agent: Boolean(agentFile),
    current,
  });
}

// The files a plugin gets, as { rel, bytes, exec }. An uncommitted edit in the clone is the user's own work and is copied
// like the rest, as in Cursor (lib/materialize.js); a held script or agent takes nothing from the clone, edited or not: it
// gets the accepted version of `currentDir` (the plugin in the current snapshot), else the last accepted one in git, else it
// is left out.
async function* wantedFiles({ gitPath, repoDir, plugin, currentDir, record, cloneKey }) {
  const run = makeGit(gitPath);
  const heldLookup = buildHeldLookup(plugin.held, keyOfDisk(plugin.dir));
  for (const [rel, src] of listSourceFiles(plugin.dir, repoDir)) {
    const heldKey = heldLookup ? heldLookup(rel) : null;
    const wanted = heldKey
      ? await acceptedFile({ run, repoDir, plugin, record, cloneKey, heldKey, current: currentDir ? path.join(currentDir, ...rel.split('/')) : '' })
      : { bytes: fs.readFileSync(src.full), exec: (src.mode & 0o111) !== 0 };
    if (wanted) {
      yield { rel, ...wanted };
    }
  }
}

// Whether a snapshot holds exactly what it should. Read each time rather than remembered: an agent or a script can write
// to a snapshot, and its files must not stay changed.
async function isUpToDate(currentDir, options) {
  if (!currentDir || !fs.existsSync(currentDir)) {
    return false;
  }
  let extra;
  try {
    extra = new Set(listFiles(currentDir));
  } catch {
    return false; // damaged: a new one replaces it
  }
  for await (const { rel, bytes, exec } of wantedFiles({ ...options, currentDir })) {
    if (!extra.delete(rel) || !filesEqualAndModeMatches(path.join(currentDir, ...rel.split('/')), bytes, exec)) {
      return false;
    }
  }
  return extra.size === 0;
}

// The snapshot of one plugin ({ name, dir, path, held, heldAgents }): { ok: true, id }, the current one when nothing changed,
// else a new one, which nothing uses before resolved.json names it. Or { ok: false } with `stale` or
// `unverifiable`. Call it under the checkout lock.
async function prepareSnapshot({
  gitPath = 'git',
  repoDir,
  pluginSnapshotsDir,
  currentId = '',
  plugin,
  record = null,
  cloneKey = '',
  checkout = '',
  recordFile = '',
  acceptedRevision = null,
  readHead,
  verifyPauseState = true,
}) {
  if (verifyPauseState && (!recordFile || !checkout || !record)) {
    return { ok: false, stale: false, unverifiable: true };
  }
  const stateCheck = () =>
    !verifyPauseState || pausing.pauseStateMatches({ repoDir, checkout, recordFile, acceptedRevision, readHead });
  if (!stateCheck()) {
    return { ok: false, stale: true };
  }

  const currentDir = currentId && path.join(pluginSnapshotsDir, currentId);
  const options = { gitPath, repoDir, plugin, record, cloneKey };
  let id = currentId;
  if (!(await isUpToDate(currentDir, options))) {
    id = newId();
    const root = path.join(pluginSnapshotsDir, id);
    fs.mkdirSync(root, { recursive: true });
    for await (const { rel, bytes, exec } of wantedFiles({ ...options, currentDir })) {
      writeSnapshotFile(path.join(root, ...rel.split('/')), bytes, exec);
    }
  }
  return stateCheck() ? { ok: true, id } : { ok: false, stale: true };
}

// The replaced snapshots to keep, as { '<repository key>/<plugin folder>/<id>': when it was replaced }: those of the last 7
// days, and the latest of each plugin that has a current one. `previous` and `current`: '<repository key>/<plugin folder>' ->
// id, before and after. `isConfigured`: whether a repository is still in the settings; nothing of a removed one stays.
function retiredSnapshots({ retired = {}, previous = {}, current, isConfigured, now = Date.now() }) {
  const all = { ...retired };
  for (const [key, id] of Object.entries(previous)) {
    if (current[key] !== id) {
      all[`${key}/${id}`] = new Date(now).toISOString();
    }
  }
  const latest = new Set();
  const out = {};
  for (const [name, at] of Object.entries(all).sort((a, b) => (a[1] < b[1] ? 1 : -1))) {
    const plugin = name.slice(0, name.lastIndexOf('/'));
    const isLatest = current[plugin] !== undefined && !latest.has(plugin);
    latest.add(plugin);
    if (isConfigured(plugin.slice(0, plugin.indexOf('/'))) && (isLatest || now - Date.parse(at) < KEEP_MS)) {
      out[name] = at;
    }
  }
  return out;
}

// The snapshots on disk, as { plugin: '<repository key>/<plugin folder>', id }. Only real folders are entered: a link would
// lead out of the storage.
function listSnapshots(snapshotsDir) {
  const entriesOf = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      noteReadError(err);
      return [];
    }
  };
  const foldersOf = (dir) => entriesOf(dir).filter((e) => e.isDirectory()).map((e) => e.name);
  return foldersOf(snapshotsDir).flatMap((key) => foldersOf(path.join(snapshotsDir, key)).flatMap((folder) =>
    entriesOf(path.join(snapshotsDir, key, folder)).map(({ name: id }) => ({ plugin: `${key}/${folder}`, id }))));
}

// Every snapshot on disk, as if replaced now. Throws when they can't be listed: one left out would be deleted.
function allAsRetired(snapshotsDir) {
  const now = new Date().toISOString();
  const all = readStrictly(() => listSnapshots(snapshotsDir));
  return Object.fromEntries(all.map(({ plugin, id }) => [`${plugin}/${id}`, now]));
}

// Removes every snapshot that isn't in `keep` ('<repository key>/<plugin folder>/<id>'): expired ones and builds that were never published.
// One that can't be removed is tried again at the next publication.
function removeOtherSnapshots(snapshotsDir, keep, log = () => {}) {
  for (const { plugin, id } of listSnapshots(snapshotsDir)) {
    if (keep.has(`${plugin}/${id}`)) {
      continue;
    }
    const folder = path.join(snapshotsDir, plugin);
    try {
      removeTree(path.join(folder, id));
    } catch (err) {
      log(`cannot remove the old snapshot ${plugin}/${id}: ${err.message}`);
      continue;
    }
    for (const empty of [folder, path.dirname(folder)]) {
      try {
        fs.rmdirSync(empty);
      } catch {
        // not empty
      }
    }
  }
}

module.exports = {
  KEEP_MS,
  pluginFolder,
  gitBlobOid,
  listSourceFiles,
  buildHeldLookup,
  acceptedFile,
  prepareSnapshot,
  retiredSnapshots,
  allAsRetired,
  removeOtherSnapshots,
};
