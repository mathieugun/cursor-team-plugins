'use strict';

// Startup clones the configured team repositories, registers their selected plugins, and tells the user.

const path = require('path');

module.exports = {
  // checks a real start, and t.mcpLogs() of a later scenario in a launch would hide logs that already exist
  launch: 'first',

  setup(ctx) {
    const url = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    const second = ctx.makeTestRepo(path.join(ctx.repos, 'team-two.git'), { name: 'team-two' });
    return {
      settings: {
        'teamPlugins.repositories': [url, second],
        'teamPlugins.enabled': ['team-test:review', 'team-two:docs'],
      },
      data: { bare: url },
    };
  },

  async run(t) {
    const { hook, assert } = t;
    t.step('wait for both teams to be registered');
    const registered = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.waitFor(() => hook.registrations()['team-two:docs'], 'second team docs registered', 60000);
    await t.idle();
    t.step('check the registrations');
    assert.ok(registered.endsWith(`${path.sep}review`), registered);
    assert.ok(registered.includes(`${path.sep}filtered${path.sep}`), registered);
    assert.equal(hook.registrations()['team-test:docs'], undefined);

    t.step('check the tree');
    assert.equal(t.find('plugin:team-test:review').checked, true);
    assert.equal(t.find('plugin:team-test:docs').checked, false);
    assert.equal(t.find('plugin:team-two:docs').checked, true);
    const roots = hook.tree().filter((n) => n.id.startsWith('repo:'));
    assert.deepEqual(roots.map((root) => root.label).sort(), ['team-test', 'team-two']);

    t.step('check what Cursor registered');
    await t.waitFor(
      () => /Registered extension plugin: review from .*[\\/]filtered[\\/]/.test(t.pluginsLog()),
      'Cursor registered review',
    );
    await t.waitFor(
      () => ['-lint.workbench.log', '-tickets.workbench.log'].every((s) => t.mcpLogs().some((n) => n.endsWith(s))),
      'MCP servers lint and tickets',
    );

    t.step('check the messages');
    const cloned = t.messages('showInformationMessage').find((c) => /^Team plugins: team-test cloned\./.test(c.message));
    assert.ok(cloned, 'no "cloned" message');
    assert.deepEqual(cloned.buttons, ['Open view']);
    assert.equal(t.messages('showErrorMessage').length, 0, JSON.stringify(t.messages('showErrorMessage')));
    t.noSpinner();
  },
};
