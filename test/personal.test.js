'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { selectionOf } = require('../lib/configured');
const { snapshot, editorRows, editedSelection, summary } = require('../lib/personal');
const { mergeCatalogs } = require('../lib/repos');

const review = 'team:review';
const a = `${review}/skills/a`;
const b = `${review}/skills/b`;
const hooks = `${review}/hooks`;
const guide = 'docs:guide/rules/style.mdc';
const empty = { enabled: [], excluded: [] };

function plugin(name, items) {
  return {
    name, dir: `/test/${name}`,
    children: items.map((item) => {
      const [kind, label] = item.split('/');
      return { id: `${name}/${item}`, name: label || 'Hooks', kind: { skills: 'skill', rules: 'rule' }[kind] || kind };
    }),
  };
}

function entry(name, plugins, renamed = {}, descriptor = {}) {
  return { desc: { name, key: name, kind: 'managed', ...descriptor }, catalog: { plugins, renamed } };
}

function catalogOf(items) {
  return mergeCatalogs([entry('team', [plugin('review', items)]), entry('docs', [plugin('guide', ['rules/style.mdc'])])]);
}

function selected(catalog, user, name = review) {
  return [...selectionOf({ catalog, user }).eff.get(name).included];
}

test('a finite snapshot across repositories preserves current items and follows only when asked', () => {
  const catalog = catalogOf(['skills/a', 'skills/b', 'hooks']);
  const preset = { enabled: [review], excluded: [hooks] };
  const project = { enabled: [guide], excluded: [b] };
  const finite = snapshot(catalog, preset, project);
  const following = snapshot(catalog, preset, project, true);
  assert.deepEqual(finite, { enabled: [guide, a], excluded: [hooks] });
  assert.deepEqual(following, { enabled: [guide, review], excluded: [hooks, b] });

  const later = catalogOf(['skills/a', 'skills/b', 'skills/new', 'hooks']);
  assert.deepEqual(selected(later, finite), [a]);
  assert.deepEqual(selected(later, following), [a, `${review}/skills/new`]);
  assert.deepEqual(selected(later, finite, 'docs:guide'), [guide]);
});

test('a copy of a team selection takes just its current items unless it follows', () => {
  const catalog = catalogOf(['skills/a', 'skills/b']);
  const team = { enabled: [review], excluded: [] };
  const copied = snapshot(catalog, team);
  const followCopy = snapshot(catalog, team, null, true);
  assert.deepEqual(copied, { enabled: [a, b], excluded: [] });
  assert.deepEqual(followCopy, team);
  team.enabled.push('docs:guide');
  assert.deepEqual(copied.enabled, [a, b]);
  assert.deepEqual(followCopy.enabled, [review]);
});

test('a snapshot keeps unavailable stored choices and a missing hook guard', () => {
  const catalog = catalogOf(['skills/a']);
  const absentPlugin = 'offline:plugin';
  const absentItem = `${review}/skills/gone`;
  const absentExclusion = `${review}/skills/excluded`;
  const projectExclusion = 'offline:plugin/skills/suppressed';
  const preset = { enabled: [review, absentPlugin, absentItem], excluded: [absentExclusion, hooks] };
  const project = { enabled: [], excluded: [projectExclusion] };
  assert.deepEqual(snapshot(catalog, preset, project), {
    enabled: [absentPlugin, a, absentItem], excluded: [projectExclusion, hooks, absentExclusion],
  });

  const disabledPluginWithItemOn = snapshot(catalog, { enabled: [review], excluded: [] }, { enabled: [a], excluded: [review] });
  assert.deepEqual(disabledPluginWithItemOn, { enabled: [a], excluded: [hooks] });
  assert.equal(selectionOf({ catalog, user: disabledPluginWithItemOn }).eff.get(review).hooksDisabled, true);
});

test('saved choices keep their repository, plugin and item spellings across a project branch and local substitute', () => {
  const branch = mergeCatalogs([entry('team', [plugin('checks', ['skills/new', 'skills/b'])], {
    review: 'checks', 'review/skills/a': 'checks/skills/new',
  }, { formerNames: ['before'], projectBranch: 'feature' })]);
  const local = mergeCatalogs([entry('before', [plugin('review', ['skills/a', 'skills/b'])], {}, { kind: 'local' })]);
  const before = { enabled: ['before:review'], excluded: ['before:review/skills/b'] };
  assert.deepEqual(snapshot(branch, before, null, true), before);
  assert.deepEqual(editedSelection(branch, before, editorRows(branch, before).filter((row) => row.picked)), before);

  const withOlderItemId = { ...before, enabled: [...before.enabled, 'before:review/skills/a'] };
  const finite = snapshot(branch, withOlderItemId);
  assert.deepEqual(finite, { enabled: ['before:review/skills/a'], excluded: [] });
  assert.deepEqual(selected(local, finite, 'before:review'), ['before:review/skills/a']);
  assert.deepEqual(selected(branch, finite, 'team:checks'), ['team:checks/skills/new']);
});

test('unchanged equivalent available spellings stay available on other branches', () => {
  const branch = mergeCatalogs([entry('team', [plugin('review', ['skills/a'])], { older: 'review' })]);
  const preset = { enabled: ['team:older/skills/a', a], excluded: [] };
  const rows = editorRows(branch, preset).filter((row) => row.picked);
  assert.equal(rows.length, 1);
  assert.deepEqual(editedSelection(branch, preset, rows), preset);
  assert.deepEqual(snapshot(branch, preset), preset);
});

test('checking all current items stays finite and checking follow leaves current choices independent', () => {
  const catalog = catalogOf(['skills/a', 'skills/b']);
  const rows = editorRows(catalog, empty);
  assert.equal(rows.find((row) => row.id === review).label, `Follow future items in ${review}`);
  assert.deepEqual(editedSelection(catalog, empty, rows.filter((row) => row.id === a || row.id === b)), {
    enabled: [a, b], excluded: [],
  });
  const followOnly = editedSelection(catalog, empty, rows.filter((row) => row.id === review));
  assert.deepEqual(followOnly, { enabled: [review], excluded: [a, b] });
  assert.deepEqual(selected(catalog, followOnly), []);
  assert.deepEqual(selected(catalogOf(['skills/a', 'skills/new']), followOnly), [`${review}/skills/new`]);
  const withOne = editedSelection(catalog, empty, rows.filter((row) => row.id === review || row.id === a));
  assert.deepEqual(withOne, { enabled: [review], excluded: [b] });
  const stopFollowing = editorRows(catalog, withOne).filter((row) => row.picked && row.id !== review);
  assert.deepEqual(editedSelection(catalog, withOne, stopFollowing), { enabled: [a], excluded: [] });
});

test('unavailable choices are distinct and only forgotten by deselecting their rows', () => {
  const catalog = catalogOf(['skills/a']);
  const absent = `${review}/skills/gone`;
  const other = 'offline:plugin';
  const preset = { enabled: [other, review, absent], excluded: [absent] };
  const rows = editorRows(catalog, preset);
  const plus = rows.find((row) => row.label === `Keep unavailable selection ${absent}`);
  const minus = rows.find((row) => row.label === `Keep unavailable exclusion ${absent}`);
  assert.ok(plus.picked && minus.picked);
  assert.deepEqual(editedSelection(catalog, preset, rows.filter((row) => row.picked && row !== plus)), {
    enabled: [other, review], excluded: [absent],
  });
  assert.deepEqual(editedSelection(catalog, preset, rows.filter((row) => row.picked && row !== minus)), {
    enabled: [other, review, absent], excluded: [],
  });
});

test('an empty plugin can follow future items and a finite snapshot contains no item from it', () => {
  const catalog = catalogOf([]);
  const preset = { enabled: [review], excluded: [] };
  const row = editorRows(catalog, preset).find((row) => row.id === review);
  assert.equal(row.picked, true);
  assert.match(row.detail, /activates this plugin/);
  assert.deepEqual(snapshot(catalog, preset), empty);
  assert.deepEqual(snapshot(catalog, preset, null, true), preset);
  assert.deepEqual(editedSelection(catalog, empty, [row]), preset);
});

test('a plugin that only declares servers, commands or agents stays whole in a finite snapshot', () => {
  const catalog = catalogOf([]);
  const preset = { enabled: [review], excluded: [] };
  for (const kind of ['mcpServers', 'commands', 'agents']) {
    catalog.plugins[0].customPaths = [kind];
    assert.deepEqual(snapshot(catalog, preset), preset, kind);
  }
  assert.deepEqual(snapshot(catalog, preset, { enabled: [], excluded: [review] }), empty);
  // declared skills are listed as items: without one there is nothing to keep
  catalog.plugins[0].customPaths = ['skills'];
  assert.deepEqual(snapshot(catalog, preset), empty);

  const withItem = catalogOf(['skills/a']);
  withItem.plugins[0].customPaths = ['mcpServers'];
  assert.deepEqual(snapshot(withItem, preset), { enabled: [a], excluded: [] });
});

test('the summary estimates context from present selected items and counts unavailable choices', () => {
  const catalog = catalogOf(['skills/a', 'skills/b']);
  catalog.plugins[0].children[0].context = { apply: 'description', chars: 36 };
  catalog.plugins[0].children[1].context = { apply: 'description', chars: 200 };
  assert.equal(summary(catalog, { enabled: [review, 'missing:p'], excluded: [b, hooks] }),
    '1 item · ~9 tokens per chat · 1 unavailable selection · 1 unavailable exclusion');
  assert.equal(summary(catalog, empty), '0 items · ~0 tokens per chat');
});

test('the summary counts selected manifest-only plugins separately from items', () => {
  const catalog = catalogOf([]);
  const selected = (enabled) => summary(catalog, { enabled, excluded: [] });
  assert.equal(selected([review]), '0 items · ~0 tokens per chat');
  for (const kind of ['commands', 'agents', 'mcpServers']) {
    catalog.plugins[0].customPaths = [kind];
    assert.equal(selected([review]), '1 whole plugin · ~0 tokens per chat');
    assert.match(selected([review, guide]), /^1 item · 1 whole plugin · /);
    assert.doesNotMatch(selected([guide]), /whole plugin/);
  }
});

test('slash-named plugin exclusion stays off in both following and finite snapshots without touching sibling prefixes', () => {
  const org = 'team:@org';
  const scoped = 'team:@org/review';
  const sibling = 'team:@org/review-extra';
  const orgSkill = `${org}/skills/core`;
  const skill = `${scoped}/skills/a`;
  const lint = `${scoped}/mcp/lint`;
  const extraSkill = `${sibling}/skills/b`;
  const cat = mergeCatalogs([entry('team', [
    plugin('@org', ['skills/core']),
    plugin('@org/review', ['skills/a', 'mcp/lint']),
    plugin('@org/review-extra', ['skills/b']),
  ])]);
  const preset = { enabled: [scoped], excluded: [] };
  const project = { enabled: [], excluded: [lint] };
  const following = snapshot(cat, preset, project, true);
  assert.deepEqual(following, { enabled: [scoped], excluded: [lint] });
  assert.deepEqual([...selectionOf({ catalog: cat, user: following }).eff.get(scoped).included], [skill]);

  const withSiblings = { enabled: [org, scoped, sibling], excluded: [] };
  const followingAll = snapshot(cat, withSiblings, project, true);
  assert.deepEqual(followingAll, { enabled: [org, scoped, sibling], excluded: [lint] });
  assert.deepEqual([...selectionOf({ catalog: cat, user: followingAll }).eff.get(scoped).included], [skill]);
  assert.deepEqual([...selectionOf({ catalog: cat, user: followingAll }).eff.get(org).included], [orgSkill]);
  assert.deepEqual([...selectionOf({ catalog: cat, user: followingAll }).eff.get(sibling).included], [extraSkill]);

  const finite = snapshot(cat, withSiblings, project, false);
  assert.deepEqual(finite, { enabled: [extraSkill, skill, orgSkill].sort(), excluded: [] });
  assert.deepEqual([...selectionOf({ catalog: cat, user: finite }).eff.get(scoped).included], [skill]);
});

test('snapshot preserves aliases for slash-named plugins and refuses ambiguous ownership', () => {
  const cat = mergeCatalogs([entry('team', [
    plugin('@org/checks', ['skills/a', 'mcp/lint']),
  ], { '@org/review': '@org/checks' })]);
  const preset = { enabled: ['team:@org/review'], excluded: [] };
  const project = { enabled: [], excluded: ['team:@org/review/skills/a'] };
  const following = snapshot(cat, preset, project, true);
  assert.deepEqual(following, { enabled: ['team:@org/review'], excluded: ['team:@org/review/skills/a'] });

  const ambiguous = mergeCatalogs([entry('team', [
    plugin('@org', ['skills/core']),
    plugin('@org/skills/sub', ['skills/x']),
  ])]);
  assert.throws(
    () => snapshot(ambiguous, { enabled: ['team:@org'], excluded: ['team:@org/skills/sub/skills/gone'] }, { enabled: [], excluded: ['team:@org'] }, true),
    /ambiguous/i,
  );
});

test('a host that loads no declared server keeps no plugin of only such servers in a finite snapshot', () => {
  const only = { ...plugin('servers', []), customPaths: ['mcpServers'] };
  const cat = mergeCatalogs([entry('team', [only])]);
  const preset = { enabled: ['team:servers'], excluded: [] };
  assert.deepEqual(snapshot(cat, preset, null, false), preset, 'Cursor can only keep it whole');
  assert.deepEqual(snapshot(cat, preset, null, false, { usable: () => true }), { enabled: [], excluded: [] });
});
