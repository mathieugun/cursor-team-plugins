'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { OPEN_COMMAND, OTHER_COMMAND, WAIT_MS, createViewOpener } = require('../lib/openView');

// A side bar like Cursor's: `state` is 'closed', 'open' or 'blank' (it believes the view is open and ignores a request
// for it). `delay`: how long a view takes to show. `broken`: showing another view doesn't help.
function sideBar(state, { delay = 0, broken = false } = {}) {
  const bar = { state, ran: [], logged: [], waited: 0, visibleAt: state === 'open' ? 0 : Infinity };
  bar.open = createViewOpener({
    run: async (command) => {
      bar.ran.push(command);
      if (command === OTHER_COMMAND) {
        bar.state = broken ? 'blank' : 'closed';
        bar.visibleAt = Infinity;
      } else if (bar.state === 'closed') {
        bar.state = 'open';
        bar.visibleAt = bar.waited + delay;
      }
    },
    isVisible: () => bar.waited >= bar.visibleAt,
    log: (line) => bar.logged.push(line),
    sleep: async (ms) => {
      bar.waited += ms;
    },
  });
  return bar;
}

test('a healthy view opens with one command and no wait', async () => {
  for (const state of ['closed', 'open']) {
    const bar = sideBar(state);
    await bar.open();
    assert.deepEqual(bar.ran, [OPEN_COMMAND]);
    assert.equal(bar.waited, 0);
    assert.deepEqual(bar.logged, []);
  }
});

test('a view that takes a moment to show is left alone', async () => {
  const bar = sideBar('closed', { delay: WAIT_MS });
  await bar.open();
  assert.deepEqual(bar.ran, [OPEN_COMMAND]);
  assert.deepEqual(bar.logged, []);
});

test('a blank view is drawn again by going through another view, once', async () => {
  for (const delay of [0, WAIT_MS]) {
    const bar = sideBar('blank', { delay });
    await bar.open();
    assert.deepEqual(bar.ran, [OPEN_COMMAND, OTHER_COMMAND, OPEN_COMMAND]);
    assert.equal(bar.waited, WAIT_MS + delay);
    assert.deepEqual(bar.logged, ['Cursor had left the Team Plugins view blank: drawn again']);
    bar.ran.length = 0;
    await bar.open();
    assert.deepEqual(bar.ran, [OPEN_COMMAND]);
  }
});

test('a view that never shows ends the attempt', async () => {
  const bar = sideBar('blank', { broken: true });
  await bar.open();
  assert.equal(bar.ran.length, 3);
  assert.equal(bar.waited, 2 * WAIT_MS);
  assert.deepEqual(bar.logged, ['Cursor had left the Team Plugins view blank: could not draw it again']);
});

test('clicks during an attempt share it', async () => {
  const bar = sideBar('blank');
  await Promise.all([bar.open(), bar.open()]);
  assert.equal(bar.ran.length, 3);
  assert.equal(bar.logged.length, 1);
});

test('a failed attempt does not block the next', async () => {
  let fail = true;
  const open = createViewOpener({
    run: async () => {
      if (fail) {
        throw new Error('no such command');
      }
    },
    isVisible: () => true,
    log: () => {},
  });
  await assert.rejects(open(), /no such command/);
  fail = false;
  await open();
});
