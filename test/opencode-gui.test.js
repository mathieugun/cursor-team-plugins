'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const appMod = require('../opencode/gui/app');
const initMod = require('../opencode/gui/init');
const { treeRows } = require('../opencode/gui/tree');
const { rowsToOpen } = require('../opencode/marks');
const managerLib = require('../opencode/manager');
const { makeTestRepo } = require('../scripts/make-test-repo');
const { inProject, choose, choicesOf, rowsOfList } = require('./opencode-helpers');
const { tmpDir, rmDir } = require('./helpers');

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
    frame: (props, children) => node('frame', props, children),
    icon: (name, props) => node('icon', { ...(props || {}), name }),
    iconButton: (props) => node('iconButton', props),
    button: (props) => node('button', props),
    checkbox: (props) => node('checkbox', props),
    diffView: (props) => node('diffView', props),
    code: (props) => node('code', props),
    select: (props) => node('select', props),
    box: (props, children) => node('box', props, children),
    divider: (props) => node('divider', props),
    virtualList: (props) => node('virtualList', props, rowsOfList(props)),
  };
}

// Every node of a drawing, in order.
function allNodes(tree) {
  return [tree, ...tree.children.filter(Boolean).flatMap(allNodes)];
}

const byKey = (tree, key) => allNodes(tree).find((n) => n.props.key === key);
// those of the rows of repositories and below: the heading above them on the settings page has one too
const rowLabels = (tree) => byKey(tree, 'list').children.map((n) => (n.type === 'frame' ? n : n.children[0])?.props.label)
  .filter((label) => label && label !== 'Repositories');
// The rows to open are the server's: it adds them to every state, as manager.js does.
const served = (method, input, output) => (method === 'getState' && !output?.configError
  ? { ...output, ...rowsToOpen(output, input?.shown) }
  : output);
const settled = () => new Promise((resolve) => setTimeout(resolve, 10));
// Repositories start folded.
function unfoldRepo(tree) {
  const repo = allNodes(tree).find((n) => n.props.key?.startsWith('repo:') && n.props.label?.endsWith(', folded'));
  repo?.props.onPress();
}

// What the app and every window of one OpenCode share: a set value is told to all who listen.
function makeStore() {
  const values = new Map();
  return {
    Memory: (name, initial) => {
      if (!values.has(name)) {
        const changed = makeEvent();
        const value = { current: initial };
        values.set(name, {
          Get: () => value.current,
          Set: (next) => {
            value.current = next;
            changed.emit(next);
          },
          Changed: changed,
        });
      }
      return values.get(name);
    },
  };
}

// A window of OpenCode around the controller. rpc(method, input, options): the server's answer. Returns what was registered and
// what the window was asked to do.
function openWindow(rpc, { tabs = [], menuAnswer = null, stateChanged = makeEvent(), store = null } = {}) {
  const win = { commands: {}, toasts: [], opened: [], menus: [], calls: [], confirms: [], pickers: [], picked: null, stateChanged, menuAnswer };
  win.focus = makeEvent();
  win.dismissed = [];
  win.closedDiffs = [];
  win.shown = []; // the toasts with a title, as ctx.GetService('Toast').Show gets them
  const services = {
    Server: {
      OnEvent: () => stateChanged,
      RpcAsync: async (_id, method, input, options) => {
        win.calls.push({ method, input, location: options?.directory || '' });
        return { json: { output: served(method, input, await rpc(method, input, options)) } };
      },
    },
    Dialog: {
      ConfirmAsync: async (spec) => {
        win.confirms.push(spec);
        return true;
      },
      PromptAsync: async () => null,
      Open: (id) => win.opened.push({ dialog: id }),
      Close: () => win.opened.push({ dialog: '' }),
    },
    Workspace: {
      PickDirectoryAsync: async (spec) => {
        win.pickers.push(spec.title);
        return win.picked;
      },
    },
    Diff: { FromFiles: (files) => ({ files, Close: () => win.closedDiffs.push(files) }) },
    Layout: {
      OpenSettings: (id) => win.opened.push({ settings: id }),
      OpenPanel: (id, options) => win.opened.push({ id, ...options }),
    },
    Store: store,
    Menu: {
      OpenAsync: async (spec) => {
        win.menus.push(spec);
        return win.menuAnswer;
      },
    },
    Tabs: { List: () => tabs, Focus: (id) => win.opened.push({ focused: id }) },
    Toast: { Error: (text) => win.toasts.push(text), Success: () => {}, Show: (spec) => {
      win.shown.push(spec);
      return { Dismiss: () => win.dismissed.push(spec) };
    } },
  };
  const place = (name) => (spec) => {
    win[name] = spec;
    return { Refresh: () => {} };
  };
  win.ctrl = initMod.createWindowController({
    GetService: (name) => services[name],
    FocusChanged: win.focus,
    AddCommand: (cmd) => {
      win.commands[cmd.id] = cmd;
    },
    AddDialog: place('dialog'),
    AddSettingsPage: place('page'),
    AddPanel: place('panel'),
  }, makeMockUi());
  win.settings = () => win.page.render();
  win.side = (directory) => win.panel.render({}, { directory });
  return win;
}

const item = (name, more) => ({
  id: `team:p/skills/${name}`, kind: 'skill', name, description: '', selected: true, published: true, loaded: true, collision: null, warnings: [], ...more,
});
const plugin = (more) => ({ id: 'team:p', name: 'p', displayName: 'P', repoKey: 'r1', checked: true, indeterminate: false, whole: true, items: [], pausedScripts: [], unsupported: [], ...more });
const repository = (more) => ({ key: 'r1', name: 'team', url: 'https://example.com/team.git', branch: '', local: false, kind: 'ok', text: 'up to date', error: '', ...more });

const MINUTE = 60 * 1000;

// The app half with its timers held: the delays it set, and `fire` to run one. answer(method, input): the server's.
function openApp(answer, { onEvent, store } = {}) {
  const app = { calls: [], intervals: [], timeouts: [], cleared: [] };
  let next = 1;
  const add = (list) => (fn, ms) => {
    const timer = { id: next++, fn, ms };
    list.push(timer);
    return timer.id;
  };
  const remove = (list) => (id) => {
    app.cleared.push(id);
    const at = list.findIndex((t) => t.id === id);
    if (at >= 0) {
      list.splice(at, 1);
    }
  };
  app.ctrl = appMod.createAppController({
    GetService: (name) => {
      if (name === 'Store') {
        return store;
      }
      assert.equal(name, 'Server');
      return {
        OnEvent: onEvent,
        RpcAsync: async (_id, method, input) => {
          app.calls.push(input.startup ? `${method}:startup` : input.timed ? `${method}:timed` : method);
          const output = await answer(method, input);
          return output.error ? output : { json: { output } };
        },
      };
    },
  }, {
    setIntervalFn: add(app.intervals),
    clearIntervalFn: remove(app.intervals),
    setTimeoutFn: add(app.timeouts),
    clearTimeoutFn: remove(app.timeouts),
  });
  // Runs the pending timeout of that delay.
  app.fire = async (ms) => {
    const at = app.timeouts.findIndex((t) => t.ms === ms);
    assert.ok(at >= 0, `no timeout of ${ms} ms in ${app.timeouts.map((t) => t.ms)}`);
    const [timer] = app.timeouts.splice(at, 1);
    app.calls.length = 0;
    timer.fn();
    await settled();
  };
  return app;
}

const stateOf = (more) => ({ configError: null, syncMs: 30 * MINUTE, checkMs: 5 * MINUTE, repositories: [{ key: 'r1', kind: 'ok' }], ...more });

test('app.js syncs at startup, times the syncs as the server says, and reacts to stateChanged', async () => {
  const stateChanged = makeEvent();
  let state = stateOf({ repositories: [{ key: 'r1', kind: 'offline' }] });
  const app = openApp((method) => (method === 'getState' ? state : { ok: true }), {
    onEvent: (id) => {
      assert.equal(id, 'rpc.team-plugins.stateChanged');
      return stateChanged;
    },
  });
  await app.ctrl.startupPromise;
  assert.deepEqual(app.calls, ['syncNow:startup', 'getState']);
  assert.deepEqual(app.intervals.map((t) => t.ms), [30 * MINUTE]);
  assert.deepEqual(app.timeouts.map((t) => t.ms), [5 * MINUTE, 5 * MINUTE], 'the next question, and the offline retry');

  state = stateOf({ syncMs: 0 });
  stateChanged.emit({ generation: 2 });
  await settled();
  assert.equal(app.ctrl.getSyncMs(), 0);
  assert.equal(app.intervals.length, 0);
  assert.equal(app.timeouts.length, 1, 'only the next question');
  app.ctrl.dispose();
  assert.equal(app.timeouts.length, 0);
});

for (const [name, syncMs] of [['a week', 10080 * MINUTE], ['an hour', 60 * MINUTE]]) {
  test(`app.js keeps a timer of ${name} through repeated questions, and replaces a changed one at once`, async () => {
    let state = stateOf({ syncMs });
    const app = openApp((method) => (method === 'getState' ? state : {}));
    await app.ctrl.startupPromise;
    const [first] = app.intervals;
    for (let i = 0; i < 3; i++) {
      await app.fire(5 * MINUTE);
      assert.deepEqual(app.calls, ['getState']);
    }
    assert.deepEqual(app.intervals, [first]);
    assert.ok(!app.cleared.includes(first.id));

    state = stateOf({ syncMs: 15 * MINUTE });
    await app.fire(5 * MINUTE);
    assert.deepEqual(app.calls, ['getState', 'syncNow:timed', 'getState']);
    assert.deepEqual(app.intervals.map((t) => t.ms), [15 * MINUTE]);
    state = stateOf({ syncMs: 0 });
    await app.fire(5 * MINUTE);
    assert.deepEqual(app.calls, ['getState'], 'turned off: nothing to sync');
    assert.equal(app.intervals.length, 0);
    app.ctrl.dispose();
  });
}

test('app.js keeps the time of the offline retry while a repository stays offline', async () => {
  let kind = 'offline';
  const app = openApp((method) => (method === 'getState' ? stateOf({ syncMs: 10080 * MINUTE, checkMs: 7, repositories: [{ kind }] }) : {}));
  await app.ctrl.startupPromise;
  const [check, retry] = app.timeouts;
  assert.deepEqual([check.ms, retry.ms], [7, 7], 'the delay of the server');
  app.timeouts.splice(0, 1);
  check.fn();
  await settled();
  await app.ctrl.refreshSchedule();
  assert.ok(app.timeouts.includes(retry), 'the same retry, not a later one');
  assert.ok(!app.cleared.includes(retry.id));

  // it runs, and since the repository is still offline, again later
  app.timeouts.splice(app.timeouts.indexOf(retry), 1);
  app.calls.length = 0;
  retry.fn();
  await settled();
  assert.deepEqual(app.calls, ['syncNow:timed', 'getState']);
  assert.equal(app.timeouts.length, 2);
  kind = 'ok';
  await app.ctrl.refreshSchedule();
  assert.equal(app.timeouts.length, 1, 'nothing offline: no retry');
  app.ctrl.dispose();
});

test('init.js registers settings page, command, dialog and drives RPC actions', async () => {
  const stateChanged = makeEvent();
  const rpcCalls = [];
  const openedDialogs = [];
  const closedDialogs = [];
  let settingsPage = null;
  const commands = {};
  let diffDialog = null;
  let openedSettingsId = null;
  let branchAnswer = 'main';
  const menus = [];

  const sampleState = {
    generation: 1,
    configError: null,
    configFile: '/cfg/team-plugins.json',
    repositories: [repository({ branch: 'main' })],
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
        repoKey: 'r1',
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
              return { json: { output: served(method, input, sampleState) } };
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
      if (name === 'Menu') {
        return { OpenAsync: async (spec) => { menus.push(spec); return null; } };
      }
      if (name === 'Tabs') {
        return { List: () => [{ id: 't1', directory: '/proj/alpha' }, { id: 't2', directory: '/proj/beta' }] };
      }
      throw new Error(`Unexpected service ${name}`);
    },
    AddCommand: (cmd) => { commands[cmd.id] = cmd; },
    AddPanel: () => ({ Refresh: () => {} }),
    AddDialog: (dlg) => { diffDialog = dlg; },
    AddSettingsPage: (page) => {
      settingsPage = { ...page, Refresh: () => {} };
      return settingsPage;
    },
  };

  const ui = makeMockUi();
  const ctrl = initMod.createWindowController(ctx, ui);

  commands['open-settings'].run();
  assert.equal(openedSettingsId, 'team-plugins');

  await ctrl.loadState();
  const tree = settingsPage.render();
  assert.equal(tree.type, 'col');
  // The script is under its plugin and its repository, open without a click; the dialog names all three.
  assert.deepEqual(rowLabels(tree).slice(0, 4), [
    'team, 1 paused · up to date · main, open', 'Review, 1 paused, open', 'scripts/a.sh, paused · script', 'code-review, not published yet · skill',
  ]);
  assert.ok(rowLabels(tree).includes('reviewer, agent · not converted'));

  // Verify diff dialog renders ui.diffView with full-height layout, cached DiffDocument, repo title, and bound Accept key.
  await ctrl.handleShowDiff(sampleState.pausedScripts[0]);
  assert.equal(openedDialogs.length, 1);
  assert.equal(openedDialogs[0].id, 'viewer');
  const diffTree = diffDialog.render({}, { data: openedDialogs[0].data });
  assert.equal(diffTree.props.w, 'full');
  assert.equal(diffTree.props.h, 'full');
  assert.equal(diffTree.children[0].children[0].props.content, 'team / review: scripts/a.sh');
  const diffNode = diffTree.children.find((c) => c.type === 'diffView');
  assert.ok(diffNode);
  assert.equal(diffDialog.render({}, {}).children.find((c) => c.type === 'diffView').props.diff, diffNode.props.diff, 'the same document at each drawing');
  assert.equal(diffNode.props.grow, 1);
  assert.equal(diffNode.props.diff.files[0].before, 'old');
  const actionsRow = diffTree.children.find((c) => c.type === 'row');
  const acceptBtn = actionsRow.children.find((c) => c.props.text === 'Accept');
  const SCOPE = 'Accepting it counts for every project that uses it.';
  assert.ok(allNodes(diffTree).some((n) => n.props.content === SCOPE));
  // in the row's menu, which has no tooltips: its title says how far it reaches
  byKey(tree, 'script:r1:review/script/scripts/a.sh:more').props.onPress();
  assert.deepEqual(menus.at(-1).items.map((item) => item.title), ['Accept for all projects']);
  await acceptBtn.props.onPress();
  const acceptCall = rpcCalls.find((c) => c.method === 'acceptPaused');
  assert.deepEqual(acceptCall.input, {
    ids: ['r1:review/script/scripts/a.sh'],
    expectedKeys: { 'r1:review/script/scripts/a.sh': 'script:deadbeef' },
  });
  assert.equal(diffNode.props.diff.closed, true);

  await ctrl.handleSync();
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
      if (name === 'Menu') {
        return {};
      }
      if (name === 'Tabs') {
        return { List: () => [] };
      }
      throw new Error(`Unexpected service ${name}`);
    },
    AddCommand: () => {},
    AddDialog: () => {},
    AddPanel: () => ({ Refresh: () => {} }),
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
  let failing = ['syncNow', 'getState'];
  const app = openApp((method) => (failing.includes(method) ? { error: 'server not ready' } : stateOf({ checkMs: 0 })));
  await app.ctrl.startupPromise;
  assert.equal(app.intervals.length, 0);

  // The startup sync never went through: it is sent again. Without an answer, the delay is the app's own.
  failing = ['getState'];
  await app.fire(5 * MINUTE);
  assert.deepEqual(app.calls, ['syncNow:startup', 'getState']);
  assert.equal(app.intervals.length, 0);

  // Only the state is missing now.
  failing = [];
  await app.fire(5 * MINUTE);
  assert.deepEqual(app.calls, ['getState']);
  assert.deepEqual(app.intervals.map((t) => t.ms), [30 * MINUTE]);
  assert.equal(app.timeouts.length, 1);
  app.ctrl.dispose();
});

test('app.js starts automatic sync once an invalid team-plugins.json is fixed', async () => {
  let invalid = true;
  const configError = { file: 'team-plugins.json', message: 'bad JSON' };
  const app = openApp((method) => {
    if (method === 'syncNow') {
      return { results: [], configError: invalid ? configError : null };
    }
    return invalid ? { configError, checkMs: 5 * MINUTE, repositories: [] } : stateOf();
  });
  await app.ctrl.startupPromise;
  await app.fire(5 * MINUTE); // still invalid
  assert.equal(app.intervals.length, 0);

  invalid = false;
  await app.fire(5 * MINUTE);
  assert.deepEqual(app.calls, ['syncNow:startup', 'getState'], 'the startup sync was never done');
  assert.deepEqual(app.intervals.map((t) => t.ms), [30 * MINUTE]);

  // Broken later: the timer in place stays.
  const [timer] = app.intervals;
  invalid = true;
  await app.ctrl.refreshSchedule();
  invalid = false;
  await app.fire(5 * MINUTE);
  assert.deepEqual(app.calls, ['getState']);
  assert.deepEqual(app.intervals, [timer]);
  app.ctrl.dispose();
});

test('app.js starts the timer after the first repository is added, without an event', async () => {
  let state = stateOf({ syncMs: 0, repositories: [] });
  const app = openApp((method) => (method === 'getState' ? state : {}));
  await app.ctrl.startupPromise;
  await app.fire(5 * MINUTE); // still no repository
  assert.deepEqual(app.calls, ['getState'], 'asks for the state only: no sync');
  assert.equal(app.intervals.length, 0);

  state = stateOf({ syncMs: 60 * MINUTE });
  await app.fire(5 * MINUTE);
  assert.deepEqual(app.calls, ['getState', 'syncNow:timed', 'getState']);
  assert.deepEqual(app.intervals.map((t) => t.ms), [60 * MINUTE]);
  app.ctrl.dispose();
});

test('init.js wraps long errors, and keeps a long reason in the tooltip', async () => {
  const long = 'x'.repeat(300);
  const answer = {
    repositories: [repository({ kind: 'error', text: 'error', error: `git failed: ${long}` })],
    plugins: [plugin({ unsupported: [{ id: 'a', name: 'a', kind: 'agent', reason: long }] })],
  };
  const win = openWindow(async () => answer);
  await win.ctrl.loadState();
  byKey(win.settings(), 'repo:r1').props.onPress(); // repositories start folded
  byKey(win.settings(), 'plugin:team:p').props.onPress();
  const wrapped = () => allNodes(win.settings()).filter((n) => n.type === 'text' && n.props.content.includes(long)).map((n) => n.props);
  assert.deepEqual(wrapped().map((p) => [p.wrap, p.w, p.color]), [[true, 'full', 'status-danger']], 'the error, under its row');
  assert.ok(byKey(win.settings(), 'item:a').props.help.includes(long));

  answer.configError = { file: `/${long}`, message: 'bad JSON' };
  await win.ctrl.loadState();
  assert.deepEqual(wrapped().map((p) => [p.wrap, p.w]), [[true, 'full']]);
  const keys = allNodes(win.settings()).map((n) => n.props.key);
  assert.ok(!keys.some((key) => /add|sync/.test(key || '')), 'a broken team-plugins.json blocks changes: nothing offers one');
  win.ctrl.dispose();
});

test('the rows: repository, plugin, paused scripts, items, then what is not loaded', () => {
  const state = {
    repositories: [repository({ branch: 'main' }), repository({ key: 'r2', name: 'other', kind: 'error', text: 'error', error: 'no access' })],
    plugins: [
      plugin({
        pausedScripts: [{ id: 's', rel: 'scripts/a.sh', reason: 'added' }],
        items: [item('one', { description: 'First.' })],
        unsupported: [
          { id: 'ag', kind: 'agent', name: 'reviewer', state: 'Not converted', reason: 'Needs an OpenCode version' },
          { id: 'm', kind: 'mcp', name: 'lint', reason: 'MCP servers are not loaded' },
          { id: 'ru', kind: 'rule', name: 'style', reason: 'Manual rules (only alwaysApply: true rules load)' },
          { id: 'old', kind: 'rule', name: 'was', reason: 'Manual rules (only alwaysApply: true rules load)', selected: true, loaded: true },
          { id: 'here', kind: 'rule', name: 'shadowed', reason: 'Manual rules (only alwaysApply: true rules load)', selected: true, published: true },
        ],
      }),
      plugin({ id: 'other:q', displayName: 'Q', repoKey: 'r2' }),
    ],
  };
  const rows = treeRows(state, { isOpen: (key) => key.startsWith('repo:') || key === 'plugin:team:p' });
  assert.deepEqual(rows.map((r) => [r.depth, r.name, r.detail, r.tone, Boolean(r.box)]), [
    [0, 'team', '1 paused · up to date · main', '', false],
    [1, 'P', '1 paused', 'paused', true],
    [2, 'scripts/a.sh', 'paused · script', 'paused', false],
    [2, 'one', 'skill', '', true],
    [2, 'reviewer', 'agent · not converted', 'faint', false],
    [2, 'lint', 'MCP server · not supported', 'faint', false],
    [2, 'style', 'rule · not always applied', 'faint', false],
    [2, 'was', 'rule · its previous version is loaded', 'faint', true],
    [2, 'shadowed', 'rule · not always applied', 'faint', true],
    [0, 'other', 'error', 'danger', false],
    [1, 'Q', '', '', true],
  ]);
  assert.equal(rows[0].help, 'https://example.com/team.git');
  assert.equal(rows[3].help, 'First.');
  assert.equal(rows[4].help, 'Not converted. Needs an OpenCode version');
  assert.equal(rows[9].error, 'no access');
  assert.deepEqual(rows.filter((r) => r.actions.length > 0).map((r) => [r.name, r.actions.map((a) => a.title)]), [
    ['team', ['Sync', 'Remove']], ['scripts/a.sh', ['Show changes', 'Accept for all projects']], ['other', ['Sync', 'Remove']],
  ]);
  const folded = treeRows(state, { isOpen: () => false, isSyncing: (key) => key === 'r2' });
  assert.deepEqual(folded.map((r) => r.detail), ['1 paused · up to date · main', 'updating…']);
});

test('the rows of repositories: when a managed one was synced, and a local clone with Remove only', () => {
  const now = new Date(2026, 11, 24, 18, 0);
  const at = (...args) => new Date(2026, ...args).toISOString();
  const rows = treeRows({
    repositories: [
      repository({ syncedAt: at(11, 24, 9, 5) }),
      repository({ key: 'r2', name: 'b', kind: 'offline', text: 'offline', syncedAt: at(10, 3, 9, 5), error: 'no network' }),
      repository({ key: 'r3', name: 'c', local: true, url: undefined, path: '/home/me/team', kind: 'local', text: 'local clone' }),
    ],
    plugins: [],
  }, { isOpen: () => false, now });
  assert.deepEqual(rows.map((r) => [r.detail, r.tone]), [
    ['up to date · synced 09:05', ''], ['offline · synced Nov 3', ''], ['local clone', ''],
  ]);
  assert.equal(rows[2].help, '/home/me/team');
  assert.deepEqual(rows[2].actions.map((a) => a.id), ['remove']);
});

test('the row of a repository whose clone is not on the requested branch names both', () => {
  const elsewhere = (key, kind, text, more) => repository({ key, name: key, kind, text, onBranch: 'main', requestedBranch: 'topic', ...more });
  const rows = treeRows({
    repositories: [
      elsewhere('r1', 'pending', 'waiting to switch', { branch: 'topic' }),
      elsewhere('r2', 'error', 'error', { branch: 'topic', error: 'no such branch' }),
      elsewhere('r3', 'waiting', 'Update available'),
      repository({ key: 'r4', name: 'r4', branch: 'topic' }),
    ],
    plugins: [],
  }, { isOpen: () => false });
  assert.deepEqual(rows.map((r) => [r.detail, r.tone, r.error]), [
    ['waiting to switch · main (topic requested)', '', ''],
    ['error · main (topic requested)', 'danger', 'no such branch'],
    ['Update available · main (topic requested)', '', ''],
    ['up to date · topic', '', ''],
  ]);
});

test('init.js adds a local clone with the folder picker, says a removal keeps the folder, and sets the interval', async () => {
  const answer = {
    configError: null,
    updateIntervalMinutes: 45,
    repositories: [repository({ local: true, path: '/home/me/team', kind: 'local', text: 'local clone' })],
    plugins: [],
  };
  const win = openWindow(async (method) => (method === 'getState' ? answer : {}));
  await win.ctrl.loadState();

  const select = () => byKey(win.settings(), 'interval').props;
  assert.equal(select().value, '45');
  assert.deepEqual(select().options.map((o) => o.label), [
    'Off', '5 minutes', '15 minutes', '30 minutes', '45 minutes', '1 hour', '4 hours', '1 day', '1 week',
  ]);
  assert.equal(byKey(win.side('/proj'), 'interval'), undefined);
  await settled(); // the panel's own answer
  assert.ok(byKey(win.side('/proj'), 'rows'));
  assert.equal(byKey(win.side('/proj'), 'interval'), undefined, 'the list is in the settings page only');
  await select().onChange({ value: '0' });
  assert.deepEqual(win.calls.filter((c) => c.method === 'setUpdateInterval').map((c) => c.input), [{ minutes: 0 }]);
  answer.updateIntervalMinutes = 60;
  await win.ctrl.loadState();
  assert.equal(select().options.length, 8, 'the usual choices alone');

  const added = () => win.calls.filter((c) => c.method === 'addLocalRepository').map((c) => c.input);
  const add = async () => {
    win.menuAnswer = 'clone';
    await byKey(win.settings(), 'repositories:add').props.onPress();
    await settled();
    win.settings();
    await settled();
  };
  win.picked = null;
  await add();
  assert.deepEqual(win.menus.at(-1).items.map((item) => item.title), ['Team repository…', 'Local clone…']);
  assert.deepEqual(added(), [], 'cancelled');
  win.picked = '/home/me/other';
  await add();
  assert.deepEqual(added(), [{ path: '/home/me/other' }]);
  assert.deepEqual(win.pickers, ['Add local clone', 'Add local clone']);

  await win.ctrl.handleRemoveRepository(answer.repositories[0]);
  assert.match(win.confirms.at(-1).body, /\/home\/me\/team.*stay on disk/);

  answer.configError = { file: 'f', message: 'bad' };
  await win.ctrl.loadState();
  assert.equal(byKey(win.settings(), 'repositories:add'), undefined, 'a broken team-plugins.json blocks changes');
  win.ctrl.dispose();
});

test('a local clone is never being updated, and a conflict is as visible as an error', () => {
  const rows = treeRows({
    repositories: [
      repository({ key: 'r1', local: true, path: '/home/me/team', kind: 'local', text: 'local clone' }),
      repository({ key: 'r2', name: 'b', kind: 'conflict', text: 'updates paused: conflict' }),
      repository({ key: 'r3', name: 'c', kind: 'error', text: 'error' }),
      repository({ key: 'r4', name: 'd', kind: 'hidden', text: 'same name: not loaded', problem: true }),
    ],
    plugins: [],
  }, { isOpen: () => false, isSyncing: (key) => key === 'r1' });
  assert.deepEqual(rows.map((r) => [r.detail, r.tone]), [
    ['local clone', ''], ['updates paused: conflict', 'danger'], ['error', 'danger'], ['same name: not loaded', ''],
  ]);
});

test('a row says when what is ticked is not what runs', () => {
  const cases = [
    [{}, 'skill', /^$/],
    [{ published: false, loaded: false }, 'not published yet · skill', /Not published yet: cannot fetch/],
    [{ loaded: false, collision: { winner: 'other:p' } }, 'name already used · skill', /other:p has the same name/],
    [{ collision: { winner: 'other:p' } }, 'name already used · skill', /^Still loaded, until other:p takes its name/],
    [{ published: false, loaded: false, collision: { winner: 'other:p' } }, 'not published yet · name already used · skill', /cannot fetch\nother:p has the same name/],
    [{ published: false, loaded: false, held: true }, 'script to accept · skill', /^Accept its paused script first\.$/],
    [{ published: false, loaded: false, held: true, heldSkill: 'lint' }, 'script to accept · skill', /^Tick “lint”, the skill its script belongs to\.$/],
    [{ loaded: false, description: 'What it does.' }, 'not loaded in this project · skill', /tries again\.\nWhat it does\.$/],
    [{ held: true }, 'skill', /^$/],
    [{ loaded: false }, 'not loaded in this project · skill', /reload failed/],
    [{ selected: false }, 'still loaded · skill', /Not chosen any more/],
    [{ selected: false, loaded: false }, 'skill', /^$/],
    [{ selected: false, published: false, loaded: false }, 'skill', /^$/],
    [{ warnings: ['Shell syntax'] }, 'warning · skill', /^Shell syntax$/],
  ];
  for (const [more, detail, help] of cases) {
    const state = { repositories: [repository({ error: 'cannot fetch' })], plugins: [plugin({ items: [item('one', more)] })] };
    const row = treeRows(state, { isOpen: () => true }).at(-1);
    assert.equal(row.detail, detail);
    assert.match(row.help, help);
    assert.equal(row.tone, detail === 'skill' ? '' : 'warning');
  }
});

test('the checkbox of a plugin says what was chosen, and a click on it', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const configFile = path.join(root, 'team-plugins.json');
  const url = makeTestRepo(path.join(root, 'team.git'), { name: 'team' });
  const dataDir = path.join(root, 'data');
  const write = (enabled, excluded) => choose(dataDir, { enabled, excluded });
  fs.writeFileSync(configFile, JSON.stringify({ repositories: [url] }));
  const manager = inProject(managerLib.createManager({ configFile, dataDir, home: path.join(root, 'home') }));
  await manager.syncNow();
  const P = 'team:review';
  const items = (await manager.getState()).plugins.find((p) => p.id === P).items.map((i) => i.id);
  assert.equal(items.length, 3);
  const cases = [
    // chosen: enabled, excluded -> ticked, dash, detail, tooltip; then a click -> enabled, excluded
    ['the whole plugin', [P], [], true, false, '0/3', undefined, [], [P]], // unticked in the project: a choice
    ['the whole plugin, one left out', [P], [items[0]], false, true, '0/3', /will come on by themselves/, [P], []],
    ['some items', [items[0]], [], false, true, '0/3', /will not come on by themselves/, [P], []],
    ['every item, one by one', items, [], false, true, '0/3', /will not come on by themselves/, [P], []],
    ['nothing', [], [], false, false, '0/3', undefined, [P], []],
  ];
  for (const [what, enabled, excluded, checked, dash, detail, help, thenEnabled, thenExcluded] of cases) {
    write(enabled, excluded);
    const win = openWindow((method, input) => manager[method](input));
    await win.ctrl.loadState('/proj'); // only the panel of a project has boxes
    unfoldRepo(win.side('/proj')); // repositories start folded: a mark unfolds them
    const box = byKey(win.side('/proj'), `plugin:${P}:box`).props;
    assert.deepEqual([box.checked, box.indeterminate], [checked, dash], what);
    assert.ok(help ? help.test(box.help) : box.help === undefined, `${what}: ${box.help}`);
    const label = `Review (test)${detail ? `, ${detail}` : ''}, `; // open when something is ticked: no project loads it here
    assert.ok(rowLabels(win.side('/proj')).includes(`${label}${what === 'nothing' ? 'folded' : 'open'}`), what);
    await box.onChange({ checked: !box.checked });
    const now = choicesOf(dataDir);
    assert.deepEqual([now.enabled, now.excluded], [thenEnabled, thenExcluded], `click on: ${what}`);
    win.ctrl.dispose();
  }
});

test('a checkbox sends the location and the project of the state it was drawn from', async (t) => {
  const win = openWindow(async (method, _input, options) => (method === 'getState'
    ? { project: { key: `key-of-${options?.directory}`, directory: options?.directory }, repositories: [repository()], plugins: [plugin()] }
    : {}));
  t.after(() => win.ctrl.dispose());
  win.side('/a');
  win.side('/b');
  await settled();
  const texts = (tree) => JSON.stringify(tree).replaceAll('\u200b', '');
  assert.ok(texts(win.side('/a')).includes('"/a"') && !texts(win.side('/a')).includes('"/b"'), 'the panel names its project');
  unfoldRepo(win.side('/a'));
  const drawn = byKey(win.side('/a'), 'plugin:team:p:box').props;
  win.side('/b'); // another project is in front when the box is pressed
  await drawn.onChange({ checked: false });
  const [sent] = win.calls.filter((c) => c.method === 'toggleItem');
  assert.deepEqual([sent.location, sent.input.project], ['/a', 'key-of-/a']);
});

test('a change that is refused is said, and the panel is read again', async (t) => {
  const win = openWindow(async (method, _input, options) => {
    if (method === 'toggleItem') {
      throw new Error('This change was for another project. Try again.');
    }
    return method === 'getState' ? { project: { key: 'k', directory: options?.directory }, repositories: [repository()], plugins: [plugin()] } : {};
  });
  t.after(() => win.ctrl.dispose());
  await win.ctrl.loadState('/a');
  unfoldRepo(win.side('/a'));
  const asked = () => win.calls.filter((c) => c.method === 'getState').length;
  const before = asked();
  await byKey(win.side('/a'), 'plugin:team:p:box').props.onChange({ checked: false });
  win.side('/a');
  await settled();
  assert.deepEqual([win.toasts, asked()], [['This change was for another project. Try again.'], before + 1]);
});

test('a plugin with nothing that can load can be chosen for its future items', () => {
  const state = { repositories: [repository()], plugins: [plugin({ checked: false, unsupported: [{ id: 'a', kind: 'agent', name: 'a', reason: 'x' }] })] };
  assert.deepEqual(treeRows(state, { isOpen: () => true })[1].box, { id: 'team:p', checked: false, indeterminate: false, help: '' });
});

test('the settings page and the panel share folding, and the panel asks for its own project', async () => {
  const win = openWindow(async (method, _input, options) => (method === 'getState'
    ? { repositories: [repository()], plugins: [plugin({ items: [item('one', options ? { kind: 'rule' } : {})] })] }
    : {}));
  assert.match(JSON.stringify(win.settings()), /Loading/);
  win.side('/proj');
  await settled();
  assert.deepEqual(win.calls.map((c) => [c.method, c.location]), [['getState', ''], ['getState', '/proj']]);
  assert.deepEqual(rowLabels(win.settings()), ['team, up to date, folded']);
  unfoldRepo(win.settings());
  assert.deepEqual(rowLabels(win.settings()), ['team, up to date, open', 'P, folded']);
  const row = () => byKey(win.settings(), 'plugin:team:p').props;
  row().onPress();
  assert.deepEqual(rowLabels(win.settings()), ['team, up to date, open', 'P, open', 'one, skill']);
  assert.deepEqual(rowLabels(win.side('/proj')), ['team, up to date, open', 'P, open', 'one, rule']);
  row().onKey({ keyName: 'ArrowLeft' });
  assert.equal(rowLabels(win.side('/proj')).length, 2);
  row().onKey({ keyName: 'ArrowRight' });
  assert.equal(rowLabels(win.side('/proj')).length, 3);

  // A change is asked for again by the place that is drawn, once; the other one costs nothing.
  win.calls.length = 0;
  win.stateChanged.emit({ generation: 2 });
  await settled();
  win.side('/proj');
  win.side('/proj');
  await settled();
  assert.deepEqual(win.calls.filter((c) => c.method === 'getState').map((c) => c.location), ['/proj']);
  assert.equal(rowLabels(win.settings()).length, 3, 'still open after a redraw');
  win.ctrl.dispose();
});

test('a change that comes while the state is read is read again', async () => {
  let release;
  let text = 'not synced yet';
  let held = true;
  const win = openWindow(async (method) => {
    const answer = { repositories: [repository({ text })], plugins: [] };
    if (method === 'getState' && held) {
      held = false;
      await new Promise((resolve) => { release = resolve; });
    }
    return answer;
  });
  win.settings();
  await settled();
  text = 'up to date';
  win.stateChanged.emit({ generation: 2 });
  await settled();
  release();
  await settled();
  win.settings(); // OpenCode draws again after a Refresh
  await settled();
  assert.deepEqual(rowLabels(win.settings()), ['team, up to date, folded']);
  win.ctrl.dispose();
});

test('the tree opens at what becomes marked, and a row that the user closed stays closed until something else is', async () => {
  const held = (id) => item(id, { published: false, loaded: false, held: true });
  let items = [item('a')];
  let inProject = [];
  const win = openWindow(async (_method, _input, options) => ({
    repositories: [repository()], plugins: [plugin({ items: [...items, ...(options ? inProject : [])] })],
  }));
  const isOpen = (key, tree = win.settings()) => rowLabels(tree).some((l) => l.startsWith(key) && l.endsWith(', open'));
  const press = (key) => byKey(win.settings(), key).props.onPress();
  const sync = () => win.ctrl.loadState();
  await sync();
  assert.deepEqual([isOpen('team'), isOpen('P')], [false, false], 'nothing is marked');

  items = [item('a'), held('b')];
  await sync();
  assert.deepEqual([isOpen('team'), isOpen('P')], [true, true], 'the repository too');
  press('plugin:team:p');
  await sync();
  assert.equal(isOpen('P'), false, 'closed by the user');
  win.side('/proj');
  await settled();
  assert.equal(isOpen('P', win.side('/proj')), false, 'the panel shows the same mark');

  items = [item('a'), held('b'), item('c', { warnings: ['Shell syntax'] })];
  await sync();
  assert.equal(isOpen('P'), true, 'something else is marked');
  press('plugin:team:p');
  items = [item('a'), item('b')];
  await sync();
  assert.equal(isOpen('P'), false);
  items = [item('a'), held('b')];
  await sync();
  assert.equal(isOpen('P'), true, 'marked again');

  press('plugin:team:p');
  inProject = [item('d', { loaded: false, collision: { winner: 'other:p' } })];
  win.side('/proj');
  await settled();
  assert.equal(isOpen('P', win.side('/proj')), true, 'marked in this project only');
  win.ctrl.dispose();
});

test('the buttons of a row, its right-click menu, and the sync of one repository', async () => {
  let finish;
  const win = openWindow(async (method) => {
    if (method === 'syncNow') {
      await new Promise((resolve) => { finish = resolve; });
    }
    return { repositories: [repository()], plugins: [plugin({ pausedScripts: [{ id: 's', componentKey: 'k', rel: 'a.sh', reason: 'changed' }] })] };
  });
  await win.ctrl.loadState();
  const tree = win.settings();
  const shown = (key) => allNodes(tree).find((n) => n.type === 'row' && n.children.some((c) => c?.props.key === key)).props.revealOnHover;
  assert.equal(shown('repo:r1:more'), true);
  assert.equal(shown('script:s:more'), true);
  assert.equal(byKey(tree, 'script:s:diff').props.text, 'Show changes', 'its button always shows');
  assert.equal(byKey(tree, 'script:s:accept'), undefined, 'in the menu');
  assert.equal(byKey(tree, 'repo:r1').props.hoverGroup, true);
  assert.equal(byKey(tree, 'plugin:team:p').props.onContextMenu, undefined);

  win.menuAnswer = 'accept';
  await byKey(tree, 'script:s').props.onContextMenu({ x: 5, y: 6 });
  assert.deepEqual([win.menus[0].x, win.menus[0].y, win.menus[0].items.map((i) => i.title)], [5, 6, ['Show changes', 'Accept for all projects']]);
  assert.deepEqual(win.calls.find((c) => c.method === 'acceptPaused').input, { ids: ['s'], expectedKeys: { s: 'k' } });

  await win.ctrl.loadState();
  const menuOfRepo = async () => {
    byKey(win.settings(), 'repo:r1:more').props.onPress();
    await settled();
    return win.menus.at(-1).items;
  };
  win.menuAnswer = 'sync';
  await menuOfRepo();
  assert.deepEqual(rowLabels(win.settings())[0], 'team, 1 paused · updating…, open');
  win.menuAnswer = null;
  assert.equal((await menuOfRepo()).find((item) => item.id === 'sync').enabled, false);
  finish();
  await settled();
  assert.deepEqual(win.calls.find((c) => c.method === 'syncNow').input, { repoKeys: ['r1'] });
  await win.ctrl.loadState();
  assert.equal(rowLabels(win.settings())[0], 'team, 1 paused · up to date, open');
  win.ctrl.dispose();
});

test('the panel opens beside the session in front, and says that it needs one', () => {
  const cases = [
    [],
    [{ id: 'a', active: true, directory: os.homedir() }], // the unsent chat that OpenCode opens by itself
    [{ id: 'a', active: true, directory: '/project' }],
    [{ id: 'a', active: true, directory: '/project' }, { id: 'b', active: false, directory: '/project', sessionId: 's2' }],
  ];
  for (const tabs of cases) {
    const win = openWindow(async () => ({}), { tabs });
    win.commands['open-panel'].run();
    assert.deepEqual(win.opened, []);
    assert.equal(win.toasts[0], 'Open a chat in your project and send a first message. The Team Plugins panel shows beside it.');
    win.ctrl.dispose();
  }
  const win = openWindow(async () => ({}), { tabs: [{ id: 'a', active: false, sessionId: 's1' }, { id: 'b', active: true, sessionId: 's2' }] });
  byKey(win.page.renderActions(), 'open-panel').props.onPress();
  assert.deepEqual(win.opened, [{ focused: 'b' }, { id: win.panel.id, sessionId: 's2' }]);
  win.ctrl.dispose();
});

test('the panel of a project that was just opened waits for its plugin instead of showing an error', async () => {
  let ready = false;
  const win = openWindow(async () => {
    if (!ready) {
      throw new Error('RPC is unavailable: team-plugins');
    }
    return { repositories: [repository()], plugins: [] };
  });
  win.side('/new');
  await settled();
  const waiting = JSON.stringify(win.side('/new'));
  assert.match(waiting, /Loading/);
  assert.doesNotMatch(waiting, /unavailable/);
  assert.equal(win.calls.length, 1, 'drawing again asks nothing');
  ready = true;
  await new Promise((resolve) => setTimeout(resolve, 600));
  win.side('/new');
  await settled();
  assert.deepEqual(rowLabels(win.side('/new')), ['team, up to date, folded']);
  win.ctrl.dispose();
});

test('a panel that cannot be read again does not block changes once team-plugins.json is fixed', async () => {
  let broken = true;
  const win = openWindow(async (method, _input, options) => {
    if (method !== 'getState') {
      return {};
    }
    if (broken) {
      return { configError: { file: 'f', message: 'bad JSON' } };
    }
    if (options) {
      throw new Error('no answer');
    }
    return { repositories: [repository()], plugins: [plugin()] };
  });
  win.settings();
  win.side('/proj');
  await settled();
  broken = false;
  win.stateChanged.emit({ generation: 2 });
  await settled();
  win.settings();
  win.side('/proj');
  await settled();
  unfoldRepo(win.settings());
  await byKey(win.settings(), 'plugin:team:p:box').props.onChange({ checked: false });
  await win.ctrl.handleRemoveRepository(repository());
  assert.deepEqual(win.calls.map((c) => c.method).filter((m) => /toggle|remove/.test(m)), ['toggleItem', 'removeRepository']);
  const side = win.side('/proj');
  assert.match(JSON.stringify(side), /no answer/);
  assert.doesNotMatch(JSON.stringify(side), /Invalid configuration/);
  assert.equal(byKey(win.settings(), 'repositories:add').props.disabled, false);
  win.ctrl.dispose();
});

test('an empty list says so', async () => {
  const win = openWindow(async () => ({ start: 'repository', repositories: [], plugins: [] }));
  await win.ctrl.loadState();
  assert.match(JSON.stringify(win.settings()), /Add the Git repository that holds your team's plugins/);
  win.ctrl.dispose();
});

test('app.js sends a failed startup sync again after 5 minutes, whatever the interval', async () => {
  for (const syncMs of [10080 * MINUTE, 0]) {
    let working = false;
    const app = openApp((method) => {
      if (method === 'syncNow' && !working) {
        return { error: 'not ready' };
      }
      return method === 'getState' ? stateOf({ syncMs }) : {};
    });
    await app.ctrl.startupPromise;
    assert.deepEqual(app.timeouts.map((t) => t.ms), [5 * MINUTE]);
    working = true;
    await app.fire(5 * MINUTE);
    assert.deepEqual(app.calls, ['syncNow:startup', 'getState']);
    await app.fire(5 * MINUTE);
    assert.deepEqual(app.calls, ['getState'], 'done once');
    app.ctrl.dispose();
  }
});

const marked = (name, mark, more) => item(name, {
  mark, last: { author: 'Alice', date: new Date().toISOString(), subject: 'the subject' }, ...more,
});
const updates = (counts, head = 'a'.repeat(40)) => ({ new: 0, updated: 0, removed: 0, head, ...counts });

test('a marked row has a word and its color, says who changed it, and keeps what a warning says; a pause wins', () => {
  const rows = treeRows({
    repositories: [repository()],
    plugins: [plugin({
      mark: 'updated',
      last: { author: 'Bob', date: '2026-01-02T10:00:00Z', subject: 'all of it' },
      items: [marked('n', 'new'), marked('m', 'updated', { warnings: ['Shell syntax'] }), item('plain')],
      pausedScripts: [{ id: 's', rel: 'a.sh', reason: 'changed' }],
    })],
  }, { isOpen: () => true, now: new Date() });
  const row = (key) => rows.find((r) => r.key === key);
  assert.deepEqual(['plugin:team:p', 'script:s', 'item:team:p/skills/n', 'item:team:p/skills/m', 'item:team:p/skills/plain']
    .map((key) => [row(key).tone, row(key).word?.text || '', row(key).word?.color, row(key).nameColor]), [
    ['paused', '', undefined, undefined], ['paused', '', undefined, undefined], ['', 'new', 'status-success', 'status-success'],
    ['warning', 'updated', 'status-warning', 'status-warning'], ['', '', undefined, undefined],
  ]);
  assert.equal(row('item:team:p/skills/m').detail, 'warning · skill · updated');
  assert.match(row('item:team:p/skills/n').help, /New since you last looked\nLast changed by Alice, \d\d:\d\d: the subject/);
  assert.match(row('plugin:team:p').help, /Updated since you last looked\nLast changed by Bob, Jan 2: all of it/);
  assert.doesNotMatch(row('item:team:p/skills/plain').help, /last/i);
});

test('the tree opens at new and updated rows, not again once folded, again when paused, and Mark all seen folds nothing', async () => {
  let items = [marked('a', 'new'), item('b')];
  let scripts = [];
  let counts = { new: 1 };
  const win = openWindow(async () => ({
    repositories: [repository({ updates: updates(counts) }), repository({ key: 'r2', name: 'other', updates: null })],
    plugins: [plugin({ items, pausedScripts: scripts })],
  }));
  const isOpen = (tree = win.settings()) => rowLabels(tree).some((l) => l.startsWith('P') && l.endsWith(', open'));
  const press = () => byKey(win.settings(), 'plugin:team:p').props.onPress();
  const banner = (tree = win.settings()) => allNodes(tree).find((n) => n.type === 'text' && / (new|updated|removed)\b/.test(n.props.content))?.props.content;
  await win.ctrl.loadState();
  assert.equal(isOpen(), true);
  assert.ok(rowLabels(win.settings()).includes('a, skill · new'), 'the label ends with the mark');
  assert.equal(rowLabels(win.settings())[0], 'team, 1 new · up to date, open');
  const colorOf = (name) => allNodes(win.settings()).find((n) => n.type === 'text' && n.props.content === name).props.color;
  assert.deepEqual([colorOf('a'), colorOf('b')], ['status-success', 'text-strong'], 'the name has the color of its mark, as in Cursor');
  assert.equal(banner(), '1 new');
  press();
  await win.ctrl.loadState();
  assert.equal(isOpen(), false, 'folded by the user');
  win.side('/proj');
  await settled();
  assert.equal(isOpen(win.side('/proj')), false, 'the panel shows what the settings page showed');
  assert.equal(banner(win.side('/proj')), '1 new');

  items = [marked('a', 'new'), marked('b', 'updated')];
  counts = { new: 1, updated: 1, removed: 1 };
  await win.ctrl.loadState();
  assert.equal(isOpen(), true, 'something else is marked');
  assert.equal(banner(), '1 new, 1 updated, 1 removed');

  press();
  scripts = [{ id: 's', rel: 'a.sh', reason: 'changed' }];
  await win.ctrl.loadState();
  assert.equal(isOpen(), true, 'paused');

  await byKey(win.settings(), 'mark-seen').props.onPress();
  assert.deepEqual(win.calls.find((c) => c.method === 'markSeen').input, { seen: { r1: 'a'.repeat(40) } });
  items = [item('a'), item('b')];
  counts = {};
  await win.ctrl.loadState();
  assert.equal(isOpen(), true, 'nothing folds');
  assert.equal(banner(), undefined);
  assert.equal(byKey(win.settings(), 'mark-seen'), undefined);
  win.ctrl.dispose();
});

test('a file opened from Catalog says that it waits under its title', async () => {
  const note = 'This version waits for your review. Until then, the version you accepted before is used.';
  const win = openWindow(async (method) => ({
    getState: { repositories: [repository()], plugins: [plugin({ items: [item('m', { mark: 'updated' }), item('u', { openable: true })] })] }, // a marked one opens the tree
    getItemFile: { title: 'T', about: 'review/opencode/agents/reviewer.md', text: 'content', note },
  }[method] || {}));
  await win.ctrl.loadState();
  await byKey(win.settings(), 'item:team:p/skills/u').props.onPress();
  const drawn = allNodes(win.dialog.render({}, {})).filter((n) => n.type === 'text');
  assert.deepEqual(drawn.map((n) => n.props.content), ['T', 'review/opencode/agents/reviewer.md', note]);
  assert.equal(drawn[2].props.color, 'status-warning');
  win.ctrl.dispose();
});

test('a click on a row opens its changes when it is marked, else its file; the changes stay within reach', async () => {
  const last = { author: 'Alice', date: '2026-01-02T10:00:00Z', subject: 'x' };
  const files = [{ path: 'm/SKILL.md', before: 'a', after: 'b', status: 'modified' }];
  let fail = false;
  const win = openWindow(async (method, input) => {
    if (fail && method.startsWith('getItem')) {
      throw new Error('it is gone');
    }
    return {
      getState: {
        repositories: [repository()],
        plugins: [plugin({
          items: [item('m', { mark: 'updated', last, openable: true }), item('s', { last, openable: true }), item('u', { openable: true })],
          unsupported: [{ id: 'team:p/agents/r', kind: 'agent', name: 'r', reason: 'x', openable: true }, { id: 'team:p/hooks', kind: 'hooks', name: 'h', reason: 'x' }],
        })],
      },
      getItemChanges: { title: 'T', about: 'A', note: 'N', files, seen: input?.id?.endsWith('/m') ? { r1: 'a'.repeat(40) } : null },
      getItemFile: { title: 'T', about: 'review/rules/style.mdc', text: 'content' },
    }[method] || {};
  });
  await win.ctrl.loadState();
  const row = (name) => byKey(win.settings(), `item:team:p/${name}`);
  const actions = async (name) => {
    const more = byKey(win.settings(), `item:team:p/${name}:more`);
    if (!more) {
      return [];
    }
    more.props.onPress();
    await settled();
    return win.menus.at(-1).items.map((item) => item.title);
  };
  const done = (method) => win.calls.filter((c) => c.method === method).map((c) => c.input);
  const offered = [];
  for (const name of ['skills/m', 'skills/s', 'skills/u', 'agents/r', 'hooks']) {
    offered.push(await actions(name));
  }
  assert.deepEqual(offered, [
    ['Show changes', 'Open file'], ['Show last change', 'Open file'], ['Open file'], ['Open file'], [],
  ]);
  const hidden = (name) => allNodes(row(name)).find((n) => 'revealOnHover' in n.props).props.revealOnHover;
  assert.deepEqual([hidden('skills/m'), hidden('skills/s')], [true, true]);
  assert.deepEqual([row('skills/m').props.role, row('hooks').props.role, row('hooks').props.onPress], ['button', 'listitem', undefined]);

  await row('skills/m').props.onPress();
  assert.deepEqual(win.opened, [{ dialog: 'viewer' }]);
  assert.deepEqual(done('markSeen'), [{ seen: { r1: 'a'.repeat(40) }, id: 'team:p/skills/m' }]);
  const drawn = win.dialog.render({}, {});
  assert.deepEqual(allNodes(drawn).filter((n) => n.type === 'text').map((n) => n.props.content), ['T', 'A', 'N']);
  assert.deepEqual(allNodes(drawn).find((n) => n.type === 'diffView').props.diff.files, files);
  assert.deepEqual(allNodes(drawn).filter((n) => n.type === 'button').map((n) => n.props.text), ['Close']);
  allNodes(drawn).find((n) => n.type === 'button').props.onPress();
  assert.deepEqual([win.opened.at(-1), win.closedDiffs], [{ dialog: '' }, [files]]);

  await row('skills/u').props.onPress();
  assert.deepEqual(done('getItemFile'), [{ id: 'team:p/skills/u' }]);
  const code = allNodes(win.dialog.render({}, {})).find((n) => n.type === 'code').props;
  assert.deepEqual([code.content, code.language], ['content', 'md'], 'a rule is colored as Markdown');
  win.dialog.onDismiss();
  assert.doesNotThrow(() => win.dialog.render({}, {}));
  await win.ctrl.handleShowChanges({ id: 'team:p/skills/s' });
  assert.equal(done('markSeen').length, 1, 'nothing to mark for a last change');

  fail = true;
  const opened = win.opened.length;
  await row('skills/m').props.onPress();
  assert.deepEqual([win.toasts, win.opened.length, done('markSeen').length], [['it is gone'], opened, 1]);
  win.ctrl.dispose();
});

test('app.js leaves the message of an update to the windows, another one each time', async () => {
  const store = makeStore();
  const value = store.Memory('update-message', null);
  let notices = [];
  const app = openApp((method) => (method === 'getState' ? stateOf() : { notices }), { store });
  await app.ctrl.startupPromise;
  assert.equal(value.Get(), null, 'nothing came');
  notices = [{ repoKey: 'a', text: 'one' }, { repoKey: 'b', text: 'two' }];
  await app.ctrl.runSync({ timed: true });
  const first = value.Get();
  assert.deepEqual(first.lines, ['one', 'two']);
  await app.ctrl.runSync({ timed: true });
  assert.notEqual(value.Get().id, first.id);
  app.ctrl.dispose();
});

const answerNothing = () => ({ repositories: [], plugins: [] });
const FRONT = 350; // longer than the head start of the window in front
const later = () => new Promise((resolve) => setTimeout(resolve, FRONT));

test('one window shows the message of an update: the one that had the focus last', async () => {
  const store = makeStore();
  const value = store.Memory('update-message', null);
  const wins = [1, 2, 3].map(() => openWindow(answerNothing, { store }));
  const [one, two, three] = wins;
  const counts = () => wins.map((w) => w.shown.length);
  one.focus.emit(true);
  two.focus.emit(true);
  one.focus.emit(false); // losing the focus says nothing

  value.Set({ id: '1', lines: ['a', 'b'] });
  assert.deepEqual(counts(), [0, 1, 0], 'at once, in the one in front');
  await later();
  assert.deepEqual(counts(), [0, 1, 0]);
  const toast = two.shown[0];
  assert.deepEqual([toast.title, toast.description, toast.actions.map((a) => a.label)], ['Team plugins updated', 'a\nb', ['Open Team Plugins']]);
  assert.equal(toast.persistent, true, 'it waits for the user');
  toast.actions[0].run();
  assert.deepEqual(two.opened, [{ settings: 'team-plugins' }]);

  // the window in front is gone: another one shows it, a moment later
  two.ctrl.dispose();
  value.Set({ id: '2', lines: ['c'] });
  assert.deepEqual(counts(), [0, 1, 0]);
  await later();
  assert.deepEqual(counts(), [1, 1, 0]);

  const opened = openWindow(answerNothing, { store });
  await later();
  assert.equal(opened.shown.length, 0, 'one opened afterwards does not show it again');
  three.focus.emit(true);
  value.Set({ id: '3', lines: ['d'] });
  assert.deepEqual(counts(), [1, 1, 1]);
  assert.deepEqual([one.dismissed.length, three.dismissed.length], [1, 0], 'the next one replaces it, in any window');
  for (const win of [one, three, opened]) {
    win.ctrl.dispose();
  }
});

test('a message that came before any window is shown by the first one', async () => {
  const store = makeStore();
  store.Memory('update-message', null).Set({ id: '1', lines: ['a'] });
  const win = openWindow(answerNothing, { store });
  await later();
  assert.equal(win.shown.length, 1);
  win.ctrl.dispose();
});

test('without a Store there is no message and no error', async () => {
  const app = openApp((method) => (method === 'getState' ? stateOf() : { notices: [{ text: 'x' }] }));
  await app.ctrl.startupPromise;
  const win = openWindow(answerNothing);
  await settled();
  assert.equal(win.shown.length, 0);
  app.ctrl.dispose();
  win.ctrl.dispose();
});

test('a row folded while another place loads stays folded, and Mark all seen asks for the state again', async () => {
  const waiting = [];
  let slow = false;
  const answer = { repositories: [repository({ updates: updates({ new: 1 }) })], plugins: [plugin({ items: [marked('a', 'new')] })] };
  const win = openWindow(async (method, _input, options) => {
    if (slow && method === 'getState' && options?.directory) {
      await new Promise((resolve) => waiting.push(resolve));
    }
    return answer;
  });
  const isOpen = () => rowLabels(win.settings()).some((l) => l.startsWith('P') && l.endsWith(', open'));
  slow = true;
  win.side('/proj'); // asks before the settings page showed anything
  await win.ctrl.loadState();
  assert.equal(isOpen(), true);
  byKey(win.settings(), 'plugin:team:p').props.onPress();
  assert.equal(waiting.length, 1);
  waiting[0]();
  await settled();
  assert.equal(isOpen(), false);

  slow = false;
  const asked = () => win.calls.filter((c) => c.method === 'getState').length;
  const before = asked();
  await byKey(win.settings(), 'mark-seen').props.onPress();
  win.settings();
  await settled();
  assert.ok(asked() > before);
  win.ctrl.dispose();
});

test('a closed window shows no message, even one it was about to show', async () => {
  const store = makeStore();
  const win = openWindow(answerNothing, { store });
  store.Memory('update-message', null).Set({ id: '1', lines: ['a'] });
  win.ctrl.dispose();
  store.Memory('update-message', null).Set({ id: '2', lines: ['b'] });
  await later();
  assert.equal(win.shown.length, 0);
});

test('a paused agent is a row like a paused script, and counts as one', () => {
  const paused = { id: 'team:p/agents/a.md', componentKey: 'agent:k@o', reason: 'changed' };
  const agent = item('a', { id: paused.id, kind: 'agent', paused });
  const added = { id: 'team:p/agents/b.md', kind: 'agent', name: 'b', state: 'Invalid', reason: 'broken', paused: { id: 'b', componentKey: 'k', reason: 'added' } };
  const rows = treeRows({
    repositories: [repository()],
    plugins: [plugin({ items: [agent, item('c', { kind: 'agent', state: 'Outdated', warnings: ['Outdated: old'] })], unsupported: [added] })],
  }, { isOpen: () => true });
  assert.equal(rows[0].detail, '2 paused · up to date');
  assert.deepEqual([rows[1].tone, rows[1].detail], ['paused', '2 paused']);
  assert.match(rows[1].help, /2 paused agents/);
  assert.deepEqual(rows.slice(2).map((r) => [r.name, r.detail, r.tone, Boolean(r.box)]), [
    ['a', 'paused · agent', 'paused', true], ['c', 'outdated · agent', 'warning', true], ['b', 'paused · agent', 'paused', false],
  ]);
  assert.deepEqual(rows[2].actions.map((a) => [a.id, a.script]).slice(0, 2), [['diff', paused], ['accept', paused]]);
  assert.match(rows[2].help, /changed by an update: the version accepted before is used/);
  assert.equal(rowsToOpen({ repositories: [repository()], plugins: [plugin({ items: [agent] })] }, []).open[`item:${paused.id}`].length, 2);
});

test('a paused server is a row that says what it is, and a waiting update names the servers that it restarts', () => {
  const paused = { id: 'team:p/mcp/lint', componentKey: 'opencode-server:k', reason: 'added' };
  const lint = item('lint', { id: paused.id, kind: 'mcp', published: false, loaded: false, paused });
  const slow = item('slow', { kind: 'mcp', loaded: false });
  const rows = treeRows({
    repositories: [repository({ kind: 'waiting', text: 'Update available', restarts: ['lint', 'tickets'], url: 'u' })],
    plugins: [plugin({ items: [lint, slow] })],
  }, { isOpen: () => true });
  assert.equal(rows[0].help, 'Updating restarts lint, tickets. Sync installs it.\nu');
  assert.match(rows[1].help, /1 paused MCP server(?!s)/);
  assert.doesNotMatch(rows[1].help, /paused agent/);
  assert.deepEqual([rows[2].detail, rows[2].tone, rows[2].actions.map((a) => a.id).slice(0, 2)], ['paused · MCP server', 'paused', ['diff', 'accept']]);
  assert.match(rows[2].help, /added by an update: it is left out/);
  assert.match(rows[3].help, /a variable that it needs isn't set/);
});

test('the message of an update that waits has Update now, which syncs those repositories only', async () => {
  const store = makeStore();
  const value = store.Memory('update-message', null);
  const questions = [{ repoKey: 'a', text: 'A restarts x.' }, { repoKey: 'b', text: 'B restarts y.' }];
  const app = openApp((method) => (method === 'getState' ? stateOf() : { notices: [], questions }), { store });
  await app.ctrl.startupPromise;
  assert.deepEqual([value.Get().lines, value.Get().questions], [[], questions]);
  app.ctrl.dispose();

  const win = openWindow(answerNothing, { store });
  await later();
  const [toast] = win.shown;
  assert.deepEqual(
    [toast.title, toast.description, toast.actions.map((a) => a.label)],
    ['Team plugins: update available', 'A restarts x.\nB restarts y.', ['Update now', 'Open Team Plugins']],
  );
  await toast.actions[0].run();
  assert.deepEqual(win.calls.filter((c) => c.method === 'syncNow').map((c) => c.input), [{ repoKeys: ['a', 'b'] }]);
  win.ctrl.dispose();
});

test('an item that can\'t load has a checkbox only while a version from before is there to stop', () => {
  const rowsOf = (more, kind = 'agent') => treeRows({
    repositories: [{ key: 'r1', name: 'team', text: '' }],
    plugins: [plugin({ unsupported: [{ id: 'team:p/x', name: 'x', kind, state: 'Disabled', reason: 'It is off', selected: true, published: false, loaded: false, ...more }] })],
  }, { isOpen: () => true }).at(-1);
  assert.equal(rowsOf({}).box, undefined, 'nothing runs');
  assert.equal(rowsOf({}, 'hooks').box, undefined);
  assert.equal(rowsOf({ selected: false, loaded: true }).box, undefined, 'it can\'t be ticked');
  for (const runs of [{ published: true }, { loaded: true }]) {
    const { box } = rowsOf(runs);
    assert.deepEqual([box.id, box.checked, box.indeterminate], ['team:p/x', true, false]);
    assert.match(box.help, /only be ticked again/);
  }
  const waiting = rowsOf({ published: true, loaded: true, paused: { id: 'team:p/x', reason: 'changed' } });
  assert.equal(waiting.box.checked, true);
  assert.equal(waiting.detail, 'paused · agent');
  assert.match(waiting.help, /the version accepted before is used until you accept it\.\nThe new version can't be loaded: It is off/);
  assert.deepEqual(waiting.actions.map((a) => a.id), ['diff', 'accept']);
});

test('an item that OpenCode refused says so', () => {
  const rowOf = (more) => treeRows({
    repositories: [{ key: 'r1', name: 'team', text: '' }],
    plugins: [plugin({ items: [{ id: 'team:p/mcp/x', name: 'x', kind: 'mcp', selected: true, published: true, loaded: false, ...more }] })],
  }, { isOpen: () => true }).at(-1);
  assert.equal(rowOf({ refused: true }).detail, 'refused by OpenCode · MCP server');
  assert.match(rowOf({ refused: true }).help, /corrected in the repository\. Sync now tries again/);
  assert.equal(rowOf({}).detail, 'not loaded in this project · MCP server');
  assert.match(rowOf({}).help, /a variable that it needs isn't set/);
});

const serverRows = (more) => treeRows({
  repositories: [repository()],
  plugins: [plugin({ items: [item('lint', { kind: 'mcp', ...more })] })],
}, { isOpen: () => true }).at(-1);
const ref = { repoKey: 'r1', id: 'team:p/mcp/lint' };
const failure = (reason, code) => ({ status: 'failed', reason, code, ref });
const FULL = 'The full error is in a chat of this project, under Session details, MCP.';

test('a row says whether a loaded server works, and why not', () => {
  const rowOf = (connection, more) => serverRows({ connection, ...more });
  for (const [connection, detail, tone, help] of [
    [{ status: 'connected', ref }, 'MCP server', '', ''],
    [{ status: 'pending', ref }, 'starting · MCP server', '', 'OpenCode is starting it.'],
    [{ status: 'needs_auth', ref }, 'needs a sign-in · MCP server', 'warning', 'Its server asks for a sign-in or a valid token. Sign in from a chat of this project, under Session details, MCP, or check its token.'],
    [{ status: 'disabled', ref }, 'turned off in OpenCode · MCP server', '', 'Turn it on again in a chat of this project, under Session details, MCP.'],
    ...[
      [['no-program'], 'Its program wasn\'t found on this computer.'],
      [['not-allowed'], 'This computer doesn\'t let its program run.'],
      [['no-folder'], 'The folder it runs in (cwd) doesn\'t exist.'],
      [['ended', 3], 'Its program ended with code 3.'],
      [['ended'], 'Its program ended.'],
      [['no-answer'], 'It didn\'t answer in time.'],
      [['unreachable'], 'Its address can\'t be reached.'],
      [['http', 500], 'Its server answered with an error (HTTP 500).'],
      [['other'], 'OpenCode couldn\'t connect to it.'],
    ].map(([[reason, code], text]) => [failure(reason, code), 'not connected · MCP server', 'warning', `${text}\n${FULL}`]),
  ]) {
    const row = rowOf(connection);
    assert.deepEqual([row.detail, row.tone, row.help], [detail, tone, help]);
    const retry = connection.status === 'failed' || connection.status === 'needs_auth';
    assert.deepEqual(row.actions.map((a) => a.id), retry ? ['retry'] : [], detail);
    assert.equal(row.actions.some((a) => a.words === 'Try again'), retry);
    assert.equal(row.press, 'file');
  }

  const unset = { warnings: ['KEY isn\'t set where OpenCode runs'], openable: true, description: 'Lints.' };
  const down = rowOf(failure('ended', 1), unset);
  assert.equal(down.detail, 'not connected · MCP server', 'no `warning` beside it');
  assert.equal(down.help, `KEY isn't set where OpenCode runs\nIts program ended with code 1.\n${FULL}\nLints.`);
  assert.deepEqual(down.actions.map((a) => a.id), ['retry', 'file']);
  assert.deepEqual([rowOf({ status: 'pending', ref }, unset).detail, rowOf({ status: 'pending', ref }, unset).tone], ['starting · warning · MCP server', 'warning']);

  // not when something else differs, nor for a paused one
  for (const more of [{ selected: false }, { loaded: false }, { collision: { winner: 'x' } }, { paused: { id: 'p', reason: 'changed' } }]) {
    const row = rowOf(failure('other'), more);
    assert.doesNotMatch(`${row.detail} ${row.help}`, /not connected|couldn't connect/, JSON.stringify(more));
    assert.ok(!row.actions.some((a) => a.id === 'retry'));
  }
});

test('Try again on the row asks for the server it was given, shows an error, and asks for the state again', async () => {
  let failing = false;
  const win = openWindow(async (method) => {
    if (method === 'retryServer' && failing) {
      throw new Error('no answer');
    }
    return method === 'retryServer'
      ? { retried: 1 }
      : { repositories: [repository()], plugins: [plugin({ items: [item('lint', { id: ref.id, kind: 'mcp', connection: failure('other') })] })] };
  });
  await win.ctrl.loadState();
  const button = () => byKey(win.settings(), `item:${ref.id}:retry`); // a warning opens the plugin's rows
  assert.deepEqual([button().props.text, button().props.label], ['Try again', 'Try again for lint, team']);
  win.calls.length = 0;
  await button().props.onPress();
  win.settings(); // a stale view is asked again when it is drawn
  await settled();
  assert.deepEqual(win.calls.map((c) => [c.method, c.method === 'retryServer' ? c.input : null]), [['retryServer', ref], ['getState', null]]);
  failing = true;
  await button().props.onPress();
  assert.deepEqual(win.toasts, ['no answer']);
  win.ctrl.dispose();
});
