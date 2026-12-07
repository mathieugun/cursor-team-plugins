'use strict';

// Fixture of test/live-test.test.js: records the git environment `setup` runs in; the fake Cursor reports its own.

module.exports = {
  setup() {
    return {
      env: { TP_FAKE_VAR: 'kept' },
      data: {
        behaviour: 'pass',
        setupGitConfigCount: process.env.GIT_CONFIG_COUNT ?? null,
        setupGitConfigGlobal: process.env.GIT_CONFIG_GLOBAL,
      },
    };
  },
  run() {},
};
