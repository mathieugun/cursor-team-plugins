'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const {
  holderName,
  legacyHolderName,
  resolveHolderDir,
  copyRootOf,
  syncCopy,
  markCopySynced,
  resolveConflict,
  conflictVersions,
  readCopyConflicts,
  unsentEdits,
  gcFiltered,
  isTempBuildName,
  hashCache,
  syncCopyLocked,
  createCopyRetry,
  flushPartialEntries,
  flushBlockMessage,
} = require('../lib/materialize');
const { removeTree, caseInsensitive } = require('../lib/fsUtil');
const { withLockSync, acquireLock, releaseLock } = require('../lib/lock');
const { spawnSync } = require('child_process');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');

function setup(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    name: 'p',
    skills: ['a', 'b'],
    rules: ['x.mdc', 'y.mdc'],
    extra: { 'hooks/z.md': 'agent', '.git/HEAD': 'ref: x' },
  });
  const plugin = readCatalog(repo).plugins[0];
  return { root, plugin };
}

const SKILL_A = 'skills/a/SKILL.md';
const FOUR = ['.cursor-plugin/plugin.json', 'rules/x.mdc', 'hooks/z.md', SKILL_A].sort();

function setupCopy(t) {
  return buildCopy(setup(t));
}

// The first sync of a partial copy of the plugin set up by `setup`, its holder below `parent`.
function buildCopy(f, parent = path.join(f.root, 'filtered')) {
  f.ids = ['p/skills/a', 'p/rules/x.mdc'];
  f.holder = path.join(parent, holderName(f.plugin, f.ids));
  f.first = syncCopy(f.plugin, f.ids, f.holder);
  f.copyRoot = f.first.copyRoot;
  f.manifest = () => JSON.parse(fs.readFileSync(path.join(f.holder, '.team-plugins-sync.json'), 'utf8'));
  f.note = path.join(f.holder, 'README.md');
  f.src = (rel) => path.join(f.plugin.dir, rel);
  f.cp = (rel) => path.join(f.copyRoot, rel);
  return f;
}

function setMtime(file, ms) {
  fs.utimesSync(file, ms / 1000, ms / 1000);
}

test('the first syncCopy copies only the selected children', (t) => {
  const f = setupCopy(t);
  // the copy keeps the plugin's folder name: Cursor names an extension plugin after its folder
  assert.equal(f.copyRoot, path.join(f.holder, 'p'));
  assert.deepEqual(f.first.actions, []);
  for (const rel of FOUR) {
    assert.ok(fs.existsSync(f.cp(rel)), rel);
  }
  for (const rel of ['skills/b', 'rules/y.mdc', '.git']) {
    assert.ok(!fs.existsSync(f.cp(rel)), rel);
  }
  assert.equal(f.manifest().version, 2);
  assert.deepEqual(Object.keys(f.manifest().files).sort(), FOUR);
  assert.deepEqual(f.manifest().conflicts, []);
  assert.deepEqual(f.first.conflicts, []);
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'filtered')).filter((n) => n.includes('.tmp-')), []);
});

test('the first sync writes the editing note beside the plugin and records its location', (t) => {
  const f = setup(t);
  f.plugin = { ...f.plugin, name: 'team-test:p', pluginName: 'p', repo: 'team-test' };
  f.plugin.children = f.plugin.children.map((c) => ({ ...c, id: `team-test:${c.id}` }));
  const ids = ['team-test:p/skills/a'];
  const holder = path.join(f.root, 'filtered', holderName(f.plugin, ids));
  writeFile(f.plugin.dir, 'README.md', 'readme from the source plugin');
  const { copyRoot } = syncCopy(f.plugin, ids, holder);
  const text = fs.readFileSync(path.join(holder, 'README.md'), 'utf8');
  assert.match(text, /^# Editing this plugin copy\n/);
  assert.ok(text.includes('plugin `p` from team repository `team-test`'));
  assert.ok(text.includes(f.plugin.dir));
  assert.match(text, /You can edit ordinary files directly in this copy\. Edit each file in one place only\./);
  assert.match(text, /Edit missing items in the source\. Keep scripts and supporting files inside the plugin\./);
  assert.match(text, /about a second while Cursor is open/);
  assert.match(text, /\*\*Conflicts\*\*/);
  assert.match(text, /\*\*Local changes\*\*.*\*\*Commit and push\*\*/);
  const { source, note } = JSON.parse(fs.readFileSync(path.join(holder, '.team-plugins-sync.json'), 'utf8'));
  assert.equal(source, path.resolve(f.plugin.dir));
  assert.equal(note, 'README.md');
  const copyReadme = path.join(copyRoot, 'README.md');
  assert.equal(fs.readFileSync(copyReadme, 'utf8'), 'readme from the source plugin');
  fs.writeFileSync(copyReadme, 'ordinary README edit');
  assert.deepEqual(syncCopy(f.plugin, ids, holder).actions, [{ action: 'toSource', rel: 'README.md' }]);
  assert.equal(fs.readFileSync(path.join(f.plugin.dir, 'README.md'), 'utf8'), 'ordinary README edit');
  assert.equal(fs.readFileSync(path.join(holder, note), 'utf8'), text);
});

test('a v2 record from an older build gains the note and pointers without changing the copy', (t) => {
  const f = setupCopy(t);
  const text = fs.readFileSync(f.note, 'utf8');
  const record = f.manifest();
  delete record.source;
  delete record.note;
  fs.writeFileSync(path.join(f.holder, '.team-plugins-sync.json'), JSON.stringify(record));
  fs.unlinkSync(f.note);
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, []);
  assert.equal(fs.readFileSync(f.note, 'utf8'), text);
  assert.equal(f.manifest().source, path.resolve(f.plugin.dir));
  assert.equal(f.manifest().note, 'README.md');
  assert.deepEqual(f.manifest().files, record.files);
  assert.ok(!fs.existsSync(f.src('README.md')));
  assert.ok(!fs.existsSync(f.cp('README.md')));
});

test('a failed atomic note write leaves a usable copy and retries on the next sync', (t) => {
  const f = setup(t);
  const rename = fs.renameSync;
  const failNote = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === 'README.md') {
      throw Object.assign(new Error('note target is busy'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  buildCopy(f);
  assert.deepEqual(f.first.notes, [{ rel: '', reason: `could not write the partial copy editing note at ${f.note}` }]);
  assert.ok(failNote.mock.calls.some(({ arguments: [from, to] }) =>
    path.basename(to) === 'README.md' && path.basename(from).startsWith('README.md.tmp-')
  ));
  assert.ok(!fs.existsSync(f.note));
  assert.deepEqual(fs.readdirSync(f.holder).filter((n) => n.includes('.tmp-')), []);
  failNote.mock.restore();
  fs.writeFileSync(f.cp(SKILL_A), 'edit after note failed');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.actions, [{ action: 'toSource', rel: SKILL_A }]);
  assert.ok(fs.existsSync(f.note));
  assert.equal(fs.readFileSync(f.src(SKILL_A), 'utf8'), 'edit after note failed');
});

test('holderName depends on the plugin and the selection only', (t) => {
  const { plugin } = setup(t);
  const ids = ['p/skills/a', 'p/rules/x.mdc'];
  const a = holderName(plugin, ids);
  assert.match(a, /^p-[0-9a-f]{12}$/);
  assert.equal(holderName(plugin, [...ids].reverse()), a);
  assert.notEqual(holderName(plugin, ['p/skills/a']), a);
  fs.appendFileSync(path.join(plugin.dir, 'skills', 'a', 'SKILL.md'), 'more text');
  assert.equal(holderName(plugin, ids), a);
  assert.equal(holderName({ ...plugin, projectBranch: '' }, ids), a);
  const stable = holderName({ ...plugin, projectBranch: 'stable' }, ids);
  const beta = holderName({ ...plugin, projectBranch: 'beta' }, ids);
  assert.notEqual(stable, a);
  assert.notEqual(stable, beta);
  assert.equal(holderName({ ...plugin, folder: path.basename(plugin.dir) }, ids), a);
  assert.notEqual(holderName({ ...plugin, folder: 'p-acme' }, ids), a);
  assert.notEqual(holderName({ ...plugin, dir: path.join(path.dirname(plugin.dir), 'other', 'p') }, ids), a);
});

test('an edit of the copy goes to the repository', (t) => {
  const f = setupCopy(t);
  fs.writeFileSync(f.cp(SKILL_A), 'edited by the agent');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toSource', rel: SKILL_A }]);
  assert.equal(fs.readFileSync(f.src(SKILL_A), 'utf8'), 'edited by the agent');
});

test('an edit of the repository goes to the copy', (t) => {
  const f = setupCopy(t);
  fs.writeFileSync(f.src(SKILL_A), 'edited by the team');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toCopy', rel: SKILL_A }]);
  assert.equal(fs.readFileSync(f.cp(SKILL_A), 'utf8'), 'edited by the team');
});

test('new files go both ways', (t) => {
  const f = setupCopy(t);
  writeFile(f.copyRoot, 'skills/a/notes.md', 'notes');
  let r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toSource', rel: 'skills/a/notes.md' }]);
  assert.equal(fs.readFileSync(f.src('skills/a/notes.md'), 'utf8'), 'notes');
  writeFile(f.plugin.dir, 'hooks/new.md', 'new');
  r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toCopy', rel: 'hooks/new.md' }]);
  assert.equal(fs.readFileSync(f.cp('hooks/new.md'), 'utf8'), 'new');
});

test('deletions go both ways', (t) => {
  const f = setupCopy(t);
  fs.rmSync(f.cp('hooks/z.md'));
  let r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'deletedInSource', rel: 'hooks/z.md' }]);
  assert.ok(!fs.existsSync(f.src('hooks/z.md')));
  assert.ok(!fs.existsSync(f.src('hooks')), 'the emptied folder is removed');
  fs.rmSync(f.src('rules/x.mdc'));
  r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'deletedInCopy', rel: 'rules/x.mdc' }]);
  assert.ok(!fs.existsSync(f.cp('rules/x.mdc')));
});

test('a second syncCopy with nothing changed writes nothing', (t) => {
  const f = setupCopy(t);
  const manifest = path.join(f.holder, '.team-plugins-sync.json');
  setMtime(manifest, Date.now() - 60000);
  setMtime(f.note, Date.now() - 60000);
  const before = fs.statSync(manifest).mtimeMs;
  const noteBefore = fs.statSync(f.note).mtimeMs;
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.equal(fs.statSync(manifest).mtimeMs, before);
  assert.equal(fs.statSync(f.note).mtimeMs, noteBefore);
});

test('after markCopySynced the repository wins every difference, in place', (t) => {
  // the repository was reset to the team version: the copy's edits must not flow back into it
  const f = setupCopy(t);
  fs.writeFileSync(f.cp(SKILL_A), 'edit already pushed to a branch');
  setMtime(f.cp(SKILL_A), Date.now() - 1000);
  writeFile(f.copyRoot, 'skills/a/notes.md', 'notes already pushed');
  assert.equal(markCopySynced(f.holder), true);
  assert.equal(f.manifest().source, path.resolve(f.plugin.dir));
  assert.equal(f.manifest().note, 'README.md');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [
    { action: 'toCopy', rel: SKILL_A },
    { action: 'deletedInCopy', rel: 'skills/a/notes.md' },
  ]);
  assert.equal(fs.readFileSync(f.cp(SKILL_A), 'utf8'), fs.readFileSync(f.src(SKILL_A), 'utf8'));
  assert.ok(!fs.existsSync(f.src('skills/a/notes.md')));
  assert.equal(markCopySynced(path.join(f.root, 'filtered', 'missing')), false);
});

test('children outside the selection are left alone', (t) => {
  const f = setupCopy(t);
  fs.writeFileSync(f.src('skills/b/SKILL.md'), 'changed');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.ok(!fs.existsSync(f.cp('skills/b')));
});

const S = (f, rel) => fs.readFileSync(f.src(rel), 'utf8');
const C = (f, rel) => fs.readFileSync(f.cp(rel), 'utf8');

function makeConflict(f) {
  fs.writeFileSync(f.src(SKILL_A), 'team');
  fs.writeFileSync(f.cp(SKILL_A), 'agent');
  return syncCopy(f.plugin, f.ids, f.holder);
}

test('both sides changed is a conflict that changes nothing', (t) => {
  const f = setupCopy(t);
  const r = makeConflict(f);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.conflicts, [{ rel: SKILL_A, source: f.src(SKILL_A), copy: f.cp(SKILL_A) }]);
  assert.equal(S(f, SKILL_A), 'team');
  assert.equal(C(f, SKILL_A), 'agent');
  assert.deepEqual(f.manifest().conflicts, [SKILL_A]);
  const again = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(again.actions, []);
  assert.deepEqual(again.conflicts, r.conflicts);
});

test('both sides changed the same way is not a conflict', (t) => {
  const f = setupCopy(t);
  fs.writeFileSync(f.src(SKILL_A), 'same');
  fs.writeFileSync(f.cp(SKILL_A), 'same');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.conflicts, []);
  assert.equal(f.manifest().files[SKILL_A], crypto.createHash('sha1').update('same').digest('hex'));
});

test('a deletion against an edit is a conflict', (t) => {
  const f = setupCopy(t);
  fs.rmSync(f.cp('hooks/z.md'));
  fs.writeFileSync(f.src('hooks/z.md'), 'team');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.conflicts.map((c) => c.rel), ['hooks/z.md']);
  assert.equal(S(f, 'hooks/z.md'), 'team');
});

for (const deleted of ['source', 'copy']) {
  test(`a conflict found without a record stays one when its ${deleted} file is deleted`, (t) => {
    const f = setupCopy(t);
    fs.rmSync(path.join(f.holder, '.team-plugins-sync.json'));
    assert.deepEqual(makeConflict(f).conflicts.map((c) => c.rel), [SKILL_A]);
    const [gone, kept] = deleted === 'source' ? [f.src(SKILL_A), f.cp(SKILL_A)] : [f.cp(SKILL_A), f.src(SKILL_A)];
    const text = fs.readFileSync(kept, 'utf8');
    fs.rmSync(gone);
    for (let i = 0; i < 2; i += 1) {
      const r = syncCopy(f.plugin, f.ids, f.holder);
      assert.deepEqual(r.actions, []);
      assert.deepEqual(r.conflicts.map((c) => c.rel), [SKILL_A]);
      assert.ok(!fs.existsSync(gone));
      assert.equal(fs.readFileSync(kept, 'utf8'), text);
    }
    resolveConflict(f.plugin, f.holder, SKILL_A, deleted, conflictVersions(f.plugin, f.holder, SKILL_A));
    assert.ok(!fs.existsSync(kept), 'the deletion was chosen');
    assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).conflicts, []);
  });
}

for (const managed of [false, true]) {
  for (const deleted of ['source', 'copy']) {
    test(`a file added on both sides stays in conflict when its ${deleted} file is deleted (${managed ? 'managed' : 'local'})`, (t) => {
      const ref = 'skills/a/new.md';
      const f = setup(t);
      f.plugin.managed = managed;
      buildCopy(f);
      fs.writeFileSync(f.src(ref), 'team');
      fs.writeFileSync(f.cp(ref), 'agent');
      assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).conflicts.map((c) => c.rel), [ref]);
      const [gone, kept] = deleted === 'source' ? [f.src(ref), f.cp(ref)] : [f.cp(ref), f.src(ref)];
      fs.rmSync(gone);
      for (let i = 0; i < 2; i += 1) {
        const r = syncCopy(f.plugin, f.ids, f.holder);
        assert.deepEqual(r.actions, []);
        assert.deepEqual(r.conflicts.map((c) => c.rel), [ref]);
        assert.ok(!fs.existsSync(gone));
        assert.ok(fs.existsSync(kept));
      }
    });
  }
}

test('resolveConflict keeps the repository version', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  const shown = conflictVersions(f.plugin, f.holder, SKILL_A);
  assert.deepEqual(resolveConflict(f.plugin, f.holder, SKILL_A, 'source', shown), {
    action: 'toCopy',
    rel: SKILL_A,
  });
  assert.equal(C(f, SKILL_A), 'team');
  assert.equal(f.manifest().source, path.resolve(f.plugin.dir));
  assert.equal(f.manifest().note, 'README.md');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(f.manifest().conflicts, []);
});

test('resolveConflict keeps the copy version', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  const shown = conflictVersions(f.plugin, f.holder, SKILL_A);
  assert.deepEqual(resolveConflict(f.plugin, f.holder, SKILL_A, 'copy', shown), {
    action: 'toSource',
    rel: SKILL_A,
  });
  assert.equal(S(f, SKILL_A), 'agent');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(f.manifest().conflicts, []);
});

// readFileSync throws `code` for the file `file` (compared resolved, case-insensitive on Windows); the hash cache is
// cleared so the file is read
function unreadableFile(t, file, code = 'EACCES') {
  const real = fs.readFileSync;
  const key = (p) => (process.platform === 'win32' ? path.resolve(String(p)).toLowerCase() : path.resolve(String(p)));
  hashCache.entries.clear();
  t.mock.method(fs, 'readFileSync', (p, ...rest) => {
    if (typeof p === 'string' && key(p) === key(file)) {
      throw Object.assign(new Error(`${code}: cannot open ${p}`), { code });
    }
    return real.call(fs, p, ...rest);
  });
}

test('a conflict side that can not be read is never taken for a deletion', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  // unreadable before the dialog: no versions to offer
  unreadableFile(t, f.cp(SKILL_A));
  assert.throws(
    () => conflictVersions(f.plugin, f.holder, SKILL_A),
    /the partial copy version of skills\/a\/SKILL\.md can't be read \(EACCES\)/,
  );
  t.mock.restoreAll();
  // unreadable between the dialog and the choice: Keep copy version refuses
  const shown = conflictVersions(f.plugin, f.holder, SKILL_A);
  unreadableFile(t, f.cp(SKILL_A));
  assert.throws(() => resolveConflict(f.plugin, f.holder, SKILL_A, 'copy', shown), /can't be read \(EACCES\)/);
  t.mock.restoreAll();
  assert.equal(S(f, SKILL_A), 'team');
  assert.equal(C(f, SKILL_A), 'agent');
  assert.deepEqual(f.manifest().conflicts, [SKILL_A]);
});

test('resolveConflict with the kept side deleted deletes the other', (t) => {
  const f = setupCopy(t);
  fs.rmSync(f.cp('hooks/z.md'));
  fs.writeFileSync(f.src('hooks/z.md'), 'team');
  syncCopy(f.plugin, f.ids, f.holder);
  const shown = conflictVersions(f.plugin, f.holder, 'hooks/z.md');
  assert.deepEqual(resolveConflict(f.plugin, f.holder, 'hooks/z.md', 'copy', shown), {
    action: 'deletedInSource',
    rel: 'hooks/z.md',
  });
  assert.ok(!fs.existsSync(f.src('hooks/z.md')));
  assert.throws(() => resolveConflict(f.plugin, f.holder, '../x', 'copy', shown));
  assert.throws(() => resolveConflict(f.plugin, f.holder, SKILL_A, 'both', shown));
});

const sha1 = (x) => crypto.createHash('sha1').update(x).digest('hex');

test('conflictVersions hashes both sides, null for a missing file', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  assert.deepEqual(conflictVersions(f.plugin, f.holder, SKILL_A), { source: sha1('team'), copy: sha1('agent') });
  fs.rmSync(f.cp(SKILL_A));
  assert.deepEqual(conflictVersions(f.plugin, f.holder, SKILL_A), { source: sha1('team'), copy: null });
  assert.throws(() => conflictVersions(f.plugin, f.holder, '../x'));
});

test('a stale conflict choice changes nothing', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  const shown = conflictVersions(f.plugin, f.holder, SKILL_A);
  // window A takes the repository version
  assert.deepEqual(resolveConflict(f.plugin, f.holder, SKILL_A, 'source', shown), {
    action: 'toCopy',
    rel: SKILL_A,
  });
  fs.writeFileSync(f.src(SKILL_A), 'newer');
  // window B still shows the old dialog and takes the copy version
  assert.deepEqual(resolveConflict(f.plugin, f.holder, SKILL_A, 'copy', shown), {
    changed: true,
    rel: SKILL_A,
  });
  assert.equal(S(f, SKILL_A), 'newer');
  assert.equal(C(f, SKILL_A), 'team');
});

test('a side edited after the choice was offered changes nothing', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  const shown = conflictVersions(f.plugin, f.holder, SKILL_A);
  fs.writeFileSync(f.cp(SKILL_A), 'agent2');
  assert.deepEqual(resolveConflict(f.plugin, f.holder, SKILL_A, 'source', shown), {
    changed: true,
    rel: SKILL_A,
  });
  assert.equal(C(f, SKILL_A), 'agent2');
  assert.equal(S(f, SKILL_A), 'team');
  assert.deepEqual(f.manifest().conflicts, [SKILL_A]);
});

test('resolveConflict without the versions shown throws', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  assert.throws(() => resolveConflict(f.plugin, f.holder, SKILL_A, 'source'));
});

test('a copy edit made after a push to a branch is not lost', (t) => {
  const f = setupCopy(t);
  fs.writeFileSync(f.cp('rules/x.mdc'), 'during push');
  // the clone goes back to the team version: a pushed file reverts
  fs.writeFileSync(f.src(SKILL_A), 'team version');
  // no markCopySynced: the pushed file takes the team version, the later edit reaches the clone
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.conflicts, []);
  assert.equal(C(f, SKILL_A), 'team version');
  assert.equal(S(f, 'rules/x.mdc'), 'during push');
});

// readdirSync throws `code` for the folder `dir` (compared resolved, case-insensitive on Windows)
function unreadable(t, dir, code = 'EACCES') {
  const real = fs.readdirSync;
  const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  t.mock.method(fs, 'readdirSync', (p, ...rest) => {
    if (key(p) === key(dir)) {
      throw Object.assign(new Error(`${code}: cannot read ${p}`), { code });
    }
    return real.call(fs, p, ...rest);
  });
}

test('an unreadable folder of the copy deletes nothing in the repository', (t) => {
  const f = setupCopy(t);
  const before = f.manifest().files;
  unreadable(t, f.cp('skills'));
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.ok(fs.existsSync(f.src(SKILL_A)));
  assert.deepEqual(r.skipped, [
    { rel: 'skills', reason: "folder can't be read in the partial copy (EACCES)", unreadable: true },
  ]);
  assert.equal(f.manifest().files[SKILL_A], before[SKILL_A]);
  t.mock.restoreAll();
  const again = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(again.actions, []);
  assert.deepEqual(again.conflicts, []);
  assert.equal(f.manifest().files[SKILL_A], before[SKILL_A]);
});

test('an unreadable folder of the repository deletes nothing in the copy', (t) => {
  const f = setupCopy(t);
  unreadable(t, f.src('skills'));
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.ok(fs.existsSync(f.cp(SKILL_A)));
  assert.deepEqual(r.skipped, [
    { rel: 'skills', reason: "folder can't be read in the repository (EACCES)", unreadable: true },
  ]);
  t.mock.restoreAll();
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, []);
});

test('an unreadable copy folder keeps everything', (t) => {
  const f = setupCopy(t);
  const before = f.manifest().files;
  unreadable(t, f.copyRoot);
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  for (const rel of FOUR) {
    assert.ok(fs.existsSync(f.src(rel)), rel);
  }
  assert.deepEqual(r.skipped, [
    { rel: '', reason: "folder can't be read in the partial copy (EACCES)", unreadable: true },
  ]);
  assert.deepEqual(f.manifest().files, before);
});

test('a plugin folder gone from the repository empties nothing', (t) => {
  const f = setupCopy(t);
  removeTree(f.plugin.dir);
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  for (const rel of FOUR) {
    assert.ok(fs.existsSync(f.cp(rel)), rel);
  }
  assert.deepEqual(r.skipped[0], {
    rel: '',
    reason: "folder can't be read in the repository (ENOENT)",
    unreadable: true,
  });
});

test('an edit below an unreadable folder waits', (t) => {
  const f = setupCopy(t);
  const original = S(f, SKILL_A);
  fs.writeFileSync(f.cp(SKILL_A), 'agent');
  unreadable(t, f.cp('skills'));
  syncCopy(f.plugin, f.ids, f.holder);
  assert.equal(S(f, SKILL_A), original);
  t.mock.restoreAll();
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, [{ action: 'toSource', rel: SKILL_A }]);
  assert.equal(S(f, SKILL_A), 'agent');
});

test('markCopySynced keeps the record below an unreadable folder', (t) => {
  const f = setupCopy(t);
  const before = f.manifest().files[SKILL_A];
  unreadable(t, f.cp('skills'));
  assert.equal(markCopySynced(f.holder), true);
  assert.equal(f.manifest().files[SKILL_A], before);
});

test('an unreadable record never deletes unsynced edits', (t) => {
  const f = setupCopy(t);
  fs.writeFileSync(f.cp(SKILL_A), 'agent');
  writeFile(f.copyRoot, 'skills/a/notes.md', 'notes');
  writeFile(f.plugin.dir, 'hooks/new.md', 'new');
  fs.writeFileSync(path.join(f.holder, '.team-plugins-sync.json'), '{"syncedAt":17');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [
    { action: 'toCopy', rel: 'hooks/new.md' },
    { action: 'toSource', rel: 'skills/a/notes.md' },
  ]);
  assert.deepEqual(r.conflicts.map((c) => c.rel), [SKILL_A]);
  assert.equal(C(f, SKILL_A), 'agent');
  assert.equal(f.manifest().version, 2);
  assert.equal(f.manifest().files[SKILL_A], '');
});

test('a v1 record is migrated', (t) => {
  const f = setupCopy(t);
  const now = Date.now();
  fs.writeFileSync(path.join(f.holder, '.team-plugins-sync.json'), JSON.stringify({ syncedAt: now, files: FOUR }));
  for (const rel of FOUR) {
    setMtime(f.cp(rel), now - 10000);
  }
  fs.writeFileSync(f.src(SKILL_A), 'team');
  fs.writeFileSync(f.cp('rules/x.mdc'), 'agent');
  fs.writeFileSync(f.src('rules/x.mdc'), 'team2');
  setMtime(f.cp('rules/x.mdc'), now + 10000);
  fs.rmSync(f.cp('hooks/z.md'));
  setMtime(f.src('hooks/z.md'), now - 10000);
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [
    { action: 'deletedInSource', rel: 'hooks/z.md' },
    { action: 'toCopy', rel: SKILL_A },
  ]);
  assert.deepEqual(r.conflicts.map((c) => c.rel), ['rules/x.mdc']);
  assert.equal(f.manifest().version, 2);
});

test('markCopySynced keeps conflicts', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  assert.equal(markCopySynced(f.holder), true);
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.conflicts.map((c) => c.rel), [SKILL_A]);
  assert.equal(C(f, SKILL_A), 'agent');
});

test('the record is written atomically', (t) => {
  const f = setupCopy(t);
  fs.writeFileSync(f.cp(SKILL_A), 'agent');
  const fd = fs.openSync(path.join(f.holder, '.team-plugins-sync.json'), 'r');
  try {
    syncCopy(f.plugin, f.ids, f.holder);
  } finally {
    fs.closeSync(fd);
  }
  assert.doesNotThrow(() => f.manifest());
  assert.deepEqual(fs.readdirSync(f.holder).filter((n) => n.includes('.tmp-')), []);
  // a stale record (the rename can fail on Windows while the record is open) is settled by content
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.conflicts, []);
});

test('gcFiltered removes only old unreferenced folders', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const keep = path.join(root, 'keep');
  const old = path.join(root, 'old');
  const young = path.join(root, 'young');
  for (const d of [keep, old, young]) {
    fs.mkdirSync(d);
  }
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  fs.utimesSync(keep, twoDaysAgo, twoDaysAgo);
  fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
  const removed = gcFiltered(root, [keep]);
  assert.deepEqual(removed, [old]);
  assert.ok(fs.existsSync(keep));
  assert.ok(fs.existsSync(young));
  assert.ok(!fs.existsSync(old));
});

// Links (junctions: a folder link needs no privilege on Windows)
const IDS = ['p/skills/a', 'p/rules/x.mdc'];

function junction(target, link) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, 'junction');
}

test('a partial copy selects nested actions by file and leaves out actions linked outside the plugin', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    extra: {
      'commands/build/keep.markdown': 'keep command',
      'commands/build/leave.txt': 'leave command',
      'agents/tools/keep.md': 'keep agent',
      'agents/tools/leave.mdc': 'leave agent',
    },
  });
  writeFile(repo, 'shared/outside.markdown', 'outside action');
  writeFile(repo, 'shared/readme.json', '{}');
  junction(path.join(repo, 'shared'), path.join(repo, 'p', 'commands', 'external'));
  const [plugin] = readCatalog(repo).plugins;
  assert.equal(plugin.children.length, 4);
  const ids = plugin.children.filter((c) => c.name.endsWith('/keep')).map((c) => c.id);
  const holder = path.join(root, 'filtered', holderName(plugin, ids));
  const result = syncCopy(plugin, ids, holder);
  const copied = (rel) => path.join(result.copyRoot, rel);
  assert.equal(fs.readFileSync(copied('commands/build/keep.markdown'), 'utf8'), 'keep command');
  assert.equal(fs.readFileSync(copied('agents/tools/keep.md'), 'utf8'), 'keep agent');
  assert.equal(fs.readFileSync(copied('commands/external/readme.json'), 'utf8'), '{}');
  for (const rel of ['commands/build/leave.txt', 'agents/tools/leave.mdc', 'commands/external/outside.markdown']) {
    assert.ok(!fs.existsSync(copied(rel)), rel);
  }
  assert.deepEqual(result.skipped, [{ rel: 'commands/external/outside.markdown', reason: 'link to a path outside the plugin folder' }]);
  fs.writeFileSync(copied('commands/build/keep.markdown'), 'edited command');
  const fresh = 'commands/external/new/deep.md';
  writeFile(result.copyRoot, fresh, 'new command');
  for (let i = 0; i < 2; i++) {
    const next = syncCopy(plugin, ids, holder);
    assert.ok(next.skipped.some((s) => s.rel === fresh && s.reason.includes('outside the plugin folder')));
    assert.equal(fs.readFileSync(copied(fresh), 'utf8'), 'new command');
    assert.ok(!fs.existsSync(path.join(repo, 'shared/new')));
  }
  assert.equal(fs.readFileSync(path.join(plugin.dir, 'commands/build/keep.markdown'), 'utf8'), 'edited command');
});

test('a reused copy drops unchanged external actions and preserves edited files without syncing back', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    skills: ['keep', 'leave'],
    extra: { 'agents/tools/kept.md': 'kept', 'agents/tools/removed.md': 'removed' },
  });
  writeFile(repo, 'shared/kept.md', 'outside version');
  writeFile(repo, 'shared/removed.md', 'outside version');
  const [plugin] = readCatalog(repo).plugins;
  const ids = plugin.children.filter((c) => c.name !== 'leave').map((c) => c.id);
  const holder = path.join(root, 'filtered', holderName(plugin, ids));
  const { copyRoot } = syncCopy(plugin, ids, holder);
  fs.writeFileSync(path.join(copyRoot, 'agents/tools/kept.md'), 'edited in copy');
  writeFile(plugin.dir, 'agents/tools/kept.md', 'edited in source');
  const rel = 'agents/tools/kept.md';
  assert.deepEqual(syncCopy(plugin, ids, holder).conflicts.map((c) => c.rel), [rel]);
  const shown = conflictVersions(plugin, holder, rel);
  const record = () => JSON.parse(fs.readFileSync(path.join(holder, '.team-plugins-sync.json'), 'utf8'));
  const base = record().files[rel];
  const tools = path.join(plugin.dir, 'agents', 'tools');
  fs.renameSync(tools, path.join(root, 'old-tools'));
  junction(path.join(repo, 'shared'), tools);
  const result = syncCopy(readCatalog(repo).plugins[0], ids, holder);
  assert.ok(!fs.existsSync(path.join(copyRoot, 'agents/tools/removed.md')));
  assert.equal(fs.readFileSync(path.join(copyRoot, 'agents/tools/kept.md'), 'utf8'), 'edited in copy');
  assert.equal(fs.readFileSync(path.join(repo, 'shared/kept.md'), 'utf8'), 'outside version');
  assert.ok(result.skipped.some((s) => s.rel === 'agents/tools/kept.md' && s.reason.includes('outside the plugin folder')));
  assert.deepEqual(record().conflicts, [rel]);
  assert.equal(record().files[rel], base);
  assert.throws(() => resolveConflict(plugin, holder, rel, 'copy', shown), /outside the plugin folder/);
  unreadable(t, path.join(copyRoot, 'agents', 'tools'));
  syncCopy(readCatalog(repo).plugins[0], ids, holder);
  t.mock.restoreAll();
  assert.deepEqual(record().conflicts, [rel]);
  assert.equal(record().files[rel], base);
  writeFile(copyRoot, rel, 'kept');
  syncCopy(readCatalog(repo).plugins[0], ids, holder);
  assert.ok(!fs.existsSync(path.join(copyRoot, rel)));
  assert.deepEqual(record().conflicts, []);
});

test('conflict resolution refuses a dangling command link and preserves the copy and record', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  const rel = 'commands/build/run.md';
  makePlugin(repo, 'p', { extra: { [rel]: 'base' } });
  const [plugin] = readCatalog(repo).plugins;
  const holder = path.join(root, 'holder');
  const ids = ['p/commands/build/run.md'];
  const { copyRoot } = syncCopy(plugin, ids, holder);
  const src = writeFile(plugin.dir, rel, 'repository edit');
  const copy = writeFile(copyRoot, rel, 'copy edit');
  assert.deepEqual(syncCopy(plugin, ids, holder).conflicts.map((c) => c.rel), [rel]);
  const shown = conflictVersions(plugin, holder, rel);
  const record = path.join(holder, '.team-plugins-sync.json');
  const before = fs.readFileSync(record, 'utf8');
  fs.unlinkSync(src);
  const target = path.join(repo, 'missing.md');
  try {
    fs.symlinkSync(target, src, 'file');
  } catch (err) {
    if (err.code === 'EPERM') return t.skip('file symlinks need privileges');
    throw err;
  }
  assert.throws(() => conflictVersions(plugin, holder, rel), /outside the plugin folder/);
  assert.throws(() => resolveConflict(plugin, holder, rel, 'copy', { ...shown, source: null }), /outside the plugin folder/);
  assert.ok(!fs.existsSync(target));
  assert.equal(fs.readFileSync(copy, 'utf8'), 'copy edit');
  assert.equal(fs.readFileSync(record, 'utf8'), before);
});

// setup() plus shared/l/SKILL.md at the repository root, outside the plugin, and p/skills/l linked to it
function setupLinked(t) {
  const f = setup(t);
  const repo = path.join(f.root, 'repo');
  writeFile(repo, 'shared/l/SKILL.md', '---\nname: l\ndescription: Skill l.\n---\nlinked\n');
  junction(path.join(repo, 'shared', 'l'), path.join(repo, 'p', 'skills', 'l'));
  f.repo = repo;
  f.plugin = readCatalog(repo).plugins[0];
  f.holder = path.join(f.root, 'filtered', holderName(f.plugin, IDS));
  return f;
}

function holderFor(f, ids) {
  return path.join(f.root, 'filtered', holderName(f.plugin, ids));
}

test('a linked folder inside the repository is copied as its content', (t) => {
  const f = setupLinked(t);
  const ids = ['p/skills/a', 'p/skills/l'];
  const holder = holderFor(f, ids);
  const first = syncCopy(f.plugin, ids, holder);
  const copyFile = path.join(first.copyRoot, 'skills', 'l', 'SKILL.md');
  assert.ok(fs.existsSync(copyFile));
  assert.equal(fs.lstatSync(path.join(first.copyRoot, 'skills', 'l')).isSymbolicLink(), false);
  assert.deepEqual(first.skipped, []);

  fs.writeFileSync(copyFile, 'edited in the copy');
  let r = syncCopy(f.plugin, ids, holder);
  assert.ok(r.actions.some((a) => a.action === 'toSource' && a.rel === 'skills/l/SKILL.md'));
  assert.equal(fs.readFileSync(path.join(f.repo, 'shared', 'l', 'SKILL.md'), 'utf8'), 'edited in the copy');

  fs.rmSync(copyFile);
  r = syncCopy(f.plugin, ids, holder);
  assert.ok(r.actions.some((a) => a.action === 'deletedInSource' && a.rel === 'skills/l/SKILL.md'));
  assert.ok(!fs.existsSync(path.join(f.repo, 'shared', 'l', 'SKILL.md')));
  assert.equal(fs.lstatSync(path.join(f.plugin.dir, 'skills', 'l')).isSymbolicLink(), true, 'the link survives');
});

test('a link outside the repository is left out and reported', (t) => {
  const f = setup(t);
  const outside = writeFile(f.root, 'outside/x.txt', 'outside');
  junction(path.join(f.root, 'outside'), path.join(f.plugin.dir, 'assets'));
  const holder = holderFor(f, IDS);
  const reason = 'link to a path outside the repository';
  const first = syncCopy(f.plugin, IDS, holder);
  assert.deepEqual(first.skipped, [{ rel: 'assets', reason }]);
  assert.ok(!fs.existsSync(path.join(first.copyRoot, 'assets')));
  const second = syncCopy(f.plugin, IDS, holder);
  assert.deepEqual(second.skipped, [{ rel: 'assets', reason }]);
  assert.ok(!second.actions.some((a) => a.rel.startsWith('assets')));
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside');
});

test('a broken link is left out', (t) => {
  const f = setup(t);
  writeFile(f.root, 'tmpdir/x.txt', 'x');
  junction(path.join(f.root, 'tmpdir'), path.join(f.plugin.dir, 'gone'));
  removeTree(path.join(f.root, 'tmpdir'));
  const r = syncCopy(f.plugin, IDS, holderFor(f, IDS));
  assert.deepEqual(r.skipped, [{ rel: 'gone', reason: 'broken link' }]);
});

test('a link loop is left out', (t) => {
  const f = setup(t);
  const loop = path.join(f.plugin.dir, 'hooks', 'loop');
  junction(f.plugin.dir, loop);
  try {
    const r = syncCopy(f.plugin, IDS, holderFor(f, IDS));
    assert.deepEqual(r.skipped, [{ rel: 'hooks/loop', reason: 'link loop' }]);
    assert.ok(fs.existsSync(path.join(r.copyRoot, 'hooks', 'z.md')));
  } finally {
    // removes the link only (a junction on Windows, a symlink elsewhere): the cleanup of the temporary folder can't
    // follow a loop
    if (process.platform === 'win32') {
      fs.rmdirSync(loop);
    } else {
      fs.unlinkSync(loop);
    }
  }
});

test('a link inside the copy is never synced', (t) => {
  const f = setup(t);
  const holder = holderFor(f, IDS);
  const first = syncCopy(f.plugin, IDS, holder);
  writeFile(f.root, 'outside/x.txt', 'outside');
  junction(path.join(f.root, 'outside'), path.join(first.copyRoot, 'extra'));
  const r = syncCopy(f.plugin, IDS, holder);
  assert.ok(r.skipped.some((s) => s.rel === 'extra' && s.reason === 'link in the partial copy'));
  assert.ok(!fs.existsSync(path.join(f.plugin.dir, 'extra')));
  assert.deepEqual(r.actions, []);
});

test('an unselected linked skill is not reported', (t) => {
  const f = setupLinked(t);
  const ids = ['p/skills/a'];
  const r = syncCopy(f.plugin, ids, holderFor(f, ids));
  assert.ok(!fs.existsSync(path.join(r.copyRoot, 'skills', 'l')));
  assert.deepEqual(r.skipped, []);
});

const NOT_SELECTED = 'not in the selection: never copied to the repository';

test('a file at an excluded path in the copy never reaches the repository', (t) => {
  const f = setupCopy(t);
  const original = {
    b: fs.readFileSync(f.src('skills/b/SKILL.md'), 'utf8'),
    y: fs.readFileSync(f.src('rules/y.mdc'), 'utf8'),
  };
  fs.mkdirSync(path.dirname(f.cp('skills/b/SKILL.md')), { recursive: true });
  fs.writeFileSync(f.cp('skills/b/SKILL.md'), 'AGENT');
  fs.writeFileSync(f.cp('rules/y.mdc'), 'AGENT RULE');
  for (let i = 0; i < 2; i++) {
    const r = syncCopy(f.plugin, f.ids, f.holder);
    assert.deepEqual(r.actions, []);
    assert.deepEqual(r.conflicts, []);
    assert.equal(fs.readFileSync(f.src('skills/b/SKILL.md'), 'utf8'), original.b);
    assert.equal(fs.readFileSync(f.src('rules/y.mdc'), 'utf8'), original.y);
    assert.equal(fs.readFileSync(f.cp('skills/b/SKILL.md'), 'utf8'), 'AGENT');
    assert.equal(fs.readFileSync(f.cp('rules/y.mdc'), 'utf8'), 'AGENT RULE');
    assert.ok(r.skipped.some((s) => s.rel === 'rules/y.mdc' && s.reason === NOT_SELECTED));
    assert.ok(r.skipped.some((s) => s.rel === 'skills/b/SKILL.md' && s.reason === NOT_SELECTED));
    assert.ok(!('skills/b/SKILL.md' in f.manifest().files));
    assert.ok(!('rules/y.mdc' in f.manifest().files));
  }
});

test('a new skill of the copy goes to the repository, then leaves the copy when it is not selected', (t) => {
  const f = setupCopy(t);
  fs.mkdirSync(path.dirname(f.cp('skills/c/SKILL.md')), { recursive: true });
  fs.writeFileSync(f.cp('skills/c/SKILL.md'), '---\ndescription: C\n---\n');
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, [{ action: 'toSource', rel: 'skills/c/SKILL.md' }]);
  const plugin = readCatalog(path.join(f.root, 'repo')).plugins[0];
  assert.ok(plugin.children.some((c) => c.id === 'p/skills/c'));
  assert.deepEqual(syncCopy(plugin, f.ids, f.holder).actions, [{ action: 'deletedInCopy', rel: 'skills/c/SKILL.md' }]);
  assert.ok(fs.existsSync(f.src('skills/c/SKILL.md')));
  assert.ok(!fs.existsSync(f.cp('skills/c/SKILL.md')));
});

test('a new skill of the copy edited after the sync stays in the copy when it is not selected', (t) => {
  const f = setupCopy(t);
  fs.mkdirSync(path.dirname(f.cp('skills/c/SKILL.md')), { recursive: true });
  fs.writeFileSync(f.cp('skills/c/SKILL.md'), '---\ndescription: C\n---\n');
  syncCopy(f.plugin, f.ids, f.holder);
  fs.writeFileSync(f.cp('skills/c/SKILL.md'), 'EDIT2');
  const plugin = readCatalog(path.join(f.root, 'repo')).plugins[0];
  const r = syncCopy(plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.equal(fs.readFileSync(f.src('skills/c/SKILL.md'), 'utf8'), '---\ndescription: C\n---\n');
  assert.equal(fs.readFileSync(f.cp('skills/c/SKILL.md'), 'utf8'), 'EDIT2');
  assert.ok(r.skipped.some((s) => s.rel === 'skills/c/SKILL.md' && s.reason === NOT_SELECTED));
});

test('holderName makes a safe folder name', (t) => {
  const { root, plugin } = setup(t);
  const ids = ['p/skills/a'];
  const filtered = path.join(root, 'filtered');
  assert.match(holderName({ ...plugin, name: 'a/b:c\\..' }, ids), /^a_b_c_\.\.-[0-9a-f]{12}$/);
  const evil = holderName({ ...plugin, name: '../../evil' }, ids);
  assert.match(evil, /^\.\._\.\._evil-[0-9a-f]{12}$/);
  assert.equal(path.dirname(path.join(filtered, evil)), filtered);
  const long = holderName({ ...plugin, name: 'x'.repeat(200) }, ids);
  assert.equal(long.slice(0, long.lastIndexOf('-')).length, 64);
  assert.notEqual(holderName({ ...plugin, name: 'a/b' }, ids), holderName({ ...plugin, name: 'a:b' }, ids));
});

test('a plugin name with path characters gets a working copy', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', { name: 'team:review/x', skills: ['a', 'b'] });
  const plugin = readCatalog(repo).plugins[0];
  const ids = ['team:review/x/skills/a'];
  const holder = path.join(root, 'filtered', holderName(plugin, ids));
  const r = syncCopy(plugin, ids, holder);
  assert.ok(fs.existsSync(r.copyRoot));
  assert.equal(path.dirname(holder), path.join(root, 'filtered'));
  assert.ok(fs.existsSync(path.join(r.copyRoot, 'skills/a/SKILL.md')));
  assert.ok(!fs.existsSync(path.join(r.copyRoot, 'skills/b')));
});

function cacheAll(t) {
  hashCache.racyMs = -Infinity;
  t.after(() => {
    hashCache.racyMs = 2000;
    hashCache.entries.clear();
  });
}

test('unchanged files are not read again', (t) => {
  cacheAll(t);
  const f = setupCopy(t);
  syncCopy(f.plugin, f.ids, f.holder);
  const real = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = (p, ...rest) => {
    // Both sides' plugin files stay cached. The sync still reads its holder metadata.
    if (path.dirname(p) !== f.holder) {
      reads++;
    }
    return real(p, ...rest);
  };
  try {
    assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, []);
  } finally {
    fs.readFileSync = real;
  }
  assert.equal(reads, 0);
  fs.writeFileSync(f.cp(SKILL_A), 'a longer edit by the agent');
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, [{ action: 'toSource', rel: SKILL_A }]);
});

test('a file changed in the last 2 seconds is not cached', (t) => {
  hashCache.entries.clear();
  t.after(() => hashCache.entries.clear());
  setupCopy(t);
  assert.equal(hashCache.entries.size, 0);
});

test("the sync's own writes are forgotten", (t) => {
  cacheAll(t);
  const f = setupCopy(t);
  syncCopy(f.plugin, f.ids, f.holder);
  fs.writeFileSync(f.src(SKILL_A), 'team edit');
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, [{ action: 'toCopy', rel: SKILL_A }]);
  assert.equal(hashCache.entries.has(path.resolve(f.cp(SKILL_A))), false);
});

test('a source changed while a copy is built goes to the copy, never back to the source', (t) => {
  const f = setup(t);
  const srcA = path.join(f.plugin.dir, SKILL_A);
  fs.writeFileSync(srcA, 'old');
  const ids = ['p/skills/a'];
  const holder = path.join(f.root, 'filtered', holderName(f.plugin, ids));
  const real = fs.copyFileSync;
  fs.copyFileSync = (from, to, ...rest) => {
    real(from, to, ...rest);
    if (path.resolve(from) === path.resolve(srcA)) {
      fs.writeFileSync(srcA, 'team update'); // the team's update lands right after the file was copied
    }
  };
  try {
    syncCopy(f.plugin, ids, holder);
  } finally {
    fs.copyFileSync = real;
  }
  const second = syncCopy(f.plugin, ids, holder);
  assert.deepEqual(second.actions, [{ action: 'toCopy', rel: SKILL_A }]);
  assert.equal(fs.readFileSync(srcA, 'utf8'), 'team update');
  assert.equal(fs.readFileSync(path.join(second.copyRoot, SKILL_A), 'utf8'), 'team update');
});

test('a renamed plugin keeps its copy under its new folder name, both ways', (t) => {
  const f = setup(t);
  const plugin = { ...f.plugin, folder: 'p-two' };
  const ids = ['p/skills/a', 'p/rules/x.mdc'];
  const holder = path.join(f.root, 'filtered', holderName(plugin, ids));
  const first = syncCopy(plugin, ids, holder);
  assert.equal(first.copyRoot, path.join(holder, 'p-two'));
  assert.equal(copyRootOf(plugin, holder), first.copyRoot);
  assert.ok(fs.existsSync(path.join(holder, 'p-two', SKILL_A)));
  assert.ok(!fs.existsSync(path.join(holder, 'p')));
  assert.deepEqual(fs.readdirSync(holder).filter((n) => n.includes('.tmp-')), []);

  fs.writeFileSync(path.join(first.copyRoot, SKILL_A), 'edited in the copy');
  const second = syncCopy(plugin, ids, holder);
  assert.deepEqual(second.actions, [{ action: 'toSource', rel: SKILL_A }]);
  assert.equal(fs.readFileSync(path.join(plugin.dir, SKILL_A), 'utf8'), 'edited in the copy');
  fs.writeFileSync(path.join(plugin.dir, SKILL_A), 'edited in the repository');
  assert.deepEqual(syncCopy(plugin, ids, holder).actions, [{ action: 'toCopy', rel: SKILL_A }]);
  assert.equal(fs.readFileSync(path.join(first.copyRoot, SKILL_A), 'utf8'), 'edited in the repository');
});

test('copyRootOf uses the renamed folder', () => {
  const H = path.join(path.sep, 'h');
  assert.equal(copyRootOf({ dir: '/x/review', folder: 'review-two' }, H), path.join(H, 'review-two'));
  assert.equal(copyRootOf({ dir: '/x/review' }, H), path.join(H, 'review'));
});

// ---- MCP servers, commands and agents in a partial copy ----

const MCP_REASON = 'MCP servers left out of the selection: an edit in the copy never reaches the repository';
const MCP_SOURCE = '{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}';
const ALL_IDS = ['p/skills/s', 'p/commands/c.md', 'p/agents/g.md', 'p/mcp/a', 'p/mcp/b'];
const A_ONLY_IDS = ['p/skills/s', 'p/commands/c.md', 'p/agents/g.md', 'p/mcp/a'];

function mcpSetup(t, ids) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    name: 'p',
    skills: ['s'],
    extra: { 'commands/c.md': 'command', 'agents/g.md': 'agent', 'mcp.json': MCP_SOURCE },
  });
  const f = { root, repo, ids };
  f.plugin = readCatalog(repo).plugins[0];
  f.holder = path.join(root, 'filtered', holderName(f.plugin, ids));
  f.first = syncCopy(f.plugin, ids, f.holder);
  f.copyRoot = f.first.copyRoot;
  f.src = (rel) => path.join(f.plugin.dir, rel);
  f.cp = (rel) => path.join(f.copyRoot, rel);
  return f;
}

const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('the editing note omits a kept filtered MCP file whose source was deleted before the catalog refreshed', (t) => {
  const f = mcpSetup(t, ['p/mcp/a']);
  const note = path.join(f.holder, 'README.md');
  assert.ok(fs.readFileSync(note, 'utf8').includes('- `mcp.json`'));
  fs.writeFileSync(f.cp('mcp.json'), 'local edit');
  fs.unlinkSync(f.src('mcp.json'));

  const result = syncCopy(f.plugin, f.ids, f.holder);
  assert.ok(result.skipped.some(({ rel }) => rel === 'mcp.json'));
  assert.equal(fs.readFileSync(f.cp('mcp.json'), 'utf8'), 'local edit');
  assert.ok(!fs.existsSync(f.src('mcp.json')));
  assert.ok(!fs.readFileSync(note, 'utf8').includes('- `mcp.json`'));
});

test('the editing note lists the current one-way files and keeps their copy edits out of the source', (t) => {
  const { root, plugin } = setup(t);
  const manifest = '.cursor-plugin/plugin.json';
  const hookFile = 'hooks/hooks.json';
  const hookConfig = { version: 1, hooks: { afterFileEdit: [{ command: 'echo hook' }] } };
  writeFile(plugin.dir, manifest, JSON.stringify({ name: 'p', hooks: hookConfig }));
  writeFile(plugin.dir, hookFile, JSON.stringify({ ...hookConfig, extra: true }));
  writeFile(plugin.dir, 'mcp.json', MCP_SOURCE);
  writeFile(plugin.dir, '.mcp.json', '{"mcpServers":{"c":{"command":"z"}}}');
  const ids = ['p/skills/a', 'p/mcp/a'];
  const holder = path.join(root, 'filtered', 'one-way');
  const sync = () => syncCopy(readCatalog(plugin.repoDir).plugins[0], ids, holder, true);
  const generated = () => fs.readFileSync(path.join(holder, 'README.md'), 'utf8').split('\n').filter((line) => line.startsWith('- '));
  const { copyRoot } = sync();
  assert.deepEqual(generated(), ['- `.cursor-plugin/plugin.json`', '- `hooks/hooks.json`', '- `mcp.json`']);
  assert.ok(!fs.existsSync(path.join(copyRoot, '.mcp.json')));
  const copyMcp = path.join(copyRoot, 'mcp.json');
  const filtered = fs.readFileSync(copyMcp, 'utf8');
  const edited = '{"mcpServers":{"a":{"command":"edited"}}}';
  fs.writeFileSync(copyMcp, edited);
  sync();
  assert.deepEqual(generated(), ['- `.cursor-plugin/plugin.json`', '- `hooks/hooks.json`', '- `mcp.json`']);
  assert.equal(fs.readFileSync(copyMcp, 'utf8'), edited);
  assert.equal(fs.readFileSync(path.join(plugin.dir, 'mcp.json'), 'utf8'), MCP_SOURCE);

  fs.writeFileSync(copyMcp, filtered);
  writeFile(plugin.dir, manifest, JSON.stringify({ name: 'p' }));
  writeFile(plugin.dir, hookFile, JSON.stringify(hookConfig));
  assert.equal(sync().copyRoot, copyRoot);
  assert.deepEqual(generated(), ['- `mcp.json`']);
  assert.ok(!fs.existsSync(path.join(copyRoot, hookFile)));
  assert.deepEqual(readJsonFile(path.join(copyRoot, manifest)), { name: 'p' });

  writeFile(plugin.dir, 'mcp.json', '{"mcpServers":{"a":{"command":"x"}}}');
  sync();
  assert.deepEqual(generated(), []);
});

test('an unselected command and agent are left out of the copy', (t) => {
  const f = mcpSetup(t, ALL_IDS.filter((id) => !id.includes('/commands/') && !id.includes('/agents/')));
  assert.ok(fs.existsSync(f.cp('skills/s/SKILL.md')));
  assert.equal(fs.readFileSync(f.cp('mcp.json'), 'utf8'), MCP_SOURCE);
  assert.ok(!fs.existsSync(f.cp('commands/c.md')));
  assert.ok(!fs.existsSync(f.cp('agents/g.md')));
});

test('a left-out MCP server is removed from the copy file', (t) => {
  const f = mcpSetup(t, A_ONLY_IDS);
  assert.deepEqual(readJsonFile(f.cp('mcp.json')), { mcpServers: { a: { command: 'x' } } });
  assert.ok(fs.existsSync(f.cp('commands/c.md')));
  assert.ok(fs.existsSync(f.cp('agents/g.md')));
  assert.equal(fs.readFileSync(f.src('mcp.json'), 'utf8'), MCP_SOURCE);
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.skipped, []);
});

test('every server of a file left out drops the file', (t) => {
  const f = mcpSetup(t, ['p/skills/s']);
  assert.ok(!fs.existsSync(f.cp('mcp.json')));
  assert.ok(fs.existsSync(f.cp('skills/s/SKILL.md')));
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).actions, []);
  assert.equal(fs.readFileSync(f.src('mcp.json'), 'utf8'), MCP_SOURCE);
});

test('a source change regenerates the filtered file', (t) => {
  const f = mcpSetup(t, A_ONLY_IDS);
  fs.writeFileSync(f.src('mcp.json'), '{"mcpServers":{"a":{"command":"x2"},"b":{"command":"y"},"c":{"command":"z"}}}');
  const plugin = readCatalog(f.repo).plugins[0];
  const r = syncCopy(plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toCopy', rel: 'mcp.json' }]);
  assert.deepEqual(readJsonFile(f.cp('mcp.json')), { mcpServers: { a: { command: 'x2' } } });
  assert.deepEqual(syncCopy(plugin, f.ids, f.holder).actions, []);
});

test('an edit of the filtered file in the copy never reaches the repository', (t) => {
  const f = mcpSetup(t, A_ONLY_IDS);
  fs.writeFileSync(f.cp('mcp.json'), '{"mcpServers":{"a":{"command":"edited"}}}');
  for (let i = 0; i < 2; i++) {
    const r = syncCopy(f.plugin, f.ids, f.holder);
    assert.equal(fs.readFileSync(f.src('mcp.json'), 'utf8'), MCP_SOURCE);
    assert.equal(fs.readFileSync(f.cp('mcp.json'), 'utf8'), '{"mcpServers":{"a":{"command":"edited"}}}');
    assert.deepEqual(r.skipped, [{ rel: 'mcp.json', reason: MCP_REASON }]);
    assert.deepEqual(r.actions, []);
    assert.deepEqual(r.conflicts, []);
  }
});

test('a filtered file deleted in the copy is written again', (t) => {
  const f = mcpSetup(t, A_ONLY_IDS);
  fs.rmSync(f.cp('mcp.json'));
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toCopy', rel: 'mcp.json' }]);
  assert.deepEqual(readJsonFile(f.cp('mcp.json')), { mcpServers: { a: { command: 'x' } } });
  assert.ok(fs.existsSync(f.src('mcp.json')));
});

test('a filtered file deleted in the repository leaves the copy', (t) => {
  const f = mcpSetup(t, A_ONLY_IDS);
  fs.rmSync(f.src('mcp.json'));
  // the plugin object from before the deletion still lists the file: the "source missing" branch
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'deletedInCopy', rel: 'mcp.json' }]);
  assert.ok(!fs.existsSync(f.cp('mcp.json')));
});

test('after markCopySynced the filtered file is regenerated', (t) => {
  const f = mcpSetup(t, A_ONLY_IDS);
  fs.writeFileSync(f.cp('mcp.json'), '{"mcpServers":{"a":{"command":"edited"}}}');
  assert.equal(markCopySynced(f.holder), true);
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toCopy', rel: 'mcp.json' }]);
  assert.deepEqual(readJsonFile(f.cp('mcp.json')), { mcpServers: { a: { command: 'x' } } });
});

// A case-only rename goes through an intermediate name (a direct rename may be a no-op on Windows).
function renameCase(from, to) {
  const mid = `${from}-intermediate`;
  fs.renameSync(from, mid);
  fs.renameSync(mid, to);
}

const names = (dir) => fs.readdirSync(dir).sort();
const recordKeys = (f) => Object.keys(f.manifest().files);

test('a case-only rename of a copy file is carried to the repository', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  const text = S(f, 'rules/x.mdc');
  renameCase(f.cp('rules/x.mdc'), f.cp('rules/X.mdc'));
  for (const round of [1, 2]) {
    const r = syncCopy(f.plugin, f.ids, f.holder);
    assert.deepEqual(r.actions, round === 1 ? [{ action: 'renamedInSource', rel: 'rules/X.mdc' }] : []);
    assert.deepEqual(r.notes, []);
    assert.deepEqual(names(f.src('rules')), ['X.mdc', 'y.mdc']);
    assert.deepEqual(names(f.cp('rules')), ['X.mdc']);
    assert.equal(S(f, 'rules/x.mdc'), text);
    assert.equal(C(f, 'rules/x.mdc'), text);
    assert.ok(recordKeys(f).includes('rules/X.mdc'));
    assert.ok(!recordKeys(f).includes('rules/x.mdc'));
  }
});

test('a case-only rename of a copy folder is carried to the repository', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  const text = S(f, 'rules/x.mdc');
  renameCase(f.cp('rules'), f.cp('Rules'));
  for (let round = 1; round <= 2; round++) {
    const r = syncCopy(f.plugin, f.ids, f.holder);
    assert.deepEqual(r.conflicts, []);
    assert.ok(names(f.plugin.dir).includes('Rules'));
    assert.ok(!names(f.plugin.dir).includes('rules'));
    assert.ok(names(f.copyRoot).includes('Rules'));
    assert.equal(S(f, 'rules/x.mdc'), text);
    assert.equal(C(f, 'rules/x.mdc'), text);
    assert.deepEqual(names(f.src('rules')), ['x.mdc', 'y.mdc']);
    assert.deepEqual(names(f.cp('rules')), ['x.mdc']);
  }
});

test('a case-only rename in the repository is carried to the copy', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  const text = S(f, 'rules/x.mdc');
  renameCase(f.src('rules/x.mdc'), f.src('rules/X.mdc'));
  for (const round of [1, 2]) {
    const r = syncCopy(f.plugin, f.ids, f.holder);
    assert.deepEqual(r.actions, round === 1 ? [{ action: 'renamedInCopy', rel: 'rules/X.mdc' }] : []);
    assert.deepEqual(names(f.cp('rules')), ['X.mdc']);
    assert.deepEqual(names(f.src('rules')), ['X.mdc', 'y.mdc']);
    assert.equal(S(f, 'rules/x.mdc'), text);
    assert.equal(C(f, 'rules/x.mdc'), text);
  }
});

test('an unreadable folder in another case deletes nothing, and the spelling is carried once it can be read', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  const text = S(f, 'rules/x.mdc');
  const before = f.manifest().files['rules/x.mdc'];
  renameCase(f.cp('rules'), f.cp('Rules'));
  unreadable(t, f.cp('Rules'));
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.ok(r.skipped.some((s) => s.rel === 'Rules' && s.unreadable));
  assert.equal(S(f, 'rules/x.mdc'), text);
  assert.equal(C(f, 'rules/x.mdc'), text);
  assert.equal(f.manifest().files['rules/x.mdc'], before);
  t.mock.restoreAll();
  const again = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(again.actions, [{ action: 'renamedInSource', rel: 'Rules/x.mdc' }]);
  assert.deepEqual(names(f.src('rules')), ['x.mdc', 'y.mdc']);
  assert.ok(names(f.plugin.dir).includes('Rules'));
  assert.equal(S(f, 'rules/x.mdc'), text);
  assert.equal(C(f, 'rules/x.mdc'), text);
});

test('a spelling that differs on both sides from the record is reported, not renamed', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  const text = S(f, 'rules/x.mdc');
  renameCase(f.cp('rules'), f.cp('Rules'));
  renameCase(f.src('rules/x.mdc'), f.src('rules/X.mdc'));
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.notes, [
    {
      rel: 'Rules/x.mdc',
      reason: 'spelled rules/X.mdc in the repository and Rules/x.mdc in the partial copy: rename one of them so both match',
    },
  ]);
  assert.deepEqual(names(f.src('rules')), ['X.mdc', 'y.mdc']);
  assert.ok(names(f.copyRoot).includes('Rules'));
  assert.equal(S(f, 'rules/x.mdc'), text);
  assert.equal(C(f, 'rules/x.mdc'), text);
});

test('a copy file renamed in case and edited reaches the repository under its new spelling', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  renameCase(f.cp('rules/x.mdc'), f.cp('rules/X.mdc'));
  fs.writeFileSync(f.cp('rules/X.mdc'), 'edited');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [
    { action: 'renamedInSource', rel: 'rules/X.mdc' },
    { action: 'toSource', rel: 'rules/X.mdc' },
  ]);
  assert.deepEqual(names(f.src('rules')), ['X.mdc', 'y.mdc']);
  assert.equal(S(f, 'rules/X.mdc'), 'edited');
});

test('on a case-sensitive filesystem two names that differ only in case stay two files', (t) => {
  const f = setup(t);
  if (caseInsensitive(f.root)) {
    return t.skip('case-insensitive filesystem');
  }
  writeFile(f.plugin.dir, 'skills/a/n.txt', 'lower');
  writeFile(f.plugin.dir, 'skills/a/N.txt', 'upper');
  buildCopy(f);
  for (let round = 1; round <= 2; round++) {
    const r = syncCopy(f.plugin, f.ids, f.holder);
    assert.deepEqual(r.notes, []);
    assert.deepEqual(r.skipped, []);
    assert.equal(C(f, 'skills/a/n.txt'), 'lower');
    assert.equal(C(f, 'skills/a/N.txt'), 'upper');
  }
  fs.writeFileSync(f.cp('skills/a/N.txt'), 'upper edited');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, [{ action: 'toSource', rel: 'skills/a/N.txt' }]);
  assert.equal(S(f, 'skills/a/N.txt'), 'upper edited');
  assert.equal(S(f, 'skills/a/n.txt'), 'lower');
});

// A new folder that looks names up with case (on Windows through fsutil's per-folder flag, inherited by the folders
// created in it; elsewhere a temp folder usually is one), or null.
function caseSensitiveDir(t) {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  if (process.platform === 'win32') {
    const r = spawnSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', dir, 'enable'], { encoding: 'utf8' });
    if (r.error || r.status !== 0) {
      return null;
    }
  }
  writeFile(dir, 'marker.txt', 'x');
  return fs.existsSync(path.join(dir, 'MARKER.TXT')) ? null : dir;
}

test('caseInsensitive judges a folder by the names inside it, not by its parent', (t) => {
  if (process.platform !== 'win32') {
    return t.skip('needs a case-sensitive folder inside a case-insensitive one (Windows)');
  }
  const dir = caseSensitiveDir(t);
  if (!dir || !caseInsensitive(path.dirname(dir))) {
    return t.skip('needs a case-sensitive folder inside a case-insensitive one');
  }
  assert.equal(caseInsensitive(dir), false);
});

// A plugin repository that looks names up without case and a partial copy in a folder that does not, or null.
function mixedCopy(t) {
  const f = setup(t);
  const sensitive = caseSensitiveDir(t);
  if (!sensitive || !caseInsensitive(f.plugin.dir)) {
    return null;
  }
  return buildCopy(f, sensitive);
}

test('Keep copy version finds the copy file spelled in another case when only the repository ignores case', (t) => {
  const f = mixedCopy(t);
  if (!f) {
    return t.skip('needs a case-insensitive repository and a case-sensitive copy folder');
  }
  writeFile(f.plugin.dir, 'skills/a/Example.txt', 'base');
  syncCopy(f.plugin, f.ids, f.holder);
  fs.renameSync(f.cp('skills/a/Example.txt'), f.cp('skills/a/example.txt'));
  fs.writeFileSync(f.cp('skills/a/example.txt'), 'copy edit');
  fs.writeFileSync(f.src('skills/a/Example.txt'), 'repository edit');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(
    r.conflicts.map((c) => c.rel),
    ['skills/a/Example.txt'],
  );
  const shown = conflictVersions(f.plugin, f.holder, 'skills/a/Example.txt');
  assert.equal(shown.copy, crypto.createHash('sha1').update('copy edit').digest('hex'));
  assert.deepEqual(resolveConflict(f.plugin, f.holder, 'skills/a/Example.txt', 'copy', shown), {
    action: 'toSource',
    rel: 'skills/a/Example.txt',
  });
  assert.equal(S(f, 'skills/a/Example.txt'), 'copy edit');
  assert.equal(C(f, 'skills/a/example.txt'), 'copy edit');
});

test('Discard keeps a conflicting copy file spelled in another case when only the repository ignores case', (t) => {
  const f = mixedCopy(t);
  if (!f) {
    return t.skip('needs a case-insensitive repository and a case-sensitive copy folder');
  }
  writeFile(f.plugin.dir, 'skills/a/Example.txt', 'repository');
  writeFile(f.copyRoot, 'skills/a/example.txt', 'copy');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(
    r.conflicts.map((c) => c.rel),
    ['skills/a/Example.txt'],
  );
  // Discard: the clone loses its new file, then the copies are marked synced
  fs.rmSync(f.src('skills/a/Example.txt'));
  markCopySynced(f.holder);
  for (let round = 1; round <= 2; round++) {
    syncCopy(f.plugin, f.ids, f.holder);
    assert.equal(C(f, 'skills/a/example.txt'), 'copy');
  }
});

test('a conflict lookup that two folder spellings of a case-sensitive copy match refuses to guess', (t) => {
  const f = mixedCopy(t);
  if (!f) {
    return t.skip('needs a case-insensitive repository and a case-sensitive copy folder');
  }
  writeFile(f.plugin.dir, 'skills/a/assets/example.txt', 'base');
  writeFile(f.plugin.dir, 'skills/a/assets/other.txt', 'other');
  syncCopy(f.plugin, f.ids, f.holder);
  // an agent moves the file to `Assets/` in the copy and edits it; the repository edits it too
  fs.mkdirSync(f.cp('skills/a/Assets'));
  fs.renameSync(f.cp('skills/a/assets/example.txt'), f.cp('skills/a/Assets/example.txt'));
  fs.writeFileSync(f.cp('skills/a/Assets/example.txt'), 'copy edit');
  fs.writeFileSync(f.src('skills/a/assets/example.txt'), 'repository edit');
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(
    r.conflicts.map((c) => c.rel),
    ['skills/a/assets/example.txt'],
  );
  const rel = 'skills/a/assets/example.txt';
  assert.throws(() => conflictVersions(f.plugin, f.holder, rel), /several names that differ only in case/);
  assert.throws(
    () => resolveConflict(f.plugin, f.holder, rel, 'copy', { source: null, copy: null }),
    /several names that differ only in case/,
  );
  assert.equal(S(f, rel), 'repository edit');
  assert.equal(C(f, 'skills/a/Assets/example.txt'), 'copy edit');
});

test('a conflict lookup through a copy folder that can not be listed refuses instead of reading the file as missing', (t) => {
  const f = mixedCopy(t);
  if (!f) {
    return t.skip('needs a case-insensitive repository and a case-sensitive copy folder');
  }
  const rel = 'skills/a/assets/example.txt';
  writeFile(f.plugin.dir, rel, 'base');
  syncCopy(f.plugin, f.ids, f.holder);
  fs.renameSync(f.cp('skills/a/assets'), f.cp('skills/a/Assets'));
  fs.renameSync(f.cp('skills/a/Assets/example.txt'), f.cp('skills/a/Assets/Example.txt'));
  fs.writeFileSync(f.cp('skills/a/Assets/Example.txt'), 'copy edit');
  fs.writeFileSync(f.src(rel), 'repository edit');
  assert.deepEqual(
    syncCopy(f.plugin, f.ids, f.holder).conflicts.map((c) => c.rel),
    [rel],
  );
  unreadable(t, f.cp('skills/a/Assets'));
  assert.throws(() => conflictVersions(f.plugin, f.holder, rel), /can't be read \(EACCES\)/);
  assert.throws(() => resolveConflict(f.plugin, f.holder, rel, 'copy', { source: null, copy: null }), /can't be read/);
  t.mock.restoreAll();
  assert.equal(S(f, rel), 'repository edit');
  assert.equal(C(f, 'skills/a/Assets/Example.txt'), 'copy edit');
});

test('an excluded skill never matches a selected one that differs only in case', (t) => {
  const sensitive = caseSensitiveDir(t);
  const plain = tmpDir();
  t.after(() => rmDir(plain));
  writeFile(plain, 'marker.txt', 'x');
  if (!sensitive || !fs.existsSync(path.join(plain, 'MARKER.TXT'))) {
    return t.skip('needs a case-sensitive repository folder and a case-insensitive copy folder');
  }
  const repo = path.join(sensitive, 'repo');
  makePlugin(repo, 'p', { name: 'p', skills: ['UP', 'up'] });
  const plugin = readCatalog(repo).plugins[0];
  const holder = path.join(plain, 'holder');
  const selectedText = fs.readFileSync(path.join(repo, 'p/skills/UP/SKILL.md'), 'utf8');
  for (let round = 1; round <= 2; round++) {
    const r = syncCopy(plugin, ['p/skills/UP'], holder);
    assert.deepEqual(r.actions, []);
    assert.equal(fs.readFileSync(path.join(r.copyRoot, 'skills/UP/SKILL.md'), 'utf8'), selectedText);
  }
  assert.ok(fs.existsSync(path.join(repo, 'p/skills/UP/SKILL.md')));
  assert.ok(fs.existsSync(path.join(repo, 'p/skills/up/SKILL.md')));
});

test('the first copy leaves out two names that differ only in case when the copy folder ignores case', (t) => {
  const sensitive = caseSensitiveDir(t);
  const plain = tmpDir();
  t.after(() => rmDir(plain));
  writeFile(plain, 'marker.txt', 'x');
  if (!sensitive || !fs.existsSync(path.join(plain, 'MARKER.TXT'))) {
    return t.skip('needs a case-sensitive repository folder and a case-insensitive copy folder');
  }
  const repo = path.join(sensitive, 'repo');
  makePlugin(repo, 'p', { name: 'p', skills: ['a'] });
  writeFile(repo, 'p/skills/a/n.txt', 'lower');
  writeFile(repo, 'p/skills/a/N.txt', 'upper');
  const plugin = readCatalog(repo).plugins[0];
  const holder = path.join(plain, 'holder');
  const dup = 'another file has the same name in another case: left out';
  for (let round = 1; round <= 2; round++) {
    const r = syncCopy(plugin, ['p/skills/a'], holder);
    assert.deepEqual(r.skipped, [
      { rel: 'skills/a/N.txt', reason: dup },
      { rel: 'skills/a/n.txt', reason: dup },
    ]);
    assert.deepEqual(fs.readdirSync(path.join(r.copyRoot, 'skills', 'a')), ['SKILL.md']);
    assert.equal(fs.readFileSync(path.join(repo, 'p/skills/a/n.txt'), 'utf8'), 'lower');
    assert.equal(fs.readFileSync(path.join(repo, 'p/skills/a/N.txt'), 'utf8'), 'upper');
  }
});

test('an outside-linked command is blocked under the spelling recognized by the copy filesystem', (t) => {
  const sensitive = caseSensitiveDir(t);
  const plain = tmpDir();
  t.after(() => rmDir(plain));
  if (!sensitive || !caseInsensitive(plain)) {
    return t.skip('needs a case-sensitive repository folder and a case-insensitive copy folder');
  }
  const repo = path.join(sensitive, 'repo');
  makePlugin(repo, 'p', { skills: ['keep', 'leave'] });
  writeFile(repo, 'shared/run.md', 'outside command');
  writeFile(repo, 'shared/support.json', '{}');
  fs.mkdirSync(path.join(repo, 'p', 'Commands'));
  junction(path.join(repo, 'shared'), path.join(repo, 'p', 'Commands', 'ext'));
  const [plugin] = readCatalog(repo).plugins;
  const holder = path.join(plain, 'holder');
  const ids = ['p/skills/keep'];
  const { copyRoot } = syncCopy(plugin, ids, holder);
  assert.equal(fs.readFileSync(path.join(copyRoot, 'commands/ext/support.json'), 'utf8'), '{}');
  assert.ok(!fs.existsSync(path.join(copyRoot, 'commands/ext/run.md')));
  writeFile(copyRoot, 'commands/ext/fresh.md', 'copy edit');
  assert.ok(syncCopy(plugin, ids, holder).skipped.some((s) => /ext\/fresh\.md$/.test(s.rel)));
  assert.ok(!fs.existsSync(path.join(repo, 'shared/fresh.md')));
});

test('a conflict below an unreadable folder stays in the record', (t) => {
  const f = setupCopy(t);
  makeConflict(f);
  unreadable(t, f.src('skills'));
  const r = syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(f.manifest().conflicts, [SKILL_A]);
  t.mock.restoreAll();
  fs.writeFileSync(f.src(SKILL_A), 'new team version');
  assert.equal(markCopySynced(f.holder), true);
  const again = syncCopy(f.plugin, f.ids, f.holder);
  assert.equal(C(f, SKILL_A), 'agent');
  assert.deepEqual(again.conflicts.map((c) => c.rel), [SKILL_A]);
});

test('a conflict below an unreadable folder stays in the record when the copy folder changed case', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  fs.writeFileSync(f.src('rules/x.mdc'), 'team');
  fs.writeFileSync(f.cp('rules/x.mdc'), 'agent');
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).conflicts.map((c) => c.rel), ['rules/x.mdc']);
  renameCase(f.cp('rules'), f.cp('Rules'));
  unreadable(t, f.src('rules'));
  syncCopy(f.plugin, f.ids, f.holder);
  assert.deepEqual(f.manifest().conflicts, ['rules/x.mdc']);
  t.mock.restoreAll();
  fs.writeFileSync(f.src('rules/x.mdc'), 'new team version');
  assert.equal(markCopySynced(f.holder), true);
  const again = syncCopy(f.plugin, f.ids, f.holder);
  assert.equal(C(f, 'rules/x.mdc'), 'agent');
  assert.deepEqual(again.conflicts.map((c) => c.rel.toLowerCase()), ['rules/x.mdc']);
});

// A conflict on rules/x.mdc whose record spells it rules/X.mdc.
function respelledConflict(t) {
  const f = setupCopy(t);
  fs.writeFileSync(f.src('rules/x.mdc'), 'team');
  fs.writeFileSync(f.cp('rules/x.mdc'), 'agent');
  assert.deepEqual(syncCopy(f.plugin, f.ids, f.holder).conflicts.map((c) => c.rel), ['rules/x.mdc']);
  const file = path.join(f.holder, '.team-plugins-sync.json');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  record.files['rules/X.mdc'] = record.files['rules/x.mdc'];
  delete record.files['rules/x.mdc'];
  record.conflicts = ['rules/X.mdc'];
  fs.writeFileSync(file, JSON.stringify(record));
  return f;
}

for (const [keep, action, text] of [
  ['source', 'toCopy', 'team'],
  ['copy', 'toSource', 'agent'],
]) {
  test(`resolveConflict keeps the ${keep} when the record spells the file in another case`, (t) => {
    const f = respelledConflict(t);
    if (!caseInsensitive(f.root)) {
      return t.skip('case-sensitive filesystem');
    }
    const shown = conflictVersions(f.plugin, f.holder, 'rules/x.mdc');
    assert.deepEqual(resolveConflict(f.plugin, f.holder, 'rules/x.mdc', keep, shown), { action, rel: 'rules/x.mdc' });
    assert.equal(S(f, 'rules/x.mdc'), text);
    assert.equal(C(f, 'rules/x.mdc'), text);
    assert.equal(recordKeys(f).filter((k) => k.toLowerCase() === 'rules/x.mdc').length, 1);
    assert.deepEqual(f.manifest().conflicts, []);
  });
}

test('an excluded prefix is compared without case where case does not count', (t) => {
  const f = setupCopy(t);
  if (!caseInsensitive(f.root)) {
    return t.skip('case-sensitive filesystem');
  }
  const original = S(f, 'skills/b/SKILL.md');
  writeFile(f.copyRoot, 'skills/B/SKILL.md', 'AGENT');
  for (let round = 1; round <= 2; round++) {
    const r = syncCopy(f.plugin, f.ids, f.holder);
    assert.deepEqual(r.actions, []);
    assert.deepEqual(r.conflicts, []);
    assert.equal(S(f, 'skills/b/SKILL.md'), original);
    assert.ok(r.skipped.some((s) => s.rel === 'skills/B/SKILL.md' && s.reason === NOT_SELECTED));
    assert.deepEqual(names(f.src('skills')), ['a', 'b']);
  }
});

test('syncCopyLocked handles acquired, busy, and error cases for missing and existing copies', () => {
  const copyRoot = '/filtered/p-123/p';
  const lockFile = '/locks/k.lock';

  let kept = 0;
  let synced = 0;
  const keep = () => {
    kept++;
    return copyRoot;
  };
  const syncOne = () => {
    synced++;
    return copyRoot;
  };

  // Acquired lock
  let res = syncCopyLocked({
    lockFile,
    copyRoot,
    syncOne,
    keep,
    withLockSync: (_lf, fn) => ({ kind: 'done', value: fn() }),
    existsSync: () => false,
  });
  assert.deepEqual(res, { path: copyRoot, retry: '', retryApply: false, error: null });
  assert.equal(synced, 1);
  assert.equal(kept, 0);

  // Busy lock + missing copyRoot
  synced = 0;
  kept = 0;
  res = syncCopyLocked({
    lockFile,
    copyRoot,
    syncOne,
    keep,
    withLockSync: () => ({ kind: 'busy' }),
    existsSync: () => false,
  });
  assert.deepEqual(res, { path: null, retry: 'another window holds the sync lock', retryApply: true, error: null });
  assert.equal(synced, 0);
  assert.equal(kept, 0);

  // Busy lock + existing copyRoot
  synced = 0;
  kept = 0;
  res = syncCopyLocked({
    lockFile,
    copyRoot,
    syncOne,
    keep,
    withLockSync: () => ({ kind: 'busy' }),
    existsSync: () => true,
  });
  assert.deepEqual(res, { path: copyRoot, retry: 'another window holds the sync lock', retryApply: false, error: null });
  assert.equal(synced, 0);
  assert.equal(kept, 1);

  // syncOne throws EBUSY + missing copyRoot
  const ebusy = Object.assign(new Error('busy'), { code: 'EBUSY' });
  res = syncCopyLocked({
    lockFile,
    copyRoot,
    syncOne: () => {
      throw ebusy;
    },
    keep,
    withLockSync: (_lf, fn) => ({ kind: 'done', value: fn() }),
    existsSync: () => false,
  });
  assert.deepEqual(res, { path: null, retry: 'EBUSY', retryApply: true, error: ebusy });

  // syncOne throws non-lock error (EINVAL) + missing copyRoot
  const einval = Object.assign(new Error('invalid'), { code: 'EINVAL' });
  res = syncCopyLocked({
    lockFile,
    copyRoot,
    syncOne: () => {
      throw einval;
    },
    keep,
    withLockSync: (_lf, fn) => ({ kind: 'done', value: fn() }),
    existsSync: () => false,
  });
  assert.deepEqual(res, { path: null, retry: '', retryApply: false, error: einval });

  // syncOne throws EPERM + existing copyRoot
  kept = 0;
  const eperm = Object.assign(new Error('perm'), { code: 'EPERM' });
  res = syncCopyLocked({
    lockFile,
    copyRoot,
    syncOne: () => {
      throw eperm;
    },
    keep,
    withLockSync: (_lf, fn) => ({ kind: 'done', value: fn() }),
    existsSync: () => true,
  });
  assert.deepEqual(res, { path: copyRoot, retry: 'EPERM', retryApply: false, error: eperm });
  assert.equal(kept, 1);
});

test('createCopyRetry schedules, escalates to onApply, preserves pending apply, caps retries, and stops', () => {
  let nextId = 1;
  const timers = new Map();
  const setTimer = (fn) => {
    const id = nextId++;
    timers.set(id, fn);
    return id;
  };
  const clearTimer = (id) => {
    timers.delete(id);
  };
  const fireAll = () => {
    const fns = [...timers.values()];
    timers.clear();
    for (const fn of fns) {
      fn();
    }
  };

  let syncCalls = 0;
  let applyCalls = 0;
  const logs = [];
  const retry = createCopyRetry({
    delayMs: 100,
    maxRetries: 2,
    onSync: () => syncCalls++,
    onApply: () => applyCalls++,
    log: (m) => logs.push(m),
    setTimer,
    clearTimer,
  });

  // finishApply with retryApply -> calls onApply
  retry.finishApply({ retry: 'busy', retryApply: true });
  assert.equal(retry.pending(), true);
  fireAll();
  assert.equal(applyCalls, 1);
  assert.equal(syncCalls, 0);
  retry.finishApply();
  assert.equal(retry.pending(), false);

  // Escalation: finishSync arms timer, then finishApply escalates it to onApply
  retry.finishSync({ retry: 'busy' });
  assert.equal(retry.pending(), true);
  retry.finishApply({ retry: 'busy', retryApply: true });
  assert.equal(timers.size, 1);
  fireAll();
  assert.equal(applyCalls, 2);
  assert.equal(syncCalls, 0);
  retry.finishApply();

  // No premature cancel: clean finishSync does not cancel pending doApply retry
  retry.finishApply({ retry: 'busy', retryApply: true });
  retry.finishSync({ retry: '' });
  assert.equal(retry.pending(), true);
  fireAll();
  assert.equal(applyCalls, 3);
  assert.equal(syncCalls, 0);
  retry.finishApply();

  // Existing-copy retry: finishApply({ retry: 'busy', retryApply: false }) fires onSync
  retry.finishApply({ retry: 'busy', retryApply: false });
  fireAll();
  assert.equal(syncCalls, 1);
  retry.finishSync({ retry: '' });

  // Max retries cap
  retry.schedule('EBUSY');
  fireAll();
  retry.schedule('EBUSY');
  fireAll();
  retry.schedule('EBUSY');
  assert.equal(retry.pending(), false);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /after 2 retries \(EBUSY\)/);

  // stop() cancels pending timer and resets state
  retry.schedule('EBUSY', { apply: true });
  assert.equal(retry.pending(), true);
  retry.stop();
  assert.equal(retry.pending(), false);
  assert.equal(timers.size, 0);
});

test('a deferred copy build keeps retrying past maxRetries with backoff, and a clean apply stops it', () => {
  const delays = [];
  let timer = null;
  const logs = [];
  let applies = 0;
  const retry = createCopyRetry({
    delayMs: 2000,
    maxRetries: 30,
    maxBackoffMs: 30000,
    onSync: () => assert.fail('a deferred build retries the apply, not the sync'),
    onApply: () => applies++,
    log: (m) => logs.push(m),
    setTimer: (fn, ms) => {
      delays.push(ms);
      timer = fn;
      return 1;
    },
    clearTimer: () => {
      timer = null;
    },
  });
  for (let i = 0; i < 35; i++) {
    retry.finishApply({ retry: 'another window holds the sync lock', retryApply: true });
    assert.equal(retry.pending(), true);
    const fire = timer;
    timer = null;
    fire();
  }
  assert.equal(applies, 35);
  assert.deepEqual(delays.slice(0, 30), Array(30).fill(2000));
  assert.deepEqual(delays.slice(30), [4000, 8000, 16000, 30000, 30000]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /after 30 retries \(another window holds the sync lock\): retrying with backoff/);
  // the lock is free: the apply built the copy, nothing is retried
  retry.finishApply({});
  assert.equal(retry.pending(), false);
  // a later busy apply starts again at the short delay
  retry.finishApply({ retry: 'another window holds the sync lock', retryApply: true });
  assert.equal(delays.at(-1), 2000);
  retry.stop();
});

test('intervening finishSync while a queued apply is in flight preserves backoff and one-time log', () => {
  let nextId = 1;
  const timers = new Map();
  const delays = [];
  const setTimer = (fn, ms) => {
    const id = nextId++;
    delays.push(ms);
    timers.set(id, fn);
    return id;
  };
  const clearTimer = (id) => {
    timers.delete(id);
  };
  const fireNext = () => {
    const [id, fn] = timers.entries().next().value;
    timers.delete(id);
    fn();
  };

  let applyQueued = 0;
  const logs = [];
  const retry = createCopyRetry({
    delayMs: 2000,
    maxRetries: 2,
    maxBackoffMs: 30000,
    onSync: () => {},
    onApply: () => {
      applyQueued++;
    },
    log: (m) => logs.push(m),
    setTimer,
    clearTimer,
  });

  // Two fast retries (2000 ms each), then third enters backoff (4000 ms)
  retry.finishApply({ retry: 'busy', retryApply: true });
  fireNext();
  retry.finishApply({ retry: 'busy', retryApply: true });
  fireNext();
  retry.finishApply({ retry: 'busy', retryApply: true });
  assert.deepEqual(delays, [2000, 2000, 4000]);
  assert.equal(logs.length, 1);

  // Timer fires and queues doApply, but an already-queued syncPartials finishes cleanly before doApply runs
  fireNext();
  assert.equal(applyQueued, 3);
  retry.finishSync({ retry: '' });

  // Now the queued doApply runs and still sees the lock busy -> backoff must continue at 8000 ms without re-logging
  retry.finishApply({ retry: 'busy', retryApply: true });
  assert.deepEqual(delays, [2000, 2000, 4000, 8000]);
  assert.equal(logs.length, 1);
  retry.stop();
});

function relFiles(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...relFiles(full, base));
    } else if (e.isFile()) {
      out.push(path.relative(base, full).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

test('partial copy of declared skills syncs selected skill both ways and omits unselected', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: './custom' }),
      'custom/a/SKILL.md': '# a\n',
      'custom/b/SKILL.md': '# b\n',
    },
  });
  const plugin = readCatalog(repo).plugins[0];
  const ids = ['p/skills/custom/a'];
  const holder = path.join(root, 'filtered', holderName(plugin, ids));
  const { copyRoot } = syncCopy(plugin, ids, holder);
  assert.deepEqual(relFiles(copyRoot), ['.cursor-plugin/plugin.json', 'custom/a/SKILL.md']);
  fs.writeFileSync(path.join(copyRoot, 'custom/a/SKILL.md'), '# a edited\n');
  const r = syncCopy(plugin, ids, holder);
  assert.deepEqual(r.actions, [{ action: 'toSource', rel: 'custom/a/SKILL.md' }]);
  assert.equal(fs.readFileSync(path.join(plugin.dir, 'custom/a/SKILL.md'), 'utf8'), '# a edited\n');
});

test('partial copy with a root skill keeps non-item files and toggles SKILL.md independently', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    rules: ['r.mdc'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['.'] }),
      'SKILL.md': '# root\n',
      'README.md': '# readme\n',
    },
  });
  const plugin = readCatalog(repo).plugins[0];
  const ruleOnly = ['p/rules/r.mdc'];
  const c1 = syncCopy(plugin, ruleOnly, path.join(root, 'filtered', holderName(plugin, ruleOnly))).copyRoot;
  assert.deepEqual(relFiles(c1), ['.cursor-plugin/plugin.json', 'README.md', 'rules/r.mdc']);

  const rootOnly = ['p/skills/SKILL.md'];
  const c2 = syncCopy(plugin, rootOnly, path.join(root, 'filtered', holderName(plugin, rootOnly))).copyRoot;
  assert.deepEqual(relFiles(c2), ['.cursor-plugin/plugin.json', 'README.md', 'SKILL.md']);
});

test('partial copy with a rule inside a skill folder selects each independently', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./c/x'], rules: ['./c/x/notes.mdc'] }),
      'c/x/SKILL.md': '# x\n',
      'c/x/notes.mdc': '# notes\n',
    },
  });
  const plugin = readCatalog(repo).plugins[0];
  const ruleOnly = ['p/rules/c/x/notes.mdc'];
  const c1 = syncCopy(plugin, ruleOnly, path.join(root, 'filtered', holderName(plugin, ruleOnly))).copyRoot;
  assert.deepEqual(relFiles(c1), ['.cursor-plugin/plugin.json', 'c/x/notes.mdc']);

  const skillOnly = ['p/skills/c/x'];
  const c2 = syncCopy(plugin, skillOnly, path.join(root, 'filtered', holderName(plugin, skillOnly))).copyRoot;
  assert.deepEqual(relFiles(c2), ['.cursor-plugin/plugin.json', 'c/x/SKILL.md']);
});

test('partial copy keeps a file shared by a selected skill and an unselected rule', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./s'], rules: ['./s/SKILL.md'] }),
      's/SKILL.md': '# s\n',
    },
  });
  const plugin = readCatalog(repo).plugins[0];
  const ids = ['p/skills/s'];
  const copyRoot = syncCopy(plugin, ids, path.join(root, 'filtered', holderName(plugin, ids))).copyRoot;
  assert.deepEqual(relFiles(copyRoot), ['.cursor-plugin/plugin.json', 's/SKILL.md']);
});

test('partial copy with nested skills lets the most specific owner decide', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./parent', './parent/child'] }),
      'parent/SKILL.md': '# parent\n',
      'parent/child/SKILL.md': '# child\n',
    },
  });
  const plugin = readCatalog(repo).plugins[0];
  const childOnly = ['p/skills/parent/child'];
  const c1 = syncCopy(plugin, childOnly, path.join(root, 'filtered', holderName(plugin, childOnly))).copyRoot;
  assert.deepEqual(relFiles(c1), ['.cursor-plugin/plugin.json', 'parent/child/SKILL.md']);

  const parentOnly = ['p/skills/parent'];
  const c2 = syncCopy(plugin, parentOnly, path.join(root, 'filtered', holderName(plugin, parentOnly))).copyRoot;
  assert.deepEqual(relFiles(c2), ['.cursor-plugin/plugin.json', 'parent/SKILL.md']);
});

test('partial copy handles a declared rule that points to an MCP file in all selection combinations', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', {
    skills: ['a'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', rules: ['./mcp.json'] }),
      'mcp.json': JSON.stringify({ mcpServers: { lint: { command: 'node' } } }, null, 2),
    },
  });
  const plugin = readCatalog(repo).plugins[0];

  // (a) rule selected, MCP server unchecked -> mcp.json stays in copy with server stripped
  const ruleOnly = ['p/rules/mcp.json'];
  const c1 = syncCopy(plugin, ruleOnly, path.join(root, 'filtered', holderName(plugin, ruleOnly))).copyRoot;
  assert.ok(fs.existsSync(path.join(c1, 'mcp.json')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c1, 'mcp.json'), 'utf8')).mcpServers, {});

  // (b) MCP server selected, rule unchecked -> mcp.json stays in copy with server intact
  const mcpOnly = ['p/mcp/lint'];
  const c2 = syncCopy(plugin, mcpOnly, path.join(root, 'filtered', holderName(plugin, mcpOnly))).copyRoot;
  assert.ok(fs.existsSync(path.join(c2, 'mcp.json')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c2, 'mcp.json'), 'utf8')).mcpServers, {
    lint: { command: 'node' },
  });

  // (c) both unchecked -> mcp.json omitted
  const skillOnly = ['p/skills/a'];
  const c3 = syncCopy(plugin, skillOnly, path.join(root, 'filtered', holderName(plugin, skillOnly))).copyRoot;
  assert.ok(!fs.existsSync(path.join(c3, 'mcp.json')));
});

test('partial copy skips links escaping the plugin folder under declared paths', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  writeFile(repo, 'shared/leak.mdc', '# leaked\n');
  makePlugin(repo, 'p', {
    skills: ['a'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', rules: './custom-rules' }),
      'custom-rules/ok.mdc': '# ok\n',
    },
  });
  fs.symlinkSync(
    path.join(repo, 'shared'),
    path.join(repo, 'p', 'custom-rules', 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const plugin = readCatalog(repo).plugins[0];
  const ids = ['p/rules/custom-rules/ok.mdc'];
  const holder = path.join(root, 'filtered', holderName(plugin, ids));
  const r = syncCopy(plugin, ids, holder);
  assert.ok(r.skipped.some((s) => s.rel === 'custom-rules/linked/leak.mdc' && s.reason.includes('outside the plugin folder')));
  assert.ok(!fs.existsSync(path.join(r.copyRoot, 'custom-rules', 'linked', 'leak.mdc')));
  const copyCat = readCatalog(path.dirname(r.copyRoot));
  assert.deepEqual(
    copyCat.plugins[0].children.map((c) => c.id),
    ['p/rules/custom-rules/ok.mdc'],
  );
});

test('partial copy skips refused declared links directly and along ancestor paths, while keeping unrelated links', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  writeFile(repo, 'shared/leak.mdc', '# leaked\n');
  writeFile(repo, 'shared/sub/deep.mdc', '# deep\n');
  writeFile(repo, 'shared-scripts/run.sh', '#!/bin/sh\necho ok\n');
  for (const declared of ['./linked', './linked/sub']) {
    const dirName = declared === './linked' ? 'p1' : 'p2';
    makePlugin(repo, dirName, {
      skills: ['a', 'b'],
      extra: {
        '.cursor-plugin/plugin.json': JSON.stringify({ name: dirName, rules: declared }),
      },
    });
    fs.symlinkSync(
      path.join(repo, 'shared'),
      path.join(repo, dirName, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const plugin = readCatalog(repo).plugins.find((p) => p.name === dirName);
    const ids = [`${dirName}/skills/a`];
    const r = syncCopy(plugin, ids, path.join(root, 'filtered', holderName(plugin, ids)));
    const expectedRel = declared === './linked' ? 'linked/leak.mdc' : 'linked/sub/deep.mdc';
    assert.ok(r.skipped.some((s) => s.rel === expectedRel && s.reason.includes('outside the plugin folder')));
    assert.ok(!fs.existsSync(path.join(r.copyRoot, ...expectedRel.split('/'))));
    const copyCat = readCatalog(path.dirname(r.copyRoot));
    assert.deepEqual(
      copyCat.plugins[0].children.map((c) => c.id),
      [`${dirName}/skills/a`],
    );
  }

  // "rules": "." keeps non-rule files in repo-internal links (e.g. scripts/) while skipping .md/.mdc/.markdown
  makePlugin(repo, 'p3', {
    skills: ['a', 'b'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p3', rules: '.' }),
      'ok.mdc': '# ok\n',
    },
  });
  fs.symlinkSync(
    path.join(repo, 'shared-scripts'),
    path.join(repo, 'p3', 'scripts'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  fs.symlinkSync(
    path.join(repo, 'shared'),
    path.join(repo, 'p3', 'extra'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const p3 = readCatalog(repo).plugins.find((p) => p.name === 'p3');
  const p3Ids = ['p3/rules/ok.mdc'];
  const r3 = syncCopy(p3, p3Ids, path.join(root, 'filtered', holderName(p3, p3Ids)));
  assert.ok(fs.existsSync(path.join(r3.copyRoot, 'scripts', 'run.sh')));
  assert.ok(!fs.existsSync(path.join(r3.copyRoot, 'extra', 'leak.mdc')));
});

test('P1.1: folder collision allocates distinct holders and preserves unresolved conflicts', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'review', { skills: ['a', 'b'] });
  const basePlugin = readCatalog(repo).plugins[0];
  const ids = ['review/skills/a'];
  const filtered = path.join(root, 'filtered');

  const h1 = path.join(filtered, holderName(basePlugin, ids));
  const r1 = syncCopy(basePlugin, ids, h1);
  // Create an unresolved conflict in the initial holder
  fs.writeFileSync(path.join(basePlugin.dir, 'skills/a/SKILL.md'), 'team edit');
  fs.writeFileSync(path.join(r1.copyRoot, 'skills/a/SKILL.md'), 'agent edit');
  const c1 = syncCopy(basePlugin, ids, h1);
  assert.deepEqual(c1.conflicts.map((c) => c.rel), ['skills/a/SKILL.md']);

  // Folder-name collision: review -> review-acme
  const collided = { ...basePlugin, folder: 'review-acme' };
  const h2 = path.join(filtered, holderName(collided, ids));
  assert.notEqual(h2, h1);
  const r2 = syncCopy(collided, ids, h2);
  assert.equal(path.basename(r2.copyRoot), 'review-acme');
  // Original holder still holds the user's conflicting copy intact
  assert.equal(fs.readFileSync(path.join(r1.copyRoot, 'skills/a/SKILL.md'), 'utf8'), 'agent edit');

  // Remove the collision: review-acme -> review
  assert.equal(path.join(filtered, holderName(basePlugin, ids)), h1);
  const c2 = syncCopy(basePlugin, ids, h1);
  assert.deepEqual(c2.conflicts.map((c) => c.rel), ['skills/a/SKILL.md']);
  assert.equal(fs.readFileSync(path.join(r1.copyRoot, 'skills/a/SKILL.md'), 'utf8'), 'agent edit');

  // Direct syncCopy against a holder that already has another child folder refuses to wipe it
  assert.throws(
    () => syncCopy(collided, ids, h1),
    /already holds another copy/,
  );
  assert.equal(fs.readFileSync(path.join(r1.copyRoot, 'skills/a/SKILL.md'), 'utf8'), 'agent edit');
});

test('P1.2: distinct sources get distinct holders, refuse mismatched manifest source, and backfill v2 without source', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const managedRepo = path.join(root, 'managed');
  const localRepo = path.join(root, 'local');
  makePlugin(managedRepo, 'review', { skills: ['a', 'b'] });
  makePlugin(localRepo, 'review', { skills: ['a', 'b'] });
  const managedPlugin = readCatalog(managedRepo).plugins[0];
  const localPlugin = readCatalog(localRepo).plugins[0];
  const ids = ['review/skills/a'];
  const filtered = path.join(root, 'filtered');

  const hManaged = path.join(filtered, holderName(managedPlugin, ids));
  const hLocal = path.join(filtered, holderName(localPlugin, ids));
  assert.notEqual(hManaged, hLocal);

  const rManaged = syncCopy(managedPlugin, ids, hManaged);
  fs.writeFileSync(path.join(rManaged.copyRoot, 'skills/a/SKILL.md'), 'managed copy edit');
  syncCopy(managedPlugin, ids, hManaged);
  assert.equal(fs.readFileSync(path.join(managedPlugin.dir, 'skills/a/SKILL.md'), 'utf8'), 'managed copy edit');
  assert.notEqual(fs.readFileSync(path.join(localPlugin.dir, 'skills/a/SKILL.md'), 'utf8'), 'managed copy edit');

  // Switching to local plugin syncs its own copy without touching managed
  const rLocal = syncCopy(localPlugin, ids, hLocal);
  fs.writeFileSync(path.join(rLocal.copyRoot, 'skills/a/SKILL.md'), 'local copy edit');
  syncCopy(localPlugin, ids, hLocal);
  assert.equal(fs.readFileSync(path.join(localPlugin.dir, 'skills/a/SKILL.md'), 'utf8'), 'local copy edit');
  assert.equal(fs.readFileSync(path.join(managedPlugin.dir, 'skills/a/SKILL.md'), 'utf8'), 'managed copy edit');

  // Direct syncCopy against a mismatched manifest source throws without modifying either side
  assert.throws(() => syncCopy(localPlugin, ids, hManaged), /belongs to another source/);
  assert.equal(fs.readFileSync(path.join(localPlugin.dir, 'skills/a/SKILL.md'), 'utf8'), 'local copy edit');
  assert.equal(fs.readFileSync(path.join(managedPlugin.dir, 'skills/a/SKILL.md'), 'utf8'), 'managed copy edit');

  // Older v2 manifest without `source` still syncs and backfills `source`
  const manifestFile = path.join(hLocal, '.team-plugins-sync.json');
  const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  delete m.source;
  fs.writeFileSync(manifestFile, JSON.stringify(m));
  fs.writeFileSync(path.join(rLocal.copyRoot, 'skills/a/SKILL.md'), 'backfilled edit');
  syncCopy(localPlugin, ids, hLocal);
  assert.equal(fs.readFileSync(path.join(localPlugin.dir, 'skills/a/SKILL.md'), 'utf8'), 'backfilled edit');
  const mAfter = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.equal(mAfter.source, path.resolve(localPlugin.dir));
});

test('P2.4: isTempBuildName and gcFiltered distinguish legal .tmp- plugin names from temp build directories', (t) => {
  assert.equal(isTempBuildName('review-0123456789ab.tmp-1234-deadbeef'), true);
  assert.equal(isTempBuildName('review.tmp-beta-0123456789ab'), false);
  assert.equal(isTempBuildName('review.tmp-1234-nothexzz'), false);

  const root = tmpDir();
  t.after(() => rmDir(root));
  const filtered = path.join(root, 'filtered');
  const legalHolder = path.join(filtered, 'review.tmp-beta-0123456789ab');
  const tempBuild = path.join(filtered, 'review-0123456789ab.tmp-1234-deadbeef');
  fs.mkdirSync(legalHolder, { recursive: true });
  fs.mkdirSync(tempBuild, { recursive: true });
  const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
  const dt = new Date(twoHoursAgo);
  fs.utimesSync(legalHolder, dt, dt);
  fs.utimesSync(tempBuild, dt, dt);

  const removed = gcFiltered(filtered, [], 7 * 24 * 60 * 60 * 1000);
  assert.deepEqual(removed, [tempBuild]);
  assert.ok(fs.existsSync(legalHolder));
  assert.ok(!fs.existsSync(tempBuild));

  // A legal plugin name containing .tmp- and a nested filename containing .tmp- both sync cleanly.
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'review.tmp-beta', { skills: ['a', 'b'] });
  const plugin = readCatalog(repo).plugins[0];
  fs.writeFileSync(path.join(plugin.dir, 'skills/a/notes.tmp-draft.md'), 'v1\n');
  const ids = ['review.tmp-beta/skills/a'];
  const name = holderName(plugin, ids);
  assert.equal(isTempBuildName(name), false);
  const holder = path.join(filtered, name);
  const first = syncCopy(plugin, ids, holder);
  assert.equal(fs.readFileSync(path.join(first.copyRoot, 'skills/a/notes.tmp-draft.md'), 'utf8'), 'v1\n');
  fs.writeFileSync(path.join(first.copyRoot, 'skills/a/notes.tmp-draft.md'), 'v2\n');
  const second = syncCopy(plugin, ids, holder);
  assert.deepEqual(second.actions, [{ action: 'toSource', rel: 'skills/a/notes.tmp-draft.md' }]);
  assert.equal(fs.readFileSync(path.join(plugin.dir, 'skills/a/notes.tmp-draft.md'), 'utf8'), 'v2\n');
});

test('H1/M2: resolveHolderDir migrates pre-upgrade holders safely and syncCopyLocked never registers foreign source', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const managedRepo = path.join(root, 'managed');
  const localRepo = path.join(root, 'local');
  makePlugin(managedRepo, 'review', { skills: ['a', 'b'] });
  makePlugin(localRepo, 'review', { skills: ['a', 'b'] });
  const managedBase = readCatalog(managedRepo).plugins[0];
  const localBase = readCatalog(localRepo).plugins[0];
  const managedPlugin = {
    ...managedBase,
    name: 'team:review',
    children: managedBase.children.map((c) => ({ ...c, id: `team:${c.id}` })),
  };
  const localPlugin = {
    ...localBase,
    name: 'team:review',
    children: localBase.children.map((c) => ({ ...c, id: `team:${c.id}` })),
  };
  const ids = ['team:review/skills/a'];
  const filtered = path.join(root, 'filtered');

  // Pre-upgrade (1.0.16) holder with an unresolved conflict and no `source` field in manifest
  const legacyDir = path.join(filtered, 'team_review-4f10fbbc0039');
  const r1 = syncCopy(managedPlugin, ids, legacyDir);
  fs.writeFileSync(path.join(managedPlugin.dir, 'skills/a/SKILL.md'), 'team v2');
  fs.writeFileSync(path.join(r1.copyRoot, 'skills/a/SKILL.md'), 'user v2');
  const c1 = syncCopy(managedPlugin, ids, legacyDir);
  assert.deepEqual(c1.conflicts.map((c) => c.rel), ['skills/a/SKILL.md']);
  const manifestPath = path.join(legacyDir, '.team-plugins-sync.json');
  const legacyManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  delete legacyManifest.source;
  fs.writeFileSync(manifestPath, JSON.stringify(legacyManifest));

  // First apply after upgrade reuses legacyDir, keeps the conflict, and backfills source
  assert.equal(resolveHolderDir(filtered, managedPlugin, ids), legacyDir);
  const c2 = syncCopy(managedPlugin, ids, legacyDir);
  assert.deepEqual(c2.conflicts.map((c) => c.rel), ['skills/a/SKILL.md']);
  assert.equal(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).source, path.resolve(managedPlugin.dir));

  // A different source (localRepo) does NOT reuse legacyDir; it gets its own holder
  const localHolder = resolveHolderDir(filtered, localPlugin, ids);
  assert.notEqual(localHolder, legacyDir);
  assert.equal(localHolder, path.join(filtered, holderName(localPlugin, ids)));

  // syncCopyLocked never falls back to keep() on ESOURCEMISMATCH
  let kept = false;
  const lockedRes = syncCopyLocked({
    lockFile: path.join(root, 'local.lock'),
    copyRoot: copyRootOf(localPlugin, legacyDir),
    syncOne: () => syncCopy(localPlugin, ids, legacyDir).copyRoot,
    keep: () => {
      kept = true;
      return copyRootOf(localPlugin, legacyDir);
    },
  });
  assert.equal(lockedRes.path, null);
  assert.equal(kept, false);
  assert.equal(lockedRes.error.code, 'ESOURCEMISMATCH');

  // M1: without markCopySynced, resetting the repo reverts unchanged copy files and turns an unsynced copy edit into a conflict
  const hM1 = path.join(filtered, holderName(localPlugin, ids));
  const m1 = syncCopy(localPlugin, ids, hM1);
  fs.writeFileSync(path.join(localPlugin.dir, 'skills/a/SKILL.md'), 'reset to upstream');
  fs.writeFileSync(path.join(m1.copyRoot, 'skills/a/SKILL.md'), 'unsynced copy edit');
  const m1After = syncCopy(localPlugin, ids, hM1);
  assert.deepEqual(m1After.conflicts.map((c) => c.rel), ['skills/a/SKILL.md']);
  assert.equal(fs.readFileSync(path.join(m1.copyRoot, 'skills/a/SKILL.md'), 'utf8'), 'unsynced copy edit');
});

function managedCopy(t, prepare) {
  const f = setup(t);
  prepare?.(f.plugin.dir);
  f.plugin = { ...readCatalog(f.plugin.repoDir).plugins[0], managed: true };
  const ids = f.plugin.children.map((c) => c.id);
  f.ids = ids;
  f.filtered = path.join(f.root, 'filtered');
  f.holder = path.join(f.filtered, holderName(f.plugin, ids));
  f.sync = (selected = ids, hooksDisabled = false) => syncCopy(f.plugin, selected, f.holder, hooksDisabled);
  f.copyRoot = f.sync().copyRoot;
  f.src = (rel) => path.join(f.plugin.dir, rel);
  f.cp = (rel) => path.join(f.copyRoot, rel);
  f.note = path.join(f.holder, 'README.md');
  return f;
}

test('managed holder names stay stable across selection changes and distinguish sources, folders and project overrides', (t) => {
  const { plugin } = setup(t);
  const managed = { ...plugin, managed: true, name: '../team:p' };
  const name = holderName(managed, []);
  assert.match(name, /^\.\._team_p-[0-9a-f]{12}$/);
  assert.equal(holderName(managed, ['p/skills/a'], true), name);
  assert.equal(holderName({ ...managed, copyOverrides: { enabled: [], disabled: [] } }, []), name);
  assert.notEqual(holderName({ ...managed, dir: path.join(plugin.repoDir, 'another') }, []), name);
  assert.notEqual(holderName({ ...managed, folder: 'p-team' }, []), name);
  const overrides = (enabled, disabled) => holderName({ ...managed, copyOverrides: { enabled, disabled } }, []);
  assert.notEqual(overrides(['p/skills/a'], []), name);
  assert.notEqual(overrides(['p/skills/a'], []), overrides([], ['p/skills/a']));
  assert.equal(overrides(['p/skills/a', 'p', 'p'], []), overrides(['p', 'p/skills/a'], []));
});

test('managed migration moves the matching previous holder with its edited files and conflicts', (t) => {
  const { root, plugin } = setup(t);
  const managed = { ...plugin, managed: true };
  const ids = ['p/skills/a', 'p/rules/x.mdc'];
  const filtered = path.join(root, 'filtered');
  const previous = path.join(filtered, legacyHolderName(managed, ids));
  const canonical = path.join(filtered, holderName(managed, ids));
  const { copyRoot } = syncCopy(plugin, ids, previous);
  fs.writeFileSync(path.join(plugin.dir, SKILL_A), 'repository');
  fs.writeFileSync(path.join(copyRoot, SKILL_A), 'copy conflict');
  syncCopy(plugin, ids, previous);
  fs.writeFileSync(path.join(copyRoot, 'rules/x.mdc'), 'pending rule edit');
  fs.appendFileSync(path.join(previous, 'README.md'), '- `rules/x.mdc`\n');
  fs.mkdirSync(canonical);
  assert.equal(resolveHolderDir(filtered, managed, ids), canonical);
  assert.ok(fs.existsSync(previous));
  fs.rmdirSync(canonical);
  const m = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('holder busy'), { code: 'EBUSY' });
  });
  assert.throws(() => resolveHolderDir(filtered, managed, ids), { code: 'EBUSY' });
  m.mock.restore();
  assert.equal(fs.readFileSync(path.join(copyRoot, SKILL_A), 'utf8'), 'copy conflict');
  assert.equal(resolveHolderDir(filtered, managed, ids), canonical);
  assert.ok(!fs.existsSync(previous));
  const result = syncCopy(managed, ids, canonical);
  assert.deepEqual(result.conflicts.map((c) => c.rel), [SKILL_A]);
  assert.equal(fs.readFileSync(result.conflicts[0].copy, 'utf8'), 'copy conflict');
  assert.equal(fs.readFileSync(path.join(plugin.dir, 'rules/x.mdc'), 'utf8'), 'pending rule edit');
});

test('managed migration leaves a prior holder whose recorded source differs', (t) => {
  const { root, plugin } = setup(t);
  const managed = { ...plugin, managed: true };
  const ids = ['p/skills/a'];
  const filtered = path.join(root, 'filtered');
  const previous = path.join(filtered, legacyHolderName(managed, ids));
  const { copyRoot } = syncCopy(plugin, ids, previous);
  const manifest = path.join(previous, '.team-plugins-sync.json');
  fs.writeFileSync(manifest, JSON.stringify({ ...readJsonFile(manifest), source: path.join(root, 'other') }));
  fs.writeFileSync(path.join(copyRoot, SKILL_A), 'foreign edit');
  assert.equal(resolveHolderDir(filtered, managed, ids), path.join(filtered, holderName(managed, ids)));
  assert.equal(fs.readFileSync(path.join(copyRoot, SKILL_A), 'utf8'), 'foreign edit');
});

test('GC keeps a previous holder with an offline edit or deletion', (t) => {
  const { root, plugin } = setup(t);
  const ids = ['p/skills/a'];
  const filtered = path.join(root, 'filtered');
  const previous = path.join(filtered, legacyHolderName(plugin, ids));
  const { copyRoot } = syncCopy(plugin, ids, previous);
  const file = path.join(copyRoot, SKILL_A);
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, 'offline edit');
  assert.deepEqual(gcFiltered(filtered, [], -60000), []);
  fs.unlinkSync(file);
  assert.deepEqual(gcFiltered(filtered, [], -60000), []);
  fs.writeFileSync(file, original);
  assert.deepEqual(gcFiltered(filtered, [], -60000), [previous]);
});

test('managed MCP files go ordinary to generated to ordinary without syncing a filtered edit', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'mcp.json', MCP_SOURCE));
  const partial = f.ids.filter((id) => id !== 'p/mcp/b');
  const generated = () => fs.readFileSync(f.note, 'utf8').split('\n').filter((line) => line.startsWith('- '));
  assert.match(fs.readFileSync(f.note, 'utf8'), /^# Editing this plugin copy\n/);
  assert.deepEqual(generated(), []);
  assert.equal(fs.readFileSync(f.cp('mcp.json'), 'utf8'), MCP_SOURCE);
  assert.equal(f.sync(partial).copyRoot, f.copyRoot);
  assert.deepEqual(generated(), ['- `mcp.json`']);
  assert.deepEqual(Object.keys(readJsonFile(f.cp('mcp.json')).mcpServers), ['a']);
  fs.writeFileSync(f.cp('mcp.json'), 'edit to generated MCP');
  const after = f.sync();
  assert.equal(after.copyRoot, f.copyRoot);
  assert.deepEqual(after.conflicts, []);
  assert.equal(fs.readFileSync(f.cp('mcp.json'), 'utf8'), MCP_SOURCE);
  assert.equal(fs.readFileSync(f.src('mcp.json'), 'utf8'), MCP_SOURCE);
  assert.deepEqual(generated(), []);
  const [displaced] = fs.readdirSync(f.holder).filter((name) => name.startsWith('.team-plugins-displaced-'));
  assert.equal(fs.readFileSync(path.join(f.holder, displaced), 'utf8'), 'edit to generated MCP');
  assert.ok(after.notes.some(({ reason }) => reason.includes(path.join(f.holder, displaced))));
  assert.deepEqual(gcFiltered(f.filtered, [], -60000), []);
});

test('managed migration uses the previous note to keep generated edits out of ordinary source files', (t) => {
  const { root, plugin } = setup(t);
  writeFile(plugin.dir, 'mcp.json', MCP_SOURCE);
  const withMcp = readCatalog(plugin.repoDir).plugins[0];
  const ids = ['p/mcp/a'];
  const filtered = path.join(root, 'filtered');
  const previous = path.join(filtered, legacyHolderName(withMcp, ids));
  const built = syncCopy(withMcp, ids, previous);
  const oldGeneratedText = fs.readFileSync(path.join(built.copyRoot, 'mcp.json'), 'utf8');
  fs.writeFileSync(path.join(built.copyRoot, 'mcp.json'), 'edit to generated MCP');
  writeFile(plugin.dir, 'mcp.json', oldGeneratedText);
  const managed = { ...readCatalog(plugin.repoDir).plugins[0], managed: true };
  const holder = resolveHolderDir(filtered, managed, ids);
  const result = syncCopy(managed, ids, holder);
  assert.equal(result.conflicts.length, 0);
  assert.equal(fs.readFileSync(path.join(managed.dir, 'mcp.json'), 'utf8'), oldGeneratedText);
  assert.equal(fs.readFileSync(path.join(result.copyRoot, 'mcp.json'), 'utf8'), oldGeneratedText);
  assert.equal(result.notes.length, 1);
});

for (const keep of ['source', 'copy']) {
  test(`an excluded managed conflict can keep ${keep} without restoring its path to the copy`, (t) => {
    const f = managedCopy(t);
    const partial = f.ids.filter((id) => id !== 'p/skills/a');
    fs.writeFileSync(f.src(SKILL_A), 'source edit');
    fs.writeFileSync(f.cp(SKILL_A), 'pending copy edit');
    const result = f.sync(partial);
    assert.ok(!fs.existsSync(f.cp(SKILL_A)));
    const [conflict] = result.conflicts;
    assert.equal(conflict.rel, SKILL_A);
    assert.equal(conflict.source, f.src(SKILL_A));
    assert.equal(path.dirname(conflict.copy), f.holder);
    assert.equal(fs.readFileSync(conflict.copy, 'utf8'), 'pending copy edit');
    assert.deepEqual(readCopyConflicts(f.plugin, f.holder), result.conflicts);
    assert.equal(markCopySynced(f.holder), true);
    assert.deepEqual(gcFiltered(f.filtered, [], -60000), []);
    assert.deepEqual(f.sync(partial).conflicts, [conflict]);
    resolveConflict(f.plugin, f.holder, SKILL_A, keep, conflictVersions(f.plugin, f.holder, SKILL_A));
    assert.deepEqual(f.sync(partial).conflicts, []);
    assert.ok(!fs.existsSync(f.cp(SKILL_A)));
    assert.ok(!fs.existsSync(conflict.copy));
    assert.equal(fs.readFileSync(f.src(SKILL_A), 'utf8'), keep === 'copy' ? 'pending copy edit' : 'source edit');
  });
}

test('managed excluded deletions stay conflicts through discard and re-enable', (t) => {
  const script = 'skills/a/run.sh';
  const f = managedCopy(t, (dir) => {
    const file = writeFile(dir, script, '#!/bin/sh\n');
    if (process.platform !== 'win32') {
      fs.chmodSync(file, 0o755);
    }
  });
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.unlinkSync(f.cp(SKILL_A));
  const disabled = f.sync(partial);
  const [conflict] = disabled.conflicts;
  assert.equal(conflict.rel, SKILL_A);
  assert.ok(!fs.existsSync(conflict.copy));
  assert.ok(!fs.existsSync(f.cp(script)));
  assert.equal(conflictVersions(f.plugin, f.holder, SKILL_A).copy, null);
  fs.writeFileSync(f.src(SKILL_A), 'discarded repository state');
  assert.equal(markCopySynced(f.holder), true);
  // ticked again: the deletion is back in place, as a conflict (the copy expected the repository's text and has none)
  assert.deepEqual(f.sync().conflicts, [{ ...conflict, copy: f.cp(SKILL_A) }]);
  assert.ok(!fs.existsSync(f.cp(SKILL_A)));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(f.cp(script)).mode & 0o777, 0o755);
  }
  resolveConflict(f.plugin, f.holder, SKILL_A, 'copy', conflictVersions(f.plugin, f.holder, SKILL_A));
  assert.deepEqual(f.sync().conflicts, []);
  assert.ok(!fs.existsSync(f.src(SKILL_A)));
  assert.ok(!fs.existsSync(f.cp(SKILL_A)));
});

test('a failed managed record write leaves the edited ordinary file in the registered copy', (t) => {
  const f = managedCopy(t);
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.cp(SKILL_A), 'pending edit survives');
  const rename = fs.renameSync;
  const mocked = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === '.team-plugins-sync.json') {
      throw Object.assign(new Error('record busy'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  assert.throws(() => f.sync(partial), { code: 'EBUSY' });
  assert.equal(fs.readFileSync(f.cp(SKILL_A), 'utf8'), 'pending edit survives');
  mocked.mock.restore();
  const [conflict] = f.sync(partial).conflicts;
  assert.equal(fs.readFileSync(conflict.copy, 'utf8'), 'pending edit survives');
  assert.ok(!fs.existsSync(f.cp(SKILL_A)));
});

test('P2.3: flushPartialEntries isolates busy locks, read errors, and conflicts per repository', () => {
  const entryA = { plugin: { repoKey: 'repo-a', name: 'a:review', pluginName: 'review' }, ids: ['a:review/skills/x'], holder: '/h/a' };
  const entryB = { plugin: { repoKey: 'repo-b', name: 'b:docs', pluginName: 'docs' }, ids: ['b:docs/skills/y'], holder: '/h/b' };

  // One repo busy, another healthy: busy repo reports status 'busy', healthy repo still syncs.
  const synced = [];
  const busyRes = flushPartialEntries({
    entries: [entryA, entryB],
    lockOf: (e) => e.plugin.repoKey,
    withLockSync: ({ lockFile }, fn) => (lockFile === 'repo-a' ? { kind: 'busy' } : { kind: 'done', value: fn() }),
    syncOne: (e) => {
      synced.push(e.plugin.repoKey);
      return { toSource: true, conflicts: [] };
    },
  });
  assert.deepEqual(synced, ['repo-b']);
  assert.equal(busyRes.repos.get('repo-a').status, 'busy');
  assert.equal(busyRes.repos.get('repo-b').status, 'ok');
  assert.equal(busyRes.toSource, true);
  assert.ok(busyRes.retry);
  assert.match(flushBlockMessage(busyRes.repos.get('repo-a'), { action: 'commit and push' }), /sync lock.*review/);
  assert.equal(flushBlockMessage(busyRes.repos.get('repo-b'), { action: 'commit and push' }), null);

  // File read error (EACCES): reports status 'error' with plugin name and error message; retry after fix succeeds.
  let failOnce = true;
  const errRes = flushPartialEntries({
    entries: [entryA],
    lockOf: () => 'repo-a',
    withLockSync: (_opts, fn) => ({ kind: 'done', value: fn() }),
    lockedCodes: ['EACCES'],
    syncOne: () => {
      if (failOnce) {
        failOnce = false;
        const err = new Error('permission denied');
        err.code = 'EACCES';
        throw err;
      }
      return { toSource: true, conflicts: [] };
    },
  });
  assert.equal(errRes.repos.get('repo-a').status, 'error');
  assert.equal(errRes.retry, 'EACCES');
  assert.match(
    flushBlockMessage(errRes.repos.get('repo-a'), { action: 'commit and push' }),
    /review.*permission denied/,
  );
  assert.match(
    flushBlockMessage(errRes.repos.get('repo-a'), { action: 'discard local changes', allowConflicts: true }),
    /review.*permission denied/,
  );

  // Retry after fixing succeeds and carries pending edit.
  const fixedRes = flushPartialEntries({
    entries: [entryA],
    lockOf: () => 'repo-a',
    withLockSync: (_opts, fn) => ({ kind: 'done', value: fn() }),
    syncOne: () => ({ toSource: true, conflicts: [] }),
  });
  assert.equal(fixedRes.repos.get('repo-a').status, 'ok');
  assert.equal(fixedRes.toSource, true);
  assert.equal(flushBlockMessage(fixedRes.repos.get('repo-a'), { action: 'commit and push' }), null);

  // Conflicts block contribution/rename/move/branch/merge, but allow discard (allowConflicts: true).
  const conflictRes = flushPartialEntries({
    entries: [entryA],
    lockOf: () => 'repo-a',
    withLockSync: (_opts, fn) => ({ kind: 'done', value: fn() }),
    syncOne: () => ({ toSource: false, conflicts: [{ rel: 'skills/x/SKILL.md' }] }),
  });
  assert.equal(conflictRes.repos.get('repo-a').status, 'conflict');
  assert.match(
    flushBlockMessage(conflictRes.repos.get('repo-a'), { action: 'commit and push' }),
    /conflicts in review \(skills\/x\/SKILL\.md\)/,
  );
  assert.equal(
    flushBlockMessage(conflictRes.repos.get('repo-a'), { action: 'discard local changes', allowConflicts: true }),
    null,
  );
  // Busy still blocks discard even with allowConflicts: true.
  assert.match(
    flushBlockMessage(busyRes.repos.get('repo-a'), { action: 'discard local changes', allowConflicts: true }),
    /sync lock/,
  );
});

test('P2.3: flushPartialEntries with real syncCopy and real withLockSync carries edits on retry after busy lock', (t) => {
  const root = tmpDir(t, 'flush-real');
  makePlugin(root, 'review', { skills: ['code-review'] });
  const cat = readCatalog(root);
  const plugin = { ...cat.plugins[0], repoKey: 'repo-real', name: 'team:review', pluginName: 'review' };
  const ids = ['review/skills/code-review'];
  const holder = path.join(root, 'filtered', 'review-holder');
  syncCopy(plugin, ids, holder);

  // Edit the partial copy.
  const copySkill = path.join(copyRootOf(plugin, holder), 'skills', 'code-review', 'SKILL.md');
  const sourceSkill = path.join(plugin.dir, 'skills', 'code-review', 'SKILL.md');
  const originalText = fs.readFileSync(sourceSkill, 'utf8');
  fs.writeFileSync(copySkill, `${originalText}\nedited-in-copy\n`);

  // Hold the real repository lock to simulate another window syncing.
  const lockFile = path.join(root, 'locks', 'repo-real.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const held = acquireLock(lockFile);
  assert.equal(held, true);
  const entry = { plugin, ids, holder, hooksDisabled: false };
  const runFlush = () =>
    flushPartialEntries({
      entries: [entry],
      lockOf: () => lockFile,
      withLockSync: ({ lockFile: lf }, fn) => withLockSync(lf, fn),
      syncOne: (e) => {
        const res = syncCopy(e.plugin, e.ids, e.holder, e.hooksDisabled);
        return {
          ...res,
          toSource: res.actions.some(
            (a) => a.action === 'toSource' || a.action === 'renamedInSource' || a.action === 'deletedInSource',
          ),
        };
      },
    });

  const blocked = runFlush();
  assert.equal(blocked.repos.get('repo-real').status, 'busy');
  assert.match(flushBlockMessage(blocked.repos.get('repo-real'), { action: 'commit and push' }), /sync lock/);
  assert.equal(fs.readFileSync(sourceSkill, 'utf8'), originalText);

  // Release the lock and retry: the pending copy edit reaches the source repository.
  releaseLock(lockFile);
  const flushed = runFlush();
  assert.equal(flushed.repos.get('repo-real').status, 'ok');
  assert.equal(flushed.toSource, true);
  assert.equal(flushBlockMessage(flushed.repos.get('repo-real'), { action: 'commit and push' }), null);
  assert.match(fs.readFileSync(sourceSkill, 'utf8'), /edited-in-copy/);
});

const contentsOf = (dir) => Object.fromEntries(relFiles(dir).map((rel) => [rel, fs.readFileSync(path.join(dir, rel), 'utf8')]));
const RECORD = '.team-plugins-sync.json';

test('a managed holder that lost its plugin folder gets every file back and the clone is unchanged', (t) => {
  const f = managedCopy(t);
  const clone = contentsOf(f.plugin.dir);
  const copy = contentsOf(f.copyRoot);
  fs.rmSync(f.copyRoot, { recursive: true });
  const result = f.sync();
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(contentsOf(f.copyRoot), copy);
  assert.deepEqual(contentsOf(f.plugin.dir), clone);
});

test('a managed holder that lost its plugin folder keeps its saved edit and the conflict', (t) => {
  const f = managedCopy(t);
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.src(SKILL_A), 'source edit');
  fs.writeFileSync(f.cp(SKILL_A), 'pending copy edit');
  const [conflict] = f.sync(partial).conflicts;
  assert.equal(fs.readFileSync(conflict.copy, 'utf8'), 'pending copy edit');
  fs.rmSync(f.copyRoot, { recursive: true });
  const result = f.sync(partial);
  assert.deepEqual(result.conflicts.map((c) => c.rel), [SKILL_A]);
  assert.equal(fs.readFileSync(result.conflicts[0].copy, 'utf8'), 'pending copy edit');
  assert.equal(fs.readFileSync(f.src(SKILL_A), 'utf8'), 'source edit');
});

for (const damage of ['deleted', 'damaged']) {
  test(`a managed copy whose record is ${damage} turns a differing file into a conflict and nothing else`, (t) => {
    const f = managedCopy(t);
    const record = path.join(f.holder, RECORD);
    const lose = () => (damage === 'deleted' ? fs.rmSync(record) : fs.writeFileSync(record, '{"files'));
    const clone = contentsOf(f.plugin.dir);
    lose();
    const unchanged = f.sync();
    assert.deepEqual(unchanged.actions, []);
    assert.deepEqual(unchanged.conflicts, []);
    assert.deepEqual(contentsOf(f.plugin.dir), clone);
    lose();
    fs.writeFileSync(f.cp(SKILL_A), 'copy edited before');
    const result = f.sync();
    assert.deepEqual(result.conflicts.map((c) => c.rel), [SKILL_A]);
    assert.equal(fs.readFileSync(f.cp(SKILL_A), 'utf8'), 'copy edited before');
    assert.equal(fs.readFileSync(f.src(SKILL_A), 'utf8'), clone[SKILL_A]);
    assert.deepEqual(contentsOf(f.plugin.dir), clone);
  });
}

test('a managed copy whose record is deleted while mcp.json is generated has no conflict on it', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'mcp.json', MCP_SOURCE));
  const partial = f.ids.filter((id) => id !== 'p/mcp/b');
  f.sync(partial);
  const generated = fs.readFileSync(f.cp('mcp.json'), 'utf8');
  assert.notEqual(generated, MCP_SOURCE);
  fs.rmSync(path.join(f.holder, RECORD));
  const result = f.sync(partial);
  assert.deepEqual(result.conflicts, []);
  assert.equal(fs.readFileSync(f.src('mcp.json'), 'utf8'), MCP_SOURCE);
  assert.equal(fs.readFileSync(f.cp('mcp.json'), 'utf8'), generated);
});

test('a record deleted with a saved edit in the holder names the saved file and GC keeps the holder', (t) => {
  const f = managedCopy(t);
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.src(SKILL_A), 'source edit');
  fs.writeFileSync(f.cp(SKILL_A), 'pending copy edit');
  const [conflict] = f.sync(partial).conflicts;
  fs.rmSync(path.join(f.holder, RECORD));
  const result = f.sync(partial);
  assert.ok(result.notes.some(({ reason }) => reason.includes(conflict.copy)));
  assert.deepEqual(gcFiltered(f.filtered, [], -60000), []);
  assert.equal(fs.readFileSync(conflict.copy, 'utf8'), 'pending copy edit');
});

test('gcFiltered renames a holder before deleting it, so a failed deletion leaves no holder to read as deleted files', (t) => {
  const f = managedCopy(t);
  const rm = fs.rmSync;
  const mocked = t.mock.method(fs, 'rmSync', (target, ...rest) => {
    if (String(target).includes('.tmp-')) {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
    return rm(target, ...rest);
  });
  gcFiltered(f.filtered, [], -60000);
  const left = fs.readdirSync(f.filtered);
  assert.ok(!fs.existsSync(f.holder));
  assert.equal(left.length, 1);
  assert.ok(isTempBuildName(left[0]), left[0]);
  mocked.mock.restore();
  assert.deepEqual(gcFiltered(f.filtered, [], -60000), [path.join(f.filtered, left[0])]);
  assert.deepEqual(fs.readdirSync(f.filtered), []);
});

test('gcFiltered leaves the holder intact when it can not be renamed', (t) => {
  const f = managedCopy(t);
  const before = contentsOf(f.holder);
  const mocked = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('locked'), { code: 'EPERM' });
  });
  assert.deepEqual(gcFiltered(f.filtered, [], -60000), []);
  mocked.mock.restore();
  assert.deepEqual(contentsOf(f.holder), before);
});

test('migration copies a locked holder under its new name and leaves the old one', (t) => {
  const { root, plugin } = setup(t);
  const managed = { ...plugin, managed: true };
  const ids = ['p/skills/a', 'p/rules/x.mdc'];
  const filtered = path.join(root, 'filtered');
  const previous = path.join(filtered, legacyHolderName(managed, ids));
  const canonical = path.join(filtered, holderName(managed, ids));
  const { copyRoot } = syncCopy(plugin, ids, previous);
  fs.writeFileSync(path.join(plugin.dir, SKILL_A), 'repository');
  fs.writeFileSync(path.join(copyRoot, SKILL_A), 'copy conflict');
  syncCopy(plugin, ids, previous);
  fs.writeFileSync(path.join(copyRoot, 'rules/x.mdc'), 'pending rule edit');
  const rename = fs.renameSync;
  const mocked = t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === previous) {
      throw Object.assign(new Error('holder locked'), { code: 'EPERM' });
    }
    return rename(from, to);
  });
  assert.equal(resolveHolderDir(filtered, managed, ids), canonical);
  mocked.mock.restore();
  assert.ok(fs.existsSync(previous));
  assert.ok(fs.existsSync(canonical));
  assert.equal(fs.readFileSync(path.join(copyRootOf(managed, previous), SKILL_A), 'utf8'), 'copy conflict');
  assert.equal(fs.readFileSync(path.join(copyRootOf(managed, canonical), 'rules/x.mdc'), 'utf8'), 'pending rule edit');
  assert.deepEqual(readCopyConflicts(managed, canonical).map((c) => c.rel), [SKILL_A]);
  const result = syncCopy(managed, ids, canonical);
  assert.deepEqual(result.conflicts.map((c) => c.rel), [SKILL_A]);
  assert.equal(fs.readFileSync(path.join(plugin.dir, 'rules/x.mdc'), 'utf8'), 'pending rule edit');
});

test('the executable bit goes both ways in a managed copy', { skip: process.platform === 'win32' && 'the executable bit is not synced on Windows' }, (t) => {
  const script = 'scripts/run.sh';
  const prepare = (dir) => writeFile(dir, script, '#!/bin/sh\n');
  const mode = (file) => fs.statSync(file).mode & 0o777;
  const fromClone = managedCopy(t, prepare);
  fs.chmodSync(fromClone.src(script), 0o755);
  assert.deepEqual(fromClone.sync().actions, [{ action: 'toCopy', rel: script }]);
  assert.equal(mode(fromClone.cp(script)), 0o755);

  const f = managedCopy(t, prepare);
  fs.chmodSync(f.cp(script), 0o755);
  assert.deepEqual(f.sync().actions, [{ action: 'toSource', rel: script }]);
  assert.equal(mode(f.src(script)), 0o755);
  fs.chmodSync(f.src(script), 0o644);
  assert.deepEqual(f.sync().actions, [{ action: 'toCopy', rel: script }]);
  assert.equal(mode(f.cp(script)), 0o644);
  assert.deepEqual(f.sync().actions, []);

  fs.chmodSync(f.cp(script), 0o755);
  assert.equal(markCopySynced(f.holder), true);
  assert.deepEqual(f.sync().actions, [{ action: 'toCopy', rel: script }]);
  assert.equal(mode(f.cp(script)), 0o644);
  assert.equal(mode(f.src(script)), 0o644);
});

test('a conflict resolved with another executable bit records the new one', { skip: process.platform === 'win32' && 'the executable bit is not synced on Windows' }, (t) => {
  const script = 'scripts/run.sh';
  const mode = (file) => fs.statSync(file).mode & 0o777;
  for (const keep of ['source', 'copy']) {
    const f = managedCopy(t, (dir) => writeFile(dir, script, '#!/bin/sh\n'));
    fs.writeFileSync(f.src(script), 'source edit');
    fs.writeFileSync(f.cp(script), 'copy edit');
    fs.chmodSync(keep === 'source' ? f.src(script) : f.cp(script), 0o755);
    assert.deepEqual(f.sync().conflicts.map((c) => c.rel), [script]);
    resolveConflict(f.plugin, f.holder, script, keep, conflictVersions(f.plugin, f.holder, script));
    assert.deepEqual([mode(f.src(script)), mode(f.cp(script))], [0o755, 0o755], keep);
    fs.chmodSync(f.src(script), 0o644); // a pull before the next sync
    f.sync();
    assert.deepEqual([mode(f.src(script)), mode(f.cp(script))], [0o644, 0o644], keep);
  }
});

const HOOKS_SOURCE = '{"version":1,"hooks":{"stop":[{"command":"./stop.sh"}]}}';

test('hooks that go off never stay behind a link in the copy', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'hooks/hooks.json', HOOKS_SOURCE));
  const off = f.ids.filter((id) => id !== 'p/hooks');
  assert.notEqual(off.length, f.ids.length);
  fs.renameSync(f.cp('hooks'), f.cp('other'));
  junction(f.cp('other'), f.cp('hooks'));
  assert.throws(() => f.sync(off), { code: 'EPROJECTION' });
  fs.unlinkSync(f.cp('hooks'));
  f.sync(off);
  assert.ok(!fs.existsSync(f.cp('hooks/hooks.json')));
});

test('hooks that go off leave the copy when the repository now links them outside', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'hooks/hooks.json', HOOKS_SOURCE));
  const off = f.ids.filter((id) => id !== 'p/hooks');
  const outside = path.join(f.root, 'outside');
  fs.renameSync(f.src('hooks'), outside);
  junction(outside, f.src('hooks'));
  f.sync();
  assert.ok(fs.existsSync(f.cp('hooks/hooks.json')));
  f.sync(off);
  assert.ok(!fs.existsSync(f.cp('hooks/hooks.json')));
  assert.equal(fs.readFileSync(path.join(outside, 'hooks.json'), 'utf8'), HOOKS_SOURCE);
});

test('a whole managed plugin that goes off keeps an unsent edit as a conflict', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'scripts/run.py', 'old'));
  const original = fs.readFileSync(f.src(SKILL_A), 'utf8');
  fs.writeFileSync(f.cp(SKILL_A), 'unsent edit');
  fs.writeFileSync(f.cp('scripts/run.py'), 'unsent script');
  const result = f.sync([]);
  assert.deepEqual(result.conflicts.map((c) => c.rel), [SKILL_A]);
  assert.equal(fs.readFileSync(result.conflicts[0].copy, 'utf8'), 'unsent edit');
  assert.equal(fs.readFileSync(f.src(SKILL_A), 'utf8'), original);
  assert.equal(fs.readFileSync(f.src('scripts/run.py'), 'utf8'), 'unsent script');
});

test('gcFiltered keeps a holder whose record was deleted while its plugin folder is there', (t) => {
  const f = managedCopy(t);
  fs.writeFileSync(f.cp(SKILL_A), 'unsent edit');
  fs.rmSync(path.join(f.holder, RECORD));
  assert.deepEqual(gcFiltered(f.filtered, [], -60000), []);
  assert.equal(fs.readFileSync(f.cp(SKILL_A), 'utf8'), 'unsent edit');
});

for (const failing of ['record', 'folder']) {
  test(`a plugin folder rebuilt while its ${failing} is locked makes no conflict of a generated file`, (t) => {
    const f = managedCopy(t, (dir) => writeFile(dir, 'mcp.json', MCP_SOURCE));
    const partial = f.ids.filter((id) => id !== 'p/mcp/b');
    fs.rmSync(f.copyRoot, { recursive: true });
    const rename = fs.renameSync;
    const locked = failing === 'record' ? path.join(f.holder, RECORD) : f.copyRoot;
    const mocked = t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === locked) {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      }
      return rename(from, to);
    });
    assert.throws(() => f.sync(partial), { code: 'EBUSY' });
    mocked.mock.restore();
    const result = f.sync(partial);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(Object.keys(readJsonFile(f.cp('mcp.json')).mcpServers), ['a']);
    assert.equal(fs.readFileSync(f.src('mcp.json'), 'utf8'), MCP_SOURCE);
  });
}

test('a holder that lost its plugin folder and its record names the saved edit', (t) => {
  const f = managedCopy(t);
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.cp(SKILL_A), 'pending copy edit');
  const [conflict] = f.sync(partial).conflicts;
  fs.rmSync(path.join(f.holder, RECORD));
  fs.rmSync(f.copyRoot, { recursive: true });
  const { notes } = f.sync(partial);
  assert.equal(notes.filter(({ reason }) => reason.includes(conflict.copy)).length, 1);
  assert.equal(fs.readFileSync(conflict.copy, 'utf8'), 'pending copy edit');
});

const readText = (file) => fs.readFileSync(file, 'utf8');
const recordOf = (f) => readJsonFile(path.join(f.holder, RECORD));
const leftovers = (f, kind = 'conflict|displaced') =>
  fs.readdirSync(f.holder).filter((name) => new RegExp(`^\\.team-plugins-(?:${kind})-`).test(name));

// A conflict on SKILL_A (the repository `source edit`, the copy `pending copy edit`) whose item was then left out: its
// edit is saved aside and listed. `f.partial` is the selection without the item, `f.sync()` ticks it again.
function leftOutConflict(t, prepare) {
  const f = managedCopy(t, prepare);
  f.partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.src(SKILL_A), 'source edit');
  fs.writeFileSync(f.cp(SKILL_A), 'pending copy edit');
  f.conflict = f.sync(f.partial).conflicts[0];
  assert.equal(readText(f.conflict.copy), 'pending copy edit');
  return f;
}

function assertPutBack(f, result) {
  assert.deepEqual(result.conflicts, [{ rel: SKILL_A, source: f.src(SKILL_A), copy: f.cp(SKILL_A) }]);
  assert.equal(readText(f.cp(SKILL_A)), 'pending copy edit');
  assert.equal(readText(f.src(SKILL_A)), 'source edit');
  assert.deepEqual(recordOf(f).saved, {});
  assert.deepEqual(recordOf(f).conflicts, [SKILL_A]);
  assert.equal(recordOf(f).files[SKILL_A], 'unresolved');
}

test('an item ticked again gets its saved edit back in place, still in conflict', (t) => {
  const f = leftOutConflict(t);
  assertPutBack(f, f.sync());
  assert.deepEqual(leftovers(f), []);
  fs.writeFileSync(f.cp(SKILL_A), 'second edit');
  const again = f.sync();
  assert.equal(readText(f.src(SKILL_A)), 'source edit');
  assert.equal(readText(f.cp(SKILL_A)), 'second edit');
  assert.deepEqual(again.conflicts.map((c) => c.rel), [SKILL_A]);
  assert.deepEqual(leftovers(f), []);
});

for (const keep of ['source', 'copy']) {
  test(`a conflict put back in place can keep ${keep}`, (t) => {
    const f = leftOutConflict(t);
    f.sync();
    const done = resolveConflict(f.plugin, f.holder, SKILL_A, keep, conflictVersions(f.plugin, f.holder, SKILL_A));
    assert.equal(done.action, keep === 'copy' ? 'toSource' : 'toCopy');
    const kept = keep === 'copy' ? 'pending copy edit' : 'source edit';
    assert.equal(readText(f.src(SKILL_A)), kept);
    assert.equal(readText(f.cp(SKILL_A)), kept);
    assert.equal(recordOf(f).files[SKILL_A], sha1(kept));
    const after = f.sync();
    assert.deepEqual(after.actions, []);
    assert.deepEqual(after.conflicts, []);
  });
}

test('an item ticked again and left out again after the repository moved saves its edit without a displaced file', (t) => {
  const f = leftOutConflict(t);
  f.sync();
  fs.writeFileSync(f.src(SKILL_A), 'source v2');
  const result = f.sync(f.partial);
  assert.deepEqual(result.notes, []);
  assert.deepEqual(leftovers(f, 'displaced'), []);
  assert.equal(result.conflicts.length, 1);
  assert.equal(readText(result.conflicts[0].copy), 'pending copy edit');
  assert.ok(!fs.existsSync(f.cp(SKILL_A)));
  resolveConflict(f.plugin, f.holder, SKILL_A, 'source', conflictVersions(f.plugin, f.holder, SKILL_A));
  f.sync(f.partial);
  assert.deepEqual(gcFiltered(f.filtered, [], -60000), [f.holder]);
});

test('a conflict whose repository file is gone stays saved aside when its item is ticked again', (t) => {
  const ref = 'skills/a/ref.md';
  const f = managedCopy(t, (dir) => writeFile(dir, ref, 'ref'));
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.src(ref), 'source edit');
  fs.writeFileSync(f.cp(ref), 'pending copy edit');
  f.sync(partial);
  fs.rmSync(f.src(ref));
  const result = f.sync();
  assert.ok(!fs.existsSync(f.cp(ref)));
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].rel, ref);
  assert.equal(path.dirname(result.conflicts[0].copy), f.holder);
  resolveConflict(f.plugin, f.holder, ref, 'copy', conflictVersions(f.plugin, f.holder, ref));
  const after = f.sync();
  assert.deepEqual(after.conflicts, []);
  assert.equal(readText(f.src(ref)), 'pending copy edit');
  assert.equal(readText(f.cp(ref)), 'pending copy edit');
});

test('a file written in the copy beside a saved conflict whose repository file is gone never reaches the repository', (t) => {
  const ref = 'skills/a/ref.md';
  const f = managedCopy(t, (dir) => writeFile(dir, ref, 'ref'));
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.src(ref), 'source edit');
  fs.writeFileSync(f.cp(ref), 'pending copy edit');
  f.sync(partial);
  fs.rmSync(f.src(ref));
  f.sync();
  fs.writeFileSync(f.cp(ref), 'new file');
  const result = f.sync();
  assert.ok(!fs.existsSync(f.src(ref)));
  assert.equal(result.conflicts.length, 1);
  assert.equal(readText(result.conflicts[0].copy), 'pending copy edit');
  const [displaced] = leftovers(f, 'displaced');
  assert.equal(readText(path.join(f.holder, displaced)), 'new file');
  assert.ok(result.notes.some(({ reason }) => reason.includes(displaced)));
  assert.deepEqual(f.sync().actions, []);
  resolveConflict(f.plugin, f.holder, ref, 'source', conflictVersions(f.plugin, f.holder, ref));
  const after = f.sync();
  assert.deepEqual(after.conflicts, []);
  assert.ok(!fs.existsSync(f.src(ref)));
  assert.ok(!fs.existsSync(f.cp(ref)));
});

test('a file written in the copy while its item was left out goes back in place as a conflict', (t) => {
  const f = managedCopy(t);
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  assert.deepEqual(f.sync(partial).conflicts, []);
  fs.mkdirSync(path.dirname(f.cp(SKILL_A)), { recursive: true });
  fs.writeFileSync(f.cp(SKILL_A), 'written while out');
  const original = readText(f.src(SKILL_A));
  const result = f.sync();
  assert.deepEqual(result.conflicts, [{ rel: SKILL_A, source: f.src(SKILL_A), copy: f.cp(SKILL_A) }]);
  assert.equal(readText(f.cp(SKILL_A)), 'written while out');
  assert.equal(readText(f.src(SKILL_A)), original);
  assert.equal(recordOf(f).files[SKILL_A], 'unresolved');
  assert.deepEqual(leftovers(f), []);
});

// What 1.0.19 left: the repository's text copied to the copy, its record entry the hash of that text, the saved edit and
// the conflict kept.
function recordOf1019(f) {
  fs.mkdirSync(path.dirname(f.cp(SKILL_A)), { recursive: true });
  fs.copyFileSync(f.src(SKILL_A), f.cp(SKILL_A));
  const record = recordOf(f);
  record.files[SKILL_A] = sha1(readText(f.src(SKILL_A)));
  delete record.projected[SKILL_A];
  fs.writeFileSync(path.join(f.holder, RECORD), JSON.stringify(record));
}

test('a record of 1.0.19 for an item ticked again puts the saved edit back in place', (t) => {
  const f = leftOutConflict(t);
  recordOf1019(f);
  assertPutBack(f, f.sync());
  assert.deepEqual(leftovers(f), []);
});

test('a record of 1.0.19 for an item ticked again saves an edit made in the copy since as displaced', (t) => {
  const f = leftOutConflict(t);
  recordOf1019(f);
  fs.writeFileSync(f.cp(SKILL_A), 'edit after the tick');
  const result = f.sync();
  assertPutBack(f, result);
  const [displaced] = leftovers(f);
  assert.equal(leftovers(f).length, 1);
  assert.match(displaced, /^\.team-plugins-displaced-/);
  assert.equal(readText(path.join(f.holder, displaced)), 'edit after the tick');
  assert.ok(result.notes.some(({ reason }) => reason.includes(path.join(f.holder, displaced))));
});

test('a record of 1.0.19 for an item left out again keeps the saved edit and makes no displaced file', (t) => {
  const f = leftOutConflict(t);
  recordOf1019(f);
  fs.writeFileSync(f.src(SKILL_A), 'source v2');
  const result = f.sync(f.partial);
  assert.deepEqual(leftovers(f, 'displaced'), []);
  assert.equal(result.conflicts.length, 1);
  assert.equal(readText(result.conflicts[0].copy), 'pending copy edit');
  assert.ok(!fs.existsSync(f.cp(SKILL_A)));
});

test('an item ticked again while the repository holds its saved text has no conflict', (t) => {
  const f = leftOutConflict(t);
  fs.writeFileSync(f.src(SKILL_A), 'pending copy edit');
  const result = f.sync();
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(leftovers(f), []);
  assert.equal(readText(f.cp(SKILL_A)), 'pending copy edit');
  assert.equal(recordOf(f).files[SKILL_A], sha1('pending copy edit'));
  assert.deepEqual(recordOf(f).conflicts, []);
});

test('an MCP file whose servers all come back has the edit saved while it was generated put back in place', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'mcp.json', MCP_SOURCE));
  const partial = f.ids.filter((id) => id !== 'p/mcp/b');
  fs.writeFileSync(f.src('mcp.json'), `${MCP_SOURCE} `);
  fs.writeFileSync(f.cp('mcp.json'), 'another edit');
  const generated = f.sync(partial);
  assert.deepEqual(Object.keys(readJsonFile(f.cp('mcp.json')).mcpServers), ['a']);
  assert.equal(readText(generated.conflicts[0].copy), 'another edit');
  const result = f.sync();
  assert.deepEqual(result.conflicts, [{ rel: 'mcp.json', source: f.src('mcp.json'), copy: f.cp('mcp.json') }]);
  assert.equal(readText(f.cp('mcp.json')), 'another edit');
  assert.deepEqual(leftovers(f), []);
});

test('a failed record write while an item is ticked again changes nothing the next sync does not settle', (t) => {
  const f = leftOutConflict(t);
  const rename = fs.renameSync;
  const mocked = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === RECORD) {
      throw Object.assign(new Error('record busy'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  assert.throws(() => f.sync(), { code: 'EBUSY' });
  mocked.mock.restore();
  assertPutBack(f, f.sync());
  assert.deepEqual(leftovers(f), []);
});

test('a saved edit put back in place keeps its executable bit', { skip: process.platform === 'win32' && 'the executable bit is not synced on Windows' }, (t) => {
  const f = managedCopy(t);
  const partial = f.ids.filter((id) => id !== 'p/skills/a');
  fs.writeFileSync(f.src(SKILL_A), 'source edit');
  fs.writeFileSync(f.cp(SKILL_A), 'pending copy edit');
  fs.chmodSync(f.cp(SKILL_A), 0o755);
  f.sync(partial);
  f.sync();
  assert.equal(fs.statSync(f.cp(SKILL_A)).mode & 0o777, 0o755);
});

const MCP_ONLY = '{"mcpServers":{"a":{"command":"x"}}}\n';
const HOOK_TABLE = { stop: [{ command: './stop.sh' }] };

test('a managed hook file holding no hooks is an ordinary file while hooks are off', (t) => {
  const f = managedCopy(t, (dir) => {
    writeFile(dir, '.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', mcpServers: './hooks/hooks.json' }));
    writeFile(dir, 'hooks/hooks.json', MCP_ONLY);
  });
  const hooksFile = 'hooks/hooks.json';
  f.sync(f.ids, true);
  assert.deepEqual(Object.keys(recordOf(f).projected), []);
  assert.ok(!readText(f.note).includes(hooksFile));
  fs.writeFileSync(f.cp(hooksFile), '{"mcpServers":{"a":{"command":"edited"}}}\n');
  f.sync(f.ids, true);
  assert.equal(readText(f.src(hooksFile)), '{"mcpServers":{"a":{"command":"edited"}}}\n');
  assert.deepEqual(leftovers(f), []);
  const withHooks = { mcpServers: { a: { command: 'edited' } }, hooks: HOOK_TABLE };
  fs.writeFileSync(f.cp(hooksFile), JSON.stringify(withHooks));
  f.sync(f.ids, true);
  assert.deepEqual(readJsonFile(f.src(hooksFile)), withHooks);
  f.sync(f.ids, true);
  assert.equal(readJsonFile(f.cp(hooksFile)).hooks, undefined);
  assert.deepEqual(readJsonFile(f.src(hooksFile)), withHooks);
});

test('a managed manifest whose hooks were removed is an ordinary file again after one sync', (t) => {
  const manifest = '.cursor-plugin/plugin.json';
  const f = managedCopy(t, (dir) =>
    writeFile(dir, manifest, JSON.stringify({ name: 'p', hooks: { version: 1, hooks: HOOK_TABLE } })),
  );
  assert.ok(f.ids.includes('p/hooks'));
  const ids = f.ids.filter((id) => id !== 'p/hooks');
  f.sync(ids, true);
  assert.deepEqual(Object.keys(recordOf(f).projected), [manifest]);
  fs.writeFileSync(f.src(manifest), JSON.stringify({ name: 'p' }));
  f.sync(ids, true);
  assert.equal(readText(f.cp(manifest)), JSON.stringify({ name: 'p' }));
  assert.deepEqual(Object.keys(recordOf(f).projected), []);
  fs.writeFileSync(f.cp(manifest), JSON.stringify({ name: 'p', description: 'edited' }));
  f.sync(ids, true);
  assert.equal(readText(f.src(manifest)), JSON.stringify({ name: 'p', description: 'edited' }));
  assert.deepEqual(leftovers(f), []);
});

test('a local copy syncs an edit of a hook file holding no hooks, and still drops hooks created in the copy', (t) => {
  const { root, plugin: first } = setup(t);
  const hooksFile = 'hooks/hooks.json';
  writeFile(first.dir, '.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', mcpServers: './hooks/hooks.json' }));
  writeFile(first.dir, hooksFile, MCP_ONLY);
  const plugin = readCatalog(first.repoDir).plugins[0];
  const ids = ['p/skills/a', 'p/mcp/a'];
  const holder = path.join(root, 'filtered', 'local');
  const { copyRoot } = syncCopy(plugin, ids, holder, true);
  assert.equal(readText(path.join(copyRoot, hooksFile)), MCP_ONLY);
  fs.writeFileSync(path.join(copyRoot, hooksFile), '{"mcpServers":{"a":{"command":"edited"}}}\n');
  syncCopy(plugin, ids, holder, true);
  assert.equal(readText(path.join(plugin.dir, hooksFile)), '{"mcpServers":{"a":{"command":"edited"}}}\n');

  // a hook file that exists only in the copy: kept and sent without hooks, deleted with them
  const other = setup(t);
  const otherHolder = path.join(other.root, 'filtered', 'local');
  const built = syncCopy(other.plugin, ['p/skills/a'], otherHolder, true);
  const created = path.join(built.copyRoot, hooksFile);
  writeFile(built.copyRoot, hooksFile, MCP_ONLY);
  syncCopy(other.plugin, ['p/skills/a'], otherHolder, true);
  assert.equal(readText(path.join(other.plugin.dir, hooksFile)), MCP_ONLY);
  assert.ok(fs.existsSync(created));
  fs.rmSync(path.join(other.plugin.dir, hooksFile));
  fs.rmSync(created);
  writeFile(built.copyRoot, hooksFile, JSON.stringify({ hooks: HOOK_TABLE }));
  syncCopy(other.plugin, ['p/skills/a'], otherHolder, true);
  assert.ok(!fs.existsSync(created));
  assert.ok(!fs.existsSync(path.join(other.plugin.dir, hooksFile)));
});

test('unsentEdits lists the edited, added and deleted files of a copy, sorted, without its conflicts', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'mcp.json', MCP_SOURCE));
  assert.deepEqual(unsentEdits(f.holder), []);
  f.sync(f.ids.filter((id) => id !== 'p/mcp/b'));
  assert.deepEqual(unsentEdits(f.holder), [], 'a generated file is no edit');
  fs.writeFileSync(f.cp(SKILL_A), 'edit');
  writeFile(f.copyRoot, 'notes/new.md', 'new');
  fs.rmSync(f.cp('rules/x.mdc'));
  assert.deepEqual(unsentEdits(f.holder), [
    { rel: 'notes/new.md', copy: f.cp('notes/new.md') },
    { rel: 'rules/x.mdc', copy: f.cp('rules/x.mdc') },
    { rel: SKILL_A, copy: f.cp(SKILL_A) },
  ]);
  fs.writeFileSync(f.src('rules/y.mdc'), 'source');
  fs.writeFileSync(f.cp('rules/y.mdc'), 'copy');
  assert.deepEqual(f.sync(f.ids.filter((id) => id !== 'p/mcp/b')).conflicts.map((c) => c.rel), ['rules/y.mdc']);
  assert.deepEqual(unsentEdits(f.holder), [], 'the others reached the repository, the conflict is not listed');
  fs.rmSync(path.join(f.holder, RECORD));
  fs.writeFileSync(f.cp(SKILL_A), 'edit again');
  assert.deepEqual(unsentEdits(f.holder), []);
  assert.deepEqual(unsentEdits(path.join(f.root, 'nothing')), []);
});

test('unsentEdits throws when the plugin folder can not be read', (t) => {
  const f = managedCopy(t);
  fs.rmSync(f.copyRoot, { recursive: true });
  assert.throws(() => unsentEdits(f.holder), /the plugin folder can't be read/);
});

test('flushPartialEntries flushes the entries of a repository under one lock and isolates their errors', () => {
  const entry = (name) => ({ plugin: { repoKey: 'repo', name: `team:${name}`, pluginName: name }, ids: [], holder: `/h/${name}` });
  const entries = [entry('one'), entry('two'), entry('three')];
  let locks = 0;
  const synced = [];
  const run = (withLock, syncOne) =>
    flushPartialEntries({ entries, lockOf: () => 'repo.lock', withLockSync: withLock, syncOne });
  const done = run(({ lockFile }, fn) => {
    assert.equal(lockFile, 'repo.lock');
    locks += 1;
    return { kind: 'done', value: fn() };
  }, (e) => {
    synced.push(e.plugin.pluginName);
    if (e.plugin.pluginName === 'one') {
      throw Object.assign(new Error('boom'), { code: 'EIO' });
    }
    return { toSource: false, conflicts: [] };
  });
  assert.equal(locks, 1);
  assert.deepEqual(synced, ['one', 'two', 'three']);
  assert.equal(done.repos.get('repo').status, 'error');
  assert.deepEqual(done.repos.get('repo').errors.map((e) => e.plugin), ['one']);

  const busy = run(() => ({ kind: 'busy' }), () => assert.fail('the lock is busy'));
  assert.equal(busy.repos.get('repo').status, 'busy');
  assert.deepEqual(busy.repos.get('repo').busy, ['one', 'two', 'three']);
});

// ---- held files (request 60): a paused item doesn't receive them yet ----------------------------------------------

const HELD = new Set(['scripts/x.sh']);
const withScript = (dir) => writeFile(dir, 'scripts/x.sh', 'v1\n');
const heldRecord = (f) => JSON.parse(fs.readFileSync(path.join(f.holder, '.team-plugins-sync.json'), 'utf8'));

test('a held script changed in the repository stays old in the copy and the record; released, it is copied without a conflict', (t) => {
  const f = managedCopy(t, withScript);
  assert.equal(fs.readFileSync(f.cp('scripts/x.sh'), 'utf8'), 'v1\n');
  const base = heldRecord(f).files['scripts/x.sh'];
  fs.writeFileSync(f.src('scripts/x.sh'), 'v2\n');
  const held = syncCopy(f.plugin, f.ids, f.holder, false, HELD);
  assert.deepEqual(held.actions, []);
  assert.deepEqual(held.conflicts, []);
  assert.equal(fs.readFileSync(f.cp('scripts/x.sh'), 'utf8'), 'v1\n');
  assert.equal(fs.readFileSync(f.src('scripts/x.sh'), 'utf8'), 'v2\n');
  assert.equal(heldRecord(f).files['scripts/x.sh'], base);
  const released = syncCopy(f.plugin, f.ids, f.holder, false, new Set());
  assert.deepEqual(released.actions, [{ action: 'toCopy', rel: 'scripts/x.sh' }]);
  assert.deepEqual(released.conflicts, []);
  assert.equal(fs.readFileSync(f.cp('scripts/x.sh'), 'utf8'), 'v2\n');
});

test('a held script that is missing in the copy is not created, and the first build leaves it out', (t) => {
  const f = managedCopy(t);
  writeFile(f.plugin.dir, 'scripts/x.sh', 'v1\n');
  const held = syncCopy(f.plugin, f.ids, f.holder, false, HELD);
  assert.deepEqual(held.actions, []);
  assert.equal(fs.existsSync(f.cp('scripts/x.sh')), false);
  assert.equal(Object.hasOwn(heldRecord(f).files, 'scripts/x.sh'), false);
  // the first build of another holder
  const other = path.join(f.root, 'other', 'holder');
  const first = syncCopy(f.plugin, f.ids, other, false, HELD);
  assert.equal(fs.existsSync(path.join(first.copyRoot, 'scripts/x.sh')), false);
  assert.equal(fs.existsSync(path.join(first.copyRoot, 'skills/a/SKILL.md')), true);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(other, '.team-plugins-sync.json'), 'utf8')).files, 'scripts/x.sh'), false);
  // released: it is copied
  const released = syncCopy(f.plugin, f.ids, other, false, new Set());
  assert.deepEqual(released.actions, [{ action: 'toCopy', rel: 'scripts/x.sh' }]);
});

test('a held script deleted in the repository is deleted in the copy', (t) => {
  const f = managedCopy(t, withScript);
  fs.rmSync(f.src('scripts/x.sh'));
  const held = syncCopy(f.plugin, f.ids, f.holder, false, HELD);
  assert.deepEqual(held.actions, [{ action: 'deletedInCopy', rel: 'scripts/x.sh' }]);
  assert.equal(fs.existsSync(f.cp('scripts/x.sh')), false);
});

test('a held script edited in the copy is a conflict that touches neither side; with an unchanged copy it is released by markCopySynced', (t) => {
  const f = managedCopy(t, withScript);
  fs.writeFileSync(f.src('scripts/x.sh'), 'v2\n');
  fs.writeFileSync(f.cp('scripts/x.sh'), 'mine\n');
  const held = syncCopy(f.plugin, f.ids, f.holder, false, HELD);
  assert.deepEqual(held.conflicts.map((c) => c.rel), ['scripts/x.sh']);
  assert.equal(fs.readFileSync(f.cp('scripts/x.sh'), 'utf8'), 'mine\n');
  assert.equal(fs.readFileSync(f.src('scripts/x.sh'), 'utf8'), 'v2\n');
  // an unchanged copy, then the repository is reset (markCopySynced): released, the repository's side is copied
  const g = managedCopy(t, withScript);
  fs.writeFileSync(g.src('scripts/x.sh'), 'v2\n');
  syncCopy(g.plugin, g.ids, g.holder, false, HELD);
  assert.equal(markCopySynced(g.holder), true);
  const released = syncCopy(g.plugin, g.ids, g.holder, false, new Set());
  assert.deepEqual(released.actions, [{ action: 'toCopy', rel: 'scripts/x.sh' }]);
  assert.deepEqual(released.conflicts, []);
  assert.equal(fs.readFileSync(g.cp('scripts/x.sh'), 'utf8'), 'v2\n');
});

test('a held script that was left out with its skill until now is not created; released, it is copied', (t) => {
  const f = managedCopy(t, (dir) => writeFile(dir, 'skills/b/run.sh', 'v1\n'));
  const kept = f.ids.filter((id) => !id.endsWith('/skills/b'));
  assert.equal(kept.length, f.ids.length - 1);
  syncCopy(f.plugin, kept, f.holder);
  assert.equal(fs.existsSync(f.cp('skills/b/run.sh')), false);
  // the skill goes away in the repository and its script stays, changed: an ordinary file of the plugin now
  fs.rmSync(f.src('skills/b/SKILL.md'));
  fs.writeFileSync(f.src('skills/b/run.sh'), 'v2\n');
  const plugin = { ...f.plugin, children: f.plugin.children.filter((c) => !c.id.endsWith('/skills/b')) };
  for (let i = 0; i < 2; i++) {
    const held = syncCopy(plugin, kept, f.holder, false, new Set(['skills/b/run.sh']));
    assert.deepEqual(held.conflicts, []);
    assert.equal(fs.existsSync(f.cp('skills/b/run.sh')), false);
  }
  const released = syncCopy(plugin, kept, f.holder, false, new Set());
  assert.deepEqual(released.conflicts, []);
  assert.equal(fs.readFileSync(f.cp('skills/b/run.sh'), 'utf8'), 'v2\n');
  assert.equal(fs.readFileSync(f.src('skills/b/run.sh'), 'utf8'), 'v2\n');
});

test('the executable bit alone is not carried for a held file', (t) => {
  if (process.platform === 'win32') {
    t.skip('file modes are not tracked on Windows');
    return;
  }
  const f = managedCopy(t, withScript);
  fs.chmodSync(f.src('scripts/x.sh'), 0o755);
  const held = syncCopy(f.plugin, f.ids, f.holder, false, HELD);
  assert.deepEqual(held.actions, []);
  assert.equal(fs.statSync(f.cp('scripts/x.sh')).mode & 0o111, 0);
  const released = syncCopy(f.plugin, f.ids, f.holder, false, new Set());
  assert.deepEqual(released.actions, [{ action: 'toCopy', rel: 'scripts/x.sh' }]);
  assert.notEqual(fs.statSync(f.cp('scripts/x.sh')).mode & 0o111, 0);
});
