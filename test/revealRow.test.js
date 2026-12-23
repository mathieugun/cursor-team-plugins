'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TRIES, WAIT_MS, POLL_MS, createRowRevealer } = require('../lib/revealRow');

const ID = 'item:acme:full/mcp/alpha';

// A view like Cursor's. `steps[n]` says what the n-th `reveal` does: 'select' (also the default), 'nothing' (resolves
// and selects nothing), an Error, or a function. `during(waited, view)` runs at each wait.
function fakeView(steps = [], { selection = [], during } = {}) {
  const view = {
    visible: true,
    selection: selection.map((id) => ({ id })),
    calls: [],
    refreshes: 0,
    waited: 0,
    logged: [],
    gone: false,
    listeners: new Set(),
    onDidChangeSelection(listener) {
      view.listeners.add(listener);
      return { dispose: () => view.listeners.delete(listener) };
    },
    // Cursor reports a selection. `seen`: what the event holds, empty when it comes during a refresh
    pick(id, seen = [{ id }]) {
      view.selection = [{ id }];
      for (const listener of view.listeners) {
        listener({ selection: seen });
      }
    },
    async reveal(node, options) {
      const step = steps[view.calls.length] || 'select';
      view.calls.push({ node, options });
      if (step instanceof Error) {
        throw step;
      }
      if (typeof step === 'function') {
        step(view, node);
      } else if (step === 'select') {
        view.selection = [node];
      }
    },
  };
  view.revealRow = createRowRevealer({
    view,
    refreshes: () => view.refreshes,
    log: (line) => view.logged.push(line),
    sleep: async (ms) => {
      view.waited += ms;
      if (during) {
        during(view.waited, view);
      }
    },
  });
  // a new node object at each call, as after a refresh
  view.find = () => (view.gone ? undefined : { id: ID });
  view.run = (options) => view.revealRow(view.find, options);
  return view;
}

test('a row selected at once takes one try and no wait', async () => {
  const view = fakeView();
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.calls[0].options, { select: true, focus: false, expand: true });
  assert.equal(view.waited, 0);
  assert.deepEqual(view.logged, []);
});

test('after an error it tries again with the node found then', async () => {
  const view = fakeView([new Error('Cannot resolve tree item')]);
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 2);
  assert.notEqual(view.calls[0].node, view.calls[1].node);
  assert.deepEqual(view.logged, []);
});

test('a reveal that resolves without selecting is made again', async () => {
  const view = fakeView(['nothing']);
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 2);
  assert.equal(view.waited, WAIT_MS);
});

test('a selection that arrives late takes one try', async () => {
  const view = fakeView(['nothing'], {
    during: (waited, v) => {
      if (waited === 3 * POLL_MS) {
        v.selection = [{ id: ID }];
      }
    },
  });
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 1);
  assert.equal(view.waited, 3 * POLL_MS);
});

test('an item gone at the start is not revealed, without a log line', async () => {
  const view = fakeView();
  view.gone = true;
  assert.equal(await view.run(), null);
  assert.equal(view.calls.length, 0);
  assert.deepEqual(view.logged, []);
});

test('an item gone after a failed try is left, without a log line', async () => {
  const view = fakeView([
    (v) => {
      v.gone = true;
    },
  ]);
  assert.equal(await view.run(), null);
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.logged, []);
});

test('a view hidden after the first try is not opened again', async () => {
  const view = fakeView([
    (v) => {
      v.visible = false;
    },
  ]);
  assert.equal(await view.run(), null);
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.logged, []);
});

test('another row selected meanwhile stops the tries', async () => {
  const view = fakeView(
    [
      (v) => {
        v.pick('repo:other');
      },
    ],
    { selection: ['repo:start'] },
  );
  assert.equal(await view.run(), null);
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.logged, []);
  assert.equal(view.listeners.size, 0);
});

test('an old selection that comes back after a refresh does not stop the tries', async () => {
  const view = fakeView([
    (v) => {
      v.selection = [{ id: 'repo:old' }]; // no event: the selection never changed
      throw new Error('Cannot resolve tree item');
    },
  ]);
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 2);
  assert.equal(view.listeners.size, 0);
});

test('another row selected meanwhile stops the tries, also when a refresh then empties the selection', async () => {
  const view = fakeView([new Error('Cannot resolve tree item')], {
    during: (waited, v) => {
      if (waited === 2 * POLL_MS) {
        v.pick('repo:other');
      } else if (waited === WAIT_MS) {
        v.selection = [];
      }
    },
  });
  assert.equal(await view.run(), null);
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.logged, []);
});

test('an empty event of a refresh: the selection read before the next try tells what the user selected', async () => {
  const other = fakeView([(v) => v.pick('repo:other', [])]);
  assert.equal(await other.run(), null);
  assert.equal(other.calls.length, 1);
  const cleared = fakeView([
    (v) => {
      v.pick('repo:other', []);
      v.selection = [];
    },
  ]);
  assert.equal(await cleared.run(), ID);
  assert.equal(cleared.calls.length, 2);
});

test('the row selected before a refresh and back after it does not count as selected by the call', async () => {
  const back = (v) => {
    v.selection = [{ id: ID }]; // no event
  };
  const failed = fakeView([
    (v) => {
      back(v);
      throw new Error('Cannot resolve tree item');
    },
  ]);
  assert.equal(await failed.run(), ID);
  assert.equal(failed.calls.length, 2);
  const silent = fakeView([
    (v) => {
      v.refreshes++;
      back(v);
    },
  ]);
  assert.equal(await silent.run(), ID);
  assert.equal(silent.calls.length, 2);
});

test('a selection that Cursor reports counts, also when the view refreshed during the try', async () => {
  const view = fakeView([
    (v) => {
      v.refreshes++;
      v.pick(ID);
    },
  ]);
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 1);
});

test('a failed call on a row already selected is made again, and logged when all fail', async () => {
  const view = fakeView([new Error('Cannot resolve tree item')], { selection: [ID] });
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 2);
  const failing = fakeView(Array(TRIES).fill(new Error('Cannot resolve tree item')), { selection: [ID] });
  assert.equal(await failing.run(), null);
  assert.equal(failing.calls.length, TRIES);
  assert.deepEqual(failing.logged, [`cannot reveal ${ID}: Cannot resolve tree item`]);
});

test('the row selected at the start, or an empty selection, does not stop the tries', async () => {
  const kept = fakeView(['nothing'], { selection: ['repo:start'] });
  assert.equal(await kept.run(), ID);
  assert.equal(kept.calls.length, 2);
  const empty = fakeView(
    [
      (v) => {
        v.selection = [];
      },
    ],
    { selection: ['repo:start'] },
  );
  assert.equal(await empty.run(), ID);
  assert.equal(empty.calls.length, 2);
});

test('a row already selected is tried again when the view refreshed during the try', async () => {
  const view = fakeView(
    [
      (v) => {
        v.refreshes++;
      },
    ],
    { selection: [ID] },
  );
  assert.equal(await view.run(), ID);
  assert.equal(view.calls.length, 2);
});

test('it gives up after TRIES tries with one log line', async () => {
  const view = fakeView(Array(TRIES).fill('nothing'));
  assert.equal(await view.run(), null);
  assert.equal(view.calls.length, TRIES);
  assert.deepEqual(view.logged, [`cannot reveal ${ID}: the view kept refreshing`]);
  const failing = fakeView(Array(TRIES).fill(new Error('Cannot resolve tree item')));
  assert.equal(await failing.run(), null);
  assert.deepEqual(failing.logged, [`cannot reveal ${ID}: Cannot resolve tree item`]);
});

test('only the first try takes the focus', async () => {
  const view = fakeView(['nothing', 'nothing']);
  assert.equal(await view.run({ focus: true }), ID);
  assert.deepEqual(view.calls.map((c) => c.options.focus), [true, false, false]);
});

// Two requests on one view, the second made while the first waits. `steps[id][n]` is the n-th call for a row: an Error,
// or a promise to wait for before the row is selected.
async function overlap(steps, { secondGone = false } = {}) {
  const view = fakeView();
  const calls = { old: 0, new: 0 };
  view.reveal = async ({ id }) => {
    const step = (steps[id] || [])[calls[id]++];
    if (step instanceof Error) {
      throw step;
    }
    await step;
    view.pick(id);
  };
  const first = view.revealRow(() => ({ id: 'old' }));
  const second = view.revealRow(() => (secondGone ? undefined : { id: 'new' }));
  return { results: await Promise.all([first, second]), selected: view.selection[0].id, calls, logged: view.logged };
}

test('a newer request wins over the retries of an older one', async () => {
  const r = await overlap({ old: [new Error('x')], new: [new Error('x')] });
  assert.deepEqual(r, { results: [null, 'new'], selected: 'new', calls: { old: 1, new: 2 }, logged: [] });
});

test('a row selected by the call of an older request is not taken for one the user selected', async () => {
  const r = await overlap({ old: [Promise.resolve()], new: [new Error('x')] });
  assert.deepEqual(r, { results: ['old', 'new'], selected: 'new', calls: { old: 1, new: 2 }, logged: [] });
});

test('a newer request whose item is gone does not stop an older one', async () => {
  const r = await overlap({ old: [new Error('x')] }, { secondGone: true });
  assert.deepEqual(r, { results: ['old', null], selected: 'old', calls: { old: 2, new: 0 }, logged: [] });
});
