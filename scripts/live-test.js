'use strict';

// Runs the live scenarios (test/live/*.live.js) in isolated Cursor instances, with their own profile and extensions
// folder under the temp folder. The extension is loaded from this working tree in Test mode (--extensionDevelopmentPath
// + --extensionTestsPath), nothing is installed and the user's profile is never touched.
//   node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>] [--visible]
// Cursor: CURSOR_EXE, else the runtime running this script when it is Cursor's, else the default install (Windows, macOS).
// Its windows stay out of sight: on a hidden desktop on Windows (win_desktop_run.py), in a background-only copy of the
// app on macOS (mac-background-app.js). --visible turns both off.
//
// A worker keeps its Cursor (a launch) and runs scenarios one after another: after a passing scenario the runner shuts
// the extension down, asks for the next scenario through files in the worker's `ch` folder (ask-<n>.json, answered by
// answer-<n>.json) and starts the extension again in the same extension host (restarting the host or the window ends
// the run). The launcher answers with the first scenario of the queue that may join: one that declares `launch: 'own'`
// (alone in its launch) or `launch: 'first'` (only the first of a launch) never does. A failed or timed out scenario
// ends its launch; the queue goes on in a new one.
//
// Folders, all under <temp>/tp-live (short paths and always the same ones: Cursor keeps a folder in the real home for
// every workspace path it opens): `s<N>` is a run slot (a `lock` with the pid of the run holding it, so two
// simultaneous invocations don't share folders), `w<M>` a worker of that run (`ud`, `ext`, `repos/<NN>` per scenario,
// `ws`, `ch`; all wiped before each launch), `out/<NN>-<name>` one scenario run (its result is only believed when it
// carries the run's token).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { removeTree } = require('../lib/fsUtil');
const { appOf, backgroundCopy, findMacCursor } = require('./mac-background-app');
const { makeTestRepo } = require('./make-test-repo');
const { fakeSshCommand } = require('../test/remote-helpers');
const PACKAGE = require('../package.json');

const REPO_ROOT = path.resolve(__dirname, '..');
const LIVE_DIR = path.join(REPO_ROOT, 'test', 'live');
const DEFAULT_TIMEOUT_SEC = 90;
// shared launches on 16 logical cores, Cursor 3.33.34 (request 52), every run 21/21: 84.0-84.9 s with 3 workers,
// 70.1-71.1 s with 4, 62.7 s with 5 (one launch per scenario before: 118.0-121.3 s with 3, 100.0 s with 4)
const DEFAULT_JOBS = 5;
const MAX_SLOTS = 8;
const POLL_MS = 100;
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
  if (process.platform === 'darwin') {
    const exe = findMacCursor();
    if (exe) {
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

function writeAtomic(file, text) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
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

// The key of `env` that names the variable `key`: the same key, or on Windows (where names ignore case) the same name in
// another case (`Path` for `PATH`); undefined when there is none.
function sameEnvKey(env, key, platform = process.platform) {
  if (Object.hasOwn(env, key)) {
    return key;
  }
  return platform === 'win32' ? Object.keys(env).find((k) => k.toUpperCase() === key.toUpperCase()) : undefined;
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
// A step's idle time with its calls when there were several: `2.0 = 0.4 + 1.2 + 0.4`.
const idleText = (step) =>
  step.idleCalls && step.idleCalls.length > 1
    ? `${seconds1(step.idleMs)} = ${step.idleCalls.map(seconds1).join(' + ')}`
    : seconds1(step.idleMs);
const since = (from, to) => (Number.isFinite(from) && Number.isFinite(to) ? to - from : null);

// The timings of one scenario run from the result's own record and the launcher's clock. `setupStart` is when its setup
// began (the launch's start, or the runner's ask), `startAt` when Cursor was spawned or the answer was written,
// `endAt` the next ask or Cursor's exit.
function runTimings(result, { setupStart, startAt, endAt, position }) {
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
      idleCount: Array.isArray(step.idleCalls) ? step.idleCalls.length : 0,
      idleCalls: Array.isArray(step.idleCalls) ? step.idleCalls : [],
      waitMs: step.waitMs,
      gitMs: step.gitMs,
      gitCount: step.gitCount,
    };
  });
  const toFirstStep = steps.length ? since(startAt, rec.steps[0].at) : null;
  return {
    setupMs: startAt - setupStart,
    startMs: position === 1 ? toFirstStep : null,
    restartMs: position > 1 ? toFirstStep : null,
    stepsMs: steps.reduce((sum, step) => sum + (step.ms || 0), 0),
    shutdownMs: since(rec.ended, endAt),
    totalMs: endAt - setupStart,
    steps,
  };
}

// Builds the fixtures of one scenario run (its `setup`, the workspace settings and folders, data.json) and returns the
// run: { item, token, out, dataFile, resultFile, openTarget, s, env, timeoutSec, setupStart, position }. `item` is
// { index, nn, name, file, scenario }.
async function setupRun(item, { slot, worker, dirs, outRoot, position, setupStart, timeoutOpt }) {
  const { name, scenario } = item;
  const out = path.join(outRoot, `${item.nn}-${name}`);
  fs.mkdirSync(out, { recursive: true });
  const repos = path.join(dirs.repos, item.nn);
  fs.mkdirSync(repos, { recursive: true });
  if (position > 1) {
    // the folder itself stays: Cursor has it open
    for (const entry of fs.readdirSync(dirs.ws)) {
      await wipe(path.join(dirs.ws, entry));
    }
  }
  const ctx = {
    root: worker.dir,
    repos,
    ws: dirs.ws,
    repoRoot: REPO_ROOT,
    makeTestRepo,
    fakeSshCommand,
    url: fwd,
  };
  const s = (await scenario.setup(ctx)) || {};
  const hasFolders = Array.isArray(s.folders) && s.folders.length > 0;
  if (hasFolders && scenario.launch !== 'own') {
    throw new Error(`scenario ${name}: setup returned folders, so it must declare launch: 'own'`);
  }
  if (s.workspaceSettings) {
    fs.mkdirSync(path.join(dirs.ws, '.vscode'), { recursive: true });
    fs.writeFileSync(path.join(dirs.ws, '.vscode', 'settings.json'), JSON.stringify(s.workspaceSettings, null, 2));
  }
  // `folders` ([{ name, settings }]): a multi-root workspace, opened as ws/team.code-workspace
  let openTarget = dirs.ws;
  if (hasFolders) {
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
  fs.writeFileSync(dataFile, JSON.stringify(s.data || {}));
  return {
    item,
    token: `${slot.name}-${item.nn}-${crypto.randomBytes(4).toString('hex')}`,
    out,
    dataFile,
    resultFile: path.join(out, 'result.json'),
    openTarget,
    s,
    env: s.env || {},
    timeoutSec: timeoutOpt || scenario.timeoutSec || DEFAULT_TIMEOUT_SEC,
    setupStart,
    position,
  };
}

// Polls for a file; `cancel()` stops it.
function waitForFile(file) {
  let timer = null;
  let cancelled = false;
  const promise = new Promise((resolve) => {
    const check = () => {
      if (cancelled) {
        return;
      }
      if (fs.existsSync(file)) {
        resolve();
      } else {
        timer = setTimeout(check, POLL_MS);
      }
    };
    check();
  });
  return {
    promise,
    cancel: () => {
      cancelled = true;
      clearTimeout(timer);
    },
  };
}

// Runs one launch: one Cursor process on a worker's folders, starting with `first` and going on with the scenarios
// `join()` hands out as the runner asks for them. `onRecord(record)` gets the record of each scenario run. `first` is
// { index, nn, name, file, scenario }, `worker` { name, dir }, `slot` { name }.
async function runLaunch(first, { launchId, cursor, slot, worker, join, onRecord, outRoot, gitconfig, timeoutSec: timeoutOpt, desktop = false, python = null, log }) {
  const launchStart = Date.now();
  const root = worker.dir;
  const dirs = { ud: path.join(root, 'ud'), ext: path.join(root, 'ext'), repos: path.join(root, 'repos'), ws: path.join(root, 'ws'), ch: path.join(root, 'ch') };
  for (const dir of Object.values(dirs)) {
    await wipe(dir);
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(path.join(dirs.ud, 'User'), { recursive: true });
  // what the extension host's environment goes back to between two scenarios
  const base = gitEnv(process.env, gitconfig);
  delete base.ELECTRON_RUN_AS_NODE;
  const setupOptions = { slot, worker, dirs, outRoot, timeoutOpt };

  let current = await setupRun(first, { ...setupOptions, position: 1, setupStart: launchStart });
  // on macOS the test copy of Cursor would update the installed app
  const settings = { 'update.mode': 'none', ...current.s.settings };
  fs.writeFileSync(path.join(dirs.ud, 'User', 'settings.json'), JSON.stringify(settings, null, 2));

  const args = [
    `--user-data-dir=${dirs.ud}`,
    `--extensions-dir=${dirs.ext}`,
    `--extensionDevelopmentPath=${REPO_ROOT}`,
    `--extensionTestsPath=${path.join(LIVE_DIR, 'runner.js')}`,
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
    '--new-window',
    current.openTarget,
  ];
  const timeoutMsOf = (run) => run.timeoutSec * 1000;
  const spawnAt = Date.now();
  const env = {
    ...base,
    ...current.env,
    TEAM_PLUGINS_LIVE_SCENARIO: first.file,
    TEAM_PLUGINS_LIVE_RESULT: current.resultFile,
    TEAM_PLUGINS_LIVE_DATA: current.dataFile,
    TEAM_PLUGINS_LIVE_RUN: current.token,
    TEAM_PLUGINS_LIVE_CHANNEL: dirs.ch,
    TEAM_PLUGINS_LIVE_DEADLINE: String(spawnAt + timeoutMsOf(current) - graceMs(timeoutMsOf(current))),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  current.startAt = spawnAt;

  const desktopName = `tp-live-${slot.name}-${worker.name}`;
  const launchCmd = launchCommand(cursor, { desktop, desktopName, python });
  const cursorLog = path.join(current.out, 'cursor.log');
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
  let exitedAlready = false;
  const exited = new Promise((resolve) => {
    child.on('error', (err) => {
      spawnError = err;
      exitedAlready = true;
      resolve(null);
    });
    child.on('exit', (code) => {
      exitedAlready = true;
      resolve(code);
    });
  });
  let timer = null;
  const arm = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      killed = true;
      if (child.pid) {
        killTree(child.pid);
      }
    }, ms);
  };
  arm(timeoutMsOf(current));

  // Classifies and records the run `run` that ended at `endAt`: at the runner's next ask (`code` undefined) or at
  // Cursor's exit.
  const finish = (run, endAt, code) => {
    const { name } = run.item;
    const result = readJson(run.resultFile);
    const validResult = result && typeof result === 'object' && typeof result.ok === 'boolean';
    let failure = null;
    if (spawnError) {
      failure = `cannot start Cursor: ${spawnError.message}`;
    } else if (!result) {
      if (killed) {
        failure = `timed out after ${run.timeoutSec} s`;
      } else if (code === undefined) {
        failure = `no result (the runner went on without writing one; see ${cursorLog})`;
      } else {
        failure = `no result (Cursor exited with code ${code}; see ${cursorLog})`;
      }
    } else if (!validResult) {
      failure = 'invalid result (not a runner result)';
    } else if (result.run !== run.token) {
      failure = 'invalid result (written by another run)';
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
        parts.push(`timed out after ${run.timeoutSec} s`);
      }
      failure = parts.join('; ') || 'failed';
    } else if (result.shutdownError) {
      failure = `instance shutdown failed: ${String(result.shutdownError).split('\n')[0]}`;
    }
    const timings =
      validResult && result.run === run.token
        ? runTimings(result, { setupStart: run.setupStart, startAt: run.startAt, endAt, position: run.position })
        : null;
    const totalSeconds = (endAt - run.setupStart) / 1000;
    const record = {
      index: run.item.index,
      name,
      run: run.token,
      launch: launchId,
      position: run.position,
      ok: !failure,
      failure,
      seconds: Number(totalSeconds.toFixed(1)),
      out: run.out,
      cursorLog,
      timings,
    };
    if (failure) {
      const session = newestSession(path.join(dirs.ud, 'logs'));
      if (session) {
        try {
          fs.cpSync(session, path.join(run.out, 'logs'), { recursive: true });
        } catch (err) {
          console.error(`live-test: cannot copy the logs: ${err.message}`);
        }
      }
      log(`FAIL ${name} (${totalSeconds.toFixed(1)} s): ${failure}`);
      log(`  details: ${run.out}`);
    } else if (timings) {
      const startText = run.position === 1 ? `start ${seconds1(timings.startMs)}` : `restart ${seconds1(timings.restartMs)}`;
      log(
        `PASS ${name} (${totalSeconds.toFixed(1)} s: setup ${seconds1(timings.setupMs)}, ${startText}, ` +
          `steps ${seconds1(timings.stepsMs)}, shutdown ${seconds1(timings.shutdownMs)})`,
      );
    } else {
      log(`PASS ${name} (${totalSeconds.toFixed(1)} s)`);
    }
    onRecord(record);
    return record;
  };

  const answerFile = (n) => path.join(dirs.ch, `answer-${n}.json`);
  // a Cursor that does not exit after a final answer is killed after as long as its first scenario was allowed
  const guardMs = timeoutMsOf(current);
  let n = 1;
  let position = 1;
  // the environment the runner has set in the extension host for the scenario running now
  let currentEnv = current.env;
  // the setup of the scenario running now, whose setting keys the runner clears before the next one
  let currentSetup = current.s;
  try {
    for (;;) {
      const ask = waitForFile(path.join(dirs.ch, `ask-${n}.json`));
      const event = await Promise.race([exited.then(() => 'exit'), ask.promise.then(() => 'ask')]);
      ask.cancel();
      if (event === 'exit') {
        break;
      }
      clearTimeout(timer);
      const askAt = Date.now();
      const record = current ? finish(current, askAt) : null;
      current = null;
      const joiner = !record || record.failure || first.scenario.launch === 'own' ? null : join();
      if (!joiner) {
        writeAtomic(answerFile(n), JSON.stringify({ done: true }));
        n++;
        arm(guardMs);
        continue;
      }
      let next;
      try {
        position++;
        next = await setupRun(joiner, { ...setupOptions, position, setupStart: askAt });
      } catch (err) {
        writeAtomic(answerFile(n), JSON.stringify({ done: true }));
        arm(guardMs);
        await exited;
        throw err;
      }
      // the environment of the scenario that just ended goes back to what Cursor was started with
      const restore = {};
      for (const key of Object.keys(currentEnv)) {
        const baseKey = sameEnvKey(base, key);
        restore[key] = baseKey === undefined ? null : base[baseKey];
      }
      const armAt = Date.now();
      next.startAt = armAt;
      const timeoutMs = timeoutMsOf(next);
      writeAtomic(
        answerFile(n),
        JSON.stringify({
          done: false,
          scenario: joiner.file,
          result: next.resultFile,
          data: next.dataFile,
          run: next.token,
          deadline: armAt + timeoutMs - graceMs(timeoutMs),
          storage: path.join(dirs.ud, 'User', 'globalStorage', `${PACKAGE.publisher}.${PACKAGE.name}-${joiner.nn}`),
          settings: next.s.settings || {},
          workspaceSettings: next.s.workspaceSettings || {},
          previousSettings: Object.keys(currentSetup.settings || {}),
          previousWorkspaceSettings: Object.keys(currentSetup.workspaceSettings || {}),
          restore,
          env: next.env,
        }),
      );
      arm(timeoutMs);
      current = next;
      currentEnv = next.env;
      currentSetup = next.s;
      n++;
    }
    const code = await exited;
    clearTimeout(timer);
    if (current) {
      finish(current, Date.now(), code);
    }
  } finally {
    clearTimeout(timer);
    if (!exitedAlready && child.pid) {
      killTree(child.pid);
    }
    fs.closeSync(logFd);
  }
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
// wallSeconds, slot, launches }: `results` in the requested order (one per scenario run, a name given twice is run
// twice), `order` the 1-based positions in the order the scenarios started, `launches` the number of Cursor launches.
// cursor: { command, args }. background: launch a background-only copy of its app, made for this run (macOS).
async function runAll({
  names = [],
  jobs = DEFAULT_JOBS,
  timeoutSec = 0,
  desktop = false,
  python = null,
  background = false,
  cursor: givenCursor,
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
  // the real path: macOS's temp folder is a link (/var -> /private/var) and Cursor logs where it leads
  const tmpRoot = fs.realpathSync(tmp);
  const base = path.resolve(tmpRoot, 'tp-live');
  const rel = path.relative(tmpRoot, base);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${base} is not inside ${tmpRoot}`);
  }
  const items = chosen.map((name, i) => {
    const file = path.join(liveDir, `${name}.live.js`);
    const scenario = require(file);
    if (scenario.launch !== undefined && scenario.launch !== 'first' && scenario.launch !== 'own') {
      throw new UsageError(`scenario ${name}: launch must be 'first' or 'own', got ${JSON.stringify(scenario.launch)}`);
    }
    return { index: i + 1, nn: String(i + 1).padStart(2, '0'), name, file, scenario };
  });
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
  const appDir = path.join(slot.dir, 'app');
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
    await wipe(appDir);
    // made for each run: never older than the installed Cursor
    const cursor = background ? backgroundCopy(givenCursor.command, appDir) : givenCursor;

    const durationsFile = path.join(base, 'durations.json');
    const durations = readDurations(durationsFile);
    const workers = Math.min(jobs, items.length);
    let queue = [...items];
    if (workers > 1) {
      const expected = (l) => (l.name in durations ? durations[l.name] : l.scenario.timeoutSec || DEFAULT_TIMEOUT_SEC);
      queue.sort((a, b) => expected(b) - expected(a) || a.index - b.index);
    }
    // the scenarios that must start a launch go first (any --jobs)
    queue = [...queue.filter((l) => l.scenario.launch === 'first'), ...queue.filter((l) => l.scenario.launch !== 'first')];

    const results = new Array(items.length).fill(null);
    const order = [];
    let failed = null;
    let launches = 0;
    // the next scenario that can join a launch, taken out of the queue; none once an unexpected error ended the run
    const join = () => {
      if (failed) {
        return null;
      }
      const at = queue.findIndex((l) => l.scenario.launch === undefined);
      if (at < 0) {
        return null;
      }
      const [item] = queue.splice(at, 1);
      order.push(item.index);
      return item;
    };
    const work = async (m) => {
      const worker = { name: `w${m}`, dir: path.join(slot.dir, `w${m}`) };
      let k = 0;
      while (!failed) {
        const item = queue.shift();
        if (!item) {
          return;
        }
        order.push(item.index);
        launches++;
        k++;
        try {
          await runLaunch(item, {
            launchId: `${slot.name}-${worker.name}-${k}`,
            cursor,
            slot,
            worker,
            join,
            onRecord: (record) => {
              results[record.index - 1] = record;
            },
            outRoot,
            gitconfig,
            timeoutSec,
            desktop,
            python,
            log,
          });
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
      JSON.stringify({ started: new Date(startedAt).toISOString(), wallSeconds, workers, launches, timeoutSec: timeoutSec || null, results }, null, 2),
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
        log(`  ${seconds1(s.ms)} s  ${s.name}: ${s.text} (idle ${idleText(s)}, wait ${seconds1(s.waitMs)}, git ${seconds1(s.gitMs)})`);
      }
    }
    log(
      `${passed}/${items.length} scenarios passed in ${wallSeconds.toFixed(1)} s ` +
        `(${workers} worker${workers === 1 ? '' : 's'}, ${launches} launch${launches === 1 ? '' : 'es'})`,
    );
    return { passed, total: items.length, results, order, wallSeconds, slot: { name: slot.name, dir: slot.dir }, launches };
  } finally {
    try {
      removeTree(appDir);
    } catch {
      // still in use: the next run in this slot removes it
    }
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
  const background = process.platform === 'darwin' && !args.visible && appOf(cursor.command) !== null;
  let python = null;
  let summary;
  try {
    if (desktop) {
      python = findPython();
    }
    summary = await runAll({ ...args, desktop, python, background, cursor });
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

module.exports = { parseArgs, gitEnv, sameEnvKey, acquireSlot, graceMs, findPython, launchCommand, runAll, DEFAULT_JOBS };
