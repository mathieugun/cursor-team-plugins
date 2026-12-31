'use strict';

// Sync, clone, switch, discard, rebase and read-error symlink refusal tests. The links are made in git's index, as text
// files (core.symlinks=false), so the cases run on every platform.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../lib/sync');
const { commitAndPush, createBranch, resetPushedCheckout } = require('../lib/contribute');
const { writeFile, git, commitAll } = require('./helpers');
const { caseInsensitive } = require('../lib/fsUtil');
const { fwd } = require('./contribute-helpers');
const { REFUSED, LINK, commitLink, withPlugin } = require('./contribute-links-helpers');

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
  const { head } = f.snapshot();
  const failing = (args, ...rest) => (args.includes('cat-file') ? { code: 1, stdout: '', stderr: 'boom' } : f.run(args, ...rest));
  const r = await sync.syncManaged({ ...f.sargs, run: failing });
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

test('a discard also passes over a team commit whose marketplace is refused', async (t) => {
  const f = await withPlugin(t);
  const installed = f.snapshot().head;
  for (const files of [{ '.team-plugins/marketplace.json': '{' }, { '.team-plugins/marketplace.json': listed('p'), [MARKETPLACE]: listed('p') }]) {
    for (const [rel, text] of Object.entries(files)) {
      writeFile(f.work, rel, text);
    }
    commitAll(f.work, 'a wrong layout');
    git(['push', '-q', 'origin', 'main'], f.work);
    writeFile(f.clone, 'p/rules/a.mdc', 'mine\n');
    assert.equal((await sync.syncManaged(f.sargs)).kind, 'error');
    const args = { run: f.sargs.run, managedRepo: f.clone, lockFile: f.sargs.lockFile, workRoot: f.sargs.workRoot };
    assert.equal((await sync.discardLocalChanges(args)).ok, true);
    assert.deepEqual([f.snapshot().head, f.snapshot().status], [installed, '']);
  }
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
  let failCat = true;
  const flaky = (args, ...rest) =>
    args.includes('cat-file') && failCat ? { code: 1, stdout: '', stderr: 'corrupt object' } : f.run(args, ...rest);
  assert.deepEqual(outcome(await sync.syncManaged({ ...f.sargs, run: flaky })), [
    'error', 'not updated: cannot check for symbolic links: git cat-file --batch failed: corrupt object',
  ]);
  assert.deepEqual(f.snapshot(), before);
  failCat = false;
  assert.deepEqual(outcome(await sync.syncManaged({ ...f.sargs, run: flaky })), ['error', `not updated: ${recorded(link)}`]);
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

test('a link in a plugin folder that marketplace.json spells in another case is refused before it is installed', async (t) => {
  const f = await withPlugin(t);
  if (!caseInsensitive(f.clone)) {
    t.skip('needs a case-insensitive disk');
    return;
  }
  writeFile(f.work, 'q/.cursor-plugin/plugin.json', '{"name":"q"}');
  commitListed(f.work, 'plugin q', 'p', 'Q');
  git(['push', 'origin', 'main'], f.work);
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  f.teamLink(QLINK);
  const before = f.snapshot();
  assert.deepEqual(outcome(await sync.syncManaged(f.sargs)), ['error', `not updated: ${recorded(QLINK)}`]);
  assert.deepEqual(f.snapshot(), before);
});
