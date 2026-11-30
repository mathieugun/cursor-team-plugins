'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  frontmatterField,
  frontmatterFieldFromLines,
  frontmatterDescription,
  splitFrontmatter,
} = require('../lib/frontmatter');
const { checkItemText } = require('../lib/checks');
const { itemContext } = require('../lib/context');

test('frontmatterField handles closing delimiter with trailing spaces', () => {
  const text = '---\nname: a\n---   \nbody\ndescription: leaked\n';
  assert.equal(frontmatterField(text, 'name'), 'a');
  assert.equal(frontmatterField(text, 'description'), '');
});

test('frontmatterField handles opening delimiter with trailing spaces', () => {
  const text = '---   \nname: a\n---\nbody\n';
  assert.equal(frontmatterField(text, 'name'), 'a');
});

test('frontmatterField handles lone CR line endings', () => {
  const text = '---\rname: a\r---\rbody';
  assert.equal(frontmatterField(text, 'name'), 'a');
  assert.equal(splitFrontmatter(text).body, 'body');
});

test('frontmatterField strips inline comments on plain scalars', () => {
  assert.equal(frontmatterField('---\nname: a # comment\n---\nbody', 'name'), 'a');
  assert.equal(frontmatterField('---\nname: a#b # c\n---\nbody', 'name'), 'a#b');
  assert.equal(frontmatterField('---\ndescription: # comment only\n---\nbody', 'description'), '');
  assert.equal(frontmatterDescription('---\ndescription: # comment only\n  continued\n---\nbody'), 'continued');
  assert.equal(frontmatterDescription('---\ndescription: # note\n  # comment 2\n  Applies to TS.\n---\nbody'), 'Applies to TS.');
});

test('frontmatterField strips comments on multi-line plain continuations', () => {
  const text = '---\ndescription: a\n  b # c\n  # d\n---\nbody';
  assert.equal(frontmatterField(text, 'description'), 'a b');
});

test('frontmatterField handles block scalar header comment and preserves # in body', () => {
  const text = '---\ndescription: > # comment\n  hello # not comment\n---\nbody';
  assert.equal(frontmatterField(text, 'description'), 'hello # not comment');
});

test('frontmatterField handles quoted scalars with # inside and trailing comment', () => {
  assert.equal(frontmatterField('---\ndescription: "foo # bar" # comment\n---\nbody', 'description'), 'foo # bar');
  assert.equal(frontmatterField("---\ndescription: 'foo # bar' # comment\n---\nbody", 'description'), 'foo # bar');
});

test('checkItemText and itemContext work without passing a frontmatterField callback', () => {
  const skill = '---\nname: review\ndescription: Review code\n---\nBody\n';
  assert.deepEqual(checkItemText('skill', skill, 'SKILL.md'), []);
  assert.deepEqual(itemContext('skill', skill), { apply: 'description', chars: 'Review code'.length });
});

test('frontmatterFieldFromLines reads scalars from pre-split lines and handles empty inputs', () => {
  assert.equal(frontmatterFieldFromLines(null, 'description'), '');
  assert.equal(frontmatterFieldFromLines([], 'description'), '');
  const text = [
    '---',
    'plain: hello world # trailing comment',
    'quoted: "foo # bar" # comment',
    'folded: > # note',
    '  line one',
    '  line two',
    'literal: |',
    '  first',
    '  second',
    '---',
    'body',
  ].join('\n');
  const { lines } = splitFrontmatter(text).frontmatter;
  assert.equal(frontmatterFieldFromLines(lines, 'plain'), 'hello world');
  assert.equal(frontmatterFieldFromLines(lines, 'quoted'), 'foo # bar');
  assert.equal(frontmatterFieldFromLines(lines, 'folded'), 'line one line two');
  assert.equal(frontmatterFieldFromLines(lines, 'literal'), 'first\nsecond');
  assert.equal(frontmatterFieldFromLines(lines, 'missing'), '');
});
