'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, rmDir, makePlugin } = require('./helpers');
const { readCatalog } = require('../lib/catalog');
const { mergeCatalogs } = require('../lib/repos');
const { selectionOf } = require('../lib/configured');
const { customize, moveChoices } = require('../lib/selection');
const { holderName, adoptSharedCopy, syncCopy } = require('../lib/materialize');
const { acquireLock, releaseLock } = require('../lib/lock');
const {
  projectKey, setupOf, allSetups, turnOnEverywhere, choosePreset, savePreset, readSetup, loadSetup, updateSetup,
} = require('../lib/setup');

const plugin = 'team:tools';
const sql = plugin + '/skills/sql';
const css = plugin + '/skills/css';
const other = 'team:extra/skills/debug';
const empty = { enabled: [], excluded: [] };
const legacy = { enabled: [plugin, other], excluded: [css] };
const folder = (uri) => projectKey({ workspaceFolders: [{ uri }] });
const A = folder('file:///a');
const B = folder('file:///b');

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const file = path.join(root, 'setup.json');
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'tools', { skills: ['sql', 'css', 'shared'] });
  makePlugin(repo, 'extra', { skills: ['debug', 'more'] });
  const catalog = mergeCatalogs([{ desc: { name: 'team', key: 'team', kind: 'managed' }, catalog: readCatalog(repo) }]);
  const open = (key) => {
    const { preset, project } = setupOf(readSetup(file), key);
    return selectionOf({ catalog, user: preset, project });
  };
  return { root, file, catalog, open };
}

test('the workspace file identifies a project regardless of roots, distinct from a folder, SSH and no folder', () => {
  const a = { uri: 'file:///a' };
  const b = { uri: 'file:///b' };
  const workspaceFile = 'file:///team.code-workspace';
  const workspace = projectKey({ workspaceFile, workspaceFolders: [a, b] });
  assert.equal(workspace, projectKey({ workspaceFile, workspaceFolders: [b, a] }));
  assert.equal(projectKey({}), projectKey({ workspaceFolders: [] }));
  assert.equal(new Set([A, B, workspace, projectKey({}), folder('vscode-remote://ssh-remote+host/a')]).size, 5);
});

test('a folder spelled in another case is the same project on Windows and macOS, not on Linux', () => {
  const key = (uri, platform) => projectKey({ workspaceFolders: [{ uri }] }, platform);
  const [typed, real] = ['file:///c%3A/repos/web', 'file:///c%3A/Repos/Web'];
  for (const platform of ['win32', 'darwin']) {
    assert.equal(key(typed, platform), key(real, platform));
    assert.equal(projectKey({ workspaceFile: `${typed}.code-workspace` }, platform), projectKey({ workspaceFile: `${real}.code-workspace` }, platform));
  }
  assert.notEqual(key(typed, 'linux'), key(real, 'linux'));
});

test('a lock left by a closed window does not stop a start, and a damaged file says which one it is', async (t) => {
  const { file } = fixture(t);
  const saved = await loadSetup(file, () => legacy);
  assert.deepEqual(saved.presets[0].enabled, legacy.enabled);
  assert.ok(acquireLock(`${file}.lock`));
  assert.deepEqual(await loadSetup(file, () => assert.fail('imported again')), saved);
  releaseLock(`${file}.lock`);
  fs.writeFileSync(file, '{');
  await assert.rejects(loadSetup(file, () => legacy), (err) => err.code === 'EINVALIDSETUP' && err.message.includes(file));
});

test('allSetups gives the default and every project, but not one whose preset is missing', () => {
  const data = {
    defaultId: 'default',
    presets: [{ id: 'default', name: 'Default', ...empty }, { id: 'x', name: 'Backend', enabled: [plugin], excluded: [] }],
    projects: { [A]: { presetId: 'x', enabled: [], excluded: [sql] }, [B]: { presetId: 'gone', ...empty } },
  };
  assert.deepEqual(allSetups(data).map(({ preset, project }) => [preset.name, project.excluded]), [['Default', []], ['Backend', [sql]]]);
});

test('a renamed plugin stays on in every project, whatever its branch, and after the rename is discarded', () => {
  const at = (name, renamed = {}) => mergeCatalogs([{
    desc: { name: 'team', key: 'team', kind: 'managed' },
    catalog: { plugins: [name, 'extra'].map((n) => ({ name: n, dir: `/r/${n}`, children: [] })), renamed, warnings: [] },
  }]);
  const after = at('audit', { review: 'audit' });
  const before = at('review');
  const data = {
    defaultId: 'default', presets: [{ id: 'default', name: 'Default', enabled: ['team:review'], excluded: [] }], projects: {},
  };
  const on = (catalog) => {
    const { preset, project } = setupOf(data, A);
    return [...selectionOf({ catalog, user: preset, project }).eff].filter(([, e]) => e.active).map(([name]) => name);
  };
  assert.deepEqual([on(after), on(before)], [['team:audit'], ['team:review']]);
  // an edit of the preset by a project that has the rename keeps the name that the others know
  turnOnEverywhere(data, after, ['team:extra']);
  assert.deepEqual(data.presets[0].enabled, ['team:extra', 'team:review']);
  assert.deepEqual([on(after), on(before)], [['team:audit', 'team:extra'], ['team:review', 'team:extra']]);
});

test('turnOnEverywhere reaches every project but one that excludes the item', async (t) => {
  const { file, catalog, open } = fixture(t);
  await updateSetup(file, (data) => {
    choosePreset(data, A, savePreset(data, 'Backend', { enabled: [plugin], excluded: [sql] }));
    data.projects[B] = { enabled: [], excluded: [sql] };
    turnOnEverywhere(data, catalog, [sql, 'team:extra']);
  }, () => ({}));
  const C = folder('file:///c');
  assert.deepEqual([A, B, C].map((key) => open(key).eff.get(plugin).included.has(sql)), [true, false, true]);
  assert.deepEqual([A, B, C].map((key) => open(key).eff.get('team:extra').full), [true, true, true]);
});

test('turnOnEverywhere never turns separate ticks into a tick of the plugin', (t) => {
  const { catalog } = fixture(t);
  const shared = plugin + '/skills/shared';
  const data = { presets: [{ id: 'default', name: 'Default', enabled: [css, shared], excluded: [] }] };
  turnOnEverywhere(data, catalog, [sql]);
  assert.deepEqual(data.presets[0].enabled, [css, shared, sql]);
});

test('a project whose preset is missing fails, it does not follow the default', () => {
  const data = {
    defaultId: 'default', presets: [{ id: 'default', name: 'Default', ...empty }], projects: { [A]: { presetId: 'gone', ...empty } },
  };
  assert.throws(() => setupOf(data, A), /preset is missing/);
  assert.equal(setupOf(data, B).preset.id, 'default');
});

test('two windows import 1.x once, including exclusions and individual items, and never refill an emptied Default', async (t) => {
  const { file, open } = fixture(t);
  const original = JSON.stringify(legacy);
  let imports = 0;
  const start = () => updateSetup(file, () => {}, () => {
    imports++;
    return legacy;
  });
  await Promise.all([start(), start()]);
  assert.equal(imports, 1);
  for (const key of [A, B]) {
    const { eff, project } = open(key);
    assert.deepEqual([...eff.get(plugin).included].sort(), [plugin + '/skills/shared', sql]);
    assert.deepEqual([...eff.get('team:extra').included], [other]);
    assert.deepEqual(project, { enabled: [], disabled: [] });
  }
  await updateSetup(file, (data) => savePreset(data, 'Default', empty));
  await start();
  assert.equal(imports, 1);
  assert.deepEqual(open(folder('file:///third')).user, empty);
  assert.equal(JSON.stringify(legacy), original);
});

test('an empty profile stays empty and a damaged file never becomes a second upgrade', async (t) => {
  const { file, open } = fixture(t);
  await updateSetup(file, () => {}, () => ({}));
  assert.deepEqual(open(A).user, empty);
  for (const text of ['{', '{}']) {
    fs.writeFileSync(file, text);
    await assert.rejects(updateSetup(file, () => {}, () => legacy));
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('different presets project different files with no customizations, edits and conflicts follow the project', async (t) => {
  const { root, file, catalog, open } = fixture(t);
  const shared = plugin + '/skills/shared';
  const backend = { enabled: [sql, shared] };
  const frontend = { enabled: [css, shared] };
  await updateSetup(file, (data) => {
    choosePreset(data, A, savePreset(data, 'Backend', backend));
    choosePreset(data, B, savePreset(data, 'Frontend', frontend));
  }, () => ({}));
  const copy = (key) => {
    const p = { ...catalog.plugins.find((item) => item.name === plugin), copyProject: key };
    const holder = path.join(root, 'filtered', holderName(p));
    const { included } = open(key).eff.get(plugin);
    return syncCopy(p, [...included], holder);
  };
  const a = copy(A).copyRoot;
  const b = copy(B).copyRoot;
  assert.notEqual(a, b);
  const skills = (dir) => fs.readdirSync(path.join(dir, 'skills')).sort();
  assert.deepEqual(skills(a), ['shared', 'sql']);
  assert.deepEqual(skills(b), ['css', 'shared']);
  const rel = 'skills/sql/SKILL.md';
  fs.writeFileSync(path.join(a, rel), 'unsent');
  await updateSetup(file, (data) => choosePreset(data, A, data.projects[B].presetId));
  const switched = copy(A);
  assert.equal(switched.copyRoot, a);
  assert.deepEqual(skills(a), ['css', 'shared']);
  assert.deepEqual(switched.conflicts.map((c) => c.rel), [rel]);
  assert.equal(fs.readFileSync(switched.conflicts[0].copy, 'utf8'), 'unsent');
  await updateSetup(file, (data) => choosePreset(data, A, savePreset(data, 'Backend', backend)));
  assert.equal(copy(A).conflicts.length, 1);
  assert.equal(fs.readFileSync(path.join(a, rel), 'utf8'), 'unsent');
  assert.equal(copy(B).conflicts.length, 0);
  assert.deepEqual(skills(b), ['css', 'shared']);
});

test('one project inherits edits while another keeps its redundant plus and minus across switches and reopening', async (t) => {
  const { file, open } = fixture(t);
  let backend, frontend;
  await updateSetup(file, (data) => {
    backend = savePreset(data, 'Backend', { enabled: [sql] });
    frontend = savePreset(data, 'Frontend', { enabled: [css] });
    choosePreset(data, A, backend);
    choosePreset(data, B, backend);
  }, () => ({}));
  const edit = (key, id, checked) => updateSetup(file, (data) => {
    const current = data.projects[key];
    const next = customize({ enabled: current.enabled, disabled: current.excluded }, id, checked);
    Object.assign(current, { enabled: next.enabled, excluded: next.disabled });
  });
  const items = (key) => [...open(key).eff.get(plugin).included].sort();
  await edit(A, sql, false);
  await edit(A, css, true);
  for (const id of [frontend, backend]) {
    await updateSetup(file, (data) => choosePreset(data, A, id));
    assert.deepEqual(open(A).project, { enabled: [css], disabled: [sql] });
    assert.deepEqual(items(A), [css]);
    assert.deepEqual(items(B), [sql]);
  }
  await updateSetup(file, (data) => savePreset(data, 'Backend', { enabled: [plugin] }));
  assert.deepEqual(items(A), [css, plugin + '/skills/shared']);
  assert.deepEqual(items(B), [...items(A), sql]);
  await edit(A, sql);
  assert.deepEqual(items(A), items(B));
  assert.deepEqual(open(A).project.enabled, [css]);
  await updateSetup(file, (data) => choosePreset(data, A));
  assert.deepEqual(items(A), [css]);
  await edit(A, css);
  assert.deepEqual(items(A), []);
});

test('the old shared holder with a waiting edit is adopted once under the same name scheme as 1.x', (t) => {
  const { root, catalog } = fixture(t);
  const p = catalog.plugins.find((item) => item.name === plugin);
  const holder = (copyProject) => path.join(root, 'filtered', holderName({ ...p, copyProject }));
  const { copyRoot } = syncCopy(p, [sql], holder());
  const rel = 'skills/sql/SKILL.md';
  fs.writeFileSync(path.join(copyRoot, rel), 'pending');
  for (const key of [A, B]) {
    adoptSharedCopy({ ...p, copyProject: key }, holder(key));
  }
  assert.equal(fs.existsSync(holder(B)), false);
  const { conflicts } = syncCopy(p, [css], holder(A));
  assert.equal(fs.readFileSync(conflicts[0].copy, 'utf8'), 'pending');
});

test('moving a draft carries inherited and explicit choices without editing the preset', () => {
  const user = { enabled: ['drafts:tools'], excluded: ['drafts:tools/skills/sql'] };
  const project = { enabled: [other], disabled: ['drafts:tools/skills/css'] };
  assert.deepEqual(moveChoices(user, project, 'drafts:tools', plugin), {
    enabled: [other, plugin], disabled: [css, sql],
  });
  assert.deepEqual(user.enabled, ['drafts:tools']);
});
