'use strict';

// Pure item classification and command template expansion for OpenCode. Skills, commands and alwaysApply rules load from
// shared files. The catalog reads agents and servers from the plugin's `opencode/` folder (lib/openCode.js).

const fs = require('fs');
const { itemContext } = require('../lib/context');
const { frontmatterFieldFromLines, splitFrontmatter } = require('../lib/frontmatter');
const { STATES, parseAgent, parseServer, serverIn } = require('../lib/openCode');
const { noteReadError } = require('../lib/strictRead');
const { contextOf } = require('./cost');
const { isHidden, skillId } = require('./skills');

// The state shown for an item that has no OpenCode version.
const NOT_CONVERTED = STATES.notConverted;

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

// What an item with an OpenCode version that can be used says of it, or the reason why it has none.
function classifyVersion(base, version, missing) {
  const off = { ...base, supported: false };
  if (!version || version.state === STATES.notConverted) {
    return { off: { ...off, state: NOT_CONVERTED, reason: version?.reason || missing } };
  }
  if (version.state === STATES.invalid) {
    return { off: { ...off, state: version.state, reason: version.reason } };
  }
  if ((version.agent || version.server).disabled) {
    return { off: { ...off, state: 'Disabled', reason: 'Its OpenCode version says "disabled: true"' } };
  }
  const outdated = version.state === STATES.outdated;
  return {
    usable: {
      ...base,
      supported: true,
      ...(outdated ? { state: version.state } : {}),
      warnings: outdated ? [`Outdated: ${lowerFirst(version.reason)}. The OpenCode version is used as it is`] : [],
    },
  };
}

function classifyServer(base, version) {
  const { off, usable } = classifyVersion(base, version, 'It has no OpenCode version');
  return off || usable;
}

function classifyAgent(base, version) {
  const { off, usable } = classifyVersion(base, version, 'Cursor agents need an OpenCode version, and this one has none');
  if (off) {
    return off;
  }
  const loaded = agentContent(usable, version.agent);
  const { openCodeName, description } = loaded;
  return { ...usable, openCodeName, description, context: contextOf(loaded) };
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
    const info = { ...base, supported: true, description };
    const given = withContent(info, raw);
    // never child.context, which is what Cursor sends: that of the item as a session gives it
    return { ...info, openCodeName: given.openCodeName, label: given.label, context: contextOf(given) };
  }

  if (child.kind === 'rule') {
    if (body.trim() === '') {
      return { ...base, supported: false, reason: 'Empty rule body' };
    }
    return { ...base, supported: true, description, context: contextOf(withContent({ ...base, description }, raw)) };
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
  const qualified = (id) => plugin.name + id.slice((plugin.pluginName || plugin.name).length);
  // versions whose Cursor item is gone
  for (const { id, kind, name } of plugin.openCode?.orphans || []) {
    unsupported.push({
      id: qualified(id),
      kind,
      name,
      state: STATES.orphan,
      reason: `Its Cursor ${kind === 'mcp' ? 'server' : 'agent'} no longer exists`,
    });
  }
  // a file or folder of `opencode/` that can't be read: none of its items has a row
  for (const { id, kind, name, reason } of plugin.openCode?.unusable || []) {
    unsupported.push({
      id: qualified(id), kind, name, state: STATES.invalid,
      reason: `OpenCode loads no ${kind === 'mcp' ? 'server' : 'agent'} of it: ${reason}`,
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

// What classifyChild would say of an item with another text of its file (itemFile): that of the version accepted before.
function classifyText(child, raw) {
  if (child.kind !== 'agent') {
    // nothing that the catalog read in the new text
    return classifyChild(null, { ...child, description: '', context: itemContext(child.kind, raw), problems: [], text: raw });
  }
  const loaded = withContent({ id: child.id, kind: child.kind, name: child.name }, raw);
  return loaded ? { supported: true, openCodeName: loaded.openCodeName, context: contextOf(loaded), permissions: loaded.agent.permissions } : { supported: false };
}

// label: the skill's `name:`, or '' without one. OpenCode then shows its ID.
function skillContent(item, lines, raw) {
  return {
    openCodeName: skillId(item),
    label: lines ? frontmatterFieldFromLines(lines, 'name').trim() : '',
    ...(isHidden(raw) ? { autoinvoke: false } : {}),
  };
}

// A published item with its text: what a session gives to OpenCode. raw: the content of its file. null for an agent or a
// server whose file can't be used: it must not load with other permissions, or run something else, than what is written.
// A skill's ID never comes from the list, where an earlier version wrote its `name:`.
function withContent(item, raw) {
  if (item.kind === 'mcp') {
    const { server } = parseServer(serverIn(raw, item.name));
    return server && !server.disabled ? { ...item, openCodeName: item.openCodeName || item.name, server } : null; // as written
  }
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
    ...(item.kind === 'skill' ? skillContent(item, lines, raw) : {}),
  };
}

module.exports = {
  NOT_CONVERTED,
  SHELL_BANG_RE,
  parseCommandArgs,
  expandCommandTemplate,
  classifyChild,
  classifyPlugin,
  classifyText,
  itemFile,
  agentContent,
  withContent,
};
