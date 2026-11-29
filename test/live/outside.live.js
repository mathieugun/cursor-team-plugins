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
    writeFile(ctx.ws, 'AGENTS.md', 'Project instructions.');
    writeFile(ctx.ws, '.cursor/skills/SKILL.md', SKILL);
    const skill = writeFile(ctx.ws, '.cursor/skills/group/code-review/SKILL.md', SKILL);
    const agent = writeFile(ctx.ws, '.cursor/agents/group/nested-agent.MD', AGENT);
    const mcp = writeFile(ctx.ws, '.cursor/mcp.json', `{"mcpServers":{"fixture":{"command":"node","env":{"SECRET":"${SENTINEL}"}}}}`);
    return {
      env: { TEAM_PLUGINS_OUTSIDE_FIXTURE_HOME: home },
      data: { workspace: ctx.ws, skill, agent, mcp, bare: ctx.makeTestRepo(path.join(ctx.repos, 'team.git')) },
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
      ['teamPlugins.plugins', 'Plugins', undefined],
      ['teamPlugins.outside', 'Outside team plugins', 'collapsed'],
    ]);
    await hook.idle();
    assert.equal(hook.outside().scans, 0);
    assert.deepEqual(hook.states(), []);

    t.step('expand the actual view and open a skill and an MCP config');
    await commands.executeCommand('teamPlugins.outside.focus');
    await t.waitFor(() => find('code-review'), 'the outside tree');
    assert.equal(hook.outside().scans, 1);
    assert.deepEqual(hook.outside().nodes.map((row) => row.label), ['Project', 'Personal']);
    assert.equal(find('code-review').contextValue, 'outsideShareable');
    assert.equal(find('AGENTS.md').contextValue, 'outsideFile');
    assert.equal(find('skills').contextValue, 'outsideFile');
    assert.equal(find('fixture').contextValue, 'outsideFile');
    assert.ok(!JSON.stringify(hook.outside()).includes(SENTINEL));
    for (const [label, expected] of [['code-review', data.skill], ['fixture', data.mcp]]) {
      const editor = await hook.openOutside(find(label).id);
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

    t.step('share the provider row for the nested uppercase-extension subagent');
    hook.clearCalls();
    hook.respond((call) =>
      call.kind === 'showQuickPick' && call.placeHolder === 'Plugin to copy nested-agent to' ? 'team-test:review' : undefined,
    );
    await hook.shareOutside(find('Nested Agent').id);
    const copied = 'team-test:review/agents/nested-agent.md';
    const item = await t.waitFor(() => t.find(`item:${copied}`), 'the copied subagent');
    assert.equal(item.checked, true);
    assert.ok(vscode.workspace.getConfiguration('teamPlugins').get('enabled').includes(copied));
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
