'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const appMod = require('../opencode/gui/app');
const initMod = require('../opencode/gui/init');

function makeEvent() {
  const listeners = new Set();
  return {
    Connect(fn) {
      listeners.add(fn);
      return { Disconnect: () => listeners.delete(fn) };
    },
    emit(payload) {
      for (const fn of listeners) {
        fn(payload);
      }
    },
  };
}

function makeMockUi() {
  const node = (type, props, children) => ({ type, props: props || {}, children: children || [] });
  return {
    col: (props, children) => node('col', props, children),
    row: (props, children) => node('row', props, children),
    text: (content, props) => {
      assert.equal(typeof content, 'string', 'ui.text first argument must be a string (contract 1.23)');
      return node('text', { ...(props || {}), content });
    },
    button: (props) => node('button', props),
    checkbox: (props) => node('checkbox', props),
    badge: (props) => node('badge', props),
    collapsible: (props, children) => node('collapsible', props, children),
    diffView: (props) => node('diffView', props),
  };
}

test('app.js triggers startup sync, schedules periodic timer and reacts to stateChanged', async () => {
  const stateChanged = makeEvent();
  const calls = [];
  const intervals = [];
  const timeouts = [];
  let intervalMinutes = 30;
  let repoStatus = 'offline';

  const ctx = {
    GetService(name) {
      assert.equal(name, 'Server');
      return {
        OnEvent: (id) => {
          assert.equal(id, 'rpc.team-plugins.stateChanged');
          return stateChanged;
        },
        RpcAsync: async (_rpcId, method, input) => {
          calls.push({ method, input });
          if (method === 'getState') {
            return {
              json: {
                output: {
                  updateIntervalMinutes: intervalMinutes,
                  repositories: [{ key: 'r1', status: repoStatus }],
                },
              },
            };
          }
          return { json: { output: { ok: true } } };
        },
      };
    },
  };

  const ctrl = appMod.createAppController(ctx, {
    setIntervalFn: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearIntervalFn: () => {},
    setTimeoutFn: (fn, ms) => {
      timeouts.push({ fn, ms });
      return timeouts.length;
    },
    clearTimeoutFn: () => {},
  });

  await ctrl.startupPromise;
  assert.deepEqual(calls[0], { method: 'syncNow', input: { startup: true } });
  assert.equal(intervals[0].ms, 30 * 60 * 1000);
  assert.equal(timeouts.length, 1);

  intervalMinutes = 0;
  repoStatus = 'ok';
  stateChanged.emit({ generation: 2 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(ctrl.getIntervalMinutes(), 0);
  ctrl.dispose();
});

test('init.js registers settings page, command, dialog and drives RPC actions', async () => {
  const stateChanged = makeEvent();
  const rpcCalls = [];
  const openedDialogs = [];
  const closedDialogs = [];
  let settingsPage = null;
  let registeredCmd = null;
  let diffDialog = null;
  let openedSettingsId = null;
  let branchAnswer = 'main';

  const sampleState = {
    generation: 1,
    configError: null,
    configFile: '/cfg/team-plugins.json',
    repositories: [{ key: 'r1', name: 'team', url: 'https://example.com/team.git', branch: 'main', status: 'ok', error: '' }],
    pausedScripts: [
      {
        id: 'r1:review/script/scripts/a.sh',
        componentKey: 'script:deadbeef',
        repoName: 'team',
        pluginName: 'review',
        rel: 'scripts/a.sh',
        reason: 'changed',
      },
    ],
    plugins: [
      {
        id: 'team:review',
        name: 'review',
        displayName: 'Review',
        repoName: 'team',
        checked: false,
        indeterminate: true,
        pausedCount: 1,
        collisionCount: 0,
        items: [{ id: 'team:review/skills/code-review', kind: 'skill', name: 'code-review', selected: true, collision: null, warnings: [] }],
        pausedScripts: [
          {
            id: 'r1:review/script/scripts/a.sh',
            componentKey: 'script:deadbeef',
            repoName: 'team',
            pluginName: 'review',
            rel: 'scripts/a.sh',
            reason: 'changed',
          },
        ],
        unsupported: [{ id: 'team:review/hooks', kind: 'hooks', name: 'Hooks', reason: 'Cursor hooks are not loaded in OpenCode' },
          { id: 'team:review/agents/reviewer.md', kind: 'agent', name: 'reviewer', state: 'Not converted', reason: 'no OpenCode version' }],
      },
    ],
  };

  const ctx = {
    GetService(name) {
      if (name === 'Server') {
        return {
          OnEvent: () => stateChanged,
          RpcAsync: async (_rpcId, method, input, options) => {
            rpcCalls.push({ method, input, options });
            if (method === 'getState') {
              return { json: { output: sampleState } };
            }
            if (method === 'getDiff') {
              return {
                json: {
                  output: {
                    id: input.id,
                    componentKey: 'script:deadbeef',
                    repoName: 'team',
                    path: 'scripts/a.sh',
                    before: 'old',
                    after: 'new',
                    title: 'team / review: scripts/a.sh',
                    status: 'modified',
                  },
                },
              };
            }
            return { json: { output: { ok: true } } };
          },
        };
      }
      if (name === 'Dialog') {
        return {
          PromptAsync: async (opts) => {
            assert.equal(typeof opts.title, 'string');
            assert.ok(opts.body === undefined || typeof opts.body === 'string');
            assert.equal(opts.label, undefined, 'Dialog.PromptAsync uses body, not label');
            return opts.title.includes('Branch') ? branchAnswer : 'https://example.com/new.git';
          },
          ConfirmAsync: async (opts) => {
            assert.equal(typeof opts.title, 'string');
            assert.ok(opts.body === undefined || typeof opts.body === 'string');
            assert.equal(opts.message, undefined, 'Dialog.ConfirmAsync uses body, not message');
            return true;
          },
          Open: (id, data) => openedDialogs.push({ id, data }),
          Close: () => closedDialogs.push(true),
        };
      }
      if (name === 'Diff') {
        return {
          FromFiles: (files) => ({
            files,
            focused: null,
            closed: false,
            Focus(p) {
              this.focused = p;
            },
            Close() {
              this.closed = true;
            },
          }),
        };
      }
      if (name === 'Layout') {
        return { OpenSettings: (id) => { openedSettingsId = id; } };
      }
      if (name === 'Toast') {
        return { Error: () => {}, Success: () => {} };
      }
      if (name === 'Tabs') {
        return { List: () => [{ id: 't1', directory: '/proj/alpha' }, { id: 't2', directory: '/proj/beta' }] };
      }
      throw new Error(`Unexpected service ${name}`);
    },
    AddCommand: (cmd) => { registeredCmd = cmd; },
    AddDialog: (dlg) => { diffDialog = dlg; },
    AddSettingsPage: (page) => {
      settingsPage = { ...page, Refresh: () => {} };
      return settingsPage;
    },
  };

  const ui = makeMockUi();
  const ctrl = initMod.createWindowController(ctx, ui);

  assert.equal(registeredCmd.id, 'open-settings');
  registeredCmd.run();
  assert.equal(openedSettingsId, 'team-plugins');

  await ctrl.loadState();
  const tree = settingsPage.render();
  assert.equal(tree.type, 'col');
  // Paused script row must identify repository name (P3).
  const serializedTree = JSON.stringify(tree);
  assert.ok(serializedTree.includes('team / review: scripts/a.sh'));
  assert.ok(serializedTree.includes('reviewer (agent): Not converted. no OpenCode version'));

  // Verify diff dialog renders ui.diffView with full-height layout, cached DiffDocument, repo title, and bound Accept key.
  await ctrl.handleShowDiff(sampleState.pausedScripts[0]);
  assert.equal(openedDialogs.length, 1);
  assert.equal(openedDialogs[0].id, 'script-diff');
  const diffTree = diffDialog.render({}, { data: openedDialogs[0].data });
  assert.equal(diffTree.props.w, 'full');
  assert.equal(diffTree.props.h, 'full');
  assert.equal(diffTree.children[0].props.content, 'team / review: scripts/a.sh');
  const diffNode = diffTree.children.find((c) => c.type === 'diffView');
  assert.ok(diffNode);
  assert.equal(diffNode.props.file, 'scripts/a.sh');
  assert.equal(diffNode.props.grow, 1);
  assert.equal(diffNode.props.diff.files[0].before, 'old');
  assert.equal(diffNode.props.diff.focused, 'scripts/a.sh');
  const actionsRow = diffTree.children.find((c) => c.type === 'row');
  const acceptBtn = actionsRow.children.find((c) => c.props.text === 'Accept');
  await acceptBtn.props.onPress();
  const acceptCall = rpcCalls.find((c) => c.method === 'acceptPaused');
  assert.deepEqual(acceptCall.input, {
    ids: ['r1:review/script/scripts/a.sh'],
    expectedKeys: { 'r1:review/script/scripts/a.sh': 'script:deadbeef' },
  });
  assert.equal(diffNode.props.diff.closed, true);

  await ctrl.handleSyncNow();
  // Cancelling the branch prompt (null or undefined) adds nothing; a blank answer follows the default branch.
  const addCalls = () => rpcCalls.filter((c) => c.method === 'addRepository').map((c) => c.input.branch);
  for (const answer of [null, undefined]) {
    branchAnswer = answer;
    await ctrl.handleAddRepository();
  }
  assert.deepEqual(addCalls(), []);
  for (const answer of ['', 'main']) {
    branchAnswer = answer;
    await ctrl.handleAddRepository();
  }
  assert.deepEqual(addCalls(), ['', 'main']);
  await ctrl.handleRemoveRepository(sampleState.repositories[0]);
  await ctrl.handleToggleItem('team:review', true);
  await ctrl.handleAcceptPaused([sampleState.pausedScripts[0].id], { [sampleState.pausedScripts[0].id]: 'script:deadbeef' });

  const calledMethods = rpcCalls.map((c) => c.method);
  for (const expected of ['getState', 'getDiff', 'syncNow', 'addRepository', 'removeRepository', 'toggleItem', 'acceptPaused']) {
    assert.ok(calledMethods.includes(expected), `expected RPC ${expected}`);
  }

  stateChanged.emit({ generation: 5 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(rpcCalls.some((c) => c.method === 'reload' && !c.options));
  assert.ok(rpcCalls.some((c) => c.method === 'reload' && c.options?.directory === '/proj/alpha'));
  assert.ok(rpcCalls.some((c) => c.method === 'reload' && c.options?.directory === '/proj/beta'));
  ctrl.dispose();
});

test('init.js stops automatic retries after initial getState failure (P2)', async () => {
  let getStateCalls = 0;
  let settingsPage = null;
  let renders = 0;

  const ctx = {
    GetService(name) {
      if (name === 'Server') {
        return {
          OnEvent: () => makeEvent(),
          RpcAsync: async (_rpcId, method) => {
            if (method === 'getState') {
              getStateCalls++;
              return { error: 'Git unavailable' };
            }
            return { json: { output: {} } };
          },
        };
      }
      if (name === 'Dialog') {
        return { PromptAsync: async () => null, ConfirmAsync: async () => false, Open: () => {}, Close: () => {} };
      }
      if (name === 'Diff') {
        return { FromFiles: () => ({ Focus: () => {}, Close: () => {} }) };
      }
      if (name === 'Layout') {
        return { OpenSettings: () => {} };
      }
      if (name === 'Toast') {
        return { Error: () => {}, Success: () => {} };
      }
      if (name === 'Tabs') {
        return { List: () => [] };
      }
      throw new Error(`Unexpected service ${name}`);
    },
    AddCommand: () => {},
    AddDialog: () => {},
    AddSettingsPage: (page) => {
      settingsPage = {
        ...page,
        Refresh: () => {
          renders++;
          // Simulate host immediately re-rendering on Refresh().
          if (renders < 10) {
            settingsPage.render();
          }
        },
      };
      return settingsPage;
    },
  };

  const ctrl = initMod.createWindowController(ctx, makeMockUi());
  settingsPage.render();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(getStateCalls, 1, 'initial failed getState must not loop');
  const tree = settingsPage.render();
  assert.ok(JSON.stringify(tree).includes('Git unavailable'));
  assert.ok(JSON.stringify(tree).includes('Retry'));
  ctrl.dispose();
});

test('app.js asks again after a failed startup, so automatic sync is not off for the session', async () => {
  const calls = [];
  const intervals = [];
  let timeouts = [];
  let failing = ['syncNow', 'getState'];
  const ctx = {
    GetService: () => ({
      RpcAsync: async (_rpcId, method, input) => {
        calls.push({ method, input });
        if (failing.includes(method)) {
          return { error: 'server not ready' };
        }
        return { json: { output: { updateIntervalMinutes: 30, repositories: [{ key: 'r1', status: 'ok' }] } } };
      },
    }),
  };
  const ctrl = appMod.createAppController(ctx, {
    setIntervalFn: (fn, ms) => intervals.push({ fn, ms }),
    clearIntervalFn: () => {},
    setTimeoutFn: (fn, ms) => timeouts.push({ fn, ms }),
    clearTimeoutFn: () => {},
  });
  const fireRetry = async () => {
    assert.equal(timeouts.length, 1);
    const [{ fn, ms }] = timeouts;
    assert.equal(ms, 5 * 60 * 1000);
    timeouts = [];
    calls.length = 0;
    fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  await ctrl.startupPromise;
  assert.equal(intervals.length, 0);

  // The startup sync never went through: it is sent again.
  failing = ['getState'];
  await fireRetry();
  assert.deepEqual(calls.map((c) => c.method), ['syncNow', 'getState']);
  assert.deepEqual(calls[0].input, { startup: true });
  assert.equal(intervals.length, 0);

  // Only the state is missing now.
  failing = [];
  await fireRetry();
  assert.deepEqual(calls.map((c) => c.method), ['getState']);
  assert.equal(intervals.at(-1).ms, 30 * 60 * 1000);
  assert.equal(timeouts.length, 0);
  ctrl.dispose();
});

test('app.js starts automatic sync once an invalid team-plugins.json is fixed', async () => {
  const calls = [];
  const intervals = [];
  const cleared = [];
  let timeouts = [];
  let invalid = true;
  const configError = { file: 'team-plugins.json', message: 'bad JSON' };
  const ctx = {
    GetService: () => ({
      RpcAsync: async (_rpcId, method) => {
        calls.push(method);
        if (method === 'syncNow') {
          return { json: { output: { results: [], configError: invalid ? configError : null } } };
        }
        const output = invalid
          ? { configError, updateIntervalMinutes: 60, repositories: [] }
          : { configError: null, updateIntervalMinutes: 30, repositories: [{ key: 'r1', status: 'ok' }] };
        return { json: { output } };
      },
    }),
  };
  const ctrl = appMod.createAppController(ctx, {
    setIntervalFn: (fn, ms) => intervals.push({ fn, ms }),
    clearIntervalFn: (id) => cleared.push(id),
    setTimeoutFn: (fn, ms) => timeouts.push({ fn, ms }),
    clearTimeoutFn: () => {},
  });
  const fireRetry = async () => {
    const { fn, ms } = timeouts.at(-1);
    assert.equal(ms, 5 * 60 * 1000);
    timeouts = [];
    calls.length = 0;
    fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  await ctrl.startupPromise;
  await fireRetry(); // still invalid
  assert.equal(intervals.length, 0);

  invalid = false;
  await fireRetry();
  assert.deepEqual(calls, ['syncNow', 'getState'], 'the startup sync was never done');
  assert.equal(intervals.at(-1).ms, 30 * 60 * 1000);
  assert.equal(timeouts.length, 0);

  // Broken later: the timer in place stays, and the state is asked for again.
  invalid = true;
  await ctrl.refreshSchedule();
  assert.deepEqual(cleared, []);
  invalid = false;
  await fireRetry();
  assert.deepEqual(calls, ['getState']);
  assert.equal(intervals.length, 2);
  ctrl.dispose();
});

test('app.js starts the timer after the first repository is added, without an event', async () => {
  const calls = [];
  const intervals = [];
  let timeouts = [];
  let output = { configError: null, updateIntervalMinutes: 60, repositories: [] };
  const ctx = {
    GetService: () => ({
      RpcAsync: async (_rpcId, method) => {
        calls.push(method);
        return { json: { output: method === 'syncNow' ? { results: [] } : output } };
      },
    }),
  };
  const ctrl = appMod.createAppController(ctx, {
    setIntervalFn: (fn, ms) => intervals.push({ fn, ms }),
    clearIntervalFn: () => {},
    setTimeoutFn: (fn, ms) => timeouts.push({ fn, ms }),
    clearTimeoutFn: () => {},
  });
  const fire = async () => {
    const [{ fn, ms }] = timeouts;
    assert.equal(ms, 5 * 60 * 1000);
    timeouts = [];
    calls.length = 0;
    fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(calls, ['getState'], 'asks for the state only: no sync');
  };
  await ctrl.startupPromise;
  await fire(); // still no repository
  assert.equal(intervals.length, 0);

  output = { ...output, repositories: [{ key: 'r1', status: 'ok' }] };
  await fire();
  assert.deepEqual(intervals.map((i) => i.ms), [60 * 60 * 1000]);
  assert.equal(timeouts.length, 0, 'the timer is enough from now on');
  ctrl.dispose();
});

test('init.js wraps long messages on the settings page', async () => {
  let page = null;
  const long = 'x'.repeat(300);
  const state = {
    configError: { file: `/${long}`, message: 'bad JSON' },
    repositories: [{ key: 'r1', name: 'team', url: `/${long}.git`, status: 'error', error: `git failed: ${long}` }],
    plugins: [{ id: 'team:p', name: 'p', repoName: 'team', items: [], unsupported: [{ name: 'a', kind: 'agent', reason: long }] }],
  };
  const services = {
    Server: { RpcAsync: async () => ({ json: { output: state } }) },
    Layout: {}, Dialog: {}, Toast: {}, Diff: {}, Tabs: {},
  };
  const ctrl = initMod.createWindowController({
    GetService: (name) => services[name],
    AddCommand: () => {},
    AddDialog: () => {},
    AddSettingsPage: (def) => {
      page = def;
      return { Refresh: () => {} };
    },
  }, makeMockUi());
  await ctrl.loadState();
  const texts = [];
  const walk = (n) => {
    if (n.type === 'text' && n.props.content.includes(long)) {
      texts.push(n.props);
    }
    n.children.forEach(walk);
  };
  walk(page.render());
  assert.equal(texts.length, 4, 'config error, repository, its error, item not loaded');
  assert.ok(texts.every((p) => p.wrap && p.w === 'full'));
  ctrl.dispose();
});

test('app.js sends a failed startup sync again after 5 minutes, whatever the interval', async () => {
  for (const updateIntervalMinutes of [10080, 0]) {
    let working = false;
    const syncs = [];
    const timeouts = [];
    const ctx = {
      GetService: () => ({
        RpcAsync: async (_id, method, input) => {
          if (method === 'syncNow') {
            syncs.push(input);
            if (!working) {
              throw new Error('not ready');
            }
          }
          return { json: { output: { updateIntervalMinutes, repositories: [{ key: 'r', status: 'ok' }] } } };
        },
      }),
    };
    const ctrl = appMod.createAppController(ctx, {
      setIntervalFn: () => 1, clearIntervalFn: () => {}, clearTimeoutFn: () => {},
      setTimeoutFn: (fn, ms) => timeouts.push({ fn, ms }),
    });
    await ctrl.startupPromise;
    assert.deepEqual(timeouts.map((t) => t.ms), [5 * 60 * 1000]);
    working = true;
    timeouts[0].fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(syncs, [{ startup: true }, { startup: true }]);
    assert.equal(timeouts.length, updateIntervalMinutes ? 1 : 2, 'with an interval, nothing more to retry');
    ctrl.dispose();
  }
});
