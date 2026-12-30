'use strict';

// Temporary additions in OpenCode (request 102): the actions and what the panel is told. The publication and the session
// side are in opencode-additions.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const additionsLib = require('../opencode/additions');
const rpcLib = require('../opencode/rpc');
const setupLib = require('../lib/setup');
const { acquireLock, releaseLock } = require('../lib/lock');
const {
  PROJECT, PROJECT_DIR, RULE, ruleText, makeBase, makeManager, choose, choicesOf, actOnPreset,
} = require('./opencode-helpers');

const REVIEW = 'team-test:review';
const DOCS = 'team-test:docs';
const CODE = `${REVIEW}/skills/code-review`;
const CHECK = `${REVIEW}/skills/security-check`;
const COMMAND = `${REVIEW}/commands/review-pr.md`;
const AGENT = `${REVIEW}/agents/reviewer.md`;
const ALWAYS = `${REVIEW}/rules/always.mdc`;
const README = `${DOCS}/skills/write-readme`;
const agentText = (body) => `---\nname: reviewer\nmode: subagent\n---\n${body}\n`;
const lint = (command = 'a.js') => ({ type: 'local', command: ['node', command, '--token=SECRET-ARG'], environment: { KEY: 'SECRET-ENV' } });
const FILES = {
  [RULE]: ruleText(true, 'Be kind.'),
  'review/opencode/agents/reviewer.md': agentText('Review it.'),
  'review/opencode/mcp.json': JSON.stringify({ servers: { lint: lint() } }),
};
const context = { directory: PROJECT_DIR };
const teamPreset = (m, name, enabled) => {
  const file = path.join(m.options.dataDir, 'setup.json');
  const data = setupLib.readSetup(file);
  data.presets.push({ id: name, name, enabled, excluded: [] });
  fs.writeFileSync(file, JSON.stringify(data));
};

// Code is ticked, nothing else.
async function codeOn(t, files = FILES) {
  const m = await makeManager(t, files);
  choose(m.options.dataDir, { enabled: [CODE] });
  await m.mgr.rebuildAndPublish();
  return m;
}

const list = (m) => m.mgr.listTemporary({ project: PROJECT, context });
const rowNamed = async (m, label) => (await list(m)).rows.find((r) => r.label === label);
const preview = (m, source) => m.mgr.previewTemporary({ project: PROJECT, source, context });
async function add(m, label) {
  const { source } = await rowNamed(m, label);
  const { token } = await preview(m, source);
  return m.mgr.addTemporary({ project: PROJECT, source, token, context });
}
const settle = (m) => m.mgr.setUpdateInterval({ minutes: 5 }); // runs after what is queued
const state = (m, more = {}) => m.mgr.getState({ project: PROJECT, directory: PROJECT_DIR, ...more });
const itemsOf = async (m) => (await state(m)).plugins.flatMap((p) => [...p.items, ...p.unsupported]);
const itemOf = async (m, id) => (await itemsOf(m)).find((i) => i.id === id);
const supplied = async (m) => (await itemsOf(m)).filter((i) => i.temporary).map((i) => i.id).sort();
const loadedIds = (m, records) => Object.values(require('../opencode/resolved').loadActiveFromResolved({
  resolvedFile: m.mgr.paths.resolvedFile, projectKey: PROJECT, env: {}, home: m.root, managedDir: path.join(m.root, 'managed'), additions: records,
}).active).flat().map((i) => i.id).sort();
const store = (m) => additionsLib.open(m.options.dataDir);
const onDisk = (m) => ['setup.json', ...fs.readdirSync(path.join(m.options.dataDir, 'accepted')).map((f) => `accepted/${f}`)]
  .map((file) => [file, fs.readFileSync(path.join(m.options.dataDir, file), 'utf8')]);

test('overlapping additions: removing, keeping and clearing change only what nothing else has, and only Keep writes', async (t) => {
  const m = await codeOn(t);
  choose(m.options.dataDir, { enabled: [CODE], excluded: [CHECK] });
  teamPreset(m, 'Debugging', [CODE, CHECK, COMMAND]);
  teamPreset(m, 'Performance', [COMMAND, README]);
  await m.mgr.rebuildAndPublish();
  const before = onDisk(m);
  await add(m, 'Debugging');
  await add(m, 'Performance');
  assert.deepEqual(await supplied(m), [CODE, CHECK, COMMAND, README].sort());
  assert.deepEqual(loadedIds(m, store(m).of(PROJECT)), [CODE, CHECK, COMMAND, README].sort());
  const [debugging, performance] = store(m).of(PROJECT).map((r) => r.entry.id);

  await m.mgr.removeTemporary({ project: PROJECT, ids: [debugging] });
  await settle(m);
  assert.deepEqual(loadedIds(m, store(m).of(PROJECT)), [CODE, COMMAND, README].sort(), 'the command stays with Performance');
  assert.deepEqual(onDisk(m), before);

  await m.mgr.keepTemporary({ project: PROJECT, id: README });
  assert.deepEqual([...choicesOf(m.options.dataDir).enabled].sort(), [CODE, README].sort());
  assert.equal(store(m).of(PROJECT).length, 1, 'the addition stays');
  await m.mgr.removeTemporary({ project: PROJECT });
  await settle(m);
  assert.equal(store(m).of(PROJECT).length, 0);
  assert.deepEqual(loadedIds(m, []).sort(), [CODE, README].sort());
  assert.deepEqual(choicesOf(m.options.dataDir).excluded, [CHECK]);
  assert.ok(performance);
});

test('Keep refuses an item that became unsupported after the addition was made', async (t) => {
  const m = await codeOn(t);
  await add(m, 'always');
  m.push({ [RULE]: ruleText(false, 'Be kind.') });
  await m.mgr.syncNow();
  const before = onDisk(m);
  await assert.rejects(m.mgr.keepTemporary({ project: PROJECT, id: ALWAYS }), { code: 'stale' });
  assert.deepEqual(onDisk(m), before);
  const answer = await state(m, { loadedItems: [{ repoKey: m.key, id: ALWAYS }] });
  assert.ok(answer.plugins.find((p) => p.id === REVIEW).unsupported.some((item) => item.id === ALWAYS));
  assert.equal(answer.setup.active.groups.flatMap((group) => group.items).find((item) => item.id === ALWAYS).unusable, true);
});

test('Clear is said at once, although a sync holds the queue and the publication fails', async (t) => {
  const m = await codeOn(t);
  await add(m, 'write-readme');
  // another process publishes, so that what is queued waits
  assert.ok(acquireLock(m.mgr.paths.publishLockFile));
  const blocked = m.mgr.rebuildAndPublish();
  const answer = await m.mgr.removeTemporary({ project: PROJECT, ids: null });
  assert.equal(typeof answer.generation, 'number');
  assert.deepEqual(await supplied(m), []);
  assert.deepEqual(loadedIds(m, store(m).of(PROJECT)), [CODE]);
  fs.writeFileSync(path.join(m.options.dataDir, 'setup.json'), '{');
  releaseLock(m.mgr.paths.publishLockFile);
  assert.equal((await blocked).ok, false);
  assert.equal((await m.mgr.rebuildAndPublish()).ok, false);
  assert.deepEqual(store(m).of(PROJECT), []);
});

test('an addition holds what it was added with: a later item, an edited or a deleted preset change nothing', async (t) => {
  const m = await codeOn(t);
  teamPreset(m, 'Docs', [DOCS]);
  await add(m, 'Docs');
  m.push({ 'docs/skills/later/SKILL.md': '---\nname: later\ndescription: d\n---\nx\n' });
  await m.mgr.syncNow();
  assert.deepEqual(await supplied(m), [README]);
  await actOnPreset(m.mgr, { type: 'delete', id: 'Docs' });
  assert.deepEqual(await supplied(m), [README]);
  assert.equal((await rowNamed(m, 'later')).items, 1, 'and can be added by itself');
});

test('what would add something else than what was shown is refused, and so is a list that is out of date', async (t) => {
  const m = await codeOn(t);
  teamPreset(m, 'Some', [README]);
  const { source } = await rowNamed(m, 'Some');
  const shown = await preview(m, source);
  await assert.rejects(m.mgr.addTemporary({ project: PROJECT, source, context }), { code: 'stale' });
  await actOnPreset(m.mgr, { type: 'rename', id: 'Some', name: 'Other' });
  await assert.rejects(m.mgr.addTemporary({ project: PROJECT, source, token: shown.token, context }), { code: 'stale' });
  assert.deepEqual(store(m).of(PROJECT), []);
  await assert.rejects(preview(m, { ...source, version: 'old' }), { code: 'stale' });
  await add(m, 'Other');
  await assert.rejects(preview(m, source), { code: 'validation' }, 'already added');
  assert.equal((await rowNamed(m, 'Other')).added, true);
});

test('only what runs code is shown first', async (t) => {
  const m = await codeOn(t);
  const runs = async (label) => (await preview(m, (await rowNamed(m, label)).source)).runsCode;
  assert.equal(await runs('write-readme'), false);
  assert.equal(await runs('reviewer'), true);
  assert.equal(await runs('lint'), true);
  assert.equal(await runs('Review (test)'), true);
  const shown = await preview(m, (await rowNamed(m, 'write-readme')).source);
  assert.match(shown.view.about[0], /^Every chat in team-plugins-test-project on this OpenCode server/);
  assert.equal(shown.view.confirm, 'Add temporarily');
  fs.writeFileSync(path.join(m.clone, 'docs/skills/write-readme/run.sh'), 'echo test\n');
  const withLocalEdit = await preview(m, (await rowNamed(m, 'write-readme')).source);
  assert.equal(withLocalEdit.runsCode, true);
  assert.match(JSON.stringify(withLocalEdit.view.sections), /Skills with scripts or additional files/);
});

test('the lasting name stays, and of two additions the earlier one', async (t) => {
  const m = await codeOn(t);
  m.push({
    'docs/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: other\n---\nx\n',
    'docs/skills/twice/SKILL.md': '---\nname: twice\ndescription: d\n---\nx\n',
    'review/skills/twice/SKILL.md': '---\nname: twice\ndescription: d\n---\nx\n',
  });
  await m.mgr.syncNow();
  const rows = (await list(m)).rows;
  const docs = rows.find((r) => r.label === 'Docs (test)' && r.source.kind === 'plugin');
  assert.deepEqual(docs.skipped.map((s) => [s.name, s.taken]), [[`skill code-review · ${DOCS}`, true]]);
  await add(m, 'Docs (test)');
  assert.deepEqual(loadedIds(m, store(m).of(PROJECT)).filter((id) => id.endsWith('code-review')), [CODE]);
  assert.equal((await itemOf(m, `${DOCS}/skills/code-review`)).collision !== null, true);
  const twice = (await list(m)).rows.find((r) => r.source.id === `${REVIEW}/skills/twice`);
  assert.deepEqual([twice.items, twice.skipped.length], [0, 1], 'docs was added first');
});

test('the picker and preview use the same repository order as the session for equal names', async (t) => {
  const base = makeBase(t);
  const other = 'second:docs/skills/code-review';
  base.write({ repositories: [base.remote(), base.remote('second')] });
  base.push({ 'docs/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: other\n---\nx\n' }, 'second');
  const m = { ...base, mgr: base.manager() };
  await m.mgr.syncNow();
  choose(m.options.dataDir, {});
  teamPreset(m, 'Same name', [CODE, other]);
  const row = await rowNamed(m, 'Same name');
  assert.deepEqual(row.skipped.map((item) => item.name), ['skill code-review · second:docs']);
  const look = await preview(m, row.source);
  assert.deepEqual(look.view.sections.find((one) => one.title === 'Turns on').items, [`skill code-review · ${REVIEW}`]);
  await m.mgr.addTemporary({ project: PROJECT, source: row.source, token: look.token, context });
  assert.deepEqual(loadedIds(m, store(m).of(PROJECT)), [CODE]);
});

test('an item that is only temporary counts and has no problem of a loaded item that nothing wants', async (t) => {
  const m = await codeOn(t);
  const given = () => loadedIds(m, store(m).of(PROJECT)).map((id) => ({ repoKey: m.key, id }));
  const before = (await state(m, { loadedItems: given() })).repositories[0].counts;
  await add(m, 'write-readme');
  const loadedItems = given();
  const answer = await state(m, { loadedItems });
  const readme = answer.plugins.flatMap((p) => p.items).find((i) => i.id === README);
  assert.deepEqual([readme.selected, readme.published, readme.loaded, readme.temporary.length], [false, true, true, 1]);
  assert.equal(answer.repositories[0].counts.active, before.active + 1);
  assert.equal(answer.plugins.find((p) => p.id === DOCS).checked, false, 'the box of the plugin ignores it');
  const active = answer.setup.active.groups.flatMap((g) => g.items).find((i) => i.id === README);
  assert.deepEqual([active.note, active.checked, active.quiet], ['temporary', false, true]);
  assert.match(active.help, /Temporary in this project from write-readme \(team-test · Docs \(test\) · skill\)/);
  assert.doesNotMatch(active.help, /still loaded/);
  assert.deepEqual(answer.setup.problems, []);
  const [entry] = answer.setup.temporary.entries;
  assert.deepEqual([entry.label, entry.single, entry.removes, entry.items.map((i) => i.temporaryOnly)], ['write-readme', true, 1, [true]]);

  await m.mgr.keepTemporary({ project: PROJECT, id: README });
  const kept = await state(m, { loadedItems });
  assert.equal(kept.setup.active.groups.flatMap((g) => g.items).find((i) => i.id === README).note, 'also temporary');
  assert.equal(kept.setup.temporary.entries[0].removes, 0);
});

test('a switch of preset does not say that what an addition supplies is turned off', async (t) => {
  const m = await codeOn(t);
  teamPreset(m, 'None', []);
  teamPreset(m, 'Same', [CODE]);
  choose(m.options.dataDir, {});
  const data = setupLib.readSetup(path.join(m.options.dataDir, 'setup.json'));
  data.projects[PROJECT].presetId = 'Same';
  fs.writeFileSync(path.join(m.options.dataDir, 'setup.json'), JSON.stringify(data));
  await m.mgr.rebuildAndPublish();
  const off = async () => (await m.mgr.previewPreset({ project: PROJECT, context, action: { type: 'use', id: 'None' } }))
    .view.sections.find((s) => s.title === 'Turns off')?.items || [];
  assert.match((await off()).join(), /code-review/);
  store(m).add(PROJECT, require('../lib/temporary').catalogEntry(
    { name: REVIEW, repoKey: m.key, repo: 'team-test', displayName: 'review', children: [{ id: CODE, name: 'code-review' }] },
    { id: CODE, name: 'code-review' },
  ));
  assert.deepEqual(await off(), []);
});

test('the panel\'s requests name their project, and no answer has an undefined value or a server\'s command', async (t) => {
  const m = await codeOn(t);
  const handlers = rpcLib.createRpcHandlers({
    getManager: () => m.mgr, getContextInfo: () => ({ directory: PROJECT_DIR, projectDir: '' }), projectKey: PROJECT,
  });
  for (const method of ['listTemporary', 'previewTemporary', 'addTemporary', 'removeTemporary', 'keepTemporary']) {
    await assert.rejects(handlers[method]({}), { code: 'validation' }, method);
    await assert.rejects(handlers[method]({ project: 'other' }), { code: 'stale' }, method);
  }
  const answers = [await handlers.listTemporary({ project: PROJECT })];
  const { source } = answers[0].rows.find((r) => r.label === 'Review (test)');
  answers.push(await handlers.previewTemporary({ project: PROJECT, source }));
  answers.push(await handlers.addTemporary({ project: PROJECT, source, token: answers[1].token }));
  answers.push(await handlers.getState({}), await handlers.listTemporary({ project: PROJECT }));
  answers.push(await handlers.keepTemporary({ project: PROJECT, id: CHECK }));
  answers.push(await handlers.removeTemporary({ project: PROJECT, ids: null }));
  await settle(m);
  for (const answer of answers) {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(answer)), answer);
  }
  assert.doesNotMatch(JSON.stringify(answers), /SECRET/);
});

test('adding, keeping, clearing and ticking a plugin accept no code that waits', async (t) => {
  const m = await codeOn(t);
  store(m).remove(PROJECT, null);
  await add(m, 'reviewer');
  m.push({ 'review/opencode/agents/reviewer.md': agentText('Other.') });
  await m.mgr.syncNow();
  const accepted = () => onDisk(m).filter(([file]) => file.startsWith('accepted/'));
  const before = accepted();
  const paused = async () => (await itemOf(m, AGENT)).paused;
  assert.ok(await paused());
  await add(m, 'security-check');
  await m.mgr.keepTemporary({ project: PROJECT, id: CHECK });
  assert.deepEqual(accepted(), before);
  await m.mgr.toggleItem({ project: PROJECT, id: REVIEW, checked: true });
  assert.ok(await paused(), 'ticking its plugin does not accept the agent of an addition');
  await m.mgr.removeTemporary({ project: PROJECT });
  await settle(m);
});
