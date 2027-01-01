'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const collisions = require('../opencode/collisions');
const { tmpDir, rmDir, writeFile } = require('./helpers');

test('discoverLocalItems scans project ancestors, global XDG, compat dirs, and managed dir', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));

  const home = path.join(root, 'home');
  const xdg = path.join(root, 'xdg');
  const managed = path.join(root, 'managed');
  const workspace = path.join(root, 'workspace');
  const project = path.join(workspace, 'packages', 'app');

  // Managed dir
  writeFile(managed, 'skills/managed-skill/SKILL.md', '---\nname: managed-skill\n---\nbody');
  writeFile(managed, 'commands/managed-cmd.md', '---\n---\ncmd');
  writeFile(managed, 'mode/managed-mode.md', '---\nname: mode-agent\n---\nsys');

  // Global XDG opencode dir
  writeFile(xdg, 'opencode/skill/global-skill/SKILL.md', '---\n---\nbody');
  writeFile(xdg, 'opencode/command/sub/global-cmd.md', '---\n---\ncmd');
  writeFile(xdg, 'opencode/agent/global-agent.md', '---\n---\nsys');
  writeFile(xdg, 'opencode/opencode.jsonc', '{\n  // comment\n  "commands": { "jsonc-cmd": {} },\n  "agents": { "jsonc-agent": {}, },\n}');

  // Compat home dirs
  writeFile(home, '.claude/skills/claude-skill/SKILL.md', '---\nname: claude-named\n---\nbody');
  writeFile(home, '.agents/skills/home-agent-skill/SKILL.md', '---\n---\nbody');

  // Workspace ancestor
  writeFile(workspace, '.opencode/skills/ws-skill/SKILL.md', '---\n---\nbody');
  writeFile(workspace, '.opencode/modes/ws-mode.md', '---\n---\nsys');
  writeFile(workspace, 'extra-skills/from-json/SKILL.md', '---\n---\nbody');
  writeFile(workspace, 'opencode.json', JSON.stringify({
    skills: ['./extra-skills'],
    command: { 'ws-json-cmd': {} },
    agent: { 'ws-json-agent': {} },
  }));

  // Project dir
  writeFile(project, '.claude/skills/proj-claude/SKILL.md', '---\n---\nbody');
  writeFile(project, '.agents/skills/proj-agents/SKILL.md', '---\n---\nbody');
  writeFile(project, '.opencode/commands/proj-cmd.md', '---\n---\ncmd');
  writeFile(project, '.opencode/agents/proj-agent.md', '---\nname: proj-agent-named\n---\nsys');

  const local = collisions.discoverLocalItems({
    projectDir: project,
    env: { XDG_CONFIG_HOME: xdg },
    home,
    platform: 'linux',
    managedDir: managed,
  });

  for (const s of ['managed-skill', 'global-skill', 'claude-skill', 'home-agent-skill', 'ws-skill', 'from-json', 'proj-claude', 'proj-agents']) {
    assert.ok(local.skills.has(s), `missing skill ${s}`);
  }
  assert.ok(!local.skills.has('claude-named'), 'the `name:` of a skill is no ID');
  for (const c of ['managed-cmd', 'sub/global-cmd', 'jsonc-cmd', 'ws-json-cmd', 'proj-cmd']) {
    assert.ok(local.commands.has(c), `missing command ${c}`);
  }
  for (const a of ['mode-agent', 'global-agent', 'jsonc-agent', 'ws-mode', 'ws-json-agent', 'proj-agent-named']) {
    assert.ok(local.agents.has(a), `missing agent ${a}`);
  }
});

// The IDs that OpenCode 2.7.0 gave to these files (request 109).
test('the skills of a source are found and named as OpenCode does', (t) => {
  const home = tmpDir();
  t.after(() => rmDir(home));
  const skills = path.join(home, '.config/opencode/skills');
  for (const file of [
    'quick-review/SKILL.md', 'teams/release/SKILL.md', 'flat.md', '1/2/3/4/5/six/SKILL.md',
    // none of these is one
    'quick-review/inner/SKILL.md', 'teams/loose.md', 'upper.MD', '1/2/3/4/5/6/seven/SKILL.md', '.hidden/SKILL.md', 'node_modules/nm/SKILL.md', 'low/skill.md',
  ]) {
    writeFile(skills, file, '---\nname: Some label\n---\nx\n');
  }
  const project = path.join(home, 'project');
  writeFile(project, '.claude/skills/SKILL.md', 'x'); // the folder is itself a skill
  writeFile(project, '.claude/skills/below/SKILL.md', 'x');
  // a file named in the settings, in both forms of the list
  for (const [file, list] of [['opencode.json', ['./one/SKILL.md']], ['opencode.jsonc', { paths: ['./two/SKILL.md'] }]]) {
    writeFile(project, file, JSON.stringify({ skills: list }));
  }
  for (const name of ['one', 'two']) {
    writeFile(project, `${name}/SKILL.md`, '---\nname: Some label\n---\nx\n');
  }
  const found = collisions.discoverLocalItems({ projectDir: project, env: {}, home, platform: 'linux', managedDir: path.join(home, 'managed') }).skills;
  assert.deepEqual([...found].sort(), ['flat', 'one', 'quick-review', 'release', 'six', 'skills', 'two']);
});

test('a name of the user\'s is theirs, also when OpenCode lists it beside its own', () => {
  const items = [{ id: 'r:p/skills/mine', kind: 'skill', name: 'mine', openCodeName: 'mine' }];
  const { collisions: found } = collisions.resolveCollisions({ items, builtins: { skills: ['mine'] }, local: { skills: ['mine'] } });
  assert.equal(found.get(items[0].id).winner, 'personal/project OpenCode item');
});

test('resolveCollisions prioritizes local > built-ins > deterministic team order; rules never collide', () => {
  const items = [
    { id: 'r1:p1/skills/s-builtin', kind: 'skill', name: 's-builtin', openCodeName: 's-builtin' },
    { id: 'r1:p1/skills/s-local', kind: 'skill', name: 's-local', openCodeName: 's-local' },
    { id: 'r1:p1/skills/s-team', kind: 'skill', name: 's-team', openCodeName: 's-team' },
    { id: 'r2:p1/skills/s-team', kind: 'skill', name: 's-team', openCodeName: 's-team' },
    { id: 'r1:p1/rules/shared.mdc', kind: 'rule', name: 'shared', openCodeName: 'shared' },
    { id: 'r2:p1/rules/shared.mdc', kind: 'rule', name: 'shared', openCodeName: 'shared' },
    { id: 'r1:p1/commands/deploy', kind: 'command', name: 'deploy', openCodeName: 'deploy' },
    { id: 'r2:p1/commands/deploy', kind: 'command', name: 'deploy', openCodeName: 'deploy' },
  ];

  const { active, collisions: cols } = collisions.resolveCollisions({
    items,
    builtins: { skills: ['s-builtin'] },
    local: { skills: ['s-local'] },
  });

  assert.deepEqual(active.skills.map((i) => i.id), ['r1:p1/skills/s-team']);
  assert.deepEqual(active.commands.map((i) => i.id), ['r1:p1/commands/deploy']);
  assert.deepEqual(active.rules.map((i) => i.id), ['r1:p1/rules/shared.mdc', 'r2:p1/rules/shared.mdc']);

  assert.deepEqual(cols.get('r1:p1/skills/s-builtin'), {
    kind: 'builtin',
    name: 's-builtin',
    winner: 'OpenCode built-in',
  });
  assert.deepEqual(cols.get('r1:p1/skills/s-local'), {
    kind: 'local',
    name: 's-local',
    winner: 'personal/project OpenCode item',
  });
  assert.deepEqual(cols.get('r2:p1/skills/s-team'), {
    kind: 'team',
    name: 's-team',
    winner: 'r1:p1/skills/s-team',
  });
  assert.deepEqual(cols.get('r2:p1/commands/deploy'), {
    kind: 'team',
    name: 'deploy',
    winner: 'r1:p1/commands/deploy',
  });
});

test('agents of the config folder and file that the environment names, and of a .opencode/opencode.json, are found', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const project = path.join(root, 'workspace', 'app');
  writeFile(root, 'dir/agents/in-dir.md', '---\n---\nx');
  writeFile(root, 'dir/opencode.json', '{ "agents": { "dir-json": {} } }');
  const file = writeFile(root, 'one.jsonc', '{ "agents": { "one-file": {}, } }');
  writeFile(root, 'workspace/.opencode/opencode.json', '{ "agents": { "above": {} } }');
  writeFile(project, '.opencode/opencode.jsonc', '{ "agents": { "here": {} } }');
  const find = (env) => [...collisions.discoverLocalItems({
    projectDir: project, env: { XDG_CONFIG_HOME: path.join(root, 'none'), ...env }, home: path.join(root, 'home'), platform: 'linux', managedDir: path.join(root, 'none'),
  }).agents.keys()].sort();
  assert.deepEqual(find({ OPENCODE_CONFIG_DIR: path.join(root, 'dir'), OPENCODE_CONFIG: file }), ['above', 'dir-json', 'here', 'in-dir', 'one-file']);
  assert.deepEqual(find({}), ['above', 'here']);
});
