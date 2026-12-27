'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeGit } = require('../lib/git');
const sync = require('../lib/sync');
const { isTempCloneName } = require('../lib/fsUtil');
const { withLockSync } = require('../lib/lock');
const { tmpDir, rmDir, writeFile, git, IDENTITY } = require('./helpers');
const { fwd, makeOrigin, setup, pushCommit, refsOf, pushDev, MIN2_AGO } = require('./sync-helpers');

test('sync lifecycle: clone, upToDate, updated, discard', async (t) => {
  const f = await setup(t);
  const { args } = f;
  const sha0 = git(['rev-parse', 'HEAD'], f.work);

  let r = await sync.syncManaged(args);
  assert.equal(r.kind, 'cloned');
  assert.equal(r.head, sha0);
  assert.ok(fs.existsSync(path.join(args.managedRepo, '.git')));
  const state = JSON.parse(fs.readFileSync(args.stateFile, 'utf8'));
  assert.equal(state.kind, 'cloned');
  assert.ok(state.at);

  r = await sync.syncManaged(args);
  assert.equal(r.kind, 'upToDate');

  const sha1 = pushCommit(f.work, 'p/notes.txt', 'one', 'second commit');
  r = await sync.syncManaged(args);
  assert.equal(r.kind, 'updated');
  assert.equal(r.commits, 1);
  assert.equal(r.kept, 0);
  assert.equal(r.from, sha0);
  assert.equal(r.to, sha1);
  assert.equal(git(['rev-parse', 'HEAD'], args.managedRepo), sha1);

  fs.appendFileSync(path.join(args.managedRepo, 'p', 'notes.txt'), ' local edit');
  const d = await sync.discardLocalChanges({ run: args.run, managedRepo: args.managedRepo, lockFile: args.lockFile });
  assert.equal(d.ok, true);
  assert.equal(fs.readFileSync(path.join(args.managedRepo, 'p', 'notes.txt'), 'utf8'), 'one');
  // the reset goes to the already fetched upstream: a commit pushed after it is what the next sync updates to
  pushCommit(f.work, 'p/after-discard.txt', 'x', 'after discard');
  r = await sync.syncManaged(args);
  assert.equal(r.kind, 'updated');
});

test('discardLocalChanges calls onReset once the clone is reset, with the lock still held', async (t) => {
  const f = await setup(t);
  const { args } = f;
  await sync.syncManaged(args);
  pushCommit(f.work, 'p/notes.txt', 'one', 'second commit');
  await sync.syncManaged(args);
  const file = path.join(args.managedRepo, 'p', 'notes.txt');
  fs.appendFileSync(file, ' local edit');
  const seen = [];
  const d = await sync.discardLocalChanges({
    run: args.run,
    managedRepo: args.managedRepo,
    lockFile: args.lockFile,
    onReset: () => {
      seen.push({
        text: fs.readFileSync(file, 'utf8'),
        again: withLockSync(args.lockFile, () => assert.fail('the lock is held')).kind,
      });
    },
  });
  assert.equal(d.ok, true);
  assert.deepEqual(seen, [{ text: 'one', again: 'busy' }]);
  assert.equal(fs.existsSync(args.lockFile), false);
});

test('discardLocalChanges does not call onReset when the lock is busy or the checkout is refused', async (t) => {
  const f = await setup(t);
  const { args } = f;
  await sync.syncManaged(args);
  const onReset = () => assert.fail('nothing was reset');
  fs.writeFileSync(args.lockFile, 'other');
  const busy = await sync.discardLocalChanges({ run: args.run, managedRepo: args.managedRepo, lockFile: args.lockFile, onReset });
  assert.equal(busy.busy, true);
  fs.rmSync(args.lockFile);
  // a commit made while the confirmation was open: the prepared candidate no longer describes the clone
  const location = { run: args.run, managedRepo: args.managedRepo, lockFile: args.lockFile };
  const { candidate } = await sync.prepareDiscard(location);
  git([...IDENTITY, 'commit', '--allow-empty', '-m', 'meanwhile'], args.managedRepo);
  const moved = await sync.discardLocalChanges({ ...location, candidate, onReset });
  assert.equal(moved.ok, false);
  assert.ok(!moved.busy, moved.message);
  const inner = path.join(tmpDir(), 'outer', 'managed-missing-git');
  t.after(() => rmDir(path.dirname(path.dirname(inner))));
  fs.mkdirSync(inner, { recursive: true });
  git(['init', '-b', 'main'], path.dirname(inner));
  const refused = await sync.discardLocalChanges({ run: args.run, managedRepo: inner, lockFile: args.lockFile, onReset });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /refusing to modify/);
});

// a marker inside .git: it survives only if the managed clone is switched in place, never deleted and cloned again
function addMarker(f) {
  const marker = path.join(f.args.managedRepo, '.git', 'team-marker');
  fs.writeFileSync(marker, 'x');
  return marker;
}

test('sync switches in place when the url changes', async (t) => {
  const f = await setup(t);
  const clone = f.args.managedRepo;
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  const marker = addMarker(f);
  const other = makeOrigin(f.root, 'other');
  const r = await sync.syncManaged({ ...f.args, repoUrl: other.origin });
  assert.equal(r.kind, 'switched');
  assert.equal(r.branch, 'main');
  assert.equal(git(['remote', 'get-url', 'origin'], clone), other.origin);
  assert.ok(fs.existsSync(marker));
  assert.equal(git(['rev-parse', 'HEAD'], clone), git(['rev-parse', 'HEAD'], other.work));
  assert.equal(refsOf(clone, 'refs/heads/'), 'main');
  assert.equal(git(['rev-parse', '--abbrev-ref', '@{u}'], clone), 'origin/main');
  assert.equal(refsOf(clone, 'refs/team-plugins/switch'), '');
  assert.equal((await sync.syncManaged({ ...f.args, repoUrl: other.origin })).kind, 'upToDate');
});

test('sync switches in place when the branch changes', async (t) => {
  const f = await setup(t);
  const clone = f.args.managedRepo;
  pushDev(f);
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  const marker = addMarker(f);
  const r = await sync.syncManaged({ ...f.args, branch: 'dev' });
  assert.equal(r.kind, 'switched');
  assert.equal(r.branch, 'dev');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'dev');
  assert.ok(fs.existsSync(path.join(clone, 'p', 'dev.txt')));
  assert.ok(fs.existsSync(marker));
  assert.equal(git(['rev-parse', '--abbrev-ref', '@{u}'], clone), 'origin/dev');
  assert.equal(refsOf(clone, 'refs/heads/'), 'dev');
});

test('an empty branch setting goes back to the default branch', async (t) => {
  const f = await setup(t);
  const clone = f.args.managedRepo;
  pushDev(f);
  await sync.syncManaged(f.args);
  assert.equal((await sync.syncManaged({ ...f.args, branch: 'dev' })).kind, 'switched');
  const r = await sync.syncManaged({ ...f.args, branch: '' });
  assert.equal(r.kind, 'switched');
  assert.equal(r.branch, 'main');
  assert.ok(!fs.existsSync(path.join(clone, 'p', 'dev.txt')));
  assert.equal(git(['rev-parse', '--abbrev-ref', '@{u}'], clone), 'origin/main');
  assert.equal((await sync.syncManaged({ ...f.args, branch: '' })).kind, 'upToDate');
});

test('an empty branch setting follows a new default branch', async (t) => {
  const f = await setup(t);
  pushDev(f);
  await sync.syncManaged(f.args);
  git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], f.origin);
  const r = await sync.syncManaged({ ...f.args, branch: '' });
  assert.equal(r.kind, 'switched');
  assert.equal(r.branch, 'dev');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.args.managedRepo), 'dev');
});

test('a missing branch is an error that changes nothing', async (t) => {
  const f = await setup(t);
  const clone = f.args.managedRepo;
  await sync.syncManaged(f.args);
  const marker = addMarker(f);
  const r = await sync.syncManaged({ ...f.args, branch: 'nope' });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'branchNotFound');
  assert.ok(r.message.startsWith(`branch nope not found on ${f.args.repoUrl}:`), r.message);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');
  assert.ok(fs.existsSync(marker));
  assert.equal(refsOf(clone, 'refs/team-plugins/switch'), '');
});

test('a missing repository is an error that changes nothing', async (t) => {
  const f = await setup(t);
  const clone = f.args.managedRepo;
  await sync.syncManaged(f.args);
  const r = await sync.syncManaged({ ...f.args, repoUrl: fwd(path.join(f.root, 'missing.git')) });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'notFound');
  assert.ok(r.message.startsWith(`repository ${fwd(path.join(f.root, 'missing.git'))} not found`), r.message);
  assert.equal(git(['remote', 'get-url', 'origin'], clone), f.args.repoUrl);
  assert.ok(fs.existsSync(clone));
});

test('a local edit blocks the switch', async (t) => {
  const f = await setup(t);
  const clone = f.args.managedRepo;
  pushDev(f);
  await sync.syncManaged(f.args);
  const file = path.join(clone, 'p', 'skills', 's', 'SKILL.md');
  fs.writeFileSync(file, 'edited');
  const r = await sync.syncManaged({ ...f.args, branch: 'dev' });
  assert.equal(r.kind, 'error');
  assert.match(r.message, /has local changes/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'edited');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');
});

test('a failing git never deletes the managed clone', async (t) => {
  const f = await setup(t);
  await sync.syncManaged(f.args);
  const file = path.join(f.args.managedRepo, 'p', 'skills', 's', 'SKILL.md');
  fs.writeFileSync(file, 'edited');
  const r = await sync.syncManaged({ ...f.args, run: makeGit('git-not-there') });
  assert.equal(r.kind, 'error');
  assert.match(r.message, /^cannot check the managed clone: git remote get-url origin failed/);
  assert.ok(fs.existsSync(f.args.managedRepo));
  assert.equal(fs.readFileSync(file, 'utf8'), 'edited');
});

test('a clone without origin is reported, not deleted', async (t) => {
  const f = await setup(t);
  await sync.syncManaged(f.args);
  git(['remote', 'remove', 'origin'], f.args.managedRepo);
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'error');
  assert.match(r.message, /cannot check the managed clone/);
  assert.ok(fs.existsSync(f.args.managedRepo));
});

test('a commit on a branch without upstream blocks the switch', async (t) => {
  const f = await setup(t);
  await sync.syncManaged(f.args);
  const clone = f.args.managedRepo;
  git(['checkout', '-b', 'local'], clone);
  writeFile(clone, 'p/mine.txt', 'mine');
  git(['add', '-A'], clone);
  git([...IDENTITY, 'commit', '-m', 'mine'], clone);
  const other = makeOrigin(f.root, 'other');
  const r = await sync.syncManaged({ ...f.args, repoUrl: other.origin });
  assert.equal(r.kind, 'error');
  assert.match(r.message, /has local changes/);
  assert.ok(fs.existsSync(clone));
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'local');
});

test('sync lock: a fresh lock is busy, a stale one is replaced', async (t) => {
  const f = await setup(t);
  fs.mkdirSync(f.store, { recursive: true });
  fs.writeFileSync(f.args.lockFile, 'other');
  let r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'busy');
  assert.ok(!fs.existsSync(f.args.stateFile));

  // A lock with an unknown owner stays busy even when old; only a confirmed-dead local owner is replaced.
  const hourAgo = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(f.args.lockFile, hourAgo, hourAgo);
  r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'busy');

  const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  const host = os.hostname().replace(/\s+/g, '_') || 'local';
  fs.writeFileSync(f.args.lockFile, `${exited.pid} ${hourAgo.toISOString()} deadbeef01234567 ${host}`);
  fs.utimesSync(f.args.lockFile, hourAgo, hourAgo);
  r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'cloned');
  assert.ok(!fs.existsSync(f.args.lockFile));
});

test('a failing clone leaves nothing behind', async (t) => {
  const f = await setup(t);
  const r = await sync.syncManaged({ ...f.args, repoUrl: fwd(path.join(f.root, 'missing.git')) });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'notFound');
  assert.ok(!fs.existsSync(f.args.managedRepo));
  const parent = path.dirname(f.args.managedRepo);
  assert.deepEqual(fs.readdirSync(parent).filter((n) => n.startsWith('repo.tmp-')), []);
});

test('parseStatusZ', () => {
  assert.deepEqual(sync.parseStatusZ('R  new.md\0old.md\0 M a b.md\0?? d/e.md\0 D gone.md\0A  added.md\0'), [
    { path: 'new.md', status: 'renamed', from: 'old.md' },
    { path: 'a b.md', status: 'modified' },
    { path: 'd/e.md', status: 'untracked' },
    { path: 'gone.md', status: 'deleted' },
    { path: 'added.md', status: 'added' },
  ]);
});

test('removeStaleIndexLock removes only an old index.lock', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, '.git', 'index.lock');
  const messages = [];
  assert.equal(sync.removeStaleIndexLock(root, (m) => messages.push(m)), false);
  writeFile(root, '.git/index.lock', '');
  assert.equal(sync.removeStaleIndexLock(root, (m) => messages.push(m)), false);
  assert.ok(fs.existsSync(lock));
  fs.utimesSync(lock, MIN2_AGO(), MIN2_AGO());
  assert.equal(sync.removeStaleIndexLock(root, (m) => messages.push(m)), true);
  assert.ok(!fs.existsSync(lock));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /removed a stale .*index\.lock/);
});

test('a cleanup that fails is logged with its path, one with nothing to clean is not', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const messages = [];
  const log = (m) => messages.push(m);
  const logged = () => messages.splice(0);
  const failing = (method, code, fn) => {
    const mock = t.mock.method(fs, method, () => { throw Object.assign(new Error(`${code}: refused`), { code }); });
    try {
      assert.equal(fn(), method === 'readdirSync' ? undefined : false);
    } finally {
      mock.mock.restore();
    }
    return logged();
  };

  assert.equal(sync.removeStaleIndexLock(path.join(root, 'none'), log), false);
  writeFile(root, 'linked/.git', 'gitdir: elsewhere');
  assert.equal(sync.removeStaleIndexLock(path.join(root, 'linked'), log), false);
  sync.removeLeftovers(path.join(root, 'none', 'repo-12345678'), log);
  assert.deepEqual(logged(), []);

  const lock = path.join(root, '.git', 'index.lock');
  writeFile(root, '.git/index.lock', '');
  fs.utimesSync(lock, MIN2_AGO(), MIN2_AGO());
  const removeLock = () => sync.removeStaleIndexLock(root, log);
  const removeClones = () => sync.removeLeftovers(path.join(root, 'repo-12345678'), log);
  for (const code of ['EPERM', 'EACCES']) {
    assert.deepEqual(failing('statSync', code, removeLock), [`cannot remove a stale ${lock}: ${code}: refused`]);
    assert.deepEqual(failing('unlinkSync', code, removeLock), [`cannot remove a stale ${lock}: ${code}: refused`]);
    assert.deepEqual(failing('readdirSync', code, removeClones), [`cannot look for leftover clones in ${root}: ${code}: refused`]);
  }
  assert.deepEqual(failing('unlinkSync', 'ENOENT', removeLock), [], 'gone since it was looked at');
  assert.deepEqual(failing('readdirSync', 'ENOTDIR', removeClones), [`cannot look for leftover clones in ${root}: ENOTDIR: refused`],
    'a file where the folder of clones goes');
});

test('withCheckoutLock removes an old index.lock before fn runs and leaves a fresh one', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'store', 'sync.lock');
  const indexLock = path.join(root, 'repo', '.git', 'index.lock');
  const repo = path.join(root, 'repo');
  writeFile(root, 'repo/.git/index.lock', '');
  fs.utimesSync(indexLock, MIN2_AGO(), MIN2_AGO());
  let seen = null;
  const messages = [];
  const result = await sync.withCheckoutLock({ lockFile, repo, log: (m) => messages.push(m) }, () => {
    seen = fs.existsSync(indexLock);
    return 'ran';
  });
  assert.equal(result, 'ran');
  assert.equal(seen, false);
  assert.equal(messages.length, 1);
  assert.ok(!fs.existsSync(lockFile));

  writeFile(root, 'repo/.git/index.lock', '');
  await sync.withCheckoutLock({ lockFile, repo }, () => {
    seen = fs.existsSync(indexLock);
  });
  assert.equal(seen, true);
});

test('withCheckoutLock returns busy without calling fn when the lock is held', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'sync.lock');
  fs.writeFileSync(lockFile, 'other');
  let called = false;
  const result = await sync.withCheckoutLock({ lockFile, repo: root }, () => {
    called = true;
  });
  assert.deepEqual(result, { kind: 'busy' });
  assert.equal(called, false);
});

test('leftover temporary clones are removed', async (t) => {
  const f = await setup(t);
  const parent = path.dirname(f.args.managedRepo);
  const leftover = path.join(parent, 'repo.tmp-1-2');
  writeFile(parent, 'repo.tmp-1-2/x.txt', 'x');
  writeFile(parent, 'other/y.txt', 'y');
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  assert.ok(!fs.existsSync(leftover));
  writeFile(parent, 'repo.tmp-1-2/x.txt', 'x');
  assert.equal((await sync.syncManaged(f.args)).kind, 'upToDate');
  assert.ok(!fs.existsSync(leftover));
  assert.ok(fs.existsSync(path.join(parent, 'other', 'y.txt')));
});

test('network commands have no total limit, a stall limit and --progress', async (t) => {
  const f = await setup(t);
  const calls = [];
  const run = (args, cwd, timeoutMs, opts) => {
    calls.push([args, timeoutMs, opts]);
    return f.args.run(args, cwd, timeoutMs, opts);
  };
  assert.equal((await sync.syncManaged({ ...f.args, run })).kind, 'cloned');
  pushCommit(f.work, 'a.txt', 'a', 'team');
  assert.equal((await sync.syncManaged({ ...f.args, run })).kind, 'updated');
  const clone = calls.find(([args]) => args.includes('clone'));
  const fetch = calls.find(([args]) => args.includes('fetch') && args.includes('origin'));
  for (const [args, timeoutMs, opts] of [clone, fetch]) {
    assert.equal(timeoutMs, 0);
    assert.equal(opts.idleMs, sync.NETWORK_IDLE_MS);
    assert.ok(args.includes('--progress'));
  }
});

test('gitVersionOf', () => {
  assert.deepEqual(sync.gitVersionOf('git version 2.47.0.windows.1'), [2, 47, 0]);
  assert.deepEqual(sync.gitVersionOf('git version 2.38'), [2, 38, 0]);
  assert.deepEqual(sync.gitVersionOf('git version 1.9.5'), [1, 9, 5]);
  assert.equal(sync.gitVersionOf('nope'), null);
});

test('recentlySynced', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const min = 60000;
  const at = (offset) => new Date(now + offset).toISOString();
  const every = 60 * min;
  assert.equal(sync.recentlySynced(null, every, now), false);
  assert.equal(sync.recentlySynced({ kind: 'upToDate', at: at(-10 * min) }, every, now), true);
  assert.equal(sync.recentlySynced({ kind: 'upToDate', at: at(-40 * min) }, every, now), false);
  assert.equal(sync.recentlySynced({ kind: 'conflict', at: at(-1 * min) }, every, now), true);
  assert.equal(sync.recentlySynced({ kind: 'error', at: at(-1 * min) }, every, now), false);
  assert.equal(sync.recentlySynced({ kind: 'busy', at: at(-1 * min) }, every, now), false);
  assert.equal(sync.recentlySynced({ kind: 'offline', at: at(-1 * min) }, every, now), false);
  assert.equal(sync.recentlySynced({ kind: 'upToDate', at: at(5 * min) }, every, now), false);
  assert.equal(sync.recentlySynced({ kind: 'upToDate', at: 'x' }, every, now), false);
  assert.equal(sync.recentlySynced({ kind: 'upToDate' }, every, now), false);
});

test('an interrupted url switch is completed by the next sync', async (t) => {
  const f = await setup(t);
  const clone = f.args.managedRepo;
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  const other = makeOrigin(f.root, 'other');
  pushCommit(other.work, 'p/other.txt', 'other', 'other commit'); // a history of its own: the switch moves the branch
  let failed = false;
  const run = (args, cwd, timeoutMs, opts) => {
    if (!failed && args.includes('set-url')) {
      failed = true;
      return Promise.resolve({ code: 1, stdout: '', stderr: 'simulated failure' });
    }
    return f.args.run(args, cwd, timeoutMs, opts);
  };
  const args = { ...f.args, run, repoUrl: other.origin };
  const first = await sync.syncManaged(args);
  assert.equal(first.kind, 'error');
  assert.ok(failed);
  const second = await sync.syncManaged(args);
  assert.equal(second.kind, 'switched');
  assert.equal(git(['remote', 'get-url', 'origin'], clone), other.origin);
  assert.equal(refsOf(clone, 'refs/team-plugins/switch'), '');
  assert.equal(git(['rev-parse', 'HEAD'], clone), git(['rev-parse', 'HEAD'], other.work));
});

test('a background localChanges leaves the index alone, and an update after it still merges', async (t) => {
  const f = await setup(t);
  const { args } = f;
  await sync.syncManaged(args);
  const index = path.join(args.managedRepo, '.git', 'index');
  const [first, second] = git(['ls-files'], args.managedRepo).split(/\r?\n/);
  // an index that is out of date: a plain status would save the new time, under index.lock
  fs.utimesSync(path.join(args.managedRepo, first), 1000, 1000);
  fs.appendFileSync(path.join(args.managedRepo, second), '\nlocal edit\n');
  const before = fs.readFileSync(index);
  const changes = await sync.localChanges({ run: args.run, repo: args.managedRepo, background: true });
  assert.deepEqual(changes.files.map((c) => c.path), [second]);
  assert.ok(fs.readFileSync(index).equals(before), 'the index was rewritten');
  pushCommit(f.work, 'p/other.txt', 'one', 'team commit');
  assert.equal((await sync.syncManaged(args)).kind, 'updated');
  assert.ok(fs.readFileSync(path.join(args.managedRepo, second), 'utf8').endsWith('local edit\n'));
});

test('localChanges reports a failing status', async () => {
  const run = (args) =>
    Promise.resolve(
      args.includes('status') ? { code: 128, stdout: '', stderr: 'fatal: boom' } : { code: 0, stdout: '0', stderr: '' },
    );
  await assert.rejects(sync.localChanges({ run, repo: 'x' }), /git status failed: fatal: boom/);
});

test('revFileArgs serves only HEAD or a commit of the repository', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const M = path.join(root, 'store', 'repo');
  const ok = ['show', 'HEAD:p/skills/s/SKILL.md'];
  const req = (extra) => ({ repo: M, rev: 'HEAD', path: 'p/skills/s/SKILL.md', ...extra });
  assert.deepEqual(sync.revFileArgs(req(), M), ok);
  assert.deepEqual(sync.revFileArgs(req({ repo: M + path.sep }), M), ok);
  assert.deepEqual(sync.revFileArgs(req({ repo: path.join(M, '.') }), M), ok);
  const hash = 'b952'.repeat(10);
  assert.deepEqual(sync.revFileArgs(req({ rev: hash }), M), ['show', `${hash}:p/skills/s/SKILL.md`]);
  const hash256 = 'ab12'.repeat(16);
  assert.deepEqual(sync.revFileArgs(req({ rev: hash256 }), M), ['show', `${hash256}:p/skills/s/SKILL.md`]);
  assert.equal(sync.revFileArgs(req({ rev: hash.toUpperCase() }), M), null);
  assert.equal(sync.revFileArgs(req({ rev: hash.slice(1) }), M), null);
  assert.equal(sync.revFileArgs(req({ rev: '--output=x' }), M), null);
  assert.equal(sync.revFileArgs(req({ rev: '' }), M), null);
  assert.equal(sync.revFileArgs(req({ rev: 'HEAD~1' }), M), null);
  assert.equal(sync.revFileArgs(req({ repo: path.join(root, 'other') }), M), null);
  assert.equal(sync.revFileArgs(req({ path: '' }), M), null);
  assert.equal(sync.revFileArgs(req({ path: 5 }), M), null);
  assert.equal(sync.revFileArgs(null, M), null);
});

test('changedPaths throws when git status fails', async () => {
  const run = async () => ({ code: 128, stdout: '', stderr: 'not a repository' });
  await assert.rejects(() => sync.changedPaths({ run, repo: '/nowhere' }), /git status failed/);
});

test('changedPaths throws when the diff of unpushed commits fails', async () => {
  const run = async ([command]) => {
    if (command === 'status') {
      return { code: 0, stdout: '' };
    }
    if (command === 'rev-list') {
      return { code: 0, stdout: '1' };
    }
    return { code: 128, stdout: '', stderr: 'fatal: @{u}...HEAD: no merge base' };
  };
  await assert.rejects(() => sync.changedPaths({ run, repo: '/repo' }), /git diff failed: .*no merge base/);
});

// The credentials of a URL never reach the log, a returned message or the state file.
const SECRET_URL = 'https://user:secret@127.0.0.1:9/team.git';
const ORIGIN_URLS = `origin\t${SECRET_URL} (fetch)\norigin\t${SECRET_URL} (push)`;
const MAIN_REFS = [
  ['*', 'refs/heads/main', '1'.repeat(40), 'origin', 'refs/heads/main', 'refs/remotes/origin/main'],
  [' ', 'refs/remotes/origin/main', '1'.repeat(40), '', '', ''],
].map((row) => row.join('\0')).join('\n');
// the wording of an older git, which repeats the URL with its user info
const SECRET_STDERR = `fatal: unable to access '${SECRET_URL}/': Could not connect to server`;

// A `run` that answers by the first matching command or flag in `answers` (default: code 0).
function fakeRun(answers) {
  return (args) => {
    const name = Object.keys(answers).find((key) => args.includes(key));
    return Promise.resolve({ code: 0, stdout: '', stderr: '', ...(name ? answers[name] : {}) });
  };
}

function leakless({ lines, results, stateFile }) {
  assert.ok(lines.length > 0, 'nothing was logged');
  assert.ok(!lines.join('\n').includes('secret'), lines.join('\n'));
  for (const r of results) {
    assert.ok(!JSON.stringify(r).includes('secret'), JSON.stringify(r));
  }
  if (stateFile) {
    // the operation under test wrote it: a missing file would check nothing
    assert.ok(fs.existsSync(stateFile), 'no state file was written');
    assert.ok(!fs.readFileSync(stateFile, 'utf8').includes('secret'));
  }
}

test('a failing clone logs and returns no credentials', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lines = [];
  const args = {
    run: fakeRun({ clone: { code: 128, stderr: SECRET_STDERR } }),
    managedRepo: path.join(root, 'store', 'repo'),
    repoUrl: SECRET_URL,
    branch: '',
    lockFile: path.join(root, 'store', 'sync.lock'),
    stateFile: path.join(root, 'store', 'state.json'),
    log: (line) => lines.push(line),
  };
  const r = await sync.syncManaged(args);
  assert.equal(r.reason, 'unreachable');
  leakless({ lines, results: [r], stateFile: args.stateFile });
  assert.ok(lines.some((l) => l.includes('https://127.0.0.1:9/team.git')), lines.join('\n'));
  // the unclassified wording takes the fallback message, which holds the whole stderr
  fs.rmSync(args.stateFile); // the state this clone writes, not the one of the clone before
  const weird = await sync.syncManaged({
    ...args,
    run: fakeRun({ clone: { code: 128, stderr: `fatal: weird '${SECRET_URL}'` } }),
  });
  assert.equal(weird.kind, 'error');
  assert.ok(weird.message.includes('weird'), weird.message);
  leakless({ lines, results: [weird], stateFile: args.stateFile });
});

test('a fetch of an existing clone logs and returns no credentials', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const managedRepo = path.join(root, 'store', 'repo');
  fs.mkdirSync(path.join(managedRepo, '.git'), { recursive: true });
  const lines = [];
  const base = {
    managedRepo,
    repoUrl: SECRET_URL,
    branch: 'main',
    lockFile: path.join(root, 'store', 'sync.lock'),
    stateFile: path.join(root, 'store', 'state.json'),
    log: (line) => lines.push(line),
  };
  const answers = {
    '-v': { stdout: ORIGIN_URLS },
    remote: { stdout: SECRET_URL },
    'ls-remote': { stdout: 'ref: refs/heads/main\tHEAD\nabc\tHEAD\nabc\trefs/heads/main' },
    '--show-toplevel': { stdout: managedRepo },
    config: { stdout: SECRET_URL },
    'for-each-ref': { stdout: MAIN_REFS },
    'rev-parse': { stdout: 'main' },
    'rev-list': { stdout: '0\t0' },
  };
  const ok = await sync.syncManaged({
    ...base,
    run: fakeRun({ ...answers, fetch: { stderr: `From ${SECRET_URL}\n * branch main -> FETCH_HEAD` } }),
  });
  assert.equal(ok.kind, 'upToDate');
  leakless({ lines, results: [ok], stateFile: base.stateFile });
  for (const stderr of [SECRET_STDERR, `fatal: weird '${SECRET_URL}'`]) {
    lines.length = 0;
    fs.rmSync(base.stateFile); // the state the failing fetch writes, not the one of the fetch before
    const failed = await sync.syncManaged({ ...base, run: fakeRun({ ...answers, fetch: { code: 128, stderr } }) });
    assert.equal(failed.kind === 'offline' || failed.kind === 'error', true);
    leakless({ lines, results: [failed], stateFile: base.stateFile });
  }
});

test('checkRemote logs and returns no credentials', async () => {
  const lines = [];
  const reachable = 'ref: refs/heads/main\tHEAD\nabc\tHEAD';
  let run = sync.logged(fakeRun({ 'ls-remote': { stdout: reachable } }), (line) => lines.push(line));
  const ok = await sync.checkRemote({ run, cwd: '.', repoUrl: SECRET_URL });
  assert.equal(ok.kind, 'reachable');
  leakless({ lines, results: [ok] });
  assert.ok(lines[0].includes('-- https://127.0.0.1:9/team.git HEAD'), lines[0]);
  for (const stderr of [SECRET_STDERR, `fatal: weird '${SECRET_URL}'`]) {
    lines.length = 0;
    run = sync.logged(fakeRun({ 'ls-remote': { code: 128, stderr } }), (line) => lines.push(line));
    const failed = await sync.checkRemote({ run, cwd: '.', repoUrl: SECRET_URL });
    assert.equal(failed.kind === 'offline' || failed.kind === 'error', true);
    leakless({ lines, results: [failed] });
  }
  lines.length = 0;
  run = sync.logged(fakeRun({ 'ls-remote': { stdout: reachable } }), (line) => lines.push(line));
  const noBranch = await sync.checkRemote({ run, cwd: '.', repoUrl: SECRET_URL, branch: 'dev' });
  assert.equal(noBranch.reason, 'branchNotFound');
  leakless({ lines, results: [noBranch] });
  // a raw `@` in the password: the host named in the message is the real one, with no part of the password
  lines.length = 0;
  run = sync.logged(
    fakeRun({ 'ls-remote': { code: 128, stderr: 'fatal: Could not resolve host: host.test' } }),
    (line) => lines.push(line),
  );
  const atSign = await sync.checkRemote({ run, cwd: '.', repoUrl: 'https://user:part@secret@host.test/team.git' });
  assert.equal(atSign.reason, 'unreachable');
  assert.match(atSign.message, /^cannot reach host\.test /);
  leakless({ lines, results: [atSign] });
});

test('the message about local changes holds no credentials of the origin URL', async (t) => {
  const f = await setup(t);
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  const clone = f.args.managedRepo;
  git(['remote', 'set-url', 'origin', SECRET_URL], clone);
  writeFile(clone, 'local.md', 'mine\n');
  const lines = [];
  const r = await sync.syncManaged({ ...f.args, branch: 'main', log: (line) => lines.push(line) });
  assert.equal(r.kind, 'error');
  assert.match(r.message, /has local changes/);
  assert.ok(r.message.includes('https://127.0.0.1:9/team.git'), r.message);
  leakless({ lines, results: [r], stateFile: f.args.stateFile });
});

test('localChanges and checkConflicts throw messages without credentials', async () => {
  const run = fakeRun({ status: { code: 128, stderr: SECRET_STDERR }, stash: { code: 128, stderr: SECRET_STDERR } });
  await assert.rejects(sync.localChanges({ run, repo: 'x' }), (err) => {
    assert.match(err.message, /git status failed/);
    assert.ok(!err.message.includes('secret'), err.message);
    return true;
  });
  await assert.rejects(sync.checkConflicts({ run, repo: 'x', files: [] }), (err) => {
    assert.match(err.message, /git stash create failed/);
    assert.ok(!err.message.includes('secret'), err.message);
    return true;
  });
});

test('discardLocalChanges returns no credentials', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const r = await sync.discardLocalChanges({
    run: fakeRun({
      '--show-toplevel': { stdout: root },
      'rev-parse': { stdout: '1'.repeat(40) },
      remote: { stdout: ORIGIN_URLS },
      config: { stdout: SECRET_URL },
      'for-each-ref': { stdout: MAIN_REFS },
      reset: { code: 128, stderr: SECRET_STDERR },
    }),
    managedRepo: root,
    lockFile: path.join(root, 'sync.lock'),
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /git reset failed/);
  assert.ok(!r.message.includes('secret'), r.message);
});

test('post-rebase git diff -z preserves leading spaces and reports non-zero exit', async (t) => {
  const f = await setup(t);
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  // Local change on an unrelated file + remote commit so syncManaged takes the rebase path
  writeFile(f.args.managedRepo, 'local-only.txt', 'local\n');
  pushCommit(f.work, 'remote-only.txt', 'remote\n', 'remote commit');

  let seenOpts;
  const runLeadingSpace = (args, cwd, timeoutMs, opts) => {
    if (args[0] === 'diff' && args.includes('--diff-filter=U')) {
      seenOpts = opts;
      return Promise.resolve({ code: 0, stdout: ' lead.md\0other.md\0', stderr: '' });
    }
    return f.args.run(args, cwd, timeoutMs, opts);
  };
  const r1 = await sync.syncManaged({ ...f.args, run: runLeadingSpace });
  assert.equal(r1.kind, 'error');
  assert.deepEqual(seenOpts, { trim: false });
  assert.match(r1.message, /conflict markers left in  lead\.md, other\.md:/);

  // Push another remote commit and simulate a failing git diff
  pushCommit(f.work, 'remote-only-2.txt', 'remote 2\n', 'remote commit 2');
  const runDiffFail = (args, cwd, timeoutMs, opts) => {
    if (args[0] === 'diff' && args.includes('--diff-filter=U')) {
      return Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: diff boom' });
    }
    return f.args.run(args, cwd, timeoutMs, opts);
  };
  const r2 = await sync.syncManaged({ ...f.args, run: runDiffFail });
  assert.equal(r2.kind, 'error');
  assert.equal(r2.message, 'git diff failed: fatal: diff boom');
});

test('writeState uses a unique temp filename and leaves no .tmp-* leftovers', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const stateFile = path.join(root, 'state.json');
  // Pre-create a directory at the old fixed `${stateFile}.tmp` path to prove writeState no longer uses it
  fs.mkdirSync(`${stateFile}.tmp`);
  sync.writeState(stateFile, { kind: 'upToDate' });
  const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(parsed.kind, 'upToDate');
  assert.equal(typeof parsed.at, 'string');
  assert.deepEqual(
    fs.readdirSync(root).filter((n) => n.startsWith('state.json.tmp-')),
    [],
  );

  // Simulate rename failure (target is a directory) and verify the temp file is cleaned up
  const dirTarget = path.join(root, 'blocked');
  fs.mkdirSync(dirTarget);
  sync.writeState(dirTarget, { kind: 'upToDate' });
  assert.deepEqual(
    fs.readdirSync(root).filter((n) => n.startsWith('blocked.tmp-')),
    [],
  );
});

test('P1.5: verifyCheckout rejects an outer parent repo and discardLocalChanges refuses to reset it', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const outer = path.join(root, 'outer');
  const inner = path.join(outer, 'managed-missing-git');
  fs.mkdirSync(inner, { recursive: true });
  git(['init', '-b', 'main'], outer);
  git(['config', 'user.name', 'Test'], outer);
  git(['config', 'user.email', 'test@example.com'], outer);
  writeFile(outer, 'tracked.txt', 'original');
  git(['add', 'tracked.txt'], outer);
  git(['commit', '-m', 'init'], outer);
  // Dirty the outer repo so a mistaken reset --hard / clean -fd would destroy it
  writeFile(outer, 'tracked.txt', 'dirty');
  writeFile(outer, 'untracked.txt', 'keep me');

  const gitRun = makeGit('git');
  const v = await sync.verifyCheckout(gitRun, inner);
  assert.equal(v.ok, false);
  assert.match(v.message, /refusing to modify/);

  const res = await sync.discardLocalChanges({
    run: gitRun,
    managedRepo: inner,
    lockFile: path.join(root, 'repo.lock'),
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /refusing to modify/);
  assert.equal(fs.readFileSync(path.join(outer, 'tracked.txt'), 'utf8'), 'dirty');
  assert.equal(fs.readFileSync(path.join(outer, 'untracked.txt'), 'utf8'), 'keep me');
});

test('isTempCloneName and removeLeftovers ignore legal .tmp- clone names', (t) => {
  assert.equal(isTempCloneName('repo-12345678.tmp-42-1700000000000'), true);
  assert.equal(isTempCloneName('plugins.tmp-beta-12345678'), false);
  assert.equal(isTempCloneName('repo-12345678.tmp-custom'), false);

  const root = tmpDir();
  t.after(() => rmDir(root));
  const managed = path.join(root, 'repo-12345678');
  const leftover = path.join(root, 'repo-12345678.tmp-42-1700000000000');
  const legalSibling = path.join(root, 'repo-12345678.tmp-custom');
  fs.mkdirSync(managed, { recursive: true });
  fs.mkdirSync(leftover, { recursive: true });
  fs.mkdirSync(legalSibling, { recursive: true });

  sync.removeLeftovers(managed);
  assert.equal(fs.existsSync(leftover), false);
  assert.equal(fs.existsSync(legalSibling), true);
});

test('verifyCheckout accepts Windows 8.3 short paths when available', { skip: process.platform !== 'win32' }, async (t) => {
  const { execFileSync } = require('child_process');
  const root = tmpDir();
  t.after(() => rmDir(root));
  const longDir = path.join(root, 'Long Folder Name Here');
  fs.mkdirSync(longDir, { recursive: true });
  git(['init', '-b', 'main'], longDir);
  let shortPath = '';
  try {
    shortPath = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${longDir}').ShortPath`],
      { encoding: 'utf8' },
    ).trim();
  } catch {
    t.skip('8.3 short paths unavailable');
    return;
  }
  if (!shortPath || shortPath.toLowerCase() === longDir.toLowerCase()) {
    t.skip('8.3 short path not distinct on this volume');
    return;
  }
  const v = await sync.verifyCheckout(makeGit('git'), shortPath);
  assert.equal(v.ok, true, v.message);
});

// ---- prepare: an update that would pause something waits (request 60) ----------------------------------------------

test('prepare gets the fetched tip, and the items it returns make the update wait without changing anything', async (t) => {
  const f = await setup(t);
  const { args } = f;
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
  const head = git(['rev-parse', 'HEAD'], args.managedRepo);
  const tip = pushCommit(f.work, 'p/notes.txt', 'one', 'second commit');
  fs.appendFileSync(path.join(args.managedRepo, 'p', 'skills', 's', 'SKILL.md'), 'local edit\n');
  const stash = git(['stash', 'list'], args.managedRepo);
  const calls = [];
  const items = [{ id: 'acme:p/mcp/x', kind: 'mcp', name: 'x', pluginName: 'p', whole: false }];
  const r = await sync.syncManaged({ ...args, prepare: async (info) => { calls.push(info); return items; } });
  assert.equal(r.kind, 'waiting');
  assert.equal(r.head, head);
  assert.equal(r.upstream, tip);
  assert.equal(r.behind, 1);
  assert.deepEqual(r.items, items);
  assert.deepEqual(calls, [{ head, tip, tree: tip, switching: false }]);
  assert.equal(git(['rev-parse', 'HEAD'], args.managedRepo), head);
  assert.match(fs.readFileSync(path.join(args.managedRepo, 'p', 'skills', 's', 'SKILL.md'), 'utf8'), /local edit/);
  assert.equal(git(['stash', 'list'], args.managedRepo), stash);
  assert.equal(fs.existsSync(path.join(args.managedRepo, 'p', 'notes.txt')), false);
  const state = JSON.parse(fs.readFileSync(args.stateFile, 'utf8'));
  assert.equal(state.kind, 'waiting');
  assert.deepEqual(state.items, items);
  // an empty list installs the update
  const done = await sync.syncManaged({ ...args, prepare: async () => [] });
  assert.equal(done.kind, 'updated');
  assert.equal(git(['rev-parse', 'HEAD'], args.managedRepo), tip);
});

test('prepare that throws ends the sync with an error that changes nothing; it is not called when there is nothing to install', async (t) => {
  const f = await setup(t);
  const { args } = f;
  let calls = 0;
  const prepare = async () => {
    calls++;
    throw new Error('no git data');
  };
  assert.equal((await sync.syncManaged({ ...args, prepare })).kind, 'cloned');
  assert.equal(calls, 0, 'not on a first clone');
  assert.equal((await sync.syncManaged({ ...args, prepare })).kind, 'upToDate');
  assert.equal(calls, 0, 'not when up to date');
  const head = git(['rev-parse', 'HEAD'], args.managedRepo);
  pushCommit(f.work, 'p/notes.txt', 'one', 'second commit');
  const r = await sync.syncManaged({ ...args, prepare });
  assert.equal(r.kind, 'error');
  assert.match(r.message, /cannot check what the update would pause: no git data/);
  assert.equal(calls, 1);
  assert.equal(git(['rev-parse', 'HEAD'], args.managedRepo), head);
});

test('a branch switch waits for what prepare returns, with the fetched target, and changes nothing', async (t) => {
  const f = await setup(t);
  const { args } = f;
  pushDev(f);
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
  const clone = args.managedRepo;
  const [head, tip] = [git(['rev-parse', 'HEAD'], clone), git(['rev-parse', 'dev'], f.work)];
  const calls = [];
  const items = [{ id: 'acme:p/mcp/lint' }];
  const r = await sync.syncManaged({ ...args, branch: 'dev', prepare: async (info) => { calls.push(info); return items; } });
  assert.deepEqual([r.kind, r.head, r.upstream, r.items], ['waiting', head, tip, items]);
  assert.deepEqual(calls, [{ head, tip, tree: tip, switching: true }]);
  const failed = await sync.syncManaged({ ...args, branch: 'dev', prepare: async () => { throw new Error('no git data'); } });
  assert.equal(failed.kind, 'error');
  assert.match(failed.message, /cannot check what the update would pause: no git data/);
  assert.equal(git(['rev-parse', 'HEAD'], clone), head);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');
  // what waits is not local work: without prepare, a sync that is asked for switches
  assert.equal((await sync.syncManaged({ ...args, branch: 'dev' })).kind, 'switched');
});

test('a file deleted in the clone while prepare looks at a switch stays deleted, and stops it', async (t) => {
  const f = await setup(t);
  const { args } = f;
  pushDev(f);
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
  const clone = args.managedRepo;
  const file = path.join(clone, 'p', 'skills', 's', 'SKILL.md');
  const r = await sync.syncManaged({ ...args, branch: 'dev', prepare: async () => { fs.rmSync(file); return []; } });
  assert.deepEqual([r.kind, r.reason], ['error', 'localChanges']);
  assert.equal(fs.existsSync(file), false);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');
});

test('local changes made while prepare looks at a switch are said before what waits', async (t) => {
  const f = await setup(t);
  const { args } = f;
  pushDev(f);
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
  const prepare = async () => {
    writeFile(args.managedRepo, 'notes.txt', 'mine\n');
    return [{ id: 'acme:p/mcp/lint' }];
  };
  const r = await sync.syncManaged({ ...args, branch: 'dev', prepare });
  assert.deepEqual([r.kind, r.reason], ['error', 'localChanges']);
});

test('a switch from a branch without a commit gives prepare an empty head', async (t) => {
  const f = await setup(t);
  const bare = fwd(path.join(f.root, 'empty.git'));
  fs.mkdirSync(bare);
  git(['init', '--bare', '-b', 'main'], bare);
  const args = { ...f.args, repoUrl: bare };
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
  git(['push', '-q', bare, 'main', 'main:dev'], f.work);
  const calls = [];
  const r = await sync.syncManaged({ ...args, branch: 'dev', prepare: async (info) => { calls.push(info.head); return []; } });
  assert.deepEqual([r.kind, calls], ['switched', ['']]);
});

test('prepare is not called on a conflict, and a branch switch installs when it returns nothing', async (t) => {
  const f = await setup(t);
  const { args } = f;
  pushDev(f);
  assert.equal((await sync.syncManaged(args)).kind, 'cloned');
  const calls = [];
  const prepare = async (info) => {
    calls.push(info);
    return [];
  };
  const r = await sync.syncManaged({ ...args, branch: 'dev', prepare });
  assert.equal(r.kind, 'switched');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].switching, true);
  // a conflict is found before prepare
  const clone = args.managedRepo;
  writeFile(clone, 'p/c.txt', 'local\n');
  git(['add', '-A'], clone);
  git([...IDENTITY, 'commit', '-m', 'local'], clone);
  pushDevFile(f, 'p/c.txt', 'team\n');
  calls.length = 0;
  const conflict = await sync.syncManaged({ ...args, branch: 'dev', prepare });
  assert.equal(conflict.kind, 'conflict');
  assert.equal(calls.length, 0);
});

test('recentlySynced accepts a waiting result', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  assert.equal(sync.recentlySynced({ kind: 'waiting', at: new Date(now - 60000).toISOString() }, 60 * 60000, now), true);
});

function pushDevFile(f, file, text) {
  git(['checkout', 'dev'], f.work);
  writeFile(f.work, file, text);
  git(['add', '-A'], f.work);
  git([...IDENTITY, 'commit', '-m', 'team c'], f.work);
  git(['push', 'origin', 'dev'], f.work);
  git(['checkout', 'main'], f.work);
}
