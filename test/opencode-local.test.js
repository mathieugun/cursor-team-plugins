'use strict';

// Local clones in OpenCode (request 78): the user's own folders, read where they are and never touched, and what goes with
// them: the storage rule, the update interval and a checkout held by another process.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const pausing = require('../lib/pausing');
const sync = require('../lib/sync');
const managerLib = require('../opencode/manager');
const resolvedLib = require('../opencode/resolved');
const opencodePlugin = require('../opencode/index');
const { makeTestRepo } = require('../scripts/make-test-repo');
const { tmpDir, rmDir, writeFile, git, commitAll, IDENTITY } = require('./helpers');

const SKILL = 'review/skills/code-review/SKILL.md';
const RULE = 'review/rules/always.mdc';
const ruleText = (always, body) => `---\ndescription: Tone\nalwaysApply: ${always}\n---\n${body}\n`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A temporary folder, the options of a manager in it, and `clone(name, marketplace)`: a clone of the user's.
function makeBase(t, { dataDir } = {}) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const options = { configFile: path.join(root, 'team-plugins.json'), dataDir: dataDir?.(root) ?? path.join(root, 'data'), home: path.join(root, 'home') };
  const remote = (name) => {
    const bare = path.join(root, `${name || 'team'}.git`);
    if (!fs.existsSync(bare)) {
      makeTestRepo(bare, name ? { name } : {});
    }
    return bare.split(path.sep).join('/');
  };
  const clone = (folder = 'mine', marketplace) => {
    const dir = path.join(root, folder);
    git(['clone', '-q', remote(marketplace), dir], root);
    return dir;
  };
  const write = (config) => fs.writeFileSync(options.configFile, JSON.stringify(config));
  const read = () => JSON.parse(fs.readFileSync(options.configFile, 'utf8'));
  const push = (changed, marketplace) => {
    const work = path.join(root, `work-${marketplace || 'team'}`);
    if (!fs.existsSync(work)) {
      git(['clone', '-q', remote(marketplace), work], root);
    }
    git(['pull', '-q', 'origin', 'main'], work);
    for (const [rel, text] of Object.entries(changed)) {
      writeFile(work, rel, text);
    }
    commitAll(work, 'change');
    git(['push', '-q', 'origin', 'main'], work);
  };
  const manager = () => managerLib.createManager(options);
  const load = (projectDir = path.join(root, 'project')) => resolvedLib.loadActiveFromResolved({
    resolvedFile: path.join(options.dataDir, 'resolved.json'), projectDir, home: options.home, env: {},
    managedDir: path.join(root, 'managed'),
  });
  return { root, options, remote, clone, write, read, push, manager, load };
}

const publishedIds = (mgr) => resolvedLib.readResolved(mgr.paths.resolvedFile).items.map((i) => i.id);
const skillOf = (loaded, name) => loaded.active.skills.find((s) => s.name === name);
const rows = async (mgr) => (await mgr.getState()).repositories;

// Every file of a folder with its content, and what each symbolic link says.
function filesOf(dir, rel = '') {
  const out = {};
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      out[name] = `-> ${fs.readlinkSync(path.join(dir, name))}`;
    } else if (entry.isDirectory()) {
      Object.assign(out, filesOf(dir, name));
    } else {
      out[name] = fs.readFileSync(path.join(dir, name)).toString('base64');
    }
  }
  return out;
}

const gitState = (dir) => [
  git(['status', '--porcelain', '--untracked-files=all'], dir),
  git(['rev-parse', 'HEAD'], dir),
  git(['for-each-ref'], dir),
  git(['stash', 'list'], dir),
];

// The work that a clone of the user's may hold: not pushed, not committed, not tracked, stashed.
function dirty(dir) {
  writeFile(dir, 'review/commands/unpushed.md', 'Unpushed\n');
  commitAll(dir, 'not pushed');
  writeFile(dir, 'review/commands/stashed.md', 'Stashed\n');
  git(['add', '-A'], dir);
  git([...IDENTITY, 'stash', '-q'], dir);
  fs.appendFileSync(path.join(dir, SKILL), '\nNot committed\n');
  writeFile(dir, 'review/notes.txt', 'Not tracked\n');
}

// The files and the Git state of a folder, to compare later: the git commands come first, as `status` may write the index.
function keep(dir) {
  const state = gitState(dir);
  const files = filesOf(dir);
  return (what) => {
    assert.deepEqual(filesOf(dir), files, `${what}: files`);
    assert.deepEqual(gitState(dir), state, `${what}: git state`);
    Object.assign(files, filesOf(dir));
  };
}

test('a local clone alone is read where it is, ticked, edited and removed', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  const mgr = manager();
  const { key } = await mgr.addLocalRepository({ path: mine });
  let [row] = await rows(mgr);
  assert.deepEqual(
    [row.key, row.local, row.path, row.kind, row.text, row.url, row.pluginCount, row.error],
    [key, true, mine, 'local', 'local clone', undefined, 2, ''],
  );
  assert.equal((await mgr.getState()).syncMs, 0, 'no managed repository to sync');

  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const manifest = resolvedLib.readResolved(mgr.paths.resolvedFile);
  assert.deepEqual(manifest.items, [], 'nothing of it is listed or copied');
  assert.deepEqual(manifest.local.map((e) => [e.repoKey, e.repoName, e.dir]), [[key, 'team-test', mine]]);
  assert.equal(path.resolve(skillOf(load(), 'code-review').file), path.join(mine, SKILL));
  let state = await mgr.getState();
  assert.ok(state.plugins[0].items.every((i) => !i.selected || i.published));

  // an edit is read by the next session, with no publication
  fs.appendFileSync(path.join(mine, SKILL), '\nEdited here\n');
  assert.match(skillOf(load(), 'code-review').body, /Edited here$/);
  // and a tick there moves the generation
  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  assert.equal(resolvedLib.readResolved(mgr.paths.resolvedFile).generation, manifest.generation + 1);

  await mgr.removeRepository({ key });
  assert.deepEqual(await rows(mgr), []);
  assert.deepEqual(load().active.skills, []);
  assert.ok(fs.existsSync(path.join(mine, SKILL)), 'the folder stays');
});

test('a local clone replaces a managed repository of the same name, until it is removed', async (t) => {
  const { remote, clone, manager, load } = makeBase(t);
  const mgr = manager();
  const managed = (await mgr.addRepository({ url: remote() })).key;
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const mine = clone();
  fs.appendFileSync(path.join(mine, SKILL), '\nMine\n');
  const { key } = await mgr.addLocalRepository({ path: mine });
  assert.deepEqual((await rows(mgr)).map((r) => [r.key, r.kind, r.text]), [
    [key, 'local', 'local clone'], [managed, 'hidden', 'replaced by your local clone'],
  ]);
  assert.deepEqual(publishedIds(mgr), []);
  assert.match(skillOf(load(), 'code-review').body, /Mine$/);

  await mgr.removeRepository({ key });
  assert.ok(publishedIds(mgr).includes('team-test:review/skills/code-review'));
  assert.doesNotMatch(skillOf(load(), 'code-review').body, /Mine$/);
});

test('a missing folder and a relative path are rows with an error, and the other repositories load', async (t) => {
  const { root, remote, write, read, manager, load } = makeBase(t);
  const gone = path.join(root, 'gone');
  write({ repositories: [remote('other')], localRepositories: ['relative/clone', gone], enabled: ['other:review'] });
  const mgr = manager();
  await mgr.syncNow();
  const [relative, missing, managed] = await rows(mgr);
  assert.deepEqual([relative.local, relative.kind, relative.error], [true, 'error', 'relative/clone is not an absolute path']);
  assert.deepEqual([missing.kind, missing.error, missing.missing], ['error', `${gone} is not there`, true]);
  assert.equal(managed.kind, 'ok');
  assert.ok(skillOf(load(), 'code-review'));
  assert.deepEqual(load().failed, []);
  assert.deepEqual(read().localRepositories, ['relative/clone', gone], 'they stay in the file');
});

test('a local clone that goes away is one failed repository, and comes back by itself', async (t) => {
  const { root, clone, manager, load } = makeBase(t);
  const mine = clone();
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  fs.renameSync(mine, path.join(root, 'away'));
  await mgr.rebuildAndPublish();
  const { failed } = load();
  assert.deepEqual(failed.map((f) => [f.repoName, f.message]), [['team-test', `${mine} is not there`]]);
  fs.renameSync(path.join(root, 'away'), mine);
  assert.ok(skillOf(load(), 'code-review'));
});

test('a script changed in a local clone is not paused, and no record is written for it', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  writeFile(mine, 'review/scripts/check.sh', 'echo 1\n');
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  writeFile(mine, 'review/scripts/check.sh', 'echo 2\n');
  writeFile(mine, 'review/scripts/added.sh', 'echo new\n');
  await mgr.rebuildAndPublish();
  assert.deepEqual((await mgr.getState()).pausedScripts, []);
  assert.ok(skillOf(load(), 'code-review'));
  assert.ok(!fs.existsSync(path.dirname(pausing.recordFile(mgr.paths.root, 'any'))));
});

test('a skill renamed in a local clone, with no publication since, does not fail the clone', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  await mgr.toggleItem({ id: 'team-test:docs/skills/write-readme', checked: true });
  fs.renameSync(path.join(mine, 'review/skills/code-review'), path.join(mine, 'review/skills/renamed'));
  fs.renameSync(path.join(mine, 'docs/skills/write-readme'), path.join(mine, 'docs/skills/other'));
  const { active, failed } = load();
  assert.deepEqual(failed, []);
  assert.ok(active.skills.some((s) => s.file.includes(`${path.sep}renamed${path.sep}`)), 'a whole plugin brings the new one');
  assert.ok(!active.skills.some((s) => s.file.includes(`${path.sep}other${path.sep}`)), 'an item ticked alone does not');
});

test('Remove and every sync leave the work in a local clone exactly as it was', async (t) => {
  const { remote, clone, push, write, read, manager } = makeBase(t);
  const mine = clone();
  dirty(mine);
  push({ 'review/commands/theirs.md': 'Theirs\n' }); // the local clone is behind too
  write({ repositories: [remote('other')], updateIntervalMinutes: 5 });
  const mgr = manager();
  const { key } = await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const same = keep(mine);
  for (const [what, input] of [
    ['startup', { startup: true }], ['timed', { timed: true }], ['asked', {}], ['asked for it alone', { repoKeys: [key] }],
  ]) {
    push({ 'review/commands/more.md': what }, 'other'); // the managed repository has something to sync
    const { results } = await mgr.syncNow(input);
    assert.ok(results.every((r) => r.key !== key), what);
    same(what);
  }
  await mgr.getState();
  same('the state');
  await mgr.removeRepository({ key });
  same('Remove');
  assert.deepEqual(read().localRepositories, []);
});

// Where a clone of the user's must never be: in the folders where the plugin keeps its own files.
const INSIDE = [
  ['under repos/, with the origin of a managed repository and an old index.lock', (data) => path.join(data, 'repos', 'mine'), true],
  ['under repos/, with the name of a temporary clone', (data) => path.join(data, 'repos', 'team-1234.tmp-1-1')],
  ['at snapshots/mine', (data) => path.join(data, 'snapshots', 'mine')],
  ['at snapshots/<key>/<id>', (data, key) => path.join(data, 'snapshots', key, 'abcdef')],
  ['in incoming/, older than an hour', (data) => path.join(data, 'incoming', 'old')],
  ['through a link from outside', (data) => path.join(data, 'snapshots', 'linked'), false, true],
];

async function cloneInStorage(t, { place, lock, linked, dataDir }) {
  const { root, remote, push, write, read, manager, load } = makeBase(t, { dataDir });
  const mgr = manager();
  const { key } = await mgr.addRepository({ url: remote() });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const loaded = () => load().active.skills.map((s) => [s.name, s.body]);
  const before = loaded();
  assert.ok(before.length > 0);

  const folder = place(mgr.paths.root, key);
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  git(['clone', '-q', remote(), folder], root);
  dirty(folder);
  if (lock) {
    writeFile(folder, '.git/index.lock', '');
    fs.utimesSync(path.join(folder, '.git', 'index.lock'), new Date(0), new Date(0));
  }
  fs.utimesSync(folder, new Date(0), new Date(0));
  const configured = linked ? path.join(root, 'outside-link') : folder;
  if (linked) {
    fs.symlinkSync(folder, configured, 'junction');
  }
  push({ 'review/commands/later.md': 'Later\n' });
  const config = read();
  write({ ...config, localRepositories: [configured], updateIntervalMinutes: 5 });
  const same = keep(folder);
  const records = () => filesOf(path.join(mgr.paths.root, 'accepted'));
  const recorded = records();

  const check = async (what) => {
    const state = await mgr.getState();
    assert.ok(state.configError, `${what}: refused`);
    for (const input of [{ startup: true }, { timed: true }, {}, { repoKeys: [key] }]) {
      assert.ok((await mgr.syncNow(input)).configError);
    }
    const refused = (err) => err.code === 'config_invalid';
    await assert.rejects(mgr.toggleItem({ id: 'team-test:docs', checked: true }), refused);
    await assert.rejects(mgr.addRepository({ url: remote('other') }), refused);
    await assert.rejects(mgr.setUpdateInterval({ minutes: 60 }), refused);
    await assert.rejects(mgr.removeRepository({ key }), refused);
    await assert.rejects(mgr.acceptPaused({ ids: ['x'] }), refused);
    assert.equal((await mgr.rebuildAndPublish()).ok, false);
    same(what);
    assert.deepEqual(records(), recorded, `${what}: no record`);
    assert.deepEqual(loaded(), before, `${what}: the loaded plugins stay`);
    return state.configError.message;
  };
  assert.match(await check('configured'), /inside the folder where this plugin keeps its own files/);
  write({ ...config, localRepositories: [] });
  assert.match(await check('its line removed'), /was a local clone, inside the folder/);

  const moved = path.join(root, 'moved');
  fs.renameSync(folder, moved);
  write({ ...config, localRepositories: [moved] });
  assert.equal((await mgr.getState()).configError, null);
  assert.equal((await mgr.syncNow()).configError, null, 'syncs start again by themselves');
  assert.ok((await rows(mgr)).some((r) => r.local && r.kind === 'local'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(mgr.paths.root, 'user-folders.json'), 'utf8')).folders, []);
}

for (const [what, place, lock, linked] of INSIDE) {
  test(`a local clone ${what} is never touched`, (t) => cloneInStorage(t, { place, lock, linked }));
}

test('the storage folder itself can be a link, and a clone inside it is still never touched', (t) => cloneInStorage(t, {
  place: (data) => path.join(data, 'snapshots', 'mine'),
  dataDir: (root) => {
    fs.mkdirSync(path.join(root, 'real-data'));
    fs.symlinkSync(path.join(root, 'real-data'), path.join(root, 'data-link'), 'junction');
    return path.join(root, 'data-link');
  },
}));

test('a clone configured in the storage while a publication waits to be written loses nothing', async (t) => {
  const { remote, write, read, manager } = makeBase(t);
  const mgr = manager();
  await mgr.addRepository({ url: remote() });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const folder = path.join(mgr.paths.snapshotsDir, 'mine', 'work');
  writeFile(folder, 'file.txt', 'mine\n');
  const { writeResolved } = resolvedLib;
  t.after(() => {
    resolvedLib.writeResolved = writeResolved;
  });
  resolvedLib.writeResolved = (...args) => {
    write({ ...read(), localRepositories: [path.join(mgr.paths.snapshotsDir, 'mine')] });
    return writeResolved(...args);
  };
  await mgr.rebuildAndPublish();
  assert.equal(fs.readFileSync(path.join(folder, 'file.txt'), 'utf8'), 'mine\n');
});

test('a published clone path that leads into the storage since then is not loaded', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const moved = path.join(mgr.paths.reposDir, 'moved');
  fs.mkdirSync(mgr.paths.reposDir, { recursive: true });
  fs.renameSync(mine, moved);
  fs.symlinkSync(moved, mine, 'junction');
  const { active, failed } = load();
  assert.deepEqual(active.skills, []);
  assert.match(failed[0].message, /inside the folder where this plugin keeps its own files/);
  assert.match((await mgr.getState()).configError.message, /inside the folder/);
});

test('a damaged list of the user\'s folders blocks everything, and says so', async (t) => {
  const { clone, manager } = makeBase(t);
  const mgr = manager();
  await mgr.addLocalRepository({ path: clone() });
  writeFile(mgr.paths.root, 'user-folders.json', '{');
  assert.match((await mgr.getState()).configError.message, /user-folders\.json is damaged/);
  await assert.rejects(mgr.toggleItem({ id: 'team-test:review', checked: true }), { code: 'config_invalid' });
});

test('what addLocalRepository and setUpdateInterval refuse and keep', async (t) => {
  const { root, clone, read, manager, remote } = makeBase(t);
  const mine = clone();
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  const refused = async (folder, message) => {
    await assert.rejects(async () => mgr.addLocalRepository({ path: folder }), (err) => err.code === 'validation' && message.test(err.message));
  };
  await refused('relative', /absolute/);
  await refused(path.join(root, 'nothing'), /not a folder/);
  await refused(path.join(mine, SKILL), /not a folder/);
  await refused(mine, /already configured/);
  await refused(`${mine}${path.sep}`, /already configured/);
  fs.mkdirSync(path.join(mgr.paths.root, 'inside'), { recursive: true });
  await refused(path.join(mgr.paths.root, 'inside'), /inside the folder/);
  assert.deepEqual(read().localRepositories, [mine]);

  await mgr.addRepository({ url: remote('other') });
  for (const [minutes, kept] of [[1, 5], [99999999, 10080], [30, 30], [0, 0]]) {
    await mgr.setUpdateInterval({ minutes });
    assert.equal(read().updateIntervalMinutes, kept);
    const state = await mgr.getState();
    assert.deepEqual([state.updateIntervalMinutes, state.syncMs, state.checkMs], [kept, kept * 60000, 300000]);
  }
  await assert.rejects(async () => mgr.setUpdateInterval({ minutes: -1 }), { code: 'validation' });
});

test('a timed sync with the interval off does nothing', async (t) => {
  const { remote, push, write, read, manager } = makeBase(t);
  const mgr = manager();
  await mgr.addRepository({ url: remote() });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  write({ ...read(), updateIntervalMinutes: 0 });
  push({ 'review/commands/later.md': 'Later\n' });
  assert.deepEqual((await mgr.syncNow({ timed: true })).results, []);
  assert.ok(!publishedIds(mgr).some((id) => id.endsWith('later.md')));
  await mgr.syncNow();
  assert.ok(publishedIds(mgr).some((id) => id.endsWith('later.md')));
});

test('a clone with a link fails as a whole, keeps its ticks and still replaces the managed repository', async (t) => {
  const { remote, clone, manager, load } = makeBase(t);
  const mgr = manager();
  await mgr.addRepository({ url: remote() });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const mine = clone();
  fs.symlinkSync(path.join(mine, 'docs'), path.join(mine, 'review', 'linked'), 'junction');
  await mgr.addLocalRepository({ path: mine });
  const [local, managed] = await rows(mgr);
  assert.equal(local.kind, 'error');
  assert.match(local.error, /review\/linked is a symbolic link/);
  assert.equal(managed.kind, 'hidden');
  const { active, failed } = load();
  assert.deepEqual([active.skills, active.commands, publishedIds(mgr)], [[], [], []]);
  assert.match(failed[0].message, /review\/linked/);
  assert.deepEqual(resolvedLib.readResolved(mgr.paths.resolvedFile).local[0].enabled, ['team-test:review']);
});

test('a Python environment and a folder that cannot be read do not stop a clone', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  writeFile(mine, 'review/venv/pyvenv.cfg', 'home = /usr/bin');
  fs.symlinkSync(path.join(mine, 'docs'), path.join(mine, 'review', 'venv', 'bin'), 'junction');
  const locked = path.join(mine, 'review', 'data');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o000);
  try {
    const mgr = manager();
    await mgr.addLocalRepository({ path: mine });
    await mgr.toggleItem({ id: 'team-test:review', checked: true });
    assert.equal((await rows(mgr))[0].kind, 'local');
    const { active, failed } = load();
    assert.deepEqual(failed, []);
    assert.ok(active.skills.length > 0);
  } finally {
    fs.chmodSync(locked, 0o755); // before the folder is removed
  }
});

test('a linked skill in a Python environment is refused, not read', async (t) => {
  const { root, clone, manager, load } = makeBase(t);
  const mine = clone();
  const skill = path.join(mine, SKILL);
  const outside = path.join(root, 'outside.md');
  fs.renameSync(skill, outside);
  try {
    fs.symlinkSync(outside, skill, 'file');
  } catch (err) {
    if (err.code !== 'EPERM') {
      throw err;
    }
    t.skip('file symlinks need privileges');
    return;
  }
  writeFile(path.dirname(skill), 'pyvenv.cfg', 'home = /usr/bin');
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const { active, failed } = load();
  assert.deepEqual(active.skills, []);
  assert.match(failed[0].message, /SKILL\.md is a symbolic link/);
});

test('a skill in a folder named venv stops a clone until the folder is renamed', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  const folder = path.dirname(path.join(mine, SKILL));
  const venv = path.join(path.dirname(folder), 'venv');
  fs.renameSync(folder, venv);
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const { active, failed } = load();
  assert.deepEqual(active.skills, []);
  assert.match(failed[0].message, /skills\/venv\/SKILL\.md: a skill's folder can't be named venv/);
  fs.renameSync(venv, folder);
  assert.deepEqual(load().failed, []);
  assert.ok(load().active.skills.length > 0);
});

test('what an item is and what it says come from one read of its file', async (t) => {
  const { clone, manager, load } = makeBase(t);
  const mine = clone();
  const file = writeFile(mine, RULE, ruleText(true, 'Always this'));
  const mgr = manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  let reads = 0;
  fs.readFileSync = (target, ...rest) => {
    const text = readFileSync(target, ...rest);
    if (path.resolve(String(target)) === path.resolve(file) && ++reads === 1) {
      fs.writeFileSync(file, ruleText(false, 'Manual now')); // right after it was read
    }
    return text;
  };
  const { active } = load();
  assert.equal(reads, 1);
  assert.deepEqual(active.rules.map((r) => r.body), ['Always this']);
});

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
      transform: async () => {},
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
