'use strict';

// The control above the message box, its menu and its command (request 103), with a server that answers as asked.

const test = require('node:test');
const assert = require('node:assert/strict');
const initMod = require('../opencode/gui/init');
const { drawMenu, menuOf, pillOf } = require('../opencode/gui/currentSetup');
const { rowsOfList } = require('./opencode-helpers');

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));
const node = (type, props, children) => ({ type, props: props || {}, children: (children || []).filter(Boolean) });
const ui = {
  col: (props, children) => node('col', props, children),
  row: (props, children) => node('row', props, children),
  frame: (props, children) => node('frame', props, children),
  text: (content, props) => {
    assert.equal(typeof content, 'string');
    return node('text', { ...props, content });
  },
  icon: (name, props) => node('icon', { ...props, name }),
  box: (props, children) => node('box', props, children),
  divider: (props) => node('divider', props),
  virtualList: (props) => node('virtualList', props, rowsOfList(props)),
  ...Object.fromEntries(['iconButton', 'button', 'checkbox', 'radio', 'field', 'select', 'code', 'diffView']
    .map((type) => [type, (props) => node(type, props)])),
};
const all = (tree) => [tree, ...tree.children.flatMap(all)];
const byKey = (tree, key) => all(tree).find((n) => n.props.key === key);
const texts = (tree) => all(tree).filter((n) => n.type === 'text').map((n) => n.props.content);
const rowKeys = (tree) => tree.children.map((n) => n.props.key.replace('current:', ''));

const entry = (id, more) => ({ id, label: 'code', source: 'team · P', saves: 'Saves ~40 tokens', ...more });
const COST = { total: 180, text: '~180', line: '~180 tokens in each request of a new chat', lines: ['first', 'second'] };
const stateFor = (location, more = {}, setup = {}) => ({
  configError: null,
  repositories: [],
  plugins: [],
  project: { key: `key-of-${location}`, directory: location, home: false, preset: { id: 'default', name: 'Backend' }, followsDefault: true, choices: { enabled: [], excluded: [] } },
  presets: { mine: [{ id: 'default', name: 'Backend', isDefault: true, items: 2, cost: '~180 tokens' }], team: [] },
  setup: {
    entry: { state: 'ok', label: 'Backend · ~180', title: 'Team plugins: up to date, preset Backend' },
    cost: COST,
    active: { total: 2, groups: [] },
    temporary: { scope: 'Every chat in app.', entries: [] },
    problems: [],
    ...setup,
  },
  ...more,
});
const chat = (directory = '/work/app', sessionId = 's1') => ({ directory, sessionId });
const view = (state, error = '') => ({ state, error });

test('the control: a plain name until there is something to say, else the entry with the icon of its state', () => {
  const plain = { label: 'Team plugins', icon: 'cube' };
  const warning = { icon: 'warning', tone: 'warning' };
  const pill = (state, more = {}, error = '') => pillOf(view(state, error), chat(), more);
  assert.deepEqual(pillOf(view(null), { directory: '', sessionId: '' }), plain);
  assert.deepEqual(pill(null), plain);
  assert.deepEqual(pill(null, {}, 'no plugin'), { ...plain, ...warning, title: 'Team plugins: not available' });
  assert.deepEqual(pill(stateFor('/a', { configError: { file: 'f', message: 'm' } })), { ...plain, ...warning, title: 'Team plugins: needs attention' });
  assert.deepEqual(pill(stateFor('/a', {}, { entry: undefined })), plain);
  const state = (kind) => stateFor('/a', {}, { entry: { state: kind, label: 'L', title: 'T' } });
  const shown = { label: 'L', title: 'T' };
  for (const [kind, icon] of [['ok', 'cube'], ['unconfigured', 'cube'], ['syncing', 'refresh'], ['offline', 'circle-ban-sign']]) {
    assert.deepEqual(pill(state(kind)), { ...shown, icon }, kind);
  }
  assert.deepEqual(pill(state('warning')), { ...shown, ...warning });
  assert.deepEqual(pill(state('ok'), {}, 'gone'), { ...shown, ...warning, title: `${shown.title}, couldn't be read again` });
  assert.deepEqual(pill(state('warning'), { syncing: true }), { ...shown, icon: 'refresh' }, 'syncing comes first');
  assert.deepEqual(pill(state('unconfigured'), { syncing: true }), { ...shown, icon: 'cube' });
  const home = stateFor('/h', { project: { ...stateFor('/h').project, home: true } });
  assert.deepEqual(pillOf(view(home), chat('/h', '')), plain);
  assert.equal(pillOf(view(home), chat('/h', 's')).label, 'Backend · ~180', 'a chat that was sent has that project');
});

test('the menu: its rows in each situation', () => {
  const keys = (state, where = chat(), error = '') => menuOf(view(state, error), where).map((r) => r.key.replace('current:', ''));
  assert.deepEqual(keys(null), ['message']);
  assert.deepEqual(keys(null, chat(), 'x'), ['error', 'retry', 'settings']);
  assert.deepEqual(keys(null, chat('', '')), ['message', 'settings']);
  assert.deepEqual(keys(stateFor('/a', { configError: { file: 'f', message: 'm' } })), ['message', 'settings']);
  const home = stateFor('/h', { project: { ...stateFor('/h').project, home: true } });
  assert.deepEqual(keys(home, chat('/h', '')), ['message', 'settings']);
  assert.deepEqual(keys(stateFor('/a', {}, { entry: { state: 'unconfigured' } })), ['message', 'settings']);
  const usual = ['heading', 'cost', 'before-actions', 'add', 'switch', 'panel', 'settings'];
  assert.deepEqual(keys(stateFor('/a')), usual);
  assert.deepEqual(keys(stateFor('/a'), chat(), 'x'), ['error', 'retry', ...usual]);
});

test('the menu names the chat\'s project, the estimate, two additions of one name and what needs attention', () => {
  const state = stateFor('/work/app', {}, { temporary: { scope: 'scope', entries: [entry('one'), entry('two', { source: 'Personal preset', saves: '' })] }, problems: [{}, {}] });
  const rows = menuOf(view(state), chat());
  const row = (key) => rows.find((r) => r.key === `current:${key}`);
  assert.equal(row('heading').text, 'app · Backend · 2 active items');
  assert.deepEqual([row('cost').text, row('cost').help], [COST.line, 'first\nsecond']);
  assert.match(row('scope').text, /this project on this server\. An open chat keeps/);
  assert.deepEqual([row('remove:one').second, row('remove:two').second], ['team · P · Saves ~40 tokens', 'Personal preset']);
  assert.deepEqual(row('remove:two').action, { id: 'remove', entry: 'two' });
  assert.ok(row('clear'));
  assert.equal(row('panel').end, '2 need attention');
  const draft = menuOf(view(state), chat('/work/app', '')).find((r) => r.key === 'current:panel');
  assert.deepEqual([draft.action, draft.second, draft.end], [undefined, 'Send a first message to open it', '2 need attention']);
  const loading = menuOf(view(stateFor('/a', {}, { active: null, cost: null })), chat('/a'));
  assert.deepEqual(loading.slice(0, 2).map((r) => r.text), ['a · Backend · loading…', 'Estimate: loading…']);
});

test('a path in the menu can wrap after each part, and is read out as it is', () => {
  const file = '/home/someone/.config/opencode/team-plugins.json';
  const rows = menuOf(view(stateFor('/a', { configError: { file, message: 'm' } })), chat());
  const drawn = drawMenu(ui, rows, () => {});
  const [shown] = texts(drawn);
  assert.ok(shown.includes('/\u200bhome/\u200bsomeone/'), JSON.stringify(shown));
  assert.ok(byKey(drawn, 'current:message').props.label.includes(file));
});

function makeEvent() {
  const listeners = new Set();
  return { Connect: (fn) => { listeners.add(fn); return { Disconnect: () => listeners.delete(fn) }; }, emit: (p) => listeners.forEach((fn) => fn(p)) };
}

// A window. tabs: what Tabs.List answers; host: false for one without the control or the composer.
function openWindow(t, { state = stateFor, answers = {}, tabs = [], selects = [], host = true, panel = () => {}, page = () => {} } = {}) {
  const win = { calls: [], dialogs: [], layout: [], focused: 0, composer: 0, selected: [], toasts: [], commands: [], refreshed: 0, redrawn: [], events: makeEvent(), specs: [] };
  const services = {
    Server: {
      OnEvent: () => win.events,
      RpcAsync: async (_id, method, input, options) => {
        const location = options?.directory || '';
        win.calls.push({ method, input, location });
        const answer = answers[method] || (method === 'getState' ? () => state(location) : () => ({}));
        try {
          return { json: { output: await answer(input, location) } };
        } catch (err) {
          return { json: { error: { message: err.message } } };
        }
      },
    },
    Dialog: {
      SelectAsync: async (spec) => { win.selected.push(spec); return selects.shift() ?? null; },
      PromptAsync: async () => null,
      ConfirmAsync: async () => true,
      Open: (id) => win.dialogs.push(id),
      Close: () => win.dialogs.push(''),
    },
    Layout: {
      OpenSettings: (id) => win.layout.push(`settings:${id}`),
      OpenPanel: (_id, props) => win.layout.push(`panel:${props.sessionId}`),
    },
    Tabs: { List: () => tabs, Focus: (id) => win.layout.push(`tab:${id}`) },
    ...(host ? { Composer: { Focus: () => { win.composer++; } } } : {}),
    Toast: { Error: (text) => win.toasts.push(text), Success: () => {}, Show: () => ({ Dismiss: () => {} }) },
    Menu: {}, Diff: { FromFiles: () => ({ Close: () => {} }) },
  };
  win.ctrl = initMod.createWindowController({
    GetService: (name) => services[name],
    AddCommand: (spec) => win.commands.push(spec),
    CreateEditor: () => ({ Changed: makeEvent(), Text: () => '', SetText: () => {} }),
    AddDialog: (spec) => { win.specs.push(spec); return { Refresh: () => { win.redrawn.push(spec.id); } }; },
    AddSettingsPage: (spec) => { page(spec); return { Refresh: () => {} }; },
    AddPanel: (spec) => { panel(spec); return { Refresh: () => {} }; },
    ...(host ? { AddComposerPill: (spec) => { win.pill = spec; return { Refresh: () => { win.refreshed++; } }; } } : {}),
  }, ui);
  t.after(() => win.ctrl.dispose());
  win.menu = (where = chat()) => win.pill.renderMenu({}, where);
  win.open = async (where = chat()) => {
    win.menu(where);
    await settled();
    return win.menu(where);
  };
  win.dialog = () => win.specs.find((s) => s.id === 'current-setup').render({}, {});
  win.press = async (tree, key) => {
    const found = byKey(tree, `current:${key}`);
    assert.ok(found?.props.onPress, `no button ${key} in ${JSON.stringify(texts(tree))}`);
    found.props.onPress();
    await settled();
    await settled();
  };
  win.command = () => win.commands.find((c) => c.id === 'current-setup').run();
  win.sent = (method) => win.calls.filter((c) => c.method === method);
  return win;
}

test('the control asks once, redraws when the answer comes, and asks again only after a change', async (t) => {
  const win = openWindow(t);
  assert.equal(win.pill.id, 'current-setup');
  assert.deepEqual(win.pill.show({ directory: '', sessionId: '' }), { label: 'Team plugins', icon: 'cube' });
  assert.equal(win.pill.show(chat()).label, 'Team plugins');
  win.pill.show(chat());
  assert.equal(win.sent('getState').length, 1, 'not twice while it is under way');
  await settled();
  assert.ok(win.refreshed > 0);
  assert.equal(win.pill.show(chat()).label, 'Backend · ~180');
  assert.equal(win.sent('getState').length, 1);
  assert.equal(win.pill.show(chat('/other')).label, 'Team plugins', 'another folder has its own');
  await settled();
  assert.deepEqual(win.sent('getState').map((c) => c.location), ['/work/app', '/other']);
});

test('a folder that fails is not asked again at every drawing', async (t) => {
  const win = openWindow(t, { answers: { getState: () => { throw new Error('boom'); } } });
  win.pill.show(chat());
  await settled();
  assert.equal(win.pill.show(chat()).tone, 'warning');
  win.pill.show(chat());
  await settled();
  assert.equal(win.sent('getState').length, 1);
  await win.press(win.menu(), 'retry');
  assert.equal(win.sent('getState').length, 2);
});

const two = (location) => stateFor(location, {}, { temporary: { scope: 'scope', entries: [entry('one'), entry('two')] } });

test('a removal names the addition and the project of the drawn menu, once, and leaves it open', async (t) => {
  let release;
  const win = openWindow(t, { state: two, answers: { removeTemporary: () => new Promise((resolve) => { release = resolve; }) } });
  const menu = await win.open();
  assert.deepEqual(rowKeys(menu).filter((k) => k.startsWith('remove:')), ['remove:one', 'remove:two']);
  byKey(menu, 'current:remove:two').props.onPress();
  byKey(menu, 'current:remove:two').props.onPress();
  byKey(menu, 'current:clear').props.onPress();
  await settled();
  assert.deepEqual(win.sent('removeTemporary'), [{ method: 'removeTemporary', input: { ids: ['two'], project: 'key-of-/work/app' }, location: '/work/app' }]);
  release({});
  await settled();
  await win.press(win.menu(), 'clear');
  assert.deepEqual(win.sent('removeTemporary')[1].input.ids, ['one', 'two'], 'those that the menu showed');
  assert.deepEqual([win.dialogs, win.layout, win.composer], [[], [], 0]);
});

test('Panel and settings close the menu through a dialog of ours, and leave the message box alone', async (t) => {
  const win = openWindow(t, { tabs: [{ id: 't1', sessionId: 's1', directory: '/work/app' }] });
  await win.press(await win.open(), 'panel');
  assert.deepEqual([win.dialogs, win.layout], [['current-setup', ''], ['tab:t1', 'panel:s1']]);
  assert.deepEqual(texts(win.dialog()), []);
  await win.press(win.menu(), 'settings');
  assert.equal(win.layout.at(-1), 'settings:team-plugins');
  assert.equal(win.composer, 0);
});

test('the command opens the same rows for the chat in front, sent or not', async (t) => {
  for (const [sessionId, panel] of [['s1', true], ['', false]]) {
    const win = openWindow(t, { tabs: [{ id: 't0', directory: '/x' }, { id: 't1', active: true, sessionId, directory: '/work/app' }] });
    win.command();
    assert.deepEqual(win.dialogs, ['current-setup']);
    win.dialog();
    await settled();
    assert.equal(texts(win.dialog())[0], 'app · Backend · 2 active items');
    assert.equal(Boolean(byKey(win.dialog(), 'current:panel').props.onPress), panel);
    win.specs.find((s) => s.id === 'current-setup').onDismiss();
    await settled();
    assert.equal(win.composer, 1);
  }
});

test('the rows of the command\'s dialog close it before they open something else', async (t) => {
  const win = openWindow(t, {
    tabs: [{ id: 't1', active: true, sessionId: 's1', directory: '/work/app' }], answers: { listTemporary: () => ({ scope: 'scope', rows: [] }) },
  });
  const press = async (key) => {
    win.command();
    win.dialog();
    await settled();
    win.dialogs.length = 0;
    await win.press(win.dialog(), key);
  };
  await press('add');
  assert.deepEqual(win.dialogs, ['', 'presets']);
  assert.deepEqual(texts(win.dialog()), [], 'it is empty by then');
  await press('switch');
  assert.deepEqual([win.dialogs[0], win.selected.length], ['', 1]);
  await press('panel');
  assert.deepEqual([win.dialogs, win.layout.at(-1)], [[''], 'panel:s1']);
});

test('a change on the server is asked for by the control and by the dialog of the command', async (t) => {
  const win = openWindow(t, { tabs: [{ id: 't1', active: true, sessionId: 's1', directory: '/work/app' }] });
  win.command();
  win.dialog();
  await settled();
  win.refreshed = 0;
  win.redrawn.length = 0;
  win.events.emit({ type: 'rpc.team-plugins.stateChanged', data: {} });
  await settled();
  assert.ok(win.refreshed > 0);
  assert.ok(win.redrawn.includes('current-setup'));
  const asked = win.sent('getState').length;
  win.pill.show(chat());
  win.dialog();
  await settled();
  assert.equal(win.sent('getState').length, asked + 1);
});

test('the command from the home folder says that the chat has no project, and without a tab says so', async (t) => {
  const home = (location) => stateFor(location, { project: { ...stateFor(location).project, home: true } });
  const win = openWindow(t, { state: home, tabs: [{ id: 't', active: true, directory: '/home/me' }] });
  win.command();
  win.dialog();
  await settled();
  assert.match(texts(win.dialog())[0], /^This chat has no project yet/);
  const none = openWindow(t);
  none.command();
  assert.deepEqual([none.dialogs, none.toasts.length], [[], 1]);
});

test('a window without the control has the command, and nothing fails', async (t) => {
  const win = openWindow(t, { host: false, tabs: [{ id: 't', active: true, sessionId: 's', directory: '/work/app' }] });
  assert.equal(win.pill, undefined);
  win.command();
  win.dialog();
  await settled();
  win.specs.find((s) => s.id === 'current-setup').onDismiss();
  await settled();
});

test('a picker that was opened from the control gives the message box the focus when it is left', async (t) => {
  const win = openWindow(t);
  await win.press(await win.open(), 'switch');
  assert.equal(win.selected.length, 1);
  assert.match(win.selected[0].options[0].description, /2 items · ~180 tokens/);
  assert.equal(win.composer, 1);
});

test('Add temporarily from the control keeps the chat\'s project and ends at the message box', async (t) => {
  const win = openWindow(t, { answers: { listTemporary: () => ({ scope: 'scope', rows: [] }) } });
  await win.press(await win.open(), 'add');
  assert.deepEqual(win.sent('listTemporary'), [{ method: 'listTemporary', input: { project: 'key-of-/work/app' }, location: '/work/app' }]);
  assert.equal(win.composer, 0);
  const presets = win.specs.find((s) => s.id === 'presets');
  byKey(presets.render(), 'temporary-cancel').props.onPress();
  await settled();
  assert.equal(win.composer, 1);
});

test('the same flows from the panel leave the focus, also after a flow of the control', async (t) => {
  let panel = null;
  const win = openWindow(t, { answers: { listTemporary: () => ({ scope: 'scope', rows: [] }) }, panel: (spec) => { panel = spec; } });
  const draw = () => panel.render({}, { directory: '/work/app' });
  draw();
  await settled();
  draw();
  await settled();
  const presets = () => win.specs.find((one) => one.id === 'presets');
  await win.press(await win.open(), 'add');
  presets().onDismiss();
  await settled();
  assert.equal(win.composer, 1);

  byKey(draw(), 'add-temporary').props.onPress();
  await settled();
  presets().onDismiss();
  byKey(draw(), 'project:preset-pick').props.onPress();
  await settled();
  assert.equal(win.composer, 1);
});

test('a last look shows its estimate', async (t) => {
  const shown = { title: 't', about: ['about'], sections: [], confirm: 'c', cost: '~1 → ~2 tokens' };
  const win = openWindow(t, { selects: ['default'], answers: { previewPreset: () => ({ view: shown, token: 't' }) } });
  await win.press(await win.open(), 'switch');
  const presets = win.specs.find((s) => s.id === 'presets');
  assert.ok(texts(presets.render()).includes('~1 → ~2 tokens'));
  assert.equal(win.composer, 0);
  presets.onDismiss();
  await settled();
  assert.equal(win.composer, 1);
});

test('the panel and the settings show the numbers beside what they are of', async (t) => {
  let panel = null;
  let page = null;
  const temporary = { scope: 'scope', entries: [entry('one', { count: 1, removes: 1, single: false, items: [] })] };
  const state = (location) => (location
    ? stateFor(location, {}, { temporary, active: { total: 12, groups: [] } })
    : stateFor('', {
      project: null,
      presets: {
        mine: [{ id: 'default', name: 'Default', isDefault: true, projects: 0, items: 12, unused: 0, unavailable: 0, cost: '~180 tokens' }],
        team: [{ repoKey: 'r', repoName: 'team', name: 'backend', description: 'Servers', items: 3, unused: 0, cost: '~60 tokens' }],
      },
    }));
  openWindow(t, { state, panel: (spec) => { panel = spec; }, page: (spec) => { page = spec; } });
  const draw = async (render) => {
    render();
    await settled();
    return render();
  };
  const side = await draw(() => panel.render({}, { directory: '/a' }));
  assert.match(byKey(side, 'active').props.label, /12 · ~180 tokens/);
  assert.match(byKey(side, 'active').props.help, /What OpenCode was given in this project\nfirst\nsecond$/);
  assert.match(byKey(side, 'temporary:one').props.label, /team · P · Saves ~40 tokens/);
  assert.match(byKey(side, 'temporary:one').props.help, /An open chat keeps the skills it started with\./);
  const settings = await draw(() => page.render());
  const presets = all(settings).filter((n) => /~\d+ tokens/.test(n.props.label || ''));
  assert.deepEqual(presets.map((n) => /~\d+ tokens/.exec(n.props.label)[0]), ['~180 tokens', '~60 tokens']);
  assert.ok(presets.every((n) => /Estimate for a new chat/.test(n.props.help)));
});

test('the picker of temporary additions says what a row would add', async (t) => {
  const row = { source: { kind: 'item', repoKey: 'r1', id: 'team:p/mcp/s' }, label: 'Choice', detail: 'Source', items: 3, names: [], skipped: [], note: '', group: 'available', section: 'Available to add', tokens: '~+120 tokens' };
  const win = openWindow(t, { answers: { listTemporary: () => ({ scope: 'scope', rows: [row] }) } });
  await win.press(await win.open(), 'add');
  const shown = win.specs.find((s) => s.id === 'presets').render();
  // what it adds and where it is from, each on a line of its own
  const lines = texts(shown);
  assert.deepEqual(lines.slice(lines.indexOf('Choice')), ['Choice', '+3 items · ~+120 tokens', 'Source']);
});

test('a flow that ends by itself, as an addition that runs no code, ends at the message box too', async (t) => {
  const row = { source: { kind: 'item', repoKey: 'r1', id: 'team:p/skills/a' }, label: 'a', detail: 'd', items: 1, names: [], skipped: [], note: '', group: 'available', section: 'Available to add', tokens: '' };
  const win = openWindow(t, {
    answers: {
      listTemporary: () => ({ scope: 'scope', rows: [row] }),
      previewTemporary: () => ({ view: { about: ['scope'] }, token: 't', runsCode: false }),
    },
  });
  await win.press(await win.open(), 'add');
  const shown = win.specs.find((s) => s.id === 'presets').render();
  byKey(shown, 'temporary-row:item:r1:team:p/skills/a').props.onPress();
  await settled();
  await settled();
  assert.equal(win.sent('addTemporary').length, 1);
  assert.equal(win.composer, 1);
});

test('an answer that comes late stays with its folder, and a refresh leaves the focus', async (t) => {
  let release;
  const win = openWindow(t, {
    answers: {
      getState: (_input, location) => (location === '/slow'
        ? new Promise((resolve) => { release = () => resolve(stateFor('/slow', {}, { entry: { state: 'ok', label: 'Slow', title: '' } })); })
        : stateFor(location)),
    },
  });
  win.pill.show(chat('/slow'));
  win.pill.show(chat('/a'));
  await settled();
  release();
  await settled();
  assert.equal(win.pill.show(chat('/a')).label, 'Backend · ~180');
  assert.equal(texts(win.menu(chat('/a')))[0], 'a · Backend · 2 active items');
  assert.equal(win.pill.show(chat('/slow')).label, 'Slow');
  win.events.emit({ type: 'rpc.team-plugins.stateChanged', data: {} });
  await settled();
  assert.equal(win.composer, 0);
});
