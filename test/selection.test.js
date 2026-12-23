'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  effective,
  toggle,
  removeFromProject,
  clearDisabledOverride,
  clearEnabledOverride,
  isDisabledByProject,
  enableInProject,
  disableInProject,
  resetProjectOverride,
  removeProjectEnabled,
  projectScopeUpdates,
  desiredRegistrations,
  preserveBranchAliases,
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
  assert.deepEqual(sorted(eff.get('P2').fromProject), ['P2/skills/s3']);
});

test('effective e: project overrides exclusion', () => {
  const eff = effective(catalog, { enabled: ['P1'], excluded: [S1] }, { enabled: [S1], disabled: [] });
  assert.equal(eff.get('P1').full, true);
  assert.deepEqual(sorted(eff.get('P1').fromProject), [S1]);
});

test('effective f: leaf plugin', () => {
  const a = effective(catalog, { enabled: ['P3'], excluded: [] }, {});
  assert.equal(a.get('P3').active, true);
  assert.equal(a.get('P3').full, true);
  const b = effective(catalog, { enabled: [], excluded: [] }, { enabled: ['P3'], disabled: [] });
  assert.equal(b.get('P3').active, true);
  assert.deepEqual(sorted(b.get('P3').fromProject), ['P3']);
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

test('project lists', () => {
  assert.deepEqual(enableInProject(catalog, { enabled: [S1, 'P2'] }, 'P1').enabled, ['P1', 'P2']);
  assert.deepEqual(enableInProject(catalog, { enabled: ['P1'] }, S1).enabled, ['P1']);
  assert.deepEqual(removeFromProject(catalog, ['P1'], S1), [R1, S2]);
  assert.deepEqual(removeFromProject(catalog, ['P1', S1, 'P2'], 'P1'), ['P2']);
  assert.deepEqual(enableInProject(catalog, { enabled: [S1, S2] }, R1).enabled, ['P1']);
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
  assert.deepEqual(calls[0].plugin.copyOverrides, { enabled: [], disabled: [] });
  assert.deepEqual([...registrations({ enabled: [S1], excluded: ['P1/hooks'] })], [['P1', '/copy']]);
  assert.deepEqual(calls[1].ids, [S1]);
  assert.equal(calls[1].hooksDisabled, true);
  assert.deepEqual([...registrations({ enabled: [] })], []);
  assert.equal(calls.length, 2);
});

test('copy callback receives only this managed plugin’s normalized project overrides', () => {
  const cat = mergeCatalogs([{ desc: { name: 'team', kind: 'managed', key: 'team' }, catalog }]);
  const project = {
    enabled: normalizeIds(cat, ['P1', 'team:P1', 'P2']),
    disabled: normalizeIds(cat, [S2, 'team:P1/hooks', 'team:P10/skills/s2', S2]),
  };
  const seen = new Map();
  desiredRegistrations(cat, effective(cat, {}, project), (p) => seen.set(p.name, p.copyOverrides), project);
  assert.deepEqual([...seen], [
    ['team:P1', { enabled: ['team:P1'], disabled: ['team:P1/hooks', `team:${S2}`] }],
    ['team:P2', { enabled: ['team:P2'], disabled: [] }],
  ]);
  assert.equal(cat.plugins[0].copyOverrides, undefined);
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
  // Global whole plugin + project disables whole plugin -> inactive, disabledByProject has all children
  let eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [], disabled: ['P1'] });
  assert.equal(eff.get('P1').active, false);
  assert.equal(eff.get('P1').full, false);
  assert.equal(eff.get('P1').projectDisabled, true);
  assert.deepEqual(sorted(eff.get('P1').included), []);
  assert.deepEqual(sorted(eff.get('P1').disabledByProject), [R1, S1, S2]);

  // Global whole plugin + project disables one skill -> active, partial, disabledByProject has that skill
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [], disabled: [S1] });
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S2]);
  assert.deepEqual(sorted(eff.get('P1').disabledByProject), [S1]);

  // Project disables whole plugin + project enables one skill -> item overrides plugin
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [S1], disabled: ['P1'] });
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [S1]);
  assert.deepEqual(sorted(eff.get('P1').fromProject), [S1]);
  assert.deepEqual(sorted(eff.get('P1').disabledByProject), [R1, S2]);

  // Project enables whole plugin + project disables one skill -> item overrides plugin
  eff = effective(catalog, { enabled: [], excluded: [] }, { enabled: ['P1'], disabled: [S1] });
  assert.equal(eff.get('P1').active, true);
  assert.equal(eff.get('P1').full, false);
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S2]);
  assert.deepEqual(sorted(eff.get('P1').fromProject), [R1, S2]);
  assert.deepEqual(sorted(eff.get('P1').disabledByProject), [S1]);

  // Same item in both enabled and disabled -> disabled wins
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [S1], disabled: [S1] });
  assert.deepEqual(sorted(eff.get('P1').included), [R1, S2]);
  assert.deepEqual(sorted(eff.get('P1').disabledByProject), [S1]);
  assert.deepEqual(sorted(eff.get('P1').fromProject), []);

  // Same plugin in both enabled and disabled -> disabled wins
  eff = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: ['P1'], disabled: ['P1'] });
  assert.equal(eff.get('P1').active, false);
  assert.equal(eff.get('P1').projectPlugin, false);
  assert.equal(eff.get('P1').projectDisabled, true);
  assert.deepEqual(sorted(eff.get('P1').disabledByProject), [R1, S1, S2]);

  // Leaf plugin: global enabled + project disabled -> inactive; project enabled + project disabled -> inactive
  eff = effective(catalog, { enabled: ['P3'], excluded: [] }, { enabled: [], disabled: ['P3'] });
  assert.equal(eff.get('P3').active, false);
  assert.deepEqual(sorted(eff.get('P3').disabledByProject), ['P3']);
  eff = effective(catalog, { enabled: [], excluded: [] }, { enabled: ['P3'], disabled: ['P3'] });
  assert.equal(eff.get('P3').active, false);
  assert.deepEqual(sorted(eff.get('P3').disabledByProject), ['P3']);

  // desiredRegistrations with projectDisabled
  eff = effective(catalog, { enabled: ['P1', 'P2'], excluded: [] }, { enabled: [], disabled: [S1, 'P2'] });
  const desired = desiredRegistrations(catalog, eff, (p, ids) => `/f/${p.name}:${ids.join(',')}`);
  assert.deepEqual([...desired], [['P1', '/f/P1:P1/rules/r1.mdc,P1/skills/s2']]);
});

test('enableInProject, disableInProject, resetProjectOverride, removeProjectEnabled', () => {
  // Enable whole plugin clears plugin + children + hooks from disabled and legacy
  let s = enableInProject(
    catalog,
    { enabled: [S1], legacy: ['P1', S2], disabled: ['P1', R1, 'P1/hooks', 'P2'] },
    'P1',
  );
  assert.deepEqual(s, { enabled: ['P1'], legacy: [], disabled: ['P2'] });

  // Enable single item when whole plugin is in disabled keeps plugin in disabled and adds item to enabled
  s = enableInProject(catalog, { enabled: [], legacy: [], disabled: ['P1'] }, S1);
  assert.deepEqual(s, { enabled: [S1], legacy: [], disabled: ['P1'] });
  // Enabling remaining items collapses to whole plugin in enabled and clears disabled
  s = enableInProject(catalog, s, S2);
  s = enableInProject(catalog, s, R1);
  assert.deepEqual(s, { enabled: ['P1'], legacy: [], disabled: [] });

  // Disable whole plugin clears plugin + children + hooks from enabled and legacy
  s = disableInProject(
    catalog,
    { enabled: ['P1', S1, 'P1/hooks', 'P2'], legacy: ['P1', S2], disabled: [R1] },
    'P1',
  );
  assert.deepEqual(s, { enabled: ['P2'], legacy: [], disabled: ['P1'] });

  // Disable single item when whole plugin is in enabled or legacy keeps plugin there and adds item to disabled
  s = disableInProject(catalog, { enabled: ['P1'], legacy: [], disabled: [] }, S1);
  assert.deepEqual(s, { enabled: ['P1'], legacy: [], disabled: [S1] });
  s = disableInProject(catalog, { enabled: [], legacy: ['P1'], disabled: [] }, S1);
  assert.deepEqual(s, { enabled: [], legacy: ['P1'], disabled: [S1] });
  // Disabling remaining items collapses to whole plugin in disabled and clears enabled and legacy
  s = disableInProject(catalog, s, S2);
  s = disableInProject(catalog, s, R1);
  assert.deepEqual(s, { enabled: [], legacy: [], disabled: ['P1'] });

  // resetProjectOverride on whole plugin clears all three lists (including hooks)
  s = resetProjectOverride(
    catalog,
    { enabled: ['P1', 'P2'], legacy: [S1], disabled: [R1, 'P1/hooks'] },
    'P1',
  );
  assert.deepEqual(s, { enabled: ['P2'], legacy: [], disabled: [] });

  // resetProjectOverride on single item expands whole plugin in disabled or enabled/legacy
  s = resetProjectOverride(catalog, { enabled: [], legacy: ['P1'], disabled: [] }, S1);
  assert.deepEqual(s, { enabled: [R1, S2], legacy: [], disabled: [] });
  s = resetProjectOverride(catalog, { enabled: [], legacy: [], disabled: ['P1'] }, S1);
  assert.deepEqual(s, { enabled: [], legacy: [], disabled: [R1, S2] });

  // removeProjectEnabled removes from enabled and legacy without touching disabled
  s = removeProjectEnabled(catalog, { enabled: ['P1'], legacy: ['P2'], disabled: ['P1/skills/s1'] }, S1);
  assert.deepEqual(s, { enabled: [R1, S2], legacy: ['P2'], disabled: [S1] });

  // clearDisabledOverride removes whole plugin + children + hooks, and never expands whole-plugin disable for a child
  assert.deepEqual(clearDisabledOverride(catalog, ['P1', S1, 'P1/hooks', 'P2'], 'P1'), ['P2']);
  assert.deepEqual(clearDisabledOverride(catalog, ['P1'], S1), ['P1']);
  assert.deepEqual(clearDisabledOverride(catalog, [S1, S2], S1), [S2]);
});

test('projectScopeUpdates plans minimal setting writes', () => {
  const repoEntry = { name: 'team', url: 'https://example.com/team.git' };

  // Legacy untouched when absent (hasLegacy: false), empty -> undefined
  assert.deepEqual(
    projectScopeUpdates(
      { enabled: ['team:P1'], legacy: [], disabled: [], hasLegacy: false },
      { enabled: [], legacy: [], disabled: [] },
      { repoName: 'team', addRepo: false, prevRepos: [repoEntry], hasRepos: true },
    ),
    [
      { key: 'projectEnabled', value: undefined },
      { key: 'projectRepositories', value: undefined },
    ],
  );

  // Legacy cleared to undefined when present
  assert.deepEqual(
    projectScopeUpdates(
      { enabled: [], legacy: ['team:P1'], disabled: [], hasLegacy: true },
      { enabled: [], legacy: [], disabled: ['team:P1'] },
      { repoName: 'team', addRepo: false, prevRepos: [repoEntry], hasRepos: true },
    ),
    [
      { key: 'projectPlugins', value: undefined },
      { key: 'projectDisabled', value: ['team:P1'] },
      { key: 'projectRepositories', value: undefined },
    ],
  );

  // addRepo adds repoEntry when enabling
  assert.deepEqual(
    projectScopeUpdates(
      { enabled: [], legacy: [], disabled: [], hasLegacy: false },
      { enabled: ['team:P1'], legacy: [], disabled: [] },
      { repoName: 'team', addRepo: true, repoEntry, prevRepos: undefined, hasRepos: false },
    ),
    [
      { key: 'projectEnabled', value: ['team:P1'] },
      { key: 'projectRepositories', value: [repoEntry] },
    ],
  );

  // projectRepositories untouched when only disabled changes
  assert.deepEqual(
    projectScopeUpdates(
      { enabled: [], legacy: [], disabled: [], hasLegacy: false },
      { enabled: [], legacy: [], disabled: ['team:P1'] },
      { repoName: 'team', addRepo: false, prevRepos: [repoEntry], hasRepos: true },
    ),
    [{ key: 'projectDisabled', value: ['team:P1'] }],
  );
});

test('clearEnabledOverride clears conflicting enables without expanding whole-plugin enables', () => {
  // Whole plugin clears plugin, children, hooks from enabled and legacy
  assert.deepEqual(
    clearEnabledOverride(catalog, { enabled: ['P1', S1, 'P1/hooks', 'P2'], legacy: [R1, 'P1'], disabled: ['P2'] }, 'P1'),
    { enabled: ['P2'], legacy: [], disabled: ['P2'] },
  );
  // Single child removes only that child, keeping whole-plugin enable intact
  assert.deepEqual(clearEnabledOverride(catalog, { enabled: ['P1'], legacy: [S1], disabled: [] }, S1), {
    enabled: ['P1'],
    legacy: [],
    disabled: [],
  });
  // Unknown id removed directly
  assert.deepEqual(clearEnabledOverride(catalog, { enabled: ['ghost'], legacy: ['ghost'], disabled: [] }, 'ghost'), {
    enabled: [],
    legacy: [],
    disabled: [],
  });
});

test('isDisabledByProject detects items and plugins blocked by projectDisabled', () => {
  const effWhole = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [], disabled: ['P1'] });
  assert.equal(isDisabledByProject(catalog, effWhole, 'P1'), true);
  assert.equal(isDisabledByProject(catalog, effWhole, S1), true);
  assert.equal(isDisabledByProject(catalog, effWhole, 'P2'), false);
  assert.equal(isDisabledByProject(catalog, effWhole, 'ghost'), false);

  // Whole-plugin disable + single-item enable: enabled item is not blocked, sibling and whole plugin are
  const effPartial = effective(catalog, { enabled: ['P1'], excluded: [] }, { enabled: [S1], disabled: ['P1'] });
  assert.equal(isDisabledByProject(catalog, effPartial, S1), false);
  assert.equal(isDisabledByProject(catalog, effPartial, S2), true);
  assert.equal(isDisabledByProject(catalog, effPartial, 'P1'), true);

  // Global exclusion without project disable is not blocked by project
  const effGlobal = effective(catalog, { enabled: ['P1'], excluded: [S1] }, { enabled: [], disabled: [] });
  assert.equal(isDisabledByProject(catalog, effGlobal, S1), false);
  assert.equal(isDisabledByProject(catalog, effGlobal, 'P1'), false);

  // Leaf plugin
  const effLeaf = effective(catalog, { enabled: ['P3'], excluded: [] }, { enabled: [], disabled: ['P3'] });
  assert.equal(isDisabledByProject(catalog, effLeaf, 'P3'), true);
});

test('P2.1: preserveBranchAliases keeps raw global aliases for project-branch repos when toggling other items', () => {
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
  assert.deepEqual(preserveBranchAliases(featCatalog, rawUser, afterToggleOther), {
    enabled: ['team:old', 'team:other'],
    excluded: ['team:old/skills/b'],
  });

  // Explicitly unticking `team:new` removes `team:old`
  const afterUntickNew = toggle(featCatalog, resolvedUser, 'team:new', false);
  assert.deepEqual(preserveBranchAliases(featCatalog, rawUser, afterUntickNew), {
    enabled: [],
    excluded: [],
  });

  // If the raw list already holds both `team:old` and `team:new`, `team:new` is not dropped
  const bothRaw = { enabled: ['team:old', 'team:new'], excluded: [] };
  assert.deepEqual(preserveBranchAliases(featCatalog, bothRaw, { enabled: ['team:new', 'team:other'], excluded: [] }), {
    enabled: ['team:new', 'team:other'],
    excluded: [],
  });
});
