'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { orderedPick } = require('../lib/orderedPick');

// The part of vscode's QuickPick that is used. The real one is checked by live/temporary.live.js.
function fakePick(over = {}) {
  const calls = [];
  const fired = {};
  return Object.assign(Object.defineProperties({
    calls, fired, selectedItems: [],
    onDidAccept: (fn) => { fired.accept = fn; },
    onDidHide: (fn) => { fired.hide = fn; },
    show: () => calls.push('show'),
    hide() { calls.push('hide'); fired.hide(); },
    dispose: () => calls.push('dispose'),
  }, over));
}

test('the chosen row is given once, Enter without a row waits, and a cancel gives nothing', async () => {
  const rows = [{ label: 'a' }, { label: 'b' }];
  const pick = fakePick();
  const picked = orderedPick(() => pick, rows, { title: 'T', placeHolder: 'P', matchOnDetail: true });
  assert.deepEqual([pick.title, pick.placeholder, pick.matchOnDetail, pick.sortByLabel, pick.items], ['T', 'P', true, false, rows]);
  pick.fired.accept();
  assert.deepEqual(pick.calls, ['show'], 'no match: still open');
  pick.selectedItems = [rows[1]];
  pick.fired.accept();
  assert.equal(await picked, rows[1]);
  assert.deepEqual(pick.calls, ['show', 'hide', 'dispose']);
  const other = fakePick();
  const cancelled = orderedPick(() => other, rows);
  other.fired.hide();
  assert.equal(await cancelled, undefined);
});

test('a version that refuses the order still opens the picker', () => {
  const pick = fakePick({ sortByLabel: { set() { throw new Error('proposed API'); } } });
  orderedPick(() => pick, [{ label: 'a' }]);
  assert.deepEqual([pick.calls, pick.items.length], [['show'], 1]);
});
