'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { catalogEntry, presetEntry, overlay, moveEntries, isAdded, withSavings, picker, review } = require('../lib/temporary');
const { effective, customize, desiredRegistrations } = require('../lib/selection');
const { selectionCost } = require('../lib/context');
const { applyPauses } = require('../lib/pausing');

const name = 'team:tools';
const skills = ['A', 'B', 'C', 'D'].map((key, index) => ({
  id: `${name}/skills/${key}`, kind: 'skill', name: key, context: { apply: 'description', chars: [5, 6, 6, 7][index] },
}));
const [a, b, c, d] = skills.map((item) => item.id);
const plugin = { name, displayName: 'Tools', repo: 'team', repoKey: 'one', dir: '/source', children: skills };
const catalog = { plugins: [plugin] };
const backend = { enabled: [a, b] };
const project = { enabled: [], disabled: [b] };
const lasting = effective(catalog, backend, project);
const debug = presetEntry(catalog, { name: 'Debugging', id: 'debug', enabled: [a, b, c] });
const performance = presetEntry(catalog, { name: 'Performance', id: 'perf', enabled: [c, d] });
const all = effective(catalog, { enabled: [name] });

test('overlap, project exclusion, keep and clear use the current choices and the difference of rounded totals', () => {
  const check = (entries, choices, expected, cost, savings) => {
    const layer = overlay(catalog, effective(catalog, backend, choices), entries);
    const ids = layer.raw.get(name).included;
    assert.deepEqual([...ids].sort(), expected);
    assert.equal(selectionCost(catalog, layer.raw).total, cost);
    assert.deepEqual(withSavings(catalog, layer, ids).entries.map((e) => e.savings), savings);
    return picker(catalog, layer, all);
  };
  const initial = check([], project, [a], 2, []);
  assert.match(initial(debug).detail, /\+2 items · ~\+3 tokens per chat · B, C/);
  const next = check([debug], project, [a, b, c], 5, [3]);
  assert.match(next(performance).detail, /\+1 item · ~\+1 tokens per chat · D/);
  check([debug, performance], project, [a, b, c, d], 6, [1, 1]);
  check([performance], project, [a, c, d], 5, [3]);
  const kept = customize(catalog, project, d, true);
  check([performance], kept, [a, c, d], 5, [2]);
  check([], kept, [a, d], 3, []);
  assert.deepEqual(project, { enabled: [], disabled: [b] });
});

test('one item can have three suppliers and a lasting tick, or become temporary-only after an untick', () => {
  const single = catalogEntry(plugin, skills[2]);
  const entries = [debug, performance, single];
  const layer = overlay(catalog, lasting, entries);
  assert.deepEqual(layer.suppliers.get(c).map((e) => e.id), entries.map((e) => e.id));
  assert.equal(layer.raw.get(name).full, true);
  assert.deepEqual([...lasting.get(name).included], [a]);
  assert.deepEqual(withSavings(catalog, layer, new Set([a, b, c, d])).entries.map((e) => e.savings), [1, 1, 0]);
  assert.deepEqual(withSavings(catalog, layer, new Set([a, c])).entries.map((e) => e.savings), [0, 0, 0]);
  const switched = overlay(catalog, all, entries);
  assert.deepEqual(withSavings(catalog, switched, new Set([a, b, c, d])).entries.map((e) => e.savings), [0, 0, 0]);
  const unticked = overlay(catalog, effective(catalog, { enabled: [name] }, customize(catalog, project, c, false)), entries);
  assert.ok(unticked.raw.get(name).included.has(c));
  assert.ok(!unticked.lasting.get(name).included.has(c));
});

test('snapshots ignore future members, edits to personal and team presets, and a replacement repository', () => {
  const preset = { name: 'Backend', id: 'saved', enabled: [name], excluded: [b] };
  const team = { source: { key: 'one', name: 'team' }, value: { enabled: [a] } };
  const mine = presetEntry(catalog, preset);
  const theirs = presetEntry(catalog, preset, team);
  const whole = catalogEntry(plugin);
  assert.notEqual(mine.id, theirs.id);
  preset.excluded.length = 0;
  team.value.enabled.push(d);
  const expanded = { plugins: [{ ...plugin, children: [...skills, { id: name + '/hooks' }] }] };
  const check = (shown, entry, ids) => {
    const e = overlay(shown, effective(shown, {}), [entry]).raw.get(name);
    assert.deepEqual([...e.included], ids);
    assert.equal(e.full, false);
  };
  check(expanded, mine, [a, c, d]);
  check(expanded, theirs, [a]);
  check(expanded, whole, [a, b, c, d]);
  const other = { ...plugin, repoKey: 'other', displayName: 'Other' };
  check({ plugins: [other] }, whole, []);
  const replaced = overlay({ plugins: [other] }, effective({ plugins: [other] }, {}), [whole]).entries;
  assert.equal(replaced[0].label, 'Tools');
  assert.ok(isAdded(replaced, whole) && !isAdded(replaced, catalogEntry(other)));
  const empty = { ...plugin, children: [] };
  const shown = { plugins: [empty] };
  assert.ok(overlay(shown, effective(shown, {}), [catalogEntry(empty)]).raw.get(name).active);
  check(catalog, catalogEntry(empty), []);
});

test('the executable preview includes hooks, servers and implicit declarations, with pauses left out of the cost', () => {
  const hooks = { id: name + '/hooks', kind: 'hooks', name: 'Hooks' };
  const mcp = { id: name + '/mcp/example', kind: 'mcp', name: 'example' };
  const p = { ...plugin, children: [...skills, hooks, mcp], customPaths: ['mcpServers'] };
  const shown = { plugins: [p] };
  const base = effective(shown, {}, { disabled: [name] });
  const layer = overlay(shown, base, []);
  const whole = catalogEntry(p);
  assert.match(review(shown, layer, catalogEntry(p, skills[0])).detail, /declared in plugin.json/);
  const change = review(shown, layer, whole);
  assert.equal(change.runsCommands, true);
  assert.match(change.detail, /example/);
  assert.match(change.detail, /Hooks it turns on/);
  const after = overlay(shown, base, [whole]);
  assert.equal(after.raw.get(name).hooksDisabled, false);
  assert.equal(base.get(name).hooksDisabled, true);
  assert.equal(review(shown, after, whole).runsCommands, false);
  const paused = (id, kind, whole = false) => [id, { id, kind, plugin: name, whole }];
  const allowed = applyPauses(after.raw, new Map([paused(hooks.id, 'hooks'), paused(mcp.id, 'mcp')]));
  assert.match(picker(shown, layer, allowed)(whole).detail, /\+4 items · ~\+6 tokens/);
  const off = applyPauses(after.raw, new Map([paused(name, 'plugin', true)]));
  assert.match(picker(shown, layer, off)(whole).detail, /\+0 items · ~\+0 tokens/);
});

test('a local plugin filled by temporary additions stays in its copy until lasting choices make it full', () => {
  const registration = (base, entries) => {
    const { raw } = overlay(catalog, base, entries);
    return desiredRegistrations(catalog, raw, () => '/copy', { lasting: base }).get(name);
  };
  assert.equal(registration(lasting, []), '/copy');
  assert.equal(registration(lasting, [debug, performance]), '/copy');
  assert.equal(registration(all, [performance]), '/source');

  // full but for its hooks, which a temporary addition turns on
  const hooks = { id: `${name}/hooks`, kind: 'hooks', name: 'Hooks' };
  const shown = { plugins: [{ ...plugin, children: [...skills, hooks] }] };
  const full = effective(shown, { enabled: [name] });
  const base = new Map([[name, { ...full.get(name), hooksDisabled: true }]]);
  const { raw } = overlay(shown, base, [catalogEntry(shown.plugins[0], hooks)]);
  assert.equal(raw.get(name).hooksDisabled, false);
  assert.equal(desiredRegistrations(shown, raw, () => '/copy', { lasting: base }).get(name), '/copy');
  assert.equal(desiredRegistrations(shown, raw, () => '/copy', { lasting: full }).get(name), '/source');
});

test('an addition follows a recorded rename of its item, plugin or repository, and only in its own repository', () => {
  const single = catalogEntry(plugin, skills[1]);
  const whole = catalogEntry(plugin);
  const renamed = (to, records, over = {}) => ({
    plugins: [{ ...plugin, name: to, ...over, children: skills.map((s) => ({ ...s, id: s.id.replace(name, to).replace(/B$/, 'Bee') })) }],
    renamed: new Map(records), formerNames: new Map(),
  });
  const shown = renamed('team:kit', [[b, `${name}/skills/Bee`], [name, 'team:kit']]);
  const on = (cat, entries) => [...overlay(cat, effective(cat, {}), entries).raw.values()].flatMap((e) => [...e.included]);
  assert.deepEqual(on(shown, [single]), ['team:kit/skills/Bee']);
  assert.equal(on(shown, [whole]).length, 4);
  const layer = overlay(shown, effective(shown, {}), [single, whole]);
  assert.deepEqual(layer.entries[0].ids, ['team:kit/skills/Bee'], 'the rows read the name of now');
  assert.deepEqual(layer.suppliers.get('team:kit/skills/Bee').map((e) => e.id), [single.id, whole.id]);
  assert.deepEqual(single.ids, [b], 'the addition itself is not changed');

  const moved = { ...renamed('crew:tools', [['crew:tools/skills/B', 'crew:tools/skills/Bee']]), formerNames: new Map([['team', 'crew']]) };
  assert.deepEqual(on(moved, [single]), ['crew:tools/skills/Bee']);
  const other = renamed('team:kit', [[b, `${name}/skills/Bee`], [name, 'team:kit']], { repoKey: 'other' });
  assert.deepEqual(on(other, [single, whole]), []);
  assert.deepEqual(overlay(other, effective(other, {}), [single]).entries[0].ids, [b]);
});

test('a draft renamed or moved to a repository keeps its additions', () => {
  const draft = { ...plugin, name: 'drafts:tools', repo: 'drafts', repoKey: 'drafts', children: skills.map((s) => ({ ...s, id: s.id.replace('team:', 'drafts:') })) };
  const entries = [catalogEntry(draft), catalogEntry(draft, draft.children[2]), catalogEntry(plugin, skills[0])];
  const moved = moveEntries(entries, 'drafts:tools', name, 'one');
  const layer = overlay(catalog, effective(catalog, {}), moved);
  assert.deepEqual([...layer.raw.get(name).included].sort(), [a, b, c, d]);
  assert.deepEqual(layer.suppliers.get(c).map((e) => e.id), [moved[0].id, moved[1].id]);
  assert.deepEqual(moved.slice(0, 2).map((e) => e.id), [catalogEntry(plugin).id, catalogEntry(plugin, skills[2]).id]);
  assert.ok(!isAdded(moved, catalogEntry(draft)), 'a new draft of the old name is another addition');
  assert.deepEqual(moved[2], entries[2]);
  const item = moveEntries(entries, 'drafts:tools/skills/C', 'drafts:tools/skills/See', 'drafts');
  assert.deepEqual(item[1].ids, ['drafts:tools/skills/See']);
  assert.equal(moveEntries(entries, 'drafts:tool', 'team:tool', 'one'), entries, 'a longer name is another plugin');
  const org = { ...plugin, name: 'drafts:@org', repo: 'drafts', repoKey: 'drafts', children: [{ id: 'drafts:@org/skills/core', kind: 'skill', name: 'core' }] };
  const scoped = { ...plugin, name: 'drafts:@org/review', repo: 'drafts', repoKey: 'drafts', children: [{ id: 'drafts:@org/review/skills/a', kind: 'skill', name: 'a' }] };
  const sharedPrefix = [catalogEntry(org), catalogEntry(scoped), catalogEntry(scoped, scoped.children[0])];
  const movedOrg = moveEntries(sharedPrefix, 'drafts:@org', 'team:@acme', 'one');
  assert.deepEqual(movedOrg[0].ids, ['team:@acme/skills/core']);
  assert.deepEqual(movedOrg[1], sharedPrefix[1]);
  assert.deepEqual(movedOrg[2], sharedPrefix[2]);
  // moving when catalog already refreshed past `from` still moves an item addition of `from` and returns same array when nothing matches
  const itemOnly = [catalogEntry(org, org.children[0])];
  const movedAfterRefresh = moveEntries(itemOnly, 'drafts:@org', 'team:@acme', 'one', { plugins: [] });
  assert.deepEqual(movedAfterRefresh[0].ids, ['team:@acme/skills/core']);
  const unrelated = [catalogEntry(scoped)];
  assert.equal(moveEntries(unrelated, 'drafts:@org', 'team:@acme', 'one', { plugins: [] }), unrelated);
});

test('a renamed addition shows its name of now and is not offered again', () => {
  const single = catalogEntry(plugin, skills[1]);
  const whole = catalogEntry(plugin);
  const bee = { ...skills[1], id: 'team:kit/skills/Bee', name: 'Bee' };
  const kit = { ...plugin, name: 'team:kit', displayName: 'Kit', children: [bee] };
  const shown = { plugins: [kit], renamed: new Map([[b, `${name}/skills/Bee`], [name, 'team:kit']]) };
  const layer = overlay(shown, effective(shown, {}), [single, whole, debug]);
  assert.deepEqual(layer.entries.map((e) => [e.id, e.label]), [[single.id, 'Bee'], [whole.id, 'Kit'], [debug.id, 'Debugging']]);
  assert.match(layer.entries[0].source, /Kit/);
  const row = picker(shown, layer, effective(shown, { enabled: ['team:kit'] }));
  for (const again of [catalogEntry(kit, bee), catalogEntry(kit), debug]) {
    assert.ok(isAdded(layer.entries, again));
    assert.equal(row(again).detail, 'Already added in this window');
  }
  const gone = overlay({ plugins: [] }, new Map(), [single]).entries;
  assert.deepEqual([gone[0].label, isAdded(gone, single)], ['B', true], 'unavailable: as it was added');
});

test('a rename to a server or a hook does not turn it on', () => {
  const single = catalogEntry(plugin, skills[1]);
  for (const other of [{ id: `${name}/mcp/lint`, kind: 'mcp', name: 'lint' }, { id: `${name}/hooks`, kind: 'hooks', name: 'Hooks' }]) {
    const shown = { plugins: [{ ...plugin, children: [skills[0], other] }], renamed: new Map([[b, other.id]]) };
    const layer = overlay(shown, effective(shown, {}), [single]);
    assert.deepEqual([...layer.raw.get(name).included], []);
    assert.deepEqual(layer.entries[0].ids, [b]);
  }
});
