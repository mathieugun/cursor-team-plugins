'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../lib/sync');
const { tmpDir, rmDir, writeFile, git, gitAvailable, commitAll, IDENTITY } = require('./helpers');
const { fwd, setup, refsOf, pushDev } = require('./sync-helpers');

test('a missing branch at the first clone is reported', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const r = await sync.syncManaged({ ...f.args, branch: 'nope' });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'branchNotFound');
  assert.ok(!fs.existsSync(f.args.managedRepo));
  const parent = path.dirname(f.args.managedRepo);
  assert.deepEqual(fs.readdirSync(parent).filter((n) => n.startsWith('repo.tmp-')), []);
});

test('a branch deleted on the server is reported and changes nothing', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const clone = f.args.managedRepo;
  pushDev(f);
  assert.equal((await sync.syncManaged({ ...f.args, branch: 'dev' })).kind, 'cloned');
  const before = git(['rev-parse', 'HEAD'], clone);
  git(['push', 'origin', ':dev'], f.work);
  const r = await sync.syncManaged({ ...f.args, branch: 'dev' });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'branchNotFound');
  assert.ok(r.message.startsWith('branch dev not found on'), r.message);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'dev');
  assert.equal(git(['rev-parse', 'HEAD'], clone), before);
});

test('an unreachable server is offline and changes nothing', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const dead = 'http://127.0.0.1:1/team.git';
  const f = await setup(t);
  let r = await sync.syncManaged({ ...f.args, repoUrl: dead });
  assert.equal(r.kind, 'offline');
  assert.equal(r.reason, 'unreachable');
  assert.ok(!fs.existsSync(f.args.managedRepo));
  const parent = path.dirname(f.args.managedRepo);
  assert.deepEqual(fs.readdirSync(parent).filter((n) => n.startsWith('repo.tmp-')), []);

  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  const clone = f.args.managedRepo;
  const before = git(['rev-parse', 'HEAD'], clone);
  git(['remote', 'set-url', 'origin', dead], clone);
  r = await sync.syncManaged({ ...f.args, repoUrl: dead, branch: 'main' });
  assert.equal(r.kind, 'offline');
  assert.equal(git(['rev-parse', 'HEAD'], clone), before);
  assert.equal(JSON.parse(fs.readFileSync(f.args.stateFile, 'utf8')).kind, 'offline');
});

test('checkRemote', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const base = { run: f.args.run, cwd: f.root };
  assert.deepEqual(await sync.checkRemote({ ...base, repoUrl: f.origin }), {
    kind: 'reachable',
    defaultBranch: 'main',
    empty: false,
  });
  assert.equal((await sync.checkRemote({ ...base, repoUrl: f.origin, branch: 'main' })).kind, 'reachable');
  let r = await sync.checkRemote({ ...base, repoUrl: f.origin, branch: 'nope' });
  assert.equal(r.reason, 'branchNotFound');
  assert.equal(r.defaultBranch, 'main');
  r = await sync.checkRemote({ ...base, repoUrl: fwd(path.join(f.root, 'missing.git')) });
  assert.equal(r.reason, 'notFound');
  r = await sync.checkRemote({ ...base, repoUrl: 'http://127.0.0.1:1/team.git' });
  assert.equal(r.kind, 'offline');
  const empty = path.join(f.root, 'empty.git');
  fs.mkdirSync(empty);
  git(['init', '--bare', '-b', 'main'], empty);
  assert.deepEqual(await sync.checkRemote({ ...base, repoUrl: fwd(empty) }), {
    kind: 'reachable',
    defaultBranch: '',
    empty: true,
  });
});

test('listRemoteBranches lists the branches, the default one and no tag', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  git(['push', 'origin', 'main:refs/heads/stable'], f.work);
  git(['tag', 'v1'], f.work);
  git(['push', 'origin', 'v1'], f.work);
  const base = { run: f.args.run, cwd: f.root };
  assert.deepEqual(await sync.listRemoteBranches({ ...base, repoUrl: f.origin }), {
    kind: 'reachable',
    defaultBranch: 'main',
    branches: ['main', 'stable'],
  });
  const empty = path.join(f.root, 'empty.git');
  fs.mkdirSync(empty);
  git(['init', '--bare', '-b', 'main'], empty);
  assert.deepEqual(await sync.listRemoteBranches({ ...base, repoUrl: fwd(empty) }), {
    kind: 'reachable',
    defaultBranch: '',
    branches: [],
  });
  const missing = await sync.listRemoteBranches({ ...base, repoUrl: fwd(path.join(f.root, 'missing.git')) });
  assert.equal(missing.kind, 'error');
  assert.equal(missing.reason, 'notFound');
});

test('a sync records the default branch of the server, whichever branch is followed', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  pushDev(f);
  const args = { ...f.args, branch: 'dev' };
  const cloned = await sync.syncManaged(args);
  assert.equal(cloned.kind, 'cloned');
  assert.equal(cloned.defaultBranch, 'main');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.args.managedRepo), 'dev');
  const again = await sync.syncManaged(args);
  assert.equal(again.kind, 'upToDate');
  assert.equal(again.defaultBranch, 'main');
  assert.equal(JSON.parse(fs.readFileSync(f.args.stateFile, 'utf8')).defaultBranch, 'main');
  const switched = await sync.syncManaged({ ...args, branch: '' });
  assert.equal(switched.kind, 'switched');
  assert.equal(switched.defaultBranch, 'main');
});

test('writeState keeps the default branch across results that have none', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const stateFile = path.join(root, 'state.json');
  const read = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  sync.writeState(stateFile, { kind: 'upToDate', head: 'a', defaultBranch: 'main' });
  const offline = sync.writeState(stateFile, { kind: 'offline', message: 'x' });
  assert.equal(offline.defaultBranch, 'main');
  assert.equal(offline.kind, 'offline');
  assert.equal(typeof offline.at, 'string');
  assert.equal(read().defaultBranch, 'main');
  assert.equal(read().kind, 'offline');
  assert.equal(sync.writeState(stateFile, { kind: 'error', message: 'y', defaultBranch: '' }).defaultBranch, 'main');
  assert.equal(sync.writeState(stateFile, { kind: 'upToDate', head: 'b', defaultBranch: 'trunk' }).defaultBranch, 'trunk');
  assert.equal(read().defaultBranch, 'trunk');
  // a broken previous file: written without a default branch, no throw
  fs.writeFileSync(stateFile, '{');
  const fresh = sync.writeState(stateFile, { kind: 'offline' });
  assert.equal(fresh.defaultBranch, undefined);
  assert.equal(Object.hasOwn(read(), 'defaultBranch'), false);
});

test('an offline sync returns the default branch recorded by the earlier one', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  assert.equal((await sync.syncManaged(f.args)).defaultBranch, 'main');
  const r = await sync.syncManaged({ ...f.args, repoUrl: 'http://127.0.0.1:1/team.git' });
  assert.equal(r.kind, 'offline');
  assert.equal(r.defaultBranch, 'main');
  assert.equal(JSON.parse(fs.readFileSync(f.args.stateFile, 'utf8')).defaultBranch, 'main');
});

// The clone follows `wip` and has pushed a commit to it; the server then squash-merged `wip` into `main` and deleted
// it, and the clone pruned its remote-tracking branch: the pushed commit is in no remote branch.
async function wipMergedAndDeleted(t) {
  const f = await setup(t);
  git(['push', 'origin', 'main:refs/heads/wip'], f.work);
  const args = { ...f.args, branch: 'wip' };
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
  const clone = f.args.managedRepo;
  writeFile(clone, 'p/wip.txt', 'wip');
  git(['add', '-A'], clone);
  git([...IDENTITY, 'commit', '-m', 'C'], clone);
  git(['push', 'origin', 'HEAD:refs/heads/wip'], clone);
  const pushed = git(['rev-parse', 'HEAD'], clone);
  assert.equal((await sync.syncManaged(args)).kind, 'upToDate'); // saves the upstream tip
  git(['fetch', 'origin'], f.work);
  git(['merge', '--squash', 'origin/wip'], f.work);
  commitAll(f.work, 'squash of wip');
  git(['push', 'origin', 'main'], f.work);
  git(['branch', '-D', 'wip'], f.origin);
  git(['fetch', '--prune', 'origin'], clone);
  assert.equal(git(['for-each-ref', 'refs/remotes/origin/wip'], clone), '');
  return { f, args, clone, pushed };
}

test('pushed commits of a deleted branch do not block the switch to the default branch', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const { f, args, clone, pushed } = await wipMergedAndDeleted(t);
  const missing = await sync.syncManaged(args);
  assert.equal(missing.kind, 'error');
  assert.equal(missing.reason, 'branchNotFound');
  assert.equal(missing.defaultBranch, 'main');
  assert.deepEqual(missing.message.includes('Switch to the default branch'), true);
  const lines = [];
  const r = await sync.syncManaged({ ...f.args, branch: '', log: (line) => lines.push(line) });
  assert.equal(r.kind, 'switched');
  assert.equal(r.branch, 'main');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');
  assert.equal(git(['rev-parse', 'refs/team-plugins/old/wip'], clone), pushed);
  assert.ok(lines.some((l) => l.includes('deleted local branch wip')), lines.join('\n'));
});

test('local commits after the pushed tip still block the switch, and the message names the machine', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const { f, clone } = await wipMergedAndDeleted(t);
  writeFile(clone, 'p/later.txt', 'later');
  git(['add', '-A'], clone);
  git([...IDENTITY, 'commit', '-m', 'D'], clone);
  const later = git(['rev-parse', 'HEAD'], clone);
  const r = await sync.syncManaged({ ...f.args, branch: '' });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'localChanges');
  assert.match(r.message, /^the managed clone on this machine follows /);
  assert.match(r.message, /\(wip\) and has local changes, so it can't switch to main: /);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'wip');
  assert.equal(git(['rev-parse', 'HEAD'], clone), later);
  const named = await sync.syncManaged({ ...f.args, branch: '', machine: 'gnosis' });
  assert.match(named.message, /^the managed clone on gnosis follows /);
});

test('blockingChanges counts uncommitted files and unpushed commits, and a failing git throws', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  const { run, managedRepo } = f.args;
  assert.deepEqual(await sync.blockingChanges({ run, repo: managedRepo }), { files: 0, unpushed: 0 });
  fs.appendFileSync(path.join(managedRepo, 'p', 'skills', 's', 'SKILL.md'), 'edit');
  writeFile(managedRepo, 'p/new.txt', 'new');
  assert.deepEqual(await sync.blockingChanges({ run, repo: managedRepo }), { files: 2, unpushed: 0 });
  git(['add', '-A'], managedRepo);
  git([...IDENTITY, 'commit', '-m', 'local'], managedRepo);
  assert.deepEqual(await sync.blockingChanges({ run, repo: managedRepo }), { files: 0, unpushed: 1 });
  const failing = (args) =>
    Promise.resolve(args.includes('status') ? { code: 128, stdout: '', stderr: 'fatal: boom' } : { code: 0, stdout: '0', stderr: '' });
  await assert.rejects(sync.blockingChanges({ run: failing, repo: 'x' }), /git status --porcelain -uall failed: fatal: boom/);
});

test('blockingChanges counts each untracked file of a new folder, as Local changes does', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  writeFile(f.args.managedRepo, 'new-skill/SKILL.md', 'a');
  writeFile(f.args.managedRepo, 'new-skill/notes.md', 'b');
  assert.deepEqual(await sync.blockingChanges({ run: f.args.run, repo: f.args.managedRepo }), { files: 2, unpushed: 0 });
});

test('a missing branch before the first clone creates no clone and still records the default branch', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  const r = await sync.syncManaged({ ...f.args, branch: 'nope' });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'branchNotFound');
  assert.equal(r.defaultBranch, 'main');
  assert.deepEqual(r.actions, ['switchToDefault', 'repositories']);
  assert.equal(fs.existsSync(f.args.managedRepo), false);
  assert.equal(JSON.parse(fs.readFileSync(f.args.stateFile, 'utf8')).defaultBranch, 'main');
});

test('a followed default branch gone during the sync offers no Switch to default branch', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  // the server's HEAD then names no branch: the check passes, the fetch prunes origin/main
  git(['push', 'origin', 'main:refs/heads/other'], f.work);
  git(['update-ref', '-d', 'refs/heads/main'], f.origin);
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'branchNotFound');
  assert.deepEqual(r.actions, ['repositories']);
});

test('a switch keeps the tip of the local branch it leaves', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  pushDev(f);
  const clone = f.args.managedRepo;
  assert.equal((await sync.syncManaged({ ...f.args, branch: 'dev' })).kind, 'cloned');
  const tip = git(['rev-parse', 'dev'], clone);
  assert.equal((await sync.syncManaged({ ...f.args, branch: '' })).kind, 'switched');
  assert.equal(refsOf(clone, 'refs/heads/'), 'main');
  assert.equal(git(['rev-parse', 'refs/team-plugins/old/dev'], clone), tip);
});

test('the kept tips of dev and dev/x live side by side', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setup(t);
  pushDev(f);
  const clone = f.args.managedRepo;
  assert.equal((await sync.syncManaged({ ...f.args, branch: 'dev' })).kind, 'cloned');
  assert.equal((await sync.syncManaged({ ...f.args, branch: '' })).kind, 'switched');
  // the server can't hold dev and dev/x at once either: dev goes, then dev/x comes
  git(['push', 'origin', ':dev'], f.work);
  git(['push', 'origin', 'main:refs/heads/dev/x'], f.work);
  assert.equal((await sync.syncManaged({ ...f.args, branch: 'dev/x' })).kind, 'switched');
  assert.equal((await sync.syncManaged({ ...f.args, branch: '' })).kind, 'switched');
  assert.equal(refsOf(clone, 'refs/team-plugins/old/'), 'team-plugins/old/dev\nteam-plugins/old/dev%2Fx\nteam-plugins/old/main');
});
