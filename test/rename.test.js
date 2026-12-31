'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const authoring = require('../lib/authoring');
const { NAME_RULE, SERVER_RULE, createItem } = authoring;
const { parseJsonc } = require('../lib/checks');
const { caseInsensitive } = require('../lib/fsUtil');
const { applyConversion, planConversion } = require('../lib/openCodeConvert');
const { recordRename, renameItem, renamePlugin } = require('../lib/rename');
const { shareItem, shareKind } = require('../lib/share');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  return root;
}

const MARKET = '.cursor-plugin/marketplace.json';
const readJson = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const has = (root, rel) => fs.existsSync(path.join(root, rel));

function listed(root, plugins = [{ name: 'review', source: './review', description: 'Reviews' }]) {
  writeFile(root, MARKET, JSON.stringify({ name: 'team', plugins }));
}

// an item as the extension passes it: from the catalog of the repository
function itemOf(root, kind, name, pluginName = 'review') {
  const plugin = readCatalog(root).plugins.find((p) => p.name === pluginName);
  const child = plugin.children.find((c) => c.kind === kind && c.name === name);
  assert.ok(child, `no ${kind} ${name}`);
  return { pluginDir: plugin.dir, pluginName, kind, name, file: child.file };
}

test('recordRename', () => {
  assert.deepEqual(recordRename({}, 'a', 'b'), { a: 'b' });
  assert.deepEqual(recordRename({ a: 'b' }, 'b', 'c'), { a: 'c', b: 'c' });
  assert.deepEqual(recordRename({ a: 'b' }, 'b', 'a'), { b: 'a' });
  assert.deepEqual(recordRename({ 'p/skills/x': 'p/skills/y' }, 'p', 'q'), { 'p/skills/x': 'q/skills/y', p: 'q' });
  assert.deepEqual(recordRename({ c: 'd' }, 'x', 'c'), { x: 'c' });
  assert.deepEqual(
    recordRename({ 'old/skills/a': '@org/review/skills/a', legacy: '@org/review' }, '@org', '@acme'),
    { 'old/skills/a': '@org/review/skills/a', legacy: '@org/review', '@org': '@acme' },
  );
  const input = { a: 'b' };
  recordRename(input, 'b', 'c');
  assert.deepEqual(input, { a: 'b' });
});

test('renameItem renames a skill: folder, name and record', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { skills: ['old', 'other'] });
  const before = read(root, 'review/skills/old/SKILL.md');
  const result = renameItem(itemOf(root, 'skill', 'old'), ' new ', { repoDir: root, record: true });
  assert.deepEqual(result, { id: 'review/skills/new', file: path.join(root, 'review', 'skills', 'new', 'SKILL.md') });
  assert.ok(!has(root, 'review/skills/old'));
  assert.equal(read(root, 'review/skills/new/SKILL.md'), before.replace('name: old', 'name: new'));
  assert.deepEqual(readJson(root, MARKET).renamed, { 'review/skills/old': 'review/skills/new' });
  assert.deepEqual(readJson(root, MARKET).plugins, [{ name: 'review', source: './review', description: 'Reviews' }]);
  assert.ok(has(root, 'review/skills/other/SKILL.md'));
});

test('renameItem leaves the name of a skill that differs from its folder', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  writeFile(root, 'review/skills/old/SKILL.md', '---\nname: something-else\ndescription: D\n---\nbody\n');
  const result = renameItem(itemOf(root, 'skill', 'old'), 'new', { repoDir: root, record: false });
  assert.equal(result.id, 'review/skills/new');
  assert.match(read(root, 'review/skills/new/SKILL.md'), /^name: something-else$/m);
});

test('renameItem renames a rule and refuses a clash', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', { rules: ['style.mdc'] });
  writeFile(root, 'review/rules/other.mdc', 'x');
  const clashing = renameItem(itemOf(root, 'rule', 'style'), 'other', { repoDir: root, record: true });
  assert.deepEqual(clashing, { error: 'rules/other.mdc already exists' });
  writeFile(root, 'review/rules/styling.md', 'y');
  assert.deepEqual(renameItem(itemOf(root, 'rule', 'style'), 'styling', { repoDir: root, record: true }), {
    error: 'rules/styling.md already exists',
  });
  assert.ok(has(root, 'review/rules/style.mdc'));
  assert.ok(!has(root, MARKET));
  fs.rmSync(path.join(root, 'review/rules/styling.md'));
  const result = renameItem(itemOf(root, 'rule', 'style'), 'styling', { repoDir: root, record: true });
  assert.deepEqual(result, { id: 'review/rules/styling.mdc', file: path.join(root, 'review', 'rules', 'styling.mdc') });
  assert.ok(has(root, 'review/rules/styling.mdc') && !has(root, 'review/rules/style.mdc'));
  assert.deepEqual(readJson(root, MARKET), { renamed: { 'review/rules/style.mdc': 'review/rules/styling.mdc' } });
});

test('renameItem keeps the extension of a command, and rewrites the name of an agent', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  writeFile(root, 'review/commands/x.txt', '---\ndescription: D\n---\nrun\n');
  writeFile(root, 'review/agents/x.md', '---\nname: x\ndescription: D\n---\nrole\n');
  const command = renameItem(itemOf(root, 'command', 'x'), 'y', { repoDir: root, record: false });
  assert.equal(command.id, 'review/commands/y.txt');
  assert.equal(read(root, 'review/commands/y.txt'), '---\ndescription: D\n---\nrun\n');
  const agent = renameItem(itemOf(root, 'agent', 'x'), 'y', { repoDir: root, record: false });
  assert.equal(agent.id, 'review/agents/y.md');
  assert.equal(read(root, 'review/agents/y.md'), '---\nname: "y"\ndescription: D\n---\nrole\n'); // `y` is a boolean word of YAML 1.1
});

test('renameItem renames nested commands and agents within their own folders and records full IDs', (t) => {
  const root = fixture(t);
  listed(root);
  const dir = path.join(root, 'review');
  makePlugin(root, 'review', {
    extra: {
      'commands/build/deep/run.txt': '---\nname: run\ndescription: D\n---\nrun\n',
      'commands/build/deep/blocked.markdown': 'sibling',
      'commands/ready.md': 'top level',
      'agents/tools/role.markdown': '---\nname: role\ndescription: D\n---\nrole\n',
      'agents/tools/blocked.mdc': 'sibling',
      'agents/helper.md': 'top level',
      'commands/build/.md': '---\nname: ""\n---\ndotfile',
    },
  });
  const rename = (item, name) => renameItem(item, name, { repoDir: root, record: true });
  const command = itemOf(root, 'command', 'build/deep/run');
  const agent = itemOf(root, 'agent', 'tools/role');
  assert.deepEqual(rename(command, 'run'), { error: 'That is already its name.' });
  assert.deepEqual(rename(command, '../ready'), { error: NAME_RULE });
  assert.deepEqual(rename(command, 'blocked'), { error: 'commands/build/deep/blocked.markdown already exists' });
  assert.deepEqual(rename(agent, 'blocked'), { error: 'agents/tools/blocked.mdc already exists' });
  for (const [item, name, oldRel, newRel] of [
    [command, 'ready', 'commands/build/deep/run.txt', 'commands/build/deep/ready.txt'],
    [agent, 'helper', 'agents/tools/role.markdown', 'agents/tools/helper.markdown'],
  ]) {
    const oldText = read(dir, oldRel);
    assert.deepEqual(rename(item, name), { id: `review/${newRel}`, file: path.join(dir, newRel) });
    assert.ok(!has(dir, oldRel));
    assert.equal(read(dir, newRel), oldText.replace(`name: ${path.posix.basename(item.name)}`, `name: ${name}`));
  }
  assert.equal(rename(itemOf(root, 'command', 'build/'), 'dot').id, 'review/commands/build/dot.md');
  assert.equal(read(dir, 'commands/build/dot.md'), '---\nname: ""\n---\ndotfile');
  assert.deepEqual(readJson(root, MARKET).renamed, {
    'review/commands/build/deep/run.txt': 'review/commands/build/deep/ready.txt',
    'review/agents/tools/role.markdown': 'review/agents/tools/helper.markdown',
    'review/commands/build/.md': 'review/commands/build/dot.md',
  });
  assert.equal(read(dir, 'commands/ready.md'), 'top level');
  assert.equal(read(dir, 'agents/helper.md'), 'top level');
});

test('scaffolding and sharing still create top-level items alongside same-named nested items', (t) => {
  const root = fixture(t);
  const dir = path.join(root, 'review');
  makePlugin(root, 'review', {
    extra: { 'commands/build/run.md': 'nested command', 'agents/tools/helper.md': 'nested agent' },
  });
  const command = createItem(dir, 'command', 'run', 'Run a command', root);
  assert.equal(command.file, path.join(dir, 'commands', 'run.md'));
  const source = writeFile(root, 'project/.cursor/agents/helper.markdown', 'project agent');
  const agent = shareItem(shareKind(source), dir, 'helper', root);
  assert.equal(agent.file, path.join(dir, 'agents', 'helper.markdown'));
  assert.equal(read(dir, 'commands/build/run.md'), 'nested command');
  assert.equal(read(dir, 'agents/tools/helper.md'), 'nested agent');
});

test('renameItem refuses a bad name and the same name', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', { skills: ['old'] });
  writeFile(root, 'review/mcp.json', JSON.stringify({ mcpServers: { a: { command: 'x' } } }));
  assert.deepEqual(renameItem(itemOf(root, 'skill', 'old'), 'Bad Name', { repoDir: root }), { error: NAME_RULE });
  assert.deepEqual(renameItem(itemOf(root, 'mcp', 'a'), 'bad name', { repoDir: root }), { error: SERVER_RULE });
  assert.deepEqual(renameItem(itemOf(root, 'skill', 'old'), 'old', { repoDir: root }), { error: 'That is already its name.' });
  assert.match(renameItem(itemOf(root, 'skill', 'old'), 'venv', { repoDir: root }).error, /can't be named venv/);
  assert.ok(has(root, 'review/skills/old/SKILL.md'));
});

test('renameItem renames an MCP server in place (mcpServers form)', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  const servers = { a: { command: 'x' }, b: { url: 'http://h' }, c: { command: 'z', args: ['1'] } };
  writeFile(root, 'review/mcp.json', JSON.stringify({ $schema: 's', mcpServers: servers }));
  const result = renameItem(itemOf(root, 'mcp', 'b'), 'z', { repoDir: root, record: true });
  assert.deepEqual(result, { id: 'review/mcp/z', file: path.join(root, 'review', 'mcp.json') });
  const file = readJson(root, 'review/mcp.json');
  assert.deepEqual(Object.keys(file), ['$schema', 'mcpServers']);
  assert.deepEqual(Object.keys(file.mcpServers), ['a', 'z', 'c']);
  assert.deepEqual(file.mcpServers.z, { url: 'http://h' });
  assert.deepEqual(readJson(root, MARKET).renamed, { 'review/mcp/b': 'review/mcp/z' });
});

test('renameItem renames an MCP server of the top-level form, in both files that have it', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  writeFile(root, 'review/mcp.json', JSON.stringify({ a: { command: 'x' }, b: { command: 'y' }, c: { url: 'u' } }));
  writeFile(root, 'review/.mcp.json', JSON.stringify({ mcpServers: { b: { command: 'other' } } }));
  const result = renameItem(itemOf(root, 'mcp', 'b'), 'z', { repoDir: root, record: false });
  assert.equal(result.id, 'review/mcp/z');
  assert.deepEqual(Object.keys(readJson(root, 'review/mcp.json')), ['a', 'z', 'c']);
  assert.deepEqual(readJson(root, 'review/.mcp.json'), { mcpServers: { z: { command: 'other' } } });
});

test('renameItem refuses an MCP name that either file already has, and changes nothing', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  const a = JSON.stringify({ mcpServers: { a: { command: 'x' } } });
  const b = JSON.stringify({ mcpServers: { b: { command: 'y' } } });
  writeFile(root, 'review/.mcp.json', a);
  writeFile(root, 'review/mcp.json', b);
  const item = itemOf(root, 'mcp', 'a');
  assert.deepEqual(renameItem(item, 'b', { repoDir: root, record: true }), { error: 'mcp.json already has a server named b' });
  assert.equal(read(root, 'review/.mcp.json'), a);
  assert.equal(read(root, 'review/mcp.json'), b);
  assert.ok(!has(root, MARKET));
});

test('renameItem with record false writes no marketplace.json; with record true it creates only the record', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', { skills: ['old'] });
  renameItem(itemOf(root, 'skill', 'old'), 'new', { repoDir: root, record: false });
  assert.ok(!has(root, MARKET));
  renameItem(itemOf(root, 'skill', 'new'), 'newer', { repoDir: root, record: true });
  assert.equal(read(root, MARKET), JSON.stringify({ renamed: { 'review/skills/new': 'review/skills/newer' } }, null, 2) + '\n');
  const catalog = readCatalog(root);
  assert.equal(catalog.name, '');
  assert.deepEqual(catalog.plugins.map((p) => p.name), ['review']);
  assert.deepEqual(catalog.renamed, { 'review/skills/new': 'review/skills/newer' });
});

test('renameItem refuses a marketplace.json it cannot record in, before changing anything', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', { skills: ['old'] });
  writeFile(root, MARKET, '{ nope');
  const result = renameItem(itemOf(root, 'skill', 'old'), 'new', { repoDir: root, record: true });
  assert.ok(result.error.startsWith('marketplace.json: '), result.error);
  assert.ok(has(root, 'review/skills/old/SKILL.md') && !has(root, 'review/skills/new'));
  writeFile(root, MARKET, JSON.stringify({ renamed: [1] }));
  assert.deepEqual(renameItem(itemOf(root, 'skill', 'old'), 'new', { repoDir: root, record: true }), {
    error: 'marketplace.json: "renamed" is not an object',
  });
  writeFile(root, MARKET, '[]');
  assert.deepEqual(renameItem(itemOf(root, 'skill', 'old'), 'new', { repoDir: root, record: true }), {
    error: 'marketplace.json is not a JSON object',
  });
  assert.ok(has(root, 'review/skills/old/SKILL.md'));
});

test('renamePlugin renames the folder, plugin.json, the marketplace entry and records it', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { skills: ['s'] });
  writeFile(root, 'review/.cursor-plugin/plugin.json', JSON.stringify({ version: '1.0.0', name: 'review', description: 'D' }));
  const result = renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'audit', { repoDir: root, record: true });
  assert.deepEqual(result, { id: 'audit', dir: path.join(root, 'audit') });
  assert.ok(!has(root, 'review'));
  const manifest = readJson(root, 'audit/.cursor-plugin/plugin.json');
  assert.deepEqual(Object.keys(manifest), ['version', 'name', 'description']);
  assert.equal(manifest.name, 'audit');
  const market = readJson(root, MARKET);
  assert.deepEqual(market.plugins, [{ name: 'audit', source: './audit', description: 'Reviews' }]);
  assert.deepEqual(market.renamed, { review: 'audit' });
  const catalog = readCatalog(root);
  assert.deepEqual(catalog.plugins.map((p) => p.name), ['audit']);
  assert.deepEqual(catalog.plugins[0].children.map((c) => c.id), ['audit/skills/s']);
});

test('renamePlugin writes the source relative to metadata.pluginRoot', (t) => {
  const root = fixture(t);
  writeFile(
    root,
    MARKET,
    JSON.stringify({ name: 'team', metadata: { pluginRoot: 'plugins' }, plugins: [{ name: 'review', source: { path: 'review' } }] }),
  );
  makePlugin(root, 'plugins/review', { skills: ['s'] });
  const result = renamePlugin({ dir: path.join(root, 'plugins', 'review'), pluginName: 'review' }, 'audit', {
    repoDir: root,
    record: true,
  });
  assert.equal(result.id, 'audit');
  assert.deepEqual(readJson(root, MARKET).plugins, [{ name: 'audit', source: { path: './audit' } }]);
  assert.ok(has(root, 'plugins/audit/skills/s/SKILL.md'));
  assert.deepEqual(readCatalog(root).plugins.map((p) => p.name), ['audit']);
});

test('renamePlugin puts a missing name first in plugin.json', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { manifest: false });
  writeFile(root, 'review/.cursor-plugin/plugin.json', JSON.stringify({ version: '1.0.0' }));
  renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'audit', { repoDir: root, record: false });
  assert.deepEqual(Object.entries(readJson(root, 'audit/.cursor-plugin/plugin.json')), [['name', 'audit'], ['version', '1.0.0']]);
});

test('renamePlugin in a repository without marketplace.json: folder and plugin.json only when record is false', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', { skills: ['s'] });
  const result = renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'audit', { repoDir: root, record: false });
  assert.equal(result.id, 'audit');
  assert.equal(readJson(root, 'audit/.cursor-plugin/plugin.json').name, 'audit');
  assert.ok(!has(root, MARKET));
  assert.deepEqual(readCatalog(root).plugins.map((p) => p.name), ['audit']);
  renamePlugin({ dir: path.join(root, 'audit'), pluginName: 'audit' }, 'final', { repoDir: root, record: true });
  assert.deepEqual(readJson(root, MARKET), { renamed: { audit: 'final' } });
});

test('renamePlugin refuses a name another plugin has or an existing folder, and changes nothing', (t) => {
  const root = fixture(t);
  listed(root, [
    { name: 'review', source: './review' },
    { name: 'docs', source: './docs' },
  ]);
  makePlugin(root, 'review', {});
  makePlugin(root, 'docs', {});
  writeFile(root, 'other/notes.txt', 'x'); // a folder that is not a plugin
  const plugin = { dir: path.join(root, 'review'), pluginName: 'review' };
  const before = read(root, MARKET);
  assert.deepEqual(renamePlugin(plugin, 'docs', { repoDir: root, record: true }), {
    error: 'docs already exists',
  });
  assert.deepEqual(renamePlugin(plugin, 'other', { repoDir: root, record: true }), { error: 'other already exists' });
  assert.deepEqual(renamePlugin(plugin, 'review', { repoDir: root, record: true }), { error: 'That is already its name.' });
  assert.deepEqual(renamePlugin(plugin, 'Bad Name', { repoDir: root, record: true }), { error: NAME_RULE });
  assert.match(renamePlugin(plugin, 'venv', { repoDir: root, record: true }).error, /plugin can't be named venv/);
  assert.ok(has(root, 'review/.cursor-plugin/plugin.json'));
  assert.equal(read(root, MARKET), before);
  // a plugin of that name in another folder
  makePlugin(root, 'zzz', { name: 'taken' });
  writeFile(root, MARKET, JSON.stringify({ plugins: [{ name: 'review', source: './review' }, { name: 'taken', source: './zzz' }] }));
  assert.deepEqual(renamePlugin(plugin, 'taken', { repoDir: root, record: true }), {
    error: 'a plugin named taken already exists in this repository',
  });
});

test("renamePlugin refuses the repository's root plugin and moves nothing", (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  writeFile(repo, MARKET, JSON.stringify({ name: 'team', plugins: [{ name: 'whole', source: '.' }] }));
  writeFile(repo, '.cursor-plugin/plugin.json', JSON.stringify({ name: 'whole' }));
  writeFile(repo, 'skills/s/SKILL.md', '---\nname: s\ndescription: S.\n---\nbody\n');
  const before = read(repo, MARKET);
  const result = renamePlugin({ dir: repo, pluginName: 'whole' }, 'other', { repoDir: repo, record: true });
  assert.deepEqual(result, {
    error:
      'whole is the repository\'s root folder (source "." in marketplace.json): renaming it would move the whole clone, ' +
      "and Cursor names a plugin after its folder, so it can't be renamed.",
  });
  assert.deepEqual(fs.readdirSync(root), ['repo']);
  assert.ok(has(repo, '.cursor-plugin/plugin.json') && has(repo, 'skills/s/SKILL.md'));
  assert.equal(read(repo, MARKET), before);
});

test('renamePlugin refuses the pluginRoot folder', (t) => {
  const root = fixture(t);
  writeFile(
    root,
    MARKET,
    JSON.stringify({ name: 'team', metadata: { pluginRoot: 'plugins' }, plugins: [{ name: 'all', source: '.' }] }),
  );
  writeFile(root, 'plugins/.cursor-plugin/plugin.json', JSON.stringify({ name: 'all' }));
  const result = renamePlugin({ dir: path.join(root, 'plugins'), pluginName: 'all' }, 'x', { repoDir: root, record: false });
  assert.deepEqual(result, {
    error:
      'all is the folder of metadata.pluginRoot in marketplace.json: renaming it would move every plugin below it, ' +
      "so it can't be renamed.",
  });
  assert.ok(has(root, 'plugins/.cursor-plugin/plugin.json'));
  assert.ok(!has(root, 'x'));
});

test('renameItem renames a server in a JSONC file and keeps its comments', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  const input = '{\n  // team servers\n  "mcpServers": {\n    "a": { "command": "x" }, // main\n  },\n}\n';
  writeFile(root, 'review/mcp.json', input);
  const result = renameItem(itemOf(root, 'mcp', 'a'), 'z', { repoDir: root, record: false });
  assert.deepEqual(result, { id: 'review/mcp/z', file: path.join(root, 'review', 'mcp.json') });
  assert.equal(read(root, 'review/mcp.json'), input.replace('"a"', '"z"'));
});

test('renamePlugin refuses a marketplace without an entry for the folder', (t) => {
  const root = fixture(t);
  listed(root, [{ name: 'docs', source: './docs' }]);
  makePlugin(root, 'docs', {});
  makePlugin(root, 'review', {});
  const result = renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'audit', { repoDir: root, record: true });
  assert.deepEqual(result, { error: 'marketplace.json has no entry for review' });
  assert.ok(has(root, 'review'));
});

const TOP_LEVEL_MCP = '{\n// keep this comment\n"lint":{"command":"node"},\n"other":{"command":"python"},\n"notes":"keep me"\n}\n';

test('renameItem refuses mcpServers as the name of a top-level server', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  writeFile(root, 'review/mcp.json', TOP_LEVEL_MCP);
  const result = renameItem(itemOf(root, 'mcp', 'lint'), 'mcpServers', { repoDir: root, record: false });
  assert.deepEqual(result, {
    error:
      '"mcpServers" can\'t name a server in mcp.json: its servers are at the top level, where that key would hold the whole server list',
  });
  assert.equal(read(root, 'review/mcp.json'), TOP_LEVEL_MCP);
});

test('renameItem refuses a name that a top-level key of the file already holds', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {});
  writeFile(root, 'review/mcp.json', TOP_LEVEL_MCP);
  const result = renameItem(itemOf(root, 'mcp', 'lint'), 'notes', { repoDir: root, record: false });
  assert.deepEqual(result, { error: 'mcp.json already has a top-level "notes": pick another name' });
  assert.equal(read(root, 'review/mcp.json'), TOP_LEVEL_MCP);
});

function junction(target, link) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, 'junction');
}

test('renameItem refuses an item whose folder is a link to outside the repository', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  const pluginDir = path.join(repo, 'review');
  makePlugin(repo, 'review', {});
  writeFile(root, 'outside/commands/old.md', '---\ndescription: D\n---\nbody\n');
  junction(path.join(root, 'outside', 'commands'), path.join(pluginDir, 'commands'));
  assert.deepEqual(readCatalog(repo).plugins[0].children, []);
  const item = { pluginDir, pluginName: 'review', kind: 'command', name: 'old', file: path.join(pluginDir, 'commands', 'old.md') };
  const result = renameItem(item, 'new', { repoDir: repo, record: false });
  assert.equal(result.error, 'review/commands is a symbolic link: nothing is written through one');
  assert.deepEqual(fs.readdirSync(path.join(root, 'outside', 'commands')), ['old.md']);
});

test('renameItem rejects stale action paths outside the kind folder and shared directory entries', (t) => {
  const root = fixture(t);
  const pluginDir = path.join(root, 'review');
  makePlugin(root, 'review', { extra: { 'commands/real/run.txt': 'run', 'rules/old.md': 'rule' } });
  junction(path.join(pluginDir, 'commands', 'real'), path.join(pluginDir, 'commands', 'alias'));
  assert.deepEqual(renameItem(itemOf(root, 'command', 'alias/run'), 'new', { repoDir: root }), {
    error: 'review/commands/alias is a symbolic link: nothing is written through one',
  });
  assert.match(renameItem(itemOf(root, 'command', 'real/run'), 'new', { repoDir: root }).error, /another path.*directory link/);
  const stale = { ...itemOf(root, 'command', 'real/run'), file: path.join(pluginDir, 'rules', 'old.md') };
  assert.deepEqual(renameItem(stale, 'new', { repoDir: root }), { error: 'The command file must be inside commands/.' });
  for (const [kind, folder] of [['command', 'commands'], ['agent', 'agents']]) {
    const file = path.join(pluginDir, folder);
    fs.mkdirSync(file, { recursive: true });
    const descriptor = { ...stale, file, kind, name: 'old' };
    assert.deepEqual(renameItem(descriptor, 'new', { repoDir: root }), { error: `The ${kind} file must be inside ${folder}/.` });
    assert.ok(fs.statSync(file).isDirectory());
    assert.ok(!has(pluginDir, 'new'));
  }
  assert.equal(read(pluginDir, 'commands/real/run.txt'), 'run');
  assert.equal(read(pluginDir, 'rules/old.md'), 'rule');
  writeFile(pluginDir, 'rules/.md', '---\nname:\n---\nrule');
  assert.equal(renameItem(itemOf(root, 'rule', ''), 'dot', { repoDir: root }).id, 'review/rules/dot.md');
  assert.equal(read(pluginDir, 'rules/dot.md'), '---\nname:\n---\nrule');
});

test('renameItem rejects a source link that returns inside the plugin when the destination would be outside', (t) => {
  const root = fixture(t);
  const pluginDir = path.join(root, 'review');
  makePlugin(root, 'review', { extra: { 'commands/in.md': 'body' } });
  const shared = path.join(root, 'shared');
  fs.mkdirSync(shared);
  try {
    fs.symlinkSync(path.join(pluginDir, 'commands', 'in.md'), path.join(shared, 'run.md'), 'file');
  } catch (err) {
    if (err.code === 'EPERM') return t.skip('file symlinks need privileges');
    throw err;
  }
  junction(shared, path.join(pluginDir, 'commands', 'ext'));
  const file = path.join(pluginDir, 'commands', 'ext', 'run.md');
  const item = { pluginDir, pluginName: 'review', file, kind: 'command', name: 'ext/run' };
  assert.deepEqual(renameItem(item, 'new', { repoDir: root }), {
    error: 'review/commands/ext is a symbolic link: nothing is written through one',
  });
  assert.deepEqual(fs.readdirSync(shared), ['run.md']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'body');
});

test('renameItem refuses a skill whose SKILL.md is a link to outside the repository', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'review', { skills: ['old'] });
  const before = '---\nname: old\ndescription: D\n---\nbody\n';
  const outside = writeFile(root, 'outside/SKILL.md', before);
  const link = path.join(repo, 'review', 'skills', 'old', 'SKILL.md');
  fs.rmSync(link);
  try {
    fs.symlinkSync(outside, link, 'file');
  } catch (err) {
    if (err.code === 'EPERM') {
      return t.skip('creating a file symlink needs a permission this account lacks');
    }
    throw err;
  }
  const result = renameItem(itemOf(repo, 'skill', 'old'), 'new', { repoDir: repo, record: false });
  assert.equal(result.error, 'review/skills/old/SKILL.md is a symbolic link: nothing is written through one');
  assert.equal(fs.readFileSync(outside, 'utf8'), before);
  assert.ok(has(repo, 'review/skills/old'));
  assert.ok(!has(repo, 'review/skills/new'));
});

test('renameItem refuses to record in a marketplace.json reached through a link to outside', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  makePlugin(repo, 'review', { rules: ['style.mdc'] });
  const item = itemOf(repo, 'rule', 'style');
  const before = '{"plugins":[]}\n';
  const outside = writeFile(root, 'outside/marketplace.json', before);
  junction(path.join(root, 'outside'), path.join(repo, '.cursor-plugin'));
  const result = renameItem(item, 'styling', { repoDir: repo, record: true });
  assert.equal(result.error, '.cursor-plugin is a symbolic link: nothing is written through one');
  assert.equal(fs.readFileSync(outside, 'utf8'), before);
  assert.ok(has(repo, 'review/rules/style.mdc'));
});

test('renamePlugin collision check handles listed/unlisted manifest names without reading item files', (t) => {
  const listed = fixture(t);
  writeFile(
    listed,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({
      name: 'team',
      plugins: [
        { name: 'one', source: './one' },
        { name: 'entry-two', source: './folder-two' },
      ],
    }),
  );
  makePlugin(listed, 'one', { name: 'one', skills: ['s1'] });
  makePlugin(listed, 'folder-two', {
    name: 'manifest-two',
    skills: ['s2'],
    rules: ['r2.mdc'],
    commands: ['c2.md'],
    agents: ['a2.md'],
    mcp: { lint: { command: 'node' } },
  });

  const unlisted = fixture(t);
  makePlugin(unlisted, 'one', { name: 'one', skills: ['s1'] });
  makePlugin(unlisted, 'folder-u', { name: 'unlisted-two', skills: ['s2'], rules: ['r2.mdc'] });

  const listedPlugin = { pluginName: 'one', dir: path.join(listed, 'one') };
  const unlistedPlugin = { pluginName: 'one', dir: path.join(unlisted, 'one') };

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
    renamePlugin(listedPlugin, 'manifest-two', { repoDir: listed, record: false }).error,
    'a plugin named manifest-two already exists in this repository',
  );
  assert.equal(
    renamePlugin(listedPlugin, 'entry-two', { repoDir: listed, record: false }).error,
    'a plugin named entry-two already exists in this repository',
  );
  assert.equal(
    renamePlugin(unlistedPlugin, 'unlisted-two', { repoDir: unlisted, record: false }).error,
    'a plugin named unlisted-two already exists in this repository',
  );
  assert.equal(
    readPaths.some((p) => /SKILL\.md|r2\.mdc|c2\.md|a2\.md|mcp\.json/.test(p)),
    false,
  );
});

const eio = () => Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' });
const baseIs = (file, prefix) => path.basename(String(file)).startsWith(prefix);
const noTemp = (...dirs) => dirs.every((d) => !fs.readdirSync(d).some((n) => n.includes('.tmp-')));
const bytes = (root, rel) => fs.readFileSync(path.join(root, rel));

// Writes 5 characters of the data, then fails, for the paths whose basename starts with `prefix`.
function shortWrite(t, prefix) {
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, data, options) => {
    if (baseIs(file, prefix)) {
      write(file, String(data).slice(0, 5), options);
      throw eio();
    }
    return write(file, data, options);
  });
}

// Fails (with EIO) the calls of fs.renameSync that match a rule { to, from?, nth? }: the basename of the destination
// (and of the source), and which matching call (1 based; every one when nth is missing). Returns the mock.
function failRenames(t, rules) {
  const rename = fs.renameSync;
  const counts = rules.map(() => 0);
  return t.mock.method(fs, 'renameSync', (from, to) => {
    const fails = rules.some((rule, i) => {
      if (path.basename(String(to)) !== rule.to || (rule.from && path.basename(String(from)) !== rule.from)) {
        return false;
      }
      counts[i]++;
      return rule.nth === undefined || counts[i] === rule.nth;
    });
    if (fails) {
      throw eio();
    }
    return rename(from, to);
  });
}

const MCP_DOT = '{\n  // first\n  "mcpServers": { "b": { "command": "x" } }\n}\n';
const MCP_PLAIN = '{ "b": { "command": "y" },   "c": {} }  // tail\n';

function twoMcpFiles(root) {
  makePlugin(root, 'review', {});
  writeFile(root, 'review/.mcp.json', MCP_DOT);
  writeFile(root, 'review/mcp.json', MCP_PLAIN);
}

test('renameItem leaves both MCP files as they were when the second write fails part way', (t) => {
  const root = fixture(t);
  twoMcpFiles(root);
  const item = itemOf(root, 'mcp', 'b');
  shortWrite(t, 'mcp.json');
  const result = renameItem(item, 'z', { repoDir: root, record: true });
  assert.deepEqual(bytes(root, 'review/.mcp.json'), Buffer.from(MCP_DOT));
  assert.deepEqual(bytes(root, 'review/mcp.json'), Buffer.from(MCP_PLAIN));
  assert.deepEqual(result, { error: 'Rename failed, nothing was changed: EIO: i/o error, write' });
  assert.ok(noTemp(path.join(root, 'review')));
  assert.ok(!has(root, MARKET));
});

test('renameItem puts back the first MCP file and says so when that restore fails', (t) => {
  const root = fixture(t);
  twoMcpFiles(root);
  const item = itemOf(root, 'mcp', 'b');
  shortWrite(t, 'mcp.json');
  failRenames(t, [{ to: '.mcp.json', nth: 2 }]); // the first is the publish, the second the restore
  const result = renameItem(item, 'z', { repoDir: root, record: true });
  assert.deepEqual(result, { error: 'Rename failed: EIO: i/o error, write. Not undone: review/.mcp.json has the server named z.' });
  const text = read(root, 'review/.mcp.json');
  assert.deepEqual(parseJsonc(text), { mcpServers: { z: { command: 'x' } } });
  assert.ok(text.includes('// first'));
  assert.deepEqual(bytes(root, 'review/mcp.json'), Buffer.from(MCP_PLAIN));
  assert.ok(noTemp(path.join(root, 'review')));
});

test('renameItem names the temporary file it could not remove', (t) => {
  const root = fixture(t);
  twoMcpFiles(root);
  const item = itemOf(root, 'mcp', 'b');
  shortWrite(t, 'mcp.json');
  const mock = failRemove(t, 'mcp.json.tmp-');
  const result = renameItem(item, 'z', { repoDir: root, record: true });
  mock.mock.restore(); // the fixture's cleanup removes the file left behind
  assert.match(
    result.error,
    /^Rename failed: EIO: i\/o error, write\. Not undone: temporary file review\/mcp\.json\.tmp-\d+-[0-9a-f]{8} was left behind\.$/,
  );
  assert.deepEqual(bytes(root, 'review/.mcp.json'), Buffer.from(MCP_DOT));
  assert.deepEqual(bytes(root, 'review/mcp.json'), Buffer.from(MCP_PLAIN));
});

test('renameItem moves a skill folder back when its frontmatter write fails', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { skills: ['old'] });
  const skill = bytes(root, 'review/skills/old/SKILL.md');
  const market = bytes(root, MARKET);
  const item = itemOf(root, 'skill', 'old');
  shortWrite(t, 'SKILL.md');
  const result = renameItem(item, 'new', { repoDir: root, record: true });
  assert.deepEqual(result, { error: 'Rename failed, nothing was changed: EIO: i/o error, write' });
  assert.deepEqual(bytes(root, 'review/skills/old/SKILL.md'), skill);
  assert.ok(!has(root, 'review/skills/new'));
  assert.deepEqual(bytes(root, MARKET), market);
  assert.ok(noTemp(path.join(root, 'review', 'skills', 'old')));
});

// fs.rmSync fails for the paths whose basename starts with `prefix`; returns the mock (restore it before the fixture's
// cleanup, which removes the file left behind)
function failRemove(t, prefix) {
  const remove = fs.rmSync;
  return t.mock.method(fs, 'rmSync', (file, options) => {
    if (baseIs(file, prefix)) {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    }
    return remove(file, options);
  });
}

test('renameItem names the temporary file a failed restore left behind', (t) => {
  const root = fixture(t);
  twoMcpFiles(root);
  const item = itemOf(root, 'mcp', 'b');
  shortWrite(t, 'mcp.json');
  failRenames(t, [{ to: '.mcp.json', nth: 2 }]);
  const mock = failRemove(t, '.mcp.json.tmp-');
  const result = renameItem(item, 'z', { repoDir: root, record: true });
  mock.mock.restore();
  assert.match(
    result.error,
    /^Rename failed: EIO: i\/o error, write\. Not undone: review\/\.mcp\.json has the server named z; temporary file review\/\.mcp\.json\.tmp-\d+-[0-9a-f]{8} was left behind\.$/,
  );
  const left = result.error.match(/temporary file (\S+) was left/)[1];
  assert.ok(has(root, left));
  assert.deepEqual(bytes(root, 'review/mcp.json'), Buffer.from(MCP_PLAIN));
});

test('renameItem names the temporary file where the folder moved back took it', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { skills: ['old'] });
  const item = itemOf(root, 'skill', 'old');
  shortWrite(t, 'SKILL.md');
  const mock = failRemove(t, 'SKILL.md.tmp-');
  const result = renameItem(item, 'new', { repoDir: root, record: true });
  mock.mock.restore();
  assert.match(
    result.error,
    /^Rename failed: EIO: i\/o error, write\. Not undone: temporary file review\/skills\/old\/SKILL\.md\.tmp-\d+-[0-9a-f]{8} was left behind\.$/,
  );
  assert.ok(has(root, result.error.match(/temporary file (\S+) was left/)[1]));
  assert.ok(!has(root, 'review/skills/new'));
});

test('renameItem puts both MCP files back when the marketplace write fails', (t) => {
  const root = fixture(t);
  twoMcpFiles(root);
  const item = itemOf(root, 'mcp', 'b');
  shortWrite(t, 'marketplace.json');
  const result = renameItem(item, 'z', { repoDir: root, record: true });
  assert.deepEqual(result, { error: 'Rename failed, nothing was changed: EIO: i/o error, write' });
  assert.deepEqual(bytes(root, 'review/.mcp.json'), Buffer.from(MCP_DOT));
  assert.deepEqual(bytes(root, 'review/mcp.json'), Buffer.from(MCP_PLAIN));
  assert.ok(!has(root, '.cursor-plugin'));
  assert.ok(noTemp(path.join(root, 'review')));
});

test('renameItem names the skill file and the folder when neither could be put back', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { skills: ['old'] });
  const item = itemOf(root, 'skill', 'old');
  shortWrite(t, 'marketplace.json');
  failRenames(t, [{ to: 'SKILL.md', nth: 2 }, { from: 'new', to: 'old' }]);
  const result = renameItem(item, 'new', { repoDir: root, record: true });
  assert.deepEqual(result, {
    error:
      'Rename failed: EIO: i/o error, write. Not undone: review/skills/new/SKILL.md still has the name new; ' +
      'review/skills/new was not moved back to review/skills/old.',
  });
  assert.match(read(root, 'review/skills/new/SKILL.md'), /^name: new$/m);
});

test('renameItem names the skill file whose name it could not put back', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { skills: ['old'] });
  const item = itemOf(root, 'skill', 'old');
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, data, options) => {
    if (baseIs(file, 'marketplace.json')) {
      throw eio();
    }
    return write(file, data, options);
  });
  failRenames(t, [{ to: 'SKILL.md', nth: 2 }]); // the first is the publish, the second the restore
  const result = renameItem(item, 'new', { repoDir: root, record: true });
  assert.deepEqual(result, { error: 'Rename failed: EIO: i/o error, write. Not undone: review/skills/old/SKILL.md still has the name new.' });
  assert.ok(!has(root, 'review/skills/new'));
  assert.match(read(root, 'review/skills/old/SKILL.md'), /^name: new$/m);
});

test('renameItem removes the .cursor-plugin folder it created when the marketplace write fails', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', { skills: ['old'] });
  const skill = bytes(root, 'review/skills/old/SKILL.md');
  const item = itemOf(root, 'skill', 'old');
  shortWrite(t, 'marketplace.json');
  const result = renameItem(item, 'new', { repoDir: root, record: true });
  assert.deepEqual(result, { error: 'Rename failed, nothing was changed: EIO: i/o error, write' });
  assert.ok(!has(root, '.cursor-plugin')); // empty once its temporary file was removed
  assert.deepEqual(bytes(root, 'review/skills/old/SKILL.md'), skill);
  assert.ok(!has(root, 'review/skills/new'));
});

const PLUGIN = { pluginName: 'review' };
const MANIFEST = '{ "version": "1.0.0",\n "name": "review" }\n';
const MANIFEST_REL = 'review/.cursor-plugin/plugin.json';

// a listed plugin whose files have unusual layouts: a rewrite is told from the original by its bytes
function spacedPlugin(root) {
  makePlugin(root, 'review', { skills: ['s'] });
  writeFile(root, MANIFEST_REL, MANIFEST);
  const plugins = [{ name: 'review', source: './review', description: 'Reviews' }];
  writeFile(root, MARKET, JSON.stringify({ name: 'team', plugins }, null, 4) + '\n\n');
  return { dir: path.join(root, 'review'), ...PLUGIN };
}

const renameToAudit = (plugin, root) => renamePlugin(plugin, 'audit', { repoDir: root, record: true });
const NOTHING = 'Rename failed, nothing was changed: EIO: i/o error, write';

function assertUntouched(root) {
  assert.ok(has(root, 'review') && !has(root, 'audit'));
  assert.deepEqual(bytes(root, MANIFEST_REL), Buffer.from(MANIFEST));
  assert.ok(noTemp(root, path.join(root, '.cursor-plugin'), path.join(root, 'review', '.cursor-plugin')));
}

test('renamePlugin changes nothing when the marketplace cannot be published', (t) => {
  const root = fixture(t);
  const plugin = spacedPlugin(root);
  const market = bytes(root, MARKET);
  failRenames(t, [{ to: 'marketplace.json' }]);
  assert.deepEqual(renameToAudit(plugin, root), { error: NOTHING });
  assertUntouched(root);
  assert.deepEqual(bytes(root, MARKET), market);
});

test('renamePlugin changes nothing when the manifest write fails part way', (t) => {
  const root = fixture(t);
  const plugin = spacedPlugin(root);
  const market = bytes(root, MARKET);
  shortWrite(t, 'plugin.json');
  assert.deepEqual(renameToAudit(plugin, root), { error: NOTHING });
  assertUntouched(root);
  assert.deepEqual(bytes(root, MARKET), market);
});

test('renamePlugin names the temporary file where the folder moved back took it', (t) => {
  const root = fixture(t);
  const plugin = spacedPlugin(root);
  shortWrite(t, 'plugin.json');
  const mock = failRemove(t, 'plugin.json.tmp-');
  const result = renameToAudit(plugin, root);
  mock.mock.restore();
  assert.match(
    result.error,
    /^Rename failed: EIO: i\/o error, write\. Not undone: temporary file review\/\.cursor-plugin\/plugin\.json\.tmp-\d+-[0-9a-f]{8} was left behind\.$/,
  );
  assert.ok(has(root, result.error.match(/temporary file (\S+) was left/)[1]));
  assert.ok(has(root, 'review') && !has(root, 'audit'));
  assert.deepEqual(bytes(root, MANIFEST_REL), Buffer.from(MANIFEST));
});

test('renamePlugin names the folder it could not move back', (t) => {
  const root = fixture(t);
  const plugin = spacedPlugin(root);
  failRenames(t, [{ to: 'marketplace.json' }, { from: 'audit', to: 'review' }]);
  assert.deepEqual(renameToAudit(plugin, root), {
    error: 'Rename failed: EIO: i/o error, write. Not undone: audit was not moved back to review.',
  });
  assert.ok(!has(root, 'review') && has(root, 'audit'));
  assert.deepEqual(bytes(root, 'audit/.cursor-plugin/plugin.json'), Buffer.from(MANIFEST));
});

test('renamePlugin names the manifest whose name it could not put back', (t) => {
  const root = fixture(t);
  const plugin = spacedPlugin(root);
  const market = bytes(root, MARKET);
  failRenames(t, [{ to: 'marketplace.json' }, { to: 'plugin.json', nth: 2 }]);
  assert.deepEqual(renameToAudit(plugin, root), {
    error: 'Rename failed: EIO: i/o error, write. Not undone: review/.cursor-plugin/plugin.json still names audit.',
  });
  assert.ok(has(root, 'review') && !has(root, 'audit'));
  assert.equal(readJson(root, MANIFEST_REL).name, 'audit');
  assert.deepEqual(bytes(root, MARKET), market);
});

test('renamePlugin names both the manifest and the folder it could not put back', (t) => {
  const root = fixture(t);
  const plugin = spacedPlugin(root);
  failRenames(t, [{ to: 'marketplace.json' }, { to: 'plugin.json', nth: 2 }, { from: 'audit', to: 'review' }]);
  assert.deepEqual(renameToAudit(plugin, root), {
    error:
      'Rename failed: EIO: i/o error, write. Not undone: audit/.cursor-plugin/plugin.json still names audit; ' +
      'audit was not moved back to review.',
  });
  assert.equal(readJson(root, 'audit/.cursor-plugin/plugin.json').name, 'audit');
});

test('renameItem refuses an MCP file that is a link, also one to inside the repository', (t) => {
  const root = fixture(t);
  const pluginDir = path.join(root, 'review');
  makePlugin(root, 'review', {});
  const shared = writeFile(root, 'shared/mcp.json', JSON.stringify({ mcpServers: { b: { command: 'x' } } }));
  const link = path.join(pluginDir, 'mcp.json');
  try {
    fs.symlinkSync(shared, link, 'file');
  } catch (err) {
    if (err.code === 'EPERM') return t.skip('creating a file symlink needs a permission this account lacks');
    throw err;
  }
  const item = { pluginDir, pluginName: 'review', kind: 'mcp', name: 'b', file: link };
  assert.deepEqual(renameItem(item, 'z', { repoDir: root, record: false }), { error: 'review/mcp.json is a symbolic link: nothing is written through one' });
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.deepEqual(readJson(root, 'shared/mcp.json'), { mcpServers: { b: { command: 'x' } } });
  assert.ok(noTemp(path.join(root, 'shared')));
});

test('renameItem keeps the mode of an MCP file', (t) => {
  if (process.platform === 'win32') return t.skip('Windows has no file mode bits');
  const root = fixture(t);
  makePlugin(root, 'review', {});
  const file = writeFile(root, 'review/mcp.json', JSON.stringify({ mcpServers: { b: { command: 'x' } } }));
  fs.chmodSync(file, 0o640);
  assert.equal(renameItem(itemOf(root, 'mcp', 'b'), 'z', { repoDir: root, record: false }).id, 'review/mcp/z');
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
});

function withPresets(root) {
  writeFile(
    root,
    MARKET,
    JSON.stringify({
      name: 'team',
      plugins: [
        { name: 'review', source: './review' },
        { name: 'docs', source: './docs' },
      ],
      teamPresets: { p: { description: 'D', enable: ['review', 'review/skills/code-review', 'docs'] } },
    }),
  );
  makePlugin(root, 'review', { skills: ['code-review', 'other'] });
  makePlugin(root, 'docs', { skills: ['x'] });
}

test('renamePlugin makes the presets follow the new name', (t) => {
  const root = fixture(t);
  withPresets(root);
  const result = renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'critique', { repoDir: root, record: true });
  assert.equal(result.id, 'critique');
  const market = readJson(root, MARKET);
  assert.deepEqual(market.renamed, { review: 'critique' });
  assert.deepEqual(market.teamPresets, {
    p: { description: 'D', enable: ['critique', 'critique/skills/code-review', 'docs'] },
  });
  assert.deepEqual(readCatalog(root).presets, [{ name: 'p', description: 'D', enable: ['critique', 'critique/skills/code-review', 'docs'] }]);
});

test('renamePlugin follows presets without a record too', (t) => {
  const root = fixture(t);
  withPresets(root);
  renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'critique', { repoDir: root, record: false });
  const market = readJson(root, MARKET);
  assert.equal(market.renamed, undefined);
  assert.deepEqual(market.teamPresets.p.enable, ['critique', 'critique/skills/code-review', 'docs']);
});

test('renameItem makes only the presets entry of that item follow', (t) => {
  const root = fixture(t);
  withPresets(root);
  const result = renameItem(itemOf(root, 'skill', 'code-review'), 'review-code', { repoDir: root, record: true });
  assert.equal(result.id, 'review/skills/review-code');
  const market = readJson(root, MARKET);
  assert.deepEqual(market.renamed, { 'review/skills/code-review': 'review/skills/review-code' });
  assert.deepEqual(market.teamPresets.p.enable, ['review', 'review/skills/review-code', 'docs']);
});

test('a rename adds no teamPresets to a marketplace without presets', (t) => {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', { skills: ['old'] });
  renameItem(itemOf(root, 'skill', 'old'), 'new', { repoDir: root, record: true });
  assert.ok(!('teamPresets' in readJson(root, MARKET)));
  renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'audit', { repoDir: root, record: true });
  assert.ok(!('teamPresets' in readJson(root, MARKET)));
});

// A plugin with an agent and a server, both converted.
function converted(t, { agent = '---\nname: old\ndescription: D\n---\nbody\n' } = {}) {
  const root = fixture(t);
  listed(root);
  makePlugin(root, 'review', {});
  writeFile(root, 'review/agents/old.md', agent);
  writeFile(root, 'review/mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'lint' } } }));
  applyConversion(planConversion({ plugin: { dir: path.join(root, 'review') }, repoDir: root }));
  return root;
}
const RECORD = 'review/opencode/converted.json';
const VERSION = 'review/opencode/agents/old.md';
const NEW_VERSION = 'review/opencode/agents/new.md';
const SERVERS = 'review/opencode/mcp.json';
const states = (root) => Object.fromEntries(
  readCatalog(root).plugins[0].children.map((c) => [c.name, c.openCode?.state]),
);
const rename = (root, kind, name, to) => renameItem(itemOf(root, kind, name), to, { repoDir: root, record: true });
const files = (root) => Object.fromEntries(
  ['review/agents/old.md', 'review/agents/new.md', 'review/mcp.json', VERSION, NEW_VERSION, SERVERS, RECORD, MARKET]
    .filter((rel) => has(root, rel)).map((rel) => [rel, read(root, rel)]),
);

test('renaming an agent carries its OpenCode version, its name and its record', (t) => {
  const root = converted(t);
  assert.equal(rename(root, 'agent', 'old', 'new').error, undefined);
  assert.ok(!has(root, VERSION));
  assert.match(read(root, NEW_VERSION), /^name: new$/m);
  assert.deepEqual(Object.keys(readJson(root, RECORD).agents), ['new.md']);
  assert.equal(states(root).new, 'Converted');
});

test('renaming leaves an outdated version outdated and a hand edit a hand edit', (t) => {
  // the version's name is the old one (the file is rewritten), or one of its own (it is only moved)
  for (const name of ['old', 'their-own']) {
    const root = converted(t);
    writeFile(root, 'review/agents/old.md', read(root, 'review/agents/old.md').replace('body', 'changed'));
    writeFile(root, VERSION, read(root, VERSION).replace('body', 'mine').replace('name: old', `name: ${name}`));
    const before = readJson(root, RECORD).agents['old.md'];
    rename(root, 'agent', 'old', 'new');
    assert.deepEqual(readJson(root, RECORD).agents['new.md'], before, name);
    assert.equal(states(root).new, 'Outdated');
    assert.match(read(root, NEW_VERSION), new RegExp(`^name: ${name === 'old' ? 'new' : name}$`, 'm'));
    const [agent] = planConversion({ plugin: { dir: path.join(root, 'review') }, repoDir: root }).items;
    assert.equal(agent.action, 'handEdit', name);
  }
});

test('renaming a server renames it in opencode/mcp.json, comments kept, and in the record', (t) => {
  const root = converted(t);
  writeFile(root, SERVERS, `// ours\n${read(root, SERVERS)}`);
  const before = readJson(root, RECORD).servers.lint;
  assert.equal(rename(root, 'mcp', 'lint', 'check').error, undefined);
  assert.match(read(root, SERVERS), /^\/\/ ours\n/);
  assert.deepEqual(Object.keys(parseJsonc(read(root, SERVERS)).servers), ['check']);
  assert.deepEqual(readJson(root, RECORD).servers, { check: before });
  assert.equal(states(root).check, 'Converted');
});

test('renaming onto an OpenCode version that is there is refused, and nothing changes', (t) => {
  const root = converted(t);
  writeFile(root, NEW_VERSION, 'left over\n');
  writeFile(root, SERVERS, read(root, SERVERS).replace('"lint"', '"check": { "type": "local", "command": ["x"] }, "lint"'));
  const before = files(root);
  assert.deepEqual(rename(root, 'agent', 'old', 'new'), { error: `${NEW_VERSION} already exists` });
  assert.deepEqual(rename(root, 'mcp', 'lint', 'check'), { error: `${SERVERS} already has a server named check` });
  assert.deepEqual(files(root), before);
});

test('renaming with a record that can\'t be read, or a linked version, changes nothing', (t) => {
  const root = converted(t);
  writeFile(root, RECORD, '{ broken');
  const before = files(root);
  assert.match(rename(root, 'agent', 'old', 'new').error, /converted\.json can't be used/);
  assert.deepEqual(files(root), before);
  // a rule's rename has nothing to do with it
  writeFile(root, 'review/rules/r.mdc', 'x\n');
  assert.equal(rename(root, 'rule', 'r', 's').error, undefined);
  if (process.platform !== 'win32') {
    const linked = converted(t);
    const target = path.join(fixture(t), 'target.md');
    fs.writeFileSync(target, 'name: old\n');
    fs.rmSync(path.join(linked, VERSION));
    fs.symlinkSync(target, path.join(linked, VERSION));
    assert.match(rename(linked, 'agent', 'old', 'new').error, /symbolic link/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'name: old\n');
    assert.ok(has(linked, 'review/agents/old.md'));
  }
});

test('a rename that fails puts the OpenCode files back', (t) => {
  for (const [kind, name, to] of [['agent', 'old', 'new'], ['mcp', 'lint', 'check']]) {
    const root = converted(t);
    const before = files(root);
    const { renameSync } = fs;
    let failed = false;
    const mock = t.mock.method(fs, 'renameSync', (from, target) => {
      if (!failed && String(target).endsWith('marketplace.json')) {
        failed = true;
        throw new Error('EIO: no');
      }
      return renameSync(from, target);
    });
    assert.deepEqual(rename(root, kind, name, to), { error: 'Rename failed, nothing was changed: EIO: no' });
    mock.mock.restore();
    assert.deepEqual(files(root), before, kind);
  }
});

test('renaming a plugin takes its OpenCode files along', (t) => {
  const root = converted(t);
  renamePlugin({ dir: path.join(root, 'review'), pluginName: 'review' }, 'audit', { repoDir: root, record: true });
  assert.ok(Object.values(states(root)).every((s) => s === 'Converted'));
});

test('renaming an agent changes the name that OpenCode reads, and keeps its comment', (t) => {
  const root = converted(t);
  writeFile(root, VERSION, read(root, VERSION).replace('name: old', 'name: old # keep this'));
  assert.equal(rename(root, 'agent', 'old', 'new').error, undefined);
  assert.match(read(root, NEW_VERSION), /^---\nname: new # keep this\n/);
});

test('renaming an agent in case only never replaces another OpenCode version', (t) => {
  const root = converted(t);
  if (caseInsensitive(root)) {
    t.skip('needs a case-sensitive filesystem');
    return;
  }
  // the agent `Old`, beside a version of another agent, `old`
  writeFile(root, 'review/agents/Old.md', read(root, 'review/agents/old.md'));
  fs.rmSync(path.join(root, 'review/agents/old.md'));
  writeFile(root, 'review/opencode/agents/Old.md', 'the version of Old\n');
  const before = read(root, VERSION);
  assert.match(rename(root, 'agent', 'Old', 'old').error, /already has a conversion record/);
  assert.equal(read(root, VERSION), before);
  assert.ok(has(root, 'review/agents/Old.md') && has(root, 'review/opencode/agents/Old.md'));
});

test('renaming an agent whose name has a comment changes it in both versions, and a conversion keeps the new one', (t) => {
  const root = converted(t, { agent: '---\nname: old # keep\ndescription: D\n---\nbody\n' });
  assert.equal(rename(root, 'agent', 'old', 'new').error, undefined);
  assert.match(read(root, 'review/agents/new.md'), /^---\nname: new # keep\n/);
  writeFile(root, 'review/agents/new.md', `${read(root, 'review/agents/new.md')}more\n`);
  applyConversion(planConversion({ plugin: { dir: path.join(root, 'review') }, repoDir: root }));
  assert.match(read(root, NEW_VERSION), /^---\nname: new\n/);
});

test('renaming an agent without a name leaves its instructions as they are', (t) => {
  const root = converted(t);
  const text = '---\nmode: subagent\n---\nname: old\nname: original\n';
  writeFile(root, VERSION, text);
  assert.equal(rename(root, 'agent', 'old', 'new').error, undefined);
  assert.equal(read(root, NEW_VERSION), text);
  const nameless = path.join(root, 'review', 'agents', '.md');
  fs.renameSync(path.join(root, 'review', 'agents', 'new.md'), nameless);
  fs.renameSync(path.join(root, ...NEW_VERSION.split('/')), path.join(root, 'review/opencode/agents/.md'));
  const record = readJson(root, RECORD);
  record.agents = { '.md': record.agents['new.md'] };
  writeFile(root, RECORD, JSON.stringify(record));
  assert.equal(rename(root, 'agent', '', 'new').error, undefined);
  assert.equal(read(root, NEW_VERSION), text);
});

test('renaming an agent never changes a `name:` line of its instructions, whatever ends the frontmatter', (t) => {
  for (const close of ['---  ', '--- # end']) {
    const root = converted(t);
    const text = `---\nmode: subagent\n${close}\nname: old\nBody.\n`;
    writeFile(root, VERSION, text);
    const { error } = rename(root, 'agent', 'old', 'new');
    assert.equal(read(root, error ? VERSION : NEW_VERSION), text, close);
  }
});

test('renaming an agent changes a name after `---  `, and stops at one written in a way it can\'t change', (t) => {
  const root = converted(t);
  writeFile(root, VERSION, read(root, VERSION).replace('---', '---  '));
  assert.equal(rename(root, 'agent', 'old', 'new').error, undefined);
  assert.match(read(root, NEW_VERSION), /^name: new$/m);
  const escaped = converted(t);
  writeFile(escaped, VERSION, read(escaped, VERSION).replace('name: old', 'name: "\\u006fld"'));
  const before = files(escaped);
  assert.match(rename(escaped, 'agent', 'old', 'new').error, /write its name as `name: old` first/);
  assert.deepEqual(files(escaped), before);
});

test('renaming an agent stops when its OpenCode folder can\'t be listed or has another spelling', (t) => {
  const root = converted(t);
  writeFile(root, NEW_VERSION, 'somebody\'s\n');
  const dir = path.join(root, 'review/opencode/agents');
  const { readdirSync } = fs;
  const mock = t.mock.method(fs, 'readdirSync', (d, o) => {
    if (path.resolve(String(d)) === dir) {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    }
    return readdirSync(d, o);
  });
  assert.match(rename(root, 'agent', 'old', 'new').error, /opencode\/agents can't be read/);
  mock.mock.restore();
  assert.equal(read(root, NEW_VERSION), 'somebody\'s\n');
  assert.ok(has(root, 'review/agents/old.md') && has(root, VERSION));

  const other = converted(t);
  fs.renameSync(path.join(other, 'review/opencode/agents'), path.join(other, 'review/opencode/tmp'));
  fs.renameSync(path.join(other, 'review/opencode/tmp'), path.join(other, 'review/opencode/Agents'));
  assert.match(rename(other, 'agent', 'old', 'new').error, /must be exactly/);
  assert.ok(has(other, 'review/agents/old.md'));
});

test('an old name is not used again, but a rename can be undone', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  for (const name of ['review', 'docs']) {
    makePlugin(root, name, { name, skills: ['a', 'b'] });
  }
  const plugin = (name) => ({ dir: path.join(root, name), pluginName: name });
  const skill = (name) => ({ pluginDir: path.join(root, 'docs'), pluginName: 'docs', kind: 'skill', name, file: path.join(root, 'docs/skills', name, 'SKILL.md') });
  const options = { repoDir: root, record: true };
  assert.equal(renamePlugin(plugin('review'), 'audit', options).error, undefined);
  assert.equal(renameItem(skill('a'), 'c', options).error, undefined);
  const refused = (id, now) => `${id} is the old name of ${now}, and saved ticks still use it: choose another name`;
  assert.equal(renamePlugin(plugin('docs'), 'review', options).error, refused('review', 'audit'));
  assert.equal(renameItem(skill('b'), 'a', options).error, refused('docs/skills/a', 'docs/skills/c'));
  assert.equal(authoring.createPlugin(root, { name: 'review' }).error, refused('review', 'audit'));
  assert.equal(authoring.oldNameError(root, authoring.itemIds('docs', 'skill', 'a')), refused('docs/skills/a', 'docs/skills/c'));
  assert.equal(authoring.oldNameError(root, authoring.itemIds('docs', 'rule', 'constructor')), '');
  assert.equal(authoring.oldNameError(root, authoring.itemIds('docs', 'mcp', 'a')), '');
  assert.ok(!fs.existsSync(path.join(root, 'review')));
  // a draft moved into the repository
  const drafts = path.join(root, 'drafts');
  makePlugin(drafts, 'review', { name: 'review' });
  assert.equal(authoring.movePlugin(path.join(drafts, 'review'), 'review', '', root).error, refused('review', 'audit'));
  assert.ok(fs.existsSync(path.join(drafts, 'review')), 'the draft stays');
  // back
  assert.equal(renamePlugin(plugin('audit'), 'review', options).error, undefined);
  assert.equal(renameItem(skill('c'), 'a', options).error, undefined);
  assert.deepEqual(readCatalog(root).plugins.map((p) => p.name), ['docs', 'review']);
  // by hand it can be: the view says so
  assert.deepEqual(readCatalog(root).problems, []);
  writeFile(root, MARKET, JSON.stringify({ renamed: { review: 'docs' } }));
  const [problem] = readCatalog(root).problems;
  assert.equal(problem.severity, 'warning');
  assert.match(problem.message, /review is in the repository again, but "renamed" says it became docs/);
});

test('a rename leaves an OpenCode item of the same name alone when no record links the two, in both layouts', (t) => {
  for (const neutral of [false, true]) {
    const root = fixture(t);
    const market = neutral ? '.team-plugins/marketplace.json' : MARKET;
    const cursor = neutral ? 'review/cursor' : 'review';
    writeFile(root, market, JSON.stringify({
      name: 'team', plugins: [{ name: 'review', source: './review' }],
      teamPresets: { all: { enable: [`${cursor}/agents/old.md`, 'review/opencode/agents/old.md', 'review/opencode/mcp/old'] } },
    }));
    makePlugin(root, 'review', { manifest: !neutral });
    writeFile(root, `${cursor}/agents/old.md`, '---\nname: old\ndescription: d\n---\nx\n');
    writeFile(root, `${cursor}/mcp.json`, JSON.stringify({ mcpServers: { old: { command: 'a' } } }));
    const native = '---\nname: old\nmode: primary\n---\nIts own.\n';
    const servers = JSON.stringify({ servers: { old: { type: 'local', command: ['b'] } } });
    writeFile(root, 'review/opencode/agents/old.md', native);
    writeFile(root, SERVERS, servers);
    for (const kind of ['agent', 'mcp']) {
      assert.equal(renameItem(itemOf(root, kind, 'old'), 'new', { repoDir: root, record: true }).error, undefined, kind);
    }
    assert.deepEqual([read(root, 'review/opencode/agents/old.md'), read(root, SERVERS)], [native, servers]);
    assert.ok(!has(root, NEW_VERSION) && has(root, `${cursor}/agents/new.md`));
    const { renamed, teamPresets } = readJson(root, market);
    assert.deepEqual(renamed, { [`${cursor}/agents/old.md`]: `${cursor}/agents/new.md`, [`${cursor}/mcp/old`]: `${cursor}/mcp/new` });
    assert.deepEqual(teamPresets.all.enable, [`${cursor}/agents/new.md`, 'review/opencode/agents/old.md', 'review/opencode/mcp/old']);
  }
});
