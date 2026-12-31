'use strict';

const fs = require('fs');
const path = require('path');
const { noteReadError } = require('./strictRead');

const DEFAULT_FILE = 'hooks/hooks.json';
const MANIFEST_FILES = ['.cursor-plugin/plugin.json', '.claude-plugin/plugin.json', 'plugin.json'];
const MAX_CONFIG_BYTES = 10 * 1024 * 1024;
const EVENTS = new Set([
  'beforeShellExecution', 'beforeMCPExecution', 'afterShellExecution', 'afterMCPExecution', 'beforeReadFile',
  'afterFileEdit', 'beforeTabFileRead', 'afterTabFileEdit', 'stop', 'beforeSubmitPrompt', 'afterAgentResponse',
  'afterAgentThought', 'sessionStart', 'sessionEnd', 'preCompact', 'subagentStart', 'subagentStop', 'preToolUse',
  'postToolUse', 'postToolUseFailure', 'workspaceOpen',
]);
const CLAUDE_EVENTS = new Map([
  ['PreToolUse', 'preToolUse'], ['PostToolUse', 'postToolUse'], ['UserPromptSubmit', 'beforeSubmitPrompt'],
  ['Stop', 'stop'], ['SubagentStop', 'subagentStop'], ['SessionStart', 'sessionStart'], ['SessionEnd', 'sessionEnd'],
  ['PreCompact', 'preCompact'],
]);

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value) => typeof value === 'string';
const optional = (value, valid) => value === undefined || valid(value);
const nonblank = (value) => string(value) && value.trim() !== '';
const positiveInteger = (value) => Number.isInteger(value) && value > 0;
const validTimeout = (value) => typeof value === 'number' && value > 0;

function validMatcher(value) {
  if (!string(value)) {
    return false;
  }
  if (value === '*') {
    return true;
  }
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

function validHook(hook) {
  if (!object(hook)) {
    return false;
  }
  const validBody = hook.type === 'prompt'
    ? nonblank(hook.prompt) && optional(hook.model, nonblank)
    : optional(hook.type, (type) => type === 'command') && string(hook.command);
  return validBody && optional(hook.matcher, validMatcher) && optional(hook.timeout, validTimeout)
    && optional(hook.loop_limit, (value) => value === null || positiveInteger(value))
    && optional(hook.failClosed, (value) => typeof value === 'boolean');
}

// Cursor converts the nested format before validating it. Only the event names are needed here.
function claudeEvents(table) {
  const events = [];
  for (const [source, groups] of Object.entries(table)) {
    const event = CLAUDE_EVENTS.get(source);
    if (!event || !Array.isArray(groups)) {
      continue;
    }
    let found = false;
    for (const group of groups) {
      if (!object(group) || !Array.isArray(group.hooks)) {
        return [];
      }
      if ((event === 'preToolUse' || event === 'postToolUse') && group.matcher && group.matcher !== '*') {
        if (!string(group.matcher)) {
          return [];
        }
        // Cursor drops unsupported tools and maps tool names before checking the resulting regex.
        const matcher = group.matcher.split('|').map((tool) => tool.trim()).filter((tool) => tool !== 'Glob')
          .map((tool) => {
            const parts = tool.split('__');
            if (parts[0] === 'mcp' && parts.length >= 3) {
              return `MCP:${parts.slice(2).join('__')}`;
            }
            return tool;
          }).join('|');
        if (matcher === '') {
          continue;
        }
        if (!validMatcher(matcher)) {
          return [];
        }
      }
      for (const hook of group.hooks) {
        if (!object(hook)) {
          return [];
        }
        const hasBody = hook.type === 'prompt' ? Boolean(hook.prompt)
          : Boolean(hook.command) && (hook.args == null || (Array.isArray(hook.args) && hook.args.every(string)));
        if (!hasBody) {
          continue;
        }
        if (!(hook.type === 'prompt' ? nonblank(hook.prompt) : string(hook.command)) || !optional(hook.timeout, validTimeout)) {
          return [];
        }
        found = true;
      }
    }
    if (found) {
      events.push(event);
    }
  }
  return events;
}

function eventNames(config) {
  if (!object(config) || !object(config.hooks)) {
    return [];
  }
  // The first recognizable entry determines which of the two formats Cursor validates.
  for (const entries of Object.values(config.hooks)) {
    const first = Array.isArray(entries) && entries[0];
    if (!object(first)) {
      continue;
    }
    if (Array.isArray(first.hooks)) {
      return claudeEvents(config.hooks).sort();
    }
    if ('command' in first || 'prompt' in first || 'type' in first) {
      const table = Object.entries(config.hooks);
      if (!positiveInteger(config.version) || !table.every(([event, hooks]) =>
        EVENTS.has(event) && Array.isArray(hooks) && hooks.every(validHook))) {
        return [];
      }
      return table.filter(([, hooks]) => hooks.length > 0).map(([event]) => event).sort();
    }
  }
  return [];
}

function within(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// Normalises a manifest-declared relative path, or returns null when it leaves the plugin folder or is not a string.
function normalizeDeclaredPath(raw) {
  if (
    typeof raw !== 'string' ||
    raw.includes('..') ||
    raw.includes('://') ||
    path.isAbsolute(raw) ||
    path.posix.isAbsolute(raw) ||
    path.win32.parse(raw).root !== ''
  ) {
    return null;
  }
  const norm = raw.replace(/^\.\//, '').replace(/\/$/, '');
  return norm === '.' ? '' : norm;
}

// Whether Cursor's loader discovers a skill (rel = skill folder, '' for root SKILL.md) or rule (rel = file path) under
// `manifest`. `hasFile(pluginRelFile)` checks whether a direct parent SKILL.md exists and hides array fallback subdirs.
function matchesDeclaredComponent({ kind, rel, root = false, manifest, hasFile = () => false }) {
  const oneBelow = (base) => {
    if (base === '') {
      return rel !== '' && !rel.includes('/');
    }
    return rel.startsWith(`${base}/`) && !rel.slice(base.length + 1).includes('/');
  };
  if (kind === 'skill') {
    if (manifest?.skills === undefined) {
      return !root && oneBelow('skills');
    }
    if (!Array.isArray(manifest.skills)) {
      if (root) {
        return false;
      }
      const base = normalizeDeclaredPath(manifest.skills);
      return base !== null && oneBelow(base);
    }
    for (const raw of manifest.skills) {
      const base = normalizeDeclaredPath(raw);
      if (base === null) {
        continue;
      }
      if (root) {
        if (base === '' || base === 'SKILL.md') {
          return true;
        }
      } else if (rel === base || base === `${rel}/SKILL.md`) {
        return true;
      } else if (oneBelow(base)) {
        const directRel = base ? `${base}/SKILL.md` : 'SKILL.md';
        if (!hasFile(directRel)) {
          return true;
        }
      }
    }
    return false;
  }
  if (kind === 'rule') {
    if (manifest?.rules === undefined) {
      return oneBelow('rules') && /\.(mdc|md)$/.test(rel);
    }
    if (!Array.isArray(manifest.rules)) {
      const base = normalizeDeclaredPath(manifest.rules);
      if (base === null) {
        return false;
      }
      const under = base === '' ? rel !== '' : rel.startsWith(`${base}/`);
      return under && /\.(md|mdc|markdown)$/.test(rel);
    }
    return manifest.rules.some((raw) => {
      const base = normalizeDeclaredPath(raw);
      return base !== null && base === rel;
    });
  }
  return true;
}

function readConfig(dir, file, fsImpl = fs) {
  try {
    const stat = fsImpl.lstatSync(file);
    if (stat.isFile() && stat.size <= MAX_CONFIG_BYTES && within(fsImpl.realpathSync(dir), fsImpl.realpathSync(file))) {
      return JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    }
  } catch (err) {
    noteReadError(err);
    // Cursor skips missing files and rejects unreadable or invalid JSON.
  }
  return undefined;
}

const componentPaths = (value) => string(value) || (Array.isArray(value) && value.every(string));
const mcpPaths = (value) => string(value) || object(value) || (Array.isArray(value) && value.every((v) => string(v) || object(v)));
const nonemptyString = (value) => string(value) && value.length > 0;
const email = (value) => string(value) && /^(?!\.)(?!.*\.\.)[a-z0-9_'+.-]*[a-z0-9_+-]@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i.test(value);
const versionFloor = (value) => string(value) && /^(?:\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?|never)$/i.test(value);

function url(value) {
  return string(value) && URL.canParse(value);
}

// Cursor may parse an invalid plugin manifest as marketplace metadata, which does not supply component options.
function validPluginMetadata(manifest) {
  const { author, publisher, homepage, repository, keywords, capabilities, minClientVersions, variables } = manifest;
  return ['displayName', 'description', 'logo', 'version', 'license'].every((key) => optional(manifest[key], string))
    && optional(author, (value) => object(value) && nonemptyString(value.name) && optional(value.email, email))
    && optional(publisher, nonemptyString)
    && optional(homepage, url) && optional(repository, url)
    && optional(keywords, (value) => Array.isArray(value) && value.every(string))
    && optional(capabilities, (value) => Array.isArray(value) && value.every((capability) => capability === 'canvas'))
    && optional(minClientVersions, (value) => object(value)
      && ['cursor', 'sand', 'sandMobile'].every((key) => optional(value[key], versionFloor)))
    && optional(variables, (value) => object(value) && value.type === 'object');
}

function manifestFromEntries(manifests, hasLogo = () => false) {
  // A plugin copy should suppress another manifest's declaration even if it is currently shadowed.
  const candidate = manifests.some(({ manifest }) => string(manifest?.hooks) || object(manifest?.hooks));
  for (const { file, manifest } of manifests) {
    // Cursor continues looking after a manifest that only names the plugin or supplies release metadata.
    if (!object(manifest) || !string(manifest.name) || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(manifest.name)
      || !optional(manifest.hooks, (value) => string(value) || object(value)) || !validPluginMetadata(manifest)) {
      continue;
    }
    const paths = ['skills', 'rules', 'commands', 'agents'].map((key) => manifest[key]);
    if (!paths.every((value) => optional(value, componentPaths)) || !optional(manifest.mcpServers, mcpPaths)) {
      continue;
    }
    if (manifest.hooks !== undefined || paths.some((value) => value !== undefined) || manifest.mcpServers !== undefined
      || manifest.displayName !== undefined || manifest.description !== undefined || string(manifest.author?.name)
      || object(manifest.variables) || Array.isArray(manifest.capabilities)
      || (manifest.logo && hasLogo(manifest.logo))) {
      return { file, manifest, hooks: manifest.hooks, candidate };
    }
  }
  return { candidate };
}

function manifestOptions(dir, { fs: fsImpl = fs } = {}) {
  const manifests = MANIFEST_FILES.map((rel) => {
    const file = path.join(dir, rel);
    return { file, manifest: readConfig(dir, file, fsImpl) };
  });
  return manifestFromEntries(manifests, (logo) => readLogo(dir, logo, fsImpl));
}

function readLogo(dir, logo, fsImpl = fs) {
  const rel = logo.trim();
  if (path.isAbsolute(rel) || rel.includes('://')) {
    return false;
  }
  try {
    const file = fsImpl.realpathSync(path.join(dir, rel));
    const stat = fsImpl.statSync(file);
    return within(fsImpl.realpathSync(dir), file) && stat.isFile() && stat.size <= MAX_CONFIG_BYTES;
  } catch {
    return false;
  }
}

function readHooks(dir, manifest, { fs: fsImpl = fs, file: defaultFile = DEFAULT_FILE } = {}) {
  const active = manifest === undefined ? manifestOptions(dir, { fs: fsImpl }) : manifest;
  let file = path.join(dir, defaultFile);
  if (object(active.hooks)) {
    return { file: active.file, events: eventNames(active.hooks), candidate: true };
  }
  if (string(active.hooks)) {
    const rel = normalizeDeclaredPath(active.hooks);
    if (rel === null) {
      return { file: active.file, events: [], candidate: true };
    }
    file = rel.endsWith('.json') ? path.join(dir, rel) : path.join(dir, rel, 'hooks.json');
  }
  const stat = (target) => {
    try {
      return fsImpl.lstatSync(target, { throwIfNoEntry: false });
    } catch {
      return undefined;
    }
  };
  // A copy can dereference a link that Cursor would not load directly.
  const candidate = active.candidate || Boolean(stat(file))
    || MANIFEST_FILES.some((rel) => stat(path.join(dir, rel))?.isSymbolicLink());
  return { file, events: eventNames(readConfig(dir, file, fsImpl)), candidate };
}

function withoutHooks(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!object(obj) || !(string(obj.hooks) || object(obj.hooks))) {
    return null;
  }
  return `${JSON.stringify({ ...obj, hooks: {} }, null, 2)}\n`;
}

// A manifest can also use the default hook file as its MCP config. Strip hook entries while keeping other data.
function withoutDefaultHooks(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    // Cursor's hook loader requires strict JSON. An MCP configuration can use JSONC.
    return text;
  }
  if (!object(config) || !Object.hasOwn(config, 'hooks') || string(config.hooks?.command) || string(config.hooks?.url)) {
    return text;
  }
  delete config.hooks;
  return Object.keys(config).every((key) => key === 'version' && typeof config.version === 'number')
    ? null : `${JSON.stringify(config, null, 2)}\n`;
}

function hookId({ name, neutral }) {
  return `${name}/${neutral ? 'cursor/' : ''}hooks`;
}

module.exports = {
  hookId,
  DEFAULT_FILE,
  MANIFEST_FILES,
  normalizeDeclaredPath,
  matchesDeclaredComponent,
  manifestFromEntries,
  manifestOptions,
  readHooks,
  withoutHooks,
  withoutDefaultHooks,
};
