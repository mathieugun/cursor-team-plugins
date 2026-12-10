'use strict';

// The bundled sample: Try the sample catalog copies it into storage and follows it as a local repository (no git, no
// remote), reveals it and offers the project; ticking review registers it; trying again keeps the user's edits and
// restores deleted files; Open the sample project hands the folder to ui.openFolder (the real vscode.openFolder would
// make this Cursor quit); Remove repository unregisters it and leaves the files in storage.

const fs = require('fs');
const path = require('path');

module.exports = {
  timeoutSec: 120,

  setup() {
    return { settings: {}, data: {} };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const lower = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    const catalogDir = path.join(hook.storage, '.cursor', 'plugins', 'sample-catalog');
    const projectDir = path.join(hook.storage, 'sample-project');
    const localRepositories = () => vscode.workspace.getConfiguration('teamPlugins').inspect('localRepositories').globalValue;
    const samples = () => t.messages('showInformationMessage').filter((c) => c.message.includes('sample catalog'));
    const rest =
      ' Tick review in the Team Plugins view, then open the sample project and ask a new chat to review cart.js.';

    t.step('refuse linked sample destinations');
    const outside = path.join(hook.storage, 'sample-link-target');
    fs.mkdirSync(outside);
    fs.mkdirSync(path.dirname(catalogDir), { recursive: true });
    const before = localRepositories();
    for (const [command, destination] of [['teamPlugins.trySample', catalogDir], ['teamPlugins.openSampleProject', projectDir]]) {
      fs.symlinkSync(outside, destination, process.platform === 'win32' ? 'junction' : 'dir');
      try {
        hook.clearCalls();
        await vscode.commands.executeCommand(command);
        assert.deepEqual(t.messages('showErrorMessage').map((call) => call.message), [
          `Team plugins: cannot copy the sample: sample destination is a linked directory: ${destination}`,
        ]);
        assert.deepEqual(localRepositories(), before);
        assert.deepEqual(t.messages('openFolder'), []);
        assert.deepEqual(fs.readdirSync(outside), []);
      } finally {
        fs.unlinkSync(destination);
      }
    }
    fs.rmdirSync(outside);

    t.step('try the sample');
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.trySample');
    const key = await t.waitFor(() => {
      const state = hook.states().find((s) => t.find(`repo:${s.key}`));
      return state && state.key;
    }, 'the sample repository in the tree');
    await t.waitFor(() => t.find('plugin:sample:review') && t.find('plugin:sample:writing'), 'the sample plugins');
    assert.equal(t.find('plugin:sample:review').checked, false);
    assert.equal(t.find('plugin:sample:writing').checked, false);
    assert.deepEqual(localRepositories(), [catalogDir]);
    assert.ok(fs.existsSync(path.join(catalogDir, 'review', 'skills', 'code-review', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(projectDir, 'cart.js')));
    assert.equal(samples().length, 1, JSON.stringify(t.messages()));
    assert.equal(samples()[0].message, `Team plugins: sample catalog added.${rest}`);
    assert.deepEqual(samples()[0].buttons, ['Open sample project']);
    await t.waitFor(() => hook.reveals().includes(`repo:${key}`), `the repository row revealed (${JSON.stringify(hook.reveals())})`);
    assert.equal(t.messages('openFolder').length, 0, JSON.stringify(t.messages()));

    t.step('tick review');
    await hook.check('plugin:sample:review', true);
    const registered = await t.waitFor(() => hook.registrations()['sample:review'], 'review registered');
    assert.equal(lower(registered), lower(path.join(catalogDir, 'review')));
    const want = `Registered extension plugin: review from ${registered}`;
    await t.waitFor(() => lower(t.pluginsLog()).includes(lower(want)), 'Cursor registered review');

    t.step('try again keeps edits and restores deleted files');
    fs.writeFileSync(path.join(projectDir, 'cart.js'), 'edited');
    const commitSkill = path.join(catalogDir, 'writing', 'skills', 'commit-message', 'SKILL.md');
    fs.rmSync(commitSkill);
    const commitItem = 'item:sample:writing/skills/commit-message';
    await t.waitFor(() => !t.find(commitItem), 'the deleted skill gone from the tree');
    hook.clearCalls();
    hook.respond((r) => (r.kind === 'showInformationMessage' ? 'Open sample project' : undefined));
    await vscode.commands.executeCommand('teamPlugins.trySample');
    assert.equal(samples().length, 1, JSON.stringify(t.messages()));
    assert.equal(samples()[0].message, `Team plugins: the sample catalog is already added.${rest}`);
    assert.deepEqual(localRepositories(), [catalogDir]);
    assert.equal(fs.readFileSync(path.join(projectDir, 'cart.js'), 'utf8'), 'edited');
    assert.ok(fs.existsSync(commitSkill), 'the deleted skill was not restored');
    // Try applies before it reveals: the restored skill is in the tree when the command ends
    assert.ok(t.find(commitItem), 'the restored skill is not in the tree yet');
    const opened = t.messages('openFolder');
    assert.equal(opened.length, 1, JSON.stringify(t.messages()));
    assert.equal(opened[0].path, projectDir);

    t.step('open the sample project');
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.openSampleProject');
    const again = t.messages('openFolder');
    assert.equal(again.length, 1, JSON.stringify(t.messages()));
    assert.equal(again[0].path, projectDir);

    t.step('remove the repository');
    hook.clearCalls();
    hook.respond((r) => (r.kind === 'showWarningMessage' && r.modal ? 'Remove' : undefined));
    await vscode.commands.executeCommand('teamPlugins.removeRepository', { kind: 'repo', key });
    await t.waitFor(() => !hook.registrations()['sample:review'], 'review unregistered');
    await t.waitFor(() => (localRepositories() || []).length === 0, 'localRepositories emptied');
    assert.ok(fs.existsSync(catalogDir), 'the sample files are left in storage');
    await t.idle();
  },
};
