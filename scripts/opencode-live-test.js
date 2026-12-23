'use strict';

// Runs the OpenCode plugin in the real OpenCode Desktop, on macOS, without a window.
//
//   node scripts/opencode-live-test.js [--keep]
//
// The app is OPENCODE_APP, else /Applications/OpenCode.app; it is only read. A copy of it runs with its own home folder
// in a sandbox that can't reach the window server: nothing can appear or take the focus, whatever the app does. The
// background-only copy made for Cursor (mac-background-app.js) isn't enough here, as a native app can leave that mode
// (docs/code-shape.md). The sandbox also refuses the Keychain, the internet and the user's own OpenCode files.
// The app is driven through its own automation interface ("Drive", OPENCODE_DRIVE): the elements on screen, clicks,
// keys and screenshots over a local WebSocket. --keep leaves the run's folder, with a screenshot of the end.

const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { makeTestRepo } = require('./make-test-repo');
const { buildTarball } = require('./package-opencode');
const { gitConfigText, testEnv } = require('./test');

const CALL_MS = 10000;
const WAIT_MS = 12000;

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

  async nodes() {
    return (await this.call('ui.snapshot')).nodes;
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

function installPlugin(root, configDir) {
  const tarball = path.join(root, 'plugin.tgz');
  buildTarball(tarball);
  const dir = path.join(configDir, 'plugins', 'team-plugins');
  fs.mkdirSync(dir, { recursive: true });
  run('/usr/bin/tar', ['xzf', tarball, '-C', dir, '--strip-components', '1']);
}

function commitAndPush(work, files, message) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
    fs.writeFileSync(path.join(work, rel), text);
  }
  run('git', ['add', '-A'], { cwd: work });
  run('git', ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', message], { cwd: work });
  run('git', ['push', '-q'], { cwd: work });
}

// Everything the steps need. `drive` is set once the app runs.
async function scenario({ step, drive, configFile, data, team, other, work, api }) {
  const resolved = () => JSON.parse(fs.readFileSync(path.join(data, 'resolved.json'), 'utf8'));
  const clone = (name) => path.join(data, 'repos', fs.readdirSync(path.join(data, 'repos')).find((n) => n.includes(name)));
  const script = () => {
    const { file } = resolved().items.find((i) => i.name === 'code-review');
    return fs.readFileSync(path.join(path.dirname(file), '..', '..', 'scripts', 'check.sh'), 'utf8');
  };
  const syncNow = async () => {
    const stateFiles = () => fs.readdirSync(path.join(data, 'state')).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(data, 'state', f), 'utf8')).join();
    const before = stateFiles();
    await drive.click('Sync now');
    await until('the sync ends', () => stateFiles() !== before);
    await delay(1500); // publishing and drawing
  };

  await step('an invalid team-plugins.json is reported', async () => {
    await drive.click('Enable');
    await until('the settings open', async () => {
      await drive.call('ui.press', { key: ',', modifiers: { super: true } });
      await delay(500);
      return (await drive.nodes()).some((n) => n.role === 'tab' && n.label === 'Team Plugins');
    });
    await drive.click('Team Plugins', { role: 'tab' });
    await drive.see('Invalid configuration in');
    assert.equal(fs.existsSync(path.join(data, 'repos')), false);
  });

  await step('sync starts and the open page updates as soon as the file is fixed, without a click', async () => {
    fs.writeFileSync(configFile, JSON.stringify({ repositories: [team], updateIntervalMinutes: 60, enabled: [], excluded: [] }));
    await until('the repository is cloned', () => fs.existsSync(path.join(data, 'resolved.json')));
    await drive.see(`team — ${team}`);
  });

  await step('cancelling the branch prompt adds nothing, a blank branch adds the repository', async () => {
    const configured = () => JSON.parse(fs.readFileSync(configFile, 'utf8')).repositories;
    await drive.click('Add repository');
    await drive.answer('Add team repository', other);
    await until('the branch prompt', async () => (await drive.nodes()).some((n) => n.role === 'textbox' && n.label === 'Branch (optional)'));
    await drive.click('Cancel');
    await delay(1500);
    assert.deepEqual(configured(), [team]);
    await drive.click('Add repository');
    await drive.answer('Add team repository', other);
    await drive.answer('Branch (optional)', '');
    await drive.see(`other — ${other}`);
    assert.deepEqual(configured(), [team, other]);
  });

  await step('a ticked plugin loads its skill and command; its agent is listed as not converted', async () => {
    await drive.click('Review (test)', { role: 'checkbox' });
    await until('OpenCode has the skill', () => api('/api/skill').some((s) => s.name === 'code-review'));
    assert.ok(api('/api/command').some((c) => c.name === 'review-pr'));
    const agents = api('/api/agent').map((a) => a.id || a.name);
    assert.ok(agents.includes('build'), 'the list of agents is read');
    assert.ok(!agents.includes('reviewer'));
    await drive.click('team:review');
    await drive.see('reviewer (agent): Not converted.');
  });

  await step('a sync that brings nothing reloads nothing', async () => {
    const { generation } = resolved();
    await syncNow();
    assert.equal(resolved().generation, generation);
  });

  await step('a changed script stays paused until accepted, while the text of a skill updates', async () => {
    assert.equal(script(), 'echo 1\n');
    commitAndPush(work, {
      'review/scripts/check.sh': 'echo 2\n',
      'review/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: Updated.\n---\nUPDATED BODY\n',
    }, 'change a script and a skill');
    await syncNow();
    await drive.see('Paused scripts');
    assert.equal(script(), 'echo 1\n');
    await until('OpenCode has the new text', () => api('/api/skill').some((s) => s.name === 'code-review' && s.content.includes('UPDATED BODY')));
    await drive.click('Show changes');
    const dialogOpen = async () => (await drive.nodes()).some((n) => n.role === 'button' && n.label === 'Close');
    await until('the changes open', dialogOpen); // while it is open, only its elements are listed
    await drive.see('Removed, line 1: echo 1');
    await drive.see('Added, line 1: echo 2');
    await drive.click('Accept');
    await until('the new version is in the copy', () => script() === 'echo 2\n');
    await until('the changes close', async () => !(await dialogOpen()));
  });

  await step('an unreadable clone shows its error and the other repository keeps working', async () => {
    const headFile = path.join(clone('other'), '.git', 'HEAD');
    const head = fs.readFileSync(headFile, 'utf8');
    fs.writeFileSync(headFile, `${'1'.repeat(40)}\n`);
    await drive.click('Docs (test)', { role: 'checkbox' });
    await until('the skill of the good repository', () => api('/api/skill').some((s) => s.name === 'write-readme'));
    await drive.see('Cannot read this repository\'s clone');
    fs.writeFileSync(headFile, head);
  });

  await step('an uncommitted script in a clone is copied, as in Cursor', async () => {
    fs.writeFileSync(path.join(clone('team'), 'review', 'scripts', 'check.sh'), 'echo mine\n');
    await syncNow();
    await until('the edit is in the copy', () => script() === 'echo mine\n');
  });
}

async function main(argv) {
  if (process.platform !== 'darwin') {
    throw new Error('this test needs macOS: its sandbox is what keeps the window away');
  }
  const keep = argv.includes('--keep');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'team-plugins-')));
  const home = path.join(root, 'home');
  const configDir = path.join(home, '.config', 'opencode');
  const configFile = path.join(configDir, 'team-plugins.json');
  const stateDir = path.join(home, '.local', 'state');
  const profile = path.join(root, 'sandbox.sb');
  const project = path.join(root, 'project');
  const logFile = path.join(root, 'app.log');
  const env = {
    PATH: process.env.PATH, HOME: home, CFFIXED_USER_HOME: home, TMPDIR: `${root}/`, LANG: 'en_US.UTF-8',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: stateDir,
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DRIVE: 'live',
  };
  // git for the test repositories: without the user's hooks, signing, URL rewriting or GIT_* variables, as in the suite
  const gitConfig = path.join(root, 'gitconfig');
  fs.writeFileSync(gitConfig, gitConfigText(root));
  process.env = testEnv(process.env, gitConfig, path.join(root, 'xdg'));
  let app;
  let drive;
  let failed = null;
  const started = Date.now();
  try {
    const port = await freePort();
    const manifest = path.join(stateDir, 'opencode-drive', 'instances', 'live.json');
    for (const dir of [configDir, path.dirname(manifest), project]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(manifest, JSON.stringify({
      endpoints: { ui: `ws://127.0.0.1:${port}` }, viewport: { cols: 1280, rows: 1400 }, display: { scale: 1, theme: 'light' },
    }));
    fs.writeFileSync(profile, sandboxProfile(os.homedir()));
    fs.writeFileSync(configFile, '{ "repositories": [');
    const team = makeTestRepo(path.join(root, 'team.git'), { name: 'team' });
    const other = makeTestRepo(path.join(root, 'other.git'), { name: 'other' });
    const work = path.join(root, 'work');
    run('git', ['clone', '-q', team, work]);
    commitAndPush(work, { 'review/scripts/check.sh': 'echo 1\n' }, 'add a script');
    installPlugin(root, configDir);
    const bundle = prepareApp(root);

    const log = fs.openSync(logFile, 'w');
    app = spawn('/usr/bin/sandbox-exec', ['-f', profile, path.join(bundle, 'Contents', 'MacOS', 'OpenCode')], {
      cwd: project, env, stdio: ['ignore', log, log],
    });
    drive = await Drive.open(port);
    const api = (route) => {
      const service = JSON.parse(fs.readFileSync(path.join(stateDir, 'opencode', 'service.json'), 'utf8'));
      const auth = Buffer.from(`opencode:${service.password}`).toString('base64');
      const body = JSON.parse(run('/usr/bin/curl', ['-sf', '-H', `Authorization: Basic ${auth}`, `${service.url}${route}`]));
      return body.data;
    };
    const step = async (name, fn) => {
      const from = Date.now();
      await fn();
      console.log(`ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
    };
    const data = path.join(home, '.local', 'share', 'opencode', 'team-plugins');
    await scenario({ step, drive, configFile, data, team, other, work, api });
  } catch (err) {
    failed = err;
  }
  if (drive) {
    await drive.screenshot(path.join(root, 'end.png')).catch(() => {});
    drive.socket.close();
  }
  app?.kill('SIGKILL');
  // the app's background service outlives it: every process whose command names this run's folder is ours
  for (const line of run('/bin/ps', ['-axo', 'pid=,command=']).split('\n')) {
    const [, pid, command] = /^\s*(\d+) (.*)$/.exec(line) || [];
    if (command?.startsWith(root)) {
      process.kill(Number(pid), 'SIGKILL');
    }
  }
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
