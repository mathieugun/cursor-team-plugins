'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const pathsLib = require('../opencode/paths');
const configLib = require('../opencode/config');
const { tmpDir, rmDir } = require('./helpers');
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
    enabled: ['repo:a', 'repo:a', '  repo:b  '],
    excluded: [],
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
  assert.deepEqual(loaded.config.enabled, ['repo:a', 'repo:b']);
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
    () => configLib.updateConfig(file, (cfg) => ({ ...cfg, enabled: ['x'] })),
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
        enabled: [...cfg.enabled, `repo:plugin-${i}`],
      })),
    ),
  );

  const final = configLib.readConfig(file);
  assert.equal(final.ok, true);
  assert.equal(final.config.enabled.length, 10);
  for (let i = 0; i < 10; i++) {
    assert.ok(final.config.enabled.includes(`repo:plugin-${i}`));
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
