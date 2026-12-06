'use strict';

// Switch branch and Create new branch on a managed repository: the row shows the followed branch, the choice is saved
// in the user settings, a clone with local changes refuses, and a branch deleted on the server offers Switch to
// default branch.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CREATE = '$(add) Create new branch…';
const IDENTITY = ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false'];

module.exports = {
  timeoutSec: 180,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    execFileSync('git', ['--git-dir', bare, 'branch', 'stable', 'main']);
    return {
      settings: { 'teamPlugins.repositories': [bare], 'teamPlugins.enabled': ['team-test:review'] },
      data: { bare },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const bare = t.data.bare;
    const userRepositories = () => vscode.workspace.getConfiguration('teamPlugins').inspect('repositories').globalValue;
    const branchOf = async (dir) => (await t.git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).stdout;
    const bareRef = async (ref) => (await t.git(['--git-dir', bare, 'rev-parse', ref])).stdout;
    const answer = (pick, input) =>
      hook.respond((c) => {
        if (c.kind === 'showQuickPick') {
          return pick;
        }
        if (c.kind === 'showInputBox' && /^New branch for/.test(c.prompt)) {
          return input;
        }
        return undefined;
      });

    t.step('the row of the repository shows the default branch');
    const registered = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.idle();
    const clone = path.dirname(registered);
    const states = hook.states();
    assert.equal(states.length, 1);
    const key = states[0].key;
    const row = () => t.find(`repo:${key}`);
    await t.waitFor(
      () => row() && row().tooltip.includes("Branch: main (team's default branch)"),
      'the default branch in the tooltip',
    );
    assert.ok(!row().description.startsWith('main'), row().description);

    t.step('Switch branch lists the branches and saves the choice in the user settings');
    hook.clearCalls();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    const pick = t.messages('showQuickPick')[0];
    assert.deepEqual(
      pick.items.filter((label) => label !== ''),
      ['main', 'stable', CREATE],
    );
    assert.ok(pick.placeHolder.includes('Remote-SSH'), pick.placeHolder);
    await t.waitFor(() => JSON.stringify(userRepositories()) === JSON.stringify([{ url: bare, branch: 'stable' }]), 'the setting');
    await t.waitFor(async () => (await branchOf(clone)) === 'stable', 'the clone on stable', 60000);
    await t.idle();
    await t.waitFor(
      () => row().description.startsWith('stable · ') && row().tooltip.includes("Branch: stable (team's default branch: main)"),
      'the row on stable',
    );

    t.step('a clone with local changes refuses to switch and to create a branch');
    const skill = path.join(clone, 'review', 'skills', 'code-review', 'SKILL.md');
    fs.appendFileSync(skill, '\nEdited by the branches live test.\n');
    await t.waitFor(() => t.find(`changes:${key}`), 'the Local changes node');
    const dirty = /on this machine has local changes \(1 uncommitted file\(s\), 0 unpushed commit\(s\)\)/;
    const warned = () => t.messages('showWarningMessage').find((c) => dirty.test(c.message));
    hook.clearCalls();
    answer('main');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    assert.deepEqual(warned().buttons, ['Push to a branch', 'Show changes']);
    assert.deepEqual(userRepositories(), [{ url: bare, branch: 'stable' }]);
    hook.clearCalls();
    answer(CREATE, 'live/dirty');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    assert.deepEqual(warned().buttons, ['Push to a branch', 'Show changes']);
    assert.equal((await t.git(['--git-dir', bare, 'branch', '--list', 'live/dirty'])).stdout, '');
    assert.deepEqual(userRepositories(), [{ url: bare, branch: 'stable' }]);
    await t.git(['checkout', '--', 'review/skills/code-review/SKILL.md'], clone);
    await t.waitFor(() => !t.find(`changes:${key}`), 'the Local changes node to go');

    t.step('Create new branch refuses a name that exists');
    hook.clearCalls();
    answer(CREATE, 'stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    assert.ok(
      t.messages('showErrorMessage').some((c) => c.message.includes('Branch stable already exists')),
      JSON.stringify(t.messages('showErrorMessage')),
    );
    assert.deepEqual(userRepositories(), [{ url: bare, branch: 'stable' }]);

    t.step('Create new branch creates it on the server, then follows it');
    hook.clearCalls();
    answer(CREATE, 'live/new');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    assert.equal(await bareRef('refs/heads/live/new'), await bareRef('refs/heads/stable'));
    const created = await t.waitFor(
      () => t.messages('showInformationMessage').find((c) => c.message.startsWith('Team plugins: created branch live/new from stable.')),
      'the created message',
    );
    assert.ok(created.message.includes('now follows it in every Cursor window'), created.message);
    assert.deepEqual(userRepositories(), [{ url: bare, branch: 'live/new' }]);
    await t.waitFor(async () => (await branchOf(clone)) === 'live/new', 'the clone on live/new', 60000);
    await t.idle();

    t.step('a branch deleted on the server offers Switch to default branch');
    fs.appendFileSync(skill, '\nPushed to the new branch.\n');
    await t.git([...IDENTITY, 'commit', '-q', '-am', 'live commit'], clone);
    await t.git(['push', 'origin', 'live/new'], clone);
    const pushed = (await t.git(['rev-parse', 'HEAD'], clone)).stdout;
    await t.git(['--git-dir', bare, 'branch', '-D', 'live/new']);
    await t.waitFor(() => !t.find(`changes:${key}`), 'the Local changes node to go');
    await t.idle();
    hook.clearCalls();
    hook.respond((c) =>
      c.kind === 'showErrorMessage' && c.message.includes('branch live/new not found') ? 'Switch to default branch' : undefined,
    );
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    const gone = await t.waitFor(
      () => t.messages('showErrorMessage').find((c) => c.message.includes('branch live/new not found')),
      'the branch not found message',
    );
    assert.equal(gone.buttons[0], 'Switch to default branch');
    await t.waitFor(() => JSON.stringify(userRepositories()) === JSON.stringify([{ url: bare }]), 'the setting without a branch');
    await t.waitFor(async () => (await branchOf(clone)) === 'main', 'the clone on main', 60000);
    await t.idle();
    assert.equal((await t.git(['rev-parse', 'refs/team-plugins/old/live%2Fnew'], clone)).stdout, pushed);
    t.noSpinner();
  },
};
