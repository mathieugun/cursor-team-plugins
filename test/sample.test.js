'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, rmDir, writeFile } = require('./helpers');
const { readCatalog } = require('../lib/catalog');
const { samplePaths, copyMissing, readmeToShow } = require('../lib/sample');

const ROOT = path.join(__dirname, '..');

function scratch(t) {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  return dir;
}

function makeSource(root) {
  const source = path.join(root, 'source');
  writeFile(source, 'a.txt', 'alpha');
  writeFile(source, '.hidden/b.json', '{"b":1}');
  writeFile(source, 'sub/c.md', '# c\n');
  return source;
}

test('copyMissing copies every file, dot folders included', (t) => {
  const root = scratch(t);
  const source = makeSource(root);
  const target = path.join(root, 'target');
  assert.deepEqual(copyMissing(source, target, root), ['.hidden/b.json', 'a.txt', 'sub/c.md']);
  for (const rel of ['a.txt', '.hidden/b.json', 'sub/c.md']) {
    assert.ok(fs.readFileSync(path.join(target, rel)).equals(fs.readFileSync(path.join(source, rel))), rel);
  }
});

test('copyMissing never overwrites and leaves extra files', (t) => {
  const root = scratch(t);
  const source = makeSource(root);
  const target = path.join(root, 'target');
  copyMissing(source, target, root);
  fs.writeFileSync(path.join(target, 'a.txt'), 'edited');
  fs.rmSync(path.join(target, 'sub', 'c.md'));
  fs.writeFileSync(path.join(target, 'mine.txt'), 'mine');
  assert.deepEqual(copyMissing(source, target, root), ['sub/c.md']);
  assert.equal(fs.readFileSync(path.join(target, 'a.txt'), 'utf8'), 'edited');
  assert.equal(fs.readFileSync(path.join(target, 'mine.txt'), 'utf8'), 'mine');
  assert.deepEqual(copyMissing(source, target, root), []);
});

test('copyMissing never writes through a dangling link', (t) => {
  const root = scratch(t);
  const source = makeSource(root);
  const target = path.join(root, 'target');
  const outside = path.join(root, 'outside.txt');
  fs.mkdirSync(target, { recursive: true });
  try {
    fs.symlinkSync(outside, path.join(target, 'a.txt'), 'file');
  } catch (err) {
    if (err.code !== 'EPERM') {
      throw err;
    }
    t.skip('file symlinks need privileges');
    return;
  }
  assert.deepEqual(copyMissing(source, target, root), ['.hidden/b.json', 'sub/c.md']);
  assert.equal(fs.existsSync(outside), false);
});

test('copyMissing with a missing source throws and writes nothing', (t) => {
  const root = scratch(t);
  const target = path.join(root, 'target');
  assert.throws(
    () => copyMissing(path.join(root, 'nope'), target, root),
    (err) => err.code === 'ENOENT',
  );
  assert.equal(fs.existsSync(target), false);
});

test('copyMissing recreates deleted storage when the source exists', (t) => {
  const root = scratch(t);
  const source = makeSource(root);
  const storage = path.join(root, 'storage');
  const target = path.join(storage, 'catalog', 'sample');
  assert.deepEqual(copyMissing(source, target, storage), ['.hidden/b.json', 'a.txt', 'sub/c.md']);
});

for (const position of ['root', 'parent', 'nested']) {
  test(`copyMissing refuses a directory link at the destination ${position}`, (t) => {
    const root = scratch(t);
    const source = makeSource(root);
    const storage = path.join(root, 'storage');
    const outside = path.join(root, 'outside');
    const target = path.join(storage, 'catalog', 'sample');
    const link = { root: target, parent: path.dirname(target), nested: path.join(target, 'sub') }[position];
    fs.mkdirSync(outside);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => copyMissing(source, target, storage), /sample destination is a linked directory/);
    assert.deepEqual(fs.readdirSync(outside), []);
  });
}

test('copyMissing refuses a non-directory in the destination path', (t) => {
  const root = scratch(t);
  const source = makeSource(root);
  const blocker = writeFile(root, 'catalog', 'keep');
  assert.throws(() => copyMissing(source, path.join(blocker, 'sample'), root), /sample destination is not a directory/);
  assert.equal(fs.readFileSync(blocker, 'utf8'), 'keep');
});

test('readmeToShow: only in the project folder, when no tab shows the README', (t) => {
  const project = path.join(scratch(t), 'Sample-Project');
  const readme = writeFile(project, 'README.md', '# hi\n');
  assert.equal(readmeToShow(project, project, []), readme);
  const shouted = project.toUpperCase();
  assert.equal(readmeToShow(shouted, project, [], 'win32'), readme);
  assert.equal(readmeToShow(shouted, project, [], 'linux'), null);
  assert.equal(readmeToShow(project, project, ['README.md']), null);
  assert.equal(readmeToShow(project, project, ['Preview README.md']), null);
  assert.equal(readmeToShow(project, project, ['cart.js']), readme);
  assert.equal(readmeToShow(path.join(project, '..', 'other'), project, []), null);
  assert.equal(readmeToShow('', project, []), null);
  fs.rmSync(readme);
  assert.equal(readmeToShow(project, project, []), null);
});

test('samplePaths', () => {
  assert.deepEqual(samplePaths(path.join('/s'), path.join('/e')), {
    catalogSource: path.join('/e', 'resources', 'sample', 'catalog'),
    projectSource: path.join('/e', 'resources', 'sample', 'project'),
    catalogDir: path.join('/s', '.cursor', 'plugins', 'sample-catalog'),
    projectDir: path.join('/s', 'sample-project'),
  });
});

test('the bundled catalog is clean', () => {
  const read = readCatalog(path.join(ROOT, 'resources', 'sample', 'catalog'));
  assert.equal(read.name, 'sample');
  assert.deepEqual(read.warnings, []);
  assert.deepEqual(read.problems, []);
  assert.deepEqual(
    read.plugins.map((p) => [p.name, p.displayName]),
    [
      ['review', 'Review (sample)'],
      ['writing', 'Writing (sample)'],
    ],
  );
  assert.deepEqual(read.plugins[0].children.map((c) => c.id), ['review/skills/code-review']);
  assert.deepEqual(read.plugins[1].children.map((c) => c.id), ['writing/skills/commit-message']);
  for (const p of read.plugins) {
    // a plugin's problems (plugin.json) are set only when there are some
    assert.equal(p.problems, undefined, JSON.stringify(p.problems));
    for (const c of p.children) {
      assert.equal(c.problems, undefined, JSON.stringify(c.problems));
    }
  }
  assert.deepEqual(read.presets, [
    { name: 'reviewer', description: 'Code review checklist', enable: ['review'] },
  ]);
  assert.equal(
    read.plugins[0].children[0].description,
    'Review code for bugs, risky patterns and unclear names. Use when the user asks for a review of a file, a function or a change.',
  );
});

test('the bundled project holds the README and the file with the planted bugs', () => {
  const dir = path.join(ROOT, 'resources', 'sample', 'project');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['README.md', 'cart.js']);
  const cart = fs.readFileSync(path.join(dir, 'cart.js'), 'utf8');
  assert.ok(cart.includes('i <= items.length'), 'the planted loop bug was fixed');
  assert.ok(cart.includes("discountCode == 'SAVE10'"), 'the planted equality bug was fixed');
});
