'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../lib/sync');
const { commitAndPush, createBranch, resetPushedCheckout } = require('../lib/contribute');
const { writeFile, git, commitAll } = require('./helpers');
const { fwd, EIGHT, withLine, OPTS, setup } = require('./contribute-helpers');

test('a push refused on main goes through Push to a new branch', async (t) => {
  const f = await setup(t);
  const hook =
    '#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = refs/heads/main ]; then echo "protected branch" >&2; exit 1; fi\n  echo "     https://git.example.test/o/r/pull/new/${ref#refs/heads/}" >&2\ndone\nexit 0\n';
  writeFile(f.origin, 'hooks/pre-receive', hook);
  fs.chmodSync(path.join(f.origin, 'hooks', 'pre-receive'), 0o755);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await commitAndPush(f.args);
  assert.equal(r.reason, 'pushRejected');
  // the commit of the refused push is already made: the message goes unused
  const url = fwd(f.origin);
  const b = await createBranch({ ...f.args, branch: 'team-plugins/x', repoUrl: url });
  assert.equal(b.kind, 'created');
  assert.equal(b.carried, true);
  assert.equal(b.from, 'main');
  assert.deepEqual(b.pullRequest, { url: 'https://git.example.test/o/r/pull/new/team-plugins/x', target: null });
  assert.equal(git(['rev-parse', 'team-plugins/x'], f.origin), git(['rev-parse', 'HEAD'], f.clone));
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'team-plugins/x');
  assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), 'refs/remotes/origin/team-plugins/x');
  assert.equal(git(['rev-list', '--count', '@{u}..HEAD'], f.clone), '0');
});

test('createBranch reports a refused new branch', async (t) => {
  const f = await setup(t);
  writeFile(f.origin, 'hooks/pre-receive', '#!/bin/sh\necho "branch names must start with feature/" >&2\nexit 1\n');
  fs.chmodSync(path.join(f.origin, 'hooks', 'pre-receive'), 0o755);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await createBranch({ ...f.args, branch: 'team-plugins/y', message: 'mine' });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'push');
  assert.equal(r.reason, 'pushRejected');
  assert.deepEqual(r.actions, ['pushToBranch', 'showLog']);
  assert.ok(r.message.includes('the server refused the new branch team-plugins/y'), r.message);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
  assert.equal(git(['log', '-1', '--format=%s'], f.clone), 'mine');
});

test('createBranch carries the changes out of a conflict', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const s = await sync.syncManaged(f.sargs);
  assert.equal(s.kind, 'conflict');
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'team-plugins/t1', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.equal(r.carried, true);
  assert.equal(git(['log', '-1', '--format=%s', 'team-plugins/t1'], f.origin), 'mine');
  assert.equal(git(['show', 'team-plugins/t1:f.md'], f.origin).split('\n')[0], 'mine');
  assert.equal(git(['status', '--porcelain'], f.clone), '');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'team-plugins/t1');
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), git(['rev-parse', '@{u}'], f.clone));
  // the setting that follows names the branch: the next sync has nothing to do
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'team-plugins/t1' })).kind, 'upToDate');
});

// f.run, plus `after()` once the first successful `push` returns
function writeAfterPush(f, after) {
  let done = false;
  return async (args, cwd, timeoutMs, opts) => {
    const r = await f.run(args, cwd, timeoutMs, opts);
    if (!done && args[0] === 'push' && r.code === 0) {
      done = true;
      after();
    }
    return r;
  };
}

test('createBranch keeps edits saved during the push', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  const run = writeAfterPush(f, () => {
    writeFile(f.clone, 'f.md', withLine(1, 'later'));
    writeFile(f.clone, 'new.md', 'new\n');
    writeFile(f.clone, 'staged.md', 'staged\n');
    git(['add', 'staged.md'], f.clone);
  });
  const r = await createBranch({ ...f.args, run, message: 'mine', branch: 'wip/keep', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'wip/keep');
  assert.equal(git(['diff', '--name-only'], f.clone), 'f.md');
  assert.equal(git(['diff', '--cached', '--name-only'], f.clone), 'staged.md');
  assert.equal(git(['ls-files', '--others', '--exclude-standard'], f.clone), 'new.md');
  // the edit is not in the push
  assert.equal(git(['show', 'wip/keep:f.md'], f.origin), EIGHT.trim());
  assert.equal(git(['show', 'wip/keep:g.md'], f.origin), 'mine');
});

test('createBranch keeps the tip of a local branch that has the new name', async (t) => {
  const f = await setup(t);
  git(['checkout', '-b', 'wip/x'], f.clone);
  writeFile(f.clone, 'side.md', 'side\n');
  git([...OPTS, 'add', '-A'], f.clone);
  git([...OPTS, 'commit', '-m', 'side'], f.clone);
  const side = git(['rev-parse', 'HEAD'], f.clone);
  git(['checkout', 'main'], f.clone);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'wip/x', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.equal(git(['rev-parse', 'refs/team-plugins/old/wip%2Fx'], f.clone), side);
  const pushed = git(['rev-parse', 'wip/x'], f.origin);
  assert.equal(git(['rev-parse', 'wip/x'], f.clone), pushed);
  assert.notEqual(pushed, side);
  assert.equal(git(['rev-parse', 'wip/x^'], f.origin), git(['rev-parse', 'main'], f.origin));
});

test('createBranch pushes unpushed commits without a new commit', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  git([...OPTS, 'add', '-A'], f.clone);
  git([...OPTS, 'commit', '-m', 'ahead'], f.clone);
  const commit = git(['rev-parse', 'HEAD'], f.clone);
  const r = await createBranch({ ...f.args, message: '', branch: 'wip/ahead', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.equal(r.carried, true);
  assert.equal(r.head, commit);
  assert.equal(git(['rev-parse', 'wip/ahead'], f.origin), commit);
});

test('createBranch carries the changes of a clone a blocked switch left on another branch', async (t) => {
  const f = await setup(t);
  // the setting follows stable, but the clone stays on main because of its local changes
  git(['push', 'origin', 'main:refs/heads/stable'], f.work);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'wip/unblock', from: 'stable', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created', r.message);
  assert.equal(r.carried, true);
  assert.equal(r.from, 'main');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'wip/unblock');
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'wip/unblock' })).kind, 'upToDate');
});

test('createBranch refuses a detached HEAD', async (t) => {
  const f = await setup(t);
  git(['checkout', '-q', '--detach'], f.clone);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'wip/detached' });
  assert.deepEqual(r, {
    kind: 'error',
    step: 'from',
    message: 'the managed clone is on no branch (a detached HEAD): sync it first, then create the branch',
  });
  assert.equal(git(['for-each-ref', 'refs/heads/wip'], f.origin), '');
  assert.equal(git(['status', '--porcelain'], f.clone), 'M g.md');
});

test('createBranch needs a message for uncommitted files', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await createBranch({ ...f.args, message: '  ', branch: 'wip/nomessage' });
  assert.deepEqual(r, {
    kind: 'error',
    step: 'commit',
    message: 'new local changes appeared in the managed clone: try again to give them a commit message',
  });
  assert.equal(git(['rev-list', '--count', '@{u}..HEAD'], f.clone), '0');
  assert.equal(git(['for-each-ref', 'refs/heads/wip'], f.origin), '');
});

test('createBranch with local changes never moves an existing branch', async (t) => {
  const f = await setup(t);
  const first = git(['rev-parse', 'main'], f.origin);
  f.teamPush('g.md', 'team\n', 'team g');
  git(['branch', 'stable', first], f.origin);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'stable', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'push');
  assert.equal(r.reason, 'branchExists');
  assert.ok(r.message.includes('branch stable already exists'), r.message);
  assert.equal(git(['rev-parse', 'stable'], f.origin), first);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
  assert.equal(git(['log', '-1', '--format=%s'], f.clone), 'mine');
  assert.equal(git(['rev-list', '--count', '@{u}..HEAD'], f.clone), '1');
});

// each step of following the new branch failing in turn: the clone keeps its old name, with its old upstream (a config
// step failed: nothing changed) or the new one (the rename failed: a Commit and push goes to the new branch, never to
// main), and the sync after the settings write switches it
for (const [what, failing, upstream] of [
  ['the upstream remote', (args) => args[0] === 'config' && args[1] === 'branch.main.remote', 'main'],
  ['the upstream branch', (args) => args[0] === 'config' && args[1] === 'branch.main.merge', 'main'],
  ['the rename', (args) => args[0] === 'branch' && args[1] === '-m', 'wip/fail'],
]) {
  test(`a failed follow (${what}) leaves the clone for the next sync`, async (t) => {
    const f = await setup(t);
    const run = (args, cwd, timeoutMs, opts) =>
      failing(args) ? Promise.resolve({ code: 1, stdout: '', stderr: 'boom' }) : f.run(args, cwd, timeoutMs, opts);
    writeFile(f.clone, 'g.md', 'mine\n');
    const r = await createBranch({ ...f.args, run, message: 'mine', branch: 'wip/fail', repoUrl: fwd(f.origin) });
    assert.equal(r.kind, 'created');
    assert.ok(r.followError.includes('boom'), r.followError);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
    assert.ok(git(['rev-parse', 'wip/fail'], f.origin));
    assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), `refs/remotes/origin/${upstream}`);
    if (upstream !== 'main') {
      const before = git(['rev-parse', 'main'], f.origin);
      writeFile(f.clone, 'f.md', withLine(1, 'later'));
      assert.equal((await commitAndPush({ ...f.args, message: 'later', expectedBranch: 'wip/fail' })).branch, 'wip/fail');
      assert.equal(git(['rev-parse', 'main'], f.origin), before);
    }
    const s = await sync.syncManaged({ ...f.sargs, branch: 'wip/fail' });
    assert.equal(s.kind, 'switched', s.message);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'wip/fail');
    assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), 'refs/remotes/origin/wip/fail');
  });
}

test('createBranch follows a branch named like the one the clone is on', async (t) => {
  const f = await setup(t);
  // the clone follows wip, then the server deletes it (a merged pull request): the same name pushed again
  git(['push', 'origin', 'main:refs/heads/wip'], f.work);
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'wip' })).kind, 'switched');
  git(['branch', '-D', 'wip'], f.origin);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'wip', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created', r.message);
  assert.equal(r.followError, undefined);
  assert.equal(git(['rev-parse', 'wip'], f.origin), git(['rev-parse', 'HEAD'], f.clone));
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'wip');
  assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), 'refs/remotes/origin/wip');
  assert.equal(git(['for-each-ref', 'refs/team-plugins/old/wip'], f.clone), '');
});

test('createBranch commits the files on top of the unpushed commits and pushes both', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'ahead\n');
  git([...OPTS, 'add', '-A'], f.clone);
  git([...OPTS, 'commit', '-m', 'ahead'], f.clone);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'wip/both', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.equal(r.carried, true);
  assert.equal(git(['log', '-2', '--format=%s', 'wip/both'], f.origin), 'mine\nahead');
  assert.equal(git(['rev-parse', 'wip/both~2'], f.origin), git(['rev-parse', 'main'], f.origin));
});

test('createBranch gives the pull request page of a known host, into the branch the clone was on', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  // repoUrl names the page and the messages; the push goes to the clone's origin
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'gh-branch', repoUrl: 'https://github.com/o/r.git' });
  assert.equal(r.kind, 'created');
  assert.equal(r.pullRequest.target, 'main');
  assert.ok(r.pullRequest.url.startsWith('https://github.com/o/r/compare/main...gh-branch'), r.pullRequest.url);
});

test('createBranch creates the branch on the server from the followed branch and follows it here', async (t) => {
  const f = await setup(t);
  const head = git(['rev-parse', 'HEAD'], f.clone);
  const r = await createBranch({ ...f.args, branch: 'wip/x', repoUrl: fwd(f.origin) });
  assert.deepEqual(r, {
    kind: 'created',
    branch: 'wip/x',
    from: 'main',
    head: git(['rev-parse', 'main'], f.origin),
    carried: false,
  });
  assert.equal(git(['rev-parse', 'refs/heads/wip/x'], f.origin), r.head);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], f.clone), 'wip/x');
  assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), 'refs/remotes/origin/wip/x');
  assert.equal(git(['rev-parse', 'refs/team-plugins/upstream'], f.clone), r.head);
});

test('createBranch never moves an existing branch, even one the push would fast-forward', async (t) => {
  const f = await setup(t);
  const first = git(['rev-parse', 'HEAD'], f.work);
  git(['push', 'origin', `${first}:refs/heads/stable`], f.work);
  f.teamPush('g.md', 'team\n', 'team g');
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
  const url = fwd(f.origin);
  const r = await createBranch({ ...f.args, branch: 'stable', repoUrl: url });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'branchExists');
  assert.equal(r.message, `branch stable already exists on ${url}: pick it in Switch branch, or choose another name`);
  assert.equal(git(['rev-parse', 'refs/heads/stable'], f.origin), first);
});

test('createBranch refuses a clone that is not on the branch the user was told, or on no branch', async (t) => {
  const f = await setup(t);
  git(['push', 'origin', 'main:refs/heads/stable'], f.work);
  const other = await createBranch({ ...f.args, branch: 'wip/x', from: 'stable', repoUrl: fwd(f.origin) });
  assert.equal(other.kind, 'error');
  assert.equal(other.step, 'from');
  assert.equal(other.message, 'the managed clone is on main, not stable: sync it first, then create the branch');
  git(['checkout', '-q', '--detach'], f.clone);
  const detached = await createBranch({ ...f.args, branch: 'wip/x', from: 'main', repoUrl: fwd(f.origin) });
  assert.equal(detached.step, 'from');
  assert.match(detached.message, /^the managed clone is on HEAD, not main:/);
  assert.equal(git(['for-each-ref', 'refs/heads/wip'], f.origin), '');
});

test('createBranch reports an invalid name, a branch with no remote branch and a refused push', async (t) => {
  const f = await setup(t);
  const url = fwd(f.origin);
  const invalid = await createBranch({ ...f.args, branch: 'a..b', repoUrl: url });
  assert.deepEqual(invalid, { kind: 'error', step: 'branch', message: 'a..b is not a valid branch name' });
  git(['checkout', '-q', '-b', 'lonely'], f.clone);
  const lonely = await createBranch({ ...f.args, branch: 'wip/x', repoUrl: url });
  assert.equal(lonely.step, 'upstream');
  assert.equal(lonely.message, 'the managed clone has no remote branch lonely to start from: sync it first');
  git(['checkout', '-q', 'main'], f.clone);
  git(['remote', 'set-url', 'origin', fwd(path.join(f.root, 'missing.git'))], f.clone);
  const refused = await createBranch({ ...f.args, branch: 'wip/x', repoUrl: url });
  assert.equal(refused.kind, 'error');
  assert.equal(refused.step, 'push');
  assert.notEqual(refused.reason, 'branchExists');
  assert.equal(git(['for-each-ref', 'refs/heads/wip'], f.origin), '');
});

test('a second Commit and push after a squash merge keeps the pushed commits from blocking the switch', async (t) => {
  const f = await setup(t);
  git(['push', 'origin', 'main:refs/heads/wip'], f.work);
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'wip' })).kind, 'switched');
  writeFile(f.clone, 'g.md', 'on wip\n');
  assert.equal((await commitAndPush(f.args)).kind, 'pushed'); // C: origin/wip moves, no sync saves it
  git(['fetch', 'origin'], f.work);
  git(['merge', '--squash', 'origin/wip'], f.work);
  commitAll(f.work, 'squash of wip');
  git(['push', 'origin', 'main'], f.work);
  git(['branch', '-D', 'wip'], f.origin);
  // nothing to commit: it still fetches with --prune first, which drops origin/wip
  assert.deepEqual(await commitAndPush(f.args), { kind: 'nothing' });
  assert.equal(git(['for-each-ref', 'refs/remotes/origin/wip'], f.clone), '');
  const r = await sync.syncManaged({ ...f.sargs, branch: '' });
  assert.equal(r.kind, 'switched', r.message);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
});

test('createBranch starts from the last fetched tip, not from a newer one on the server', async (t) => {
  const f = await setup(t);
  const fetched = git(['rev-parse', 'refs/remotes/origin/main'], f.clone);
  f.teamPush('g.md', 'team\n', 'team g');
  const r = await createBranch({ ...f.args, branch: 'wip/x', repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.equal(r.carried, false);
  assert.equal(r.head, fetched);
  assert.equal(git(['rev-parse', 'refs/heads/wip/x'], f.origin), fetched);
  assert.notEqual(git(['rev-parse', 'refs/heads/main'], f.origin), fetched);
});

test('P1.4: createBranch with follow=false leaves clean checkout on its branch and upstream', async (t) => {
  const f = await setup(t);
  const headBefore = git(['rev-parse', 'HEAD'], f.clone);
  const r = await createBranch({ ...f.args, branch: 'next', follow: false, repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.equal(r.carried, false);
  assert.equal(r.branch, 'next');
  assert.equal(r.from, 'main');
  assert.equal(git(['rev-parse', 'refs/heads/next'], f.origin), headBefore);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
  assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), 'refs/remotes/origin/main');
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), headBefore);
});

test('P1.4: createBranch with follow=false and local edits pushes temp-index commit without touching checkout, and resetPushedCheckout guards edits', async (t) => {
  const f = await setup(t);
  const headBefore = git(['rev-parse', 'HEAD'], f.clone);
  writeFile(f.clone, 'a.txt', 'local edit\n');
  writeFile(f.clone, 'extra.txt', 'untracked\n');

  const r = await createBranch({
    ...f.args,
    branch: 'next',
    message: 'push from project branch',
    follow: false,
    repoUrl: fwd(f.origin),
  });
  assert.equal(r.kind, 'created');
  assert.equal(r.carried, true);
  assert.equal(r.baseHead, headBefore);
  assert.ok(r.pushedTree);
  // Remote branch has the new commit with both files
  assert.equal(git(['rev-parse', 'refs/heads/next'], f.origin), r.head);
  assert.equal(git(['show', 'refs/heads/next:a.txt'], f.origin), 'local edit');
  assert.equal(git(['show', 'refs/heads/next:extra.txt'], f.origin), 'untracked');
  // Local checkout stayed on main, tracking origin/main, HEAD unchanged, edits intact
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
  assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), 'refs/remotes/origin/main');
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), headBefore);
  assert.equal(fs.readFileSync(path.join(f.clone, 'a.txt'), 'utf8'), 'local edit\n');
  assert.equal(fs.readFileSync(path.join(f.clone, 'extra.txt'), 'utf8'), 'untracked\n');

  // If an edit arrives during/after the push, resetPushedCheckout keeps it
  writeFile(f.clone, 'a.txt', 'edit saved during push\n');
  const kept = await resetPushedCheckout({
    run: f.args.run,
    repo: f.clone,
    lockFile: f.args.lockFile,
    baseHead: r.baseHead,
    pushedTree: r.pushedTree,
  });
  assert.deepEqual(kept, { kind: 'kept', reason: 'editedDuringPush' });
  assert.equal(fs.readFileSync(path.join(f.clone, 'a.txt'), 'utf8'), 'edit saved during push\n');

  // When the worktree matches pushedTree, resetPushedCheckout resets cleanly to @{u}
  writeFile(f.clone, 'a.txt', 'local edit\n');
  const reset = await resetPushedCheckout({
    run: f.args.run,
    repo: f.clone,
    lockFile: f.args.lockFile,
    baseHead: r.baseHead,
    pushedTree: r.pushedTree,
  });
  assert.deepEqual(reset, { kind: 'reset' });
  assert.equal(git(['status', '--porcelain'], f.clone), '');
  assert.equal(fs.existsSync(path.join(f.clone, 'extra.txt')), false);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
});

test('P2.2: createBranch (follow true and false) with beforeCommit returning false stops without committing or pushing', async (t) => {
  for (const follow of [true, false]) {
    const f = await setup(t);
    const headBefore = git(['rev-parse', 'HEAD'], f.clone);
    writeFile(f.clone, 'a.txt', 'conflict\n<<<<<<< HEAD\n');
    const r = await createBranch({
      ...f.args,
      branch: `wip-${follow ? 'follow' : 'stay'}`,
      message: 'should not commit',
      follow,
      repoUrl: fwd(f.origin),
      beforeCommit: async ({ tree, changed }) => {
        assert.ok(tree);
        assert.ok(changed.includes('a.txt'));
        return {
          ok: false,
          problems: [{ file: 'a.txt', line: 2, severity: 'error', message: 'conflict marker' }],
          key: 'a.txt|2|error|conflict marker',
        };
      },
    });
    assert.equal(r.kind, 'checksChanged');
    assert.equal(r.key, 'a.txt|2|error|conflict marker');
    assert.equal(git(['rev-parse', 'HEAD'], f.clone), headBefore);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'main');
    assert.equal(git(['diff', '--cached', '--name-only'], f.clone), '');
    assert.equal(git(['branch', '--list', `wip-${follow ? 'follow' : 'stay'}`], f.origin), '');
  }
});

test('P2.2: createBranch detects mid-check edits (follow: true) and commits the exact checked tree (follow: false)', async (t) => {
  // follow: true -> file edited during beforeCommit triggers contentChanged with clean index.
  const f1 = await setup(t);
  const head1 = git(['rev-parse', 'HEAD'], f1.clone);
  writeFile(f1.clone, 'race.txt', 'v1\n');
  const raced = await createBranch({
    ...f1.args,
    branch: 'wip-race',
    message: 'race',
    follow: true,
    repoUrl: fwd(f1.origin),
    beforeCommit: async () => {
      writeFile(f1.clone, 'race.txt', 'v2-during-check\n');
      return { ok: true };
    },
  });
  assert.equal(raced.kind, 'checksChanged');
  assert.equal(raced.reason, 'contentChanged');
  assert.equal(git(['rev-parse', 'HEAD'], f1.clone), head1);
  assert.equal(git(['diff', '--cached', '--name-only'], f1.clone), '');
  assert.equal(git(['branch', '--list', 'wip-race'], f1.origin), '');

  // follow: false -> pushed commit's tree equals the exact tree passed to beforeCommit, even if working tree changes after.
  const f2 = await setup(t);
  writeFile(f2.clone, 'stay.txt', 'checked-content\n');
  let checkedTree = '';
  const created = await createBranch({
    ...f2.args,
    branch: 'wip-exact-tree',
    message: 'exact tree',
    follow: false,
    repoUrl: fwd(f2.origin),
    beforeCommit: async ({ tree }) => {
      checkedTree = tree;
      writeFile(f2.clone, 'stay.txt', 'edited-after-check\n');
      return { ok: true };
    },
  });
  assert.equal(created.kind, 'created');
  assert.equal(created.pushedTree, checkedTree);
  assert.equal(git(['rev-parse', 'refs/heads/wip-exact-tree^{tree}'], f2.origin), checkedTree);
});
