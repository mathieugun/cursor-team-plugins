'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const originals = require('../lib/originals');
const { shareKind, shareItem } = require('../lib/share');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');

const { snapshotOriginal, expectedDestinationKey, canRemoveSharedOriginal } = originals;

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  return root;
}

const skillText = (name, body = 'Body.') => `---\nname: ${name}\ndescription: Skill ${name}.\n---\n${body}\n`;

test('contentKey ignores a BOM and CRLF, not content or bytes', (t) => {
  const root = fixture(t);
  const rule = (name, text) => ({ kind: 'rule', src: writeFile(root, `${name}.mdc`, text) });
  assert.equal(originals.contentKey(rule('a', 'x\ny\n')), originals.contentKey(rule('b', '\ufeffx\r\ny\r\n')));
  assert.notEqual(originals.contentKey(rule('a', 'x\ny\n')), originals.contentKey(rule('c', 'x\ny\nz\n')));
  const skill = (name, files) => {
    for (const [rel, data] of Object.entries(files)) {
      const full = path.join(root, name, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data);
    }
    return { kind: 'skill', src: path.join(root, name) };
  };
  const base = skill('s1', { 'SKILL.md': skillText('s') });
  assert.equal(originals.contentKey(base), originals.contentKey(skill('s2', { 'SKILL.md': skillText('s') })));
  assert.notEqual(originals.contentKey(base), originals.contentKey(skill('s3', { 'SKILL.md': skillText('s'), 'notes.md': 'n' })));
  const png1 = skill('p1', { 'SKILL.md': 's', 'logo.png': Buffer.from([0xff, 0x01]) });
  const png2 = skill('p2', { 'SKILL.md': 's', 'logo.png': Buffer.from([0xfe, 0x01]) });
  assert.notEqual(originals.contentKey(png1), originals.contentKey(png2));
});

test('contentKey leaves the links of a skill out', (t) => {
  const root = fixture(t);
  const plain = path.join(root, 'plain');
  const linked = path.join(root, 'linked');
  for (const dir of [plain, linked]) {
    writeFile(dir, 'SKILL.md', skillText('s'));
  }
  fs.mkdirSync(path.join(root, 'outside'));
  try {
    fs.symlinkSync(path.join(root, 'outside'), path.join(linked, 'scripts'), 'junction');
  } catch (err) {
    return t.skip(`cannot create a link here: ${err.code}`);
  }
  assert.equal(originals.contentKey({ kind: 'skill', src: linked }), originals.contentKey({ kind: 'skill', src: plain }));
  assert.deepEqual(originals.skillLinks(linked), ['scripts']);
  assert.deepEqual(originals.skillFiles(linked).map((f) => f.rel), ['SKILL.md']);
  return undefined;
});

test('P1.3: snapshotOriginal, expectedDestinationKey, and canRemoveSharedOriginal verify all invariants', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p');
  const pluginDir = path.join(root, 'p');

  // 1. Unchanged rule file -> ok
  const ruleFile = writeFile(root, 'project/.cursor/rules/style.mdc', '---\ndescription: style\n---\nbody\n');
  const ruleItem = shareKind(ruleFile);
  const ruleSnap = snapshotOriginal(ruleItem);
  ruleSnap.expectedDestKey = expectedDestinationKey(ruleItem, 'style');
  const ruleRes = shareItem(ruleItem, pluginDir, 'style');
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: ruleItem,
      snapshot: ruleSnap,
      destFile: ruleRes.file,
      destName: 'style',
      skipped: ruleRes.skipped,
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: true },
  );

  // Missing from catalog
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: ruleItem,
      snapshot: ruleSnap,
      destFile: ruleRes.file,
      destName: 'style',
      skipped: ruleRes.skipped,
      inCatalog: false,
      isOn: () => true,
    }),
    { ok: false, reason: 'missingFromCatalog' },
  );

  // Skipped symlinks
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: ruleItem,
      snapshot: ruleSnap,
      destFile: ruleRes.file,
      destName: 'style',
      skipped: ['link'],
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: false, reason: 'skippedLinks' },
  );

  // Outside canRemoveLocation returns false -> moved
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: ruleItem,
      snapshot: ruleSnap,
      destFile: ruleRes.file,
      destName: 'style',
      skipped: [],
      inCatalog: true,
      isOn: () => true,
      canRemoveLocation: () => false,
    }),
    { ok: false, reason: 'moved' },
  );

  // Modified destination -> destinationChanged
  fs.writeFileSync(ruleRes.file, 'modified dest');
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: ruleItem,
      snapshot: ruleSnap,
      destFile: ruleRes.file,
      destName: 'style',
      skipped: [],
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: false, reason: 'destinationChanged' },
  );
  // Restore destination, then edit original -> originalChanged
  fs.writeFileSync(ruleRes.file, fs.readFileSync(ruleFile));
  fs.writeFileSync(ruleFile, 'edited original');
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: ruleItem,
      snapshot: ruleSnap,
      destFile: ruleRes.file,
      destName: 'style',
      skipped: [],
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: false, reason: 'originalChanged' },
  );

  // 2. Renamed skill (SKILL.md frontmatter name: changed via renameSkillName) -> ok
  const skillFile = writeFile(root, 'project/.cursor/skills/old-skill/SKILL.md', '---\nname: old-skill\ndescription: d\n---\nbody\n');
  writeFile(root, 'project/.cursor/skills/old-skill/notes.txt', 'notes');
  const skillItem = shareKind(skillFile);
  const skillSnap = snapshotOriginal(skillItem);
  skillSnap.expectedDestKey = expectedDestinationKey(skillItem, 'new-skill');
  const skillRes = shareItem(skillItem, pluginDir, 'new-skill');
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: skillItem,
      snapshot: skillSnap,
      destFile: skillRes.file,
      destName: 'new-skill',
      skipped: skillRes.skipped,
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: true },
  );

  // Newly added file in skill folder -> originalChanged
  writeFile(root, 'project/.cursor/skills/old-skill/extra.txt', 'new file');
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: skillItem,
      snapshot: skillSnap,
      destFile: skillRes.file,
      destName: 'new-skill',
      skipped: skillRes.skipped,
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: false, reason: 'originalChanged' },
  );

  // 3. Symlinked SKILL.md (entryFile)
  const targetSkillMd = writeFile(root, 'shared-skill.md', '---\nname: linked-skill\ndescription: d\n---\nbody\n');
  const linkedDir = path.join(root, 'project/.cursor/skills/linked-skill');
  fs.mkdirSync(linkedDir, { recursive: true });
  const linkedEntry = path.join(linkedDir, 'SKILL.md');
  try {
    fs.symlinkSync(targetSkillMd, linkedEntry, 'file');
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') {
      return t.skip('file symlinks require elevated permissions on this machine');
    }
    throw err;
  }
  const linkedItem = { kind: 'skill', name: 'linked-skill', ext: '', src: linkedDir, entryFile: linkedEntry };
  const linkedSnap = snapshotOriginal(linkedItem);
  linkedSnap.expectedDestKey = expectedDestinationKey(linkedItem, 'linked-skill');
  const linkedRes = shareItem(linkedItem, pluginDir, 'linked-skill');
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: linkedItem,
      snapshot: linkedSnap,
      destFile: linkedRes.file,
      destName: 'linked-skill',
      skipped: linkedRes.skipped,
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: true },
  );
  fs.writeFileSync(targetSkillMd, '---\nname: linked-skill\ndescription: edited\n---\nbody\n');
  assert.deepEqual(
    canRemoveSharedOriginal({
      item: linkedItem,
      snapshot: linkedSnap,
      destFile: linkedRes.file,
      destName: 'linked-skill',
      skipped: linkedRes.skipped,
      inCatalog: true,
      isOn: () => true,
    }),
    { ok: false, reason: 'originalChanged' },
  );
});

test('removeOriginals rechecks right before each removal and reports what was removed, left and failed', async () => {
  const calls = [];
  const entries = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const boom = new Error('boom');
  const result = await originals.removeOriginals(entries, {
    recheck: (e) => {
      calls.push(`recheck${e.id}`);
      return e.id !== 2;
    },
    remove: async (e) => {
      calls.push(`remove${e.id}`);
      if (e.id === 3) {
        throw boom;
      }
    },
  });
  assert.deepEqual(result, { removed: [entries[0]], left: [entries[1]], failed: [{ entry: entries[2], error: boom }] });
  assert.deepEqual(calls, ['recheck1', 'remove1', 'recheck2', 'recheck3', 'remove3']);
});

test('removeOriginals with no entry removes nothing', async () => {
  const result = await originals.removeOriginals([], {
    recheck: () => assert.fail('nothing to recheck'),
    remove: () => assert.fail('nothing to remove'),
  });
  assert.deepEqual(result, { removed: [], left: [], failed: [] });
});

test('servesOtherProjects: personal originals and those of other folders, not the project\'s own', () => {
  const { inside } = require('../lib/catalog');
  const home = path.resolve('/home/me');
  const scope = { folders: [path.join(home, 'web')], home, inside };
  const of = (...parts) => originals.servesOtherProjects(path.join(home, ...parts), scope);
  assert.equal(of('.cursor', 'skills', 'sql'), true);
  assert.equal(of('.cursor', 'mcp.json'), true);
  assert.equal(of('api', '.cursor', 'rules', 'a.mdc'), true);
  assert.equal(of('web', '.cursor', 'rules', 'a.mdc'), false);
  // the same folder in a workspace file: opened alone it is another project
  const file = path.join(home, 'web', '.cursor', 'rules', 'a.mdc');
  assert.equal(originals.servesOtherProjects(file, { ...scope, workspaceFile: 'file:///w.code-workspace' }), true);
  // the home folder opened as a project
  assert.equal(originals.servesOtherProjects(path.join(home, '.cursor', 'mcp.json'), { ...scope, folders: [home] }), true);
});

test('canRemoveSharedOriginal keeps the original while its replacement is off', (t) => {
  const root = fixture(t);
  const src = writeFile(root, 'project/.cursor/rules/a.mdc', '---\ndescription: A\n---\nText.\n');
  const item = shareKind(src) && { kind: 'rule', name: 'a', ext: '.mdc', src };
  const pluginDir = makePlugin(root, 'p', { name: 'p' }) || path.join(root, 'p');
  const snapshot = snapshotOriginal(item);
  const { file, skipped } = shareItem(item, pluginDir, 'a', root);
  let on = true;
  const check = () => canRemoveSharedOriginal({ item, snapshot, destFile: file, destName: 'a', skipped, inCatalog: true, isOn: () => on });
  assert.deepEqual(check(), { ok: true });
  on = false; // unticked while the closing message was open
  assert.deepEqual(check(), { ok: false, reason: 'off' });
});
