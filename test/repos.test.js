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
  listRepos,
  assignNames,
  mergeCatalogs,
  normalizeIds,
  followRenames,
  rememberNames,
  repoOfId,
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

test('mergeCatalogs gives two plugins of a repository that chose one displayed name each its own', () => {
  const p = (name, displayName) => ({ name, displayName, dir: `/r/${name}`, children: [] });
  const shown = mergeCatalogs([
    { desc: { name: 'one', key: 'k1' }, catalog: { plugins: [p('a', 'Review'), p('b', 'Review'), p('c', 'Docs')] } },
    { desc: { name: 'two', key: 'k2' }, catalog: { plugins: [p('a', 'Review')] } },
  ]).plugins.map((one) => one.displayName);
  assert.deepEqual(shown, ['Review (a)', 'Review (b)', 'Docs', 'Review']);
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
  assert.deepEqual(normalizeIds(catalog, ['two:review', 'one:review', 7, 'two:review']), ['one:review', 'two:review']);
  // an id without its repository stands for nothing: it is kept as it is
  assert.deepEqual(normalizeIds(catalog, ['review', 'nope']), ['nope', 'review']);
  assert.deepEqual(normalizeIds(catalog, undefined), []);
});

test('repoOfId', () => {
  assert.equal(repoOfId('one:review/skills/s'), 'one');
  assert.equal(repoOfId('review'), '');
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

  const repo = { name: 'a', url: 'https://h/a.git' };
  const unrelated = ['https://h/legacy.git', { name: 'b', url: 'https://h/b.git', branch: 'beta' }];
  const legacy = { name: 'a', url: 'https://h/a.git' };
  const entries = [
    unrelated[0],
    { ...repo, branch: 'stable' },
    unrelated[1],
    { url: 'git@h:a', branch: 'other' },
    legacy,
  ];
  assert.deepEqual(withProjectBranch(entries, repo, ''), [...unrelated, legacy]);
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

test('followRenames keeps a choice with its host, and follows a plugin whatever its name looks like', () => {
  const child = (id, kind, host) => ({ id: `team:${id}`, kind, ...(host ? { host } : {}) });
  const catalog = {
    plugins: [
      { name: 'team:review', children: [
        child('review/cursor/agents/a.md', 'agent', 'cursor'), child('review/opencode/agents/a.md', 'agent', 'opencode'),
        child('review/skills/a', 'skill'),
      ] },
      { name: 'team:docs/opencode/mcp/custom', children: [] },
    ],
    renamed: new Map(Object.entries({
      'review/cursor/agents/old.md': 'review/cursor/agents/a.md', 'review/opencode/agents/old.md': 'review/opencode/agents/a.md',
      'review/agents/a.md': 'review/cursor/agents/a.md', 'review/agents/b.md': 'review/opencode/agents/a.md',
      'review/cursor/agents/c.md': 'review/opencode/agents/a.md', 'review/opencode/agents/c.md': 'review/cursor/agents/a.md',
      'review/skills/old': 'review/skills/a', former: 'docs/opencode/mcp/custom',
    }).map(([from, to]) => [`team:${from}`, `team:${to}`])),
  };
  const now = (id) => followRenames(catalog, `team:${id}`).slice('team:'.length);
  assert.equal(now('review/cursor/agents/old.md'), 'review/cursor/agents/a.md');
  assert.equal(now('review/opencode/agents/old.md'), 'review/opencode/agents/a.md');
  assert.equal(now('review/agents/a.md'), 'review/cursor/agents/a.md', 'an id without a host is a Cursor one');
  for (const id of ['review/agents/b.md', 'review/cursor/agents/c.md', 'review/opencode/agents/c.md']) {
    assert.equal(now(id), id, 'never to the other host');
  }
  assert.equal(now('review/skills/old'), 'review/skills/a');
  assert.equal(now('former'), 'docs/opencode/mcp/custom');
});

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
  // a record from a skill to a server, hooks or a whole plugin is not followed: nobody chose that one
  const kinds = { plugins: [{ name: 't:p', children: [
    { id: 't:p/mcp/lint', kind: 'mcp' }, { id: 't:p/hooks', kind: 'hooks' }, { id: 't:p/skills/c', kind: 'skill' },
  ] }], renamed: new Map([
    ['t:p/skills/a', 't:p/mcp/lint'], ['t:p/skills/h', 't:p/hooks'], ['t:p/skills/w', 't:p'], ['t:old', 't:p/mcp/lint'],
    ['t:p/skills/b', 't:p/skills/a'], ['t:q', 't:p'], ['t:p/mcp/old', 't:p/mcp/lint'], ['t:p/commands/c', 't:p/skills/c'],
  ]) };
  assert.deepEqual(['a', 'h', 'w', 'b'].map((n) => followRenames(kinds, `t:p/skills/${n}`)),
    ['t:p/skills/a', 't:p/skills/h', 't:p/skills/w', 't:p/skills/b']);
  assert.equal(followRenames(kinds, 't:old'), 't:old');
  assert.equal(followRenames(kinds, 't:q/skills/c'), 't:p/skills/c');
  assert.equal(followRenames(kinds, 't:q/mcp/lint'), 't:p/mcp/lint');
  assert.equal(followRenames(kinds, 't:q/hooks'), 't:p/hooks');
  assert.equal(followRenames(kinds, 't:p/mcp/old'), 't:p/mcp/lint');
  assert.equal(followRenames(kinds, 't:p/commands/c'), 't:p/skills/c');
  // a catalog built by hand has no records
  assert.equal(followRenames({ plugins: [] }, 'team:docs'), 'team:docs');
});

test('followRenames with plugins whose name holds a slash', () => {
  const kinds = { skills: 'skill', mcp: 'mcp', agents: 'agent' };
  const follow = (id, plugins, renamed) => followRenames({
    plugins: Object.entries(plugins).map(([name, items]) => ({
      name: `t:${name}`, children: items.map((item) => ({ id: `t:${name}/${item}`, kind: kinds[item.split('/')[0]] })),
    })),
    renamed: new Map(Object.entries(renamed).map(([from, to]) => [`t:${from}`, `t:${to}`])),
  }, `t:${id}`).slice(2);
  // the old name of the plugin is in no catalog any more
  assert.equal(follow('group/docs', { newdocs: ['skills/a'] }, { 'group/docs': 'newdocs' }), 'newdocs');
  assert.equal(follow('@org/a/skills/d', { '@org/b': ['skills/d'] }, { '@org/a/skills/d': '@org/b/skills/d' }), '@org/b/skills/d');
  assert.equal(follow('review/mcp/t', { 'docs/mcp/custom': ['mcp/t'] }, { review: 'docs/mcp/custom' }), 'docs/mcp/custom/mcp/t');
  // an agent is followed from an agent only: OpenCode gives it permissions
  const toAgent = (id) => follow(id, { ops: ['agents/deploy.md'] }, { [id]: 'ops/agents/deploy.md' });
  for (const id of ['p/agents/ship.md', 'p/agents/team/ship.md']) {
    assert.equal(toAgent(id), 'ops/agents/deploy.md');
  }
  for (const id of ['p/skills/a', 'p/commands/a.md', 'p/rules/a.mdc', 'p/skills/agents/a', 'docs/agents/skills/a', 'docs/agents/x/skills/a']) {
    assert.equal(toAgent(id), id);
  }
  // a skill whose id looks like a server's, by its former plugin or by a plugin added since
  assert.equal(follow('docs/mcp/tools/skills/w', { review: ['mcp/lint'] }, { 'docs/mcp/tools/skills/w': 'review/mcp/lint' }), 'docs/mcp/tools/skills/w');
  assert.equal(follow('review/skills/mcp', { review: [], 'review/skills': [], ops: ['mcp/prod'] }, { 'review/skills/mcp': 'ops/mcp/prod' }), 'review/skills/mcp');
  // renaming a slash-named plugin follows its skills, still blocks restricted kinds, and renaming @org does not rewrite @org/review
  assert.equal(follow('@org/a/skills/d', { '@org/b': ['skills/d'] }, { '@org/a': '@org/b' }), '@org/b/skills/d');
  assert.equal(follow('@org/a/mcp/lint', { '@org/b': ['mcp/lint'] }, { '@org/a': '@org/b' }), '@org/a/mcp/lint');
  assert.equal(follow('@org/review/skills/a', { '@acme': ['skills/core'] }, { '@org': '@acme' }), '@org/review/skills/a');
  // a removed child of a live slash-named plugin is not redirected through a shorter renamed prefix plugin
  assert.equal(
    follow('@org/skills/sub/rules/r.mdc', { '@org/skills/sub': [], '@acme': ['skills/sub/rules/r.mdc'] }, { '@org': '@acme' }),
    '@org/skills/sub/rules/r.mdc',
  );
  // reusing a renamed plugin's name still follows exclusions and items of the old plugin through its rename record
  assert.equal(follow('foo/mcp/lint', { foo: [], bar: ['mcp/lint'] }, { foo: 'bar' }), 'bar/mcp/lint');
  assert.equal(follow('foo/skills/x', { foo: [], bar: ['skills/x'] }, { foo: 'bar' }), 'bar/skills/x');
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

test('listRepos reads the clones of earlier releases where they are', () => {
  const url = 'https://host.test/team/tools.git';
  const list = (options, branch) => listRepos({
    platform: 'linux', pluginsRoot: '/p', storage: '/s', repositories: [{ url, branch: '' }], localRepositories: [],
    projectRepositories: branch ? [{ url, branch }] : [], ...options,
  })[0];
  const canonical = list({}).key;
  assert.equal(list({ legacyOrigin: url }).dir, '/p/repo');
  assert.equal(list({ legacyOrigin: 'https://host.test/other.git' }).dir, `/p/repos/${canonical}`);
  const clones = (...keys) => ({ existingClones: keys.map((key) => ({ key, origin: url })) });
  assert.equal(list(clones('old-name')).key, 'old-name');
  assert.equal(list(clones('old-name', canonical)).key, canonical);
  assert.equal(list({ existingClones: [{ key: 'old-name', origin: 'https://host.test/other.git' }] }).key, canonical);
  for (const key of ['repo', 'drafts', 'dup-1', 'a/b', '..']) {
    assert.equal(list(clones(key)).key, canonical, key);
  }
  const pinned = list({}, 'next').key;
  const suffix = pinned.slice(pinned.indexOf('+'));
  assert.equal(list(clones(`old-name${suffix}`), 'next').key, `old-name${suffix}`);
  assert.equal(list(clones(`old-name${suffix}`)).key, canonical, 'the clone of a pinned branch is not the shared one');
});
