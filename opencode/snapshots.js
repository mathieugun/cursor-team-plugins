'use strict';

// One-way snapshots of managed clones: `snapshots/<repository key>/<id>/<plugin folder>/`, one per version of a repository's
// ticked plugins. A published one is never written to again: an update builds another, and resolved.json, replaced in one
// step, says which is current. Never writes back to clones; enforces pausing.pauseStateMatches and held-script safety.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { keyOfDisk } = require('../lib/codeVersions');
const { removeTree } = require('../lib/fsUtil');
const { cleanGitEnv } = require('../lib/git');
const { agentKey } = require('../lib/openCode');
const pausing = require('../lib/pausing');
const repos = require('../lib/repos');
const { noteReadError, readStrictly } = require('../lib/strictRead');
const { SKIPPED, gitBlobOid, linkError, linkOnPath } = require('../lib/teamLinks');

const MAX_BLOB_BUFFER = 16 * 1024 * 1024;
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

function isAcceptedScriptBytes(buf, record) {
  if (!record || !record.accepted || typeof record.accepted !== 'object') {
    return false;
  }
  const sha1Key = `script:${gitBlobOid(buf, 'sha1')}`;
  if (Object.prototype.hasOwnProperty.call(record.accepted, sha1Key)) {
    return true;
  }
  const sha256Key = `script:${gitBlobOid(buf, 'sha256')}`;
  return Object.prototype.hasOwnProperty.call(record.accepted, sha256Key);
}

// Whether the text of an agent file is accepted for it. file: its path in the repository.
function isAcceptedAgentBytes(buf, file, record) {
  return Boolean(record?.accepted && Object.prototype.hasOwnProperty.call(record.accepted, agentKey(file, buf.toString('utf8'))));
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

function readGitBuffer(gitPath, repoDir, args) {
  return new Promise((resolve) => {
    execFile(
      gitPath || 'git',
      args,
      {
        cwd: repoDir,
        env: cleanGitEnv(process.env),
        encoding: 'buffer',
        maxBuffer: MAX_BLOB_BUFFER,
        windowsHide: true,
      },
      (err, stdout) => {
        if (err) {
          resolve({ code: err.code || 1, stdout: Buffer.alloc(0) });
        } else {
          resolve({ code: 0, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout) });
        }
      },
    );
  });
}

function findRecordedItemEntry(record, cloneKey, repoRel) {
  const items = record && record.items && typeof record.items === 'object' ? record.items : null;
  if (!items) {
    return null;
  }
  const own = cloneKey && items[cloneKey] && typeof items[cloneKey] === 'object' ? items[cloneKey] : null;
  if (own && Object.prototype.hasOwnProperty.call(own, repoRel) && own[repoRel]?.commit) {
    return own[repoRel];
  }
  for (const clone of Object.values(items)) {
    if (clone && typeof clone === 'object' && Object.prototype.hasOwnProperty.call(clone, repoRel) && clone[repoRel]?.commit) {
      return clone[repoRel];
    }
  }
  return null;
}

// A file as the commit that the record notes for it has it: { bytes, mode, oid }, or null.
async function readRecordedBlob({ gitPath, repoDir, record, cloneKey, repoRel }) {
  const entry = findRecordedItemEntry(record, cloneKey, repoRel);
  if (!entry || !entry.commit || !/^[0-9a-f]{40,64}$/.test(entry.commit)) {
    return null;
  }
  const listed = await readGitBuffer(gitPath, repoDir, ['ls-tree', '-z', entry.commit, '--', repoRel]);
  if (listed.code !== 0) {
    return null;
  }
  const line = listed.stdout.toString('utf8').split('\0')[0] || '';
  const match = /^(\d+) \w+ ([0-9a-f]{40,64})\t/.exec(line);
  if (!match) {
    return null;
  }
  const [, mode, oid] = match;
  if (mode === '160000') {
    return null;
  }
  const blob = await readGitBuffer(gitPath, repoDir, ['cat-file', 'blob', oid]);
  return blob.code === 0 ? { bytes: blob.stdout, mode, oid } : null;
}

// The last accepted version of a held file of a plugin, whole, as { bytes, exec }: that of `current` (the file in the
// current snapshot), else the last accepted one in git, else null. repoRel: its path in the repository. agent: it is held
// as an agent's file, else as a script.
async function acceptedVersion({ gitPath = 'git', repoDir, record, cloneKey, repoRel, agent = false, current = '' }) {
  const accepted = (bytes) => (agent ? isAcceptedAgentBytes(bytes, repoRel, record) : isAcceptedScriptBytes(bytes, record));
  try {
    const stat = current ? fs.lstatSync(current) : null;
    const bytes = stat?.isFile() ? fs.readFileSync(current) : null;
    const exec = (stat?.mode & 0o111) !== 0;
    if (bytes && accepted(bytes)) {
      return { bytes, exec };
    }
  } catch {
    // not in the current snapshot, or damaged there
  }
  const found = await readRecordedBlob({ gitPath, repoDir, record, cloneKey, repoRel });
  const exec = found?.mode === '100755';
  return found && accepted(found.bytes) ? { bytes: found.bytes, exec } : null;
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

// The files a plugin gets, as { rel, bytes, exec }. An uncommitted edit in the clone is the user's own work and is copied
// like the rest, as in Cursor (lib/materialize.js); a held script or agent takes nothing from the clone, edited or not: it
// gets the accepted version of `currentDir` (the plugin in the current snapshot), else the last accepted one in git, else it
// is left out.
async function* wantedFiles({ gitPath, repoDir, plugin, currentDir, record, cloneKey }) {
  const heldLookup = buildHeldLookup(plugin.held, keyOfDisk(plugin.dir));
  const heldVersion = (rel, heldKey) => {
    const agentFile = plugin.heldAgents?.get(heldKey); // as git spells it, which its key counts
    return acceptedVersion({
      gitPath,
      repoDir,
      record,
      cloneKey,
      repoRel: agentFile || (plugin.path ? `${plugin.path}/${heldKey}` : heldKey),
      agent: Boolean(agentFile),
      current: currentDir ? path.join(currentDir, ...rel.split('/')) : '',
    });
  };
  for (const [rel, src] of listSourceFiles(plugin.dir, repoDir)) {
    const heldKey = heldLookup ? heldLookup(rel) : null;
    const wanted = heldKey
      ? await heldVersion(rel, heldKey)
      : { bytes: fs.readFileSync(src.full), exec: (src.mode & 0o111) !== 0 };
    if (wanted) {
      yield { rel, ...wanted };
    }
  }
}

// Whether a snapshot holds exactly what it should. Read each time rather than remembered: an agent or a script can write
// to a snapshot, and its files must not stay changed.
async function isUpToDate(currentRoot, options) {
  if (!currentRoot || !fs.existsSync(currentRoot)) {
    return false;
  }
  let extra;
  try {
    extra = new Set(listFiles(currentRoot));
  } catch {
    return false; // damaged: a new one replaces it
  }
  for (const plugin of options.plugins) {
    const folder = pluginFolder(plugin.name);
    const currentDir = path.join(currentRoot, folder);
    for await (const { rel, bytes, exec } of wantedFiles({ ...options, plugin, currentDir })) {
      if (!extra.delete(`${folder}/${rel}`) || !filesEqualAndModeMatches(path.join(currentDir, ...rel.split('/')), bytes, exec)) {
        return false;
      }
    }
  }
  return extra.size === 0;
}

// The snapshot for the plugins of one repository (each { name, dir, path, held, heldAgents }): { ok: true, id }, the current one when
// nothing changed, else a new one, which nothing uses before resolved.json names it. Or { ok: false } with `stale` or
// `unverifiable`. Call it under the checkout lock.
async function prepareSnapshot({
  gitPath = 'git',
  repoDir,
  repoSnapshotsDir,
  currentId = '',
  plugins,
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

  const currentRoot = currentId && path.join(repoSnapshotsDir, currentId);
  const options = { gitPath, repoDir, plugins, record, cloneKey };
  let id = currentId;
  if (!(await isUpToDate(currentRoot, options))) {
    id = newId();
    const root = path.join(repoSnapshotsDir, id);
    fs.mkdirSync(root, { recursive: true });
    for (const plugin of plugins) {
      const folder = pluginFolder(plugin.name);
      const currentDir = currentRoot && path.join(currentRoot, folder);
      for await (const { rel, bytes, exec } of wantedFiles({ ...options, plugin, currentDir })) {
        writeSnapshotFile(path.join(root, folder, ...rel.split('/')), bytes, exec);
      }
    }
  }
  return stateCheck() ? { ok: true, id } : { ok: false, stale: true };
}

// The replaced snapshots to keep, as { '<repository key>/<id>': when it was replaced }: those of the last 7 days, and the
// latest of each repository that has a current one. `previous` and `current`: repository key -> id, before and after.
// `isConfigured`: whether a repository is still in the settings; nothing of a removed one stays.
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
    const key = name.slice(0, name.indexOf('/'));
    const isLatest = current[key] !== undefined && !latest.has(key);
    latest.add(key);
    if (isConfigured(key) && (isLatest || now - Date.parse(at) < KEEP_MS)) {
      out[name] = at;
    }
  }
  return out;
}

// The snapshots on disk, as { key, id }. Only real folders are entered: a link would lead out of the storage.
function listSnapshots(snapshotsDir) {
  const entriesOf = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      noteReadError(err);
      return [];
    }
  };
  return entriesOf(snapshotsDir)
    .filter((e) => e.isDirectory())
    .flatMap(({ name: key }) => entriesOf(path.join(snapshotsDir, key)).map(({ name: id }) => ({ key, id })));
}

// Every snapshot on disk, as if replaced now. Throws when they can't be listed: one left out would be deleted.
function allAsRetired(snapshotsDir) {
  const now = new Date().toISOString();
  const all = readStrictly(() => listSnapshots(snapshotsDir));
  return Object.fromEntries(all.map(({ key, id }) => [`${key}/${id}`, now]));
}

// Removes every snapshot that isn't in `keep` ('<repository key>/<id>'): expired ones and builds that were never published.
// One that can't be removed is tried again at the next publication.
function removeOtherSnapshots(snapshotsDir, keep, log = () => {}) {
  for (const { key, id } of listSnapshots(snapshotsDir)) {
    if (keep.has(`${key}/${id}`)) {
      continue;
    }
    try {
      removeTree(path.join(snapshotsDir, key, id));
    } catch (err) {
      log(`cannot remove the old snapshot ${key}/${id}: ${err.message}`);
      continue;
    }
    try {
      fs.rmdirSync(path.join(snapshotsDir, key));
    } catch {
      // not empty
    }
  }
}

module.exports = {
  KEEP_MS,
  pluginFolder,
  gitBlobOid,
  isAcceptedScriptBytes,
  acceptedVersion,
  listSourceFiles,
  buildHeldLookup,
  readGitBuffer,
  prepareSnapshot,
  retiredSnapshots,
  allAsRetired,
  removeOtherSnapshots,
};
