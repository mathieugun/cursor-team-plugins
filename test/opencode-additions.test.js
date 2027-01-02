'use strict';

// Temporary additions in OpenCode (request 102): the store, the publication and what a session loads. The actions and what
// the panel is told are in opencode-temporary.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { rmDir, commitAll, writeFile } = require('./helpers');
const additionsLib = require('../opencode/additions');
const pathsLib = require('../opencode/paths');
const resolved = require('../opencode/resolved');
const snapshots = require('../opencode/snapshots');
const {
  PROJECT, PROJECT_DIR, RULE, ruleText, makeManager, makeBase, openProject, choose, loadAll, watching,
} = require('./opencode-helpers');
const managerLib = require('../opencode/manager');

const REVIEW = 'team-test:review';
const CODE = `${REVIEW}/skills/code-review`;
const README = 'team-test:docs/skills/write-readme';
const OTHER_DIR = path.resolve('/another-project');
const OTHER = pathsLib.projectKey(OTHER_DIR);

const context = { directory: PROJECT_DIR };
const rowNamed = async (mgr, label) => (await mgr.listTemporary({ project: PROJECT, context })).rows.find((r) => r.label === label);
async function add(mgr, label) {
  const { source } = await rowNamed(mgr, label);
  const { token } = await mgr.previewTemporary({ project: PROJECT, source, context });
  return mgr.addTemporary({ project: PROJECT, source, token, context });
}
const settle = (mgr) => mgr.setUpdateInterval({ minutes: 5 }); // runs after what is queued
const store = (options) => additionsLib.open(options.dataDir);
const sessionIds = (paths, home, key, additions = []) => Object.values(resolved.loadActiveFromResolved({
  resolvedFile: paths.resolvedFile, projectKey: key, env: {}, home, managedDir: path.join(home, 'managed'), additions,
}).active).flat().map((i) => i.id).sort();

async function codeOn(t, files = {}) {
  const m = await makeManager(t, files);
  choose(m.options.dataDir, { enabled: [CODE] });
  await m.mgr.rebuildAndPublish();
  return m;
}

test('there is one store for each data folder, and each project has its own additions', () => {
  const one = additionsLib.open(path.join('some', 'data'));
  assert.equal(additionsLib.open(path.resolve('some', 'data')), one);
  assert.notEqual(additionsLib.open(path.join('some', 'other')), one);
  assert.notEqual(additionsLib.create(), additionsLib.create());
  const own = additionsLib.create();
  own.add('a', { id: '1' });
  own.add('b', { id: '2' });
  const [{ entry: first }] = own.of('a');
  assert.deepEqual([first.currentId, own.all().length], ['1', 2]);
  own.remove('a', ['other']);
  assert.equal(own.of('a').length, 1);
  own.remove('a', [first.id]);
  // the same thing added again is another addition: who still shows the first can't remove it
  own.add('a', { id: '1' });
  own.remove('a', [first.id]);
  assert.deepEqual(own.of('a').map(({ entry }) => entry.currentId), ['1']);
  own.remove('a', null);
  own.remove('b', null);
  assert.deepEqual(own.all(), []);
});

test('an addition is this project\'s alone: not another one\'s, not a command line\'s, and never written', async (t) => {
  const m = await codeOn(t);
  const file = path.join(m.options.dataDir, 'setup.json');
  const before = fs.readFileSync(file, 'utf8');
  await add(m.mgr, 'write-readme');
  const records = store(m.options).of(PROJECT);
  assert.deepEqual(sessionIds(m.mgr.paths, m.root, PROJECT, records), [README, CODE].sort());
  assert.deepEqual(sessionIds(m.mgr.paths, m.root, PROJECT), [CODE], 'a command-line process has none');
  assert.deepEqual(sessionIds(m.mgr.paths, m.root, OTHER, store(m.options).of(OTHER)), []);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  const manifest = resolved.readResolved(m.mgr.paths.resolvedFile);
  assert.deepEqual([manifest.items.map((i) => i.id), manifest.local], [[CODE], []]);
  assert.ok(Object.keys(manifest.snapshots).some((folder) => folder.includes('docs')), 'its copy is made');
  assert.doesNotMatch(JSON.stringify(manifest.projects), /write-readme/);
  const another = managerLib.createManager({ ...m.options, additions: additionsLib.create() });
  const offers = async (mgr) => (await mgr.listTemporary({ project: PROJECT, context })).rows.some((r) => r.source.id === README);
  assert.deepEqual([await offers(m.mgr), await offers(another)], [false, true], 'another server');
});

test('an addition stays over a reload of the project, and a removal holds in the next instance', async (t) => {
  const m = await codeOn(t);
  const open = () => openProject(t, PROJECT_DIR, m.options);
  const first = await open();
  const { source } = (await first.handlers.listTemporary({ project: PROJECT }, {})).rows.find((r) => r.label === 'write-readme');
  const { token } = await first.handlers.previewTemporary({ project: PROJECT, source }, {});
  await first.handlers.addTemporary({ project: PROJECT, source, token }, {});
  assert.deepEqual(await first.item('write-readme'), [false, true, true]);
  first.handle.dispose();
  const second = await open();
  assert.deepEqual(await second.item('write-readme'), [false, true, true]);
  await second.handlers.removeTemporary({ project: PROJECT, ids: null }, {});
  assert.deepEqual(await second.item('write-readme'), [false, false, false]);
  second.handle.dispose();
  const third = await openProject(t, `${PROJECT_DIR}${path.sep}`, m.options);
  assert.deepEqual(await third.item('write-readme'), [false, false, false]);
});

test('a failed unload says still loaded until Sync now unloads it', async (t) => {
  const m = await codeOn(t);
  m.push({ 'review/commands/review-pr.md': '---\ndescription: d\n---\nx\n' });
  await m.mgr.syncNow();
  const host = await openProject(t, PROJECT_DIR, m.options);
  const { source } = (await host.handlers.listTemporary({ project: PROJECT }, {})).rows.find((r) => r.label === 'review-pr');
  const { token } = await host.handlers.previewTemporary({ project: PROJECT, source }, {});
  await host.handlers.addTemporary({ project: PROJECT, source, token }, {});
  host.fake.failing = true;
  await host.handlers.removeTemporary({ project: PROJECT, ids: null }, {});
  await settle(m.mgr);
  assert.deepEqual(await host.item('review-pr'), [false, false, true]);
  host.fake.failing = false;
  await host.handlers.syncNow({}, {});
  assert.deepEqual(await host.item('review-pr'), [false, false, false]);
});

test('a publication that ends late writes nothing into a removed addition', async (t) => {
  const m = await codeOn(t);
  await add(m.mgr, 'write-readme');
  const [record] = store(m.options).of(PROJECT);
  const items = record.items;
  const building = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const prepare = snapshots.prepareSnapshot;
  t.mock.method(snapshots, 'prepareSnapshot', async (options) => {
    if (options.plugin.name === 'docs') {
      building.resolve();
      await resume.promise;
    }
    return prepare(options);
  });
  const running = m.mgr.rebuildAndPublish();
  await Promise.race([building.promise, running.then(() => assert.fail('the temporary snapshot was skipped'))]);
  try {
    await m.mgr.removeTemporary({ project: PROJECT, ids: null });
    assert.deepEqual(store(m.options).of(PROJECT), []);
  } finally {
    resume.resolve();
  }
  await running;
  assert.notEqual(record.items, items, 'the older publication finished writing to the detached record');
  await settle(m.mgr);
  assert.deepEqual(store(m.options).of(PROJECT), []);
  assert.deepEqual(items.map((i) => i.id), [README]);
  assert.deepEqual(sessionIds(m.mgr.paths, m.root, PROJECT, store(m.options).of(PROJECT)), [CODE]);
});

test('a temporary item follows a rename recorded by its repository', async (t) => {
  const m = await codeOn(t);
  await add(m.mgr, 'write-readme');
  const records = store(m.options).of(PROJECT);
  const renamed = 'team-test:guides/skills/write-readme';
  const marketplace = '.cursor-plugin/marketplace.json';
  const original = JSON.parse(fs.readFileSync(path.join(m.clone, marketplace), 'utf8'));
  const plugins = original.plugins.map((p) => p.name === 'docs' ? { ...p, name: 'guides' } : p);
  const manifest = 'docs/.cursor-plugin/plugin.json';
  const plugin = JSON.parse(fs.readFileSync(path.join(m.clone, manifest), 'utf8'));
  m.push({
    [marketplace]: JSON.stringify({ ...original, plugins, renamed: { docs: 'guides' } }),
    [manifest]: JSON.stringify({ ...plugin, name: 'guides' }),
  });
  await m.mgr.syncNow();
  assert.deepEqual(sessionIds(m.mgr.paths, m.root, PROJECT, records), [renamed, CODE].sort());
  assert.equal(await rowNamed(m.mgr, 'write-readme'), undefined, 'not offered again under its new name');
});

test('an addition alone keeps its version while its checkout is missing', async (t) => {
  const m = await codeOn(t);
  choose(m.options.dataDir, {});
  await add(m.mgr, 'write-readme');
  const file = () => store(m.options).of(PROJECT)[0].items[0].file;
  const before = file();
  fs.renameSync(m.clone, path.join(m.root, 'checkout-away'));
  assert.match((await m.mgr.getState()).repositories[0].error, /clone is missing/);
  await m.mgr.rebuildAndPublish();
  assert.equal(file(), before);
  assert.ok(fs.existsSync(before));
  assert.deepEqual(sessionIds(m.mgr.paths, m.root, PROJECT, store(m.options).of(PROJECT)), [README]);
  assert.deepEqual(resolved.readResolved(m.mgr.paths.resolvedFile).items, []);
});

test('a missing manifest does not discard the snapshot a temporary addition still uses', async (t) => {
  const m = await codeOn(t);
  choose(m.options.dataDir, {});
  await add(m.mgr, 'write-readme');
  const records = store(m.options).of(PROJECT);
  const file = records[0].items[0].file;
  const before = resolved.readResolved(m.mgr.paths.resolvedFile).snapshots;
  fs.unlinkSync(m.mgr.paths.resolvedFile);
  fs.renameSync(m.clone, path.join(m.root, 'checkout-away'));
  await m.mgr.rebuildAndPublish();
  assert.ok(fs.existsSync(file), 'the temporary item still has its snapshot on disk');
  assert.deepEqual(resolved.readResolved(m.mgr.paths.resolvedFile).snapshots, before);
  assert.deepEqual(sessionIds(m.mgr.paths, m.root, PROJECT, records), [README]);
});

test('a repository that replaces another of the same name gives an addition nothing', async (t) => {
  const b = makeBase(t);
  b.write({ repositories: [b.remote()] });
  const mgr = b.manager();
  await mgr.syncNow();
  await add(mgr, 'write-readme');
  b.write({ repositories: [b.remote('second')] });
  await mgr.syncNow();
  const records = store(b.options).of(PROJECT);
  assert.deepEqual(records[0].items, []);
  assert.deepEqual(sessionIds(mgr.paths, b.root, PROJECT, records), []);
});

test('a clone that only an addition uses is loaded with it, watched, and not in the list', async (t) => {
  const b = makeBase(t);
  const dir = b.clone('mine');
  b.write({ localRepositories: [dir] });
  const mgr = b.manager();
  await mgr.rebuildAndPublish();
  await add(mgr, 'write-readme');
  const records = store(b.options).of(PROJECT);
  assert.deepEqual(records[0].local.map((e) => e.dir), [dir]);
  assert.deepEqual(sessionIds(mgr.paths, b.root, PROJECT, records), [README]);
  assert.deepEqual(resolved.readResolved(mgr.paths.resolvedFile).local, []);
  const session = resolved.loadActiveFromResolved({
    resolvedFile: mgr.paths.resolvedFile, projectKey: PROJECT, env: {}, home: b.root, managedDir: path.join(b.root, 'managed'), additions: records,
  });
  assert.deepEqual(session.dirs, [dir]);
  fs.appendFileSync(path.join(dir, 'docs/skills/write-readme/SKILL.md'), '\nedited\n');
  assert.match(Object.values(resolved.loadActiveFromResolved({
    resolvedFile: mgr.paths.resolvedFile, projectKey: PROJECT, env: {}, home: b.root, managedDir: path.join(b.root, 'managed'), additions: records,
  }).active).flat()[0].body || '', /edited/);
  rmDir(dir);
  assert.deepEqual(sessionIds(mgr.paths, b.root, PROJECT, records), []);
});

test('a skill of a clone with a script is shown before it is added', async (t) => {
  const b = makeBase(t);
  const dir = b.clone('mine');
  b.write({ localRepositories: [dir] });
  const mgr = b.manager();
  await mgr.rebuildAndPublish();
  const runs = async () => (await mgr.previewTemporary({ project: PROJECT, source: (await rowNamed(mgr, 'write-readme')).source, context })).runsCode;
  assert.equal(await runs(), false);
  writeFile(dir, 'docs/skills/write-readme/run.sh', 'echo 1\n');
  commitAll(dir, 'script');
  assert.equal(await runs(), true);
});

test('a server of an addition asks before an update restarts it, in its project alone', async (t) => {
  const w = await watching(t);
  choose(w.m.options.dataDir, {});
  choose(w.m.options.dataDir, { enabled: [`${REVIEW}/opencode/mcp/tickets`] }, OTHER);
  await w.mgr.rebuildAndPublish();
  await add(w.mgr, 'lint');
  w.running.push(w.server('tickets', false, OTHER));
  w.m.push({ 'review/scripts/check.sh': 'echo 2\n' });
  assert.deepEqual((await w.automatic())[1], []);
  w.running.push(w.server('lint', true));
  w.m.push({ 'review/scripts/check.sh': 'echo 3\n' });
  assert.equal((await w.automatic())[1].length, 1);
});

test('a rule of an addition comes with it', async (t) => {
  const m = await codeOn(t, { [RULE]: ruleText(true, 'Be kind.') });
  await add(m.mgr, 'always');
  assert.ok(sessionIds(m.mgr.paths, m.root, PROJECT, store(m.options).of(PROJECT)).includes(`${REVIEW}/rules/always.mdc`));
  assert.equal(loadAll(m.mgr, m.root).active.rules.length, 0);
});
