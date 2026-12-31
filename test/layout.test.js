'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const { catalogFolders, catalogForView, listPluginNames, readCatalog, readPlugin } = require('../lib/catalog');
const { pushProblems } = require('../lib/checks');
const { codeOf, refusedLink } = require('../lib/codeVersions');
const { makeGit } = require('../lib/git');
const {
  CURSOR_MARKETPLACE, NEUTRAL_MARKETPLACE, cursorPath, isNeutral, marketplaceFile, needsEdit, publishedPath,
} = require('../lib/layout');
const pausing = require('../lib/pausing');
const { linkOnDisk } = require('../lib/teamLinks');
const { classifyPlugin } = require('../opencode/convert');
const { commitAll, git, makePlugin, rmDir, tmpDir, writeFile } = require('./helpers');

const cursorAgent = '---\nname: auditor\ndescription: Check changes.\n---\nCheck the patch.\n';
const openCodeAgent = '---\nname: auditor\nmode: primary\n---\nCheck the patch.\n';

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  return root;
}

function marketplace(root, plugins, extra = {}) {
  return writeFile(root, NEUTRAL_MARKETPLACE, JSON.stringify({ name: 'team', plugins, ...extra }));
}

function hybrid(root) {
  marketplace(root, [{ name: 'review', source: { path: './both' } }, { name: 'native', source: './native' }], {
    metadata: { pluginRoot: './plugins' },
    renamed: { old: 'review' },
    teamPresets: {
      audit: { enable: ['review/skills/quick', 'review/cursor/agents/auditor.md', 'review/opencode/agents/auditor.md'] },
      tools: { enable: ['review/cursor/mcp/lint', 'review/opencode/mcp/lint'] },
      'just-open-code': { enable: ['native'] },
    },
  });
  makePlugin(root, 'plugins/both', {
    manifest: false, skills: ['quick'], rules: ['style.mdc'], extra: { 'commands/command.md': 'Run the command.\n' },
  });
  writeFile(root, 'plugins/both/cursor/agents/auditor.md', cursorAgent);
  writeFile(root, 'plugins/both/cursor/mcp.json', '{"mcpServers":{"lint":{"command":"cursor-lint"}}}');
  writeFile(root, 'plugins/both/cursor/hooks/hooks.json', '{"version":1,"hooks":{"beforeShellExecution":[{"command":"check"}]}}');
  writeFile(root, 'plugins/both/opencode/agents/auditor.md', openCodeAgent);
  writeFile(root, 'plugins/both/opencode/mcp.json', '{"servers":{"lint":{"type":"local","command":["open-code-lint"]}}}');
  writeFile(root, 'plugins/native/opencode/agents/auditor.md', openCodeAgent);
}

test('neutral plugins and presets resolve across both hosts before taking a view', (t) => {
  const root = fixture(t);
  hybrid(root);
  const cursor = readCatalog(root);
  const openCode = readCatalog(root, { view: 'opencode' });
  const all = readCatalog(root, { view: 'all' });
  assert.equal(isNeutral(root), true);
  assert.equal(marketplaceFile(root), path.join(root, NEUTRAL_MARKETPLACE));
  assert.deepEqual(listPluginNames(root), ['review', 'native']);
  assert.deepEqual(all.folders, ['plugins/both', 'plugins/native']);
  assert.deepEqual(all.renamed, { old: 'review' });
  assert.deepEqual(cursor.warnings, []);
  assert.deepEqual(openCode.warnings, []);
  assert.equal(cursor.neutral, true);
  assert.equal(cursor.plugins[0].neutral, true);
  assert.deepEqual(cursor.plugins.map((p) => p.name), ['review']);
  assert.deepEqual(openCode.plugins.map((p) => p.name), ['review', 'native']);
  assert.deepEqual(cursor.plugins[0].children.map((c) => c.id), [
    'review/skills/quick', 'review/rules/style.mdc', 'review/commands/command.md',
    'review/cursor/agents/auditor.md', 'review/cursor/mcp/lint', 'review/cursor/hooks',
  ]);
  assert.deepEqual(openCode.plugins[0].children.map((c) => c.id), [
    'review/skills/quick', 'review/rules/style.mdc', 'review/commands/command.md',
    'review/opencode/agents/auditor.md', 'review/opencode/mcp/lint',
  ]);
  assert.deepEqual(all.plugins[0].mcpFiles, { 'cursor/mcp.json': ['lint'] });
  assert.equal(cursor.plugins[0].children.find((c) => c.kind === 'agent').file,
    path.join(root, 'plugins/both/cursor/agents/auditor.md'));
  assert.equal(openCode.plugins[0].children.find((c) => c.kind === 'agent').openCode.state, 'Native');
  assert.deepEqual(cursor.presets.map((p) => p.enable), [
    ['review/skills/quick', 'review/cursor/agents/auditor.md'], ['review/cursor/mcp/lint'],
  ]);
  assert.deepEqual(openCode.presets.map((p) => p.enable), [
    ['review/skills/quick', 'review/opencode/agents/auditor.md'], ['review/opencode/mcp/lint'], ['native'],
  ]);
  assert.deepEqual(catalogForView(all, 'opencode'), openCode);
  const plugin = readPlugin(path.join(root, 'plugins/native'), { fallbackName: 'native', neutral: true, view: 'opencode' });
  assert.deepEqual(plugin.children.map((c) => c.id), ['native/opencode/agents/auditor.md']);
});

test('a cursor folder in a legacy plugin does not change its discovery or identifiers', (t) => {
  const root = fixture(t);
  makePlugin(root, 'review', {
    extra: { 'agents/auditor.md': cursorAgent, 'mcp.json': '{"mcpServers":{"lint":{"command":"check"}}}' },
  });
  writeFile(root, 'review/cursor/agents/extra.md', cursorAgent);
  writeFile(root, 'review/cursor/mcp.json', '{"mcpServers":{"extra":{"command":"check"}}}');
  for (const useMarketplace of [false, true]) {
    if (useMarketplace) {
      writeFile(root, CURSOR_MARKETPLACE, '{"name":"team","plugins":[{"name":"review","source":"review"}]}');
    }
    assert.equal(isNeutral(root), false);
    assert.equal(marketplaceFile(root), path.join(root, CURSOR_MARKETPLACE));
    const [plugin] = readCatalog(root).plugins;
    assert.equal(plugin.neutral, undefined);
    assert.ok(plugin.children.some((c) => c.id === 'review/agents/auditor.md'));
    assert.ok(plugin.children.every((c) => !c.id.includes('/cursor/') && c.name !== 'extra'));
    assert.equal(fs.existsSync(path.join(root, NEUTRAL_MARKETPLACE)), false);
  }
});

test('Cursor publication maps only neutral Cursor components and shared paths', () => {
  for (const rel of ['agents/audit.md', 'hooks/hooks.json', '.mcp.json', 'mcp.json']) {
    assert.equal(cursorPath(rel, true), `cursor/${rel}`);
    assert.equal(publishedPath(cursorPath(rel, true), true), rel);
    assert.equal(cursorPath(rel, false), rel);
    assert.equal(publishedPath(rel, false), rel);
    assert.equal(publishedPath(rel, true), null, 'the root destination is reserved');
  }
  for (const rel of ['scripts/check.py', 'skills/review/SKILL.md']) {
    assert.equal(cursorPath(rel, true), rel);
    assert.equal(publishedPath(rel, true), rel);
  }
  for (const rel of ['opencode/agents/audit.md', 'cursor/.patch', 'CURSOR/hooks/hooks.json',
    'AGENTS/audit.md', 'plugin.json', '.Cursor-Plugin/plugin.json', NEUTRAL_MARKETPLACE]) {
    assert.equal(publishedPath(rel, true), null, rel);
  }
});

test('damaged, unreadable, or competing neutral marketplaces are refused in both views', (t) => {
  const root = fixture(t);
  makePlugin(root, 'fallback', {});
  const file = writeFile(root, NEUTRAL_MARKETPLACE, '{');
  const expectError = (pattern, options = {}) => {
    for (const view of ['cursor', 'opencode', 'all']) {
      const cat = readCatalog(root, { ...options, view });
      assert.equal(cat.error?.code, 'ETEAMLAYOUT');
      assert.match(cat.error.message, pattern);
      assert.deepEqual(cat.plugins, []);
      assert.equal(cat.problems[0].file, file);
    }
    assert.throws(() => catalogFolders(root, options), { code: 'ETEAMLAYOUT', message: pattern });
  };
  expectError(/Cannot read .team-plugins\/marketplace.json/);
  fs.writeFileSync(file, '{"name":"team"}');
  expectError(/"plugins" must be an array/);
  marketplace(root, [
    { name: 'one', source: 'fallback' }, { name: 'two', source: 'fallback/inner' },
  ]);
  fs.rmSync(path.join(root, 'fallback/.cursor-plugin'), { recursive: true });
  expectError(/folders .* overlap/);
  marketplace(root, [{ name: 'outside', source: '../outside' }]);
  expectError(/source outside the repository/);
  marketplace(root, [{ name: 'drive', source: 'C:/outside' }]);
  expectError(/unsupported source/);
  marketplace(root, []);
  const fsWithoutMarket = Object.create(fs, { readFileSync: { value(read, ...args) {
    if (read === file) {
      throw Object.assign(new Error('locked'), { code: 'EACCES' });
    }
    return fs.readFileSync(read, ...args);
  } } });
  expectError(/Cannot read .*EACCES/, { fs: fsWithoutMarket });
  assert.equal(needsEdit(readCatalog(root, { fs: fsWithoutMarket }).error), false, 'it may be read a moment later');
  writeFile(root, CURSOR_MARKETPLACE, '{}');
  expectError(/Both .team-plugins\/marketplace.json and .cursor-plugin\/marketplace.json exist/);
  assert.equal(needsEdit(readCatalog(root).error), true);
});

test('reserved component and manifest paths fail before examining either host’s items', (t) => {
  const root = fixture(t);
  hybrid(root);
  for (const badPath of ['mcp.json', '.MCP.JSON', 'Agents/audit.md', 'hooks/anything', '.claude-plugin/plugin.json', 'Plugin.JSON']) {
    const dir = path.join(root, 'plugins/both');
    const target = writeFile(dir, badPath, 'x');
    const pattern = /reserved/;
    for (const view of ['cursor', 'opencode']) {
      const cat = readCatalog(root, { view });
      assert.match(cat.error?.message, pattern, badPath);
      assert.deepEqual(cat.plugins, []);
    }
    assert.throws(() => readPlugin(dir, { neutral: true }), { code: 'ETEAMLAYOUT', message: pattern });
    fs.unlinkSync(target);
    const first = badPath.split('/')[0];
    if (badPath.includes('/')) {
      fs.rmSync(path.join(dir, first), { recursive: true });
    }
  }
});

test('the check before a push reads the OpenCode items of a plugin that has nothing for Cursor', (t) => {
  const root = fixture(t);
  marketplace(root, [{ name: 'native', source: './native' }]);
  const file = writeFile(root, 'native/opencode/agents/auditor.md', openCodeAgent.replace('mode: primary', 'readonly: true'));
  assert.deepEqual(readCatalog(root).plugins, []);
  const problems = pushProblems({
    catalog: readCatalog(root, { view: 'all' }), repoDir: root, changed: ['native/opencode/agents/auditor.md'], readFile: () => null,
  });
  assert.deepEqual(problems.map((p) => [p.file, p.severity]), [[file, 'error']]);
});

test('a linked marketplace of either layout is reported as a link', (t) => {
  for (const file of [NEUTRAL_MARKETPLACE, CURSOR_MARKETPLACE]) {
    const root = fixture(t);
    const folder = path.dirname(file);
    writeFile(root, `elsewhere/${path.basename(file)}`, '{"name":"team","plugins":[]}');
    fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, folder), 'junction');
    const { error } = readCatalog(root);
    assert.deepEqual([error.code, error.linkPath, needsEdit(error)], ['ETEAMLINK', folder, true]);
  }
});

test('neutral metadata and either host folder reject links', (t) => {
  const root = fixture(t);
  const dir = path.join(root, 'repo');
  marketplace(dir, [{ name: 'review', source: 'review' }]);
  writeFile(dir, 'review/README.md', 'example');
  writeFile(root, 'elsewhere/file.md', 'example');
  const other = path.join(root, 'elsewhere');
  for (const host of ['cursor', 'opencode']) {
    const link = path.join(dir, 'review', host);
    fs.symlinkSync(other, link, 'junction');
    assert.equal(linkOnDisk(dir, ['review']), `review/${host}`);
    for (const view of ['cursor', 'opencode']) {
      assert.equal(readCatalog(dir, { view }).error?.linkPath, `review/${host}`);
    }
    fs.unlinkSync(link);
  }
  const meta = path.dirname(path.join(dir, NEUTRAL_MARKETPLACE));
  fs.renameSync(meta, path.join(root, 'metadata'));
  fs.symlinkSync(path.join(root, 'metadata'), meta, 'junction');
  assert.equal(linkOnDisk(dir, ['review']), '.team-plugins');
  for (const view of ['cursor', 'opencode']) {
    assert.match(readCatalog(dir, { view }).error?.message, /.team-plugins is a symbolic link/);
  }
});

test('the incoming Git tree validates layout before installing and uses the same item IDs', async (t) => {
  const root = fixture(t);
  hybrid(root);
  git(['init', '-q', '-b', 'main'], root);
  git(['add', '-f', '-A'], root);
  commitAll(root, 'safe layout');
  const run = makeGit();
  const check = (treeish) => refusedLink({ run, repoDir: root, treeish });
  assert.equal(await check('HEAD'), null);
  for (const view of ['cursor', 'opencode', 'all']) {
    const { catalog } = await codeOf({ run, repoDir: root, rev: 'HEAD', view });
    const ids = (cat) => cat.plugins.flatMap((p) => p.children.map((c) => c.id));
    assert.deepEqual(ids(catalog), ids(readCatalog(root, { view })));
  }
  const oid = (file) => git(['rev-parse', `HEAD:${file}`], root);
  const content = oid('plugins/both/cursor/agents/auditor.md');
  const cases = [
    [NEUTRAL_MARKETPLACE, content, '100644', /Cannot read .team-plugins\/marketplace.json/],
    [CURSOR_MARKETPLACE, oid(NEUTRAL_MARKETPLACE), '100644', /Both .* exist/],
    ['plugins/both/mcp.json', content, '100644', /mcp.json is reserved/],
    ['plugins/both/cursor/Agents/other.md', content, '100644', /lowercase spelling/],
    ['plugins/both/scripts/café.py', content, '100644', null],
    ['plugins/both/scripts/cafe\u0301.py', content, '100644', /same published name/],
    ['plugins/both/opencode/agents/link.md', content, '120000', /symbolic link/],
  ];
  for (const [file, blob, mode, description] of cases) {
    git(['-c', 'core.ignoreCase=false', '-c', 'core.precomposeUnicode=false',
      'update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`], root);
    if (description === null) {
      continue; // the following entry creates the Unicode collision
    }
    const tree = git(['write-tree'], root);
    assert.match((await check(tree))?.message, description);
    git(['read-tree', 'HEAD'], root);
  }
  assert.equal(await check('HEAD'), null);
});

test('a neutral plugin whose only file is refused stays in view, with its error', (t) => {
  const root = fixture(t);
  marketplace(root, ['servers', 'agents', 'cursor', 'fine'].map((name) => ({ name, source: `./${name}` })));
  writeFile(root, 'servers/opencode/mcp.json', '{');
  writeFile(root, 'agents/opencode/Agents/auditor.md', openCodeAgent);
  writeFile(root, 'cursor/cursor/mcp.json', '{');
  writeFile(root, 'fine/opencode/agents/auditor.md', openCodeAgent);
  const openCode = readCatalog(root, { view: 'opencode' }).plugins;
  assert.deepEqual(openCode.map((p) => p.name), ['servers', 'agents', 'fine']);
  assert.deepEqual(openCode.map((p) => classifyPlugin(p).unsupported.map((i) => [i.id, i.state])), [
    [['servers/opencode/mcp.json', 'Invalid']], [['agents/opencode/agents', 'Invalid']], [],
  ]);
  const cursor = readCatalog(root).plugins;
  assert.deepEqual(cursor.map((p) => [p.name, p.problems.map((x) => x.severity)]), [
    ['servers', ['error']], ['agents', ['error']], ['cursor', ['error']],
  ]);
});

test('Cursor pauses no script that only OpenCode gets', async (t) => {
  const root = fixture(t);
  marketplace(root, [{ name: 'tools', source: './tools' }]);
  writeFile(root, 'tools/skills/a/SKILL.md', '---\nname: a\ndescription: d\n---\nx\n');
  writeFile(root, 'tools/opencode/run.sh', 'echo opencode\n');
  writeFile(root, 'tools/scripts/run.sh', 'echo shared\n');
  git(['init', '-q', '-b', 'main'], root);
  const rev = commitAll(root, 'team');
  const { code } = await codeOf({ run: makeGit(), repoDir: root, rev });
  assert.deepEqual(code.plugins[0].scripts.map((s) => [s.file, Boolean(s.openCodeOnly)]),
    [['tools/opencode/run.sh', true], ['tools/scripts/run.sh', false]]);
  const eff = new Map([['team:tools', { active: true, all: true, included: new Set(['team:tools/skills/a']) }]]);
  const paused = (kinds) => pausing.keysOn({ code, eff, prefix: 'team:', kinds }).size;
  assert.deepEqual([paused(), paused([...pausing.ALL_KINDS, 'agent'])], [1, 2]);
});
