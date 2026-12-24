'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const { readExistingClones, rememberRepoNames, nameAndMerge, selectionOf } = require('../lib/configured');
const { acquireLock, releaseLock } = require('../lib/lock');
const { listRepos } = require('../lib/repos');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');

const URL = 'https://example.com/org/team.git';

function setup(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const reposDir = path.join(root, 'repos');
  const clone = (key, origin) => {
    fs.mkdirSync(path.join(reposDir, key), { recursive: true });
    if (origin !== undefined) {
      writeFile(reposDir, `${key}/.git/config`, origin && `[remote "origin"]\n\turl = ${origin}\n`);
    }
  };
  const list = (more) => listRepos({
    repositories: [{ url: URL, branch: '' }], localRepositories: [], pluginsRoot: root, storage: root,
    existingClones: readExistingClones(reposDir), ...more,
  });
  return { root, reposDir, clone, list };
}

test('a clone without a readable origin leaves its place to another one of the same repository, and is used alone', (t) => {
  const { reposDir, clone, list } = setup(t);
  assert.deepEqual(readExistingClones(reposDir), []);
  const [{ key: usual }] = list();
  clone(usual); // no .git yet
  clone('dup-1', URL);
  clone('x.tmp-12-34', URL);
  assert.deepEqual(readExistingClones(reposDir), []);
  assert.equal(list()[0].key, usual, 'alone, its usual folder name is enough');
  clone('another', URL);
  clone('broken', '');
  assert.deepEqual(readExistingClones(reposDir), [{ key: 'another', origin: URL }]);
  assert.equal(list()[0].key, 'another');
});

test('a rename is remembered, and still followed while another window holds the file', async (t) => {
  const { root } = setup(t);
  const file = path.join(root, 'storage', 'repo-names.json');
  const lines = [];
  const remember = (name) => rememberRepoNames({
    file, named: [{ key: 'k', kind: 'managed', name, duplicateOf: null, hiddenBy: null }], readable: () => true, log: (l) => lines.push(l),
  });
  assert.deepEqual(await remember('old'), { k: [] });
  assert.deepEqual(await remember('new'), { k: ['old'] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { k: { name: 'new', former: ['old'] } });
  assert.match(lines.join('\n'), /repository old is now named new/);

  const before = fs.readFileSync(file, 'utf8');
  assert.ok(acquireLock(`${file}.lock`));
  assert.deepEqual(await remember('newer'), { k: ['old', 'new'] });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.match(lines.join('\n'), /another window holds its lock/);
  releaseLock(`${file}.lock`);

  fs.writeFileSync(file, `\ufeff${before}`);
  assert.deepEqual(await remember('newer'), { k: ['old', 'new'] }, 'a file saved with a BOM');
});

test('nameAndMerge names the repositories, leaves out those replaced, and keeps former names', async (t) => {
  const { root, list } = setup(t);
  const local = path.join(root, 'mine');
  makePlugin(local, 'p', { name: 'p', skills: ['a'] });
  const descs = list({ localRepositories: [local] });
  const own = { ...readCatalog(local), name: 'team' };
  const catalogs = new Map([[descs[0].key, own], [descs[1].key, { ...own, plugins: [] }]]);
  const { descs: named, active, merged } = await nameAndMerge({
    list: descs, catalogs, remember: async (all) => {
      assert.deepEqual(all.map((d) => d.name), ['team', 'team']);
      return { [descs[0].key]: ['before'], [descs[1].key]: [] };
    },
  });
  assert.equal(named[1].hiddenBy.reason, 'local');
  assert.deepEqual(active.map((d) => d.key), [descs[0].key]);
  assert.deepEqual(named[0].formerNames, ['before']);
  assert.equal('formerNames' in named[1], false);
  assert.deepEqual(merged.plugins.map((p) => p.name), ['team:p']);
  const { user } = selectionOf({ catalog: merged, user: { enabled: ['before:p'], excluded: ['p/skills/a'] } });
  assert.deepEqual(user, { enabled: ['team:p'], excluded: ['team:p/skills/a'] });
});

test('selectionOf applies the overrides of a project when it is given some', async (t) => {
  const { root, list } = setup(t);
  makePlugin(root, 'p', { name: 'p', skills: ['a', 'b'] });
  const descs = list();
  const { merged: catalog } = await nameAndMerge({
    list: descs, catalogs: new Map([[descs[0].key, readCatalog(root)]]), remember: async () => ({}),
  });
  const user = { enabled: ['p'], excluded: [] };
  const included = (r) => [...r.eff.get('team:p').included].sort();
  const plain = selectionOf({ catalog, user });
  assert.equal(plain.project, undefined);
  assert.deepEqual(included(plain), ['team:p/skills/a', 'team:p/skills/b']);
  const own = selectionOf({ catalog, user, project: { enabled: [], excluded: ['p/skills/b'] } });
  assert.deepEqual(own.project, { enabled: [], disabled: ['team:p/skills/b'] });
  assert.deepEqual(included(own), ['team:p/skills/a']);
});
