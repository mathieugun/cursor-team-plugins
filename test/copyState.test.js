'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { withLockSync } = require('../lib/lock');
const { createCopyState, selectionKey, catalogKey, nothingOff, keepsCopy, linkedSelection } = require('../lib/copyState');

const enabled = selectionKey({ enabled: ['team:review'] });
const unticked = selectionKey({ enabled: ['team:review'], excluded: ['team:review/skills/check'] });

function states(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-plugins-copy-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const open = () => createCopyState(path.join(dir, 'selection'));
  return { open, lockFile: path.join(dir, 'clone.lock') };
}

test('a stale window cannot supersede an untick or flush an old copy revision', (t) => {
  const { open } = states(t);
  const first = open();
  const second = open();
  first.observe('clone');
  const initial = first.apply('clone', enabled);
  second.observe('clone');
  assert.equal(second.apply('clone', enabled), initial);
  const changed = first.apply('clone', unticked);
  assert.notEqual(changed, initial);
  assert.equal(second.apply('clone', enabled), null);
  assert.equal(second.mayApply('clone', enabled), false);
  assert.equal(second.matches('clone', initial, enabled), false);
  assert.equal(second.matches('clone', changed, unticked), true);
  second.adopt('clone');
  const reenabled = second.apply('clone', enabled);
  assert.notEqual(reenabled, initial);
  assert.equal(first.matches('clone', initial, enabled), false);
  assert.equal(first.apply('clone', unticked), null);
  assert.equal(first.apply('clone', enabled), reenabled);
});

test('a busy first build leaves no revision and rechecks the settings when the lock clears', (t) => {
  const { open, lockFile } = states(t);
  const waiting = open();
  const applying = open();
  waiting.observe('clone');
  const result = withLockSync(lockFile, () => {
    assert.equal(withLockSync(lockFile, () => assert.fail('another window owns the checkout')).kind, 'busy');
    assert.equal(waiting.matches('clone', null, enabled), false);
    applying.observe('clone');
    return applying.apply('clone', unticked);
  });
  assert.equal(withLockSync(lockFile, () => waiting.apply('clone', enabled)).value, null);
  assert.equal(withLockSync(lockFile, () => waiting.apply('clone', unticked)).value, result.value);
});

test('fresh activation accepts offline edits, and pinned clones have independent revisions', (t) => {
  const { open } = states(t);
  const first = open();
  first.observe('clone');
  const initial = first.apply('clone', enabled);
  first.observe('clone+feature');
  const pinned = first.apply('clone+feature', enabled);
  const restarted = open();
  restarted.observe('clone');
  assert.notEqual(restarted.apply('clone', unticked), initial);
  assert.equal(restarted.matches('clone+feature', pinned, enabled), true);
});

test('new items and hook state invalidate a projection independently of the raw selection', () => {
  const plugin = { name: 'team:review', dir: '/source/review', children: [] };
  const item = { id: 'team:review/skills/check', kind: 'skill', file: '/source/review/skills/check/SKILL.md' };
  const discovered = { ...plugin, children: [item] };
  const catalog = (p) => ({ name: 'team', plugins: [p] });
  assert.notEqual(catalogKey(catalog(plugin)), catalogKey(catalog(discovered)));
  assert.equal(selectionKey({ enabled: ['unknown', 'team:review', 'unknown'] }), selectionKey({ enabled: ['team:review', 'unknown'] }));
});

test('adopt takes the recorded revision, so the last tick wins', (t) => {
  const { open } = states(t);
  const a = open();
  const b = open();
  const other = selectionKey({ enabled: ['team:docs'] });
  a.observe('clone');
  b.observe('clone');
  a.apply('clone', enabled);
  b.observe('clone');
  const published = a.apply('clone', unticked);
  assert.equal(b.apply('clone', other), null);
  b.adopt('clone');
  const taken = b.apply('clone', other);
  assert.ok(taken);
  assert.notEqual(taken, published);
  assert.equal(a.apply('clone', unticked), null);
  a.adopt('clone');
  const back = a.apply('clone', unticked);
  assert.ok(back);
  assert.notEqual(back, taken);
});

test('a damaged or deleted record blocks no window', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-plugins-copy-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'clone.json');
  fs.writeFileSync(file, '{"rev');
  const fresh = createCopyState(dir);
  assert.doesNotThrow(() => fresh.observe('clone'));
  const revision = fresh.apply('clone', enabled);
  assert.ok(revision);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revision, revision);

  const running = createCopyState(dir);
  running.observe('clone');
  fs.rmSync(file);
  assert.equal(running.mayApply('clone', unticked), true);
  assert.ok(running.apply('clone', unticked));
});

test('adoptAll takes the ticks of every repository a window observed, whatever happens to one of them', (t) => {
  const { open } = states(t);
  const a = open();
  const b = open();
  for (const key of ['one', 'two']) {
    a.observe(key);
    b.observe(key);
    b.apply(key, enabled);
    b.adopt(key);
    assert.ok(b.apply(key, unticked));
  }
  assert.equal(a.apply('one', enabled), null);
  assert.equal(a.apply('two', enabled), null);
  assert.deepEqual(a.adoptAll(), []);
  assert.ok(a.apply('one', enabled));
  assert.ok(a.apply('two', enabled));

  // one unreadable record: reported, and the other repository is adopted all the same
  for (const key of ['one', 'two']) {
    b.adopt(key);
    assert.ok(b.apply(key, unticked));
  }
  assert.equal(a.apply('one', enabled), null);
  assert.equal(a.apply('two', enabled), null);
  const read = fs.readFileSync;
  const mocked = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (String(file).endsWith(`${path.sep}one.json`)) {
      throw Object.assign(new Error('read failed'), { code: 'EIO' });
    }
    return read(file, ...rest);
  });
  const failures = a.adoptAll();
  mocked.mock.restore();
  assert.deepEqual(failures.map((x) => [x.key, x.err.code]), [['one', 'EIO']]);
  assert.equal(a.apply('one', enabled), null);
  assert.ok(a.apply('two', enabled));
});

test('keepsCopy keeps a plugin running only when its copy could not be updated safely', () => {
  const locked = ['EBUSY', 'EPERM', 'EACCES'];
  const base = { entry: { ids: ['a', 'b'] }, old: { ids: ['a', 'b'] }, running: false, fresh: false, code: null, lockedCodes: locked };
  const cases = [
    [{ running: true }, true],
    [{ fresh: true }, true],
    [{}, false],
    [{ code: 'EPROJECTION', running: true }, true],
    [{ code: 'EPROJECTION', running: true, entry: { ids: ['a', 'b', 'c'] } }, true],
    [{ code: 'EPROJECTION', running: true, entry: { ids: ['a'] } }, false],
    [{ code: 'EPROJECTION', running: true, entry: { ids: ['a', 'b'], hooksDisabled: true } }, false],
    [{ code: 'EPROJECTION', running: true, old: { ids: ['a', 'b'], hooksDisabled: true }, entry: { ids: ['a', 'b'], hooksDisabled: true } }, true],
    [{ code: 'EBUSY', fresh: true, old: undefined }, true],
    [{ code: 'EBUSY' }, false],
    [{ code: 'EPROJECTION', fresh: true }, false],
    [{ code: 'EBUSY', running: true, old: undefined }, false], // registered by this window, never checked
    [{ code: 'EBUSY', running: true, entry: { ids: ['a'] } }, false],
  ];
  for (const [change, expected] of cases) {
    const input = { ...base, ...change };
    assert.equal(keepsCopy(input), expected, JSON.stringify(change));
  }
});

test('linkedSelection goes by the ticks of the first apply when the record of a copy has no selection', () => {
  const ticked = { ids: ['a', 'b'], hooksDisabled: false };
  const recorded = { ids: ['a'], hooksDisabled: true };
  assert.equal(linkedSelection({ recorded, fresh: true, ticked }), recorded);
  assert.equal(linkedSelection({ fresh: true, ticked }), ticked);
  assert.equal(linkedSelection({ fresh: false, ticked }), undefined);
  const last = { ...ticked, unknown: true, active: true };
  const less = { ids: ['a'], hooksDisabled: false };
  assert.deepEqual(linkedSelection({ last, fresh: false, ticked: less }), ticked, 'an item unticked later still counts');
  assert.equal(linkedSelection({ last: { ...last, unknown: false }, fresh: false, ticked }), undefined);
  assert.equal(linkedSelection({ recorded: null, fresh: true, ticked }), undefined, 'no usable record');
  assert.equal(linkedSelection({ recorded: null, last, fresh: false, ticked }), undefined);
});

test('nothingOff says whether an item or the hooks went off', () => {
  const both = { ids: ['a', 'b'], hooksDisabled: false };
  assert.equal(nothingOff(both, { ids: ['b', 'c', 'a'], hooksDisabled: false }), true);
  assert.equal(nothingOff(both, { ids: ['a'], hooksDisabled: false }), false);
  assert.equal(nothingOff(both, { ids: ['a', 'b'], hooksDisabled: true }), false);
  assert.equal(nothingOff({ ids: ['a'], hooksDisabled: true }, { ids: ['a'], hooksDisabled: true }), true);
});
