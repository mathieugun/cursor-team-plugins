'use strict';

// The decisions of a partial-copy sync, as pure functions over hashes (strings). In every argument `undefined` means the
// file is absent and, for a baseline, that the record has no entry; `''` as a baseline means "unknown" (a v1 record or
// no record). The filesystem work stays in lib/materialize.js.

// The base of a conflict put back in place after its path was left out: the version of the last sync is gone, and unlike
// `''` this one never settles a side that is missing.
const UNRESOLVED = 'unresolved';

// The three-way decision for an ordinary file. -> { action, base }
// action: 'same' | 'toCopy' | 'toSource' | 'conflict'; base: the record's next hash (undefined: no entry).
function decideFile({ source, copy, base }) {
  if (source === copy) {
    return { action: 'same', base: source };
  }
  if (base === '') {
    if (source === undefined) {
      return { action: 'toSource', base: copy };
    }
    if (copy === undefined) {
      return { action: 'toCopy', base: source };
    }
    return { action: 'conflict', base: '' };
  }
  if (copy === base) {
    return { action: 'toCopy', base: source };
  }
  if (source === base) {
    return { action: 'toSource', base: copy };
  }
  return { action: 'conflict', base };
}

// A copy file the sync leaves out (outside the selection, an outside-plugin link, a generated file whose source is
// gone): 'delete' when it is still what the last sync wrote, else 'keep'. An unknown or missing baseline never deletes.
function decideLeftOut({ copy, base }) {
  return copy !== undefined && base && copy === base ? 'delete' : 'keep';
}

// A generated copy file (a filtered mcp.json) whose source exists: { write, keep, base }. It is replaced only while it
// is missing, already what is generated, or still what the last sync wrote; otherwise it is kept as the user left it.
function decideGenerated({ generated, copy, base }) {
  if (copy === undefined || copy === generated || (base && copy === base)) {
    return { write: copy !== generated, keep: false, base: generated };
  }
  return { write: false, keep: true, base };
}

// Before omitting or generating an ordinary path, preserve a pending edit, including a deletion. A missing copy
// without a known common version is expected for a path that has never been selected.
function pendingProjectionEdit({ source, copy, base, conflict }) {
  return source !== copy && (conflict || (copy === undefined ? Boolean(base) : copy !== base));
}

module.exports = { UNRESOLVED, decideFile, decideLeftOut, decideGenerated, pendingProjectionEdit };
