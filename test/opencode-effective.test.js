'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../lib/catalog');
const selection = require('../lib/selection');
const { effectivePlugins, itemsToLoad } = require('../opencode/effective');
const { tmpDir, rmDir, writeFile } = require('./helpers');

function plugin(root, name) {
  const read = catalog.readPlugin(`${root}/${name}`, { fallbackName: name });
  const id = `team:${name}`;
  return { ...read, name: id, pluginName: name, children: read.children.map((c) => ({ ...c, id: id + c.id.slice(read.name.length) })) };
}

test('the plugins and items of a repository are in order, with what is ticked and why one is not loaded', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  writeFile(root, 'b/skills/z/SKILL.md', '---\nname: z\n---\nZ\n');
  writeFile(root, 'b/skills/a/SKILL.md', '---\nname: a\n---\nA\n');
  writeFile(root, 'b/commands/run.md', 'Run !`date`\n');
  writeFile(root, 'b/rules/manual.mdc', '---\nalwaysApply: false\n---\nManual\n');
  writeFile(root, 'b/agents/helper.md', '---\nname: helper\n---\nHelp\n');
  writeFile(root, 'a/skills/one/SKILL.md', '---\nname: one\n---\nOne\n');
  const plugins = [plugin(root, 'b'), plugin(root, 'a')];
  const user = { enabled: ['team:b'], excluded: ['team:b/skills/z'] };
  const result = effectivePlugins({ plugins, selection: selection.effective({ plugins }, user) });

  assert.deepEqual(result.map(({ plugin: p }) => p.pluginName), ['a', 'b']);
  assert.deepEqual(plugins.map((p) => p.pluginName), ['b', 'a'], 'what was given is left as it is');
  const [a, b] = result.map(({ items }) => items);
  assert.deepEqual(a.map((i) => [i.name, i.selected, i.supported]), [['one', false, true]]);
  const ids = b.map((i) => i.id);
  assert.deepEqual(ids, [...ids].sort());
  assert.deepEqual(Object.fromEntries(b.map((i) => [i.name, [i.kind, i.selected, i.supported]])), {
    helper: ['agent', true, false],
    run: ['command', true, true],
    manual: ['rule', true, false],
    a: ['skill', true, true],
    z: ['skill', false, true],
  });
  assert.equal(b.find((i) => i.name === 'helper').state, 'Not converted');
  assert.ok(b.filter((i) => !i.supported).every((i) => i.reason));
  assert.match(b.find((i) => i.name === 'run').warnings[0], /shell syntax/);
  assert.deepEqual(itemsToLoad(b).map((i) => i.name), ['run', 'a']);
});

test('a plugin that is not in the selection has nothing ticked', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  writeFile(root, 'a/skills/one/SKILL.md', '---\nname: one\n---\nOne\n');
  const [{ items }] = effectivePlugins({ plugins: [plugin(root, 'a')], selection: new Map() });
  assert.deepEqual(items.map((i) => i.selected), [false]);
});
