'use strict';

// Loaded by Cursor (--extensionTestsPath) in the extension host of the isolated instance started by
// scripts/live-test.js. It runs the scenario named by TEAM_PLUGINS_LIVE_SCENARIO and writes what happened to
// TEAM_PLUGINS_LIVE_RESULT: Cursor exits with code 0 even when run() fails, so that file is the only result.
// When the launcher passes a channel (TEAM_PLUGINS_LIVE_CHANNEL, a folder) it runs a sequence of scenarios: after a
// passing one it shuts the extension instance down, writes ask-<n>.json there, and the launcher answers with
// answer-<n>.json (done, or the next scenario with its files, settings and environment); the extension is then
// started again in this extension host (restarting the host or the window would end the run).

const vscode = require('vscode');
const assert = require('node:assert/strict');
const util = require('node:util');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const EXTENSION_ID = 'mathieugun.cursor-team-plugins';
const ANSWER_WAIT_MS = 120000;
// settings the extension reads besides its own (reset between scenarios like the contributed ones)
const READ_SETTINGS = ['git.path'];
const WORKSPACE_SETTINGS_WAIT_MS = 10000;
// the watcher debounces in the scenarios (production: 1000 and 500 ms). Cursor's watcher delivers an event 77-160 ms
// after the write (request 53 probe), well inside the 300 ms quiet window of the hook's `idle`.
const DEBOUNCE = { applyMs: 200, copyMs: 100 };
// t.waitFor polls every 50 ms, and waits 200 ms after a poll whose predicate ran t.git (it spawns git)
const POLL_MS = 50;
const GIT_POLL_MS = 200;
// the timing step that holds what a scenario does before its first t.step, so that start (or restart) ends at run()
const BEFORE_FIRST_STEP = '(before the first step)';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findFiles(dir, name, found = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      findFiles(full, name, found);
    } else if (e.name === name) {
      found.push(full);
    }
  }
  return found;
}

function writeAtomic(file, text) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
}

// The launcher's answer to an ask, or null when none comes in time.
async function waitForAnswer(file) {
  const end = Date.now() + ANSWER_WAIT_MS;
  for (;;) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // not written yet
    }
    if (Date.now() >= end) {
      return null;
    }
    await sleep(100);
  }
}

// [{ key, scope }] of every setting package.json contributes.
function contributedSettings(ext) {
  const configuration = require(path.join(ext.extensionPath, 'package.json')).contributes?.configuration;
  const blocks = Array.isArray(configuration) ? configuration : configuration ? [configuration] : [];
  const list = [];
  for (const block of blocks) {
    for (const [key, definition] of Object.entries(block.properties || {})) {
      list.push({ key, scope: definition.scope });
    }
  }
  return list;
}

const targetOf = (settings, key) => (Object.hasOwn(settings, key) ? settings[key] : undefined);
const show = (value) => JSON.stringify(value) ?? 'undefined';

// The log files of the session as they are now, so a later scenario in the same launch reads only what its own
// instance wrote.
function recordLogs(state) {
  const session = path.resolve(state.firstHook.logUri, '..', '..', '..');
  let mcp = [];
  try {
    mcp = fs.readdirSync(path.join(session, 'window1')).filter((n) => n.startsWith('mcp-server-plugin-'));
  } catch {
    // no window folder yet
  }
  state.logs = {
    sizes: new Map(findFiles(session, 'Cursor Plugins.log').map((f) => [f, fs.statSync(f).size])),
    mcp: new Set(mcp),
  };
}

// Starts the extension again in this extension host for the scenario of `answer`, and returns its test hook.
async function restart(answer, state) {
  const ext = vscode.extensions.getExtension(EXTENSION_ID);
  for (const [key, value] of Object.entries(answer.restore || {})) {
    if (value === null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  for (const [key, value] of Object.entries(answer.env || {})) {
    process.env[key] = value;
  }

  const contributed = contributedSettings(ext);
  const settings = answer.settings || {};
  // the previous scenario's setup keys too: a key of its settings that is neither contributed nor read is cleared
  const userKeys = [...contributed.map((c) => c.key), ...READ_SETTINGS, ...(answer.previousSettings || []), ...Object.keys(settings)];
  for (const key of new Set(userKeys)) {
    const target = targetOf(settings, key);
    const inspected = vscode.workspace.getConfiguration().inspect(key);
    if (!util.isDeepStrictEqual(inspected && inspected.globalValue, target)) {
      await vscode.workspace.getConfiguration().update(key, target, vscode.ConfigurationTarget.Global);
    }
  }

  // the launcher wrote ws/.vscode/settings.json: wait until the workspace configuration shows it
  const workspaceSettings = answer.workspaceSettings || {};
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  const workspaceKeys = new Set([
    ...contributed.filter((c) => c.scope === 'resource').map((c) => c.key),
    ...(answer.previousWorkspaceSettings || []),
    ...Object.keys(workspaceSettings),
  ]);
  const firstDifference = () => {
    for (const key of workspaceKeys) {
      const inspected = vscode.workspace.getConfiguration(undefined, folder && folder.uri).inspect(key);
      const actual = inspected && inspected.workspaceValue;
      const expected = targetOf(workspaceSettings, key);
      if (!util.isDeepStrictEqual(actual, expected)) {
        return { key, actual, expected };
      }
    }
    return null;
  };
  const settingsEnd = Date.now() + WORKSPACE_SETTINGS_WAIT_MS;
  for (let diff = firstDifference(); diff; diff = firstDifference()) {
    if (Date.now() >= settingsEnd) {
      throw new Error(`workspace settings not applied after 10 s: ${diff.key} is ${show(diff.actual)}, expected ${show(diff.expected)}`);
    }
    await sleep(100);
  }

  // walkthrough, create-repo and updates open tabs
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  recordLogs(state);

  for (const key of Object.keys(require.cache)) {
    const rel = path.relative(ext.extensionPath, key);
    if (key !== __filename && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      delete require.cache[key];
    }
  }
  const mod = require(path.join(ext.extensionPath, ext.packageJSON.main));
  const hook = await mod.activate({
    extension: ext,
    extensionMode: vscode.ExtensionMode.Test,
    globalStorageUri: vscode.Uri.file(answer.storage),
    logUri: vscode.Uri.file(state.firstHook.logUri),
    subscriptions: [],
  });
  if (!hook) {
    throw new Error('no test hook: the extension did not start in Test mode');
  }
  return hook;
}

// Runs one scenario: `job` is { scenario, result, data, run, deadline, answer } (answer: null for the first of a launch)
// and `started` when the runner began on it. Returns { result, hook, save }; never throws.
async function runScenario(job, state, started) {
  const result = {
    ok: false,
    // the run that wrote this file: scripts/live-test.js ignores a result of another run
    run: job.run || null,
    error: null,
    steps: [],
    // when each part started, for the timing report (the elapsed times of waitFor, idle and git can overlap)
    timings: { started, activated: null, ended: null, steps: [] },
    calls: [],
    log: [],
  };
  // Adds the time `fn` takes to the `key` of the step running now, then calls `record(step, ms)` if given.
  const timed = async (key, fn, record = null) => {
    const entry = result.timings.steps[result.timings.steps.length - 1];
    const from = Date.now();
    try {
      return await fn();
    } finally {
      if (entry) {
        const ms = Date.now() - from;
        entry[key] += ms;
        if (record) {
          record(entry, ms);
        }
      }
    }
  };
  const timingStep = (text) => ({ text, at: Date.now(), idleMs: 0, idleCalls: [], waitMs: 0, gitMs: 0, gitCount: 0 });
  // t.git calls so far, so that t.waitFor sees whether a poll ran git
  let gitCalls = 0;
  const save = () => {
    try {
      fs.writeFileSync(job.result, JSON.stringify(result, null, 2));
    } catch {
      // nothing to do: scripts/live-test.js reports a missing result
    }
  };
  let hook;
  try {
    hook = job.answer ? await restart(job.answer, state) : await vscode.extensions.getExtension(EXTENSION_ID).activate();
    result.timings.activated = Date.now();
    if (!hook) {
      throw new Error('no test hook: the extension did not start in Test mode');
    }
    // after every start: a restart reloads the module, back to the production delays
    hook.debounce(DEBOUNCE);
    state.firstHook = state.firstHook || hook;
    const scenario = require(job.scenario);
    const data = JSON.parse(fs.readFileSync(job.data, 'utf8'));

    const waitFor = (fn, what, timeoutMs = 20000) =>
      timed('waitMs', async () => {
        const end = Date.now() + timeoutMs;
        let lastError = null;
        for (;;) {
          const gitBefore = gitCalls;
          try {
            const value = await fn();
            if (value) {
              return value;
            }
          } catch (err) {
            lastError = err;
          }
          if (Date.now() >= end) {
            throw new Error(`timed out waiting for ${what}${lastError ? ` (last error: ${lastError.message})` : ''}`);
          }
          await sleep(gitCalls === gitBefore ? POLL_MS : GIT_POLL_MS);
        }
      });

    const t = {
      vscode,
      assert,
      hook,
      data,
      step(text) {
        result.steps.push(text);
        result.timings.steps.push(timingStep(text));
        save();
      },
      waitFor,
      cloneDir: (key = hook.states()[0].key) => path.join(hook.storage, '.cursor', 'plugins', 'repos', key),
      // each call's time too, for the report's `Slowest steps:`
      idle: () => timed('idleMs', () => hook.idle(), (step, ms) => step.idleCalls.push(ms)),
      find(id) {
        const walk = (nodes) => {
          for (const n of nodes) {
            if (n.id === id) {
              return n;
            }
            const found = walk(n.children);
            if (found) {
              return found;
            }
          }
          return undefined;
        };
        return walk([...hook.tree(), ...hook.setupTree()]);
      },
      sessionDir: () => path.resolve(hook.logUri, '..', '..', '..'),
      // from the second scenario of a launch on: only what was logged after its instance started
      pluginsLog: () =>
        findFiles(t.sessionDir(), 'Cursor Plugins.log')
          .map((f) => {
            const bytes = fs.readFileSync(f);
            const from = state.logs ? state.logs.sizes.get(f) : undefined;
            return (from !== undefined && bytes.length >= from ? bytes.subarray(from) : bytes).toString('utf8');
          })
          .join('\n'),
      mcpLogs() {
        try {
          return fs
            .readdirSync(path.join(t.sessionDir(), 'window1'))
            .filter((n) => n.startsWith('mcp-server-plugin-') && !(state.logs && state.logs.mcp.has(n)));
        } catch {
          return [];
        }
      },
      git: (args, cwd) => {
        gitCalls += 1;
        return timed(
          'gitMs',
          () =>
            new Promise((resolve) => {
              execFile('git', args, { cwd, windowsHide: true }, (err, stdout, stderr) => {
                resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout).trim(), stderr: String(stderr) });
              });
            }),
          (step) => {
            step.gitCount += 1;
          },
        );
      },
      messages: (kind) => hook.calls().filter((c) => !kind || c.kind === kind),
      noSpinner: () => assert.ok(!hook.status().text.includes('~spin'), `status bar still spinning: ${hook.status().text}`),
    };

    // the launcher's deadline, a little before it kills Cursor, so this result gets saved
    const limitMs = job.deadline > 0 ? Math.max(0, job.deadline - Date.now()) : ((scenario.timeoutSec || 90) - 10) * 1000;
    let limit;
    const expired = new Promise((_resolve, reject) => {
      limit = setTimeout(
        () => reject(new Error(`scenario still running at its deadline (${Math.round(limitMs / 1000)} s after the runner started)`)),
        limitMs,
      );
    });
    // in the timings only: a failure line names the scenario's own last step
    result.timings.steps.push(timingStep(BEFORE_FIRST_STEP));
    try {
      await Promise.race([scenario.run(t), expired]);
    } finally {
      clearTimeout(limit);
    }
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.error = err.stack || String(err);
  } finally {
    result.timings.ended = Date.now();
    if (hook) {
      try {
        result.calls = hook.calls();
        result.log = hook.logLines().slice(-300);
      } catch (err) {
        result.log = [`cannot read the hook: ${err.message}`];
      }
    }
    save();
  }
  return { result, hook, save };
}

exports.run = async () => {
  const channel = process.env.TEAM_PLUGINS_LIVE_CHANNEL || null;
  const state = { firstHook: null, logs: null };
  let started = Date.now();
  // the first scenario of the launch comes from the environment, the next ones from the launcher's answers (the
  // variables stay set for the whole launch)
  let job = {
    scenario: process.env.TEAM_PLUGINS_LIVE_SCENARIO,
    result: process.env.TEAM_PLUGINS_LIVE_RESULT,
    data: process.env.TEAM_PLUGINS_LIVE_DATA,
    run: process.env.TEAM_PLUGINS_LIVE_RUN,
    deadline: Number(process.env.TEAM_PLUGINS_LIVE_DEADLINE),
    answer: null,
  };
  for (let n = 1; ; n++) {
    const { result, hook, save } = await runScenario(job, state, started);
    if (!result.ok || !channel) {
      return;
    }
    try {
      await hook.shutdown();
    } catch (err) {
      result.shutdownError = err.stack || String(err);
      save();
      return;
    }
    writeAtomic(path.join(channel, `ask-${n}.json`), JSON.stringify({ after: job.run }));
    const answer = await waitForAnswer(path.join(channel, `answer-${n}.json`));
    if (!answer || answer.done) {
      return;
    }
    started = Date.now();
    job = { scenario: answer.scenario, result: answer.result, data: answer.data, run: answer.run, deadline: answer.deadline, answer };
  }
};
