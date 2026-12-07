'use strict';

// scripts/live-test.js against a fake Cursor (test/fixtures/live-fake): launch identity, timeouts, timings, the git
// environment, run slots and workers. No real Cursor is started.

const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseArgs, gitEnv, acquireSlot, graceMs, findPython, launchCommand, runAll, DEFAULT_JOBS } = require('../scripts/live-test');
const { tmpDir, rmDir } = require('./helpers');

const FAKE = path.join(__dirname, 'fixtures', 'live-fake');
const CURSOR = { command: process.execPath, args: [path.join(FAKE, 'cursor.js')] };
const LIVE_DIR = path.join(FAKE, 'scenarios');

// runAll changes this process's git environment
const ENV_KEYS = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_GLOBAL'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

// A temp folder removed after the test, and the options of runAll for the fake Cursor.
function setup(t) {
  const tmp = tmpDir();
  t.after(() => rmDir(tmp));
  const lines = [];
  const options = { cursor: CURSOR, liveDir: LIVE_DIR, tmp, log: (line) => lines.push(line) };
  return { tmp, lines, options, base: path.join(tmp, 'tp-live') };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('parseArgs reads scenario names, --jobs, --timeout and --visible', () => {
  assert.deepEqual(parseArgs(['a', '--jobs', '3', '--timeout', '30', 'b']), { names: ['a', 'b'], jobs: 3, timeoutSec: 30, visible: false });
  assert.deepEqual(parseArgs([]), { names: [], jobs: DEFAULT_JOBS, timeoutSec: 0, visible: false });
  assert.deepEqual(parseArgs(['--visible', 'a']), { names: ['a'], jobs: DEFAULT_JOBS, timeoutSec: 0, visible: true });
  assert.deepEqual(parseArgs(['a', '--visible', '--jobs', '1']), { names: ['a'], jobs: 1, timeoutSec: 0, visible: true });
  for (const argv of [['--jobs', '0'], ['--jobs', 'x'], ['--jobs', '1.5'], ['--jobs']]) {
    assert.throws(() => parseArgs(argv), /--jobs/, argv.join(' '));
  }
  for (const argv of [['--timeout', '0'], ['--timeout', 'x'], ['--timeout']]) {
    assert.throws(() => parseArgs(argv), /--timeout/, argv.join(' '));
  }
});

test('launchCommand wraps Cursor with win_desktop_run.py only on Windows when desktop is true', () => {
  const helper = path.resolve(__dirname, '..', 'scripts', 'win_desktop_run.py');
  assert.deepEqual(launchCommand(CURSOR, { desktop: false, desktopName: 'tp-live-s1-w1', platform: 'win32' }), {
    command: CURSOR.command,
    args: CURSOR.args,
    windowsHide: false,
  });
  assert.deepEqual(launchCommand(CURSOR, { desktop: false, desktopName: 'tp-live-s1-w1', platform: 'linux' }), {
    command: CURSOR.command,
    args: CURSOR.args,
    windowsHide: false,
  });
  assert.deepEqual(launchCommand(CURSOR, { desktop: true, desktopName: 'tp-live-s1-w1', python: { command: 'python', args: [] }, platform: 'linux' }), {
    command: CURSOR.command,
    args: CURSOR.args,
    windowsHide: false,
  });
  assert.deepEqual(launchCommand(CURSOR, { desktop: true, desktopName: 'tp-live-s1-w1', python: { command: 'py', args: ['-3'] }, platform: 'win32' }), {
    command: 'py',
    args: ['-3', helper, 'tp-live-s1-w1', CURSOR.command, ...CURSOR.args],
    windowsHide: true,
  });
});

test('gitEnv drops the inherited git config variables and sets the global config', () => {
  const base = {
    PATH: 'p',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'a.b',
    GIT_CONFIG_VALUE_0: '',
    git_config_parameters: "'x.y'",
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_SSH_COMMAND: 's',
  };
  const copy = { ...base };
  assert.deepEqual(gitEnv(base, 'g'), { PATH: 'p', GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: 's', GIT_CONFIG_GLOBAL: 'g' });
  assert.deepEqual(base, copy);
});

test('graceMs is a quarter of the timeout, at most 10 s', () => {
  assert.equal(graceMs(90000), 10000);
  assert.equal(graceMs(1000), 250);
});

test('a duplicate name cannot pass on the result of its first launch', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['flaky', 'flaky'], jobs: 1 });
  assert.equal(run.passed, 1);
  assert.equal(run.total, 2);
  assert.equal(run.results[0].ok, true);
  assert.equal(run.results[1].ok, false);
  assert.match(run.results[1].failure, /^no result \(Cursor exited with code 0/);
  assert.ok(run.results[0].out.endsWith('01-flaky'), run.results[0].out);
  assert.ok(run.results[1].out.endsWith('02-flaky'), run.results[1].out);
  assert.notEqual(run.results[0].launch, run.results[1].launch);
});

test('a result written by another launch is invalid', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['stale'], jobs: 1 });
  assert.equal(run.results[0].ok, false);
  assert.equal(run.results[0].failure, 'invalid result (written by another launch)');
});

test('Cursor exiting without a result fails with its exit code', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['crash'], jobs: 1 });
  assert.match(run.results[0].failure, /^no result \(Cursor exited with code 3/);
});

test('a hanging Cursor is killed at the timeout', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['hang', 'hang-after-pass'], jobs: 2 });
  assert.equal(run.results[0].failure, 'timed out after 1 s');
  assert.equal(run.results[1].ok, false);
  assert.ok(run.results[1].failure.endsWith('timed out after 1 s'), run.results[1].failure);
});

test('--timeout wins over the scenario timeoutSec', async (t) => {
  const { options } = setup(t);
  const started = Date.now();
  const run = await runAll({ ...options, names: ['slow-hang'], jobs: 1, timeoutSec: 1 });
  assert.equal(run.results[0].failure, 'timed out after 1 s');
  assert.ok(Date.now() - started < 30000);
});

test('a failure names the last step, keeps the logs and prints the details folder', async (t) => {
  const { options, lines } = setup(t);
  const run = await runAll({ ...options, names: ['fail'], jobs: 1 });
  const [result] = run.results;
  assert.equal(result.failure, 'Error: boom; last step: one');
  assert.equal(fs.readFileSync(path.join(result.out, 'logs', 'marker.txt'), 'utf8'), result.launch);
  assert.ok(
    lines.some((l) => l.startsWith('FAIL fail (')),
    lines.join('\n'),
  );
  assert.ok(lines.includes(`  details: ${result.out}`), lines.join('\n'));
});

test('timings: the line, the slowest steps, summary.json and durations.json', async (t) => {
  const { options, lines, base } = setup(t);
  const run = await runAll({ ...options, names: ['pass'], jobs: 1 });
  const { timings } = run.results[0];
  assert.ok(timings.setupMs >= 0 && timings.startMs >= 0 && timings.shutdownMs >= 0, JSON.stringify(timings));
  assert.deepEqual(
    timings.steps.map((s) => s.text),
    ['one', 'two'],
  );
  for (const step of timings.steps) {
    assert.ok(step.ms >= 0, JSON.stringify(step));
    assert.equal(step.idleMs, 5);
  }
  assert.ok(
    lines.some((l) => /^PASS pass \(\d+\.\d s: setup /.test(l)),
    lines.join('\n'),
  );
  assert.ok(lines.includes('Slowest steps:'), lines.join('\n'));
  assert.ok(
    lines.some((l) => l.startsWith('1/1 scenarios passed in ')),
    lines.join('\n'),
  );
  const summary = readJson(path.join(run.slot.dir, 'out', 'summary.json'));
  assert.deepEqual(
    summary.results.map((r) => r.name),
    ['pass'],
  );
  assert.equal(summary.workers, 1);
  assert.equal(typeof readJson(path.join(base, 'durations.json')).pass, 'number');
});

test('git settings of the caller do not reach setup or Cursor', async (t) => {
  const { options, base } = setup(t);
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'core.x';
  process.env.GIT_CONFIG_VALUE_0 = '';
  const before = Date.now();
  const run = await runAll({ ...options, names: ['env'], jobs: 1 });
  const after = Date.now();
  assert.equal(run.passed, 1);
  const result = readJson(path.join(run.results[0].out, 'result.json'));
  const gitconfig = path.join(base, 'gitconfig');
  assert.equal(result.data.setupGitConfigCount, null);
  assert.equal(result.data.setupGitConfigGlobal, gitconfig);
  assert.equal(result.env.GIT_CONFIG_GLOBAL, gitconfig);
  assert.equal(result.env.GIT_CONFIG_COUNT, null);
  assert.equal(result.env.GIT_CONFIG_KEY_0, null);
  assert.equal(result.env.GIT_CONFIG_VALUE_0, null);
  assert.equal(result.env.TP_FAKE_VAR, 'kept');
  assert.ok(Number(result.env.deadline) > before, result.env.deadline);
  assert.ok(Number(result.env.deadline) <= after + 90000, result.env.deadline);
  assert.equal(path.basename(result.opened), 'ws');
});

test("a scenario with folders opens a code-workspace with each folder's settings", async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['multiroot'], jobs: 1 });
  assert.equal(run.passed, 1);
  const result = readJson(path.join(run.results[0].out, 'result.json'));
  assert.equal(path.basename(result.opened), 'team.code-workspace');
  const ws = path.dirname(result.opened);
  assert.equal(path.basename(ws), 'ws');
  assert.deepEqual(readJson(result.opened), { folders: [{ path: 'a' }, { path: 'b' }], settings: { 'x.z': 2 } });
  assert.deepEqual(readJson(path.join(ws, 'a', '.vscode', 'settings.json')), { 'x.y': 1 });
  assert.ok(fs.statSync(path.join(ws, 'b', '.vscode')).isDirectory());
  assert.ok(!fs.existsSync(path.join(ws, 'b', '.vscode', 'settings.json')));
  assert.equal(result.env.GIT_CONFIG_COUNT, '1');
  assert.equal(result.env.GIT_CONFIG_KEY_0, 'url.x.insteadOf');
  assert.equal(result.env.GIT_CONFIG_VALUE_0, 'https://example.test/x');
});

test('two simultaneous runs take different slots', async (t) => {
  const { options, base } = setup(t);
  const [a, b] = await Promise.all([
    runAll({ ...options, names: ['pass', 'fail'], jobs: 1 }),
    runAll({ ...options, names: ['pass', 'pass'], jobs: 1 }),
  ]);
  assert.deepEqual([a.slot.name, b.slot.name], ['s1', 's2']);
  assert.equal(a.passed, 1);
  assert.equal(b.passed, 2);
  for (const run of [a, b]) {
    for (const result of run.results) {
      assert.ok(result.launch.startsWith(`${run.slot.name}-`), result.launch);
    }
  }
  for (const slot of ['s1', 's2']) {
    assert.equal(fs.existsSync(path.join(base, slot, 'lock')), false);
  }
});

test('two workers run the launches and return the results in the requested order', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['pass', 'fail', 'pass', 'none'], jobs: 2 });
  assert.deepEqual(
    run.results.map((r) => r.name),
    ['pass', 'fail', 'pass', 'none'],
  );
  assert.deepEqual(
    run.results.map((r) => r.ok),
    [true, false, true, false],
  );
  for (const w of ['w1', 'w2']) {
    assert.ok(fs.existsSync(path.join(run.slot.dir, w)), w);
  }
  assert.deepEqual([...run.order].sort(), [1, 2, 3, 4]);
});

test('with several workers the launches that took longest start first', async (t) => {
  const { options, base } = setup(t);
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, 'durations.json'), JSON.stringify({ pass: 1, fail: 50, none: 40 }));
  const names = ['pass', 'fail', 'none'];
  const parallel = await runAll({ ...options, names, jobs: 2 });
  assert.deepEqual(parallel.order.slice(0, 2), [2, 3]);
  const serial = await runAll({ ...options, names, jobs: 1 });
  assert.deepEqual(serial.order, [1, 2, 3]);
});

test('a lock of a finished run is taken over, a lock of a live run is not', async (t) => {
  const { options, base } = setup(t);
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  fs.mkdirSync(path.join(base, 's1'), { recursive: true });
  fs.writeFileSync(path.join(base, 's1', 'lock'), String(gone));
  const first = await runAll({ ...options, names: ['pass'], jobs: 1 });
  assert.equal(first.slot.name, 's1');

  fs.writeFileSync(path.join(base, 's1', 'lock'), String(process.pid));
  const second = await runAll({ ...options, names: ['pass'], jobs: 1 });
  assert.equal(second.slot.name, 's2');
  assert.equal(fs.readFileSync(path.join(base, 's1', 'lock'), 'utf8'), String(process.pid));
});

test('acquireSlot gives up when every slot is in use', (t) => {
  const { base } = setup(t);
  const slots = [];
  for (let i = 0; i < 8; i++) {
    slots.push(acquireSlot(base));
  }
  assert.deepEqual(
    slots.map((s) => s.name),
    ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'],
  );
  assert.throws(() => acquireSlot(base), /all 8 run slots/);
  for (const slot of slots) {
    slot.release();
  }
  assert.equal(acquireSlot(base).name, 's1');
});

test('a Cursor that cannot start fails its launch', async (t) => {
  const { options, tmp } = setup(t);
  const cursor = { command: path.join(tmp, 'no-such-cursor.exe'), args: [] };
  const run = await runAll({ ...options, cursor, names: ['pass'], jobs: 1 });
  assert.match(run.results[0].failure, /^cannot start Cursor: /);
});

test('an unknown scenario name is a usage error', async (t) => {
  const { options } = setup(t);
  await assert.rejects(runAll({ ...options, names: ['nope'] }), (err) => err.name === 'UsageError' && err.message.startsWith('no scenario nope (have: '));
});

test('hidden Windows desktop runs pass, hang and crash through win_desktop_run.py', { skip: process.platform !== 'win32' }, async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['pass', 'hang', 'crash'], jobs: 2, desktop: true, python: findPython() });
  assert.equal(run.results[0].ok, true);
  assert.equal(run.results[1].ok, false);
  assert.equal(run.results[1].failure, 'timed out after 1 s');
  assert.equal(run.results[2].ok, false);
  assert.match(run.results[2].failure, /^no result \(Cursor exited with code 3/);
});
