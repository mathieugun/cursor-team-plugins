'use strict';

// A neutral repository in OpenCode: agents and servers without a Cursor counterpart, what waits for a review, and a layout
// that is refused (request 107).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const managerLib = require('../opencode/manager');
const { readCatalog } = require('../lib/catalog');
const { recordText, serverHash, textHash } = require('../lib/openCode');
const { refusedLink } = require('../lib/codeVersions');
const { makeGit } = require('../lib/git');
const { copyFixture, git, rmDir, tmpDir, writeFile, commitAll } = require('./helpers');
const { commitAs, inProject, loadAll, pluginDirOf } = require('./opencode-helpers');

const LIST = '.team-plugins/marketplace.json';
const AGENT = 'audit/opencode/agents/team/auditor.md';
const SERVERS = 'audit/opencode/mcp.json';
const ID = `team-agents:${AGENT}`;
const LINT = 'team-agents:audit/opencode/mcp/lint';
const TICKETS = 'team-agents:audit/opencode/mcp/tickets';
const agentText = (body) => `---
name: auditor
mode: primary
steps: 7
permissions:
  - { action: "*", resource: "*", effect: deny }
  - { action: read, resource: "*", effect: allow }
---
${body}
`;
const serversText = (version) => JSON.stringify({ servers: {
  lint: { type: 'local', command: ['lint', version] },
  tickets: { type: 'local', command: ['tickets'] },
  sleeping: { type: 'local', command: ['never'], disabled: true },
} });
const listText = JSON.stringify({ name: 'team-agents', plugins: [{ name: 'audit', source: './audit' }] });

function build(root) {
  const work = path.join(root, 'work');
  writeFile(work, LIST, listText);
  writeFile(work, AGENT, agentText('First.'));
  writeFile(work, 'audit/opencode/agents/broken.md', agentText('x').replace('mode: primary', 'readonly: true'));
  writeFile(work, 'audit/opencode/agents/sleeping.md', agentText('x').replace('mode: primary', 'mode: primary\ndisabled: true'));
  writeFile(work, SERVERS, serversText('v1'));
  git(['init', '-q', '-b', 'main'], work);
  commitAs(work, 'Alice', 'alice@example.com', 'team');
  git(['clone', '-q', '--bare', work, path.join(root, 'team.git')], root);
}

async function open(t) {
  const root = await copyFixture(t, 'opencode-neutral', build);
  const work = path.join(root, 'work');
  const remote = path.join(root, 'team.git').split(path.sep).join('/');
  const options = { configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home') };
  const start = () => inProject(managerLib.createManager(options));
  const mgr = start();
  const { key } = await mgr.addRepository({ url: remote });
  const push = (files) => {
    for (const [rel, text] of Object.entries(files)) {
      writeFile(work, rel, text);
    }
    commitAs(work, 'Alice', 'alice@example.com', 'change');
    git(['push', '-q', remote, 'main'], work);
  };
  return { root, mgr, key, push, start, clone: path.join(mgr.paths.reposDir, key) };
}

const active = (mgr, root) => {
  const { agents, servers } = loadAll(mgr, root).active;
  return { agents: agents.map((a) => a.body.trim()), servers: servers.map((s) => s.server.command.join(' ')).sort() };
};
const rowOf = async (mgr) => (await mgr.getState()).plugins.find((p) => p.name === 'audit');
const waiting = async (mgr) => (await rowOf(mgr)).items.filter((i) => i.paused).map((i) => i.id);

test('native agents and servers need no Cursor item: ticks, reviews entry by entry and a restart', async (t) => {
  const { root, mgr, key, push, start, clone } = await open(t);
  const row = await rowOf(mgr);
  assert.deepEqual(row.items.map((i) => [i.id, i.warnings.length]), [[ID, 0], [LINT, 0], [TICKETS, 0]]);
  assert.deepEqual(row.unsupported.map((i) => [i.name, i.state]), [['broken', 'Invalid'], ['sleeping', 'Disabled'], ['sleeping', 'Disabled']]);
  assert.deepEqual(active(mgr, root), { agents: [], servers: [] });

  // what changed while it was off is accepted by the tick
  push({ [AGENT]: agentText('Second.'), [SERVERS]: serversText('v2') });
  await mgr.syncNow();
  for (const id of [ID, LINT, TICKETS]) {
    await mgr.toggleItem({ id, checked: true });
  }
  assert.deepEqual(await waiting(mgr), []);
  assert.deepEqual(active(mgr, root), { agents: ['Second.'], servers: ['lint v2', 'tickets'] });
  const published = path.join(pluginDirOf(mgr, key, 'audit'), 'opencode/agents/team/auditor.md');
  assert.deepEqual(fs.readFileSync(published), fs.readFileSync(path.join(clone, AGENT))); // with the line endings of git's checkout
  const [agent] = loadAll(mgr, root).active.agents;
  assert.deepEqual([agent.agent.mode, agent.agent.steps, agent.agent.permissions.length], ['primary', 7, 2]);

  // while it is on, the accepted agent goes on, and only the changed entry of the file stops
  push({ [AGENT]: agentText('Third.'), [SERVERS]: serversText('v3') });
  await mgr.syncNow();
  assert.deepEqual(await waiting(mgr), [ID, LINT]);
  assert.deepEqual(active(mgr, root), { agents: ['Second.'], servers: ['tickets'] });
  const [agentDiff, serverDiff] = [await mgr.getDiff({ id: ID }), await mgr.getDiff({ id: LINT })];
  assert.deepEqual([agentDiff.before, agentDiff.after], [agentText('Second.'), agentText('Third.')]);
  assert.deepEqual(Object.keys(JSON.parse(serverDiff.after)), ['lint']);

  // an ordinary sync and a restart accept nothing
  await mgr.syncNow();
  const again = start();
  await again.rebuildAndPublish();
  assert.deepEqual(await waiting(again), [ID, LINT]);
  await again.acceptPaused({ ids: [ID, LINT], expectedKeys: { [ID]: agentDiff.componentKey, [LINT]: serverDiff.componentKey } });
  assert.deepEqual(active(again, root), { agents: ['Third.'], servers: ['lint v3', 'tickets'] });

  await again.toggleItem({ id: ID, checked: false });
  push({ [AGENT]: agentText('Fourth.') });
  await again.syncNow();
  await again.toggleItem({ id: ID, checked: true });
  assert.deepEqual([await waiting(again), active(again, root).agents], [[], ['Fourth.']]);
});

test('a refused layout keeps the last publication and the name of the repository, until it is repaired', async (t) => {
  const { root, mgr, key, push, clone } = await open(t);
  await mgr.toggleItem({ id: ID, checked: true });
  await mgr.toggleItem({ id: LINT, checked: true });
  const before = active(mgr, root);
  const head = git(['rev-parse', 'HEAD'], clone);

  // from the team: not installed
  push({ '.cursor-plugin/marketplace.json': listText });
  const { results: [refused] } = await mgr.syncNow();
  assert.equal(refused.kind, 'error');
  assert.match(refused.message, /Both .team-plugins\/marketplace.json and .cursor-plugin\/marketplace.json exist/);
  assert.equal(git(['rev-parse', 'HEAD'], clone), head);
  assert.deepEqual(active(mgr, root), before);

  // by hand in the clone
  fs.writeFileSync(path.join(clone, LIST), '{');
  await mgr.rebuildAndPublish();
  assert.deepEqual(active(mgr, root), before);
  const names = JSON.parse(fs.readFileSync(mgr.paths.repoNamesFile, 'utf8'))[key];
  assert.equal(names.name, 'team-agents');
  assert.deepEqual(names.former ?? [], []);
  fs.writeFileSync(path.join(clone, LIST), listText);
  await mgr.rebuildAndPublish();
  assert.deepEqual([active(mgr, root), (await rowOf(mgr)).items.map((i) => i.id)], [before, [ID, LINT, TICKETS]]);
});

test('beside a Cursor item of the same name, only a record makes a version of it', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const cursorAgent = (name) => `---\nname: ${name}\ndescription: d\n---\nCursor.\n`;
  const lint = { command: 'cursor-lint' };
  const own = agentText('Its own.');
  writeFile(root, LIST, listText);
  writeFile(root, 'audit/cursor/agents/auditor.md', cursorAgent('auditor'));
  writeFile(root, 'audit/cursor/agents/made.mdc', cursorAgent('made'));
  writeFile(root, 'audit/cursor/mcp.json', JSON.stringify({ mcpServers: { lint, tickets: lint } }));
  writeFile(root, 'audit/opencode/agents/auditor.md', own);
  writeFile(root, 'audit/opencode/agents/made.md', own.replace('auditor', 'made'));
  writeFile(root, SERVERS, serversText('v1'));
  writeFile(root, 'audit/opencode/converted.json', recordText({
    agents: { 'made.mdc': { source: textHash(cursorAgent('made')), written: 'none' } },
    servers: { lint: { source: serverHash(lint), written: 'none' } },
  }));
  const states = () => {
    const [plugin] = readCatalog(root, { view: 'opencode' }).plugins;
    return [Object.fromEntries(plugin.children.map((c) => [c.id.slice('audit/opencode/'.length), c.openCode.state])), plugin.openCode.orphans.map((o) => o.name)];
  };
  const native = { 'agents/auditor.md': 'Native', 'mcp/tickets': 'Native', 'mcp/sleeping': 'Native' };
  assert.deepEqual(states(), [{ ...native, 'agents/made.md': 'Converted', 'mcp/lint': 'Converted' }, []]);
  fs.rmSync(path.join(root, 'audit/cursor'), { recursive: true });
  assert.deepEqual(states(), [native, ['made', 'lint']]);
});

test('an incoming tree with a link to the marketplace is a link, any other wrong layout is not', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  writeFile(root, LIST, listText);
  writeFile(root, 'audit/README.md', 'x\n');
  git(['init', '-q', '-b', 'main'], root);
  commitAll(root, 'team');
  const blob = git(['hash-object', '-w', 'audit/README.md'], root);
  const check = async (mode, file) => {
    git(['read-tree', 'HEAD'], root);
    git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`], root);
    return (await refusedLink({ run: makeGit(), repoDir: root, treeish: git(['write-tree'], root) }))?.code;
  };
  assert.equal(await check('120000', LIST), 'ETEAMLINK');
  assert.equal(await check('100644', 'audit/mcp.json'), 'ETEAMLAYOUT');
  assert.equal(await check('100644', 'audit/notes.md'), undefined);
});
