'use strict';

// Fixture of test/live-test.test.js: setup returns folders without declaring launch: 'own' (a usage error).

module.exports = {
  setup() {
    return { folders: [{ name: 'a' }], data: { behaviour: 'pass' } };
  },
  run() {},
};
