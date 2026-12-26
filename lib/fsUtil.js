'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// fs.rmSync can fail on read-only files, including the objects and packs git writes on Windows. Add write permission
// without removing permissions such as directory traversal, then retry.
function removeTree(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return;
  } catch {
    if (!fs.existsSync(target)) {
      return;
    }
  }
  const makeWritable = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      return;
    }
    try {
      fs.chmodSync(p, st.mode | 0o200);
    } catch {
      // ignored
    }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) {
        makeWritable(path.join(p, name));
      }
    }
  };
  makeWritable(target);
  fs.rmSync(target, { recursive: true, force: true });
}

const caseCache = new Map();

// The part with the case of every letter swapped (lower -> upper, else upper -> lower).
const swapCase = (part) => [...part].map((ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase())).join('');

// true when `a` and `b` are one file (dev and ino, bigint), false when `b` is missing or another file, null when it
// can't be told.
function sameFile(a, b) {
  let sa;
  try {
    sa = fs.statSync(a, { bigint: true });
  } catch {
    return null;
  }
  try {
    const sb = fs.statSync(b, { bigint: true });
    return sb.dev === sa.dev && sb.ino === sa.ino;
  } catch (err) {
    return err.code === 'ENOENT' ? false : null;
  }
}

// Does the folder `dir` look names up without case? Case sensitivity is a property of each folder (Windows sets it per
// folder), so the probe is a name inside it: an entry that has a cased letter, looked up with every letter's case
// swapped, is the same file -> case-insensitive, missing or another file -> case-sensitive (cached by resolved path).
// A folder without such an entry (empty, or unreadable) is judged by how its parent looks up its own name, which holds
// only when both folders agree (not cached); without that either: process.platform is 'win32' or 'darwin'.
function caseInsensitive(dir) {
  const resolved = path.resolve(dir);
  if (caseCache.has(resolved)) {
    return caseCache.get(resolved);
  }
  const fallback = process.platform === 'win32' || process.platform === 'darwin';
  let names = [];
  try {
    names = fs.readdirSync(resolved);
  } catch {
    // judged from the parent below
  }
  const name = names.find((n) => n.toLowerCase() !== n.toUpperCase());
  if (name !== undefined) {
    const same = sameFile(path.join(resolved, name), path.join(resolved, swapCase(name)));
    if (same !== null) {
      caseCache.set(resolved, same);
      return same;
    }
  }
  const base = path.basename(resolved);
  if (base && base.toLowerCase() !== base.toUpperCase()) {
    const same = sameFile(resolved, path.join(path.dirname(resolved), swapCase(base)));
    if (same !== null) {
      return same;
    }
  }
  return fallback;
}

// Renames a file over another. On Windows an open target can cause EPERM, so the rename is retried briefly.
function renameOver(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

// Writes `text` to `target` atomically: a temporary file beside it, renamed over it (renameOver). On any failure the
// temporary file is removed and the error is thrown. The parent folder must exist.
function writeFileAtomic(target, text) {
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    renameOver(tmp, target);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignored
    }
    throw err;
  }
}

const TEMP_CLONE_RE = /\.tmp-\d+(?:-\d+)?$/;

// Whether a folder name is that of a clone still being made (lib/sync.js).
function isTempCloneName(name) {
  return TEMP_CLONE_RE.test(name);
}

// One key for the names that some disk takes for the same one: in upper or lower case, and in both Unicode normalizations (NFC
// and NFD, on macOS). toUpperCase alone takes `ı` for `i`: two names that every disk keeps apart.
function foldName(name) {
  return name.normalize('NFD').replace(/[^ı]+/g, (part) => part.toLowerCase().toUpperCase()).normalize('NFD');
}

module.exports = { removeTree, caseInsensitive, foldName, renameOver, writeFileAtomic, isTempCloneName };
