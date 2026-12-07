'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TMP_PREFIX = 'team-plugins-';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
}

// Removes the folders `tmpDir()` made in `dir` that were last modified more than `maxAgeMs` ago: leftovers of
// interrupted runs, which their own `t.after` or exit handler never removed. A folder that can't be removed is left for
// the next run. Returns the number removed.
function removeOldTempDirs({ dir = os.tmpdir(), maxAgeMs = 60 * 60 * 1000, now = Date.now() } = {}) {
  const name = new RegExp(`^${TMP_PREFIX}[A-Za-z0-9]{6}$`);
  let removed = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !name.test(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    try {
      if (now - fs.statSync(full).mtimeMs > maxAgeMs) {
        rmDir(full);
        removed++;
      }
    } catch {}
  }
  return removed;
}

function rmDir(dir) {
  require('../lib/sync').removeTree(dir);
}

function writeFile(root, rel, text = '') {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  return full;
}

// makePlugin(root, folder, { name, skills: [names], rules: [file names], extra: {rel: text}, manifest: false })
function makePlugin(root, folder, { name, skills = [], rules = [], extra = {}, manifest = true } = {}) {
  if (manifest) {
    writeFile(root, `${folder}/.cursor-plugin/plugin.json`, JSON.stringify({ name: name || folder }));
  }
  for (const s of skills) {
    writeFile(root, `${folder}/skills/${s}/SKILL.md`, `---\nname: ${s}\ndescription: Skill ${s}.\n---\nbody\n`);
  }
  for (const r of rules) {
    writeFile(root, `${folder}/rules/${r}`, `---\ndescription: Rule ${r}\n---\nbody\n`);
  }
  for (const [rel, text] of Object.entries(extra)) {
    writeFile(root, `${folder}/${rel}`, text);
  }
}

const IDENTITY = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  }
  return r.stdout.trim();
}

function gitAvailable() {
  const r = spawnSync('git', ['--version'], { encoding: 'utf8' });
  return !r.error && r.status === 0;
}

function commitAll(cwd, message) {
  git(['add', '-A'], cwd);
  git([...IDENTITY, 'commit', '-m', message], cwd);
  return git(['rev-parse', 'HEAD'], cwd);
}

// Replaces `from` by `to` (same length) in the files of `root`, except under folders named `objects` (git's compressed
// objects never hold a plain path). Binary files are safe: the bytes around an occurrence are not touched.
function renameInFiles(root, from, to) {
  if (Buffer.byteLength(from) !== Buffer.byteLength(to)) {
    throw new Error('copyFixture: folder names of different lengths');
  }
  const fromBuf = Buffer.from(from);
  const toBuf = Buffer.from(to);
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'objects') {
          walk(full);
        }
      } else if (entry.isFile()) {
        const buf = fs.readFileSync(full);
        let i = buf.indexOf(fromBuf);
        if (i === -1) {
          continue;
        }
        while (i !== -1) {
          toBuf.copy(buf, i);
          i = buf.indexOf(fromBuf, i + fromBuf.length);
        }
        fs.writeFileSync(full, buf);
      }
    }
  };
  walk(root);
}

const fixtureTemplates = new Map(); // key -> promise of the template's root
const templateRoots = [];

// A git fixture built once per process and key, copied for each test. `build(root)` (sync or async, its return value is
// ignored) fills a template folder the first time a key is asked for; every call then returns the root of its own copy,
// removed after the test (`t.after`). The copy's folder name replaces the template's in every file outside `objects`
// folders (remote URLs, reflogs), so no git call is made. `build` must not keep closures or paths: compute everything
// from the returned root. A copy would still point into the template through a path in a working-tree folder named
// `objects`, `objects/info/alternates` (`clone --shared`/`--reference`) or a symbolic link: keep them out of fixtures. The index's stat data is stale in a copy: porcelain commands (`status`, `diff`, `stash`, ...)
// refresh it, `git diff-files` and `git diff-index` need `git update-index --refresh` first. The templates are removed
// when the process exits. A build that throws makes every call for that key reject with the same error.
async function copyFixture(t, key, build) {
  if (!fixtureTemplates.has(key)) {
    const templateRoot = tmpDir();
    if (templateRoots.length === 0) {
      process.once('exit', () => {
        for (const dir of templateRoots) {
          try {
            rmDir(dir);
          } catch {}
        }
      });
    }
    templateRoots.push(templateRoot);
    fixtureTemplates.set(
      key,
      (async () => {
        await build(templateRoot);
        return templateRoot;
      })(),
    );
  }
  const templateRoot = await fixtureTemplates.get(key);
  const root = tmpDir();
  t.after(() => rmDir(root));
  fs.cpSync(templateRoot, root, { recursive: true });
  renameInFiles(root, path.basename(templateRoot), path.basename(root));
  return root;
}

module.exports = { tmpDir, removeOldTempDirs, rmDir, writeFile, makePlugin, git, gitAvailable, commitAll, IDENTITY, copyFixture };
