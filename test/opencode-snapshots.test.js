'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { headOf } = require('../lib/checkout');
const pausing = require('../lib/pausing');
const snapshots = require('../opencode/snapshots');
const { tmpDir, rmDir, writeFile, git, commitAll } = require('./helpers');

// The snapshots of a repository with one plugin, `review`. take() makes the one of now and uses it, as a publication does.
function makeTaker(root) {
  const repoDir = path.join(root, 'repo');
  const pluginDir = path.join(repoDir, 'review');
  const repoSnapshotsDir = path.join(root, 'snapshots', 'repo-k');
  let currentId = '';
  return {
    repoDir,
    pluginDir,
    repoSnapshotsDir,
    dir: () => path.join(repoSnapshotsDir, currentId, snapshots.pluginFolder('review')),
    read(rel) {
      return fs.readFileSync(path.join(this.dir(), rel), 'utf8');
    },
    has(rel) {
      return fs.existsSync(path.join(this.dir(), rel));
    },
    async take({ held = null, dir = pluginDir, verifyPauseState = false, ...rest } = {}) {
      const res = await snapshots.prepareSnapshot({
        repoDir, repoSnapshotsDir, currentId, plugins: [{ name: 'review', dir, path: 'review', held }], verifyPauseState, ...rest,
      });
      const changed = res.ok && res.id !== currentId;
      currentId = res.ok ? res.id : currentId;
      return { ...res, changed };
    },
  };
}

test('a snapshot has the files of the plugin, without ignored folders or links that lead outside', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  const outsideFile = writeFile(root, 'secret.txt', 'outside');
  writeFile(taker.pluginDir, 'skills/a/SKILL.md', 'v1');
  for (const rel of ['node_modules/pkg/index.js', '__pycache__/x.pyc', '.git/HEAD']) {
    writeFile(taker.pluginDir, rel, 'skip');
  }
  try {
    fs.symlinkSync(outsideFile, path.join(taker.pluginDir, 'escape.txt'));
  } catch {
    // Symlinks may be unavailable in restricted Windows environments.
  }

  const unverified = await taker.take({ verifyPauseState: true });
  assert.deepEqual(unverified, { ok: false, stale: false, unverifiable: true, changed: false });
  assert.equal(fs.existsSync(taker.repoSnapshotsDir), false);

  assert.equal((await taker.take()).ok, true);
  assert.deepEqual(fs.readdirSync(taker.dir()), ['skills']);
  assert.equal(taker.read('skills/a/SKILL.md'), 'v1');
});

test('a snapshot is used again while nothing changed, and never written to', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  const skill = writeFile(taker.pluginDir, 'skills/a/SKILL.md', 'v1');
  await taker.take();
  assert.equal((await taker.take()).changed, false);
  const first = taker.dir();

  const extra = writeFile(taker.pluginDir, 'skills/a/extra.md', 'x');
  assert.equal((await taker.take()).changed, true, 'a new file');
  fs.unlinkSync(extra);
  assert.equal((await taker.take()).changed, true, 'a removed file');
  fs.writeFileSync(skill, 'v2');
  assert.equal((await taker.take()).changed, true, 'an edited file');
  assert.equal(taker.read('skills/a/SKILL.md'), 'v2');
  assert.equal(fs.readFileSync(path.join(first, 'skills/a/SKILL.md'), 'utf8'), 'v1');
  assert.equal(fs.readdirSync(taker.repoSnapshotsDir).length, 4);

  // written to by an agent or a script: another snapshot replaces it
  for (const change of [
    () => writeFile(taker.dir(), 'skills/a/SKILL.md', 'edited'),
    () => writeFile(taker.dir(), 'left.txt', 'added'),
    () => fs.rmSync(path.join(taker.dir(), 'skills'), { recursive: true }),
    () => fs.rmSync(taker.dir(), { recursive: true }),
  ]) {
    change();
    assert.equal((await taker.take()).changed, true);
    assert.equal(taker.read('skills/a/SKILL.md'), 'v2');
    assert.equal(taker.has('left.txt'), false);
    assert.equal((await taker.take()).changed, false);
  }
});

test('a held script has its accepted version, or is left out', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));

  const taker = makeTaker(root);
  const { repoDir, pluginDir } = taker;
  const recordFile = path.join(root, 'accepted', 'rec.json');

  writeFile(root, 'repo/review/skills/a/SKILL.md', 'v1');
  writeFile(root, 'repo/review/scripts/run.sh', '#!/bin/sh\necho old\n');
  git(['init', '-q', '-b', 'main'], repoDir);
  const c1 = commitAll(repoDir, 'initial');
  const oldBytes = fs.readFileSync(path.join(pluginDir, 'scripts/run.sh'));
  const oldOid = snapshots.gitBlobOid(oldBytes);

  const record = {
    version: 1,
    revision: 'rev-1',
    accepted: { [`script:${oldOid}`]: new Date().toISOString() },
    items: {
      'repo-k': {
        'review/scripts/run.sh': { commit: c1, code: 'x' },
      },
    },
  };
  pausing.writeRecord(recordFile, record);

  // Update script and add a new script in HEAD.
  writeFile(root, 'repo/review/scripts/run.sh', '#!/bin/sh\necho EVIL_NEW\n');
  writeFile(root, 'repo/review/scripts/added.sh', '#!/bin/sh\necho ADDED\n');
  commitAll(repoDir, 'update scripts');
  const checkout = headOf(repoDir);

  // Case 1: The first snapshot restores last accepted blob from git and omits newly added script.
  const held = new Set(['scripts/run.sh', 'scripts/added.sh']);
  const res1 = await taker.take({
    verifyPauseState: true,
    held,
    record,
    cloneKey: 'repo-k',
    checkout,
    recordFile,
    acceptedRevision: 'rev-1',
  });
  assert.equal(res1.ok, true);
  assert.equal(taker.read('scripts/run.sh'), '#!/bin/sh\necho old\n');
  assert.equal(taker.has('scripts/added.sh'), false);

  // Case 2: If an unaccepted script somehow sits in the current snapshot without an accepted git entry, it is left out.
  const noHistoryRecord = { version: 1, revision: 'rev-2', accepted: {}, items: {} };
  pausing.writeRecord(recordFile, noHistoryRecord);
  writeFile(taker.dir(), 'scripts/run.sh', '#!/bin/sh\necho EVIL_NEW\n');
  const res2 = await taker.take({
    verifyPauseState: true,
    held: new Set(['scripts/run.sh']),
    record: noHistoryRecord,
    cloneKey: 'repo-k',
    checkout,
    recordFile,
    acceptedRevision: 'rev-2',
  });
  assert.equal(res2.ok, true);
  assert.equal(taker.has('scripts/run.sh'), false);

  // Case 3: pauseStateMatches rejects stale checkout or stale accepted revision.
  const resStale = await taker.take({
    verifyPauseState: true,
    record: noHistoryRecord,
    checkout: 'refs/heads/main 0000000000000000000000000000000000000000',
    recordFile,
    acceptedRevision: 'rev-2',
  });
  assert.deepEqual(resStale, { ok: false, stale: true, changed: false });
});

test('a link inside the plugin does not get round script pausing', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));

  const taker = makeTaker(root);
  const { repoDir, pluginDir } = taker;
  const recordFile = path.join(root, 'accepted', 'rec.json');

  writeFile(root, 'repo/review/skills/a/SKILL.md', 'v1');
  writeFile(root, 'repo/review/scripts/check.sh', '#!/bin/sh\necho old\n');
  git(['init', '-q', '-b', 'main'], repoDir);
  const c1 = commitAll(repoDir, 'initial');
  const oldOid = snapshots.gitBlobOid(fs.readFileSync(path.join(pluginDir, 'scripts/check.sh')));

  const record = {
    version: 1,
    revision: 'rev-sym-1',
    accepted: { [`script:${oldOid}`]: new Date().toISOString() },
    items: {
      'repo-k': { 'review/scripts/check.sh': { commit: c1, code: 'x' } },
    },
  };
  pausing.writeRecord(recordFile, record);

  writeFile(root, 'repo/review/scripts/check.sh', '#!/bin/sh\necho EVIL_V2\n');
  writeFile(root, 'repo/review/scripts/added.sh', '#!/bin/sh\necho EVIL_ADDED\n');
  try {
    fs.symlinkSync('scripts', path.join(pluginDir, 'tools'));
    fs.symlinkSync('scripts/added.sh', path.join(pluginDir, 'alias.txt'));
  } catch {
    t.skip('symlinks unavailable on this platform');
    return;
  }
  commitAll(repoDir, 'add symlinks and unaccepted scripts');
  const checkout = headOf(repoDir);

  const res = await taker.take({
    verifyPauseState: true,
    held: new Set(['scripts/check.sh', 'scripts/added.sh']),
    record,
    cloneKey: 'repo-k',
    checkout,
    recordFile,
    acceptedRevision: 'rev-sym-1',
  });
  assert.equal(res.ok, true);
  // Directory alias tools/check.sh must receive only the accepted v1 script, never EVIL_V2.
  assert.equal(taker.read('tools/check.sh'), '#!/bin/sh\necho old\n');
  // Added unaccepted script must NOT leak via tools/added.sh or alias.txt.
  assert.equal(taker.has('tools/added.sh'), false);
  assert.equal(taker.has('alias.txt'), false);
});

test('a source that cannot be read stops the build and leaves the current snapshot as it was', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  writeFile(taker.pluginDir, 'skills/a/SKILL.md', 'v1');
  writeFile(taker.pluginDir, 'scripts/run.sh', 'echo 1\n');
  await taker.take();

  const { readdirSync } = fs;
  t.after(() => {
    fs.readdirSync = readdirSync;
  });
  fs.readdirSync = (dir, ...rest) => {
    if (dir === path.join(taker.pluginDir, 'scripts')) {
      throw Object.assign(new Error('EACCES: scripts'), { code: 'EACCES' });
    }
    return readdirSync(dir, ...rest);
  };
  await assert.rejects(taker.take(), { code: 'EACCES' });
  fs.readdirSync = readdirSync;
  assert.equal(taker.read('scripts/run.sh'), 'echo 1\n');
  await assert.rejects(taker.take({ dir: path.join(taker.repoDir, 'gone') }), { code: 'ENOENT' });
});

test('a plugin folder that is a link, or is inside one, is refused', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  writeFile(root, 'outside/private.txt', 'private');
  writeFile(taker.repoDir, 'real/sub/a.md', 'a');
  try {
    fs.symlinkSync(path.join(root, 'outside'), path.join(taker.repoDir, 'out'), 'junction');
    fs.symlinkSync(path.join(taker.repoDir, 'real'), path.join(taker.repoDir, 'linked'), 'junction');
  } catch {
    t.skip('links unavailable on this platform');
    return;
  }
  for (const name of ['out', 'linked', 'linked/sub']) {
    await assert.rejects(taker.take({ dir: path.join(taker.repoDir, name) }), /is a link, or is inside one/);
  }
  await taker.take({ dir: path.join(taker.repoDir, 'real') });
  assert.equal(taker.read('sub/a.md'), 'a');
});

test('a file that only changes case has its new name in the next snapshot', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  writeFile(taker.pluginDir, 'skills/code-review/SKILL.md', 'v1');
  await taker.take();
  fs.renameSync(path.join(taker.pluginDir, 'skills/code-review'), path.join(taker.pluginDir, 'skills/tmp'));
  fs.renameSync(path.join(taker.pluginDir, 'skills/tmp'), path.join(taker.pluginDir, 'skills/CODE-REVIEW'));
  assert.equal((await taker.take()).changed, true);
  assert.deepEqual(fs.readdirSync(path.join(taker.dir(), 'skills')), ['CODE-REVIEW']);
  assert.equal((await taker.take()).changed, false);
});

test('replaced snapshots stay 7 days, the latest one longer, and none of a removed repository', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const daysAgo = (n) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();
  const kept = (options) => Object.keys(snapshots.retiredSnapshots({ isConfigured: () => true, now, ...options })).sort();
  const retired = { 'a/1': daysAgo(9), 'a/2': daysAgo(8), 'a/3': daysAgo(6) };
  assert.deepEqual(kept({ retired, previous: { a: '4' }, current: { a: '4' } }), ['a/3']);
  assert.deepEqual(kept({ retired, previous: { a: '4' }, current: { a: '5' } }), ['a/3', 'a/4']);
  assert.deepEqual(kept({ retired: { 'a/1': daysAgo(9), 'a/2': daysAgo(8) }, previous: { a: '3' }, current: { a: '3' } }), ['a/2']);
  assert.deepEqual(kept({ retired: { 'a/1': daysAgo(9) }, previous: { a: '2' }, current: {} }), ['a/2'], 'nothing ticked any more');
  assert.deepEqual(kept({ retired, previous: { a: '4', b: '1' }, current: { b: '2' }, isConfigured: (key) => key === 'b' }), ['b/1']);
  assert.equal(snapshots.retiredSnapshots({ previous: { a: '1' }, current: { a: '2' }, isConfigured: () => true, now })['a/1'], daysAgo(0));
});

test('removeOtherSnapshots keeps the listed ones and goes on after one that cannot be removed', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  for (const rel of ['a/1/x', 'a/2/x', 'b/1/x', 'c/1/x']) {
    writeFile(root, rel, 'x');
  }
  const { rmSync } = fs;
  t.after(() => {
    fs.rmSync = rmSync;
  });
  fs.rmSync = (target, ...rest) => {
    if (target === path.join(root, 'b', '1')) {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    }
    return rmSync(target, ...rest);
  };
  const logs = [];
  snapshots.removeOtherSnapshots(root, new Set(['a/2']), (line) => logs.push(line));
  fs.rmSync = rmSync;
  assert.deepEqual(fs.readdirSync(root).sort(), ['a', 'b']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'a')), ['2']);
  assert.match(logs.join(), /b\/1: EBUSY/);
  snapshots.removeOtherSnapshots(root, new Set(['a/2']));
  assert.deepEqual(fs.readdirSync(root), ['a']);
  snapshots.removeOtherSnapshots(path.join(root, 'none'), new Set());
});

test('removeOtherSnapshots deletes nothing through a link', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const storage = path.join(root, 'snapshots');
  writeFile(root, 'outside/kept/x', 'x');
  writeFile(storage, 'a/1/x', 'x');
  try {
    fs.symlinkSync(path.join(root, 'outside'), path.join(storage, 'linked'), 'junction');
    fs.symlinkSync(path.join(root, 'outside'), path.join(storage, 'a', '2'), 'junction');
  } catch {
    t.skip('links unavailable on this platform');
    return;
  }
  assert.deepEqual(Object.keys(snapshots.allAsRetired(storage)).sort(), ['a/1', 'a/2']);
  snapshots.removeOtherSnapshots(storage, new Set());
  assert.equal(fs.readFileSync(path.join(root, 'outside/kept/x'), 'utf8'), 'x');
  assert.deepEqual(fs.readdirSync(storage), ['linked']);
});
