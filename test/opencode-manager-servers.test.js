'use strict';

// The MCP servers of a managed repository (request 75): paused when an update changes their entry of opencode/mcp.json,
// their diff and marks, and the automatic update that asks before it restarts one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const codeVersions = require('../lib/codeVersions');
const pausing = require('../lib/pausing');
const { makeGit } = require('../lib/git');
const managerLib = require('../opencode/manager');
const { git, writeFile } = require('./helpers');
const { commitAs, makeManager, idsOf, pluginDirOf } = require('./opencode-helpers');

const FILE = 'review/opencode/mcp.json';
const CURSOR = 'review/mcp.json';
const AGENT = 'review/opencode/agents/reviewer.md';
const LINT = 'team-test:review/mcp/lint';
const TICKETS = 'team-test:review/mcp/tickets';
const ROOTED = { type: 'local', command: ['node', '${CURSOR_PLUGIN_ROOT}/scripts/check.sh'] };
const NPX = { type: 'local', command: ['npx', 'tickets'], environment: { KEY: '${env:KEY}' } };
const file = (lint = ROOTED, tickets = NPX, more = {}) => JSON.stringify({ servers: { lint, tickets, ...more } }, null, 2);
const changed = (entry, word) => ({ ...entry, command: [...entry.command, word] });
const agentText = (body) => `---\nname: reviewer\nmode: subagent\n---\n${body}\n`;

async function withServers(t, files = { [FILE]: file() }) {
  const m = await makeManager(t, files);
  git(['config', 'user.name', 'Me'], m.clone);
  git(['config', 'user.email', 'me@example.com'], m.clone);
  return m;
}

const update = async (m, files) => {
  m.push(files);
  await m.mgr.syncNow();
};
const published = (m) => idsOf(m.mgr).filter((id) => id.includes('/mcp/')).map((id) => id.split('/').at(-1));
const rowOf = async (m, id = LINT, mgr = m.mgr) => {
  const state = await mgr.getState();
  const plugin = state.plugins.find((p) => p.name === 'review');
  return { state, plugin, row: [...plugin.items, ...plugin.unsupported].find((i) => i.id === id) };
};
const pausedOf = async (m, id = LINT) => (await rowOf(m, id)).row.paused?.reason;
const recordOf = (m) => {
  const dir = path.join(m.mgr.paths.root, 'accepted');
  return path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith('.json')));
};

test('a changed server is not published, its neighbour is, and accepting brings it back', async (t) => {
  const m = await withServers(t);
  assert.deepEqual(published(m), ['lint', 'tickets']);
  const next = changed(ROOTED, 'two');
  await update(m, { [FILE]: file(next) });
  assert.deepEqual(published(m), ['tickets']);
  const { row, plugin } = await rowOf(m);
  assert.deepEqual([row.paused.reason, row.published, plugin.pausedCount], ['changed', false, 1]);

  const shown = await m.mgr.getDiff({ id: LINT });
  const text = (entry) => `${JSON.stringify({ lint: entry }, null, 2)}\n`;
  assert.deepEqual(
    [shown.before, shown.after, shown.status, shown.path, shown.componentKey],
    [text(ROOTED), text(next), 'modified', 'opencode/mcp.json', row.paused.componentKey],
  );

  // ticking the plugin accepts nothing that is paused
  await m.mgr.toggleItem({ id: 'team-test:review', checked: true });
  assert.deepEqual(published(m), ['tickets']);

  // an update that arrives while the changes are shown is not accepted with them
  await update(m, { [FILE]: file(changed(ROOTED, 'three')) });
  await assert.rejects(() => m.mgr.acceptPaused({ ids: [LINT], expectedKeys: { [LINT]: shown.componentKey } }), (e) => e.code === 'stale');
  assert.deepEqual(published(m), ['tickets']);
  await m.mgr.acceptPaused({ ids: [LINT] });
  assert.deepEqual(published(m), ['lint', 'tickets']);
});

test('an entry whose Cursor server is in no commit is not published', async (t) => {
  const m = await withServers(t);
  await update(m, { [FILE]: file(ROOTED, NPX, { extra: NPX }) });
  const cursor = JSON.parse(fs.readFileSync(path.join(m.clone, CURSOR), 'utf8'));
  cursor.mcpServers.extra = { command: 'npx', args: ['extra'] };
  fs.writeFileSync(path.join(m.clone, CURSOR), JSON.stringify(cursor)); // by hand, in the clone
  await m.mgr.syncNow();
  assert.ok((await rowOf(m, 'team-test:review/mcp/extra')).row, 'it is in the tree');
  assert.deepEqual(published(m), ['lint', 'tickets']);
});

test('an added server waits, and a first tick of its plugin accepts it', async (t) => {
  const m = await withServers(t, {});
  await update(m, { [FILE]: file() });
  assert.deepEqual(published(m), []);
  assert.equal(await pausedOf(m), 'added');
  const shown = await m.mgr.getDiff({ id: LINT });
  assert.deepEqual([shown.before, shown.status], ['', 'added']);

  await m.mgr.toggleItem({ id: 'team-test:review', checked: false });
  await m.mgr.toggleItem({ id: 'team-test:review', checked: true });
  assert.deepEqual(published(m), ['lint', 'tickets']);
});

test('only the last accepted version counts, and a server that was gone waits again', async (t) => {
  const m = await withServers(t);
  await update(m, { [FILE]: file(changed(ROOTED, 'B')) });
  await m.mgr.acceptPaused({ ids: [LINT] });
  await update(m, { [FILE]: file() });
  assert.equal(await pausedOf(m), 'changed');
  assert.match((await m.mgr.getDiff({ id: LINT })).before, /"B"/);
  await m.mgr.acceptPaused({ ids: [LINT] });

  await update(m, { [FILE]: JSON.stringify({ servers: { tickets: NPX } }) });
  await update(m, { [FILE]: file() });
  assert.equal(await pausedOf(m), 'added');
  assert.equal(await pausedOf(m, TICKETS), undefined, 'the one that stayed, written otherwise');
});

test('upgrade: the servers of a ticked plugin wait, and a changed agent still does', async (t) => {
  const m = await withServers(t, { [FILE]: file(), [AGENT]: agentText('Review.') });
  // what the version before wrote: scripts and agents in the record, no server, and a cache without them
  const record = recordOf(m);
  const old = JSON.parse(fs.readFileSync(record, 'utf8'));
  old.accepted = Object.fromEntries(Object.entries(old.accepted).filter(([key]) => !key.startsWith('opencode-server:')));
  old.items = Object.fromEntries(Object.entries(old.items).map(([clone, items]) => [
    clone, Object.fromEntries(Object.entries(items).filter(([key]) => !key.includes('#'))),
  ]));
  fs.writeFileSync(record, JSON.stringify(old));
  m.push({ [AGENT]: agentText('Do anything.') });
  git(['fetch', '-q'], m.clone);
  const commit = git(['rev-parse', 'origin/main'], m.clone);
  const empty = { plugins: [{ id: 'review', path: 'review', whole: [], scripts: [], items: [] }] };
  fs.writeFileSync(path.join(m.mgr.paths.codeCacheDir, `${m.key}.json`), JSON.stringify({ version: 4, commits: { [commit]: empty } }));

  const mgr = managerLib.createManager(m.options);
  await mgr.syncNow();
  assert.equal((await rowOf(m, LINT, mgr)).row.paused.reason, 'added');
  assert.equal((await rowOf(m, TICKETS, mgr)).row.paused.reason, 'added');
  assert.equal((await rowOf(m, 'team-test:review/agents/reviewer.md', mgr)).row.paused.reason, 'changed');
  assert.deepEqual(published(m), []);
});

test('an executable opencode/mcp.json is not a script: its accepted servers run, a changed one waits', async (t) => {
  const m = await withServers(t, {});
  const commit = (text) => {
    writeFile(m.work, FILE, text);
    if (process.platform !== 'win32') {
      fs.chmodSync(path.join(m.work, FILE), 0o755);
    }
    git(['add', FILE], m.work);
    git(['update-index', '--chmod=+x', FILE], m.work);
    commitAs(m.work, 'Alice', 'alice@example.com', 'change');
    git(['push', '-q', 'origin', 'main'], m.work);
  };
  commit(file());
  await m.mgr.syncNow();
  await m.mgr.acceptPaused({ ids: [LINT, TICKETS] });
  assert.match(git(['ls-files', '-s', FILE], m.clone), /^100755 /);
  assert.deepEqual(published(m), ['lint', 'tickets']);
  commit(file(changed(ROOTED, 'two')));
  await m.mgr.syncNow();
  assert.deepEqual(published(m), ['tickets']);
  assert.deepEqual((await m.mgr.getState()).pausedScripts, []);
});

test('the user\'s own commit waits for nothing; a teammate\'s entry that it only gives its Cursor server does', async (t) => {
  const m = await withServers(t);
  await update(m, { [FILE]: file(ROOTED, NPX, { extra: NPX }) });
  writeFile(m.clone, FILE, file(changed(ROOTED, 'mine'), NPX, { extra: NPX }));
  commitAs(m.clone, 'Me', 'me@example.com', 'mine');
  await m.mgr.rebuildAndPublish();
  assert.deepEqual(published(m), ['lint', 'tickets']);
  assert.equal(await pausedOf(m), undefined);

  const cursor = JSON.parse(fs.readFileSync(path.join(m.clone, CURSOR), 'utf8'));
  cursor.mcpServers.extra = { command: 'npx' };
  writeFile(m.clone, CURSOR, JSON.stringify(cursor));
  commitAs(m.clone, 'Me', 'me@example.com', 'the Cursor server');
  await m.mgr.rebuildAndPublish();
  assert.equal(await pausedOf(m, 'team-test:review/mcp/extra'), 'added');
  assert.deepEqual(published(m), ['lint', 'tickets']);
});

test('for Cursor\'s kinds, a change of opencode/mcp.json pauses nothing', async (t) => {
  const m = await withServers(t);
  const run = makeGit('git');
  const codeOfHead = async () => (await codeVersions.codeOf({ run, repoDir: m.clone, rev: 'HEAD' })).code;
  const record = pausing.baselineRecord([{ cloneKey: m.key, commit: 'x', code: await codeOfHead() }]);
  writeFile(m.clone, FILE, file(changed(ROOTED, 'two')));
  commitAs(m.clone, 'Alice', 'alice@example.com', 'change');
  const code = await codeOfHead();
  const eff = new Map([['review', { active: true, included: new Set(['review/mcp/lint', 'review/mcp/tickets']) }]]);
  assert.equal(pausing.pausedItems({ code, record, eff, prefix: '' }).paused.size, 0);
  assert.equal(pausing.pausedItems({ code, record, eff, prefix: '', kinds: managerLib.OPENCODE_PAUSING_KINDS }).paused.size, 2);
});

test('marks follow the entry of opencode/mcp.json, not Cursor\'s file, and show that entry alone', async (t) => {
  const m = await withServers(t);
  const seen = path.join(m.mgr.paths.seenDir, `${m.key}.json`);
  await m.mgr.getState();
  // a record of the version before: no server, and no kind for them
  const record = JSON.parse(fs.readFileSync(seen, 'utf8'));
  record.kinds = record.kinds.filter((kind) => kind !== 'openCodeServer');
  delete record.items['review/mcp/lint'];
  delete record.items['review/mcp/tickets'];
  fs.writeFileSync(seen, JSON.stringify(record));
  const mgr = managerLib.createManager(m.options);
  const markOf = async (id = LINT) => (await rowOf(m, id, mgr)).row.mark;
  assert.equal(await markOf(), null);
  assert.equal(JSON.parse(fs.readFileSync(seen, 'utf8')).items['review/mcp/lint'].path, FILE);

  const cursor = JSON.parse(fs.readFileSync(path.join(m.clone, CURSOR), 'utf8'));
  cursor.mcpServers.lint = { url: 'http://127.0.0.1:9/elsewhere' };
  m.push({ [CURSOR]: JSON.stringify(cursor) });
  await mgr.syncNow();
  assert.equal(await markOf(), null);

  const next = changed(ROOTED, 'two');
  m.push({ [FILE]: file(next) });
  await mgr.syncNow();
  assert.deepEqual([await markOf(), await markOf(TICKETS)], ['updated', null]);
  const shown = await mgr.getItemChanges({ id: LINT });
  const text = (entry) => `${JSON.stringify({ lint: entry }, null, 2)}\n`;
  assert.deepEqual(shown.files, [{ path: 'mcp.json', before: text(ROOTED), after: text(next), status: 'modified' }]);
  assert.equal(shown.note, '');
  assert.match(shown.about, /last by Alice/);
  assert.equal((await rowOf(m, TICKETS, mgr)).row.last.author, 'Alice');

  // the user's own commit is not news to them
  git(['pull', '-q', 'origin', 'main'], m.work);
  writeFile(m.work, FILE, file(next, changed(NPX, 'mine')));
  commitAs(m.work, 'Me', 'me@example.com', 'mine');
  git(['push', '-q', 'origin', 'main'], m.work);
  await mgr.syncNow();
  assert.deepEqual([await markOf(TICKETS), (await rowOf(m, TICKETS, mgr)).row.last.author], [null, 'Me']);

  m.push({ [FILE]: JSON.stringify({ servers: { tickets: NPX } }) });
  await mgr.syncNow();
  assert.equal((await mgr.getState()).repositories[0].updates.removed, 1, 'as an agent whose OpenCode version is gone');
});

test('a folder that Python writes in a snapshot keeps the snapshot, another added file does not', async (t) => {
  const m = await withServers(t);
  const dir = pluginDirOf(m.mgr, m.key, 'review');
  writeFile(dir, 'scripts/__pycache__/check.pyc', 'x');
  await m.mgr.rebuildAndPublish();
  assert.equal(pluginDirOf(m.mgr, m.key, 'review'), dir);
  writeFile(dir, 'scripts/data.db', 'x');
  await m.mgr.rebuildAndPublish();
  assert.notEqual(pluginDirOf(m.mgr, m.key, 'review'), dir);
});

// A manager whose projects run the servers `running`, and an automatic sync that is not skipped for being recent.
async function watching(t) {
  const m = await withServers(t);
  const server = (name, usesPluginRoot) => ({ repoKey: m.key, id: `team-test:review/mcp/${name}`, name, usesPluginRoot });
  const running = [];
  const mgr = managerLib.createManager({ ...m.options, runningServers: async () => running });
  const state = path.join(mgr.paths.stateDir, `${m.key}.json`);
  const automatic = async (how = { timed: true }) => {
    const saved = JSON.parse(fs.readFileSync(state, 'utf8'));
    fs.writeFileSync(state, JSON.stringify({ ...saved, at: '2000-01-01T00:00:00Z' }));
    const answer = await mgr.syncNow(how);
    return [answer.results[0].kind, answer.questions];
  };
  return { m, mgr, server, running, automatic };
}

const skill = (body) => ({ 'review/skills/code-review/SKILL.md': `---\nname: code-review\ndescription: d\n---\n${body}\n` });

test('an automatic update that would restart a running server waits and asks once; a sync that is asked for installs', async (t) => {
  const { m, mgr, server, running, automatic } = await watching(t);
  running.push(server('lint', true), server('tickets', false));
  const before = git(['rev-parse', 'HEAD'], m.clone);
  const dir = pluginDirOf(mgr, m.key, 'review');
  m.push(skill('one'));
  assert.deepEqual(await automatic(), ['waiting', [{
    repoKey: m.key, text: 'Team plugins: an update of team-test restarts the MCP server lint, which stops what it is doing.',
  }]]);
  assert.deepEqual(await automatic({ startup: true }), ['waiting', []]);
  assert.deepEqual([git(['rev-parse', 'HEAD'], m.clone), pluginDirOf(mgr, m.key, 'review')], [before, dir], 'nothing installed');
  const [repo] = (await mgr.getState()).repositories;
  assert.deepEqual([repo.kind, repo.text, repo.restarts], ['waiting', 'Update available', ['lint']]);

  const answer = await mgr.syncNow({ repoKeys: [m.key] });
  assert.deepEqual([answer.results[0].kind, answer.questions], ['updated', []]);
  assert.equal((await mgr.getState()).repositories[0].restarts, undefined);
});

test('an automatic update that touches no running server does not wait', async (t) => {
  const { m, server, running, automatic } = await watching(t);
  m.push(skill('one'));
  assert.deepEqual(await automatic(), ['updated', []], 'no server runs');
  running.push(server('tickets', false));
  m.push(skill('two'));
  assert.deepEqual(await automatic(), ['updated', []], 'it takes nothing from the plugin\'s folder');
  running.splice(0, 1, server('lint', true));
  m.push({ 'docs/skills/write-readme/SKILL.md': '---\nname: write-readme\ndescription: d\n---\nnew\n' });
  assert.deepEqual(await automatic(), ['updated', []], 'that plugin is not ticked');
});

test('an automatic update that changes or removes the entry of a running server waits', async (t) => {
  const { m, server, running, automatic } = await watching(t);
  running.push(server('tickets', false));
  m.push({ [FILE]: file(ROOTED, changed(NPX, 'two')) });
  const [kind, questions] = await automatic();
  assert.deepEqual([kind, questions.length], ['waiting', 1]);
  assert.match(questions[0].text, /the MCP server tickets,/);
  m.push({ [FILE]: JSON.stringify({ servers: { lint: ROOTED } }) });
  assert.equal((await automatic())[0], 'waiting');
  running.push(server('lint', true));
  const [, asked] = await automatic();
  assert.deepEqual(asked, [], 'once a day');
});

test('an automatic update that takes a running server away outside opencode/mcp.json waits', async (t) => {
  const { m, server, running, automatic } = await watching(t);
  running.push(server('tickets', false));
  const cursor = JSON.parse(fs.readFileSync(path.join(m.work, CURSOR), 'utf8'));
  const { tickets: _gone, ...others } = cursor.mcpServers;
  m.push({ [CURSOR]: JSON.stringify({ mcpServers: others }) });
  assert.equal((await automatic())[0], 'waiting', 'its Cursor server is gone');
  const list = '.cursor-plugin/marketplace.json';
  const marketplace = JSON.parse(fs.readFileSync(path.join(m.work, list), 'utf8'));
  m.push({ [CURSOR]: JSON.stringify(cursor), [list]: JSON.stringify({ ...marketplace, plugins: marketplace.plugins.filter((p) => p.name !== 'review') }) });
  assert.equal((await automatic())[0], 'waiting', 'its plugin is gone');
  const manifest = 'review/.cursor-plugin/plugin.json';
  const own = fs.readFileSync(path.join(m.work, manifest), 'utf8');
  m.push({ [list]: JSON.stringify(marketplace), [manifest]: JSON.stringify({ ...JSON.parse(own), name: 'renamed' }) });
  assert.equal((await automatic())[0], 'waiting', 'its plugin has another name, which is not ticked');
  m.push({ [manifest]: own });
  assert.equal((await automatic())[0], 'updated', 'all is back');
});

test('a sync whose answer nobody reads leaves the question for the next one', async (t) => {
  const { m, server, running, automatic } = await watching(t);
  running.push(server('lint', true));
  m.push(skill('one'));
  assert.deepEqual(await automatic({ startup: true, ask: false }), ['waiting', []]);
  const [kind, questions] = await automatic();
  assert.deepEqual([kind, questions.length], ['waiting', 1]);
});

test('an automatic sync follows a branch that the user changed, without a question', async (t) => {
  const { m, server, running, automatic } = await watching(t);
  running.push(server('lint', true));
  git(['push', '-q', 'origin', 'main:wide'], m.work);
  const config = JSON.parse(fs.readFileSync(m.options.configFile, 'utf8'));
  config.repositories = config.repositories.map((entry) => ({ url: entry.url || entry, branch: 'wide' }));
  fs.writeFileSync(m.options.configFile, JSON.stringify(config));
  assert.deepEqual(await automatic(), ['switched', []]);
});

test('the question names several servers', async (t) => {
  const { m, server, running, automatic } = await watching(t);
  running.push(server('lint', true), server('tickets', true));
  m.push(skill('one'));
  const [, [question]] = await automatic();
  assert.equal(question.text, 'Team plugins: an update of team-test restarts the MCP servers lint and tickets, which stops what they are doing.');
});
