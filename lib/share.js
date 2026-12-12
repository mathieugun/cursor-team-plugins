'use strict';

// Sharing a project's (or the user's ~/.cursor) rule, skill, command or agent: copying it into a plugin.
// Pure: never requires vscode. Errors are returned as { error: '<message>' }, never thrown.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { KINDS, nameError, clashError, yamlScalar, destinationError } = require('./authoring');
const { removeTree } = require('./sync');

// An item is { kind, name, ext, src }: ext is the file's own extension ('' for a skill), src the absolute path of the
// file, or of the skill folder. An outside-view skill can have an entryFile if its SKILL.md needs to be followed.

// The item a path stands for, from its text alone (no file system access), or null. The same paths as the regexes of
// the `explorer/context` menu in package.json (share.test.js checks they agree).
function shareKind(p) {
  const s = p.replace(/\\/g, '/');
  let m = /\/\.cursor\/skills\/([^/]+)(\/SKILL\.md)?$/.exec(s);
  if (m) {
    return { kind: 'skill', name: m[1], ext: '', src: m[2] ? path.dirname(p) : p };
  }
  m = /\/\.cursor\/rules\/(?:.+\/)?([^/]+)(\.mdc|\.md)$/.exec(s);
  if (m) {
    return { kind: 'rule', name: m[1], ext: m[2], src: p };
  }
  m = /\/\.cursor\/commands\/([^/]+)(\.md|\.mdc|\.markdown|\.txt)$/.exec(s);
  if (m) {
    return { kind: 'command', name: m[1], ext: m[2], src: p };
  }
  m = /\/\.cursor\/agents\/([^/]+)(\.md|\.mdc|\.markdown)$/.exec(s);
  if (m) {
    return { kind: 'agent', name: m[1], ext: m[2], src: p };
  }
  return null;
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// shareKind, and the item is on disk (a skill needs its SKILL.md, links followed), else null.
function shareableItem(p) {
  const item = shareKind(p);
  if (!item) {
    return null;
  }
  return isFile(item.kind === 'skill' ? path.join(item.src, 'SKILL.md') : item.src) ? item : null;
}

function readEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// The files below a rules folder, recursively (a link to a folder is not followed).
function ruleFiles(dir) {
  const out = [];
  for (const e of readEntries(dir)) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...ruleFiles(full));
    } else if (e.isFile() || (e.isSymbolicLink() && isFile(full))) {
      out.push(full);
    }
  }
  return out;
}

// The items under <root>/.cursor, each with `rel` (from root, with '/'): skills, rules, commands, agents.
function projectItems(root) {
  const base = path.join(root, '.cursor');
  const found = { skill: [], rule: [], command: [], agent: [] };
  const add = (kind, full) => {
    const item = shareKind(full);
    if (item && item.kind === kind) {
      found[kind].push({ ...item, rel: path.relative(root, full).split(path.sep).join('/') });
    }
  };
  for (const e of readEntries(path.join(base, 'skills'))) {
    const full = path.join(base, 'skills', e.name);
    if ((e.isDirectory() || (e.isSymbolicLink() && isDirectory(full))) && isFile(path.join(full, 'SKILL.md'))) {
      add('skill', full);
    }
  }
  for (const full of ruleFiles(path.join(base, 'rules'))) {
    add('rule', full);
  }
  for (const [kind, folder] of [['command', 'commands'], ['agent', 'agents']]) {
    for (const e of readEntries(path.join(base, folder))) {
      const full = path.join(base, folder, e.name);
      if (e.isFile() || (e.isSymbolicLink() && isFile(full))) {
        add(kind, full);
      }
    }
  }
  const byRel = (a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);
  return [...found.skill.sort(byRel), ...found.rule.sort(byRel), ...found.command.sort(byRel), ...found.agent.sort(byRel)];
}

// A name that passes nameError built from the given one, or ''.
function suggestName(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64)
    .replace(/[^a-z0-9]+$/, '');
}

// '' when the plugin can take an item of that kind under that name, else why not.
function shareNameError(pluginDir, kind, name) {
  return nameError(name) || clashError(pluginDir, kind, name);
}

// The text of a SKILL.md with its frontmatter `name:` set to newName, when that line equals oldName (quotes aside);
// else the text as it is.
function renameSkillName(text, oldName, newName) {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const open = /^---\r?\n/.exec(text.slice(start));
  if (!open) {
    return text;
  }
  let pos = start + open[0].length;
  while (pos < text.length) {
    let end = text.indexOf('\n', pos);
    if (end === -1) {
      end = text.length;
    }
    const line = text.slice(pos, end);
    if (/^---\r?$/.test(line)) {
      return text;
    }
    const m = /^name:[ \t]*(.*?)[ \t]*\r?$/.exec(line);
    if (m) {
      const quoted = /^(["'])(.*)\1$/.exec(m[1]);
      if ((quoted ? quoted[2] : m[1]) !== oldName) {
        return text;
      }
      return `${text.slice(0, pos)}name: ${yamlScalar(newName)}${line.endsWith('\r') ? '\r' : ''}${text.slice(end)}`;
    }
    pos = end + 1;
  }
  return text;
}

function renameSkill(file, oldName, newName) {
  const text = fs.readFileSync(file, 'utf8');
  const next = renameSkillName(text, oldName, newName);
  if (next !== text) {
    fs.writeFileSync(file, next);
  }
}

// Copies the item into the plugin folder as `name`: { file, skipped } or { error }. file: the copied rule, command or
// agent file, or the copied skill's SKILL.md. skipped: the links left out of a skill (relative to the skill, with '/').
// `repoDir` (default: the plugin folder) is the repository the copy must stay in.
function shareItem(item, pluginDir, name, repoDir = pluginDir) {
  const bad = shareNameError(pluginDir, item.kind, name);
  if (bad) {
    return { error: bad };
  }
  const badDest = destinationError(
    repoDir,
    path.join(pluginDir, KINDS[item.kind].folder, item.kind === 'skill' ? name : name + item.ext),
  );
  if (badDest) {
    return { error: badDest };
  }
  if (item.kind === 'skill') {
    const dest = path.join(pluginDir, KINDS.skill.folder, name);
    const skipped = [];
    try {
      const from = fs.realpathSync(item.src); // a skill folder that is itself a link is copied, not skipped
      const linkedEntry = item.entryFile && fs.lstatSync(item.entryFile).isSymbolicLink();
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.cpSync(from, dest, {
        recursive: true,
        errorOnExist: true,
        force: false,
        filter: (s) => {
          if (fs.lstatSync(s).isSymbolicLink()) {
            const relative = path.relative(from, s).split(path.sep).join('/');
            if (!linkedEntry || relative !== 'SKILL.md') {
              skipped.push(relative);
            }
            return false;
          }
          return true;
        },
      });
      const file = path.join(dest, 'SKILL.md');
      if (linkedEntry) {
        fs.copyFileSync(item.entryFile, file, fs.constants.COPYFILE_EXCL);
      }
      if (name !== item.name) {
        renameSkill(file, item.name, name);
      }
      return { file, skipped };
    } catch (err) {
      try {
        removeTree(dest);
      } catch {
        // nothing more to do: the error below is the one to report
      }
      return { error: err.message };
    }
  }
  const dest = path.join(pluginDir, KINDS[item.kind].folder, name + item.ext);
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(item.src, dest, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    return { error: err.message };
  }
  return { file: dest, skipped: [] };
}

function realOf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return '';
  }
}

function skillKeyWithEntry(item, renameTo = null) {
  const { skillFiles, keyBytes, isText, normalizeText } = require('./newRepo');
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
  const { contentKey, skillLinks } = require('./newRepo');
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
  const { contentKey } = require('./newRepo');
  try {
    if (item.kind === 'skill') {
      return skillKeyWithEntry(item, destName);
    }
    return contentKey({ kind: item.kind, src: item.src });
  } catch {
    return null;
  }
}

function canRemoveSharedOriginal({ item, snapshot, destFile, destName, skipped, inCatalog, canRemoveLocation }) {
  const { contentKey, skillLinks } = require('./newRepo');
  if (inCatalog !== true) {
    return { ok: false, reason: 'missingFromCatalog' };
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

module.exports = {
  shareKind,
  shareableItem,
  projectItems,
  suggestName,
  shareNameError,
  shareItem,
  renameSkillName,
  snapshotOriginal,
  expectedDestinationKey,
  canRemoveSharedOriginal,
};
