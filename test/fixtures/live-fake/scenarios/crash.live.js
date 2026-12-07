'use strict';

// Fixture of test/live-test.test.js: the fake Cursor behaves as 'crash'.

module.exports = {
  setup() {
    return { data: { behaviour: 'crash' } };
  },
  run() {},
};
