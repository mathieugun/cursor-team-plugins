'use strict';

// A stand-in for Cursor in test/live-test.test.js: scripts/live-test.js starts it like Cursor, and it writes the result
// the runner (test/live/runner.js) would write. The scenario's data (`behaviour`) says what it does:
//   pass, fail, none (no result), crash (no result, exit code 3), stale (a result of another launch),
//   hang (no result, never exits), hang-after-pass (a passing result, never exits).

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
  const launch = env.TEAM_PLUGINS_LIVE_LAUNCH;
  const data = JSON.parse(fs.readFileSync(env.TEAM_PLUGINS_LIVE_DATA, 'utf8'));
  const marker = path.join(argValue('user-data-dir'), 'logs', 'session', 'marker.txt');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, launch);

  const write = (result) => fs.writeFileSync(env.TEAM_PLUGINS_LIVE_RESULT, JSON.stringify(result, null, 2));
  const passResult = async () => {
    const started = Date.now();
    await sleep(30);
    const activated = Date.now();
    await sleep(30);
    const one = Date.now();
    await sleep(30);
    const two = Date.now();
    await sleep(30);
    const ended = Date.now();
    const step = (text, at) => ({ text, at, idleMs: 5, waitMs: 0, gitMs: 0, gitCount: 0 });
    return {
      ok: true,
      launch,
      error: null,
      steps: ['one', 'two'],
      timings: { started, activated, ended, steps: [step('one', one), step('two', two)] },
      data,
      opened: process.argv[process.argv.length - 1],
      env: {
        GIT_CONFIG_COUNT: env.GIT_CONFIG_COUNT ?? null,
        GIT_CONFIG_KEY_0: env.GIT_CONFIG_KEY_0 ?? null,
        GIT_CONFIG_VALUE_0: env.GIT_CONFIG_VALUE_0 ?? null,
        GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL ?? null,
        TP_FAKE_VAR: env.TP_FAKE_VAR ?? null,
        deadline: env.TEAM_PLUGINS_LIVE_DEADLINE ?? null,
      },
    };
  };

  switch (data.behaviour) {
    case 'pass':
      write(await passResult());
      break;
    case 'fail':
      write({ ok: false, launch, error: 'Error: boom\n    at here', steps: ['one'] });
      break;
    case 'none':
      break;
    case 'crash':
      process.exit(3);
      break;
    case 'stale':
      write({ ok: true, launch: 'another-launch', steps: [] });
      break;
    case 'hang':
      setInterval(() => {}, 1000);
      break;
    case 'hang-after-pass':
      write(await passResult());
      setInterval(() => {}, 1000);
      break;
    default:
      throw new Error(`unknown behaviour ${data.behaviour}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
