'use strict';

// Fixture of test/live-test.test.js: the fake Cursor behaves as 'stale'.

module.exports = {
  setup() {
    return { data: { behaviour: 'stale' } };
  },
  run() {},
};
