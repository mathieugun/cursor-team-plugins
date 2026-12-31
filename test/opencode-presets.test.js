'use strict';

// Personal presets and team starting points in OpenCode (request 100): the server part.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { writeFile } = require('./helpers');
const {
  PROJECT, RULE, ruleText, makeBase, makeManager, choose, choicesOf, writeDefault, loadAll, idsOf,
  actOnPreset,
} = require('./opencode-helpers');
const personal = require('../lib/personal');
const repos = require('../lib/repos');
const { noteReadError } = require('../lib/strictRead');
const { textHash, serverHash, recordText } = require('../lib/openCode');
const effective = require('../opencode/effective');
const pathsLib = require('../opencode/paths');
const rpcLib = require('../opencode/rpc');
const setupLib = require('../lib/setup');

const A = PROJECT;
const B = pathsLib.projectKey(path.resolve('/another-project'));
const C = pathsLib.projectKey(path.resolve('/a-third-project'));

const REVIEW = 'team-test:review';
const DOCS = 'team-test:docs';
const CODE_REVIEW = `${REVIEW}/skills/code-review`;
const SECURITY = `${REVIEW}/skills/security-check`;
const COMMAND = `${REVIEW}/commands/review-pr.md`;
const ALWAYS = `${REVIEW}/rules/always.mdc`;
const GLOB = `${REVIEW}/rules/glob.mdc`;
const STYLE = `${REVIEW}/rules/style.mdc`;
const HOOKS = `${REVIEW}/hooks`;
const AGENT = `${REVIEW}/opencode/agents/reviewer.md`;
const LINT = `${REVIEW}/opencode/mcp/lint`;
const TICKETS = `${REVIEW}/mcp/tickets`;
const README = `${DOCS}/skills/write-readme`;
const USABLE = [ALWAYS, AGENT, COMMAND, CODE_REVIEW, SECURITY, LINT].sort();
const UNUSABLE = [GLOB, STYLE, HOOKS, TICKETS].sort();

const LIST = '.cursor-plugin/marketplace.json';
const listText = (teamPresets) => JSON.stringify({
  name: 'team-test',
  plugins: [{ name: 'review', source: './review' }, { name: 'docs', source: './docs' }],
  teamPresets,
});
const PRESETS = {
  backend: { description: 'Server work', enable: ['review'] },
  odd: { enable: ['review/rules/glob.mdc', 'review/skills/code-review', 'review/hooks', 'docs'] },
};
const agentText = (body = 'Review it.') =>
  `---\nname: reviewer\nmode: subagent\npermissions:\n  - { action: edit, resource: "*", effect: deny }\n` +
  `  - { action: edit, resource: "docs/*", effect: allow }\n  - { action: shell, resource: "*", effect: ask }\n---\n${body}\n`;
const lint = (command = 'a.js') => ({ type: 'local', command: ['node', command, '--token=SECRET-ARG'], environment: { KEY: 'SECRET-ENV' } });
const cursorFile = (rel) => fs.readFileSync(path.join(__dirname, 'fixtures/team-repo/review', rel), 'utf8');
const MIXED = {
  [LIST]: listText(PRESETS),
  [RULE]: ruleText(true, 'Be kind.'),
  'review/rules/glob.mdc': '---\nglobs: "*.js"\nalwaysApply: false\n---\nx\n',
  'review/hooks/hooks.json': JSON.stringify({ version: 1, hooks: { stop: [{ command: './scripts/check.sh' }] } }),
  'review/opencode/agents/reviewer.md': agentText(),
  'review/opencode/mcp.json': JSON.stringify({ servers: { lint: lint() } }),
  'review/opencode/converted.json': recordText({
    agents: { 'reviewer.md': { source: textHash(cursorFile('agents/reviewer.md')), written: textHash(agentText()) } },
    servers: { lint: { source: serverHash(JSON.parse(cursorFile('mcp.json')).mcpServers.lint), written: serverHash(lint()) } },
  }),
};

// The mixed repository, with nothing ticked anywhere.
async function mixed(t) {
  const m = await makeManager(t, MIXED);
  choose(m.options.dataDir, {});
  await m.mgr.rebuildAndPublish();
  return m;
}

const setupFile = (m) => path.join(m.options.dataDir, 'setup.json');
const dataOf = (m) => setupLib.readSetup(setupFile(m));
const presetNamed = (m, name) => dataOf(m).presets.find((p) => p.name === name);
const change = (m, fn) => {
  const data = dataOf(m);
  fn(data);
  fs.writeFileSync(setupFile(m), JSON.stringify(data));
};
const addPreset = (m, id, value, name = id) => change(m, (data) => data.presets.push({ id, name, enabled: [], excluded: [], ...value }));
const chooses = (m, key, presetId) => change(m, (data) => {
  data.projects[key] = { enabled: [], excluded: [], ...data.projects[key], presetId };
});
const view = async (mgr, action, project = null) => (await mgr.previewPreset({ project, action })).view;
const lines = (shown, title) => shown.sections.find((s) => s.title === title)?.items || [];
const teamOf = (m, name) => ({ repoKey: m.key, name });
const copyOf = (m, name, more) => ({ type: 'copy', team: teamOf(m, 'backend'), name, follow: false, use: false, ...more });
// What a refusal leaves: the setup, the publication and the record of accepted versions, byte for byte.
const onDisk = (m) => ['setup.json', 'resolved.json', ...fs.readdirSync(path.join(m.options.dataDir, 'accepted')).map((f) => `accepted/${f}`)]
  .map((file) => [file, fs.existsSync(path.join(m.options.dataDir, file)) && fs.readFileSync(path.join(m.options.dataDir, file), 'utf8')]);
const selectedIn = async (m, key) => (await m.mgr.getState({ project: key })).plugins
  .flatMap((p) => [...p.items, ...p.unsupported]).filter((i) => i.selected).map((i) => i.id).sort();
const pausedIn = async (m, key) => {
  const state = await m.mgr.getState({ project: key });
  return [...state.pausedScripts.map((s) => s.id), ...state.plugins.flatMap((p) => [...p.items, ...p.unsupported]).filter((i) => i.paused).map((i) => i.id)].sort();
};
const editorOf = (m, id) => m.mgr.getPreset(id ? { id } : {});
const boxes = (editor) => Object.fromEntries(editor.plugins.flatMap((p) => [
  [`follow ${p.id}`, p.follow], ...[...p.items, ...p.unused].filter((i) => i.on !== undefined).map((i) => [i.id, i.on]),
]));
const tick = (id, on = true, choice = 'item') => ({ choice, id, on });
const editAction = async (m, id, changes) => ({ type: 'edit', id, changes, version: (await editorOf(m, id)).version });

test('getState counts what OpenCode loads in my presets and the team\'s, and says who chose each', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'back', { enabled: [REVIEW, 'team-test:gone'], excluded: ['team-test:lost'] }, 'Backend');
  chooses(m, A, 'back');
  chooses(m, B, 'back');
  const { presets } = await m.mgr.getState({ settings: true });
  assert.deepEqual(presets.mine, [
    { id: 'default', name: 'Default', isDefault: true, projects: 0, items: 0, unused: 0, unavailable: 0, cost: '' },
    { id: 'back', name: 'Backend', isDefault: false, projects: 2, items: USABLE.length, unused: UNUSABLE.length, unavailable: 2, cost: '~90 tokens' },
  ]);
  assert.deepEqual(presets.team, [
    { repoKey: m.key, repoName: 'team-test', name: 'backend', description: 'Server work', items: 6, unused: 4, cost: '~90 tokens' },
    { repoKey: m.key, repoName: 'team-test', name: 'odd', description: '', items: 2, unused: 2, cost: '~81 tokens' },
  ]);
});

test('a team preset shows its usable items, the others with their reason, and taken names of the project', async (t) => {
  const m = await mixed(t);
  const shown = await m.mgr.getPreset({ team: teamOf(m, 'backend') });
  assert.deepEqual([shown.name, shown.description, shown.whole, shown.local], ['backend', 'Server work', [REVIEW], null]);
  assert.deepEqual(shown.items.map((i) => i.id).sort(), USABLE);
  assert.deepEqual(shown.unused.map((i) => i.id).sort(), UNUSABLE);
  assert.ok(shown.unused.every((i) => i.reason));
  const projectDir = path.join(m.root, 'project');
  writeFile(projectDir, '.opencode/skills/code-review/SKILL.md', '---\nname: code-review\ndescription: mine\n---\nx\n');
  const here = await m.mgr.getPreset({ team: teamOf(m, 'backend'), project: A, context: { projectDir } });
  assert.ok(here.items.find((i) => i.id === CODE_REVIEW).collision);
  const used = await m.mgr.previewPreset({ project: A, context: { projectDir }, action: copyOf(m, 'Mine', { use: true }) });
  assert.match(lines(used.view, 'Name already used in this project').join(), /code-review/);
  assert.doesNotMatch(lines(used.view, 'Turns on').join(), /code-review/);
  assert.equal(lines(used.view, 'Not used in OpenCode').length, UNUSABLE.length, 'also when the copy is used at once');
  await assert.rejects(m.mgr.getPreset({ team: teamOf(m, 'none') }), { code: 'not_found' });
});

test('a finite copy takes the usable items shown and no later one; a following copy takes later ones', async (t) => {
  const m = await mixed(t);
  const shown = await view(m.mgr, copyOf(m, 'Today'));
  assert.deepEqual([shown.follow, shown.confirm], [{ plugins: [REVIEW] }, 'Save']);
  assert.equal(lines(shown, 'Saves').length, USABLE.length);
  assert.equal(lines(shown, 'Not used in OpenCode').length, UNUSABLE.length);
  await actOnPreset(m.mgr, copyOf(m, 'Today'));
  await actOnPreset(m.mgr, copyOf(m, 'Following', { follow: true }));
  assert.deepEqual([...presetNamed(m, 'Today').enabled].sort(), USABLE);
  assert.deepEqual(presetNamed(m, 'Following').enabled, [REVIEW]);
  assert.deepEqual(choicesOf(m.options.dataDir, A), { enabled: [], excluded: [] }, 'copying activates nothing');

  m.push({ 'review/skills/new/SKILL.md': '---\nname: new\ndescription: d\n---\nx\n', [LIST]: listText({ backend: { enable: ['docs'] } }) });
  await m.mgr.syncNow();
  assert.deepEqual([...presetNamed(m, 'Today').enabled].sort(), USABLE, 'the team\'s list changed, the copy did not');
  chooses(m, A, presetNamed(m, 'Today').id);
  chooses(m, B, presetNamed(m, 'Following').id);
  assert.ok(!(await selectedIn(m, A)).includes(`${REVIEW}/skills/new`));
  assert.ok((await selectedIn(m, B)).includes(`${REVIEW}/skills/new`));
});

test('a team copy never has an unusable item, also when it follows', async (t) => {
  const m = await mixed(t);
  for (const follow of [false, true]) {
    const name = `Odd ${follow}`;
    await actOnPreset(m.mgr, { type: 'copy', team: teamOf(m, 'odd'), name, follow, use: false });
    assert.deepEqual(presetNamed(m, name).enabled.filter((id) => UNUSABLE.includes(id)), [], name);
    assert.ok(presetNamed(m, name).enabled.includes(CODE_REVIEW));
  }
});

test('a save of my setup keeps an unusable item ticked by itself, not those of a whole plugin', async (t) => {
  const m = await mixed(t);
  choose(m.options.dataDir, { enabled: [REVIEW, GLOB, README] });
  await actOnPreset(m.mgr, { type: 'save', name: 'Now', follow: false }, A);
  assert.deepEqual([...presetNamed(m, 'Now').enabled].sort(), [...USABLE, GLOB, README].sort());
  assert.equal(dataOf(m).projects[A].presetId, undefined, 'the project stays on its preset');
  assert.deepEqual(choicesOf(m.options.dataDir, A).enabled.sort(), [REVIEW, GLOB, README].sort());
});

test('a save of a setup can follow its whole plugins and keep the exclusions', async (t) => {
  const m = await mixed(t);
  choose(m.options.dataDir, { enabled: [REVIEW], excluded: [LINT] });
  assert.deepEqual((await view(m.mgr, { type: 'save', name: 'Now', follow: false }, A)).follow, { plugins: [REVIEW] });
  await actOnPreset(m.mgr, { type: 'save', name: 'Now', follow: true }, A);
  assert.deepEqual([presetNamed(m, 'Now').enabled, presetNamed(m, 'Now').excluded], [[REVIEW], [LINT]]);
});

test('the editor has no box for an unusable item that the preset does not name, and writes no exclusion for it', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'p', { enabled: [REVIEW] });
  const editor = await editorOf(m, 'p');
  const review = editor.plugins.find((p) => p.id === REVIEW);
  assert.deepEqual(review.items.map((i) => i.id).sort(), USABLE);
  assert.deepEqual(review.unused.map((i) => [i.id, i.on]).sort(), UNUSABLE.map((id) => [id, undefined]));
  const save = async (changes) => actOnPreset(m.mgr, await editAction(m, 'p', changes));
  await save([]);
  assert.deepEqual([presetNamed(m, 'p').enabled, presetNamed(m, 'p').excluded], [[REVIEW], []], 'follow on');
  await save([tick(REVIEW, false, 'follow')]);
  assert.deepEqual([[...presetNamed(m, 'p').enabled].sort(), presetNamed(m, 'p').excluded], [USABLE, []], 'turned off');
  await save([]);
  assert.deepEqual(presetNamed(m, 'p').excluded, [], 'off');
  await save([tick(REVIEW, true, 'follow')]);
  assert.deepEqual([presetNamed(m, 'p').enabled, presetNamed(m, 'p').excluded], [[REVIEW], []], 'turned on');
  await assert.rejects(save([tick(GLOB, true)]), { code: 'validation' });
});

test('an exclusion that is written stays; a named unusable item can be taken out', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'p', { enabled: [REVIEW, GLOB], excluded: [HOOKS] });
  assert.equal(boxes(await editorOf(m, 'p'))[GLOB], true);
  await actOnPreset(m.mgr, await editAction(m, 'p', [tick(GLOB, false)]));
  assert.deepEqual([presetNamed(m, 'p').enabled, presetNamed(m, 'p').excluded], [[REVIEW], [GLOB, HOOKS].sort()]);
});

test('ticking every item does not follow the plugin, and unavailable choices keep their spelling unless removed', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'p', { enabled: ['team-test:gone/skills/x'], excluded: ['team-test:lost'] });
  const editor = await editorOf(m, 'p');
  assert.deepEqual(editor.unavailable, [{ choice: 'enabled', id: 'team-test:gone/skills/x' }, { choice: 'excluded', id: 'team-test:lost' }]);
  await actOnPreset(m.mgr, await editAction(m, 'p', USABLE.map((id) => tick(id))));
  assert.deepEqual([...presetNamed(m, 'p').enabled].sort(), [...USABLE, 'team-test:gone/skills/x'].sort());
  assert.deepEqual(presetNamed(m, 'p').excluded, ['team-test:lost']);
  await actOnPreset(m.mgr, await editAction(m, 'p', [tick('team-test:gone/skills/x', false, 'enabled')]));
  assert.ok(!presetNamed(m, 'p').enabled.includes('team-test:gone/skills/x'));
});

test('without a row an item is not unticked, also with names with a slash and old names', () => {
  const plugin = (name, children) => ({ name, dir: `/x/${name}`, children: children.map((c) => ({ id: `${name}/${c}`, name: c, kind: c.split('/')[0] })) });
  const catalog = repos.mergeCatalogs([{
    desc: { name: 'team', key: 'team', kind: 'managed' },
    catalog: { plugins: [plugin('@org', ['skills/a', 'hooks']), plugin('@org/review', ['skills/b', 'hooks'])], renamed: { old: '@org' } },
  }]);
  const usable = (child) => child.kind !== 'hooks';
  const preset = { enabled: ['team:old', 'team:@org/review'], excluded: ['team:old/hooks'] };
  const rows = personal.editorRows(catalog, preset, { usable });
  assert.ok(!rows.some((row) => row.id.includes('hooks')));
  const picked = rows.filter((row) => row.picked && !(row.choice === 'follow' && row.id === 'team:@org/review'));
  assert.deepEqual(personal.editedSelection(catalog, preset, picked, { usable }), {
    enabled: ['team:@org/review/skills/b', 'team:old'], excluded: ['team:old/hooks'],
  });
});

test('a new item that arrives while the editor is open makes it stale, and nothing is written', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'p', { enabled: [REVIEW] });
  const action = await editAction(m, 'p', []);
  const creation = { type: 'create', name: 'New', version: (await editorOf(m)).version, changes: [tick(REVIEW, true, 'follow')] };
  const { token } = await m.mgr.previewPreset({ action });
  m.push({ 'review/skills/new/SKILL.md': '---\nname: new\ndescription: d\n---\nx\n' });
  await m.mgr.syncNow();
  const before = onDisk(m);
  await assert.rejects(m.mgr.savePreset({ action, token }), { code: 'stale' });
  await assert.rejects(m.mgr.previewPreset({ action }), { code: 'stale' });
  await assert.rejects(m.mgr.savePreset({ action: creation }), { code: 'stale' });
  assert.deepEqual(onDisk(m), before);
});

test('a new preset is made of what was ticked in the editor', async (t) => {
  const m = await mixed(t);
  const editor = await editorOf(m);
  const action = { type: 'create', name: '  Mine ', version: editor.version, changes: [tick(CODE_REVIEW), tick(DOCS, true, 'follow'), tick(README)] };
  const { presetId } = await m.mgr.savePreset({ action });
  assert.deepEqual(dataOf(m).presets.at(-1), { id: presetId, name: 'Mine', enabled: [DOCS, CODE_REVIEW].sort(), excluded: [] });
  await assert.rejects(m.mgr.savePreset({ action: { ...action, name: 'Mine' } }), { code: 'validation' });
  assert.deepEqual(dataOf(m).projects[A].presetId, undefined);
});

test('what changed since it was shown is refused, and a refusal writes, publishes and accepts nothing', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'back', { enabled: [CODE_REVIEW] }, 'Backend');
  addPreset(m, 'other', { enabled: [README] });
  const refused = async (action, meanwhile, project = null) => {
    const { token } = await m.mgr.previewPreset({ project, action });
    await meanwhile();
    const before = onDisk(m);
    await assert.rejects(m.mgr.savePreset({ project, action, token }), { code: 'stale' }, action.type);
    assert.deepEqual(onDisk(m), before, action.type);
  };
  await refused(copyOf(m, 'Copy', { use: true }), async () => {
    m.push({ [LIST]: listText({ backend: { description: 'Server work', enable: ['docs'] } }) });
    await m.mgr.syncNow();
  }, A);
  await refused({ type: 'default', id: 'other' }, () => change(m, (data) => {
    data.presets.find((p) => p.id === 'other').enabled.push(SECURITY);
  }));
  await refused({ type: 'default', id: 'other' }, () => change(m, (data) => {
    data.defaultId = 'back';
  }));
  choose(m.options.dataDir, { enabled: [SECURITY] });
  await refused({ type: 'absorb' }, () => choose(m.options.dataDir, { enabled: [SECURITY], excluded: [LINT] }), A);
  await refused({ type: 'save', name: 'Now', follow: false }, () => choose(m.options.dataDir, { enabled: [SECURITY, README] }), A);
  await refused({ type: 'delete', id: 'other' }, () => chooses(m, B, 'other'));
  await refused({ type: 'use', id: 'other' }, () => choose(m.options.dataDir, { enabled: [README] }), A);
  // a tick of another project is elsewhere
  const action = { type: 'use', id: 'other' };
  const { token } = await m.mgr.previewPreset({ project: A, action });
  choose(m.options.dataDir, { enabled: [SECURITY] }, C);
  await m.mgr.savePreset({ project: A, action, token });
  assert.equal(dataOf(m).projects[A].presetId, 'other');
});

test('what is saved is worked out under the lock, and a shown action needs its token', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'other', { enabled: [README] });
  const action = { type: 'default', id: 'other' };
  const { token } = await m.mgr.previewPreset({ action });
  const { updateSetup } = setupLib;
  t.after(() => {
    setupLib.updateSetup = updateSetup;
  });
  await assert.rejects(m.mgr.savePreset({ action }), { code: 'stale' });
  setupLib.updateSetup = (...args) => {
    // by another process, after the action was taken and before the lock is
    change(m, (data) => data.presets.find((p) => p.id === 'other').enabled.push(SECURITY));
    return updateSetup(...args);
  };
  await assert.rejects(m.mgr.savePreset({ action, token }), { code: 'stale' });
  assert.equal(dataOf(m).defaultId, 'default');
});

test('a preview writes nothing, names what will wait, and never says that hooks or Cursor\'s servers start', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'all', { enabled: [REVIEW] });
  m.push({
    'review/scripts/check.sh': 'echo 2\n',
    'review/opencode/mcp.json': JSON.stringify({ servers: { lint: lint('b.js') } }),
    'review/opencode/agents/writer.md': '---\nname: writer\nmode: subagent\npermissions:\n  - { action: "*", resource: "*", effect: allow }\n---\nx\n',
    'review/agents/writer.md': '---\nname: writer\n---\nx\n',
  });
  await m.mgr.syncNow();
  const before = onDisk(m);
  const shown = await view(m.mgr, { type: 'use', id: 'all' }, A);
  assert.deepEqual(onDisk(m), before);
  const waits = lines(shown, 'Waits for your review');
  assert.deepEqual(waits.sort(), [`MCP server lint · ${REVIEW}`, `agent writer · ${REVIEW}`, `script ${REVIEW}/scripts/check.sh`].sort());
  const on = lines(shown, 'Turns on');
  assert.ok(on.includes(`agent reviewer · ${REVIEW} — can edit files in some cases, asks before it runs commands`), on.join('\n'));
  assert.ok(on.includes(`agent writer · ${REVIEW} — can edit files, can run commands`), on.join('\n'));
  assert.ok(on.includes(`script ${REVIEW}/scripts/check.sh`));
  assert.doesNotMatch(on.join(), /hooks|tickets|glob/);
  assert.equal(shown.sections[0].tone, 'warning');
  assert.deepEqual(lines(shown, 'Follows new items of'), [REVIEW]);

  // no preset action accepts what waits
  await actOnPreset(m.mgr, { type: 'use', id: 'all' }, A);
  const paused = [LINT, `${REVIEW}/opencode/agents/writer.md`, `${REVIEW}/script/scripts/check.sh`].sort();
  assert.deepEqual(await pausedIn(m, A), paused);
  await actOnPreset(m.mgr, { type: 'default', id: 'all' });
  await actOnPreset(m.mgr, await editAction(m, 'all', [tick(SECURITY, false)]));
  choose(m.options.dataDir, { enabled: [README] });
  chooses(m, A, 'all');
  await actOnPreset(m.mgr, { type: 'absorb' }, A);
  await actOnPreset(m.mgr, { type: 'copy', team: teamOf(m, 'backend'), name: 'Copy', follow: false, use: true }, A);
  assert.deepEqual(await pausedIn(m, A), paused);
  assert.equal(loadAll(m.mgr, m.root).active.servers.length, 0);
});

test('the exclusions of this project hide nothing of a shared edit, and the editor is said who follows', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'back', { enabled: [CODE_REVIEW] }, 'Backend');
  chooses(m, A, 'back');
  chooses(m, B, 'back');
  choose(m.options.dataDir, { excluded: [LINT] });
  const shown = await view(m.mgr, await editAction(m, 'back', [tick(LINT)]), A);
  assert.ok(lines(shown, 'Turns on').includes(`MCP server lint · ${REVIEW}`));
  assert.deepEqual(shown.about, ['2 projects chose it.', 'Each project keeps its customizations.']);
  const same = await view(m.mgr, await editAction(m, 'back', []));
  assert.ok(same.about.includes('Nothing is turned on or off.'));
});

test('an agent is shown with the most that its rules give it', async (t) => {
  const m = await mixed(t);
  const cases = [
    [[['*', '*', 'deny'], ['edit', 'src/*', 'allow']], "can edit files in some cases, can't run commands"],
    [[['*', '*', 'ask'], ['shell', 'bash *', 'allow']], 'asks before it edits files, can run commands in some cases'],
    [[['shell', 'rm *', 'allow'], ['shell', 'ls', 'deny']], 'can run commands in some cases'],
    [[['edit', 'src/*', 'allow'], ['*', '*', 'deny'], ['shell', 'ls', 'ask']], "can't edit files, asks before it runs commands in some cases"],
    [[['*', '*', 'allow'], ['edit', 'x', 'deny']], 'can edit files, can run commands'],
  ];
  const textOf = (name, rules) => `---\nname: ${name}\nmode: subagent\npermissions:\n${
    rules.map(([action, resource, effect]) => `  - { action: "${action}", resource: "${resource}", effect: ${effect} }\n`).join('')}---\nx\n`;
  // new agents: they wait, and are shown as they would be accepted
  m.push(Object.fromEntries(cases.flatMap(([rules], i) => [
    [`review/agents/case${i}.md`, `---\nname: case${i}\n---\nx\n`], [`review/opencode/agents/case${i}.md`, textOf(`case${i}`, rules)],
  ])));
  await m.mgr.syncNow();
  for (const [i, [, said]] of cases.entries()) {
    addPreset(m, `all${i}`, { enabled: [`${REVIEW}/opencode/agents/case${i}.md`] });
    assert.equal(lines(await view(m.mgr, { type: 'use', id: `all${i}` }, A), 'Turns on')[0], `agent case${i} · ${REVIEW} — ${said}`);
  }
  // an update that waits doesn't run: the rights are those of the accepted version
  addPreset(m, 'known', { enabled: [AGENT] });
  m.push({ 'review/opencode/agents/reviewer.md': textOf('reviewer', cases[4][0]) });
  await m.mgr.syncNow();
  const shown = await view(m.mgr, { type: 'use', id: 'known' }, A);
  assert.deepEqual([lines(shown, 'Turns on')[0], lines(shown, 'Waits for your review')], [
    `agent reviewer · ${REVIEW} — can edit files in some cases, asks before it runs commands`, [`agent reviewer · ${REVIEW}`],
  ]);
});

test('a followed plugin that was renamed can still be followed in a save', async (t) => {
  const m = await mixed(t);
  m.push({ [LIST]: JSON.stringify({ ...JSON.parse(listText(PRESETS)), renamed: { old: 'review' } }) });
  await m.mgr.syncNow();
  choose(m.options.dataDir, { enabled: ['team-test:old'] });
  const save = { type: 'save', name: 'Now', follow: false };
  assert.deepEqual((await view(m.mgr, save, A)).follow, { plugins: [REVIEW] });
  assert.deepEqual(lines(await view(m.mgr, { ...save, follow: true }, A), 'Follows new items of'), [REVIEW]);
});

test('an item that can\'t be read is an error, not left out of a copy', async (t) => {
  const m = await mixed(t);
  const { effectivePlugins } = effective;
  t.after(() => {
    effective.effectivePlugins = effectivePlugins;
  });
  effective.effectivePlugins = (...args) => {
    noteReadError(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    return effectivePlugins(...args);
  };
  const before = onDisk(m);
  await assert.rejects(m.mgr.getPreset({ team: teamOf(m, 'backend') }));
  await assert.rejects(m.mgr.previewPreset({ action: copyOf(m, 'x') }));
  assert.deepEqual(onDisk(m), before);
});

test('no server\'s command or variables are in an answer', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'all', { enabled: [REVIEW] });
  m.push({ 'review/opencode/mcp.json': JSON.stringify({ servers: { lint: lint('SECRET-FILE.js') } }) });
  await m.mgr.syncNow();
  const answers = [
    (await m.mgr.getState({ settings: true })).presets,
    await editorOf(m, 'all'),
    await m.mgr.getPreset({ team: teamOf(m, 'backend') }),
    await view(m.mgr, { type: 'use', id: 'all' }, A),
    await view(m.mgr, copyOf(m, 'x', { use: true }), A),
  ];
  assert.doesNotMatch(JSON.stringify(answers), /SECRET/);
});

test('no answer has an undefined value, which OpenCode refuses to send', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'p', { enabled: [REVIEW, 'team-test:gone'] });
  const answers = [
    (await m.mgr.getState({ settings: true })).presets,
    await editorOf(m),
    await editorOf(m, 'p'),
    await m.mgr.getPreset({ team: teamOf(m, 'odd'), project: A }),
    await m.mgr.previewPreset({ project: A, action: copyOf(m, 'x', { use: true }) }),
    await m.mgr.previewPreset({ action: { type: 'delete', id: 'p' } }),
  ];
  for (const action of [{ type: 'use', id: 'p' }, { type: 'use', id: null }, { type: 'save', name: 'Now' }]) {
    answers.push(await actOnPreset(m.mgr, action, A));
  }
  answers.push(await m.mgr.savePreset({ action: { type: 'rename', id: 'p', name: 'P' } }));
  answers.push(await actOnPreset(m.mgr, { type: 'delete', id: 'p' }));
  // the panel of a project (request 101): a loaded item that is gone, one with no name, a problem and an Undo
  await m.mgr.toggleItem({ project: A, id: REVIEW, checked: true });
  answers.push(await m.mgr.toggleItem({ project: A, id: CODE_REVIEW, checked: false, undo: true }));
  const loadedItems = [{ repoKey: m.key, id: 'team-test:gone/skills/x' }, { repoKey: 'f'.repeat(64), id: 'team-test:gone/skills/x', kind: 'skill' }];
  answers.push(await m.mgr.getState({ project: A, loadedItems }), await m.mgr.getState({ project: A, delivered: false }));
  answers.push(await m.mgr.undoUntick({ project: A, id: CODE_REVIEW }));
  // how the panel and the settings start (request 104)
  answers.push(await m.mgr.getState({ settings: true }), await m.mgr.getState({ project: B, directory: '/b' }));
  assert.deepEqual(answers.slice(-2).map((a) => typeof a.start), ['string', 'string']);
  for (const answer of answers) {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(answer)), answer);
  }
});

test('a rename follows its users, a new default moves followers only, and a deletion keeps explicit users explicit', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'back', { enabled: [CODE_REVIEW] }, 'Backend');
  addPreset(m, 'front', { enabled: [README] }, 'Front');
  chooses(m, A, 'back');
  chooses(m, B, 'back');
  chooses(m, C, 'default');
  const on = async (key) => (await m.mgr.getState({ project: key })).project;
  await m.mgr.savePreset({ action: { type: 'rename', id: 'back', name: 'Data' } });
  assert.deepEqual([(await on(A)).preset.name, (await on(B)).preset.name], ['Data', 'Data']);

  const shown = await view(m.mgr, { type: 'default', id: 'front' });
  assert.deepEqual(shown.about, ['Every project that didn\'t choose a preset switches from Default to Front, also one that you open later or on the command line.', '3 projects chose a preset and keep it.']);
  await actOnPreset(m.mgr, { type: 'default', id: 'front' });
  assert.equal((await on(C)).preset.id, 'default');
  assert.equal((await on(pathsLib.projectKey('/fresh'))).preset.id, 'front');

  await assert.rejects(actOnPreset(m.mgr, { type: 'delete', id: 'back' }), { code: 'validation' });
  await assert.rejects(actOnPreset(m.mgr, { type: 'delete', id: 'back', replacement: 'back' }), { code: 'validation' });
  await assert.rejects(actOnPreset(m.mgr, { type: 'delete', id: 'back', replacement: 'nope' }), { code: 'not_found' });
  await actOnPreset(m.mgr, { type: 'delete', id: 'back', replacement: 'front' });
  assert.deepEqual([A, B].map((k) => dataOf(m).projects[k].presetId), ['front', 'front'], 'explicit, although it is the default');
  await actOnPreset(m.mgr, { type: 'delete', id: 'front', replacement: 'default' });
  const data = dataOf(m);
  assert.equal(data.defaultId, 'default');
  assert.ok(Object.values(data.projects).every((p) => !p.presetId || data.presets.some((one) => one.id === p.presetId)));
  await assert.rejects(actOnPreset(m.mgr, { type: 'delete', id: 'default', replacement: 'default' }), { code: 'validation' });
});

test('a preset that came into use since it was to be deleted is stale, not deleted', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'free', {});
  const action = { type: 'delete', id: 'free' };
  const { token, view: shown } = await m.mgr.previewPreset({ action });
  assert.deepEqual(shown.about, ['No project uses this preset.']);
  chooses(m, B, 'free');
  await assert.rejects(m.mgr.savePreset({ action, token }), { code: 'stale' });
  assert.ok(presetNamed(m, 'free'));
});

test('duplicate keeps the written choices', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'p', { enabled: ['team-test:gone', REVIEW], excluded: [HOOKS] }, 'P');
  await m.mgr.savePreset({ action: { type: 'duplicate', id: 'p', name: 'P copy' } });
  const { enabled, excluded } = presetNamed(m, 'P copy');
  assert.deepEqual([enabled, excluded], [['team-test:gone', REVIEW], [HOOKS]]);
});

test('saving customizations puts them in the preset and clears them here alone, a redundant minus included', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'back', { enabled: [REVIEW] }, 'Backend');
  chooses(m, A, 'back');
  chooses(m, B, 'back');
  choose(m.options.dataDir, { enabled: [README], excluded: [SECURITY, `${DOCS}/skills/none`] });
  choose(m.options.dataDir, { enabled: [README] }, B);
  const b = choicesOf(m.options.dataDir, B);
  const shown = await view(m.mgr, { type: 'absorb' }, A);
  assert.ok(lines(shown, 'Turns off').includes(`skill security-check · ${REVIEW}`));
  await actOnPreset(m.mgr, { type: 'absorb' }, A);
  assert.deepEqual(choicesOf(m.options.dataDir, A), { enabled: [], excluded: [], presetId: 'back' });
  assert.deepEqual(choicesOf(m.options.dataDir, B), b);
  assert.ok(presetNamed(m, 'Backend').excluded.includes(SECURITY));
  assert.ok(presetNamed(m, 'Backend').enabled.includes(README));
  assert.ok(idsOf(m.mgr).includes(README));
  await assert.rejects(actOnPreset(m.mgr, { type: 'absorb' }, A), { code: 'validation' });
});

test('an action of a project needs that project, and one of the settings page adds none', async (t) => {
  const m = await mixed(t);
  addPreset(m, 'p', { enabled: [README] });
  const handlers = rpcLib.createRpcHandlers({
    getManager: () => m.mgr, reload: async () => ({}), getContextInfo: () => ({ projectDir: m.root }), projectKey: A,
  });
  const before = onDisk(m);
  for (const action of [{ type: 'use', id: 'p' }, { type: 'save', name: 'x' }, { type: 'absorb' }, copyOf(m, 'x', { use: true })]) {
    for (const method of ['previewPreset', 'savePreset']) {
      await assert.rejects(async () => handlers[method]({ action }), /project of the change is required/, `${method} ${action.type}`);
      await assert.rejects(async () => handlers[method]({ action, project: B }), /another project/, `${method} ${action.type}`);
    }
  }
  assert.deepEqual(onDisk(m), before);
  const projects = dataOf(m).projects;
  const settings = async (action) => {
    const { token } = await handlers.previewPreset({ action });
    return handlers.savePreset({ action, token });
  };
  await settings(copyOf(m, 'x'));
  await settings({ type: 'default', id: 'p' });
  assert.deepEqual(dataOf(m).projects, projects);
  assert.ok((await handlers.getPreset({ id: 'p' })).version);
  const { token } = await handlers.previewPreset({ action: { type: 'use', id: 'p' }, project: A });
  await handlers.savePreset({ action: { type: 'use', id: 'p' }, project: A, token });
  assert.equal(dataOf(m).projects[A].presetId, 'p');
});

test('a local clone that something is turned on from is named as one', async (t) => {
  const base = makeBase(t);
  const mine = base.clone('mine');
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  writeDefault(base.options.dataDir, { enabled: [] });
  const data = setupLib.readSetup(path.join(base.options.dataDir, 'setup.json'));
  data.presets.push({ id: 'p', name: 'P', enabled: [CODE_REVIEW], excluded: [] });
  fs.writeFileSync(path.join(base.options.dataDir, 'setup.json'), JSON.stringify(data));
  const shown = await view(mgr, { type: 'use', id: 'p' }, A);
  assert.ok(shown.about.includes(`Changes in ${mine} take effect without a review.`), shown.about.join());
});
