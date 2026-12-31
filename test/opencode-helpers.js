'use strict';

// Shared fixtures and helpers for the OpenCode manager and local-clone test suites.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const managerLib = require('../opencode/manager');
const resolvedLib = require('../opencode/resolved');
const snapshotsLib = require('../opencode/snapshots');
const opencodePlugin = require('../opencode/index');
const pathsLib = require('../opencode/paths');
const setupLib = require('../lib/setup');
const { makeTestRepo } = require('../scripts/make-test-repo');
const { tmpDir, rmDir, writeFile, git, commitAll, copyFixture } = require('./helpers');

const templateRoots = [];
const bareTemplates = new Map(); // name key -> bare template path (forward slashes)
const cloneTemplates = new Map(); // name key -> clone template dir

function registerCleanup(dir) {
  if (templateRoots.length === 0) {
    process.once('exit', () => {
      for (const root of templateRoots) {
        try {
          rmDir(root);
        } catch {}
      }
    });
  }
  templateRoots.push(dir);
}

// The project that the tests tick in. openPlugin gives it to every instance, unless a test names another one.
const PROJECT_DIR = path.resolve('/team-plugins-test-project');
const PROJECT = pathsLib.projectKey(PROJECT_DIR);

const setupFileOf = (dataDir) => path.join(dataDir, 'setup.json');

function changeSetupFile(dataDir, change) {
  const file = setupFileOf(dataDir);
  const data = fs.existsSync(file) ? setupLib.readSetup(file) : setupLib.initialSetup({});
  change(data);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

// Writes the default preset, as no screen can yet.
function writeDefault(dataDir, { enabled = [], excluded = [] }) {
  changeSetupFile(dataDir, (data) => Object.assign(data.presets.find((p) => p.id === data.defaultId), { enabled, excluded }));
}

// Writes what a project chose, in place of what it had.
function choose(dataDir, { enabled = [], excluded = [] }, key = PROJECT) {
  changeSetupFile(dataDir, (data) => {
    data.projects[key] = { ...data.projects[key], enabled, excluded };
  });
}

const choicesOf = (dataDir, key = PROJECT) => setupLib.setupOf(setupLib.readSetup(setupFileOf(dataDir)), key).project;

// The manager as the panel of one project uses it: its ticks and its state are those of that project.
function inProject(mgr, key = PROJECT) {
  return {
    ...mgr,
    toggleItem: (input) => mgr.toggleItem({ project: key, ...input }),
    getState: (input = {}) => mgr.getState({ project: key, directory: PROJECT_DIR, ...input }),
  };
}

// One action on the presets, as the window does it: what it shows first, then saved with that token.
async function actOnPreset(mgr, action, project = null) {
  const { token } = await mgr.previewPreset({ project, action });
  return mgr.savePreset({ project, action, token });
}

// Like scripts/make-test-repo.js's makeTestRepo, copied from a per-process bare template so later calls spawn no git.
function cachedTestRepo(target, { name } = {}) {
  const bare = path.resolve(target);
  if (fs.existsSync(bare)) {
    throw new Error(`${bare} already exists`);
  }
  const key = name || '';
  if (!bareTemplates.has(key)) {
    const root = tmpDir();
    registerCleanup(root);
    bareTemplates.set(key, makeTestRepo(path.join(root, 'template.git'), name ? { name } : {}));
  }
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  fs.cpSync(bareTemplates.get(key), bare, { recursive: true });
  return bare.split(path.sep).join('/');
}

// Clones the cached test repository into `target` pointing `origin` at `remoteUrl`, without spawning git after the
// first call per marketplace name.
function cachedClone(target, remoteUrl, { name } = {}) {
  const dir = path.resolve(target);
  const key = name || '';
  if (!cloneTemplates.has(key)) {
    const root = tmpDir();
    registerCleanup(root);
    const bare = cachedTestRepo(path.join(root, 'bare.git'), name ? { name } : {});
    const clone = path.join(root, 'clone');
    git(['clone', '-q', bare, clone], root);
    cloneTemplates.set(key, clone);
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.cpSync(cloneTemplates.get(key), dir, { recursive: true });
  const cfgFile = path.join(dir, '.git', 'config');
  const cfg = fs.readFileSync(cfgFile, 'utf8');
  fs.writeFileSync(cfgFile, cfg.replace(/(\[remote "origin"\][\s\S]*?^\s*url\s*=\s*).*$/m, `$1${remoteUrl}`));
  return dir;
}

function commitAs(dir, name, email, msg) {
  git(['add', '-A'], dir);
  const r = spawnSync('git', ['-c', `user.name=${name}`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false', 'commit', '-m', msg], {
    cwd: dir,
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    throw new Error(`git commit failed: ${r.stderr}`);
  }
}

// The current snapshot of a plugin.
function pluginDirOf(mgr, key, plugin) {
  const folder = `${key}/${snapshotsLib.pluginFolder(plugin)}`;
  return path.join(mgr.paths.snapshotsDir, folder, resolvedLib.readResolved(mgr.paths.resolvedFile).snapshots[folder]);
}

// Git for Windows checks text files out with CRLF, and a snapshot has the bytes of the clone.
const readLf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

const SKILL = 'review/skills/code-review/SKILL.md';
const RULE = 'review/rules/always.mdc';
const ruleText = (always, body) => `---\ndescription: Tone\nalwaysApply: ${always}\n---\n${body}\n`;
const loadAll = (mgr, root, projectKey = PROJECT) => resolvedLib.loadActiveFromResolved({
  resolvedFile: mgr.paths.resolvedFile, projectKey, env: {}, home: root, managedDir: path.join(root, 'managed'),
});
const rulesLoaded = (mgr, root) => loadAll(mgr, root).active.rules.map((r) => r.body);
const idsOf = (mgr) => resolvedLib.readResolved(mgr.paths.resolvedFile).items.map((i) => i.id);

function buildManagerBase(root) {
  const remote = cachedTestRepo(path.join(root, 'team.git'));
  const work = path.join(root, 'work');
  cachedClone(work, remote);
  writeFile(work, 'review/scripts/check.sh', 'echo 1\n');
  commitAs(work, 'Alice', 'alice@example.com', 'change');
  git(['push', '-q', 'origin', 'main'], work);
}

// A manager with one repository whose plugin `review` is ticked and has a script. `push` commits to it as a teammate.
async function makeManager(t, files = {}) {
  const root = await copyFixture(t, 'opencode-manager-base', buildManagerBase);
  const remote = path.join(root, 'team.git').split(path.sep).join('/');
  const work = path.join(root, 'work');
  const push = (changed) => {
    for (const [rel, text] of Object.entries(changed)) {
      writeFile(work, rel, text);
    }
    commitAs(work, 'Alice', 'alice@example.com', 'change');
    git(['push', '-q', 'origin', 'main'], work);
  };
  if (Object.keys(files).length > 0) {
    push(files);
  }
  const changes = [];
  const options = { configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home') };
  const mgr = inProject(managerLib.createManager({ ...options, onStateChanged: (_generation, { changed }) => changes.push(changed) }));
  const { key } = await mgr.addRepository({ url: remote });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const clone = path.join(mgr.paths.reposDir, key);
  const read = (plugin, rel) => readLf(path.join(pluginDirOf(mgr, key, plugin), rel));
  return { root, work, push, changes, options, mgr, key, clone, read };
}

// The plugin set up as OpenCode does: `setup`. dispose: the function that it returned, which is all that OpenCode calls at
// the end of a project. reload: what the other projects of the process call.
async function openPlugin(given, options) {
  const location = { project: { directory: PROJECT_DIR }, ...given.location };
  const ctx = { ...given, location };
  const dispose = await opencodePlugin.setup(ctx, options);
  assert.equal(typeof dispose, 'function', 'OpenCode calls nothing else');
  const instance = [...globalThis[Symbol.for('opencode.teamPlugins.instances')]].at(-1);
  return { dispose, reload: (force) => instance.reload(force) };
}

// The plugin in a project of an OpenCode whose reload of commands fails while `fake.failing` is true.
// item: what getState says of an item: [selected, published, loaded]. agents: whether this OpenCode takes agents too.
async function openProject(t, directory, options, { agents = false } = {}) {
  const fake = { failing: false };
  const transforms = {};
  const part = (name) => ({
    list: async () => [],
    transform: async (fn) => {
      transforms[name] = () => fn({ add: () => {}, list: () => [], get: () => undefined, update: (_name, change) => change({ permissions: [] }), remove: () => {} });
      await transforms[name]();
    },
    reload: async () => {
      if (fake.failing && name === 'command') {
        throw new Error('not now');
      }
      await transforms[name]();
    },
  });
  let handlers = null;
  const handle = await openPlugin(
    {
      location: { directory }, skill: part('skill'), command: part('command'), ...(agents ? { agent: part('agent') } : {}),
      rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
    },
    { ...options, managedDir: path.join(options.dataDir, '..', 'managed') },
  );
  t.after(() => handle.dispose());
  const item = async (name) => {
    const found = (await handlers.getState({}, {})).plugins.flatMap((p) => p.items).find((i) => i.name === name);
    return [found.selected, found.published, found.loaded];
  };
  return { fake, handlers, handle, item };
}

// A temporary folder, the options of a manager in it, and `clone(name, marketplace)`: a clone of the user's.
function makeBase(t, { dataDir } = {}) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const options = { configFile: path.join(root, 'team-plugins.json'), dataDir: dataDir?.(root) ?? path.join(root, 'data'), home: path.join(root, 'home') };
  const remote = (name) => {
    const bare = path.join(root, `${name || 'team'}.git`);
    if (!fs.existsSync(bare)) {
      cachedTestRepo(bare, name ? { name } : {});
    }
    return bare.split(path.sep).join('/');
  };
  const clone = (folder = 'mine', marketplace) =>
    cachedClone(path.join(root, folder), remote(marketplace), marketplace ? { name: marketplace } : {});
  const write = (config) => fs.writeFileSync(options.configFile, JSON.stringify(config));
  const read = () => JSON.parse(fs.readFileSync(options.configFile, 'utf8'));
  const push = (changed, marketplace) => {
    const work = path.join(root, `work-${marketplace || 'team'}`);
    if (!fs.existsSync(work)) {
      cachedClone(work, remote(marketplace), marketplace ? { name: marketplace } : {});
    }
    git(['pull', '-q', 'origin', 'main'], work);
    for (const [rel, text] of Object.entries(changed)) {
      writeFile(work, rel, text);
    }
    commitAll(work, 'change');
    git(['push', '-q', 'origin', 'main'], work);
  };
  const manager = () => inProject(managerLib.createManager(options));
  const load = (projectDir = path.join(root, 'project'), projectKey = PROJECT) => resolvedLib.loadActiveFromResolved({
    resolvedFile: path.join(options.dataDir, 'resolved.json'), projectKey, projectDir, home: options.home, env: {},
    managedDir: path.join(root, 'managed'),
  });
  return { root, options, remote, clone, write, read, push, manager, load };
}

// A symbolic link to a file, or false after skipping the test: Windows can refuse it to an ordinary user.
function linkFile(t, target, link) {
  try {
    fs.symlinkSync(target, link, 'file');
    return true;
  } catch (err) {
    if (err.code !== 'EPERM') {
      throw err;
    }
    t.skip('this account cannot make symbolic links');
    return false;
  }
}

// ---- team MCP servers ---------------------------------------------------------------------------------------------

const SERVERS_FILE = 'review/opencode/mcp.json';
const ROOTED = { type: 'local', command: ['node', '${CURSOR_PLUGIN_ROOT}/scripts/check.sh'] };
const NPX = { type: 'local', command: ['npx', 'tickets'], environment: { KEY: '${env:KEY}' } };
const serversText = (lint = ROOTED, tickets = NPX, more = {}) => JSON.stringify({ servers: { lint, tickets, ...more } }, null, 2);
const skillChange = (body) => ({ [SKILL]: `---\nname: code-review\ndescription: d\n---\n${body}\n` });

async function withServers(t, files = { [SERVERS_FILE]: serversText() }) {
  const m = await makeManager(t, files);
  git(['config', 'user.name', 'Me'], m.clone);
  git(['config', 'user.email', 'me@example.com'], m.clone);
  return m;
}

// A manager whose projects run the servers `running`, and an automatic sync that is not skipped for being recent.
async function watching(t) {
  const m = await withServers(t);
  const server = (name, usesPluginRoot, project = PROJECT) =>
    ({ repoKey: m.key, id: `team-test:review/opencode/mcp/${name}`, name, usesPluginRoot, project });
  const running = [];
  const mgr = inProject(managerLib.createManager({ ...m.options, runningServers: async () => running }));
  const state = path.join(mgr.paths.stateDir, `${m.key}.json`);
  const automatic = async (how = { timed: true }) => {
    const saved = JSON.parse(fs.readFileSync(state, 'utf8'));
    fs.writeFileSync(state, JSON.stringify({ ...saved, at: '2000-01-01T00:00:00Z' }));
    const answer = await mgr.syncNow(how);
    return [answer.results[0].kind, answer.questions];
  };
  return { m, mgr, server, running, automatic, state };
}

// Names `branch` in the settings for the repository of `m` (none: the server's default).
function pinBranch(m, branch) {
  const config = JSON.parse(fs.readFileSync(m.options.configFile, 'utf8'));
  config.repositories = config.repositories.map((entry) => {
    const url = entry.url || entry;
    return branch ? { url, branch } : url;
  });
  fs.writeFileSync(m.options.configFile, JSON.stringify(config));
}

const publishedIds = (mgr) => resolvedLib.readResolved(mgr.paths.resolvedFile).items.map((i) => i.id);
const skillOf = (loaded, name) => loaded.active.skills.find((s) => s.name === name);
const rows = async (mgr) => (await mgr.getState()).repositories;

// The rows of a ui.virtualList. OpenCode asks for a row again whenever it wants, and refuses a node that it was given before.
function rowsOfList({ count, renderRow }) {
  return Array.from({ length: count }, (_, i) => {
    const [before, now] = [renderRow(i), renderRow(i)];
    assert.notEqual(now, before, `row ${i} is built anew each time`);
    return now;
  });
}

module.exports = {
  rowsOfList,
  PROJECT_DIR,
  PROJECT,
  writeDefault,
  choose,
  choicesOf,
  inProject,
  actOnPreset,
  cachedTestRepo,
  cachedClone,
  commitAs,
  pluginDirOf,
  readLf,
  SKILL,
  RULE,
  ruleText,
  rulesLoaded,
  idsOf,
  loadAll,
  makeManager,
  openPlugin,
  openProject,
  makeBase,
  linkFile,
  publishedIds,
  SERVERS_FILE,
  ROOTED,
  NPX,
  serversText,
  skillChange,
  withServers,
  watching,
  pinBranch,
  skillOf,
  rows,
};
