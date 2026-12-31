'use strict';

// The plugins of a team repository are made of ordinary files and folders: a symbolic link (or a Windows junction) in
// one of them is an error of its repository. This finds them, on disk and in a commit. It never follows, replaces or
// repairs a link. A skill in a folder that isn't looked into (SKIPPED) is refused the same way, as if it were a link.
// No dependency; never requires `vscode`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { MARKETPLACES } = require('./layout');

// Folder names where npm, Python and direnv make links: nothing below them is checked. One that is itself a link is an
// error, except `.git`, which is never content.
const SKIPPED = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.direnv']);
const DENIED = new Set(['EACCES', 'EPERM']);
const SKILL_FILE = 'SKILL.md';
const LINK_MODE = '120000';

function gitBlobOid(buf, algo = 'sha1') {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return crypto.createHash(algo).update(Buffer.concat([Buffer.from(`blob ${data.length}\0`), data])).digest('hex');
}

// In any case (`skill.md`): Windows and macOS open it as SKILL.md, and the rule is the same everywhere.
const isSkillFile = (name) => name.toLowerCase() === SKILL_FILE.toLowerCase();

// The skipped folder name that a skill's file (a path with '/') is in, which no skill can have, else ''.
function refusedSkillFolder(file) {
  const [name, folder] = file.split('/').reverse();
  return isSkillFile(name) && SKIPPED.has(folder) ? folder : '';
}

// file: a path that this module found. how: 'disk' (a link there) or 'git' (recorded as a link: on disk it may be an
// ordinary text file).
function linkError(file, how = 'disk') {
  const folder = refusedSkillFolder(file);
  let message = `${file} is a symbolic link. Replace it with an ordinary file.`;
  if (folder) {
    message = `${file}: a skill's folder can't be named ${folder}. Rename the folder.`;
  } else if (how === 'git') {
    message = `git records ${file} as a symbolic link. Delete it and commit, then add an ordinary file.`;
  }
  return Object.assign(new Error(message), { code: 'ETEAMLINK' });
}

// null when nothing is there.
function lstatOrNull(file, fsImpl = fs) {
  try {
    return fsImpl.lstatSync(file);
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
function linkOnPath(repoDir, file, fsImpl = fs) {
  const root = path.resolve(repoDir);
  const rel = path.relative(root, path.resolve(root, file));
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  const parts = rel.split(path.sep);
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    const st = lstatOrNull(current, fsImpl);
    if (!st) {
      return null;
    }
    if (st.isSymbolicLink()) {
      return parts.slice(0, i + 1).join('/');
    }
  }
  return null;
}

// Whether nothing below a folder that can't be listed can be opened. With the right to enter it, a file is still read by
// its name (`hooks/hooks.json`). Windows doesn't tell.
function isClosed(dir) {
  if (process.platform === 'win32') {
    return false;
  }
  try {
    fs.accessSync(dir, fs.constants.X_OK);
    return false;
  } catch (err) {
    return DENIED.has(err.code);
  }
}

// The name of the skill file that can be loaded from `dir`, else ''. One that can't be opened isn't loaded. SKILL.md is tried by
// its name first, as a folder that can't be listed may still be entered.
function skillFileIn(dir, fsImpl = fs) {
  const isFile = (name) => {
    try {
      return fsImpl.statSync(path.join(dir, name)).isFile();
    } catch {
      return false;
    }
  };
  if (isFile(SKILL_FILE)) {
    return SKILL_FILE;
  }
  try {
    return fsImpl.readdirSync(dir, { withFileTypes: true }).find((e) => isSkillFile(e.name) && isFile(e.name))?.name ?? '';
  } catch {
    return '';
  }
}

// The first link, or skill in a skipped folder, below `dir`. options: those of linkOnDisk. A
// junction reads as isSymbolicLink(), never isDirectory().
function walk(dir, rel, options) {
  const { fs: fsImpl } = options;
  let entries;
  try {
    entries = fsImpl.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (
      err.code === 'ENOENT' || err.code === 'ENOTDIR' || options.skipUnlistable ||
      (options.local && fsImpl === fs && DENIED.has(err.code) && isClosed(dir))
    ) {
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
    if (e.isDirectory() && SKIPPED.has(e.name)) {
      const skill = skillFileIn(path.join(dir, e.name), fsImpl);
      if (skill) {
        return `${child}/${skill}`;
      }
    } else if (e.isDirectory()) {
      const found = walk(path.join(dir, e.name), child, options);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

// The first link, or skill in a skipped folder, in the plugin folders (`folders`: relative to the repository with '/', ''
// for its root), on the way to them, or at marketplace.json; else null. A folder that can't be listed throws, unless `skipUnlistable`: for a caller
// that writes nothing below such a folder anyway.
// `local`: a local clone or the drafts, which hold more than what the team gets. A folder that can be neither listed nor
// entered is then skipped: no host can load from it.
function linkOnDisk(repoDir, folders, { skipUnlistable = false, local = false, fs: fsImpl = fs } = {}) {
  for (const file of MARKETPLACES) {
    const marketplace = linkOnPath(repoDir, file, fsImpl);
    if (marketplace !== null) {
      return marketplace;
    }
  }
  for (const folder of new Set(folders)) {
    const onWay = folder ? linkOnPath(repoDir, folder, fsImpl) : null;
    const rootSkill = onWay === null && SKIPPED.has(path.posix.basename(folder))
      ? skillFileIn(path.join(repoDir, folder), fsImpl) : '';
    if (rootSkill) {
      return `${folder}/${rootSkill}`;
    }
    const found = onWay ?? walk(path.join(repoDir, folder), folder, { skipUnlistable, local, fs: fsImpl });
    if (found !== null) {
      return found;
    }
  }
  return null;
}

// Every link and every skill in a skipped folder that a commit or tree records, wherever it is: [{ path }]. Throws
// when git fails.
async function linksInTree(run, repoDir, treeish) {
  const r = await run(['ls-tree', '-r', '-z', treeish], repoDir, undefined, { trim: false });
  if (r.code !== 0) {
    throw new Error(`git ls-tree failed: ${r.stderr || r.stdout}`);
  }
  const links = [];
  for (const record of r.stdout.split('\0')) {
    const m = /^(\d+) \w+ [0-9a-f]+\t([\s\S]+)$/.exec(record);
    if (m && (m[1] === LINK_MODE || refusedSkillFolder(m[2]))) {
      links.push({ path: m[2] });
    }
  }
  return links;
}

// The links of linksInTree that the rule covers: in a plugin folder, on the way to one, or at marketplace.json.
// keyOf(path): the same for two paths that the disk takes for one (codeVersions.keyOfDisk), as `folders` can spell a folder in
// another case than git.
function inFolders(links, folders, keyOf = (file) => file) {
  const isAtOrBelow = (file, folder) => keyOf(file) === keyOf(folder) || keyOf(file).startsWith(`${keyOf(folder)}/`);
  const covers = (folder, file) => {
    if (isAtOrBelow(folder, file)) {
      return true;
    }
    if (folder !== '' && !isAtOrBelow(file, folder)) {
      return false;
    }
    const above = file.split('/').slice(folder ? folder.split('/').length : 0, refusedSkillFolder(file) ? -2 : -1);
    return !above.some((name) => SKIPPED.has(name));
  };
  return links.filter(({ path: file }) => MARKETPLACES.some((marketplace) => isAtOrBelow(marketplace, file)) ||
    folders.some((folder) => covers(folder, file)));
}

// Why nothing of a repository may be copied, as an error with `linkPath`, else null: the first link in its plugins on disk.
// What a managed clone gets from the server is checked before it is installed (codeVersions.refusedLink). `local`: as for
// linkOnDisk; in a managed clone, syncCopy reports a folder that can't be listed. A check that can't be done is an error
// too, never a pass, with its own code (ELINKCHECK, no `linkPath`): it may pass a moment later.
function repoLink({ repoDir, folders, local = false }) {
  try {
    const found = linkOnDisk(repoDir, folders, { local, skipUnlistable: !local });
    return found === null ? null : Object.assign(linkError(found), { linkPath: found });
  } catch (err) {
    return Object.assign(new Error(`cannot check for symbolic links: ${err.message}`), { code: 'ELINKCHECK' });
  }
}

module.exports = { SKIPPED, gitBlobOid, linkError, linkOnPath, linkOnDisk, linksInTree, inFolders, repoLink };
