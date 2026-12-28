'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { pluginApi } = require('../lib/cursorApi');
const { Registrar } = require('../lib/registrar');

test('pluginApi addPlugin / removePlugin', async () => {
  const calls = [];
  const api = pluginApi({
    plugins: {
      addPlugin: async (a) => calls.push(['addPlugin', a]),
      removePlugin: async (a) => calls.push(['removePlugin', a]),
    },
  });
  assert.equal(api.name, 'addPlugin');
  await api.add('/p');
  await api.remove('/p');
  assert.deepEqual(calls, [['addPlugin', { path: '/p' }], ['removePlugin', { path: '/p' }]]);
});

test('pluginApi registerPath fallback', async () => {
  const calls = [];
  const api = pluginApi({
    plugins: { registerPath: (p) => calls.push(['reg', p]), unregisterPath: (p) => calls.push(['unreg', p]) },
  });
  assert.equal(api.name, 'registerPath');
  await api.add('/p');
  await api.remove('/p');
  assert.deepEqual(calls, [['reg', '/p'], ['unreg', '/p']]);
});

test('pluginApi without functions', () => {
  assert.equal(pluginApi({ plugins: {} }), null);
  assert.equal(pluginApi(undefined), null);
});

test('pluginApi: a synchronous throw becomes a rejection', async () => {
  const api = pluginApi({
    plugins: {
      addPlugin: () => {
        throw new Error('boom');
      },
      removePlugin: () => {},
    },
  });
  await assert.rejects(() => api.add('/p'), /boom/);
});

function fakeApi(calls, failFor = []) {
  return {
    add: async (p) => {
      calls.push(`add ${p}`);
      if (failFor.includes(p)) {
        throw new Error(`cannot add ${p}`);
      }
    },
    remove: async (p) => {
      calls.push(`remove ${p}`);
    },
  };
}

test('Registrar apply diffs against what is registered', async () => {
  const calls = [];
  const reg = new Registrar(fakeApi(calls));
  let r = await reg.apply(new Map([['a', '/p/a'], ['b', '/p/b']]));
  assert.deepEqual(calls, ['add /p/a', 'add /p/b']);
  assert.deepEqual(r.added, ['/p/a', '/p/b']);

  calls.length = 0;
  r = await reg.apply(new Map([['a', '/p/a2']]));
  assert.deepEqual(calls, ['remove /p/a', 'remove /p/b', 'add /p/a2']);

  calls.length = 0;
  r = await reg.apply(new Map([['a', '/p/a2']]));
  assert.deepEqual(calls, []);
  assert.deepEqual(r, { added: [], removed: [], errors: [] });
});

test('Registrar keeps going after a failed add; removeAll clears', async () => {
  const calls = [];
  const reg = new Registrar(fakeApi(calls, ['/p/c']));
  const r = await reg.apply(new Map([['c', '/p/c'], ['d', '/p/d']]));
  assert.deepEqual(r.errors, [{ name: 'c', action: 'add', path: '/p/c', message: 'cannot add /p/c' }]);
  assert.ok(!reg.current.has('c'));
  assert.equal(reg.current.get('d'), '/p/d');
  calls.length = 0;
  await reg.removeAll();
  assert.deepEqual(calls, ['remove /p/d']);
  assert.equal(reg.current.size, 0);
});

test('Registrar remove unregisters one plugin; the next apply registers it again', async () => {
  const calls = [];
  const reg = new Registrar(fakeApi(calls));
  await reg.apply(new Map([['a', '/p/a'], ['b', '/p/b']]));
  calls.length = 0;
  await reg.remove('a');
  await reg.remove('unknown');
  assert.deepEqual(calls, ['remove /p/a']);
  assert.deepEqual([...reg.current.keys()], ['b']);
  calls.length = 0;
  await reg.apply(new Map([['a', '/p/a'], ['b', '/p/b']]));
  assert.deepEqual(calls, ['add /p/a']);
});

test('Registrar retries a rejected removal before adding its replacement', async () => {
  const calls = [];
  const api = fakeApi(calls);
  const remove = api.remove;
  let reject = true;
  api.remove = async (p) => {
    await remove(p);
    if (reject) {
      throw new Error('unregister refused');
    }
  };
  const reg = new Registrar(api);
  await reg.apply(new Map([['a', '/p/a']]));
  calls.length = 0;
  const next = new Map([['a', '/p/a2'], ['b', '/p/b']]);
  assert.deepEqual(await reg.apply(next), {
    added: ['/p/b'],
    removed: [],
    errors: [{ name: 'a', action: 'remove', path: '/p/a', message: 'unregister refused' }],
  });
  assert.equal(reg.current.get('a'), '/p/a');
  assert.deepEqual(calls, ['remove /p/a', 'add /p/b']);

  reject = false;
  calls.length = 0;
  assert.deepEqual(await reg.apply(next), { added: ['/p/a2'], removed: ['/p/a'], errors: [] });
  assert.deepEqual(calls, ['remove /p/a', 'add /p/a2']);
  assert.equal(reg.current.get('a'), '/p/a2');
});

test('Registrar direct removal reports failure and stays registered for retry', async () => {
  const api = fakeApi([]);
  const remove = api.remove;
  api.remove = async () => {
    throw new Error('unregister refused');
  };
  const reg = new Registrar(api);
  await reg.apply(new Map([['a', '/p/a']]));
  await assert.rejects(reg.remove('a'), /unregister refused/);
  assert.equal(reg.current.get('a'), '/p/a');

  api.remove = remove;
  assert.deepEqual(await reg.apply(new Map()), { added: [], removed: ['/p/a'], errors: [] });
});

test('Registrar retries removal before registering the same path under a new name', async () => {
  const actual = new Set();
  let failRemoval = false;
  const reg = new Registrar({
    add: async (p) => { actual.add(p); },
    remove: async (p) => {
      if (failRemoval) {
        failRemoval = false;
        throw new Error('unregister refused');
      }
      actual.delete(p);
    },
  });
  const pluginPath = '/plugins/review';
  await reg.apply(new Map([['old:review', pluginPath]]));
  failRemoval = true;
  const desired = new Map([['new:review', pluginPath]]);
  const failed = await reg.apply(desired);
  assert.deepEqual(failed, { added: [], removed: [], errors: [{ name: 'old:review', action: 'remove', path: pluginPath, message: 'unregister refused' }] });
  assert.deepEqual([...reg.current], [['old:review', pluginPath]]);

  const retried = await reg.apply(desired);
  assert.deepEqual(retried, { added: [pluginPath], removed: [pluginPath], errors: [] });
  assert.deepEqual([...reg.current], [...desired]);
  assert.deepEqual([...actual], [pluginPath]);
});

test('Registrar retains the resolved path when removal fails and the old alias disappears', async (t) => {
  const original = '/aliases/old';
  const alias = '/aliases/new';
  const physical = '/plugins/review';
  let originalGone = false;
  t.mock.method(fs.realpathSync, 'native', (p) => {
    if (p === original && originalGone) {
      throw new Error('old alias is gone');
    }
    return p === original || p === alias ? physical : p;
  });
  const actual = new Set();
  const removeCalls = [];
  const reg = new Registrar({
    add: async (p) => { actual.add(fs.realpathSync.native(p)); },
    remove: async (p) => {
      removeCalls.push(p);
      if (removeCalls.length === 1) {
        throw new Error('unregister refused');
      }
      actual.delete(fs.realpathSync.native(p));
    },
  });
  await reg.apply(new Map([['old:review', original]]));
  originalGone = true;
  const desired = new Map([['new:review', alias]]);
  const failed = await reg.apply(desired);
  assert.deepEqual(failed, { added: [], removed: [], errors: [{ name: 'old:review', action: 'remove', path: original, message: 'unregister refused' }] });
  assert.deepEqual([...reg.current], [['old:review', original]]);
  const retried = await reg.apply(desired);
  assert.deepEqual(retried, { added: [alias], removed: [original], errors: [] });
  assert.deepEqual([...reg.current], [...desired]);
  assert.deepEqual(removeCalls, [physical, physical]);
  assert.deepEqual([...actual], [physical]);
});
