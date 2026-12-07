'use strict';

// Runs the live scenarios (test/live/*.live.js) in an isolated Cursor instance: one launch per scenario, with its own
// profile and extensions folder under the temp folder. The extension is loaded from this working tree in Test mode
// (--extensionDevelopmentPath + --extensionTestsPath), nothing is installed and the user's profile is never touched.
//   node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>] [--visible]
// Cursor: CURSOR_EXE, else the runtime running this script when it is Cursor's, else the Windows default install.
//
// Folders, all under <temp>/tp-live (short paths and always the same ones: Cursor keeps a folder in the real home for
// every workspace path it opens): `s<N>` is a run slot (a `lock` with the pid of the run holding it, so two
// simultaneous invocations don't share folders), `w<M>` a worker of that run (`ud`, `ext`, `repos`, `ws`, wiped before
// each launch), `out/<NN>-<name>` one launch (its result is only believed when it carries the launch id).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { removeTree } = require('../lib/sync');
const { makeTestRepo } = require('./make-test-repo');
const { fakeSshCommand } = require('../test/remote-helpers');

const REPO_ROOT = path.resolve(__dirname, '..');
const LIVE_DIR = path.join(REPO_ROOT, 'test', 'live');
const DEFAULT_TIMEOUT_SEC = 90;
// measured on 16 logical cores (request 48): 265 s with 1 worker, 137-139 s with 2, 102 s with 3, every run 19/19
const DEFAULT_JOBS = 3;
const MAX_SLOTS = 8;
const GITCONFIG_TEXT = '[user]\n\tname = test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n';
const GIT_CONFIG_VARIABLE = /^GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/i;
const USAGE = 'usage: node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>] [--visible]';
const DESKTOP_HELPER = path.join(__dirname, 'win_desktop_run.py');

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const fwd = (p) => p.split(path.sep).join('/');

function findCursor() {
  if (process.env.CURSOR_EXE) {
    return process.env.CURSOR_EXE;
  }
  if (/^(cursor|cursor\.exe)$/i.test(path.basename(process.execPath))) {
    return process.execPath;
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'cursor', 'Cursor.exe');
    if (fs.existsSync(exe)) {
      return exe;
    }
  }
  console.error('live-test: Cursor not found: set CURSOR_EXE to the Cursor executable');
  process.exit(2);
}

// Removes a folder, trying again for a while: the processes of a Cursor that just exited may still hold files.
async function wipe(dir) {
  for (let attempt = 1; ; attempt++) {
    try {
      removeTree(dir);
      return;
    } catch (err) {
      if (attempt >= 20) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

function killTree(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
}

function newestSession(logsDir) {
  try {
    const names = fs
      .readdirSync(logsDir)
      .filter((n) => fs.statSync(path.join(logsDir, n)).isDirectory())
      .sort();
    return names.length ? path.join(logsDir, names[names.length - 1]) : null;
  } catch {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function findPython() {
  if (process.env.PYTHON) {
    const res = spawnSync(process.env.PYTHON, ['--version'], { stdio: 'ignore', windowsHide: true });
    if (res.status === 0) {
      return { command: process.env.PYTHON, args: [] };
    }
    throw new UsageError(`PYTHON is set but failed to run: ${process.env.PYTHON}`);
  }
  for (const candidate of [
    { command: 'python', args: [] },
    { command: 'py', args: ['-3'] },
  ]) {
    const res = spawnSync(candidate.command, [...candidate.args, '--version'], { stdio: 'ignore', windowsHide: true });
    if (res.status === 0) {
      return candidate;
    }
  }
  throw new UsageError('Python 3 not found (needed for the hidden Windows desktop; install Python 3 or pass --visible)');
}

function launchCommand(cursor, { desktop = false, desktopName = '', python = null, platform = process.platform } = {}) {
  if (desktop && platform === 'win32') {
    return {
      command: python.command,
      args: [...python.args, DESKTOP_HELPER, desktopName, cursor.command, ...cursor.args],
      windowsHide: true,
    };
  }
  return { command: cursor.command, args: cursor.args, windowsHide: false };
}

function parseArgs(argv) {
  const names = [];
  let jobs = DEFAULT_JOBS;
  let timeoutSec = 0;
  let visible = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--visible') {
      visible = true;
      continue;
    }
    if (arg !== '--jobs' && arg !== '--timeout') {
      names.push(arg);
      continue;
    }
    const raw = argv[++i];
    if (raw === undefined) {
      throw new UsageError(`${arg} needs a value`);
    }
    if (arg === '--jobs') {
      if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new UsageError(`--jobs needs an integer of 1 or more, got ${raw}`);
      }
      jobs = Number(raw);
    } else {
      const seconds = Number(raw);
      if (!(seconds > 0) || !Number.isFinite(seconds)) {
        throw new UsageError(`--timeout needs a number of seconds above 0, got ${raw}`);
      }
      timeoutSec = seconds;
    }
  }
  return { names, jobs, timeoutSec, visible };
}

// A copy of `base` for git and for Cursor: the test-owned global config, and none of the settings an outer git or
// Cursor passed through the environment (Cursor drops empty values of GIT_CONFIG_VALUE_<n> and fails on them).
function gitEnv(base, globalConfig) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (!GIT_CONFIG_VARIABLE.test(key)) {
      env[key] = value;
    }
  }
  env.GIT_CONFIG_GLOBAL = globalConfig;
  return env;
}

function graceMs(timeoutMs) {
  return Math.min(10000, Math.floor(timeoutMs / 4));
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// A lock holds a pid. Anything else (a run between creating and writing the file) counts as alive for a few seconds.
function lockAlive(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (/^\d+$/.test(text) && Number(text) > 0) {
      return pidAlive(Number(text));
    }
    return Date.now() - fs.statSync(file).mtimeMs < 10000;
  } catch {
    return false;
  }
}

function tryLock(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'wx');
  } catch (err) {
    if (err.code === 'EEXIST') {
      return false;
    }
    throw err;
  }
  try {
    fs.writeSync(fd, String(process.pid));
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

// Takes the first free run slot of `base`: a folder `s<N>` whose `lock` holds the pid of the run using it. The lock of
// a run that is gone is taken over.
function acquireSlot(base) {
  for (let n = 1; n <= MAX_SLOTS; n++) {
    const dir = path.join(base, `s${n}`);
    const lock = path.join(dir, 'lock');
    fs.mkdirSync(dir, { recursive: true });
    let taken = tryLock(lock);
    if (!taken && !lockAlive(lock)) {
      try {
        fs.unlinkSync(lock);
      } catch {
        // already removed by another run
      }
      taken = tryLock(lock);
    }
    if (taken) {
      const release = () => {
        try {
          if (fs.readFileSync(lock, 'utf8').trim() === String(process.pid)) {
            fs.unlinkSync(lock);
          }
        } catch {
          // already gone
        }
      };
      return { name: `s${n}`, dir, release };
    }
  }
  throw new Error(`all ${MAX_SLOTS} run slots of ${base} are in use`);
}

// Writes the test-owned global git config (once: only when it differs) and returns its path.
function writeGitConfig(base) {
  const file = path.join(base, 'gitconfig');
  let current = null;
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    // missing
  }
  if (current !== GITCONFIG_TEXT) {
    const temp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, GITCONFIG_TEXT);
      fs.renameSync(temp, file);
    } catch (err) {
      fs.rmSync(temp, { force: true });
      throw err;
    }
  }
  return file;
}

const seconds1 = (ms) => (ms === null || ms === undefined ? '-' : (ms / 1000).toFixed(1));
const since = (from, to) => (Number.isFinite(from) && Number.isFinite(to) ? to - from : null);

// The timings of one launch from the result's own record and the launcher's clock.
function launchTimings(result, { launchStart, spawnAt, exitAt }) {
  const rec = result.timings;
  if (!rec || !Array.isArray(rec.steps)) {
    return null;
  }
  const steps = rec.steps.map((step, i) => {
    const end = i + 1 < rec.steps.length ? rec.steps[i + 1].at : rec.ended;
    return {
      text: step.text,
      ms: since(step.at, end),
      idleMs: step.idleMs,
      waitMs: step.waitMs,
      gitMs: step.gitMs,
      gitCount: step.gitCount,
    };
  });
  return {
    setupMs: spawnAt - launchStart,
    startMs: steps.length ? since(spawnAt, rec.steps[0].at) : null,
    stepsMs: steps.reduce((sum, step) => sum + (step.ms || 0), 0),
    shutdownMs: since(rec.ended, exitAt),
    totalMs: exitAt - launchStart,
    steps,
  };
}

// Runs one launch of a scenario on a worker's folders and returns its record. `launch` is { index, nn, name, file,
// scenario }, `worker` { dir }, `slot` { name }.
async function runLaunch(launch, { cursor, slot, worker, outRoot, gitconfig, timeoutSec: timeoutOpt, desktop = false, python = null, log }) {
  const launchStart = Date.now();
  const { name, file, scenario } = launch;
  const launchId = `${slot.name}-${launch.nn}-${crypto.randomBytes(4).toString('hex')}`;
  const root = worker.dir;
  const out = path.join(outRoot, `${launch.nn}-${name}`);
  const dirs = { ud: path.join(root, 'ud'), ext: path.join(root, 'ext'), repos: path.join(root, 'repos'), ws: path.join(root, 'ws') };
  for (const dir of Object.values(dirs)) {
    await wipe(dir);
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(path.join(dirs.ud, 'User'), { recursive: true });
  fs.mkdirSync(out, { recursive: true });

  const ctx = {
    root,
    repos: dirs.repos,
    ws: dirs.ws,
    repoRoot: REPO_ROOT,
    makeTestRepo,
    fakeSshCommand,
    url: fwd,
  };
  const s = (await scenario.setup(ctx)) || {};
  fs.writeFileSync(path.join(dirs.ud, 'User', 'settings.json'), JSON.stringify({ ...s.settings }, null, 2));
  if (s.workspaceSettings) {
    fs.mkdirSync(path.join(dirs.ws, '.vscode'), { recursive: true });
    fs.writeFileSync(path.join(dirs.ws, '.vscode', 'settings.json'), JSON.stringify(s.workspaceSettings, null, 2));
  }
  // `folders` ([{ name, settings }]): a multi-root workspace, opened as ws/team.code-workspace
  let openTarget = dirs.ws;
  if (Array.isArray(s.folders) && s.folders.length) {
    for (const folder of s.folders) {
      fs.mkdirSync(path.join(dirs.ws, folder.name, '.vscode'), { recursive: true });
      if (folder.settings) {
        fs.writeFileSync(path.join(dirs.ws, folder.name, '.vscode', 'settings.json'), JSON.stringify(folder.settings, null, 2));
      }
    }
    openTarget = path.join(dirs.ws, 'team.code-workspace');
    fs.writeFileSync(
      openTarget,
      JSON.stringify({ folders: s.folders.map((f) => ({ path: f.name })), settings: s.workspaceFileSettings || {} }, null, 2),
    );
  }
  const dataFile = path.join(out, 'data.json');
  const resultFile = path.join(out, 'result.json');
  fs.writeFileSync(dataFile, JSON.stringify(s.data || {}));

  const args = [
    `--user-data-dir=${dirs.ud}`,
    `--extensions-dir=${dirs.ext}`,
    `--extensionDevelopmentPath=${REPO_ROOT}`,
    `--extensionTestsPath=${path.join(LIVE_DIR, 'runner.js')}`,
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
    '--new-window',
    openTarget,
  ];
  const timeoutSec = timeoutOpt || scenario.timeoutSec || DEFAULT_TIMEOUT_SEC;
  const timeoutMs = timeoutSec * 1000;
  const spawnAt = Date.now();
  const env = {
    ...gitEnv(process.env, gitconfig),
    ...s.env,
    TEAM_PLUGINS_LIVE_SCENARIO: file,
    TEAM_PLUGINS_LIVE_RESULT: resultFile,
    TEAM_PLUGINS_LIVE_DATA: dataFile,
    TEAM_PLUGINS_LIVE_LAUNCH: launchId,
    TEAM_PLUGINS_LIVE_DEADLINE: String(spawnAt + timeoutMs - graceMs(timeoutMs)),
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const desktopName = `tp-live-${slot.name}-${worker.name}`;
  const launchCmd = launchCommand(cursor, { desktop, desktopName, python });
  const cursorLog = path.join(out, 'cursor.log');
  const logFd = fs.openSync(cursorLog, 'w');
  const child = spawn(launchCmd.command, [...launchCmd.args, ...args], {
    env,
    stdio: ['ignore', logFd, logFd],
    // when launching Cursor directly (--visible), true hides the window but it still takes the foreground (keys typed
    // elsewhere would go to it), and a minimized start is ignored: Cursor activates its own window (request 48 probes,
    // Cursor 3.33.23)
    windowsHide: launchCmd.windowsHide,
    detached: process.platform !== 'win32',
  });
  let killed = false;
  let spawnError = null;
  const exited = new Promise((resolve) => {
    child.on('error', (err) => {
      spawnError = err;
      resolve(null);
    });
    child.on('exit', (code) => resolve(code));
  });
  const timer = setTimeout(() => {
    killed = true;
    if (child.pid) {
      killTree(child.pid);
    }
  }, timeoutMs);
  const code = await exited;
  const exitAt = Date.now();
  clearTimeout(timer);
  fs.closeSync(logFd);

  const result = readJson(resultFile);
  const validResult = result && typeof result === 'object' && typeof result.ok === 'boolean';
  let failure = null;
  if (spawnError) {
    failure = `cannot start Cursor: ${spawnError.message}`;
  } else if (!result) {
    failure = killed ? `timed out after ${timeoutSec} s` : `no result (Cursor exited with code ${code}; see ${cursorLog})`;
  } else if (!validResult) {
    failure = 'invalid result (not a runner result)';
  } else if (result.launch !== launchId) {
    failure = 'invalid result (written by another launch)';
  } else if (!result.ok || killed) {
    const parts = [];
    if (result.error) {
      parts.push(String(result.error).split('\n')[0]);
    }
    const steps = result.steps || [];
    if (steps.length) {
      parts.push(`last step: ${steps[steps.length - 1]}`);
    }
    if (killed) {
      parts.push(`timed out after ${timeoutSec} s`);
    }
    failure = parts.join('; ') || 'failed';
  }
  const timings = validResult && result.launch === launchId ? launchTimings(result, { launchStart, spawnAt, exitAt }) : null;
  const totalSeconds = (exitAt - launchStart) / 1000;
  const record = {
    index: launch.index,
    name,
    launch: launchId,
    ok: !failure,
    failure,
    seconds: Number(totalSeconds.toFixed(1)),
    out,
    timings,
  };
  if (failure) {
    const session = newestSession(path.join(dirs.ud, 'logs'));
    if (session) {
      try {
        fs.cpSync(session, path.join(out, 'logs'), { recursive: true });
      } catch (err) {
        console.error(`live-test: cannot copy the logs: ${err.message}`);
      }
    }
    log(`FAIL ${name} (${totalSeconds.toFixed(1)} s): ${failure}`);
    log(`  details: ${out}`);
  } else if (timings) {
    log(
      `PASS ${name} (${totalSeconds.toFixed(1)} s: setup ${seconds1(timings.setupMs)}, start ${seconds1(timings.startMs)}, ` +
        `steps ${seconds1(timings.stepsMs)}, shutdown ${seconds1(timings.shutdownMs)})`,
    );
  } else {
    log(`PASS ${name} (${totalSeconds.toFixed(1)} s)`);
  }
  return record;
}

function scenarioNames(liveDir) {
  return fs
    .readdirSync(liveDir)
    .filter((n) => n.endsWith('.live.js'))
    .map((n) => n.slice(0, -'.live.js'.length))
    .sort();
}

function readDurations(file) {
  const data = readJson(file);
  const durations = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        durations[key] = value;
      }
    }
  }
  return durations;
}

function writeDurations(file, durations, results) {
  for (const r of results) {
    if (r && r.ok) {
      durations[r.name] = r.seconds;
    }
  }
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(durations, null, 2));
    fs.renameSync(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    console.error(`live-test: cannot save ${file}: ${err.message}`);
  }
}

// Runs the scenarios `names` (all when empty) on up to `jobs` workers and returns { passed, total, results, order,
// wallSeconds, slot }: `results` in the requested order (one per launch, a name given twice is launched twice), `order`
// the 1-based positions in the order the launches started. cursor: { command, args }.
async function runAll({
  names = [],
  jobs = DEFAULT_JOBS,
  timeoutSec = 0,
  desktop = false,
  python = null,
  cursor,
  liveDir = LIVE_DIR,
  tmp = os.tmpdir(),
  log = console.log,
} = {}) {
  const all = scenarioNames(liveDir);
  const chosen = names.length ? names : all;
  for (const n of chosen) {
    if (!all.includes(n)) {
      throw new UsageError(`no scenario ${n} (have: ${all.join(', ')})`);
    }
  }
  const tmpRoot = path.resolve(tmp);
  const base = path.resolve(tmpRoot, 'tp-live');
  const rel = path.relative(tmpRoot, base);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${base} is not inside ${tmpRoot}`);
  }
  const startedAt = Date.now();
  fs.mkdirSync(base, { recursive: true });
  const gitconfig = writeGitConfig(base);
  // the fixtures of `setup` are built in this process: with the same git settings as Cursor's
  for (const key of Object.keys(process.env)) {
    if (GIT_CONFIG_VARIABLE.test(key)) {
      delete process.env[key];
    }
  }
  process.env.GIT_CONFIG_GLOBAL = gitconfig;

  const slot = acquireSlot(base);
  try {
    for (const old of ['ud', 'ext', 'repos', 'ws', 'out']) {
      const dir = path.join(base, old);
      if (fs.existsSync(dir)) {
        await wipe(dir);
      }
    }
    const outRoot = path.join(slot.dir, 'out');
    await wipe(outRoot);
    fs.mkdirSync(outRoot, { recursive: true });

    const launches = chosen.map((name, i) => {
      const file = path.join(liveDir, `${name}.live.js`);
      return { index: i + 1, nn: String(i + 1).padStart(2, '0'), name, file, scenario: require(file) };
    });
    const durationsFile = path.join(base, 'durations.json');
    const durations = readDurations(durationsFile);
    const workers = Math.min(jobs, launches.length);
    const queue = [...launches];
    if (workers > 1) {
      const expected = (l) => (l.name in durations ? durations[l.name] : l.scenario.timeoutSec || DEFAULT_TIMEOUT_SEC);
      queue.sort((a, b) => expected(b) - expected(a) || a.index - b.index);
    }

    const results = new Array(launches.length).fill(null);
    const order = [];
    let failed = null;
    const work = async (m) => {
      const worker = { name: `w${m}`, dir: path.join(slot.dir, `w${m}`) };
      while (!failed) {
        const launch = queue.shift();
        if (!launch) {
          return;
        }
        order.push(launch.index);
        try {
          results[launch.index - 1] = await runLaunch(launch, { cursor, slot, worker, outRoot, gitconfig, timeoutSec, desktop, python, log });
        } catch (err) {
          // an unexpected error ends the run, once the launches in progress are over
          failed = failed || err;
        }
      }
    };
    await Promise.all(Array.from({ length: workers }, (_, i) => work(i + 1)));
    if (failed) {
      throw failed;
    }

    const wallSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(1));
    const passed = results.filter((r) => r.ok).length;
    fs.writeFileSync(
      path.join(outRoot, 'summary.json'),
      JSON.stringify({ started: new Date(startedAt).toISOString(), wallSeconds, workers, timeoutSec: timeoutSec || null, results }, null, 2),
    );
    writeDurations(durationsFile, durations, results);

    const steps = [];
    for (const r of results) {
      for (const step of (r.timings && r.timings.steps) || []) {
        if (typeof step.ms === 'number') {
          steps.push({ name: r.name, ...step });
        }
      }
    }
    steps.sort((a, b) => b.ms - a.ms);
    if (steps.length) {
      log('Slowest steps:');
      for (const s of steps.slice(0, 5)) {
        log(`  ${seconds1(s.ms)} s  ${s.name}: ${s.text} (idle ${seconds1(s.idleMs)}, wait ${seconds1(s.waitMs)}, git ${seconds1(s.gitMs)})`);
      }
    }
    log(`${passed}/${launches.length} scenarios passed in ${wallSeconds.toFixed(1)} s (${workers} worker${workers === 1 ? '' : 's'})`);
    return { passed, total: launches.length, results, order, wallSeconds, slot: { name: slot.name, dir: slot.dir } };
  } finally {
    slot.release();
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`live-test: ${err.message}`);
      console.error(USAGE);
      process.exit(2);
    }
    throw err;
  }
  const cursor = { command: findCursor(), args: [] };
  const desktop = process.platform === 'win32' && !args.visible;
  let python = null;
  let summary;
  try {
    if (desktop) {
      python = findPython();
    }
    summary = await runAll({ ...args, desktop, python, cursor });
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`live-test: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
  process.exit(summary.passed === summary.total ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`live-test: ${err.stack || err}`);
    process.exit(2);
  });
}

module.exports = { parseArgs, gitEnv, acquireSlot, graceMs, findPython, launchCommand, runAll, DEFAULT_JOBS };
