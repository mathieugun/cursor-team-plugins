'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { effective } = require('../lib/selection');
const { activeItems, activeCost, buildSetupTree } = require('../lib/setupTree');
const { overlay, withSavings } = require('../lib/temporary');
const { entryState, entry, headLines, picker } = require('../lib/statusBar');

const fine = { api: true, configured: true, setupProblem: '', syncing: false, attention: 0, offline: false };

test('entryState: the first state that applies', () => {
  const state = (over) => entryState({ ...fine, ...over });
  assert.equal(state({}), 'ok');
  assert.equal(state({ offline: true }), 'offline');
  assert.equal(state({ attention: 1 }), 'warning');
  assert.equal(state({ setupProblem: 'broken' }), 'warning');
  assert.equal(state({ syncing: true }), 'syncing');
  assert.equal(state({ configured: false }), 'unconfigured');
  assert.equal(state({ api: false }), 'noApi');
  // several at once
  assert.equal(state({ offline: true, attention: 2 }), 'warning');
  assert.equal(state({ syncing: true, attention: 2, setupProblem: 'broken', offline: true }), 'syncing');
  assert.equal(state({ configured: false, syncing: true }), 'unconfigured');
  assert.equal(state({ api: false, configured: false, syncing: true, attention: 1 }), 'noApi');
});

// a cost of `total` tokens in descriptions, as costOf gives it
const costOfTokens = (total) => ({
  known: true, always: { count: 0, tokens: 0, onlyRules: true }, descriptions: { count: total ? 2 : 0, tokens: total },
  globbed: { count: 0, chars: 0, tokens: 0 }, total,
});
const backend = { id: 'b', name: 'Backend' };
const shown = (over = {}) => entry({ state: 'ok', preset: backend, onlyPreset: false, additions: 0, cost: costOfTokens(1234), ...over });

test('entry: the preset, or Team plugins with a single one or none', () => {
  assert.deepEqual(shown(), { text: '$(plug) Backend · ~1.2k', label: 'Team plugins: preset Backend, ~1.2k tokens per chat' });
  assert.deepEqual(shown({ onlyPreset: true, preset: { id: 'default', name: 'Default' } }), {
    text: '$(plug) Team plugins · ~1.2k', label: 'Team plugins: preset Default, ~1.2k tokens per chat',
  });
  assert.deepEqual(shown({ preset: { id: undefined, name: 'Default' }, cost: null }), { text: '$(plug) Team plugins', label: 'Team plugins' });
});

test('entry: a name over 24 characters is cut, the label has it in full', () => {
  const named = (name) => shown({ preset: { id: 'x', name }, cost: null });
  const fits = 'abcdefghijklmnopqrstuvwx';
  assert.equal(fits.length, 24);
  assert.equal(named(fits).text, `$(plug) ${fits}`);
  assert.equal(named(`${fits}y`).text, '$(plug) abcdefghijklmnopqrstuvw…');
  assert.equal(named(`${fits}y`).label, `Team plugins: preset ${fits}y`);
  // the cut falls after an emoji of two UTF-16 units, which stays whole
  const emoji = `${'a'.repeat(22)}😀bbbb`;
  assert.equal(named(emoji).text, `$(plug) ${'a'.repeat(22)}😀…`);
  // 24 characters, 25 units: not cut
  assert.equal(named(`${'a'.repeat(23)}😀`).text, `$(plug) ${'a'.repeat(23)}😀`);
});

test('entry: the cost is left out while unknown or zero, the additions are counted', () => {
  assert.deepEqual(shown({ cost: null }), { text: '$(plug) Backend', label: 'Team plugins: preset Backend' });
  assert.deepEqual(shown({ cost: costOfTokens(0) }), { text: '$(plug) Backend', label: 'Team plugins: preset Backend' });
  assert.deepEqual(shown({ additions: 2, cost: costOfTokens(1800) }), {
    text: '$(plug) Backend · $(clock) 2 · ~1.8k', label: 'Team plugins: preset Backend, 2 temporary additions, ~1.8k tokens per chat',
  });
  assert.equal(shown({ additions: 1, cost: null }).label, 'Team plugins: preset Backend, 1 temporary addition');
});

test('entry: each state has its icon and its words', () => {
  const rows = [
    ['syncing', '$(sync~spin)', 'updating'],
    ['warning', '$(warning)', 'needs attention'],
    ['offline', '$(debug-disconnect)', 'offline'],
  ];
  for (const [state, icon, words] of rows) {
    assert.deepEqual(shown({ state, additions: 1 }), {
      text: `${icon} Backend · $(clock) 1 · ~1.2k`,
      label: `Team plugins: ${words}, preset Backend, 1 temporary addition, ~1.2k tokens per chat`,
    });
  }
  assert.deepEqual(shown({ state: 'noApi', additions: 1 }), { text: '$(error) Team plugins', label: 'Team plugins: plugins cannot be loaded' });
  // a setup that was never read: the state is said without a preset
  assert.deepEqual(shown({ state: 'warning', preset: { id: undefined, name: 'Default' }, cost: null }), {
    text: '$(warning) Team plugins', label: 'Team plugins: needs attention',
  });
  assert.deepEqual(shown({ state: 'unconfigured' }), { text: '$(plug) Team plugins: not configured', label: 'Team plugins: not configured' });
});

test('headLines: the preset in full, the additions with their source, the cost with its unit', () => {
  const name = 'A preset whose name is much longer than the entry';
  const additions = [{ label: 'Debugging', source: 'Personal preset' }, { label: 'Debugging', source: 'Team preset · acme' }];
  const lines = headLines({ preset: { id: 'x', name }, followsDefault: true, additions, cost: costOfTokens(40) });
  assert.deepEqual(lines, [
    `Preset: ${name} (following default)`,
    'Temporary in this window:',
    'Debugging · Personal preset',
    'Debugging · Team preset · acme',
    'In every chat: ~40 tokens (2 descriptions ~40)',
  ]);
  assert.deepEqual(headLines({ preset: backend, followsDefault: false, additions: [], cost: null }), ['Preset: Backend']);
  assert.deepEqual(headLines({ preset: { name: 'Default' }, followsDefault: true, additions: [], cost: costOfTokens(0) }), []);
});

const item = (plugin, rel, chars) => ({
  id: `${plugin}/${rel}`, kind: 'skill', name: rel.split('/').pop(), file: `/x/${plugin}/${rel}`,
  context: { apply: 'description', chars },
});
const plugin = (name, skills) => ({
  name, displayName: name.split(':')[1], repo: 'acme', repoKey: 'acme', dir: `/repo/${name}`, version: '', description: '',
  children: skills.map(([rel, chars]) => item(name, `skills/${rel}`, chars)),
});
const review = plugin('acme:review', [['base', 40], ['one', 400], ['two', 800]]);
const catalog = { plugins: [review], formerNames: new Map() };
const preset = { id: 'b', name: 'Backend', enabled: ['acme:review/skills/base'], excluded: [] };
const project = { enabled: [], disabled: [] };
const addition = (key, source, skill) => ({
  id: key, kind: 'personal', label: 'Debugging', source, ids: [`acme:review/skills/${skill}`],
  repositories: new Map([[`acme:review/skills/${skill}`, 'acme']]),
});

function setup(entries, over = {}) {
  const layer = overlay(catalog, effective(catalog, preset, project), entries);
  const active = activeItems({
    catalog, eff: layer.raw, registered: new Map([[review.name, review.dir]]), copies: new Map(),
  });
  const roots = buildSetupTree({
    preset, followsDefault: false, project, catalog, active, temporary: withSavings(catalog, layer, active), ...over,
  });
  return { roots, preset, active, cost: activeCost(catalog, active), setupProblem: '', separator: -1 };
}

test('picker: two additions of one name keep their own id, source and saving', () => {
  const args = setup([addition('first', 'Personal preset', 'one'), addition('second', 'Team preset · acme', 'two')]);
  const { title, rows } = picker(args);
  assert.equal(title, 'Backend · 3 active items · ~310 tokens per chat');
  assert.deepEqual(rows.map((r) => r.label), [
    '$(add) Add temporarily…', '$(close) Remove Debugging', '$(close) Remove Debugging', '$(clear-all) Clear all temporary additions',
    '', '$(list-selection) Switch preset…', '$(plug) Open Team Plugins',
  ]);
  assert.deepEqual(rows.slice(1, 3).map((r) => [r.action, r.temporaryId, r.description]), [
    ['remove', 'first', 'Save ~100 tokens · Personal preset'],
    ['remove', 'second', 'Save ~200 tokens · Team preset · acme'],
  ]);
  const mySetup = args.roots.find((r) => r.id === 'temporary').children.filter((r) => r.temporaryId);
  assert.deepEqual(rows.slice(1, 3).map((r) => r.description), mySetup.map((r) => r.description));
  assert.equal(rows[4].kind, -1);
  assert.equal(rows.at(-1).description, '');
});

test('picker: nothing to remove, no preset row without one, what is unknown left out of the title', () => {
  const none = picker(setup([]));
  assert.deepEqual(none.rows.map((r) => r.action), ['add', undefined, 'switch', 'open']);
  assert.equal(none.title, 'Backend · 1 active item · ~10 tokens per chat');

  const nothingOn = picker({ ...setup([], { active: new Set() }), active: new Set(), cost: costOfTokens(0) });
  assert.equal(nothingOn.title, 'Backend · 0 active items');

  const emptyPreset = { id: 'default', name: 'Default', enabled: [], excluded: [] };
  const emptyTree = buildSetupTree({ preset: emptyPreset, followsDefault: true, project, catalog, active: new Set() });
  assert.deepEqual(emptyTree, []);
  const emptySetup = picker({ roots: emptyTree, preset: emptyPreset, active: new Set(), cost: costOfTokens(0), setupProblem: '', separator: -1 });
  assert.deepEqual(emptySetup.rows.map((r) => r.action), ['add', undefined, 'switch', 'open']);
  assert.equal(emptySetup.title, 'Default · 0 active items');

  const unread = picker({ ...setup([], { preset: { name: 'Default' }, active: null }), preset: { name: 'Default' }, active: null, cost: null });
  assert.deepEqual(unread.rows.map((r) => r.action), ['add', undefined, 'open']);
  assert.equal(unread.title, 'Team plugins');
});

test('picker: Open Team Plugins says what needs attention', () => {
  const problem = (id) => ({ id, kind: 'problem', children: [] });
  const last = (problems, setupProblem = '') => picker({ ...setup([], { problems }), setupProblem }).rows.at(-1);
  assert.deepEqual(last([problem('a')]), { label: '$(warning) Open Team Plugins', description: '1 needs attention', action: 'open' });
  assert.equal(last([problem('a'), problem('b'), problem('c')]).description, '3 need attention');
  assert.deepEqual(last([], 'broken'), { label: '$(warning) Open Team Plugins', description: "your setup can't be read", action: 'open' });
  assert.equal(last([problem('a')], 'broken').description, "your setup can't be read");
});
