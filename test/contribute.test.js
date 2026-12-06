'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeGit } = require('../lib/git');
const sync = require('../lib/sync');
const {
  defaultBranchName,
  commitAndPush,
  branchNameError,
  createBranch,
  mergeDefault,
  IDENTITY_MESSAGE,
} = require('../lib/contribute');
const { tmpDir, rmDir, writeFile, git, gitAvailable, commitAll } = require('./helpers');

const fwd = (p) => p.replace(/\\/g, '/');
const EIGHT = '1\n2\n3\n4\n5\n6\n7\n8\n';
const withLine = (n, text) => EIGHT.split('\n').map((l) => (l === String(n) ? text : l)).join('\n');

// git with an identity, whatever the machine's configuration
const OPTS = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
function makeRun() {
  const run = makeGit('git');
  return (args, cwd, timeoutMs, opts) => run([...OPTS, ...args], cwd, timeoutMs, opts);
}

// bare origin, a work clone of it (the team's) and a synced managed clone
async function setup(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  fs.mkdirSync(origin);
  git(['init', '--bare', '-b', 'main'], origin);
  fs.mkdirSync(work);
  git(['init', '-b', 'main'], work);
  git(['config', 'core.autocrlf', 'false'], work);
  writeFile(work, 'f.md', EIGHT);
  writeFile(work, 'g.md', 'g\n');
  commitAll(work, 'initial');
  git(['remote', 'add', 'origin', fwd(origin)], work);
  git(['push', '-u', 'origin', 'main'], work);
  const store = path.join(root, 'store');
  const run = makeRun();
  const sargs = {
    run,
    managedRepo: path.join(store, 'repo'),
    repoUrl: fwd(origin),
    branch: '',
    lockFile: path.join(store, 'sync.lock'),
    stateFile: path.join(store, 'state.json'),
  };
  assert.equal((await sync.syncManaged(sargs)).kind, 'cloned');
  const clone = sargs.managedRepo;
  git(['config', 'core.autocrlf', 'false'], clone);
  const args = { run, repo: clone, lockFile: sargs.lockFile, stateFile: sargs.stateFile, message: 'my change' };
  const teamPush = (file, text, message) => {
    writeFile(work, file, text);
    commitAll(work, message);
    git(['push', 'origin', 'main'], work);
  };
  return { root, origin: origin, work, clone, args, sargs, teamPush, run };
}

test('nothing to push on a clean clone', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  assert.deepEqual(await commitAndPush(f.args), { kind: 'nothing' });
});

test('commitAndPush commits files and pushes them', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  writeFile(f.clone, 'skills/new/SKILL.md', 'new\n');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.equal(r.branch, 'main');
  assert.equal(r.commits, 1);
  assert.equal(git(['log', '-1', '--format=%s', 'main'], f.origin), 'my change');
  assert.equal(git(['status', '--porcelain'], f.clone), '');
  const state = JSON.parse(fs.readFileSync(f.args.stateFile, 'utf8'));
  assert.equal(state.kind, 'upToDate');
  assert.equal(state.head, r.head);
  assert.equal(r.head, git(['rev-parse', 'HEAD'], f.clone));
});

test('commitAndPush pushes an unpushed local commit', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  git(['add', '-A'], f.clone);
  git([...OPTS, 'commit', '-m', 'earlier'], f.clone);
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.equal(r.commits, 1);
  assert.equal(git(['log', '-1', '--format=%s', 'main'], f.origin), 'earlier');
});

test('commitAndPush rebases on team commits to other files', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  f.teamPush('g.md', 'team\n', 'team g');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.deepEqual(git(['log', '-2', '--format=%s', 'main'], f.origin).split('\n'), ['my change', 'team g']);
});

test('commitAndPush reports a conflict and keeps the commit', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const before = git(['rev-parse', 'main'], f.origin);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const teamHead = git(['rev-parse', 'main'], f.origin);
  assert.notEqual(teamHead, before);
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'conflict');
  assert.deepEqual(r.files, ['f.md']);
  assert.equal(git(['log', '-1', '--format=%s'], f.clone), 'my change');
  assert.equal(git(['rev-parse', 'main'], f.origin), teamHead);
  assert.ok(!fs.existsSync(path.join(f.clone, '.git', 'rebase-merge')));
});

test('commitAndPush reports a rejected push', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const hook = '#!/bin/sh\necho "GitLab: You are not allowed to push code to protected branches on this project." >&2\nexit 1\n';
  writeFile(f.origin, 'hooks/pre-receive', hook);
  fs.chmodSync(path.join(f.origin, 'hooks', 'pre-receive'), 0o755);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'push');
  assert.equal(r.reason, 'pushRejected');
  assert.ok(r.actions.includes('pullRequest'));
  assert.ok(r.message.includes('You are not allowed to push code to protected branches'), r.message);
});

test('a push refused on main goes through Push to a new branch', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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

test('commitAndPush reports an unreachable server', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  git(['remote', 'set-url', 'origin', 'http://127.0.0.1:1/x.git'], f.clone);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'fetch');
  assert.equal(r.reason, 'unreachable');
});

test('a push and a fetch that fail never leak the credentials of the URL', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const secretUrl = 'https://user:secret@127.0.0.1:9/team.git';
  // the wording of an older git, which repeats the URL with its user info
  const stderr = `fatal: unable to access '${secretUrl}/': Could not connect to server`;
  const logLines = [];
  const failing = (names) => (args, cwd, timeoutMs, opts) => {
    const name = args.find((a) => names.includes(a));
    if (name) {
      return Promise.resolve({ code: 128, stdout: '', stderr });
    }
    return f.run(args, cwd, timeoutMs, opts);
  };
  const common = { ...f.args, repoUrl: secretUrl, log: (line) => logLines.push(line) };
  writeFile(f.clone, 'g.md', 'mine\n');
  const results = [await commitAndPush({ ...common, run: failing(['fetch']) })];
  assert.equal(results[0].step, 'fetch');
  assert.equal(results[0].reason, 'unreachable');
  results.push(await commitAndPush({ ...common, run: failing(['push']) }));
  assert.equal(results[1].step, 'push');
  // the commit of the first failed push is already made: push it to a branch, failing the same way
  results.push(await createBranch({ ...common, run: failing(['push']), branch: 'team-plugins/leak' }));
  assert.equal(results[2].step, 'push');
  for (const r of results) {
    assert.ok(!JSON.stringify(r).includes('secret'), JSON.stringify(r));
  }
  assert.ok(logLines.length > 0);
  assert.ok(!logLines.join('\n').includes('secret'), logLines.join('\n'));
  // a failed push or fetch writes no state file (only a successful one does, with no message): nothing more to check
});

test('commitAndPush is busy while the lock is held', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  fs.writeFileSync(f.args.lockFile, 'other');
  assert.deepEqual(await commitAndPush(f.args), { kind: 'busy' });
});

test('commitAndPush is not blocked by a stale index.lock', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  const lock = path.join(f.clone, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 2 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.ok(!fs.existsSync(lock));
});

test('defaultBranchName', () => {
  assert.equal(defaultBranchName('Jane D.', new Date(2026, 10, 22, 14, 5)), 'team-plugins/jane-d-20261122-1405');
  assert.equal(defaultBranchName('', new Date(2026, 0, 2, 3, 4)), 'team-plugins/20260102-0304');
});

test('createBranch carries the changes out of a conflict', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
    if (!gitAvailable()) {
      return t.skip('git is not available');
    }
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
      assert.equal((await commitAndPush({ ...f.args, message: 'later' })).branch, 'wip/fail');
      assert.equal(git(['rev-parse', 'main'], f.origin), before);
    }
    const s = await sync.syncManaged({ ...f.sargs, branch: 'wip/fail' });
    assert.equal(s.kind, 'switched', s.message);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone), 'wip/fail');
    assert.equal(git(['rev-parse', '--symbolic-full-name', '@{u}'], f.clone), 'refs/remotes/origin/wip/fail');
  });
}

test('createBranch follows a branch named like the one the clone is on', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  // repoUrl names the page and the messages; the push goes to the clone's origin
  const r = await createBranch({ ...f.args, message: 'mine', branch: 'gh-branch', repoUrl: 'https://github.com/o/r.git' });
  assert.equal(r.kind, 'created');
  assert.equal(r.pullRequest.target, 'main');
  assert.ok(r.pullRequest.url.startsWith('https://github.com/o/r/compare/main...gh-branch'), r.pullRequest.url);
});

test('commitAndPush reports an old git', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const run = (args, cwd, timeoutMs, opts) =>
    args[args.length - 1] === 'version'
      ? Promise.resolve({ code: 0, stdout: 'git version 2.37.1', stderr: '' })
      : f.run(args, cwd, timeoutMs, opts);
  const r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'conflicts');
  assert.match(r.message, /git 2\.38 or later/);
});

test('a failing status is an error, not "nothing"', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const run = (args, cwd, timeoutMs, opts) =>
    args.includes('status')
      ? Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: boom' })
      : f.run(args, cwd, timeoutMs, opts);
  let r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'status');
  assert.match(r.message, /git status failed/);
  r = await createBranch({ ...f.args, run, branch: 'dev/mine' });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'status');
  assert.match(r.message, /git status/);
});

test('commitAndPush says how to set a missing git identity', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  // no global or system identity, no guessing from the machine: as on a computer where git was never set up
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
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'commit');
  assert.equal(r.message, IDENTITY_MESSAGE);
  assert.ok(r.message.startsWith("git doesn't know your name and email"), r.message);
  assert.ok(r.message.includes('git config --global user.email'));
  assert.equal(git(['status', '--porcelain'], f.clone), 'M g.md');
});

test('branchNameError accepts what git accepts and prints back unchanged', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const check = (name) => branchNameError({ run: f.run, cwd: f.clone, name });
  assert.equal(await check(''), 'Enter a branch name');
  assert.equal(await check('   '), 'Enter a branch name');
  assert.equal(await check('a..b'), 'a..b is not a valid branch name');
  assert.equal(await check('wip/x'), null);
  // `@{-1}` is a valid ref format that git prints as the previous branch's name: it is no name
  git(['checkout', '-b', 'other'], f.clone);
  git(['checkout', 'main'], f.clone);
  assert.equal(await check('@{-1}'), '@{-1} is not a valid branch name');
});

test('createBranch creates the branch on the server from the followed branch and follows it here', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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

// setup(), plus `stable` created from main on the origin, a second clone of the origin on `stable` (the teammate or the
// user's other machine: `stablePush`) and the managed clone following `stable`. `own`: stable has a commit (g.md) before
// the managed clone syncs.
async function setupStable(t, { own = false } = {}) {
  const f = await setup(t);
  git(['push', 'origin', 'main:refs/heads/stable'], f.work);
  const other = path.join(f.root, 'other');
  // no line-ending conversion from the first checkout on, or f.md would be a modified file in this clone
  git(['clone', '-c', 'core.autocrlf=false', '-b', 'stable', fwd(f.origin), other], f.root);
  const stablePush = (file, text, message) => {
    writeFile(other, file, text);
    commitAll(other, message);
    git(['push', 'origin', 'stable'], other);
  };
  if (own) {
    stablePush('g.md', 'on stable\n', 'stable g');
  }
  assert.equal((await sync.syncManaged({ ...f.sargs, branch: 'stable' })).kind, 'switched');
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupStable(t, { own: true });
  const before = f.tip('stable');
  assert.deepEqual(await f.merge(), { kind: 'upToDate' });
  assert.equal(f.tip('stable'), before);
});

test('mergeDefault reports conflicting files and leaves the clone and the server untouched', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupStable(t);
  const r = await f.merge({ defaultBranch: 'nope' });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'default');
  assert.match(r.message, /branch nope not found on /);
});

test('mergeDefault is busy while the lock is held', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupStable(t);
  fs.writeFileSync(f.args.lockFile, 'other');
  assert.deepEqual(await f.merge(), { kind: 'busy' });
});

test('mergeDefault reports unrelated histories', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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

test('mergeDefault leaves a clone the fast-forward could not move behind, unrecorded, with the edit kept', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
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
