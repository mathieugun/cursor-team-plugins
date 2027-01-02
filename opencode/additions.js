'use strict';

// Temporary additions: what one project of this server uses on top of its lasting choices, until it is removed or the
// server ends. Never written anywhere. One store for each data folder, on globalThis, as each instance runs its own copy of
// index.js with its own manager, and a location reload replaces them all.

const { randomUUID } = require('crypto');
const path = require('path');

const STORES_KEY = Symbol.for('opencode.teamPlugins.additions');

// Records, { entry, items, local }, by project key, in the order they were added. entry: as lib/temporary.js made it. items
// and local: what the last publication worked out for it. A record owns that result: a publication that is late writes into
// a record that is gone, which nobody reads, so records are never copied. Each has an id of its own: a window that still shows
// an addition can't remove the one that replaced it. `currentId` says what it was made from, for lib/temporary.js.
function create() {
  const projects = new Map();
  const of = (projectKey) => [...(projects.get(projectKey) || [])];
  return {
    of,
    all: () => [...projects.values()].flat(),
    add(projectKey, entry) {
      projects.set(projectKey, [...of(projectKey), { entry: { ...entry, id: randomUUID(), currentId: entry.id }, items: [], local: [] }]);
    },
    // ids: those of the entries that go, null for all
    remove(projectKey, ids) {
      const left = ids === null ? [] : of(projectKey).filter((record) => !ids.includes(record.entry.id));
      if (left.length > 0) {
        projects.set(projectKey, left);
      } else {
        projects.delete(projectKey);
      }
    },
  };
}

function open(dataDir) {
  globalThis[STORES_KEY] ||= new Map();
  const key = path.resolve(dataDir);
  if (!globalThis[STORES_KEY].has(key)) {
    globalThis[STORES_KEY].set(key, create());
  }
  return globalThis[STORES_KEY].get(key);
}

// Who gets an addition and until when, said before adding and beside the list.
function scopeText(directory) {
  const name = String(directory || '').split(/[\\/]/).filter(Boolean).pop() || 'this project';
  return `Every chat in ${name} on this OpenCode server, command line included. Stays after you quit Desktop, until you clear it or the server restarts.`;
}

module.exports = { create, open, scopeText };
