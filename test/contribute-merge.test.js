'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeGit } = require('../lib/git');
const sync = require('../lib/sync');
const { mergeDefault, IDENTITY_MESSAGE } = require('../lib/contribute');
const { writeFile, git, commitAll, copyFixture } = require('./helpers');
const { fwd, withLine, fixtureOf, buildSetup, setup } = require('./contribute-helpers');

// setup(), plus `stable` created from main on the origin, a second clone of the origin on `stable` (the teammate or the
// user's other machine: `stablePush`) and the managed clone following `stable`. `own`: stable has a commit (g.md) before
// the managed clone syncs.
async function buildStable(root, own) {
  await buildSetup(root);
  const f = fixtureOf(root);
  git(['push', 'origin', 'main:refs/heads/stable'], f.work);
  const other = path.join(root, 'other');
  // no line-ending conversion from the first checkout on, or f.md would be a modified file in this clone
  git(['clone', '-c', 'core.autocrlf=false', '-b', 'stable', fwd(f.origin), other], root);
  if (own) {
    writeFile(other, 'g.md', 'on stable\n');
    commitAll(other, 'stable g');
    git(['push', 'origin', 'stable'], other);
  }
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'stable' })).kind, 'switched');
}

async function setupStable(t, { own = false } = {}) {
  const root = await copyFixture(t, own ? 'stable-own' : 'stable', (r) => buildStable(r, own));
  const f = fixtureOf(root);
  const other = path.join(root, 'other');
  const stablePush = (file, text, message) => {
    writeFile(other, file, text);
    commitAll(other, message);
    git(['push', 'origin', 'stable'], other);
  };
  const merge = (extra = {}) =>
    mergeDefault({
      ...f.args,
      branch: 'stable',
      defaultBranch: 'main',
      repoUrl: fwd(f.origin),
      ...extra,
    });
  const tip = (branch) => git(['rev-parse', `refs/heads/${branch}`], f.origin);
  return { ...f, other, stablePush, merge, tip };
}

test('mergeDefault merges the default branch into the branch and pushes it', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const r = await f.merge();
  assert.equal(r.kind, 'merged', JSON.stringify(r));
  assert.equal(r.fastForward, false);
  assert.equal(r.commits, 1);
  assert.equal(git(['rev-list', '--parents', '-n1', 'stable'], f.origin).split(' ').length, 3);
  assert.equal(git(['log', '-1', '--format=%s', 'stable'], f.origin), "Merge branch 'main' into stable");
  const head = git(['rev-parse', 'HEAD'], f.clone);
  assert.equal(head, f.tip('stable'));
  assert.equal(r.head, head);
  assert.equal(git(['status', '--porcelain'], f.clone), '');
  const state = JSON.parse(fs.readFileSync(f.sargs.stateFile, 'utf8'));
  assert.equal(state.kind, 'upToDate');
  assert.equal(state.head, head);
  git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD'], f.clone);
  assert.equal(fs.readFileSync(path.join(f.clone, 'f.md'), 'utf8').split('\n')[0], 'team');
  assert.equal(fs.readFileSync(path.join(f.clone, 'g.md'), 'utf8'), 'on stable\n');
});

test('mergeDefault fast-forwards a branch with nothing of its own', async (t) => {
  const f = await setupStable(t);
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const r = await f.merge();
  assert.equal(r.kind, 'merged', JSON.stringify(r));
  assert.equal(r.fastForward, true);
  assert.equal(r.commits, 1);
  assert.equal(f.tip('stable'), f.tip('main'));
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), f.tip('main'));
});

test('mergeDefault has nothing to do when the branch has the default branch', async (t) => {
  const f = await setupStable(t, { own: true });
  const before = f.tip('stable');
  assert.deepEqual(await f.merge(), { kind: 'upToDate' });
  assert.equal(f.tip('stable'), before);
});

test('mergeDefault reports conflicting files and leaves the clone and the server untouched', async (t) => {
  const f = await setupStable(t);
  f.stablePush('f.md', withLine(1, 'stable'), 'stable f');
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'stable' })).kind, 'updated');
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const before = f.tip('stable');
  const head = git(['rev-parse', 'HEAD'], f.clone);
  const r = await f.merge();
  assert.deepEqual(r, { kind: 'conflict', files: ['f.md'] });
  assert.equal(f.tip('stable'), before);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(git(['status', '--porcelain'], f.clone), '');
  assert.ok(!fs.existsSync(path.join(f.clone, '.git', 'MERGE_HEAD')));
});

test('mergeDefault refuses a clone that is not clean and level', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const before = f.tip('stable');
  // an uncommitted edit
  writeFile(f.clone, 'g.md', 'edited\n');
  assert.deepEqual(await f.merge(), { kind: 'notLevel', files: 1, ahead: 0, behind: 0 });
  git(['checkout', '--', 'g.md'], f.clone);
  // an untracked file
  writeFile(f.clone, 'new.md', 'new\n');
  assert.deepEqual(await f.merge(), { kind: 'notLevel', files: 1, ahead: 0, behind: 0 });
  fs.rmSync(path.join(f.clone, 'new.md'));
  // an unpushed commit
  writeFile(f.clone, 'h.md', 'h\n');
  commitAll(f.clone, 'local h');
  assert.deepEqual(await f.merge(), { kind: 'notLevel', files: 0, ahead: 1, behind: 0 });
  git(['reset', '--hard', '@{u}'], f.clone);
  assert.equal(f.tip('stable'), before);
  // a teammate pushed to the branch after the last sync
  f.stablePush('k.md', 'k\n', 'stable k');
  assert.deepEqual(await f.merge(), { kind: 'notLevel', files: 0, ahead: 0, behind: 1 });
  // the tip is the teammate's own push: no refusal published a merge
  assert.equal(git(['log', '-1', '--format=%s', 'stable'], f.origin), 'stable k');
  assert.equal(git(['rev-list', '--parents', '-n1', 'stable'], f.origin).split(' ').length, 2);
});

test('mergeDefault reports a push that lost the race and leaves the clone as it was', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const head = git(['rev-parse', 'HEAD'], f.clone);
  let raced = false;
  const run = async (args, cwd, timeoutMs, opts) => {
    if (!raced && args.includes('push')) {
      raced = true;
      f.stablePush('k.md', 'k\n', 'stable k');
    }
    return f.run(args, cwd, timeoutMs, opts);
  };
  const r = await f.merge({ run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'push');
  assert.equal(r.reason, 'notFastForward');
  assert.ok(r.message.startsWith('someone changed stable on the server in the meantime: nothing was merged in your clone.'), r.message);
  assert.deepEqual(r.actions, ['retry']);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(git(['status', '--porcelain'], f.clone), '');
  assert.equal(git(['log', '-1', '--format=%s', 'stable'], f.origin), 'stable k');
});

test('mergeDefault says how to set a missing git identity', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const before = f.tip('stable');
  const emptyConfig = writeFile(f.root, 'empty.gitconfig', '');
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = emptyConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  t.after(() => {
    for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_NOSYSTEM', saved.nosystem]]) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
  const plain = makeGit('git');
  const run = (args, cwd, timeoutMs, opts) => plain(['-c', 'user.useConfigOnly=true', ...args], cwd, timeoutMs, opts);
  const r = await f.merge({ run });
  assert.equal(r.kind, 'error', JSON.stringify(r));
  assert.equal(r.step, 'commit');
  assert.equal(r.message, IDENTITY_MESSAGE);
  assert.equal(f.tip('stable'), before);
});

test('mergeDefault refuses a repository that is not on the branch it follows', async (t) => {
  const f = await setup(t); // the clone is on main
  let r = await mergeDefault({ ...f.args, branch: 'stable', defaultBranch: 'main', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'branch');
  assert.match(r.message, /the managed clone is on main, not stable/);
  r = await mergeDefault({ ...f.args, branch: 'main', defaultBranch: 'main', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'branch');
  r = await mergeDefault({ ...f.args, branch: '', defaultBranch: 'main', repoUrl: fwd(f.origin) });
  assert.equal(r.step, 'branch');
});

test('mergeDefault reports a default branch missing on the server', async (t) => {
  const f = await setupStable(t);
  const r = await f.merge({ defaultBranch: 'nope' });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'default');
  assert.match(r.message, /branch nope not found on /);
});

test('mergeDefault is busy while the lock is held', async (t) => {
  const f = await setupStable(t);
  fs.writeFileSync(f.args.lockFile, 'other');
  assert.deepEqual(await f.merge(), { kind: 'busy' });
});

test('mergeDefault reports unrelated histories', async (t) => {
  const f = await setupStable(t, { own: true });
  git(['checkout', '--orphan', 'unrelated'], f.other);
  git(['rm', '-rf', '-q', '.'], f.other);
  writeFile(f.other, 'x.md', 'x\n');
  commitAll(f.other, 'orphan');
  git(['push', 'origin', 'unrelated'], f.other);
  const before = f.tip('stable');
  const r = await f.merge({ defaultBranch: 'unrelated' });
  assert.equal(r.kind, 'error', JSON.stringify(r));
  assert.equal(r.step, 'merge');
  assert.ok(r.message.startsWith('git merge-tree failed:'), r.message);
  assert.equal(f.tip('stable'), before);
});

test('mergeDefault reports an old git', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const run = (args, cwd, timeoutMs, opts) =>
    args[args.length - 1] === 'version'
      ? Promise.resolve({ code: 0, stdout: 'git version 2.37.1', stderr: '' })
      : f.run(args, cwd, timeoutMs, opts);
  const r = await f.merge({ run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'git');
  assert.match(r.message, /git 2\.38 or later/);
});

test('mergeDefault signs the merge commit only when commit.gpgSign is true', async (t) => {
  // not f.run: its `-c commit.gpgsign=false` would hide the clone's own setting from `git config --bool`
  const plain = makeGit('git');
  const seen = [];
  const run = (args, cwd, timeoutMs, opts) => {
    let a = args;
    if (args.includes('commit-tree')) {
      seen.push(args.includes('-S'));
      a = args.filter((x) => x !== '-S'); // no signing key here: record the argument, then commit unsigned
    }
    return plain(['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...a], cwd, timeoutMs, opts);
  };
  for (const signed of [true, false]) {
    const f = await setupStable(t, { own: true });
    f.teamPush('f.md', withLine(1, 'team'), 'team f');
    git(['config', 'commit.gpgSign', String(signed)], f.clone);
    const r = await f.merge({ run });
    assert.equal(r.kind, 'merged', JSON.stringify(r));
  }
  assert.deepEqual(seen, [true, false]);
});

test('mergeDefault refuses a branch without upstream or whose remote branch was deleted', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  git(['branch', '--unset-upstream'], f.clone);
  let r = await f.merge();
  assert.equal(r.kind, 'error', JSON.stringify(r));
  assert.equal(r.step, 'upstream');
  assert.ok(r.message.startsWith('branch stable has no remote branch on '), r.message);
  git(['branch', '--set-upstream-to=origin/stable'], f.clone);
  // deleted on the server: the fetch prunes origin/stable
  git(['push', 'origin', '--delete', 'stable'], f.work);
  r = await f.merge();
  assert.equal(r.kind, 'error', JSON.stringify(r));
  assert.equal(r.step, 'upstream');
  assert.equal(git(['ls-remote', '--heads', fwd(f.origin), 'stable'], f.root), '');
});

test('mergeDefault never creates again a branch deleted on the server after its fetch', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const head = git(['rev-parse', 'HEAD'], f.clone);
  let deleted = false;
  const run = async (args, cwd, timeoutMs, opts) => {
    if (!deleted && args.includes('push')) {
      deleted = true;
      git(['push', 'origin', '--delete', 'stable'], f.work);
    }
    return f.run(args, cwd, timeoutMs, opts);
  };
  const r = await f.merge({ run });
  assert.equal(r.kind, 'error', JSON.stringify(r));
  assert.equal(r.step, 'push');
  assert.equal(r.reason, 'notFastForward');
  assert.deepEqual(r.actions, ['retry']);
  assert.equal(git(['ls-remote', '--heads', fwd(f.origin), 'stable'], f.root), '');
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
});

test('mergeDefault refuses to publish a merge after its default branch ref changes', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const head = git(['rev-parse', 'HEAD'], f.clone);
  const run = async (args, ...rest) => {
    const r = await f.run(args, ...rest);
    if (args.includes('merge-tree') && r.code === 0) {
      f.teamPush('new.md', 'later\n', 'later change');
      git(['fetch', 'origin'], f.clone);
    }
    return r;
  };
  const result = await f.merge({ run });
  assert.equal(result.kind, 'error');
  assert.match(result.message, /checkout or its incoming revision changed/);
  assert.equal(f.tip('stable'), head);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
});

test('mergeDefault skips the local fast-forward when a ref changes during the push', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const head = git(['rev-parse', 'HEAD'], f.clone);
  const previous = git(['rev-parse', 'origin/main'], f.clone);
  const stateBefore = fs.readFileSync(f.sargs.stateFile, 'utf8');
  const run = async (args, ...rest) => {
    const r = await f.run(args, ...rest);
    if (args.includes('push') && r.code === 0) {
      git(['update-ref', 'refs/remotes/origin/main', previous], f.clone);
    }
    return r;
  };
  const result = await f.merge({ run });
  assert.equal(result.kind, 'merged');
  assert.equal(result.cloneBehind, true);
  assert.equal(result.checkoutChanged, true);
  assert.equal(f.tip('stable'), result.head);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(fs.readFileSync(f.sargs.stateFile, 'utf8'), stateBefore);
});

test('mergeDefault leaves a clone the fast-forward could not move behind, unrecorded, with the edit kept', async (t) => {
  const f = await setupStable(t, { own: true });
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const head = git(['rev-parse', 'HEAD'], f.clone);
  const stateBefore = fs.readFileSync(f.sargs.stateFile, 'utf8');
  const run = async (args, cwd, timeoutMs, opts) => {
    const r = await f.run(args, cwd, timeoutMs, opts);
    if (args.includes('push') && r.code === 0) {
      // saved during the push, in a file the merge changes: `merge --ff-only` refuses to overwrite it
      writeFile(f.clone, 'f.md', withLine(8, 'mine'));
    }
    return r;
  };
  const r = await f.merge({ run });
  assert.equal(r.kind, 'merged', JSON.stringify(r));
  assert.equal(r.cloneBehind, true);
  assert.equal(r.head, f.tip('stable'));
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(fs.readFileSync(path.join(f.clone, 'f.md'), 'utf8'), withLine(8, 'mine'));
  assert.equal(fs.readFileSync(f.sargs.stateFile, 'utf8'), stateBefore);
  // the sync the extension runs next puts the edit on top of the merge
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'stable' })).kind, 'updated');
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), f.tip('stable'));
  assert.equal(fs.readFileSync(path.join(f.clone, 'f.md'), 'utf8'), withLine(1, 'team').replace('8\n', 'mine\n'));
});
