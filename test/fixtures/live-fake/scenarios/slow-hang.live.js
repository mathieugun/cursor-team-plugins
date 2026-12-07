'use strict';

// Fixture of test/live-test.test.js: the fake Cursor behaves as 'hang'.

module.exports = {
  timeoutSec: 60,
  setup() {
    return { data: { behaviour: 'hang' } };
  },
  run() {},
};
