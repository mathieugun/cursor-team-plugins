'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const oc = require('../lib/openCode');
const { readCatalog, readPlugin } = require('../lib/catalog');
const { readStrictly } = require('../lib/strictRead');
const { matches } = require('../opencode/agents');
const { tmpDir, rmDir, writeFile } = require('./helpers');

const file = (head, body = 'Do it.') => `---\n${head}\n---\n${body}\n`;
const rules = (lines) => oc.parseAgent(file(`permissions:\n${lines}`));

test('an agent file: every key, in both forms of a rule', () => {
  const { agent, error } = oc.parseAgent(file([
    '# a comment', 'name: "team/reviewer"', "description: 'It''s a review: strict' # note", 'mode: subagent',
    'model: acme/large#high', 'steps: 12', 'color: "#ff6B6b"', 'hidden: true', 'disabled: false', 'permissions:',
    '  - action: "*"', '    resource: "*"', '    effect: deny', '', '  # reading', '  - { action: read, resource: "src/{a,b}/*", effect: allow } # ok',
    '  - effect: ask', '    action: shell', '    resource: git diff *',
  ].join('\n'), '\n# Review\n\nText'));
  assert.equal(error, undefined);
  assert.deepEqual(agent, {
    name: 'team/reviewer',
    description: "It's a review: strict",
    mode: 'subagent',
    model: { providerID: 'acme', id: 'large', variant: 'high' },
    steps: 12,
    color: '#ff6B6b',
    hidden: true,
    disabled: false,
    permissions: [
      { action: '*', resource: '*', effect: 'deny' },
      { action: 'read', resource: 'src/{a,b}/*', effect: 'allow' },
      { action: 'shell', resource: 'git diff *', effect: 'ask' },
    ],
    body: '# Review\n\nText',
  });
});

test('an agent file: an empty list, dashes in the column of the key, CRLF, a block description', () => {
  assert.deepEqual(oc.parseAgent(file('permissions: [] # none')).agent.permissions, []);
  assert.deepEqual(oc.parseAgent(file('mode: all')).agent.permissions, []);
  assert.equal(rules('- action: read\n  resource: "*"\n  effect: allow').agent.permissions.length, 1);
  const crlf = oc.parseAgent(file('description: >-\n  One\n  two\nmode: all').replace(/\n/g, '\r\n')).agent;
  assert.deepEqual([crlf.description, crlf.mode, crlf.body], ['One two', 'all', 'Do it.']);
});

test('an agent file: what is not surely read is an error with its line', () => {
  const bad = [
    ['readonly: true', /readonly.*every tool/, 2],
    ['mode: subagent\ntools: x', /older OpenCode/, 3],
    ['permission: x', /older OpenCode/, 2],
    ['temperature: 1', /no "temperature"/, 2],
    ['__proto__: x', /no "__proto__"/, 2],
    ['request: x', /isn't supported/, 2],
    ['mode: helper', /"mode" must be/, 2],
    ['mode: all\nmode: all', /twice/, 3],
    ['model: large', /provider\/model/, 2],
    ['steps: 0', /whole number/, 2],
    ['steps: "5"', /in quotes/, 2],
    ['steps: "5', /quote/, 2],
    ['hidden: "true"', /true or false/, 2],
    ['hidden: yes', /true or false/, 2],
    ['color: #ff0000', /no value/, 2],
    ['name: on', /quotes/, 2],
    ['name: *a', /quotes/, 2],
    ['name: "a\\nb"', /one line/, 2],
    ['description: a: b', /quotes/, 2],
    ['description: a\n  b', /one line/, 3],
    ['permissions: deny', /must be a list/, 2],
    ['permissions:', /must be a list/, 2],
    ['permissions: [{ action: read }]', /must be a list/, 2],
    ['permissions: []\n  - action: read', /must be a list/, 2],
    ['permissions:\n  read: allow', /isn't part of/, 3],
    ['permissions:\n  - action: read\n    effect: allow', /no "resource"/, 3],
    ['permissions:\n  - action: read\n    resource: *\n    effect: allow', /quotes/, 4],
    ['permissions:\n  - action: read\n    resource: "*"\n    effect: maybe', /allow, ask or deny/, 3],
    ['permissions:\n  - action: read\n    resource: "*"\n    effect: allow\n    effect: deny', /twice/, 6],
    ['permissions:\n  - action: read\n   resource: "*"\n    effect: allow', /isn't part of/, 4],
    ['permissions:\n  - action: read\n    resource: "*"\n    effect: allow\n   - action: x', /same indentation/, 6],
    ['permissions:\n  - { action: read, resource: *, effect: allow }', /quotes/, 3],
    ['permissions:\n  - { action: read, resource: "*", effect: allow, }', /in braces/, 3],
    ['permissions:\n  - { action: read, resource: "*", effect: allow } x', /in braces/, 3],
    ['permissions:\n  - { action: read, resource: "*", effect: allow, note: x }', /not "note"/, 3],
    ['permissions:\n  - { action:read, resource: "*", effect: allow }', /in braces/, 3],
    ['permissions:\n  - &a { action: read, resource: "*", effect: allow }', /isn't part of/, 3],
    ['permissions:\n\t- { action: read, resource: "*", effect: allow }', /tabs/, 3],
  ];
  for (const [head, message, line] of bad) {
    const result = oc.parseAgent(file(head));
    assert.match(result.error || 'no error', message, head);
    assert.equal(result.line, line, head);
  }
  assert.match(oc.parseAgent('Do it.').error, /no frontmatter/);
  assert.match(oc.parseAgent(file('mode: all').replace('---', '---js')).error, /no frontmatter/);
  assert.match(oc.parseAgent('---\nmode: all\n').error, /closing/);
  assert.match(oc.parseAgent(file('mode: all', ' ')).error, /no instructions/);
});

test('the key of an agent: its path and its whole text, not its line endings', () => {
  const key = oc.agentKey('p/opencode/agents/a.md', 'one\ntwo\n');
  assert.equal(oc.agentKey('p/opencode/agents/a.md', '\ufeffone\r\ntwo\r\n'), key);
  assert.notEqual(oc.agentKey('p/opencode/agents/a.md', 'one\ntwo \n'), key);
  assert.notEqual(oc.agentKey('p/opencode/agents/b.md', 'one\ntwo\n'), key);
});

test('convertAgent: name, description, body; the result is stable and names what is lost', () => {
  const { text, lost } = oc.convertAgent({
    stem: 'reviewer',
    text: file('description: "Reviews: all"\nmodel: fast-1\nis_background: true\nreadonly: false\ncolour: red', '\nReview.\n\n'),
  });
  assert.equal(text, '---\nname: reviewer\ndescription: "Reviews: all"\nmode: subagent\n---\n\nReview.\n');
  assert.deepEqual(lost, ['model: fast-1', 'is_background: true', 'colour: red']);
  assert.deepEqual(oc.convertAgent({ stem: 'a', text: file('name: b\nmodel: inherit\nis_background: false') }).lost, []);
  assert.match(oc.convertAgent({ stem: '10', text: 'Text' }).text, /^---\nname: "10"\nmode: subagent\n---\nText\n$/);
});

test('convertAgent: readonly becomes permissions, however it is written, or is refused', () => {
  for (const head of ['readonly: true', 'readonly: "true"', 'readonly: True # yes', '  name: a\n  readonly: true']) {
    const { text, error } = oc.convertAgent({ stem: 'a', text: file(head) });
    assert.equal(error, undefined, head);
    // what each action gives, the last matching rule winning, written here and not taken from READONLY
    const { permissions } = oc.parseAgent(text).agent;
    const effect = (action, resource = 'x') => permissions.filter((r) => matches(action, r.action) && matches(resource, r.resource)).at(-1).effect;
    assert.deepEqual({
      edit: effect('edit'), subagent: effect('subagent'), unknown: effect('something'),
      file: effect('read', 'src/a.js'), env: effect('read', '.env'), local: effect('read', 'app/.env.local'), example: effect('read', '.env.example'),
      glob: effect('glob'), grep: effect('grep'), web: effect('webfetch'), search: effect('websearch'), skill: effect('skill'),
      shell: effect('shell', 'git diff'), outside: effect('external_directory', '/other/*'),
    }, {
      edit: 'deny', subagent: 'deny', unknown: 'deny',
      file: 'allow', env: 'ask', local: 'ask', example: 'allow',
      glob: 'allow', grep: 'allow', web: 'allow', search: 'allow', skill: 'allow',
      shell: 'ask', outside: 'ask',
    }, head);
  }
  for (const head of ['"readonly": true', 'readonly : true', 'readonly: yes', 'readonly: !!bool true', 'readonly: "tr\n  ue"', 'readonly:\n  true x',
    '"read\\u006fnly": true', '<<: {readonly: true}', 'base: &b {readonly: true}\n<<: *b',
    'readonly:\n# c\n  true', 'readonly:\n  true', 'readonly:', '!!str readonly: true']) {
    assert.ok(oc.convertAgent({ stem: 'a', text: file(head) }).error, head);
  }
});

test('convertAgent: a readonly inside the value of another key is not the agent\'s', () => {
  for (const inside of ['extra: {\nreadonly: false\n}', 'extra: [\nreadonly: false\n]', 'extra: "\nreadonly: false\n"']) {
    const { text, error } = oc.convertAgent({ stem: 'a', text: file(`${inside}\nreadonly: true`) });
    assert.ok(error || oc.parseAgent(text).agent.permissions.length > 0, inside);
  }
});

test('convertAgent: a file that can\'t be read, or has no text, is an error', () => {
  assert.match(oc.convertAgent({ stem: 'a', text: file('description: a: b') }).error, /can't be read/);
  assert.match(oc.convertAgent({ stem: 'a', text: file('name: a', '') }).error, /no instructions/);
});

test('convertServer: OpenCode\'s structure, variables as they are written', () => {
  assert.deepEqual(oc.convertServer({ command: 'npx', args: ['-y', 'x'], env: { TOKEN: '${env:TOKEN}', N: 1 }, cwd: '${workspaceFolder}', envFile: '.env' }), {
    entry: { type: 'local', command: ['npx', '-y', 'x'], cwd: '${workspaceFolder}', environment: { TOKEN: '${env:TOKEN}', N: '1' } },
    lost: ['envFile'],
  });
  assert.deepEqual(oc.convertServer({ type: 'http', url: 'https://x.test/${env:A}', headers: { Authorization: 'Bearer ${env:T}' }, auth: { s: 'secret' } }), {
    entry: { type: 'remote', url: 'https://x.test/${env:A}', headers: { Authorization: 'Bearer ${env:T}' } },
    lost: ['auth'],
  });
  for (const bad of [null, {}, { command: 'x', args: 'y' }, { command: 'x', args: [{}] }, { url: 'x', headers: { a: null } }]) {
    assert.ok(oc.convertServer(bad).error, JSON.stringify(bad));
  }
});

test('parseServer refuses what OpenCode would not run as written', () => {
  assert.ok(oc.parseServer({ type: 'local', command: ['x'], timeout: { startup: 5 }, disabled: true }).server);
  // OpenCode 2.6.7 refuses these when a plugin gives them
  for (const timeout of [5000, { startup: 1.5 }, { startup: 0 }, { startup: '5' }]) {
    assert.match(oc.parseServer({ type: 'local', command: ['x'], timeout }).error, /"timeout" must be an object of whole milliseconds/);
  }
  assert.ok(oc.parseServer({ type: 'remote', url: 'https://x.test', oauth: false }).server);
  for (const bad of [[], { command: ['x'] }, { type: 'toString' }, { type: { toString: null }, command: ['x'] }, { type: ['local'], command: ['x'] }, { type: 'local' }, { type: 'local', command: 'x' }, { type: 'local', command: [] },
    { type: 'local', command: ['x'], env: {} }, { type: 'remote', url: '' }, { type: 'remote', url: 'x', headers: { a: 1 } }]) {
    assert.ok(oc.parseServer(bad).error, JSON.stringify(bad));
  }
});

test('the record: sorted, read back, refused when unknown', () => {
  const e = { source: 's', written: 'w' };
  const text = oc.recordText({ agents: { 'b.md': e, 'a.md': e }, servers: {} });
  assert.ok(text.indexOf('"a.md"') < text.indexOf('"b.md"'));
  assert.deepEqual(oc.parseRecord(`\ufeff${text}`).record, { agents: { 'a.md': e, 'b.md': e }, servers: {} });
  for (const bad of ['{', '[]', '{"version":2,"agents":{},"servers":{}}', '{"version":1,"agents":{"a":{}},"servers":{}}', '{"version":1,"agents":{}}']) {
    assert.ok(oc.parseRecord(bad).error, bad);
  }
});

// A plugin `p` with an agent, a nested one and a server, and their OpenCode versions.
function converted(t) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const agent = file('description: Reviews.');
  const deep = file('description: Deep.');
  const server = { command: 'x', env: { A: '1', B: '2' } };
  writeFile(root, 'p/.cursor-plugin/plugin.json', '{"name":"p"}');
  writeFile(root, 'p/agents/a.md', agent);
  writeFile(root, 'p/agents/sub/deep.md', deep);
  writeFile(root, 'p/mcp.json', JSON.stringify({ mcpServers: { s: server } }));
  const text = oc.convertAgent({ stem: 'a', text: agent }).text;
  const { entry } = oc.convertServer(server);
  writeFile(root, 'p/opencode/agents/a.md', text);
  writeFile(root, 'p/opencode/agents/sub/deep.md', oc.convertAgent({ stem: 'deep', text: deep }).text);
  writeFile(root, 'p/opencode/mcp.json', JSON.stringify({ servers: { s: entry } }));
  writeFile(root, 'p/opencode/converted.json', oc.recordText({
    agents: { 'a.md': { source: oc.textHash(agent), written: oc.textHash(text) }, 'sub/deep.md': { source: oc.textHash(deep), written: 'x' } },
    servers: { s: { source: oc.serverHash(server), written: oc.serverHash(entry) } },
  }));
  const addRecord = ({ agents = {}, servers = {} }) => {
    const file = 'p/opencode/converted.json';
    const { record } = oc.parseRecord(fs.readFileSync(path.join(root, file), 'utf8'));
    writeFile(root, file, oc.recordText({ agents: { ...record.agents, ...agents }, servers: { ...record.servers, ...servers } }));
  };
  const read = () => {
    const catalog = readCatalog(root);
    const plugin = catalog.plugins[0];
    return {
      plugin,
      states: Object.fromEntries(plugin.children.map((c) => [c.id, c.openCode?.state])),
      problems: [...(plugin.problems || []), ...plugin.children.flatMap((c) => c.problems || [])].map((p) => `${p.severity} ${path.relative(root, p.file).split(path.sep).join('/')}`),
      child: (id) => plugin.children.find((c) => c.id === id),
    };
  };
  return { root, agent, server, read, addRecord, write: (rel, text2) => writeFile(root, rel, text2) };
}

test('states: Converted, without a problem, also with other line endings and another order of the JSON', (t) => {
  const f = converted(t);
  const all = { 'p/agents/a.md': 'Converted', 'p/agents/sub/deep.md': 'Converted', 'p/mcp/s': 'Converted' };
  assert.deepEqual(f.read().states, all);
  f.write('p/agents/a.md', f.agent.replace(/\n/g, '\r\n'));
  f.write('p/mcp.json', JSON.stringify({ mcpServers: { s: { env: { B: '2', A: '1' }, command: 'x' } } }, null, 4));
  const { states, problems, plugin, child } = f.read();
  assert.deepEqual(states, all);
  assert.deepEqual(problems, []);
  assert.deepEqual(plugin.openCode, { orphans: [], unusable: [] });
  assert.equal(child('p/agents/sub/deep.md').openCode.agent.name, 'deep');
  assert.deepEqual(child('p/mcp/s').openCode.server.command, ['x']);
  assert.deepEqual(readPlugin(path.join(f.root, 'p')).children.map((c) => c.openCode.state), ['Converted', 'Converted', 'Converted']);
});

test('states: Outdated is still used, and is a warning', (t) => {
  const f = converted(t);
  f.write('p/agents/a.md', f.agent.replace('Do it', 'Do more'));
  f.write('p/mcp.json', JSON.stringify({ mcpServers: { s: { command: 'y' } } }));
  const { states, problems, child } = f.read();
  assert.deepEqual(states, { 'p/agents/a.md': 'Outdated', 'p/agents/sub/deep.md': 'Converted', 'p/mcp/s': 'Outdated' });
  assert.ok(child('p/agents/a.md').openCode.agent);
  assert.deepEqual(problems, ['warning p/opencode/agents/a.md', 'warning p/opencode/mcp.json']);
});

test('states: Not converted, Invalid and Orphan', (t) => {
  const f = converted(t);
  f.write('p/agents/new.md', f.agent);
  f.write('p/opencode/agents/a.md', file('readonly: true'));
  f.write('p/opencode/agents/gone.md', file('mode: all'));
  const gone = { source: 'old', written: 'old' };
  f.addRecord({ agents: { 'gone.mdc': gone }, servers: { old: gone } });
  f.write('p/opencode/mcp.json', JSON.stringify({ servers: { s: { type: 'local' }, old: { type: 'remote', url: 'x' } } }));
  const { states, problems, plugin, child } = f.read();
  assert.deepEqual(states, {
    'p/agents/a.md': 'Invalid', 'p/agents/new.md': 'Not converted', 'p/agents/sub/deep.md': 'Converted', 'p/mcp/s': 'Invalid',
  });
  assert.equal(child('p/agents/a.md').openCode.agent, undefined);
  assert.deepEqual(plugin.openCode.orphans.map((o) => [o.kind, o.name]), [['agent', 'gone'], ['mcp', 'old']]);
  assert.deepEqual(problems, [
    'warning p/opencode/agents/gone.md', 'warning p/opencode/mcp.json', 'error p/opencode/agents/a.md', 'warning p/agents/new.md', 'error p/opencode/mcp.json',
  ]);
});

test('states: a damaged record or servers file is one error, which quotes nothing of it', (t) => {
  const f = converted(t);
  f.write('p/opencode/converted.json', '<<<<<<< secret');
  f.write('p/opencode/mcp.json', '{ "servers": secret');
  const { states, problems, plugin } = f.read();
  assert.deepEqual(states, { 'p/agents/a.md': 'Not converted', 'p/agents/sub/deep.md': 'Not converted', 'p/mcp/s': 'Invalid' });
  const published = readCatalog(f.root, { view: 'opencode' }).plugins[0].children.filter((child) => child.host === 'opencode');
  assert.deepEqual(published.map((c) => [c.openCode.state, c.openCode.agent]), [['Invalid', undefined], ['Invalid', undefined]]);
  assert.deepEqual(problems, ['error p/opencode/converted.json', 'error p/opencode/mcp.json']);
  assert.doesNotMatch(JSON.stringify(plugin), /secret/);
});

test('states: two agents with the same OpenCode version have none', (t) => {
  const f = converted(t);
  f.write('p/agents/A.mdc', f.agent);
  const { states, child, plugin } = f.read();
  assert.equal(states['p/agents/a.md'], 'Invalid');
  assert.equal(states['p/agents/A.mdc'], 'Not converted');
  assert.match(child('p/agents/a.md').openCode.reason, /agents\/A\.mdc/i);
  assert.deepEqual(plugin.openCode.orphans, []);
});

test('a plugin without an opencode folder, or whose paths are declared, gets nothing', (t) => {
  const f = converted(t);
  f.write('p/.cursor-plugin/plugin.json', '{"name":"p","agents":"./agents/","mcpServers":"./mcp.json"}');
  assert.deepEqual(f.read().plugin.openCode, { orphans: [], unusable: [] });
  f.write('p/.cursor-plugin/plugin.json', '{"name":"p"}');
  fs.rmSync(path.join(f.root, 'p', 'opencode'), { recursive: true });
  const { plugin } = f.read();
  assert.equal('openCode' in plugin, false);
  assert.equal(plugin.problems, undefined);
  assert.ok(plugin.children.every((c) => !('openCode' in c) && !c.problems));
});

test('an agent whose version is a link, or is below one, has none, also in a folder that the link check skips', (t) => {
  if (process.platform === 'win32') {
    t.skip('needs links');
    return;
  }
  const f = converted(t);
  f.write('p/agents/venv/one.md', f.agent);
  f.write('p/agents/venv/sub/two.md', f.agent);
  f.write('elsewhere/two.md', file('mode: all'));
  fs.mkdirSync(path.join(f.root, 'p/opencode/agents/venv'));
  fs.symlinkSync(path.join(f.root, 'elsewhere/two.md'), path.join(f.root, 'p/opencode/agents/venv/one.md'));
  fs.symlinkSync(path.join(f.root, 'elsewhere'), path.join(f.root, 'p/opencode/agents/venv/sub'));
  // the linked files are executable, one linked folder has a version with another capital, and a folder has a version's name
  f.write('elsewhere/Three.md', file('mode: all'));
  f.write('p/agents/venv/sub/three.md', f.agent);
  fs.chmodSync(path.join(f.root, 'elsewhere/two.md'), 0o755);
  f.write('p/agents/dir.md', f.agent);
  fs.mkdirSync(path.join(f.root, 'p/opencode/agents/dir.md'));
  const { states } = f.read();
  assert.deepEqual(['venv/one', 'venv/sub/two', 'venv/sub/three', 'dir'].map((n) => states[`p/agents/${n}.md`]), Array(4).fill('Not converted'));
});

test('an orphan is found however deep it is', (t) => {
  const f = converted(t);
  const deep = `${'d/'.repeat(14)}old`;
  f.write(`p/opencode/agents/${deep}.md`, file('mode: all'));
  f.addRecord({ agents: { [`${deep}.mdc`]: { source: 'old', written: 'old' } } });
  assert.deepEqual(f.read().plugin.openCode.orphans.map((o) => o.name), [deep]);
});

test('names that a disk takes for one, in either Unicode normalization or in capitals, have the same version', (t) => {
  for (const [one, two] of [['caf\u00e9', 'cafe\u0301'], ['\u03c3', '\u03c2'], ['a', 'A']]) {
    assert.equal(oc.outputKey(`${one}.md`), oc.outputKey(`${two}.mdc`));
    const f = converted(t);
    f.write(`p/agents/n/${one}.md`, f.agent);
    f.write(`p/agents/n/${two}.mdc`, f.agent);
    const states = Object.entries(f.read().states).filter(([id]) => id.startsWith('p/agents/n/'));
    assert.deepEqual(states.map(([, state]) => state), ['Not converted', 'Not converted']);
  }
});

test('a version that can\'t be read is an error for a publication, not a missing one', (t) => {
  const f = converted(t);
  assert.ok(readStrictly(() => readCatalog(f.root)));
  const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
  for (const name of ['opencode/agents/a.md', 'opencode/agents', 'opencode/mcp.json', 'opencode/converted.json']) {
    const guard = (fn) => (target, ...rest) => {
      if (path.resolve(String(target)) === path.join(f.root, 'p', ...name.split('/'))) {
        throw denied;
      }
      return fn(target, ...rest);
    };
    const failing = { ...fs, readFileSync: guard(fs.readFileSync), readdirSync: guard(fs.readdirSync) };
    assert.throws(() => readStrictly(() => readCatalog(f.root, { fs: failing })), /denied/, name);
  }
});

test('convertAgent: a key that can\'t be read plainly is an error of that agent, never an exception', () => {
  for (const key of ['"custom["', '"a(b"', '"a\\x62"', '&a key']) {
    assert.match(oc.convertAgent({ stem: 'a', text: file(`${key}: value`) }).error || '', /can't be converted|can't be read/, key);
  }
  assert.deepEqual(oc.convertAgent({ stem: 'a', text: file('"a.b-c": value\ncl\u00e9: x') }).lost, ['a.b-c', 'cl\u00e9: x']);
});

test('spellingError: a name that some disk takes for the one wanted is an error, on every disk', (t) => {
  const f = converted(t);
  f.write('q/opencode/agents/team/A.md', 'x\n');
  const at = (rel, except) => oc.spellingError(fs, path.join(f.root, 'q'), rel, except);
  assert.equal(at('opencode/agents/team/A.md'), '');
  assert.equal(at('opencode/agents/team/b.md'), '');
  assert.equal(at('opencode/agents/other/a.md'), '');
  assert.equal(at('opencode/agents/team/a.md'), 'the name of opencode/agents/team/A.md must be exactly opencode/agents/team/a.md');
  assert.equal(at('opencode/agents/Team/A.md'), 'the name of opencode/agents/team must be exactly opencode/agents/Team');
  assert.equal(at('opencode/agents/team/a.md', 'opencode/agents/team/A.md'), '');
  const closed = { ...fs, readdirSync: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
  assert.match(oc.spellingError(closed, f.root, 'opencode/agents/a.md'), /can't be read/);
});

test('a version with another capital, or beside one, is Invalid and names the file to rename', (t) => {
  const f = converted(t);
  f.write('p/agents/venv/one.md', f.agent);
  f.write('p/opencode/agents/venv/One.md', file('name: found\nmode: all'));
  f.addRecord({ agents: { 'venv/one.md': { source: 'x', written: 'x' } } });
  const dir = path.join(f.root, 'p/opencode/agents/venv');
  // as a case-sensitive disk lists both
  const both = { ...fs, readdirSync: (d, o) => (path.resolve(d) === dir
    ? [...fs.readdirSync(d, o), { name: 'one.md', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false }]
    : fs.readdirSync(d, o)) };
  for (const listing of [fs, both]) {
    const child = readCatalog(f.root, { fs: listing }).plugins[0].children.find((c) => c.id === 'p/agents/venv/one.md');
    assert.deepEqual([child.openCode.state, child.openCode.agent], ['Invalid', undefined]);
    assert.match(child.openCode.reason, /venv\/One\.md must be exactly .*venv\/one\.md/);
  }
});

test('an opencode/ folder without a version: the items are Not converted; without the folder they have no state', (t) => {
  const f = converted(t);
  fs.rmSync(path.join(f.root, 'p/opencode'), { recursive: true });
  assert.deepEqual([...new Set(Object.values(f.read().states))], [undefined]);
  f.write('p/opencode/README.md', 'soon\n');
  assert.equal(f.read().states['p/agents/a.md'], 'Not converted');
});
