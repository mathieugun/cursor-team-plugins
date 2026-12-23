'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { readCatalog, inside } = require('./lib/catalog');
const checks = require('./lib/checks');
const authoring = require('./lib/authoring');
const share = require('./lib/share');
const outside = require('./lib/outside');
const newRepo = require('./lib/newRepo');
const originals = require('./lib/originals');
const projectSettings = require('./lib/projectSettings');
const rename = require('./lib/rename');
const invite = require('./lib/invite');
const presetLib = require('./lib/presets'); // not `presets`: the commands name their list of presets that
const selection = require('./lib/selection');
const copyState = require('./lib/copyState');
const sample = require('./lib/sample');
const teamLinks = require('./lib/teamLinks');
const contextCost = require('./lib/context'); // not `context`: activate and others take a parameter of that name
const {
  isActive,
  isEmptyDrafts: isEmptyDraftsRepo,
  buildRepositoryTree,
  buildConflictsNode,
  repoStatus,
  itemDecoration,
  rowsToShow,
  rowsNotShown,
  PAUSED_COLOR,
  KIND_LABELS,
} = require('./lib/treeModel');
const {
  holderName,
  resolveHolderDir,
  copyRootOf,
  builtWith,
  readCopyConflicts,
  unsentEdits,
  checkLinkedCopy,
  syncCopy,
  markCopySynced,
  resolveConflict,
  conflictVersions,
  gcFiltered,
  syncCopyLocked,
  createCopyRetry,
  flushPartialEntries,
  flushBlockMessage,
} = require('./lib/materialize');
const polling = require('./lib/polling');
const { createViewOpener } = require('./lib/openView');
const { createRowRevealer } = require('./lib/revealRow');
const { createTreeWatcher } = require('./lib/treeWatcher');
const { syncAndApply } = require('./lib/refresh');
const { makeGit } = require('./lib/git');
const { redactUrls, redactingUi, projectBranchResult } = require('./lib/remoteErrors');
const { checkGit, gitCheckMessage, DOWNLOAD_URL } = require('./lib/gitCheck');
const sync = require('./lib/sync');
const { headOf } = require('./lib/checkout');
const fsUtil = require('./lib/fsUtil');
const lock = require('./lib/lock');
const updates = require('./lib/updates');
const pausing = require('./lib/pausing');
const codeVersions = require('./lib/codeVersions');
const contribute = require('./lib/contribute');
const { pullRequestPage } = require('./lib/pullRequest');
const { pluginApi } = require('./lib/cursorApi');
const { Registrar } = require('./lib/registrar');
const {
  normalizeUrl,
  repoUrlError,
  baseName,
  repoName,
  originUrl,
  parseRepositories,
  parseLocalRepositories,
  parseProjectRepositories,
  migratedSettings,
  listRepos,
  assignNames,
  mergeCatalogs,
  normalizeIds,
  rememberNames,
  repoOfId,
  missingRepos,
  unlocatedRepos,
  projectRepoEntry,
  withBranch,
  withProjectBranch,
  projectBranchOf,
} = require('./lib/repos');

const SECTION = 'teamPlugins';
const WALKTHROUGH_ID = 'gettingStarted';
const BUSY_TEXT = 'Another Cursor window is syncing the team plugins: try again in a moment.';
const COPY_RETRY_MS = 2000;
const SHOW_ROWS_MS = 200; // after a refresh: Cursor has drawn the new rows
const COPY_RETRY_MAX = 30;
const LOCKED_CODES = ['EBUSY', 'EPERM', 'EACCES'];
const OLD_EXTENSION_ID = 'mg.cursor-team-plugins'; // the publisher was `mg` up to 0.4.0

// Every dialog goes through `ui`: in Test mode (scripts/live-test.js) it is replaced by a recorder that never
// blocks; otherwise it is vscode.window's own.
const realUi = {
  showInformationMessage: (...a) => vscode.window.showInformationMessage(...a),
  showWarningMessage: (...a) => vscode.window.showWarningMessage(...a),
  showErrorMessage: (...a) => vscode.window.showErrorMessage(...a),
  showQuickPick: (...a) => vscode.window.showQuickPick(...a),
  showInputBox: (...a) => vscode.window.showInputBox(...a),
  showOpenDialog: (...a) => vscode.window.showOpenDialog(...a),
  showWorkspaceFolderPick: (...a) => vscode.window.showWorkspaceFolderPick(...a),
  // The URL is passed as a string so that Cursor opens it exactly: a Uri is re-encoded with
  // encodeURI(uri.toString(true)), which breaks an encoded &, + or # of a branch name.
  openExternal: (url) => vscode.env.openExternal(url),
  writeClipboard: (text) => vscode.env.clipboard.writeText(text),
  // under --extensionTestsPath vscode.openFolder makes Cursor quit: Test mode records the call instead
  openFolder: (fsPath) =>
    vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(fsPath), { forceNewWindow: true }),
};
// redactingUi: a notification never shows the credentials of a URL
let ui = redactingUi(realUi);
let testMode = false; // the extension runs under --extensionTestsPath (scripts/live-test.js)
const testLog = []; // Test mode: the lines of the log, without their timestamp
const testCalls = []; // Test mode: the dialogs shown, as recorded by the test `ui`
const testReveals = []; // Test mode: tree node ids revealed by revealRepo and Show
let testRefreshDuringReveal = false; // Test mode: the next reveal of revealRow is followed by a refresh
const testToggles = []; // Test mode: `+<id>` / `-<id>` of the rows opened and closed in the view
const pendingRevealRepos = new Set(); // normalized URLs confirmed via invite link, to reveal after first sync
// normalized URL or folder -> { preset, synced, link? } for a repository added (or an invite link opened) from this
// window: preset to pre-select ('' for none), synced once a sync of it has ended here, link ({ branch }) for a link to a
// repository already followed that came before the first apply (it then says why no picker opens); the picker opens
// once its catalog can be read (openPendingPresets)
const pendingPresets = new Map();
let testResponder = () => undefined;
let testChangedPaths = null;

let output;
let statusItem;
let treeProvider;
let treeView;
let outsideProvider;
let outsideView;
let registrar = null;
let api = null;
let catalog = { plugins: [], warnings: [] }; // the merged catalog of the repositories that are loaded
let descs = []; // assignNames(listRepos(...)) of the last apply: every configured repository
// repo key -> readCatalog result (kept for repositories that are syncing; while a repository has a symbolic link, the
// last one read without)
let catalogs = new Map();
const linksByCommit = new Map(); // commit -> every symbolic link it records (lib/teamLinks.js)
// repo key -> { lastResult, lastCheck, syncing, syncs, changes, errorShown, updates, updateNotice, updatesBaseline }. syncs:
// the number of this window's syncs of it that ended (an apply's catalog read before the last one is stale). lastResult
// is the last sync (this window's or, from the state file, another window's); changes: { files, ahead } of a managed
// clone, null for a local one; updates: the update summary (refreshUpdates), null when there is none; updateNotice:
// what a sync just fetched, waiting for the marks to be named; updatesBaseline: record everything as seen at the next
// refreshUpdates (a new clone, a branch switch). code: { commit, code } of the commit the last apply read
// (lib/codeVersions.js); record: the record of accepted versions it read; paused: what was paused then (id -> entry);
// announcePauses: this window moved the clone, so the next refreshUpdates tells what it paused; knownPaused: the ids
// paused after the last apply. link: the error of the symbolic link that stops its copies, or null; clean: the last
// catalog read without one; pausesHeld: with a link, `code` and `record` are still those from before it.
const repoStates = new Map();
let missing = []; // repositories this project uses and the user doesn't follow (with where they are)
let unlocated = []; // names of repositories this project uses and its settings don't locate
const missingNotified = new Set(); // normalized urls already announced in this window
let knownSources = null; // Set of `${key}|${branch}` of the managed repositories, null until activation finished
let lastApplyErrors = 0;
const pollController = polling.createPollingController();
let watchers = [];
const repoTrees = new Map(); // repository folder -> its watchTree
let debounceTimer = null;
// how long the watchers wait for more file events before an apply or a partial-copy sync; the live runner shortens
// both through the test hook (`debounce`)
let applyDebounceMs = 1000;
let copyDebounceMs = 500;
let treeRestarts = 0; // the trees of watchTree whose watcher is restarting
let queue = Promise.resolve();
let storage = '';
let extensionRoot = ''; // the extension's folder: where resources/sample is
let lastGitCheck = null; // the result of the last Check git (Test mode reads it)
let partialCopies = new Map(); // plugin name -> { plugin, ids, hooksDisabled, holder, copyRoot, conflicts }
let managedCopyState;
let managedCopyPlans = new Map(); // repo key -> settings, catalog and revision used for its copies
let copyConflicts = []; // the conflicts of all copies, as given to buildConflictsNode
let diagnostics = null; // the DiagnosticCollection of the problems of lib/checks.js
let diagnosticsKey = ''; // what it holds, to replace it only when that changes
let copyWatcher = null;
let copyDebounce = null;
const copyRetry = createCopyRetry({
  delayMs: COPY_RETRY_MS,
  maxRetries: COPY_RETRY_MAX,
  onSync: () => enqueue(syncPartials),
  onApply: () => enqueue(doApply),
  log,
});
let checkboxChain = Promise.resolve();
const conflictShown = new Set();
const conflictsNotified = new Set(); // `${holder}|${rel}` of the partial-copy conflicts already announced
const loggedWarnings = new Set();

function log(message) {
  const text = redactUrls(message);
  if (output) {
    output.appendLine(`[${new Date().toISOString()}] ${text}`);
  }
  if (testMode) {
    testLog.push(text);
    if (testLog.length > 5000) {
      testLog.shift();
    }
  }
}

function stateOf(key) {
  let s = repoStates.get(key);
  if (!s) {
    s = {
      lastResult: null,
      lastCheck: null,
      syncing: false,
      syncs: 0,
      changes: null,
      errorShown: false,
      updates: null,
      updateNotice: null,
      updatesBaseline: false,
      defaultBranch: undefined,
      code: null,
      record: null,
      paused: new Map(),
      announcePauses: false,
      knownPaused: new Set(),
      link: null,
      clean: null,
      pausesHeld: false,
    };
    repoStates.set(key, s);
  }
  return s;
}

// Remembers the server's default branch a result carries (the sync and the state file record it).
function noteDefaultBranch(s, result) {
  if (result && typeof result.defaultBranch === 'string' && result.defaultBranch) {
    s.defaultBranch = result.defaultBranch;
  }
}

// ---- paths and settings ------------------------------------------------------------------------------------------

function paths() {
  const pluginsRoot = path.join(storage, '.cursor', 'plugins');
  return { pluginsRoot, filteredRoot: path.join(pluginsRoot, 'filtered'), draftsRoot: path.join(pluginsRoot, 'drafts') };
}

function cfg() {
  return vscode.workspace.getConfiguration(SECTION);
}

const { stringList } = projectSettings;

// The scopes of the project's settings (each workspace folder, then the workspace), see lib/projectSettings.js: `except`
// is a folder to leave out, `withWorkspace` false leaves the workspace scope out.
function settingScopes({ except = null, withWorkspace = true } = {}) {
  return projectSettings.projectScopes({
    folders: vscode.workspace.workspaceFolders || [],
    configOf: (f) => vscode.workspace.getConfiguration(SECTION, f.uri),
    workspaceConfigOf: cfg,
    targets: { folder: vscode.ConfigurationTarget.WorkspaceFolder, workspace: vscode.ConfigurationTarget.Workspace },
    except,
    withWorkspace,
  });
}

function intervalMinutes() {
  return Number(cfg().get('updateIntervalMinutes')) || 0;
}

function gitPath() {
  const value = vscode.workspace.getConfiguration('git').get('path');
  if (typeof value === 'string' && value) {
    return value;
  }
  if (Array.isArray(value)) {
    const first = value.find((v) => typeof v === 'string' && v);
    if (first) {
      return first;
    }
  }
  return 'git';
}

function readExistingClones(pluginsRoot) {
  const reposDir = path.join(pluginsRoot, 'repos');
  let entries;
  try {
    entries = fs.readdirSync(reposDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const clones = [];
  for (const e of entries) {
    if (!e.isDirectory() || sync.isTempCloneName(e.name) || e.name.startsWith('dup-')) {
      continue;
    }
    let cfgText = '';
    try {
      cfgText = fs.readFileSync(path.join(reposDir, e.name, '.git', 'config'), 'utf8');
    } catch {
      continue;
    }
    const origin = originUrl(cfgText);
    if (origin) {
      clones.push({ key: e.name, origin });
    }
  }
  clones.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return clones;
}

// Every configured repository, before it has a name (the drafts folder when it exists, then locals, then managed).
function rawRepos() {
  const { pluginsRoot, draftsRoot } = paths();
  let config = '';
  try {
    config = fs.readFileSync(path.join(pluginsRoot, 'repo', '.git', 'config'), 'utf8');
  } catch {
    // no clone of 0.4
  }
  return listRepos({
    repositories: parseRepositories(cfg().get('repositories')),
    localRepositories: parseLocalRepositories(cfg().get('localRepositories')),
    projectRepositories: projectRepositories(),
    drafts: isDirectory(draftsRoot) ? draftsRoot : '',
    pluginsRoot,
    storage,
    legacyOrigin: originUrl(config),
    existingClones: readExistingClones(pluginsRoot),
  });
}

function defaultBranchOf(d) {
  if (!isManaged(d)) {
    return '';
  }
  const s = stateOf(d.key);
  if (s.defaultBranch === undefined) {
    // not synced in this window yet: the last default branch any window recorded
    const recorded = readState(d.stateFile);
    let def = recorded && typeof recorded.defaultBranch === 'string' ? recorded.defaultBranch : '';
    if (!def && d.globalStateFile && d.globalStateFile !== d.stateFile) {
      const globalRecorded = readState(d.globalStateFile);
      def = globalRecorded && typeof globalRecorded.defaultBranch === 'string' ? globalRecorded.defaultBranch : '';
    }
    s.defaultBranch = def;
  }
  return s.defaultBranch;
}

function catalogNames(list) {
  const names = new Map();
  for (const d of list) {
    const c = catalogs.get(d.key);
    if (c) {
      names.set(d.key, c.name);
    }
  }
  return names;
}

// Every configured repository with its name (known from the last catalogs).
function listConfigured() {
  const list = rawRepos();
  return assignNames(list, catalogNames(list));
}

function isManaged(d) {
  return d.kind === 'managed' && !d.duplicateOf;
}

// The drafts folder with no plugin and no conflict in it: the view and the status tooltip leave it out.
function isEmptyDrafts(d) {
  return !stateOf(d.key).link && isEmptyDraftsRepo(d, catalog, copyConflicts);
}

// What the view and the messages call a repository (a repository listed twice has no name of its own).
function labelOf(d) {
  return d.name || baseName(d.source);
}

// VS Code's fsPath has a lower-case drive letter; Windows paths compare without case.
function samePath(a, b) {
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}

function managedSources() {
  return new Set(listConfigured().filter(isManaged).map((d) => `${d.key}|${d.branch}`));
}

function lockOf(repoKey) {
  const d = descs.find((x) => x.key === repoKey);
  return d ? d.lockFile : null;
}

// `cat`: the catalog the ids are read against (the incoming one, when asking what an update would pause).
function userSelection(cat = catalog) {
  const c = cfg();
  return {
    enabled: normalizeIds(cat, stringList(c.get('enabled'))),
    excluded: normalizeIds(cat, stringList(c.get('excluded'))),
  };
}

// The raw string values of a resource-scope project setting from workspace and folder settings.
function projectSettingValues(key) {
  return projectSettings.projectValues(settingScopes(), key);
}

// The ids the workspace and folder settings enable or disable (0.4 ids read as <repository>:<id>; never written back by themselves).
function projectOverrides(cat = catalog) {
  const { enabled, excluded } = rawProjectSelection();
  return { enabled: normalizeIds(cat, enabled), disabled: normalizeIds(cat, excluded) };
}

function rawProjectSelection() {
  return {
    enabled: [...projectSettingValues('projectEnabled'), ...projectSettingValues('projectPlugins')],
    excluded: projectSettingValues('projectDisabled'),
  };
}

// The repositories the project says it uses (workspace value and every folder's value of projectRepositories).
function projectRepositories() {
  return projectSettings.projectValues(settingScopes(), 'projectRepositories', parseProjectRepositories);
}

// 0.4 settings: teamPlugins.repoUrl + branch and localRepoPath move to repositories and localRepositories (user level).
async function migrateSettings() {
  const c = cfg();
  const globalValue = (key) => {
    const inspected = c.inspect(key);
    return inspected ? inspected.globalValue : undefined;
  };
  const moved = migratedSettings({
    repoUrl: globalValue('repoUrl'),
    branch: globalValue('branch'),
    localRepoPath: globalValue('localRepoPath'),
    repositories: globalValue('repositories'),
    localRepositories: globalValue('localRepositories'),
  });
  const target = vscode.ConfigurationTarget.Global;
  if (moved.repositories) {
    try {
      await c.update('repositories', moved.repositories, target);
      await c.update('repoUrl', undefined, target);
      await c.update('branch', undefined, target);
      log('moved teamPlugins.repoUrl to teamPlugins.repositories');
    } catch (err) {
      log(`cannot move teamPlugins.repoUrl to teamPlugins.repositories: ${err.message}`);
    }
  }
  if (moved.localRepositories) {
    try {
      await c.update('localRepositories', moved.localRepositories, target);
      await c.update('localRepoPath', undefined, target);
      log('moved teamPlugins.localRepoPath to teamPlugins.localRepositories');
    } catch (err) {
      log(`cannot move teamPlugins.localRepoPath to teamPlugins.localRepositories: ${err.message}`);
    }
  }
}

// ---- serialised refresh / apply ----------------------------------------------------------------------------------

function enqueue(fn) {
  const operation = queue.then(() => fn());
  queue = operation.catch((err) => log(`error: ${err && err.stack ? err.stack : err}`));
  return operation;
}

function apply() {
  return enqueue(doApply);
}

// keys: the repositories to sync (null: all); check: the keys whose URL or branch is new (say at once whether the
// server answers); ask: an update that would pause something waits for the user (`waiting`) instead of being installed.
function refresh({ sync: doSync, userInitiated = false, check = null, keys = null, ask = false } = {}) {
  return enqueue(() => doRefresh(doSync, userInitiated, check, keys, ask));
}

async function doRefresh(doSync, userInitiated, check, keys, ask) {
  const list = listConfigured();
  if (list.every((d) => d.kind === 'drafts')) {
    // the drafts folder alone is no repository: the view still offers to add one
    await vscode.commands.executeCommand('setContext', 'teamPlugins.state', 'unconfigured');
    scheduleOfflineRetry();
    await doApply();
    return;
  }
  await vscode.commands.executeCommand('setContext', 'teamPlugins.state', 'ready');
  if (!doSync) {
    await doApply();
    return;
  }
  const run = makeGit(gitPath());
  const targets = list.filter((d) => !d.duplicateOf && (!keys || keys.has(d.key)));
  if (targets.length === 0) {
    await doApply();
    return;
  }
  await syncAndApply(targets, {
    syncRepo: (d) => {
      const checking = !!(check && check.has(d.key));
      return syncRepo(d, run, { userInitiated, check: checking, ask: ask && !checking });
    },
    beforeApply(d) {
      const pending = d.normalized ? pendingPresets.get(d.normalized) : undefined;
      if (pending) {
        pending.synced = true; // the apply below may open its preset picker
      }
    },
    apply: doApply,
    async afterApply(d) {
      if (d.normalized && pendingRevealRepos.has(d.normalized)) {
        pendingRevealRepos.delete(d.normalized);
        await revealRepo(d.key);
      }
    },
    onError(stage, err, d) {
      const where = d ? `${stage} of ${labelOf(d)}: ` : '';
      log(`error: ${where}${err && err.stack ? err.stack : err}`);
    },
  });
  scheduleOfflineRetry();
}

// Syncs one repository: a managed clone is cloned or updated, a local one is only looked at.
async function syncRepo(d, run, { userInitiated, check, ask = false }) {
  const s = stateOf(d.key);
  if (d.kind === 'drafts') {
    s.lastCheck = new Date();
    return;
  }
  if (d.kind === 'local') {
    s.lastResult = await sync.localStatus({ run, repoDir: d.dir });
    s.lastCheck = new Date();
    return;
  }
  const hadClone = fs.existsSync(path.join(d.dir, '.git'));
  let checkFailed = false;
  s.syncing = true;
  updateStatus();
  treeProvider.refresh();
  // a branch the project pins: a branch not found names .vscode/settings.json, not the user settings
  const described = (result) =>
    d.projectBranch ? projectBranchResult(result, { url: d.url, branch: d.projectBranch }) : result;
  try {
    if (check) {
      // a new URL or branch: say at once whether the server answers, before the (possibly long) clone or fetch
      const c = described(await sync.checkRemote({
        run,
        cwd: storage,
        repoUrl: d.url,
        branch: d.branch,
        idleMs: sync.CHECK_IDLE_MS,
      }));
      if (c.kind !== 'reachable') {
        s.lastResult = c;
        noteDefaultBranch(s, c);
        checkFailed = true;
      } else if (vscode.window.state.focused) {
        ui.showInformationMessage(
          `Team plugins: ${d.url} is reachable${c.empty ? ' (empty repository)' : ''}. ${
            hadClone ? 'Updating' : 'Cloning'
          } it in the background.`,
        );
      }
    }
    if (!checkFailed) {
      s.lastResult = described(
        await sync.syncManaged({
          run,
          managedRepo: d.dir,
          repoUrl: d.url,
          branch: d.branch,
          lockFile: d.lockFile,
          stateFile: d.stateFile,
          log,
          machine: remoteMachine(),
          prepare: pauseCheck(d, run, ask),
        }),
      );
      noteDefaultBranch(s, s.lastResult);
    }
  } finally {
    s.syncing = false;
    s.syncs++;
  }
  s.lastCheck = new Date();
  if (checkFailed) {
    // only the window the user is looking at answers a settings change
    if (vscode.window.state.focused) {
      notifyAfterSync(s.lastResult, d, { hadClone, userInitiated: true });
    } else {
      log(`repository check failed for ${d.url}: ${s.lastResult.message}`);
    }
  } else {
    if (s.lastResult.kind === 'busy') {
      readStateFile(d); // another window is syncing: show what it recorded last; its next write re-applies here
    }
    if (s.lastResult.kind === 'cloned') {
      rewatchRepository(d.dir);
    }
    if (s.lastResult.kind === 'cloned' || s.lastResult.kind === 'switched') {
      s.updatesBaseline = true; // another clone or branch: nothing there is new to the user
    }
    notifyAfterSync(s.lastResult, d, { hadClone, userInitiated });
    if (s.lastResult.kind === 'switched') {
      log(`managed clone of ${labelOf(d)} now follows ${d.url} (${s.lastResult.branch})`);
    }
  }
}

// The buttons of a classified remote error (lib/remoteErrors.js `actions`); d: the repository.
const ACTIONS = {
  terminal: { label: 'Open terminal', run: (d) => openGitTerminal(d.url) },
  retry: { label: 'Sync now', run: () => vscode.commands.executeCommand('teamPlugins.syncNow') },
  showLog: { label: 'Show log', run: () => output.show() },
  repositories: {
    label: 'Open settings',
    run: () => vscode.commands.executeCommand('workbench.action.openSettings', 'teamPlugins.repositories'),
  },
  switchToDefault: {
    label: 'Switch to default branch',
    run: async (d) => {
      if (d.projectBranch) {
        return clearProjectBranch(d);
      }
      // the copies' edits reach the clone first: the sync that follows refuses to move a clone with local changes
      return (await flushedBeforeSwitch(d)) ? setRepositoryBranch(d, '') : undefined;
    },
  },
  pushToBranch: {
    label: 'Push to a new branch…',
    run: (d) => vscode.commands.executeCommand('teamPlugins.pushToBranch', { repo: d.key }),
  },
  pullRequest: {
    label: 'Open a pull request',
    run: (d) => vscode.commands.executeCommand('teamPlugins.pushToBranch', { repo: d.key, openPullRequest: true }),
  },
  retryPush: {
    label: 'Try again',
    run: (d) => vscode.commands.executeCommand('teamPlugins.commitAndPush', { repo: d.key }),
  },
};

// Failures that depend on the machine git runs on: in a remote window they are the remote machine's.
const MACHINE_REASONS = ['credentials', 'authFailed', 'sshAuth', 'hostKeyUnknown', 'hostKeyChanged'];

// In a remote window (Remote-SSH, WSL, dev container) the extension runs on the remote machine, with its git, clone
// and credentials: '' in a local window.
function remoteMachine() {
  return vscode.env.remoteName ? os.hostname() : '';
}

function showRemoteError(result, d) {
  const ids = (result.actions || []).filter((id) => ACTIONS[id]);
  if (!ids.includes('showLog')) {
    ids.push('showLog');
  }
  const machine = remoteMachine();
  const suffix =
    machine && MACHINE_REASONS.includes(result.reason)
      ? ` This window is connected to ${machine}: git runs there, with that machine's credentials and SSH keys.`
      : '';
  ui
    .showErrorMessage(`Team plugins (${labelOf(d)}): ${result.message}${suffix}`, ...ids.map((id) => ACTIONS[id].label))
    .then((choice) => {
      const id = ids.find((i) => ACTIONS[i].label === choice);
      if (id) {
        return ACTIONS[id].run(d);
      }
      return undefined;
    })
    .then(undefined, (err) => log(`remote error action failed: ${err.message}`));
}

// A terminal where git can ask what it can't ask in the background (SSH host key or passphrase, credential manager
// sign-in). No shell: git is the terminal's process, so the URL needs no quoting.
function openGitTerminal(url) {
  if (!url) {
    return;
  }
  const term = vscode.window.createTerminal({
    name: 'Team plugins: git',
    shellPath: gitPath(),
    shellArgs: ['ls-remote', '--', url, 'HEAD'],
  });
  term.show();
}

// Retries an unreachable server after OFFLINE_RETRY_MS, whatever the update interval is.
function scheduleOfflineRetry() {
  const minutes = intervalMinutes();
  const offline = listConfigured().some((d) => {
    const r = isManaged(d) ? stateOf(d.key).lastResult : null;
    return !!r && r.kind === 'offline';
  });
  pollController.scheduleOffline({
    minutes,
    hasOffline: offline,
    onTick: () => timedSync(polling.pollDelayMs(minutes)),
  });
}

// Whether a record of accepted versions exists for d's repository (an unreadable one counts as missing).
function recordExists(d) {
  try {
    return pausing.readRecord(recordFileOf(d)) !== null;
  } catch {
    return false;
  }
}

function notifyAfterSync(result, d, { hadClone, userInitiated }) {
  const s = stateOf(d.key);
  if (!['error', 'busy', 'offline'].includes(result.kind)) {
    s.errorShown = false; // a recovery re-arms the error notice
  }
  const name = labelOf(d);
  const ask = (kind, message, ...buttons) => ui[kind](message, ...buttons);
  switch (result.kind) {
    case 'cloned':
      if (recordExists(d)) {
        s.announcePauses = true; // a record from before: what this clone holds may be paused
      }
      if (!hadClone) {
        // the catalog of this clone is not read yet: its marketplace name is what the view will show
        const clonedName = repoName(readCatalog(d.dir).name) || name;
        ask(
          'showInformationMessage',
          `Team plugins: ${clonedName} cloned. Pick your plugins in the Team Plugins view.`,
          'Open view',
        )
          .then((choice) => {
            if (choice === 'Open view') {
              return openView();
            }
            return undefined;
          })
          .then(undefined, (err) => log(`cannot open Team Plugins view: ${err.message}`));
      }
      break;
    case 'updated':
      // refreshUpdates says who changed what, in the apply that follows: it needs the marks
      // (a notice still waiting, for the repair of a link, is said with this one)
      s.updateNotice = {
        from: s.updateNotice?.from ?? result.from, to: result.to,
        commits: (s.updateNotice?.commits ?? 0) + result.commits, kept: result.kept,
      };
      s.announcePauses = true;
      break;
    case 'switched':
      s.updateNotice = null; // one still waiting is about the other branch
      s.announcePauses = true;
      break;
    case 'waiting':
      askAboutUpdate(d, result);
      break;
    case 'conflict': {
      const key = `${d.key}|conflict:${result.head}|${result.upstream || ''}|${result.files.join(',')}`;
      if (conflictShown.has(key)) {
        break;
      }
      conflictShown.add(key);
      const shown = result.files.slice(0, 3).join(', ');
      const more = result.files.length > 3 ? ` and ${result.files.length - 3} more` : '';
      ask(
        'showWarningMessage',
        `Team plugins: ${result.behind} new commit(s) of ${name} conflict with your changes in ${shown}${more}, so its updates are paused. Push your changes to a new branch (this repository then follows it, and you can open a pull request), or discard them.`,
        'Push to a new branch…',
        'Show changes',
        'Discard local changes',
      )
        .then((choice) => {
          if (choice === 'Push to a new branch…') {
            return vscode.commands.executeCommand('teamPlugins.pushToBranch', { repo: d.key });
          }
          if (choice === 'Show changes') {
            return openView();
          }
          if (choice === 'Discard local changes') {
            return vscode.commands.executeCommand('teamPlugins.discardLocalChanges', { repo: d.key });
          }
          return undefined;
        })
        .then(undefined, (err) => log(`conflict action failed: ${err.message}`));
      break;
    }
    case 'offline':
      // a server that doesn't answer is quiet when a clone exists: the plugins keep working and the next update retries
      if (userInitiated || (!hadClone && !s.errorShown)) {
        s.errorShown = true;
        showRemoteError(result, d);
      } else {
        log(`update of ${name} skipped: ${result.message}`);
      }
      break;
    case 'error':
      if (userInitiated || !s.errorShown) {
        s.errorShown = true;
        showRemoteError(result, d);
      }
      break;
    default:
      break;
  }
}

// Filtered copies are shared by windows with the same selection; every window touches the copies it registered at each
// apply and every hour, and copies nobody touched for a week are removed.
const FILTERED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_ALIVE_MS = 60 * 60 * 1000;
let keepAliveTimer = null;

const isFilteredPath = (filteredRoot, p) => insideFolded(filteredRoot, p) && !samePath(filteredRoot, p);

// The folders directly under filteredRoot that hold the registered filtered copies (<name>-<hash>/<plugin folder>).
function filteredHolders(filteredRoot, registeredPaths) {
  return registeredPaths.filter((p) => isFilteredPath(filteredRoot, p)).map((p) => path.dirname(p));
}

function touchFiltered(holders) {
  const now = new Date();
  for (const p of holders) {
    try {
      fs.utimesSync(p, now, now);
    } catch {
      // removed meanwhile: the next apply makes it again
    }
  }
}

// ---- pausing (request 60) ----------------------------------------------------------------------------------------
// What a team update changed that runs code does not run until the user accepts it: lib/pausing.js decides, over the code
// each commit holds (lib/codeVersions.js), and the record <storage>/accepted/<key>.json holds what was accepted. A
// changed hook group or MCP server is off; a changed script keeps the version the copy has (`held`) and what runs it
// stays on; a plugin paused as a whole keeps its copy as it is (`frozen`).

const recordFileOf = (d) => pausing.recordFile(storage, d.normalized);
const codeCacheOf = (d) => path.join(storage, 'code', path.basename(recordFileOf(d)));

// The code of a commit of d's repository (in `dir`, a clone of it): the cache file, else git.
const codeAt = (d, commit, run, dir = d.dir) => pausing.codeAt({
  run, repoDir: dir, commit, cacheFile: codeCacheOf(d), workRoot: path.join(storage, 'incoming'),
});

// The record of a repository that has none on this machine: everything of every clone of it is accepted. A record that
// appeared meanwhile wins. checkout: what headOf read in d.dir, when the caller has it. Returns the record the file holds.
async function writeBaseline(d, run, checkout) {
  const { pluginsRoot } = paths();
  const dirs = [d.dir, d.globalDir, ...(d.otherClones || [])];
  for (const c of readExistingClones(pluginsRoot)) {
    if (normalizeUrl(c.origin) === d.normalized) {
      dirs.push(path.join(pluginsRoot, 'repos', c.key));
    }
  }
  const { record, count } = await pausing.writeBaseline({
    dirs,
    primaryDir: d.dir,
    checkout,
    run,
    cacheFile: codeCacheOf(d),
    workRoot: path.join(storage, 'incoming'),
    recordFile: recordFileOf(d),
    onCloneError: (dir, err) => log(`the code of ${dir} is left out of the baseline of ${labelOf(d)}: ${err.message}`),
  });
  log(`the versions of ${labelOf(d)} present now are accepted (${count} clone(s) read)`);
  return record;
}

// lib/pausing.js pausedBeyondOwn for a clone of d, with the user's email there.
const pausedBeyondOwn = (d, run, args) => pausing.pausedBeyondOwn({ ...args, run, repoDir: d.dir, selfOf: () => pausing.selfOf(run, d.dir) });

// Reads the code of the commit a managed clone is on, the record of accepted versions (the baseline when it has none),
// accepts what only the user's own commits brought and notes the clone's items. rawEff: the selection before pauses.
// Throws when something can't be read: the apply then keeps the copies as they are.
async function loadPauses(d, checkout, rawEff) {
  const s = stateOf(d.key);
  const run = makeGit(gitPath());
  const result = await pausing.loadPauses({
    run,
    repoDir: d.dir,
    cloneKey: d.key,
    checkout,
    cacheFile: codeCacheOf(d),
    workRoot: path.join(storage, 'incoming'),
    recordFile: recordFileOf(d),
    rawEff,
    prefix: `${d.name}:`,
    cachedCode: s.code,
    writeBaseline: () => writeBaseline(d, run, checkout),
  });
  s.code = result.code ? { commit: result.commit, code: result.code } : null;
  s.record = result.record;
}

// The selection with the pauses of every managed repository applied (what is registered and shown): { eff, raw, paused,
// held }. paused: id -> entry of lib/pausing.js pausedItems; held: plugin id -> the scripts a copy must not get.
function effectiveSelection(user = userSelection(), project = projectOverrides()) {
  const raw = selection.effective(catalog, user, project);
  const paused = new Map();
  const held = new Map();
  for (const d of descs) {
    const s = stateOf(d.key);
    if (!isManaged(d) || !isActive(d) || !s.code || !s.record) {
      continue;
    }
    const r = pausing.pausedItems({ code: s.code.code, record: s.record, eff: raw, prefix: `${d.name}:` });
    for (const [id, p] of r.paused) {
      paused.set(id, p);
    }
    for (const [id, files] of r.held) {
      held.set(id, files);
    }
  }
  return { eff: pausing.applyPauses(raw, paused), raw, paused, held };
}

const slimPaused = (p) => ({ id: p.id, kind: p.kind, name: p.name, pluginName: p.pluginName, whole: p.whole, reason: p.reason });

// The managed repository of a merged id.
const managedOfId = (id) => descs.find((x) => isManaged(x) && isActive(x) && x.name === repoOfId(id));

// The user ticked paused rows (ids of d's paused items and scripts): those, and nothing else, are accepted.
async function acceptPaused(d, ids) {
  const s = stateOf(d.key);
  if (!s.code) {
    return;
  }
  const { paused } = effectiveSelection();
  const record = await pausing.acceptPaused({
    recordFile: recordFileOf(d),
    cloneKey: d.key,
    commit: s.code.commit,
    code: s.code.code,
    paused,
    ids,
  });
  if (record) {
    s.record = record;
  }
}

// The user turns on what is not on now (the rows below `ids`): its current version is accepted, with the scripts that come
// with it (lib/pausing.js componentsToAccept). What is on already stays as it is.
async function acceptTurnedOn(ids) {
  const { raw } = effectiveSelection();
  for (const d of descs) {
    const s = stateOf(d.key);
    if (!isManaged(d) || !isActive(d) || !s.code || !s.record) {
      continue;
    }
    const record = await pausing.acceptTurnedOn({
      recordFile: recordFileOf(d),
      cloneKey: d.key,
      commit: s.code.commit,
      code: s.code.code,
      rawEff: raw,
      prefix: `${d.name}:`,
      ids,
    });
    if (record) {
      s.record = record;
    }
  }
}

// Runs an accepting step before a settings write: false (the user told, nothing written) when the record can't be written.
async function acceptedBeforeWrite(step) {
  try {
    await step();
    return true;
  } catch (err) {
    log(`cannot accept the new version: ${err.message}`);
    ui.showErrorMessage(`Team plugins: cannot accept the new version: ${err.message}`);
    return false;
  }
}

// The callback of syncManaged (lib/sync.js): what the update would pause. The baseline is written first, always: without
// it the first update after installing this version would be accepted as what was installed. A sync that doesn't ask
// (and a branch switch) gets []; otherwise the answer is the paused ids that aren't paused now, for the tree the update
// would give (the tip, or the first line of `git merge-tree --write-tree` when the clone is ahead).
function pauseCheck(d, run, ask) {
  return async ({ head, tip, ahead, switching }) => {
    const record = pausing.readRecord(recordFileOf(d)) || (await writeBaseline(d, run));
    if (switching || !ask) {
      return [];
    }
    let tree = tip;
    if (ahead > 0) {
      const merged = await run(['merge-tree', '--write-tree', head, tip], d.dir);
      if (merged.code !== 0) {
        throw new Error(`git merge-tree failed: ${merged.stderr || merged.stdout}`);
      }
      tree = merged.stdout.split(/\r?\n/)[0].trim();
    }
    const repos = await reposAndCatalogs();
    const self = repos.find((r) => r.desc.key === d.key);
    if (!self) {
      return []; // removed from the settings during the fetch: nothing of it runs
    }
    const prefix = `${self.desc.name}:`;
    const selectionWith = (own) => {
      const merged = mergeCatalogs(
        repos.filter((r) => isActive(r.desc)).map((r) => (r.desc.key === d.key ? { ...r, catalog: own } : r)),
      );
      return selection.effective(merged, userSelection(merged), projectOverrides(merged));
    };
    // what is paused already, from the commit the clone is on: at startup no apply has told it yet
    const now = await pausedBeyondOwn(d, run, {
      code: await codeAt(d, head, run), record, eff: selectionWith(readCatalog(d.dir)), prefix, revs: [head],
    });
    // What a link holds back was never shown as paused: this update may be the repair that makes it so.
    const { pausesHeld, paused: shown } = stateOf(d.key);
    const known = pausesHeld ? new Map([...now.paused].filter(([id]) => shown.has(id))) : now.paused;
    stateOf(d.key).knownPaused = new Set(known.keys());
    const incoming = await codeVersions.codeOf({ run, repoDir: d.dir, rev: tree, workRoot: path.join(storage, 'incoming') });
    const { paused } = await pausedBeyondOwn(d, run, {
      code: incoming.code, record: now.record, eff: selectionWith(incoming.catalog), prefix, revs: [tip, head],
    });
    return [...paused.values()].filter((p) => !known.has(p.id)).map(slimPaused);
  };
}

// Every configured repository with its name and catalog: [{ desc, catalog }]. Not `descs` and `catalogs`: the first
// sync of a session runs before any apply has filled them, and a question that found no repository would never be asked.
async function reposAndCatalogs() {
  const list = rawRepos().filter((d) => !d.duplicateOf);
  const read = new Map(list.map((d) => [d.key, catalogs.get(d.key) || readCatalog(d.dir)]));
  const named = assignNames(list, new Map([...read].map(([key, c]) => [key, c.name])));
  const former = await rememberRepoNames(named);
  return named.map((d) => ({ desc: { ...d, formerNames: former[d.key] || [] }, catalog: read.get(d.key) }));
}

// The question of an update that would pause something (state `waiting`): once a day per repository, whatever the
// number of windows (`asked` in the record). Not awaited: it waits for the user.
function askAboutUpdate(d, result) {
  // at startup no apply has read the marketplace's name yet
  const message = pausing.waitingMessage(repoName(readCatalog(d.dir).name) || labelOf(d), result.items);
  (async () => {
    let due = false;
    await pausing.updateRecord(recordFileOf(d), (record) => {
      if (!record || !pausing.askedDue(record.asked)) {
        return undefined;
      }
      due = true;
      return { ...record, asked: new Date().toISOString() };
    });
    if (!due) {
      log(`update of ${labelOf(d)} waits: ${message}`);
      return;
    }
    const choice = await ui.showInformationMessage(message, 'Update now', 'Later');
    if (choice === 'Update now') {
      await refresh({ sync: true, userInitiated: true, keys: new Set([d.key]) });
    }
  })().then(undefined, (err) => log(`cannot ask about the update of ${labelOf(d)}: ${err.message}`));
}

// Opens the view and reveals the paused row `first` (an entry of lib/pausing.js pausedItems).
async function showPausedRow(first) {
  await openView();
  const id = await revealRow(() => {
    if (!effectiveSelection().paused.has(first.id)) {
      return undefined; // accepted meanwhile: the rows drawn before that still say paused
    }
    let node = treeProvider.findPaused(first.id);
    if (!node) {
      treeProvider.getChildren();
      node = treeProvider.findPaused(first.id);
    }
    return node;
  });
  if (id && testMode) {
    testReveals.push(id);
  }
}

function staleCopyError() {
  return Object.assign(new Error('The plugin copy selection or catalog changed. Wait for the view to refresh and try again.'), {
    code: 'ESTALECOPY',
  });
}

// Other ticks than this window's were applied to the copies. Nothing retries it: a window of this computer catches up
// when its settings do, one of another computer sharing this machine over SSH waits for its user.
function otherTicksError() {
  return Object.assign(
    new Error("another window or computer applied other ticks to these plugin copies. To apply this window's ticks, change one or reload the window."),
    { code: 'ECOPYSELECTION' },
  );
}

function matchesCopyRepo(d, repos) {
  return repos.some((current) => current.key === d.key && current.branch === d.branch && samePath(current.dir, d.dir));
}

function checkManagedPlan(plan, settings) {
  if (plan?.problem) {
    throw plan.problem;
  }
  if (
    !plan || plan.user !== settings.user || plan.project !== settings.project || !matchesCopyRepo(plan.d, settings.repos) ||
    !managedCopyState.matches(plan.d.key, plan.revision, plan.user) || stateOf(plan.d.key).syncing ||
    copyState.catalogKey(readCatalog(plan.d.dir)) !== plan.catalog ||
    !pausing.pauseStateMatches({
      repoDir: plan.d.dir, checkout: plan.checkout, recordFile: recordFileOf(plan.d), acceptedRevision: plan.accepted,
    })
  ) {
    throw staleCopyError();
  }
}

// Why this one copy can't be synced now although its repository can (checkManagedPlan), or null.
function entryProblem(plan, entry) {
  return entry.revision === plan.revision ? null : plan.failed.get(entry.plugin.name) || staleCopyError();
}

function copySettings(repos = rawRepos()) {
  return {
    user: copyState.selectionKey(rawUserSelection()),
    project: copyState.selectionKey(rawProjectSelection()),
    repos,
  };
}

// The user's ticks have just changed, here or in another window of this computer: they may replace the recorded ones.
// Every repository this window observed adopts them, not only the ones with a plan now.
function adoptCopySelection() {
  for (const { key, err } of managedCopyState.adoptAll()) {
    const plan = managedCopyPlans.get(key);
    log(`cannot read plugin copy selection for ${plan ? labelOf(plan.d) : key}: ${err.message}`);
  }
}

const LINK_CODES = ['ETEAMLINK', 'ELINKCHECK']; // lib/teamLinks.js repoLink: a link, or a check that failed

function prepareManagedCopies({ plan, entries, settings, desired, copies, previous, oldPlan, readAt, filteredRoot }) {
  const { d } = plan;
  const lastOf = (entry) => {
    const last = previous.get(entry.plugin.name);
    return last?.holder === entry.holder ? last : undefined;
  };
  // A plugin that was on at the last apply: its copy can hold an edit the watcher has not sent yet (`unsent`: the
  // sync that looks for one has not succeeded).
  const justUnticked = (last) => !!last && (last.active || !!last.unsent);
  // A copy that can't be updated now: the plugin stays on it as it is (copyState.keepsCopy). The entry kept has no
  // current revision, so nothing is flushed from it before an apply succeeds.
  const keep = (entry, code) => {
    const { name } = entry.plugin;
    const last = lastOf(entry);
    // `unknown`: this window registered the copy without a sync, so what it holds was never checked
    const known = last?.unknown ? undefined : last;
    // A link lasts for days, also over restarts, and so can a check that fails (a folder that can't be read). Nothing
    // syncs meanwhile: the copy's own record says what it holds.
    const linked = LINK_CODES.includes(code);
    const recorded = linked ? builtWith(entry.holder) : known;
    const old = linked ? copyState.linkedSelection({ recorded, last, fresh: !oldPlan, ticked: entry.ticked }) : known;
    const running = registrar?.current.get(name) === entry.copyRoot;
    const stays = linked
      ? !!old && copyState.nothingOff(old, entry.ticked)
      : copyState.keepsCopy({ entry, old, running, fresh: !oldPlan, code, lockedCodes: LOCKED_CODES });
    if (entry.active && stays && fs.existsSync(entry.copyRoot)) {
      copies.set(name, {
        ...entry, ...known, ...old, active: true, unknown: !recorded, conflicts: known?.conflicts ?? [], revision: undefined,
      });
      desired.set(name, entry.copyRoot);
      return;
    }
    // not registered (off, or on and waiting for its copy): its conflicts and an edit not sent yet are not forgotten
    const unsent = justUnticked(last);
    if (unsent || last?.conflicts.length > 0) {
      copies.set(name, { ...last, active: false, unsent, revision: undefined });
    } else if (linked && !last && fs.existsSync(entry.copyRoot)) {
      // A window opened during the link: the copy can hold an edit that no sync has sent, which must still stop a branch
      // switch. Without a recorded selection, any file of the plugin counts.
      const ids = recorded?.ids ?? entry.plugin.children.map((c) => c.id);
      copies.set(name, { ...entry, ids, active: false, unsent: true, conflicts: [], revision: undefined });
    }
  };
  const keepAll = () => {
    for (const entry of entries) {
      keep(entry, LINK_CODES.includes(plan.problem?.code) ? plan.problem.code : null);
    }
  };
  try {
    if (plan.problem) {
      throw plan.problem;
    }
    const locked = lock.withLockSync(d.lockFile, () => {
      // rememberRepoNames and migrateIds can both yield to a sync after the initial catalog read.
      const state = stateOf(d.key);
      if (
        !matchesCopyRepo(d, settings.repos) || state.syncing || state.syncs !== readAt.get(d.key) ||
        copyState.catalogKey(readCatalog(d.dir)) !== plan.catalog ||
        // the pauses this apply decided by must still be the accepted versions (another window may have accepted more)
        !pausing.pauseStateMatches({
          repoDir: d.dir, checkout: plan.checkout, recordFile: recordFileOf(d), acceptedRevision: plan.accepted,
        })
      ) {
        throw staleCopyError();
      }
      plan.revision = managedCopyState.apply(d.key, plan.user);
      if (!plan.revision) {
        throw otherTicksError();
      }
      for (const entry of entries) {
        const { plugin, ids, hooksDisabled, held } = entry;
        try {
          if (!entry.frozen && (entry.active || (justUnticked(lastOf(entry)) && fs.existsSync(entry.copyRoot)))) {
            const holder = resolveHolderDir(filteredRoot, plugin, ids, hooksDisabled);
            const { actions, conflicts, skipped, notes } = syncCopy(plugin, ids, holder, hooksDisabled, held);
            logCopyActions(plugin, actions);
            logSkipped(plugin, skipped);
            logNotes(plugin, notes);
            entry.conflicts = conflicts;
          } else {
            entry.conflicts = readCopyConflicts(plugin, entry.holder);
            // a plugin paused as a whole is not touched: an edit waiting in its copy is sent once it is back
            entry.unsent = entry.frozen && justUnticked(lastOf(entry));
          }
          if (entry.active) {
            desired.set(plugin.name, entry.copyRoot);
          }
          if (entry.active || entry.conflicts.length > 0 || entry.unsent) {
            copies.set(plugin.name, { ...entry, revision: plan.revision });
          }
        } catch (err) {
          plan.failed.set(plugin.name, err); // not plan.problem: the repository's other plugins go on
          log(`cannot build the plugin copy of ${plugin.name}: ${err.message}`);
          keep(entry, err.code || '');
        }
      }
    });
    if (locked.kind === 'busy') {
      plan.problem = Object.assign(new Error('Another Cursor window holds the sync lock.'), { code: 'EBUSY' });
      keepAll();
    }
  } catch (err) {
    plan.problem = err;
    // no failed plugin for a link: the repository's row says it, and a failed one blocks every action (syncPartials)
    if (!['ECOPYSELECTION', 'ESTALECOPY', 'ETEAMLINK'].includes(err.code)) {
      for (const entry of entries.filter((e) => e.active)) {
        plan.failed.set(entry.plugin.name, err); // shown in the status bar
      }
    }
    keepAll();
  }
  if (plan.problem) {
    log(`cannot apply plugin copies for ${labelOf(d)}: ${plan.problem.message}`);
  }
}

async function doApply() {
  // read the catalog of every repository, except one that is syncing here: its folder is changing under git, so the
  // last catalog read stays in use until its sync ends
  const list = rawRepos();
  const observeErrors = new Map();
  for (const d of list.filter(isManaged)) {
    try {
      managedCopyState.observe(d.key);
    } catch (err) {
      observeErrors.set(d.key, err);
    }
  }
  const keys = new Set(list.map((d) => d.key));
  const readAt = new Map(); // repo key -> its `syncs` when its catalog was read outside a sync (refreshUpdates)
  const checkouts = new Map();
  for (const d of list) {
    const s = stateOf(d.key);
    if (d.duplicateOf || (s.syncing && catalogs.has(d.key))) {
      continue;
    }
    if (isManaged(d) && !observeErrors.has(d.key)) {
      try {
        checkouts.set(d.key, headOf(d.dir));
      } catch (err) {
        observeErrors.set(d.key, err);
      }
    }
    const disk = readCatalog(d.dir);
    if (!s.syncing) {
      readAt.set(d.key, s.syncs);
    }
    // while there is a link, the catalog read before it stays: a plugin or an item the link hides is not unticked
    // the folders of the catalog on disk are checked, whatever catalog is in use
    s.link = d.duplicateOf ? null : await teamLinks.repoLink({
      run: makeGit(gitPath()), repoDir: d.dir, folders: disk.folders, cache: linksByCommit,
      commit: isManaged(d) ? pausing.commitOf(checkouts.get(d.key)) : '',
    });
    if (!s.link && !disk.missing) {
      s.clean = disk;
    }
    catalogs.set(d.key, s.link && s.clean ? s.clean : disk);
  }
  for (const key of [...catalogs.keys()]) {
    if (!keys.has(key)) {
      catalogs.delete(key);
    }
  }
  const named = assignNames(list, catalogNames(list));
  const formerNames = await rememberRepoNames(named);
  descs = named.map((d) => (formerNames[d.key] && formerNames[d.key].length > 0 ? { ...d, formerNames: formerNames[d.key] } : d));
  const active = descs.filter(isActive);
  catalog = mergeCatalogs(active.map((d) => ({ desc: d, catalog: catalogs.get(d.key) })));
  openPendingPresets();
  for (const d of descs) {
    if (!d.duplicateOf && d.otherClones && d.otherClones.length > 0) {
      const key = `otherClones:${d.key}|${d.dir}|${d.otherClones.join('|')}`;
      if (!loggedWarnings.has(key)) {
        loggedWarnings.add(key);
        log(
          `${labelOf(d)}: using clone ${d.dir}; ${d.otherClones.length} other clone(s) on disk for the same repository: ${d.otherClones.join(', ')} (check them for unpublished changes)`,
        );
      }
    }
  }
  for (const d of descs) {
    const { link } = stateOf(d.key);
    if (link) {
      logOnce(`link:${d.key}:${link.message}`, `${labelOf(d)}: ${link.message}`);
    }
  }
  for (const w of catalog.warnings) {
    if (!loggedWarnings.has(w)) {
      loggedWarnings.add(w);
      log(`catalog warning: ${w}`);
    }
  }
  const rawSelection = copyState.selectionKey(rawUserSelection());
  if (active.filter(isManaged).every((d) => {
    try {
      return !observeErrors.has(d.key) && managedCopyState.mayApply(d.key, rawSelection);
    } catch (err) {
      observeErrors.set(d.key, err);
      return false;
    }
  })) {
    await migrateIds();
  }
  const user = userSelection();
  const project = projectOverrides();
  const settings = copySettings(); // with them: the reads below take a while, and the plans say which ticks they are for
  const pauseProblems = new Map();
  const rawEff = selection.effective(catalog, user, project);
  for (const d of active.filter(isManaged)) {
    // With a link, the pauses stay those from before it, like the catalog: nothing of the new commit is copied, and a
    // plugin it pauses as a whole would go off. A window that has none yet reads them once.
    const s = stateOf(d.key);
    s.pausesHeld = !!(s.link && s.code);
    if (!checkouts.has(d.key) || observeErrors.has(d.key) || s.pausesHeld) {
      continue;
    }
    try {
      await loadPauses(d, checkouts.get(d.key), rawEff);
    } catch (err) {
      pauseProblems.set(d.key, err);
      log(`cannot read what ${labelOf(d)} would pause: ${err.message}`);
    }
  }
  const { eff, held, paused } = effectiveSelection(user, project);
  for (const d of active.filter(isManaged)) {
    stateOf(d.key).paused = new Map([...paused].filter(([id]) => repoOfId(id) === d.name));
  }
  const { filteredRoot } = paths();
  const copies = new Map();
  const previous = partialCopies;
  const plans = new Map();
  for (const d of active.filter(isManaged)) {
    plans.set(d.key, {
      d, user: settings.user, project: settings.project,
      catalog: copyState.catalogKey(catalogs.get(d.key)), checkout: checkouts.get(d.key),
      accepted: stateOf(d.key).record ? stateOf(d.key).record.revision : null, // the record the pauses were decided by
      failed: new Map(), // the plugins whose copy could not be updated -> the error
    });
  }
  const entries = new Map([...plans.keys()].map((key) => [key, []]));
  // held: the scripts a copy must not receive yet; frozen: the plugin is paused as a whole and its copy isn't touched
  const addManagedCopy = (plugin, ids, hooksDisabled, active, frozen = false) => {
    const holder = path.join(filteredRoot, holderName(plugin, ids, hooksDisabled));
    const raw = eff.get(plugin.name).raw;
    entries.get(plugin.repoKey).push({
      plugin, ids, hooksDisabled, active, holder, copyRoot: copyRootOf(plugin, holder),
      partial: !raw.full || raw.hooksDisabled,
      held: held.get(plugin.name) || new Set(),
      frozen,
      ticked: { ids: [...raw.included], hooksDisabled: raw.hooksDisabled }, // with what is paused
    });
  };
  let retry = '';
  let retryApply = false;
  const desired = selection.desiredRegistrations(catalog, eff, (plugin, ids, hooksDisabled) => {
    if (plugin.managed) {
      addManagedCopy(plugin, ids, hooksDisabled, true);
      return null;
    }
    const d = active.find((x) => x.key === plugin.repoKey);
    const holder = resolveHolderDir(filteredRoot, plugin, ids, hooksDisabled);
    const copyRoot = copyRootOf(plugin, holder);
    const keep = () => {
      const old = [...previous.values()].find((e) => e.holder === holder);
      copies.set(plugin.name, { plugin, ids, hooksDisabled, holder, copyRoot, conflicts: old ? old.conflicts : [] });
      return copyRoot;
    };
    const syncOne = () => {
      const { link } = stateOf(plugin.repoKey);
      if (link) {
        throw link; // the copy stays as it is: nothing is written to it or from it
      }
      const { actions, conflicts, skipped, notes } = syncCopy(plugin, ids, holder, hooksDisabled);
      logCopyActions(plugin, actions);
      logSkipped(plugin, skipped);
      logNotes(plugin, notes);
      copies.set(plugin.name, { plugin, ids, hooksDisabled, holder, copyRoot, conflicts });
      return copyRoot;
    };
    const res = syncCopyLocked({
      lockFile: d.lockFile,
      copyRoot,
      syncOne,
      keep,
      lockedCodes: LOCKED_CODES,
    });
    if (res.error) {
      log(`cannot build the filtered copy of ${plugin.name}: ${res.error.message}`);
    }
    if (res.retry) {
      retry = res.retry;
    }
    if (res.retryApply) {
      retryApply = true;
    }
    return res.path;
  }, project);
  // a plugin read in place from a repository with a link has nothing to fall back on: it isn't loaded. When the check only
  // failed, one that runs stays, but a new one waits.
  for (const plugin of catalog.plugins) {
    const { link } = stateOf(plugin.repoKey);
    if (!plugin.managed && link && desired.get(plugin.name) === plugin.dir &&
      (link.code === 'ETEAMLINK' || registrar?.current.get(plugin.name) !== plugin.dir)) {
      desired.delete(plugin.name);
    }
  }
  for (const plugin of catalog.plugins) {
    const e = eff.get(plugin.name);
    if (plugin.managed && !e.active) {
      addManagedCopy(selection.withCopyOverrides(plugin, project), [], e.hooksDisabled, false, paused.get(plugin.name)?.whole === true);
    }
  }
  for (const plan of plans.values()) {
    const key = plan.d.key;
    plan.problem = stateOf(key).link || observeErrors.get(key) || pauseProblems.get(key);
    prepareManagedCopies({ plan, entries: entries.get(key), settings, desired, copies, previous, oldPlan: managedCopyPlans.get(key), readAt, filteredRoot });
    const problem = plan.problem || [...plan.failed.values()][0];
    // nothing to retry for other ticks or a link: a change of the settings or a file, or the next refresh, looks again
    if (problem && problem.code !== 'ECOPYSELECTION' && problem.code !== 'ETEAMLINK') {
      retryApply = true;
      retry ||= problem.code || 'plugin copy build failed';
    }
  }
  // a check that failed, in a managed or a local clone, may pass a moment later
  const unchecked = active.map((d) => stateOf(d.key).link).find((link) => link && link.code !== 'ETEAMLINK');
  if (unchecked) {
    retryApply = true;
    retry ||= unchecked.code;
  }
  managedCopyPlans = plans;
  copyRetry.finishApply({ retry, retryApply });
  warnDroppedCopies(partialCopies, copies, new Set([...entries.values()].flat().map((e) => e.holder)));
  partialCopies = copies;
  updateConflicts();
  updateDiagnostics();
  for (const [name, p] of [...desired]) {
    if (p === null) {
      desired.delete(name);
    }
  }
  checkProjectRepositories(project.enabled);
  lastApplyErrors = 0;
  if (registrar) {
    const result = await registrar.apply(desired);
    lastApplyErrors = result.errors.length;
    const keep = new Set([...desired.values(), ...registrar.current.values()]);
    const holders = filteredHolders(filteredRoot, [...keep]);
    holders.push(...[...copies.values()].filter((e) => e.plugin.managed && e.conflicts.length > 0).map((e) => e.holder));
    touchFiltered(holders);
    gcFiltered(filteredRoot, holders, FILTERED_MAX_AGE_MS);
  }
  if (watchers.length > 0) {
    watchRepositories(); // a clone or the drafts folder may have been created, by this window or another one
  }
  await refreshChanges();
  await refreshUpdates(readAt);
  outsideProvider.updateMatches(eff);
  updateStatus();
}

// The last names of the repositories this window follows (<storage>/repo-names.json, outside state/, which is
// watched), so a repository renamed through its marketplace.json keeps being found under its old name: records the
// names read now (`named`: the descriptions with their names) and returns { repository key: [former names] }. The file
// is read, changed and replaced under repo-names.json.lock, so two windows applying at once can't lose a name.
async function rememberRepoNames(named) {
  const file = path.join(storage, 'repo-names.json');
  const readable = (d) => catalogs.has(d.key) && fs.existsSync(d.dir);
  const compute = () => {
    let memory = {};
    try {
      memory = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // missing or damaged: starts again
    }
    return rememberNames(memory, named, readable);
  };
  let result = null;
  try {
    fs.mkdirSync(storage, { recursive: true });
    const locked = await lock.withLockRetry({ lockFile: `${file}.lock` }, () => {
      const r = compute();
      if (r.changed) {
        fsUtil.writeFileAtomic(file, JSON.stringify(r.memory, null, 2));
      }
      return r;
    });
    if (locked.kind === 'done') {
      result = locked.value;
    } else {
      log('cannot write repo-names.json: another window holds its lock');
    }
  } catch (err) {
    log(`cannot write repo-names.json: ${err.message}`);
  }
  if (!result) {
    result = compute(); // this refresh still uses the names it can tell
  }
  for (const r of result.renamed) {
    log(`repository ${r.from} is now named ${r.to}: its old ids are read with the new name`);
  }
  const former = {};
  for (const [key, e] of Object.entries(result.memory)) {
    if (e && Array.isArray(e.former)) {
      former[key] = e.former.filter((f) => typeof f === 'string');
    }
  }
  return former;
}

function rawUserSelection() {
  const c = cfg();
  return {
    enabled: stringList(c.get('enabled')),
    excluded: stringList(c.get('excluded')),
  };
}

// 0.4 ids in the user's lists (`review`, `review/skills/x`) become `<repository>:<id>`, once the catalog knows them,
// and ids of renamed repositories, plugins and items follow the renames.
async function migrateIds() {
  const c = cfg();
  for (const key of ['enabled', 'excluded']) {
    const raw = stringList(c.get(key));
    const next = normalizeIds(catalog, raw, { skipRepos: catalog.projectBranchRepos });
    if (next.join('\n') !== [...new Set(raw)].sort().join('\n')) {
      try {
        await c.update(key, next, vscode.ConfigurationTarget.Global);
        log(`teamPlugins.${key}: ids updated (0.4 ids, or renamed repositories, plugins or items)`);
      } catch (err) {
        log(`cannot move the ids of teamPlugins.${key}: ${err.message}`);
      }
    }
  }
}

// The repositories the project uses and the user doesn't follow: offered once per window, shown in the view.
function checkProjectRepositories(project) {
  const projRepos = projectRepositories();
  missing = missingRepos(projRepos, descs, project);
  unlocated = unlocatedRepos(project, projRepos, descs);
  for (const e of missing) {
    if (missingNotified.has(e.normalized)) {
      continue;
    }
    missingNotified.add(e.normalized);
    ui
      .showInformationMessage(
        `Team plugins: this project uses plugins from ${e.name || baseName(e.url)} (${e.url}), which you don't follow.`,
        'Add repository',
        'Not now',
      )
      .then((choice) => (choice === 'Add repository' ? addRepositoryEntry({ url: e.url }) : undefined))
      .then(undefined, (err) => log(`cannot add ${e.url}: ${err.message}`));
  }
  for (const name of unlocated) {
    const key = `unlocated:${name}`;
    if (!loggedWarnings.has(key)) {
      loggedWarnings.add(key);
      log(`this project uses repository ${name}, which you don't follow and its settings don't locate`);
    }
  }
}

function logCopyActions(plugin, actions) {
  for (const a of actions) {
    log(`synced ${plugin.name}/${a.rel}: ${a.action}`);
  }
}

// What a partial-copy sync left out (links that are not followed, and folders that can't be read), once per file and
// reason.
function logSkipped(plugin, skipped) {
  for (const s of skipped) {
    const key = `skip:${plugin.name}/${s.rel}:${s.reason}`;
    if (!loggedWarnings.has(key)) {
      loggedWarnings.add(key);
      const where = s.rel ? `${plugin.name}/${s.rel}` : plugin.name;
      log(`${where} left out of the ${plugin.managed ? 'plugin copy' : 'partial copy'}: ${s.reason}`);
      if (s.unreadable) {
        ui.showWarningMessage(`Team plugins: ${where}: ${s.reason}. Its files are not synced until it can be read again.`);
      }
    }
  }
}

// Nonfatal partial-copy issues (such as spelling differences or a failed holder note), once per location and reason.
function logNotes(plugin, notes) {
  for (const n of notes || []) {
    const key = `note:${plugin.name}/${n.rel}:${n.reason}`;
    if (!loggedWarnings.has(key)) {
      loggedWarnings.add(key);
      const where = n.rel ? `${plugin.name}/${n.rel}` : plugin.name;
      log(`${where}: ${n.reason}`);
    }
  }
}

// Reads the local changes of every managed clone (shown as a group in each repository; they enable Commit and push).
async function refreshChanges() {
  const run = makeGit(gitPath());
  for (const d of descs) {
    const s = stateOf(d.key);
    if (s.syncing) {
      continue; // git is busy in that clone: the view keeps what it showed
    }
    s.changes = null;
    if (isManaged(d) && fs.existsSync(path.join(d.dir, '.git'))) {
      try {
        s.changes = await sync.localChanges({ run, repo: d.dir, background: true });
      } catch (err) {
        s.changes = { files: [], ahead: 0, error: err.message };
        const key = `changes:${d.key}:${err.message}`;
        if (!loggedWarnings.has(key)) {
          loggedWarnings.add(key);
          log(`cannot read the local changes of ${labelOf(d)}: ${err.message}`);
        }
      }
    }
  }
  await vscode.commands.executeCommand(
    'setContext',
    'teamPlugins.hasChanges',
    descs.some((d) => isManaged(d) && hasChanges(stateOf(d.key))),
  );
  treeProvider.refresh();
}

function hasChanges(state) {
  const changes = state && state.changes;
  return !!changes && (changes.files.length > 0 || changes.ahead > 0);
}

// Reports a local-changes read failure (true) so a command never says "nothing to commit" when git failed.
function changesUnreadable(state, d) {
  if (state.changes && state.changes.error) {
    ui
      .showErrorMessage(`Team plugins: cannot read the local changes of ${labelOf(d)}: ${state.changes.error}`, 'Show log')
      .then((choice) => (choice === 'Show log' ? output.show() : undefined))
      .then(undefined, (err) => log(`cannot open log: ${err.message}`));
    return true;
  }
  return false;
}

// ---- update summary ----------------------------------------------------------------------------------------------

// What the user has seen of a repository: <storage>/seen/<key>.json (outside state/, which is watched too, so that
// marking an item seen applies in every window).
function seenFile(d) {
  return path.join(storage, 'seen', `${d.key}.json`);
}

// A repository the update summary follows: its plugins are loaded and it is a clone (the drafts are not tracked).
function tracksUpdates(d) {
  return isActive(d) && (d.kind === 'managed' || d.kind === 'local');
}

function updateCounts(marks, removed) {
  const counts = { new: 0, updated: 0, removed: removed.length };
  for (const mark of marks.values()) {
    counts[mark]++;
  }
  return counts;
}

function countTotal(counts) {
  return counts.new + counts.updated + counts.removed;
}

function logOnce(key, message) {
  if (!loggedWarnings.has(key)) {
    loggedWarnings.add(key);
    log(message);
  }
}

// The marks of every followed repository (after refreshChanges, in every apply), the notification of a sync, and the
// number on the view's icon. readAt: doApply's map of the catalogs it read outside a sync (repo key -> `syncs` then).
async function refreshUpdates(readAt) {
  const run = makeGit(gitPath());
  for (const d of descs) {
    const s = stateOf(d.key);
    if (!tracksUpdates(d) || s.syncing) {
      continue; // git is busy in that clone: the view keeps what it showed
    }
    if (readAt.get(d.key) !== s.syncs) {
      // its catalog was kept from before a sync that has ended since (a clone, a branch switch, a pull): marks and a
      // baseline would mix the old items with the new HEAD. The apply that follows that sync reads it again.
      continue;
    }
    // With a link, the catalog in use is the one from before it: compared with the new HEAD, it would give wrong marks and a
    // wrong baseline. The marks stay as they are, and a baseline or a notice waits for the repair.
    const oldCatalog = !!s.link && catalogs.get(d.key) === s.clean;
    if (!oldCatalog) {
      try {
        await updateRepo(d, s, run);
      } catch (err) {
        s.updates = null;
        logOnce(`updates:${d.key}:${err.message}`, `cannot read the updates of ${labelOf(d)}: ${err.message}`);
      }
    }
    // what this window's own move of the clone paused (a sync, a push, a merge, a switch): told once
    // (what a link holds back is told after the repair)
    const tell = s.announcePauses && !s.pausesHeld;
    const newlyPaused = tell ? [...s.paused.values()].filter((p) => !s.knownPaused.has(p.id)) : [];
    if (!s.pausesHeld) {
      s.announcePauses = false;
      s.knownPaused = new Set(s.paused.keys());
    }
    if (s.updateNotice && !oldCatalog) {
      const notice = s.updateNotice;
      s.updateNotice = null;
      try {
        await showUpdateNotice(d, s, notice, run, newlyPaused);
      } catch (err) {
        log(`cannot name the updates of ${labelOf(d)}: ${err.message}`);
      }
    } else if (newlyPaused.length > 0) {
      announcePaused(d, newlyPaused);
    }
  }
  updateBadge();
  treeProvider.refresh();
}

// Reads git at HEAD (once per HEAD), compares it with what the user has seen and stores the result in s.updates.
async function updateRepo(d, s, run) {
  const cat = catalogs.get(d.key);
  // no folder (yet, or any more): no marks. A first clone made by another window can end after this catalog was read,
  // and a baseline made from an empty catalog would make every item `new`.
  if (!cat || cat.missing) {
    s.updates = null;
    return;
  }
  const items = updates.updateItems(cat.plugins, d.dir);
  let summary = null;
  await updates.updateSeen(seenFile(d), async (latest) => {
    const record = s.updatesBaseline ? null : latest;
    const head = await updates.readHead({ run, repoDir: d.dir });
    if (!head) {
      return undefined;
    }
    const mcpFiles = updates.mcpFilesOf([...items, ...Object.values(record?.items || {})]);
    const pluginDirs = [...new Set(cat.plugins.map((p) => updates.pluginPath(p, d.dir)))].sort();
    const gitKey = JSON.stringify([mcpFiles, pluginDirs]);
    const cached = s.updates && s.updates.git;
    const git =
      cached && cached.complete && cached.head === head && cached.gitKey === gitKey
        ? cached
        : await updates.readGitData({ run, repoDir: d.dir, head, mcpFiles, pluginDirs });
    if (!git) {
      return undefined;
    }
    git.gitKey = gitKey;
    const fps = updates.fingerprints(items, git.tree, git.mcpTexts, git);
    const paths = new Map(items.map((i) => [i.id, i.path]));
    for (const p of cat.plugins) {
      paths.set(p.name, updates.pluginPath(p, d.dir));
    }
    for (const [id, entry] of Object.entries(record?.items || {})) {
      if (!paths.has(id) && entry && typeof entry.path === 'string') {
        paths.set(id, updates.removalPaths(entry, git)); // a removed item: its last change is the one that removed it
      }
    }
    const last = updates.lastChanges(paths, git.commits);
    if (record && git.commits.length > 0) {
      const mcpItems = [
        ...items
          .filter((i) => i.kind === 'mcp' && fps.has(i.id) && record.items[i.id]?.oid !== fps.get(i.id))
          .map((i) => ({ ...i, stopAt: record.items[i.id]?.commit || '' })),
        ...Object.entries(record.items || {})
          .filter(([id, entry]) => !items.some((i) => i.id === id) && entry && entry.kind === 'mcp' && typeof entry.path === 'string')
          .map(([id, entry]) => ({ id, kind: 'mcp', path: entry.path, name: entry.name, stopAt: entry.commit || '' })),
      ];
      if (mcpItems.length > 0) {
        const mcpLastKey = JSON.stringify(mcpItems.map((i) => [i.id, i.path, i.name, i.stopAt]).sort());
        if (!git.mcpLast || git.mcpLastKey !== mcpLastKey) {
          git.mcpLast = await updates.resolveMcpChanges({ run, repoDir: d.dir, mcpItems, commits: git.commits });
          git.mcpLastKey = mcpLastKey;
        }
        for (const item of mcpItems) {
          if (git.mcpLast.has(item.id)) {
            last.set(item.id, git.mcpLast.get(item.id));
          } else {
            last.delete(item.id);
          }
        }
      }
    }
    const result = updates.computeMarks({
      items,
      fps,
      record,
      last,
      self: git.self,
      head: git.head,
      git,
      renamed: git.renamed,
      plugins: cat.plugins,
    });
    // The files of each updated skill that differ from what the user saw (a skill with a root SKILL.md is one unit)
    const trees = new Map(); // tree id -> treeEntries, for this pass
    const files = new Map(); // local id -> fileChanges
    for (const item of items) {
      if (item.kind !== 'skill' || item.root || result.marks.get(item.id) !== 'updated') {
        continue;
      }
      const entry = result.record.items[item.id];
      if (typeof entry.oid !== 'string' || entry.oid === '') {
        continue; // not a tree id: treeEntries would refuse it anyway
      }
      let seen = trees.get(entry.oid) ?? s.updates?.trees?.get(entry.oid);
      if (!seen) {
        seen = await updates.treeEntries({ run, repoDir: d.dir, treeish: entry.oid });
      }
      if (!seen) {
        continue; // git cannot list it: no file marks, the skill stays one unit
      }
      trees.set(entry.oid, seen);
      const changes = updates.fileChanges({
        seen,
        seenTree: entry.oid,
        head: updates.skillFiles(git.tree, git.modes, item.path),
        files: entry.files,
      });
      if (changes.size === 0) {
        // every file was already seen one by one: the entry folds back into a plain one
        result.marks.delete(item.id);
        result.record.items[item.id] = updates.entryOf(item, fps.get(item.id), git.head);
        result.changed = true;
        continue;
      }
      files.set(item.id, changes);
    }
    summary = {
      git,
      items,
      fps,
      last,
      marks: result.marks,
      removed: result.removed,
      record: result.record,
      files,
      trees,
      counts: updateCounts(result.marks, result.removed),
    };
    return result.changed ? result.record : undefined;
  });
  s.updates = summary;
  if (summary) {
    s.updatesBaseline = false;
  }
}

// The ids (without the repository's name) of the items of d that the user's selection includes.
function enabledLocalIds(d) {
  const { eff } = effectiveSelection();
  const prefix = `${d.name}:`;
  const ids = new Set();
  for (const p of catalog.plugins.filter((x) => x.repoKey === d.key)) {
    const e = eff.get(p.name);
    for (const id of e ? e.included : []) {
      if (id.startsWith(prefix)) {
        ids.add(id.slice(prefix.length));
      }
    }
  }
  return ids;
}

// The notification of a sync that fetched commits: who changed which items (the enabled ones first). Commits that
// touch no item keep the plain message; commits that are all the user's own say nothing.
async function showUpdateNotice(d, s, notice, run, paused = []) {
  const u = s.updates;
  const range = await updates.rangeHashes({ run, repoDir: d.dir, from: notice.from, to: notice.to });
  const entries = u
    ? updates.noticeEntries({ marks: u.marks, removed: u.removed, last: u.last, range, items: u.items, enabled: enabledLocalIds(d) })
    : [];
  const message = updates.noticeMessage({
    repoName: labelOf(d),
    entries,
    kept: notice.kept,
    count: notice.commits,
    range,
    commits: u ? u.git.commits : [],
    self: u ? u.git.self : '',
    paused: paused.length > 0 ? pausing.pausedSentence(paused) : '',
  });
  if (!message) {
    return;
  }
  ui
    .showInformationMessage(message.text, ...(paused.length > 0 ? ['Show'] : []), ...(message.button ? ['What changed'] : []))
    .then((choice) => {
      if (choice === 'Show') {
        return showPausedRow(paused[0]);
      }
      return choice === 'What changed' ? vscode.commands.executeCommand('teamPlugins.whatChanged', { repo: d.key }) : undefined;
    })
    .then(undefined, (err) => log(`cannot show what changed in ${labelOf(d)}: ${err.message}`));
}

// What a move of the clone paused when no update notice is due.
function announcePaused(d, paused) {
  ui
    .showInformationMessage(`Team plugins: ${labelOf(d)}: ${pausing.pausedSentence(paused)}`, 'Show')
    .then((choice) => (choice === 'Show' ? showPausedRow(paused[0]) : undefined))
    .then(undefined, (err) => log(`cannot show the paused items of ${labelOf(d)}: ${err.message}`));
}

// The number on the view's icon: the items new, updated or removed since the user last looked, in every repository.
function updateBadge() {
  if (!treeView) {
    return;
  }
  let total = 0;
  for (const d of descs) {
    const u = tracksUpdates(d) ? stateOf(d.key).updates : null;
    total += u ? countTotal(u.counts) : 0;
  }
  treeView.badge =
    total > 0 ? { value: total, tooltip: `${total} new or updated team plugin item(s) since you last looked` } : undefined;
}

// Acknowledge the entries from the displayed summary. Other windows refresh through the seen/ watcher.
async function markItemsSeen(d, u, entries) {
  await writeSeenChanges(
    d,
    u,
    entries.map((item) => ({
      id: item.id,
      previous: u.record.items[item.id],
      entry: item.verb === 'removed' ? null : updates.entryOf(item, u.fps.get(item.id), u.git.head),
    })),
  );
}

// Acknowledge the files rels of an updated skill (u.files: the changed ones); the skill stays marked while any file of
// it is unseen.
async function markFilesSeen(d, u, item, rels) {
  const changes = u.files?.get(item.id);
  if (!changes || !rels.some((rel) => changes.has(rel))) {
    return;
  }
  const previous = u.record.items[item.id];
  const seen = previous && u.trees?.get(previous.oid);
  await writeSeenChanges(d, u, [
    seen
      ? {
          id: item.id,
          previous,
          seeFiles: {
            item,
            rels,
            seen,
            headFiles: updates.skillFiles(u.git.tree, u.git.modes, item.path),
            headTree: u.fps.get(item.id),
            head: u.git.head,
          },
        }
      : {
          id: item.id,
          previous,
          entry: updates.seeFiles({
            entry: previous,
            item,
            rels,
            changes,
            headTree: u.fps.get(item.id),
            head: u.git.head,
          }),
        },
  ]);
}

// Writes seen-record changes ({ id, previous, entry }) if HEAD is still the one the summary was built on.
async function writeSeenChanges(d, u, changes) {
  const run = makeGit(gitPath());
  try {
    await updates.updateSeen(seenFile(d), async (latest) => {
      const head = await updates.readHead({ run, repoDir: d.dir });
      return head === u.git.head ? updates.mergeSeen(latest, changes) : undefined;
    });
  } catch (err) {
    const message = `Cannot mark changes in ${labelOf(d)} as seen: ${err.message}`;
    log(message);
    ui.showErrorMessage(message);
    return;
  }
  await apply();
}

// An item node of the view ({ kind, key }, key = merged id): its repository, summary and item; null when the update
// summary does not know it.
function updateItemOf(node) {
  if (!node || typeof node.key !== 'string') {
    return null;
  }
  const repo = repoOfId(node.key);
  const d = descs.find((x) => tracksUpdates(x) && x.name === repo);
  const u = d && stateOf(d.key).updates;
  const id = node.key.slice(repo.length + 1);
  const item = u && u.items.find((i) => i.id === id);
  return item ? { d, u, item } : null;
}

function commitTitle(name, commit) {
  return commit ? `${name} (${commit.author}, ${updates.ago(commit.date, new Date())})` : `${name} (changes since you last looked)`;
}

// Opens the diff of an item between two revisions of its repository: a skill lists only the files that differ (one file
// as a diff, several as a multi-file diff). item: { kind, name, path }; a revision of '' is an absent side; title: a
// function of the shown name. pairs (a skill): the files to show, { rel, left, right } with a side { rev, path } or
// null when the file is absent there; computed from the two revisions when not given.
async function openItemDiff(d, item, { leftRev, rightRev, leftItem = item, title, pairs }) {
  const side = (rev, location, file = location.path) =>
    gitUri(d.dir, rev, file, location.kind === 'mcp' ? location.name : undefined);
  if (item.kind !== 'skill' || item.root || leftItem.root) {
    await vscode.commands.executeCommand('vscode.diff', side(leftRev, leftItem), side(rightRev, item), title(item.name));
    return;
  }
  if (!pairs) {
    const run = makeGit(gitPath());
    const listed = async (rev, dir) =>
      (await updates.treeEntries({ run, repoDir: d.dir, treeish: rev ? `${rev}:${dir}` : '' })) || new Map();
    const [before, after] = await Promise.all([listed(leftRev, leftItem.path), listed(rightRev, item.path)]);
    pairs = updates.changedFiles(before, after).map((rel) => ({
      rel,
      left: before.has(rel) ? { rev: leftRev, path: `${leftItem.path}/${rel}` } : null,
      right: after.has(rel) ? { rev: rightRev, path: `${item.path}/${rel}` } : null,
    }));
  }
  // an absent side is a document with an empty rev (vscode.changes needs both sides)
  const uri = (p, which) => (p[which] ? gitUri(d.dir, p[which].rev, p[which].path) : gitUri(d.dir, '', (p.right || p.left).path));
  if (pairs.length === 0) {
    ui.showInformationMessage(`No file of ${item.name} differs between these versions.`);
    return;
  }
  if (pairs.length === 1) {
    const p = pairs[0];
    await vscode.commands.executeCommand(
      'vscode.diff',
      uri(p, 'left'),
      uri(p, 'right'),
      title(p.rel === 'SKILL.md' ? item.name : `${item.name}/${p.rel}`),
    );
    return;
  }
  await vscode.commands.executeCommand(
    'vscode.changes',
    title(item.name),
    pairs.map((p) => [uri(p, p.right ? 'right' : 'left'), uri(p, 'left'), uri(p, 'right')]),
  );
}

// The pairs of the files of an updated skill that the user has not seen (changes: fileChanges), for openItemDiff.
function pairsOfChanges(u, item, changes) {
  return [...changes].map(([rel, c]) => ({
    rel,
    left: c.mark === 'new' ? null : { rev: c.seenTree, path: rel },
    right: c.mark === 'deleted' ? null : { rev: u.git.head, path: `${item.path}/${rel}` },
  }));
}

// The diff of a marked or removed item since the user last saw it; the item counts as seen once it is open.
async function openSeenDiff(d, u, entry) {
  const seen = entry.verb === 'new' ? undefined : u.record.items[entry.id];
  const leftItem =
    seen && updates.withRoot({ kind: seen.kind, path: seen.seenPath ?? seen.path, name: seen.seenName ?? seen.name }, seen);
  const changes = entry.verb === 'updated' ? u.files?.get(entry.id) : undefined;
  await openItemDiff(d, entry, {
    leftRev: seen?.commit || '',
    rightRev: entry.verb === 'removed' ? '' : u.git.head,
    leftItem,
    title: (label) => commitTitle(label, u.last.get(entry.id)),
    pairs: changes && pairsOfChanges(u, entry, changes),
  });
  await markItemsSeen(d, u, [entry]);
}

// The marked and the removed items of a repository, in the order the view shows them.
function changedEntries(u) {
  const entries = [];
  for (const item of u.items) {
    if (u.marks.has(item.id)) {
      entries.push(
        updates.withRoot(
          { id: item.id, kind: item.kind, name: item.name, path: item.path, verb: u.marks.get(item.id) },
          item,
        ),
      );
    }
  }
  for (const r of u.removed) {
    entries.push(updates.withRoot({ id: r.id, kind: r.kind, name: r.name, path: r.path, verb: 'removed' }, r));
  }
  return entries;
}

const VERB_WORDS = { new: 'added', updated: 'updated', removed: 'removed' };

async function whatChangedCommand(arg) {
  const hasUpdates = (d) => {
    const u = tracksUpdates(d) ? stateOf(d.key).updates : null;
    return !!u && countTotal(u.counts) > 0;
  };
  let d = repoFromArg(arg);
  if (!d) {
    if (!listConfigured().some(hasUpdates)) {
      ui.showInformationMessage('Nothing new since you last looked.');
      return;
    }
    d = await pickRepo(undefined, { filter: hasUpdates, placeHolder: 'Which repository?' });
    if (!d) {
      return;
    }
  }
  const u = tracksUpdates(d) ? stateOf(d.key).updates : null;
  if (!u || countTotal(u.counts) === 0) {
    ui.showInformationMessage(`Nothing new in ${labelOf(d)} since you last looked.`);
    return;
  }
  const entries = changedEntries(u);
  if (entries.length === 1) {
    await openSeenDiff(d, u, entries[0]);
    return;
  }
  const MARK_ALL = '$(check-all) Mark all as seen';
  const now = new Date();
  const picks = entries.map((e) => {
    const commit = u.last.get(e.id);
    const plugin = e.id.split('/')[0];
    const what = `${plugin} · ${KIND_LABELS[e.kind] || e.kind}`;
    return {
      label: `$(${e.verb === 'removed' ? 'trash' : TREE_ICONS[e.kind]}) ${e.name}`,
      description: commit ? `${what} · ${VERB_WORDS[e.verb]} by ${commit.author}, ${updates.ago(commit.date, now)}` : `${what} · ${VERB_WORDS[e.verb]}`,
      detail: commit ? commit.subject : undefined,
      entry: e,
    };
  });
  const picked = await ui.showQuickPick([{ label: MARK_ALL }, ...picks], {
    placeHolder: `${labelOf(d)}: ${entries.length} change(s) since you last looked`,
  });
  if (!picked) {
    return;
  }
  if (picked.label === MARK_ALL) {
    await markItemsSeen(d, u, entries);
  } else if (picked.entry) {
    await openSeenDiff(d, u, picked.entry);
  }
}

// A file row of a non-root skill ({ kind: 'file', item: merged key, rel }): { d, u, item, rel }, or null.
function skillFileOf(node) {
  if (!node || node.kind !== 'file' || typeof node.item !== 'string' || typeof node.rel !== 'string' || node.rel === '') {
    return null;
  }
  const found = updateItemOf({ key: node.item });
  return found && found.item.kind === 'skill' && !found.item.root ? { ...found, rel: node.rel } : null;
}

// The newest commit that touched a file of a skill.
function fileCommit(u, item, rel) {
  return updates.lastChanges(new Map([['f', `${item.path}/${rel}`]]), u.git.commits).get('f');
}

// Show changes on a file row of a skill: its diff since the user last saw it, or (not marked) its last change.
async function showFileChanges(node) {
  const found = skillFileOf(node);
  if (!found) {
    return;
  }
  const { d, u, item, rel } = found;
  const label = `${item.name}/${rel}`;
  const commit = fileCommit(u, item, rel);
  const c = u.files?.get(item.id)?.get(rel);
  if (c) {
    await openItemDiff(d, item, {
      pairs: pairsOfChanges(u, item, new Map([[rel, c]])),
      title: (l) => commitTitle(l, commit),
    });
    await markFilesSeen(d, u, item, [rel]);
    return;
  }
  if (!commit) {
    ui.showInformationMessage(`No commit of ${labelOf(d)} has changed ${label} yet.`);
    return;
  }
  const parent = await makeGit(gitPath())(['rev-parse', `${commit.hash}^`], d.dir);
  const full = `${item.path}/${rel}`;
  await openItemDiff(d, item, {
    pairs: [
      {
        rel,
        left: parent.code === 0 ? { rev: parent.stdout, path: full } : null,
        right: { rev: u.git.head, path: full },
      },
    ],
    title: (l) => `${l}: last change (${commit.author}, ${updates.ago(commit.date, new Date())})`,
  });
}

// The commit at which the record last saw the item `key` with everything accepted: this clone's, else another clone's,
// when git still has it. '' when there is none.
async function recordedCommit(d, record, key, run) {
  const clones = [record.items[d.key], ...Object.entries(record.items).filter(([k]) => k !== d.key).map(([, v]) => v)];
  for (const items of clones) {
    const entry = items && items[key];
    if (entry && typeof entry.commit === 'string' && entry.commit) {
      const r = await run(['cat-file', '-e', `${entry.commit}^{commit}`], d.dir);
      if (r.code === 0) {
        return entry.commit;
      }
    }
  }
  return '';
}

// Show changes on a paused row: its server entry, hook file, script or declared servers against the version the user
// accepted (nothing when it is new), whatever the update marks say. Nothing is accepted. Returns false when the node is
// not a paused row.
async function showPausedChanges(node) {
  const { paused } = effectiveSelection();
  const p = node && typeof node.key === 'string' ? paused.get(node.key) : undefined;
  const d = p ? managedOfId(p.id) : null;
  const s = d ? stateOf(d.key) : null;
  if (!p || !s || !s.code || !s.record) {
    return false;
  }
  const run = makeGit(gitPath());
  const rightRev = s.code.commit;
  const leftRev = await recordedCommit(d, s.record, pausing.itemKey({ kind: p.kind, path: p.path, name: p.name }), run);
  const title = leftRev ? `${p.name}: since the version you accepted` : `${p.name}: added by update`;
  const left = (file, server) => gitUri(d.dir, leftRev, file, server);
  const right = (file, server) => gitUri(d.dir, rightRev, file, server);
  const pairs = [];
  if (p.whole) {
    // the manifest and the MCP files it reads, the ones that differ
    const files = p.components.flatMap((c) => c.files || []);
    if (files.length > 0) {
      const args = leftRev ? ['diff', '--name-only', '--no-renames', '-z', leftRev, rightRev] : ['ls-tree', '--name-only', '-z', rightRev];
      const listed = await run([...args, '--', ...files], d.dir, undefined, { trim: false });
      for (const file of listed.stdout.split('\0').filter((f) => f !== '')) {
        pairs.push([left(file), right(file)]);
      }
    }
  } else if (p.kind === 'mcp') {
    pairs.push([left(p.path, p.name), right(p.path, p.name)]);
  } else {
    pairs.push([left(p.path), right(p.path)]);
  }
  if (pairs.length === 0) {
    ui.showInformationMessage(`No file of ${p.name} differs from the version you accepted.`);
  } else if (pairs.length === 1) {
    await vscode.commands.executeCommand('vscode.diff', pairs[0][0], pairs[0][1], title);
  } else {
    await vscode.commands.executeCommand('vscode.changes', title, pairs.map(([l, r]) => [r, l, r]));
  }
  const found = updateItemOf(node);
  if (found && found.u.marks.has(found.item.id)) {
    const { d: repo, u, item } = found;
    await markItemsSeen(repo, u, [updates.withRoot({ id: item.id, kind: item.kind, name: item.name, path: item.path, verb: u.marks.get(item.id) }, item)]);
  }
  const fileOf = skillFileOf(node); // a script of a skill
  if (fileOf) {
    await markFilesSeen(fileOf.d, fileOf.u, fileOf.item, [fileOf.rel]);
  }
  return true;
}

// Show changes on an item: its diff since the user last saw it, or (not marked) its last change.
async function showChangesCommand(node) {
  if (await showPausedChanges(node)) {
    return;
  }
  if (node && node.kind === 'file') {
    await showFileChanges(node);
    return;
  }
  const found = updateItemOf(node);
  if (!found) {
    return;
  }
  const { d, u, item } = found;
  if (u.marks.has(item.id)) {
    await openSeenDiff(
      d,
      u,
      updates.withRoot({ id: item.id, kind: item.kind, name: item.name, path: item.path, verb: u.marks.get(item.id) }, item),
    );
    return;
  }
  const commit = u.last.get(item.id);
  if (!commit) {
    ui.showInformationMessage(`No commit of ${labelOf(d)} has changed ${item.name} yet.`);
    return;
  }
  const parent = await makeGit(gitPath())(['rev-parse', `${commit.hash}^`], d.dir);
  await openItemDiff(d, item, {
    leftRev: parent.code === 0 ? parent.stdout : '',
    rightRev: u.git.head,
    title: (label) => `${label}: last change (${commit.author}, ${updates.ago(commit.date, new Date())})`,
  });
}

// A partial copy left behind (its plugin is now fully enabled, disabled or selected differently) is no longer synced:
// its unresolved conflict versions would only wait for the cleanup, so say where they are. A managed copy whose plugin
// left the catalog (`current`: the holders of the catalog just read), or runs from another copy now, is never synced
// again either: the edits that never reached the repository are listed too.
function warnDroppedCopies(before, after, current) {
  const kept = new Set([...after.values()].map((e) => e.holder));
  for (const entry of before.values()) {
    if (kept.has(entry.holder)) {
      continue;
    }
    const dropped = entry.plugin.managed && !current.has(entry.holder);
    if (!dropped && entry.plugin.managed && managedCopyPlans.get(entry.plugin.repoKey)?.problem) {
      continue;
    }
    let unsent = [];
    if (dropped) {
      try {
        unsent = unsentEdits(entry.holder);
      } catch (err) {
        log(`cannot read the dropped plugin copy of ${entry.plugin.name}: ${err.message}`);
      }
    }
    const conflicts = entry.conflicts || [];
    if (conflicts.length === 0 && unsent.length === 0) {
      continue;
    }
    const copy = entry.plugin.managed ? 'plugin copy' : 'partial copy';
    const withText = [
      ...(conflicts.length > 0 ? [`${conflicts.length} unresolved conflict(s)`] : []),
      ...(unsent.length > 0 ? [`${unsent.length} edit(s) that never reached the repository`] : []),
    ].join(' and ');
    log(`${copy} of ${entry.plugin.name} dropped with ${withText}: ${entry.copyRoot}`);
    ui
      .showWarningMessage(
        `Team plugins: the ${copy} of ${entry.plugin.name} is no longer used, with ${withText}. Its versions of those files stay in its folder.`,
        'Open files',
      )
      .then(async (choice) => {
        if (!choice) {
          return;
        }
        const files = [...conflicts.map((c) => c.copy), ...unsent.map((e) => e.copy)].filter((f) => fs.existsSync(f));
        if (files.length === 0) {
          ui.showInformationMessage(
            `The ${copy} deleted these files: ${[...conflicts.map((c) => c.rel), ...unsent.map((e) => e.rel)].join(', ')}. Folder: ${entry.copyRoot}`,
          );
          return;
        }
        for (const f of files) {
          await vscode.window.showTextDocument(vscode.Uri.file(f), { preview: false });
        }
      })
      .then(undefined, (err) => log(`cannot open the dropped copy's files: ${err.message}`));
  }
}

// Publishes the problems of the catalogs (lib/checks.js) as diagnostics: on the file in the repository and, for a
// plugin that has a partial copy, on the same file in the copy (the one an agent edits). The collection is replaced only
// when its content changes.
function updateDiagnostics() {
  if (!diagnostics) {
    return;
  }
  const all = [];
  for (const cat of catalogs.values()) {
    all.push(...(cat.problems || []));
    for (const plugin of cat.plugins || []) {
      all.push(...(plugin.problems || []));
      for (const child of plugin.children || []) {
        all.push(...(child.problems || []));
      }
    }
  }
  for (const d of descs) {
    const { link } = stateOf(d.key);
    if (link) {
      const file = link.linkPath ? path.join(d.dir, link.linkPath) : path.join(d.dir, '.cursor-plugin', 'marketplace.json');
      all.push({ file, line: 0, severity: 'error', message: link.message });
    }
  }
  const byFile = new Map();
  const add = (file, p) => {
    if (!byFile.has(file)) {
      byFile.set(file, []);
    }
    byFile.get(file).push(p);
  };
  for (const p of all) {
    if (p.file) {
      add(p.file, p);
    }
  }
  for (const { plugin, copyRoot, active } of partialCopies.values()) {
    if (active === false) {
      continue;
    }
    for (const [file, list] of [...byFile]) {
      const rel = path.relative(plugin.dir, file);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        continue;
      }
      const mirror = path.join(copyRoot, rel);
      if (fs.existsSync(mirror)) {
        for (const p of list) {
          add(mirror, p);
        }
      }
    }
  }
  // a marker records the version of the file's open document when it is set, and Cursor's ReadLints drops a marker
  // older than the document: an edit of an open file sets the diagnostics again even when they read the same
  const norm = (f) => (process.platform === 'win32' ? path.resolve(f).toLowerCase() : path.resolve(f));
  const versions = new Map(vscode.workspace.textDocuments.map((doc) => [norm(doc.uri.fsPath), doc.version]));
  const key = JSON.stringify(
    [...byFile]
      .flatMap(([file, list]) =>
        list.map((p) => JSON.stringify([file, versions.get(norm(file)) || 0, p.line, p.severity, p.message])),
      )
      .sort(),
  );
  if (key === diagnosticsKey) {
    return;
  }
  diagnosticsKey = key;
  diagnostics.clear();
  diagnostics.set(
    [...byFile].map(([file, list]) => [
      vscode.Uri.file(file),
      list.map((p) => {
        const row = Math.max(p.line, 1) - 1;
        const d = new vscode.Diagnostic(
          new vscode.Range(row, 0, row, 10000),
          p.message,
          p.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
        );
        d.source = 'Team plugins';
        return d;
      }),
    ]),
  );
}

// Rebuilds the list of partial-copy conflicts from partialCopies and announces the new ones. Returns whether the list
// changed.
function updateConflicts() {
  const before = copyConflicts.map((c) => `${c.holder}|${c.rel}`).join('\n');
  const list = [];
  for (const entry of partialCopies.values()) {
    for (const c of entry.conflicts || []) {
      list.push({
        plugin: entry.plugin.name,
        rel: c.rel,
        source: c.source,
        copy: c.copy,
        holder: entry.holder,
        repo: entry.plugin.repoKey,
        managed: entry.plugin.managed,
      });
    }
  }
  list.sort((a, b) => (a.plugin < b.plugin ? -1 : a.plugin > b.plugin ? 1 : a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  copyConflicts = list;
  const keys = new Set(list.map((c) => `${c.holder}|${c.rel}`));
  for (const key of [...conflictsNotified]) {
    if (!keys.has(key)) {
      conflictsNotified.delete(key);
    }
  }
  const fresh = list.filter((c) => !conflictsNotified.has(`${c.holder}|${c.rel}`));
  for (const c of fresh) {
    conflictsNotified.add(`${c.holder}|${c.rel}`);
  }
  if (fresh.length === 1) {
    const c = fresh[0];
    const node = buildConflictsNode([c], c.repo).children[0];
    ui
      .showWarningMessage(
        c.managed
          ? `Team plugins: the plugin copy has an unresolved edit to ${c.plugin}/${c.rel}. Both versions are kept until you choose one.`
          : `Team plugins: ${c.plugin}/${c.rel} was changed both in the repository and in a partial copy since the last sync. Both versions are kept until you choose one.`,
        'Compare',
        'Keep repository version',
        'Keep copy version',
      )
      .then((choice) => {
        if (choice === 'Compare') {
          return vscode.commands.executeCommand('teamPlugins.openConflict', node);
        }
        if (choice === 'Keep repository version') {
          return vscode.commands.executeCommand('teamPlugins.keepRepositoryVersion', node);
        }
        if (choice === 'Keep copy version') {
          return vscode.commands.executeCommand('teamPlugins.keepCopyVersion', node);
        }
        return undefined;
      })
      .then(undefined, (err) => log(`conflict action failed: ${err.message}`));
  } else if (fresh.length > 1) {
    ui
      .showWarningMessage(
        fresh.some((c) => c.managed)
          ? `Team plugins: plugin copies have unresolved edits to ${fresh.length} files. Both versions are kept until you choose one in the Conflicts group.`
          : `Team plugins: ${fresh.length} files were changed both in the repository and in a partial copy since the last sync. Both versions are kept until you choose one in the Conflicts group.`,
        'Show conflicts',
      )
      .then((choice) => (choice ? openView() : undefined))
      .then(undefined, (err) => log(`cannot open Team Plugins view: ${err.message}`));
  }
  return before !== list.map((c) => `${c.holder}|${c.rel}`).join('\n');
}

// A change of a partial copy goes to the repository (and the other way); the view then shows it in Local changes.
function syncPartials() {
  const entries = [...partialCopies.values()].filter((e) => !!lockOf(e.plugin.repoKey));
  for (const [repoKey, plan] of managedCopyPlans) {
    if (!entries.some((e) => e.plugin.repoKey === repoKey)) {
      entries.push({ plugin: { repoKey, managed: true, name: labelOf(plan.d) }, revision: plan.revision, guardOnly: true });
    }
    // a plugin whose copy failed and was not kept can still hold an edit: it blocks a commit too
    for (const name of plan.failed.keys()) {
      if (!partialCopies.has(name)) {
        entries.push({ plugin: { repoKey, managed: true, name }, guardOnly: true });
      }
    }
  }
  const settings = copySettings();
  const checked = new Map(); // repo key -> why its copies can't be flushed now, or null
  let needsApply = false;
  const flushed = flushPartialEntries({
    entries,
    lockOf: (e) => lockOf(e.plugin.repoKey),
    withLockSync: ({ lockFile }, fn) => lock.withLockSync(lockFile, fn),
    lockedCodes: LOCKED_CODES,
    syncOne: (entry) => {
      const { repoKey } = entry.plugin;
      // a link blocks an action only for a copy with something not sent (checkLinkedCopy); a guard entry has no copy
      const linked = (link) => (entry.guardOnly ? {} : checkLinkedCopy(entry, link));
      // a managed repository says it through its plan (checkManagedPlan)
      if (!entry.plugin.managed && stateOf(repoKey).link) {
        return linked(stateOf(repoKey).link);
      }
      if (entry.plugin.managed) {
        const plan = managedCopyPlans.get(repoKey);
        if (!checked.has(repoKey)) {
          // once per repository (it reads the whole catalog): its entries are flushed under one lock
          checked.set(repoKey, null);
          try {
            checkManagedPlan(plan, settings);
          } catch (err) {
            checked.set(repoKey, err);
          }
        }
        const problem = checked.get(repoKey) || entryProblem(plan, entry);
        if (problem?.code === 'ETEAMLINK') {
          return linked(problem);
        }
        if (problem) {
          needsApply = true;
          throw problem;
        }
        if (entry.guardOnly) {
          return;
        }
        if (!entry.active) {
          entry.conflicts = readCopyConflicts(entry.plugin, entry.holder);
          return { conflicts: entry.conflicts };
        }
      }
      let res;
      try {
        res = syncCopy(entry.plugin, entry.ids, entry.holder, entry.hooksDisabled, entry.held);
      } catch (err) {
        if (err.code !== 'ETEAMLINK') {
          throw err;
        }
        return linked(err); // a link made since the last apply
      }
      logCopyActions(entry.plugin, res.actions);
      logSkipped(entry.plugin, res.skipped);
      logNotes(entry.plugin, res.notes);
      entry.conflicts = res.conflicts;
      return {
        ...res,
        toSource: res.actions.some(
          (a) => a.action === 'toSource' || a.action === 'renamedInSource' || a.action === 'deletedInSource',
        ),
      };
    },
  });
  for (const r of flushed.repos.values()) {
    for (const e of r.errors) {
      log(`cannot sync the ${r.managed ? 'plugin copy' : 'partial copy'} of ${e.plugin}: ${e.message}`);
    }
  }
  copyRetry.finishSync({ retry: flushed.retry });
  if (needsApply && !debounceTimer) {
    // an apply already scheduled comes soon enough: pushing it back at each edit would starve it
    debouncedApply();
  }
  const changed = updateConflicts();
  if (flushed.toSource) {
    return refreshChanges()
      .then(updateStatus)
      .then(() => flushed);
  }
  if (changed) {
    treeProvider.refresh();
    updateStatus();
  }
  return flushed;
}

// Copy edits still waiting for the watcher's debounce go to the repository first, so that a commit includes them.
async function flushPartials() {
  if (copyDebounce) {
    clearTimeout(copyDebounce);
    copyDebounce = null;
  }
  return enqueue(async () => {
    // Another computer on this host applied other ticks. The user is acting here, so this window's ticks win, or its
    // copies could never be flushed. Checked before and after the apply that may be due: that apply is what finds out.
    const otherTicks = () => [...managedCopyPlans.values()].some((plan) => plan.problem?.code === 'ECOPYSELECTION');
    if (otherTicks()) {
      adoptCopySelection();
    }
    await applyIfStale();
    if (otherTicks()) {
      adoptCopySelection();
      await doApply();
    }
    return syncPartials();
  });
}

// Runs now the apply that is waiting for its debounce, or that a plan needs because the settings, the catalog or the
// clone's commit moved since: a command must not fail on what the next apply settles. Only from the queue (`enqueue`).
async function applyIfStale() {
  const settings = copySettings();
  const stale = [...managedCopyPlans.values()].some((plan) => {
    try {
      checkManagedPlan(plan, settings);
      return false;
    } catch {
      return true;
    }
  });
  if (debounceTimer || stale) {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    await doApply();
  }
}

function ensureFlushed(flushed, repoKey, opts) {
  const msg = flushBlockMessage(flushed && flushed.repos && flushed.repos.get(repoKey), opts);
  if (!msg) {
    return true;
  }
  log(msg);
  ui.showErrorMessage(`Team plugins: ${msg}`);
  return false;
}

// Copy edits not sent yet reach the clone before this window leaves its branch, so that the check for local changes sees
// them. False, with the message shown, when they can't.
async function flushedBeforeSwitch(d) {
  if (!fs.existsSync(path.join(d.dir, '.git'))) {
    return true;
  }
  return ensureFlushed(await flushPartials(), d.key, { action: 'switch branches' });
}

// After a clone was reset to the team version (discard), the partial copies of its plugins take the
// clone's side at the next apply: left as they are, their edits (newer than the last sync) would be copied back into the
// clone. They are updated in place (markCopySynced), not deleted: Windows refuses to delete a folder Cursor watches.
// The caller holds the repository lock (discardLocalChanges' `onReset`).
function resetPartialCopies(repoKey) {
  const plan = managedCopyPlans.get(repoKey);
  if (!plan) {
    return;
  }
  try {
    // Whatever the settings and catalog became meanwhile: this applies no selection, it only lets the clone win.
    for (const entry of partialCopies.values()) {
      if (entry.plugin.repoKey === repoKey && entry.active) {
        markCopySynced(entry.holder);
      }
    }
  } catch (err) {
    const message = `Cannot reset the plugin copies of ${labelOf(plan.d)} after discarding local changes. ${err.message}`;
    log(message);
    ui.showErrorMessage(`Team plugins: ${message}`);
  }
}

function startCopyWatcher() {
  const { filteredRoot } = paths();
  fs.mkdirSync(filteredRoot, { recursive: true });
  const onFile = (uri) => {
    const inside = [...partialCopies.values()].some((e) => {
      if (e.active === false) {
        return false;
      }
      const rel = path.relative(e.copyRoot, uri.fsPath);
      return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
    });
    if (inside) {
      debouncedSync();
    }
  };
  const debouncedSync = () => {
    if (copyDebounce) {
      clearTimeout(copyDebounce);
    }
    copyDebounce = setTimeout(() => {
      copyDebounce = null;
      enqueue(syncPartials);
    }, copyDebounceMs);
  };
  copyWatcher = watchTree(filteredRoot, onFile, debouncedSync);
}

function stopCopyWatcher() {
  if (copyWatcher) {
    copyWatcher.dispose();
    copyWatcher = null;
  }
  if (copyDebounce) {
    clearTimeout(copyDebounce);
    copyDebounce = null;
  }
  copyRetry.stop();
}

// ---- status bar --------------------------------------------------------------------------------------------------

function updateStatus() {
  if (!statusItem) {
    return;
  }
  const count = registrar ? registrar.current.size : 0;
  const states = descs.map((d) => [d, stateOf(d.key)]);
  const failedCopies = [...managedCopyPlans.values()].flatMap((plan) => [...plan.failed.keys()]);
  let text;
  if (states.some(([, s]) => s.syncing)) {
    text = '$(sync~spin) Team plugins';
  } else if (descs.every((d) => d.kind === 'drafts')) {
    text = '$(plug) Team plugins: not configured';
  } else if (!api) {
    text = '$(error) Team plugins';
  } else if (
    states.some(([d, s]) => repoStatus(d, s).problem) ||
    lastApplyErrors > 0 ||
    failedCopies.length > 0 ||
    copyConflicts.length > 0 ||
    states.some(([, s]) => s.changes && s.changes.error)
  ) {
    text = `$(warning) Team plugins: ${count}`;
  } else if (states.some(([d, s]) => isManaged(d) && s.lastResult && s.lastResult.kind === 'offline')) {
    text = `$(debug-disconnect) Team plugins: ${count}`; // after the warnings: being offline is the least of them
  } else {
    text = `$(plug) Team plugins: ${count}`;
  }
  statusItem.text = text;

  const lines = ['Team plugins'];
  if (remoteMachine()) {
    lines.push(`Machine: ${remoteMachine()} (remote window)`);
  }
  for (const [d, s] of states) {
    if (isEmptyDrafts(d)) {
      continue;
    }
    let line = `${labelOf(d)}: ${repoStatus(d, s).text}`;
    if (s.lastResult && s.lastResult.head) {
      line += ` · ${String(s.lastResult.head).slice(0, 7)}`;
    }
    if (hasChanges(s)) {
      line += ` · ${s.changes.files.length} file(s), ${s.changes.ahead} unpushed commit(s)`;
    } else if (s.changes && s.changes.error) {
      line += ' · local changes cannot be read';
    }
    if (d.otherClones && d.otherClones.length > 0) {
      line += ` · ${d.otherClones.length} other clone${d.otherClones.length === 1 ? '' : 's'} on disk`;
    }
    if (s.lastCheck) {
      line += ` · last check ${s.lastCheck.toTimeString().slice(0, 5)}`;
    }
    lines.push(line);
  }
  if (!api) {
    lines.push('vscode.cursor.plugins is missing in this Cursor');
  }
  if (copyConflicts.length > 0) {
    const type = copyConflicts.some((c) => c.managed) ? 'Plugin copy' : 'Partial copy';
    lines.push(`${type} conflicts: ${copyConflicts.length} (see the Conflicts groups)`);
  }
  if (failedCopies.length > 0) {
    lines.push(`Plugin copies not updated: ${failedCopies.join(', ')} (see the log)`);
  }
  if (lastApplyErrors > 0) {
    lines.push(`Registration errors: ${lastApplyErrors} (see the log)`);
  }
  const { eff: runningSelection, paused: pausedNow } = effectiveSelection();
  const cost = contextCost.selectionCost(catalog, runningSelection);
  lines.push(...contextCost.statusLines(cost));
  if (pausedNow.size > 0) {
    lines.push(`Paused until you review them: ${pausedNow.size}`);
  }
  if (registrar) {
    const { filteredRoot } = paths();
    const names = [...registrar.current].map(([name, p]) => {
      const entry = partialCopies.get(name);
      const suffix = isFilteredPath(filteredRoot, p) && (!entry?.plugin.managed || entry.partial) ? ' (partial)' : '';
      return name + suffix;
    });
    lines.push(`Active: ${names.join(', ') || 'none'}`);
  }
  statusItem.tooltip = lines.join('\n');
  if (treeView) {
    treeView.description = contextCost.viewDescription(cost);
  }
}

// ---- tree --------------------------------------------------------------------------------------------------------

// Codicons per node kind (shown after the checkbox).
const TREE_ICONS = {
  plugin: 'package',
  skill: 'sparkle',
  rule: 'law',
  command: 'terminal',
  agent: 'robot',
  mcp: 'plug',
  hooks: 'zap',
  hookEvent: 'symbol-event',
  folder: 'folder',
  file: 'file',
  more: 'ellipsis',
  error: 'warning',
  changes: 'git-commit',
  conflicts: 'warning',
  conflict: 'git-merge',
};
// The kinds of the selectable items below a plugin.
const ITEM_KINDS = ['skill', 'rule', 'command', 'agent', 'mcp'];

// Project items are marked by a file decoration (label colour + badge): plugin and item rows carry a
// team-plugins:/<key> resourceUri, which no other decoration provider touches.
const ITEM_SCHEME = 'team-plugins';
const CONFLICT_COLOR = 'teamPlugins.conflictForeground';
const decorationEmitter = new vscode.EventEmitter();
let projectStates = new Map(); // row uri -> { project: 'all' | 'some' | 'disabled' | 'someDisabled' | 'mixed' | null, mark: 'new' | 'updated' | null, paused: whether it or something in it is }

function itemUri(key) {
  return vscode.Uri.from({ scheme: ITEM_SCHEME, path: `/${key}` });
}

// The URI of a marked file or folder row of a skill (item: the skill's merged key, rel: its path in the skill); the
// query keeps it apart from any item key.
function fileUri(key, rel) {
  return vscode.Uri.from({ scheme: ITEM_SCHEME, path: `/${key}`, query: encodeURIComponent(rel) });
}

// The URI of the Conflicts group and its files, always coloured; the authority keeps it apart from any item key.
function conflictUri(id) {
  return vscode.Uri.from({ scheme: ITEM_SCHEME, authority: 'conflict', path: `/${id}` });
}

// The URI that carries a row's badge and colour: a row with a checkbox (a plugin, an item, a paused script) by its key, a
// marked file or a folder by its owner and path.
function rowUri(node) {
  if (node.checked !== undefined) {
    return itemUri(node.key);
  }
  const shown = (node.kind === 'file' || node.kind === 'folder') && node.item && (node.mark || node.pausedBelow);
  return shown ? fileUri(node.item, node.rel) : undefined;
}

// Records the project state, the mark and the pause of the plugin, item, file and folder rows; tells the decoration
// service only when it changed.
function updateProjectStates(nodes) {
  const next = new Map();
  const record = (row) => {
    const uri = rowUri(row);
    const paused = !!(row.paused || row.pausedBelow);
    if (uri && (row.project || row.mark || paused)) {
      next.set(uri.toString(), { project: row.project || null, mark: row.mark || null, paused });
    }
    for (const c of row.children || []) {
      record(c);
    }
  };
  nodes.filter((x) => x.kind === 'plugin').forEach(record);
  const flat = (map) => JSON.stringify([...map]);
  if (flat(next) !== flat(projectStates)) {
    projectStates = next;
    decorationEmitter.fire(undefined);
  }
}

const projectDecorations = {
  onDidChangeFileDecorations: decorationEmitter.event,
  provideFileDecoration(uri) {
    if (uri.scheme !== ITEM_SCHEME) {
      return undefined;
    }
    if (uri.authority === 'conflict') {
      return new vscode.FileDecoration(undefined, undefined, new vscode.ThemeColor(CONFLICT_COLOR));
    }
    const state = projectStates.get(uri.toString());
    const decoration = state ? itemDecoration(state.project, state.mark, state.paused) : null;
    if (!decoration) {
      return undefined;
    }
    // no tooltip: Cursor appends it to the row's own tooltip, which already has the project and mark lines
    return new vscode.FileDecoration(
      decoration.badge || undefined,
      undefined,
      decoration.color ? new vscode.ThemeColor(decoration.color) : undefined,
    );
  },
};

const CHANGE_ICONS = {
  modified: 'diff-modified',
  added: 'diff-added',
  untracked: 'diff-added',
  deleted: 'diff-removed',
  renamed: 'diff-renamed',
};

class OutsideTree {
  constructor(storageUri) {
    this.storageUri = storageUri;
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.emitter.event;
    this.visible = false;
    this.groups = [];
    this.nodes = new Map();
    this.sources = new Map();
    this.marks = new Map();
    this.scans = 0;
  }

  dispose() {
    this.emitter.dispose();
  }

  setVisible(visible) {
    if (this.visible === visible) {
      return false;
    }
    this.visible = visible;
    if (visible) {
      this.scan();
    }
    return true;
  }

  scan() {
    const remote = Boolean(vscode.env.remoteName);
    const projects = (vscode.workspace.workspaceFolders || [])
      .filter(({ uri }) => uri.scheme === 'file' || (remote && uri.scheme === 'vscode-remote'))
      .map(({ uri, name }) => ({ id: uri.toString(), dir: uri.fsPath, uri, name }));
    const home = (testMode && process.env.TEAM_PLUGINS_OUTSIDE_FIXTURE_HOME) || os.homedir();
    const homeFileUri = vscode.Uri.file(home);
    const remoteUri = [this.storageUri, ...projects.map(({ uri }) => uri)].find((uri) => uri.scheme === 'vscode-remote');
    this.remoteUri = remoteUri;
    const homeUri = remoteUri ? vscode.Uri.from({ scheme: remoteUri.scheme, authority: remoteUri.authority, path: homeFileUri.path }) : homeFileUri;
    this.sources = new Map([...projects, { id: 'personal', dir: home, uri: homeUri }].map((source) => [source.id, source]));
    this.groups = outside.scan(projects, home, remote);
    this.nodes.clear();
    const index = (nodes) => {
      for (const node of nodes) {
        this.nodes.set(node.id, node);
        if (node.children) {
          index(node.children);
        }
      }
    };
    index(this.groups);
    this.marks = outside.match(this.groups, catalog, effectiveSelection().eff, registrar?.current ?? new Map());
    if (testMode) {
      this.scans++;
    }
  }

  refresh() {
    if (!this.setVisible(Boolean(outsideView?.visible)) && this.visible) {
      this.scan();
    }
    if (this.visible) {
      this.emitter.fire();
    }
  }

  updateMatches(effective) {
    if (this.visible && outsideView?.visible) {
      this.marks = outside.match(this.groups, catalog, effective, registrar?.current ?? new Map());
      this.emitter.fire();
    }
  }

  getChildren(node) {
    if (node) {
      return this.nodes.get(node.id)?.children || [];
    }
    this.setVisible(Boolean(outsideView?.visible));
    return this.groups;
  }

  getTreeItem(node) {
    const states = vscode.TreeItemCollapsibleState;
    const state = node.children?.length ? node.kind ? states.Collapsed : states.Expanded : states.None;
    const item = new vscode.TreeItem(node.label, state);
    item.id = node.id;
    if (node.kind) {
      item.iconPath = new vscode.ThemeIcon(TREE_ICONS[node.error ? 'error' : node.kind]);
    }
    if (!node.file && (node.description || node.tooltip)) {
      item.description = node.description;
      item.tooltip = node.tooltip;
    }
    if (node.file) {
      const mark = this.marks.get(node.id);
      const enabled = mark?.enabled.length ? 'Also in enabled team plugin' : '';
      const linked = mark?.linked.length ? 'Linked to team plugin' : '';
      if (node.kind === 'hookEvent') {
        item.description = linked;
        item.tooltip = [node.fullRel || node.rel, linked && `${linked}: ${mark.linked.join(', ')}`].filter(Boolean).join('\n');
      } else {
        const state = node.trigger || (node.error !== node.label ? node.error : '');
        item.description = [state, enabled, linked, node.rel].filter(Boolean).join(' · ');
        item.tooltip = [
          node.fullRel || node.rel,
          node.trigger,
          node.globs?.join(', '),
          node.error,
          enabled && `${enabled}: ${mark.enabled.join(', ')}`,
          linked && `${linked}: ${mark.linked.join(', ')}`,
        ].filter(Boolean).join('\n');
      }
      item.contextValue = node.shareable ? 'outsideShareable' : 'outsideFile';
      item.command = { command: 'teamPlugins.openOutside', title: 'Open file', arguments: [node.id] };
    }
    return item;
  }

  fileUri(row) {
    if (row.source === 'other') {
      const fileUri = vscode.Uri.file(row.file);
      return this.remoteUri ? vscode.Uri.from({ scheme: this.remoteUri.scheme, authority: this.remoteUri.authority, path: fileUri.path }) : fileUri;
    }
    const source = this.sources.get(row.source);
    return source && vscode.Uri.joinPath(source.uri, ...row.rel.split('/'));
  }

  async open(id) {
    const row = this.nodes.get(id);
    if (!row?.file) {
      return undefined;
    }
    const uri = this.fileUri(row);
    if (uri && outside.isFile(row.file)) {
      try {
        return await vscode.window.showTextDocument(uri, { preview: true, preserveFocus: true });
      } catch {
        // The file may have been removed after the last scan or may be unreadable.
      }
    }
    ui.showInformationMessage('Team plugins: could not open the original file.');
    this.refresh();
    return undefined;
  }

  share(id) {
    const row = this.nodes.get(id);
    const source = row && this.sources.get(row.source);
    const item = outside.shareItem(row, source?.dir);
    if (!item) {
      ui.showInformationMessage('Team plugins: the file is no longer available to share.');
      this.refresh();
      return [];
    }
    const uri = this.fileUri(row);
    return [{ ...item, uri: item.kind === 'skill' ? vscode.Uri.joinPath(uri, '..') : uri }];
  }
}

class PluginTree {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
    this._parents = new Map(); // by id: a refresh makes new nodes, and `reveal` may hold an old one
    this.refreshes = 0;
    this._nodes = new Map();
    this._toShow = new Map(); // lib/treeModel.js rowsToShow of the current rows
    this._above = new Set(); // the ids of the rows above them
    this._shown = new Map(); // id -> state of those the view opened itself at
    this._showTimer = null;
  }

  refresh() {
    this.refreshes++;
    this._emitter.fire();
  }

  showing() {
    return this._showTimer !== null;
  }

  getParent(node) {
    return this._parents.get(node.id);
  }

  findById(id) {
    if (!this._nodes.size) {
      this.getChildren();
    }
    return this._nodes.get(id);
  }

  // The row of a paused plugin, item or script, by its key: a script's row is that of its file.
  findPaused(key) {
    return [...this._nodes.values()].find((n) => n.paused && n.key === key);
  }

  _index(nodes, parent) {
    for (const n of nodes) {
      this._nodes.set(n.id, n);
      this._parents.set(n.id, parent);
      if (n.children && n.children.length) {
        this._index(n.children, n);
      }
    }
  }

  getChildren(node) {
    if (node) {
      return node.children;
    }
    if (descs.length === 0) {
      updateProjectStates([]);
      return [];
    }
    const project = projectOverrides();
    const { eff, paused } = effectiveSelection(userSelection(), project);
    const states = new Map();
    for (const d of descs) {
      if (!isEmptyDrafts(d)) {
        defaultBranchOf(d);
        states.set(d.key, stateOf(d.key));
      }
    }
    const { roots, pluginNodes } = buildRepositoryTree({
      descs,
      catalog,
      catalogs,
      states,
      eff,
      project,
      conflicts: copyConflicts,
      missing,
      unlocated,
      machine: remoteMachine(),
      paused,
    });
    updateProjectStates(pluginNodes);
    this._parents.clear();
    this._nodes.clear();
    this._index(roots, undefined);
    this._toShow = rowsToShow(roots);
    this._above = new Set([...this._toShow.values()].flatMap((r) => r.parents));
    for (const id of this._shown.keys()) {
      if (!this._toShow.has(id)) {
        this._shown.delete(id); // marked or paused again later: shown again
      }
    }
    this.showRowsSoon();
    return roots;
  }

  // Opens the rows above what became paused, new or updated since the last time, so that a row the user closed stays
  // closed until something else happens below it. getTreeItem's state only counts the first time Cursor draws a row:
  // after that only `reveal` opens it. Waits while the view is hidden: `reveal` would bring it up.
  showRowsSoon() {
    if (this._showTimer || !treeView || !treeView.visible || rowsNotShown(this._toShow, this._shown).length === 0) {
      return;
    }
    this._showTimer = setTimeout(async () => {
      try {
        await this._showRows();
        this._showTimer = null;
        this.showRowsSoon(); // what changed meanwhile
      } catch (err) {
        this._showTimer = null; // the next refresh tries again
        log(`cannot open the rows that changed: ${err && err.message ? err.message : String(err)}`);
      }
    }, SHOW_ROWS_MS);
  }

  async _showRows() {
    const rows = this._toShow;
    const ids = rowsNotShown(rows, this._shown);
    const reveal = async (id, expand) => {
      const node = treeView.visible ? this.findById(id) : undefined;
      if (node) {
        await treeView.reveal(node, { select: false, focus: false, expand });
      }
    };
    // opening a row opens those above it
    for (const id of new Set(ids.map((i) => rows.get(i).parents.at(-1)).filter(Boolean))) {
      await reveal(id, true);
    }
    const first = ids.find((i) => rows.get(i).state === 'paused') || ids[0];
    if (first) {
      await reveal(first, false); // scrolls to it
    }
    if (treeView.visible) {
      for (const id of ids.filter((i) => this._toShow.has(i))) {
        this._shown.set(id, rows.get(id).state); // not one ticked or seen meanwhile
      }
    }
  }

  dispose() {
    clearTimeout(this._showTimer);
  }

  getTreeItem(node) {
    let state = vscode.TreeItemCollapsibleState.None;
    if (node.children.length) {
      state =
        node.kind === 'changes' || node.kind === 'conflicts' || node.kind === 'repo' || this._above.has(node.id)
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed;
    }
    const item = new vscode.TreeItem(node.label, state);
    item.id = node.id;
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.contextValue = node.contextValue;
    if (node.kind === 'repo') {
      item.iconPath = new vscode.ThemeIcon(node.icon);
      return item;
    }
    if (node.kind === 'missing') {
      item.iconPath = new vscode.ThemeIcon('warning');
      return item;
    }
    if (node.kind === 'change') {
      item.iconPath = new vscode.ThemeIcon(CHANGE_ICONS[node.status] || 'diff-modified');
    } else if (node.kind === 'changes' && node.error) {
      item.iconPath = new vscode.ThemeIcon('warning');
      item.command = { command: 'teamPlugins.showLog', title: 'Show log' };
    } else if (node.paused) {
      item.iconPath = new vscode.ThemeIcon('debug-pause', new vscode.ThemeColor(PAUSED_COLOR));
    } else if (node.problem) {
      const isError = node.problem === 'error';
      item.iconPath = new vscode.ThemeIcon(
        isError ? 'error' : 'warning',
        new vscode.ThemeColor(isError ? 'list.errorForeground' : 'list.warningForeground'),
      );
    } else if (TREE_ICONS[node.kind]) {
      item.iconPath = new vscode.ThemeIcon(node.kind === 'plugin' && node.partial ? 'pie-chart' : TREE_ICONS[node.kind]);
    }
    if (node.kind === 'conflicts' || node.kind === 'conflict') {
      item.iconPath = new vscode.ThemeIcon(TREE_ICONS[node.kind], new vscode.ThemeColor(CONFLICT_COLOR));
      item.resourceUri = conflictUri(node.id);
    }
    if (node.kind === 'error') {
      item.command = { command: 'teamPlugins.showLog', title: 'Show log' };
    } else if (node.kind === 'change') {
      item.command = { command: 'teamPlugins.openChange', title: 'Open changes', arguments: [node] };
    } else if (node.kind === 'conflict') {
      item.command = { command: 'teamPlugins.openConflict', title: 'Compare', arguments: [node] };
    } else if (rowUri(node)) {
      item.resourceUri = rowUri(node); // the icon stays the explicit one above; the URI carries the badge and the colour
    }
    if (node.checked !== undefined) {
      const checkState = node.checked ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
      item.checkboxState = node.checkboxTooltip ? { state: checkState, tooltip: node.checkboxTooltip } : checkState;
    }
    if (node.file && (node.checked !== undefined || node.kind === 'hookEvent' || node.kind === 'file')) {
      item.command = { command: 'teamPlugins.openItem', title: 'Open file', arguments: [node] };
    }
    return item;
  }

}

async function onCheckboxChange(e) {
  const before = userSelection();
  let user = before;
  const unchecked = [];
  const checkedNodes = [];
  const pausedTicks = [];
  for (const [node, state] of e.items) {
    if (node.checked === undefined) {
      continue;
    }
    const checked = state === vscode.TreeItemCheckboxState.Checked;
    if (checked && node.paused) {
      pausedTicks.push(node); // accepting is all a tick does on a paused row: the selection already includes it
      continue;
    }
    user = selection.toggle(catalog, user, node.key, checked);
    if (checked) {
      checkedNodes.push(node);
    } else {
      unchecked.push(node);
    }
  }
  // what the ticks turn on is accepted first: an apply between this and the settings write would see it on and paused
  const accepted = await acceptedBeforeWrite(async () => {
    for (const d of descs.filter((x) => isManaged(x) && isActive(x))) {
      const ids = pausedTicks.map((n) => n.key).filter((id) => repoOfId(id) === d.name);
      if (ids.length > 0) {
        await acceptPaused(d, ids);
      }
    }
    await acceptTurnedOn(checkedNodes.map((n) => n.key));
  });
  if (!accepted) {
    treeProvider.refresh(); // the boxes go back
    return;
  }
  if (pausedTicks.length > 0 && checkedNodes.length === 0 && unchecked.length === 0) {
    await apply();
    treeProvider.refresh();
    return;
  }
  const config = cfg();
  const raw = rawUserSelection();
  const persisted = selection.preserveBranchAliases(catalog, raw, user);
  for (const key of ['enabled', 'excluded']) {
    if (JSON.stringify(persisted[key]) !== JSON.stringify(raw[key])) {
      await config.update(key, persisted[key], vscode.ConfigurationTarget.Global);
    }
  }
  // unticking switches an item off, the project's enable override included (the user commits .vscode/settings.json)
  for (const node of unchecked) {
    await updateAllProjectScopes(node, (state) => selection.removeProjectEnabled(catalog, state, node.key));
  }
  // ticking switches an item on, clearing any project disable override for it
  for (const node of checkedNodes) {
    await updateAllProjectScopes(node, (state) => ({
      ...state,
      disabled: selection.removeFromProject(catalog, state.disabled, node.key),
    }));
  }
  treeProvider.refresh();
}

// ---- project commands --------------------------------------------------------------------------------------------

function readProjectScope(config, valueKey) {
  return projectSettings.readProjectScope(config, valueKey, (ids) => normalizeIds(catalog, ids));
}

async function writeProjectScope(config, target, valueKey, before, after, repoName, { addRepo }) {
  let repoEntry = null;
  if (addRepo) {
    // say where the repository is, so a teammate who doesn't follow it can be offered to add it
    const d = descs.find((x) => isActive(x) && x.name === repoName);
    if (d) {
      const origin = d.kind === 'local' ? localOrigin(d) : '';
      repoEntry = projectRepoEntry(d, origin);
      if (!repoEntry) {
        log(`cannot record where ${d.name} is: its clone has no origin URL`);
      }
    }
  }
  const repoInspected = config.inspect('projectRepositories');
  const prevRepos = repoInspected && repoInspected[valueKey];
  const updates = selection.projectScopeUpdates(before, after, {
    repoName,
    addRepo,
    repoEntry,
    prevRepos,
    hasRepos: Array.isArray(prevRepos),
  });
  for (const u of updates) {
    await config.update(u.key, u.value, target);
  }
}

async function pickProjectFolder() {
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length === 0) {
    ui.showErrorMessage('Open a folder first: project overrides are saved in its .vscode/settings.json.');
    return null;
  }
  if (folders.length > 1) {
    return (await ui.showWorkspaceFolderPick()) || null;
  }
  return folders[0];
}

async function clearOtherProjectScopes(chosenFolder, node, hasConflict, transform) {
  const repoName = repoOfId(node.key);
  const clearScope = async (otherConfig, valueKey, target) => {
    const prev = readProjectScope(otherConfig, valueKey);
    if (!hasConflict(prev)) {
      return;
    }
    const next = transform(prev);
    await writeProjectScope(otherConfig, target, valueKey, prev, next, repoName, { addRepo: false });
  };
  for (const s of settingScopes({ except: chosenFolder })) {
    await clearScope(s.config, s.valueKey, s.target);
  }
}

async function enableInProjectCommand(node, chosenFolder) {
  const folder = chosenFolder || (await pickProjectFolder());
  if (!folder) {
    return;
  }
  if (!(await acceptedBeforeWrite(() => acceptTurnedOn([node.key])))) {
    return;
  }
  const config = vscode.workspace.getConfiguration(SECTION, folder.uri);
  const before = readProjectScope(config, 'workspaceFolderValue');
  const after = selection.enableInProject(catalog, before, node.key);
  await writeProjectScope(
    config,
    vscode.ConfigurationTarget.WorkspaceFolder,
    'workspaceFolderValue',
    before,
    after,
    repoOfId(node.key),
    { addRepo: true },
  );
  // Clear conflicting disables in other workspace folders and workspace-level settings.
  await clearOtherProjectScopes(
    folder,
    node,
    (prev) => prev.hasDisabled,
    (prev) => ({
      ...prev,
      disabled: selection.clearDisabledOverride(catalog, prev.disabled, node.key),
    }),
  );
}

async function disableInProjectCommand(node) {
  const folder = await pickProjectFolder();
  if (!folder) {
    return;
  }
  const config = vscode.workspace.getConfiguration(SECTION, folder.uri);
  const before = readProjectScope(config, 'workspaceFolderValue');
  const after = selection.disableInProject(catalog, before, node.key);
  await writeProjectScope(
    config,
    vscode.ConfigurationTarget.WorkspaceFolder,
    'workspaceFolderValue',
    before,
    after,
    repoOfId(node.key),
    { addRepo: false },
  );
  // Clear conflicting enables in other workspace folders and workspace-level settings.
  await clearOtherProjectScopes(
    folder,
    node,
    (prev) => prev.hasEnabled || prev.hasLegacy,
    (prev) => selection.clearEnabledOverride(catalog, prev, node.key),
  );
}

async function updateAllProjectScopes(node, transform) {
  const repoName = repoOfId(node.key);
  const forLevel = async (config, valueKey, target) => {
    const before = readProjectScope(config, valueKey);
    if (!before.hasEnabled && !before.hasLegacy && !before.hasDisabled) {
      return;
    }
    const after = transform(before);
    await writeProjectScope(config, target, valueKey, before, after, repoName, { addRepo: false });
  };
  for (const s of settingScopes()) {
    await forLevel(s.config, s.valueKey, s.target);
  }
}

async function useProjectDefaultCommand(node) {
  await updateAllProjectScopes(node, (state) => selection.resetProjectOverride(catalog, state, node.key));
}

// ---- timer and watchers ------------------------------------------------------------------------------------------

function stopTimer() {
  pollController.dispose();
}

function startTimer() {
  pollController.update({
    minutes: intervalMinutes(),
    hasManaged: listConfigured().some(isManaged),
    onTick: (delayMs) => timedSync(delayMs),
  });
}

function readState(stateFile) {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return null; // none yet
  }
}

// A timed sync leaves out a repository another window synced less than half an interval ago (one fetch per interval,
// not one per window); the other window's state write reaches this window through the state/ watcher.
function timedSync(intervalMs) {
  const keys = new Set(
    listConfigured()
      .filter(isManaged)
      .filter((d) => !sync.recentlySynced(readState(d.stateFile), intervalMs))
      .map((d) => d.key),
  );
  if (keys.size === 0) {
    log('timed sync skipped: other windows synced every repository recently');
    return;
  }
  refresh({ sync: true, keys, ask: true });
}

function debouncedApply() {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    apply();
  }, applyDebounceMs);
}

// .git changes (fetch, the editor's own git status) don't change plugin files
function isGitPath(fsPath) {
  return /[\\/]\.git([\\/]|$)/.test(fsPath);
}

function stopWatchers() {
  for (const w of watchers) {
    w.dispose();
  }
  watchers = [];
  for (const tree of repoTrees.values()) {
    tree.dispose();
  }
  repoTrees.clear();
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function readStateFile(d) {
  const state = readState(d.stateFile);
  if (state && state.kind && state.kind !== 'busy') {
    const s = stateOf(d.key);
    s.lastResult = state;
    noteDefaultBranch(s, state);
    s.lastCheck = state.at ? new Date(state.at) : s.lastCheck;
  }
}

function startWatchers() {
  const stateDir = path.join(storage, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(stateDir), '*.json'));
  const onState = (uri) => {
    const d = listConfigured().find((x) => samePath(x.stateFile, uri.fsPath));
    if (d && !stateOf(d.key).syncing) {
      readStateFile(d);
      debouncedApply();
    }
  };
  w.onDidCreate(onState);
  w.onDidChange(onState);
  watchers.push(w);

  // what the user has seen: another window marking items seen reaches this one
  const seenDir = path.join(storage, 'seen');
  fs.mkdirSync(seenDir, { recursive: true });
  const seenWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(seenDir), '*.json'));
  seenWatcher.onDidCreate(() => debouncedApply());
  seenWatcher.onDidChange(() => debouncedApply());
  watchers.push(seenWatcher);

  // what the user accepted: another window accepting reaches this one; this window's own write (and a write that only
  // changes `items` or `asked`) carries the revision it already knows
  const acceptedDir = path.join(storage, 'accepted');
  fs.mkdirSync(acceptedDir, { recursive: true });
  const acceptedWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(acceptedDir), '*.json'));
  const onAccepted = (uri) => {
    let record;
    try {
      record = pausing.readRecord(uri.fsPath);
    } catch {
      return; // the next apply reads it again
    }
    const revision = record ? record.revision : null;
    const differs = listConfigured().some(
      (d) => isManaged(d) && samePath(recordFileOf(d), uri.fsPath) && (stateOf(d.key).record ? stateOf(d.key).record.revision : null) !== revision,
    );
    if (differs) {
      debouncedApply();
    }
  };
  acceptedWatcher.onDidCreate(onAccepted);
  acceptedWatcher.onDidChange(onAccepted);
  watchers.push(acceptedWatcher);

  const selections = path.join(storage, 'copy-selection');
  fs.mkdirSync(selections, { recursive: true });
  const selectionWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(selections), '*.json'));
  const onSelection = (uri) => {
    if (managedCopyPlans.has(path.basename(uri.fsPath, '.json'))) {
      debouncedApply();
    }
  };
  selectionWatcher.onDidCreate(onSelection);
  selectionWatcher.onDidChange(onSelection);
  watchers.push(selectionWatcher);

  watchRepositories();
}

// An edit inside a clone (an agent's, another window's partial copy, a direct edit) reaches this window's catalog,
// partial copies and Local changes. Only what changed in the list starts or stops: a watcher stopped right after its
// start is never released by Cursor (lib/treeWatcher.js). A missing clone is watched by the apply that follows its
// creation; a missing local repository is watched at once, since Cursor polls for the folder and nothing else would
// notice it.
function watchRepositories() {
  const dirs = new Set(
    listConfigured()
      .filter((d) => !d.duplicateOf && (d.kind !== 'managed' || fs.existsSync(d.dir)))
      .map((d) => d.dir),
  );
  for (const [dir, tree] of repoTrees) {
    if (!dirs.has(dir)) {
      tree.dispose();
      repoTrees.delete(dir);
    }
  }
  for (const dir of dirs) {
    if (!repoTrees.has(dir)) {
      repoTrees.set(dir, watchTree(dir, onRepoFile, debouncedApply));
    }
  }
}

// The folder was created or replaced: a watcher of the former one sees nothing in it.
function rewatchRepository(dir) {
  const tree = [...repoTrees].find(([watched]) => samePath(watched, dir))?.[1];
  if (tree) {
    tree.restart();
  } else if (watchers.length > 0) {
    watchRepositories();
  }
}

// .git changes (fetch, the editor's own git status) don't change plugin files
function onRepoFile(uri) {
  if (!isGitPath(uri.fsPath)) {
    debouncedApply();
  }
}

function isDirectory(fsPath) {
  try {
    return fs.statSync(fsPath).isDirectory();
  } catch {
    return false;
  }
}

// Watches every file below dir, the folders that appear later included (lib/treeWatcher.js); returns { dispose }.
// `catchUp` is called when changes may have been missed. The restarts are counted in `treeRestarts`, which the hook's
// `idle` waits for.
function watchTree(dir, onFile, catchUp) {
  return createTreeWatcher({
    onFile,
    isNewFolder: (uri) => !isGitPath(uri.fsPath) && isDirectory(uri.fsPath),
    catchUp,
    onBusy: (n) => {
      treeRestarts += n;
    },
    watch: (onCreate, onChange) => {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '**/*'));
      watcher.onDidCreate(onCreate);
      watcher.onDidChange(onChange);
      watcher.onDidDelete(onChange);
      return watcher;
    },
  });
}

// ---- activation --------------------------------------------------------------------------------------------------

// The repository a command was invoked on: a repository node, one of its groups, a change or a conflict node, or an
// object { repo: key } (what the notifications pass).
function repoFromArg(arg) {
  if (!arg) {
    return undefined;
  }
  const key = arg.kind === 'repo' ? arg.key : arg.repo;
  return key ? listConfigured().find((d) => d.key === key) : undefined;
}

// The repository a command acts on: the one it was invoked on, else the only one that passes filter, else the user's
// pick; undefined when there is none (or the pick was cancelled).
async function pickRepo(arg, { filter = () => true, placeHolder } = {}) {
  const given = repoFromArg(arg);
  if (given) {
    return given;
  }
  const list = listConfigured().filter(filter);
  if (list.length === 0) {
    return undefined;
  }
  if (list.length === 1) {
    return list[0];
  }
  const picked = await ui.showQuickPick(
    list.map((d) => ({ label: labelOf(d), description: d.source, d })),
    { placeHolder },
  );
  return picked ? picked.d : undefined;
}

// A managed clone with local changes, or whose changes could not be read (the commands then say why).
function hasWork(d) {
  const s = stateOf(d.key);
  return isManaged(d) && (hasChanges(s) || !!(s.changes && s.changes.error));
}

// The user-level value of a list setting, kept as it is written.
function globalList(config, key) {
  const inspected = config.inspect(key);
  return Array.isArray(inspected && inspected.globalValue) ? [...inspected.globalValue] : [];
}

// true when the entry was added, false when it was already in the settings.
// Every way of adding a repository ends here, so they all refuse the same URLs (a project's file may name any).
async function addRepositoryEntry({ url, branch }) {
  const invalid = repoUrlError(url);
  if (invalid) {
    ui.showErrorMessage(`Team plugins: cannot add ${url}. ${invalid}`);
    return false;
  }
  const config = cfg();
  const normalized = normalizeUrl(url);
  if (parseRepositories(config.get('repositories')).some((e) => normalizeUrl(e.url) === normalized)) {
    ui.showInformationMessage(`Team plugins: ${url} is already in teamPlugins.repositories.`);
    return false;
  }
  const next = [...globalList(config, 'repositories'), branch ? { url, branch } : { url }];
  await config.update('repositories', next, vscode.ConfigurationTarget.Global);
  return true;
}

function localOrigin(d) {
  if (!d || !d.dir) {
    return '';
  }
  try {
    const dotGit = path.join(d.dir, '.git');
    const stat = fs.statSync(dotGit);
    let gitDir = dotGit;
    if (!stat.isDirectory()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
      if (!m) {
        return '';
      }
      gitDir = path.resolve(d.dir, m[1].trim());
    }
    let configDir = gitDir;
    const commonFile = path.join(gitDir, 'commondir');
    if (fs.existsSync(commonFile)) {
      const commonRel = fs.readFileSync(commonFile, 'utf8').trim();
      if (commonRel) {
        configDir = path.resolve(gitDir, commonRel);
      }
    }
    return originUrl(fs.readFileSync(path.join(configDir, 'config'), 'utf8')) || '';
  } catch {
    return '';
  }
}

// Every way of opening the view from here goes through this: Cursor's own command can leave it blank after a reload.
const openView = createViewOpener({
  run: (command) => vscode.commands.executeCommand(command),
  isVisible: () => treeView.visible || outsideView.visible,
  log: (line) => log(line),
});

// Selects a row also while the view refreshes. treeView is only there once activated.
const revealRow = createRowRevealer({
  view: {
    get visible() {
      return treeView.visible;
    },
    get selection() {
      return treeView.selection;
    },
    onDidChangeSelection: (listener) => treeView.onDidChangeSelection(listener),
    reveal: (node, options) => {
      const revealed = treeView.reveal(node, options);
      if (testRefreshDuringReveal) {
        testRefreshDuringReveal = false;
        setTimeout(() => treeProvider.refresh(), 0);
      }
      return revealed;
    },
  },
  refreshes: () => treeProvider.refreshes,
  log: (line) => log(line),
});

async function revealRepo(repoKey) {
  await openView();
  const id = `repo:${repoKey}`;
  const revealed = await revealRow(
    () => {
      let node = treeProvider.findById(id);
      if (!node) {
        treeProvider.getChildren();
        node = treeProvider.findById(id);
      }
      return node;
    },
    { focus: true },
  );
  if (revealed && testMode) {
    testReveals.push(revealed);
  }
}

async function copyInviteLinkCommand(arg, context) {
  const d = await pickRepo(arg, {
    filter: (x) => x.kind !== 'drafts',
    placeHolder: 'Repository to copy an invite link for',
  });
  if (!d) {
    return;
  }
  const target = invite.inviteTarget(d, { readOrigin: localOrigin });
  if (!target.ok) {
    const msg = target.error.startsWith('has ')
      ? `Team plugins: ${labelOf(d)} ${target.error}`
      : `Team plugins: ${labelOf(d)}: ${target.error}`;
    ui.showWarningMessage(msg);
    return;
  }
  let preset = '';
  const declared = (catalogs.get(d.key) || {}).presets || [];
  if (declared.length > 0) {
    const choice = await ui.showQuickPick(
      [
        { label: 'No preset', description: 'your teammate still sees every preset' },
        ...declared.map((p) => ({ label: p.name, description: p.description, preset: p.name })),
      ],
      { placeHolder: `Preset the invite link to ${labelOf(d)} pre-selects` },
    );
    if (!choice) {
      return;
    }
    preset = choice.preset || '';
  }
  const link = invite.buildInviteLink({
    scheme: vscode.env.uriScheme || 'cursor',
    extensionId: context.extension.id,
    url: target.url,
    branch: target.branch,
    preset,
  });
  await ui.writeClipboard(link);
  ui.showInformationMessage(
    `Team plugins: copied invite link for ${labelOf(d)}${preset ? ` (preset ${preset})` : ''} to the clipboard.`,
  );
}

async function handleInviteUri(uri) {
  const parsed = invite.parseInviteUri(uri);
  if (!parsed.ok) {
    log(`invite link rejected: ${parsed.error}`);
    ui.showWarningMessage(`Team plugins: invalid invite link: ${parsed.error}`);
    return;
  }
  const { url, branch } = parsed;
  const normalized = normalizeUrl(url);
  const existing = invite.findConfiguredRepo(listConfigured(), normalized, { readOrigin: localOrigin });
  if (existing) {
    await revealRepo(existing.key);
    if (parsed.preset) {
      const followed = descs.find((x) => x.key === existing.key);
      const read = catalogs.get(existing.key);
      if (!followed || !read) {
        // Cursor started the extension for this link: the first apply hasn't read the repository yet
        pendingPresets.set(existing.normalized, { preset: parsed.preset, synced: true, link: { branch } });
        return;
      }
      if (read.presets && read.presets.length > 0) {
        await offerPresets(followed, { preselect: parsed.preset });
        return;
      }
    }
    ui.showInformationMessage(invite.alreadyConfiguredMessage(existing, { label: labelOf(existing), branch }));
    return;
  }
  const detailLines = [url];
  if (branch) {
    detailLines.push(`Branch: ${branch}`);
  }
  if (parsed.preset) {
    detailLines.push(`Preset: ${parsed.preset}`);
  }
  detailLines.push(
    'Team plugins will clone this repository with your git credentials. Its plugins stay unticked until you pick a preset or enable them in the Team Plugins view.',
  );
  const choice = await ui.showInformationMessage(
    'Add team plugin repository?',
    { modal: true, detail: detailLines.join('\n') },
    'Add repository',
  );
  if (choice !== 'Add repository') {
    return;
  }
  pendingRevealRepos.add(normalized);
  pendingPresets.set(normalized, { preset: parsed.preset, synced: false });
  try {
    if (!(await addRepositoryEntry({ url, branch }))) {
      // added meanwhile (another window): nothing to reveal or offer
      pendingRevealRepos.delete(normalized);
      pendingPresets.delete(normalized);
    }
  } catch (err) {
    pendingRevealRepos.delete(normalized);
    pendingPresets.delete(normalized);
    throw err;
  }
  await openView();
}

async function addLocalRepositoryCommand() {
  const picked = await ui.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
  if (!picked || picked.length === 0) {
    return;
  }
  const folder = picked[0].fsPath;
  const config = cfg();
  const normalized = normalizeUrl(folder);
  if (parseLocalRepositories(config.get('localRepositories')).some((p) => normalizeUrl(p) === normalized)) {
    ui.showInformationMessage(`Team plugins: ${folder} is already in teamPlugins.localRepositories.`);
    return;
  }
  pendingPresets.set(normalized, { preset: '', synced: false });
  try {
    await config.update(
      'localRepositories',
      [...globalList(config, 'localRepositories'), folder],
      vscode.ConfigurationTarget.Global,
    );
  } catch (err) {
    pendingPresets.delete(normalized);
    throw err;
  }
}

// Copies the bundled sample files that storage lacks (see lib/sample.js): { catalogFiles } (the number of catalog
// files written), or null, with an error message, on a failure.
function copySampleFiles(paths, { catalog }) {
  try {
    const catalogFiles = catalog ? sample.copyMissing(paths.catalogSource, paths.catalogDir, storage).length : 0;
    const count = catalogFiles + sample.copyMissing(paths.projectSource, paths.projectDir, storage).length;
    if (count > 0) {
      log(`sample: copied ${count} files`);
    }
    return { catalogFiles };
  } catch (err) {
    log(`cannot copy the sample: ${err.message}`);
    ui.showErrorMessage(`Team plugins: cannot copy the sample: ${err.message}`);
    return null;
  }
}

// Team Plugins: Try the sample catalog: copies the bundled catalog and project into storage, follows the catalog as a
// local repository and offers the project.
async function trySampleCommand() {
  const paths = sample.samplePaths(storage, extensionRoot);
  const copied = copySampleFiles(paths, { catalog: true });
  if (!copied) {
    return;
  }
  const config = cfg();
  const normalized = normalizeUrl(paths.catalogDir);
  const listed = parseLocalRepositories(config.get('localRepositories')).some((p) => normalizeUrl(p) === normalized);
  if (!listed) {
    pendingRevealRepos.add(normalized);
    try {
      await config.update(
        'localRepositories',
        [...globalList(config, 'localRepositories'), paths.catalogDir],
        vscode.ConfigurationTarget.Global,
      );
    } catch (err) {
      pendingRevealRepos.delete(normalized);
      throw err;
    }
  } else {
    if (copied.catalogFiles > 0) {
      // restored files (or the whole folder, deleted by hand, which Cursor only notices at its next poll): the row must show them before
      // it is revealed
      rewatchRepository(paths.catalogDir);
      await apply();
    }
    const d = descs.find((x) => x.normalized === normalized && !x.duplicateOf);
    if (d) {
      await revealRepo(d.key);
    } else {
      await openView();
    }
  }
  const choice = await ui.showInformationMessage(
    `Team plugins: ${listed ? 'the sample catalog is already added.' : 'sample catalog added.'} Tick review in the Team Plugins view, then open the sample project and ask a new chat to review cart.js.`,
    'Open sample project',
  );
  if (choice === 'Open sample project') {
    await openSampleProjectCommand();
  }
}

// Team Plugins: Open the sample project: in a new window, where activation opens its README.
async function openSampleProjectCommand() {
  const paths = sample.samplePaths(storage, extensionRoot);
  if (!copySampleFiles(paths, { catalog: false })) {
    return;
  }
  await ui.openFolder(paths.projectDir);
}

// In the sample project's window, opens its README once (not when a tab already shows it). A text tab, not
// markdown.showPreview: a preview opened at startup in a window that closes before it loads comes back as a broken tab
// ("An unexpected error occurred while restoring the Markdown preview.", hand check of request 56).
async function showSampleReadme() {
  try {
    const folders = vscode.workspace.workspaceFolders;
    const labels = vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((tab) => tab.label);
    const readme = sample.readmeToShow(
      folders && folders.length > 0 ? folders[0].uri.fsPath : '',
      sample.samplePaths(storage, extensionRoot).projectDir,
      labels,
    );
    if (readme) {
      await vscode.window.showTextDocument(vscode.Uri.file(readme), { preview: true });
    }
  } catch (err) {
    log(`cannot open the sample README: ${err && err.message ? err.message : String(err)}`);
  }
}

async function removeRepositoryCommand(arg) {
  const d = await pickRepo(arg, { filter: (x) => x.kind !== 'drafts', placeHolder: 'Repository to stop following' });
  if (!d || d.kind === 'drafts') {
    return;
  }
  const detail =
    d.kind === 'managed'
      ? `Its plugins are unregistered. Its clone stays in ${d.dir}${hasChanges(stateOf(d.key)) ? ', with your local changes' : ''}.`
      : 'Its plugins are unregistered. Your clone is not touched.';
  const choice = await ui.showWarningMessage(`Stop following ${labelOf(d)}?`, { modal: true, detail }, 'Remove');
  if (choice !== 'Remove') {
    return;
  }
  const key = d.kind === 'managed' ? 'repositories' : 'localRepositories';
  const config = cfg();
  const list = globalList(config, key);
  const urlOf = (item) => (typeof item === 'string' ? item : item && typeof item.url === 'string' ? item.url : '');
  const matches = (item) => urlOf(item).trim() !== '' && normalizeUrl(urlOf(item)) === d.normalized;
  let next;
  if (d.duplicateOf) {
    // the entry that is listed twice: the later one goes, the first keeps following
    let last = -1;
    list.forEach((item, i) => {
      if (matches(item)) {
        last = i;
      }
    });
    next = list.filter((_item, i) => i !== last);
  } else {
    next = list.filter((item) => !matches(item));
  }
  await config.update(key, next, vscode.ConfigurationTarget.Global);
}

// Writes the branch a managed repository follows (empty: the team's default branch) to the user settings; false, with
// an error message, when the repository is not in them. No sync is started here: the settings change makes every
// window, local or remote, sync its own clone onto the branch.
async function setRepositoryBranch(d, branch) {
  const config = cfg();
  const next = withBranch(globalList(config, 'repositories'), d.normalized, branch);
  if (!next) {
    ui.showErrorMessage(
      `Team plugins: ${d.url} is not in your user settings (teamPlugins.repositories): change its branch there.`,
    );
    return false;
  }
  await config.update('repositories', next, vscode.ConfigurationTarget.Global);
  log(`${labelOf(d)} now follows ${branch || 'the default branch'} (teamPlugins.repositories)`);
  return true;
}

// Says that the managed clone has changes that would leave it blocked on the new branch (fire and forget).
function warnLocalChanges(d, files, unpushed) {
  ui.showWarningMessage(
    `Team plugins: the managed clone of ${labelOf(d)} on ${remoteMachine() || 'this machine'} has local changes (${files} uncommitted file(s), ${unpushed} unpushed commit(s)): switching now would leave it blocked. Push them to a new branch, or discard them first.`,
    'Push to a new branch…',
    'Show changes',
  )
    .then((choice) => {
      if (choice === 'Push to a new branch…') {
        return vscode.commands.executeCommand('teamPlugins.pushToBranch', { repo: d.key });
      }
      if (choice === 'Show changes') {
        return openView();
      }
      return undefined;
    })
    .then(undefined, (err) => log(`local changes action failed: ${err.message}`));
}

// The local changes of a clone that block moving away from it, read under its lock; null, with the message shown, when
// they cannot be read now (an error, or another window holding the lock).
async function readBlocking(d, run, dir = d.dir, lockFile = d.lockFile) {
  let blocking;
  try {
    blocking = await sync.withCheckoutLock({ lockFile, repo: dir, log }, () => sync.blockingChanges({ run, repo: dir }));
  } catch (err) {
    ui.showErrorMessage(`Team plugins (${labelOf(d)}): ${err.message}`);
    return null;
  }
  if (blocking.kind === 'busy') {
    ui.showInformationMessage(BUSY_TEXT);
    return null;
  }
  return blocking;
}

const isBlocked = (blocking) => blocking.files > 0 || blocking.unpushed > 0;

// Says that the clone of a project branch has changes that would stay behind, unseen, once this project leaves that
// branch (fire and forget). `doing`: what the user asked, as the start of a sentence. Not warnLocalChanges: each project
// branch has its own clone, which is not switched, so nothing would be blocked.
function warnProjectCloneChanges(d, files, unpushed, doing) {
  ui.showWarningMessage(
    `Team plugins: the clone of ${labelOf(d)} on branch ${d.projectBranch} (${remoteMachine() || 'this machine'}) has local changes (${files} uncommitted file(s), ${unpushed} unpushed commit(s)). ${doing} now would leave them in a clone this window no longer shows: push or discard them first.`,
    'Show changes',
  )
    .then((choice) => (choice === 'Show changes' ? openView() : undefined))
    .then(undefined, (err) => log(`local changes action failed: ${err.message}`));
}

// Updates or removes the project branch override on one settings scope. A removal writes only a scope that pins a
// branch for this repository: other folders' settings files stay as they are.
async function updateScopeProjectBranch(config, valueKey, target, d, branch) {
  const prevRepos = config.inspect('projectRepositories')?.[valueKey];
  const repo = { name: labelOf(d), url: d.url };
  if (branch === '' && !projectBranchOf(prevRepos, repo)) {
    return false;
  }
  const scope = readProjectScope(config, valueKey);
  const next = withProjectBranch(prevRepos, repo, branch, [...scope.enabled, ...scope.legacy]);
  if (JSON.stringify(next) === JSON.stringify(prevRepos || [])) {
    return false;
  }
  await config.update('projectRepositories', next.length > 0 ? next : undefined, target);
  return true;
}

async function setProjectRepositoryBranch(folder, d, branch) {
  const folderConfig = vscode.workspace.getConfiguration(SECTION, folder.uri);
  await updateScopeProjectBranch(
    folderConfig,
    'workspaceFolderValue',
    vscode.ConfigurationTarget.WorkspaceFolder,
    d,
    branch,
  );
  for (const s of settingScopes({ except: folder, withWorkspace: Boolean(vscode.workspace.workspaceFile) })) {
    await updateScopeProjectBranch(s.config, s.valueKey, s.target, d, '');
  }
  log(`${labelOf(d)} now pins branch ${branch} in this project (.vscode/settings.json)`);
}

async function clearProjectBranch(d, { checkDirty = true } = {}) {
  if (!d || !d.projectBranch) {
    ui.showInformationMessage(
      `Team plugins: ${d ? labelOf(d) : 'this repository'} has no project branch override in this window.`,
    );
    return false;
  }
  if (checkDirty && fs.existsSync(path.join(d.dir, '.git'))) {
    if (!(await flushedBeforeSwitch(d))) {
      return false;
    }
    const blocking = await readBlocking(d, makeGit(gitPath()));
    if (!blocking) {
      return false;
    }
    if (isBlocked(blocking)) {
      warnProjectCloneChanges(d, blocking.files, blocking.unpushed, 'Using your global branch');
      return false;
    }
  }
  for (const s of settingScopes({ withWorkspace: Boolean(vscode.workspace.workspaceFile) })) {
    await updateScopeProjectBranch(s.config, s.valueKey, s.target, d, '');
  }
  log(`${labelOf(d)} now uses your global branch in this project (.vscode/settings.json)`);
  return true;
}

async function useGlobalBranchCommand(arg) {
  let d = repoFromArg(arg);
  if (!d) {
    const overridden = listConfigured().filter((x) => isManaged(x) && Boolean(x.projectBranch));
    if (overridden.length === 0) {
      ui.showInformationMessage('Team plugins: no repository has a project branch override in this window.');
      return;
    }
    d = await pickRepo(arg, {
      filter: (x) => isManaged(x) && Boolean(x.projectBranch),
      placeHolder: 'Repository whose project branch override to remove',
    });
  }
  if (!d) {
    return;
  }
  await clearProjectBranch(d);
}

// Switch branch: Global (user settings) or This project (.vscode/settings.json), then the server's branches.
async function switchBranchCommand(arg) {
  const d = await pickRepo(arg, { filter: isManaged, placeHolder: 'Repository whose branch to switch' });
  if (!d) {
    return;
  }
  const folders = vscode.workspace.workspaceFolders || [];
  let scope = 'global';
  if (folders.length > 0) {
    const def = defaultBranchOf(d);
    const globalCurrent = d.globalBranch || def || "team's default branch";
    const scopeItems = [
      {
        label: 'Global',
        description: `user settings (every local and Remote-SSH window) · currently ${globalCurrent}`,
        scope: 'global',
      },
      {
        label: 'This project',
        description: `.vscode/settings.json · ${d.projectBranch ? `currently ${d.projectBranch}` : 'uses global branch'}`,
        scope: 'project',
      },
    ];
    if (d.projectBranch) {
      scopeItems.push(
        { label: '', kind: vscode.QuickPickItemKind.Separator },
        {
          label: '$(close) Use global branch',
          description: `remove ${d.projectBranch} from .vscode/settings.json`,
          scope: 'clear',
        },
      );
    }
    const chosenScope = await ui.showQuickPick(scopeItems, {
      title: `Switch branch: ${labelOf(d)}`,
      placeHolder: 'Where should this branch choice apply?',
      ignoreFocusOut: true,
    });
    if (!chosenScope) {
      return;
    }
    if (chosenScope.scope === 'clear') {
      await clearProjectBranch(d);
      return;
    }
    scope = chosenScope.scope;
  }

  const run = makeGit(gitPath());
  if (scope === 'project') {
    const folder = folders.length > 1 ? await ui.showWorkspaceFolderPick() : folders[0];
    if (!folder) {
      return;
    }
    const list = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Team plugins: reading the branches…' },
      () => sync.listRemoteBranches({ run, cwd: storage, repoUrl: d.url }),
    );
    if (list.kind !== 'reachable') {
      showRemoteError(list, d);
      return;
    }
    if (list.branches.length === 0) {
      ui.showInformationMessage(`Team plugins: ${d.url} has no branch yet.`);
      return;
    }
    const items = [];
    if (d.projectBranch) {
      items.push(
        {
          label: '$(close) Use global branch',
          description: `remove ${d.projectBranch} from .vscode/settings.json`,
          clearProject: true,
        },
        { label: '', kind: vscode.QuickPickItemKind.Separator },
      );
    }
    if (list.defaultBranch) {
      items.push({
        label: list.defaultBranch,
        description: `team's default branch${d.projectBranch === list.defaultBranch ? ' · pinned in this project' : ''}`,
        target: list.defaultBranch,
      });
    }
    for (const name of list.branches.filter((b) => b !== list.defaultBranch)) {
      items.push({
        label: name,
        description: d.projectBranch === name ? 'pinned in this project' : '',
        target: name,
      });
    }
    const picked = await ui.showQuickPick(items, {
      title: `Switch branch (this project): ${labelOf(d)}`,
      placeHolder:
        'Saved in .vscode/settings.json (teamPlugins.projectRepositories): overrides your global branch in this project',
      ignoreFocusOut: true,
    });
    if (!picked) {
      return;
    }
    if (picked.clearProject) {
      await clearProjectBranch(d);
      return;
    }
    if (picked.target === d.projectBranch) {
      ui.showInformationMessage(`Team plugins: ${labelOf(d)} already pins ${picked.label} in this project.`);
      return;
    }
    // pinned or not, the clone this window's copies belong to must not hold their edits back when it is left
    if (!(await flushedBeforeSwitch(d))) {
      return;
    }
    if (d.projectBranch && fs.existsSync(path.join(d.dir, '.git'))) {
      const blocking = await readBlocking(d, run);
      if (!blocking) {
        return;
      }
      if (isBlocked(blocking)) {
        warnProjectCloneChanges(d, blocking.files, blocking.unpushed, `Pinning ${picked.label}`);
        return;
      }
    }
    await setProjectRepositoryBranch(folder, d, picked.target);
    return;
  }

  const list = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Team plugins: reading the branches…' },
    () => sync.listRemoteBranches({ run, cwd: storage, repoUrl: d.url }),
  );
  if (list.kind !== 'reachable') {
    showRemoteError(list, d);
    return;
  }
  if (list.branches.length === 0) {
    ui.showInformationMessage(`Team plugins: ${d.url} has no branch yet.`);
    return;
  }
  const followed = d.globalBranch || list.defaultBranch;
  const items = [];
  if (list.defaultBranch) {
    items.push({
      label: list.defaultBranch,
      description: `team's default branch${followed === list.defaultBranch ? ' · followed' : ''}`,
      target: '',
    });
  }
  for (const name of list.branches.filter((b) => b !== list.defaultBranch)) {
    items.push({ label: name, description: name === followed ? 'followed' : '', target: name });
  }
  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(add) Create new branch…', create: true });
  const picked = await ui.showQuickPick(items, {
    title: `Switch branch: ${labelOf(d)}`,
    placeHolder: 'Saved in your user settings: every Cursor window, local or Remote-SSH, follows this branch',
    ignoreFocusOut: true,
  });
  if (!picked) {
    return;
  }
  const notifyProjectStillPinned = (globalTarget) => {
    ui.showInformationMessage(
      `Team plugins: ${labelOf(d)} now follows ${globalTarget || list.defaultBranch || 'the default branch'} globally. This project still pins branch ${d.projectBranch} in .vscode/settings.json.`,
      'Use global branch',
    )
      .then((choice) => (choice === 'Use global branch' ? clearProjectBranch(d) : undefined))
      .then(undefined, (err) => log(`use global branch failed: ${err.message}`));
  };
  if (picked.create) {
    if (d.projectBranch && !fs.existsSync(path.join(d.globalDir, '.git'))) {
      ui.showErrorMessage(
        `Team plugins: the global clone of ${labelOf(d)} is not synced on this machine yet (this window uses project branch ${d.projectBranch}): click Use global branch first, or create the branch from a window using your global branch.`,
      );
      return;
    }
    const targetDesc = d.projectBranch
      ? { ...d, dir: d.globalDir, lockFile: d.globalLockFile, branch: d.globalBranch, projectBranch: '' }
      : d;
    await newBranchFlow(targetDesc, {
      run,
      list,
      flushCopies: !d.projectBranch,
      stillPinnedInProject: d.projectBranch,
      onUseGlobalBranch: () => clearProjectBranch(d),
    });
    return;
  }
  if (picked.target === d.globalBranch) {
    ui.showInformationMessage(
      `Team plugins: ${labelOf(d)} already follows ${picked.label}${d.projectBranch ? ' globally' : ''}.`,
    );
    return;
  }
  // the clone moves only when the new branch is not the one it is on: `branch: main` set while main is the default, then
  // the default picked, changes only the setting; so does going back to its branch while a switch is blocked
  const globalDir = d.globalDir || d.dir;
  const globalLock = d.globalLockFile || d.lockFile;
  const cloned = fs.existsSync(path.join(globalDir, '.git'));
  const onBranch = cloned ? (await run(['rev-parse', '--abbrev-ref', 'HEAD'], globalDir)).stdout : '';
  if (cloned && (picked.target || list.defaultBranch) !== onBranch) {
    // refuse before the shared setting changes: written first, it would leave this clone blocked
    if (!d.projectBranch && !(await flushedBeforeSwitch(d))) {
      return; // with a project branch the global clone isn't the one this window's copies belong to
    }
    const blocking = await readBlocking(d, run, globalDir, globalLock);
    if (!blocking) {
      return;
    }
    if (isBlocked(blocking)) {
      if (d.projectBranch) {
        ui.showWarningMessage(
          `Team plugins: the global clone of ${labelOf(d)} on ${remoteMachine() || 'this machine'} has local changes (${blocking.files} uncommitted file(s), ${blocking.unpushed} unpushed commit(s)): push or discard them in a window using the global branch before switching.`,
        );
      } else {
        warnLocalChanges(d, blocking.files, blocking.unpushed);
      }
      return;
    }
  }
  if ((await setRepositoryBranch(d, picked.target)) && d.projectBranch) {
    notifyProjectStillPinned(picked.target);
  }
}

// The prompt of the new branch's name: where the changes come from and which setting then follows the branch.
// `stillPinnedInProject`: d is the global clone, while this window shows the clone of that project branch, so its
// local changes are not the ones the view shows.
function newBranchPrompt(d, { carry, currentName, stillPinnedInProject }) {
  const label = labelOf(d);
  if (d.projectBranch) {
    return carry
      ? `New branch for your local changes to ${label}. They are pushed there, and this project's .vscode/settings.json then pins it (replacing ${d.projectBranch}).`
      : `New branch for ${label}, created on the server from ${currentName}. This project's .vscode/settings.json then pins it (replacing ${d.projectBranch}).`;
  }
  if (!carry) {
    return `New branch for ${label}, created on the server from ${currentName}. Every Cursor window, local or Remote-SSH, then follows it.`;
  }
  if (stillPinnedInProject) {
    return `New branch for the local changes in your global clone of ${label} (branch ${currentName}, not shown in this window while this project pins ${stillPinnedInProject}). They are pushed there, and every Cursor window, local or Remote-SSH, then follows it.`;
  }
  return `New branch for your local changes to ${label}. They are pushed there, and every Cursor window, local or Remote-SSH, then follows it.`;
}

// The one flow of Push to a new branch… and Create new branch…: the name, the branch created on the server (from the
// local changes when there are any, else from the followed branch), then the setting. `list`: the server's branches
// when the caller has them. `wantsPage`: open the pull request page at once (Open a pull request).
async function newBranchFlow(
  d,
  { run, list = null, wantsPage = false, flushCopies = true, stillPinnedInProject = '', onUseGlobalBranch = null },
) {
  if (!fs.existsSync(path.join(d.dir, '.git'))) {
    ui.showErrorMessage(`Team plugins: ${labelOf(d)} is not cloned yet: sync it first, then create the branch.`);
    return '';
  }
  let projectFolder = null;
  if (d.projectBranch) {
    projectFolder = await pickProjectFolder();
    if (!projectFolder) {
      return '';
    }
  }
  if (flushCopies) {
    const flushed = await flushPartials();
    if (!ensureFlushed(flushed, d.key, { action: 'create a branch' })) {
      return '';
    }
  }
  const blocking = await readBlocking(d, run);
  if (!blocking) {
    return '';
  }
  const carry = isBlocked(blocking);
  let checked = { ok: true, key: '', tree: '', approved: false };
  if (carry) {
    checked = await confirmChecks(d);
    if (!checked.ok) {
      return '';
    }
  }
  if (!list) {
    list = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Team plugins: reading the branches…' },
      () => sync.listRemoteBranches({ run, cwd: storage, repoUrl: d.url }),
    );
    if (list.kind !== 'reachable') {
      showRemoteError(list, d);
      return '';
    }
  }
  const currentName = d.branch || list.defaultBranch;
  if (!carry && !list.branches.includes(currentName)) {
    // currentName is empty when the server's HEAD names no branch
    const gone = currentName
      ? `branch ${currentName} of ${labelOf(d)} no longer exists on the server`
      : `${labelOf(d)} has no default branch on the server`;
    ui.showErrorMessage(
      `Team plugins: ${gone}: switch to an existing branch first, then create the new one from it.`,
    );
    return '';
  }
  const problem = async (value) => {
    const name = value.trim();
    const invalid = await contribute.branchNameError({ run, cwd: d.dir, name });
    if (invalid) {
      return invalid;
    }
    if (!list.branches.includes(name)) {
      return null;
    }
    return carry
      ? `Branch ${name} already exists on the server: choose another name`
      : `Branch ${name} already exists: pick it in the list instead`;
  };
  const user = await run(['config', 'user.name'], d.dir);
  const typed = await ui.showInputBox({
    prompt: newBranchPrompt(d, { carry, currentName, stillPinnedInProject }),
    value: contribute.defaultBranchName(user.stdout, new Date()),
    ignoreFocusOut: true,
    validateInput: problem,
  });
  if (typed === undefined) {
    return '';
  }
  const name = typed.trim();
  // the box validates while typing, but Test mode's never does: check the answer again
  const invalid = await problem(name);
  if (invalid) {
    ui.showErrorMessage(`Team plugins: ${invalid}`);
    return '';
  }
  let message = '';
  if (carry && blocking.files > 0) {
    const answer = await askCommitMessage(d);
    if (answer === undefined) {
      return '';
    }
    message = answer.trim();
  }
  // checked before the push too: a branch created on the server that no setting follows would be left behind
  if (!d.projectBranch && !withBranch(globalList(cfg(), 'repositories'), d.normalized, name)) {
    ui.showErrorMessage(
      `Team plugins: ${d.url} is not in your user settings (teamPlugins.repositories): add it there before creating a branch.`,
    );
    return '';
  }
  let result;
  for (let attempt = 0; attempt < 3; attempt++) {
    result = await enqueue(() =>
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: carry ? `Team plugins: pushing your changes to branch ${name}…` : `Team plugins: creating branch ${name}…`,
        },
        () =>
          contribute.createBranch({
            run,
            repo: d.dir,
            branch: name,
            from: carry ? '' : currentName,
            message,
            follow: !d.projectBranch,
            lockFile: d.lockFile,
            repoUrl: d.url,
            beforeCommit: carry ? makeBeforeCommit(() => checked) : undefined,
            workRoot: path.join(storage, 'incoming'),
            log,
          }),
      ),
    );
    if (result.kind !== 'checksChanged') {
      break;
    }
    if (attempt === 2) {
      break;
    }
    checked = await confirmChecks(
      d,
      result.message
        ? { error: result.message }
        : Array.isArray(result.problems)
          ? { problems: result.problems, key: result.key, tree: result.tree }
          : null,
    );
    if (!checked.ok) {
      return '';
    }
  }
  if (result.kind === 'checksChanged') {
    ui.showErrorMessage(
      result.message
        ? `Team plugins: the check before pushing failed: ${result.message}`
        : `Team plugins: files in ${labelOf(d)} kept changing during validation. Save your edits and try again.`,
    );
    return '';
  }
  let created = '';
  switch (result.kind) {
    case 'created':
      if (d.projectBranch) {
        try {
          await setProjectRepositoryBranch(projectFolder, d, name);
        } catch (err) {
          log(`could not update .vscode/settings.json for ${labelOf(d)}: ${err.message}`);
          ui.showErrorMessage(
            `Team plugins: created branch ${name} on ${labelOf(d)}, but could not finish updating .vscode/settings.json (${err.message}). Check your project settings; the ${d.projectBranch} checkout was not reset.`,
          );
          break;
        }
        if (result.carried) {
          const cleanup = await enqueue(() =>
            contribute.resetPushedCheckout({
              run,
              repo: d.dir,
              lockFile: d.lockFile,
              baseHead: result.baseHead,
              pushedTree: result.pushedTree,
              checkout: result.checkout,
              log,
            }),
          );
          if (cleanup.kind !== 'reset') {
            log(`could not reset ${d.projectBranch} checkout after pushing ${name}: ${cleanup.message || cleanup.reason || cleanup.kind}`);
            ui.showWarningMessage(
              `Team plugins: pushed ${name}, but local edits may remain in the shared ${d.projectBranch} checkout. Check its local changes before pushing from that branch.`,
            );
          }
        }
        created = name;
        if (result.carried) {
          reportPushedBranch(result, d, wantsPage, { inProject: true });
        } else {
          ui.showInformationMessage(
            `Team plugins: created branch ${name} from ${result.from}. ${labelOf(d)} now pins it in this project (.vscode/settings.json).`,
          );
        }
      } else if (await setRepositoryBranch(d, name)) {
        created = name;
        if (result.carried) {
          reportPushedBranch(result, d, wantsPage, { stillPinnedInProject });
        } else if (stillPinnedInProject) {
          ui.showInformationMessage(
            `Team plugins: created branch ${name} from ${result.from} (now followed globally). This project still pins branch ${stillPinnedInProject} in .vscode/settings.json.`,
            'Use global branch',
          )
            .then((choice) => (choice === 'Use global branch' && onUseGlobalBranch ? onUseGlobalBranch() : undefined))
            .then(undefined, (err) => log(`use global branch failed: ${err.message}`));
        } else {
          ui.showInformationMessage(
            `Team plugins: created branch ${name} from ${result.from}. ${labelOf(d)} now follows it in every Cursor window.`,
          );
        }
      }
      break;
    case 'busy':
      ui.showInformationMessage(BUSY_TEXT);
      break;
    default:
      if (result.actions) {
        showRemoteError(result, d);
      } else {
        ui.showErrorMessage(`Team plugins (${labelOf(d)}): ${result.message}`);
      }
  }
  stateOf(d.key).announcePauses = true; // the clone may now be on a branch with the team's commits
  await refresh({ sync: Boolean(d.projectBranch && created) });
  return created;
}

// ---- writing plugins: new plugin, new items, drafts ---------------------------------------------------------------

// The repositories a plugin can be written in: loaded, and on disk (a managed clone not cloned yet is left out).
function authoringTargets() {
  return descs.filter((d) => isActive(d) && d.kind !== 'drafts' && fs.existsSync(d.dir));
}

function targetPickItem(d) {
  return {
    label: labelOf(d),
    description: d.kind === 'managed' ? 'team repository: a local change until you commit and push it' : 'your own clone',
    d,
  };
}

// While a repository has a symbolic link, the view and the copies keep the catalog from before it: a plugin or an item
// written now would not be loaded. True, with the message shown, when `d` has one. `action`: `move a plugin`...
// `onDisk`: also looks for one that no apply has seen yet.
function refusedForLink(d, action, { onDisk = false } = {}) {
  let link = d && stateOf(d.key).link;
  if (d && !link && onDisk) {
    try {
      const found = teamLinks.linkOnDisk(d.dir, readCatalog(d.dir).folders);
      link = found === null ? null : teamLinks.linkError(found);
    } catch (err) {
      link = new Error(`cannot check for symbolic links: ${err.message}`);
    }
  }
  if (!link) {
    return false;
  }
  ui.showErrorMessage(`Team plugins: cannot ${action} in ${labelOf(d)}: ${link.message}`);
  return true;
}

// Runs fn under the repository's lock (call it inside enqueue); null, with a warning, when another window holds it.
function withRepoLock(d, fn) {
  const locked = lock.withLockSync(d.lockFile, fn);
  if (locked.kind === 'busy') {
    ui.showWarningMessage(BUSY_TEXT);
    return null;
  }
  return locked.value;
}

// withRepoLock for a command that writes plugins or presets in d: null too, with the message, when d has a link now (one can
// appear while the command asks its questions).
function withWriteLock(d, action, fn) {
  return withRepoLock(d, () => (refusedForLink(d, action, { onDisk: true }) ? null : fn()));
}

// Call inside enqueue: unregister before a synchronous write to a folder Cursor watches. Apply again if it throws.
async function withPluginUnregistered(name, fn) {
  if (!registrar || !registrar.current.has(name)) {
    return fn();
  }
  await registrar.remove(name);
  try {
    return fn();
  } catch (err) {
    await doApply().catch((applyErr) => log(`cannot restore registrations: ${applyErr.message}`));
    throw err;
  }
}

function warnProjectDisabled(ids) {
  const message =
    ids.length === 1
      ? `Team plugins: ${ids[0]} is disabled in this project (.vscode/settings.json), so it is not active in this window.`
      : `Team plugins: ${ids.length} items are disabled in this project (.vscode/settings.json), so they are not active in this window: ${ids.join(', ')}.`;
  ui
    .showWarningMessage(message, 'Enable in this project')
    .then(async (choice) => {
      if (choice !== 'Enable in this project') {
        return;
      }
      const folder = await pickProjectFolder();
      if (!folder) {
        return;
      }
      for (const id of ids) {
        await enableInProjectCommand({ key: id }, folder);
      }
    })
    .then(undefined, (err) => log(`cannot enable ${ids.join(', ')} in this project: ${err.message}`));
}

// Adds a plugin or item that was just written (and is in the catalog after an apply) to the user's selection, unless
// the selection already includes it. Returns false when the item remains disabled by a project override.
async function enableNew(id, { warn = true } = {}) {
  const owner = catalog.plugins.find((p) => p.name === id || p.children.some((c) => c.id === id));
  if (!owner) {
    log(`new item not in the catalog yet: ${id}`);
    return true;
  }
  const user = userSelection();
  const project = projectOverrides();
  const e = selection.effective(catalog, user, project).get(owner.name);
  let next = user;
  if (!(e && (owner.name === id ? e.full : e.included.has(id)))) {
    if (!(await acceptedBeforeWrite(() => acceptTurnedOn([id])))) {
      return true; // nothing is turned on: the user was told why
    }
    next = selection.toggle(catalog, user, id, true);
    const config = cfg();
    const raw = rawUserSelection();
    const persisted = selection.preserveBranchAliases(catalog, raw, next);
    for (const key of ['enabled', 'excluded']) {
      if (JSON.stringify(persisted[key]) !== JSON.stringify(raw[key])) {
        await config.update(key, persisted[key], vscode.ConfigurationTarget.Global);
      }
    }
  }
  if (selection.isDisabledByProject(catalog, selection.effective(catalog, next, project), id)) {
    if (warn) {
      warnProjectDisabled([id]);
    }
    return false;
  }
  return true;
}

// ---- presets: apply, save and remove --------------------------------------------------------------------------------

// Starts the picker of the repositories added from this window whose catalog can be read now (called by doApply). A
// managed clone waits for its first sync in this window: a clone left on disk from earlier may hold old presets.
function openPendingPresets() {
  for (const d of descs) {
    const pending = d.normalized ? pendingPresets.get(d.normalized) : undefined;
    if (!pending || d.duplicateOf || stateOf(d.key).syncing || (d.kind === 'managed' && !pending.synced)) {
      continue;
    }
    const read = catalogs.get(d.key);
    if (!read || read.missing) {
      continue; // a clone that failed stays pending until a later apply reads it in this window
    }
    pendingPresets.delete(d.normalized);
    const { preset: preselect, link } = pending;
    if (read.presets.length === 0) {
      if (link) {
        // what handleInviteUri says when the extension was already running
        ui.showInformationMessage(invite.alreadyConfiguredMessage(d, { label: labelOf(d), branch: link.branch }));
      }
      continue;
    }
    // not awaited, and not inside the queue: the picker waits for the user, and every apply and sync would wait too.
    // offerPresets refuses a repository hidden by another of the same name (with a message for a link only).
    setTimeout(
      () =>
        offerPresets(d, { preselect, quiet: !link }).catch((err) =>
          log(`cannot offer the presets of ${labelOf(d)}: ${err.message}`),
        ),
      0,
    );
  }
}

// Offers the presets of a repository in one multi-select pick and enables what the picked ones name (only adds: a
// preset ticks its ids like the view does). preselect: the preset an invite link names; quiet: no message when the
// repository declares none. Never call it inside enqueue: it waits for the user.
async function offerPresets(d, { preselect = '', quiet = false } = {}) {
  const label = labelOf(d);
  if (!isActive(d)) {
    // its ids would be prefixed with the name of the repository that hides it, and tick that one's plugins
    if (!quiet) {
      ui.showInformationMessage(
        `Team plugins: ${label} is not loaded (listed twice or replaced by a repository of the same name), so its presets can't be applied.`,
      );
    }
    return;
  }
  const list = (catalogs.get(d.key) || {}).presets || [];
  if (list.length === 0) {
    if (!quiet) {
      ui.showInformationMessage(`Team plugins: ${label} declares no presets.`);
    }
    return;
  }
  const prefixed = (preset) => preset.enable.map((id) => `${d.name}:${id}`);
  const user = userSelection();
  const items = list.map((preset) => {
    const ids = prefixed(preset);
    const owners = catalog.plugins.filter((p) => ids.some((id) => p.name === id || p.children.some((c) => c.id === id)));
    return {
      label: preset.name,
      description: preset.description,
      detail: presetLib.rowDetail(
        owners.map((p) => p.pluginName),
        presetLib.presetChanges(catalog, user, ids),
      ),
      picked: preset.name === preselect,
      preset,
    };
  });
  const unknown = preselect !== '' && !list.some((p) => p.name === preselect);
  const esc = '(Esc: pick plugins in the view yourself)';
  const placeHolder = unknown
    ? `${label} has no preset named ${preselect}. Presets to enable ${esc}`
    : `Presets of ${label} to enable ${esc}`;
  const picked = await ui.showQuickPick(items, { canPickMany: true, placeHolder, ignoreFocusOut: true });
  if (!picked || picked.length === 0) {
    return;
  }
  const names = picked.map((i) => i.preset.name);
  const ids = [...new Set(picked.flatMap((i) => prefixed(i.preset)))];
  // the catalog the user confirms: an apply while the dialog is open must not enable what the dialog didn't name
  const confirmed = catalog;
  let before = userSelection();
  let changes = presetLib.presetChanges(confirmed, before, ids);
  if (changes.items.length === 0 && changes.plugins.length === 0) {
    ui.showInformationMessage(`Team plugins: everything in ${names.join(', ')} is already enabled.`);
    return;
  }
  const confirm = presetLib.confirmText(names, label, changes);
  if (confirm) {
    const choice = await ui.showWarningMessage(confirm.message, { modal: true, detail: confirm.detail }, 'Enable');
    if (choice !== 'Enable') {
      return;
    }
    // the selection may have changed while the dialog was open (another window): build on the current one
    before = userSelection();
    changes = presetLib.presetChanges(confirmed, before, ids);
  }
  if (!(await acceptedBeforeWrite(() => acceptTurnedOn([...changes.items.map((c) => c.id), ...changes.plugins.map((p) => p.name)])))) {
    return;
  }
  const config = cfg();
  const raw = rawUserSelection();
  const persisted = selection.preserveBranchAliases(confirmed, raw, changes.user);
  for (const key of ['enabled', 'excluded']) {
    if (JSON.stringify(persisted[key]) !== JSON.stringify(raw[key])) {
      await config.update(key, persisted[key], vscode.ConfigurationTarget.Global);
    }
  }
  log(`applied preset(s) ${names.join(', ')} of ${label}`);
  const eff = selection.effective(confirmed, changes.user, projectOverrides());
  const blocked = ids.filter((id) => selection.isDisabledByProject(confirmed, eff, id));
  if (blocked.length > 0) {
    warnProjectDisabled(blocked);
  } else {
    ui.showInformationMessage(`Team plugins: enabled ${names.join(', ')} from ${label}.`);
  }
}

async function applyPresetCommand(arg) {
  const d = await pickRepo(arg, {
    filter: (x) => x.kind !== 'drafts' && isActive(x),
    placeHolder: 'Repository to apply a preset of',
  });
  if (!d) {
    return;
  }
  await offerPresets(descs.find((x) => x.key === d.key) || d); // offerPresets refuses a repository that is not loaded
}

// The text of a repository's marketplace.json: { text } (null when the file is not there) or { error }.
function readMarketplaceText(file) {
  try {
    return { text: fs.readFileSync(file, 'utf8') };
  } catch (err) {
    return err.code === 'ENOENT' ? { text: null } : { error: err.message };
  }
}

// Changes marketplace.json of the repository d under its lock: edit(text, obj) -> { text } (what to write) or { error };
// the file is read again here, as the user may have changed it while the questions were open. Returns { error } or {}
// (written), null when another window holds the lock.
async function editMarketplace(d, file, edit) {
  const flushed = await flushPartials();
  if (!ensureFlushed(flushed, d.key, { action: 'edit marketplace.json', allowConflicts: true })) {
    return null;
  }
  return enqueue(() =>
    withWriteLock(d, 'change the presets', () => {
      try {
        const bad = authoring.destinationError(d.dir, file);
        if (bad) {
          return { error: bad };
        }
        const read = readMarketplaceText(file);
        if (read.error) {
          return { error: read.error };
        }
        const m = presetLib.editableMarketplace(read.text);
        if (m.error) {
          return { error: m.error };
        }
        const out = edit(read.text, m.obj);
        if (out.error) {
          return { error: out.error };
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        authoring.publishFile(file, out.text);
        return {};
      } catch (err) {
        return { error: authoring.publishError(err, d.dir) }; // names a temporary file left behind
      }
    }),
  );
}

// The repository a preset is saved in or removed from, with what its marketplace.json holds now: { d, file, obj } or
// undefined (the user was told or cancelled).
async function pickPresetRepo(arg, placeHolder) {
  const given = await pickRepo(arg, {
    filter: (x) => authoringTargets().some((t) => t.key === x.key),
    placeHolder,
  });
  if (!given) {
    return undefined;
  }
  const d = authoringTargets().find((t) => t.key === given.key);
  if (!d) {
    ui.showInformationMessage(`Team plugins: ${labelOf(given)} is not available yet (not cloned, listed twice or replaced).`);
    return undefined;
  }
  if (refusedForLink(d, 'change the presets')) {
    return undefined;
  }
  const file = path.join(d.dir, '.cursor-plugin', 'marketplace.json');
  const read = readMarketplaceText(file);
  const m = read.error ? { error: read.error } : presetLib.editableMarketplace(read.text);
  if (m.error) {
    ui.showErrorMessage(`Team plugins: ${m.error}`);
    return undefined;
  }
  return { d, file, obj: m.obj };
}

async function savePresetCommand(arg) {
  const found = await pickPresetRepo(arg, 'Repository to save a preset in');
  if (!found) {
    return;
  }
  const { d, file, obj } = found;
  const label = labelOf(d);
  const ids = presetLib.presetOfSelection(catalog, userSelection(), d.key);
  if (ids.length === 0) {
    ui.showInformationMessage(`Team plugins: nothing of ${label} is ticked. Tick its plugins or items, then save them as a preset.`);
    return;
  }
  const existing = Object.keys(obj.teamPresets || {});
  const describe = (n) => {
    const v = obj.teamPresets[n];
    return v && typeof v.description === 'string' ? v.description : '';
  };
  let name;
  if (existing.length > 0) {
    const choice = await ui.showQuickPick(
      [
        ...existing.map((n) => ({ label: `Replace ${n}`, description: describe(n), name: n })),
        { label: 'New preset…' },
      ],
      { placeHolder: `Save your selection of ${label} (${ids.length} plugin(s) or item(s)) as` },
    );
    if (!choice) {
      return;
    }
    name = choice.name;
  }
  if (name === undefined) {
    const typed = await ui.showInputBox({
      prompt: `Name of the new preset in ${label}`,
      ignoreFocusOut: true,
      validateInput: (v) => authoring.nameError(v.trim()) || null,
    });
    if (typed === undefined) {
      return;
    }
    name = typed.trim();
    if (existing.includes(name)) {
      const replace = await ui.showWarningMessage(`Replace the preset ${name} of ${label}?`, { modal: true }, 'Replace');
      if (replace !== 'Replace') {
        return;
      }
    }
  }
  const description = await ui.showInputBox({
    prompt: `Description of the preset ${name} (optional)`,
    value: existing.includes(name) ? describe(name) : '',
    ignoreFocusOut: true,
  });
  if (description === undefined) {
    return;
  }
  const value = description.trim() ? { description: description.trim(), enable: ids } : { enable: ids };
  const result = await editMarketplace(d, file, (text) => ({ text: presetLib.savePreset(text, name, value) }));
  if (!result) {
    return;
  }
  if (result.error) {
    ui.showErrorMessage(`Team plugins: ${result.error}`);
    return;
  }
  await apply();
  log(`saved preset ${name} in ${label}`);
  offerPublish(d, `Saved the preset ${name}`);
}

async function removePresetCommand(arg) {
  const found = await pickPresetRepo(arg, 'Repository to remove a preset from');
  if (!found) {
    return;
  }
  const { d, file, obj } = found;
  const label = labelOf(d);
  const existing = Object.keys(obj.teamPresets || {});
  if (existing.length === 0) {
    ui.showInformationMessage(`Team plugins: ${label} declares no presets.`);
    return;
  }
  const choice = await ui.showQuickPick(
    existing.map((n) => {
      const v = obj.teamPresets[n];
      return { label: n, description: v && typeof v.description === 'string' ? v.description : '' };
    }),
    { placeHolder: 'Preset to remove' },
  );
  if (!choice) {
    return;
  }
  const name = choice.label;
  const sure = await ui.showWarningMessage(
    `Remove the preset ${name} from ${label}?`,
    { modal: true, detail: 'People who already applied it keep what it enabled.' },
    'Remove',
  );
  if (sure !== 'Remove') {
    return;
  }
  const result = await editMarketplace(d, file, (text, current) =>
    Object.keys(current.teamPresets || {}).includes(name)
      ? { text: presetLib.removePreset(text, name) }
      : { error: `${name} is no longer in marketplace.json.` },
  );
  if (!result) {
    return;
  }
  if (result.error) {
    ui.showErrorMessage(`Team plugins: ${result.error}`);
    return;
  }
  await apply();
  log(`removed preset ${name} from ${label}`);
  offerPublish(d, `Removed the preset ${name}`);
}

// Asks where and how to name a new plugin and creates it: { repo, pluginName, dir } (repo: the label, 'drafts' for the
// drafts), or null when cancelled, busy or failed.
async function createPluginFlow(arg) {
  let target = null; // a descriptor, or null for the drafts
  if (arg && arg.kind === 'repo') {
    const given = repoFromArg(arg);
    if (!given) {
      return null;
    }
    if (given.kind !== 'drafts') {
      target = authoringTargets().find((d) => d.key === given.key);
      if (!target) {
        ui.showInformationMessage(
          `Team plugins: ${labelOf(given)} is not available yet (not cloned, listed twice or replaced).`,
        );
        return null;
      }
    }
  } else {
    const picked = await ui.showQuickPick(
      [
        { label: 'drafts', description: 'only on this machine: move it to a repository when it is ready', d: null },
        ...authoringTargets().map(targetPickItem),
      ],
      { placeHolder: 'Where to create the plugin' },
    );
    if (!picked) {
      return null;
    }
    target = picked.d;
  }
  if (refusedForLink(target || descs.find((d) => d.kind === 'drafts'), 'create a plugin')) {
    return null;
  }
  const name = await ui.showInputBox({
    prompt: 'Plugin name',
    placeHolder: 'my-plugin',
    ignoreFocusOut: true,
    validateInput: (v) => authoring.nameError(v.trim()) || null,
  });
  if (name === undefined) {
    return null;
  }
  const description = await ui.showInputBox({ prompt: 'Plugin description (optional)', ignoreFocusOut: true });
  if (description === undefined) {
    return null;
  }
  const { draftsRoot } = paths();
  const draftsDesc = descs.find((d) => d.kind === 'drafts');
  const result = await enqueue(() => {
    if (!target) {
      fs.mkdirSync(draftsRoot, { recursive: true });
    }
    const create = () => authoring.createPlugin(target ? target.dir : draftsRoot, { name: name.trim(), description });
    const repo = target || draftsDesc;
    return repo
      ? withWriteLock(repo, 'create a plugin', create)
      : withRepoLock({ lockFile: path.join(storage, 'locks', 'drafts.lock') }, create);
  });
  if (!result) {
    return null;
  }
  if (result.error) {
    ui.showErrorMessage(`Team plugins: ${result.error}`);
    return null;
  }
  const repo = target ? labelOf(target) : 'drafts';
  const pluginName = name.trim();
  log(`created plugin ${repo}:${pluginName} in ${result.dir}`);
  return { repo, pluginName, dir: result.dir };
}

async function newPluginCommand(arg) {
  const created = await createPluginFlow(arg);
  if (!created) {
    return;
  }
  const { repo, pluginName, dir } = created;
  await apply();
  await enableNew(`${repo}:${pluginName}`);
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(dir, '.cursor-plugin', 'plugin.json')));
  ui
    .showInformationMessage(
      `Created plugin ${pluginName} in ${repo}. Add a skill, rule, command, agent or MCP server from its context menu.`,
      'New skill',
    )
    .then((choice) =>
      choice === 'New skill'
        ? vscode.commands.executeCommand('teamPlugins.newSkill', { kind: 'plugin', key: `${repo}:${pluginName}` })
        : undefined,
    )
    .then(undefined, (err) => log(`cannot offer a new skill: ${err.message}`));
}

async function newItemCommand(kind, node) {
  const K = authoring.KINDS[kind];
  let plugin;
  if (node && node.kind === 'plugin') {
    plugin = catalog.plugins.find((p) => p.name === node.key);
  } else {
    if (catalog.plugins.length === 0) {
      ui.showInformationMessage('No plugin to add it to: create one with New plugin.');
      return;
    }
    const picked = await ui.showQuickPick(
      catalog.plugins.map((p) => ({ label: p.name, description: p.description, p })),
      { placeHolder: `Plugin to add the ${K.label} to` },
    );
    plugin = picked ? picked.p : undefined;
  }
  if (!plugin) {
    return;
  }
  const declared = authoring.declaredPathsError(plugin, kind);
  if (declared) {
    ui.showErrorMessage(`Team plugins: ${declared}`);
    return;
  }
  const repo = descs.find((d) => d.key === plugin.repoKey);
  if (!repo || refusedForLink(repo, `create a ${K.label}`)) {
    return;
  }
  const name = await ui.showInputBox({
    prompt: `${K.label.charAt(0).toUpperCase()}${K.label.slice(1)} name`,
    ignoreFocusOut: true,
    validateInput: (v) => {
      const t = v.trim();
      const bad = kind === 'mcp' ? authoring.serverNameError(t) : authoring.nameError(t);
      if (bad) {
        return bad;
      }
      return plugin.children.some((c) => c.kind === kind && c.name === t)
        ? `${plugin.pluginName} already has a ${K.label} named ${t}`
        : null;
    },
  });
  if (name === undefined) {
    return;
  }
  let description = '';
  let entry = null;
  if (kind === 'mcp') {
    const how = await ui.showQuickPick(
      [
        { label: 'Command', description: 'a program the agent starts (stdio)' },
        { label: 'URL', description: 'a server already running (HTTP)' },
      ],
      { placeHolder: 'How the MCP server runs' },
    );
    if (!how) {
      return;
    }
    if (how.label === 'Command') {
      const command = await ui.showInputBox({
        prompt: 'Command line, for example: npx -y my-mcp-server',
        ignoreFocusOut: true,
        validateInput: (v) => {
          const parts = authoring.splitCommandLine(v);
          return parts === null ? 'Close the double quote' : parts.length === 0 ? 'Enter a command' : null;
        },
      });
      if (command === undefined) {
        return;
      }
      entry = authoring.mcpEntry({ command });
    } else {
      const url = await ui.showInputBox({
        prompt: 'Server URL',
        ignoreFocusOut: true,
        validateInput: (v) => (/^https?:\/\/\S+$/i.test(v.trim()) ? null : 'Enter an http:// or https:// URL'),
      });
      if (url === undefined) {
        return;
      }
      entry = authoring.mcpEntry({ url: url.trim() });
    }
  } else {
    const typed = await ui.showInputBox({
      prompt: `What the ${K.label} is for (shown to the agent and in the view)`,
      ignoreFocusOut: true,
      validateInput: (v) => (v.trim() ? null : 'Enter a description'),
    });
    if (typed === undefined) {
      return;
    }
    description = typed.trim();
  }
  const itemName = name.trim();
  const result = await enqueue(() =>
    withWriteLock(repo, `create a ${K.label}`, () =>
      kind === 'mcp'
        ? authoring.addMcpServer(plugin.dir, itemName, entry, repo.dir)
        : authoring.createItem(plugin.dir, kind, itemName, description, repo.dir),
    ),
  );
  if (!result) {
    return;
  }
  if (result.error) {
    ui.showErrorMessage(`Team plugins: ${result.error}`);
    return;
  }
  await apply();
  let id = null;
  if (kind === 'mcp') {
    id = `${plugin.name}/mcp/${itemName}`;
  } else {
    const fresh = catalog.plugins.find((p) => p.name === plugin.name);
    const child = fresh && fresh.children.find((c) => samePath(c.file, result.file));
    id = child ? child.id : null;
  }
  log(`created ${K.label} ${id || itemName} in ${result.file}`);
  if (id) {
    await enableNew(id);
  }
  await vscode.window.showTextDocument(vscode.Uri.file(result.file));
}

// After the plugin or item `from` became `to` (ids with the repository name), the user's own lists follow it.
async function renameUserIds(from, to) {
  const config = cfg();
  for (const key of ['enabled', 'excluded']) {
    const current = stringList(config.get(key));
    const next = authoring.renameIds(current, from, to);
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      await config.update(key, next, vscode.ConfigurationTarget.Global);
    }
  }
}

async function moveDraftCommand(node) {
  const isDraft = (p) => descs.some((d) => d.key === p.repoKey && d.kind === 'drafts');
  let plugin;
  if (node && node.kind === 'plugin') {
    plugin = catalog.plugins.find((p) => p.name === node.key);
    if (plugin && !isDraft(plugin)) {
      plugin = undefined;
    }
  } else {
    const drafts = catalog.plugins.filter(isDraft);
    if (drafts.length === 0) {
      ui.showInformationMessage('There is no draft plugin: create one with New plugin.');
      return;
    }
    const picked = await ui.showQuickPick(
      drafts.map((p) => ({ label: p.pluginName, description: p.description, p })),
      { placeHolder: 'Draft plugin to move' },
    );
    plugin = picked ? picked.p : undefined;
  }
  if (!plugin) {
    return;
  }
  const targets = authoringTargets();
  if (targets.length === 0) {
    ui.showInformationMessage('Follow a repository or add your own clone first.');
    return;
  }
  const picked = await ui.showQuickPick(targets.map(targetPickItem), {
    placeHolder: `Repository to move ${plugin.pluginName} to`,
  });
  if (!picked) {
    return;
  }
  const target = picked.d;
  if ([descs.find((d) => d.key === plugin.repoKey), target].some((d) => refusedForLink(d, 'move a plugin'))) {
    return;
  }
  const detail =
    target.kind === 'managed'
      ? 'The draft is deleted. In the managed clone the plugin is a local change: commit and push it to share it with the team.'
      : 'The draft is deleted. The plugin is copied into your clone: commit and push it with your own git tools.';
  const choice = await ui.showWarningMessage(
    `Move ${plugin.pluginName} to ${labelOf(target)}?`,
    { modal: true, detail },
    'Move',
  );
  if (choice !== 'Move') {
    return;
  }
  const flushed = await flushPartials();
  if (!ensureFlushed(flushed, plugin.repoKey, { action: 'move this draft' })) {
    return;
  }
  const draftsDesc = descs.find((d) => d.key === plugin.repoKey);
  const result = await enqueue(() =>
    withPluginUnregistered(plugin.name, () =>
      withWriteLock(target, 'move a plugin', () => {
        if (refusedForLink(draftsDesc, 'move a plugin', { onDisk: true })) {
          return null;
        }
        const locked = lock.withLockSync(draftsDesc.lockFile, () =>
          authoring.movePlugin(plugin.dir, plugin.pluginName, plugin.description, target.dir),
        );
        if (locked.kind === 'busy') {
          ui.showWarningMessage(BUSY_TEXT);
          return null;
        }
        if (!locked.value.error) {
          partialCopies.delete(plugin.name); // its copy must not carry its files back into the deleted draft
        }
        return locked.value;
      }),
    ),
  );
  if (!result || result.error) {
    if (result) {
      ui.showErrorMessage(`Team plugins: ${result.error}`);
    }
    await apply(); // the draft was unregistered above
    return;
  }
  const to = `${labelOf(target)}:${plugin.pluginName}`;
  await renameUserIds(plugin.name, to);
  await apply();
  log(`moved draft ${plugin.pluginName} to ${labelOf(target)} (${result.dir})`);
  if (result.leftover) {
    ui.showWarningMessage(
      `Team plugins: ${plugin.pluginName} was copied, but its draft folder could not be removed yet: ${result.leftover}. Reload the Cursor windows, then delete it if it is still there.`,
    );
  }
  if (target.kind === 'managed') {
    ui
      .showInformationMessage(
        `Moved ${plugin.pluginName} to ${labelOf(target)}: it is in the repository's Local changes. Commit and push to share it.`,
        'Commit and push',
      )
      .then((c) =>
        c === 'Commit and push' ? vscode.commands.executeCommand('teamPlugins.commitAndPush', { repo: target.key }) : undefined,
      )
      .then(undefined, (err) => log(`cannot offer commit and push: ${err.message}`));
  } else {
    ui.showInformationMessage(
      `Moved ${plugin.pluginName} to your clone ${target.dir}: commit and push it with your own git tools.`,
    );
  }
}

// Renames a plugin or an item of the tree (right-click, or F2 on the selected row): the files, the plugin.json and
// marketplace.json names, the record of the rename in the repository, then the user's own lists.
async function renameCommand(node) {
  const usable = (n) => (n && (n.kind === 'plugin' || ITEM_KINDS.includes(n.kind)) ? n : null);
  const target = usable(node) || usable(treeView && treeView.selection[0]);
  if (!target) {
    return;
  }
  let plugin;
  let child = null;
  if (target.kind === 'plugin') {
    plugin = catalog.plugins.find((p) => p.name === target.key);
  } else {
    plugin = catalog.plugins.find((p) => p.children.some((c) => c.id === target.key));
    child = plugin ? plugin.children.find((c) => c.id === target.key) : null;
  }
  const repo = plugin ? descs.find((d) => d.key === plugin.repoKey) : null;
  if (!plugin || !repo || (target.kind !== 'plugin' && !child) || refusedForLink(repo, 'rename')) {
    return;
  }
  // a renamed paused item would escape the pause: its new id, or the new path of its script, is not what the pause names
  const { paused: pausedNow } = effectiveSelection();
  const blocking = pausedNow.get(target.key)
    || [...pausedNow.values()].find((p) => (target.kind === 'plugin' ? p.plugin === plugin.name : p.skill === target.key));
  if (blocking) {
    ui.showErrorMessage(
      `Team plugins: ${pausing.pauseName(blocking)} is paused. Tick it to accept the new version, or untick its plugin, before renaming ${child ? child.name : plugin.pluginName}.`,
    );
    return;
  }
  if (child) {
    const declared = authoring.declaredPathsError(plugin, child.kind, 'rename');
    if (declared) {
      ui.showErrorMessage(`Team plugins: ${declared}`);
      return;
    }
  }
  const label = child ? authoring.KINDS[child.kind].label : 'plugin';
  const fullName = child ? child.name : plugin.pluginName;
  const leafAt = rename.namePrefixLength(child?.kind, fullName);
  const oldName = fullName.slice(leafAt);
  const typed = await ui.showInputBox({
    prompt: `New name for the ${label} ${fullName}`,
    value: oldName,
    valueSelection: [0, oldName.length],
    ignoreFocusOut: true,
    validateInput: (v) => {
      const t = v.trim();
      if (t === oldName) {
        return null;
      }
      const bad = child && child.kind === 'mcp' ? authoring.serverNameError(t) : authoring.nameError(t);
      if (bad) {
        return bad;
      }
      if (!child) {
        return catalog.plugins.some((p) => p.repoKey === plugin.repoKey && p.pluginName === t)
          ? `${labelOf(repo)} already has a plugin named ${t}`
          : null;
      }
      const sibling = fullName.slice(0, leafAt) + t;
      return plugin.children.some((c) => c.kind === child.kind && c.name === sibling)
        ? `${plugin.pluginName} already has a ${label} named ${sibling}`
        : null;
    },
  });
  if (typed === undefined || typed.trim() === oldName) {
    return;
  }
  const newName = typed.trim();
  const newFullName = fullName.slice(0, leafAt) + newName;
  const record = repo.kind !== 'drafts';
  const flushed = await flushPartials();
  if (!ensureFlushed(flushed, repo.key, { action: 'rename' })) {
    return;
  }
  const result = await enqueue(() => {
    const renameLocked = () =>
      withWriteLock(repo, 'rename', () => {
        const done = child
          ? rename.renameItem(
              { pluginDir: plugin.dir, pluginName: plugin.pluginName, kind: child.kind, name: child.name, file: child.file },
              newName,
              { repoDir: repo.dir, record },
            )
          : rename.renamePlugin({ dir: plugin.dir, pluginName: plugin.pluginName }, newName, { repoDir: repo.dir, record });
        if (!child && !done.error) {
          partialCopies.delete(plugin.name); // its copy must not carry its files back into the old folder
        }
        return done;
      });
    return child ? renameLocked() : withPluginUnregistered(plugin.name, renameLocked);
  });
  if (!result || result.error) {
    if (result) {
      ui.showErrorMessage(`Team plugins: ${result.error}`);
    }
    await apply(); // a plugin was unregistered above
    return;
  }
  const from = child ? child.id : plugin.name;
  const to = `${plugin.repo}:${result.id}`;
  if (!repo.projectBranch) {
    await renameUserIds(from, to);
  }
  await apply();
  log(`renamed ${label} ${from} to ${to}`);
  offerPublish(repo, `Renamed ${fullName} to ${newFullName}`);
}

// After a change written in a team repository's files (what: `Renamed X to Y`, `Saved the preset N`): says where it is
// and, for a managed clone, offers Commit and push (fire and forget).
function offerPublish(d, what) {
  if (d.kind === 'managed') {
    ui
      .showInformationMessage(
        `${what} in ${labelOf(d)}: it is in the repository's Local changes. Commit and push to share it.`,
        'Commit and push',
      )
      .then((c) =>
        c === 'Commit and push' ? vscode.commands.executeCommand('teamPlugins.commitAndPush', { repo: d.key }) : undefined,
      )
      .then(undefined, (err) => log(`cannot offer commit and push: ${err.message}`));
  } else if (d.kind === 'local') {
    ui.showInformationMessage(`${what} in your clone ${d.dir}: commit and push it with your own git tools.`);
  }
}

// The items of the list without the ones that share a path with an earlier one.
function uniqueBySrc(list) {
  return list.filter((it, i) => list.findIndex((o) => samePath(o.src, it.src)) === i);
}

// The rules, skills, commands and agents to share: the Explorer's selection, or a pick among the project's and the
// user's. [] when there is none or the pick was cancelled (the user was told or chose so).
async function itemsToShare(uri, uris) {
  if (uri instanceof vscode.Uri) {
    const items = [];
    for (const u of Array.isArray(uris) && uris.length > 0 ? uris : [uri]) {
      const item = share.shareableItem(u.fsPath);
      if (item) {
        // SKILL.md was clicked: the folder is shared
        items.push({ ...item, uri: samePath(item.src, u.fsPath) ? u : vscode.Uri.joinPath(u, '..') });
      }
    }
    if (items.length === 0) {
      ui.showInformationMessage('Team plugins: only a rule, skill, command or agent of a .cursor folder can be shared.');
    }
    return uniqueBySrc(items);
  }
  const folders = vscode.workspace.workspaceFolders || [];
  const all = [];
  for (const folder of folders) {
    for (const item of share.projectItems(folder.uri.fsPath)) {
      all.push({
        ...item,
        uri: vscode.Uri.joinPath(folder.uri, ...item.rel.split('/')),
        where: folders.length > 1 ? `${folder.name}/${item.rel}` : item.rel,
      });
    }
  }
  for (const item of share.projectItems(os.homedir())) {
    if (item.kind !== 'rule') {
      all.push({ ...item, uri: vscode.Uri.file(item.src), where: `personal · ~/${item.rel}` });
    }
  }
  const items = uniqueBySrc(all);
  if (items.length === 0) {
    ui.showInformationMessage(
      "Team plugins: no rule, skill, command or agent found in this project's .cursor folder or in ~/.cursor.",
    );
    return [];
  }
  const editor = vscode.window.activeTextEditor;
  const active = editor ? share.shareableItem(editor.document.uri.fsPath) : null;
  const picked = await ui.showQuickPick(
    items.map((item) => ({
      label: item.name,
      description: `${authoring.KINDS[item.kind].label} · ${item.where}`,
      picked: Boolean(active) && samePath(active.src, item.src),
      item,
    })),
    { canPickMany: true, placeHolder: 'Rules, skills, commands and agents to share' },
  );
  return picked ? picked.map((p) => p.item) : [];
}

// Share with team: copies rules, skills, commands and agents of a .cursor folder into a plugin.
async function shareCommand(uri, uris) {
  const fromOutside = typeof uri?.outsideRow === 'string';
  const items = fromOutside ? outsideProvider.share(uri.outsideRow) : await itemsToShare(uri, uris);
  if (items.length === 0) {
    return;
  }
  const dest = await ui.showQuickPick(
    [
      { label: '$(add) New plugin...', newPlugin: true },
      ...catalog.plugins.map((p) => ({ label: p.name, description: p.description, p })),
    ],
    { placeHolder: `Plugin to copy ${items.length === 1 ? items[0].name : `${items.length} items`} to` },
  );
  if (!dest) {
    return;
  }
  let plugin = dest.p;
  let isNewPlugin = false;
  if (dest.newPlugin) {
    const created = await createPluginFlow(undefined);
    if (!created) {
      return;
    }
    await apply();
    plugin = catalog.plugins.find((p) => p.name === `${created.repo}:${created.pluginName}`);
    if (!plugin) {
      ui.showErrorMessage('Team plugins: the new plugin is not in the catalog yet: try again.');
      return;
    }
    isNewPlugin = true;
  }
  for (const kind of new Set(items.map((item) => item.kind))) {
    const declared = authoring.declaredPathsError(plugin, kind);
    if (declared) {
      ui.showErrorMessage(`Team plugins: ${declared}`);
      return;
    }
  }
  const repo = descs.find((d) => d.key === plugin.repoKey);
  if (!repo || refusedForLink(repo, 'share an item')) {
    return;
  }
  const chosen = new Set(); // `${kind}:${name}` of the names taken by this share
  const names = [];
  for (const item of items) {
    const label = authoring.KINDS[item.kind].label;
    const taken = (n) => chosen.has(`${item.kind}:${n}`);
    const takenText = (n) => `another item you are sharing is named ${n}`;
    let name = item.name;
    const bad = share.shareNameError(plugin.dir, item.kind, name);
    if (bad || taken(name)) {
      const typed = await ui.showInputBox({
        prompt: `Name for the ${label} ${item.name} in ${plugin.pluginName}: ${bad || takenText(name)}`,
        value: share.suggestName(item.name),
        ignoreFocusOut: true,
        validateInput: (v) => {
          const t = v.trim();
          return share.shareNameError(plugin.dir, item.kind, t) || (taken(t) ? takenText(t) : null);
        },
      });
      if (typed === undefined) {
        return;
      }
      name = typed.trim();
    }
    chosen.add(`${item.kind}:${name}`);
    names.push(name);
  }
  const results = await enqueue(() =>
    withWriteLock(repo, 'share an item', () =>
      items.map((item, i) => {
        const snapshot = originals.snapshotOriginal(item);
        if (snapshot) {
          snapshot.expectedDestKey = originals.expectedDestinationKey(item, names[i]);
        }
        return { snapshot, result: share.shareItem(item, plugin.dir, names[i], repo.dir) };
      }),
    ),
  );
  if (!results) {
    return;
  }
  const shared = []; // { item, name, result, snapshot, inCatalog }
  results.forEach(({ snapshot, result }, i) => {
    if (result.error) {
      ui.showErrorMessage(`Team plugins: could not share ${items[i].name}: ${result.error}`);
    } else {
      shared.push({ item: items[i], name: names[i], result, snapshot, inCatalog: false });
    }
  });
  if (shared.length === 0) {
    return;
  }
  await apply();
  const fresh = catalog.plugins.find((p) => p.name === plugin.name);
  const ids = [];
  for (const entry of shared) {
    const { item, name, result } = entry;
    const child = fresh && fresh.children.find((c) => samePath(c.file, result.file));
    entry.inCatalog = Boolean(child);
    log(`shared ${item.src} as ${child ? child.id : name} in ${result.file}`);
    if (child) {
      ids.push(child.id);
    }
  }
  const blocked = [];
  if (isNewPlugin) {
    if (!(await enableNew(plugin.name, { warn: false }))) {
      blocked.push(plugin.name);
    }
  } else {
    for (const id of ids) {
      if (!(await enableNew(id, { warn: false }))) {
        blocked.push(id);
      }
    }
  }
  if (blocked.length > 0) {
    warnProjectDisabled(blocked);
  }
  const disabledInProject = blocked.length > 0;
  const skipped = shared.flatMap(({ name, result }) => result.skipped.map((rel) => `${name}/${rel}`));
  if (skipped.length > 0) {
    ui.showWarningMessage(`Team plugins: links are not copied: ${skipped.join(', ')}`);
  }
  if (shared.length === 1) {
    await vscode.window.showTextDocument(vscode.Uri.file(shared[0].result.file));
  }
  const what =
    shared.length === 1
      ? `the ${authoring.KINDS[shared[0].item.kind].label} ${shared[0].name}`
      : `${shared.length} items`;
  const remote = Boolean(vscode.env.remoteName); // a remote window's file system has no trash
  const one = shared.length === 1;
  let removeLabel = one ? 'Move the original to the trash' : 'Move the originals to the trash';
  if (remote) {
    removeLabel = one ? 'Delete the original' : 'Delete the originals';
  }
  const buttons = [];
  let text;
  if (repo.kind === 'drafts') {
    text = `Copied ${what} to the draft plugin ${plugin.pluginName}. Move the plugin to a repository when it is ready.`;
  } else if (repo.kind === 'managed') {
    text = `Copied ${what} to ${plugin.name}: it is in the repository's Local changes. Commit and push to share it with the team.`;
    buttons.push('Commit and push');
  } else {
    text = `Copied ${what} to ${plugin.name} in your clone: commit and push it with your own git tools.`;
  }
  const checkRemovable = (entry) =>
    !hasUnsavedDocument(entry.item.src, entry.item.kind === 'skill') &&
    originals.canRemoveSharedOriginal({
      item: entry.item,
      snapshot: entry.snapshot,
      destFile: entry.result.file,
      destName: entry.name,
      skipped: entry.result.skipped,
      inCatalog: entry.inCatalog,
      canRemoveLocation: fromOutside ? () => outside.canRemoveOriginal(entry.item) : null,
    }).ok;
  const offerRemove = !disabledInProject && shared.some(checkRemovable);
  if (offerRemove) {
    buttons.push(removeLabel);
  }
  ui
    .showInformationMessage(text, ...buttons)
    .then(async (choice) => {
      if (choice === 'Commit and push') {
        await vscode.commands.executeCommand('teamPlugins.commitAndPush', { repo: repo.key });
      } else if (offerRemove && choice === removeLabel) {
        await removeSharedOriginals(shared, plugin.name, remote, checkRemovable);
        if (fromOutside) {
          outsideProvider.refresh();
        }
      }
    })
    .then(undefined, (err) => log(`cannot offer the closing choices of the share: ${err.message}`));
}

function hasUnsavedDocument(targetPath, isDir) {
  return vscode.workspace.textDocuments.some(
    (d) => d.isDirty && (samePath(d.uri.fsPath, targetPath) || (isDir && insideFolded(targetPath, d.uri.fsPath))),
  );
}

function leftOriginalsMessage(left) {
  return `Team plugins: left ${left.length === 1 ? left[0] : `${left.length} originals`} in place because the original changed, has unsaved edits, moved, or its copy is no longer intact.`;
}

// Removes the originals of shared items: to the trash, or in a remote window (no trash there) deleted for good once the
// user confirmed it in a modal dialog.
async function removeSharedOriginals(shared, pluginName, remote, checkRemovable) {
  const candidates = shared.filter(checkRemovable);
  const left = shared.filter((entry) => !candidates.includes(entry)).map((entry) => entry.item.src);
  if (candidates.length === 0) {
    ui.showInformationMessage(leftOriginalsMessage(left));
    return;
  }
  if (remote) {
    const paths = candidates.map(({ item }) => item.src);
    const choice = await ui.showWarningMessage(
      candidates.length === 1 ? `Delete ${paths[0]} for good?` : `Delete the ${paths.length} originals for good?`,
      {
        modal: true,
        detail: `This remote window has no trash: they can't be recovered. The copies in ${pluginName} stay.\n\n${paths.join('\n')}`,
      },
      'Delete',
    );
    if (choice !== 'Delete') {
      return;
    }
  }
  const outcome = await originals.removeOriginals(candidates, {
    recheck: checkRemovable,
    remove: (entry) => trashOriginal(entry.item.uri, entry.item.src, remote),
  });
  for (const { entry, error } of outcome.failed) {
    ui.showErrorMessage(removeFailedMessage(entry.item.src, remote, error));
  }
  left.push(...outcome.left.map((entry) => entry.item.src));
  if (left.length > 0) {
    ui.showInformationMessage(leftOriginalsMessage(left));
  }
}

// Moves an original to the trash, or deletes it in a remote window (no trash there).
async function trashOriginal(uri, src, remote) {
  await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: !remote });
  log(`${remote ? 'deleted' : 'moved to the trash'}: ${src}`);
}

function removeFailedMessage(src, remote, err) {
  const how = remote ? 'delete' : 'move';
  return `Team plugins: could not ${how} ${src}${remote ? '' : ' to the trash'}: ${err.message}`;
}

// ---- Create team repository ---------------------------------------------------------------------------------------

const NEW_REPO_CANCELLED = 'Team plugins: nothing was written.';
const PREVIEW_FILE = 'new-team-repository-preview.md';
const STAGING_STALE_MS = 24 * 60 * 60 * 1000;
const STAGING_ALIVE_MS = 60 * 1000;
const PLUGIN_WAIT_MS = 120 * 1000;
const REGISTER_WAIT_MS = 30 * 1000;
const WAIT_STEP_MS = 500;

// Shows a message nobody waits for: a notification's promise ends only when it is closed.
function notify(show, ...args) {
  Promise.resolve(ui[show](...args)).then(undefined, (err) => log(`cannot show a message: ${err.message}`));
}

function cancelNewRepo() {
  notify('showInformationMessage', NEW_REPO_CANCELLED);
  return null;
}

function realPathOr(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// `inside` that folds case where paths do (VS Code's fsPath has a lower-case drive letter on Windows).
function insideFolded(root, p) {
  const norm = (x) => (process.platform === 'win32' ? path.resolve(x).toLowerCase() : path.resolve(x));
  return inside(norm(root), norm(p));
}

let stagingSeq = 0;
let createRepoActive = false;

// <storage>/new-repository/<time>-<pid>-<seq> with repo/, merge/ and compare/; .alive is touched every minute so that another
// window can tell a run in progress from a leftover (those are removed after 24 hours).
function makeStaging() {
  const root = path.join(storage, 'new-repository');
  fs.mkdirSync(root, { recursive: true });
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory()) {
      continue;
    }
    const dir = path.join(root, e.name);
    try {
      let touched;
      try {
        touched = fs.statSync(path.join(dir, '.alive')).mtimeMs;
      } catch {
        touched = fs.statSync(dir).mtimeMs;
      }
      if (Date.now() - touched > STAGING_STALE_MS) {
        fsUtil.removeTree(dir);
      }
    } catch {
      // not ours to clean up now: the next run tries again
    }
  }
  const dir = path.join(root, `${Date.now()}-${process.pid}-${++stagingSeq}`);
  for (const name of ['repo', 'merge', 'compare']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
  }
  const alive = path.join(dir, '.alive');
  fs.writeFileSync(alive, '');
  const timer = setInterval(() => {
    try {
      const now = new Date();
      fs.utimesSync(alive, now, now);
    } catch {
      // the folder is gone: nothing to keep alive
    }
  }, STAGING_ALIVE_MS);
  return { dir, stop: () => clearInterval(timer) };
}

// Closes the scratch tabs of a run: the text and diff tabs that show a file of the staging folder (unless unsaved) and
// the preview.
async function closeScratchTabs(staging) {
  try {
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((tab) => {
      if (tab.isDirty) {
        return false;
      }
      if (tab.label.includes(PREVIEW_FILE)) {
        return true;
      }
      const input = tab.input;
      let uris = [];
      if (input instanceof vscode.TabInputText) {
        uris = [input.uri];
      } else if (input instanceof vscode.TabInputTextDiff) {
        uris = [input.original, input.modified];
      }
      return uris.some((u) => u.scheme === READONLY_SCHEME || (u.scheme === 'file' && insideFolded(staging, u.fsPath)));
    });
    if (tabs.length > 0) {
      await vscode.window.tabGroups.close(tabs);
    }
  } catch (err) {
    log(`cannot close the scratch tabs: ${err.message}`);
  }
}

// The folders to scan: [{ label, root, uri, personal }] or null (cancelled or nothing picked).
async function pickNewRepoSources() {
  const folders = vscode.workspace.workspaceFolders || [];
  const items = [
    ...folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, picked: true, folder })),
    { label: '~/.cursor', description: 'your personal skills, commands, agents and MCP servers', picked: true, personal: true },
    { label: '$(folder-opened) Other folders...', description: 'project folders that are not open', picked: false, other: true },
  ];
  const picked = await ui.showQuickPick(items, {
    canPickMany: true,
    ignoreFocusOut: true,
    placeHolder: 'Where to look for rules, skills, commands, agents and MCP servers',
  });
  if (!picked || picked.length === 0) {
    return null;
  }
  const found = [];
  for (const p of picked) {
    if (p.folder) {
      found.push({ label: p.label, root: p.folder.uri.fsPath, uri: p.folder.uri, personal: false });
    } else if (p.personal) {
      found.push({ label: '~/.cursor', root: os.homedir(), uri: vscode.Uri.file(os.homedir()), personal: true });
    }
  }
  if (picked.some((p) => p.other)) {
    const dirs = await ui.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: true,
      openLabel: 'Scan',
      title: 'Project folders to scan',
    });
    for (const uri of dirs || []) {
      found.push({ label: path.basename(uri.fsPath), root: uri.fsPath, uri, personal: false });
    }
  }
  const sources = [];
  for (const s of found) {
    const real = realPathOr(s.root);
    if (!sources.some((o) => samePath(o.real, real))) {
      sources.push({ ...s, real });
    }
  }
  const counts = new Map();
  for (const s of sources) {
    const count = (counts.get(s.label) || 0) + 1;
    counts.set(s.label, count);
    if (count > 1) {
      s.label = `${s.label} (${count})`;
    }
  }
  return sources.length > 0 ? sources : null;
}

const capitalized = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function groupPickItem(group) {
  const n = group.references.length;
  const status = {
    single: group.copies[0].where,
    identical: `identical in ${group.copies.length} places`,
    variants: `${group.versions.length} versions: you pick one next`,
  }[group.status];
  const description =
    `${authoring.KINDS[group.kind].label} · ${status}` +
    (group.suspects.length > 0 ? ' · may contain a secret' : '') +
    (n > 0 ? ` · ${n} reference${n === 1 ? '' : 's'} may break` : '');
  return { label: group.name, description, picked: group.suspects.length === 0, group };
}

function versionDescription(group, version) {
  const copy = version[0];
  const age = updates.ago(copy.mtimeMs, Date.now());
  return group.kind === 'mcp' ? age : `${copy.lines} lines · ${age}`;
}

function writeScratch(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return vscode.Uri.file(file);
}

// A read-only view of a file for the compare and merge diffs: an original must never be edited by mistake there (hand
// check, request 26: an edit typed in the wrong pane never reached the merge). Served by the READONLY_SCHEME provider,
// only for the files registered here during a run.
const READONLY_SCHEME = 'team-plugins-readonly';
const readonlyFiles = new Set();

function readonlyUri(file) {
  const full = path.resolve(file);
  readonlyFiles.add(full);
  // the path keeps the file's name (tab title, language); the query says which file it is
  return vscode.Uri.from({ scheme: READONLY_SCHEME, path: `/${path.basename(full)}`, query: encodeURIComponent(full) });
}

// The file a skill's version holds at `rel` (read-only unless `editable`), or the empty scratch file.
function skillSide(staging, dir, rel, editable = false) {
  const file = path.join(dir, ...rel.split('/'));
  if (!fs.existsSync(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return readonlyUri(path.join(staging, 'compare', 'empty'));
  }
  return editable ? vscode.Uri.file(file) : readonlyUri(file);
}

async function pickVersion(group, placeHolder, exclude) {
  const items = group.versions.map((v, i) => ({ label: v[0].where, version: i })).filter((i) => i.version !== exclude);
  const picked = await ui.showQuickPick(items, { placeHolder });
  return picked ? picked.version : undefined;
}

// Opens Cursor's diff editor for two versions of a group; false when the user backed out.
async function compareVersions(group, g, staging) {
  let a = 0;
  let b = 1;
  if (group.versions.length > 2) {
    a = await pickVersion(group, 'Left side of the diff');
    if (a === undefined) {
      return false;
    }
    b = await pickVersion(group, 'Right side of the diff', a);
    if (b === undefined) {
      return false;
    }
  }
  const left = group.versions[a][0];
  const right = group.versions[b][0];
  let leftUri;
  let rightUri;
  if (group.kind === 'mcp') {
    leftUri = readonlyUri(writeScratch(path.join(staging, 'compare', `${g}-${a}.json`), `${JSON.stringify(left.entry, null, 2)}\n`).fsPath);
    rightUri = readonlyUri(writeScratch(path.join(staging, 'compare', `${g}-${b}.json`), `${JSON.stringify(right.entry, null, 2)}\n`).fsPath);
  } else if (group.kind === 'skill') {
    const rels = newRepo.skillDiff(left.src, right.src);
    let rel = rels[0] || 'SKILL.md';
    if (rels.length > 1) {
      const picked = await ui.showQuickPick(
        rels.map((label) => ({ label })),
        { placeHolder: 'File of the skill to compare' },
      );
      if (!picked) {
        return false;
      }
      rel = picked.label;
    }
    leftUri = skillSide(staging, left.src, rel);
    rightUri = skillSide(staging, right.src, rel);
  } else {
    leftUri = readonlyUri(left.src);
    rightUri = readonlyUri(right.src);
  }
  await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${group.name}: ${left.where} ↔ ${right.where}`);
  // the choices come back only when the user asks: reopened at once, the pick would cover the top of the diff
  await ui.showInformationMessage(
    `Comparing the ${authoring.KINDS[group.kind].label} ${group.name}: ${left.where} ↔ ${right.where}. Back to the choices when you are done.`,
    'Back to the choices',
  );
  return true;
}

// Resolve file and directory conflicts before opening editors, so replacing a path cannot invalidate an open diff.
async function prepareSkillMerge(dir, versions, placeholders) {
  const keep = 'Keep current merge';
  const use = 'Use other version';
  for (const version of versions) {
    const kept = new Set();
    for (const { rel } of originals.skillFiles(version.src)) {
      const target = newRepo.prepareSkillMergeFile(dir, rel);
      if (target.created) {
        placeholders.add(target.file);
      }
      if (!target.conflict || kept.has(target.conflict)) {
        continue;
      }
      const choice = await ui.showWarningMessage(
        `The skill path ${target.conflict} is a file in one version and a folder in the other. Which should the merge use?`,
        { modal: true, detail: `The other version is from ${version.where}. Your choice applies to this whole path in the scratch copy.` },
        keep,
        use,
      );
      if (choice === keep) {
        kept.add(target.conflict);
      } else if (choice === use) {
        const parts = target.conflict.split('/');
        const dest = path.join(dir, ...parts);
        fsUtil.removeTree(dest);
        fs.cpSync(path.join(version.src, ...parts), dest, {
          recursive: true,
          filter: (file) => !fs.lstatSync(file).isSymbolicLink(),
        });
        for (const placeholder of placeholders) {
          if (samePath(placeholder, dest) || insideFolded(dest, placeholder)) {
            placeholders.delete(placeholder);
          }
        }
      } else {
        return false;
      }
    }
  }
  return true;
}

// Lets the user merge the versions of a group by hand in a scratch copy: a choice { kind: 'merged', ... }, or null
// when they went back.
async function mergeByHand(group, g, staging) {
  const start = await pickVersion(group, 'Version to start from');
  if (start === undefined) {
    return null;
  }
  const label = authoring.KINDS[group.kind].label;
  const dir = path.join(staging, 'merge', String(g));
  fsUtil.removeTree(dir);
  fs.mkdirSync(dir, { recursive: true });
  const base = group.versions[start][0];
  let mergeFile;
  if (group.kind === 'skill') {
    fs.cpSync(fs.realpathSync(base.src), dir, { recursive: true, filter: (s) => !fs.lstatSync(s).isSymbolicLink() });
    mergeFile = path.join(dir, 'SKILL.md');
  } else if (group.kind === 'mcp') {
    mergeFile = path.join(dir, 'server.json');
    fs.writeFileSync(mergeFile, `${JSON.stringify(base.entry, null, 2)}\n`);
  } else {
    mergeFile = path.join(dir, `item${base.ext}`);
    fs.copyFileSync(base.src, mergeFile);
  }
  let tabs = 0;
  const placeholders = new Set(); // empty files for what only another version has; dropped at Done if still empty
  if (group.kind === 'skill') {
    const others = group.versions.filter((_, i) => i !== start).map((v) => v[0]);
    if (!(await prepareSkillMerge(dir, others, placeholders))) {
      fsUtil.removeTree(dir);
      return null;
    }
  }
  for (let i = 0; i < group.versions.length; i++) {
    if (i === start) {
      continue;
    }
    const other = group.versions[i][0];
    const title = `${group.name}: ${other.where} ↔ your merge (edit this side)`;
    if (group.kind === 'skill') {
      for (const rel of newRepo.skillDiff(other.src, dir, placeholders)) {
        if (tabs >= 10) {
          break;
        }
        const right = skillSide(staging, dir, rel, true);
        if (right.scheme === 'file') {
          tabs++;
          await vscode.commands.executeCommand('vscode.diff', skillSide(staging, other.src, rel), right, `${title} (${rel})`);
        }
      }
    } else if (group.kind === 'mcp') {
      const scratch = writeScratch(path.join(staging, 'compare', `${g}-${i}.json`), `${JSON.stringify(other.entry, null, 2)}\n`);
      await vscode.commands.executeCommand('vscode.diff', readonlyUri(scratch.fsPath), vscode.Uri.file(mergeFile), title);
    } else {
      await vscode.commands.executeCommand('vscode.diff', readonlyUri(other.src), vscode.Uri.file(mergeFile), title);
    }
  }
  // whether the merge still is the starting version (empty placeholders aside)
  const sameAsBase = () => {
    if (group.kind === 'skill') {
      const mine = originals
        .skillFiles(dir)
        .filter((f) => !(placeholders.has(f.full) && fs.statSync(f.full).size === 0));
      const theirs = originals.skillFiles(base.src);
      return (
        mine.length === theirs.length &&
        mine.every((f, i) => f.rel === theirs[i].rel && fs.readFileSync(f.full).equals(fs.readFileSync(theirs[i].full)))
      );
    }
    if (group.kind === 'mcp') {
      try {
        return newRepo.canonicalJson(checks.parseJsonc(fs.readFileSync(mergeFile, 'utf8'))) === newRepo.canonicalJson(base.entry);
      } catch {
        return false;
      }
    }
    return fs.readFileSync(mergeFile).equals(fs.readFileSync(base.src));
  };
  for (;;) {
    const choice = await ui.showInformationMessage(
      `Merging the ${label} ${group.name}: edit the right side of the diff (${mergeFile}), save it, then press Done.`,
      'Done',
      'Back',
    );
    if (choice !== 'Done') {
      fsUtil.removeTree(dir);
      return null;
    }
    const unsaved = vscode.workspace.textDocuments.find(
      (d) => d.isDirty && d.uri.scheme === 'file' && insideFolded(dir, d.uri.fsPath),
    );
    if (unsaved) {
      notify('showWarningMessage', `Team plugins: save ${unsaved.uri.fsPath} first.`);
      continue;
    }
    if (sameAsBase()) {
      const keep = await ui.showWarningMessage(
        `Team plugins: your merge of the ${label} ${group.name} is still the ${base.where} version. Use it as is?`,
        { modal: true, detail: `Edit the right side of the diff (your merge), save it, then press Done again.` },
        'Use it as is',
        'Back to editing',
      );
      if (keep !== 'Use it as is') {
        continue;
      }
    }
    if (group.kind === 'mcp') {
      let parsed = null;
      try {
        parsed = checks.parseJsonc(fs.readFileSync(mergeFile, 'utf8'));
      } catch {
        // reported below, without the parser's words (they quote the text)
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        notify('showErrorMessage', 'Team plugins: the merged MCP server is not a valid JSON object.');
        continue;
      }
      const redacted = newRepo.redactServer(group.name, parsed);
      group.replaced.push(...redacted.replaced.map((r) => ({ where: 'your merge', field: r.where, variable: r.variable })));
      group.suspects.push(...redacted.suspects.map((text) => ({ where: 'your merge', text })));
      return { kind: 'merged', src: redacted.entry, replaced: redacted.replaced };
    }
    for (const p of placeholders) {
      try {
        if (fs.statSync(p).size === 0) {
          fs.unlinkSync(p); // not filled in: the merge doesn't take that file
        }
      } catch {
        // already gone
      }
    }
    for (const text of newRepo.itemSuspects({ kind: group.kind, src: group.kind === 'skill' ? dir : mergeFile })) {
      group.suspects.push({ where: 'your merge', text });
    }
    return {
      kind: 'merged',
      src: group.kind === 'skill' ? dir : mergeFile,
      ext: group.kind === 'skill' ? '' : base.ext,
      originalName: base.originalName,
    };
  }
}

// What to do with a group that has several versions: a choice, or undefined when the user cancelled the command.
async function decideVariant(group, g, staging, taken) {
  const label = authoring.KINDS[group.kind].label;
  const reserved = taken.get(group.kind);
  for (;;) {
    const names = newRepo.splitNames(group, reserved);
    const items = [
      ...group.versions.map((v, i) => ({
        label: `$(check) Use ${v[0].where}`,
        description: versionDescription(group, v),
        detail: v.length > 1 ? `same as ${v.slice(1).map((c) => c.where).join(', ')}` : undefined,
        version: i,
      })),
      { label: '$(diff) Compare...', compare: true },
      { label: '$(edit) Merge by hand...', merge: true },
      { label: '$(split) Keep each under its own name', description: names.join(', '), split: true },
      { label: '$(close) Leave out', out: true },
    ];
    const pick = await ui.showQuickPick(items, {
      ignoreFocusOut: true,
      placeHolder: `${capitalized(label)} ${group.name}: ${group.versions.length} versions. Which one goes in the team repository?`,
    });
    if (!pick) {
      return undefined;
    }
    if (pick.version !== undefined) {
      reserved.add(group.name);
      return { kind: 'use', version: pick.version };
    }
    if (pick.split) {
      for (const name of names) {
        reserved.add(name);
      }
      return { kind: 'split', names };
    }
    if (pick.out) {
      return { kind: 'out' };
    }
    if (pick.compare) {
      await compareVersions(group, g, staging);
    } else if (pick.merge) {
      const merged = await mergeByHand(group, g, staging);
      if (merged) {
        reserved.add(group.name);
        return merged;
      }
    }
  }
}

// The error message of a remote check or push with its buttons: 'change', 'again' (the terminal was opened) or 'stop'.
async function showNewRepoError(result, url, { change = false, retry = false } = {}) {
  const terminal = (result.actions || []).includes('terminal') ? [ACTIONS.terminal.label] : [];
  const buttons = [...(retry ? ['Try again'] : []), ...(change ? ['Change URL'] : []), ...terminal, 'Show log'];
  const choice = await ui.showErrorMessage(`Team plugins: ${result.message}`, ...buttons);
  if (choice === 'Try again') {
    return 'retry';
  }
  if (choice === 'Change URL') {
    return 'change';
  }
  if (choice === ACTIONS.terminal.label) {
    openGitTerminal(url);
    return 'again';
  }
  if (choice === 'Show log') {
    output.show();
  }
  return 'stop';
}

// Asks for the URL of the empty repository until one answers as empty: the URL, or null (cancelled, or stopped).
async function askNewRepoUrl(git) {
  let previous = '';
  const configured = () => parseRepositories(cfg().get('repositories')).map((e) => normalizeUrl(e.url));
  for (;;) {
    const typed = await ui.showInputBox({
      prompt: 'Git URL of an empty repository for the team (create it on your Git host first)',
      placeHolder: 'https://github.com/your-org/team-plugins.git',
      value: previous,
      ignoreFocusOut: true,
      validateInput: (v) =>
        newRepo.urlError(v) ||
        (configured().includes(normalizeUrl(newRepo.destination(v))) ? `${v.trim()} is already in teamPlugins.repositories` : null),
    });
    if (typed === undefined) {
      return { cancelled: true };
    }
    previous = typed.trim();
    const url = newRepo.destination(typed);
    for (;;) {
      const result = await newRepo.checkEmptyRemote({ run: git, cwd: storage, url, idleMs: sync.CHECK_IDLE_MS });
      if (result.kind === 'empty') {
        return { url };
      }
      const next = await showNewRepoError(result, url, { change: true });
      if (next === 'change') {
        break;
      }
      if (next === 'stop') {
        return { stopped: true };
      }
    }
  }
}

function countsText(items, servers) {
  const counts = [];
  for (const kind of ['skill', 'rule', 'command', 'agent']) {
    const k = items.filter((i) => i.kind === kind).length;
    if (k > 0) {
      counts.push(`${k} ${authoring.KINDS[kind].label}${k === 1 ? '' : 's'}`);
    }
  }
  if (servers.length > 0) {
    counts.push(`${servers.length} ${authoring.KINDS.mcp.label}${servers.length === 1 ? '' : 's'}`);
  }
  return counts.join(', ');
}

// The groups whose imported copy Cursor would drop: a file of it (or of its skill folder) has an error-level problem.
function droppedGroups(plan, pluginDir, problems) {
  const files = problems.filter((p) => p.severity === 'error' && p.file).map((p) => p.file);
  const dropped = new Set();
  const itemOf = new Map(plan.items.map((i) => [`${i.kind}:${i.name}`, i]));
  for (const entry of plan.imported) {
    const kind = entry.group.kind;
    if (kind === 'mcp') {
      if (files.some((f) => samePath(f, path.join(pluginDir, 'mcp.json')))) {
        dropped.add(entry.group.id);
      }
      continue;
    }
    const item = itemOf.get(`${kind}:${entry.name}`);
    const target = path.join(pluginDir, authoring.KINDS[kind].folder, kind === 'skill' ? entry.name : entry.name + item.ext);
    if (files.some((f) => (kind === 'skill' ? insideFolded(target, f) : samePath(f, target)))) {
      dropped.add(entry.group.id);
    }
  }
  return dropped;
}

// The lines of the confirmation dialog (those with a zero count are left out).
function confirmDetail({ pluginName, plan, skipped, problems, repoDir, branch, url }) {
  const lines = [];
  const total = plan.items.length + plan.servers.length;
  lines.push(`The plugin ${pluginName} with ${total} item${total === 1 ? '' : 's'}: ${countsText(plan.items, plan.servers)}.`);
  const replaced = plan.imported.flatMap((e) => e.variables);
  if (replaced.length > 0) {
    const variables = [...new Set(replaced)].join(', ');
    lines.push(`${replaced.length} secret value${replaced.length === 1 ? '' : 's'} replaced by environment variables: ${variables}.`);
  }
  const suspects = [...new Set(plan.imported.filter((e) => e.group.suspects.length > 0).map((e) => e.name))];
  if (suspects.length > 0) {
    lines.push(`${suspects.length} item${suspects.length === 1 ? '' : 's'} may contain a secret: ${suspects.join(', ')}.`);
  }
  const references = [...new Set(plan.imported.map((e) => e.group))].reduce((sum, g) => sum + g.references.length, 0);
  if (references > 0) {
    lines.push(`${references} reference${references === 1 ? '' : 's'} may break (see the preview).`);
  }
  if (skipped.length > 0) {
    lines.push(`Links left out of skills: ${skipped.join(', ')}.`);
  }
  if (problems.length > 0) {
    const errors = problems.filter((p) => p.severity === 'error').length;
    const first = problems.slice(0, 5).map((p) => {
      const rel = p.file ? path.relative(repoDir, p.file).split(path.sep).join('/') : '';
      return `${rel}:${p.line} ${p.message}`;
    });
    lines.push(
      `${problems.length} problem${problems.length === 1 ? '' : 's'} Cursor would report, ${errors} that make it drop an item: ${first.join('; ')}.`,
    );
  }
  lines.push(`The branch ${branch} is pushed to ${url}, then the repository is added to the ones you follow.`);
  return lines.join('\n');
}

// The Create team repository command. Returns the promise of the closing message (and of Replace the originals).
async function createTeamRepositoryCommand() {
  if (createRepoActive) {
    notify('showInformationMessage', 'Team plugins: Create team repository is already open: its notification is in the notification centre.');
    return undefined;
  }
  createRepoActive = true;
  let closing = null;
  try {
    const run = makeGit(gitPath());
    const ready = await newRepo.gitReady({ run, cwd: storage });
    if (!ready.ok) {
      notify('showErrorMessage', `Team plugins: ${ready.message}`);
      return undefined;
    }
    const staging = makeStaging();
    try {
      closing = await createRepositoryFlow(staging.dir, sync.logged(run, log));
    } finally {
      staging.stop();
      await closeScratchTabs(staging.dir);
      readonlyFiles.clear();
      try {
        fsUtil.removeTree(staging.dir);
      } catch (err) {
        log(`cannot remove ${staging.dir}: ${err.message}`);
      }
    }
  } finally {
    createRepoActive = false;
  }
  return closing ? closing() : undefined;
}

// Steps 3 to 18: asks, builds, pushes and follows the repository. Returns null (nothing more to do) or a function that
// shows the closing message once the staging folder is gone.
async function createRepositoryFlow(staging, git) {
  const sources = await pickNewRepoSources();
  if (!sources) {
    return cancelNewRepo();
  }
  const { groups, errors } = newRepo.scan(sources);
  for (const e of errors) {
    log(`not read: ${e.file}: ${e.message}`);
  }
  if (groups.length === 0) {
    notify(
      'showInformationMessage',
      `Team plugins: no rule, skill, command, agent or MCP server found in ${sources.map((s) => s.label).join(', ')}.` +
        (errors.length > 0 ? ` ${errors.length} file(s) could not be read: see the log.` : ''),
    );
    return null;
  }
  const previewFile = path.join(staging, PREVIEW_FILE);
  fs.writeFileSync(previewFile, newRepo.previewMarkdown({ sources, groups, errors }));
  try {
    await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(previewFile));
    log(`opened the preview ${previewFile}`);
  } catch (err) {
    log(`cannot open the preview ${previewFile}: ${err.message}`);
  }
  // the list waits until the preview has been read: open at once, it would cover the top of the preview
  const read = await ui.showInformationMessage(
    `Team plugins: read the preview of the new team repository (${groups.length} item${groups.length === 1 ? '' : 's'} found), then press Continue to pick what goes in.`,
    'Continue',
    'Cancel',
  );
  if (read !== 'Continue') {
    return cancelNewRepo();
  }
  const picked = await ui.showQuickPick(groups.map(groupPickItem), {
    canPickMany: true,
    ignoreFocusOut: true,
    placeHolder: 'What goes in the team repository (the preview lists the details)',
  });
  if (!picked || picked.length === 0) {
    return cancelNewRepo();
  }
  const ids = new Set(picked.map((p) => p.group.id));
  const chosen = groups.filter((g) => ids.has(g.id));

  const choices = new Map();
  const taken = new Map(Object.keys(authoring.KINDS).map((kind) => [kind, new Set()]));
  // every picked group's name is reserved before any decision, so a split never takes a name a later group uses
  for (const g of chosen) {
    taken.get(g.kind).add(g.name);
  }
  for (const g of chosen.filter((x) => x.status !== 'variants')) {
    choices.set(g.id, { kind: 'use', version: 0 });
  }
  for (const g of chosen.filter((x) => x.status === 'variants')) {
    const choice = await decideVariant(g, groups.indexOf(g), staging, taken);
    if (!choice) {
      return cancelNewRepo();
    }
    choices.set(g.id, choice);
  }
  const plan = newRepo.planImport(groups, choices);
  if (plan.items.length + plan.servers.length === 0) {
    return cancelNewRepo();
  }
  // the copied originals must still be what the preview showed: checked now, right before the build and right after it,
  // so what is published is what was previewed (the build reads the files again)
  const unchanged = () => {
    const changed = plan.imported.find((e) => e.copy && !newRepo.stillSame(e.copy));
    if (changed) {
      notify('showErrorMessage', `Team plugins: ${changed.copy.where} changed since the preview: run Create team repository again.`);
      return false;
    }
    return true;
  };
  if (!unchanged()) {
    return null;
  }

  const asked = await askNewRepoUrl(git);
  if (asked.cancelled) {
    return cancelNewRepo();
  }
  if (asked.stopped) {
    return null;
  }
  const url = asked.url;
  const pluginName = await ui.showInputBox({
    prompt: 'Name of the plugin that holds the imported items',
    value: share.suggestName(baseName(url)) || 'team',
    ignoreFocusOut: true,
    validateInput: (v) => authoring.nameError(v.trim()) || null,
  });
  if (pluginName === undefined) {
    return cancelNewRepo();
  }
  const name = pluginName.trim();
  const repoDir = path.join(staging, 'repo');
  if (!unchanged()) {
    return null;
  }
  const built = newRepo.buildRepository(repoDir, {
    marketplaceName: repoName(baseName(url)),
    pluginName: name,
    items: plan.items,
    servers: plan.servers,
  });
  if (built.errors.length > 0) {
    notify(
      'showErrorMessage',
      `Team plugins: could not write the new repository: ${built.errors.map((e) => `${e.name}: ${e.message}`).join('; ')}`,
    );
    return null;
  }
  if (!unchanged()) {
    return null;
  }
  const problems = checks.pushProblems({
    catalog: readCatalog(repoDir),
    repoDir,
    changed: built.files,
    readFile: (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
  });
  const dropped = droppedGroups(plan, built.pluginDir, problems);
  const branch = await newRepo.defaultBranch({ run: git, cwd: storage });
  const hasError = problems.some((p) => p.severity === 'error');
  const button = hasError ? 'Create and push anyway' : 'Create and push';
  const detail = confirmDetail({ pluginName: name, plan, skipped: built.skipped, problems, repoDir, branch, url });
  const confirmed = await ui.showWarningMessage(`Create the team repository at ${url}?`, { modal: true, detail }, button);
  if (confirmed !== button) {
    return cancelNewRepo();
  }

  const again = await newRepo.checkEmptyRemote({ run: git, cwd: storage, url, idleMs: sync.CHECK_IDLE_MS });
  if (again.kind !== 'empty') {
    await showNewRepoError(again, url);
    return null;
  }
  const progress = (fn) =>
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Team plugins: creating the team repository' },
      fn,
    );
  const committed = await progress(() => newRepo.initAndCommit({ run: git, dir: repoDir, branch, files: built.files }));
  if (!committed.head) {
    notify('showErrorMessage', `Team plugins: ${committed.message}`);
    return null;
  }
  let pushed = await progress(() => newRepo.pushNew({ run: git, dir: repoDir, url, branch }));
  while (pushed.kind !== 'pushed') {
    const next = await showNewRepoError(pushed, url, { retry: true });
    if (next === 'stop') {
      return null;
    }
    if (next === 'retry') {
      const state = await newRepo.remoteBranchState({ run: git, cwd: storage, url, branch, head: committed.head });
      if (state === 'pushed') {
        break;
      }
      if (state === 'other') {
        notify('showErrorMessage', `Team plugins: the branch ${branch} of ${url} now holds other commits: nothing more was pushed.`);
        return null;
      }
      pushed = state === 'absent' ? await progress(() => newRepo.pushNew({ run: git, dir: repoDir, url, branch })) : state;
    }
  }

  const check = await sync.checkRemote({ run: git, cwd: storage, repoUrl: url, idleMs: sync.CHECK_IDLE_MS });
  const entry = newRepo.repositoryEntry(url, branch, check);
  for (;;) {
    try {
      await addRepositoryEntry(entry);
      break;
    } catch (err) {
      const choice = await ui.showErrorMessage(
        `Team plugins: pushed ${url}, but could not add it to your repositories: ${err.message}`,
        'Try again',
      );
      if (choice !== 'Try again') {
        return null;
      }
    }
  }
  const count = plan.items.length + plan.servers.length;
  log(`created the team repository ${url} (${branch}) with ${count} items`);
  const text =
    `Team plugins: created ${url} with the plugin ${name} (${count} items). It is being cloned. Your originals are still in your projects: ` +
    "replace them with the plugin so the agent doesn't read each item twice, or keep them and tick the plugin later in the Team Plugins view.";
  return () =>
    ui.showInformationMessage(text, 'Replace the originals', 'Keep them').then((choice) =>
      choice === 'Replace the originals' ? replaceOriginals({ groups, choices, dropped, plan, url, pluginName: name, head: committed.head }) : undefined,
    );
}

function waitStep() {
  return new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
}

// The plugin of the new repository once it is cloned and holds every imported item (null after the wait).
async function waitForNewPlugin({ url, pluginName, plan }) {
  const wanted = [
    ...plan.items.map((i) => ({ kind: i.kind, name: i.name })),
    ...plan.servers.map((s) => ({ kind: 'mcp', name: s.name })),
  ];
  const end = Date.now() + PLUGIN_WAIT_MS;
  for (;;) {
    const d = listConfigured().find((x) => x.normalized === normalizeUrl(url));
    const plugin = d && catalog.plugins.find((p) => p.repoKey === d.key && p.pluginName === pluginName);
    if (plugin && wanted.every((w) => plugin.children.some((c) => c.kind === w.kind && c.name === w.name))) {
      return plugin;
    }
    if (Date.now() >= end) {
      return null;
    }
    await waitStep();
  }
}

async function waitForRegistration(name) {
  const end = Date.now() + REGISTER_WAIT_MS;
  while (!(registrar && registrar.current.has(name))) {
    if (Date.now() >= end) {
      return false;
    }
    await waitStep();
  }
  return true;
}

// Removes the servers of `servers` (scanned copies of one mcp.json) whose entry still has the fingerprint the scan
// read, in the same read that prepares the edit: backs the file up first, then replaces it atomically, keeping its
// mode. -> { removed: [original], left: [original], reason?, failed? } (failed: a write failed, the file is untouched).
function removeServersFromFile(file, servers, backupDir, number) {
  const none = (reason, failed = false) => ({ removed: [], left: servers, reason, failed });
  try {
    if (fs.lstatSync(file).isSymbolicLink()) {
      return none('a link');
    }
    const text = fs.readFileSync(file, 'utf8');
    const same = servers.filter((o) => newRepo.serverKeyIn(text, o.serverName) === o.copy.originalKey);
    const left = servers.filter((o) => !same.includes(o));
    if (same.length === 0) {
      return none('changed since the preview');
    }
    const result = newRepo.removeServers(
      text,
      same.map((o) => o.serverName),
    );
    if (result.error) {
      return none(result.error);
    }
    fs.mkdirSync(backupDir, { recursive: true });
    const backup = path.join(backupDir, `${number}-mcp.json`);
    fs.writeFileSync(backup, text, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(`${backup}.source`, file, { flag: 'wx', mode: 0o600 });
    log(`backed up ${file} to ${backup}`);
    if (fs.readFileSync(file, 'utf8') !== text) {
      return none('changed while replacing');
    }
    const mode = fs.statSync(file).mode & 0o777;
    const temporary = `${file}.team-plugins-${process.pid}.tmp`;
    let created = false;
    try {
      fs.writeFileSync(temporary, result.text, { flag: 'wx', mode });
      created = true;
      fs.chmodSync(temporary, mode); // the umask may have narrowed or the platform ignored the mode
      fs.renameSync(temporary, file);
    } catch (err) {
      if (created) {
        try {
          fs.rmSync(temporary, { force: true });
        } catch {
          // nothing more to clean up
        }
      }
      return none(`could not write it: ${err.message}`, true);
    }
    return { removed: same, left };
  } catch (err) {
    return none(err.code || 'unreadable');
  }
}

// Replace the originals: after the new plugin is cloned and registered, moves the originals the user ticks to the trash
// and removes the imported MCP servers from their mcp.json (backed up first).
async function replaceOriginals({ groups, choices, dropped, plan, url, pluginName, head }) {
  const found = newRepo.originalsOf(groups, choices, { dropped });
  for (const o of found) {
    if (o.src) {
      o.uri = vscode.Uri.joinPath(o.source.uri, ...o.rel.split('/'));
    }
  }
  const items = [];
  let section = null;
  for (const original of found) {
    if (original.sourceLabel !== section) {
      section = original.sourceLabel;
      items.push({ kind: vscode.QuickPickItemKind.Separator, label: section });
    }
    items.push({
      label: original.where,
      description: `${authoring.KINDS[original.kind].label} ${original.name}${original.reason ? ` · ${original.reason}` : ''}`,
      picked: original.picked,
      original,
    });
  }
  const picked = await ui.showQuickPick(items, {
    canPickMany: true,
    ignoreFocusOut: true,
    placeHolder: 'Originals to replace with the plugin (a project file tracked by git is a change to commit there)',
  });
  if (!picked || picked.length === 0) {
    return;
  }
  const chosen = picked.map((p) => p.original);
  const remote = Boolean(vscode.env.remoteName);
  if (remote) {
    const list = chosen.map((o) => o.src || o.file).join('\n');
    const choice = await ui.showWarningMessage(
      `Delete the ${chosen.length} originals for good?`,
      { modal: true, detail: `This remote window has no trash: files can't be recovered. The plugin keeps its copies.\n\n${list}` },
      'Delete',
    );
    if (choice !== 'Delete') {
      return;
    }
  }
  const unsavedIn = (original) => hasUnsavedDocument(original.src || original.file, Boolean(original.src));
  // checked before anything is ticked, and again right before each original is touched
  const movable = (original) => {
    if (!newRepo.stillSame(original.copy) || unsavedIn(original)) {
      return false;
    }
    return inside(realPathOr(original.source.root), realPathOr(original.src || original.file));
  };
  if (!chosen.some(movable)) {
    notify(
      'showInformationMessage',
      'Team plugins: nothing was replaced: every original you ticked changed since the preview, has unsaved edits, or moved.',
    );
    return;
  }
  const plugin = await waitForNewPlugin({ url, pluginName, plan });
  if (!plugin) {
    notify(
      'showInformationMessage',
      `Team plugins: the new repository is not cloned yet, so nothing was replaced: tick ${pluginName} in the Team Plugins view once it shows, and remove the originals yourself.`,
    );
    return;
  }
  // Cursor must load the same plugin that was pushed before we remove the originals.
  const d = listConfigured().find((x) => x.normalized === normalizeUrl(url));
  const run = makeGit(gitPath());
  const folder = path.relative(d.dir, plugin.dir).split(path.sep).join('/');
  const same = await newRepo.checkReplacementPlugin({ run, dir: d.dir, folder, head });
  if (same.code !== 0) {
    log(`replace the originals: the clone of ${url} does not hold ${head} with ${folder} unchanged (${same.stderr || 'differs'})`);
    notify(
      'showInformationMessage',
      `Team plugins: ${pluginName} changed in the repository since you pushed it, so nothing was replaced: check it, then remove the originals yourself.`,
    );
    return;
  }
  await enableNew(plugin.name);
  if (!(await waitForRegistration(plugin.name))) {
    notify('showErrorMessage', `Team plugins: ${plugin.name} was not registered, so nothing was replaced: see the log.`);
    return;
  }
  const left = [];
  let removed = 0;
  const variables = new Set();
  const byFile = new Map();
  const outcome = await originals.removeOriginals(
    chosen.filter((o) => o.src),
    { recheck: movable, remove: (o) => trashOriginal(o.uri, o.src, remote) },
  );
  removed += outcome.removed.length;
  left.push(...outcome.left.map((o) => o.where));
  for (const { entry, error } of outcome.failed) {
    notify('showErrorMessage', removeFailedMessage(entry.src, remote, error));
  }
  for (const original of chosen.filter((o) => !o.src)) {
    if (!movable(original)) {
      left.push(original.where);
    } else {
      if (!byFile.has(original.file)) {
        byFile.set(original.file, []);
      }
      byFile.get(original.file).push(original);
    }
  }
  const backupDir = path.join(storage, 'replaced-originals', `${Date.now()}-${process.pid}`);
  let backedUp = false;
  let number = 0;
  for (const [file, list] of byFile) {
    const result = removeServersFromFile(file, list, backupDir, ++number);
    removed += result.removed.length;
    if (result.removed.length > 0) {
      backedUp = true;
    }
    for (const o of result.removed) {
      o.replaced.forEach((v) => variables.add(v));
    }
    if (result.left.length > 0) {
      if (result.failed) {
        notify('showErrorMessage', `Team plugins: ${file}: ${result.reason}`);
      }
      log(`left ${result.left.map((o) => o.serverName).join(', ')} in ${file}: ${result.reason || 'changed since the preview'}`);
      left.push(...result.left.map((o) => o.where));
    }
  }
  let message = `Team plugins: replaced ${removed} original${removed === 1 ? '' : 's'} with the plugin ${plugin.name}.`;
  if (left.length > 0) {
    message += ` Left in place: ${left.join(', ')} (changed since the preview, unsaved edits, or moved).`;
  }
  if (variables.size > 0) {
    message += ` Set these environment variables, then restart Cursor: ${[...variables].join(', ')}.`;
  }
  if (backedUp) {
    message += ` The edited mcp.json files are backed up in ${backupDir}.`;
  }
  notify('showInformationMessage', message);
}

// The Check git command. `teamPlugins.gitReady` completes the walkthrough's first step: only this command sets it,
// never the activation (Cursor never completes a step whose context key is already true when it registers the
// walkthrough). Returns the promise of the message chain so that a scenario can wait for it.
async function checkGitCommand() {
  try {
    const gp = gitPath();
    // `storage` is not inside a repository, so `git config --get` reads the user's global and system values.
    const result = await checkGit({ run: makeGit(gp), cwd: storage });
    lastGitCheck = result;
    log(`git check: ${result.status}${result.version ? ' ' + result.version : ''}${result.error ? ': ' + result.error : ''}`);
    await vscode.commands.executeCommand('setContext', 'teamPlugins.gitReady', result.status === 'ok');
    const m = gitCheckMessage(result, { gitPath: gp, machine: remoteMachine() });
    const show = { info: 'showInformationMessage', warning: 'showWarningMessage', error: 'showErrorMessage' }[m.level];
    const buttons = m.actions.includes('downloadGit') ? ['Download git'] : [];
    return ui[show](`Team plugins: ${m.message}`, ...buttons).then((choice) =>
      choice === 'Download git' ? ui.openExternal(DOWNLOAD_URL) : undefined,
    );
  } catch (err) {
    log(`git check failed: ${err.stack || err.message}`);
    ui.showErrorMessage(`Team plugins: cannot run git: ${err.message}`);
    return undefined;
  }
}

function registerCommands(context) {
  const reg = (id, fn) =>
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args) => {
        try {
          return await fn(...args);
        } catch (err) {
          ui.showErrorMessage(`Team plugins: ${err?.message || String(err)}`);
          return undefined;
        }
      }),
    );

  reg('teamPlugins.syncNow', () => refresh({ sync: true, userInitiated: true }));
  reg('teamPlugins.openRepo', async (arg) => {
    if (listConfigured().length === 0) {
      ui.showInformationMessage('No repository configured.');
      return;
    }
    const d = await pickRepo(arg, { filter: (x) => !x.duplicateOf, placeHolder: 'Repository to open' });
    if (d) {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(d.dir), { forceNewWindow: true });
    }
  });
  reg('teamPlugins.openView', openView);
  reg('teamPlugins.showLog', () => output.show());
  reg('teamPlugins.checkGit', checkGitCommand);
  reg('teamPlugins.getStarted', () =>
    vscode.commands.executeCommand(
      'workbench.action.openWalkthrough',
      {
        category: `${context.extension.id}#${WALKTHROUGH_ID}`,
        step: `${context.extension.id}#${WALKTHROUGH_ID}#checkGit`,
      },
      false,
    ),
  );
  reg('teamPlugins.addRepository', async () => {
    const value = await ui.showInputBox({
      prompt: 'Git URL of a team plugins repository',
      ignoreFocusOut: true,
      validateInput: (v) => repoUrlError(v) || null,
    });
    if (value !== undefined && !repoUrlError(value)) {
      const url = value.trim();
      const normalized = normalizeUrl(url);
      pendingPresets.set(normalized, { preset: '', synced: false });
      try {
        if (!(await addRepositoryEntry({ url }))) {
          pendingPresets.delete(normalized);
        }
      } catch (err) {
        pendingPresets.delete(normalized);
        throw err;
      }
    }
  });
  reg('teamPlugins.addLocalRepository', addLocalRepositoryCommand);
  reg('teamPlugins.trySample', trySampleCommand);
  reg('teamPlugins.openSampleProject', openSampleProjectCommand);
  reg('teamPlugins.copyInviteLink', (arg) => copyInviteLinkCommand(arg, context));
  reg('teamPlugins.applyPreset', applyPresetCommand);
  reg('teamPlugins.savePreset', savePresetCommand);
  reg('teamPlugins.removePreset', removePresetCommand);
  reg('teamPlugins.removeRepository', removeRepositoryCommand);
  reg('teamPlugins.switchBranch', switchBranchCommand);
  reg('teamPlugins.useGlobalBranch', useGlobalBranchCommand);
  reg('teamPlugins.addProjectRepository', (node) =>
    node && node.url ? addRepositoryEntry({ url: node.url }) : undefined,
  );
  reg('teamPlugins.enableInProject', (node) => enableInProjectCommand(node));
  reg('teamPlugins.disableInProject', (node) => disableInProjectCommand(node));
  reg('teamPlugins.useProjectDefault', (node) => useProjectDefaultCommand(node));
  reg('teamPlugins.openItem', async (node) => {
    if (node && node.file) {
      const found = updateItemOf(node);
      const fileOf = skillFileOf(node);
      // like the Explorer's single click: a preview that leaves the focus in the view, so F2 still renames the row
      const editor = await vscode.window.showTextDocument(vscode.Uri.file(node.file), { preview: true, preserveFocus: true });
      if (fileOf) {
        await markFilesSeen(fileOf.d, fileOf.u, fileOf.item, [fileOf.rel]); // a file marks only itself
      } else if (found && found.u.marks.has(found.item.id)) {
        // opening an item counts as seeing it; an updated skill with file marks only has its SKILL.md seen
        if (found.u.files?.get(found.item.id)) {
          await markFilesSeen(found.d, found.u, found.item, ['SKILL.md']);
        } else {
          await markItemsSeen(found.d, found.u, [found.item]);
        }
      }
      return editor;
    }
    return undefined;
  });
  reg('teamPlugins.whatChanged', whatChangedCommand);
  reg('teamPlugins.showChanges', showChangesCommand);
  reg('teamPlugins.discardLocalChanges', async (arg) => {
    if (!listConfigured().some(isManaged)) {
      ui.showInformationMessage(NO_CLONE);
      return;
    }
    const flushed = await flushPartials();
    await refreshChanges();
    const discardFlushOpts = { action: 'discard local changes', allowConflicts: true };
    const d = await pickRepo(arg, {
      filter: (r) => hasWork(r) || Boolean(flushBlockMessage(flushed?.repos?.get(r.key), discardFlushOpts)),
      placeHolder: 'Repository whose local changes to discard',
    });
    if (!d) {
      ui.showInformationMessage('Nothing to discard.');
      return;
    }
    if (d.kind !== 'managed') {
      ui.showInformationMessage(NO_CLONE);
      return;
    }
    if (!ensureFlushed(flushed, d.key, discardFlushOpts)) {
      return;
    }
    const s = stateOf(d.key);
    if (changesUnreadable(s, d)) {
      return;
    }
    if (!hasChanges(s)) {
      ui.showInformationMessage('Nothing to discard.');
      return;
    }
    const { changes } = s;
    const listed = changes.files.slice(0, 10).map((f) => `${f.status} ${f.path}`);
    let detail = `These are deleted:\n${listed.join('\n')}`;
    if (changes.files.length > 10) {
      detail += `\n… and ${changes.files.length - 10} more`;
    }
    if (changes.ahead > 0) {
      detail += `\n${changes.ahead} unpushed commit(s)`;
    }
    const checkout = { run: makeGit(gitPath()), managedRepo: d.dir, lockFile: d.lockFile, log };
    const prepared = await enqueue(() => sync.prepareDiscard(checkout));
    if (!prepared.ok) {
      if (prepared.busy) {
        ui.showWarningMessage(BUSY_TEXT);
      } else {
        ui.showErrorMessage(`Team plugins: ${prepared.message}`);
      }
      return;
    }
    const choice = await ui.showWarningMessage(
      `Discard all local changes in the managed clone of ${labelOf(d)}?`,
      { modal: true, detail },
      'Discard',
    );
    if (choice !== 'Discard') {
      return;
    }
    const result = await enqueue(() => sync.discardLocalChanges({
      ...checkout,
      candidate: prepared.candidate,
      onReset: () => resetPartialCopies(d.key),
    }));
    log(`discard local changes of ${labelOf(d)}: ${result.message}`);
    if (result.busy) {
      ui.showWarningMessage(BUSY_TEXT);
    } else if (!result.ok) {
      ui.showErrorMessage(`Team plugins: ${result.message}`);
    } else {
      stateOf(d.key).announcePauses = true; // the clone moved to the team's version
    }
    await refresh({ sync: true, userInitiated: true, keys: new Set([d.key]) });
  });
  reg('teamPlugins.newPlugin', newPluginCommand);
  reg('teamPlugins.newSkill', (node) => newItemCommand('skill', node));
  reg('teamPlugins.newRule', (node) => newItemCommand('rule', node));
  reg('teamPlugins.newCommand', (node) => newItemCommand('command', node));
  reg('teamPlugins.newAgent', (node) => newItemCommand('agent', node));
  reg('teamPlugins.newMcpServer', (node) => newItemCommand('mcp', node));
  reg('teamPlugins.moveDraft', moveDraftCommand);
  reg('teamPlugins.rename', renameCommand);
  reg('teamPlugins.shareWithTeam', shareCommand);
  reg('teamPlugins.refreshOutside', () => outsideProvider.refresh());
  reg('teamPlugins.openOutside', (id) => outsideProvider.open(id));
  reg('teamPlugins.createTeamRepository', createTeamRepositoryCommand);
  reg('teamPlugins.commitAndPush', commitAndPushCommand);
  reg('teamPlugins.pushToBranch', pushToBranchCommand);
  reg('teamPlugins.mergeDefault', mergeDefaultCommand);
  reg('teamPlugins.openPullRequest', openPullRequestCommand);
  reg('teamPlugins.openChange', openChangeCommand);
  reg('teamPlugins.openConflict', openConflictCommand);
  reg('teamPlugins.keepRepositoryVersion', (node) => resolveConflictCommand(node, 'source'));
  reg('teamPlugins.keepCopyVersion', (node) => resolveConflictCommand(node, 'copy'));
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(READONLY_SCHEME, {
      provideTextDocumentContent(uri) {
        try {
          const file = path.resolve(decodeURIComponent(uri.query));
          // only a file that Create team repository showed in this window, never any path a URI names
          return readonlyFiles.has(file) ? fs.readFileSync(file, 'utf8') : '';
        } catch {
          return '';
        }
      },
    }),
  );
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(GIT_SCHEME, {
      async provideTextDocumentContent(uri) {
        try {
          const request = JSON.parse(decodeURIComponent(uri.query));
          const d =
            request && typeof request.repo === 'string' && request.repo
              ? listConfigured().find((x) => (isManaged(x) || (x.kind === 'local' && !x.duplicateOf)) && samePath(x.dir, request.repo))
              : undefined;
          if (!d) {
            return '';
          }
          const args = sync.revFileArgs(request, d.dir);
          if (!args) {
            return '';
          }
          const r = await makeGit(gitPath())(args, d.dir, undefined, { trim: false });
          if (r.code !== 0) {
            return '';
          }
          // an MCP server's diff shows its entry alone, not the whole file
          return typeof request.server === 'string' ? updates.serverText(r.stdout, request.server) : r.stdout;
        } catch {
          return '';
        }
      },
    }),
  );
}

// ---- local changes: diff, commit and push ------------------------------------------------------------------------

const GIT_SCHEME = 'team-plugins-git';
const NOT_MANAGED = 'With a local clone, commit and push with your own git tools.';
const NO_CLONE = 'There is no managed clone: a local clone is never changed by this extension.';

// server: the name of an MCP server, when the document is that server's entry in the MCP file `file`.
function gitUri(repo, rev, file, server) {
  const request = server === undefined ? { repo, rev, path: file } : { repo, rev, path: file, server };
  return vscode.Uri.from({
    scheme: GIT_SCHEME,
    path: `/${file}`,
    query: encodeURIComponent(JSON.stringify(request)),
  });
}

async function openChangeCommand(node) {
  const d = repoFromArg(node);
  if (!node || !node.path || !d || d.kind !== 'managed') {
    return;
  }
  const isNew = node.status === 'added' || node.status === 'untracked';
  const left = gitUri(d.dir, isNew ? '' : 'HEAD', node.from || node.path);
  const right = node.status === 'deleted' ? gitUri(d.dir, '', node.path) : vscode.Uri.file(path.join(d.dir, node.path));
  await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(node.path)} (team ↔ yours)`);
}

// ---- partial-copy conflicts --------------------------------------------------------------------------------------------

async function openConflictCommand(node) {
  if (!node || !node.rel) {
    return;
  }
  const entry = [...partialCopies.values()].find((e) => e.holder === node.holder);
  const copy = entry?.plugin.managed ? 'plugin copy' : 'partial copy';
  const side = (file) => (fs.existsSync(file) ? vscode.Uri.file(file) : gitUri('', '', node.rel));
  await vscode.commands.executeCommand(
    'vscode.diff',
    side(node.source),
    side(node.copy),
    `${path.basename(node.rel)} (repository ↔ ${copy})`,
  );
}

async function resolveConflictCommand(node, keep) {
  if (!node || !node.rel) {
    return;
  }
  const shownEntry = [...partialCopies.values()].find((e) => e.holder === node.holder);
  if (!shownEntry) {
    log(`conflict no longer tracked: ${node.rel}`);
    return;
  }
  // the versions the user is about to choose between: the choice is applied only if both are still these
  let shown;
  try {
    shown = conflictVersions(shownEntry.plugin, shownEntry.holder, node.rel);
  } catch (err) {
    ui.showErrorMessage(`Team plugins: ${err.message}`);
    return;
  }
  const copy = shownEntry.plugin.managed ? 'plugin copy' : 'partial copy';
  const [message, detail, button] =
    keep === 'source'
      ? [`Keep the repository version of ${node.plugin}/${node.rel}?`, `The ${copy}'s version is replaced.`, 'Keep repository version']
      : [`Keep the ${copy} version of ${node.plugin}/${node.rel}?`, "The repository's version is replaced.", 'Keep copy version'];
  const choice = await ui.showWarningMessage(message, { modal: true, detail }, button);
  if (choice !== button) {
    return;
  }
  await enqueue(async () => {
    try {
      // a commit made in a terminal outdates the plan; `shown` still guards the choice
      if (shownEntry.plugin.managed) {
        await applyIfStale();
      }
      const entry = [...partialCopies.values()].find((e) => e.holder === node.holder);
      if (!entry) {
        log(`conflict no longer tracked: ${node.rel}`);
        return;
      }
      if (!(entry.conflicts || []).some((c) => c.rel === node.rel)) {
        ui.showInformationMessage(`${node.plugin}/${node.rel} is no longer in conflict.`);
        return;
      }
      const lockFile = lockOf(entry.plugin.repoKey);
      if (!lockFile) {
        log(`conflict of a repository that is no longer configured: ${node.rel}`);
        return;
      }
      const locked = lock.withLockSync(lockFile, () => {
        if (!entry.plugin.managed && stateOf(entry.plugin.repoKey).link) {
          throw stateOf(entry.plugin.repoKey).link;
        }
        if (entry.plugin.managed) {
          const plan = managedCopyPlans.get(entry.plugin.repoKey);
          checkManagedPlan(plan, copySettings());
          const problem = entryProblem(plan, entry);
          if (problem) {
            throw problem;
          }
        }
        return resolveConflict(entry.plugin, entry.holder, node.rel, keep, shown);
      });
      if (locked.kind === 'busy') {
        ui.showWarningMessage(BUSY_TEXT);
        return;
      }
      const a = locked.value;
      if (a.changed) {
        ui.showWarningMessage(
          `Team plugins: ${node.plugin}/${node.rel} changed since you chose (another window resolved it, or a side was edited again): nothing was replaced.`,
        );
        await syncPartials();
        return;
      }
      logCopyActions(entry.plugin, [a]);
      entry.conflicts = (entry.conflicts || []).filter((c) => c.rel !== node.rel);
      updateConflicts();
      await refreshChanges();
      updateStatus();
    } catch (err) {
      if (err.code === 'ESTALECOPY') {
        debouncedApply();
      }
      ui.showErrorMessage(`Team plugins: ${err.message}`);
    }
  });
}

function askCommitMessage(d) {
  return ui.showInputBox({
    prompt: `Commit message for your changes to ${labelOf(d)}`,
    placeHolder: 'Update the review skill',
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? null : 'Enter a commit message'),
  });
}

// Opens the hosting service's new pull request page of a pushed branch (result.pullRequest of createBranch).
function openPullRequest(result) {
  return ui.openExternal(result.pullRequest.url);
}

// Tells that createBranch pushed the changes to a new branch that the repository now follows (fire and forget).
// openPage: open the pull request page at once (the user chose Open a pull request).
function reportPushedBranch(result, d, openPage, { inProject = false, stillPinnedInProject = '' } = {}) {
  const branch = result.branch;
  const label = labelOf(d);
  const page = result.pullRequest;
  const into = page && page.target ? ` into ${page.target}` : '';
  const mergeText = `git fetch origin && git merge origin/${branch}`;
  const merge = `git fetch origin\ngit merge origin/${branch}`;
  const followedText = inProject
    ? `${label} now pins it in this project (.vscode/settings.json)`
    : stillPinnedInProject
      ? `${label} now follows it globally (this project still pins ${stillPinnedInProject} in .vscode/settings.json)`
      : `${label} now follows it in every Cursor window`;
  if (page) {
    log(`pull request page for ${branch}: ${page.url}`);
  }
  let text;
  let buttons;
  if (openPage && page) {
    openPullRequest(result);
    text = `Pushed your changes to branch ${branch} and opened the page to propose them as a pull request${into}. ${
      inProject
        ? `${label} now pins ${branch} in this project (.vscode/settings.json).`
        : stillPinnedInProject
          ? `${label} now follows ${branch} globally (this project still pins ${stillPinnedInProject} in .vscode/settings.json).`
          : `${label} now follows ${branch} in every Cursor window.`
    }`;
    buttons = ['Open pull request', 'Copy merge commands'];
  } else if (page) {
    text = `Pushed your changes to branch ${branch}: ${followedText}. Open a pull request to have them reviewed and merged${into}, or merge it in your own clone: ${mergeText}`;
    buttons = ['Open pull request', 'Copy merge commands'];
  } else {
    text = `Pushed your changes to branch ${branch}: ${followedText}. Open a pull request from it on the hosting service, or merge it in your own clone: ${mergeText}`;
    buttons = ['Copy merge commands'];
  }
  ui.showInformationMessage(text, ...buttons)
    .then((choice) => {
      if (choice === 'Open pull request') {
        return openPullRequest(result);
      }
      return choice === 'Copy merge commands' ? vscode.env.clipboard.writeText(merge) : undefined;
    })
    .then(undefined, (err) => log(`branch action failed: ${err.message}`));
}

// Shows the outcome of commitAndPush on the repository d.
function reportContribution(result, nothingText, d) {
  switch (result.kind) {
    case 'pushed':
      ui.showInformationMessage(
        `Pushed ${String(result.head).slice(0, 7)} to ${result.branch}: the team gets it at their next sync.`,
      );
      break;
    case 'nothing':
      ui.showInformationMessage(nothingText);
      break;
    case 'busy':
      ui.showWarningMessage(BUSY_TEXT);
      break;
    case 'conflict':
      ui
        .showWarningMessage(
          `Your commit conflicts with team changes in ${result.files.join(', ')}. It is kept in the managed clone but not pushed.`,
          'Push to a new branch…',
          'Open repository folder',
        )
        .then((choice) => {
          if (choice === 'Push to a new branch…') {
            return vscode.commands.executeCommand('teamPlugins.pushToBranch', { repo: d.key });
          }
          if (choice === 'Open repository folder') {
            return vscode.commands.executeCommand('teamPlugins.openRepo', { repo: d.key });
          }
          return undefined;
        })
        .then(undefined, (err) => log(`conflict action failed: ${err.message}`));
      break;
    default:
      showRemoteError(result, d);
      break;
  }
}

// The managed repository a commit or push is for: the one invoked on, the only one with changes, or the user's pick.
// Flushes the partial copies first, so that the changes include the edits still waiting for the watcher.
async function pickToContribute(arg, { placeHolder, nothingText }) {
  if (!listConfigured().some(isManaged)) {
    ui.showInformationMessage(NOT_MANAGED);
    return undefined;
  }
  const flushed = await flushPartials();
  await refreshChanges();
  const contributeFlushOpts = { action: 'commit and push' };
  const d = await pickRepo(arg, {
    filter: (r) => hasWork(r) || Boolean(flushBlockMessage(flushed?.repos?.get(r.key), contributeFlushOpts)),
    placeHolder,
  });
  if (!d) {
    ui.showInformationMessage(nothingText);
    return undefined;
  }
  if (d.kind !== 'managed') {
    ui.showInformationMessage(NOT_MANAGED);
    return undefined;
  }
  if (!ensureFlushed(flushed, d.key, contributeFlushOpts)) {
    return undefined;
  }
  const s = stateOf(d.key);
  if (changesUnreadable(s, d)) {
    return undefined;
  }
  if (!hasChanges(s)) {
    ui.showInformationMessage(nothingText);
    return undefined;
  }
  return d;
}

// The text of a small file, null when it is missing, a folder, over 1 MB or binary (a NUL in its first 8000 bytes).
function readSmallText(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) {
      return null;
    }
    const text = fs.readFileSync(file, 'utf8');
    return text.slice(0, 8000).includes('\0') ? null : text;
  } catch {
    return null;
  }
}

// Before a push: checks the plugins the push changes (lib/checks.js). Returns { ok, key, tree, approved }.
// "Open files" opens the files of the problems and stops.
async function confirmChecks(d, precomputed = null) {
  if (precomputed && precomputed.error) {
    log(`check before pushing ${labelOf(d)}: ${precomputed.error}`);
    const choice = await ui.showWarningMessage(
      `The check before pushing failed: ${precomputed.error}`,
      { modal: true },
      'Push anyway',
    );
    const ok = choice === 'Push anyway';
    return { ok, key: '', tree: '', approved: ok, checkFailedApproved: ok };
  }
  let problems;
  const tree = (precomputed && precomputed.tree) || '';
  if (precomputed && Array.isArray(precomputed.problems)) {
    problems = precomputed.problems;
  } else {
    try {
      const collectChangedPaths = testChangedPaths || sync.changedPaths;
      const changed = await collectChangedPaths({ run: makeGit(gitPath()), repo: d.dir });
      problems = checks.pushProblems({ catalog: readCatalog(d.dir), repoDir: d.dir, changed, readFile: readSmallText });
    } catch (err) {
      log(`check before pushing ${labelOf(d)}: ${err.message}`);
      const choice = await ui.showWarningMessage(
        `The check before pushing failed: ${err.message}`,
        { modal: true },
        'Push anyway',
      );
      const ok = choice === 'Push anyway';
      return { ok, key: '', tree: '', approved: ok, checkFailedApproved: ok };
    }
  }
  if (problems.length === 0) {
    return { ok: true, key: '', tree, approved: false, checkFailedApproved: false };
  }
  const key = (precomputed && precomputed.key) || checks.problemsKey(problems);
  log(`check before pushing ${labelOf(d)}: ${problems.length} problem(s)`);
  const shown = (p) => (p.file ? path.relative(d.dir, p.file).split(path.sep).join('/') : '(repository)');
  for (const p of problems) {
    log(`  ${shown(p)}${p.line > 0 ? `:${p.line}` : ''}: ${p.message}`);
  }
  const lines = problems.slice(0, 10).map((p) => `${shown(p)}${p.line > 0 ? `:${p.line}` : ''}: ${p.message}`);
  if (problems.length > 10) {
    lines.push(`and ${problems.length - 10} more`);
  }
  const choice = await ui.showWarningMessage(
    `${problems.length} problem(s) in your changes to ${labelOf(d)}: Cursor drops or misreads these files, for you and for every teammate who gets them.`,
    { modal: true, detail: lines.join('\n') },
    'Push anyway',
    'Open files',
  );
  if (choice === 'Push anyway') {
    return { ok: true, key, tree, approved: true };
  }
  if (choice === 'Open files') {
    const first = new Map();
    for (const p of problems) {
      if (p.file && !first.has(p.file) && fs.existsSync(p.file)) {
        first.set(p.file, p.line);
      }
    }
    for (const [file, line] of [...first].slice(0, 10)) {
      try {
        const row = Math.max(line, 1) - 1;
        await vscode.window.showTextDocument(vscode.Uri.file(file), {
          preview: false,
          selection: new vscode.Range(row, 0, row, 0),
        });
      } catch (err) {
        log(`cannot open ${file}: ${err.message}`);
      }
    }
  }
  return { ok: false, key, tree, approved: false };
}

function makeBeforeCommit(getChecked) {
  return async ({ git, repo, tree, changed }) => {
    const checked = getChecked();
    let problems;
    try {
      const effectiveChanged = testChangedPaths ? await testChangedPaths({ run: git, repo }) : changed;
      problems = checks.pushProblems({
        catalog: readCatalog(repo),
        repoDir: repo,
        changed: effectiveChanged,
        readFile: readSmallText,
      });
    } catch (err) {
      if (checked && checked.checkFailedApproved) {
        return { ok: true };
      }
      return { ok: false, message: err.message };
    }
    const key = checks.problemsKey(problems);
    if (problems.length === 0) {
      return { ok: true };
    }
    if (checked && checked.approved && key === checked.key && (!checked.tree || tree === checked.tree)) {
      return { ok: true };
    }
    return { ok: false, problems, key, tree };
  };
}

async function commitAndPushCommand(arg) {
  const d = await pickToContribute(arg, {
    placeHolder: 'Repository to commit and push',
    nothingText: 'Nothing to commit or push.',
  });
  if (!d) {
    return;
  }
  let checked = await confirmChecks(d);
  if (!checked.ok) {
    return;
  }
  const { changes } = stateOf(d.key);
  let message = '';
  if (changes.files.length > 0) {
    const typed = await askCommitMessage(d);
    if (typed === undefined) {
      return;
    }
    message = typed.trim();
  } else {
    const choice = await ui.showWarningMessage(
      `Push ${changes.ahead} unpushed commit(s) of ${labelOf(d)} to the team?`,
      { modal: true },
      'Push',
    );
    if (choice !== 'Push') {
      return;
    }
  }
  let result;
  for (let attempt = 0; attempt < 3; attempt++) {
    result = await enqueue(() =>
      vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Team plugins: committing and pushing…' },
        () =>
          contribute.commitAndPush({
            run: makeGit(gitPath()),
            repo: d.dir,
            message,
            lockFile: d.lockFile,
            stateFile: d.stateFile,
            repoUrl: d.url,
            expectedBranch: d.projectBranch || d.branch,
            beforeCommit: makeBeforeCommit(() => checked),
            workRoot: path.join(storage, 'incoming'),
            log,
          }),
      ),
    );
    if (result.kind !== 'checksChanged') {
      break;
    }
    if (attempt === 2) {
      break;
    }
    checked = await confirmChecks(
      d,
      result.message
        ? { error: result.message }
        : Array.isArray(result.problems)
          ? { problems: result.problems, key: result.key, tree: result.tree }
          : null,
    );
    if (!checked.ok) {
      return;
    }
  }
  if (result.kind === 'checksChanged') {
    ui.showErrorMessage(
      result.message
        ? `Team plugins: the check before pushing failed: ${result.message}`
        : `Team plugins: files in ${labelOf(d)} kept changing during validation. Save your edits and try again.`,
    );
    return;
  }
  reportContribution(result, 'Nothing to commit or push.', d);
  stateOf(d.key).announcePauses = true; // the push may have brought the team's commits into the clone
  await refresh({ sync: false });
}

async function pushToBranchCommand(arg) {
  const wantsPage = !!(arg && arg.openPullRequest);
  // given a managed repository (a button, a menu), the flow reads its changes itself: a clean clone (another name after
  // a refused Create new branch) or commits whose upstream was pruned never read as "Nothing to push"
  const given = repoFromArg(arg);
  const d =
    given && isManaged(given)
      ? given
      : await pickToContribute(arg, { placeHolder: 'Repository to push to a new branch', nothingText: 'Nothing to push.' });
  if (!d) {
    return;
  }
  await newBranchFlow(d, { run: makeGit(gitPath()), wantsPage });
}

// A managed repository that follows a branch other than the team's known default branch.
function onOtherBranch(d) {
  const def = defaultBranchOf(d);
  return isManaged(d) && !!d.branch && !!def && d.branch !== def;
}

// The repository Merge default branch / Open pull request act on, or undefined (after telling why).
async function pickOtherBranchRepo(arg, placeHolder) {
  const given = repoFromArg(arg);
  if (given ? !onOtherBranch(given) : !listConfigured().some(onOtherBranch)) {
    ui.showInformationMessage("No repository follows a branch other than the team's default branch.");
    return undefined;
  }
  // undefined when the user cancels the pick: nothing to say then
  return given || pickRepo(arg, { filter: onOtherBranch, placeHolder });
}

async function mergeDefaultCommand(arg) {
  const d = await pickOtherBranchRepo(arg, 'Repository to merge the default branch into');
  if (!d) {
    return;
  }
  const def = defaultBranchOf(d);
  const b = d.branch;
  // edits waiting in partial copies reach the clone, so that the level check sees them
  const flushed = await flushPartials();
  if (!ensureFlushed(flushed, d.key, { action: 'merge the default branch' })) {
    return;
  }
  await refreshChanges();
  const choice = await ui.showWarningMessage(
    `Merge ${def} into ${b} and push ${b}?`,
    {
      modal: true,
      detail: `Brings the team's latest ${def} into ${b} and pushes ${b} to ${d.url}: every Cursor window that follows ${b} gets it at its next sync.`,
    },
    'Merge and push',
  );
  if (choice !== 'Merge and push') {
    return;
  }
  const result = await enqueue(() =>
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Team plugins: merging ${def} into ${b}…` },
      () =>
        contribute.mergeDefault({
          run: makeGit(gitPath()),
          repo: d.dir,
          branch: b,
          defaultBranch: def,
          lockFile: d.lockFile,
          stateFile: d.stateFile,
          repoUrl: d.url,
          workRoot: path.join(storage, 'incoming'),
          log,
        }),
    ),
  );
  reportMerge(result, d, def);
  stateOf(d.key).announcePauses = true; // the merge brought the default branch into the clone
  // Sync around edits saved during the push. If checkout validation found a different revision, leave it for Sync now.
  await refresh(result.cloneBehind && !result.checkoutChanged ? { sync: true, keys: new Set([d.key]) } : { sync: false });
}

// Opens the page that proposes the branch d follows as a pull request into the team's default branch.
async function openPullRequestCommand(arg) {
  const d = await pickOtherBranchRepo(arg, 'Repository to open a pull request for');
  if (!d) {
    return;
  }
  const def = defaultBranchOf(d);
  const page = pullRequestPage({ url: d.url, branch: d.branch, target: def });
  if (!page) {
    ui.showInformationMessage(
      `Open a pull request from ${d.branch} into ${def} on the hosting service of ${d.url}: the extension only knows the page of GitHub, GitLab and Azure DevOps.`,
    );
    return;
  }
  log(`pull request page for ${d.branch}: ${page.url}`);
  await ui.openExternal(page.url);
}

// Shows the outcome of mergeDefault on the repository d (fire and forget).
function reportMerge(result, d, def) {
  const b = d.branch;
  const label = labelOf(d);
  const failed = (err) => log(`merge action failed: ${err.message}`);
  switch (result.kind) {
    case 'merged': {
      const n = result.commits;
      const commits = `${n} commit${n === 1 ? '' : 's'}`;
      const text = result.fastForward
        ? `${b} had nothing of its own: it now points at ${def} (${commits}), pushed. Your other Cursor windows get it at their next sync.`
        : `Merged ${def} into ${b} (${commits}) and pushed ${b}: your other Cursor windows get it at their next sync.`;
      const behindText = result.checkoutChanged
        ? ' The managed checkout or its incoming revision changed during the push. Run Sync now to update this checkout.'
        : result.cloneBehind
          ? ' A file saved in the managed clone during the push was in the way: the clone is synced now, which keeps your edit on top.'
          : '';
      const page = pullRequestPage({ url: d.url, branch: b, target: def });
      ui.showInformationMessage(`${text}${behindText}`, ...(page ? ['Open pull request'] : []))
        .then((choice) => {
          if (choice === 'Open pull request' && page) {
            log(`pull request page for ${b}: ${page.url}`);
            return ui.openExternal(page.url);
          }
          return undefined;
        })
        .then(undefined, failed);
      break;
    }
    case 'upToDate':
      ui.showInformationMessage(`${b} already has everything of ${def}: nothing to merge.`);
      break;
    case 'notLevel':
      if (result.files > 0 || result.ahead > 0) {
        ui.showWarningMessage(
          `${label} has local changes or unpushed commits: Commit and push or discard them first, so the merge doesn't publish them.`,
        );
      } else {
        ui.showWarningMessage(`${b} has new commits on the server: sync first, then merge again.`, 'Sync now')
          .then((choice) => (choice === 'Sync now' ? vscode.commands.executeCommand('teamPlugins.syncNow') : undefined))
          .then(undefined, failed);
      }
      break;
    case 'conflict':
      ui.showWarningMessage(
        `${def} and ${b} change the same lines in ${result.files.join(', ')}: nothing was merged. Merge them by hand in the repository folder (git merge origin/${def}), then Commit and push.`,
        'Open repository folder',
      )
        .then((choice) =>
          choice === 'Open repository folder'
            ? vscode.commands.executeCommand('teamPlugins.openRepo', { repo: d.key })
            : undefined,
        )
        .then(undefined, failed);
      break;
    case 'busy':
      ui.showWarningMessage(BUSY_TEXT);
      break;
    default:
      showRemoteError(result, d);
      break;
  }
}

// The extension of the old publisher declares the same commands and view and registers the same plugins: while it is
// installed this one stays inactive (whichever activates second fails on "command already exists") and asks to
// uninstall it (fire and forget). Returns true when the old extension is installed.
function warnOldExtension() {
  if (!vscode.extensions.getExtension(OLD_EXTENSION_ID)) {
    return false;
  }
  const text = `The old Team plugins extension (${OLD_EXTENSION_ID}) is still installed: both register the same plugins, so the new one stays inactive. Uninstall the old one, then reload the window.`;
  log(text);
  // The extensions view's search can't find it by id (it matches names and descriptions): uninstall it from here.
  ui.showWarningMessage(text, 'Uninstall it')
    .then(async (choice) => {
      if (choice !== 'Uninstall it') {
        return;
      }
      await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', OLD_EXTENSION_ID);
      log(`uninstalled ${OLD_EXTENSION_ID}`);
      const reload = await ui.showInformationMessage(
        `${OLD_EXTENSION_ID} is uninstalled. Reload the window to finish.`,
        'Reload window',
      );
      if (reload === 'Reload window') {
        await vscode.commands.executeCommand('workbench.action.reloadWindow');
      }
    })
    .then(undefined, (err) => {
      log(`old extension uninstall error: ${err.message}`);
      ui.showErrorMessage(
        `Could not uninstall ${OLD_EXTENSION_ID}: ${err.message}. Uninstall "Team plugins" by mg from the Extensions view.`,
      );
    });
  return true;
}

// One checkbox click at a time: each reads the selection after the previous click's settings write.
function queueCheckboxChange(e) {
  checkboxChain = checkboxChain
    .then(() => onCheckboxChange(e))
    .catch((err) => log(`checkbox error: ${err.message}`));
  return checkboxChain;
}

// ---- Test mode (scripts/live-test.js) ---------------------------------------------------------------------------

// The `ui` of Test mode: records every dialog and answers it through the responder, never waiting for anyone.
function makeTestUi() {
  const push = (record) => {
    testCalls.push(record);
    if (testCalls.length > 1000) {
      testCalls.shift();
    }
  };
  const pickLabel = (item) => (typeof item === 'string' ? item : item && item.label);
  const printable = (answer) => {
    if (answer === undefined || answer === null) {
      return null;
    }
    return typeof answer === 'string' ? answer : JSON.stringify(answer);
  };
  // fn(args) -> { record, answer: (the responder's answer) => the value to return }
  const make = (name, prepare) => async (...args) => {
    const prepared = await prepare(args);
    const record = { kind: name, ...prepared.record };
    let answer;
    try {
      answer = await testResponder(record, prepared.args || args);
    } catch (err) {
      record.answer = null;
      record.error = err.message;
      push(record);
      return undefined;
    }
    const value = prepared.answer ? prepared.answer(answer) : answer;
    record.answer = printable(prepared.printable ? prepared.printable(value) : value);
    push(record);
    return value;
  };
  const message = (name) =>
    make(name, (args) => {
      const options = args[1] && typeof args[1] === 'object' && !('title' in args[1]) ? args[1] : null;
      const raw = args.slice(options ? 2 : 1);
      const titles = raw.map((b) => (typeof b === 'string' ? b : b.title));
      return {
        record: {
          message: args[0],
          modal: !!(options && options.modal),
          detail: options && options.detail,
          buttons: titles,
        },
        answer: (answer) => (typeof answer === 'string' ? raw.find((_b, i) => titles[i] === answer) || answer : answer),
        printable: (value) => (value && typeof value === 'object' ? value.title : value),
      };
    });
  return {
    showInformationMessage: message('showInformationMessage'),
    showWarningMessage: message('showWarningMessage'),
    showErrorMessage: message('showErrorMessage'),
    showQuickPick: make('showQuickPick', async (args) => {
      const items = [...(await args[0])];
      const options = args[1];
      return {
        record: {
          placeHolder: options && options.placeHolder,
          items: items.map(pickLabel),
          picked: items.filter((i) => i && i.picked).map(pickLabel),
          canPickMany: !!(options && options.canPickMany),
        },
        args: [items, ...args.slice(1)],
        answer: (answer) => {
          const pick = (a) => (typeof a === 'string' ? items.find((i) => pickLabel(i) === a) || a : a);
          return Array.isArray(answer) ? answer.map(pick) : pick(answer);
        },
        printable: (value) => (Array.isArray(value) ? value.map(pickLabel).join(', ') : pickLabel(value)),
      };
    }),
    showInputBox: make('showInputBox', (args) => {
      const options = args[0] || {};
      return { record: { prompt: options.prompt, placeHolder: options.placeHolder, value: options.value } };
    }),
    showOpenDialog: make('showOpenDialog', (args) => {
      const options = args[0] || {};
      return { record: { title: options.title, openLabel: options.openLabel } };
    }),
    showWorkspaceFolderPick: make('showWorkspaceFolderPick', (args) => {
      const options = args[0] || {};
      return { record: { title: options.title, openLabel: options.openLabel } };
    }),
    openExternal: make('openExternal', (args) => ({ record: { url: args[0] } })),
    writeClipboard: make('writeClipboard', (args) => ({ record: { text: args[0] } })),
    openFolder: make('openFolder', (args) => ({ record: { path: args[0] } })),
  };
}

// Resolves when nothing of the extension is in flight for 300 ms: the serialised queue, the checkbox chain, the
// debounce timers, the watcher restarts and the syncs. The timed ones (offline retry, update timer, keep-alive) are
// ignored. The 300 ms also cover Cursor's watcher, which delivers an event 77-160 ms after the write (request 53).
async function testIdle({ timeoutMs = 30000 } = {}) {
  let quietSince = null;
  let limit;
  const expired = new Promise((_resolve, reject) => {
    limit = setTimeout(() => reject(new Error(`extension not idle after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
  });
  try {
    for (;;) {
      const q = queue;
      const c = checkboxChain;
      await Promise.race([Promise.all([q, c]), expired]);
      const busy =
        knownSources === null ||
        debounceTimer ||
        copyDebounce ||
        treeRestarts > 0 ||
        copyRetry.pending() ||
        treeProvider.showing() ||
        [...repoStates.values()].some((s) => s.syncing) ||
        q !== queue ||
        c !== checkboxChain;
      if (busy) {
        quietSince = null;
      } else if (quietSince === null) {
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= 300) {
        return;
      }
      await Promise.race([new Promise((resolve) => setTimeout(resolve, 50)), expired]);
    }
  } finally {
    clearTimeout(limit);
  }
}

function testTree() {
  const snapshot = (nodes) =>
    nodes.map((node) => {
      const item = treeProvider.getTreeItem(node);
      const box = item.checkboxState;
      const state = box !== null && typeof box === 'object' ? box.state : box;
      return {
        id: item.id,
        label: String(item.label),
        description: item.description,
        tooltip: typeof item.tooltip === 'string' ? item.tooltip : '',
        icon: (item.iconPath && item.iconPath.id) || null,
        checked: box === undefined || box === null ? null : state === vscode.TreeItemCheckboxState.Checked,
        contextValue: item.contextValue,
        children: snapshot(node.children),
      };
    });
  return snapshot(treeProvider.getChildren());
}

function testFindNode(id) {
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.id === id) {
        return node;
      }
      const found = walk(node.children);
      if (found) {
        return found;
      }
    }
    return undefined;
  };
  return walk(treeProvider.getChildren());
}

// What activate returns in Test mode: the members a scenario (test/live/*.live.js) needs and nothing else.
function testHook(context, uriHandler) {
  return {
    calls: () => [...testCalls],
    reveals: () => [...testReveals],
    toggles: () => [...testToggles],
    viewVisible: () => treeView.visible,
    selection: () => treeView.selection.map((n) => n.id),
    refreshDuringReveal: () => {
      testRefreshDuringReveal = true;
    },
    clearCalls: () => {
      testCalls.length = 0;
      testToggles.length = 0;
      testReveals.length = 0;
    },
    respond: (fn) => {
      testResponder = fn || (() => undefined);
    },
    replaceChangedPaths: (fn) => {
      testChangedPaths = fn;
    },
    handleUri: (raw) => uriHandler.handleUri(vscode.Uri.parse(raw)),
    idle: (opts) => testIdle(opts),
    // shorter watcher debounces for the live scenarios (request 53); a timer already running keeps its delay
    debounce: ({ applyMs, copyMs }) => {
      applyDebounceMs = applyMs;
      copyDebounceMs = copyMs;
    },
    // ends this instance so the live runner can start the next scenario in the same extension host (request 52)
    shutdown: async () => {
      await testIdle();
      await deactivate();
      const errors = [];
      for (const d of context.subscriptions.splice(0).reverse()) {
        try {
          d.dispose();
        } catch (err) {
          errors.push(err);
        }
      }
      if (errors.length) {
        throw errors[0];
      }
    },
    tree: () => testTree(),
    outside: () => {
      const snapshot = (nodes) => nodes.map((node) => {
        const item = outsideProvider.getTreeItem(node);
        return {
          id: item.id,
          label: item.label,
          description: item.description,
          tooltip: item.tooltip,
          contextValue: item.contextValue,
          children: snapshot(node.children || []),
        };
      });
      return { scans: outsideProvider.scans, visible: outsideView.visible, nodes: snapshot(outsideProvider.groups) };
    },
    openOutside: (id) => {
      const command = outsideProvider.getTreeItem(outsideProvider.nodes.get(id)).command;
      return vscode.commands.executeCommand(command.command, ...command.arguments);
    },
    shareOutside: (id) => vscode.commands.executeCommand('teamPlugins.shareWithTeam', outsideProvider.nodes.get(id)),
    open: (id) => {
      const node = testFindNode(id);
      const command = node && treeProvider.getTreeItem(node).command;
      if (!command) {
        throw new Error(`tree node ${id} has no command`);
      }
      return vscode.commands.executeCommand(command.command, ...(command.arguments || []));
    },
    check: (id, checked) => {
      const node = testFindNode(id);
      if (!node) {
        throw new Error(`no tree node ${id}`);
      }
      const state = checked ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
      return queueCheckboxChange({ items: [[node, state]] });
    },
    registrations: () => Object.fromEntries(registrar ? registrar.current : []),
    diagnostics: () => {
      const out = {};
      if (diagnostics) {
        diagnostics.forEach((uri, list) => {
          out[uri.fsPath] = list.map((d) => ({
            line: d.range.start.line + 1,
            severity: d.severity === vscode.DiagnosticSeverity.Error ? 'error' : 'warning',
            message: d.message,
          }));
        });
      }
      return out;
    },
    decoration: (key, rel) => {
      const d = projectDecorations.provideFileDecoration(rel === undefined ? itemUri(key) : fileUri(key, rel));
      return d ? { badge: d.badge, tooltip: d.tooltip, color: d.color && d.color.id } : null;
    },
    rowColor: (id) => {
      const uri = treeProvider.getTreeItem(testFindNode(id)).resourceUri;
      const d = uri && projectDecorations.provideFileDecoration(uri);
      return (d && d.color && d.color.id) || null;
    },
    badge: () => (treeView.badge ? { value: treeView.badge.value, tooltip: treeView.badge.tooltip } : null),
    viewDescription: () => (treeView && treeView.description) || '',
    updates: (key) => {
      const s = stateOf(key).updates;
      return s
        ? {
            counts: s.counts,
            marks: Object.fromEntries(s.marks),
            removed: s.removed.map((r) => r.id),
            files: Object.fromEntries(
              [...(s.files || [])].map(([id, ch]) => [id, Object.fromEntries([...ch].map(([rel, c]) => [rel, c.mark]))]),
            ),
          }
        : null;
    },
    states: () =>
      [...repoStates].map(([key, s]) => ({
        key,
        syncing: s.syncing,
        result: s.lastResult && {
          kind: s.lastResult.kind,
          reason: s.lastResult.reason || null,
          message: s.lastResult.message || '',
        },
        changes: s.changes,
      })),
    status: () => ({ text: statusItem.text, tooltip: String(statusItem.tooltip || '') }),
    // the sync a timer does (it asks before installing an update that would pause something)
    timedSync: () => refresh({ sync: true, ask: true }),
    // the same sync as the first of a session: nothing that only an apply fills is known yet
    startupSync: () =>
      enqueue(() => {
        descs = [];
        catalogs = new Map();
        repoStates.clear();
        return doRefresh(true, false, null, null, true);
      }),
    // what an apply does in a window that was just opened: no catalog read without a link yet, nothing known about the
    // copies and nothing registered
    newWindow: () =>
      enqueue(async () => {
        descs = [];
        catalogs = new Map();
        repoStates.clear();
        linksByCommit.clear();
        partialCopies = new Map();
        managedCopyPlans = new Map();
        managedCopyState = copyState.createCopyState(path.join(storage, 'copy-selection'));
        await registrar.apply(new Map());
        await doApply();
      }),
    // what the last apply paused for a repository key, and its record file (request 60)
    paused: (key) => [...stateOf(key).paused.values()].map(({ id, reason, whole, kind, name }) => ({ id, reason, whole, kind, name })),
    recordFile: (key) => {
      const d = listConfigured().find((x) => x.key === key);
      return d ? recordFileOf(d) : null;
    },
    logLines: () => [...testLog],
    gitCheck: () => lastGitCheck,
    storage,
    logUri: context.logUri.fsPath,
  };
}

function activate(context) {
  testMode = context.extensionMode === vscode.ExtensionMode.Test;
  if (testMode) {
    ui = redactingUi(makeTestUi());
  }
  storage = context.globalStorageUri.fsPath;
  managedCopyState = copyState.createCopyState(path.join(storage, 'copy-selection'));
  extensionRoot = context.extension.extensionPath; // the live runner's substitute context has only `extension`
  fs.mkdirSync(storage, { recursive: true });

  output = vscode.window.createOutputChannel('Team Plugins');
  context.subscriptions.push(output);
  if (warnOldExtension()) {
    return;
  }

  statusItem = vscode.window.createStatusBarItem('teamPlugins.status', vscode.StatusBarAlignment.Left, 100);
  statusItem.name = 'Team plugins';
  statusItem.command = 'teamPlugins.openView';
  statusItem.text = '$(plug) Team plugins';
  statusItem.show();
  context.subscriptions.push(statusItem);

  diagnostics = vscode.languages.createDiagnosticCollection('Team plugins');
  context.subscriptions.push(diagnostics);

  treeProvider = new PluginTree();
  treeView = vscode.window.createTreeView('teamPlugins.plugins', {
    treeDataProvider: treeProvider,
    manageCheckboxStateManually: true,
    showCollapseAll: true,
  });
  context.subscriptions.push(
    treeView,
    treeProvider,
    treeView.onDidChangeVisibility(() => treeProvider.showRowsSoon()),
    treeView.onDidExpandElement((e) => testMode && testToggles.push(`+${e.element.id}`)),
    treeView.onDidCollapseElement((e) => testMode && testToggles.push(`-${e.element.id}`)),
  );
  outsideProvider = new OutsideTree(context.globalStorageUri);
  outsideView = vscode.window.createTreeView('teamPlugins.outside', { treeDataProvider: outsideProvider });
  context.subscriptions.push(
    outsideProvider,
    outsideView,
    outsideView.onDidChangeVisibility(({ visible }) => {
      if (outsideProvider.setVisible(visible) && visible) {
        outsideProvider.emitter.fire();
      }
    }),
  );
  context.subscriptions.push(vscode.window.registerFileDecorationProvider(projectDecorations), decorationEmitter);
  context.subscriptions.push(
    treeView.onDidChangeCheckboxState((e) => {
      queueCheckboxChange(e);
    }),
  );

  registerCommands(context);

  const uriHandler = {
    handleUri(uri) {
      return handleInviteUri(uri).catch((err) => {
        log(`error handling invite link: ${err && err.stack ? err.stack : err}`);
        ui.showErrorMessage(`Team plugins: could not open invite link: ${err && err.message ? err.message : String(err)}`);
      });
    },
  };
  context.subscriptions.push(vscode.window.registerUriHandler(uriHandler));

  let cursorApi;
  try {
    cursorApi = vscode.cursor;
  } catch (err) {
    log(`vscode.cursor is not available: ${err.message}`);
  }
  api = pluginApi(cursorApi);
  if (api) {
    registrar = new Registrar(api, log);
    log(`plugin API: ${api.name}`);
  } else {
    log('vscode.cursor.plugins is missing: plugins cannot be registered');
    statusItem.text = '$(error) Team plugins';
    ui.showErrorMessage(
      'Team plugins: this Cursor cannot register plugins from extensions (vscode.cursor.plugins is missing). Update Cursor.',
    );
  }
  if (remoteMachine()) {
    log(`remote window (${vscode.env.remoteName}): running on ${remoteMachine()}, storage ${storage}`);
  }

  const syncChangedSources = (force) => {
    const now = managedSources();
    const changed = now.size !== knownSources.size || [...now].some((entry) => !knownSources.has(entry));
    if (!force && !changed) {
      return false;
    }
    // a repository or branch that is new answers at once whether its server is reachable
    const check = new Set(
      listConfigured()
        .filter((d) => isManaged(d) && !knownSources.has(`${d.key}|${d.branch}`))
        .map((d) => d.key),
    );
    knownSources = now;
    watchRepositories();
    startTimer();
    refresh({ sync: true, check, ask: true });
    return true;
  };

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (knownSources === null) {
        return; // activation is still moving the 0.4 settings: it ends with a full refresh
      }
      if (e.affectsConfiguration('teamPlugins.enabled') || e.affectsConfiguration('teamPlugins.excluded')) {
        adoptCopySelection();
      }
      if (
        e.affectsConfiguration('teamPlugins.repositories') ||
        e.affectsConfiguration('teamPlugins.localRepositories') ||
        e.affectsConfiguration('git.path')
      ) {
        syncChangedSources(true);
      } else if (e.affectsConfiguration('teamPlugins.projectRepositories')) {
        if (!syncChangedSources(false)) {
          apply();
        }
      } else if (
        e.affectsConfiguration('teamPlugins.enabled') ||
        e.affectsConfiguration('teamPlugins.excluded') ||
        e.affectsConfiguration('teamPlugins.projectEnabled') ||
        e.affectsConfiguration('teamPlugins.projectDisabled') ||
        e.affectsConfiguration('teamPlugins.projectPlugins')
      ) {
        apply();
      } else if (e.affectsConfiguration('teamPlugins.updateIntervalMinutes')) {
        startTimer();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      outsideProvider.refresh();
      if (knownSources === null || !syncChangedSources(false)) {
        apply();
      }
    }),
  );

  migrateSettings()
    .catch((err) => log(`cannot move the settings of 0.4: ${err.message}`))
    .then(() => {
      knownSources = managedSources();
      refresh({ sync: true, ask: true });
      startTimer();
      startWatchers();
    });
  if (registrar) {
    startCopyWatcher();
    keepAliveTimer = setInterval(
      () => touchFiltered(filteredHolders(paths().filteredRoot, [...registrar.current.values()])),
      KEEP_ALIVE_MS,
    );
  }
  showSampleReadme();
  if (testMode) {
    return testHook(context, uriHandler);
  }
  return undefined;
}

async function deactivate() {
  stopTimer();
  clearInterval(keepAliveTimer);
  keepAliveTimer = null;
  stopWatchers();
  stopCopyWatcher();
  if (registrar) {
    await registrar.removeAll();
  }
}

module.exports = { activate, deactivate };
