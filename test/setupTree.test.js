'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { effective } = require('../lib/selection');
const { applyPauses } = require('../lib/pausing');
const { catalogEntry, overlay } = require('../lib/temporary');
const { buildRepositoryTree } = require('../lib/treeModel');
const { receivedItems, activeItems, activeCost, knowsActive, problems, isEmptySetup, buildSetupTree, nextAfterUntick, scopeName } = require('../lib/setupTree');

const item = (plugin, rel, kind, more = {}) => ({
  id: `${plugin}/${rel}`, kind, name: rel.split('/').pop(), file: `/x/${plugin}/${rel}`, ...more,
});
const plugin = (name, children, more = {}) => ({
  name, displayName: name.split(':')[1], repo: name.split(':')[0], repoKey: name.split(':')[0], dir: `/repo/${name}`,
  version: '', description: '', children: children.map(([rel, kind, extra]) => item(name, rel, kind, extra)), ...more,
});
const described = { context: { apply: 'description', chars: 40 } };
const review = plugin('acme:review', [
  ['skills/code-review', 'skill', described],
  ['skills/security', 'skill'],
  ['rules/style.mdc', 'rule'],
  ['mcp/lint', 'mcp'],
  ['hooks', 'hooks', { name: 'Hooks', events: [] }],
]);
const lint = plugin('acme:lint', [['skills/code-review', 'skill']]);
const other = plugin('tools:review', [['skills/code-review', 'skill', described], ['commands/c.md', 'command']]);
const empty = plugin('tools:empty', []);
const catalog = { plugins: [review, lint, other, empty] };
const preset = { id: 'p', name: 'Backend', enabled: ['acme:review', 'acme:lint', 'tools:review'], excluded: [] };
const nothing = { enabled: [], disabled: [] };
const effOf = (project = nothing, user = preset) => effective(catalog, user, project);
const inPlace = (...plugins) => new Map(plugins.map((p) => [p.name, p.dir]));
const all = inPlace(review, lint, other);
const ids = (p) => p.children.map((c) => c.id);
const active = (over = {}) => activeItems({ catalog, eff: effOf(), registered: all, copies: new Map(), ...over });

test('activeItems: read in place, any selected item; from a copy, those the copy has', () => {
  assert.deepEqual([...active()], [...ids(review), ...ids(lint), ...ids(other)]);

  const registered = new Map([[review.name, '/copy/review']]);
  const copies = new Map([[review.name, { copyRoot: '/copy/review', ids: ['acme:review/skills/code-review', 'acme:review/mcp/lint'] }]]);
  assert.deepEqual([...active({ registered, copies })], ['acme:review/skills/code-review', 'acme:review/mcp/lint']);
  // ticked but not in the copy yet, and unticked but still in it
  const eff = effOf({ enabled: [], disabled: ['acme:review/mcp/lint'] });
  assert.deepEqual([...active({ eff, registered, copies })], ['acme:review/skills/code-review']);
  assert.deepEqual([...receivedItems({ catalog, registered, copies })], ['acme:review/skills/code-review', 'acme:review/mcp/lint'],
    'what was received stays in use after an untick');
  // a registered copy without an entry, or with the entry of another folder, has none
  assert.equal(active({ registered }).size, 0);
  assert.equal(active({ registered: new Map([[review.name, '/copy/old']]), copies }).size, 0);
});

test('activeItems: a plugin that is not registered and a paused item have none', () => {
  assert.deepEqual([...active({ registered: inPlace(lint) })], ids(lint));
  assert.equal(active({ registered: new Map() }).size, 0);
  const paused = new Map([['acme:review/mcp/lint', { id: 'acme:review/mcp/lint', kind: 'mcp', plugin: 'acme:review' }]]);
  const found = active({ eff: applyPauses(effOf(), paused) });
  assert.ok(!found.has('acme:review/mcp/lint'));
  assert.ok(found.has('acme:review/skills/code-review'));
});

test('knowsActive: not after an apply that only met repositories in use elsewhere', () => {
  const plans = (...codes) => new Map(codes.map((code, i) => [`r${i}`, { problem: code && failure('x', code) }]));
  assert.equal(knowsActive({ registered: new Map(), plans: plans('EBUSY') }), false);
  assert.equal(knowsActive({ registered: new Map(), plans: plans(undefined, 'ESTALECOPY') }), false, 'an idle one beside it');
  assert.equal(knowsActive({ registered: inPlace(lint), plans: plans('EBUSY') }), true, 'something is loaded');
  assert.equal(knowsActive({ registered: new Map(), plans: plans(undefined) }), true, 'nothing is ticked');
  assert.equal(knowsActive({ registered: new Map(), plans: plans('EACCES') }), true, 'a real failure is said, not waited for');
});

test('the counts of the repositories add up to the total of Active items', () => {
  const found = active({ eff: effOf({ enabled: [], disabled: ['tools:review/commands/c.md'] }) });
  const descs = ['acme', 'tools'].map((name) => ({ key: name, name, kind: 'managed', source: name, dir: name, branch: '' }));
  const { roots } = buildRepositoryTree({ descs, catalog, active: found });
  const counts = roots.filter((r) => r.kind === 'repo').map((r) => Number(r.description.split('/')[0]));
  assert.deepEqual(counts, [6, 1]);
  assert.equal(counts.reduce((a, b) => a + b), found.size);
});

const tree = (over = {}) => buildSetupTree({ preset, followsDefault: false, project: nothing, catalog, active: active(), ...over });
const rootOf = (roots, id) => roots.find((r) => r.id === id);
const group = (roots, kind) => rootOf(roots, 'active-items').children.find((c) => c.id === `active-group:${kind}`);

test('My setup: the preset, Add temporarily, then Active items, loading until the active items are known', () => {
  const loading = tree({ active: null, undo: { label: 'x' } });
  assert.deepEqual(loading.map((r) => r.id), ['active-preset', 'add-temporary', 'active-items']);
  assert.equal(loading[0].label, 'Backend');
  assert.equal(loading[0].description, 'Personal preset');
  assert.equal(loading[0].contextValue, 'preset');
  assert.match(loading[0].tooltip, /save/i);
  assert.equal(tree({ followsDefault: true })[0].description, 'Following default');
  assert.equal(tree({ project: { enabled: ['acme:lint'], disabled: [] } })[0].contextValue, 'preset.customized');
  assert.match(tree({ project: { enabled: ['acme:lint'], disabled: [] } })[0].tooltip, /save this project's setup/i);
  assert.equal(loading[1].label, 'Add temporarily…');
  assert.match(loading[1].tooltip, /closes or reloads.*extension host restarts/);
  assert.equal(loading[2].description, 'loading…');
  assert.deepEqual(loading[2].children, []);
  assert.deepEqual(tree({ preset: { ...preset, id: undefined } }).map((r) => r.id), ['add-temporary', 'active-items']);

  const items = rootOf(tree(), 'active-items');
  assert.equal(items.description, `${active().size} · ~20 tokens per chat`);
  assert.equal(items.tooltip, `8 active items\nIn every chat: ~20 tokens (2 descriptions ~20)`);
  assert.equal(activeCost(catalog, active()).total, 20);
  assert.equal(rootOf(tree({ active: new Set() }), 'active-items').description, '0');
});

test('Temporary lists frozen membership and removal savings, and Active items distinguishes a tick from a clock', () => {
  const [kept, debug] = ids(review);
  const unavailable = 'acme:review/rules/style.mdc';
  const server = 'acme:review/mcp/lint';
  const entries = [
    { id: 'debug', label: 'Debugging', source: 'acme · Team preset', kind: 'team', ids: [kept, debug, server, unavailable], savings: 0 },
    { id: 'skill', label: 'security', source: 'review · acme', kind: 'item', ids: [debug], savings: 0 },
    { id: 'docs', label: 'Documentation', source: 'tools · Plugin', kind: 'plugin', ids: ids(other), savings: 10 },
  ];
  const lasting = effOf({ enabled: [], disabled: [debug, server, other.name] });
  const suppliers = new Map([
    [kept, [entries[0]]], [debug, entries.slice(0, 2)], [server, [entries[0]]],
    ...ids(other).map((id) => [id, [entries[2]]]),
  ]);
  const actual = active();
  actual.delete(server);
  const paused = new Map([[server, { id: server, kind: 'mcp', plugin: review.name, reason: 'changed' }]]);
  const layer = { entries, lasting, suppliers };
  const roots = tree({ active: actual, paused, temporary: layer });
  assert.deepEqual(roots.map((r) => r.id), ['active-preset', 'temporary', 'active-items']);
  const temporary = rootOf(roots, 'temporary');
  assert.equal(temporary.description, '3');
  assert.match(temporary.tooltip, /closes or reloads.*extension host restarts/);
  assert.deepEqual(temporary.children.map((r) => [r.id, r.description]), [
    ['temporary:debug', 'Save 0 tokens · acme · Team preset'],
    ['temporary:skill', 'Save 0 tokens · review · acme'],
    ['temporary:docs', 'Save ~10 tokens · tools · Plugin'],
    ['add-temporary', undefined],
  ]);
  const [presetRow, skillRow, pluginRow] = temporary.children;
  assert.match(presetRow.tooltip, /acme · Team preset\nRemoving this addition would save 0 tokens per chat/);
  assert.deepEqual(presetRow.children.map(({ key, contextValue }) => [key, contextValue]), [
    [kept, 'temporaryMember'], [debug, 'temporaryMember.temporaryOnly'], [server, 'temporaryMember.temporaryOnly'], [unavailable, undefined],
  ]);
  assert.match(presetRow.children[2].description, /Paused: changed by update/);
  assert.equal(presetRow.children[3].description, 'Unavailable');
  assert.equal(skillRow.contextValue, 'temporaryEntry.temporaryOnly');
  assert.equal(skillRow.temporaryId, 'skill');
  assert.equal(skillRow.key, debug);
  assert.deepEqual(skillRow.children, []);
  assert.deepEqual(pluginRow.children.map((c) => c.key), ids(other));
  assert.match(pluginRow.tooltip, /save ~10 tokens per chat/);
  const waiting = rootOf(tree({ active: null, temporary: layer }), 'temporary').children[0];
  assert.equal(waiting.description, 'acme · Team preset');
  assert.match(waiting.tooltip, /once the active items are known/);

  const skills = group(roots, 'skill').children;
  const ordinary = skills.find((r) => r.key === kept);
  assert.equal(ordinary.checked, true);
  assert.equal(ordinary.contextValue, 'activeItem.temporary');
  assert.match(ordinary.checkboxTooltip, /still supply this after you untick it/);
  const only = skills.find((r) => r.key === debug);
  assert.equal(only.checked, undefined);
  assert.equal(only.contextValue, 'activeItem.temporaryOnly');
  assert.equal(only.icon, 'clock');
  assert.match(only.description, /temporary \(2\)/);
  assert.deepEqual(only.temporarySuppliers, ['debug', 'skill']);
  assert.match(only.tooltip, /Debugging \(acme · Team preset\), security \(review · acme\)/);
  assert.doesNotMatch(only.tooltip, /On in Backend/);
});

test('Active items: grouped by kind without the empty ones, sorted by name, told apart by their source', () => {
  const roots = tree();
  const items = rootOf(roots, 'active-items');
  assert.deepEqual(items.children.map((g) => [g.label, g.description]), [
    ['Skills', '4'], ['Rules', '1'], ['Commands', '1'], ['MCP servers', '1'], ['Hooks', '1'],
  ]);
  // the same name in two repositories, and twice in one
  assert.deepEqual(group(roots, 'skill').children.map((r) => [r.label, r.description]), [
    ['code-review', 'acme · lint'], ['code-review', 'acme · review'], ['code-review', 'tools'], ['security', 'acme'],
  ]);
  const [hooks] = group(roots, 'hooks').children;
  assert.equal(hooks.label, 'review', 'a hook group has the name of its plugin');
  const row = group(roots, 'skill').children[1];
  assert.deepEqual(
    [row.id, row.key, row.kind, row.contextValue, row.checked, row.file],
    ['active:acme:review/skills/code-review', 'acme:review/skills/code-review', 'skill', 'activeItem', true, '/x/acme:review/skills/code-review'],
  );
  assert.equal(row.tooltip, 'Plugin: review\nRepository: acme\nPath: skills/code-review\nIn every chat: its description (~10 tokens)\nOn in Backend');
  for (const enabled of [[row.key], ['acme:review']]) {
    const added = group(tree({ project: { enabled, disabled: [] } }), 'skill').children[1];
    assert.ok(added.tooltip.endsWith('\nAdded in this project'), added.tooltip);
  }
});

test('Active items: the groups in the order of the spec', () => {
  const kinds = ['hooks', 'mcp', 'agent', 'command', 'rule', 'skill'];
  const every = plugin('acme:every', kinds.map((kind) => [kind, kind]));
  const roots = tree({ catalog: { plugins: [every] }, active: new Set(ids(every)) });
  assert.deepEqual(rootOf(roots, 'active-items').children.map((g) => g.label), ['Skills', 'Rules', 'Commands', 'Agents', 'MCP servers', 'Hooks']);
});

test('Active items: the paused scripts of an item are counted on its row, not those of the plugin', () => {
  const skill = 'acme:review/skills/code-review';
  const script = (rel, reason, of = skill) => [`acme:review/script/${rel}`, { kind: 'script', rel, reason, skill: of, plugin: 'acme:review' }];
  const paused = new Map([script('skills/code-review/a.sh', 'changed'), script('skills/code-review/b.sh', 'added'), script('scripts/c.sh', 'changed', null)]);
  const rows = group(tree({ paused }), 'skill').children;
  assert.equal(rows[1].description, '2 scripts paused · acme · review');
  assert.ok(rows[1].tooltip.includes('skills/code-review/a.sh: changed by an update, keeps its previous version'), rows[1].tooltip);
  assert.ok(rows[1].tooltip.includes('skills/code-review/b.sh: added by an update, left out'), rows[1].tooltip);
  assert.ok(!rows[1].tooltip.includes('c.sh'));
  assert.equal(rows[0].description, 'acme · lint');
  const one = group(tree({ paused: new Map([script('skills/code-review/a.sh', 'changed')]) }), 'skill').children[1];
  assert.equal(one.description, '1 script paused · acme · review');
});

test('project customizations: hidden without any, +added −excluded with the words in the tooltip', () => {
  assert.equal(rootOf(tree(), 'project-customizations'), undefined);
  const skill = 'acme:review/skills/code-review';
  const unavailable = 'absent:plugin/skills/skill';
  const project = { enabled: ['acme:review', skill, 'acme:lint'], disabled: ['tools:review', unavailable] };
  const only = (over) => ({ ...preset, enabled: over });
  const node = rootOf(tree({ project, preset: only(['acme:lint']) }), 'project-customizations');
  assert.equal(node.label, 'Project customizations');
  assert.equal(node.description, '+3 −2');
  assert.match(node.tooltip, /^3 additions, 2 exclusions for this project, applied over Backend\./);
  assert.equal(node.contextValue, 'customizations');
  assert.deepEqual(node.children.map((r) => r.key), ['acme:review', skill, 'acme:lint', 'tools:review', unavailable]);
  assert.ok(node.children.every((r) => r.contextValue === 'customization' && r.checked === undefined));
  const [whole, one, plus, minus, missing] = node.children;
  assert.equal(whole.label, '+ review');
  assert.doesNotMatch(whole.tooltip, /Already/);
  assert.match(one.tooltip, /Already on by the whole-plugin customization/);
  assert.match(plus.tooltip, /Already on in Backend/);
  assert.match(minus.tooltip, /Already off in Backend/);
  assert.equal(missing.id, `customization:${unavailable}`);
  assert.equal(missing.description, 'Unavailable');
  assert.match(missing.tooltip, /Currently unavailable/);
  const changed = rootOf(tree({ project, preset: only(['tools:review']) }), 'project-customizations');
  assert.deepEqual(changed.children.map((r) => r.id), node.children.map((r) => r.id));
  assert.doesNotMatch(changed.children[2].tooltip, /Already/);
  assert.doesNotMatch(changed.children[3].tooltip, /Already/);
});

const desc = (name, more = {}) => ({ key: name, name, kind: 'managed', source: `https://h/${name}`, dir: name, branch: '', ...more });
const ok = { lastResult: { kind: 'upToDate' } };
const failure = (message, code) => Object.assign(new Error(message), { code });
const found = (over = {}) => problems({
  api: true, catalog, repos: [], registrationErrors: [], registered: all, eff: applyPauses(effOf(), new Map()), paused: new Map(), conflicts: [], ...over,
});
const short = (rows) => rows.map((r) => [r.id, r.label, r.description]);

test('Needs attention: one row per problem, in the order of the spec', () => {
  const paused = new Map([
    ['acme:review/mcp/lint', { id: 'acme:review/mcp/lint', kind: 'mcp', name: 'lint', plugin: 'acme:review', pluginName: 'review', reason: 'changed' }],
    ['acme:review/script/scripts/n.sh', { id: 'acme:review/script/scripts/n.sh', kind: 'script', name: 'n.sh', rel: 'scripts/n.sh', skill: null, plugin: 'acme:review', pluginName: 'review', reason: 'added' }],
  ]);
  const rows = found({
    paused,
    conflicts: [{ plugin: 'acme:review', rel: 'skills/code-review/SKILL.md', holder: 'H' }],
    repos: [
      { desc: desc('acme'), state: { ...ok, changes: { files: [], ahead: 0, error: 'bad index' } } },
      { desc: desc('tools'), state: { lastResult: { kind: 'error', message: 'denied' } }, failed: new Map([['tools:review', failure('disk full')]]) },
    ],
    registrationErrors: [{ name: 'acme:lint', action: 'remove', message: 'refused' }],
  });
  assert.deepEqual(short(rows), [
    // the server and the plugin that failed are both lint: the server says its plugin
    ['problem:paused:acme:review/mcp/lint', 'lint', 'Paused · review · Show in Catalog'],
    ['problem:paused:acme:review/script/scripts/n.sh', 'n.sh', 'Paused · Show in Catalog'],
    ['problem:conflict:H|skills/code-review/SKILL.md', 'SKILL.md', 'Conflict · review · Show in Catalog'],
    ['problem:repo:tools', 'tools', 'Sync failed · Show log'],
    ['problem:plugin:tools:review', 'review', 'Not up to date · Show log'],
    ['problem:plugin:acme:lint', 'lint', 'Could not be unloaded · Show log'],
    ['problem:changes:acme', 'acme', 'Local changes cannot be read · Show log'],
  ]);
  assert.deepEqual(rows.map((r) => r.cue), [
    'Show in Catalog', 'Show in Catalog', 'Show in Catalog', 'Show log', 'Show log', 'Show log', 'Show log',
  ]);
  assert.deepEqual(rows.map((r) => r.target), [
    { paused: 'acme:review/mcp/lint' }, { paused: 'acme:review/script/scripts/n.sh' },
    { row: 'conflict:H|skills/code-review/SKILL.md' }, 'log', 'log', 'log', 'log',
  ]);
  assert.match(rows[0].tooltip, /^review · acme\nAn update changed code/);
  assert.match(rows[1].tooltip, /^review · acme\nscripts\/n\.sh\nAn update added/, 'the whole path of a script');
  assert.equal(rows[3].tooltip, 'https://h/tools\nerror: denied');
  assert.match(rows[4].tooltip, /disk full/);
  assert.equal(found({ repos: [{ desc: desc('acme'), state: ok }] }).length, 0);
  // being offline, a waiting update and local changes are not problems
  for (const kind of ['offline', 'waiting', 'busy']) {
    assert.equal(found({ repos: [{ desc: desc('acme'), state: { lastResult: { kind }, changes: { files: [{}], ahead: 1 } } }] }).length, 0, kind);
  }
  // a sync in progress keeps the row of the last one
  assert.equal(found({ repos: [{ desc: desc('acme'), state: { syncing: true, lastResult: { kind: 'conflict' } } }] }).length, 1);
});

test('Needs attention: one cause gives one row', () => {
  const failed = new Map([['acme:review', failure('a link', 'ETEAMLINK')], ['acme:lint', failure('other', 'EACCES')]]);
  const link = found({ repos: [{ desc: desc('acme'), state: { ...ok, link: new Error('review/x is a symbolic link.') }, failed }] });
  assert.deepEqual(short(link).map((r) => r[0]), ['problem:repo:acme', 'problem:plugin:acme:lint']);

  // Cursor can't load plugins at all: no row for any plugin
  const noApi = found({
    api: false, registered: new Map(),
    repos: [{ desc: desc('acme'), state: ok, failed }],
    registrationErrors: [{ name: 'acme:lint', action: 'add', message: 'x' }],
  });
  assert.deepEqual(short(noApi).map((r) => r[0]), ['problem:api']);

  // the whole repository failed: one row, not one per plugin
  const plan = found({ repos: [{ desc: desc('acme'), state: ok, planProblem: failure('no git', 'ENOENT'), failed }] });
  assert.deepEqual(short(plan), [['problem:repo:acme', 'acme', 'Plugins not updated · Show log']]);
  assert.equal(plan[0].tooltip, 'https://h/acme\nno git');
  const both = found({ repos: [{ desc: desc('acme'), state: { lastResult: { kind: 'error', message: 'no git' } }, planProblem: failure('no git') }] });
  assert.equal(both.length, 1);
});

test('Needs attention: what passes by itself is silent; a plugin without items that failed is listed', () => {
  for (const code of ['EBUSY', 'ESTALECOPY']) {
    assert.equal(found({ repos: [{ desc: desc('acme'), state: ok, planProblem: failure('later', code) }] }).length, 0, code);
    assert.equal(found({ repos: [{ desc: desc('acme'), state: ok, failed: new Map([['acme:lint', failure('later', code)]]) }] }).length, 0, code);
  }
  const eff = applyPauses(effOf(nothing, { ...preset, enabled: ['tools:empty'] }), new Map());
  const rows = found({
    eff, registered: new Map(),
    repos: [{ desc: desc('tools'), state: ok, failed: new Map([['tools:empty', failure('x')]]) }],
    registrationErrors: [{ name: 'tools:empty', action: 'add', message: 'x' }],
  });
  assert.deepEqual(short(rows), [['problem:plugin:tools:empty', 'empty', 'Not loaded · Show log']]);
  // off, with an edit still in its copy: it isn't meant to be loaded
  const off = found({ registered: new Map(), repos: [{ desc: desc('tools'), state: ok, failed: new Map([['tools:empty', failure('x')]]) }] });
  assert.deepEqual(short(off), [['problem:plugin:tools:empty', 'empty', 'Not up to date · Show log']]);
  const add = found({ registrationErrors: [{ name: 'acme:lint', action: 'add', message: 'x' }] });
  assert.deepEqual(short(add), [['problem:plugin:acme:lint', 'lint', 'Not loaded · Show log']]);
  // duplicates and a name taken by another repository are errors, a local clone in place of one is not
  const hidden = (hiddenBy) => found({ repos: [{ desc: desc('acme', hiddenBy), state: ok }] }).length;
  assert.deepEqual(
    [hidden({ duplicateOf: 'u' }), hidden({ hiddenBy: { reason: 'name', source: 's' } }), hidden({ hiddenBy: { reason: 'local', source: 's' } })],
    [1, 1, 0],
  );
});

const pause = (pluginName, id, kind = 'mcp', more = {}) => [`${pluginName}/${id}`, {
  id: `${pluginName}/${id}`, kind, name: 'lint', plugin: pluginName, pluginName: pluginName.split(':')[1], reason: 'changed', ...more,
}];

test('Needs attention: rows of one name say the repository, else the plugin, else the path', () => {
  const plugins = [plugin('acme:review', []), plugin('acme:docs', []), plugin('tools:review', [])];
  const said = (...entries) => found({ catalog: { plugins }, paused: new Map(entries) }).map((r) => r.description);
  assert.deepEqual(said(pause('acme:review', 'mcp/lint')), ['Paused · Show in Catalog'], 'alone: nothing to add');
  assert.deepEqual(said(pause('acme:review', 'mcp/lint'), pause('tools:review', 'mcp/lint')), [
    'Paused · acme · Show in Catalog', 'Paused · tools · Show in Catalog',
  ]);
  assert.deepEqual(said(pause('acme:review', 'mcp/lint'), pause('acme:docs', 'mcp/lint')), [
    'Paused · review · Show in Catalog', 'Paused · docs · Show in Catalog',
  ]);
  assert.deepEqual(said(pause('acme:review', 'mcp/lint'), pause('acme:review', 'skills/lint', 'skill')), [
    'Paused · mcp/lint · Show in Catalog', 'Paused · skills/lint · Show in Catalog',
  ]);
  // each says only as much as it needs
  assert.deepEqual(said(pause('acme:review', 'mcp/lint'), pause('acme:docs', 'mcp/lint'), pause('tools:review', 'mcp/lint')), [
    'Paused · acme · review · Show in Catalog', 'Paused · acme · docs · Show in Catalog', 'Paused · tools · Show in Catalog',
  ]);
  const script = (rel) => pause('acme:review', `script/${rel}`, 'script', { rel });
  assert.deepEqual(said(script('a/lint'), script('b/lint')), ['Paused · a/lint · Show in Catalog', 'Paused · b/lint · Show in Catalog']);
});

test('Needs attention: a conflict has its plugin, and what else tells it apart', () => {
  const conflict = (name, rel, holder = name) => ({ plugin: name, rel, holder });
  const said = (...conflicts) => found({ conflicts }).map((r) => r.description);
  assert.deepEqual(said(conflict('acme:review', 'a/SKILL.md'), conflict('tools:review', 'a/SKILL.md')), [
    'Conflict · acme · review · Show in Catalog', 'Conflict · tools · review · Show in Catalog',
  ]);
  assert.deepEqual(said(conflict('acme:review', 'a/SKILL.md', 'H'), conflict('acme:review', 'b/SKILL.md', 'H')), [
    'Conflict · review · a/SKILL.md · Show in Catalog', 'Conflict · review · b/SKILL.md · Show in Catalog',
  ]);
});

test('Needs attention: a failed sync is short, and repositories of one name say where they differ', () => {
  const long = { lastResult: { kind: 'error', reason: 'credentials', message: 'fatal: Authentication failed '.repeat(20) } };
  const [one] = found({ repos: [{ desc: desc('acme'), state: long }] });
  assert.equal(one.description, 'Sign-in needed · Show log');
  assert.ok(one.tooltip.includes(long.lastResult.message), 'the whole message');
  const other = found({ repos: [{ desc: desc('acme'), state: { lastResult: { kind: 'error', message: 'x'.repeat(200) } } }] })[0];
  assert.ok(other.description.length < 60 && other.description.endsWith('Show log'), other.description);

  const at = (key, source) => ({ desc: desc('acme', { key, source }), state: long });
  const rows = found({ repos: [at('a', 'https://user:token@host/org1/team.git'), at('b', 'https://host/org2/team.git/')] });
  assert.deepEqual(rows.map((r) => r.description), [
    'Sign-in needed · org1/team.git · Show log', 'Sign-in needed · org2/team.git · Show log',
  ]);
  assert.match(rows[0].tooltip, /^https:\/\/host\/org1\/team\.git\n/);
  assert.doesNotMatch(JSON.stringify(rows), /token/);
  // two folders of one name, and two URLs that only differ at their start
  assert.deepEqual(found({ repos: [at('a', '/x/one/team'), at('b', '/y/two/team')] }).map((r) => r.description), [
    'Sign-in needed · one/team · Show log', 'Sign-in needed · two/team · Show log',
  ]);
  assert.deepEqual(found({ repos: [at('a', 'ssh://h/team'), at('b', 'https://h/team')] }).map((r) => r.description), [
    'Sign-in needed · ssh://h/team · Show log', 'Sign-in needed · https://h/team · Show log',
  ]);
});

test('Active items: two of one plugin under one name say where they are, after what is paused', () => {
  const twins = plugin('acme:twins', [['skills/a/lint', 'skill'], ['skills/b/lint', 'skill']]);
  const [a, b] = ids(twins);
  const paused = new Map([['x', { id: 'x', kind: 'script', rel: 'x.sh', reason: 'changed', skill: b }]]);
  const rows = group(tree({ catalog: { plugins: [twins] }, active: new Set([a, b]), paused }), 'skill').children;
  assert.deepEqual(rows.map((r) => r.description), [
    'acme · twins · skills/a/lint', '1 script paused · acme · twins · skills/b/lint',
  ]);
});

test('Active items: temporary comes after paused scripts and before the repository', () => {
  const skill = 'acme:review/skills/code-review';
  const entry = { id: 'debug', label: 'Debugging', source: 'x' };
  const paused = new Map([['s', { id: 's', kind: 'script', rel: 'a.sh', reason: 'changed', skill }]]);
  const temporary = { entries: [], lasting: effOf(), suppliers: new Map([[skill, [entry]]]) };
  assert.equal(group(tree({ paused, temporary }), 'skill').children[1].description, '1 script paused · also temporary · acme · review');
  assert.equal(group(tree({ temporary }), 'skill').children[1].description, 'also temporary · acme · review');
});

test('scopeName: the workspace file, else the folder, else that there is none', () => {
  const folders = (...names) => names.map((name) => ({ name }));
  const file = (p, scheme = 'file') => ({ scheme, path: p });
  assert.equal(scopeName({ workspaceFolders: folders('acme-web') }), 'acme-web');
  assert.equal(scopeName({ workspaceFolders: folders('acme-web', 'api') }), 'acme-web');
  for (const workspaceFolders of [undefined, folders('a'), folders('a', 'b')]) {
    assert.equal(scopeName({ workspaceFile: file('/x/team.code-workspace'), workspaceFolders }), 'team');
  }
  // the path of a URI is decoded already: a %20 in it is part of the name
  assert.equal(scopeName({ workspaceFile: file('/x.code-workspace/my team%20.code-workspace') }), 'my team%20');
  assert.equal(scopeName({ workspaceFile: file('Untitled-1', 'untitled'), workspaceFolders: folders('a', 'b') }), 'Untitled workspace');
  assert.equal(scopeName({}), 'Windows with no folder');
  assert.equal(scopeName({ workspaceFolders: [] }), 'Windows with no folder');
});

test('Needs attention is a group before the customizations, only with something to say', () => {
  const rows = found({ api: false });
  const roots = tree({ problems: rows, project: { enabled: [], disabled: ['acme:lint'] } });
  assert.deepEqual(roots.map((r) => r.id), ['active-preset', 'needs-attention', 'project-customizations', 'add-temporary', 'active-items']);
  assert.deepEqual([roots[1].label, roots[1].description, roots[1].children], ['Needs attention', '1', rows]);
  assert.ok(!tree({ problems: [] }).some((r) => r.id === 'needs-attention'));
});

test('the undo row is the first of Active items; nextAfterUntick: the next of the group, the previous, the undo row', () => {
  const roots = tree({ undo: { label: 'Code review' } });
  const [undo] = rootOf(roots, 'active-items').children;
  assert.deepEqual([undo.id, undo.label, undo.contextValue], ['active-undo', 'Undo: Code review removed', 'activeUndo']);
  const covered = tree({ undo: { label: 'Code review', covered: true } });
  assert.equal(rootOf(covered, 'active-items').children[0].label, 'Undo: Code review excluded in this project');
  const skills = group(roots, 'skill').children.map((r) => r.id);
  assert.equal(nextAfterUntick(roots, skills[1]), skills[2], 'in the middle');
  assert.equal(nextAfterUntick(roots, skills[3]), skills[2], 'at the end');
  assert.equal(nextAfterUntick(roots, group(roots, 'rule').children[0].id), 'active-undo', 'alone in its group');
  const single = tree({ active: new Set(['acme:review/rules/style.mdc']) });
  assert.equal(nextAfterUntick(single, 'active:acme:review/rules/style.mdc'), 'active-undo', 'alone in the list');
  // only the undo row left
  assert.deepEqual(rootOf(tree({ active: new Set(), undo: { label: 'x' } }), 'active-items').children.map((r) => r.id), ['active-undo']);
});

test('isEmptySetup: returns [] only with a loaded empty selection and nothing else needing access', () => {
  const emptyPreset = { id: 'default', name: 'Default', enabled: [], excluded: [] };
  const base = {
    preset: emptyPreset,
    followsDefault: true,
    project: nothing,
    catalog,
    active: new Set(),
    paused: new Map(),
    problems: [],
    undo: null,
    temporary: { entries: [], lasting: new Map(), suppliers: new Map() },
  };
  assert.equal(isEmptySetup(base), true);
  assert.deepEqual(buildSetupTree(base), []);

  const keep = [
    ['explicitly chosen empty preset', { followsDefault: false }],
    ['still loading', { active: null }],
    ['unreadable setup', { preset: { name: 'Default', enabled: [], excluded: [] } }],
    ['something active', { active: new Set(['acme:lint/skills/code-review']) }],
    ['needs attention', { problems: found({ api: false }) }],
    ['paused item', { paused: new Map([['x', { id: 'x' }]]) }],
    ['project addition', { project: { enabled: ['missing:plugin'], disabled: [] } }],
    ['project exclusion', { project: { enabled: [], disabled: ['acme:lint'] } }],
    ['preset selection', { preset: { ...emptyPreset, enabled: ['missing:plugin'] } }],
    ['preset exclusion', { preset: { ...emptyPreset, excluded: ['acme:lint'] } }],
    ['temporary addition', { temporary: { entries: [{ id: 't', label: 'Debug', source: 'x', kind: 'team', ids: [], savings: 0 }], lasting: new Map(), suppliers: new Map() } }],
    ['undo waiting', { undo: { label: 'code-review' } }],
  ];
  for (const [label, over] of keep) {
    assert.equal(isEmptySetup({ ...base, ...over }), false, label);
    assert.ok(buildSetupTree({ ...base, ...over }).length > 0, label);
  }
});

test('items of one name and kind in one plugin say their path, in every group and in the tooltip', () => {
  const twins = plugin('acme:tools', [['commands/check.md', 'command', { name: 'check' }], ['commands/check.txt', 'command', { name: 'check' }], ['commands/c.md', 'command']]);
  const [md, txt, alone] = ids(twins);
  const one = { plugins: [twins] };
  const entry = { id: 'x', kind: 'plugin', label: 'tools', source: 'Plugin · acme', ids: [md, txt, alone], repositories: new Map([md, txt, alone].map((id) => [id, 'acme'])) };
  const temporary = overlay(one, effective(one, { enabled: [], excluded: [] }), [entry, { ...catalogEntry(twins, twins.children[0]), id: 'y' }, { ...catalogEntry(twins, twins.children[1]), id: 'z' }]);
  const roots = tree({ catalog: one, active: new Set([md, txt, alone]), project: { enabled: [md, txt, alone], disabled: [] }, temporary });
  const said = (rows) => rows.map((r) => [r.label, r.description]);
  assert.deepEqual(said(rootOf(roots, 'project-customizations').children), [
    ['+ tools / check', 'acme · commands/check.md'], ['+ tools / check', 'acme · commands/check.txt'], ['+ tools / c.md', 'acme'],
  ]);
  const [all_, ...single] = rootOf(roots, 'temporary').children;
  assert.deepEqual(said(all_.children).map(([, text]) => text.split(' · ').at(-1)), ['commands/check.md', 'commands/check.txt', 'acme']);
  assert.deepEqual(single.slice(0, 2).map((r) => r.description.split(' · ').at(-1)), ['commands/check.md', 'commands/check.txt']);
  const rows = group(roots, 'command').children;
  assert.deepEqual(rows.map((r) => r.tooltip.match(/Path: (.*)/)?.[1]), [undefined, 'commands/check.md', 'commands/check.txt']);
});

test('items of one name say their path also when one is added and the other excluded, or only one is kept', () => {
  const twins = plugin('acme:tools', [['commands/check.md', 'command', { name: 'check' }], ['commands/check.txt', 'command', { name: 'check' }]]);
  const [md, txt] = ids(twins);
  const one = { plugins: [twins] };
  const said = (rows) => rows.map((r) => r.description);
  const choices = rootOf(tree({ catalog: one, active: new Set(), project: { enabled: [md], disabled: [txt] } }), 'project-customizations').children;
  assert.deepEqual(said(choices), ['acme · commands/check.md', 'acme · commands/check.txt']);
  const entry = { id: 'x', kind: 'plugin', label: 'tools', source: 'Plugin · acme', ids: [md, txt], repositories: new Map([md, txt].map((id) => [id, 'acme'])) };
  const temporary = overlay(one, effective(one, { enabled: [md], excluded: [] }), [entry]);
  const [{ children }] = rootOf(tree({ catalog: one, active: new Set([md, txt]), temporary }), 'temporary').children;
  assert.match(children[0].description, /^Also in this project · .* · commands\/check\.md$/);
  assert.match(children[1].description, /^(?!Also).* · commands\/check\.txt$/);
  assert.ok(children.every((r, i) => r.tooltip.split('\n').includes(['commands/check.md', 'commands/check.txt'][i])), children[0].tooltip);
});

test('Needs attention: the tooltip has the path where two rows have one name', () => {
  const plugins = [plugin('acme:review', []), plugin('tools:review', [])];
  const tips = (...entries) => found({ catalog: { plugins }, paused: new Map(entries) }).map((r) => r.tooltip);
  assert.ok(tips(pause('acme:review', 'mcp/lint'), pause('tools:review', 'mcp/lint')).every((tip) => tip.endsWith('\nmcp/lint')));
  assert.ok(!tips(pause('acme:review', 'mcp/lint'))[0].includes('mcp/lint'));
});
