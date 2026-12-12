'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { removeTree, caseInsensitive, writeFileAtomic } = require('../lib/fsUtil');
const { fwd } = require('./sync-helpers');
const { tmpDir, rmDir, writeFile } = require('./helpers');

// The removeTree tests clean up with the real fs functions, captured before any mock, and without removeTree: a broken
// removeTree must neither consume a mocked failure in the cleanup nor leave a tree nobody can enter.
const realRmSync = fs.rmSync;
const realChmodSync = fs.chmodSync;
function forceRemove(dir) {
  const open = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      return;
    }
    realChmodSync(p, st.isDirectory() ? 0o700 : 0o600);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) {
        open(path.join(p, name));
      }
    }
  };
  open(dir);
  realRmSync(dir, { recursive: true, force: true });
}

// POSIX: a folder without write permission makes the first rmSync fail, so removeTree takes its fallback, which must
// add write permission without dropping the folders' execute bit (or nothing inside can be reached). Root removes
// read-only folders at the first try, so the fallback would never run.
const posixNotRoot = process.platform !== 'win32' && process.getuid?.() !== 0;
test('removeTree removes a tree whose folders are read-only', { skip: !posixNotRoot }, (t) => {
  const root = tmpDir();
  t.after(() => forceRemove(root));
  const tree = path.join(root, 'tree');
  writeFile(tree, 'a/b/file.txt', 'x');
  fs.chmodSync(path.join(tree, 'a', 'b'), 0o555);
  fs.chmodSync(path.join(tree, 'a'), 0o555);
  removeTree(tree);
  assert.equal(fs.existsSync(tree), false);
});

// Makes the next fs.rmSync fail with EPERM, as git's read-only files make it fail on Windows, so removeTree takes its
// fallback on every platform. Returns the number of rmSync calls so far.
function failFirstRmSync(t) {
  let calls = 0;
  t.mock.method(fs, 'rmSync', (target, options) => {
    calls++;
    if (calls === 1) {
      throw Object.assign(new Error('mocked removal failure'), { code: 'EPERM' });
    }
    return realRmSync(target, options);
  });
  return () => calls;
}

test('removeTree removes read-only files when the first removal fails', (t) => {
  const root = tmpDir();
  t.after(() => forceRemove(root));
  const tree = path.join(root, 'tree');
  fs.chmodSync(writeFile(tree, 'a/b/file.txt', 'x'), 0o444);
  fs.chmodSync(writeFile(tree, 'top.txt', 'y'), 0o444);
  const rmCalls = failFirstRmSync(t);
  const folderModes = {};
  t.mock.method(fs, 'chmodSync', (target, mode) => {
    if (fs.lstatSync(target).isDirectory()) {
      folderModes[fwd(path.relative(tree, target)) || '.'] = mode;
    }
    return realChmodSync(target, mode);
  });
  removeTree(tree);
  t.mock.restoreAll();
  assert.equal(rmCalls(), 2);
  assert.equal(fs.existsSync(tree), false);
  assert.deepEqual(Object.keys(folderModes).sort(), ['.', 'a', 'a/b']);
  // POSIX: a folder without its owner's execute bit can't be entered, so nothing inside could be removed (Windows has
  // no such bit). Only the owner's bit: a umask such as 077 creates the folders without the others.
  if (process.platform !== 'win32') {
    for (const [folder, mode] of Object.entries(folderModes)) {
      assert.equal(mode & 0o100, 0o100, `${folder} lost its execute bit: ${mode.toString(8)}`);
    }
  }
});

// The fallback never follows a link: a read-only file the tree links to stays read-only (on Linux and macOS a chmod
// of the link changes its target; on Windows it doesn't, so there the test only checks the target is left intact).
test('removeTree leaves the target of a link alone', (t) => {
  const root = tmpDir();
  t.after(() => forceRemove(root));
  const outside = writeFile(root, 'outside.txt', 'keep');
  fs.chmodSync(outside, 0o444);
  const before = fs.statSync(outside).mode;
  const tree = path.join(root, 'tree');
  writeFile(tree, 'a/file.txt', 'x');
  try {
    fs.symlinkSync(outside, path.join(tree, 'a', 'link'), 'file');
  } catch (err) {
    if (err.code === 'EPERM') {
      return t.skip('creating a file symlink needs a permission this account lacks');
    }
    throw err;
  }
  const rmCalls = failFirstRmSync(t);
  removeTree(tree);
  t.mock.restoreAll();
  assert.equal(rmCalls(), 2);
  assert.equal(fs.existsSync(tree), false);
  assert.equal(fs.statSync(outside).mode, before);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
});

test('caseInsensitive tells the filesystem of a folder', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  // the answer the filesystem itself gives: a file written in one case is found in the other
  writeFile(root, 'probe/marker.txt', 'x');
  const dir = path.join(root, 'probe');
  const found = fs.existsSync(path.join(root, 'probe', 'MARKER.TXT'));
  assert.equal(caseInsensitive(dir), found);
  // a folder that is not there: the platform's usual answer, never an error
  assert.equal(typeof caseInsensitive(path.join(root, 'missing')), 'boolean');
});

test('writeFileAtomic writes and replaces the text of a file and leaves no temporary file', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const target = path.join(root, 'out.json');
  writeFileAtomic(target, 'one');
  assert.equal(fs.readFileSync(target, 'utf8'), 'one');
  writeFileAtomic(target, 'two');
  assert.equal(fs.readFileSync(target, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(root), ['out.json']);
});

test('writeFileAtomic retries a rename that fails with EPERM', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const target = path.join(root, 'out.json');
  const realRename = fs.renameSync;
  let failures = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (failures < 2) {
      failures++;
      throw Object.assign(new Error('mocked'), { code: 'EPERM' });
    }
    return realRename(from, to);
  });
  writeFileAtomic(target, 'text');
  t.mock.restoreAll();
  assert.equal(failures, 2);
  assert.equal(fs.readFileSync(target, 'utf8'), 'text');
  assert.deepEqual(fs.readdirSync(root), ['out.json']);
});

test('writeFileAtomic rethrows another error and leaves no temporary file', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const target = path.join(root, 'out.json');
  writeFileAtomic(target, 'old');
  let calls = 0;
  t.mock.method(fs, 'renameSync', () => {
    calls++;
    throw Object.assign(new Error('mocked'), { code: 'EISDIR' });
  });
  assert.throws(() => writeFileAtomic(target, 'text'), { code: 'EISDIR' });
  t.mock.restoreAll();
  assert.equal(calls, 1);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(root), ['out.json']);
});

test('writeFileAtomic gives up after five renames that fail with EPERM and leaves no temporary file', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const target = path.join(root, 'out.json');
  writeFileAtomic(target, 'old');
  let calls = 0;
  t.mock.method(fs, 'renameSync', () => {
    calls++;
    throw Object.assign(new Error('mocked'), { code: 'EPERM' });
  });
  assert.throws(() => writeFileAtomic(target, 'text'), { code: 'EPERM' });
  t.mock.restoreAll();
  assert.equal(calls, 5);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(root), ['out.json']);
});
