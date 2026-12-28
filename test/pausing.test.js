'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeGit } = require('../lib/git');
const { codeOf } = require('../lib/codeVersions');
const { agentKey } = require('../lib/openCode');
const pausing = require('../lib/pausing');
const { readCatalog } = require('../lib/catalog');
const { syncCopy } = require('../lib/materialize');
const { anyOf } = require('../lib/selection');
const { makePlugin, tmpDir, rmDir, writeFile, git } = require('./helpers');

const run = makeGit('git');
const PREFIX = 'acme:';
const SELF = 'me@example.com';
const ALICE_ENV = { GIT_AUTHOR_NAME: 'Alice', GIT_AUTHOR_EMAIL: 'alice@example.com', GIT_COMMITTER_NAME: 'Alice', GIT_COMMITTER_EMAIL: 'alice@example.com' };
const ME_ENV = { GIT_AUTHOR_NAME: 'Me', GIT_AUTHOR_EMAIL: SELF, GIT_COMMITTER_NAME: 'Me', GIT_COMMITTER_EMAIL: SELF };

// ---- hand-made code ------------------------------------------------------------------------------------------------

// A plugin `tools` (folder `tools`). servers: name -> version; hooks: version or null; skills: name -> [script versions];
// shared (scripts outside skills): path in the plugin -> version; declared: version or null (MCP servers declared in plugin.json); text: extra items.
function codeFor({ servers = {}, hooks = null, skills = {}, shared = {}, declared = null, text = [] } = {}) {
  const items = [];
  const scripts = Object.entries(shared).map(([file, v]) => ({ key: `script:${file}-${v}`, type: 'script', file: `tools/${file}` }));
  for (const [name, versions] of Object.entries(skills)) {
    const id = `tools/skills/${name}`;
    items.push({ id, path: id, kind: 'skill', name, own: [] });
    scripts.push(...versions.map((v, i) => ({ key: `script:${name}${i}-${v}`, type: 'script', file: `${id}/s${i}.sh`, skill: id })));
  }
  for (const [name, v] of Object.entries(servers)) {
    items.push({
      id: `tools/mcp/${name}`,
      path: 'tools/mcp.json',
      kind: 'mcp',
      name,
      own: [{ key: `server:${name}-${v}`, type: 'server', file: 'tools/mcp.json', name }],
    });
  }
  if (hooks !== null) {
    items.push({
      id: 'tools/hooks',
      path: 'tools/hooks/hooks.json',
      kind: 'hooks',
      name: 'Hooks',
      own: [{ key: `hooks:${hooks}`, type: 'hooks', file: 'tools/hooks/hooks.json' }],
    });
  }
  for (const name of text) {
    items.push({ id: `tools/rules/${name}`, path: `tools/rules/${name}`, kind: 'rule', name, own: [] });
  }
  return {
    plugins: [
      {
        id: 'tools',
        path: 'tools',
        whole: declared === null ? [] : [{ key: `declared:${declared}`, type: 'declared', file: 'tools/.cursor-plugin/plugin.json' }],
        scripts,
        items,
      },
    ],
  };
}

// The raw selection with everything of the code on.
function rawAll(code, { off = [], hooksDisabled = false, active = true } = {}) {
  const eff = new Map();
  for (const p of code.plugins) {
    const included = new Set(p.items.map((i) => PREFIX + i.id).filter((id) => !off.includes(id)));
    eff.set(PREFIX + p.id, {
      active: active && (included.size > 0 || p.items.length === 0),
      full: included.size === p.items.length,
      included,
      hooksDisabled,
      fromProject: new Set(),
      disabledByProject: new Set(),
    });
  }
  return eff;
}

const NOW = new Date('2026-12-14T10:00:00Z');
const baselineOf = (...codes) => pausing.baselineRecord(codes.map((code, i) => ({ cloneKey: `clone${i}`, commit: `c${i}`, code })), NOW);
const decide = (code, record, eff = rawAll(code)) => pausing.pausedItems({ code, record, eff, prefix: PREFIX });
const ids = (result) => [...result.paused.keys()].map((id) => id.slice(PREFIX.length));

const BASE = { servers: { lint: 1, tickets: 1 }, hooks: 1, skills: { alpha: [1] }, shared: { 'scripts/x.sh': 1 }, text: ['style.mdc'] };

// ---- the record ----------------------------------------------------------------------------------------------------

test('record: missing is null, damaged accepts nothing, a read error is thrown', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = pausing.recordFile(dir, 'https://example.com/acme.git');
  assert.match(path.basename(file), /^[0-9a-f]{16}\.json$/);
  assert.equal(pausing.recordFile(dir, 'https://example.com/acme.git'), file);
  assert.notEqual(pausing.recordFile(dir, 'https://example.com/other.git'), file);
  assert.equal(pausing.readRecord(file), null);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not json');
  const damaged = pausing.readRecord(file);
  assert.equal(damaged.damaged, true);
  assert.deepEqual(damaged.accepted, {});
  fs.writeFileSync(file, JSON.stringify({ version: 2, accepted: {} }));
  assert.equal(pausing.readRecord(file).damaged, true);
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.throws(() => pausing.readRecord(file), (err) => err.code === 'EISDIR' || err.code === 'EPERM' || err.code === 'EACCES');
});

test('record: the revision changes only when the accepted keys change; a damaged record is replaced by a good one', () => {
  const record = baselineOf(codeFor(BASE));
  const same = pausing.accepting(record, ['server:lint-1'], NOW);
  assert.equal(same.changed, false);
  assert.equal(same.record.revision, record.revision);
  const more = pausing.accepting(record, ['server:lint-2'], NOW);
  assert.equal(more.changed, true);
  assert.notEqual(more.record.revision, record.revision);
  assert.ok(more.record.accepted['server:lint-2']);
  const items = pausing.recordingItems(more.record, 'clone0', 'c9', codeFor({ ...BASE, servers: { lint: 2, tickets: 1 } }));
  assert.equal(items.changed, true);
  assert.equal(items.record.revision, more.record.revision);
  assert.equal(items.record.items.clone0['tools/mcp.json#lint'].commit, 'c9');
  // an entry that is there with the same code is not written again
  assert.equal(pausing.recordingItems(items.record, 'clone0', 'c10', codeFor({ ...BASE, servers: { lint: 2, tickets: 1 } })).changed, false);
  const fixed = pausing.accepting({ damaged: true, revision: 'damaged', accepted: {}, items: {} }, ['a'], NOW);
  assert.equal(fixed.record.damaged, undefined);
  assert.notEqual(fixed.record.revision, 'damaged');
});

test('baseline: every clone on any branch is accepted; a record that appeared meanwhile is kept', async (t) => {
  const main = codeFor(BASE);
  const feature = codeFor({ ...BASE, servers: { lint: 2, tickets: 1 }, shared: { 'scripts/x.sh': 2 } });
  const record = baselineOf(main, feature);
  assert.deepEqual(decide(main, record).paused.size, 0);
  assert.deepEqual(decide(feature, record).paused.size, 0);
  assert.ok(record.items.clone0 && record.items.clone1);
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'accepted', 'r.json');
  const first = baselineOf(main);
  await pausing.updateRecord(file, (current) => current || first);
  const second = baselineOf(feature);
  const result = await pausing.updateRecord(file, (current) => current || second);
  assert.equal(result.revision, first.revision);
  assert.equal(pausing.readRecord(file).revision, first.revision);
});

// ---- deciding -------------------------------------------------------------------------------------------------------

test('what pauses: one case for each row of the request', () => {
  const record = baselineOf(codeFor(BASE));
  // an MCP server's configuration: that server
  let r = decide(codeFor({ ...BASE, servers: { lint: 2, tickets: 1 } }), record);
  assert.deepEqual(ids(r), ['tools/mcp/lint']);
  assert.equal(r.paused.get(`${PREFIX}tools/mcp/lint`).reason, 'changed');
  assert.equal(pausing.pauseName(r.paused.get(`${PREFIX}tools/mcp/lint`)), 'MCP server lint');
  // a plugin's hook configuration: its hook group
  r = decide(codeFor({ ...BASE, hooks: 2 }), record);
  assert.deepEqual(ids(r), ['tools/hooks']);
  assert.equal(r.held.size, 0);
  // a script, inside a skill or not: that script alone, kept out of the copy
  r = decide(codeFor({ ...BASE, skills: { alpha: [2] } }), record);
  assert.deepEqual(ids(r), ['tools/script/skills/alpha/s0.sh']);
  assert.deepEqual([...r.held.get(`${PREFIX}tools`)], ['skills/alpha/s0.sh']);
  r = decide(codeFor({ ...BASE, shared: { 'scripts/x.sh': 2 } }), record);
  assert.deepEqual(ids(r), ['tools/script/scripts/x.sh']);
  assert.deepEqual([...r.held.get(`${PREFIX}tools`)], ['scripts/x.sh']);
  const script = r.paused.get(`${PREFIX}tools/script/scripts/x.sh`);
  assert.deepEqual(
    { ...script, components: script.components.map((c) => c.key) },
    {
      id: `${PREFIX}tools/script/scripts/x.sh`, reason: 'changed', whole: false, name: 'x.sh', kind: 'script', path: 'tools/scripts/x.sh',
      rel: 'scripts/x.sh', skill: null, plugin: `${PREFIX}tools`, pluginName: 'tools', components: ['script:scripts/x.sh-2'],
    },
  );
  assert.equal(pausing.pauseName(script), 'script x.sh');
  // MCP servers declared in plugin.json: the whole plugin, and none of its items
  const declared = baselineOf(codeFor({ ...BASE, declared: 1 }));
  r = decide(codeFor({ ...BASE, declared: 2 }), declared);
  assert.deepEqual([...r.paused.keys()], [`${PREFIX}tools`]);
  assert.equal(r.paused.get(`${PREFIX}tools`).whole, true);
  assert.equal(pausing.pauseName(r.paused.get(`${PREFIX}tools`)), 'plugin tools');
  assert.equal(r.held.size, 0);
});

test('what pauses: added items, removed items, text edits, renames and items that are off', () => {
  const record = baselineOf(codeFor(BASE));
  // a server added to a fully ticked plugin: added
  let r = decide(codeFor({ ...BASE, servers: { lint: 1, tickets: 1, extra: 1 } }), record);
  assert.deepEqual(ids(r), ['tools/mcp/extra']);
  assert.equal(r.paused.get(`${PREFIX}tools/mcp/extra`).reason, 'added');
  // the first hook of a plugin with only text: added
  const text = baselineOf(codeFor({ text: ['style.mdc'], skills: { alpha: [] } }));
  r = decide(codeFor({ text: ['style.mdc'], skills: { alpha: [] }, hooks: 1 }), text);
  assert.deepEqual(ids(r), ['tools/hooks']);
  assert.equal(r.paused.get(`${PREFIX}tools/hooks`).reason, 'added');
  // the first script of a skill that had none: added
  r = decide(codeFor({ text: ['style.mdc'], skills: { alpha: [1] } }), text);
  assert.deepEqual(ids(r), ['tools/script/skills/alpha/s0.sh']);
  assert.equal(r.paused.get(`${PREFIX}tools/script/skills/alpha/s0.sh`).reason, 'added');
  // a removed server, a text-only edit (same keys) and an item renamed with the same content pause nothing
  assert.equal(decide(codeFor({ ...BASE, servers: { lint: 1 } }), record).paused.size, 0);
  assert.equal(decide(codeFor({ ...BASE, text: ['style.mdc', 'new.mdc'] }), record).paused.size, 0);
  const renamed = codeFor(BASE);
  const lint = renamed.plugins[0].items.find((i) => i.name === 'lint');
  lint.name = 'linter';
  lint.id = 'tools/mcp/linter';
  assert.equal(decide(renamed, record).paused.size, 0);
  // an item that is off is never paused
  const changed = codeFor({ ...BASE, servers: { lint: 2, tickets: 1 }, skills: { alpha: [2] } });
  r = decide(changed, record, rawAll(changed, { off: [`${PREFIX}tools/mcp/lint`] }));
  assert.deepEqual(ids(r), ['tools/script/skills/alpha/s0.sh']);
  // a script of a skill that is off is not paused, and still held: nothing unaccepted may reach the copy
  r = decide(changed, record, rawAll(changed, { off: [`${PREFIX}tools/skills/alpha`] }));
  assert.deepEqual(ids(r), ['tools/mcp/lint']);
  assert.deepEqual([...r.held.get(`${PREFIX}tools`)], ['skills/alpha/s0.sh']);
  r = decide(codeFor({ ...BASE, hooks: 2 }), record, rawAll(codeFor({ ...BASE, hooks: 2 }), { hooksDisabled: true }));
  assert.equal(r.paused.size, 0);
  const inactive = codeFor({ ...BASE, declared: 2 });
  assert.equal(decide(inactive, baselineOf(codeFor({ ...BASE, declared: 1 })), rawAll(inactive, { active: false })).paused.size, 0);
});

test('a plugin that declares servers: its hooks and skill scripts still pause on their own', () => {
  const base = { ...BASE, servers: {}, declared: 1 };
  const record = baselineOf(codeFor(base));
  assert.deepEqual(ids(decide(codeFor({ ...base, hooks: 2 }), record)), ['tools/hooks']);
  assert.deepEqual(ids(decide(codeFor({ ...base, skills: { alpha: [2] } }), record)), ['tools/script/skills/alpha/s0.sh']);
  assert.deepEqual(ids(decide(codeFor({ ...base, shared: { 'scripts/x.sh': 2 } }), record)), ['tools/script/scripts/x.sh']);
  const both = codeFor({ ...base, declared: 2, hooks: 2, shared: { 'scripts/x.sh': 2 } });
  const r = decide(both, record);
  assert.deepEqual(ids(r), ['tools'], 'paused as a whole: only the plugin');
  assert.deepEqual([...r.held.get(`${PREFIX}tools`)], ['scripts/x.sh']);
  // its tick accepts the declared servers only: the rest then waits for its own ticks
  const back = pausing.accepting(record, r.paused.get(`${PREFIX}tools`).components.map((c) => c.key), NOW).record;
  assert.deepEqual(ids(decide(both, back)), ['tools/hooks', 'tools/script/scripts/x.sh']);
});

test('each paused row is accepted on its own: a server, the hooks and two scripts', () => {
  const base = { ...BASE, shared: { 'scripts/x.sh': 1, 'scripts/y.sh': 1 } };
  const code = codeFor({ ...base, servers: { lint: 2, tickets: 1 }, hooks: 2, shared: { 'scripts/x.sh': 2, 'scripts/y.sh': 2 } });
  let record = baselineOf(codeFor(base));
  const left = ['tools/mcp/lint', 'tools/hooks', 'tools/script/scripts/x.sh', 'tools/script/scripts/y.sh'];
  assert.deepEqual(ids(decide(code, record)), left);
  while (left.length > 0) {
    const entry = decide(code, record).paused.get(PREFIX + left.shift());
    assert.equal(entry.components.length, 1);
    record = pausing.accepting(record, entry.components.map((c) => c.key), NOW).record;
    const r = decide(code, record);
    assert.deepEqual(ids(r), left);
    assert.equal(r.held.get(`${PREFIX}tools`)?.size ?? 0, left.filter((id) => id.includes('/script/')).length);
  }
  // the record knows the script from now on: its next version is a change
  assert.ok(pausing.recordingItems(record, 'clone0', 'c1', code).record.items.clone0['tools/scripts/x.sh'].commit === 'c1');
});

test('a plugin at the root of the repository: the paths of its scripts', () => {
  const at = (v) => ({
    plugins: [{ id: 'solo', path: '', whole: [], items: [], scripts: [{ key: `script:${v}`, type: 'script', file: 'bin/go.sh' }] }],
  });
  const r = decide(at(2), baselineOf(at(1)));
  assert.deepEqual(ids(r), ['solo/script/bin/go.sh']);
  assert.deepEqual([...r.held.get(`${PREFIX}solo`)], ['bin/go.sh']);
});

test('a version accepted before is not paused when it comes back, with two accepted branches', () => {
  const a = codeFor(BASE);
  const b = codeFor({ ...BASE, servers: { lint: 2, tickets: 1 } });
  let record = baselineOf(a);
  assert.deepEqual(ids(decide(b, record)), ['tools/mcp/lint']);
  record = pausing.accepting(record, ['server:lint-2'], NOW).record;
  for (const code of [a, b, a, b]) {
    assert.equal(decide(code, record).paused.size, 0);
  }
  assert.equal(decide(codeFor({ ...BASE, servers: { lint: 3, tickets: 1 } }), record).paused.size, 1);
});

test('applyPauses: one of three items, the last included one, the hook group and a whole plugin; raw stays intact', () => {
  const record = baselineOf(codeFor(BASE));
  const code = codeFor({ ...BASE, servers: { lint: 2, tickets: 1 } });
  const eff = rawAll(code);
  const paused = decide(code, record).paused;
  const applied = pausing.applyPauses(eff, paused).get(`${PREFIX}tools`);
  const raw = eff.get(`${PREFIX}tools`);
  assert.equal(applied.included.has(`${PREFIX}tools/mcp/lint`), false);
  assert.equal(applied.included.size, raw.included.size - 1);
  assert.equal(applied.full, false);
  assert.equal(applied.active, true);
  assert.equal(applied.raw.full, true);
  assert.equal(applied.raw.included, raw.included);
  assert.equal(applied.hooksDisabled, false);
  // an entry without a pause is unchanged but for raw
  const untouched = pausing.applyPauses(eff, new Map()).get(`${PREFIX}tools`);
  assert.deepEqual({ ...untouched, raw: undefined }, { ...raw, raw: undefined });
  assert.equal(untouched.raw.full, true);
  // a paused script changes nothing of the selection
  const scripted = codeFor({ ...BASE, shared: { 'scripts/x.sh': 2 } });
  const scriptPause = decide(scripted, record).paused;
  assert.equal(scriptPause.size, 1);
  const kept = pausing.applyPauses(rawAll(scripted), scriptPause).get(`${PREFIX}tools`);
  assert.equal(kept.full, true);
  assert.equal(kept.hooksDisabled, false);
  assert.equal(kept.included.size, raw.included.size);
  // the last included item: the plugin is inactive
  const only = rawAll(code, { off: [...raw.included].filter((id) => id !== `${PREFIX}tools/mcp/lint`) });
  const last = pausing.applyPauses(only, decide(code, record, only).paused).get(`${PREFIX}tools`);
  assert.equal(last.active, false);
  assert.equal(last.included.size, 0);
  assert.equal(last.raw.active, true);
  // the hook group
  const hooked = codeFor({ ...BASE, hooks: 2 });
  const withHooks = pausing.applyPauses(rawAll(hooked), decide(hooked, record).paused).get(`${PREFIX}tools`);
  assert.equal(withHooks.hooksDisabled, true);
  assert.equal(withHooks.included.has(`${PREFIX}tools/hooks`), false);
  assert.equal(withHooks.raw.hooksDisabled, false);
  // a whole plugin
  const declared = codeFor({ ...BASE, declared: 2 });
  const whole = pausing.applyPauses(rawAll(declared), decide(declared, baselineOf(codeFor({ ...BASE, declared: 1 }))).paused).get(`${PREFIX}tools`);
  assert.equal(whole.active, false);
  assert.equal(whole.included.size, 0);
  assert.equal(whole.raw.full, true);
  assert.ok(whole.raw.included.size > 0);
});

test('componentsToAccept: items that are off, not the ones already on', () => {
  const code = codeFor({ ...BASE, shared: { 'scripts/x.sh': 2 } });
  const eff = rawAll(code, { off: [`${PREFIX}tools/mcp/lint`] });
  const keys = (list) => list.map((c) => c.key).sort();
  // a plugin tick: the items that are off, not what is on and paused, a script included
  assert.deepEqual(keys(pausing.componentsToAccept({ code, eff, prefix: PREFIX, ids: [`${PREFIX}tools`] })), ['server:lint-1']);
  // a skill turned on brings the scripts of its folder
  const noSkill = rawAll(code, { off: [`${PREFIX}tools/skills/alpha`] });
  assert.deepEqual(keys(pausing.componentsToAccept({ code, eff: noSkill, prefix: PREFIX, ids: [`${PREFIX}tools/skills/alpha`] })), ['script:alpha0-1']);
  // any item ticked in a plugin that was off brings the scripts outside skills, not those of a skill still off
  const none = rawAll(code, { off: code.plugins[0].items.map((i) => PREFIX + i.id) });
  assert.deepEqual(
    keys(pausing.componentsToAccept({ code, eff: none, prefix: PREFIX, ids: [`${PREFIX}tools/hooks`] })),
    ['hooks:1', 'script:scripts/x.sh-2'],
  );
  // an item that is on stays paused
  assert.deepEqual(pausing.componentsToAccept({ code, eff, prefix: PREFIX, ids: [`${PREFIX}tools/mcp/tickets`] }), []);
  // a plugin that declares servers and is off: the declaration and the scripts
  const declared = codeFor({ ...BASE, declared: 2 });
  const offPlugin = rawAll(declared, { active: false });
  const accepted = keys(pausing.componentsToAccept({ code: declared, eff: offPlugin, prefix: PREFIX, ids: [`${PREFIX}tools`] }));
  assert.ok(accepted.includes('declared:2'));
  assert.ok(accepted.includes('script:scripts/x.sh-1'));
  assert.deepEqual(pausing.componentsToAccept({ code: declared, eff: rawAll(declared), prefix: PREFIX, ids: [`${PREFIX}tools`] }), []);
});

// ---- the user's own commits ------------------------------------------------------------------------------------------

function commit(root, message, env) {
  git(['add', '-A'], root);
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return git(['rev-parse', 'HEAD'], root);
}

function repoWith(t, files) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  writeFile(root, 'tools/.cursor-plugin/plugin.json', JSON.stringify({ name: 'tools' }));
  for (const [rel, text] of Object.entries(files)) {
    writeFile(root, rel, text);
  }
  return root;
}

async function trust(t, root, { head = 'HEAD', baseRev, self = SELF, pick = (code) => code.plugins[0].scripts } = {}) {
  const work = tmpDir();
  t.after(() => rmDir(work));
  const at = (rev) => codeOf({ run, repoDir: root, rev, workRoot: work });
  const record = pausing.baselineRecord([{ cloneKey: 'c', commit: baseRev, code: (await at(baseRev)).code }], NOW);
  const now = (await at(head)).code;
  const components = pick(now).filter((c) => !record.accepted[c.key]);
  const keys = await pausing.trustOwn({ run, repoDir: root, revs: [git(['rev-parse', head], root)], self, components, record });
  return { trusted: [...keys], components };
}

test('trustOwn: own commits are trusted, Alice\'s and anything on top of hers are not', async (t) => {
  const root = repoWith(t, { 'tools/scripts/x.sh': 'v0\n', 'tools/mcp.json': JSON.stringify({ mcpServers: { a: { command: 'a' }, b: { command: 'b' } } }) });
  const base = commit(root, 'base', ALICE_ENV);
  writeFile(root, 'tools/scripts/x.sh', 'mine\n');
  commit(root, 'own change', ME_ENV);
  let r = await trust(t, root, { baseRev: base });
  assert.equal(r.trusted.length, 1);
  // self empty: none
  assert.equal((await trust(t, root, { baseRev: base, self: '' })).trusted.length, 0);
  // own commit on top of Alice's
  const root2 = repoWith(t, { 'tools/scripts/x.sh': 'v0\n' });
  const base2 = commit(root2, 'base', ALICE_ENV);
  writeFile(root2, 'tools/scripts/x.sh', 'alice\n');
  commit(root2, 'alice change', ALICE_ENV);
  writeFile(root2, 'tools/scripts/x.sh', 'alice then mine\n');
  commit(root2, 'own change', ME_ENV);
  r = await trust(t, root2, { baseRev: base2 });
  assert.equal(r.components.length, 1);
  assert.deepEqual(r.trusted, []);
});

test('trustOwn: a commit of Alice that touched another server of the same file is skipped', async (t) => {
  const servers = (a, b) => JSON.stringify({ mcpServers: { a: { command: a }, b: { command: b } } });
  const root = repoWith(t, { 'tools/mcp.json': servers('a', 'b'), 'tools/mcp-readme.md': 'x\n' });
  const base = commit(root, 'base', ALICE_ENV);
  writeFile(root, 'tools/mcp.json', servers('a2', 'b'));
  commit(root, 'alice changes a', ALICE_ENV);
  writeFile(root, 'tools/mcp.json', servers('a2', 'b2'));
  commit(root, 'own change of b', ME_ENV);
  const r = await trust(t, root, { baseRev: base, pick: (code) => code.plugins[0].items.filter((i) => i.name === 'b').flatMap((i) => i.own) });
  assert.equal(r.components.length, 1);
  assert.equal(r.trusted.length, 1);
  // Alice's own change of a stays untrusted even with the user's commit on top
  const untrusted = await trust(t, root, { baseRev: base, pick: (code) => code.plugins[0].items.filter((i) => i.name === 'a').flatMap((i) => i.own) });
  assert.equal(untrusted.components.length, 1);
  assert.deepEqual(untrusted.trusted, []);
});

test('trustOwn: Alice\'s commit on a merged side branch is found even when the other side holds an accepted commit', async (t) => {
  const root = repoWith(t, { 'tools/scripts/x.sh': 'v0\n' });
  const base = commit(root, 'base', ALICE_ENV);
  git(['checkout', '-q', '-b', 'side'], root);
  writeFile(root, 'tools/scripts/x.sh', 'alice side\n');
  commit(root, 'alice on the side', ALICE_ENV);
  git(['checkout', '-q', 'main'], root);
  writeFile(root, 'tools/scripts/x.sh', 'accepted on main\n');
  const accepted = commit(root, 'main change', ME_ENV);
  // the user merges and rewrites the file
  const merging = spawnSync('git', ['merge', '-q', '--no-commit', '--no-ff', 'side'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...ME_ENV },
  });
  assert.equal(merging.status, 1, 'the merge conflicts, waiting for the user');
  writeFile(root, 'tools/scripts/x.sh', 'merged\n');
  commit(root, 'merge', ME_ENV);
  const work = tmpDir();
  t.after(() => rmDir(work));
  const at = (rev) => codeOf({ run, repoDir: root, rev, workRoot: work });
  const record = pausing.accepting(
    pausing.baselineRecord([{ cloneKey: 'c', commit: base, code: (await at(base)).code }], NOW),
    (await at(accepted)).code.plugins[0].scripts.map((c) => c.key),
    NOW,
  ).record;
  const components = (await at('HEAD')).code.plugins[0].scripts;
  const keys = await pausing.trustOwn({ run, repoDir: root, revs: [git(['rev-parse', 'HEAD'], root)], self: SELF, components, record });
  assert.equal(keys.size, 0);
});

test('trustOwn: moving somebody\'s unaccepted script is not trusted; a merge of own work is', async (t) => {
  const root = repoWith(t, { 'tools/notes.md': 'x\n' });
  const base = commit(root, 'base', ALICE_ENV);
  writeFile(root, 'tools/scripts/x.sh', 'alice script\n');
  commit(root, 'alice adds a script', ALICE_ENV);
  fs.mkdirSync(path.join(root, 'tools/bin'), { recursive: true });
  git(['mv', 'tools/scripts/x.sh', 'tools/bin/y.sh'], root);
  commit(root, 'own move', ME_ENV);
  const r = await trust(t, root, { baseRev: base });
  assert.equal(r.components.length, 1);
  assert.equal(r.components[0].file, 'tools/bin/y.sh');
  assert.deepEqual(r.trusted, []);
  // own work on a side branch, merged by a merge commit
  const root2 = repoWith(t, { 'tools/scripts/x.sh': 'v0\n', 'tools/notes.md': 'x\n' });
  const base2 = commit(root2, 'base', ALICE_ENV);
  git(['checkout', '-q', '-b', 'side'], root2);
  writeFile(root2, 'tools/scripts/x.sh', 'mine 1\n');
  commit(root2, 'own 1', ME_ENV);
  writeFile(root2, 'tools/scripts/x.sh', 'mine 2\n');
  commit(root2, 'own 2', ME_ENV);
  git(['checkout', '-q', 'main'], root2);
  writeFile(root2, 'tools/notes.md', 'y\n');
  commit(root2, 'notes', ALICE_ENV);
  const merged = spawnSync('git', ['-c', 'commit.gpgsign=false', 'merge', '-q', '--no-ff', '-m', 'merge', 'side'], {
    cwd: root2, encoding: 'utf8', env: { ...process.env, ...ME_ENV },
  });
  assert.equal(merged.status, 0, merged.stderr);
  const r2 = await trust(t, root2, { baseRev: base2 });
  assert.equal(r2.components.length, 1);
  assert.equal(r2.trusted.length, 1);
});

test('trustOwn: a change of a file that plugin.json names is followed, whoever made it', async (t) => {
  const servers = (arg) => JSON.stringify({ mcpServers: { a: { command: 'node', args: [arg] } } });
  const pick = (code) => code.plugins[0].whole;
  for (const [env, trusted] of [[ALICE_ENV, 0], [ME_ENV, 1]]) {
    const root = repoWith(t, {
      'tools/.cursor-plugin/plugin.json': JSON.stringify({ name: 'tools', mcpServers: './servers.json' }), 'tools/servers.json': servers('1'),
    });
    const base = commit(root, 'base', ME_ENV);
    writeFile(root, 'tools/servers.json', servers('2'));
    commit(root, 'the named file only', env);
    const r = await trust(t, root, { baseRev: base, pick });
    assert.equal(r.components.length, 1);
    assert.equal(r.trusted.length, trusted);
  }
});

test('pausedBeyondOwn: own commits of a plugin that declares servers are trusted behind the pause of the whole plugin', async (t) => {
  const manifest = (v) => JSON.stringify({ name: 'tools', mcpServers: { a: { command: 'node', args: [v] } } });
  const hooks = (v) => JSON.stringify({ version: 1, hooks: { stop: [{ command: `echo ${v}` }] } });
  const files = (v) => ({ 'tools/.cursor-plugin/plugin.json': manifest(v), 'tools/scripts/x.sh': `${v}\n`, 'tools/hooks/hooks.json': hooks(v) });
  for (const [scriptBy, left] of [[ME_ENV, []], [ALICE_ENV, ['tools/script/scripts/x.sh']]]) {
    const root = repoWith(t, files('1'));
    const base = commit(root, 'base', ALICE_ENV);
    writeFile(root, 'tools/scripts/x.sh', '2\n');
    commit(root, 'the script', scriptBy);
    writeFile(root, 'tools/.cursor-plugin/plugin.json', manifest('2'));
    writeFile(root, 'tools/hooks/hooks.json', hooks('2'));
    const head = commit(root, 'own servers and hooks', ME_ENV);
    const work = tmpDir();
    t.after(() => rmDir(work));
    const at = async (rev) => (await codeOf({ run, repoDir: root, rev, workRoot: work })).code;
    const record = pausing.baselineRecord([{ cloneKey: 'c', commit: base, code: await at(base) }], NOW);
    const code = await at(head);
    const args = { run, repoDir: root, revs: [head], code, record, eff: rawAll(code), prefix: PREFIX };
    assert.deepEqual(ids(pausing.pausedItems(args)), ['tools'], 'the plugin hides what else changed');
    let asked = 0;
    const r = await pausing.pausedBeyondOwn({ ...args, selfOf: async () => { asked++; return SELF; } });
    assert.deepEqual(ids(r), left);
    assert.equal(r.trusted.length, 3 - left.length);
    assert.equal(asked, 1);
    // without an email nothing is trusted, and the record is the same
    const none = await pausing.pausedBeyondOwn({ ...args, selfOf: async () => '' });
    assert.deepEqual(ids(none), ['tools']);
    assert.equal(none.record, record);
  }
});

test('trustOwn: Alice making the user\'s plain file executable is not the user\'s change', async (t) => {
  const root = repoWith(t, { 'tools/bin/run': 'echo run\n' });
  const base = commit(root, 'base', ME_ENV);
  git(['update-index', '--chmod=+x', 'tools/bin/run'], root);
  const r0 = spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'executable'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...ALICE_ENV },
  });
  assert.equal(r0.status, 0, r0.stderr);
  const r = await trust(t, root, { baseRev: base });
  assert.equal(r.components.length, 1);
  assert.deepEqual(r.trusted, []);
});

test('trustOwn: a version that no commit of its files gave is not trusted', async (t) => {
  const root = repoWith(t, { 'tools/scripts/x.sh': 'v0\n' });
  const base = commit(root, 'base', ME_ENV);
  const components = [{ key: 'script:elsewhere', type: 'script', file: 'tools/scripts/x.sh' }];
  const r = await trust(t, root, { baseRev: base, pick: () => components });
  assert.deepEqual(r.trusted, []);
});

test('trustOwn: 500 commits are not trusted', async (t) => {
  const root = repoWith(t, { 'tools/scripts/x.sh': 'v0\n' });
  const base = commit(root, 'base', ALICE_ENV);
  let stream = '';
  for (let i = 1; i <= 500; i++) {
    const body = `change ${i}\n`;
    const from = i === 1 ? 'from refs/heads/main^0\n' : '';
    stream += `commit refs/heads/main\ncommitter Me <${SELF}> ${1790000000 + i} +0000\ndata 1\nc\n${from}M 100644 inline tools/scripts/x.sh\ndata ${body.length}\n${body}\n`;
  }
  const r = spawnSync('git', ['fast-import', '--quiet'], { cwd: root, input: stream, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  git(['reset', '-q', '--hard', 'main'], root);
  const result = await trust(t, root, { baseRev: base });
  assert.equal(result.components.length, 1);
  assert.deepEqual(result.trusted, []);
});

// ---- texts ------------------------------------------------------------------------------------------------------------

test('the question of an update names what only another project has on', () => {
  const entry = (name, elsewhere) => ({ kind: 'mcp', name, elsewhere });
  assert.equal(pausing.waitingMessage('acme', [entry('a', false), entry('b', true)]),
    'Team plugins: updating acme will pause 2 items until you review them: MCP server a, MCP server b (in another project).');
});

test('message texts', () => {
  const item = (kind, name, pluginName = 'review', whole = false) => ({ kind, name, pluginName, whole });
  const one = [item('mcp', 'tickets')];
  assert.equal(pausing.waitingMessage('acme', one), 'Team plugins: updating acme will pause 1 item until you review it: MCP server tickets.');
  const two = [item('mcp', 'tickets'), item('hooks', 'Hooks', 'review')];
  assert.equal(
    pausing.waitingMessage('acme', two),
    'Team plugins: updating acme will pause 2 items until you review them: MCP server tickets, hooks of review.',
  );
  const seven = [item('skill', 'a'), item('skill', 'b'), item('skill', 'c'), item('skill', 'd'), item('skill', 'e'), item('mcp', 'f'), item('plugin', 'g', 'tools', true)];
  assert.equal(
    pausing.pauseList(seven),
    'skill a, skill b, skill c, skill d, skill e and 2 more',
  );
  assert.equal(pausing.pauseList(seven.slice(5)), 'MCP server f, plugin tools');
  assert.equal(pausing.pausedSentence(one), '1 item is paused until you review it: MCP server tickets.');
  assert.equal(pausing.pausedSentence(seven), '7 items are paused until you review them: skill a, skill b, skill c, skill d, skill e and 2 more.');
  const now = Date.parse('2026-12-14T12:00:00Z');
  assert.equal(pausing.askedDue(undefined, now), true);
  assert.equal(pausing.askedDue('2026-12-14T13:00:00Z', now), true);
  assert.equal(pausing.askedDue('2026-12-14T11:00:00Z', now), false);
  assert.equal(pausing.askedDue('2026-12-13T11:00:00Z', now), true);
});

// ---- kinds filtering ------------------------------------------------------------------------------------------------

test('ALL_KINDS and pausedItems: kinds filter ignores omitted executable kinds', () => {
  assert.deepEqual(pausing.ALL_KINDS, ['declared', 'mcp', 'hooks', 'script']);
  const base = { ...BASE, declared: 1 };
  const changed = codeFor({
    servers: { lint: 2, tickets: 1, extra: 1 },
    hooks: 2,
    skills: { alpha: [2] },
    shared: { 'scripts/x.sh': 2 },
    declared: 2,
    text: ['style.mdc'],
  });
  const record = baselineOf(codeFor(base));
  const eff = rawAll(changed);

  // scripts only: declared/mcp/hooks never pause and plugin is not paused as a whole
  const scriptOnly = pausing.pausedItems({ code: changed, record, eff, prefix: PREFIX, kinds: ['script'] });
  assert.deepEqual(ids(scriptOnly), ['tools/script/scripts/x.sh', 'tools/script/skills/alpha/s0.sh']);
  assert.deepEqual([...scriptOnly.held.get(`${PREFIX}tools`)].sort(), ['scripts/x.sh', 'skills/alpha/s0.sh']);

  // mcp + script (as a Set): hooks and declared never pause
  const mcpScript = pausing.pausedItems({ code: changed, record, eff, prefix: PREFIX, kinds: new Set(['mcp', 'script']) });
  assert.deepEqual(ids(mcpScript), ['tools/mcp/lint', 'tools/mcp/extra', 'tools/script/scripts/x.sh', 'tools/script/skills/alpha/s0.sh']);
  assert.deepEqual([...mcpScript.held.get(`${PREFIX}tools`)].sort(), ['scripts/x.sh', 'skills/alpha/s0.sh']);

  // mcp only: scripts produce neither paused nor held
  const mcpOnly = pausing.pausedItems({ code: changed, record, eff, prefix: PREFIX, kinds: ['mcp'] });
  assert.deepEqual(ids(mcpOnly), ['tools/mcp/lint', 'tools/mcp/extra']);
  assert.equal(mcpOnly.held.size, 0);
});

test('componentsToAccept: respects kinds while still tracking turned-on skills and comesOn for scripts', () => {
  const code = codeFor({ ...BASE, declared: 2, shared: { 'scripts/x.sh': 2 } });
  const keys = (list) => list.map((c) => c.key).sort();

  // turning on a skill from off with kinds: ['script'] accepts its scripts, not mcp/hooks/declared
  const noSkill = rawAll(code, { off: [`${PREFIX}tools/skills/alpha`, `${PREFIX}tools/mcp/lint`] });
  assert.deepEqual(
    keys(pausing.componentsToAccept({ code, eff: noSkill, prefix: PREFIX, ids: [`${PREFIX}tools`], kinds: ['script'] })),
    ['script:alpha0-1'],
  );

  // turning on a plugin from off with kinds: ['script'] accepts non-skill scripts and skill scripts when plugin ticked
  const offPlugin = rawAll(code, { off: code.plugins[0].items.map((i) => PREFIX + i.id) });
  assert.deepEqual(
    keys(pausing.componentsToAccept({ code, eff: offPlugin, prefix: PREFIX, ids: [`${PREFIX}tools/mcp/lint`], kinds: ['script'] })),
    ['script:scripts/x.sh-2'],
  );
  assert.deepEqual(
    keys(pausing.componentsToAccept({ code, eff: offPlugin, prefix: PREFIX, ids: [`${PREFIX}tools/skills/alpha`], kinds: ['script'] })),
    ['script:alpha0-1', 'script:scripts/x.sh-2'],
  );
  assert.deepEqual(
    keys(pausing.componentsToAccept({ code, eff: offPlugin, prefix: PREFIX, ids: [`${PREFIX}tools`], kinds: ['mcp'] })),
    ['server:lint-1', 'server:tickets-1'],
  );
  assert.deepEqual(
    keys(pausing.componentsToAccept({ code, eff: offPlugin, prefix: PREFIX, ids: [`${PREFIX}tools`], kinds: ['declared'] })),
    ['declared:2'],
  );
});

test('70 -> 71 upgrade: baseline with script only leaves mcp servers paused as added when mcp is enabled', () => {
  const code = codeFor({ ...BASE, declared: 1 });
  const record = pausing.baselineRecord([{ cloneKey: 'c0', commit: 'c0', code }], NOW, ['script']);

  // only script keys were baselined and recorded
  assert.deepEqual(Object.keys(record.accepted).sort(), ['script:alpha0-1', 'script:scripts/x.sh-1']);
  assert.deepEqual(Object.keys(record.items.c0).sort(), ['tools/scripts/x.sh', 'tools/skills/alpha/s0.sh']);

  // acceptedItems and recordingItems respect kinds
  assert.deepEqual(Object.keys(pausing.acceptedItems(code, record, 'c0', ['script'])).sort(), ['tools/scripts/x.sh', 'tools/skills/alpha/s0.sh']);
  assert.deepEqual(pausing.acceptedItems(code, record, 'c0', ['mcp']), {});
  assert.equal(pausing.recordingItems(record, 'c1', 'c1', code, ['mcp']).changed, false);

  // evaluating with ['script'] pauses nothing
  assert.equal(pausing.pausedItems({ code, record, eff: rawAll(code), prefix: PREFIX, kinds: ['script'] }).paused.size, 0);

  // evaluating with ['mcp', 'script'] pauses MCP servers as 'added' while scripts stay unpaused
  const upgraded = pausing.pausedItems({ code, record, eff: rawAll(code), prefix: PREFIX, kinds: ['mcp', 'script'] });
  assert.deepEqual(ids(upgraded), ['tools/mcp/lint', 'tools/mcp/tickets']);
  assert.equal(upgraded.paused.get(`${PREFIX}tools/mcp/lint`).reason, 'added');
  assert.equal(upgraded.paused.get(`${PREFIX}tools/mcp/tickets`).reason, 'added');
  assert.equal(upgraded.held.size, 0);
});

test('pausedBeyondOwn: respects kinds filter while still trusting own script commits', async (t) => {
  const manifest = (v) => JSON.stringify({ name: 'tools', mcpServers: { a: { command: 'node', args: [v] } } });
  const hooks = (v) => JSON.stringify({ version: 1, hooks: { stop: [{ command: `echo ${v}` }] } });
  const root = repoWith(t, {
    'tools/.cursor-plugin/plugin.json': manifest('1'),
    'tools/hooks/hooks.json': hooks('1'),
    'tools/scripts/x.sh': '1\n',
  });
  const base = commit(root, 'base', ALICE_ENV);
  writeFile(root, 'tools/.cursor-plugin/plugin.json', manifest('2'));
  writeFile(root, 'tools/hooks/hooks.json', hooks('2'));
  commit(root, 'alice declared and hooks', ALICE_ENV);
  writeFile(root, 'tools/scripts/x.sh', '2\n');
  const head = commit(root, 'own script', ME_ENV);
  const work = tmpDir();
  t.after(() => rmDir(work));
  const at = async (rev) => (await codeOf({ run, repoDir: root, rev, workRoot: work })).code;
  const record = pausing.baselineRecord([{ cloneKey: 'c', commit: base, code: await at(base) }], NOW, ['script']);
  const code = await at(head);

  const r = await pausing.pausedBeyondOwn({
    run, repoDir: root, revs: [head], selfOf: async () => SELF, code, record, eff: rawAll(code), prefix: PREFIX, kinds: ['script'],
  });
  assert.equal(r.paused.size, 0);
  assert.equal(r.trusted.length, 1);
  assert.ok(r.trusted[0].startsWith('script:'));
});

// ---- orchestration ------------------------------------------------------------------------------------------------

test('commitOf: extracts 40-64 hex commit hashes and returns empty string otherwise', () => {
  const sha1 = '0123456789abcdef0123456789abcdef01234567';
  const sha256 = '0123456789abcdef'.repeat(4);
  assert.equal(pausing.commitOf(`refs/heads/main ${sha1}`), sha1);
  assert.equal(pausing.commitOf(sha1), sha1);
  assert.equal(pausing.commitOf(`main\t${sha256}`), sha256);
  assert.equal(pausing.commitOf(''), '');
  assert.equal(pausing.commitOf(null), '');
  assert.equal(pausing.commitOf('not-a-hash'), '');
});

test('selfOf: reads lower-cased git author email or empty string when unavailable', async (t) => {
  const root = repoWith(t, { 'a.txt': 'x\n' });
  git(['config', 'user.name', 'Me'], root);
  git(['config', 'user.email', 'Me@Example.COM'], root);
  assert.equal(await pausing.selfOf(run, root), 'me@example.com');

  const failingRun = async () => ({ code: 128, stdout: '', stderr: 'no ident' });
  assert.equal(await pausing.selfOf(failingRun, root), '');
});

test('codeAt: reads from git once and reuses cache file on subsequent call', async (t) => {
  const root = repoWith(t, { 'tools/scripts/x.sh': 'v1\n' });
  const head = commit(root, 'base', ALICE_ENV);
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const cacheFile = path.join(storage, 'code', 'repo.json');
  const workRoot = path.join(storage, 'incoming');

  const first = await pausing.codeAt({ run, repoDir: root, commit: head, cacheFile, workRoot });
  assert.equal(first.plugins[0].scripts.length, 1);

  const neverRun = async () => {
    throw new Error('git should not be called on cache hit');
  };
  const second = await pausing.codeAt({ run: neverRun, repoDir: root, commit: head, cacheFile, workRoot });
  assert.deepEqual(second, first);
});

test('writeBaseline: single clone, multi-clone, first-writer-wins, error handling and kinds', async (t) => {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const primary = repoWith(t, {
    'tools/scripts/x.sh': 'v1\n',
    'tools/mcp.json': JSON.stringify({ mcpServers: { lint: { command: 'lint1' } } }),
  });
  const baseCommit = commit(primary, 'base', ALICE_ENV);

  const secondary = path.join(storage, 'secondary');
  git(['clone', '-q', primary, secondary], storage);
  writeFile(secondary, 'tools/scripts/x.sh', 'v2\n');
  const secCommit = commit(secondary, 'branch change', ALICE_ENV);

  const missingDir = path.join(storage, 'does-not-exist');
  const cacheFile = path.join(storage, 'code', 'repo.json');
  const workRoot = path.join(storage, 'incoming');
  const recFile = path.join(storage, 'accepted', 'repo.json');

  // multi-clone with kinds: ['script'] and primaryDir added even if absent from dirs
  const heads = new Map([[primary, `refs/heads/main ${baseCommit}`], [secondary, `refs/heads/main ${secCommit}`]]);
  const first = await pausing.writeBaseline({
    dirs: [secondary, secondary, missingDir],
    primaryDir: primary,
    run,
    cacheFile,
    workRoot,
    recordFile: recFile,
    kinds: ['script'],
    readHead: (dir) => heads.get(dir) || '',
  });
  assert.equal(first.count, 2);
  assert.ok(first.record.items[path.basename(primary)]['tools/scripts/x.sh']);
  assert.ok(first.record.items[path.basename(secondary)]['tools/scripts/x.sh']);
  assert.equal(first.record.items[path.basename(primary)]['tools/mcp.json#lint'], undefined);

  // first-writer-wins: calling writeBaseline again keeps the existing record
  const second = await pausing.writeBaseline({
    dirs: [primary],
    primaryDir: primary,
    run,
    cacheFile,
    workRoot,
    recordFile: recFile,
    readHead: () => `refs/heads/main ${baseCommit}`,
  });
  assert.equal(second.record.revision, first.record.revision);

  // non-primary error is reported via onCloneError and tolerated
  const errors = [];
  const recFile2 = path.join(storage, 'accepted', 'repo2.json');
  const res = await pausing.writeBaseline({
    dirs: [primary, secondary],
    primaryDir: primary,
    run,
    cacheFile,
    workRoot,
    recordFile: recFile2,
    readHead: (dir) => {
      if (dir === secondary) {
        throw new Error('bad secondary');
      }
      return `refs/heads/main ${baseCommit}`;
    },
    onCloneError: (dir, err) => errors.push({ dir, message: err.message }),
  });
  assert.equal(res.count, 1);
  assert.deepEqual(errors, [{ dir: secondary, message: 'bad secondary' }]);

  // primary error is thrown
  const recFile3 = path.join(storage, 'accepted', 'repo3.json');
  await assert.rejects(
    () => pausing.writeBaseline({
      dirs: [primary],
      primaryDir: primary,
      run,
      cacheFile,
      workRoot,
      recordFile: recFile3,
      readHead: () => {
        throw new Error('bad primary');
      },
    }),
    /bad primary/,
  );
});

test('changeRecord: throws when record is missing and writes only when changed is true', async (t) => {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const recFile = path.join(storage, 'accepted', 'missing.json');

  await assert.rejects(
    () => pausing.changeRecord(recFile, (r) => ({ record: r, changed: true })),
    /record of accepted versions is missing/,
  );

  const base = baselineOf(codeFor(BASE));
  pausing.writeRecord(recFile, base);
  const unchanged = await pausing.changeRecord(recFile, (r) => ({ record: { ...r, revision: 'should-not-write' }, changed: false }));
  assert.equal(unchanged.revision, base.revision);
  assert.equal(pausing.readRecord(recFile).revision, base.revision);

  const changed = await pausing.changeRecord(recFile, (r) => pausing.accepting(r, ['server:lint-2'], NOW));
  assert.notEqual(changed.revision, base.revision);
  assert.equal(pausing.readRecord(recFile).revision, changed.revision);
});

test('loadPauses: empty checkout, baseline, cachedCode reuse, own-commit auto-trust, teammate pause, damaged record and kinds', async (t) => {
  const root = repoWith(t, {
    'tools/scripts/x.sh': 'v1\n',
    'tools/mcp.json': JSON.stringify({ mcpServers: { lint: { command: 'lint1' } } }),
  });
  const baseCommit = commit(root, 'base', ALICE_ENV);
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const cacheFile = path.join(storage, 'code', 'repo.json');
  const workRoot = path.join(storage, 'incoming');
  const recFile = path.join(storage, 'accepted', 'repo.json');
  const cloneKey = path.basename(root);

  const allOn = (code) => rawAll(code);

  // empty checkout
  const empty = await pausing.loadPauses({
    run, repoDir: root, cloneKey, checkout: '', cacheFile, workRoot, recordFile: recFile, rawEff: new Map(), prefix: PREFIX,
  });
  assert.deepEqual(empty, { commit: '', code: null, record: null });

  // first run creates baseline and records items (using custom writeBaseline hook)
  const baseCode = (await codeOf({ run, repoDir: root, rev: baseCommit, workRoot })).code;
  let baselineCalls = 0;
  const first = await pausing.loadPauses({
    run,
    repoDir: root,
    cloneKey,
    checkout: `refs/heads/main ${baseCommit}`,
    cacheFile,
    workRoot,
    recordFile: recFile,
    rawEff: allOn(baseCode),
    prefix: PREFIX,
    selfOf: async () => SELF,
    kinds: ['script'],
    writeBaseline: async () => {
      baselineCalls++;
      return (await pausing.writeBaseline({
        dirs: [root], primaryDir: root, run, cacheFile, workRoot, recordFile: recFile, kinds: ['script'],
        readHead: () => `refs/heads/main ${baseCommit}`,
      })).record;
    },
  });
  assert.equal(baselineCalls, 1);
  assert.equal(first.commit, baseCommit);
  assert.ok(first.record.items[cloneKey]['tools/scripts/x.sh']);
  assert.equal(first.record.items[cloneKey]['tools/mcp.json#lint'], undefined);

  // subsequent run reuses cachedCode for matching commit
  const cachedMarker = first.code;
  const reused = await pausing.loadPauses({
    run,
    repoDir: root,
    cloneKey,
    checkout: `refs/heads/main ${baseCommit}`,
    cacheFile,
    workRoot,
    recordFile: recFile,
    rawEff: allOn(cachedMarker),
    prefix: PREFIX,
    selfOf: async () => SELF,
    kinds: ['script'],
    cachedCode: { commit: baseCommit, code: cachedMarker },
  });
  assert.equal(reused.code, cachedMarker);

  // own commit is auto-trusted and written to record
  writeFile(root, 'tools/scripts/x.sh', 'mine\n');
  const mineCommit = commit(root, 'own script', ME_ENV);
  const mineCode = (await codeOf({ run, repoDir: root, rev: mineCommit, workRoot })).code;
  const afterMine = await pausing.loadPauses({
    run,
    repoDir: root,
    cloneKey,
    checkout: `refs/heads/main ${mineCommit}`,
    cacheFile,
    workRoot,
    recordFile: recFile,
    rawEff: allOn(mineCode),
    prefix: PREFIX,
    selfOf: async () => SELF,
    kinds: ['script'],
  });
  assert.notEqual(afterMine.record.revision, first.record.revision);
  assert.equal(afterMine.record.items[cloneKey]['tools/scripts/x.sh'].commit, mineCommit);

  // teammate commit pauses new/changed script without accepting it
  writeFile(root, 'tools/scripts/x.sh', 'alice\n');
  const aliceCommit = commit(root, 'alice script', ALICE_ENV);
  const aliceCode = (await codeOf({ run, repoDir: root, rev: aliceCommit, workRoot })).code;
  const afterAlice = await pausing.loadPauses({
    run,
    repoDir: root,
    cloneKey,
    checkout: `refs/heads/main ${aliceCommit}`,
    cacheFile,
    workRoot,
    recordFile: recFile,
    rawEff: allOn(aliceCode),
    prefix: PREFIX,
    selfOf: async () => SELF,
    kinds: ['script'],
  });
  assert.equal(afterAlice.record.revision, afterMine.record.revision);
  assert.equal(pausing.pausedItems({ code: aliceCode, record: afterAlice.record, eff: allOn(aliceCode), prefix: PREFIX, kinds: ['script'] }).paused.size, 1);

  // damaged record does not crash recordingItems and pauses everything until accepted
  fs.writeFileSync(recFile, '{broken');
  const damaged = await pausing.loadPauses({
    run,
    repoDir: root,
    cloneKey,
    checkout: `refs/heads/main ${aliceCommit}`,
    cacheFile,
    workRoot,
    recordFile: recFile,
    rawEff: allOn(aliceCode),
    prefix: PREFIX,
    selfOf: async () => '',
    kinds: ['script'],
  });
  assert.equal(damaged.record.damaged, true);
  assert.equal(pausing.pausedItems({ code: aliceCode, record: damaged.record, eff: allOn(aliceCode), prefix: PREFIX, kinds: ['script'] }).paused.size, 1);
});

test('acceptKeys, acceptPaused and acceptTurnedOn update record under lock and respect kinds', async (t) => {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const recFile = path.join(storage, 'accepted', 'repo.json');
  const base = codeFor(BASE);
  const updated = codeFor({ ...BASE, servers: { lint: 2, tickets: 2 }, hooks: 2 });
  pausing.writeRecord(recFile, pausing.baselineRecord([{ cloneKey: 'c0', commit: 'c0', code: base }], NOW));

  // empty keys or missing code: no-op returning null
  assert.equal(await pausing.acceptKeys({ recordFile: recFile, cloneKey: 'c0', commit: 'c1', code: updated, keys: [] }), null);
  assert.equal(await pausing.acceptKeys({ recordFile: recFile, cloneKey: 'c0', commit: 'c1', code: null, keys: ['server:lint-2'] }), null);

  // acceptPaused accepts only named ID, leaving sibling paused
  const { paused } = pausing.pausedItems({ code: updated, record: pausing.readRecord(recFile), eff: rawAll(updated), prefix: PREFIX });
  const rec1 = await pausing.acceptPaused({
    recordFile: recFile, cloneKey: 'c0', commit: 'c1', code: updated, paused, ids: [`${PREFIX}tools/mcp/lint`],
  });
  assert.ok(rec1.accepted['server:lint-2']);
  assert.equal(rec1.accepted['server:tickets-2'], undefined);
  assert.equal(rec1.items.c0['tools/mcp.json#lint'].commit, 'c1');

  // acceptTurnedOn accepts only newly turned-on items honouring kinds, never already-paused siblings
  const effWithOffSkill = rawAll(updated, { off: [`${PREFIX}tools/skills/alpha`] });
  const rec2 = await pausing.acceptTurnedOn({
    recordFile: recFile,
    cloneKey: 'c0',
    commit: 'c1',
    code: codeFor({ ...BASE, servers: { lint: 2, tickets: 2 }, hooks: 2, skills: { alpha: [2] } }),
    rawEff: effWithOffSkill,
    prefix: PREFIX,
    ids: [`${PREFIX}tools`],
    kinds: ['script'],
  });
  assert.ok(rec2.accepted['script:alpha0-2']);
  assert.equal(rec2.accepted['server:tickets-2'], undefined);
  assert.equal(rec2.accepted['hooks:2'], undefined);

  // with every kind: the server, hook group and script already on and paused stay paused
  const recFile2 = path.join(storage, 'accepted', 'siblings.json');
  pausing.writeRecord(recFile2, pausing.baselineRecord([{ cloneKey: 'c0', commit: 'c0', code: base }], NOW));
  const siblings = codeFor({ ...BASE, servers: { lint: 1, tickets: 2 }, hooks: 2, skills: { alpha: [2] }, shared: { 'scripts/x.sh': 2 } });
  const rec3 = await pausing.acceptTurnedOn({
    recordFile: recFile2, cloneKey: 'c0', commit: 'c1', code: siblings,
    rawEff: rawAll(siblings, { off: [`${PREFIX}tools/skills/alpha`] }), prefix: PREFIX, ids: [`${PREFIX}tools`],
  });
  assert.ok(rec3.accepted['script:alpha0-2']);
  assert.deepEqual(ids(decide(siblings, rec3)), ['tools/mcp/tickets', 'tools/hooks', 'tools/script/scripts/x.sh']);
});

test('loadPauses: the built-in baseline respects kinds and accepts the given checkout, not a commit that landed since', async (t) => {
  const root = repoWith(t, {
    'tools/scripts/x.sh': 'v1\n',
    'tools/mcp.json': JSON.stringify({ mcpServers: { lint: { command: 'lint1' } } }),
  });
  const seen = commit(root, 'base', ALICE_ENV);
  writeFile(root, 'tools/scripts/x.sh', 'v2\n');
  const landed = commit(root, 'alice script', ALICE_ENV);
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const workRoot = path.join(storage, 'incoming');
  const code = (await codeOf({ run, repoDir: root, rev: landed, workRoot })).code;
  const load = (rev) => pausing.loadPauses({
    run, repoDir: root, cloneKey: path.basename(root), checkout: `refs/heads/main ${rev}`, workRoot, prefix: PREFIX,
    cacheFile: path.join(storage, 'code', 'repo.json'), recordFile: path.join(storage, 'accepted', 'repo.json'),
    rawEff: rawAll(code), selfOf: async () => SELF, kinds: ['script'],
  });
  const first = await load(seen);
  const accepted = Object.keys(first.record.accepted);
  assert.equal(accepted.length, 1);
  assert.ok(accepted[0].startsWith('script:'));
  const { record } = await load(landed);
  const paused = pausing.pausedItems({ code, record, eff: rawAll(code), prefix: PREFIX, kinds: ['mcp', 'script'] });
  assert.deepEqual(ids(paused), ['tools/mcp/lint', 'tools/script/scripts/x.sh']);
});

test('loadPauses: an empty checkout gives the record of the file, which pauseStateMatches accepts', async (t) => {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const recordFile = path.join(storage, 'accepted', 'repo.json');
  const base = baselineOf(codeFor(BASE));
  pausing.writeRecord(recordFile, base);
  const checkout = 'refs/heads/main';
  const { code, record } = await pausing.loadPauses({ repoDir: storage, checkout, recordFile });
  assert.equal(code, null);
  assert.equal(record.revision, base.revision);
  assert.equal(pausing.pauseStateMatches({
    repoDir: storage, checkout, recordFile, acceptedRevision: record.revision, readHead: () => checkout,
  }), true);
});

test('kinds: an unknown kind throws instead of pausing nothing', () => {
  const code = codeFor(BASE);
  for (const kinds of ['script', ['scripts'], new Set(['mcp', 'hook'])]) {
    assert.throws(
      () => pausing.pausedItems({ code, record: null, eff: rawAll(code), prefix: PREFIX, kinds }),
      /unknown kind of code to pause/,
    );
  }
});

test('pauseStateMatches: checks checkout and record revision and propagates non-ENOENT errors', (t) => {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const recFile = path.join(storage, 'accepted', 'repo.json');
  const checkout = 'refs/heads/main 0123456789abcdef0123456789abcdef01234567';

  // missing record matches null acceptedRevision
  assert.equal(pausing.pauseStateMatches({
    repoDir: storage, checkout, recordFile: recFile, acceptedRevision: null, readHead: () => checkout,
  }), true);
  assert.equal(pausing.pauseStateMatches({
    repoDir: storage, checkout, recordFile: recFile, acceptedRevision: 'rev1', readHead: () => checkout,
  }), false);

  // existing record matches its revision only
  const record = baselineOf(codeFor(BASE));
  pausing.writeRecord(recFile, record);
  assert.equal(pausing.pauseStateMatches({
    repoDir: storage, checkout, recordFile: recFile, acceptedRevision: record.revision, readHead: () => checkout,
  }), true);
  assert.equal(pausing.pauseStateMatches({
    repoDir: storage, checkout, recordFile: recFile, acceptedRevision: 'other', readHead: () => checkout,
  }), false);
  assert.equal(pausing.pauseStateMatches({
    repoDir: storage, checkout, recordFile: recFile, acceptedRevision: null, readHead: () => checkout,
  }), false);

  // moved checkout returns false without reading record
  const dirRecord = path.join(storage, 'accepted', 'dir-record.json');
  fs.mkdirSync(dirRecord, { recursive: true });
  assert.equal(pausing.pauseStateMatches({
    repoDir: storage, checkout, recordFile: dirRecord, acceptedRevision: record.revision, readHead: () => 'moved',
  }), false);

  // non-ENOENT read error propagates when checkout matches
  assert.throws(
    () => pausing.pauseStateMatches({
      repoDir: storage, checkout, recordFile: dirRecord, acceptedRevision: record.revision, readHead: () => checkout,
    }),
    (err) => err.code === 'EISDIR' || err.code === 'EPERM' || err.code === 'EACCES',
  );
});

test('one-shot kinds iterables are normalized once across baselineRecord, pausedBeyondOwn, loadPauses and acceptTurnedOn', async (t) => {
  // baselineRecord across two clones must accept and record items for both clones
  const c0 = codeFor({ ...BASE, shared: { 'scripts/x.sh': 1 } });
  const c1 = codeFor({ ...BASE, shared: { 'scripts/x.sh': 2 } });
  const baseRec = pausing.baselineRecord(
    [{ cloneKey: 'c0', commit: 'c0', code: c0 }, { cloneKey: 'c1', commit: 'c1', code: c1 }],
    NOW,
    ['script'].values(),
  );
  assert.ok(baseRec.accepted['script:scripts/x.sh-1']);
  assert.ok(baseRec.accepted['script:scripts/x.sh-2']);
  assert.ok(baseRec.items.c0['tools/scripts/x.sh']);
  assert.ok(baseRec.items.c1['tools/scripts/x.sh']);

  // pausedBeyondOwn and loadPauses with one-shot iterator: trusting own script must keep teammate script paused
  const root = repoWith(t, { 'tools/scripts/a.sh': 'a1\n', 'tools/scripts/b.sh': 'b1\n' });
  const baseCommit = commit(root, 'base', ALICE_ENV);
  writeFile(root, 'tools/scripts/a.sh', 'a2\n');
  commit(root, 'alice script', ALICE_ENV);
  writeFile(root, 'tools/scripts/b.sh', 'b2\n');
  const head = commit(root, 'own script', ME_ENV);
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const workRoot = path.join(storage, 'incoming');
  const cacheFile = path.join(storage, 'code', 'repo.json');
  const recFile = path.join(storage, 'accepted', 'repo.json');
  const at = async (rev) => (await codeOf({ run, repoDir: root, rev, workRoot })).code;
  const record = pausing.baselineRecord([{ cloneKey: 'c', commit: baseCommit, code: await at(baseCommit) }], NOW, ['script'].values());
  const headCode = await at(head);

  const beyond = await pausing.pausedBeyondOwn({
    run, repoDir: root, revs: [head], selfOf: async () => SELF, code: headCode, record, eff: rawAll(headCode), prefix: PREFIX,
    kinds: ['script'].values(),
  });
  assert.equal(beyond.trusted.length, 1);
  assert.deepEqual([...beyond.paused.keys()], [`${PREFIX}tools/script/scripts/a.sh`]);

  pausing.writeRecord(recFile, record);
  const loaded = await pausing.loadPauses({
    run, repoDir: root, cloneKey: 'c', checkout: `refs/heads/main ${head}`, cacheFile, workRoot, recordFile: recFile,
    rawEff: rawAll(headCode), prefix: PREFIX, selfOf: async () => SELF, kinds: ['script'].values(),
  });
  assert.ok(loaded.record.items.c['tools/scripts/b.sh']);
  assert.equal(loaded.record.items.c['tools/scripts/b.sh'].commit, head);
  assert.deepEqual(
    [...pausing.pausedItems({ code: headCode, record: loaded.record, eff: rawAll(headCode), prefix: PREFIX, kinds: ['script'].values() }).paused.keys()],
    [`${PREFIX}tools/script/scripts/a.sh`],
  );

  // acceptTurnedOn with one-shot iterator accepts and records items for the turned-on skill
  const recFile2 = path.join(storage, 'accepted', 'repo2.json');
  const code2 = codeFor({ ...BASE, skills: { alpha: [2] } });
  pausing.writeRecord(recFile2, pausing.baselineRecord([{ cloneKey: 'c', commit: 'c0', code: codeFor(BASE) }], NOW, ['script'].values()));
  const updated = await pausing.acceptTurnedOn({
    recordFile: recFile2, cloneKey: 'c', commit: 'c1', code: code2,
    rawEff: rawAll(code2, { off: [`${PREFIX}tools/skills/alpha`] }),
    prefix: PREFIX, ids: [`${PREFIX}tools/skills/alpha`], kinds: ['script'].values(),
  });
  assert.ok(updated.accepted['script:alpha0-2']);
  assert.equal(updated.items.c['tools/skills/alpha/s0.sh'].commit, 'c1');
});

test('a changed script is paused and held also when the plugin or skill folder is spelled in another case', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  // On macOS, also test Unicode NFC vs NFD; on Windows NTFS, only ASCII case differs because NTFS keeps NFC/NFD apart.
  const marketSource = process.platform === 'darwin' ? 'Caf\u00e9' : 'Tools';
  const gitFolder = process.platform === 'darwin' ? 'cafe\u0301' : 'tools';
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'acme', plugins: [{ name: 'tools', source: marketSource }] }));
  writeFile(root, `${gitFolder}/.cursor-plugin/plugin.json`, JSON.stringify({ name: 'tools', skills: ['./Skills/a'] }));
  writeFile(root, `${gitFolder}/skills/a/SKILL.md`, '---\nname: a\ndescription: d\n---\nbody\n');
  const files = [`${gitFolder}/scripts/x.sh`, `${gitFolder}/skills/a/s.sh`];
  const codeWith = async (text) => {
    for (const file of files) {
      writeFile(root, file, text);
    }
    git(['add', '-A'], root);
    return (await codeOf({ run, repoDir: root, rev: git(['write-tree'], root) })).code;
  };
  const before = await codeWith('echo 1\n');
  if (before.plugins.length === 0) {
    t.skip('needs a disk that finds the folder in both spellings');
    return;
  }
  const record = pausing.baselineRecord([{ cloneKey: 'c', commit: 'c1', code: before }]);
  const same = pausing.pausedItems({ code: before, record, eff: rawAll(before), prefix: PREFIX });
  assert.deepEqual([same.paused.size, same.held.size], [0, 0]);
  const after = await codeWith('echo 2\n');
  const { paused, held } = pausing.pausedItems({ code: after, record, eff: rawAll(after), prefix: PREFIX });
  assert.deepEqual([...held.get(`${PREFIX}tools`)], ['scripts/x.sh', 'skills/a/s.sh']);
  assert.deepEqual([...paused.values()].map((p) => [p.rel, p.skill, p.reason]), [
    ['scripts/x.sh', null, 'changed'],
    ['skills/a/s.sh', `${PREFIX}tools/skills/Skills/a`, 'changed'],
  ]);
});

test('agents are paused only for a host that asks: the default kinds pause none', () => {
  const agentFile = 'tools/opencode/agents/a.md';
  const withAgent = (version) => {
    const code = codeFor(BASE);
    code.plugins[0].items.push({
      id: 'tools/agents/a.md',
      path: agentFile,
      kind: 'agent',
      name: 'a',
      own: [{ key: `agent:${version}`, type: 'agent', file: agentFile, files: [agentFile, 'tools/agents/a.md'] }],
    });
    code.plugins[0].agentFiles = [agentFile];
    return code;
  };
  const record = baselineOf(withAgent(1));
  const changed = withAgent(2);
  const eff = rawAll(changed);
  const byDefault = pausing.pausedItems({ code: changed, record, eff, prefix: PREFIX });
  assert.deepEqual([ids(byDefault), byDefault.held.size, byDefault.agents.size], [[], 0, 0]);

  const asked = pausing.pausedItems({ code: changed, record, eff, prefix: PREFIX, kinds: ['script', 'agent'] });
  assert.deepEqual(ids(asked), ['tools/agents/a.md']);
  assert.deepEqual([...asked.held.get(`${PREFIX}tools`)], ['opencode/agents/a.md']);
  assert.deepEqual([...asked.agents.get(`${PREFIX}tools`)], [['opencode/agents/a.md', agentFile]]);
  // a held agent takes nothing out of the selection
  const applied = pausing.applyPauses(eff, asked.paused);
  assert.ok(applied.get(`${PREFIX}tools`).included.has(`${PREFIX}tools/agents/a.md`));
});

test('accepting: of an agent only the last version stays accepted, of a script every version', () => {
  const key = agentKey;
  let record = null;
  for (const one of [key('a.md', 'allow'), key('b.md', 'allow'), 'script:1', key('a.md', 'deny'), 'script:2']) {
    ({ record } = pausing.accepting(record, [one], NOW));
  }
  assert.deepEqual(Object.keys(record.accepted).sort(), [key('a.md', 'deny'), key('b.md', 'allow'), 'script:1', 'script:2'].sort());
  assert.equal(pausing.accepting(record, [key('a.md', 'deny')], NOW).changed, false);
});

test('a tick does not accept what waits for a review in another project', async (t) => {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const file = path.join(storage, 'accepted', 'repo.json');
  const code = codeFor({ ...BASE, hooks: 2, servers: { lint: 2 } });
  const here = rawAll(code, { active: false, off: code.plugins[0].items.map((i) => PREFIX + i.id) });
  const accept = async (rawEff) => {
    pausing.writeRecord(file, pausing.baselineRecord([{ cloneKey: 'c', commit: 'c0', code: codeFor(BASE) }], NOW));
    const record = await pausing.acceptTurnedOn({ recordFile: file, cloneKey: 'c', commit: 'c1', code, rawEff, prefix: PREFIX, ids: [`${PREFIX}tools`] });
    return ids(decide(code, record || pausing.readRecord(file)));
  };
  assert.deepEqual(await accept(here), []);
  const there = rawAll(code, { off: [`${PREFIX}tools/mcp/lint`] });
  assert.deepEqual(await accept(anyOf([here, there])), ['tools/hooks']);
});

test('a tick does not accept what waits for a review in another clone, where the plugin has another name', async (t) => {
  const storage = tmpDir();
  t.after(() => rmDir(storage));
  const file = path.join(storage, 'accepted', 'repo.json');
  pausing.writeRecord(file, pausing.baselineRecord([{ cloneKey: 'c', commit: 'c0', code: codeFor(BASE) }], NOW));
  const code = codeFor({ ...BASE, hooks: 2, servers: { lint: 2 } });
  const off = rawAll(code, { active: false, off: code.plugins[0].items.map((i) => PREFIX + i.id) });
  // the pinned branch: the same code in a plugin with another name, its server off there
  const pinned = JSON.parse(JSON.stringify(code).replaceAll('"tools/', '"audit/').replace('"id":"tools"', '"id":"audit"'));
  const there = rawAll(pinned, { off: [`${PREFIX}audit/mcp/lint`] });
  const onElsewhere = pausing.keysOn({ code: pinned, eff: there, prefix: PREFIX });
  assert.deepEqual([onElsewhere.has('hooks:2'), onElsewhere.has('server:lint-2')], [true, false]);
  const record = await pausing.acceptTurnedOn({
    recordFile: file, cloneKey: 'c', commit: 'c1', code, rawEff: off, prefix: PREFIX, ids: [`${PREFIX}tools`], onElsewhere,
  });
  assert.deepEqual(ids(decide(code, record)), ['tools/hooks'], 'only the hooks wait for a review there');
});

test('unreviewed names code that was never accepted, on or off, for a rename', () => {
  const record = pausing.baselineRecord([{ cloneKey: 'c', commit: 'c0', code: codeFor(BASE) }], NOW);
  const of = (change, id) => {
    const found = pausing.unreviewed({ code: codeFor({ ...BASE, ...change }), record, prefix: PREFIX, id: `${PREFIX}${id}` });
    return found && pausing.pauseName(found);
  };
  assert.equal(of({}, 'tools'), null);
  assert.equal(of({ servers: { lint: 2, tickets: 1 } }, 'tools'), 'MCP server lint');
  assert.equal(of({ servers: { lint: 2, tickets: 1 } }, 'tools/mcp/lint'), 'MCP server lint');
  assert.equal(of({ servers: { lint: 2, tickets: 1 } }, 'tools/mcp/tickets'), null);
  assert.equal(of({ skills: { alpha: [2] } }, 'tools/skills/alpha'), 'script s0.sh');
  assert.equal(of({ shared: { 'scripts/x.sh': 2 } }, 'tools/skills/alpha'), null);
  assert.equal(of({ shared: { 'scripts/x.sh': 2 } }, 'tools'), 'script x.sh');
  assert.equal(of({ declared: 2 }, 'tools'), 'plugin tools');
});

test('a held script: a copy keeps, or gets back, the accepted version when its plugin or skill was off, and a new copy gets it', async (t) => {
  const root = repoWith(t, {
    'tools/scripts/x.sh': 'v1\n',
    'tools/skills/a/SKILL.md': '---\nname: a\ndescription: A.\n---\n',
    'tools/skills/a/s.sh': 'skill v1\n',
  });
  const first = commit(root, 'Tools', ALICE_ENV);
  const work = tmpDir();
  t.after(() => rmDir(work));
  const at = async (rev) => (await codeOf({ run, repoDir: root, rev, workRoot: work })).code;
  const record = pausing.baselineRecord([{ cloneKey: 'c', commit: first, code: await at(first) }], NOW);
  const plugin = () => readCatalog(root).plugins[0];
  const all = ['tools/skills/a'];
  const on = path.join(work, 'on');
  const { copyRoot } = syncCopy(plugin(), all, on);
  const read = (dir, rel) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : null);
  const scripts = (dir) => ['scripts/x.sh', 'skills/a/s.sh', 'new.sh'].map((rel) => read(dir, rel));

  writeFile(root, 'tools/scripts/x.sh', 'v2\n');
  writeFile(root, 'tools/skills/a/s.sh', 'skill v2\n');
  writeFile(root, 'tools/new.sh', 'added\n');
  const code = await at(commit(root, 'Change the scripts', ALICE_ENV));
  const held = async (active, rec = record) => (await pausing.heldScripts({
    run, repoDir: root, cloneKey: 'c', code, record: rec, eff: rawAll(code, { active }), prefix: PREFIX,
  })).get(`${PREFIX}tools`);
  const off = await held(false);
  assert.deepEqual([...off], [['new.sh', null], ['scripts/x.sh', null], ['skills/a/s.sh', null]]);
  const waiting = await held(true);
  assert.equal(waiting.get('new.sh'), null, 'no version of it was ever accepted');

  syncCopy(plugin(), all, on, false, waiting);
  assert.deepEqual(scripts(copyRoot), ['v1\n', 'skill v1\n', null]);
  syncCopy(plugin(), [], on, false, off);
  assert.deepEqual(scripts(copyRoot), ['v1\n', null, null], 'off: nothing new gets in');
  for (let i = 0; i < 2; i++) {
    const { conflicts } = syncCopy(plugin(), all, on, false, waiting);
    assert.deepEqual(conflicts, []);
    assert.deepEqual(scripts(copyRoot), ['v1\n', 'skill v1\n', null]);
  }
  // another project's first copy, and one built when its scripts could only be left out
  assert.deepEqual(scripts(syncCopy(plugin(), all, path.join(work, 'new'), false, waiting).copyRoot), ['v1\n', 'skill v1\n', null]);
  const bare = path.join(work, 'bare');
  assert.deepEqual(scripts(syncCopy(plugin(), all, bare, false, new Set(waiting.keys())).copyRoot), [null, null, null]);
  assert.deepEqual(scripts(syncCopy(plugin(), all, bare, false, waiting).copyRoot), ['v1\n', 'skill v1\n', null]);

  // the repository never gets the old versions back, and an accepted script arrives everywhere
  assert.equal(read(root, 'tools/scripts/x.sh'), 'v2\n');
  assert.equal(read(root, 'tools/skills/a/s.sh'), 'skill v2\n');
  const accepted = pausing.accepting(record, code.plugins[0].scripts.map((s) => s.key)).record;
  assert.equal(await held(true, accepted), undefined);
  for (const holder of [on, bare]) {
    const { conflicts } = syncCopy(plugin(), all, holder);
    assert.deepEqual(conflicts, []);
    assert.deepEqual(scripts(path.join(holder, 'tools')), ['v2\n', 'skill v2\n', 'added\n']);
  }
});

test('a held script edited in the copy while its skill was off stays a conflict', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  writeFile(root, 'repo/tools/.cursor-plugin/plugin.json', JSON.stringify({ name: 'tools' }));
  writeFile(root, 'repo/tools/skills/a/SKILL.md', '---\nname: a\ndescription: A.\n---\n');
  const script = writeFile(root, 'repo/tools/skills/a/s.sh', 'v1\n') || path.join(root, 'repo/tools/skills/a/s.sh');
  const plugin = readCatalog(path.join(root, 'repo')).plugins[0];
  const holder = path.join(root, 'copy');
  const { copyRoot } = syncCopy(plugin, ['tools/skills/a'], holder);
  const copy = path.join(copyRoot, 'skills/a/s.sh');
  fs.writeFileSync(copy, 'mine\n');
  fs.writeFileSync(script, 'v2\n');
  const held = new Map([['skills/a/s.sh', { bytes: Buffer.from('v1\n'), exec: false }]]);
  syncCopy(plugin, [], holder, false, held);
  assert.equal(fs.existsSync(copy), false);
  const { conflicts } = syncCopy(plugin, ['tools/skills/a'], holder, false, held);
  assert.deepEqual(conflicts.map((c) => c.rel), ['skills/a/s.sh']);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'mine\n');
});

test('a held script is not left in the copy when the sync record is locked', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  makePlugin(path.join(root, 'repo'), 'tools', { skills: ['a', 'b'] });
  const rel = 'skills/b/A.sh'; // before SKILL.md: the first file written
  writeFile(root, `repo/tools/${rel}`, 'v1\n');
  const plugin = readCatalog(path.join(root, 'repo')).plugins[0];
  const holder = path.join(root, 'copy');
  const { copyRoot } = syncCopy(plugin, ['tools/skills/a'], holder);
  writeFile(root, `repo/tools/${rel}`, 'v2\n');
  const held = new Map([[rel, { bytes: Buffer.from('v1\n'), exec: false }]]);
  const tick = () => syncCopy(plugin, ['tools/skills/a', 'tools/skills/b'], holder, false, held);
  const { renameSync } = fs;
  t.after(() => {
    fs.renameSync = renameSync;
  });
  fs.renameSync = (from, to) => {
    if (path.basename(String(to)) === '.team-plugins-sync.json') {
      throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    }
    return renameSync(from, to);
  };
  assert.throws(tick, { code: 'EBUSY' });
  assert.equal(fs.existsSync(path.join(copyRoot, rel)), false);
  fs.renameSync = renameSync;
  assert.deepEqual(tick().conflicts, []);
  assert.equal(fs.readFileSync(path.join(copyRoot, rel), 'utf8'), 'v1\n');
});

test('the accepted commit is the first that git still has: this clone\'s, else another clone\'s', async () => {
  const asked = [];
  const run = async (args, cwd) => {
    asked.push(cwd);
    return { code: args[2] === 'kept^{commit}' ? 0 : 128 };
  };
  const record = { items: { other: { a: { commit: 'kept' } }, mine: { a: { commit: 'gone' }, b: { commit: 'gone' } } } };
  const of = (key) => pausing.acceptedCommit({ run, repoDir: 'dir', record, cloneKey: 'mine', key });
  assert.deepEqual([await of('a'), await of('b'), await of('c')], ['kept', '', '']);
  assert.deepEqual(asked, ['dir', 'dir', 'dir']);
  // Cursor's part isn't run by the tests: it must use this one too
  const root = path.join(__dirname, '..');
  for (const file of ['extension.js', 'opencode/manager.js']) {
    assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /pausing\.acceptedCommit\(/, file);
  }
  assert.match(fs.readFileSync(path.join(root, 'extension.js'), 'utf8'), /pausing\.claimQuestion\(/);
});
