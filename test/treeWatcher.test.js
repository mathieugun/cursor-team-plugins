'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createTreeWatcher,
  RESTART_DELAY_MS,
  RESTART_GAP_MS,
  CATCH_UP_MS,
  MIN_LIFE_MS,
} = require('../lib/treeWatcher');

const STAT_MS = 100; // how long Cursor waits for a `stat` before it starts a recursive watcher

// Watchers as Cursor runs them on Linux: the watchers of one path share one real watch, started by the first and ended
// with the last, which covers only the folders that exist when it starts (plus the folder of an event, not its
// subfolders). An end that arrives before the start is lost: that watch is never released. `write` reports a file only
// when its folder is watched.
function createCursor(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const folders = new Set(['']);
  let watched = new Set();
  const live = new Set();
  const c = { live, starts: 0 };
  c.watch = (onCreate, onChange) => {
    const self = { onCreate, onChange };
    setTimeout(() => {
      if (live.size === 0) {
        watched = new Set(folders);
        c.starts += 1;
      }
      live.add(self);
    }, STAT_MS);
    return { dispose: () => live.delete(self) };
  };
  c.isFolder = (uri) => folders.has(uri);
  // folders that appear at once: only the first is reported
  c.appear = (first, ...inside) => {
    for (const folder of [first, ...inside]) {
      folders.add(folder);
    }
    if (live.size > 0) {
      watched.add(first);
    }
    for (const { onCreate } of [...live]) {
      onCreate(first);
    }
  };
  c.write = (folder) => {
    if (live.size === 0 || !watched.has(folder)) {
      return false;
    }
    for (const { onChange } of [...live]) {
      onChange(`${folder}/file.md`);
    }
    return true;
  };
  c.wait = (ms) => t.mock.timers.tick(ms);
  return c;
}

function openTree(cursor, options = {}) {
  const f = { files: [], catchUps: 0, busy: 0 };
  f.tree = createTreeWatcher({
    restarts: true,
    watch: cursor.watch,
    onFile: (uri) => f.files.push(uri),
    isNewFolder: cursor.isFolder,
    catchUp: () => {
      f.catchUps += 1;
    },
    onBusy: (n) => {
      f.busy += n;
    },
    ...options,
  });
  return f;
}

// a tree watched for a while
function setup(t, options) {
  const cursor = createCursor(t);
  const f = openTree(cursor, options);
  cursor.wait(MIN_LIFE_MS);
  return { cursor, f };
}

const ALL = MIN_LIFE_MS + RESTART_DELAY_MS + RESTART_GAP_MS + CATCH_UP_MS;

function restarted(cursor) {
  cursor.wait(RESTART_DELAY_MS);
  cursor.wait(RESTART_GAP_MS);
  cursor.wait(STAT_MS);
}

test('the subfolders of a new folder are watched after the restart', (t) => {
  const { cursor, f } = setup(t);
  cursor.appear('copy', 'copy/skills', 'copy/skills/a');
  assert.equal(cursor.write('copy/skills/a'), false);
  restarted(cursor);
  assert.equal(cursor.starts, 2);
  assert.equal(cursor.live.size, 1);
  assert.equal(cursor.write('copy/skills/a'), true);
  assert.deepEqual(f.files, ['copy', 'copy/skills/a/file.md']);
});

test('the old watcher ends before the new one starts, and the caller catches up once it watches', (t) => {
  const { cursor, f } = setup(t);
  cursor.appear('copy', 'copy/skills');
  cursor.wait(RESTART_DELAY_MS);
  assert.equal(cursor.live.size, 0);
  assert.equal(cursor.write('copy/skills'), false); // lost without the catch-up
  cursor.wait(RESTART_GAP_MS);
  assert.equal(f.catchUps, 0);
  assert.equal(f.busy, 1);
  cursor.wait(CATCH_UP_MS);
  assert.equal(cursor.live.size, 1);
  assert.equal(f.catchUps, 1);
  assert.equal(f.busy, 0);
  cursor.wait(ALL);
  assert.equal(cursor.starts, 2);
  assert.equal(f.catchUps, 1);
});

test('folders that appear together restart once, and one that appears before the catch-up restarts again', (t) => {
  const { cursor, f } = setup(t);
  cursor.appear('a', 'a/b');
  cursor.appear('c', 'c/d');
  restarted(cursor);
  assert.equal(cursor.starts, 2);
  cursor.appear('e', 'e/f');
  assert.equal(f.busy, 1);
  cursor.wait(MIN_LIFE_MS - STAT_MS); // the new watcher is kept for its first moments
  cursor.wait(RESTART_GAP_MS);
  cursor.wait(STAT_MS);
  assert.equal(cursor.starts, 3);
  assert.equal(cursor.write('e/f'), true);
  cursor.wait(CATCH_UP_MS);
  assert.equal(f.catchUps, 1);
  assert.equal(f.busy, 0);
});

test('a new file and a platform that watches whole trees restart nothing', (t) => {
  const { cursor, f } = setup(t);
  for (const { onCreate } of cursor.live) {
    onCreate('file.md');
  }
  cursor.wait(ALL);
  assert.equal(cursor.starts, 1);
  assert.deepEqual(f.files, ['file.md']);
  t.mock.timers.reset();
  const native = setup(t, { restarts: false });
  native.cursor.appear('copy', 'copy/skills');
  native.cursor.wait(ALL);
  assert.equal(native.cursor.starts, 1);
  assert.equal(native.f.catchUps, 0);
  assert.equal(native.f.busy, 0);
});

test('restart starts a new watcher on every platform, once for calls that come together', (t) => {
  const { cursor, f } = setup(t, { restarts: false });
  f.tree.restart();
  f.tree.restart();
  cursor.wait(RESTART_DELAY_MS);
  f.tree.restart();
  cursor.wait(RESTART_GAP_MS);
  cursor.wait(CATCH_UP_MS);
  cursor.wait(ALL);
  assert.equal(cursor.starts, 2);
  assert.equal(f.catchUps, 1);
  assert.equal(f.busy, 0);
});

test('a watcher stopped right after its start is released, so the next one of its path can restart', (t) => {
  const cursor = createCursor(t);
  const first = openTree(cursor);
  first.tree.dispose();
  cursor.wait(STAT_MS);
  assert.equal(cursor.write(''), true); // still watched, no longer reported
  const second = openTree(cursor);
  second.tree.restart();
  cursor.wait(MIN_LIFE_MS);
  cursor.wait(RESTART_GAP_MS);
  cursor.wait(STAT_MS);
  assert.equal(cursor.live.size, 1);
  assert.equal(cursor.starts, 2);
  cursor.wait(ALL);
  cursor.appear('copy', 'copy/skills');
  restarted(cursor);
  assert.equal(cursor.write('copy/skills'), true);
  assert.deepEqual(first.files, []);
});

test('dispose stops everything in every phase', (t) => {
  for (const waits of [[], [RESTART_DELAY_MS], [RESTART_DELAY_MS, RESTART_GAP_MS]]) {
    const { cursor, f } = setup(t);
    cursor.appear('copy', 'copy/skills');
    for (const ms of waits) {
      cursor.wait(ms);
    }
    f.tree.dispose();
    assert.equal(f.busy, 0);
    cursor.write('copy');
    f.tree.restart();
    cursor.wait(ALL);
    assert.equal(cursor.live.size, 0);
    assert.deepEqual(f.files, ['copy']);
    assert.equal(f.catchUps, 0);
    assert.equal(f.busy, 0);
    t.mock.timers.reset();
  }
});
