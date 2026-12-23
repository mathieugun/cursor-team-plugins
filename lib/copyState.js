'use strict';

const fs = require('fs');
const path = require('path');
const { createHash, randomUUID } = require('crypto');
const { writeFileAtomic } = require('./fsUtil');

function selectionKey({ enabled, excluded }) {
  const sorted = (ids) => [...new Set(ids || [])].sort();
  return createHash('sha256').update(JSON.stringify([sorted(enabled), sorted(excluded)])).digest('hex');
}

// Only an apply under the repository lock can advance the shared revision. A window first samples
// it before attempting the lock, so a busy initial apply cannot later supersede a revision published
// while it waited. The sample advances when the window's settings agree, when it publishes them, or when
// its settings have just changed (`adopt`): the last tick wins, whichever window or computer it comes from.
// A missing or damaged record blocks nobody: the next apply writes a new one.
function createCopyState(dir) {
  const observed = new Map();
  const fileOf = (key) => path.join(dir, `${key}.json`);

  function read(key) {
    let text;
    try {
      text = fs.readFileSync(fileOf(key), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
    try {
      const record = JSON.parse(text);
      return record && typeof record.revision === 'string' && typeof record.selection === 'string' ? record : null;
    } catch {
      return null;
    }
  }

  function adopt(key) {
    observed.set(key, read(key)?.revision ?? null);
  }

  function observe(key) {
    if (!observed.has(key)) {
      adopt(key);
    }
  }

  // Every repository this window observed, not only the ones with a plan now: one that was left out of the plans
  // (missing, on another branch) keeps no stale revision across a tick. One key's error doesn't stop the others.
  // -> [{ key, err }] of the failures.
  function adoptAll() {
    const failures = [];
    for (const key of [...observed.keys()]) {
      try {
        adopt(key);
      } catch (err) {
        failures.push({ key, err });
      }
    }
    return failures;
  }

  const allowed = (key, latest, selection) =>
    latest === null || latest.selection === selection || observed.get(key) === latest.revision;

  function mayApply(key, selection) {
    return allowed(key, read(key), selection);
  }

  function apply(key, selection) {
    const latest = read(key);
    if (!allowed(key, latest, selection)) {
      return null;
    }
    if (latest?.selection === selection) {
      observed.set(key, latest.revision);
      return latest.revision;
    }
    const revision = randomUUID();
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(fileOf(key), JSON.stringify({ revision, selection }));
    observed.set(key, revision);
    return revision;
  }

  function matches(key, revision, selection) {
    const latest = read(key);
    return !!latest && latest.revision === revision && (selection === undefined || latest.selection === selection);
  }

  return { observe, adopt, adoptAll, mayApply, apply, matches };
}

// Whether nothing went off between two selections ({ ids, hooksDisabled }).
const nothingOff = (before, now) =>
  before.ids.every((id) => now.ids.includes(id)) && (!!before.hooksDisabled || !now.hooksDisabled);

// Whether an active plugin stays registered from its existing copy when that copy could not be updated. `entry` is
// what the copy should hold, `old` what this window last knew it to hold, `running` whether this window has it
// registered, `fresh` whether this is the window's first apply of the repository.
// Not attempted (`code` null: the lock is busy, or the settings or catalog moved): it keeps running, and a new window
// starts from the copy the other windows use. Failed: it keeps running unless an item had to go off, since that item
// could still be on; a new window accepts a locked file only.
function keepsCopy({ entry, old, running, fresh, code, lockedCodes }) {
  if (code === null) {
    return running || fresh;
  }
  if (!running || !old) {
    return fresh && lockedCodes.includes(code);
  }
  return nothingOff(old, entry);
}

// What a copy holds while a link stops its repository, to compare with the ticks, or undefined when nothing tells.
// `recorded`: the selection of its record (materialize.builtWith). A record written by 1.1.0 or earlier has none, and no sync can
// add it: the window then goes by its ticks at its first apply (`fresh`), and keeps them in its entry (`last`). null: no
// usable record, so the copy can hold anything.
function linkedSelection({ recorded, last, fresh, ticked }) {
  if (recorded) {
    return recorded;
  }
  if (recorded === null) {
    return undefined;
  }
  if (last?.unknown) {
    return { ids: last.ids, hooksDisabled: last.hooksDisabled };
  }
  return fresh ? ticked : undefined;
}

function pluginProjection(p) {
  return [
    p.name, p.dir, p.children.map(({ id, kind, file, name, root }) => [id, kind, file, name, root]),
    p.mcpFiles, p.hasHookConfig, p.customPaths, p.declaredPaths,
  ];
}

function catalogKey(catalog) {
  return JSON.stringify([catalog.name, catalog.missing, catalog.renamed, catalog.plugins.map(pluginProjection)]);
}

module.exports = { createCopyState, selectionKey, nothingOff, keepsCopy, linkedSelection, catalogKey };
