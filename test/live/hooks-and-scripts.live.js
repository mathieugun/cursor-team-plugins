'use strict';

const fs = require('fs');
const path = require('path');
const { commitAll, git, makePlugin, writeFile } = require('../helpers');
const { readHooks } = require('../../lib/hooks');

const PLUGIN = 'fixture-team:example';
const GROUP = `item:${PLUGIN}/hooks`;
const EVENT = `hookEvent:${PLUGIN}/hooks:sessionEnd`;
const SCRIPT = `file:${PLUGIN}:${encodeURIComponent('scripts/tool.py')}`;
const SKILL_SCRIPT = `file:${PLUGIN}/skills/check:${encodeURIComponent('scripts/check.py')}`;
const SKILL_FILE = `file:${PLUGIN}/skills/check:${encodeURIComponent('references/guide.md')}`;
const DEFAULT = 'hooks/hooks.json';
const CUSTOM = 'config/alternate.json';
const HOOK_CONFIG = JSON.stringify({ version: 1, hooks: { sessionEnd: [{ command: 'echo fixture hook' }] } });
const NEW_SKILL = 'skills/new-check/SKILL.md';

module.exports = {
  setup(ctx) {
    const seed = path.join(ctx.repos, 'seed');
    const bare = path.join(ctx.repos, 'team.git');
    writeFile(seed, '.cursor-plugin/marketplace.json', JSON.stringify({
      name: 'fixture-team', plugins: [{ name: 'example', source: './example' }],
    }));
    makePlugin(seed, 'example', { skills: ['check'], rules: ['style.mdc'], extra: {
      [DEFAULT]: HOOK_CONFIG,
      'scripts/tool.py': '# plugin script\n',
      'skills/check/scripts/check.py': '# skill script\n',
      'skills/check/references/guide.md': '# guide\n',
      'commands/run.md': 'Run the check.\n',
      'agents/checker.md': 'Check the work.\n',
      'mcp.json': '{ "mcpServers": { "fixture-check": { "url": "http://127.0.0.1:9/check" } } }\n',
    } });
    git(['init', '-q', '-b', 'main'], seed);
    const initial = commitAll(seed, 'Plugin with default hooks and scripts');
    writeFile(seed, `example/${CUSTOM}`, HOOK_CONFIG);
    writeFile(seed, 'example/.cursor-plugin/plugin.json', JSON.stringify({ name: 'example', displayName: 'Example', author: {} }));
    writeFile(seed, 'example/.claude-plugin/plugin.json', JSON.stringify({ name: 'example', hooks: CUSTOM }));
    writeFile(seed, 'example/scripts/tool.py', '# updated plugin script\n');
    writeFile(seed, `example/${NEW_SKILL}`, '---\nname: new-check\ndescription: Check new work.\n---\nRead the result.\n');
    const next = commitAll(seed, 'Move hook configuration');
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    git(['update-ref', 'refs/heads/main', initial], bare);
    return {
      settings: { 'teamPlugins.repositories': [{ url: ctx.url(bare), branch: 'main' }], 'teamPlugins.enabled': [PLUGIN] },
      data: { bare, next },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const registration = () => hook.registrations()[PLUGIN];
    const copy = await t.waitFor(registration, 'whole plugin registered', 60000);
    await t.idle();
    const source = path.join(t.cloneDir(), 'example');
    const sameFile = (file) => assert.deepEqual(fs.readFileSync(path.join(copy, file)), fs.readFileSync(path.join(source, file)));
    const reloads = () => (t.pluginsLog().match(/Plugins reload completed: .*?, 0 failures/g) || []).length;
    const waitForReload = (before, change) => t.waitFor(() => reloads() > before, `Cursor to reload plugins after ${change}`);

    t.step('check the fully enabled plugin copy and its MCP registration');
    assert.ok(copy.includes(`${path.sep}filtered${path.sep}`), copy);
    for (const file of ['skills/check/SKILL.md', 'rules/style.mdc', 'commands/run.md', 'agents/checker.md', 'mcp.json', DEFAULT]) {
      sameFile(file);
    }
    assert.deepEqual(readHooks(copy).events, ['sessionEnd']);
    await t.waitFor(() => t.mcpLogs().some((name) => name.endsWith('-fixture-check.workbench.log')), 'the fixture MCP server');
    await waitForReload(0, 'startup');

    t.step('show one checkbox and open the original hook and script files');
    assert.equal(t.find(GROUP).checked, true);
    const skillFolder = t.find(`folder:${PLUGIN}/skills/check:references`);
    assert.equal(skillFolder.icon, 'folder');
    assert.equal(skillFolder.checked, null);
    assert.deepEqual(skillFolder.children.map((n) => n.label), ['guide.md']);
    assert.equal(t.find(`folder:${PLUGIN}:scripts`).icon, 'folder');
    assert.equal(t.find(SKILL_FILE).icon, 'file');
    assert.deepEqual(t.find(`item:${PLUGIN}/skills/check`).children.map((n) => n.label), ['references', 'scripts']);
    for (const [id, file] of [
      [GROUP, DEFAULT],
      [EVENT, DEFAULT],
      [SCRIPT, 'scripts/tool.py'],
      [SKILL_SCRIPT, 'skills/check/scripts/check.py'],
      [SKILL_FILE, 'skills/check/references/guide.md'],
    ]) {
      if (id !== GROUP) {
        assert.equal(t.find(id).checked, null);
      }
      const editor = await hook.open(id);
      assert.equal(editor.document.uri.fsPath, path.join(source, file));
    }

    t.step('untick Hooks and keep the rest of the full selection');
    const beforeHooksDisabled = reloads();
    await hook.check(GROUP, false);
    await t.idle();
    assert.equal(registration(), copy);
    assert.deepEqual(readHooks(copy).events, []);
    assert.ok(!fs.existsSync(path.join(copy, DEFAULT)));
    for (const file of ['rules/style.mdc', 'skills/check/scripts/check.py', 'skills/check/references/guide.md', 'scripts/tool.py']) {
      sameFile(file);
    }
    assert.ok(vscode.workspace.getConfiguration('teamPlugins').get('excluded').includes(`${PLUGIN}/hooks`));
    await waitForReload(beforeHooksDisabled, 'unticking Hooks');

    t.step('sync hooks in the fallback manifest after Cursor rejects the higher-priority manifest');
    const beforeSync = reloads();
    const update = await t.git(['update-ref', 'refs/heads/main', t.data.next], t.data.bare);
    assert.equal(update.code, 0, update.stderr);
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.idle();
    assert.equal(registration(), copy);
    assert.equal(t.find(GROUP).checked, false);
    assert.deepEqual(readHooks(copy).events, []);
    assert.equal(fs.readFileSync(path.join(copy, 'scripts/tool.py'), 'utf8').trim(), '# updated plugin script');
    sameFile(NEW_SKILL);
    const newSkill = `item:${PLUGIN}/skills/new-check`;
    assert.equal(t.find(newSkill).checked, true);
    await waitForReload(beforeSync, 'syncing the new skill');
    const editor = await hook.open(EVENT);
    assert.equal(editor.document.uri.fsPath, path.join(source, CUSTOM));

    t.step('untick and re-enable the new skill at the same path');
    const beforeSkillDisabled = reloads();
    await hook.check(newSkill, false);
    await t.idle();
    assert.equal(registration(), copy);
    assert.ok(!fs.existsSync(path.join(copy, NEW_SKILL)));
    assert.ok(fs.existsSync(path.join(source, NEW_SKILL)));
    await waitForReload(beforeSkillDisabled, 'unticking the new skill');
    const beforeSkillEnabled = reloads();
    await hook.check(newSkill, true);
    await t.idle();
    assert.equal(registration(), copy);
    sameFile(NEW_SKILL);
    await waitForReload(beforeSkillEnabled, 'ticking the new skill');

    t.step('re-enable Hooks');
    const beforeHooksEnabled = reloads();
    await hook.check(GROUP, true);
    await t.idle();
    assert.equal(registration(), copy);
    assert.equal(t.find(GROUP).checked, true);
    assert.deepEqual(readHooks(copy).events, ['sessionEnd']);
    sameFile(CUSTOM);
    await waitForReload(beforeHooksEnabled, 'ticking Hooks');
  },
};
