'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../lib/sync');
const { writeFile, git, gitAvailable, commitAll, IDENTITY, copyFixture } = require('./helpers');
const { makeOrigin, setupOf, pushCommit, MIN2_AGO } = require('./sync-helpers');

const EIGHT = '1\n2\n3\n4\n5\n6\n7\n8\n';

// a synced clone whose origin also holds a.md, b.md and the eight-line f.md
async function buildFiles(root) {
  makeOrigin(root);
  const f = setupOf(root);
  writeFile(f.work, 'a.md', 'a\n');
  writeFile(f.work, 'b.md', 'b\n');
  writeFile(f.work, 'f.md', EIGHT);
  commitAll(f.work, 'files');
  git(['push', 'origin', 'main'], f.work);
  const r = await sync.syncManaged(f.args);
  assert.equal(r.kind, 'cloned');
  git(['config', 'core.autocrlf', 'false'], f.args.managedRepo);
}

async function setupFiles(t) {
  const f = setupOf(await copyFixture(t, 'files', buildFiles));
  f.clone = f.args.managedRepo;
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
