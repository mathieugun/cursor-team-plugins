'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setupOf } = require('../lib/setup');
const { snapshot } = require('../lib/personal');
const { nameError, usage, applyAction, preview } = require('../lib/presetActions');

const plugin = 'team:review';
const sql = plugin + '/skills/sql';
const server = plugin + '/mcp/lint';
const hooks = plugin + '/hooks';
const catalog = { plugins: [
  { name: plugin, children: [{ id: sql, kind: 'skill' }, { id: server, kind: 'mcp' }, { id: hooks, kind: 'hooks' }] },
  { name: 'other:tool', children: [], customPaths: ['mcpServers'] },
] };
const empty = { enabled: [], excluded: [] };
const tools = { enabled: [plugin], excluded: [] };

function fixture() {
  return {
    defaultId: 'front',
    presets: [{ id: 'front', name: 'Frontend', ...empty }, { id: 'back', name: 'Backend', ...tools }],
    projects: {
      a: { presetId: 'back', enabled: [], excluded: [server] },
      b: { presetId: 'back', enabled: [sql], excluded: [hooks] },
      c: { presetId: 'front', ...empty },
      d: { enabled: [hooks], excluded: [] },
    },
  };
}

const act = (data, action, key = 'a') => applyAction(data, key, structuredClone(data), action);

test('switches drop the previous preset, preserve exceptions and distinguish pinning the default from following it', () => {
  const data = fixture();
  act(data, { type: 'use', id: 'front' });
  assert.deepEqual(setupOf(data, 'a').preset.enabled, []);
  assert.deepEqual(setupOf(data, 'a').project.excluded, [server]);
  act(data, { type: 'default', id: 'back' });
  const targets = () => ['a', 'b', 'c', 'd', 'new'].map((key) => setupOf(data, key).preset.id);
  assert.deepEqual(targets(), ['front', 'back', 'front', 'back', 'back']);
  act(data, { type: 'use' });
  assert.deepEqual(targets(), ['back', 'back', 'front', 'back', 'back']);
  assert.deepEqual(data.projects.a, { enabled: [], excluded: [server] });
});

test('share edits and renames by id, only saving customizations clears this project’s exceptions', () => {
  const data = fixture();
  const original = structuredClone(data.projects);
  act(data, { type: 'rename', id: 'back', name: 'Data' });
  act(data, { type: 'edit', id: 'back', value: { enabled: [plugin], excluded: [sql] } });
  assert.deepEqual(data.projects, original);
  assert.equal(setupOf(data, 'b').preset.name, 'Data');
  const { preset, project } = setupOf(data, 'a');
  const value = snapshot(catalog, preset, project, true);
  act(data, { type: 'edit', id: 'back', value, absorb: true });
  assert.deepEqual(data.projects, { ...original, a: { presetId: 'back', ...empty } });
  assert.deepEqual(setupOf(data, 'b').preset.excluded, [server, sql]);
});

test('creating a copy never overwrites an existing preset, and only switches on request', () => {
  const data = fixture();
  const create = { type: 'create', name: 'Copy', value: data.presets[1] };
  assert.ok(nameError(data, '   '));
  assert.ok(nameError(data, ' Frontend '));
  assert.equal(nameError(data, 'Frontend', 'front'), null);
  act(data, create);
  assert.notEqual(data.presets[2].id, 'back');
  assert.equal(setupOf(data, 'a').preset.name, 'Backend');
  assert.throws(() => act(data, create), /already have/);
  act(data, { ...create, name: 'Another', use: true });
  assert.equal(setupOf(data, 'a').preset.name, 'Another');
  assert.deepEqual(data.projects.a.excluded, [server]);
  assert.equal(setupOf(data, 'b').preset.name, 'Backend');
});

test('deleting the default replaces both kinds of user and preserves the distinction', () => {
  const data = fixture();
  assert.deepEqual(usage(data, 'front'), { count: 1, isDefault: true, inUse: true });
  for (const replacement of ['front', 'gone', undefined]) {
    assert.throws(() => act(data, { type: 'delete', id: 'front', replacement }), /different preset/);
  }
  act(data, { type: 'delete', id: 'front', replacement: 'back' });
  assert.equal(data.defaultId, 'back');
  assert.equal(data.projects.c.presetId, 'back');
  assert.deepEqual(data.projects.d, { enabled: [hooks], excluded: [] });
  assert.equal(setupOf(data, 'new').preset.id, 'back');
  assert.throws(() => act(data, { type: 'delete', id: 'back' }), /different preset/);
  assert.equal(data.presets.length, 1);
});

test('a stale review cannot overwrite another window’s work or silently replace a new user', () => {
  const data = fixture();
  const shown = structuredClone(data);
  const remove = { type: 'delete', id: 'back', replacement: 'front' };
  data.projects.e = { presetId: 'back', ...empty };
  assert.throws(() => applyAction(data, 'a', shown, remove), /changed/);
  const edit = { type: 'edit', id: 'back', value: empty };
  data.projects.b.enabled = [server];
  applyAction(data, 'a', shown, edit);
  assert.deepEqual(data.projects.b.enabled, [server]);
  assert.throws(() => applyAction(data, 'a', shown, edit), /changed/);
  const latest = structuredClone(data);
  data.projects.a.enabled = [sql];
  assert.throws(() => applyAction(data, 'a', latest, edit), /changed/);
});

test('shared changes review servers and hooks even when this project excludes them', () => {
  const here = preview(catalog, empty, tools, { enabled: [], excluded: [server, hooks] });
  assert.equal(here.runsCommands, false);
  assert.match(here.detail, /review\/skills\/sql/);
  const shared = preview(catalog, empty, tools);
  assert.equal(shared.runsCommands, true);
  assert.ok(shared.detail.includes(server) && shared.detail.includes(hooks));
  const other = preview(catalog, tools, { enabled: ['other:tool', 'offline:sql'], excluded: [] });
  assert.equal(other.runsCommands, true);
  assert.match(other.detail, /MCP servers.*other:tool/);
  assert.match(other.detail, /Removes.*team:review\/mcp\/lint/);
  assert.match(other.detail, /unavailable selections.*offline:sql/);
});

test('preview reports slash-named plugin exclusions and future-items changes accurately', () => {
  const scoped = 'team:@org/review';
  const skill = `${scoped}/skills/a`;
  const lint = `${scoped}/mcp/lint`;
  const scopedCatalog = { plugins: [
    { name: 'team:@org', children: [{ id: 'team:@org/skills/core', kind: 'skill' }] },
    { name: scoped, children: [{ id: skill, kind: 'skill' }, { id: lint, kind: 'mcp' }] },
  ] };
  const before = { enabled: [scoped], excluded: [] };
  const project = { enabled: [], excluded: [lint] };
  const after = snapshot(scopedCatalog, before, project, true);
  const shared = preview(scopedCatalog, before, after);
  assert.equal(shared.runsCommands, false);
  assert.match(shared.detail, /Removes · team:@org\/review\/mcp\/lint/);
  assert.doesNotMatch(shared.detail, /No change/);

  const startFollow = preview(scopedCatalog, empty, before);
  assert.match(startFollow.detail, /Follows future items · team:@org\/review/);
  const stopFollow = preview(scopedCatalog, before, { enabled: [skill], excluded: [] });
  assert.match(stopFollow.detail, /Stops following future items · team:@org\/review/);
  const unavailableOnly = preview(scopedCatalog, empty, { enabled: ['offline:tool'], excluded: [] });
  assert.doesNotMatch(unavailableOnly.detail, /Follows future items/);
  assert.match(unavailableOnly.detail, /Adds unavailable selections · offline:tool/);

  // A stale choice on a missing plugin must not block switching presets or saving unrelated changes
  const staleProject = { enabled: ['gone:plugin/skills/x'], excluded: ['gone:plugin'] };
  const switchWithStale = preview(scopedCatalog, empty, before, staleProject);
  assert.match(switchWithStale.detail, /team:@org\/review\/skills\/a/);
});
