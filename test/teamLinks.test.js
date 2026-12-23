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

test('linkError says what to do', () => {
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
