'use strict';

const fs = require('fs');
const path = require('path');
const { writeFile } = require('../helpers');

const SENTINEL = 'OUTSIDE_MCP_SECRET_SENTINEL';
const SKILL = '---\nname: different-name\ndescription: Test skill\n---\nCheck this.\n';
const AGENT = '---\nname: Nested Agent\ndescription: Test subagent\n---\nRead this.\n';

module.exports = {
  setup(ctx) {
    const home = path.join(ctx.repos, 'outside-home');
    fs.mkdirSync(home);
    const localSkill = writeFile(
      home,
      '.cursor/plugins/local/local-tools/skills/code-review/SKILL.md',
      '---\ndescription: Local test skill\n---\nCheck this.\n',
    );
    writeFile(
      home,
      '.cursor/plugins/local/local-tools/mcp.json',
      `{"mcpServers":{"local-srv":{"command":"node","env":{"SECRET":"${SENTINEL}"}}}}`,
    );
    const localHook = writeFile(
      home,
      '.cursor/plugins/local/local-tools/hooks/hooks.json',
      JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo ok' }] } }),
    );
    const cacheRule = writeFile(home, '.cursor/plugins/cache/acme/helper/1.0.0/rules/cache-rule.mdc', 'Cache rule.\n');
    const cacheNew = writeFile(home, '.cursor/plugins/cache/acme/helper/1.0.0/.cache-complete', '');
    writeFile(home, '.cursor/plugins/cache/acme/helper/0.9.0/rules/old-rule.mdc', 'Old rule.\n');
    const cacheOld = writeFile(home, '.cursor/plugins/cache/acme/helper/0.9.0/.cache-complete', '');
    fs.utimesSync(cacheOld, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    fs.utimesSync(cacheNew, new Date(1_700_000_100_000), new Date(1_700_000_100_000));
    const claudeDir = path.join(ctx.repos, 'claude-ext-plugin');
    const claudeCmd = writeFile(claudeDir, 'commands/claude-cmd.md', 'Claude command.\n');
    writeFile(
      home,
      '.claude/plugins/installed_plugins.json',
      JSON.stringify({ plugins: { 'claude-ext@m': [{ scope: 'user', installPath: claudeDir }] } }),
    );
    writeFile(home, '.claude/settings.json', JSON.stringify({ enabledPlugins: { 'claude-ext@m': true } }));

    writeFile(ctx.ws, 'AGENTS.md', 'Project instructions.');
    writeFile(ctx.ws, '.cursor/skills/SKILL.md', SKILL);
    const skill = writeFile(ctx.ws, '.cursor/skills/group/code-review/SKILL.md', SKILL);
    const agent = writeFile(ctx.ws, '.cursor/agents/group/nested-agent.MD', AGENT);
    const mcp = writeFile(ctx.ws, '.cursor/mcp.json', `{"mcpServers":{"fixture":{"command":"node","env":{"SECRET":"${SENTINEL}"}}}}`);
    return {
      env: { TEAM_PLUGINS_OUTSIDE_FIXTURE_HOME: home },
      data: {
        workspace: ctx.ws,
        skill,
        agent,
        mcp,
        localSkill,
        localHook,
        cacheRule,
        claudeCmd,
        bare: ctx.makeTestRepo(path.join(ctx.repos, 'team.git')),
      },
    };
  },

  async run(t) {
    const { assert, hook, vscode, data } = t;
    const commands = vscode.commands;
    const find = (label) => {
      const walk = (nodes) => {
        for (const node of nodes) {
          const found = node.label === label ? node : walk(node.children);
          if (found) {
            return found;
          }
        }
        return undefined;
      };
      return walk(hook.outside().nodes);
    };

    t.step('verify the view starts collapsed without scanning or a team repository');
    const ext = vscode.extensions.getExtension('mathieugun.cursor-team-plugins');
    assert.deepEqual(ext.packageJSON.contributes.views.teamPlugins.map(({ id, name, visibility }) => [id, name, visibility]), [
      ['teamPlugins.setup', 'My setup', undefined],
      ['teamPlugins.plugins', 'Catalog', undefined],
      ['teamPlugins.outside', 'Outside team plugins', 'collapsed'],
    ]);
    await hook.idle();
    assert.equal(hook.outside().scans, 0);
    assert.deepEqual(hook.states(), []);

    t.step('expand the actual view and open a skill, an MCP config, and other plugin files');
    await commands.executeCommand('teamPlugins.outside.focus');
    await t.waitFor(() => find('code-review'), 'the outside tree');
    assert.equal(hook.outside().scans, 1);
    // the sidebar is on screen now: without a repository My setup is not in it, and only the welcome text shows
    assert.equal(hook.setupVisible(), false, 'My setup is hidden');
    assert.deepEqual(hook.tree(), [], 'Catalog has no row, not even the one that adds a repository');
    assert.deepEqual(hook.outside().nodes.map((row) => row.label), ['Project', 'Personal', 'Other plugins']);
    assert.equal(find('code-review').contextValue, 'outsideShareable');
    assert.equal(find('AGENTS.md').contextValue, 'outsideFile');
    assert.equal(find('skills').contextValue, 'outsideFile');
    assert.equal(find('fixture').contextValue, 'outsideFile');

    const otherGroup = hook.outside().nodes.find((row) => row.label === 'Other plugins');
    assert.ok(otherGroup.children.some((n) => n.label.includes('Marketplace plugins stay cached on disk')));
    assert.ok(otherGroup.children.some((n) => n.label.includes('Claude Code plugins require third-party plugin import')));
    const localPlugin = otherGroup.children.find((n) => n.label === 'local-tools');
    const cachePlugin = otherGroup.children.find((n) => n.label === 'helper');
    const claudePlugin = otherGroup.children.find((n) => n.label === 'claude-ext@m');
    assert.ok(localPlugin && cachePlugin && claudePlugin);
    assert.match(cachePlugin.tooltip, /1 older cached version also on disk/);
    assert.equal(cachePlugin.children.length, 1);
    const localSkillRow = localPlugin.children.find((n) => n.label === 'code-review');
    const localHooksRow = localPlugin.children.find((n) => n.label === 'Hooks');
    const cacheRuleRow = cachePlugin.children.find((n) => n.label === 'cache-rule');
    const claudeCmdRow = claudePlugin.children.find((n) => n.label === 'claude-cmd');
    for (const row of [...localPlugin.children, ...localHooksRow.children, ...cachePlugin.children, ...claudePlugin.children]) {
      assert.equal(row.contextValue, 'outsideFile');
    }
    assert.ok(!JSON.stringify(hook.outside()).includes(SENTINEL));
    for (const [row, expected] of [
      [find('code-review'), data.skill],
      [find('fixture'), data.mcp],
      [localSkillRow, data.localSkill],
      [localHooksRow.children[0], data.localHook],
      [cacheRuleRow, data.cacheRule],
      [claudeCmdRow, data.claudeCmd],
    ]) {
      const editor = await hook.openOutside(row.id);
      assert.equal(path.relative(expected, editor.document.uri.fsPath), '');
    }

    t.step('refresh after a fixture change');
    writeFile(data.workspace, '.cursor/rules/added.mdc', 'Shown after Refresh.');
    assert.equal(find('added'), undefined);
    await commands.executeCommand('teamPlugins.refreshOutside');
    assert.ok(find('added'));

    t.step('enable a team child and update only the existing inventory');
    const config = vscode.workspace.getConfiguration('teamPlugins');
    await config.update('repositories', [data.bare], vscode.ConfigurationTarget.Global);
    const teamSkill = 'item:team-test:review/skills/code-review';
    await t.waitFor(() => t.find(teamSkill), 'the team skill', 45000);
    await hook.idle();
    assert.ok(!find('code-review').description.includes('Also in enabled team plugin'));
    const scans = hook.outside().scans;
    writeFile(data.workspace, '.cursor/rules/only-on-disk.mdc', 'Invisible until the next scan.');
    await hook.check(teamSkill, true);
    await t.waitFor(() => find('code-review').description.includes('Also in enabled team plugin'), 'the selected team marker');
    assert.equal(hook.outside().scans, scans);
    assert.equal(find('only-on-disk'), undefined);
    assert.match(find('code-review').tooltip, /team-test:review/);
    const localAfter = hook.outside().nodes
      .find((row) => row.label === 'Other plugins')
      .children.find((n) => n.label === 'local-tools')
      .children.find((n) => n.label === 'code-review');
    assert.ok(localAfter.description.includes('Also in enabled team plugin'));

    t.step('share the provider row for the nested uppercase-extension subagent');
    hook.clearCalls();
    hook.respond((call) =>
      call.kind === 'showQuickPick' && call.placeHolder === 'Plugin to copy nested-agent to' ? 'team-test:review' : undefined,
    );
    await hook.shareOutside(find('Nested Agent').id);
    const copied = 'team-test:review/agents/nested-agent.md';
    const item = await t.waitFor(() => t.find(`item:${copied}`), 'the copied subagent');
    assert.equal(item.checked, true);
    assert.ok(hook.setup().project.enabled.includes(copied));
    const registeredFile = await t.waitFor(() => {
      const registered = hook.registrations()['team-test:review'];
      const file = registered && path.join(registered, 'agents', 'nested-agent.md');
      return file && fs.existsSync(file) && file;
    }, 'the registered subagent file');
    assert.equal(fs.readFileSync(registeredFile, 'utf8'), AGENT);
    assert.ok(fs.existsSync(data.agent));
    const offer = await t.waitFor(
      () => t.messages('showInformationMessage').find((call) => call.message.startsWith('Copied the agent nested-agent')),
      'the Share completion message',
    );
    assert.ok(offer.buttons.includes('Move the original to the trash'));
    assert.ok(!JSON.stringify(hook.logLines()).includes(SENTINEL));

    t.step('reopen the view and pick up the unrelated disk addition');
    const beforeReopen = hook.outside().scans;
    await commands.executeCommand('workbench.action.closeSidebar');
    await t.waitFor(() => !hook.outside().visible, 'the hidden outside view');
    assert.equal(hook.outside().scans, beforeReopen);
    await commands.executeCommand('teamPlugins.outside.focus');
    await t.waitFor(() => find('only-on-disk'), 'automatic rescan on reopening');
    assert.equal(hook.outside().scans, beforeReopen + 1);
  },
};
