'use strict';

// An automatic update that waits because of what it does to a connected server without changing its files: the plugins of
// the marketplace, the ticks that follow them and the server's default branch (request 83).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { headOf } = require('../lib/checkout');
const mcpServers = require('../opencode/servers');
const { git, writeFile, commitAll } = require('./helpers');
const { idsOf, pluginDirOf, SKILL, skillChange, watching, pinBranch, loadAll, PROJECT, choose } = require('./opencode-helpers');

const LIST = '.cursor-plugin/marketplace.json';
const MANIFEST = 'review/.cursor-plugin/plugin.json';
const REVIEW = { name: 'review', source: './review' };
const DOCS = { name: 'docs', source: './docs' };
const listOf = (plugins, more = {}) => ({ [LIST]: JSON.stringify({ name: 'team-test', plugins, ...more }) });

// `docs` ticked too, and the server `lint`, which runs from the folder of `review`, connected.
async function ticked(t, { docs = true, running: names = [['lint', true]] } = {}) {
  const w = await watching(t);
  if (docs) {
    await w.mgr.toggleItem({ id: 'team-test:docs', checked: true });
  }
  w.running.push(...names.map(([name, rooted]) => w.server(name, rooted)));
  return w;
}

const headOfClone = (m) => git(['rev-parse', 'HEAD'], m.clone);
// The command of `lint` as a project runs it.
const command = (mgr, root) => {
  const item = loadAll(mgr, root).active.servers.find((i) => i.id === 'team-test:review/opencode/mcp/lint');
  return mcpServers.expandServer(item.server, { pluginDir: mcpServers.pluginDirOf(item.file) }).server.command;
};

test('a change in the plugin of a connected server: startup and timed syncs wait, and ask once', async (t) => {
  const { m, mgr, automatic } = await ticked(t);
  const before = () => [headOfClone(m), pluginDirOf(mgr, m.key, 'review'), command(mgr, m.root)];
  const [head, dir, ran] = before();
  m.push({ 'review/notes.md': 'new\n' });
  const [kind, questions] = await automatic({ startup: true });
  assert.deepEqual([kind, questions.map((q) => q.text)], ['waiting', [
    'Team plugins: an update of team-test restarts the MCP server lint, which stops what it is doing.',
  ]]);
  assert.deepEqual(await automatic(), ['waiting', []]);
  assert.deepEqual(before(), [head, dir, ran], 'nothing installed');

  assert.equal((await mgr.syncNow({ repoKeys: [m.key] })).results[0].kind, 'updated');
  assert.notEqual(headOfClone(m), head);
  assert.notEqual(pluginDirOf(mgr, m.key, 'review'), dir);
  assert.notDeepEqual(command(mgr, m.root), ran);
});

// Each plugin has its own snapshot: what happens to another one leaves the server's folder where it is.
test('another plugin that leaves the marketplace, comes back or is renamed leaves the server as it is', async (t) => {
  const { m, mgr, automatic } = await ticked(t);
  const dir = pluginDirOf(mgr, m.key, 'review');
  const ran = command(mgr, m.root);
  const installs = async (files, why) => {
    m.push(files);
    assert.deepEqual(await automatic(), ['updated', []], why);
    assert.deepEqual([pluginDirOf(mgr, m.key, 'review'), command(mgr, m.root)], [dir, ran], why);
  };
  await installs(listOf([REVIEW]), 'it leaves');
  await installs(listOf([REVIEW, DOCS]), 'and comes back');
  fs.rmSync(path.join(m.work, 'docs', '.cursor-plugin'), { recursive: true });
  await installs({}, 'its manifest goes');
  await installs(listOf([REVIEW, { name: 'guides', source: './docs' }], { renamed: { docs: 'guides' } }), 'it is renamed');
});

test('another plugin that the marketplace takes from another folder does not move the server', async (t) => {
  const { m, mgr, automatic } = await ticked(t);
  const skill = (body) => `---\nname: write-readme\ndescription: d\n---\n${body}\n`;
  m.push({ 'guides/skills/write-readme/SKILL.md': skill('GUIDES') });
  await mgr.syncNow();
  const dir = pluginDirOf(mgr, m.key, 'review');
  m.push(listOf([REVIEW, { name: 'docs', source: './guides' }]));
  assert.equal((await automatic())[0], 'updated');
  assert.equal(pluginDirOf(mgr, m.key, 'review'), dir);
  assert.match(m.read('docs', 'skills/write-readme/SKILL.md'), /GUIDES/);
});

test('the server\'s own plugin that the marketplace takes from another folder moves the server', async (t) => {
  const { m, mgr, automatic } = await ticked(t);
  fs.cpSync(path.join(m.work, 'review'), path.join(m.work, 'checks'), { recursive: true });
  m.push({});
  await mgr.syncNow();
  m.push(listOf([{ ...REVIEW, source: './checks' }, DOCS]));
  assert.equal((await automatic())[0], 'waiting');
});

test('a rename record that brings an old tick back to a plugin ticks it', async (t) => {
  const { m, mgr, automatic } = await ticked(t, { docs: false, running: [] });
  choose(m.options.dataDir, { enabled: ['team-test:review', 'team-test:guides'] });
  await mgr.rebuildAndPublish();
  const docs = () => idsOf(mgr).filter((id) => id.startsWith('team-test:docs/')).length;
  assert.equal(docs(), 0);
  m.push(listOf([REVIEW, DOCS], { renamed: { guides: 'docs' } }));
  assert.equal((await automatic())[0], 'updated'); // no server is connected
  assert.ok(docs() > 0);
});

test('a plugin with a slash in its name keeps its server through an update of something else', async (t) => {
  const { m, mgr, running, automatic } = await ticked(t, { docs: false, running: [] });
  const own = JSON.parse(fs.readFileSync(path.join(m.work, MANIFEST), 'utf8'));
  m.push({ ...listOf([{ name: '@team/review', source: './review' }]), [MANIFEST]: JSON.stringify({ ...own, name: '@team/review' }) });
  await mgr.syncNow();
  await mgr.toggleItem({ id: 'team-test:@team/review', checked: true });
  const id = idsOf(mgr).find((one) => one.endsWith('/mcp/tickets'));
  running.push({ repoKey: m.key, id, name: 'tickets', usesPluginRoot: false, project: PROJECT });
  m.push({ 'README.md': 'new\n' });
  assert.deepEqual(await automatic(), ['updated', []]);
});

test('a server that runs in a project that is not the default\'s waits for a change in its plugin, not in another', async (t) => {
  const { m, mgr, running, server, automatic } = await ticked(t, { docs: false, running: [] });
  const OTHER = 'o'.repeat(64);
  await mgr.toggleItem({ project: OTHER, id: 'team-test:review', checked: true });
  choose(m.options.dataDir, { enabled: ['team-test:docs'] }); // the project of the other tests has the other plugin
  await mgr.rebuildAndPublish();
  running.push(server('lint', true, OTHER));
  m.push({ 'docs/notes.md': 'new\n' });
  assert.deepEqual(await automatic(), ['updated', []]);
  m.push({ 'review/notes.md': 'new\n' });
  assert.equal((await automatic())[0], 'waiting');
});

test('what leaves the plugins and the server as they are does not wait', async (t) => {
  const { m, mgr, running, server, automatic } = await ticked(t, { docs: false });
  const installs = async (files, why) => {
    m.push(files);
    assert.deepEqual(await automatic(), ['updated', []], why);
  };
  await installs(listOf([{ ...REVIEW, description: 'new' }, DOCS]), 'a description');
  await installs(listOf([DOCS, REVIEW]), 'another order');
  await installs(listOf([REVIEW]), 'an unticked plugin leaves');
  await installs(listOf([REVIEW, DOCS]), 'and comes back');

  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  running.splice(0, 1, server('tickets', false));
  await installs(listOf([REVIEW]), 'no server runs from a plugin folder');
  running.length = 0;
  await installs(listOf([REVIEW, DOCS]), 'no server runs');
  running.push(server('lint', true));
  await installs({ [LIST]: JSON.stringify({ name: 'another-name', plugins: [REVIEW, DOCS] }) }, 'another marketplace name');
});

test('a server is compared with the commits: a skill added by hand and ticked in the clone does not make updates ask', async (t) => {
  const { m, mgr, automatic } = await ticked(t, { docs: false });
  writeFile(m.clone, 'docs/skills/mine/SKILL.md', '---\nname: mine\ndescription: d\n---\nm\n');
  await mgr.toggleItem({ id: 'team-test:docs/skills/mine', checked: true });
  m.push({ 'README.md': 'new\n' });
  assert.deepEqual(await automatic(), ['updated', []]);
});

test('a renamed plugin waits for a server that does not run from its folder', async (t) => {
  const { m, automatic } = await ticked(t, { docs: false, running: [['tickets', false]] });
  const own = JSON.parse(fs.readFileSync(path.join(m.work, MANIFEST), 'utf8'));
  m.push({ ...listOf([{ name: 'checks', source: './review' }, DOCS], { renamed: { review: 'checks' } }), [MANIFEST]: JSON.stringify({ ...own, name: 'checks' }) });
  assert.equal((await automatic())[0], 'waiting');
});

test('a server that the ticks do not reach any more after the update waits', async (t) => {
  const { m, mgr, automatic } = await ticked(t, { docs: false, running: [['tickets', false]] });
  // the settings still name the plugin as it was before: only the record says which one that is
  m.push(listOf([REVIEW, DOCS], { renamed: { checks: 'review' } }));
  await mgr.syncNow();
  choose(m.options.dataDir, { enabled: ['team-test:checks'] });
  await mgr.rebuildAndPublish();
  m.push(listOf([REVIEW, DOCS]));
  assert.equal((await automatic())[0], 'waiting');
});

test('a server that is not ticked any more waits, also when an item of another plugin has its id', async (t) => {
  const { m, mgr, running, automatic } = await ticked(t, { running: [] });
  const own = JSON.parse(fs.readFileSync(path.join(m.work, MANIFEST), 'utf8'));
  const plugins = [{ name: 'docs/opencode/mcp/custom', source: './review' }, DOCS];
  // `review`, still in the settings, reaches the plugin through the record
  m.push({ ...listOf(plugins, { renamed: { review: 'docs/opencode/mcp/custom' } }), [MANIFEST]: JSON.stringify({ ...own, name: 'docs/opencode/mcp/custom' }) });
  await mgr.syncNow();
  const id = 'team-test:docs/opencode/mcp/custom/opencode/mcp/tickets';
  assert.ok(idsOf(mgr).includes(id));
  running.push({ repoKey: m.key, id, name: 'tickets', usesPluginRoot: false, project: PROJECT });
  m.push({ ...listOf(plugins), 'docs/opencode/mcp.json': JSON.stringify({ servers: { 'custom/opencode/mcp/tickets': { type: 'local', command: ['npx'] } } }) });
  assert.equal((await automatic())[0], 'waiting');
});

// The server's default branch becomes `trunk`, with `files` committed on it.
function moveDefault(m, files) {
  git(['checkout', '-q', '-b', 'trunk'], m.work);
  for (const [rel, text] of Object.entries(files)) {
    writeFile(m.work, rel, text);
  }
  if (Object.keys(files).length > 0) {
    commitAll(m.work, 'trunk');
  }
  git(['push', '-q', 'origin', 'trunk'], m.work);
  git(['symbolic-ref', 'HEAD', 'refs/heads/trunk'], path.join(m.root, 'team.git'));
}

test('another default branch waits like an update and asks once; a sync that is asked for switches', async (t) => {
  const { m, mgr, automatic } = await ticked(t, { docs: false });
  const [head, dir] = [headOf(m.clone), pluginDirOf(mgr, m.key, 'review')];
  moveDefault(m, skillChange('TRUNK'));
  const [kind, questions] = await automatic();
  assert.deepEqual([kind, questions.length], ['waiting', 1]);
  assert.deepEqual(await automatic({ startup: true }), ['waiting', []]);
  assert.deepEqual([headOf(m.clone), pluginDirOf(mgr, m.key, 'review')], [head, dir]);
  const [repo] = (await mgr.getState()).repositories;
  assert.deepEqual([repo.kind, repo.text, repo.onBranch, repo.requestedBranch], ['waiting', 'Update available', 'main', 'trunk']);

  assert.equal((await mgr.syncNow({ repoKeys: [m.key] })).results[0].kind, 'switched');
  assert.match(m.read('review', SKILL.slice('review/'.length)), /TRUNK/);
});

test('a default branch that is only renamed switches without a question', async (t) => {
  const { m, automatic } = await ticked(t, { docs: false });
  moveDefault(m, {});
  git(['push', '-q', 'origin', ':main'], m.work);
  assert.deepEqual(await automatic(), ['switched', []]);
});

test('a branch that the settings name is switched to without a question, whatever it holds', async (t) => {
  const { m, automatic } = await ticked(t, { docs: false });
  moveDefault(m, skillChange('TRUNK'));
  pinBranch(m, 'trunk');
  assert.deepEqual(await automatic(), ['switched', []]);
});
