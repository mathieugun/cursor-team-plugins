'use strict';

// Fixture of test/live-test.test.js: a launch declaration that is neither 'first' nor 'own' (a usage error).

module.exports = {
  launch: 'sometimes',
  setup() {
    return { data: { behaviour: 'pass' } };
  },
  run() {},
};
