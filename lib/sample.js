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

// lstat, not existsSync: a link (even a dangling one) counts as there and is never written through.
function existsNoFollow(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

// Copies the files of sourceDir (dot folders included) that targetDir lacks; never overwrites, leaves extra target
// files. Returns the relative paths written, with `/`, sorted. A missing sourceDir throws.
function copyMissing(sourceDir, targetDir) {
  const written = [];
  const walk = (rel) => {
    const from = path.join(sourceDir, ...rel);
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const next = [...rel, e.name];
      if (e.isDirectory()) {
        walk(next);
      } else if (e.isFile()) {
        const to = path.join(targetDir, ...next);
        if (!existsNoFollow(to)) {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          try {
            // EXCL: a file created meanwhile (another window) is not overwritten
            fs.copyFileSync(path.join(sourceDir, ...next), to, fs.constants.COPYFILE_EXCL);
            written.push(next.join('/'));
          } catch (err) {
            if (err.code !== 'EEXIST') {
              throw err;
            }
          }
        }
      }
    }
  };
  walk([]);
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
