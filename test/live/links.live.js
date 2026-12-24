'use strict';

// A symbolic link in a team plugin (lib/teamLinks.js): a teammate pushes one, the plugin keeps running and an edit in
// its copy is kept while another repository goes on, a new window changes nothing, a branch switch is the way out once
// the edit is gone, and the repair brings everything back. A plugin folder replaced by a broken link keeps its plugin,
// and a local clone's plugin read in place is off while it has a link.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const IDENTITY = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];
const SKILL = path.join('skills', 'code-review', 'SKILL.md');
const README_SKILL = path.join('skills', 'write-readme', 'SKILL.md');
const LINK = 'review/skills/code-review/link.md';

module.exports = {
  timeoutSec: 300,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    execFileSync('git', ['--git-dir', bare, 'branch', 'stable', 'main']);
    const other = ctx.makeTestRepo(path.join(ctx.repos, 'other.git'), { name: 'other' });
    const localBare = ctx.makeTestRepo(path.join(ctx.repos, 'local.git'), { name: 'local-team' });
    const local = path.join(ctx.repos, 'local-team');
    execFileSync('git', ['clone', '-q', localBare, local]);
    // other folder names than the managed repositories': a shared one would register the local plugins from copies
    const marketplace = path.join(local, '.cursor-plugin', 'marketplace.json');
    const market = JSON.parse(fs.readFileSync(marketplace, 'utf8'));
    for (const plugin of market.plugins) {
      const folder = `local-${plugin.name}`;
      fs.renameSync(path.join(local, plugin.name), path.join(local, folder));
      fs.writeFileSync(path.join(local, folder, '.cursor-plugin', 'plugin.json'), JSON.stringify({ name: folder }));
      Object.assign(plugin, { name: folder, source: folder });
    }
    fs.writeFileSync(marketplace, JSON.stringify(market, null, 2));
    return {
      settings: {
        'teamPlugins.repositories': [bare, other],
        'teamPlugins.localRepositories': [local],
        'teamPlugins.enabled': ['team-test:review', 'other:docs', 'local-team:local-docs', 'local-team:local-review'],
        'teamPlugins.excluded': ['local-team:local-review/skills/security-check'],
      },
      data: { bare, other, local, work: path.join(ctx.repos, 'work') },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const { bare, other, local, work } = t.data;
    const read = (file) => fs.readFileSync(file, 'utf8');
    const git = async (args, dir) => {
      const r = await t.git(args, dir);
      assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout;
    };
    const teammate = async (url, name) => {
      const dir = path.join(work, name);
      await git(['clone', '-q', url, dir]);
      return dir;
    };
    const push = async (dir, message) => {
      await git([...IDENTITY, 'commit', '-q', '-m', message], dir);
      await git(['push', '-q', 'origin', 'HEAD'], dir);
    };
    const sync = async () => {
      await vscode.commands.executeCommand('teamPlugins.syncNow');
      await t.idle();
    };
    const registered = (name) => hook.registrations()[name];
    const answer = (pick) =>
      hook.respond((c) => (c.kind === 'showQuickPick' ? (c.items.includes('Global') ? 'Global' : pick) : undefined));

    t.step('every plugin is registered');
    const review = await t.waitFor(() => registered('team-test:review'), 'review registered', 90000);
    const otherDocs = await t.waitFor(() => registered('other:docs'), 'other docs registered', 60000);
    const localDocs = await t.waitFor(() => registered('local-team:local-docs'), 'local docs registered', 60000);
    const localReview = await t.waitFor(() => registered('local-team:local-review'), 'local review registered', 60000);
    await t.idle();
    assert.equal(fs.realpathSync(localDocs), fs.realpathSync(path.join(local, 'local-docs')), 'read in place');
    assert.ok(localReview.includes(`${path.sep}filtered${path.sep}`), localReview);
    const keyOf = (name) =>
      hook.states().map((s) => s.key).find((key) => {
        const file = path.join(t.cloneDir(key), '.cursor-plugin', 'marketplace.json');
        return fs.existsSync(file) && JSON.parse(read(file)).name === name;
      });
    const key = keyOf('team-test');
    const clone = t.cloneDir(key);
    const row = () => t.find(`repo:${key}`);
    const hasError = () => /symbolic link/.test(row().description);
    const copyFile = path.join(review, SKILL);
    const cloneFile = path.join(clone, 'review', SKILL);
    const original = read(cloneFile);
    const edited = `${original}\nEdited while there is a link.\n`;

    t.step('a teammate pushes a link: the plugin still runs and the other repository is updated');
    const alice = await teammate(bare, 'alice');
    fs.writeFileSync(path.join(work, 'target'), 'SKILL.md');
    const oid = await git(['hash-object', '-w', path.join(work, 'target')], alice);
    await git(['update-index', '--add', '--cacheinfo', `120000,${oid},${LINK}`], alice);
    // the same update changes a server, which would be paused: it must not take the plugin off
    const mcpFile = path.join(alice, 'review', 'mcp.json');
    const mcp = JSON.parse(read(mcpFile));
    mcp.mcpServers.extra = { url: 'http://127.0.0.1:9/extra' };
    for (const server of Object.values(mcp.mcpServers)) {
      server.env = { CHANGED: '1' };
    }
    fs.writeFileSync(mcpFile, JSON.stringify(mcp, null, 2));
    await git(['add', 'review/mcp.json'], alice);
    await push(alice, 'add a link');
    const bob = await teammate(other, 'bob');
    fs.appendFileSync(path.join(bob, 'docs', README_SKILL), '\nUpdated by Bob.\n');
    await git(['add', '-A'], bob);
    await push(bob, 'docs');
    await sync();
    await t.waitFor(hasError, 'the error on the row', 30000);
    assert.ok(row().description.includes(LINK), row().description);
    assert.equal(registered('team-test:review'), review);
    await t.waitFor(() => read(path.join(otherDocs, README_SKILL)).includes('Updated by Bob'), 'the other repository', 30000);
    assert.ok(
      Object.values(hook.diagnostics()).flat().some((d) => d.message.includes(LINK)),
      JSON.stringify(hook.diagnostics()),
    );

    t.step('an edit in the copy is kept, over several refreshes and a new window');
    fs.writeFileSync(copyFile, edited);
    await t.waitFor(() => hook.logLines().some((l) => l.includes('edited in the copy and not sent')), 'the kept edit', 30000);
    await sync();
    await sync();
    assert.equal(registered('team-test:review'), review);
    await hook.newWindow();
    await hook.newWindow();
    await sync();
    await sync();
    assert.equal(registered('team-test:review'), review);
    assert.equal(read(copyFile), edited);
    assert.equal(read(cloneFile), original);

    t.step('a copy made by an earlier version, whose record has no selection, keeps running too');
    const syncRecord = path.join(path.dirname(review), '.team-plugins-sync.json');
    const recorded = read(syncRecord);
    fs.writeFileSync(syncRecord, JSON.stringify({ ...JSON.parse(recorded), selection: undefined }));
    await hook.newWindow();
    await sync();
    assert.equal(registered('team-test:review'), review);

    t.step('a copy whose record is damaged is off in a new window: it can hold an item unticked since');
    fs.writeFileSync(syncRecord, '{');
    await hook.newWindow();
    await sync();
    assert.equal(registered('team-test:review'), undefined);
    assert.equal(read(copyFile), edited);
    fs.writeFileSync(syncRecord, recorded);
    await hook.newWindow();
    assert.equal(registered('team-test:review'), review);

    t.step('nothing new is written in the repository');
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.newSkill', { kind: 'plugin', key: 'team-test:review' });
    assert.ok(
      t.messages('showErrorMessage').some((c) => c.message.startsWith('Team plugins: cannot create a skill in team-test')),
      JSON.stringify(t.messages()),
    );

    t.step('an item unticked in the new window goes off, with its plugin');
    const excluded = vscode.workspace.getConfiguration('teamPlugins').get('excluded');
    const setExcluded = (list) =>
      vscode.workspace.getConfiguration('teamPlugins').update('excluded', list, vscode.ConfigurationTarget.Global);
    await setExcluded([...excluded, 'team-test:review/skills/security-check']);
    await t.waitFor(() => !registered('team-test:review'), 'review off', 30000);
    await hook.newWindow();
    assert.equal(registered('team-test:review'), undefined, 'still off after a restart');
    hook.clearCalls();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.idle();
    assert.ok(
      t.messages('showErrorMessage').some((c) => c.message.startsWith('Team plugins: Cannot switch branches: pending edits')),
      `the edit of a plugin that is off: ${JSON.stringify(t.messages())}`,
    );
    assert.equal(await git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');
    await setExcluded(excluded);
    await t.waitFor(() => registered('team-test:review') === review, 'review back', 30000);
    await setExcluded([...excluded, 'team-test:review/hooks', 'team-test:review/mcp/lint']);
    await t.waitFor(() => !registered('team-test:review'), 'review off without its server', 30000);
    await hook.newWindow();
    assert.equal(registered('team-test:review'), undefined, 'still off after a restart');
    await setExcluded(excluded);
    await t.waitFor(() => registered('team-test:review') === review, 'review back again', 30000);
    assert.equal(read(copyFile), edited);

    t.step('a new window records the accepted versions also with a link');
    fs.rmSync(hook.recordFile(key), { force: true });
    await hook.newWindow();
    assert.ok(fs.existsSync(hook.recordFile(key)));
    assert.equal(registered('team-test:review'), review);

    t.step('the edit stops a branch switch');
    hook.clearCalls();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.idle();
    assert.ok(
      t.messages('showErrorMessage').some((c) => c.message.startsWith('Team plugins: Cannot switch branches: pending edits')),
      JSON.stringify(t.messages()),
    );
    assert.equal(await git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');

    t.step('without it the switch to a clean branch works');
    fs.writeFileSync(copyFile, original);
    await t.idle();
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(async () => (await git(['rev-parse', '--abbrev-ref', 'HEAD'], clone)) === 'stable', 'stable', 30000);
    await t.waitFor(() => !hasError(), 'no error on stable', 30000);
    await t.idle();
    assert.equal(registered('team-test:review'), review);
    answer('main');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(hasError, 'the error again on main', 30000);
    await t.idle();
    assert.equal(registered('team-test:review'), review);

    t.step('the repair arrives, also without a record of accepted versions, and the edit reaches the clone');
    fs.writeFileSync(copyFile, edited);
    await t.idle();
    assert.equal(read(cloneFile), original);
    await git(['update-index', '--force-remove', LINK], alice);
    await push(alice, 'remove the link');
    fs.rmSync(hook.recordFile(key), { force: true });
    await sync();
    await t.waitFor(() => !hasError(), 'no error after the repair', 30000);
    await t.waitFor(() => read(cloneFile) === edited, 'the edit in the clone', 30000);
    assert.equal(registered('team-test:review'), review);
    fs.writeFileSync(copyFile, original);
    await t.waitFor(() => read(cloneFile) === original, 'the clone back to the team text', 30000);
    await t.idle();

    t.step('a plugin folder replaced by a broken link keeps its plugin running');
    const aside = path.join(work, 'review-aside');
    fs.renameSync(path.join(clone, 'review'), aside);
    fs.symlinkSync(path.join(work, 'nowhere'), path.join(clone, 'review'), 'junction');
    await t.waitFor(hasError, 'the error on the row', 30000);
    await t.idle();
    assert.equal(registered('team-test:review'), review);
    await sync();
    assert.equal(registered('team-test:review'), review);
    fs.unlinkSync(path.join(clone, 'review'));
    fs.renameSync(aside, path.join(clone, 'review'));
    await t.waitFor(() => !hasError(), 'no error once restored', 30000);
    await t.idle();

    t.step('a local clone with a link: read in place is off, a partial copy stays');
    const localSkill = path.join(local, 'local-review', SKILL);
    const localCopy = path.join(localReview, SKILL);
    const localOriginal = read(localSkill);
    const localLink = path.join(local, 'local-docs', 'linked');
    const otherLink = path.join(local, 'local-review', 'linked');
    fs.symlinkSync(path.join(work, 'nowhere'), localLink, 'junction');
    fs.symlinkSync(path.join(work, 'nowhere'), otherLink, 'junction');
    await t.waitFor(() => !registered('local-team:local-docs'), 'local docs off', 30000);
    await t.idle();
    assert.equal(registered('local-team:local-review'), localReview);
    fs.writeFileSync(localCopy, `${localOriginal}\nLocal edit.\n`);
    await t.idle();
    assert.equal(read(localSkill), localOriginal);

    t.step('and back once it is removed');
    fs.unlinkSync(localLink);
    fs.unlinkSync(otherLink);
    await t.waitFor(() => registered('local-team:local-docs') === localDocs, 'local docs back', 30000);
    await t.waitFor(() => read(localSkill) === `${localOriginal}\nLocal edit.\n`, 'the local edit in the clone', 30000);
    await t.idle();

    t.step('a skill in a folder named venv is refused like a link, until the folder is renamed');
    const venv = path.join(local, 'local-docs', 'skills', 'venv');
    fs.mkdirSync(venv);
    fs.writeFileSync(path.join(venv, 'SKILL.md'), '---\nname: venv\ndescription: A skill.\n---\n');
    await t.waitFor(() => !registered('local-team:local-docs'), 'local docs off', 30000);
    fs.renameSync(venv, path.join(path.dirname(venv), 'environments'));
    await t.waitFor(() => registered('local-team:local-docs') === localDocs, 'local docs back', 30000);
    await t.idle();

    t.step('a link that appears while a command asks its questions stops the write');
    hook.clearCalls();
    hook.respond((c) => {
      if (c.kind !== 'showInputBox') {
        return undefined;
      }
      if (c.prompt === 'Skill name') {
        return 'late';
      }
      fs.symlinkSync(path.join(work, 'nowhere'), localLink, 'junction');
      return 'Late skill.';
    });
    await vscode.commands.executeCommand('teamPlugins.newSkill', { kind: 'plugin', key: 'local-team:local-review' });
    assert.ok(
      t.messages('showErrorMessage').some((c) => c.message.startsWith('Team plugins: cannot create a skill in local-team')),
      JSON.stringify(t.messages()),
    );
    assert.ok(!fs.existsSync(path.join(local, 'local-review', 'skills', 'late')));
    fs.unlinkSync(localLink);
    await t.idle();
    await t.waitFor(() => registered('local-team:local-docs') === localDocs, 'local docs still there', 30000);

    if (process.platform !== 'win32') {
      t.step('an unreadable folder and a Python environment stop nothing in a local clone, also for a new plugin');
      const locked = path.join(local, 'local-docs', 'locked');
      const config = () => vscode.workspace.getConfiguration('teamPlugins');
      const enabled = config().get('enabled');
      const setEnabled = (list) => config().update('enabled', list, vscode.ConfigurationTarget.Global);
      // not `sync` for a managed clone: the retries of the check keep the extension from being idle
      const syncNow = () => vscode.commands.executeCommand('teamPlugins.syncNow');
      const environment = path.join(local, 'local-docs', 'venv');
      fs.mkdirSync(path.join(environment, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(environment, 'pyvenv.cfg'), 'home = /usr/bin');
      fs.symlinkSync(path.join(work, 'nowhere'), path.join(environment, 'bin', 'python'));
      fs.mkdirSync(locked);
      fs.chmodSync(locked, 0o000);
      try {
        await sync();
        assert.equal(registered('local-team:local-docs'), localDocs);
        await setEnabled(enabled.filter((id) => id !== 'local-team:local-docs'));
        await t.waitFor(() => !registered('local-team:local-docs'), 'local docs off', 30000);
        await setEnabled(enabled);
        await t.waitFor(() => registered('local-team:local-docs') === localDocs, 'local docs loaded again', 30000);
        await t.idle();
        await hook.newWindow();
        assert.equal(registered('local-team:local-docs'), localDocs, 'and in a new window');
        assert.ok(!hook.logLines().some((l) => l.includes('cannot check for symbolic links')));
      } finally {
        fs.chmodSync(locked, 0o755);
      }
      await t.idle();

      t.step('a check that fails keeps a managed plugin, until an item of it is unticked, also in a new window');
      const lockedManaged = path.join(clone, 'review', 'locked');
      fs.mkdirSync(lockedManaged);
      fs.chmodSync(lockedManaged, 0o000);
      try {
        await syncNow();
        await t.waitFor(() => /cannot check/.test(row().description), 'the failed check on the row', 30000);
        assert.equal(registered('team-test:review'), review);
        await hook.newWindow();
        assert.equal(registered('team-test:review'), review, 'kept in a new window');
        await setExcluded([...excluded, 'team-test:review/mcp/lint']);
        await t.waitFor(() => !registered('team-test:review'), 'review off without its server', 30000);
        await hook.newWindow();
        assert.equal(registered('team-test:review'), undefined, 'still off in a new window');
        await setExcluded(excluded);
        await t.waitFor(() => registered('team-test:review') === review, 'review back', 30000);
      } finally {
        fs.chmodSync(lockedManaged, 0o755);
      }
      await syncNow();
      await t.idle();
      assert.equal(registered('team-test:review'), review);
    }
    t.noSpinner();
  },
};
