'use strict';

// Fixture of test/live-test.test.js: the first launch in this process passes, the next ones leave no result.

let launches = 0;

module.exports = {
  setup() {
    launches++;
    return { data: { behaviour: launches === 1 ? 'pass' : 'none' } };
  },
  run() {},
};
