'use strict';

// Atomic resolved.json reader/writer and read-only session loader (used by OpenCode CLI and Desktop).
// loadActiveFromResolved performs ZERO git calls, ZERO syncs, ZERO locks, ZERO writes, and ZERO pause computation.

const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../lib/fsUtil');
const { withLockRetry } = require('../lib/lock');
const { noteReadError, readStrictly } = require('../lib/strictRead');
const collisions = require('./collisions');
const convert = require('./convert');

const RESOLVED_VERSION = 1;
const LOAD_ATTEMPTS = 4;
const LOAD_RETRY_MS = 40;

function emptyResolved() {
  return {
    version: RESOLVED_VERSION,
    generation: 0,
    updatedAt: null,
    items: [],
  };
}

// { manifest } with an empty one when there is no file yet; also `error` when the file can't be read, or `damaged` when it
// isn't a list this version knows.
function readList(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    noteReadError(error);
    return error.code === 'ENOENT' ? { manifest: emptyResolved() } : { manifest: emptyResolved(), error };
  }
  try {
    const parsed = JSON.parse(text);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.version === RESOLVED_VERSION &&
      typeof parsed.generation === 'number' &&
      Number.isFinite(parsed.generation) &&
      Array.isArray(parsed.items)
    ) {
      return { manifest: parsed };
    }
  } catch {
    // damaged
  }
  return { manifest: emptyResolved(), damaged: true };
}

function readResolved(file) {
  return readList(file).manifest;
}

// For a publication, which removes what the list doesn't name: throws when the file is there but can't be read, rather than
// taking it for an empty list.
function readForPublication(file) {
  try {
    return readStrictly(() => readList(file));
  } catch (err) {
    throw Object.assign(new Error(`Nothing was published: cannot read ${file}: ${err.message}`), { code: 'busy' });
  }
}

// next: { items, snapshots, retired, errors }. snapshots: repository key -> the id of its current snapshot. retired: the
// replaced snapshots still kept -> when they were replaced. errors: repository key -> why its items and snapshot are those of
// an earlier publication. The generation moves, and sessions reload, only when the items or the snapshots do.
async function writeResolved(file, lockFile, { items = [], snapshots = {}, retired = {}, errors = {} } = {}) {
  const locked = await withLockRetry({ lockFile, attempts: 100, delayMs: 50 }, () => {
    const current = readForPublication(file).manifest;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const sameContent = current.generation > 0 && same(current.items, items) && same(current.snapshots || {}, snapshots);
    if (sameContent && same(current.retired || {}, retired) && same(current.errors || {}, errors)) {
      return current;
    }
    const next = {
      version: RESOLVED_VERSION,
      generation: sameContent ? current.generation : current.generation + 1,
      updatedAt: new Date().toISOString(),
      items,
      snapshots,
      ...(Object.keys(retired).length > 0 ? { retired } : {}),
      ...(Object.keys(errors).length > 0 ? { errors } : {}),
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  });
  if (locked.kind !== 'done') {
    const err = new Error('Resolved manifest is busy in another process');
    err.code = 'busy';
    throw err;
  }
  return locked.value;
}

// The items of the published list with their text, and `failed`: repository key -> the error, for each repository with an
// item that can't be read. None of its items is loaded, as some without the others could mislead the agent.
function readItems(manifest) {
  const items = [];
  const failed = new Map();
  for (const entry of manifest.items) {
    if (!entry || typeof entry !== 'object' || typeof entry.file !== 'string' || !entry.file || failed.has(entry.repoKey)) {
      continue;
    }
    let content;
    try {
      content = convert.readItemContent(entry.kind, entry.file);
    } catch (err) {
      failed.set(entry.repoKey, { repoKey: entry.repoKey, repoName: entry.repoName, message: err.message });
      continue;
    }
    if ((entry.kind === 'rule' || entry.kind === 'command') && content.body === '') {
      continue;
    }
    items.push({
      ...entry,
      openCodeName: entry.openCodeName || entry.name,
      description: content.description || entry.description || '',
      body: content.body,
      ...(entry.kind === 'command' ? { hasShellBang: Boolean(content.hasShellBang) } : {}),
    });
  }
  return { items: items.filter((item) => !failed.has(item.repoKey)), failed: [...failed.values()] };
}

// Reads the list and its files without a lock. A publication may remove a snapshot meanwhile, and another program may hold a
// file for a moment: everything is read again, from the list as it is then.
function loadActiveFromResolved({ resolvedFile, projectDir = '', builtins = {}, env, home, platform, managedDir } = {}) {
  let manifest;
  let read;
  for (let attempt = 1; attempt <= LOAD_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOAD_RETRY_MS);
    }
    const list = readList(resolvedFile);
    manifest = list.manifest;
    read = readItems(manifest);
    if (list.error || list.damaged) {
      const message = list.error ? list.error.message : `${resolvedFile} is damaged; sync again in OpenCode Desktop`;
      read.failed.push({ repoKey: '', repoName: 'All repositories', message });
    }
    if (read.failed.length === 0) {
      break;
    }
  }
  const local = collisions.discoverLocalItems({ projectDir, env, home, platform, managedDir });
  const resolved = collisions.resolveCollisions({ items: read.items, builtins, local });
  return {
    generation: manifest.generation,
    failed: read.failed,
    active: resolved.active,
    collisions: resolved.collisions,
    shadowed: read.items.filter(({ id }) => resolved.collisions.has(id))
      .map(({ repoKey, id }) => ({ repoKey, id, collision: resolved.collisions.get(id) })),
    local,
  };
}

module.exports = {
  RESOLVED_VERSION,
  emptyResolved,
  readResolved,
  readForPublication,
  writeResolved,
  loadActiveFromResolved,
};
