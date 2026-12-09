'use strict';

// A stand-in for Cursor in test/live-test.test.js: scripts/live-test.js starts it like Cursor, and it writes the result
// the runner (test/live/runner.js) would write, and follows the runner's protocol. The scenario's data (`behaviour`)
// says what it does:
//   pass: a passing result; then, with a channel (TEAM_PLUGINS_LIVE_CHANNEL), writes ask-<n>.json and waits for
//     answer-<n>.json: done (or no answer in 30 s) exits 0, another scenario is run the same way, after the answer's
//     `restore` and `env` are applied to the environment,
//   fail, none (no result), crash (no result, exit code 3), stale (a result of another run), hang (no result, never
//     exits), hang-after-pass (a passing result, never exits): none of them asks,
//   shutdown-fail: a passing result with a `shutdownError`, then exit 0.

const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const argValue = (name) => {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
};

async function main() {
  const env = process.env;
  const channel = env.TEAM_PLUGINS_LIVE_CHANNEL || null;
  let current = {
    result: env.TEAM_PLUGINS_LIVE_RESULT,
    data: env.TEAM_PLUGINS_LIVE_DATA,
    run: env.TEAM_PLUGINS_LIVE_RUN,
    deadline: env.TEAM_PLUGINS_LIVE_DEADLINE ?? null,
  };
  let answer = null;
  const marker = path.join(argValue('user-data-dir'), 'logs', 'session', 'marker.txt');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, current.run);

  const write = (result) => fs.writeFileSync(current.result, JSON.stringify(result, null, 2));
  const passResult = async (data) => {
    const started = Date.now();
    await sleep(30);
    const activated = Date.now();
    await sleep(30);
    const one = Date.now();
    await sleep(30);
    const two = Date.now();
    await sleep(30);
    const ended = Date.now();
    const step = (text, at, idleCalls) => ({
      text,
      at,
      idleMs: idleCalls.reduce((a, b) => a + b, 0),
      idleCalls,
      waitMs: 0,
      gitMs: 0,
      gitCount: 0,
    });
    return {
      ok: true,
      run: current.run,
      error: null,
      steps: ['one', 'two'],
      timings: { started, activated, ended, steps: [step('one', one, [200, 300]), step('two', two, [400])] },
      data,
      opened: process.argv[process.argv.length - 1],
      pid: process.pid,
      storage: answer ? answer.storage : null,
      settings: answer ? answer.settings : null,
      workspaceSettings: answer ? answer.workspaceSettings : null,
      previousSettings: answer ? answer.previousSettings : null,
      previousWorkspaceSettings: answer ? answer.previousWorkspaceSettings : null,
      env: {
        GIT_CONFIG_COUNT: env.GIT_CONFIG_COUNT ?? null,
        GIT_CONFIG_KEY_0: env.GIT_CONFIG_KEY_0 ?? null,
        GIT_CONFIG_VALUE_0: env.GIT_CONFIG_VALUE_0 ?? null,
        GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL ?? null,
        TP_FAKE_VAR: env.TP_FAKE_VAR ?? null,
        deadline: current.deadline,
      },
    };
  };
  // asks the launcher for the next scenario; null when there is none
  const askNext = async (n) => {
    const ask = path.join(channel, `ask-${n}.json`);
    fs.writeFileSync(`${ask}.tmp`, JSON.stringify({ after: current.run }));
    fs.renameSync(`${ask}.tmp`, ask);
    const file = path.join(channel, `answer-${n}.json`);
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      try {
        const next = JSON.parse(fs.readFileSync(file, 'utf8'));
        return next.done ? null : next;
      } catch {
        await sleep(50);
      }
    }
    return null;
  };

  for (let n = 1; ; n++) {
    const data = JSON.parse(fs.readFileSync(current.data, 'utf8'));
    switch (data.behaviour) {
      case 'pass': {
        write(await passResult(data));
        if (!channel) {
          return;
        }
        const next = await askNext(n);
        if (!next) {
          return;
        }
        for (const [key, value] of Object.entries(next.restore || {})) {
          if (value === null) {
            delete env[key];
          } else {
            env[key] = value;
          }
        }
        Object.assign(env, next.env || {});
        current = { result: next.result, data: next.data, run: next.run, deadline: next.deadline };
        answer = next;
        break;
      }
      case 'fail':
        write({ ok: false, run: current.run, error: 'Error: boom\n    at here', steps: ['one'] });
        return;
      case 'none':
        return;
      case 'crash':
        process.exit(3);
        return;
      case 'stale':
        write({ ok: true, run: 'another-run', steps: [] });
        return;
      case 'hang':
        setInterval(() => {}, 1000);
        return;
      case 'hang-after-pass':
        write(await passResult(data));
        setInterval(() => {}, 1000);
        return;
      case 'shutdown-fail':
        write({ ...(await passResult(data)), shutdownError: 'Error: dispose failed\n    at here' });
        return;
      default:
        throw new Error(`unknown behaviour ${data.behaviour}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
