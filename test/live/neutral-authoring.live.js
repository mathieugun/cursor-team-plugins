'use strict';

const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../../lib/catalog');
const { commitAll, git, writeFile } = require('../helpers');
const { makeNeutralCursorRepo } = require('../neutral-cursor-helpers');

const TEAM = 'neutral-authoring';
const PLUGIN = `${TEAM}:audit`;
const AGENT = `${PLUGIN}/cursor/agents/inspector.md`;
const SERVER = `${PLUGIN}/cursor/mcp/audit-service`;
const MARKETPLACE = '.team-plugins/marketplace.json';
const NATIVE_AGENT = '---\nname: native\nmode: primary\nsteps: 3\n---\nNative OpenCode instructions.\n';

module.exports = {
  timeoutSec: 180,

  setup(ctx) {
    const seed = path.join(ctx.repos, 'authoring-seed');
    const bare = path.join(ctx.repos, 'authoring.git');
    makeNeutralCursorRepo(seed, TEAM);
    git(['init', '-q', '-b', 'main'], seed);
    commitAll(seed, 'Neutral authoring team');
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    return { settings: { 'teamPlugins.repositories': [bare] }, data: {} };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const execute = (command, node) => vscode.commands.executeCommand(`teamPlugins.${command}`, node);
    const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
    const exists = (root, file) => fs.existsSync(path.join(root, file));
    const json = (root, file) => JSON.parse(read(root, file));
    const item = (id) => t.find(`item:${id}`);
    const answer = (answers) => hook.respond((call) => call.kind === 'showInputBox' ? answers[call.prompt] : undefined);

    await t.waitFor(() => t.find(`plugin:${TEAM}:review`), 'the neutral repository catalog', 60000);
    await t.idle();
    const key = hook.states().find((state) => exists(t.cloneDir(state.key), MARKETPLACE)).key;
    const repo = { kind: 'repo', key };
    const clone = t.cloneDir(key);
    const source = path.join(clone, 'audit');
    const plugin = { kind: 'plugin', key: PLUGIN };

    t.step('Create a neutral plugin without a per-plugin manifest');
    answer({ 'Plugin name': 'audit', 'Plugin description (optional)': 'Audit changes.' });
    await execute('newPlugin', repo);
    assert.ok(exists(source, 'README.md'));
    assert.ok(!exists(source, '.cursor-plugin'));
    assert.deepEqual(json(clone, MARKETPLACE).plugins.at(-1), {
      name: 'audit', source: './audit', description: 'Audit changes.',
    });
    assert.equal(t.find(`plugin:${PLUGIN}`), undefined);
    assert.equal(hook.registrations()[PLUGIN], undefined);

    t.step('Add a Cursor agent and MCP server in the new plugin');
    answer({ 'Agent name': 'inspector', 'What the agent is for (shown to the agent and in the view)': 'Inspect the proposed changes.' });
    await execute('newAgent', plugin);
    await t.waitFor(() => item(AGENT)?.checked, 'the new agent checked');
    hook.respond((call) => {
      if (call.kind === 'showQuickPick') {
        return 'URL';
      }
      if (call.kind === 'showInputBox') {
        return {
          'MCP server name': 'audit-service',
          'Server URL': 'http://127.0.0.1:9/audit',
        }[call.prompt];
      }
    });
    await execute('newMcpServer', plugin);
    await t.waitFor(() => item(SERVER)?.checked, 'the new server checked');
    const copy = await t.waitFor(() => hook.registrations()[PLUGIN], 'the new plugin registered');
    await t.idle();
    assert.equal(read(copy, 'agents/inspector.md'), read(source, 'cursor/agents/inspector.md'));
    assert.equal(read(copy, 'mcp.json'), read(source, 'cursor/mcp.json'));
    assert.ok(!exists(source, 'agents'));
    assert.ok(!exists(source, 'mcp.json'));

    t.step('Save the new host-specific selections in the neutral marketplace');
    hook.respond((call) => call.kind === 'showInputBox' ? {
      [`Name of the new preset in ${TEAM}`]: 'audit-toolkit',
      'Description of the preset audit-toolkit (optional)': 'Audit agents and services.',
    }[call.prompt] : call.modal ? 'Save team preset' : undefined);
    await execute('savePreset', repo);
    assert.deepEqual(json(clone, MARKETPLACE).teamPresets['audit-toolkit'], {
      description: 'Audit agents and services.',
      enable: ['audit/cursor/agents/inspector.md', 'audit/cursor/mcp/audit-service'],
    });
    assert.ok(!exists(clone, '.cursor-plugin'));

    t.step('Convert the authored items and leave the native OpenCode file alone');
    writeFile(source, 'opencode/agents/native.md', NATIVE_AGENT);
    await t.idle();
    hook.clearCalls();
    hook.respond(() => undefined);
    await execute('convertToOpenCode', plugin);
    await t.waitFor(() => t.messages('showInformationMessage').some((call) => call.message.includes('Converted to OpenCode')), 'the conversion message');
    assert.match(read(source, 'opencode/agents/inspector.md'), /^name: inspector$/m);
    assert.equal(read(source, 'opencode/agents/native.md'), NATIVE_AGENT);
    assert.deepEqual(Object.keys(json(source, 'opencode/converted.json').agents), ['inspector.md']);
    assert.deepEqual(Object.keys(json(source, 'opencode/converted.json').servers), ['audit-service']);
    assert.ok(!exists(copy, 'opencode'));
    assert.equal(item(AGENT).contextValue, 'child.convertible');
    assert.equal(item(SERVER).contextValue, 'child.convertible');

    t.step('Rename the converted agent and server with their selections and preset');
    answer({ 'New name for the agent inspector': 'auditor' });
    await execute('rename', { kind: 'agent', key: AGENT });
    answer({ 'New name for the MCP server audit-service': 'audit-api' });
    await execute('rename', { kind: 'mcp', key: SERVER });
    const newAgent = `${PLUGIN}/cursor/agents/auditor.md`;
    const newServer = `${PLUGIN}/cursor/mcp/audit-api`;
    await t.waitFor(() => item(newAgent)?.checked && item(newServer)?.checked, 'the renamed rows checked');
    await t.idle();
    assert.equal(item(AGENT), undefined);
    assert.equal(item(SERVER), undefined);
    assert.equal(hook.registrations()[PLUGIN], copy);
    assert.equal(read(copy, 'agents/auditor.md'), read(source, 'cursor/agents/auditor.md'));
    assert.ok(!exists(source, 'cursor/agents/inspector.md'));
    assert.ok(!exists(source, 'opencode/agents/inspector.md'));
    assert.match(read(source, 'opencode/agents/auditor.md'), /^name: auditor$/m);
    assert.equal(read(source, 'opencode/agents/native.md'), NATIVE_AGENT);
    assert.deepEqual(json(clone, MARKETPLACE).renamed, {
      'audit/cursor/agents/inspector.md': 'audit/cursor/agents/auditor.md',
      'audit/cursor/mcp/audit-service': 'audit/cursor/mcp/audit-api',
      'audit/opencode/agents/inspector.md': 'audit/opencode/agents/auditor.md',
      'audit/opencode/mcp/audit-service': 'audit/opencode/mcp/audit-api',
    });
    assert.deepEqual(json(clone, MARKETPLACE).teamPresets['audit-toolkit'].enable, [
      'audit/cursor/agents/auditor.md', 'audit/cursor/mcp/audit-api',
    ]);
    assert.deepEqual(Object.keys(json(source, 'opencode/converted.json').agents), ['auditor.md']);
    assert.deepEqual(Object.keys(json(source, 'opencode/converted.json').servers), ['audit-api']);
    const openCodePlugin = readCatalog(clone, { view: 'opencode' }).plugins.find((candidate) => candidate.name === 'audit');
    assert.deepEqual(openCodePlugin.children.map((c) => c.id).sort(), [
      'audit/opencode/agents/auditor.md', 'audit/opencode/agents/native.md', 'audit/opencode/mcp/audit-api',
    ]);

    t.step('Invalid neutral metadata keeps the previous registration and blocks writes from the copy');
    const valid = read(clone, MARKETPLACE);
    const agentText = read(source, 'cursor/agents/auditor.md');
    writeFile(clone, MARKETPLACE, '{');
    await t.waitFor(() => hook.logLines().some((line) => /\.team-plugins\/marketplace\.json/.test(line) && /JSON|parse/i.test(line)),
      'the malformed marketplace diagnostic');
    assert.equal(hook.registrations()[PLUGIN], copy);
    assert.ok(item(newAgent).checked);
    const edited = `${agentText}\nEdit waiting in the copy.\n`;
    writeFile(copy, 'agents/auditor.md', edited);
    hook.clearCalls();
    answer({ 'New name for the agent auditor': 'pending-rename' });
    await execute('rename', { kind: 'agent', key: newAgent });
    assert.ok(t.messages('showErrorMessage').some((call) => /Cannot rename.*marketplace\.json/.test(call.message)));
    assert.equal(read(source, 'cursor/agents/auditor.md'), agentText);
    assert.equal(read(copy, 'agents/auditor.md'), edited);
    assert.equal(hook.registrations()[PLUGIN], copy);
    assert.ok(!exists(source, 'cursor/agents/pending-rename.md'));

    t.step('Repairing the marketplace resumes edit reconciliation at the same path');
    writeFile(clone, MARKETPLACE, valid);
    await t.waitFor(() => read(source, 'cursor/agents/auditor.md') === edited, 'the waiting edit at its neutral source');
    await t.idle();
    assert.equal(hook.registrations()[PLUGIN], copy);
    assert.ok(!exists(source, 'agents'));
  },
};
