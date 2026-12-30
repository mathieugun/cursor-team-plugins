'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readCatalog } = require('../lib/catalog');
const { NAME_RULE } = require('../lib/authoring');
const { mergeCatalogs } = require('../lib/repos');
const {
  parsePresets,
  presetChanges,
  presetOfSelection,
  renamePresetIds,
  editableMarketplace,
  savePreset,
  removePreset,
} = require('../lib/presets');
const { FIXTURE, SAMPLE_PRESETS } = require('../scripts/make-test-repo');
const { parseJsonc } = require('../lib/checks');

const fixture = readCatalog(FIXTURE);
const merged = (name = 'team-test', key = 'k1', catalog = fixture) => mergeCatalogs([{ desc: { name, key }, catalog }]);
const twoRepos = () =>
  mergeCatalogs([
    { desc: { name: 'team-test', key: 'k1' }, catalog: fixture },
    { desc: { name: 'team-two', key: 'k2' }, catalog: fixture },
  ]);
const REVIEW_ITEMS = [
  'team-test:review/skills/code-review',
  'team-test:review/skills/security-check',
  'team-test:review/rules/style.mdc',
  'team-test:review/commands/review-pr.md',
  'team-test:review/agents/reviewer.md',
  'team-test:review/mcp/lint',
  'team-test:review/mcp/tickets',
];

test('parsePresets: absent and not an object', () => {
  assert.deepEqual(parsePresets(undefined, fixture.plugins), { presets: [], problems: [] });
  for (const raw of [[], 'x', 3, null]) {
    assert.deepEqual(parsePresets(raw, fixture.plugins), {
      presets: [],
      problems: ['marketplace.json: "teamPresets" is not an object'],
    });
  }
});

test('parsePresets reads the sample presets of the fixture', () => {
  const r = parsePresets(SAMPLE_PRESETS, fixture.plugins);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.presets, [
    { name: 'reviewer', description: 'Code review helpers', enable: ['review'] },
    { name: 'writer', description: 'Documentation', enable: ['docs', 'review/skills/code-review'] },
  ]);
});

test('parsePresets skips an invalid name and a malformed preset', () => {
  const run = (raw) => parsePresets(raw, fixture.plugins);
  assert.deepEqual(run({ Bad_Name: { enable: ['review'] } }), {
    presets: [],
    problems: [`marketplace.json: preset "Bad_Name": invalid name. ${NAME_RULE}`],
  });
  assert.deepEqual(run({ a: 3 }), { presets: [], problems: ['marketplace.json: preset "a" is not an object'] });
  const notList = 'marketplace.json: preset "a": "enable" is not a list of strings';
  for (const a of [{ enable: 'review' }, {}, { enable: [1] }]) {
    assert.deepEqual(run({ a }), { presets: [], problems: [notList] });
  }
});

test('parsePresets keeps the valid presets beside the skipped ones', () => {
  const r = parsePresets(
    { Bad_Name: { enable: ['review'] }, bad: 3, ok: { enable: ['docs'] }, list: { enable: 'docs' } },
    fixture.plugins,
  );
  assert.deepEqual(r.presets, [{ name: 'ok', description: '', enable: ['docs'] }]);
  assert.deepEqual(r.problems, [
    `marketplace.json: preset "Bad_Name": invalid name. ${NAME_RULE}`,
    'marketplace.json: preset "bad" is not an object',
    'marketplace.json: preset "list": "enable" is not a list of strings',
  ]);
});

test('parsePresets keeps a preset with a bad description, drops unknown ids and duplicates', () => {
  const run = (raw) => parsePresets(raw, fixture.plugins);
  assert.deepEqual(run({ a: { description: 5, enable: ['review'] } }), {
    presets: [{ name: 'a', description: '', enable: ['review'] }],
    problems: ['marketplace.json: preset "a": "description" is not a string'],
  });
  assert.deepEqual(run({ a: { enable: [' docs ', 'docs', 'api', 'review/mcp/lint'] } }), {
    presets: [{ name: 'a', description: '', enable: ['docs', 'review/mcp/lint'] }],
    problems: ['marketplace.json: preset "a": no plugin or item "api" in this repository'],
  });
  assert.deepEqual(run({ a: { description: '  Hi ', enable: [] } }).presets, [
    { name: 'a', description: 'Hi', enable: [] },
  ]);
});

test('parsePresets keeps the key order of the file', () => {
  const r = parsePresets({ writer: { enable: ['docs'] }, reviewer: { enable: ['review'] } }, fixture.plugins);
  assert.deepEqual(
    r.presets.map((p) => p.name),
    ['writer', 'reviewer'],
  );
});

test('presetChanges ticks a plugin of an empty selection', () => {
  const r = presetChanges(merged(), { enabled: [], excluded: [] }, ['team-test:review']);
  assert.deepEqual(r.user, { enabled: ['team-test:review'], excluded: [] });
  assert.deepEqual(
    r.items.map((c) => c.id),
    REVIEW_ITEMS,
  );
  assert.deepEqual(
    r.plugins.map((p) => p.name),
    ['team-test:review'],
  );
});

test('presetChanges ticks a plugin fully: its own exclusions are cleared', () => {
  const user = { enabled: ['team-test:review'], excluded: ['team-test:review/skills/security-check'] };
  const r = presetChanges(merged(), user, ['team-test:review']);
  assert.deepEqual(r.user, { enabled: ['team-test:review'], excluded: [] });
  assert.deepEqual(
    r.items.map((c) => c.id),
    ['team-test:review/skills/security-check'],
  );
  assert.deepEqual(r.plugins, []);
});

test('presetChanges ticks an excluded item again and keeps the plugin enabled', () => {
  const user = { enabled: ['team-test:review'], excluded: ['team-test:review/skills/code-review'] };
  const r = presetChanges(merged(), user, ['team-test:review/skills/code-review']);
  assert.deepEqual(r.user, { enabled: ['team-test:review'], excluded: [] });
  assert.deepEqual(
    r.items.map((c) => c.id),
    ['team-test:review/skills/code-review'],
  );
});

test('presetChanges leaves the other exclusions alone', () => {
  const user = {
    enabled: ['team-test:review'],
    excluded: ['team-test:review/rules/style.mdc', 'team-test:review/skills/security-check'],
  };
  const r = presetChanges(merged(), user, ['team-test:review/skills/security-check']);
  assert.deepEqual(r.user.excluded, ['team-test:review/rules/style.mdc']);
});

test('presetChanges: everything already ticked changes nothing', () => {
  const user = { enabled: ['team-test:review'], excluded: [] };
  const r = presetChanges(merged(), user, ['team-test:review', 'team-test:review/skills/code-review']);
  assert.deepEqual(r.user, user);
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.plugins, []);
});

test('a project exclusion can block some or all of a team preset, even when it names a whole plugin', () => {
  const catalog = merged();
  const name = 'team-test:review';
  const skill = name + '/skills/code-review';
  const project = { enabled: [], disabled: [skill] };
  const partial = presetChanges(catalog, {}, [name], project);
  assert.deepEqual(partial.project, { enabled: [name], disabled: [skill] });
  assert.ok(partial.items.length && !partial.items.some((item) => item.id === skill));
  assert.equal(partial.blocked, true);
  const none = presetChanges(catalog, {}, [name], partial.project);
  assert.deepEqual(none.items, []);
  assert.equal(none.blocked, true);
  const off = presetChanges(catalog, {}, [skill], { enabled: [], disabled: [name] });
  assert.equal(off.blocked, true);
  assert.deepEqual(off.items, []);
});

test('a plugin already on but for project exclusions is not added to the project', () => {
  const catalog = merged();
  const [name, docs] = ['team-test:review', 'team-test:docs'];
  const skill = name + '/skills/code-review';
  const project = { enabled: [], disabled: [skill] };
  const apply = (user) => presetChanges(catalog, user, [name, docs], project);
  const r = apply({ enabled: [name], excluded: [] });
  assert.deepEqual(r.project, { enabled: [docs], disabled: [skill] });
  assert.equal(r.blocked, true);
  // an item off for another reason comes on, so the plugin is added
  const more = apply({ enabled: [name], excluded: [name + '/skills/security-check'] });
  assert.deepEqual(more.project.enabled, [docs, name]);
  assert.ok(more.items.some((item) => item.id === name + '/skills/security-check'));
});

test('a plugin with no items is added while it is off', () => {
  const catalog = { plugins: [{ name: 'p', children: [] }] };
  assert.deepEqual(presetChanges(catalog, {}, ['p']).project.enabled, ['p']);
  assert.deepEqual(presetChanges(catalog, { enabled: ['p'] }, ['p']).project.enabled, []);
});

test('presetChanges skips an unknown id', () => {
  const user = { enabled: [], excluded: [] };
  const r = presetChanges(merged(), user, ['team-test:api']);
  assert.deepEqual(r.user, user);
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.plugins, []);
});

test('presetChanges never unticks', () => {
  const user = { enabled: ['team-test:docs'], excluded: [] };
  const r = presetChanges(merged(), user, ['team-test:review/skills/code-review']);
  assert.ok(r.user.enabled.includes('team-test:docs'));
  assert.ok(r.user.enabled.includes('team-test:review/skills/code-review'));
  assert.deepEqual(
    r.items.map((c) => c.id),
    ['team-test:review/skills/code-review'],
  );
});

test('presetChanges lists a plugin without children in plugins', () => {
  const catalog = { plugins: [{ name: 'r:bare', pluginName: 'bare', repoKey: 'k', children: [] }] };
  const r = presetChanges(catalog, { enabled: [], excluded: [] }, ['r:bare']);
  assert.deepEqual(r.user.enabled, ['r:bare']);
  assert.deepEqual(r.items, []);
  assert.deepEqual(
    r.plugins.map((p) => p.name),
    ['r:bare'],
  );
});

test('presetOfSelection keeps individually enabled items even if they cover the whole plugin', () => {
  const catalog = merged();
  const user = { enabled: ['team-test:review'], excluded: [] };
  const project = { enabled: ['team-test:docs/skills/write-readme'], disabled: [] };
  const repo = { name: 'team-test', key: 'k1' };
  assert.deepEqual(presetOfSelection(catalog, user, project, repo), {
    ids: ['review', 'docs/skills/write-readme'], unavailable: [], excluded: [],
  });
});

test('presetOfSelection saves the selected items of a partial whole plugin and shows the exclusions', () => {
  const catalog = merged();
  const user = { enabled: ['team-test:review'], excluded: ['team-test:review/skills/security-check'] };
  const project = { enabled: [], disabled: ['team-test:review/mcp/tickets'] };
  const repo = { name: 'team-test', key: 'k1' };
  assert.deepEqual(presetOfSelection(catalog, user, project, repo), {
    ids: REVIEW_ITEMS.filter((id) => !user.excluded.includes(id) && !project.disabled.includes(id))
      .map((id) => id.slice('team-test:'.length)),
    unavailable: [],
    excluded: ['review/mcp/tickets', 'review/skills/security-check'],
  });
});

test('presetOfSelection saves the name of an active plugin without items, also when an old exclusion is left', () => {
  const catalog = { plugins: [{ name: 'r:tool', pluginName: 'tool', repoKey: 'k', children: [], customPaths: ['mcpServers'] }] };
  const repo = { name: 'r', key: 'k' };
  const none = { enabled: [], disabled: [] };
  assert.deepEqual(presetOfSelection(catalog, { enabled: ['r:tool'], excluded: ['r:tool/hooks'] }, none, repo), {
    ids: ['tool'], unavailable: ['tool/hooks'], excluded: [],
  });
  assert.deepEqual(presetOfSelection(catalog, { enabled: ['r:tool'], excluded: [] }, { enabled: [], disabled: ['r:tool'] }, repo).ids, []);
});

test('presetOfSelection limits entries and omissions to the target repository', () => {
  const catalog = twoRepos();
  const user = { enabled: ['team-test:docs', 'team-two:review', 'team-test:appears-on-another-branch'], excluded: [] };
  const project = { enabled: ['team-test:docs/skills/a-missing-skill'], disabled: ['team-test:docs/hooks', 'team-two:docs'] };
  assert.deepEqual(presetOfSelection(catalog, user, project, { name: 'team-test', key: 'k1' }), {
    ids: ['docs/skills/write-readme'],
    unavailable: ['appears-on-another-branch', 'docs/hooks', 'docs/skills/a-missing-skill'],
    excluded: [],
  });
  assert.deepEqual(presetOfSelection(catalog, user, project, { name: 'team-two', key: 'k2' }), {
    ids: ['review'], unavailable: [], excluded: ['docs'],
  });
});

test('renamePresetIds follows a plugin and its items, not a plugin that starts the same', () => {
  const raw = {
    b: { enable: ['review', 'review/skills/code-review', 'reviewer/x', 'docs'], description: 'D' },
    a: { enable: ['docs'] },
  };
  const out = renamePresetIds(raw, 'review', 'critique');
  assert.deepEqual(out.b, {
    enable: ['critique', 'critique/skills/code-review', 'reviewer/x', 'docs'],
    description: 'D',
  });
  assert.deepEqual(out.a, { enable: ['docs'] });
  assert.deepEqual(Object.keys(out), ['b', 'a']);
  assert.equal(raw.b.enable[0], 'review');
});

test('renamePresetIds renames one item exactly, drops duplicates, keeps malformed values', () => {
  const out = renamePresetIds(
    { p: { enable: ['docs/skills/write-readme', 'docs'] }, q: { enable: ['docs/skills/readme', 'docs/skills/write-readme'] } },
    'docs/skills/write-readme',
    'docs/skills/readme',
  );
  assert.deepEqual(out.p.enable, ['docs/skills/readme', 'docs']);
  assert.deepEqual(out.q.enable, ['docs/skills/readme']);
  const odd = { a: 3, b: { enable: 'x' }, c: { enable: [1, 'docs'] } };
  assert.deepEqual(renamePresetIds(odd, 'docs', 'api'), { a: 3, b: { enable: 'x' }, c: { enable: [1, 'api'] } });
  for (const raw of [[], 'x', 3, null]) {
    assert.equal(renamePresetIds(raw, 'a', 'b'), raw);
  }
});

test('editableMarketplace', () => {
  assert.deepEqual(editableMarketplace(null), { obj: {} });
  assert.deepEqual(editableMarketplace('{"name":"x"}'), { obj: { name: 'x' } });
  assert.deepEqual(editableMarketplace('\uFEFF{"name":"x"}'), { obj: { name: 'x' } });
  assert.equal(
    editableMarketplace('{\n<<<<<<< HEAD\n"a": 1\n=======\n"a": 2\n>>>>>>> x\n}').error,
    'marketplace.json has conflict markers from a merge: resolve them first.',
  );
  assert.equal(
    editableMarketplace('{ "a": \n<<<<<<< HEAD\n=======\n>>>>>>> x\n').error,
    'marketplace.json has conflict markers from a merge: resolve them first.',
  );
  assert.match(editableMarketplace('{ nope').error, /^marketplace\.json is not valid JSON \(.+\): fix it first\.$/);
  assert.equal(editableMarketplace('[]').error, 'marketplace.json is not a JSON object: fix it first.');
  assert.equal(
    editableMarketplace('{"teamPresets": []}').error,
    'marketplace.json: "teamPresets" is not an object: fix it first.',
  );
});

test('savePreset writes a new file, adds the key, or replaces a preset in place', () => {
  assert.equal(
    savePreset(null, 'a', { enable: ['review'] }),
    '{\n  "teamPresets": {\n    "a": {\n      "enable": [\n        "review"\n      ]\n    }\n  }\n}\n',
  );
  const plain = '{\n  "name": "t",\n  "plugins": []\n}\n';
  const added = savePreset(plain, 'a', { description: 'D', enable: ['review'] });
  assert.ok(added.startsWith('{\n  "name": "t",\n  "plugins": [],\n  "teamPresets": {'), added);
  assert.deepEqual(parseJsonc(added).teamPresets, { a: { description: 'D', enable: ['review'] } });

  const sample = `${JSON.stringify({ name: 't', teamPresets: SAMPLE_PRESETS }, null, 2)}\n`;
  const out = savePreset(sample, 'writer', { enable: ['docs'] });
  const parsed = parseJsonc(out);
  assert.deepEqual(Object.keys(parsed.teamPresets), ['reviewer', 'writer']);
  assert.deepEqual(parsed.teamPresets.writer, { enable: ['docs'] });
  assert.ok(!('description' in parsed.teamPresets.writer));
  const reviewerText = JSON.stringify(SAMPLE_PRESETS.reviewer, null, 2).replace(/\n/g, '\n    ');
  assert.ok(out.includes(`"reviewer": ${reviewerText}`));
  const appended = savePreset(sample, 'mine', { enable: ['docs'] });
  assert.deepEqual(Object.keys(parseJsonc(appended).teamPresets), ['reviewer', 'writer', 'mine']);
});

test('savePreset fills an empty teamPresets', () => {
  const out = savePreset('{\n  "name": "t",\n  "teamPresets": {}\n}\n', 'a', { enable: ['review'] });
  assert.equal(
    out,
    '{\n  "name": "t",\n  "teamPresets": {\n    "a": {\n      "enable": [\n        "review"\n      ]\n    }\n  }\n}\n',
  );
});

test('savePreset keeps CRLF', () => {
  const text = '{\r\n  "name": "t"\r\n}\r\n';
  const out = savePreset(text, 'a', { enable: ['review'] });
  assert.ok(!/(^|[^\r])\n/.test(out));
  assert.deepEqual(parseJsonc(out).teamPresets, { a: { enable: ['review'] } });
  const again = savePreset(out, 'a', { enable: ['docs'] });
  assert.ok(!/(^|[^\r])\n/.test(again));
  assert.deepEqual(parseJsonc(again).teamPresets, { a: { enable: ['docs'] } });
});

test('removePreset removes one preset, and the key with the last one', () => {
  const sample = `${JSON.stringify({ name: 't', teamPresets: SAMPLE_PRESETS }, null, 2)}\n`;
  const one = removePreset(sample, 'writer');
  assert.deepEqual(parseJsonc(one), { name: 't', teamPresets: { reviewer: SAMPLE_PRESETS.reviewer } });
  const none = removePreset(one, 'reviewer');
  assert.deepEqual(parseJsonc(none), { name: 't' });
  assert.ok(!none.includes('teamPresets'));
});

test('renamePresetIds normalizes surrounding spaces and deduplicates after normalization', () => {
  const out = renamePresetIds(
    {
      trimmed: { enable: [' review ', ' review/skills/code-review ', ' docs '] },
      dupes: { enable: [' review ', 'review', 'reviewed'] },
    },
    'review',
    'reviewed',
  );
  assert.deepEqual(out.trimmed.enable, ['reviewed', 'reviewed/skills/code-review', ' docs ']);
  assert.deepEqual(out.dupes.enable, ['reviewed']);
});

test('presetOfSelection and renamePresetIds respect slash-named plugins and shared prefixes', () => {
  const cat = {
    plugins: [
      {
        name: 'team:@org', pluginName: '@org', repoKey: 'k1',
        children: [{ id: 'team:@org/skills/core', kind: 'skill', name: 'core' }],
      },
      {
        name: 'team:@org/review', pluginName: '@org/review', repoKey: 'k1',
        children: [
          { id: 'team:@org/review/skills/a', kind: 'skill', name: 'a' },
          { id: 'team:@org/review/mcp/lint', kind: 'mcp', name: 'lint' },
        ],
      },
    ],
  };
  const repo = { name: 'team', key: 'k1' };
  const user = { enabled: ['team:@org', 'team:@org/review'], excluded: [] };
  const project = { enabled: [], disabled: ['team:@org/review/mcp/lint'] };
  assert.deepEqual(presetOfSelection(cat, user, project, repo), {
    ids: ['@org', '@org/review/skills/a'],
    unavailable: [],
    excluded: ['@org/review/mcp/lint'],
  });
  // renaming @org must not rewrite a separate @org/review plugin or its items
  const raw = { p: { enable: ['@org', '@org/skills/core', '@org/review', '@org/review/skills/a'] } };
  assert.deepEqual(renamePresetIds(raw, '@org', '@acme').p.enable, [
    '@acme', '@acme/skills/core', '@org/review', '@org/review/skills/a',
  ]);
});
