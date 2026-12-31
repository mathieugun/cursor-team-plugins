'use strict';

// How long the approval of an agent lasts, and what holds it back in a snapshot (request 73).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git } = require('./helpers');
const { caseInsensitive } = require('../lib/fsUtil');
const { textHash, recordText } = require('../lib/openCode');
const { commitAs, makeManager, loadAll } = require('./opencode-helpers');

const SOURCE = 'review/agents/reviewer.md';
const FILE = 'review/opencode/agents/reviewer.md';
const ID = 'team-test:review/opencode/agents/reviewer.md';
const agentText = (effect, body = 'Review it.') =>
  `---\nname: reviewer\nmode: subagent\npermissions:\n  - { action: "*", resource: "*", effect: ${effect} }\n---\n${body}\n`;
const agentsOf = (m) => loadAll(m.mgr, m.root).active.agents.map((a) => [a.openCodeName, a.agent.permissions.map((r) => r.effect).join(), a.body]);
const pausedOf = async (m) => (await m.mgr.getState()).plugins.flatMap((p) => p.items).filter((i) => i.paused).map((i) => [i.id, i.paused.reason]);
const update = async (m, files) => {
  m.push(files);
  await m.mgr.syncNow();
};

test('an agent that was deleted waits when it comes back, with the same text too', async (t) => {
  const m = await makeManager(t, { [FILE]: agentText('deny') });
  const source = fs.readFileSync(path.join(m.work, SOURCE), 'utf8');
  assert.equal(agentsOf(m).length, 1);
  // deleted whole, its OpenCode version only, or unreadable for OpenCode
  for (const gone of [() => [SOURCE, FILE].forEach((f) => fs.rmSync(path.join(m.work, f))), () => fs.rmSync(path.join(m.work, FILE)),
    () => fs.writeFileSync(path.join(m.work, FILE), 'no frontmatter\n')]) {
    gone();
    await update(m, {});
    assert.deepEqual(agentsOf(m), []);
    await update(m, { [SOURCE]: source, [FILE]: agentText('deny', 'Another one.') });
    assert.deepEqual([agentsOf(m), await pausedOf(m)], [[], [[ID, 'added']]]);
    await m.mgr.acceptPaused({ ids: [ID] });
    assert.deepEqual([agentsOf(m), await pausedOf(m)], [[['reviewer', 'deny', 'Another one.']], []]);
  }
  // a change elsewhere ends nothing
  await update(m, { 'review/scripts/other.txt': 'x\n' });
  assert.deepEqual([agentsOf(m).length, await pausedOf(m)], [1, []]);
});

test('an executable agent file is an error: it never runs, and can\'t be accepted as a script', async (t) => {
  const m = await makeManager(t, { [FILE]: agentText('deny') });
  const commit = async (mode, body) => {
    fs.writeFileSync(path.join(m.work, FILE), agentText('allow', body));
    git(['add', '-A'], m.work);
    git(['update-index', `--chmod=${mode}`, FILE], m.work);
    git(['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', 'commit', '-q', '-m', 'change'], m.work);
    git(['push', '-q', 'origin', 'main'], m.work);
    git(['reset', '-q', '--hard'], m.work);
    await m.mgr.syncNow();
  };
  await commit('+x', 'New.');
  assert.deepEqual([agentsOf(m), await pausedOf(m), (await m.mgr.getState()).pausedScripts], [[], [], []]);
  if (process.platform !== 'win32') { // its disk has no executable bit
    const { plugins } = await m.mgr.getState();
    const row = plugins.flatMap((p) => [...p.items, ...p.unsupported]).find((i) => i.id === ID);
    assert.deepEqual([row.state, row.reason], ['Invalid', 'The file opencode/agents/reviewer.md must not be executable']);
  }
  await commit('-x', 'Newer.');
  assert.deepEqual([agentsOf(m), await pausedOf(m)], [[], [[ID, 'added']]]);
});

test('an agent of the user\'s own that a teammate deletes and restores through the Cursor file alone waits', async (t) => {
  const m = await makeManager(t);
  git(['config', 'user.name', 'Me'], m.clone);
  git(['config', 'user.email', 'me@example.com'], m.clone);
  const source = fs.readFileSync(path.join(m.work, SOURCE), 'utf8');
  fs.mkdirSync(path.dirname(path.join(m.work, FILE)), { recursive: true });
  fs.writeFileSync(path.join(m.work, FILE), agentText('allow'));
  fs.writeFileSync(path.join(m.work, 'review/opencode/converted.json'), recordText({
    agents: { 'reviewer.md': { source: textHash(source), written: textHash(agentText('allow')) } }, servers: {},
  }));
  commitAs(m.work, 'Me', 'me@example.com', 'mine');
  git(['push', '-q', 'origin', 'main'], m.work);
  await m.mgr.syncNow();
  assert.deepEqual([agentsOf(m).length, await pausedOf(m)], [1, []]);
  // a teammate's change of the Cursor file says nothing of the OpenCode version
  await update(m, { [SOURCE]: `${source}More.\n` });
  assert.deepEqual([agentsOf(m).length, await pausedOf(m)], [1, []]);
  fs.rmSync(path.join(m.work, SOURCE));
  await update(m, {});
  assert.deepEqual(agentsOf(m), []);
  await update(m, { [SOURCE]: source });
  assert.deepEqual([agentsOf(m), await pausedOf(m)], [[], [[ID, 'added']]]);
});

test('a version beside another that some disk takes for it: neither loads', async (t) => {
  const m = await makeManager(t, { [FILE]: agentText('deny') });
  if (caseInsensitive(m.root)) {
    t.skip('needs a case-sensitive filesystem');
    return;
  }
  await update(m, { 'review/opencode/agents/Reviewer.md': agentText('allow', 'The other one.') });
  assert.deepEqual([agentsOf(m), await pausedOf(m)], [[], []]);
});

test('an agent in a folder that git and the disk spell with other capitals waits, or says why it isn\'t loaded', async (t) => {
  const m = await makeManager(t, {
    'review/agents/team/first.md': '---\nname: first\n---\nx\n',
    'review/opencode/agents/team/first.md': agentText('deny').replace('reviewer', 'first'),
  });
  if (!caseInsensitive(m.root)) {
    t.skip('needs a disk that ignores the case');
    return;
  }
  const push = async (files) => {
    const tmp = path.join(m.root, 'blob');
    for (const [file, text] of Object.entries(files)) {
      fs.writeFileSync(tmp, text);
      git(['-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', tmp], m.work)},${file}`], m.work);
    }
    git(['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', 'commit', '-q', '-m', 'change'], m.work);
    git(['push', '-q', 'origin', 'HEAD:main'], m.work);
    await m.mgr.syncNow();
  };
  const id = 'team-test:review/opencode/agents/team/late.md';
  await push({
    'review/agents/Team/late.md': '---\nname: late\n---\nx\n',
    'review/opencode/agents/Team/late.md': agentText('allow').replace('reviewer', 'late'),
  });
  assert.deepEqual([await pausedOf(m), agentsOf(m).map(([name]) => name)], [[[id, 'added']], ['first']]);
  assert.equal((await m.mgr.acceptPaused({ ids: [id] })).acceptedCount, 1);
  assert.deepEqual([await pausedOf(m), agentsOf(m).map(([name]) => name)], [[], ['first', 'late']]);
});

test('an agent whose two files git spells differently isn\'t loaded, and its row says why', async (t) => {
  const m = await makeManager(t, { 'review/agents/team/first.md': '---\nname: first\n---\nx\n' });
  const tmp = path.join(m.root, 'blob');
  const source = '---\nname: late\n---\nx\n';
  const output = agentText('allow').replace('reviewer', 'late');
  const record = recordText({ agents: { 'Team/late.md': { source: textHash(source), written: textHash(output) } }, servers: {} });
  for (const [file, text] of [['review/agents/Team/late.md', source],
    ['review/opencode/agents/team/late.md', output], ['review/opencode/converted.json', record]]) {
    fs.writeFileSync(tmp, text);
    git(['-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', tmp], m.work)},${file}`], m.work);
  }
  git(['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', 'commit', '-q', '-m', 'change'], m.work);
  git(['push', '-q', 'origin', 'HEAD:main'], m.work);
  await m.mgr.syncNow();
  assert.deepEqual([agentsOf(m), await pausedOf(m)], [[], []]);
  const row = (await m.mgr.getState()).plugins.flatMap((p) => [...p.items, ...p.unsupported]).find((i) => i.id === 'team-test:review/opencode/agents/team/late.md');
  assert.match(row.reason, /must be exactly/);
});
