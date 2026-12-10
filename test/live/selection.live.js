'use strict';

// Ticking a plugin registers it; unticking one of its items registers a filtered copy without that item. It also covers
// a deferred copy while another window holds the lock, the latest selection winning, and the whole plugin dropping a
// deferred copy.

const fs = require('fs');
const path = require('path');

module.exports = {
  setup(ctx) {
    const url = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    return {
      settings: { 'teamPlugins.repositories': [url], 'teamPlugins.enabled': ['team-test:review'] },
      data: { bare: url },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    t.step('wait for review to be registered');
    const whole = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.idle();

    t.step('tick the docs plugin');
    await hook.check('plugin:team-test:docs', true);
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered');
    await t.waitFor(() => /Registered extension plugin: docs from /.test(t.pluginsLog()), 'Cursor registered docs');

    t.step('untick the security-check skill');
    await hook.check('item:team-test:review/skills/security-check', false);
    const copy = await t.waitFor(
      () => {
        const p = hook.registrations()['team-test:review'];
        return p && p.includes(`${path.sep}filtered${path.sep}`) ? p : null;
      },
      'review registered from a filtered copy',
    );
    t.step('check the copy');
    assert.ok(fs.existsSync(path.join(copy, 'skills', 'code-review', 'SKILL.md')));
    assert.ok(!fs.existsSync(path.join(copy, 'skills', 'security-check')));
    const holder = path.dirname(copy);
    const record = JSON.parse(fs.readFileSync(path.join(holder, '.team-plugins-sync.json'), 'utf8'));
    assert.equal(record.source, whole);
    assert.equal(record.note, 'README.md');
    const note = fs.readFileSync(path.join(holder, record.note), 'utf8');
    assert.ok(note.includes('plugin `review` from team repository `team-test`'));
    assert.ok(note.includes(whole));

    t.step('check the tree and the settings');
    await t.idle();
    assert.ok(!fs.existsSync(path.join(copy, record.note)));
    assert.ok(!fs.existsSync(path.join(whole, record.note)));
    const review = t.find('plugin:team-test:review');
    assert.equal(review.checked, false);
    assert.equal(review.icon, 'pie-chart');
    const excluded = vscode.workspace.getConfiguration('teamPlugins').get('excluded');
    assert.ok(excluded.includes('team-test:review/skills/security-check'), JSON.stringify(excluded));

    t.step('check what Cursor registered');
    const want = `Registered extension plugin: review from ${copy}`;
    const lower = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    await t.waitFor(() => lower(t.pluginsLog()).includes(lower(want)), 'Cursor registered the filtered copy of review');

    t.step('defer initial filtered copy while repository lock is held, then retry on release');
    const key = hook.states()[0].key;
    const lockFile = path.join(hook.storage, 'locks', `${key}.lock`);
    const filteredRoot = path.join(hook.storage, '.cursor', 'plugins', 'filtered');
    const before = new Set(fs.readdirSync(filteredRoot));
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, 'held-by-live-test');
    try {
      await hook.check('item:team-test:review/rules/style.mdc', false);
      await t.waitFor(() => !hook.registrations()['team-test:review'], 'review unregistered while initial copy build is deferred');
      assert.deepEqual(
        fs.readdirSync(filteredRoot).filter((n) => !before.has(n)),
        [],
      );
    } finally {
      try {
        fs.unlinkSync(lockFile);
      } catch {
        // already removed
      }
    }
    const copy2 = await t.waitFor(
      () => {
        const p = hook.registrations()['team-test:review'];
        return p && p !== copy && p.includes(`${path.sep}filtered${path.sep}`) ? p : null;
      },
      'review registered from deferred filtered copy',
    );
    assert.ok(fs.existsSync(path.join(copy2, 'skills', 'code-review', 'SKILL.md')));
    assert.ok(!fs.existsSync(path.join(copy2, 'rules', 'style.mdc')));
    const want2 = `Registered extension plugin: review from ${copy2}`;
    await t.waitFor(() => lower(t.pluginsLog()).includes(lower(want2)), 'Cursor registered the deferred filtered copy of review');

    t.step('while the lock is held, the latest selection wins');
    const lock = () => fs.writeFileSync(lockFile, 'held-by-live-test');
    const unlock = () => fs.rmSync(lockFile, { force: true });
    const filtered = (p) => p && p.includes(`${path.sep}filtered${path.sep}`);
    const beforeLatest = new Set(fs.readdirSync(filteredRoot));
    lock();
    try {
      await hook.check('item:team-test:review/agents/reviewer.md', false);
      await t.waitFor(() => !hook.registrations()['team-test:review'], 'review unregistered while its copy is deferred');
      // in this order, so no step passes through a selection whose copy already exists (it would register at once)
      await hook.check('item:team-test:review/commands/review-pr.md', false);
      await hook.check('item:team-test:review/agents/reviewer.md', true);
      // longer than one retry (2 s): still nothing is built while the lock is held
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.equal(hook.registrations()['team-test:review'], undefined);
      assert.deepEqual(
        fs.readdirSync(filteredRoot).filter((n) => !beforeLatest.has(n)),
        [],
      );
    } finally {
      unlock();
    }
    const copy3 = await t.waitFor(() => {
      const p = hook.registrations()['team-test:review'];
      return filtered(p) && p !== copy2 ? p : null;
    }, 'review registered from the latest selection');
    assert.ok(fs.existsSync(path.join(copy3, 'agents', 'reviewer.md')));
    assert.ok(!fs.existsSync(path.join(copy3, 'commands', 'review-pr.md')));
    assert.ok(!fs.existsSync(path.join(copy3, 'rules', 'style.mdc')));
    await t.idle();
    assert.equal(fs.readdirSync(filteredRoot).filter((n) => !beforeLatest.has(n)).length, 1);

    t.step('ticking the whole plugin drops a deferred copy');
    const beforeWhole = new Set(fs.readdirSync(filteredRoot));
    lock();
    try {
      await hook.check('item:team-test:review/agents/reviewer.md', false);
      await t.waitFor(() => !hook.registrations()['team-test:review'], 'review unregistered while its copy is deferred');
      await hook.check('plugin:team-test:review', true);
      await t.waitFor(() => hook.registrations()['team-test:review'] === whole, 'review registered from the clone');
      // idle waits while a copy retry is pending: it returns with the lock still held
      await t.idle();
      assert.deepEqual(
        fs.readdirSync(filteredRoot).filter((n) => !beforeWhole.has(n)),
        [],
      );
    } finally {
      unlock();
    }
    await t.idle();
  },
};
