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
const localClones = require('./localClones');

const RESOLVED_VERSION = 2;
const LOAD_ATTEMPTS = 4;
const LOAD_RETRY_MS = 40;

// What one project uses of the list: `items`, positions in the list's items, and `local`, its choices in the local clones.
function emptySetup() {
  return { items: [], local: { preset: { enabled: [], excluded: [] }, project: { enabled: [], excluded: [] } } };
}

function emptyResolved() {
  return {
    version: RESOLVED_VERSION,
    generation: 0,
    updatedAt: null,
    items: [],
    local: [],
    default: emptySetup(),
    projects: {},
  };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function isSetup(one, count) {
  const texts = (list) => Array.isArray(list) && list.every((id) => typeof id === 'string');
  return Boolean(one) && Array.isArray(one.items) && one.items.every((i) => Number.isInteger(i) && i >= 0 && i < count)
    && [one.local?.preset, one.local?.project].every((row) => texts(row?.enabled) && texts(row?.excluded));
}

// The setup that a project uses: its own when it chose something, else the default.
function setupInList(manifest, projectKey) {
  return Object.hasOwn(manifest.projects, projectKey) ? manifest.projects[projectKey] : manifest.default;
}

// The items and local clones of the list that `setups` (entries of it) use. A clone is named only for those who ticked
// something in it, with their choices (localClones.js).
function usedBy(manifest, setups) {
  const positions = new Set(setups.flatMap((one) => one.items));
  const local = (manifest.local || []).map((entry) => ({
    ...entry,
    setups: setups.map((one) => one.local).filter((one) => localClones.ticksIn(one, entry?.repoName)),
  }));
  return { items: manifest.items.filter((_, i) => positions.has(i)), local: local.filter((entry) => entry.setups.length > 0) };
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
      Array.isArray(parsed.items) &&
      Array.isArray(parsed.local) &&
      isSetup(parsed.default, parsed.items.length) &&
      isObject(parsed.projects) &&
      Object.values(parsed.projects).every((one) => isSetup(one, parsed.items.length))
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

// next: { items, local, default, projects, snapshots, retired, errors }. items: what at least one project uses, each once.
// local: the local clones in use (opencode/localClones.js); their items are read from the clone by each session. default and
// projects (by their key): what each uses (emptySetup). snapshots: '<repository key>/<plugin folder>' -> the id of the
// current snapshot of that plugin. retired: the replaced snapshots still kept -> when they were replaced. errors: repository
// key -> why its items and snapshots are those of an earlier publication. The generation moves, and sessions look again,
// only when the items, the local clones, the setups or the snapshots do.
async function writeResolved(file, lockFile, {
  items = [], local = [], default: fallback = emptySetup(), projects = {}, snapshots = {}, retired = {}, errors = {},
} = {}) {
  const locked = await withLockRetry({ lockFile, attempts: 100, delayMs: 50 }, () => {
    const current = readForPublication(file).manifest;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const sameContent = current.generation > 0 && same(current.items, items) && same(current.local, local)
      && same(current.default, fallback) && same(current.projects, projects) && same(current.snapshots || {}, snapshots);
    if (sameContent && same(current.retired || {}, retired) && same(current.errors || {}, errors)) {
      return current;
    }
    const next = {
      version: RESOLVED_VERSION,
      generation: sameContent ? current.generation : current.generation + 1,
      updatedAt: new Date().toISOString(),
      items,
      local,
      default: fallback,
      projects,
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
    let item;
    try {
      item = convert.withContent(entry, fs.readFileSync(entry.file, 'utf8'));
    } catch (err) {
      failed.set(entry.repoKey, { repoKey: entry.repoKey, repoName: entry.repoName, message: err.message });
      continue;
    }
    if (!item || ((entry.kind === 'rule' || entry.kind === 'command') && item.body === '')) {
      continue;
    }
    items.push(item);
  }
  return { items: items.filter((item) => !failed.has(item.repoKey)), failed: [...failed.values()] };
}

const itemKey = (item) => `${item.repoKey}\n${item.id}`;

// What the temporary additions of a project give: { items, listed, failed, dirs }. records: of additions.js. Those added first come first, and each item once. A repository of which something can't be read
// adds nothing, and takes nothing from the lasting choices.
function readAdditions(records, storageRoot) {
  const out = { items: [], listed: [], failed: [], dirs: [] };
  const taken = new Set();
  for (const record of records) {
    const clones = localClones.readAll(record.local, storageRoot);
    const managed = readItems({ items: record.items });
    for (const item of [...clones.items, ...managed.items]) {
      if (!taken.has(itemKey(item))) {
        taken.add(itemKey(item));
        out.items.push(item);
      }
    }
    out.listed.push(...clones.listed);
    out.failed.push(...clones.failed, ...managed.failed);
    out.dirs.push(...record.local.filter((entry) => clones.items.some((item) => item.repoKey === entry.repoKey)).map((entry) => entry.dir));
  }
  const failed = new Set(out.failed.map((f) => f.repoKey));
  out.items = out.items.filter((item) => !failed.has(item.repoKey));
  return out;
}

// Reads the list and its files without a lock. A publication may remove a snapshot meanwhile, and another program may hold a
// file for a moment: everything is read again, from the list as it is then. The local clones come first, as in Cursor, and
// are read once, from the last list. storageRoot: the plugin's storage, where no clone may be. projectKey: whose items are
// read; nothing is read of another project's, so that it can't fail this one. `dirs`: the local clones that it gets items from.
// additions: the records of the project's temporary additions, which a command-line process has none of.
function loadActiveFromResolved({
  resolvedFile, storageRoot = path.dirname(resolvedFile), projectKey = '', projectDir = '', builtins = {}, env, home, platform,
  managedDir, additions = [],
} = {}) {
  let manifest;
  let used;
  let read;
  let added;
  for (let attempt = 1; attempt <= LOAD_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOAD_RETRY_MS);
    }
    const list = readList(resolvedFile);
    manifest = list.manifest;
    used = usedBy(manifest, [setupInList(manifest, projectKey)]);
    read = readItems(used);
    added = readAdditions(additions, storageRoot); // in the loop: a publication gives the records their new files
    if (list.error || list.damaged) {
      const message = list.error ? list.error.message : `${resolvedFile} is damaged; sync again in OpenCode Desktop`;
      read.failed.push({ repoKey: '', repoName: 'All repositories', message });
    }
    if (read.failed.length === 0 && added.failed.every((f) => f.local)) {
      break;
    }
  }
  const clones = localClones.readAll(used.local, storageRoot);
  read = { items: [...clones.items, ...read.items], failed: [...clones.failed, ...read.failed] };
  const lasting = new Set(read.items.map(itemKey));
  read.items.push(...added.items.filter((item) => !lasting.has(itemKey(item)))); // after them: theirs are the names
  const said = new Set(read.failed.map((f) => f.repoKey));
  read.failed.push(...added.failed.filter((f) => !said.has(f.repoKey) && said.add(f.repoKey)));
  const local = collisions.discoverLocalItems({ projectDir, env, home, platform, managedDir });
  const resolved = collisions.resolveCollisions({ items: read.items, builtins, local });
  return {
    generation: manifest.generation,
    failed: read.failed,
    listed: [...clones.listed, ...added.listed],
    dirs: [...new Set([
      ...used.local.filter((entry) => clones.items.some((item) => item.repoKey === entry.repoKey)).map((entry) => entry.dir),
      ...added.dirs,
    ])],
    active: resolved.active,
    collisions: resolved.collisions,
    shadowed: read.items.filter(({ id }) => resolved.collisions.has(id))
      .map(({ repoKey, id }) => ({ repoKey, id, collision: resolved.collisions.get(id) })),
    local,
  };
}

module.exports = {
  RESOLVED_VERSION,
  emptySetup,
  emptyResolved,
  setupInList,
  usedBy,
  readResolved,
  readForPublication,
  writeResolved,
  loadActiveFromResolved,
};
