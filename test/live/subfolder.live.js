'use strict';

// A local clone that is a folder of a larger repository: the user's own commit is not marked, a teammate's is, with its
// author, and its diff holds the two versions.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const IDENTITY = ['-c', 'commit.gpgsign=false'];
const ALICE = [...IDENTITY, '-c', 'user.name=Alice', '-c', 'user.email=alice@example.com'];

module.exports = {
  timeoutSec: 90,

  setup(ctx) {
    const top = path.join(ctx.repos, 'monorepo');
    const local = path.join(top, 'team', 'plugins');
    const work = path.join(ctx.repos, 'work');
    execFileSync('git', ['clone', '-q', ctx.makeTestRepo(path.join(ctx.repos, 'team.git')), work]);
    fs.rmSync(path.join(work, '.git'), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.renameSync(work, local);
    const git = (...args) => execFileSync('git', args, { cwd: top });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Me');
    git('config', 'user.email', 'me@example.com');
    git('add', '-A');
    git(...ALICE, 'commit', '-qm', 'start');
    return {
      settings: { 'teamPlugins.localRepositories': [local], 'teamPlugins.enabled': ['team-test:review'] },
      data: { top, local },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const { top, local } = t.data;
    const rowOf = (name) => `item:team-test:review/skills/${name}`;
    const commit = async (who, skill, text) => {
      fs.appendFileSync(path.join(local, 'review', 'skills', skill, 'SKILL.md'), text);
      const r = await t.git([...who, 'commit', '-qam', `change ${skill}`], top);
      assert.equal(r.code, 0, r.stderr);
    };

    t.step('the first look marks nothing');
    await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.idle();
    assert.equal(hook.badge(), null);

    t.step('an own commit is not marked, that of a teammate is');
    await commit(IDENTITY, 'security-check', '\nMine.\n');
    await commit(ALICE, 'code-review', '\nBy Alice.\n');
    await t.waitFor(() => t.find(rowOf('code-review')).description === 'skill · updated', 'code-review marked', 30000);
    await t.idle();
    assert.equal(t.find(rowOf('security-check')).description, 'skill');
    assert.equal(hook.badge().value, 1);
    assert.ok(t.find(rowOf('code-review')).tooltip.includes('Last changed by Alice'), t.find(rowOf('code-review')).tooltip);

    t.step('Show changes has both versions');
    await vscode.commands.executeCommand('teamPlugins.showChanges', { kind: 'skill', key: 'team-test:review/skills/code-review' });
    // only those of this scenario: the documents of an earlier one may still be open in the same Cursor
    const ofLocal = (uri) => uri.scheme === 'team-plugins-git' && path.relative(local, JSON.parse(decodeURIComponent(uri.query)).repo) === '';
    const texts = () => vscode.workspace.textDocuments.filter((d) => ofLocal(d.uri)).map((d) => d.getText());
    await t.waitFor(() => texts().length === 2, 'the two sides of the diff');
    const [before, after] = texts().sort((a, b) => a.length - b.length);
    assert.ok(before.includes('name: code-review') && !before.includes('By Alice.'), before);
    assert.ok(after.includes('By Alice.'), after);
    await t.waitFor(() => hook.badge() === null, 'the badge to go');
  },
};
