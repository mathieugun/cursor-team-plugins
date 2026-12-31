'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCatalog, frontmatterField } = require('../lib/catalog');
const { checkItemText } = require('../lib/checks');
const {
  NAME_RULE,
  SERVER_RULE,
  nameError,
  itemNameError,
  serverNameError,
  yamlScalar,
  itemFile,
  createItem,
  splitCommandLine,
  mcpEntry,
  addMcpServer,
  createPlugin,
  movePlugin,
  renameIds,
  declaredPathsError,
  pluginDirError,
  destinationError,
  publishFile,
  publishError,
  repoRelative,
} = require('../lib/authoring');
const { applyConversion, planConversion } = require('../lib/openCodeConvert');
const { SKIPPED } = require('../lib/teamLinks');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  return root;
}

const readText = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const marketplace = (root) => JSON.parse(readText(root, '.cursor-plugin', 'marketplace.json'));

test('nameError', () => {
  for (const ok of ['code-review', 'a', 'v1.2', 'x9', 'a'.repeat(64)]) {
    assert.equal(nameError(ok), '', ok);
  }
  for (const bad of ['Code', '-a', 'a-', 'a_b', 'a b', '', 'a'.repeat(65)]) {
    assert.equal(nameError(bad), NAME_RULE, bad);
  }
});

test('serverNameError', () => {
  for (const ok of ['lint', 'My_server-1', 'a.b']) {
    assert.equal(serverNameError(ok), '', ok);
  }
  for (const bad of ['.x', 'a b', 'a/b', '']) {
    assert.equal(serverNameError(bad), SERVER_RULE, bad);
  }
});

test('yamlScalar', () => {
  assert.equal(yamlScalar('Review a change.'), 'Review a change.');
  assert.equal(yamlScalar('Fix: bugs'), '"Fix: bugs"');
  assert.equal(yamlScalar('#tag'), '"#tag"');
  assert.equal(yamlScalar('- item'), '"- item"');
  assert.equal(yamlScalar('say "hi"'), 'say "hi"');
  assert.equal(yamlScalar('  padded  '), 'padded');
  assert.equal(yamlScalar('2026-11-27'), '"2026-11-27"');
  assert.equal(yamlScalar('true'), '"true"');
  assert.equal(yamlScalar('No'), '"No"');
  assert.equal(yamlScalar('123abc'), '"123abc"');
  assert.equal(yamlScalar('Checks code'), 'Checks code');
  assert.equal(yamlScalar('yes please'), 'yes please');
});

test('itemFile quotes a name that YAML would read as something else', () => {
  assert.ok(itemFile('skill', '123', 'd').text.includes('\nname: "123"\n'));
  assert.ok(itemFile('agent', 'true', 'd').text.includes('\nname: "true"\n'));
  assert.ok(itemFile('skill', 'code-review', 'd').text.includes('\nname: code-review\n'));
});

test('a new item reads back its description, whatever it looks like', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p');
  const dir = path.join(root, 'p');
  let i = 0;
  for (const kind of ['skill', 'rule', 'command', 'agent']) {
    for (const d of ['2026-11-27', 'true', 'null', '123', 'True', '1e3']) {
      const made = createItem(dir, kind, `n-${i++}`, d);
      assert.ok(made.file, made.error);
      const text = readText(made.file);
      assert.deepEqual(checkItemText(kind, text, made.file), [], `${kind} ${d}`);
      assert.equal(frontmatterField(text, 'description'), d, `${kind} ${d}`);
    }
  }
});

test('itemFile', () => {
  // the path and the frontmatter block are the contract; the body is a placeholder for the author to replace
  const cases = [
    [itemFile('skill', 'code-review', 'Review a change.'), 'skills/code-review/SKILL.md', '---\nname: code-review\ndescription: Review a change.\n---\n'],
    [itemFile('rule', 'style', 'House style.'), 'rules/style.mdc', '---\ndescription: House style.\nalwaysApply: false\n---\n'],
    [
      itemFile('command', 'review-pr', 'Review the open pull request.'),
      'commands/review-pr.md',
      '---\ndescription: Review the open pull request.\n---\n',
    ],
    [itemFile('agent', 'reviewer', 'Reviews a diff.'), 'agents/reviewer.md', '---\nname: reviewer\ndescription: Reviews a diff.\n---\n'],
  ];
  for (const [r, rel, block] of cases) {
    assert.equal(r.rel, rel);
    assert.ok(r.text.startsWith(block), r.text);
    assert.ok(r.text.slice(block.length).trim().length > 0, rel);
  }
  assert.ok(itemFile('skill', 'x', 'Fix: bugs').text.includes('\ndescription: "Fix: bugs"\n'));
});

test('createItem writes files the catalog reads back', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p');
  const dir = path.join(root, 'p');
  const made = [
    createItem(dir, 'skill', 'code-review', 'Review a change.'),
    createItem(dir, 'rule', 'style', 'House style.'),
    createItem(dir, 'command', 'review-pr', 'Review the open pull request.'),
    createItem(dir, 'agent', 'reviewer', 'Reviews a diff.'),
  ];
  assert.ok(made.every((m) => typeof m.file === 'string' && fs.existsSync(m.file)));
  assert.equal(made[0].file, path.join(dir, 'skills', 'code-review', 'SKILL.md'));
  const { plugins, warnings } = readCatalog(root);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    plugins[0].children.map((c) => [c.id, c.description]),
    [
      ['p/skills/code-review', 'Review a change.'],
      ['p/rules/style.mdc', 'House style.'],
      ['p/commands/review-pr.md', 'Review the open pull request.'],
      ['p/agents/reviewer.md', 'Reviews a diff.'],
    ],
  );
  // a description with a colon survives the round trip
  assert.ok(createItem(dir, 'skill', 'colon', 'Fix: bugs').file);
  assert.equal(readCatalog(root).plugins[0].children.find((c) => c.name === 'colon').description, 'Fix: bugs');

  assert.deepEqual(createItem(dir, 'skill', 'code-review', 'again'), { error: 'skills/code-review already exists' });
  writeFile(root, 'p/rules/x.md', 'x');
  assert.deepEqual(createItem(dir, 'rule', 'x', 'd'), { error: 'rules/x.md already exists' });
  writeFile(root, 'p/commands/y.txt', 'y');
  assert.deepEqual(createItem(dir, 'command', 'y', 'd'), { error: 'commands/y.txt already exists' });
  assert.deepEqual(createItem(dir, 'agent', 'Bad', 'd'), { error: NAME_RULE });
  assert.equal(fs.existsSync(path.join(dir, 'agents', 'Bad.md')), false);
  assert.match(createItem(dir, 'skill', 'venv', 'd').error, /can't be named venv/);
  assert.equal(fs.existsSync(path.join(dir, 'skills', 'venv')), false);
});

test('a skill or a plugin has no name whose folder is not checked for links', () => {
  for (const name of SKIPPED) {
    assert.notEqual(itemNameError('skill', name), '', name);
    assert.notEqual(itemNameError('plugin', name), '', name);
  }
  assert.equal(itemNameError('skill', 'venv-tools'), '');
  for (const kind of ['rule', 'command', 'agent', 'mcp']) {
    assert.equal(itemNameError(kind, 'venv'), '', kind); // a file, or an entry of mcp.json
  }
  assert.equal(itemNameError('rule', 'Bad'), NAME_RULE);
  assert.equal(itemNameError('mcp', 'Bad'), '');
});

test('splitCommandLine', () => {
  assert.deepEqual(splitCommandLine('node server.js --port 3000'), ['node', 'server.js', '--port', '3000']);
  assert.deepEqual(splitCommandLine('"C:\\Program Files\\x.exe" a'), ['C:\\Program Files\\x.exe', 'a']);
  assert.deepEqual(splitCommandLine('  npx  -y pkg '), ['npx', '-y', 'pkg']);
  assert.deepEqual(splitCommandLine('a ""'), ['a', '']);
  assert.equal(splitCommandLine('"open'), null);
  assert.deepEqual(splitCommandLine(''), []);
});

test('mcpEntry', () => {
  assert.deepEqual(mcpEntry({ command: 'npx -y srv' }), { command: 'npx', args: ['-y', 'srv'] });
  assert.deepEqual(mcpEntry({ command: 'srv' }), { command: 'srv' });
  assert.deepEqual(mcpEntry({ url: 'http://h/x' }), { url: 'http://h/x' });
});

test('addMcpServer', (t) => {
  const root = fixture(t);

  // no file: mcp.json is created
  makePlugin(root, 'fresh');
  const fresh = path.join(root, 'fresh');
  const r = addMcpServer(fresh, 'lint', { url: 'http://h/lint' });
  assert.equal(r.file, path.join(fresh, 'mcp.json'));
  assert.equal(readText(fresh, 'mcp.json'), '{\n  "mcpServers": {\n    "lint": {\n      "url": "http://h/lint"\n    }\n  }\n}\n');

  // an existing mcp.json keeps its servers
  makePlugin(root, 'p', { extra: { 'mcp.json': '{"mcpServers":{"a":{"command":"x"}}}' } });
  const p = path.join(root, 'p');
  assert.equal(addMcpServer(p, 'b', { command: 'y' }).file, path.join(p, 'mcp.json'));
  assert.deepEqual(JSON.parse(readText(p, 'mcp.json')), { mcpServers: { a: { command: 'x' }, b: { command: 'y' } } });
  const plugin = readCatalog(root).plugins.find((x) => x.name === 'p');
  assert.deepEqual(plugin.children.map((c) => c.id), ['p/mcp/a', 'p/mcp/b']);

  // only .mcp.json: written there
  makePlugin(root, 'dot', { extra: { '.mcp.json': '{"mcpServers":{"a":{"command":"x"}}}' } });
  const dot = path.join(root, 'dot');
  assert.equal(addMcpServer(dot, 'b', { command: 'y' }).file, path.join(dot, '.mcp.json'));
  assert.equal(fs.existsSync(path.join(dot, 'mcp.json')), false);

  // top-level form: stays top-level
  makePlugin(root, 'top', { extra: { 'mcp.json': '{"a":{"command":"x"}}' } });
  const top = path.join(root, 'top');
  addMcpServer(top, 'b', { command: 'y' });
  assert.deepEqual(JSON.parse(readText(top, 'mcp.json')), { a: { command: 'x' }, b: { command: 'y' } });

  // {}: mcpServers is created
  makePlugin(root, 'empty', { extra: { 'mcp.json': '{}' } });
  const empty = path.join(root, 'empty');
  addMcpServer(empty, 'a', { command: 'x' });
  assert.deepEqual(JSON.parse(readText(empty, 'mcp.json')), { mcpServers: { a: { command: 'x' } } });

  // the name is in the other file
  makePlugin(root, 'both', { extra: { 'mcp.json': '{"mcpServers":{"z":{"command":"x"}}}', '.mcp.json': '{"mcpServers":{"a":{"command":"x"}}}' } });
  assert.deepEqual(addMcpServer(path.join(root, 'both'), 'a', { command: 'y' }), {
    error: '.mcp.json already has a server named a',
  });

  // invalid JSON: error, file unchanged
  makePlugin(root, 'bad', { extra: { 'mcp.json': '{ nope' } });
  const bad = addMcpServer(path.join(root, 'bad'), 'a', { command: 'x' });
  assert.ok(bad.error.startsWith('mcp.json: '), bad.error);
  assert.equal(readText(root, 'bad', 'mcp.json'), '{ nope');

  assert.deepEqual(addMcpServer(fresh, 'a b', { command: 'x' }), { error: SERVER_RULE });
});

const JSONC_IN =
  '{\n  // team servers\n  "mcpServers": {\n    "a": { "command": "x" }, // main\n  },\n}\n';
const JSONC_OUT =
  '{\n  // team servers\n  "mcpServers": {\n    "a": { "command": "x" }, // main\n' +
  '    "b": {\n      "command": "y"\n    }\n  },\n}\n';

test('addMcpServer keeps comments and accepts a trailing comma', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { extra: { 'mcp.json': JSONC_IN } });
  const p = path.join(root, 'p');
  assert.deepEqual(addMcpServer(p, 'b', { command: 'y' }), { file: path.join(p, 'mcp.json') });
  assert.equal(readText(p, 'mcp.json'), JSONC_OUT);
  const plugin = readCatalog(root).plugins.find((x) => x.name === 'p');
  assert.deepEqual(plugin.children.map((c) => c.id), ['p/mcp/a', 'p/mcp/b']);
});

test('addMcpServer refuses a "mcpServers" that is not an object', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { extra: { 'mcp.json': '{"mcpServers": null}' } });
  const p = path.join(root, 'p');
  assert.deepEqual(addMcpServer(p, 'a', { command: 'x' }), { error: 'mcp.json: "mcpServers" is not an object' });
  assert.equal(readText(p, 'mcp.json'), '{"mcpServers": null}');
});

function teamRepo(root, extra = {}) {
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'team', plugins: [{ name: 'a', source: './a' }], ...extra }));
  makePlugin(root, extra.metadata && extra.metadata.pluginRoot ? `${extra.metadata.pluginRoot}/a` : 'a', { name: 'a' });
}

test('createPlugin with a marketplace that lists its plugins', (t) => {
  const root = fixture(t);
  teamRepo(root);
  const r = createPlugin(root, { name: 'tool', description: ' A tool. ' });
  assert.deepEqual(r, { dir: path.join(root, 'tool') });
  assert.equal(
    readText(root, 'tool', '.cursor-plugin', 'plugin.json'),
    '{\n  "name": "tool",\n  "description": "A tool.",\n  "version": "0.1.0"\n}\n',
  );
  const plugins = marketplace(root).plugins;
  assert.deepEqual(plugins[plugins.length - 1], { name: 'tool', source: './tool', description: 'A tool.' });
  assert.deepEqual(readCatalog(root).plugins.map((p) => p.name), ['a', 'tool']);

  // no description: none in plugin.json nor in the marketplace
  assert.ok(createPlugin(root, { name: 'bare', description: '' }).dir);
  assert.deepEqual(JSON.parse(readText(root, 'bare', '.cursor-plugin', 'plugin.json')), { name: 'bare', version: '0.1.0' });
  assert.deepEqual(marketplace(root).plugins.pop(), { name: 'bare', source: './bare' });

  assert.deepEqual(createPlugin(root, { name: 'tool', description: '' }), { error: 'tool already exists' });
  assert.deepEqual(createPlugin(root, { name: 'Bad', description: '' }), { error: NAME_RULE });
  assert.match(createPlugin(root, { name: 'venv', description: '' }).error, /plugin can't be named venv/);
});

test('createPlugin under metadata.pluginRoot', (t) => {
  const root = fixture(t);
  teamRepo(root, { metadata: { pluginRoot: 'plugins' } });
  const r = createPlugin(root, { name: 'tool', description: '' });
  assert.deepEqual(r, { dir: path.join(root, 'plugins', 'tool') });
  assert.ok(fs.existsSync(path.join(root, 'plugins', 'tool', '.cursor-plugin', 'plugin.json')));
  const plugins = marketplace(root).plugins;
  assert.equal(plugins[plugins.length - 1].source, './tool');
  assert.deepEqual(readCatalog(root).plugins.map((p) => p.name), ['a', 'tool']);
});

test('createPlugin leaves a marketplace without plugins alone', (t) => {
  const root = fixture(t);
  writeFile(root, '.cursor-plugin/marketplace.json', '{ "name": "team" }');
  makePlugin(root, 'a');
  assert.ok(createPlugin(root, { name: 'tool', description: 'x' }).dir);
  assert.equal(readText(root, '.cursor-plugin', 'marketplace.json'), '{ "name": "team" }');
  assert.deepEqual(readCatalog(root).plugins.map((p) => p.name), ['a', 'tool']);

  const bare = fixture(t);
  makePlugin(bare, 'a');
  assert.ok(createPlugin(bare, { name: 'tool', description: '' }).dir);
  assert.equal(fs.existsSync(path.join(bare, '.cursor-plugin')), false);
});

test('createPlugin refuses a taken name and a broken marketplace', (t) => {
  const root = fixture(t);
  teamRepo(root);
  makePlugin(root, 'other', { name: 'tool' });
  const market = marketplace(root);
  market.plugins.push({ name: 'other', source: './other' });
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify(market));
  assert.deepEqual(createPlugin(root, { name: 'tool', description: '' }), {
    error: 'a plugin named tool already exists in this repository',
  });
  assert.equal(fs.existsSync(path.join(root, 'tool')), false);

  const broken = fixture(t);
  writeFile(broken, '.cursor-plugin/marketplace.json', '{ nope');
  const r = createPlugin(broken, { name: 'tool', description: '' });
  assert.ok(r.error.startsWith('marketplace.json: '), r.error);
  assert.equal(fs.existsSync(path.join(broken, 'tool')), false);

  const notArray = fixture(t);
  writeFile(notArray, '.cursor-plugin/marketplace.json', '{ "name": "team", "plugins": {} }');
  assert.deepEqual(createPlugin(notArray, { name: 'tool', description: '' }), {
    error: 'marketplace.json: "plugins" is not an array',
  });
  assert.equal(fs.existsSync(path.join(notArray, 'tool')), false);
});

test('movePlugin copies a draft into a repository and deletes it', (t) => {
  const drafts = fixture(t);
  const target = fixture(t);
  makePlugin(drafts, 'tool', { skills: ['s'] });
  teamRepo(target);
  const src = path.join(drafts, 'tool');
  const r = movePlugin(src, 'tool', 'A tool.', target);
  assert.deepEqual(r, { dir: path.join(target, 'tool') });
  assert.equal(readText(target, 'tool', 'skills', 's', 'SKILL.md'), '---\nname: s\ndescription: Skill s.\n---\nbody\n');
  const plugins = marketplace(target).plugins;
  assert.deepEqual(plugins[plugins.length - 1], { name: 'tool', source: './tool', description: 'A tool.' });
  assert.equal(fs.existsSync(src), false);
  assert.equal(fs.existsSync(drafts), true);

  // a folder of that name is already in the target: nothing is touched
  makePlugin(drafts, 'tool', { skills: ['s'] });
  const again = movePlugin(src, 'tool', '', target);
  assert.deepEqual(again, { error: 'tool already exists' });
  assert.ok(fs.existsSync(path.join(src, 'skills', 's', 'SKILL.md')));
});

test('a converted draft moved to a repository keeps its opencode/ files', (t) => {
  const drafts = fixture(t);
  const target = fixture(t);
  const src = path.join(drafts, 'tool');
  makePlugin(drafts, 'tool', { extra: { 'agents/a.md': 'Look.\n', 'mcp.json': '{ "mcpServers": { "s": { "command": "x" } } }' } });
  applyConversion(planConversion({ plugin: { dir: src }, repoDir: drafts }));
  teamRepo(target);
  assert.deepEqual(movePlugin(src, 'tool', '', target), { dir: path.join(target, 'tool') });
  const moved = readCatalog(target).plugins.find((p) => p.name === 'tool');
  assert.deepEqual(moved.children.map((c) => [c.name, c.openCode?.state]), [['a', 'Converted'], ['s', 'Converted']]);
});

for (const removal of ['throws EPERM', 'returns with the draft still listed']) {
  test(`movePlugin reports a leftover when draft removal ${removal}`, (t) => {
    const drafts = fixture(t);
    const target = fixture(t);
    makePlugin(drafts, 'tool', { skills: ['s'] });
    teamRepo(target);
    const src = path.join(drafts, 'tool');
    const originalRmSync = fs.rmSync;
    t.mock.method(fs, 'rmSync', (file, options) => {
      if (file !== src) {
        return originalRmSync(file, options);
      }
      // Windows can also leave a delete-pending directory listed after removal returns.
      if (removal === 'throws EPERM') {
        throw Object.assign(new Error('Draft removal denied'), { code: 'EPERM' });
      }
    });

    const r = movePlugin(src, 'tool', '', target);
    assert.deepEqual(r, { dir: path.join(target, 'tool'), leftover: src });
    assert.equal(readText(r.dir, 'skills', 's', 'SKILL.md'), readText(src, 'skills', 's', 'SKILL.md'));
  });
}

function junction(target, link) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, 'junction');
}

test('pluginDirError', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  assert.equal(pluginDirError(repo, path.join(repo, 'a')), '');
  assert.equal(pluginDirError(repo, repo), 'the plugin folder would be the repository root');
  assert.equal(pluginDirError(repo, path.join(repo, '..', 'x')), '../x is outside the repository');
  fs.mkdirSync(path.join(root, 'outside'));
  junction(path.join(root, 'outside'), path.join(repo, 'plugins'));
  assert.equal(
    pluginDirError(repo, path.join(repo, 'plugins', 'new')),
    'plugins is a symbolic link: nothing is written through one',
  );
});

// a repository whose marketplace.json puts new plugins outside it, and the folder they would go to
function outsideRepo(root, pluginRoot) {
  const repo = path.join(root, 'repo');
  writeFile(
    repo,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ name: 'team', metadata: { pluginRoot }, plugins: [] }),
  );
  return repo;
}

test('createPlugin refuses a pluginRoot outside the repository', (t) => {
  const root = fixture(t);
  const repo = outsideRepo(root, '../outside');
  const before = readText(repo, '.cursor-plugin', 'marketplace.json');
  assert.deepEqual(createPlugin(repo, { name: 'new' }), {
    error: '../outside/new is outside the repository (see metadata.pluginRoot in marketplace.json)',
  });
  assert.equal(fs.existsSync(path.join(root, 'outside', 'new')), false);
  assert.equal(readText(repo, '.cursor-plugin', 'marketplace.json'), before);
});

test('movePlugin keeps the draft when pluginRoot leads outside', (t) => {
  const root = fixture(t);
  const repo = outsideRepo(root, '../outside');
  const draft = path.join(root, 'drafts', 'd');
  writeFile(draft, '.cursor-plugin/plugin.json', JSON.stringify({ name: 'd' }));
  writeFile(draft, 'skills/s/SKILL.md', '---\nname: s\ndescription: S.\n---\nbody\n');
  assert.deepEqual(movePlugin(draft, 'd', '', repo), {
    error: '../outside/d is outside the repository (see metadata.pluginRoot in marketplace.json)',
  });
  assert.ok(fs.existsSync(path.join(draft, '.cursor-plugin', 'plugin.json')));
  assert.ok(fs.existsSync(path.join(draft, 'skills', 's', 'SKILL.md')));
  assert.equal(fs.existsSync(path.join(root, 'outside', 'd')), false);
});

test('createPlugin refuses a pluginRoot that is a link to outside', (t) => {
  const root = fixture(t);
  const repo = outsideRepo(root, 'plugins');
  fs.mkdirSync(path.join(root, 'outside'));
  junction(path.join(root, 'outside'), path.join(repo, 'plugins'));
  assert.deepEqual(createPlugin(repo, { name: 'new' }), {
    error: 'plugins is a symbolic link: nothing is written through one (see metadata.pluginRoot in marketplace.json)',
  });
  assert.deepEqual(fs.readdirSync(path.join(root, 'outside')), []);
});

test('renameIds', () => {
  assert.deepEqual(
    renameIds(['drafts:tool', 'drafts:tool/skills/a', 'drafts:toolbox', 'team:x'], 'drafts:tool', 'team:tool'),
    ['drafts:toolbox', 'team:tool', 'team:tool/skills/a', 'team:x'],
  );
  assert.deepEqual(renameIds(['a', 'a'], 'b', 'c'), ['a']);
});

test('declaredPathsError', () => {
  const plugin = { name: 'r:p', customPaths: ['commands'] };
  assert.equal(
    declaredPathsError(plugin, 'command'),
    'r:p sets the paths of its commands in plugin.json: add the file there by hand.',
  );
  assert.equal(declaredPathsError(plugin, 'skill'), '');
  assert.equal(declaredPathsError({ name: 'r:p' }, 'command'), '');
  assert.equal(
    declaredPathsError({ name: 'r:p', customPaths: ['mcpServers'] }, 'mcp'),
    'r:p sets the paths of its MCP servers in plugin.json: add the file there by hand.',
  );
  assert.equal(
    declaredPathsError({ name: 'r:p', customPaths: ['skills'] }, 'skill', 'rename'),
    'r:p sets the paths of its skills in plugin.json: rename the file there by hand.',
  );
});

test('destinationError', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(root, 'outside'));
  assert.equal(destinationError(repo, path.join(repo, 'commands', 'new.md')), '');
  assert.equal(destinationError(repo, repo), '');
  junction(path.join(root, 'outside'), path.join(repo, 'commands'));
  assert.equal(
    destinationError(repo, path.join(repo, 'commands', 'new.md')),
    'commands is a symbolic link: nothing is written through one',
  );
  assert.equal(destinationError(repo, path.join(repo, '..', 'x')), '../x is outside the repository');
  // a link whose target is gone leads nowhere we can check
  fs.mkdirSync(path.join(root, 'vanishing'));
  junction(path.join(root, 'vanishing'), path.join(repo, 'gone'));
  fs.rmdirSync(path.join(root, 'vanishing'));
  let broken = false;
  try {
    fs.lstatSync(path.join(repo, 'gone'));
    broken = true;
  } catch {
    // the platform removed the link with its target
  }
  if (!broken) {
    return t.skip('the platform keeps no broken link');
  }
  assert.equal(destinationError(repo, path.join(repo, 'gone', 'x')), 'gone is a symbolic link: nothing is written through one');
});

test('createItem refuses a folder that is a link to outside the repository', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', { name: 'p' });
  fs.mkdirSync(path.join(root, 'outside'));
  junction(path.join(root, 'outside'), path.join(repo, 'p', 'commands'));
  assert.deepEqual(createItem(path.join(repo, 'p'), 'command', 'new', 'Fixture', repo), {
    error: 'p/commands is a symbolic link: nothing is written through one',
  });
  assert.deepEqual(fs.readdirSync(path.join(root, 'outside')), []);
});

test('addMcpServer refuses an MCP file that is a link to outside the repository', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', { name: 'p' });
  const before = '{"mcpServers":{"lint":{"command":"node"}}}\n';
  const outside = writeFile(root, 'outside/mcp.json', before);
  try {
    fs.symlinkSync(outside, path.join(repo, 'p', 'mcp.json'), 'file');
  } catch (err) {
    if (err.code === 'EPERM') {
      return t.skip('file links need a privilege on this machine');
    }
    throw err;
  }
  const r = addMcpServer(path.join(repo, 'p'), 'other', { command: 'x' }, repo);
  assert.equal(r.error, 'p/mcp.json is a symbolic link: nothing is written through one');
  assert.equal(readText(outside), before);
});

// a repository whose .cursor-plugin folder is a link to a folder outside it, which holds the marketplace.json
function linkedMarketplace(root) {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const before = '{"plugins":[]}\n';
  const outside = writeFile(root, 'outside/marketplace.json', before);
  junction(path.join(root, 'outside'), path.join(repo, '.cursor-plugin'));
  return { repo, outside, before };
}

test('createPlugin refuses a marketplace.json reached through a link to outside', (t) => {
  const root = fixture(t);
  const { repo, outside, before } = linkedMarketplace(root);
  const r = createPlugin(repo, { name: 'new' });
  assert.equal(r.error, '.cursor-plugin is a symbolic link: nothing is written through one');
  assert.equal(readText(outside), before);
  assert.equal(fs.existsSync(path.join(repo, 'new')), false);
});

test('movePlugin refuses a marketplace.json reached through a link to outside', (t) => {
  const root = fixture(t);
  const { repo, outside, before } = linkedMarketplace(root);
  const draft = path.join(root, 'drafts', 'd');
  makePlugin(path.dirname(draft), 'd', { name: 'd', skills: ['s'] });
  const r = movePlugin(draft, 'd', '', repo);
  assert.equal(r.error, '.cursor-plugin is a symbolic link: nothing is written through one');
  assert.equal(readText(outside), before);
  assert.ok(fs.existsSync(path.join(draft, 'skills', 's', 'SKILL.md')));
  assert.equal(fs.existsSync(path.join(repo, 'd')), false);
});

const TOP_LEVEL_MCP = '{\n// keep this comment\n"lint":{"command":"node"},\n"notes":"keep me"\n}\n';

test('addMcpServer refuses a name the top level of the file already holds or reserves', (t) => {
  const pluginDir = path.join(fixture(t), 'p');
  const file = writeFile(pluginDir, 'mcp.json', TOP_LEVEL_MCP);
  assert.deepEqual(addMcpServer(pluginDir, 'notes', { command: 'x' }), {
    error: 'mcp.json already has a top-level "notes": pick another name',
  });
  assert.deepEqual(addMcpServer(pluginDir, 'mcpServers', { command: 'x' }), {
    error:
      '"mcpServers" can\'t name a server in mcp.json: its servers are at the top level, where that key would hold the whole server list',
  });
  assert.deepEqual(addMcpServer(pluginDir, 'author', { command: 'x' }), {
    error: 'author is a reserved key of mcp.json: pick another name',
  });
  assert.equal(readText(file), TOP_LEVEL_MCP);
  assert.deepEqual(addMcpServer(pluginDir, 'other', { command: 'x' }), { file });
  assert.ok(readText(file).includes('// keep this comment'));
  assert.ok(readText(file).includes('"other"'));
  assert.ok(readText(file).includes('"notes":"keep me"'));
});

test('addMcpServer takes any name in a file that lists its servers in mcpServers', (t) => {
  const pluginDir = path.join(fixture(t), 'p');
  const file = writeFile(pluginDir, 'mcp.json', '{ "mcpServers": { "lint": { "command": "node" } }, "notes": "x" }\n');
  assert.deepEqual(addMcpServer(pluginDir, 'notes', { command: 'python' }), { file });
  const parsed = JSON.parse(readText(file));
  assert.equal(parsed.notes, 'x');
  assert.deepEqual(parsed.mcpServers.notes, { command: 'python' });
});

test('createPlugin collision check handles listed/unlisted manifest names without reading item files', (t) => {
  // Listed repository: plugin.json name differs from folder and marketplace entry name
  const listed = fixture(t);
  writeFile(
    listed,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ name: 'team', plugins: [{ name: 'entry-alias', source: './folder-a' }] }),
  );
  makePlugin(listed, 'folder-a', {
    name: 'manifest-alias',
    skills: ['s1'],
    rules: ['r1.mdc'],
    commands: ['c1.md'],
    agents: ['a1.md'],
    mcp: { lint: { command: 'node' } },
  });

  // Unlisted repository (folder scan): plugin.json name differs from folder name
  const unlisted = fixture(t);
  makePlugin(unlisted, 'folder-b', {
    name: 'unlisted-alias',
    skills: ['s1'],
    rules: ['r1.mdc'],
  });

  const readPaths = [];
  const origReadFileSync = fs.readFileSync;
  fs.readFileSync = function spy(file, ...args) {
    readPaths.push(String(file));
    return origReadFileSync.call(this, file, ...args);
  };
  t.after(() => {
    fs.readFileSync = origReadFileSync;
  });

  assert.equal(
    createPlugin(listed, { name: 'manifest-alias' }).error,
    'a plugin named manifest-alias already exists in this repository',
  );
  assert.equal(
    createPlugin(listed, { name: 'entry-alias' }).error,
    'a plugin named entry-alias already exists in this repository',
  );
  assert.equal(
    createPlugin(unlisted, { name: 'unlisted-alias' }).error,
    'a plugin named unlisted-alias already exists in this repository',
  );
  assert.equal(
    readPaths.some((p) => /SKILL\.md|r1\.mdc|c1\.md|a1\.md|mcp\.json/.test(p)),
    false,
  );
});

const eio = () => Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' });
const tempNames = (dir) => fs.readdirSync(dir).filter((n) => n.includes('.tmp-'));

// Writes 5 characters of the data, then fails, for the paths whose basename starts with `prefix`.
function shortWrite(t, prefix) {
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, data, options) => {
    if (path.basename(String(file)).startsWith(prefix)) {
      write(file, String(data).slice(0, 5), options);
      throw eio();
    }
    return write(file, data, options);
  });
}

test('publishFile creates a missing file and replaces an existing one', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'a.json');
  publishFile(file, 'one');
  assert.equal(readText(file), 'one');
  publishFile(file, Buffer.from('two\n'));
  assert.deepEqual(fs.readFileSync(file), Buffer.from('two\n'));
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);
});

test('publishFile retries a rename that fails on a file another process has open', (t) => {
  const dir = fixture(t);
  const file = writeFile(dir, 'a.json', 'old');
  const rename = fs.renameSync;
  const codes = ['EPERM', 'EACCES', 'EBUSY'];
  let calls = 0;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    const code = codes[calls++];
    if (code) {
      throw Object.assign(new Error(`${code}: rename`), { code });
    }
    return rename(from, to);
  });
  publishFile(file, 'new');
  assert.equal(readText(file), 'new');
  assert.equal(mock.mock.callCount(), 4);
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);
});

test('publishFile creates the temporary file of an existing file private, and of a new file with the default mode', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'a.json');
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs, 'writeFileSync', (name, data, options) => write(name, data, options));
  publishFile(file, 'one');
  publishFile(file, 'two');
  assert.deepEqual(mock.mock.calls.map((c) => c.arguments[2]), [{ flag: 'wx' }, { flag: 'wx', mode: 0o600 }]);
  if (process.platform !== 'win32') {
    fs.chmodSync(file, 0o640);
    publishFile(file, 'three');
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  }
});

test('publishFile names no temporary file that is not there, and removes none it did not create', (t) => {
  const dir = fixture(t);
  const file = writeFile(dir, 'a.json', 'old');
  const remove = t.mock.method(fs, 'rmSync', () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  });
  const write = t.mock.method(fs, 'writeFileSync', () => {
    throw Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' });
  });
  assert.throws(() => publishFile(file, 'new'), (err) => err.code === 'EACCES' && err.tempFile === undefined);
  assert.equal(remove.mock.callCount(), 1);
  remove.mock.resetCalls();
  write.mock.mockImplementation(() => {
    throw Object.assign(new Error('EEXIST: file already exists, open'), { code: 'EEXIST' });
  });
  assert.throws(() => publishFile(file, 'new'), (err) => err.code === 'EEXIST' && err.tempFile === undefined);
  assert.equal(remove.mock.callCount(), 0);
  remove.mock.restore(); // the fixture's cleanup removes the folder
  write.mock.restore();
});

test('repoRelative gives a real path relative to a repository reached through a link', (t) => {
  const root = fixture(t);
  const real = path.join(root, 'real');
  fs.mkdirSync(path.join(real, 'p'), { recursive: true });
  const alias = path.join(root, 'alias');
  fs.symlinkSync(real, alias, 'junction');
  const temp = path.join(fs.realpathSync(real), 'p', 'mcp.json.tmp-1-abcdef01');
  assert.equal(repoRelative(alias, temp), 'p/mcp.json.tmp-1-abcdef01');
  assert.equal(repoRelative(alias, path.join(alias, 'p', 'x')), 'p/x');
});

test('publishFile gives up after 5 tries, and does not retry another error', (t) => {
  const dir = fixture(t);
  const file = writeFile(dir, 'a.json', 'old');
  const mock = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
  });
  assert.throws(() => publishFile(file, 'new'), { code: 'EPERM' });
  assert.equal(mock.mock.callCount(), 5);
  assert.equal(readText(file), 'old');
  assert.deepEqual(tempNames(dir), []);

  mock.mock.resetCalls();
  mock.mock.mockImplementation(() => {
    throw eio();
  });
  assert.throws(() => publishFile(file, 'new'), { code: 'EIO' });
  assert.equal(mock.mock.callCount(), 1);
  assert.deepEqual(tempNames(dir), []);
});

test('publishFile leaves the old bytes when the write fails part way', (t) => {
  const dir = fixture(t);
  const file = writeFile(dir, 'a.json', 'old bytes');
  shortWrite(t, 'a.json');
  assert.throws(() => publishFile(file, 'new bytes'), { code: 'EIO' });
  assert.equal(readText(file), 'old bytes');
  assert.deepEqual(tempNames(dir), []);
});

test('publishFile names the temporary file it could not remove', (t) => {
  const dir = fixture(t);
  const file = writeFile(dir, 'a.json', 'old bytes');
  shortWrite(t, 'a.json');
  const remove = fs.rmSync;
  const mock = t.mock.method(fs, 'rmSync', (target, options) => {
    if (path.basename(String(target)).includes('.tmp-')) {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    }
    return remove(target, options);
  });
  let caught;
  try {
    publishFile(file, 'new bytes');
  } catch (err) {
    caught = err;
  }
  mock.mock.restore(); // the fixture's cleanup removes the file left behind
  assert.equal(caught.code, 'EIO');
  assert.equal(path.dirname(caught.tempFile), path.dirname(file));
  assert.match(path.basename(caught.tempFile), /^a\.json\.tmp-\d+-[0-9a-f]{8}$/);
  assert.ok(fs.existsSync(caught.tempFile));
  assert.equal(publishError(caught, dir), `EIO: i/o error, write (temporary file ${path.basename(caught.tempFile)} was left behind)`);
  assert.equal(publishError(new Error('x'), dir), 'x');
  assert.equal(readText(file), 'old bytes');
});

test('addMcpServer leaves the file as it was when the write fails part way', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { extra: { 'mcp.json': JSONC_IN } });
  const p = path.join(root, 'p');
  shortWrite(t, 'mcp.json');
  assert.deepEqual(addMcpServer(p, 'b', { command: 'y' }), { error: 'EIO: i/o error, write' });
  assert.equal(readText(p, 'mcp.json'), JSONC_IN);
  assert.deepEqual(tempNames(p), []);
});

test('addMcpServer names the temporary file it could not remove, relative to the repository', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { extra: { 'mcp.json': JSONC_IN } });
  const p = path.join(root, 'p');
  shortWrite(t, 'mcp.json');
  const remove = fs.rmSync;
  const mock = t.mock.method(fs, 'rmSync', (target, options) => {
    if (path.basename(String(target)).includes('.tmp-')) {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    }
    return remove(target, options);
  });
  const r = addMcpServer(p, 'b', { command: 'y' }, root);
  mock.mock.restore(); // the fixture's cleanup removes the file left behind
  assert.match(r.error, /^EIO: i\/o error, write \(temporary file p\/mcp\.json\.tmp-\d+-[0-9a-f]{8} was left behind\)$/);
  assert.equal(readText(p, 'mcp.json'), JSONC_IN);
});

test('createPlugin removes the new folder and keeps the marketplace when its rewrite fails', (t) => {
  const root = fixture(t);
  teamRepo(root);
  const before = fs.readFileSync(path.join(root, '.cursor-plugin', 'marketplace.json'));
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(String(to)) === 'marketplace.json') {
      throw eio();
    }
    return rename(from, to);
  });
  assert.deepEqual(createPlugin(root, { name: 'tool', description: 'A tool.' }), { error: 'EIO: i/o error, write' });
  assert.deepEqual(fs.readFileSync(path.join(root, '.cursor-plugin', 'marketplace.json')), before);
  assert.equal(fs.existsSync(path.join(root, 'tool')), false);
  assert.deepEqual(tempNames(path.join(root, '.cursor-plugin')), []);
});

test('movePlugin removes its copy and keeps the draft when the marketplace rewrite fails', (t) => {
  const drafts = fixture(t);
  const target = fixture(t);
  makePlugin(drafts, 'tool', { skills: ['s'] });
  teamRepo(target);
  const src = path.join(drafts, 'tool');
  const before = fs.readFileSync(path.join(target, '.cursor-plugin', 'marketplace.json'));
  shortWrite(t, 'marketplace.json');
  assert.deepEqual(movePlugin(src, 'tool', 'A tool.', target), { error: 'EIO: i/o error, write' });
  assert.deepEqual(fs.readFileSync(path.join(target, '.cursor-plugin', 'marketplace.json')), before);
  assert.equal(fs.existsSync(path.join(target, 'tool')), false);
  assert.ok(fs.existsSync(path.join(src, 'skills', 's', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(src, '.cursor-plugin', 'plugin.json')));
  assert.deepEqual(tempNames(path.join(target, '.cursor-plugin')), []);
});

// A link that stays inside the repository is refused too: a write through it would land somewhere else.
function draftOf(root) {
  const draft = path.join(root, 'drafts', 'd');
  writeFile(draft, '.cursor-plugin/plugin.json', JSON.stringify({ name: 'd' }));
  writeFile(draft, 'rules/r.mdc', 'r');
  return draft;
}

test('nothing is written through a link inside the repository', (t) => {
  const root = fixture(t);
  const repo = outsideRepo(root, 'linked');
  makePlugin(repo, 'a', { name: 'a' });
  makePlugin(repo, 'b', { name: 'b' });
  fs.mkdirSync(path.join(repo, 'a', 'rules'));
  fs.mkdirSync(path.join(repo, 'real'));
  junction(path.join(repo, 'a', 'rules'), path.join(repo, 'b', 'rules'));
  junction(path.join(repo, 'real'), path.join(repo, 'linked'));
  const before = readText(repo, '.cursor-plugin', 'marketplace.json');
  assert.deepEqual(createItem(path.join(repo, 'b'), 'rule', 'new', 'Fixture', repo), {
    error: 'b/rules is a symbolic link: nothing is written through one',
  });
  const linked = 'linked is a symbolic link: nothing is written through one (see metadata.pluginRoot in marketplace.json)';
  assert.deepEqual(createPlugin(repo, { name: 'new' }), { error: linked });
  const draft = draftOf(root);
  assert.deepEqual(movePlugin(draft, 'd', '', repo), { error: linked });
  assert.ok(fs.existsSync(path.join(draft, 'rules', 'r.mdc')));
  assert.deepEqual(fs.readdirSync(path.join(repo, 'a', 'rules')), []);
  assert.deepEqual(fs.readdirSync(path.join(repo, 'real')), []);
  assert.equal(readText(repo, '.cursor-plugin', 'marketplace.json'), before);
});

test('movePlugin does not move a draft with a link, which stays whole', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const draft = draftOf(root);
  writeFile(root, 'shared/x.md', 'x');
  junction(path.join(root, 'shared'), path.join(draft, 'skills'));
  assert.deepEqual(movePlugin(draft, 'd', '', repo), {
    error: 'd/skills is a symbolic link. Replace it with an ordinary file.',
  });
  assert.equal(fs.existsSync(path.join(repo, 'd')), false);
  assert.ok(fs.lstatSync(path.join(draft, 'skills')).isSymbolicLink());
  assert.equal(readText(draft, 'rules', 'r.mdc'), 'r');
});

test('a repository reached through a link is written as usual, in either spelling', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'p', { name: 'p' });
  const alias = path.join(root, 'alias');
  junction(repo, alias);
  assert.equal(destinationError(alias, path.join(repo, 'p', 'rules', 'r.mdc')), '');
  assert.equal(destinationError(repo, path.join(alias, 'p', 'rules', 'r.mdc')), '');
  assert.equal(pluginDirError(alias, repo), 'the plugin folder would be the repository root');
  assert.ok(!createItem(path.join(alias, 'p'), 'rule', 'new', 'Fixture', alias).error);
  assert.ok(createPlugin(alias, { name: 'q' }).dir);
  // a link inside that leads back to the repository does not pass for it
  junction(repo, path.join(repo, 'loop'));
  assert.equal(destinationError(alias, path.join(repo, 'loop', 'x')), 'loop is a symbolic link: nothing is written through one');
});

const NEUTRAL = '.team-plugins/marketplace.json';
const filesOf = (root) => fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((e) => !e.isDirectory()).map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();

test('a neutral repository gets new plugins and items in its own layout', (t) => {
  const root = fixture(t);
  writeFile(root, NEUTRAL, JSON.stringify({ name: 'team', plugins: [] }));
  const { dir } = createPlugin(root, { name: 'tools', description: 'Tools.' });
  assert.deepEqual(filesOf(dir), ['README.md']);
  for (const kind of ['agent', 'skill']) {
    assert.equal(createItem(dir, kind, 'one', 'd', root).error, undefined);
  }
  assert.equal(addMcpServer(dir, 'lint', { command: 'lint' }, root).error, undefined);
  assert.deepEqual(filesOf(dir), ['README.md', 'cursor/agents/one.md', 'cursor/mcp.json', 'skills/one/SKILL.md']);
  assert.deepEqual(readCatalog(root).plugins[0].children.map((c) => c.id).sort(),
    ['tools/cursor/agents/one.md', 'tools/cursor/mcp/lint', 'tools/skills/one']);
});

test('movePlugin translates a draft into a neutral repository', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  const drafts = path.join(root, 'drafts');
  const list = JSON.stringify({ name: 'team', plugins: [] });
  writeFile(repo, NEUTRAL, list);
  makePlugin(drafts, 'tools', {
    skills: ['a'],
    extra: { 'agents/x.md': 'x', 'hooks/hooks.json': '{}', 'mcp.json': '{"mcpServers":{}}', 'opencode/agents/y.md': 'y' },
  });
  assert.equal(movePlugin(path.join(drafts, 'tools'), 'tools', '', repo).error, undefined);
  assert.deepEqual(filesOf(path.join(repo, 'tools')),
    ['cursor/agents/x.md', 'cursor/hooks/hooks.json', 'cursor/mcp.json', 'opencode/agents/y.md', 'skills/a/SKILL.md']);
  assert.ok(!fs.existsSync(path.join(repo, 'tools', '.cursor-plugin')));

  // Git keeps no empty folder, and a marketplace that names a missing one is refused
  const empty = createPlugin(drafts, { name: 'empty', description: 'Later.' }).dir;
  assert.equal(movePlugin(empty, 'empty', 'Later.', repo).error, undefined);
  assert.deepEqual(filesOf(path.join(repo, 'empty')), ['README.md']);
  assert.equal(readCatalog(repo).error, undefined);

  const before = readText(repo, NEUTRAL);
  writeFile(drafts, 'custom/.cursor-plugin/plugin.json', JSON.stringify({ name: 'custom', skills: './mine' }));
  makePlugin(drafts, 'taken', { extra: { 'cursor/notes.md': 'x' } });
  assert.match(movePlugin(path.join(drafts, 'custom'), 'custom', '', repo).error, /custom plugin.json fields/);
  assert.match(movePlugin(path.join(drafts, 'taken'), 'taken', '', repo).error, /already contains a cursor folder/);
  assert.equal(readText(repo, NEUTRAL), before);
  assert.deepEqual([fs.readdirSync(drafts).sort(), fs.readdirSync(repo).sort()], [['custom', 'taken'], ['.team-plugins', 'empty', 'tools']]);
});
