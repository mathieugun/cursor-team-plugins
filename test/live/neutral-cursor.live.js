'use strict';

const fs = require('fs');
const path = require('path');
const { commitAll, git, writeFile } = require('../helpers');
const {
  CURSOR_AGENT, COPY_AGENT, CURSOR_HOOKS, COPY_HOOKS, SKILL, SERVER_A, SERVER_B, SERVER_NATIVE, cursorAgent, makeNeutralCursorRepo,
} = require('../neutral-cursor-helpers');
const { readHooks } = require('../../lib/hooks');

const MANAGED = 'neutral-team:review';
const LOCAL = 'neutral-local:tools';

module.exports = {
  timeoutSec: 180,

  setup(ctx) {
    const seed = path.join(ctx.repos, 'neutral-seed');
    const bare = path.join(ctx.repos, 'neutral.git');
    const local = path.join(ctx.repos, 'neutral-local');
    makeNeutralCursorRepo(seed);
    git(['init', '-q', '-b', 'main'], seed);
    const initial = commitAll(seed, 'Neutral team repository');
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    git(['update-ref', 'refs/heads/stable', initial], bare);
    makeNeutralCursorRepo(local, 'neutral-local', 'tools');
    git(['init', '-q', '-b', 'main'], local);
    commitAll(local, 'Neutral local repository');
    return {
      settings: {
        'teamPlugins.repositories': [bare],
        'teamPlugins.localRepositories': [local],
        'teamPlugins.enabled': [MANAGED, LOCAL],
      },
      data: { local },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
    const exists = (root, file) => fs.existsSync(path.join(root, file));
    const registered = (name) => hook.registrations()[name];
    const registeredByCursor = (copy) =>
      t.pluginsLog().toLowerCase().includes(`registered extension plugin: ${path.basename(copy)} from ${copy}`.toLowerCase());
    const serverKeys = (root, file) => Object.keys(JSON.parse(read(root, file)).mcpServers);
    const serverStarted = (name) => t.mcpLogs().some((log) => log.endsWith(`-${name}.workbench.log`));

    t.step('Cursor registers both the managed and local plugin from their published paths');
    const managedCopy = await t.waitFor(() => registered(MANAGED), 'managed copy', 60000);
    const localCopy = await t.waitFor(() => registered(LOCAL), 'local copy');
    await t.idle();
    const repo = hook.states().find((state) => state.name === 'neutral-team')?.key ||
      hook.states().find((state) => exists(t.cloneDir(state.key), '.team-plugins/marketplace.json')).key;
    const clone = t.cloneDir(repo);
    const source = path.join(clone, 'review');
    const localSource = path.join(t.data.local, 'tools');
    for (const [copy, src] of [[managedCopy, source], [localCopy, localSource]]) {
      assert.ok(copy.includes(`${path.sep}filtered${path.sep}`), copy);
      assert.equal(read(copy, COPY_AGENT), read(src, CURSOR_AGENT));
      assert.equal(read(copy, COPY_HOOKS), read(src, CURSOR_HOOKS));
      assert.equal(read(copy, SKILL), read(src, SKILL));
      assert.equal(read(copy, 'scripts/check.py'), read(src, 'scripts/check.py'));
      assert.deepEqual(serverKeys(copy, 'mcp.json'), [SERVER_A, SERVER_B]);
      assert.deepEqual(readHooks(copy).events, ['sessionEnd']);
      assert.ok(!exists(copy, 'cursor'));
      assert.ok(!exists(copy, 'opencode'));
      await t.waitFor(() => registeredByCursor(copy), `Cursor to load ${path.basename(copy)}`);
    }
    await t.waitFor(() => serverStarted(SERVER_A) && serverStarted(SERVER_B), 'Cursor to start both neutral MCP servers');
    assert.ok(!serverStarted(SERVER_NATIVE));

    t.step('A partial selection filters the translated MCP file and suppresses hooks');
    for (const name of [MANAGED, LOCAL]) {
      await hook.check(`item:${name}/cursor/mcp/${SERVER_B}`, false);
      await hook.check(`item:${name}/cursor/hooks`, false);
    }
    await t.idle();
    for (const [name, copy, src] of [[MANAGED, managedCopy, source], [LOCAL, localCopy, localSource]]) {
      assert.equal(registered(name), copy);
      assert.deepEqual(serverKeys(copy, 'mcp.json'), [SERVER_A]);
      assert.deepEqual(serverKeys(src, 'cursor/mcp.json'), [SERVER_A, SERVER_B]);
      assert.ok(!exists(copy, COPY_HOOKS));
      assert.ok(exists(src, CURSOR_HOOKS));
    }

    t.step('An agent created in each copy writes back to its Cursor source folder');
    const created = cursorAgent('A new Cursor agent.').replace('name: reviewer', 'name: new-agent');
    writeFile(managedCopy, 'agents/new-agent.md', created);
    writeFile(localCopy, 'agents/new-agent.md', created);
    await t.waitFor(() => read(source, 'cursor/agents/new-agent.md') === created && read(localSource, 'cursor/agents/new-agent.md') === created,
      'both agent additions in their source folders');
    for (const src of [source, localSource]) {
      assert.ok(!exists(src, 'agents'));
      assert.ok(!exists(src, 'opencode/agents/new-agent.md'));
    }
    fs.rmSync(path.join(managedCopy, 'agents/new-agent.md'));
    await t.waitFor(() => !exists(source, 'cursor/agents/new-agent.md'), 'the managed agent deletion in its source folder');
    await t.idle();

    t.step('A branch switch first flushes a held copy edit to its translated source');
    hook.debounce({ applyMs: 200, copyMs: 60000 });
    const pending = cursorAgent('Edited before the switch.');
    writeFile(managedCopy, COPY_AGENT, pending);
    assert.notEqual(read(source, CURSOR_AGENT), pending);
    hook.clearCalls();
    hook.respond((call) => call.kind === 'showQuickPick' ? (call.items.includes('Global') ? 'Global' : 'stable') : undefined);
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo });
    hook.respond(() => undefined);
    assert.equal(read(source, CURSOR_AGENT), pending);
    assert.equal((await t.git(['branch', '--show-current'], clone)).stdout, 'main');
    assert.ok(t.messages('showWarningMessage').some((call) => /local changes/.test(call.message)));

    t.step('Resolve competing edits to the same neutral agent');
    const repositoryText = cursorAgent('Version from the repository.');
    const copyText = cursorAgent('Version from the copy.');
    writeFile(localCopy, COPY_AGENT, copyText);
    writeFile(localSource, CURSOR_AGENT, repositoryText);
    hook.debounce({ applyMs: 200, copyMs: 100 });
    const conflict = await t.waitFor(() => {
      const walk = (nodes) => {
        for (const node of nodes) {
          if (node.id.startsWith('conflict:') && node.id.endsWith(`|${COPY_AGENT}`)) {
            return node;
          }
          const found = walk(node.children || []);
          if (found) {
            return found;
          }
        }
      };
      return walk(hook.tree());
    }, 'the Cursor agent conflict');
    assert.equal(read(localSource, CURSOR_AGENT), repositoryText);
    assert.equal(read(localCopy, COPY_AGENT), copyText);
    const [, holder, rel] = /^conflict:(.+)\|(.+)$/.exec(conflict.id);
    hook.respond((call) => call.buttons?.includes('Keep copy version') ? 'Keep copy version' : undefined);
    await vscode.commands.executeCommand('teamPlugins.keepCopyVersion', { kind: 'conflict', rel, holder, plugin: LOCAL });
    hook.respond(() => undefined);
    await t.waitFor(() => read(localSource, CURSOR_AGENT) === copyText, 'the resolved source agent');
    assert.equal(read(localSource, 'opencode/agents/reviewer.md'), '---\nname: reviewer\nmode: subagent\n---\nOpenCode instructions.\n');
  },
};
