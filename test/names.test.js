'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const names = require('../lib/names');
const authoring = require('../lib/authoring');

test('nameError accepts the names of plugins and items', () => {
  for (const name of ['a', 'a1', 'a.b-c', 'a'.repeat(64)]) {
    assert.equal(names.nameError(name), '', name);
  }
});

test('nameError rejects the others with the rule', () => {
  for (const name of ['', 'A', '-a', 'a-', 'a_b', 'a'.repeat(65)]) {
    assert.equal(names.nameError(name), names.NAME_RULE, name);
  }
});

test('serverNameError accepts letters of both cases, dots, hyphens and underscores', () => {
  assert.equal(names.serverNameError('A_b.c-1'), '');
  assert.equal(names.serverNameError('a'.repeat(64)), '');
});

test('serverNameError rejects the others with the rule', () => {
  for (const name of ['_a', '', 'a'.repeat(65)]) {
    assert.equal(names.serverNameError(name), names.SERVER_RULE, name);
  }
});

test('authoring exports the rules of names', () => {
  assert.equal(authoring.nameError, names.nameError);
  assert.equal(authoring.serverNameError, names.serverNameError);
  assert.equal(authoring.NAME_RULE, names.NAME_RULE);
  assert.equal(authoring.SERVER_RULE, names.SERVER_RULE);
});
