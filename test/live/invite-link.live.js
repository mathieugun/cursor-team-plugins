'use strict';

// Copy invite link and URI handler over local HTTP git-http-backend:
// already configured (reveal + no Open view button), modal cancel, modal confirm (unticked + reveal), invalid & local-path links.
// With presets: the link carries one (the modal names it, the picker after the clone has it ticked), the same link for a
// repository already followed opens the picker instead of the "already configured" message, an unknown preset says so.

const path = require('path');
const { execFileSync } = require('child_process');
const { buildInviteLink } = require('../../lib/invite');
const { SAMPLE_PRESETS } = require('../../scripts/make-test-repo');
const { startOpenGitServer } = require('./open-git-server');

module.exports = {
  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    execFileSync('git', ['--git-dir', bare, 'branch', 'stable', 'main']);
    ctx.makeTestRepo(path.join(ctx.repos, 'team-two.git'), { name: 'team-two', presets: SAMPLE_PRESETS });
    return {
      settings: {},
      data: { reposRoot: ctx.repos },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const server = await startOpenGitServer(data.reposRoot);
    try {
      const repoOneUrl = server.url('team.git');
      const repoTwoUrl = server.url('team-two.git');

      t.step('configure team-test over HTTP');
      await vscode.workspace
        .getConfiguration('teamPlugins')
        .update('repositories', [repoOneUrl], vscode.ConfigurationTarget.Global);
      await t.waitFor(() => t.find('plugin:team-test:review'), 'team-test loaded', 60000);
      await t.idle();

      t.step('copy invite link on team-test and open it while already configured');
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.copyInviteLink');
      const clipboardCalls = t.messages('writeClipboard');
      assert.equal(clipboardCalls.length, 1, JSON.stringify(clipboardCalls));
      const copied = clipboardCalls[0].text;
      assert.ok(
        copied.startsWith('cursor://mathieugun.cursor-team-plugins/add?url=http%253A%252F%252F127.0.0.1'),
        `unexpected invite link: ${copied}`,
      );
      const copyInfo = t.messages('showInformationMessage');
      assert.ok(
        copyInfo.some((m) => m.message.includes('copied invite link for team-test to the clipboard.')),
        JSON.stringify(copyInfo),
      );

      hook.clearCalls();
      hook.refreshDuringReveal();
      await hook.handleUri(copied);
      const alreadyInfo = t.messages('showInformationMessage');
      assert.equal(alreadyInfo.length, 1, JSON.stringify(alreadyInfo));
      assert.ok(alreadyInfo[0].message.includes('already configured'), JSON.stringify(alreadyInfo[0]));
      assert.deepEqual(alreadyInfo[0].buttons, []);
      assert.equal(hook.reveals().length, 1, JSON.stringify(hook.reveals()));
      assert.ok(hook.reveals()[0].startsWith('repo:'), JSON.stringify(hook.reveals()));
      await t.waitFor(() => hook.selection().join() === hook.reveals()[0], 'the repository to be selected');
      assert.equal(vscode.workspace.getConfiguration('teamPlugins').get('repositories').length, 1);

      t.step('copy invite link omits branch when following a non-default branch');
      await vscode.workspace
        .getConfiguration('teamPlugins')
        .update('repositories', [{ url: repoOneUrl, branch: 'stable' }], vscode.ConfigurationTarget.Global);
      await t.waitFor(
        () => {
          const r = hook.states().find((s) => s.key);
          const node = r && t.find(`repo:${r.key}`);
          return node && node.description.startsWith('stable · ');
        },
        'team-test on stable',
        60000,
      );
      await t.idle();
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.copyInviteLink');
      assert.equal(t.messages('showQuickPick').length, 0, JSON.stringify(t.messages('showQuickPick')));
      const stableClip = t.messages('writeClipboard');
      assert.equal(stableClip.length, 1, JSON.stringify(stableClip));
      assert.ok(!stableClip[0].text.includes('branch='), `unexpected branch in invite link: ${stableClip[0].text}`);
      await vscode.workspace
        .getConfiguration('teamPlugins')
        .update('repositories', [repoOneUrl], vscode.ConfigurationTarget.Global);
      await t.idle();

      t.step('open invite link for team-two and cancel modal');
      const linkTwo = buildInviteLink({ url: repoTwoUrl, preset: 'writer' });
      hook.clearCalls();
      hook.respond(() => undefined);
      await hook.handleUri(linkTwo);
      await t.idle();
      const cancelModal = t.messages('showInformationMessage');
      assert.equal(cancelModal.length, 1, JSON.stringify(cancelModal));
      assert.equal(cancelModal[0].message, 'Add team plugin repository?');
      assert.deepEqual(cancelModal[0].buttons, ['Add repository']);
      assert.equal(vscode.workspace.getConfiguration('teamPlugins').get('repositories').length, 1);
      assert.equal(t.find('plugin:team-two:review'), undefined);
      assert.equal(hook.reveals().length, 0, JSON.stringify(hook.reveals()));

      t.step('open invite link for team-two and confirm modal');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showInformationMessage' ? 'Add repository' : undefined));
      await hook.handleUri(linkTwo);
      await t.waitFor(() => t.find('plugin:team-two:review'), 'team-two loaded', 60000);
      await t.idle();
      const reposAfter = vscode.workspace.getConfiguration('teamPlugins').get('repositories');
      assert.equal(reposAfter.length, 2, JSON.stringify(reposAfter));
      const reviewTwo = t.find('plugin:team-two:review');
      const docsTwo = t.find('plugin:team-two:docs');
      assert.ok(reviewTwo, 'team-two:review should appear in the tree');
      assert.ok(docsTwo, 'team-two:docs should appear in the tree');
      assert.equal(reviewTwo.checked, false, 'team-two:review must start unticked');
      assert.equal(docsTwo.checked, false, 'team-two:docs must start unticked');
      const regs = hook.registrations();
      assert.equal(regs['team-two:review'], undefined, JSON.stringify(regs));
      assert.equal(regs['team-two:docs'], undefined, JSON.stringify(regs));
      assert.equal(hook.reveals().length, 1, JSON.stringify(hook.reveals()));
      assert.ok(hook.reveals()[0].startsWith('repo:'), JSON.stringify(hook.reveals()));
      const modal = t.messages('showInformationMessage').find((m) => m.message === 'Add team plugin repository?');
      assert.ok(modal && modal.detail.includes('Preset: writer'), JSON.stringify(modal));
      assert.ok(modal.detail.includes('until you pick a preset or enable them'), JSON.stringify(modal));
      const firstPick = await t.waitFor(
        () => t.messages('showQuickPick').find((c) => c.canPickMany),
        'the preset picker after the clone',
      );
      assert.deepEqual(firstPick.items, ['reviewer', 'writer']);
      assert.deepEqual(firstPick.picked, ['writer']);
      assert.ok(firstPick.placeHolder.startsWith('Presets of team-two to enable'), firstPick.placeHolder);
      await t.idle();
      assert.equal(t.find('plugin:team-two:review').checked, false, 'a cancelled picker leaves team-two:review unticked');
      assert.equal(t.find('plugin:team-two:docs').checked, false, 'a cancelled picker leaves team-two:docs unticked');

      t.step('the same link for a repository already followed opens the picker with its preset ticked');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' && r.canPickMany ? ['writer'] : undefined));
      await hook.handleUri(linkTwo);
      await t.idle();
      const again = t.messages('showQuickPick').filter((c) => c.canPickMany);
      assert.equal(again.length, 1, JSON.stringify(t.messages()));
      assert.deepEqual(again[0].picked, ['writer']);
      assert.ok(
        !t.messages('showInformationMessage').some((m) => m.message.includes('already configured')),
        JSON.stringify(t.messages('showInformationMessage')),
      );
      const enabledNow = vscode.workspace.getConfiguration('teamPlugins').get('enabled');
      assert.ok(enabledNow.includes('team-two:docs'), JSON.stringify(enabledNow));
      assert.ok(enabledNow.includes('team-two:review/skills/code-review'), JSON.stringify(enabledNow));

      t.step('a link naming an unknown preset says so in the picker');
      hook.clearCalls();
      hook.respond(() => undefined);
      await hook.handleUri(buildInviteLink({ url: repoTwoUrl, preset: 'nope' }));
      await t.idle();
      const unknown = t.messages('showQuickPick').filter((c) => c.canPickMany);
      assert.equal(unknown.length, 1, JSON.stringify(t.messages()));
      assert.ok(unknown[0].placeHolder.startsWith('team-two has no preset named nope.'), unknown[0].placeHolder);
      assert.deepEqual(unknown[0].picked, []);

      t.step('open invalid and local-path invite links');
      hook.respond(null);
      hook.clearCalls();
      await hook.handleUri('cursor://mathieugun.cursor-team-plugins/wrong?url=https%3A%2F%2Fexample.com%2Fr.git');
      await hook.handleUri('cursor://mathieugun.cursor-team-plugins/add?url=-bad');
      await hook.handleUri('cursor://mathieugun.cursor-team-plugins/add?url=%2Fsrv%2Fgit%2Fteam.git');
      const warnings = t.messages('showWarningMessage');
      assert.equal(warnings.length, 3, JSON.stringify(warnings));
      for (const w of warnings) {
        assert.ok(w.message.includes('invalid invite link:'), JSON.stringify(w));
      }
      assert.equal(vscode.workspace.getConfiguration('teamPlugins').get('repositories').length, 2);
    } finally {
      await server.close();
    }
  },
};
