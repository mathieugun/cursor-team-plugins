'use strict';

// The bundled sample: a catalog followed as a local repository and a project to try it in, copied from
// resources/sample into the extension's storage so that nothing is registered from the install folder.
const fs = require('fs');
const path = require('path');

const CATALOG_DIR = 'sample-catalog'; // under <storage>/.cursor/plugins: Cursor lists a SKILL.md as a skill only there
const PROJECT_DIR = 'sample-project'; // under the extension's storage
const README = 'README.md';

function samplePaths(storage, extensionRoot) {
  return {
    catalogSource: path.join(extensionRoot, 'resources', 'sample', 'catalog'),
    projectSource: path.join(extensionRoot, 'resources', 'sample', 'project'),
    catalogDir: path.join(storage, '.cursor', 'plugins', CATALOG_DIR),
    projectDir: path.join(storage, PROJECT_DIR),
  };
}

// The parent has already been checked. If another window created this entry, check its type before using it.
function ensureDirectory(dir) {
  let stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) {
    try {
      fs.mkdirSync(dir);
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') {
        throw err;
      }
    }
    stat = fs.lstatSync(dir);
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`sample destination is a linked directory: ${dir}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`sample destination is not a directory: ${dir}`);
  }
}

// Copies missing files below storage, keeping existing files and file links. Directory checks and subsequent writes
// are separate pathname operations. Returns the sorted relative paths written. A missing sourceDir throws.
function copyMissing(sourceDir, targetDir, storage) {
  const relative = path.relative(storage, targetDir);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`sample destination must be inside extension storage: ${targetDir}`);
  }
  const written = [];
  const walk = (entries, rel) => {
    const toDir = path.join(targetDir, ...rel);
    for (const e of entries) {
      const next = [...rel, e.name];
      const from = path.join(sourceDir, ...next);
      const to = path.join(toDir, e.name);
      if (e.isDirectory()) {
        ensureDirectory(to);
        walk(fs.readdirSync(from, { withFileTypes: true }), next);
      } else if (e.isFile() && !fs.lstatSync(to, { throwIfNoEntry: false })) {
        try {
          // EXCL: a file created meanwhile (another window) is not overwritten
          fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
          written.push(next.join('/'));
        } catch (err) {
          if (err.code !== 'EEXIST') {
            throw err;
          }
        }
      }
    }
  };
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  fs.mkdirSync(storage, { recursive: true });
  let dir = storage;
  for (const component of relative.split(path.sep)) {
    dir = path.join(dir, component);
    ensureDirectory(dir);
  }
  walk(entries, []);
  return written.sort();
}

// The sample project's README to open when this window is the sample project, else null (also when a tab shows it
// already, as text or as a Markdown preview the user opened).
function readmeToShow(folderPath, projectDir, openTabLabels, platform = process.platform) {
  if (!folderPath) {
    return null;
  }
  const norm = (p) => (platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  if (norm(folderPath) !== norm(projectDir)) {
    return null;
  }
  const readme = path.join(projectDir, README);
  if (!fs.existsSync(readme)) {
    return null;
  }
  if (openTabLabels.includes(README) || openTabLabels.includes(`Preview ${README}`)) {
    return null;
  }
  return readme;
}

module.exports = { CATALOG_DIR, PROJECT_DIR, samplePaths, copyMissing, readmeToShow };
