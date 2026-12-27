'use strict';

// Local clone file watching, held checkouts, reload retries and update intervals in OpenCode (request 78).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../lib/sync');
const resolvedLib = require('../opencode/resolved');
const opencodePlugin = require('../opencode/index');
const { writeFile, git, commitAll } = require('./helpers');
const { SKILL, RULE, ruleText, makeBase, publishedIds, rows } = require('./opencode-helpers');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The server part for one project: what it gave to OpenCode, the events it sent, and the calls of the desktop part.
async function openProject(t, base, more = {}) {
  const project = { skills: [], events: [], handlers: null };
  let transform = null;
  const give = async () => {
    const skills = [];
    await transform({ add: (s) => skills.push(s), list: () => [] });
    project.skills = skills;
  };
  const handle = await opencodePlugin.setup({
    location: { directory: path.join(base.root, 'project') },
    skill: { transform: async (fn) => { transform = fn; await give(); }, reload: give },
    command: { list: async () => [], transform: async () => {}, reload: async () => {} },
    rpc: {
      register: async (_def, handlers) => {
        project.handlers = handlers;
        return { dispose: () => {}, events: { emit: async (name) => project.events.push(name) } };
      },
    },
  }, { ...base.options, managedDir: path.join(base.root, 'managed'), editDelayMs: 20, waitingRetryMs: 20, ...more });
  project.handle = handle;
  t.after(() => handle.dispose());
  project.skill = (name) => project.skills.find((s) => s.name === name);
  return project;
}

async function until(done, what) {
  for (let i = 0; i < 500; i++) {
    if (await done()) {
      return;
    }
    await sleep(20);
  }
  assert.fail(`never: ${what}`);
}

// The recursive watchers started and closed from now on. On Linux, Node makes one out of a watcher for each file.
function countWatchers(t) {
  const count = { started: 0, open: 0 };
  const { watch } = fs;
  t.after(() => {
    fs.watch = watch;
  });
  fs.watch = (...args) => {
    const watcher = watch(...args);
    if (!args[1]?.recursive) {
      return watcher;
    }
    const close = watcher.close.bind(watcher);
    count.started++;
    count.open++;
    watcher.close = () => {
      count.open--;
      close();
    };
    return watcher;
  };
  return count;
}

test('an edit in a local clone is loaded without a sync, and only the desktop part starts the watcher', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const watchers = countWatchers(t);
  const project = await openProject(t, base);
  await project.handlers.reload({ force: true }, {});
  assert.equal(watchers.started, 0, 'a command-line session can receive reload alone');

  await project.handlers.getState({}, {});
  assert.equal(watchers.open, 1);
  fs.appendFileSync(path.join(mine, SKILL), '\nWatched\n');
  await until(() => /Watched$/.test(project.skill('code-review').content), 'the new text');
  await until(() => project.events.includes('stateChanged'), 'the window is told');

  // a folder moved with the same text: OpenCode gets the new path
  fs.renameSync(path.join(mine, 'review/skills/code-review'), path.join(mine, 'review/skills/moved'));
  await until(() => project.skill('code-review')?.path.includes(`${path.sep}moved${path.sep}`), 'the new path');
  project.handle.dispose();
  assert.equal(watchers.open, 0);
});

test('an edit that the watcher does not report just after its start is loaded all the same', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const project = await openProject(t, base, { catchUpMs: 200 });
  const { watch } = fs;
  t.after(() => {
    fs.watch = watch;
  });
  fs.watch = () => ({ on() {}, close() {} });
  await project.handlers.getState({}, {});
  fs.appendFileSync(path.join(mine, SKILL), '\nUnreported\n');
  await until(() => /Unreported$/.test(project.skill('code-review').content), 'the new text');
});

test('a link added to a local clone takes its items away, until it is an ordinary folder again', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const project = await openProject(t, base, { editDelayMs: 60000 }); // Sync now makes the check
  const folder = path.join(mine, 'review', 'commands');
  const outside = path.join(base.root, 'outside');
  fs.renameSync(folder, outside);
  fs.symlinkSync(outside, folder, 'junction');
  await project.handlers.syncNow({}, {});
  assert.deepEqual(project.skills, []);
  assert.match(base.load().failed[0].message, /review\/commands is a symbolic link/);
  assert.match((await project.handlers.getState({}, {})).repositories[0].error, /review\/commands is a symbolic link/);

  fs.unlinkSync(folder);
  fs.renameSync(outside, folder);
  await project.handlers.syncNow({}, {});
  assert.ok(project.skill('code-review'));
  assert.deepEqual(base.load().failed, []);
});

// Holds the checkout of a managed repository while `run` runs, as another process does during a sync.
async function holding(mgr, key, run) {
  const locked = await sync.withCheckoutLock({ lockFile: path.join(mgr.paths.root, 'locks', `${key}.lock`) }, async () => {
    await run();
    return { kind: 'done' };
  });
  assert.equal(locked.kind, 'done');
}

for (const holderSynced of [true, false]) {
  test(`a checkout held by another process stops only its repository, then is published (holder ${holderSynced ? 'synced' : 'did not sync'})`, async (t) => {
    const base = makeBase(t);
    const mgr = base.manager();
    const held = (await mgr.addRepository({ url: base.remote() })).key;
    const other = (await mgr.addRepository({ url: base.remote('other') })).key;
    await mgr.toggleItem({ id: 'team-test:review', checked: true });
    await mgr.toggleItem({ id: 'other:review', checked: true });
    const row = async (key) => (await rows(mgr)).find((r) => r.key === key);
    const { syncedAt } = await row(held);
    assert.ok(syncedAt);
    base.push({ 'review/commands/later.md': 'Later\n' }, 'other');
    const before = publishedIds(mgr).filter((id) => id.startsWith('team-test:'));

    await holding(mgr, held, async () => {
      await mgr.toggleItem({ id: 'team-test:docs', checked: true });
      const synced = await mgr.syncNow();
      assert.deepEqual(synced.waiting, [held]);
      assert.equal(synced.results.find((r) => r.key === held).kind, 'busy');
      assert.deepEqual(publishedIds(mgr).filter((id) => id.startsWith('team-test:')), before, 'its previous version');
      assert.ok(publishedIds(mgr).includes('other:review/commands/later.md'));
      assert.deepEqual(resolvedLib.readResolved(mgr.paths.resolvedFile).errors, undefined);
      const waitingRow = await row(held);
      assert.deepEqual([waitingRow.kind, waitingRow.text, waitingRow.error], ['busy', 'another window is updating it', '']);
      assert.equal(waitingRow.syncedAt, syncedAt, 'the time of its last sync does not move');
      await sleep(5);
      if (holderSynced) {
        sync.writeState(path.join(mgr.paths.root, 'state', `${held}.json`), { kind: 'upToDate', head: 'x' });
      }
    });
    await mgr.rebuildAndPublish();
    assert.ok(publishedIds(mgr).includes('team-test:docs/skills/write-readme'));
    assert.equal((await row(held)).kind, 'ok');
    assert.equal((await row(other)).kind, 'ok');
  });
}

test('the server part publishes again by itself while a checkout is held', async (t) => {
  const base = makeBase(t);
  const mgr = base.manager();
  const { key } = await mgr.addRepository({ url: base.remote() });
  const project = await openProject(t, base);
  await holding(mgr, key, async () => {
    await project.handlers.toggleItem({ id: 'team-test:review', checked: true }, {});
    assert.equal(project.skill('code-review'), undefined);
    await sleep(60); // a retry meets the lock, and is made again
  });
  await until(() => project.skill('code-review'), 'the held plugin is published');
});

test('a catalog read as empty while a checkout is held takes nothing away', async (t) => {
  const base = makeBase(t);
  const mgr = base.manager();
  const { key } = await mgr.addRepository({ url: base.remote() });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const marketplace = path.join(mgr.paths.reposDir, key, '.cursor-plugin', 'marketplace.json');
  const text = fs.readFileSync(marketplace, 'utf8');
  const before = publishedIds(mgr);
  const empty = () => fs.writeFileSync(marketplace, JSON.stringify({ ...JSON.parse(text), plugins: [] }));

  await holding(mgr, key, async () => {
    empty();
    assert.deepEqual((await mgr.rebuildAndPublish()).waiting, [key]);
    assert.deepEqual(publishedIds(mgr), before);
    fs.writeFileSync(marketplace, text);
  });
  assert.deepEqual((await mgr.rebuildAndPublish()).waiting, []);
  assert.deepEqual(publishedIds(mgr), before);

  empty(); // nobody holds it: the repository really has no plugin left
  await mgr.rebuildAndPublish();
  assert.deepEqual(publishedIds(mgr), []);
});

test('two projects share one watcher per folder, which whoever publishes closes', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  const { key } = await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const watchers = countWatchers(t);
  const first = await openProject(t, base, { catchUpMs: 60000 });
  const second = await openProject(t, base, { catchUpMs: 60000 });
  await first.handlers.getState({}, {});
  await second.handlers.getState({}, {});
  assert.deepEqual([watchers.started, watchers.open], [1, 1]);

  // published by another process: the next reload closes, and opens none
  await mgr.removeRepository({ key });
  await second.handle.reload();
  assert.equal(watchers.open, 0);
  assert.equal(watchers.started, 1);
  await mgr.addLocalRepository({ path: mine });
  await second.handle.reload();
  assert.equal(watchers.open, 0, 'reload opens no watcher');

  await first.handlers.getState({}, {});
  assert.equal(watchers.open, 1);
  const [added] = (await first.handlers.getState({}, {})).repositories;
  await first.handlers.removeRepository({ key: added.key }, {});
  assert.equal(watchers.open, 0);
});

test('a pull that loads nothing new still tells the windows, as the marks moved, and nothing else in .git does', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const project = await openProject(t, base, { catchUpMs: 60000 });
  await project.handlers.getState({}, {});
  await sleep(500); // the watcher surely watches

  git(['branch', 'other'], mine);
  git(['config', 'team-plugins.test', 'x'], mine);
  await sleep(500);
  assert.deepEqual(project.events, []);

  // a commit of an item that isn't ticked, then one of nothing at all: only the clone's commit says so for that one
  writeFile(mine, 'docs/skills/write-readme/SKILL.md', '---\nname: write-readme\ndescription: d\n---\nnew\n');
  commitAll(mine, 'unticked');
  await until(() => project.events.includes('stateChanged'), 'the window is told');
  await sleep(500);
  project.events.length = 0;
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'empty'], mine);
  await until(() => project.events.includes('stateChanged'), 'the window is told of the empty commit');
  await sleep(500);
  project.events.length = 0;
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'again'], mine);
  writeFile(mine, 'unrelated.txt', 'x'); // an event right after that one doesn't cancel it
  await until(() => project.events.includes('stateChanged'), 'the window is told, whatever comes after');
});

test('a pull is told when the system names no file or a folder only, as Windows does for many files at once', async (t) => {
  const { watch } = fs;
  t.after(() => {
    fs.watch = watch;
  });
  for (const named of [() => null, (name) => (/^\.git/.test(String(name)) ? '.git' : name)]) {
    fs.watch = (dir, options, listener) => watch(dir, options, (event, name) => listener(event, named(name)));
    const base = makeBase(t);
    const mine = base.clone();
    const mgr = base.manager();
    await mgr.addLocalRepository({ path: mine });
    await mgr.toggleItem({ id: 'team-test:review', checked: true });
    const project = await openProject(t, base, { catchUpMs: 60000 });
    await project.handlers.getState({}, {});
    await sleep(500); // the watcher surely watches
    git(['branch', 'other'], mine);
    await sleep(500);
    assert.deepEqual(project.events, []);
    git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'empty'], mine);
    await until(() => project.events.includes('stateChanged'), 'the window is told');
  }
});

test('one edit is told once, and the watchers stay until the last project that used them is disposed', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const watchers = countWatchers(t);
  const first = await openProject(t, base, { catchUpMs: 60000 });
  const second = await openProject(t, base, { catchUpMs: 60000 });
  await first.handlers.getState({}, {});
  await second.handlers.getState({}, {});
  const told = () => [...first.events, ...second.events].filter((e) => e === 'stateChanged').length;
  const edit = async (text) => {
    const before = told();
    fs.appendFileSync(path.join(mine, SKILL), `\n${text}\n`);
    await until(() => second.skill('code-review').content.endsWith(text), text);
    await sleep(100);
    return told() - before;
  };
  assert.equal(await edit('One'), 1);
  assert.equal(watchers.open, 1);

  first.handle.dispose(); // it started the watcher, and would have told
  assert.equal(watchers.open, 1);
  assert.equal(await edit('Two'), 1);
  second.handle.dispose();
  assert.equal(watchers.open, 0);
});

test('a reload that fails while an earlier one runs is tried again', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  let calls = 0;
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  let handlers = null;
  const handle = await opencodePlugin.setup({
    location: { directory: path.join(base.root, 'project') },
    skill: {
      transform: async () => {},
      reload: async () => {
        calls++;
        if (calls === 1) {
          await gate;
        } else if (calls === 2) {
          throw new Error('not now');
        }
      },
    },
    command: { list: async () => [], transform: async () => {}, reload: async () => {} },
    rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
  }, { ...base.options, managedDir: path.join(base.root, 'managed') });
  t.after(() => handle.dispose());
  const slow = handle.reload(true);
  const failing = assert.rejects(handle.reload(true), /not now/);
  await sleep(20);
  release();
  await slow;
  await failing;
  assert.equal(calls, 2);
  await handlers.syncNow({}, {}); // nothing changed: a check, which tries again
  assert.equal(calls, 3);
});

test('an edit that OpenCode refused is given again by the reload that a window asks for', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  let calls = 0;
  let refused = false;
  let handlers = null;
  const handle = await opencodePlugin.setup({
    location: { directory: path.join(base.root, 'project') },
    skill: {
      transform: async (fn) => fn({ add: () => {}, list: () => [] }),
      reload: async () => {
        calls++;
        if (refused) {
          throw new Error('not now');
        }
      },
    },
    command: { list: async () => [], transform: async () => {}, reload: async () => {} },
    rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
  }, { ...base.options, managedDir: path.join(base.root, 'managed'), editDelayMs: 60000, catchUpMs: 60000 });
  t.after(() => handle.dispose());
  await handle.reload(true);
  assert.equal(calls, 1);

  refused = true;
  fs.appendFileSync(path.join(mine, SKILL), '\nEdited\n');
  await handlers.syncNow({}, {}); // the same generation: a check, which fails
  assert.equal(calls, 2);
  refused = false;
  assert.equal((await handlers.reload({}, {})).reloaded, true);
  assert.equal(calls, 3);
  assert.equal((await handlers.reload({}, {})).reloaded, false, 'once is enough');
  assert.equal(calls, 3);
});

test('a file that is missing at the one read of an item is not read again', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  const rule = writeFile(mine, RULE, ruleText(true, 'Always this'));
  const command = path.join(mine, 'review/commands/review-pr.md');
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  const missed = new Set();
  fs.readFileSync = (target, ...rest) => {
    const file = path.resolve(String(target));
    if ([command, rule].includes(file) && !missed.has(file)) {
      missed.add(file);
      throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    }
    return readFileSync(target, ...rest);
  };
  const { active, failed } = load();
  assert.equal(missed.size, 2);
  assert.deepEqual([failed, active.commands, active.rules], [[], [], []]);
  assert.ok(active.skills.length > 0);
});

test('an update interval out of bounds is shown as the one in use, and the file keeps it', async (t) => {
  const { write, read, manager } = makeBase(t);
  for (const [written, used] of [[1, 5], [99999, 10080], [0, 0]]) {
    write({ updateIntervalMinutes: written });
    assert.equal((await manager().getState()).updateIntervalMinutes, used);
    assert.equal(read().updateIntervalMinutes, written);
  }
});

test('Remove forgets every way a local clone is listed', async (t) => {
  const { clone, write, read, manager } = makeBase(t);
  const mine = clone();
  write({ localRepositories: [mine, `${mine}${path.sep}`] });
  const mgr = manager();
  const [row] = await rows(mgr);
  await mgr.removeRepository({ key: row.key });
  assert.deepEqual(read().localRepositories, []);
});

test('the time of the last sync also shows for a state written before it was recorded', async (t) => {
  const { remote, manager } = makeBase(t);
  const mgr = manager();
  const { key } = await mgr.addRepository({ url: remote() });
  const state = path.join(mgr.paths.root, 'state', `${key}.json`);
  const at = '2026-01-02T03:04:05.000Z';
  for (const [kind, shown] of [['upToDate', at], ['offline', null]]) {
    fs.writeFileSync(state, JSON.stringify({ kind, at }));
    assert.equal((await rows(manager()))[0].syncedAt, shown, kind);
  }
});
