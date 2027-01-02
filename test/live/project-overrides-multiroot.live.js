'use strict';

// A multi-root workspace has one private selection; retired settings in every scope stay untouched.
const fs = require('fs');
const path = require('path');

module.exports = {
  timeoutSec: 120,
  launch: 'own',
  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    return {
      settings: { 'teamPlugins.repositories': [bare], 'teamPlugins.enabled': ['team-test:review'] },
      folders: [
        { name: 'a', settings: { 'teamPlugins.projectDisabled': ['team-test:review'] } },
        { name: 'b', settings: { 'teamPlugins.projectEnabled': ['team-test:docs'] } },
      ],
      workspaceFileSettings: { 'teamPlugins.projectDisabled': ['team-test:review'] },
      data: { bare },
    };
  },
  async run(t) {
    const { hook, assert, vscode } = t;
    const files = vscode.workspace.workspaceFolders.map((f) => path.join(f.uri.fsPath, '.vscode', 'settings.json'));
    files.push(vscode.workspace.workspaceFile.fsPath);
    const before = files.map((file) => fs.readFileSync(file, 'utf8'));
    // the workspace file names the scope, not its first folder
    assert.equal(hook.setupDescription(), path.basename(vscode.workspace.workspaceFile.fsPath, '.code-workspace'));
    assert.notEqual(hook.setupDescription(), vscode.workspace.workspaceFolders[0].name);
    await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    assert.ok(!hook.registrations()['team-test:docs']);
    await hook.check('plugin:team-test:docs', true);
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered');
    assert.ok(hook.setup().project.enabled.includes('team-test:docs'));
    assert.deepEqual(files.map((file) => fs.readFileSync(file, 'utf8')), before);
    await vscode.commands.executeCommand('teamPlugins.resetProjectCustomizations');
    await t.waitFor(() => !hook.registrations()['team-test:docs'], 'docs follows the preset');
    assert.deepEqual(files.map((file) => fs.readFileSync(file, 'utf8')), before);

    t.step('an original is not removed once what replaces it is off');
    const rule = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.cursor', 'rules', 'shared.mdc');
    const questions = () => t.messages('showWarningMessage').filter((c) => c.message.startsWith('Turn on team-test:docs in your other projects too?'));
    const share = async (name, beforeRemoval, answer) => {
      fs.mkdirSync(path.dirname(rule), { recursive: true });
      fs.writeFileSync(rule, `---\ndescription: Shared ${name}\n---\nText.\n`);
      hook.respond(async (c, args) => {
        if (c.kind === 'showQuickPick') {
          return args[0].find((i) => i.label === 'team-test:docs');
        }
        if (c.kind === 'showInputBox') {
          return name;
        }
        if (c.kind === 'showInformationMessage' && c.message.startsWith('Copied the rule')) {
          assert.ok(c.buttons.includes('Move the original to the trash'), JSON.stringify(c));
          await beforeRemoval(`item:team-test:docs/rules/${name}.mdc`);
          return 'Move the original to the trash';
        }
        return c.modal ? answer : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.shareWithTeam', vscode.Uri.file(rule));
    };
    await share('shared', async (row) => {
      await hook.check(row, false);
      await t.idle();
    });
    await t.waitFor(() => t.messages('showInformationMessage').some((c) => /left .*shared\.mdc in place because/.test(c.message)), 'the original to be left');
    assert.ok(fs.existsSync(rule));
    assert.equal(questions().length, 0);

    t.step('a team copy that is on only temporarily does not replace the original');
    await share('window-only', async (row) => {
      await vscode.commands.executeCommand('teamPlugins.addTemporarily', { key: row.slice('item:'.length) });
      await hook.check(row, false);
      await t.idle();
      assert.match(t.find(row).contextValue, /temporaryOnly/);
    });
    await t.waitFor(() => t.messages('showInformationMessage').filter((c) => /left .*shared\.mdc in place because/.test(c.message)).length > 0, 'the original to be left');
    await t.idle();
    assert.ok(fs.existsSync(rule));
    assert.equal(questions().length, 0);
    await vscode.commands.executeCommand('teamPlugins.clearTemporary');

    t.step('a rule of a workspace folder: asked, as the folder opened alone is another project');
    await share('second', async () => {}, undefined);
    await t.waitFor(() => questions().length === 1, 'the question');
    await t.idle();
    assert.ok(fs.existsSync(rule), 'dismissed: nothing is removed');
    await share('third', async () => {}, 'This project only');
    await t.waitFor(() => !fs.existsSync(rule), 'the original to go');
    assert.equal(questions().length, 2);
  },
};
