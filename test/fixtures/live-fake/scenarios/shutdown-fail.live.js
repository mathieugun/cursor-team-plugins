'use strict';

// Fixture of test/live-test.test.js: the fake Cursor behaves as 'shutdown-fail'.

module.exports = {
  setup() {
    return { data: { behaviour: 'shutdown-fail' } };
  },
  run() {},
};
