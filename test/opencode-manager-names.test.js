'use strict';

// The two names of an agent or a skill whose file names it otherwise than its path (requests 106 and 109), and the line of an opened file that
// waits for a review.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { drawPreset } = require('../opencode/gui/presetDialog');
const { drawTemporary } = require('../opencode/gui/temporaryDialog');
const managerLib = require('../opencode/manager');
const pathsLib = require('../opencode/paths');
const resolvedLib = require('../opencode/resolved');
const { git, writeFile } = require('./helpers');
const {
  PROJECT, PROJECT_DIR, SKILL, choose, inProject, loadAll, makeBase, makeManager, openProject, serversText,
} = require('./opencode-helpers');

const REVIEW = 'team-test:review';
const FILE = 'review/opencode/agents/reviewer.md';
const AGENT = `${REVIEW}/opencode/agents/reviewer.md`;
const LINT = `${REVIEW}/opencode/mcp/lint`;
const SERVERS = 'review/opencode/mcp.json';
const COMMAND_FILE = 'review/commands/review-pr.md';
const OTHER = pathsLib.projectKey(path.resolve('/another-project'));
const context = { directory: PROJECT_DIR };

const USED_BEFORE = 'This version waits for your review. Until then, the version you accepted before is used.';
const NOT_USED_YET = 'This version waits for your review. It isn\'t used until you accept it.';
const UNKNOWN = 'Whether this version waits for a review can\'t be told now.';

const agentText = (name, body = 'Review it.', head = '') =>
  `---\nname: ${name}\nmode: subagent\n${head}permissions:\n  - { action: "*", resource: "*", effect: deny }\n---\n${body}\n`;
const lint = (version) => ({ type: 'local', command: ['node', version] });
const TEAM = {
  '.cursor-plugin/marketplace.json': JSON.stringify({
    name: 'team-test',
    plugins: [{ name: 'review', source: './review' }, { name: 'docs', source: './docs' }],
    teamPresets: { backend: { enable: ['review'] } },
  }),
  [FILE]: agentText('trusted-audit'),
};

const update = async (m, files) => {
  m.push(files);
  await m.mgr.syncNow();
};
const rowsIn = (state) => state.plugins.flatMap((p) => [...p.items, ...p.unsupported]);
const rowOf = async (m, id = AGENT, settings = false) => rowsIn(await m.mgr.getState({ settings })).find((i) => i.id === id);
const picker = async (m) => m.mgr.listTemporary({ project: PROJECT, context });
const activeNames = (state) => state.setup.active.groups.flatMap((g) => g.items).map((i) => i.name);
const noteOf = async (m, id = AGENT) => (await m.mgr.getItemFile({ id })).note;

// What the picker and the preset editor show for a filter: what is drawn, as text.
const drawn = (() => {
  const node = (type) => (first, children) => {
    if (type === 'text') {
      return { text: first, children: [] };
    }
    if (type === 'virtualList') {
      return { children: Array.from({ length: first.count }, (_, i) => first.renderRow(i)) };
    }
    return { text: type === 'checkbox' ? first.text : '', children: (children || []).filter(Boolean) };
  };
  const ui = new Proxy({}, { get: (_, type) => node(type) });
  const texts = (tree) => [tree.text, ...tree.children.flatMap(texts)].filter(Boolean);
  const on = (wanted) => ({ filter: { Text: () => wanted }, version: () => 1 });
  return {
    picker: (data, wanted) => texts(drawTemporary(ui, { data }, on(wanted))),
    editor: (data, wanted) => texts(drawPreset(ui, { kind: 'editor', name: 'New', data, changes: new Map() }, on(wanted))),
  };
})();

// Every list and preview of the reviewer, as `expected` names it.
async function shows(m, expected) {
  for (const settings of [false, true]) {
    assert.equal((await rowOf(m, AGENT, settings)).name, expected, settings ? 'Settings' : 'the panel');
  }
  const team = await m.mgr.getPreset({ team: { repoKey: m.key, name: 'backend' }, project: PROJECT });
  assert.equal(team.items.find((i) => i.id === AGENT).name, expected, 'the team preset');
  const editor = await m.mgr.getPreset({});
  assert.equal(editor.plugins.flatMap((p) => p.items).find((i) => i.id === AGENT).name, expected, 'the editor');
  const rows = await picker(m);
  assert.equal(rows.rows.find((r) => r.source.kind === 'item' && r.source.id === AGENT).label, expected, 'the picker');
  const copy = { type: 'copy', team: { repoKey: m.key, name: 'backend' }, name: 'Now', follow: false, use: false };
  const { view } = await m.mgr.previewPreset({ project: PROJECT, action: copy });
  assert.ok(view.sections.find((s) => s.title === 'Saves').items.includes(`agent ${expected} · ${REVIEW}`), 'a preview');
  // a search by either name finds it in the picker and in the editor
  for (const name of expected.match(/[\w-]+/g)) {
    assert.ok(drawn.picker(rows, name).includes(expected), `the picker, by ${name}`);
    assert.ok(drawn.editor(editor, name).includes(`${expected} · agent`), `the editor, by ${name}`);
  }
}

test('both names are shown and found, and a rename that waits keeps the name that runs', async (t) => {
  const m = await makeManager(t, TEAM);
  await shows(m, 'reviewer (trusted-audit)');
  await update(m, { [FILE]: agentText('full-audit') });
  await shows(m, 'reviewer (trusted-audit)');
  assert.equal((await rowOf(m)).paused.reason, 'changed');
  // only what is displayed has that name
  const [published] = resolvedLib.readResolved(m.mgr.paths.resolvedFile).items.filter((i) => i.id === AGENT);
  assert.deepEqual([published.name, published.openCodeName], ['reviewer', 'trusted-audit']);
  assert.deepEqual(loadAll(m.mgr, m.root).active.agents.map((a) => [a.name, a.openCodeName]), [['reviewer', 'trusted-audit']]);

  await m.mgr.acceptPaused({ ids: [AGENT] });
  await shows(m, 'reviewer (full-audit)');

  // also while nothing ticks the plugin, so that no pause is listed: ticking it would run the accepted version
  choose(m.options.dataDir, {});
  await m.mgr.rebuildAndPublish();
  await update(m, { [FILE]: agentText('other-audit') });
  await shows(m, 'reviewer (full-audit)');
  assert.equal(await noteOf(m), undefined);
  // what a plugin or a preset would add names it so too, and either name finds the row
  const list = await picker(m);
  for (const [kind, label] of [['plugin', 'Review (test)'], ['team', 'backend']]) {
    assert.ok(list.rows.find((r) => r.source.kind === kind && r.label === label).names.includes('reviewer (full-audit)'), kind);
    assert.ok(drawn.picker(list, 'full-audit').includes(label), `the ${kind} by the second name`);
  }
});

test('a disabled update keeps the name that runs, a new agent has the one it would have, and one name stays one', async (t) => {
  const m = await makeManager(t, {
    'review/agents/team/auditor.md': '---\nname: auditor\ndescription: d\n---\nx\n',
    [FILE]: agentText('trusted-audit'),
    'review/skills/quick/SKILL.md': '---\nname: Quick review\ndescription: d\n---\nQuick\n',
  });
  await update(m, {
    [FILE]: agentText('off-audit', 'Asleep.', 'disabled: true\n'),
    'review/opencode/agents/team/auditor.md': agentText('auditor'),
  });
  const state = await m.mgr.getState();
  const off = state.plugins.flatMap((p) => p.unsupported).find((i) => i.id === AGENT);
  assert.deepEqual([off.name, off.paused.reason], ['reviewer (trusted-audit)', 'changed']);
  const added = rowsIn(state).find((i) => i.id === `${REVIEW}/opencode/agents/team/auditor.md`);
  assert.deepEqual([added.name, added.paused.reason, added.published], ['team/auditor (auditor)', 'added', false]);
  // the others keep their name, and no row has a second field for it
  assert.ok(rowsIn(state).filter((i) => !['agent', 'skill'].includes(i.kind)).every((i) => !i.name.includes('(')));
  // a skill: its ID and its label
  const shown = 'quick (Quick review)';
  assert.deepEqual(rowsIn(state).filter((i) => i.kind === 'skill').map((i) => i.name).sort(), ['code-review', shown, 'security-check', 'write-readme']);
  const quick = { repoKey: m.key, id: `${REVIEW}/skills/quick`, kind: 'skill', name: 'quick', openCodeName: 'quick', label: 'Quick review' };
  for (const id of [quick.id, `${REVIEW}/skills/gone`]) {
    assert.deepEqual(activeNames(await m.mgr.getState({ loadedItems: [{ ...quick, id }] })), [shown]);
  }
  // a reload that failed leaves the label that was loaded
  assert.deepEqual(activeNames(await m.mgr.getState({ loadedItems: [{ ...quick, label: 'Older' }] })), ['quick (Older)']);
  const list = await picker(m);
  assert.ok(drawn.picker(list, 'Quick review').includes(shown) && drawn.picker(list, 'quick').includes(shown));
  assert.ok(rowsIn(state).every((i) => !Object.hasOwn(i, 'openCodeName')));

  await m.mgr.acceptPaused({ ids: [AGENT] });
  await update(m, { [FILE]: agentText('reviewer') });
  await m.mgr.acceptPaused({ ids: [AGENT] });
  assert.equal((await rowOf(m)).name, 'reviewer');
});

test('customizations, Undo, Temporary and its suppliers name an agent by both', async (t) => {
  const m = await makeManager(t, TEAM);
  const NAME = 'reviewer (trusted-audit)';
  await m.mgr.toggleItem({ id: AGENT, checked: false, undo: true });
  const unticked = await m.mgr.getState();
  assert.equal(unticked.setup.undo.label, NAME);
  assert.deepEqual(unticked.setup.customizations.items.map((i) => i.label), ['+ Review (test)', `− Review (test) / ${NAME}`]);

  const { rows } = await picker(m);
  const { source } = rows.find((r) => r.source.kind === 'item' && r.source.id === AGENT);
  const shown = await m.mgr.previewTemporary({ project: PROJECT, source, context });
  assert.equal(shown.view.title, `Add ${NAME} temporarily?`);
  assert.deepEqual(shown.view.sections.find((s) => s.title === 'Turns on').items, [`agent ${NAME} · ${REVIEW} — can't edit files, can't run commands`]);
  await m.mgr.addTemporary({ project: PROJECT, source, token: shown.token, context });
  const ref = { repoKey: m.key, id: AGENT, kind: 'agent', name: 'reviewer', openCodeName: 'trusted-audit' };
  const state = await m.mgr.getState({ loadedItems: [ref] });
  const [entry] = state.setup.temporary.entries;
  assert.deepEqual([entry.label, entry.items.map((i) => i.name)], [NAME, [NAME]]);
  const [active] = state.setup.active.groups.flatMap((g) => g.items);
  assert.match(active.help, /Temporary in this project from reviewer \(trusted-audit\) \(/);

  // Active items has what was loaded, also of what is gone
  const gone = { ...ref, id: `${REVIEW}/opencode/agents/gone.md`, name: 'gone', openCodeName: 'old-audit' };
  assert.deepEqual(activeNames(await m.mgr.getState({ loadedItems: [{ ...ref, openCodeName: 'older' }, gone] })).sort(),
    ['gone (old-audit)', 'reviewer (older)']);
});

test('Active items keeps the name that the project loaded while Catalog has the accepted one', async (t) => {
  const m = await makeManager(t, TEAM);
  const host = await openProject(t, PROJECT_DIR, m.options, { agents: true });
  const read = () => host.handlers.getState({}, {});
  assert.ok(activeNames(await read()).includes('reviewer (trusted-audit)'));
  // accepted by another instance: this one took no reload
  await update(m, { [FILE]: agentText('full-audit') });
  await m.mgr.acceptPaused({ ids: [AGENT] });
  const state = await read();
  assert.ok(activeNames(state).includes('reviewer (trusted-audit)'), activeNames(state).join());
  assert.equal(rowsIn(state).find((i) => i.id === AGENT).name, 'reviewer (full-audit)');
});

test('an opened agent or server says when it waits, and which version is used', async (t) => {
  const m = await makeManager(t, { [FILE]: agentText('reviewer'), [SERVERS]: serversText(lint('v1'), lint('t1')) });
  assert.deepEqual([await noteOf(m), await noteOf(m, LINT)], [undefined, undefined], 'accepted');
  await update(m, {
    [FILE]: agentText('reviewer', 'Changed.'),
    [SERVERS]: serversText(lint('v2'), lint('t1'), { extra: lint('e1') }),
  });
  assert.equal(await noteOf(m), USED_BEFORE);
  assert.equal(await noteOf(m, LINT), NOT_USED_YET, 'a changed server is stopped');
  assert.equal(await noteOf(m, `${REVIEW}/opencode/mcp/extra`), NOT_USED_YET);

  // only another project ticks it: paused in Settings, without a mark here
  choose(m.options.dataDir, {});
  choose(m.options.dataDir, { enabled: [AGENT] }, OTHER);
  assert.equal(await noteOf(m), USED_BEFORE);
  choose(m.options.dataDir, {}, OTHER);
  assert.equal(await noteOf(m), undefined, 'nobody ticks it');

  choose(m.options.dataDir, { enabled: [AGENT] });
  fs.rmSync(m.mgr.paths.codeCacheDir, { recursive: true, force: true });
  const withoutGit = inProject(managerLib.createManager({ ...m.options, gitPath: path.join(m.root, 'no-git') }));
  assert.equal((await withoutGit.getItemFile({ id: AGENT })).note, UNKNOWN);
});

test('the message after a sync names an agent by both, with the name that runs', async (t) => {
  const m = await makeManager(t, TEAM);
  m.push({ [FILE]: agentText('full-audit'), 'review/opencode/agents/team/auditor.md': agentText('auditor') });
  const [{ text }] = (await m.mgr.syncNow()).notices;
  assert.match(text, /Alice updated reviewer \(trusted-audit\)/);
  assert.match(text, /Alice added team\/auditor \(auditor\)/);
  assert.match(text, /: agent reviewer \(trusted-audit\), agent team\/auditor \(auditor\)\./);
});

test('an opened command says when it waits; a script beside a skill says nothing on the skill', async (t) => {
  const m = await makeManager(t);
  // Git's executable bit makes a script of it, which Windows takes from the index alone
  const executable = (rel, text) => {
    writeFile(m.work, rel, text);
    fs.chmodSync(path.join(m.work, rel), 0o755);
    git(['add', rel], m.work);
    git(['update-index', '--chmod=+x', rel], m.work);
  };
  const command = (body) => `#!/bin/sh\n---\ndescription: d\n---\n${body}\n`;
  const ID = `${REVIEW}/commands/review-pr.md`;
  executable(COMMAND_FILE, command('one'));
  await update(m, {});
  assert.equal(await noteOf(m, ID), NOT_USED_YET, 'never accepted as a script');
  await m.mgr.acceptPaused({ ids: [`${REVIEW}/script/commands/review-pr.md`] });
  assert.equal(await noteOf(m, ID), undefined);
  executable(COMMAND_FILE, command('two'));
  executable('review/skills/code-review/run.sh', '#!/bin/sh\necho 1\n');
  executable('review/null', 'echo of null\n'); // a name that must not stand for "no script"
  await update(m, {});
  assert.equal(await noteOf(m, ID), USED_BEFORE);
  assert.ok((await m.mgr.getState()).pausedScripts.some((s) => s.rel === 'skills/code-review/run.sh'));
  assert.equal(await noteOf(m, `${REVIEW}/skills/code-review`), undefined, `${SKILL} itself doesn't wait`);

  // the file of a skill can be a script too, which waits only while somebody ticks the skill
  const SKILL_ID = `${REVIEW}/skills/quick`;
  choose(m.options.dataDir, { enabled: [`${REVIEW}/skills/code-review`] });
  executable('review/skills/quick/SKILL.md', '---\nname: quick\ndescription: d\n---\nQuick\n');
  await update(m, {});
  assert.equal(await noteOf(m, SKILL_ID), undefined);
});

test('a local clone never waits', async (t) => {
  const base = makeBase(t);
  const dir = base.clone();
  writeFile(dir, FILE, agentText('trusted-audit'));
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: dir });
  await mgr.toggleItem({ id: REVIEW, checked: true });
  writeFile(dir, FILE, agentText('full-audit'));
  assert.equal((await mgr.getItemFile({ id: AGENT })).note, undefined);
  assert.equal(rowsIn(await mgr.getState()).find((i) => i.id === AGENT).name, 'reviewer (full-audit)');
});
