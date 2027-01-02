'use strict';

// My setup and Catalog in a panel of OpenCode's window (request 101), with a server that answers as asked.

const test = require('node:test');
const assert = require('node:assert/strict');
const initMod = require('../opencode/gui/init');
const { COVERED_HELP } = require('../opencode/gui/tree');
const { rowsOfList } = require('./opencode-helpers');

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const node = (type, props, children) => ({ type, props: props || {}, children: (children || []).filter(Boolean) });
const ui = {
  col: (props, children) => node('col', props, children),
  row: (props, children) => node('row', props, children),
  frame: (props, children) => node('frame', props, children),
  text: (content, props) => node('text', { ...props, content }),
  icon: (name, props) => node('icon', { ...props, name }),
  box: (props, children) => node('box', props, children),
  divider: (props) => node('divider', props),
  virtualList: (props) => node('virtualList', props, rowsOfList(props)),
  ...Object.fromEntries(['iconButton', 'button', 'checkbox', 'select', 'code', 'diffView'].map((type) => [type, (props) => node(type, props)])),
};
const all = (tree) => [tree, ...tree.children.flatMap(all)];
const byKey = (tree, key) => all(tree).find((n) => n.props.key === key);
const listOf = (tree) => byKey(tree, 'list');
const labels = (tree) => listOf(tree).children.map((n) => (n.type === 'frame' ? n : n.children[0])?.props.label).filter(Boolean);
const keys = (tree) => Array.from({ length: listOf(tree).props.count }, (_, i) => listOf(tree).props.rowKey(i));

const CODE = 'team:p/skills/code';
const item = (id, more) => ({
  id, kind: 'skill', name: id.split('/').pop(), selected: true, published: true, loaded: true, collision: null, warnings: [], openable: true, ...more,
});
const activeItem = (id, more) => ({
  key: id, id, name: id.split('/').pop(), source: 'team', note: '', help: 'h', checked: true, openable: true, gone: false, ...more,
});
const PROBLEM = {
  key: 'server:team:p/mcp/s', name: 's', text: 'not connected', source: 'team', help: 'why', reveal: { repo: 'r1', plugin: 'team:p', item: 'item:team:p/mcp/s' },
  retry: { repoKey: 'r1', id: 'team:p/mcp/s' },
};
const stateFor = (location) => ({
  configError: null,
  project: location ? { key: `key-of-${location}`, directory: location, preset: { id: 'default', name: 'Backend' }, followsDefault: true, choices: { enabled: [], excluded: [] } } : null,
  presets: { mine: [], team: [] },
  repositories: [{ key: 'r1', name: 'team', url: 'u', branch: '', local: false, kind: 'ok', text: 'up to date', error: '', ...(location ? { counts: { active: 8, available: 74, other: 5 } } : {}) }],
  plugins: [{
    id: 'team:p', name: 'p', displayName: 'P', repoKey: 'r1', checked: true, indeterminate: false, whole: true, pausedScripts: [], unsupported: [],
    ...(location ? { counts: { active: 8, available: 12, other: 1 } } : {}),
    items: [item(CODE), item('team:p/mcp/s', { kind: 'mcp', connection: { status: 'failed', reason: 'other', ref: PROBLEM.retry } })],
  }],
  ...(location ? {
    setup: {
      active: { total: 2, groups: [{ kind: 'skill', label: 'Skills', items: [activeItem(CODE), activeItem('team:p/skills/old', { key: 'r1|old', checked: false, openable: false, gone: true })] }] },
      customizations: { added: 3, excluded: 2, help: 'h', items: [{ id: CODE, label: '+ P / code', detail: 'team', help: 'x' }] },
      problems: [PROBLEM],
      undo: null,
    },
  } : {}),
});

function makeEvent() {
  const listeners = new Set();
  return { Connect: (fn) => { listeners.add(fn); return { Disconnect: () => listeners.delete(fn) }; }, emit: (p) => listeners.forEach((fn) => fn(p)) };
}

function openWindow(t, { state = stateFor, answers = {}, confirm = true, selects = [] } = {}) {
  const win = { calls: [], focused: [], opened: [], confirms: [], selected: [], toasts: [], menus: [], pick: null, confirm, stateChanged: makeEvent() };
  const services = {
    Server: {
      OnEvent: () => win.stateChanged,
      RpcAsync: async (_id, method, input, options) => {
        const location = options?.directory || '';
        win.calls.push({ method, input, location });
        const answer = answers[method] || (method === 'getState' ? () => state(input.settings ? '' : location) : () => ({}));
        try {
          return { json: { output: await answer(input, location) } };
        } catch (err) {
          return { json: { error: { message: err.message } } };
        }
      },
    },
    Dialog: {
      ConfirmAsync: async (spec) => { win.confirms.push(spec); return win.confirm; },
      SelectAsync: async (spec) => { win.selected.push(spec); return selects.shift() ?? null; },
      Open: () => {}, Close: () => {},
    },
    Layout: { OpenSettings: (id) => win.opened.push(id), Focus: (key) => win.focused.push(key) },
    Toast: { Error: (text) => win.toasts.push(text), Success: () => {}, Show: () => ({ Dismiss: () => {} }) },
    // what the user picks from the next menu that opens
    Menu: { OpenAsync: async (spec) => { win.menus.push(spec); return win.pick; } }, Diff: { FromFiles: () => ({ Close: () => {} }) },
  };
  win.ctrl = initMod.createWindowController({
    GetService: (name) => services[name],
    AddCommand: () => {},
    AddDialog: () => ({ Refresh: () => {} }),
    AddSettingsPage: (spec) => { win.page = spec; return { Refresh: () => {} }; },
    AddPanel: (spec) => { win.panel = spec; return { Refresh: () => {} }; },
  }, ui);
  t.after(() => win.ctrl.dispose());
  win.side = (directory = '/a') => win.panel.render({}, { directory });
  win.draw = async (directory = '/a') => {
    win.side(directory);
    await settled();
    return win.side(directory);
  };
  // a press on a row, or on an action of it: its button, else its entry in the row's menu
  win.press = async (key, action, directory) => {
    const tree = win.side(directory);
    let target = byKey(tree, action ? `${key}:${action}` : key);
    if (!target && action && byKey(tree, `${key}:more`)) {
      win.pick = action;
      target = byKey(tree, `${key}:more`);
    }
    assert.ok(target, `no ${key} ${action || ''} in ${keys(tree)}`);
    target.props.onPress();
    await settled();
    win.pick = null;
  };
  // the actions that a row's menu offers, [] without one
  win.offered = async (key, tree = win.side()) => {
    const more = byKey(tree, `${key}:more`);
    if (!more) {
      return [];
    }
    more.props.onPress();
    await settled();
    return win.menus.at(-1).items.map((item) => item.id);
  };
  win.sent = (method) => win.calls.filter((c) => c.method === method);
  return win;
}

const TEMP_SCOPE = 'Every chat in a on this OpenCode server, command line included.';
const TEMP_SOURCE = 'team · P · skill';
const TEMP_ITEM = { id: CODE, name: 'code', kind: 'skill', state: '', detail: 'skill · P', help: '', temporaryOnly: true, openable: true };
const TEMP_ENTRIES = [
  { id: 'one', label: 'code', source: TEMP_SOURCE, kind: 'item', single: true, count: 1, removes: 0, items: [TEMP_ITEM] },
  { id: 'two', label: 'Debug', source: 'Personal preset', kind: 'personal', single: false, count: 1, removes: 0, items: [TEMP_ITEM] },
];

function temporaryState(location) {
  const state = stateFor(location);
  if (!location) {
    return state;
  }
  const selected = location === '/kept';
  const unusable = location === '/unsupported';
  const temporary = ['one', 'two'];
  const [plugin] = state.plugins;
  const skill = item(CODE, { selected, temporary });
  plugin.items[0] = skill;
  plugin.items[1].selected = false;
  if (unusable) {
    plugin.unsupported = [{ ...plugin.items.shift(), reason: 'Item file could not be read' }];
  }
  state.setup.active.groups[0].items[0] = activeItem(CODE, { checked: selected, temporary, unusable });
  const status = unusable ? 'unavailable' : selected ? 'also in this project' : '';
  const entries = TEMP_ENTRIES.map((entry) => ({
    ...entry, items: [{ ...TEMP_ITEM, state: status, temporaryOnly: !unusable && !selected }],
  }));
  state.setup.temporary = { scope: TEMP_SCOPE, entries };
  return state;
}

test('the Temporary group shows sources once and sends Keep, removal and Clear to its project', async (t) => {
  const win = openWindow(t, { state: temporaryState, selects: ['two'] });
  const tree = await win.draw();
  for (const key of ['temporary', 'temporary-scope', 'temporary:one', 'temporary:two', 'add-temporary']) {
    assert.ok(keys(tree).includes(key), key);
  }
  assert.equal(byKey(tree, 'temporary-scope').props.content, TEMP_SCOPE);
  assert.equal(byKey(tree, 'temporary:one').props.label, `code, ${TEMP_SOURCE}`);
  await win.press('temporary:two');
  await win.press(`temporary-item:two:${CODE}`, 'temporary-keep');
  await win.press('temporary:one', 'temporary-remove');
  assert.deepEqual(win.selected, [], 'a single supplier needs no choice');
  await win.press('active');
  await win.press('active-group:skill');
  await win.press(`active:${CODE}`, 'temporary-remove');
  assert.deepEqual(win.selected, [{ title: 'Remove which temporary addition?', options: [
    { value: 'one', label: 'code', description: TEMP_SOURCE }, { value: 'two', label: 'Debug', description: 'Personal preset' },
  ] }]);
  await win.press('temporary', 'temporary-clear');
  assert.deepEqual(win.sent('keepTemporary'), [{ method: 'keepTemporary', input: { id: CODE, project: 'key-of-/a' }, location: '/a' }]);
  assert.deepEqual(win.sent('removeTemporary').map(({ input, location }) => [input, location]),
    [['one'], ['two'], ['one', 'two']].map((ids) => [{ ids, project: 'key-of-/a' }, '/a']));
});

test('Catalog and Active items use clocks, explain covered ticks, and only offer Keep for usable items', async (t) => {
  const win = openWindow(t, { state: temporaryState });
  await win.draw();
  for (const row of ['repo:r1', 'plugin:team:p', 'active', 'active-group:skill']) {
    await win.press(row);
  }
  const rows = [`item:${CODE}`, `active:${CODE}`];
  for (const row of rows) {
    const tree = win.side();
    assert.ok(all(byKey(tree, row)).some((node) => node.type === 'icon' && node.props.name === 'clock'));
    assert.equal(byKey(tree, `${row}:box`), undefined);
    assert.ok((await win.offered(row)).includes('temporary-keep'));
  }
  const kept = await win.draw('/kept');
  const unsupported = await win.draw('/unsupported');
  for (const row of rows) {
    assert.ok(byKey(kept, `${row}:box`).props.help.includes(COVERED_HELP));
    assert.ok(!(await win.offered(row, kept)).includes('temporary-keep'));
    const offered = await win.offered(row, unsupported);
    assert.ok(!offered.includes('temporary-keep'));
    assert.ok(offered.includes('temporary-remove'));
  }
  assert.equal(byKey(unsupported, 'temporary:one').props.label, `code, unavailable · ${TEMP_SOURCE}`);
  await win.press('item:team:p/mcp/s', 'temporary-add');
  assert.deepEqual(win.sent('previewTemporary')[0].input, { project: 'key-of-/a', source: { kind: 'item', repoKey: 'r1', id: 'team:p/mcp/s' } });
});

test('the panel: header, My setup, Catalog, and what a narrow window offers', async (t) => {
  const win = openWindow(t);
  const tree = await win.draw();
  assert.deepEqual(win.panel.mobile, { title: 'Team Plugins', order: 50, kind: 'menu', icon: 'cube' });
  assert.deepEqual(labels(tree), [
    'My setup, open', 'a, /a', 'Needs attention, 1, open', 's, not connected · team', 'Project customizations, +3 −2, folded',
    'Active items, 2, folded', 'Catalog, open', 'team, 8/74, folded', 'Manage repositories…',
  ]);
  assert.equal(byKey(tree, 'add-repository'), undefined);
  assert.ok(!(await win.offered('repo:r1', tree)).includes('remove'));
  assert.equal(byKey(tree, 'project:preset-pick').props.label, 'Switch preset, Backend, default preset');
  assert.match(byKey(tree, 'repo:r1').props.help, /8 loaded, of 74 that OpenCode can load\. 5 others can't be loaded in OpenCode\./);
  await win.press('project', 'settings');
  await win.press('manage');
  assert.deepEqual(win.opened, ['team-plugins', 'team-plugins']);
  await win.press('section:catalog', 'sync-all');
  assert.equal(win.sent('syncNow').length, 1);
  await win.press('repo:r1');
  await win.press('plugin:team:p');
  assert.ok(labels(win.side()).includes('P, 8/12, open'));
  assert.match(byKey(win.side(), 'plugin:team:p').props.help, /8 loaded, of 12 that OpenCode can load\. 1 other can't be loaded in OpenCode\./);
  assert.equal(byKey(win.side(), 'problem:server:team:p/mcp/s:retry').props.help, 'Try again. Starts it in every open project where it isn\'t connected.');
  assert.equal(byKey(win.side(), 'item:team:p/mcp/s:retry').props.help, byKey(win.side(), 'problem:server:team:p/mcp/s:retry').props.help);
});

test('the settings page has no My setup and no counts', async (t) => {
  const win = openWindow(t);
  win.page.render();
  await settled();
  byKey(win.page.render(), 'repo:r1').props.onPress();
  const tree = win.page.render();
  assert.ok(!keys(tree).some((k) => k.startsWith('section:') || k === 'manage'));
  assert.ok(labels(tree).includes('P, open') || labels(tree).includes('P, folded'));
  win.menus = [];
  byKey(tree, 'repo:r1:more').props.onPress();
  await settled();
  assert.ok(win.menus[0].items.some((item) => item.id === 'remove'));
});

test('what is new is a row of Catalog too, and an empty list adds none', async (t) => {
  const win = openWindow(t, {
    state: (location) => {
      const answer = stateFor(location);
      answer.repositories[0].updates = { new: 1, updated: 2, removed: 0, head: 'c1' };
      return answer;
    },
  });
  const tree = await win.draw();
  assert.equal(keys(tree)[keys(tree).indexOf('section:catalog') + 1], 'updates');
  byKey(tree, 'mark-seen').props.onPress();
  await settled();
  assert.equal(win.sent('markSeen').length, 1);
  const bare = openWindow(t, { state: (location) => ({ ...stateFor(location), repositories: [], plugins: [] }) });
  assert.deepEqual(keys(await bare.draw()).slice(-2), ['section:catalog', 'manage']);
});

test('the count says loading while what was given is unknown', async (t) => {
  const win = openWindow(t, { state: (l) => ({ ...stateFor(l), setup: { active: null, customizations: null, problems: [], undo: null } }) });
  const tree = await win.draw();
  assert.ok(labels(tree).includes('Active items, loading…, folded'));
  assert.ok(!labels(tree).some((l) => /Needs attention|Project customizations/.test(l)));
});

test('rows are drawn again at each drawing, and folds stay over refreshes', async (t) => {
  const win = openWindow(t);
  const first = await win.draw();
  assert.notEqual(listOf(win.side()).props.version, listOf(first).props.version);
  await win.press('active');
  await win.press('active-group:skill');
  await win.press('customizations');
  await win.press('section:setup');
  assert.deepEqual(labels(win.side()).slice(0, 2), ['My setup, a · Backend, folded', 'Catalog, open']);
  await win.press('section:setup');
  win.stateChanged.emit({ generation: 2 });
  await settled();
  const tree = await win.draw();
  assert.ok(labels(tree).includes('code, team'));
  assert.ok(labels(tree).includes('+ P / code, team'));
  assert.ok(byKey(tree, `active:${CODE}:box`));
  assert.equal(byKey(tree, 'active:r1|old:box'), undefined, 'gone: no box');
  assert.equal(byKey(tree, 'active:r1|old:reveal'), undefined);
  assert.equal(win.focused.length, 0, 'a refresh never takes the keyboard');
});

test('Reveal unfolds, scrolls to the row and focuses it, also a second time, and never by itself', async (t) => {
  const win = openWindow(t);
  await win.draw();
  await win.press('active');
  await win.press('active-group:skill');
  const reveal = async () => {
    await win.press(`active:${CODE}`, 'reveal');
    const list = listOf(win.side()).props;
    assert.equal(list.rowKey(list.scrollToIndex), `item:${CODE}`);
    await later(120);
    assert.equal(listOf(win.side()).props.scrollToIndex, undefined);
  };
  await reveal();
  assert.ok(labels(win.side()).includes('P, 8/12, open'));
  await reveal();
  assert.deepEqual(win.focused, [`item:${CODE}`, `item:${CODE}`]);
  win.stateChanged.emit({ generation: 2 });
  await settled();
  await win.draw();
  await later(120);
  assert.equal(win.focused.length, 2);
  // a problem goes to its row too
  await win.press('problem:server:team:p/mcp/s');
  win.side(); // OpenCode draws after a Refresh, and that drawing scrolls
  await later(120);
  assert.equal(win.focused.at(-1), 'item:team:p/mcp/s');
});

test('an untick in Active items is sent with the project of its drawing, and can be undone', async (t) => {
  let undo = null;
  let loaded = true;
  const state = (location) => {
    const answer = stateFor(location);
    if (location) {
      answer.setup.undo = undo;
      answer.setup.active = { total: loaded ? 1 : 0, groups: loaded ? [{ kind: 'skill', label: 'Skills', items: [activeItem(CODE)] }] : [] };
    }
    return answer;
  };
  const win = openWindow(t, {
    state,
    answers: {
      toggleItem: () => { undo = { id: CODE, label: 'code' }; loaded = false; return {}; },
      undoUntick: (input) => { undo = null; return { generation: 2, id: input.id, kind: 'skill' }; },
    },
  });
  await win.draw();
  await win.press('active');
  await win.press('active-group:skill');
  const box = byKey(win.side(), `active:${CODE}:box`).props;
  win.side('/b'); // another chat is in front when the box is pressed
  await box.onChange({ checked: false });
  assert.deepEqual([win.sent('toggleItem')[0].location, win.sent('toggleItem')[0].input], ['/a', { id: CODE, checked: false, project: 'key-of-/a', undo: true }]);
  const tree = await win.draw();
  assert.ok(labels(tree).includes('Active items, 0, open'), 'it unfolds though Undo is all there is');
  assert.ok(labels(tree).includes('code removed'));
  await win.press('undo');
  assert.deepEqual([win.sent('undoUntick')[0].location, win.sent('undoUntick')[0].input], ['/a', { id: CODE, project: 'key-of-/a' }]);
  await win.draw(); // not loaded yet
  loaded = true;
  win.stateChanged.emit({ generation: 3 });
  await settled();
  await win.draw();
  await win.draw();
  await later(120);
  assert.deepEqual(win.focused, [`active:${CODE}`]);
});

test('the focus of an Undo is dropped with another project, another action, or after two seconds', async (t) => {
  let loaded = false;
  let release = null;
  let generation = 1;
  const state = (location) => {
    const answer = stateFor(location);
    if (location) {
      answer.setup.undo = { id: CODE, label: 'code' };
      answer.setup.active = { total: 0, groups: loaded ? [{ kind: 'skill', label: 'Skills', items: [activeItem(CODE)] }] : [] };
    }
    return answer;
  };
  let slow = false;
  const win = openWindow(t, {
    state,
    answers: {
      undoUntick: async (input) => {
        if (slow) {
          await new Promise((resolve) => { release = resolve; });
        }
        return { id: input.id, kind: 'skill' };
      },
    },
  });
  const expect = async (what, between) => {
    loaded = false;
    win.stateChanged.emit({ generation: ++generation });
    await settled();
    await win.draw();
    await win.press('undo');
    await between();
    loaded = true;
    win.stateChanged.emit({ generation: ++generation });
    await settled();
    await win.draw();
    await win.draw();
    await later(120);
    assert.deepEqual(win.focused, [], what);
  };
  await win.draw();
  await win.press('active');
  loaded = true;
  win.stateChanged.emit({ generation: ++generation });
  await settled();
  await win.draw();
  await win.press('active-group:skill');
  await expect('another project was drawn', async () => { await win.draw('/b'); });
  await expect('another action', async () => { await win.press('customizations'); });
  await expect('too late', async () => { await later(2100); });
  slow = true;
  await expect('a late answer after another action', async () => {
    await win.press('customizations');
    release();
    await settled();
  });
});

test('Undo unfolds the group of the item that comes back, unless the user went on meanwhile', async (t) => {
  let release = null;
  const win = openWindow(t, {
    state: (location) => {
      const answer = stateFor(location);
      if (location) {
        answer.setup.undo = { id: CODE, label: 'code' };
      }
      return answer;
    },
    answers: { undoUntick: async (input) => { await new Promise((resolve) => { release = resolve; }); return { id: input.id, kind: 'skill' }; } },
  });
  const isOpen = () => labels(win.side()).includes('Skills, 2, open');
  await win.draw();
  await win.press('active');
  await win.press('undo');
  await win.press('customizations');
  release();
  await settled();
  await win.draw();
  assert.equal(isOpen(), false);
  await win.press('undo');
  release();
  await settled();
  await win.draw();
  assert.equal(isOpen(), true);
  await later(120);
  assert.deepEqual(win.focused, [`active:${CODE}`]);
});

test('a press on an active item opens its file', async (t) => {
  const win = openWindow(t);
  await win.draw();
  await win.press('active');
  await win.press('active-group:skill');
  await win.press(`active:${CODE}`);
  assert.deepEqual(win.sent('getItemFile').map((c) => c.input), [{ id: CODE }]);
  assert.equal(byKey(win.side(), 'active:r1|old').props.onPress, undefined, 'gone: nothing to open');
});

test('Catalog unfolds when something new is marked, not again once folded', async (t) => {
  let marked = {};
  const win = openWindow(t, { state: (location) => ({ ...stateFor(location), marked, open: Object.fromEntries(Object.keys(marked).map((key) => [key, ['repo:r1', 'plugin:team:p']])) }) });
  await win.draw();
  await win.press('section:catalog');
  const refreshed = async () => {
    win.stateChanged.emit({ generation: Math.random() });
    await settled();
    return labels(await win.draw());
  };
  assert.ok((await refreshed()).includes('Catalog, folded'));
  marked = { [`item:${CODE}`]: 'new' };
  const shown = await refreshed();
  assert.ok(shown.includes('Catalog, open') && shown.some((l) => l.startsWith('code, skill')));
  await win.press('section:catalog');
  marked = {}; // as rowsToOpen answers for what was shown already
  assert.ok((await refreshed()).includes('Catalog, folded'));
});

test('a late answer of one project never shows in the other', async (t) => {
  const release = {};
  const win = openWindow(t, {
    state: async (location) => {
      if (location) {
        await new Promise((resolve) => { release[location] = resolve; });
      }
      const answer = stateFor(location);
      if (location === '/b') {
        answer.setup.active.total = 7;
      }
      return answer;
    },
  });
  const count = (directory) => {
    const tree = win.side(directory);
    return listOf(tree) ? labels(tree).find((l) => l.startsWith('Active items')) : 'nothing yet';
  };
  assert.deepEqual([count('/a'), count('/b')], ['nothing yet', 'nothing yet']);
  await settled();
  release['/a']();
  await settled();
  assert.deepEqual([count('/b'), count('/a')], ['nothing yet', 'Active items, 2, folded']);
  release['/b']();
  await settled();
  assert.deepEqual([count('/b'), count('/a')], ['Active items, 7, folded', 'Active items, 2, folded']);
});

test('customizations: one is removed, all after a question', async (t) => {
  const win = openWindow(t, { confirm: false });
  await win.draw();
  await win.press('customizations');
  await win.press(`choice:${CODE}`, 'reset');
  await win.press('customizations', 'reset-all');
  assert.deepEqual(win.sent('resetChoices').map((c) => [c.location, c.input]), [['/a', { project: 'key-of-/a', id: CODE }]]);
  assert.match(win.confirms[0].body, /Backend/);
  win.confirm = true;
  await win.press('customizations', 'reset-all');
  assert.deepEqual(win.sent('resetChoices').at(-1).input, { project: 'key-of-/a' });
});

// ---- the first use of a project (request 104) --------------------------------------------------------------------

const EMPTY_SETUP = { active: { total: 0, groups: [] }, temporary: { scope: TEMP_SCOPE, entries: [] }, customizations: null, problems: [], undo: null };
const FRONT = { ...stateFor('/a').plugins[0], id: 'front:q', name: 'q', displayName: 'Q', repoKey: 'r2', items: [] };

// A project with a repository that has no plugin, then one that has, and nothing chosen.
const chooseState = (location) => {
  const answer = stateFor(location);
  if (!location) {
    return answer;
  }
  const [team] = answer.repositories;
  return { ...answer, start: 'choose', repositories: [{ ...team, key: 'r0', name: 'bare' }, { ...team, key: 'r2', name: 'front' }], plugins: [FRONT], setup: EMPTY_SETUP };
};

// A project without any repository. more: what is left of it in setup, and in project.
const noRepository = (setup = {}, project = {}) => (location) => ({
  ...stateFor(location),
  start: 'repository',
  repositories: [],
  plugins: [],
  ...(location ? { project: { ...stateFor(location).project, ...project }, setup: { ...EMPTY_SETUP, ...setup } } : {}),
});

test('while nothing is chosen, My setup has one sentence and the three ways to start', async (t) => {
  const win = openWindow(t, { state: chooseState, selects: ['default'] });
  const tree = await win.draw();
  assert.deepEqual(keys(tree), [
    'section:setup', 'project', 'start', 'start-preset', 'start-browse', 'add-temporary', 'gap', 'section:catalog', 'repo:r0', 'repo:r2', 'manage',
  ]);
  assert.ok(all(tree).some((n) => n.type === 'text' && n.props.content === 'Nothing is chosen for this project yet.' && n.props.wrap));
  assert.deepEqual(labels(tree).slice(2, 5), ['Choose a preset…', 'Browse catalog', 'Add temporarily…']);
  assert.equal(byKey(tree, 'project:preset-pick'), undefined, 'nothing chosen: no preset to switch');
  assert.deepEqual(['start-preset', 'start-browse'].map((key) => all(byKey(tree, key)).find((n) => n.type === 'icon').props.name), ['sliders', 'folder']);

  // of the project of the drawing, also with another one in front by then
  const drawn = byKey(win.side('/a'), 'start-preset');
  await win.draw('/b');
  drawn.props.onPress();
  await settled();
  assert.equal(win.selected[0].title, 'Preset for a');
  assert.deepEqual(win.sent('previewPreset').map((c) => [c.input.project, c.location]), [['key-of-/a', '/a']]);
  byKey(win.side('/a'), 'add-temporary').props.onPress();
  await settled();
  assert.deepEqual(win.sent('listTemporary').map((c) => [c.input.project, c.location]), [['key-of-/a', '/a']]);
});

test('Browse catalog unfolds and focuses the first repository that has a plugin, else the first', async (t) => {
  for (const [plugins, key] of [[[FRONT], 'repo:r2'], [[], 'repo:r0']]) {
    const win = openWindow(t, { state: (l) => ({ ...chooseState(l), plugins }) });
    await win.draw();
    await win.press('section:catalog');
    assert.ok(!keys(win.side()).includes(key));
    await win.press('start-browse');
    const list = listOf(win.side()).props;
    assert.equal(list.rowKey(list.scrollToIndex), key);
    assert.match(byKey(win.side(), key).props.label, /, open$/);
    await later(120);
    assert.deepEqual(win.focused, [key]);
  }
});

test('without a repository the panel has the way to Settings and no Catalog', async (t) => {
  const win = openWindow(t, { state: noRepository() });
  const tree = await win.draw();
  assert.deepEqual(keys(tree), ['section:setup', 'project', 'start', 'start-settings']);
  assert.ok(all(tree).some((n) => n.type === 'text' && n.props.wrap && n.props.content ===
    'No repository is configured yet. Your team\'s plugins come from a Git repository, or from a clone of it on this computer.'));
  assert.equal(byKey(tree, 'start-settings').props.label, 'Add a repository in Settings…');
  await win.press('start-settings');
  assert.deepEqual(win.opened, ['team-plugins']);
  await win.press('section:setup');
  assert.deepEqual(keys(win.side()), ['section:setup']);
});

test('without a repository, what is left of a project keeps its rows', async (t) => {
  const failed = { key: 'all', name: 'All repositories', text: 'error', source: '', help: 'damaged', reveal: { repo: null, plugin: null, item: null }, retry: null };
  const cases = [
    ['an explicit preset', {}, { followsDefault: false }, []],
    ['a customization', { customizations: { added: 1, excluded: 0, help: 'h', items: [] } }, {}, ['customizations']],
    ['an addition', { temporary: { scope: TEMP_SCOPE, entries: TEMP_ENTRIES.slice(0, 1) } }, {}, ['temporary', 'temporary-scope', 'temporary:one', 'add-temporary']],
    ['a loaded item', { active: { total: 1, groups: [] } }, {}, ['active']],
    ['an Undo', { undo: { id: CODE, label: 'code' } }, {}, ['active']],
    ['before the first load', { active: null }, {}, ['active']],
    ['a failure of the whole list', { problems: [failed] }, {}, ['attention', 'problem:all']],
  ];
  for (const [what, setup, project, rows] of cases) {
    const win = openWindow(t, { state: noRepository(setup, project) });
    const tree = await win.draw();
    assert.deepEqual(keys(tree), ['section:setup', 'project', 'start', 'start-settings', ...rows], what);
    assert.equal(Boolean(byKey(tree, 'project:preset-pick')), project.followsDefault === false, what);
  }
});
