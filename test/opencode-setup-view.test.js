'use strict';

// My setup of a project's panel (request 101): what the server part answers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const setupLib = require('../lib/setup');
const rpcLib = require('../opencode/rpc');
const { setupView } = require('../opencode/setupView');
const {
  PROJECT, PROJECT_DIR, RULE, ruleText, makeManager, openProject, choose, choicesOf, writeDefault, loadAll, actOnPreset, openPlugin, cachedTestRepo,
} = require('./opencode-helpers');
const { writeFile, rmDir } = require('./helpers');

const REVIEW = 'team-test:review';
const DOCS = 'team-test:docs';
const CODE = `${REVIEW}/skills/code-review`;
const CHECK = `${REVIEW}/skills/security-check`;
const STYLE = `${REVIEW}/rules/always.mdc`;
const COMMAND = `${REVIEW}/commands/review-pr.md`;
const AGENT = `${REVIEW}/opencode/agents/reviewer.md`;
const agentText = (body) => `---\nname: reviewer\ndescription: Reviews.\nmode: subagent\n---\n${body}\n`;
const FILES = { [RULE]: ruleText(true, 'Be nice.'), 'review/skills/code-review/run.sh': 'echo 1\n' };
const OTHER = 'f'.repeat(64);

const fieldsOf = ({ repoKey, id, kind, name, repoName, pluginId, pluginName }) => ({ repoKey, id, kind, name, repoName, pluginId, pluginName });

// What a project would have given to OpenCode from the current publication, as index.js names it.
const given = (m, key = PROJECT, projectDir = '') => {
  const loaded = loadAll({ paths: m.mgr.paths }, m.root, key);
  const session = projectDir
    ? require('../opencode/resolved').loadActiveFromResolved({
      resolvedFile: m.mgr.paths.resolvedFile, projectKey: key, projectDir, env: {}, home: m.root, managedDir: path.join(m.root, 'managed'),
    })
    : loaded;
  return { loadedItems: Object.values(session.active).flat().map(fieldsOf), shadowedItems: session.shadowed, projectDir };
};
const state = (m, more = {}, key = PROJECT) => m.mgr.getState({ project: key, ...given(m, key), ...more });
const activeItems = (answer) => (answer.setup.active?.groups || []).flatMap((g) => g.items);
const activeIds = (answer) => activeItems(answer).map((i) => i.id).sort();
const problems = (answer) => answer.setup.problems.map((p) => [p.name, p.text]);
const countsOf = (answer, id) => answer.plugins.find((p) => p.id === id).counts;
const sum = (answer) => answer.repositories.reduce((n, r) => n + r.counts.active, 0);
const untick = (m, id, project = PROJECT) => m.mgr.toggleItem({ project, id, checked: false, undo: true });

test('what runs is listed: a skill that the repository no longer has stays, without a box, until the next load', async (t) => {
  const m = await makeManager(t, FILES);
  const host = await openProject(t, PROJECT_DIR, m.options);
  const read = () => host.handlers.getState({}, {});
  const before = await read();
  assert.deepEqual(activeIds(before), [STYLE, CHECK, CODE, COMMAND].sort());
  rmDir(path.join(m.clone, 'review/skills/security-check'));
  const answer = await read();
  const gone = activeItems(answer).find((i) => i.gone);
  assert.deepEqual([gone.id, gone.name, gone.checked, gone.openable], [CHECK, 'security-check', false, false]);
  assert.match(gone.help, /Plugin: review\nRepository: team-test\nIt is no longer in the repository\. It stops when/);
  assert.equal(gone.key, `${m.key}|${CHECK}`);
  assert.deepEqual([answer.setup.active.total, answer.repositories[0].counts.active, countsOf(answer, REVIEW).active], [4, 4, 4]);
  assert.ok(countsOf(answer, REVIEW).available >= 4);
});

test('a rule that the repository no longer has is listed too, with its name', async (t) => {
  const m = await makeManager(t, FILES);
  const host = await openProject(t, PROJECT_DIR, m.options);
  fs.rmSync(path.join(m.clone, RULE));
  const answer = await host.handlers.getState({}, {});
  assert.deepEqual(answer.setup.active.groups.find((g) => g.kind === 'rule')?.items.map((i) => [i.name, i.source, i.gone]), [['always', 'team-test', true]]);
});

test('what runs of a plugin that is gone still counts for its repository', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, { enabled: [REVIEW, DOCS] });
  await m.mgr.rebuildAndPublish();
  const loaded = given(m);
  rmDir(path.join(m.clone, 'docs'));
  const answer = await state(m, loaded);
  assert.equal(activeItems(answer).filter((i) => i.gone).length, 1);
  assert.equal(sum(answer), answer.setup.active.total);
});

test('one entry per loaded item: ticked twice, a renamed repository, and another one of the same id', async (t) => {
  const m = await makeManager(t, FILES);
  choose(m.options.dataDir, { enabled: [REVIEW, CODE] });
  await m.mgr.rebuildAndPublish();
  const loaded = given(m).loadedItems;
  const code = loaded.find((i) => i.id === CODE);
  const answer = await state(m, { loadedItems: [...loaded, { ...code, id: `old-name:review/skills/code-review` }] });
  assert.deepEqual([answer.setup.active.total, activeItems(answer).filter((i) => i.id === CODE).length], [4, 1]);
  const stray = await state(m, { loadedItems: [...loaded, { ...code, repoKey: OTHER }] });
  assert.deepEqual(activeItems(stray).filter((i) => i.id === CODE).map((i) => [i.gone, i.source]).sort(), [[false, 'team-test · Review (test)'], [true, 'team-test · review']], 'two rows that look alike name their plugin');
});

test('counts add up, never more active than available, and a paused agent with no version counts nothing', async (t) => {
  const m = await makeManager(t, FILES);
  let answer = await state(m);
  assert.equal(sum(answer), answer.setup.active.total);
  assert.deepEqual(countsOf(answer, REVIEW), { active: 4, available: 4, other: 4 });
  // the rule is not always applied any more, but what was loaded stays
  const loaded = given(m);
  writeFile(m.clone, RULE, ruleText(false, 'Be nice.'));
  answer = await state(m, loaded);
  assert.deepEqual(countsOf(answer, REVIEW), { active: 4, available: 4, other: 4 });
  const rule = activeItems(answer).find((i) => i.id === STYLE);
  assert.equal(rule.note, 'previous version in use');
  assert.match(rule.help, /The new version can't be loaded/);

  m.push({ 'review/opencode/agents/reviewer.md': agentText('Review.') });
  await m.mgr.syncNow();
  answer = await state(m);
  assert.deepEqual(activeItems(answer).filter((i) => i.id === AGENT), []);
  assert.deepEqual(problems(answer), [['reviewer', 'waits for your review']]);
  assert.deepEqual(countsOf(answer, REVIEW), { active: 3, available: 4, other: 5 }, 'paused with no version');
  assert.match(answer.setup.problems[0].help, /agent · Review \(test\) · team-test\nAdded by an update[\s\S]*every project/);
  assert.deepEqual(answer.setup.problems[0].reveal, { repo: m.key, plugin: REVIEW, item: `item:${AGENT}` });
});

test('a changed agent that waits says that its previous version is in use, in both places', async (t) => {
  const m = await makeManager(t, FILES);
  m.push({ 'review/opencode/agents/reviewer.md': agentText('Review.') });
  await m.mgr.syncNow();
  await m.mgr.acceptPaused({ ids: [AGENT] });
  m.push({ 'review/opencode/agents/reviewer.md': agentText('Review again.') });
  await m.mgr.syncNow();
  const answer = await state(m);
  const agent = activeItems(answer).find((i) => i.id === AGENT);
  assert.equal(agent.note, 'previous version in use');
  assert.match(agent.help, /the version you accepted before is used/);
  assert.deepEqual(problems(answer), [['reviewer', 'previous version in use']]);
});

test('an active item says whether the project or its preset has it on', async (t) => {
  const m = await makeManager(t);
  writeDefault(m.options.dataDir, { enabled: [REVIEW] });
  choose(m.options.dataDir, { enabled: [`${DOCS}/skills/write-readme`] });
  await m.mgr.rebuildAndPublish();
  const help = (id, answer) => activeItems(answer).find((i) => i.id === id).help;
  const answer = await state(m);
  assert.match(help(CODE, answer), /\nOn in Default$/);
  assert.match(help(`${DOCS}/skills/write-readme`, answer), /\nAdded in this project$/);
});

test('a repository that cannot be read while offline says that, without a sync that would repair nothing', async (t) => {
  const m = await makeManager(t);
  t.mock.method(require('../lib/sync'), 'syncManaged', async () => ({ kind: 'offline', reason: 'unreachable', message: 'no network', at: new Date().toISOString() }));
  await m.mgr.syncNow();
  assert.deepEqual(problems(await state(m)), [], 'being offline alone is no problem');
  const answer = await state(m, { failedRepos: [{ repoKey: m.key, message: 'broken' }] });
  assert.deepEqual(problems(answer), [['team-test', 'cannot be loaded']]);
  assert.equal(answer.setup.problems[0].sync, undefined);
  assert.equal(answer.repositories[0].again, true, 'its row in Catalog still offers it');
});

test('a paused script of a loaded skill marks it, and an unticked item says still loaded', async (t) => {
  const m = await makeManager(t, FILES);
  m.push({ 'review/skills/code-review/run.sh': 'echo 2\n' });
  await m.mgr.syncNow();
  const answer = await state(m);
  const code = activeItems(answer).find((i) => i.id === CODE);
  assert.equal(code.note, '1 script paused');
  assert.match(code.help, /Added in this project\nskills\/code-review\/run\.sh: changed by an update, keeps its previous version/);
  assert.deepEqual(problems(answer), [['skills/code-review/run.sh', 'previous version in use']]);
  assert.equal(answer.setup.problems[0].reveal.item, `script:${answer.pausedScripts[0].id}`);

  const loaded = given(m);
  await m.mgr.toggleItem({ id: CHECK, checked: false });
  const stale = await state(m, loaded);
  const check = activeItems(stale).find((i) => i.id === CHECK);
  assert.deepEqual([check.note, check.checked], ['still loaded', false]);
  assert.match(check.help, /Not chosen any more, but still loaded/);
  assert.doesNotMatch(check.help, /On in|Added in/);
});

test('two team skills of one name: one runs, the other is a problem that names the winner', async (t) => {
  const m = await makeManager(t, { 'docs/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: d\n---\nx\n' });
  choose(m.options.dataDir, { enabled: [REVIEW, DOCS] });
  await m.mgr.rebuildAndPublish();
  const answer = await state(m);
  assert.deepEqual(activeItems(answer).filter((i) => i.name === 'code-review').map((i) => [i.id, i.source]), [[`${DOCS}/skills/code-review`, 'team-test']]);
  const [taken] = answer.setup.problems;
  assert.deepEqual([taken.name, taken.text, taken.source, taken.reveal.item], ['code-review', 'name already used', 'team-test', `item:${CODE}`]);
  assert.match(taken.help, new RegExp(`${DOCS}/skills/code-review has the same name`));
});

test('a command of the project wins in that project only, until the team one is unticked there', async (t) => {
  const m = await makeManager(t);
  const own = path.join(m.root, 'own');
  writeFile(own, '.opencode/command/review-pr.md', 'mine\n');
  const inA = () => state(m, given(m, PROJECT, own));
  const inB = () => state(m, given(m, OTHER), OTHER);
  choose(m.options.dataDir, { enabled: [REVIEW] }, OTHER);
  await m.mgr.rebuildAndPublish();
  assert.deepEqual(problems(await inA()), [['review-pr', 'name already used']]);
  assert.deepEqual(problems(await inB()), []);
  assert.equal((await inA()).setup.active.total + 1, (await inB()).setup.active.total);
  await m.mgr.toggleItem({ id: COMMAND, checked: false });
  assert.deepEqual(problems(await inA()), []);
});

test('until OpenCode took every kind the count is unknown, and nothing is a problem of loading', async (t) => {
  const m = await makeManager(t);
  const answer = await state(m, { loadedItems: [], delivered: false });
  assert.deepEqual([answer.setup.active, answer.repositories[0].counts, answer.plugins[0].counts], [null, null, null]);
  assert.deepEqual(answer.setup.problems, []);
  const later = await state(m, { loadedItems: [] });
  assert.deepEqual([later.setup.active.total, problems(later)], [0, [['3 items', 'not loaded in this project']]]);
});

test('OpenCode says it has everything only once each kind ran', async (t) => {
  const m = await makeManager(t);
  let handlers = null;
  const runs = [];
  const part = (run) => ({
    list: async () => [],
    transform: async (fn) => {
      runs.push(() => fn({ add: () => {}, list: () => [] }));
      if (run) {
        await runs.at(-1)();
      }
    },
    reload: async () => {},
  });
  const handle = await openPlugin({
    location: { directory: PROJECT_DIR }, skill: part(true), command: part(false),
    rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
  }, { ...m.options, managedDir: path.join(m.root, 'managed') });
  t.after(() => handle.dispose());
  const active = async () => (await handlers.getState({}, {})).setup.active;
  assert.equal(await active(), null);
  await runs[1]();
  assert.ok((await active()).total > 0);
});

test('a repository that cannot be read has one row, however many of its items are ticked', async (t) => {
  const m = await makeManager(t, FILES);
  const loaded = given(m);
  const whole = await state(m, { ...loaded, failedRepos: [{ repoKey: '', repoName: 'All repositories', message: 'damaged' }] });
  assert.deepEqual(problems(whole), [['All repositories', 'error']]);
  fs.renameSync(path.join(m.clone, '.git'), path.join(m.clone, '.git-gone'));
  const answer = await state(m, loaded);
  // it synced well before it could not be read: a sync is not what repairs it
  assert.deepEqual(problems(answer), [['team-test', 'cannot be loaded']]);
  assert.equal(answer.setup.problems[0].sync, undefined);
  assert.deepEqual(answer.setup.problems[0].reveal, { repo: m.key, plugin: null, item: null });
  assert.equal(answer.setup.problems[0].source, '');
  assert.deepEqual(problems(await state(m, { loadedItems: [] })), [['team-test', 'cannot be loaded']]);
});

test('a repository that isn\'t loaded because another has its name is a problem, one replaced by a local clone is not', async (t) => {
  const m = await makeManager(t);
  await m.mgr.addRepository({ url: cachedTestRepo(path.join(m.root, 'other.git')) });
  const answer = await state(m);
  assert.equal(answer.setup.problems.length, 1);
  assert.equal(answer.setup.problems[0].text, 'name already used');
  assert.match(answer.setup.problems[0].help, /^same name as .*: not loaded$/);
  assert.equal(answer.setup.problems[0].reveal.repo, answer.repositories[1].key);
  assert.deepEqual(rowsOf({ repo: { kind: 'hidden', text: 'replaced by your local clone', problem: false } }), []);
});

test('Settings has no panel of its own, and nothing of a server but its name is answered', async (t) => {
  const m = await makeManager(t, {
    'review/opencode/mcp.json': JSON.stringify({ servers: { lint: { type: 'local', command: ['node', 'ARG-HIDDEN'], environment: { K: 'ENV-HIDDEN' } } } }),
  });
  const settings = await m.mgr.getState({ settings: true });
  assert.ok(!('setup' in settings));
  assert.ok(settings.repositories.every((r) => !('counts' in r)));
  assert.ok(settings.plugins.every((p) => !('counts' in p)));
  const lint = `${REVIEW}/opencode/mcp/lint`;
  const connections = [{ repoKey: m.key, id: lint, status: 'failed', reason: 'ended', code: 1 }];
  const answer = await state(m, { connections });
  assert.deepEqual(problems(answer), [['lint', 'not connected']]);
  assert.deepEqual(answer.setup.problems[0].retry, { repoKey: m.key, id: lint });
  assert.doesNotMatch(JSON.stringify(answer), /ARG-HIDDEN|ENV-HIDDEN/);
});

// setupView alone, with the rows that getState makes: which causes are a problem.
function viewOf({ items = [], repo = {}, delivered = true, loadedItems = [], waiting = [], failedRepos = [], unsupported = [], scripts = [], ...more }) {
  const repository = {
    key: 'r', name: 'team', kind: 'ok', error: '', text: 'up to date', problem: ['error', 'conflict'].includes(repo.kind),
    cause: { error: 'sync failed', conflict: 'sync conflict' }[repo.kind] || '', // as manager.js names it
    ...repo,
  };
  const plugin = { id: 'team:p', name: 'p', displayName: 'P', repoKey: 'r', repoName: 'team', items, unsupported };
  return setupView({
    state: { plugins: [plugin], repositories: [repository], pausedScripts: scripts }, merged: { plugins: [] }, preset: { name: 'Default', enabled: [], excluded: [] },
    choices: { enabled: [], disabled: [] }, loadedItems, currentIds: (refs) => new Set(refs.map((r) => r.id)), delivered, failedRepos, waiting, undo: null, ...more,
  });
}
const one = (name, more) => ({
  id: `team:p/skills/${name}`, kind: 'skill', name, selected: true, published: true, loaded: true, collision: null, warnings: [], ...more,
});
const rowsOf = (input) => viewOf(input).setup.problems.map((p) => `${p.name}: ${p.text}`);

test('one row for each cause, and none for what passes by itself', () => {
  const server = (status) => one('s', { kind: 'mcp', connection: { status, ref: { repoKey: 'r', id: 'x' } } });
  for (const status of ['pending', 'disabled', 'connected']) {
    assert.deepEqual(rowsOf({ items: [server(status)] }), [], status);
  }
  assert.deepEqual(rowsOf({ items: [server('needs_auth')] }), ['s: needs a sign-in']);
  assert.deepEqual(rowsOf({ items: [server('failed')] }), ['s: not connected']);
  assert.deepEqual(rowsOf({ items: [one('a')], repo: { kind: 'offline', error: 'no network' } }), []);
  assert.deepEqual(rowsOf({ items: [one('a')], repo: { kind: 'waiting', text: 'Update available' } }), []);
  assert.deepEqual(rowsOf({ items: [one('a', { published: false, loaded: false })], waiting: ['r'] }), []);
  assert.deepEqual(rowsOf({ items: [one('a', { warnings: ['KEY isn\'t set'] })] }), []);
  const unloaded = [one('a', { loaded: false }), one('b', { loaded: false }), one('c', { loaded: false, refused: true }), one('d', { published: false, loaded: false })];
  assert.deepEqual(rowsOf({ items: unloaded }), ['c: refused by OpenCode', 'd: not published yet', '2 items: not loaded in this project']);
  assert.deepEqual(rowsOf({ items: unloaded, delivered: false }), []);
  // a taken name is one until it is unticked, loaded or not
  const taken = one('a', { loaded: false, collision: { winner: 'w' } });
  assert.deepEqual(rowsOf({ items: [one('b', { loaded: false, refused: true }), taken], delivered: false }), ['a: name already used']);
  assert.deepEqual(rowsOf({ items: [one('a', { collision: { winner: 'w' } })] }), ['a: name already used']);
  // the error of a repository explains what isn't loaded, not another cause
  const conflict = { kind: 'conflict', error: 'x' };
  assert.deepEqual(rowsOf({ items: unloaded.filter((i) => !i.refused), repo: conflict }), ['team: sync conflict']);
  assert.deepEqual(rowsOf({ items: [...unloaded, taken, server('failed')], repo: conflict }),
    ['team: sync conflict', 'a: name already used', 'c: refused by OpenCode', 's: not connected']);
  const held = one('a', { published: false, loaded: false, held: true });
  assert.deepEqual(rowsOf({ items: [held], scripts: [{ id: 's', rel: 'a.sh', reason: 'added', repoKey: 'r', pluginId: 'team:p' }] }), ['a.sh: waits for your review']);
  assert.deepEqual(rowsOf({ items: [{ ...held, heldSkill: 'other' }] }), ['a: script to accept']);
  const all = viewOf({
    items: [one('a', { loaded: false })], repo: { kind: 'error', error: 'Not loaded in this project: damaged' },
    failedRepos: [{ repoKey: '', message: 'damaged' }],
  });
  assert.deepEqual(all.setup.problems.map((p) => [p.name, p.text]), [['All repositories', 'error']]);
});

// ---- Undo -----------------------------------------------------------------------------------------------------

const setupFile = (m) => path.join(m.options.dataDir, 'setup.json');
const dataOf = (m) => setupLib.readSetup(setupFile(m));
const undoOf = async (m, key = PROJECT) => (await state(m, {}, key)).setup.undo;
const undoIt = (m, id, project = PROJECT) => m.mgr.undoUntick({ project, id });
const recordsOf = (m) => fs.readdirSync(path.join(m.mgr.paths.root, 'accepted'))
  .map((name) => fs.readFileSync(path.join(m.mgr.paths.root, 'accepted', name), 'utf8'));

test('Undo gives back exactly what the project said, whatever that was, and accepts nothing', async (t) => {
  const m = await makeManager(t, FILES);
  const cases = [
    ['an addition', () => choose(m.options.dataDir, { enabled: [CODE, CHECK] })],
    ['an exclusion', () => choose(m.options.dataDir, { enabled: [REVIEW], excluded: [COMMAND] })],
    ['nothing', () => {
      writeDefault(m.options.dataDir, { enabled: [REVIEW] });
      choose(m.options.dataDir, {});
    }],
    ['no entry in setup.json', () => {
      const data = dataOf(m);
      delete data.projects[PROJECT];
      fs.writeFileSync(setupFile(m), JSON.stringify(data));
    }],
  ];
  for (const [what, set] of cases) {
    set();
    await m.mgr.rebuildAndPublish();
    const before = JSON.stringify(dataOf(m));
    const records = recordsOf(m);
    await untick(m, CODE);
    assert.notEqual(JSON.stringify(dataOf(m)), before, what);
    assert.deepEqual(await undoOf(m), { id: CODE, label: 'code-review' }, what);
    const answer = await undoIt(m, CODE);
    assert.equal(answer.id, CODE);
    assert.equal(JSON.stringify(dataOf(m)), before, what);
    assert.deepEqual(recordsOf(m), records, what);
    assert.equal(await undoOf(m), null, 'used up');
  }
});

test('Undo goes with the next change of the choices or the preset, and is refused for another item or project', async (t) => {
  const m = await makeManager(t);
  const changes = [
    ['another tick', () => m.mgr.toggleItem({ id: CHECK, checked: false })],
    ['a reset', () => m.mgr.resetChoices({ project: PROJECT })],
    ['a preset switch', async () => {
      await actOnPreset(m.mgr, { type: 'save', name: 'Other' }, PROJECT);
      const id = dataOf(m).presets.find((p) => p.name === 'Other').id;
      await actOnPreset(m.mgr, { type: 'use', id }, PROJECT);
    }],
    ['an edit of the preset', () => writeDefault(m.options.dataDir, { enabled: [DOCS] })],
  ];
  for (const [what, change] of changes) {
    await m.mgr.resetChoices({ project: PROJECT });
    await m.mgr.toggleItem({ id: REVIEW, checked: true });
    await untick(m, CODE);
    assert.ok(await undoOf(m), what);
    await change();
    assert.equal(await undoOf(m), null, what);
    const before = fs.readFileSync(setupFile(m), 'utf8');
    await assert.rejects(undoIt(m, CODE), { code: 'stale' }, what);
    assert.equal(fs.readFileSync(setupFile(m), 'utf8'), before, what);
    writeDefault(m.options.dataDir, {});
    const data = dataOf(m);
    delete data.projects[PROJECT];
    fs.writeFileSync(setupFile(m), JSON.stringify(data));
  }

  await m.mgr.toggleItem({ id: REVIEW, checked: true });
  await untick(m, CODE);
  const before = fs.readFileSync(setupFile(m), 'utf8');
  await assert.rejects(undoIt(m, CHECK), { code: 'stale' });
  await assert.rejects(undoIt(m, CODE, OTHER), { code: 'stale' });
  assert.equal(fs.readFileSync(setupFile(m), 'utf8'), before);
  assert.deepEqual([(await undoOf(m)).id, await undoOf(m, OTHER)], [CODE, null], 'it stays when another project is looked at');
  await m.mgr.toggleItem({ project: OTHER, id: DOCS, checked: true });
  assert.equal((await undoOf(m)).id, CODE, 'and when another project changes');

  const handlers = rpcLib.createRpcHandlers({ getManager: () => m.mgr, projectKey: PROJECT, reload: async () => ({}) });
  await assert.rejects(handlers.undoUntick({ project: OTHER, id: CODE }), { code: 'stale' });
  await assert.rejects(handlers.undoUntick({ id: CODE }), { code: 'validation' });
  const { id, kind } = await handlers.undoUntick({ project: PROJECT, id: CODE });
  assert.deepEqual([id, kind], [CODE, 'skill']);

  // back to the same setup without anybody looking in between: there were changes all the same
  await untick(m, CODE);
  await m.mgr.toggleItem({ id: CODE, checked: true });
  await m.mgr.toggleItem({ id: CODE, checked: false });
  await assert.rejects(undoIt(m, CODE), { code: 'stale' });
  const use = (presetId) => actOnPreset(m.mgr, { type: 'use', id: presetId }, PROJECT);
  await m.mgr.toggleItem({ id: CODE, checked: true });
  await use(dataOf(m).defaultId);
  await untick(m, CODE);
  const other = dataOf(m).presets.find((p) => p.name === 'Other').id;
  const then = JSON.stringify(dataOf(m));
  await use(other);
  await use(dataOf(m).defaultId);
  assert.equal(JSON.stringify(dataOf(m)), then);
  await assert.rejects(undoIt(m, CODE), { code: 'stale' });
});

test('an untick from Catalog offers no Undo, one through RPC does, and code that changed since comes back paused', async (t) => {
  const m = await makeManager(t, FILES);
  await m.mgr.toggleItem({ id: CODE, checked: false });
  assert.equal(await undoOf(m), null);
  await m.mgr.toggleItem({ id: CODE, checked: true });
  const before = choicesOf(m.options.dataDir);
  const handlers = rpcLib.createRpcHandlers({ getManager: () => m.mgr, projectKey: PROJECT, reload: async () => ({}) });
  await handlers.toggleItem({ project: PROJECT, id: CODE, checked: false, undo: true });
  m.push({ 'review/skills/code-review/run.sh': 'echo 2\n' });
  await m.mgr.syncNow();
  await undoIt(m, CODE);
  assert.deepEqual((await state(m)).pausedScripts.map((s) => s.rel), ['skills/code-review/run.sh']);
  assert.deepEqual(choicesOf(m.options.dataDir), before);
});

test('Undo follows a recorded rename, and is not offered for another item at the old id', () => {
  const catalog = (skills, renamed = []) => ({
    plugins: [{ name: 'team:p', repo: 'team', repoKey: 'r', displayName: 'P', children: skills.map((s) => ({ id: `team:p/skills/${s}`, name: s, kind: 'skill' })) }],
    renamed: new Map(renamed),
  });
  const data = setupLib.initialSetup({ enabled: ['team:p'] });
  const before = setupLib.captureUndo(data, 'k', catalog(['a']), 'team:p/skills/a');
  setupLib.resetProject(data, 'k', catalog(['a']));
  data.projects.k = { enabled: [], excluded: ['team:p/skills/a'] };
  before.after = JSON.stringify(setupLib.setupOf(data, 'k'));
  const offered = (c) => setupLib.offeredUndo(before, { key: 'k', setup: setupLib.setupOf(data, 'k'), catalog: c });
  assert.equal(offered(catalog(['b'], [['team:p/skills/a', 'team:p/skills/b']])).currentId, 'team:p/skills/b');
  assert.equal(offered(catalog(['a', 'b'], [['team:p/skills/a', 'team:p/skills/b']])), null);
  assert.equal(offered(catalog([])), null);
  assert.equal(setupLib.offeredUndo(before, { key: 'other', setup: setupLib.setupOf(data, 'k'), catalog: catalog(['a']) }), null);
  assert.equal(setupLib.captureUndo(data, 'k', catalog(['a']), 'team:p'), null, 'a plugin is not an item');
});

// ---- customizations -----------------------------------------------------------------------------------------------

test('customizations: a redundant one says so, an unavailable one can be removed, a reset leaves the rest', async (t) => {
  const m = await makeManager(t);
  writeDefault(m.options.dataDir, { excluded: [] });
  choose(m.options.dataDir, { enabled: ['team-test:gone', `${REVIEW}/agents/reviewer.md`], excluded: [`${DOCS}/skills/write-readme`] });
  choose(m.options.dataDir, { enabled: [REVIEW] }, OTHER);
  await m.mgr.rebuildAndPublish();
  const rows = async () => (await state(m)).setup.customizations;
  const custom = await rows();
  assert.deepEqual([custom.added, custom.excluded], [2, 1]);
  const row = (id) => custom.items.find((c) => c.id === id);
  assert.equal(row('team-test:gone').detail, 'Unavailable');
  assert.match(row(`${DOCS}/skills/write-readme`).help, /Already off in Default/);
  writeDefault(m.options.dataDir, { enabled: [DOCS] });
  assert.doesNotMatch((await rows()).items.find((c) => c.id === `${DOCS}/skills/write-readme`).help, /Already off/);
  writeDefault(m.options.dataDir, {});
  assert.match(row(`${REVIEW}/agents/reviewer.md`).help, /Not used in OpenCode/);
  await m.mgr.resetChoices({ project: PROJECT, id: 'team-test:gone' });
  assert.equal((await rows()).items.some((c) => c.id === 'team-test:gone'), false);
  await m.mgr.resetChoices({ project: PROJECT });
  assert.equal(await rows(), null);
  assert.deepEqual(choicesOf(m.options.dataDir, OTHER), { enabled: [REVIEW], excluded: [] });
  assert.ok(dataOf(m).presets.length >= 1);
});

// ---- how the panel and the settings start (request 104) ------------------------------------------------------------

// The source of one item in the picker of temporary additions, added to the project.
async function addTemporarily(m, id) {
  const context = { delivered: false, loadedItems: [] };
  const row = (await m.mgr.listTemporary({ project: PROJECT, context })).rows.find((r) => r.source.id === id);
  const { token } = await m.mgr.previewTemporary({ project: PROJECT, source: row.source, context });
  await m.mgr.addTemporary({ project: PROJECT, source: row.source, token, context });
}

test('an Undo alone is not nothing chosen', () => {
  // the untick behind a real Undo writes an exclusion, which is enough by itself
  const start = (undo) => viewOf({ followsDefault: true, preset: { id: 'default', name: 'Default', enabled: [], excluded: [] }, undo }).start;
  assert.deepEqual([start(null), start({ id: CODE, label: 'code' })], ['choose', '']);
});

test('a project with nothing chosen starts with the ways to choose, and anything it has ends that', async (t) => {
  const m = await makeManager(t, FILES);
  const start = async (more) => (await state(m, more)).start;
  const nothing = () => {
    choose(m.options.dataDir, {});
    return m.mgr.rebuildAndPublish();
  };
  assert.equal(await start(), '', 'a tick');
  const stale = given(m);
  await nothing();
  assert.equal(await start(), 'choose');
  assert.equal(await start({ loadedItems: [], delivered: false }), '', 'before the first load');
  assert.equal(await start(stale), '', 'something is still loaded');
  assert.equal(await start({ failedRepos: [{ repoKey: '', repoName: 'All repositories', message: 'damaged' }] }), '', 'a problem');

  // the untick through Catalog is kept as the project's own, as in Cursor: that is a customization
  await m.mgr.toggleItem({ id: CODE, checked: true });
  await m.mgr.toggleItem({ id: CODE, checked: false });
  const after = await state(m);
  assert.deepEqual([after.start, after.setup.customizations.excluded, after.setup.active.total], ['', 1, 0]);
  await m.mgr.resetChoices({ project: PROJECT });
  assert.equal(await start(), 'choose', 'once that is removed');

  choose(m.options.dataDir, { excluded: [CODE] });
  await m.mgr.rebuildAndPublish();
  assert.equal(await start(), '', 'an exclusion');
  await nothing();
  await addTemporarily(m, CODE);
  rmDir(path.join(m.clone, 'review/skills/code-review'));
  const added = await state(m, { loadedItems: [] });
  assert.deepEqual([added.start, added.setup.temporary.entries.length, added.setup.problems], ['', 1, []], 'an addition, with nothing else');
  await m.mgr.removeTemporary({ project: PROJECT });
  await nothing();
  assert.equal(await start(), 'choose');

  writeDefault(m.options.dataDir, { enabled: ['team-test:gone'] });
  await m.mgr.rebuildAndPublish();
  assert.equal(await start(), '', 'a default that is not empty');
  writeDefault(m.options.dataDir, { excluded: ['team-test:gone'] });
  await m.mgr.rebuildAndPublish();
  assert.equal(await start(), '', 'a default with an exclusion only');
  writeDefault(m.options.dataDir, {});
  const data = dataOf(m);
  data.presets.push({ id: 'empty', name: 'Empty', enabled: [], excluded: [] });
  data.projects[PROJECT] = { ...data.projects[PROJECT], presetId: 'empty' };
  fs.writeFileSync(setupFile(m), JSON.stringify(data));
  await m.mgr.rebuildAndPublish();
  const chosen = await state(m);
  assert.deepEqual([chosen.start, chosen.project.preset.name], ['', 'Empty'], 'an empty preset that was chosen');
});

test('without a repository a project and Settings start with adding one, whatever is left of the project', async (t) => {
  const m = await makeManager(t);
  await addTemporarily(m, `${DOCS}/skills/write-readme`);
  await m.mgr.removeRepository({ key: m.key });
  for (const more of [{ loadedItems: [] }, { loadedItems: [], delivered: false }]) {
    assert.equal((await state(m, more)).start, 'repository');
  }
  const left = await state(m, { loadedItems: [] });
  assert.deepEqual([left.setup.temporary.entries.length, Boolean(left.setup.customizations)], [1, true]);
  const settings = await m.mgr.getState({ settings: true });
  assert.equal(settings.start, 'repository');
  for (const answer of [left, settings]) {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(answer)), answer, 'OpenCode refuses an undefined value');
  }
});

test('Settings says where to choose while no project and no default has anything', async (t) => {
  const m = await makeManager(t);
  const settings = async () => (await m.mgr.getState({ settings: true })).start;
  assert.equal(await settings(), '', 'a project with a choice');
  fs.rmSync(setupFile(m));
  assert.equal(await settings(), 'choose');
  await m.mgr.toggleItem({ id: CODE, checked: true });
  await m.mgr.toggleItem({ id: CODE, checked: false });
  assert.equal(await settings(), '', 'an untick is a choice');
  await m.mgr.resetChoices({ project: PROJECT });
  assert.ok(dataOf(m).projects[PROJECT], 'its record stays');
  assert.equal(await settings(), 'choose', 'after a reset nothing is on');
  await addTemporarily(m, CODE);
  assert.equal(await settings(), '', 'a temporary addition');
  await m.mgr.removeTemporary({ project: PROJECT });
  assert.equal(await settings(), 'choose');
  const data = dataOf(m);
  data.presets.push({ id: 'empty', name: 'Empty', enabled: [], excluded: [] });
  data.projects[PROJECT].presetId = 'empty';
  fs.writeFileSync(setupFile(m), JSON.stringify(data));
  assert.equal(await settings(), '', 'an empty preset that was chosen');
  fs.rmSync(setupFile(m));
  for (const value of [{ enabled: [DOCS] }, { excluded: [DOCS] }]) {
    writeDefault(m.options.dataDir, value);
    assert.equal(await settings(), '', 'a default that is not empty');
  }
  writeFile(m.root, 'team-plugins.json', '{');
  assert.ok(!('start' in await m.mgr.getState({ settings: true })), 'as there are no repositories either');
  assert.ok(!('start' in await state(m, { loadedItems: [] })));
});
