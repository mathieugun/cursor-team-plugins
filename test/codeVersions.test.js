'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('fs');
const path = require('path');
const { makeGit } = require('../lib/git');
const { readCatalog } = require('../lib/catalog');
const { caseInsensitive } = require('../lib/fsUtil');
const { isScript, keyOfDisk, codeOf, refusedLink, keyAt, readCode, CODE_VERSION } = require('../lib/codeVersions');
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
  // a failing cat-file throws and leaves workRoot empty
  const failing = (args, ...rest) => (args.includes('cat-file') ? Promise.resolve({ code: 1, stdout: Buffer.alloc(0), stderr: 'boom' }) : run(args, ...rest));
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

test('codeOf spawns at most 2 git calls in normal repos and writes nothing to workRoot', async (t) => {
  const repo = build(t);
  const workRoot = tmpDir();
  t.after(() => rmDir(workRoot));
  const calls = [];
  const counted = (args, ...rest) => {
    calls.push(args);
    return run(args, ...rest);
  };
  const c = await codeOf({ run: counted, repoDir: repo.root, rev: repo.head, workRoot });
  assert.ok(plugin(c));
  assert.ok(calls.length <= 2, `expected <= 2 git calls, got ${calls.length}: ${JSON.stringify(calls)}`);
  assert.equal(calls[0][0], 'ls-tree');
  assert.equal(calls[1][0], 'cat-file');
  assert.deepEqual(fs.readdirSync(workRoot), []);
});

test('refusedLink checks symlinks in memory with at most 2 git calls', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ name: 'acme', metadata: { pluginRoot: 'packages' }, plugins: [{ name: 'tools', source: 'tools' }] }),
  );
  writeFile(root, 'packages/tools/.cursor-plugin/plugin.json', JSON.stringify({ name: 'tools' }));
  writeFile(root, 'docs/target.txt', 'ok\n');
  const hashText = (text) => {
    const r = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: text, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const commit = (message) => {
    git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], root);
    return git(['rev-parse', 'HEAD'], root);
  };
  // Add a symlink outside the plugin folder via git hash-object + update-index so it works identically on Windows too.
  git(['add', '-A'], root);
  const outsideOid = hashText('docs/target.txt');
  git(['update-index', '--add', '--cacheinfo', `120000,${outsideOid},outside-link`], root);
  const cleanHead = commit('outside link');

  const calls = [];
  const counted = (args, ...rest) => {
    calls.push(args);
    return run(args, ...rest);
  };
  assert.equal(await refusedLink({ run: counted, repoDir: root, treeish: cleanHead }), null);
  assert.ok(calls.length <= 2, `expected <= 2 git calls, got ${calls.length}: ${JSON.stringify(calls)}`);
  assert.ok(!calls.some((args) => args.includes('checkout-index') || args.includes('read-tree')));

  // Add a symlink inside packages/tools (custom pluginRoot).
  const insideOid = hashText('target.txt');
  git(['update-index', '--add', '--cacheinfo', `120000,${insideOid},packages/tools/bad-link`], root);
  const badHead = commit('inside link');

  const calls2 = [];
  const counted2 = (args, ...rest) => {
    calls2.push(args);
    return run(args, ...rest);
  };
  const err = await refusedLink({ run: counted2, repoDir: root, treeish: badHead });
  assert.ok(err);
  assert.equal(err.code, 'ETEAMLINK');
  assert.match(err.message, /packages\/tools\/bad-link/);
  assert.ok(calls2.length <= 2, `expected <= 2 git calls, got ${calls2.length}: ${JSON.stringify(calls2)}`);
});

// what codeOf lists must be what the same files give on this computer's disk, whatever its case rule
async function assertAsOnDisk(root, rev) {
  const { code: { plugins } } = await codeOf({ run, repoDir: root, rev });
  const ids = (list, key) => list.map((p) => [p.name ?? p.id, p[key].map((i) => i.id)]);
  assert.deepEqual(ids(plugins, 'items'), ids(readCatalog(root).plugins, 'children'));
  return plugins;
}

test('codeOf finds names in another case exactly when the disk does', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({
    name: 'acme', plugins: [{ name: 'tools', source: 'tools' }, { name: 'other', source: 'Other' }],
  }));
  writeFile(root, 'tools/.cursor-plugin/plugin.json', JSON.stringify({ name: 'tools' }));
  writeFile(root, 'tools/MCP.json', JSON.stringify({ mcpServers: { s: { command: 'node' } } }));
  writeFile(root, 'tools/hooks/Hooks.json', JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo' }] } }));
  writeFile(root, 'tools/skills/a/Skill.md', SKILL('a'));
  writeFile(root, 'other/mcp.json', JSON.stringify({ mcpServers: { o: { command: 'node' } } }));
  const plugins = await assertAsOnDisk(root, commitAll(root, 'names in another case'));
  const own = plugins.flatMap((p) => p.items).filter((i) => i.kind !== 'skill').map((i) => i.own.length);
  assert.deepEqual(own, caseInsensitive(root) ? [1, 1, 1] : [], 'each server and hook group has the component that pauses it');
});

test('keyOfDisk takes two names for one exactly when the disk does', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const letters = ['ss', 'fi', 'ﬁ', 'ẞ', 'e\u0301', 'E\u0301'];
  // Latin, Greek and Cyrillic
  for (const [from, to] of [[0x41, 0x5a], [0x61, 0x7a], [0xc0, 0x17f], [0x391, 0x3c9], [0x400, 0x45f]]) {
    for (let code = from; code <= to; code++) {
      letters.push(String.fromCharCode(code));
    }
  }
  const names = letters.filter((letter) => /\p{L}/u.test(letter)).map((letter) => `x${letter}y`);
  for (const name of names) {
    fs.writeFileSync(path.join(root, name), '');
  }
  const keyOf = keyOfDisk(root);
  const pairs = (idOf) => {
    const first = new Map();
    return names.flatMap((name) => {
      const id = idOf(name);
      if (!first.has(id)) {
        first.set(id, name);
      }
      return first.get(id) === name ? [] : [`${first.get(id)} = ${name}`];
    });
  };
  assert.deepEqual(pairs(keyOf), pairs((name) => fs.statSync(path.join(root, name), { bigint: true }).ino));
});

test('codeOf reads a repository with two names that only toUpperCase takes for one', async (t) => {
  const repo = build(t);
  writeFile(repo.root, 'docs/sinir.md', 'a\n');
  writeFile(repo.root, 'docs/sınır.md', 'b\n');
  assert.ok(plugin(await codeOf({ run, repoDir: repo.root, rev: commitAll(repo.root, 'two names') })));
});

// the clone has a filter (as git-crypt's) that encodes the files `attributes` names; returns the args of codeOf
function withFilter(t, attributes) {
  const root = tmpDir();
  const workRoot = tmpDir();
  t.after(() => [root, workRoot].forEach(rmDir));
  git(['init', '-q', '-b', 'main'], root);
  for (const side of ['clean', 'smudge']) {
    git(['config', `filter.rot.${side}`, "tr 'A-Za-z' 'N-ZA-Mn-za-m'"], root);
  }
  git(['config', 'filter.rot.required', 'true'], root);
  writeFile(root, '.gitattributes', attributes);
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'acme', plugins: [{ name: 'tools', source: 'packages/tools' }] }));
  writeFile(root, 'packages/tools/.cursor-plugin/plugin.json', JSON.stringify({ name: 'tools' }));
  return { run, repoDir: root, workRoot };
}

test('codeOf reads a filtered file as the disk holds it, so that a change of its server has another key', async (t) => {
  const args = withFilter(t, 'mcp.json filter=rot\n');
  const { repoDir: root, workRoot } = args;
  const codeWith = async (command) => {
    writeFile(root, 'packages/tools/mcp.json', JSON.stringify({ mcpServers: { s: { command } } }));
    const rev = commitAll(root, command);
    assert.doesNotMatch(git(['show', `${rev}:packages/tools/mcp.json`], root), /mcpServers/);
    const [{ items }] = (await codeOf({ ...args, rev })).code.plugins;
    assert.deepEqual(items.map((i) => [i.id, i.own.length]), [['tools/mcp/s', 1]]);
    return items[0].own[0].key;
  };
  assert.notEqual(await codeWith('one'), await codeWith('two'));
  assert.deepEqual(fs.readdirSync(workRoot), []);
  assert.equal(git(['status', '--porcelain'], root), '');
  // the filter can't run: an error, never a server that isn't listed
  git(['config', 'filter.rot.smudge', 'false'], root);
  await assert.rejects(() => codeOf({ ...args, rev: 'HEAD' }), /checkout-index/);
  assert.deepEqual(fs.readdirSync(workRoot), []);
});

test('refusedLink finds the plugin folders of a filtered marketplace.json', async (t) => {
  const args = withFilter(t, 'marketplace.json filter=rot\n');
  const { repoDir: root } = args;
  commitAll(root, 'base');
  const oid = git(['rev-parse', 'HEAD:.gitattributes'], root);
  git(['update-index', '--add', '--cacheinfo', `120000,${oid},packages/tools/link`], root);
  const err = await refusedLink({ ...args, treeish: git(['write-tree'], root) });
  assert.match(err.message, /packages\/tools\/link/);
});

test('files of git-lfs and commented-out filters cost no other git call', async (t) => {
  const args = withFilter(t, '*.png filter=lfs diff=lfs merge=lfs -text\n# mcp.json filter=rot\n');
  const rev = commitAll(args.repoDir, 'lfs and comment');
  const calls = [];
  const counted = (gitArgs, ...rest) => {
    calls.push(gitArgs[0]);
    return run(gitArgs, ...rest);
  };
  await codeOf({ ...args, run: counted, rev });
  assert.deepEqual(calls, ['ls-tree', 'cat-file']);
});

test('codeOf uses .gitattributes of the incoming commit even when the working tree has another', async (t) => {
  const args = withFilter(t, '# empty\n');
  const { repoDir: root, workRoot } = args;
  commitAll(root, 'base without filter');
  git(['checkout', '-q', '-b', 'incoming'], root);
  writeFile(root, '.gitattributes', 'mcp.json filter=rot\n');
  writeFile(root, 'packages/tools/mcp.json', JSON.stringify({ mcpServers: { s: { command: 'node' } } }));
  const incoming = commitAll(root, 'incoming adds filter');
  git(['checkout', '-q', 'main'], root);
  assert.equal(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8').trim(), '# empty'); // CRLF on Windows
  const [{ items }] = (await codeOf({ ...args, rev: incoming })).code.plugins;
  assert.deepEqual(items.map((i) => [i.id, i.own.length]), [['tools/mcp/s', 1]]);
  assert.deepEqual(fs.readdirSync(workRoot), []);
});

// a filter of git's long-running protocol (`filter.<name>.process`) that decodes rot13
const ROT_PROCESS = `
const { readSync, writeSync } = require('fs');
const read = (size) => {
  const buf = Buffer.alloc(size);
  for (let at = 0; at < size;) {
    const n = readSync(0, buf, at, size - at);
    if (n === 0) process.exit(0);
    at += n;
  }
  return buf;
};
const list = () => {
  const parts = [];
  for (;;) {
    const size = parseInt(read(4).toString(), 16);
    if (size === 0) return parts;
    parts.push(read(size - 4));
  }
};
const send = (...lines) => {
  for (const line of lines) {
    const buf = Buffer.from(line);
    writeSync(1, (buf.length + 4).toString(16).padStart(4, '0'));
    writeSync(1, buf);
  }
  writeSync(1, '0000');
};
list();
send('git-filter-server\\n', 'version=2\\n');
list();
send('capability=smudge\\n');
for (;;) {
  list();
  const text = Buffer.concat(list()).toString();
  send('status=success\\n');
  send(text.replace(/[a-z]/gi, (c) => String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13))));
  send();
}
`;

// The node of this run, for a shell: a Linux host with only a Cursor server has none on PATH.
const NODE = `ELECTRON_RUN_AS_NODE=1 "${process.execPath.replace(/\\/g, '/')}"`;

test('codeOf runs a filter that is a script of the repository, the clone\'s and never the incoming commit\'s', async (t) => {
  const args = withFilter(t, 'mcp.json filter=rot\n');
  const { repoDir: root, workRoot } = args;
  writeFile(root, 'bin/rot.sh', "tr 'A-Za-z' 'N-ZA-Mn-za-m'\n");
  writeFile(root, 'bin/rot.js', ROT_PROCESS);
  const base = commitAll(root, 'base');
  writeFile(root, 'packages/tools/mcp.json', JSON.stringify({ mcpServers: { s: { command: 'node' } } }));
  writeFile(root, 'bin/rot.sh', 'echo {}\n');
  writeFile(root, 'bin/rot.js', 'process.exit(1);\n');
  const incoming = commitAll(root, 'incoming changes the scripts');
  git(['reset', '-q', '--hard', base], root);
  const servers = async () => (await codeOf({ ...args, rev: incoming })).code.plugins[0].items.map((i) => [i.id, i.own.length]);
  for (const required of ['true', 'false']) {
    git(['config', 'filter.rot.required', required], root);
    git(['config', 'filter.rot.smudge', 'sh ./bin/rot.sh'], root);
    assert.deepEqual(await servers(), [['tools/mcp/s', 1]], `smudge, required ${required}`);
    git(['config', 'filter.rot.smudge', 'false'], root);
    git(['config', 'filter.rot.process', `${NODE} ./bin/rot.js`], root);
    assert.deepEqual(await servers(), [['tools/mcp/s', 1]], `process, required ${required}`);
    git(['config', '--unset', 'filter.rot.process'], root);
  }
  assert.deepEqual(fs.readdirSync(workRoot), []);
});

test('codeOf fails when the filter settings can\'t be read, and does not when there are none', async (t) => {
  const args = withFilter(t, 'mcp.json filter=rot\n');
  const { repoDir: root, workRoot } = args;
  writeFile(root, 'packages/tools/mcp.json', JSON.stringify({ mcpServers: { s: { command: 'node' } } }));
  const rev = commitAll(root, 'base');
  git(['config', 'filter.rot.required', 'false'], root);
  // what makeGit gives for a git that was killed: the code of a lookup that finds nothing, and no message
  const killed = (gitArgs, ...rest) =>
    gitArgs[0] === 'config' ? Promise.resolve({ code: 1, stdout: '', stderr: '' }) : run(gitArgs, ...rest);
  await assert.rejects(() => codeOf({ ...args, run: killed, rev }), /git config .* failed/);
  assert.deepEqual(fs.readdirSync(workRoot), []);
  git(['config', '--remove-section', 'filter.rot'], root);
  assert.deepEqual((await codeOf({ ...args, rev })).code.plugins.map((p) => p.id), ['tools']);
});

test('codeOf merges folders that differ in case and refuses two such files, as the disk would', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  writeFile(root, 'tools/.cursor-plugin/plugin.json', JSON.stringify({ name: 'tools' }));
  writeFile(root, 'servers.json', JSON.stringify({ mcpServers: { s: { command: 'node' } } }));
  commitAll(root, 'base');
  const oid = git(['rev-parse', 'HEAD:servers.json'], root);
  // the index can hold both names on every system
  const treeWith = (...files) => {
    for (const file of files) {
      git(['-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${oid},${file}`], root);
    }
    return git(['write-tree'], root);
  };
  const folded = caseInsensitive(root);
  const merged = await codeOf({ run, repoDir: root, rev: treeWith('Tools/mcp.json') });
  assert.deepEqual(plugin(merged).items.map((i) => i.id), folded ? ['tools/mcp/s'] : []);
  const both = codeOf({ run, repoDir: root, rev: treeWith('tools/mcp.json') });
  if (folded) {
    await assert.rejects(both, /have the same name on this computer/);
  } else {
    assert.deepEqual(plugin(await both).items.map((i) => i.id), ['tools/mcp/s']);
  }
});

test('codeOf reads text files over the git output limit only when a plugin has them', async (t) => {
  const repo = build(t);
  const big = 'x'.repeat(17 * 1024 * 1024);
  writeFile(repo.root, 'docs/big.txt', big);
  const outside = commitAll(repo.root, 'big file outside the plugins');
  const inputs = [];
  const seen = (args, cwd, timeout, options) => {
    inputs.push(options?.input ?? '');
    return run(args, cwd, timeout, options);
  };
  assert.ok(plugin(await codeOf({ run: seen, repoDir: repo.root, rev: outside })));
  assert.ok(!inputs.join('').includes(git(['rev-parse', `${outside}:docs/big.txt`], repo.root)));
  writeFile(repo.root, 'tools/commands/big.md', big);
  const inside = commitAll(repo.root, 'big command');
  assert.ok(plugin(await codeOf({ run, repoDir: repo.root, rev: inside })).items.some((i) => i.id === 'tools/commands/big.md'));
});

test('codeOf reads what a committed link names', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  writeFile(root, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p' }));
  writeFile(root, 'p/shared/x.tmpl', SKILL('x'));
  writeFile(root, 'p/shared/servers.json', JSON.stringify({ mcpServers: { s: { command: 'node' } } }));
  commitAll(root, 'base');
  for (const [file, target] of [['p/skills/x/SKILL.md', '../../shared/x.tmpl'], ['p/mcp.json', 'shared/servers.json']]) {
    const r = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: target, encoding: 'utf8' });
    git(['update-index', '--add', '--cacheinfo', `120000,${r.stdout.trim()},${file}`], root);
  }
  const { code: { plugins } } = await codeOf({ run, repoDir: root, rev: git(['write-tree'], root) });
  assert.deepEqual(plugins[0].items.map((i) => [i.id, i.own.length]), [['p/skills/x', 0], ['p/mcp/s', 1]]);
});

test('codeOf loads declared custom hooks and rule paths on demand', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  writeFile(
    root,
    'custom/.cursor-plugin/plugin.json',
    JSON.stringify({ name: 'custom', hooks: './cfg/my-hooks.json', rules: ['./notes/rule.custom'] }),
  );
  writeFile(
    root,
    'custom/cfg/my-hooks.json',
    JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo done' }] } }),
  );
  writeFile(root, 'custom/notes/rule.custom', '---\ndescription: Custom rule\n---\nrule body\n');
  const head = commitAll(root, 'custom paths');

  const workRoot = tmpDir();
  t.after(() => rmDir(workRoot));
  const c = await codeOf({ run, repoDir: root, rev: head, workRoot });
  const p = c.code.plugins.find((x) => x.id === 'custom');
  assert.ok(p);
  const rule = p.items.find((i) => i.kind === 'rule');
  assert.ok(rule, 'custom rule file was read on demand');
  assert.equal(rule.path, 'custom/notes/rule.custom');
  const hooks = p.items.find((i) => i.kind === 'hooks');
  assert.ok(hooks, 'custom hooks file was read on demand');
  assert.equal(hooks.path, 'custom/cfg/my-hooks.json');
  assert.equal(hooks.own.length, 1);
  assert.equal(hooks.own[0].type, 'hooks');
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

// ---- agents -----------------------------------------------------------------------------------------------------------

const OC_AGENT = (rules, body = 'Do it.') => `---\nname: a\nmode: subagent\npermissions:\n${rules}\n---\n${body}\n`;
const DENY = '  - { action: "*", resource: "*", effect: deny }';
const ALLOW = '  - { action: read, resource: "*", effect: allow }';

test('an agent with a valid OpenCode version is a component: its path and its text, not its line endings', async (t) => {
  assert.equal(CODE_VERSION, 6);
  const repo = build(t);
  git(['config', 'core.autocrlf', 'false'], repo.root); // Git for Windows would commit no CRLF, so nothing
  for (const name of ['a', 'b', 'bad', 'none']) {
    writeFile(repo.root, `tools/agents/${name}.md`, `---\nname: ${name}\n---\nx\n`);
  }
  writeFile(repo.root, 'tools/opencode/agents/a.md', OC_AGENT(`${DENY}\n${ALLOW}`));
  writeFile(repo.root, 'tools/opencode/agents/b.md', OC_AGENT(`${DENY}\n${ALLOW}`));
  writeFile(repo.root, 'tools/opencode/agents/bad.md', '---\nname: bad\nreadonly: true\n---\nx\n');
  writeFile(repo.root, 'tools/opencode/converted.json', JSON.stringify({
    version: 1, agents: { 'a.md': { source: 'source', written: 'written' } }, servers: {},
  }));
  const agentsAt = async (message) => {
    const c = await code(t, commitAll(repo.root, message), repo);
    return Object.fromEntries(plugin(c).items.filter((i) => i.id.includes('/opencode/agents/')).map((i) => [i.name, i]));
  };
  const first = await agentsAt('agents');
  assert.deepEqual([first.bad.own, first.none], [[], undefined]);
  const [a] = first.a.own;
  assert.deepEqual([first.a.path, a.type, a.file], ['tools/opencode/agents/a.md', 'agent', 'tools/opencode/agents/a.md']);
  assert.notEqual(a.key, first.b.own[0].key, 'accepted for one is not accepted for another');
  const keyAtHead = () => keyAt({ run, repoDir: repo.root, rev: 'HEAD', component: a });
  assert.equal(await keyAtHead(), a.key);

  // the instructions alone count, the line endings don't
  const text = OC_AGENT(`${DENY}\n${ALLOW}`);
  writeFile(repo.root, 'tools/opencode/agents/a.md', text.replace(/\n/g, '\r\n'));
  assert.equal((await agentsAt('line endings')).a.own[0].key, a.key);
  writeFile(repo.root, 'tools/opencode/agents/a.md', text.replace('Do it.', 'Other.'));
  assert.notEqual((await agentsAt('text')).a.own[0].key, a.key);
  assert.notEqual(await keyAtHead(), a.key);
  // no agent without Cursor's file, or with an executable one
  writeFile(repo.root, 'tools/opencode/agents/a.md', text);
  commitAll(repo.root, 'back');
  assert.equal(await keyAtHead(), a.key);
  git(['update-index', '--chmod=+x', 'tools/opencode/agents/a.md'], repo.root);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'executable'], repo.root);
  assert.equal(await keyAtHead(), null);
  assert.deepEqual(plugin(await code(t, git(['rev-parse', 'HEAD'], repo.root), repo)).items.find((i) => i.id === 'tools/opencode/agents/a.md').own, []);
  git(['update-index', '--chmod=-x', 'tools/opencode/agents/a.md'], repo.root);
  git(['rm', '-q', '--cached', 'tools/agents/a.md'], repo.root);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'no source'], repo.root);
  assert.equal(await keyAtHead(), null);
  git(['rm', '-q', '--cached', 'tools/agents/b.md'], repo.root);
  commitAll(repo.root, 'native agent has no source');
  assert.equal(await keyAt({ run, repoDir: repo.root, rev: 'HEAD', component: first.b.own[0] }), first.b.own[0].key);
  writeFile(repo.root, 'tools/opencode/agents/a.md', 'no frontmatter: {\n---\n');
  git(['rm', '-q', 'tools/opencode/agents/b.md'], repo.root);
  commitAll(repo.root, 'gone');
  assert.equal(await keyAt({ run, repoDir: repo.root, rev: 'HEAD', component: first.b.own[0] }), null);
});
