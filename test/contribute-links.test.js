'use strict';

// A commit with a symbolic link in a team plugin is neither pushed nor installed in the managed clone. The links are made in git's index, as text files
// (core.symlinks=false), so the cases run on every platform.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../lib/sync');
const { commitAndPush, createBranch, mergeDefault, resetPushedCheckout } = require('../lib/contribute');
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
  const { sargs } = f;
  assert.equal((await sync.syncManaged(sargs)).kind, 'updated');
  const args = { ...f.args, repoUrl: fwd(f.origin) };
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
  const repair = () => {
    git(['rm', '-q', '-f', LINK], f.work);
    git([...OPTS, 'commit', '-q', '-m', 'repair'], f.work);
    git(['push', 'origin', 'main'], f.work);
  };
  return { ...f, args, teamLink, repair, snapshot };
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

test('a link that the team pushed refuses the push before the rebase, and not after the repair', async (t) => {
  const f = await withPlugin(t);
  f.teamLink();
  const teamHead = git(['rev-parse', 'main'], f.origin);
  writeFile(f.clone, 'g.md', 'mine\n');
  assert.deepEqual(await commitAndPush(f.args), REFUSED);
  assert.equal(git(['rev-parse', 'main'], f.origin), teamHead);
  assert.equal(fs.existsSync(path.join(f.clone, LINK)), false, 'not installed');
  const before = f.snapshot();
  assert.deepEqual(await commitAndPush(f.args), REFUSED);
  assert.deepEqual(f.snapshot(), before);
  f.repair();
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
  commitLink(f.clone, LINK);
  const before = f.snapshot();
  for (const follow of [true, false]) {
    assert.deepEqual(await createBranch({ ...f.args, branch: 'team-plugins/x', message: 'm', follow }), REFUSED);
  }
  assert.deepEqual(f.snapshot(), before);
  git(['reset', '-q', '--hard', 'HEAD~1'], f.clone);
  f.teamLink();
  git(['fetch', '-q'], f.clone);
  const r = await createBranch({ ...f.args, branch: 'team-plugins/repair' });
  assert.equal(r.kind, 'created', JSON.stringify(r));
  assert.equal(r.carried, false);
  assert.equal(fs.existsSync(path.join(f.clone, LINK)), false);
});

test('an update with a link is not installed, keeps the local work, and the repair arrives', async (t) => {
  const f = await withPlugin(t);
  writeFile(f.clone, 'p/rules/a.mdc', 'mine\n');
  f.teamLink();
  const before = f.snapshot();
  let asked = 0;
  const args = { ...f.sargs, prepare: async () => { asked++; return []; } };
  const failed = { kind: 'error', message: `not updated: ${REFUSED.message}` };
  for (let i = 0; i < 2; i++) {
    const { kind, message } = await sync.syncManaged(args);
    assert.deepEqual({ kind, message }, failed);
  }
  assert.equal(asked, 0, 'no question before a refusal');
  assert.deepEqual(f.snapshot(), before);
  f.repair();
  assert.equal((await sync.syncManaged(args)).kind, 'updated');
  assert.equal(fs.readFileSync(path.join(f.clone, 'p/rules/a.mdc'), 'utf8'), 'mine\n');
});

test('an update is checked as merged with the unpushed commits', async (t) => {
  const f = await withPlugin(t);
  writeFile(f.clone, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'team', plugins: [{ name: 'p', source: 'p' }, { name: 'extra', source: 'extra' }] }));
  commitAll(f.clone, 'list extra');
  f.teamLink('extra/link'); // no plugin folder for the team
  const { head } = f.snapshot();
  const r = await sync.syncManaged(f.sargs);
  assert.match(r.message, /^not updated: git records extra\/link as a symbolic link/);
  assert.equal(f.snapshot().head, head);
});

test('a check of an update that fails installs nothing', async (t) => {
  const f = await withPlugin(t);
  f.teamLink();
  writeFile(f.root, 'not-a-folder', '');
  const { head } = f.snapshot();
  const r = await sync.syncManaged({ ...f.sargs, workRoot: path.join(f.root, 'not-a-folder') });
  assert.match(r.message, /^not updated: cannot check for symbolic links: /);
  assert.equal(f.snapshot().head, head);
});

test('a repository with a link is not cloned, until the repair', async (t) => {
  const f = await withPlugin(t);
  f.teamLink();
  const managedRepo = path.join(f.root, 'fresh', 'repo');
  const args = { ...f.sargs, managedRepo };
  const r = await sync.syncManaged(args);
  assert.equal(r.message, `not cloned: ${REFUSED.message}`);
  assert.deepEqual(fs.readdirSync(path.dirname(managedRepo)), []);
  f.repair();
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
});

test('a switch to a branch with a link leaves the clone on its branch', async (t) => {
  const f = await withPlugin(t);
  git(['checkout', '-q', '-b', 'linked'], f.work);
  commitLink(f.work, LINK);
  git(['push', '-q', 'origin', 'linked'], f.work);
  const before = f.snapshot();
  const r = await sync.syncManaged({ ...f.sargs, branch: 'linked' });
  assert.equal(r.message, `not switched to linked: ${REFUSED.message}`);
  assert.deepEqual(f.snapshot(), before);
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'upToDate');
});

test('a discard goes back to the last team commit without a link', async (t) => {
  const f = await withPlugin(t);
  const installed = f.snapshot().head;
  f.teamLink();
  writeFile(f.clone, 'g.md', 'mine\n');
  commitAll(f.clone, 'mine');
  writeFile(f.clone, 'p/rules/a.mdc', 'mine\n');
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'error'); // it fetched the link
  const args = { run: f.sargs.run, managedRepo: f.clone, lockFile: f.sargs.lockFile, workRoot: f.sargs.workRoot };
  assert.equal((await sync.discardLocalChanges(args)).ok, true);
  assert.deepEqual([f.snapshot().head, f.snapshot().status], [installed, '']);
  f.repair();
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  writeFile(f.clone, 'g.md', 'mine\n');
  assert.equal((await sync.discardLocalChanges(args)).ok, true);
  assert.equal(f.snapshot().head, git(['rev-parse', 'main'], f.origin));
});

test('a checkout whose work went to a new branch goes back to the last team commit without a link', async (t) => {
  const f = await withPlugin(t);
  const installed = f.snapshot().head;
  f.teamLink();
  git(['fetch', '-q'], f.clone);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await createBranch({ ...f.args, branch: 'team-plugins/x', message: 'm', follow: false });
  assert.equal(r.kind, 'created', JSON.stringify(r));
  const reset = await resetPushedCheckout({ ...f.args, baseHead: r.baseHead, pushedTree: r.pushedTree, checkout: r.checkout });
  assert.equal(reset.kind, 'reset', JSON.stringify(reset));
  assert.deepEqual([f.snapshot().head, f.snapshot().status], [installed, '']);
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

const MARKETPLACE = '.cursor-plugin/marketplace.json';
const listed = (...names) => `${JSON.stringify({ name: 'team', plugins: names.map((name) => ({ name, source: `./${name}` })) }, null, 2)}\n`;
const QLINK = 'q/rules/link.mdc';
const outcome = ({ kind, message }) => [kind, message];
const recorded = (rel) => `git records ${rel} as a symbolic link. Delete it and commit, then add an ordinary file.`;

function commitListed(repo, message, ...names) {
  writeFile(repo, MARKETPLACE, listed(...names));
  commitAll(repo, message);
}

// withPlugin() with a second plugin q, listed with p
async function withTwo(t) {
  const f = await withPlugin(t);
  writeFile(f.work, 'q/.cursor-plugin/plugin.json', '{"name":"q"}');
  commitListed(f.work, 'plugin q', 'p', 'q');
  git(['push', 'origin', 'main'], f.work);
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  return f;
}

test('what the rebase really gives is checked, not a merge', async (t) => {
  const f = await withTwo(t);
  // both sides take q out of the list, then the team puts it back and adds a link: the rebase leaves out the clone's commit
  commitListed(f.clone, 'q out', 'p');
  commitListed(f.work, 'q out, by the team', 'p');
  commitListed(f.work, 'q back', 'p', 'q');
  commitLink(f.work, QLINK);
  git(['push', 'origin', 'main'], f.work);
  const before = f.snapshot();
  assert.deepEqual(outcome(await sync.syncManaged(f.sargs)), ['error', `not updated: ${recorded(QLINK)}`]);
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(await commitAndPush(f.args), { ...REFUSED, message: recorded(QLINK) });
  assert.deepEqual(f.snapshot(), before);
  // nothing is left of the temporary rebase
  assert.equal(git(['worktree', 'list'], f.clone).split('\n').length, 1);
  assert.deepEqual(fs.readdirSync(f.sargs.workRoot), []);
});

test('commits that a force-push took off the server count in the check of an update', async (t) => {
  const f = await withTwo(t);
  git(['reset', '-q', '--hard', 'HEAD~1'], f.work);
  commitLink(f.work, QLINK); // not in a plugin there: only the clone's old commit lists q
  git(['push', '--force', 'origin', 'main'], f.work);
  const before = f.snapshot();
  assert.deepEqual(outcome(await sync.syncManaged(f.sargs)), ['error', `not updated: ${recorded(QLINK)}`]);
  assert.deepEqual(f.snapshot(), before);
});

test('a rebase that would stop half-way never starts in the clone', async (t) => {
  const f = await withPlugin(t);
  for (const text of ['mine\n', 'g\n']) { // changed and changed back: a merge is clean, the rebase is not
    writeFile(f.clone, 'g.md', text);
    commitAll(f.clone, 'g');
  }
  f.teamPush('g.md', 'team\n', 'team g');
  const before = f.snapshot();
  const seen = [];
  const run = (args, cwd, ...rest) => {
    if (args.includes('rebase')) {
      seen.push(cwd);
    }
    return f.run(args, cwd, ...rest);
  };
  const synced = await sync.syncManaged({ ...f.sargs, run });
  assert.equal(synced.kind, 'error');
  assert.match(synced.message, /^git rebase failed/);
  const pushed = await commitAndPush({ ...f.args, run });
  assert.equal(pushed.step, 'rebase');
  assert.match(pushed.message, /^git rebase failed/);
  assert.equal(seen.length, 2);
  assert.ok(!seen.includes(f.clone));
  assert.deepEqual(f.snapshot(), before);
  assert.equal(git(['worktree', 'list'], f.clone).split('\n').length, 1);
});

test('nothing goes back to a commit with a link, or to one that was not checked', async (t) => {
  const f = await withPlugin(t);
  f.teamLink();
  const bad = git(['rev-parse', 'HEAD'], f.work);
  f.repair();
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  // the server goes back to the commit with the link, which is then also the last one shared with the clone
  git(['push', '--force', 'origin', `${bad}:refs/heads/main`], f.work);
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'upToDate');
  writeFile(f.clone, 'g.md', 'mine\n');
  const before = f.snapshot();
  const discard = (run) => sync.discardLocalChanges({ run, managedRepo: f.clone, lockFile: f.sargs.lockFile, workRoot: f.sargs.workRoot });
  assert.deepEqual(await discard(f.run), { ok: false, message: recorded(LINK) });
  assert.deepEqual(f.snapshot(), before);

  const r = await createBranch({ ...f.args, branch: 'mine', follow: false });
  assert.equal(r.kind, 'created', JSON.stringify(r));
  const reset = await resetPushedCheckout({ ...f.args, baseHead: r.baseHead, pushedTree: r.pushedTree, checkout: r.checkout });
  assert.deepEqual(reset, { kind: 'error', message: recorded(LINK) });
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), before.head);
  assert.equal(fs.readFileSync(path.join(f.clone, 'g.md'), 'utf8'), 'mine\n');

  const failing = (args, ...rest) => (args.includes('ls-tree') ? { code: 1, stdout: '', stderr: 'stopped' } : f.run(args, ...rest));
  assert.deepEqual(await discard(failing), {
    ok: false, message: 'cannot check for symbolic links: git ls-tree failed: stopped',
  });
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), before.head);
});

test('a clone whose commit can not be read is not kept', async (t) => {
  const f = await withPlugin(t);
  f.teamLink();
  const managedRepo = path.join(f.root, 'fresh', 'repo');
  const run = (args, ...rest) =>
    args.includes('rev-parse') && args.includes('--quiet') && args.includes('HEAD')
      ? { code: 1, stdout: '', stderr: 'git stopped: still running after 120 s' }
      : f.run(args, ...rest);
  assert.deepEqual(outcome(await sync.syncManaged({ ...f.sargs, run, managedRepo })), [
    'error', 'not cloned: git rev-parse failed: git stopped: still running after 120 s',
  ]);
  assert.deepEqual(fs.readdirSync(path.dirname(managedRepo)), []);
});

test('a marketplace.json that can not be read stops the update, and a moment of it does not', async (t) => {
  const f = await withPlugin(t);
  writeFile(f.work, 'plugins/deep/.cursor-plugin/plugin.json', '{"name":"deep"}');
  writeFile(f.work, MARKETPLACE, JSON.stringify({ name: 'team', plugins: [{ name: 'deep', source: './plugins/deep' }] }));
  commitAll(f.work, 'a plugin that only marketplace.json tells');
  const link = 'plugins/deep/rules/link.mdc';
  commitLink(f.work, link);
  git(['push', 'origin', 'main'], f.work);
  const before = f.snapshot();
  const { readFileSync } = fs;
  let failures = Number.POSITIVE_INFINITY;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (String(file).startsWith(f.sargs.workRoot) && String(file).endsWith('marketplace.json') && failures-- > 0) {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    }
    return readFileSync(file, ...rest);
  });
  assert.deepEqual(outcome(await sync.syncManaged(f.sargs)), [
    'error', 'not updated: cannot check for symbolic links: EACCES: permission denied',
  ]);
  assert.deepEqual(f.snapshot(), before);
  failures = 1;
  assert.deepEqual(outcome(await sync.syncManaged(f.sargs)), ['error', `not updated: ${recorded(link)}`]);
  assert.deepEqual(f.snapshot(), before);
});

test('the check of an update runs no git hook', async (t) => {
  const f = await withPlugin(t);
  const log = path.join(f.root, 'hooks.log');
  const hooks = path.join(f.root, 'hooks');
  for (const name of ['post-checkout', 'pre-rebase', 'post-commit', 'post-rewrite']) {
    writeFile(hooks, name, `#!/bin/sh\necho ${name} >> '${fwd(log)}'\n`);
    fs.chmodSync(path.join(hooks, name), 0o755);
  }
  writeFile(f.clone, 'mine.md', 'mine\n');
  commitAll(f.clone, 'mine');
  f.teamPush('team.md', 'team\n', 'team');
  git(['config', 'core.hooksPath', fwd(hooks)], f.clone);
  assert.equal((await sync.syncManaged({ ...f.sargs, prepare: async () => ['an item'] })).kind, 'waiting');
  assert.equal(fs.existsSync(log), false);
  // the rebase of the clone itself runs them, once
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  const ran = fs.readFileSync(log, 'utf8').split('\n');
  assert.equal(ran.filter((name) => name === 'pre-rebase').length, 1);
  assert.equal(ran.filter((name) => name === 'post-rewrite').length, 1);
});

test('a skill file in a refused folder is found whatever its case, before it is installed', async (t) => {
  const f = await withPlugin(t);
  writeFile(f.work, 'p/skills/venv/skill.md', 'a skill');
  commitAll(f.work, 'a skill named venv');
  git(['push', 'origin', 'main'], f.work);
  const before = f.snapshot();
  assert.deepEqual(outcome(await sync.syncManaged(f.sargs)), [
    'error', "not updated: p/skills/venv/skill.md: a skill's folder can't be named venv. Rename the folder.",
  ]);
  assert.deepEqual(f.snapshot(), before);
});
