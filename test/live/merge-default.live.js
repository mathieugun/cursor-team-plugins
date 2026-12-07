'use strict';

// A repository that follows a branch other than the team's default branch offers Merge default branch into this branch
// (a merge commit pushed to the branch, the clone untouched until the push succeeded) and Open pull request. The
// repository has a GitHub URL that the test-owned git configuration maps to the local bare (`url.<bare>.insteadOf`), so
// Open pull request builds GitHub's page and git stays local.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const GITHUB_URL = 'https://github.com/example/team.git';
const IDENTITY = ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false'];

module.exports = {
  timeoutSec: 180,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    execFileSync('git', ['--git-dir', bare, 'branch', 'stable', 'main']);
    return {
      settings: {
        'teamPlugins.repositories': [{ url: GITHUB_URL, branch: 'stable' }],
        'teamPlugins.enabled': ['team-test:review'],
      },
      env: {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `url.${ctx.url(bare)}.insteadOf`,
        GIT_CONFIG_VALUE_0: GITHUB_URL,
      },
      data: { bare, url: GITHUB_URL },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const bare = t.data.bare;
    const bareRef = async (ref) => (await t.git(['--git-dir', bare, 'rev-parse', ref])).stdout;
    const MERGE = 'Merge main into stable and push stable?';
    const respondMerge = () =>
      hook.respond((c) => (c.kind === 'showWarningMessage' && c.message === MERGE ? 'Merge and push' : undefined));

    t.step('the repository follows stable: its row offers the branch actions');
    const registered = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.idle();
    const clone = path.dirname(registered);
    const states = hook.states();
    assert.equal(states.length, 1);
    const key = states[0].key;
    const row = () => t.find(`repo:${key}`);
    await t.waitFor(
      () => row() && row().contextValue === 'repo.managed.otherBranch.pullRequest',
      'the row of a repository on another branch',
      60000,
    );
    assert.equal((await t.git(['rev-parse', '--abbrev-ref', 'HEAD'], clone)).stdout, 'stable');

    t.step('a teammate commits to main and to stable; the clone syncs stable');
    const teammate = async (branch, file, text, message) => {
      const dir = path.join(path.dirname(bare), `work-${branch}`);
      if (!fs.existsSync(dir)) {
        await t.git(['clone', '-q', '-c', 'core.autocrlf=false', '-b', branch, bare, dir], path.dirname(bare));
      }
      const full = path.join(dir, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text);
      await t.git(['add', '-A'], dir);
      await t.git([...IDENTITY, 'commit', '-q', '-m', message], dir);
      await t.git(['push', '-q', 'origin', branch], dir);
    };
    await teammate('main', 'review/skills/code-review/extra.md', 'extra\n', 'team extra');
    await teammate('stable', 'notes.md', 'notes\n', 'stable notes');
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.waitFor(
      async () => (await t.git(['rev-parse', 'HEAD'], clone)).stdout === (await bareRef('refs/heads/stable')),
      'the clone level with stable',
      60000,
    );
    await t.idle();

    t.step('cancelling Merge and push changes nothing');
    const refs = async () => [
      await bareRef('refs/heads/stable'),
      await bareRef('refs/heads/main'),
      (await t.git(['rev-parse', 'HEAD'], clone)).stdout,
      (await t.git(['rev-parse', 'refs/remotes/origin/stable'], clone)).stdout,
    ];
    const refsBefore = await refs();
    hook.clearCalls();
    hook.respond(() => undefined);
    await vscode.commands.executeCommand('teamPlugins.mergeDefault', { repo: key });
    await t.idle();
    const warnings = t.messages('showWarningMessage');
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.equal(warnings[0].message, MERGE);
    assert.equal(warnings[0].modal, true);
    assert.deepEqual(warnings[0].buttons, ['Merge and push']);
    assert.equal(warnings[0].answer, null);
    assert.deepEqual(await refs(), refsBefore);
    assert.ok(!t.messages('showInformationMessage').some((c) => c.message.startsWith('Merged')));

    t.step('Merge default branch into this branch merges and pushes');
    hook.clearCalls();
    respondMerge();
    await vscode.commands.executeCommand('teamPlugins.mergeDefault', { repo: key });
    const merged = await t.waitFor(
      () =>
        t
          .messages('showInformationMessage')
          .find((c) => c.message.startsWith('Merged main into stable (1 commit) and pushed stable')),
      'the merged message',
      60000,
    );
    assert.deepEqual(merged.buttons, ['Open pull request']);
    const tip = await bareRef('refs/heads/stable');
    assert.equal((await t.git(['--git-dir', bare, 'rev-list', '--parents', '-n1', 'stable'])).stdout.split(' ').length, 3);
    assert.equal((await t.git(['rev-parse', 'HEAD'], clone)).stdout, tip);
    assert.ok(fs.existsSync(path.join(clone, 'review', 'skills', 'code-review', 'extra.md')));
    assert.ok(fs.existsSync(path.join(clone, 'notes.md')));
    await t.idle();

    t.step('a second merge has nothing to do');
    hook.clearCalls();
    respondMerge();
    await vscode.commands.executeCommand('teamPlugins.mergeDefault', { repo: key });
    await t.waitFor(
      () =>
        t
          .messages('showInformationMessage')
          .find((c) => c.message === 'stable already has everything of main: nothing to merge.'),
      'the up to date message',
    );
    assert.equal(await bareRef('refs/heads/stable'), tip);

    t.step('Open pull request opens the page GitHub uses for stable into main');
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.openPullRequest', { repo: key });
    assert.deepEqual(
      t.messages('openExternal').map((c) => c.url),
      ['https://github.com/example/team/compare/main...stable?quick_pull=1'],
    );
    assert.equal(t.messages('showInformationMessage').length, 0, JSON.stringify(t.messages('showInformationMessage')));
    t.noSpinner();
  },
};
