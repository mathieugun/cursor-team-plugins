'use strict';

// Runs the OpenCode plugin in the real OpenCode Desktop, on macOS, without a window.
//
//   node scripts/opencode-live-test.js [main | first | presets | setup | temporary | current | native] [--npm] [--keep]
//
// Without a name, all scenarios run at the same time, each in an app of its own.
// The app is OPENCODE_APP, else /Applications/OpenCode.app; it is only read. A copy of it runs with its own home folder
// in a sandbox that can't reach the window server: nothing can appear or take the focus, whatever the app does. The
// background-only copy made for Cursor (mac-background-app.js) isn't enough here, as a native app can leave that mode
// (docs/code-shape.md). The sandbox also refuses the Keychain, the internet and the user's own OpenCode files.
// The app is driven through its own automation interface ("Drive", OPENCODE_DRIVE): the elements on screen, clicks,
// keys and screenshots over a local WebSocket. --keep leaves the run's folder, with a screenshot of the end.
// Then the app is stopped, and its command-line program loads what was published, with a fake model on this machine.
// The plugin is unpacked into the plugins folder. With --npm it is installed as a user would from npm: `npm publish` to a
// registry on this machine, then OpenCode's `plugin add`. Nothing goes to the real registry.
// The copy of the plugin has shorter limits (lib/polling.js), so that a new update interval takes seconds, not minutes, and
// notes its reloads in a file.

const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { isDeepStrictEqual } = require('util');
const { spawn, spawnSync } = require('child_process');
const { convertAgent, emptyRecord, recordText, serverHash, textHash } = require('../lib/openCode');
const { matches } = require('../opencode/agents');
const { makeTestRepo } = require('./make-test-repo');
const { currentScenario } = require('./opencode-live-current');
const { firstScenario } = require('./opencode-live-first');
const { nativeScenario } = require('./opencode-live-native');
const { presetScenario } = require('./opencode-live-presets');
const { setupScenario } = require('./opencode-live-setup');
const { temporaryScenario } = require('./opencode-live-temporary');
const { name: PACKAGE } = require('../opencode/package.json');
const { buildTarball } = require('./package-opencode');
const { gitConfigText, testEnv } = require('./test');

const SCENARIOS = ['main', 'first', 'presets', 'setup', 'temporary', 'current', 'native'];
const CALL_MS = 10000;
const WAIT_MS = 12000;

// The OpenCode version of the test repository's reviewer: read-only, as converted, and also a main agent, so that a
// command-line session can run it.
const REVIEWER = 'review/opencode/agents/reviewer.md';
const REVIEWER_TEXT = convertAgent({
  stem: 'reviewer', text: '---\nname: reviewer\ndescription: Reviews a diff for the live test.\nreadonly: true\n---\nREVIEWER PROMPT\n',
}).text.replace('mode: subagent', 'mode: all');
// The record that says the OpenCode versions were made from what Cursor's files hold: the reviewer, and the servers named.
function convertedRecord(work, servers = []) {
  const source = textHash(fs.readFileSync(path.join(work, 'review', 'agents', 'reviewer.md'), 'utf8'));
  const { mcpServers } = JSON.parse(fs.readFileSync(path.join(work, 'review', 'mcp.json'), 'utf8'));
  return recordText({
    ...emptyRecord(),
    agents: { 'reviewer.md': { source, written: textHash(REVIEWER_TEXT) } },
    servers: Object.fromEntries(servers.map((name) => [name, { source: serverHash(mcpServers[name]), written: 'none' }])),
  });
}

// The value of a variable of the app: a team server gets it, and no file or answer of the plugin may have it.
const SECRET = 'S3CRET-TOKEN-VALUE';
// A local MCP server that notes its starts in the file of its first argument.
const SERVER_TEXT = `const fs = require('fs');
const [log, version] = process.argv.slice(2);
const { MODE, ROOT, GONE } = process.env;
fs.appendFileSync(log, JSON.stringify({ pid: process.pid, version, file: __filename, MODE, ROOT, GONE }) + '\\n');
let text = '';
process.stdin.on('data', (chunk) => {
  const lines = (text + chunk).split('\\n');
  text = lines.pop();
  for (const { id, method } of lines.filter(Boolean).map((line) => JSON.parse(line))) {
    const results = {
      initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'lint', version: '1' } },
      'tools/list': { tools: [{ name: 'check', description: 'Checks', inputSchema: { type: 'object', properties: {} } }] },
    };
    if (id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(results[method] ? { result: results[method] } : { error: { code: -32601, message: 'no' } }) }) + '\\n');
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

// A remote MCP server on this machine, which keeps the tokens it was sent.
async function remoteServer() {
  const tokens = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      tokens.push(req.headers['x-token']);
      const { id, method } = body ? JSON.parse(body) : {};
      if (id === undefined) {
        res.writeHead(body ? 202 : 405).end();
        return;
      }
      const result = method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tickets', version: '1' } }
        : { tools: [{ name: 'find', description: 'Finds', inputSchema: { type: 'object', properties: {} } }] };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return { tokens, url: `http://127.0.0.1:${server.address().port}/mcp` };
}

const serversFile = (servers) => `${JSON.stringify({ servers }, null, 2)}\n`;
const startsIn = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
// name -> status of the servers that OpenCode has in a project
const serversOf = async (server, directory) => Object.fromEntries((await server.get('/api/mcp', directory)).map((one) => [one.name, one.status.status]));

// The user's own settings: they allow every command, and ask about folders outside a project.
const USER_PERMISSIONS = [
  { action: 'shell', resource: '*', effect: 'allow' },
  { action: 'external_directory', resource: '*', effect: 'ask' },
];
const BROWSER_DENIALS = [
  { action: 'browser', resource: '*', effect: 'deny' },
  { action: 'skill', resource: 'browser', effect: 'deny' },
];

// What the rules of an agent, as the server lists them, say of an action on a resource.
function effectOf(rules, action, resource = 'x') {
  return rules.filter((r) => matches(action, r.action) && matches(resource, r.resource)).at(-1)?.effect || 'ask';
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 60000, ...options });
  if (r.error || r.status !== 0) {
    throw new Error(`${path.basename(command)} ${args[0]}: ${r.error ? r.error.message : r.stderr || r.stdout}`);
  }
  return r.stdout;
}

async function until(what, check, ms = WAIT_MS) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() > end) {
      throw new Error(`timed out: ${what}`);
    }
    await delay(150);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// home: the user's real home folder.
function sandboxProfile(home) {
  const below = (...parts) => `(subpath ${JSON.stringify(path.join(home, ...parts))})`;
  return [
    '(version 1)',
    '(allow default)',
    '(deny mach-lookup (global-name-regex #"^com\\.apple\\.windowserver"))',
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.xpc.smd"))',
    `(deny file-write* ${below()})`,
    `(deny file-read* ${below('.config')} ${below('.local')} ${below('.ssh')} ${below('.claude')} ${below('Library', 'Keychains')} ${below('Library', 'Application Support')})`,
    '(deny network-outbound (remote ip))',
    '(allow network-outbound (remote ip "localhost:*"))',
    '',
  ].join('\n');
}

// A client of the app's automation interface.
class Drive {
  static async open(port) {
    const drive = new Drive();
    drive.lastId = 0;
    drive.waiting = new Map();
    drive.socket = await until('the app answers', () => new Promise((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}`);
      socket.onopen = () => resolve(socket);
      socket.onerror = () => resolve(null);
    }));
    drive.socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(data);
      // an error about the parameters has no id: it answers the oldest call
      const key = id ?? drive.waiting.keys().next().value;
      const call = drive.waiting.get(key);
      drive.waiting.delete(key);
      if (error) {
        call?.reject(new Error(error.message));
      } else {
        call?.resolve(result);
      }
    };
    await drive.call('simulation.handshake', {
      client: { name: 'team-plugins-live-test', version: '1' }, expectedRole: 'ui', offeredVersions: [1], requiredCapabilities: [],
    });
    return drive;
  }

  call(method, params = {}) {
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method}: no answer`));
      }, CALL_MS);
      const settle = (fn) => (value) => {
        clearTimeout(timer);
        fn(value);
      };
      this.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  // The elements on screen. When a repository was last synced changes with the clock: it is left out of the labels, as are the
  // places where a path may wrap.
  async nodes() {
    return (await this.call('ui.snapshot')).nodes.map((n) => (
      n.label ? { ...n, label: n.label.replace(/ · synced (\d\d:\d\d|[A-Z][a-z]{2} \d\d?)/, '').replaceAll('\u200b', '') } : n
    ));
  }

  see(text) {
    return until(`"${text}" on screen`, async () => (await this.nodes()).some((n) => (n.label || '').includes(text)));
  }

  // index: which one, when several have the label.
  async click(label, { role = 'button', index = 0 } = {}) {
    const node = await until(`${role} "${label}"`, async () => (
      (await this.nodes()).filter((n) => n.role === role && n.label === label)[index]
    ));
    await this.call('ui.click', { target: node.element, x: 4, y: 4 });
  }

  press(key, modifiers) {
    return this.call('ui.press', { key, ...(modifiers ? { modifiers } : {}) });
  }

  // key: the start of an element's `key` in the plugin's drawing. Gives its place and whether it has the focus.
  element(key) {
    return until(`the element ${key}`, async () => (await this.call('ui.state')).elements.find((e) => e.id.startsWith(key)));
  }

  // A real pointer over the middle of the element: hovers, or clicks with `button`. (`ui.click` and `ui.focus` press it.)
  async pointer(key, button) {
    let last = '';
    const { x, y, width, height } = await until(`the element ${key} stays in its place`, async () => {
      const found = await this.element(key);
      const place = [found.id, found.x, found.y, found.width, found.height].join();
      const still = place === last; // a panel slides in from outside the window
      last = place;
      return still && found;
    });
    const at = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
    await this.call('ui.mouse', { action: 'move', ...at });
    for (const action of button ? ['down', 'up'] : []) {
      await this.call('ui.mouse', { action, button, ...at });
    }
  }

  async answer(title, text) {
    await until(`the prompt "${title}"`, async () => (await this.nodes()).some((n) => n.role === 'textbox' && n.label === title && n.focused));
    if (text) {
      await this.call('ui.type', { text });
    }
    await this.call('ui.press', { key: 'enter' });
  }

  async screenshot(file) {
    fs.writeFileSync(file, Buffer.from((await this.call('ui.captureImage')).data, 'base64'));
  }
}

function prepareApp(root) {
  const installed = process.env.OPENCODE_APP || '/Applications/OpenCode.app';
  if (!fs.existsSync(installed)) {
    throw new Error(`OpenCode not found: ${installed} (set OPENCODE_APP)`);
  }
  const app = path.join(root, 'OpenCode Test.app');
  run('/bin/cp', ['-Rc', installed, app]);
  // another identity, so that macOS never takes the copy for the installed app or gives it its opencode:// links
  const plist = path.join(app, 'Contents', 'Info.plist');
  run('/usr/bin/plutil', ['-replace', 'LSBackgroundOnly', '-bool', 'true', plist]);
  run('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', 'test.opencode-team-plugins', plist]);
  spawnSync('/usr/bin/plutil', ['-remove', 'CFBundleURLTypes', plist]);
  run('/usr/bin/codesign', ['--force', '--sign', '-', app]);
  return app;
}

function unpackPlugin(root, configDir) {
  const tarball = path.join(root, 'plugin.tgz');
  buildTarball(tarball);
  const dir = path.join(configDir, 'plugins', 'team-plugins');
  fs.mkdirSync(dir, { recursive: true });
  run('/usr/bin/tar', ['xzf', tarball, '-C', dir, '--strip-components', '1']);
  changeInstalled(dir, root);
}

// An npm registry on this machine, for one version of one package. published(): its package, once `npm publish` sent it.
async function npmRegistry() {
  let doc = null;
  let tarball = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const route = decodeURIComponent(req.url.split('?')[0]).slice(1);
      let answer = null;
      if (req.method === 'PUT') {
        const { _attachments: files, ...sent } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        tarball = Buffer.from(Object.values(files)[0].data, 'base64');
        Object.values(sent.versions)[0].dist.tarball = `http://${req.headers.host}/plugin.tgz`;
        doc = sent;
        answer = '{}';
      } else if (route === 'plugin.tgz') {
        answer = tarball;
      } else if (doc && route === doc.name) {
        answer = JSON.stringify(doc);
      }
      res.writeHead(answer ? 200 : 404, { 'content-type': route === 'plugin.tgz' ? 'application/octet-stream' : 'application/json' });
      res.end(answer || '{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return { published: () => doc, host: `127.0.0.1:${server.address().port}` };
}

// Not `run`: the registry answers in this process.
function runAsync(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => { output += chunk; });
    }
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(output) : reject(new Error(`${command} ${args.join(' ')}: ${code}\n${output}`))));
  });
}

// cli: the start of a command that runs OpenCode's command-line program in the sandbox. env: its environment.
async function installFromNpm({ root, configDir, cli, env }) {
  const tarball = path.join(root, 'plugin.tgz');
  buildTarball(tarball);
  const { host, published } = await npmRegistry();
  // The run's own home and settings, so that npm never sees the user's token or registry.
  fs.writeFileSync(path.join(env.HOME, '.npmrc'), `registry=http://${host}/\n//${host}/:_authToken=not-a-token\n`);
  const npmEnv = { ...env, npm_config_globalconfig: path.join(root, 'no-npmrc'), npm_config_cache: path.join(root, 'npm-cache'), npm_config_update_notifier: 'false' };
  await runAsync('npm', ['publish', tarball, '--access', 'public', '--registry', `http://${host}/`], { cwd: root, env: npmEnv });
  assert.equal(published()?.name, PACKAGE);
  const [command, ...args] = cli;
  await runAsync(command, [...args, 'plugin', 'add', PACKAGE], { cwd: root, env });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(configDir, 'opencode.json'), 'utf8')).plugins, [PACKAGE]);
  assert.equal(fs.existsSync(path.join(configDir, 'plugins')), false, 'only the npm copy is there');
  const installed = fs.globSync(`**/node_modules/${PACKAGE}/lib/polling.js`, { cwd: env.XDG_CACHE_HOME });
  assert.equal(installed.length, 1, installed.join());
  changeInstalled(path.join(env.XDG_CACHE_HOME, installed[0], '..', '..'), root);
}

// Changes the installed copy, in `dir`. The limits of the update interval: from 1.2 s, and the app asks for the state every
// 2 s. And each instance notes its reloads in a file of the run: OpenCode sends no event for those of an ended one.
function changeInstalled(dir, root) {
  const reloading = '  async function giveToOpenCode(kinds) {\n';
  for (const [rel, from, to] of [
    ['lib/polling.js', 'const MIN_INTERVAL_MINUTES = 5;', 'const MIN_INTERVAL_MINUTES = 0.02;'],
    ['lib/polling.js', 'const OFFLINE_RETRY_MS = 5 * 60 * 1000;', 'const OFFLINE_RETRY_MS = 2000;'],
    ['opencode/index.js', reloading, `${reloading}    if (kinds.length > 0) fs.appendFileSync(${JSON.stringify(reloadsFile(root))}, \`\${projectDir}\\n\`);\n`],
  ]) {
    const file = path.join(dir, rel);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(from), `${from} is in ${rel}`);
    fs.writeFileSync(file, text.replace(from, () => to));
  }
}

const reloadsFile = (root) => path.join(root, 'reloads.log');
const reloadsNoted = (root) => (fs.existsSync(reloadsFile(root)) ? fs.readFileSync(reloadsFile(root), 'utf8').trim().split('\n') : []);

function commitAndPush(work, files, message) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
    fs.writeFileSync(path.join(work, rel), text);
  }
  run('git', ['add', '-A'], { cwd: work });
  run('git', ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', message], { cwd: work });
  run('git', ['push', '-q'], { cwd: work });
}

// Requests to an OpenCode server. directory: the project, else the server's own.
function client(address, password) {
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  const url = (route, directory) => `${address}${route}${directory ? `?${new URLSearchParams({ 'location[directory]': directory })}` : ''}`;
  const send = async (route, { directory, body } = {}) => {
    const res = await fetch(url(route, directory), {
      headers: { authorization, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(CALL_MS),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`${route}: ${res.status} ${text}`);
    }
    return text ? JSON.parse(text) : null;
  };
  return {
    get: async (route, directory) => (await send(route, { directory })).data,
    post: (route, body, directory) => send(route, { body, directory }),
    rpc: async (method, directory, input = {}) => (await send(`/api/rpc/team-plugins/${method}`, { directory, body: { input } })).output,
  };
}

// Everything the steps need. `drive` is set once the app runs.
async function scenario({ step, note, drive, root, configFile, data, team, other, work, localDir, service, projects }) {
  const [first, second] = projects;
  const api = (route) => service().get(route, first);
  const teamItems = async (directory) => {
    const names = async (route) => (await service().get(route, directory)).map((i) => i.name)
      .filter((n) => ['code-review', 'security-check', 'write-readme', 'review-pr', 'explain'].includes(n)).sort();
    const skill = (await service().get('/api/skill', directory)).filter((s) => s.name === 'code-review');
    return { skills: await names('/api/skill'), commands: await names('/api/command'),
      text: skill.map((s) => s.content), files: skill.map((s) => s.path) };
  };
  // Most steps tick the same in both projects, which then say and load the same; nothing here reloads one.
  const look = async (dir) => {
    // two projects can have the same items through different choices
    const {
      project: _project, setup: { customizations: _customizations, temporary: { scope: _scope, entries }, ...shown }, ...state
    } = await service().rpc('getState', dir);
    return { state: { ...state, setup: { ...shown, temporary: entries } }, loaded: await teamItems(dir) };
  };
  const setupFile = path.join(data, 'setup.json');
  const projectOf = async (dir) => (await service().rpc('getState', dir)).project;
  // Ticks as the panel of the project does.
  const tickIn = async (dir, id, checked) => service().rpc('toggleItem', dir, { project: (await projectOf(dir)).key, id, checked });
  const tick = async (id, checked) => {
    for (const dir of projects) {
      await tickIn(dir, id, checked);
    }
  };
  const choices = async (dir = first) => {
    const { enabled, excluded } = (await projectOf(dir)).choices;
    return [enabled, excluded];
  };
  // For `timed`: whether a location has loaded a snapshot newer than the one published now. Its state can't tell: the
  // generation is read from the shared list, and a script is accepted before it is published.
  const newSnapshot = () => {
    const file = () => resolved().items.find((i) => i.name === 'code-review').file;
    const before = file();
    return ({ loaded }) => {
      const now = file();
      return now !== before && isDeepStrictEqual(loaded.files, [now]);
    };
  };
  const allAgree = async () => {
    const from = Date.now();
    for (;;) {
      const all = await Promise.all(projects.map(look));
      const differs = all.find((one) => !isDeepStrictEqual(one, all[0]));
      if (!differs) {
        break;
      }
      if (Date.now() - from > 5000) {
        assert.deepEqual(differs, all[0]);
      }
      await delay(50);
    }
  };
  // Does `action` and looks at both projects from its very start, until each one shows its result and they agree.
  // shows(what `look` gives): whether the result is there. Returns the times since the start of the action.
  const timed = async (shows, action) => {
    const from = Date.now();
    const acting = action();
    const seen = Promise.all(projects.map(async (dir) => {
      while (!shows(await look(dir))) {
        assert.ok(Date.now() - from < WAIT_MS, `the result never came in ${dir}`);
        await delay(20);
      }
      return Date.now() - from;
    })).then(async (times) => {
      await allAgree();
      return { times, agreed: Date.now() - from };
    });
    const [{ times, agreed }] = await Promise.all([seen, acting]);
    return `first project after ${Math.min(...times)} ms, last after ${Math.max(...times)} ms, both agree after ${agreed} ms`;
  };
  const resolved = () => JSON.parse(fs.readFileSync(path.join(data, 'resolved.json'), 'utf8'));
  const clone = (name) => path.join(data, 'repos', fs.readdirSync(path.join(data, 'repos')).find((n) => n.includes(name)));
  const script = () => {
    const { file } = resolved().items.find((i) => i.name === 'code-review');
    return fs.readFileSync(path.join(path.dirname(file), '..', '..', 'scripts', 'check.sh'), 'utf8');
  };
  const syncNow = async () => {
    const stateFiles = () => fs.readdirSync(path.join(data, 'state')).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(data, 'state', f), 'utf8')).join();
    const before = stateFiles();
    await drive.click('Sync now, all repositories');
    await until('the sync ends', () => stateFiles() !== before);
    await delay(1500); // publishing and drawing
  };

  const openSettings = async () => {
    await until('the settings open', async () => {
      await drive.press(',', { super: true });
      await delay(500);
      return (await drive.nodes()).some((n) => n.role === 'tab' && n.label === 'About');
    });
    await drive.click('Team Plugins', { role: 'tab' });
  };
  const closeSettings = async () => {
    await drive.press('escape');
    await gone('Update interval');
  };
  // The way to add a repository while there is one: the menu of the heading of them.
  const addFromHeading = async () => {
    await drive.click('Add a repository');
    await drive.click('Team repository…', { role: 'menuitem' });
  };
  const configured = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const labels = async () => (await drive.nodes()).map((n) => n.label || '');
  const gone = (label) => until(`"${label}" is gone`, async () => !(await labels()).includes(label));

  await step('an invalid team-plugins.json is reported', async () => {
    await drive.click('Enable');
    await openSettings();
    await drive.see('Invalid configuration in');
    assert.equal(fs.existsSync(path.join(data, 'repos')), false);
  });

  await step('a setting of a wrong type and a password in a URL are reported the same way, without quoting them', async () => {
    fs.writeFileSync(configFile, JSON.stringify({ repositories: [team], localRepositories: 'mine' }));
    await drive.see('"localRepositories" must be a list');
    fs.writeFileSync(configFile, JSON.stringify({ repositories: [team, `https://someone:${SECRET}@host.invalid/team.git`] }));
    await drive.see('repositories[1] has a user name or a password');
    assert.ok(!(await labels()).some((label) => label.includes(SECRET)));
    assert.equal(fs.existsSync(path.join(data, 'repos')), false);
  });

  await step('sync starts and the open page updates as soon as the file is fixed, without a click', async () => {
    fs.writeFileSync(configFile, JSON.stringify({ repositories: [team], updateIntervalMinutes: 60 }));
    await until('the repository is cloned', () => fs.existsSync(path.join(data, 'resolved.json')));
    await drive.see('team, up to date, folded');
    const shown = (await drive.call('ui.snapshot')).nodes.map((n) => n.label || '');
    assert.ok(shown.some((label) => /^team, up to date · synced \d\d:\d\d, folded$/.test(label)), 'the row says when it was synced');
    await drive.see('Update interval');
  });

  await step('two projects are open', async () => {
    for (const dir of projects) {
      await until(`the plugin runs in ${path.basename(dir)}`, () => service().rpc('getState', dir).catch(() => null));
      assert.deepEqual((await teamItems(dir)).skills, []);
    }
    await allAgree();
  });

  await step('cancelling the branch prompt adds nothing, a blank branch adds the repository', async () => {
    await addFromHeading();
    await drive.answer('Add team repository', other);
    await until('the branch prompt', async () => (await drive.nodes()).some((n) => n.role === 'textbox' && n.label === 'Branch (optional)'));
    await drive.click('Cancel');
    await delay(1500);
    assert.deepEqual(configured().repositories, [team]);
    await addFromHeading();
    await drive.answer('Add team repository', other);
    await drive.answer('Branch (optional)', '');
    await drive.see('other, up to date, folded');
    assert.deepEqual(configured().repositories, [team, other]);
  });

  const reviewer = async () => (await api('/api/agent')).find((a) => (a.id || a.name) === 'reviewer');
  await step('a password in an added URL is refused in the page and not saved', async () => {
    await addFromHeading();
    await drive.answer('Add team repository', `https://someone:${SECRET}@host.invalid/team.git`);
    await drive.answer('Branch (optional)', '');
    await drive.see('has a user name or a password');
    assert.deepEqual(configured().repositories, [team, other]);
  });

  await step('the settings page has no checkbox; the panel needs a session, opens beside it and names its project', async () => {
    const boxes = async () => (await drive.nodes()).filter((n) => n.role === 'checkbox').length;
    await drive.click('team, up to date, folded');
    await drive.see('Review (test), folded');
    assert.equal(await boxes(), 0);
    assert.equal((await service().rpc('getState', first, { settings: true })).project, null);
    await drive.click('Open as panel');
    await drive.see('Open a chat in your project and send a first message');
    await service().post('/api/session', { title: 'Panel test', location: { directory: first } });
    await closeSettings();
    await drive.click('Home');
    await drive.click('Panel test');
    await openSettings();
    await drive.click('Open as panel');
    await until('the panel', async () => (await drive.nodes()).some((n) => n.role === 'complementary') && (await drive.element('repo:team')));
    await until('its checkboxes', async () => (await boxes()) > 0);
    await drive.see(first);
    await drive.call('ui.resize', { cols: 800, rows: 1400 });
    await until('a narrow panel', async () => (await drive.element('repo:team')).width < 400);
    await drive.screenshot(path.join(root, 'panel.png'));
    await drive.call('ui.resize', { cols: 1280, rows: 1400 });
  });

  // from here on the settings are a link, as for someone who keeps them in another folder
  const linked = path.join(root, 'dotfiles', 'mine.json');
  fs.mkdirSync(path.dirname(linked));
  fs.renameSync(configFile, linked);
  fs.symlinkSync(linked, configFile);
  await step('a plugin ticked in the panel loads its skill, command and agent in this project only', async () => {
    const settings = fs.readFileSync(linked, 'utf8');
    const reloads = reloadsNoted(root).length;
    const from = Date.now();
    await drive.click('Review (test)', { role: 'checkbox' });
    await until('it is loaded', async () => {
      const { skills, commands } = await teamItems(first);
      return skills.includes('code-review') && commands.includes('review-pr');
    });
    note(`ticked in the panel: loaded after ${Date.now() - from} ms`);
    await delay(700);
    assert.deepEqual([...new Set(reloadsNoted(root).slice(reloads))], [first], 'no other project reloads');
    assert.deepEqual((await teamItems(second)).skills, []);
    assert.deepEqual([await choices(first), await choices(second)], [[['team:review'], []], [[], []]]);
    assert.equal(fs.readFileSync(linked, 'utf8'), settings, 'a tick writes nothing in team-plugins.json');
    await service().rpc('setUpdateInterval', first, { minutes: 240 });
    await service().rpc('setUpdateInterval', first, { minutes: 60 });
    assert.ok(fs.lstatSync(configFile).isSymbolicLink(), 'a setting is saved through the link');
    assert.ok((await api('/api/skill')).some((s) => s.name === 'code-review'));
    assert.ok((await api('/api/command')).some((c) => c.name === 'review-pr'));
    const { permissions } = await until('the agent is listed', reviewer);
    assert.deepEqual([effectOf(permissions, 'edit'), effectOf(permissions, 'read'), effectOf(permissions, 'webfetch')], ['deny', 'allow', 'allow']);
    await drive.see('team, 6/7, open');
    await drive.click('Review (test), 6/6, folded');
    await drive.see('reviewer, agent');
    assert.ok(!(await drive.nodes()).some((n) => (n.label || '').startsWith('reviewer, ') && (n.label || '').includes(' · ')), 'converted: nothing to say about it');
  });

  await step('a plugin with an item left out has a dash, and a click on it chooses the whole plugin', async () => {
    await drive.click('security-check', { role: 'checkbox' });
    await drive.see('Review (test), 5/6, open');
    assert.deepEqual(await choices(), [['team:review'], ['team:review/skills/security-check']]);
    await drive.click('Review (test)', { role: 'checkbox' });
    await drive.see('Review (test), 6/6, open');
    assert.deepEqual(await choices(), [['team:review'], []]);
  });

  await step('rows fold with the pointer and the keyboard, and stay so in the settings and back', async () => {
    const focused = (key) => until(`the focus on ${key}`, async () => (await drive.element(key)).focused);
    await drive.pointer('repo:team', 'left');
    await drive.see('team, 6/7, folded');
    await openSettings();
    await drive.see('team, up to date, folded');
    await closeSettings();
    await drive.see('team, 6/7, folded');
    await drive.pointer('repo:team', 'left');
    await focused('repo:team');
    await drive.press('left');
    await drive.see('team, 6/7, folded');
    await drive.press('right');
    await drive.see('team, 6/7, open');
    await drive.press('down');
    await focused('plugin:team:docs');
    await drive.press('tab');
    await focused('plugin:team:docs:box');
    await drive.press('space');
    await until('Docs is ticked', async () => (await choices())[0].includes('team:docs'));
    await delay(300); // drawn again: a second press unticks only what shows as ticked
    await focused('plugin:team:docs:box');
    await drive.press('space');
    await until('Docs is unticked', async () => !(await choices())[0].includes('team:docs'));
  });

  await step('a repository is removed from its right-click menu in the settings, and synced with its button in the panel', async () => {
    const menuItems = async () => (await drive.nodes()).filter((n) => n.role === 'menuitem').map((n) => [n.label, n.element]);
    const openMenu = async () => {
      await drive.pointer('repo:other', 'right');
      // Its elements are replaced once it is in place: a click on the first ones only closes it.
      let last = [];
      await until('the menu', async () => {
        const before = last;
        last = await menuItems();
        return last.length > 0 && isDeepStrictEqual(last, before);
      });
      return last.map(([label]) => label);
    };
    assert.deepEqual(await openMenu(), ['Sync']);
    await drive.press('escape');
    await openSettings();
    assert.deepEqual(await openMenu(), ['Sync', 'Remove']);
    await drive.click('Remove', { role: 'menuitem' });
    await drive.see('Remove other?');
    await drive.click('Remove');
    await gone('other, up to date, folded');
    assert.deepEqual(configured().repositories, [team]);
    await addFromHeading();
    await drive.answer('Add team repository', other);
    await drive.answer('Branch (optional)', '');
    await drive.see('other, up to date, folded');
    await closeSettings();
    const synced = () => JSON.parse(fs.readFileSync(path.join(data, 'state', fs.readdirSync(path.join(data, 'state')).find((n) => n.startsWith('other') && n.endsWith('.json'))), 'utf8')).at;
    const before = synced();
    await drive.pointer('repo:other');
    await openMenu(); // a repository that can be synced as usual has no button
    await drive.click('Sync', { role: 'menuitem' });
    await until('other is synced', () => synced() !== before);
  });

  await step('two projects use different items of one plugin, and a change meant for another project is refused', async () => {
    const selected = async (dir) => (await service().rpc('getState', dir)).plugins.flatMap((p) => p.items).filter((i) => i.selected).map((i) => i.name).sort();
    await tickIn(second, 'team:review/skills/security-check', true);
    await until('it is in the second', async () => (await teamItems(second)).skills.includes('security-check'));
    assert.deepEqual([(await teamItems(second)).skills, (await teamItems(second)).commands], [['security-check'], []]);
    assert.deepEqual(await selected(second), ['security-check']);
    assert.deepEqual([(await teamItems(first)).skills, (await teamItems(first)).commands], [['code-review', 'security-check'], ['explain', 'review-pr']]);
    assert.equal((await selected(first)).length, 6);
    const before = fs.readFileSync(setupFile, 'utf8');
    const { key } = await projectOf(first);
    for (const input of [{ project: key }, {}]) {
      await assert.rejects(service().rpc('toggleItem', second, { ...input, id: 'team:docs', checked: true }));
    }
    assert.equal(fs.readFileSync(setupFile, 'utf8'), before, 'nothing is saved');
    await tickIn(second, 'team:review', true);
    await until('the whole plugin is in the second', async () => isDeepStrictEqual(await teamItems(second), await teamItems(first)));
    await allAgree();
    const items = (await service().rpc('getState', second)).plugins.flatMap((p) => p.items);
    assert.ok(items.every((i) => i.published === i.selected && i.loaded === i.selected), JSON.stringify(items));
  });

  await step('a damaged setup.json stops changes and keeps what is loaded, until it is corrected', async () => {
    const text = fs.readFileSync(setupFile, 'utf8');
    const { generation } = resolved();
    const { key } = await projectOf(first);
    fs.writeFileSync(setupFile, text.slice(0, -5));
    await openSettings(); // a place drawn anew reads it
    await service().rpc('syncNow', first).catch(() => {});
    await drive.see(`Invalid configuration in ${setupFile}`);
    await drive.screenshot(path.join(root, 'setup-damaged.png'));
    await assert.rejects(service().rpc('toggleItem', first, { project: key, id: 'team:docs', checked: true }));
    assert.equal(fs.readFileSync(setupFile, 'utf8'), text.slice(0, -5), 'it is never written over');
    assert.equal(resolved().generation, generation);
    assert.deepEqual((await teamItems(first)).skills, ['code-review', 'security-check']);
    fs.writeFileSync(setupFile, text);
    await drive.see('team, up to date, open'); // without a click
    await closeSettings();
    await allAgree();
  });

  await step('after location reloads, which set the plugin up again, one tick reloads its own project once', async () => {
    const ready = () => until('the plugin runs in every location', async () => {
      const all = await Promise.all(projects.map((dir) => look(dir).catch(() => null)));
      return all.every((one) => one?.loaded.skills.includes('code-review'));
    });
    for (let i = 0; i < 3; i++) {
      await service().post('/api/location/reload', {}, first);
      await delay(1000);
      await ready();
    }
    for (const dir of projects) {
      for (const checked of [true, false]) {
        const before = reloadsNoted(root).length;
        await tickIn(dir, 'other:docs', checked);
        await until('it is loaded or gone', async () => (await teamItems(dir)).skills.includes('write-readme') === checked);
        await delay(700);
        assert.deepEqual(reloadsNoted(root).slice(before), [dir]);
      }
    }
    await allAgree();
  });

  await step('a sync that brings nothing reloads nothing', async () => {
    const { generation } = resolved();
    await syncNow();
    assert.equal(resolved().generation, generation);
  });

  const marked = (name, mark) => until(`${name} marked ${mark}`, async () => (
    (await labels()).some((l) => l.startsWith(`${name}, `) && new RegExp(`\\b${mark}\\b`).test(l))
  ));
  const markAllSeen = async () => {
    await drive.click('Mark all seen');
    await gone('Mark all seen');
  };

  await step('what a teammate added and changed is marked, with its plugin open, until it is marked as seen', async () => {
    assert.ok(!(await labels()).some((l) => l === 'Mark all seen' || l.startsWith('write-readme, ')), 'nothing is marked, Docs is folded');
    commitAndPush(work, {
      'docs/skills/triage/SKILL.md': '---\nname: triage\ndescription: Sort issues.\n---\nTRIAGE\n',
      'docs/skills/write-readme/SKILL.md': '---\nname: write-readme\ndescription: Edited.\n---\nEDITED\n',
    }, 'add triage and edit write-readme');
    await syncNow();
    await marked('triage', 'new');
    await marked('write-readme', 'updated');
    await drive.see('1 new, 1 updated');
    assert.ok(!(await labels()).some((l) => l.includes('Team plugins updated')), 'no message for a sync that was clicked');
    await drive.screenshot(path.join(root, 'marks.png'));
    // While the viewer is open, only its elements are listed.
    const closeViewer = async () => {
      await drive.click('Close');
      await drive.see('Sync now');
    };
    await drive.click((await labels()).find((l) => l.startsWith('triage, ')), { role: 'button' });
    await drive.see('New since you last looked');
    await drive.see('Added, line 5: TRIAGE');
    await drive.screenshot(path.join(root, 'new-file.png'));
    await closeViewer();
    await gone('triage, skill · new');
    await drive.see('1 updated');
    await drive.click((await labels()).find((l) => l.startsWith('write-readme, ')), { role: 'button' });
    await drive.see('Changes since you last looked');
    await drive.see('EDITED');
    await drive.screenshot(path.join(root, 'changes.png'));
    await closeViewer();
    await gone('Mark all seen');
    await drive.click((await labels()).find((l) => l.startsWith('write-readme, ')), { role: 'button' });
    await drive.see('docs/skills/write-readme/SKILL.md');
    await drive.see('EDITED');
    await drive.screenshot(path.join(root, 'file.png'));
    await closeViewer();
    // A real pointer on the box ticks it and opens nothing; on the name, it opens the file.
    const box = 'item:team:docs/skills/triage:box';
    const ticked = async () => (await choices())[0].some((id) => id.includes('triage'));
    for (const wanted of [true, false]) {
      await drive.pointer(box, 'left');
      await until(`triage ${wanted ? 'ticked' : 'unticked'}`, async () => (await ticked()) === wanted);
      await delay(700);
      assert.ok((await labels()).includes('Sync now, all repositories'), 'the viewer did not open');
    }
    await drive.pointer('item:team:docs/skills/triage', 'left');
    await drive.see('docs/skills/triage/SKILL.md');
    await closeViewer();
    commitAndPush(work, { 'docs/skills/triage/notes.md': 'NOTES\n' }, 'add notes');
    await syncNow();
    await marked('triage', 'updated');
    await markAllSeen();
    assert.ok((await labels()).some((l) => l.startsWith('triage, ') && !/\bnew\b/.test(l)), 'the row stays, without its mark');
  });

  await step('a changed script stays paused until accepted, while the text of a skill updates', async () => {
    assert.equal(script(), 'echo 1\n');
    commitAndPush(work, {
      'review/scripts/check.sh': 'echo 2\n',
      'review/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: Updated.\n---\nUPDATED BODY\n',
    }, 'change a script and a skill');
    note(`synced: ${await timed(
      ({ state, loaded }) => state.pausedScripts.length === 1 && loaded.text.some((text) => text.includes('UPDATED BODY')),
      syncNow,
    )}`);
    await drive.see('scripts/check.sh, paused · script');
    await until('the row of the repository', async () => (await labels()).some((l) => /^team, 1 paused · 1 updated · \d+\/\d+, open$/.test(l)));
    assert.equal(script(), 'echo 1\n');
    await markAllSeen(); // accepts nothing
    await drive.see('scripts/check.sh, paused · script');
    assert.equal((await service().rpc('getState', first)).pausedScripts.length, 1);
    assert.equal(script(), 'echo 1\n');
    await drive.click('Show changes for scripts/check.sh, team');
    const dialogOpen = async () => (await drive.nodes()).some((n) => n.role === 'button' && n.label === 'Close');
    await until('the changes open', dialogOpen); // while it is open, only its elements are listed
    await drive.see('Removed, line 1: echo 1');
    await drive.see('Added, line 1: echo 2');
    const accepted = newSnapshot();
    note(`accepted: ${await timed((one) => one.state.pausedScripts.length === 0 && accepted(one), () => drive.click('Accept'))}`);
    assert.equal(script(), 'echo 2\n');
    await until('the changes close', async () => !(await dialogOpen()));
  });

  await step('changed permissions of an agent wait; an update that arrives while they are shown isn\'t accepted', async () => {
    const changed = REVIEWER_TEXT.replace('action: webfetch, resource: "*", effect: allow', 'action: webfetch, resource: "*", effect: deny');
    assert.notEqual(changed, REVIEWER_TEXT);
    const webfetch = async () => effectOf((await reviewer()).permissions, 'webfetch');
    const prompt = async () => (await reviewer()).system;
    const paused = async () => (await service().rpc('getState', first)).plugins.flatMap((p) => p.items).find((i) => i.name === 'reviewer')?.paused;
    const dialogOpen = async () => (await drive.nodes()).some((n) => n.role === 'button' && n.label === 'Close');
    commitAndPush(work, { [REVIEWER]: changed }, 'change the permissions of the reviewer');
    await syncNow();
    await drive.see('reviewer, paused · agent');
    assert.deepEqual([await webfetch(), Boolean(await paused())], ['allow', true]);
    await drive.click('Show changes for reviewer, team');
    await until('the changes open', dialogOpen);
    await drive.see('webfetch');
    commitAndPush(work, { [REVIEWER]: changed.replace('REVIEWER PROMPT', 'UNSEEN PROMPT') }, 'change its text');
    const key = (await paused()).componentKey;
    await service().rpc('syncNow', first);
    await until('the second update is in', async () => (await paused())?.componentKey !== key);
    await drive.click('Accept');
    await until('the changes close', async () => !(await dialogOpen()));
    await delay(1500);
    assert.ok(await paused(), 'still paused');
    assert.deepEqual([await webfetch(), (await prompt()).includes('UNSEEN PROMPT')], ['allow', false]);
    await drive.click('Show changes for reviewer, team');
    await until('the changes open again', dialogOpen);
    await drive.see('UNSEEN PROMPT');
    await drive.click('Accept');
    await until('the accepted agent is loaded', async () => (await webfetch()) === 'deny' && (await prompt()).includes('UNSEEN PROMPT'));
    await until('the changes close', async () => !(await dialogOpen()));
    await gone('Mark all seen'); // what was accepted counts as seen
  });

  await step('an agent that a teammate disabled keeps its checkbox while its old version runs, and stops once unticked', async () => {
    const text = fs.readFileSync(path.join(work, REVIEWER), 'utf8');
    const boxes = async () => (await drive.nodes()).filter((n) => n.role === 'checkbox' && n.label === 'reviewer').length;
    const { skills } = await teamItems(first);
    commitAndPush(work, { [REVIEWER]: text.replace('mode: all', 'mode: all\ndisabled: true') }, 'disable the reviewer');
    await syncNow();
    await drive.see('reviewer, paused · agent');
    assert.ok((await reviewer()).system.includes('UNSEEN PROMPT'), 'its old version runs');
    await drive.click('reviewer', { role: 'checkbox' });
    const runsIn = async (dir) => (await service().get('/api/agent', dir)).some((a) => (a.id || a.name) === 'reviewer');
    const id = 'team:review/opencode/agents/reviewer.md';
    await until('the agent is gone', async () => !(await runsIn(first)));
    assert.ok(await runsIn(second), 'it still runs in the other project');
    await tickIn(second, id, false);
    await until('the agent is gone there too', async () => !(await runsIn(second)));
    await drive.see('reviewer, agent · disabled');
    assert.equal(await boxes(), 0, 'nothing to turn on');
    assert.deepEqual((await teamItems(first)).skills, skills, 'its siblings stay');
    commitAndPush(work, { [REVIEWER]: text }, 'enable the reviewer');
    await syncNow();
    await until('it can be ticked again', async () => (await boxes()) === 1);
    assert.equal(await reviewer(), undefined, 'not by itself');
    await drive.click('reviewer', { role: 'checkbox' });
    await until('the agent is back', reviewer);
    await tickIn(second, id, true);
    await until('in both', () => runsIn(second));
  });

  await step('the panel of a project that has its own command says so, and the settings page does not', async () => {
    const own = path.join(root, 'own-project');
    const file = path.join(own, '.opencode', 'command', 'review-pr.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '---\ndescription: The project\'s own\n---\nMine\n');
    await service().post('/api/session', { title: 'Own command', location: { directory: own } });
    const commandIn = async (dir) => {
      const { loaded, collision } = (await service().rpc('getState', dir)).plugins.flatMap((p) => p.items).find((i) => i.name === 'review-pr');
      return [loaded, collision?.kind];
    };
    await until('the plugin runs in it', () => commandIn(own).catch(() => null));
    await tickIn(own, 'team:review/commands/review-pr.md', true);
    assert.deepEqual(await commandIn(own), [false, 'local']);
    assert.deepEqual(await commandIn(first), [true, undefined]);
    assert.equal((await service().get('/api/command', own)).find((c) => c.name === 'review-pr').description, 'The project\'s own');
    await drive.click('Home');
    await drive.click('Own command');
    await openSettings();
    await drive.see('review-pr, command');
    assert.ok(!(await labels()).includes('review-pr, name already used · command'));
    await drive.click('Open as panel');
    await drive.see('review-pr, name already used · command');
    await drive.see(own);
    await drive.screenshot(path.join(root, 'own.png'));
    await drive.click('Home');
    await drive.click('Panel test');
    await drive.see(first);
  });

  await step('what a project says while another one syncs', async () => {
    const statusIn = async (dir) => (await service().rpc('getState', dir)).repositories.find((r) => r.name === 'team').kind;
    run('git', ['config', 'remote.origin.uploadpack', 'sleep 2; git-upload-pack'], { cwd: clone('team') });
    commitAndPush(work, { 'review/skills/code-review/more.md': 'more\n' }, 'add a file');
    const synced = newSnapshot();
    note(`synced in the first, with a fetch slowed by 2 s: ${await timed(
      (one) => synced(one) && one.state.repositories.every((r) => r.kind === 'ok'),
      async () => {
        const syncing = service().rpc('syncNow', first);
        await delay(1000);
        note(`during it: first "${await statusIn(first)}", second "${await statusIn(second)}"`);
        await syncing;
      },
    )}`);
    run('git', ['config', '--unset', 'remote.origin.uploadpack'], { cwd: clone('team') });
    assert.equal(await statusIn(second), 'ok');
  });

  await step('an unreadable clone shows its error and the other repository keeps working', async () => {
    const headFile = path.join(clone('other'), '.git', 'HEAD');
    const head = fs.readFileSync(headFile, 'utf8');
    fs.writeFileSync(headFile, `${'1'.repeat(40)}\n`);
    await drive.click('Docs (test)', { role: 'checkbox' });
    await until('the skill of the good repository', async () => (await api('/api/skill')).some((s) => s.name === 'write-readme'));
    await drive.see('Cannot read this repository\'s clone');
    fs.writeFileSync(headFile, head);
    await tickIn(second, 'team:docs', true); // as in the first
  });

  await step('a pushed link keeps the text the skill had, and the repair brings the new one', async () => {
    const skill = 'review/skills/code-review/SKILL.md';
    const text = (body) => `---\nname: code-review\ndescription: Updated.\n---\n${body}\n`;
    const link = path.join(work, 'review', 'commands', 'linked.md');
    const team = async () => (await service().rpc('getState', first)).repositories.find((r) => r.name === 'team');
    const loads = async (body) => (await teamItems(first)).text.some((t) => t.includes(body));
    fs.symlinkSync('../scripts/check.sh', link);
    commitAndPush(work, { [skill]: text('TEXT BEHIND A LINK') }, 'add a link');
    await syncNow();
    await until('the repository shows the link', async () => /linked\.md as a symbolic link/.test((await team()).error));
    await drive.see('linked.md as a symbolic link');
    assert.ok(await loads('UPDATED BODY'));
    assert.ok(!(await loads('TEXT BEHIND A LINK')));
    fs.rmSync(link);
    commitAndPush(work, { [skill]: text('REPAIRED BODY') }, 'remove the link');
    await syncNow();
    await until('the new text', () => loads('REPAIRED BODY'));
    assert.equal((await team()).error, '');
  });

  const skillText = async (name, dir) => (await service().get('/api/skill', dir)).find((s) => s.name === name)?.content || '';
  const inBoth = async (name, text) => (await Promise.all(projects.map((dir) => skillText(name, dir)))).every((t) => t.includes(text));
  const noteSkill = (body) => `---\nname: local-note\ndescription: A note.\n---\n${body}\n`;
  const localSkill = path.join(localDir, 'docs', 'skills', 'local-note', 'SKILL.md');

  // The folder picker is a dialog of the system, which can't open here: the clone is added through RPC.
  await step('a local clone is added, ticked and edited: both projects have the new text, without a sync', async () => {
    fs.mkdirSync(path.dirname(localSkill), { recursive: true });
    fs.writeFileSync(localSkill, noteSkill('LOCAL FIRST TEXT'));
    await openSettings();
    await drive.click('Add a repository');
    await drive.see('Local clone…');
    await drive.press('escape');
    await closeSettings();
    await service().rpc('addLocalRepository', first, { path: localDir });
    await until('its row', async () => (await labels()).some((l) => /^mine, 0\/\d+ · local clone, folded$/.test(l)));
    note(`ticked: ${await timed(
      ({ state }) => state.plugins.some((p) => p.items.some((i) => i.name === 'local-note' && i.loaded)),
      () => tick('mine:docs/skills/local-note', true),
    )}`);
    await until('both projects have it', () => inBoth('local-note', 'LOCAL FIRST TEXT'));
    const from = Date.now();
    fs.writeFileSync(localSkill, noteSkill('LOCAL EDITED TEXT'));
    await until('both projects have the new text', () => inBoth('local-note', 'LOCAL EDITED TEXT'));
    note(`an edit is in both projects after ${Date.now() - from} ms`);
    // pulled by the user, in a plugin that isn't ticked: only the marks say so
    const theirs = path.join(root, 'their-mine');
    run('git', ['clone', '-q', path.join(root, 'mine.git'), theirs]);
    commitAndPush(theirs, { 'review/skills/pulled/SKILL.md': '---\nname: pulled\ndescription: P.\n---\nP\n' }, 'add pulled');
    run('git', ['pull', '-q', '--ff-only'], { cwd: localDir });
    await marked('pulled', 'new');
    await markAllSeen();
  });

  const remote = await remoteServer();
  const serverLog = path.join(root, 'servers.log');
  const starts = () => startsIn(serverLog);
  const teamServers = (version, address = remote.url) => serversFile({
    lint: {
      type: 'local', command: [process.execPath, '${CURSOR_PLUGIN_ROOT}/scripts/server.js', serverLog, version],
      environment: { MODE: '${LINT_MODE:-quiet}', ROOT: '${CURSOR_PLUGIN_ROOT}', GONE: '${env:NOT_SET_HERE}' },
    },
    tickets: { type: 'remote', url: address, headers: { 'x-token': '${env:TICKETS_TOKEN}' } },
  });
  const isAlive = ({ pid }) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const reviewItems = async () => (await service().rpc('getState', first)).plugins.find((p) => p.id === 'team:review');
  const connected = (names) => until(`${names} connected in both projects`, async () => (
    (await Promise.all(projects.map((dir) => serversOf(service(), dir)))).every((all) => names.every((name) => all[name] === 'connected'))
  ));
  const dialogOpen = async () => (await drive.nodes()).some((n) => n.role === 'button' && n.label === 'Close');

  await step('MCP servers that an update brings wait; accepted, they run with their variables, and no secret is written', async () => {
    commitAndPush(work, {
      'review/opencode/mcp.json': teamServers('v1'), 'review/scripts/server.js': SERVER_TEXT,
      'review/opencode/converted.json': convertedRecord(work, ['lint', 'tickets']),
    }, 'convert the servers');
    await syncNow();
    await drive.see('lint, paused · MCP server');
    await drive.see('tickets, paused · MCP server');
    await drive.screenshot(path.join(root, 'servers-paused.png'));
    assert.deepEqual(await serversOf(service(), first), {});
    assert.deepEqual([starts(), remote.tokens], [[], []], 'nothing ran');
    await drive.click('Show changes for lint, team');
    await until('the entry opens', dialogOpen);
    await drive.see('${env:NOT_SET_HERE}');
    assert.ok(!(await labels()).some((l) => l.includes('x-token')), 'only its own entry');
    await drive.click('Accept');
    await until('the changes close', async () => !(await dialogOpen()));
    const { pausedScripts } = await reviewItems();
    assert.deepEqual(pausedScripts.map((s) => s.rel), ['scripts/server.js'], 'its script waits on its own');
    await service().rpc('acceptPaused', first, { ids: ['team:review/opencode/mcp/tickets', ...pausedScripts.map((s) => s.id)] });
    await connected(['lint', 'tickets']);
    const last = starts().at(-1);
    assert.deepEqual([last.version, last.MODE, last.GONE], ['v1', 'quiet', '']);
    assert.ok(last.file.startsWith(path.join(data, 'snapshots')) && last.file === path.join(last.ROOT, 'scripts', 'server.js'), last.file);
    assert.ok(remote.tokens.length > 0 && remote.tokens.every((token) => token === SECRET));
    const lint = await until('lint is loaded', async () => (await reviewItems()).items.find((i) => i.name === 'lint' && i.loaded));
    assert.match(lint.warnings.join(), /NOT_SET_HERE isn't set/);
    assert.ok(!JSON.stringify(await service().rpc('getState', first)).includes(SECRET));
    assert.equal(spawnSync('/usr/bin/grep', ['-rl', SECRET, data, path.join(root, 'home')], { encoding: 'utf8' }).stdout, '', 'the secret is in no file');
    await gone('Mark all seen'); // what was accepted counts as seen
    await drive.screenshot(path.join(root, 'servers.png'));
  });

  await step('a tick in one project leaves the MCP servers of the other one running', async () => {
    const before = starts();
    const running = before.filter(isAlive);
    assert.ok(running.length >= projects.length, 'one in each project');
    const asked = remote.tokens.length;
    for (const checked of [false, true]) { // another plugin of the same repository
      await tickIn(second, 'team:docs', checked);
      await until('the skill follows', async () => (await teamItems(second)).skills.includes('write-readme') === checked);
      await delay(700);
    }
    assert.deepEqual([starts().length, remote.tokens.length], [before.length, asked], 'no server was started again');
    assert.ok(running.every(isAlive));
    await tickIn(second, 'team:review/opencode/mcp/lint', false);
    await until('lint is gone from the second', async () => !('lint' in await serversOf(service(), second)));
    await until('its process ends', () => running.filter(isAlive).length === running.length - 1);
    assert.equal((await serversOf(service(), first)).lint, 'connected');
    await tickIn(second, 'team:review/opencode/mcp/lint', true);
    await connected(['lint', 'tickets']);
    assert.equal(starts().length, before.length + 1, 'only that of the second');
  });

  await step('a changed MCP server stops until accepted, and the other one keeps running', async () => {
    const before = starts();
    const asked = remote.tokens.length;
    commitAndPush(work, { 'review/opencode/mcp.json': teamServers('v2') }, 'change a server');
    await syncNow();
    await drive.see('lint, paused · MCP server');
    await until('it is gone and its processes ended', async () => (
      (await Promise.all(projects.map((dir) => serversOf(service(), dir)))).every((all) => !('lint' in all) && all.tickets === 'connected') && !before.some(isAlive)
    ));
    assert.deepEqual([starts().length, remote.tokens.length], [before.length, asked], 'nothing was started again');
    const { before: old, after } = await service().rpc('getDiff', first, { id: 'team:review/opencode/mcp/lint' });
    assert.ok(old.includes('"v1"') && after.includes('"v2"') && !after.includes('tickets'));
    await service().rpc('acceptPaused', first, { ids: ['team:review/opencode/mcp/lint'] });
    await connected(['lint', 'tickets']);
    assert.equal(starts().at(-1).version, 'v2');
    await gone('Mark all seen');
  });

  await step('a server that OpenCode refuses says so, and stops neither the others nor later changes', async () => {
    const text = fs.readFileSync(path.join(work, 'review', 'opencode', 'mcp.json'), 'utf8');
    const file = JSON.parse(text);
    file.servers.lint.protocol = 'no-such-protocol'; // our reader takes any text, OpenCode doesn't
    commitAndPush(work, { 'review/opencode/mcp.json': serversFile(file.servers) }, 'an unknown protocol');
    await syncNow();
    await service().rpc('acceptPaused', first, { ids: ['team:review/opencode/mcp/lint'] });
    await drive.see('lint, refused by OpenCode · warning · MCP server');
    assert.deepEqual(await serversOf(service(), first), { tickets: 'connected' });
    await syncNow();
    await drive.see('lint, refused by OpenCode · warning · MCP server');
    await drive.screenshot(path.join(root, 'server-refused.png'));
    commitAndPush(work, { 'review/opencode/mcp.json': text }, 'correct the protocol');
    await syncNow();
    await service().rpc('acceptPaused', first, { ids: ['team:review/opencode/mcp/lint'] }).catch(() => {}); // accepted before: it may not wait
    await connected(['lint', 'tickets']);
  });

  await step('a server that doesn\'t work says so without its error, Try again starts it in every project, and one that dies is seen', async () => {
    const before = fs.readFileSync(path.join(work, 'review', 'opencode', 'mcp.json'), 'utf8');
    const program = path.join(root, 'needs-repair.js');
    const repaired = path.join(root, 'repaired');
    fs.writeFileSync(program, `if (!require('fs').existsSync(${JSON.stringify(repaired)})) {
  console.error('no access with ' + process.env.TOKEN);
  process.exit(3);
}
${SERVER_TEXT}`);
    const { servers } = JSON.parse(before);
    servers.lint = { type: 'local', command: [process.execPath, program, serverLog, 'repaired'], environment: { TOKEN: '${env:TICKETS_TOKEN}' } };
    commitAndPush(work, { 'review/opencode/mcp.json': serversFile(servers) }, 'a server that ends');
    await syncNow();
    await service().rpc('acceptPaused', first, { ids: ['team:review/opencode/mcp/lint'] });
    const lintIn = async (dir) => (await service().rpc('getState', dir)).plugins.flatMap((p) => p.items).find((i) => i.id === 'team:review/opencode/mcp/lint');
    const connectionIn = async (dir) => {
      const { ref: _ref, ...said } = (await lintIn(dir)).connection || {};
      return said;
    };
    const all = (expected) => until(`every project says ${JSON.stringify(expected)}`, async () => (
      (await Promise.all(projects.map(connectionIn))).every((said) => isDeepStrictEqual(said, expected))
    ));
    const noSecret = async () => {
      assert.ok(!(await labels()).some((l) => l.includes(SECRET)), 'not on screen');
      for (const dir of [undefined, ...projects]) {
        assert.ok(!JSON.stringify(await service().rpc('getState', dir)).includes(SECRET), 'in no answer');
      }
      assert.equal(spawnSync('/usr/bin/grep', ['-rl', SECRET, data], { encoding: 'utf8' }).stdout, '', 'in no file of the plugin');
    };
    await all({ status: 'failed', reason: 'ended', code: 3 });
    const raw = (await service().get('/api/mcp', first)).find((s) => s.name === 'lint').status.error;
    assert.ok(raw.includes(SECRET), 'OpenCode\'s own error has the token');
    await drive.see('lint, not connected · MCP server');
    await drive.screenshot(path.join(root, 'server-failed.png'));
    await noSecret();

    const asked = remote.tokens.length;
    fs.writeFileSync(repaired, '');
    await drive.click('Try again for lint, team');
    await connected(['lint', 'tickets']);
    await all({ status: 'connected' });
    await until('the row is as before', async () => !(await labels()).some((l) => l.startsWith('lint, not connected · MCP server')));
    assert.equal(remote.tokens.length, asked, 'the other server was left alone');

    // killed, nothing is clicked: the open page follows. Turned off in one project, it stays off there.
    await service().post('/api/experimental/mcp/lint/disconnect', {}, second);
    await until('it is off in the second project', async () => (await connectionIn(second)).status === 'disabled');
    for (const one of starts().filter((s) => s.version === 'repaired' && isAlive(s))) {
      process.kill(one.pid, 'SIGKILL');
    }
    await drive.see('lint, not connected · MCP server');
    assert.deepEqual(await connectionIn(first), { status: 'failed', reason: 'ended' });
    await drive.click('Try again for lint, team');
    await until('it runs again in the first project', async () => (await serversOf(service(), first)).lint === 'connected');
    await delay(500);
    assert.equal((await serversOf(service(), second)).lint, 'disabled');
    await noSecret();

    commitAndPush(work, { 'review/opencode/mcp.json': before }, 'the server as it was');
    await syncNow();
    await service().rpc('acceptPaused', first, { ids: ['team:review/opencode/mcp/lint'] }).catch(() => {}); // accepted before: it may not wait
    await connected(['lint', 'tickets']);
  });

  await step('a server of the project with the same name wins', async () => {
    const own = path.join(root, 'server-project');
    fs.mkdirSync(own, { recursive: true });
    fs.copyFileSync(path.join(work, 'review', 'scripts', 'server.js'), path.join(own, 'mine.js'));
    fs.writeFileSync(path.join(own, 'opencode.json'), JSON.stringify({
      mcp: { servers: { lint: { type: 'local', command: [process.execPath, path.join(own, 'mine.js'), path.join(root, 'own.log'), 'mine'] } } },
    }));
    await service().post('/api/session', { title: 'Own server', location: { directory: own } });
    await until('the plugin runs in it', () => projectOf(own).catch(() => null));
    await tickIn(own, 'team:review/opencode/mcp/lint', true);
    await tickIn(own, 'team:review/opencode/mcp/tickets', true);
    const all = await until('its servers', async () => {
      const found = await serversOf(service(), own).catch(() => ({}));
      return found.lint === 'connected' && found.tickets === 'connected' && found;
    });
    assert.equal(Object.keys(all).length, 2);
    assert.deepEqual(startsIn(path.join(root, 'own.log')).map((one) => one.version), ['mine']);
    const item = (await service().rpc('getState', own)).plugins.flatMap((p) => p.items).find((i) => i.id === 'team:review/opencode/mcp/lint');
    assert.deepEqual([item.loaded, item.collision?.kind], [false, 'local']);
  });

  await step('a timed update that would restart a running server asks first, and Update now installs it', async () => {
    const text = async () => (await teamItems(first)).text.join();
    const before = starts().length;
    await service().rpc('setUpdateInterval', first, { minutes: 0.1 }); // 6 s
    commitAndPush(work, { 'review/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: Updated.\n---\nASKED BODY\n' }, 'change a skill');
    await until('the question', async () => (await labels()).some((l) => l.includes('Team plugins: update available')), 30000);
    await drive.see('Update available');
    await delay(8000); // another timed sync
    await drive.screenshot(path.join(root, 'question.png'));
    assert.ok(!(await text()).includes('ASKED BODY'), 'nothing is installed meanwhile');
    assert.equal(starts().length, before);
    await drive.click('Update now');
    await until('it is installed', async () => (await text()).includes('ASKED BODY'));
    await until('the server runs from the new folder', () => starts().length > before);
    await connected(['lint', 'tickets']);
    assert.equal((await service().rpc('getState', first)).repositories.find((r) => r.name === 'team').kind, 'ok');
    // for the next step: nothing that an update would stop
    await tick('team:review/opencode/mcp/lint', false);
    await until('lint is gone', async () => !('lint' in await serversOf(service(), first)));
    await service().rpc('setUpdateInterval', first, { minutes: 60 });
    await markAllSeen();
  });

  await step('a plugin that leaves the marketplace goes without a question, and the server of another plugin stays up', async () => {
    const list = '.cursor-plugin/marketplace.json';
    const text = fs.readFileSync(path.join(work, list), 'utf8');
    const marketplace = JSON.parse(text);
    const docs = (await service().rpc('getState', first)).plugins.find((p) => p.id === 'team:docs');
    const had = docs.items.some((i) => i.selected);
    if (!had) {
      await tick('team:docs', true);
    }
    await tick('team:review/opencode/mcp/lint', true);
    await connected(['lint', 'tickets']);
    const before = starts();
    const running = before.filter(isAlive);
    assert.ok(running.length > 0, 'lint runs');
    await service().rpc('setUpdateInterval', first, { minutes: 0.1 }); // 6 s
    commitAndPush(work, { [list]: JSON.stringify({ ...marketplace, plugins: marketplace.plugins.filter((p) => p.name !== 'docs') }) }, 'leave docs out');
    await until('its skill is gone', async () => !(await teamItems(first)).skills.includes('write-readme'), 30000);
    await delay(1500);
    assert.ok(!(await labels()).some((l) => l.includes('Team plugins: update available')));
    assert.ok(running.every(isAlive), 'the process that ran is still the one running');
    assert.equal(starts().length, before.length, 'and no other one started');
    // as the next step expects: lint unticked, the interval at an hour and the settings open
    await tick('team:review/opencode/mcp/lint', false);
    await until('lint is gone', async () => !('lint' in await serversOf(service(), first)));
    await service().rpc('setUpdateInterval', first, { minutes: 60 });
    commitAndPush(work, { [list]: text }, 'bring docs back');
    await syncNow();
    if (!had) {
      await tick('team:docs', false);
    }
    await openSettings();
  });

  await step('a new update interval takes effect without waiting for the old one, and off stops the timed syncs', async () => {
    const skill = 'review/skills/code-review/SKILL.md';
    const push = (body) => commitAndPush(work, { [skill]: `---\nname: code-review\ndescription: Updated.\n---\n${body}\n` }, body);
    const loads = async (body) => (await teamItems(first)).text.some((t) => t.includes(body));
    assert.equal(configured().updateIntervalMinutes, 60);
    await service().rpc('setUpdateInterval', first, { minutes: 0.1 }); // 6 s
    await drive.press('escape');
    await gone('Update interval');
    while ((await labels()).includes('Dismiss')) {
      await drive.click('Dismiss'); // an error message stays until then, and could hide a second one
      await delay(500);
    }
    push('TIMED BODY');
    const from = Date.now();
    await until('a timed sync brings it', () => loads('TIMED BODY'), 30000);
    note(`with 6 s instead of an hour, a push was loaded after ${Date.now() - from} ms`);
    await drive.see('Team plugins updated');
    await delay(6000); // a message closes after 5 s, unless it is made to stay
    await drive.see('Team plugins updated');
    await drive.screenshot(path.join(root, 'message.png'));
    await drive.click('Open Team Plugins'); // the message's button, which closes it
    await gone('Dismiss'); // no other one was behind it
    await drive.see('Update interval');
    await marked('code-review', 'updated');
    await markAllSeen();

    // chosen in the page's list
    await drive.pointer('interval', 'left');
    const off = await until('the choice "Off"', async () => (await drive.nodes()).find((n) => n.label === 'Off' && n.element !== undefined));
    await drive.call('ui.click', { target: off.element, x: 4, y: 4 });
    await until('the interval is off', () => configured().updateIntervalMinutes === 0);
    await delay(4000); // the app asks again every 2 s
    push('NOT TIMED BODY');
    await delay(15000);
    assert.ok(!(await loads('NOT TIMED BODY')));
    await syncNow();
    await until('asked for, it comes', () => loads('NOT TIMED BODY'));
  });

  await step('an uncommitted script in a clone is copied, as in Cursor', async () => {
    fs.writeFileSync(path.join(clone('team'), 'review', 'scripts', 'check.sh'), 'echo mine\n');
    await syncNow();
    await until('the edit is in the copy', () => script() === 'echo mine\n');
    // for the command-line sessions: something from each repository
    await tick('team:docs', false);
    await tick('other:docs', true);
    // and one server that runs and one that waits
    await tick('team:review/opencode/mcp/lint', true);
    commitAndPush(work, {
      'review/opencode/mcp.json': teamServers('v2', `${remote.url}/changed`),
      'review/skills/hidden-note/SKILL.md': '---\nname: hidden-note\ndescription: HIDDEN TEAM DESCRIPTION\ndisable-model-invocation: true\n---\nHIDDEN TEAM TEXT\n',
    }, 'change the other server and add a skill that the model is not offered');
    await service().rpc('syncNow', first);
    await until('tickets waits', async () => (await reviewItems()).items.find((i) => i.name === 'tickets')?.paused);
    await allAgree();
  });

  await step('a project opened through a link is the same project', async () => {
    const link = path.join(root, 'link-to-project');
    fs.symlinkSync(first, link);
    await until('the plugin runs in it', () => projectOf(link).catch(() => null));
    const [there, here] = [await projectOf(link), await projectOf(first)];
    assert.deepEqual([there.key, there.directory], [here.key, first]);
    await tickIn(link, 'team:docs/skills/triage', true);
    const names = async (dir) => (await service().get('/api/skill', dir)).map((s) => s.name);
    await until('both have it', async () => (await names(first)).includes('triage') && (await names(link)).includes('triage'));
    assert.ok(!(await names(second)).includes('triage'));
    await tickIn(first, 'team:docs/skills/triage', false);
    // the second project keeps something else, for its command-line session
    await tickIn(second, 'team:review', false);
    await until('the second has less', async () => !(await teamItems(second)).skills.includes('code-review'));
    assert.ok((await teamItems(first)).skills.includes('code-review'));
  });
}

// A model on this machine: it answers "OK" and keeps every request.
async function fakeModel() {
  const requests = [];
  // A request to read `file` gets a call of the read tool for it, in place of "OK".
  const readFile = { asked: '', file: '' };
  // And a request with `asked` a call of the skill tool, for the skill `id`.
  const loadSkill = { asked: '', id: '' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body);
      requests.push(request);
      const last = request.messages.at(-1);
      const read = request.tools?.map((t) => t.function).find((f) => f.name === 'read');
      const asks = (text) => text && last.role === 'user' && JSON.stringify(last.content).includes(text);
      const call = (read && asks(readFile.asked) && ['call_1', 'read', { [read.parameters.required[0]]: readFile.file }])
        || (request.tools?.length > 0 && asks(loadSkill.asked) && ['call_2', 'skill', { id: loadSkill.id }]);
      const part = (delta, reason = null) => `data: ${JSON.stringify({
        id: 'x', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, delta, finish_reason: reason }],
      })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const answer = call
        ? { role: 'assistant', tool_calls: [{ index: 0, id: call[0], type: 'function', function: { name: call[1], arguments: JSON.stringify(call[2]) } }] }
        : { role: 'assistant', content: 'OK' };
      res.end(`${part(answer)}${part({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { requests, readFile, loadSkill, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() };
}

// Names the model in OpenCode's settings.
function useModel(configDir, model) {
  const settings = path.join(configDir, 'opencode.json');
  fs.writeFileSync(settings, JSON.stringify({
    ...JSON.parse(fs.readFileSync(settings, 'utf8')),
    provider: { fake: { name: 'Fake', npm: '@ai-sdk/openai-compatible', options: { baseURL: model.url, apiKey: 'x' }, models: { fake: { name: 'Fake', limit: { context: 100000, output: 1000 } } } } },
  }));
}

// The app is stopped: its command-line program loads what it published. start(args, env): runs that program.
async function commandLineScenario({ step, start, root, data, configDir, project, secondProject, localDir }) {
  const model = await fakeModel();
  useModel(configDir, model);
  // The server that every command-line session has, on a port of ours so that the test can ask it too.
  const serve = async (use) => {
    const child = start(['serve', '--port', String(await freePort())]);
    try {
      const [, address] = await until('the server starts', () => /listening on (\S+)/.exec(child.output()));
      const [, password] = await until('its password', () => /server password (\S+)/.exec(child.output()));
      const server = client(address, password);
      await until('the plugin runs', () => server.rpc('reload', project).catch(() => null));
      const names = async (route) => (await server.get(route, project)).map((i) => i.name);
      await use({ server, address, password, skills: await names('/api/skill'), commands: await names('/api/command') });
    } finally {
      child.kill();
    }
  };
  const errorsFile = path.join(data, 'load-errors.log');
  const listed = () => fs.readFileSync(path.join(data, 'resolved.json'), 'utf8');
  const published = listed();
  // edited with the app stopped: a session reads the clone itself
  const localSkill = path.join(localDir, 'docs', 'skills', 'local-note', 'SKILL.md');
  fs.appendFileSync(localSkill, 'EDITED WITH THE APP STOPPED\n');
  try {
    await step('a command-line session has what its own project uses, and a folder never opened has the empty default', async () => {
      const never = path.join(root, 'never-opened');
      fs.mkdirSync(never);
      await serve(async ({ server, skills }) => {
        const team = ['code-review', 'security-check', 'write-readme', 'local-note'];
        const has = async (dir) => (await server.get('/api/skill', dir)).map((s) => s.name).filter((name) => team.includes(name)).sort();
        assert.deepEqual(team.filter((name) => skills.includes(name)), team);
        for (const [dir, expected] of [[secondProject, ['local-note', 'write-readme']], [never, []]]) {
          await until('the plugin runs in it', () => server.rpc('reload', dir).catch(() => null));
          assert.deepEqual(await has(dir), expected);
        }
        assert.deepEqual(await serversOf(server, secondProject), {});
      });
      assert.equal(listed(), published, 'a command-line session publishes nothing');
    });

    await step('a command-line session has the published skills and commands; the model gets the rule and a command\'s arguments', async () => {
      await serve(async ({ server, address, password, skills, commands }) => {
        for (const name of ['code-review', 'security-check', 'write-readme']) {
          assert.ok(skills.includes(name), `${name} is in ${skills}`);
        }
        assert.ok(commands.includes('review-pr') && commands.includes('explain'), commands.join());
        const local = (await server.get('/api/skill', project)).find((s) => s.name === 'local-note');
        assert.match(local?.content || '', /LOCAL EDITED TEXT\s+EDITED WITH THE APP STOPPED/);
        const session = start(['run', '--server', address, '--model', 'fake/fake', '--format', 'json', 'hello there'], { OPENCODE_PASSWORD: password });
        await until('the session ends', () => session.ended());
        const [, sessionId] = /"sessionID":"([^"]+)"/.exec(session.output()) || assert.fail(session.output());
        const textOf = (request) => JSON.stringify(request.messages);
        const asked = (text) => model.requests.find((r) => r.tools?.length > 0 && textOf(r).includes(text));
        const hello = asked('hello there');
        assert.ok(hello, 'the message reached the model');
        assert.ok(textOf(hello).includes('ALWAYS RULE TEXT'), 'the rule reached the model');
        assert.ok(textOf(hello).includes('code-review'), 'the model knows the skill');
        await server.post(`/api/session/${sessionId}/command`, { name: 'explain', text: 'one "two three"' }); // as the terminal does
        const command = await until('the command reaches the model', () => asked('EXPLAIN'));
        assert.equal(command.messages.at(-1).role, 'user');
        assert.ok(JSON.stringify(command.messages.at(-1).content).includes(JSON.stringify('EXPLAIN first=one all=one "two three"').slice(1, -1)));
        assert.ok(textOf(command).includes('hello there'), 'it is the same session');
      });
      assert.equal(fs.existsSync(errorsFile), false);
    });

    await step('a skill with disable-model-invocation is listed, and the model never gets its description', async () => {
      const text = fs.readFileSync(localSkill, 'utf8');
      fs.writeFileSync(localSkill, text.replace(/^description: .*$/m, 'description: HIDDEN LOCAL DESCRIPTION\ndisable-model-invocation: true'));
      await serve(async ({ server, address, password }) => {
        const listed = await server.get('/api/skill', project);
        const skill = (name) => listed.find((s) => s.name === name) || assert.fail(`${name} is not listed`);
        const before = model.requests.length;
        const session = start(['run', '--server', address, '--model', 'fake/fake', '--format', 'json', 'which skills'], { OPENCODE_PASSWORD: password });
        await until('the session ends', () => session.ended());
        const sent = model.requests.slice(before).map((request) => JSON.stringify(request)).join('\n');
        assert.ok(sent.includes('which skills'), 'the message reached the model');
        const { description } = skill('write-readme');
        assert.ok(description && sent.includes(JSON.stringify(description).slice(1, -1)), 'an ordinary skill is offered');
        assert.deepEqual(sent.match(/HIDDEN (TEAM|LOCAL) DESCRIPTION/g), null);
        assert.deepEqual([skill('hidden-note').autoinvoke, skill('local-note').autoinvoke], [false, false]);
        assert.match(skill('hidden-note').content, /HIDDEN TEAM TEXT/);
      });
      fs.writeFileSync(localSkill, text);
    });

    await step('a skill has its folder as ID: an agent that may load only that one is offered it, and loads it', async () => {
      const text = fs.readFileSync(localSkill, 'utf8');
      fs.writeFileSync(localSkill, text.replace(/^name: .*$/m, 'name: A label (of) "mine"'));
      const settings = path.join(configDir, 'opencode.json');
      const before = fs.readFileSync(settings, 'utf8');
      const only = (resource) => ({ description: 'x', mode: 'primary', permissions: [{ action: 'skill', resource: '*', effect: 'deny' }, { action: 'skill', resource, effect: 'allow' }] });
      fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(before), agents: { limited: only('local-note') } }));
      Object.assign(model.loadSkill, { asked: 'LOAD THE SKILL', id: 'local-note' });
      try {
        await serve(async ({ server, address, password }) => {
          const skill = (await server.get('/api/skill', project)).find((s) => s.id === 'local-note');
          assert.equal(skill?.name, 'A label (of) "mine"');
          const from = model.requests.length;
          const session = start(['run', '--server', address, '--model', 'fake/fake', '--agent', 'limited', '--format', 'json', 'LOAD THE SKILL'], { OPENCODE_PASSWORD: password });
          await until('the session ends', () => session.ended(), 30000);
          const sent = model.requests.slice(from);
          const offered = JSON.stringify(sent).match(/<id>[^<]*<\/id>/g);
          assert.deepEqual([...new Set(offered)], ['<id>local-note</id>'], 'the only skill that it is offered');
          const result = sent.flatMap((r) => r.messages).find((m) => m.role === 'tool' && m.tool_call_id === 'call_2');
          assert.match(JSON.stringify(result?.content) || '', /LOCAL EDITED TEXT/, session.output());
        });
      } finally {
        model.loadSkill.asked = '';
        fs.writeFileSync(settings, before);
        fs.writeFileSync(localSkill, text);
      }
    });

    await step('a command-line session runs the accepted MCP server and not the paused one', async () => {
      const before = startsIn(path.join(root, 'servers.log')).length;
      await serve(async ({ server }) => {
        await until('lint is connected', async () => (await serversOf(server, project)).lint === 'connected');
        assert.deepEqual(await serversOf(server, project), { lint: 'connected' });
      });
      const [, ...more] = startsIn(path.join(root, 'servers.log')).slice(before - 1);
      assert.ok(more.length > 0 && more.every((one) => one.version === 'v2' && one.file.startsWith(path.join(data, 'snapshots'))), JSON.stringify(more));
    });

    await step('a read-only team agent stays so after the user\'s settings, and reads the other files of a skill', async () => {
      await serve(async ({ server, address, password }) => {
        const skill = JSON.parse(published).items.find((i) => i.repoName === 'team' && i.name === 'code-review').file;
        const notes = path.join(path.dirname(skill), 'notes.md');
        Object.assign(model.readFile, { asked: 'READ THE NOTES', file: notes });
        const session = start(['run', '--server', address, '--model', 'fake/fake', '--agent', 'reviewer', '--format', 'json', 'READ THE NOTES'], { OPENCODE_PASSWORD: password });
        await until('the session ends', () => session.ended(), 30000);
        const result = model.requests.flatMap((r) => r.messages).find((m) => m.role === 'tool' && m.tool_call_id === 'call_1');
        assert.ok(result, session.output());
        assert.match(JSON.stringify(result.content), /SKILL NOTES TEXT/, 'read without a question');
        const agent = (await server.get('/api/agent', project)).find((a) => (a.id || a.name) === 'reviewer');
        const rules = agent.permissions.map(({ action, resource, effect }) => ({ action, resource, effect }));
        assert.deepEqual(rules.slice(-2), BROWSER_DENIALS, 'the browser denials stay last');
        assert.deepEqual([effectOf(rules, 'shell'), effectOf(rules, 'edit'), effectOf(rules, 'browser'), effectOf(rules, 'skill', 'browser')], ['ask', 'deny', 'deny', 'deny']);
        // right before them, the team's rules again, after the user's
        const user = rules.findLastIndex((r) => r.action === 'shell' && r.effect === 'allow');
        const team = rules.slice(user + 1, -2);
        assert.ok(user >= 0 && team.some((r) => r.action === '*' && r.effect === 'deny') && team.some((r) => r.action === 'shell' && r.effect === 'ask'), JSON.stringify(rules));
        assert.equal(effectOf(rules, 'external_directory', path.join(path.dirname(skill), '*')), 'allow');
      });
    });

    await step('a repository that can\'t be read: a command-line session loads the others and load-errors.log names it', async () => {
      const { file } = JSON.parse(published).items.find((i) => i.repoName === 'other' && i.name === 'write-readme');
      fs.chmodSync(file, 0);
      try {
        await serve(async ({ skills, commands }) => {
          assert.ok(skills.includes('code-review') && commands.includes('explain'));
          assert.ok(!skills.includes('write-readme'));
        });
      } finally {
        fs.chmodSync(file, 0o644);
      }
      assert.match(fs.readFileSync(errorsFile, 'utf8'), /^other: not loaded, /m);
      assert.equal(listed(), published, 'a command-line session publishes nothing');
    });
  } finally {
    model.close();
  }
}

// Every process whose command names this run's folder is ours: the app's background service outlives it.
function processesOf(root) {
  return run('/bin/ps', ['-axo', 'pid=,command=']).split('\n').flatMap((line) => {
    const [, pid, command] = /^\s*(\d+) (.*)$/.exec(line) || [];
    return command?.startsWith(root) ? [{ pid: Number(pid), command }] : [];
  });
}

function stopAll(root) {
  for (const { pid } of processesOf(root)) {
    process.kill(pid, 'SIGKILL');
  }
}

// The server of the app, which starts another by itself when it runs. Returns the id of its process.
function killServer(root) {
  const [server, ...more] = processesOf(root).filter(({ command }) => / serve --service/.test(command));
  assert.ok(server && more.length === 0, 'the app has one server');
  process.kill(server.pid, 'SIGKILL');
  return server.pid;
}

// Every scenario in a process of its own. Resolves to whether all passed.
async function runAll(names, flags) {
  const codes = await Promise.all(names.map((name) => new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, name, ...flags], { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream }).on('line', (line) => console.log(`${name.padEnd(8)}${line}`));
    }
    child.on('close', resolve);
  })));
  return codes.every((code) => code === 0);
}

async function main(argv) {
  if (process.platform !== 'darwin') {
    throw new Error('this test needs macOS: its sandbox is what keeps the window away');
  }
  const unknown = argv.find((arg) => ![...SCENARIOS, '--npm', '--keep'].includes(arg));
  if (unknown) {
    throw new Error(`unknown argument: ${unknown}`);
  }
  const names = SCENARIOS.filter((name) => argv.includes(name));
  if (names.length !== 1) {
    process.exitCode = await runAll(names.length ? names : SCENARIOS, argv.filter((arg) => arg.startsWith('--'))) ? 0 : 1;
    return;
  }
  const more = { first: firstScenario, presets: presetScenario, setup: setupScenario, temporary: temporaryScenario, current: currentScenario, native: nativeScenario }[names[0]]; // those with a file of their own
  const keep = argv.includes('--keep');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'team-plugins-')));
  const home = path.join(root, 'home');
  const configDir = path.join(home, '.config', 'opencode');
  const configFile = path.join(configDir, 'team-plugins.json');
  const stateDir = path.join(home, '.local', 'state');
  const profile = path.join(root, 'sandbox.sb');
  const project = path.join(root, 'project');
  const secondProject = path.join(root, 'second-project');
  const logFile = path.join(root, 'app.log');
  const env = {
    PATH: process.env.PATH, HOME: home, CFFIXED_USER_HOME: home, TMPDIR: `${root}/`, LANG: 'en_US.UTF-8',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: stateDir,
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DRIVE: 'live', TICKETS_TOKEN: SECRET,
  };
  // git for the test repositories: without the user's hooks, signing, URL rewriting or GIT_* variables, as in the suite
  const gitConfig = path.join(root, 'gitconfig');
  fs.writeFileSync(gitConfig, gitConfigText(root));
  process.env = testEnv(process.env, gitConfig, path.join(root, 'xdg'));
  let app;
  let drive;
  let model;
  let failed = null;
  const started = Date.now();
  try {
    const port = await freePort();
    const manifest = path.join(stateDir, 'opencode-drive', 'instances', 'live.json');
    for (const dir of [configDir, path.dirname(manifest), project, secondProject]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(manifest, JSON.stringify({
      endpoints: { ui: `ws://127.0.0.1:${port}` }, viewport: { cols: 1280, rows: 1400 }, display: { scale: names[0] === 'first' ? 2 : 1, theme: 'light' }, // `first` takes the pictures of the README
    }));
    fs.writeFileSync(profile, sandboxProfile(os.homedir()));
    // Its own port: the user's background server outlives their app, and a second one on the same port waits without a word.
    fs.writeFileSync(path.join(configDir, 'service.json'), JSON.stringify({ port: await freePort() }));
    fs.writeFileSync(configFile, more ? '{}' : '{ "repositories": [');
    const team = makeTestRepo(path.join(root, 'team.git'), { name: 'team' });
    const other = makeTestRepo(path.join(root, 'other.git'), { name: 'other' });
    const work = path.join(root, 'work');
    run('git', ['clone', '-q', team, work]);
    commitAndPush(work, {
      'review/scripts/check.sh': 'echo 1\n',
      'review/rules/always.mdc': '---\nalwaysApply: true\n---\nALWAYS RULE TEXT\n',
      'review/commands/explain.md': '---\ndescription: Explain.\n---\nEXPLAIN first=$1 all=$ARGUMENTS\n',
      'review/skills/code-review/notes.md': 'SKILL NOTES TEXT\n',
      [REVIEWER]: REVIEWER_TEXT,
      'review/opencode/converted.json': convertedRecord(work),
    }, 'add a script, a rule, a command, the notes of a skill and the OpenCode version of the agent');
    fs.writeFileSync(path.join(configDir, 'opencode.json'), JSON.stringify({ permissions: USER_PERMISSIONS }));
    const localDir = path.join(root, 'mine');
    run('git', ['clone', '-q', makeTestRepo(path.join(root, 'mine.git'), { name: 'mine' }), localDir]);
    const bundle = prepareApp(root);
    const { OPENCODE_DRIVE: _drive, ...cliEnv } = env;
    const cli = ['/usr/bin/sandbox-exec', '-f', profile, path.join(bundle, 'Contents', 'Resources', 'opencode-cli')];
    if (argv.includes('--npm')) {
      await installFromNpm({ root, configDir, cli, env: cliEnv });
      console.log('ok   the plugin is published to a registry on this machine and installed from it');
    } else {
      unpackPlugin(root, configDir);
    }

    // Runs the command-line program.
    const start = (args, extra = {}, cwd = project) => {
      const child = spawn(cli[0], [...cli.slice(1), ...args], {
        cwd, env: { ...cliEnv, ...extra }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (chunk) => {
          output += chunk;
          fs.appendFileSync(logFile, chunk);
        });
      }
      return { output: () => output, ended: () => child.exitCode !== null, kill: () => child.kill('SIGKILL') };
    };
    if (['first', 'temporary', 'current'].includes(names[0])) {
      model = await fakeModel();
      useModel(configDir, model);
    }

    const log = fs.openSync(logFile, 'w');
    // Also a second time, after the offscreen Desktop process is stopped.
    const launch = async () => {
      app = spawn('/usr/bin/sandbox-exec', ['-f', profile, path.join(bundle, 'Contents', 'MacOS', 'OpenCode')], {
        cwd: project, env, stdio: ['ignore', log, log],
      });
      drive = await Drive.open(port);
      return drive;
    };
    if (names[0] !== 'first') { // which starts with a command-line session, and starts the app itself
      await launch();
    }
    const quit = async () => {
      // The app runs without a window server, so stop Desktop directly and leave its background service up.
      app.kill('SIGTERM');
      await until('the app ends', () => app.exitCode !== null || app.signalCode !== null);
      drive.socket.close();
    };
    const service = () => {
      const { url, password } = JSON.parse(fs.readFileSync(path.join(stateDir, 'opencode', 'service.json'), 'utf8'));
      return client(url, password);
    };
    const step = async (name, fn) => {
      const from = Date.now();
      await fn();
      console.log(`ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
    };
    const note = (text) => console.log(`     ${text}`);
    const data = path.join(home, '.local', 'share', 'opencode', 'team-plugins');
    if (more) {
      await more({
        step, drive, root, configFile, data, team, other, work, service, project, secondProject, secret: SECRET, serverText: SERVER_TEXT,
        commitAndPush, convertedRecord, serversFile, serversOf, startsIn, until, delay, run,
        launch, quit, start, model, client, freePort, reloadsNoted: () => reloadsNoted(root), killServer: () => killServer(root),
      });
    } else {
      await scenario({ step, note, drive, root, configFile, data, team, other, work, localDir, service, projects: [project, secondProject] });

      await drive.screenshot(path.join(root, 'end.png'));
      drive.socket.close();
      drive = null;
      app.kill('SIGKILL');
      stopAll(root);
      await commandLineScenario({ step, start, root, data, configDir, project, secondProject, localDir });
    }
  } catch (err) {
    failed = err;
  }
  if (drive) {
    await drive.screenshot(path.join(root, 'end.png')).catch(() => {});
    if (failed) {
      await drive.nodes().then((nodes) => fs.writeFileSync(path.join(root, 'end.json'), JSON.stringify(nodes, null, 1))).catch(() => {});
    }
    drive.socket.close();
  }
  app?.kill('SIGKILL');
  stopAll(root);
  model?.close();
  if (failed) {
    console.error(`FAIL ${failed.stack}\nThe app's log, a screenshot (end.png) and its data are in ${root}`);
    process.exitCode = 1;
  } else {
    console.log(`all passed in ${((Date.now() - started) / 1000).toFixed(0)} s${keep ? `; kept ${root}` : ''}`);
  }
  if (!failed && !keep) {
    await delay(300);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
