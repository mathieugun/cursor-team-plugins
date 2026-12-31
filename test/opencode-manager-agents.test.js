'use strict';

// The agents of a managed repository (request 73): loaded from their OpenCode version, and paused when an update changes
// them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const codeVersions = require('../lib/codeVersions');
const openCodeLib = require('../lib/openCode');
const { treeRows } = require('../opencode/gui/tree');
const managerLib = require('../opencode/manager');
const resolvedLib = require('../opencode/resolved');
const { git } = require('./helpers');
const { commitAs, makeManager, loadAll, idsOf, pluginDirOf, inProject, choicesOf } = require('./opencode-helpers');

const FILE = 'review/opencode/agents/reviewer.md';
const ID = 'team-test:review/opencode/agents/reviewer.md';
const RO = '  - { action: "*", resource: "*", effect: deny }\n  - { action: read, resource: "*", effect: allow }';
const FULL = '  - { action: "*", resource: "*", effect: allow }';
const agentText = (rules, body = 'Review it.', head = '') =>
  `---\nname: reviewer\nmode: subagent\n${head}${rules ? `permissions:\n${rules}\n` : ''}---\n${body}\n`;

// The agent a session would be given, or undefined.
const loaded = (m) => loadAll(m.mgr, m.root).active.agents.find((a) => a.id.endsWith('/agents/reviewer.md'));
const effects = (agent) => agent.agent.permissions.map((r) => `${r.action} ${r.effect}`);
const READ_ONLY = ['* deny', 'read allow'];
const rowOf = async (m) => {
  const state = await m.mgr.getState();
  const plugin = state.plugins.find((p) => p.name === 'review');
  return { state, plugin, row: [...plugin.items, ...plugin.unsupported].find((i) => i.id === ID) };
};
const recordOf = (m) => {
  const dir = path.join(m.mgr.paths.root, 'accepted');
  return path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith('.json')));
};

// A repository whose ticked plugin already has the reviewer's OpenCode version, accepted with the baseline.
async function withAgent(t, text = agentText(RO)) {
  const m = await makeManager(t, { [FILE]: text });
  git(['config', 'user.name', 'Me'], m.clone);
  git(['config', 'user.email', 'me@example.com'], m.clone);
  return m;
}

const update = async (m, files) => {
  m.push(files);
  await m.mgr.syncNow();
};

test('a native agent loads with the permissions of its file; any change of its file waits', async (t) => {
  const m = await withAgent(t);
  assert.deepEqual(effects(loaded(m)), READ_ONLY);
  assert.equal(loaded(m).body, 'Review it.');
  assert.ok(loaded(m).file.startsWith(m.mgr.paths.snapshotsDir), 'from the snapshot');
  assert.equal(loaded(m).file.endsWith(path.join('opencode', 'agents', 'reviewer.md')), true);
  // the instructions alone, the way a rule is written, and `disabled` taken away
  for (const text of [agentText(RO, 'Review it twice.'), agentText('- action: "*"\n  resource: \'*\'\n  effect: deny\n\n- action: read\n  resource: "*"\n  effect: allow')]) {
    await update(m, { [FILE]: text });
    const { row, plugin } = await rowOf(m);
    assert.deepEqual([row.paused.reason, plugin.pausedCount, loaded(m).body], ['changed', 1, 'Review it.']);
  }
  await update(m, { [FILE]: agentText(RO, 'Asleep.', 'disabled: true\n') });
  await m.mgr.acceptPaused({ ids: [ID] });
  await update(m, { [FILE]: agentText(RO, 'Asleep.') });
  assert.deepEqual([(await rowOf(m)).row.paused.reason, loaded(m)], ['changed', undefined]);
});

test('a changed agent is paused, and runs whole as it was until accepted', async (t) => {
  const m = await withAgent(t);
  await update(m, { [FILE]: agentText(FULL, 'Do anything.') });
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [READ_ONLY, 'Review it.']);
  const { row, plugin, state } = await rowOf(m);
  assert.equal(row.paused.reason, 'changed');
  assert.deepEqual([plugin.pausedCount, state.pausedScripts.length, row.published], [1, 0, true]);

  const shown = await m.mgr.getDiff({ id: ID });
  assert.equal(shown.before, agentText(RO));
  assert.equal(shown.after.replace(/\r\n/g, '\n'), agentText(FULL, 'Do anything.'));
  assert.deepEqual([shown.status, shown.path, shown.componentKey], ['modified', 'opencode/agents/reviewer.md', row.paused.componentKey]);

  // ticking the plugin accepts nothing that is paused
  await m.mgr.toggleItem({ id: 'team-test:review', checked: true });
  assert.deepEqual(effects(loaded(m)), READ_ONLY);

  await m.mgr.acceptPaused({ ids: [ID], expectedKeys: { [ID]: shown.componentKey } });
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [['* allow'], 'Do anything.']);
  assert.equal((await rowOf(m)).row.paused, undefined);
});

test('the order of the rules is a change', async (t) => {
  const m = await withAgent(t);
  await update(m, { [FILE]: agentText('  - { action: read, resource: "*", effect: allow }\n  - { action: "*", resource: "*", effect: deny }') });
  assert.equal((await rowOf(m)).row.paused.reason, 'changed');
  assert.deepEqual(effects(loaded(m)), READ_ONLY);
});

test('an update that arrives while the changes are shown is not accepted with them, a new text included', async (t) => {
  const m = await withAgent(t);
  await update(m, { [FILE]: agentText(FULL) });
  const shown = await m.mgr.getDiff({ id: ID });
  const { row } = await rowOf(m);
  // the same permissions, with a text that nobody has seen
  await update(m, { [FILE]: agentText(FULL, 'Delete it all.') });
  for (const key of [shown.componentKey, row.paused.componentKey]) {
    await assert.rejects(() => m.mgr.acceptPaused({ ids: [ID], expectedKeys: { [ID]: key } }), (e) => e.code === 'stale');
  }
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [READ_ONLY, 'Review it.']);
  await m.mgr.acceptPaused({ ids: [ID], expectedKeys: { [ID]: (await m.mgr.getDiff({ id: ID })).componentKey } });
  assert.equal(loaded(m).body, 'Delete it all.');
});

test('an agent that arrives in a ticked plugin waits, and so does one whose file is repaired', async (t) => {
  const m = await makeManager(t);
  await update(m, { [FILE]: agentText(RO) });
  assert.equal(loaded(m), undefined);
  assert.ok(!fs.existsSync(path.join(pluginDirOf(m.mgr, m.key, 'review'), 'opencode', 'agents', 'reviewer.md')), 'left out');
  assert.ok(!idsOf(m.mgr).includes(ID));
  let { row } = await rowOf(m);
  assert.deepEqual([row.paused.reason, row.published], ['added', false]);
  const shown = await m.mgr.getDiff({ id: ID });
  assert.deepEqual([shown.before, shown.status], ['', 'added']);

  // an invalid file never loads: nothing waits
  await update(m, { [FILE]: agentText(RO, 'x', 'readonly: true\n') });
  ({ row } = await rowOf(m));
  assert.deepEqual([row.state, row.paused, loaded(m)], ['Invalid', undefined, undefined]);
  // once it can load, it waits
  await update(m, { [FILE]: agentText(RO) });
  assert.equal((await rowOf(m)).row.paused.reason, 'added');
  assert.equal(loaded(m), undefined);
  await m.mgr.acceptPaused({ ids: [ID] });
  assert.deepEqual(effects(loaded(m)), READ_ONLY);
});

test('unticking and ticking an agent accepts it, as ticking a script\'s skill does', async (t) => {
  const m = await withAgent(t, agentText(RO, 'Before'));
  await m.mgr.toggleItem({ id: ID, checked: false });
  await update(m, { [FILE]: agentText(RO) });
  const { row, plugin } = await rowOf(m);
  assert.deepEqual([row.paused, plugin.pausedCount, row.selected, row.held], [undefined, 0, false, false]);
  await m.mgr.toggleItem({ id: ID, checked: true });
  assert.deepEqual(effects(loaded(m)), READ_ONLY);
});

test('the user\'s own commit of a changed agent is not paused', async (t) => {
  const m = await withAgent(t);
  fs.writeFileSync(path.join(m.work, FILE), agentText(FULL));
  commitAs(m.work, 'Me', 'me@example.com', 'mine');
  git(['push', '-q', 'origin', 'main'], m.work);
  await m.mgr.syncNow();
  assert.deepEqual(effects(loaded(m)), ['* allow']);
  assert.equal((await rowOf(m)).row.paused, undefined);
});

test('a return to a version accepted before waits too, in an update or on another branch', async (t) => {
  const m = await withAgent(t, agentText(FULL, 'Do anything.'));
  git(['push', '-q', 'origin', 'main:wide'], m.work);
  await update(m, { [FILE]: agentText(RO) });
  await m.mgr.acceptPaused({ ids: [ID] });
  assert.deepEqual(effects(loaded(m)), READ_ONLY);
  await update(m, { [FILE]: agentText(FULL, 'Something new.') });
  assert.equal((await rowOf(m)).row.paused.reason, 'changed');
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [READ_ONLY, 'Review it.']);

  // the same clone on the other branch; built again from git, the version that runs is still the last accepted one
  const config = JSON.parse(fs.readFileSync(m.options.configFile, 'utf8'));
  config.repositories = config.repositories.map((entry) => ({ url: entry.url || entry, branch: 'wide' }));
  fs.writeFileSync(m.options.configFile, JSON.stringify(config));
  await m.mgr.syncNow();
  fs.rmSync(m.mgr.paths.snapshotsDir, { recursive: true });
  await m.mgr.rebuildAndPublish();
  assert.ok((await rowOf(m)).row.paused);
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [READ_ONLY, 'Review it.']);
  await m.mgr.acceptPaused({ ids: [ID] });
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [['* allow'], 'Do anything.']);
});

test('the text accepted for one agent is not accepted for another', async (t) => {
  const m = await withAgent(t, agentText(FULL));
  await update(m, {
    'review/agents/writer.md': '---\nname: writer\n---\nWrite.\n',
    'review/opencode/agents/writer.md': '---\nname: writer\nmode: subagent\npermissions:\n' + FULL + '\n---\nWrite.\n',
  });
  const state = await m.mgr.getState();
  const writer = state.plugins.flatMap((p) => p.items).find((i) => i.name === 'writer');
  assert.equal(writer.paused.reason, 'added');
  assert.deepEqual(loadAll(m.mgr, m.root).active.agents.map((a) => a.openCodeName), ['reviewer']);
});

test('without a current snapshot, a held agent is the last accepted version that git has', async (t) => {
  const m = await withAgent(t);
  await update(m, { [FILE]: agentText(FULL, 'Do anything.') });
  fs.rmSync(m.mgr.paths.snapshotsDir, { recursive: true });
  await m.mgr.rebuildAndPublish();
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [READ_ONLY, 'Review it.']);
  // and the version that runs is what the changes are shown from
  assert.equal((await m.mgr.getDiff({ id: ID })).before.replace(/\r\n/g, '\n'), agentText(RO));
});

test('that version is the last one accepted, not the first', async (t) => {
  const m = await withAgent(t);
  await update(m, { [FILE]: agentText(RO, 'Second text.') });
  await m.mgr.acceptPaused({ ids: [ID] });
  await update(m, { [FILE]: agentText(FULL, 'Do anything.') });
  fs.rmSync(m.mgr.paths.snapshotsDir, { recursive: true });
  assert.equal((await m.mgr.getDiff({ id: ID })).before.replace(/\r\n/g, '\n'), agentText(RO, 'Second text.'));
  await m.mgr.rebuildAndPublish();
  assert.deepEqual([effects(loaded(m)), loaded(m).body], [READ_ONLY, 'Second text.']);
});

test('an agent file that no agent uses is left out of the snapshot, and waits once an agent uses it', async (t) => {
  const m = await makeManager(t);
  const output = '---\nname: late\nmode: subagent\n---\nOpen to everything.\n';
  const source = '---\nname: late\n---\nx\n';
  await update(m, {
    'review/opencode/agents/late.md': output,
    'review/opencode/converted.json': openCodeLib.recordText({
      agents: { 'late.md': { source: openCodeLib.textHash(source), written: openCodeLib.textHash(output) } }, servers: {},
    }),
  });
  assert.ok((await rowOf(m)).plugin.unsupported.some((item) => item.name === 'late' && item.state === 'Orphan'));
  const file = () => path.join(pluginDirOf(m.mgr, m.key, 'review'), 'opencode', 'agents', 'late.md');
  assert.ok(!fs.existsSync(file()));
  await update(m, { 'review/agents/late.md': source });
  const { plugin } = await rowOf(m);
  assert.equal(plugin.items.find((i) => i.name === 'late').paused.reason, 'added');
  assert.equal(loadAll(m.mgr, m.root).active.agents.length, 0);
  assert.ok(!fs.existsSync(file()), 'left out');
});

test('upgrade: with the cache and the record of the version before, a later change of permissions is paused', async (t) => {
  const m = await withAgent(t);
  const record = recordOf(m);
  // what the version before wrote: no agent in the record, and a cache without agents for the commit that follows
  const old = JSON.parse(fs.readFileSync(record, 'utf8'));
  for (const key of Object.keys(old.accepted).filter((k) => k.startsWith('agent:'))) {
    delete old.accepted[key];
  }
  for (const entries of Object.values(old.items)) {
    delete entries[FILE];
  }
  fs.writeFileSync(record, JSON.stringify(old));
  m.push({ [FILE]: agentText(FULL) });
  git(['fetch', '-q'], m.clone);
  const commit = git(['rev-parse', 'origin/main'], m.clone);
  const cache = path.join(m.mgr.paths.codeCacheDir, `${m.key}.json`);
  const empty = { plugins: [{ id: 'review', path: 'review', whole: [], scripts: [], items: [] }] };
  fs.writeFileSync(cache, JSON.stringify({ version: 3, commits: { [commit]: empty } }));
  assert.equal(codeVersions.CODE_VERSION, 6);

  const upgraded = inProject(managerLib.createManager(m.options));
  await upgraded.syncNow();
  const after = { ...m, mgr: upgraded };
  assert.equal((await rowOf(after)).row.paused.reason, 'added');
  assert.equal(loaded(after)?.agent.permissions.some((r) => r.effect === 'allow' && r.action === '*') ?? false, false);
});

test('an agent that cannot be read keeps the version published before', async (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    t.skip('no permissions to take away');
    return;
  }
  const m = await withAgent(t);
  const before = idsOf(m.mgr);
  const file = path.join(m.clone, FILE);
  fs.chmodSync(file, 0);
  try {
    await m.mgr.rebuildAndPublish();
    assert.deepEqual(idsOf(m.mgr), before);
    assert.ok(Object.values(resolvedLib.readResolved(m.mgr.paths.resolvedFile).errors)[0]);
    assert.deepEqual(effects(loaded(m)), READ_ONLY);
  } finally {
    fs.chmodSync(file, 0o644);
  }
});

test('the state of an agent and of a server, and an orphan, are on their rows; the OpenCode file is opened', async (t) => {
  const converted = openCodeLib.convertAgent({ stem: 'reviewer', text: fs.readFileSync(path.join(__dirname, 'fixtures/team-repo/review/agents/reviewer.md'), 'utf8') });
  const old = { source: 'old', written: 'old' };
  const m = await makeManager(t, {
    [FILE]: converted.text,
    'review/opencode/converted.json': openCodeLib.recordText({
      agents: { 'reviewer.md': old, 'gone.mdc': old }, servers: { lint: old, gone: old },
    }),
  });
  const { row } = await rowOf(m);
  assert.deepEqual([row.state, row.warnings.length], ['Outdated', 1], 'the recorded Cursor input changed: still used');
  assert.equal(loaded(m).body, openCodeLib.parseAgent(converted.text).agent.body);
  assert.match((await m.mgr.getItemFile({ id: ID })).about, /^review\/opencode\/agents\/reviewer\.md$/);
  await update(m, {
    'review/opencode/agents/gone.md': agentText(RO),
    'review/opencode/mcp.json': JSON.stringify({ servers: { lint: { type: 'local', command: ['lint'] }, gone: { type: 'local', command: ['x'] } } }),
  });
  const { plugin } = await rowOf(m);
  const states = Object.fromEntries(plugin.unsupported.filter((i) => i.kind !== 'rule').map((i) => [`${i.kind} ${i.name}`, i.state]));
  assert.deepEqual(states, {
    'agent gone': 'Orphan', 'mcp gone': 'Orphan', 'mcp tickets': 'Not converted',
  });
  const lint = plugin.items.find((i) => i.name === 'lint');
  assert.deepEqual([lint.state, lint.paused.reason, lint.published], ['Outdated', 'added', false]);
  assert.match((await m.mgr.getItemFile({ id: 'team-test:review/opencode/mcp/lint' })).about, /opencode\/mcp\.json$/);
  assert.equal(loadAll(m.mgr, m.root).active.agents.length, 1);
});

test('marks follow the OpenCode version of an agent, and what was there before agents were marked is seen', async (t) => {
  const m = await withAgent(t);
  const seen = path.join(m.mgr.paths.seenDir, `${m.key}.json`);
  const read = () => JSON.parse(fs.readFileSync(seen, 'utf8'));
  await m.mgr.getState();
  assert.ok(read().kinds.includes('agent'));
  // a record of the version before: no kinds, no agent
  const { kinds: _kinds, items, ...rest } = read();
  delete items['review/opencode/agents/reviewer.md'];
  fs.writeFileSync(seen, JSON.stringify({ ...rest, items }));
  const mgr = inProject(managerLib.createManager(m.options));
  const markOf = async () => (await mgr.getState()).plugins.flatMap((p) => p.items).find((i) => i.id === ID).mark;
  assert.equal(await markOf(), null);
  assert.equal(read().items['review/opencode/agents/reviewer.md'].path, FILE);
  m.push({ 'review/agents/reviewer.md': '---\nname: reviewer\n---\nchanged in Cursor only\n' });
  await mgr.syncNow();
  assert.equal(await markOf(), null);
  m.push({ [FILE]: agentText(RO, 'changed for OpenCode') });
  await mgr.syncNow();
  assert.equal(await markOf(), 'updated');
  assert.ok(read().kinds.includes('agent'), 'kept');
});

test('a local clone\'s agent loads from its OpenCode version as it is on disk, and nothing of it waits', async (t) => {
  const m = await withAgent(t);
  await m.mgr.addLocalRepository({ path: m.work });
  fs.writeFileSync(path.join(m.work, FILE), agentText(FULL, 'Edited, not committed.'));
  const agent = loaded(m);
  assert.deepEqual([effects(agent), agent.body, agent.file], [['* allow'], 'Edited, not committed.', path.join(m.work, FILE)]);
  const { row, plugin } = await rowOf(m);
  assert.deepEqual([row.paused, plugin.pausedCount], [undefined, 0]);
});

for (const single of [false, true]) {
  test(`an agent that a teammate disabled can be unticked while its old version runs (${single ? 'ticked by itself' : 'whole plugin ticked'})`, async (t) => {
    const m = await withAgent(t, agentText(RO, 'Old'));
    const SKILL_ID = 'team-test:review/skills/code-review';
    if (single) {
      await m.mgr.toggleItem({ id: 'team-test:review', checked: false });
      await m.mgr.toggleItem({ id: ID, checked: true });
      await m.mgr.toggleItem({ id: SKILL_ID, checked: true });
    }
    await update(m, { [FILE]: agentText(RO, 'New', 'disabled: true\n') });
    assert.equal(loaded(m).body, 'Old');
    const treeRow = async () => {
      const { active } = loadAll(m.mgr, m.root);
      const loadedItems = Object.values(active).flat().map(({ repoKey, id }) => ({ repoKey, id }));
      return treeRows(await m.mgr.getState({ loadedItems }), { isOpen: () => true }).find((r) => r.key === `item:${ID}`);
    };
    const row = await treeRow();
    assert.deepEqual([row.box.id, row.box.checked, row.actions.map((a) => a.id)], [ID, true, ['diff', 'accept', 'file']]);
    assert.match(row.help, /disabled: true/);

    const before = idsOf(m.mgr);
    const record = fs.readFileSync(recordOf(m), 'utf8');
    await m.mgr.toggleItem({ id: row.box.id, checked: false });
    assert.equal(loaded(m), undefined);
    assert.deepEqual(idsOf(m.mgr), before.filter((id) => id !== ID), 'its siblings stay');
    assert.equal(fs.readFileSync(recordOf(m), 'utf8'), record, 'nothing was accepted');
    const { enabled, excluded } = choicesOf(m.options.dataDir);
    assert.deepEqual([enabled, excluded], single ? [[SKILL_ID], ['team-test:review', ID]] : [['team-test:review'], [ID]]);
    assert.equal((await treeRow()).box, undefined, 'it can\'t be ticked while it can\'t load');
  });
}
