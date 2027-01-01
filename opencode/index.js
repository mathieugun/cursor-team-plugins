'use strict';

// OpenCode server plugin entry point.
// Exports { id: 'team-plugins', setup }.
// CLI sessions only read resolved.json and the snapshots it names: ZERO git calls, ZERO syncs, ZERO locks. They write one
// file, load-errors.log, and only when a repository can't be loaded.

const fs = require('fs');
const os = require('os');
const path = require('path');
const additionsLib = require('./additions');
const configLib = require('./config');
const convert = require('./convert');
const { contextOf } = require('./cost');
const managerLib = require('./manager');
const pathsLib = require('./paths');
const resolved = require('./resolved');
const mcpServers = require('./servers');
const agents = require('./agents');
const rpcLib = require('./rpc');
const { connectionOf } = require('./connection');
const { headOf } = require('../lib/checkout');
const { parseServer } = require('../lib/openCode');
const { redactUrls } = require('../lib/remoteErrors');

const PLUGIN_ID = 'team-plugins';
const CONFIG_CHECK_MS = 1000;
const WAITING_RETRY_MS = 5000; // between two publications while another process holds a checkout
const EDIT_DELAY_MS = 300; // from the first event of a local clone to its check
const CATCH_UP_MS = 2000; // from a watcher's start until it surely watches
const STATES_DELAY_MS = 200; // from the first event of a server to the look at all of them: one start gives several
const INSTANCE_REGISTRY_KEY = Symbol.for('opencode.teamPlugins.instances');
const WATCHING_KEY = Symbol.for('opencode.teamPlugins.watching');
// What OpenCode is given, in the order it is reloaded: the kind -> its part of `ctx`, and its name in a message.
const KINDS = {
  skills: { part: 'skill', name: 'skill' },
  commands: { part: 'command', name: 'command' },
  agents: { part: 'agent', name: 'agent' },
  servers: { part: 'mcp', name: 'MCP server' },
};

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

// The local clones in use: those of the published list, and those of the temporary additions of every project.
const localDirs = (resolvedFile, additions) => {
  const { local } = resolved.readResolved(resolvedFile);
  const entries = [...(Array.isArray(local) ? local : []), ...additions.all().flatMap((record) => record.local)];
  return new Set(entries.map((entry) => entry?.dir).filter((dir) => typeof dir === 'string'));
};

// Stops watching the folders that the published list no longer names, whoever published it.
function closeLeft(watching, dirs) {
  for (const dir of [...watching.watched.keys()].filter((d) => !dirs.has(d))) {
    unwatch(watching, dir);
  }
}

// One of the open projects, any that can, tells the windows.
async function tellWindows(dataDir) {
  await instancesOf(dataDir).find((entry) => entry.canEmit())?.emit();
}

// Each open project reads the local clones again; then one of them, any that can, tells the windows. moved: tell them in
// any case, as a clone's commit moved and its marks with it.
async function checkAll(dataDir, moved = false) {
  const changed = await inInstances(dataDir, (entry) => entry.check());
  if (moved || changed.includes(true)) {
    await tellWindows(dataDir);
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

// idsOnly: for skills, whose label is no name that another can take.
function namesFromList(list, { idsOnly = false } = {}) {
  const out = new Set();
  if (!Array.isArray(list)) {
    return out;
  }
  for (const listed of list) {
    const item = Array.isArray(listed) ? listed[0] : listed; // a server can be listed as [name, config]
    if (typeof item === 'string' && item) {
      out.add(item);
    } else if (item && typeof item === 'object') {
      if (typeof item.name === 'string' && item.name && !(idsOnly && item.id)) {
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
// projectDir is the folder as it was asked for; OpenCode names the project's own, real folder apart.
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
  // Each spelling of a folder has its own instance: they share the project's choices.
  const projectFolder = String(ctx?.location?.project?.directory || projectDir);
  const projectKey = pathsLib.projectKey(projectFolder);
  const managedDir = options.managedDir;
  const additions = options.additions || additionsLib.open(dataDir); // the temporary additions of this server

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
      projectKey,
      projectDir,
      builtins,
      env,
      home,
      platform,
      managedDir,
      additions: additions.of(projectKey), // read anew: a late transform finds what is there now
    });
    // where team files are read from, which a team agent may open without a question
    state.folders = [paths.snapshotsDir, ...state.dirs];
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

  // What the last run of each kind's transform worked with. key: the text of the list it had (keyOf), null before the first run.
  // items: what OpenCode took of it, and refused: what it didn't, as { repoKey, id }. Only that transform writes them: `state`
  // is refreshed by any of them, so it doesn't say what another kind was given.
  const given = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, { key: null, items: [], refused: [] }]));
  const asked = {}; // kind -> the key at its last reload, until its transform runs: that of the servers isn't awaited
  const failed = new Set(); // the kinds to reload though nothing changed: their last reload failed, or a user asks again
  let givenServers = []; // the team servers of the last run of the transform, to tell which of them run
  const leftOut = new Set(); // the names of the servers that the next run of the transform passes over, to start them again
  const refOf = ({ repoKey, id }) => ({ repoKey, id });
  // With what names it: the catalog may not have it any more while it still runs. `context`: what this version adds to each
  // request.
  const loadedOf = (item) => {
    const { repoKey, id, kind, name, openCodeName, label, repoName, pluginId, pluginName } = item;
    return { repoKey, id, kind, name, openCodeName, ...(label ? { label } : {}), repoName, pluginId, pluginName, context: contextOf(item) };
  };

  // The path counts: a skill moved with the same text would lose its other files. So does the order. A server is as it is
  // written, without the values of its variables.
  const textOf = (items) => items
    .map((item) => [item.repoKey, item.id, item.kind, item.openCodeName, item.label, item.description, item.body, item.file, item.agent, item.server, item.autoinvoke]);
  // What a kind should have now. The rules of an agent also name the folders.
  const keyOf = (kind) => JSON.stringify([kind === 'agents' ? state.folders : null, textOf(state.active[kind])]);
  // What else the windows show of a project: also an item that isn't ticked, or a clone that can't be loaded any more.
  const shownText = () => JSON.stringify([state.listed, state.failed, textOf(state.active.rules)]);

  refreshLocalState();
  let told = shownText(); // as the windows were last told
  let applied = loadedGeneration(); // the generation OpenCode's skills and commands were last loaded from

  // -1 when a managed repository is missing from what was loaded: the next reload then tries again. A local clone is looked at
  // by `check` instead.
  function loadedGeneration() {
    return state.failed.some((f) => !f.local) ? -1 : state.generation;
  }

  let rpcRegistration = null;
  let managerInstance = null;
  // Set by the cleanup. Whatever was queued or under way then (a reload, a timer's work, a sync) can still go on: each step
  // that asks something of OpenCode, tells the windows or starts to follow something looks at this first.
  let ended = false;
  const registry = getInstanceRegistry();
  const instanceEntry = {
    dataDir: path.resolve(dataDir),
    reload: (force) => reload(force),
    check: () => check(),
    retryRefused: () => retryRefused(),
    retryServer: (ref) => retryServer(ref),
    canEmit: () => Boolean(rpcRegistration?.events),
    emit: () => emitStateChanged(state.generation),
    runningServers: () => runningServers(),
    log: options.log,
  };

  const inAllInstances = (change) => inInstances(instanceEntry.dataDir, change);

  async function emitStateChanged(generation) {
    if (ended) {
      return;
    }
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
    if (configTimer || ended) {
      return;
    }
    let last = message;
    configTimer = setInterval(() => {
      const { ok, error } = store.read(projectKey);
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
    if (waitingTimer || ended) {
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
    if (ended) {
      return;
    }
    let watching = watchingMap().get(instanceEntry.dataDir);
    if (!watching) {
      watching = { watched: new Map(), users: new Set(), editTimer: null, edited: false, catchUpTimer: null };
      watchingMap().set(instanceEntry.dataDir, watching);
    }
    watching.users.add(instanceEntry);
    const dirs = localDirs(paths.resolvedFile, additions);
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
      closeLeft(watching, localDirs(paths.resolvedFile, additions));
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

  // What OpenCode says of this project's team servers (connection.js), in the order they were given; [] when it can't be told.
  async function connections() {
    if (givenServers.length === 0) {
      return [];
    }
    try {
      const { data } = await ctx.mcp.list();
      const statuses = new Map(data.map((s) => [s.name, s.status]));
      return givenServers.flatMap((server) => {
        const connection = connectionOf(statuses.get(server.name));
        return connection ? [{ ...refOf(server), ...connection }] : [];
      });
    } catch {
      options.log?.('cannot read the states of the MCP servers');
      return [];
    }
  }

  // Tells the windows when a server's state changes. OpenCode says so by an event, to the instances of all projects: each
  // keeps its own.
  let serverEvents = null; // the iterator of the subscription
  let statesTimer = null;
  let sentStates = ''; // what the windows were last told, as a text; null once a window was answered something else
  function followStates() {
    if (ended || statesTimer) {
      return; // later events don't move the look back: a server that keeps changing would never have one
    }
    statesTimer = setTimeout(async () => {
      statesTimer = null;
      const states = JSON.stringify(await connections());
      if (!ended && states !== sentStates) {
        sentStates = states;
        emitStateChanged(state.generation);
      }
    }, options.statesDelayMs || STATES_DELAY_MS);
    statesTimer.unref?.();
  }

  // The states for a window that asks. They aren't what all windows know, so never the new baseline. But one that differs
  // from it, as `starting` in the middle of a new try, has the next look tell them, though it finds what was sent before.
  async function answeredStates() {
    const found = await connections();
    if (JSON.stringify(found) !== sentStates) {
      sentStates = null;
    }
    return found;
  }

  function watchServers() {
    if (ended || serverEvents || !ctx?.event?.subscribe) {
      return;
    }
    const lost = () => options.log?.('cannot follow the states of the MCP servers');
    let events;
    try {
      events = ctx.event.subscribe({ types: ['mcp.status.changed'] })[Symbol.asyncIterator]();
    } catch {
      lost();
      return;
    }
    serverEvents = events;
    (async () => {
      try {
        for (let next = await events.next(); !next.done; next = await events.next()) {
          const { location, data } = next.value || {};
          if (location?.directory === ctx.location?.directory && givenServers.some((s) => s.name === data?.server)) {
            followStates();
          }
        }
      } catch {
        lost();
      }
      serverEvents = null; // the next call subscribes again
    })();
  }

  function unwatchServers() {
    clearTimeout(statesTimer);
    Promise.resolve(serverEvents?.return?.()).catch(() => {});
  }

  // Leaves a server that failed, or needs a sign-in, out of one run of the transform and gives it again in the next, which
  // starts it: a reload alone doesn't. The transform decides when that is, as nothing says when a reload runs it. Returns
  // whether it was such a server. It must not throw: `inInstances` logs messages.
  async function retryServer(ref) {
    const isIt = (one) => one.repoKey === ref.repoKey && one.id === ref.id;
    const found = (await connections()).find(isIt);
    const server = givenServers.find(isIt);
    if (!server || (found?.status !== 'failed' && found?.status !== 'needs_auth')) {
      return false;
    }
    leftOut.add(server.name); // not its id, which starts with the repository's name: that run can already read a new one
    reloadServers();
    return true;
  }

  // After a call that manages plugins. Only the desktop part makes one: a command-line session, which can receive `reload`
  // alone, never gets a watcher, a timer or a subscription.
  async function followed(pending) {
    watchServers(); // before the answer is there, or a change between the two is lost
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
      return givenServers.filter((s) => connected.has(s.name)).map((s) => ({ ...s, project: projectKey }));
    } catch {
      return [];
    }
  }

  // Those of every project of the process, one entry for each project and server.
  async function allRunningServers() {
    const found = (await Promise.all(instancesOf(instanceEntry.dataDir).map((entry) => entry.runningServers()))).flat();
    const byId = new Map();
    for (const server of found) {
      const key = JSON.stringify([server.project, server.id]);
      if (server.usesPluginRoot || !byId.has(key)) {
        byId.set(key, server);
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
        additions,
        onStateChanged: async (generation) => {
          // each project reloads only what differs for it
          await inAllInstances((entry) => entry.check());
          // what a sync published is told also when its own project ended meanwhile, by another one
          await (ended ? tellWindows(instanceEntry.dataDir) : emitStateChanged(generation));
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

  // force: every kind. Else what `check` does, when the list is another one or something failed.
  function reload(force = false) {
    return inTurn(async () => {
      if (ended) {
        return { reloaded: false, generation: applied };
      }
      closeLeftClones();
      const manifest = resolved.readResolved(paths.resolvedFile);
      if (!force && failed.size === 0 && manifest.generation === applied) {
        return { reloaded: false, generation: applied };
      }
      const { generation } = refreshLocalState();
      await giveToOpenCode(Object.keys(KINDS).filter((kind) => force || isBehind(kind)));
      if (force) {
        told = shownText(); // whoever forces it tells the windows
      }
      return { reloaded: true, generation };
    });
  }

  // Whether OpenCode has another list of a kind than it should. A list that it was already asked to take isn't asked for again,
  // and the first run of a transform, which comes after `setup`, reads the list as it is then.
  function isBehind(kind) {
    if (!ctx?.[KINDS[kind].part]?.reload) {
      return false;
    }
    const had = given[kind].key;
    const key = keyOf(kind);
    return failed.has(kind) || (had !== null && key !== had && key !== asked[kind]);
  }

  // A sync that the user asks for gives once more what OpenCode refused. Nothing else does: it would be refused at each check.
  function retryRefused() {
    for (const kind of Object.keys(KINDS)) {
      if (given[kind].refused.length > 0) {
        failed.add(kind);
      }
    }
  }

  async function giveToOpenCode(kinds) {
    for (const kind of kinds) {
      failed.add(kind); // one that fails stops here: those after it are tried again too
    }
    for (const kind of kinds.filter((k) => k !== 'servers')) {
      if (ended) {
        return;
      }
      asked[kind] = keyOf(kind);
      await ctx?.[KINDS[kind].part]?.reload?.();
      failed.delete(kind);
    }
    applied = loadedGeneration();
    if (kinds.includes('servers')) {
      reloadServers();
    }
  }

  // Not awaited: it lasts until every new server has started or failed. OpenCode runs overlapping reloads in turn. Its error
  // is not logged: it can hold a server's command line, with the values of its variables.
  function reloadServers() {
    if (ended) {
      return;
    }
    const onError = () => {
      failed.add('servers');
      options.log?.('cannot reload the MCP servers');
    };
    asked.servers = keyOf('servers');
    failed.delete('servers');
    try {
      Promise.resolve(ctx?.mcp?.reload?.()).catch(onError);
    } catch {
      onError();
    }
  }

  // Reads the list and the local clones again, and reloads only the kinds that differ for this project; a rule is read at each
  // message. The generation counts as loaded, or the `reload` that every window sends next would do it all again. Returns
  // whether the settings page has something new to show.
  function check() {
    return inTurn(async () => {
      if (ended) {
        return false;
      }
      closeLeftClones();
      refreshLocalState();
      const kinds = Object.keys(KINDS).filter(isBehind);
      await giveToOpenCode(kinds);
      const shown = shownText();
      const news = kinds.length > 0 || shown !== told;
      told = shown;
      return news;
    });
  }

  // No error may leave a transform: OpenCode 2.6.7 then runs none of this project's any more, whatever is reloaded, and says
  // nothing.
  // The names that OpenCode has already, and the state that follows from them.
  function readNames(kind, editor) {
    if (typeof editor?.list !== 'function') {
      return;
    }
    try {
      builtins[kind] = namesFromList(editor.list(), { idsOnly: kind === 'skills' });
      refreshLocalState();
    } catch {
      options.log?.(`cannot read the ${KINDS[kind].name}s of OpenCode`); // the state stays as it was: the next check looks again
    }
  }

  // Gives the items of a kind, and notes which OpenCode took. give(item): false for one that isn't given. An error isn't
  // logged: it can hold the values of a server's variables.
  function giveItems(kind, give) {
    const next = { key: keyOf(kind), items: [], refused: [] };
    for (const item of state.active[kind]) {
      try {
        if (give(item) !== false) {
          next.items.push(loadedOf(item));
        }
      } catch {
        next.refused.push(refOf(item));
        options.log?.(`cannot add the ${KINDS[kind].name} ${item.openCodeName}`);
      }
    }
    given[kind] = next;
    asked[kind] = null;
  }

  if (ctx?.skill?.transform) {
    await ctx.skill.transform((editor) => {
      readNames('skills', editor);
      giveItems('skills', (skill) => {
        editor.add({
          id: skill.openCodeName,
          name: skill.label || skill.openCodeName,
          description: skill.description,
          content: skill.body,
          path: path.resolve(skill.file),
          ...(skill.autoinvoke === false ? { autoinvoke: false } : {}), // listed, but not offered to the model
        });
      });
    });
  }

  if (ctx?.command?.transform) {
    await ctx.command.transform(({ add }) => {
      giveItems('commands', (cmd) => {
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
      });
    });
  }

  // What was given to each team agent, by its name: `own`, the rules of its file, and `given`, with the folders.
  let teamRules = new Map();
  let withoutRules = new Set(); // the team agents that OpenCode has, and whose rules it didn't take: their messages fail
  const bothPaths = (folder) => [folder, realPath(folder)];
  function giveAgent(editor, item, folders) {
    const { agent } = item;
    editor.update(item.openCodeName, (draft) => {
      const own = agents.fileRules(agent.permissions, home);
      const rules = agents.allowFolders({ defaults: draft.permissions, rules: own, folders, platform });
      draft.permissions.push(...rules.map((r) => ({ ...r })));
      teamRules.set(item.openCodeName, { ref: refOf(item), own, given: rules, folders });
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
      readNames('agents', editor);
      teamRules = new Map();
      withoutRules = new Set();
      const folders = [...new Set(state.folders.flatMap(bothPaths))];
      giveItems('agents', (item) => {
        const name = item.openCodeName;
        if (editor.get?.(name)) {
          return false; // one that is there already is left alone: `update` would merge the two
        }
        try {
          giveAgent(editor, item, folders);
        } catch (err) {
          teamRules.delete(name);
          withoutRules.add(name); // before `remove`, which can fail too: it may be there with a part of its rules
          editor.remove?.(name);
          if (!editor.get?.(name)) {
            withoutRules.delete(name);
          }
          throw err;
        }
        return true;
      });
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
      if (ended) {
        throw new Error('this project was loaded again'); // rather than answer without them
      }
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
    for (const [name, { ref, own, given: first, folders }] of teamRules) {
      try {
        if (!editor.get || editor.get(name)) {
          editor.update(name, (draft) => {
            // decided again with the user's rules in the list: a folder that they deny stays denied
            const defaults = agents.without(draft.permissions, first);
            agents.appendBeforeDenials(draft.permissions, agents.allowFolders({ defaults, rules: own, folders, platform }));
          });
        }
      } catch {
        withoutRules.add(name);
        given.agents.items = given.agents.items.filter(({ repoKey, id }) => repoKey !== ref.repoKey || id !== ref.id);
        given.agents.refused.push(ref);
        options.log?.(`cannot put the permissions of the team agent ${name} after yours`);
      }
    }
  }

  if (ctx?.session?.hook) {
    await ctx.session.hook('context', async (input) => {
      // a team agent never runs under the user's rules alone: only its message fails, and the next one tries again
      const error = await addRulesAgain();
      if (error && teamRules.has(input?.agent)) {
        throw new Error(`The permissions of the team agent ${input.agent} can't be applied: ${error.message}`);
      }
      if (withoutRules.has(input?.agent)) {
        throw new Error(`The permissions of the team agent ${input.agent} can't be applied: OpenCode refused them. Sync now tries again`);
      }
      if (!input || !Array.isArray(input.system)) {
        return;
      }
      for (const rule of state.active.rules) {
        input.system.push({ type: 'text', text: rule.body });
      }
    });
  }

  // The variables are replaced here, in memory, with those of this process.
  if (ctx?.mcp?.transform) {
    let lastShown = '';
    await ctx.mcp.transform((editor) => {
      readNames('servers', editor);
      const set = [];
      let passedOver = false;
      giveItems('servers', (item) => {
        // one of the user's or the project's: never replaced
        if (editor.get(item.openCodeName)) {
          return false;
        }
        const pluginDir = mcpServers.pluginDirOf(item.file);
        const { server } = mcpServers.expandServer(item.server, { env, pluginDir, projectDir, home });
        if (parseServer(server).error) {
          return false; // an empty address, say
        }
        // it stays among those given: its row would else say `not loaded in this project` for a moment
        if (leftOut.delete(item.openCodeName)) {
          passedOver = true;
        } else {
          editor.set(item.openCodeName, server);
        }
        const { repoKey, id, openCodeName: name } = item;
        set.push({ repoKey, id, name, usesPluginRoot: mcpServers.usesPluginRoot(item.server) });
        return true;
      });
      givenServers = set;
      leftOut.clear(); // one that is gone by now
      if (passedOver) {
        queueMicrotask(reloadServers); // not from inside the transform
      }
      // a reload isn't awaited: the windows can have asked before this run
      const shown = JSON.stringify([given.servers.items, given.servers.refused, [...builtins.servers]]);
      if (shown !== lastShown) {
        lastShown = shown;
        emitStateChanged(state.generation);
      }
    });
  }

  if (ctx?.rpc?.register) {
    const handlers = rpcLib.createRpcHandlers({
      projectKey,
      getManager,
      reload,
      retryServer: async (ref) => ({ retried: (await inAllInstances((entry) => entry.retryServer(ref))).filter(Boolean).length }),
      getContextInfo: async () => ({
        connections: await answeredStates(), // first: what follows is read after it, as one
        project: projectKey,
        directory: projectFolder,
        projectDir,
        builtins,
        failedRepos: state.failed,
        // a rule is read at each message
        loadedItems: [...Object.values(given).flatMap((one) => one.items), ...state.active.rules.map(loadedOf)],
        // whether OpenCode took every kind that it has a transform for once
        delivered: Object.entries(KINDS).every(([kind, { part }]) => !ctx?.[part]?.transform || given[kind].key !== null),
        refusedItems: Object.values(given).flatMap((one) => one.refused),
        shadowedItems: state.shadowed,
      }),
    });
    const { syncNow } = handlers;
    handlers.syncNow = async (input, ...rest) => {
      if (!input?.startup && !input?.timed) {
        await inAllInstances((entry) => entry.retryRefused());
      }
      return syncNow(input, ...rest);
    };
    for (const [method, handler] of Object.entries(handlers)) {
      if (method !== 'reload') {
        handlers[method] = (...args) => followed(handler(...args));
      }
    }
    rpcRegistration = await ctx.rpc.register(rpcLib.RPC_DEFINITION, handlers);
  }
  registry.add(instanceEntry); // last: a setup that failed leaves nothing behind

  // OpenCode ends a project's plugin by calling the function that `setup` returned, and waits for it; it looks at nothing else.
  return async () => {
    if (ended) {
      return;
    }
    ended = true;
    clearInterval(configTimer);
    clearTimeout(waitingTimer);
    unwatchServers();
    registry.delete(instanceEntry);
    stopWatching();
    try {
      await rpcRegistration?.dispose?.();
    } catch {
      // OpenCode ended it first
    }
  };
}

module.exports = {
  id: PLUGIN_ID,
  setup,
};
