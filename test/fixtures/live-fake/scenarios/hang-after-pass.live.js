'use strict';

// Fixture of test/live-test.test.js: the fake Cursor behaves as 'hang-after-pass'.

module.exports = {
  timeoutSec: 1,
  setup() {
    return { data: { behaviour: 'hang-after-pass' } };
  },
  run() {},
};
