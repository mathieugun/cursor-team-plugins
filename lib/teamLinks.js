'use strict';

// The plugins of a team repository are made of ordinary files and folders: a symbolic link (or a Windows junction) in
// one of them is an error of its repository. This finds them, on disk and in a commit. It never follows, replaces or
// repairs a link. No dependency; never requires `vscode`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Folder names where npm and Python make links: nothing below them is checked. One that is itself a link is an error,
// except `.git`, which is never content.
const SKIPPED = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv']);
const MARKETPLACE = '.cursor-plugin/marketplace.json';
const LINK_MODE = '120000';

function gitBlobOid(buf, algo = 'sha1') {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return crypto.createHash(algo).update(Buffer.concat([Buffer.from(`blob ${data.length}\0`), data])).digest('hex');
}

// how: 'disk' (a link there) or 'git' (recorded as a link: on disk it may be an ordinary text file).
function linkError(file, how = 'disk') {
  const message = how === 'git'
    ? `git records ${file} as a symbolic link. Delete it and commit, then add an ordinary file.`
    : `${file} is a symbolic link. Replace it with an ordinary file.`;
  return Object.assign(new Error(message), { code: 'ETEAMLINK' });
}

// null when nothing is there.
function lstatOrNull(file) {
  try {
    return fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return null;
    }
    throw err;
  }
}

// The first link on the way from the repository folder to `file` (absolute, or relative to the repository), the file
// itself included: its path relative to the repository, with '/', else null. The repository folder may itself be
// reached through a link: only what is below it counts.
function linkOnPath(repoDir, file) {
  const root = path.resolve(repoDir);
  const rel = path.relative(root, path.resolve(root, file));
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  const parts = rel.split(path.sep);
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    const st = lstatOrNull(current);
    if (!st) {
      return null;
    }
    if (st.isSymbolicLink()) {
      return parts.slice(0, i + 1).join('/');
    }
  }
  return null;
}

// A junction reads as isSymbolicLink(), never isDirectory().
function walk(dir, rel, skipUnlistable) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR' || skipUnlistable) {
      return null;
    }
    throw Object.assign(new Error(`${rel || 'the repository folder'} can't be read (${err.code || err.message})`), {
      code: err.code,
    });
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink() && e.name !== '.git') {
      return child;
    }
    if (e.isDirectory() && !SKIPPED.has(e.name)) {
      const found = walk(path.join(dir, e.name), child, skipUnlistable);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

// The first link in the plugin folders (`folders`: relative to the repository with '/', '' for its root), on the way to
// them, or at marketplace.json; else null. A folder that can't be listed throws, unless `skipUnlistable`: for a caller
// that writes nothing below such a folder anyway.
function linkOnDisk(repoDir, folders, { skipUnlistable = false } = {}) {
  const marketplace = linkOnPath(repoDir, MARKETPLACE);
  if (marketplace !== null) {
    return marketplace;
  }
  for (const folder of new Set(folders)) {
    const onWay = folder ? linkOnPath(repoDir, folder) : null;
    const found = onWay ?? walk(path.join(repoDir, folder), folder, skipUnlistable);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

// Every link a commit or tree records, wherever it is: [{ path, oid }]. Throws when git fails.
async function linksInTree(run, repoDir, treeish) {
  const r = await run(['ls-tree', '-r', '-z', treeish], repoDir, undefined, { trim: false });
  if (r.code !== 0) {
    throw new Error(`git ls-tree failed: ${r.stderr || r.stdout}`);
  }
  const links = [];
  for (const record of r.stdout.split('\0')) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(record);
    if (m && m[1] === LINK_MODE) {
      links.push({ path: m[3], oid: m[2] });
    }
  }
  return links;
}

// The links of linksInTree that the rule covers: in a plugin folder, on the way to one, or at marketplace.json.
function inFolders(links, folders) {
  const covers = (folder, file) => {
    if (folder === file || folder.startsWith(`${file}/`)) {
      return true;
    }
    if (folder !== '' && !file.startsWith(`${folder}/`)) {
      return false;
    }
    return !file.slice(folder ? folder.length + 1 : 0).split('/').slice(0, -1).some((name) => SKIPPED.has(name));
  };
  return links.filter(({ path: file }) => MARKETPLACE === file || MARKETPLACE.startsWith(`${file}/`) ||
    folders.some((folder) => covers(folder, file)));
}

// Those of `links` that are on disk as a text file holding the link's target, which is how git writes a link with
// core.symlinks=false. An edited or deleted one is a repair under way.
function stillText(repoDir, links) {
  return links.filter(({ path: file, oid }) => {
    const full = path.join(repoDir, file);
    if (!lstatOrNull(full)?.isFile()) {
      return false;
    }
    return gitBlobOid(fs.readFileSync(full), oid.length === 64 ? 'sha256' : 'sha1') === oid;
  });
}

// Why nothing of a repository may be copied or published, as an error with `linkPath`, else null: the first link in
// its plugins, on disk, or recorded by `commit` (that of a managed clone; '' for none) and written as a text file there.
// `cache`: a Map that keeps the links of each commit. A check that can't be done is an error too, never a pass, with its
// own code (ELINKCHECK, no `linkPath`): it may pass a moment later.
async function repoLink({ run, repoDir, folders, commit, cache }) {
  const refusal = (file, how) => Object.assign(linkError(file, how), { linkPath: file });
  try {
    const found = linkOnDisk(repoDir, folders);
    if (found !== null) {
      return refusal(found);
    }
    if (!commit) {
      return null;
    }
    let links = cache.get(commit);
    if (!links) {
      links = await linksInTree(run, repoDir, commit);
      cache.set(commit, links);
    }
    // filtered each time: an uncommitted edit of marketplace.json changes the folders and not the commit
    const [text] = stillText(repoDir, inFolders(links, folders));
    return text ? refusal(text.path, 'git') : null;
  } catch (err) {
    return Object.assign(new Error(`cannot check for symbolic links: ${err.message}`), { code: 'ELINKCHECK' });
  }
}

module.exports = { SKIPPED, gitBlobOid, linkError, linkOnPath, linkOnDisk, linksInTree, inFolders, stillText, repoLink };
