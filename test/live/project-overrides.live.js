'use strict';

// Private project choices ignore retired shared selection settings and leave project files and branch pins alone.
const fs = require('fs');
const path = require('path');

module.exports = {
  setup(ctx) {
    const url = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    return {
      settings: { 'teamPlugins.repositories': [url], 'teamPlugins.enabled': ['team-test:review'] },
      workspaceSettings: {
        'teamPlugins.projectEnabled': ['team-test:docs', 'not-followed:tools'],
        'teamPlugins.projectDisabled': ['team-test:review/skills/security-check'],
        'teamPlugins.projectRepositories': [
          { name: 'team-test', url, branch: 'main' },
          { name: 'not-followed', url: 'https://example.invalid/team.git' },
        ],
      },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const file = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.vscode', 'settings.json');
    const registered = (id) => hook.registrations()[id];
    const security = 'team-test:review/skills/security-check';
    const docs = 'team-test:docs';
    await t.waitFor(() => registered('team-test:review'), 'review registered', 60000);
    await t.idle();
    const before = fs.readFileSync(file, 'utf8');
    assert.ok(!registered(docs), 'retired projectEnabled is ignored');
    assert.ok(fs.existsSync(path.join(registered('team-test:review'), 'skills', 'security-check', 'SKILL.md')));
    assert.equal(t.find(`item:${security}`).checked, true, 'retired projectDisabled is ignored');

    assert.ok(!t.messages().some((m) => /not-followed|example\.invalid/.test(m.message)));
    const copy = registered('team-test:review');
    const config = () => vscode.workspace.getConfiguration('teamPlugins');
    const choose = async (label, confirm) => {
      hook.respond((c) => {
        if (c.kind === 'showQuickPick') {
          return c.items.includes('Use in this project') ? 'Use in this project' : label;
        }
        return c.modal ? confirm : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
    };
    hook.respond((c) => {
      if (c.kind === 'showInputBox') {
        return 'Backend';
      }
      return c.items?.includes('Follow whole plugins') ? 'Follow whole plugins' : undefined;
    });
    await vscode.commands.executeCommand('teamPlugins.savePersonalPreset');
    assert.equal(hook.setup().preset.name, 'Default');

    t.step('a private exclusion survives a preset in which it is redundant');
    await hook.check(`item:${security}`, false);
    await t.waitFor(() => hook.setup().project.disabled.includes(security), 'private exclusion');
    assert.ok(t.find(`customization:${security}`));
    await hook.usePreset('Frontend', { enabled: [], excluded: [] });
    await t.idle();
    assert.ok(hook.setup().project.disabled.includes(security));
    assert.ok(t.find(`customization:${security}`), 'redundant exclusion remains visible');
    assert.match(t.find(`customization:${security}`).tooltip, /Already off in Frontend/);
    await hook.newWindow();
    await choose('Backend');
    assert.equal(hook.setup().preset.name, 'Frontend', 'cancelling the server confirmation keeps the setup');
    await choose('Backend', 'Use');
    assert.equal(hook.setup().preset.name, 'Backend');
    assert.equal(registered('team-test:review'), copy);
    await t.waitFor(() => registered('team-test:review') && !fs.existsSync(path.join(registered('team-test:review'), 'skills', 'security-check')), 'exclusion applied');
    await vscode.commands.executeCommand('teamPlugins.removeCustomization', { key: security });
    await t.waitFor(() => !hook.setup().project.disabled.includes(security), 'exclusion removed');
    await t.waitFor(() => fs.existsSync(path.join(registered('team-test:review'), 'skills', 'security-check', 'SKILL.md')), 'preset selection restored');

    t.step('a private addition survives a redundant preset and reset restores that preset');
    await hook.check(`plugin:${docs}`, true);
    await t.waitFor(() => hook.setup().project.enabled.includes(docs), 'private addition');
    await hook.usePreset('Both', { enabled: ['team-test:review', docs], excluded: [] });
    await t.idle();
    assert.ok(t.find(`customization:${docs}`), 'redundant addition remains visible');
    await vscode.commands.executeCommand('teamPlugins.resetProjectCustomizations');
    await t.waitFor(() => hook.setup().project.enabled.length === 0 && hook.setup().project.disabled.length === 0, 'customizations reset');
    assert.ok(registered(docs), 'reset follows the current preset');
    t.step('whole-plugin actions replace item choices and Use default keeps the result');
    await hook.check(`item:${security}`, false);
    const target = { kind: 'plugin', key: 'team-test:review' };
    await vscode.commands.executeCommand('teamPlugins.setWholePluginOff', target);
    assert.deepEqual(hook.setup().project.disabled, [target.key]);
    assert.ok(!registered(target.key));
    await vscode.commands.executeCommand('teamPlugins.setWholePluginOn', target);
    await choose('Use default');
    assert.equal(hook.setup().preset.name, 'Default');
    assert.deepEqual(hook.setup().project, { enabled: [target.key], disabled: [] });
    assert.equal(registered(target.key), copy);
    assert.deepEqual(config().get('enabled'), [target.key]);
    assert.deepEqual(config().get('excluded'), []);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'selection never changes project settings or branch pin');
  },
};
