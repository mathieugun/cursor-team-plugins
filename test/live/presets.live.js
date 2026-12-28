'use strict';

// Presets of marketplace.json: Apply preset… (the picker, the confirmation for MCP servers, ticking fully, "already
// enabled"), Save my selection as preset… (new and replace, the file's key order, Local changes), Remove preset…, Copy
// invite link with a preset, and the picker after Add repository and Add local repository.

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
    const pickMany = (value) => (r) => (r.kind === 'showQuickPick' && r.canPickMany ? value : undefined);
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

      t.step('Save my selection as preset…: refused while nothing is ticked');
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.savePreset', repoArg);
      assert.ok(
        infos().includes('Team plugins: nothing of team-test is ticked. Tick its plugins or items, then save them as a preset.'),
        JSON.stringify(t.messages()),
      );
      assert.equal(t.messages('showQuickPick').length + t.messages('showInputBox').length, 0, JSON.stringify(t.messages()));

      t.step('Apply preset…: writer ticks docs and one skill of review');
      hook.clearCalls();
      hook.respond(pickMany(['writer']));
      await vscode.commands.executeCommand('teamPlugins.applyPreset', repoArg);
      await t.idle();
      const pick = t.messages('showQuickPick');
      assert.equal(pick.length, 1, JSON.stringify(pick));
      assert.equal(pick[0].canPickMany, true);
      assert.deepEqual(pick[0].items, ['reviewer', 'writer']);
      assert.equal(pick[0].placeHolder, 'Presets of team-test to enable (Esc: pick plugins in the view yourself)');
      assert.equal(t.messages('showWarningMessage').length, 0, JSON.stringify(t.messages('showWarningMessage')));
      let enabled = hook.setup().project.enabled;
      assert.ok(enabled.includes('team-test:docs'), JSON.stringify(enabled));
      assert.ok(enabled.includes('team-test:review/skills/code-review'), JSON.stringify(enabled));
      assert.ok(infos().includes('Team plugins: enabled writer from team-test.'), JSON.stringify(infos()));
      const registered = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered from a copy');
      const skill = path.join(registered, 'skills', 'security-check', 'SKILL.md');
      assert.ok(!fs.existsSync(skill));

      t.step('Apply preset…: reviewer and writer together ask first because of the MCP servers');
      const before = JSON.stringify(hook.setup().project.enabled);
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' && r.canPickMany ? ['reviewer', 'writer'] : undefined));
      await vscode.commands.executeCommand('teamPlugins.applyPreset', repoArg);
      await t.idle();
      assert.equal(modals().length, 1, JSON.stringify(t.messages()));
      assert.equal(modals()[0].message, 'Enable reviewer, writer from team-test?');
      assert.ok(modals()[0].detail.includes('review/mcp/lint, review/mcp/tickets'), modals()[0].detail);
      assert.equal(JSON.stringify(hook.setup().project.enabled), before, 'a declined confirmation changed the settings');
      hook.clearCalls();
      hook.respond((r) =>
        r.kind === 'showQuickPick' && r.canPickMany ? ['reviewer', 'writer'] : r.modal ? 'Enable' : undefined,
      );
      await vscode.commands.executeCommand('teamPlugins.applyPreset', repoArg);
      await t.idle();
      assert.deepEqual(hook.setup().project.enabled, ['team-test:docs', 'team-test:review', 'team-test:review/skills/code-review']);
      assert.ok(infos().includes('Team plugins: enabled reviewer, writer from team-test.'), JSON.stringify(infos()));
      await t.waitFor(() => t.find('plugin:team-test:review')?.checked === true, 'review ticked');
      assert.equal(hook.registrations()['team-test:review'], registered);
      assert.ok(fs.existsSync(skill));
      const market = path.join(t.cloneDir(key), '.cursor-plugin', 'marketplace.json');

      t.step('Apply preset…: an explicit exclusion is kept, then everything is already enabled');
      await hook.check('item:team-test:review/skills/security-check', false);
      await t.idle();
      assert.equal(hook.registrations()['team-test:review'], registered);
      assert.ok(!fs.existsSync(skill));
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' && r.canPickMany ? ['reviewer'] : r.modal ? 'Enable' : undefined));
      await vscode.commands.executeCommand('teamPlugins.applyPreset', repoArg);
      await t.idle();
      assert.deepEqual(hook.setup().project.disabled, ['team-test:review/skills/security-check']);
      assert.ok(infos().some((message) => message.includes('project customizations keep some items in reviewer off')));
      assert.ok(!fs.existsSync(skill));
      await vscode.commands.executeCommand('teamPlugins.removeCustomization', { key: 'team-test:review/skills/security-check' });
      await t.waitFor(() => fs.existsSync(skill), 'preset selection restored');
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.applyPreset', repoArg);
      await t.idle();
      assert.ok(
        infos().includes('Team plugins: everything in reviewer is already enabled.'),
        JSON.stringify(t.messages()),
      );

      t.step('Save my selection as preset…: a new preset');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return 'New preset…';
        }
        if (r.kind === 'showInputBox') {
          return r.prompt === 'Name of the new preset in team-test' ? 'mine' : 'Mine';
        }
        return undefined;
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

      t.step('Save my selection as preset…: replace it, keeping its place');
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return 'Replace mine';
        }
        return r.kind === 'showInputBox' ? 'Mine 2' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.savePreset', repoArg);
      await t.idle();
      const described = t.messages('showInputBox').find((c) => c.prompt.startsWith('Description of the preset mine'));
      assert.equal(described.value, 'Mine');
      presets = readJson(market).teamPresets;
      assert.deepEqual(Object.keys(presets), ['reviewer', 'writer', 'mine']);
      assert.deepEqual(presets.mine, { description: 'Mine 2', enable: ['review', 'docs'] });

      t.step('Save my selection as preset…: a new preset with a taken name asks to replace it');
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
        if (r.kind === 'showInputBox') {
          return data.two;
        }
        if (r.kind === 'showQuickPick' && r.canPickMany) {
          return ['reviewer'];
        }
        return r.modal ? 'Enable' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.addRepository');
      await t.waitFor(() => hook.setup().project.enabled.includes('team-two:review'), 'team-two:review enabled', 60000);
      await t.idle();
      const added = t.messages('showQuickPick').filter((c) => c.canPickMany);
      assert.equal(added.length, 1, JSON.stringify(t.messages()));
      assert.ok(added[0].placeHolder.startsWith('Presets of team-two to enable'), added[0].placeHolder);

      t.step('Add local repository: the picker, cancelled');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showOpenDialog' ? [vscode.Uri.file(data.threeFolder)] : undefined));
      await vscode.commands.executeCommand('teamPlugins.addLocalRepository');
      const local = await t.waitFor(
        () => t.messages('showQuickPick').find((c) => c.canPickMany && c.placeHolder.includes('team-three')),
        'the preset picker of team-three',
        60000,
      );
      assert.deepEqual(local.items, ['reviewer', 'writer']);
      await t.idle();
      enabled = hook.setup().project.enabled;
      assert.ok(!enabled.some((id) => id.startsWith('team-three:')), JSON.stringify(enabled));
    } finally {
      await server.close();
    }
  },
};
