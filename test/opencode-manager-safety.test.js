'use strict';

// Symlink, read-error, snapshot-retention and damaged-list tests for the OpenCode manager.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const configLib = require('../opencode/config');
const managerLib = require('../opencode/manager');
const resolvedLib = require('../opencode/resolved');
const snapshotsLib = require('../opencode/snapshots');
const opencodePlugin = require('../opencode/index');
const pausing = require('../lib/pausing');
const { writeFile, git } = require('./helpers');
const { cachedTestRepo, commitAs, pluginDirOf, readLf, idsOf, linkFile, loadAll, makeManager, openProject } = require('./opencode-helpers');

// Records a link in the team's repository as git does, on every platform, and pushes it.
function pushLink(work, rel, target) {
  writeFile(work, rel, target);
  const oid = git(['hash-object', '-w', rel], work);
  git(['update-index', '--add', '--cacheinfo', `120000,${oid},${rel}`], work);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'a link'], work);
  git(['push', '-q', 'origin', 'main'], work);
}

test('a link keeps the previous snapshot of its repository until the repair, and no other repository', async (t) => {
  const { root, work, push, mgr, key, read } = await makeManager(t);
  const other = path.join(root, 'other-work');
  const otherRemote = cachedTestRepo(path.join(root, 'other.git'), { name: 'other' });
  git(['clone', '-q', otherRemote, other], root);
  const otherKey = (await mgr.addRepository({ url: otherRemote })).key;
  await mgr.toggleItem({ id: 'other:review', checked: true });
  const skill = 'skills/code-review/SKILL.md';
  const before = read('review', skill);
  const repoState = async (k) => (await mgr.getState()).repositories.find((r) => r.key === k);
  const items = async () => (await mgr.getState()).plugins.flatMap((p) => p.items).filter((i) => i.published).map((i) => i.id);
  const published = await items();

  push({ [`review/${skill}`]: `${before}changed\n` });
  pushLink(work, 'review/commands/linked.md', '../scripts/check.sh');
  writeFile(other, `review/${skill}`, `${before}other\n`);
  commitAs(other, 'Alice', 'alice@example.com', 'change');
  git(['push', '-q', 'origin', 'main'], other);
  await mgr.syncNow();

  const broken = await repoState(key);
  assert.equal(broken.kind, 'error');
  assert.match(broken.error, /^not updated: git records review\/commands\/linked\.md as a symbolic link/);
  assert.equal((await repoState(otherKey)).error, '');
  assert.equal(read('review', skill), before);
  assert.equal(readLf(path.join(pluginDirOf(mgr, otherKey, 'review'), skill)), `${before}other\n`);
  assert.deepEqual((await items()).sort(), published.sort());

  await mgr.toggleItem({ id: 'team-test:review/skills/code-review', checked: false });
  assert.ok(!(await items()).includes('team-test:review/skills/code-review'), 'an unticked item still goes away');
  await mgr.toggleItem({ id: 'team-test:review/skills/code-review', checked: true });

  git(['rm', '-q', '--cached', 'review/commands/linked.md'], work);
  fs.rmSync(path.join(work, 'review/commands/linked.md'));
  push({});
  await mgr.syncNow();
  assert.equal((await repoState(key)).error, '');
  assert.equal(read('review', skill), `${before}changed\n`);
});

test('a repository added with a link is there after the repair', async (t) => {
  const { root, work, push, options, mgr } = await makeManager(t);
  pushLink(work, 'review/commands/linked.md', '../scripts/check.sh');
  const fresh = managerLib.createManager({
    ...options, configFile: path.join(root, 'fresh.json'), dataDir: path.join(root, 'fresh'), onStateChanged() {},
  });
  const remote = (await mgr.getState()).repositories[0].url;
  const { key } = await fresh.addRepository({ url: remote });
  const repo = async () => (await fresh.getState()).repositories[0];
  assert.match((await repo()).error, /^not cloned: git records review\/commands\/linked\.md/);

  git(['rm', '-q', '--cached', 'review/commands/linked.md'], work);
  fs.rmSync(path.join(work, 'review/commands/linked.md'));
  push({});
  await fresh.syncNow();
  assert.equal((await repo()).error, '');
  await fresh.toggleItem({ id: 'team-test:review', checked: true });
  assert.ok(fs.existsSync(path.join(pluginDirOf(fresh, key, 'review'), 'scripts', 'check.sh')));
});

test('a plugin folder that becomes a link after the check publishes nothing from behind it', async (t) => {
  const { root, mgr, clone, read } = await makeManager(t);
  const skill = 'skills/code-review/SKILL.md';
  const before = read('review', skill);
  const outside = path.join(root, 'outside');
  fs.cpSync(path.join(clone, 'review'), outside, { recursive: true });
  writeFile(outside, skill, `${before}from outside\n`);
  const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async (args) => {
    fs.renameSync(path.join(clone, 'review'), path.join(root, 'aside'));
    fs.symlinkSync(outside, path.join(clone, 'review'), 'junction');
    return prepareSnapshot(args);
  };
  await mgr.rebuildAndPublish();
  assert.equal(read('review', skill), before);
  const { errors } = resolvedLib.readResolved(mgr.paths.resolvedFile);
  assert.match(Object.values(errors)[0], /^Cannot copy its plugins: review is a symbolic link/);
});

test('a rule whose file is a script of an unticked skill says which skill to tick', async (t) => {
  if (process.platform === 'win32') {
    t.skip('no executable bit');
    return;
  }
  const { work, push, mgr } = await makeManager(t);
  const skill = 'team-test:review/skills/code-review';
  await mgr.toggleItem({ id: skill, checked: false });
  writeFile(work, 'review/skills/code-review/linked.mdc', '---\ndescription: d\nalwaysApply: true\n---\nbody\n');
  fs.chmodSync(path.join(work, 'review/skills/code-review/linked.mdc'), 0o755);
  const manifest = 'review/.cursor-plugin/plugin.json';
  const json = JSON.parse(fs.readFileSync(path.join(work, manifest), 'utf8'));
  push({ [manifest]: JSON.stringify({ ...json, rules: ['./rules', './skills/code-review/linked.mdc'] }) });
  await mgr.syncNow();
  const linked = async () => {
    const state = await mgr.getState();
    const { published, held, heldSkill } = state.plugins.flatMap((p) => p.items).find((i) => i.name === 'linked');
    return [state.pausedScripts.length, published, held, heldSkill];
  };
  assert.deepEqual(await linked(), [0, false, true, 'code-review']);
  await mgr.toggleItem({ id: skill, checked: true }); // what the tooltip says to do: ticking accepts
  assert.deepEqual(await linked(), [0, true, false, undefined]);
});

test('what is ticked, what is published and what a project loaded are told apart', async (t) => {
  const { root, mgr, clone, options } = await makeManager(t);
  writeFile(clone, 'review/rules/always.mdc', '---\nalwaysApply: true\n---\nAlways\n');
  await mgr.rebuildAndPublish();
  const project = path.join(root, 'project');
  writeFile(project, '.opencode/command/review-pr.md', 'Mine\n');
  const { fake, handlers, handle, item } = await openProject(t, project, options);
  assert.deepEqual(await item('code-review'), [true, true, true]);
  assert.deepEqual(await item('write-readme'), [false, false, false]);
  assert.deepEqual(await item('review-pr'), [true, true, false], 'the project has its own');

  // published, but OpenCode couldn't take the new command
  fake.failing = true;
  writeFile(clone, 'review/commands/more.md', 'More\n');
  await handlers.syncNow({}, {});
  assert.deepEqual(await item('more'), [true, true, false]);
  fake.failing = false;
  await handle.reload();
  assert.deepEqual(await item('more'), [true, true, true]);

  // ticked, but its repository can't be read any more
  const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async () => {
    throw new Error('EACCES');
  };
  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  assert.deepEqual(await item('write-readme'), [true, false, false]);
  // nor can its new version, where a rule is no longer always applied: the old one still runs
  writeFile(clone, 'review/rules/always.mdc', '---\nalwaysApply: false\n---\nAlways\n');
  await mgr.rebuildAndPublish();
  const unsupported = async (kind) => {
    const found = (await handlers.getState({}, {})).plugins.flatMap((p) => p.unsupported).find((i) => i.kind === kind);
    assert.ok(found.reason);
    return [found.selected, found.published, found.loaded];
  };
  assert.deepEqual(await unsupported('rule'), [true, true, true]);
  assert.deepEqual(await unsupported('agent'), [true, false, false]);
  // what is published still has the ids from before a rename
  const marketplace = path.join(clone, '.cursor-plugin', 'marketplace.json');
  fs.writeFileSync(marketplace, JSON.stringify({ ...JSON.parse(fs.readFileSync(marketplace, 'utf8')), name: 'renamed' }));
  await mgr.rebuildAndPublish();
  assert.ok((await handlers.getState({}, {})).plugins.every((p) => p.id.startsWith('renamed:')));
  assert.deepEqual(await item('code-review'), [true, true, true]);
});

test('a repository that keeps its previous version keeps the items its update removes, not the unticked ones', async (t) => {
  const { mgr, clone, options } = await makeManager(t);
  const before = idsOf(mgr);
  const removed = 'team-test:review/skills/code-review';
  assert.ok(before.includes(removed));
    const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async () => {
    throw new Error('EACCES');
  };
  fs.rmSync(path.join(clone, 'review/skills/code-review'), { recursive: true });
  await mgr.rebuildAndPublish();
  assert.deepEqual(idsOf(mgr), before);

  const setSelection = (enabled, excluded) => {
    const config = JSON.parse(fs.readFileSync(options.configFile, 'utf8'));
    fs.writeFileSync(options.configFile, JSON.stringify({ ...config, enabled, excluded }));
  };
  setSelection(['team-test:review'], ['team-test:review/skills/security-check']);
  await mgr.rebuildAndPublish();
  assert.deepEqual(idsOf(mgr), before.filter((id) => !id.endsWith('/security-check')));
  setSelection(['team-test:review'], [removed]);
  await mgr.rebuildAndPublish();
  assert.ok(!idsOf(mgr).includes(removed));
});

test('a clone that disappears keeps what was published and says so', async (t) => {
  const { root, mgr, clone, read } = await makeManager(t);
  const before = idsOf(mgr);
  fs.renameSync(clone, path.join(root, 'away'));
  await mgr.rebuildAndPublish();
  assert.deepEqual(idsOf(mgr), before);
  assert.equal(read('review', 'scripts/check.sh'), 'echo 1\n');
  const [row] = (await mgr.getState()).repositories;
  assert.equal(row.kind, 'error');
  assert.match(row.error, /clone is missing/);
  await mgr.syncNow(); // clones it again
  assert.deepEqual(idsOf(mgr), before);
  assert.equal((await mgr.getState()).repositories[0].kind, 'ok');
});


test('a session that loads while a snapshot is replaced and removed reads one whole version', async (t) => {
  const { root, mgr, clone } = await makeManager(t);
  const skill = 'review/skills/code-review/SKILL.md';
  const command = 'review/commands/review-pr.md';
  const write = (text) => {
    writeFile(clone, skill, `---\nname: code-review\ndescription: d\n---\n${text}\n`);
    writeFile(clone, command, `${text}\n`);
  };
  write('one');
  await mgr.rebuildAndPublish();
  write('two');
  await mgr.rebuildAndPublish();
  const listTwo = fs.readFileSync(mgr.paths.resolvedFile, 'utf8');
  write('three');
  await mgr.rebuildAndPublish();
  const listThree = fs.readFileSync(mgr.paths.resolvedFile, 'utf8');
  const texts = () => {
    const { active, failed } = loadAll(mgr, root);
    assert.deepEqual(failed, []);
    return [active.skills.find((s) => s.name === 'code-review').body, active.commands[0].body];
  };
  assert.deepEqual(texts(), ['three', 'three']);

  // the list read first is the one before, and its snapshot goes after its first file is read
  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  fs.writeFileSync(mgr.paths.resolvedFile, listTwo);
  let opened = 0;
  fs.readFileSync = (file, ...rest) => {
    const text = readFileSync(file, ...rest);
    if (String(file).startsWith(mgr.paths.snapshotsDir) && ++opened === 1) {
      fs.writeFileSync(mgr.paths.resolvedFile, listThree);
      const [id] = Object.values(JSON.parse(listTwo).snapshots);
      fs.rmSync(path.join(mgr.paths.snapshotsDir, Object.keys(JSON.parse(listTwo).snapshots)[0], id), { recursive: true });
    }
    return text;
  };
  assert.deepEqual(texts(), ['three', 'three']);
  assert.ok(opened > 1);
});

test('a repository with a file that cannot be read is skipped as a whole, reported, and loaded once it can', async (t) => {
  const { root, mgr, key, options, read } = await makeManager(t);
  await mgr.addRepository({ url: cachedTestRepo(path.join(root, 'good.git'), { name: 'good' }) });
  await mgr.toggleItem({ id: 'good:docs', checked: true });
  const skill = path.join(pluginDirOf(mgr, key, 'review'), 'skills/code-review/SKILL.md');
  fs.renameSync(skill, `${skill}.away`);

  let handlers = null;
  const skills = [];
  const editor = { list: () => [], add: (skillInfo) => skills.push(skillInfo.name) };
  let transform = null;
  const handle = await opencodePlugin.setup(
    {
      location: { directory: root },
      skill: {
        transform: async (fn) => { transform = fn; fn(editor); },
        reload: async () => { skills.length = 0; transform(editor); },
      },
      rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
    },
    { ...options, managedDir: path.join(root, 'managed') },
  );
  t.after(() => handle.dispose());
  assert.deepEqual(skills, ['write-readme'], 'no other item of that repository either');
  assert.match(fs.readFileSync(mgr.paths.loadErrorsFile, 'utf8'), /\nteam-test: not loaded, ENOENT/);
  const rows = async () => (await handlers.getState({}, {})).repositories.map((r) => r.kind);
  assert.deepEqual(await rows(), ['error', 'ok']);

  fs.renameSync(`${skill}.away`, skill);
  assert.equal((await handle.reload()).reloaded, true, 'tried again without a new publication');
  assert.ok(skills.includes('code-review'));
  assert.deepEqual(await rows(), ['ok', 'ok']);
  assert.equal((await handle.reload()).reloaded, false);

  // a damaged snapshot is replaced by the next sync
  fs.rmSync(skill);
  await mgr.syncNow();
  assert.match(read('review', 'skills/code-review/SKILL.md'), /name: code-review/);
  assert.deepEqual(loadAll(mgr, root).failed, []);
});

test('a replaced snapshot stays for the sessions that know it, for 7 days', async (t) => {
  const { mgr, key, clone } = await makeManager(t);
  const edit = async (text) => {
    writeFile(clone, 'review/skills/code-review/reference.md', text);
    await mgr.rebuildAndPublish();
    return resolvedLib.readResolved(mgr.paths.resolvedFile);
  };
  const first = pluginDirOf(mgr, key, 'review');
  await edit('2');
  const second = pluginDirOf(mgr, key, 'review');
  await edit('3');
  assert.ok(fs.existsSync(path.join(first, 'scripts/check.sh')));

  const list = resolvedLib.readResolved(mgr.paths.resolvedFile);
  for (const name of Object.keys(list.retired)) {
    list.retired[name] = new Date(Date.parse(list.retired[name]) - snapshotsLib.KEEP_MS).toISOString();
  }
  fs.writeFileSync(mgr.paths.resolvedFile, JSON.stringify(list));
  await mgr.rebuildAndPublish();
  assert.equal(resolvedLib.readResolved(mgr.paths.resolvedFile).generation, list.generation, 'cleaning reloads nothing');
  assert.equal(fs.existsSync(first), false);
  assert.ok(fs.existsSync(second), 'the previous version always stays');
});

test('a repository whose clone cannot be deleted is removed all the same', async (t) => {
  const { mgr, key, clone } = await makeManager(t);
  const { rmSync } = fs;
  t.after(() => {
    fs.rmSync = rmSync;
  });
  fs.rmSync = (target, ...rest) => {
    if (target === clone) {
      throw Object.assign(new Error('EBUSY: the clone'), { code: 'EBUSY' });
    }
    return rmSync(target, ...rest);
  };
  await assert.rejects(mgr.removeRepository({ key }), /EBUSY/);
  fs.rmSync = rmSync;
  assert.deepEqual(idsOf(mgr), []);
  assert.deepEqual(fs.readdirSync(mgr.paths.snapshotsDir), []);
});

test('the published list describes the files of the snapshot, not those of the clone', async (t) => {
  if (process.platform === 'win32') {
    t.skip('no executable bit');
    return;
  }
  const command = (name) => `review/commands/${name}.md`;
  const text = (word) => `---\ndescription: ${word}\n---\n${word} body\n`;
  const { root, work, push, mgr } = await makeManager(t);
  for (const name of ['changed', 'added']) {
    writeFile(work, command(name), text(name === 'changed' ? 'old' : 'new'));
    fs.chmodSync(path.join(work, command(name)), 0o755);
    if (name === 'changed') {
      push({});
      await mgr.syncNow();
      const paused = (await mgr.getState()).pausedScripts.map((s) => s.id);
      await mgr.acceptPaused({ ids: paused });
    }
  }
  push({ [command('changed')]: text('new') });
  await mgr.syncNow();
  const state = await mgr.getState();
  assert.deepEqual(state.pausedScripts.map((s) => s.rel).sort(), ['commands/added.md', 'commands/changed.md']);
  const commands = state.plugins.find((p) => p.name === 'review').items.filter((i) => i.kind === 'command');
  assert.deepEqual(commands.map((i) => [i.name, i.published, i.held]), [['added', false, true], ['changed', true, true], ['review-pr', true, false]]);

  const { active, failed } = loadAll(mgr, root);
  assert.deepEqual(failed, []);
  assert.ok(active.skills.length > 0);
  assert.deepEqual(active.commands.map((c) => c.name).sort(), ['changed', 'review-pr']);
  const listed = resolvedLib.readResolved(mgr.paths.resolvedFile).items.find((i) => i.name === 'changed');
  assert.equal(listed.description, 'old');
  assert.equal(listed.id, 'team-test:review/commands/changed.md');
  assert.equal(active.commands.find((c) => c.name === 'changed').body, 'old body');
});

test('a list that cannot be read stops the publication, and a damaged one deletes no snapshot', async (t) => {
  const { root, mgr, key, clone } = await makeManager(t);
  writeFile(clone, 'review/skills/code-review/reference.md', '2');
  await mgr.rebuildAndPublish();
  const list = () => fs.readFileSync(mgr.paths.resolvedFile, 'utf8');
  const ids = () => fs.readdirSync(path.join(mgr.paths.snapshotsDir, key));
  const before = { list: list(), ids: ids() };
  assert.equal(before.ids.length, 2);

  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  let failures = 0;
  fs.readFileSync = (file, ...rest) => {
    if (file === mgr.paths.resolvedFile && failures-- > 0) {
      throw Object.assign(new Error('EBUSY: the list'), { code: 'EBUSY' });
    }
    return readFileSync(file, ...rest);
  };
  failures = 1;
  await mgr.rebuildAndPublish();
  failures = Infinity;
  await assert.rejects(mgr.rebuildAndPublish(), (err) => err.code === 'busy' && /Nothing was published.*EBUSY/.test(err.message));
  assert.match(loadAll(mgr, root).failed[0].message, /EBUSY/);
  failures = 0;
  assert.deepEqual({ list: list(), ids: ids() }, before);

  fs.writeFileSync(mgr.paths.resolvedFile, before.list.slice(0, 40));
  assert.match(loadAll(mgr, root).failed[0].message, /is damaged/);
  await mgr.rebuildAndPublish();
  assert.deepEqual(ids().filter((id) => before.ids.includes(id)), before.ids);
  assert.deepEqual(Object.keys(JSON.parse(list()).retired).sort(), before.ids.map((id) => `${key}/${id}`).sort());
  assert.deepEqual(loadAll(mgr, root).failed, []);
});

test('a removal whose publication meets an invalid configuration deletes nothing and says so', async (t) => {
  const { mgr, key, clone, options } = await makeManager(t);
  const before = idsOf(mgr);
  const { openConfig } = configLib;
  configLib.openConfig = (where) => {
    const store = openConfig(where);
    return {
      ...store,
      update: async (mutate) => {
        await store.update(mutate);
        fs.writeFileSync(options.configFile, '{ bad');
      },
    };
  };
  const other = managerLib.createManager(options);
  configLib.openConfig = openConfig;
  await assert.rejects(other.removeRepository({ key }), (err) => err.code === 'config_invalid' && /Nothing was deleted/.test(err.message));
  assert.ok(fs.existsSync(clone));
  assert.deepEqual(idsOf(mgr), before);
});

// Makes `method` of fs throw EBUSY for the paths `matches` accepts, `times` times.
function failing(t, method, matches, times) {
  const original = fs[method];
  const restore = () => {
    fs[method] = original;
  };
  t.after(restore);
  let left = times;
  fs[method] = (file, ...rest) => {
    if (matches(String(file)) && left-- > 0) {
      throw Object.assign(new Error(`EBUSY: ${path.basename(String(file))}`), { code: 'EBUSY' });
    }
    return original(file, ...rest);
  };
  return restore;
}

test('a file that cannot be read while publishing drops no item', async (t) => {
  const { root, work, push, mgr, key } = await makeManager(t);
  const old = mgr.paths.snapshotsDir;
  const commands = () => loadAll(mgr, root).active.commands.map((c) => c.body);
  const before = { ids: idsOf(mgr), commands: commands(), id: resolvedLib.readResolved(mgr.paths.resolvedFile).snapshots[key] };
  assert.equal(before.commands.length, 1);
  const inNewSnapshot = (name) => (file) => file.startsWith(old) && !file.includes(before.id) && file.endsWith(name);

  push({ 'review/commands/review-pr.md': '---\ndescription: d\n---\nnew body\n' });
  let restore = failing(t, 'readFileSync', inNewSnapshot('review-pr.md'), Infinity);
  await mgr.syncNow();
  assert.deepEqual(idsOf(mgr), before.ids);
  assert.deepEqual(commands(), before.commands);
  const [row] = (await mgr.getState()).repositories;
  assert.equal(row.kind, 'error');
  assert.match(row.error, /new snapshot.*EBUSY/);
  restore();

  // Held for a moment only: read again, and published.
  restore = failing(t, 'readFileSync', inNewSnapshot('review-pr.md'), 1);
  await mgr.rebuildAndPublish();
  restore();
  assert.deepEqual(idsOf(mgr), before.ids);
  assert.deepEqual(commands(), ['new body']);
  assert.equal((await mgr.getState()).repositories[0].error, '');

  // The same for the clone, where the list of a folder decides what a plugin has.
  assert.ok(fs.existsSync(work));
  restore = failing(t, 'readdirSync', (file) => file.startsWith(mgr.paths.reposDir) && file.endsWith('commands'), Infinity);
  await mgr.rebuildAndPublish();
  restore();
  assert.deepEqual(idsOf(mgr), before.ids);
});

test('a damaged list is an error of every repository in the settings page', async (t) => {
  const { root, mgr } = await makeManager(t);
  fs.writeFileSync(mgr.paths.resolvedFile, '{ "version": 1, "gen');
  const { failed } = loadAll(mgr, root);
  const [row] = (await mgr.getState({ failedRepos: failed })).repositories;
  assert.equal(row.kind, 'error');
  assert.match(row.error, /^Not loaded in this project: .*is damaged/);
});

test('a damaged list stops the publication when the snapshots cannot be listed', async (t) => {
  const { mgr, key, clone } = await makeManager(t);
  writeFile(clone, 'review/skills/code-review/reference.md', '2');
  await mgr.rebuildAndPublish();
  const ids = () => fs.readdirSync(path.join(mgr.paths.snapshotsDir, key));
  const before = ids();
  assert.equal(before.length, 2);
  fs.writeFileSync(mgr.paths.resolvedFile, '{');
  const restore = failing(t, 'readdirSync', (file) => file === path.join(mgr.paths.snapshotsDir, key), Infinity);
  await assert.rejects(mgr.rebuildAndPublish(), (err) => err.code === 'busy' && /Nothing was published.*EBUSY/.test(err.message));
  restore();
  assert.deepEqual(ids(), before);
  await mgr.rebuildAndPublish();
  assert.deepEqual(ids().filter((id) => before.includes(id)), before);
});

// Every file under the folders, with its text: what must not change.
function filesIn(...dirs) {
  const files = dirs.flatMap((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
  return Object.fromEntries(files.map((file) => [file, fs.readFileSync(file, 'latin1')]));
}

test('unsafe settings turn on nothing: what was published stays, and no repository is synced until they are corrected', async (t) => {
  const server = { type: 'local', command: ['node', '${CURSOR_PLUGIN_ROOT}/lint.js'] };
  const { mgr, options, push, root } = await makeManager(t, { 'review/opencode/mcp.json': JSON.stringify({ servers: { lint: server } }) });
  const LINT = 'team-test:review/mcp/lint';
  assert.ok(idsOf(mgr).includes(LINT));
  await mgr.toggleItem({ id: LINT, checked: false });
  const good = JSON.parse(fs.readFileSync(options.configFile, 'utf8'));
  assert.deepEqual(good.excluded, [LINT]);
  push({ 'review/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: d\n---\nnew\n' });
  const before = filesIn(mgr.paths.root);
  const log = [];
  const other = managerLib.createManager({ ...options, log: (line) => log.push(line) }); // as a new start of OpenCode

  const [remote] = good.repositories;
  const cases = [
    [{ excluded: LINT }, /"excluded" must be a list/],
    [{ excluded: [[LINT]] }, /excluded\[0\]/],
    [{ enabled: {} }, /"enabled" must be a list/],
    [{ repositories: remote }, /"repositories" must be a list/],
    [{ repositories: [{ url: remote, branch: 7 }] }, /repositories\[0\]\.branch/],
    [{ updateIntervalMinutes: '60' }, /"updateIntervalMinutes"/],
    [{ repositories: [remote, 'https://u:SECRET@h.invalid/r.git'] }, /repositories\[1\] has a user name/],
    [{ localRepositories: ['https://u:SECRET@h.invalid/r.git'] }, /localRepositories\[0\] has a user name/],
  ];
  for (const [change, message] of cases) {
    const text = JSON.stringify({ ...good, ...change });
    fs.writeFileSync(options.configFile, text);
    const answers = [await other.getState()];
    for (const input of [{ startup: true }, { timed: true }, {}]) {
      answers.push(await other.syncNow(input));
    }
    answers.push(await other.rebuildAndPublish());
    for (const answer of answers) {
      assert.match(answer.configError?.message || '', message, text);
    }
    for (const mutation of [
      () => other.addRepository({ url: 'https://h.invalid/x.git' }), () => other.setUpdateInterval({ minutes: 5 }),
      () => other.toggleItem({ id: LINT, checked: true }), () => other.removeRepository({ key: 'x' }), () => other.addLocalRepository({ path: root }),
    ]) {
      await assert.rejects(mutation, (err) => err.code === 'config_invalid' && answers.push(err.message) > 0);
    }
    assert.ok(!JSON.stringify([answers, log]).includes('SECRET'));
    assert.equal(fs.readFileSync(options.configFile, 'utf8'), text);
    assert.deepEqual(filesIn(mgr.paths.root), before, 'same clone, list and snapshots');
  }

  fs.writeFileSync(options.configFile, JSON.stringify(good));
  assert.equal((await other.syncNow()).configError, null);
  assert.ok(!idsOf(mgr).includes(LINT));
  assert.match(loadAll(mgr, root).active.skills.find((s) => s.name === 'code-review').body, /new/);
});

test('a linked configuration takes every change, and one that leads nowhere changes nothing', async (t) => {
  const { mgr, options, root, key } = await makeManager(t);
  const target = path.join(root, 'dotfiles', 'mine.json');
  fs.mkdirSync(path.dirname(target));
  fs.renameSync(options.configFile, target);
  if (!linkFile(t, path.join('dotfiles', 'mine.json'), options.configFile)) {
    return;
  }
  const saved = () => JSON.parse(fs.readFileSync(target, 'utf8'));
  await mgr.setUpdateInterval({ minutes: 45 });
  assert.equal(saved().updateIntervalMinutes, 45);
  await mgr.toggleItem({ id: 'team-test:review', checked: false });
  assert.deepEqual([saved().enabled, idsOf(mgr)], [[], []]);
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  assert.ok(idsOf(mgr).length > 0);
  assert.ok(fs.lstatSync(options.configFile).isSymbolicLink());

  const before = filesIn(mgr.paths.root);
  fs.renameSync(target, `${target}.moved`);
  assert.match((await mgr.syncNow({ startup: true })).configError.message, /symbolic link/);
  for (const mutation of [
    () => mgr.setUpdateInterval({ minutes: 5 }), () => mgr.toggleItem({ id: 'team-test:docs', checked: true }), () => mgr.removeRepository({ key }),
    () => mgr.addRepository({ url: 'https://h.invalid/x.git', branch: 'topic' }),
  ]) {
    await assert.rejects(mutation, { code: 'config_invalid' });
  }
  assert.ok(fs.lstatSync(options.configFile).isSymbolicLink());
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(filesIn(mgr.paths.root), before);

  fs.renameSync(`${target}.moved`, target);
  await mgr.removeRepository({ key });
  assert.deepEqual([saved().repositories, fs.existsSync(path.join(mgr.paths.reposDir, key))], [[], false]);
  assert.ok(fs.lstatSync(options.configFile).isSymbolicLink());
});

test('a tick that cannot be saved accepts nothing', async (t) => {
  const { options } = await makeManager(t);
  t.mock.method(pausing, 'acceptTurnedOn');
  const dir = path.join(path.dirname(options.configFile), 'locked');
  fs.mkdirSync(dir);
  const configFile = path.join(dir, 'team-plugins.json');
  fs.copyFileSync(options.configFile, configFile);
  fs.mkdirSync(`${configFile}.lock`); // no lock can be taken there, as in a folder that is read-only
  const other = managerLib.createManager({ ...options, configFile });
  await assert.rejects(other.toggleItem({ id: 'team-test:docs', checked: true }), { code: 'busy' });
  assert.equal(pausing.acceptTurnedOn.mock.callCount(), 0);
  fs.rmdirSync(`${configFile}.lock`);
  await other.toggleItem({ id: 'team-test:docs', checked: true });
  assert.equal(pausing.acceptTurnedOn.mock.callCount(), 1);
});
