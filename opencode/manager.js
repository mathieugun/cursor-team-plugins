'use strict';

// Server-side orchestration for OpenCode team plugins.
// Instantiated lazily ONLY when an RPC handler is invoked (never in CLI read-only sessions).

const fs = require('fs');
const os = require('os');
const path = require('path');
const catalog = require('../lib/catalog');
const { branchOf, headOf } = require('../lib/checkout');
const { codeOf, keyOfDisk } = require('../lib/codeVersions');
const configured = require('../lib/configured');
const contribute = require('../lib/contribute');
const { removeTree } = require('../lib/fsUtil');
const { makeGit } = require('../lib/git');
const { withLockRetry } = require('../lib/lock');
const { openCodeServerText } = require('../lib/openCode');
const pausing = require('../lib/pausing');
const polling = require('../lib/polling');
const presetActions = require('../lib/presetActions');
const { hasCredentials, openCodeResult, redactUrls, withoutCredentials } = require('../lib/remoteErrors');
const repos = require('../lib/repos');
const { findOwner } = require('../lib/selection');
const setup = require('../lib/setup');
const sync = require('../lib/sync');
const temporary = require('../lib/temporary');
const { canSyncAgain, repoCause, repoStatus, syncFailed } = require('../lib/treeModel');
const updates = require('../lib/updates');
const { readStrictly } = require('../lib/strictRead');
const additionsLib = require('./additions');
const collisions = require('./collisions');
const config = require('./config');
const convert = require('./convert');
const effective = require('./effective');
const localClones = require('./localClones');
const marksLib = require('./marks');
const pathsLib = require('./paths');
const presetsLib = require('./presets');
const resolved = require('./resolved');
const { setupView, loadedEntries } = require('./setupView');
const costLib = require('./cost');
const mcpServers = require('./servers');
const { skillId } = require('./skills');
const snapshots = require('./snapshots');

// Scripts, agents and the servers of opencode/mcp.json. Not Cursor's `mcp`, which OpenCode doesn't run.
const OPENCODE_PAUSING_KINDS = Object.freeze(['script', 'agent', 'openCodeServer']);
// What an opened file says while it waits for a review.
const USED_BEFORE = 'This version waits for your review. Until then, the version you accepted before is used.';
const NOT_USED_YET = 'This version waits for your review. It isn\'t used until you accept it.';
const WAITING_UNKNOWN = 'Whether this version waits for a review can\'t be told now.';
const MAX_REBUILD_ATTEMPTS = 3;
const NO_CATALOG = Object.freeze({
  name: '', plugins: [], folders: [], renamed: {}, presets: [], missing: true, warnings: [], problems: [],
});

function codedError(code, message) {
  const err = new Error(redactUrls(message));
  err.code = code;
  return err;
}

function readJsonOrNull(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// The code of the clone's commit, its plugins named as in the working tree: pauses are decided for the plugins of the
// tree, and a rename that isn't committed must not detach a plugin from its scripts. Plugins are matched by folder.
function withTreeNames(code, plugins, repoDir) {
  const fold = keyOfDisk(repoDir);
  const nameAt = new Map(plugins.map((p) => [fold(updates.pluginPath(p, repoDir)), p.pluginName]));
  const taken = new Set(code.plugins.map((p) => nameAt.get(fold(p.path))));
  const named = (plugin) => {
    const own = nameAt.get(fold(plugin.path));
    // the tree gives its name to the plugin of another folder: it must not pass for that one
    const id = own ?? (taken.has(plugin.id) ? `${plugin.path}:${plugin.id}` : plugin.id);
    // the tree can spell a folder in another case than git; an MCP server's id is its name, which is found as it is
    const ids = (plugins.find((p) => p.pluginName === id && fold(updates.pluginPath(p, repoDir)) === fold(plugin.path))?.children || [])
      .map((c) => c.id.slice(c.id.indexOf(':') + 1));
    const known = new Set(ids);
    const byKey = new Map(ids.map((one) => [fold(one), one]));
    const renamed = (itemId) => {
      const own = id + itemId.slice(plugin.id.length);
      return known.has(own) ? own : byKey.get(fold(own)) ?? own;
    };
    return {
      ...plugin,
      id,
      items: plugin.items.map((item) => ({ ...item, id: renamed(item.id) })),
      scripts: plugin.scripts.map((s) => (s.skill ? { ...s, skill: renamed(s.skill) } : s)),
    };
  };
  return { ...code, plugins: code.plugins.map(named) };
}

// The setup of a project, '' for the default's. One whose preset is missing runs nothing.
function setupFor(data, projectKey) {
  try {
    return setup.setupOf(data, projectKey);
  } catch {
    return { preset: { enabled: [], excluded: [] }, project: { enabled: [], excluded: [] } };
  }
}

// The ids of a setup that belong to one of `clones` (localClonesOf), brought up to date, with the name that the clone is
// published under. Only those: a choice elsewhere doesn't show as a change of the list.
function localChoices({ preset, project }, clones, merged) {
  const names = new Set(clones.map(({ entry }) => entry.repoName));
  const published = (id) => {
    const repo = repos.repoOfId(id);
    const kept = clones.find(({ aliases }) => aliases.includes(repo));
    return kept ? kept.entry.repoName + id.slice(repo.length) : id;
  };
  const now = (ids) => [...new Set(repos.normalizeIds(merged, ids).map(published))].filter((id) => names.has(repos.repoOfId(id))).sort();
  const lists = (row) => ({ enabled: now(row.enabled), excluded: now(row.excluded) });
  return { preset: lists(preset), project: lists(project) };
}

// What accepting a paused entry takes. The window shows it, so an update that arrives meanwhile is not accepted with it.
function viewKey(entry) {
  return entry?.components?.[0]?.key || '';
}

// The path in its plugin, as git spells it, of a file that is held as a script, else null: an agent that waits is listed as
// paused instead. lookup: snapshots.buildHeldLookup of what `pause` holds of the plugin.
function heldScript(lookup, pause, plugin, file) {
  const rel = lookup?.(path.relative(plugin.dir, file).split(path.sep).join('/')) ?? null;
  return rel === null || pause.agents.get(plugin.name)?.has(rel) ? null : rel;
}

const isPausedEntry = (p) => p.kind === 'script' || p.kind === 'agent' || p.kind === 'mcp';

// The question of an automatic update that waits. names: the running servers it would stop or restart.
function questionText(repoName, names) {
  const several = names.length > 1;
  return `Team plugins: an update of ${repoName} restarts the MCP server${several ? 's' : ''} ${mcpServers.listed(names)}, ` +
    `which stops what ${several ? 'they are' : 'it is'} doing.`;
}

// The selection with what the temporary additions of `records` (additions.js) supply too.
const withAdditions = (merged, eff, records) => temporary.overlay(merged, eff, records.map((record) => record.entry)).raw;

// The ids that items published or loaded earlier have now. An id starts with the name of its repository, which can change
// or go to another repository: only `repoKey` says whose item it is. Renames are followed for the unknown ids alone, as
// each one goes through the whole catalog. Returns (items) => the ids of those of an active repository.
function idsNow({ activeEntries, merged, effectives }) {
  const nameOf = new Map(activeEntries.map(({ desc }) => [desc.key, desc.name]));
  const known = new Set(effectives.flatMap(({ items }) => items.map((item) => item.id)));
  return (items) => {
    const ids = items.filter((item) => typeof item?.id === 'string' && nameOf.has(item.repoKey))
      .map(({ id, repoKey }) => `${nameOf.get(repoKey)}${id.slice(id.indexOf(':'))}`);
    return new Set([...ids.filter((id) => known.has(id)), ...repos.normalizeIds(merged, ids.filter((id) => !known.has(id)))]);
  };
}

// Whether two paths are one folder, through links too.
function sameFolder(a, b) {
  const real = (folder) => {
    try {
      return fs.realpathSync(folder);
    } catch {
      return path.resolve(folder);
    }
  };
  return real(a) === real(b);
}

// What the project loaded, with the context of the loaded version of each item (cost.js).
function loadedContextsOf({ effectives, loadedItems, currentIds }) {
  const index = new Map(effectives.flatMap(({ items }) => items.map((item) => [item.id, { item }])));
  return costLib.loadedContexts(loadedEntries({ index, loadedItems, currentIds }));
}

// Match the publication's order: local clones first, then the configured managed repositories.
function effectiveInRepositoryOrder(activeEntries, merged, selection) {
  return activeEntries.flatMap(({ desc }) =>
    effective.effectivePlugins({ plugins: merged.plugins.filter((p) => p.repoKey === desc.key), selection }));
}

// What to say under the row of a repository, '' for nothing. status: its repoStatus.
function errorText(status, lastResult) {
  if (status.kind === 'error') {
    return redactUrls(status.text.replace(/^error: /, ''));
  }
  if (status.kind === 'conflict') {
    return redactUrls(`Sync conflict in ${(lastResult.files || []).join(', ')}`);
  }
  return status.kind === 'offline' ? redactUrls(String(lastResult.message || '')) : '';
}

// What a catalog lists, to tell whether two reads of it are the same.
const listing = (cat) => JSON.stringify([cat.name, cat.plugins.map((p) => [p.name, p.children.map((c) => c.id)])]);

function createManager({
  configFile = pathsLib.configFile(),
  dataDir = pathsLib.dataDir(),
  gitPath = 'git',
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  log = () => {},
  onStateChanged = () => {},
  runningServers = async () => [], // the team servers connected in the open projects: { repoKey, id, name, usesPluginRoot }
  additions = additionsLib.open(dataDir), // the temporary additions of this server
} = {}) {
  const paths = pathsLib.storagePaths(dataDir);
  const store = config.openConfig({ file: configFile, paths });
  const run = makeGit(gitPath);
  const safeLog = (msg) => log(redactUrls(String(msg || '')));

  const syncing = new Set(); // keys of the repositories that this instance syncs now
  const lastResults = new Map(); // key -> the result of the last sync of this instance
  const waiting = new Set(); // keys of the repositories whose checkout another process holds: published once it is done
  const cachedCodes = new Map();
  const undos = new Map(); // project key -> what an Undo of its last untick in Active items needs (lib/setup.js)
  const marks = marksLib.createMarks({ seenDir: paths.seenDir, run, log: safeLog });
  let queue = Promise.resolve();

  function enqueue(fn) {
    const task = queue.then(() => fn());
    queue = task.catch((err) => {
      safeLog(`manager task failed: ${err && err.message ? err.message : err}`);
    });
    return task;
  }

  // Reads the configuration for a change: throws when it is invalid. projectKey: the project that is changed.
  function validConfig(projectKey) {
    const cfgRes = store.read(projectKey);
    if (!cfgRes.ok) {
      throw new config.ConfigInvalidError(`Invalid configuration in ${cfgRes.file}: ${cfgRes.error}`, cfgRes.file);
    }
    return cfgRes;
  }

  // Every configured repository, before it has a name: the local clones, then the managed ones.
  function configuredRepos({ parsedRepositories, config: cfg }) {
    return repos.listRepos({
      repositories: parsedRepositories,
      localRepositories: cfg.localRepositories,
      pluginsRoot: paths.root,
      storage: paths.root,
      platform,
    });
  }

  // The result of the last sync of a repository, or null. Every project's instance syncs the same clones: the state file may
  // hold a later one than this instance's.
  function lastResultOf(desc) {
    const own = lastResults.get(desc.key) || null;
    const saved = readJsonOrNull(desc.stateFile);
    return openCodeResult(typeof saved?.kind === 'string' && !(own && !(saved.at >= own.at)) ? saved : own);
  }

  // The branch that is wanted (that of the settings, else the server's default as the last sync recorded it) and the one
  // that the clone is on; '' for one that isn't known.
  function branchesOf(desc, lastResult) {
    let on = '';
    try {
      on = branchOf(headOf(desc.dir));
    } catch {
      // not known
    }
    return { on, requested: desc.branch || lastResult?.defaultBranch || '' };
  }

  async function isLocked(desc) {
    const { kind } = await sync.withCheckoutLock({ lockFile: desc.lockFile }, async () => ({ kind: 'free' }));
    return kind === 'busy';
  }

  // { catalog, error, checkout }. `checkout` is read before the catalog: a sync that comes in between makes the publication
  // start again.
  function readRepository(desc) {
    if (desc.kind === 'local') {
      if (!repos.isAbsolutePath(desc.source, platform)) {
        return { catalog: NO_CATALOG, error: `${desc.source} is not an absolute path` };
      }
      const { catalog: cat, error } = localClones.readClone(desc.dir);
      return { catalog: cat || NO_CATALOG, error };
    }
    if (!fs.existsSync(desc.dir)) {
      return { catalog: NO_CATALOG, error: '' };
    }
    try {
      const checkout = headOf(desc.dir);
      const cat = readStrictly(() => catalog.readCatalog(desc.dir, { view: 'opencode' }));
      return { catalog: cat, error: cat.error?.message || '', checkout };
    } catch (err) {
      return { catalog: NO_CATALOG, error: `Cannot read this repository's clone: ${err.message}` };
    }
  }

  async function loadCatalogsAndSelection(cfgRes) {
    const list = configuredRepos(cfgRes);
    const catalogs = new Map();
    const readErrors = new Map();
    const checkouts = new Map();
    for (const d of list.filter((one) => !one.duplicateOf)) {
      const { catalog: cat, error, checkout } = readRepository(d);
      catalogs.set(d.key, cat);
      if (checkout !== undefined) {
        checkouts.set(d.key, checkout);
      }
      if (error) {
        safeLog(`cannot read ${d.key}: ${error}`);
        readErrors.set(d.key, error);
      }
    }
    const { descs, active, merged } = await configured.nameAndMerge({
      list,
      catalogs,
      remember: (named) => configured.rememberRepoNames({
        file: paths.repoNamesFile, named, readable: (d) => catalogs.has(d.key) && !catalogs.get(d.key).missing && !catalogs.get(d.key).error, log: safeLog,
      }),
    });
    // What at least one project ticks (`lasting`), or has added temporarily: pauses and snapshots are decided on it. It is
    // never what one project gets.
    const setups = setup.allSetups(cfgRes.setup);
    const lasting = configured.selectionOfAll({ catalog: merged, setups });
    const records = additions.all();
    const rawEff = withAdditions(merged, lasting, records);
    const activeEntries = active.map((desc) => ({ desc, catalog: catalogs.get(desc.key) }));
    return { descs, activeEntries, merged, setups, setup: cfgRes.setup, rawEff, lasting, records, readErrors, checkouts };
  }

  // The pauses of one repository. Throws when git or a file of the clone can't be read.
  async function evaluateRepoPauses(desc, merged, rawEff, checkout) {
    const recordFile = pausing.recordFile(paths.root, desc.normalized);
    const prefix = `${desc.name}:`;
    const cacheFile = path.join(paths.codeCacheDir, `${desc.key}.json`);
    const workRoot = paths.incomingDir;
    const commit = pausing.commitOf(checkout);
    let committed = cachedCodes.get(desc.key);
    if (commit && committed?.commit !== commit) {
      committed = { commit, code: await pausing.codeAt({ run, repoDir: desc.dir, commit, cacheFile, workRoot }) };
      cachedCodes.set(desc.key, committed);
    }
    const plugins = merged.plugins.filter((p) => p.repoKey === desc.key);
    const loaded = await pausing.loadPauses({
      run,
      repoDir: desc.dir,
      cloneKey: desc.key,
      checkout,
      cacheFile,
      workRoot,
      recordFile,
      rawEff,
      prefix,
      kinds: OPENCODE_PAUSING_KINDS,
      cachedCode: commit ? { commit, code: withTreeNames(committed.code, plugins, desc.dir) } : null,
    });
    const decided =
      loaded.code && loaded.record
        ? pausing.pausedItems({
            code: loaded.code,
            record: loaded.record,
            eff: rawEff,
            prefix,
            kinds: OPENCODE_PAUSING_KINDS,
          })
        : { paused: new Map(), held: new Map(), agents: new Map() };
    return {
      checkout,
      commit: loaded.commit,
      code: loaded.code,
      record: loaded.record,
      recordFile,
      paused: decided.paused,
      held: decided.held,
      agents: decided.agents,
      error: '',
    };
  }

  // Repository key -> its pauses; a local clone has none. One that can't be read has no commit
  // and an `error`: the others go on without it, and nothing new of it is published. When another process holds its checkout,
  // that is why: it is `locked`, without an error. `readErrors`: the repositories whose catalog couldn't be read.
  async function evaluatePauses({
    activeEntries,
    merged,
    rawEff,
    records = [],
    readErrors,
    checkouts,
    manifest = resolved.readResolved(paths.resolvedFile),
  }) {
    const pauseByRepo = new Map();
    for (const { desc } of activeEntries.filter((e) => repos.isManaged(e.desc))) {
      const unread = async (error) => ({
        checkout: '',
        commit: '',
        code: null,
        record: null,
        recordFile: pausing.recordFile(paths.root, desc.normalized),
        paused: new Map(),
        held: new Map(),
        agents: new Map(),
        ...(error && await isLocked(desc) ? { error: '', locked: true } : { error: redactUrls(error) }),
      });
      if (readErrors.has(desc.key)) {
        pauseByRepo.set(desc.key, await unread(readErrors.get(desc.key)));
      } else if (!fs.existsSync(path.join(desc.dir, '.git'))) {
        let error = '';
        if (fs.existsSync(desc.dir)) {
          error = "This repository's clone is not a readable Git checkout";
        } else if ([manifest, ...records].some(({ items }) => items.some((item) => item?.repoKey === desc.key))) {
          error = "This repository's clone is missing";
        } // else not cloned yet, and the last sync says why
        pauseByRepo.set(desc.key, await unread(error));
      } else {
        try {
          const checkout = checkouts.get(desc.key);
          pauseByRepo.set(desc.key, await evaluateRepoPauses(desc, merged, rawEff, checkout));
        } catch (err) {
          safeLog(`cannot read ${desc.name}: ${err.message}`);
          pauseByRepo.set(desc.key, await unread(`Cannot read this repository's clone: ${err.message}`));
        }
      }
    }
    return pauseByRepo;
  }

  // The items as a publication would have them with every plugin of `plugins` on, for names and for the estimate of a change: one whose file
  // is held has its last accepted version, else it can't be loaded, nor can a paused server. Of a repository that can't be
  // verified, only what was published or added before can: the others are `unread`. effectives: those of the clones.
  async function asPublished({ activeEntries, merged, effectives, pauseByRepo, plugins }) {
    const versions = new Map(); // item id -> what classifyText says of the version that would be loaded
    const run = makeGit(gitPath);
    const { items: before, snapshots: current } = resolved.readResolved(paths.resolvedFile);
    const idsOf = idsNow({ activeEntries, merged, effectives });
    const kept = new Map(); // id -> the item as it was published, or as an addition had it
    for (const item of [...additions.all().flatMap((record) => record.items), ...before]) {
      for (const id of idsOf([item])) {
        kept.set(id, item);
      }
    }
    await Promise.all(activeEntries.map(async ({ desc }) => {
      const pause = pauseByRepo.get(desc.key);
      if (!pause || pause.locked) {
        return; // a local clone, or one that is busy for a moment
      }
      const own = plugins.filter((p) => p.repoKey === desc.key);
      if (pause.error || !pause.commit || !pause.code || !pause.record) {
        for (const child of own.flatMap((p) => p.children)) {
          versions.set(child.id, kept.has(child.id) ? keptVersion(child, kept.get(child.id)) : { supported: false, unread: true });
        }
        return;
      }
      const { paused, held, agents } = pausing.pausedItems({
        code: pause.code,
        record: pause.record,
        eff: new Map(own.map((p) => [p.name, { active: true, included: new Set(p.children.map((c) => c.id)) }])),
        prefix: `${desc.name}:`,
        kinds: OPENCODE_PAUSING_KINDS,
      });
      await Promise.all(own.flatMap((plugin) => {
        const heldKeyOf = snapshots.buildHeldLookup(held.get(plugin.name), keyOfDisk(plugin.dir));
        const folder = `${desc.key}/${snapshots.pluginFolder(plugin.pluginName)}`;
        const snapshot = typeof current?.[folder] === 'string' && path.join(paths.snapshotsDir, folder, current[folder]);
        return plugin.children.map(async (child) => {
          if (child.kind === 'mcp') {
            if (paused.has(child.id)) {
              versions.set(child.id, { supported: false });
            }
            return;
          }
          const file = convert.itemFile(child);
          const rel = file && path.relative(plugin.dir, file);
          const heldKey = file && heldKeyOf?.(rel.split(path.sep).join('/'));
          if (heldKey) {
            const found = await snapshots.acceptedFile({
              run,
              repoDir: desc.dir,
              plugin: { path: updates.pluginPath(plugin, desc.dir), heldAgents: agents.get(plugin.name) },
              record: pause.record,
              cloneKey: desc.key,
              heldKey,
              current: snapshot ? path.join(snapshot, rel) : '',
            });
            versions.set(child.id, found ? convert.classifyText(child, found.bytes.toString('utf8')) : { supported: false });
          }
        });
      }));
    }));
    return effectives.map(({ plugin, items }) => ({
      plugin,
      items: items.map((item) => (versions.has(item.id) ? { ...item, context: null, ...versions.get(item.id) } : item)),
    }));
  }

  // What classifyText says of an item of the published list, by the file that it has in the snapshot.
  function keptVersion(child, { id, kind, name, file, openCodeName }) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (kind === 'agent') {
        return convert.classifyText(child, text);
      }
      // the clone may have another name; that of a skill may be from an earlier version of this plugin
      return {
        ...(kind === 'mcp' ? {} : convert.classifyText(child, text)),
        supported: true,
        openCodeName: kind === 'skill' ? skillId({ id, name }) : openCodeName,
      };
    } catch {
      return { supported: false, unread: true };
    }
  }

  // A plugin as its folder in a snapshot has it: a paused file is missing there, or is the version accepted before.
  function pluginInSnapshot(plugin, snapshotDir) {
    const { name, children, customPaths, openCode } = catalog.readPlugin(snapshotDir, {
      fallbackName: plugin.pluginName, neutral: plugin.neutral, view: 'opencode',
    });
    return { ...plugin, customPaths, openCode, children: children.map((c) => ({ ...c, id: plugin.name + c.id.slice(name.length) })) };
  }

  // Whether what was read of a repository that seems to have no active plugin any more is right: during a checkout, a catalog
  // can be read without an error and list nothing. 'locked' when another process holds the checkout, 'changed' when the
  // catalog reads differently now that none does.
  async function confirmEmpty(desc, cat) {
    const result = await sync.withCheckoutLock({ lockFile: desc.lockFile, repo: desc.dir, log: safeLog }, async () => {
      const now = readRepository(desc);
      return { kind: !now.error && listing(now.catalog) === listing(cat) ? 'same' : 'changed' };
    });
    return result.kind === 'busy' ? 'locked' : result.kind;
  }

  // The local clones of the published list, as { entry, aliases }. One that can't be read has no name but its folder's: it
  // keeps the name it had, so that it comes back by itself, and `aliases` are the names that its ids can be written with.
  function localClonesOf({ activeEntries, readErrors, previous }) {
    const names = new Set(activeEntries.map(({ desc }) => desc.name));
    return activeEntries.filter(({ desc }) => desc.kind === 'local' && repos.isAbsolutePath(desc.source, platform)).map(({ desc, catalog: cat }) => {
      const before = readErrors.has(desc.key) && cat.missing && previous.find((e) => e?.repoKey === desc.key);
      if (!before || (before.repoName !== desc.name && names.has(before.repoName))) {
        return { entry: localClones.entryOf(desc), aliases: [] };
      }
      const aliases = [desc.name, ...(desc.formerNames || []), ...(before.formerNames || [])]
        .filter((name) => name === desc.name || !names.has(name));
      return { entry: { ...before, dir: desc.dir }, aliases };
    });
  }

  async function rebuildAndPublishUnlocked() {
    for (let attempt = 1; attempt <= MAX_REBUILD_ATTEMPTS; attempt++) {
      const cfgRes = store.read();
      if (!cfgRes.ok) {
        return {
          ok: false,
          configError: { file: cfgRes.file, message: cfgRes.error },
          generation: resolved.readResolved(paths.resolvedFile).generation,
        };
      }
      const initialRaw = cfgRes.raw;
      const { manifest: prevManifest, damaged } = resolved.readForPublication(paths.resolvedFile);
      if (damaged) {
        // It said which snapshots sessions may still use: keep them all, for 7 days from now.
        try {
          prevManifest.retired = snapshots.allAsRetired(paths.snapshotsDir);
        } catch (err) {
          throw codedError('busy', `Nothing was published: cannot list the snapshots: ${err.message}`);
        }
      }
      const {
        descs, activeEntries, merged, setups, setup: data, rawEff, lasting, records, readErrors, checkouts,
      } = await loadCatalogsAndSelection(cfgRes);
      const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, records, readErrors, checkouts, manifest: prevManifest });
      const itemsByRepo = new Map(); // repository key -> its items to publish, in order
      const current = {}; // '<repository key>/<plugin folder>' -> the id of its snapshot
      const preservedSnapshots = new Set(); // exact directories still used by kept items
      const unverifiableRepos = new Set();
      const locked = new Set(); // those whose checkout another process holds
      const seen = new Set(); // those whose lock was free
      const errors = {}; // published with the items, so that every project's instance shows them
      let stale = false;
      const keepPrevious = (desc, reason) => {
        safeLog(`keeping the previous snapshot of ${desc.name}: ${reason}`);
        unverifiableRepos.add(desc.key);
        errors[desc.key] = redactUrls(`${reason.replace(/\.$/, '')}. Its last loaded version stays active.`);
      };

      const wait = (desc) => {
        safeLog(`${desc.name} is busy in another process: its previous snapshot stays until then`);
        unverifiableRepos.add(desc.key);
        locked.add(desc.key);
      };

      for (const { desc, catalog: cat } of activeEntries.filter((e) => repos.isManaged(e.desc))) {
        const repoPause = pauseByRepo.get(desc.key);
        if (repoPause.locked) {
          wait(desc);
          continue;
        }
        if (repoPause.error) {
          keepPrevious(desc, repoPause.error);
          continue;
        }
        const plugins = merged.plugins.filter((p) => p.repoKey === desc.key && rawEff.get(p.name)?.active);
        if (plugins.length === 0) {
          const ofRepo = (item) => item?.repoKey === desc.key;
          if (prevManifest.items.some(ofRepo) || records.some((record) => record.items.some(ofRepo))) {
            const empty = await confirmEmpty(desc, cat);
            if (empty === 'changed') {
              stale = true;
              break;
            }
            if (empty === 'locked') {
              wait(desc);
            }
          }
          continue;
        }
        if (!repoPause.commit || !repoPause.code || !repoPause.record) {
          keepPrevious(desc, 'This checkout could not be verified for pausing');
          continue;
        }
        // Each plugin has its own snapshot. All are made under one checkout lock, and if one fails, the whole repository
        // keeps what it had.
        const build = async () => {
          const made = [];
          for (const p of plugins) {
            const folder = `${desc.key}/${snapshots.pluginFolder(p.pluginName)}`;
            const one = await snapshots.prepareSnapshot({
              gitPath,
              repoDir: desc.dir,
              pluginSnapshotsDir: path.join(paths.snapshotsDir, folder),
              currentId: prevManifest.snapshots?.[folder],
              plugin: {
                name: p.pluginName,
                dir: p.dir,
                path: updates.pluginPath(p, desc.dir),
                held: repoPause.held.get(p.name) || null,
                heldAgents: repoPause.agents.get(p.name) || null,
              },
              record: repoPause.record,
              cloneKey: desc.key,
              checkout: repoPause.checkout,
              recordFile: repoPause.recordFile,
              acceptedRevision: repoPause.record.revision,
            });
            if (!one.ok) {
              return one;
            }
            made.push({ name: p.name, folder, id: one.id });
          }
          return { ok: true, made };
        };
        const built = await sync.withCheckoutLock({ lockFile: desc.lockFile, repo: desc.dir, log: safeLog }, () =>
          build().catch((err) => ({ ok: false, message: err.message })),
        );
        if (built.kind === 'busy') {
          wait(desc);
          continue;
        }
        seen.add(desc.key);
        if (!built.ok) {
          if (built.stale) {
            stale = true;
            break;
          }
          keepPrevious(desc, `Cannot copy its plugins${built.message ? `: ${built.message}` : ''}`);
          continue;
        }
        const dirs = new Map(built.made.map(({ name, folder, id }) => [name, path.join(paths.snapshotsDir, folder, id)]));
        const inSnapshot = (p) => pluginInSnapshot(p, dirs.get(p.name));
        try {
          const items = readStrictly(() =>
            effective.effectivePlugins({ plugins: plugins.map(inSnapshot), selection: rawEff }).flatMap(effective.publishedItems),
          );
          // A paused server isn't published: its snapshot holds the file of the commit, which nobody accepted so. Nor is one
          // that the commit's code doesn't have, as nothing checked it.
          const checked = new Set(repoPause.code.plugins.flatMap((p) => p.items).filter((i) => i.openCode).map((i) => `${desc.name}:${i.id}`));
          itemsByRepo.set(desc.key, items.filter((item) => item.kind !== 'mcp' || (checked.has(item.id) && !repoPause.paused.has(item.id))));
        } catch (err) {
          keepPrevious(desc, `Cannot read its new snapshot: ${err.message}`);
          continue;
        }
        for (const { folder, id } of built.made) {
          current[folder] = id;
        }
      }

      if (stale) {
        safeLog(`pause state changed while building snapshots (attempt ${attempt}/${MAX_REBUILD_ATTEMPTS}); retrying`);
        continue;
      }

      // Re-check config before publishing so an older build never overwrites a newer selection.
      const latestCfg = store.read();
      if (!latestCfg.ok) {
        return {
          ok: false,
          configError: { file: latestCfg.file, message: latestCfg.error },
          generation: resolved.readResolved(paths.resolvedFile).generation,
        };
      }
      if (latestCfg.raw !== initialRaw) {
        safeLog(`configuration changed while building snapshots (attempt ${attempt}/${MAX_REBUILD_ATTEMPTS}); retrying`);
        continue;
      }

      // A repository that keeps what it had: an item unticked since then goes, one that the catalog no longer lists stays.
      // Each project's selection is worked out on a catalog of those items alone, by the same rules as for the others. An
      // addition keeps what it had there too, which resolved.json doesn't list.
      const keptCatalogs = new Map(); // repository key -> that catalog
      const keptLasting = new Map(); // repository key -> what the lasting selections have of it
      const nowIds = new Map(); // a kept item -> its ids as they are now
      const supplied = records.map(() => new Set()); // the items of the list that each addition supplies
      for (const key of unverifiableRepos) {
        const previous = new Map(); // id -> its item: of the list, or of an addition
        for (const item of [...prevManifest.items, ...records.flatMap((record) => record.items)]) {
          if (item?.repoKey === key && !previous.has(item.id)) {
            previous.set(item.id, item);
          }
        }
        const now = (id) => repos.normalizeIds(merged, [id])[0];
        const plugins = new Map();
        for (const item of previous.values()) {
          const ids = { pluginId: now(item.pluginId), id: now(item.id) };
          nowIds.set(item, ids);
          if (!plugins.has(ids.pluginId)) {
            plugins.set(ids.pluginId, { name: ids.pluginId, repoKey: key, children: [] });
          }
          plugins.get(ids.pluginId).children.push({ id: ids.id });
        }
        const kept = { ...merged, plugins: [...plugins.values()] };
        const wanted = configured.selectionOfAll({ catalog: kept, setups });
        const temporarily = records.map((record) => {
          const had = new Set(record.items.filter((item) => item.repoKey === key).map((item) => item.id));
          const { suppliers } = temporary.overlay(kept, wanted, [record.entry]); // one just added has nothing yet
          return (item) => had.has(item.id) || suppliers.has(nowIds.get(item).id);
        });
        const preserved = [...previous.values()].filter((item) => wanted.get(nowIds.get(item).pluginId)?.included.has(nowIds.get(item).id)
          || temporarily.some((has) => has(item)));
        if (preserved.length === 0) {
          continue;
        }
        keptCatalogs.set(key, kept);
        keptLasting.set(key, wanted);
        itemsByRepo.set(key, preserved);
        for (const item of preserved) {
          // A temporary item's snapshot can be missing from the last manifest or differ from its current snapshot.
          const relative = typeof item.file === 'string' ? path.relative(paths.snapshotsDir, item.file) : '';
          const [repoKey, plugin, id, file] = relative.split(path.sep);
          if (repoKey === key && plugin === snapshots.pluginFolder(item.pluginName) && id && file) {
            const folder = `${repoKey}/${plugin}`;
            current[folder] ??= id;
            preservedSnapshots.add(`${folder}/${id}`);
          }
          temporarily.forEach((has, i) => has(item) && supplied[i].add(item));
        }
      }
      const inUse = activeEntries.flatMap(({ desc }) => itemsByRepo.get(desc.key) || []);
      const temporaryNow = temporary.overlay(merged, lasting, records.map((record) => record.entry)).entries;
      temporaryNow.forEach((entry, i) => {
        const ids = new Set(entry.ids);
        for (const item of inUse) {
          if (!keptCatalogs.has(item.repoKey) && ids.has(item.id) && entry.repositories.get(item.id) === item.repoKey) {
            supplied[i].add(item);
          }
        }
      });
      // The list names only what a lasting choice has: a later process must not take an addition for one.
      const items = inUse.filter((item) => {
        const { pluginId, id } = nowIds.get(item) || item;
        return (keptLasting.get(item.repoKey) || lasting).get(pluginId)?.included.has(id);
      });

      // What the default and each project use of the list.
      const projectKeys = Object.keys(data.projects).sort();
      const allClones = localClonesOf({ activeEntries, readErrors, previous: prevManifest.local });
      const choices = ['', ...projectKeys].map((projectKey) => localChoices(setupFor(data, projectKey), allClones, merged));
      const clones = allClones.filter(({ entry }) => choices.some((one) => localClones.ticksIn(one, entry.repoName)));
      // The clones that an addition uses, with its ids there: kept with it, never in the list.
      const clonesOf = (entry) => allClones.flatMap((clone) => {
        const enabled = entry.ids.filter((id) => entry.repositories.get(id) === clone.entry.repoKey);
        const none = { enabled: [], excluded: [] };
        const { preset } = localChoices({ preset: { enabled, excluded: [] }, project: none }, [clone], merged);
        return preset.enabled.length > 0 ? [{ ...clone.entry, setups: [{ preset, project: none }] }] : [];
      });
      const usedByProject = (projectKey) => {
        const { preset, project } = setupFor(data, projectKey);
        const effIn = (cat) => configured.selectionOf({ catalog: cat, user: preset, project }).eff;
        const eff = effIn(merged);
        const keptEffs = new Map([...keptCatalogs].map(([key, cat]) => [key, effIn(cat)]));
        return {
          items: items.flatMap((item, i) => {
            const { pluginId, id } = nowIds.get(item) || item;
            return (keptEffs.get(item.repoKey) || eff).get(pluginId)?.included.has(id) ? [i] : [];
          }),
          local: localChoices({ preset, project }, clones, merged),
        };
      };

      const known = new Set(descs.map((d) => d.key));
      const retired = snapshots.retiredSnapshots({
        retired: prevManifest.retired,
        previous: prevManifest.snapshots,
        current,
        isConfigured: (key) => known.has(key),
      });
      // This replaces one file, and that is the publication: until then every session loads the previous snapshots, and what
      // was built is only a folder that nothing names.
      const written = await resolved.writeResolved(paths.resolvedFile, paths.resolvedLockFile, {
        items,
        local: clones.map(({ entry }) => entry),
        default: usedByProject(''),
        projects: Object.fromEntries(projectKeys.map((projectKey) => [projectKey, usedByProject(projectKey)])),
        snapshots: Object.fromEntries(Object.entries(current).sort(([a], [b]) => (a < b ? -1 : 1))), // compared as text
        retired,
        errors,
      });
      // a record that was removed meanwhile is in no store any more: what is written into it reaches nobody
      records.forEach((record, i) => {
        record.items = inUse.filter((item) => supplied[i].has(item));
        record.local = clonesOf(temporaryNow[i]);
      });
      const kept = Object.entries(current).map(([key, id]) => `${key}/${id}`);
      // Read again: that write can wait, and a clone of the user's may be configured inside the storage by now.
      if (store.read().ok) {
        snapshots.removeOtherSnapshots(paths.snapshotsDir, new Set([...kept, ...preservedSnapshots, ...Object.keys(retired)]), safeLog);
      }
      for (const { desc } of activeEntries) {
        // one whose lock this publication didn't need may be free again
        if (waiting.has(desc.key) && !locked.has(desc.key) && !seen.has(desc.key) && await isLocked(desc)) {
          locked.add(desc.key);
        }
      }
      waiting.clear();
      for (const key of locked) {
        waiting.add(key);
      }
      // The state may have changed without them (a sync status, a script newly paused): tell the settings page anyway.
      await onStateChanged(written.generation, { changed: written.generation !== prevManifest.generation });
      return { ok: true, generation: written.generation, waiting: [...waiting] };
    }
    throw codedError('busy', 'Repository state kept changing while updating plugin snapshots; try again');
  }

  async function rebuildAndPublish() {
    const locked = await withLockRetry({ lockFile: paths.publishLockFile, attempts: 100, delayMs: 50 }, () =>
      rebuildAndPublishUnlocked(),
    );
    if (locked.kind !== 'done') {
      throw codedError('busy', 'Another OpenCode instance is updating plugin snapshots; try again');
    }
    return locked.value;
  }

  // settings: the answer for the settings page, which stands beside no chat: the default's setup, what any project uses as
  // `published`, and nothing of what is loaded, as `loaded` is then `selected && published`. Else the answer of one project:
  // `project` is its key, `directory` its folder.
  // Each item says three things that can differ: `selected`, what the project ticked; `published`, whether the current
  // generation holds it for it; `loaded`, whether the asking project gave it to OpenCode (loadedItems: { repoKey, id }).
  // refusedItems: what OpenCode refused there, in the same form.
  // `shadowedItems`: what that project found published but left out because of its name ({ repoKey, id, collision }).
  // connections: what OpenCode says of the team servers there ({ repoKey, id, status, reason?, code? }).
  // shown: what the window's views opened themselves at (marks.js rowsToOpen).
  // delivered: whether OpenCode took every kind once. A project's answer also has `setup` and counts (setupView.js).
  async function getState({
    settings = false, project: projectKey = '', directory = '', projectDir = '', builtins = {}, failedRepos = [], loadedItems = [],
    refusedItems = [], shadowedItems = null, connections = [], shown = [], delivered = true,
  } = {}) {
    // taken before setup.json is read: a change made meanwhile must not be taken for one after it
    const lastUndo = settings ? null : undos.get(projectKey);
    const manifest = resolved.readResolved(paths.resolvedFile);
    const cfgRes = store.read(settings ? '' : projectKey);
    if (!cfgRes.ok) {
      return {
        generation: manifest.generation,
        configError: { file: cfgRes.file, message: cfgRes.error },
        configFile: cfgRes.file,
        updateIntervalMinutes: config.DEFAULT_INTERVAL_MINUTES,
        checkMs: polling.OFFLINE_RETRY_MS,
        repositories: [],
        plugins: [],
        pausedScripts: [],
      };
    }

    const catalogs = await loadCatalogsAndSelection(cfgRes);
    const { descs, activeEntries, merged, setup: data, readErrors, checkouts } = catalogs;
    const pauseByRepo = await evaluatePauses({ ...catalogs, manifest });
    const chosen = setupFor(data, settings ? '' : projectKey);
    const view = configured.selectionOf({ catalog: merged, user: chosen.preset, project: chosen.project });
    const local = settings ? [] : collisions.discoverLocalItems({ projectDir, env, home, platform });
    const summaries = await readMarks({ activeEntries, pauseByRepo, readErrors, checkouts });
    const effectives = effectiveInRepositoryOrder(activeEntries, merged, view.eff);
    // also when no pause is listed: a plugin that nobody ticks would run the versions accepted before
    const running = await asPublished({ activeEntries, merged, effectives, pauseByRepo, plugins: merged.plugins });
    const names = effective.shownNames({ published: running, effectives });
    const shownCatalog = effective.shownCatalog(merged, names);
    // read after the last wait: an addition that was removed meanwhile isn't shown
    const records = settings ? [] : additions.of(projectKey);
    const layer = temporary.overlay(shownCatalog, view.eff, records.map((record) => record.entry));
    const suppliedBy = (id) => (layer.suppliers.has(id) ? { temporary: layer.suppliers.get(id).map((entry) => entry.id) } : {});
    // whether an item should run here: ticked, or added temporarily
    const wanted = (item) => item.selected || layer.suppliers.has(item.id);

    // a name is taken in a project, by what it has and by its own files
    const chosenIds = effectives.flatMap(({ items }) => items).filter(wanted).map((item) => item.id);
    const collisionMap = settings ? new Map()
      : effective.runningNames({ published: running, effectives, own: { builtins, local } }).taken(view.eff, layer.entries, chosenIds);
    const currentIds = idsNow({ activeEntries, merged, effectives });
    const used = resolved.usedBy(manifest, settings
      ? [manifest.default, ...Object.values(manifest.projects)]
      : [resolved.setupInList(manifest, projectKey)]);
    const published = currentIds([used, ...records].flatMap((one) => [...one.items, ...localClones.readAll(one.local, paths.root).items]));
    const loaded = currentIds(settings ? [] : loadedItems);
    const refused = currentIds(settings ? [] : refusedItems);
    const shadowedHere = settings ? null : shadowedItems;
    const shadowed = new Map((shadowedHere || []).flatMap((item) => [...currentIds([item])].map((id) => [id, item.collision])));
    // `ref`: the server as the project was given it, which `retryServer` takes.
    const connected = new Map((settings ? [] : connections).flatMap(({ repoKey, id, ...connection }) =>
      [...currentIds([{ repoKey, id }])].map((now) => [now, { ...connection, ref: { repoKey, id } }])));
    // Why a published item isn't loaded is what the project found in the snapshots: the winner can be gone from the clones, or
    // not be published yet. For the others, what is ticked in the clones tells what is coming.
    const collisionOf = (item) => {
      const { id } = item;
      const left = shadowedHere && wanted(item) && published.has(id) && !loaded.has(id);
      return (left ? shadowed : collisionMap).get(id) || null;
    };
    // also for an item that can't be loaded any more: its previous version may still be published and loaded
    const statesOf = ({ id, selected }) => ({
      selected,
      published: published.has(id),
      loaded: settings ? selected && published.has(id) : loaded.has(id),
      ...(refused.has(id) ? { refused: true } : {}),
    });

    const pluginCountsByRepo = new Map();
    for (const plugin of merged.plugins) {
      pluginCountsByRepo.set(plugin.repoKey, (pluginCountsByRepo.get(plugin.repoKey) || 0) + 1);
    }

    const repositories = descs
      .filter((d) => !d.duplicateOf)
      .map((d) => {
        const pause = pauseByRepo.get(d.key);
        const lastResult = lastResultOf(d);
        const busy = pause?.locked || waiting.has(d.key);
        // A failure without a repository is that of the whole list.
        const readError = pause?.locked ? '' : pause?.error || readErrors.get(d.key) || manifest.errors?.[d.key]
          || (settings ? [] : failedRepos).filter((f) => f.repoKey === d.key || f.repoKey === '').map((f) => `Not loaded in this project: ${f.message}`)[0] || '';
        const link = readError ? { message: readError } : null; // said as that of a link: the row keeps the sync's failure too
        const status = repoStatus(d, { syncing: syncing.has(d.key), link, lastResult: busy ? { kind: 'busy' } : lastResult });
        // what the last sync said, which a running one doesn't take away: a row of Needs attention goes by it
        const cause = repoCause(d, { link, lastResult });
        const { on, requested } = repos.isManaged(d) ? branchesOf(d, lastResult) : {};
        const elsewhere = Boolean(on && requested && on !== requested);
        return {
          key: d.key,
          name: d.name,
          local: d.kind === 'local',
          ...(d.kind === 'local' ? { path: d.source } : { url: withoutCredentials(d.url) }),
          branch: d.branch || '',
          ...(elsewhere ? { onBranch: on, requestedBranch: requested } : {}),
          // what was up to date is the branch that isn't wanted any more
          ...(elsewhere && status.kind === 'ok'
            ? { kind: 'pending', text: 'waiting to switch' }
            : { kind: status.kind, text: status.kind === 'error' ? 'error' : status.text }),
          problem: status.problem,
          error: errorText(cause ? repoStatus(d, { link, lastResult }) : status, lastResult),
          cause,
          again: canSyncAgain(d, lastResult),
          syncFailed: syncFailed(d, lastResult),
          syncing: syncing.has(d.key),
          syncedAt: sync.syncedAtOf(lastResult) || null,
          ...(status.kind === 'waiting' && lastResult.items ? { restarts: lastResult.items.map((i) => i.name) } : {}),
          pluginCount: pluginCountsByRepo.get(d.key) || 0,
          missing: !fs.existsSync(d.dir),
          updates: summaries.has(d.key) ? { ...summaries.get(d.key).counts, head: summaries.get(d.key).git.head } : null,
        };
      });

    const pausedScripts = [];
    const pausedByPlugin = new Map();
    const pausedRows = new Map(); // the id of a paused agent or server -> what its row needs
    for (const { desc } of activeEntries) {
      const repoPause = pauseByRepo.get(desc.key);
      if (!repoPause) {
        continue;
      }
      // every one in the settings page, where all can be reviewed; those of the project beside its chat
      const paused = settings || !repoPause.code || !repoPause.record ? repoPause.paused : pausing.pausedItems({
        code: repoPause.code, record: repoPause.record, eff: layer.raw, prefix: `${desc.name}:`, kinds: OPENCODE_PAUSING_KINDS,
      }).paused;
      for (const entry of paused.values()) {
        if (entry.kind === 'agent' || entry.kind === 'mcp') {
          pausedRows.set(entry.id, { id: entry.id, componentKey: viewKey(entry), reason: entry.reason });
        }
        if (entry.kind !== 'script') {
          continue;
        }
        const row = {
          id: entry.id,
          componentKey: viewKey(entry),
          repoKey: desc.key,
          repoName: desc.name,
          pluginId: entry.plugin,
          pluginName: entry.pluginName,
          rel: entry.rel,
          name: entry.name,
          reason: entry.reason,
          skill: entry.skill || null,
        };
        pausedScripts.push(row);
        if (!pausedByPlugin.has(entry.plugin)) {
          pausedByPlugin.set(entry.plugin, []);
        }
        pausedByPlugin.get(entry.plugin).push(row);
      }
    }

    const plugins = effectives.map(({ plugin, items: all }) => {
      const eff = view.eff.get(plugin.name);
      const pluginPaused = pausedByPlugin.get(plugin.name) || [];
      // The item's own file is a script that isn't accepted (an executable command), found as the snapshots do: accepting it is
      // what publishes it. A script of an unticked skill is held without being listed as paused: `heldSkill` names that skill.
      const repoPause = pauseByRepo.get(plugin.repoKey);
      const heldLookup = snapshots.buildHeldLookup(repoPause?.held.get(plugin.name), keyOfDisk(plugin.dir));
      const relIn = (dir, file) => path.relative(dir, file).split(path.sep).join('/');
      const heldOf = (item) => {
        const rel = heldScript(heldLookup, repoPause, plugin, item.file);
        if (rel === null) {
          return { held: false };
        }
        if (pluginPaused.some((s) => s.rel === rel)) {
          return { held: true };
        }
        const pluginPath = updates.pluginPath(plugin, activeEntries.find(({ desc }) => desc.key === plugin.repoKey).desc.dir);
        const file = pluginPath ? `${pluginPath}/${rel}` : rel;
        const skill = repoPause.code.plugins.flatMap((p) => p.scripts).find((s) => s.file === file)?.skill;
        return { held: true, ...(skill ? { heldSkill: path.posix.basename(skill) } : {}) };
      };
      const summary = summaries.get(plugin.repoKey);
      const localId = (id) => id.slice(id.indexOf(':') + 1);
      const withFile = new Set(plugin.children.filter((c) => c.file).map((c) => c.id));
      const pausedOf = (id) => (pausedRows.has(id) ? { paused: pausedRows.get(id) } : {});
      // a ticked agent that is held and doesn't wait: what is wrong is only seen in git, not in the files on this disk
      const unusableInGit = (item) => item.kind === 'agent' && !pausedRows.has(item.id) && wanted(item) &&
        repoPause?.agents.get(plugin.name)?.has(heldLookup(relIn(plugin.dir, item.file)));
      // The variables that a ticked server names and that aren't set here: their names, never a value. An unticked one says
      // nothing, as a warning opens its rows.
      const unset = (item) => {
        if (item.kind !== 'mcp' || !wanted(item)) {
          return [];
        }
        const { server } = plugin.children.find((c) => c.id === item.id).openCode;
        const { missing } = mcpServers.expandServer(server, { env, pluginDir: plugin.dir, projectDir, home });
        return missing.length > 0
          ? [`${mcpServers.listed(missing)} ${missing.length > 1 ? 'aren\'t' : 'isn\'t'} set where OpenCode runs`]
          : [];
      };
      const items = all.filter((item) => item.supported).map((item) => ({
        id: item.id,
        ...(item.state ? { state: item.state } : {}),
        ...pausedOf(item.id),
        mark: summary?.marks.get(localId(item.id)) || null,
        last: marksLib.lastOf(summary, localId(item.id)),
        kind: item.kind,
        name: names.get(item.id) || item.name,
        description: item.description,
        ...statesOf(item),
        ...suppliedBy(item.id),
        ...(loaded.has(item.id) && connected.has(item.id) ? { connection: connected.get(item.id) } : {}),
        ...heldOf(item),
        collision: collisionOf(item),
        warnings: [
          ...item.warnings,
          ...unset(item),
          ...(unusableInGit(item)
            ? ['It isn\'t loaded: in git, its OpenCode version has another path than its agent (capitals count), or can\'t be used']
            : []),
        ],
        openable: withFile.has(item.id),
      }));
      const unsupported = all.filter((item) => !item.supported).map((item) => ({
        id: item.id,
        kind: item.kind,
        name: names.get(item.id) || item.name,
        ...statesOf(item),
        ...suppliedBy(item.id),
        ...(item.state ? { state: item.state } : {}),
        reason: item.reason,
        openable: withFile.has(item.id),
        ...pausedOf(item.id),
      }));
      // What was chosen, not what adds up: items ticked one by one never make a ticked plugin. The project's choice on the
      // plugin goes before the preset's.
      const whole = !view.project.disabled.includes(plugin.name)
        && (view.project.enabled.includes(plugin.name) || view.user.enabled.includes(plugin.name));
      const checked = whole && plugin.children.every((c) => eff.included.has(c.id));
      const indeterminate = !checked && (whole || eff.included.size > 0);
      const collisionCount = items.filter((i) => i.collision !== null).length;
      // as a folder of files in Cursor: new when all of it is, updated when anything in it is marked
      const mark = items.length > 0 && items.every((i) => i.mark === 'new') ? 'new'
        : items.some((i) => i.mark) ? 'updated' : null;
      return {
        mark,
        last: marksLib.lastOf(summary, plugin.pluginName),
        id: plugin.name,
        name: plugin.pluginName,
        displayName: plugin.displayName || plugin.pluginName,
        description: plugin.description || '',
        repoKey: plugin.repoKey,
        repoName: plugin.repo,
        whole,
        checked,
        indeterminate,
        pausedCount: pluginPaused.length + [...items, ...unsupported].filter((i) => i.paused).length,
        collisionCount,
        items,
        pausedScripts: pluginPaused,
        unsupported,
      };
    });

    const state = {
      generation: manifest.generation,
      configError: null,
      configFile: cfgRes.file,
      project: settings ? null : {
        key: projectKey,
        directory,
        preset: { id: chosen.preset.id, name: chosen.preset.name },
        followsDefault: !data.projects[projectKey]?.presetId,
        home: Boolean(directory) && sameFolder(directory, home), // OpenCode opens an unsent chat there by itself
        choices: { enabled: [...chosen.project.enabled], excluded: [...chosen.project.excluded] }, // as written
      },
      updateIntervalMinutes: polling.normalizeIntervalMinutes(cfgRes.config.updateIntervalMinutes), // the one in use
      syncMs: descs.some(repos.isManaged) ? polling.pollDelayMs(cfgRes.config.updateIntervalMinutes) : 0,
      checkMs: polling.OFFLINE_RETRY_MS,
      waiting: [...waiting],
      repositories,
      plugins,
      pausedScripts,
      presets: presetsLib.library({
        data, merged, entries: activeEntries, usable: presetsLib.usableIn(effectives), contexts: costLib.contextsOf(effectives),
      }),
    };
    if (settings) {
      // while no project has anything, nor the default: the page says where to choose. A project that was reset keeps its record.
      const isEmpty = (row) => !row.presetId && row.enabled.length === 0 && row.excluded.length === 0;
      const nothing = [chosen.preset, ...Object.values(data.projects)].every(isEmpty) && additions.all().length === 0;
      state.start = (repositories.length === 0 && 'repository') || (nothing ? 'choose' : '');
    } else {
      const offered = setup.offeredUndo(lastUndo, { key: projectKey, setup: chosen, catalog: shownCatalog });
      if (lastUndo && !offered && undos.get(projectKey) === lastUndo) {
        undos.delete(projectKey);
      }
      const saves = delivered && layer.entries.length > 0 ? presetsLib.savings({
        published: running,
        loaded: loadedContextsOf({ effectives, loadedItems, currentIds }),
        own: { builtins, local },
      }, layer) : new Map();
      const panel = setupView({
        onlyPreset: data.presets.length === 1,
        state,
        merged: shownCatalog,
        preset: { id: chosen.preset.id, name: chosen.preset.name, ...view.user },
        followsDefault: state.project.followsDefault,
        choices: view.project,
        loadedItems,
        currentIds,
        delivered,
        failedRepos,
        waiting: state.waiting,
        undo: offered ? { id: offered.currentId, label: offered.label } : null,
        temporary: { ...layer, scope: additionsLib.scopeText(directory), paused: pausedRows, loaded, saves },
      });
      state.start = panel.start;
      state.setup = panel.setup;
      state.repositories = state.repositories.map((r) => ({ ...r, counts: panel.counts?.repos.get(r.key) || null }));
      state.plugins = state.plugins.map((p) => ({ ...p, counts: panel.counts?.plugins.get(p.id) || null }));
    }
    return { ...state, ...marksLib.rowsToOpen(state, shown) };
  }

  // Repository key -> the marks of each active repository that has any to give. One that git is at work in, or whose
  // marks can't be read now, keeps those read last.
  async function readMarks({ activeEntries, pauseByRepo, readErrors, checkouts }) {
    const out = new Map();
    await Promise.all(activeEntries.map(async ({ desc, catalog: cat }) => {
      const pause = pauseByRepo.get(desc.key);
      const managed = repos.isManaged(desc);
      let summary = null;
      if (managed && (readErrors.has(desc.key) || pause?.locked || pause?.error || waiting.has(desc.key) || syncing.has(desc.key))) {
        summary = marks.last(desc.key);
      } else if (marksLib.canMark(desc, cat, readErrors)) {
        // a sync of another instance can move the clone after its catalog was read
        const expectedHead = managed ? pausing.commitOf(checkouts.get(desc.key)) : undefined;
        summary = await marks.read(desc, cat, { expectedHead, prompt: true }) || marks.last(desc.key);
      }
      if (summary) {
        out.set(desc.key, summary);
      }
    }));
    return out;
  }

  // The item of a plugin by its id, with its repository.
  async function findItem(id) {
    const loaded = await loadCatalogsAndSelection(validConfig());
    for (const plugin of loaded.merged.plugins) {
      const child = plugin.children.find((c) => c.id === id);
      const entry = child && loaded.activeEntries.find(({ desc }) => desc.key === plugin.repoKey);
      if (entry) {
        return { ...loaded, ...entry, plugin, child, title: `${entry.desc.name} / ${plugin.pluginName}: ${child.name}` };
      }
    }
    throw codedError('not_found', `Not found: ${id}. It may have been removed since.`);
  }

  // What to say under the title of an opened file while it waits for a review, else ''. Of its repository alone.
  // found: of findItem.
  async function waitingNote({ desc, plugin, child, merged, rawEff, readErrors, checkouts }) {
    if (!repos.isManaged(desc)) {
      return '';
    }
    const activeEntries = [{ desc }];
    const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, readErrors, checkouts });
    const pause = pauseByRepo.get(desc.key);
    if (pause.locked || pause.error || !pause.code || !pause.record) {
      return WAITING_UNKNOWN;
    }
    const lookup = snapshots.buildHeldLookup(pause.held.get(plugin.name), keyOfDisk(plugin.dir));
    // a script of a skill that nobody ticks is held, and there is nothing to review
    const script = heldScript(lookup, pause, plugin, convert.itemFile(child));
    if (!pause.paused.has(child.id) && (script === null || !pause.paused.has(`${plugin.name}/script/${script}`))) {
      return '';
    }
    const effectives = effective.effectivePlugins({ plugins: [plugin], selection: rawEff });
    const [{ items }] = await asPublished({ activeEntries, merged, effectives, pauseByRepo, plugins: [plugin] });
    return items.find((item) => item.id === child.id).supported ? USED_BEFORE : NOT_USED_YET;
  }

  // The file of an item, as it is on disk. Like getItemChanges, not queued: it opens during a sync too.
  async function getItemFile({ id } = {}) {
    const found = await findItem(id);
    const { desc, child, title } = found;
    const file = convert.itemFile(child);
    if (!file) {
      throw codedError('not_found', `${child.name} has no file`);
    }
    let blob;
    try {
      blob = fs.readFileSync(file);
    } catch (err) {
      throw codedError('not_found', `Cannot read ${child.name}: ${err.message}`);
    }
    const note = await waitingNote(found);
    return { title, about: path.relative(desc.dir, file).split(path.sep).join('/'), text: marksLib.shownText(blob), ...(note ? { note } : {}) };
  }

  // What changed in an item: since the user last looked, else its last change. seen: what markSeen takes once it is on
  // screen, null for an item without a mark.
  async function getItemChanges({ id } = {}) {
    const { desc, catalog: cat, title, readErrors, checkouts } = await findItem(id);
    const expectedHead = repos.isManaged(desc) ? pausing.commitOf(checkouts.get(desc.key)) : undefined;
    const summary = marksLib.canMark(desc, cat, readErrors)
      ? await marks.read(desc, cat, { expectedHead, prompt: true }) || marks.last(desc.key)
      : null;
    const changes = summary && await marks.changes(desc, summary, id.slice(id.indexOf(':') + 1));
    if (!changes) {
      throw codedError('not_found', `No change is known of ${id}`);
    }
    const { mark, ...shown } = changes;
    return { title, ...shown, seen: mark ? { [desc.key]: summary.git.head } : null };
  }

  // Marks as seen what the window showed. seen: repository key -> the commit it showed; a repository that moved since
  // keeps its marks. id: only this item. Not queued behind a sync: the commit guards it.
  async function markSeen({ seen, id = null } = {}) {
    const commits = seen && typeof seen === 'object' && !Array.isArray(seen) ? Object.values(seen) : null;
    if (!commits || !commits.every((c) => typeof c === 'string' && /^[0-9a-f]{40,64}$/.test(c))) {
      throw codedError('validation', 'Provide the commit that was shown for each repository');
    }
    if (id !== null && typeof id !== 'string') {
      throw codedError('validation', 'The id of an item is a text');
    }
    const { activeEntries, readErrors, checkouts } = await loadCatalogsAndSelection(validConfig());
    for (const { desc, catalog: cat } of activeEntries) {
      const head = Object.hasOwn(seen, desc.key) ? seen[desc.key] : '';
      if (!head || !marksLib.canMark(desc, cat, readErrors)
        || (repos.isManaged(desc) && pausing.commitOf(checkouts.get(desc.key)) !== head)) {
        continue;
      }
      const summary = await marks.read(desc, cat, { expectedHead: head, prompt: true });
      if (summary) {
        await marks.acknowledge(desc, summary, id === null ? null : id.slice(id.indexOf(':') + 1));
      }
    }
    const { generation } = resolved.readResolved(paths.resolvedFile);
    await onStateChanged(generation, { changed: false }); // the other windows drop their marks too
    return { generation };
  }

  // What is loaded and paused now, or null when it can't be told: that stops nothing.
  async function pausesNow() {
    try {
      const cfgRes = store.read();
      if (!cfgRes.ok) {
        return null;
      }
      const loaded = await loadCatalogsAndSelection(cfgRes);
      return { ...loaded, pauseByRepo: await evaluatePauses(loaded) };
    } catch (err) {
      safeLog(`cannot read what is paused: ${err.message}`);
      return null;
    }
  }

  const pausedOf = (pause) => [...pause.paused.values()].filter(isPausedEntry);

  // A new clone or another branch: nothing there is new to the user.
  async function recordAsSeen(desc) {
    marks.forget(desc.key); // even if the read below fails, nothing is compared with the old clone
    const { catalog: cat, error, checkout } = readRepository(desc);
    if (!error && !cat.missing) {
      await marks.read(desc, cat, { baseline: true, expectedHead: pausing.commitOf(checkout) });
    }
  }

  // effective.shownNames of one repository. now: pausesNow().
  async function shownNamesOf(entry, { merged, rawEff, pauseByRepo }) {
    const activeEntries = [entry];
    const effectives = effectiveInRepositoryOrder(activeEntries, merged, rawEff);
    return effective.shownNames({
      effectives, published: await asPublished({ activeEntries, merged, effectives, pauseByRepo, plugins: merged.plugins }),
    });
  }

  // The message of each repository that the sync updated: [{ repoKey, text }]. before: pausesNow from before it.
  async function noticesOf(targets, synced, before) {
    const updated = targets.filter((d) => synced.get(d.key)?.kind === 'updated');
    const now = updated.length > 0 ? await pausesNow() : null;
    const notices = [];
    for (const desc of updated) {
      try {
        const entry = now?.activeEntries.find((e) => e.desc.key === desc.key);
        if (!entry) {
          continue; // not loaded: listed twice, or replaced by another of the same name
        }
        const { desc: named, catalog: cat } = entry;
        const summary = await marks.read(named, cat, { expectedHead: pausing.commitOf(now.checkouts.get(desc.key)) });
        const enabled = new Set(now.merged.plugins.filter((p) => p.repoKey === desc.key)
          .flatMap((p) => [...(now.rawEff.get(p.name)?.included || [])])
          .map((id) => id.slice(id.indexOf(':') + 1)));
        // only what this sync paused: a repository whose pauses couldn't be read before it names none
        const old = before?.pauseByRepo.get(desc.key);
        const known = new Set(old && !old.error && !old.locked ? pausedOf(old).map((p) => p.id) : []);
        const paused = old && !old.error && !old.locked
          ? pausedOf(now.pauseByRepo.get(desc.key)).filter((p) => !known.has(p.id))
          : [];
        const names = await shownNamesOf(entry, now);
        const nameIn = (one, id) => ({ ...one, name: names.get(id) || one.name });
        const shown = summary && { ...summary, items: summary.items.map((item) => nameIn(item, `${named.name}:${item.id}`)) };
        const text = await marks.notice(named, shown, synced.get(desc.key), { enabled, paused: paused.map((p) => nameIn(p, p.id)) });
        if (text) {
          notices.push({ repoKey: desc.key, text });
        }
      } catch (err) {
        safeLog(`cannot name the updates of ${desc.key}: ${err.message}`);
      }
    }
    return notices;
  }

  // The running servers of a repository that an update would stop or restart, as [{ id, name }]. before: pausesNow();
  // head, tree: what the clone has and what the update would give.
  async function serversToRestart(desc, before, { head, tree }) {
    const running = (await runningServers()).filter((s) => s.repoKey === desc.key);
    if (running.length === 0 || !before || !head) {
      return []; // no commit yet: nothing runs from it
    }
    const diff = await run(['diff', '--name-only', '--no-renames', '-z', head, tree], desc.dir, undefined, { trim: false });
    if (diff.code !== 0) {
      throw new Error(`git diff failed: ${diff.stderr}`);
    }
    const fold = keyOfDisk(desc.dir);
    const changed = diff.stdout.split('\0').filter((file) => file !== '').map(fold);
    // The commits are compared, not the files of the clone: an edit made by hand there isn't a change of the team.
    const read = (rev) => codeOf({ run, repoDir: desc.dir, rev, view: 'opencode', workRoot: paths.incomingDir });
    const current = await read(head);
    const incoming = await read(tree);
    const mergedAt = ({ catalog: cat }) => configured.mergedWith({ entries: before.activeEntries, key: desc.key, catalog: cat });
    const was = mergedAt(current);
    const next = mergedAt(incoming);
    const folderIn = (merged, name) => {
      const found = merged.plugins.find((p) => p.name === name);
      return found && fold(updates.pluginPath(found, desc.dir));
    };
    // Whatever takes a server away counts, including a recorded conversion whose Cursor source disappears.
    const keysOf = (code, isTicked = () => true) => new Map((code?.plugins || [])
      .flatMap((p) => p.items.filter((i) => i.openCode && isTicked(p.id, i.id)))
      .map((i) => [i.id, i.openCode.own[0].key]));
    // asked of the server's own plugin: an item of another one can have the same id
    const prefix = `${before.activeEntries.find((e) => e.desc.key === desc.key)?.desc.name}:`;
    const now = keysOf(before.pauseByRepo.get(desc.key)?.code);
    // Each server is asked of the project it runs in.
    const restarts = running.filter((server) => {
      const { preset, project } = setupFor(before.setup, server.project);
      const eff = withAdditions(next, configured.selectionOf({ catalog: next, user: preset, project }).eff, additions.of(server.project));
      const ticked = keysOf(incoming.code, (plugin, id) => eff.get(prefix + plugin)?.included.has(prefix + id));
      const local = server.id.slice(server.id.indexOf(':') + 1);
      if (!ticked.has(local) || ticked.get(local) !== now.get(local)) {
        return true;
      }
      if (!server.usesPluginRoot) {
        return false;
      }
      // it runs from its plugin's snapshot, which a change in that plugin replaces
      const plugin = before.merged.plugins.find((p) => p.repoKey === desc.key && p.children.some((c) => c.id === server.id));
      if (!plugin) {
        return true;
      }
      const folder = folderIn(was, plugin.name) ?? fold(updates.pluginPath(plugin, desc.dir));
      return folderIn(next, plugin.name) !== folder || changed.some((file) => folder === '' || file.startsWith(`${folder}/`));
    });
    return [...new Map(restarts.map(({ id, name }) => [id, { id, name }])).values()]; // once, whatever the projects
  }

  // The question of each repository whose update waits, once a day: [{ repoKey, text }].
  async function questionsOf(targets, synced, before) {
    const questions = [];
    for (const desc of targets.filter((d) => synced.get(d.key)?.kind === 'waiting')) {
      try {
        if (await pausing.claimQuestion(pausing.recordFile(paths.root, desc.normalized))) {
          const name = before.activeEntries.find((e) => e.desc.key === desc.key)?.desc.name || desc.key;
          questions.push({ repoKey: desc.key, text: questionText(name, synced.get(desc.key).items.map((i) => i.name)) });
        }
      } catch (err) {
        safeLog(`cannot ask about the update of ${desc.key}: ${err.message}`);
      }
    }
    return questions;
  }

  // startup, timed: the automatic syncs, which wait with an update that would stop a running server, and ask about it unless
  // `ask` is false (nothing shows their answer).
  function syncNow({ startup = false, timed = false, repoKeys = null, ask = true } = {}) {
    return enqueue(async () => {
      const cfgRes = store.read();
      if (!cfgRes.ok) {
        return {
          results: [],
          generation: resolved.readResolved(paths.resolvedFile).generation,
          configError: { file: cfgRes.file, message: cfgRes.error },
          notices: [],
          questions: [],
        };
      }
      const filter = Array.isArray(repoKeys) && repoKeys.length > 0 ? new Set(repoKeys) : null;
      const intervalMs = polling.pollDelayMs(cfgRes.config.updateIntervalMinutes);
      if (timed && intervalMs === 0) {
        const { generation } = resolved.readResolved(paths.resolvedFile);
        return { results: [], generation, configError: null, notices: [], questions: [] }; // off since the timer started
      }
      const targets = configuredRepos(cfgRes).filter((d) => repos.isManaged(d) && (!filter || filter.has(d.key)));

      const before = targets.some((d) => fs.existsSync(d.dir)) ? await pausesNow() : null;
      const synced = new Map(); // key -> what syncManaged answered
      const results = await Promise.all(
        targets.map(async (desc) => {
          if ((startup || timed) && intervalMs > 0 && fs.existsSync(desc.dir)) {
            const prev = readJsonOrNull(desc.stateFile);
            const { on, requested } = branchesOf(desc, prev);
            // A sync of another branch than the wanted one doesn't count, nor one that waited: it may be about such a branch.
            if (sync.recentlySynced(prev, intervalMs) && prev.kind !== 'waiting' && on && on === requested) {
              return { key: desc.key, url: withoutCredentials(desc.url), kind: 'skipped', reason: 'recent' };
            }
          }
          syncing.add(desc.key);
          const res = await sync.syncManaged({
            run,
            managedRepo: desc.dir,
            repoUrl: desc.url,
            branch: desc.branch,
            lockFile: desc.lockFile,
            stateFile: desc.stateFile,
            workRoot: paths.incomingDir,
            log: safeLog,
            // a switch to a branch named in the settings is the user's own doing
            prepare: startup || timed
              ? async (update) => (update.switching && desc.branch ? [] : serversToRestart(desc, before, update))
              : undefined,
          }).catch((err) => ({ kind: 'error', message: err.message, at: new Date().toISOString() }));
          synced.set(desc.key, res);
          if (res.kind === 'cloned' || res.kind === 'switched') {
            await recordAsSeen(desc); // before the publication, which tells the windows to ask
          }
          syncing.delete(desc.key);
          if (res.kind === 'busy') {
            waiting.add(desc.key); // no result of this repository: that of its last sync stays
          } else {
            lastResults.set(desc.key, res);
          }
          return {
            key: desc.key,
            url: withoutCredentials(desc.url),
            kind: res.kind,
            ...(res.message ? { message: redactUrls(openCodeResult(res).message) } : {}),
            ...(res.head ? { head: res.head } : {}),
          };
        }),
      );

      const published = await rebuildAndPublish();
      return {
        results,
        generation: published.generation,
        configError: published.configError || null,
        waiting: published.waiting,
        notices: await noticesOf(targets, synced, before),
        questions: ask ? await questionsOf(targets, synced, before) : [],
      };
    });
  }

  async function addRepository({ url, branch = '' } = {}) {
    const trimmedUrl = typeof url === 'string' ? url.trim() : '';
    const trimmedBranch = typeof branch === 'string' ? branch.trim() : '';
    const urlErr = repos.repoUrlError(trimmedUrl, platform);
    if (urlErr) {
      throw codedError('validation', urlErr);
    }
    if (hasCredentials(trimmedUrl)) {
      throw codedError('validation', `The URL has a user name or a password in it. ${config.CREDENTIALS_ADVICE}`);
    }
    if (trimmedBranch) {
      fs.mkdirSync(paths.root, { recursive: true });
      const branchErr = await contribute.branchNameError({ run, cwd: paths.root, name: trimmedBranch });
      if (branchErr) {
        throw codedError('validation', branchErr);
      }
    }

    const norm = repos.normalizeUrl(trimmedUrl, platform);
    let newKey = '';
    await enqueue(async () => {
      await store.update((cfg) => {
        const existing = repos.parseRepositories(cfg.repositories);
        if (existing.some((e) => repos.normalizeUrl(e.url, platform) === norm)) {
          throw codedError('validation', `Repository is already configured: ${withoutCredentials(trimmedUrl)}`);
        }
        const entry = trimmedBranch ? { url: trimmedUrl, branch: trimmedBranch } : trimmedUrl;
        const nextRepos = [...cfg.repositories, entry];
        const descs = configuredRepos({ parsedRepositories: repos.parseRepositories(nextRepos), config: cfg });
        const match = descs.find((d) => !d.duplicateOf && d.normalized === norm);
        newKey = match ? match.key : '';
        return { ...cfg, repositories: nextRepos };
      });
    });

    const synced = await syncNow({ repoKeys: newKey ? [newKey] : null });
    return {
      key: newKey,
      generation: synced.generation,
      results: synced.results,
      waiting: synced.waiting,
    };
  }

  // A folder of the user's, used where it is.
  function addLocalRepository({ path: folder } = {}) {
    const dir = typeof folder === 'string' ? folder.trim() : '';
    if (!repos.isAbsolutePath(dir, platform)) {
      throw codedError('validation', 'The folder must be an absolute path');
    }
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      throw codedError('validation', `${dir} is not a folder`);
    }
    if (config.placeInStorage(dir, paths.root) !== null) {
      throw codedError('validation', `${dir} is inside the folder where this plugin keeps its own files: move it elsewhere first`);
    }
    return enqueue(async () => {
      let key = '';
      await store.update((cfg) => {
        const next = { ...cfg, localRepositories: [...cfg.localRepositories, dir] };
        const added = configuredRepos({ parsedRepositories: [], config: next }).at(-1);
        if (cfg.localRepositories.includes(dir) || added.duplicateOf) {
          throw codedError('validation', `${dir} is already configured`);
        }
        key = added.key;
        return next;
      });
      marks.forget(key); // one that was removed can have left its record: a window was reading it
      const published = await rebuildAndPublish();
      return { key, generation: published.generation, waiting: published.waiting };
    });
  }

  function setUpdateInterval({ minutes } = {}) {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) {
      throw codedError('validation', 'The interval must be a number of minutes, or 0 for off');
    }
    const updateIntervalMinutes = polling.normalizeIntervalMinutes(minutes);
    return enqueue(async () => {
      await store.update((cfg) => ({ ...cfg, updateIntervalMinutes }));
      const { generation } = resolved.readResolved(paths.resolvedFile);
      await onStateChanged(generation, { changed: false }); // the other windows show it too
      return { updateIntervalMinutes, generation };
    });
  }

  function removeRepository({ key } = {}) {
    const targetKey = typeof key === 'string' ? key.trim() : '';
    if (!targetKey) {
      throw codedError('validation', 'Repository key is required');
    }
    return enqueue(async () => {
      const pubLocked = await withLockRetry({ lockFile: paths.publishLockFile, attempts: 100, delayMs: 50 }, async () => {
        const descs = configuredRepos(validConfig());
        const target = descs.find((d) => !d.duplicateOf && d.key === targetKey);
        if (!target) {
          throw codedError('not_found', `Repository not found: ${targetKey}`);
        }

        if (target.kind === 'local') {
          const other = (p) => repos.normalizeUrl(p, platform) !== target.normalized;
          await store.update((cfg) => ({ ...cfg, localRepositories: cfg.localRepositories.filter(other) }));
          const { generation, waiting: left } = await rebuildAndPublishUnlocked();
          marks.forget(target.key);
          return { removed: true, generation, waiting: left };
        }

        // Acquire the checkout lock BEFORE mutating config so a busy repo never vanishes from Settings.
        const locked = await sync.withCheckoutLock({ lockFile: target.lockFile, repo: target.dir, log: safeLog }, async () => {
          // Remove the repository. What was ticked in it is kept, as in Cursor.
          await store.update((cfg) => {
            const nextRepositories = cfg.repositories.filter((entry) => {
              const entryUrl = typeof entry === 'string' ? entry : entry && entry.url;
              return repos.normalizeUrl(entryUrl, platform) !== target.normalized;
            });
            return { ...cfg, repositories: nextRepositories };
          });

          lastResults.delete(target.key);
          waiting.delete(target.key);
          cachedCodes.delete(target.key);
          // Published first: a clone that can't be deleted must not leave its items active.
          const published = await rebuildAndPublishUnlocked();
          if (!published.ok) {
            const { file, message } = published.configError;
            throw new config.ConfigInvalidError(`Nothing was deleted. Invalid configuration in ${file}: ${message}`, file);
          }
          validConfig(); // read again: the folder may be the user's own by now
          if (path.dirname(target.dir) === paths.reposDir && fs.existsSync(target.dir)) {
            removeTree(target.dir);
          }
          try {
            fs.unlinkSync(target.stateFile);
          } catch {
            // ignored
          }
          try {
            fs.unlinkSync(path.join(paths.codeCacheDir, `${target.key}.json`));
          } catch {
            // ignored
          }
          marks.forget(target.key);
          return { removed: true, generation: published.generation, waiting: published.waiting };
        });
        if (locked && locked.kind === 'busy') {
          throw codedError('busy', `Repository ${target.key} is busy in another process`);
        }
        return locked;
      });
      if (pubLocked.kind !== 'done') {
        throw codedError('busy', 'Another OpenCode instance is updating plugin snapshots; try again');
      }
      return pubLocked.value;
    });
  }

  // data: setup.json as it was just saved. The next change of a project's setup ends its Undo for good, also when a later one
  // brings the same setup back.
  function endUndos(data) {
    for (const [project, undo] of undos) {
      if (undo.after !== JSON.stringify(setup.setupOf(data, project))) {
        undos.delete(project);
      }
    }
  }

  // One change of what a project chose, then a publication. projectKey: the project, which the caller checked. prepare(loaded)
  // returns change(data), which runs on a fresh read of setup.json, under its lock. written(): once setup.json is saved, also
  // when the publication then fails.
  function changeChoices(projectKey, prepare, written = () => {}) {
    if (typeof projectKey !== 'string' || !projectKey) {
      throw codedError('validation', 'The project of the change is required');
    }
    return enqueue(async () => {
      const change = await prepare(await loadCatalogsAndSelection(validConfig(projectKey)));
      fs.mkdirSync(paths.root, { recursive: true });
      endUndos(await setup.updateSetup(paths.setupFile, change, () => ({})));
      written();
      const published = await rebuildAndPublish();
      return { generation: published.generation, waiting: published.waiting };
    });
  }

  // undo: an untick in Active items, which undoUntick can take back.
  function toggleItem({ project, id, checked, undo = false } = {}) {
    const itemId = typeof id === 'string' ? id.trim() : '';
    if (!itemId) {
      throw codedError('validation', 'Item ID is required');
    }
    const wantChecked = Boolean(checked);
    let before = null;
    return changeChoices(project, async (loaded) => {
      const { merged } = loaded;
      const ownerPlugin = merged.plugins.find((p) => p.name === itemId || p.children.some((c) => c.id === itemId));
      if (!ownerPlugin) {
        throw codedError('not_found', `Item not found: ${itemId}`);
      }

      const repoPause = wantChecked ? (await evaluatePauses(loaded)).get(ownerPlugin.repoKey) : null;

      // Accept newly turned-on items before the file is written, so paused scripts stay paused, but only once it is known to
      // be valid and its folder writable (it holds the lock): a tick that can't be saved accepts nothing. What another
      // project has on already, paused or not, isn't turned on here.
      const tick = (data) => setup.tickProject(data, project, merged, [{ id: itemId, checked: wantChecked }], async (ids) => {
        if (ids.length > 0 && repoPause?.commit && repoPause.code) {
          await pausing.acceptTurnedOn({
            recordFile: repoPause.recordFile,
            cloneKey: ownerPlugin.repoKey,
            commit: repoPause.commit,
            code: repoPause.code,
            // with the additions, or ticking its plugin would accept an agent that only an addition has and that waits
            rawEff: withAdditions(merged, configured.selectionOfAll({ catalog: merged, setups: setup.allSetups(data) }), additions.all()),
            prefix: `${ownerPlugin.repo}:`,
            ids,
            kinds: OPENCODE_PAUSING_KINDS,
          });
        }
      });
      return async (data) => {
        before = undo && !wantChecked ? setup.captureUndo(data, project, merged, itemId) : null;
        await tick(data);
        if (before) {
          before.after = JSON.stringify(setup.setupOf(data, project));
        }
      };
    }, () => {
      if (before) {
        undos.set(project, before);
      }
    });
  }

  // Takes back the last untick in Active items, when `id`, the item as it was shown, is still the one of that Undo. The
  // setup goes back to exactly what it was, and no code is accepted: what an update changed meanwhile comes back paused.
  function undoUntick({ project, id } = {}) {
    if (typeof project !== 'string' || !project || typeof id !== 'string' || !id) {
      throw codedError('validation', 'The project and the item of the Undo are required');
    }
    return enqueue(async () => {
      const last = undos.get(project);
      const { merged } = await loadCatalogsAndSelection(validConfig(project));
      await setup.updateSetup(paths.setupFile, (data) => {
        const offered = setup.offeredUndo(last, { key: project, setup: setup.setupOf(data, project), catalog: merged });
        if (offered?.currentId !== id || !setup.restoreUndoProject(data, project, offered)) {
          throw codedError('stale', 'This choice changed since it was removed: there is nothing to undo any more.');
        }
      }, () => ({}));
      undos.delete(project);
      const published = await rebuildAndPublish();
      return { generation: published.generation, id, kind: last.kind };
    });
  }

  // Removes what the project chose for an item, which then follows its preset again; without an id, every choice.
  function resetChoices({ project, id = null } = {}) {
    if (id !== null && (typeof id !== 'string' || !id)) {
      throw codedError('validation', 'The id of an item is a text');
    }
    return changeChoices(project, ({ merged }) => (data) => setup.resetProject(data, project, merged, id));
  }

  // What presets.js works out an answer from. data: that of a fresh read of setup.json, else what the file says now.
  // project: the key of the project of the request, or null. context: { projectDir, builtins } of that project, with
  // { loadedItems, delivered } for an answer that says what a change costs there (estimate).
  async function presetContext({ project, context = {}, data = null, estimate = false }) {
    const cfgRes = validConfig(project || undefined);
    const loaded = await loadCatalogsAndSelection(data ? { ...cfgRes, setup: data } : cfgRes);
    const pauseByRepo = await evaluatePauses(loaded);
    // what can't be read is an error: it would leave an item out of a copy
    const effectives = readStrictly(() => effectiveInRepositoryOrder(loaded.activeEntries, loaded.merged, loaded.rawEff));
    // only a project that was given everything once has a number to start from
    const given = estimate && context.delivered === true ? loadedContextsOf({
      effectives,
      loadedItems: context.loadedItems || [],
      currentIds: idsNow({ activeEntries: loaded.activeEntries, merged: loaded.merged, effectives }),
    }) : null;
    const published = await asPublished({ ...loaded, effectives, pauseByRepo, plugins: loaded.merged.plugins });
    const names = effective.shownNames({ published, effectives });
    return {
      loaded: given,
      published,
      contexts: costLib.contextsOf(effectives),
      data: loaded.setup,
      names,
      merged: effective.shownCatalog(loaded.merged, names), // only labels are made from its names
      entries: loaded.activeEntries,
      effectives,
      usable: presetsLib.usableIn(effectives), // what can be chosen
      runs: presetsLib.usableIn([...effectives, ...published]), // also an accepted version whose update turns it off
      pauseByRepo,
      kinds: OPENCODE_PAUSING_KINDS,
      project,
      context,
      records: project ? additions.of(project) : [], // after the last wait
      env,
      home,
      platform,
    };
  }

  // ---- temporary additions ----------------------------------------------------------------------------------------

  // The rows of the picker.
  async function listTemporary({ project, context } = {}) {
    return presetsLib.temporaryList(await presetContext({ project, context, estimate: true }));
  }

  // What adding `source` would do, and the token that adding it takes.
  async function previewTemporary({ project, source, context } = {}) {
    const { view, token, runsCode } = presetsLib.temporaryAddition(await presetContext({ project, context, estimate: true }), source);
    return { view, token, runsCode };
  }

  // It is worked out again in the queue, and refused when that isn't what was shown. Nothing of it is saved or accepted.
  function addTemporary({ project, source, token, context } = {}) {
    return enqueue(async () => {
      validConfig(project);
      const now = presetsLib.temporaryAddition(await presetContext({ project, context }), source);
      if (token !== now.token) {
        throw codedError('stale', 'What this would add changed since it was shown. Read it again.');
      }
      additions.add(project, now.entry); // nothing is awaited since it was worked out
      const published = await rebuildAndPublish();
      if (!published.ok) {
        const { file, message } = published.configError;
        throw new config.ConfigInvalidError(`Invalid configuration in ${file}: ${message}`, file);
      }
      return { generation: published.generation, waiting: published.waiting };
    });
  }

  // ids: the entries that go, null for all. Not queued, as a sync can hold the queue for minutes: the store says it at once,
  // and the publication that tidies up follows.
  async function removeTemporary({ project, ids = null } = {}) {
    if (ids !== null && !(Array.isArray(ids) && ids.every((id) => typeof id === 'string'))) {
      throw codedError('validation', 'The additions to remove are a list, or null for all');
    }
    additions.remove(project, ids);
    const { generation } = resolved.readResolved(paths.resolvedFile);
    await onStateChanged(generation, { changed: false });
    enqueue(() => rebuildAndPublish()).catch(() => {}); // logged by the queue; the items are gone already
    return { generation };
  }

  // Writes the lasting choice of one item that an addition supplies. It accepts no code, and the addition stays.
  function keepTemporary({ project, id } = {}) {
    if (typeof id !== 'string' || !id) {
      throw codedError('validation', 'Item ID is required');
    }
    return changeChoices(project, ({ merged }) => (data) => {
      const owner = findOwner(merged, id);
      const child = owner?.plugin.children.find((one) => one.id === owner.child);
      if (child && !readStrictly(() => convert.classifyChild(owner.plugin, child).supported)) {
        throw codedError('stale', 'This item can no longer be loaded in OpenCode.');
      }
      temporary.keepItem(data, project, merged, additions.of(project).map((record) => record.entry), id);
    });
  }

  // A preset for the editor ({ id }, {} for a new one) or a team's ({ team: { repoKey, name } }).
  async function getPreset({ id, team, project = null, context } = {}) {
    return presetsLib.answer(await presetContext({ project, context }), { id, team });
  }

  // What an action on the presets would do, and the token that saving it takes.
  async function previewPreset({ project = null, action, context } = {}) {
    const { view, token } = presetsLib.workOut(await presetContext({ project, context, estimate: true }), action);
    return { view, token };
  }

  // One action on the presets, then a publication. It is worked out again under the lock of setup.json, and refused when
  // that isn't what was shown. No preset action accepts code.
  function savePreset({ project = null, action, token, context } = {}) {
    return enqueue(async () => {
      validConfig(project || undefined);
      fs.mkdirSync(paths.root, { recursive: true });
      let presetId;
      endUndos(await setup.updateSetup(paths.setupFile, async (data) => {
        const now = presetsLib.workOut(await presetContext({ project, context, data: structuredClone(data) }), action, { token });
        presetsLib.checkShown(action, token, now.token);
        presetId = presetActions.changeSetup(data, project, now.change);
      }, () => ({})));
      const published = await rebuildAndPublish();
      return { generation: published.generation, presetId: presetId ?? null }; // OpenCode can't send undefined
    });
  }

  function getDiff({ id } = {}) {
    const scriptId = typeof id === 'string' ? id.trim() : '';
    if (!scriptId) {
      throw codedError('validation', 'The ID of a paused item is required');
    }
    return enqueue(async () => {
      const { activeEntries, merged, rawEff, readErrors, checkouts } = await loadCatalogsAndSelection(validConfig());
      const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, readErrors, checkouts });
      for (const { desc } of activeEntries) {
        const repoPause = pauseByRepo.get(desc.key);
        const entry = repoPause?.paused.get(scriptId);
        if (!entry || !isPausedEntry(entry)) {
          continue;
        }
        const commitRef = repoPause.commit || 'HEAD';
        const script = entry.kind === 'script';
        const shownPath = script ? entry.rel : pausing.belowPlugin(repoPause.code.plugins.find((p) => `${desc.name}:${p.id}` === entry.plugin), entry.path);
        // of a server, only its entry: the file holds the other servers
        const shown = (text) => (entry.kind === 'mcp' ? openCodeServerText(text, entry.name) : text);
        const afterRes = await run(['show', `${commitRef}:${entry.path}`], desc.dir, undefined, { trim: false });
        if (afterRes.code !== 0) {
          throw codedError('git_error', `Cannot read ${shownPath} at ${commitRef}: ${afterRes.stderr}`);
        }
        let before = '';
        if (entry.reason === 'changed') {
          const accepted = await pausing.acceptedCommit({
            run, repoDir: desc.dir, record: repoPause.record, cloneKey: desc.key, key: pausing.itemKey(entry),
          });
          if (accepted) {
            const beforeRes = await run(['show', `${accepted}:${entry.path}`], desc.dir, undefined, { trim: false });
            if (beforeRes.code === 0) {
              before = shown(beforeRes.stdout);
            }
          }
        }
        return {
          id: entry.id,
          componentKey: viewKey(entry),
          repoName: desc.name,
          path: shownPath,
          before,
          after: shown(afterRes.stdout),
          title: `${desc.name} / ${entry.pluginName}: ${entry.kind === 'mcp' ? `MCP server ${entry.name}` : shownPath}`,
          status: entry.reason === 'added' ? 'added' : 'modified',
        };
      }
      throw codedError('not_found', `No paused item: ${scriptId}`);
    });
  }

  function acceptPaused({ ids, expectedKeys = null } = {}) {
    const list = Array.isArray(ids) ? [...new Set(ids.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()))] : [];
    if (list.length === 0) {
      throw codedError('validation', 'Provide at least one paused item ID to accept');
    }
    const checkKeys = expectedKeys !== null && expectedKeys !== undefined && typeof expectedKeys === 'object' && !Array.isArray(expectedKeys);
    return enqueue(async () => {
      const { activeEntries, merged, rawEff, readErrors, checkouts } = await loadCatalogsAndSelection(validConfig());
      const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, readErrors, checkouts });

      // Validate all expected component keys BEFORE accepting anything so an unseen sync update is never approved.
      if (checkKeys) {
        const currentById = new Map();
        for (const { desc } of activeEntries) {
          const repoPause = pauseByRepo.get(desc.key);
          if (!repoPause) {
            continue;
          }
          for (const [id, entry] of repoPause.paused) {
            currentById.set(id, entry);
          }
        }
        for (const id of list) {
          const expected = typeof expectedKeys[id] === 'string' ? expectedKeys[id] : '';
          const entry = currentById.get(id);
          const actual = viewKey(entry);
          if (!expected || !actual || actual !== expected) {
            throw codedError(
              'stale',
              `${id} changed since it was last viewed. Review the updated diff before accepting.`,
            );
          }
        }
      }

      let acceptedCount = 0;

      for (const { desc, catalog: cat } of activeEntries) {
        const repoPause = pauseByRepo.get(desc.key);
        if (!repoPause || !repoPause.commit || !repoPause.code) {
          continue;
        }
        const matching = list.filter((id) => repoPause.paused.has(id));
        if (matching.length === 0) {
          continue;
        }
        await pausing.acceptPaused({
          recordFile: repoPause.recordFile,
          cloneKey: desc.key,
          commit: repoPause.commit,
          code: repoPause.code,
          paused: repoPause.paused,
          ids: matching,
          kinds: OPENCODE_PAUSING_KINDS,
        });
        acceptedCount += matching.length;
        if (marksLib.canMark(desc, cat, readErrors)) {
          const approved = matching.map((id) => repoPause.paused.get(id));
          await marks.approve(desc, cat, { commit: repoPause.commit, approved, prefix: `${desc.name}:` });
        }
      }

      const published = await rebuildAndPublish();
      return { acceptedCount, generation: published.generation, waiting: published.waiting };
    });
  }

  return {
    paths,
    configFile,
    getState,
    syncNow,
    addRepository,
    addLocalRepository,
    setUpdateInterval,
    removeRepository,
    toggleItem,
    resetChoices,
    undoUntick,
    listTemporary,
    previewTemporary,
    addTemporary,
    removeTemporary,
    keepTemporary,
    getPreset,
    previewPreset,
    savePreset,
    getDiff,
    acceptPaused,
    getItemFile,
    getItemChanges,
    markSeen,
    rebuildAndPublish,
  };
}

module.exports = {
  OPENCODE_PAUSING_KINDS,
  createManager,
};
