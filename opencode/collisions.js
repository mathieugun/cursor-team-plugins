'use strict';

// Per-project OpenCode local item discovery and deterministic collision resolution.
// Built-ins and personal/project OpenCode items always win over team plugin items.

const fs = require('fs');
const os = require('os');
const path = require('path');
const checks = require('../lib/checks');
const { frontmatterField } = require('../lib/frontmatter');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readJsoncFile(file) {
  const text = readText(file);
  if (text === null) {
    return null;
  }
  try {
    const parsed = checks.parseJsonc(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function managedConfigDir(platform = process.platform, env = process.env) {
  if (platform === 'darwin') {
    return '/Library/Application Support/opencode';
  }
  if (platform === 'win32') {
    return path.join(env.ProgramData || 'C:\\ProgramData', 'opencode');
  }
  return '/etc/opencode';
}

function ancestorDirs(projectDir) {
  if (!projectDir) {
    return [];
  }
  const out = [];
  let cur = path.resolve(projectDir);
  for (let i = 0; i < 128; i++) {
    out.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) {
      break;
    }
    cur = parent;
  }
  return out;
}

function walkMarkdownFiles(base, maxDepth = 16) {
  const out = [];
  if (!isDir(base)) {
    return out;
  }
  const visit = (dir, depth) => {
    if (depth > maxDepth) {
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        visit(full, depth + 1);
      } else if ((e.isFile() || e.isSymbolicLink()) && isFile(full) && e.name.toLowerCase().endsWith('.md')) {
        out.push(full);
      }
    }
  };
  visit(base, 0);
  return out;
}

function addSkillFromFile(skills, skillFile, fallbackName) {
  const text = readText(skillFile);
  if (text === null) {
    return;
  }
  const fmName = frontmatterField(text, 'name').trim();
  const name = fmName || fallbackName;
  if (name) {
    skills.add(name);
  }
}

function scanSkillsDir(skills, dir) {
  if (!isDir(dir)) {
    return;
  }
  const rootSkill = path.join(dir, 'SKILL.md');
  if (isFile(rootSkill)) {
    addSkillFromFile(skills, rootSkill, path.basename(dir));
  }
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const sub = path.join(dir, e.name);
    if (!isDir(sub)) {
      continue;
    }
    const file = path.join(sub, 'SKILL.md');
    if (isFile(file)) {
      addSkillFromFile(skills, file, e.name);
    }
  }
}

function scanOpenCodeConfigDir(result, dir, { includeCommandsAndAgents = true } = {}) {
  if (!isDir(dir)) {
    return;
  }
  for (const sub of ['skill', 'skills']) {
    scanSkillsDir(result.skills, path.join(dir, sub));
  }
  if (!includeCommandsAndAgents) {
    return;
  }
  for (const sub of ['command', 'commands']) {
    const base = path.join(dir, sub);
    for (const file of walkMarkdownFiles(base)) {
      const rel = path.relative(base, file).split(path.sep).join('/');
      const name = rel.replace(/\.md$/i, '');
      if (name) {
        result.commands.add(name);
      }
    }
  }
  for (const sub of ['agent', 'agents']) {
    const base = path.join(dir, sub);
    for (const file of walkMarkdownFiles(base)) {
      const rel = path.relative(base, file).split(path.sep).join('/');
      const fallback = rel.replace(/\.md$/i, '');
      const text = readText(file);
      const fmName = text === null ? '' : frontmatterField(text, 'name').trim();
      const name = fmName || fallback;
      if (name) {
        result.agents.add(name);
      }
    }
  }
  for (const sub of ['mode', 'modes']) {
    const base = path.join(dir, sub);
    if (!isDir(base)) {
      continue;
    }
    let entries;
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.name.toLowerCase().endsWith('.md')) {
        continue;
      }
      const file = path.join(base, e.name);
      if (!isFile(file)) {
        continue;
      }
      const fallback = e.name.replace(/\.md$/i, '');
      const text = readText(file);
      const fmName = text === null ? '' : frontmatterField(text, 'name').trim();
      const name = fmName || fallback;
      if (name) {
        result.agents.add(name);
      }
    }
  }
}

function scanConfigFile(result, file) {
  const obj = readJsoncFile(file);
  if (!obj) {
    return;
  }
  const baseDir = path.dirname(file);
  if (Array.isArray(obj.skills)) {
    for (const entry of obj.skills) {
      const rawPath = typeof entry === 'string' ? entry : isPlainObject(entry) && typeof entry.path === 'string' ? entry.path : '';
      if (!rawPath) {
        continue;
      }
      const target = path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir, rawPath);
      if (isFile(target) && path.basename(target).toLowerCase() === 'skill.md') {
        addSkillFromFile(result.skills, target, path.basename(path.dirname(target)));
      } else if (isDir(target)) {
        scanSkillsDir(result.skills, target);
      }
    }
  } else if (isPlainObject(obj.skills)) {
    if (Array.isArray(obj.skills.paths)) {
      for (const rawPath of obj.skills.paths) {
        if (typeof rawPath !== 'string' || !rawPath) {
          continue;
        }
        const target = path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir, rawPath);
        if (isFile(target) && path.basename(target).toLowerCase() === 'skill.md') {
          addSkillFromFile(result.skills, target, path.basename(path.dirname(target)));
        } else if (isDir(target)) {
          scanSkillsDir(result.skills, target);
        }
      }
    }
  }
  for (const key of ['commands', 'command']) {
    if (isPlainObject(obj[key])) {
      for (const name of Object.keys(obj[key])) {
        if (name) {
          result.commands.add(name);
        }
      }
    }
  }
  for (const key of ['agents', 'agent']) {
    if (isPlainObject(obj[key])) {
      for (const name of Object.keys(obj[key])) {
        if (name) {
          result.agents.add(name);
        }
      }
    }
  }
}

function discoverLocalItems({
  projectDir = '',
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  managedDir = null,
} = {}) {
  const result = {
    skills: new Set(),
    commands: new Set(),
    agents: new Set(),
  };

  const managed = managedDir || managedConfigDir(platform, env);
  if (managed) {
    scanOpenCodeConfigDir(result, managed, { includeCommandsAndAgents: true });
    scanConfigFile(result, path.join(managed, 'opencode.json'));
    scanConfigFile(result, path.join(managed, 'opencode.jsonc'));
  }

  const xdgConfig = (typeof env.XDG_CONFIG_HOME === 'string' && env.XDG_CONFIG_HOME.trim()) || path.join(home, '.config');
  const globalConfig = path.join(xdgConfig, 'opencode');
  scanOpenCodeConfigDir(result, globalConfig, { includeCommandsAndAgents: true });
  scanConfigFile(result, path.join(globalConfig, 'opencode.json'));
  scanConfigFile(result, path.join(globalConfig, 'opencode.jsonc'));
  // the folder or the file that the environment names: an agent of the same name would be merged with the team's
  if (env.OPENCODE_CONFIG_DIR) {
    scanOpenCodeConfigDir(result, env.OPENCODE_CONFIG_DIR, { includeCommandsAndAgents: true });
    scanConfigFile(result, path.join(env.OPENCODE_CONFIG_DIR, 'opencode.json'));
    scanConfigFile(result, path.join(env.OPENCODE_CONFIG_DIR, 'opencode.jsonc'));
  }
  if (env.OPENCODE_CONFIG) {
    scanConfigFile(result, env.OPENCODE_CONFIG);
  }

  for (const compat of ['.claude', '.agents']) {
    scanOpenCodeConfigDir(result, path.join(home, compat), { includeCommandsAndAgents: false });
  }

  for (const ancestor of ancestorDirs(projectDir)) {
    scanOpenCodeConfigDir(result, path.join(ancestor, '.opencode'), { includeCommandsAndAgents: true });
    scanOpenCodeConfigDir(result, path.join(ancestor, '.claude'), { includeCommandsAndAgents: false });
    scanOpenCodeConfigDir(result, path.join(ancestor, '.agents'), { includeCommandsAndAgents: false });
    scanConfigFile(result, path.join(ancestor, 'opencode.json'));
    scanConfigFile(result, path.join(ancestor, 'opencode.jsonc'));
    scanConfigFile(result, path.join(ancestor, '.opencode', 'opencode.json'));
    scanConfigFile(result, path.join(ancestor, '.opencode', 'opencode.jsonc'));
  }

  return result;
}

function toSet(value) {
  if (!value) {
    return new Set();
  }
  return value instanceof Set ? value : new Set(value);
}

const PLURAL_KIND = {
  skill: 'skills',
  command: 'commands',
  agent: 'agents',
  mcp: 'servers',
};

function resolveCollisions({ items = [], builtins = {}, local = {} } = {}) {
  const builtinSets = {
    skills: toSet(builtins.skills),
    commands: toSet(builtins.commands),
    agents: toSet(builtins.agents),
    servers: toSet(builtins.servers),
  };
  const localSets = {
    skills: toSet(local.skills),
    commands: toSet(local.commands),
    agents: toSet(local.agents),
    servers: toSet(local.servers),
  };
  const teamWinners = {
    skills: new Map(),
    commands: new Map(),
    agents: new Map(),
    servers: new Map(),
  };
  const active = {
    skills: [],
    rules: [],
    commands: [],
    agents: [],
    servers: [],
  };
  const collisions = new Map();

  for (const item of items) {
    if (item.kind === 'rule') {
      active.rules.push(item);
      continue;
    }
    const plural = PLURAL_KIND[item.kind];
    if (!plural) {
      continue;
    }
    const name = item.openCodeName || item.name;
    // OpenCode has no server of its own: the names in its editor are those of the user and the project
    if (builtinSets[plural].has(name) && plural !== 'servers') {
      collisions.set(item.id, { kind: 'builtin', name, winner: 'OpenCode built-in' });
      continue;
    }
    if (localSets[plural].has(name) || (plural === 'servers' && builtinSets[plural].has(name))) {
      collisions.set(item.id, { kind: 'local', name, winner: 'personal/project OpenCode item' });
      continue;
    }
    const prev = teamWinners[plural].get(name);
    if (prev) {
      collisions.set(item.id, { kind: 'team', name, winner: prev.id });
      continue;
    }
    teamWinners[plural].set(name, item);
    active[plural].push(item);
  }

  return { active, collisions };
}

module.exports = {
  managedConfigDir,
  ancestorDirs,
  discoverLocalItems,
  resolveCollisions,
};
