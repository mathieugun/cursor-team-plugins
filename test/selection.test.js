'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  effective,
  toggle,
  customize,
  combinedSelection,
  moveChoices,
  desiredRegistrations,
  preserveAliases,
} = require('../lib/selection');
const { mergeCatalogs, normalizeIds } = require('../lib/repos');

const child = (id, kind) => ({ id, kind, name: id.split('/').pop(), file: `/x/${id}`, description: '' });
const catalog = {
  plugins: [
    {
      name: 'P1',
      displayName: 'P1',
      version: '',
      description: '',
      dir: '/repo/P1',
      children: [child('P1/skills/s1', 'skill'), child('P1/skills/s2', 'skill'), child('P1/rules/r1.mdc', 'rule')],
    },
    { name: 'P2', displayName: 'P2', version: '', description: '', dir: '/repo/P2', children: [child('P2/skills/s3', 'skill')] },
    { name: 'P3', displayName: 'P3', version: '', description: '', dir: '/repo/P3', children: [] },
  ],
  warnings: [],
};
const S1 = 'P1/skills/s1';
const S2 = 'P1/skills/s2';
const R1 = 'P1/rules/r1.mdc';
const sorted = (set) => [...set].sort();

test('effective a: whole plugin', () => {
  const eff = effective(catalog, { enabled: ['P1'], excluded: [] }, {});
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, true);
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S1, S2].sort());
  assert.equal(eff.get('P2').active, false);
  assert.equal(eff.get('P3').active, false);
});

test('effective b: exclusion', () => {
  const eff = effective(catalog, { enabled: ['P1'], excluded: [S1] }, {});
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S2]);
});

test('effective c: single skill', () => {
  const eff = effective(catalog, { enabled: [S1], excluded: [] }, {});
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [S1]);
});

test('effective d: project plugin', () => {
  const eff = effective(catalog, { enabled: [], excluded: [] }, { enabled: ['P2'], disabled: [] });
  assert.equal(eff.get('P2').full, true);
});

test('effective e: project overrides exclusion', () => {
  const eff = effective(catalog, { enabled: ['P1'], excluded: [S1] }, { enabled: [S1], disabled: [] });
  assert.equal(eff.get('P1').full, true);
});

test('effective f: leaf plugin', () => {
  const a = effective(catalog, { enabled: ['P3'], excluded: [] }, {});
  assert.equal(a.get('P3').active, true);
  assert.equal(a.get('P3').full, true);
  const b = effective(catalog, { enabled: [], excluded: [] }, { enabled: ['P3'], disabled: [] });
  assert.equal(b.get('P3').active, true);
});

test('effective g: unknown ids are ignored', () => {
  const eff = effective(catalog, { enabled: ['ghost', 'P1/skills/ghost'], excluded: [] }, {});
  for (const e of eff.values()) {
    assert.equal(e.active, false);
  }
});

test('effective h: everything excluded is inactive', () => {
  const eff = effective(catalog, { enabled: ['P1'], excluded: [S1, S2, R1] }, {});
  assert.equal(eff.get('P1').active, false);
});

test('toggle', () => {
  const t = (enabled, excluded, id, checked) => toggle(catalog, { enabled, excluded }, id, checked);
  assert.deepEqual(t([], [], 'P1', true), { enabled: ['P1'], excluded: [] });
  assert.deepEqual(t([S1], [R1], 'P1', true), { enabled: ['P1'], excluded: [] });
  assert.deepEqual(t(['P1', 'P2'], [S1], 'P1', false), { enabled: ['P2'], excluded: [] });
  assert.deepEqual(t(['P1'], [], S1, false), { enabled: ['P1'], excluded: [S1] });
  assert.deepEqual(t(['P1'], [S1, S2], R1, false), { enabled: [], excluded: [] });
  assert.deepEqual(t(['P1'], [S1], S1, true), { enabled: ['P1'], excluded: [] });
  let u = t([], [], S1, true);
  assert.deepEqual(u, { enabled: [S1], excluded: [] });
  u = toggle(catalog, u, S2, true);
  u = toggle(catalog, u, R1, true);
  assert.deepEqual(u, { enabled: ['P1'], excluded: [] });
  assert.deepEqual(t([S1], [], S1, false), { enabled: [], excluded: [] });
  u = t([], [], 'P3', true);
  assert.deepEqual(u, { enabled: ['P3'], excluded: [] });
  assert.deepEqual(toggle(catalog, u, 'P3', false), { enabled: [], excluded: [] });
  assert.deepEqual(t(['ghost'], [], 'P2', true), { enabled: ['P2', 'ghost'], excluded: [] });
});

test('toggle with promote: false never ticks a plugin because its items are', () => {
  const off = { promote: false };
  let u = { enabled: [], excluded: [] };
  for (const id of [S1, S2, R1]) {
    u = toggle(catalog, u, id, true, off);
  }
  assert.deepEqual(u, { enabled: [R1, S1, S2].sort(), excluded: [] });
  assert.deepEqual(toggle(catalog, u, S1, false, off), { enabled: [R1, S2].sort(), excluded: [] });
  // everything else is the same
  for (const [enabled, excluded, id, checked] of [
    [[S1], [R1], 'P1', true],
    [['P1', 'P2'], [S1], 'P1', false],
    [['P1'], [], S1, false],
    [['P1'], [S1, S2], R1, false],
    [['P1'], [S1], S1, true],
    [['ghost'], [], 'nothing', true],
  ]) {
    assert.deepEqual(toggle(catalog, { enabled, excluded }, id, checked, off), toggle(catalog, { enabled, excluded }, id, checked));
  }
});

test('explicit signs survive redundant choices, opposite ticks and plugin resets', () => {
  const empty = { enabled: [], disabled: [] };
  let project = customize(catalog, empty, 'P1', true);
  project = customize(catalog, project, S1, false);
  assert.deepEqual(project, { enabled: ['P1'], disabled: [S1] });
  assert.deepEqual(customize(catalog, project, 'P1'), { enabled: [], disabled: [S1] });
  assert.deepEqual(customize(catalog, project, S1, true), { enabled: ['P1', S1], disabled: [] });
  assert.deepEqual(customize(catalog, project, S1), { enabled: ['P1'], disabled: [] });
  assert.deepEqual(customize(catalog, project, 'P1', false), { enabled: [], disabled: ['P1'] });
  const individual = [S1, S2, R1].reduce((p, id) => customize(catalog, p, id, true), empty);
  assert.deepEqual(individual.enabled, [R1, S1, S2]);
  assert.deepEqual(combinedSelection(catalog, { enabled: [], excluded: [] }, individual), { enabled: [R1, S1, S2], excluded: [] });
  const user = { enabled: ['P1', 'unavailable'], excluded: [S2] };
  assert.deepEqual(combinedSelection(catalog, user, project), { enabled: ['P1', 'unavailable'], excluded: [S1] });
  assert.deepEqual(combinedSelection(catalog, user, { enabled: [S2], disabled: ['P1'] }), { enabled: [S2, 'unavailable'], excluded: [] });
  // hooks stay off also without a tick of the plugin: a hook file that is invalid now can be repaired
  assert.deepEqual(combinedSelection(catalog, user, { enabled: [S2], disabled: ['P2/hooks', 'P2/skills/s3'] }).excluded, ['P2/hooks']);
});

test('slash-named plugins use actual catalog ownership in customize, combinedSelection, moveChoices and preserveAliases', () => {
  const org = 'team:@org';
  const scoped = 'team:@org/review';
  const sibling = 'team:@org/review-extra';
  const orgSkill = `${org}/skills/core`;
  const skill = `${scoped}/skills/a`;
  const lint = `${scoped}/mcp/lint`;
  const extraSkill = `${sibling}/skills/b`;
  const cat = {
    plugins: [
      { name: org, dir: '/r/org', children: [child(orgSkill, 'skill')] },
      { name: scoped, dir: '/r/org-review', children: [child(skill, 'skill'), child(lint, 'mcp')] },
      { name: sibling, dir: '/r/org-review-extra', children: [child(extraSkill, 'skill')] },
    ],
  };

  // Core bug from request 98: team:@org/review enabled alone in Default, untick lint -> exclusion MUST stay off
  assert.deepEqual(
    combinedSelection(cat, { enabled: [scoped], excluded: [] }, { enabled: [], disabled: [lint] }),
    { enabled: [scoped], excluded: [lint] },
  );

  // Item action never changes future-items choice; whole-plugin action replaces ONLY that plugin's children
  let proj = { enabled: [org, scoped, sibling, skill, extraSkill], disabled: [orgSkill, lint] };
  proj = customize(cat, proj, org, false);
  assert.deepEqual(proj, { enabled: [scoped, skill, sibling, extraSkill].sort(), disabled: [org, lint].sort() });
  proj = customize(cat, proj, scoped, true);
  assert.deepEqual(proj, { enabled: [scoped, sibling, extraSkill].sort(), disabled: [org] });
  proj = customize(cat, proj, lint, false);
  assert.deepEqual(proj, { enabled: [scoped, sibling, extraSkill].sort(), disabled: [org, lint].sort() });
  // Reset removes only that exact row
  assert.deepEqual(customize(cat, proj, lint), { enabled: [scoped, sibling, extraSkill].sort(), disabled: [org] });

  // Disabling whole @org in project does not affect @org/review in combinedSelection
  assert.deepEqual(
    combinedSelection(cat, { enabled: [org, scoped], excluded: [lint] }, { enabled: [], disabled: [org] }),
    { enabled: [scoped], excluded: [lint] },
  );
  // Disabling whole @org/review in project clears @org/review and its children, leaving @org and @org/review-extra intact
  assert.deepEqual(
    combinedSelection(cat, { enabled: [org, scoped, sibling], excluded: [lint] }, { enabled: [], disabled: [scoped] }),
    { enabled: [org, sibling], excluded: [] },
  );

  // moveChoices on @org moves @org's items only, never @org/review
  assert.deepEqual(
    moveChoices(
      cat,
      { enabled: [org, scoped], excluded: [lint] },
      { enabled: [extraSkill], disabled: [orgSkill] },
      org,
      'other:@acme',
    ),
    { enabled: ['other:@acme', extraSkill].sort(), disabled: ['other:@acme/skills/core'] },
  );

  // preserveAliases maps a new child choice of a renamed slash-named plugin back to the plugin's old spelling
  const renamedCat = mergeCatalogs([{
    desc: { key: 'k', name: 'team' },
    catalog: {
      plugins: [{ name: '@org/checks', dir: '/r/checks', children: [child('@org/checks/skills/a', 'skill')] }],
      renamed: { '@org/review': '@org/checks' },
      warnings: [],
    },
  }]);
  assert.deepEqual(
    preserveAliases(renamedCat, { enabled: ['team:@org/review'], excluded: [] }, { enabled: ['team:@org/checks'], excluded: ['team:@org/checks/skills/a'] }),
    { enabled: ['team:@org/review'], excluded: ['team:@org/review/skills/a'] },
  );

  // Ambiguous ownership refuses destructive changes with an explanation
  const ambiguousCat = {
    plugins: [
      { name: org, dir: '/r/org', children: [child(orgSkill, 'skill')] },
      { name: `${org}/skills/sub`, dir: '/r/sub', children: [child(`${org}/skills/sub/skills/x`, 'skill')] },
    ],
  };
  const ambiguousId = `${org}/skills/sub/skills/gone`;
  assert.throws(
    () => customize(ambiguousCat, { enabled: [], disabled: [ambiguousId] }, org, false),
    /ambiguous/i,
  );
  assert.throws(
    () => combinedSelection(ambiguousCat, { enabled: [org], excluded: [ambiguousId] }, { enabled: [], disabled: [org] }),
    /ambiguous/i,
  );
  // Plugin named `@org/hooks` colliding with `@org`'s synthetic hooks id is refused as ambiguous
  const hooksCollision = {
    plugins: [
      { name: org, dir: '/r/org', children: [] },
      { name: `${org}/hooks`, dir: '/r/hooks', children: [] },
    ],
  };
  assert.throws(() => customize(hooksCollision, { enabled: [], disabled: [] }, `${org}/hooks`, false), /ambiguous/i);
  // Unavailable plugin with stored child items is treated as a whole plugin when it has no item suffix
  assert.deepEqual(
    combinedSelection(cat, { enabled: ['offline:@org/review', 'offline:@org/review/skills/a'], excluded: [] }, { enabled: [], disabled: ['offline:@org/review'] }),
    { enabled: [], excluded: [] },
  );
  // Stale choice on a missing plugin does not block unrelated commands (preview, snapshot, presetChanges, presetOfSelection, moveChoices)
  assert.deepEqual(
    combinedSelection(cat, { enabled: [], excluded: [] }, { enabled: ['team:gone/skills/x'], disabled: ['team:gone'] }),
    { enabled: ['team:gone/skills/x'], excluded: [] },
  );
  assert.deepEqual(
    combinedSelection(cat, { enabled: [], excluded: ['team:gone/skills/x'] }, { enabled: ['team:gone'], disabled: [] }),
    { enabled: ['team:gone'], excluded: [] },
  );
  // Unavailable ID that looks like a child AND has stored children stays refused as ambiguous
  assert.throws(
    () => combinedSelection(cat, { enabled: ['offline:@org/skills/sub', 'offline:@org/skills/sub/mcp/lint'], excluded: [] }, { enabled: [], disabled: ['offline:@org/skills/sub'] }),
    /ambiguous/i,
  );
  // Unavailable plugin referenced only in preset still triggers ambiguity in customize and combinedSelection
  assert.throws(
    () => customize(cat, { enabled: [], disabled: [`${org}/skills/sub/rules/r.mdc`] }, org, true, { enabled: [`${org}/skills/sub`], excluded: [] }),
    /ambiguous/i,
  );
  assert.throws(
    () => combinedSelection(cat, { enabled: [], excluded: [`${org}/skills/sub`] }, { enabled: [`${org}/skills/sub/rules/r.mdc`], disabled: [] }),
    /ambiguous/i,
  );
});

test('desiredRegistrations', () => {
  const user = { enabled: ['P1', 'P2'], excluded: [S1] };
  const eff = effective(catalog, user, {});
  const desired = desiredRegistrations(catalog, eff, (p, ids) => `/f/${p.name}:${ids.join(',')}`);
  assert.deepEqual([...desired], [
    ['P1', '/f/P1:P1/rules/r1.mdc,P1/skills/s2'],
    ['P2', '/repo/P2'],
  ]);
});

test('active managed plugins use the copy callback for full and partial selections', () => {
  const cat = { plugins: catalog.plugins.map((p) => ({ ...p, managed: true })) };
  const calls = [];
  const registrations = (user, project = {}) =>
    desiredRegistrations(cat, effective(cat, user, project), (plugin, ids, hooksDisabled) => {
      calls.push({ plugin, ids, hooksDisabled });
      return '/copy';
    }, project);
  assert.deepEqual([...registrations({ enabled: ['P1'] })], [['P1', '/copy']]);
  assert.deepEqual(calls[0].ids, [R1, S1, S2]);
  assert.deepEqual([...registrations({ enabled: [S1], excluded: ['P1/hooks'] })], [['P1', '/copy']]);
  assert.deepEqual(calls[1].ids, [S1]);
  assert.equal(calls[1].hooksDisabled, true);
  assert.deepEqual([...registrations({ enabled: [] })], []);
  assert.equal(calls.length, 2);
});

test('desiredRegistrations reads a full local plugin in place and copies a partial one', () => {
  const project = { enabled: ['P2'], disabled: [S1] };
  const seen = [];
  const desired = desiredRegistrations(catalog, effective(catalog, { enabled: ['P1'] }, project), (p) => {
    seen.push(p.name);
    return '/copy';
  }, project);
  assert.deepEqual([...desired], [['P1', '/copy'], ['P2', '/repo/P2']]);
  assert.deepEqual(seen, ['P1']);
});

test('desiredRegistrations registers a renamed plugin from a copy even when it is full', () => {
  const renamed = { plugins: [{ ...catalog.plugins[1], folder: 'review-two' }, catalog.plugins[2]], warnings: [] };
  const eff = effective(renamed, { enabled: ['P2', 'P3'], excluded: [] }, {});
  const desired = desiredRegistrations(renamed, eff, (p, ids) => `/f/${p.folder || p.name}:${ids.join(',')}`);
  assert.deepEqual([...desired], [
    ['P2', '/f/review-two:P2/skills/s3'],
    ['P3', '/repo/P3'],
  ]);
  const same = { plugins: [catalog.plugins[1]], warnings: [] };
  const sameDesired = desiredRegistrations(same, effective(same, { enabled: ['P2'], excluded: [] }, {}), () => 'copy');
  assert.deepEqual([...sameDesired], [['P2', '/repo/P2']]);
});

test('toggle of a command and an MCP server', () => {
  const cat = {
    plugins: [
      {
        name: 'K',
        displayName: 'K',
        version: '',
        description: '',
        dir: '/repo/K',
        children: [child('K/commands/c.md', 'command'), child('K/mcp/srv', 'mcp')],
      },
    ],
    warnings: [],
  };
  const full = { enabled: ['K'], excluded: [] };
  const off = toggle(cat, full, 'K/commands/c.md', false);
  assert.deepEqual(off, { enabled: ['K'], excluded: ['K/commands/c.md'] });
  assert.equal(effective(cat, off, {}).get('K').full, false);
  assert.deepEqual(toggle(cat, off, 'K/commands/c.md', true), full);
  const noMcp = toggle(cat, full, 'K/mcp/srv', false);
  assert.deepEqual(noMcp, { enabled: ['K'], excluded: ['K/mcp/srv'] });
  assert.deepEqual([...effective(cat, noMcp, {}).get('K').included], ['K/commands/c.md']);
});

test('effective with project enabled and disabled overrides', () => {
  // Global whole plugin + project disables whole plugin -> inactive
  let eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [], disabled: ['P1'] });
  assert.equal(eff.get('P1').active, false);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), []);

  // Global whole plugin + project disables one skill -> active, partial
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [], disabled: [S1] });
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S2]);

  // Project disables whole plugin + project enables one skill -> item overrides plugin
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [S1], disabled: ['P1'] });
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [S1]);

  // Project enables whole plugin + project disables one skill -> item overrides plugin
  eff = effective(catalog, { enabled: [], excluded: [] }, { enabled: ['P1'], disabled: [S1] });
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S2]);

  // Same item in both enabled and disabled -> disabled wins
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [S1], disabled: [S1] });
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S2]);

  // Same plugin in both enabled and disabled -> disabled wins
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: ['P1'], disabled: ['P1'] });
  assert.equal(eff.get('P1').active, false);

  // Leaf plugin: global enabled + project disabled -> inactive; project enabled + project disabled -> inactive
  eff = effective(catalog, { enabled: ['P3'], excluded: [] }, { enabled: [], disabled: ['P3'] });
  assert.equal(eff.get('P3').active, false);
  eff = effective(catalog, { enabled: [], excluded: [] }, { enabled: ['P3'], disabled: ['P3'] });
  assert.equal(eff.get('P3').active, false);

  // Registration uses the effective choices
  eff = effective(catalog, { enabled: ['P1', 'P2'], excluded: [] }, { enabled: [], disabled: [S1, 'P2'] });
  const desired = desiredRegistrations(catalog, eff, (p, ids) => `/f/${p.name}:${ids.join(',')}`);
  assert.deepEqual([...desired], [['P1', '/f/P1:P1/rules/r1.mdc,P1/skills/s2']]);
});

test('preserveAliases: a preset saved from a project on a branch keeps the names the other projects know', () => {
  const at = (name, extra) => mergeCatalogs([{
    desc: { key: 'k', name: 'team', ...extra },
    catalog: {
      plugins: [{ name, dir: `/r/${name}`, children: ['a', 'b'].map((s) => ({ id: `${name}/skills/${s}`, kind: 'skill', name: s })) }],
      renamed: extra.projectBranch ? { review: 'checks' } : {}, warnings: [],
    },
  }]);
  const branch = at('checks', { projectBranch: 'feat' });
  const none = { enabled: [], excluded: [] };
  const project = { enabled: ['team:review'], excluded: [] };
  // the preset as saved: the project's plugin, an item excluded since the branch was pinned
  const saved = preserveAliases(branch, [none, project], { enabled: ['team:checks'], excluded: ['team:checks/skills/b'] });
  assert.deepEqual(saved, { enabled: ['team:review'], excluded: ['team:review/skills/b'] });
  const eff = effective(at('review', {}), saved);
  assert.deepEqual([...eff.get('team:review').included], ['team:review/skills/a']);
  // the reverse: a project choice on a plugin that only the preset names, moved to the other list
  assert.deepEqual(preserveAliases(branch, [none, project], { enabled: [], excluded: ['team:checks'] }).excluded, ['team:review']);
  // without a pinned branch too: the rename may be discarded, or another project may not have it
  const plain = mergeCatalogs([{ desc: { key: 'k', name: 'team' }, catalog: {
    plugins: [{ name: 'checks', dir: '/r/checks', children: [] }], renamed: { review: 'checks' }, warnings: [],
  } }]);
  assert.deepEqual(preserveAliases(plain, project, { enabled: ['team:checks'], excluded: [] }).enabled, ['team:review']);
  // what was written under the new name stays
  const both = { enabled: ['team:review', 'team:checks'], excluded: [] };
  assert.deepEqual(preserveAliases(branch, both, { enabled: ['team:checks/skills/a'], excluded: [] }).enabled, ['team:checks/skills/a']);
});

test('P2.1: preserveAliases keeps raw global aliases for project-branch repos when toggling other items', () => {
  const featCatalog = mergeCatalogs([
    {
      desc: { key: 'k1', name: 'team', projectBranch: 'feat' },
      catalog: {
        plugins: [
          {
            name: 'new',
            dir: '/r/new',
            children: [
              { id: 'new/skills/a', kind: 'skill', name: 'a', file: '/r/new/skills/a/SKILL.md', description: '' },
              { id: 'new/skills/b', kind: 'skill', name: 'b', file: '/r/new/skills/b/SKILL.md', description: '' },
            ],
          },
          {
            name: 'other',
            dir: '/r/other',
            children: [],
          },
        ],
        renamed: { old: 'new' },
        warnings: [],
      },
    },
  ]);

  const rawUser = { enabled: ['team:old'], excluded: ['team:old/skills/b'] };
  // Runtime resolution resolves old -> new for both enabled and excluded
  const resolvedUser = {
    enabled: normalizeIds(featCatalog, rawUser.enabled),
    excluded: normalizeIds(featCatalog, rawUser.excluded),
  };
  assert.deepEqual(resolvedUser, { enabled: ['team:new'], excluded: ['team:new/skills/b'] });

  // Toggling another plugin (`team:other`) preserves raw global aliases `team:old` and `team:old/skills/b`
  const afterToggleOther = toggle(featCatalog, resolvedUser, 'team:other', true);
  assert.deepEqual(preserveAliases(featCatalog, rawUser, afterToggleOther), {
    enabled: ['team:old', 'team:other'],
    excluded: ['team:old/skills/b'],
  });

  // Explicitly unticking `team:new` removes `team:old`
  const afterUntickNew = toggle(featCatalog, resolvedUser, 'team:new', false);
  assert.deepEqual(preserveAliases(featCatalog, rawUser, afterUntickNew), {
    enabled: [],
    excluded: [],
  });

  // If the raw list already holds both `team:old` and `team:new`, `team:new` is not dropped
  const bothRaw = { enabled: ['team:old', 'team:new'], excluded: [] };
  assert.deepEqual(preserveAliases(featCatalog, bothRaw, { enabled: ['team:new', 'team:other'], excluded: [] }), {
    enabled: ['team:new', 'team:other'],
    excluded: [],
  });
});
