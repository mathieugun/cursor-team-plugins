'use strict';

// Sync, reload, publication and collision tests for the OpenCode manager.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const pausing = require('../lib/pausing');
const managerLib = require('../opencode/manager');
const resolvedLib = require('../opencode/resolved');
const snapshotsLib = require('../opencode/snapshots');
const { tmpDir, rmDir, writeFile, git } = require('./helpers');
const { cachedTestRepo, commitAs, RULE, ruleText, rulesLoaded, idsOf, makeManager, openProject, openPlugin, inProject, pluginDirOf } = require('./opencode-helpers');

test('a rename that is not committed does not detach a plugin from its paused scripts', async (t) => {
  const { work, push, mgr, clone, read } = await makeManager(t);
  const manifestFile = 'review/.cursor-plugin/plugin.json';
  const marketFile = '.cursor-plugin/marketplace.json';
  const before = Object.fromEntries([manifestFile, marketFile].map((f) => [f, fs.readFileSync(path.join(work, f), 'utf8')]));
  const renamed = Object.fromEntries(Object.entries(before).map(([f, text]) => [f, text.replace(/"name": ?"review"/, '"name": "review2"')]));
  push({ ...renamed, 'review/scripts/check.sh': 'echo 2\n' });
  await mgr.syncNow();
  for (const [file, text] of Object.entries(before)) {
    writeFile(clone, file, text);
  }
  await mgr.rebuildAndPublish();
  assert.equal(read('review', 'scripts/check.sh'), 'echo 1\n');
  const [paused] = (await mgr.getState()).pausedScripts;
  assert.equal(paused.id, 'team-test:review/script/scripts/check.sh');
  assert.equal(paused.reason, 'changed');
  assert.equal((await mgr.getDiff({ id: paused.id })).before, 'echo 1\n');
  await mgr.acceptPaused({ ids: [paused.id] });
  assert.equal(read('review', 'scripts/check.sh'), 'echo 2\n');
  assert.deepEqual((await mgr.getState()).pausedScripts, []);
});

test('two plugins whose names are swapped in the clone keep their own paused scripts', async (t) => {
  const manifest = (name) => JSON.stringify({ name });
  const a = 'review/.cursor-plugin/plugin.json';
  const b = 'docs/.cursor-plugin/plugin.json';
  const { push, mgr, clone, read } = await makeManager(t, { [a]: manifest('review'), [b]: manifest('docs') });
  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  push({ 'review/scripts/check.sh': 'echo 2\n', 'docs/scripts/added.sh': 'echo new\n' });
  await mgr.syncNow();
  writeFile(clone, a, manifest('docs'));
  writeFile(clone, b, manifest('review'));
  await mgr.rebuildAndPublish();
  assert.equal(read('docs', 'scripts/check.sh'), 'echo 1\n');
  assert.throws(() => read('review', 'scripts/added.sh'), { code: 'ENOENT' });
  assert.deepEqual((await mgr.getState()).pausedScripts.map((s) => s.id).sort(), [
    'team-test:docs/script/scripts/check.sh', 'team-test:review/script/scripts/added.sh',
  ]);
});

test('a plugin that fails keeps the previous files of its whole repository, and every instance shows why', async (t) => {
  const { mgr, clone, options, read } = await makeManager(t);
  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  const skills = [['review', 'skills/code-review/SKILL.md'], ['docs', 'skills/write-readme/SKILL.md']];
  const texts = () => skills.map(([plugin, rel]) => read(plugin, rel));
  const before = texts();
  for (const [plugin, rel] of skills) {
    fs.appendFileSync(path.join(clone, plugin, rel), '\nNEW\n');
  }
  const { generation } = await mgr.getState();

    const fails = async (message) => {
    await mgr.rebuildAndPublish();
    assert.deepEqual(texts(), before);
    const other = inProject(managerLib.createManager(options));
    for (const instance of [mgr, other]) {
      const state = await instance.getState();
      assert.equal(state.repositories[0].kind, 'error');
      assert.match(state.repositories[0].error, message);
    }
  };
  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  fs.readFileSync = (file, ...rest) => {
    if (file === path.join(clone, ...skills[1])) {
      throw new Error('EACCES: docs');
    }
    return readFileSync(file, ...rest);
  };
  await fails(/EACCES: docs\. Its last loaded version stays active/);
  assert.equal((await mgr.getState()).generation, generation, 'an error alone reloads nothing');
  fs.readFileSync = readFileSync;
  await mgr.rebuildAndPublish();
  assert.ok(texts().every((text) => text.includes('NEW')));
  assert.equal((await mgr.getState()).repositories[0].kind, 'ok');
});

test('an instance shows the later sync of another one', async (t) => {
  const { mgr, options, work, key } = await makeManager(t);
  const row = async (instance) => (await instance.getState()).repositories[0];
  const remote = path.join(path.dirname(work), 'team.git');
  fs.renameSync(remote, `${remote}.away`);
  await mgr.syncNow();
  assert.equal((await row(mgr)).kind, 'error');
  fs.renameSync(`${remote}.away`, remote);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const other = inProject(managerLib.createManager(options));
  await other.syncNow();
  assert.deepEqual(await row(mgr), await row(other));
  assert.equal((await row(mgr)).kind, 'ok');

  fs.writeFileSync(path.join(mgr.paths.stateDir, `${key}.json`), JSON.stringify({
    kind: 'conflict', files: ['a.md'], at: new Date(Date.now() + 1000).toISOString(),
  }));
  assert.equal((await row(mgr)).error, 'Sync conflict in a.md');
});

test('an always-applied rule reaches the model as written, is updated and goes away', async (t) => {
  const { root, push, mgr, options } = await makeManager(t, {
    'review/rules/always.mdc': '---\ndescription: Tone\nalwaysApply: true\n---\nAnswer in French.\n',
  });
  let hook = null;
  const handle = await openPlugin(
    { location: { directory: root }, session: { hook: async (name, fn) => { hook = name === 'context' ? fn : hook; } } },
    { ...options, managedDir: path.join(root, 'managed') },
  );
  t.after(() => handle.dispose());
  const injected = async () => {
    const input = { system: ['kept'] };
    await hook(input);
    assert.equal(input.system.shift(), 'kept');
    return input.system;
  };
  assert.deepEqual(await injected(), [{ type: 'text', text: 'Answer in French.' }]);
  push({ 'review/rules/always.mdc': '---\nalwaysApply: true\n---\nAnswer in Dutch.\n' });
  await mgr.syncNow();
  await handle.reload();
  assert.deepEqual(await injected(), [{ type: 'text', text: 'Answer in Dutch.' }]);
  push({ 'review/rules/always.mdc': '---\nalwaysApply: false\n---\nAnswer in Dutch.\n' });
  await mgr.syncNow();
  await handle.reload();
  assert.deepEqual(await injected(), []);
});

test('a reload that failed is tried again, by the instance itself and by the next change', async (t) => {
  const { root, mgr, clone, options } = await makeManager(t);
  let broken = false;
  const loads = { skill: 0, command: 0 };
  const editor = { add: () => {}, list: () => [] };
  const transforms = {};
  const part = (name) => ({
    list: async () => [],
    transform: async (fn) => {
      transforms[name] = fn;
      fn(editor);
    },
    reload: async () => {
      if (broken && name === 'command') {
        throw new Error('not now');
      }
      loads[name]++;
      transforms[name](editor);
    },
  });
  let handlers = null;
  const handle = await openPlugin(
    {
      location: { directory: root }, skill: part('skill'), command: part('command'),
      rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
    },
    { ...options, managedDir: path.join(root, 'managed') },
  );
  t.after(() => handle.dispose());
  const edit = () => fs.appendFileSync(path.join(clone, 'review/skills/code-review/SKILL.md'), '\nmore\n');
  edit();
  await mgr.rebuildAndPublish();
  broken = true;
  await assert.rejects(handle.reload(), /not now/);
  broken = false;
  assert.equal((await handle.reload()).reloaded, true);
  assert.equal((await handle.reload()).reloaded, false);
  assert.deepEqual(loads, { skill: 1, command: 1 }, 'the skills were taken the first time');

  broken = true;
  edit();
  await handlers.syncNow({}, {}); // reloads every instance: this one fails
  broken = false;
  edit();
  await handlers.syncNow({}, {});
  assert.equal(loads.command, 2, 'it is still reloaded');
});

test('setup waits for OpenCode to register everything, and fails with it', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const options = { configFile: path.join(root, 'c.json'), dataDir: path.join(root, 'data'), home: root, managedDir: path.join(root, 'managed') };
  const make = (failing) => {
    const done = [];
    const register = (name) => async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (name === failing) {
        throw new Error(`no ${name}`);
      }
      done.push(name);
    };
    return {
      done,
      ctx: {
        location: { directory: root },
        skill: { transform: register('skill') },
        command: { transform: register('command') },
        session: { hook: register('hook') },
      },
    };
  };
  const good = make('');
  (await openPlugin(good.ctx, options)).dispose();
  assert.deepEqual(good.done, ['skill', 'command', 'hook']);
  const instances = globalThis[Symbol.for('opencode.teamPlugins.instances')];
  const count = instances.size;
  for (const name of good.done) {
    await assert.rejects(openPlugin(make(name).ctx, options), new RegExp(`no ${name}`));
  }
  assert.equal(instances.size, count, 'a failed setup leaves no instance behind');
});


test('a publication that fails changes nothing for a session, and what it built is removed later', async (t) => {
  const { root, mgr, key, clone, read } = await makeManager(t, { [RULE]: ruleText(true, 'OLD') });
  writeFile(clone, RULE, ruleText(false, 'NEW'));
  const { writeResolved } = resolvedLib;
  t.after(() => {
    resolvedLib.writeResolved = writeResolved;
  });
  resolvedLib.writeResolved = async () => {
    throw new Error('disk full');
  };
  await assert.rejects(mgr.rebuildAndPublish(), /^Error: disk full$/);
  assert.deepEqual(rulesLoaded(mgr, root), ['OLD']);
  const count = () => fs.readdirSync(path.dirname(pluginDirOf(mgr, key, 'review'))).length;
  const built = count();
  resolvedLib.writeResolved = writeResolved;
  await mgr.rebuildAndPublish();
  assert.deepEqual(rulesLoaded(mgr, root), []);
  assert.match(read('review', 'rules/always.mdc'), /NEW/);
  assert.equal(built, 2);
  assert.equal(count(), 2, 'the current one and the one it replaced');
});

test('a sync by another project during a publication never mixes two versions', async (t) => {
  const { root, push, mgr, clone } = await makeManager(t, { [RULE]: ruleText(true, 'OLD') });
    const { recordFile } = pausing;
  const { writeResolved } = resolvedLib;
  t.after(() => {
    pausing.recordFile = recordFile;
    resolvedLib.writeResolved = writeResolved;
  });
  const pull = () => {
    git(['fetch', '-q', 'origin'], clone);
    git(['reset', '-q', '--hard', 'origin/main'], clone);
  };

  // after the catalog is read
  push({ [RULE]: ruleText(false, 'NEW') });
  pausing.recordFile = (...args) => {
    pausing.recordFile = recordFile;
    pull();
    return recordFile(...args);
  };
  await mgr.rebuildAndPublish();
  assert.equal(pausing.recordFile, recordFile, 'the pull ran');
  assert.deepEqual(rulesLoaded(mgr, root), []);

  // after the files are copied
  const skill = 'review/skills/code-review/SKILL.md';
  push({ [skill]: '---\nname: later-name\ndescription: d\n---\nlater\n' });
  fs.appendFileSync(path.join(clone, 'review/commands/review-pr.md'), '\nmore\n');
  resolvedLib.writeResolved = (...args) => {
    pull();
    return writeResolved(...args);
  };
  await mgr.rebuildAndPublish();
  resolvedLib.writeResolved = writeResolved;
  const published = () => resolvedLib.readResolved(mgr.paths.resolvedFile).items.find((i) => i.id.endsWith('/code-review')).openCodeName;
  assert.equal(published(), 'code-review');
  await mgr.rebuildAndPublish();
  assert.equal(published(), 'later-name');
});

test('the settings page ticks what the publication holds, in the same order', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const mgr = inProject(managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  }));
  // the order of the configuration, not of the names
  for (const name of ['zeta', 'alpha']) {
    const bare = cachedTestRepo(path.join(root, `${name}.git`), { name });
    const work = path.join(root, name);
    git(['clone', '-q', bare, work], root);
    writeFile(work, 'review/rules/always.mdc', '---\nalwaysApply: true\n---\nAlways\n');
    commitAs(work, 'Alice', 'alice@example.com', 'add a rule');
    git(['push', '-q', 'origin', 'main'], work);
    await mgr.addRepository({ url: bare });
  }
  const compare = async () => {
    const { plugins, pausedScripts } = await mgr.getState();
    assert.deepEqual(pausedScripts, []);
    const items = plugins.flatMap((p) => p.items);
    const published = resolvedLib.readResolved(mgr.paths.resolvedFile).items;
    const same = (list) => list.map(({ id, kind, name, openCodeName, description }) => ({ id, kind, name, openCodeName, description }));
    assert.deepEqual(same(items.filter((i) => i.selected)), same(published));
    assert.deepEqual(items.filter((i) => i.published), items.filter((i) => i.selected));
    return published.map((i) => i.id);
  };
  assert.deepEqual(await compare(), []);
  for (const id of ['alpha:review', 'zeta:docs', 'zeta:review']) {
    await mgr.toggleItem({ id, checked: true });
  }
  await mgr.toggleItem({ id: 'alpha:review/skills/code-review', checked: false });
  const ids = await compare();
  assert.deepEqual([...new Set(ids.map((id) => id.split('/')[0]))], ['zeta:docs', 'zeta:review', 'alpha:review']);
  assert.ok(ids.includes('zeta:review/skills/code-review') && !ids.includes('alpha:review/skills/code-review'));
});


test('an item isn\'t taken for that of another repository with the same name', async (t) => {
  const { root, options, key } = await makeManager(t);
  const other = cachedTestRepo(path.join(root, 'other.git')); // the same name and ids: hidden by the first
  const { fake, handlers, handle, item } = await openProject(t, path.join(root, 'project'), options);
  await handlers.addRepository({ url: other }, {});
  assert.deepEqual(await item('code-review'), [true, true, true]);
  const config = fs.readFileSync(options.configFile, 'utf8');

  // the second comes first in the file, and nothing is published since
  const parsed = JSON.parse(config);
  fs.writeFileSync(options.configFile, JSON.stringify({ ...parsed, repositories: parsed.repositories.toReversed() }));
  assert.deepEqual(await item('code-review'), [true, false, false]);
  fs.writeFileSync(options.configFile, config);

  // the first goes away, and OpenCode keeps its commands
  fake.failing = true;
  await handlers.removeRepository({ key }, {});
  assert.deepEqual(await item('code-review'), [true, true, true]);
  assert.deepEqual(await item('review-pr'), [true, true, false]);
  fake.failing = false;
  await handle.reload();
  assert.deepEqual(await item('review-pr'), [true, true, true]);
});

test('an item hidden by one that only a previous snapshot still holds says which', async (t) => {
  const { root, mgr, clone, options } = await makeManager(t);
  const other = cachedTestRepo(path.join(root, 'other.git'), { name: 'other' });
  await mgr.addRepository({ url: other });
  await mgr.toggleItem({ id: 'other:review', checked: true });
  const { handlers, handle } = await openProject(t, path.join(root, 'project'), options);
  const hidden = async () => {
    const plugin = (await handlers.getState({}, {})).plugins.find((p) => p.id === 'other:review');
    const { published, loaded, collision } = plugin.items.find((i) => i.name === 'review-pr');
    return [published, loaded, collision?.winner];
  };
  const winner = 'team-test:review/commands/review-pr.md';
  assert.deepEqual(await hidden(), [true, false, winner]);

  const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async () => {
    throw new Error('EACCES');
  };
  fs.rmSync(path.join(clone, 'review/commands/review-pr.md'));
  await mgr.rebuildAndPublish();
  await handle.reload();
  assert.ok(idsOf(mgr).includes(winner));
  assert.deepEqual(await hidden(), [true, false, winner]);

  snapshotsLib.prepareSnapshot = prepareSnapshot;
  await mgr.rebuildAndPublish();
  await handle.reload();
  assert.deepEqual(await hidden(), [true, true, undefined]);
});

test('a shared scripts/ helper is in the snapshot whichever skill is ticked', async (t) => {
  const { mgr, read } = await makeManager(t);
  for (const skill of ['code-review', 'security-check']) {
    const id = `team-test:review/skills/${skill}`;
    await mgr.toggleItem({ id, checked: false });
    assert.equal(read('review', 'scripts/check.sh'), 'echo 1\n', skill);
    await mgr.toggleItem({ id, checked: true });
  }
});

