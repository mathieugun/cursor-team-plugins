'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { catalogKey, keepsCopy } = require('../lib/copyState');

test('new items and hook state invalidate a projection independently of the raw selection', () => {
  const plugin = { name: 'team:review', dir: '/source/review', children: [] };
  const item = { id: 'team:review/skills/check', kind: 'skill', file: '/source/review/skills/check/SKILL.md' };
  const discovered = { ...plugin, children: [item] };
  const catalog = (p) => ({ name: 'team', plugins: [p] });
  assert.notEqual(catalogKey(catalog(plugin)), catalogKey(catalog(discovered)));
});

test('keepsCopy keeps a plugin running only when its copy could not be updated safely', () => {
  const base = { entry: { ids: ['a', 'b'] }, old: { ids: ['a', 'b'] }, running: false, code: null };
  const cases = [
    [{ running: true }, true],
    [{ old: undefined }, false],
    [{}, false],
    [{ code: 'EPROJECTION', running: true }, true],
    [{ code: 'EPROJECTION', running: true, entry: { ids: ['a', 'b', 'c'] } }, true],
    [{ code: 'EPROJECTION', running: true, entry: { ids: ['a'] } }, false],
    [{ code: 'EPROJECTION', running: true, entry: { ids: ['a', 'b'], hooksDisabled: true } }, false],
    [{ code: 'EPROJECTION', running: true, old: { ids: ['a', 'b'], hooksDisabled: true }, entry: { ids: ['a', 'b'], hooksDisabled: true } }, true],
    [{ code: 'EBUSY', old: undefined }, false],
    [{ code: 'EBUSY' }, false],
    [{ code: 'EPROJECTION' }, false],
    [{ code: 'EBUSY', running: true, old: undefined }, false], // registered by this window, never checked
    [{ code: 'EBUSY', running: true, entry: { ids: ['a'] } }, false],
  ];
  for (const [change, expected] of cases) {
    const input = { ...base, ...change };
    assert.equal(keepsCopy(input), expected, JSON.stringify(change));
  }
});
