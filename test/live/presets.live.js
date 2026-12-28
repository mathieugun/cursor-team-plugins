'use strict';

// Presets of marketplace.json: preview and copy, Save as team preset… (new and replace, the file's key order,
// Local changes), Remove preset…, Copy invite link with a preset, and the picker after adding a repository.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { SAMPLE_PRESETS } = require('../../scripts/make-test-repo');
const { startOpenGitServer } = require('./open-git-server');

module.exports = {
  timeoutSec: 180,

  setup(ctx) {
    ctx.makeTestRepo(path.join(ctx.repos, 'team.git'), { presets: SAMPLE_PRESETS });
    const two = ctx.makeTestRepo(path.join(ctx.repos, 'team-two.git'), { name: 'team-two', presets: SAMPLE_PRESETS });
    const three = ctx.makeTestRepo(path.join(ctx.repos, 'team-three.git'), { name: 'team-three', presets: SAMPLE_PRESETS });
    const threeFolder = path.join(ctx.repos, 'team-three');
    execFileSync('git', ['clone', '-q', three, threeFolder]);
    return {
      settings: { 'teamPlugins.enabled': [] },
      data: { reposRoot: ctx.repos, two, threeFolder },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const config = () => vscode.workspace.getConfiguration('teamPlugins');
    const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
    const modals = () => t.messages('showWarningMessage').filter((c) => c.modal);
    const infos = () => t.messages('showInformationMessage').map((c) => c.message);
    const server = await startOpenGitServer(data.reposRoot);
    try {
      t.step('configure team-test over HTTP (an invite link needs a network URL)');
      await config().update('repositories', [server.url('team.git')], vscode.ConfigurationTarget.Global);
      await t.waitFor(() => t.find('plugin:team-test:review'), 'team-test loaded', 60000);
      await t.idle();
      const key = hook.states()[0].key;
      const repoArg = { kind: 'repo', key };

      t.step('Save as team preset…: refused while nothing is ticked');
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.savePreset', repoArg);
      assert.ok(
        infos().includes('Team plugins: nothing of team-test is ticked. Tick its plugins or items, then save them as a preset.'),
        JSON.stringify(t.messages()),
      );
      assert.equal(t.messages('showQuickPick').length + t.messages('showInputBox').length, 0, JSON.stringify(t.messages()));

      t.step('a team preset changed while the confirmation is open cannot be copied or activated');
      const market = path.join(t.cloneDir(key), '.cursor-plugin', 'marketplace.json');
      const original = fs.readFileSync(market, 'utf8');
      const setupFile = path.join(hook.storage, 'setup.json');
      const before = fs.readFileSync(setupFile, 'utf8');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return ['reviewer', 'Copy and use in this project…', 'Only current items'].find((label) => r.items.includes(label));
        }
        if (r.kind === 'showInputBox') {
          return 'Stale';
        }
        if (r.modal && r.buttons.includes('Copy and use')) {
          const changed = JSON.parse(original);
          changed.teamPresets.reviewer.enable = ['docs'];
          fs.writeFileSync(market, JSON.stringify(changed));
          return 'Copy and use';
        }
      });
      await vscode.commands.executeCommand('teamPlugins.applyPreset', repoArg);
      assert.ok(t.messages('showErrorMessage').some((r) => /preset changed/.test(r.message)), JSON.stringify(t.messages()));
      assert.equal(fs.readFileSync(setupFile, 'utf8'), before);
      assert.deepEqual(hook.registrations(), {});
      fs.writeFileSync(market, original);
      await t.idle();

      t.step('preview reviewer and copy it as a personal preset');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return ['reviewer', 'Make a personal copy…', 'Follow whole plugins'].find((label) => r.items.includes(label));
        }
        return r.kind === 'showInputBox' ? 'My Review' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.applyPreset', repoArg);
      await t.idle();
      const pick = t.messages('showQuickPick')[0];
      assert.equal(pick.canPickMany, false);
      assert.deepEqual(pick.items, ['reviewer', 'writer']);
      assert.match(pick.placeHolder, /^Team presets from team-test/);
      assert.deepEqual(modals(), []);
      assert.equal(hook.setup().preset.name, 'Default');
      assert.deepEqual(hook.registrations(), {});

      t.step('use My Review after confirming its servers, then tick docs');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return ['My Review', 'Use in this project'].find((label) => r.items.includes(label));
        }
        return r.modal ? 'Use' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
      await t.idle();
      assert.equal(hook.setup().preset.name, 'My Review');
      assert.match(modals()[0].detail, /review\/mcp\/lint/);
      assert.match(modals()[0].detail, /review\/mcp\/tickets/);
      await hook.check('plugin:team-test:docs', true);

      t.step('the team authoring preview lists excluded items and can be cancelled');
      await hook.check('item:team-test:review/skills/security-check', false);
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return 'New preset…';
        }
        return r.kind === 'showInputBox' ? 'partial' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.savePreset', repoArg);
      await t.idle();
      assert.equal(modals().length, 1, JSON.stringify(t.messages()));
      assert.match(modals()[0].detail, /review\/skills\/security-check/);
      assert.deepEqual(readJson(market).teamPresets, SAMPLE_PRESETS);
      await vscode.commands.executeCommand('teamPlugins.removeCustomization', { key: 'team-test:review/skills/security-check' });

      t.step('Save as team preset…: a new preset');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return 'New preset…';
        }
        if (r.kind === 'showInputBox') {
          return r.prompt === 'Name of the new preset in team-test' ? 'mine' : 'Mine';
        }
        return r.modal ? 'Save team preset' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.savePreset', repoArg);
      await t.idle();
      let presets = readJson(market).teamPresets;
      assert.deepEqual(presets.mine, { description: 'Mine', enable: ['review', 'docs'] });
      assert.deepEqual(presets.reviewer, SAMPLE_PRESETS.reviewer);
      assert.deepEqual(presets.writer, SAMPLE_PRESETS.writer);
      const saved = await t.waitFor(
        () => t.messages('showInformationMessage').find((c) => c.message.startsWith('Saved the preset mine in team-test')),
        'the Saved message',
      );
      assert.deepEqual(saved.buttons, ['Commit and push']);
      await t.waitFor(() => t.find(`change:${key}|.cursor-plugin/marketplace.json`), 'marketplace.json under Local changes');

      t.step('Save as team preset…: replace it, keeping its place');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return 'Replace mine';
        }
        return r.kind === 'showInputBox' ? 'Mine 2' : r.modal ? 'Save team preset' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.savePreset', repoArg);
      await t.idle();
      const described = t.messages('showInputBox').find((c) => c.prompt.startsWith('Description of the preset mine'));
      assert.equal(described.value, 'Mine');
      presets = readJson(market).teamPresets;
      assert.deepEqual(Object.keys(presets), ['reviewer', 'writer', 'mine']);
      assert.deepEqual(presets.mine, { description: 'Mine 2', enable: ['review', 'docs'] });

      t.step('Save as team preset…: a new preset with a taken name asks to replace it');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return 'New preset…';
        }
        return r.kind === 'showInputBox' ? 'writer' : undefined; // the replace question is declined
      });
      await vscode.commands.executeCommand('teamPlugins.savePreset', repoArg);
      await t.idle();
      assert.deepEqual(
        modals().map((c) => c.message),
        ['Replace the preset writer of team-test?'],
      );
      assert.equal(t.messages('showInputBox').length, 1, 'no description is asked after a declined replace');
      assert.deepEqual(readJson(market).teamPresets.writer, SAMPLE_PRESETS.writer);

      t.step('a pending removal leaves a replacement of the same name intact');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return 'mine';
        }
        if (r.modal) {
          const changed = readJson(market);
          changed.teamPresets.mine.enable = ['docs'];
          fs.writeFileSync(market, JSON.stringify(changed));
          return 'Remove';
        }
      });
      await vscode.commands.executeCommand('teamPlugins.removePreset', repoArg);
      await t.idle();
      assert.ok(t.messages('showErrorMessage').some((r) => /preset mine changed/.test(r.message)), JSON.stringify(t.messages()));
      assert.deepEqual(readJson(market).teamPresets.mine.enable, ['docs']);

      t.step('Remove preset…');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' ? 'mine' : r.modal ? 'Remove' : undefined));
      await vscode.commands.executeCommand('teamPlugins.removePreset', repoArg);
      await t.idle();
      presets = readJson(market).teamPresets;
      assert.deepEqual(Object.keys(presets), ['reviewer', 'writer']);
      await t.waitFor(
        () => t.messages('showInformationMessage').some((c) => c.message.startsWith('Removed the preset mine in team-test')),
        'the Removed message',
      );

      t.step('Copy invite link: the preset pick');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' ? 'writer' : undefined));
      await vscode.commands.executeCommand('teamPlugins.copyInviteLink', repoArg);
      const linkPick = t.messages('showQuickPick');
      assert.equal(linkPick.length, 1, JSON.stringify(linkPick));
      assert.deepEqual(linkPick[0].items, ['No preset', 'reviewer', 'writer']);
      const clip = t.messages('writeClipboard');
      assert.equal(clip.length, 1, JSON.stringify(clip));
      assert.ok(clip[0].text.endsWith('&preset=writer'), clip[0].text);

      t.step('Add repository: the picker opens by itself once the clone is read');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return ['reviewer', 'Copy and use in this project…', 'Follow whole plugins'].find((label) => r.items.includes(label));
        }
        if (r.kind === 'showInputBox') {
          return r.prompt?.includes('preset') ? 'Second Review' : data.two;
        }
        return r.modal ? 'Copy and use' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.addRepository');
      await t.waitFor(() => hook.setup().preset.name === 'Second Review', 'team-two preset used', 60000);
      await t.idle();
      const added = t.messages('showQuickPick').filter((c) => c.placeHolder?.startsWith('Team presets from team-two'));
      assert.equal(added.length, 1, JSON.stringify(t.messages()));
      assert.ok(hook.registrations()['team-two:review']);
      assert.equal(hook.registrations()['team-test:review'], undefined, 'replacement drops the old preset');
      assert.ok(hook.registrations()['team-test:docs'], 'project customizations are kept');

      t.step('Add local repository: the picker, cancelled');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showOpenDialog' ? [vscode.Uri.file(data.threeFolder)] : undefined));
      await vscode.commands.executeCommand('teamPlugins.addLocalRepository');
      const local = await t.waitFor(
        () => t.messages('showQuickPick').find((c) => c.placeHolder?.startsWith('Team presets from team-three')),
        'the preset picker of team-three',
        60000,
      );
      assert.deepEqual(local.items, ['reviewer', 'writer']);
      await t.idle();
      assert.equal(hook.setup().preset.name, 'Second Review');
      assert.ok(!Object.keys(hook.registrations()).some((id) => id.startsWith('team-three:')));
    } finally {
      await server.close();
    }
  },
};
