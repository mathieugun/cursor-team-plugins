'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const {
  repoUrlError,
  normalizeUrl,
  baseName,
  repoName,
  originUrl,
  parseRepositories,
  parseLocalRepositories,
  parseProjectRepositories,
  migratedSettings,
  listRepos,
  assignNames,
  mergeCatalogs,
  normalizeIds,
  followRenames,
  rememberNames,
  repoOfId,
  missingRepos,
  unlocatedRepos,
  projectRepoEntry,
  withProjectRepo,
  withoutProjectRepo,
  withProjectBranch,
  projectBranchOf,
  followsDefault,
  withBranch,
} = require('../lib/repos');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');

// one configured repository, with the paths and platform the clone-key tests share
const listOne = (url, opts = {}) =>
  listRepos({
    repositories: [{ url, branch: '' }],
    localRepositories: [],
    pluginsRoot: '/p',
    storage: '/s',
    platform: 'linux',
    ...opts,
  })[0];

test('repoUrlError refuses an empty text, a leading - and a local path that is not absolute', () => {
  const relative = 'Give the absolute path of a local repository.';
  assert.equal(repoUrlError('  '), 'Enter a Git URL');
  assert.equal(repoUrlError('-uhttps://h/x.git'), "A Git URL can't start with -");
  for (const p of ['~/repos/team', '~', 'repos/team', './team', '../team', 'team.git']) {
    assert.equal(repoUrlError(p, 'linux'), relative, p);
    assert.equal(repoUrlError(p, 'win32'), relative, p);
  }
  assert.equal(repoUrlError('C:\\repos\\team', 'linux'), relative);
  for (const ok of [
    'https://h/o/x.git',
    'https://tok@h/o/x.git',
    'git@h:o/x.git',
    'h.example:o/x.git',
    'ssh://git@h/o/x.git',
    'file:///srv/x.git',
    'ext::ssh host x',
    ' /srv/repos/team.git ',
  ]) {
    assert.equal(repoUrlError(ok, 'linux'), '', ok);
  }
  for (const ok of ['C:\\repos\\team', 'D:/repos/team.git', '\\\\server\\share\\team.git', 'https://h/o/x.git']) {
    assert.equal(repoUrlError(ok, 'win32'), '', ok);
  }
});

test('repoUrlError accepts SCP destinations and requires a complete Windows local root', () => {
  const scp = [
    'git.example.com:/srv/team.git', 'git@git.example.com:/srv/team.git', 'git@h:/srv/team.git',
    '[::1]:/srv/team.git', 'git@[::1]:/srv/team.git', '[::1]:team.git',
  ];
  for (const platform of ['linux', 'win32']) {
    for (const url of scp) {
      assert.equal(repoUrlError(url, platform), '', url);
    }
  }
  for (const local of ['D:team.git', '\\repos\\team.git', '/repos/team.git', '\\\\server', '//server/', 'h:relative']) {
    assert.equal(repoUrlError(local, 'win32'), 'Give the absolute path of a local repository.', local);
  }
  for (const local of ['h:/srv/team.git', 'C:\\', 'C://repos/team.git', '\\\\server\\share', '//server/share']) {
    assert.equal(repoUrlError(local, 'win32'), '', local);
  }
  assert.equal(repoUrlError('h:/srv/team.git', 'linux'), '');
});

test('normalizeUrl', () => {
  assert.equal(normalizeUrl('https://github.com/org/plugins.git'), 'github.com/org/plugins');
  assert.equal(normalizeUrl('git@github.com:org/plugins.git'), 'github.com/org/plugins');
  assert.equal(normalizeUrl('ssh://git@GitHub.com:22/org/plugins/'), 'github.com/org/plugins');
  assert.equal(normalizeUrl('https://user:tok@github.com/org/plugins'), 'github.com/org/plugins');
  assert.equal(normalizeUrl('https://host/Org/Repo.GIT'), 'host/Org/Repo');
  assert.equal(normalizeUrl('C:\\Repos\\Team.git', 'win32'), 'file:c:/repos/team.git');
  assert.equal(normalizeUrl('file:///C:/Repos/x', 'win32'), 'file:c:/repos/x');
  assert.equal(normalizeUrl('/srv/git/team.git', 'linux'), 'file:/srv/git/team.git');
  assert.equal(normalizeUrl('  weird  '), 'weird');
});

test('one-letter SCP hosts share the SSH identity on POSIX and use drive paths on Windows', () => {
  const bare = 'H:/srv/team.git';
  const ssh = 'git@h:/srv/team.git';
  assert.equal(normalizeUrl(bare, 'linux'), 'h/srv/team');
  assert.equal(normalizeUrl(bare, 'darwin'), normalizeUrl(ssh, 'darwin'));
  assert.equal(normalizeUrl(bare, 'win32'), 'file:h:/srv/team.git');
  assert.equal(normalizeUrl('file:///H:/srv/team.git', 'win32'), 'file:h:/srv/team.git');
  assert.equal(normalizeUrl('file:///H:/srv/team.git', 'linux'), `file:${path.posix.resolve(bare)}`);

  const [first, second, third] = listRepos({
    repositories: [bare, ssh, 'ssh://h/srv/team.git'].map((url) => ({ url })),
    pluginsRoot: '/p',
    storage: '/s',
    platform: 'linux',
  });
  assert.equal(second.duplicateOf, first.key);
  assert.equal(third.duplicateOf, first.key);
});

test('normalizeUrl and listRepos agree for equivalent bracketed IPv6 URLs', () => {
  const equivalent = [
    'ssh://[::1]:22/r.git', 'ssh://[::1]/r.git', '[::1]:/r.git', 'git@[::1]:r.git',
    'ssh://git:pw@[::1]:22//r.GIT/', 'ext::ssh:/git@[::1]:22/r.git', 'https::https://u:pw@[::1]/r.git',
  ];
  const key = listOne(equivalent[0]).key;
  for (const url of equivalent) {
    assert.equal(normalizeUrl(url), '[::1]/r', url);
    assert.equal(listOne(url).key, key, url);
  }
  assert.equal(normalizeUrl('user@[FD00::A]:/Org/R.git'), '[fd00::a]/Org/R');
  assert.equal(normalizeUrl('ssh://[FD00::A]:2200/Org/R.git'), '[fd00::a]/Org/R');
  for (const url of ['ssh://[::2]:22/r.git', 'git@[::1]:/R.git', '[::1]:/org/r.git']) {
    assert.notEqual(listOne(url).key, key, url);
  }
});

test('baseName', () => {
  assert.equal(baseName('https://h/org/plugins.git'), 'plugins');
  assert.equal(baseName('git@h:plugins.git'), 'plugins');
  assert.equal(baseName('C:\\a\\team\\'), 'team');
  assert.equal(baseName(''), 'repo');
  // a URL without a path: the name is the host, never the credentials
  assert.equal(baseName('https://user:secret@host.test'), 'host.test');
  assert.equal(baseName('https://user:secret@host.test/'), 'host.test');
  assert.equal(baseName('https::https://user:secret@host.test'), 'host.test');
});

test('repoName', () => {
  assert.equal(repoName(' my team/plugins: x '), 'my-team-plugins-x');
  assert.equal(repoName(''), '');
});

test('originUrl', () => {
  const clone = [
    '[core]',
    '\trepositoryformatversion = 0',
    '[remote "origin"]',
    '\turl = https://github.com/mathieugun/team-plugins-test.git',
    '\tfetch = +refs/heads/*:refs/remotes/origin/*',
    '',
  ].join('\n');
  assert.equal(originUrl(clone), 'https://github.com/mathieugun/team-plugins-test.git');
  // git doubles the backslashes of a Windows path
  assert.equal(originUrl('[remote "origin"]\n\turl = C:\\\\Users\\\\me\\\\b a.git\n'), 'C:\\Users\\me\\b a.git');
  assert.equal(originUrl('[remote "upstream"]\n\turl = https://h/x.git\n[branch "main"]\n\tremote = origin\n'), '');
  assert.equal(originUrl('[remote "origin"]\n\tfetch = x\n[remote "other"]\n\turl = u\n'), '');
  assert.equal(originUrl(undefined), '');
  assert.equal(originUrl('[remote "origin"]\n\turl = "a\\"b"\n'), 'a"b');
});

test('parseRepositories', () => {
  assert.deepEqual(parseRepositories(['  u1 ', { url: 'u2', branch: ' dev ' }, { branch: 'x' }, 3, '']), [
    { url: 'u1', branch: '' },
    { url: 'u2', branch: 'dev' },
  ]);
  assert.deepEqual(parseRepositories('x'), []);
  assert.deepEqual(parseLocalRepositories([' D:/a ', '', 3, 'b']), ['D:/a', 'b']);
  assert.deepEqual(parseLocalRepositories('x'), []);
});

test('parseProjectRepositories', () => {
  assert.deepEqual(parseProjectRepositories([{ name: ' a ', url: 'u' }, 'v', {}]), [
    { name: 'a', url: 'u', branch: '' },
    { name: '', url: 'v', branch: '' },
  ]);
});

test('migratedSettings', () => {
  assert.deepEqual(migratedSettings({ repoUrl: ' u ', branch: 'main', repositories: undefined }), {
    repositories: [{ url: 'u', branch: 'main' }],
  });
  assert.deepEqual(migratedSettings({ repoUrl: 'u', branch: '' }), { repositories: [{ url: 'u' }] });
  assert.deepEqual(migratedSettings({ repoUrl: 'u', repositories: [] }), {});
  assert.deepEqual(migratedSettings({ localRepoPath: 'D:/c', localRepositories: undefined }), {
    localRepositories: ['D:/c'],
  });
  assert.deepEqual(migratedSettings({ localRepoPath: 'D:/c', localRepositories: ['x'] }), {});
  assert.deepEqual(migratedSettings({}), {});
});

const WIN = { platform: 'win32', pluginsRoot: 'C:\\s\\.cursor\\plugins', storage: 'C:\\s' };
const REPOSITORIES = [
  { url: 'https://h/org/a.git', branch: '' },
  { url: 'git@h:org/b.git', branch: 'dev' },
  { url: 'git@h:org/a', branch: '' },
];

test('listRepos', () => {
  const list = listRepos({ ...WIN, repositories: REPOSITORIES, localRepositories: ['D:\\src\\a'] });
  assert.deepEqual(list.map((d) => d.kind), ['local', 'managed', 'managed', 'managed']);
  const [local, first, second, third] = list;
  assert.match(local.key, /^local-a-[0-9a-f]{8}$/);
  assert.equal(local.dir, 'D:\\src\\a');
  assert.equal(local.url, '');
  assert.match(first.key, /^a-[0-9a-f]{8}$/);
  assert.equal(first.dir, `C:\\s\\.cursor\\plugins\\repos\\${first.key}`);
  assert.equal(first.lockFile, `C:\\s\\locks\\${first.key}.lock`);
  assert.equal(first.stateFile, `C:\\s\\state\\${first.key}.json`);
  assert.equal(first.url, 'https://h/org/a.git');
  assert.equal(second.branch, 'dev');
  assert.equal(first.duplicateOf, null);
  assert.equal(third.duplicateOf, first.key);
  assert.equal(third.key, 'dup-3');

  const legacy = listRepos({ ...WIN, repositories: REPOSITORIES, localRepositories: [], legacyOrigin: 'https://H/org/a' });
  assert.equal(legacy[0].key, 'repo');
  assert.equal(legacy[0].dir, 'C:\\s\\.cursor\\plugins\\repo');
  assert.equal(legacy[2].key, 'dup-2');
  // another origin: no legacy clone
  const other = listRepos({ ...WIN, repositories: REPOSITORIES, localRepositories: [], legacyOrigin: 'https://h/org/zzz' });
  assert.ok(other.every((d) => d.key !== 'repo'));
  // a URL without a path: the key, the clone's folder and the state file never hold its credentials
  const [bare] = listRepos({ ...WIN, repositories: [{ url: 'https://user:secret@host.test', branch: '' }], localRepositories: [] });
  assert.match(bare.key, /^host\.test-[0-9a-f]{8}$/);
  for (const p of [bare.dir, bare.lockFile, bare.stateFile]) {
    assert.ok(!p.includes('secret'), p);
  }
  assert.equal(bare.url, 'https://user:secret@host.test');
});

test('listRepos: the drafts folder comes first', () => {
  const drafts = 'C:\\s\\.cursor\\plugins\\drafts';
  const list = listRepos({ ...WIN, drafts, repositories: REPOSITORIES, localRepositories: ['D:\\src\\a'] });
  assert.deepEqual(list.map((d) => d.kind), ['drafts', 'local', 'managed', 'managed', 'managed']);
  const [d, local, first] = list;
  assert.equal(d.key, 'drafts');
  assert.equal(d.dir, drafts);
  assert.equal(d.source, drafts);
  assert.equal(d.url, '');
  assert.equal(d.branch, '');
  assert.equal(d.lockFile, 'C:\\s\\locks\\drafts.lock');
  assert.equal(d.stateFile, 'C:\\s\\state\\drafts.json');
  assert.equal(d.duplicateOf, null);
  // the rest of the list is unchanged
  assert.deepEqual(list.slice(1), listRepos({ ...WIN, repositories: REPOSITORIES, localRepositories: ['D:\\src\\a'] }));
  assert.match(local.key, /^local-a-[0-9a-f]{8}$/);
  assert.equal(first.duplicateOf, null);
  assert.equal(assignNames(list, new Map())[0].name, 'drafts');
  // no drafts: no descriptor
  assert.ok(listRepos({ ...WIN, drafts: '', repositories: REPOSITORIES }).every((x) => x.kind !== 'drafts'));
  // a local clone of the drafts folder is a duplicate of it
  const twice = listRepos({ ...WIN, drafts, repositories: [], localRepositories: [drafts] });
  assert.equal(twice[1].duplicateOf, 'drafts');
});

test('assignNames', () => {
  const list = listRepos({
    ...WIN,
    repositories: [
      { url: 'https://h/org/a.git', branch: '' },
      { url: 'https://h/org/b.git', branch: '' },
      { url: 'https://h/org/c.git', branch: '' },
      { url: 'https://h/org/a', branch: '' },
    ],
    localRepositories: ['D:\\src\\a'],
  });
  const [local, a, b, c, dup] = list;
  const named = assignNames(list, new Map([[local.key, 'team'], [a.key, 'team'], [b.key, 'x'], [c.key, 'x']]));
  assert.deepEqual(named.map((d) => d.name), ['team', 'team', 'x', 'x', '']);
  assert.equal(named[0].hiddenBy, null);
  assert.equal(named[1].hiddenBy.reason, 'local');
  assert.equal(named[1].hiddenBy.key, local.key);
  assert.equal(named[2].hiddenBy, null);
  assert.equal(named[3].hiddenBy.reason, 'name');
  assert.equal(named[3].hiddenBy.source, 'https://h/org/b.git');
  assert.equal(dup.duplicateOf, a.key);
  assert.equal(named[4].hiddenBy, null);

  // no marketplace name: the last part of the URL
  const unnamed = assignNames(list, new Map());
  assert.equal(unnamed[0].name, 'a');
  assert.equal(unnamed[1].hiddenBy.reason, 'local');
  assert.equal(unnamed[2].name, 'b');
});

function makeRepo(t, setup) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  setup(root);
  return root;
}

const market = (root, plugins) =>
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: plugins.map(([name, source]) => ({ name, source })) }));

function merged(t) {
  const one = makeRepo(t, (root) => {
    market(root, [['review', './review'], ['docs', './docs']]);
    makePlugin(root, 'review', { skills: ['s'] });
    makePlugin(root, 'docs', { skills: ['w'] });
  });
  const two = makeRepo(t, (root) => {
    makePlugin(root, 'review', { skills: ['s'] });
  });
  return mergeCatalogs([
    { desc: { name: 'one', key: 'k1' }, catalog: readCatalog(one) },
    { desc: { name: 'two', key: 'k2' }, catalog: readCatalog(two) },
  ]);
}

test('mergeCatalogs prefixes names and ids, and renames a taken folder', (t) => {
  const { plugins, warnings } = merged(t);
  assert.deepEqual(warnings, []);
  assert.deepEqual(plugins.map((p) => p.name), ['one:review', 'one:docs', 'two:review']);
  assert.deepEqual(plugins.map((p) => p.pluginName), ['review', 'docs', 'review']);
  assert.deepEqual(plugins.map((p) => p.repo), ['one', 'one', 'two']);
  assert.deepEqual(plugins.map((p) => p.repoKey), ['k1', 'k1', 'k2']);
  assert.deepEqual(plugins.map((p) => p.folder), [undefined, undefined, 'review-two']);
  assert.ok(!('folder' in plugins[0]));
  assert.deepEqual(plugins[0].children.map((c) => c.id), ['one:review/skills/s']);
  assert.deepEqual(plugins[2].children.map((c) => c.id), ['two:review/skills/s']);
  assert.equal(path.basename(plugins[2].dir), 'review');
});

test('mergeCatalogs marks managed plugins, including pinned clones and colliding folders', (t) => {
  const root = makeRepo(t, (dir) => makePlugin(dir, 'review', { skills: ['check'] }));
  const localCatalog = readCatalog(root);
  const { plugins } = mergeCatalogs([
    { desc: { name: 'local', kind: 'local', key: 'local' }, catalog: localCatalog },
    { desc: { name: 'drafts', kind: 'drafts', key: 'drafts' }, catalog: localCatalog },
    { desc: { name: 'team', kind: 'managed', key: 'team+123', projectBranch: 'feature' }, catalog: localCatalog },
  ]);
  assert.deepEqual(plugins.map(({ managed, folder, projectBranch }) => [managed, folder, projectBranch]), [
    [undefined, undefined, undefined],
    [undefined, 'review-drafts', undefined],
    [true, 'review-team', 'feature'],
  ]);
});

test('mergeCatalogs renames folders taken inside one repository', (t) => {
  const root = makeRepo(t, (r) => {
    market(r, [['ra', 'a/review'], ['rb', 'b/review'], ['rc', 'c/review']]);
    makePlugin(r, 'a/review', { name: 'ra' });
    makePlugin(r, 'b/review', { name: 'rb' });
    makePlugin(r, 'c/review', { name: 'rc' });
  });
  const { plugins } = mergeCatalogs([{ desc: { name: 'one', key: 'k1' }, catalog: readCatalog(root) }]);
  assert.deepEqual(plugins.map((p) => p.name), ['one:ra', 'one:rb', 'one:rc']);
  assert.deepEqual(plugins.map((p) => p.folder), [undefined, 'review-one', 'review-one-2']);
});

test('mergeCatalogs compares folder names ignoring case, and prefixes the warnings', (t) => {
  const one = makeRepo(t, (r) => {
    makePlugin(r, 'Review', {});
    writeFile(r, '.cursor-plugin/marketplace.json', '{');
  });
  const two = makeRepo(t, (r) => makePlugin(r, 'review', {}));
  const { plugins, warnings } = mergeCatalogs([
    { desc: { name: 'one', key: 'k1' }, catalog: readCatalog(one) },
    { desc: { name: 'two', key: 'k2' }, catalog: readCatalog(two) },
  ]);
  assert.deepEqual(plugins.map((p) => p.folder), [undefined, 'review-two']);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].startsWith('one: marketplace.json:'), warnings[0]);
});

test('normalizeIds', (t) => {
  const catalog = merged(t);
  assert.deepEqual(normalizeIds(catalog, ['review', 'docs/skills/w', 'two:review', 'nope']), [
    'nope',
    'one:docs/skills/w',
    'one:review',
    'two:review',
  ]);
  assert.deepEqual(normalizeIds(catalog, ['review', 'one:review', 7, 'review']), ['one:review']);
  assert.deepEqual(normalizeIds(catalog, undefined), []);
});

test('repoOfId', () => {
  assert.equal(repoOfId('one:review/skills/s'), 'one');
  assert.equal(repoOfId('review'), '');
});

const FOLLOWED = [{ name: 'team-a', kind: 'managed', duplicateOf: null, normalized: 'h/org/a' }];

test('missingRepos', () => {
  const missing = missingRepos(
    [
      { name: '', url: 'git@h:org/a.git' },
      { name: 'team-a', url: 'https://other/x' },
      { name: 'b', url: 'https://h/org/b' },
      { name: 'b2', url: 'https://h/org/b.git' },
    ],
    FOLLOWED,
  );
  assert.equal(missing.length, 1);
  assert.equal(missing[0].url, 'https://h/org/b');
  assert.equal(missing[0].name, 'b');
  assert.equal(missing[0].normalized, 'h/org/b');
});

test('missingRepos leaves out a named entry that only pins a branch', () => {
  const entries = [
    { name: 'pinned', url: 'https://h/org/p', branch: 'stable' },
    { name: 'used', url: 'https://h/org/u', branch: 'beta' },
    { name: '', url: 'https://h/org/nameless', branch: 'stable' },
    { name: 'plain', url: 'https://h/org/plain' },
  ];
  const urls = (projectIds) => missingRepos(entries, FOLLOWED, projectIds).map((e) => e.url);
  // no plugin of `pinned` is enabled: nothing to offer; a nameless entry and an entry without branch stay as before
  assert.deepEqual(urls(['used:x']), ['https://h/org/u', 'https://h/org/nameless', 'https://h/org/plain']);
  // without the ids (older callers): every entry, as before
  assert.equal(urls(undefined).length, 4);
});

test('projectBranchOf', () => {
  const list = [
    'https://h/org/plain.git',
    { name: 'team', url: 'git@h:org/team.git', branch: 'stable' },
    { name: 'other', url: 'https://h/org/other.git', branch: 'beta' },
  ];
  // by normalised URL, by name, and '' when nothing pins it
  assert.equal(projectBranchOf(list, { name: 'x', url: 'https://h/org/team' }), 'stable');
  assert.equal(projectBranchOf(list, { name: 'other', url: 'https://h/org/renamed.git' }), 'beta');
  assert.equal(projectBranchOf(list, { name: 'plain', url: 'https://h/org/plain.git' }), '');
  assert.equal(projectBranchOf(undefined, { name: 'team', url: 'git@h:org/team.git' }), '');
});

test('unlocatedRepos', () => {
  assert.deepEqual(
    unlocatedRepos(['team-a:x', 'c:y', 'b:z', 'legacy'], [{ name: 'b', url: 'u' }], FOLLOWED),
    ['c'],
  );
});

test('projectRepoEntry', () => {
  const withBranchDesc = projectRepoEntry({ kind: 'managed', name: 'n', url: 'u', branch: 'dev' }, '');
  assert.deepEqual(withBranchDesc, { name: 'n', url: 'u' });
  assert.ok(!('branch' in withBranchDesc));
  const noBranch = projectRepoEntry({ kind: 'managed', name: 'n', url: 'u', branch: '' }, '');
  assert.deepEqual(noBranch, { name: 'n', url: 'u' });
  assert.ok(!('branch' in noBranch));
  assert.equal(projectRepoEntry({ kind: 'drafts', name: 'drafts', url: '' }, ''), null);
  assert.deepEqual(projectRepoEntry({ kind: 'local', name: 'n', url: '' }, 'u'), { name: 'n', url: 'u' });
  assert.equal(projectRepoEntry({ kind: 'local', name: 'n', url: '' }, ''), null);
  // the project's settings are committed: a user and token written in an HTTPS URL stay out of them
  const managed = { kind: 'managed', name: 'n', url: 'https://me:secret@host/org/p.git', branch: '' };
  assert.deepEqual(projectRepoEntry(managed, ''), { name: 'n', url: 'https://host/org/p.git' });
  assert.deepEqual(projectRepoEntry({ kind: 'local', name: 'n', url: '' }, 'HTTP://tok@host/p'), {
    name: 'n',
    url: 'HTTP://host/p',
  });
  const ssh = { kind: 'managed', name: 'n', url: 'ssh://git@host/org/p.git', branch: '' };
  assert.equal(projectRepoEntry(ssh, '').url, 'ssh://git@host/org/p.git');
  assert.equal(projectRepoEntry({ ...ssh, url: 'git@host:org/p.git' }, '').url, 'git@host:org/p.git');
  // an SSH user name is kept, a password is not
  assert.equal(projectRepoEntry({ ...ssh, url: 'ssh://git:pw@host/org/p.git' }, '').url, 'ssh://git@host/org/p.git');
});

test('withProjectRepo', () => {
  const one = withProjectRepo([], { name: 'a', url: 'https://h/a.git' });
  assert.deepEqual(one, [{ name: 'a', url: 'https://h/a.git' }]);
  assert.deepEqual(withProjectRepo(one, { name: 'z', url: 'git@h:a' }), one);
  assert.deepEqual(withProjectRepo(one, { name: 'a', url: 'https://x/other' }), one);
  assert.deepEqual(withProjectRepo(one, { name: 'b', url: 'https://h/b', branch: 'dev' }), [
    ...one,
    { name: 'b', url: 'https://h/b', branch: 'dev' },
  ]);
});

test('withoutProjectRepo', () => {
  const list = [{ name: 'a', url: 'u' }, { name: 'b', url: 'v' }];
  assert.deepEqual(withoutProjectRepo(list, 'a', ['a:x']), list);
  assert.deepEqual(withoutProjectRepo(list, 'a', ['b:y']), [{ name: 'b', url: 'v' }]);
  const pinned = [{ name: 'a', url: 'u', branch: 'stable' }, { name: 'b', url: 'v' }];
  assert.deepEqual(withoutProjectRepo(pinned, 'a', ['b:y']), pinned);
});

test('withProjectBranch', () => {
  const added = withProjectBranch([], { name: 'a', url: 'https://u:tok@h/a.git' }, 'stable');
  assert.deepEqual(added, [{ name: 'a', url: 'https://h/a.git', branch: 'stable' }]);

  // updates in place by normalized URL (including string entries) and by name
  assert.deepEqual(
    withProjectBranch(['https://h/a.git'], { name: 'a', url: 'git@h:a' }, 'stable'),
    [{ name: 'a', url: 'https://h/a.git', branch: 'stable' }],
  );
  assert.deepEqual(
    withProjectBranch([{ name: 'a', url: 'https://h/a.git', branch: 'old' }], { name: 'a', url: 'https://h/a.git' }, 'new'),
    [{ name: 'a', url: 'https://h/a.git', branch: 'new' }],
  );
  // matching by name alone updates a stale URL so listRepos (keyed by normalizeUrl) applies the override
  assert.deepEqual(
    withProjectBranch([{ name: 'a', url: 'https://old-host/a.git' }], { name: 'a', url: 'https://new-host/a.git' }, 'stable'),
    [{ name: 'a', url: 'https://new-host/a.git', branch: 'stable' }],
  );

  // clearing branch keeps the entry without branch when projectIds still use it
  assert.deepEqual(
    withProjectBranch([{ name: 'a', url: 'https://h/a.git', branch: 'stable' }], { name: 'a', url: 'https://h/a.git' }, '', ['a:p']),
    [{ name: 'a', url: 'https://h/a.git' }],
  );
  // clearing branch drops the entry when no projectIds use it
  assert.deepEqual(
    withProjectBranch([{ name: 'a', url: 'https://h/a.git', branch: 'stable' }], { name: 'a', url: 'https://h/a.git' }, '', ['b:p']),
    [],
  );
});

test('listRepos with projectRepositories and mergeCatalogs projectBranch', (t) => {
  const url = 'https://github.com/org/plugins.git';
  const base = {
    repositories: [{ url, branch: 'wip/me' }],
    localRepositories: [],
    pluginsRoot: '/p',
    storage: '/s',
    platform: 'linux',
  };

  // without a branch in projectRepositories: canonical key, global branch, empty projectBranch
  const [globalOnly] = listRepos({ ...base, projectRepositories: [{ name: 'plugins', url }] });
  assert.equal(globalOnly.branch, 'wip/me');
  assert.equal(globalOnly.globalBranch, 'wip/me');
  assert.equal(globalOnly.projectBranch, '');
  assert.ok(!globalOnly.key.includes('+'));
  assert.equal(globalOnly.dir, `/p/repos/${globalOnly.key}`);
  assert.equal(globalOnly.globalDir, globalOnly.dir);

  // with a project branch override matching by normalized URL
  const [overridden] = listRepos({
    ...base,
    projectRepositories: [{ url: 'git@github.com:org/plugins.git', branch: 'stable' }],
  });
  assert.equal(overridden.branch, 'stable');
  assert.equal(overridden.globalBranch, 'wip/me');
  assert.equal(overridden.projectBranch, 'stable');
  assert.match(overridden.key, new RegExp(`^${globalOnly.key}\\+[0-9a-f]{8}$`));
  assert.equal(overridden.dir, `/p/repos/${overridden.key}`);
  assert.equal(overridden.globalDir, `/p/repos/${globalOnly.key}`);
  assert.equal(overridden.globalLockFile, `/s/locks/${globalOnly.key}.lock`);
  assert.equal(overridden.otherClones, undefined);

  // an existing project-branch clone (<canonical>+<sha8>) is ignored when resolving the global clone
  const [ignoringProj] = listRepos({
    ...base,
    existingClones: [{ key: overridden.key, origin: url }],
  });
  assert.equal(ignoringProj.key, globalOnly.key);
  assert.equal(ignoringProj.otherClones, undefined);

  // when two projectRepositories entries match the same URL with non-empty branches, the first wins
  const [firstWins] = listRepos({
    ...base,
    projectRepositories: [
      { url: 'git@github.com:org/plugins.git', branch: 'first' },
      { url, branch: 'second' },
    ],
  });
  assert.equal(firstWins.projectBranch, 'first');
  assert.equal(firstWins.branch, 'first');

  // mergeCatalogs sets plugin.projectBranch only when desc.projectBranch is non-empty
  const one = makeRepo(t, (root) => makePlugin(root, 'review', {}));
  const two = makeRepo(t, (root) => makePlugin(root, 'docs', {}));
  const merged = mergeCatalogs([
    { desc: { name: 'a', key: 'k1', projectBranch: 'stable' }, catalog: readCatalog(one) },
    { desc: { name: 'b', key: 'k2', projectBranch: '' }, catalog: readCatalog(two) },
  ]);
  assert.equal(merged.plugins[0].projectBranch, 'stable');
  assert.ok(!('projectBranch' in merged.plugins[1]));
});

test('mergeCatalogs prefixes the renamed records and builds formerNames', (t) => {
  const one = makeRepo(t, (root) => makePlugin(root, 'review', {}));
  const two = makeRepo(t, (root) => makePlugin(root, 'docs', {}));
  const c1 = { ...readCatalog(one), renamed: { 'review/skills/a': 'review/skills/b', docs: 'audit' } };
  const { renamed, formerNames } = mergeCatalogs([
    { desc: { name: 'team', key: 'k1', formerNames: ['old', 'two', 'older'] }, catalog: c1 },
    { desc: { name: 'two', key: 'k2', formerNames: ['old', 'x'] }, catalog: readCatalog(two) },
  ]);
  assert.deepEqual([...renamed], [
    ['team:review/skills/a', 'team:review/skills/b'],
    ['team:docs', 'team:audit'],
  ]);
  // 'two' is a loaded repository's name; 'old' goes to the first repository that claims it
  assert.deepEqual([...formerNames], [['old', 'team'], ['older', 'team'], ['x', 'two']]);
});

function renamedCatalog(t, extra = {}) {
  const root = makeRepo(t, (r) => {
    market(r, [['review', './review'], ['audit', './audit']]);
    makePlugin(r, 'review', { skills: ['new'] });
    makePlugin(r, 'audit', { skills: ['w'] });
  });
  const catalog = mergeCatalogs([{ desc: { name: 'team', key: 'k1', formerNames: ['old'] }, catalog: readCatalog(root) }]);
  catalog.renamed = new Map(
    Object.entries({
      'team:review/skills/old': 'team:review/skills/new',
      'team:docs': 'team:audit',
      'team:review': 'team:x',
      'team:a': 'team:b',
      'team:b': 'team:a',
      ...extra,
    }),
  );
  return catalog;
}

test('followRenames and normalizeIds read ids through the records', (t) => {
  const catalog = renamedCatalog(t);
  assert.equal(followRenames(catalog, 'team:review/skills/old'), 'team:review/skills/new');
  assert.equal(followRenames(catalog, 'team:docs'), 'team:audit');
  assert.equal(followRenames(catalog, 'team:docs/skills/w'), 'team:audit/skills/w');
  // an id that exists is never redirected, even when a record has it as a key
  assert.equal(followRenames(catalog, 'team:review'), 'team:review');
  // a cycle ends
  assert.ok(['team:a', 'team:b'].includes(followRenames(catalog, 'team:a')));
  assert.equal(followRenames(catalog, 'elsewhere:docs'), 'elsewhere:docs');
  // the former name of the repository
  assert.equal(followRenames(catalog, 'old:review'), 'team:review');
  assert.equal(followRenames(catalog, 'old:docs/skills/w'), 'team:audit/skills/w');
  assert.deepEqual(normalizeIds(catalog, ['team:docs', 'team:audit']), ['team:audit']);
  assert.deepEqual(normalizeIds(catalog, ['team:docs/skills/w', 'old:review', 'team:review/skills/old']), [
    'team:audit/skills/w',
    'team:review',
    'team:review/skills/new',
  ]);
  // a catalog built by hand has no records
  assert.equal(followRenames({ plugins: [] }, 'team:docs'), 'team:docs');
});

test('rememberNames', () => {
  const desc = (key, name, extra = {}) => ({ key, name, kind: 'managed', duplicateOf: null, hiddenBy: null, ...extra });
  const readable = () => true;
  const first = rememberNames({}, [desc('k1', 'a'), desc('k2', 'b')], readable);
  assert.equal(first.changed, true);
  assert.deepEqual(first.memory, { k1: { name: 'a', former: [] }, k2: { name: 'b', former: [] } });
  assert.deepEqual(first.renamed, []);

  const same = rememberNames(first.memory, [desc('k1', 'a'), desc('k2', 'b')], readable);
  assert.equal(same.changed, false);
  assert.deepEqual(same.memory, first.memory);

  const input = JSON.parse(JSON.stringify(first.memory));
  const moved = rememberNames(input, [desc('k1', 'c')], readable);
  assert.deepEqual(input, first.memory, 'the input is not mutated');
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.memory.k1, { name: 'c', former: ['a'] });
  assert.deepEqual(moved.memory.k2, { name: 'b', former: [] }, 'other keys are kept');
  assert.deepEqual(moved.renamed, [{ key: 'k1', from: 'a', to: 'c' }]);

  const toB = rememberNames(first.memory, [desc('k1', 'b')], readable);
  const back = rememberNames(toB.memory, [desc('k1', 'a')], readable);
  assert.deepEqual(back.memory.k1, { name: 'a', former: ['b'] });

  const ignored = rememberNames(
    {},
    [
      desc('d', 'a', { duplicateOf: 'k1' }),
      desc('h', 'a', { hiddenBy: { key: 'k1' } }),
      desc('dr', 'drafts', { kind: 'drafts' }),
      desc('n', 'a'),
    ],
    (d) => d.key !== 'n',
  );
  assert.equal(ignored.changed, false);
  assert.deepEqual(ignored.memory, {});

  for (const garbage of [null, [], 'x', 7]) {
    assert.deepEqual(rememberNames(garbage, [desc('k1', 'a')], readable).memory, { k1: { name: 'a', former: [] } });
  }
});

test('normalizeUrl strips credentials, transport prefixes, and @-containing userinfo without leaking secrets', () => {
  assert.equal(normalizeUrl('https://u:p@ss@host/o/r'), 'host/o/r');
  assert.equal(normalizeUrl('https://u:p@ss@host/o/r'), normalizeUrl('https://host/o/r'));
  assert.equal(normalizeUrl('https::https://u:p@host/o/r'), 'host/o/r');
  assert.equal(normalizeUrl('https::https:/u:p@host/o/r'), 'host/o/r');
  assert.equal(normalizeUrl('https:///u:p@host/o/r'), 'host/o/r');
  assert.equal(normalizeUrl('https::https://u:p@ss@host/o/r'), 'host/o/r');
  assert.equal(normalizeUrl('ssh://user@corp:pass@host/r.git'), 'host/r');
  assert.equal(normalizeUrl('ssh://user@corp@host/r.git'), 'host/r');
  assert.equal(normalizeUrl('ssh://user:p@ss@host/r.git'), 'host/r');
  assert.equal(normalizeUrl('ext::ssh://git:pw@host/r.git'), 'host/r');
  assert.equal(normalizeUrl('ext::ssh://user@corp:pw@host/r.git'), 'host/r');
  assert.equal(normalizeUrl('https::git@host:o/r.git'), 'host/o/r');
  assert.equal(normalizeUrl('myhost:/srv/git/r.git'), 'myhost/srv/git/r');
  assert.equal(normalizeUrl('https://host/o/@scope/r.git'), 'host/o/@scope/r');
  assert.equal(normalizeUrl('file:///alice@work/team.git', 'linux'), 'file:/alice@work/team.git');

  for (const u of [
    'https://u:p@ss@host/o/r',
    'https::https://u:p@host/o/r',
    'ssh://user@corp:pass@host/r.git',
    'ext::ssh://user@corp:pw@host/r.git',
  ]) {
    const n = normalizeUrl(u);
    assert.ok(!n.includes('p@ss') && !n.includes('pass') && !n.includes('pw') && !n.includes('u:p'), n);
  }
});

test('listRepos keeps stable keys for normal URLs', () => {
  for (const url of [
    'https://github.com/org/plugins.git',
    'git@github.com:org/plugins.git',
    'ssh://git@GitHub.com:22/org/plugins/',
  ]) {
    assert.equal(listOne(url).key, 'plugins-c335223c');
  }
});

test('existing clones: a credential URL and its cleaned form keep the old key', () => {
  for (const url of ['https://u:p@ss@host/o/r', 'https://host/o/r']) {
    const d = listOne(url, {
      pluginsRoot: 'C:\\p',
      storage: 'C:\\s',
      existingClones: [{ key: 'r-deadbeef', origin: 'https://u:p@ss@host/o/r' }],
      platform: 'win32',
    });
    assert.equal(d.key, 'r-deadbeef');
    assert.ok(d.dir.endsWith('repos\\r-deadbeef'), d.dir);
  }
});

test('existing IPv6 clones stay in their old folder with its lock and state files', () => {
  const old = [
    { key: 'r-c843db67', origin: 'ssh://[::1]:22/r.git' },
    { key: 'r-9e00cdf9', origin: 'ssh://[::1]/r.git' },
    { key: 'r-f53231df', origin: '[::1]:/r.git' },
  ];
  for (const clone of old) {
    const d = listOne('git@[::1]:/r.git', {
      existingClones: [clone, { key: 'r-00000000', origin: '[::2]:/r.git' }],
    });
    assert.equal(d.key, clone.key);
    assert.equal(d.dir, `/p/repos/${clone.key}`);
    assert.equal(d.lockFile, `/s/locks/${clone.key}.lock`);
    assert.equal(d.stateFile, `/s/state/${clone.key}.json`);
    assert.equal(d.otherClones, undefined);
  }
});

test('existing POSIX one-letter SSH clones keep their global and pinned keys', () => {
  const url = 'ssh://h/srv/team.git';
  const projectRepositories = [{ url: 'h:/srv/team.git', branch: 'stable' }];
  const suffix = listOne(url, { projectRepositories }).key.split('+')[1];
  const otherBranch = listOne(url, {
    projectRepositories: [{ url, branch: 'other' }],
  }).key.split('+')[1];
  const oldKey = 'team-5be764c3';
  const oldPinnedKey = `${oldKey}+${suffix}`;

  for (const origin of ['h:/srv/team.git', url]) {
    const existingClones = [
      { key: oldKey, origin },
      { key: oldPinnedKey, origin },
      { key: `team-00000000+${suffix}`, origin: 'ssh://k/srv/team.git' },
      { key: `team-11111111+${otherBranch}`, origin },
    ];
    const global = listOne(url, { existingClones });
    assert.equal(global.key, oldKey);
    assert.equal(global.dir, `/p/repos/${oldKey}`);
    const pinned = listOne(url, { projectRepositories, existingClones });
    assert.equal(pinned.key, oldPinnedKey);
    assert.equal(pinned.dir, `/p/repos/${oldPinnedKey}`);
    assert.equal(pinned.lockFile, `/s/locks/${oldPinnedKey}.lock`);
    assert.equal(pinned.stateFile, `/s/state/${oldPinnedKey}.json`);
  }
});

test('IPv6 project pins reuse an old folder only for the same origin and branch', () => {
  const url = 'git@[::1]:/r.git';
  const projectRepositories = [{ url: 'ssh://[::1]/r.git', branch: 'stable' }];
  const canonical = listOne(url, { projectRepositories }).key;
  const suffix = canonical.slice(canonical.indexOf('+'));
  const wrongSuffix = listOne(url, { projectRepositories: [{ url, branch: 'other' }] }).key.split('+')[1];
  const oldKey = `r-c843db67${suffix}`;
  const pinnedClone = { key: oldKey, origin: 'ssh://[::1]:22/r.git' };
  const existingClones = [
    pinnedClone,
    { key: `r-00000000${suffix}`, origin: '[::2]:/r.git' },
    { key: `r-11111111+${wrongSuffix}`, origin: '[::1]:/r.git' },
    { key: 'r-9e00cdf9', origin: 'ssh://[::1]/r.git' },
  ];
  const pinned = listOne(url, { projectRepositories, existingClones });
  assert.equal(pinned.key, oldKey);
  assert.equal(pinned.dir, `/p/repos/${oldKey}`);
  assert.equal(pinned.lockFile, `/s/locks/${oldKey}.lock`);
  assert.equal(pinned.stateFile, `/s/state/${oldKey}.json`);
  assert.equal(pinned.branch, 'stable');
  assert.equal(pinned.globalDir, '/p/repos/r-9e00cdf9');
  const unpinned = listOne(url, { existingClones });
  assert.equal(unpinned.key, 'r-9e00cdf9');
  assert.equal(unpinned.otherClones, undefined);
  assert.equal(listOne(url, { projectRepositories, existingClones: existingClones.slice(1) }).key, canonical);
  assert.equal(listOne(url, {
    projectRepositories, existingClones: [...existingClones, { key: canonical, origin: url }],
  }).key, canonical);
});

test('existing clones: a transport-prefixed URL keeps the old key', () => {
  const transport = listOne('https::https://u:p@host/o/r', {
    existingClones: [{ key: 'r-cafe1234', origin: 'https::https://u:p@host/o/r' }],
  });
  assert.equal(transport.key, 'r-cafe1234');
});

test('existing clones: the canonical key wins for a clean URL, and the other clone is reported', () => {
  const fresh = listOne('https://host/o/r');
  assert.equal(fresh.key, 'r-c4417432');
  assert.equal(fresh.otherClones, undefined);
  const canonicalWins = listOne('https://host/o/r', {
    existingClones: [
      { key: 'r-00000000', origin: 'https://u:p@ss@host/o/r' },
      { key: 'r-c4417432', origin: 'https://host/o/r' },
    ],
  });
  assert.equal(canonicalWins.key, 'r-c4417432');
  assert.deepEqual(canonicalWins.otherClones, ['/p/repos/r-00000000']);
});

test('existing clones: the 0.9.3 key wins while the URL keeps its credentials', () => {
  // 0.9.3 keyed this URL by the hash of `ss@host/o/r`
  const prevWins = listOne('https://u:p@ss@host/o/r', {
    existingClones: [
      { key: 'r-c4417432', origin: 'https://host/o/r' },
      { key: 'r-dd0c97f9', origin: 'https://u:p@ss@host/o/r' },
    ],
  });
  assert.equal(prevWins.key, 'r-dd0c97f9');
  assert.deepEqual(prevWins.otherClones, ['/p/repos/r-c4417432']);
});

test('existing clones: the 0.9.3 key wins while the URL keeps its transport prefix', () => {
  // 0.9.3 keyed this URL by the hash of `https/:https:/u:p@host/o/r`
  const prevTransportWins = listOne('https::https://u:p@host/o/r', {
    existingClones: [
      { key: 'r-c4417432', origin: 'https://host/o/r' },
      { key: 'r-cc2468f0', origin: 'https::https://u:p@host/o/r' },
    ],
  });
  assert.equal(prevTransportWins.key, 'r-cc2468f0');
  assert.deepEqual(prevTransportWins.otherClones, ['/p/repos/r-c4417432']);
});

test('existing clones: the legacy repo folder wins over the existing clones', () => {
  // legacyOrigin wins over existingClones and reports sibling clones under repos/
  const legacyWins = listOne('https://host/o/r', {
    legacyOrigin: 'https://host/o/r',
    existingClones: [{ key: 'r-deadbeef', origin: 'https://host/o/r' }],
  });
  assert.equal(legacyWins.key, 'repo');
  assert.deepEqual(legacyWins.otherClones, ['/p/repos/r-deadbeef']);
});

test('existing clones: ignored folders are never reused', () => {
  const ignored = listOne('https://host/o/r', {
    existingClones: [
      { key: 'repo', origin: 'https://host/o/r' },
      { key: 'drafts', origin: 'https://host/o/r' },
      { key: 'dup-0', origin: 'https://host/o/r' },
      { key: 'r-12345678.tmp-1', origin: 'https://host/o/r' },
    ],
  });
  assert.equal(ignored.key, 'r-c4417432');
});

test('listRepos marks credential and transport variants of one URL as duplicates', () => {
  const dedup = listRepos({
    repositories: [
      { url: 'https://u:p@ss@host/o/r', branch: '' },
      { url: 'https::https://u:p@host/o/r', branch: '' },
    ],
    localRepositories: [],
    pluginsRoot: '/p',
    storage: '/s',
    platform: 'linux',
  });
  assert.equal(dedup[0].duplicateOf, null);
  assert.equal(dedup[1].duplicateOf, dedup[0].key);
});

test('followsDefault: no branch, or the recorded default branch', () => {
  assert.equal(followsDefault('', ''), true);
  assert.equal(followsDefault('', 'main'), true);
  assert.equal(followsDefault('main', 'main'), true);
  assert.equal(followsDefault('stable', 'main'), false);
  // a branch set while the default was never recorded counts as not the default
  assert.equal(followsDefault('stable', ''), false);
  assert.equal(followsDefault('stable', undefined), false);
});

test('withBranch sets or clears the branch of the first matching entry', () => {
  // `https://H/o/r.git` and `https://h/o/r` are the same repository
  const list = ['u1', { url: 'https://H/o/r.git', branch: 'x', extra: 1 }];
  const key = normalizeUrl('https://h/o/r', 'linux');
  assert.deepEqual(withBranch(list, key, 'y', 'linux'), ['u1', { url: 'https://H/o/r.git', branch: 'y', extra: 1 }]);
  assert.deepEqual(withBranch(list, key, '', 'linux'), ['u1', { url: 'https://H/o/r.git', extra: 1 }]);
  assert.deepEqual(list, ['u1', { url: 'https://H/o/r.git', branch: 'x', extra: 1 }]);
  // the entries that don't change are the same objects
  assert.equal(withBranch(list, normalizeUrl('u1', 'linux'), 'y', 'linux')[1], list[1]);
  // a string entry becomes an object when it gets a branch, and stays a string when it loses none
  assert.deepEqual(withBranch(['u1'], normalizeUrl('u1', 'linux'), 'y', 'linux'), [{ url: 'u1', branch: 'y' }]);
  assert.deepEqual(withBranch([' u1 '], normalizeUrl('u1', 'linux'), 'y', 'linux'), [{ url: 'u1', branch: 'y' }]);
  assert.deepEqual(withBranch(['u1'], normalizeUrl('u1', 'linux'), '', 'linux'), ['u1']);
  // no match, or nothing that can match
  assert.equal(withBranch(list, normalizeUrl('u3', 'linux'), 'y', 'linux'), null);
  assert.equal(withBranch([1, null, { branch: 'x' }, { url: 5 }], normalizeUrl('u1', 'linux'), 'y', 'linux'), null);
  assert.equal(withBranch(undefined, normalizeUrl('u1', 'linux'), 'y', 'linux'), null);
  // two entries with the same URL: only the first changes
  const twice = [{ url: 'u1', branch: 'a' }, 'u1'];
  assert.deepEqual(withBranch(twice, normalizeUrl('u1', 'linux'), 'z', 'linux'), [{ url: 'u1', branch: 'z' }, 'u1']);
});

test('P2.1: mergeCatalogs tracks projectBranchRepos and normalizeIds skips them when requested', () => {
  const merged = mergeCatalogs([
    {
      desc: { key: 'k1', name: 'team', projectBranch: 'feat' },
      catalog: {
        plugins: [{ name: 'new', dir: '/r1/new', children: [] }],
        renamed: { old: 'new' },
        warnings: [],
      },
    },
    {
      desc: { key: 'k2', name: 'other', projectBranch: '' },
      catalog: {
        plugins: [{ name: 'p2', dir: '/r2/p2', children: [] }],
        renamed: { p1: 'p2' },
        warnings: [],
      },
    },
  ]);
  assert.deepEqual([...merged.projectBranchRepos], ['team']);

  // Without skipRepos (userSelection): resolves renames on both repos
  assert.deepEqual(normalizeIds(merged, ['team:old', 'other:p1']), ['other:p2', 'team:new']);

  // With skipRepos: keeps project-branch repo IDs as-is while still normalizing other repos
  assert.deepEqual(
    normalizeIds(merged, ['team:old', 'other:p1'], { skipRepos: merged.projectBranchRepos }),
    ['other:p2', 'team:old'],
  );
});

test('isAbsolutePath: a path that says where it is by itself, on each platform', () => {
  const { isAbsolutePath } = require('../lib/repos');
  for (const [text, posix, win32] of [
    ['/repos/team', true, false], ['C:\\repos\\team', false, true], ['c:/repos/team', false, true],
    ['\\\\server\\share\\team', false, true], ['\\repos\\team', false, false], ['C:repos', false, false], ['repos/team', false, false],
  ]) {
    assert.deepEqual([isAbsolutePath(text, 'linux'), isAbsolutePath(text, 'win32')], [posix, win32], text);
  }
});
