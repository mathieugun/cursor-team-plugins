'use strict';

// Fixture of test/live-test.test.js: a two-folder workspace and git settings for the launch; the fake Cursor behaves
// as 'pass' and reports what it was opened with.

module.exports = {
  launch: 'own',
  setup() {
    return {
      folders: [{ name: 'a', settings: { 'x.y': 1 } }, { name: 'b' }],
      workspaceFileSettings: { 'x.z': 2 },
      env: {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'url.x.insteadOf',
        GIT_CONFIG_VALUE_0: 'https://example.test/x',
      },
      data: { behaviour: 'pass' },
    };
  },
  run() {},
};
