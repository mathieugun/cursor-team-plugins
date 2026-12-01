'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('fs');
const path = require('path');
const { scan, match, shareItem, canRemoveOriginal } = require('../lib/outside');
const { readCatalog } = require('../lib/catalog');
const { effective } = require('../lib/selection');
const share = require('../lib/share');
const { tmpDir, rmDir, writeFile, makePlugin } = require('./helpers');

const agent = (name = '') => `---\n${name ? `name: ${name}\n` : ''}description: Agent\n---\nInstructions.\n`;
const skill = (fields = '') => `---\ndescription: Skill\n${fields}---\nInstructions.\n`;
const rows = (group) => group.children.flatMap((kind) => kind.children || []);

function fixture(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const project = { id: 'workspace:first', dir: path.join(root, 'project'), name: 'First folder' };
  return { root, project, home: path.join(root, 'home') };
}

test('outside inventory groups and names supported kinds by source and path', (t) => {
  const { root, project, home } = fixture(t);
  const other = { id: 'workspace:other', dir: path.join(root, 'other'), name: 'Other folder' };
  writeFile(project.dir, 'AGENTS.md', 'Do this.');
  writeFile(project.dir, '.cursor/rules/group/always.mdc', '---\nalwaysApply: true\n---\nAlways.');
  writeFile(project.dir, '.cursor/rules/group/files.mdc', '---\nglobs: [ "*.js", "*.ts" ]\n---\nSome files.');
  writeFile(project.dir, '.cursor/rules/group/ask.mdc', '---\ndescription: If relevant\n---\nAsk.');
  writeFile(project.dir, '.cursor/rules/group/manual.mdc', 'On mention.');
  writeFile(project.dir, '.cursor/rules/group/ignore.md', 'Ignored.');
  writeFile(project.dir, '.cursor/rules/group/ignore.MDC', 'Ignored.');
  writeFile(project.dir, '.cursor/skills/SKILL.md', skill());
  writeFile(project.dir, '.cursor/skills/group/folder/SKILL.md', skill('name: unlike-the-folder\n'));
  writeFile(project.dir, '.cursor/skills/group/private/SKILL.md', skill('disable-model-invocation: true\n'));
  writeFile(project.dir, '.cursor/commands/group/check.txt', 'Run checks.');
  writeFile(project.dir, '.cursor/commands/blank.md', ' \n');
  writeFile(project.dir, '.cursor/commands/ignored.mdc', 'Ignored.');
  writeFile(project.dir, '.cursor/commands/ignored.MD', 'Ignored.');
  writeFile(project.dir, '.cursor/agents/group/Some__Agent.MD', agent());
  writeFile(project.dir, '.cursor/agents/group/review.markdown', agent('Reviewer One'));
  writeFile(project.dir, '.cursor/agents/no-body.mdc', '---\nname: empty\n---\n');
  writeFile(project.dir, '.cursor/agents/no-frontmatter.md', 'Missing metadata.');
  writeFile(project.dir, '.cursor/mcp.json', '{"mcpServers":{"check":{"command":"node"}}}');
  writeFile(project.dir, 'nested/.cursor/rules/ignored.mdc', 'Outside open roots.');
  writeFile(other.dir, '.cursor/commands/group/check.txt', 'Run other checks.');

  const [first, second, personal] = scan([project, other], home);
  assert.deepEqual([first.label, second.label, personal.label], ['First folder', 'Other folder', 'Personal']);
  assert.deepEqual(first.children.map((group) => group.label), ['Rules', 'Skills', 'Commands', 'Subagents', 'MCP servers']);
  assert.deepEqual(rows(first).map((row) => [row.label, row.trigger]), [
    ['always', 'Always'],
    ['ask', 'Agent decides'],
    ['files', 'Matching files'],
    ['manual', 'Manual'],
    ['AGENTS.md', 'Always'],
    ['skills', 'Agent decides'],
    ['folder', 'Agent decides'],
    ['private', 'Manual'],
    ['First folder/group/check', 'Manual'],
    ['Some-Agent', 'On request'],
    ['Reviewer One', 'On request'],
    ['check', undefined],
  ]);
  assert.deepEqual(rows(first).find((row) => row.label === 'files').globs, ['*.js', '*.ts']);
  assert.equal(shareItem(rows(first).find((row) => row.label === 'skills'), project.dir), null);
  assert.equal(shareItem(rows(first).find((row) => row.label === 'Some-Agent'), project.dir).ext, '.md');
  assert.notEqual(rows(first).find((row) => row.kind === 'command').id, rows(second)[0].id);
  const [single] = scan([project], home);
  assert.equal(single.label, 'Project');
  assert.equal(rows(single).find((row) => row.kind === 'command').label, 'group/check');
});

test('personal scope and the empty window follow local and remote policy', (t) => {
  const { home } = fixture(t);
  const [empty, personal] = scan([], home);
  assert.equal(empty.label, 'No supported files found.');
  assert.equal(personal.children[0].label, 'Manage User Rules in Cursor Settings.');
  writeFile(home, 'AGENTS.md', 'Ignored here.');
  writeFile(home, '.cursor/rules/ignored.mdc', 'Ignored here.');
  writeFile(home, '.cursor/skills/personal/SKILL.md', skill());
  writeFile(home, '.cursor/commands/folder/local.md', 'Local window only.');
  writeFile(home, '.cursor/agents/personal.mdc', agent());
  writeFile(home, '.cursor/mcp.json', '{"mcpServers":{"personal":{"url":"https://example.invalid"}}}');
  assert.deepEqual(rows(scan([], home)[0]).map((row) => row.label), ['personal', 'folder/local', 'personal', 'personal']);
  const [remote] = scan([], home, true);
  assert.deepEqual(rows(remote).map((row) => row.kind), ['skill', 'agent', 'mcp']);
  assert.ok(remote.children.some((node) => node.label === 'Open a local Cursor window to see your personal commands.'));
});

test('commands and subagents stop at depth ten; distinct case paths keep distinct IDs', (t) => {
  const { project, home } = fixture(t);
  const deep = 'd/'.repeat(10);
  writeFile(project.dir, `.cursor/commands/${deep}yes.md`, 'Shown.');
  writeFile(project.dir, `.cursor/commands/${deep}d/no.md`, 'Skipped.');
  writeFile(project.dir, `.cursor/agents/${deep}yes.md`, agent());
  writeFile(project.dir, `.cursor/agents/${deep}d/no.md`, agent());
  const [group] = scan([project], home);
  assert.deepEqual(rows(group).map((row) => [row.kind, path.basename(row.file)]), [['command', 'yes.md'], ['agent', 'yes.md']]);

  writeFile(project.dir, '.cursor/rules/Case.mdc', 'First.');
  if (!fs.existsSync(path.join(project.dir, '.cursor/rules/case.mdc'))) {
    writeFile(project.dir, '.cursor/rules/case.mdc', 'Second.');
    const [caseGroup] = scan([project], home);
    const caseRows = rows(caseGroup).filter((row) => row.kind === 'rule');
    assert.deepEqual(caseRows.map((row) => row.label), ['Case', 'case']);
    assert.notEqual(caseRows[0].id, caseRows[1].id);
  }
});

test('directory aliases retain lexical IDs, follow external skill links and protect originals', (t) => {
  const { root, project, home } = fixture(t);
  const target = path.join(project.dir, '.cursor/skills/target');
  const alias = path.join(project.dir, '.cursor/skills/alias');
  const external = path.join(root, 'external');
  const rootAlias = path.join(root, 'project-alias');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  writeFile(target, 'SKILL.md', skill());
  writeFile(target, 'nested/SKILL.md', skill());
  writeFile(external, 'SKILL.md', skill());
  writeFile(external, 'nested/hidden/SKILL.md', skill());
  fs.symlinkSync(target, alias, type);
  fs.symlinkSync(target, path.join(target, 'cycle'), type);
  fs.symlinkSync(external, path.join(project.dir, '.cursor/skills/external'), type);
  fs.symlinkSync(project.dir, rootAlias, type);
  const [group] = scan([{ ...project, dir: rootAlias }], home);
  const [aliasRow, nestedAlias, externalRow, externalNested, targetRow, nestedTarget] = rows(group);
  assert.deepEqual(rows(group).map((row) => row.label), ['alias', 'nested', 'external', 'hidden', 'target', 'nested']);
  assert.equal(aliasRow.physical, targetRow.physical);
  assert.notEqual(aliasRow.id, targetRow.id);
  assert.notEqual(nestedAlias.id, nestedTarget.id);
  assert.ok(canRemoveOriginal(shareItem(aliasRow, rootAlias)), 'a direct skill folder link is removable');
  assert.ok(canRemoveOriginal(shareItem(externalRow, rootAlias)), 'the link to an external skill folder is removable');
  const insideExternal = shareItem(externalNested, rootAlias);
  assert.ok(insideExternal, 'a skill inside an external link can be shared');
  assert.equal(canRemoveOriginal(insideExternal), false, 'but stays in place');
  assert.equal(canRemoveOriginal(shareItem(nestedAlias, rootAlias)), false, 'a linked parent cannot be removed through');
  const ordinary = shareItem(nestedTarget, rootAlias);
  assert.ok(canRemoveOriginal(ordinary), 'an alias for the workspace root itself is supported');
  fs.renameSync(target, `${target}-moved`);
  fs.symlinkSync(external, target, type);
  assert.equal(canRemoveOriginal(ordinary), false, 'replacement of a parent cannot redirect removal');
});

test('linked .cursor folders outside the root list rules, skills and MCP, and note subagents and commands', (t) => {
  const { root, project, home } = fixture(t);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  const shared = path.join(root, 'shared-cursor');
  writeFile(shared, 'rules/team.mdc', '---\nalwaysApply: true\n---\nAlways.');
  writeFile(shared, 'skills/shared/SKILL.md', skill());
  writeFile(shared, 'agents/helper.md', agent());
  writeFile(shared, 'commands/run.md', 'Run.');
  writeFile(shared, 'mcp.json', '{"mcpServers":{"linked":{"command":"node"}}}');
  fs.mkdirSync(project.dir, { recursive: true });
  fs.symlinkSync(shared, path.join(project.dir, '.cursor'), type);
  const dotfiles = path.join(root, 'dotfiles/skills');
  writeFile(dotfiles, 'mine/SKILL.md', skill());
  fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
  fs.symlinkSync(dotfiles, path.join(home, '.cursor/skills'), type);

  const [group, personal] = scan([project], home);
  assert.deepEqual(group.children.map((kind) => [kind.label, kind.children.map((node) => node.label)]), [
    ['Rules', ['team']],
    ['Skills', ['shared']],
    ['Commands', ['.cursor/commands links outside this folder: not listed.']],
    ['Subagents', ['.cursor/agents links outside this folder: not listed.']],
    ['MCP servers', ['linked']],
  ]);
  assert.deepEqual(rows(personal).map((row) => row.label), ['mine']);
  const item = shareItem(rows(group).find((row) => row.label === 'shared'), project.dir);
  assert.ok(item, 'a skill behind a linked .cursor can be shared');
  assert.equal(canRemoveOriginal(item), false, 'its original stays in place');
});

test('skills and subagents skip dot and build folders, and the scan stops at its folder budget', (t) => {
  const { project, home } = fixture(t);
  writeFile(project.dir, '.cursor/skills/tool/SKILL.md', skill());
  for (const folder of ['node_modules/pkg', '.git/x', '__pycache__', 'dist', 'build']) {
    writeFile(project.dir, `.cursor/skills/tool/${folder}/SKILL.md`, skill());
    writeFile(project.dir, `.cursor/agents/${folder}/hidden.md`, agent());
  }
  writeFile(project.dir, `.cursor/skills/${'d/'.repeat(10)}deep/SKILL.md`, skill());
  writeFile(project.dir, `.cursor/skills/${'d/'.repeat(9)}shown/SKILL.md`, skill());
  writeFile(project.dir, '.cursor/agents/shown.md', agent());
  const [group] = scan([project], home);
  assert.deepEqual(rows(group).map((row) => row.label), ['shown', 'tool', 'shown']);

  const [note, ...rest] = scan([project], home, false, { maxFolders: 3 });
  assert.equal(note.label, 'Stopped after 3 folders: some items may be missing.');
  assert.ok(rest.length > 0);
});

test('a project with nothing to list is left out', (t) => {
  const { project, home } = fixture(t);
  fs.mkdirSync(project.dir, { recursive: true });
  assert.deepEqual(scan([project], home).map((node) => node.label), ['No supported files found.', 'Personal']);
});

test('sharing a skill with its own linked SKILL.md materializes the entry', (t) => {
  const { root, project, home } = fixture(t);
  const files = path.join(root, 'source');
  const entry = writeFile(files, 'instruction.md', skill());
  const linked = writeFile(project.dir, '.cursor/skills/group/linked/other.txt', 'Sibling.');
  const dir = path.dirname(linked);
  try {
    fs.symlinkSync(entry, path.join(dir, 'SKILL.md'), 'file');
    fs.symlinkSync(entry, path.join(dir, 'unrelated.md'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) {
      t.skip('Windows file symlinks unavailable');
      return;
    }
    throw error;
  }
  const [group] = scan([project], home);
  const [row] = rows(group);
  assert.ok(row.linked);
  const item = shareItem(row, project.dir);
  assert.ok(canRemoveOriginal(item));
  const dest = path.join(root, 'plugin');
  fs.mkdirSync(dest);
  const result = share.shareItem(item, dest, item.name);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.skipped, ['unrelated.md']);
  assert.equal(fs.readFileSync(result.file, 'utf8'), skill());
  assert.equal(fs.lstatSync(result.file).isSymbolicLink(), false);
});

test('MCP keeps valid JSONC siblings and reports fixed errors without keeping values', (t) => {
  const { project, home } = fixture(t);
  const sentinel = 'MCP_SECRET_SENTINEL';
  const mcp = writeFile(project.dir, '.cursor/mcp.json', `{
    // comment
    "mcpServers": {
      "twin": {"command": "node","args":["${sentinel}"],"url":"ignored"},
      "http": {"command": "", "url": "https://example.invalid/${sentinel}"},
      "bad-blank": {"command": "  ", "url": "https://example.invalid"},
      "bad-type": {"command": true, "url": "https://example.invalid"},
      "bad-array": [],
    },
  }`);
  writeFile(home, '.cursor/mcp.json', '{"mcpServers":{"twin":{"url":"https://example.invalid"}}}');
  const inventory = () => scan([project], home);
  const [group, personal] = inventory();
  assert.deepEqual(rows(group).map((row) => row.label), ['Invalid MCP configuration', 'http', 'twin']);
  assert.notEqual(rows(group)[2].id, rows(personal)[0].id);
  assert.equal(rows(group)[2].shareable, undefined);
  assert.ok(!JSON.stringify(inventory()).includes(sentinel));
  fs.writeFileSync(mcp, `{"mcpServers":{"${sentinel}`);
  assert.deepEqual(rows(inventory()[0]).map((row) => row.label), ['Invalid MCP configuration']);
  assert.ok(!JSON.stringify(inventory()).includes(sentinel));
  fs.writeFileSync(mcp, '{"mcpServers":{}}');
  assert.deepEqual(inventory().map((node) => node.label), ['Personal'], 'an empty server table lists nothing');
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === mcp) {
      throw new Error(sentinel);
    }
    return read(file, ...args);
  });
  assert.deepEqual(rows(inventory()[0]).map((row) => row.label), ['Could not read MCP configuration']);
  assert.ok(!JSON.stringify(inventory()).includes(sentinel));
});

test('matches only effective name selections, and follows physical links to team sources and copies', (t) => {
  const { root, project, home } = fixture(t);
  const team = path.join(root, 'team');
  makePlugin(team, 'work', {
    extra: {
      'skills/renamed/SKILL.md': skill('name: Review Skill\n'),
      'rules/other.mdc': '---\nname: Match Rule\n---\n',
      'commands/nested/cHeCk.txt': 'Check.',
      'agents/groups/other.md': agent('Named_Agent'),
      'mcp.json': '{"mcpServers":{"exact":{"command":"node"}}}',
    },
  });
  const catalog = readCatalog(team);
  const [plugin] = catalog.plugins;
  plugin.name = 'team:work';
  const command = plugin.children.find((child) => child.kind === 'command');
  const subagent = plugin.children.find((child) => child.kind === 'agent');
  const user = { enabled: [plugin.name], excluded: [command.id, subagent.id] };
  const copy = path.join(root, 'copy');
  writeFile(copy, 'skills/renamed/SKILL.md', skill());
  writeFile(project.dir, '.cursor/skills/review-skill/SKILL.md', skill());
  writeFile(project.dir, '.cursor/rules/match-rule.mdc', 'Rule.');
  writeFile(project.dir, '.cursor/rules/bad.mdc', '---\nname: "MALFORMED_SENTINEL\n---\n');
  writeFile(project.dir, 'AGENTS.md', 'Instructions.');
  writeFile(project.dir, '.cursor/commands/check.md', 'Check.');
  writeFile(project.dir, '.cursor/commands/nested/check.md', 'Nested check.');
  writeFile(project.dir, '.cursor/agents/Named Agent.md', agent());
  writeFile(project.dir, '.cursor/mcp.json', '{"mcpServers":{"exact":{"command":"node"},"Exact":{"command":"node"}}}');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(path.join(team, 'work/skills/renamed'), path.join(project.dir, '.cursor/skills/Review Skill'), type);
  fs.symlinkSync(path.join(copy, 'skills/renamed'), path.join(project.dir, '.cursor/skills/from-copy'), type);
  const groups = scan([project], home);
  const marked = (selection) => {
    const marks = match(groups, catalog, selection, new Map([[plugin.name, copy]]));
    return (label) => marks.get(rows(groups[0]).find((row) => row.label === label).id);
  };
  const marks = marked(effective(catalog, user, { enabled: [subagent.id], disabled: [] }));
  const nameOnly = { enabled: [plugin.name], linked: [] };
  assert.deepEqual(marks('Review Skill'), { enabled: [plugin.name], linked: [plugin.name] });
  assert.deepEqual(marks('review-skill'), nameOnly);
  assert.deepEqual(marks('from-copy'), { enabled: [], linked: [plugin.name] });
  assert.deepEqual(marks('match-rule'), nameOnly);
  assert.deepEqual(marks('Named-Agent'), nameOnly);
  assert.deepEqual(marks('exact'), nameOnly);
  for (const label of ['check', 'nested/check', 'Exact', 'bad', 'AGENTS.md']) {
    assert.equal(marks(label), undefined);
  }
  const all = marked(effective(catalog, { enabled: [plugin.name] }, []));
  assert.deepEqual(all('check'), nameOnly);
  assert.equal(all('nested/check'), undefined);
  const none = marked(effective(catalog, {}, []));
  assert.deepEqual(none('Review Skill'), { enabled: [], linked: [plugin.name] });
  assert.equal(none('review-skill'), undefined);
  assert.ok(!JSON.stringify(groups).includes('MALFORMED_SENTINEL'));
});

test('other plugins: user-local plugins load manifests, reject external links, list hooks and items, and are open-only', (t) => {
  const { root, home } = fixture(t);
  const localDir = path.join(home, '.cursor', 'plugins', 'local');
  const outsideTarget = path.join(root, 'external-plugin');
  writeFile(outsideTarget, 'skills/ext/SKILL.md', skill());

  writeFile(localDir, '.hidden/skills/h/SKILL.md', skill());
  writeFile(localDir, 'alpha/.cursor-plugin/plugin.json', JSON.stringify({ name: 'alpha', displayName: 'Alpha Tools', version: '1.2.3' }));
  writeFile(localDir, 'alpha/rules/style.mdc', '---\nalwaysApply: true\n---\nStyle.\n');
  writeFile(localDir, 'alpha/skills/review/SKILL.md', skill());
  writeFile(localDir, 'alpha/commands/check.md', 'Check.\n');
  writeFile(localDir, 'alpha/agents/helper.md', agent('Named-Agent'));
  writeFile(localDir, 'alpha/mcp.json', JSON.stringify({ mcpServers: { srv: { command: 'node' } } }));
  writeFile(localDir, 'alpha/hooks/hooks.json', JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo ok' }] } }));

  writeFile(localDir, 'beta/.claude-plugin/plugin.json', JSON.stringify({ name: 'beta-claude' }));
  writeFile(localDir, 'gamma/plugin.json', JSON.stringify({ name: 'gamma-root' }));
  writeFile(localDir, 'delta/rules/only.md', 'Only.\n');

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(outsideTarget, path.join(localDir, 'linked-out'), linkType);

  const groups = scan([], home);
  assert.equal(groups.find((g) => g.id === 'empty'), undefined);
  const other = groups.find((g) => g.label === 'Other plugins');
  assert.ok(other);
  assert.deepEqual(
    other.children.map((p) => p.label),
    ['Alpha Tools', 'beta-claude', 'delta', 'gamma-root'],
  );

  const alpha = other.children[0];
  assert.equal(alpha.kind, 'plugin');
  assert.equal(alpha.description, 'local \u00b7 v1.2.3');
  assert.deepEqual(
    alpha.children.map((c) => [c.kind, c.label]),
    [
      ['rule', 'style'],
      ['skill', 'review'],
      ['command', 'check'],
      ['agent', 'Named-Agent'],
      ['mcp', 'srv'],
      ['hooks', 'Hooks'],
    ],
  );
  const hooksRow = alpha.children.find((c) => c.kind === 'hooks');
  assert.equal(hooksRow.trigger, '1 event');
  assert.deepEqual(hooksRow.children.map((c) => [c.kind, c.label]), [['hookEvent', 'stop']]);

  for (const item of alpha.children) {
    assert.equal(item.shareable, undefined);
    assert.equal(shareItem(item, home), null);
  }
  const beta = other.children[1];
  assert.equal(beta.description, 'local \u00b7 no items');
});

test('other plugins: cached marketplace plugins require .cache-complete and pick newest mtimeMs', (t) => {
  const { home } = fixture(t);
  const cacheDir = path.join(home, '.cursor', 'plugins', 'cache');

  // Incomplete version (no .cache-complete) and dot-folder are ignored
  writeFile(cacheDir, 'acme/incomplete/1.0.0/rules/r.mdc', 'Rule.\n');
  writeFile(cacheDir, '.hidden/p/1.0.0/.cache-complete', '');

  // Two complete versions: 2.0.0 has older mtime, 1.5.0 has newer mtime
  writeFile(cacheDir, 'acme/helper/1.5.0/rules/from-15.mdc', 'Rule 1.5.\n');
  const m15 = writeFile(cacheDir, 'acme/helper/1.5.0/.cache-complete', '');
  writeFile(cacheDir, 'acme/helper/2.0.0/rules/from-20.mdc', 'Rule 2.0.\n');
  const m20 = writeFile(cacheDir, 'acme/helper/2.0.0/.cache-complete', '');
  fs.utimesSync(m20, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
  fs.utimesSync(m15, new Date(1_700_000_100_000), new Date(1_700_000_100_000));

  const groups = scan([], home);
  const other = groups.find((g) => g.label === 'Other plugins');
  assert.ok(other);
  assert.equal(other.children[0].id, 'marketplaceCache');
  assert.equal(other.children[0].label, 'Marketplace plugins stay cached on disk after being disabled.');
  const plugins = other.children.filter((c) => c.kind === 'plugin');
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].label, 'helper');
  assert.equal(plugins[0].description, 'cached \u00b7 acme \u00b7 v1.5.0');
  assert.match(plugins[0].tooltip, /1 older cached version also on disk/);
  assert.deepEqual(plugins[0].children.map((c) => c.label), ['from-15']);

  // Equal mtime tie breaks numerically (1.10.0 beats 1.9.0)
  writeFile(cacheDir, 'acme/tied/1.9.0/rules/r9.mdc', 'R9.\n');
  const t9 = writeFile(cacheDir, 'acme/tied/1.9.0/.cache-complete', '');
  writeFile(cacheDir, 'acme/tied/1.10.0/rules/r10.mdc', 'R10.\n');
  const t10 = writeFile(cacheDir, 'acme/tied/1.10.0/.cache-complete', '');
  const sameTime = new Date(1_700_000_200_000);
  fs.utimesSync(t9, sameTime, sameTime);
  fs.utimesSync(t10, sameTime, sameTime);
  const tiedOther = scan([], home).find((g) => g.label === 'Other plugins');
  const tied = tiedOther.children.find((c) => c.kind === 'plugin' && c.label === 'tied');
  assert.equal(tied.description, 'cached \u00b7 acme \u00b7 v1.10.0');
});

test('other plugins: Claude Code plugins resolve user, project, local, and multi-root settings', (t) => {
  const { root, home } = fixture(t);
  const wsA = path.join(root, 'ws-a');
  const wsB = path.join(root, 'ws-b');
  fs.mkdirSync(wsA);
  fs.mkdirSync(wsB);

  const userDir = path.join(root, 'claude-user');
  const projDir = path.join(root, 'claude-proj');
  const projDirB = path.join(root, 'claude-proj-b');
  const localDir = path.join(root, 'claude-local');
  writeFile(userDir, 'commands/u.md', 'User cmd.\n');
  writeFile(projDir, 'commands/p.md', 'Proj cmd.\n');
  writeFile(projDirB, 'commands/pb.md', 'Proj B cmd.\n');
  writeFile(localDir, 'commands/l.md', 'Local cmd.\n');

  // On Windows, flip drive letter case in projectPath to verify case-insensitive drive normalization
  const wsAPathForJson =
    process.platform === 'win32'
      ? wsA.replace(/^[A-Z]:/, (d) => d.toLowerCase())
      : wsA;

  writeFile(
    home,
    '.claude/plugins/installed_plugins.json',
    JSON.stringify({
      plugins: {
        'user-plug@m': [{ scope: 'user', installPath: userDir }],
        'proj-plug@m': [
          { scope: 'project', projectPath: wsAPathForJson, installPath: projDir },
          { scope: 'project', projectPath: wsB, installPath: projDirB },
        ],
        'disabled-plug@m': [{ scope: 'user', installPath: localDir }],
        'missing-plug@m': [{ scope: 'user', installPath: path.join(root, 'does-not-exist') }],
      },
    }),
  );
  writeFile(
    home,
    '.claude/settings.json',
    JSON.stringify({ enabledPlugins: { 'user-plug@m': true, 'disabled-plug@m': true, 'missing-plug@m': true } }),
  );
  writeFile(
    wsA,
    '.claude/settings.json',
    JSON.stringify({ enabledPlugins: { 'proj-plug@m': false } }),
  );
  writeFile(
    wsA,
    '.claude/settings.local.json',
    JSON.stringify({ enabledPlugins: { 'proj-plug@m': true } }),
  );
  writeFile(
    wsB,
    '.claude/settings.json',
    JSON.stringify({ enabledPlugins: { 'disabled-plug@m': false, 'proj-plug@m': true } }),
  );

  const groups = scan([{ id: 'a', name: 'ws-a', dir: wsA }, { id: 'b', name: 'ws-b', dir: wsB }], home);
  const other = groups.find((g) => g.label === 'Other plugins');
  assert.ok(other);
  assert.ok(other.children.some((c) => c.id === 'claudeImport'));
  const plugins = other.children.filter((c) => c.kind === 'plugin');
  assert.deepEqual(
    plugins.map((p) => p.label),
    ['proj-plug@m', 'user-plug@m'],
  );
  // First workspace wins on a two-workspace tie for the same pluginId
  assert.equal(plugins[0].dir, projDir);

  // Malformed installed_plugins.json is skipped cleanly
  writeFile(home, '.claude/plugins/installed_plugins.json', '{ bad json');
  const groups2 = scan([{ id: 'a', name: 'ws-a', dir: wsA }], home);
  assert.equal(groups2.find((g) => g.label === 'Other plugins'), undefined);
});

test('other plugins: MCP secrets and malformed frontmatter never leak into scan output', (t) => {
  const { home } = fixture(t);
  const secret = 'OTHER_PLUGIN_SECRET_SENTINEL';
  const localDir = path.join(home, '.cursor', 'plugins', 'local', 'sec');
  writeFile(
    localDir,
    '.cursor-plugin/plugin.json',
    JSON.stringify({
      name: 'sec',
      mcpServers: {
        inlineSrv: { command: 'node', args: [secret], url: `https://${secret}.test`, env: { TOKEN: secret } },
      },
    }),
  );
  writeFile(localDir, '.mcp.json', `{ "mcpServers": { "bad": "${secret}" `);
  writeFile(localDir, 'rules/broken.mdc', `---\nname: "${secret}\n---\n`);

  const groups = scan([], home);
  const serialized = JSON.stringify(groups);
  assert.ok(!serialized.includes(secret));
  const other = groups.find((g) => g.label === 'Other plugins');
  const sec = other.children.find((c) => c.kind === 'plugin');
  assert.ok(sec.children.some((c) => c.kind === 'mcp' && c.label === 'inlineSrv'));
  assert.ok(sec.children.some((c) => c.kind === 'mcp' && c.error === 'Invalid MCP configuration'));
  assert.ok(sec.children.some((c) => c.kind === 'rule' && c.error === 'Invalid frontmatter'));
});

test('other plugins: match marks team name clashes recursively and skips hooks name-matching', (t) => {
  const { root, home } = fixture(t);
  const team = path.join(root, 'team');
  makePlugin(team, 'work', {
    skills: ['code-review'],
    rules: ['style.mdc'],
    extra: {
      'commands/check.md': 'Check.\n',
      'agents/helper.md': '---\nname: helper\n---\nHelp.\n',
      'mcp.json': JSON.stringify({ mcpServers: { srv: { command: 'node' } } }),
      'hooks/hooks.json': JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo team' }] } }),
    },
  });
  const catalog = readCatalog(team);
  const plugin = catalog.plugins[0];
  plugin.name = 'team:work';

  const localDir = path.join(home, '.cursor', 'plugins', 'local', 'loc');
  writeFile(localDir, 'skills/code-review/SKILL.md', skill());
  writeFile(localDir, 'rules/style.mdc', 'Style.\n');
  writeFile(localDir, 'commands/check.md', 'Check.\n');
  writeFile(localDir, 'agents/helper.md', '---\nname: helper\n---\nHelp.\n');
  writeFile(localDir, 'mcp.json', JSON.stringify({ mcpServers: { srv: { command: 'node' } } }));
  writeFile(localDir, 'hooks/hooks.json', JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo local' }] } }));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(path.join(team, 'work', 'skills', 'code-review'), path.join(localDir, 'skills', 'linked-team'), linkType);

  const groups = scan([], home);
  const other = groups.find((g) => g.label === 'Other plugins');
  const loc = other.children.find((c) => c.kind === 'plugin');
  const cmdChild = plugin.children.find((c) => c.kind === 'command');
  const marks = match(groups, catalog, effective(catalog, { enabled: [plugin.name], excluded: [cmdChild.id] }, []), new Map());

  for (const kind of ['rule', 'skill', 'agent', 'mcp']) {
    const row = loc.children.find((c) => c.kind === kind && c.label !== 'linked-team');
    assert.deepEqual(marks.get(row.id), { enabled: [plugin.name], linked: [] });
  }
  const cmdRow = loc.children.find((c) => c.kind === 'command');
  assert.equal(marks.get(cmdRow.id), undefined, 'excluded team item does not produce a name mark');
  const linkedRow = loc.children.find((c) => c.label === 'linked-team');
  assert.deepEqual(marks.get(linkedRow.id), { enabled: [plugin.name], linked: [plugin.name] });
  const hooksRow = loc.children.find((c) => c.kind === 'hooks');
  assert.equal(marks.get(hooksRow.id), undefined);
  assert.equal(marks.get(hooksRow.children[0].id), undefined);

  const disabledMarks = match(groups, catalog, effective(catalog, {}, []), new Map());
  assert.deepEqual(disabledMarks.get(linkedRow.id), { enabled: [], linked: [plugin.name] });
  assert.equal(disabledMarks.get(loc.children.find((c) => c.kind === 'rule').id), undefined);
});

test('other plugins: maxFolders budget caps plugin scanning and skips bundled scripts trees', (t) => {
  const { home } = fixture(t);
  writeFile(home, '.cursor/plugins/local/p1/rules/a/b/c/r.mdc', 'R.\n');
  const groups = scan([], home, false, { maxFolders: 3 });
  assert.ok(groups.some((g) => g.id === 'budget' && g.label.includes('Stopped after 3 folders')));

  // Nested scripts/node_modules folders are skipped and do not walk or trip the budget
  const { home: scriptHome } = fixture(t);
  writeFile(scriptHome, '.cursor/plugins/local/big/skills/s/SKILL.md', skill());
  for (let i = 0; i < 30; i++) {
    writeFile(scriptHome, `.cursor/plugins/local/big/scripts/node_modules/pkg-${i}/sub/index.js`, 'module.exports = 1;\n');
    writeFile(scriptHome, `.cursor/plugins/local/big/skills/s/scripts/node_modules/pkg-${i}/index.js`, 'module.exports = 1;\n');
  }
  const scriptGroups = scan([], scriptHome, false, { maxFolders: 20 });
  assert.equal(scriptGroups.find((g) => g.id === 'budget'), undefined);
  const big = scriptGroups.find((g) => g.label === 'Other plugins').children.find((c) => c.kind === 'plugin');
  assert.deepEqual(big.children.map((c) => c.label), ['s']);
});

test('other plugins: scan reads each external plugin item file once and handles edge cases', (t) => {
  const { home } = fixture(t);
  const p = path.join(home, '.cursor', 'plugins', 'local', 'edge');
  writeFile(p, 'skills/good-skill/SKILL.md', skill('name: Good Skill\n'));
  writeFile(p, 'skills/bad-skill/SKILL.md', '---\ndescription: Bad: yaml\n---\nBody\n');
  writeFile(p, 'rules/good-rule.mdc', '---\nglobs: "*.ts"\n---\nBody\n');
  writeFile(p, 'rules/bad-rule.mdc', '---\ndescription: Bad: yaml\n---\nBody\n');
  writeFile(p, 'commands/empty.md', '   \n\t\n');
  writeFile(p, 'commands/broken-fm.md', '---\ndescription: Bad: yaml\n---\nRun this\n');
  writeFile(p, 'agents/no-fm.md', 'Just body\n');
  writeFile(p, 'agents/empty-body.md', '---\nname: Empty\ndescription: Empty\n---\n   \n');
  writeFile(p, 'agents/bad-fm.md', '---\ndescription: Bad: yaml\n---\nBody\n');
  writeFile(p, 'agents/unknown-fm.md', '---\nname: Unk\n? complex\n: val\n---\nBody\n');
  const unreadableFile = writeFile(p, 'skills/unreadable/SKILL.md', skill());

  const counts = new Map();
  const origReadFileSync = fs.readFileSync;
  fs.readFileSync = function spy(file, ...args) {
    const key = String(file);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (key === unreadableFile) {
      const err = new Error('EACCES');
      err.code = 'EACCES';
      throw err;
    }
    return origReadFileSync.call(this, file, ...args);
  };
  t.after(() => {
    fs.readFileSync = origReadFileSync;
  });

  const groups = scan([], home, false);
  const plugin = groups.find((g) => g.label === 'Other plugins').children.find((c) => c.label === 'edge');
  assert.ok(plugin);

  const byRel = new Map(plugin.children.map((c) => [c.rel, c]));
  assert.equal(byRel.get('skills/good-skill/SKILL.md').trigger, 'Agent decides');
  assert.equal(byRel.get('skills/bad-skill/SKILL.md').error, 'Invalid frontmatter');
  assert.equal(byRel.get('skills/unreadable/SKILL.md').error, 'Could not read file');
  assert.equal(byRel.get('rules/good-rule.mdc').trigger, 'Matching files');
  assert.equal(byRel.get('rules/bad-rule.mdc').error, 'Invalid frontmatter');
  assert.equal(byRel.has('commands/empty.md'), false);
  assert.equal(byRel.get('commands/broken-fm.md').trigger, 'Manual');
  assert.equal(byRel.has('agents/no-fm.md'), false);
  assert.equal(byRel.has('agents/empty-body.md'), false);
  assert.equal(byRel.get('agents/bad-fm.md').error, 'Invalid frontmatter');
  assert.equal(byRel.get('agents/unknown-fm.md').label, 'Unk');
  assert.equal(byRel.get('agents/unknown-fm.md').trigger, undefined);

  for (const rel of [
    'skills/good-skill/SKILL.md',
    'skills/bad-skill/SKILL.md',
    'skills/unreadable/SKILL.md',
    'rules/good-rule.mdc',
    'rules/bad-rule.mdc',
    'commands/empty.md',
    'commands/broken-fm.md',
    'agents/no-fm.md',
    'agents/empty-body.md',
    'agents/bad-fm.md',
    'agents/unknown-fm.md',
  ]) {
    assert.equal(counts.get(path.join(p, rel)), 1, `expected single read for ${rel}`);
  }
});

test('outside.match uses child.meta without re-reading team files and falls back for synthetic children', (t) => {
  const { root, home } = fixture(t);
  const teamRepo = path.join(root, 'team');
  makePlugin(teamRepo, 'review', {
    skills: ['code-review'],
    rules: ['style.mdc'],
    extra: { 'agents/reviewer.md': agent('reviewer') },
  });
  const teamSkill = path.join(teamRepo, 'review', 'skills', 'code-review', 'SKILL.md');
  writeFile(home, '.cursor/skills/code-review/SKILL.md', skill('name: code-review\n'));
  writeFile(home, '.cursor/agents/reviewer.md', agent('reviewer'));

  const catalog = readCatalog(teamRepo);
  const eff = effective(catalog, { enabled: ['review'] }, []);
  const groups = scan([], home, false);

  const readPaths = [];
  const origReadFileSync = fs.readFileSync;
  fs.readFileSync = function spy(file, ...args) {
    readPaths.push(String(file));
    return origReadFileSync.call(this, file, ...args);
  };
  t.after(() => {
    fs.readFileSync = origReadFileSync;
  });

  const marks = match(groups, catalog, eff, new Map());
  assert.ok(marks.size >= 2);
  assert.equal(
    readPaths.some((p) => p.startsWith(teamRepo)),
    false,
  );

  // Synthetic child without meta still falls back to reading child.file
  const syntheticCatalog = {
    plugins: [
      {
        name: 'review',
        children: [{ id: 'review/skills/code-review', kind: 'skill', name: 'code-review', file: teamSkill }],
      },
    ],
  };
  const syntheticEff = effective(syntheticCatalog, { enabled: ['review'] }, []);
  const syntheticMarks = match(groups, syntheticCatalog, syntheticEff, new Map());
  assert.ok(syntheticMarks.size >= 1);
  assert.ok(readPaths.includes(teamSkill));
});
