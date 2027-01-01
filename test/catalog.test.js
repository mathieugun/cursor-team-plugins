'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  readCatalog,
  listPluginNames,
  readPlugin,
  frontmatterDescription,
  frontmatterField,
  mcpServerNames,
  filterMcpJson,
} = require('../lib/catalog');
const { pushProblems } = require('../lib/checks');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');
const { FIXTURE, SAMPLE_PRESETS } = require('../scripts/make-test-repo');

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  return root;
}

test('marketplace with two plugins, children sorted, skills before rules', (t) => {
  const root = fixture(t);
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ plugins: [{ name: 'a', source: './plugin-a' }, { name: 'b', source: 'plugin-b' }] }),
  );
  makePlugin(root, 'plugin-a', { skills: ['s2', 's1'], rules: ['r.mdc', 'q.md', 'notes.txt'] });
  writeFile(root, 'plugin-a/.cursor-plugin/plugin.json', JSON.stringify({ name: 'alpha', version: '1.2.0', description: 'A' }));
  makePlugin(root, 'plugin-b', { skills: ['x'], manifest: false });
  const { plugins, warnings } = readCatalog(root);
  assert.deepEqual(warnings, []);
  assert.deepEqual(plugins.map((p) => p.name), ['alpha', 'b']);
  assert.equal(plugins[0].version, '1.2.0');
  assert.equal(plugins[0].description, 'A');
  assert.deepEqual(plugins[0].children.map((c) => c.id), [
    'alpha/skills/s1',
    'alpha/skills/s2',
    'alpha/rules/q.md',
    'alpha/rules/r.mdc',
  ]);
  assert.equal(plugins[1].displayName, 'b');
  assert.deepEqual(plugins[1].children.map((c) => c.id), ['b/skills/x']);
  assert.equal(plugins[0].children[0].description, 'Skill s1.');
});

test('empty skill folder and nested rules are not children', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { skills: ['ok'] });
  writeFile(root, 'p/skills/empty/readme.txt', 'x');
  writeFile(root, 'p/rules/sub/z.mdc', 'x');
  const { plugins } = readCatalog(root);
  assert.deepEqual(plugins[0].children.map((c) => c.id), ['p/skills/ok']);
});

test('source outside the repository is skipped', (t) => {
  const root = fixture(t);
  const repo = path.join(root, 'repo');
  writeFile(repo, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: [{ name: 'o', source: '../outside' }] }));
  makePlugin(root, 'outside', {});
  const { plugins, warnings } = readCatalog(repo);
  assert.equal(plugins.length, 0);
  assert.ok(warnings.some((w) => w.includes('source outside the repository')));
});

test('unsupported source skipped, object path accepted', (t) => {
  const root = fixture(t);
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({
      plugins: [{ name: 'g', source: { source: 'github', repo: 'o/r' } }, { name: 'c', source: { path: 'plugin-c' } }],
    }),
  );
  makePlugin(root, 'plugin-c', { name: 'c' });
  const { plugins, warnings } = readCatalog(root);
  assert.deepEqual(plugins.map((p) => p.name), ['c']);
  assert.ok(warnings.some((w) => w.includes('unsupported source')));
});

test('missing folder warns', (t) => {
  const root = fixture(t);
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: [{ name: 'm', source: './missing' }] }));
  const { plugins, warnings } = readCatalog(root);
  assert.equal(plugins.length, 0);
  assert.ok(warnings.some((w) => w.includes('folder not found')));
});

test('without marketplace: folders with plugin.json, hidden ones skipped', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p1', {});
  makePlugin(root, '.hidden', {});
  writeFile(root, 'docs/readme.md', 'x');
  const { plugins } = readCatalog(root);
  assert.deepEqual(plugins.map((p) => p.name), ['p1']);
});

test('invalid marketplace.json falls back to the folder scan', (t) => {
  const root = fixture(t);
  writeFile(root, '.cursor-plugin/marketplace.json', '{');
  makePlugin(root, 'p1', {});
  const { plugins, warnings } = readCatalog(root);
  assert.deepEqual(plugins.map((p) => p.name), ['p1']);
  assert.ok(warnings[0].startsWith('marketplace.json:'));
});

test('duplicate plugin names: the second is skipped', (t) => {
  const root = fixture(t);
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ plugins: [{ name: 'x', source: 'one' }, { name: 'y', source: 'two' }] }),
  );
  makePlugin(root, 'one', { name: 'same' });
  makePlugin(root, 'two', { name: 'same' });
  const { plugins, warnings } = readCatalog(root);
  assert.equal(plugins.length, 1);
  assert.ok(warnings.some((w) => w.includes('duplicate plugin name')));
});

test('metadata.pluginRoot', (t) => {
  const root = fixture(t);
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ metadata: { pluginRoot: 'plugins' }, plugins: [{ name: 'a', source: 'a' }] }),
  );
  makePlugin(root, 'plugins/a', { name: 'a' });
  const { plugins, warnings, missing } = readCatalog(root);
  assert.deepEqual(warnings, []);
  assert.equal(plugins[0].dir, path.join(root, 'plugins', 'a'));
  assert.equal(missing, undefined);
});

test('missing repoDir', () => {
  const { plugins, warnings, missing } = readCatalog(path.join(require('os').tmpdir(), 'team-plugins-does-not-exist-xyz'));
  assert.equal(plugins.length, 0);
  assert.ok(warnings[0].includes('repository folder not found'));
  assert.equal(missing, true);
});

test('frontmatterDescription', () => {
  assert.equal(frontmatterDescription('---\nname: x\ndescription: Does X.\n---\nbody'), 'Does X.');
  assert.equal(frontmatterDescription('﻿---\r\ndescription: "Quoted"\r\n---\r\n'), 'Quoted');
  assert.equal(frontmatterDescription('no front matter'), '');
  assert.equal(frontmatterDescription('---\nname: x\n---\ndescription: outside\n'), '');
});

test('linked skill folders and rule files are listed', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { name: 'p', skills: ['a'], rules: ['q.mdc'] });
  writeFile(root, 'shared/s/SKILL.md', '---\ndescription: Linked skill.\n---\nbody\n');
  fs.symlinkSync(path.join(root, 'shared', 's'), path.join(root, 'p', 'skills', 's'), 'junction');
  writeFile(root, 'shared/r.mdc', '---\ndescription: Linked rule.\n---\nbody\n');
  let fileLink = true;
  try {
    fs.symlinkSync(path.join(root, 'shared', 'r.mdc'), path.join(root, 'p', 'rules', 'r.mdc'), 'file');
  } catch (err) {
    if (err.code !== 'EPERM') {
      throw err;
    }
    fileLink = false;
    t.diagnostic('file symlinks need privileges');
  }
  const ids = readCatalog(root).plugins[0].children.map((c) => c.id);
  assert.ok(ids.includes('p/skills/s'));
  assert.equal(ids.includes('p/rules/r.mdc'), fileLink);
});

test('a plugin knows its repository folder', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { name: 'p', skills: ['a'] });
  assert.equal(readCatalog(root).plugins[0].repoDir, path.resolve(root));
});

test('frontmatterDescription reads folded, literal and continued values', () => {
  const d = frontmatterDescription;
  assert.equal(d('---\ndescription: >\n  Folded line one\n  line two\n\n  para two\nname: x\n---\n'), 'Folded line one line two\npara two');
  assert.equal(d('---\ndescription: |\n  Line one\n  Line two\nname: x\n---\n'), 'Line one\nLine two');
  assert.equal(d('---\ndescription: >-\n  a\n  b\n---\n'), 'a b');
  assert.equal(d('---\r\ndescription: |+\r\n    deep\r\n    lines\r\n---\r\n'), 'deep\nlines');
  assert.equal(d('---\ndescription: plain start\n  continued here\nother: 1\n---\n'), 'plain start continued here');
  assert.equal(d('---\ndescription: >\nname: y\n---\n'), '');
  assert.equal(d('---\ndescription:\n  on the next line\n---\n'), 'on the next line');
  assert.equal(d('---\ndescription: |\n  x\n---\ndescription: outside\n'), 'x');
  // the single-line forms are unchanged
  assert.equal(d("---\ndescription: 'Quoted'\n---\n"), 'Quoted');
  assert.equal(d('---\ndescription: Does X.\nname: x\n---\n'), 'Does X.');
});

test('the marketplace name is the repository name', (t) => {
  const root = fixture(t);
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ name: ' team-test ', plugins: [{ name: 'a', source: './a' }] }),
  );
  makePlugin(root, 'a', {});
  assert.equal(readCatalog(root).name, 'team-test');

  const bare = fixture(t);
  makePlugin(bare, 'a', {});
  assert.equal(readCatalog(bare).name, '');

  const broken = fixture(t);
  writeFile(broken, '.cursor-plugin/marketplace.json', '{');
  assert.equal(readCatalog(broken).name, '');
  assert.equal(readCatalog(path.join(broken, 'missing')).name, '');
});

test('a marketplace with only a name finds the plugins by folder', (t) => {
  const root = fixture(t);
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'only-name' }));
  makePlugin(root, 'one', {});
  makePlugin(root, 'two', {});
  const { name, plugins, warnings } = readCatalog(root);
  assert.equal(name, 'only-name');
  assert.deepEqual(plugins.map((p) => p.name), ['one', 'two']);
  assert.deepEqual(warnings, []);
});

test('a plugins value that is not an array still warns', (t) => {
  const root = fixture(t);
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: 3 }));
  makePlugin(root, 'one', {});
  const { plugins, warnings } = readCatalog(root);
  assert.equal(plugins.length, 0);
  assert.deepEqual(warnings, ['marketplace.json: "plugins" is not an array']);
});

test('commands, agents and MCP servers are children, after skills and rules', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['s'],
    rules: ['r.mdc'],
    extra: {
      'commands/b.md': '---\ndescription: Command b\n---\n',
      'commands/a.txt': 'plain',
      'commands/notes.json': '{}',
      'commands/sub/deep.md': 'deep',
      'agents/helper.md': '---\ndescription: Helper agent\n---\n',
      'agents/x.txt': 'not an agent',
      'mcp.json':
        '{"mcpServers":{"zeta":{"command":"node","args":["z.js","--flag"]},"alpha":{"url":"http://h/mcp"}}}',
    },
  });
  const { plugins, warnings } = readCatalog(root);
  const [p] = plugins;
  assert.deepEqual(p.children.map((c) => c.id), [
    'p/skills/s',
    'p/rules/r.mdc',
    'p/commands/a.txt',
    'p/commands/b.md',
    'p/commands/sub/deep.md',
    'p/agents/helper.md',
    'p/mcp/alpha',
    'p/mcp/zeta',
  ]);
  assert.deepEqual(p.children.map((c) => c.kind), ['skill', 'rule', 'command', 'command', 'command', 'agent', 'mcp', 'mcp']);
  assert.deepEqual(p.children.slice(2, 6).map((c) => c.name), ['a', 'b', 'sub/deep', 'helper']);
  const byId = (id) => p.children.find((c) => c.id === id);
  assert.equal(byId('p/commands/b.md').description, 'Command b');
  assert.equal(byId('p/commands/a.txt').description, '');
  assert.equal(byId('p/mcp/zeta').description, 'node z.js --flag');
  assert.equal(byId('p/mcp/alpha').description, 'http://h/mcp');
  assert.equal(byId('p/mcp/zeta').file, path.join(p.dir, 'mcp.json'));
  assert.equal(byId('p/mcp/alpha').file, path.join(p.dir, 'mcp.json'));
  assert.deepEqual(p.mcpFiles, { 'mcp.json': ['zeta', 'alpha'] });
  assert.deepEqual(warnings, []);
});

test('default commands and agents are sorted by their full paths and use case-sensitive extensions', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      'commands/one/deep/run.markdown': 'first',
      'commands/two/deep/run.markdown': 'second',
      'commands/run.md': 'top',
      'commands/one/deep/other.txt': 'text command',
      'commands/one/deep/upper.MD': 'ignored',
      'commands/.git/internal.md': 'ignored',
      'agents/z.md': 'top',
      'agents/one/deep/helper.markdown': 'first',
      'agents/two/deep/helper.mdc': 'second',
      'agents/two/deep/helper.txt': 'ignored',
      'agents/one/deep/upper.MD': 'ignored',
    },
  });
  const [plugin] = readCatalog(root).plugins;
  assert.deepEqual(plugin.children.map((c) => [c.id, c.name]), [
    ['p/commands/one/deep/other.txt', 'one/deep/other'],
    ['p/commands/one/deep/run.markdown', 'one/deep/run'],
    ['p/commands/run.md', 'run'],
    ['p/commands/two/deep/run.markdown', 'two/deep/run'],
    ['p/agents/one/deep/helper.markdown', 'one/deep/helper'],
    ['p/agents/two/deep/helper.mdc', 'two/deep/helper'],
    ['p/agents/z.md', 'z'],
  ]);
  assert.equal(plugin.children[1].file, path.join(plugin.dir, 'commands', 'one', 'deep', 'run.markdown'));
});

test('.mcp.json wins and the top-level form is read', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.mcp.json': '{"mcpServers":{"gamma":{"command":"dot"},"delta":{"command":"d"}}}',
      'mcp.json':
        '{"$schema":"x","gamma":{"command":"plain"},"epsilon":{"url":"u"},"metadata":{"url":"m"},"note":"text"}',
    },
  });
  const { plugins } = readCatalog(root);
  const [p] = plugins;
  assert.deepEqual(p.children.map((c) => c.id), ['p/mcp/delta', 'p/mcp/epsilon', 'p/mcp/gamma']);
  const gamma = p.children[2];
  assert.equal(gamma.description, 'dot');
  assert.ok(gamma.file.endsWith('.mcp.json'));
  assert.deepEqual(p.mcpFiles, { '.mcp.json': ['gamma', 'delta'], 'mcp.json': ['gamma', 'epsilon'] });
});

test('kinds declared in plugin.json are not selectable (no mcpFiles property)', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['s'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({
        name: 'p',
        commands: './cmds/',
        agents: ['./a.md'],
        mcpServers: { x: { command: 'c' } },
      }),
      'commands/c.md': 'c',
      'agents/a.md': 'a',
      'mcp.json': '{"mcpServers":{"y":{"command":"c"}}}',
    },
  });
  const { plugins } = readCatalog(root);
  assert.deepEqual(plugins[0].children.map((c) => c.id), ['p/skills/s']);
  assert.equal(plugins[0].mcpFiles, undefined);
  assert.deepEqual(plugins[0].customPaths, ['commands', 'agents', 'mcpServers']);
});

test('string and empty manifest overrides suppress nested default commands and agents', (t) => {
  const root = fixture(t);
  for (const [name, value] of [['string', './custom'], ['empty', []]]) {
    makePlugin(root, name, {
      extra: {
        '.cursor-plugin/plugin.json': JSON.stringify({ name, commands: value, agents: value }),
        'commands/build/run.markdown': 'command',
        'agents/tools/helper.md': 'agent',
        'custom/other.md': 'custom file',
      },
    });
  }
  for (const plugin of readCatalog(root).plugins) {
    assert.deepEqual(plugin.children, []);
    assert.deepEqual(plugin.customPaths, ['commands', 'agents']);
  }
});

test('command and agent instruction estimates count only the trimmed body of readable items', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      'commands/build/run.md': '---\ndescription: A long description\n---\n\n  Read me   \n',
      'commands/plain.txt': '  Hello\n',
      'commands/empty.md': '---\ndescription: D\n---\n   \n',
      'agents/tools/bad.md': '---\ndescription: two: colons\n---\nBody text\n',
      'agents/tools/no-description.md': '  Check it \n',
    },
  });
  const [plugin] = readCatalog(root).plugins;
  const byName = (name) => plugin.children.find((c) => c.name === name);
  assert.equal(byName('build/run').instructionChars, 7);
  assert.equal(byName('plain').instructionChars, 5);
  assert.equal(byName('empty').instructionChars, undefined);
  assert.equal(byName('tools/bad').instructionChars, undefined);
  assert.equal(byName('tools/bad').problems[0].severity, 'error');
  assert.equal(byName('tools/no-description').instructionChars, 8);
  assert.equal(byName('tools/no-description').problems[0].severity, 'warning');
});

test('customPaths lists the kinds plugin.json declares, only when there are some', (t) => {
  const root = fixture(t);
  makePlugin(root, 'declared', {
    extra: { '.cursor-plugin/plugin.json': JSON.stringify({ name: 'declared', commands: './cmds', skills: [] }) },
  });
  makePlugin(root, 'plain', { skills: ['s'] });
  const { plugins } = readCatalog(root);
  const byName = Object.fromEntries(plugins.map((p) => [p.name, p]));
  assert.deepEqual(byName.declared.customPaths, ['skills', 'commands']);
  assert.ok(!('customPaths' in byName.plain));
});

test('an invalid mcp.json is a warning', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { extra: { 'mcp.json': '{ nope' } });
  const { plugins, warnings } = readCatalog(root);
  assert.deepEqual(plugins[0].children, []);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].startsWith('p: mcp.json:'), warnings[0]);
});

test('mcpServerNames', () => {
  assert.deepEqual(mcpServerNames({}), []);
  assert.deepEqual(mcpServerNames({ mcpServers: {}, a: { command: 'x' } }), ['a']);
  assert.deepEqual(mcpServerNames([1]), []);
  assert.deepEqual(mcpServerNames({ mcpServers: { b: {} } }), ['b']);
  assert.deepEqual(mcpServerNames({ Owner: { url: 'u' }, k: { command: 'c' }, s: 'str' }), ['k']);
});

test('filterMcpJson', () => {
  assert.equal(
    filterMcpJson('{"$schema":"s","mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}', ['b']),
    '{\n  "$schema": "s",\n  "mcpServers": {\n    "a": {\n      "command": "x"\n    }\n  }\n}\n',
  );
  assert.deepEqual(JSON.parse(filterMcpJson('{"a":{"command":"x"},"b":{"url":"u"},"c":3}', ['a'])), {
    b: { url: 'u' },
    c: 3,
  });
  assert.equal(filterMcpJson('{ nope', ['a']), '{ nope');
  assert.deepEqual(JSON.parse(filterMcpJson('﻿{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}', ['a'])), {
    mcpServers: { b: { command: 'y' } },
  });
});

test('readCatalog returns the renamed record, keeping only usable entries', (t) => {
  const root = fixture(t);
  makePlugin(root, 'a', { skills: ['s'] });
  assert.deepEqual(readCatalog(root).renamed, {});
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({
      name: 'team',
      plugins: [{ name: 'a', source: './a' }],
      renamed: { old: 'a', 'a/skills/x': 'a/skills/s', same: 'same', empty: '', num: 3, '': 'x' },
    }),
  );
  const c = readCatalog(root);
  assert.deepEqual(c.renamed, { old: 'a', 'a/skills/x': 'a/skills/s' });
  assert.deepEqual(c.warnings, []);
  assert.deepEqual(c.plugins.map((p) => p.name), ['a']);
});

test('readCatalog reads renamed from a marketplace.json without plugins, and warns when it is not an object', (t) => {
  const root = fixture(t);
  makePlugin(root, 'a', {});
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ renamed: { old: 'a' } }));
  const c = readCatalog(root);
  assert.deepEqual(c.renamed, { old: 'a' });
  assert.equal(c.name, '');
  assert.deepEqual(c.plugins.map((p) => p.name), ['a']);
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ renamed: ['x'] }));
  const bad = readCatalog(root);
  assert.deepEqual(bad.renamed, {});
  assert.deepEqual(bad.warnings, ['marketplace.json: "renamed" is not an object']);
  assert.deepEqual(bad.plugins.map((p) => p.name), ['a']);
});

// ---- problems (lib/checks.js) ------------------------------------------------------------------------------------

test('a skill with broken YAML is listed with a problem', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { skills: ['ok'] });
  const file = writeFile(root, 'p/skills/bad/SKILL.md', '---\nname: bad\ndescription: Use when: x\n---\nBody\n');
  const { plugins } = readCatalog(root);
  const bad = plugins[0].children.find((c) => c.id === 'p/skills/bad');
  assert.ok(bad);
  assert.equal(bad.description, frontmatterField(fs.readFileSync(file, 'utf8'), 'description'));
  assert.equal(bad.problems.length, 1);
  assert.equal(bad.problems[0].severity, 'error');
  assert.equal(bad.problems[0].file, file);
  assert.equal(bad.problems[0].line, 3);
  assert.equal(plugins[0].children.find((c) => c.id === 'p/skills/ok').problems, undefined);
});

test('skills and rules carry their context cost, commands do not', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {});
  writeFile(root, 'p/rules/always.mdc', '---\nalwaysApply: true\n---\nabcd\n');
  writeFile(root, 'p/rules/ts.mdc', '---\nglobs: "*.ts"\n---\nx\n');
  writeFile(root, 'p/skills/s/SKILL.md', '---\nname: s\ndescription: Review code.\n---\nBody\n');
  writeFile(root, 'p/commands/c.md', '---\ndescription: A command\n---\nDo it\n');
  const { plugins } = readCatalog(root);
  const by = (id) => plugins[0].children.find((c) => c.id === id);
  assert.deepEqual(by('p/rules/always.mdc').context, { apply: 'always', chars: 4 });
  assert.deepEqual(by('p/rules/ts.mdc').context, { apply: 'globs', chars: 1, globs: ['*.ts'] });
  assert.deepEqual(by('p/skills/s').context, { apply: 'description', chars: 12 });
  assert.ok(by('p/commands/c.md'));
  assert.equal(Object.prototype.hasOwnProperty.call(by('p/commands/c.md'), 'context'), false);
});

test('skills (and rules) of one plugin with the same name: the later ones get a problem', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {});
  const skill = (name) => (name ? `---\nname: ${name}\ndescription: d\n---\nb\n` : '---\ndescription: d\n---\nb\n');
  writeFile(root, 'p/skills/a-first/SKILL.md', skill('dup'));
  writeFile(root, 'p/skills/b-second/SKILL.md', skill('Dup'));
  writeFile(root, 'p/skills/dup/SKILL.md', skill(''));
  const { plugins } = readCatalog(root);
  const by = (id) => plugins[0].children.find((c) => c.id === id);
  const errors = (id) => (by(id).problems || []).filter((p) => p.severity === 'error');
  assert.deepEqual(errors('p/skills/a-first'), []);
  assert.deepEqual(errors('p/skills/b-second').map((p) => [p.line, p.message]), [
    [1, 'Same name as a-first ("dup"), so Cursor loads only one of them'],
  ]);
  assert.deepEqual(by('p/skills/dup').problems.map((p) => p.message), [
    'Same name as a-first ("dup"), so Cursor loads only one of them',
  ]);

  const rules = fixture(t);
  makePlugin(rules, 'p', { rules: ['a.md', 'a.mdc', 'b.mdc'] });
  const r = readCatalog(rules).plugins[0].children;
  assert.equal(r.find((c) => c.id === 'p/rules/a.md').problems, undefined);
  assert.deepEqual(r.find((c) => c.id === 'p/rules/a.mdc').problems.map((p) => p.message), [
    'Same name as a.md ("a"), so Cursor loads only one of them',
  ]);
  assert.equal(r.find((c) => c.id === 'p/rules/b.mdc').problems, undefined);
  // skills and rules are compared within their own kind
  const mixed = fixture(t);
  makePlugin(mixed, 'p', { skills: ['x'], rules: ['x.mdc'] });
  assert.ok(readCatalog(mixed).plugins[0].children.every((c) => !c.problems));
});

test('a skill whose name differs from its folder has a warning that no push asks about', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {});
  const skill = (head) => `---\n${head}description: d\n---\nb\n`;
  writeFile(root, 'p/skills/quick-review/SKILL.md', skill('# a note\nname: "Quick review" # shown\n'));
  writeFile(root, 'p/skills/Cased/SKILL.md', skill('name: cased\n'));
  writeFile(root, 'p/skills/same/SKILL.md', skill('name: " same "\n'));
  writeFile(root, 'p/skills/none/SKILL.md', skill(''));
  writeFile(root, 'p/skills/blank/SKILL.md', skill('name: "  "\n'));
  writeFile(root, 'p/skills/broken/SKILL.md', '---\nname: Other\ndescription: a: b\n---\nb\n');
  const declared = (dir, skills) => {
    writeFile(root, `${dir}/.cursor-plugin/plugin.json`, JSON.stringify({ name: dir, skills }));
    writeFile(root, `${dir}/SKILL.md`, skill('name: Root name\n'));
  };
  declared('single', ['.']); // its folder is the plugin's
  writeFile(root, 'p/rules/r.mdc', '---\nname: other\nalwaysApply: true\n---\nb\n');
  const catalog = readCatalog(root, { view: 'all' });
  const found = catalog.plugins.flatMap((p) => p.children).flatMap((c) => (c.problems || []).map((p) => [c.id, p]));
  const names = found.filter(([, p]) => p.message.includes('same name'));
  assert.deepEqual(names.map(([id, p]) => [id, p.line, p.severity, p.message]).sort(), [
    ['p/skills/Cased', 2, 'warning', 'The skill\'s name is "cased" and its folder "Cased". Cursor expects the same name.'],
    ['p/skills/quick-review', 3, 'warning', 'The skill\'s name is "Quick review" and its folder "quick-review". Cursor expects the same name.'],
  ]);
  const asked = (changed, text) => pushProblems({ catalog, repoDir: root, changed, readFile: () => text }).map((p) => p.message);
  const file = 'p/skills/quick-review/SKILL.md';
  assert.deepEqual(asked([file], 'b').filter((m) => !m.startsWith('Frontmatter')), [], 'only the broken one is asked about');
  assert.ok(asked([file], '<<<<<<< HEAD\n=======\n>>>>>>> x\n').some((m) => m.startsWith('Conflict markers')), 'the file is still checked');
});

test('an mcp.json with comments and a trailing comma gives its servers, no warning and no problem', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: { 'mcp.json': '{\n  // servers\n  "mcpServers": {\n    "a": {"command": "x"}, /* c */\n  },\n}\n' },
  });
  const { plugins, warnings, problems } = readCatalog(root);
  assert.deepEqual(plugins[0].children.map((c) => `${c.kind}:${c.name}`), ['mcp:a']);
  assert.deepEqual(warnings, []);
  assert.deepEqual(problems, []);
  assert.equal(plugins[0].problems, undefined);
});

test('an mcp.json that does not parse is a warning and a problem of the plugin', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { extra: { 'mcp.json': "{'a': 1}" } });
  const { plugins, warnings } = readCatalog(root);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].startsWith('p: mcp.json:'));
  assert.equal(plugins[0].problems.length, 1);
  assert.ok(plugins[0].problems[0].message.startsWith('mcp.json is not valid JSON, so Cursor may not load its MCP servers: '));
  assert.equal(plugins[0].problems[0].file, path.join(root, 'p', 'mcp.json'));
});

test('a plugin.json that starts with a BOM is a problem, and is still read', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { manifest: false });
  writeFile(root, 'p/.cursor-plugin/plugin.json', '﻿' + JSON.stringify({ name: 'p', displayName: 'Pretty' }));
  const { plugins, warnings } = readCatalog(root);
  assert.equal(plugins[0].displayName, 'Pretty');
  assert.deepEqual(warnings, []);
  assert.equal(plugins[0].problems.length, 1);
  assert.equal(
    plugins[0].problems[0].message,
    'plugin.json starts with a byte order mark (BOM), so Cursor ignores it (its name, display name and declared folders): save it as UTF-8 without BOM',
  );
  assert.equal(plugins[0].problems[0].line, 1);
});

test('a marketplace.json that does not parse is a repository problem, the plugins are found by folder', (t) => {
  const root = fixture(t);
  makePlugin(root, 'a', {});
  const file = writeFile(root, '.cursor-plugin/marketplace.json', '{\n  "name": "t",\n  "plugins": [],\n}\n');
  const c = readCatalog(root);
  assert.equal(c.problems.length, 1);
  assert.equal(c.problems[0].file, file);
  assert.ok(c.problems[0].line >= 1);
  assert.ok(c.problems[0].message.startsWith('marketplace.json is not valid JSON, so Cursor ignores it (the plugin list and the repository name): '));
  assert.equal(c.warnings.length, 1);
  assert.ok(c.warnings[0].startsWith('marketplace.json: '));
  assert.deepEqual(c.plugins.map((p) => p.name), ['a']);
});

test('the warnings that are not about a loaded plugin are repository problems too', (t) => {
  const root = fixture(t);
  makePlugin(root, 'a', {});
  const file = writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({ plugins: [{ name: 'a', source: './a' }, { name: 'x', source: './missing' }, { name: 'y' }], renamed: 3 }),
  );
  const c = readCatalog(root);
  assert.deepEqual(c.problems.map((p) => [p.file, p.line, p.severity, p.message]).sort(), [
    [file, 0, 'error', 'plugin "x": folder not found: missing'],
    [file, 0, 'error', 'plugin "y": unsupported source (only folders of this repository)'],
    [file, 0, 'warning', 'marketplace.json: "renamed" is not an object'],
  ].sort());
  const notArray = fixture(t);
  const f2 = writeFile(notArray, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: 3 }));
  assert.deepEqual(readCatalog(notArray).problems, [
    { file: f2, line: 0, severity: 'error', message: 'marketplace.json: "plugins" is not an array' },
  ]);
  const gone = readCatalog(path.join(root, 'nowhere'));
  assert.equal(gone.problems.length, 1);
  assert.equal(gone.problems[0].file, '');
  assert.ok(gone.problems[0].message.startsWith('repository folder not found'));
  const dup = fixture(t);
  makePlugin(dup, 'one', { name: 'same' });
  makePlugin(dup, 'two', { name: 'same' });
  const d = readCatalog(dup);
  assert.deepEqual(d.problems.map((p) => [p.file, p.message]), [
    [path.join(dup, 'two', '.cursor-plugin', 'plugin.json'), 'duplicate plugin name "same" (two): skipped'],
  ]);
});

test('the fixture repository has no problem', () => {
  const c = readCatalog(path.join(__dirname, 'fixtures', 'team-repo'));
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.warnings, []);
  assert.ok(c.plugins.length > 0);
  for (const p of c.plugins) {
    assert.equal(p.problems, undefined, p.name);
    for (const child of p.children) {
      assert.equal(child.problems, undefined, child.id);
    }
  }
});

test('filterMcpJson reads comments and trailing commas', () => {
  const text = '{\n  // c\n  "mcpServers": {"a": {"command": "x"}, "b": {"command": "y"},},\n}';
  assert.deepEqual(JSON.parse(filterMcpJson(text, ['a'])), { mcpServers: { b: { command: 'y' } } });
});

function linkDir(target, link) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

test('default action folders and nested links discover distinct in-plugin paths and skip loops and external paths', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { extra: { '..support/nested/run.txt': 'run', 'agents/team/assist.md': 'assist' } });
  writeFile(root, 'shared/outside.md', 'outside');
  const dir = path.join(root, 'p');
  const support = path.join(dir, '..support');
  linkDir(support, path.join(dir, 'commands'));
  linkDir(path.join(support, 'nested'), path.join(support, 'alias'));
  linkDir(path.join(root, 'shared'), path.join(dir, 'agents', 'outside'));
  const loop = path.join(support, 'nested', 'loop');
  linkDir(support, loop);
  try {
    const ids = () => readCatalog(root).plugins[0].children.map((c) => c.id);
    const expected = ['p/commands/alias/run.txt', 'p/commands/nested/run.txt', 'p/agents/team/assist.md'];
    assert.deepEqual(ids(), expected);
    try {
      fs.symlinkSync(path.join(dir, 'agents', 'team', 'assist.md'), path.join(dir, 'agents', 'team', 'alias.md'), 'file');
      fs.symlinkSync(path.join(root, 'shared', 'outside.md'), path.join(dir, 'agents', 'team', 'outside.md'), 'file');
    } catch (err) {
      if (err.code !== 'EPERM') {
        throw err;
      }
      t.diagnostic('file symlinks need privileges');
      return;
    }
    expected.splice(2, 0, 'p/agents/team/alias.md');
    assert.deepEqual(ids(), expected);
  } finally {
    fs.unlinkSync(loop);
  }
});

test('declared skills string reads direct subfolders and replaces default skills/', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['d'],
    rules: ['r.mdc'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: './custom' }),
      'custom/a/SKILL.md': '# a\n',
      'custom/b/SKILL.md': '# b\n',
      'custom/deep/x/SKILL.md': '# x\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/skills/custom/a', 'p/skills/custom/b', 'p/rules/r.mdc'],
  );
  assert.deepEqual(
    p.children.slice(0, 2).map((c) => c.name),
    ['a', 'b'],
  );
});

test('declared skills array reads a skill folder or its direct subfolders', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./one', './c'] }),
      'one/SKILL.md': '# one\n',
      'one/child/SKILL.md': '# child\n',
      'c/x/SKILL.md': '# x\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/skills/one', 'p/skills/c/x'],
  );
});

test('declared empty skills array ignores default skills/ and keeps rules/', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['d'],
    rules: ['r.mdc'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: [] }),
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/rules/r.mdc'],
  );
  assert.deepEqual(p.customPaths, ['skills']);
});

test('declared empty string skills scans direct subfolders of the plugin root', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['d'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: '' }),
      'sub/SKILL.md': '# sub\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/skills/sub'],
  );
});

test('declared root SKILL.md follows Cursor naming rules and carries no files', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['.'] }),
      'SKILL.md': '# root\n',
      'scripts/run.sh': '#!/bin/sh\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.equal(p.children.length, 1);
  assert.equal(p.children[0].id, 'p/skills/SKILL.md');
  assert.equal(p.children[0].name, '.');
  assert.equal(p.children[0].root, true);
  assert.equal(p.children[0].files, undefined);
  assert.deepEqual(
    p.scripts.map((s) => s.name),
    ['run.sh'],
  );

  writeFile(root, 'p/.cursor-plugin/plugin.json', JSON.stringify({ name: 'p', skills: ['./SKILL.md'] }));
  assert.deepEqual(readCatalog(root).plugins[0].children, []);

  writeFile(root, 'p/SKILL.md', '---\nname: Root helper\n---\n# root\n');
  const named = readCatalog(root).plugins[0].children;
  assert.equal(named.length, 1);
  assert.equal(named[0].id, 'p/skills/SKILL.md');
  assert.equal(named[0].name, 'Root helper');
});

test('declared rules string walks recursively with case-sensitive extensions', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', rules: './r' }),
      'r/a.mdc': '# a\n',
      'r/c.markdown': '# c\n',
      'r/d.txt': '# d\n',
      'r/E.MDC': '# E\n',
      'r/sub/b.md': '# b\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/rules/r/a.mdc', 'p/rules/r/c.markdown', 'p/rules/r/sub/b.md'],
  );
  assert.deepEqual(
    p.children.map((c) => c.name),
    ['a', 'c', 'b'],
  );
});

test('declared rules array reads files of any extension and skips folders', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', rules: ['./r/a.mdc', './r/d.txt', './r'] }),
      'r/a.mdc': '# a\n',
      'r/c.markdown': '# c\n',
      'r/d.txt': '# d\n',
      'r/E.MDC': '# E\n',
      'r/sub/b.md': '# b\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/rules/r/a.mdc', 'p/rules/r/d.txt'],
  );
  assert.equal(p.children[1].name, 'd');
});

test('declared rules "." flags duplicate rule names with plugin-relative path', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', rules: '.' }),
      'style.mdc': '# root style\n',
      'rules/style.mdc': '# nested style\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/rules/rules/style.mdc', 'p/rules/style.mdc'],
  );
  assert.equal(p.children[0].problems, undefined);
  assert.deepEqual(
    p.children[1].problems.map((pr) => pr.message),
    ['Same name as rules/style.mdc ("style"), so Cursor loads only one of them'],
  );
});

test('declared outside paths are refused with errors and warnings while valid siblings load', (t) => {
  const root = fixture(t);
  const bad = ['../x', '/abs', 'C:\\abs', 'https://h/x', './has..dots'];
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: [...bad, './ok'] }),
      'ok/s/SKILL.md': '# s\n',
      'has..dots/t/SKILL.md': '# t\n',
    },
  });
  const cat = readCatalog(root);
  const p = cat.plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/skills/ok/s'],
  );
  const manifestFile = path.join(root, 'p', '.cursor-plugin', 'plugin.json');
  assert.equal(p.problems.length, 5);
  for (let i = 0; i < bad.length; i++) {
    assert.deepEqual(p.problems[i], {
      file: manifestFile,
      line: 0,
      severity: 'error',
      message: `skills path "${bad[i]}" is outside the plugin folder, so Cursor skips it`,
    });
    assert.ok(cat.warnings.includes(`p: plugin.json: skills path "${bad[i]}" is outside the plugin folder, so Cursor skips it`));
  }
});

test('declared links: outside target is refused, outside child skipped, inside target followed, loop terminates', (t) => {
  const root = fixture(t);
  const outside = path.join(root, 'outside');
  writeFile(outside, 's/SKILL.md', '# out\n');
  writeFile(outside, 'SKILL.md', '# out-skill\n');

  const r1 = path.join(root, 'r1');
  makePlugin(r1, 'p', {
    extra: { '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: './linked' }) },
  });
  linkDir(outside, path.join(r1, 'p', 'linked'));
  const c1 = readCatalog(r1);
  assert.deepEqual(c1.plugins[0].children, []);
  assert.deepEqual(
    c1.plugins[0].problems.map((pr) => pr.message),
    ['skills path "./linked" is outside the plugin folder, so Cursor skips it'],
  );

  const r2 = path.join(root, 'r2');
  makePlugin(r2, 'p', {
    extra: { '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: './custom' }) },
  });
  linkDir(outside, path.join(r2, 'p', 'custom', 'out'));
  const c2 = readCatalog(r2);
  assert.deepEqual(c2.plugins[0].children, []);
  assert.equal(c2.plugins[0].problems, undefined);

  const r3 = path.join(root, 'r3');
  makePlugin(r3, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: './in' }),
      'real/s/SKILL.md': '# in\n',
    },
  });
  linkDir(path.join(r3, 'p', 'real'), path.join(r3, 'p', 'in'));
  assert.deepEqual(
    readCatalog(r3).plugins[0].children.map((c) => c.id),
    ['p/skills/in/s'],
  );

  const r4 = path.join(root, 'r4');
  makePlugin(r4, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', rules: './r' }),
      'r/a.mdc': '# a\n',
    },
  });
  linkDir(path.join(r4, 'p', 'r'), path.join(r4, 'p', 'r', 'loop'));
  assert.deepEqual(
    readCatalog(r4).plugins[0].children.map((c) => c.id),
    ['p/rules/r/a.mdc'],
  );
});

test('overlapping declared entries list the same file once without a problem', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./a', './a/s1'] }),
      'a/s1/SKILL.md': '---\ndescription: s1\n---\n# s1\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/skills/a/s1'],
  );
  assert.equal(p.problems, undefined);
  assert.equal(p.children[0].problems, undefined);
});

test('declared skills with the same name in two folders flag the second with the plugin-relative path', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./a', './b'] }),
      'a/dup/SKILL.md': '---\ndescription: a\n---\n# a\n',
      'b/dup/SKILL.md': '---\ndescription: b\n---\n# b\n',
    },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.children.map((c) => c.id),
    ['p/skills/a/dup', 'p/skills/b/dup'],
  );
  assert.equal(p.children[0].problems, undefined);
  assert.deepEqual(
    p.children[1].problems.map((pr) => pr.message),
    ['Same name as a/dup ("dup"), so Cursor loads only one of them'],
  );
});

test('declared paths follow Cursor manifest choice (BOM, fallback to .claude-plugin, invalid type)', (t) => {
  const r1 = fixture(t);
  makePlugin(r1, 'p', {
    skills: ['d'],
    extra: {
      '.cursor-plugin/plugin.json': `\uFEFF${JSON.stringify({ name: 'p', skills: './c' })}`,
      'c/x/SKILL.md': '# x\n',
    },
  });
  const p1 = readCatalog(r1).plugins[0];
  assert.deepEqual(
    p1.children.map((c) => c.id),
    ['p/skills/d'],
  );
  assert.equal(p1.customPaths, undefined);

  const r2 = fixture(t);
  makePlugin(r2, 'p', {
    skills: ['d'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p' }),
      '.claude-plugin/plugin.json': JSON.stringify({ name: 'p', skills: './c' }),
      'c/x/SKILL.md': '# x\n',
    },
  });
  const p2 = readCatalog(r2).plugins[0];
  assert.deepEqual(
    p2.children.map((c) => c.id),
    ['p/skills/c/x'],
  );
  assert.ok(p2.customPaths.includes('skills'));

  const r3 = fixture(t);
  makePlugin(r3, 'p', {
    skills: ['d'],
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: 3 }),
      'c/x/SKILL.md': '# x\n',
    },
  });
  assert.deepEqual(
    readCatalog(r3).plugins[0].children.map((c) => c.id),
    ['p/skills/d'],
  );
});

test('a declared rule carries context cost metadata', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', rules: ['./x/always.mdc'] }),
      'x/always.mdc': '---\nalwaysApply: true\n---\nFollow this rule.\n',
    },
  });
  const child = readCatalog(root).plugins[0].children[0];
  assert.equal(child.id, 'p/rules/x/always.mdc');
  assert.equal(child.context.apply, 'always');
  assert.ok(child.context.chars > 0);
});

test('readPlugin with includeDeclared reads .claude-plugin, root plugin.json, and manifestless folders', (t) => {
  const root = fixture(t);
  const claudeDir = path.join(root, 'claude-p');
  writeFile(
    claudeDir,
    '.claude-plugin/plugin.json',
    JSON.stringify({ name: 'claude-one', displayName: 'Claude One', version: '2.0.0', description: 'From Claude' }),
  );
  const p1 = readPlugin(claudeDir, { includeDeclared: true });
  assert.equal(p1.name, 'claude-one');
  assert.equal(p1.displayName, 'Claude One');
  assert.equal(p1.version, '2.0.0');
  assert.equal(p1.description, 'From Claude');

  const rootManifestDir = path.join(root, 'root-p');
  writeFile(rootManifestDir, 'plugin.json', JSON.stringify({ name: 'root-one', version: '0.5.0' }));
  const p2 = readPlugin(rootManifestDir, { includeDeclared: true });
  assert.equal(p2.name, 'root-one');
  assert.equal(p2.displayName, 'root-one');
  assert.equal(p2.version, '0.5.0');

  const bareDir = path.join(root, 'bare-dir');
  writeFile(bareDir, 'skills/s/SKILL.md', '# s\n');
  const p3 = readPlugin(bareDir, { fallbackName: 'fallback-name', includeDeclared: true });
  assert.equal(p3.name, 'fallback-name');
  assert.equal(p3.displayName, 'fallback-name');
  const p4 = readPlugin(bareDir, { includeDeclared: true });
  assert.equal(p4.name, 'bare-dir');
});

test('readPlugin with includeDeclared reads declared commands and agents (string vs array, outside rejected)', (t) => {
  const root = fixture(t);
  writeFile(root, 'outside.md', '# outside\n');
  const pStr = path.join(root, 'p-str');
  writeFile(
    pStr,
    '.cursor-plugin/plugin.json',
    JSON.stringify({ name: 'p-str', commands: './cmds', agents: './ags' }),
  );
  writeFile(pStr, 'cmds/run.md', 'Run.\n');
  writeFile(pStr, 'cmds/sub/deep.txt', 'Deep.\n');
  writeFile(pStr, 'ags/helper.md', '---\nname: Helper\n---\nHelp.\n');
  writeFile(pStr, 'ags/sub/nested.markdown', '---\nname: Nested\n---\nNest.\n');
  writeFile(pStr, 'commands/ignored.md', 'Ignored.\n');
  const rStr = readPlugin(pStr, { includeDeclared: true });
  assert.deepEqual(
    rStr.children.map((c) => [c.kind, c.name]),
    [
      ['command', 'run'],
      ['command', 'sub/deep'],
      ['agent', 'helper'],
      ['agent', 'sub/nested'],
    ],
  );

  const pArr = path.join(root, 'p-arr');
  writeFile(
    pArr,
    '.cursor-plugin/plugin.json',
    JSON.stringify({
      name: 'p-arr',
      commands: ['./cmds/one.md', './cmds', '../outside.md'],
      agents: ['./ags/a.md', './ags'],
    }),
  );
  writeFile(pArr, 'cmds/one.md', 'One.\n');
  writeFile(pArr, 'cmds/two.md', 'Two.\n');
  writeFile(pArr, 'ags/a.md', '---\nname: A\n---\nBody.\n');
  writeFile(pArr, 'ags/b.md', '---\nname: B\n---\nBody.\n');
  const rArr = readPlugin(pArr, { includeDeclared: true });
  assert.deepEqual(
    rArr.children.map((c) => [c.kind, c.name]),
    [
      ['command', 'cmds/one'],
      ['agent', 'ags/a'],
    ],
  );
});

test('readPlugin with includeDeclared merges declared mcpServers over fallback and records mcpErrors', (t) => {
  const root = fixture(t);
  const dir = path.join(root, 'p-mcp');
  const manifestFile = writeFile(
    dir,
    '.cursor-plugin/plugin.json',
    JSON.stringify({
      name: 'p-mcp',
      mcpServers: [
        './extra.mcp.json',
        './broken.mcp.json',
        { mcpServers: { shared: { command: 'inline-cmd' }, inlineOnly: { url: 'https://example.test' } } },
      ],
    }),
  );
  writeFile(dir, '.mcp.json', JSON.stringify({ mcpServers: { base: { command: 'base-cmd' }, shared: { command: 'fallback-cmd' } } }));
  writeFile(dir, 'extra.mcp.json', JSON.stringify({ mcpServers: { extra: { command: 'extra-cmd' }, shared: { command: 'file-cmd' } } }));
  const brokenFile = writeFile(dir, 'broken.mcp.json', '{ "mcpServers": { "bad": "BROKEN_SENTINEL" ');
  const plugin = readPlugin(dir, { includeDeclared: true });
  const mcps = plugin.children.filter((c) => c.kind === 'mcp');
  assert.deepEqual(
    mcps.map((c) => [c.name, c.description, c.file]),
    [
      ['base', 'base-cmd', path.join(dir, '.mcp.json')],
      ['extra', 'extra-cmd', path.join(dir, 'extra.mcp.json')],
      ['inlineOnly', 'https://example.test', manifestFile],
      ['shared', 'inline-cmd', manifestFile],
    ],
  );
  assert.deepEqual(plugin.mcpErrors, [{ file: brokenFile, kind: 'invalid' }]);
  assert.ok(!JSON.stringify(plugin.mcpErrors).includes('BROKEN_SENTINEL'));

  // Standalone string mcpServers overrides fallback mcp.json, and read failure records kind: 'read'
  const strDir = path.join(root, 'p-mcp-str');
  writeFile(strDir, '.cursor-plugin/plugin.json', JSON.stringify({ name: 'p-mcp-str', mcpServers: './custom.mcp.json' }));
  const plainMcp = writeFile(strDir, 'mcp.json', JSON.stringify({ mcpServers: { shared: { command: 'plain' }, onlyPlain: { command: 'p' } } }));
  const customMcp = writeFile(strDir, 'custom.mcp.json', JSON.stringify({ mcpServers: { shared: { command: 'custom' } } }));
  const strPlugin = readPlugin(strDir, { includeDeclared: true });
  assert.deepEqual(
    strPlugin.children.filter((c) => c.kind === 'mcp').map((c) => [c.name, c.description, c.file]),
    [
      ['onlyPlain', 'p', plainMcp],
      ['shared', 'custom', customMcp],
    ],
  );
  const origRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === customMcp) {
      throw new Error('READ_SECRET_SENTINEL');
    }
    return origRead(file, ...args);
  });
  const readErrPlugin = readPlugin(strDir, { includeDeclared: true });
  assert.deepEqual(readErrPlugin.mcpErrors, [{ file: customMcp, kind: 'read' }]);
  assert.ok(!JSON.stringify(readErrPlugin.mcpErrors).includes('READ_SECRET_SENTINEL'));
});

test('readPlugin with includeDeclared discovers root SKILL.md and recursive rules while readCatalog keeps defaults', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['normal'],
    rules: ['top.mdc'],
    extra: {
      'SKILL.md': '---\nname: root-skill\n---\n# root\n',
      'rules/sub/deep.markdown': '---\ndescription: deep\n---\n# deep\n',
    },
  });
  const catPlugin = readCatalog(root).plugins[0];
  assert.deepEqual(
    catPlugin.children.map((c) => c.id),
    ['p/skills/normal', 'p/rules/top.mdc'],
  );

  const extPlugin = readPlugin(path.join(root, 'p'), { includeDeclared: true });
  assert.deepEqual(
    extPlugin.children.map((c) => c.id),
    ['p/skills/normal', 'p/skills/SKILL.md', 'p/rules/rules/sub/deep.markdown', 'p/rules/rules/top.mdc'],
  );
});

test('readPlugin respects budget and skips scripts walks when includeDeclared is true', (t) => {
  const root = fixture(t);
  const dir = path.join(root, 'p-budget');
  writeFile(dir, 'rules/a/b/c/r.mdc', '# r\n');
  const budget = { left: 2, exhausted: false };
  const plugin = readPlugin(dir, { includeDeclared: true, budget });
  assert.equal(budget.exhausted, true);
  assert.equal(plugin.children.length, 0);

  const scriptDir = path.join(root, 'p-scripts');
  writeFile(scriptDir, 'skills/s/SKILL.md', '---\ndescription: s\n---\n# s\n');
  writeFile(scriptDir, 'skills/s/scripts/node_modules/a/b/c/index.js', 'module.exports = 1;\n');
  writeFile(scriptDir, 'skills/s/notes.md', '# notes\n');
  writeFile(scriptDir, 'scripts/node_modules/x/y/z/run.js', 'module.exports = 2;\n');
  const scriptBudget = { left: 10, exhausted: false };
  const sp = readPlugin(scriptDir, { includeDeclared: true, budget: scriptBudget });
  assert.equal(scriptBudget.exhausted, false);
  assert.deepEqual(sp.scripts, []);
  assert.equal(sp.moreScripts, false);
  assert.equal(sp.children[0].files, undefined);
});

test('a skill lists the other files of its folder, nested, folders first, without hidden or cache entries', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['a', 'b'],
    extra: {
      'skills/a/forms.md': 'forms',
      'skills/a/references/api.md': 'api',
      'skills/a/references/deep/x.txt': 'x',
      'skills/a/scripts/run.sh': '#!/bin/sh\n',
      'skills/a/.hidden': 'h',
      'skills/a/.cache/c.txt': 'c',
      'skills/a/node_modules/m/index.js': 'm',
      'skills/a/references/__pycache__/c.pyc': 'c',
      'skills/a/references/.DS_Store': 'd',
    },
  });
  const [a, b] = readCatalog(root).plugins[0].children;
  const names = ['references/deep/x.txt', 'references/api.md', 'scripts/run.sh', 'forms.md'];
  assert.deepEqual(
    a.files.map((f) => f.name),
    names,
  );
  assert.deepEqual(
    a.files.map((f) => f.file),
    names.map((n) => path.join(root, 'p/skills/a', ...n.split('/'))),
  );
  assert.equal(a.moreFiles, undefined);
  assert.equal(a.scripts, undefined);
  assert.equal(b.files, undefined);
});

test('a skill lists at most 500 files and says when there are more', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { skills: ['a'] });
  for (let i = 0; i < 500; i++) {
    writeFile(root, `p/skills/a/refs/f${String(i).padStart(3, '0')}.md`, 'x');
  }
  const [full] = readCatalog(root).plugins[0].children;
  assert.equal(full.files.length, 500);
  assert.equal(full.moreFiles, undefined);

  writeFile(root, 'p/skills/a/refs/f500.md', 'x');
  const [capped] = readCatalog(root).plugins[0].children;
  assert.equal(capped.files.length, 500);
  assert.equal(capped.files[499].name, 'refs/f499.md');
  assert.equal(capped.moreFiles, true);
});

test('skill files follow links that stay inside the plugin and stop link cycles', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', { skills: ['a'], extra: { 'skills/a/notes.md': 'n', 'shared/x.md': 'x' } });
  writeFile(root, 'outside/y.md', 'y');
  try {
    fs.symlinkSync(path.join(root, 'p/shared'), path.join(root, 'p/skills/a/shared'), 'junction');
    fs.symlinkSync(path.join(root, 'outside'), path.join(root, 'p/skills/a/out'), 'junction');
    fs.symlinkSync(path.join(root, 'p/skills/a'), path.join(root, 'p/skills/a/loop'), 'junction');
  } catch (err) {
    if (err.code !== 'EPERM' && err.code !== 'ENOSYS') {
      throw err;
    }
    t.skip(`symlinks unavailable: ${err.code}`);
    return;
  }
  const [a] = readCatalog(root).plugins[0].children;
  assert.deepEqual(
    a.files.map((f) => f.name),
    ['shared/x.md', 'notes.md'],
  );
});

test('a nested declared skill is left out of its parent skill\'s files', (t) => {
  const root = fixture(t);
  const skill = (name) => `---\nname: ${name}\ndescription: Skill ${name}.\n---\nbody\n`;
  makePlugin(root, 'p', {
    manifest: false,
    extra: {
      '.cursor-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./x', './x/sub'] }),
      'x/SKILL.md': skill('x'),
      'x/notes.md': 'notes',
      'x/sub/SKILL.md': skill('sub'),
      'x/sub/deep.md': 'deep',
    },
  });
  const children = readCatalog(root).plugins[0].children;
  const byId = (id) => children.find((c) => c.id === id);
  assert.deepEqual(
    byId('p/skills/x').files.map((f) => f.name),
    ['notes.md'],
  );
  assert.deepEqual(
    byId('p/skills/x/sub').files.map((f) => f.name),
    ['deep.md'],
  );
});

test('a plugin lists its scripts folder nested without hidden files', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['a'],
    extra: { 'scripts/a.py': 'a', 'scripts/tools/helper': 'h', 'scripts/.env': 'secret' },
  });
  const p = readCatalog(root).plugins[0];
  assert.deepEqual(
    p.scripts.map((s) => s.name),
    ['tools/helper', 'a.py'],
  );
  assert.equal(p.moreScripts, undefined);
});

test('listPluginNames matches readCatalog across marketplace, fallback, non-array, and missing repos', (t) => {
  assert.deepEqual(listPluginNames(''), []);
  assert.deepEqual(listPluginNames(path.join(fixture(t), 'missing')), []);

  // Marketplace with pluginRoot, string & { path } sources, manifest name override, basename fallback, dedup, bad sources
  const r1 = fixture(t);
  writeFile(
    r1,
    '.cursor-plugin/marketplace.json',
    JSON.stringify({
      name: 'acme',
      metadata: { pluginRoot: 'plugins' },
      plugins: [
        { name: 'entry-one', source: './one' },
        { name: 'entry-two', source: { path: './two' } },
        { source: './three' },
        { name: 'dup', source: './one' },
        { name: 'missing', source: './nope' },
        { name: 'outside', source: '../../escape' },
        { name: 'bad-source', source: { url: 'https://example.com/p.git' } },
      ],
    }),
  );
  makePlugin(path.join(r1, 'plugins'), 'one', { name: 'manifest-one', skills: ['s'] });
  makePlugin(path.join(r1, 'plugins'), 'two', { name: '', skills: ['s'] });
  writeFile(r1, 'plugins/two/.cursor-plugin/plugin.json', JSON.stringify({}));
  writeFile(r1, 'plugins/three/skills/s/SKILL.md', '---\ndescription: s\n---\nBody\n');
  assert.deepEqual(
    listPluginNames(r1),
    readCatalog(r1).plugins.map((p) => p.name),
  );
  assert.deepEqual(listPluginNames(r1), ['manifest-one', 'entry-two', 'three']);

  // Unlisted / implicit plugins: no marketplace.json, marketplace.json without plugins, invalid marketplace.json
  for (const marketContent of [null, JSON.stringify({ name: 'only-name' }), '{ invalid json']) {
    const r = fixture(t);
    if (marketContent !== null) {
      writeFile(r, '.cursor-plugin/marketplace.json', marketContent);
    }
    makePlugin(r, 'alpha', { name: 'custom-alpha', skills: ['s'] });
    makePlugin(r, 'beta', { skills: ['s'] });
    assert.deepEqual(
      listPluginNames(r),
      readCatalog(r).plugins.map((p) => p.name),
    );
  }

  // marketplace.json with non-array plugins -> []
  const rBad = fixture(t);
  writeFile(rBad, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'bad', plugins: {} }));
  makePlugin(rBad, 'ignored', { skills: ['s'] });
  assert.deepEqual(listPluginNames(rBad), []);
  assert.deepEqual(readCatalog(rBad).plugins, []);
});

test('listPluginNames does not read item files and readPlugin reads each item file at most once', (t) => {
  const root = fixture(t);
  makePlugin(root, 'p', {
    skills: ['s1'],
    rules: ['r1.mdc'],
    commands: ['c1.md'],
    agents: ['a1.md'],
    mcp: { lint: { command: 'node' } },
    extra: {
      'SKILL.md': '---\nname: root-skill\ndescription: Root\n---\nBody\n',
    },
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

  assert.deepEqual(listPluginNames(root), ['p']);
  assert.equal(
    readPaths.some((p) => /SKILL\.md|r1\.mdc|c1\.md|a1\.md|mcp\.json/.test(p)),
    false,
  );

  readPaths.length = 0;
  const plugin = readPlugin(path.join(root, 'p'), { includeDeclared: true });
  const counts = new Map();
  for (const p of readPaths) {
    counts.set(p, (counts.get(p) || 0) + 1);
  }
  for (const child of plugin.children) {
    if (child.kind === 'mcp' || child.kind === 'hooks') {
      continue;
    }
    assert.equal(counts.get(child.file), 1, `expected single read for ${child.file}`);
    assert.ok(child.meta && typeof child.meta === 'object');
    assert.equal('text' in child, false);
    assert.equal('lines' in child.meta, false);
  }
});

test('readPlugin with includeDeclared marks duplicate frontmatter names in default rules/', (t) => {
  const dir = fixture(t);
  writeFile(dir, 'rules/a.mdc', '---\nname: shared-rule\ndescription: First\n---\nA\n');
  writeFile(dir, 'rules/sub/b.mdc', '---\nname: shared-rule\ndescription: Second\n---\nB\n');
  const plugin = readPlugin(dir, { includeDeclared: true });
  const second = plugin.children.find((c) => c.id.endsWith('/rules/rules/sub/b.mdc'));
  assert.ok(second && second.problems && second.problems.some((p) => /Same name as/.test(p.message)));
});

test('readCatalog reads the presets of marketplace.json and warns about what they get wrong', (t) => {
  const root = fixture(t);
  fs.cpSync(FIXTURE, root, { recursive: true });
  const marketplace = path.join(root, '.cursor-plugin', 'marketplace.json');
  const market = JSON.parse(fs.readFileSync(marketplace, 'utf8'));
  market.teamPresets = { ...SAMPLE_PRESETS, x: { enable: ['api'] } };
  fs.writeFileSync(marketplace, JSON.stringify(market, null, 2));
  const { presets, warnings, problems } = readCatalog(root);
  assert.deepEqual(
    presets.map((p) => p.name),
    ['reviewer', 'writer', 'x'],
  );
  assert.deepEqual(presets[2].enable, []);
  const message = 'marketplace.json: preset "x": no plugin or item "api" in this repository';
  assert.deepEqual(warnings, [message]);
  assert.deepEqual(problems, [{ file: path.join(path.resolve(root), '.cursor-plugin', 'marketplace.json'), line: 0, severity: 'warning', message }]);
});

test('readCatalog has no presets when the repository declares none, or has no folder', () => {
  assert.deepEqual(readCatalog(FIXTURE).presets, []);
  assert.deepEqual(readCatalog(path.join(require('os').tmpdir(), 'team-plugins-does-not-exist-xyz')).presets, []);
});

test('folders: every folder marketplace.json names inside the repository, also a missing or a duplicate one', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  makePlugin(root, 'plugins/a', { name: 'a' });
  makePlugin(root, 'plugins/copy', { name: 'a' });
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({
    metadata: { pluginRoot: 'plugins' },
    plugins: [{ source: './a' }, { source: 'copy' }, { source: 'gone' }, { source: '../../outside' }, { source: 'a' }],
  }));
  const cat = readCatalog(root);
  assert.deepEqual(cat.folders, ['plugins/a', 'plugins/copy', 'plugins/gone']);
  assert.deepEqual(cat.plugins.map((p) => p.name), ['a']);
});

test('folders: the scanned plugins, the root of a repository that is one, none without a repository', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  makePlugin(root, 'a');
  writeFile(root, 'docs/readme.md', 'no plugin');
  assert.deepEqual(readCatalog(root).folders, ['a']);
  writeFile(root, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: [{ name: 'self', source: '.' }] }));
  assert.deepEqual(readCatalog(root).folders, ['']);
  assert.deepEqual(readCatalog(path.join(root, 'missing')).folders, []);
});

test('keepText: each skill, rule and command keeps the text it was read from, only when asked', () => {
  const items = (options) => readCatalog(FIXTURE, options).plugins.flatMap((p) => p.children);
  assert.ok(items().every((child) => !('text' in child)));
  const kept = items({ keepText: true });
  for (const child of kept.filter((c) => ['skill', 'rule', 'command', 'agent'].includes(c.kind))) {
    assert.equal(child.text, fs.readFileSync(child.file, 'utf8'), child.id);
  }
  assert.ok(kept.some((child) => child.kind === 'skill'));
});
