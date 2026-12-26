'use strict';

// Pure item classification and command template expansion for OpenCode. Skills, commands and alwaysApply rules load from
// Cursor's own files. Nothing is translated here: an agent loads from its OpenCode version, in the plugin's `opencode/`
// folder, as the catalog read it (lib/openCode.js).

const fs = require('fs');
const { frontmatterFieldFromLines, splitFrontmatter } = require('../lib/frontmatter');
const { STATES, parseAgent } = require('../lib/openCode');
const { noteReadError } = require('../lib/strictRead');

// The state shown for an item that has no OpenCode version.
const NOT_CONVERTED = STATES.notConverted;
const NOT_LOADED_YET = 'Converted, not loaded yet';

const SHELL_BANG_RE = /!`[^`]+`/;

function readTextOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    noteReadError(err);
    return null;
  }
}

function firstErrorMessage(item) {
  const err = (item && Array.isArray(item.problems) ? item.problems : []).find((p) => p && p.severity === 'error');
  return err ? err.message : '';
}

const WINDOWS_PATH_RE = /^(?:[A-Za-z]:\\|\\\\)/;

// Splits on spaces; "..." and '...' keep theirs. A backslash is an ordinary character, as in a Windows path, except before
// a quote or a space, where it makes that one ordinary: `my\ file`, `"say \"hi\""`. Inside "...", `\"` still closes when no
// other quote follows: `"My Docs\"`. An argument that starts like a Windows path (`C:\`, `\\server`) has no escapes at all:
// `"C:\My Docs\" "other file"`.
function parseCommandArgs(rawArgs) {
  const input = String(rawArgs || '');
  const args = [];
  let arg = null;
  let quote = '';
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    const next = input[i + 1] ?? '';
    const escapes = c === '\\' && !WINDOWS_PATH_RE.test(`${arg ?? ''}${c}`);
    if (quote) {
      if (c === quote) {
        quote = '';
      } else if (escapes && quote === '"' && next === '"' && input.includes('"', i + 2)) {
        arg += input[++i];
      } else {
        arg += c;
      }
    } else if (/\s/.test(c)) {
      if (arg !== null) {
        args.push(arg);
      }
      arg = null;
    } else if (arg === null && (c === '"' || c === "'")) {
      quote = c;
      arg = '';
    } else {
      arg = (arg ?? '') + (escapes && /["'\s]/.test(next) ? input[++i] : c);
    }
  }
  if (arg !== null) {
    args.push(arg);
  }
  return args;
}

// Single-pass expansion of $ARGUMENTS and $1..$N (values are never re-expanded).
// Shell-bang syntax !`cmd` is never executed and stays literal.
function expandCommandTemplate(body, rawArgs) {
  const text = String(body || '');
  const trimmedArgs = String(rawArgs || '').trim();
  const positional = parseCommandArgs(trimmedArgs);
  let matched = false;
  const expanded = text.replace(/\$ARGUMENTS|\$([1-9]\d*)/g, (_match, num) => {
    matched = true;
    if (num === undefined) {
      return trimmedArgs;
    }
    const idx = Number(num) - 1;
    return idx >= 0 && idx < positional.length ? positional[idx] : '';
  });
  if (!matched && trimmedArgs !== '') {
    return `${expanded.trimEnd()}\n\n${trimmedArgs}`;
  }
  return expanded;
}

function ruleUnsupportedReason(child) {
  const apply = child.context?.apply;
  if (apply === 'globs') {
    return 'Glob-scoped rules are not loaded in OpenCode (only alwaysApply: true rules load)';
  }
  if (apply === 'agent' || apply === 'description') {
    return 'Description-triggered rules are not loaded in OpenCode (only alwaysApply: true rules load)';
  }
  return 'Manual rules are not loaded in OpenCode (only alwaysApply: true rules load)';
}

const lowerFirst = (text) => `${text[0].toLowerCase()}${text.slice(1)}`;

// The file of an item: an agent's or a server's OpenCode version when there is one.
function itemFile(child) {
  const version = child.openCode;
  return version && version.state !== STATES.notConverted ? version.file : child.file;
}

function classifyServer(base, version) {
  const off = { ...base, supported: false };
  if (!version || version.state === STATES.notConverted) {
    return {
      ...off,
      state: NOT_CONVERTED,
      reason: `${version?.reason || 'It has no OpenCode version'}. MCP servers are not loaded in this version (planned for Request 75)`,
    };
  }
  if (version.state === STATES.invalid) {
    return { ...off, state: version.state, reason: version.reason };
  }
  return version.state === STATES.outdated
    ? { ...off, state: version.state, reason: `${version.reason}. MCP servers are not loaded in OpenCode yet` }
    : { ...off, state: NOT_LOADED_YET, reason: 'MCP servers are not loaded in OpenCode yet' };
}

function classifyAgent(base, version) {
  const off = { ...base, supported: false };
  if (!version || version.state === STATES.notConverted) {
    return { ...off, state: NOT_CONVERTED, reason: version?.reason || 'Cursor agents need an OpenCode version, and this one has none' };
  }
  if (version.state === STATES.invalid) {
    return { ...off, state: version.state, reason: version.reason };
  }
  const { agent } = version;
  if (agent.disabled) {
    return { ...off, state: 'Disabled', reason: 'Its OpenCode version says "disabled: true"' };
  }
  const outdated = version.state === STATES.outdated;
  return {
    ...base,
    supported: true,
    openCodeName: agent.name,
    description: agent.description,
    ...(outdated ? { state: version.state } : {}),
    warnings: outdated ? [`Outdated: ${lowerFirst(version.reason)}. The OpenCode version is used as it is`] : [],
  };
}

function classifyChild(_plugin, child) {
  const base = {
    id: child.id,
    kind: child.kind,
    name: child.name,
    openCodeName: child.name,
    description: child.description || '',
    warnings: [],
    reason: '',
  };

  if (child.kind === 'mcp') {
    return classifyServer(base, child.openCode);
  }
  if (child.kind === 'hooks') {
    return {
      ...base,
      supported: false,
      reason: 'Cursor hooks are not loaded in OpenCode',
    };
  }

  if (child.kind === 'agent') {
    return classifyAgent(base, child.openCode);
  }

  // with `text` (readCatalog's keepText) the file was read already, and isn't read again
  const unreadable = { ...base, supported: false, reason: 'Item file could not be read' };
  if (child.text === null) {
    return unreadable;
  }

  const errMsg = firstErrorMessage(child);
  if (child.kind === 'rule' && child.context?.apply !== 'always') {
    return { ...base, supported: false, reason: ruleUnsupportedReason(child) };
  }
  if (errMsg) {
    return { ...base, supported: false, reason: errMsg };
  }

  const raw = 'text' in child ? child.text : readTextOrNull(child.file);
  if (raw === null) {
    return unreadable;
  }
  const fm = splitFrontmatter(raw);
  const lines = fm.frontmatter ? fm.frontmatter.lines : null;
  const body = fm.body;
  const description = base.description || (lines ? frontmatterFieldFromLines(lines, 'description').trim() : '');

  if (child.kind === 'skill') {
    const fmName = lines ? frontmatterFieldFromLines(lines, 'name').trim() : '';
    return {
      ...base,
      supported: true,
      openCodeName: fmName || child.name,
      description,
    };
  }

  if (child.kind === 'rule') {
    if (body.trim() === '') {
      return { ...base, supported: false, reason: 'Empty rule body' };
    }
    return { ...base, supported: true, description };
  }

  if (child.kind === 'command') {
    if (body.trim() === '') {
      return { ...base, supported: false, reason: 'Empty command body' };
    }
    const warnings = [];
    if (SHELL_BANG_RE.test(body)) {
      warnings.push('Contains !`...` shell syntax, which OpenCode leaves literal and never executes');
    }
    return {
      ...base,
      supported: true,
      openCodeName: child.name,
      description,
      warnings,
    };
  }

  return { ...base, supported: false, reason: `Unsupported item kind "${child.kind}"` };
}

const DECLARED_UNSUPPORTED_KINDS = new Set(['commands', 'agents', 'mcpServers']);

function classifyPlugin(plugin) {
  const supported = [];
  const unsupported = [];
  for (const child of plugin.children || []) {
    const info = classifyChild(plugin, child);
    if (info.supported) {
      supported.push({ child, info });
    } else {
      unsupported.push({
        id: info.id,
        kind: info.kind,
        name: info.name,
        ...(info.state ? { state: info.state } : {}),
        reason: info.reason,
      });
    }
  }
  // versions whose Cursor item is gone
  for (const { kind, name } of plugin.openCode?.orphans || []) {
    unsupported.push({
      id: `${plugin.name}/opencode/${kind}/${name}`,
      kind,
      name,
      state: STATES.orphan,
      reason: `Its Cursor ${kind === 'mcp' ? 'server' : 'agent'} no longer exists`,
    });
  }
  for (const kind of plugin.customPaths || []) {
    if (DECLARED_UNSUPPORTED_KINDS.has(kind)) {
      unsupported.push({
        id: `${plugin.name}/declared/${kind}`,
        kind,
        name: `Declared ${kind}`,
        reason: `plugin.json declared ${kind} are not selectable or loaded in OpenCode`,
      });
    }
  }
  return { supported, unsupported };
}

// A published agent with what its OpenCode version says (parseAgent): the text and everything OpenCode is given.
function agentContent(item, agent) {
  return {
    ...item,
    openCodeName: agent.name || item.openCodeName || item.name,
    description: agent.description,
    body: agent.body,
    agent,
  };
}

// A published item with its text: what a session gives to OpenCode. raw: the content of its file. null for an agent whose
// file can't be used: it must not load with other permissions than those written.
function withContent(item, raw) {
  if (item.kind === 'agent') {
    const { agent } = parseAgent(raw);
    return agent && !agent.disabled ? agentContent(item, agent) : null;
  }
  const fm = splitFrontmatter(raw);
  const lines = fm.frontmatter ? fm.frontmatter.lines : null;
  const description = lines ? frontmatterFieldFromLines(lines, 'description').trim() : '';
  return {
    ...item,
    openCodeName: item.openCodeName || item.name,
    description: description || item.description || '',
    body: fm.body.trim(),
    ...(item.kind === 'command' ? { hasShellBang: SHELL_BANG_RE.test(fm.body) } : {}),
  };
}

module.exports = {
  NOT_CONVERTED,
  SHELL_BANG_RE,
  parseCommandArgs,
  expandCommandTemplate,
  classifyChild,
  classifyPlugin,
  itemFile,
  agentContent,
  withContent,
};
