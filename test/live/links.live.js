'use strict';

// A symbolic link in a team plugin (lib/teamLinks.js). One that a teammate pushes is never installed: the plugin keeps
// running, an edit still reaches the clone, another repository goes on, a switch to a clean branch works and the switch
// back waits for the repair. One made by hand in the managed clone stops the copies of its plugin, and in a local clone a
// plugin read in place is off while it has one, while the copy of another plugin still syncs.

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

    t.step('a teammate pushes a link: it is not installed, and the other repository is updated');
    const installed = await git(['rev-parse', 'HEAD'], clone);
    const alice = await teammate(bare, 'alice');
    fs.writeFileSync(path.join(work, 'target'), 'SKILL.md');
    const oid = await git(['hash-object', '-w', path.join(work, 'target')], alice);
    await git(['update-index', '--add', '--cacheinfo', `120000,${oid},${LINK}`], alice);
    await push(alice, 'add a link');
    const bob = await teammate(other, 'bob');
    fs.appendFileSync(path.join(bob, 'docs', README_SKILL), '\nUpdated by Bob.\n');
    await git(['add', '-A'], bob);
    await push(bob, 'docs');
    await sync();
    await t.waitFor(hasError, 'the error on the row', 30000);
    assert.ok(row().description.includes(`not updated: git records ${LINK}`), row().description);
    assert.equal(await git(['rev-parse', 'HEAD'], clone), installed);
    assert.equal(registered('team-test:review'), review);
    await t.waitFor(() => read(path.join(otherDocs, README_SKILL)).includes('Updated by Bob'), 'the other repository', 30000);

    t.step('an edit in the copy still reaches the clone, and a new window changes nothing');
    fs.writeFileSync(copyFile, edited);
    await t.waitFor(() => read(cloneFile) === edited, 'the edit in the clone', 30000);
    await hook.newWindow();
    await sync();
    assert.equal(registered('team-test:review'), review);
    assert.equal(await git(['rev-parse', 'HEAD'], clone), installed);
    assert.equal(read(cloneFile), edited);
    fs.writeFileSync(copyFile, original);
    await t.waitFor(() => read(cloneFile) === original, 'the clone back to the team text', 30000);
    await t.idle();

    t.step('a switch to a clean branch works, the one back waits for the repair');
    answer('stable');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(async () => (await git(['rev-parse', '--abbrev-ref', 'HEAD'], clone)) === 'stable', 'stable', 30000);
    await t.waitFor(() => !hasError(), 'no error on stable', 30000);
    await t.idle();
    answer('main');
    await vscode.commands.executeCommand('teamPlugins.switchBranch', { repo: key });
    await t.waitFor(() => hasError() && row().description.includes('not switched to main'), 'the error on the way back', 30000);
    await t.idle();
    assert.equal(await git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'stable');
    assert.equal(registered('team-test:review'), review);
    await git(['update-index', '--force-remove', LINK], alice);
    await push(alice, 'remove the link');
    await sync();
    await t.waitFor(() => !hasError(), 'no error after the repair', 30000);
    assert.equal(await git(['rev-parse', '--abbrev-ref', 'HEAD'], clone), 'main');
    assert.equal(await git(['rev-parse', 'HEAD'], clone), await git(['rev-parse', 'HEAD'], alice));
    assert.equal(registered('team-test:review'), review);

    t.step('a link made by hand in the managed clone: the plugin keeps running, an edit waits until it is removed');
    const managedLink = path.join(clone, 'review', 'linked');
    fs.symlinkSync(path.join(work, 'nowhere'), managedLink, 'junction');
    await t.waitFor(hasError, 'the error on the row', 30000);
    await t.idle();
    assert.ok(
      Object.values(hook.diagnostics()).flat().some((d) => d.message.includes('review/linked')),
      JSON.stringify(hook.diagnostics()),
    );
    fs.writeFileSync(copyFile, edited);
    await t.idle();
    assert.equal(registered('team-test:review'), review);
    assert.equal(read(cloneFile), original);
    fs.unlinkSync(managedLink);
    await t.waitFor(() => !hasError(), 'no error once removed', 30000);
    await t.waitFor(() => read(cloneFile) === edited, 'the edit in the clone', 30000);
    fs.writeFileSync(copyFile, original);
    await t.waitFor(() => read(cloneFile) === original, 'the clone back to the team text', 30000);
    await t.idle();

    t.step('a local clone with a link in one plugin: read in place is off, the copy of another still syncs');
    const localSkill = path.join(local, 'local-review', SKILL);
    const localCopy = path.join(localReview, SKILL);
    const localOriginal = read(localSkill);
    const localLink = path.join(local, 'local-docs', 'linked');
    const otherLink = path.join(local, 'local-review', 'linked');
    fs.symlinkSync(path.join(work, 'nowhere'), localLink, 'junction');
    await t.waitFor(() => !registered('local-team:local-docs'), 'local docs off', 30000);
    await t.idle();
    assert.equal(registered('local-team:local-review'), localReview);
    fs.writeFileSync(localCopy, `${localOriginal}\nEdit beside a link.\n`);
    await t.waitFor(() => read(localSkill) === `${localOriginal}\nEdit beside a link.\n`, 'the edit in the local clone', 30000);
    fs.writeFileSync(localCopy, localOriginal);
    await t.waitFor(() => read(localSkill) === localOriginal, 'the local clone back', 30000);
    await t.idle();

    t.step('a link in the plugin of a copy: it keeps running, an edit waits');
    fs.symlinkSync(path.join(work, 'nowhere'), otherLink, 'junction');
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

    if (process.platform !== 'win32') {
      t.step('an unreadable folder and a Python environment stop nothing in a local clone, also for a new plugin');
      const locked = path.join(local, 'local-docs', 'locked');
      const config = () => vscode.workspace.getConfiguration('teamPlugins');
      const enabled = config().get('enabled');
      const setEnabled = (list) => config().update('enabled', list, vscode.ConfigurationTarget.Global);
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
    }
    t.noSpinner();
  },
};
