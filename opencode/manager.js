'use strict';

// Server-side orchestration for OpenCode team plugins.
// Instantiated lazily ONLY when an RPC handler is invoked (never in CLI read-only sessions).

const fs = require('fs');
const os = require('os');
const path = require('path');
const catalog = require('../lib/catalog');
const { headOf } = require('../lib/checkout');
const contribute = require('../lib/contribute');
const { caseInsensitive, removeTree } = require('../lib/fsUtil');
const { makeGit } = require('../lib/git');
const { withLockRetry } = require('../lib/lock');
const pausing = require('../lib/pausing');
const { pollDelayMs } = require('../lib/polling');
const { redactUrls, withoutCredentials } = require('../lib/remoteErrors');
const repos = require('../lib/repos');
const selection = require('../lib/selection');
const sync = require('../lib/sync');
const teamLinks = require('../lib/teamLinks');
const updates = require('../lib/updates');
const { readStrictly } = require('../lib/strictRead');
const collisions = require('./collisions');
const config = require('./config');
const effective = require('./effective');
const pathsLib = require('./paths');
const resolved = require('./resolved');
const snapshots = require('./snapshots');

// Request 70 baselines and pauses scripts only so Request 75 can add 'mcp' cleanly.
const OPENCODE_PAUSING_KINDS = Object.freeze(['script']);
const MAX_REBUILD_ATTEMPTS = 3;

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

function listExistingClones(reposDir) {
  let entries;
  try {
    entries = fs.readdirSync(reposDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || sync.isTempCloneName(e.name)) {
      continue;
    }
    let origin = '';
    try {
      const cfgText = fs.readFileSync(path.join(reposDir, e.name, '.git', 'config'), 'utf8');
      origin = repos.originUrl(cfgText);
    } catch {
      // not a cloned git repo yet
    }
    out.push({ key: e.name, origin });
  }
  return out;
}

function findAcceptedCommit(record, cloneKey, repoRel) {
  const items = record && record.items && typeof record.items === 'object' ? record.items : null;
  if (!items) {
    return '';
  }
  const own = cloneKey && items[cloneKey] && typeof items[cloneKey] === 'object' ? items[cloneKey] : null;
  if (own && Object.prototype.hasOwnProperty.call(own, repoRel) && own[repoRel]?.commit) {
    return own[repoRel].commit;
  }
  for (const clone of Object.values(items)) {
    if (clone && typeof clone === 'object' && Object.prototype.hasOwnProperty.call(clone, repoRel) && clone[repoRel]?.commit) {
      return clone[repoRel].commit;
    }
  }
  return '';
}

// The code of the clone's commit, its plugins named as in the working tree: pauses are decided for the plugins of the
// tree, and a rename that isn't committed must not detach a plugin from its scripts. Plugins are matched by folder.
function withTreeNames(code, plugins, repoDir) {
  const fold = caseInsensitive(repoDir) ? (p) => p.toLowerCase() : (p) => p;
  const nameAt = new Map(plugins.map((p) => [fold(updates.pluginPath(p, repoDir)), p.pluginName]));
  const taken = new Set(code.plugins.map((p) => nameAt.get(fold(p.path))));
  const named = (plugin) => {
    const own = nameAt.get(fold(plugin.path));
    // the tree gives its name to the plugin of another folder: it must not pass for that one
    const id = own ?? (taken.has(plugin.id) ? `${plugin.path}:${plugin.id}` : plugin.id);
    if (id === plugin.id) {
      return plugin;
    }
    const renamed = (itemId) => id + itemId.slice(plugin.id.length);
    return {
      ...plugin,
      id,
      items: plugin.items.map((item) => ({ ...item, id: renamed(item.id) })),
      scripts: plugin.scripts.map((s) => (s.skill ? { ...s, skill: renamed(s.skill) } : s)),
    };
  };
  return { ...code, plugins: code.plugins.map(named) };
}

function statusFromSyncResult(result) {
  if (!result || !result.kind) {
    return 'idle';
  }
  if (result.kind === 'offline') {
    return 'offline';
  }
  if (result.kind === 'error' || result.kind === 'conflict' || result.kind === 'busy') {
    return 'error';
  }
  return 'ok';
}

// Whether the user still wants a published item, from their list alone: its catalog may not list it any more, or be
// unreadable.
function stillTicked(merged, user, item) {
  const has = (list, id) => {
    const [now] = repos.normalizeIds(merged, [id]);
    return list.includes(now) || list.includes(now.slice(now.indexOf(':') + 1)); // an id can be written without its repository
  };
  return has(user.enabled, item.pluginId) ? !has(user.excluded, item.id) : has(user.enabled, item.id);
}

// The message of a sync that failed, '' for one that didn't.
function syncErrorText(result) {
  if (!['error', 'offline'].includes(statusFromSyncResult(result))) {
    return '';
  }
  if (result.message) {
    return redactUrls(String(result.message));
  }
  if (result.kind === 'busy') {
    return 'Another OpenCode instance is syncing this repository';
  }
  return result.kind === 'conflict' ? redactUrls(`Sync conflict in ${(result.files || []).join(', ')}`) : '';
}

function createManager({
  configFile = pathsLib.configFile(),
  dataDir = pathsLib.dataDir(),
  gitPath = 'git',
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  log = () => {},
  onStateChanged = () => {},
} = {}) {
  const paths = pathsLib.storagePaths(dataDir);
  const run = makeGit(gitPath);
  const safeLog = (msg) => log(redactUrls(String(msg || '')));

  const repoStatusMap = new Map(); // what this instance knows: a sync that runs, or the result of its last one
  const cachedCodes = new Map();
  const linksByCommit = new Map(); // commit -> every symbolic link it records (lib/teamLinks.js)
  let queue = Promise.resolve();

  function enqueue(fn) {
    const task = queue.then(() => fn());
    queue = task.catch((err) => {
      safeLog(`manager task failed: ${err && err.message ? err.message : err}`);
    });
    return task;
  }

  function stateOf(desc) {
    const live = repoStatusMap.get(desc.key);
    if (live && live.status === 'syncing') {
      return live;
    }
    // Every project's instance syncs the same clones: the state file may hold a later result than this one's.
    const persisted = readJsonOrNull(desc.stateFile);
    if (!persisted || typeof persisted !== 'object' || (live && !(persisted.at >= live.lastSyncAt))) {
      return live || { status: 'idle', error: '', lastSyncAt: null, defaultBranch: '' };
    }
    return {
      status: statusFromSyncResult(persisted),
      error: syncErrorText(persisted),
      lastSyncAt: typeof persisted.at === 'string' ? persisted.at : null,
      defaultBranch: typeof persisted.defaultBranch === 'string' ? persisted.defaultBranch : '',
    };
  }

  function recordStatus(desc, result) {
    const prev = repoStatusMap.get(desc.key);
    repoStatusMap.set(desc.key, {
      status: statusFromSyncResult(result),
      error: syncErrorText(result),
      lastSyncAt: result.at || new Date().toISOString(),
      defaultBranch: result.defaultBranch || (prev ? prev.defaultBranch : ''),
    });
  }

  async function loadCatalogsAndSelection(cfgRes) {
    const existingClones = listExistingClones(paths.reposDir);
    const descs = repos.listRepos({
      repositories: cfgRes.parsedRepositories,
      localRepositories: [],
      pluginsRoot: paths.root,
      storage: paths.root,
      existingClones,
      platform,
    });
    const rawCatalogs = new Map();
    const catalogNames = new Map();
    const readableKeys = new Set();
    const readErrors = new Map();
    const checkouts = new Map(); // read before the catalog: a sync that comes in between makes the publication start again
    for (const d of descs) {
      if (d.duplicateOf) {
        continue;
      }
      if (!fs.existsSync(d.dir)) {
        rawCatalogs.set(d.key, {
          name: '',
          plugins: [],
          renamed: {},
          presets: [],
          missing: true,
          warnings: [],
          problems: [],
        });
        continue;
      }
      let cat;
      try {
        checkouts.set(d.key, headOf(d.dir));
        cat = readStrictly(() => catalog.readCatalog(d.dir));
      } catch (err) {
        safeLog(`cannot read ${d.key}: ${err.message}`);
        cat = { name: '', plugins: [], renamed: {}, presets: [], missing: true, warnings: [], problems: [] };
        readErrors.set(d.key, `Cannot read this repository's clone: ${err.message}`);
      }
      rawCatalogs.set(d.key, cat);
      if (!cat.missing) {
        readableKeys.add(d.key);
        if (cat.name) {
          catalogNames.set(d.key, cat.name);
        }
      }
    }
    const assigned = repos.assignNames(descs, catalogNames);
    let repoNames = config.readRepoNames(paths.repoNamesFile);
    if (readableKeys.size > 0) {
      try {
        const updated = await config.updateRepoNames(paths.repoNamesFile, assigned, (d) => readableKeys.has(d.key));
        if (updated && updated.memory) {
          repoNames = updated.memory;
        }
      } catch (err) {
        safeLog(`cannot update repo-names.json: ${err.message}`);
      }
    }
    const namedDescs = assigned.map((d) => {
      const mem = repoNames[d.key];
      const formerNames = mem && Array.isArray(mem.former) ? mem.former.filter((f) => typeof f === 'string') : [];
      return formerNames.length > 0 ? { ...d, formerNames } : d;
    });

    const activeEntries = [];
    for (const d of namedDescs) {
      if (d.duplicateOf || d.hiddenBy) {
        continue;
      }
      activeEntries.push({ desc: d, catalog: rawCatalogs.get(d.key) });
    }
    const merged = repos.mergeCatalogs(activeEntries);
    const user = {
      enabled: repos.normalizeIds(merged, cfgRes.config.enabled),
      excluded: repos.normalizeIds(merged, cfgRes.config.excluded),
    };
    const rawEff = selection.effective(merged, user);
    return { descs: namedDescs, activeEntries, merged, user, rawEff, readErrors, checkouts };
  }

  // The pauses of one repository. Throws when git or a file of the clone can't be read, and when a plugin of it holds a
  // symbolic link: nothing new of it is published then. `folders`: its plugin folders, as its catalog says.
  // The accepted versions of a new repository are recorded even with a link: else those of the commit that removes the
  // link would be accepted instead, with the scripts it changes.
  async function evaluateRepoPauses(desc, merged, rawEff, checkout, folders) {
    const recordFile = pausing.recordFile(paths.root, desc.normalized);
    const prefix = `${desc.name}:`;
    const cacheFile = path.join(paths.codeCacheDir, `${desc.key}.json`);
    const workRoot = paths.incomingDir;
    const commit = pausing.commitOf(checkout);
    const link = await teamLinks.repoLink({ run, repoDir: desc.dir, folders, commit, cache: linksByCommit });
    if (link && pausing.readRecord(recordFile)) {
      throw link;
    }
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
    if (link) {
      throw link;
    }
    const decided =
      loaded.code && loaded.record
        ? pausing.pausedItems({
            code: loaded.code,
            record: loaded.record,
            eff: rawEff,
            prefix,
            kinds: OPENCODE_PAUSING_KINDS,
          })
        : { paused: new Map(), held: new Map() };
    return {
      checkout,
      commit: loaded.commit,
      code: loaded.code,
      record: loaded.record,
      recordFile,
      paused: decided.paused,
      held: decided.held,
      error: '',
    };
  }

  // Repository key -> its pauses. One that can't be read has no commit and an `error`: the others go on without it, and
  // nothing new of it is published. `readErrors`: the repositories whose catalog couldn't be read.
  async function evaluatePauses({
    activeEntries,
    merged,
    rawEff,
    readErrors,
    checkouts,
    manifest = resolved.readResolved(paths.resolvedFile),
  }) {
    const pauseByRepo = new Map();
    for (const { desc, catalog: disk } of activeEntries) {
      const unread = (error) => ({
        checkout: '',
        commit: '',
        code: null,
        record: null,
        recordFile: pausing.recordFile(paths.root, desc.normalized),
        paused: new Map(),
        held: new Map(),
        error: redactUrls(error),
      });
      if (readErrors.has(desc.key)) {
        pauseByRepo.set(desc.key, unread(readErrors.get(desc.key)));
      } else if (!fs.existsSync(path.join(desc.dir, '.git'))) {
        let error = '';
        if (fs.existsSync(desc.dir)) {
          error = "This repository's clone is not a readable Git checkout";
        } else if (manifest.items.some((item) => item?.repoKey === desc.key)) {
          error = "This repository's clone is missing";
        } // else not cloned yet, and the last sync says why
        pauseByRepo.set(desc.key, unread(error));
      } else {
        try {
          const checkout = checkouts.get(desc.key);
          pauseByRepo.set(desc.key, await evaluateRepoPauses(desc, merged, rawEff, checkout, disk.folders));
        } catch (err) {
          safeLog(`cannot read ${desc.name}: ${err.message}`);
          const error = err.linkPath ? err.message : `Cannot read this repository's clone: ${err.message}`;
          pauseByRepo.set(desc.key, unread(error));
        }
      }
    }
    return pauseByRepo;
  }

  // A plugin as its folder in a snapshot has it: a paused file is missing there, or is the version accepted before.
  function pluginInSnapshot(plugin, snapshotDir) {
    const { name, children, customPaths } = catalog.readPlugin(snapshotDir, { fallbackName: plugin.pluginName });
    return { ...plugin, customPaths, children: children.map((c) => ({ ...c, id: plugin.name + c.id.slice(name.length) })) };
  }

  function publishedItems({ plugin, items }) {
    return effective.itemsToLoad(items).map((item) => ({
      id: item.id,
      repoKey: plugin.repoKey,
      repoName: plugin.repo,
      pluginId: plugin.name,
      pluginName: plugin.pluginName,
      kind: item.kind,
      name: item.name,
      openCodeName: item.openCodeName,
      description: item.description,
      file: item.file,
      ...(item.warnings.length > 0 ? { warnings: item.warnings } : {}),
    }));
  }

  async function rebuildAndPublishUnlocked() {
    for (let attempt = 1; attempt <= MAX_REBUILD_ATTEMPTS; attempt++) {
      const cfgRes = config.readConfig(configFile);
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
      const { descs, activeEntries, merged, user, rawEff, readErrors, checkouts } = await loadCatalogsAndSelection(cfgRes);
      const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, readErrors, checkouts, manifest: prevManifest });
      const itemsByRepo = new Map(); // repository key -> its items to publish, in order
      const current = {}; // repository key -> the id of its snapshot
      const unverifiableRepos = new Set();
      const errors = {}; // published with the items, so that every project's instance shows them
      let stale = false;
      const keepPrevious = (desc, reason) => {
        safeLog(`keeping the previous snapshot of ${desc.name}: ${reason}`);
        unverifiableRepos.add(desc.key);
        errors[desc.key] = redactUrls(`${reason.replace(/\.$/, '')}. Its last loaded version stays active.`);
      };

      for (const { desc } of activeEntries) {
        const repoPause = pauseByRepo.get(desc.key);
        if (repoPause.error) {
          keepPrevious(desc, repoPause.error);
          continue;
        }
        const plugins = merged.plugins.filter((p) => p.repoKey === desc.key && rawEff.get(p.name)?.active);
        if (plugins.length === 0) {
          continue;
        }
        if (!repoPause.commit || !repoPause.code || !repoPause.record) {
          keepPrevious(desc, 'This checkout could not be verified for script pausing');
          continue;
        }
        const repoSnapshotsDir = path.join(paths.snapshotsDir, desc.key);
        const build = () =>
          snapshots.prepareSnapshot({
            gitPath,
            repoDir: desc.dir,
            repoSnapshotsDir,
            currentId: prevManifest.snapshots?.[desc.key],
            plugins: plugins.map((p) => ({
              name: p.pluginName,
              dir: p.dir,
              path: updates.pluginPath(p, desc.dir),
              held: repoPause.held.get(p.name) || null,
            })),
            record: repoPause.record,
            cloneKey: desc.key,
            checkout: repoPause.checkout,
            recordFile: repoPause.recordFile,
            acceptedRevision: repoPause.record.revision,
          });
        const locked = await sync.withCheckoutLock({ lockFile: desc.lockFile, repo: desc.dir, log: safeLog }, () =>
          build().catch((err) => ({ ok: false, message: err.message })),
        );
        if (locked && locked.kind === 'busy') {
          throw codedError('busy', `Repository ${desc.name} is busy in another process`);
        }
        if (!locked || !locked.ok) {
          if (locked && locked.stale) {
            stale = true;
            break;
          }
          keepPrevious(desc, `Cannot copy its plugins${locked?.message ? `: ${locked.message}` : ''}`);
          continue;
        }
        const inSnapshot = (p) => pluginInSnapshot(p, path.join(repoSnapshotsDir, locked.id, snapshots.pluginFolder(p.pluginName)));
        try {
          itemsByRepo.set(
            desc.key,
            readStrictly(() =>
              effective.effectivePlugins({ plugins: plugins.map(inSnapshot), selection: rawEff }).flatMap(publishedItems),
            ),
          );
        } catch (err) {
          keepPrevious(desc, `Cannot read its new snapshot: ${err.message}`);
          continue;
        }
        current[desc.key] = locked.id;
      }

      if (stale) {
        safeLog(`pause state changed while building snapshots (attempt ${attempt}/${MAX_REBUILD_ATTEMPTS}); retrying`);
        continue;
      }

      // Re-check config before publishing so an older build never overwrites a newer selection.
      const latestCfg = config.readConfig(configFile);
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

      // An item unticked since then goes; one that the catalog no longer lists stays.
      for (const key of unverifiableRepos) {
        const preserved = prevManifest.items.filter((item) => item?.repoKey === key && stillTicked(merged, user, item));
        if (preserved.length > 0) {
          itemsByRepo.set(key, preserved);
          current[key] = prevManifest.snapshots?.[key];
        }
      }
      const items = activeEntries.flatMap(({ desc }) => itemsByRepo.get(desc.key) || []);

      const configured = new Set(descs.map((d) => d.key));
      const retired = snapshots.retiredSnapshots({
        retired: prevManifest.retired,
        previous: prevManifest.snapshots,
        current,
        isConfigured: (key) => configured.has(key),
      });
      // This replaces one file, and that is the publication: until then every session loads the previous snapshots, and what
      // was built is only a folder that nothing names.
      const written = await resolved.writeResolved(paths.resolvedFile, paths.resolvedLockFile, {
        items,
        snapshots: Object.fromEntries(Object.entries(current).sort(([a], [b]) => (a < b ? -1 : 1))), // compared as text
        retired,
        errors,
      });
      const kept = Object.entries(current).map(([key, id]) => `${key}/${id}`);
      snapshots.removeOtherSnapshots(paths.snapshotsDir, new Set([...kept, ...Object.keys(retired)]), safeLog);
      // The state may have changed without them (a sync status, a script newly paused): tell the settings page anyway.
      await onStateChanged(written.generation, { changed: written.generation !== prevManifest.generation });
      return { ok: true, generation: written.generation };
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

  // Each item says three things that can differ: `selected`, what the user ticked; `published`, whether the current generation
  // holds it; `loaded`, whether the asking project gave it to OpenCode (loadedItems: { repoKey, id }).
  // `shadowedItems`: what that project found published but left out because of its name ({ repoKey, id, collision }).
  async function getState({ projectDir = '', builtins = {}, failedRepos = [], loadedItems = [], shadowedItems = null } = {}) {
    const manifest = resolved.readResolved(paths.resolvedFile);
    const cfgRes = config.readConfig(configFile);
    if (!cfgRes.ok) {
      return {
        generation: manifest.generation,
        configError: { file: cfgRes.file, message: cfgRes.error },
        configFile: cfgRes.file,
        updateIntervalMinutes: config.DEFAULT_INTERVAL_MINUTES,
        repositories: [],
        plugins: [],
        pausedScripts: [],
      };
    }

    const { descs, activeEntries, merged, user, rawEff, readErrors, checkouts } = await loadCatalogsAndSelection(cfgRes);
    const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, readErrors, checkouts });
    const local = collisions.discoverLocalItems({ projectDir, env, home, platform });

    const effectives = activeEntries.flatMap(({ desc }) =>
      effective.effectivePlugins({ plugins: merged.plugins.filter((p) => p.repoKey === desc.key), selection: rawEff }),
    );
    const { collisions: collisionMap } = collisions.resolveCollisions({
      items: effectives.flatMap(({ items }) => effective.itemsToLoad(items)),
      builtins,
      local,
    });
    // The ids that items published or loaded earlier have now. An id starts with the name of its repository, which can change
    // or go to another repository: only `repoKey` says whose item it is. Renames are followed for the unknown ids alone, as
    // each one goes through the whole catalog.
    const nameOf = new Map(activeEntries.map(({ desc }) => [desc.key, desc.name]));
    const known = new Set(effectives.flatMap(({ items }) => items.map((item) => item.id)));
    const currentIds = (items) => {
      const ids = items.filter((item) => typeof item?.id === 'string' && nameOf.has(item.repoKey))
        .map(({ id, repoKey }) => `${nameOf.get(repoKey)}${id.slice(id.indexOf(':'))}`);
      return new Set([...ids.filter((id) => known.has(id)), ...repos.normalizeIds(merged, ids.filter((id) => !known.has(id)))]);
    };
    const published = currentIds(manifest.items);
    const loaded = currentIds(loadedItems);
    const shadowed = new Map((shadowedItems || []).flatMap((item) => [...currentIds([item])].map((id) => [id, item.collision])));
    // Why a published item isn't loaded is what the project found in the snapshots: the winner can be gone from the clones, or
    // not be published yet. For the others, what is ticked in the clones tells what is coming.
    const collisionOf = ({ id, selected }) => {
      const left = shadowedItems && selected && published.has(id) && !loaded.has(id);
      return (left ? shadowed : collisionMap).get(id) || null;
    };
    // also for an item that can't be loaded any more: its previous version may still be published and loaded
    const statesOf = ({ id, selected }) => ({ selected, published: published.has(id), loaded: loaded.has(id) });

    const pluginCountsByRepo = new Map();
    for (const plugin of merged.plugins) {
      pluginCountsByRepo.set(plugin.repoKey, (pluginCountsByRepo.get(plugin.repoKey) || 0) + 1);
    }

    const repositories = descs
      .filter((d) => !d.duplicateOf)
      .map((d) => {
        const st = stateOf(d);
        // A failure without a repository is that of the whole list.
        const readError = pauseByRepo.get(d.key)?.error || manifest.errors?.[d.key]
          || failedRepos.filter((f) => f.repoKey === d.key || f.repoKey === '').map((f) => `Not loaded in this project: ${f.message}`)[0] || '';
        return {
          key: d.key,
          name: d.name,
          url: withoutCredentials(d.url),
          branch: d.branch || '',
          status: readError && st.status !== 'syncing' ? 'error' : st.status,
          error: readError || redactUrls(st.error || ''),
          lastSyncAt: st.lastSyncAt,
          pluginCount: pluginCountsByRepo.get(d.key) || 0,
          missing: !fs.existsSync(d.dir),
        };
      });

    const pausedScripts = [];
    const pausedByPlugin = new Map();
    for (const { desc } of activeEntries) {
      const repoPause = pauseByRepo.get(desc.key);
      if (!repoPause) {
        continue;
      }
      for (const entry of repoPause.paused.values()) {
        if (entry.kind !== 'script') {
          continue;
        }
        const row = {
          id: entry.id,
          componentKey: entry.components && entry.components[0] ? entry.components[0].key : '',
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
      const eff = rawEff.get(plugin.name);
      const pluginPaused = pausedByPlugin.get(plugin.name) || [];
      // The item's own file is a script that isn't accepted (an executable command), found as the snapshots do: accepting it is
      // what publishes it. A script of an unticked skill is held without being listed as paused: `heldSkill` names that skill.
      const repoPause = pauseByRepo.get(plugin.repoKey);
      const heldLookup = snapshots.buildHeldLookup(repoPause?.held.get(plugin.name), caseInsensitive(plugin.dir));
      const relIn = (dir, file) => path.relative(dir, file).split(path.sep).join('/');
      const heldOf = (item) => {
        if (!heldLookup) {
          return { held: false };
        }
        const rel = heldLookup(relIn(plugin.dir, item.file));
        if (rel === null || pluginPaused.some((s) => s.rel === rel)) {
          return { held: rel !== null };
        }
        const pluginPath = updates.pluginPath(plugin, activeEntries.find(({ desc }) => desc.key === plugin.repoKey).desc.dir);
        const file = pluginPath ? `${pluginPath}/${rel}` : rel;
        const skill = repoPause.code.plugins.flatMap((p) => p.scripts).find((s) => s.file === file)?.skill;
        return { held: true, ...(skill ? { heldSkill: path.posix.basename(skill) } : {}) };
      };
      const items = all.filter((item) => item.supported).map((item) => ({
        id: item.id,
        kind: item.kind,
        name: item.name,
        openCodeName: item.openCodeName,
        description: item.description,
        ...statesOf(item),
        ...heldOf(item),
        collision: collisionOf(item),
        warnings: item.warnings,
      }));
      const unsupported = all.filter((item) => !item.supported).map((item) => ({
        id: item.id,
        kind: item.kind,
        name: item.name,
        ...statesOf(item),
        ...(item.state ? { state: item.state } : {}),
        reason: item.reason,
      }));
      // What the user chose, not what adds up: items ticked one by one never make a ticked plugin.
      const whole = user.enabled.includes(plugin.name);
      const checked = whole && plugin.children.every((c) => eff.included.has(c.id));
      const indeterminate = !checked && (whole || eff.included.size > 0);
      const collisionCount = items.filter((i) => i.collision !== null).length;
      return {
        id: plugin.name,
        name: plugin.pluginName,
        displayName: plugin.displayName || plugin.pluginName,
        description: plugin.description || '',
        repoKey: plugin.repoKey,
        repoName: plugin.repo,
        whole,
        checked,
        indeterminate,
        pausedCount: pluginPaused.length,
        collisionCount,
        items,
        pausedScripts: pluginPaused,
        unsupported,
      };
    });

    return {
      generation: manifest.generation,
      configError: null,
      configFile: cfgRes.file,
      updateIntervalMinutes: cfgRes.config.updateIntervalMinutes,
      repositories,
      plugins,
      pausedScripts,
    };
  }

  function syncNow({ startup = false, timed = false, repoKeys = null } = {}) {
    return enqueue(async () => {
      const cfgRes = config.readConfig(configFile);
      if (!cfgRes.ok) {
        return {
          results: [],
          generation: resolved.readResolved(paths.resolvedFile).generation,
          configError: { file: cfgRes.file, message: cfgRes.error },
        };
      }
      const existingClones = listExistingClones(paths.reposDir);
      const descs = repos.listRepos({
        repositories: cfgRes.parsedRepositories,
        localRepositories: [],
        pluginsRoot: paths.root,
        storage: paths.root,
        existingClones,
        platform,
      });
      const filter = Array.isArray(repoKeys) && repoKeys.length > 0 ? new Set(repoKeys) : null;
      const intervalMs = pollDelayMs(cfgRes.config.updateIntervalMinutes);
      const targets = descs.filter((d) => !d.duplicateOf && (!filter || filter.has(d.key)));

      const results = await Promise.all(
        targets.map(async (desc) => {
          if ((startup || timed) && intervalMs > 0 && fs.existsSync(desc.dir)) {
            const prev = readJsonOrNull(desc.stateFile);
            if (sync.recentlySynced(prev, intervalMs)) {
              return { key: desc.key, url: withoutCredentials(desc.url), kind: 'skipped', reason: 'recent' };
            }
          }
          const prevStatus = repoStatusMap.get(desc.key);
          repoStatusMap.set(desc.key, {
            status: 'syncing',
            error: '',
            lastSyncAt: prevStatus ? prevStatus.lastSyncAt : null,
            defaultBranch: prevStatus ? prevStatus.defaultBranch : '',
          });
          const res = await sync.syncManaged({
            run,
            managedRepo: desc.dir,
            repoUrl: desc.url,
            branch: desc.branch,
            lockFile: desc.lockFile,
            stateFile: desc.stateFile,
            log: safeLog,
          }).catch((err) => ({ kind: 'error', message: err.message }));
          recordStatus(desc, res);
          return {
            key: desc.key,
            url: withoutCredentials(desc.url),
            kind: res.kind,
            ...(res.message ? { message: redactUrls(res.message) } : {}),
            ...(res.head ? { head: res.head } : {}),
          };
        }),
      );

      const published = await rebuildAndPublish();
      return {
        results,
        generation: published.generation,
        configError: published.configError || null,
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
      await config.updateConfig(configFile, (cfg) => {
        const existing = repos.parseRepositories(cfg.repositories);
        if (existing.some((e) => repos.normalizeUrl(e.url, platform) === norm)) {
          throw codedError('validation', `Repository is already configured: ${withoutCredentials(trimmedUrl)}`);
        }
        const entry = trimmedBranch ? { url: trimmedUrl, branch: trimmedBranch } : trimmedUrl;
        const nextRepos = [...cfg.repositories, entry];
        const parsedNext = repos.parseRepositories(nextRepos);
        const descs = repos.listRepos({
          repositories: parsedNext,
          localRepositories: [],
          pluginsRoot: paths.root,
          storage: paths.root,
          existingClones: listExistingClones(paths.reposDir),
          platform,
        });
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
    };
  }

  function removeRepository({ key } = {}) {
    const targetKey = typeof key === 'string' ? key.trim() : '';
    if (!targetKey) {
      throw codedError('validation', 'Repository key is required');
    }
    return enqueue(async () => {
      const pubLocked = await withLockRetry({ lockFile: paths.publishLockFile, attempts: 100, delayMs: 50 }, async () => {
        const cfgRes = config.readConfig(configFile);
        if (!cfgRes.ok) {
          throw new config.ConfigInvalidError(`Invalid configuration in ${cfgRes.file}: ${cfgRes.error}`, cfgRes.file);
        }
        const existingClones = listExistingClones(paths.reposDir);
        const descs = repos.listRepos({
          repositories: cfgRes.parsedRepositories,
          localRepositories: [],
          pluginsRoot: paths.root,
          storage: paths.root,
          existingClones,
          platform,
        });
        const target = descs.find((d) => !d.duplicateOf && d.key === targetKey);
        if (!target) {
          throw codedError('not_found', `Repository not found: ${targetKey}`);
        }

        // Acquire the checkout lock BEFORE mutating config so a busy repo never vanishes from Settings.
        const locked = await sync.withCheckoutLock({ lockFile: target.lockFile, repo: target.dir, log: safeLog }, async () => {
          // Remove repository entry while keeping enabled/excluded IDs intact (like Cursor).
          await config.updateConfig(configFile, (cfg) => {
            const nextRepositories = cfg.repositories.filter((entry) => {
              const entryUrl = typeof entry === 'string' ? entry : entry && entry.url;
              return repos.normalizeUrl(entryUrl, platform) !== target.normalized;
            });
            return { ...cfg, repositories: nextRepositories };
          });

          repoStatusMap.delete(target.key);
          cachedCodes.delete(target.key);
          // Published first: a clone that can't be deleted must not leave its items active.
          const published = await rebuildAndPublishUnlocked();
          if (!published.ok) {
            const { file, message } = published.configError;
            throw new config.ConfigInvalidError(`Nothing was deleted. Invalid configuration in ${file}: ${message}`, file);
          }
          if (fs.existsSync(target.dir)) {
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
          return { removed: true, generation: published.generation };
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

  function toggleItem({ id, checked } = {}) {
    const itemId = typeof id === 'string' ? id.trim() : '';
    if (!itemId) {
      throw codedError('validation', 'Item ID is required');
    }
    const wantChecked = Boolean(checked);
    return enqueue(async () => {
      const cfgRes = config.readConfig(configFile);
      if (!cfgRes.ok) {
        throw new config.ConfigInvalidError(`Invalid configuration in ${cfgRes.file}: ${cfgRes.error}`, cfgRes.file);
      }
      const { activeEntries, merged, rawEff, readErrors, checkouts } = await loadCatalogsAndSelection(cfgRes);
      const ownerPlugin = merged.plugins.find((p) => p.name === itemId || p.children.some((c) => c.id === itemId));
      if (!ownerPlugin) {
        throw codedError('not_found', `Item not found: ${itemId}`);
      }

      // Accept newly turned-on items BEFORE updating config so paused scripts stay paused.
      if (wantChecked) {
        const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, readErrors, checkouts });
        const repoPause = pauseByRepo.get(ownerPlugin.repoKey);
        if (repoPause && repoPause.commit && repoPause.code) {
          await pausing.acceptTurnedOn({
            recordFile: repoPause.recordFile,
            cloneKey: ownerPlugin.repoKey,
            commit: repoPause.commit,
            code: repoPause.code,
            rawEff,
            prefix: `${ownerPlugin.repo}:`,
            ids: [itemId],
            kinds: OPENCODE_PAUSING_KINDS,
          });
        }
      }

      // Preserve individual child selections without auto-promoting to whole-plugin <repo>:<plugin>.
      await config.updateConfig(configFile, (cfg) => {
        const curUser = {
          enabled: repos.normalizeIds(merged, cfg.enabled),
          excluded: repos.normalizeIds(merged, cfg.excluded),
        };
        const nextUser = selection.toggle(merged, curUser, itemId, wantChecked, { promote: false });
        return { ...cfg, enabled: nextUser.enabled, excluded: nextUser.excluded };
      });

      const published = await rebuildAndPublish();
      return { generation: published.generation };
    });
  }

  function getDiff({ id } = {}) {
    const scriptId = typeof id === 'string' ? id.trim() : '';
    if (!scriptId) {
      throw codedError('validation', 'Paused script ID is required');
    }
    return enqueue(async () => {
      const cfgRes = config.readConfig(configFile);
      if (!cfgRes.ok) {
        throw new config.ConfigInvalidError(`Invalid configuration in ${cfgRes.file}: ${cfgRes.error}`, cfgRes.file);
      }
      const { activeEntries, merged, rawEff, readErrors, checkouts } = await loadCatalogsAndSelection(cfgRes);
      const pauseByRepo = await evaluatePauses({ activeEntries, merged, rawEff, readErrors, checkouts });
      for (const { desc } of activeEntries) {
        const repoPause = pauseByRepo.get(desc.key);
        const entry = repoPause?.paused.get(scriptId);
        if (!entry || entry.kind !== 'script') {
          continue;
        }
        const commitRef = repoPause.commit || 'HEAD';
        const afterRes = await run(['show', `${commitRef}:${entry.path}`], desc.dir, undefined, { trim: false });
        if (afterRes.code !== 0) {
          throw codedError('git_error', `Cannot read ${entry.rel} at ${commitRef}: ${afterRes.stderr}`);
        }
        let before = '';
        if (entry.reason === 'changed') {
          const acceptedCommit = findAcceptedCommit(repoPause.record, desc.key, entry.path);
          if (acceptedCommit) {
            const beforeRes = await run(['show', `${acceptedCommit}:${entry.path}`], desc.dir, undefined, { trim: false });
            if (beforeRes.code === 0) {
              before = beforeRes.stdout;
            }
          }
        }
        const componentKey = entry.components && entry.components[0] ? entry.components[0].key : '';
        return {
          id: entry.id,
          componentKey,
          repoName: desc.name,
          path: entry.rel,
          before,
          after: afterRes.stdout,
          title: `${desc.name} / ${entry.pluginName}: ${entry.rel}`,
          status: entry.reason === 'added' ? 'added' : 'modified',
        };
      }
      throw codedError('not_found', `Paused script not found: ${scriptId}`);
    });
  }

  function acceptPaused({ ids, expectedKeys = null } = {}) {
    const list = Array.isArray(ids) ? [...new Set(ids.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()))] : [];
    if (list.length === 0) {
      throw codedError('validation', 'Provide at least one paused script ID to accept');
    }
    const checkKeys = expectedKeys !== null && expectedKeys !== undefined && typeof expectedKeys === 'object' && !Array.isArray(expectedKeys);
    return enqueue(async () => {
      const cfgRes = config.readConfig(configFile);
      if (!cfgRes.ok) {
        throw new config.ConfigInvalidError(`Invalid configuration in ${cfgRes.file}: ${cfgRes.error}`, cfgRes.file);
      }
      const { activeEntries, merged, rawEff, readErrors, checkouts } = await loadCatalogsAndSelection(cfgRes);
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
          const actual = entry && entry.components && entry.components[0] ? entry.components[0].key : '';
          if (!expected || !actual || actual !== expected) {
            throw codedError(
              'stale',
              `Script ${id} changed since it was last viewed. Review the updated diff before accepting.`,
            );
          }
        }
      }

      let acceptedCount = 0;

      for (const { desc } of activeEntries) {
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
      }

      const published = await rebuildAndPublish();
      return { acceptedCount, generation: published.generation };
    });
  }

  return {
    paths,
    configFile,
    getState,
    syncNow,
    addRepository,
    removeRepository,
    toggleItem,
    getDiff,
    acceptPaused,
    rebuildAndPublish,
  };
}

module.exports = {
  OPENCODE_PAUSING_KINDS,
  createManager,
};
