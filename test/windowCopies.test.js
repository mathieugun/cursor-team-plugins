'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const { openWindow, liveIds, recoverCopies, droppedCopies } = require('../lib/windowCopies');
const { holderName, syncCopy } = require('../lib/materialize');
const { tmpDir, rmDir, makePlugin } = require('./helpers');

function storageFor(t) {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  return storage;
}

test('windows keep separate stable copy holders and reuse the least free slot', (t) => {
  const storage = storageFor(t);
  const first = openWindow(storage, 'backend');
  const second = openWindow(storage, 'backend');
  const third = openWindow(storage, 'backend');
  const other = openWindow(storage, 'frontend');
  const plugin = { name: 'review', dir: storage };

  assert.equal(first.copyProject, 'backend');
  assert.equal(other.copyProject, 'frontend');
  const holders = [first, second, third, other].map(({ copyProject }) => holderName({ ...plugin, copyProject }));
  assert.equal(new Set(holders).size, 4);
  second.publish(['review/first']);
  assert.equal(holderName({ ...plugin, copyProject: second.copyProject }), holders[1]);

  second.close();
  third.close();
  const reopened = openWindow(storage, 'backend');
  assert.deepEqual(reopened.copyProject, second.copyProject);
  assert.equal(holderName({ ...plugin, copyProject: reopened.copyProject }), holders[1]);
});

test('temporary IDs are replaced per window and included only while advertised', (t) => {
  const storage = storageFor(t);
  assert.deepEqual(liveIds(storage), []);
  const first = openWindow(storage, 'backend');
  const second = openWindow(storage, 'backend');
  const other = openWindow(storage, 'frontend');

  first.publish(['review/first', 'review/common', 'review/first']);
  second.publish(['review/second', 'review/common']);
  other.publish(['review/other']);
  assert.deepEqual(liveIds(storage), ['review/common', 'review/first', 'review/other', 'review/second']);

  first.publish(['review/replacement']);
  second.publish([]);
  assert.deepEqual(liveIds(storage), ['review/other', 'review/replacement']);

  first.close();
  const reopened = openWindow(storage, 'backend');
  reopened.publish(['review/reopened']);
  first.publish(['review/old']);
  first.close();
  assert.deepEqual(liveIds(storage), ['review/other', 'review/reopened']);
});

test('a dead host stops advertising and leaves its slot available for recovery and reuse', (t) => {
  const storage = storageFor(t);
  const first = openWindow(storage, 'backend');
  first.publish(['review/first']);

  const child = spawnSync(process.execPath, ['-e', `
    const { openWindow } = require(process.argv[1]);
    const window = openWindow(process.argv[2], 'backend');
    window.publish(['review/crashed']);
    process.stdout.write(JSON.stringify(window.copyProject));
  `, require.resolve('../lib/windowCopies'), storage], { encoding: 'utf8' });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const crashed = JSON.parse(child.stdout);
  assert.deepEqual(crashed, ['backend', 1]);
  assert.deepEqual(liveIds(storage), ['review/first']);

  const recovered = [];
  first.withIdleSlots((copyProject) => recovered.push(copyProject));
  assert.deepEqual(recovered, [crashed]);
  const reopened = openWindow(storage, 'backend');
  assert.deepEqual(reopened.copyProject, crashed);
  assert.deepEqual(liveIds(storage), ['review/first']);
});

test('idle recovery claims only previously used free slots of its own project', (t) => {
  const storage = storageFor(t);
  const first = openWindow(storage, 'backend');
  const second = openWindow(storage, 'backend');
  const other = openWindow(storage, 'frontend');
  first.close();
  other.close();

  const recovered = [];
  second.withIdleSlots((copyProject) => {
    recovered.push(copyProject);
    const opening = openWindow(storage, 'backend');
    assert.deepEqual(opening.copyProject, ['backend', 2]);
    opening.close();
  });
  assert.deepEqual(recovered, ['backend']);

  const failure = new Error('copy sync failed');
  assert.throws(() => second.withIdleSlots(() => { throw failure; }), failure);
  const reopened = openWindow(storage, 'backend');
  assert.equal(reopened.copyProject, 'backend');
});

test('two windows of one project receive independent copies and edits from a closed window are accounted for', (t) => {
  const storage = storageFor(t);
  const repo = path.join(storage, 'repo');
  makePlugin(repo, 'tools', { skills: ['a', 'b', 'c'] });
  const plugin = readCatalog(repo).plugins[0];
  const entry = (window, ...skills) => ({
    plugin, ids: skills.map((skill) => 'tools/skills/' + skill),
    holder: path.join(storage, 'filtered', holderName({ ...plugin, copyProject: window.copyProject })),
  });
  const sync = (e) => syncCopy(e.plugin, e.ids, e.holder).copyRoot;
  const file = (folder, skill) => path.join(folder, 'skills', skill, 'SKILL.md');
  const first = openWindow(storage, 'project');
  const second = openWindow(storage, 'project');
  const left = sync(entry(first, 'a', 'b'));
  const right = sync(entry(second, 'a', 'c'));
  assert.notEqual(left, right);
  assert.deepEqual(fs.readdirSync(path.join(left, 'skills')).sort(), ['a', 'b']);
  assert.deepEqual(fs.readdirSync(path.join(right, 'skills')).sort(), ['a', 'c']);
  fs.writeFileSync(file(right, 'a'), 'lasting edit');
  fs.writeFileSync(file(right, 'c'), 'temporary edit');
  assert.deepEqual(recoverCopies(first, [entry(first, 'a')], assert.fail, assert.fail), []);
  assert.notEqual(fs.readFileSync(file(plugin.dir, 'a'), 'utf8'), 'lasting edit');
  second.close();
  first.close();

  const reopened = openWindow(storage, 'project');
  const onlyA = entry(reopened, 'a');
  const results = [];
  const conflicts = recoverCopies(reopened, [onlyA], (_p, result) => results.push(result), assert.fail);
  assert.equal(results.length, 1);
  assert.equal(sync(onlyA), left);
  assert.deepEqual(fs.readdirSync(path.join(left, 'skills')), ['a']);
  assert.equal(fs.readFileSync(file(left, 'a'), 'utf8'), 'lasting edit');
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].active, false);
  assert.deepEqual(conflicts[0].conflicts.map((c) => c.rel), ['skills/c/SKILL.md']);
  assert.equal(fs.readFileSync(conflicts[0].conflicts[0].copy, 'utf8'), 'temporary edit');
  assert.deepEqual(recoverCopies(reopened, [onlyA], assert.fail, assert.fail), conflicts);
});

test('a slot whose owner stopped beating is freed in every project, and a window that still beats keeps its own', async (t) => {
  const storage = storageFor(t);
  const slotOf = (project, slot) => path.join(storage, 'window-copies', project, String(slot));
  // The owner can't be confirmed dead: a pid reused since a crash, and a machine that has another name now.
  const leave = (project, owner) => {
    const token = `${owner[0]} 2026-12-29T08:00:00.000Z 0123456789abcdef ${owner[1]}`;
    fs.mkdirSync(slotOf(project, 0), { recursive: true });
    fs.writeFileSync(path.join(slotOf(project, 0), 'owner.lock'), token);
    fs.writeFileSync(path.join(slotOf(project, 0), 'selection.json'), JSON.stringify({ token, ids: [`review/${project}`] }));
  };
  leave('backend', [process.pid, os.hostname().replace(/\s+/g, '_')]);
  leave('frontend', [process.pid, 'another-machine']);
  const live = openWindow(storage, 'backend', { heartbeatMs: 5 });
  const window = openWindow(storage, 'backend', { heartbeatMs: 5 });
  t.after(() => { live.close(); window.close(); });
  live.publish(['review/live']);
  assert.deepEqual([live.copyProject, window.copyProject], [['backend', 1], ['backend', 2]]);
  assert.deepEqual(liveIds(storage), ['review/backend', 'review/frontend', 'review/live']);

  const end = Date.now() + 10000;
  while (liveIds(storage).length > 1 && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual(liveIds(storage), ['review/live']);
  await new Promise((resolve) => setTimeout(resolve, 200)); // many beats more: both windows are alive
  assert.deepEqual(liveIds(storage), ['review/live']);
  const idle = [];
  window.withIdleSlots((copyProject) => idle.push(copyProject));
  assert.deepEqual(idle, ['backend']);
  const reopened = openWindow(storage, 'backend');
  t.after(() => reopened.close());
  assert.equal(reopened.copyProject, 'backend');
});

test('a copy of a closed window that fails to sync leaves the other copies alone', (t) => {
  const storage = storageFor(t);
  const repo = path.join(storage, 'repo');
  makePlugin(repo, 'bad', { skills: ['a'] });
  makePlugin(repo, 'good', { skills: ['a'] });
  const plugins = readCatalog(repo).plugins;
  const first = openWindow(storage, 'project');
  const second = openWindow(storage, 'project');
  t.after(() => first.close());
  const entry = (window, plugin) => ({
    plugin, ids: [`${plugin.name}/skills/a`],
    holder: path.join(storage, 'filtered', holderName({ ...plugin, copyProject: window.copyProject })),
  });
  const left = plugins.map((plugin) => {
    const e = entry(second, plugin);
    const file = path.join(syncCopy(e.plugin, e.ids, e.holder).copyRoot, 'skills', 'a', 'SKILL.md');
    fs.writeFileSync(file, `edit of ${plugin.name}`);
    return e;
  });
  second.close();
  const bad = left[plugins.findIndex((p) => p.name === 'bad')];
  // a link that appeared in its source since: the sync refuses it
  fs.symlinkSync(path.join(repo, 'good'), path.join(bad.plugin.dir, 'linked'), 'junction');

  const failed = [];
  const recovered = recoverCopies(first, plugins.map((p) => entry(first, p)), () => {}, (plugin, holder, err) => failed.push([plugin.name, holder, err]));
  assert.deepEqual(recovered, []);
  assert.deepEqual(failed.map(([name, holder]) => [name, holder]), [['bad', bad.holder]]);
  assert.ok(failed[0][2] instanceof Error);
  const source = (name) => fs.readFileSync(path.join(plugins.find((p) => p.name === name).dir, 'skills', 'a', 'SKILL.md'), 'utf8');
  assert.equal(source('good'), 'edit of good');
  assert.notEqual(source('bad'), 'edit of bad');
});

test('a copy is dropped when its plugin is, not when another window took its slot again', () => {
  const copy = (name, copyProject, idle) => {
    const plugin = { name, dir: `/repo/${name}`, copyProject };
    return { plugin, holder: path.join('/filtered', holderName(plugin)), idle };
  };
  const own = copy('review', 'project');
  const gone = copy('gone', 'project');
  const idle = copy('review', ['project', 1], true);
  const idleGone = copy('gone', ['project', 1], true);
  assert.deepEqual(droppedCopies([own, gone, idle, idleGone], [own]), [gone, idleGone]);
  assert.deepEqual(droppedCopies([own], [copy('review', ['project', 2])]), [own], 'the plugin runs from another copy');
});

// Refuses what `names` of fs do below dir, as folder permissions would (chmod does nothing on Windows or as root).
function deny(t, dir, names) {
  const mocks = names.map((name) => {
    const real = fs[name];
    return t.mock.method(fs, name, (file, ...rest) => {
      if (typeof file === 'string' && (file === dir || file.startsWith(dir + path.sep))) {
        throw Object.assign(new Error(`EACCES: permission denied, '${file}'`), { code: 'EACCES' });
      }
      return real.call(fs, file, ...rest);
    });
  });
  return () => mocks.forEach((mock) => mock.mock.restore());
}
const WRITES = ['openSync', 'mkdirSync'];
const ALL = [...WRITES, 'readFileSync', 'readdirSync', 'statSync'];

test('a window that lost its slot leaves what its new owner writes there', async (t) => {
  const storage = storageFor(t);
  const lockFile = path.join(storage, 'window-copies', 'project', '0', 'owner.lock');
  let told = 0;
  const hung = openWindow(storage, 'project', { heartbeatMs: 5, lost: () => { told++; } });
  hung.publish(['review/hung']);
  assert.ok(hung.owned());
  fs.rmSync(lockFile); // as freeAbandonedSlots does
  const next = openWindow(storage, 'project');
  t.after(() => next.close());
  assert.equal(next.copyProject, hung.copyProject);
  next.publish(['review/next']);

  assert.ok(!hung.owned());
  assert.throws(() => hung.publish(['review/other']), /Another window/);
  assert.throws(() => hung.publish([]), /Another window/);
  assert.deepEqual(liveIds(storage), ['review/next']);
  const end = Date.now() + 5000;
  while (!told && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(told, 1, 'said once');
  hung.close();
  assert.deepEqual(liveIds(storage), ['review/next']);
  assert.ok(next.owned());
});

test('a slot that cannot be used is passed over, and the ids of the others are not guessed', (t) => {
  const storage = storageFor(t);
  const slot = path.join(storage, 'window-copies', 'project', '0');
  openWindow(storage, 'project').close();
  for (const names of [WRITES, ALL]) {
    const restore = deny(t, slot, names);
    const skipped = [];
    const open = () => openWindow(storage, 'project', { skipped: (dir, err) => skipped.push([dir, err.code]) });
    const first = open();
    const second = open();
    assert.deepEqual([first.copyProject, second.copyProject], [['project', 1], ['project', 2]]);
    assert.deepEqual(skipped, [[slot, 'EACCES'], [slot, 'EACCES']]);
    if (names === ALL) {
      assert.throws(() => liveIds(storage), { code: 'EACCES' });
    }
    first.close();
    second.close();
    restore();
  }
  const window = openWindow(storage, 'project');
  assert.equal(window.copyProject, 'project');
  window.close();
});

test('storage that cannot be written is an error, not a search without end', (t) => {
  const storage = storageFor(t);
  const project = path.join(storage, 'window-copies', 'project');
  const restoreNew = deny(t, project, WRITES);
  assert.throws(() => openWindow(storage, 'project'), { code: 'EACCES' });
  restoreNew();
  openWindow(storage, 'project').close();
  const restore = deny(t, project, WRITES);
  const skipped = [];
  assert.throws(() => openWindow(storage, 'project', { skipped: (dir) => skipped.push(dir) }), { code: 'EACCES' });
  assert.deepEqual(skipped, [path.join(project, '0')]);
  assert.deepEqual(fs.readdirSync(project), ['0']);
  restore();
  openWindow(storage, 'project').close();
});

test('an edit in the copy of a slot that cannot be taken waits until it can', (t) => {
  const storage = storageFor(t);
  const repo = path.join(storage, 'repo');
  makePlugin(repo, 'review', { skills: ['a'] });
  const [plugin] = readCatalog(repo).plugins;
  const first = openWindow(storage, 'project');
  const second = openWindow(storage, 'project');
  t.after(() => first.close());
  const holderOf = (window) => path.join(storage, 'filtered', holderName({ ...plugin, copyProject: window.copyProject }));
  const ids = ['review/skills/a'];
  const { copyRoot } = syncCopy({ ...plugin, copyProject: second.copyProject }, ids, holderOf(second));
  fs.writeFileSync(path.join(copyRoot, 'skills', 'a', 'SKILL.md'), 'edit of a closed window');
  second.close();
  const source = () => fs.readFileSync(path.join(plugin.dir, 'skills', 'a', 'SKILL.md'), 'utf8');
  const recover = () => {
    const failed = [];
    const recovered = recoverCopies(first, [{ plugin, ids, holder: holderOf(first) }], () => {}, (p, holder, err) => failed.push([p.name, holder, err.code]));
    assert.deepEqual(recovered, []);
    return failed;
  };
  const restore = deny(t, path.join(storage, 'window-copies', 'project', '1'), WRITES);
  assert.deepEqual(recover(), [['review', holderOf(second), 'EACCES']]);
  assert.notEqual(source(), 'edit of a closed window');
  restore();
  assert.deepEqual(recover(), []);
  assert.equal(source(), 'edit of a closed window');
});

test('a new slot that cannot be locked leaves no folder', (t) => {
  const storage = storageFor(t);
  const link = t.mock.method(fs, 'linkSync', () => {
    throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' });
  });
  for (let i = 0; i < 3; i++) {
    assert.throws(() => openWindow(storage, 'project'), { code: 'ENOTSUP' });
  }
  assert.deepEqual(fs.readdirSync(path.join(storage, 'window-copies', 'project')), []);
  link.mock.restore();
  const window = openWindow(storage, 'project');
  assert.equal(window.copyProject, 'project');
  window.close();
});

test('a lock that cannot be read counts as lost, and the slot is given back once it can', (t) => {
  const storage = storageFor(t);
  const slot = path.join(storage, 'window-copies', 'project', '0');
  const hung = openWindow(storage, 'project');
  hung.publish(['review/hung']);
  fs.rmSync(path.join(slot, 'owner.lock'));
  const next = openWindow(storage, 'project');
  next.publish(['review/next']);
  const restore = deny(t, slot, ['readFileSync']);
  assert.ok(!hung.owned());
  assert.throws(() => hung.publish(['review/other']), /Another window/);
  hung.close();
  assert.ok(!next.owned());
  restore();
  assert.deepEqual(liveIds(storage), ['review/next']);
  next.close();
  const again = openWindow(storage, 'project');
  assert.equal(again.copyProject, next.copyProject);
  again.close();
});

test('a window that was told its slot is lost gives it up, even when its lock can be read again', async (t) => {
  const storage = storageFor(t);
  const lockFile = path.join(storage, 'window-copies', 'project', '0', 'owner.lock');
  let told = 0;
  const window = openWindow(storage, 'project', { heartbeatMs: 5, lost: () => { told++; } });
  t.after(() => window.close());
  const restore = deny(t, lockFile, ['readFileSync']);
  while (!told) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  restore();
  assert.ok(!window.owned());
  assert.throws(() => window.publish(['review/a']), /Another window/);
  window.close();
  assert.ok(!fs.existsSync(lockFile), 'the lock was still its own');
  const again = openWindow(storage, 'project');
  t.after(() => again.close());
  assert.equal(again.copyProject, window.copyProject);
  assert.ok(again.owned());
  assert.equal(told, 1);
});

test('the ids of a window whose selection is damaged are an error', (t) => {
  const storage = storageFor(t);
  const window = openWindow(storage, 'project');
  t.after(() => window.close());
  window.publish(['review/a']);
  const file = path.join(storage, 'window-copies', 'project', '0', 'selection.json');
  const { token } = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const text of ['{', JSON.stringify({ token }), JSON.stringify({ token, ids: 'review/a' }), JSON.stringify({ token, ids: ['review/a', 1] })]) {
    fs.writeFileSync(file, text);
    assert.throws(() => liveIds(storage), text);
  }
  fs.writeFileSync(file, JSON.stringify({ token, ids: ['review/a'] }));
  const restore = deny(t, file, ['readFileSync']);
  assert.throws(() => liveIds(storage), { code: 'EACCES' });
  restore();
  assert.deepEqual(liveIds(storage), ['review/a']);
});

test('an idle copy of a plugin paused as a whole is not synced', (t) => {
  const storage = storageFor(t);
  const repo = path.join(storage, 'repo');
  makePlugin(repo, 'review', { skills: ['a'] });
  const [plugin] = readCatalog(repo).plugins;
  const first = openWindow(storage, 'project');
  const second = openWindow(storage, 'project');
  t.after(() => first.close());
  const holderOf = (window) => path.join(storage, 'filtered', holderName({ ...plugin, copyProject: window.copyProject }));
  const ids = ['review/skills/a'];
  const { copyRoot } = syncCopy({ ...plugin, copyProject: second.copyProject }, ids, holderOf(second));
  fs.writeFileSync(path.join(copyRoot, 'skills', 'a', 'SKILL.md'), 'waiting edit');
  second.close();
  const source = () => fs.readFileSync(path.join(plugin.dir, 'skills', 'a', 'SKILL.md'), 'utf8');
  const recover = (frozen) => recoverCopies(first, [{ plugin, ids, holder: holderOf(first), frozen }], () => {}, assert.fail);
  assert.deepEqual(recover(true), []);
  assert.notEqual(source(), 'waiting edit');
  assert.deepEqual(recover(false), []);
  assert.equal(source(), 'waiting edit');
});
