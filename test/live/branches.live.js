'use strict';

// Switch branch and Create new branch on a managed repository: the row shows the followed branch, the choice is saved
// in the user settings, a clone with local changes refuses to switch, Create new branch carries local changes to the
// new branch, and a branch deleted on the server offers Switch to default branch.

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
    const projectSettingsPath = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.vscode', 'settings.json');
    const readProjectSettings = () =>
      fs.existsSync(projectSettingsPath) ? JSON.parse(fs.readFileSync(projectSettingsPath, 'utf8')) : {};
    const branchOf = async (dir) => (await t.git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).stdout;
    const bareRef = async (ref) => (await t.git(['--git-dir', bare, 'rev-parse', ref])).stdout;
    const answer = (pick, input, message, scope = 'Global') =>
      hook.respond((c) => {
        if (c.kind === 'showQuickPick') {
          return c.items.includes('Global') ? scope : pick;
        }
        if (c.kind === 'showInputBox' && /^New branch for/.test(c.prompt)) {
          return input;
        }
        if (message && c.kind === 'showInputBox' && /^Commit message for your changes to/.test(c.prompt)) {
          return message;
        }
        return undefined;
      });

    t.step('the row of the repository shows the default branch');
    const registered = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.idle();
    const states = hook.states();
    assert.equal(states.length, 1);
    const key = states[0].key;
    const clone = t.cloneDir(key);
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
    const picks = t.messages('showQuickPick');
    assert.deepEqual(
      picks[0].items.filter((label) => label !== ''),
      ['Global', 'This project'],
    );
    const pick = picks[1];
    assert.deepEqual(
      pick.items.filter((label) => label !== ''),
      ['main', 'stable', CREATE],
    );
    assert.ok(pick.placeHolder.includes('Remote-SSH'), pick.placeHolder);
    await t.waitFor(() => JSON.stringify(userRepositories()) === JSON.stringify([{ url: bare, branch: 'stable' }]), 'the setting');
    await t.waitFor(async () => (await branchOf(clone)) === 'stable', 'the clone on stable', 60000);
    await t.idle();
    assert.equal(hook.registrations()['team-test:review'], registered);
    await t.waitFor(
      () => row().description.startsWith('stable · ') && row().tooltip.includes("Branch: stable (team's default branch: main)"),
      'the row on stable',
    );

    t.step('a clone with local changes refuses to switch');
    const skill = path.join(clone, 'review', 'skills', 'code-review', 'SKILL.md');
    fs.appendFileSync(skill, '\nEdited by the branches live test.\n');
    await t.waitFor(() => t.find(`changes:${key}`), 'the Local changes node');
    const dirty = /on this machine has local changes \(1 uncommitted file\(s\), 0 unpushed commit\(s\)\)/;
    const warned = () => t.messages('showWarningMessage').find((c) => dirty.test(c.message));
    hook.clearCalls();
    answer('main');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    assert.deepEqual(warned().buttons, ['Push to a new branch…', 'Show changes']);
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

    t.step('Push to a new branch on a clean clone asks for a name (a button after a refused new branch)');
    hook.clearCalls();
    hook.respond(() => undefined); // the name box is cancelled
    await vscode.commands.executeCommand('teamPlugins.pushToBranch', { repo: key });
    const asked = t.messages('showInputBox');
    assert.equal(asked.length, 1, JSON.stringify(t.messages()));
    assert.ok(asked[0].prompt.startsWith('New branch for team-test, created on the server from stable.'), asked[0].prompt);
    assert.ok(!t.messages('showInformationMessage').some((c) => c.message === 'Nothing to push.'));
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

    t.step('Create new branch carries local changes');
    fs.appendFileSync(skill, '\nCarried to the new branch.\n');
    await t.waitFor(() => t.find(`changes:${key}`), 'the Local changes node');
    hook.clearCalls();
    answer(CREATE, 'live/carry', 'Carried');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    const carried = await t.waitFor(
      () => t.messages('showInformationMessage').find((c) => c.message.startsWith('Pushed your changes to branch live/carry: ')),
      'the pushed message',
    );
    assert.ok(carried.message.includes('now follows it in every Cursor window'), carried.message);
    assert.equal((await t.git(['--git-dir', bare, 'log', '-1', '--format=%s', 'live/carry'])).stdout, 'Carried');
    assert.equal(await bareRef('live/carry^'), await bareRef('refs/heads/live/new'));
    await t.waitFor(() => JSON.stringify(userRepositories()) === JSON.stringify([{ url: bare, branch: 'live/carry' }]), 'the setting');
    await t.waitFor(async () => (await branchOf(clone)) === 'live/carry', 'the clone on live/carry', 60000);
    await t.waitFor(() => !t.find(`changes:${key}`), 'the Local changes node to go');
    await t.idle();

    t.step('a branch deleted on the server offers Switch to default branch');
    fs.appendFileSync(skill, '\nPushed to the new branch.\n');
    await t.git([...IDENTITY, 'commit', '-q', '-am', 'live commit'], clone);
    await t.git(['push', 'origin', 'live/carry'], clone);
    // commit and push write only below .git, which the watcher ignores: an apply started by the append above can read
    // the clone between the two and leave the Local changes node behind. The same content written again (a file event)
    // makes an apply run after both.
    fs.writeFileSync(skill, fs.readFileSync(skill));
    const pushed = (await t.git(['rev-parse', 'HEAD'], clone)).stdout;
    await t.git(['--git-dir', bare, 'branch', '-D', 'live/carry']);
    await t.waitFor(() => !t.find(`changes:${key}`), 'the Local changes node to go');
    await t.idle();
    hook.clearCalls();
    hook.respond((c) =>
      c.kind === 'showErrorMessage' && c.message.includes('branch live/carry not found') ? 'Switch to default branch' : undefined,
    );
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    const gone = await t.waitFor(
      () => t.messages('showErrorMessage').find((c) => c.message.includes('branch live/carry not found')),
      'the branch not found message',
    );
    assert.equal(gone.buttons[0], 'Switch to default branch');
    await t.waitFor(() => JSON.stringify(userRepositories()) === JSON.stringify([{ url: bare }]), 'the setting without a branch');
    await t.waitFor(async () => (await branchOf(clone)) === 'main', 'the clone on main', 60000);
    await t.idle();
    assert.equal((await t.git(['rev-parse', 'refs/team-plugins/old/live%2Fcarry'], clone)).stdout, pushed);

    t.step('Enable in this project omits branch when global follows a non-default branch');
    hook.clearCalls();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(async () => (await branchOf(clone)) === 'stable', 'the clone back on stable', 60000);
    await t.idle();
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.enableInProject', { key: 'team-test:docs' });
    assert.equal(t.messages('showQuickPick').length, 0, JSON.stringify(t.messages('showQuickPick')));
    await t.waitFor(
      () =>
        JSON.stringify(readProjectSettings()['teamPlugins.projectRepositories']) ===
        JSON.stringify([{ name: 'team-test', url: bare }]),
      'projectRepositories without branch',
    );
    assert.deepEqual(userRepositories(), [{ url: bare, branch: 'stable' }]);

    t.step('Switch branch (This project) pins a separate clone in .vscode/settings.json');
    hook.clearCalls();
    answer('main');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(() => JSON.stringify(userRepositories()) === JSON.stringify([{ url: bare }]), 'global back to main');
    await t.waitFor(async () => (await branchOf(clone)) === 'main', 'global clone on main', 60000);
    await t.idle();
    hook.clearCalls();
    answer('stable', undefined, undefined, 'This project');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(
      () =>
        JSON.stringify(readProjectSettings()['teamPlugins.projectRepositories']) ===
        JSON.stringify([{ name: 'team-test', url: bare, branch: 'stable' }]),
      'projectRepositories with branch stable',
    );
    assert.deepEqual(userRepositories(), [{ url: bare }]);
    const projectState = await t.waitFor(
      () => hook.states().find((s) => s.key.startsWith(`${key}+`)),
      'separate project-branch clone state',
      60000,
    );
    const projectKey = projectState.key;
    const projectRow = () => t.find(`repo:${projectKey}`);
    await t.waitFor(
      () =>
        projectRow() &&
        projectRow().contextValue === 'repo.managed.projectBranch.otherBranch' &&
        projectRow().description.startsWith('stable (project) · ') &&
        projectRow().tooltip.includes("Branch: stable (set in this project; team's default branch: main)"),
      'project-branch row',
      60000,
    );
    await t.idle();
    const projectRegistered = await t.waitFor(() => hook.registrations()['team-test:review'], 'project review registered');
    const projectClone = t.cloneDir(projectKey);
    assert.notEqual(projectRegistered, registered);
    assert.equal(await branchOf(projectClone), 'stable');
    assert.equal(await branchOf(clone), 'main');

    t.step('Use default keeps projectRepositories while it pins a project branch');
    await vscode.commands.executeCommand('teamPlugins.useProjectDefault', { key: 'team-test:docs' });
    await t.waitFor(() => readProjectSettings()['teamPlugins.projectEnabled'] === undefined, 'projectEnabled removed');
    assert.deepEqual(readProjectSettings()['teamPlugins.projectRepositories'], [
      { name: 'team-test', url: bare, branch: 'stable' },
    ]);

    t.step('Use global branch removes the override and returns to the global clone');
    await vscode.commands.executeCommand('teamPlugins.useGlobalBranch', { repo: projectKey });
    await t.waitFor(
      () => readProjectSettings()['teamPlugins.projectRepositories'] === undefined,
      'projectRepositories removed',
    );
    await t.waitFor(
      () => row() && row().contextValue === 'repo.managed' && row().tooltip.includes("Branch: main (team's default branch)"),
      'back to global repo row',
      60000,
    );
    await t.idle();

    t.step('a deleted project branch offers Switch to default branch and clears projectRepositories');
    hook.clearCalls();
    hook.respond((c) =>
      c.kind === 'showErrorMessage' && c.message.includes('branch missing-proj not found')
        ? 'Switch to default branch'
        : undefined,
    );
    await vscode.workspace
      .getConfiguration('teamPlugins', vscode.workspace.workspaceFolders[0].uri)
      .update(
        'projectRepositories',
        [{ name: 'team-test', url: bare, branch: 'missing-proj' }],
        vscode.ConfigurationTarget.WorkspaceFolder,
      );
    // the check after a settings change only logs its failure in a window without focus: Sync now shows it in any window
    const missingState = await t.waitFor(
      () => hook.states().find((s) => s.key.startsWith(`${key}+`) && s.result && s.result.reason === 'branchNotFound'),
      'the project clone to record branch not found',
      60000,
    );
    assert.match(missingState.result.message, /\.vscode\/settings\.json \(teamPlugins\.projectRepositories\)/);
    if (!t.messages('showErrorMessage').some((c) => c.message.includes('branch missing-proj not found'))) {
      await vscode.commands.executeCommand('teamPlugins.syncNow');
    }
    const missingError = await t.waitFor(
      () => t.messages('showErrorMessage').find((c) => c.message.includes('branch missing-proj not found')),
      'missing project branch error',
      60000,
    );
    assert.equal(missingError.buttons[0], 'Switch to default branch');
    assert.ok(!missingError.buttons.includes('Open settings'), JSON.stringify(missingError.buttons));
    await t.waitFor(
      () => readProjectSettings()['teamPlugins.projectRepositories'] === undefined,
      'projectRepositories cleared after Switch to default branch',
      60000,
    );
    await t.waitFor(
      () => row() && row().contextValue === 'repo.managed' && row().tooltip.includes("Branch: main (team's default branch)"),
      'returned to main after deleted project branch',
      60000,
    );
    await t.idle();

    t.step('warn when edits remain in the previous shared project checkout');
    answer('stable', undefined, undefined, 'This project');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(() => hook.registrations()['team-test:review'] === projectRegistered, 'stable project registered again');
    await t.idle();
    const projectFile = path.join(projectClone, 'carried.txt');
    fs.writeFileSync(projectFile, 'push this\n');
    const listener = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('teamPlugins.projectRepositories') &&
          readProjectSettings()['teamPlugins.projectRepositories']?.[0]?.branch === 'live/project') {
        fs.writeFileSync(projectFile, 'later edit\n');
      }
    });
    try {
      hook.clearCalls();
      answer(undefined, 'live/project', 'Project change');
      await vscode.commands.executeCommand('teamPlugins.pushToBranch', { repo: projectKey });
      await t.waitFor(
        () => t.messages('showWarningMessage').some((c) => c.message.includes('shared stable checkout')),
        'warning about retained changes',
      );
      assert.equal(fs.readFileSync(projectFile, 'utf8'), 'later edit\n');
      assert.equal((await t.git(['--git-dir', bare, 'show', 'live/project:carried.txt'])).stdout, 'push this');
    } finally {
      listener.dispose();
    }
    t.noSpinner();
  },
};
