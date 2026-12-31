'use strict';

// A plugin's OpenCode agents and MCP servers: reading and checking them, the state of recorded conversions, and what a
// conversion writes. Both extensions decide with this file. Pure: never
// requires `vscode`. lib/catalog.js calls `readVersions`; writing the files is lib/openCodeConvert.js.

const crypto = require('crypto');
const path = require('path');
const checks = require('./checks');
const { frontmatterFieldFromLines, splitFrontmatter, stripComment } = require('./frontmatter');
const { foldName } = require('./fsUtil');
const { cursorPath } = require('./layout');
const { noteReadError } = require('./strictRead');

const FOLDER = 'opencode';
const AGENTS = `${FOLDER}/agents`;
const SERVERS_FILE = `${FOLDER}/mcp.json`;
const RECORD_FILE = `${FOLDER}/converted.json`;
const RECORD_VERSION = 1;

const STATES = Object.freeze({
  native: 'Native',
  converted: 'Converted',
  notConverted: 'Not converted',
  outdated: 'Outdated',
  invalid: 'Invalid',
  orphan: 'Orphan',
});

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// JSON with sorted keys: the order and the spacing of a file never count.
function canonical(value) {
  const sorted = (v) => {
    if (Array.isArray(v)) {
      return v.map(sorted);
    }
    return isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
  };
  return JSON.stringify(sorted(value));
}

const textHash = (text) => sha1(String(text).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'));
const serverHash = (entry) => sha1(canonical(entry));

// ---- reading an agent ----------------------------------------------------------------------------------------------

// The frontmatter is read as a strict part of YAML, without a dependency. What isn't surely read as OpenCode reads it is an
// error: a wrong guess would give an agent permissions that nobody wrote.

const EFFECTS = ['allow', 'ask', 'deny'];
const MODES = ['subagent', 'primary', 'all'];
const RULE_KEYS = ['action', 'resource', 'effect'];

class FormatError extends Error {
  constructor(message, line) {
    super(message);
    this.line = line; // 0-based in the frontmatter
  }
}

const QUOTED = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*(?:$|[ \t]#.*$)/;
// What YAML reads as something else than text (a number, a date, a boolean, nothing): it needs quotes to be text.
const NOT_TEXT = /^(?:[-+.]*\d.*|[-+]?\.(?:inf|nan)|true|false|null|yes|no|on|off|y|n|~)$/i;

// The value of a plain or quoted scalar on one line, as { value, quoted }.
function scalar(raw, line, what) {
  const text = raw.trim();
  if (text[0] === '"' || text[0] === "'") {
    const m = QUOTED.exec(text);
    if (!m) {
      throw new FormatError(`${what} has a quote that isn't closed on its line`, line);
    }
    if (text[0] === "'") {
      return { value: m[1].slice(1, -1).replace(/''/g, "'"), quoted: true };
    }
    try {
      return { value: JSON.parse(m[1]), quoted: true };
    } catch {
      throw new FormatError(`${what} has an escape that can't be read`, line);
    }
  }
  const value = text[0] === '#' ? '' : stripComment(text);
  if (value === '') {
    throw new FormatError(`${what} has no value`, line);
  }
  if (/^[^\p{L}\p{N}_./~$(+-]/u.test(value) || /^-([ \t]|$)/.test(value) || /:([ \t]|$)/.test(value) || /\t/.test(value)) {
    throw new FormatError(`put the value of ${what} in quotes`, line);
  }
  return { value, quoted: false };
}

function textValue(raw, line, what) {
  const { value, quoted } = scalar(raw, line, what);
  if (!quoted && NOT_TEXT.test(value)) {
    throw new FormatError(`put the value of ${what} in quotes`, line);
  }
  return value;
}

function booleanValue(raw, line, what) {
  const { value, quoted } = scalar(raw, line, what);
  if (quoted || !['true', 'false'].includes(value)) {
    throw new FormatError(`${what} must be true or false`, line);
  }
  return value === 'true';
}

function checkedRule(rule, line) {
  for (const key of RULE_KEYS) {
    if (!has(rule, key)) {
      throw new FormatError(`a permission rule has no "${key}"`, line);
    }
    if (rule[key] === '') {
      throw new FormatError(`a permission rule has an empty "${key}"`, line);
    }
  }
  if (!EFFECTS.includes(rule.effect)) {
    throw new FormatError(`"effect" must be allow, ask or deny, not "${rule.effect}"`, line);
  }
  return { action: rule.action, resource: rule.resource, effect: rule.effect };
}

function addToRule(rule, key, raw, line) {
  if (!RULE_KEYS.includes(key)) {
    throw new FormatError(`a permission rule has "action", "resource" and "effect", not "${key}"`, line);
  }
  if (has(rule, key)) {
    throw new FormatError(`a permission rule has "${key}" twice`, line);
  }
  rule[key] = textValue(raw, line, `"${key}"`);
}

// `{ action: read, resource: "*", effect: allow }`
function inlineRule(text, line) {
  const wrong = () => new FormatError('a permission rule in braces is { action: ..., resource: ..., effect: ... } on one line', line);
  const rule = {};
  let rest = text.slice(1).trimStart();
  for (;;) {
    const m = /^("?)([A-Za-z_]+)\1:(?:[ \t]+|(?=["']))("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,{}[\]"'#]+)[ \t]*([,}])/.exec(rest);
    if (!m) {
      throw wrong();
    }
    if (!m[1] && !/:[ \t]/.test(rest.slice(m[2].length, m[2].length + 2))) {
      throw wrong(); // YAML needs the space after an unquoted key
    }
    addToRule(rule, m[2], m[3], line);
    rest = rest.slice(m[0].length).trimStart();
    if (m[4] === '}') {
      break;
    }
  }
  if (rest !== '' && !(rest[0] === '#' && /[ \t]#[^}]*$/.test(text))) {
    throw wrong();
  }
  return checkedRule(rule, line);
}

const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/;
const isBlank = (line) => /^[ \t]*(#.*)?$/.test(line);

// The rules of `permissions:`. first: what follows the colon; more: [{ text, line }] the lines below it.
function permissionRules(first, more, line) {
  const inline = first === undefined ? '' : stripComment(` ${first}`).trim();
  if (inline === '[]' && more.length === 0) {
    return [];
  }
  if ((inline !== '' && inline[0] !== '#') || more.length === 0) {
    throw new FormatError('"permissions" must be a list with one rule per item ("- action: ...")', line);
  }
  const rules = [];
  let dash = -1; // the column of the dashes
  let open = null; // { rule, column, line } of a rule in block form
  const close = () => {
    if (open) {
      rules.push(checkedRule(open.rule, open.line));
      open = null;
    }
  };
  for (const { text, line: at } of more) {
    if (/^ *\t/.test(text)) {
      throw new FormatError('YAML has no tabs before a value', at);
    }
    const column = text.length - text.trimStart().length;
    let rest = text.trim();
    let keyColumn = column;
    if (/^-( |$)/.test(rest)) {
      close();
      if (dash === -1) {
        dash = column;
      }
      if (column !== dash) {
        throw new FormatError('the rules of "permissions" must have the same indentation', at);
      }
      const after = rest.slice(1);
      rest = after.trimStart();
      keyColumn = column + 1 + (after.length - rest.length);
      if (rest[0] === '{') {
        rules.push(inlineRule(rest, at));
        continue;
      }
      open = { rule: {}, column: keyColumn, line: at };
    }
    const m = KEY_LINE.exec(rest);
    if (!open || !m || keyColumn !== open.column || m[2] === undefined) {
      throw new FormatError('this line isn\'t part of a permission rule ("action", "resource" and "effect", each on its line)', at);
    }
    addToRule(open.rule, m[1], m[2], at);
  }
  close();
  return rules;
}

function parsedModel(value, line) {
  const m = /^([^/#\s]+)\/([^#\s]+)(?:#([^#\s]+))?$/.exec(value);
  if (!m) {
    throw new FormatError('"model" must be provider/model or provider/model#variant', line);
  }
  return { providerID: m[1], id: m[2], ...(m[3] ? { variant: m[3] } : {}) };
}

const READERS = {
  name: (v) => v.text(),
  description: (v) => v.longText(),
  mode: (v) => v.oneOf(MODES),
  model: (v) => parsedModel(v.text(), v.line),
  permissions: (v) => permissionRules(v.raw, v.more, v.line),
  steps: (v) => {
    const value = v.plain();
    if (!/^[1-9]\d{0,8}$/.test(value)) {
      throw new FormatError('"steps" must be a whole number above 0', v.line);
    }
    return Number(value);
  },
  color: (v) => {
    const value = v.text();
    if (!/^#[0-9a-f]{6}$/i.test(value)) {
      throw new FormatError('"color" must be like "#ff6b6b", in quotes', v.line);
    }
    return value;
  },
  hidden: (v) => v.bool(),
  disabled: (v) => v.bool(),
};

function unknownKey(key) {
  switch (key) {
    case 'readonly':
      return '"readonly" does nothing in OpenCode: the agent would have every tool. Use "permissions"';
    case 'permission':
    case 'tools':
      return `"${key}" is from an older OpenCode: use "permissions"`;
    case 'system':
    case 'prompt':
      return `"${key}" isn't used here: the instructions are the text below the frontmatter`;
    case 'request':
      return '"request" isn\'t supported in a team agent';
    default:
      return `OpenCode has no "${key}" for an agent`;
  }
}

// An agent file in OpenCode's syntax: { agent: { name, description, mode, model, permissions, steps, color, hidden, disabled, body } }
// (name '' when the file has none, permissions [] without the key, the others undefined when absent), or { error, line } (1-based).
function parseAgent(text) {
  const { frontmatter, body } = splitFrontmatter(text);
  if (!frontmatter || !/^\ufeff?---[ \t]*(?:\r|\n|$)/.test(text)) {
    return { error: 'it has no frontmatter (a first line with only "---")', line: 1 };
  }
  if (!frontmatter.closed) {
    return { error: 'its frontmatter has no closing "---" line', line: 1 };
  }
  const { lines } = frontmatter;
  const agent = { name: '', description: '', permissions: [], body: body.trim() };
  const seen = new Set();
  try {
    let i = 0;
    while (i < lines.length) {
      if (isBlank(lines[i])) {
        i++;
        continue;
      }
      const at = i;
      const m = KEY_LINE.exec(lines[i]);
      if (!m) {
        throw new FormatError('this line is not a "key: value" line', at);
      }
      const [, key, raw] = m;
      if (!has(READERS, key)) {
        throw new FormatError(unknownKey(key), at);
      }
      if (seen.has(key)) {
        throw new FormatError(`"${key}" is there twice`, at);
      }
      seen.add(key);
      const block = [];
      // a list may have its dashes in the column of its key
      for (i++; i < lines.length && (isBlank(lines[i]) || /^[ \t]/.test(lines[i]) || (key === 'permissions' && /^-( |$)/.test(lines[i]))); i++) {
        block.push({ text: lines[i], line: i });
      }
      const more = block.filter((l) => !isBlank(l.text));
      const what = `"${key}"`;
      const oneLine = () => {
        if (more.length > 0) {
          throw new FormatError(`${what} must be on one line`, more[0].line);
        }
        return raw ?? '';
      };
      agent[key] = READERS[key]({
        raw,
        more,
        line: at,
        text: () => {
          const value = textValue(oneLine(), at, what).trim();
          if (value === '' || /[\x00-\x1f\x7f]/.test(value)) {
            throw new FormatError(value === '' ? `${what} has no value` : `${what} must be on one line`, at);
          }
          return value;
        },
        plain: () => {
          const { value, quoted } = scalar(oneLine(), at, what);
          if (quoted) {
            throw new FormatError(`${what} must not be in quotes`, at);
          }
          return value;
        },
        bool: () => booleanValue(oneLine(), at, what),
        oneOf: (allowed) => {
          const value = textValue(oneLine(), at, what);
          if (!allowed.includes(value)) {
            throw new FormatError(`${what} must be ${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1)}, not "${value}"`, at);
          }
          return value;
        },
        longText: () => (/^[|>][+-]?[ \t]*$/.test(raw ?? '')
          ? frontmatterFieldFromLines(lines.slice(at, i), key).trim()
          : textValue(oneLine(), at, what).trim()),
      });
    }
  } catch (err) {
    if (!(err instanceof FormatError)) {
      throw err;
    }
    return { error: err.message, line: err.line + 2 };
  }
  if (agent.body === '') {
    return { error: 'it has no instructions below the frontmatter', line: 1 };
  }
  return { agent };
}

const agentKeyStart = (file) => `agent:${sha1(file)}:`;

// What is accepted of an agent: its whole OpenCode file, whatever its line endings, as `agent:<its path>:<its text>`, hashed.
// file: its path in the repository, as a text accepted for one agent says nothing of another.
const agentKey = (file, text) => `${agentKeyStart(file)}${textHash(text)}`;

// ---- reading a server ----------------------------------------------------------------------------------------------

const isText = (v) => typeof v === 'string' && v !== '';
const isTextMap = (v) => isObject(v) && Object.values(v).every((one) => typeof one === 'string');
const isBoolean = (v) => typeof v === 'boolean';
// OpenCode 2.6.7 refuses a number alone, and a fraction
const isTimeout = (v) => isObject(v) && Object.values(v).every((n) => Number.isInteger(n) && n > 0);

// key -> [check, what it must be]
const COMMON_FIELDS = {
  disabled: [isBoolean, 'true or false'],
  codemode: [isBoolean, 'true or false'],
  timeout: [isTimeout, 'an object of whole milliseconds, such as {"startup": 5000}'],
  protocol: [isText, 'text'],
  pool: [isBoolean, 'true or false'],
};
const SERVER_FIELDS = {
  local: {
    ...COMMON_FIELDS,
    command: [(v) => Array.isArray(v) && v.length > 0 && v.every((a) => typeof a === 'string') && v[0] !== '', 'a list: the program, then its arguments'],
    cwd: [isText, 'a path'],
    environment: [isTextMap, 'an object of texts'],
  },
  remote: {
    ...COMMON_FIELDS,
    url: [isText, 'an address'],
    headers: [isTextMap, 'an object of texts'],
    oauth: [(v) => v === false || isObject(v), 'an object or false'],
    identity: [isText, 'text'],
  },
};
const REQUIRED = { local: 'command', remote: 'url' };

// A server in OpenCode's structure: { server } or { error }.
function parseServer(entry) {
  if (!isObject(entry)) {
    return { error: 'it is not an object' };
  }
  const fields = typeof entry.type === 'string' && has(SERVER_FIELDS, entry.type) ? SERVER_FIELDS[entry.type] : null;
  if (!fields) {
    return { error: '"type" must be "local" or "remote"' };
  }
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'type') {
      continue;
    }
    if (!has(fields, key)) {
      return { error: `OpenCode has no "${key}" for a ${entry.type} server` };
    }
    if (!fields[key][0](value)) {
      return { error: `"${key}" must be ${fields[key][1]}` };
    }
  }
  return has(entry, REQUIRED[entry.type]) ? { server: entry } : { error: `it has no "${REQUIRED[entry.type]}"` };
}

// The entry of a server in the text of mcp.json of the opencode folder, as it is written, or undefined.
function serverIn(text, name) {
  if (typeof text !== 'string') {
    return undefined;
  }
  const { servers } = parseServersFile(text);
  return servers && has(servers, name) ? servers[name] : undefined;
}

// What a diff shows of one server: its entry alone, never the file, which holds the other servers. '' when there is none.
function openCodeServerText(text, name) {
  const entry = serverIn(text, name);
  return entry === undefined ? '' : `${JSON.stringify({ [name]: entry }, null, 2)}\n`;
}

// How the record names a server is `<path>#<name>` (lib/pausing.js itemKey): the same text starts its keys.
const serverKeyStartOf = (itemKey) => `opencode-server:${sha1(itemKey)}:`;
const openCodeServerKeyStart = (file, name) => serverKeyStartOf(`${file}#${name}`);

// What is accepted of a server: its entry, whatever its spacing and the order of its keys. file: that of the repository.
const openCodeServerKey = (file, name, entry) => `${openCodeServerKeyStart(file, name)}${serverHash(entry)}`;

// ---- converting ----------------------------------------------------------------------------------------------------

const rule = (action, effect, resource = '*') => ({ action, resource, effect });

// Cursor's `readonly: true`: no edits and no command that changes something. OpenCode can't tell which commands do: it asks.
const READONLY = Object.freeze([
  rule('*', 'deny'),
  rule('read', 'allow'),
  rule('read', 'ask', '*.env'),
  rule('read', 'ask', '*.env.*'),
  rule('read', 'allow', '*.env.example'),
  rule('glob', 'allow'),
  rule('grep', 'allow'),
  rule('webfetch', 'allow'),
  rule('websearch', 'allow'),
  rule('skill', 'allow'),
  rule('shell', 'ask'),
  rule('external_directory', 'ask'),
]);

const written = (text) => (/^[A-Za-z][A-Za-z0-9 ,.()/_-]*$/.test(text) && !NOT_TEXT.test(text) ? text : JSON.stringify(text));
const inFlow = (text) => (/^[a-z_]+$/.test(text) && !NOT_TEXT.test(text) ? text : JSON.stringify(text));
const ruleLine = (r) => `  - { action: ${inFlow(r.action)}, resource: ${inFlow(r.resource)}, effect: ${r.effect} }`;

const USED_KEYS = ['name', 'description', 'model', 'readonly'];
const CONVERTED_KEYS = new Set(['name', 'description', 'readonly']);

// The OpenCode version of Cursor's agent `text`: { text, lost } or { error }. stem: the name of its file, which Cursor uses
// without a `name`. lost: what has no equivalent, as `key: value`.
function convertAgent({ stem, text }) {
  const { frontmatter, body } = splitFrontmatter(text);
  if (body.trim() === '') {
    return { error: 'it has no instructions' };
  }
  const raw = frontmatter ? frontmatter.lines : [];
  const lint = checks.lintFrontmatter(raw);
  if (lint.error || lint.notMapping || lint.unknown) {
    return { error: `its frontmatter can't be read${lint.error ? `: ${lint.error.detail}` : ''}` };
  }
  const keys = lint.keys ? [...lint.keys.keys()] : [];
  // a key that YAML decodes ("read\u006fnly") or merges (`<<`) can be a `readonly` that isn't seen here
  const odd = keys.find((key) => !/^[\p{L}\p{N}_][\p{L}\p{N}_ .-]*$/u.test(key));
  if (odd !== undefined) {
    return { error: `the key ${JSON.stringify(odd)} of its frontmatter can't be converted: use letters, digits, "_", "-" and "."` };
  }
  // the whole frontmatter may be indented: its keys are found at the start of a line below
  const base = Math.min(...raw.filter((l) => !isBlank(l)).map((l) => /^[ \t]*/.exec(l)[0].length));
  const lines = raw.map((l) => l.slice(Math.min(base, /^[ \t]*/.exec(l)[0].length)));
  // the line that lintFrontmatter found: another `readonly:` can be inside the value of some other key
  const lineOf = (key) => {
    const at = lint.keys?.get(key);
    return at && lines[at.line].startsWith(`${key}:`) ? lines[at.line] : undefined;
  };
  // What is read here must be read as Cursor does: a `readonly` that is missed would give the agent every tool.
  const unread = keys.find((key) => USED_KEYS.includes(key)
    && (lineOf(key) === undefined || (/^["']/.test(lineOf(key).slice(key.length + 1).trim()) && !QUOTED.test(lineOf(key).slice(key.length + 1).trim()))));
  if (unread) {
    return { error: `write "${unread}" as \`${unread}: value\`, on one line` };
  }
  const field = (key) => {
    const value = (lineOf(key) || '').slice(key.length + 1).trim();
    const m = QUOTED.exec(value);
    if (!m) {
      const at = lint.keys?.get(key);
      return at ? frontmatterFieldFromLines(lines.slice(at.line, at.end), key).trim() : '';
    }
    try {
      return value[0] === "'" ? m[1].slice(1, -1).replace(/''/g, "'").trim() : String(JSON.parse(m[1])).trim();
    } catch {
      return m[1].slice(1, -1).trim(); // an escape that only YAML has
    }
  };
  // on its own line: a value below it could be missed
  const readonly = keys.includes('readonly') ? stripComment(lineOf('readonly').slice('readonly:'.length)).trim() : 'false';
  if (!/^(["']?)(true|false)\1$/i.test(readonly)) {
    return { error: '"readonly" must be true or false, on the same line' };
  }
  const model = field('model');
  const lost = keys
    .filter((key) => !CONVERTED_KEYS.has(key)
      && !(key === 'model' && (model === '' || model === 'inherit'))
      && !(key === 'is_background' && field(key).toLowerCase() === 'false'))
    .map((key) => {
      const value = field(key).replace(/\s+/g, ' ');
      return value ? `${key}: ${value.length > 60 ? `${value.slice(0, 59)}…` : value}` : key;
    });
  const description = field('description');
  const head = [
    `name: ${written(field('name') || stem)}`,
    ...(description ? [`description: ${written(description)}`] : []),
    'mode: subagent',
    ...(/true/i.test(readonly) ? ['permissions:', ...READONLY.map(ruleLine)] : []),
  ];
  const out = `---\n${head.join('\n')}\n---\n${body.replace(/^\n+/, '\n').trimEnd()}\n`;
  const check = parseAgent(out);
  return check.error ? { error: check.error } : { text: out, lost };
}

const CURSOR_FIELDS = {
  local: new Set(['type', 'command', 'args', 'env', 'cwd', 'disabled']),
  remote: new Set(['type', 'url', 'headers', 'disabled']),
};

// The OpenCode version of Cursor's server `entry`: { entry, lost } or { error }. Variables stay as they are written: they are
// never replaced by their value here.
function convertServer(entry) {
  if (!isObject(entry) || (!isText(entry.command) && !isText(entry.url))) {
    return { error: 'it has no "command" and no "url"' };
  }
  const type = isText(entry.command) ? 'local' : 'remote';
  const texts = (map) => (isObject(map) ? Object.fromEntries(Object.entries(map).map(([k, v]) => [k, typeof v === 'number' || isBoolean(v) ? String(v) : v])) : map);
  const args = entry.args === undefined ? [] : entry.args;
  if (type === 'local' && !Array.isArray(args)) {
    return { error: '"args" is not a list' };
  }
  const out = type === 'local'
    ? {
      type,
      command: [entry.command, ...args],
      ...(entry.cwd === undefined ? {} : { cwd: entry.cwd }),
      ...(entry.env === undefined ? {} : { environment: texts(entry.env) }),
    }
    : { type, url: entry.url, ...(entry.headers === undefined ? {} : { headers: texts(entry.headers) }) };
  if (entry.disabled !== undefined) {
    out.disabled = entry.disabled;
  }
  const check = parseServer(out);
  // only the names: a value can be a password
  return check.error ? { error: check.error } : { entry: out, lost: Object.keys(entry).filter((k) => !CURSOR_FIELDS[type].has(k)) };
}

// ---- the versions of a plugin --------------------------------------------------------------------------------------

const emptyRecord = () => ({ agents: {}, servers: {} });

// converted.json: { record } or { error }.
function parseRecord(text) {
  let obj;
  try {
    obj = JSON.parse(String(text).replace(/^\ufeff/, ''));
  } catch {
    return { error: 'it is not valid JSON' };
  }
  const entries = (table) => isObject(table) && Object.values(table).every((e) => isObject(e) && isText(e.source) && isText(e.written));
  if (!isObject(obj) || obj.version !== RECORD_VERSION || !entries(obj.agents) || !entries(obj.servers)) {
    return { error: 'it is not a record this version of the extension knows' };
  }
  const outputs = new Set();
  for (const rel of Object.keys(obj.agents)) {
    if (!/\.(?:md|mdc|markdown)$/.test(rel) || rel.includes('\\')
      || rel.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      return { error: 'it has an invalid Cursor agent path' };
    }
    const key = outputKey(rel);
    if (outputs.has(key)) {
      return { error: 'two Cursor agent paths claim the same OpenCode file' };
    }
    outputs.add(key);
  }
  return { record: { agents: obj.agents, servers: obj.servers } };
}

function recordText(record) {
  const sorted = (table) => Object.fromEntries(Object.keys(table).sort().map((k) => [k, { source: table[k].source, written: table[k].written }]));
  return `${JSON.stringify({ version: RECORD_VERSION, agents: sorted(record.agents), servers: sorted(record.servers) }, null, 2)}\n`;
}

// mcp.json of the opencode folder: { servers } or { error }.
function parseServersFile(text) {
  let obj;
  try {
    obj = checks.parseJsonc(text);
  } catch {
    return { error: 'it is not valid JSON' }; // the message of the error quotes the file, which can hold a password
  }
  return isObject(obj) && isObject(obj.servers) ? { servers: obj.servers } : { error: 'it has no "servers" object' };
}

const stemOf = (rel) => rel.replace(/\.[^./]+$/, '');
// The path of an agent below `agents/`, and that of its OpenCode version in the plugin.
const cursorAgents = (neutral) => cursorPath('agents', neutral);
const agentRel = (pluginDir, file, neutral = false) => path.relative(path.join(pluginDir, cursorAgents(neutral)), file).split(path.sep).join('/');
const agentOutput = (rel) => `${AGENTS}/${stemOf(rel)}.md`;
// One key for the versions that some disk holds only one of.
const outputKey = (rel) => foldName(agentOutput(rel));

// The text of a file, null when there is none, undefined when it can't be read.
function readText(fs, file) {
  try {
    return fs.lstatSync(file).isFile() ? fs.readFileSync(file, 'utf8') : undefined;
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return null;
    }
    noteReadError(err);
    return undefined;
  }
}

// The entries of a folder, null when there is none, undefined when it can't be read.
function listFolder(fs, dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return null;
    }
    noteReadError(err);
    return undefined;
  }
}

// The agent files below `dir`, as paths relative to it. A link isn't one, nor is what a linked folder holds: lib/teamLinks.js
// refuses it, but doesn't look into every folder (`venv`).
function listAgentFiles(fs, dir) {
  const out = [];
  const walk = (folder, rel) => {
    for (const e of [...(listFolder(fs, folder) || [])].sort((a, b) => compareText(a.name, b.name))) {
      if (e.isDirectory()) {
        walk(path.join(folder, e.name), `${rel}${e.name}/`);
      } else if (e.isFile() && /\.md$/i.test(e.name)) {
        out.push(`${rel}${e.name}`);
      }
    }
  };
  walk(dir, '');
  return out;
}

// Why `rel` (a path in the plugin) can't be used: a file or folder is there whose name some disk takes for the one wanted. The
// name must be the same everywhere, or one computer finds two files where another has one. '' when nothing is wrong, also when
// nothing is there. except: a path that doesn't count (the file that a rename moves).
function spellingError(fs, pluginDir, rel, except = '') {
  let done = '';
  for (const part of rel.split('/')) {
    const entries = listFolder(fs, path.join(pluginDir, ...done.split('/')));
    if (!entries) {
      return entries === null ? '' : `the folder ${done || pluginDir} can't be read`;
    }
    const full = (name) => (done ? `${done}/${name}` : name);
    const other = entries.map((e) => e.name).find((name) => name !== part && foldName(name) === foldName(part) && full(name) !== except);
    if (other !== undefined) {
      return `the name of ${full(other)} must be exactly ${full(part)}`;
    }
    const own = entries.find((e) => e.name === part);
    if (!own || own.isSymbolicLink()) { // a link is refused by who reads or writes there, and never followed here
      return '';
    }
    done = full(part);
  }
  return '';
}

// Why the OpenCode file of an agent can't be used, before its text is read: its name, or that it is executable (it would be a
// script too). '' when nothing is wrong or nothing is there. rel: its path in the plugin.
function fileError(fs, pluginDir, rel) {
  const misnamed = spellingError(fs, pluginDir, rel);
  if (misnamed) {
    return misnamed;
  }
  try {
    const stat = fs.lstatSync(path.join(pluginDir, ...rel.split('/')));
    return stat.isFile() && (stat.mode & 0o111) !== 0 ? `the file ${rel} must not be executable` : '';
  } catch {
    return ''; // absent, or reading it says why
  }
}

const CANT_READ = 'the file can\'t be read';

// The OpenCode rows of a plugin, or null when it has no opencode/ folder. `items` describes conversion state by Cursor
// child id. `children` holds the independent OpenCode rows, keyed by their own paths even when there is a conversion.
// `orphans` holds recorded outputs whose Cursor source was removed. `problems` follows the catalog's diagnostic shape.
function readVersions({ fs, pluginDir, pluginName = path.basename(pluginDir), children, sources, declared = [], neutral = false }) {
  const at = (rel) => path.join(pluginDir, ...rel.split('/'));
  if (!listFolder(fs, pluginDir)?.some((e) => e.name === FOLDER && e.isDirectory())) {
    return null;
  }

  const items = new Map();
  const problems = new Map();
  const rows = [];
  const orphans = [];
  const unusable = []; // what no row can say, as nothing in it was read: { id, kind, name, reason }
  const addProblem = (id, severity, file, message, line = 1) => {
    problems.set(id, [...(problems.get(id) || []), { file, line, severity, message }]);
  };
  const problem = (file, message) => addProblem('', 'error', file, message);
  const readTable = (rel, parse, empty) => {
    const file = at(rel);
    const wrong = spellingError(fs, pluginDir, rel);
    const text = wrong ? undefined : readText(fs, file);
    return wrong ? { error: wrong } : text === undefined ? { error: CANT_READ } : text === null ? empty : parse(text);
  };
  const { record = emptyRecord(), error: recordError } = readTable(RECORD_FILE, parseRecord, { record: emptyRecord() });
  if (recordError) {
    problem(at(RECORD_FILE), `${RECORD_FILE} can't be used: ${recordError}`);
  }
  const { servers = {}, error: serversError } = readTable(SERVERS_FILE, parseServersFile, { servers: {} });
  if (serversError) {
    problem(at(SERVERS_FILE), `OpenCode loads no server of ${SERVERS_FILE}: ${serversError}`);
  }

  const notConverted = (child, file, reason, warn) => {
    items.set(child.id, { state: STATES.notConverted, reason, file });
    if (warn && !neutral) {
      addProblem(child.id, 'warning', child.file, `Not loaded in OpenCode: ${reason[0].toLowerCase()}${reason.slice(1)}`);
    }
  };
  const invalid = (file, error) => ({ state: STATES.invalid, reason: `${error[0].toUpperCase()}${error.slice(1)}`, file });
  const put = ({ id, kind, name, file, parsed, refusal, entry, owner, sourceKey, sourceError, rel }) => {
    const what = kind === 'mcp' ? 'server' : 'agent';
    if (!recordError && entry && !owner && !sourceError && !refusal) {
      orphans.push({ kind, name, file, id, ...(rel ? { rel } : {}) });
      addProblem('', 'warning', file, `The OpenCode version of the ${what} ${name} has no Cursor item any more: OpenCode doesn't load it`);
      return;
    }
    const error = recordError ? `${RECORD_FILE}: ${recordError}` : refusal || sourceError || parsed.error;
    const state = error
      ? STATES.invalid
      : !entry ? STATES.native : entry.source === sourceKey ? STATES.converted : STATES.outdated;
    const reason = error || (state === STATES.outdated ? 'The Cursor version changed since the conversion' : '');
    const { agent, server } = parsed;
    const version = error ? invalid(file, reason) : {
      state, reason, file,
      ...(agent ? { agent: { ...agent, name: agent.name || name } } : { server }),
      ...(entry && owner?.file ? { sourceFile: owner.file } : {}),
    };
    if (entry && owner) {
      items.set(owner.id, { ...version, childId: id });
    }
    const addRowProblem = (severity, message) => {
      addProblem(id, severity, file, message, parsed.line);
      if (entry && owner) {
        addProblem(owner.id, severity, file, message, parsed.line);
      }
    };
    if (error && !recordError) {
      addRowProblem('error', `OpenCode doesn't load this ${what} ${name}: ${error}`);
    } else if (state === STATES.outdated) {
      addRowProblem('warning', 'OpenCode version outdated: the Cursor version changed since the conversion. Convert it again, or mark it as up to date');
    }
    rows.push({
      id, kind, name, file, host: 'opencode',
      ...(agent?.description ? { description: agent.description } : {}),
      ...(problems.has(id) ? { problems: problems.get(id) } : {}),
      openCode: version,
    });
  };

  const cursorAgentPaths = new Map();
  const candidates = new Map();
  if (!declared.includes('agents')) {
    for (const child of children.filter((one) => one.kind === 'agent')) {
      const rel = agentRel(pluginDir, child.file, neutral);
      cursorAgentPaths.set(rel, child);
      const key = outputKey(rel);
      candidates.set(key, [...(candidates.get(key) || []), rel]);
    }
  }
  const agentOwners = new Map(Object.keys(record.agents).map((rel) => [outputKey(rel), rel]));
  const agentPathsError = spellingError(fs, pluginDir, AGENTS);
  if (agentPathsError) {
    problem(at(AGENTS), `OpenCode loads no agent of ${AGENTS}: ${agentPathsError}`);
    unusable.push({ id: `${pluginName}/${AGENTS}`, kind: 'agent', name: AGENTS, reason: agentPathsError });
  }
  const agentFolder = listFolder(fs, at(FOLDER))?.some((entry) => entry.name === 'agents' && entry.isDirectory());
  const agentFiles = agentPathsError || !agentFolder ? [] : listAgentFiles(fs, at(AGENTS));
  const outputFiles = new Set(agentFiles.map((rel) => outputKey(rel)));
  const ambiguity = (paths) => `${paths.map((rel) => `${cursorAgents(neutral)}/${rel}`).join(' and ')} would have the same OpenCode version`;
  for (const [rel, child] of cursorAgentPaths) {
    const output = agentOutput(rel);
    const key = outputKey(rel);
    const same = candidates.get(key);
    const refused = spellingError(fs, pluginDir, output);
    if (same.length > 1) {
      notConverted(child, at(output), ambiguity(same), true);
    } else if (refused && agentOwners.get(key) === rel) {
      items.set(child.id, invalid(at(output), refused));
      addProblem(child.id, 'error', at(output), `OpenCode doesn't load this agent: ${refused}`);
    } else {
      notConverted(child, at(output), 'It has no OpenCode conversion', !outputFiles.has(key));
    }
  }
  for (const rel of agentFiles) {
    const output = `${AGENTS}/${rel}`;
    const key = outputKey(rel);
    const recorded = agentOwners.get(key);
    const owner = cursorAgentPaths.get(recorded);
    const same = candidates.get(key) || [];
    const need = recorded === undefined ? agentOutput(rel) : agentOutput(recorded);
    const refusal = output !== need ? `the name of ${output} must be exactly ${need}`
      : recorded !== undefined && same.length > 1 ? ambiguity(same) : fileError(fs, pluginDir, output);
    const file = at(output);
    const text = refusal ? undefined : readText(fs, file);
    const source = owner && sources.agentText(owner);
    // A source that no longer has a row can still exist, for example if plugin.json declares its agents.
    const expected = recorded !== undefined && at(`${cursorAgents(neutral)}/${recorded}`);
    const sourceError = expected && (owner ? typeof source !== 'string' : declared.includes('agents') || readText(fs, expected) !== null)
      ? 'its Cursor agent cannot be read' : '';
    put({
      id: `${pluginName}/${output}`, kind: 'agent', name: stemOf(rel), file,
      parsed: typeof text === 'string' ? parseAgent(text) : { error: CANT_READ }, refusal,
      entry: recorded !== undefined ? record.agents[recorded] : null, owner, sourceError, rel: recorded,
      sourceKey: typeof source === 'string' ? textHash(source) : null,
    });
  }

  const serverFile = at(SERVERS_FILE);
  const cursorServers = new Map(declared.includes('mcpServers') ? [] : children.filter((one) => one.kind === 'mcp').map((child) => [child.name, child]));
  // in a Cursor repository its own servers have a row that says it
  if (serversError && (neutral || cursorServers.size === 0)) {
    unusable.push({ id: `${pluginName}/${SERVERS_FILE}`, kind: 'mcp', name: SERVERS_FILE, reason: serversError });
  }
  for (const [name, child] of cursorServers) {
    if (serversError) {
      items.set(child.id, invalid(serverFile, `${SERVERS_FILE}: ${serversError}`));
    } else {
      notConverted(child, serverFile, 'It has no OpenCode conversion', !has(servers, name));
    }
  }
  for (const name of Object.keys(servers).sort(compareText)) {
    const entry = has(record.servers, name) ? record.servers[name] : null;
    const owner = entry ? cursorServers.get(name) : null;
    const source = owner && sources.serverEntry(owner);
    const sourceError = entry && !owner && (declared.includes('mcpServers') || sources.serversUnreadable) ? 'its Cursor server cannot be read' : '';
    put({
      id: `${pluginName}/${FOLDER}/mcp/${name}`, kind: 'mcp', name, file: serverFile,
      parsed: parseServer(servers[name]),
      entry, owner, sourceError, sourceKey: source ? serverHash(source) : null,
    });
  }
  return { items, children: rows, orphans, unusable, problems };
}

module.exports = {
  FOLDER,
  AGENTS,
  SERVERS_FILE,
  RECORD_FILE,
  STATES,
  READONLY,
  parseAgent,
  agentKeyStart,
  agentKey,
  parseServer,
  serverIn,
  openCodeServerText,
  serverKeyStartOf,
  openCodeServerKeyStart,
  openCodeServerKey,
  convertAgent,
  convertServer,
  textHash,
  serverHash,
  emptyRecord,
  parseRecord,
  recordText,
  parseServersFile,
  stemOf,
  agentRel,
  agentOutput,
  outputKey,
  listAgentFiles,
  spellingError,
  fileError,
  readVersions,
};
