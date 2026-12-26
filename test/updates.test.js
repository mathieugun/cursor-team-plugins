'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const updates = require('../lib/updates');
const { makeGit } = require('../lib/git');
const { tmpDir, rmDir, writeFile, git, commitAll } = require('./helpers');

const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];

// A repository with one skill, whose user is me@example.com, and readSummary on it.
function summaryRepo(t) {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.name', 'Me'], dir);
  git(['config', 'user.email', 'me@example.com'], dir);
  const commit = (rel, text, who) => {
    writeFile(dir, rel, text);
    git(['add', '-A'], dir);
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', rel, `--author=${who} <${who}@example.com>`], dir);
  };
  commit('a/skills/one/SKILL.md', 'one', 'them');
  const run = makeGit();
  const seenFile = path.join(dir, '..', `${path.basename(dir)}-seen.json`);
  t.after(() => fs.rmSync(seenFile, { force: true }));
  const children = [{ id: 'a/skills/one', kind: 'skill', name: 'one', file: path.join(dir, 'a/skills/one/SKILL.md') }];
  const plugins = [{ name: 'a', dir: path.join(dir, 'a'), children }];
  return { dir, run, seenFile, commit, read: (more) => updates.readSummary({ run, repoDir: dir, seenFile, plugins, ...more }) };
}

test('parseLsTree reads files and trees', () => {
  const text = [
    '040000 tree 7b6c0000000000000000000000000000000000aa\treview/skills/code-review',
    '100644 blob 1111111111111111111111111111111111111111\treview/skills/code-review/SKILL.md',
    '100644 blob 2222222222222222222222222222222222222222\treview/rules/é x.mdc',
    '',
  ].join('\0');
  const map = updates.parseLsTree(text);
  assert.equal(map.size, 3);
  assert.equal(map.get('review/skills/code-review'), '7b6c0000000000000000000000000000000000aa');
  assert.equal(map.get('review/skills/code-review/SKILL.md'), '1'.repeat(40));
  assert.equal(map.get('review/rules/é x.mdc'), '2'.repeat(40));
  assert.equal(updates.parseLsTree('').size, 0);
});

test('parseLog reads commits newest first', () => {
  const field = (h, name, email, date, subject, files) =>
    `\x01${h}\0${name}\0${email}\0${date}\0${subject}\0${files.length ? `\n${files.join('\0')}\0` : ''}`;
  const text =
    field('a'.repeat(40), 'Alice', 'Alice@Example.COM', '2026-11-26T10:00:00+01:00', 'two lines', [
      'review/skills/code-review/SKILL.md',
      'review/rules/é x.mdc',
    ]) +
    field('b'.repeat(40), 'Bob', 'bob@example.com', '2026-11-25T10:00:00+01:00', 'merge', []) +
    field('c'.repeat(40), 'Test', 'test@example.com', '2026-11-24T10:00:00+01:00', 'one', ['a.md']);
  const commits = updates.parseLog(text);
  assert.equal(commits.length, 3);
  assert.deepEqual(
    commits.map((c) => c.hash),
    ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)],
  );
  assert.equal(commits[0].author, 'Alice');
  assert.equal(commits[0].email, 'alice@example.com');
  assert.equal(commits[0].date, '2026-11-26T10:00:00+01:00');
  assert.equal(commits[0].subject, 'two lines');
  assert.deepEqual(commits[0].files, ['review/skills/code-review/SKILL.md', 'review/rules/é x.mdc']);
  assert.deepEqual(commits[1].files, []);
  assert.deepEqual(commits[2].files, ['a.md']);
  assert.deepEqual(updates.parseLog(''), []);
});

test('parseIdent', () => {
  assert.equal(updates.parseIdent('Agent <A@X.org> 1795716034 +0100'), 'a@x.org');
  assert.equal(updates.parseIdent(''), '');
  assert.equal(updates.parseIdent('no email'), '');
});

test('itemPath', () => {
  const repo = path.join(path.sep, 'r', 'repo');
  const skill = { kind: 'skill', file: path.join(repo, 'review', 'skills', 'code-review', 'SKILL.md') };
  const rule = { kind: 'rule', file: path.join(repo, 'review', 'rules', 'style.mdc') };
  const mcp = { kind: 'mcp', file: path.join(repo, 'review', 'mcp.json') };
  assert.equal(updates.itemPath(skill, repo), 'review/skills/code-review');
  assert.equal(updates.itemPath(rule, repo), 'review/rules/style.mdc');
  assert.equal(updates.itemPath(mcp, repo), 'review/mcp.json');
  assert.equal(updates.pluginPath({ dir: path.join(repo, 'review') }, repo), 'review');
});

test('serverEntry and serverText', () => {
  const table = JSON.stringify({ mcpServers: { lint: { command: 'lint', args: ['-x'] }, tickets: { url: 'http://t' } } });
  const top = JSON.stringify({ $schema: 'x', lint: { command: 'lint' }, author: { name: 'a' } });
  assert.deepEqual(updates.serverEntry(table, 'lint'), { command: 'lint', args: ['-x'] });
  assert.deepEqual(updates.serverEntry(`﻿${table}`, 'tickets'), { url: 'http://t' });
  assert.deepEqual(updates.serverEntry(top, 'lint'), { command: 'lint' });
  assert.equal(updates.serverEntry(top, 'author'), undefined);
  assert.equal(updates.serverEntry(table, 'nope'), undefined);
  assert.equal(updates.serverEntry('{ not json', 'lint'), undefined);
  assert.deepEqual(updates.serverEntry('{ // c\n "mcpServers": {"lint": {"command": "x"},},\n}', 'lint'), { command: 'x' });
  assert.equal(updates.serverEntry(undefined, 'lint'), undefined);
  assert.equal(updates.serverText(table, 'tickets'), '{\n  "tickets": {\n    "url": "http://t"\n  }\n}\n');
  assert.equal(updates.serverText(table, 'nope'), '');
  assert.equal(updates.serverText('{ not json', 'lint'), '');
});

test('fingerprints', () => {
  const items = [
    { id: 'p/skills/a', kind: 'skill', name: 'a', path: 'p/skills/a' },
    { id: 'p/skills/gone', kind: 'skill', name: 'gone', path: 'p/skills/gone' },
    { id: 'p/rules/r.mdc', kind: 'rule', name: 'r', path: 'p/rules/r.mdc' },
    { id: 'p/mcp/lint', kind: 'mcp', name: 'lint', path: 'p/mcp.json' },
    { id: 'p/mcp/tickets', kind: 'mcp', name: 'tickets', path: 'p/mcp.json' },
    { id: 'p/mcp/other', kind: 'mcp', name: 'other', path: 'p/missing.json' },
  ];
  const tree = new Map([
    ['p/skills/a', 'aaa'],
    ['p/rules/r.mdc', 'rrr'],
  ]);
  const mcp = (lintCommand) =>
    new Map([['p/mcp.json', JSON.stringify({ mcpServers: { lint: { command: lintCommand }, tickets: { url: 'u' } } })]]);
  const one = updates.fingerprints(items, tree, mcp('lint'));
  assert.equal(one.get('p/skills/a'), 'aaa');
  assert.equal(one.get('p/rules/r.mdc'), 'rrr');
  assert.ok(!one.has('p/skills/gone'));
  assert.ok(!one.has('p/mcp/other'));
  assert.match(one.get('p/mcp/lint'), /^mcp:[0-9a-f]{40}$/);
  const two = updates.fingerprints(items, tree, mcp('lint2'));
  assert.notEqual(two.get('p/mcp/lint'), one.get('p/mcp/lint'));
  assert.equal(two.get('p/mcp/tickets'), one.get('p/mcp/tickets'));
});

test('lastChanges', () => {
  const commit = (hash, ...files) => ({ hash, author: 'x', email: 'x@x', date: '', subject: '', files });
  const commits = [
    commit('new', 'review/skills/code-review-2/SKILL.md', 'review/rules/style.mdc'),
    commit('mid', 'review/skills/code-review/SKILL.md'),
    commit('old', 'review/skills/code-review/SKILL.md', 'docs/a.md'),
  ];
  const paths = new Map([
    ['review/skills/code-review', 'review/skills/code-review'],
    ['review', 'review'],
    ['rule', 'review/rules/style.mdc'],
    ['unknown', 'nope/x'],
  ]);
  const last = updates.lastChanges(paths, commits);
  assert.equal(last.get('review/skills/code-review').hash, 'mid');
  assert.equal(last.get('review').hash, 'new');
  assert.equal(last.get('rule').hash, 'new');
  assert.ok(!last.has('unknown'));
  assert.equal(updates.lastChanges(new Map(), commits).size, 0);
});

const item = (id, kind = 'skill') => {
  const parts = id.split('/');
  return { id, kind, name: parts[parts.length - 1], path: id };
};
const commitBy = (hash, email, author = 'Someone') => ({ hash, author, email, date: '2026-11-26T10:00:00+01:00', subject: `s ${hash}`, files: [] });
const rec = (oid, extra = {}) => ({ oid, commit: 'old', path: 'x', kind: 'skill', name: 'x', ...extra });

test('computeMarks: a repository never seen is a baseline', () => {
  const items = [item('p/skills/a'), item('p/skills/b'), item('p/skills/c')];
  const fps = new Map([
    ['p/skills/a', '1'],
    ['p/skills/b', '2'],
  ]);
  const r = updates.computeMarks({ items, fps, record: null, last: new Map(), self: '', head: 'H', renamed: {} });
  assert.equal(r.marks.size, 0);
  assert.deepEqual(r.removed, []);
  assert.equal(r.changed, true);
  assert.deepEqual(Object.keys(r.record.items), ['p/skills/a', 'p/skills/b']);
  assert.deepEqual(r.record.items['p/skills/a'], { oid: '1', commit: 'H', path: 'p/skills/a', kind: 'skill', name: 'a' });
});

test('computeMarks: unchanged, updated, new', () => {
  const items = [item('p/skills/a'), item('p/skills/b'), item('p/skills/c')];
  const record = { version: 1, items: { 'p/skills/a': rec('1'), 'p/skills/b': rec('2') } };
  const same = updates.computeMarks({
    items: items.slice(0, 2),
    fps: new Map([
      ['p/skills/a', '1'],
      ['p/skills/b', '2'],
    ]),
    record,
    last: new Map(),
    self: 'me@x.org',
    head: 'H',
    renamed: {},
  });
  assert.equal(same.marks.size, 0);
  assert.equal(same.changed, false);

  const last = new Map([
    ['p/skills/b', commitBy('c1', 'alice@example.com', 'Alice')],
    ['p/skills/c', commitBy('c2', 'alice@example.com', 'Alice')],
  ]);
  const r = updates.computeMarks({
    items,
    fps: new Map([
      ['p/skills/a', '1'],
      ['p/skills/b', '22'],
      ['p/skills/c', '3'],
    ]),
    record,
    last,
    self: 'me@x.org',
    head: 'H',
    renamed: {},
  });
  assert.deepEqual([...r.marks], [
    ['p/skills/b', 'updated'],
    ['p/skills/c', 'new'],
  ]);
  assert.equal(r.changed, false);
  assert.equal(r.record.items['p/skills/b'].oid, '2');
});

test('computeMarks: the user\'s own changes are recorded, not marked', () => {
  const items = [item('p/skills/a')];
  const record = { version: 1, items: { 'p/skills/a': rec('1') } };
  const last = new Map([['p/skills/a', commitBy('c1', 'me@x.org', 'Me')]]);
  const args = { items, fps: new Map([['p/skills/a', '2']]), record, last, head: 'H', renamed: {} };
  const own = updates.computeMarks({ ...args, self: 'me@x.org' });
  assert.equal(own.marks.size, 0);
  assert.equal(own.changed, true);
  assert.equal(own.record.items['p/skills/a'].oid, '2');
  assert.equal(own.record.items['p/skills/a'].commit, 'H');
  const unknown = updates.computeMarks({ ...args, self: '' });
  assert.deepEqual([...unknown.marks], [['p/skills/a', 'updated']]);
  assert.equal(unknown.changed, false);
});

test('computeMarks: removed items', () => {
  const record = {
    version: 1,
    items: {
      'p/skills/a': rec('1'),
      'p/skills/gone': rec('2', { path: 'p/skills/gone', name: 'gone', commit: 'c0' }),
      'p/skills/mine': rec('3', { path: 'p/skills/mine', name: 'mine' }),
    },
  };
  const last = new Map([
    ['p/skills/gone', commitBy('c1', 'alice@example.com', 'Alice')],
    ['p/skills/mine', commitBy('c2', 'me@x.org', 'Me')],
  ]);
  const evidence = { tree: new Map([['p/skills/a/SKILL.md', '1']]) };
  const r = updates.computeMarks({
    items: [item('p/skills/a')],
    fps: new Map([['p/skills/a', '1']]),
    record,
    last,
    self: 'me@x.org',
    head: 'H',
    git: evidence,
    renamed: {},
  });
  assert.deepEqual(r.removed, [{ id: 'p/skills/gone', path: 'p/skills/gone', kind: 'skill', name: 'gone', commit: 'c0' }]);
  assert.equal(r.changed, true);
  assert.deepEqual(Object.keys(r.record.items), ['p/skills/a', 'p/skills/gone']);
  const noSelf = updates.computeMarks({
    items: [item('p/skills/a')],
    fps: new Map([['p/skills/a', '1']]),
    record,
    last,
    self: '',
    head: 'H',
    git: evidence,
    renamed: {},
  });
  assert.deepEqual(noSelf.removed.map((x) => x.id), ['p/skills/gone', 'p/skills/mine']);
});

test('computeMarks: a rename moves the record', () => {
  const record = { version: 1, items: { 'review/skills/old': rec('1', { path: 'review/skills/old', name: 'old' }) } };
  const renamed = { 'review/skills/old': 'review/skills/new' };
  const evidence = { tree: new Map([['review/skills/new/SKILL.md', 'doc']]) };
  const base = { items: [item('review/skills/new')], record, last: new Map(), self: '', head: 'H', git: evidence, renamed };
  const changedContent = updates.computeMarks({ ...base, fps: new Map([['review/skills/new', '2']]) });
  assert.deepEqual([...changedContent.marks], [['review/skills/new', 'updated']]);
  assert.deepEqual(changedContent.removed, []);
  assert.equal(changedContent.changed, true);
  assert.deepEqual(Object.keys(changedContent.record.items), ['review/skills/new']);
  assert.deepEqual(changedContent.record.items['review/skills/new'], {
    oid: '1',
    commit: 'old',
    path: 'review/skills/new',
    kind: 'skill',
    name: 'new',
    seenPath: 'review/skills/old',
    seenName: 'old',
  });
  const missingAfterRename = updates.computeMarks({ ...base, items: [], fps: new Map(), record: changedContent.record });
  assert.deepEqual(missingAfterRename.removed, []);
  assert.deepEqual(missingAfterRename.record, changedContent.record);
  const removedAfterRename = updates.computeMarks({ ...base, items: [], fps: new Map(), record: changedContent.record, git: { tree: new Map() } });
  assert.equal(removedAfterRename.removed[0].path, 'review/skills/new');
  assert.equal(removedAfterRename.record.items['review/skills/new'].seenPath, 'review/skills/old');
  const sameContent = updates.computeMarks({ ...base, fps: new Map([['review/skills/new', '1']]) });
  assert.equal(sameContent.marks.size, 0);
  assert.equal(sameContent.changed, true);
  assert.equal(sameContent.record.items['review/skills/new'].oid, '1');
  assert.equal(sameContent.record.items['review/skills/new'].path, 'review/skills/new');
  // without the record of the rename the old item is removed and the new one is new
  const unrecorded = updates.computeMarks({ ...base, renamed: {}, fps: new Map([['review/skills/new', '1']]) });
  assert.deepEqual([...unrecorded.marks], [['review/skills/new', 'new']]);
  assert.deepEqual(unrecorded.removed.map((x) => x.id), ['review/skills/old']);

  evidence.tree.set('review/skills/old/SKILL.md', 'doc');
  const stillAtHead = updates.computeMarks({ ...base, fps: new Map([['review/skills/new', '2']]) });
  assert.deepEqual(stillAtHead.record, record);
  assert.deepEqual(stillAtHead.removed, []);

  // the per-file sightings of the skill travel with the rename when its content changed
  const files = { 'checklist.md': { oid: 'a'.repeat(40), mode: '100644', tree: 'b'.repeat(40) } };
  const withFiles = { version: 1, items: { 'review/skills/old': rec('1', { path: 'review/skills/old', name: 'old', files }) } };
  const carried = updates.computeMarks({ ...base, record: withFiles, fps: new Map([['review/skills/new', '2']]), git: { tree: new Map([['review/skills/new/SKILL.md', 'doc']]) } });
  assert.deepEqual(carried.record.items['review/skills/new'], {
    oid: '1',
    commit: 'old',
    path: 'review/skills/new',
    kind: 'skill',
    name: 'new',
    seenPath: 'review/skills/old',
    seenName: 'old',
    files,
  });
  // a rename back to the recorded tree keeps them too: the file pass decides whether they still match
  const sameWithFiles = updates.computeMarks({ ...base, record: withFiles, fps: new Map([['review/skills/new', '1']]), git: { tree: new Map([['review/skills/new/SKILL.md', 'doc']]) } });
  assert.deepEqual(sameWithFiles.record.items['review/skills/new'].files, files);
  assert.deepEqual([...sameWithFiles.marks], [['review/skills/new', 'updated']]);
});

test('computeMarks: a skill back at its recorded tree is checked again while it holds files seen one by one', () => {
  const files = { 'checklist.md': { oid: 'a'.repeat(40), mode: '100644', tree: 'b'.repeat(40) } };
  const marks = (entry, self = '', last = new Map()) =>
    updates.computeMarks({
      items: [item('p/skills/a')],
      fps: new Map([['p/skills/a', '1']]),
      record: { version: 1, items: { 'p/skills/a': entry } },
      last,
      self,
      head: 'H',
      renamed: {},
    });
  const reverted = marks(rec('1', { files }));
  assert.deepEqual([...reverted.marks], [['p/skills/a', 'updated']]);
  assert.equal(reverted.changed, false);
  assert.equal(marks(rec('1')).marks.size, 0);
  assert.equal(marks(rec('1', { files: { 'checklist.md': { oid: 'x', mode: '100644', tree: 'y' } } })).marks.size, 0);
  // only a non-root skill is split in files: overrides on a rule or a root skill are ignored
  const other = (it) =>
    updates.computeMarks({
      items: [it],
      fps: new Map([[it.id, '1']]),
      record: { version: 1, items: { [it.id]: rec('1', { kind: it.kind, files }) } },
      last: new Map(),
      self: '',
      head: 'H',
      renamed: {},
    });
  assert.equal(other(item('p/rules/r.mdc', 'rule')).marks.size, 0);
  assert.equal(other({ ...item('p/SKILL.md'), root: true }).marks.size, 0);
  // the user's own last change records the whole skill, as for any change
  const own = marks(rec('1', { files }), 'me@x.org', new Map([['p/skills/a', commitBy('c1', 'me@x.org')]]));
  assert.equal(own.marks.size, 0);
  assert.equal('files' in own.record.items['p/skills/a'], false);
});

test('computeMarks: an item that is not committed is left alone', () => {
  const record = { version: 1, items: { 'p/skills/a': rec('1') } };
  const r = updates.computeMarks({
    items: [item('p/skills/a'), item('p/skills/draft')],
    fps: new Map(),
    record,
    last: new Map(),
    self: '',
    head: 'H',
    renamed: {},
  });
  assert.equal(r.marks.size, 0);
  assert.deepEqual(r.removed, []);
  assert.equal(r.changed, false);
  assert.deepEqual(r.record, record);
});

test('computeMarks preserves locally missing items and reports committed removals', () => {
  const skill = 'p/skills/a';
  const rule = 'p/rules/r.mdc';
  const record = {
    version: 1,
    items: {
      [skill]: rec('1', { path: skill }),
      'p/rules/r': rec('2', { path: rule, kind: 'rule', name: 'r' }),
      'p/mcp/local': rec('3', { path: 'p/.mcp.json', kind: 'mcp', name: 'local' }),
      'p/mcp/gone': rec('4', { path: 'p/.mcp.json', kind: 'mcp', name: 'gone' }),
    },
  };
  const tree = new Map([[skill, '1'], [`${skill}/SKILL.md`, 'doc'], [`${skill}/asset.txt`, 'asset'], [rule, '2'], ['p/mcp.json', 'mcp']]);
  const mcpTexts = new Map([['p/mcp.json', '{"mcpServers":{"local":{"command":"a"}}}']]);
  const args = { items: [], fps: new Map(), record, last: new Map(), self: '', head: 'H', git: { tree, mcpTexts } };
  const local = updates.computeMarks(args);
  assert.deepEqual(local.removed.map(({ id }) => id), ['p/mcp/gone']);
  assert.deepEqual(local.record, record);

  tree.delete(`${skill}/SKILL.md`);
  const committed = updates.computeMarks(args);
  assert.deepEqual(committed.removed.map(({ id }) => id), [skill, 'p/mcp/gone']);
  assert.deepEqual(committed.record, record);
});

test('computeMarks preserves records when a committed path or MCP file cannot be resolved', () => {
  const record = {
    version: 1,
    items: {
      'p/skills/link': rec('1', { path: 'p/skills/link' }),
      'p/rules/r': rec('2', { path: 'p/rules/r.mdc', kind: 'rule', name: 'r' }),
      'linked/mcp/lint': rec('3', { path: 'linked/mcp.json', kind: 'mcp', name: 'lint' }),
      'p/mcp/lint': rec('4', { path: 'p/mcp.json', kind: 'mcp', name: 'lint' }),
    },
  };
  const modes = new Map([['p/skills/link', '120000'], ['p/rules', '120000'], ['linked', '160000']]);
  const tree = new Map([...modes, ['p/mcp.json', '4']]);
  const result = updates.computeMarks({ record, items: [], fps: new Map(), last: new Map(), head: 'H', git: { tree, modes } });
  assert.deepEqual(result.record, record);
  assert.deepEqual(result.removed, []);
});

test('markSeen', () => {
  const record = { version: 1, items: { a: rec('1'), b: rec('2') } };
  const copy = JSON.stringify(record);
  const entry = { oid: '9', commit: 'H', path: 'a', kind: 'skill', name: 'a' };
  assert.deepEqual(updates.markSeen(record, 'a', entry).items.a, entry);
  assert.deepEqual(Object.keys(updates.markSeen(record, 'c', entry).items), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(updates.markSeen(record, 'a', null).items), ['b']);
  assert.equal(JSON.stringify(record), copy);
});

test('the seen record is written only when it changes', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'seen', 'k.json');
  assert.equal(updates.readSeen(file), null);
  const record = { version: 1, items: { a: rec('1') } };
  assert.equal(updates.writeSeen(file, record), true);
  assert.deepEqual(updates.readSeen(file), record);
  assert.equal(updates.writeSeen(file, record), false);
  assert.equal(updates.writeSeen(file, { version: 1, items: {} }), true);
  assert.ok(!fs.existsSync(`${file}.tmp`));
  fs.writeFileSync(file, '{ not json');
  assert.equal(updates.readSeen(file), null);
  fs.writeFileSync(file, JSON.stringify({ version: 2, items: {} }));
  assert.equal(updates.readSeen(file), null);
  fs.writeFileSync(file, '[]');
  assert.equal(updates.readSeen(file), null);
});

test('overlapping transactions read fresh seen marks under the lock', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'seen', 'k.json');
  const alice = rec('1');
  const bob = rec('2');
  const { promise: acquired, resolve: signalAcquired } = Promise.withResolvers();
  const { promise: release, resolve: finishFirst } = Promise.withResolvers();
  const first = updates.updateSeen(file, async (latest) => {
    signalAcquired();
    await release;
    return updates.markSeen(latest, 'alice', alice);
  });
  await acquired;
  const second = updates.updateSeen(file, (latest) => updates.markSeen(latest, 'bob', bob));
  finishFirst();
  await Promise.all([first, second]);
  assert.deepEqual(updates.readSeen(file), { version: 1, items: { alice, bob } });
});

test('an acknowledgment keeps newer same-item marks and merges other displayed entries', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'seen', 'k.json');
  const earlier = rec('1');
  const shown = rec('2');
  const newer = rec('3', { commit: 'newer' });
  const record = { version: 1, items: { a: newer, b: newer, untouched: earlier } };
  updates.writeSeen(file, record);
  await updates.updateSeen(file, (latest) => updates.mergeSeen(latest, [
    { id: 'a', previous: earlier, entry: shown },
    { id: 'b', previous: earlier, entry: null },
    { id: 'c', previous: undefined, entry: shown },
  ]));
  assert.deepEqual(updates.readSeen(file), { version: 1, items: { ...record.items, c: shown } });
});

test('a failed seen write preserves the previous record for a retry', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'k.json');
  const previous = { version: 1, items: { a: rec('1') } };
  const next = { version: 1, items: { a: rec('2') } };
  updates.writeSeen(file, previous);
  const renameMock = t.mock.method(fs, 'renameSync', () => { throw new Error('publish failed'); });
  try {
    await assert.rejects(updates.updateSeen(file, () => next), /publish failed/);
    assert.deepEqual(updates.readSeen(file), previous);
    assert.deepEqual(fs.readdirSync(dir), ['k.json']);
  } finally {
    renameMock.mock.restore();
  }
  await updates.updateSeen(file, () => next);
  assert.deepEqual(updates.readSeen(file), next);
});

test('overlapping writes publish complete seen records and clean up their temporary files', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'k.json');
  const first = { version: 1, items: { alice: rec('1') } };
  const second = { version: 1, items: { bob: rec('2') } };
  const rename = fs.renameSync;
  const write = fs.writeFileSync;
  let firstTemp;
  let secondTemp;
  const renameMock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (firstTemp === undefined) {
      firstTemp = from;
      updates.writeSeen(file, second);
      return;
    }
    rename(from, to);
  });
  const writeMock = t.mock.method(fs, 'writeFileSync', (name, data, options) => {
    if (firstTemp === undefined) {
      write(name, data, options);
      return;
    }
    secondTemp = name;
    const fd = fs.openSync(name, 'w');
    try {
      const middle = Math.floor(data.length / 2);
      fs.writeSync(fd, data.slice(0, middle));
      rename(firstTemp, file);
      assert.deepEqual(updates.readSeen(file), first);
      fs.writeSync(fd, data.slice(middle));
    } finally {
      fs.closeSync(fd);
    }
  });
  try {
    updates.writeSeen(file, first);
    assert.notEqual(firstTemp, secondTemp);
    assert.deepEqual(updates.readSeen(file), second);
    assert.deepEqual(fs.readdirSync(dir), ['k.json']);
  } finally {
    renameMock.mock.restore();
    writeMock.mock.restore();
  }
});

test('noticeEntries and noticeText', () => {
  const items = [item('p/skills/a'), item('p/skills/b'), item('p/skills/c'), item('p/skills/d')];
  const marks = new Map([
    ['p/skills/a', 'new'],
    ['p/skills/b', 'updated'],
    ['p/skills/c', 'updated'],
    ['p/skills/d', 'updated'],
  ]);
  const last = new Map([
    ['p/skills/a', commitBy('c1', 'a@x', 'Alice')],
    ['p/skills/b', commitBy('c2', 'b@x', 'Bob')],
    ['p/skills/c', commitBy('c3', 'a@x', 'Alice')],
    ['p/skills/d', commitBy('c0', 'a@x', 'Alice')], // before the range
    ['p/skills/gone', commitBy('c4', 'b@x', 'Bob')],
  ]);
  const removed = [{ id: 'p/skills/gone', path: 'p/skills/gone', kind: 'skill', name: 'gone', commit: 'x' }];
  const range = new Set(['c1', 'c2', 'c3', 'c4']);
  const entries = updates.noticeEntries({ marks, removed, last, range, items, enabled: new Set(['p/skills/b', 'p/skills/c']) });
  assert.deepEqual(
    entries.map((e) => `${e.author} ${e.verb} ${e.name}`),
    ['Bob updated b', 'Alice updated c', 'Alice added a', 'Bob removed gone'],
  );
  assert.equal(entries[0].id, 'p/skills/b');

  const e = (author, verb, name) => ({ id: name, verb, author, name });
  const one = [e('Alice', 'updated', 'code-review')];
  const four = [e('Alice', 'updated', 'code-review'), e('Bob', 'added', 'lint'), e('Bob', 'added', 'x'), e('Bob', 'removed', 'y')];
  assert.equal(
    updates.noticeText('team-test', one),
    'Team plugins (team-test): Alice updated code-review. Start a new chat to use the changes.',
  );
  assert.equal(
    updates.noticeText('team-test', four.slice(0, 2)),
    'Team plugins (team-test): Alice updated code-review and Bob added lint. Start a new chat to use the changes.',
  );
  assert.equal(
    updates.noticeText('team-test', four.slice(0, 3)),
    'Team plugins (team-test): Alice updated code-review, Bob added lint and 1 more. Start a new chat to use the changes.',
  );
  assert.equal(
    updates.noticeText('team-test', four),
    'Team plugins (team-test): Alice updated code-review, Bob added lint and 2 more. Start a new chat to use the changes.',
  );
  assert.equal(
    updates.noticeText('team-test', one, { kept: 2 }),
    'Team plugins (team-test): Alice updated code-review. Start a new chat to use the changes. Your local changes were kept.',
  );
});

test('noticeMessage', () => {
  const entries = [{ id: 'a', verb: 'updated', author: 'Alice', name: 'a' }];
  const commits = [commitBy('c1', 'me@x.org'), commitBy('c2', 'me@x.org')];
  const range = new Set(['c1', 'c2']);
  const base = { repoName: 'team', entries: [], kept: 0, count: 2, range, commits, self: 'me@x.org' };
  assert.deepEqual(updates.noticeMessage({ ...base, entries }), {
    text: 'Team plugins (team): Alice updated a. Start a new chat to use the changes.',
    button: true,
  });
  // only the user's own commits: nothing
  assert.equal(updates.noticeMessage(base), null);
  // commits that touch no item, by someone else: today's message, without a button
  assert.deepEqual(updates.noticeMessage({ ...base, commits: [commitBy('c1', 'a@x'), commitBy('c2', 'me@x.org')], kept: 1 }), {
    text: 'Team plugins: team updated (2 new commit(s)). Start a new chat to use the changes. Your local changes were kept.',
    button: false,
  });
  // the user is unknown: the message stays
  assert.equal(updates.noticeMessage({ ...base, self: '' }).button, false);
  // commits older than the log: the message stays
  assert.equal(updates.noticeMessage({ ...base, commits: [] }).button, false);
  // what the update paused is added, and the message is then never null
  const sentence = '1 item is paused until you review it: MCP server tickets.';
  assert.deepEqual(updates.noticeMessage({ ...base, entries, paused: sentence }), {
    text: `Team plugins (team): Alice updated a. Start a new chat to use the changes. ${sentence}`,
    button: true,
  });
  assert.deepEqual(updates.noticeMessage({ ...base, paused: sentence }), {
    text: `Team plugins: team updated. ${sentence}`,
    button: false,
  });
  assert.deepEqual(updates.noticeMessage({ ...base, commits: [commitBy('c1', 'a@x'), commitBy('c2', 'me@x.org')], paused: sentence }), {
    text: `Team plugins: team updated (2 new commit(s)). Start a new chat to use the changes. ${sentence}`,
    button: false,
  });
});

test('ago and shortDate', () => {
  const now = new Date(2026, 10, 26, 12, 0, 0);
  const before = (seconds) => new Date(now.getTime() - seconds * 1000);
  assert.equal(updates.ago(before(0), now), 'just now');
  assert.equal(updates.ago(before(59), now), 'just now');
  assert.equal(updates.ago(before(60), now), '1 minute ago');
  assert.equal(updates.ago(before(150), now), '2 minutes ago');
  assert.equal(updates.ago(before(3600), now), '1 hour ago');
  assert.equal(updates.ago(before(2 * 3600), now), '2 hours ago');
  assert.equal(updates.ago(before(86400), now), '1 day ago');
  assert.equal(updates.ago(before(5 * 86400), now), '5 days ago');
  assert.equal(updates.ago(before(45 * 86400), now), '1 month ago');
  assert.equal(updates.ago(before(100 * 86400), now), '3 months ago');
  assert.equal(updates.ago(before(400 * 86400), now), '1 year ago');
  assert.equal(updates.ago(before(-3600), now), 'just now');
  assert.equal(updates.ago(before(7200).toISOString(), now), '2 hours ago');
  assert.equal(updates.shortDate(new Date(2026, 10, 24, 9, 5)), '2026-11-24 09:05');
  const commit = { author: 'Alice', date: new Date(2026, 10, 26, 10, 0, 0).toISOString() };
  assert.equal(updates.lastLine(commit, now), 'Last changed by Alice, 2 hours ago (2026-11-26 10:00)');
});

function makeRepo(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(repo, 'review/skills/code-review/SKILL.md', '---\nname: code-review\n---\none\n');
  writeFile(repo, 'review/mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'lint' } } }));
  commitAll(repo, 'first');
  fs.appendFileSync(path.join(repo, 'review', 'skills', 'code-review', 'SKILL.md'), 'two\n');
  writeFile(repo, 'review/skills/code-review/checklist.md', 'list\n');
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Improve code-review'], repo);
  return { root, repo };
}

test('readGitData, rangeHashes and treeEntries on a repository', async (t) => {
  const { root, repo } = makeRepo(t);
  const run = makeGit();
  const items = [
    { id: 'review/skills/code-review', kind: 'skill', name: 'code-review', path: 'review/skills/code-review' },
    { id: 'review/mcp/lint', kind: 'mcp', name: 'lint', path: 'review/mcp.json' },
  ];
  const data = await updates.readGitData({ run, repoDir: repo, items });
  const head = git(['rev-parse', 'HEAD'], repo);
  assert.equal(data.head, head);
  assert.ok(data.tree.has('review/skills/code-review'));
  assert.ok(data.tree.has('review/skills/code-review/checklist.md'));
  assert.equal(data.commits.length, 2);
  assert.equal(data.commits[0].author, 'Alice');
  assert.equal(data.commits[0].email, 'alice@example.com');
  assert.equal(data.commits[0].subject, 'Improve code-review');
  assert.deepEqual(data.commits[0].files, ['review/skills/code-review/SKILL.md', 'review/skills/code-review/checklist.md']);
  assert.ok(data.mcpTexts.get('review/mcp.json').includes('"lint"'));
  assert.equal(typeof data.self, 'string');

  const fps = updates.fingerprints(items, data.tree, data.mcpTexts);
  assert.equal(fps.get('review/skills/code-review'), git(['rev-parse', 'HEAD:review/skills/code-review'], repo));
  const last = updates.lastChanges(new Map([['s', 'review/skills/code-review'], ['m', 'review/mcp.json']]), data.commits);
  assert.equal(last.get('s').author, 'Alice');
  assert.equal(last.get('m').subject, 'first');

  const first = git(['rev-parse', 'HEAD~1'], repo);
  const range = await updates.rangeHashes({ run, repoDir: repo, from: first, to: head });
  assert.deepEqual([...range], [head]);
  assert.equal((await updates.rangeHashes({ run, repoDir: repo, from: 'nope', to: head })).size, 0);

  const dir = 'review/skills/code-review';
  const atHead = await updates.treeEntries({ run, repoDir: repo, treeish: `HEAD:${dir}` });
  assert.deepEqual([...atHead.keys()], ['SKILL.md', 'checklist.md']);
  assert.deepEqual(atHead.get('checklist.md'), { oid: git(['rev-parse', `HEAD:${dir}/checklist.md`], repo), mode: '100644' });
  assert.deepEqual(await updates.treeEntries({ run, repoDir: repo, treeish: fps.get(dir) }), atHead);
  assert.deepEqual(
    [...(await updates.treeEntries({ run, repoDir: repo, treeish: `${first}:${dir}` })).keys()],
    ['SKILL.md'],
  );
  assert.equal((await updates.treeEntries({ run, repoDir: repo, treeish: '' })).size, 0);
  assert.equal(await updates.treeEntries({ run, repoDir: repo, treeish: 'nope' }), null);
  // never an option for git, never a short or symbolic name
  for (const treeish of ['--full-tree', '-l', `--name-only:${dir}`, 'main', 'g'.repeat(40), undefined]) {
    assert.equal(await updates.treeEntries({ run, repoDir: repo, treeish }), null, String(treeish));
  }
  assert.deepEqual(updates.skillFiles(data.tree, data.modes, dir), atHead);

  const notRepo = path.join(root, 'plain');
  fs.mkdirSync(notRepo);
  assert.equal(await updates.readGitData({ run, repoDir: notRepo, items }), null);
});

test('skillFiles lists the files below one folder, relative to it', () => {
  const tree = new Map([['s', 'T'], ['s/SKILL.md', 'A'], ['s/sub', 'U'], ['s/sub/x.md', 'X'], ['s2/y.md', 'Y']]);
  const modes = new Map([['s', '040000'], ['s/SKILL.md', '100644'], ['s/sub', '040000'], ['s/sub/x.md', '100755'], ['s2/y.md', '100644']]);
  const files = updates.skillFiles(tree, modes, 's');
  assert.deepEqual([...files.keys()], ['SKILL.md', 'sub/x.md']);
  assert.deepEqual(files.get('SKILL.md'), { oid: 'A', mode: '100644' });
  assert.deepEqual(files.get('sub/x.md'), { oid: 'X', mode: '100755' });
});

test('in a folder of a larger repository, own commits are not marked, and a teammate\'s have their author and their diff', async (t) => {
  const top = tmpDir();
  t.after(() => rmDir(top));
  git(['init', '-q', '-b', 'main'], top);
  git(['config', 'user.name', 'Me'], top);
  git(['config', 'user.email', 'me@example.com'], top);
  const dir = path.join(top, 'team', 'plugins');
  const mcp = (command) => JSON.stringify({ mcpServers: { m: { command } } });
  const commit = (files, who) => {
    for (const [rel, text] of Object.entries(files)) {
      writeFile(dir, rel, text);
    }
    git(['add', '-A'], top);
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'x', `--author=${who} <${who}@example.com>`], top);
  };
  const skill = (name) => ({ id: `p/skills/${name}`, kind: 'skill', name, file: path.join(dir, `p/skills/${name}/SKILL.md`) });
  const plugins = [{
    name: 'p', dir: path.join(dir, 'p'), children: [skill('s'), skill('t'), { id: 'p/mcp/m', kind: 'mcp', name: 'm', file: path.join(dir, 'p/mcp.json') }],
  }];
  // the same path at the top: another file, never read
  writeFile(top, 'p/skills/t/SKILL.md', 'at the top');
  commit({ 'p/skills/s/SKILL.md': '1', 'p/skills/t/SKILL.md': '1', 'p/mcp.json': mcp('a') }, 'alice');
  const run = makeGit();
  const about = { run, repoDir: dir };
  const read = () => updates.readSummary({ ...about, seenFile: path.join(top, '.git', 'seen.json'), plugins });
  await read();
  commit({ 'p/skills/s/SKILL.md': 'mine', 'p/mcp.json': mcp('mine') }, 'me');
  assert.deepEqual([...(await read()).marks], []);

  commit({ 'p/skills/t/SKILL.md': '2', 'p/mcp.json': mcp('b') }, 'alice');
  const summary = await read();
  assert.deepEqual([...summary.marks], [['p/skills/t', 'updated'], ['p/mcp/m', 'updated']]);
  const show = async (pairs) => Promise.all(pairs.flatMap((p) => [p.left, p.right]).map(async (side) => (
    (await run(['show', `${side.rev}:${side.path}`], dir)).stdout
  )));
  for (const [id, versions] of [['p/skills/t', ['1', '2']], ['p/mcp/m', [mcp('mine'), mcp('b')]]]) {
    const item = summary.items.find((i) => i.id === id);
    assert.equal(summary.last.get(id).author, 'alice');
    assert.deepEqual(await show(await updates.seenPairs({ ...about, summary, entry: { ...item, verb: 'updated' } })), versions);
    assert.deepEqual(await show(await updates.lastChangePairs({ ...about, summary, item })), versions);
  }
  const skillItem = summary.items.find((i) => i.id === 'p/skills/t');
  const [file, ...others] = await updates.lastChangePairs({ ...about, summary, item: skillItem, rel: 'SKILL.md', commit: summary.last.get('p/skills/t') });
  assert.deepEqual([file.rel, others.length, await show([file])], ['SKILL.md', 0, ['1', '2']]);
});

test('the last change of an item that is one file has no version before when it was created, and one that can\'t be read stays', async (t) => {
  const { dir, run, seenFile, commit } = summaryRepo(t);
  commit('a/rules/r.mdc', 'rule', 'them');
  const plugins = [{ name: 'a', dir: path.join(dir, 'a'), children: [{ id: 'a/rules/r', kind: 'rule', name: 'r', file: path.join(dir, 'a/rules/r.mdc') }] }];
  const about = { run, repoDir: dir };
  const summary = await updates.readSummary({ ...about, seenFile, plugins });
  const [item] = summary.items;
  const [created] = await updates.lastChangePairs({ ...about, summary, item });
  assert.deepEqual([created.left, created.right], [null, { rev: summary.git.head, path: './a/rules/r.mdc' }]);
  const lost = { ...summary, record: { items: { 'a/rules/r': { kind: 'rule', name: 'r', path: item.path, commit: 'c'.repeat(40) } } } };
  const [unreadable] = await updates.seenPairs({ ...about, summary: lost, entry: { ...item, verb: 'updated' } });
  assert.deepEqual(unreadable.left, { rev: 'c'.repeat(40), path: './a/rules/r.mdc' });
  const absent = (rev, file) => updates.isAbsent({ ...about, rev, path: file });
  const tree = git(['rev-parse', 'HEAD:a'], dir);
  assert.deepEqual(
    await Promise.all([absent('HEAD', './a/none'), absent('c'.repeat(40), './a/none'), absent(tree, 'rules/r.mdc'), absent(tree, 'none')]),
    [true, false, false, true],
  );
});

test('changedFiles lists the paths whose presence, object or mode differ', () => {
  const f = (oid, mode = '100644') => ({ oid, mode });
  const left = new Map([['a', f('A')], ['b', f('B')], ['c', f('C')], ['gone', f('G')]]);
  const right = new Map([['a', f('A')], ['b', f('B2')], ['c', f('C', '100755')], ['d', f('D')]]);
  assert.deepEqual(updates.changedFiles(left, right), ['b', 'c', 'd', 'gone']);
  assert.deepEqual(updates.changedFiles(left, left), []);
});

const F = (oid, mode = '100644') => ({ oid, mode });
const H = (c) => c.repeat(40);

test('fileChanges compares the seen tree, the overrides and HEAD', () => {
  const seen = new Map([['SKILL.md', F(H('a'))], ['checklist.md', F(H('b'))], ['old.md', F(H('c'))]]);
  const head = new Map([['SKILL.md', F(H('a'))], ['checklist.md', F(H('d'))], ['new.md', F(H('e'))]]);
  const T = H('1');
  const T2 = H('2');
  const base = { seen, seenTree: T, head };
  const plain = updates.fileChanges(base);
  assert.deepEqual([...plain], [
    ['checklist.md', { mark: 'updated', seenTree: T, oid: H('d'), mode: '100644' }],
    ['new.md', { mark: 'new', seenTree: '', oid: H('e'), mode: '100644' }],
    ['old.md', { mark: 'deleted', seenTree: T, oid: null, mode: null }],
  ]);
  // seen one by one: an updated file, a deleted file, an added file
  const seenOne = updates.fileChanges({
    ...base,
    files: {
      'checklist.md': { oid: H('d'), mode: '100644', tree: T2 },
      'old.md': { oid: null, mode: null, tree: T2 },
      'new.md': { oid: H('e'), mode: '100644', tree: T2 },
    },
  });
  assert.equal(seenOne.size, 0);
  // seen one by one, then changed again: the override is the seen side
  const again = updates.fileChanges({
    ...base,
    head: new Map([...head, ['checklist.md', F(H('f'))]]),
    files: { 'checklist.md': { oid: H('d'), mode: '100644', tree: T2 } },
  });
  assert.deepEqual(again.get('checklist.md'), { mark: 'updated', seenTree: T2, oid: H('f'), mode: '100644' });
  // invalid overrides are ignored
  for (const files of [
    { 'checklist.md': { oid: H('d'), mode: '100644', tree: 'x' } },
    { 'checklist.md': { oid: null, mode: '100644', tree: T2 } },
    { 'checklist.md': { oid: H('d'), mode: null, tree: T2 } },
    { 'checklist.md': 'junk' },
    { 'checklist.md': { oid: H('d'), mode: 100644, tree: T2 } },
    { 'checklist.md': { oid: [H('d')], mode: '100644', tree: [T2] } },
    'junk',
    null,
  ]) {
    assert.deepEqual([...updates.fileChanges({ ...base, files })], [...plain]);
  }
  // only the mode differs
  const mode = updates.fileChanges({ seen: new Map([['x', F(H('a'))]]), seenTree: T, head: new Map([['x', F(H('a'), '100755')]]) });
  assert.deepEqual([...mode], [['x', { mark: 'updated', seenTree: T, oid: H('a'), mode: '100755' }]]);
  // a file added, seen one by one, then removed: known only from its override
  const gone = updates.fileChanges({ ...base, files: { 'later.md': { oid: H('e'), mode: '100644', tree: T2 } } });
  assert.deepEqual(gone.get('later.md'), { mark: 'deleted', seenTree: T2, oid: null, mode: null });
  // a file seen deleted one by one, then added back: new
  const back = updates.fileChanges({
    ...base,
    head: new Map([...head, ['old.md', F(H('c'))]]),
    files: { 'old.md': { oid: null, mode: null, tree: T2 } },
  });
  assert.deepEqual(back.get('old.md'), { mark: 'new', seenTree: '', oid: H('c'), mode: '100644' });
});

test('seeFiles records the files seen and folds back into a plain entry', () => {
  const skill = { id: 'p/skills/s', kind: 'skill', name: 's', path: 'p/skills/s' };
  const T = H('1');
  const HT = H('9');
  const entry = updates.entryOf(skill, T, 'C1');
  const seen = new Map([['checklist.md', F(H('b'))], ['old.md', F(H('c'))]]);
  const head = new Map([['checklist.md', F(H('d'))], ['new.md', F(H('e'))]]);
  const changes = updates.fileChanges({ seen, seenTree: T, head });
  const args = { entry, item: skill, changes, headTree: HT, head: 'C2' };

  const one = updates.seeFiles({ ...args, rels: ['checklist.md'] });
  assert.deepEqual(one, { ...entry, files: { 'checklist.md': { oid: H('d'), mode: '100644', tree: HT } } });
  assert.equal(one.oid, T);
  assert.equal(one.commit, 'C1');
  assert.deepEqual(updates.seeFiles({ ...args, rels: ['old.md'] }).files['old.md'], { oid: null, mode: null, tree: HT });
  assert.deepEqual(updates.seeFiles({ ...args, rels: [...changes.keys()] }), updates.entryOf(skill, HT, 'C2'));
  assert.equal('files' in updates.seeFiles({ ...args, rels: [...changes.keys()] }), false);

  const earlier = {
    ...entry,
    files: {
      'kept.md': { oid: H('a'), mode: '100644', tree: T },
      'bad.md': { oid: H('a'), mode: null, tree: T },
    },
  };
  const merged = updates.seeFiles({ ...args, entry: earlier, rels: ['new.md'] });
  assert.deepEqual(Object.keys(merged.files).sort(), ['kept.md', 'new.md']);
  assert.deepEqual(merged.files['kept.md'], earlier.files['kept.md']);
  assert.equal(updates.seeFiles({ ...args, rels: ['nope'] }).files.nope, undefined);
});

test('readGitData pins HEAD and provides committed removal and rename evidence', async (t) => {
  const { repo } = makeRepo(t);
  const run = makeGit();
  const skill = item('review/skills/code-review');
  const server = { ...item('review/mcp/lint', 'mcp'), path: 'review/mcp.json' };
  const items = [skill, server];
  const initial = await updates.readGitData({ run, repoDir: repo, items });
  const record = updates.baselineRecord(items, updates.fingerprints(items, initial.tree, initial.mcpTexts), initial.head);
  const newSkill = item('review/skills/new');
  const removedDoc = path.join(repo, skill.path, 'SKILL.md');
  writeFile(repo, `${newSkill.path}/SKILL.md`, fs.readFileSync(removedDoc, 'utf8'));
  fs.unlinkSync(removedDoc);
  writeFile(repo, '.cursor-plugin/marketplace.json', JSON.stringify({ renamed: { [skill.id]: newSkill.id } }));
  writeFile(repo, server.path, JSON.stringify({ mcpServers: { other: { command: 'other' } } }));

  const local = await updates.readGitData({ run, repoDir: repo, items });
  const args = { items: [newSkill], record, last: new Map(), self: '' };
  const compute = (data) => updates.computeMarks({
    ...args,
    git: data,
    head: data.head,
    renamed: data.renamed,
    fps: updates.fingerprints(args.items, data.tree, data.mcpTexts),
  });
  assert.deepEqual(local.renamed, {});
  assert.deepEqual(compute(local).record, record);
  assert.deepEqual(compute(local).removed, []);

  const advancingRun = async (command, ...rest) => {
    const result = await run(command, ...rest);
    if (command[0] === 'rev-parse') {
      git(['add', '-A'], repo);
      git([...ALICE, 'commit', '-q', '-m', 'Rename skill and remove server'], repo);
    }
    return result;
  };
  const pinned = await updates.readGitData({ run: advancingRun, repoDir: repo, items });
  assert.equal(pinned.head, initial.head);
  assert.deepEqual(pinned.tree, initial.tree);
  assert.deepEqual(pinned.commits, initial.commits);
  assert.deepEqual(pinned.mcpTexts, initial.mcpTexts);
  assert.deepEqual(pinned.renamed, {});

  const committed = await updates.readGitData({ run, repoDir: repo, items });
  assert.notEqual(committed.head, initial.head);
  assert.ok(committed.tree.has(`${skill.path}/checklist.md`));
  assert.ok(committed.tree.has(server.path));
  assert.deepEqual(committed.renamed, { [skill.id]: newSkill.id });
  assert.deepEqual(compute(committed).removed.map(({ id }) => id), [server.id]);
  assert.deepEqual(Object.keys(compute(committed).record.items), [server.id, newSkill.id]);
  const removal = updates.computeMarks({ ...args, items: [], git: committed, head: committed.head, fps: new Map() });
  assert.deepEqual(removal.removed.map(({ id }) => id), [skill.id, server.id]);

  git(['rm', '-qr', '.'], repo);
  commitAll(repo, 'Empty tree');
  const empty = await updates.readGitData({ run, repoDir: repo, items });
  assert.deepEqual(empty.tree, new Map());
  const treeFailure = (command, ...rest) => command[0] === 'ls-tree' ? { code: 1 } : run(command, ...rest);
  assert.equal(await updates.readGitData({ run: treeFailure, repoDir: repo, items }), null);
});

test('itemPath handles a root skill and a declared skill', () => {
  const repo = path.resolve('/repo');
  assert.equal(
    updates.itemPath({ kind: 'skill', root: true, file: path.join(repo, 'p', 'SKILL.md') }, repo),
    'p/SKILL.md',
  );
  assert.equal(
    updates.itemPath({ kind: 'skill', file: path.join(repo, 'p', 'custom', 'a', 'SKILL.md') }, repo),
    'p/custom/a',
  );
});

test('computeMarks checks a recorded root skill against its SKILL.md path', () => {
  const record = {
    version: 1,
    head: 'c1',
    items: {
      'p/skills/SKILL.md': {
        kind: 'skill',
        name: '.',
        path: 'p/SKILL.md',
        root: true,
        fp: 'h1',
        commit: 'c1',
      },
    },
  };
  const base = {
    record,
    items: [],
    fps: new Map(),
    head: 'c2',
    last: new Map(),
    self: '',
    renamed: {},
  };
  const present = updates.computeMarks({
    ...base,
    git: { tree: new Map([['p/SKILL.md', 'h1']]), modes: new Map([['p/SKILL.md', '100644']]), mcpTexts: new Map() },
  });
  assert.deepEqual(present.removed, []);
  const absent = updates.computeMarks({
    ...base,
    git: { tree: new Map(), modes: new Map(), mcpTexts: new Map() },
  });
  assert.deepEqual(absent.removed.map((e) => e.id), ['p/skills/SKILL.md']);
  assert.equal(absent.removed[0].root, true);
});

test('computeMarks does not mistake a skill directory named SKILL.md for a root skill', () => {
  const record = {
    version: 1,
    head: 'c1',
    items: {
      'p/skills/custom/SKILL.md': {
        kind: 'skill',
        name: 'SKILL.md',
        path: 'p/custom/SKILL.md',
        fp: 'h1',
        commit: 'c1',
      },
    },
  };
  const res = updates.computeMarks({
    record,
    items: [],
    fps: new Map(),
    head: 'c2',
    last: new Map(),
    self: '',
    renamed: {},
    git: {
      tree: new Map([['p/custom/SKILL.md/SKILL.md', 'h2']]),
      modes: new Map([['p/custom/SKILL.md/SKILL.md', '100644']]),
      mcpTexts: new Map(),
    },
  });
  assert.deepEqual(res.removed, []);
});

test('readGitData and computeMarks report manifest-only removals once committed', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', rules: ['./r/a.mdc', './r/b.mdc'] }));
  writeFile(repo, 'p/r/a.mdc', '# a\n');
  writeFile(repo, 'p/r/b.mdc', '# b\n');
  commitAll(repo, 'Initial');

  const run = makeGit();
  const cat1 = require('../lib/catalog').readCatalog(repo);
  const items1 = updates.updateItems(cat1.plugins, repo);
  const git1 = await updates.readGitData({ run, repoDir: repo, items: items1, pluginDirs: ['p'] });
  const fps1 = updates.fingerprints(items1, git1.tree, git1.mcpTexts, git1);
  const record = updates.baselineRecord(items1, fps1, git1.head);

  // Uncommitted local manifest edit: must NOT report removed
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', rules: ['./r/a.mdc'] }));
  const cat2 = require('../lib/catalog').readCatalog(repo);
  const items2 = updates.updateItems(cat2.plugins, repo);
  const gitLocal = await updates.readGitData({ run, repoDir: repo, items: items2, pluginDirs: ['p'] });
  const fpsLocal = updates.fingerprints(items2, gitLocal.tree, gitLocal.mcpTexts, gitLocal);
  const localMarks = updates.computeMarks({
    items: items2,
    fps: fpsLocal,
    record,
    last: new Map(),
    self: '',
    head: gitLocal.head,
    git: gitLocal,
    renamed: gitLocal.renamed,
    plugins: cat2.plugins,
  });
  assert.deepEqual(localMarks.removed, []);

  // Committed manifest edit (r/b.mdc still in git): MUST report removed
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Drop b from manifest'], repo);
  const gitCommitted = await updates.readGitData({ run, repoDir: repo, items: items2, pluginDirs: ['p'] });
  const fpsCommitted = updates.fingerprints(items2, gitCommitted.tree, gitCommitted.mcpTexts, gitCommitted);
  const committedMarks = updates.computeMarks({
    items: items2,
    fps: fpsCommitted,
    record,
    last: new Map(),
    self: '',
    head: gitCommitted.head,
    git: gitCommitted,
    renamed: gitCommitted.renamed,
    plugins: cat2.plugins,
  });
  assert.deepEqual(
    committedMarks.removed.map((e) => e.id),
    ['p/rules/r/b.mdc'],
  );
});

test('local manifest addition of a tracked rule does not produce a new badge before commit', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', rules: [] }));
  writeFile(repo, 'p/r/a.mdc', '# a\n');
  commitAll(repo, 'Initial');

  const run = makeGit();
  const cat1 = require('../lib/catalog').readCatalog(repo);
  const items1 = updates.updateItems(cat1.plugins, repo);
  const git1 = await updates.readGitData({ run, repoDir: repo, items: items1, pluginDirs: ['p'] });
  const fps1 = updates.fingerprints(items1, git1.tree, git1.mcpTexts, git1);
  const record = updates.baselineRecord(items1, fps1, git1.head);

  // Locally add the already-tracked rule to plugin.json without committing
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', rules: ['./r/a.mdc'] }));
  const cat2 = require('../lib/catalog').readCatalog(repo);
  const items2 = updates.updateItems(cat2.plugins, repo);
  const fps2 = updates.fingerprints(items2, git1.tree, git1.mcpTexts, git1);
  const marks = updates.computeMarks({
    items: items2,
    fps: fps2,
    record,
    last: new Map(),
    self: '',
    head: git1.head,
    git: git1,
    renamed: git1.renamed,
    plugins: cat2.plugins,
  });
  assert.equal(fps2.size, 0);
  assert.equal(marks.marks.size, 0);
});

test('committed matching reports removal when a parent SKILL.md replaces a fallback child skill', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', skills: ['./outer'] }));
  writeFile(repo, 'p/outer/inner/SKILL.md', '---\ndescription: inner\n---\nbody\n');
  commitAll(repo, 'Initial inner skill');

  const run = makeGit();
  const cat1 = require('../lib/catalog').readCatalog(repo);
  const items1 = updates.updateItems(cat1.plugins, repo);
  const git1 = await updates.readGitData({ run, repoDir: repo, items: items1, pluginDirs: ['p'] });
  const fps1 = updates.fingerprints(items1, git1.tree, git1.mcpTexts, git1);
  const record = updates.baselineRecord(items1, fps1, git1.head);

  writeFile(repo, 'p/outer/SKILL.md', '---\ndescription: outer\n---\nbody\n');
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Add outer skill'], repo);

  const cat2 = require('../lib/catalog').readCatalog(repo);
  const items2 = updates.updateItems(cat2.plugins, repo);
  const git2 = await updates.readGitData({ run, repoDir: repo, items: items2, pluginDirs: ['p'] });
  const fps2 = updates.fingerprints(items2, git2.tree, git2.mcpTexts, git2);
  const paths = new Map(items2.map((i) => [i.id, i.path]));
  for (const [id, entry] of Object.entries(record.items)) {
    if (!paths.has(id)) {
      paths.set(id, updates.removalPaths(entry, git2));
    }
  }
  const last = updates.lastChanges(paths, git2.commits);
  const res = updates.computeMarks({
    items: items2,
    fps: fps2,
    record,
    last,
    self: 'test@example.com',
    head: git2.head,
    git: git2,
    renamed: git2.renamed,
    plugins: cat2.plugins,
  });
  assert.deepEqual(
    res.removed.map((e) => e.id),
    ['p/skills/outer/inner'],
  );
  assert.equal(last.get('p/skills/outer/inner')?.email, 'alice@example.com');
});

test('manifest-only removal is attributed to the manifest commit author, not the file author', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', rules: ['./r/a.mdc', './r/b.mdc'] }));
  writeFile(repo, 'p/r/a.mdc', '# a\n');
  writeFile(repo, 'p/r/b.mdc', '# b by self\n');
  commitAll(repo, 'Self edits b'); // author = test@example.com

  const run = makeGit();
  const cat1 = require('../lib/catalog').readCatalog(repo);
  const items1 = updates.updateItems(cat1.plugins, repo);
  const git1 = await updates.readGitData({ run, repoDir: repo, items: items1, pluginDirs: ['p'] });
  const fps1 = updates.fingerprints(items1, git1.tree, git1.mcpTexts, git1);
  const record = updates.baselineRecord(items1, fps1, git1.head);

  // Teammate (Alice) removes b from the manifest while keeping r/b.mdc
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', rules: ['./r/a.mdc'] }));
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Alice drops b from manifest'], repo);

  const cat2 = require('../lib/catalog').readCatalog(repo);
  const items2 = updates.updateItems(cat2.plugins, repo);
  const git2 = await updates.readGitData({ run, repoDir: repo, items: items2, pluginDirs: ['p'] });
  const fps2 = updates.fingerprints(items2, git2.tree, git2.mcpTexts, git2);
  const paths = new Map(items2.map((i) => [i.id, i.path]));
  for (const [id, entry] of Object.entries(record.items)) {
    if (!paths.has(id)) {
      paths.set(id, updates.removalPaths(entry, git2));
    }
  }
  const last = updates.lastChanges(paths, git2.commits);
  const res = updates.computeMarks({
    items: items2,
    fps: fps2,
    record,
    last,
    self: 'test@example.com',
    head: git2.head,
    git: git2,
    renamed: git2.renamed,
    plugins: cat2.plugins,
  });
  assert.equal(last.get('p/rules/r/b.mdc')?.email, 'alice@example.com');
  assert.deepEqual(
    res.removed.map((e) => e.id),
    ['p/rules/r/b.mdc'],
  );
});

test('nested example plugin.json inside a declared rules folder does not shadow the real plugin manifest', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(repo, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', rules: './docs' }));
  writeFile(repo, 'p/docs/examples/plugin.json', JSON.stringify({ name: 'example', rules: [] }));
  writeFile(repo, 'p/docs/examples/sample.md', '# v1\n');
  commitAll(repo, 'Initial');

  const run = makeGit();
  const cat1 = require('../lib/catalog').readCatalog(repo);
  const items1 = updates.updateItems(cat1.plugins, repo);
  const git1 = await updates.readGitData({ run, repoDir: repo, items: items1, pluginDirs: ['p'] });
  const fps1 = updates.fingerprints(items1, git1.tree, git1.mcpTexts, git1);
  const record = updates.baselineRecord(items1, fps1, git1.head);
  assert.ok(record.items['p/rules/docs/examples/sample.md']);

  writeFile(repo, 'p/docs/examples/sample.md', '# v2\n');
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Update sample'], repo);

  const cat2 = require('../lib/catalog').readCatalog(repo);
  const items2 = updates.updateItems(cat2.plugins, repo);
  const git2 = await updates.readGitData({ run, repoDir: repo, items: items2, pluginDirs: ['p'] });
  const fps2 = updates.fingerprints(items2, git2.tree, git2.mcpTexts, git2);
  const marks = updates.computeMarks({
    items: items2,
    fps: fps2,
    record,
    last: new Map(),
    self: '',
    head: git2.head,
    git: git2,
    renamed: git2.renamed,
    plugins: cat2.plugins,
  });
  assert.equal(marks.marks.get('p/rules/docs/examples/sample.md'), 'updated');
  assert.deepEqual(marks.removed, []);
});

test('readGitData strips a leading UTF-8 BOM from committed marketplace.json', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(
    repo,
    '.cursor-plugin/marketplace.json',
    `\uFEFF${JSON.stringify({ name: 'team', plugins: [{ name: 'p', source: 'p' }], renamed: { 'old/skills/a': 'p/skills/a' } })}`,
  );
  writeFile(repo, 'p/skills/a/SKILL.md', '---\nname: a\ndescription: A.\n---\nBody\n');
  commitAll(repo, 'Initial');

  const run = makeGit();
  const cat = require('../lib/catalog').readCatalog(repo);
  const items = updates.updateItems(cat.plugins, repo);
  const data = await updates.readGitData({ run, repoDir: repo, items, pluginDirs: ['p'] });
  assert.deepEqual(data.renamed, { 'old/skills/a': 'p/skills/a' });
});

test('P2.5: resolveMcpChanges attributes each MCP server to the commit that changed it, and omits uncertain servers', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(
    repo,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ name: 'team', plugins: [{ name: 'review', source: 'review' }] }),
  );
  writeFile(
    repo,
    'review/mcp.json',
    JSON.stringify({ mcpServers: { lint: { command: 'lint-v1' }, tickets: { command: 'tickets-v1' } } }, null, 2),
  );
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Initial'], repo);

  const run = makeGit();
  const cat0 = require('../lib/catalog').readCatalog(repo);
  const items0 = updates.updateItems(cat0.plugins, repo);
  const git0 = await updates.readGitData({ run, repoDir: repo, items: items0, pluginDirs: ['review'] });
  const fps0 = updates.fingerprints(items0, git0.tree, git0.mcpTexts, git0);
  const record = updates.baselineRecord(items0, fps0, git0.head);

  // Alice updates `lint`, then Bob (self) updates `tickets` in the same mcp.json.
  writeFile(
    repo,
    'review/mcp.json',
    JSON.stringify({ mcpServers: { lint: { command: 'lint-v2' }, tickets: { command: 'tickets-v1' } } }, null, 2),
  );
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Alice updates lint'], repo);
  const aliceCommit = git(['rev-parse', 'HEAD'], repo);

  const BOB = ['-c', 'user.name=Bob', '-c', 'user.email=bob@example.com'];
  writeFile(
    repo,
    'review/mcp.json',
    JSON.stringify({ mcpServers: { lint: { command: 'lint-v2' }, tickets: { command: 'tickets-v2' } } }, null, 2),
  );
  git(['add', '-A'], repo);
  git([...BOB, 'commit', '-q', '-m', 'Bob updates tickets'], repo);
  const bobCommit = git(['rev-parse', 'HEAD'], repo);

  const cat1 = require('../lib/catalog').readCatalog(repo);
  const items1 = updates.updateItems(cat1.plugins, repo);
  const git1 = await updates.readGitData({ run, repoDir: repo, items: items1, pluginDirs: ['review'] });
  const fps1 = updates.fingerprints(items1, git1.tree, git1.mcpTexts, git1);
  const mcpLast = await updates.resolveMcpChanges({
    run,
    repoDir: repo,
    mcpItems: items1.filter((i) => i.kind === 'mcp'),
    commits: git1.commits,
  });
  assert.equal(mcpLast.get('review/mcp/lint')?.hash, aliceCommit);
  assert.equal(mcpLast.get('review/mcp/tickets')?.hash, bobCommit);

  const marks = updates.computeMarks({
    items: items1,
    fps: fps1,
    record,
    last: mcpLast,
    self: 'bob@example.com',
    head: git1.head,
    git: git1,
    renamed: git1.renamed,
    plugins: cat1.plugins,
  });
  // `lint` stays marked updated (and its seen record stays at the last version Bob saw); `tickets` is auto-marked seen.
  assert.equal(marks.marks.get('review/mcp/lint'), 'updated');
  assert.equal(marks.record.items['review/mcp/lint'].oid, record.items['review/mcp/lint'].oid);
  assert.equal(marks.marks.has('review/mcp/tickets'), false);
  assert.equal(marks.record.items['review/mcp/tickets'].oid, fps1.get('review/mcp/tickets'));

  // Truncated commit history (only Bob's commit): `lint` is uncertain and omitted, so computeMarks keeps the mark.
  const truncated = await updates.resolveMcpChanges({
    run,
    repoDir: repo,
    mcpItems: items1.filter((i) => i.kind === 'mcp'),
    commits: git1.commits.slice(0, 1),
  });
  assert.equal(truncated.has('review/mcp/lint'), false);
  assert.equal(truncated.get('review/mcp/tickets')?.hash, bobCommit);
  const truncatedMarks = updates.computeMarks({
    items: items1,
    fps: fps1,
    record,
    last: truncated,
    self: 'bob@example.com',
    head: git1.head,
    git: git1,
    renamed: git1.renamed,
    plugins: cat1.plugins,
  });
  assert.equal(truncatedMarks.marks.get('review/mcp/lint'), 'updated');
  assert.equal(truncatedMarks.marks.has('review/mcp/tickets'), false);
});

test('P2.5: resolveMcpChanges handles removed servers, .mcp.json pairs, non-root file add, unreadable show, and stopAt', async (t) => {
  const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com'];
  const BOB = ['-c', 'user.name=Bob', '-c', 'user.email=bob@example.com'];
  const repo = tmpDir(t, 'updates-mcp-edge');
  git(['init', '-q', '-b', 'main'], repo);
  writeFile(repo, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'team', plugins: [{ name: 'review', source: 'review' }] }));
  writeFile(repo, 'review/README.md', '# review\n');
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Initial without mcp'], repo);
  const initCommit = git(['rev-parse', 'HEAD'], repo);

  // Non-root commit adds mcp.json (exercises MISSING_PATH_RE on parent commit) and .mcp.json pair.
  writeFile(repo, 'review/mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'lint-v1' }, oldSrv: { command: 'old-v1' } } }));
  writeFile(repo, 'review/.mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'dot-lint-v1' } } }));
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Alice adds mcp files'], repo);
  const addCommit = git(['rev-parse', 'HEAD'], repo);

  // Bob removes oldSrv from mcp.json, then Alice updates .mcp.json's lint.
  writeFile(repo, 'review/mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'lint-v1' } } }));
  git(['add', '-A'], repo);
  git([...BOB, 'commit', '-q', '-m', 'Bob removes oldSrv'], repo);
  const removeCommit = git(['rev-parse', 'HEAD'], repo);

  writeFile(repo, 'review/.mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'dot-lint-v2' } } }));
  git(['add', '-A'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'Alice edits .mcp.json lint'], repo);
  const dotEditCommit = git(['rev-parse', 'HEAD'], repo);

  const run = makeGit('git');
  const gitData = await updates.readGitData({
    run,
    repoDir: repo,
    mcpFiles: ['review/mcp.json', 'review/.mcp.json'],
    pluginDirs: ['review'],
  });
  const mcpItems = [
    { id: 'review/mcp/lint', kind: 'mcp', name: 'lint', path: 'review/.mcp.json' },
    { id: 'review/mcp/oldSrv', kind: 'mcp', name: 'oldSrv', path: 'review/mcp.json' },
  ];
  const resolved = await updates.resolveMcpChanges({ run, repoDir: repo, mcpItems, commits: gitData.commits });
  assert.equal(resolved.get('review/mcp/lint')?.hash, dotEditCommit);
  assert.equal(resolved.get('review/mcp/oldSrv')?.hash, removeCommit);

  // Non-root add commit attribution (when walking history ending at addCommit).
  const atAdd = await updates.resolveMcpChanges({
    run,
    repoDir: repo,
    mcpItems: [{ id: 'review/mcp/oldSrv', kind: 'mcp', name: 'oldSrv', path: 'review/mcp.json' }],
    commits: gitData.commits.slice(2), // addCommit, initCommit
  });
  assert.equal(atAdd.get('review/mcp/oldSrv')?.hash, addCommit);
  assert.notEqual(atAdd.get('review/mcp/oldSrv')?.hash, initCommit);

  // stopAt stops before removeCommit so oldSrv is omitted as uncertain.
  const stopped = await updates.resolveMcpChanges({
    run,
    repoDir: repo,
    mcpItems: [{ id: 'review/mcp/oldSrv', kind: 'mcp', name: 'oldSrv', path: 'review/mcp.json', stopAt: removeCommit }],
    commits: gitData.commits,
  });
  assert.equal(stopped.has('review/mcp/oldSrv'), false);

  // Unreadable git show (non-missing exit code) omits the server as uncertain.
  const failingRun = async (args, ...rest) => {
    if (args[0] === 'show') {
      return { code: 1, stdout: '', stderr: 'fatal: corrupt object' };
    }
    return run(args, ...rest);
  };
  const failed = await updates.resolveMcpChanges({ run: failingRun, repoDir: repo, mcpItems, commits: gitData.commits });
  assert.equal(failed.size, 0);
});

test('P2.6: mergeSeen merges compatible per-file skill acknowledgements across windows', () => {
  const item = { id: 'p/skills/s', kind: 'skill', name: 's', path: 'p/skills/s', root: false };
  const baseTree = 'a'.repeat(40);
  const headTree = 'b'.repeat(40);
  const headCommit = 'c'.repeat(40);
  const baseEntry = updates.entryOf(item, baseTree, '1'.repeat(40));
  const initialRecord = { version: 1, items: { [item.id]: baseEntry } };

  const seen = new Map([
    ['SKILL.md', { oid: '1'.repeat(40), mode: '100644' }],
    ['a.md', { oid: '2'.repeat(40), mode: '100644' }],
    ['b.md', { oid: '3'.repeat(40), mode: '100644' }],
    ['c.md', { oid: '4'.repeat(40), mode: '100644' }],
  ]);
  const headFiles = new Map([
    ['SKILL.md', { oid: '1'.repeat(40), mode: '100644' }],
    ['a.md', { oid: 'a'.repeat(40), mode: '100644' }],
    ['b.md', { oid: 'b'.repeat(40), mode: '100644' }],
    ['c.md', { oid: 'c'.repeat(40), mode: '100644' }],
  ]);

  const makeChange = (rels, previous = baseEntry) => ({
    id: item.id,
    previous,
    seeFiles: { item, rels, seen, headFiles, headTree, head: headCommit },
  });

  // Order 1: Window 1 sees a.md, Window 2 sees b.md (both started from baseEntry).
  const r1 = updates.mergeSeen(initialRecord, [makeChange(['a.md'])]);
  const r2 = updates.mergeSeen(r1, [makeChange(['b.md'])]);
  assert.ok(r2.items[item.id].files['a.md']);
  assert.ok(r2.items[item.id].files['b.md']);
  assert.equal(r2.items[item.id].files['c.md'], undefined);

  // Order 2: Window 2 sees b.md first, then Window 1 sees a.md -> identical result.
  const r1b = updates.mergeSeen(initialRecord, [makeChange(['b.md'])]);
  const r2b = updates.mergeSeen(r1b, [makeChange(['a.md'])]);
  assert.deepEqual(r2b, r2);

  // Acknowledging the last remaining file c.md folds the entry back into a plain entryOf(item, headTree, headCommit).
  const rDone = updates.mergeSeen(r2, [makeChange(['c.md'])]);
  assert.deepEqual(rDone.items[item.id], updates.entryOf(item, headTree, headCommit));

  // After completion, a stale seeFiles for a.md does NOT revive the completed entry.
  const rStale = updates.mergeSeen(rDone, [makeChange(['a.md'])]);
  assert.equal(rStale, rDone);

  // If the base entry changed (superseded oid/commit), mergeSeen skips the update.
  const superseded = { version: 1, items: { [item.id]: updates.entryOf(item, 'd'.repeat(40), '2'.repeat(40)) } };
  const rSkipped = updates.mergeSeen(superseded, [makeChange(['a.md'])]);
  assert.equal(rSkipped, superseded);
});

test('readGitData batches MCP, manifest and marketplace reads into one cat-file call', async (t) => {
  const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com'];
  const repo = tmpDir(t, 'updates-batch');
  writeFile(repo, '.cursor-plugin/marketplace.json', JSON.stringify({
    name: 'team',
    plugins: [{ name: 'alpha', source: './alpha' }, { name: 'beta', source: './beta' }],
    renamed: { 'old/a': 'alpha/a' },
  }));
  writeFile(repo, 'alpha/.cursor-plugin/plugin.json', JSON.stringify({ name: 'alpha', description: 'Alpha plugin' }));
  writeFile(repo, 'alpha/mcp.json', JSON.stringify({ mcpServers: { s1: { command: 'node' } } }));
  writeFile(repo, 'beta/.cursor-plugin/plugin.json', JSON.stringify({ name: 'beta', description: 'Beta plugin' }));
  writeFile(repo, 'beta/mcp.json', JSON.stringify({ mcpServers: { s2: { command: 'node' } } }));
  git(['init', '-q', '-b', 'main'], repo);
  git(['add', '.'], repo);
  git([...ALICE, 'commit', '-q', '-m', 'init'], repo);
  const head = git(['rev-parse', 'HEAD'], repo);

  const calls = [];
  const realRun = makeGit('git');
  const countingRun = async (args, ...rest) => {
    calls.push(args[0]);
    return realRun(args, ...rest);
  };
  const data = await updates.readGitData({
    run: countingRun,
    repoDir: repo,
    head,
    mcpFiles: ['alpha/mcp.json', 'beta/mcp.json'],
    pluginDirs: ['alpha', 'beta'],
  });
  assert.equal(data.complete, true);
  assert.deepEqual(data.renamed, { 'old/a': 'alpha/a' });
  assert.equal(data.mcpTexts.size, 2);
  assert.equal(data.activeManifests.get('alpha')?.name, 'alpha');
  assert.equal(data.activeManifests.get('beta')?.name, 'beta');
  assert.equal(calls.filter((c) => c === 'cat-file').length, 1);
  assert.equal(calls.filter((c) => c === 'show').length, 0);
  assert.ok(calls.length <= 4, `expected <= 4 git calls, got ${calls.length}: ${calls.join(', ')}`);

  // A failing cat-file marks the read incomplete and clears rename evidence.
  const failingRun = async (args, ...rest) => {
    if (args[0] === 'cat-file') {
      return { code: 1, stdout: '', stderr: 'fatal: corrupt object' };
    }
    return realRun(args, ...rest);
  };
  const failed = await updates.readGitData({
    run: failingRun,
    repoDir: repo,
    head,
    mcpFiles: ['alpha/mcp.json', 'beta/mcp.json'],
    pluginDirs: ['alpha', 'beta'],
  });
  assert.equal(failed.complete, false);
  assert.equal(failed.renamed, null);
  assert.equal(failed.mcpTexts.size, 0);
  assert.equal(failed.activeManifests.get('alpha'), undefined);
  assert.equal(failed.activeManifests.get('beta'), undefined);
});

test('acknowledge records nothing once HEAD moved', async (t) => {
  const { dir, run, seenFile, read, commit } = summaryRepo(t);
  await read();
  commit('a/skills/one/SKILL.md', 'two', 'them');
  const summary = await read();
  assert.deepEqual([...summary.marks], [['a/skills/one', 'updated']]);
  const changes = updates.seenChanges(summary, [{ ...summary.items[0], verb: 'updated' }]);
  commit('other', 'x', 'them');
  assert.equal(await updates.acknowledge({ run, repoDir: dir, seenFile, summary, changes }), false);
  assert.equal((await read()).marks.size, 1);
  const now = await read();
  assert.equal(await updates.acknowledge({ run, repoDir: dir, seenFile, summary: now, changes }), true);
  assert.equal((await read()).marks.size, 0);
});

test('readSummary drops the mark of a skill whose files were all seen one by one, and reads incomplete git data again', async (t) => {
  const { read, commit, seenFile } = summaryRepo(t);
  await read();
  commit('a/skills/one/SKILL.md', 'two', 'them');
  let summary = await read();
  const [item] = summary.items;
  const changes = summary.files.get(item.id);
  const entry = summary.record.items[item.id];
  const files = Object.fromEntries([...changes].map(([rel, c]) => [rel, { oid: c.oid, mode: c.mode, tree: summary.fps.get(item.id) }]));
  updates.writeSeen(seenFile, { ...summary.record, items: { [item.id]: { ...entry, files } } });
  summary = await read();
  assert.deepEqual([summary.marks.size, summary.counts.updated], [0, 0]);
  const again = await read({ previous: summary });
  assert.equal(again.git, summary.git, 'the same HEAD is read once');
  const incomplete = { ...summary, git: { ...summary.git, complete: false } };
  assert.notEqual((await read({ previous: incomplete })).git, incomplete.git);
});

test('a seen record that names no kinds takes the agents already there as seen, and keeps its kinds', () => {
  const skill = { id: 's', kind: 'skill', name: 's', path: 'p/s' };
  const agent = { id: 'a', kind: 'agent', name: 'a', path: 'p/a.md' };
  const fps = new Map([['s', 'f1'], ['a', 'f2']]);
  const kinds = ['skill', 'rule', 'command', 'agent'];
  const entry = (item, hash) => updates.entryOf(item, hash, 'c1');
  const old = { version: 1, items: { s: entry(skill, 'f1') } };
  const compute = (record, more) => updates.computeMarks({
    items: [skill, agent], fps, record, last: new Map(), self: '', head: 'c2', git: null, renamed: {}, plugins: [], ...more,
  });
  const first = compute(old, { kinds });
  assert.deepEqual([first.marks.size, first.record.kinds, Object.keys(first.record.items), first.changed], [0, kinds, ['s', 'a'], true]);
  // once covered, an agent that arrives is new
  const later = compute({ version: 1, kinds, items: { s: entry(skill, 'f1') } }, { kinds });
  assert.deepEqual([later.marks.get('a'), later.record.kinds], ['new', kinds]);
  // a host that names none: nothing changes in its records
  const cursor = compute(old);
  assert.deepEqual([cursor.marks.get('a'), 'kinds' in cursor.record], ['new', false]);
  assert.deepEqual(compute(first.record).record.kinds, kinds);
  assert.deepEqual(updates.baselineRecord([agent], fps, 'c2', kinds).kinds, kinds);
  assert.deepEqual(updates.mergeSeen(first.record, []).kinds, kinds);
  const seen = updates.mergeSeen(first.record, [{ id: 'a', previous: first.record.items.a, entry: entry(agent, 'f3') }]);
  assert.deepEqual([seen.kinds, seen.items.a.oid ?? seen.items.a.hash], [kinds, 'f3']);
});

test('a server is Cursor\'s or OpenCode\'s by its kind, not its path: a plugin can be named opencode', () => {
  const cursor = { id: 'opencode/mcp/a', kind: 'mcp', name: 'a', path: 'opencode/mcp.json' };
  const openCode = { id: 'p/mcp/a', kind: 'openCodeServer', name: 'a', path: 'p/opencode/mcp.json' };
  const texts = new Map([
    ['opencode/mcp.json', '{ "mcpServers": { "a": { "url": "u" } } }'],
    ['p/opencode/mcp.json', '{ "servers": { "a": { "type": "remote", "url": "u" } } }'],
  ]);
  const items = [cursor, openCode];
  assert.deepEqual([...updates.fingerprints(items, new Map(), texts).keys()], ['opencode/mcp/a', 'p/mcp/a']);
  assert.deepEqual(updates.mcpFilesOf(items), ['opencode/.mcp.json', 'opencode/mcp.json', 'p/opencode/mcp.json']);
});
