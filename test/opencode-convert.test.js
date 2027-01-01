'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../lib/catalog');
const { itemContext } = require('../lib/context');
const convert = require('../opencode/convert');
const { tmpDir, rmDir, writeFile } = require('./helpers');

test('expandCommandTemplate handles $ARGUMENTS, $1..$N, quotes, no re-expansion and literal shell bang', () => {
  assert.equal(
    convert.expandCommandTemplate('Review $ARGUMENTS carefully', 'PR 42'),
    'Review PR 42 carefully',
  );
  assert.equal(
    convert.expandCommandTemplate('Compare $1 against $2 (third: $3)', 'main "feature branch"'),
    'Compare main against feature branch (third: )',
  );
  // Expanded value containing $2 must NOT be re-expanded.
  assert.equal(
    convert.expandCommandTemplate('First: $1, Second: $2', '"$2" real-second'),
    'First: $2, Second: real-second',
  );
  // No placeholders -> append arguments after blank line.
  assert.equal(
    convert.expandCommandTemplate('Run lint checks\n', '--fix src/'),
    'Run lint checks\n\n--fix src/',
  );
  assert.equal(
    convert.expandCommandTemplate('Run lint checks\n', '   '),
    'Run lint checks\n',
  );
  // Shell-bang syntax stays literal and is never executed.
  const shellCmd = 'Output: !`echo SHOULD_NOT_RUN`\nArgs: $ARGUMENTS';
  assert.equal(
    convert.expandCommandTemplate(shellCmd, 'ok'),
    'Output: !`echo SHOULD_NOT_RUN`\nArgs: ok',
  );
});

test('arguments keep the backslashes of Windows paths', () => {
  const args = (text) => convert.expandCommandTemplate('[$1][$2]', text);
  assert.equal(args('C:\\Users\\me\\a.md b'), '[C:\\Users\\me\\a.md][b]');
  assert.equal(args('"C:\\My Docs\\a.md" b'), '[C:\\My Docs\\a.md][b]');
  assert.equal(args('\\\\server\\share "C:\\My Docs\\"'), '[\\\\server\\share][C:\\My Docs\\]');
  assert.equal(args('"C:\\My Docs\\" "other file"'), '[C:\\My Docs\\][other file]');
  assert.equal(args('"\\\\server\\My Docs\\" x y="z"'), '[\\\\server\\My Docs\\][x]');
  assert.equal(args('my\\ file "say \\"hi\\" now"'), '[my file][say "hi" now]');
  assert.equal(args('it\\\'s \'a\\b\'c'), "[it's][a\\bc]");
  assert.equal(args('"" b'), '[][b]');
});

test('classifyPlugin classifies supported items and reports unsupported items with reasons', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));

  writeFile(root, 'combo/.cursor-plugin/plugin.json', JSON.stringify({
    name: 'combo',
    commands: './custom-cmds',
    mcpServers: { extra: { command: 'echo' } },
  }));
  writeFile(root, 'combo/skills/my-skill/SKILL.md', '---\nname: renamed-skill\ndescription: Does things\n---\nSkill body.\n');
  writeFile(root, 'combo/skills/bad-skill/SKILL.md', '---\nname: [unclosed\n---\nBody\n');
  writeFile(root, 'combo/rules/always.mdc', '---\nalwaysApply: true\ndescription: Always on\n---\nAlways follow this.\n');
  writeFile(root, 'combo/rules/empty-always.mdc', '---\nalwaysApply: true\n---\n   \n');
  writeFile(root, 'combo/rules/globbed.mdc', '---\nglobs: "*.js"\ndescription: JS rule\n---\nOnly JS.\n');
  writeFile(root, 'combo/rules/desc-only.mdc', '---\ndescription: Triggered rule\n---\nBy desc.\n');
  writeFile(root, 'combo/rules/manual.mdc', '---\n---\nManual rule.\n');
  writeFile(root, 'combo/agents/helper.md', '---\nname: Custom Helper\ndescription: Reviews\nreadonly: true\nmodel: sonnet\n---\nSystem prompt.\n');
  writeFile(root, 'combo/agents/empty.md', '---\ndescription: Empty\n---\n   \n');
  writeFile(root, 'combo/hooks/hooks.json', JSON.stringify({ version: 1, hooks: { preToolUse: [{ command: 'echo hi' }] } }));

  const cat = catalog.readCatalog(root);
  const plugin = cat.plugins[0];
  const { supported, unsupported } = convert.classifyPlugin(plugin);

  const supNames = supported.map(({ info }) => `${info.kind}:${info.openCodeName}`);
  assert.ok(supNames.includes('skill:my-skill'), 'the folder is the ID');
  assert.equal(supported.find(({ info }) => info.kind === 'skill').info.label, 'renamed-skill');
  assert.ok(supNames.includes('rule:always'));
  assert.ok(!supported.some(({ info }) => info.kind === 'agent'), 'no agent is translated');

  const unsupById = new Map(unsupported.map((u) => [u.id, u]));
  assert.ok(unsupById.has('combo/skills/bad-skill'));
  assert.ok(unsupById.has('combo/rules/empty-always.mdc'));
  assert.match(unsupById.get('combo/rules/globbed.mdc').reason, /glob/i);
  assert.match(unsupById.get('combo/rules/desc-only.mdc').reason, /description/i);
  assert.match(unsupById.get('combo/rules/manual.mdc').reason, /manual/i);
  for (const id of ['combo/agents/helper.md', 'combo/agents/empty.md']) {
    assert.equal(unsupById.get(id).state, 'Not converted');
    assert.match(unsupById.get(id).reason, /OpenCode version/);
  }
  assert.match(unsupById.get('combo/hooks').reason, /hooks/i);
  assert.ok(unsupById.has('combo/declared/commands'));
  assert.ok(unsupById.has('combo/declared/mcpServers'));
});

test('classifyPlugin flags shell bang commands and MCP servers', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));

  writeFile(root, 'cmds/.cursor-plugin/plugin.json', JSON.stringify({ name: 'cmds' }));
  writeFile(root, 'cmds/commands/deploy.md', '---\ndescription: Deploy\n---\nRun !`git rev-parse HEAD` for $1\n');
  writeFile(root, 'cmds/mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'npx', args: ['lint'] } } }));

  const plugin = catalog.readCatalog(root).plugins[0];
  const { supported, unsupported } = convert.classifyPlugin(plugin);
  assert.equal(supported.length, 1);
  assert.equal(supported[0].info.kind, 'command');
  assert.equal(supported[0].info.openCodeName, 'deploy');
  assert.ok(supported[0].info.warnings.some((w) => w.includes('!`...`')));

  assert.equal(unsupported.length, 1);
  assert.equal(unsupported[0].kind, 'mcp');
  assert.match(unsupported[0].reason, /no OpenCode version/);
});

test('an agent loads from a version that is converted or outdated; the other states say why, servers and orphans too', () => {
  const agent = { name: 'helper', description: 'Helps.', permissions: [], body: 'Help.' };
  const version = (state, more) => ({ state, reason: `Why ${state}`, file: `/p/opencode/agents/${state}.md`, ...more });
  const child = (kind, name, openCode) => ({ id: `p/${kind}/${name}`, kind, name, file: `/p/${name}.md`, openCode });
  const { supported, unsupported } = convert.classifyPlugin({
    name: 'p',
    children: [
      child('agent', 'converted', version('Converted', { agent })),
      child('agent', 'outdated', version('Outdated', { agent })),
      child('agent', 'off', version('Converted', { agent: { ...agent, disabled: true } })),
      child('agent', 'invalid', version('Invalid')),
      child('agent', 'without', version('Not converted')),
      child('mcp', 'ready', version('Converted', { server: {} })),
      child('mcp', 'old', version('Outdated', { server: {} })),
      child('mcp', 'stopped', version('Converted', { server: { disabled: true } })),
      child('mcp', 'bad', version('Invalid')),
      child('mcp', 'plain', undefined),
    ],
    openCode: { orphans: [{ id: 'p/opencode/agents/gone.md', kind: 'agent', name: 'gone' }, { id: 'p/opencode/mcp/left', kind: 'mcp', name: 'left' }] },
  });
  assert.deepEqual(supported.map(({ child, info }) => [info.name, info.openCodeName, convert.itemFile(child), info.state, info.warnings.length]), [
    ['converted', 'helper', '/p/opencode/agents/Converted.md', undefined, 0],
    ['outdated', 'helper', '/p/opencode/agents/Outdated.md', 'Outdated', 1],
    ['ready', 'ready', '/p/opencode/agents/Converted.md', undefined, 0],
    ['old', 'old', '/p/opencode/agents/Outdated.md', 'Outdated', 1],
  ]);
  assert.deepEqual(unsupported.map((u) => [u.name, u.state]), [
    ['off', 'Disabled'], ['invalid', 'Invalid'], ['without', 'Not converted'],
    ['stopped', 'Disabled'], ['bad', 'Invalid'], ['plain', 'Not converted'],
    ['gone', 'Orphan'], ['left', 'Orphan'],
  ]);
  assert.equal(unsupported[1].reason, 'Why Invalid');
  assert.equal(convert.withContent({ kind: 'agent', name: 'x' }, '---\nreadonly: true\n---\n'), null);
});

test('a published server whose file says "disabled: true", or can\'t be used, gives nothing', () => {
  const item = { kind: 'mcp', name: 'lint' };
  const read = (entry) => convert.withContent(item, JSON.stringify({ servers: { lint: entry } }));
  const server = { type: 'remote', url: 'https://example.com' };
  assert.deepEqual(read(server).server, server);
  assert.deepEqual([read({ ...server, disabled: true }), read({ type: 'remote' }), convert.withContent(item, '{')], [null, null, null]);
});

// Each as OpenCode 2.7.0 took it in a personal skill (request 109).
test('the model is offered a skill as OpenCode would offer a personal one', () => {
  const text = (lines) => `---\nname: s\ndescription: d\n${lines}\n---\nb\n`;
  const read = (kind, raw) => convert.withContent({ id: 'r:p/skills/s', kind, name: 's' }, raw).autoinvoke;
  const hidden = (lines, expected, why = lines) => assert.equal(read('skill', text(lines)), expected ? false : undefined, why);
  const DISABLED = 'disable-model-invocation: true\n';
  for (const value of ['true', 'True', 'tRue', 'yes', 'on', '1', '"true"', '"yes"', '\'1\'', 'true # why']) {
    hidden(`disable-model-invocation: ${value}`, true);
    hidden(`${DISABLED}metadata:\n  opencode/autoinvoke: ${value}`, false);
  }
  for (const value of ['false', 'False', 'fAlse', 'no', 'off', 'OFF', '0', '"no"', '\'false\'', '" false "', '  FALSE   # x']) {
    hidden(`disable-model-invocation: ${value}`, false);
    hidden(`metadata:\n  opencode/autoinvoke: ${value}`, true);
  }
  // neither: the other key decides
  for (const value of ['', 'null', 'n', 'y', '2', 'junk']) {
    hidden(`disable-model-invocation: ${value}`, false);
    hidden(`metadata:\n  opencode/autoinvoke: ${value}`, false);
    hidden(`${DISABLED}metadata:\n  opencode/autoinvoke: ${value}`, true);
  }
  for (const lines of [
    'metadata:\n  "opencode/autoinvoke": false',
    'metadata: # c\n  # d\n  other: x\n\n  opencode/autoinvoke: false',
    'metadata: { opencode/autoinvoke: false }',
    'metadata: {"opencode/autoinvoke": false, a: 1}',
    'metadata: {"opencode/autoinvoke":false}',
    'metadata: {a: [1, 2], opencode/autoinvoke: no}',
    'metadata: {\n  opencode/autoinvoke: false\n  }',
    'metadata: { note: "PR #42, a: {", opencode/autoinvoke: false } # why',
    'metadata: {\n  a: 1, # b, opencode/autoinvoke: true\n  opencode/autoinvoke: false # no }\n  }',
  ]) {
    hidden(lines, true);
  }
  for (const lines of [
    'opencode/autoinvoke: false',
    'metadata: text',
    'metadata:\n  opencode:\n    autoinvoke: false',
    'metadata:\n    a:\n      opencode/autoinvoke: false',
    'metadata: {a: {opencode/autoinvoke: false}}',
    'metadata: [{ opencode/autoinvoke: false }]',
    'metadata: { note: ", opencode/autoinvoke: false" }',
  ]) {
    hidden(lines, false);
  }
  assert.equal(read('skill', text('metadata:\n  opencode/autoinvoke: false').replaceAll('\n', '\r\n')), false);
  assert.equal(read('skill', 'disable-model-invocation: true\n'), undefined, 'no frontmatter');
  // always in Cursor's context; OpenCode has no such skill, so the other key counts
  hidden(`${DISABLED}alwaysApply: true`, true);
  assert.equal(read('command', text('disable-model-invocation: true')), undefined);
});

test('a hidden skill costs nothing in Cursor only for the value that Cursor takes', () => {
  const apply = (value) => itemContext('skill', `---\nname: s\ndescription: d\ndisable-model-invocation: ${value}\n---\nb\n`).apply;
  assert.deepEqual(['true', 'TRUE', 'true # why', 'yes', '"true"', 'false'].map(apply), ['hidden', 'hidden', 'hidden', 'description', 'description', 'description']);
});

test('the ID of a skill is its folder, and the plugin for one at the root', () => {
  const named = (id, name, raw) => {
    const { openCodeName, label } = convert.withContent({ id, kind: 'skill', name, openCodeName: 'Of an earlier version' }, raw);
    return [openCodeName, label];
  };
  const labelled = '---\nname: Git Release\ndescription: d\n---\nb\n';
  assert.deepEqual(named('team:tools/skills/git-release', 'git-release', labelled), ['git-release', 'Git Release']);
  assert.deepEqual(named('team:tools/skills/a/same', 'same', 'b\n'), ['same', '']);
  assert.deepEqual(named('team:single/skills/SKILL.md', 'Git Release', labelled), ['single', 'Git Release']);
  assert.deepEqual(named('team:single/skills/SKILL.md', '.', 'b\n'), ['single', '']);
});
