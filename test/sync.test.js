'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeGit } = require('../lib/git');
const sync = require('../lib/sync');
const { tmpDir, rmDir, writeFile, makePlugin, git, gitAvailable, commitAll, IDENTITY } = require('./helpers');

const fwd = (p) => p.replace(/\\/g, '/');

// git with an identity and without line-ending conversion, whatever the machine's configuration
const OPTS = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
function makeRun() {
  const run = makeGit('git');
  return (args, cwd, timeoutMs, opts) => run([...OPTS, ...args], cwd, timeoutMs, opts);
}

// origin.git (bare) + work clone with one commit pushed to main
function makeOrigin(root, name = 'origin') {
  const origin = path.join(root, `${name}.git`);
  const work = path.join(root, `${name}-work`);
  fs.mkdirSync(origin);
  git(['init', '--bare', '-b', 'main'], origin);
  fs.mkdirSync(work);
  git(['init', '-b', 'main'], work);
  writeFile(work, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: [{ name: 'p', source: './p' }] }));
  makePlugin(work, 'p', { skills: ['s'] });
  commitAll(work, 'initial');
  git(['remote', 'add', 'origin', fwd(origin)], work);
  git(['push', '-u', 'origin', 'main'], work);
  return { origin: fwd(origin), work };
}

function setup(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const store = path.join(root, 'store');
  const o = makeOrigin(root);
  const args = {
    run: makeRun(),
    managedRepo: path.join(store, '.cursor', 'plugins', 'repo'),
    repoUrl: o.origin,
    branch: '',
    lockFile: path.join(store, 'sync.lock'),
    stateFile: path.join(store, 'state.json'),
  };
  return { root, store, ...o, args };
}

function pushCommit(work, file, text, message) {
  writeFile(work, file, text);
  const sha = commitAll(work, message);
  git(['push', 'origin', 'main'], work);
  return sha;
}

test('sync lifecycle: clone, upToDate, updated, discard', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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

const refsOf = (clone, pattern) => git(['for-each-ref', '--format=%(refname:short)', pattern], clone);

// a marker inside .git: it survives only if the managed clone is switched in place, never deleted and cloned again
function addMarker(f) {
  const marker = path.join(f.args.managedRepo, '.git', 'team-marker');
  fs.writeFileSync(marker, 'x');
  return marker;
}

// a `dev` branch on origin with p/dev.txt
function pushDev(f) {
  git(['checkout', '-b', 'dev'], f.work);
  writeFile(f.work, 'p/dev.txt', 'dev');
  commitAll(f.work, 'dev commit');
  git(['push', 'origin', 'dev'], f.work);
  git(['checkout', 'main'], f.work);
}

test('sync switches in place when the url changes', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
  pushDev(f);
  await sync.syncManaged(f.args);
  git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], f.origin);
  const r = await sync.syncManaged({ ...f.args, branch: '' });
  assert.equal(r.kind, 'switched');
  assert.equal(r.branch, 'dev');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD'], f.args.managedRepo), 'dev');
});

test('a missing branch is an error that changes nothing', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
  await sync.syncManaged(f.args);
  git(['remote', 'remove', 'origin'], f.args.managedRepo);
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'error');
  assert.match(r.message, /cannot check the managed clone/);
  assert.ok(fs.existsSync(f.args.managedRepo));
});

test('a commit on a branch without upstream blocks the switch', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
  const r = await sync.syncManaged({ ...f.args, repoUrl: fwd(path.join(f.root, 'missing.git')) });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'notFound');
  assert.ok(!fs.existsSync(f.args.managedRepo));
  const parent = path.dirname(f.args.managedRepo);
  assert.deepEqual(fs.readdirSync(parent).filter((n) => n.startsWith('repo.tmp-')), []);
});

test('acquireLock / releaseLock', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  assert.equal(sync.acquireLock(lock), true);
  assert.equal(sync.acquireLock(lock), false);
  sync.releaseLock(lock);
  assert.equal(sync.acquireLock(lock), true);
});

const EIGHT = '1\n2\n3\n4\n5\n6\n7\n8\n';

// a synced clone whose origin also holds a.md, b.md and the eight-line f.md
async function setupFiles(t) {
  const f = setup(t);
  writeFile(f.work, 'a.md', 'a\n');
  writeFile(f.work, 'b.md', 'b\n');
  writeFile(f.work, 'f.md', EIGHT);
  commitAll(f.work, 'files');
  git(['push', 'origin', 'main'], f.work);
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'cloned');
  f.clone = f.args.managedRepo;
  git(['config', 'core.autocrlf', 'false'], f.clone);
  f.read = (rel) => fs.readFileSync(path.join(f.clone, rel), 'utf8');
  return f;
}

const stashes = (f) => git(['stash', 'list'], f.clone);
const lines = (n, text) => EIGHT.split('\n').map((l) => (l === String(n) ? text : l)).join('\n');

test('a local edit survives an update of other files', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'a.md', 'local\n');
  pushCommit(f.work, 'b.md', 'team\n', 'team b');
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'updated');
  assert.equal(r.kept, 1);
  assert.equal(f.read('a.md'), 'local\n');
  assert.equal(f.read('b.md'), 'team\n');
  assert.equal(stashes(f), '');
});

test('a local edit and a team edit of other lines of a file are both kept', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'f.md', lines(8, 'local8'));
  pushCommit(f.work, 'f.md', lines(1, 'team1'), 'team f');
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'updated');
  assert.equal(f.read('f.md'), lines(1, 'team1').replace('\n8\n', '\nlocal8\n'));
  assert.equal(stashes(f), '');
});

test('the same lines changed locally and by the team is a conflict that changes nothing', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  const head = git(['rev-parse', 'HEAD'], f.clone);
  writeFile(f.clone, 'f.md', lines(1, 'local1'));
  pushCommit(f.work, 'f.md', lines(1, 'team1'), 'team f');
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'conflict');
  assert.deepEqual(r.files, ['f.md']);
  assert.equal(r.behind, 1);
  assert.equal(r.head, head);
  assert.equal(r.upstream, git(['rev-parse', 'HEAD'], f.work));
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(f.read('f.md'), lines(1, 'local1'));
  assert.equal(stashes(f), '');
});

test('a local commit is rebased on the team commits', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'a.md', 'local\n');
  git(['add', '-A'], f.clone);
  git([...IDENTITY, 'commit', '-m', 'local'], f.clone);
  pushCommit(f.work, 'b.md', 'team\n', 'team b');
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'updated');
  assert.equal(r.kept, 1);
  assert.equal(git(['rev-list', '--count', '@{u}..HEAD'], f.clone), '1');
  assert.equal(f.read('b.md'), 'team\n');
});

test('a local commit on the same lines as the team is a conflict', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'f.md', lines(1, 'local1'));
  git(['add', '-A'], f.clone);
  git([...IDENTITY, 'commit', '-m', 'local'], f.clone);
  const head = git(['rev-parse', 'HEAD'], f.clone);
  pushCommit(f.work, 'f.md', lines(1, 'team1'), 'team f');
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'conflict');
  assert.deepEqual(r.files, ['f.md']);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.ok(!fs.existsSync(path.join(f.clone, '.git', 'rebase-merge')));
});

test('an untracked local file that the team also adds is a conflict', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'skills/new/SKILL.md', 'local\n');
  pushCommit(f.work, 'skills/new/SKILL.md', 'team\n', 'team adds it');
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'conflict');
  assert.deepEqual(r.files, ['skills/new/SKILL.md']);
  assert.equal(f.read('skills/new/SKILL.md'), 'local\n');
});

test('an untracked conflict preserves a leading space in the first diff path', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  const file = ' leading.md';
  writeFile(f.clone, file, 'local\n');
  pushCommit(f.work, file, 'team\n', 'team adds it');
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'conflict');
  assert.deepEqual(r.files, [file]);
  assert.equal(f.read(file), 'local\n');
});

test('sync stops before rebasing when the upstream path diff fails', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  const head = git(['rev-parse', 'HEAD'], f.clone);
  writeFile(f.clone, 'untracked.md', 'local\n');
  pushCommit(f.work, 'b.md', 'team\n', 'team updates b');
  const run = (args, ...rest) => {
    if (args[0] === 'diff' && args.includes('HEAD...@{u}')) {
      return { code: 128, stdout: '', stderr: 'cannot read upstream tree' };
    }
    return f.args.run(args, ...rest);
  };

  const r = await sync.syncManaged({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.match(r.message, /git diff failed: cannot read upstream tree/);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(f.read('untracked.md'), 'local\n');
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

test('localChanges lists modified, untracked and deleted files and the unpushed commits', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'a.md', 'local\n');
  writeFile(f.clone, 'new/dir/x.md', 'x\n');
  fs.rmSync(path.join(f.clone, 'b.md'));
  let c = await sync.localChanges({ run: f.args.run, repo: f.clone });
  assert.equal(c.ahead, 0);
  const byPath = Object.fromEntries(c.files.map((x) => [x.path, x.status]));
  assert.deepEqual(byPath, { 'a.md': 'modified', 'b.md': 'deleted', 'new/dir/x.md': 'untracked' });
  git(['add', '-A'], f.clone);
  git([...IDENTITY, 'commit', '-m', 'local'], f.clone);
  c = await sync.localChanges({ run: f.args.run, repo: f.clone });
  assert.deepEqual(c, { files: [], ahead: 1 });
});

const MIN2_AGO = () => new Date(Date.now() - 2 * 60 * 1000);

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

test('a stale index.lock no longer blocks the sync', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  pushCommit(f.work, 'a.txt', 'a', 'team');
  fs.writeFileSync(path.join(f.clone, 'p', 'skills', 's', 'SKILL.md'), 'local edit');
  const lock = path.join(f.clone, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  fs.utimesSync(lock, MIN2_AGO(), MIN2_AGO());
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'updated');
  assert.ok(!fs.existsSync(lock));
});

test('leftover temporary clones are removed', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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

test('withLock', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'sub', 'x.lock');

  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, 'other');
  let called = false;
  assert.deepEqual(await sync.withLock({ lockFile }, () => { called = true; }), { kind: 'busy' });
  assert.equal(called, false);
  fs.rmSync(lockFile);

  assert.equal(await sync.withLock({ lockFile }, async () => 42), 42);
  assert.ok(!fs.existsSync(lockFile));

  await assert.rejects(
    sync.withLock({ lockFile }, async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.ok(!fs.existsSync(lockFile));

  // the heartbeat keeps a long operation from being taken for a stale lock
  await sync.withLock({ lockFile, heartbeatMs: 20 }, async () => {
    const hourAgo = new Date(Date.now() - 3600 * 1000);
    fs.utimesSync(lockFile, hourAgo, hourAgo);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(Date.now() - fs.statSync(lockFile).mtimeMs < 5000);
  });
});

test('withLockSync', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'x.lock');
  fs.writeFileSync(lockFile, 'other');
  assert.deepEqual(sync.withLockSync(lockFile, () => 1), { kind: 'busy' });
  fs.rmSync(lockFile);
  assert.deepEqual(sync.withLockSync(lockFile, () => 7), { kind: 'done', value: 7 });
  assert.ok(!fs.existsSync(lockFile));
  assert.throws(
    () =>
      sync.withLockSync(lockFile, () => {
        throw new Error('boom');
      }),
    /boom/,
  );
  assert.ok(!fs.existsSync(lockFile));
});

test('discard is busy while the lock is held', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'a.md', 'local\n');
  fs.writeFileSync(f.args.lockFile, 'other');
  const d = await sync.discardLocalChanges({ run: f.args.run, managedRepo: f.clone, lockFile: f.args.lockFile });
  assert.equal(d.ok, false);
  assert.equal(d.busy, true);
  assert.equal(typeof d.message, 'string');
  assert.equal(f.read('a.md'), 'local\n');
});

// run that answers `git version` with `text` (the real run for everything else)
function withGitVersion(run, text) {
  return (args, cwd, timeoutMs, opts) =>
    args[args.length - 1] === 'version' ? Promise.resolve({ code: 0, stdout: text, stderr: '' }) : run(args, cwd, timeoutMs, opts);
}

test('a new team commit changes the conflict upstream', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'f.md', lines(1, 'local1'));
  pushCommit(f.work, 'f.md', lines(1, 'team1'), 'team f');
  const first = await sync.syncManaged(f.args);
  assert.equal(first.kind, 'conflict');
  pushCommit(f.work, 'other.md', 'x\n', 'team other');
  const second = await sync.syncManaged(f.args);
  assert.equal(second.kind, 'conflict');
  assert.equal(second.head, first.head);
  assert.notEqual(second.upstream, first.upstream);
  assert.equal(second.upstream, git(['rev-parse', 'HEAD'], f.work));
});

test('gitVersionOf', () => {
  assert.deepEqual(sync.gitVersionOf('git version 2.47.0.windows.1'), [2, 47, 0]);
  assert.deepEqual(sync.gitVersionOf('git version 2.38'), [2, 38, 0]);
  assert.deepEqual(sync.gitVersionOf('git version 1.9.5'), [1, 9, 5]);
  assert.equal(sync.gitVersionOf('nope'), null);
});

test('an old git is reported before an update', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  const head = git(['rev-parse', 'HEAD'], f.clone);
  pushCommit(f.work, 'other.md', 'x\n', 'team other');
  const old = await sync.syncManaged({ ...f.args, run: withGitVersion(f.args.run, 'git version 2.37.1') });
  assert.equal(old.kind, 'error');
  assert.match(old.message, /git 2\.38 or later/);
  assert.match(old.message, /2\.37\.1/);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  const ok = await sync.syncManaged({ ...f.args, run: withGitVersion(f.args.run, 'git version 2.38.0') });
  assert.equal(ok.kind, 'updated');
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

test('a vanished lock is tried again, never deleted', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  fs.writeFileSync(lock, 'third window');
  const real = fs.statSync;
  let thrown = false;
  fs.statSync = (p, ...rest) => {
    if (!thrown && path.resolve(String(p)) === path.resolve(lock)) {
      thrown = true;
      const err = new Error('ENOENT: no such file or directory');
      err.code = 'ENOENT';
      throw err;
    }
    return real(p, ...rest);
  };
  try {
    assert.equal(sync.acquireLock(lock), false);
  } finally {
    fs.statSync = real;
  }
  assert.ok(thrown);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'third window');
});

test('an interrupted url switch is completed by the next sync', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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

test('a missing branch at the first clone is reported', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
  assert.equal((await sync.syncManaged(f.args)).defaultBranch, 'main');
  const r = await sync.syncManaged({ ...f.args, repoUrl: 'http://127.0.0.1:1/team.git' });
  assert.equal(r.kind, 'offline');
  assert.equal(r.defaultBranch, 'main');
  assert.equal(JSON.parse(fs.readFileSync(f.args.stateFile, 'utf8')).defaultBranch, 'main');
});

// The clone follows `wip` and has pushed a commit to it; the server then squash-merged `wip` into `main` and deleted
// it, and the clone pruned its remote-tracking branch: the pushed commit is in no remote branch.
async function wipMergedAndDeleted(t) {
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
  assert.equal((await sync.syncManaged(f.args)).kind, 'cloned');
  writeFile(f.args.managedRepo, 'new-skill/SKILL.md', 'a');
  writeFile(f.args.managedRepo, 'new-skill/notes.md', 'b');
  assert.deepEqual(await sync.blockingChanges({ run: f.args.run, repo: f.args.managedRepo }), { files: 2, unpushed: 0 });
});

test('a missing branch before the first clone creates no clone and still records the default branch', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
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
  const f = setup(t);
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

test('changedPaths lists what a push carries, once each and sorted', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = await setupFiles(t);
  writeFile(f.clone, 'a.md', 'local\n');
  writeFile(f.clone, 'new/dir/x.md', 'x\n');
  git(['mv', 'b.md', 'moved.md'], f.clone);
  assert.deepEqual(await sync.changedPaths({ run: f.args.run, repo: f.clone }), ['a.md', 'b.md', 'moved.md', 'new/dir/x.md']);
  git(['add', '-A'], f.clone);
  git([...IDENTITY, 'commit', '-m', 'local'], f.clone);
  writeFile(f.clone, 'a.md', 'again\n');
  writeFile(f.clone, 'untracked.md', 'u\n');
  // the committed rename lists both paths (--no-renames): the push carries the deletion of the old one too
  assert.deepEqual(await sync.changedPaths({ run: f.args.run, repo: f.clone }), [
    'a.md',
    'b.md',
    'moved.md',
    'new/dir/x.md',
    'untracked.md',
  ]);
  git(['branch', '--unset-upstream'], f.clone);
  assert.deepEqual(await sync.changedPaths({ run: f.args.run, repo: f.clone }), ['a.md', 'untracked.md']);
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

// The removeTree tests clean up with the real fs functions, captured before any mock, and without removeTree: a broken
// removeTree must neither consume a mocked failure in the cleanup nor leave a tree nobody can enter.
const realRmSync = fs.rmSync;
const realChmodSync = fs.chmodSync;
function forceRemove(dir) {
  const open = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      return;
    }
    realChmodSync(p, st.isDirectory() ? 0o700 : 0o600);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) {
        open(path.join(p, name));
      }
    }
  };
  open(dir);
  realRmSync(dir, { recursive: true, force: true });
}

// POSIX: a folder without write permission makes the first rmSync fail, so removeTree takes its fallback, which must
// add write permission without dropping the folders' execute bit (or nothing inside can be reached). Root removes
// read-only folders at the first try, so the fallback would never run.
const posixNotRoot = process.platform !== 'win32' && process.getuid?.() !== 0;
test('removeTree removes a tree whose folders are read-only', { skip: !posixNotRoot }, (t) => {
  const root = tmpDir();
  t.after(() => forceRemove(root));
  const tree = path.join(root, 'tree');
  writeFile(tree, 'a/b/file.txt', 'x');
  fs.chmodSync(path.join(tree, 'a', 'b'), 0o555);
  fs.chmodSync(path.join(tree, 'a'), 0o555);
  sync.removeTree(tree);
  assert.equal(fs.existsSync(tree), false);
});

// Makes the next fs.rmSync fail with EPERM, as git's read-only files make it fail on Windows, so removeTree takes its
// fallback on every platform. Returns the number of rmSync calls so far.
function failFirstRmSync(t) {
  let calls = 0;
  t.mock.method(fs, 'rmSync', (target, options) => {
    calls++;
    if (calls === 1) {
      throw Object.assign(new Error('mocked removal failure'), { code: 'EPERM' });
    }
    return realRmSync(target, options);
  });
  return () => calls;
}

test('removeTree removes read-only files when the first removal fails', (t) => {
  const root = tmpDir();
  t.after(() => forceRemove(root));
  const tree = path.join(root, 'tree');
  fs.chmodSync(writeFile(tree, 'a/b/file.txt', 'x'), 0o444);
  fs.chmodSync(writeFile(tree, 'top.txt', 'y'), 0o444);
  const rmCalls = failFirstRmSync(t);
  const folderModes = {};
  t.mock.method(fs, 'chmodSync', (target, mode) => {
    if (fs.lstatSync(target).isDirectory()) {
      folderModes[fwd(path.relative(tree, target)) || '.'] = mode;
    }
    return realChmodSync(target, mode);
  });
  sync.removeTree(tree);
  t.mock.restoreAll();
  assert.equal(rmCalls(), 2);
  assert.equal(fs.existsSync(tree), false);
  assert.deepEqual(Object.keys(folderModes).sort(), ['.', 'a', 'a/b']);
  // POSIX: a folder without its owner's execute bit can't be entered, so nothing inside could be removed (Windows has
  // no such bit). Only the owner's bit: a umask such as 077 creates the folders without the others.
  if (process.platform !== 'win32') {
    for (const [folder, mode] of Object.entries(folderModes)) {
      assert.equal(mode & 0o100, 0o100, `${folder} lost its execute bit: ${mode.toString(8)}`);
    }
  }
});

// The fallback never follows a link: a read-only file the tree links to stays read-only (on Linux and macOS a chmod
// of the link changes its target; on Windows it doesn't, so there the test only checks the target is left intact).
test('removeTree leaves the target of a link alone', (t) => {
  const root = tmpDir();
  t.after(() => forceRemove(root));
  const outside = writeFile(root, 'outside.txt', 'keep');
  fs.chmodSync(outside, 0o444);
  const before = fs.statSync(outside).mode;
  const tree = path.join(root, 'tree');
  writeFile(tree, 'a/file.txt', 'x');
  try {
    fs.symlinkSync(outside, path.join(tree, 'a', 'link'), 'file');
  } catch (err) {
    if (err.code === 'EPERM') {
      return t.skip('creating a file symlink needs a permission this account lacks');
    }
    throw err;
  }
  const rmCalls = failFirstRmSync(t);
  sync.removeTree(tree);
  t.mock.restoreAll();
  assert.equal(rmCalls(), 2);
  assert.equal(fs.existsSync(tree), false);
  assert.equal(fs.statSync(outside).mode, before);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
});

// The credentials of a URL never reach the log, a returned message or the state file.
const SECRET_URL = 'https://user:secret@127.0.0.1:9/team.git';
// the wording of an older git, which repeats the URL with its user info
const SECRET_STDERR = `fatal: unable to access '${SECRET_URL}/': Could not connect to server`;

// A `run` that answers by the git command; `answers` maps a command name to { code, stdout, stderr } (default: code 0).
function fakeRun(answers) {
  return (args) => {
    const name = args.find((a) => Object.hasOwn(answers, a));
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
    remote: { stdout: SECRET_URL },
    'ls-remote': { stdout: 'ref: refs/heads/main\tHEAD\nabc\tHEAD\nabc\trefs/heads/main' },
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
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
    run: fakeRun({ reset: { code: 128, stderr: SECRET_STDERR } }),
    managedRepo: root,
    lockFile: path.join(root, 'sync.lock'),
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /git reset failed/);
  assert.ok(!r.message.includes('secret'), r.message);
});

const LOCAL_HOST = os.hostname().replace(/\s+/g, '_') || 'local';

function deadPid() {
  const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  assert.equal(child.status, 0);
  assert.ok(child.pid > 0);
  return child.pid;
}

function writeDeadLock(file, ageMs = 20 * 60 * 1000, pid = deadPid()) {
  const when = new Date(Date.now() - ageMs);
  fs.writeFileSync(file, `${pid} ${when.toISOString()} deadbeef01234567 ${LOCAL_HOST}`);
  fs.utimesSync(file, when, when);
}

function lockFingerprint(file) {
  const st = fs.statSync(file, { bigint: true });
  const content = fs.readFileSync(file, 'utf8');
  return crypto
    .createHash('sha1')
    .update(`${st.dev}:${st.ino}:${st.mtimeNs}:${st.size}:${content}`)
    .digest('hex')
    .slice(0, 16);
}

function leftoverLockFiles(root, baseName = 'x.lock') {
  return fs.readdirSync(root).filter((n) => n.startsWith(`${baseName}.recover-`) || n.startsWith(`${baseName}.tmp-`));
}

test('acquireLock treats empty, malformed, foreign-host, and live-owner locks as busy even when old', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const old = new Date(Date.now() - 60 * 60 * 1000);
  const exited = deadPid();
  const cases = [
    ['empty', ''],
    ['malformed', 'stale-owner'],
    ['malformed-timestamp', `${exited} incomplete`],
    ['truncated-token', `${exited} ${old.toISOString()} deadbeef ${LOCAL_HOST}`],
    ['three-fields', `${exited} ${old.toISOString()} deadbeef01234567`],
    ['foreign-host', `${exited} ${old.toISOString()} deadbeef01234567 other-host.invalid`],
    ['live-owner', `${process.pid} ${old.toISOString()} deadbeef01234567 ${LOCAL_HOST}`],
  ];
  for (const [name, content] of cases) {
    const lock = path.join(root, `${name}.lock`);
    fs.writeFileSync(lock, content);
    fs.utimesSync(lock, old, old);
    assert.equal(sync.acquireLock(lock), false, name);
    assert.equal(fs.readFileSync(lock, 'utf8'), content, name);
    assert.deepEqual(leftoverLockFiles(root, `${name}.lock`), [], name);
  }

  // A valid legacy 2-token lock (<pid> <iso>) whose local owner exited is reclaimed.
  const legacy = path.join(root, 'legacy.lock');
  fs.writeFileSync(legacy, `${exited} ${old.toISOString()}`);
  fs.utimesSync(legacy, old, old);
  assert.equal(sync.acquireLock(legacy), true);
  assert.ok(fs.readFileSync(legacy, 'utf8').startsWith(`${process.pid} `));
  sync.releaseLock(legacy);
});

test('writeLockFile loops on short writes and cleans up temp file on write failure', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');

  const realWriteSync = fs.writeSync;
  let chunks = 0;
  t.mock.method(fs, 'writeSync', (fd, buf, offset, length) => {
    chunks++;
    return realWriteSync(fd, buf, offset, Math.min(length, 5));
  });

  let seenContent = '';
  const res = sync.withLockSync(lock, () => {
    seenContent = fs.readFileSync(lock, 'utf8');
    return 'ok';
  });
  t.mock.restoreAll();
  assert.deepEqual(res, { kind: 'done', value: 'ok' });
  assert.ok(chunks > 1, `expected multiple short writes, got ${chunks}`);
  assert.match(seenContent, new RegExp(`^${process.pid} \\d{4}-\\d{2}-\\d{2}T.* [0-9a-f]{16} `));
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(leftoverLockFiles(root), []);

  // A write failure cleans up the temp file and leaves no lock file behind.
  t.mock.method(fs, 'writeSync', () => {
    throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
  });
  assert.throws(() => sync.acquireLock(lock), { code: 'ENOSPC' });
  t.mock.restoreAll();
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock loses cleanly when a creator pauses before linkSync publication and another worker wins', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');

  const realLinkSync = fs.linkSync;
  let injected = false;
  t.mock.method(fs, 'linkSync', (src, dst) => {
    if (!injected && dst === lock) {
      injected = true;
      fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()} winner ${LOCAL_HOST}`);
    }
    return realLinkSync(src, dst);
  });

  assert.equal(sync.acquireLock(lock), false);
  assert.ok(injected);
  assert.match(fs.readFileSync(lock, 'utf8'), /winner/);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock does not delete a fresh lock that replaced a stale lock before recovery', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  writeDeadLock(lock);

  const realStatSync = fs.statSync;
  let injected = false;
  t.mock.method(fs, 'statSync', (p, opts) => {
    const st = realStatSync(p, opts);
    if (!injected && p === lock) {
      injected = true;
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()} caller-a-fresh ${LOCAL_HOST}`);
    }
    return st;
  });

  assert.equal(sync.acquireLock(lock), false);
  assert.match(fs.readFileSync(lock, 'utf8'), /caller-a-fresh/);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock does not overwrite a fresh lock created in the mid-recovery gap', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  writeDeadLock(lock);

  const realUnlinkSync = fs.unlinkSync;
  let injected = false;
  t.mock.method(fs, 'unlinkSync', (p) => {
    realUnlinkSync(p);
    if (!injected && p === lock) {
      injected = true;
      fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()} caller-c-fresh ${LOCAL_HOST}`);
    }
  });

  assert.equal(sync.acquireLock(lock), false);
  assert.match(fs.readFileSync(lock, 'utf8'), /caller-c-fresh/);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock does not let Worker B take over when Worker A pauses after its final check before unlinkSync', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  const paused = path.join(root, 'paused');
  const resume = path.join(root, 'resume');
  writeDeadLock(lock);
  const id = lockFingerprint(lock);
  const claim0 = `${lock}.recover-${id}-0`;

  const syncPath = path.resolve(__dirname, '..', 'lib', 'sync.js');
  const workerScript = `
    const fs = require('fs');
    const sync = require(${JSON.stringify(syncPath)});
    const lock = ${JSON.stringify(lock)};
    const paused = ${JSON.stringify(paused)};
    const resume = ${JSON.stringify(resume)};
    const realUnlink = fs.unlinkSync;
    const waitBuf = new Int32Array(new SharedArrayBuffer(4));
    let pausedOnce = false;
    fs.unlinkSync = (p) => {
      if (!pausedOnce && p === lock) {
        pausedOnce = true;
        fs.writeFileSync(paused, String(process.pid));
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(resume) && Date.now() < deadline) {
          Atomics.wait(waitBuf, 0, 0, 10);
        }
      }
      return realUnlink(p);
    };
    const got = sync.acquireLock(lock);
    process.stdout.write(got ? 'ACQUIRED\\n' : 'BUSY\\n');
  `;

  const workerA = spawn(process.execPath, ['-e', workerScript], { stdio: ['ignore', 'pipe', 'pipe'] });
  let outA = '';
  let errA = '';
  workerA.stdout.on('data', (d) => {
    outA += d.toString();
  });
  workerA.stderr.on('data', (d) => {
    errA += d.toString();
  });
  const doneA = new Promise((resolve, reject) => {
    workerA.on('error', reject);
    workerA.on('close', (code) => resolve({ code, out: outA, err: errA }));
  });

  try {
    // Wait until Worker A has passed its final recheck and paused right before unlinkSync(lock).
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(paused) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(fs.existsSync(paused), `Worker A did not reach pause point (${errA})`);
    assert.ok(fs.existsSync(claim0), 'Worker A should hold claim-0');

    // Backdate Worker A's claim past staleMs: Worker B must still back off because Worker A's PID is alive.
    const old = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(claim0, old, old);
    assert.equal(sync.acquireLock(lock), false);
    assert.equal(fs.existsSync(`${lock}.recover-${id}-1`), false);
  } finally {
    fs.writeFileSync(resume, 'go');
  }

  const resA = await doneA;
  assert.equal(resA.code, 0, resA.err);
  assert.equal(resA.err, '');
  assert.equal(resA.out.trim(), 'ACQUIRED');
  assert.ok(fs.readFileSync(lock, 'utf8').startsWith(`${workerA.pid} `));
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('concurrent workers racing on a dead lock and dead claim-0 advance to claim-1 with at most one winner', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  const active = path.join(root, 'active');
  writeDeadLock(lock);
  const id = lockFingerprint(lock);
  const claim0 = `${lock}.recover-${id}-0`;
  writeDeadLock(claim0);

  const syncPath = path.resolve(__dirname, '..', 'lib', 'sync.js');
  const script = `
    const fs = require('fs');
    const sync = require(${JSON.stringify(syncPath)});
    const lock = ${JSON.stringify(lock)};
    const active = ${JSON.stringify(active)};
    if (sync.acquireLock(lock)) {
      const fd = fs.openSync(active, 'wx');
      fs.closeSync(fd);
      setTimeout(() => {
        fs.unlinkSync(active);
        sync.releaseLock(lock);
        process.stdout.write('ACQUIRED\\n');
      }, 80);
    }
  `;

  const runChild = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => {
        out += d.toString();
      });
      child.stderr.on('data', (d) => {
        err += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, err }));
    });

  const results = await Promise.all(Array.from({ length: 4 }, runChild));
  for (const r of results) {
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, '');
  }
  const acquired = results.filter((r) => r.out.includes('ACQUIRED')).length;
  assert.ok(acquired >= 1, `expected at least 1 acquisition, got ${acquired}`);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('multi-process stale-lock race allows at most one concurrent holder', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  const active = path.join(root, 'active');
  writeDeadLock(lock);

  const syncPath = path.resolve(__dirname, '..', 'lib', 'sync.js');
  const script = `
    const fs = require('fs');
    const sync = require(${JSON.stringify(syncPath)});
    const lock = ${JSON.stringify(lock)};
    const active = ${JSON.stringify(active)};
    if (sync.acquireLock(lock)) {
      const fd = fs.openSync(active, 'wx');
      fs.closeSync(fd);
      setTimeout(() => {
        fs.unlinkSync(active);
        sync.releaseLock(lock);
        process.stdout.write('ACQUIRED\\n');
      }, 80);
    }
  `;

  const runChild = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => {
        out += d.toString();
      });
      child.stderr.on('data', (d) => {
        err += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, err }));
    });

  const results = await Promise.all(Array.from({ length: 6 }, runChild));
  for (const r of results) {
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, '');
  }
  const acquired = results.filter((r) => r.out.includes('ACQUIRED')).length;
  assert.ok(acquired >= 1, `expected at least 1 acquisition, got ${acquired}`);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('withLock heartbeat and release do not touch a lock owned by someone else', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'x.lock');
  const backdated = new Date(Date.now() - 60 * 60 * 1000);

  await sync.withLock({ lockFile, heartbeatMs: 20 }, async () => {
    fs.writeFileSync(lockFile, 'other-owner');
    fs.utimesSync(lockFile, backdated, backdated);
    await new Promise((resolve) => setTimeout(resolve, 80));
  });

  assert.equal(fs.existsSync(lockFile), true);
  assert.equal(fs.readFileSync(lockFile, 'utf8'), 'other-owner');
  assert.ok(Math.abs(fs.statSync(lockFile).mtimeMs - backdated.getTime()) < 2000);
});

test('post-rebase git diff -z preserves leading spaces and reports non-zero exit', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const f = setup(t);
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
