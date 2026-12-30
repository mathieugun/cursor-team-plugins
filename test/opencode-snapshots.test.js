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
  const pluginSnapshotsDir = path.join(root, 'snapshots', 'repo-k', snapshots.pluginFolder('review'));
  let currentId = '';
  return {
    repoDir,
    pluginDir,
    pluginSnapshotsDir,
    dir: () => path.join(pluginSnapshotsDir, currentId),
    read(rel) {
      return fs.readFileSync(path.join(this.dir(), rel), 'utf8');
    },
    has(rel) {
      return fs.existsSync(path.join(this.dir(), rel));
    },
    async take({ held = null, dir = pluginDir, verifyPauseState = false, ...rest } = {}) {
      const res = await snapshots.prepareSnapshot({
        repoDir, pluginSnapshotsDir, currentId, plugin: { name: 'review', dir, path: 'review', held }, verifyPauseState, ...rest,
      });
      const changed = res.ok && res.id !== currentId;
      currentId = res.ok ? res.id : currentId;
      return { ...res, changed };
    },
  };
}

test('a snapshot has the files of the plugin, without ignored folders', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  writeFile(taker.pluginDir, 'skills/a/SKILL.md', 'v1');
  for (const rel of ['node_modules/pkg/index.js', '__pycache__/x.pyc', '.git/HEAD', '.venv/pyvenv.cfg', '.venv/bin/python', 'venv/pyvenv.cfg', 'venv/x']) {
    writeFile(taker.pluginDir, rel, 'skip');
  }

  const unverified = await taker.take({ verifyPauseState: true });
  assert.deepEqual(unverified, { ok: false, stale: false, unverifiable: true, changed: false });
  assert.equal(fs.existsSync(taker.pluginSnapshotsDir), false);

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
  assert.equal(fs.readdirSync(taker.pluginSnapshotsDir).length, 4);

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

test('a link in a plugin stops the build, inside it, to outside it or broken', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  writeFile(taker.pluginDir, 'scripts/run.sh', 'echo 1\n');
  writeFile(root, 'secret.txt', 'outside');
  await taker.take();
  const link = path.join(taker.pluginDir, 'alias');
  for (const target of ['scripts', path.join(root, 'secret.txt'), 'nowhere']) {
    try {
      fs.symlinkSync(target, link);
    } catch {
      t.skip('symlinks unavailable on this platform');
      return;
    }
    await assert.rejects(taker.take(), { code: 'ETEAMLINK', message: /^review\/alias is a symbolic link/ });
    assert.equal(fs.readdirSync(taker.pluginSnapshotsDir).length, 1);
    fs.unlinkSync(link);
  }
  assert.equal(taker.read('scripts/run.sh'), 'echo 1\n');
});

test('a folder or a file named venv is copied, without a link below it', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const taker = makeTaker(root);
  writeFile(taker.pluginDir, 'scripts/venv/make.sh', 'v1');
  writeFile(taker.pluginDir, 'bin/venv', 'script');
  writeFile(root, 'outside/x.txt', 'outside');
  fs.symlinkSync(path.join(root, 'outside'), path.join(taker.pluginDir, 'scripts', 'venv', 'linked'), 'junction');
  await taker.take();
  assert.equal(taker.read('scripts/venv/make.sh'), 'v1');
  assert.equal(taker.read('bin/venv'), 'script');
  assert.equal(taker.has('scripts/venv/linked'), false);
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
    await assert.rejects(taker.take({ dir: path.join(taker.repoDir, name) }), {
      code: 'ETEAMLINK',
      message: new RegExp(`^${name.split('/')[0]} is a symbolic link`),
    });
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
  const retired = { 'a/p/1': daysAgo(9), 'a/p/2': daysAgo(8), 'a/p/3': daysAgo(6) };
  assert.deepEqual(kept({ retired, previous: { 'a/p': '4' }, current: { 'a/p': '4' } }), ['a/p/3']);
  assert.deepEqual(kept({ retired, previous: { 'a/p': '4' }, current: { 'a/p': '5' } }), ['a/p/3', 'a/p/4']);
  assert.deepEqual(kept({ retired: { 'a/p/1': daysAgo(9), 'a/p/2': daysAgo(8) }, previous: { 'a/p': '3' }, current: { 'a/p': '3' } }),
    ['a/p/2']);
  assert.deepEqual(kept({ retired: { 'a/p/1': daysAgo(9) }, previous: { 'a/p': '2' }, current: {} }), ['a/p/2'], 'nothing ticked any more');
  assert.deepEqual(kept({ retired, previous: { 'a/p': '4', 'b/p': '1' }, current: { 'b/p': '2' }, isConfigured: (key) => key === 'b' }),
    ['b/p/1']);
  // the latest of each plugin of a repository
  assert.deepEqual(kept({ retired: { 'a/p/1': daysAgo(9), 'a/q/1': daysAgo(8) }, previous: {}, current: { 'a/p': '3', 'a/q': '3' } }),
    ['a/p/1', 'a/q/1']);
  assert.equal(snapshots.retiredSnapshots({ previous: { 'a/p': '1' }, current: { 'a/p': '2' }, isConfigured: () => true, now })['a/p/1'],
    daysAgo(0));
});

test('removeOtherSnapshots keeps the listed ones and goes on after one that cannot be removed', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  for (const rel of ['a/p/1/x', 'a/p/2/x', 'b/p/1/x', 'c/p/1/x']) {
    writeFile(root, rel, 'x');
  }
  const { rmSync } = fs;
  t.after(() => {
    fs.rmSync = rmSync;
  });
  fs.rmSync = (target, ...rest) => {
    if (target === path.join(root, 'b', 'p', '1')) {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    }
    return rmSync(target, ...rest);
  };
  const logs = [];
  snapshots.removeOtherSnapshots(root, new Set(['a/p/2']), (line) => logs.push(line));
  fs.rmSync = rmSync;
  assert.deepEqual(fs.readdirSync(root).sort(), ['a', 'b']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'a', 'p')), ['2']);
  assert.match(logs.join(), /b\/p\/1: EBUSY/);
  snapshots.removeOtherSnapshots(root, new Set(['a/p/2']));
  assert.deepEqual(fs.readdirSync(root), ['a']);
  snapshots.removeOtherSnapshots(path.join(root, 'none'), new Set());
});

test('removeOtherSnapshots deletes nothing through a link', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const storage = path.join(root, 'snapshots');
  writeFile(root, 'outside/kept/x', 'x');
  writeFile(storage, 'a/p/1/x', 'x');
  try {
    fs.symlinkSync(path.join(root, 'outside'), path.join(storage, 'linked'), 'junction');
    fs.symlinkSync(path.join(root, 'outside'), path.join(storage, 'a', 'linked'), 'junction');
    fs.symlinkSync(path.join(root, 'outside'), path.join(storage, 'a', 'p', '2'), 'junction');
  } catch {
    t.skip('links unavailable on this platform');
    return;
  }
  assert.deepEqual(Object.keys(snapshots.allAsRetired(storage)).sort(), ['a/p/1', 'a/p/2']);
  snapshots.removeOtherSnapshots(storage, new Set());
  assert.equal(fs.readFileSync(path.join(root, 'outside/kept/x'), 'utf8'), 'x');
  assert.deepEqual(fs.readdirSync(storage).sort(), ['a', 'linked']);
  assert.deepEqual(fs.readdirSync(path.join(storage, 'a')), ['linked']);
});
