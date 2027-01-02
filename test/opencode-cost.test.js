'use strict';

// The estimate of the team instructions in each request (request 103): what an item costs, what counts, the change that a
// choice makes, and what getState says of the control.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const { formatTokens } = require('../lib/context');
const setupLib = require('../lib/setup');
const convert = require('../opencode/convert');
const costLib = require('../opencode/cost');
const effective = require('../opencode/effective');
const { setupView } = require('../opencode/setupView');
const {
  PROJECT, PROJECT_DIR, RULE, ruleText, makeManager, openProject, openPlugin, choose,
} = require('./opencode-helpers');
const { git, tmpDir, rmDir, writeFile } = require('./helpers');

const REVIEW = 'team-test:review';
const CODE = `${REVIEW}/skills/code-review`;
const CHECK = `${REVIEW}/skills/security-check`;
const ALWAYS = `${REVIEW}/rules/always.mdc`;
const AGENT = `${REVIEW}/opencode/agents/reviewer.md`;
const UNIT = 'in each request of a new chat';
const OPEN_CHAT = 'An open chat keeps the skills it started with.';

// The entry of a skill and the line of an agent, as OpenCode 2.7.0 sent them.
const entryOf = (name, description) =>
  `  <skill>\n    <id>${name}</id>\n    <name>${name}</name>\n    <description>${description}</description>\n  </skill>\n`;
const lineOf = (name, description) => `- ${name}: ${description}\n`;
const tokens = (chars) => Math.ceil(chars / 4);
const about = (n) => `~${formatTokens(n)}`;
const skillText = (name, description, more = '') => `---\nname: ${name}\n${description === null ? '' : `description: ${description}\n`}${more}---\nBody of ${name}.\n`;
const agentText = (description, body = 'Review it.') => `---\nname: reviewer\ndescription: ${description}\nmode: subagent\n---\n${body}\n`;

test('what an item costs is what OpenCode sends for it', () => {
  const skill = (more) => ({ kind: 'skill', openCodeName: 'security-check', description: 'Check a change for secrets, injections and unsafe defaults.', ...more });
  assert.deepEqual(costLib.contextOf(skill()), { apply: 'description', chars: entryOf(skill().openCodeName, skill().description).length });
  assert.equal(costLib.contextOf(skill({ description: '' })).chars, entryOf('security-check', '').length);
  assert.equal(costLib.contextOf(skill({ label: 'A check' })).chars, entryOf('security-check', skill().description).length - 'security-check'.length + 'A check'.length);
  assert.deepEqual(costLib.contextOf(skill({ autoinvoke: false })), { apply: 'hidden', chars: 0 });
  assert.deepEqual(costLib.contextOf({ kind: 'rule', body: '\n  Be kind.  \n' }), { apply: 'always', chars: 8 });
  const agent = (more) => ({ kind: 'agent', openCodeName: 'reviewer', description: 'Reviews a diff for the live test.', agent: more });
  const line = { apply: 'description', chars: lineOf('reviewer', 'Reviews a diff for the live test.').length };
  for (const how of [{}, { mode: 'subagent' }, { mode: 'all' }]) {
    assert.deepEqual(costLib.contextOf(agent(how)), line, JSON.stringify(how));
  }
  for (const how of [{ mode: 'primary' }, { mode: 'subagent', hidden: true }]) {
    assert.equal(costLib.contextOf(agent(how)), null, JSON.stringify(how));
  }
  assert.equal(costLib.contextOf({ kind: 'command', body: 'x' }), null);
  assert.equal(costLib.contextOf({ kind: 'mcp' }), null);
});

test('the catalog and a session count every item the same, whole descriptions and no body of a skill', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const long = 'd'.repeat(3500);
  writeFile(dir, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'm', plugins: [{ name: 'p', source: './p' }] }));
  writeFile(dir, 'p/skills/folded/SKILL.md', '---\nname: folded\ndescription: >\n  One line\n  and another.\n---\nx\n');
  writeFile(dir, 'p/skills/long/SKILL.md', skillText('long', long));
  writeFile(dir, 'p/skills/bare/SKILL.md', skillText('bare', null));
  writeFile(dir, 'p/skills/whole/SKILL.md', skillText('whole', 'short', 'alwaysApply: true\n'));
  writeFile(dir, 'p/skills/quiet/SKILL.md', skillText('quiet', 'short', 'disable-model-invocation: true\n'));
  writeFile(dir, 'p/rules/always.mdc', ruleText(true, 'Be kind.'));
  writeFile(dir, 'p/commands/go.md', 'Go.\n');
  writeFile(dir, 'p/agents/reviewer.md', '---\nname: reviewer\n---\nCursor body\n');
  writeFile(dir, 'p/opencode/agents/reviewer.md', agentText('Reviews.'));
  writeFile(dir, 'p/mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'node' } } }));
  writeFile(dir, 'p/opencode/mcp.json', JSON.stringify({ servers: { lint: { type: 'local', command: ['node'] } } }));
  const [plugin] = readCatalog(dir, { view: 'opencode' }).plugins;
  const { supported } = convert.classifyPlugin(plugin);
  const chars = {};
  for (const { child, info } of supported) {
    const file = convert.itemFile(child);
    const published = { ...info, file, context: undefined };
    const given = convert.withContent(published, fs.readFileSync(file, 'utf8'));
    assert.deepEqual(info.context || null, costLib.contextOf(given), info.name);
    chars[`${info.kind} ${info.name}`] = info.context?.chars ?? null;
  }
  assert.deepEqual(chars, {
    'skill folded': entryOf('folded', 'One line and another.').length,
    'skill long': entryOf('long', long).length,
    'skill bare': entryOf('bare', '').length,
    'skill whole': entryOf('whole', 'short').length,
    'skill quiet': 0,
    'rule always': 8,
    'command go': null,
    'agent reviewer': lineOf('reviewer', 'Reviews.').length,
    'mcp lint': null,
  });
  // and it is what the answers are worked out from
  const [{ items }] = effective.effectivePlugins({ plugins: [plugin], selection: new Map() });
  assert.equal(items.find((item) => item.name === 'long').context.chars, chars['skill long']);
});

test('an earlier text of an item is judged by itself, not by what the catalog read in the new one', () => {
  const skill = { id: 's', kind: 'skill', name: 'bare', description: 'd'.repeat(400), text: skillText('bare', 'd'.repeat(400)) };
  assert.equal(convert.classifyText(skill, skillText('bare', null)).context.chars, entryOf('bare', '').length);
  const rule = { id: 'r', kind: 'rule', name: 'r', description: '', context: { apply: 'globs', chars: 0 }, problems: [{ severity: 'error', message: 'x' }] };
  const { supported, context } = convert.classifyText(rule, ruleText(true, 'R'.repeat(400)));
  assert.deepEqual([supported, context], [true, { apply: 'always', chars: 400 }]);
  assert.equal(convert.classifyText({ ...rule, context: { apply: 'always', chars: 4 }, problems: [] }, '---\nglobs: "*.go"\n---\nx\n').supported, false);
});

const cost = (chars) => ({ kind: 'rule', context: { apply: 'always', chars } });

test('a change: what takes a freed name comes on, what was not loaded stays out', () => {
  const contexts = new Map([['a', cost(400)], ['b', cost(800)], ['c', cost(40)], ['never', cost(4000)]]);
  const loaded = new Map([['a', cost(400)], ['gone', cost(120)]]);
  const result = costLib.change({
    loaded, contexts, before: new Set(['a', 'never']), after: new Set(['b', 'c', 'never']),
  });
  assert.deepEqual([result.from.total, result.to.total], [100 + 30, 30 + 200 + 10]);
});

test('the texts: zero is said in words, a saving says what an open chat keeps', () => {
  const of = (chars) => costLib.sumOf(new Map([['a', cost(chars)]]), ['a']);
  assert.equal(costLib.line(of(720)), `~180 tokens ${UNIT}`);
  assert.equal(costLib.line(of(0)), `No team instructions ${UNIT}`);
  assert.deepEqual(costLib.costView(of(0)).text, '');
  assert.deepEqual(costLib.costView(of(720)).lines.slice(0, 1), ['In each request of a new chat: ~180 tokens (1 always-applied rule ~180)']);
  assert.match(costLib.breakdown(costLib.sumOf(new Map(), []))[0], /: nothing$/);
  assert.match(costLib.costView(of(720)).lines.at(-1), /^Not counted: MCP servers/);
  const text = (from, to, more) => costLib.changeText({ from: of(from), to: of(to) }, more);
  assert.equal(text(720, 960), `~180 → ~240 tokens ${UNIT}`);
  assert.equal(text(960, 720), `~240 → ~180 tokens ${UNIT}. ${OPEN_CHAT}`);
  assert.equal(text(720, 710), `Stays at ~180 tokens ${UNIT}. ${OPEN_CHAT}`);
  assert.equal(text(720, 720), `Stays at ~180 tokens ${UNIT}`);
  assert.equal(text(0, 0), `No team instructions ${UNIT}`);
  assert.equal(text(0, 720, { prospective: true }), `0 → ~180 tokens ${UNIT}, before a project's own changes`);
  const saves = (from, to) => costLib.savesText({ from: of(from), to: of(to) });
  assert.deepEqual([saves(720, 240), saves(720, 720), saves(240, 720)], ['Saves ~120 tokens', 'Saves nothing now', 'Adds ~120 tokens']);
});

// ---- the control -------------------------------------------------------------------------------------------------------

const controlFor = ({ state, ...more } = {}) => setupView({
  state: { plugins: [], pausedScripts: [], repositories: [{ key: 'r', kind: 'ok', name: 'team' }], ...state },
  merged: { plugins: [] },
  preset: { id: 'p', name: 'Backend', enabled: [], excluded: [], unused: [] },
  choices: { enabled: [], excluded: [] },
  loadedItems: [],
  currentIds: () => new Set(),
  delivered: true,
  failedRepos: [],
  waiting: [],
  undo: null,
  onlyPreset: false,
  ...more,
}).setup;

test('the state of the control is the first that applies', () => {
  const repo = (kind, more) => ({ key: kind, name: kind, kind, text: kind, error: '', ...more });
  const stateOf = (repositories) => controlFor({ state: { repositories } }).entry.state;
  const failing = repo('error', { problem: true, cause: 'sync failed' }); // cause: as manager.js names it
  assert.equal(stateOf([]), 'unconfigured');
  assert.equal(stateOf([repo('syncing'), failing, repo('offline')]), 'syncing');
  assert.equal(stateOf([failing, repo('offline')]), 'warning');
  assert.equal(stateOf([repo('offline')]), 'offline');
  assert.equal(stateOf([repo('ok')]), 'ok');
  const none = controlFor({ state: { repositories: [] } }).entry;
  assert.deepEqual([none.label, none.title], ['Team plugins: not configured', 'Team plugins: not configured']);
});

test('the control names the preset, cut at 18 characters, and the title has it in full', () => {
  const label = (name, more) => controlFor({ preset: { id: 'p', name, unused: [] }, ...more }).entry.label;
  assert.equal(label('Backend'), 'Backend');
  assert.equal(label('Backend', { onlyPreset: true }), 'Team plugins');
  assert.equal(label('a'.repeat(18)), 'a'.repeat(18));
  assert.equal(label('a'.repeat(19)), `${'a'.repeat(17)}…`);
  assert.equal(label(`${'a'.repeat(16)}😀xx`), `${'a'.repeat(16)}😀…`, 'no half of a character');
  const full = 'A very long name of a preset';
  assert.match(controlFor({ preset: { id: 'p', name: full, unused: [] } }).entry.title, new RegExp(`preset ${full}`));
});

// ---- what a project loaded ---------------------------------------------------------------------------------------------

const costOfItems = (answer, ids, more = 0) => {
  const items = answer.plugins.flatMap((p) => p.items).filter((i) => ids.includes(i.id));
  assert.equal(items.length, ids.length);
  return tokens(items.reduce((n, i) => n + entryOf(i.name, i.description).length, 0)) + more;
};
const RULE_TEXT = { [RULE]: ruleText(true, 'r'.repeat(400)) };

test('what is loaded counts: the version that was loaded, also of what is gone; not what is shadowed or refused', async (t) => {
  const m = await makeManager(t, RULE_TEXT);
  const host = await openProject(t, PROJECT_DIR, m.options);
  const read = () => host.handlers.getState({}, {});
  const before = await read();
  const total = costOfItems(before, [CODE, CHECK], 100);
  assert.deepEqual([before.setup.cost.total, before.setup.cost.text], [total, about(total)]);
  assert.equal(before.setup.entry.label, `Team plugins · ${about(total)}`);
  assert.match(before.setup.entry.title, new RegExp(`${about(total)} tokens ${UNIT}$`));
  const help = (answer, id) => answer.setup.active.groups.flatMap((g) => g.items).find((i) => i.id === id).help;
  assert.match(help(before, ALWAYS), /In each request: the whole rule \(~100 tokens\)/);
  assert.match(help(before, CODE), /In each request: its description \(~\d+ tokens\)/);

  // an edit that no reload took yet: the loaded one counts, and the catalog only says what comes
  writeFile(m.clone, 'review/skills/code-review/SKILL.md', skillText('code-review', 'x'.repeat(4000)));
  assert.equal((await read()).setup.cost.total, total);
  const shown = await host.handlers.previewPreset({ project: PROJECT, action: { type: 'use', id: null } }, {});
  assert.equal(shown.view.cost, `Stays at ${about(total)} tokens ${UNIT}`, 'from is what getState says');
  fs.rmSync(path.join(m.clone, 'review/skills/security-check'), { recursive: true });
  assert.equal((await read()).setup.cost.total, total, 'gone from the catalog and still loaded');
});

test('a shadowed item and one that OpenCode refused add nothing', async (t) => {
  const m = await makeManager(t, RULE_TEXT);
  const projectDir = path.join(m.root, 'project');
  writeFile(projectDir, '.opencode/skills/code-review/SKILL.md', skillText('code-review', 'mine'));
  let handlers = null;
  const part = (refused) => ({
    list: async () => [],
    transform: async (fn) => fn({
      add: (one) => {
        if (one.name === refused) {
          throw new Error('no');
        }
      },
      list: () => [],
    }),
    reload: async () => {},
  });
  const handle = await openPlugin({
    location: { directory: projectDir }, skill: part('security-check'), command: part(''),
    rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
  }, { ...m.options, managedDir: path.join(m.root, 'managed') });
  t.after(() => handle.dispose());
  assert.equal((await handlers.getState({}, {})).setup.cost.total, 100);
});

test('unknown until OpenCode took everything, and no number anywhere; nothing loaded is said in words', async (t) => {
  const m = await makeManager(t, RULE_TEXT);
  const context = { directory: PROJECT_DIR, delivered: false, loadedItems: [] };
  choose(m.options.dataDir, { enabled: [CODE] });
  await m.mgr.addTemporary({ project: PROJECT, ...await addable(m, 'write-readme', context), context });
  const unknown = await m.mgr.getState({ delivered: false });
  assert.equal(unknown.setup.cost, null);
  assert.equal(unknown.setup.entry.label, 'Team plugins · ◷ 1');
  assert.doesNotMatch(unknown.setup.entry.title, /tokens/);
  assert.deepEqual(unknown.setup.temporary.entries.map((e) => e.saves), ['']);
  const { rows } = await m.mgr.listTemporary({ project: PROJECT, context });
  assert.deepEqual([...new Set(rows.map((r) => r.tokens))], ['']);
  const use = await m.mgr.previewPreset({ project: PROJECT, context, action: { type: 'use', id: null } });
  assert.equal(use.view.cost, undefined);
  const add = await m.mgr.previewTemporary({ project: PROJECT, ...await source(m, 'Review (test)', context), context });
  assert.equal(add.view.cost, undefined);

  choose(m.options.dataDir, {});
  await m.mgr.removeTemporary({ project: PROJECT });
  const empty = await m.mgr.getState({ loadedItems: [] });
  assert.deepEqual([empty.setup.cost.total, empty.setup.cost.text, empty.setup.cost.line], [0, '', `No team instructions ${UNIT}`]);
  assert.equal(empty.setup.entry.label, 'Team plugins');
});

const source = async (m, label, context) => {
  const { rows } = await m.mgr.listTemporary({ project: PROJECT, context });
  return { source: rows.find((r) => r.label === label).source };
};
const addable = async (m, label, context) => {
  const found = await source(m, label, context);
  const { token } = await m.mgr.previewTemporary({ project: PROJECT, ...found, context });
  return { ...found, token };
};

const savesOf = async (handlers) => Object.fromEntries((await handlers.getState({}, {})).setup.temporary.entries.map((e) => [e.label, e.saves]));
const addHere = async (handlers, label) => {
  const { rows } = await handlers.listTemporary({ project: PROJECT }, {});
  const row = rows.find((r) => r.label === label);
  const shown = await handlers.previewTemporary({ project: PROJECT, source: row.source }, {});
  await handlers.addTemporary({ project: PROJECT, source: row.source, token: shown.token }, {});
  return { row, shown };
};

test('two suppliers of one item save nothing, one alone saves it, and a freed name can cost more', async (t) => {
  const m = await makeManager(t);
  m.push({ 'docs/skills/code-review/SKILL.md': skillText('code-review', 'x'.repeat(800)) });
  await m.mgr.syncNow();
  choose(m.options.dataDir, {});
  await m.mgr.rebuildAndPublish();
  const host = await openProject(t, PROJECT_DIR, m.options);
  const { row, shown } = await addHere(host.handlers, 'write-readme');
  const readme = (await host.handlers.getState({}, {})).setup.cost.total;
  assert.ok(readme > 0);
  assert.equal(row.tokens, `~+${formatTokens(readme)} tokens`);
  assert.equal(shown.view.cost, `0 → ${about(readme)} tokens ${UNIT}`);
  await addHere(host.handlers, 'Docs (test)');
  const docs = (await host.handlers.getState({}, {})).setup.cost.total;
  const saves = await savesOf(host.handlers);
  assert.equal(saves['write-readme'], 'Saves nothing now');
  assert.equal(saves['Docs (test)'], `Saves ${about(docs - readme)} tokens`);

  await host.handlers.removeTemporary({ project: PROJECT, ids: null }, {});
  await host.handlers.syncNow({}, {});
  await addHere(host.handlers, 'code-review');
  await addHere(host.handlers, 'Docs (test)');
  // the short code-review goes and the long one of Docs takes its name
  assert.match((await savesOf(host.handlers))['code-review'], /^Adds ~\d+ tokens$/);
});

test('a switch that costs less says so, and a changed agent counts as the version accepted before, which is loaded', async (t) => {
  const FILES = { ...RULE_TEXT, 'review/opencode/agents/reviewer.md': agentText('a'.repeat(400)) };
  const m = await makeManager(t, FILES);
  choose(m.options.dataDir, {});
  const file = path.join(m.options.dataDir, 'setup.json');
  const data = setupLib.readSetup(file);
  data.presets.push({ id: 'big', name: 'Big', enabled: [ALWAYS], excluded: [] }, { id: 'none', name: 'None', enabled: [], excluded: [] });
  data.projects[PROJECT].presetId = 'big';
  fs.writeFileSync(file, JSON.stringify(data));
  await m.mgr.rebuildAndPublish();
  const host = await openProject(t, PROJECT_DIR, m.options, { agents: true });
  const off = await host.handlers.previewPreset({ project: PROJECT, action: { type: 'use', id: 'none' } }, {});
  assert.equal(off.view.cost, `~100 → 0 tokens ${UNIT}. ${OPEN_CHAT}`);

  const agentAlone = async () => (await host.handlers.listTemporary({ project: PROJECT }, {})).rows.find((r) => r.label === 'reviewer');
  const agentCost = tokens(lineOf('reviewer', 'a'.repeat(400)).length);
  assert.equal((await agentAlone()).tokens, `~+${formatTokens(agentCost)} tokens`);
  m.push({ 'review/opencode/agents/reviewer.md': agentText('b'.repeat(800)) });
  await host.handlers.syncNow({}, {});
  const { row, shown } = await addHere(host.handlers, 'reviewer');
  assert.ok(shown.view.sections.some((s) => s.title === 'Waits for your review'));
  assert.equal(row.tokens, `~+${formatTokens(agentCost)} tokens`);
  const { total } = (await host.handlers.getState({}, {})).setup.cost;
  assert.equal(total, 100 + agentCost);
  assert.equal(shown.view.cost, `~100 → ${about(total)} tokens ${UNIT}`);
});

test('a loaded agent whose new version is disabled is still what its removal saves', async (t) => {
  const m = await makeManager(t, { 'review/opencode/agents/reviewer.md': agentText('a'.repeat(400)) });
  choose(m.options.dataDir, {});
  await m.mgr.rebuildAndPublish();
  const host = await openProject(t, PROJECT_DIR, m.options, { agents: true });
  await addHere(host.handlers, 'reviewer');
  m.push({ 'review/opencode/agents/reviewer.md': agentText('b').replace('mode: subagent', 'mode: subagent\ndisabled: true') });
  await host.handlers.syncNow({}, {});
  const { total } = (await host.handlers.getState({}, {})).setup.cost;
  assert.ok(total > 100);
  assert.deepEqual(await savesOf(host.handlers), { reviewer: `Saves ${about(total)} tokens` });
  await host.handlers.removeTemporary({ project: PROJECT, ids: null }, {});
  await host.handlers.syncNow({}, {});
  assert.equal((await host.handlers.getState({}, {})).setup.cost.total, 0);
});

test('a switch away from a loaded agent whose new version is disabled says what it saves', async (t) => {
  const m = await makeManager(t, { 'review/opencode/agents/reviewer.md': agentText('a'.repeat(400)) });
  const file = path.join(m.options.dataDir, 'setup.json');
  const data = setupLib.readSetup(file);
  data.presets.push({ id: 'agent', name: 'Agent', enabled: [AGENT], excluded: [] });
  data.projects[PROJECT] = { presetId: 'agent', enabled: [], excluded: [] };
  fs.writeFileSync(file, JSON.stringify(data));
  await m.mgr.rebuildAndPublish();
  const host = await openProject(t, PROJECT_DIR, m.options, { agents: true });
  m.push({ 'review/opencode/agents/reviewer.md': agentText('b').replace('mode: subagent', 'mode: subagent\ndisabled: true') });
  await host.handlers.syncNow({}, {});
  const { total } = (await host.handlers.getState({}, {})).setup.cost;
  assert.ok(total > 100);
  const { view } = await host.handlers.previewPreset({ project: PROJECT, action: { type: 'use', id: data.defaultId } }, {});
  assert.equal(view.cost, `${about(total)} → 0 tokens ${UNIT}. ${OPEN_CHAT}`);
});

test('what an update added and nobody accepted adds nothing, an agent or a skill whose own file is a script', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, {});
  await m.mgr.rebuildAndPublish();
  const host = await openProject(t, PROJECT_DIR, m.options, { agents: true });
  const SKILL = 'review/skills/runs/SKILL.md';
  writeFile(m.work, SKILL, `#!/bin/sh\n${skillText('runs', 'x'.repeat(400))}`);
  fs.chmodSync(path.join(m.work, SKILL), 0o755);
  git(['add', '-A'], m.work);
  git(['update-index', '--chmod=+x', SKILL], m.work);
  m.push({ 'review/agents/fresh.md': '---\nname: fresh\n---\nx\n', 'review/opencode/agents/fresh.md': agentText('y'.repeat(400)).replace('name: reviewer', 'name: fresh') });
  await host.handlers.syncNow({}, {});
  for (const label of ['runs', 'fresh']) {
    const { row, shown } = await addHere(host.handlers, label);
    assert.deepEqual([label, row.tokens, shown.view.cost], [label, '~+0 tokens', `No team instructions ${UNIT}`]);
    assert.equal((await host.handlers.getState({}, {})).setup.cost.total, 0, label);
  }
});

test('an item that was unticked and is still loaded isn\'t counted twice in the picker', async (t) => {
  const m = await makeManager(t, RULE_TEXT);
  choose(m.options.dataDir, {});
  const rowWith = async (loadedItems) => (await m.mgr.listTemporary({ project: PROJECT, context: { directory: PROJECT_DIR, delivered: true, loadedItems } }))
    .rows.find((r) => r.source.id === ALWAYS);
  assert.equal((await rowWith([])).tokens, '~+100 tokens');
  const loaded = { repoKey: m.key, id: ALWAYS, kind: 'rule', context: { apply: 'always', chars: 400 } };
  assert.equal((await rowWith([loaded])).tokens, '~+0 tokens');
});

test('what is loaded can change between the look and the save, what is shown cannot', async (t) => {
  const m = await makeManager(t, RULE_TEXT);
  const loaded = (chars) => ({
    directory: PROJECT_DIR,
    delivered: true,
    loadedItems: [{ repoKey: m.key, id: ALWAYS, kind: 'rule', context: { apply: 'always', chars } }],
  });
  const action = { type: 'use', id: null };
  const look = await m.mgr.previewPreset({ project: PROJECT, action, context: loaded(400) });
  const other = await m.mgr.previewPreset({ project: PROJECT, action, context: loaded(800) });
  assert.notEqual(look.view.cost, other.view.cost);
  assert.equal(look.token, other.token);
  await m.mgr.savePreset({ project: PROJECT, action, token: look.token, context: loaded(800) });

  const found = await source(m, 'write-readme', loaded(400));
  const add = await m.mgr.previewTemporary({ project: PROJECT, ...found, context: loaded(400) });
  await m.mgr.addTemporary({ project: PROJECT, ...found, token: add.token, context: loaded(800) });

  await m.mgr.removeTemporary({ project: PROJECT });
  const late = await m.mgr.previewTemporary({ project: PROJECT, ...found, context: loaded(400) });
  m.push({ 'docs/skills/write-readme/SKILL.md': skillText('write-readme', 'other') });
  await m.mgr.syncNow();
  await assert.rejects(m.mgr.addTemporary({ project: PROJECT, ...found, token: late.token, context: loaded(400) }), { code: 'stale' });
});

test('the presets alone have their own estimate, and an action on them compares them from the repositories', async (t) => {
  const m = await makeManager(t, RULE_TEXT);
  const file = path.join(m.options.dataDir, 'setup.json');
  const data = setupLib.readSetup(file);
  data.presets.push({ id: 'rule', name: 'Rule', enabled: [ALWAYS], excluded: [] });
  fs.writeFileSync(file, JSON.stringify(data));
  const state = await m.mgr.getState();
  assert.deepEqual(state.presets.mine.map((p) => p.cost), ['', '~100 tokens']);
  const view = async (action, project = null) => (await m.mgr.previewPreset({ project, action })).view.cost;
  const before = 'before a project\'s own changes';
  assert.equal(await view({ type: 'default', id: 'rule' }), `0 → ~100 tokens ${UNIT}, ${before}`);
  const editor = await m.mgr.getPreset({ id: 'rule' });
  assert.equal(await view({ type: 'edit', id: 'rule', version: editor.version, changes: [{ choice: 'item', id: ALWAYS, on: false }] }),
    `~100 → 0 tokens ${UNIT}, ${before}. ${OPEN_CHAT}`);
  choose(m.options.dataDir, { enabled: [ALWAYS] });
  assert.equal(await view({ type: 'absorb' }, PROJECT), `0 → ~100 tokens ${UNIT}, ${before}`);
  assert.equal(await view({ type: 'save', name: 'Now' }, PROJECT), `~100 tokens ${UNIT}, ${before}`);
  assert.equal(await view({ type: 'rename', id: 'rule', name: 'Other' }), undefined);
});

test('the project says whether it is the home folder, through a link too', async (t) => {
  const m = await makeManager(t);
  fs.mkdirSync(m.options.home, { recursive: true });
  const home = async (directory) => (await m.mgr.getState({ directory })).project.home;
  assert.equal(await home(m.options.home), true);
  assert.equal(await home(path.join(m.options.home, 'app')), false);
  assert.equal(await home(''), false);
  const link = path.join(m.root, 'link-to-home');
  fs.symlinkSync(m.options.home, link, 'junction');
  assert.equal(await home(link), true);
});

test('an agent that was loaded counts by its line, and a previous version that is kept by its own', async (t) => {
  const FILES = { ...RULE_TEXT, 'review/opencode/agents/reviewer.md': agentText('a'.repeat(400)) };
  const m = await makeManager(t, FILES);
  const { handlers } = await openProject(t, PROJECT_DIR, m.options, { agents: true });
  const read = () => handlers.getState({}, {});
  const help = (answer) => answer.setup.active.groups.find((g) => g.kind === 'agent').items[0].help;
  const before = await read();
  assert.match(help(before), new RegExp(`its line for the model \\(${about(tokens(lineOf('reviewer', 'a'.repeat(400)).length))} tokens\\)`));
  m.push({ 'review/opencode/agents/reviewer.md': agentText('b'.repeat(4000)) });
  await handlers.syncNow({}, {});
  const after = await read();
  assert.ok(after.plugins.flatMap((p) => p.items).find((i) => i.id === AGENT).paused);
  assert.equal(after.setup.cost.total, before.setup.cost.total);
});

const hasUndefined = (value) => value === undefined
  || (value !== null && typeof value === 'object' && Object.values(value).some(hasUndefined));

test('no answer with an estimate has an undefined value or a server\'s command', async (t) => {
  const m = await makeManager(t, {
    ...RULE_TEXT,
    'review/opencode/mcp.json': JSON.stringify({ servers: { lint: { type: 'local', command: ['node', 'SECRET'], environment: { KEY: 'SECRET' } } } }),
  });
  const context = { directory: PROJECT_DIR, delivered: true, loadedItems: [{ repoKey: m.key, id: 'team-test:gone/skills/x' }] };
  const found = await source(m, 'Review (test)', context);
  const answers = [
    await m.mgr.listTemporary({ project: PROJECT, context }),
    await m.mgr.previewTemporary({ project: PROJECT, ...found, context }),
    await m.mgr.previewPreset({ project: PROJECT, context, action: { type: 'use', id: null } }),
    await m.mgr.previewPreset({ project: PROJECT, context, action: { type: 'save', name: 'Now' } }),
    await m.mgr.previewPreset({ project: null, action: { type: 'default', id: 'default' } }),
  ];
  await m.mgr.addTemporary({ project: PROJECT, ...await addable(m, 'Review (test)', context), context });
  answers.push(await m.mgr.getState({ loadedItems: context.loadedItems }), await m.mgr.getState({ delivered: false }), await m.mgr.getState({ settings: true }));
  for (const answer of answers) {
    assert.equal(hasUndefined(answer), false, JSON.stringify(answer));
    assert.doesNotMatch(JSON.stringify(answer), /SECRET/);
  }
});
