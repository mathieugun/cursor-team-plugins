'use strict';

// Fixture of test/live-test.test.js: only ever the first scenario of a launch; the fake Cursor behaves as 'pass'.

module.exports = {
  launch: 'first',
  setup() {
    return { data: { behaviour: 'pass' } };
  },
  run() {},
};
