'use strict';

// Pure item classification and command template expansion for OpenCode. Skills, commands and alwaysApply rules load from
// Cursor's own files. Nothing is translated here: an agent needs an OpenCode version written by a person (request 73).

const fs = require('fs');
const { frontmatterFieldFromLines, splitFrontmatter } = require('../lib/frontmatter');
const { noteReadError } = require('../lib/strictRead');

// The state shown for an item that has no OpenCode version.
const NOT_CONVERTED = 'Not converted';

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
    return {
      ...base,
      supported: false,
      reason: 'MCP servers are not loaded in this version (planned for Request 75)',
    };
  }
  if (child.kind === 'hooks') {
    return {
      ...base,
      supported: false,
      reason: 'Cursor hooks are not loaded in OpenCode',
    };
  }

  if (child.kind === 'agent') {
    return {
      ...base,
      supported: false,
      state: NOT_CONVERTED,
      reason: 'Cursor agents need an OpenCode version, and this one has none',
    };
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

// A published item with its text: what a session gives to OpenCode. raw: the content of its file.
function withContent(item, raw) {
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
  withContent,
};
