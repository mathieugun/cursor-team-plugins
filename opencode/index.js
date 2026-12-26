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
const mcpServers = require('./servers');
const agents = require('./agents');
const rpcLib = require('./rpc');
const { headOf } = require('../lib/checkout');
const { parseServer } = require('../lib/openCode');
const { redactUrls } = require('../lib/remoteErrors');

const PLUGIN_ID = 'team-plugins';
const CONFIG_CHECK_MS = 1000;
const WAITING_RETRY_MS = 5000; // between two publications while another process holds a checkout
const EDIT_DELAY_MS = 300; // from the first event of a local clone to its check
const CATCH_UP_MS = 2000; // from a watcher's start until it surely watches
const INSTANCE_REGISTRY_KEY = Symbol.for('opencode.teamPlugins.instances');
const WATCHING_KEY = Symbol.for('opencode.teamPlugins.watching');

function getInstanceRegistry() {
  if (!globalThis[INSTANCE_REGISTRY_KEY]) {
    globalThis[INSTANCE_REGISTRY_KEY] = new Set();
  }
  return globalThis[INSTANCE_REGISTRY_KEY];
}

function instancesOf(dataDir) {
  return [...getInstanceRegistry()].filter((entry) => entry.dataDir === dataDir);
}

// Runs `change` for each project open in this process. Returns the answers.
function inInstances(dataDir, change) {
  return Promise.all(
    instancesOf(dataDir).map(async (entry) => {
      try {
        return await change(entry);
      } catch (err) {
        // It stays registered, and behind: its next reload or check tries again.
        entry.log?.(`cannot reload a project's skills and commands: ${err?.message || err}`);
        return true;
      }
    }),
  );
}

// The watchers of the local clones of one data folder, shared by the projects of the process, on globalThis as the plugin
// may be loaded more than once: { watched: folder -> { watcher, ino, head }, users: the instances that started watching,
// editTimer, edited: whether something outside .git changed since the last check, catchUpTimer }.
function watchingMap() {
  globalThis[WATCHING_KEY] ||= new Map();
  return globalThis[WATCHING_KEY];
}

function unwatch(watching, dir) {
  watching.watched.get(dir)?.watcher.close();
  watching.watched.delete(dir);
}

// The commit of a clone, or null when it can't be read now (git is writing it): that is another one than any.
function commitAt(dir) {
  try {
    return headOf(dir);
  } catch {
    return null;
  }
}

// Whether a watched clone is at another commit than when this was last asked. The commit itself is compared, as the names
// of the events aren't reliable: Windows gives none when many files change at once.
function headsMoved(watching) {
  let moved = false;
  for (const [dir, entry] of watching.watched) {
    const head = commitAt(dir);
    moved ||= head !== entry.head;
    entry.head = head;
  }
  return moved;
}

const localDirs = (resolvedFile) => {
  const { local } = resolved.readResolved(resolvedFile);
  return new Set((Array.isArray(local) ? local : []).map((entry) => entry?.dir).filter((dir) => typeof dir === 'string'));
};

// Stops watching the folders that the published list no longer names, whoever published it.
function closeLeft(watching, dirs) {
  for (const dir of [...watching.watched.keys()].filter((d) => !dirs.has(d))) {
    unwatch(watching, dir);
  }
}

// Each open project reads the local clones again; then one of them, any that can, tells the windows. moved: tell them in
// any case, as a clone's commit moved and its marks with it.
async function checkAll(dataDir, moved = false) {
  const changed = await inInstances(dataDir, (entry) => entry.check());
  if (moved || changed.includes(true)) {
    await instancesOf(dataDir).find((entry) => entry.canEmit())?.emit();
  }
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

// The folder that a link leads to, else the folder: OpenCode may name either.
function realPath(folder) {
  try {
    return fs.realpathSync(folder);
  } catch {
    return folder;
  }
}

function namesFromList(list) {
  const out = new Set();
  if (!Array.isArray(list)) {
    return out;
  }
  for (const listed of list) {
    const item = Array.isArray(listed) ? listed[0] : listed; // a server can be listed as [name, config]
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

// The server runs once for all projects, so its own folder says nothing about this one.
function projectDirFromCtx(ctx) {
  return ctx?.location?.directory || process.cwd();
}

async function setup(ctx, options = {}) {
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const platform = options.platform || process.platform;
  const configFile = options.configFile || pathsLib.configFile({ env, home, platform });
  const dataDir = options.dataDir || pathsLib.dataDir({ env, home, platform });
  const paths = pathsLib.storagePaths(dataDir);
  const store = configLib.openConfig({ file: configFile, paths });
  const projectDir = options.projectDir || projectDirFromCtx(ctx);
  const managedDir = options.managedDir;

  // Capture built-in commands outside ctx.command.transform because OpenCode passes { add } only inside transform.
  const builtinCommands = ctx?.command?.list ? namesFromList(await ctx.command.list()) : new Set();
  const builtins = {
    skills: new Set(),
    commands: builtinCommands,
    agents: new Set(),
    servers: new Set(), // those of the user and the project, which the editor has before the team's
  };

  let state;
  function refreshLocalState() {
    state = resolved.loadActiveFromResolved({
      resolvedFile: paths.resolvedFile,
      storageRoot: paths.root,
      projectDir,
      builtins,
      env,
      home,
      platform,
      managedDir,
    });
    // where team files are read from, which a team agent may open without a question
    state.folders = [paths.snapshotsDir, ...localDirs(paths.resolvedFile)];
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
  const given = { skills: [], commands: [], agents: [], servers: [] };
  let givenServers = []; // the team servers of the last run of the transform, to tell which of them run
  const refsOf = (items) => items.map(({ repoKey, id }) => ({ repoKey, id }));

  refreshLocalState();
  let applied = loadedGeneration(); // the generation OpenCode's skills and commands were last loaded from

  // -1 when a managed repository is missing from what was loaded: the next reload then tries again. A local clone is looked at
  // by `check` instead.
  function loadedGeneration() {
    return state.failed.some((f) => !f.local) ? -1 : state.generation;
  }

  let rpcRegistration = null;
  let managerInstance = null;
  let disposed = false;
  const registry = getInstanceRegistry();
  const instanceEntry = {
    dataDir: path.resolve(dataDir),
    reload: (force) => reload(force),
    check: () => check(),
    canEmit: () => Boolean(rpcRegistration?.events),
    emit: () => emitStateChanged(state.generation),
    runningServers: () => runningServers(),
    log: options.log,
  };

  const inAllInstances = (change) => inInstances(instanceEntry.dataDir, change);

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
      const { ok, error } = store.read();
      if (!ok && error === last) {
        return;
      }
      last = error;
      emitStateChanged(state.generation);
      if (ok) {
        clearInterval(configTimer);
        configTimer = null;
        // no window reads this answer: a question is left for the next timed sync. Each repository's error is in the state.
        followed(getManager().syncNow({ startup: true, ask: false })).catch(() => {});
      }
    }, options.configCheckMs || CONFIG_CHECK_MS);
    configTimer.unref?.();
  }

  // Publishes again until no checkout is held by another process.
  let waitingTimer = null;
  function followWaiting() {
    if (waitingTimer || disposed) {
      return;
    }
    waitingTimer = setTimeout(async () => {
      waitingTimer = null;
      try {
        await followed(getManager().rebuildAndPublish());
      } catch {
        followWaiting(); // another process publishes: it holds that lock too
      }
    }, options.waitingRetryMs || WAITING_RETRY_MS);
    waitingTimer.unref?.();
  }

  // An edit in a local clone is loaded without a sync. An event only says "look again", as a system can also report a
  // neighbour of the folder. A folder that can't be watched, or that was replaced, is tried again at the next call; Sync now
  // makes the same check. Events in .git only have the clone's commit compared: a pull can change no loaded item and still
  // change the marks. A worktree, whose .git is a file, isn't seen.
  function onEdit(watching, name) {
    if (watching.users.size === 0) {
      return;
    }
    watching.edited ||= !name || !/^\.git([\\/]|$)/.test(String(name));
    if (watching.editTimer) {
      return; // later events don't move the check back: a busy folder would never have one
    }
    watching.editTimer = setTimeout(async () => {
      watching.editTimer = null;
      const edited = watching.edited;
      watching.edited = false;
      const moved = headsMoved(watching);
      if (edited || moved) {
        await checkAll(instanceEntry.dataDir, moved);
      }
    }, options.editDelayMs || EDIT_DELAY_MS);
    watching.editTimer.unref?.();
  }

  function watchClones() {
    if (disposed) {
      return;
    }
    let watching = watchingMap().get(instanceEntry.dataDir);
    if (!watching) {
      watching = { watched: new Map(), users: new Set(), editTimer: null, edited: false, catchUpTimer: null };
      watchingMap().set(instanceEntry.dataDir, watching);
    }
    watching.users.add(instanceEntry);
    const dirs = localDirs(paths.resolvedFile);
    closeLeft(watching, dirs);
    for (const dir of dirs) {
      try {
        const { ino } = fs.statSync(dir);
        if (watching.watched.get(dir)?.ino === ino) {
          continue;
        }
        unwatch(watching, dir);
        const watcher = fs.watch(dir, { recursive: true, persistent: false }, (_event, name) => onEdit(watching, name));
        watcher.on('error', () => unwatch(watching, dir));
        watching.watched.set(dir, { watcher, ino, head: commitAt(dir) });
        // On a busy machine, an edit made just after the start is never reported: look once more when it surely watches.
        clearTimeout(watching.catchUpTimer);
        watching.catchUpTimer = setTimeout(() => checkAll(instanceEntry.dataDir, headsMoved(watching)), options.catchUpMs || CATCH_UP_MS);
        watching.catchUpTimer.unref?.();
      } catch (err) {
        unwatch(watching, dir);
        options.log?.(`cannot watch a local clone: ${err.message}`);
      }
    }
  }

  function closeLeftClones() {
    const watching = watchingMap().get(instanceEntry.dataDir);
    if (watching) {
      closeLeft(watching, localDirs(paths.resolvedFile));
    }
  }

  // The last project that used the watchers closes them.
  function stopWatching() {
    const watching = watchingMap().get(instanceEntry.dataDir);
    if (!watching || !watching.users.delete(instanceEntry) || watching.users.size > 0) {
      return;
    }
    clearTimeout(watching.editTimer);
    clearTimeout(watching.catchUpTimer);
    closeLeft(watching, new Set());
    watchingMap().delete(instanceEntry.dataDir);
  }

  // After a call that manages plugins. Only the desktop part makes one: a command-line session, which can receive `reload`
  // alone, never gets a watcher or a timer.
  async function followed(pending) {
    const answer = await pending;
    if (answer?.configError) {
      followInvalidConfig(answer.configError.message);
    }
    if (answer?.waiting?.length > 0) {
      followWaiting();
    }
    watchClones();
    return answer;
  }

  // This project's team servers that are connected, or [] when that can't be told.
  async function runningServers() {
    if (givenServers.length === 0) {
      return [];
    }
    try {
      const { data } = await ctx.mcp.list();
      const connected = new Set(data.filter((s) => s?.status?.status === 'connected').map((s) => s.name));
      return givenServers.filter((s) => connected.has(s.name));
    } catch {
      return [];
    }
  }

  // Those of every project of the process, one entry each.
  async function allRunningServers() {
    const found = (await Promise.all(instancesOf(instanceEntry.dataDir).map((entry) => entry.runningServers()))).flat();
    const byId = new Map();
    for (const server of found) {
      if (server.usesPluginRoot || !byId.has(server.id)) {
        byId.set(server.id, server);
      }
    }
    return [...byId.values()];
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
        runningServers: allRunningServers,
        onStateChanged: async (generation, { changed }) => {
          if (changed) {
            await inAllInstances((entry) => entry.reload(true));
          } else {
            await inAllInstances((entry) => entry.check());
          }
          await emitStateChanged(generation);
        },
      });
    }
    return managerInstance;
  }

  // One reload or check of this project at a time: one that ended later would else hide that another failed meanwhile.
  let turn = Promise.resolve();
  function inTurn(task) {
    const done = turn.then(task);
    turn = done.catch(() => {});
    return done;
  }

  function reload(force = false) {
    return inTurn(async () => {
      closeLeftClones();
      const manifest = resolved.readResolved(paths.resolvedFile);
      if (!force && !behind && manifest.generation === applied) {
        return { reloaded: false, generation: applied };
      }
      const { generation } = refreshLocalState();
      await giveToOpenCode();
      return { reloaded: true, generation };
    });
  }

  let behind = false; // OpenCode didn't take the last list

  async function giveToOpenCode() {
    behind = true;
    if (ctx?.skill?.reload) {
      await ctx.skill.reload();
    }
    if (ctx?.command?.reload) {
      await ctx.command.reload();
    }
    if (ctx?.agent?.reload) {
      await ctx.agent.reload();
    }
    behind = false;
    applied = loadedGeneration();
    reloadServers();
  }

  // Not awaited: it lasts until every new server has started or failed. OpenCode runs overlapping reloads in turn. Its error
  // is not logged: it can hold a server's command line, with the values of its variables.
  function reloadServers() {
    const failed = () => {
      behind = true;
      options.log?.('cannot reload the MCP servers');
    };
    try {
      Promise.resolve(ctx?.mcp?.reload?.()).catch(failed);
    } catch {
      failed();
    }
  }

  // What is loaded, in order. The path counts: a skill moved with the same text would lose its other files.
  const loadedList = () => {
    const { skills, commands, rules, agents: loaded, servers } = state.active;
    return JSON.stringify([state.folders, ...[...skills, ...commands, ...rules, ...loaded, ...servers]
      .map((item) => [item.id, item.kind, item.openCodeName, item.description, item.body, item.file, item.agent, item.server])]);
  };

  // Reads the local clones again, and reloads only what an edit changed. Returns whether the settings page has something new
  // to show: also an item that isn't ticked, or a clone that can't be loaded any more.
  function check() {
    return inTurn(async () => {
      closeLeftClones();
      const before = loadedList();
      const { listed, failed } = state;
      refreshLocalState();
      const reloads = behind || loadedList() !== before;
      if (reloads) {
        await giveToOpenCode();
      }
      return reloads || JSON.stringify([listed, failed]) !== JSON.stringify([state.listed, state.failed]);
    });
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

  // What was given to each team agent, by its name: `own`, the rules of its file, and `given`, with the folders.
  let teamRules = new Map();
  const bothPaths = (folder) => [folder, realPath(folder)];
  function giveAgent(editor, item, folders) {
    const { agent } = item;
    editor.update(item.openCodeName, (draft) => {
      const own = agents.fileRules(agent.permissions, home);
      const rules = agents.allowFolders({ defaults: draft.permissions, rules: own, folders, platform });
      draft.permissions.push(...rules.map((r) => ({ ...r })));
      teamRules.set(item.openCodeName, { own, given: rules, folders });
      draft.system = item.body;
      for (const key of ['description', 'mode', 'model', 'steps', 'color', 'hidden']) {
        if (agent[key] !== undefined && agent[key] !== '') {
          draft[key] = agent[key];
        }
      }
    });
  }

  if (ctx?.agent?.transform) {
    await ctx.agent.transform((editor) => {
      if (editor && typeof editor.list === 'function') {
        builtins.agents = namesFromList(editor.list());
        refreshLocalState();
      }
      teamRules = new Map();
      const folders = [...new Set(state.folders.flatMap(bothPaths))];
      // one that is there already is left alone: `update` would merge the two
      const added = state.active.agents.filter((item) => !editor.get?.(item.openCodeName));
      for (const item of added) {
        giveAgent(editor, item, folders);
      }
      given.agents = refsOf(added);
    });
  }

  // OpenCode adds the user's global permissions after those of every agent that a plugin's transform made. A transform
  // registered later runs after that, and adds the team's rules again: the order an agent file has. It is registered once,
  // at the first message, which waits for it. Returns a promise of the error, or of null.
  let again = null;
  function addRulesAgain() {
    if (!ctx.agent?.transform) {
      return null;
    }
    again ||= (async () => {
      await ctx.agent.transform(putRulesLast);
      return null;
    })().catch((err) => {
      again = null;
      options.log?.(`cannot put the team agents' permissions after yours: ${err?.message || err}`);
      return err instanceof Error ? err : new Error(String(err));
    });
    return again;
  }
  function putRulesLast(editor) {
    for (const [name, { own, given: first, folders }] of teamRules) {
      if (!editor.get || editor.get(name)) {
        editor.update(name, (draft) => {
          // decided again with the user's rules in the list: a folder that they deny stays denied
          const defaults = agents.without(draft.permissions, first);
          agents.appendBeforeDenials(draft.permissions, agents.allowFolders({ defaults, rules: own, folders, platform }));
        });
      }
    }
  }

  if (ctx?.session?.hook) {
    await ctx.session.hook('context', async (input) => {
      // a team agent never runs under the user's rules alone: only its message fails, and the next one tries again
      const failed = await addRulesAgain();
      if (failed && teamRules.has(input?.agent)) {
        throw new Error(`The permissions of the team agent ${input.agent} can't be applied: ${failed.message}`);
      }
      if (!input || !Array.isArray(input.system)) {
        return;
      }
      for (const rule of state.active.rules) {
        input.system.push({ type: 'text', text: rule.body });
      }
    });
  }

  // The variables are replaced here, in memory, with those of this process. No error of OpenCode's is logged: it can hold
  // what they gave.
  if (ctx?.mcp?.transform) {
    let lastShown = '';
    await ctx.mcp.transform((editor) => {
      if (editor && typeof editor.list === 'function') {
        builtins.servers = namesFromList(editor.list());
        refreshLocalState();
      }
      const set = [];
      for (const item of state.active.servers) {
        // one of the user's or the project's: never replaced
        if (editor.get(item.openCodeName)) {
          continue;
        }
        const pluginDir = mcpServers.pluginDirOf(item.file);
        const { server } = mcpServers.expandServer(item.server, { env, pluginDir, projectDir, home });
        if (parseServer(server).error) {
          continue; // an empty address, say
        }
        try {
          editor.set(item.openCodeName, server);
        } catch {
          options.log?.(`cannot add the MCP server ${item.openCodeName}`);
          continue;
        }
        const { repoKey, id, openCodeName: name } = item;
        set.push({ repoKey, id, name, usesPluginRoot: mcpServers.usesPluginRoot(item.server) });
      }
      givenServers = set;
      given.servers = refsOf(set);
      // a reload isn't awaited: the windows can have asked before this run
      const shown = JSON.stringify([given.servers, [...builtins.servers]]);
      if (shown !== lastShown) {
        lastShown = shown;
        emitStateChanged(state.generation);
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
        // a rule is read at each message
        loadedItems: [...given.skills, ...given.commands, ...given.agents, ...given.servers, ...refsOf(state.active.rules)],
        shadowedItems: state.shadowed,
      }),
    });
    for (const [method, handler] of Object.entries(handlers)) {
      if (method !== 'reload') {
        handlers[method] = (...args) => followed(handler(...args));
      }
    }
    rpcRegistration = await ctx.rpc.register(rpcLib.RPC_DEFINITION, handlers);
  }
  registry.add(instanceEntry); // last: a setup that failed leaves nothing behind

  return {
    reload,
    dispose: () => {
      disposed = true;
      clearInterval(configTimer);
      clearTimeout(waitingTimer);
      registry.delete(instanceEntry);
      stopWatching();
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
