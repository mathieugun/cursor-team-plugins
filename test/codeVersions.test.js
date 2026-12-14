'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeGit } = require('../lib/git');
const { isScript, codeOf, keyAt, readCode, CODE_VERSION } = require('../lib/codeVersions');
const { tmpDir, rmDir, writeFile, git, commitAll } = require('./helpers');

const run = makeGit('git');

const SKILL = (name) => `---\nname: ${name}\ndescription: Skill ${name}.\n---\nbody\n`;

// A repository with one plugin `tools`: two skills (one nested in the other, both declared), a script in each, scripts/,
// hooks with a script, and two MCP servers.
function build(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  writeFile(
    root,
    'tools/.cursor-plugin/plugin.json',
    JSON.stringify({ name: 'tools', description: 'd', version: '1.0.0', skills: ['./skills/alpha', './skills/alpha/inner'] }),
  );
  writeFile(root, 'tools/skills/alpha/SKILL.md', SKILL('alpha'));
  writeFile(root, 'tools/skills/alpha/run.sh', 'echo alpha\n');
  writeFile(root, 'tools/skills/alpha/inner/SKILL.md', SKILL('inner'));
  writeFile(root, 'tools/skills/alpha/inner/inner.py', 'print(1)\n');
  writeFile(root, 'tools/scripts/lint.js', 'console.log(1);\n');
  writeFile(root, 'tools/notes.md', 'notes\n');
  writeFile(root, 'tools/hooks/hooks.json', JSON.stringify({ version: 1, hooks: { stop: [{ command: './hooks/stop.sh' }] } }));
  writeFile(root, 'tools/hooks/stop.sh', 'echo stop\n');
  writeFile(
    root,
    'tools/mcp.json',
    JSON.stringify({ mcpServers: { lint: { command: 'node', args: ['scripts/lint.js'] }, tickets: { url: 'https://example.com/mcp' } } }),
  );
  const head = commitAll(root, 'base');
  return { root, head };
}

async function code(t, rev, repo) {
  const workRoot = tmpDir();
  t.after(() => rmDir(workRoot));
  return codeOf({ run, repoDir: repo.root, rev: rev || repo.head, workRoot });
}

const plugin = (c) => c.code.plugins.find((p) => p.id === 'tools');

test('isScript: extensions, the executable bit and submodules', () => {
  assert.equal(isScript('a.sh', '100644'), true);
  assert.equal(isScript('A.PS1', '100644'), true);
  assert.equal(isScript('x.py', '100644'), true);
  assert.equal(isScript('run', '100755'), true);
  assert.equal(isScript('run', '100644'), false);
  assert.equal(isScript('notes.md', '100644'), false);
  assert.equal(isScript('data.json', '100644'), false);
  assert.equal(isScript('a.sh', '160000'), false);
  assert.equal(isScript('run', '160000'), false);
});

test('every script is listed, with the innermost skill whose folder holds it', async (t) => {
  const repo = build(t);
  const c = await code(t, null, repo);
  const p = plugin(c);
  const alpha = p.items.find((i) => i.name === 'alpha');
  const inner = p.items.find((i) => i.name === 'inner');
  assert.deepEqual([alpha.own, inner.own], [[], []]);
  assert.deepEqual(p.scripts.map((x) => [x.file, x.skill]), [
    ['tools/hooks/stop.sh', undefined],
    ['tools/scripts/lint.js', undefined],
    ['tools/skills/alpha/inner/inner.py', inner.id],
    ['tools/skills/alpha/run.sh', alpha.id],
  ]);
  const servers = p.items.filter((i) => i.kind === 'mcp');
  assert.deepEqual(servers.map((s) => s.name), ['lint', 'tickets']);
  assert.ok(servers.every((s) => s.own.length === 1 && s.own[0].type === 'server'));
  assert.deepEqual(servers[0].own[0].file, 'tools/mcp.json');
  const hooks = p.items.find((i) => i.kind === 'hooks');
  assert.equal(hooks.path, 'tools/hooks/hooks.json');
  assert.equal(hooks.own[0].type, 'hooks');
  assert.deepEqual(p.whole, []);
  const rule = p.items.filter((i) => i.kind === 'rule');
  assert.deepEqual(rule, []);
});

test('a declared root skill holds no script; an undeclared root SKILL.md is no item', async (t) => {
  const repo = build(t);
  writeFile(repo.root, 'rooted/.cursor-plugin/plugin.json', JSON.stringify({ name: 'rooted', skills: ['.'] }));
  writeFile(repo.root, 'rooted/SKILL.md', SKILL('rooted'));
  writeFile(repo.root, 'rooted/go.sh', 'echo\n');
  writeFile(repo.root, 'plain/.cursor-plugin/plugin.json', JSON.stringify({ name: 'plain' }));
  writeFile(repo.root, 'plain/SKILL.md', SKILL('plain'));
  const head = commitAll(repo.root, 'more');
  const c = await code(t, head, repo);
  const rooted = c.code.plugins.find((p) => p.id === 'rooted');
  assert.equal(rooted.items.length, 1);
  assert.deepEqual(rooted.items[0].own, []);
  assert.deepEqual(rooted.scripts.map((x) => [x.file, x.skill]), [['rooted/go.sh', undefined]]);
  assert.deepEqual(c.code.plugins.find((p) => p.id === 'plain').items, []);
});

test('mcpServers in plugin.json, inline or as a file, make the plugin a whole; {} does not', async (t) => {
  const repo = build(t);
  const manifest = (extra) => JSON.stringify({ name: 'decl', ...extra });
  writeFile(repo.root, 'decl/.cursor-plugin/plugin.json', manifest({ mcpServers: { a: { command: 'node' } } }));
  writeFile(repo.root, 'filed/.cursor-plugin/plugin.json', manifest({ name: 'filed', mcpServers: './servers.json' }));
  writeFile(repo.root, 'filed/servers.json', JSON.stringify({ mcpServers: { f: { command: 'node' } } }));
  writeFile(repo.root, 'empty/.cursor-plugin/plugin.json', JSON.stringify({ name: 'empty', mcpServers: {} }));
  const head = commitAll(repo.root, 'declared');
  const c = await code(t, head, repo);
  const get = (id) => c.code.plugins.find((p) => p.id === id);
  assert.equal(get('decl').whole.length, 1);
  assert.equal(get('decl').whole[0].type, 'declared');
  assert.equal(get('filed').whole.length, 1);
  assert.equal(get('empty').whole.length, 0);
  writeFile(repo.root, 'filed/servers.json', JSON.stringify({ mcpServers: { f: { command: 'node', args: ['x'] } } }));
  const next = commitAll(repo.root, 'file changes');
  const c2 = await code(t, next, repo);
  assert.notEqual(c2.code.plugins.find((p) => p.id === 'filed').whole[0].key, get('filed').whole[0].key);
  assert.equal(c2.code.plugins.find((p) => p.id === 'decl').whole[0].key, get('decl').whole[0].key);
  // keyAt agrees with codeOf for each type
  for (const [id, rev] of [['filed', head], ['decl', head]]) {
    const component = get(id).whole[0];
    assert.equal(await keyAt({ run, repoDir: repo.root, rev, component }), component.key);
  }
});

test('a manifest with mcpServers: the plugin\'s own MCP files belong to the whole, also with an empty declaration', async (t) => {
  const repo = build(t);
  const own = (arg) => JSON.stringify({ mcpServers: { o: { command: 'node', args: [arg] } } });
  writeFile(repo.root, 'decl/.cursor-plugin/plugin.json', JSON.stringify({ name: 'decl', mcpServers: { a: { command: 'node' } } }));
  writeFile(repo.root, 'empty/.cursor-plugin/plugin.json', JSON.stringify({ name: 'empty', mcpServers: {} }));
  writeFile(repo.root, 'empty/mcp.json', own('1'));
  writeFile(repo.root, 'cased/.cursor-plugin/plugin.json', JSON.stringify({ name: 'cased', mcpServers: './Servers.json' }));
  writeFile(repo.root, 'cased/servers.json', own('1'));
  const first = commitAll(repo.root, 'declared');
  const before = await code(t, first, repo);
  const whole = (c, id) => c.code.plugins.find((p) => p.id === id).whole[0];
  assert.deepEqual(whole(before, 'empty').files, ['empty/.cursor-plugin/plugin.json', 'empty/.mcp.json', 'empty/mcp.json']);
  writeFile(repo.root, 'decl/.mcp.json', own('2')); // added next to a declaration
  writeFile(repo.root, 'empty/mcp.json', own('2'));
  writeFile(repo.root, 'cased/servers.json', own('2'));
  const after = await code(t, commitAll(repo.root, 'own files'), repo);
  for (const id of ['decl', 'empty', 'cased']) {
    assert.notEqual(whole(after, id).key, whole(before, id).key, id);
    assert.equal(await keyAt({ run, repoDir: repo.root, rev: first, component: whole(after, id) }), whole(before, id).key, id);
  }
});

test('keyAt: the executable bit alone makes a file a script', async (t) => {
  const repo = build(t);
  writeFile(repo.root, 'tools/bin/run', 'echo run\n');
  const plain = commitAll(repo.root, 'a plain file');
  git(['update-index', '--chmod=+x', 'tools/bin/run'], repo.root);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'executable'], repo.root);
  const head = git(['rev-parse', 'HEAD'], repo.root);
  const component = plugin(await code(t, head, repo)).scripts.find((c) => c.file === 'tools/bin/run');
  assert.equal(await keyAt({ run, repoDir: repo.root, rev: head, component }), component.key);
  assert.equal(await keyAt({ run, repoDir: repo.root, rev: plain, component }), null);
});

test('keys ignore order, spacing, names, descriptions, versions, paths and modes, and follow content', async (t) => {
  const repo = build(t);
  const first = await code(t, null, repo);
  const keys = (c) => ({
    lint: plugin(c).items.find((i) => i.name === 'lint')?.own[0].key,
    tickets: plugin(c).items.find((i) => i.name === 'tickets')?.own[0].key,
    hooks: plugin(c).items.find((i) => i.kind === 'hooks')?.own[0].key,
    script: Object.fromEntries(plugin(c).scripts.map((x) => [path.basename(x.file), x.key])),
  });
  const before = keys(first);
  // reordered keys and other spacing in mcp.json, hooks.json; the manifest's description and version
  writeFile(
    repo.root,
    'tools/mcp.json',
    `{\n "mcpServers": {\n  "tickets": { "url": "https://example.com/mcp" },\n  "lint": { "args": ["scripts/lint.js"], "command": "node" }\n }\n}\n`,
  );
  writeFile(repo.root, 'tools/hooks/hooks.json', JSON.stringify({ hooks: { stop: [{ command: './hooks/stop.sh' }] }, version: 1 }, null, 4));
  writeFile(
    repo.root,
    'tools/.cursor-plugin/plugin.json',
    JSON.stringify({ name: 'tools', description: 'other', version: '2.0.0', skills: ['./skills/alpha', './skills/alpha/inner'] }),
  );
  const same = commitAll(repo.root, 'cosmetic');
  assert.deepEqual(keys(await code(t, same, repo)), before);
  // a moved script and a changed mode keep their keys
  fs.mkdirSync(path.join(repo.root, 'tools/bin'), { recursive: true });
  git(['mv', 'tools/scripts/lint.js', 'tools/bin/lint.js'], repo.root);
  git(['update-index', '--chmod=+x', 'tools/hooks/stop.sh'], repo.root);
  const moved = commitAll(repo.root, 'moved');
  assert.deepEqual(keys(await code(t, moved, repo)), before);
  // an argument, a hook command and a script byte change them
  writeFile(repo.root, 'tools/mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'node', args: ['x'] }, tickets: { url: 'https://example.com/mcp' } } }));
  writeFile(repo.root, 'tools/hooks/hooks.json', JSON.stringify({ version: 1, hooks: { stop: [{ command: './hooks/other.sh' }] } }));
  writeFile(repo.root, 'tools/bin/lint.js', 'console.log(2);\n');
  const changed = commitAll(repo.root, 'changed');
  const after = keys(await code(t, changed, repo));
  assert.notEqual(after.lint, before.lint);
  assert.equal(after.tickets, before.tickets);
  assert.notEqual(after.hooks, before.hooks);
  assert.notEqual(after.script['lint.js'], before.script['lint.js']);
  assert.equal(after.script['stop.sh'], before.script['stop.sh']);
});

test('a server renamed with the same content has the same key; hooks inline in plugin.json ignore its description and version', async (t) => {
  const repo = build(t);
  writeFile(
    repo.root,
    'inl/.cursor-plugin/plugin.json',
    JSON.stringify({ name: 'inl', version: '1', description: 'a', hooks: { version: 1, hooks: { stop: [{ command: 'echo' }] } } }),
  );
  const a = commitAll(repo.root, 'inline');
  const ca = await code(t, a, repo);
  const hooksOf = (c) => c.code.plugins.find((p) => p.id === 'inl').items.find((i) => i.kind === 'hooks');
  assert.ok(hooksOf(ca), 'inline hooks make a hook group');
  writeFile(
    repo.root,
    'inl/.cursor-plugin/plugin.json',
    JSON.stringify({ name: 'inl', version: '2', description: 'b', hooks: { version: 1, hooks: { stop: [{ command: 'echo' }] } } }),
  );
  const b = commitAll(repo.root, 'inline bumped');
  const cb = await code(t, b, repo);
  assert.equal(hooksOf(cb).own[0].key, hooksOf(ca).own[0].key);
  assert.equal(hooksOf(cb).own[0].file, 'inl/.cursor-plugin/plugin.json');
  assert.equal(await keyAt({ run, repoDir: repo.root, rev: b, component: hooksOf(cb).own[0] }), hooksOf(cb).own[0].key);
  const base = await code(t, null, repo);
  const lint = plugin(base).items.find((i) => i.name === 'lint').own[0];
  writeFile(repo.root, 'tools/mcp.json', JSON.stringify({ mcpServers: { linter: { command: 'node', args: ['scripts/lint.js'] }, tickets: { url: 'https://example.com/mcp' } } }));
  const renamed = commitAll(repo.root, 'renamed');
  const cr = await code(t, renamed, repo);
  assert.equal(plugin(cr).items.find((i) => i.name === 'linter').own[0].key, lint.key);
  assert.equal(await keyAt({ run, repoDir: repo.root, rev: renamed, component: lint }), null);
  assert.equal(await keyAt({ run, repoDir: repo.root, rev: repo.head, component: lint }), lint.key);
});

test('codeOf of an incoming commit leaves the clone alone and removes its folder', async (t) => {
  const repo = build(t);
  const side = git(['rev-parse', 'HEAD'], repo.root);
  git(['checkout', '-q', '-b', 'other'], repo.root);
  writeFile(repo.root, 'tools/scripts/lint.js', 'console.log(9);\n');
  const incoming = commitAll(repo.root, 'incoming');
  git(['checkout', '-q', 'main'], repo.root);
  writeFile(repo.root, 'tools/notes.md', 'edited\n');
  const statusBefore = git(['status', '--porcelain'], repo.root);
  const indexBefore = fs.readFileSync(path.join(repo.root, '.git', 'index'));
  const workRoot = tmpDir();
  t.after(() => rmDir(workRoot));
  const c = await codeOf({ run, repoDir: repo.root, rev: incoming, workRoot });
  assert.notEqual(plugin(c).scripts.find((x) => x.file.endsWith('lint.js')).key, plugin(await code(t, side, repo)).scripts.find((x) => x.file.endsWith('lint.js')).key);
  assert.equal(git(['status', '--porcelain'], repo.root), statusBefore);
  assert.equal(fs.readFileSync(path.join(repo.root, 'tools/notes.md'), 'utf8'), 'edited\n');
  assert.deepEqual(fs.readFileSync(path.join(repo.root, '.git', 'index')).equals(indexBefore), true);
  assert.deepEqual(fs.readdirSync(workRoot), []);
  // a failing checkout-index throws and still removes its folder
  const failing = (args, ...rest) => (args.includes('checkout-index') ? Promise.resolve({ code: 1, stdout: '', stderr: 'boom' }) : run(args, ...rest));
  await assert.rejects(() => codeOf({ run: failing, repoDir: repo.root, rev: incoming, workRoot }), /boom/);
  assert.deepEqual(fs.readdirSync(workRoot), []);
  // a folder left by a window that stopped half-way is removed after an hour
  const stale = path.join(workRoot, 'stale');
  fs.mkdirSync(stale);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  await codeOf({ run, repoDir: repo.root, rev: incoming, workRoot });
  assert.deepEqual(fs.readdirSync(workRoot), []);
});

test('codeOf of a tree equals codeOf of its commit', async (t) => {
  const repo = build(t);
  const tree = git(['rev-parse', `${repo.head}^{tree}`], repo.root);
  const a = await code(t, repo.head, repo);
  const b = await code(t, tree, repo);
  assert.deepEqual(b.code, a.code);
});

test('readCode: a second call does not compute; damaged, another version and old commits compute again', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'code', 'k.json');
  let computed = 0;
  const get = (commit) => readCode({ file, commit, compute: async () => ({ plugins: [], n: ++computed }) });
  assert.equal((await get('a')).n, 1);
  assert.equal((await get('a')).n, 1);
  assert.equal(computed, 1);
  fs.writeFileSync(file, '{ damaged');
  assert.equal((await get('a')).n, 2);
  fs.writeFileSync(file, JSON.stringify({ version: CODE_VERSION + 1, commits: { a: { plugins: [], n: 99 } } }));
  assert.equal((await get('a')).n, 3);
  for (let i = 0; i < 8; i++) {
    await get(`c${i}`);
  }
  // 'a' and c0..c7 were asked: the ninth commit dropped the first
  const kept = Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).commits);
  assert.equal(kept.length, 8);
  assert.ok(!kept.includes('a'));
  const before = computed;
  await get('a');
  assert.equal(computed, before + 1);
});
