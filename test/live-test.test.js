'use strict';

// scripts/live-test.js against a fake Cursor (test/fixtures/live-fake): launch identity, timeouts, timings, the git
// environment, run slots and workers. No real Cursor is started.

const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseArgs, gitEnv, sameEnvKey, acquireSlot, graceMs, findPython, launchCommand, runAll, DEFAULT_JOBS } = require('../scripts/live-test');
const { appOf, findMacCursor } = require('../scripts/mac-background-app');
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
  const tmp = fs.realpathSync(tmpDir()); // as runAll does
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

test('a scenario given twice cannot pass on the result of its first run', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['flaky', 'flaky'], jobs: 1 });
  assert.equal(run.passed, 1);
  assert.equal(run.total, 2);
  assert.equal(run.results[0].ok, true);
  assert.equal(run.results[1].ok, false);
  assert.match(run.results[1].failure, /^no result \(Cursor exited with code 0/);
  assert.ok(run.results[0].out.endsWith('01-flaky'), run.results[0].out);
  assert.ok(run.results[1].out.endsWith('02-flaky'), run.results[1].out);
  assert.notEqual(run.results[0].run, run.results[1].run);
  assert.equal(run.results[0].launch, run.results[1].launch);
  assert.deepEqual(
    run.results.map((r) => r.position),
    [1, 2],
  );
});

test('a result written by another run is invalid', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['stale'], jobs: 1 });
  assert.equal(run.results[0].ok, false);
  assert.equal(run.results[0].failure, 'invalid result (written by another run)');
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
  assert.equal(fs.readFileSync(path.join(result.out, 'logs', 'marker.txt'), 'utf8'), result.run);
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
  assert.equal(timings.restartMs, null);
  assert.deepEqual(
    timings.steps.map((s) => s.text),
    ['one', 'two'],
  );
  for (const step of timings.steps) {
    assert.ok(step.ms >= 0, JSON.stringify(step));
  }
  assert.deepEqual(
    timings.steps.map((s) => [s.idleMs, s.idleCount, s.idleCalls]),
    [
      [500, 2, [200, 300]],
      [400, 1, [400]],
    ],
  );
  assert.ok(
    lines.some((l) => /^PASS pass \(\d+\.\d s: setup /.test(l)),
    lines.join('\n'),
  );
  assert.ok(lines.includes('Slowest steps:'), lines.join('\n'));
  // several idle calls are listed, a single one is not
  assert.ok(
    lines.some((l) => / pass: one \(idle 0\.5 = 0\.2 \+ 0\.3, wait 0\.0, git 0\.0\)$/.test(l)),
    lines.join('\n'),
  );
  assert.ok(
    lines.some((l) => / pass: two \(idle 0\.4, wait 0\.0, git 0\.0\)$/.test(l)),
    lines.join('\n'),
  );
  assert.ok(
    lines.some((l) => /^1\/1 scenarios passed in \d+\.\d s \(1 worker, 1 launch\)$/.test(l)),
    lines.join('\n'),
  );
  const summary = readJson(path.join(run.slot.dir, 'out', 'summary.json'));
  assert.deepEqual(
    summary.results.map((r) => r.name),
    ['pass'],
  );
  assert.equal(summary.workers, 1);
  assert.equal(summary.launches, 1);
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
      assert.ok(result.run.startsWith(`${run.slot.name}-`), result.run);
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

const resultOf = (record) => readJson(path.join(record.out, 'result.json'));

test('scenarios share one Cursor launch, each with its own storage and fixtures', async (t) => {
  const { options, lines } = setup(t);
  const run = await runAll({ ...options, names: ['pass', 'pass', 'settings'], jobs: 1 });
  assert.equal(run.passed, 3);
  assert.equal(new Set(run.results.map((r) => r.launch)).size, 1);
  assert.deepEqual(
    run.results.map((r) => r.position),
    [1, 2, 3],
  );
  const [one, two, three] = run.results.map(resultOf);
  assert.equal(one.pid, two.pid);
  assert.equal(two.pid, three.pid);
  assert.equal(one.storage, null);
  assert.equal(path.basename(two.storage), 'mathieugun.cursor-team-plugins-02');
  assert.equal(path.basename(three.storage), 'mathieugun.cursor-team-plugins-03');
  assert.deepEqual(three.settings, { 'teamPlugins.enabled': ['a:b'] });
  assert.deepEqual(three.workspaceSettings, { 'teamPlugins.projectEnabled': ['x'] });
  assert.deepEqual(readJson(path.join(run.slot.dir, 'w1', 'ws', '.vscode', 'settings.json')), { 'teamPlugins.projectEnabled': ['x'] });
  assert.equal(three.data.repos, path.join(run.slot.dir, 'w1', 'repos', '03'));
  // a deadline per scenario, counted from its own answer
  assert.ok(Number(two.env.deadline) > Number(one.env.deadline), `${two.env.deadline} ${one.env.deadline}`);
  assert.ok(Number(three.env.deadline) > Number(two.env.deadline), `${three.env.deadline} ${two.env.deadline}`);
  assert.equal(readJson(path.join(run.slot.dir, 'out', 'summary.json')).launches, 1);
  assert.equal(run.launches, 1);
  assert.equal(lines.filter((l) => /^PASS pass \(\d+\.\d s: setup [\d.]+, start /.test(l)).length, 1, lines.join('\n'));
  assert.equal(lines.filter((l) => /^PASS pass \(\d+\.\d s: setup [\d.]+, restart /.test(l)).length, 1, lines.join('\n'));
  assert.equal(run.results[1].timings.startMs, null);
  assert.ok(run.results[1].timings.restartMs >= 0, JSON.stringify(run.results[1].timings));
  for (const record of run.results) {
    assert.equal(record.cursorLog, run.results[0].cursorLog);
  }
});

test('the environment of a scenario does not reach the next one in its launch', async (t) => {
  const { options, base } = setup(t);
  const first = await runAll({ ...options, names: ['env', 'pass'], jobs: 1 });
  assert.equal(first.passed, 2);
  assert.equal(first.results[0].launch, first.results[1].launch);
  const second = resultOf(first.results[1]);
  assert.equal(second.env.TP_FAKE_VAR, null);
  assert.equal(second.env.GIT_CONFIG_GLOBAL, path.join(base, 'gitconfig'));

  const other = await runAll({ ...options, names: ['pass', 'env'], jobs: 1 });
  assert.equal(other.passed, 2);
  assert.equal(other.results[0].launch, other.results[1].launch);
  assert.equal(resultOf(other.results[1]).env.TP_FAKE_VAR, 'kept');
});

test('a failure in the middle of a launch ends it and the next scenario starts a new launch', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['pass', 'fail', 'pass'], jobs: 1 });
  assert.deepEqual(
    run.results.map((r) => r.ok),
    [true, false, true],
  );
  assert.equal(run.results[0].launch, run.results[1].launch);
  assert.notEqual(run.results[2].launch, run.results[1].launch);
  assert.deepEqual(
    run.results.map((r) => r.position),
    [1, 2, 1],
  );
  assert.equal(fs.readFileSync(path.join(run.results[1].out, 'logs', 'marker.txt'), 'utf8'), run.results[0].run);
  assert.equal(run.launches, 2);
  assert.equal(readJson(path.join(run.slot.dir, 'out', 'summary.json')).launches, 2);
});

test('a timeout in the middle of a launch kills it and the next scenario starts a new launch', async (t) => {
  const { options } = setup(t);
  const started = Date.now();
  const run = await runAll({ ...options, names: ['pass', 'hang', 'pass'], jobs: 1 });
  assert.equal(run.results[0].ok, true);
  assert.equal(run.results[1].failure, 'timed out after 1 s');
  assert.equal(run.results[2].ok, true);
  assert.notEqual(run.results[2].launch, run.results[1].launch);
  assert.ok(Date.now() - started < 30000);
});

test("launch: 'first' starts a launch and launch: 'own' runs alone", async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['pass', 'multiroot', 'first', 'pass'], jobs: 1 });
  assert.equal(run.passed, 4);
  assert.deepEqual(run.order, [3, 1, 4, 2]);
  const [pass1, multiroot, first, pass2] = run.results;
  assert.equal(first.launch, pass1.launch);
  assert.equal(first.launch, pass2.launch);
  assert.deepEqual([first.position, pass1.position, pass2.position], [1, 2, 3]);
  assert.notEqual(multiroot.launch, first.launch);
  assert.equal(multiroot.position, 1);
  assert.equal(run.launches, 2);
  assert.equal(readJson(path.join(run.slot.dir, 'out', 'summary.json')).launches, 2);

  // nothing joins an 'own' launch, even with a joinable scenario waiting
  const own = await runAll({ ...options, names: ['multiroot', 'pass'], jobs: 1 });
  assert.equal(own.passed, 2);
  assert.notEqual(own.results[0].launch, own.results[1].launch);
  assert.equal(own.results[1].position, 1);
  assert.equal(own.launches, 2);
});

test('a test Cursor never updates the installed app', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['settings'], jobs: 1 });
  assert.equal(run.passed, 1);
  assert.deepEqual(readJson(path.join(run.slot.dir, 'w1', 'ud', 'User', 'settings.json')), {
    'update.mode': 'none', 'teamPlugins.enabled': ['a:b'],
  });
});

test("the next scenario's answer names the setting keys of the previous one", async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['settings', 'pass'], jobs: 1 });
  assert.equal(run.passed, 2);
  const second = resultOf(run.results[1]);
  assert.deepEqual(second.previousSettings, ['teamPlugins.enabled']);
  assert.deepEqual(second.previousWorkspaceSettings, ['teamPlugins.projectEnabled']);
  assert.deepEqual(second.settings, {});
  assert.deepEqual(second.workspaceSettings, {});
});

test('sameEnvKey finds a variable in another case only on Windows', () => {
  const env = { Path: 'p', HOME: 'h' };
  assert.equal(sameEnvKey(env, 'HOME', 'linux'), 'HOME');
  assert.equal(sameEnvKey(env, 'PATH', 'win32'), 'Path');
  assert.equal(sameEnvKey(env, 'path', 'win32'), 'Path');
  assert.equal(sameEnvKey(env, 'PATH', 'linux'), undefined);
  assert.equal(sameEnvKey(env, 'NOPE', 'win32'), undefined);
});

test("a scenario whose setup returns folders must declare launch: 'own'", async (t) => {
  const { options } = setup(t);
  await assert.rejects(runAll({ ...options, names: ['folders-undeclared'], jobs: 1 }), /setup returned folders, so it must declare launch: 'own'/);
});

test('an invalid launch value is a usage error', async (t) => {
  const { options } = setup(t);
  await assert.rejects(
    runAll({ ...options, names: ['bad-launch'], jobs: 1 }),
    (err) => err.name === 'UsageError' && err.message === `scenario bad-launch: launch must be 'first' or 'own', got "sometimes"`,
  );
});

test('a failed instance shutdown fails the scenario and ends its launch', async (t) => {
  const { options } = setup(t);
  const run = await runAll({ ...options, names: ['shutdown-fail', 'pass'], jobs: 1 });
  assert.equal(run.results[0].ok, false);
  assert.equal(run.results[0].failure, 'instance shutdown failed: Error: dispose failed');
  assert.equal(run.results[1].ok, true);
  assert.notEqual(run.results[0].launch, run.results[1].launch);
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

const macOnly = { skip: process.platform !== 'darwin' };

// A signed app whose executable runs the fake Cursor and writes down what it was started as.
function makeFakeApp(folder, name, { id = 'com.todesktop.230313mzl4w4u92' } = {}) {
  const app = path.join(folder, name);
  const exe = path.join(app, 'Contents', 'MacOS', 'Cursor');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  const seen = path.join(folder, 'seen.txt');
  fs.writeFileSync(
    exe,
    `#!/bin/sh\nplutil -extract LSBackgroundOnly raw "$(dirname "$0")/../Info.plist" > '${seen}' 2>&1\n` +
      `echo "$0 $*" >> '${seen}'\nexec '${process.execPath}' '${path.join(FAKE, 'cursor.js')}' "$@"\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(app, 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
      `<key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>Cursor</string>` +
      '<key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  const signed = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { encoding: 'utf8' });
  assert.equal(signed.status, 0, signed.stderr);
  return { app, exe, seen };
}

test('appOf finds the app of an executable', () => {
  assert.equal(appOf('/Applications/Grok Build.app/Contents/MacOS/Cursor'), '/Applications/Grok Build.app');
  assert.equal(appOf('/usr/local/bin/cursor'), null);
  assert.equal(appOf('/Applications/Cursor.app/Contents/Resources/app/bin/cursor'), null);
});

test('findMacCursor finds Cursor under both names and no other app', macOnly, (t) => {
  const { tmp } = setup(t);
  const other = path.join(tmp, 'other');
  const renamed = path.join(tmp, 'renamed');
  makeFakeApp(other, 'Cursor.app', { id: 'com.example.cursor' });
  const { exe } = makeFakeApp(renamed, 'Grok Build.app');
  assert.equal(findMacCursor([path.join(tmp, 'none'), other]), null);
  assert.equal(findMacCursor([other, renamed]), exe);
});

test('macOS runs launch a background-only copy, removed after the run, and leave the app as it was', macOnly, async (t) => {
  const { tmp, options, base } = setup(t);
  const { app, exe, seen } = makeFakeApp(path.join(tmp, 'apps'), 'Cursor.app');
  const plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'));
  const run = await runAll({ ...options, names: ['pass'], jobs: 1, background: true, cursor: { command: exe, args: [] } });
  assert.equal(run.results[0].ok, true, run.results[0].failure);
  const [flag, command] = fs.readFileSync(seen, 'utf8').split('\n');
  assert.equal(flag, 'true');
  assert.ok(command.startsWith(path.join(base, 's1', 'app', 'Cursor Test.app')), command);
  assert.match(command, / --use-mock-keychain --use-inmemory-secretstorage /);
  assert.ok(!fs.existsSync(path.join(base, 's1', 'app')));
  assert.deepEqual(fs.readFileSync(path.join(app, 'Contents', 'Info.plist')), plist);
  assert.equal(spawnSync('/usr/bin/codesign', ['--verify', app]).status, 0);
});

test('a hanging background copy is killed at the timeout', macOnly, async (t) => {
  const { tmp, options } = setup(t);
  const { exe } = makeFakeApp(path.join(tmp, 'apps'), 'Cursor.app');
  const run = await runAll({ ...options, names: ['hang'], jobs: 1, background: true, cursor: { command: exe, args: [] } });
  assert.equal(run.results[0].failure, 'timed out after 1 s');
});

test('an app that cannot be copied is reported', macOnly, async (t) => {
  const { tmp, options } = setup(t);
  const cursor = { command: path.join(tmp, 'Missing.app', 'Contents', 'MacOS', 'Cursor'), args: [] };
  await assert.rejects(runAll({ ...options, names: ['pass'], background: true, cursor }), /cannot prepare the background copy of Cursor: cp: /);
});
