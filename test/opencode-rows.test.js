'use strict';

// The rows of the panel and of the settings page (request 110): the one button of a row and what its menu holds, Needs
// attention, narrow pages, the row of the project, what buttons are called, and where the focus goes.

const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../lib/sync');
const initMod = require('../opencode/gui/init');
const { treeRows } = require('../opencode/gui/tree');
const { panelRows, settingsRows } = require('../opencode/gui/setupRows');
const { menuOf } = require('../opencode/gui/currentSetup');
const { rowsToOpen } = require('../opencode/marks');
const { makeManager, PROJECT, rowsOfList } = require('./opencode-helpers');

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));
const node = (type, props, children) => ({ type, props: props || {}, children: (children || []).filter(Boolean) });
const ui = {
  col: (props, children) => node('col', props, children),
  row: (props, children) => node('row', props, children),
  frame: (props, children) => node('frame', props, children),
  box: (props, children) => node('box', props, children),
  text: (content, props) => node('text', { ...props, content }),
  icon: (name, props) => node('icon', { ...props, name }),
  virtualList: (props) => node('virtualList', props, rowsOfList(props)),
  ...Object.fromEntries(['iconButton', 'button', 'checkbox', 'select', 'code', 'diffView', 'divider']
    .map((type) => [type, (props) => node(type, props)])),
};
const all = (tree) => [tree, ...tree.children.flatMap(all)];
const byKey = (tree, key) => all(tree).find((n) => n.props.key === key);
const textsOf = (tree) => all(tree).filter((n) => n.type === 'text');
const allOpen = { isOpen: () => true };

const item = (id, more) => ({
  id, kind: 'skill', name: id.split('/').pop(), selected: true, published: true, loaded: true, collision: null, warnings: [], openable: true, ...more,
});
const failed = { status: 'failed', reason: 'other', ref: { repoKey: 'r1', id: 'x' } };
const pause = { id: 'team:p/mcp/held', componentKey: 'opencode-server:k', reason: 'changed' };
const plugin = (items, more) => ({
  id: 'team:p', name: 'p', displayName: 'P', repoKey: 'r1', repoName: 'team', checked: false, indeterminate: true, pausedScripts: [], unsupported: [], items, ...more,
});
const repository = (key, more) => ({ key, name: key, url: `https://example.com/${key}.git`, local: false, kind: 'ok', text: 'up to date', error: '', ...more });
const ADDITION = { id: 'one', label: 'code', source: 'team · P · skill', single: true, count: 1, removes: 0, items: [{ id: 'team:p/skills/code', name: 'code', kind: 'skill', state: '', detail: 'skill · P', help: '', temporaryOnly: true, openable: true }] };
const DEBUG = { id: 'two', label: 'Debug', source: 'Personal preset', single: false, count: 1, removes: 0, items: [{ ...ADDITION.items[0] }] };
const active = (id, more) => ({ key: id, id, name: id.split('/').pop(), source: 'team', note: '', help: 'h', checked: true, openable: true, gone: false, ...more });
const NOWHERE = { repo: null, plugin: null, item: null };
const problem = (key, more) => ({ key, name: key, text: 't', source: 'team', help: 'why', reveal: { repo: 'r1', plugin: 'team:p', item: `item:${key}` }, ...more });

const project = (more) => ({
  key: 'key-of-/w/acme-web', directory: '/w/acme-web', preset: { id: 'default', name: 'backend' }, followsDefault: true, choices: { enabled: [], excluded: [] }, ...more,
});
const panelState = (setup = {}, more = {}) => ({
  configError: null,
  project: project(),
  presets: { mine: [], team: [] },
  repositories: [repository('r1', { name: 'team' })],
  plugins: [plugin([item('team:p/skills/code')])],
  setup: { active: { total: 0, groups: [] }, temporary: { scope: 'scope', entries: [] }, customizations: null, problems: [], undo: null, ...setup },
  ...more,
});

// one of each kind of row that has an action
const everything = () => panelState({
  problems: [
    problem('server', { retry: failed.ref }),
    problem('paused', { paused: pause }),
    problem('repo', { source: '', sync: 'r1', reveal: { repo: 'r1', plugin: null, item: null } }),
    problem('whole', { source: '', syncAll: true, reveal: NOWHERE }),
    problem('name', {}),
  ],
  customizations: { added: 1, excluded: 0, help: 'h', items: [{ id: 'team:p/skills/code', label: '+ P / code', detail: 'team', help: 'x' }] },
  temporary: { scope: 'scope', entries: [ADDITION, DEBUG] },
  active: { total: 1, groups: [{ kind: 'skill', label: 'Skills', items: [active('team:p/skills/code', { checked: false, temporary: ['one'] })] }] },
  undo: { id: 'team:p/skills/gone', label: 'gone' },
}, {
  repositories: [
    repository('r1', { kind: 'error', text: 'error', error: 'no access', cause: 'no access', again: true }),
    repository('r2', { local: true, path: '/clone', url: undefined, kind: 'error', text: 'error', error: 'unreadable', cause: 'cannot be loaded' }),
    repository('r3', { kind: 'hidden', text: 'same name as r1: not loaded', cause: 'name already used' }),
    repository('r4', { kind: 'offline', text: 'offline', error: 'no network', cause: '', again: true }),
  ],
  plugins: [plugin([
    item('team:p/skills/code', { selected: false, temporary: ['one', 'two'] }),
    item('team:p/mcp/new', { kind: 'mcp', mark: 'new', connection: failed }),
    item('team:p/mcp/held', { kind: 'mcp', paused: pause, connection: failed }),
  ], { pausedScripts: [{ id: 's', componentKey: 'k', rel: 'a.sh', reason: 'changed' }] })],
});

const panelOf = (state) => panelRows(state, allOpen);
const idsOf = (row, words) => row.actions.filter((a) => (words === undefined || Boolean(a.words) === words)).map((a) => a.id);

// What the buttons and the menus of every kind of row hold, written out: the ids of today are all there.
const ACTIONS = {
  project: [['preset-pick'], ['preset-save', 'settings']],
  'problem:server': [['retry'], ['reveal']],
  'problem:paused': [['diff'], ['reveal']],
  'problem:repo': [['sync'], ['reveal']],
  'problem:whole': [['sync-all'], []],
  'problem:name': [[], ['reveal']],
  customizations: [[], ['reset-all']],
  'choice:team:p/skills/code': [[], ['reset']],
  temporary: [['temporary-clear'], ['temporary-add']],
  'temporary:one': [['temporary-remove'], ['temporary-keep', 'file']],
  'temporary:two': [['temporary-remove'], []],
  'temporary-item:two:team:p/skills/code': [['temporary-keep'], ['reveal', 'file']],
  'add-temporary': [[], []],
  undo: [['undo'], []],
  'active:team:p/skills/code': [[], ['reveal', 'file', 'temporary-keep', 'temporary-remove']],
  'section:catalog': [['sync-all'], []],
  'repo:r1': [['sync'], []],
  'plugin:team:p': [[], []],
  'script:s': [['diff'], ['accept']],
  'item:team:p/skills/code': [[], ['file', 'temporary-keep', 'temporary-remove']],
  'item:team:p/mcp/new': [['retry'], ['changes', 'file']],
  'item:team:p/mcp/held': [['diff'], ['accept', 'file']],
  'repo:r3': [[], ['sync']],
  'repo:r4': [['sync'], []],
};

test('each row has at most one button with words, and its menu everything else', () => {
  const rows = panelOf(everything());
  const found = Object.fromEntries(rows.filter((r) => r.actions.length > 0 && r.key in ACTIONS)
    .map((r) => [r.key, r.plain ? [[], []] : [idsOf(r, true), idsOf(r, false)]]));
  assert.deepEqual(found, Object.fromEntries(Object.entries(ACTIONS).filter(([key]) => !['add-temporary', 'plugin:team:p'].includes(key))
    .concat([['add-temporary', [[], []]]])));
  const row = (key) => rows.find((r) => r.key === key);
  // a click on a marked server that isn't connected still opens its changes
  assert.equal(row('item:team:p/mcp/new').press, 'changes');
  assert.deepEqual(row('temporary-item:two:team:p/skills/code').actions[0].words, 'Keep');
  assert.equal(row('repo:r4').actions[0].words, 'Sync again');
  assert.deepEqual(row('repo:r2').actions, [], 'a local clone has nothing to sync');
  // Remove is on the settings page only
  const settings = treeRows({ ...everything(), project: null }, allOpen).filter((r) => r.key.startsWith('repo:'));
  assert.deepEqual(settings.map((r) => [idsOf(r, true), idsOf(r, false)]), [
    [['sync'], ['remove']], [[], ['remove']], [[], ['sync', 'remove']], [['sync'], ['remove']],
  ]);
});

function openWindow(t, { state, width = 600, narrow, answers = {}, dark } = {}) {
  const win = { calls: [], focused: [], menus: [], pick: null, region: true, stateChanged: null, state };
  const listeners = new Set();
  win.emit = () => listeners.forEach((fn) => fn({}));
  const services = {
    Server: {
      OnEvent: () => ({ Connect: (fn) => { listeners.add(fn); return { Disconnect: () => listeners.delete(fn) }; } }),
      RpcAsync: async (_id, method, input) => {
        win.calls.push({ method, input });
        const answer = answers[method] ? await answers[method](input, win) : method === 'getState' ? win.state(input.settings) : {};
        return { json: { output: answer } };
      },
    },
    Dialog: { ConfirmAsync: async () => true, SelectAsync: async () => null, Open: () => {}, Close: () => {} },
    Layout: { OpenSettings: () => {}, Focus: (key) => win.focused.push(key), Narrow: () => Boolean(narrow), RegionFocused: () => win.region },
    ...(dark === undefined ? {} : { Theme: { IsDark: () => dark } }),
    Toast: { Error: () => {}, Success: () => {}, Show: () => ({ Dismiss: () => {} }) },
    Menu: { OpenAsync: async (spec) => { win.menus.push(spec); return win.pick; } },
    Diff: { FromFiles: () => ({ Close: () => {} }) },
  };
  win.ctrl = initMod.createWindowController({
    GetService: (name) => services[name],
    AddCommand: () => {},
    AddDialog: (spec) => { if (spec.id === 'viewer') { win.viewer = spec; } return { Refresh: () => {} }; },
    AddSettingsPage: (spec) => { win.page = spec; return { Refresh: () => {} }; },
    AddPanel: (spec) => { win.panel = spec; return { Refresh: () => {} }; },
  }, ui);
  t.after(() => win.ctrl.dispose());
  win.side = () => win.panel.render({}, { directory: '/w/acme-web', width });
  win.draw = async (render = win.side) => {
    render();
    await settled();
    return render();
  };
  // presses a button, or picks an entry of the row's menu, and draws until the new state is there
  win.press = async (key, action) => {
    let target = byKey(win.side(), `${key}:${action}`);
    if (!target) {
      win.pick = action;
      target = byKey(win.side(), `${key}:more`);
    }
    await target.props.onPress();
    await settled();
    win.pick = null;
    await win.draw();
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
  return win;
}

const keys = (tree) => byKey(tree, 'list').children.map((_n, i) => byKey(tree, 'list').props.rowKey(i));

test('the right-click menu of a row has the button and the entries of its menu, and no menu is drawn empty', async (t) => {
  const state = everything();
  const win = openWindow(t, { state: () => state });
  await win.draw();
  for (const row of ['temporary:two', 'active', 'active-group:skill']) {
    byKey(win.side(), row).props.onPress();
  }
  for (const repo of ['r1', 'r2', 'r3', 'r4']) {
    byKey(win.side(), `repo:${repo}`).props.onPress();
  }
  byKey(win.side(), 'customizations').props.onPress();
  const tree = win.side();
  const list = byKey(tree, 'list');
  let checked = 0;
  for (let i = 0; i < list.children.length; i++) {
    const key = list.props.rowKey(i);
    const line = list.children[i];
    const context = all(line).find((n) => n.props.onContextMenu);
    if (!context) {
      assert.equal(byKey(line, `${key}:more`), undefined, key);
      continue;
    }
    win.menus = [];
    await context.props.onContextMenu({ x: 1, y: 2 });
    const whole = win.menus[0].items.map((entry) => entry.id);
    // a button, or the preset's, which is drawn as a frame
    const buttons = all(line).filter((n) => n.type === 'button' || n.props.key === `${key}:preset-pick`).map((n) => n.props.key.slice(key.length + 1));
    const more = byKey(line, `${key}:more`);
    win.menus = [];
    if (more) {
      await more.props.onPress();
      assert.ok(win.menus[0].items.length > 0, key);
    }
    const inMenu = win.menus[0]?.items.map((entry) => entry.id) || [];
    // a row that is itself the action has neither
    if (buttons.length + inMenu.length > 0) {
      assert.deepEqual([...buttons, ...inMenu].sort(), [...whole].sort(), key);
      checked++;
    }
  }
  assert.ok(checked >= 15, `${checked}`);
});

test('Accept is not offered in Needs attention or Active items, and sends the version that is shown', async (t) => {
  const state = everything();
  const rows = panelOf(state);
  assert.deepEqual(rows.filter((r) => /^(problem|active):/.test(r.key) && r.actions.some((a) => a.id === 'accept')), []);
  const win = openWindow(t, { state: () => state });
  await win.draw();
  byKey(win.side(), 'repo:r1').props.onPress();
  byKey(win.side(), 'plugin:team:p').props.onPress();
  await win.press('item:team:p/mcp/held', 'accept');
  assert.deepEqual(win.calls.find((c) => c.method === 'acceptPaused').input, { ids: [pause.id], expectedKeys: { [pause.id]: pause.componentKey } });
  assert.equal(win.menus.at(-1).items.find((entry) => entry.id === 'accept').title, 'Accept for all projects');
});

test('a repository in Needs attention says why in a few words, and offers what repairs it, also while it is synced', async (t) => {
  const m = await makeManager(t);
  let release = null;
  let reason = 'authFailed';
  let kind = 'error';
  t.mock.method(sync, 'syncManaged', async () => {
    if (release === 'wait') {
      await new Promise((resolve) => { release = resolve; });
    }
    return { kind, reason, message: 'the whole message', at: new Date().toISOString() };
  });
  const read = () => m.mgr.getState({ project: PROJECT, loadedItems: [], shadowedItems: [] });
  await m.mgr.syncNow({});
  let answer = await read();
  assert.deepEqual([answer.repositories[0].cause, answer.repositories[0].again], ['sign-in needed', true]);
  assert.deepEqual(answer.setup.problems.map((p) => [p.text, p.sync]), [['sign-in needed', m.key]]);

  release = 'wait';
  const running = m.mgr.syncNow({});
  while (release === 'wait') {
    await settled();
  }
  answer = await read();
  assert.deepEqual([answer.repositories[0].syncing, answer.setup.problems.map((p) => p.text)], [true, ['sign-in needed']]);
  assert.match(answer.repositories[0].error, /the whole message/);
  const row = panelRows({ ...answer, project: project() }, allOpen).find((r) => r.key === `problem:repo:${m.key}`);
  assert.deepEqual(row.actions.map((a) => [a.words, a.disabled]), [['Sync again', true], [undefined, undefined]]);
  release();
  await running;

  kind = 'offline';
  reason = 'unreachable';
  await m.mgr.syncNow({});
  answer = await read();
  const ofRepositories = answer.setup.problems.filter((p) => p.key.startsWith('repo:'));
  assert.deepEqual([ofRepositories, answer.repositories[0].again], [[], true], 'offline has no row, and can be synced again');

  const whole = await m.mgr.getState({ project: PROJECT, loadedItems: [], failedRepos: [{ repoKey: '', message: 'the list is damaged' }] });
  const all_ = panelRows({ ...whole, project: project() }, allOpen).find((r) => r.key === 'problem:all');
  assert.equal(all_.error, 'the list is damaged');
  assert.deepEqual(all_.actions.map((a) => a.words), ['Sync now']);
});

const twins = () => panelState({}, {
  plugins: [plugin([
    item('team:p/agents/reviewer', { kind: 'agent', name: 'reviewer (trusted-audit)' }),
    item('team:p/skills/a/twin', { name: 'twin' }),
    item('team:p/skills/b/twin', { name: 'twin' }),
    item('team:p/mcp/new', { kind: 'mcp', connection: failed }),
    item('team:p/skills/plain'),
  ])],
});
const stacked = (tree, key, name) => textsOf(byKey(tree, key)).find((n) => n.props.content === name).props.wrap === true;

test('under 440 points a long row takes several lines; a row with only its menu stays on one', async (t) => {
  for (const [width, narrow] of [[439, true], [440, false]]) {
    const win = openWindow(t, { state: twins, width });
    await win.draw();
    byKey(win.side(), 'repo:r1').props.onPress();
    byKey(win.side(), 'plugin:team:p').props.onPress();
    const tree = win.side();
    assert.equal(stacked(tree, 'item:team:p/mcp/new', 'new'), narrow, `a button at ${width}`);
    assert.equal(stacked(tree, 'item:team:p/agents/reviewer', 'reviewer (trusted-audit)'), narrow, 'two names');
    assert.equal(stacked(tree, 'item:team:p/skills/a/twin', 'twin'), narrow, 'the name of another row');
    assert.equal(stacked(tree, 'item:team:p/skills/plain', 'plain'), false);
    assert.ok(byKey(tree, 'item:team:p/skills/plain:more'));
  }
});

test('the heading of Needs attention stays on one line, and the buttons of all rows end at the same place', async (t) => {
  const state = everything();
  const win = openWindow(t, { state: () => state, width: 302 });
  await win.draw();
  byKey(win.side(), 'active').props.onPress();
  const tree = win.side();
  assert.equal(stacked(tree, 'attention', 'Needs attention'), false);
  assert.equal(stacked(tree, 'problem:server', 'server'), true);
  // after the button: the menu, or room for it
  const after = (key) => {
    const { children } = byKey(tree, key);
    return children.slice(children.findIndex((n) => n.type === 'button') + 1).map((n) => [n.type, n.props.w, n.children.length]);
  };
  assert.deepEqual(after('undo'), [['row', 24, 0]]);
  assert.deepEqual(after('problem:server'), [['row', undefined, 1]]);
  assert.deepEqual(after('section:catalog'), [], 'a heading ends at the edge');
  // Undo has a button and no secondary text: its name is whole too
  assert.equal(stacked(tree, 'undo', 'gone removed'), true);
  assert.equal(stacked(tree, 'temporary', 'Temporary'), false);
});

test('two team presets of one name are whole in a narrow page, and say their repository', async (t) => {
  const team = ['r1', 'r2'].map((repoKey) => ({ repoKey, repoName: `acme-${repoKey}`, name: 'backend', description: '', items: 5, cost: '' }));
  for (const narrow of [true, false]) {
    const win = openWindow(t, { state: () => ({ ...twins(), project: null, setup: undefined, presets: { mine: [], team: [...team, { ...team[0], name: 'docs' }] } }), narrow });
    await win.draw(() => win.page.render());
    const page = win.page.render();
    for (const key of ['r1', 'r2']) {
      assert.equal(stacked(page, `team-preset:${key}:backend`, 'backend'), narrow);
      assert.ok(textsOf(byKey(page, `team-preset:${key}:backend`)).some((n) => n.props.content === `acme-${key} · 5 items`));
    }
    assert.equal(stacked(page, 'team-preset:r1:docs', 'docs'), false);
  }
});

test('the settings page goes by the window: narrow puts a long row on several lines', async (t) => {
  for (const narrow of [true, false]) {
    const win = openWindow(t, { state: () => ({ ...twins(), project: null, setup: undefined }), narrow });
    const page = () => win.page.render();
    await win.draw(page);
    byKey(page(), 'repo:r1').props.onPress();
    byKey(page(), 'plugin:team:p').props.onPress();
    assert.equal(stacked(page(), 'item:team:p/mcp/new', 'new'), narrow);
  }
});

test('the first row of My setup names the project, its preset and what else its setup offers', () => {
  const first = (state) => panelOf(state).find((r) => r.key === 'project');
  const shown = (state) => [first(state).name, first(state).path, first(state).actions.map((a) => a.words || a.id)];
  assert.deepEqual(shown(panelState()), ['acme-web', '/w/acme-web', ['backend', 'preset-save', 'settings']]);
  const chosen = panelState({}, { project: project({ followsDefault: false, choices: { enabled: ['x'], excluded: [] } }) });
  assert.deepEqual(shown(chosen)[2], ['backend', 'preset-save', 'preset-absorb', 'settings']);
  assert.equal(first(panelState()).actions[0].followsDefault, true);
  assert.equal(first(chosen).actions[0].followsDefault, false);
  assert.deepEqual(shown(panelState({}, { start: 'choose' }))[2], ['settings'], 'nothing chosen: no preset button');
  const none = { start: 'repository', repositories: [], plugins: [] };
  assert.deepEqual(shown(panelState({}, none))[2], ['settings']);
  assert.deepEqual(panelOf(panelState({}, none)).map((r) => r.key), ['section:setup', 'project', 'start', 'start-settings']);
  const left = panelState({ customizations: { added: 1, excluded: 0, help: 'h', items: [] } }, none);
  assert.deepEqual(panelOf(left).map((r) => r.key), ['section:setup', 'project', 'start', 'start-settings', 'customizations']);
  const folded = (state) => panelRows(state, { isOpen: (key) => key !== 'section:setup' })[0].detail;
  assert.equal(folded(panelState()), 'acme-web · backend');
  assert.equal(folded(panelState({}, { start: 'choose' })), 'acme-web');
  assert.equal(folded(panelState({}, none)), 'acme-web');
});

test('on the settings page each way to add a repository is drawn once', async (t) => {
  const empty = () => ({ start: 'repository', configError: null, project: null, presets: { mine: [], team: [] }, repositories: [], plugins: [] });
  const win = openWindow(t, { state: empty });
  const page = () => win.page.render();
  const tree = await win.draw(page);
  assert.deepEqual(all(tree).filter((n) => n.type === 'button').map((n) => n.props.text), ['Add repository', 'Add local clone', 'New preset']);
  assert.deepEqual(all(win.page.renderActions()).filter((n) => n.type === 'button').map((n) => n.props.text), ['Open as panel']);
  assert.equal(byKey(tree, 'interval'), undefined);
  assert.equal(byKey(tree, 'repositories'), undefined);

  const state = { ...empty(), start: '', repositories: [repository('r1', { updates: { new: 1, updated: 0, removed: 0, head: 'c' } })] };
  const draw = { key: 'interval', draw: () => null };
  const order = settingsRows(state, { ...allOpen, interval: draw, banner: { key: 'updates', draw: () => null } }).map((r) => r.key);
  assert.deepEqual(order, ['presets:mine', 'gap', 'repositories', 'interval', 'updates', 'repo:r1']);
  assert.equal(settingsRows(state, allOpen).find((r) => r.key === 'repositories').open, undefined, 'it does not fold');
});

test('buttons and menus say what they act on', async (t) => {
  const state = panelState({}, {
    repositories: [repository('r1', { name: 'acme' })],
    plugins: [plugin([item('team:p/agents/reviewer', { kind: 'agent', name: 'reviewer', paused: { id: 'a', componentKey: 'k', reason: 'changed' } })], { repoName: 'acme' })],
  });
  const win = openWindow(t, { state: () => state });
  await win.draw();
  byKey(win.side(), 'repo:r1').props.onPress();
  byKey(win.side(), 'plugin:team:p').props.onPress();
  const tree = win.side();
  assert.equal(byKey(tree, 'item:team:p/agents/reviewer:diff').props.label, 'Show changes for reviewer, acme');
  assert.equal(byKey(tree, 'item:team:p/agents/reviewer:more').props.label, 'More actions for reviewer, acme');
  assert.equal(byKey(tree, 'project:preset-pick').props.label, 'Switch preset, backend, default preset');
  assert.equal(byKey(tree, 'project:more').props.label, 'More actions for acme-web, /w/acme-web');
  assert.equal(byKey(tree, 'project:name').props.label, 'acme-web, /w/acme-web');
});

test('Clear all is there from two additions on, and removes those that are shown', () => {
  const head = (entries) => panelOf(panelState({ temporary: { scope: 's', entries } })).find((r) => r.key === 'temporary');
  assert.deepEqual(idsOf(head([ADDITION])), ['temporary-add']);
  assert.deepEqual(head([ADDITION, DEBUG]).actions.find((a) => a.id === 'temporary-clear').ids, ['one', 'two']);
  const menu = (entries) => {
    const state = panelState({ temporary: { scope: 's', entries }, entry: { state: 'ok' } });
    return menuOf({ state, error: '' }, { directory: '/w/acme-web', sessionId: 's' });
  };
  assert.ok(!menu([ADDITION]).some((r) => r.key === 'current:clear'));
  const rows = menu([ADDITION, DEBUG]);
  const at = rows.findIndex((r) => r.key === 'current:clear');
  assert.deepEqual([rows[at].text, rows[at].action.ids, rows[at - 1].divider], ['Clear all 2 temporary additions', ['one', 'two'], true]);
});

test('Clear all is a quiet button, and a menu entry that reaches further than its row says so', async (t) => {
  const state = everything();
  state.plugins[0].items.push(item('team:p/skills/off', { selected: false, published: false, loaded: false }));
  const win = openWindow(t, { state: () => state });
  await win.draw();
  byKey(win.side(), 'repo:r1').props.onPress();
  byKey(win.side(), 'plugin:team:p').props.onPress();
  assert.equal(byKey(win.side(), 'temporary:temporary-clear').props.variant, 'ghost-muted');
  const menuOn = async (key, more) => {
    win.menus = [];
    const line = byKey(win.side(), key);
    await (more ? byKey(line, `${key}:more`).props.onPress() : line.props.onContextMenu({ x: 1, y: 2 }));
    return win.menus[0].items.map((entry) => entry.title);
  };
  const scope = 'Add temporarily for all chats of this project on this server';
  for (const key of ['plugin:team:p', 'item:team:p/skills/off']) {
    for (const more of [true, false]) {
      assert.ok((await menuOn(key, more)).includes(scope), `${key} ${more}`);
    }
  }
  for (const key of ['problem:server', 'item:team:p/mcp/new']) {
    assert.ok((await menuOn(key, false)).includes('Try again in every open project'), key);
    assert.equal(byKey(win.side(), `${key}:retry`).props.text, 'Try again');
  }
});

test('the buttons of Needs attention act on what the server said: the paused component, and the repository', async (t) => {
  const m = await makeManager(t, { 'review/skills/code-review/run.sh': 'echo 1\n' });
  m.push({
    'review/opencode/agents/reviewer.md': '---\nname: reviewer\ndescription: Reviews.\nmode: subagent\n---\nReview.\n',
    'review/opencode/mcp.json': JSON.stringify({ servers: { lint: { type: 'local', command: ['lint'] } } }),
    'review/skills/code-review/run.sh': 'echo 2\n',
  });
  await m.mgr.syncNow();
  t.mock.method(sync, 'syncManaged', async () => ({ kind: 'error', reason: 'authFailed', message: 'no', at: new Date().toISOString() }));
  await m.mgr.syncNow();
  const win = openWindow(t, { state: () => ({}), answers: {
    getState: async () => ({ ...await m.mgr.getState({ project: PROJECT, loadedItems: [], shadowedItems: [] }), project: project() }),
    getDiff: (input) => m.mgr.getDiff({ ...input, project: PROJECT }),
  } });
  const ready = async () => {
    for (let i = 0; i < 100 && !byKey(win.side(), 'list'); i++) {
      await settled();
    }
  };
  await ready();
  const shown = all(win.side()).filter((n) => /^problem:.*:diff$/.test(n.props.key || '')).map((n) => n.props.key);
  for (const one of ['reviewer', 'mcp/lint', 'run.sh']) {
    assert.ok(shown.some((key) => key.includes(one)), `${one}: ${shown}`);
  }
  for (const key of shown) {
    win.calls = [];
    await byKey(win.side(), key).props.onPress();
    const { input } = win.calls.find((c) => c.method === 'getDiff');
    assert.equal(key, `problem:${key.includes('run.sh') ? 'script' : 'review'}:${input.id}:diff`);
    // the version that the comparison showed is the one that Accept sends
    const { componentKey } = await m.mgr.getDiff({ id: input.id, project: PROJECT });
    win.calls = [];
    await all(win.viewer.render()).find((n) => n.type === 'button' && n.props.text === 'Accept').props.onPress();
    const accepted = win.calls.find((c) => c.method === 'acceptPaused');
    assert.deepEqual(accepted?.input, { ids: [input.id], expectedKeys: { [input.id]: componentKey } });
    await settled();
    await ready();
  }
  win.calls = [];
  await byKey(win.side(), `problem:repo:${m.key}:sync`).props.onPress();
  assert.deepEqual(win.calls.find((c) => c.method === 'syncNow').input, { repoKeys: [m.key] });
});

// The rows that the server opens go by the depth and the tone of the rows of the tree: as before their new look.
test('the rows to open are the same as before', () => {
  const state = {
    repositories: [repository('r1', { kind: 'error', text: 'error', error: 'x', cause: 'sync failed', again: true })],
    plugins: [
      plugin([item('team:a/skills/n', { mark: 'new' }), item('team:a/skills/w', { warnings: ['x'] }), item('team:a/skills/q')], { id: 'team:a', mark: 'updated' }),
      plugin([item('team:b/agents/p.md', { kind: 'agent', paused: { id: 'p', componentKey: 'k', reason: 'changed' } })],
        { id: 'team:b', pausedScripts: [{ id: 's', rel: 'a.sh', reason: 'changed' }] }),
      plugin([item('team:c/mcp/l', { kind: 'mcp', connection: failed })],
        { id: 'team:c', unsupported: [{ id: 'team:c/hooks', name: 'Hooks', kind: 'hooks', reason: 'x' }] }),
    ],
  };
  assert.deepEqual(rowsToOpen(state, []), {
    marked: {
      'item:team:a/skills/n': 'new', 'item:team:a/skills/w': 'warning', 'script:s': 'paused', 'item:team:b/agents/p.md': 'paused',
      'item:team:c/mcp/l': 'warning',
    },
    open: {
      'item:team:a/skills/n': ['repo:r1', 'plugin:team:a'], 'item:team:a/skills/w': ['repo:r1', 'plugin:team:a'],
      'script:s': ['repo:r1', 'plugin:team:b'], 'item:team:b/agents/p.md': ['repo:r1', 'plugin:team:b'],
      'item:team:c/mcp/l': ['repo:r1', 'plugin:team:c'],
    },
  });
  assert.ok(treeRows(state, allOpen).length > 0);
});

test('when an action takes its button away, the focus goes to the row, or to the one in its place; never on a refresh', async (t) => {
  let servers = ['one', 'two', 'three'];
  let paused = true;
  const state = () => panelState({
    problems: servers.map((name) => problem(name, { retry: failed.ref })),
  }, {
    plugins: [plugin([item('team:p/mcp/held', { kind: 'mcp', ...(paused ? { paused: pause } : {}) })])],
  });
  const win = openWindow(t, { state, answers: { retryServer: () => ({}), acceptPaused: () => { paused = false; return {}; } } });
  await win.draw();
  byKey(win.side(), 'repo:r1').props.onPress();
  byKey(win.side(), 'plugin:team:p').props.onPress();

  // the button is still there: the focus stays where OpenCode has it
  await win.press('problem:two', 'retry');
  assert.deepEqual(win.focused, []);

  await win.press('item:team:p/mcp/held', 'accept');
  assert.deepEqual(win.focused, ['item:team:p/mcp/held'], 'its row');

  win.focused.length = 0;
  const row = byKey(win.side(), 'problem:two:retry');
  servers = ['one', 'three']; // what the server says once it was asked again
  await row.props.onPress();
  await settled();
  await win.draw();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(win.focused, ['problem:three'], 'the row that takes its place');
  assert.ok(!keys(win.side()).includes('problem:two'));

  // a refresh that takes a row away moves nothing
  win.focused.length = 0;
  servers = ['one'];
  win.emit();
  await settled();
  await win.draw();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(win.focused, []);

  // nor does an action while the user is in the chat beside the panel
  win.region = false;
  const last = byKey(win.side(), 'problem:one:retry');
  servers = [];
  await last.props.onPress();
  await settled();
  await win.draw();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(win.focused, []);
});

test('the focus after an addition is removed, and after a sync that worked', async (t) => {
  let entries = [ADDITION, DEBUG];
  let broken = true;
  let listBroken = true;
  const win = openWindow(t, {
    state: () => panelState({
      temporary: { scope: 's', entries },
      problems: listBroken ? [problem('all', { source: '', syncAll: true, reveal: NOWHERE })] : [],
    }, { repositories: [repository('r1', broken ? { kind: 'error', text: 'error', error: 'x', cause: 'sync failed', again: true } : {})] }),
    answers: {
      removeTemporary: ({ ids }) => { entries = entries.filter((e) => !ids.includes(e.id)); return {}; },
      syncNow: ({ repoKeys }) => { if (repoKeys) { broken = false; } else { listBroken = false; } return {}; },
    },
  });
  await win.draw();
  const after = async (row, action) => {
    win.focused.length = 0;
    await win.press(row, action);
    return win.focused;
  };
  assert.deepEqual(await after('temporary:one', 'temporary-remove'), ['temporary:two']);
  assert.deepEqual(await after('temporary:two', 'temporary-remove'), ['add-temporary'], 'the last one');
  // the repository can still be synced, from its menu: its button is gone
  assert.deepEqual(await after('repo:r1', 'sync'), ['repo:r1']);
  assert.deepEqual(await after('problem:all', 'sync-all'), ['add-temporary']);
  assert.deepEqual(await after('section:catalog', 'sync-all'), [], 'this one stays');
});

test('two items of one name have their path in the text, the tooltip and what their buttons are called', () => {
  const rows = treeRows(twins(), allOpen).filter((r) => r.name === 'twin');
  assert.deepEqual(rows.map((r) => r.detail), ['skill · skills/a/twin', 'skill · skills/b/twin']);
  assert.deepEqual(rows.map((r) => r.source), ['team · P · skills/a/twin', 'team · P · skills/b/twin']);
  assert.ok(rows.every((r, i) => r.help.endsWith(`team · P · skills/${'ab'[i]}/twin`)));
  // under an addition, also when they are in two plugins
  const member = (id, plugin_) => ({ ...ADDITION.items[0], id, name: 'twin', plugin: plugin_, detail: `skill · ${plugin_}` });
  const entry = { ...DEBUG, items: [member('team:p/skills/a/twin', 'P'), member('team:p/skills/b/twin', 'P'), member('team:q/skills/a/twin', 'Q')] };
  const members = panelOf(panelState({ temporary: { scope: 's', entries: [entry] } })).filter((r) => r.key.startsWith('temporary-item:'));
  assert.deepEqual(members.map((r) => r.detail), ['skill · P · skills/a/twin', 'skill · P · skills/b/twin', 'skill · Q']);
  assert.equal(new Set(members.map((r) => r.actions[0].say)).size, 3);
});

test('two repositories of one name say where they differ, and only the rows of Needs attention are tinted', async (t) => {
  const repositories = [
    repository('r1', { name: 'team', url: 'https://one.example.com/acme/team.git', cause: 'sync failed' }),
    repository('r2', { name: 'team', url: 'https://one.example.com/other/team.git', cause: 'sync failed' }),
  ];
  const problems = ['r1', 'r2'].map((key) => problem(`repo:${key}`, {
    name: 'team', source: '', reveal: { repo: key, plugin: null, item: null },
  }));
  const state = () => panelState({ problems }, { repositories, plugins: [] });
  const ofAttention = panelRows(state(), allOpen).filter((r) => r.key.startsWith('problem:'));
  assert.deepEqual(ofAttention.map((r) => r.detail), ['t · acme/team.git', 't · other/team.git']);
  const inCatalog = treeRows(state(), allOpen).filter((r) => r.name === 'team' && r.detail?.includes('team.git'));
  assert.deepEqual(inCatalog.map((r) => r.detail.split(' · ').at(-1)), ['acme/team.git', 'other/team.git']);

  const win = openWindow(t, { state, width: 600 });
  await win.draw();
  const tinted = (key) => all(byKey(win.side(), key)).some((n) => n.type === 'box' && n.props.fill === 'status-warning-bg');
  assert.equal(tinted('problem:repo:r1'), true);
  assert.equal(tinted('project'), false);
  assert.equal(tinted('repo:r1'), false);
});

test('the tint is at half its strength, except in a light theme', async (t) => {
  for (const [dark, opacity] of [[false, 1], [true, 0.5], [undefined, 0.5]]) {
    const win = openWindow(t, { state: everything, dark });
    await win.draw();
    const box = all(byKey(win.side(), 'problem:server')).find((n) => n.props.fill === 'status-warning-bg');
    assert.equal(box.props.opacity, opacity, String(dark));
  }
});

test('a row for several items is not one of a repository, and one of a repository says its URL once', () => {
  const url = (who) => `https://one.example.com/${who}/team.git`;
  const problems = [
    problem('reload', { name: '2 items', source: '' }),
    ...['r1', 'r2'].map((key) => problem(`repo:${key}`, { name: 'team', source: '', reveal: { repo: key, plugin: null, item: null } })),
  ];
  const rows = panelOf(panelState({ problems }, { repositories: [repository('r1', { name: 'team', url: url('acme') }), repository('r2', { name: 'team', url: url('other') })] }))
    .filter((r) => r.key.startsWith('problem:'));
  assert.deepEqual(rows.map((r) => r.source), ['', url('acme'), url('other')]);
  assert.equal(rows[0].help, 'why');
});

test('the focus on the settings page moves while a panel is open too, and after Mark all seen and Accept in the dialog', async (t) => {
  let presets = [{ id: 'one', name: 'one', items: 1, projects: 0 }];
  let marked = true;
  let paused = true;
  const state = (settings) => panelState({}, {
    ...(settings ? { project: null, setup: undefined } : {}),
    presets: { mine: presets, team: [] },
    repositories: [repository('r1', { cause: 'sync failed', again: presets.length > 0, kind: 'error', ...(marked ? { updates: { new: 1, updated: 0, removed: 0, head: 'h' } } : {}) })],
    plugins: [plugin([item('team:p/mcp/held', { kind: 'mcp', ...(paused ? { paused: pause } : {}) })])],
  });
  const win = openWindow(t, { state, answers: {
    syncNow: () => { presets = []; return {}; },
    markSeen: () => { marked = false; return {}; },
    getDiff: () => ({ id: pause.id, componentKey: 'k', title: 'held', path: 'a', before: '', after: 'x', status: 'modified' }),
    acceptPaused: () => { paused = false; return {}; },
  } });
  const page = () => win.page.render();
  // OpenCode draws both again
  const both = async () => { for (let i = 0; i < 4; i++) { page(); win.side(); await settled(); } };
  const focusAfter = async (press) => {
    await both();
    win.focused.length = 0;
    await press();
    await both();
    await new Promise((resolve) => setTimeout(resolve, 120));
    return win.focused;
  };
  await both();
  assert.deepEqual(await focusAfter(() => byKey(page(), 'repo:r1:sync').props.onPress()), ['repo:r1']);

  byKey(win.side(), 'repo:r1').props.onPress();
  byKey(win.side(), 'plugin:team:p').props.onPress();
  const [seen] = await focusAfter(() => byKey(win.side(), 'mark-seen').props.onPress());
  assert.equal(seen, 'repo:r1', 'the row after the line that went');

  for (const region of [true, false]) { // the dialog had the focus, wherever it was before
    paused = true;
    win.emit();
    win.region = region;
    assert.deepEqual(await focusAfter(async () => {
      await byKey(win.side(), 'item:team:p/mcp/held:diff').props.onPress();
      await all(win.viewer.render()).find((n) => n.type === 'button' && n.props.text === 'Accept').props.onPress();
    }), ['item:team:p/mcp/held'], String(region));
  }
});
