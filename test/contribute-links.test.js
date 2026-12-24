'use strict';

// A push with a symbolic link in a team plugin is refused. The links are made in git's index, as text files
// (core.symlinks=false), so the cases run on every platform.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../lib/sync');
const { commitAndPush, createBranch, mergeDefault } = require('../lib/contribute');
const { writeFile, git, commitAll } = require('./helpers');
const { fwd, OPTS, setup } = require('./contribute-helpers');

const REFUSED = {
  kind: 'error',
  step: 'links',
  message: 'git records p/rules/link.mdc as a symbolic link. Delete it and commit, then add an ordinary file.',
};
const LINK = 'p/rules/link.mdc';

function commitLink(repo, rel, message = 'a link') {
  writeFile(repo, rel, '../../f.md');
  const oid = git(['hash-object', '-w', rel], repo);
  git(['update-index', '--add', '--cacheinfo', `120000,${oid},${rel}`], repo);
  git([...OPTS, 'commit', '-m', message], repo);
}

// setup() with a plugin p, pushed by the team and synced
async function withPlugin(t) {
  const f = await setup(t);
  git(['config', 'core.symlinks', 'false'], f.work);
  git(['config', 'core.symlinks', 'false'], f.clone);
  writeFile(f.work, 'p/.cursor-plugin/plugin.json', '{"name":"p"}');
  writeFile(f.work, 'p/rules/a.mdc', 'a\n');
  commitAll(f.work, 'plugin p');
  git(['push', 'origin', 'main'], f.work);
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  const args = { ...f.args, repoUrl: fwd(f.origin), workRoot: path.join(f.root, 'incoming') };
  const teamLink = (rel = LINK) => {
    commitLink(f.work, rel, 'team link');
    git(['push', 'origin', 'main'], f.work);
  };
  const snapshot = () => ({
    head: git(['rev-parse', 'HEAD'], f.clone),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone),
    status: git(['status', '--porcelain', '-uall'], f.clone),
    branches: git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], f.origin),
  });
  return { ...f, args, teamLink, snapshot };
}

test('a skill in a folder named venv is refused, committed or not', async (t) => {
  const f = await withPlugin(t);
  writeFile(f.clone, 'p/skills/venv/SKILL.md', 'a skill');
  const refused = { ...REFUSED, message: "p/skills/venv/SKILL.md: a skill's folder can't be named venv. Rename the folder." };
  assert.deepEqual(await commitAndPush(f.args), refused);
  commitAll(f.clone, 'a skill named venv');
  assert.deepEqual(await commitAndPush(f.args), refused);
  fs.renameSync(path.join(f.clone, 'p', 'skills', 'venv'), path.join(f.clone, 'p', 'skills', 'environments'));
  assert.equal((await commitAndPush(f.args)).kind, 'pushed');
});

test('a link in an unpushed commit is refused with nothing changed, also without beforeCommit', async (t) => {
  const f = await withPlugin(t);
  commitLink(f.clone, LINK);
  writeFile(f.clone, 'g.md', 'mine\n');
  const before = f.snapshot();
  let checked = 0;
  assert.deepEqual(await commitAndPush({ ...f.args, beforeCommit: () => ({ ok: ++checked > 0 }) }), REFUSED);
  assert.equal(checked, 0, 'no question before a refusal');
  assert.deepEqual(await commitAndPush(f.args), REFUSED);
  assert.deepEqual(f.snapshot(), before);
  git(['restore', 'g.md'], f.clone);
  assert.deepEqual(await commitAndPush(f.args), REFUSED, 'unpushed commits only');
});

test('an uncommitted link is refused before the commit',
  { skip: process.platform === 'win32' && 'file symlinks need privileges' }, async (t) => {
    const f = await withPlugin(t);
    git(['config', 'core.symlinks', 'true'], f.clone);
    fs.symlinkSync('../../f.md', path.join(f.clone, LINK));
    const before = f.snapshot();
    assert.deepEqual(await commitAndPush(f.args), REFUSED);
    assert.deepEqual(await createBranch({ ...f.args, branch: 'team-plugins/x', message: 'm' }), REFUSED);
    assert.deepEqual(f.snapshot(), before);
  });

test('a link that a commit hook adds is refused before the push', async (t) => {
  const f = await withPlugin(t);
  const oid = git(['hash-object', '-w', 'p/rules/a.mdc'], f.clone);
  const hook = path.join(f.clone, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\ngit update-index --add --cacheinfo 120000,${oid},${LINK}\n`, { mode: 0o755 });
  const { branches } = f.snapshot();
  writeFile(f.clone, 'g.md', 'one\n');
  assert.deepEqual(await commitAndPush(f.args), REFUSED);
  writeFile(f.clone, 'g.md', 'two\n');
  fs.rmSync(path.join(f.clone, LINK), { force: true });
  assert.deepEqual(await createBranch({ ...f.args, branch: 'team-plugins/x', message: 'm' }), REFUSED);
  assert.equal(f.snapshot().branches, branches, 'nothing reached the server');
});

test('a link only in an older commit is pushed', async (t) => {
  const f = await withPlugin(t);
  commitLink(f.clone, LINK);
  fs.rmSync(path.join(f.clone, LINK));
  assert.equal((await commitAndPush(f.args)).kind, 'pushed');
});

test('a link that comes with the rebase is refused; editing its text is not a repair, deleting it is', async (t) => {
  const f = await withPlugin(t);
  f.teamLink();
  const teamHead = git(['rev-parse', 'main'], f.origin);
  writeFile(f.clone, 'g.md', 'mine\n');
  assert.deepEqual(await commitAndPush(f.args), REFUSED);
  assert.equal(git(['rev-parse', 'main'], f.origin), teamHead);
  writeFile(f.clone, LINK, 'a real rule\n');
  const before = f.snapshot();
  assert.deepEqual(await commitAndPush(f.args), REFUSED);
  assert.deepEqual(f.snapshot(), before);
  fs.rmSync(path.join(f.clone, LINK));
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed', JSON.stringify(r));
  assert.equal(git(['show', 'main:g.md'], f.origin), 'mine');
});

test('a link outside the plugins is pushed', async (t) => {
  const f = await withPlugin(t);
  commitLink(f.clone, 'docs/link.md');
  assert.equal((await commitAndPush(f.args)).kind, 'pushed');
});

test('a check that fails is an error, not a pass', async (t) => {
  const f = await withPlugin(t);
  commitLink(f.clone, LINK);
  writeFile(f.root, 'not-a-folder', '');
  const r = await commitAndPush({ ...f.args, workRoot: path.join(f.root, 'not-a-folder') });
  assert.equal(r.step, 'links');
  assert.match(r.message, /^cannot check for symbolic links: /);
});

test('createBranch refuses changes with a link, but not a new branch without changes', async (t) => {
  const f = await withPlugin(t);
  f.teamLink();
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  writeFile(f.clone, 'g.md', 'mine\n');
  const before = f.snapshot();
  for (const follow of [true, false]) {
    assert.deepEqual(await createBranch({ ...f.args, branch: 'team-plugins/x', message: 'm', follow }), REFUSED);
  }
  assert.deepEqual(f.snapshot(), before);
  git(['restore', 'g.md'], f.clone);
  const r = await createBranch({ ...f.args, branch: 'team-plugins/repair' });
  assert.equal(r.kind, 'created', JSON.stringify(r));
  assert.equal(r.carried, false);
});

// `stable`, followed by the managed clone, gets `stableFiles`; main gets a link at `link`.
async function diverged(t, { link, stableFiles = {} }) {
  const f = await withPlugin(t);
  git(['push', 'origin', 'main:refs/heads/stable'], f.work);
  const other = path.join(f.root, 'other');
  git(['clone', '-c', 'core.autocrlf=false', '-b', 'stable', fwd(f.origin), other], f.root);
  for (const [rel, text] of Object.entries(stableFiles)) {
    writeFile(other, rel, text);
    commitAll(other, rel);
    git(['push', 'origin', 'stable'], other);
  }
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'stable' })).kind, 'switched');
  f.teamLink(link);
  const merge = () => mergeDefault({ ...f.args, branch: 'stable', defaultBranch: 'main' });
  return { ...f, merge };
}

test('mergeDefault refuses a fast-forward that brings a link', async (t) => {
  const f = await diverged(t, { link: LINK });
  const before = f.snapshot();
  assert.deepEqual(await f.merge(), REFUSED);
  assert.deepEqual(f.snapshot(), before);
});

test('mergeDefault refuses a merge that breaks the rule although neither branch does', async (t) => {
  const marketplace = '{"name":"team","plugins":[{"name":"p","source":"p"},{"name":"extra","source":"extra"}]}';
  const f = await diverged(t, {
    link: 'extra/link',
    stableFiles: { '.cursor-plugin/marketplace.json': marketplace },
  });
  const before = f.snapshot();
  const r = await f.merge();
  assert.equal(r.step, 'links', JSON.stringify(r));
  assert.match(r.message, /^git records extra\/link as a symbolic link/);
  assert.deepEqual(f.snapshot(), before);
});
