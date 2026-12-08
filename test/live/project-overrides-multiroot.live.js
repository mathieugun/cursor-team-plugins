'use strict';

// Project overrides in a two-folder workspace: Enable and Disable in this project from the second folder clear the
// conflicting overrides of the first folder and of the workspace file; removing the second folder drops its overrides.
// Only the second folder is removed: changing the first one restarts the extension host.

const fs = require('fs');
const path = require('path');

module.exports = {
  timeoutSec: 120,
  // its setup returns folders: a launch can't switch its workspace, so it needs its own
  launch: 'own',

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    return {
      settings: { 'teamPlugins.repositories': [bare], 'teamPlugins.enabled': ['team-test:review'] },
      folders: [
        {
          name: 'a',
          settings: {
            'teamPlugins.projectDisabled': ['team-test:docs'],
            'teamPlugins.projectEnabled': ['team-test:review'],
          },
        },
        { name: 'b' },
      ],
      workspaceFileSettings: {
        'teamPlugins.projectDisabled': ['team-test:docs'],
        'teamPlugins.projectPlugins': ['team-test:review'],
      },
      data: { bare },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const readJson = (file) => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        if (err.code === 'ENOENT') {
          return {};
        }
        throw err;
      }
    };
    const folders = {};
    const settingsOf = (name) => readJson(path.join(folders[name], '.vscode', 'settings.json'));
    const workspaceFile = () => readJson(vscode.workspace.workspaceFile.fsPath);
    const pickB = () =>
      hook.respond((c) =>
        c.kind === 'showWorkspaceFolderPick' ? vscode.workspace.workspaceFolders.find((f) => f.name === 'b') : undefined,
      );
    const registered = (key) => hook.registrations()[key];

    t.step('two folders open, review registered, docs not');
    assert.deepEqual(
      vscode.workspace.workspaceFolders.map((f) => f.name),
      ['a', 'b'],
    );
    assert.ok(vscode.workspace.workspaceFile, 'no workspace file');
    for (const f of vscode.workspace.workspaceFolders) {
      folders[f.name] = f.uri.fsPath;
    }
    await t.waitFor(() => registered('team-test:review'), 'review registered', 60000);
    await t.idle();
    assert.ok(!registered('team-test:docs'), 'docs registered');

    t.step('Enable in this project from folder b clears the disables of folder a and of the workspace file');
    hook.clearCalls();
    pickB();
    await vscode.commands.executeCommand('teamPlugins.enableInProject', { kind: 'plugin', key: 'team-test:docs' });
    await t.waitFor(() => registered('team-test:docs'), 'docs registered', 60000);
    await t.idle();
    assert.ok(t.messages('showWorkspaceFolderPick').length >= 1, JSON.stringify(hook.calls()));
    const b = settingsOf('b');
    assert.deepEqual(b['teamPlugins.projectEnabled'], ['team-test:docs']);
    assert.ok(
      (b['teamPlugins.projectRepositories'] || []).some((r) => r.name === 'team-test'),
      JSON.stringify(b),
    );
    const a = settingsOf('a');
    assert.ok(!('teamPlugins.projectDisabled' in a), JSON.stringify(a));
    assert.deepEqual(a['teamPlugins.projectEnabled'], ['team-test:review']);
    let wf = workspaceFile();
    assert.ok(!('teamPlugins.projectDisabled' in wf.settings), JSON.stringify(wf));
    assert.deepEqual(wf.settings['teamPlugins.projectPlugins'], ['team-test:review']);

    t.step('Disable in this project from folder b clears the enables of folder a and of the workspace file');
    hook.clearCalls();
    pickB();
    await vscode.commands.executeCommand('teamPlugins.disableInProject', { kind: 'plugin', key: 'team-test:review' });
    await t.waitFor(() => !registered('team-test:review'), 'review unregistered', 60000);
    await t.idle();
    const b2 = settingsOf('b');
    assert.ok((b2['teamPlugins.projectDisabled'] || []).includes('team-test:review'), JSON.stringify(b2));
    assert.deepEqual(b2['teamPlugins.projectEnabled'], ['team-test:docs']);
    const a2 = settingsOf('a');
    assert.ok(!('teamPlugins.projectEnabled' in a2), JSON.stringify(a2));
    wf = workspaceFile();
    assert.ok(!('teamPlugins.projectPlugins' in wf.settings), JSON.stringify(wf));
    assert.ok(t.find('plugin:team-test:review').description.includes('disabled in this project'));
    assert.ok(registered('team-test:docs'), 'docs unregistered');

    t.step('removing folder b drops its overrides');
    const bText = fs.readFileSync(path.join(folders.b, '.vscode', 'settings.json'), 'utf8');
    assert.equal(vscode.workspace.updateWorkspaceFolders(1, 1), true);
    await t.waitFor(() => vscode.workspace.workspaceFolders.length === 1, 'one folder left', 30000);
    await t.waitFor(() => registered('team-test:review'), 'review registered again', 60000);
    await t.waitFor(() => !registered('team-test:docs'), 'docs unregistered', 60000);
    await t.idle();
    assert.equal(fs.readFileSync(path.join(folders.b, '.vscode', 'settings.json'), 'utf8'), bText);
    const a3 = settingsOf('a');
    assert.ok(!('teamPlugins.projectEnabled' in a3) && !('teamPlugins.projectDisabled' in a3), JSON.stringify(a3));
    assert.deepEqual(workspaceFile().folders, [{ path: 'a' }]);
    assert.ok(!(t.find('plugin:team-test:review').description || '').includes('disabled in this project'));
    t.noSpinner();
  },
};
