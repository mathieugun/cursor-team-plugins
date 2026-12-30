'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const pathsLib = require('../opencode/paths');
const configLib = require('../opencode/config');
const { tmpDir, rmDir } = require('./helpers');
const { linkFile } = require('./opencode-helpers');
const { caseInsensitive } = require('../lib/fsUtil');

test('XDG path resolution and environment overrides', () => {
  const home = path.join('/fake', 'home');
  assert.equal(
    pathsLib.configFile({ env: {}, home }),
    path.join(home, '.config', 'opencode', 'team-plugins.json'),
  );
  assert.equal(
    pathsLib.dataDir({ env: {}, home }),
    path.join(home, '.local', 'share', 'opencode', 'team-plugins'),
  );
  assert.equal(
    pathsLib.configFile({ env: { XDG_CONFIG_HOME: '/custom/cfg' }, home }),
    path.join('/custom/cfg', 'opencode', 'team-plugins.json'),
  );
  assert.equal(
    pathsLib.dataDir({ env: { XDG_DATA_HOME: '/custom/data' }, home }),
    path.join('/custom/data', 'opencode', 'team-plugins'),
  );
  assert.equal(
    pathsLib.configFile({ env: { OPENCODE_TEAM_PLUGINS_CONFIG: '/override/cfg.json' }, home }),
    path.resolve('/override/cfg.json'),
  );
  assert.equal(
    pathsLib.dataDir({ env: { OPENCODE_TEAM_PLUGINS_DATA: '/override/data' }, home }),
    path.resolve('/override/data'),
  );

  const sp = pathsLib.storagePaths('/base/data');
  assert.equal(sp.resolvedFile, path.join(path.resolve('/base/data'), 'resolved.json'));
  assert.equal(sp.reposDir, path.join(path.resolve('/base/data'), 'repos'));
  assert.equal(sp.snapshotsDir, path.join(path.resolve('/base/data'), 'snapshots'));
  assert.equal(sp.repoNamesFile, path.join(path.resolve('/base/data'), 'repo-names.json'));
});

test('readConfig returns default on missing file and handles BOM', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'team-plugins.json');

  const missing = configLib.readConfig(file);
  assert.equal(missing.ok, true);
  assert.equal(missing.missing, true);
  assert.deepEqual(missing.config, configLib.defaultConfig());

  const content = '\ufeff' + JSON.stringify({
    repositories: ['  https://example.com/team.git  ', { url: 'git@example.com:org/b.git', branch: 'dev' }],
    updateIntervalMinutes: 30,
  });
  fs.writeFileSync(file, content, 'utf8');

  const loaded = configLib.readConfig(file);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.missing, false);
  assert.equal(loaded.config.updateIntervalMinutes, 30);
  assert.deepEqual(loaded.config.repositories, [
    'https://example.com/team.git',
    { url: 'git@example.com:org/b.git', branch: 'dev' },
  ]);
  assert.equal(loaded.parsedRepositories.length, 2);
  assert.equal(loaded.parsedRepositories[1].branch, 'dev');
});

test('invalid JSON returns ok:false and updateConfig refuses to overwrite it', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'team-plugins.json');
  const badJson = '{ repositories: broken';
  fs.writeFileSync(file, badJson, 'utf8');

  const res = configLib.readConfig(file);
  assert.equal(res.ok, false);
  assert.equal(res.config, null);
  assert.equal(res.file, file);
  assert.ok(res.error);

  await assert.rejects(
    () => configLib.updateConfig(file, (cfg) => ({ ...cfg, updateIntervalMinutes: 5 })),
    (err) => err instanceof configLib.ConfigInvalidError && err.code === 'config_invalid',
  );
  assert.equal(fs.readFileSync(file, 'utf8'), badJson);

  fs.writeFileSync(file, '["not-an-object"]', 'utf8');
  const resArr = configLib.readConfig(file);
  assert.equal(resArr.ok, false);
  assert.match(resArr.error, /object/i);
});

test('an invalid JSON error tells the place and quotes nothing of the file', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'team-plugins.json');
  const end = ' (the end of the file)';
  const cases = [
    ['', `line 1, column 1${end}`],
    ['{"r": SECRET}', 'line 1, column 7'],
    ['{\n  "repositories": [https://u:SECRET@host/r.git]\n}', 'line 2, column 20'],
    ['{"a": "https://u:SECRET@host" "b"}', 'line 1, column 31'],
    ['{"a": "SECRET\n"}', 'line 1, column 7'],
    ['\ufeff{"a": [1, -2.5e3, true, null,], "b": 1}', 'line 1, column 30'],
    ['{"a": {}, "b": [], }', 'line 1, column 20'],
    ['{"a": 1, // SECRET\n"b": 2}', 'line 1, column 10'],
    ['{"a": [1}', 'line 1, column 9'],
    ['{"a" 1}', 'line 1, column 6'],
    ['{"a": "\\x"}', 'line 1, column 7'],
    ['{"a": 1} {', 'line 1, column 10'],
    ['{"a": [\n', `line 2, column 1${end}`],
  ];
  for (const [text, place] of cases) {
    fs.writeFileSync(file, text);
    assert.equal(configLib.readConfig(file).error, `Invalid JSON at ${place}`, text);
  }
});

test('concurrent updateConfig calls under lock preserve all updates', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'team-plugins.json');

  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      configLib.updateConfig(file, (cfg) => ({
        ...cfg,
        localRepositories: [...cfg.localRepositories, `/repo/plugin-${i}`],
      })),
    ),
  );

  const final = configLib.readConfig(file);
  assert.equal(final.ok, true);
  assert.equal(final.config.localRepositories.length, 10);
  for (let i = 0; i < 10; i++) {
    assert.ok(final.config.localRepositories.includes(`/repo/plugin-${i}`));
  }
});

test('placeInStorage: a folder in the storage, as written or through a link, and the storage itself', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const root = path.join(dir, 'data');
  fs.mkdirSync(path.join(root, 'repos'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data-other'));
  const place = (folder) => configLib.placeInStorage(folder, root);
  assert.equal(place(root), '');
  assert.equal(place(path.join(root, 'repos', 'a')), 'repos/a', 'also one that is not there yet');
  assert.equal(place(dir), null);
  assert.equal(place(path.join(dir, 'data-other')), null);
  fs.symlinkSync(path.join(root, 'repos'), path.join(dir, 'link'), 'junction');
  assert.equal(place(path.join(dir, 'link', 'a')), 'repos/a');
});

test('openConfig refuses a local clone in the storage until the folder is gone, and writes nothing otherwise', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const paths = pathsLib.storagePaths(path.join(dir, 'data'));
  const file = path.join(dir, 'team-plugins.json');
  const store = configLib.openConfig({ file, paths });
  const write = (localRepositories) => fs.writeFileSync(file, JSON.stringify({ localRepositories }));
  write([path.join(dir, 'mine'), 'relative']);
  assert.equal(store.read().ok, true);
  assert.equal(fs.existsSync(paths.root), false, 'nothing written');

  const inside = path.join(paths.root, 'snapshots', 'mine');
  fs.mkdirSync(inside, { recursive: true });
  write([inside]);
  assert.equal(store.read().ok, false);
  assert.equal(store.read().config, null);
  write([]);
  assert.match(store.read().error, /was a local clone/);
  fs.rmSync(inside, { recursive: true });
  assert.equal(store.read().ok, true);

  write([paths.reposDir]); // the plugin's own folder is nobody's clone: taking the line out is enough
  assert.equal(store.read().ok, false);
  write([]);
  assert.equal(store.read().ok, true);
});

test('openConfig compares the folders of the storage as it compares names', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  if (!caseInsensitive(dir)) {
    t.skip('this folder tells names apart by their case');
    return;
  }
  const paths = pathsLib.storagePaths(path.join(dir, 'data'));
  const file = path.join(dir, 'team-plugins.json');
  const store = configLib.openConfig({ file, paths });
  const write = (localRepositories) => fs.writeFileSync(file, JSON.stringify({ localRepositories }));
  fs.mkdirSync(paths.reposDir, { recursive: true });
  write([path.join(paths.root, 'Repos')]); // the plugin's own folder under another case
  assert.equal(store.read().ok, false);
  write([]);
  assert.equal(store.read().ok, true);
  assert.equal(fs.existsSync(paths.userFoldersFile), false, 'nothing noted');

  const inside = path.join(paths.root, 'snapshots', 'mine');
  fs.mkdirSync(inside, { recursive: true });
  write([inside]);
  store.read();
  write([path.join(paths.root, 'snapshots', 'Mine')]);
  store.read();
  assert.equal(JSON.parse(fs.readFileSync(paths.userFoldersFile, 'utf8')).folders.length, 1);
});

test('a setting of a wrong type is refused with its place, never its value, and the file is left as it is', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'team-plugins.json');
  const url = 'https://h.invalid/r.git';
  const cases = [
    [{ localRepositories: { SECRET: true } }, '"localRepositories" must be a list'],
    [{ repositories: null }, '"repositories" must be a list'],
    [{ repositories: 'https://u:SECRET@h.invalid/r' }, '"repositories" must be a list'],
    [{ localRepositories: '/SECRET' }, '"localRepositories" must be a list'],
    [{ localRepositories: ['/a', 5] }, 'localRepositories[1] must be the path'],
    [{ localRepositories: ['  '] }, 'localRepositories[0] must be the path'],
    [{ localRepositories: ['/a', { url: 'SECRET' }] }, 'localRepositories[1] must be the path'],
    [{ repositories: [url, null] }, 'repositories[1] must be a Git URL'],
    [{ repositories: [[url]] }, 'repositories[0] must be a Git URL'],
    [{ repositories: [''] }, 'repositories[0] must be a Git URL'],
    [{ repositories: [{ URL: 'SECRET' }] }, 'repositories[0] must be a Git URL'],
    [{ repositories: [{ url: 5 }] }, 'repositories[0] must be a Git URL'],
    [{ repositories: [url, { url, branch: ['SECRET'] }] }, 'repositories[1].branch must be'],
    [{ repositories: [{ url, branch: null }] }, 'repositories[0].branch must be'],
    [{ repositories: [url, ' https://u:SECRET@h.invalid/r '] }, 'repositories[1] has a user name or a password'],
    [{ repositories: [{ url: 'https://SECRET@h.invalid/r', branch: 'x' }] }, 'repositories[0] has a user name or a password'],
    [{ localRepositories: ['https://u:SECRET@h.invalid/r'] }, 'localRepositories[0] has a user name or a password'],
    ...['"30"', 'null', '-1', '1e999', 'true', '[]'].map((v) => [`{"updateIntervalMinutes": ${v}}`, '"updateIntervalMinutes" must be a number']),
  ];
  for (const [settings, start] of cases) {
    const text = typeof settings === 'string' ? settings : JSON.stringify(settings);
    fs.writeFileSync(file, text);
    const res = configLib.readConfig(file);
    assert.deepEqual([res.ok, res.config], [false, null], text);
    assert.ok(res.error.startsWith(start), `${text}: ${res.error}`);
    assert.ok(!res.error.includes('SECRET'), res.error);
    await assert.rejects(configLib.updateConfig(file, (cfg) => cfg), (err) => err.code === 'config_invalid' && !err.message.includes('SECRET'));
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('omitted settings have their defaults, and a save keeps the other keys and their order', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'team-plugins.json');
  fs.writeFileSync(file, '{}');
  assert.deepEqual(configLib.readConfig(file).config, configLib.defaultConfig());

  // the limits of the interval are applied where it is used
  for (const updateIntervalMinutes of [0, 0.5, 1, 20000]) {
    fs.writeFileSync(file, JSON.stringify({ updateIntervalMinutes, localRepositories: [' /a ', '/a', '/b'] }));
    const { config } = configLib.readConfig(file);
    assert.deepEqual([config.updateIntervalMinutes, config.localRepositories], [updateIntervalMinutes, ['/a', '/b']]);
  }

  const written = {
    $schema: 'x', excluded: ['a:c', ' a:c'], repositories: [{ note: 1, url: '/srv/a@b.git', branch: 'dev' }, { url: 'git@h:o/r.git', branch: ' ' }, '/srv/a@b.git'],
    mine: { a: [1] }, updateIntervalMinutes: 0, enabled: ['a:b'], localRepositories: ['relative'],
  };
  fs.writeFileSync(file, JSON.stringify(written));
  await configLib.updateConfig(file, (cfg) => ({ ...cfg, updateIntervalMinutes: 5 }));
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  written.repositories[1] = { url: 'git@h:o/r.git' }; // a blank branch is none
  // `enabled` and `excluded` are no settings: they are kept as written, as any unknown key
  assert.deepEqual(saved, { ...written, updateIntervalMinutes: 5 });
  assert.deepEqual(Object.keys(saved), Object.keys(written));
});

test('a save through symbolic links writes their target, under one lock, and the links stay', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  fs.mkdirSync(path.join(dir, 'dotfiles'));
  fs.mkdirSync(path.join(dir, 'config'));
  const target = path.join(dir, 'dotfiles', 'mine.json');
  const link = path.join(dir, 'config', 'team-plugins.json');
  const second = path.join(dir, 'config', 'second.json');
  fs.writeFileSync(target, '{"updateIntervalMinutes": 30}');
  if (!linkFile(t, path.join('..', 'dotfiles', 'mine.json'), link)) {
    return;
  }
  linkFile(t, link, second); // a link to a link
  let holding = 0;
  await Promise.all([link, second, target, link, second, target].map((file, i) => configLib.updateConfig(file, async (cfg) => {
    assert.equal(++holding, 1, 'one at a time');
    assert.deepEqual(fs.readdirSync(path.join(dir, 'config')).sort(), ['second.json', 'team-plugins.json']);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    holding--;
    return { ...cfg, localRepositories: [...cfg.localRepositories, `/r/${i}`] };
  })));
  for (const file of [link, second]) {
    assert.ok(fs.lstatSync(file).isSymbolicLink());
  }
  const saved = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.deepEqual([saved.updateIntervalMinutes, [...saved.localRepositories].sort()], [30, [0, 1, 2, 3, 4, 5].map((i) => `/r/${i}`)]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'dotfiles')), ['mine.json']);

  // the link leads elsewhere by the time of the write: neither file gets the other's settings
  const other = path.join(dir, 'dotfiles', 'other.json');
  fs.writeFileSync(other, '{}');
  const before = fs.readFileSync(target, 'utf8');
  await assert.rejects(configLib.updateConfig(link, (cfg) => {
    fs.rmSync(link);
    fs.symlinkSync(other, link);
    return cfg;
  }), { code: 'busy' });
  assert.deepEqual([fs.readFileSync(target, 'utf8'), fs.readFileSync(other, 'utf8')], [before, '{}']);

  // the same while it waits for the lock: the change isn't even started
  const lock = `${other}.lock`;
  fs.writeFileSync(lock, 'held');
  const waiting = configLib.updateConfig(link, () => assert.fail('started'));
  fs.rmSync(link);
  fs.symlinkSync(target, link);
  fs.rmSync(lock);
  await assert.rejects(waiting, { code: 'busy' });

  // an ordinary file that becomes a link to nothing
  await assert.rejects(configLib.updateConfig(other, (cfg) => {
    fs.rmSync(other);
    fs.symlinkSync('gone.json', other);
    return cfg;
  }));
  assert.ok(fs.lstatSync(other).isSymbolicLink());
  assert.equal(fs.existsSync(path.join(dir, 'dotfiles', 'gone.json')), false);
});

test('a symbolic link to nothing is an invalid configuration, and a save makes no file', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'team-plugins.json');
  if (!linkFile(t, 'gone.json', file)) {
    return;
  }
  const res = configLib.readConfig(file);
  assert.deepEqual([res.ok, res.config], [false, null]);
  assert.match(res.error, /symbolic link/);
  await assert.rejects(configLib.updateConfig(file, (cfg) => cfg), { code: 'config_invalid' });
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.deepEqual(fs.readdirSync(dir), ['team-plugins.json']);
});

test('a linked folder: its file is used, a missing one means the defaults, but not when the folder is gone', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const real = path.join(dir, 'real');
  const file = path.join(dir, 'config', 'team-plugins.json');
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(dir, 'config'), 'junction');
  assert.equal(configLib.readConfig(file).missing, true);
  await configLib.updateConfig(file, (cfg) => ({ ...cfg, updateIntervalMinutes: 30 }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(real, 'team-plugins.json'), 'utf8')).updateIntervalMinutes, 30);
  fs.renameSync(real, `${real}.moved`);
  assert.equal(configLib.readConfig(file).ok, false);
  assert.match(configLib.readConfig(file).error, /symbolic link/);
  await assert.rejects(configLib.updateConfig(file, (cfg) => cfg), { code: 'config_invalid' });

  // the link can be higher up, as `.config`
  const below = path.join(dir, 'config', 'opencode', 'team-plugins.json');
  assert.match(configLib.readConfig(below).error, /symbolic link/);
  await assert.rejects(configLib.updateConfig(below, (cfg) => cfg), { code: 'config_invalid' });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['config', 'real.moved']);
});
