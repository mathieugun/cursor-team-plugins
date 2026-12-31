'use strict';

// Temporary additions in OpenCode (request 102): the actions and what the panel is told. The publication and the session
// side are in opencode-additions.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { execFileSync } = require('child_process');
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
  assert.equal(await rowNamed(m, 'Other'), undefined, 'not offered again');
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
  assert.deepEqual(docs.skipped.map((s) => [s.name, s.why]), [[`skill code-review · ${DOCS}`, 'name already used']]);
  await add(m, 'Docs (test)');
  assert.deepEqual(loadedIds(m, store(m).of(PROJECT)).filter((id) => id.endsWith('code-review')), [CODE]);
  assert.equal((await itemOf(m, `${DOCS}/skills/code-review`)).collision !== null, true);
  const twice = (await list(m)).rows.find((r) => r.source.id === `${REVIEW}/skills/twice`);
  assert.deepEqual([twice.items, twice.skipped.length, twice.section], [0, 1, 'Can\'t come on now'], 'docs was added first');
  // both ticked: docs comes first, and the other is chosen without being in use
  choose(m.options.dataDir, { enabled: [CODE, `${DOCS}/skills/code-review`] });
  const lost = (await list(m)).rows.find((r) => r.source.id === CODE);
  assert.deepEqual([lost.section, lost.skipped[0].reason], ['Can\'t come on now', `same name as ${DOCS}/skills/code-review`]);
});

test('the picker says what waits for a review or is not loaded, and never that it is active', async (t) => {
  const m = await makeManager(t, FILES);
  const LINT = `${REVIEW}/mcp/lint`;
  choose(m.options.dataDir, { enabled: [CODE, LINT] });
  teamPreset(m, 'Everyday', [CODE, LINT]);
  await m.mgr.rebuildAndPublish();
  const sections = async (loaded) => {
    const loadedItems = loaded?.map((id) => ({ repoKey: m.key, id, kind: 'skill', context: null }));
    const { rows } = await m.mgr.listTemporary({ project: PROJECT, context: { ...context, ...(loaded ? { delivered: true, loadedItems } : {}) } });
    return Object.fromEntries(rows.map((r) => [r.label, [r.section, r.items, r.skipped.filter((s) => s.why !== 'not used in OpenCode').map((s) => s.reason).join()]]));
  };
  const active = ['Already active', 0, ''];
  const before = await sections([CODE, LINT]);
  assert.deepEqual([before.Everyday, before['code-review'], before.lint], [active, active, active]);
  assert.deepEqual((await sections()).lint, active, 'the choices decide while OpenCode has not taken everything');
  assert.deepEqual((await sections([CODE])).lint, ['Can\'t come on now', 0, 'not loaded yet']);

  m.push({
    'review/opencode/agents/reviewer.md': agentText('Changed.'),
    'review/opencode/mcp.json': JSON.stringify({ servers: { lint: lint('b.js') } }),
    'review/agents/newcomer.md': '---\nname: newcomer\ndescription: d\n---\nx\n',
    'review/opencode/agents/newcomer.md': agentText('New.').replace('name: reviewer', 'name: newcomer'),
  });
  await m.mgr.syncNow();
  const waits = ['Can\'t come on now', 0, 'waiting for your review'];
  const after = await sections([CODE]);
  assert.deepEqual([after.Everyday, after.lint, after.newcomer], [waits, waits, waits]);
  assert.deepEqual(after.reviewer, ['Available to add', 1, ''], 'its last accepted version runs');
  assert.deepEqual(after['code-review'], active);
  const early = await sections();
  assert.deepEqual([early.lint, early.newcomer], [waits, waits], 'also before OpenCode has taken everything');
});

test('a mixed choice says what it adds, and what OpenCode does not use; what is still loaded adds nothing', async (t) => {
  const m = await codeOn(t);
  const STYLE = `${REVIEW}/rules/style.mdc`;
  teamPreset(m, 'Mixed', [CODE, COMMAND, STYLE]);
  const mixed = await rowNamed(m, 'Mixed');
  assert.deepEqual([mixed.section, mixed.items, mixed.names], ['Available to add', 1, ['review-pr']]);
  assert.deepEqual(mixed.skipped.map((s) => [s.name, s.why]), [[`rule style · ${REVIEW}`, 'not used in OpenCode']]);
  const loadedItems = [CODE, COMMAND].map((id) => ({ repoKey: m.key, id, kind: 'skill', context: null }));
  const { rows } = await m.mgr.listTemporary({ project: PROJECT, context: { ...context, delivered: true, loadedItems } });
  assert.deepEqual(['Mixed', 'review-pr'].map((label) => rows.find((r) => r.label === label).section), Array(2).fill('Already active'));
});

test('names are those of the versions that run: an update that waits neither takes one nor frees one', async (t) => {
  const m = await codeOn(t);
  const named = (name, body) => agentText(body).replace('name: reviewer', `name: ${name}`);
  const row = async () => (await m.mgr.listTemporary({ project: PROJECT, context: { ...context, builtins: { agents: ['plan'] } } })).rows
    .find((r) => r.source.id === AGENT);
  const file = 'review/opencode/agents/reviewer.md';
  m.push({ [file]: named('plan', 'Changed.') });
  await m.mgr.syncNow();
  assert.deepEqual([(await row()).section, (await row()).names.length], ['Available to add', 1]);
  // only what is on can be accepted
  choose(m.options.dataDir, { enabled: [CODE, AGENT] });
  await m.mgr.rebuildAndPublish();
  await m.mgr.acceptPaused({ ids: [AGENT] });
  choose(m.options.dataDir, { enabled: [CODE] });
  await m.mgr.rebuildAndPublish();
  const taken = await row();
  assert.deepEqual([taken.section, taken.skipped[0].reason], ['Can\'t come on now', 'same name as OpenCode built-in']);
  m.push({ [file]: named('reviewer', 'Again.') });
  await m.mgr.syncNow();
  assert.equal((await row()).section, 'Can\'t come on now', 'the version that runs still has the name');
});

test('the preview before adding gives the names of the list: those of the versions that run', async (t) => {
  const m = await codeOn(t);
  const named = (name, body) => agentText(body).replace('name: reviewer', `name: ${name}`);
  const file = 'review/opencode/agents/reviewer.md';
  const here = { ...context, builtins: { agents: ['plan'] } };
  const newcomer = `${REVIEW}/agents/newcomer.md`;
  const look = async (id) => {
    const { source, section } = (await m.mgr.listTemporary({ project: PROJECT, context: here })).rows.find((r) => r.source.id === id);
    const { view, token } = await m.mgr.previewTemporary({ project: PROJECT, source, context: here });
    const lines = (title) => (view.sections.find((one) => one.title === title)?.items || []).length;
    return { source, token, shown: [section, lines('Turns on'), lines('Name already used in this project')] };
  };
  m.push({
    [file]: named('plan', 'Changed.'),
    'review/agents/newcomer.md': '---\nname: newcomer\ndescription: d\n---\nx\n',
    'review/opencode/agents/newcomer.md': named('plan', 'New.'),
  });
  await m.mgr.syncNow();
  assert.deepEqual((await look(newcomer)).shown, ['Can\'t come on now', 0, 1], 'accepting it would not help');
  const free = await look(AGENT);
  assert.deepEqual(free.shown, ['Available to add', 1, 0], 'its last accepted version has a free name');
  await m.mgr.addTemporary({ project: PROJECT, source: free.source, token: free.token, context: here });
  assert.ok(loadedIds(m, store(m).of(PROJECT)).includes(AGENT));

  // the version that runs has the taken name, and the update that waits would free it
  await m.mgr.acceptPaused({ project: PROJECT, ids: [AGENT] });
  await m.mgr.removeTemporary({ project: PROJECT, ids: null });
  await settle(m);
  m.push({ [file]: named('reviewer', 'Again.') });
  await m.mgr.syncNow();
  assert.deepEqual((await look(AGENT)).shown, ['Can\'t come on now', 0, 1]);
});

test('a preset switch, Catalog and a team preset take the names of the versions that run', async (t) => {
  const named = (name, body) => agentText(body).replace('name: reviewer', `name: ${name}`);
  const file = 'review/opencode/agents/reviewer.md';
  const here = { ...context, projectDir: PROJECT_DIR, builtins: { agents: ['plan'] } };
  for (const [runs, waits, isTaken] of [['reviewer', 'plan', false], ['plan', 'reviewer', true]]) {
    const m = await makeManager(t, {
      [file]: named(runs, 'One.'),
      '.cursor-plugin/marketplace.json': JSON.stringify({
        name: 'team-test',
        plugins: ['review', 'docs'].map((plugin) => ({ name: plugin, source: `./${plugin}` })),
        teamPresets: { everyone: { enable: ['review'] } },
      }),
    });
    choose(m.options.dataDir, { enabled: [CODE, AGENT] });
    await m.mgr.rebuildAndPublish();
    m.push({ [file]: named(waits, 'Two.') });
    await m.mgr.syncNow();
    const ticked = (await m.mgr.getState({ project: PROJECT, ...here })).plugins.flatMap((p) => p.items).find((i) => i.id === AGENT);
    assert.deepEqual([ticked.paused.reason, ticked.collision !== null], ['changed', isTaken], `Catalog, ${runs} runs`);
    const team = await m.mgr.getPreset({ project: PROJECT, context: here, team: { repoKey: m.key, name: 'everyone' } });
    assert.equal(team.items.find((i) => i.id === AGENT).collision !== undefined, isTaken, `team preset, ${runs} runs`);
    teamPreset(m, 'Both', [CODE, AGENT]);
    choose(m.options.dataDir, { enabled: [CODE] });
    await m.mgr.rebuildAndPublish();
    const { view } = await m.mgr.previewPreset({ project: PROJECT, context: here, action: { type: 'use', id: 'Both' } });
    const has = (title) => view.sections.some((one) => one.title === title);
    assert.deepEqual([has('Turns on'), has('Name already used in this project')], [!isTaken, isTaken], `switch, ${runs} runs`);
  }
});

test('an agent that was never accepted says that its name is taken, which accepting would not change', async (t) => {
  const m = await codeOn(t);
  const agent = (name) => agentText('New.').replace('name: reviewer', `name: ${name}`);
  m.push({
    'review/agents/first.md': '---\nname: first\ndescription: d\n---\nx\n',
    'review/opencode/agents/first.md': agent('plan'),
    'review/agents/second.md': '---\nname: second\ndescription: d\n---\nx\n',
    'review/opencode/agents/second.md': agent('plan'),
  });
  await m.mgr.syncNow();
  const reasons = async (more) => {
    const { rows } = await m.mgr.listTemporary({ project: PROJECT, context: { ...context, ...more } });
    const reasonIn = (row, id) => row.skipped.find((s) => s.name.includes(id)).reason;
    const alone = ['first', 'second'].map((name) => rows.find((r) => r.source.id === `${REVIEW}/agents/${name}.md`).skipped[0].reason);
    const whole = rows.find((r) => r.source.id === REVIEW);
    assert.deepEqual(['first', 'second'].map((name) => reasonIn(whole, name)), alone, 'the same in the row of their plugin');
    return alone;
  };
  assert.deepEqual(await reasons({ builtins: { agents: ['plan'] } }), Array(2).fill('same name as OpenCode built-in'));
  assert.deepEqual(await reasons({}), Array(2).fill('waiting for your review'), 'one that waits takes no name from another');
});

test('an agent that waits says that its name goes to the agent of its plugin that comes first', async (t) => {
  const m = await codeOn(t);
  const copy = (name) => ({
    [`review/agents/${name}.md`]: `---\nname: ${name}\ndescription: d\n---\nx\n`,
    [`review/opencode/agents/${name}.md`]: agentText('Copied.'),
  });
  m.push({ ...copy('zzz'), ...copy('aaa') });
  await m.mgr.syncNow();
  const { skipped } = (await list(m)).rows.find((r) => r.source.id === REVIEW);
  const reasonOf = (name) => skipped.find((s) => s.name.includes(name)).reason;
  assert.equal(reasonOf('zzz'), `same name as ${AGENT}`);
  assert.equal(reasonOf('aaa'), 'waiting for your review', 'once accepted, it comes first');
});

test('an agent that waits runs as its snapshot has it when git no longer has that version', async (t) => {
  const m = await makeManager(t, FILES);
  choose(m.options.dataDir, { enabled: [CODE, AGENT] });
  await m.mgr.rebuildAndPublish();
  m.push({ 'review/opencode/agents/reviewer.md': agentText('Changed.') });
  await m.mgr.syncNow();
  const section = async () => (await list(m)).rows.find((r) => r.source.id === AGENT).section;
  assert.equal(await section(), 'Already active');
  const [file] = fs.readdirSync(path.join(m.options.dataDir, 'accepted')).filter((f) => f.endsWith('.json'));
  const recordFile = path.join(m.options.dataDir, 'accepted', file);
  const text = fs.readFileSync(recordFile, 'utf8');
  const gone = text.replace(/("commit":\s*)"[0-9a-f]{40}"/g, `$1"${'0'.repeat(40)}"`);
  assert.notEqual(gone, text);
  fs.writeFileSync(recordFile, gone);
  assert.equal(await section(), 'Already active');
  // a damaged list names no snapshot, and stops nothing
  const listFile = path.join(m.options.dataDir, 'resolved.json');
  const manifest = JSON.parse(fs.readFileSync(listFile, 'utf8'));
  manifest.snapshots = Object.fromEntries(Object.keys(manifest.snapshots).map((key) => [key, 1]));
  fs.writeFileSync(listFile, JSON.stringify(manifest));
  assert.equal(await section(), 'Can\'t come on now');
});

test('a clone that lost its git data: what still runs keeps the name of its version', async (t) => {
  const m = await codeOn(t);
  await add(m, 'reviewer');
  m.push({ 'review/opencode/agents/reviewer.md': agentText('Changed.').replace('name: reviewer', 'name: plan') });
  await m.mgr.syncNow();
  fs.rmSync(path.join(m.clone, '.git', 'HEAD'));
  const { rows } = await m.mgr.listTemporary({ project: PROJECT, context: { ...context, builtins: { agents: ['plan'] } } });
  const row = rows.find((r) => r.source.id === REVIEW);
  assert.ok(!row.skipped.some((one) => one.reason.startsWith('same name')), JSON.stringify(row.skipped));
  assert.ok(loadedIds(m, store(m).of(PROJECT)).includes(AGENT));
  // nor is its snapshot there any more
  fs.rmSync(store(m).of(PROJECT)[0].items.find((item) => item.id === AGENT).file);
  const gone = (await list(m)).rows.find((r) => r.source.id === REVIEW).skipped.find((one) => one.name.startsWith('agent reviewer'));
  assert.equal(gone.reason, 'its repository can\'t be read');
});

test('a preset whose agent waits to be turned off says that its accepted version comes on', async (t) => {
  const m = await makeManager(t, FILES);
  choose(m.options.dataDir, { enabled: [CODE, AGENT] });
  await m.mgr.rebuildAndPublish();
  m.push({ 'review/opencode/agents/reviewer.md': agentText('Off.').replace('mode: subagent', 'mode: subagent\ndisabled: true') });
  await m.mgr.syncNow();
  teamPreset(m, 'Both', [CODE, AGENT]);
  choose(m.options.dataDir, { enabled: [CODE] });
  await m.mgr.rebuildAndPublish();
  const action = { type: 'use', id: 'Both' };
  const { view } = await m.mgr.previewPreset({ project: PROJECT, context, action });
  const lines = (title) => (view.sections.find((one) => one.title === title)?.items || []).filter((one) => one.startsWith('agent reviewer'));
  assert.deepEqual(['Turns on', 'Not used in OpenCode', 'Waits for your review'].map((title) => lines(title).length), [1, 0, 1], JSON.stringify(view));
  assert.equal((await rowNamed(m, 'reviewer')), undefined, 'nobody starts to use what the team turns off');
  const added = await preview(m, (await list(m)).rows.find((r) => r.source.id === REVIEW).source);
  const unused = added.view.sections.find((one) => one.title === 'Not used in OpenCode').items;
  assert.ok(unused.some((one) => one.startsWith('agent reviewer')), 'as the list says');
  await actOnPreset(m.mgr, action, PROJECT);
  assert.ok(loadedIds(m, []).includes(AGENT));
});

test('a repository whose clone lost its git data offers only what is published', async (t) => {
  const m = await codeOn(t);
  const sections = async () => Object.fromEntries((await list(m)).rows.map((r) => [r.source.id, [r.section, r.skipped.map((s) => s.reason).join()]]));
  assert.equal((await sections())[COMMAND][0], 'Available to add');
  const { source } = (await list(m)).rows.find((r) => r.source.id === README);
  const { token } = await preview(m, source);
  await m.mgr.addTemporary({ project: PROJECT, source, token, context });
  const gitDir = path.join(m.clone, '.git');
  for (const damage of [
    () => fs.renameSync(path.join(gitDir, 'HEAD'), path.join(gitDir, 'HEAD.away')),
    () => fs.rmSync(gitDir, { recursive: true, force: true }),
  ]) {
    damage();
    const after = await sections();
    assert.deepEqual(after[COMMAND], ['Can\'t come on now', 'its repository can\'t be read']);
    assert.deepEqual(after[CODE], ['Already active', '']);
    assert.deepEqual(after[DOCS], ['Already active', ''], 'its only item was added before');
  }
  const { view } = await preview(m, (await list(m)).rows.find((r) => r.source.id === COMMAND).source);
  assert.deepEqual(view.sections.map((one) => [one.title, one.items]), [
    ['Can\'t come on now', [`command review-pr · ${REVIEW} — its repository can't be read`]],
  ]);
  // a damaged list of what is published names nothing, and stops nothing
  const file = path.join(m.options.dataDir, 'resolved.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.items.push(null);
  fs.writeFileSync(file, JSON.stringify(manifest));
  assert.deepEqual((await sections())[CODE], ['Already active', '']);
});

test('an update that waits does not take the name of another agent', async (t) => {
  const helper = agentText('Help.').replace('name: reviewer', 'name: helper');
  const m = await makeManager(t, {
    ...FILES,
    'review/agents/helper.md': '---\nname: helper\ndescription: d\n---\nx\n',
    'review/opencode/agents/helper.md': helper,
  });
  choose(m.options.dataDir, { enabled: [AGENT] });
  await m.mgr.rebuildAndPublish();
  m.push({ 'review/opencode/agents/reviewer.md': agentText('Changed.').replace('name: reviewer', 'name: helper') });
  await m.mgr.syncNow();
  const row = (await list(m)).rows.find((r) => r.source.id === `${REVIEW}/agents/helper.md`);
  assert.deepEqual([row.section, row.items], ['Available to add', 1], JSON.stringify(row.skipped));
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

  // the first repository can't be read, and its skill was never published: the other one gets the name
  await m.mgr.removeTemporary({ project: PROJECT, ids: null });
  await settle(m);
  const config = JSON.parse(fs.readFileSync(m.options.configFile, 'utf8'));
  const [first] = fs.readdirSync(m.mgr.paths.reposDir).map((key) => path.join(m.mgr.paths.reposDir, key))
    .filter((dir) => execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8' }).trim() === config.repositories[0]);
  fs.rmSync(path.join(first, '.git', 'HEAD'));
  const left = await rowNamed(m, 'Same name');
  assert.deepEqual([left.section, left.items, left.skipped.map((one) => one.reason)], ['Available to add', 1, ['its repository can\'t be read']]);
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
