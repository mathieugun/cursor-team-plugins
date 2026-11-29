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
  const marks = marked(effective(catalog, user, [subagent.id]));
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
