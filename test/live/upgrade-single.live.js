'use strict';

// 0.4.1 had one managed repository, a machine-local alternative and ids without a repository name.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

module.exports = {
  launch: 'own',
  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    const clone = path.join(ctx.root, 'ud', 'User', 'globalStorage', 'mathieugun.cursor-team-plugins', '.cursor', 'plugins', 'repo');
    execFileSync('git', ['clone', '-q', bare, clone]);
    return {
      settings: {
        'teamPlugins.repoUrl': ctx.url(bare),
        'teamPlugins.branch': 'main',
        'teamPlugins.enabled': ['review'],
        'teamPlugins.excluded': ['review/skills/security-check'],
      },
      data: { clone, url: ctx.url(bare) },
    };
  },
  async run(t) {
    const { hook, assert, vscode, data } = t;
    t.step('The existing single clone and old choices survive the direct upgrade');
    const copy = await t.waitFor(() => hook.registrations()['team-test:review'], 'the imported review plugin', 60000);
    await t.idle();
    assert.deepEqual(vscode.workspace.getConfiguration('teamPlugins').get('repositories'), [{ url: data.url, branch: 'main' }]);
    const record = JSON.parse(fs.readFileSync(path.join(copy, '..', '.team-plugins-sync.json'), 'utf8'));
    assert.equal(record.source, path.join(data.clone, 'review'));
    assert.deepEqual(fs.readdirSync(path.join(copy, 'skills')), ['code-review']);
    const setup = JSON.parse(fs.readFileSync(path.join(hook.storage, 'setup.json'), 'utf8'));
    assert.deepEqual(setup.presets[0].enabled, ['team-test:review']);
    assert.deepEqual(setup.presets[0].excluded, ['team-test:review/skills/security-check']);
  },
};
