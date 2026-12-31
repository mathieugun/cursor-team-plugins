'use strict';

// What each project chose (request 99): one publication, and in it what each project uses of it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { writeFile } = require('./helpers');
const { RULE, ruleText, makeBase, makeManager, openPlugin, pluginDirOf, loadAll, idsOf, serversText, skillChange,
  PROJECT, writeDefault, choose, choicesOf, linkFile, actOnPreset } = require('./opencode-helpers');
const pathsLib = require('../opencode/paths');
const pausing = require('../lib/pausing');
const repos = require('../lib/repos');
const resolvedLib = require('../opencode/resolved');
const rpcLib = require('../opencode/rpc');
const setupLib = require('../lib/setup');
const snapshotsLib = require('../opencode/snapshots');
const { treeRows } = require('../opencode/gui/tree');

const A = PROJECT;
const B = pathsLib.projectKey(path.resolve('/another-project'));
const C = pathsLib.projectKey(path.resolve('/a-third-project'));

const REVIEW = 'team-test:review';
const CODE_REVIEW = `${REVIEW}/skills/code-review`;
const SECURITY = `${REVIEW}/skills/security-check`;
const DOCS = 'team-test:docs';
const WRITE_README = `${DOCS}/skills/write-readme`;
const LINT = `${REVIEW}/opencode/mcp/lint`;
const LIST = '.cursor-plugin/marketplace.json';
const listOf = (plugins, more = {}) => ({ [LIST]: JSON.stringify({ name: 'team-test', plugins, ...more }) });
const PLUGINS = [{ name: 'review', source: './review' }, { name: 'docs', source: './docs' }];

// The ids that a session of a project loads.
const loadedIn = (mgr, root, key) => Object.values(loadAll(mgr, root, key).active).flat().map((i) => i.id).sort();
const toggle = (mgr, project, id, checked) => mgr.toggleItem({ project, id, checked });
const setupFileOf = (m) => path.join(m.options.dataDir, 'setup.json');
const itemRow = async (mgr, key, id) => (await mgr.getState({ project: key })).plugins
  .flatMap((p) => [...p.items, ...p.unsupported]).find((i) => i.id === id);

test('each project loads its own part of one publication, and another one the default', async (t) => {
  const m = await makeManager(t); // A has `review`
  await toggle(m.mgr, A, SECURITY, false);
  await toggle(m.mgr, B, SECURITY, true);
  await toggle(m.mgr, B, WRITE_README, true);
  writeDefault(m.options.dataDir, { enabled: [CODE_REVIEW] });
  await m.mgr.rebuildAndPublish();
  const inA = loadedIn(m.mgr, m.root, A);
  assert.ok(inA.includes(CODE_REVIEW) && !inA.includes(SECURITY) && !inA.includes(WRITE_README));
  assert.deepEqual(loadedIn(m.mgr, m.root, B), [CODE_REVIEW, WRITE_README, SECURITY].sort(), 'its choices on the preset');
  assert.deepEqual(loadedIn(m.mgr, m.root, C), [CODE_REVIEW], 'no choice: the default');
  const { items } = resolvedLib.readResolved(m.mgr.paths.resolvedFile);
  assert.equal(new Set(items.map((i) => i.id)).size, items.length, 'each once');
});

test('what only another project has stays out of a session: its items, its servers and its clone', async (t) => {
  const base = makeBase(t);
  const mine = base.clone('mine');
  writeFile(mine, 'review/opencode/mcp.json', serversText({ type: 'local', command: ['node', 'a.js'] }));
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await toggle(mgr, B, LINT, true);
  const load = (key) => base.load(undefined, key);
  assert.deepEqual([load(B).active.servers.map((s) => s.id), load(B).dirs], [[LINT], [mine]]);
  const inA = load(A);
  assert.deepEqual([Object.values(inA.active).flat(), inA.dirs, inA.failed], [[], [], []]);
});

test('a local clone of the default that a project leaves out is neither read there nor opened to its agents', async (t) => {
  const base = makeBase(t);
  const mine = base.clone('mine');
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  const load = async (enabled, choices) => {
    writeDefault(base.options.dataDir, { enabled });
    choose(base.options.dataDir, choices);
    await mgr.rebuildAndPublish();
    const { active, dirs, failed } = base.load();
    return [Object.values(active).flat().map((i) => i.id), dirs, failed.length];
  };
  assert.deepEqual(await load([CODE_REVIEW], {}), [[CODE_REVIEW], [mine], 0]);
  assert.deepEqual(await load([REVIEW], { enabled: [CODE_REVIEW], excluded: [REVIEW] }), [[CODE_REVIEW], [mine], 0]);
  const left = [[[REVIEW], [REVIEW]], [[CODE_REVIEW], [REVIEW]], [[CODE_REVIEW], [CODE_REVIEW]]];
  for (const [enabled, excluded] of left) {
    assert.deepEqual(await load(enabled, { excluded }), [[], [], 0], excluded[0]);
  }
  // every item left out one by one: a future one would come, so the clone is read, but nothing of it is used
  assert.deepEqual(await load([DOCS], { excluded: [WRITE_README] }), [[], [], 0]);
  assert.deepEqual(await load([CODE_REVIEW], { excluded: [REVIEW] }), [[], [], 0]);
  fs.renameSync(mine, `${mine}-away`);
  assert.deepEqual([base.load().failed, base.load(undefined, B).failed.length], [[], 1], 'only a project that uses it says that it is gone');
});

test('a project\'s choice on an item goes before its choice on the plugin, which goes before the preset', async (t) => {
  const m = await makeManager(t);
  writeDefault(m.options.dataDir, { enabled: [REVIEW] });
  choose(m.options.dataDir, {});
  const ticked = async (key) => (await m.mgr.getState({ project: key })).plugins.find((p) => p.id === REVIEW).checked;
  assert.equal(await ticked(A), true, 'the preset has the whole plugin');
  await toggle(m.mgr, A, SECURITY, false);
  assert.ok(!loadedIn(m.mgr, m.root, A).includes(SECURITY) && loadedIn(m.mgr, m.root, B).includes(SECURITY));
  await toggle(m.mgr, A, REVIEW, false);
  assert.deepEqual([await ticked(A), await ticked(B)], [false, true]);
  assert.deepEqual(loadedIn(m.mgr, m.root, A), []);
  await toggle(m.mgr, A, CODE_REVIEW, true);
  assert.deepEqual(loadedIn(m.mgr, m.root, A), [CODE_REVIEW]);
  // a choice that changes nothing by itself is kept, so that it holds when the preset changes
  await toggle(m.mgr, B, REVIEW, true);
  assert.deepEqual(choicesOf(m.options.dataDir, B), { enabled: [REVIEW], excluded: [] });
  writeDefault(m.options.dataDir, {});
  await m.mgr.rebuildAndPublish();
  assert.ok(loadedIn(m.mgr, m.root, B).includes(CODE_REVIEW));

  await toggle(m.mgr, A, WRITE_README, true);
  await m.mgr.resetChoices({ project: A, id: CODE_REVIEW });
  assert.deepEqual(loadedIn(m.mgr, m.root, A), [WRITE_README], 'that one choice alone: the plugin stays unticked');
  await m.mgr.resetChoices({ project: A });
  assert.deepEqual(choicesOf(m.options.dataDir, A), { enabled: [], excluded: [] });

  await toggle(m.mgr, A, WRITE_README, true); // the only item of its plugin
  assert.deepEqual(choicesOf(m.options.dataDir, A), { enabled: [WRITE_README], excluded: [] });
  const docs = (await m.mgr.getState({ project: A })).plugins.find((p) => p.id === DOCS);
  assert.equal(docs.checked, false);
});

test('a choice of a plugin follows a rename record, and can be reset under the new name', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, { enabled: ['team-test:manuals/skills/write-readme'] });
  m.push(listOf(PLUGINS, { renamed: { manuals: 'docs' } }));
  await m.mgr.syncNow();
  assert.deepEqual(loadedIn(m.mgr, m.root, A), [WRITE_README]);
  await m.mgr.resetChoices({ project: A, id: WRITE_README });
  assert.deepEqual([choicesOf(m.options.dataDir, A).enabled, loadedIn(m.mgr, m.root, A)], [[], []]);
});

test('a project can follow a preset of its own, and an unknown one is refused', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, {});
  const data = JSON.parse(fs.readFileSync(setupFileOf(m), 'utf8'));
  data.presets.push({ id: 'docs', name: 'Docs', enabled: [DOCS], excluded: [] });
  fs.writeFileSync(setupFileOf(m), JSON.stringify(data));
  await assert.rejects(actOnPreset(m.mgr, { type: 'use', id: 'none' }, A), { code: 'not_found' });
  await actOnPreset(m.mgr, { type: 'use', id: 'docs' }, A);
  assert.deepEqual(loadedIn(m.mgr, m.root, A), [WRITE_README]);
  assert.deepEqual((await m.mgr.getState({ project: A })).project.preset, { id: 'docs', name: 'Docs' });
  await actOnPreset(m.mgr, { type: 'use', id: null }, A);
  assert.equal((await m.mgr.getState({ project: A })).project.followsDefault, true);
});

test('a change of one project never makes another plugin\'s snapshot anew', async (t) => {
  const m = await makeManager(t);
  const dir = pluginDirOf(m.mgr, m.key, 'review');
  await toggle(m.mgr, B, DOCS, true);
  assert.equal(pluginDirOf(m.mgr, m.key, 'review'), dir);
  assert.ok(fs.existsSync(path.join(pluginDirOf(m.mgr, m.key, 'docs'), 'skills/write-readme/SKILL.md')));
});

test('a repository that cannot be read keeps, for each project, what that project still ticks', async (t) => {
  const m = await makeManager(t);
  await toggle(m.mgr, B, REVIEW, true);
  await toggle(m.mgr, B, DOCS, true);
  const away = path.join(m.root, 'away');
  fs.renameSync(m.clone, away);
  choose(m.options.dataDir, { enabled: [REVIEW, WRITE_README], excluded: [SECURITY] }, A);
  await m.mgr.rebuildAndPublish();
  const [inA, inB] = [loadedIn(m.mgr, m.root, A), loadedIn(m.mgr, m.root, B)];
  assert.ok(!inA.includes(SECURITY) && inB.includes(SECURITY), 'excluded in A alone');
  assert.ok(inA.includes(WRITE_README), 'B had it');
});

test('a changed server that waits in one project is not accepted by a tick in another', async (t) => {
  const server = (command) => ({ 'review/opencode/mcp.json': serversText({ type: 'local', command }) });
  const m = await makeManager(t, server(['node', 'one.js']));
  choose(m.options.dataDir, {}, A);
  await toggle(m.mgr, B, REVIEW, true);
  m.push(server(['node', 'two.js']));
  await m.mgr.syncNow();
  const url = JSON.parse(fs.readFileSync(m.options.configFile, 'utf8')).repositories[0];
  const record = () => fs.readFileSync(pausing.recordFile(m.mgr.paths.root, repos.normalizeUrl(url)), 'utf8');
  const command = (key) => loadAll(m.mgr, m.root, key).active.servers.find((s) => s.id === LINT)?.server.command[1];
  assert.equal(command(B), undefined, 'it waits');
  const before = record();
  await toggle(m.mgr, A, REVIEW, true);
  assert.equal(record(), before);
  assert.deepEqual([command(A), command(B)], [undefined, undefined]);
  await m.mgr.acceptPaused({ ids: [LINT] });
  assert.deepEqual([command(A), command(B)], ['two.js', 'two.js']);
});

test('a tick accepts nothing that another project turned on meanwhile', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, {}, A);
  await m.mgr.rebuildAndPublish();
  m.push({ 'review/scripts/check.sh': 'echo 2\n' });
  await m.mgr.syncNow();
  const { updateSetup } = setupLib;
  t.after(() => {
    setupLib.updateSetup = updateSetup;
  });
  setupLib.updateSetup = (...args) => {
    choose(m.options.dataDir, { enabled: [REVIEW] }, B); // by another process, after the tick read the choices
    return updateSetup(...args);
  };
  await toggle(m.mgr, A, REVIEW, true);
  assert.equal((await m.mgr.getState({ project: A })).pausedScripts.length, 1, 'the changed script still waits');
});

test('a change names the project it is for: else nothing is written', async (t) => {
  const m = await makeManager(t);
  const handlers = rpcLib.createRpcHandlers({
    getManager: () => m.mgr, reload: async () => ({}), getContextInfo: () => ({ project: A, directory: '/a' }), projectKey: A,
  });
  const text = () => fs.readFileSync(setupFileOf(m), 'utf8');
  const before = text();
  for (const change of ['toggleItem', 'resetChoices', 'savePreset']) {
    const input = { id: DOCS, checked: true, action: { type: 'use', id: null } };
    await assert.rejects(async () => handlers[change](input), /project of the change is required/, change);
    await assert.rejects(async () => handlers[change]({ ...input, project: B }), /another project/, change);
  }
  assert.equal(text(), before);
  await handlers.toggleItem({ id: DOCS, checked: true, project: A });
  assert.notEqual(text(), before);
});

test('the settings page stands beside no project: the default\'s ticks, no box and nothing about what is loaded', async (t) => {
  const m = await makeManager(t); // A has `review`, the default nothing
  await toggle(m.mgr, B, DOCS, true);
  choose(m.options.dataDir, {}, B);
  writeDefault(m.options.dataDir, { enabled: [CODE_REVIEW] });
  await m.mgr.rebuildAndPublish();
  const state = await m.mgr.getState({ settings: true, loadedItems: [], failedRepos: [{ repoKey: m.key, message: 'x' }] });
  assert.equal(state.project, null);
  const items = state.plugins.flatMap((p) => p.items);
  const of = (id) => items.find((i) => i.id === id);
  assert.deepEqual([of(CODE_REVIEW).selected, of(CODE_REVIEW).published, of(CODE_REVIEW).loaded], [true, true, true]);
  assert.deepEqual([of(SECURITY).selected, of(SECURITY).published, of(SECURITY).loaded], [false, true, false], 'A has it');
  assert.equal(state.repositories[0].error, '');
  assert.deepEqual(treeRows(state, { isOpen: () => true }).filter((r) => r.box), []);
  assert.ok(treeRows(await m.mgr.getState({ project: A }), { isOpen: () => true }).some((r) => r.box));
  const data = JSON.parse(fs.readFileSync(setupFileOf(m), 'utf8'));
  assert.deepEqual(Object.keys(data.projects).sort(), [A, B].sort(), 'it made none');
});

test('a damaged setup.json stops the publication and is quoted nowhere, until it is corrected', async (t) => {
  const m = await makeManager(t);
  const file = setupFileOf(m);
  const good = fs.readFileSync(file, 'utf8');
  const before = idsOf(m.mgr);
  m.push({ 'review/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: d\n---\nnew\n' });
  const list = fs.readFileSync(m.mgr.paths.resolvedFile, 'utf8');
  const broken = {
    text: () => fs.writeFileSync(file, '{ "SECRET'),
    shape: () => fs.writeFileSync(file, '{ "SECRET": 1 }'),
    folder: () => {
      fs.rmSync(file);
      fs.mkdirSync(file);
    },
  };
  for (const [what, damage] of Object.entries(broken)) {
    damage();
    for (const answer of [await m.mgr.getState(), await m.mgr.syncNow(), await m.mgr.rebuildAndPublish()]) {
      assert.equal(answer.configError?.file, file, what);
      assert.match(answer.configError.message, /Correcting the file is enough/);
      assert.ok(!answer.configError.message.includes('SECRET'), what);
    }
    await assert.rejects(toggle(m.mgr, A, DOCS, true), { code: 'config_invalid' });
    assert.equal(fs.readFileSync(m.mgr.paths.resolvedFile, 'utf8'), list, what);
    assert.deepEqual(idsOf(m.mgr), before);
  }
  fs.rmdirSync(file);
  fs.writeFileSync(file, good);
  assert.equal((await m.mgr.syncNow()).configError, null);
  assert.notEqual(fs.readFileSync(m.mgr.paths.resolvedFile, 'utf8'), list);
});

test('a setup.json that is a link to nothing is an error, not an empty default', async (t) => {
  const m = await makeManager(t);
  const file = setupFileOf(m);
  fs.rmSync(file);
  if (!linkFile(t, path.join(m.root, 'gone.json'), file)) {
    return;
  }
  const list = fs.readFileSync(m.mgr.paths.resolvedFile, 'utf8');
  const { configError } = await m.mgr.rebuildAndPublish();
  assert.equal(configError.file, file);
  assert.match(configError.message, /symbolic link/);
  await assert.rejects(toggle(m.mgr, A, DOCS, true), { code: 'config_invalid' });
  assert.equal(fs.readFileSync(m.mgr.paths.resolvedFile, 'utf8'), list);
});

test('a corrected setup.json is synced by itself', async (t) => {
  const m = await makeManager(t);
  const file = setupFileOf(m);
  const good = fs.readFileSync(file, 'utf8');
  let handlers = null;
  const handle = await openPlugin({
    location: { directory: m.root },
    rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
  }, { ...m.options, managedDir: path.join(m.root, 'managed'), configCheckMs: 10 });
  t.after(() => handle.dispose());
  fs.writeFileSync(file, '{');
  assert.equal((await handlers.getState({}, {})).configError.file, file);
  // corrected, with one more tick: it is published without anyone asking
  const corrected = JSON.parse(good);
  corrected.projects[A].enabled.push(DOCS);
  fs.writeFileSync(file, JSON.stringify(corrected));
  const published = () => idsOf(m.mgr).includes(WRITE_README);
  for (let i = 0; i < 200 && !published(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(published());
});

test('a project whose preset is missing runs nothing, and says so', async (t) => {
  const m = await makeManager(t);
  writeDefault(m.options.dataDir, { enabled: [DOCS] });
  await toggle(m.mgr, B, DOCS, true);
  const data = JSON.parse(fs.readFileSync(setupFileOf(m), 'utf8'));
  data.projects[B].presetId = 'gone';
  fs.writeFileSync(setupFileOf(m), JSON.stringify(data));
  await m.mgr.rebuildAndPublish();
  assert.deepEqual(loadedIn(m.mgr, m.root, B), []);
  assert.ok(loadedIn(m.mgr, m.root, A).includes(CODE_REVIEW), 'the others are as they were');
  assert.match((await m.mgr.getState({ project: B })).configError.message, /preset that this project follows is missing/);
  assert.equal((await m.mgr.getState({ project: A })).configError, null);
});

test('a choice made while the snapshots are built is not overwritten by the older build', async (t) => {
  const m = await makeManager(t);
  const { prepareSnapshot } = snapshotsLib;
  const { writeResolved } = resolvedLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
    resolvedLib.writeResolved = writeResolved;
  });
  let changed = false;
  snapshotsLib.prepareSnapshot = async (options) => {
    if (!changed) {
      changed = true;
      choose(m.options.dataDir, { enabled: [DOCS] });
    }
    return prepareSnapshot(options);
  };
  const published = [];
  resolvedLib.writeResolved = (file, lockFile, input) => {
    published.push([...new Set(input.projects[A].items.map((i) => input.items[i].pluginName))]);
    return writeResolved(file, lockFile, input);
  };
  await m.mgr.rebuildAndPublish();
  assert.deepEqual(published, [['docs']]);
});

test('a preset changed while a project was closed reaches it through the published list alone', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, { enabled: [WRITE_README] }, B);
  writeDefault(m.options.dataDir, { enabled: [CODE_REVIEW] });
  await m.mgr.rebuildAndPublish();
  const files = () => fs.readdirSync(m.mgr.paths.root, { recursive: true }).sort();
  const before = files();
  fs.rmSync(setupFileOf(m)); // a session reads the list, never the choices
  assert.deepEqual(loadedIn(m.mgr, m.root, B), [CODE_REVIEW, WRITE_README].sort());
  assert.deepEqual(files(), before.filter((f) => f !== 'setup.json'));
});

test('a file that cannot be read, of an item that only another project has, fails nothing here', async (t) => {
  const m = await makeManager(t);
  await toggle(m.mgr, B, DOCS, true);
  fs.rmSync(path.join(pluginDirOf(m.mgr, m.key, 'docs'), 'skills/write-readme/SKILL.md'));
  assert.deepEqual(loadAll(m.mgr, m.root, A).failed, []);
  assert.ok(loadedIn(m.mgr, m.root, A).includes(CODE_REVIEW));
  assert.equal(loadAll(m.mgr, m.root, B).failed.length, 1);
});

test('the ticks of team-plugins.json are never read, whatever they hold', async (t) => {
  const m = await makeManager(t);
  const config = JSON.parse(fs.readFileSync(m.options.configFile, 'utf8'));
  for (const old of [{ enabled: [DOCS], excluded: [CODE_REVIEW] }, { enabled: 'broken', excluded: {} }]) {
    fs.writeFileSync(m.options.configFile, JSON.stringify({ ...config, ...old }));
    assert.equal((await m.mgr.rebuildAndPublish()).configError ?? null, null);
    const inA = loadedIn(m.mgr, m.root, A);
    assert.ok(inA.includes(CODE_REVIEW) && !inA.includes(WRITE_README));
    assert.equal((await itemRow(m.mgr, A, WRITE_README)).selected, false);
  }
});

test('a rule of one project is not another\'s', async (t) => {
  const m = await makeManager(t, { [RULE]: ruleText(true, 'ALWAYS'), ...skillChange('one') });
  choose(m.options.dataDir, {}, B);
  await m.mgr.rebuildAndPublish();
  assert.equal(loadAll(m.mgr, m.root, A).active.rules.some((r) => r.body === 'ALWAYS'), true);
  assert.deepEqual(loadAll(m.mgr, m.root, B).active.rules, []);
});
