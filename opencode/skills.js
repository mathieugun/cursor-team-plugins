'use strict';

// What OpenCode makes of a skill's file: its ID, its label and whether the model is offered it. Measured with 2.7.0 (request 109).

const { readKeys } = require('../lib/context');
const { stripComment } = require('../lib/frontmatter');

const ROOT_SKILL = '/skills/SKILL.md';
const AUTOINVOKE = 'opencode/autoinvoke';

// The ID is the name of the skill's folder, never `name:`, which is the label. A skill at the root of a plugin has the plugin's
// name, as the folder of a snapshot has a generated one. id, name: those of the item in the catalog.
function skillId({ id, name }) {
  return id.endsWith(ROOT_SKILL) ? id.slice(id.indexOf(':') + 1, -ROOT_SKILL.length) : name;
}

// true, false, or null for a value that OpenCode doesn't take for either.
function flagOf(value) {
  const text = /^(["'])(.*)\1$/.exec(value.trim())?.[2] ?? value;
  const word = text.trim().toLowerCase();
  return ['true', 'yes', 'on', '1'].includes(word) || (['false', 'no', 'off', '0'].includes(word) ? false : null);
}

// The value of a key as it is written on its line, or ''.
function valueOf({ keys, lines }, key) {
  const entry = keys.get(key);
  return entry ? stripComment(lines[entry.line].slice(lines[entry.line].indexOf(':') + 1)) : '';
}

// The value of a key directly in `{ a: b, c: { ... } }`, or ''. Quoted parts, comments and what is nested are passed over as one.
function valueInFlow(text, key) {
  const parts = [''];
  let depth = 0;
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?<=\s)#[^\n]*|[\s\S]/g)) {
    if ('{['.includes(token)) {
      depth++;
    } else if ('}]'.includes(token)) {
      depth--;
    } else if (depth === 1 && token === ',') {
      parts.push('');
    } else if (depth === 1 && token[0] !== '#') {
      parts[parts.length - 1] += token;
    }
  }
  for (const part of parts) {
    // only a quoted key can be followed by `:` without a space
    const [, , quoted, plain, value] = /^\s*(?:(["'])([^"']+)\1\s*:|([^"':]+):(?=\s))(.*)$/s.exec(part) || [];
    if ((quoted ?? plain)?.trim() === key) {
      return value;
    }
  }
  return '';
}

// Whether the model isn't offered the skill: only who names it gets it. OpenCode's own setting wins over the one that it has in
// common with Cursor.
function isHidden(raw) {
  const read = readKeys(raw);
  if (read === null) {
    return false;
  }
  const metadata = read.keys.get('metadata');
  let own = '';
  if (metadata?.kind === 'nested') {
    const below = readKeys(`---\n${read.lines.slice(metadata.line + 1, metadata.end).join('\n')}\n---\n`);
    own = below ? valueOf(below, AUTOINVOKE) : '';
  } else if (metadata?.kind === 'flow') {
    const text = read.lines.slice(metadata.line, metadata.end).join('\n');
    const flow = text.slice(text.indexOf(':') + 1).trim();
    own = flow.startsWith('{') ? valueInFlow(flow, AUTOINVOKE) : '';
  }
  const offered = flagOf(own);
  return offered === null ? flagOf(valueOf(read, 'disable-model-invocation')) === true : !offered;
}

module.exports = { skillId, isHidden };
