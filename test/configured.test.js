'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const { readExistingClones, rememberRepoNames, nameAndMerge, selectionOf, selectionOfAll, selectionWith } = require('../lib/configured');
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
    repositories: [{ url: URL, branch: '' }], localRepositories: [], pluginsRoot: root, storage: root, ...more,
  });
  return { root, reposDir, clone, list };
}

test('readExistingClones lists the clones whose origin can be read', (t) => {
  const { reposDir, clone } = setup(t);
  assert.deepEqual(readExistingClones(reposDir), []);
  clone('unfinished'); // no .git yet
  clone('dup-1', URL);
  clone('x.tmp-12-34', URL);
  clone('broken', '');
  assert.deepEqual(readExistingClones(reposDir), []);
  clone('team-2+pin', URL);
  clone('team-1', URL);
  assert.deepEqual(readExistingClones(reposDir), [{ key: 'team-1', origin: URL }, { key: 'team-2+pin', origin: URL }]);
});

test('a rename is remembered, and still followed while another window holds the file', async (t) => {
  const { root } = setup(t);
  const file = path.join(root, 'storage', 'repo-names.json');
  const lines = [];
  const remember = (name, preview = false) => rememberRepoNames({
    file, preview, named: [{ key: 'k', kind: 'managed', name, duplicateOf: null, hiddenBy: null }], readable: () => true, log: (l) => lines.push(l),
  });
  assert.deepEqual(await remember('old'), { k: [] });
  assert.deepEqual(await remember('new'), { k: ['old'] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { k: { name: 'new', former: ['old'] } });
  assert.match(lines.join('\n'), /repository old is now named new/);

  const before = fs.readFileSync(file, 'utf8');
  assert.deepEqual(await remember('preview', true), { k: ['old', 'new'] });
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'a preview only follows names in memory');
  assert.doesNotMatch(lines.join('\n'), /now named preview/);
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
  const { user } = selectionOf({ catalog: merged, user: { enabled: ['before:p'], excluded: ['before:p/skills/a'] } });
  assert.deepEqual(user, { enabled: ['team:p'], excluded: ['team:p/skills/a'] });
});

test('selectionOf applies the overrides of a project when it is given some', async (t) => {
  const { root, list } = setup(t);
  makePlugin(root, 'p', { name: 'p', skills: ['a', 'b'] });
  const descs = list();
  const { merged: catalog } = await nameAndMerge({
    list: descs, catalogs: new Map([[descs[0].key, readCatalog(root)]]), remember: async () => ({}),
  });
  const user = { enabled: ['team:p'], excluded: [] };
  const included = (r) => [...r.eff.get('team:p').included].sort();
  const plain = selectionOf({ catalog, user });
  assert.equal(plain.project, undefined);
  assert.deepEqual(included(plain), ['team:p/skills/a', 'team:p/skills/b']);
  const own = selectionOf({ catalog, user, project: { enabled: [], excluded: ['team:p/skills/b'] } });
  assert.deepEqual(own.project, { enabled: [], disabled: ['team:p/skills/b'] });
  assert.deepEqual(included(own), ['team:p/skills/a']);
});

test('two old names of one item, one added and one excluded, show it once, as excluded', () => {
  const plugin = { name: 'team:new', children: [{ id: 'team:new/skills/a' }] };
  const catalog = {
    plugins: [plugin], renamed: new Map([['team:old', 'team:new'], ['team:older', 'team:new']]), aliases: new Map(),
  };
  const project = { enabled: ['team:old/skills/a'], excluded: ['team:older/skills/a'] };
  const r = selectionOf({ catalog, user: { enabled: ['team:new'], excluded: [] }, project });
  assert.deepEqual(r.project, { enabled: [], disabled: ['team:new/skills/a'] });
  assert.equal(r.eff.get('team:new').active, false);
});

test('selectionWith gives what would be ticked with another catalog for one repository, the others as they are', (t) => {
  const { root } = setup(t);
  const folder = (dir, plugins) => {
    for (const name of plugins) {
      makePlugin(path.join(root, dir), name, { name, skills: ['a'] });
    }
    return readCatalog(path.join(root, dir));
  };
  const entry = (key, name, plugins) => ({ desc: { key, name, kind: 'managed' }, catalog: folder(key, plugins) });
  const entries = [entry('r1', 'team', ['p']), entry('r2', 'other', ['q'])];
  const catalog = { ...folder('incoming', ['moved']), renamed: { p: 'moved' } };
  const user = { enabled: ['team:p', 'other:q'], excluded: [] };
  const { merged, eff } = selectionWith({ entries, key: 'r1', catalog, user });
  assert.deepEqual(merged.plugins.map((p) => p.name), ['team:moved', 'other:q']);
  assert.deepEqual([...eff].map(([name, one]) => [name, one.active]), [['team:moved', true], ['other:q', true]]);
  const project = { enabled: [], excluded: ['team:p'] };
  assert.equal(selectionWith({ entries, key: 'r1', catalog, user, project }).eff.get('team:moved').active, false);
});

test('selectionOfAll gives what at least one project has on', (t) => {
  const { root } = setup(t);
  makePlugin(root, 'p', { name: 'p', skills: ['a', 'b', 'c'], extra: { 'hooks/hooks.json': '{"version":1,"hooks":{"stop":[{"command":"x"}]}}' } });
  makePlugin(root, 'q', { name: 'q', skills: ['a'] });
  const catalog = readCatalog(root);
  const none = { enabled: [], excluded: [] };
  const all = (...setups) => selectionOfAll({ catalog, setups });
  const eff = all(
    { preset: { enabled: ['p'], excluded: ['p/hooks', 'p/skills/b'] }, project: none },
    { preset: none, project: { enabled: ['p/skills/b'], excluded: ['p/skills/a'] } },
  );
  assert.deepEqual([...eff.get('p').included].sort(), ['p/skills/a', 'p/skills/b', 'p/skills/c']);
  assert.equal(eff.get('q').active, false);
  const withHooks = all({ preset: { enabled: ['p'], excluded: ['p/hooks'] }, project: none }, { preset: { enabled: ['p'], excluded: [] }, project: none });
  assert.deepEqual([withHooks.get('p').included.has('p/hooks'), withHooks.get('p').hooksDisabled], [true, false]);
});
