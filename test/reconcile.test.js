'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { UNRESOLVED, decideFile, pendingProjectionEdit } = require('../lib/reconcile');

const h1 = 'h1';
const h2 = 'h2';
const h3 = 'h3';

// [source, copy, base, action, next base]
const FILE_TABLE = [
  [h1, h1, h2, 'same', h1],
  [undefined, undefined, h1, 'same', undefined],
  [h1, h2, '', 'conflict', ''],
  [undefined, h1, '', 'toSource', h1],
  [h1, undefined, '', 'toCopy', h1],
  [h2, h1, h1, 'toCopy', h2],
  [undefined, h1, h1, 'toCopy', undefined], // deleted in the repository
  [h1, h2, h1, 'toSource', h2],
  [h1, undefined, h1, 'toSource', undefined], // deleted in the copy
  [h1, undefined, undefined, 'toCopy', h1], // new in the repository
  [undefined, h1, undefined, 'toSource', h1], // new in the copy
  [h1, h2, undefined, 'conflict', undefined],
  [h1, h2, h3, 'conflict', h3],
  [h1, h1, '', 'same', h1],
];

test('decideFile: the three-way decision of an ordinary file', () => {
  for (const [source, copy, base, action, next] of FILE_TABLE) {
    assert.deepEqual(
      decideFile({ source, copy, base }),
      { action, base: next },
      `source ${source}, copy ${copy}, base ${JSON.stringify(base)}`,
    );
  }
});

test('a changing projection preserves only pending ordinary copy edits, including deletions', () => {
  assert.equal(pendingProjectionEdit({ source: h1, copy: undefined, base: h1 }), true);
  assert.equal(pendingProjectionEdit({ source: h2, copy: undefined, base: h1 }), true);
  assert.equal(pendingProjectionEdit({ source: h1, copy: undefined }), false);
  assert.equal(pendingProjectionEdit({ source: h1, copy: undefined, base: '' }), false);
  assert.equal(pendingProjectionEdit({ source: h1, copy: undefined, base: '', conflict: true }), true);
  assert.equal(pendingProjectionEdit({ source: h1, copy: h2, base: h1 }), true);
  assert.equal(pendingProjectionEdit({ source: h2, copy: h1, base: h1 }), false);
  assert.equal(pendingProjectionEdit({ source: h2, copy: h2, base: h1 }), false);
});

test('UNRESOLVED: a conflict put back in place stays one while a side is missing or the sides differ', () => {
  assert.equal(UNRESOLVED, 'unresolved');
  const base = UNRESOLVED;
  assert.deepEqual(decideFile({ source: h1, copy: undefined, base }), { action: 'conflict', base });
  assert.deepEqual(decideFile({ source: undefined, copy: h1, base }), { action: 'conflict', base });
  assert.deepEqual(decideFile({ source: h1, copy: h2, base }), { action: 'conflict', base });
  assert.deepEqual(decideFile({ source: h1, copy: h1, base }), { action: 'same', base: h1 });
  // unlike an unknown base, which settles a deletion on one side by itself
  assert.equal(decideFile({ source: h1, copy: undefined, base: '' }).action, 'toCopy');
});
