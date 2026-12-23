'use strict';

// One-way snapshots of managed clones: `snapshots/<repository key>/<id>/<plugin folder>/`, one per version of a repository's
// ticked plugins. A published one is never written to again: an update builds another, and resolved.json, replaced in one
// step, says which is current. Never writes back to clones; enforces pausing.pauseStateMatches and held-script safety.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { inside } = require('../lib/catalog');
const { caseInsensitive, removeTree } = require('../lib/fsUtil');
const { cleanGitEnv } = require('../lib/git');
const pausing = require('../lib/pausing');
const repos = require('../lib/repos');
const { noteReadError, readStrictly } = require('../lib/strictRead');

const MAX_BLOB_BUFFER = 16 * 1024 * 1024;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000; // how long a replaced snapshot stays, for the sessions that know its paths
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__']);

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

function gitBlobOid(buf, algo = 'sha1') {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return sha(algo, Buffer.concat([Buffer.from(`blob ${data.length}\0`), data]));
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

// A name that leads nowhere (a broken link, a link loop): there is nothing to copy. Any other error must stop the build,
// or files that can't be read would look deleted.
const LEADS_NOWHERE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);

// The files below a plugin's folder, links followed inside the plugin only: Map path -> { full, mode, realRel }. Throws when
// a folder or a file can't be read, and when the plugin's folder is a link or is below one: git lists its scripts
// under their real path, so they would never be paused.
function listSourceFiles(pluginDir, repoDir) {
  const files = new Map();
  const pluginRoot = fs.realpathSync(pluginDir);
  if (pluginRoot !== path.join(fs.realpathSync(repoDir), path.relative(repoDir, pluginDir))) {
    throw new Error(`the folder of plugin ${path.basename(pluginDir)} is a link, or is inside one`);
  }
  const ancestors = new Set([pluginRoot]);
  const walk = (dir, relDir) => {
    const entries = fs.readdirSync(dir);
    entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) {
        continue;
      }
      const full = path.join(dir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      let real;
      let stat;
      try {
        real = fs.realpathSync(full);
        if (!inside(pluginRoot, real)) {
          continue;
        }
        stat = fs.statSync(real);
      } catch (err) {
        if (LEADS_NOWHERE.has(err.code)) {
          continue;
        }
        throw err;
      }
      if (stat.isDirectory()) {
        if (!ancestors.has(real)) {
          ancestors.add(real);
          walk(full, rel);
          ancestors.delete(real);
        }
      } else if (stat.isFile()) {
        const realRel = path.relative(pluginRoot, real).split(path.sep).join('/');
        files.set(rel, { full, mode: stat.mode, realRel });
      }
    }
  };
  walk(pluginDir, '');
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

async function readAcceptedScriptBlob({ gitPath = 'git', repoDir, record, cloneKey, repoRel }) {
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
  if (mode === '160000' || !record?.accepted || !Object.prototype.hasOwnProperty.call(record.accepted, `script:${oid}`)) {
    return null;
  }
  const blob = await readGitBuffer(gitPath, repoDir, ['cat-file', 'blob', oid]);
  if (blob.code !== 0) {
    return null;
  }
  // Double-check the actual bytes match an accepted script OID.
  if (!isAcceptedScriptBytes(blob.stdout, record)) {
    return null;
  }
  return { bytes: blob.stdout, mode };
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

// The paths of everything below a folder that isn't a folder.
function listFiles(top) {
  const out = [];
  const walk = (dir, relDir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        walk(path.join(dir, e.name), rel);
      } else {
        out.push(rel);
      }
    }
  };
  walk(top, '');
  return out;
}

function buildHeldLookup(held, foldCase) {
  if (!held || held.size === 0) {
    return null;
  }
  const byLower = foldCase ? new Map() : null;
  if (byLower) {
    for (const rel of held) {
      byLower.set(rel.toLowerCase(), rel);
    }
  }
  return (rel, realRel) => {
    if (held.has(rel)) {
      return rel;
    }
    if (realRel && held.has(realRel)) {
      return realRel;
    }
    if (byLower) {
      const mRel = byLower.get(rel.toLowerCase());
      if (mRel) {
        return mRel;
      }
      if (realRel) {
        const mReal = byLower.get(realRel.toLowerCase());
        if (mReal) {
          return mReal;
        }
      }
    }
    return null;
  };
}

// The files a plugin gets, as { rel, bytes, exec }. An uncommitted edit in the clone is the user's own work and is copied
// like the rest, as in Cursor (lib/materialize.js); a held script takes nothing from the clone, edited or not: it gets the
// accepted version of `currentDir` (the plugin in the current snapshot), else the last accepted one in git, else it is left out.
async function* wantedFiles({ gitPath, repoDir, plugin, currentDir, record, cloneKey }) {
  const heldLookup = buildHeldLookup(plugin.held, caseInsensitive(plugin.dir));
  const acceptedVersion = async (rel, heldKey) => {
    const file = currentDir ? path.join(currentDir, ...rel.split('/')) : '';
    try {
      const stat = file ? fs.lstatSync(file) : null;
      const bytes = stat?.isFile() ? fs.readFileSync(file) : null;
      if (bytes && isAcceptedScriptBytes(bytes, record)) {
        return { bytes, exec: (stat.mode & 0o111) !== 0 };
      }
    } catch {
      // not in the current snapshot, or damaged there
    }
    const repoRel = plugin.path ? `${plugin.path}/${heldKey}` : heldKey;
    const blob = await readAcceptedScriptBlob({ gitPath, repoDir, record, cloneKey, repoRel });
    return blob && { bytes: blob.bytes, exec: blob.mode === '100755' };
  };
  for (const [rel, src] of listSourceFiles(plugin.dir, repoDir)) {
    const heldKey = heldLookup ? heldLookup(rel, src.realRel) : null;
    const wanted = heldKey
      ? await acceptedVersion(rel, heldKey)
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

// The snapshot for the plugins of one repository (each { name, dir, path, held }): { ok: true, id }, the current one when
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
  listSourceFiles,
  buildHeldLookup,
  readGitBuffer,
  readAcceptedScriptBlob,
  prepareSnapshot,
  retiredSnapshots,
  allAsRetired,
  removeOtherSnapshots,
};
