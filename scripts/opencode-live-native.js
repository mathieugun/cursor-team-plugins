'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PLUGIN = 'auditing';
const AGENT = `${PLUGIN}/opencode/agents/team/auditor.md`;
const MCP = `${PLUGIN}/opencode/mcp.json`;
const AGENT_ID = `team:${AGENT}`;
const LINT_ID = `team:${PLUGIN}/opencode/mcp/lint`;
const agentText = (body) => `---
name: auditor
description: Audits the project
mode: primary
steps: 7
permissions:
  - { action: "*", resource: "*", effect: deny }
  - { action: read, resource: "*", effect: allow }
---
${body}
`;

async function nativeScenario(tools) {
  const {
    step, drive, root, data, project, work, team, service, serverText, serversOf, serversFile, startsIn,
    commitAndPush, until, run, quit, launch, killServer,
  } = tools;
  const agentDir = path.posix.dirname(AGENT);
  const old = agentText('AUDIT BEFORE');
  const next = agentText('AUDIT AFTER');
  const startsFile = path.join(root, 'lint-starts.jsonl');
  const otherFile = path.join(root, 'tickets-starts.jsonl');
  const command = (log, version) => [process.execPath, '${CURSOR_PLUGIN_ROOT}/scripts/server.js', log, version];
  const servers = (version) => serversFile({
    lint: { type: 'local', command: command(startsFile, version) },
    tickets: { type: 'local', command: command(otherFile, 'steady') },
    sleeping: { type: 'local', command: ['unused'], disabled: true },
  });
  const put = (files, message) => commitAndPush(work, files, message);

  for (const dir of ['.cursor-plugin', 'review', 'docs']) {
    fs.rmSync(path.join(work, dir), { recursive: true });
  }
  fs.mkdirSync(path.join(work, agentDir), { recursive: true });
  fs.writeFileSync(path.join(work, agentDir, 'executable.md'), agentText('NEVER RUN').replace('auditor', 'executable'));
  fs.chmodSync(path.join(work, agentDir, 'executable.md'), 0o755);
  put({
    '.team-plugins/marketplace.json': JSON.stringify({ name: 'team', plugins: [{ name: PLUGIN, source: `./${PLUGIN}` }] }),
    [AGENT]: old,
    [`${agentDir}/invalid.md`]: agentText('NEVER RUN').replace('mode: primary', 'readonly: true'),
    [`${agentDir}/misnamed.MD`]: agentText('NEVER RUN').replace('auditor', 'misnamed'),
    [`${agentDir}/sleeping.md`]: agentText('NEVER RUN').replace('mode: primary', 'mode: primary\ndisabled: true'),
    [MCP]: servers('v1'),
    [`${PLUGIN}/scripts/server.js`]: serverText,
  }, 'a neutral OpenCode repository with native agents and servers');

  const rpc = (method, input) => service().rpc(method, project, input);
  const state = () => rpc('getState');
  const rows = async () => (await state()).plugins.find((plugin) => plugin.name === PLUGIN);
  const tick = async (id, checked = true) => rpc('toggleItem', { project: (await state()).project.key, id, checked });
  const agents = () => service().get('/api/agent', project);
  const auditor = async () => (await agents()).find((agent) => (agent.id || agent.name) === 'auditor');
  const statuses = () => serversOf(service(), project);
  const connected = (names) => until('the expected team servers are connected', async () => {
    const actual = await statuses();
    return names.every((name) => actual[name] === 'connected') && !('sleeping' in actual);
  });
  const openProject = async () => {
    await until('OpenCode is ready', () => service().get('/api/agent', project).catch(() => null), 30000);
    await service().post('/api/session', { title: 'Native auditor', location: { directory: project } });
    await until('the team plugins panel is ready', () => state().catch(() => null), 30000);
  };
  const manifest = () => JSON.parse(fs.readFileSync(path.join(data, 'resolved.json'), 'utf8'));

  await step('the neutral repository has selectable native items and explains invalid and disabled files', async () => {
    await drive.click('Enable');
    await openProject();
    await rpc('addRepository', { url: team });
    const row = await until('the neutral plugin is found', rows);
    assert.deepEqual(row.items.filter((item) => item.warnings.length > 0), []);
    assert.deepEqual(row.unsupported.map(({ name, state: status }) => [name, status]), [
      ['team/executable', 'Invalid'], ['team/invalid', 'Invalid'], ['team/misnamed', 'Invalid'],
      ['team/sleeping', 'Disabled'], ['sleeping', 'Disabled'],
    ]);
    assert.equal(await auditor(), undefined);
    await tick(AGENT_ID);
    await tick(LINT_ID);
    await tick(`team:${PLUGIN}/opencode/mcp/tickets`);
    const loaded = await until('the native auditor loads', auditor);
    assert.deepEqual([loaded.mode, loaded.steps], ['primary', 7]);
    assert.ok(loaded.permissions.some(({ action, effect }) => action === 'read' && effect === 'allow'));
    assert.equal((await agents()).some((agent) => ['executable', 'misnamed', 'sleeping'].includes(agent.id || agent.name)), false);
    await connected(['lint', 'tickets']);
    const published = manifest().items.find((item) => item.id === AGENT_ID);
    assert.deepEqual(fs.readFileSync(published.file), Buffer.from(old));
  });

  await step('a teammate’s changes pause the native agent and only the changed server entry', async () => {
    put({ [AGENT]: next, [MCP]: servers('v2') }, 'update the native auditor and lint');
    await rpc('syncNow');
    await until('lint stops while tickets stays connected', async () => {
      const current = await statuses();
      return !('lint' in current) && current.tickets === 'connected';
    });
    assert.ok((await auditor()).system.includes('AUDIT BEFORE'));
    assert.deepEqual((await rows()).items.filter((item) => item.paused).map((item) => item.id), [AGENT_ID, LINT_ID]);
    const agent = await rpc('getDiff', { id: AGENT_ID });
    const server = await rpc('getDiff', { id: LINT_ID });
    assert.deepEqual([agent.before, agent.after], [old, next]);
    assert.deepEqual(Object.keys(JSON.parse(server.after)), ['lint']);
    assert.equal(JSON.parse(server.after).lint.command.at(-1), 'v2');
    await rpc('acceptPaused', {
      ids: [AGENT_ID, LINT_ID], expectedKeys: { [AGENT_ID]: agent.componentKey, [LINT_ID]: server.componentKey },
    });
    await connected(['lint', 'tickets']);
    await until('the accepted native agent loads', async () => (await auditor())?.system.includes('AUDIT AFTER'));
    assert.equal(startsIn(startsFile).at(-1).version, 'v2');
  });

  await step('a restart loads the accepted versions and a local checkout reflects uncommitted edits', async () => {
    await quit();
    killServer();
    await launch();
    await openProject();
    await connected(['lint', 'tickets']);
    await until('the accepted agent loads after restart', async () => (await auditor())?.system.includes('AUDIT AFTER'));

    const local = path.join(root, 'local-native');
    run('git', ['clone', '-q', team, local]);
    await rpc('addLocalRepository', { path: local });
    fs.writeFileSync(path.join(local, AGENT), agentText('LOCAL EDIT'));
    await rpc('syncNow');
    await until('the local edit is loaded', async () => (await auditor())?.system.includes('LOCAL EDIT'));
    assert.equal((await rows()).items.find((item) => item.id === AGENT_ID).paused, undefined);
  });
}

module.exports = { nativeScenario };
