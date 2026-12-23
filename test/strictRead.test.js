'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ATTEMPTS, noteReadError, readStrictly } = require('../lib/strictRead');

const error = (code) => Object.assign(new Error(code), { code });

test('readStrictly reads again after an error, then throws it', () => {
  let calls = 0;
  const failingTimes = (times) => () => {
    calls++;
    if (calls <= times) {
      noteReadError(error('EBUSY'));
    }
    return calls;
  };
  assert.equal(readStrictly(failingTimes(1)), 2);
  calls = 0;
  assert.throws(() => readStrictly(failingTimes(Infinity)), { code: 'EBUSY' });
  assert.equal(calls, ATTEMPTS);
});

test('a missing file, a syntax error and an error outside readStrictly are not failures', () => {
  noteReadError(error('EBUSY'));
  const read = () => {
    noteReadError(error('ENOENT'));
    noteReadError(new SyntaxError('bad JSON'));
    return 'read';
  };
  assert.equal(readStrictly(read), 'read');
});

test('an exception of the reader is passed on, and leaves nothing behind', () => {
  assert.throws(
    () =>
      readStrictly(() => {
        noteReadError(error('EBUSY'));
        throw new Error('own');
      }),
    /own/,
  );
  assert.equal(readStrictly(() => 1), 1);
});
