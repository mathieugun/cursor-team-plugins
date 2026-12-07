'use strict';

// Fixture of test/live-test.test.js: the fake Cursor behaves as 'fail'.

module.exports = {
  setup() {
    return { data: { behaviour: 'fail' } };
  },
  run() {},
};
