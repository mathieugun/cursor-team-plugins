'use strict';

// A repository that follows a branch other than the team's default branch offers Merge default branch into this branch
// (a merge commit pushed to the branch, the clone untouched until the push succeeded) and Open pull request (no page
// for a local repository).

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const IDENTITY = ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false'];

module.exports = {
  timeoutSec: 180,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    execFileSync('git', ['--git-dir', bare, 'branch', 'stable', 'main']);
    return {
      settings: {
        'teamPlugins.repositories': [{ url: bare, branch: 'stable' }],
        'teamPlugins.enabled': ['team-test:review'],
      },
      data: { bare },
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
      () => row() && row().contextValue === 'repo.managed.otherBranch',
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
    assert.deepEqual(merged.buttons, []);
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

    t.step('Open pull request has no page for a local repository');
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.openPullRequest', { repo: key });
    assert.ok(
      t
        .messages('showInformationMessage')
        .some((c) => c.message.startsWith('Open a pull request from stable into main on the hosting service of')),
      JSON.stringify(t.messages('showInformationMessage')),
    );
    assert.equal(t.messages('openExternal').length, 0);
    t.noSpinner();
  },
};
