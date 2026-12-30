'use strict';

// Presets in OpenCode's window (request 100): the rows, the picker and the dialog, with a server that answers as asked.

const test = require('node:test');
const assert = require('node:assert/strict');
const initMod = require('../opencode/gui/init');
const { rowsOfList } = require('./opencode-helpers');
const { treeRows, presetRow } = require('../opencode/gui/tree');

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

function makeEvent() {
  const listeners = new Set();
  return {
    Connect: (fn) => {
      listeners.add(fn);
      return { Disconnect: () => listeners.delete(fn) };
    },
    emit: (payload) => listeners.forEach((fn) => fn(payload)),
  };
}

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
  ...Object.fromEntries(['iconButton', 'button', 'checkbox', 'radio', 'field', 'code', 'select', 'diffView']
    .map((type) => [type, (props) => node(type, props)])),
  virtualList: (props) => node('virtualList', props, rowsOfList(props)),
};

const all = (tree) => [tree, ...tree.children.flatMap(all)];
const byKey = (tree, key) => all(tree).find((n) => n.props.key === key);
const texts = (tree) => all(tree).filter((n) => n.type === 'text').map((n) => n.props.content);

const MINE = [
  { id: 'default', name: 'Default', isDefault: true, projects: 2, items: 3, unused: 0, unavailable: 0 },
  { id: 'back', name: 'Backend', isDefault: false, projects: 1, items: 1, unused: 2, unavailable: 1 },
];
const TEAM = [{ repoKey: 'r1', repoName: 'team', name: 'backend', description: 'Servers', items: 3, unused: 1 }];
const repository = { key: 'r1', name: 'team', url: 'u', branch: '', local: false, kind: 'ok', text: 'up to date', error: '' };
const project = (directory, more) => ({
  key: `key-of-${directory}`, directory, preset: { id: 'default', name: 'Default' }, followsDefault: true,
  choices: { enabled: [], excluded: [] }, ...more,
});
const stateFor = (location, more) => ({
  configError: null, repositories: [repository], plugins: [], project: location ? project(location) : null,
  presets: { mine: MINE, team: TEAM }, ...more,
});
const VIEW = { title: 'Use Backend?', about: ['Your project customizations stay in place.'], confirm: 'Use in this project', follow: null,
  sections: [{ title: 'Turns on', items: ['MCP server lint · team:p'], tone: 'warning' }] };
const EDITOR = {
  name: 'Backend', version: 'v1',
  plugins: [{
    id: 'team:p', name: 'p', repoName: 'team', follow: false,
    items: [{ id: 'team:p/skills/a', name: 'a', kind: 'skill', on: true }, { id: 'team:p/mcp/s', name: 's', kind: 'mcp', on: false }],
    unused: [{ id: 'team:p/hooks', name: 'Hooks', kind: 'hooks', reason: 'no hooks' }, { id: 'team:p/rules/g', name: 'g', kind: 'rule', reason: 'globs', on: true }],
  }],
  unavailable: [{ choice: 'excluded', id: 'team:gone' }],
};
const TEAM_PRESET = {
  name: 'backend', repoName: 'team', description: 'Servers', local: null, whole: ['team:p'],
  items: [{ id: 'team:p/skills/a', name: 'a', kind: 'skill', plugin: 'team:p', openable: true }],
  unused: [{ id: 'team:p/hooks', name: 'Hooks', kind: 'hooks', plugin: 'team:p', openable: false, reason: 'no hooks' }],
};

// A window. answers: method -> (input, location) => output; prompts and selects: what the dialogs of OpenCode give, in turn.
function openWindow({ answers = {}, state = stateFor, prompts = [], selects = [] } = {}) {
  const win = { calls: [], prompted: [], selected: [], opened: [], toasts: [], dialogs: [] };
  const editors = [];
  const services = {
    Server: {
      OnEvent: () => makeEvent(),
      RpcAsync: async (_id, method, input, options) => {
        const location = options?.directory || '';
        win.calls.push({ method, input, location });
        const answer = answers[method] || (method === 'getState' ? () => state(input.settings ? '' : location) : null);
        try {
          return { json: { output: answer ? await answer(input, location) : {} } };
        } catch (err) {
          return { json: { error: { message: err.message } } };
        }
      },
    },
    Dialog: {
      PromptAsync: async (spec) => {
        win.prompted.push(spec);
        return prompts.length > 0 ? prompts.shift() : null;
      },
      SelectAsync: async (spec) => {
        win.selected.push(spec);
        return selects.length > 0 ? selects.shift() : null;
      },
      ConfirmAsync: async () => true,
      Open: (id) => win.opened.push(id),
      Close: () => win.opened.push(''),
    },
    Layout: { OpenSettings: (id) => win.opened.push(`settings:${id}`), OpenPanel: () => {} },
    Toast: { Error: (text) => win.toasts.push(text), Success: () => {}, Show: () => ({ Dismiss: () => {} }) },
    Menu: { OpenAsync: async () => null },
    Diff: { FromFiles: () => ({ Close: () => {} }) },
    Workspace: { PickDirectoryAsync: async () => '/clone' },
  };
  win.ctrl = initMod.createWindowController({
    GetService: (name) => services[name],
    AddCommand: () => {},
    CreateEditor: (initial) => {
      let value = initial;
      const editor = { Changed: makeEvent(), Text: () => value, SetText: (next) => { value = next; editor.Changed.emit(); } };
      editors.push(editor);
      return editor;
    },
    AddDialog: (spec) => {
      win.dialogs.push(spec);
      return { Refresh: () => {} };
    },
    AddSettingsPage: (spec) => {
      win.page = spec;
      return { Refresh: () => {} };
    },
    AddPanel: (spec) => {
      win.panelSpec = spec;
      return { Refresh: () => {} };
    },
  }, ui);
  win.editors = editors;
  win.presets = () => win.dialogs.find((d) => d.id === 'presets');
  win.shown = () => win.presets().render();
  win.press = async (key) => {
    const found = byKey(win.shown(), key);
    assert.ok(found, `no ${key} in ${JSON.stringify(texts(win.shown()))}`);
    await found.props.onPress();
    await settled();
  };
  win.methods = () => win.calls.map((c) => c.method).filter((m) => m !== 'getState');
  win.sent = (method) => win.calls.filter((c) => c.method === method).map((c) => c.input);
  win.draw = async (location) => {
    const render = () => (location ? win.panelSpec.render({}, { directory: location }) : win.page.render());
    render();
    await settled();
    return render();
  };
  // a click on a row, or on one of its actions
  win.click = async (location, key, action) => {
    const tree = await win.draw(location);
    const target = action ? byKey(tree, `${key}:${action}`) : byKey(tree, key);
    assert.ok(target, `no ${key}`);
    target.props.onPress(); // not waited for: a flow ends when the server answers, which a test may hold back
    await settled();
  };
  return win;
}

test('the settings page lists my presets and the team\'s above the repositories', async () => {
  const rows = treeRows(stateFor(''), { isOpen: (_key, byDefault) => byDefault });
  assert.deepEqual(rows.map((r) => [r.depth, r.name, r.detail]), [
    [0, 'My presets', ''],
    [1, 'Default', 'default · 3 items · 2 projects'],
    [1, 'Backend', '1 item, 2 not used in OpenCode · 1 project · 1 unavailable'],
    [0, 'Team presets', ''],
    [1, 'backend', 'team · 3 items'],
    [0, 'team', 'up to date'],
  ]);
  assert.deepEqual(rows[0].actions.map((a) => a.title), ['New preset…']);
  assert.deepEqual(rows[1].actions.map((a) => a.title), ['Edit…', 'Duplicate…', 'Rename…', 'Delete…']);
  assert.deepEqual(rows[2].actions.map((a) => a.title), ['Edit…', 'Duplicate…', 'Rename…', 'Make default', 'Delete…']);
  assert.equal(treeRows(stateFor('', { presets: { mine: MINE, team: [] } }), { isOpen: () => true }).filter((r) => r.name === 'Team presets').length, 0);
  assert.equal(treeRows(stateFor('/a'), { isOpen: () => true })[0].name, 'team', 'a panel has no library');
  assert.equal(presetRow(stateFor('')), null);
  assert.deepEqual([presetRow(stateFor('/a')).name, presetRow(stateFor('/a')).detail], ['Default', 'default preset']);
  const pinned = stateFor('/a', { project: project('/a', { followsDefault: false }) });
  assert.equal(presetRow(pinned).detail, 'preset');
});

test('the picker of a panel offers its presets and the team\'s, and its row the project\'s actions', async () => {
  const win = openWindow({
    state: (location) => stateFor(location, location ? { project: project(location, { choices: { enabled: ['x'], excluded: [] } }) } : {}),
  });
  await win.click('/work/app', 'preset');
  const [spec] = win.selected;
  assert.equal(spec.title, 'Preset for app');
  assert.deepEqual(spec.options.map((o) => [o.group, o.label, o.description]), [
    ['My presets', 'Default', 'in use · default · 3 items'],
    ['My presets', 'Backend', '1 item'],
    ['My presets', 'Use default', 'Follow Default'],
    ['Team presets', 'backend', 'team · 3 items'],
    ['This setup', 'Add temporarily…', 'Keep this setup and add tools to it'],
  ]);
  await win.click('/work/app', 'preset', 'preset-manage');
  assert.deepEqual([win.opened, win.methods()], [['settings:team-plugins'], []]);
  await win.click('/work/app', 'preset', 'preset-absorb');
  assert.deepEqual(win.sent('previewPreset'), [{ project: 'key-of-/work/app', action: { type: 'absorb' } }]);
  const titles = (state) => presetRow(state).actions.map((a) => a.title);
  assert.deepEqual(titles(stateFor('/a')), ['Choose a preset', 'Save current setup as…', 'Manage presets…']);
});

const looking = (more) => ({ previewPreset: () => ({ view: VIEW, token: 't1' }), ...more });

const SCOPE = 'Every chat in a on this OpenCode server, command line included.';
const LINT = { kind: 'item', repoKey: 'r1', id: 'team:p/mcp/lint', version: 'v1' };
const temporaryState = (location, entries = []) => stateFor(location, location ? {
  setup: { temporary: { scope: SCOPE, entries }, problems: [], active: { total: 0, groups: [] } },
} : {});

test('the temporary picker filters virtual rows and adds once to the project it opened in', async () => {
  let release;
  const win = openWindow({
    state: temporaryState,
    answers: {
      listTemporary: () => ({ scope: SCOPE, rows: Array.from({ length: 600 }, (_, i) => ({
        source: { ...LINT, id: `skill-${i}` }, label: `Choice ${i}`, detail: 'Source', items: 1, names: [`Skill ${i}`], skipped: [], added: false,
      })) }),
      previewTemporary: () => new Promise((resolve) => { release = resolve; }),
    },
  });
  const settings = await win.draw('');
  assert.equal(byKey(settings, 'add-temporary'), undefined);
  await win.click('/a', 'add-temporary');
  assert.equal(byKey(win.shown(), 'temporary-list').props.count, 600);
  win.editors[0].SetText('Skill 599');
  const picker = win.shown();
  assert.equal(byKey(picker, 'temporary-list').props.count, 1);
  assert.ok(texts(picker).includes(SCOPE));
  const row = byKey(picker, 'temporary-row:item:r1:skill-599');
  const pending = row.props.onPress();
  await row.props.onPress();
  await win.draw('/b');
  release({ view: { about: [SCOPE] }, token: 'token', runsCode: false });
  await pending;
  const source = { ...LINT, id: 'skill-599' };
  assert.deepEqual(win.calls.filter((c) => c.method.endsWith('Temporary')), [
    { method: 'listTemporary', location: '/a', input: { project: 'key-of-/a' } },
    { method: 'previewTemporary', location: '/a', input: { project: 'key-of-/a', source } },
    { method: 'addTemporary', location: '/a', input: { project: 'key-of-/a', source, token: 'token' } },
  ]);
  assert.deepEqual(texts(win.shown()), []);
});

test('temporary code waits for confirmation, and dismissing the preview adds nothing', async () => {
  const win = openWindow({
    state: temporaryState,
    answers: {
      listTemporary: () => ({ scope: SCOPE, rows: [
        { source: LINT, label: 'lint', detail: 'Source', items: 1, names: ['lint'], skipped: [], added: false },
      ] }),
      previewTemporary: () => ({ view: { ...VIEW, about: [SCOPE], confirm: 'Add temporarily' }, token: 'token', runsCode: true }),
    },
  });
  await win.click('/a', 'add-temporary');
  await win.press(`temporary-row:item:r1:${LINT.id}`);
  assert.equal(byKey(win.shown(), 'preset-confirm').props.text, 'Add temporarily');
  assert.ok(texts(win.shown()).includes(SCOPE));
  win.presets().onDismiss();
  assert.deepEqual(win.sent('addTemporary'), []);
  await win.click('/a', 'add-temporary');
  await win.press(`temporary-row:item:r1:${LINT.id}`);
  await win.press('preset-confirm');
  const { version: _version, ...source } = LINT;
  assert.deepEqual(win.sent('addTemporary'), [{ project: 'key-of-/a', source, token: 'token' }]);
});

test('a stale temporary confirmation loads the new contents and waits for another confirmation', async () => {
  const { version: _version, ...source } = LINT;
  let changed = false;
  const win = openWindow({
    state: temporaryState,
    answers: {
      listTemporary: () => ({ scope: SCOPE, rows: [
        { source: LINT, label: 'lint', detail: 'Source', items: 1, names: ['lint'], skipped: [], added: false },
      ] }),
      previewTemporary: (input) => {
        if (changed && input.source.version) {
          throw new Error('What it holds changed since the list was shown.');
        }
        return { view: { ...VIEW, title: changed ? 'Add updated tools?' : 'Add lint?', about: [SCOPE] },
          token: changed ? 'new' : 'old', runsCode: true };
      },
      addTemporary: ({ token }) => {
        if (token === 'old') {
          changed = true;
          throw new Error('What this would add changed since it was shown.');
        }
        return {};
      },
    },
  });
  await win.click('/a', 'add-temporary');
  await win.press(`temporary-row:item:r1:${LINT.id}`);
  await win.press('preset-confirm');
  assert.ok(texts(win.shown()).includes('Add updated tools?'));
  assert.equal(byKey(win.shown(), 'preset-confirm').props.disabled, false);
  assert.deepEqual(win.sent('previewTemporary').map((input) => input.source), [LINT, source]);
  assert.equal(win.sent('addTemporary').length, 1);
  await win.press('preset-confirm');
  assert.deepEqual(win.sent('addTemporary'), ['old', 'new'].map((token) => ({ project: 'key-of-/a', source, token })));
});

test('a team preset offers a temporary addition from the project picker', async () => {
  const win = openWindow({
    state: temporaryState, selects: ['team:0'],
    answers: { getPreset: () => TEAM_PRESET, previewTemporary: () => ({ view: { about: [SCOPE] }, token: 'team', runsCode: false }) },
  });
  await win.click('/a', 'preset');
  assert.equal(byKey(win.shown(), 'preset-temporary').props.help, SCOPE);
  await win.press('preset-temporary');
  assert.deepEqual(win.sent('addTemporary'), [{ project: 'key-of-/a', source: { kind: 'team', repoKey: 'r1', name: 'backend' }, token: 'team' }]);
});

test('a switch keeps the project it started in, and is saved with what was shown', async () => {
  const win = openWindow({ answers: looking(), selects: ['mine:back'] });
  await win.click('/a', 'preset');
  await win.draw('/b'); // another tab is in front by now
  assert.deepEqual(texts(win.shown()), ['Use Backend?', 'Your project customizations stay in place.', 'Turns on', 'MCP server lint · team:p']);
  assert.equal(byKey(win.shown(), 'preset-confirm').props.text, 'Use in this project');
  assert.equal(byKey(win.shown(), 'preset-cancel').props.text, 'Cancel');
  await win.press('preset-confirm');
  const action = { type: 'use', id: 'back' };
  assert.deepEqual(win.calls.filter((c) => c.method.endsWith('Preset')).map((c) => [c.method, c.location, c.input]), [
    ['previewPreset', '/a', { project: 'key-of-/a', action }],
    ['savePreset', '/a', { project: 'key-of-/a', action, token: 't1' }],
  ]);
  assert.deepEqual(win.opened, ['presets', '']);
});

test('Esc and Back change nothing', async () => {
  const win = openWindow({ answers: looking({ getPreset: () => TEAM_PRESET, getItemFile: () => ({ title: 'a', about: 'p/a.md', text: 'x' }) }), selects: ['default', 'team:0'] });
  await win.click('/a', 'preset');
  assert.deepEqual(win.sent('previewPreset'), [{ project: 'key-of-/a', action: { type: 'use', id: null } }]);
  win.presets().onDismiss();
  assert.deepEqual(texts(win.shown()), []);
  await win.click('/a', 'preset');
  await win.press('preset-item:team:p/skills/a');
  assert.equal(all(win.shown()).find((n) => n.type === 'code').props.content, 'x');
  await win.press('preset-back');
  assert.ok(texts(win.shown()).includes('backend'));
  await win.press('preset-close');
  assert.equal(win.sent('savePreset').length, 0);
});

test('a late answer of a view that is gone is ignored', async () => {
  let release;
  const win = openWindow({
    answers: looking({
      previewPreset: () => new Promise((resolve) => { release = resolve; }),
      getPreset: () => new Promise(() => {}),
    }),
    selects: ['mine:back', 'team:0'],
  });
  await win.click('/a', 'preset');
  const late = release;
  win.presets().onDismiss();
  await win.click('/a', 'preset'); // the team's preset, whose own answer is still to come
  late({ view: VIEW, token: 't' });
  await settled();
  assert.ok(!texts(win.shown()).includes('Use Backend?'));
});

test('only the answer to the last choice of what to follow counts, and a double press saves once', async () => {
  const waiting = [];
  let saved;
  const win = openWindow({
    answers: {
      previewPreset: (input) => new Promise((resolve) => waiting.push({ follow: input.action.follow, resolve })),
      savePreset: () => new Promise((resolve) => { saved = resolve; }),
    },
    prompts: ['Now'],
  });
  const view = (follow) => ({ view: { ...VIEW, title: `follow ${follow}`, confirm: 'Save', follow: { plugins: ['team:p'] } }, token: `t-${follow}` });
  await win.click('/a', 'preset', 'preset-save');
  waiting[0].resolve(view(false));
  await settled();
  assert.deepEqual(all(win.shown()).filter((n) => n.type === 'radio').map((n) => [n.props.text, n.props.checked]), [
    ['Only the items of today', true], ['Also new items of team:p', false],
  ]);
  byKey(win.shown(), 'preset-follow').props.onChange();
  assert.equal(byKey(win.shown(), 'preset-confirm').props.disabled, true, 'not until it is shown');
  byKey(win.shown(), 'preset-today').props.onChange();
  waiting[2].resolve(view(false));
  await settled();
  waiting[1].resolve(view(true));
  await settled();
  assert.ok(texts(win.shown()).includes('follow false'));
  const confirm = byKey(win.shown(), 'preset-confirm').props;
  confirm.onPress();
  confirm.onPress();
  await settled();
  assert.equal(byKey(win.shown(), 'preset-confirm').props.loading, true);
  byKey(win.shown(), 'preset-follow').props.onChange();
  assert.equal(win.sent('previewPreset').length, 3, 'nothing is asked while it saves');
  assert.deepEqual(win.sent('savePreset').map((i) => [i.action, i.token]), [[{ type: 'save', name: 'Now', follow: false }, 't-false']]);
  saved({});
});

test('the editor sends only what was changed, filters, and keeps the changes when it is stale', async () => {
  let editor = EDITOR;
  let refuse = true;
  const win = openWindow({
    answers: {
      getPreset: () => editor,
      previewPreset: () => {
        if (refuse) {
          throw new Error('The preset or its items changed while it was open. Check your choices again.');
        }
        return { view: { ...VIEW, confirm: 'Save' }, token: 't' };
      },
    },
  });
  await win.click('', 'preset:back');
  const boxes = () => all(win.shown()).filter((n) => n.type === 'checkbox').map((n) => [n.props.text, n.props.checked]);
  assert.deepEqual(boxes(), [
    ['Follow new items of team:p', false], ['a · skill', true], ['s · MCP server', false], ['g · rule', true], ['Keep exclusion team:gone', true],
  ]);
  assert.ok(texts(win.shown()).includes('Hooks · hooks — no hooks'));
  const click = (key) => byKey(win.shown(), key).props.onChange({ checked: false });
  click('box:item team:p/mcp/s');
  click('box:item team:p/skills/a');
  click('box:item team:p/skills/a'); // back to what it was
  click('box:excluded team:gone');
  click('box:follow team:p');
  win.editors[0].SetText('g');
  assert.deepEqual(boxes().map(([text]) => text), ['Follow new items of team:p', 'g · rule', 'Keep exclusion team:gone']);
  win.editors[0].SetText('');
  assert.equal(byKey(win.shown(), 'preset-save').props.text, 'Save…');

  // the next answer has another version, and no box for one of the changed items
  editor = { ...EDITOR, version: 'v2', plugins: [{ ...EDITOR.plugins[0], items: [EDITOR.plugins[0].items[0]] }] };
  await win.press('preset-save');
  const sent = win.sent('previewPreset')[0].action;
  assert.deepEqual([sent.version, sent.changes], ['v1', [
    { choice: 'item', id: 'team:p/mcp/s', on: true }, { choice: 'excluded', id: 'team:gone', on: false }, { choice: 'follow', id: 'team:p', on: true },
  ]]);
  assert.ok(texts(win.shown()).includes('The preset or its items changed while it was open. Check your choices again.'));
  assert.deepEqual(boxes(), [['Follow new items of team:p', true], ['a · skill', true], ['g · rule', true], ['Keep exclusion team:gone', false]]);

  refuse = false;
  await win.press('preset-save');
  const again = win.sent('previewPreset')[1].action;
  assert.deepEqual([again.version, again.changes.map((c) => c.id)], ['v2', ['team:gone', 'team:p']]);
  assert.equal(byKey(win.shown(), 'preset-cancel').props.text, 'Back');
  await win.press('preset-cancel');
  assert.equal(boxes()[0][1], true, 'Back loses nothing');
  await win.press('preset-cancel');
  assert.equal(win.sent('savePreset').length, 0);
});

test('a save that is refused shows why, and the last look is asked again', async () => {
  let token = 0;
  const win = openWindow({
    answers: {
      previewPreset: () => ({ view: VIEW, token: `t${++token}` }),
      savePreset: (input) => {
        if (input.token === 't1') {
          throw new Error('Read it again.');
        }
        return {};
      },
    },
    selects: ['mine:back'],
  });
  await win.click('/a', 'preset');
  await win.press('preset-confirm');
  assert.ok(texts(win.shown()).includes('Read it again.'));
  await win.press('preset-confirm');
  assert.deepEqual(win.sent('savePreset').map((i) => i.token), ['t1', 't2']);
});

test('the settings page creates, renames, duplicates and deletes without naming a project', async () => {
  const win = openWindow({
    answers: looking({ getPreset: () => ({ ...EDITOR, name: '' }) }),
    prompts: ['Backend', 'Mine', 'Renamed', 'Copy'],
    selects: ['default'],
  });
  await win.click('', 'presets:mine', 'preset-new');
  assert.match(win.prompted[1].body, /already have a preset/);
  await win.press('preset-save');
  await win.click('', 'preset:back', 'preset-rename');
  await win.click('', 'preset:back', 'preset-duplicate');
  assert.equal(win.prompted[3].initial, 'Backend copy');
  await win.click('', 'preset:back', 'preset-delete');
  assert.equal(win.selected[0].title, 'Replace Backend wherever it is used');
  await win.press('preset-confirm');
  await win.click('', 'preset:back', 'preset-default');
  await win.press('preset-confirm');
  assert.deepEqual(win.sent('savePreset'), [
    { action: { type: 'create', name: 'Mine', changes: [], version: 'v1' } },
    { action: { type: 'rename', id: 'back', name: 'Renamed' } },
    { action: { type: 'duplicate', id: 'back', name: 'Copy' } },
    { action: { type: 'delete', id: 'back', replacement: 'default' }, token: 't1' },
    { action: { type: 'default', id: 'back' }, token: 't1' },
  ]);
  assert.ok(win.calls.filter((c) => c.method.endsWith('Preset')).every((c) => c.location === ''));
});

test('the only preset is not deleted', async () => {
  const win = openWindow({ state: (location) => stateFor(location, { presets: { mine: [MINE[0]], team: [] } }) });
  await win.click('', 'preset:default', 'preset-delete');
  assert.deepEqual([win.toasts, win.methods()], [['Create another personal preset before deleting your only preset.'], []]);
});

test('a preset that came into use while the last look was open asks for its replacement', async () => {
  let mine = [MINE[0], { ...MINE[1], projects: 0 }];
  const win = openWindow({
    state: (location) => stateFor(location, { presets: { mine, team: [] } }),
    answers: looking({
      savePreset: () => {
        mine = MINE;
        throw new Error('It is in use now.');
      },
    }),
    selects: ['default'],
  });
  await win.click('', 'preset:back', 'preset-delete');
  assert.equal(win.selected.length, 0);
  await win.press('preset-confirm');
  assert.deepEqual(win.sent('previewPreset').map((i) => i.action.replacement), [undefined, 'default']);
});

test('a team preset is copied from the settings page, and copied and used from a panel only', async () => {
  const win = openWindow({ answers: looking({ getPreset: () => TEAM_PRESET }), prompts: ['Mine', 'Mine'], selects: ['team:0'] });
  await win.click('', 'team-preset:r1:backend');
  assert.equal(byKey(win.shown(), 'preset-copy-use'), undefined);
  await win.press('preset-copy');
  assert.equal(win.prompted[0].initial, 'backend');
  await win.press('preset-confirm');
  await win.click('/a', 'preset');
  await win.press('preset-copy-use');
  await win.press('preset-confirm');
  const copy = { type: 'copy', team: { repoKey: 'r1', name: 'backend' }, name: 'Mine', follow: false };
  assert.deepEqual(win.sent('savePreset'), [
    { action: { ...copy, use: false }, token: 't1' },
    { project: 'key-of-/a', action: { ...copy, use: true }, token: 't1' },
  ]);
});

test('after a repository is added, its team presets are offered and can be skipped', async () => {
  const win = openWindow({
    answers: { addRepository: () => ({ key: 'r1' }), addLocalRepository: () => ({ key: 'r9' }), getPreset: () => TEAM_PRESET },
    prompts: ['https://example.com/x.git', ''],
  });
  await win.ctrl.handleAddRepository();
  assert.deepEqual(win.opened, ['presets']);
  assert.ok(texts(win.shown()).includes('Presets of team'));
  await win.press('team-preset:backend');
  await win.press('preset-back');
  await win.press('preset-skip');
  assert.equal(win.opened.at(-1), '');
  await win.ctrl.handleAddLocalClone(); // no team preset of that one
  assert.deepEqual([win.opened.length, win.sent('savePreset').length], [2, 0]);
});
