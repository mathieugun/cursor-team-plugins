'use strict';

// What an original holds and when it may be removed: the content keys of a project's rule, skill, command or agent, the
// checks Share and Create team repository make before they remove an original, and the loop that removes the originals.
// Pure: never requires vscode.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { renameSkillName } = require('./share');

// Whether an original serves other projects too: a personal one (below ~/.cursor), one outside this project's folders, or any one
// of a workspace file, as each of its folders opened alone is a project of its own (setup.projectKey).
// inside(root, file): the caller's comparison of paths.
function servesOtherProjects(file, { workspaceFile, folders, home, inside }) {
  return Boolean(workspaceFile) || inside(path.join(home, '.cursor'), file) || !folders.some((folder) => inside(folder, file));
}

// ---- content keys -------------------------------------------------------------------------------------------------

function normalizeText(text) {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return t.replace(/\r\n/g, '\n');
}

function isText(buf) {
  return !buf.includes(0) && Buffer.from(buf.toString('utf8'), 'utf8').equals(buf);
}

// The bytes a file counts as: text with its BOM and CRLF normalised, anything else as it is.
function keyBytes(buf) {
  return isText(buf) ? Buffer.from(normalizeText(buf.toString('utf8')), 'utf8') : buf;
}

const byRel = (a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

// The regular files of a skill folder: [{ rel, full }], sorted by rel (links, to a file or a folder, are left out as
// Share leaves them out). Throws when a folder can't be listed: a partial listing must never become a key.
function skillFiles(dir) {
  const out = [];
  const walk = (folder, prefix) => {
    for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isDirectory()) {
        walk(full, rel);
      } else if (stat.isFile()) {
        out.push({ rel, full });
      }
    }
  };
  walk(dir, '');
  return out.sort(byRel);
}

// The links of a skill folder (relative, with '/'): what Share leaves out.
function skillLinks(dir) {
  const out = [];
  const walk = (folder, prefix) => {
    for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        out.push(rel);
      } else if (stat.isDirectory()) {
        walk(full, rel);
      }
    }
  };
  walk(dir, '');
  return out.sort();
}

// A hash of what an item holds (sha1 hex): a file's bytes (text normalised), or a skill's paths and bytes.
function contentKey(item) {
  const hash = crypto.createHash('sha1');
  if (item.kind === 'skill') {
    for (const f of skillFiles(item.src)) {
      hash.update(`${f.rel}\0`);
      hash.update(keyBytes(fs.readFileSync(f.full)));
      hash.update('\0');
    }
  } else {
    hash.update(keyBytes(fs.readFileSync(item.src)));
  }
  return hash.digest('hex');
}

// ---- removing the originals ---------------------------------------------------------------------------------------

function realOf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return '';
  }
}

function skillKeyWithEntry(item, renameTo = null) {
  const entries = skillFiles(item.src).map((f) => ({ rel: f.rel, full: f.full }));
  const hasEntry = entries.some((e) => e.rel === 'SKILL.md');
  if (!hasEntry && item.entryFile) {
    try {
      if (fs.lstatSync(item.entryFile).isSymbolicLink()) {
        entries.push({ rel: 'SKILL.md', full: item.entryFile });
        entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
      }
    } catch {
      return null;
    }
  }
  const hash = crypto.createHash('sha1');
  for (const e of entries) {
    hash.update(`${e.rel}\0`);
    const buf = fs.readFileSync(e.full);
    if (renameTo && renameTo !== item.name && e.rel === 'SKILL.md' && isText(buf)) {
      const renamed = renameSkillName(buf.toString('utf8'), item.name, renameTo);
      hash.update(Buffer.from(normalizeText(renamed), 'utf8'));
    } else {
      hash.update(keyBytes(buf));
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

function snapshotOriginal(item) {
  try {
    const originalParent = realOf(path.dirname(item.src));
    if (item.kind === 'skill') {
      const links = skillLinks(item.src);
      const originalKey = skillKeyWithEntry(item);
      if (!originalKey) {
        return null;
      }
      return {
        kind: item.kind,
        name: item.name,
        src: item.src,
        entryFile: item.entryFile || '',
        originalParent,
        originalKey,
        links,
      };
    }
    const originalKey = contentKey({ kind: item.kind, src: item.src });
    return {
      kind: item.kind,
      name: item.name,
      src: item.src,
      entryFile: item.entryFile || '',
      originalParent,
      originalKey,
      links: [],
    };
  } catch {
    return null;
  }
}

function expectedDestinationKey(item, destName) {
  try {
    if (item.kind === 'skill') {
      return skillKeyWithEntry(item, destName);
    }
    return contentKey({ kind: item.kind, src: item.src });
  } catch {
    return null;
  }
}

// isOn: whether what replaces the original is on in this project now.
function canRemoveSharedOriginal({ item, snapshot, destFile, destName, skipped, inCatalog, isOn, canRemoveLocation }) {
  if (inCatalog !== true) {
    return { ok: false, reason: 'missingFromCatalog' };
  }
  if (!isOn()) {
    return { ok: false, reason: 'off' };
  }
  if (!Array.isArray(skipped) || skipped.length > 0) {
    return { ok: false, reason: 'skippedLinks' };
  }
  if (!snapshot || !snapshot.originalParent) {
    return { ok: false, reason: 'moved' };
  }
  if (canRemoveLocation && !canRemoveLocation()) {
    return { ok: false, reason: 'moved' };
  }
  if (realOf(path.dirname(item.src)) !== snapshot.originalParent) {
    return { ok: false, reason: 'moved' };
  }
  const now = snapshotOriginal(item);
  if (!now || now.originalKey !== snapshot.originalKey || JSON.stringify(now.links) !== JSON.stringify(snapshot.links)) {
    return { ok: false, reason: 'originalChanged' };
  }
  const expected = snapshot.expectedDestKey ?? expectedDestinationKey(item, destName || item.name);
  if (!expected || !destFile || !fs.existsSync(destFile)) {
    return { ok: false, reason: 'destinationChanged' };
  }
  try {
    if (item.kind === 'skill') {
      const destDir = path.dirname(destFile);
      if (skillLinks(destDir).length > 0 || contentKey({ kind: 'skill', src: destDir }) !== expected) {
        return { ok: false, reason: 'destinationChanged' };
      }
    } else if (contentKey({ kind: item.kind, src: destFile }) !== expected) {
      return { ok: false, reason: 'destinationChanged' };
    }
  } catch {
    return { ok: false, reason: 'destinationChanged' };
  }
  return { ok: true };
}

// Removes the entries one by one: recheck(entry) right before each removal (false -> left), then await remove(entry)
// (throws -> failed). -> { removed: [entry], left: [entry], failed: [{ entry, error }] }, in the order of the input.
async function removeOriginals(entries, { recheck, remove }) {
  const removed = [];
  const left = [];
  const failed = [];
  for (const entry of entries) {
    if (!recheck(entry)) {
      left.push(entry);
      continue;
    }
    try {
      await remove(entry);
      removed.push(entry);
    } catch (error) {
      failed.push({ entry, error });
    }
  }
  return { removed, left, failed };
}

module.exports = {
  servesOtherProjects,
  normalizeText,
  isText,
  keyBytes,
  skillFiles,
  skillLinks,
  contentKey,
  snapshotOriginal,
  expectedDestinationKey,
  canRemoveSharedOriginal,
  removeOriginals,
};
