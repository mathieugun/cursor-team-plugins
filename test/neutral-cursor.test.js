'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { readCatalog } = require('../lib/catalog');
const { makeGit } = require('../lib/git');
const {
  adoptSharedCopy, conflictVersions, gcFiltered, holderName, readCopyConflicts, resolveConflict, syncCopy, unsentEdits,
} = require('../lib/materialize');
const { desiredRegistrations, effective } = require('../lib/selection');
const { readSummary } = require('../lib/updates');
const { openWindow, recoverCopies } = require('../lib/windowCopies');
const { commitAll, git, rmDir, tmpDir, writeFile } = require('./helpers');
const {
  CURSOR_AGENT, COPY_AGENT, CURSOR_HOOKS, COPY_HOOKS, SKILL, SERVER_A, SERVER_B, cursorAgent, makeNeutralCursorRepo,
} = require('./neutral-cursor-helpers');

const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (root, file) => fs.existsSync(path.join(root, file));
const idsOf = (plugin) => plugin.children.map((c) => c.id).sort();

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const repo = path.join(root, 'repo');
  makeNeutralCursorRepo(repo);
  const catalog = readCatalog(repo);
  const plugin = catalog.plugins[0];
  const filtered = path.join(root, 'filtered');
  return { root, repo, catalog, plugin, filtered };
}

for (const managed of [true, false]) {
  test(`a fully selected ${managed ? 'managed' : 'local'} neutral plugin maps Cursor paths and applies partial selection in place`, (t) => {
    const { catalog, plugin, filtered } = fixture(t);
    plugin.managed = managed;
    const eff = effective(catalog, { enabled: ['review'], excluded: [] });
    const holder = path.join(filtered, holderName(plugin));
    const registrations = desiredRegistrations(catalog, eff, (p, ids, hooksDisabled) => syncCopy(p, ids, holder, hooksDisabled).copyRoot);
    const copy = registrations.get('review');
    assert.notEqual(copy, plugin.dir);
    for (const [source, published] of [
      [CURSOR_AGENT, COPY_AGENT], [CURSOR_HOOKS, COPY_HOOKS], [SKILL, SKILL],
      ['cursor/mcp.json', 'mcp.json'], ['scripts/check.py', 'scripts/check.py'],
    ]) {
      assert.equal(read(copy, published), read(plugin.dir, source));
    }
    assert.ok(!exists(copy, 'cursor'));
    assert.ok(!exists(copy, 'opencode'));
    const excluded = ['review/cursor/hooks', `review/cursor/mcp/${SERVER_B}`];
    const partial = effective(catalog, { enabled: ['review'], excluded }).get('review');
    assert.equal(partial.hooksDisabled, true);
    syncCopy(plugin, [...partial.included], holder, partial.hooksDisabled);
    assert.deepEqual(Object.keys(JSON.parse(read(copy, 'mcp.json')).mcpServers), [SERVER_A]);
    assert.ok(!exists(copy, COPY_HOOKS));
    const repositoryMcp = read(plugin.dir, 'cursor/mcp.json');
    writeFile(copy, 'mcp.json', '{}');
    syncCopy(plugin, [...partial.included], holder, partial.hooksDisabled);
    assert.equal(read(plugin.dir, 'cursor/mcp.json'), repositoryMcp);
    assert.deepEqual(Object.keys(JSON.parse(read(copy, 'mcp.json')).mcpServers), [SERVER_A]);
    syncCopy(plugin, idsOf(plugin), holder);
    assert.equal(read(copy, 'mcp.json'), repositoryMcp);
    assert.equal(read(copy, COPY_HOOKS), read(plugin.dir, CURSOR_HOOKS));
  });
}

test('the editing note of a neutral copy names the paths that the sync takes and refuses', (t) => {
  const { repo, plugin, filtered } = fixture(t);
  const holder = path.join(filtered, holderName(plugin));
  const ids = idsOf(plugin);
  const { copyRoot } = syncCopy(plugin, ids, holder);
  const note = read(holder, 'README.md');
  assert.match(note, /`agents\/<name>\.md` in this copy, or as `cursor\/agents\/<name>\.md` in the source/);
  writeFile(copyRoot, 'agents/added.md', cursorAgent('Added.'));
  syncCopy(plugin, ids, holder);
  assert.ok(exists(plugin.dir, 'cursor/agents/added.md'));

  const never = note.split('\n').find((line) => line.startsWith('- Never create'));
  const reserved = [...never.matchAll(/`([^`]+)\/`/g)].map((m) => m[1]);
  assert.deepEqual(reserved, ['cursor', 'opencode', '.cursor-plugin', '.team-plugins']);
  for (const folder of reserved) {
    const file = folder === '.cursor-plugin' ? 'plugin.json' : 'agents/x.md';
    writeFile(copyRoot, `${folder}/${file}`, 'misplaced');
    assert.throws(() => syncCopy(plugin, ids, holder), { code: 'ECOPYLAYOUT' }, folder);
    fs.rmSync(path.join(copyRoot, folder), { recursive: true });
    syncCopy(plugin, ids, holder);
  }

  assert.match(note, /Never put agents, hooks or MCP files at the root of the source plugin/);
  writeFile(plugin.dir, 'agents/x.md', cursorAgent('Misplaced.'));
  const broken = readCatalog(repo);
  assert.deepEqual(broken.plugins, []);
  assert.ok(broken.problems.some(({ message }) => message.includes('Move the Cursor component under cursor/')));
});

test('Cursor agent creations, renames, deletions and conflicts round-trip to their host source', (t) => {
  const { plugin, filtered } = fixture(t);
  const holder = path.join(filtered, holderName(plugin));
  const ids = idsOf(plugin);
  const { copyRoot } = syncCopy(plugin, ids, holder);
  const created = cursorAgent('New content.');
  writeFile(copyRoot, 'agents/new.md', created);
  syncCopy(plugin, ids, holder);
  assert.equal(read(plugin.dir, 'cursor/agents/new.md'), created);
  fs.renameSync(path.join(copyRoot, 'agents/new.md'), path.join(copyRoot, 'agents/renamed.md'));
  syncCopy(plugin, ids, holder);
  assert.ok(!exists(plugin.dir, 'cursor/agents/new.md'));
  assert.equal(read(plugin.dir, 'cursor/agents/renamed.md'), created);

  const edited = cursorAgent('Copy edit.');
  const incoming = cursorAgent('Repository edit.');
  writeFile(copyRoot, COPY_AGENT, edited);
  writeFile(plugin.dir, CURSOR_AGENT, incoming);
  const conflict = { rel: COPY_AGENT, source: path.join(plugin.dir, CURSOR_AGENT), copy: path.join(copyRoot, COPY_AGENT) };
  assert.deepEqual(syncCopy(plugin, ids, holder).conflicts, [conflict]);
  assert.deepEqual(readCopyConflicts(plugin, holder), [conflict]);
  assert.deepEqual(resolveConflict(plugin, holder, COPY_AGENT, 'copy', conflictVersions(plugin, holder, COPY_AGENT)), {
    action: 'toSource', rel: COPY_AGENT,
  });
  assert.equal(read(plugin.dir, CURSOR_AGENT), edited);
  assert.ok(!exists(plugin.dir, 'agents'));
  assert.ok(!exists(plugin.dir, 'opencode/agents/renamed.md'));
  assert.match(read(plugin.dir, 'opencode/agents/reviewer.md'), /OpenCode instructions/);

  for (const rel of ['opencode/agents/wrong.md', 'cursor/agents/wrong.md', '.cursor-plugin/plugin.json']) {
    const file = writeFile(copyRoot, rel, 'an edit to a reserved path');
    assert.throws(() => syncCopy(plugin, ids, holder), { code: 'ECOPYLAYOUT' });
    assert.ok(!exists(plugin.dir, rel));
    fs.rmSync(file);
  }
});

test('edits left by another window stay with the layout that published the copy', (t) => {
  const { root, repo, plugin, filtered } = fixture(t);
  const first = openWindow(root, 'project');
  const second = openWindow(root, 'project');
  t.after(() => { second.close(); first.close(); });
  const neutral = { ...plugin, copyProject: second.copyProject };
  const ids = idsOf(plugin);
  const neutralHolder = path.join(filtered, holderName(neutral));
  const { copyRoot } = syncCopy(neutral, ids, neutralHolder);
  const pending = cursorAgent('Edited before the window closed.');
  writeFile(copyRoot, COPY_AGENT, pending);
  second.close();

  const neutralBranch = path.join(root, 'neutral');
  fs.renameSync(repo, neutralBranch);
  writeFile(repo, '.cursor-plugin/marketplace.json', '{"name":"neutral-team","plugins":[{"name":"review","source":"./review"}]}');
  writeFile(repo, 'review/.cursor-plugin/plugin.json', '{"name":"review"}');
  writeFile(repo, 'review/agents/reviewer.md', cursorAgent('Legacy branch.'));
  const legacyPlugin = readCatalog(repo).plugins[0];
  const firstEntry = (p) => ({
    plugin: { ...p, copyProject: first.copyProject }, holder: path.join(filtered, holderName({ ...p, copyProject: first.copyProject })),
    ids: idsOf(p), hooksDisabled: false, held: new Set(),
  });
  const neverFail = (_plugin, _holder, err) => { throw err; };
  const legacyEntry = firstEntry(legacyPlugin);
  assert.notEqual(holderName({ ...legacyPlugin, copyProject: second.copyProject }), path.basename(neutralHolder));
  assert.throws(() => syncCopy(legacyPlugin, legacyEntry.ids, neutralHolder), { code: 'ESOURCEMISMATCH' });
  assert.deepEqual(recoverCopies(first, [legacyEntry], assert.fail, neverFail), []);
  assert.match(read(legacyPlugin.dir, COPY_AGENT), /Legacy branch/);
  assert.deepEqual(unsentEdits(neutralHolder), [{ rel: COPY_AGENT, copy: path.join(copyRoot, COPY_AGENT) }]);

  rmDir(repo);
  fs.renameSync(neutralBranch, repo);
  let recovered = false;
  assert.deepEqual(recoverCopies(first, [firstEntry(plugin)], (_plugin, result) => {
    recovered = result.actions.some(({ rel, action }) => rel === COPY_AGENT && action === 'toSource');
  }, neverFail), []);
  assert.ok(recovered);
  assert.equal(read(plugin.dir, CURSOR_AGENT), pending);
  assert.ok(!exists(plugin.dir, COPY_AGENT));
});

test('held files in a neutral source are matched by the actual source path', (t) => {
  const { plugin, filtered } = fixture(t);
  const source = 'cursor/hooks/check.sh';
  const copy = 'hooks/check.sh';
  writeFile(plugin.dir, source, '# new\n');
  const holder = path.join(filtered, holderName(plugin));
  const old = '# accepted\n';
  const held = new Map([[source, { bytes: Buffer.from(old), exec: true }]]);
  const { copyRoot } = syncCopy(plugin, idsOf(plugin), holder, false, held);
  assert.equal(read(copyRoot, copy), old);
  syncCopy(plugin, idsOf(plugin), holder, false, held);
  assert.equal(read(copyRoot, copy), old);
  assert.equal(read(plugin.dir, source), '# new\n');
  syncCopy(plugin, idsOf(plugin), holder);
  assert.equal(read(copyRoot, copy), '# new\n');
});

test('updating Cursor items uses the source paths and neutral marketplace rename record', async (t) => {
  const { root, repo, plugin } = fixture(t);
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 'local@example.test'], repo);
  git(['config', 'user.name', 'Local'], repo);
  commitAll(repo, 'Neutral fixture');
  const params = { run: makeGit(), repoDir: repo, seenFile: path.join(root, 'seen.json') };
  const first = await readSummary({ ...params, plugins: [plugin], baseline: true });
  assert.equal(first.fps.size, 4);
  const before = `review/cursor/mcp/${SERVER_B}`;
  const renamed = 'review/cursor/mcp/renamed';
  const marketplace = JSON.parse(read(repo, '.team-plugins/marketplace.json'));
  writeFile(repo, '.team-plugins/marketplace.json', JSON.stringify({ ...marketplace, renamed: { [before]: renamed } }));
  const mcp = JSON.parse(read(plugin.dir, 'cursor/mcp.json'));
  mcp.mcpServers.renamed = mcp.mcpServers[SERVER_B];
  delete mcp.mcpServers[SERVER_B];
  mcp.mcpServers[SERVER_A].url = 'http://127.0.0.1:9/update';
  writeFile(plugin.dir, 'cursor/mcp.json', JSON.stringify(mcp));
  writeFile(plugin.dir, CURSOR_AGENT, cursorAgent('Changed by the team.'));
  commitAll(repo, 'Update Cursor agent and servers');
  const next = await readSummary({ ...params, plugins: readCatalog(repo).plugins, previous: first });
  assert.equal(next.git.neutral, true);
  assert.deepEqual(next.git.renamed, { [before]: renamed });
  assert.equal(next.record.items[renamed].path, 'review/cursor/mcp.json');
  assert.equal(next.record.items[before], undefined);
  assert.equal(next.items.find(({ kind }) => kind === 'agent').path, `review/${CURSOR_AGENT}`);
  assert.deepEqual([...next.marks].sort(), [
    ['review/cursor/agents/reviewer.md', 'updated'], [`review/cursor/mcp/${SERVER_A}`, 'updated'],
  ]);
});

test('a matching 1.0.18 holder retains a pending edit and its generated-file protection', (t) => {
  const { root, filtered } = fixture(t);
  const repo = path.join(root, 'old');
  writeFile(repo, 'review/.cursor-plugin/plugin.json', '{"name":"review"}');
  const originalMcp = JSON.stringify({ mcpServers: { a: { url: 'http://127.0.0.1:9/a' }, b: { url: 'http://127.0.0.1:9/b' } } });
  writeFile(repo, 'review/mcp.json', originalMcp);
  writeFile(repo, `review/${COPY_AGENT}`, cursorAgent('Original.'));
  const plugin = { ...readCatalog(repo).plugins[0], managed: true, copyProject: 'project' };
  const ids = ['review/agents/reviewer.md', 'review/mcp/a'];
  const source = process.platform === 'win32' ? plugin.dir.toLowerCase() : plugin.dir;
  const oldHash = crypto.createHash('sha1').update(`review\n${ids.join('\n')}\0source:${source}`).digest('hex').slice(0, 12);
  const old = path.join(filtered, `review-${oldHash}`);
  const { copyRoot } = syncCopy(plugin, ids, old);
  const manifest = JSON.parse(read(old, '.team-plugins-sync.json'));
  delete manifest.folder;
  delete manifest.projected;
  writeFile(old, '.team-plugins-sync.json', JSON.stringify(manifest));
  const generated = read(copyRoot, 'mcp.json');
  writeFile(plugin.dir, 'mcp.json', generated); // the held server went away, so the file is no longer generated
  writeFile(copyRoot, 'mcp.json', 'An edit to a generated file.');
  writeFile(copyRoot, COPY_AGENT, cursorAgent('Pending edit.'));

  const holder = path.join(filtered, holderName(plugin));
  adoptSharedCopy(plugin, holder, ids);
  assert.ok(!fs.existsSync(old));
  const result = syncCopy({ ...readCatalog(repo).plugins[0], managed: true }, ids, holder);
  assert.deepEqual(result.conflicts, []);
  assert.equal(read(plugin.dir, 'mcp.json'), generated);
  assert.match(read(plugin.dir, COPY_AGENT), /Pending edit/);
  assert.ok(result.notes.some(({ reason }) => reason.includes('an edit of a generated file')));

  const unknown = path.join(filtered, 'old-unidentifiable-holder');
  writeFile(unknown, '.team-plugins-sync.json', '{"syncedAt":1,"files":["agents/reviewer.md"]}');
  writeFile(unknown, `review/${COPY_AGENT}`, 'Edited in an older copy.');
  assert.deepEqual(gcFiltered(filtered, [holder], -1000), []);
  assert.match(read(unknown, `review/${COPY_AGENT}`), /Edited in an older copy/);
});
