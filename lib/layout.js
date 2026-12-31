'use strict';

const fs = require('fs');
const path = require('path');
const { foldName } = require('./fsUtil');
const { MANIFEST_FILES } = require('./hooks');

const NEUTRAL_MARKETPLACE = '.team-plugins/marketplace.json';
const CURSOR_MARKETPLACE = '.cursor-plugin/marketplace.json';
const MARKETPLACES = [NEUTRAL_MARKETPLACE, CURSOR_MARKETPLACE];
const CURSOR_FOLDERS = ['agents', 'hooks'];
const CURSOR_FILES = ['mcp.json', '.mcp.json'];
const isUnder = (rel, folder) => rel === folder || rel.startsWith(`${folder}/`);

// cause: the error of a read that failed. Without one the layout or its JSON is wrong, and only an edit repairs it.
function layoutError(message, cause) {
  return Object.assign(new Error(message, cause && { cause }), { code: 'ETEAMLAYOUT' });
}

// Whether only an edit of the repository repairs what refuses it: a link, a wrong layout or bad JSON, not a read that failed.
const needsEdit = (err) => err?.code === 'ETEAMLINK' || (err?.code === 'ETEAMLAYOUT' && !err.cause);

const readError = (what, err) => layoutError(`Cannot read ${what}: ${err.code || err.message}`, err);

// As lib/teamLinks.js reports a link: that file needs this one.
function marketplaceLink(rel, kind) {
  return Object.assign(new Error(`${rel} is a symbolic link. Replace it with an ordinary ${kind}.`), { code: 'ETEAMLINK', linkPath: rel });
}

function marketplacePath(has) {
  if (!has(NEUTRAL_MARKETPLACE)) {
    return CURSOR_MARKETPLACE;
  }
  if (has(CURSOR_MARKETPLACE)) {
    throw layoutError(`Both ${NEUTRAL_MARKETPLACE} and ${CURSOR_MARKETPLACE} exist. Keep one marketplace.`);
  }
  return NEUTRAL_MARKETPLACE;
}

function marketplaceFile(repoDir, fsImpl = fs) {
  const entries = (rel) => {
    try {
      return fsImpl.readdirSync(path.join(repoDir, rel), { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        return [];
      }
      throw readError(rel || repoDir, err);
    }
  };
  const stat = (p) => {
    try {
      return fsImpl.lstatSync(path.join(repoDir, p));
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        return null;
      }
      throw readError(p, err);
    }
  };
  const matching = (parent, name) => entries(parent).filter((entry) => foldName(entry.name) === foldName(name));
  const actual = (parent, name) => {
    const matches = matching(parent, name);
    if (matches.length > 1) {
      throw layoutError(`${path.posix.join(parent, name)} has ambiguous spelling.`);
    }
    return matches[0];
  };
  const neutralParent = path.posix.dirname(NEUTRAL_MARKETPLACE);
  const neutralRoot = actual('', neutralParent);
  if (neutralRoot?.isSymbolicLink()) {
    throw marketplaceLink(neutralRoot.name, 'folder');
  }
  if (neutralRoot && !neutralRoot.isDirectory()) {
    throw layoutError(`${NEUTRAL_MARKETPLACE} must be an ordinary file.`);
  }
  const neutral = neutralRoot && actual(neutralRoot.name, 'marketplace.json');
  if (neutral?.isSymbolicLink()) {
    throw marketplaceLink(`${neutralRoot.name}/${neutral.name}`, 'file');
  }
  if (neutral && (!neutral.isFile() || neutralRoot.name !== neutralParent || neutral.name !== 'marketplace.json')) {
    throw layoutError(`${NEUTRAL_MARKETPLACE} must be an ordinary file with this exact spelling.`);
  }
  const has = (rel) => {
    if (rel === NEUTRAL_MARKETPLACE) {
      return Boolean(neutral);
    }
    const parent = path.posix.dirname(rel);
    if (neutral) {
      // Check competing metadata even on filesystems that distinguish case.
      return matching('', parent).some((entry) => entry.isSymbolicLink() ||
        (entry.isDirectory() && matching(entry.name, path.posix.basename(rel)).length > 0));
    }
    const root = stat(parent);
    if (root?.isSymbolicLink()) {
      throw marketplaceLink(parent, 'folder');
    }
    const entry = root?.isDirectory() ? stat(rel) : null;
    if (entry?.isSymbolicLink()) {
      throw marketplaceLink(rel, 'file');
    }
    return entry !== null;
  };
  const chosen = marketplacePath(has);
  if (chosen === CURSOR_MARKETPLACE) {
    has(chosen); // Legacy repositories still reject links to the marketplace.
  }
  return path.resolve(repoDir, chosen);
}

function isNeutral(repoDir, fsImpl = fs) {
  return path.basename(path.dirname(marketplaceFile(repoDir, fsImpl))) === path.posix.dirname(NEUTRAL_MARKETPLACE);
}

// Paths have '/' and are relative to the registered or source plugin. Keep the source path for a shared file.
function isCursorComponent(rel) {
  return CURSOR_FILES.includes(rel) || CURSOR_FOLDERS.some((folder) => isUnder(rel, folder));
}

function cursorPath(rel, neutral) {
  return neutral && isCursorComponent(rel) ? `cursor/${rel}` : rel;
}

const foldUnder = (rel, folders) => folders.some((folder) => isUnder(rel, foldName(folder)));
const manifestPath = (rel) => foldUnder(foldName(rel), MANIFEST_FILES);

function publishedPath(rel, neutral) {
  if (!neutral) {
    return rel;
  }
  if (rel.startsWith('cursor/') && isCursorComponent(rel.slice('cursor/'.length))) {
    return rel.slice('cursor/'.length);
  }
  return foldUnder(foldName(rel), [
    'cursor', 'opencode', path.posix.dirname(NEUTRAL_MARKETPLACE), CURSOR_MARKETPLACE, ...CURSOR_FOLDERS, ...CURSOR_FILES,
  ]) || manifestPath(rel)
    ? null
    : rel;
}

// All paths Cursor can see in a neutral copy must have one source on every supported filesystem.
// Check directories as well as files so two differently spelled directory names can't be merged.
function validateNeutralPlugin(dir, { fs: fsImpl = fs } = {}) {
  const seen = new Map();
  const see = (rel, published) => {
    const key = foldName(published);
    if (seen.has(key)) {
      throw layoutError(`${seen.get(key)} and ${rel} have the same published name.`);
    }
    seen.set(key, rel);
  };
  const visit = (parent) => {
    let entries;
    try {
      entries = fsImpl.readdirSync(path.join(dir, parent), { withFileTypes: true });
    } catch (err) {
      throw readError(parent || dir, err);
    }
    for (const entry of entries) {
      if (entry.name === '.git') {
        continue;
      }
      const rel = parent ? `${parent}/${entry.name}` : entry.name;
      const folded = foldName(rel);
      if (manifestPath(rel)) {
        throw layoutError(`${rel} is reserved for a manifest in the Cursor copy. Remove the manifest from the neutral plugin.`);
      }
      if (!parent && foldUnder(folded, [...CURSOR_FOLDERS, ...CURSOR_FILES])) {
        throw layoutError(`${rel} is reserved in a neutral plugin. Move the Cursor component under cursor/.`);
      }
      if (['cursor', 'opencode'].some((host) => foldName(host) === folded)) {
        if (!entry.isDirectory() || rel !== rel.toLowerCase()) {
          throw layoutError(`${rel} must be an ordinary lowercase host folder.`);
        }
        if (rel === 'cursor') {
          visit(rel);
        }
        continue;
      }
      if (parent === 'cursor' && foldUnder(foldName(entry.name), [...CURSOR_FOLDERS, ...CURSOR_FILES])) {
        if (!(CURSOR_FOLDERS.includes(entry.name) && entry.isDirectory()) &&
          !(CURSOR_FILES.includes(entry.name) && entry.isFile())) {
          throw layoutError(`${rel} must have the expected lowercase spelling and file type.`);
        }
      }
      const published = publishedPath(rel, true);
      if (published !== null) {
        if (entry.name.includes('\\')) {
          throw layoutError(`${rel} has a backslash in its name.`);
        }
        see(rel, published);
        if (entry.isDirectory()) {
          visit(rel);
        }
      }
    }
  };
  visit('');
}

module.exports = {
  NEUTRAL_MARKETPLACE, CURSOR_MARKETPLACE, MARKETPLACES, marketplacePath, marketplaceFile, isNeutral, layoutError, readError, needsEdit,
  cursorPath, publishedPath, validateNeutralPlugin,
};
