'use strict';

// OpenCode server plugin entry point.
// Exports { id: 'team-plugins', setup }.
// CLI sessions only read resolved.json and the snapshots it names: ZERO git calls, ZERO syncs, ZERO locks. They write one
// file, load-errors.log, and only when a repository can't be loaded.

const fs = require('fs');
const os = require('os');
const path = require('path');
const configLib = require('./config');
const convert = require('./convert');
const managerLib = require('./manager');
const pathsLib = require('./paths');
const resolved = require('./resolved');
const rpcLib = require('./rpc');
const { redactUrls } = require('../lib/remoteErrors');

const PLUGIN_ID = 'team-plugins';
const CONFIG_CHECK_MS = 1000;
const INSTANCE_REGISTRY_KEY = Symbol.for('opencode.teamPlugins.instances');

function getInstanceRegistry() {
  if (!globalThis[INSTANCE_REGISTRY_KEY]) {
    globalThis[INSTANCE_REGISTRY_KEY] = new Set();
  }
  return globalThis[INSTANCE_REGISTRY_KEY];
}

function extractCommandArgsText(fullText, commandName) {
  const text = String(fullText || '');
  const trimmed = text.trim();
  const slashPrefix = `/${commandName}`;
  if (trimmed === slashPrefix) {
    return '';
  }
  if (trimmed.startsWith(`${slashPrefix} `) || trimmed.startsWith(`${slashPrefix}\t`) || trimmed.startsWith(`${slashPrefix}\n`)) {
    return trimmed.slice(slashPrefix.length).trim();
  }
  return trimmed;
}

function namesFromList(list) {
  const out = new Set();
  if (!Array.isArray(list)) {
    return out;
  }
  for (const item of list) {
    if (typeof item === 'string' && item) {
      out.add(item);
    } else if (item && typeof item === 'object') {
      if (typeof item.name === 'string' && item.name) {
        out.add(item.name);
      }
      if (typeof item.id === 'string' && item.id) {
        out.add(item.id);
      }
    }
  }
  return out;
}

function projectDirFromCtx(ctx) {
  if (typeof ctx?.directory === 'string' && ctx.directory) {
    return ctx.directory;
  }
  if (typeof ctx?.project?.directory === 'string' && ctx.project.directory) {
    return ctx.project.directory;
  }
  if (typeof ctx?.cwd === 'string' && ctx.cwd) {
    return ctx.cwd;
  }
  return process.cwd();
}

async function setup(ctx, options = {}) {
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const platform = options.platform || process.platform;
  const configFile = options.configFile || pathsLib.configFile({ env, home, platform });
  const dataDir = options.dataDir || pathsLib.dataDir({ env, home, platform });
  const paths = pathsLib.storagePaths(dataDir);
  const projectDir = options.projectDir || projectDirFromCtx(ctx);
  const managedDir = options.managedDir;

  // Capture built-in commands outside ctx.command.transform because OpenCode passes { add } only inside transform.
  const builtinCommands = ctx?.command?.list ? namesFromList(await ctx.command.list()) : new Set();
  const builtins = {
    skills: new Set(),
    commands: builtinCommands,
  };

  let state;
  function refreshLocalState() {
    state = resolved.loadActiveFromResolved({
      resolvedFile: paths.resolvedFile,
      projectDir,
      builtins,
      env,
      home,
      platform,
      managedDir,
    });
    reportFailedRepos(state.failed);
    return state;
  }

  // OpenCode gives a plugin no way to show a message in a CLI session, and drops what it prints. Desktop also shows these in
  // the settings page.
  let reported = '';
  function reportFailedRepos(failed) {
    const text = failed.map((f) => `${f.repoName}: not loaded, ${redactUrls(f.message)}`).join('\n');
    if (text && text !== reported) {
      options.log?.(text);
      try {
        fs.writeFileSync(paths.loadErrorsFile, `${new Date().toISOString()} ${projectDir}\n${text}\n`);
      } catch {
        // nowhere left to say it
      }
    }
    reported = text;
  }

  // What OpenCode was last given, as { repoKey, id }: a reload can fail for one of the two, which then keeps what it had.
  const given = { skills: [], commands: [] };
  const refsOf = (items) => items.map(({ repoKey, id }) => ({ repoKey, id }));

  refreshLocalState();
  let applied = loadedGeneration(); // the generation OpenCode's skills and commands were last loaded from

  // -1 when a repository is missing from what was loaded: the next reload then tries again.
  function loadedGeneration() {
    return state.failed.length > 0 ? -1 : state.generation;
  }

  let rpcRegistration = null;
  let managerInstance = null;
  let disposed = false;
  const registry = getInstanceRegistry();
  const instanceEntry = {
    dataDir: path.resolve(dataDir),
    reload: (force) => reload(force),
  };

  async function reloadAllInstances(force = false) {
    const resolvedDir = path.resolve(dataDir);
    const targets = [...registry].filter((entry) => entry.dataDir === resolvedDir);
    await Promise.all(
      targets.map(async (entry) => {
        try {
          await entry.reload(force);
        } catch (err) {
          // It stays registered, and behind: its next reload tries again.
          options.log?.(`cannot reload a project's skills and commands: ${err?.message || err}`);
        }
      }),
    );
  }

  async function emitStateChanged(generation) {
    try {
      await rpcRegistration?.events?.emit('stateChanged', { generation });
    } catch {
      // The desktop part asks again by itself.
    }
  }

  // After an answer that says team-plugins.json is invalid: syncs as soon as the file is fixed, and tells the settings page.
  // The sync starts here because OpenCode sends server events to windows only, never to the desktop part's app.js. Only the
  // desktop part calls RPC, so a CLI session never keeps this timer. The file is read again rather than watched: it may be
  // a link into another folder, or be replaced on save.
  let configTimer = null;
  function followInvalidConfig(message) {
    if (configTimer || disposed) {
      return;
    }
    let last = message;
    configTimer = setInterval(() => {
      const { ok, error } = configLib.readConfig(configFile);
      if (!ok && error === last) {
        return;
      }
      last = error;
      emitStateChanged(state.generation);
      if (ok) {
        clearInterval(configTimer);
        configTimer = null;
        followed(getManager().syncNow({ startup: true })).catch(() => {}); // each repository's error is in the state
      }
    }, options.configCheckMs || CONFIG_CHECK_MS);
    configTimer.unref?.();
  }

  async function followed(pending) {
    const answer = await pending;
    if (answer?.configError) {
      followInvalidConfig(answer.configError.message);
    }
    return answer;
  }

  // Lazy manager factory: CLI sessions that never invoke RPC never instantiate manager or touch git.
  function getManager() {
    if (!managerInstance) {
      managerInstance = managerLib.createManager({
        configFile,
        dataDir,
        gitPath: options.gitPath || 'git',
        env,
        home,
        platform,
        log: options.log || (() => {}),
        onStateChanged: async (generation, { changed }) => {
          if (changed) {
            await reloadAllInstances(true);
          }
          await emitStateChanged(generation);
        },
      });
    }
    return managerInstance;
  }

  async function reload(force = false) {
    const manifest = resolved.readResolved(paths.resolvedFile);
    if (!force && manifest.generation === applied) {
      return { reloaded: false, generation: applied };
    }
    const { generation } = refreshLocalState();
    if (ctx?.skill?.reload) {
      await ctx.skill.reload();
    }
    if (ctx?.command?.reload) {
      await ctx.command.reload();
    }
    applied = loadedGeneration();
    return { reloaded: true, generation };
  }

  if (ctx?.skill?.transform) {
    await ctx.skill.transform((editor) => {
      if (editor && typeof editor.list === 'function') {
        builtins.skills = namesFromList(editor.list());
        refreshLocalState();
      }
      for (const skill of state.active.skills) {
        editor.add({
          id: skill.openCodeName,
          name: skill.openCodeName,
          description: skill.description,
          content: skill.body,
          path: path.resolve(skill.file),
        });
      }
      given.skills = refsOf(state.active.skills);
    });
  }

  if (ctx?.command?.transform) {
    await ctx.command.transform(({ add }) => {
      for (const cmd of state.active.commands) {
        add({
          name: cmd.openCodeName,
          description: cmd.description,
          execute: async (invocation) => {
            const rawArgs = extractCommandArgsText(invocation?.prompt?.text, cmd.openCodeName);
            const text = convert.expandCommandTemplate(cmd.body, rawArgs);
            if (ctx?.session?.prompt) {
              await ctx.session.prompt({
                ...(invocation?.prompt || {}),
                sessionID: invocation?.sessionID,
                text,
                delivery: invocation?.delivery,
              });
            }
          },
        });
      }
      given.commands = refsOf(state.active.commands);
    });
  }

  if (ctx?.session?.hook) {
    await ctx.session.hook('context', async (input) => {
      if (!input || !Array.isArray(input.system)) {
        return;
      }
      for (const rule of state.active.rules) {
        input.system.push({ type: 'text', text: rule.body });
      }
    });
  }

  if (ctx?.rpc?.register) {
    const handlers = rpcLib.createRpcHandlers({
      getManager,
      reload,
      getContextInfo: () => ({
        projectDir,
        builtins,
        failedRepos: state.failed,
        loadedItems: [...given.skills, ...given.commands, ...refsOf(state.active.rules)], // a rule is read at each message
        shadowedItems: state.shadowed,
      }),
    });
    for (const method of ['getState', 'syncNow']) {
      const handler = handlers[method];
      handlers[method] = (...args) => followed(handler(...args));
    }
    rpcRegistration = await ctx.rpc.register(rpcLib.RPC_DEFINITION, handlers);
  }
  registry.add(instanceEntry); // last: a setup that failed leaves nothing behind

  return {
    reload,
    dispose: () => {
      disposed = true;
      clearInterval(configTimer);
      registry.delete(instanceEntry);
      if (rpcRegistration && typeof rpcRegistration.dispose === 'function') {
        rpcRegistration.dispose();
      }
    },
  };
}

module.exports = {
  id: PLUGIN_ID,
  setup,
};
