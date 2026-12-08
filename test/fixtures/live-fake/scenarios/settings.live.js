'use strict';

// Fixture of test/live-test.test.js: user and workspace settings and the fixtures folder travel to the fake Cursor,
// which behaves as 'pass' and reports them.

module.exports = {
  setup(ctx) {
    return {
      settings: { 'teamPlugins.enabled': ['a:b'] },
      workspaceSettings: { 'teamPlugins.projectPlugins': ['x'] },
      data: { behaviour: 'pass', repos: ctx.repos },
    };
  },
  run() {},
};
