'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SKIPPED, gitBlobOid, linkError, linkOnPath, linkOnDisk, linksInTree, inFolders, stillText, repoLink } = require('../lib/teamLinks');
const { makeGit } = require('../lib/git');
const { tmpDir, rmDir, writeFile, makePlugin, git, commitAll } = require('./helpers');

// A repository with plugins `review` and `tools`, and a folder outside it.
function setup(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'review', { skills: ['a'], rules: ['x.mdc'] });
  makePlugin(repo, 'plugins/tools', { skills: ['b'] });
  writeFile(repo, 'AGENTS.md', 'agents');
  writeFile(repo, '.cursor-plugin/marketplace.json', '{}');
  writeFile(root, 'outside/x.txt', 'outside');
  return { root, repo, folders: ['review', 'plugins/tools'] };
}

// A folder link needs no privilege on Windows (a junction); a file link may.
function link(t, target, at, type = 'junction') {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  try {
    fs.symlinkSync(target, at, type);
    return true;
  } catch (err) {
    if (err.code !== 'EPERM') {
      throw err;
    }
    t.skip('file symlinks need privileges');
    return false;
  }
}

test('a repository without links has none', (t) => {
  const f = setup(t);
  assert.equal(linkOnDisk(f.repo, f.folders), null);
  assert.equal(linkOnDisk(f.repo, ['missing', 'review/rules/x.mdc']), null);
});

test('a link to a folder inside the plugin, outside the repository or nowhere is found', (t) => {
  const f = setup(t);
  for (const target of [path.join(f.repo, 'review', 'skills'), path.join(f.root, 'outside'), path.join(f.root, 'gone')]) {
    const at = path.join(f.repo, 'review', 'skills', 'a', 'other');
    link(t, target, at);
    assert.equal(linkOnDisk(f.repo, f.folders), 'review/skills/a/other');
    fs.unlinkSync(at);
  }
  assert.equal(fs.readFileSync(path.join(f.root, 'outside', 'x.txt'), 'utf8'), 'outside');
});

test('a linked plugin folder, a folder above it, the manifest and dot files are found', (t) => {
  const f = setup(t);
  const moved = path.join(f.root, 'moved');
  for (const rel of ['review', 'plugins', '.cursor-plugin']) {
    const at = path.join(f.repo, rel);
    fs.renameSync(at, moved);
    link(t, moved, at);
    assert.equal(linkOnDisk(f.repo, f.folders), rel);
    fs.unlinkSync(at);
    fs.renameSync(moved, at);
  }
  for (const rel of ['.cursor-plugin/marketplace.json', 'review/.cursor-plugin/plugin.json', 'review/rules/.name.mdc',
    'review/.mcp.json']) {
    const at = path.join(f.repo, rel);
    fs.rmSync(at, { force: true });
    if (!link(t, path.join(f.repo, 'AGENTS.md'), at, 'file')) {
      return;
    }
    assert.equal(linkOnDisk(f.repo, f.folders), rel);
    fs.unlinkSync(at);
  }
});

test('links outside the plugin folders and in skipped folders are fine', (t) => {
  const f = setup(t);
  for (const name of SKIPPED) {
    link(t, path.join(f.root, 'outside'), path.join(f.repo, 'review', name, 'bin'));
  }
  link(t, path.join(f.root, 'outside'), path.join(f.repo, 'docs', 'linked'));
  assert.equal(linkOnDisk(f.repo, f.folders), null);
  if (link(t, path.join(f.repo, 'AGENTS.md'), path.join(f.repo, 'CLAUDE.md'), 'file')) {
    assert.equal(linkOnDisk(f.repo, f.folders), null);
  }
});

test('a link named like a skipped folder is found', (t) => {
  const f = setup(t);
  const outside = path.join(f.root, 'outside');
  for (const name of SKIPPED) {
    const at = path.join(f.repo, 'review', 'scripts', name);
    link(t, outside, at);
    assert.equal(linkOnDisk(f.repo, f.folders), name === '.git' ? null : `review/scripts/${name}`);
    fs.unlinkSync(at);
  }
  const covered = inFolders([{ path: 'review/scripts/venv' }, { path: 'review/venv/bin/python' }], f.folders);
  assert.deepEqual(covered, [{ path: 'review/scripts/venv' }]);
});

test('a plugin at the root of the repository covers all of it', (t) => {
  const f = setup(t);
  link(t, path.join(f.root, 'outside'), path.join(f.repo, 'docs'));
  assert.equal(linkOnDisk(f.repo, ['']), 'docs');
});

test('a repository folder reached through a link is fine', (t) => {
  const f = setup(t);
  const reached = path.join(f.root, 'reached');
  link(t, f.repo, reached);
  assert.equal(linkOnDisk(reached, f.folders), null);
  assert.equal(linkOnPath(reached, path.join(reached, 'review', 'rules', 'x.mdc')), null);
});

test('linkOnPath names the first link on the way to one path', (t) => {
  const f = setup(t);
  link(t, path.join(f.root, 'outside'), path.join(f.repo, 'review', 'assets'));
  assert.equal(linkOnPath(f.repo, path.join(f.repo, 'review', 'assets', 'x.txt')), 'review/assets');
  assert.equal(linkOnPath(f.repo, 'review/assets'), 'review/assets');
  assert.equal(linkOnPath(f.repo, 'review/rules/x.mdc'), null);
  assert.equal(linkOnPath(f.repo, 'review/rules/x.mdc/below'), null);
  assert.equal(linkOnPath(f.repo, path.join(f.root, 'outside')), null);
});

test('a folder that cannot be listed throws, unless the caller skips it', (t) => {
  const f = setup(t);
  const readdir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, ...rest) => {
    if (String(dir).endsWith('skills')) {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    }
    return readdir(dir, ...rest);
  });
  assert.throws(() => linkOnDisk(f.repo, ['review']), { code: 'EACCES', message: "review/skills can't be read (EACCES)" });
  assert.equal(linkOnDisk(f.repo, ['review'], { skipUnlistable: true }), null);
});

test('a Python environment is skipped by its name only, also in a local clone', (t) => {
  const f = setup(t);
  for (const name of ['venv', '.venv', 'env']) {
    writeFile(f.repo, `review/${name}/pyvenv.cfg`, 'home = /usr/bin');
    link(t, path.join(f.root, 'outside'), path.join(f.repo, 'review', name, 'bin'));
  }
  for (const local of [true, false]) {
    assert.equal(linkOnDisk(f.repo, f.folders, { local }), 'review/env/bin');
  }
  fs.unlinkSync(path.join(f.repo, 'review', 'env', 'bin'));
  assert.equal(linkOnDisk(f.repo, f.folders, { local: true }), null);
});

test('in a local clone, a folder is skipped only when nothing in it can be opened', async (t) => {
  if (process.platform === 'win32' || process.getuid() === 0) {
    t.skip('needs folders without permissions');
    return;
  }
  const f = setup(t);
  const skill = path.join(f.repo, 'review', 'skills', 'a');
  const check = (local) => repoLink({ repoDir: f.repo, folders: ['review'], commit: '', cache: new Map(), local });
  fs.unlinkSync(path.join(skill, 'SKILL.md'));
  link(t, path.join(f.root, 'outside', 'x.txt'), path.join(skill, 'SKILL.md'), 'file');
  try {
    fs.chmodSync(skill, 0o000);
    assert.equal(await check(true), null);
    assert.equal((await check(false)).code, 'ELINKCHECK');
    fs.chmodSync(skill, 0o111); // its files are still read by name
    assert.equal((await check(true)).code, 'ELINKCHECK');
    fs.chmodSync(skill, 0o000);
    link(t, path.join(f.root, 'outside'), path.join(f.repo, 'review', 'z-linked'));
    assert.equal((await check(true)).linkPath, 'review/z-linked', 'the rest is still checked');
  } finally {
    fs.chmodSync(skill, 0o755);
  }
});

test('in a local clone, any other error of a folder is a failed check', async (t) => {
  const f = setup(t);
  t.mock.method(fs, 'readdirSync', () => {
    throw Object.assign(new Error('failed'), { code: 'EMFILE' });
  });
  const failed = await repoLink({ repoDir: f.repo, folders: ['review'], commit: '', cache: new Map(), local: true });
  assert.equal(failed.code, 'ELINKCHECK');
});

test('a skill in a folder with a skipped name is refused, linked or not', (t) => {
  const f = setup(t);
  for (const name of SKIPPED) {
    const dir = path.join(f.repo, 'review', 'skills', name);
    writeFile(dir, 'notes.md', 'no skill');
    writeFile(dir, 'pkg/SKILL.md', 'the skill of a package');
    assert.equal(linkOnDisk(f.repo, f.folders), null, name);
    writeFile(dir, 'SKILL.md', 'a skill');
    for (const options of [{}, { local: true }, { skipUnlistable: true }]) {
      assert.equal(linkOnDisk(f.repo, f.folders, options), `review/skills/${name}/SKILL.md`);
    }
    assert.equal(linkOnDisk(f.repo, ['plugins/tools']), null, 'not in that plugin');
    rmDir(dir);
  }
  const outside = writeFile(f.root, 'outside/SKILL.md', 'outside');
  if (link(t, outside, path.join(f.repo, 'review', 'skills', 'venv', 'SKILL.md'), 'file')) {
    assert.equal(linkOnDisk(f.repo, f.folders), 'review/skills/venv/SKILL.md');
  }
});

test('a SKILL.md at the root of a plugin whose folder has a skipped name is refused, on disk as in git', async (t) => {
  const f = setup(t);
  makePlugin(f.repo, 'plugins/venv', { skills: ['a'] });
  const folders = ['plugins/venv'];
  assert.equal(linkOnDisk(f.repo, folders), null, 'the name alone is fine');
  writeFile(f.repo, 'plugins/venv/SKILL.md', 'a skill');
  assert.equal(linkOnDisk(f.repo, folders), 'plugins/venv/SKILL.md');
  git(['init', '-q', '-b', 'main'], f.repo);
  git(['add', '-f', '-A'], f.repo);
  commitAll(f.repo, 'a plugin named venv');
  assert.deepEqual(inFolders(await linksInTree(makeGit(), f.repo, 'HEAD'), folders).map((l) => l.path), ['plugins/venv/SKILL.md']);
});

test('linksInTree and inFolders cover a skill in a folder with a skipped name', async (t) => {
  const f = setup(t);
  git(['init', '-q', '-b', 'main'], f.repo);
  for (const rel of ['review/skills/venv/SKILL.md', 'review/skills/venv/other.md', 'review/node_modules/venv/SKILL.md',
    'docs/venv/SKILL.md']) {
    writeFile(f.repo, rel, 'x');
  }
  git(['add', '-f', '-A'], f.repo);
  commitAll(f.repo, 'a skill named venv');
  const found = inFolders(await linksInTree(makeGit(), f.repo, 'HEAD'), f.folders);
  assert.deepEqual(found.map((l) => l.path), ['review/skills/venv/SKILL.md']);
});

test('linkError says what to do', () => {
  for (const how of ['disk', 'git']) {
    assert.equal(linkError('a/skills/venv/SKILL.md', how).message,
      "a/skills/venv/SKILL.md: a skill's folder can't be named venv. Rename the folder.");
  }
  assert.equal(linkError('a/b').message, 'a/b is a symbolic link. Replace it with an ordinary file.');
  assert.equal(linkError('a/b', 'git').message,
    'git records a/b as a symbolic link. Delete it and commit, then add an ordinary file.');
  assert.equal(linkError('a/b').code, 'ETEAMLINK');
});

// A commit that records links, written as text files (core.symlinks=false), on every platform.
function textLinks(t, ...paths) {
  const f = setup(t);
  git(['init', '-q', '-b', 'main'], f.repo);
  git(['config', 'core.symlinks', 'false'], f.repo);
  git(['config', 'core.autocrlf', 'false'], f.repo);
  git(['add', '-A'], f.repo);
  for (const rel of paths) {
    writeFile(f.repo, rel, '../../AGENTS.md');
    const oid = git(['hash-object', '-w', rel], f.repo);
    git(['update-index', '--add', '--cacheinfo', `120000,${oid},${rel}`], f.repo);
  }
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'links'], f.repo);
  return f;
}

test('linksInTree and stillText find a link written as a text file, until it is edited or deleted', async (t) => {
  const f = textLinks(t, 'review/rules/link.mdc', 'CLAUDE.md', 'review/node_modules/tool');
  const run = makeGit();
  const all = await linksInTree(run, f.repo, 'HEAD');
  assert.deepEqual(all.map((l) => l.path), ['CLAUDE.md', 'review/node_modules/tool', 'review/rules/link.mdc']);
  assert.equal(linkOnDisk(f.repo, f.folders), null, 'the disk shows no link');
  const covered = inFolders(all, f.folders);
  assert.deepEqual(covered.map((l) => l.path), ['review/rules/link.mdc']);
  assert.equal(covered[0].oid, gitBlobOid('../../AGENTS.md'));
  assert.deepEqual(stillText(f.repo, covered), covered);
  writeFile(f.repo, 'review/rules/link.mdc', 'now a rule');
  assert.deepEqual(stillText(f.repo, covered), []);
  fs.rmSync(path.join(f.repo, 'review', 'rules', 'link.mdc'));
  assert.deepEqual(stillText(f.repo, covered), []);
  await assert.rejects(linksInTree(run, f.repo, 'nothing'), /git ls-tree failed/);
});

test('inFolders covers a folder listed later, the way to it and marketplace.json', () => {
  const links = ['.cursor-plugin', '.cursor-plugin/marketplace.json', 'other/x', 'plugins', 'plugins/tools', 'plugins/tools/x',
    'plugins/tools/.venv/x', 'pluginsX'].map((p) => ({ path: p, oid: '' }));
  const covered = (folders) => inFolders(links, folders).map((l) => l.path);
  assert.deepEqual(covered([]), ['.cursor-plugin', '.cursor-plugin/marketplace.json']);
  assert.deepEqual(covered(['plugins/tools']),
    ['.cursor-plugin', '.cursor-plugin/marketplace.json', 'plugins', 'plugins/tools', 'plugins/tools/x']);
  assert.deepEqual(covered(['other']), ['.cursor-plugin', '.cursor-plugin/marketplace.json', 'other/x']);
  assert.ok(!covered(['']).includes('plugins/tools/.venv/x'));
  assert.ok(covered(['']).includes('pluginsX'));
});

test('a link git checks out is found on disk', { skip: process.platform === 'win32' && 'file symlinks need privileges' }, (t) => {
  const f = setup(t);
  git(['init', '-q', '-b', 'main'], f.repo);
  fs.symlinkSync('../../AGENTS.md', path.join(f.repo, 'review', 'rules', 'link.mdc'));
  commitAll(f.repo, 'a link');
  assert.equal(linkOnDisk(f.repo, f.folders), 'review/rules/link.mdc');
});

test('repoLink tells a check that failed from a link', async (t) => {
  const { root, repo, folders } = setup(t);
  const check = (run) => repoLink({ run, repoDir: repo, folders, commit: 'abc', cache: new Map() });
  const failing = async () => ({ code: 1, stdout: '', stderr: 'busy' });
  const failed = await check(failing);
  assert.equal(failed.code, 'ELINKCHECK');
  assert.equal(failed.linkPath, undefined);
  assert.match(failed.message, /^cannot check for symbolic links: git ls-tree failed: busy/);
  link(t, path.join(root, 'outside'), path.join(repo, 'review', 'linked'));
  const found = await check(failing);
  assert.equal(found.code, 'ETEAMLINK');
  assert.equal(found.linkPath, 'review/linked');
});
