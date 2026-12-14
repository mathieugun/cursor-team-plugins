'use strict';

// Edits held in a plugin copy (the watcher has not sent them yet) at the moments that used to strand them or fail on an
// outdated plan: a global branch switch, an apply still waiting for its debounce, a conflict, Use global branch in a
// project, a commit made on the same branch, and a plugin that leaves the catalog.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const IDENTITY = ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false'];
const NORMAL = { applyMs: 200, copyMs: 100 };
const HELD = { applyMs: 200, copyMs: 60000 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = {
  timeoutSec: 300,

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
    const read = (file) => fs.readFileSync(file, 'utf8');
    const userRepositories = () => vscode.workspace.getConfiguration('teamPlugins').inspect('repositories').globalValue;
    const projectSettingsPath = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.vscode', 'settings.json');
    const readProjectSettings = () =>
      fs.existsSync(projectSettingsPath) ? JSON.parse(fs.readFileSync(projectSettingsPath, 'utf8')) : {};
    const branchOf = async (dir) => (await t.git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).stdout;
    const answer = (pick, scope = 'Global') =>
      hook.respond((c) => (c.kind === 'showQuickPick' ? (c.items.includes('Global') ? scope : pick) : undefined));
    const warnings = () => t.messages('showWarningMessage').map((c) => c.message);
    // a held edit: the watcher's event only starts a timer of a minute, so a command that flushes is what sends it
    const hold = async (file, text) => {
      hook.debounce(HELD);
      fs.writeFileSync(file, text);
      await sleep(500);
    };
    // t.git reports a failure only in its result; the extension's own `git status` must not hold index.lock meanwhile
    const git = async (args, dir) => {
      const r = await t.git(args, dir);
      assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`);
    };
    const clean = (dir) => async () => (await t.git(['status', '--porcelain'], dir)).stdout === '';

    t.step('review is registered from its copy');
    const registration = await t.waitFor(
      () => {
        const p = hook.registrations()['team-test:review'];
        return p && p.includes(`${path.sep}filtered${path.sep}`) ? p : null;
      },
      'review registered from a copy',
      60000,
    );
    await t.idle();
    const key = hook.states()[0].key;
    const clone = t.cloneDir(key);
    const SKILL = path.join('skills', 'code-review', 'SKILL.md');
    const cloneFile = path.join(clone, 'review', SKILL);
    const copyFile = path.join(registration, SKILL);
    const original = read(cloneFile);
    assert.equal(read(copyFile), original);
    const edited = `${original}\nHeld in the copy.\n`;
    // the copy and the clone back to the team's text, with the normal debounces
    const restore = async (file, dir) => {
      hook.debounce(NORMAL);
      fs.writeFileSync(file, original);
      await t.idle();
      await t.waitFor(clean(dir), 'a clean clone', 30000);
      await t.idle();
    };
    const dirty = /has local changes \(1 uncommitted file\(s\), 0 unpushed commit\(s\)\)/;

    t.step('an edit held in the copy stops a global switch');
    await hold(copyFile, edited);
    hook.clearCalls();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    assert.ok(warnings().some((m) => dirty.test(m)), JSON.stringify(t.messages()));
    assert.equal(read(cloneFile), edited);
    assert.equal(await branchOf(clone), 'main');
    assert.deepEqual(userRepositories(), [bare]);
    await restore(copyFile, clone);

    t.step('an apply still waiting for its debounce does not fail the flush');
    hook.debounce({ applyMs: 60000, copyMs: 100 });
    const newSkill = path.join(clone, 'review', 'skills', 'live-new');
    fs.mkdirSync(newSkill, { recursive: true });
    fs.writeFileSync(path.join(newSkill, 'SKILL.md'), '---\nname: live-new\ndescription: Added by the live test.\n---\nbody\n');
    await sleep(500);
    hook.clearCalls();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    assert.ok(warnings().some((m) => dirty.test(m)), JSON.stringify(t.messages()));
    assert.deepEqual(t.messages('showErrorMessage'), []);
    assert.equal(await branchOf(clone), 'main');
    hook.debounce(NORMAL);
    fs.rmSync(newSkill, { recursive: true, force: true });
    await t.idle();
    await t.waitFor(clean(clone), 'a clean clone', 30000);
    await t.idle();

    t.step('a conflict stops it');
    fs.writeFileSync(cloneFile, `clone edit\n${original}`);
    fs.writeFileSync(copyFile, `copy edit\n${original}`);
    const conflicts = await t.waitFor(
      () => {
        const n = t.find(`conflicts:${key}`);
        return n && n.children.length === 1 ? n : null;
      },
      'the Conflicts node with one file',
      30000,
    );
    await t.idle();
    hook.clearCalls();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    const refused = t
      .messages('showErrorMessage')
      .find((c) => c.message.startsWith('Team plugins: Cannot switch branches: unresolved plugin copy conflicts in review'));
    assert.ok(refused, JSON.stringify(t.messages()));
    assert.deepEqual(userRepositories(), [bare]);
    assert.equal(await branchOf(clone), 'main');
    const [, holder, rel] = /^conflict:(.+)\|(.+)$/.exec(conflicts.children[0].id);

    t.step('a choice made after a commit on the same branch is applied');
    await git([...IDENTITY, 'commit', '--allow-empty', '-q', '-m', 'live commit'], clone);
    hook.clearCalls();
    hook.respond((c) => (c.modal && c.buttons.includes('Keep repository version') ? 'Keep repository version' : undefined));
    await vscode.commands.executeCommand('teamPlugins.keepRepositoryVersion', { kind: 'conflict', rel, holder, plugin: 'review' });
    await t.idle();
    assert.deepEqual(t.messages('showErrorMessage'), []);
    assert.equal(read(copyFile), `clone edit\n${original}`);
    assert.equal(t.find(`conflicts:${key}`), undefined);
    await restore(copyFile, clone);
    await git(['reset', '--soft', 'HEAD~1'], clone); // the commit is empty, and no file is written again

    t.step('Use global branch stops on an edit held in the copy of the project clone');
    hook.clearCalls();
    answer('stable', 'This project');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(
      () =>
        JSON.stringify(readProjectSettings()['teamPlugins.projectRepositories']) ===
        JSON.stringify([{ name: 'team-test', url: bare, branch: 'stable' }]),
      'the project branch pinned',
    );
    const projectState = await t.waitFor(
      () => hook.states().find((s) => s.key.startsWith(`${key}+`)),
      'the project clone state',
      60000,
    );
    const projectKey = projectState.key;
    const projectRegistration = await t.waitFor(
      () => {
        const p = hook.registrations()['team-test:review'];
        return p && p !== registration ? p : null;
      },
      'review registered from the project copy',
      60000,
    );
    await t.idle();
    const projectCloneFile = path.join(t.cloneDir(projectKey), 'review', SKILL);
    const projectCopyFile = path.join(projectRegistration, SKILL);
    assert.equal(read(projectCopyFile), original);
    await hold(projectCopyFile, edited);
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.useGlobalBranch', { repo: projectKey });
    assert.ok(warnings().some((m) => m.includes('on branch stable') && dirty.test(m)), JSON.stringify(t.messages()));
    assert.equal(readProjectSettings()['teamPlugins.projectRepositories'][0].branch, 'stable');
    assert.equal(read(projectCloneFile), edited);
    await restore(projectCopyFile, t.cloneDir(projectKey));
    await vscode.commands.executeCommand('teamPlugins.useGlobalBranch', { repo: projectKey });
    await t.waitFor(() => readProjectSettings()['teamPlugins.projectRepositories'] === undefined, 'the pin removed');
    await t.waitFor(() => hook.registrations()['team-test:review'] === registration, 'review back on the global copy', 60000);
    await t.idle();

    t.step('a commit on the same branch outdates the plan, and the next apply sends the edit');
    await git([...IDENTITY, 'commit', '--allow-empty', '-q', '-m', 'live commit'], clone);
    const logged = hook.logLines().length;
    fs.writeFileSync(copyFile, edited);
    await t.waitFor(() => read(cloneFile) === edited, 'the edit in the clone', 30000);
    await t.idle();
    assert.ok(
      hook
        .logLines()
        .slice(logged)
        .some((line) => line.includes('cannot sync the plugin copy of review: The plugin copy selection or catalog changed')),
      JSON.stringify(hook.logLines().slice(logged)),
    );
    fs.writeFileSync(copyFile, original);
    await t.waitFor(() => read(cloneFile) === original, 'the clone back to the team text', 30000);
    await t.idle();
    await git(['reset', '--soft', 'HEAD~1'], clone); // the commit is empty, and no file is written again

    t.step('a plugin that leaves the catalog keeps its unsent edit in view');
    await hold(copyFile, edited);
    hook.clearCalls();
    const marketplace = path.join(clone, '.cursor-plugin', 'marketplace.json');
    const catalog = JSON.parse(read(marketplace));
    fs.writeFileSync(
      marketplace,
      JSON.stringify({ ...catalog, plugins: catalog.plugins.filter((p) => p.name !== 'review') }, null, 2),
    );
    const gone =
      'Team plugins: the plugin copy of team-test:review is no longer used, with 1 edit(s) that never reached the repository. ' +
      'Its versions of those files stay in its folder.';
    await t.waitFor(() => warnings().includes(gone), 'the warning about the dropped copy', 30000);
    assert.equal(read(copyFile), edited);
    assert.equal(read(cloneFile), original);
    await git(['checkout', '--', '.cursor-plugin/marketplace.json'], clone);
    await t.waitFor(() => hook.registrations()['team-test:review'] === registration, 'review registered again', 60000);
    hook.debounce(NORMAL);
    fs.writeFileSync(copyFile, edited); // the held timer is replaced by a short one
    await t.waitFor(() => read(cloneFile) === edited, 'the edit in the clone', 30000);
    await t.idle();
    await restore(copyFile, clone);
    t.noSpinner();
  },
};
