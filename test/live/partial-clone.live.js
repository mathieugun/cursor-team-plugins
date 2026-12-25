'use strict';

// Local clones that lack a part of the history (git clone --filter): Cursor downloads nothing into them. Without the
// history there are no marks; an old version that isn't there is said, not shown as an empty file.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ALICE = ['-c', 'commit.gpgsign=false', '-c', 'user.name=Alice', '-c', 'user.email=alice@example.com'];

module.exports = {
  timeoutSec: 90,

  setup(ctx) {
    const clones = ['tree:0', 'blob:none'].map((filter, i) => {
      const name = `partial${i}`;
      const bare = ctx.makeTestRepo(path.join(ctx.repos, `${name}.git`), { name });
      const work = path.join(ctx.repos, `${name}-work`);
      const git = (cwd, ...args) => execFileSync('git', args, { cwd });
      git(ctx.repos, 'clone', '-q', bare, work);
      fs.appendFileSync(path.join(work, 'review', 'skills', 'code-review', 'SKILL.md'), '\nBy Alice.\n');
      git(work, ...ALICE, 'commit', '-qam', 'change');
      git(work, 'push', '-q');
      git(bare, 'config', 'uploadpack.allowFilter', 'true');
      const local = path.join(ctx.repos, name);
      const url = bare.split(path.sep).join('/');
      git(ctx.repos, 'clone', '-q', `--filter=${filter}`, `file://${url.startsWith('/') ? '' : '/'}${url}`, local);
      return local;
    });
    return {
      settings: { 'teamPlugins.localRepositories': clones, 'teamPlugins.enabled': ['partial0:review', 'partial1:review'] },
      data: { clones },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const { clones } = t.data;
    const missing = (dir) => execFileSync('git', ['rev-list', '--objects', '--all', '--missing=print'], { cwd: dir, encoding: 'utf8' })
      .split('\n').filter((line) => line.startsWith('?')).sort();
    const before = t.data.before ||= clones.map(missing);
    assert.ok(before.every((list) => list.length > 0), 'the clones lack something');

    t.step('the first look downloads nothing');
    await t.waitFor(() => hook.registrations()['partial0:review'] && hook.registrations()['partial1:review'], 'both registered', 60000);
    await t.idle();
    assert.deepEqual(clones.map(missing), before);
    assert.equal(hook.badge(), null);

    t.step('an own commit without the history has no mark');
    const file = path.join(clones[0], 'review', 'skills', 'security-check', 'SKILL.md');
    fs.appendFileSync(file, '\nMine.\n');
    const user = (await t.git(['var', 'GIT_AUTHOR_IDENT'], clones[0])).stdout;
    const committed = await t.git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'mine', '--', file], clones[0]);
    assert.equal(committed.code, 0, `${user} ${committed.stderr}`);
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.idle();
    assert.equal(hook.badge(), null);

    t.step('a last change whose old version is not there says so');
    await vscode.commands.executeCommand('teamPlugins.showChanges', { kind: 'skill', key: 'partial1:review/skills/code-review' });
    const ofClone = (uri) => uri.scheme === 'team-plugins-git' && path.relative(clones[1], JSON.parse(decodeURIComponent(uri.query)).repo) === '';
    const texts = () => vscode.workspace.textDocuments.filter((d) => ofClone(d.uri)).map((d) => d.getText());
    await t.waitFor(() => texts().length === 2, 'the two sides of the diff');
    assert.ok(texts().some((text) => text.startsWith("(This version can't be read: it is not in your local clone")), texts().join('\n---\n'));
    assert.ok(texts().some((text) => text.includes('By Alice.')));
    assert.deepEqual(missing(clones[1]), before[1]);
  },
};
