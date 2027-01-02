'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { effective } = require('../lib/selection');
const { applyPauses } = require('../lib/pausing');
const {
  buildTree,
  buildRepositoryTree,
  buildChangesNode,
  buildConflictsNode,
  repoStatus,
  repoCause,
  canSyncAgain,
  buildRepoNode,
  itemDecoration,
  rowsToShow,
  rowsNotShown,
} = require('../lib/treeModel');

const child = (id, kind) => ({ id, kind, name: id.split('/').pop(), file: `/x/${id}`, description: '' });
const catalog = {
  plugins: [
    {
      name: 'P1',
      displayName: 'P1',
      version: '1.0.0',
      description: 'First',
      dir: '/repo/P1',
      children: [child('P1/skills/s1', 'skill'), child('P1/skills/s2', 'skill'), child('P1/rules/r1.mdc', 'rule')],
    },
    { name: 'P2', displayName: 'P2', version: '', description: '', dir: '/repo/P2', children: [child('P2/skills/s3', 'skill')] },
    { name: 'P3', displayName: 'P3', version: '', description: '', dir: '/repo/P3', children: [] },
  ],
  warnings: [],
};

test('tree nodes', () => {
  const project = { enabled: ['P2'], disabled: [] };
  const eff = effective(catalog, { enabled: ['P1'], excluded: ['P1/skills/s1'] }, project);
  const active = new Set([...eff.values()].flatMap((e) => [...e.included]));
  const [p1, p2, p3] = buildTree(catalog, eff, { active });

  // the node id is for the tree, the key is the selection id (a plugin named like a built-in node can't collide)
  assert.equal(p1.id, 'plugin:P1');
  assert.equal(p1.key, 'P1');
  assert.equal(p1.children[0].id, 'item:P1/skills/s1');
  assert.equal(p1.children[0].key, 'P1/skills/s1');
  assert.equal(p2.id, 'plugin:P2');
  assert.equal(p2.children[0].key, 'P2/skills/s3');
  assert.equal(p1.checked, false);
  assert.equal(p1.description, 'v1.0.0 · 2/3');
  assert.equal(p1.contextValue, 'plugin');
  assert.equal(p1.tooltip, 'First');
  assert.equal(p1.partial, true);
  assert.equal(p1.checkboxTooltip, 'Partly enabled: 2 of 3 items. Tick to enable all.');
  assert.equal(p1.children[0].partial, false);
  assert.equal(p1.children[0].checkboxTooltip, '');
  assert.equal(p1.children[0].checked, false);
  assert.equal(p1.children[0].contextValue, 'child');
  assert.equal(p1.children[1].checked, true);
  // the kind is written next to the name, so skills and rules read apart even without icons
  assert.equal(p1.children[0].description, 'skill');
  assert.equal(p1.children[2].kind, 'rule');
  assert.equal(p1.children[2].description, 'rule');

  assert.equal(p2.checked, true);
  assert.equal(p2.description, '');
  assert.equal(p2.partial, false);
  assert.equal(p2.checkboxTooltip, '');
  assert.equal(p2.tooltip, 'P2');
  assert.equal(p2.contextValue, 'plugin');
  assert.equal(p2.children[0].description, 'skill');
  assert.equal(p2.children[0].tooltip, 's3');
  assert.equal(p2.children[0].contextValue, 'child');

  assert.equal(p3.children.length, 0);
  assert.equal(p3.checked, false);
  assert.equal(p3.description, '');
  assert.equal(p3.partial, false);
});

test('Catalog marks temporary coverage while the checkboxes reflect lasting choices', () => {
  const [a, b, rule] = catalog.plugins[0].children.map((c) => c.id);
  const skill = catalog.plugins[1].children[0].id;
  const entry = { id: 'debug', label: 'Debugging', source: 'Personal preset' };
  const overlap = { id: 'perf', label: 'Debugging', source: 'acme · Team preset' };
  const suppliers = new Map([[a, [entry, overlap]], [b, [entry]], [skill, [entry]], ['P3', [entry]]]);
  const lasting = effective(catalog, { enabled: [a, rule] });
  const eff = effective(catalog, { enabled: ['P1', 'P2', 'P3'] });
  const [p1, p2, p3] = buildTree(catalog, eff, { temporary: { suppliers, lasting } });
  const [also, only, uncovered] = p1.children;
  assert.equal(p1.checked, false);
  assert.equal(p1.contextValue, 'plugin.temporary');
  assert.equal(p1.partial, true);
  assert.match(p1.checkboxTooltip, /Partly enabled: 2 of 3 items/);
  assert.deepEqual(p1.temporarySuppliers, ['debug', 'perf']);
  assert.equal(also.checked, true);
  assert.equal(also.contextValue, 'child.temporary');
  assert.match(also.checkboxTooltip, /still supply this after you untick it/);
  assert.match(also.tooltip, /Debugging \(Personal preset\), Debugging \(acme · Team preset\)/);
  assert.equal(only.checked, undefined);
  assert.equal(only.icon, 'clock');
  assert.equal(only.contextValue, 'child.temporaryOnly');
  assert.equal(uncovered.contextValue, 'child');
  for (const row of [p2, p2.children[0], p3]) {
    assert.equal(row.checked, undefined);
    assert.equal(row.icon, 'clock');
    assert.match(row.contextValue, /\.temporaryOnly$/);
  }
});

test('Catalog preserves review checkboxes for temporary-only executable items', () => {
  const mcp = child('review/mcp/lint', 'mcp');
  const hooks = { ...child('review/hooks', 'hooks'), events: [] };
  const plugin = { name: 'review', repoKey: 'team', displayName: 'Review', dir: '/repo/review', children: [mcp, hooks] };
  const cat = { plugins: [plugin] };
  const paused = new Map([mcp, hooks].map(({ id, kind }) => [id, { id, kind, plugin: plugin.name, reason: 'added' }]));
  const lasting = effective(cat, { enabled: [] });
  const eff = applyPauses(effective(cat, { enabled: ['review'] }), paused);
  const entry = { id: 'review', label: 'Review' };
  const suppliers = new Map([mcp, hooks].map(({ id }) => [id, [entry]]));
  const descs = [{ key: 'team', name: 'team', kind: 'local', source: '/repo' }];
  const { pluginNodes: [node] } = buildRepositoryTree({ descs, catalog: cat, eff, paused, temporary: { suppliers, lasting } });
  assert.equal(node.contextValue, 'plugin.temporaryOnly');
  assert.deepEqual(node.children.map((r) => r.contextValue), ['child.convertible.paused.temporaryOnly', 'hooks.paused.temporaryOnly']);
  for (const row of node.children) {
    assert.equal(row.checked, false);
    assert.match(row.checkboxTooltip, /tick to accept/i);
    assert.match(row.description, /^Paused: added by update · temporary · /);
    assert.equal(row.paused.reason, 'added');
  }
});

test('buildChangesNode', () => {
  const node = buildChangesNode({
    files: [
      { path: 'p/skills/a/SKILL.md', status: 'modified' },
      { path: 'top.md', status: 'untracked' },
    ],
    ahead: 2,
  }, 'k');
  assert.equal(node.description, '2 file(s) · 2 unpushed commit(s)');
  assert.equal(node.contextValue, 'changes');
  assert.equal(node.id, 'changes:k');
  assert.equal(node.repo, 'k');
  assert.deepEqual(node.children.map((c) => c.id), ['change:k|p/skills/a/SKILL.md', 'change:k|top.md']);
  assert.ok(node.children.every((c) => c.repo === 'k'));
  assert.deepEqual(node.children.map((c) => c.label), ['SKILL.md', 'top.md']);
  assert.deepEqual(node.children.map((c) => c.description), ['p/skills/a · modified', 'untracked']);

  const onlyCommits = buildChangesNode({ files: [], ahead: 1 }, 'k');
  assert.equal(onlyCommits.description, '1 unpushed commit(s)');
  assert.equal(onlyCommits.children.length, 0);
  assert.equal(buildChangesNode({ files: [], ahead: 0 }, 'k'), null);
  assert.equal(buildChangesNode(null, 'k'), null);
});

test('plugin ids never collide with the built-in nodes', () => {
  const names = ['changes', 'conflicts', 'sync-error', 'repo', 'project-customizations'];
  const cat = {
    plugins: names.map((name) => ({
      name,
      displayName: name,
      version: '',
      description: '',
      dir: `/repo/${name}`,
      children: [child(`${name}/skills/s`, 'skill')],
    })),
    warnings: [],
  };
  const tree = buildTree(cat, effective(cat, { enabled: [], excluded: [] }, []));
  const changesNode = buildChangesNode({ files: [{ path: 'a', status: 'modified' }], ahead: 0 }, 'k');
  const conflictsNode = buildConflictsNode([{ plugin: 'changes', rel: 'x', source: '/s', copy: '/c', holder: 'H' }], 'k');
  const top = [changesNode, conflictsNode, ...tree];
  const ids = [...top, ...top.flatMap((n) => n.children)].map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const n of tree) {
    assert.ok(!['changes', 'conflicts', 'sync-error'].includes(n.id));
    assert.ok(!n.id.startsWith('repo:'));
    assert.equal(n.id, `plugin:${n.key}`);
  }
});

test('a renamed change keeps its old path', () => {
  const node = buildChangesNode({
    files: [
      { path: 'skills/new.md', status: 'renamed', from: 'skills/old.md' },
      { path: 'a.md', status: 'modified' },
    ],
    ahead: 0,
  }, 'k');
  assert.equal(node.children[0].from, 'skills/old.md');
  assert.equal(node.children[0].tooltip, 'skills/old.md \u2192 skills/new.md');
  assert.ok(!('from' in node.children[1]));
  assert.equal(node.children[1].tooltip, 'a.md');
});

test('buildConflictsNode', () => {
  assert.equal(buildConflictsNode([], 'k'), null);
  const node = buildConflictsNode([
    { plugin: 'p', rel: 'skills/a/SKILL.md', source: 'S', copy: 'C', holder: 'H' },
    { plugin: 'p', rel: 'x.md', source: 'S2', copy: 'C2', holder: 'H' },
  ], 'k');
  assert.equal(node.id, 'conflicts:k');
  assert.equal(node.repo, 'k');
  assert.ok(node.children.every((c) => c.repo === 'k'));
  assert.equal(node.description, '2 file(s)');
  assert.deepEqual(node.children.map((c) => c.id), ['conflict:H|skills/a/SKILL.md', 'conflict:H|x.md']);
  assert.deepEqual(node.children.map((c) => c.label), ['SKILL.md', 'x.md']);
  assert.deepEqual(node.children.map((c) => c.description), ['p/skills/a', 'p']);
  assert.ok(node.children.every((c) => c.contextValue === 'conflict'));
  assert.deepEqual(
    node.children.map((c) => [c.rel, c.source, c.copy, c.holder]),
    [
      ['skills/a/SKILL.md', 'S', 'C', 'H'],
      ['x.md', 'S2', 'C2', 'H'],
    ],
  );
});

test('a managed copy conflict can come from an edit made on one side', () => {
  const node = buildConflictsNode([{ plugin: 'p', rel: 'x.md', source: 'S', copy: 'C', holder: 'H', managed: true }], 'k');
  assert.equal(node.tooltip, 'Files with unresolved edits from a plugin copy. Both versions are kept until you choose one.');
});

test('the tooltip of the Local changes node says the changes stay on one machine', () => {
  const changes = { files: [{ path: 'a.md', status: 'modified' }], ahead: 0 };
  const here = buildChangesNode(changes, 'k');
  assert.ok(here.tooltip.startsWith('Changes in the managed clone on this machine only:'), here.tooltip);
  assert.ok(here.tooltip.includes('Push to a new branch…'), here.tooltip);
  const remote = buildChangesNode(changes, 'k', 'gnosis');
  assert.ok(remote.tooltip.startsWith('Changes in the managed clone on gnosis only:'), remote.tooltip);
});

test('buildChangesNode with a read error', () => {
  const node = buildChangesNode({ files: [], ahead: 0, error: 'git status failed: boom' }, 'k');
  assert.equal(node.id, 'changes:k');
  assert.equal(node.repo, 'k');
  assert.equal(node.kind, 'changes');
  assert.equal(node.contextValue, 'changes.error');
  assert.deepEqual(node.children, []);
  assert.equal(node.tooltip, 'git status failed: boom');
  assert.equal(node.error, 'git status failed: boom');
  assert.equal(node.description, 'cannot be read: see the log');
});

const MANAGED = { key: 'k', name: 'team', kind: 'managed', source: 'u', branch: '', dir: 'D', duplicateOf: null, hiddenBy: null };
const LOCAL = { key: 'l', name: 'mine', kind: 'local', source: '/p/mine', branch: '', dir: '/p/mine', duplicateOf: null, hiddenBy: null };

test('repoStatus', () => {
  const idle = { syncing: false, lastResult: { kind: 'upToDate' } };
  const status = (desc, state) => {
    const s = repoStatus(desc, state);
    return [s.text, s.icon, s.problem];
  };
  assert.deepEqual(status({ ...MANAGED, duplicateOf: 'x' }, idle), ['listed twice: not loaded', 'warning', true]);
  // the first rule wins over a sync in progress
  assert.deepEqual(status({ ...MANAGED, duplicateOf: 'x' }, { ...idle, syncing: true }), [
    'listed twice: not loaded',
    'warning',
    true,
  ]);
  const hiddenLocal = { ...MANAGED, hiddenBy: { key: 'l', source: '/p/mine', reason: 'local' } };
  assert.deepEqual(status(hiddenLocal, idle), ['replaced by your local clone', 'circle-slash', false]);
  const hiddenName = { ...MANAGED, hiddenBy: { key: 'o', source: 'https://h/o.git', reason: 'name' } };
  assert.deepEqual(status(hiddenName, idle), ['same name as https://h/o.git: not loaded', 'warning', true]);
  assert.deepEqual(status(MANAGED, { syncing: true, lastResult: null }), ['updating…', 'sync~spin', false]);
  assert.deepEqual(status(LOCAL, idle), ['local clone', 'folder', false]);
  assert.deepEqual(status(LOCAL, { syncing: true }), ['updating…', 'sync~spin', false]);
  assert.deepEqual(status(MANAGED, { syncing: false, lastResult: null }), ['not synced yet', 'repo', false]);
  assert.deepEqual(status(MANAGED, { lastResult: { kind: 'conflict' } }), ['updates paused: conflict', 'warning', true]);
  assert.deepEqual(status(MANAGED, { lastResult: { kind: 'error', message: 'boom' } }), ['error: boom', 'warning', true]);
  assert.deepEqual(status(MANAGED, { lastResult: { kind: 'offline' } }), ['offline', 'debug-disconnect', false]);
  assert.deepEqual(status(MANAGED, { lastResult: { kind: 'busy' } }), ['another window is updating it', 'sync', false]);
  for (const kind of ['upToDate', 'updated', 'cloned', 'switched']) {
    assert.deepEqual(status(MANAGED, { lastResult: { kind } }), ['up to date', 'repo', false]);
  }
});

test('buildRepoNode', () => {
  const state = { lastResult: { kind: 'upToDate', head: 'abcdef1234' } };
  const node = buildRepoNode(MANAGED, state, [{ id: 'x' }]);
  assert.equal(node.id, 'repo:k');
  assert.equal(node.kind, 'repo');
  assert.equal(node.key, 'k');
  assert.equal(node.label, 'team');
  assert.equal(node.description, '');
  assert.equal(node.icon, 'repo');
  assert.equal(node.contextValue, 'repo.managed');
  assert.deepEqual(node.children, [{ id: 'x' }]);
  assert.ok(node.tooltip.startsWith("Repository: u\nBranch: team's default branch\nFolder: D"), node.tooltip);
  assert.ok(node.tooltip.includes('Folder: D'), node.tooltip);
  assert.ok(node.tooltip.includes('Commit: abcdef1'), node.tooltip);
  assert.ok(!node.tooltip.includes('Commit: abcdef12'), node.tooltip);
  assert.ok(node.tooltip.includes('State: up to date'), node.tooltip);
  assert.ok(!node.tooltip.includes('Last check'), node.tooltip);

  const checked = buildRepoNode({ ...MANAGED, branch: 'dev' }, { ...state, lastCheck: new Date(2026, 0, 2, 9, 5) }, []);
  assert.ok(checked.tooltip.startsWith('Repository: u\nBranch: dev\nFolder: D'), checked.tooltip);
  assert.ok(checked.tooltip.includes('Last check: 09:05'), checked.tooltip);

  const local = buildRepoNode(LOCAL, {}, []);
  assert.equal(local.contextValue, 'repo.local');
  assert.ok(local.tooltip.includes('Repository: /p/mine\n'), local.tooltip);
  assert.ok(!local.tooltip.includes('Branch'), local.tooltip);
  assert.ok(!local.tooltip.includes('default branch'), local.tooltip);
});

test('buildRepoNode shows the followed branch and the team default branch', () => {
  const up = { kind: 'upToDate' };
  const branchLine = (desc, state) => buildRepoNode(desc, state, []).tooltip.split('\n')[1];
  // no branch set: the default branch, named when it is known
  assert.equal(branchLine(MANAGED, { lastResult: up, defaultBranch: 'main' }), "Branch: main (team's default branch)");
  assert.equal(branchLine(MANAGED, { lastResult: up }), "Branch: team's default branch");
  // a branch set that is the default
  assert.equal(
    branchLine({ ...MANAGED, branch: 'main' }, { lastResult: up, defaultBranch: 'main' }),
    "Branch: main (team's default branch)",
  );
  // a branch set that is not
  assert.equal(
    branchLine({ ...MANAGED, branch: 'stable' }, { lastResult: up, defaultBranch: 'main' }),
    "Branch: stable (team's default branch: main)",
  );
  assert.equal(branchLine({ ...MANAGED, branch: 'stable' }, { lastResult: up }), 'Branch: stable');

  // the description starts with the branch only when it is not the default
  const description = (branch, defaultBranch) =>
    buildRepoNode({ ...MANAGED, branch }, { lastResult: up, defaultBranch }, []).description;
  assert.equal(description('stable', 'main'), 'stable');
  assert.equal(description('main', 'main'), '');
  assert.equal(description('stable', undefined), 'stable');
  assert.equal(description('', 'main'), '');
  const failed = buildRepoNode(
    { ...MANAGED, branch: 'stable' },
    { lastResult: { kind: 'error', message: 'boom' }, defaultBranch: 'main' },
    [],
  );
  assert.equal(failed.description, 'stable · error: boom');
  assert.equal(buildRepoNode(LOCAL, { lastResult: up }, []).description, 'local clone');
});

const DRAFTS = { key: 'drafts', name: 'drafts', kind: 'drafts', source: '/s/drafts', branch: '', dir: '/s/drafts', duplicateOf: null, hiddenBy: null };

test('drafts repository', () => {
  const idle = { syncing: false, lastResult: null };
  const s = repoStatus(DRAFTS, idle);
  assert.deepEqual([s.text, s.icon, s.problem], ['only on this machine', 'edit', false]);
  const u = repoStatus(DRAFTS, { syncing: true });
  assert.deepEqual([u.text, u.icon, u.problem], ['updating…', 'sync~spin', false]);
  const node = buildRepoNode(DRAFTS, idle, []);
  assert.equal(node.contextValue, 'repo.drafts');
  assert.ok(node.tooltip.split('\n')[0].startsWith('Drafts: '), node.tooltip);
  assert.ok(!node.tooltip.includes('Repository:'), node.tooltip);
});

test('buildTree of the drafts', () => {
  const project = { enabled: ['P2'], disabled: [] };
  const eff = effective(catalog, { enabled: ['P1'], excluded: [] }, project);
  const draft = buildTree(catalog, eff, { draft: true });
  assert.ok(draft.every((p) => p.contextValue === 'plugin.draft'));
  assert.ok(draft.every((p) => p.children.every((c) => c.contextValue === 'child.draft')));
  const plain = buildTree(catalog, eff);
  assert.deepEqual(plain.map((p) => p.contextValue), ['plugin', 'plugin', 'plugin']);
  assert.equal(plain[0].children[0].contextValue, 'child');
});

test('item rows say their kind', () => {
  const kinds = ['skill', 'rule', 'command', 'agent', 'mcp'];
  const cat = {
    plugins: [
      {
        name: 'K',
        displayName: 'K',
        version: '',
        description: '',
        dir: '/repo/K',
        children: kinds.map((k) => child(`K/${k}/x`, k)),
      },
    ],
    warnings: [],
  };
  const [k] = buildTree(cat, effective(cat, { enabled: ['K'], excluded: [] }, []));
  assert.deepEqual(k.children.map((c) => c.description), ['skill', 'rule', 'command', 'agent', 'MCP server']);
});

test('a skill and a plugin list their files as nested folder and file rows', () => {
  const pluginDir = path.join(path.sep, 'repo', 'F');
  const skillDir = path.join(pluginDir, 'skills', 's');
  const inSkill = (name) => ({ name, file: path.join(skillDir, ...name.split('/')) });
  const inScripts = (name) => ({ name, file: path.join(pluginDir, 'scripts', ...name.split('/')) });
  const skill = {
    ...child('F/skills/s', 'skill'),
    file: path.join(skillDir, 'SKILL.md'),
    files: [inSkill('references/deep/x.txt'), inSkill('references/api.md'), inSkill('forms.md')],
    moreFiles: true,
  };
  const cat = {
    plugins: [
      {
        name: 'F',
        displayName: 'F',
        version: '',
        description: '',
        dir: pluginDir,
        children: [skill],
        scripts: [inScripts('tools/helper'), inScripts('a.py')],
        moreScripts: true,
      },
      catalog.plugins[0],
    ],
    warnings: [],
  };
  const [f, p1] = buildTree(cat, effective(cat, { enabled: ['F'], excluded: [] }, []));
  const [skillRow, scriptsRow] = f.children;
  const rows = skillRow.children;
  assert.deepEqual(
    rows.map((r) => [r.id, r.kind, r.label]),
    [
      ['folder:F/skills/s:references', 'folder', 'references'],
      ['file:F/skills/s:forms.md', 'file', 'forms.md'],
      ['more:F/skills/s:', 'more', 'more files not shown'],
    ],
  );
  const [references, forms] = rows;
  assert.equal(references.tooltip, path.join(skillDir, 'references'));
  assert.deepEqual(
    references.children.map((r) => [r.id, r.kind, r.label]),
    [
      ['folder:F/skills/s:references%2Fdeep', 'folder', 'deep'],
      ['file:F/skills/s:references%2Fapi.md', 'file', 'api.md'],
    ],
  );
  const [deep, api] = references.children;
  assert.equal(deep.tooltip, path.join(skillDir, 'references', 'deep'));
  assert.deepEqual(
    deep.children.map((r) => [r.id, r.kind, r.label]),
    [['file:F/skills/s:references%2Fdeep%2Fx.txt', 'file', 'x.txt']],
  );
  assert.equal(api.file, path.join(skillDir, 'references', 'api.md'));
  assert.equal(api.tooltip, api.file);
  assert.equal(forms.file, path.join(skillDir, 'forms.md'));
  assert.equal(rows[2].file, undefined);
  for (const row of [...rows, ...references.children, ...deep.children]) {
    assert.equal(row.checked, undefined);
    assert.equal(row.contextValue, undefined);
  }

  assert.deepEqual([scriptsRow.id, scriptsRow.kind, scriptsRow.label], ['folder:F:scripts', 'folder', 'scripts']);
  assert.equal(scriptsRow.tooltip, path.join(pluginDir, 'scripts'));
  assert.deepEqual(
    scriptsRow.children.map((r) => [r.id, r.kind]),
    [
      ['folder:F:scripts%2Ftools', 'folder'],
      ['file:F:scripts%2Fa.py', 'file'],
      ['more:F:scripts', 'more'],
    ],
  );
  assert.deepEqual(
    scriptsRow.children[0].children.map((r) => [r.id, r.file]),
    [['file:F:scripts%2Ftools%2Fhelper', path.join(pluginDir, 'scripts', 'tools', 'helper')]],
  );
  assert.equal(scriptsRow.checked, undefined);

  assert.equal(p1.children.length, 3);
  assert.ok(!p1.children.some((r) => r.kind === 'folder'));
});

// A plugin F with one skill whose files are listed; `updates` as buildTree takes it (null: no update summary).
function skillWithFiles(names, updates) {
  const pluginDir = path.join(path.sep, 'repo', 'F');
  const skillDir = path.join(pluginDir, 'skills', 's');
  const skill = {
    ...child('F/skills/s', 'skill'),
    file: path.join(skillDir, 'SKILL.md'),
    files: names.map((name) => ({ name, file: path.join(skillDir, ...name.split('/')) })),
  };
  const cat = {
    plugins: [{ name: 'F', displayName: 'F', version: '', description: '', dir: pluginDir, children: [skill] }],
    warnings: [],
  };
  const [f] = buildTree(cat, effective(cat, { enabled: ['F'], excluded: [] }, []), { updates });
  return { skillRow: f.children[0], skillDir };
}

test('the files of an updated skill carry their own marks, and the skill row lists them', () => {
  const id = 'F/skills/s';
  const names = ['forms.md', 'checklist.md', 'references/api.md', 'references/b.md', 'new/one.md', 'new/deep/two.md'];
  const files = new Map([
    ['checklist.md', 'updated'],
    ['new/deep/two.md', 'new'],
    ['new/one.md', 'new'],
    ['old.md', 'deleted'],
    ['references/api.md', 'new'],
  ]);
  const now = new Date();
  const { skillRow, skillDir } = skillWithFiles(names, { marks: new Map([[id, 'updated']]), last: new Map(), now, files: new Map([[id, files]]) });
  assert.equal(skillRow.description, 'skill · updated');
  assert.ok(
    skillRow.tooltip.includes('Updated since you last looked: checklist.md, new/deep/two.md, new/one.md, old.md (deleted), references/api.md'),
  );
  const byLabel = (rows, label) => rows.find((r) => r.label === label);
  const checklist = byLabel(skillRow.children, 'checklist.md');
  assert.equal(checklist.mark, 'updated');
  assert.equal(checklist.description, 'updated');
  assert.equal(checklist.contextValue, 'skillFile.updated');
  assert.equal(checklist.item, id);
  assert.equal(checklist.rel, 'checklist.md');
  assert.equal(checklist.tooltip, `${path.join(skillDir, 'checklist.md')}\nUpdated since you last looked`);
  const forms = byLabel(skillRow.children, 'forms.md');
  assert.equal(forms.mark, null);
  assert.equal(forms.contextValue, 'skillFile');
  assert.equal(forms.description, undefined);
  assert.equal(forms.tooltip, path.join(skillDir, 'forms.md'));
  const references = byLabel(skillRow.children, 'references');
  assert.equal(references.mark, 'updated');
  assert.equal(references.description, 'updated');
  assert.equal(references.rel, 'references');
  assert.equal(references.item, id);
  assert.equal(byLabel(references.children, 'api.md').mark, 'new');
  assert.equal(byLabel(references.children, 'api.md').contextValue, 'skillFile.new');
  assert.equal(byLabel(references.children, 'b.md').mark, null);
  const added = byLabel(skillRow.children, 'new');
  assert.equal(added.mark, 'new');
  assert.equal(byLabel(added.children, 'deep').mark, 'new');
  assert.equal(byLabel(added.children, 'deep').rel, 'new/deep');
  // the list replaces the plain line; folder rows have no context value
  assert.equal(skillRow.tooltip.split('\n').includes('Updated since you last looked'), false);
  for (const folder of [references, added, byLabel(added.children, 'deep')]) {
    assert.equal(folder.contextValue, undefined);
  }
});

test('a new skill keeps unmarked file rows and its plain line, and an unmarked folder stays plain', () => {
  const id = 'F/skills/s';
  const { skillRow, skillDir } = skillWithFiles(['references/api.md', 'forms.md'], {
    marks: new Map([[id, 'new']]),
    last: new Map(),
    now: new Date(),
    files: new Map(),
  });
  assert.equal(skillRow.description, 'skill · new');
  assert.ok(skillRow.tooltip.split('\n').includes('New since you last looked'));
  const [references, forms] = skillRow.children;
  assert.equal(forms.mark, null);
  assert.equal(forms.contextValue, 'skillFile');
  assert.equal(references.mark, null);
  assert.equal(references.description, undefined);
  assert.equal(references.tooltip, path.join(skillDir, 'references'));
  assert.equal(references.contextValue, undefined);
});

test('the skill tooltip names five changed files and counts the rest', () => {
  const id = 'F/skills/s';
  const files = new Map(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => [`${n}.md`, 'updated']));
  const { skillRow } = skillWithFiles([], { marks: new Map([[id, 'updated']]), last: new Map(), now: new Date(), files: new Map([[id, files]]) });
  assert.ok(skillRow.tooltip.includes('Updated since you last looked: a.md, b.md, c.md, d.md, e.md and 2 more'));
});

test('an updated skill without file marks, or without an update summary, keeps plain file rows', () => {
  const id = 'F/skills/s';
  const { skillRow } = skillWithFiles(['forms.md'], { marks: new Map([[id, 'updated']]), last: new Map(), now: new Date(), files: new Map() });
  assert.equal(skillRow.children[0].contextValue, 'skillFile');
  assert.equal(skillRow.children[0].mark, null);
  assert.ok(skillRow.tooltip.split('\n').includes('Updated since you last looked'));
  const plain = skillWithFiles(['forms.md'], null).skillRow.children[0];
  assert.equal(plain.contextValue, undefined);
  assert.equal(plain.mark, undefined);
  assert.equal(plain.item, undefined);
});

test('buildTree with the update summary', () => {
  const now = new Date(2026, 10, 26, 12, 0, 0);
  const commit = (author, hoursAgo) => ({ author, date: new Date(now.getTime() - hoursAgo * 3600 * 1000).toISOString() });
  const updates = {
    marks: new Map([
      ['P1/skills/s1', 'updated'],
      ['P1/rules/r1.mdc', 'new'],
    ]),
    last: new Map([
      ['P1/skills/s1', commit('Alice', 2)],
      ['P1', commit('Bob', 3)],
    ]),
    now,
  };
  const project = { enabled: ['P1/skills/s1'], disabled: [] };
  const eff = effective(catalog, { enabled: ['P1'], excluded: [] }, project);
  const [p1, p2] = buildTree(catalog, eff, { updates });
  const [s1, s2, r1] = p1.children;
  assert.equal(s1.description, 'skill · updated');
  assert.equal(s1.mark, 'updated');
  assert.equal(r1.description, 'rule · new');
  assert.equal(r1.mark, 'new');
  assert.equal(s2.description, 'skill');
  assert.equal(s2.mark, null);
  assert.equal(
    s1.tooltip,
    's1\nLast changed by Alice, 2 hours ago (2026-11-26 10:00)\nUpdated since you last looked',
  );
  assert.equal(r1.tooltip, 'r1.mdc\nNew since you last looked');
  assert.equal(s2.tooltip, 's2');
  assert.equal(p1.description, 'v1.0.0 · 1 new · 1 updated');
  assert.equal(
    p1.tooltip,
    'First\nLast changed by Bob, 3 hours ago (2026-11-26 09:00)',
  );
  assert.equal(p2.description, '');
  assert.equal(p2.tooltip, 'P2');

  // a partial selection keeps its count before the marks
  const partial = effective(catalog, { enabled: ['P1'], excluded: ['P1/skills/s2'] }, []);
  const partialActive = new Set([...partial.values()].flatMap((e) => [...e.included]));
  assert.equal(buildTree(catalog, partial, { updates, active: partialActive })[0].description, 'v1.0.0 · 2/3 · 1 new · 1 updated');
  const onlyUpdated = { ...updates, marks: new Map([['P1/skills/s1', 'updated']]) };
  assert.equal(buildTree(catalog, partial, { updates: onlyUpdated, active: partialActive })[0].description, 'v1.0.0 · 2/3 · 1 updated');

  // without the summary the nodes are as they were
  const [plain] = buildTree(catalog, effective(catalog, { enabled: ['P1'], excluded: [] }, []));
  assert.equal(plain.description, 'v1.0.0');
  assert.equal(plain.tooltip, 'First');
  assert.ok(plain.children.every((c) => c.mark === null && c.description === c.kind));
});

test('buildRepoNode with the update summary', () => {
  const state = { lastResult: { kind: 'upToDate' } };
  const node = buildRepoNode(MANAGED, state, [], { new: 2, updated: 1, removed: 0 });
  assert.equal(node.description, '2 new · 1 updated');
  const lines = node.tooltip.split('\n');
  assert.equal(lines[lines.length - 2], 'Since you last looked: 2 new, 1 updated (What changed)');
  assert.equal(lines[lines.length - 1], 'State: up to date');
  const removed = buildRepoNode(MANAGED, state, [], { new: 0, updated: 0, removed: 1 });
  assert.equal(removed.description, '1 removed');
  const none = buildRepoNode(MANAGED, state, [], { new: 0, updated: 0, removed: 0 });
  assert.equal(none.description, '');
  assert.ok(!none.tooltip.includes('Since you last looked'), none.tooltip);
  assert.equal(buildRepoNode(MANAGED, state, []).description, '');
});

test('itemDecoration', () => {
  assert.equal(itemDecoration(null), null);
  assert.deepEqual(itemDecoration('new'), {
    badge: 'N',
    color: 'teamPlugins.newItemForeground',
  });
  assert.deepEqual(itemDecoration('updated'), {
    badge: 'M',
    color: 'teamPlugins.updatedItemForeground',
  });
});

// ---- problems (lib/checks.js) ------------------------------------------------------------------------------------

const problem = (severity, line, message = 'm') => ({ file: '/x/f.md', line, severity, message });

test('an item with problems says so and has a worst severity', () => {
  const cat = {
    plugins: [
      {
        name: 'P',
        displayName: 'P',
        version: '',
        description: '',
        dir: '/repo/P',
        children: [
          { ...child('P/skills/a', 'skill'), problems: [problem('error', 3, 'broken')] },
          { ...child('P/skills/b', 'skill'), problems: [problem('warning', 1, 'w1'), problem('warning', 0, 'w2')] },
          child('P/skills/c', 'skill'),
        ],
      },
    ],
  };
  const [p] = buildTree(cat, effective(cat, { enabled: ['P'], excluded: [] }, []));
  const [a, b, c] = p.children;
  assert.equal(a.problem, 'error');
  assert.equal(a.description, 'problem · skill');
  assert.ok(a.tooltip.includes('Problem (line 3): broken'), a.tooltip);
  assert.deepEqual(a.problems, [problem('error', 3, 'broken')]);
  assert.equal(b.problem, 'warning');
  assert.equal(b.description, '2 problems · skill');
  assert.ok(b.tooltip.includes('Problem (line 1): w1\nProblem: w2'), b.tooltip);
  assert.equal(c.problem, null);
  assert.equal(c.description, 'skill');
  assert.deepEqual(c.problems, []);
  assert.equal(p.itemProblems, 3);
  assert.equal(p.problem, 'error');
  assert.equal(p.description, '3 problems');
  assert.ok(p.tooltip.includes('2 item(s) with problems'), p.tooltip);
});

test('a plugin counts its own problems and its items', () => {
  const cat = {
    plugins: [
      {
        name: 'P',
        displayName: 'P',
        version: '1.0.0',
        description: 'Desc',
        dir: '/repo/P',
        problems: [problem('warning', 0, 'own')],
        children: [{ ...child('P/skills/a', 'skill'), problems: [problem('error', 2, 'item')] }],
      },
      { name: 'Q', displayName: 'Q', version: '', description: '', dir: '/repo/Q', children: [child('Q/skills/b', 'skill')] },
      {
        name: 'R',
        displayName: 'R',
        version: '',
        description: '',
        dir: '/repo/R',
        problems: [problem('warning', 4, 'only')],
        children: [],
      },
    ],
  };
  const [p, q, r] = buildTree(cat, effective(cat, { enabled: [], excluded: [] }, []));
  assert.equal(p.description, 'v1.0.0 · 2 problems');
  assert.equal(p.problem, 'error');
  assert.equal(p.itemProblems, 1);
  assert.equal(p.tooltip, 'Desc\nProblem: own\n1 item(s) with problems');
  assert.equal(q.problem, null);
  assert.equal(q.description, '');
  assert.equal(q.tooltip, 'Q');
  assert.deepEqual(q.problems, []);
  assert.equal(q.itemProblems, 0);
  assert.equal(r.problem, 'warning');
  assert.equal(r.description, '1 problem');
  assert.equal(r.tooltip, 'R\nProblem (line 4): only');
});

test('buildRepoNode shows the problems of the repository', () => {
  const state = { lastResult: { kind: 'upToDate', head: 'abcdef1234' } };
  const one = buildRepoNode(MANAGED, state, [], undefined, [problem('error', 0, 'bad list')]);
  assert.equal(one.description, '1 problem');
  assert.ok(one.tooltip.includes('Problem: bad list\nState: up to date'), one.tooltip);
  const two = buildRepoNode(MANAGED, state, [], { new: 1, updated: 0, removed: 0 }, [
    problem('error', 2, 'a'),
    problem('warning', 0, 'b'),
  ]);
  assert.equal(two.description, '1 new · 2 problems');
  assert.ok(two.tooltip.includes('Problem (line 2): a\nProblem: b\nState: up to date'), two.tooltip);
  assert.equal(buildRepoNode(MANAGED, state, [], undefined, []).description, '');
  assert.equal(buildRepoNode(MANAGED, state, []).description, '');
});

const withContext = (id, kind, apply, chars) => ({ ...child(id, kind), context: { apply, chars } });
const costCatalog = {
  plugins: [
    {
      name: 'C',
      displayName: 'C',
      version: '1.0',
      description: 'Cost',
      dir: '/repo/C',
      children: [
        withContext('C/skills/a', 'skill', 'description', 60),
        withContext('C/skills/b', 'skill', 'description', 59),
        withContext('C/rules/r.mdc', 'rule', 'always', 42),
      ],
    },
    {
      name: 'D',
      displayName: 'D',
      version: '1.0',
      description: 'Mixed',
      dir: '/repo/D',
      children: [withContext('D/skills/a', 'skill', 'description', 60), child('D/commands/c.md', 'command')],
    },
  ],
  warnings: [],
};

test('the tree shows what a selection costs in the context', () => {
  const ALL = '~41 tokens (1 always-applied rule ~11, 2 descriptions ~30)';
  const activeOf = (eff) => new Set([...eff.values()].flatMap((e) => [...e.included]));
  const effAll = effective(costCatalog, { enabled: ['C'], excluded: [] }, []);
  const [c] = buildTree(costCatalog, effAll, { active: activeOf(effAll) });
  assert.equal(c.description, 'v1.0 · ~41 tokens');
  assert.equal(c.tooltip, `Cost\nIn every chat: ${ALL}`);
  const [a, , r] = c.children;
  assert.equal(r.description, 'rule · always');
  assert.equal(r.tooltip, 'r.mdc\nApplies always: the whole rule is in every chat (~11 tokens)');
  assert.equal(a.description, 'skill');
  assert.equal(a.tooltip, 'a\nIn every chat: its description (~15 tokens)');

  // not enabled: no tokens in the row, the tooltip says what enabling it would cost
  const [off] = buildTree(costCatalog, effective(costCatalog, { enabled: [], excluded: [] }, []), { active: new Set() });
  assert.equal(off.description, 'v1.0');
  assert.equal(off.tooltip, `Cost\nIf enabled, in every chat: ${ALL}`);

  // partial: only the delivered items count
  const effPart = effective(costCatalog, { enabled: ['C/skills/a'], excluded: [] }, []);
  const [part] = buildTree(costCatalog, effPart, { active: activeOf(effPart) });
  assert.equal(part.description, 'v1.0 · 1/3 · ~15 tokens');
  assert.equal(part.tooltip, 'Cost\nIn every chat: ~15 tokens (1 description ~15)');

  // partial with only an item that has no context delivered
  const effCmd = effective(costCatalog, { enabled: ['D/commands/c.md'], excluded: [] }, []);
  const [, d] = buildTree(costCatalog, effCmd, { active: activeOf(effCmd) });
  assert.equal(d.description, 'v1.0 · 1/2');
  assert.equal(d.tooltip, 'Mixed\nIn every chat: nothing');
});

test('the cost lines come before the update lines', () => {
  const now = new Date(2026, 10, 26, 12, 0, 0);
  const updates = { marks: new Map([['C/rules/r.mdc', 'new']]), last: new Map(), now };
  const effAll = effective(costCatalog, { enabled: ['C'], excluded: [] }, []);
  const active = new Set([...effAll.values()].flatMap((e) => [...e.included]));
  const [c] = buildTree(costCatalog, effAll, { updates, active });
  assert.equal(c.description, 'v1.0 · ~41 tokens · 1 new');
  assert.equal(c.children[2].description, 'rule · always · new');
  assert.equal(
    c.children[2].tooltip,
    'r.mdc\nApplies always: the whole rule is in every chat (~11 tokens)\nNew since you last looked',
  );
});

test('buildRepoNode shows project branch override in description, contextValue and tooltip', () => {
  const state = { lastResult: { kind: 'upToDate' }, defaultBranch: 'main' };
  const pinned = buildRepoNode({ ...MANAGED, branch: 'stable', projectBranch: 'stable' }, state, []);
  assert.equal(pinned.description, 'stable (project)');
  assert.equal(pinned.contextValue, 'repo.managed.projectBranch.otherBranch');
  assert.ok(
    pinned.tooltip.includes("Branch: stable (set in this project; team's default branch: main)"),
    pinned.tooltip,
  );

  // pinning the default branch in a project is still shown in description and tooltip
  const pinnedDefault = buildRepoNode({ ...MANAGED, branch: 'main', projectBranch: 'main' }, state, []);
  assert.equal(pinnedDefault.description, 'main (project)');
  assert.equal(pinnedDefault.contextValue, 'repo.managed.projectBranch');
  assert.ok(
    pinnedDefault.tooltip.includes("Branch: main (set in this project; team's default branch)"),
    pinnedDefault.tooltip,
  );

  // default branch unknown
  const unknownDefault = buildRepoNode(
    { ...MANAGED, branch: 'stable', projectBranch: 'stable' },
    { lastResult: { kind: 'upToDate' } },
    [],
  );
  assert.ok(unknownDefault.tooltip.includes('Branch: stable (set in this project)'), unknownDefault.tooltip);
});

test('buildRepoNode context value tells the branch actions apart', () => {
  const up = { lastResult: { kind: 'upToDate' } };
  const GITHUB = 'https://github.com/o/r.git';
  const context = (desc, state) => buildRepoNode({ ...MANAGED, ...desc }, { ...up, ...state }, []).contextValue;
  // another branch than the known default: Merge default branch; Open pull request only for a host with a known page
  assert.equal(context({ branch: 'stable' }, { defaultBranch: 'main' }), 'repo.managed.otherBranch');
  assert.equal(
    context({ branch: 'stable', url: GITHUB }, { defaultBranch: 'main' }),
    'repo.managed.otherBranch.pullRequest',
  );
  assert.equal(
    context({ branch: 'stable', projectBranch: 'stable', url: GITHUB }, { defaultBranch: 'main' }),
    'repo.managed.projectBranch.otherBranch.pullRequest',
  );
  // the default branch is unknown, or it is the followed one: neither action
  assert.equal(context({ branch: 'stable', url: GITHUB }, {}), 'repo.managed');
  assert.equal(context({ branch: 'main', url: GITHUB }, { defaultBranch: 'main' }), 'repo.managed');
  assert.equal(context({ branch: '', url: GITHUB }, { defaultBranch: 'main' }), 'repo.managed');
  assert.equal(
    context({ branch: 'main', projectBranch: 'main', url: GITHUB }, { defaultBranch: 'main' }),
    'repo.managed.projectBranch',
  );
});

test('buildRepositoryTree leaves the welcome view empty without repositories or customizations', () => {
  assert.deepEqual(buildRepositoryTree(), { roots: [], pluginNodes: [] });
});

test('buildRepositoryTree root and child ordering, pluginNodes, machine tooltip, counts and problems', () => {
  const desc = { ...MANAGED, key: 'team-1', name: 'team', source: 'https://h/org/team.git' };
  const skill = {
    id: 'team:review/skills/code-review',
    kind: 'skill',
    name: 'code-review',
    file: '/repo/review/skills/code-review/SKILL.md',
    description: '',
    files: [{ name: 'checklist.md', file: '/repo/review/skills/code-review/checklist.md' }],
  };
  const plugin = {
    repoKey: 'team-1',
    name: 'team:review',
    displayName: 'review',
    version: '1.0.0',
    description: '',
    dir: '/repo/review',
    children: [skill],
  };
  const cat = { plugins: [plugin] };
  const project = { enabled: ['team:review/skills/code-review'], disabled: [] };
  const eff = effective(cat, { enabled: [], excluded: [] }, project);
  const states = new Map([
    [
      'team-1',
      {
        lastResult: { kind: 'upToDate' },
        changes: { files: [{ status: 'M', path: 'review/skills/code-review/SKILL.md' }], ahead: 0 },
        updates: {
          marks: new Map(),
          last: new Map(),
          files: new Map(),
          counts: { new: 2, updated: 1, removed: 0 },
        },
      },
    ],
  ]);
  const catalogs = new Map([
    ['team-1', { problems: [{ severity: 'error', line: 0, file: '/repo/marketplace.json', message: 'Bad manifest' }] }],
  ]);
  const conflicts = [
    { repo: 'team-1', plugin: 'team:review', rel: 'skills/code-review/SKILL.md', copy: '/c/SKILL.md', source: '/s/SKILL.md' },
  ];
  const { roots, pluginNodes } = buildRepositoryTree({
    descs: [desc],
    catalog: cat,
    catalogs,
    states,
    eff,
    active: new Set([skill.id]),
    conflicts,
    machine: 'devbox',
  });

  assert.deepEqual(
    roots.map((r) => r.id),
    ['repo:team-1', 'add-repository'],
  );
  assert.equal(roots[1].label, 'Add repository…');
  const repoNode = roots[0];
  assert.deepEqual(
    repoNode.children.map((c) => c.id),
    ['conflicts:team-1', 'changes:team-1', 'plugin:team:review'],
  );
  assert.ok(repoNode.children[1].tooltip.includes('devbox'), repoNode.children[1].tooltip);
  assert.equal(pluginNodes.length, 1);
  assert.equal(pluginNodes[0].id, 'plugin:team:review');
  assert.equal(pluginNodes[0].children[0].id, 'item:team:review/skills/code-review');
  assert.equal(pluginNodes[0].children[0].children[0].label, 'checklist.md');
  assert.equal(pluginNodes[0].checked, true);
  assert.equal(repoNode.description, '1/1 · 1 local change · 2 new · 1 updated · 1 problem');
  assert.ok(repoNode.tooltip.includes('Bad manifest'), repoNode.tooltip);
});

test('buildRepositoryTree drafts handling', () => {
  const draftsDesc = { key: 'drafts', kind: 'drafts', name: 'Drafts', source: '/storage/drafts' };

  // Empty drafts (no plugins, no conflicts) is omitted, while other repos stay in order
  const empty = buildRepositoryTree({
    descs: [draftsDesc],
    catalog: { plugins: [] },
  });
  assert.deepEqual(empty.roots, []);
  assert.deepEqual(empty.pluginNodes, []);

  const first = { ...MANAGED, key: 'r1', name: 'first', source: 'https://h/org/first.git' };
  const second = { ...MANAGED, key: 'r2', name: 'second', source: 'https://h/org/second.git' };
  const mixed = buildRepositoryTree({
    descs: [first, draftsDesc, second],
    catalog: { plugins: [] },
  });
  assert.deepEqual(
    mixed.roots.map((r) => r.id),
    ['repo:r1', 'repo:r2', 'add-repository'],
  );

  // Drafts with a plugin is shown, has .draft contextValues, and ignores state.updates
  const plugin = {
    repoKey: 'drafts',
    name: 'Drafts:p1',
    displayName: 'p1',
    version: '',
    description: '',
    dir: '/storage/drafts/p1',
    children: [child('Drafts:p1/skills/s1', 'skill')],
  };
  const cat = { plugins: [plugin] };
  const eff = effective(cat, { enabled: ['Drafts:p1'], excluded: [] }, { enabled: [], disabled: [] });
  const states = new Map([
    [
      'drafts',
      {
        updates: {
          marks: new Map([['p1/skills/s1', 'new']]),
          last: new Map(),
          files: new Map(),
          counts: { new: 1, updated: 0, removed: 0 },
        },
      },
    ],
  ]);
  const withPlugin = buildRepositoryTree({
    descs: [draftsDesc],
    catalog: cat,
    states,
    eff,
  });
  assert.equal(withPlugin.roots.length, 2);
  assert.equal(withPlugin.roots[0].id, 'repo:drafts');
  assert.ok(!withPlugin.roots[0].description.includes('1 new'), withPlugin.roots[0].description);
  assert.equal(withPlugin.pluginNodes.length, 1);
  assert.ok(withPlugin.pluginNodes[0].contextValue.includes('.draft'), withPlugin.pluginNodes[0].contextValue);
  assert.ok(withPlugin.pluginNodes[0].children[0].contextValue.includes('.draft'));
  assert.equal(withPlugin.pluginNodes[0].children[0].mark, null);

  // Drafts with no plugins but a conflict stays visible with conflicts:drafts
  const withConflict = buildRepositoryTree({
    descs: [draftsDesc],
    catalog: { plugins: [] },
    conflicts: [{ repo: 'drafts', plugin: 'Drafts:p1', rel: 'SKILL.md', copy: '/c', source: '/s' }],
  });
  assert.equal(withConflict.roots.length, 2);
  assert.deepEqual(
    withConflict.roots[0].children.map((c) => c.id),
    ['conflicts:drafts'],
  );
});

test('buildRepositoryTree duplicate and shadowed repositories', () => {
  const dupDesc = {
    ...MANAGED,
    key: 'dup-1',
    name: '',
    source: 'https://h/org/dup.git',
    duplicateOf: 'https://h/org/orig.git',
  };
  const hiddenLocal = {
    ...MANAGED,
    key: 'hid-local',
    name: 'team',
    source: 'https://h/org/team.git',
    hiddenBy: { reason: 'local', source: '/local/team' },
  };
  const hiddenName = {
    ...MANAGED,
    key: 'hid-name',
    name: 'team',
    source: 'https://h/org/team2.git',
    hiddenBy: { reason: 'name', source: 'https://h/org/team.git' },
  };
  const mkPlugin = (repoKey, name) => ({
    repoKey,
    name,
    displayName: name,
    version: '',
    description: '',
    dir: `/repo/${repoKey}`,
    children: [],
  });
  const cat = {
    plugins: [mkPlugin('dup-1', 'dup:p1'), mkPlugin('hid-local', 'team:p2'), mkPlugin('hid-name', 'team:p3')],
  };
  const states = new Map(
    ['dup-1', 'hid-local', 'hid-name'].map((k) => [
      k,
      {
        lastResult: { kind: 'upToDate' },
        updates: { marks: new Map(), last: new Map(), files: new Map(), counts: { new: 3, updated: 0, removed: 0 } },
      },
    ]),
  );
  const catalogs = new Map(
    ['dup-1', 'hid-local', 'hid-name'].map((k) => [
      k,
      { problems: [{ severity: 'error', line: 0, file: '/repo/marketplace.json', message: 'Hidden problem' }] },
    ]),
  );
  const { roots, pluginNodes } = buildRepositoryTree({
    descs: [dupDesc, hiddenLocal, hiddenName],
    catalog: cat,
    catalogs,
    states,
  });

  assert.deepEqual(
    roots.map((r) => r.id),
    ['repo:dup-1', 'repo:hid-local', 'repo:hid-name', 'add-repository'],
  );
  assert.equal(roots[0].label, 'dup');
  for (const r of roots.slice(0, -1)) {
    assert.deepEqual(r.children, []);
    assert.ok(!r.description.includes('3 new'), r.description);
    assert.ok(!r.tooltip.includes('Hidden problem'), r.tooltip);
  }
  assert.deepEqual(pluginNodes, []);
});

test('buildRepositoryTree sync-error fallback', () => {
  const desc = { ...MANAGED, key: 'r1', name: 'team' };
  const run = (lastResult, plugins = []) =>
    buildRepositoryTree({
      descs: [desc],
      catalog: { plugins },
      states: new Map([['r1', { lastResult }]]),
    }).roots[0].children;

  assert.deepEqual(run({ kind: 'error', message: 'boom' }), [
    {
      id: 'sync-error:r1',
      kind: 'error',
      label: 'Sync failed: boom',
      description: '',
      tooltip: 'boom',
      contextValue: 'error',
      children: [],
    },
  ]);

  const offlineChildren = run({ kind: 'offline', message: 'no network' });
  assert.equal(offlineChildren.length, 1);
  assert.equal(offlineChildren[0].id, 'sync-error:r1');
  assert.equal(offlineChildren[0].label, 'Sync failed: no network');

  const plugin = { repoKey: 'r1', name: 'team:p1', displayName: 'p1', version: '', description: '', dir: '/r', children: [] };
  assert.deepEqual(
    run({ kind: 'error', message: 'boom' }, [plugin]).map((c) => c.id),
    ['plugin:team:p1'],
  );
  assert.deepEqual(
    run({ kind: 'offline', message: 'no network' }, [plugin]).map((c) => c.id),
    ['plugin:team:p1'],
  );

  assert.deepEqual(run({ kind: 'upToDate' }), []);
  assert.deepEqual(run({ kind: 'conflict' }), []);

  // Inactive (duplicate or shadowed) repos keep the sync-error fallback when lastResult is error/offline
  const inactive = { ...MANAGED, key: 'hid-1', name: 'team', hiddenBy: { reason: 'local', source: '/local/team' } };
  const inactiveChildren = buildRepositoryTree({
    descs: [inactive],
    catalog: { plugins: [{ ...plugin, repoKey: 'hid-1' }] },
    states: new Map([['hid-1', { lastResult: { kind: 'error', message: 'stale error' } }]]),
  }).roots[0].children;
  assert.deepEqual(
    inactiveChildren.map((c) => [c.id, c.label]),
    [['sync-error:hid-1', 'Sync failed: stale error']],
  );
});

test('buildRepositoryTree scopes updates per repository without mutating inputs', () => {
  const alphaDesc = { ...MANAGED, key: 'alpha-1', name: 'alpha', source: 'https://h/org/alpha.git' };
  const betaDesc = { ...MANAGED, key: 'beta-1', name: 'beta', source: 'https://h/org/beta.git' };
  const mkPlugin = (repoKey, repoName) => ({
    repoKey,
    name: `${repoName}:review`,
    displayName: 'review',
    version: '',
    description: '',
    dir: `/repo/${repoName}/review`,
    children: [
      {
        id: `${repoName}:review/skills/code-review`,
        kind: 'skill',
        name: 'code-review',
        file: `/repo/${repoName}/review/skills/code-review/SKILL.md`,
        description: '',
        files: [{ name: 'checklist.md', file: `/repo/${repoName}/review/skills/code-review/checklist.md` }],
      },
    ],
  });
  const cat = { plugins: [mkPlugin('alpha-1', 'alpha'), mkPlugin('beta-1', 'beta')] };
  const eff = effective(cat, { enabled: ['alpha:review', 'beta:review'], excluded: [] }, { enabled: [], disabled: [] });
  const now = new Date('2026-12-10T12:00:00Z');
  const aliceCommit = { author: 'Alice', date: '2026-12-10T11:00:00Z' };
  const bobCommit = { author: 'Bob', date: '2026-12-10T10:00:00Z' };

  const alphaSummary = {
    marks: new Map([['review/skills/code-review', 'updated']]),
    last: new Map([
      ['review', aliceCommit],
      ['review/skills/code-review', aliceCommit],
    ]),
    files: new Map([['review/skills/code-review', new Map([['checklist.md', { mark: 'updated' }]])]]),
    counts: { new: 0, updated: 1, removed: 0 },
  };
  const betaSummary = {
    marks: new Map([['review/skills/code-review', 'new']]),
    last: new Map([
      ['review', bobCommit],
      ['review/skills/code-review', bobCommit],
    ]),
    files: new Map(),
    counts: { new: 1, updated: 0, removed: 0 },
  };
  const states = new Map([
    ['alpha-1', { lastResult: { kind: 'upToDate' }, updates: alphaSummary }],
    ['beta-1', { lastResult: { kind: 'upToDate' }, updates: betaSummary }],
  ]);

  const { roots } = buildRepositoryTree({
    descs: [alphaDesc, betaDesc],
    catalog: cat,
    states,
    eff,
    now,
  });

  const [alphaRepo, betaRepo] = roots;
  assert.ok(alphaRepo.description.includes('1 updated'), alphaRepo.description);
  assert.ok(betaRepo.description.includes('1 new'), betaRepo.description);

  const alphaPlugin = alphaRepo.children[0];
  const betaPlugin = betaRepo.children[0];
  assert.ok(alphaPlugin.tooltip.includes('Last changed by Alice, 1 hour ago'), alphaPlugin.tooltip);
  assert.ok(betaPlugin.tooltip.includes('Last changed by Bob, 2 hours ago'), betaPlugin.tooltip);

  const alphaSkill = alphaPlugin.children[0];
  const betaSkill = betaPlugin.children[0];
  assert.equal(alphaSkill.mark, 'updated');
  assert.ok(alphaSkill.tooltip.includes('Last changed by Alice, 1 hour ago'), alphaSkill.tooltip);
  assert.equal(alphaSkill.children[0].mark, 'updated');

  assert.equal(betaSkill.mark, 'new');
  assert.ok(betaSkill.tooltip.includes('Last changed by Bob, 2 hours ago'), betaSkill.tooltip);
  assert.equal(betaSkill.children[0].mark, null);

  // Input summaries were not mutated
  assert.deepEqual([...alphaSummary.marks.keys()], ['review/skills/code-review']);
  assert.deepEqual([...alphaSummary.last.keys()], ['review', 'review/skills/code-review']);
  assert.deepEqual([...alphaSummary.files.keys()], ['review/skills/code-review']);
  assert.deepEqual([...betaSummary.marks.keys()], ['review/skills/code-review']);
  assert.deepEqual([...betaSummary.last.keys()], ['review', 'review/skills/code-review']);
  assert.deepEqual([...betaSummary.files.keys()], []);
});

test('repoStatus and the repository tooltip for an update that waits', () => {
  const items = [{ kind: 'mcp', name: 'tickets', pluginName: 'review', whole: false }];
  const state = { lastResult: { kind: 'waiting', head: 'abc1234', items } };
  const s = repoStatus(MANAGED, state);
  assert.deepEqual([s.text, s.icon, s.problem], ['Update available', 'cloud-download', false]);
  const node = buildRepoNode(MANAGED, state, [], { plugins: 0, items: 0 }, []);
  assert.match(node.tooltip, /Waiting: it will pause MCP server tickets\. Sync now installs it\./);
});

test('paused rows: unticked, marked and not counted, and the plugin stays ticked as before the pauses', () => {
  const { applyPauses } = require('../lib/pausing');
  const raw = effective(catalog, { enabled: ['P1', 'P2'], excluded: [] }, {});
  const paused = new Map([
    ['P1/skills/s1', { id: 'P1/skills/s1', plugin: 'P1', kind: 'skill', reason: 'changed', whole: false }],
    ['P1/rules/r1.mdc', { id: 'P1/rules/r1.mdc', plugin: 'P1', kind: 'rule', reason: 'added', whole: false }],
  ]);
  const eff = applyPauses(raw, paused);
  const active = new Set([...eff.values()].flatMap((e) => [...e.included]));
  const [p1, p2] = buildTree(catalog, eff, { paused, active });
  assert.equal(p1.checked, true);
  assert.equal(p1.partial, false);
  assert.ok(p1.description.split(' · ').includes(`${p1.children.length - 2}/${p1.children.length}`), p1.description);
  assert.match(p1.description, /2 paused/);
  assert.equal(p1.checkboxTooltip, '');
  assert.equal(p1.contextValue, 'plugin');
  assert.equal(p1.children[0].checked, false);
  assert.equal(p1.children[0].contextValue, 'child.paused');
  assert.match(p1.children[0].description, /^Paused: changed by update · /);
  assert.match(p1.children[0].tooltip, /An update changed code/);
  assert.deepEqual(p1.children[0].paused, { reason: 'changed', whole: false });
  assert.match(p1.children[2].description, /^Paused: added by update · /);
  assert.equal(p1.children[2].contextValue, 'child.paused');
  assert.equal(p1.children[1].checked, true);
  assert.equal(p1.children[1].paused, null);
  assert.equal(p1.children[1].contextValue, 'child');
  assert.equal(p2.description, '');
});

// A plugin P with the skill s (files run.sh, notes.md), scripts/x.sh, and the scripts of its commit, `rels` of them paused.
function scriptTree(rels, { updates = null, moreScripts = false } = {}) {
  const { applyPauses } = require('../lib/pausing');
  const dir = path.join(path.sep, 'repo', 'P');
  const at = (rel) => path.join(dir, ...rel.split('/'));
  const skill = {
    ...child('P/skills/s', 'skill'),
    file: at('skills/s/SKILL.md'),
    files: ['lib/run.sh', 'notes.md'].map((name) => ({ name, file: at(`skills/s/${name}`) })),
  };
  const plugin = {
    name: 'P', displayName: 'P', version: '', description: '', dir, children: [skill],
    scripts: [{ name: 'x.sh', file: at('scripts/x.sh') }], moreScripts,
  };
  const cat = { plugins: [plugin], warnings: [] };
  const inSkill = (rel) => (rel.startsWith('skills/s/') ? 'P/skills/s' : null);
  const all = ['go.sh', 'hooks/notify.sh', 'scripts/x.sh', 'skills/s/lib/run.sh', '.tools/hidden.sh', 'node_modules/a/b.js', 'scripts/past-limit.sh'];
  const paused = new Map(
    rels.map((rel) => [
      `P/script/${rel}`,
      {
        id: `P/script/${rel}`, plugin: 'P', pluginName: 'P', kind: 'script', name: path.posix.basename(rel), rel, skill: inSkill(rel),
        reason: rel === 'go.sh' ? 'added' : 'changed', whole: false,
      },
    ]),
  );
  const eff = applyPauses(effective(cat, { enabled: ['P'], excluded: [] }, {}), paused);
  const [root] = buildTree(cat, eff, { paused, updates, scripts: new Map([['P', all.map((rel) => ({ rel, skill: inSkill(rel) }))]]) });
  const rows = new Map();
  const walk = (nodes) => nodes.forEach((n) => { rows.set(n.id, n); walk(n.children); });
  walk([root]);
  return { root, rows };
}

test('a paused script is paused on the row its file always has', () => {
  const before = scriptTree([]);
  assert.deepEqual([...before.rows.keys()], [
    'plugin:P',
    'item:P/skills/s',
    'folder:P/skills/s:lib',
    'file:P/skills/s:lib%2Frun.sh',
    'file:P/skills/s:notes.md',
    'folder:P:hooks',
    'file:P:hooks%2Fnotify.sh',
    'folder:P:scripts',
    'file:P:scripts%2Fx.sh',
    'file:P:go.sh',
  ]);
  assert.ok([...before.rows.values()].every((r) => r.kind !== 'file' || (r.checked === undefined && !r.paused)));

  const { root, rows } = scriptTree(['scripts/x.sh', 'hooks/notify.sh', 'go.sh', 'skills/s/lib/run.sh']);
  assert.deepEqual([...rows.keys()], [...before.rows.keys()], 'no row comes or goes with a pause');
  assert.equal(root.checked, true);
  assert.match(root.description, /4 paused/);
  const x = rows.get('file:P:scripts%2Fx.sh');
  assert.equal(x.key, 'P/script/scripts/x.sh');
  assert.equal(x.checked, false);
  assert.equal(x.contextValue, 'script.paused');
  assert.equal(x.description, 'Paused: changed by update');
  assert.equal(x.checkboxTooltip, 'Paused: tick to accept this version');
  assert.match(x.tooltip, /An update changed this script\. The plugin keeps the version it had\./);
  assert.equal(rows.get('file:P:go.sh').description, 'Paused: added by update');
  assert.match(rows.get('file:P:go.sh').tooltip, /An update added this script\. The plugin does not have it yet\./);
  for (const id of ['folder:P:scripts', 'folder:P:hooks', 'folder:P/skills/s:lib']) {
    assert.equal(rows.get(id).description, '1 paused', id);
    assert.equal(rows.get(id).pausedBelow, 1, id);
    assert.equal(rows.get(id).checked, undefined, id);
  }
  const skill = rows.get('item:P/skills/s');
  assert.equal(skill.checked, true);
  assert.equal(skill.description, '1 script paused · skill');
  assert.equal(skill.contextValue, 'child');
  assert.equal(rows.get('file:P/skills/s:notes.md').checked, undefined);
});

test('a paused script the view would not list has a row while it is paused', () => {
  const { rows } = scriptTree(['.tools/hidden.sh', 'node_modules/a/b.js', 'scripts/past-limit.sh', 'skills/s/.bin/y.sh'], { moreScripts: true });
  for (const id of ['file:P:.tools%2Fhidden.sh', 'file:P:node_modules%2Fa%2Fb.js', 'file:P:scripts%2Fpast-limit.sh', 'file:P/skills/s:.bin%2Fy.sh']) {
    assert.equal(rows.get(id)?.contextValue, 'script.paused', id);
  }
  assert.equal(rows.get('folder:P:scripts').children.at(-1).id, 'more:P:scripts');
});

test('a paused script shows on the row that lists its file, whatever skill the commit says', () => {
  const { applyPauses } = require('../lib/pausing');
  const dir = path.join(path.sep, 'repo', 'P');
  const at = (rel) => path.join(dir, ...rel.split('/'));
  // the checkout lost skills/outer/inner/SKILL.md: outer lists run.sh now; a skill inside scripts/ is listed twice
  const skill = (folder, name) => ({ ...child(`P/${folder}`, 'skill'), file: at(`${folder}/SKILL.md`), files: [{ name, file: at(`${folder}/${name}`) }] });
  const plugin = {
    name: 'P', displayName: 'P', version: '', description: '', dir, children: [skill('skills/outer', 'inner/run.sh'), skill('scripts/tool', 't.sh')],
    scripts: [{ name: 'tool/t.sh', file: at('scripts/tool/t.sh') }],
  };
  const cat = { plugins: [plugin], warnings: [] };
  const entry = (rel, of) => [`P/script/${rel}`, { id: `P/script/${rel}`, plugin: 'P', kind: 'script', name: 'x', rel, skill: of, reason: 'changed', whole: false }];
  const paused = new Map([entry('skills/outer/inner/run.sh', 'P/skills/outer/inner'), entry('scripts/tool/t.sh', 'P/scripts/tool')]);
  const [root] = buildTree(cat, applyPauses(effective(cat, { enabled: ['P'], excluded: [] }, {}), paused), { paused });
  const files = [];
  const walk = (nodes) => nodes.forEach((n) => { if (n.kind === 'file') { files.push([n.id, !!n.paused]); } walk(n.children); });
  walk([root]);
  assert.deepEqual(files, [
    ['file:P/skills/outer:inner%2Frun.sh', true],
    ['file:P/scripts/tool:t.sh', true],
    ['file:P:scripts%2Ftool%2Ft.sh', true],
  ]);
  assert.match(root.description, /2 paused/);
});

test('an item says its pause and its problem first, then temporary, the kind, always and the mark', () => {
  const rule = { ...child('P/rules/r.mdc', 'rule'), context: { apply: 'always', chars: 4 }, problems: [{ severity: 'error', message: 'x' }] };
  const server = child('P/mcp/lint', 'mcp');
  const cat = { plugins: [{ name: 'P', displayName: 'P', version: '', description: '', dir: '/repo/P', children: [rule, server] }] };
  const paused = new Map([[server.id, { id: server.id, kind: 'mcp', plugin: 'P', reason: 'changed' }]]);
  const eff = applyPauses(effective(cat, { enabled: ['P'] }), paused);
  const updates = { marks: new Map([[rule.id, 'new'], [server.id, 'updated']]), last: new Map(), now: new Date() };
  const suppliers = new Map([[rule.id, [{ id: 't', label: 'T' }]], [server.id, [{ id: 't', label: 'T' }]]]);
  const [{ children: [r, s] }] = buildTree(cat, eff, { paused, updates, temporary: { suppliers, lasting: effective(cat, { enabled: [] }) } });
  assert.equal(r.description, 'problem · temporary · rule · always · new');
  assert.equal(s.description, 'Paused: changed by update · temporary · MCP server · updated');
});

test('rowsToShow: the paused and marked rows with what is above them; only what is new is shown again', () => {
  const updates = {
    marks: new Map([['P/skills/s', 'updated']]),
    last: new Map(),
    files: new Map([['P/skills/s', new Map([['lib/run.sh', 'updated'], ['notes.md', 'updated']])]]),
    now: new Date(),
  };
  const skill = 'item:P/skills/s';
  const run = 'file:P/skills/s:lib%2Frun.sh';
  const notes = 'file:P/skills/s:notes.md';
  const marked = rowsToShow([scriptTree([], { updates }).root]);
  assert.deepEqual([...marked], [
    [skill, { state: 'updated', parents: ['plugin:P'] }],
    [run, { state: 'updated', parents: ['plugin:P', skill, 'folder:P/skills/s:lib'] }],
    [notes, { state: 'updated', parents: ['plugin:P', skill] }],
  ]);
  assert.deepEqual(rowsNotShown(marked, new Map()), [skill, run, notes]);
  const shown = new Map([...marked].map(([id, r]) => [id, r.state]));
  assert.deepEqual(rowsNotShown(marked, shown), []);

  const { root, rows } = scriptTree(['skills/s/lib/run.sh'], { updates });
  assert.equal(rows.get(run).description, 'Paused: changed by update · updated');
  assert.equal(rows.get(run).mark, 'updated');
  assert.equal(rows.get('folder:P/skills/s:lib').description, '1 paused · updated');
  assert.equal(rows.get(skill).description, '1 script paused · skill · updated');
  const paused = rowsToShow([root]);
  assert.equal(paused.get(run).state, 'paused');
  assert.deepEqual(rowsNotShown(paused, shown), [run], 'a row that became paused is shown again');
  assert.deepEqual(rowsNotShown(marked, new Map([...paused].map(([id, r]) => [id, r.state]))), [], 'a tick shows nothing again');
  assert.equal(rowsToShow([scriptTree([]).root]).size, 0);
});

test('rowsToShow, rowsNotShown: a warned row opens, and again when it is marked, then paused', () => {
  const node = (more) => [{ id: 'repo', children: [{ id: 'item', ...more }] }];
  const stateOf = (more) => rowsToShow(node(more)).get('item')?.state;
  assert.deepEqual(
    [stateOf({ warning: true }), stateOf({ warning: true, mark: 'new' }), stateOf({ warning: true, mark: 'new', paused: true }), stateOf({})],
    ['warning', 'new', 'paused', undefined],
  );
  const order = ['warning', 'new', 'updated', 'paused'];
  const again = order.map((state) => order.filter((was) => rowsNotShown(new Map([['item', { state }]]), new Map([['item', was]])).length > 0));
  assert.deepEqual(again, [[], ['warning'], ['warning'], ['warning', 'new', 'updated']]);
});

test('itemDecoration: the colour of a pause wins, the badge stays', () => {
  const color = 'teamPlugins.pausedItemForeground';
  assert.deepEqual(itemDecoration(null, true), { badge: '', color });
  assert.deepEqual(itemDecoration('updated', true), { badge: 'M', color });
  assert.deepEqual(itemDecoration('new', true), { badge: 'N', color });
});

test('a partly ticked plugin counts neither its unticked nor its paused items', () => {
  const { applyPauses } = require('../lib/pausing');
  const raw = effective(catalog, { enabled: ['P1/skills/s1', 'P1/rules/r1.mdc'], excluded: [] }, {});
  const pause = (...ids) => new Map(ids.map((id) => [id, { id, plugin: 'P1', kind: 'rule', reason: 'changed', whole: false }]));
  const row = (paused) => {
    const eff = applyPauses(raw, paused);
    const active = new Set([...eff.values()].flatMap((e) => [...e.included]));
    return buildTree(catalog, eff, { paused, active })[0];
  };
  const total = row(new Map()).children.length;
  const seen = (...ids) => {
    const r = row(pause(...ids));
    assert.deepEqual([r.checked, r.partial], [false, true]);
    assert.ok(r.checkboxTooltip.startsWith(`Partly enabled: ${2 - ids.length} of ${total} items`), r.checkboxTooltip);
    return r.description.split(' · ').find((part) => /^\d+\/\d+$/.test(part));
  };
  assert.equal(seen(), `2/${total}`);
  assert.equal(seen('P1/skills/s1'), `1/${total}`);
  assert.equal(seen('P1/skills/s1', 'P1/rules/r1.mdc'), `0/${total}`);
});

test('a plugin paused as a whole is marked and its items are unticked', () => {
  const { applyPauses } = require('../lib/pausing');
  const raw = effective(catalog, { enabled: ['P1'], excluded: [] }, {});
  const paused = new Map([['P1', { id: 'P1', plugin: 'P1', kind: 'plugin', reason: 'changed', whole: true }]]);
  const [p1] = buildTree(catalog, applyPauses(raw, paused), { paused });
  assert.equal(p1.checked, false);
  assert.equal(p1.contextValue, 'plugin.paused');
  assert.match(p1.description, /Paused: changed by update/);
  assert.deepEqual(p1.paused, { reason: 'changed', whole: true });
  assert.ok(p1.children.every((c) => c.checked === false));
  assert.equal(p1.checkboxTooltip, 'Paused: tick to accept this version and turn it on');
  // without pauses nothing is marked
  const [plain] = buildTree(catalog, raw);
  assert.equal(plain.paused, null);
  assert.equal(plain.checked, true);
});

test('a symbolic link is the state of its repository, whatever its kind, and keeps an empty drafts row', () => {
  const link = new Error('review/x is a symbolic link. Replace it with an ordinary file.');
  const expected = { kind: 'error', text: `error: ${link.message}`, icon: 'warning', problem: true };
  const state = { link, lastResult: { kind: 'updated' } };
  for (const kind of ['managed', 'local', 'drafts']) {
    assert.deepEqual(repoStatus({ kind, key: 'k', source: 's' }, state), expected, kind);
  }
  // an update that fails is said too: the repair may be on the server already
  for (const [lastResult, text] of [
    [{ kind: 'conflict' }, 'updates paused: conflict'],
    [{ kind: 'error', message: 'access denied' }, 'error: access denied'],
    [{ kind: 'offline' }, 'offline'],
  ]) {
    const status = repoStatus({ kind: 'managed', key: 'k', source: 's' }, { link, lastResult });
    assert.deepEqual(status, { ...expected, text: `${expected.text} · ${text}` });
  }
  const drafts = { kind: 'drafts', key: 'd', name: 'drafts', source: 'drafts', dir: 'drafts' };
  const rows = (s) => buildRepositoryTree({ descs: [drafts], states: new Map([['d', s]]) }).roots;
  assert.deepEqual(rows({}), []);
  assert.equal(rows(state)[0].description, `error: ${link.message}`);
});

test('agents and servers are told apart for Convert to OpenCode, and an outdated version too', () => {
  const child = (name, kind, extra = {}) => ({ id: `t:p/${kind}/${name}`, kind, name, file: `/p/${name}`, ...extra });
  const plugin = {
    name: 't:p', pluginName: 'p', displayName: 'p', dir: '/p', repoKey: 'k', repo: 't',
    children: [
      child('s', 'skill'), child('a', 'agent'), child('m', 'mcp'),
      child('old', 'agent', { openCode: { state: 'Outdated' } }),
      child('new', 'mcp', { openCode: { state: 'Converted' } }),
    ],
  };
  const contexts = (options) => buildTree({ plugins: [plugin] }, new Map(), options)[0].children.map((c) => c.contextValue);
  assert.deepEqual(contexts(), ['child', 'child.convertible', 'child.convertible', 'child.convertible.outdated', 'child.convertible']);
  assert.deepEqual(contexts({ draft: true }).slice(2, 4), ['child.convertible.draft', 'child.convertible.outdated.draft']);
});

test('a repository row says only what is worth knowing, counts first', () => {
  const up = { lastResult: { kind: 'upToDate' }, defaultBranch: 'main' };
  const changes = (files, ahead) => ({ files: Array.from({ length: files }, (_, i) => ({ path: `f${i}`, status: 'modified' })), ahead });
  const inventory = { active: 8, total: 124 };
  const row = (desc, state) => buildRepoNode(desc, state, [], undefined, undefined, inventory);
  assert.equal(row(MANAGED, up).description, '8/124');
  assert.equal(row({ ...MANAGED, branch: 'dev' }, up).description, '8/124 · dev');
  assert.equal(row(MANAGED, { ...up, changes: changes(1, 1) }).description, '8/124 · 2 local changes');
  assert.equal(row(MANAGED, { ...up, changes: changes(0, 1) }).description, '8/124 · 1 local change');
  assert.equal(row(MANAGED, { ...up, changes: { files: [], ahead: 0, error: 'boom' } }).description, '8/124');
  assert.equal(row(MANAGED, { lastResult: { kind: 'offline' }, defaultBranch: 'main' }).description, '8/124 · offline');
  assert.equal(row(MANAGED, {}).description, '8/124 · not synced yet');
  assert.equal(row(LOCAL, up).description, '8/124 · local clone');
  const tooltip = row(MANAGED, { ...up, changes: changes(2, 0) }).tooltip;
  assert.ok(tooltip.includes('Active: 8 of 124 items\n2 local changes\nState: up to date'), tooltip);
});

test('a repository has counts only when it is loaded with items and the active items are known', () => {
  const desc = { ...MANAGED, key: 'r1', name: 'team' };
  const plugin = {
    repoKey: 'r1', name: 'team:p', displayName: 'p', version: '', description: '', dir: '/r',
    children: [child('team:p/skills/a', 'skill'), child('team:p/skills/b', 'skill')],
  };
  const first = (active, over = {}, plugins = [plugin]) => buildRepositoryTree({
    descs: [{ ...desc, ...over }], catalog: { plugins }, states: new Map([['r1', { lastResult: { kind: 'upToDate' } }]]), active,
  }).roots[0].description;
  assert.equal(first(new Set(['team:p/skills/b', 'other:p/skills/a'])), '1/2');
  assert.equal(first(new Set()), '0/2');
  assert.equal(first(null), '', 'unknown');
  assert.equal(first(new Set(), {}, []), '', 'not cloned yet');
  assert.equal(first(new Set(), {}, [{ ...plugin, children: [] }]), '', 'no item');
  assert.equal(first(new Set(), { hiddenBy: { reason: 'local', source: '/l' } }), 'replaced by your local clone');
  assert.equal(first(new Set(), { duplicateOf: 'u' }), 'listed twice: not loaded');
});

test('plugin counts and active token costs follow delivery evidence like the repository row', () => {
  const { applyPauses } = require('../lib/pausing');
  const desc = { ...MANAGED, key: 'r1', name: 'team' };
  const s1 = withContext('team:p/skills/a', 'skill', 'description', 60); // ~15 tokens
  const s2 = withContext('team:p/skills/b', 'skill', 'description', 80); // ~20 tokens
  const plugin = {
    repoKey: 'r1', name: 'team:p', displayName: 'p', version: '1.0', description: 'Plugin', dir: '/r/p',
    children: [s1, s2],
  };
  const cat = { plugins: [plugin] };
  const build = (eff, active, extra = {}) => buildRepositoryTree({
    descs: [desc], catalog: cat, states: new Map([['r1', { lastResult: { kind: 'upToDate' } }]]),
    eff, active, ...extra,
  });

  // 1 of 2 selected, registration failed (active empty): repo 0/2, plugin 0/2, no active tokens, prospective tooltip, checkbox still partial
  const partialEff = effective(cat, { enabled: [s1.id], excluded: [] });
  const failed = build(partialEff, new Set());
  assert.equal(failed.roots[0].description, '0/2');
  assert.equal(failed.pluginNodes[0].description, 'v1.0 · 0/2');
  assert.equal(failed.pluginNodes[0].partial, true);
  assert.equal(failed.pluginNodes[0].checked, false);
  assert.doesNotMatch(failed.pluginNodes[0].tooltip, /In every chat:/);
  assert.match(failed.pluginNodes[0].tooltip, /If loaded, in every chat: ~15 tokens/);

  // 2 of 2 selected, copy still serving previous subset {s1}: repo 1/2, plugin 1/2 with only s1's tokens, checkbox still checked
  const fullEff = effective(cat, { enabled: ['team:p'], excluded: [] });
  const stale = build(fullEff, new Set([s1.id]));
  assert.equal(stale.roots[0].description, '1/2');
  assert.equal(stale.pluginNodes[0].description, 'v1.0 · 1/2 · ~15 tokens');
  assert.equal(stale.pluginNodes[0].checked, true);
  assert.equal(stale.pluginNodes[0].partial, false);
  assert.match(stale.pluginNodes[0].tooltip, /In every chat: ~15 tokens/);

  // Recovery: both delivered
  const recovered = build(fullEff, new Set([s1.id, s2.id]));
  assert.equal(recovered.roots[0].description, '2/2');
  assert.equal(recovered.pluginNodes[0].description, 'v1.0 · ~35 tokens');
  assert.match(recovered.pluginNodes[0].tooltip, /In every chat: ~35 tokens/);

  // Paused item: s2 paused, s1 active
  const paused = new Map([[s2.id, { id: s2.id, plugin: 'team:p', kind: 'skill', reason: 'changed', whole: false }]]);
  const pausedRes = build(applyPauses(fullEff, paused), new Set([s1.id]), { paused });
  assert.equal(pausedRes.roots[0].description, '1/2');
  assert.equal(pausedRes.pluginNodes[0].description, 'v1.0 · 1/2 · ~15 tokens · 1 paused');

  // Overlapping temporary addition (lasting s1, temporary adds s2), copy still serving s1 only vs both delivered
  const suppliers = new Map([[s2.id, [{ id: 'temp', label: 'Temp', source: 'Personal' }]]]);
  const tempStale = build(fullEff, new Set([s1.id]), { temporary: { lasting: partialEff, suppliers } });
  assert.equal(tempStale.pluginNodes[0].description, 'v1.0 · 1/2 · ~15 tokens · also temporary');
  assert.equal(tempStale.pluginNodes[0].partial, true);
  const tempLoaded = build(fullEff, new Set([s1.id, s2.id]), { temporary: { lasting: partialEff, suppliers } });
  assert.equal(tempLoaded.pluginNodes[0].description, 'v1.0 · 2/2 · ~35 tokens · also temporary');

  // Startup (active === null): unknown stays unknown on repo and plugin
  const startup = build(partialEff, null);
  assert.equal(startup.roots[0].description, '');
  assert.equal(startup.pluginNodes[0].description, 'v1.0');
  assert.doesNotMatch(startup.pluginNodes[0].tooltip, /In every chat/);
  const startupOff = build(effective(cat, { enabled: [], excluded: [] }), null);
  assert.equal(startupOff.pluginNodes[0].description, 'v1.0');
  assert.match(startupOff.pluginNodes[0].tooltip, /If enabled, in every chat: ~35 tokens/);
});

test('drafts alone are a Catalog, with the row that adds a repository', () => {
  const drafts = { key: 'drafts', kind: 'drafts', name: 'drafts', source: '/d', dir: '/d' };
  const plugin = { repoKey: 'drafts', name: 'drafts:p', displayName: 'p', version: '', description: '', dir: '/d/p', children: [] };
  const { roots } = buildRepositoryTree({ descs: [drafts], catalog: { plugins: [plugin] } });
  assert.deepEqual(roots.map((r) => r.id), ['repo:drafts', 'add-repository']);
});

test('rowsToShow: the first local change or conflict opens its repository once, and again after they were gone', () => {
  const changes = buildChangesNode({ files: [{ path: 'a', status: 'modified' }], ahead: 0 }, 'k');
  const conflicts = buildConflictsNode([{ plugin: 'p', rel: 'x', holder: 'H' }], 'k');
  const tree = (children) => [{ id: 'repo:k', kind: 'repo', children }];
  const found = rowsToShow(tree([conflicts, changes]));
  assert.deepEqual([...found], [
    ['conflicts:k', { state: 'conflicts', parents: ['repo:k'] }],
    ['changes:k', { state: 'changes', parents: ['repo:k'] }],
  ]);
  const shown = new Map();
  const notShown = (children) => {
    const rows = rowsToShow(tree(children));
    for (const id of shown.keys()) {
      if (!rows.has(id)) {
        shown.delete(id); // as PluginTree does
      }
    }
    const fresh = rowsNotShown(rows, shown);
    fresh.forEach((id) => shown.set(id, rows.get(id).state));
    return fresh;
  };
  assert.deepEqual(notShown([changes]), ['changes:k']);
  assert.deepEqual(notShown([changes]), [], 'once');
  assert.deepEqual(notShown([conflicts, changes]), ['conflicts:k']);
  assert.deepEqual(notShown([]), []);
  assert.deepEqual(notShown([changes]), ['changes:k'], 'gone, then back');
  const unreadable = buildChangesNode({ files: [], ahead: 0, error: 'boom' }, 'k');
  assert.equal(rowsToShow(tree([unreadable])).size, 0, 'Needs attention says it');
});

test('the short cause of a repository problem, also while a sync runs, and whether another sync can repair it', () => {
  const hidden = { ...MANAGED, hiddenBy: { key: 'o', source: 'https://h/o.git', reason: 'name' } };
  const link = { message: 'a symbolic link in p' };
  const authFailed = { kind: 'error', reason: 'authFailed', message: 'h refused your credentials. Open a terminal.' };
  const cases = [
    [MANAGED, { lastResult: authFailed }, 'sign-in needed', true],
    [MANAGED, { lastResult: authFailed, syncing: true }, 'sign-in needed', true],
    [MANAGED, { lastResult: authFailed, link }, 'sign-in needed', true],
    [MANAGED, { lastResult: { kind: 'upToDate' }, link }, 'cannot be loaded', false],
    [MANAGED, { lastResult: { kind: 'conflict' } }, 'sync conflict', true],
    [MANAGED, { lastResult: { kind: 'offline' } }, '', true],
    [MANAGED, { lastResult: { kind: 'offline', reason: 'unreachable' }, link }, 'cannot be loaded', true],
    [MANAGED, { lastResult: { kind: 'upToDate' } }, '', false],
    [MANAGED, { lastResult: null }, '', false],
    [LOCAL, { link }, 'cannot be loaded', false],
    [hidden, { lastResult: authFailed }, 'name already used', false],
    [{ ...MANAGED, duplicateOf: 'o' }, {}, 'listed twice', false],
  ];
  for (const [desc, state, cause, again] of cases) {
    assert.deepEqual([repoCause(desc, state), canSyncAgain(desc, state.lastResult)], [cause, again], JSON.stringify(state));
  }
});

test('Catalog: two items of one name say their kind, or their path when that is the same too, and two repositories where they are', () => {
  const named = (id, kind) => ({ ...child(id, kind), name: 'check' });
  const cat = { plugins: [{
    name: 'team:p', displayName: 'P', repo: 'team', version: '', description: '', dir: '/repo/p',
    children: [named('team:p/commands/check.md', 'command'), named('team:p/commands/check.txt', 'command'), named('team:p/skills/check', 'skill'), child('team:p/skills/s', 'skill')],
  }] };
  const [{ children }] = buildTree(cat, effective(cat, { enabled: ['team:p'], excluded: [] }, []));
  assert.deepEqual(children.map((r) => r.description), ['command · commands/check.md', 'command · commands/check.txt', 'skill', 'skill']);
  assert.ok(children[1].tooltip.endsWith('\nteam · P · commands/check.txt'), children[1].tooltip);
  assert.ok(children[2].tooltip.endsWith('\nteam · P · skills/check'), children[2].tooltip);
  assert.ok(!children[3].tooltip.includes('team · P'));

  const at = (key, source) => ({ ...MANAGED, key, name: 'team', source });
  const { roots } = buildRepositoryTree({ descs: [at('a', 'https://me:secret@h/one/team.git'), at('b', 'https://h/two/team.git'), { ...at('c', 'https://h/x.git'), name: 'x' }] });
  assert.deepEqual(roots.slice(0, 3).map((r) => r.description.split(' · ').at(-1)).map((d) => d.replace(/^(?!.*team).*$/, '')), ['one/team.git', 'two/team.git', '']);
  // where only the host differs, it is said without the credentials in front of it
  const hosts = buildRepositoryTree({ descs: [at('a', 'https://me:secret@h/team.git'), at('b', 'https://g/team.git')] }).roots;
  assert.deepEqual(hosts.slice(0, 2).map((r) => r.description.split(' · ').at(-1)), ['h/team.git', 'g/team.git']);
});
