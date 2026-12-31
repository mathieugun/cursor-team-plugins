'use strict';

// Whether a team server works (request 86): the states that OpenCode gives, what of its errors leaves the plugin, when the
// windows are told, and Try again.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { connectionOf } = require('../opencode/connection');
const { makeBase, openPlugin } = require('./opencode-helpers');
const { writeFile } = require('./helpers');

const SERVERS = 'review/opencode/mcp.json';
const LINT = 'team-test:review/opencode/mcp/lint';
const TICKETS = 'team-test:review/opencode/mcp/tickets';
const RENAMED = 'renamed:review/opencode/mcp/lint';
const DELAY = 20; // from an event to the look at the states
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const looked = () => sleep(DELAY * 4);
const ok = { status: 'connected' };
const failed = (error = 'NotFound: ChildProcess.spawn (node SECRET-ARG)') => ({ status: 'failed', error });

// The texts that OpenCode 2.6.7 gave (request 86), and what each is for us.
const RAW = [
  ['Connection closed: MCP server process exited with code 3: SECRET-STDERR', { reason: 'ended', code: 3 }],
  ['Connection closed: MCP server process exited', { reason: 'ended' }],
  ['Connection closed: MCP server process exited with code 1: SECRET (HTTP 500) ECONNREFUSED', { reason: 'ended', code: 1 }],
  ['NotFound: ChildProcess.spawn (no-such-program SECRET-ARG)', { reason: 'no-program' }],
  ['PermissionDenied: ChildProcess.spawn (/x/good.js SECRET-ARG)', { reason: 'not-allowed' }],
  ['NotFound: FileSystem.access (/x/SECRET/nope)', { reason: 'no-folder' }],
  ['Request timed out', { reason: 'no-answer' }],
  ['Version negotiation probe failed: ECONNREFUSED: Unable to connect. Is the computer able to access the url?', { reason: 'unreachable' }],
  ['Version negotiation probe failed: getaddrinfo ENOTFOUND no-such-host.invalid', { reason: 'unreachable' }],
  ['Version negotiation failed: the server denied access (HTTP 403)', { reason: 'http', code: 403 }],
  ['Error POSTing to endpoint: SECRET-BODY (HTTP 404)', { reason: 'http', code: 404 }],
  ['Error POSTing to endpoint: boom SECRET-BODY (HTTP 500)', { reason: 'http', code: 500 }],
  ['Error POSTing to endpoint: SECRET-BODY', { reason: 'other' }],
  ['Version negotiation probe failed: the server answered with an unusable reply (Unexpected content type: text/html)', { reason: 'other' }],
  ['SECRET something else (HTTP 500)', { reason: 'other' }],
  [undefined, { reason: 'other' }],
];

test('each text of a failure gives its reason, and no piece of it', () => {
  for (const [error, expected] of RAW) {
    assert.deepEqual(connectionOf({ status: 'failed', error }), { status: 'failed', ...expected }, error);
  }
  for (const status of ['connected', 'pending', 'needs_auth', 'disabled']) {
    assert.deepEqual(connectionOf({ status, error: 'SECRET' }), { status });
  }
  for (const unknown of [undefined, {}, { status: 'SECRET' }]) {
    assert.equal(connectionOf(unknown), null);
  }
});

// What `ctx.event.subscribe` gives: an async iterator that `push` feeds.
function eventSource() {
  const queue = [];
  const source = { returned: false };
  let wake = null;
  let end = null;
  source.push = (event) => {
    queue.push(event);
    wake?.();
  };
  source.end = (how = 'done') => {
    end = how;
    wake?.();
  };
  source.iterator = {
    async next() {
      while (queue.length === 0 && !end) {
        await new Promise((resolve) => { wake = resolve; });
      }
      if (queue.length > 0) {
        return { value: queue.shift(), done: false };
      }
      if (end === 'throw') {
        throw new Error('SECRET-EVENTS');
      }
      return { done: true };
    },
    async return() {
      source.returned = true;
      source.end();
      return { done: true };
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
  return source;
}

// A local clone with the plugin ticked and an OpenCode version of its two servers.
async function localClone(t) {
  const base = makeBase(t);
  const mine = base.clone();
  writeFile(mine, SERVERS, JSON.stringify({ servers: { lint: { type: 'local', command: ['node', 'a.js'] }, tickets: { type: 'local', command: ['node', 'b.js'] } } }));
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  return { ...base, mine };
}

// The plugin in a project of an OpenCode with MCP servers alone. states: what `list` says, by name. reloads: what a reload
// does; by default the transform runs at once. runs: the names that each run gave.
async function openProject(t, base, { name = 'project', states = { lint: ok, tickets: ok }, subscribe = null } = {}) {
  const directory = path.join(base.root, name);
  const host = { directory, states, runs: [], log: [], emitted: 0, sources: [], filters: [], listing: null, handlers: null };
  let transform = null;
  host.run = () => {
    const items = new Map();
    transform({ list: () => [...items.keys()].map((id) => ({ id, name: id })), get: (id) => items.get(id), set: (id, value) => items.set(id, value) });
    host.runs.push([...items.keys()].sort());
  };
  host.reload = async () => host.run();
  const handle = await openPlugin({
    location: { directory },
    mcp: {
      list: () => (host.listing
        ? host.listing()
        : Promise.resolve({ data: Object.entries(host.states).map(([server, status]) => ({ name: server, status })) })),
      transform: async (fn) => { transform = fn; },
      reload: () => host.reload(),
    },
    event: {
      subscribe: (filter) => {
        subscribe?.();
        host.filters.push(filter);
        host.sources.push(eventSource());
        return host.sources.at(-1).iterator;
      },
    },
    rpc: { register: async (_def, h) => {
      host.handlers = h;
      return { dispose: () => {}, events: { emit: async () => { host.emitted++; } } };
    } },
  }, {
    ...base.options, env: {}, managedDir: path.join(base.root, 'managed'), statesDelayMs: DELAY,
    editDelayMs: 600000, catchUpMs: 600000, log: (line) => host.log.push(line),
  });
  host.run();
  host.dispose = handle.dispose;
  host.plugin = handle;
  t.after(() => {
    handle.dispose();
    assert.ok(!host.log.join('\n').includes('SECRET'), 'no error text in the log');
  });
  host.state = () => host.handlers.getState({}, {});
  host.row = async (id) => (await host.state()).plugins.flatMap((p) => p.items).find((i) => i.id === id);
  host.retry = (id) => host.handlers.retryServer({ repoKey: host.key, id }, {});
  host.event = (server, at = directory) => host.sources.at(-1).push({ type: 'mcp.status.changed', location: { directory: at }, data: { server } });
  host.key = (await host.state()).repositories[0].key;
  return host;
}

const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));

test('the row of a loaded server has its state, and no error text is answered, logged or written', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base);
  for (const [error, expected] of RAW) {
    host.states = { lint: { status: 'failed', error }, tickets: { status: 'needs_auth', error: 'SECRET' } };
    const answer = await host.state();
    assert.ok(!JSON.stringify(answer).includes('SECRET'), error);
    const items = answer.plugins.flatMap((p) => p.items);
    assert.deepEqual(items.find((i) => i.id === LINT).connection, { status: 'failed', ...expected, ref: { repoKey: host.key, id: LINT } });
    assert.equal(items.find((i) => i.id === TICKETS).connection.status, 'needs_auth');
  }
  for (const file of filesUnder(base.options.dataDir)) {
    assert.ok(!fs.readFileSync(file, 'utf8').includes('SECRET'), file);
  }
  host.states = { tickets: ok };
  assert.equal((await host.row(LINT)).connection, undefined, 'one that the list lacks');
  host.listing = async () => { throw new Error('SECRET-LIST'); };
  assert.equal((await host.row(TICKETS)).connection, undefined);
  assert.ok(host.log.includes('cannot read the states of the MCP servers'));
});

test('a state follows its server to the name its repository has now, and only a loaded one has it', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base);
  const ref = { repoKey: host.key, id: 'old-name:review/opencode/mcp/lint' };
  const rowWith = async (loadedItems) => (await base.manager().getState({ loadedItems, connections: [{ ...ref, status: 'pending' }] }))
    .plugins.flatMap((p) => p.items).find((i) => i.id === LINT);
  assert.deepEqual((await rowWith([ref])).connection, { status: 'pending', ref });
  assert.equal((await rowWith([])).connection, undefined);
});

test('the events of this project and of a team server tell the windows once, when a state differs', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base);
  assert.deepEqual(host.filters, [{ types: ['mcp.status.changed'] }], 'one subscription for all the questions');
  await host.state();
  let before = host.emitted;
  const told = () => host.emitted - before;

  host.states = { lint: failed(), tickets: ok };
  host.event('lint', path.join(base.root, 'other'));
  host.event('of-the-user');
  await looked();
  assert.equal(told(), 0, 'another project, and a server that isn\'t the team\'s');

  for (const server of ['lint', 'tickets', 'lint']) {
    host.event(server);
  }
  await looked();
  assert.equal(told(), 1);
  host.event('lint');
  await looked();
  assert.equal(told(), 1, 'the same states again');

  host.states = { lint: ok, tickets: ok };
  host.event('lint');
  await host.state(); // another window asks in between
  await looked();
  assert.equal(told(), 2);

  // a new try: a window is answered `starting`, and it ends as what was last sent
  host.states = { lint: { status: 'pending' }, tickets: ok };
  host.event('lint');
  await host.state();
  host.states = { lint: ok, tickets: ok };
  await looked();
  assert.equal(told(), 3);
});

test('a subscription starts with a window\'s question, before its answer, and ends with the project', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base);
  host.plugin.dispose();
  assert.equal(host.sources[0].returned, true);

  const other = await openProject(t, base, { name: 'other' });
  other.sources.length = 0;
  const cli = await openProject(t, base, { name: 'cli' });
  cli.sources[0].end('throw'); // the iterator that fails: the next question subscribes again
  await sleep(5);
  assert.ok(cli.log.includes('cannot follow the states of the MCP servers'));
  let answer;
  cli.listing = () => new Promise((resolve) => { answer = resolve; });
  const asked = cli.state();
  assert.equal(cli.sources.length, 2, 'before the answer');
  answer({ data: [] });
  await asked;
  cli.listing = null;
  cli.sources[1].end(); // or one that just ends
  await sleep(5);
  await cli.state();
  assert.equal(cli.sources.length, 3);

  const before = cli.emitted;
  cli.states = { lint: failed(), tickets: ok };
  cli.event('lint');
  await sleep(0);
  cli.dispose();
  await looked();
  assert.equal(cli.emitted, before, 'no timer after dispose');

  const late = await openProject(t, base, { name: 'late' });
  const told = late.emitted;
  let list;
  late.listing = () => new Promise((resolve) => { list = resolve; });
  late.event('lint');
  await looked();
  late.dispose();
  list({ data: [{ name: 'lint', status: failed() }] });
  await sleep(5);
  assert.equal(late.emitted, told, 'nor when the list comes after it');
});

test('a subscription that OpenCode refuses leaves the answers as they are', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base, { subscribe: () => { throw new Error('SECRET-SUBSCRIBE'); } });
  assert.equal((await host.row(LINT)).connection.status, 'connected');
  assert.ok(host.log.includes('cannot follow the states of the MCP servers'));
});

test('a command-line session, which receives only reload, never subscribes', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base);
  host.dispose();
  const directory = path.join(base.root, 'cli');
  let subscriptions = 0;
  let handlers;
  const handle = await openPlugin({
    location: { directory },
    event: { subscribe: () => { subscriptions++; return eventSource().iterator; } },
    rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
  }, { ...base.options, env: {}, managedDir: path.join(base.root, 'managed'), editDelayMs: 600000, catchUpMs: 600000 });
  t.after(() => handle.dispose());
  await handlers.reload({ force: true }, {});
  assert.equal(subscriptions, 0);
});

test('Try again leaves the server out of one run and gives it in the next, and its row stays loaded', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base, { states: { lint: failed(), tickets: ok } });
  let asked = 0;
  host.reload = () => { asked++; return new Promise(() => {}); }; // never ends: the test runs the transform
  host.runs.length = 0;
  assert.deepEqual(await host.retry(LINT), { retried: 1 });
  assert.equal(asked, 1);
  host.run();
  assert.deepEqual(host.runs.at(-1), ['tickets']);
  host.states = { tickets: ok };
  const row = await host.row(LINT);
  assert.deepEqual([row.loaded, row.refused], [true, undefined]);
  assert.equal(asked, 2, 'one more, from the transform');
  host.run();
  assert.deepEqual(host.runs.at(-1), ['lint', 'tickets']);
  await sleep(5);
  assert.equal(asked, 2);
});

test('Try again follows a repository renamed since the servers were given, and forgets a server that is gone', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base, { states: { lint: failed(), tickets: ok } });
  const { mine } = base;
  const list = path.join(mine, '.cursor-plugin', 'marketplace.json');
  writeFile(mine, '.cursor-plugin/marketplace.json', JSON.stringify({ ...JSON.parse(fs.readFileSync(list, 'utf8')), name: 'renamed' }));
  await base.manager().rebuildAndPublish();
  host.runs.length = 0;
  assert.deepEqual(await host.retry(LINT), { retried: 1 });
  await sleep(5);
  assert.deepEqual(host.runs, [['tickets'], ['lint', 'tickets']]);

  // gone before the run that would have passed over it: when it comes back, it is given at once
  const servers = fs.readFileSync(path.join(mine, SERVERS), 'utf8');
  const { servers: { tickets } } = JSON.parse(servers);
  const given = () => host.runs.at(-1);
  host.reload = async () => {};
  assert.deepEqual(await host.retry(RENAMED), { retried: 1 });
  writeFile(mine, SERVERS, JSON.stringify({ servers: { tickets } }));
  host.run();
  assert.deepEqual(given(), ['tickets']);
  writeFile(mine, SERVERS, servers);
  host.run();
  assert.deepEqual(given(), ['lint', 'tickets']);
});

test('Try again goes to each project where the server failed, and to no other', async (t) => {
  const base = await localClone(t);
  const down = () => ({ lint: failed(), tickets: ok });
  const one = await openProject(t, base, { states: down() });
  const two = await openProject(t, base, { name: 'two', states: { lint: { status: 'needs_auth' }, tickets: ok } });
  const works = await openProject(t, base, { name: 'works' });
  const off = await openProject(t, base, { name: 'off', states: { lint: { status: 'disabled' }, tickets: ok } });
  const starting = await openProject(t, base, { name: 'starting', states: { lint: { status: 'pending' }, tickets: ok } });
  const all = [one, two, works, off, starting];
  for (const host of all) {
    host.runs.length = 0;
  }
  assert.deepEqual(await works.retry(LINT), { retried: 2 });
  await sleep(5);
  for (const host of [one, two]) {
    assert.deepEqual(host.runs, [['tickets'], ['lint', 'tickets']]);
  }
  assert.deepEqual([works.runs, off.runs, starting.runs], [[], [], []]);
  assert.deepEqual(await one.retry(TICKETS), { retried: 0 });
});

test('Try again answers though a reload never ends, fails or the list fails, and logs no error text', async (t) => {
  const base = await localClone(t);
  const host = await openProject(t, base, { states: { lint: failed(), tickets: ok } });
  host.reload = () => new Promise(() => {});
  assert.deepEqual(await host.retry(LINT), { retried: 1 });

  host.reload = async () => { throw new Error('SECRET-RELOAD'); };
  assert.deepEqual(await host.retry(LINT), { retried: 1 });
  await sleep(5);
  assert.ok(host.log.includes('cannot reload the MCP servers'));

  host.listing = async () => { throw new Error('SECRET-LIST'); };
  assert.deepEqual(await host.retry(LINT), { retried: 0 });
  for (const input of [{}, { repoKey: host.key }, { repoKey: 1, id: LINT }]) {
    await assert.rejects(() => host.handlers.retryServer(input, {}), { code: 'validation' });
  }
});
