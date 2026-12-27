'use strict';

// The MCP servers that the plugin's entry point gives to OpenCode (request 75): their variables, and a fake of OpenCode's
// registry whose editor is built again at each run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const collisions = require('../opencode/collisions');
const index = require('../opencode/index');
const servers = require('../opencode/servers');
const { makeBase, makeManager } = require('./opencode-helpers');
const { writeFile } = require('./helpers');

const SECRET = 'S3CRET-TOKEN';
const FILE = 'review/opencode/mcp.json';
const LINT = { type: 'local', command: ['node', '${CURSOR_PLUGIN_ROOT}/scripts/check.sh', '${env:TICKETS_TOKEN}'], cwd: '${CURSOR_PLUGIN_ROOT}/scripts' };
const TICKETS = { type: 'remote', url: 'https://tickets.example/mcp', headers: { Authorization: 'Bearer ${TICKETS_TOKEN}' } };
const file = (entries) => JSON.stringify({ servers: entries }, null, 2);
const BOTH = file({ lint: LINT, tickets: TICKETS });

test('each variable form is replaced once, and what is not one stays', () => {
  const pluginDir = 'C:\\data\\snapshots\\review';
  const env = { TOKEN: 't', 'api-key': 'k', EMPTY: '', AGAIN: '${TOKEN}', constructorless: 'x' };
  const expand = (text) => servers.expandServer({ type: 'remote', url: text }, {
    env, pluginDir, projectDir: path.join('work', 'shop'), home: 'h',
  });
  const cases = [
    ['${CURSOR_PLUGIN_ROOT}/a', `${pluginDir}/a`], ['${userHome}', 'h'], ['${workspaceFolder}', path.join('work', 'shop')],
    ['${workspaceFolderBasename}', 'shop'], ['a${pathSeparator}b${/}c', `a${path.sep}b${path.sep}c`],
    ['${env:TOKEN}-${env:api-key}', 't-k'], ['${TOKEN}', 't'], ['${AGAIN}', '${TOKEN}'], ['${env:AGAIN}', '${TOKEN}'],
    ['${TOKEN:-d}', 't'], ['${NONE:-d}', 'd'], ['${EMPTY:-d}', 'd'], ['${NONE:-}', ''], ['${env:EMPTY}|${EMPTY}', '|'],
    ['${input:x} $TOKEN ${a b} ${} ${env:}', '${input:x} $TOKEN ${a b} ${} ${env:}'],
  ];
  for (const [text, expected] of cases) {
    assert.deepEqual([expand(text).server.url, expand(text).missing], [expected, []], text);
  }
  assert.deepEqual(
    [expand('${env:NONE}|${OTHER}|${NONE}|${constructor}').server.url, expand('${env:NONE}|${OTHER}|${NONE}|${constructor}').missing],
    ['|${OTHER}|${NONE}|${constructor}', ['NONE', 'OTHER', 'constructor']],
  );
});

test('every text of a server is expanded, its other fields are not', () => {
  const local = { type: 'local', command: ['${A}', 'x ${A}'], cwd: '${A}', environment: { '${A}': '${A}' }, timeout: 5 };
  const given = servers.expandServer(local, { env: { A: '1' }, pluginDir: '/p' });
  assert.deepEqual(given.server, { type: 'local', command: ['1', 'x 1'], cwd: '1', environment: { '${A}': '1' }, timeout: 5 });
  assert.equal(local.cwd, '${A}', 'the server that was read is left as it is');
  const remote = servers.expandServer({ type: 'remote', url: '${A}', headers: { H: '${A}' } }, { env: { A: '2' }, pluginDir: '/p' });
  assert.deepEqual(remote.server, { type: 'remote', url: '2', headers: { H: '2' } });
  assert.equal(servers.usesPluginRoot({ type: 'local', command: ['a'], environment: { D: '${CURSOR_PLUGIN_ROOT}/d' } }), true);
  assert.equal(servers.usesPluginRoot(local), false);
  assert.equal(servers.pluginDirOf(path.join('s', 'review', 'opencode', 'mcp.json')), path.join('s', 'review'));
  assert.deepEqual([servers.listed(['a']), servers.listed(['a', 'b']), servers.listed(['a', 'b', 'c'])], ['a', 'a and b', 'a, b and c']);
});

test('a name that OpenCode has already wins, and of two team servers the first', () => {
  const item = (id, name) => ({ id, kind: 'mcp', name, openCodeName: name });
  const { active, collisions: found } = collisions.resolveCollisions({
    items: [item('a:p/mcp/lint', 'lint'), item('b:p/mcp/lint', 'lint'), item('a:p/mcp/mine', 'mine')],
    builtins: { servers: ['mine'] },
  });
  assert.deepEqual(active.servers.map((s) => s.id), ['a:p/mcp/lint']);
  assert.deepEqual([found.get('b:p/mcp/lint').winner, found.get('a:p/mcp/mine').kind], ['a:p/mcp/lint', 'local']);
});

// A project in an OpenCode that builds the editor again at each run of the transform and each reload, as 2.6.7 does.
// fake: the personal names, the status of a server, what a reload gives, the names that `set` refuses, and `late`: a reload
// runs the transform after it returned. emits: how many times the windows were told that something changed.
async function session(t, options, { env = {}, projectDir, fake: initial = {} } = {}) {
  const fake = { personal: [], unlisted: [], status: {}, broken: [], reload: async () => {}, given: new Map(), ...initial };
  const log = [];
  let transform = null;
  const emits = { count: 0 };
  const run = () => {
    const names = new Map([...fake.personal, ...fake.unlisted].map((name) => [name, { disabled: true }]));
    fake.given = new Map();
    transform({
      list: () => [...names].filter(([name]) => !fake.unlisted.includes(name)),
      get: (name) => names.get(name),
      set: (name, config) => {
        if (fake.broken.includes(name)) {
          throw new Error(`cannot add ${JSON.stringify(config)}`);
        }
        names.set(name, config);
        fake.given.set(name, config);
      },
    });
  };
  let handlers = null;
  const skills = { transform: null };
  const project = projectDir || path.join(path.dirname(options.dataDir), 'project');
  const handle = await index.setup({
    location: { directory: project },
    skill: {
      transform: async (fn) => {
        skills.transform = () => fn({ add: () => {}, list: () => [] });
        skills.transform();
      },
      reload: async () => skills.transform(),
    },
    mcp: {
      transform: async (fn) => { transform = fn; run(); },
      reload: () => {
        if (fake.late) {
          setImmediate(run);
        } else {
          run();
        }
        return fake.reload();
      },
      list: async () => ({
        data: [...fake.personal, ...fake.given.keys()].map((name) => ({ name, status: { status: fake.status[name] || 'connected' } })),
      }),
    },
    rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => { emits.count++; } } }; } },
  }, {
    ...options,
    env: { ...process.env, TICKETS_TOKEN: undefined, ...env },
    managedDir: path.join(options.dataDir, '..', 'managed'),
    log: (line) => log.push(line),
  });
  t.after(() => handle.dispose());
  const state = () => handlers.getState({}, {});
  const row = async (name) => (await state()).plugins.flatMap((p) => [...p.items, ...p.unsupported]).find((i) => i.kind === 'mcp' && i.name === name);
  const check = () => [...globalThis[Symbol.for('opencode.teamPlugins.instances')]]
    .find((e) => e.dataDir === path.resolve(options.dataDir)).check();
  return { fake, emits, handlers, log, state, row, check, project };
}

const filesText = (m) => [m.mgr.paths.resolvedFile, m.mgr.paths.loadErrorsFile]
  .map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')).join('\n');

test('a local and a remote server are given expanded, and no value is written, answered or logged', async (t) => {
  const m = await makeManager(t, { [FILE]: BOTH });
  const s = await session(t, m.options, { env: { TICKETS_TOKEN: SECRET } });
  const lint = s.fake.given.get('lint');
  const pluginDir = path.dirname(lint.cwd);
  assert.ok(pluginDir.startsWith(m.mgr.paths.snapshotsDir), 'the folder in the snapshot');
  assert.deepEqual(lint, { type: 'local', command: ['node', `${pluginDir}/scripts/check.sh`, SECRET], cwd: `${pluginDir}/scripts` });
  assert.deepEqual(s.fake.given.get('tickets'), { ...TICKETS, headers: { Authorization: `Bearer ${SECRET}` } });
  assert.equal((await s.row('lint')).loaded, true);
  assert.deepEqual((await s.row('lint')).warnings.filter((w) => w.includes('set where')), []);

  s.fake.reload = async () => { throw new Error(`ChildProcess.spawn (${SECRET})`); };
  await s.handlers.reload({ force: true }, {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(s.log.includes('cannot reload the MCP servers'), s.log.join('\n'));
  // it is given again at the next check, though nothing changed
  let asked = 0;
  s.fake.reload = async () => { asked++; };
  await s.check();
  assert.equal(asked, 1);

  s.fake.broken = ['lint'];
  await s.handlers.reload({ force: true }, {});
  assert.deepEqual([...s.fake.given.keys()], ['tickets'], 'one that is refused does not stop the next');
  assert.ok(s.log.includes('cannot add the MCP server lint'));

  const answered = JSON.stringify(await s.state());
  for (const text of [answered, filesText(m), s.log.join('\n')]) {
    assert.ok(!text.includes(SECRET), text);
  }
});

test('a ticked server names the variables that are not set, an unticked one says nothing', async (t) => {
  const m = await makeManager(t, { [FILE]: file({ lint: { ...LINT, command: ['x', '${env:TICKETS_TOKEN}', '${OTHER}'] }, tickets: TICKETS }) });
  const s = await session(t, m.options);
  const unset = async (name) => (await s.row(name)).warnings.filter((w) => w.includes('where OpenCode runs'));
  assert.deepEqual(await unset('lint'), ['TICKETS_TOKEN and OTHER aren\'t set where OpenCode runs']);
  assert.deepEqual(await unset('tickets'), ['TICKETS_TOKEN isn\'t set where OpenCode runs']);
  assert.equal(s.fake.given.get('tickets').headers.Authorization, 'Bearer ${TICKETS_TOKEN}', 'still started');
  await s.handlers.toggleItem({ id: 'team-test:review/mcp/tickets', checked: false }, {});
  assert.deepEqual(await unset('tickets'), []);
  assert.deepEqual([...s.fake.given.keys()], ['lint']);
});

test('a personal server keeps its name, also a disabled one, and an empty address registers nothing', async (t) => {
  const m = await makeManager(t, { [FILE]: file({ lint: LINT, tickets: { type: 'remote', url: '${env:NOWHERE}' } }) });
  const s = await session(t, m.options, { fake: { personal: ['lint'] } });
  assert.deepEqual([...s.fake.given.keys()], []);
  const lint = await s.row('lint');
  assert.deepEqual([lint.collision.winner, lint.loaded], ['personal/project OpenCode item', false]);
  s.fake.personal = [];
  await s.handlers.reload({ force: true }, {});
  assert.deepEqual([...s.fake.given.keys()], ['lint']);
  // the editor's own answer counts, also for a name that its list didn't give
  s.fake.unlisted = ['lint'];
  await s.handlers.reload({ force: true }, {});
  assert.deepEqual([...s.fake.given.keys()], []);
});

test('a local clone: its servers wait for nothing, an edit reaches OpenCode, a linked file registers none', async (t) => {
  const base = makeBase(t);
  const mine = base.clone();
  writeFile(mine, FILE, file({ lint: LINT }));
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const s = await session(t, base.options, { fake: { personal: ['docs'] } });
  assert.equal(s.fake.given.get('lint').cwd, `${path.join(mine, 'review')}/scripts`);
  assert.equal((await s.row('lint')).paused, undefined);

  writeFile(mine, FILE, file({ lint: { ...LINT, command: ['other'] } }));
  assert.equal(await s.check(), true);
  assert.deepEqual(s.fake.given.get('lint').command, ['other']);

  const real = path.join(base.root, 'outside.json');
  fs.renameSync(path.join(mine, FILE), real);
  try {
    fs.symlinkSync(real, path.join(mine, FILE), 'file');
  } catch (err) {
    t.skip(`cannot make a link: ${err.code}`);
    return;
  }
  await s.check();
  assert.deepEqual([[...s.fake.given.keys()], s.fake.personal], [[], ['docs']]);
});

test('the windows are told when OpenCode takes the servers after its reload was asked for', async (t) => {
  const m = await makeManager(t, { [FILE]: BOTH });
  const s = await session(t, m.options);
  s.fake.late = true;
  for (const checked of [false, true]) {
    await s.handlers.toggleItem({ id: 'team-test:review/mcp/tickets', checked }, {});
    const told = s.emits.count;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(s.emits.count > told, 'told again');
    assert.equal((await s.row('tickets')).loaded, checked);
  }
  const told = s.emits.count;
  await s.handlers.reload({ force: true }, {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.emits.count, told, 'nothing changed');
});

test('a reload of the servers that never ends delays neither a tick nor a sync', async (t) => {
  const m = await makeManager(t, { [FILE]: BOTH });
  const s = await session(t, m.options);
  let reloads = 0;
  s.fake.reload = () => {
    reloads++;
    return new Promise(() => {});
  };
  let timer;
  const inTime = (promise, what) => Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} waits`)), 20000); }),
  ]).finally(() => clearTimeout(timer));
  await inTime(s.handlers.toggleItem({ id: 'team-test:review/mcp/tickets', checked: false }, {}), 'the tick');
  await inTime(s.handlers.syncNow({}, {}), 'the sync');
  assert.ok(reloads > 0);
  assert.deepEqual([...s.fake.given.keys()], ['lint']);
});

test('an automatic update asks only about a server that is connected, in any open project', async (t) => {
  const m = await makeManager(t, { [FILE]: BOTH });
  const state = path.join(m.mgr.paths.stateDir, `${m.key}.json`);
  const age = () => fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), at: '2000-01-01T00:00:00Z' }));
  const first = await session(t, m.options, { fake: { status: { lint: 'failed' } } });
  const other = await session(t, m.options, { projectDir: path.join(m.root, 'other'), fake: { status: { lint: 'connected' } } });
  m.push({ 'review/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: d\n---\nchanged\n' });
  age();
  const waits = await first.handlers.syncNow({ timed: true }, {});
  assert.deepEqual([waits.results[0].kind, waits.questions.length], ['waiting', 1]);
  assert.match(waits.questions[0].text, /the MCP server lint,/);

  first.fake.status.lint = 'connected'; // in both projects: named once
  age();
  await first.handlers.syncNow({ timed: true }, {});
  assert.deepEqual((await first.state()).repositories[0].restarts, ['lint']);
  first.fake.status.lint = 'failed';

  other.fake.status.lint = 'failed';
  age();
  assert.equal((await first.handlers.syncNow({ timed: true }, {})).results[0].kind, 'updated');
});

test('a ticked plugin that leaves the marketplace asks about a server connected in another project only', async (t) => {
  const m = await makeManager(t, { [FILE]: BOTH });
  const state = path.join(m.mgr.paths.stateDir, `${m.key}.json`);
  await m.mgr.toggleItem({ id: 'team-test:docs', checked: true });
  const first = await session(t, m.options, { fake: { status: { lint: 'failed', tickets: 'failed' } } });
  await session(t, m.options, { projectDir: path.join(m.root, 'other'), fake: { status: { tickets: 'failed' } } });
  m.push({ '.cursor-plugin/marketplace.json': JSON.stringify({ name: 'team-test', plugins: [{ name: 'review', source: './review' }] }) });
  fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), at: '2000-01-01T00:00:00Z' }));
  const waits = await first.handlers.syncNow({ timed: true }, {});
  assert.deepEqual([waits.results[0].kind, waits.questions.length], ['waiting', 1]);
  assert.match(waits.questions[0].text, /the MCP server lint,/);
});
