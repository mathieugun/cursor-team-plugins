'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { catalogEntry, presetEntry, overlay, moveEntries, isAdded, withSavings, picker, arrange, review } = require('../lib/temporary');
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
const debug = presetEntry(catalog, { name: 'Debugging', id: 'debug', enabled: [a, b, c], excluded: [] });
const performance = presetEntry(catalog, { name: 'Performance', id: 'perf', enabled: [c, d], excluded: [] });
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
  const team = { source: { key: 'one', name: 'team' }, value: { enabled: [a], excluded: [] } };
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
  assert.match(picker(shown, layer, off)(whole).detail, /^Waiting for your review: A, B, C, D, Hooks, example$/);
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
  const again = [catalogEntry(kit, bee), catalogEntry(kit), debug];
  assert.ok(again.every((entry) => isAdded(layer.entries, entry)));
  assert.deepEqual(arrange(layer, again.map((entry) => ({ entry, group: 'active' }))), [], 'nor listed');
  const gone = overlay({ plugins: [] }, new Map(), [single]).entries;
  assert.deepEqual([gone[0].label, isAdded(gone, single)], ['B', true], 'unavailable: as it was added');
});

test('the picker lists what can be gained first, then what is blocked and why, then what is active, without what was added', () => {
  const mcp = { id: `${name}/mcp/lint`, kind: 'mcp', name: 'lint' };
  const free = { id: `${name}/commands/free`, kind: 'command', name: 'free' };
  const tools = { ...plugin, children: [...skills, mcp, free] };
  const empty = { ...plugin, name: 'team:empty', displayName: 'Empty', children: [] };
  const shown = { plugins: [tools, empty] };
  const preset = (label, enabled) => presetEntry(shown, { name: label, id: label, enabled, excluded: [] });
  const team = (key) => presetEntry(shown, { name: 'Debugging' }, { source: { key, name: key }, value: { enabled: [a, b, c], excluded: [] } });
  const entries = [
    preset('Everyday', [a]), preset('Old', [a, 'team:gone/skills/x']), preset('Lost', ['team:gone/skills/x']),
    preset('Waits', [a, mcp.id]), preset('Mixed', [a, c, mcp.id]), team('one'), team('two'),
    catalogEntry(tools), catalogEntry(empty), ...tools.children.map((item) => catalogEntry(tools, item)),
  ];
  // A and the server are ticked, B is excluded; an update changed the server
  const base = effective(shown, { enabled: [a, b, mcp.id] }, project);
  const allowed = applyPauses(effective(shown, { enabled: [name, 'team:empty'] }), new Map([[mcp.id, { id: mcp.id, kind: 'mcp', plugin: name, whole: false }]]));
  const list = (added, loaded) => {
    const layer = overlay(shown, base, added);
    return arrange(layer, entries.map(picker(shown, layer, allowed, loaded))).map((row) => [row.section, row.label, row.detail]);
  };
  const [first, blocked, last] = ['Available to add', 'Can\'t come on now', 'Already active'];
  const waiting = 'Waiting for your review';
  assert.deepEqual(list([], new Set([a])), [
    [first, 'Mixed', `+1 item · ~+1 tokens per chat · C · ${waiting}: lint`],
    [first, 'Debugging', '+2 items · ~+3 tokens per chat · B, C'],
    [first, 'Debugging', '+2 items · ~+3 tokens per chat · B, C'],
    [first, 'Tools', `+4 items · ~+4 tokens per chat · B, C, D, free · ${waiting}: lint`],
    [first, 'B', '+1 item · ~+1 tokens per chat · B'],
    [first, 'C', '+1 item · ~+1 tokens per chat · C'],
    [first, 'D', '+1 item · ~+1 tokens per chat · D'],
    [first, 'free', '+1 item · ~+0 tokens per chat · free'],
    [blocked, 'Lost', 'No available items · 1 unavailable'],
    [blocked, 'Waits', `${waiting}: lint`],
    [blocked, 'Empty', 'Has no items'],
    [blocked, 'lint', waiting],
    [last, 'Everyday', 'Already active'],
    [last, 'Old', 'Already active · 1 unavailable'],
    [last, 'A', 'Already active'],
  ]);
  // one of the two presets of that name was added: C is active now, and can still be added
  const next = list([team('one')], new Set([a, b, c]));
  assert.deepEqual(next.filter(([, label]) => ['Debugging', 'C'].includes(label)), [[last, 'Debugging', 'Already active'], [last, 'C', 'Already active']]);
  // removed again, with C added by itself
  const after = list([catalogEntry(tools, skills[2])], new Set([a, c]));
  assert.deepEqual(after.filter(([, label]) => ['Debugging', 'C'].includes(label)).map(([section, , detail]) => [section, detail]),
    Array(2).fill([first, '+1 item · ~+2 tokens per chat · B']));
  // a plugin that was added leaves its items to choose one by one
  assert.deepEqual(list([catalogEntry(tools)], new Set([a, b, c, d, free.id])).filter(([, label]) => ['Tools', 'A', 'B', 'C', 'D', 'free'].includes(label))
    .map(([section, label]) => [section, label]), ['A', 'B', 'C', 'D', 'free'].map((label) => [last, label]));
  // ticked, but not loaded; while nothing is known yet, the choices decide
  const stateOf = (loaded) => list([], loaded).find(([, label]) => label === 'A');
  assert.deepEqual(stateOf(new Set()), [blocked, 'A', 'Not loaded yet']);
  assert.deepEqual(stateOf(null), [last, 'A', 'Already active']);
});

test('a plugin with only what plugin.json declares can be added, and is active once it is registered', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-plugins-declared-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.cursor-plugin'));
  const declare = (more) => fs.writeFileSync(path.join(dir, '.cursor-plugin', 'plugin.json'), JSON.stringify({ name: 'tools', ...more }));
  const declared = { ...plugin, dir, children: [], customPaths: ['commands', 'agents', 'mcpServers'] };
  declare({ mcpServers: { lint: { command: 'node' } } });
  const shown = { plugins: [declared] };
  const all = effective(shown, { enabled: [name] });
  const row = (base, loaded) => {
    const { group, detail } = picker(shown, overlay(shown, base, []), all, loaded)(catalogEntry(declared));
    return [group, detail];
  };
  assert.deepEqual(row(effective(shown, {}), new Set()), ['available', 'Turns on what plugin.json declares']);
  assert.deepEqual(row(all, new Set([name])), ['active', 'Already active']);
  assert.deepEqual(row(all, new Set()), ['blocked', 'Not loaded yet']);
  // a preset names the plugin that waits
  const mixed = { plugins: [declared, { ...plugin, name: 'team:more', children: [{ ...skills[0], id: 'team:more/skills/A' }] }] };
  const both = presetEntry(mixed, { name: 'Both', id: 'both', enabled: [name, 'team:more'], excluded: [] });
  const paused = effective(mixed, { enabled: ['team:more'] });
  assert.equal(picker(mixed, overlay(mixed, effective(mixed, {}), []), paused, new Set())(both).detail,
    '+1 item · ~+2 tokens per chat · A · Waiting for your review: Tools');
  // a declaration with nothing in it turns nothing on
  for (const empty of [{ mcpServers: {} }, { agents: [] }, { commands: ['./missing.md'] }]) {
    declare(empty);
    assert.deepEqual(row(effective(shown, {}), new Set()), ['blocked', 'Has no items'], JSON.stringify(empty));
    assert.deepEqual(row(all, new Set([name])), ['blocked', 'Has no items'], 'also ticked and registered');
    const waits = picker(shown, overlay(shown, all, []), effective(shown, {}), new Set([name]))(catalogEntry(declared));
    assert.equal(waits.detail, 'Has no items', 'also when what emptied it waits for a review');
  }
  declare({ mcpServers: {} });
  fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { lint: { command: 'node' } } }));
  assert.equal(row(effective(shown, {}), new Set())[0], 'available', 'Cursor adds the default file to what is declared');
});

test('the extra cost starts from what is loaded', () => {
  const short = { ...skills[0], id: `${name}/skills/E`, name: 'E', context: { apply: 'description', chars: 3 } };
  const shown = { plugins: [{ ...plugin, children: [skills[0], short] }] };
  const layer = overlay(shown, effective(shown, { enabled: [a] }), []);
  const detail = (loaded) => picker(shown, layer, effective(shown, { enabled: [name] }), loaded)(catalogEntry(shown.plugins[0], short)).detail;
  assert.match(detail(new Set([a])), /~\+0 tokens/);
  assert.match(detail(new Set()), /~\+1 tokens/);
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
