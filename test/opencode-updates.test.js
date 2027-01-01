'use strict';

// What updates added or changed, in OpenCode: the marks, "Mark all seen" and the message of a sync (request 76).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const collisions = require('../opencode/collisions');
const managerLib = require('../opencode/manager');
const rpcLib = require('../opencode/rpc');
const sync = require('../lib/sync');
const updatesLib = require('../lib/updates');
const { writeFile, git } = require('./helpers');
const { commitAs, makeBase, makeManager, openProject, ruleText, idsOf, inProject, serversText, SERVERS_FILE } = require('./opencode-helpers');

const SKILL = 'review/skills/code-review/SKILL.md';
const skillText = (name, body) => `---\nname: ${name}\ndescription: ${name}\n---\n${body}\n`;

// The marked items of a state: name -> mark.
const marksOf = (state) => Object.fromEntries(state.plugins.flatMap((p) => p.items).filter((i) => i.mark).map((i) => [i.name, i.mark]));
const countsOf = (state, key) => {
  const { updates } = state.repositories.find((r) => r.key === key);
  return updates && { new: updates.new, updated: updates.updated, removed: updates.removed };
};
const NOTHING = { new: 0, updated: 0, removed: 0 };
const seenFile = (mgr, key) => path.join(mgr.paths.seenDir, `${key}.json`);
const seenOf = (mgr, key) => JSON.parse(fs.readFileSync(seenFile(mgr, key), 'utf8')).items;
const shown = (state) => Object.fromEntries(state.repositories.filter((r) => r.updates).map((r) => [r.key, r.updates.head]));

// Every file below a folder, with its content.
function contentOf(dir) {
  const out = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        out.push(`${path.relative(dir, full)} ${crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex')}`);
      }
    }
  };
  if (fs.existsSync(dir)) {
    walk(dir);
  }
  return out.sort();
}

// A commit of the user of the clone, whose email is not Alice's: else every change would count as the user's own.
function asMe(clone) {
  git(['config', 'user.name', 'Me'], clone);
  git(['config', 'user.email', 'me@example.com'], clone);
  assert.notEqual(git(['config', 'user.email'], clone), 'alice@example.com');
}

test('the first look, a new clone and a switched branch mark nothing, and the next commit is marked', async (t) => {
  const { work, push, options, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  let state = await mgr.getState();
  assert.deepEqual([marksOf(state), countsOf(state, key)], [{}, NOTHING]);
  push({ [SKILL]: skillText('code-review', 'two') });
  await mgr.syncNow();
  assert.deepEqual(marksOf(await mgr.getState()), { 'code-review': 'updated' });

  // no record, as after an upgrade from a version without marks
  fs.rmSync(seenFile(mgr, key));
  push({ [SKILL]: skillText('code-review', 'three') });
  await mgr.syncNow();
  assert.deepEqual(marksOf(await mgr.getState()), {});

  // a new clone, with a record that knows an older one
  push({ [SKILL]: skillText('code-review', 'four') });
  fs.rmSync(clone, { recursive: true, force: true });
  const cloned = await mgr.syncNow();
  assert.deepEqual([cloned.results[0].kind, cloned.notices], ['cloned', []]);
  asMe(clone);
  state = await mgr.getState();
  assert.deepEqual([marksOf(state), countsOf(state, key)], [{}, NOTHING]);

  git(['checkout', '-q', '-b', 'other'], work);
  writeFile(work, SKILL, skillText('code-review', 'on another branch'));
  writeFile(work, 'review/skills/other/SKILL.md', skillText('other', 'x'));
  commitAs(work, 'Alice', 'alice@example.com', 'another branch');
  git(['push', '-q', 'origin', 'other'], work);
  const config = JSON.parse(fs.readFileSync(options.configFile, 'utf8'));
  config.repositories = config.repositories.map((entry) => ({ url: entry.url || entry, branch: 'other' }));
  fs.writeFileSync(options.configFile, JSON.stringify(config));
  const switched = await mgr.syncNow();
  assert.deepEqual([switched.results[0].kind, switched.notices], ['switched', []]);
  state = await mgr.getState();
  assert.deepEqual([marksOf(state), countsOf(state, switched.results[0].key)], [{}, NOTHING]);
  writeFile(work, SKILL, skillText('code-review', 'again'));
  commitAs(work, 'Alice', 'alice@example.com', 'one more');
  git(['push', '-q', 'origin', 'other'], work);
  await mgr.syncNow();
  assert.deepEqual(marksOf(await mgr.getState()), { 'code-review': 'updated' });
});

test('the own commits of the user are not marked, and count as seen', async (t) => {
  const { work, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  const before = seenOf(mgr, key)['review/skills/code-review'].oid;
  writeFile(work, SKILL, skillText('code-review', 'mine'));
  commitAs(work, 'Me', 'me@example.com', 'my change');
  git(['push', '-q', 'origin', 'main'], work);
  const synced = await mgr.syncNow();
  assert.deepEqual([synced.results[0].kind, synced.notices], ['updated', []], 'no message of my own commit');
  const state = await mgr.getState();
  assert.deepEqual([marksOf(state), countsOf(state, key)], [{}, NOTHING]);
  assert.notEqual(seenOf(mgr, key)['review/skills/code-review'].oid, before);
});

test('what OpenCode loads is marked and recorded, with who changed it, and nothing else', async (t) => {
  const { push, mgr, key, clone } = await makeManager(t, { 'review/rules/old.mdc': ruleText(true, 'old') });
  asMe(clone);
  push({
    'review/skills/added/SKILL.md': skillText('added', 'new skill'),
    'review/skills/code-review/notes.md': 'another file of the skill\n',
    'review/rules/fresh.mdc': ruleText(true, 'fresh'),
    'review/commands/review-pr.md': '---\ndescription: Review\n---\nchanged\n',
    'review/agents/reviewer.md': '---\nname: reviewer\ndescription: changed\n---\nchanged\n',
    'review/mcp.json': '{"mcpServers":{"lint":{"command":"changed"}}}\n',
  });
  await mgr.syncNow();
  const state = await mgr.getState();
  assert.deepEqual(marksOf(state), { added: 'new', 'code-review': 'updated', fresh: 'new', 'review-pr': 'updated' });
  assert.deepEqual(countsOf(state, key), { new: 2, updated: 2, removed: 0 });
  assert.ok(!Object.keys(seenOf(mgr, key)).some((id) => /agents|mcp|style/.test(id)), 'no entry of what does not load');
  const review = state.plugins.find((p) => p.name === 'review');
  const added = review.items.find((i) => i.name === 'added');
  assert.deepEqual([added.last.author, added.last.subject], ['Alice', 'change']);
  assert.ok(!Number.isNaN(Date.parse(added.last.date)));
  assert.deepEqual([review.mark, review.last.author], ['updated', 'Alice']);
  assert.deepEqual(state.marked['plugin:team-test:review'], undefined, 'a plugin only sums up');
  assert.equal(state.marked['item:team-test:review/skills/added'], 'new');
  assert.deepEqual(state.open['item:team-test:review/skills/added'], ['repo:' + key, 'plugin:team-test:review']);

  // a plugin that is new as a whole
  push({ 'extra/skills/one/SKILL.md': skillText('one', 'x'), '.cursor-plugin/marketplace.json': JSON.stringify({
    name: 'team-test', plugins: [{ name: 'review', source: './review' }, { name: 'extra', source: './extra' }],
  }) });
  await mgr.syncNow();
  assert.equal((await mgr.getState()).plugins.find((p) => p.name === 'extra').mark, 'new');
});

test('what is accepted counts as seen, and nothing else does', async (t) => {
  const AGENT = 'review/opencode/agents/reviewer.md';
  const COMMAND = 'review/commands/review-pr.md';
  const agent = (body) => `---\nname: reviewer\nmode: subagent\n---\n${body}\n`;
  const { work, push, mgr, key, clone } = await makeManager(t, { [AGENT]: agent('one'), 'review/skills/code-review/run.sh': 'echo 1\n' });
  asMe(clone);
  writeFile(work, COMMAND, '#!/bin/sh\n---\ndescription: d\n---\ntwo\n');
  fs.chmodSync(path.join(work, COMMAND), 0o755); // a command that is a script too
  git(['add', COMMAND], work);
  git(['update-index', '--chmod=+x', COMMAND], work);
  push({
    [AGENT]: agent('two'),
    [SERVERS_FILE]: serversText(),
    [SKILL]: skillText('code-review', 'two'),
    'review/skills/code-review/run.sh': 'echo 2\n',
    'review/rules/fresh.mdc': ruleText(true, 'fresh'),
  });
  await mgr.syncNow();
  const marks = { reviewer: 'updated', lint: 'new', tickets: 'new', 'review-pr': 'updated', 'code-review': 'updated', fresh: 'new' };
  assert.deepEqual(marksOf(await mgr.getState()), marks);
  const accept = async (...ids) => {
    await mgr.acceptPaused({ ids: ids.map((id) => `team-test:review/${id}`) });
    return marksOf(await mgr.getState());
  };
  delete marks.reviewer;
  assert.deepEqual(await accept('opencode/agents/reviewer.md'), marks);
  delete marks.lint;
  assert.deepEqual(await accept('opencode/mcp/lint'), marks, 'the other server of the file is still new');
  delete marks['review-pr'];
  assert.deepEqual(await accept('script/commands/review-pr.md'), marks);
  assert.deepEqual(await accept('script/skills/code-review/run.sh'), marks, 'the text of the skill changed too');
  const left = await mgr.getItemChanges({ id: 'team-test:review/skills/code-review' });
  assert.deepEqual(left.files.map((f) => f.path), ['code-review/SKILL.md']);
  assert.deepEqual(countsOf(await mgr.getState(), key), { new: 2, updated: 1, removed: 0 });

  // a skill of which only the script changed
  await mgr.markSeen({ seen: shown(await mgr.getState()) });
  push({ 'review/skills/code-review/run.sh': 'echo 3\n' });
  await mgr.syncNow();
  assert.deepEqual(marksOf(await mgr.getState()), { 'code-review': 'updated' });
  assert.deepEqual(await accept('script/skills/code-review/run.sh'), {});
});

test('a mark that cannot be cleared does not stop an approval', async (t) => {
  const AGENT = 'review/opencode/agents/reviewer.md';
  const agent = (body) => `---\nname: reviewer\nmode: subagent\n---\n${body}\n`;
  const { push, mgr, clone } = await makeManager(t, { [AGENT]: agent('one') });
  asMe(clone);
  push({ [AGENT]: agent('two') });
  await mgr.syncNow();
  t.mock.method(updatesLib, 'acknowledge', async () => { throw new Error('busy'); });
  await mgr.acceptPaused({ ids: [`team-test:${AGENT}`] });
  const state = await mgr.getState();
  assert.deepEqual(marksOf(state), { reviewer: 'updated' });
  assert.equal(state.plugins.flatMap((p) => p.items).find((i) => i.name === 'reviewer').paused, undefined);
});

test('a rule that starts to load is new', async (t) => {
  const { push, mgr, clone } = await makeManager(t, { 'review/rules/later.mdc': ruleText(false, 'x') });
  asMe(clone);
  push({ 'review/rules/later.mdc': ruleText(true, 'x') });
  await mgr.syncNow();
  assert.deepEqual(marksOf(await mgr.getState()), { later: 'new' });
});

test('a clone that moved since its catalog was read gives no marks, and nothing is written', async (t) => {
  const { push, options, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  fs.rmSync(seenFile(mgr, key));
  push({ [SKILL]: skillText('code-review', 'two') });
  git(['fetch', '-q', 'origin'], clone);
  // runs between the read of the catalogs and that of the marks, as a sync of another instance would
  const { discoverLocalItems } = collisions;
  t.after(() => {
    collisions.discoverLocalItems = discoverLocalItems;
  });
  collisions.discoverLocalItems = (input) => {
    git(['reset', '-q', '--hard', 'origin/main'], clone);
    return discoverLocalItems(input);
  };
  assert.equal(countsOf(await inProject(managerLib.createManager(options)).getState(), key), null);
  assert.ok(!fs.existsSync(seenFile(mgr, key)));
});

test('the message of a sync says who did what, and names a script that it paused once', async (t) => {
  const { push, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  assert.deepEqual((await mgr.syncNow()).notices, [], 'nothing came');
  push({ [SKILL]: skillText('code-review', 'two') });
  let { notices } = await mgr.syncNow();
  assert.deepEqual(notices, [{
    repoKey: key, text: 'Team plugins (team-test): Alice updated code-review. Start a new chat to use the changes.',
  }]);
  push({ 'review/scripts/check.sh': 'echo 2\n', [SKILL]: skillText('code-review', 'three') });
  [{ text: notices }] = (await mgr.syncNow()).notices;
  assert.match(notices, /Alice updated code-review\..*1 item is paused until you review it: .*check\.sh/);
  push({ [SKILL]: skillText('code-review', 'four') });
  const [next] = (await mgr.syncNow()).notices;
  assert.doesNotMatch(next.text, /paused/);
  assert.equal((await mgr.getState()).pausedScripts.length, 1);
});

test('Mark all seen clears what was shown, accepts no script, and leaves a repository that moved since', async (t) => {
  const { work, push, changes, options, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  push({ 'review/scripts/check.sh': 'echo 2\n', [SKILL]: skillText('code-review', 'two'), 'review/skills/added/SKILL.md': skillText('added', 'x') });
  await mgr.syncNow();
  const first = await mgr.getState();
  assert.deepEqual(countsOf(first, key), { new: 1, updated: 1, removed: 0 });
  push({ [SKILL]: skillText('code-review', 'three') });
  await mgr.syncNow();
  await mgr.markSeen({ seen: shown(first) });
  assert.deepEqual(countsOf(await mgr.getState(), key), { new: 1, updated: 1, removed: 0 }, 'not seen yet');

  const accepted = contentOf(mgr.paths.acceptedDir);
  assert.ok(accepted.length > 0);
  changes.length = 0;
  const second = inProject(managerLib.createManager(options));
  await mgr.markSeen({ seen: shown(await mgr.getState()) });
  assert.deepEqual(changes, [false], 'the windows are told, without a reload');
  let state = await mgr.getState();
  assert.deepEqual([marksOf(state), countsOf(state, key)], [{}, NOTHING]);
  assert.ok(!Object.values(state.marked).some((s) => s === 'new' || s === 'updated'));
  assert.deepEqual(countsOf(await second.getState(), key), NOTHING, 'seen in another instance too');
  assert.deepEqual(contentOf(mgr.paths.acceptedDir), accepted);
  assert.equal(state.pausedScripts.length, 1);

  git(['rm', '-q', 'review/commands/review-pr.md'], work);
  push({});
  await mgr.syncNow();
  state = await second.getState();
  assert.deepEqual(countsOf(state, key), { ...NOTHING, removed: 1 });
  await second.markSeen({ seen: shown(state) });
  assert.deepEqual(countsOf(await mgr.getState(), key), NOTHING);

  for (const seen of [undefined, [], { [key]: 'main' }, { [key]: 1 }]) {
    await assert.rejects(async () => mgr.markSeen({ seen }), { code: 'validation' });
  }
});

test('a refused update leaves the record and the marks, and the repair is compared with what was seen', async (t) => {
  const { work, push, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  push({ [SKILL]: skillText('code-review', 'two') });
  await mgr.syncNow();
  const record = fs.readFileSync(seenFile(mgr, key), 'utf8');
  writeFile(work, 'review/commands/linked.md', '../scripts/check.sh');
  const oid = git(['hash-object', '-w', 'review/commands/linked.md'], work);
  git(['update-index', '--add', '--cacheinfo', `120000,${oid},review/commands/linked.md`], work);
  writeFile(work, 'review/skills/added/SKILL.md', skillText('added', 'x'));
  git(['add', 'review/skills/added'], work);
  git(['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'a link'], work);
  git(['push', '-q', 'origin', 'main'], work);
  const refused = await mgr.syncNow();
  assert.deepEqual([refused.results[0].kind, refused.notices], ['error', []]);
  assert.deepEqual(marksOf(await mgr.getState()), { 'code-review': 'updated' });
  assert.equal(fs.readFileSync(seenFile(mgr, key), 'utf8'), record);

  git(['rm', '-q', '--cached', 'review/commands/linked.md'], work);
  fs.rmSync(path.join(work, 'review/commands/linked.md'));
  push({});
  await mgr.syncNow();
  assert.deepEqual(marksOf(await mgr.getState()), { added: 'new', 'code-review': 'updated' });
});

test('Remove deletes the record of a repository', async (t) => {
  const { mgr, key } = await makeManager(t);
  await mgr.getState();
  assert.ok(fs.existsSync(seenFile(mgr, key)));
  await mgr.removeRepository({ key });
  assert.ok(!fs.existsSync(seenFile(mgr, key)));
});

test('a local clone marks what a colleague committed, and git only reads there', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  asMe(mine);
  const mgr = base.manager();
  const { key } = await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  assert.deepEqual(countsOf(await mgr.getState(), key), NOTHING, 'the first look');

  base.push({ [SKILL]: skillText('code-review', 'by Alice') });
  git(['pull', '-q', 'origin', 'main'], mine);
  writeFile(mine, 'review/commands/review-pr.md', '---\ndescription: Review\n---\nmine\n');
  commitAs(mine, 'Me', 'me@example.com', 'my change');
  writeFile(mine, 'review/skills/draft/SKILL.md', skillText('draft', 'not committed'));
  const files = contentOf(mine);
  const state = await mgr.getState();
  // base.push commits as the author of the tests, who is not the user of this clone: a colleague
  assert.deepEqual(marksOf(state), { 'code-review': 'updated' });
  assert.deepEqual(contentOf(mine), files);
  assert.deepEqual((await mgr.syncNow()).notices, []);

  git(['add', '-A'], mine);
  git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'mine too'], mine);
  await mgr.markSeen({ seen: shown(state) });
  assert.deepEqual(marksOf(await mgr.getState()), { 'code-review': 'updated' }, 'the clone moved since');
  await mgr.markSeen({ seen: shown(await mgr.getState()) });
  assert.deepEqual(marksOf(await mgr.getState()), {});

  await mgr.removeRepository({ key });
  assert.ok(!fs.existsSync(seenFile(mgr, key)));
});

test('a local folder without its own git, or whose git fails, loads without marks', async (t) => {
  const base = makeBase(t);
  const outer = base.clone('outer');
  const sub = path.join(outer, 'sub');
  fs.cpSync(path.join(outer, 'review'), path.join(sub, 'review'), { recursive: true });
  fs.cpSync(path.join(outer, '.cursor-plugin'), path.join(sub, '.cursor-plugin'), { recursive: true });
  git(['add', '-A'], outer);
  asMe(outer);
  git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'a subfolder'], outer);
  const plain = base.clone('plain', 'plain');
  fs.rmSync(path.join(plain, '.git'), { recursive: true, force: true });
  const broken = base.clone('broken', 'broken');
  fs.rmSync(path.join(broken, '.git'), { recursive: true, force: true });
  fs.writeFileSync(path.join(broken, '.git'), 'gitdir: /nowhere\n');

  for (const folder of [sub, plain, broken]) {
    const mgr = inProject(managerLib.createManager({ ...base.options, configFile: `${folder}.json`, dataDir: `${folder}-data` }));
    const { key } = await mgr.addLocalRepository({ path: folder });
    const [plugin] = (await mgr.getState()).plugins.filter((p) => p.name === 'review');
    await mgr.toggleItem({ id: plugin.id, checked: true });
    const state = await mgr.getState();
    assert.equal(countsOf(state, key), null, folder);
    assert.equal(state.repositories[0].error, '', folder);
    assert.ok(state.plugins.find((p) => p.id === plugin.id).items.some((i) => i.published), folder);
    assert.ok(!fs.existsSync(seenFile(mgr, key)), folder);
    assert.ok(idsOf(mgr).length === 0, 'a local clone is listed by its folder');
  }
});

test('a command-line session loads with no record of what was seen', async (t) => {
  const base = makeBase(t);
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: base.clone() });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  await openProject(t, path.join(base.root, 'project'), base.options);
  assert.ok(base.load().active.skills.length > 0);
  assert.ok(!fs.existsSync(mgr.paths.seenDir));
});

test('the calls of the window reach the manager', async () => {
  const calls = [];
  const call = (method) => (input) => calls.push([method, input]);
  const methods = ['getState', 'markSeen', 'getItemFile', 'getItemChanges'];
  const handlers = rpcLib.createRpcHandlers({
    getManager: () => Object.fromEntries(methods.map((m) => [m, call(m)])), reload: () => {}, getContextInfo: () => ({ projectDir: '/p' }),
  });
  await handlers.getState({ shown: [{ 'item:x': 'new' }] });
  await handlers.markSeen({ seen: { r: 'abc' }, id: 'team:p/x' });
  await handlers.getItemFile({ id: 'team:p/x' });
  await handlers.getItemChanges({ id: 'team:p/x' });
  assert.deepEqual(calls, [
    ['getState', { projectDir: '/p', settings: false, shown: [{ 'item:x': 'new' }] }], ['markSeen', { seen: { r: 'abc' }, id: 'team:p/x' }],
    ['getItemFile', { id: 'team:p/x' }], ['getItemChanges', { id: 'team:p/x' }],
  ]);
  assert.ok(methods.every((m) => rpcLib.RPC_DEFINITION.methods[m]));
});

// A lock that a killed OpenCode left: fresh for ten minutes, whoever its owner was.
const leftLock = (mgr, key) => {
  const file = `${seenFile(mgr, key)}.lock`;
  fs.writeFileSync(file, `999999 ${new Date().toISOString()}`);
  return file;
};

const REVIEW_ID = 'team-test:review/skills/code-review';
const filesOf = ({ files }) => files.map((f) => [f.path, f.status, f.before, f.after]);

test('the changes of a marked item open since the user last looked, and only that item is then seen', async (t) => {
  const NOTES = 'review/skills/code-review/notes.md';
  const { push, mgr, key, clone, work } = await makeManager(t, { [SKILL]: skillText('code-review', 'one'), [NOTES]: 'notes\n' });
  asMe(clone);
  await mgr.getState();
  push({ [SKILL]: skillText('code-review', 'two') });
  await mgr.syncNow();
  await mgr.getState();
  fs.rmSync(path.join(work, NOTES));
  push({
    [SKILL]: skillText('code-review', 'three'),
    'review/skills/code-review/scripts/a.sh': 'echo a\n',
    'review/skills/fresh/SKILL.md': skillText('fresh', 'x'),
    'review/skills/fresh/logo.png': 'a\0b',
  });
  await mgr.syncNow();
  const state = await mgr.getState();
  assert.deepEqual(marksOf(state), { 'code-review': 'updated', fresh: 'new' });

  const changed = await mgr.getItemChanges({ id: REVIEW_ID });
  assert.deepEqual(filesOf(changed), [
    ['code-review/SKILL.md', 'modified', skillText('code-review', 'one'), skillText('code-review', 'three')],
    ['code-review/notes.md', 'deleted', 'notes\n', ''],
    ['code-review/scripts/a.sh', 'added', '', 'echo a\n'],
  ]);
  assert.match(changed.title, /^team-test \/ review: code-review$/);
  assert.match(changed.about, /^Changes since you last looked, last by Alice, .*: change$/);
  assert.deepEqual([changed.note, changed.seen], ['', shown(state)]);
  assert.deepEqual(marksOf(await mgr.getState()), { 'code-review': 'updated', fresh: 'new' }, 'asking marks nothing as seen');

  const added = await mgr.getItemChanges({ id: 'team-test:review/skills/fresh' });
  assert.deepEqual(filesOf(added).map(([file, status]) => [file, status]), [['fresh/SKILL.md', 'added'], ['fresh/logo.png', 'added']]);
  assert.match(added.files[1].after, /^\(not text: 3 bytes, [0-9a-f]{8}\)\n$/);

  await mgr.markSeen({ seen: changed.seen, id: REVIEW_ID });
  assert.deepEqual(marksOf(await mgr.getState()), { fresh: 'new' });
  assert.deepEqual(countsOf(await mgr.getState(), key), { ...NOTHING, new: 1 });

  // no mark any more: what the last commit changed
  const last = await mgr.getItemChanges({ id: REVIEW_ID });
  assert.equal(last.seen, null);
  assert.match(last.about, /^Last change, by Alice, /);
  assert.deepEqual(filesOf(last)[0], ['code-review/SKILL.md', 'modified', skillText('code-review', 'two'), skillText('code-review', 'three')]);

  // an update that came after what was on screen keeps its mark
  push({ 'review/skills/fresh/SKILL.md': skillText('fresh', 'y') });
  await mgr.syncNow();
  await mgr.markSeen({ seen: added.seen, id: 'team-test:review/skills/fresh' });
  assert.deepEqual(marksOf(await mgr.getState()), { fresh: 'new' });
  await assert.rejects(async () => mgr.markSeen({ seen: added.seen, id: 3 }), { code: 'validation' });
});

test('the file of any item opens, also of one that OpenCode does not load, and a gone item says so', async (t) => {
  const { mgr, clone } = await makeManager(t, { 'review/commands/big.md': `---\ndescription: b\n---\n${'x'.repeat(1024 * 1024)}` });
  const state = await mgr.getState();
  const [review] = state.plugins.filter((p) => p.name === 'review');
  const agent = review.unsupported.find((i) => i.kind === 'agent');
  assert.deepEqual([agent.openable, review.items.every((i) => i.openable)], [true, true]);
  const file = await mgr.getItemFile({ id: REVIEW_ID });
  assert.deepEqual([file.title, file.about], ['team-test / review: code-review', SKILL]);
  assert.equal(file.text, fs.readFileSync(path.join(clone, SKILL), 'utf8'));
  assert.match((await mgr.getItemFile({ id: agent.id })).text, /reviewer/);
  const big = review.items.find((i) => i.name === 'big');
  assert.match((await mgr.getItemFile({ id: big.id })).text, /^\(too long to show here: \d+ bytes, /);
  for (const id of ['team-test:review/skills/gone', undefined, '../../etc/passwd']) {
    await assert.rejects(async () => mgr.getItemFile({ id }), { code: 'not_found' });
    await assert.rejects(async () => mgr.getItemChanges({ id }), { code: 'not_found' });
  }
});

test('a version that git has lost is said, and a change of permissions too', async (t) => {
  const { mgr, clone, key, work, options } = await makeManager(t);
  asMe(clone);
  await mgr.getState();
  git(['update-index', '--chmod=+x', 'review/commands/review-pr.md'], work);
  git(['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'mode'], work);
  git(['push', '-q', 'origin', 'main'], work);
  await mgr.syncNow();
  const { items } = (await mgr.getState()).plugins.find((p) => p.name === 'review');
  const command = items.find((i) => i.name === 'review-pr');
  assert.equal(command.last.subject, 'mode');
  assert.equal((await mgr.getItemChanges({ id: command.id })).note, 'review-pr.md: only its permissions changed.');
  const record = JSON.parse(fs.readFileSync(seenFile(mgr, key), 'utf8'));
  const entry = record.items[command.id.slice(command.id.indexOf(':') + 1)];
  Object.assign(entry, { oid: 'b'.repeat(40), commit: 'c'.repeat(40) });
  fs.writeFileSync(seenFile(mgr, key), JSON.stringify(record));
  const lost = await inProject(managerLib.createManager(options)).getItemChanges({ id: command.id });
  assert.equal(lost.note, "review-pr.md: the version before can't be read.");
});

test('the changes that a colleague made in a local clone open too, as committed', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  asMe(mine);
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.getState();
  base.push({ [SKILL]: skillText('code-review', 'by Alice') });
  git(['pull', '-q', 'origin', 'main'], mine);
  writeFile(mine, SKILL, skillText('code-review', 'not committed'));
  const before = contentOf(mine);
  const { files } = await mgr.getItemChanges({ id: REVIEW_ID });
  assert.deepEqual(files.map((f) => [f.path, f.after]), [['code-review/SKILL.md', skillText('code-review', 'by Alice')]]);
  assert.equal((await mgr.getItemFile({ id: REVIEW_ID })).text, skillText('code-review', 'not committed'));
  assert.deepEqual(contentOf(mine), before);
});

test('a lock left behind neither delays the page nor hides the marks', async (t) => {
  const { work, push, options, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  push({ [SKILL]: skillText('code-review', 'two') });
  // of the user, so there is something to record
  writeFile(work, 'review/commands/review-pr.md', '---\ndescription: Review\n---\nmine\n');
  commitAs(work, 'Me', 'me@example.com', 'my change');
  git(['fetch', '-q', 'origin'], work);
  git(['push', '-q', 'origin', 'main'], work);
  git(['pull', '-q', 'origin', 'main'], clone);
  const file = leftLock(mgr, key);
  const fresh = inProject(managerLib.createManager(options)); // the OpenCode started afterwards
  const start = Date.now();
  const state = await fresh.getState();
  assert.ok(Date.now() - start < 3000, 'the full wait is 5 s');
  assert.deepEqual(marksOf(state), { 'code-review': 'updated' });
  fs.rmSync(file);
  await fresh.markSeen({ seen: shown(state) });
  assert.deepEqual(marksOf(await fresh.getState()), {});
});

test('marks that cannot be read now stay as they were', async (t) => {
  const { push, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  push({ [SKILL]: skillText('code-review', 'two') });
  await mgr.syncNow();
  const before = await mgr.getState();
  const { readSummary } = updatesLib;
  t.after(() => {
    updatesLib.readSummary = readSummary;
  });
  updatesLib.readSummary = async () => {
    throw new Error('not now');
  };
  const state = await mgr.getState({ shown: [before.marked] });
  assert.deepEqual([marksOf(state), countsOf(state, key)], [{ 'code-review': 'updated' }, { ...NOTHING, updated: 1 }]);
  assert.deepEqual(state.open, {}, 'nothing is new to the window');

  // nor does it stop a sync, which has no message then
  push({ [SKILL]: skillText('code-review', 'three') });
  assert.equal((await mgr.syncNow()).results[0].kind, 'updated');
});

test('a new clone is compared with nothing, even when what is there cannot be recorded', async (t) => {
  const { push, mgr, key, clone } = await makeManager(t);
  await mgr.getState();
  push({ [SKILL]: skillText('code-review', 'two') });
  fs.rmSync(clone, { recursive: true, force: true });
  const { readSummary } = updatesLib;
  t.after(() => {
    updatesLib.readSummary = readSummary;
  });
  updatesLib.readSummary = async () => {
    throw new Error('not now');
  };
  await mgr.syncNow();
  updatesLib.readSummary = readSummary;
  asMe(clone);
  assert.deepEqual(countsOf(await mgr.getState(), key), NOTHING);
});

test('an edit that is not committed marks nothing in a local clone, once a rule or a skill loads by it', async (t) => {
  const base = makeBase(t);
  base.push({ 'review/rules/later.mdc': ruleText(false, 'x'), 'review/skills/broken/SKILL.md': 'no frontmatter\n' });
  const mine = base.clone();
  git(['pull', '-q', 'origin', 'main'], mine);
  asMe(mine);
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.getState();
  writeFile(mine, 'review/rules/later.mdc', ruleText(true, 'x'));
  writeFile(mine, 'review/skills/broken/SKILL.md', skillText('broken', 'repaired'));
  assert.deepEqual(marksOf(await mgr.getState()), {});
  commitAs(mine, 'Bob', 'bob@example.com', 'pulled from Bob');
  assert.equal(marksOf(await mgr.getState()).later, 'new');
});

test('git runs no program and downloads nothing in a local clone', async (t) => {
  const base = makeBase(t);
  const remote = base.remote();
  git(['config', 'uploadpack.allowFilter', 'true'], remote);
  base.push({ [SKILL]: skillText('code-review', 'two') });
  const partial = path.join(base.root, 'partial');
  git(['clone', '-q', '--filter=tree:0', `file://${remote.startsWith('/') ? '' : '/'}${remote}`, partial], base.root);

  const signed = base.clone('signed');
  const tree = git(['rev-parse', 'HEAD^{tree}'], signed);
  const parent = git(['rev-parse', 'HEAD'], signed);
  const by = 'Alice <alice@example.com> 1700000000 +0000';
  const file = path.join(base.root, 'commit');
  fs.writeFileSync(file, `tree ${tree}\nparent ${parent}\nauthor ${by}\ncommitter ${by}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nsigned\n`);
  git(['reset', '-q', '--hard', git(['hash-object', '-t', 'commit', '-w', file], signed)], signed);
  const ran = path.join(base.root, 'ran');
  const program = path.join(base.root, 'gpg.sh');
  fs.writeFileSync(program, `#!/bin/sh\necho ran > '${ran.split(path.sep).join('/')}'\nexit 1\n`, { mode: 0o755 });
  git(['config', 'log.showSignature', 'true'], signed);
  git(['config', 'gpg.program', program.split(path.sep).join('/')], signed);

  const version = sync.gitVersionOf(git(['version'], base.root));
  const canRefuse = version[0] > 2 || version[1] >= 45; // an older git doesn't know GIT_NO_LAZY_FETCH
  for (const folder of canRefuse ? [partial, signed] : [signed]) {
    const mgr = inProject(managerLib.createManager({ ...base.options, configFile: `${folder}.json`, dataDir: `${folder}-data` }));
    const { key } = await mgr.addLocalRepository({ path: folder });
    const before = contentOf(folder);
    const state = await mgr.getState();
    assert.deepEqual(contentOf(folder), before, folder);
    assert.deepEqual(countsOf(state, key), folder === signed ? NOTHING : null, 'no marks without the history');
  }
  assert.ok(!fs.existsSync(ran));
});

test('a repository added again starts over, and an empty .git folder in a larger repository has no marks', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  asMe(mine);
  const mgr = base.manager();
  const { key } = await mgr.addLocalRepository({ path: mine });
  await mgr.getState();
  const record = fs.readFileSync(seenFile(mgr, key));
  await mgr.removeRepository({ key });
  fs.writeFileSync(seenFile(mgr, key), record); // by a window that was reading it
  base.push({ [SKILL]: skillText('code-review', 'two') });
  git(['pull', '-q', 'origin', 'main'], mine);
  await mgr.addLocalRepository({ path: mine });
  assert.deepEqual(countsOf(await mgr.getState(), key), NOTHING);

  const sub = path.join(mine, 'sub');
  fs.cpSync(path.join(mine, 'review'), path.join(sub, 'review'), { recursive: true });
  fs.mkdirSync(path.join(sub, '.git'));
  const inner = await mgr.addLocalRepository({ path: sub });
  assert.equal(countsOf(await mgr.getState(), inner.key), null);
});

test('during a sync, the marks read last stay', async (t) => {
  const { push, mgr, key, clone } = await makeManager(t);
  asMe(clone);
  push({ [SKILL]: skillText('code-review', 'two') });
  await mgr.syncNow();
  await mgr.getState();
  push({ 'review/commands/review-pr.md': '---\ndescription: Review\n---\nchanged\n' });
  const { syncManaged } = sync;
  t.after(() => {
    sync.syncManaged = syncManaged;
  });
  let during = null;
  sync.syncManaged = async (...args) => {
    const result = await syncManaged(...args);
    during = await mgr.getState();
    return result;
  };
  await mgr.syncNow();
  assert.deepEqual(marksOf(during), { 'code-review': 'updated' });
  assert.equal(countsOf(await mgr.getState(), key).updated, 2);
});
