'use strict';

// OpenCode Desktop per-window UI half (contract 1.23).
// Self-contained: never requires files outside opencode/gui/ so it runs cleanly inside Desktop's sandbox.

const { drawMenu, menuOf, pillOf } = require('./currentSetup');
const { createPresetFlows } = require('./presets');
const { ACCEPT_SCOPE, countsText, treeRows } = require('./tree');
const { panelRows, settingsRows } = require('./setupRows');

const RPC_ID = 'team-plugins';
const PANEL_ID = 'tree';
const SETTINGS_PAGE_ID = 'team-plugins';
const VIEWER_DIALOG_ID = 'viewer';
const CURRENT_SETUP_ID = 'current-setup'; // of the control, the command and its dialog
const START_RETRY_MS = 500;
const START_RETRIES = 20;
const FRONT_WAIT_MS = 300; // the head start of the window that had the focus last
const FOCUS_WAIT_MS = 80; // from the drawing that scrolls to a row until that row can take the focus
const SEEK_MS = 2000; // how long a row that is to be focused is waited for
const STEP = 12; // the indent of a level, in points
const NAME_AT = 26; // where the name of a top row starts, after its arrow
const MORE_WIDTH = 24; // of a small icon button, which … is
const NARROW = 440; // a narrower panel puts a long row on several lines
const TWO_NAMES = /\S \([^()]+\)$/; // `reviewer (trusted-audit)`: an agent under its own name and the team's
// The actions of a row that can take their own button or entry away, after which the focus has to go somewhere. The others
// open a dialog or another place, which takes it, or scroll to a row of their own (reveal, undo).
const MOVES = new Set(['sync', 'retry', 'accept', 'temporary-keep', 'temporary-remove', 'temporary-clear', 'reset', 'reset-all', 'remove', 'sync-all']);

// The row that takes the place of the one of `key`: itself while it is there, else the next of those that were shown, else
// the one before.
function nearestRow(rows, order, key) {
  const there = new Set(rows.filter((row) => !row.draw && !row.gap && !row.wrapped).map((row) => row.key));
  const at = order.indexOf(key);
  return [key, ...order.slice(at + 1), ...order.slice(0, Math.max(at, 0)).reverse()].find((one) => there.has(one)) || null;
}
const INTERVALS = [
  [0, 'Off'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [240, '4 hours'],
  [1440, '1 day'], [10080, '1 week'],
];

// The language to color a file in, from its extension: a rule (.mdc) is Markdown.
function languageOf(file) {
  const extension = /\.([^./]+)$/.exec(file)?.[1].toLowerCase() || '';
  return extension === 'mdc' ? 'md' : extension;
}

// The choices of the update interval. current: the one of team-plugins.json, listed too when it is none of them.
function intervalOptions(current) {
  const all = INTERVALS.some(([minutes]) => minutes === current) ? INTERVALS : [...INTERVALS, [current, `${current} minutes`]];
  return [...all].sort((a, b) => a[0] - b[0]).map(([minutes, label]) => ({ value: String(minutes), label }));
}

function unwrapRpc(res) {
  if (!res) {
    return null;
  }
  if (res.error) {
    throw new Error(String(res.error));
  }
  if (res.json && res.json.error) {
    throw new Error(res.json.error.message || String(res.json.error));
  }
  return res.json ? res.json.output : res;
}

function createWindowController(ctx, ui) {
  const Server = ctx.GetService('Server');
  const Dialog = ctx.GetService('Dialog');
  const Diff = ctx.GetService('Diff');
  const Layout = ctx.GetService('Layout');
  const Toast = ctx.GetService('Toast');
  const Menu = ctx.GetService('Menu');
  const workspace = () => ctx.GetService('Workspace'); // asked only for the folder picker
  const optional = (name) => {
    try {
      return ctx.GetService(name);
    } catch {
      return null;
    }
  };
  const Tabs = optional('Tabs');
  const Composer = optional('Composer');
  const Theme = optional('Theme');

  // What each location says: '' is the app's own (the settings page), else a project's folder (the panel of its session). They
  // differ in what the project loaded. A stale one is asked again when it is next drawn, so one that isn't on screen costs nothing.
  const views = new Map(); // location -> { state, error, stale, loading, retries, marked }
  const folds = new Map(); // row key -> whether it is open, once that isn't the default any more; shared by both places
  const syncing = new Set(); // keys of the repositories that this window syncs, '*' for all
  let settingsPage = null;
  let panel = null;
  let control = null; // above every message box; null when the host has no such thing
  let currentDialog = null;
  let currentChat = null; // the chat that the dialog of Current setup shows: { directory, sessionId }
  let removing = false; // a removal from the control's menu is under way
  let drawings = 0; // the rows of a list are drawn again only when this differs
  // The row that the user asked to see: { location, key, expiry, focusing }. Its drawing scrolls to it, then it takes the
  // focus: only for what the user just did, never at a refresh, which would take the keyboard from the chat.
  let sought = null;
  let acts = 0; // what the user did so far
  // The row and the button of the last action that may take them away: { location, row, button, order, done, dialog }.
  // Once it is done and the new state is drawn, the focus goes to the row if the button is gone. Only after what the user
  // did: a refresh never moves it.
  let landing = null;
  let diffFrom = null; // the same, of the button that opened the changes in the dialog
  let viewer = null; // what the dialog shows: { title, about, note, doc, text, accept }
  let disposed = false;
  // Shared by the app half and every window (the host's Store). Without them there is no message.
  let message = null; // { id, lines } of the last update that app.js synced
  let shownMessage = null; // the id of the one that a window showed
  let frontWindow = null; // the id of the window that had the focus last
  let messageTimer = null;
  let toast = null; // the message that this window shows
  const windowId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const connections = [];
  try {
    const Store = ctx.GetService('Store');
    message = Store.Memory('update-message', null);
    shownMessage = Store.Memory('update-message-shown', '');
    frontWindow = Store.Memory('front-window', '');
  } catch {
    message = null;
  }

  // Claimed and shown with nothing awaited between, so that one window shows it.
  function showMessage() {
    const value = message.Get();
    if (disposed || !value || shownMessage.Get() === value.id) {
      return;
    }
    shownMessage.Set(value.id);
    // It stays until the user closes it: an update comes when it comes, often while nobody looks at this window.
    const questions = value.questions || []; // updates that wait, as they would stop running MCP servers
    toast = Toast.Show({
      persistent: true,
      title: questions.length > 0 ? 'Team plugins: update available' : 'Team plugins updated',
      description: [...questions.map((q) => q.text), ...value.lines].join('\n'),
      actions: [
        ...(questions.length > 0 ? [{ label: 'Update now', run: () => handleUpdateNow(questions.map((q) => q.repoKey)) }] : []),
        { label: 'Open Team Plugins', run: () => Layout.OpenSettings(SETTINGS_PAGE_ID) },
      ],
    });
  }

  // The window that had the focus last shows it at once. Another one does a moment later, if none did: that window may
  // be closed by now.
  function onMessage() {
    toast?.Dismiss(); // there is one message at a time, whichever window shows it
    toast = null;
    if (frontWindow.Get() === windowId) {
      showMessage();
      return;
    }
    clearTimeout(messageTimer);
    messageTimer = setTimeout(showMessage, FRONT_WAIT_MS);
  }

  function closeViewer() {
    try {
      viewer?.doc?.Close();
    } catch {
      // ignored
    }
    viewer = null;
  }

  function notifyError(message) {
    const text = String(message || 'Unknown error');
    if (Toast && typeof Toast.Error === 'function') {
      Toast.Error(text);
    } else if (Toast && typeof Toast.Show === 'function') {
      Toast.Show({ message: text, variant: 'error' });
    }
  }

  function notifySuccess(message) {
    const text = String(message || '');
    if (Toast && typeof Toast.Success === 'function') {
      Toast.Success(text);
    } else if (Toast && typeof Toast.Show === 'function') {
      Toast.Show({ message: text, variant: 'success' });
    }
  }

  async function rpc(method, input, options) {
    const res = await Server.RpcAsync(RPC_ID, method, input || {}, options);
    return unwrapRpc(res);
  }

  async function reloadOpenDirectories() {
    const dirs = new Set();
    if (Tabs && typeof Tabs.List === 'function') {
      try {
        for (const tab of Tabs.List() || []) {
          if (tab && typeof tab.directory === 'string' && tab.directory) {
            dirs.add(tab.directory);
          }
        }
      } catch {
        // ignore Tabs access failure
      }
    }
    await rpc('reload', {});
    for (const directory of dirs) {
      try {
        await rpc('reload', {}, { directory });
      } catch (err) {
        console.warn('[team-plugins] directory reload failed:', directory, err && err.message ? err.message : err);
      }
    }
  }

  function forgetSought() {
    clearTimeout(sought?.expiry);
    clearTimeout(sought?.focusing);
    sought = null;
  }

  // Something else that the user does: the row that was to be focused isn't waited for any more.
  function userActed() {
    forgetSought();
    return ++acts;
  }

  function seek(location, key) {
    forgetSought();
    sought = { location, key, expiry: setTimeout(() => {
      forgetSought();
      refreshViews();
    }, SEEK_MS) };
    refreshViews();
  }

  // to: { repo, plugin, item }, what is known of a row of Catalog.
  function reveal({ repo, plugin, item }, location) {
    folds.set('section:catalog', true);
    if (repo) {
      folds.set(`repo:${repo}`, true);
    }
    if (plugin) {
      folds.set(`plugin:${plugin}`, true);
    }
    seek(location, item || (plugin ? `plugin:${plugin}` : `repo:${repo}`));
  }

  function refreshViews() {
    for (const place of [settingsPage, panel, control, currentDialog]) {
      if (place && typeof place.Refresh === 'function') {
        place.Refresh();
      }
    }
  }

  function viewOf(location) {
    if (!views.has(location)) {
      views.set(location, { state: null, error: '', stale: true, loading: null, retries: 0, marked: {} });
    }
    return views.get(location);
  }

  // The server names what became marked since the last time, so that a row the user closed stays closed until something
  // else is marked below it. A mark that the other place already shows, maybe since the question was sent, is not new:
  // both share their folds.
  function openMarked(view) {
    const marked = view.state.marked || {};
    for (const [key, above] of Object.entries(view.state.open || {})) {
      if (![...views.values()].some((v) => v !== view && !v.stale && v.marked[key] === marked[key])) {
        folds.set('section:catalog', true);
        for (const parent of above) {
          folds.set(parent, true);
        }
      }
    }
    view.marked = marked;
  }

  function load(location) {
    const view = viewOf(location);
    if (view.loading) {
      return view.loading; // `stale` may be set again meanwhile: the next drawing then asks once more
    }
    view.stale = false;
    view.loading = (async () => {
      try {
        const shown = [...views.values()].filter((v) => v === view || !v.stale).map((v) => v.marked);
        view.state = location
          ? await rpc('getState', { shown }, { directory: location })
          : await rpc('getState', { shown, settings: true });
        view.error = '';
        if (!view.state?.configError) {
          openMarked(view);
        }
      } catch (err) {
        view.error = err && err.message ? err.message : String(err);
        if (view.state?.configError) {
          view.state = null; // the file may be fixed by now: it must not block changes any more
        }
        // A project that was just opened has no plugin yet: its first answers say so. Ask again before showing an error.
        if (!view.state && /RPC is unavailable/i.test(view.error) && view.retries < START_RETRIES) {
          view.retries++;
          view.error = '';
          setTimeout(() => {
            if (!disposed) {
              view.stale = true;
              refreshViews();
            }
          }, START_RETRY_MS);
        }
      } finally {
        view.loading = null;
        refreshViews();
      }
    })();
    return view.loading;
  }

  function invalidate() {
    for (const view of views.values()) {
      view.stale = true;
    }
    refreshViews();
  }

  async function loadState(location = '') {
    invalidate();
    const view = viewOf(location);
    do {
      await load(location);
    } while (view.stale);
    return view.state;
  }

  // repo: one repository, else all of them.
  async function handleSync(repo) {
    const key = repo ? repo.key : '*';
    if (syncing.has(key)) {
      return;
    }
    syncing.add(key);
    refreshViews();
    try {
      await rpc('syncNow', repo ? { repoKeys: [repo.key] } : {});
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    } finally {
      syncing.delete(key);
      invalidate();
    }
  }

  // The update that the message asked about: these repositories only, as a sync that the user asked for, which doesn't wait.
  async function handleUpdateNow(keys) {
    keys.forEach((key) => syncing.add(key));
    refreshViews();
    try {
      await rpc('syncNow', { repoKeys: keys });
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    } finally {
      keys.forEach((key) => syncing.delete(key));
      invalidate();
    }
  }

  // The panel exists only in a session: the one whose tab is in front, also while the settings cover it.
  function openPanel() {
    const tab = (Tabs?.List() || []).find((t) => t.active);
    if (!tab?.sessionId) {
      notifyError('Open a chat in your project and send a first message. The Team Plugins panel shows beside it.');
      return;
    }
    Tabs.Focus(tab.id); // leaves the settings
    Layout.OpenPanel(PANEL_ID, { sessionId: tab.sessionId });
  }

  // Where a flow of the presets starts, and whose setup it changes: kept whatever is in front later.
  const flowOf = ({ directory = '', project = null } = {}, state = null) => ({
    location: directory, project: project || null, directory: state?.project?.directory || directory,
  });
  const targetOf = (location) => ({ directory: location, project: viewOf(location).state?.project?.key });

  // Why what was just added can't be used, '' when it can. Its row tells more than its sync: git can clone what can't be read, or has
  // the name of another one. A row that is hidden by a local clone doesn't tell that the sync failed. results: of the add.
  async function whyUnusable(key, results = []) {
    const state = await loadState();
    const unread = viewOf('').error || state?.configError?.message; // the rows are then those of before, or none
    if (unread) {
      return unread;
    }
    const row = state?.repositories?.find((r) => r.key === key);
    if (!row) {
      return 'it is not in the list';
    }
    if (row.problem || row.kind === 'offline') {
      return row.error || row.text;
    }
    const synced = results.find((r) => r.key === key);
    return ['error', 'offline'].includes(synced?.kind) ? synced.message : '';
  }

  // what: 'repository' or 'local clone'. Only of one that can be used are the presets offered.
  async function sayAdded(flow, what, { key, results } = {}) {
    const failure = await whyUnusable(key, results);
    if (failure) {
      notifyError(`The ${what} was added, but it can't be used yet: ${failure}`);
      return;
    }
    notifySuccess(`${what[0].toUpperCase()}${what.slice(1)} added`);
    await presets.offer(flow, key);
  }

  async function handleAddRepository(flow = flowOf()) {
    const url = await Dialog.PromptAsync({
      title: 'Add team repository',
      body: 'Git URL or absolute local bare repository path',
      placeholder: 'https://github.com/org/team-plugins.git',
    });
    if (!url || !String(url).trim()) {
      return;
    }
    const branch = await Dialog.PromptAsync({
      title: 'Branch (optional)',
      body: 'Leave blank to follow the repository default branch',
      placeholder: '',
    });
    // A blank answer is '': anything else that isn't text is a cancelled prompt.
    if (typeof branch !== 'string') {
      return;
    }
    try {
      const added = await rpc('addRepository', {
        url: String(url).trim(),
        branch: branch.trim(),
      });
      await sayAdded(flow, 'repository', added);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  async function handleAddLocalClone(flow = flowOf()) {
    try {
      const folder = await workspace().PickDirectoryAsync({ title: 'Add local clone' });
      if (!folder) {
        return;
      }
      const added = await rpc('addLocalRepository', { path: folder });
      await sayAdded(flow, 'local clone', added);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  async function handleSetInterval(value) {
    try {
      await rpc('setUpdateInterval', { minutes: Number(value) });
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
    invalidate();
  }

  async function handleRemoveRepository(repo) {
    const confirmed = await Dialog.ConfirmAsync({
      title: `Remove ${repo.name}?`,
      body: repo.local
        ? `Forgets ${repo.path}. The folder and its files stay on disk. What you ticked is kept.`
        : `Deletes the local clone and snapshots for ${repo.url}. What you ticked is kept.`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await rpc('removeRepository', { key: repo.key });
      notifySuccess(`Removed ${repo.name}`);
      invalidate();
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  // id: only this item
  async function handleMarkSeen(seen, id) {
    try {
      await rpc('markSeen', id ? { seen, id } : { seen });
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
    invalidate();
  }

  // directory, project: the location and the project of the state that the box was drawn from, whatever is in front by now.
  // undo: an untick in Active items, which can be undone.
  async function handleToggleItem(id, checked, { directory = '', project = '' } = {}, { undo = false } = {}) {
    userActed();
    landing = null;
    try {
      await rpc('toggleItem', { id, checked: Boolean(checked), project, ...(undo && !checked ? { undo: true } : {}) },
        directory ? { directory } : undefined);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
    invalidate(); // also after a refusal: what is shown may be another project's
  }

  // The row comes back once OpenCode took the item again: it is waited for a moment, then focused.
  async function handleUndo(id, { directory = '', project = '' }) {
    const act = userActed();
    try {
      const undone = await rpc('undoUntick', { id, project }, directory ? { directory } : undefined);
      if (act === acts) {
        for (const parent of ['section:setup', 'active', `active-group:${undone.kind}`]) {
          folds.set(parent, true);
        }
        seek(directory, `active:${undone.id}`);
      }
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
    invalidate();
  }

  // choice: the id whose customization goes, null for all of them.
  async function handleReset(choice, { directory = '', project = '' }, preset) {
    if (!choice && !await Dialog.ConfirmAsync({
      title: 'Reset project customizations?',
      body: `Removes everything this project ticked and unticked. It then follows ${preset} again.`,
      confirmLabel: 'Reset',
    })) {
      return;
    }
    try {
      await rpc('resetChoices', { project, ...(choice ? { id: choice } : {}) }, directory ? { directory } : undefined);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
    invalidate();
  }

  // A team server that didn't connect is started again, in every open project where it didn't.
  async function handleRetryServer(ref) {
    try {
      await rpc('retryServer', ref);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
    invalidate();
  }

  // Temporary additions: every change names the project of the drawing that it was made from.
  async function handleTemporary(method, input, { directory = '', project = '' }) {
    userActed();
    try {
      await rpc(method, { ...input, project }, directory ? { directory } : undefined);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
    invalidate();
  }

  // suppliers: the additions that supply the row, as { id, label, source }.
  async function handleRemoveTemporary(suppliers, target) {
    const id = suppliers.length === 1 ? suppliers[0].id : await Dialog.SelectAsync({
      title: 'Remove which temporary addition?',
      options: suppliers.map((one) => ({ value: one.id, label: one.label, description: one.source })),
    });
    if (id) {
      await handleTemporary('removeTemporary', { ids: [id] }, target);
    }
  }

  async function handleAcceptPaused(ids, expectedKeys) {
    try {
      const payload = { ids: Array.isArray(ids) ? ids : [ids] };
      if (expectedKeys && typeof expectedKeys === 'object') {
        payload.expectedKeys = expectedKeys;
      }
      await rpc('acceptPaused', payload);
      notifySuccess('Accepted the paused changes');
      invalidate();
      return true;
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
      invalidate();
      return false;
    }
  }

  // what: { title, about, note } with the text of a file, or `files` for their changes; accept: of a paused script or agent
  function openViewer({ files, ...what }) {
    closeViewer();
    viewer = { ...what, doc: files ? Diff.FromFiles(files) : null }; // one document for every drawing: a new one is empty at first
    Dialog.Open(VIEWER_DIALOG_ID, {});
  }

  async function handleShowDiff(script) {
    try {
      const { id, componentKey, title, path, before, after, status } = await rpc('getDiff', { id: script.id });
      openViewer({ title, files: [{ path, before, after, status }], accept: { id, componentKey } });
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  async function handleOpenFile(item) {
    try {
      openViewer(await rpc('getItemFile', { id: item.id }));
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  // An item whose changes were opened counts as seen, as in Cursor.
  async function handleShowChanges(item) {
    let shown;
    try {
      shown = await rpc('getItemChanges', { id: item.id });
      openViewer(shown);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
      return;
    }
    if (shown.seen) {
      await handleMarkSeen(shown.seen, item.id);
    }
  }

  // ---- the control above the message box, and its command (request 103) --------------------------------------------

  // What is known of a chat's folder, asked again when it is stale. Drawing never waits, and never asks twice.
  function chatView(directory) {
    if (!directory) {
      return { state: null, error: '' };
    }
    const view = viewOf(directory);
    if (view.stale && !view.loading) {
      load(directory);
    }
    return view;
  }

  // After the dialogs of a flow that started at the control or its command: OpenCode leaves the focus nowhere. Once the
  // dialog is gone, so not now.
  function focusComposer() {
    setTimeout(() => {
      if (!disposed) {
        Composer?.Focus?.();
      }
    }, 0);
  }

  function openPanelOf(sessionId) {
    const tab = (Tabs?.List() || []).find((t) => t.sessionId === sessionId);
    if (tab) {
      Tabs.Focus(tab.id); // leaves the settings
    }
    Layout.OpenPanel(PANEL_ID, { sessionId });
  }

  function closeCurrentSetup() {
    currentChat = null;
    Dialog.Close();
  }

  // Before a row leads elsewhere. Nothing in the API closes the control's menu, but a dialog does: ours is opened empty
  // and closed at once (measured in 2.7.0: the menu closes, and the panel then opens).
  function leaveMenu(from) {
    if (from === 'menu') {
      currentChat = null;
      Dialog.Open(CURRENT_SETUP_ID, {});
    }
    closeCurrentSetup();
  }

  // The menu stays open, and draws the new state in place.
  async function removeFromMenu(ids, target) {
    if (removing) {
      return;
    }
    removing = true;
    try {
      await handleTemporary('removeTemporary', { ids }, target);
    } finally {
      removing = false;
    }
  }

  // target: the chat and the project of the menu that was drawn, whatever is in front by now. state: what it was drawn from.
  async function actCurrent(action, target, state, from) {
    const flow = () => ({ ...flowOf(target, state), composer: true });
    // a dialog that the flow opens closes the control's menu by itself
    const replace = () => (from === 'dialog' ? closeCurrentSetup() : undefined);
    switch (action.id) {
      case 'retry':
        return loadState(target.directory);
      case 'remove':
        return removeFromMenu([action.entry], target);
      case 'clear':
        return removeFromMenu(action.ids, target); // those that the menu showed
      case 'add':
        replace();
        return presets.openTemporary(flow());
      case 'switch':
        replace();
        return presets.pick(flow(), state);
      case 'panel':
        leaveMenu(from);
        return openPanelOf(target.sessionId);
      default:
        leaveMenu(from);
        return Layout.OpenSettings(SETTINGS_PAGE_ID);
    }
  }

  // from: 'menu' (the control's) or 'dialog'.
  function drawCurrentSetup(chat, from) {
    const view = chatView(chat.directory);
    const { state } = view;
    const target = { directory: chat.directory, sessionId: chat.sessionId, project: state?.project?.key };
    return drawMenu(ui, menuOf(view, chat), (action) => {
      userActed();
      return actCurrent(action, target, state, from);
    });
  }

  function openCurrentSetup() {
    const tab = (Tabs?.List() || []).find((t) => t.active);
    if (!tab) {
      notifyError('Open a chat first: Current setup is that of a chat\'s project.');
      return;
    }
    currentChat = { directory: tab.directory, sessionId: tab.sessionId || '' };
    Dialog.Open(CURRENT_SETUP_ID, {});
  }

  if (ctx.AddComposerPill) {
    control = ctx.AddComposerPill({
      id: CURRENT_SETUP_ID,
      show: (chat) => pillOf(chatView(chat.directory), chat, { syncing: syncing.size > 0 }),
      renderMenu: (_view, chat) => drawCurrentSetup(chat, 'menu'),
    });
  }

  ctx.AddCommand({
    id: CURRENT_SETUP_ID,
    title: 'Team Plugins: Current setup…',
    description: 'What team plugins add to the chat in front, and its temporary additions',
    run: openCurrentSetup,
  });

  ctx.AddCommand({
    id: 'open-settings',
    title: 'Open Team Plugins settings',
    description: 'Manage team plugin repositories and selections',
    run: () => Layout.OpenSettings(SETTINGS_PAGE_ID),
  });

  ctx.AddCommand({
    id: 'open-panel',
    title: 'Open Team Plugins panel',
    description: 'Show team plugins beside the chat',
    run: openPanel,
  });

  currentDialog = ctx.AddDialog({
    id: CURRENT_SETUP_ID,
    title: 'Current setup',
    size: 'small',
    onDismiss: () => {
      currentChat = null;
      focusComposer();
    },
    render: () => (currentChat
      ? ui.col({ w: 'full', pad: 12, scrollY: true }, [drawCurrentSetup(currentChat, 'dialog')])
      : ui.col({}, [])),
  });

  const presets = createPresetFlows(ctx, ui, {
    rpc, notifyError, notifySuccess, invalidate, languageOf, focusComposer,
  });

  ctx.AddDialog({
    id: VIEWER_DIALOG_ID,
    title: 'Team plugin file',
    size: 'x-large',
    onDismiss: closeViewer,
    render() {
      if (!viewer) {
        return ui.col({}, []);
      }
      const { title, about, note, doc, text, accept } = viewer;
      const close = () => {
        closeViewer();
        Dialog.Close();
      };
      return ui.col({ w: 'full', h: 'full', gap: 12, pad: 16 }, [
        ui.col({ w: 'full', gap: 2 }, [
          longText(title, { weight: 'semibold' }),
          ...(about ? [longText(about, { size: 12, color: 'text-weak' })] : []),
          ...(note ? [longText(note, { size: 12, color: 'status-warning' })] : []),
        ]),
        doc
          ? ui.diffView({ diff: doc, mode: 'unified', expand: Boolean(accept), grow: 1, minH: 0, w: 'full' })
          : ui.col({ grow: 1, minH: 0, w: 'full', scrollY: true }, [
            ui.code({ content: text, language: languageOf(about), wrap: true, lineNumbers: true, w: 'full' }),
          ]),
        ...(accept ? [longText(ACCEPT_SCOPE, { size: 12, color: 'text-weak' })] : []),
        ui.row({ gap: 8 }, [
          ...(accept ? [ui.button({
            text: 'Accept',
            variant: 'primary',
            onPress: async () => {
              const from = diffFrom;
              await handleAcceptPaused([accept.id], accept.componentKey ? { [accept.id]: accept.componentKey } : undefined);
              close();
              if (from) {
                landing = { ...from, done: true, dialog: true };
                refreshViews();
              }
            },
          })] : []),
          ui.button({ text: 'Close', onPress: close }),
        ]),
      ]);
    },
  });

  // Paths and git errors can be longer than the page. Text wraps only when told to, inside a box with a width.
  function longText(text, props) {
    return ui.text(text, { wrap: true, w: 'full', ...props });
  }

  const ACTIONS = {
    sync: ({ repo }) => handleSync(repo),
    remove: ({ repo }) => handleRemoveRepository(repo),
    changes: ({ item }) => handleShowChanges(item),
    file: ({ item }) => handleOpenFile(item),
    diff: ({ script }) => handleShowDiff(script),
    retry: ({ ref }) => handleRetryServer(ref),
    reveal: ({ to }, target) => reveal(to, target.directory),
    undo: ({ item }, target) => handleUndo(item, target),
    reset: ({ choice }, target) => handleReset(choice, target),
    'reset-all': ({ preset }, target) => handleReset(null, target, preset),
    'sync-all': () => handleSync(),
    add: (_action, target) => openAddMenu(target),
    settings: () => Layout.OpenSettings(SETTINGS_PAGE_ID),
    accept: ({ script }) => handleAcceptPaused([script.id], script.componentKey ? { [script.id]: script.componentKey } : undefined),
    'preset-pick': ({ state }, target) => presets.pick(flowOf(target, state), state),
    'preset-save': ({ state }, target) => presets.saveSetup(flowOf(target, state)),
    'preset-absorb': ({ state }, target) => presets.saveCustomizations(flowOf(target, state)),
    'preset-new': (_action, target) => presets.create(flowOf(target)),
    'preset-edit': ({ preset }, target) => presets.edit(flowOf(target), preset.id, preset.name),
    'preset-duplicate': ({ preset }, target) => presets.duplicate(flowOf(target), preset),
    'preset-rename': ({ preset }, target) => presets.rename(flowOf(target), preset),
    'preset-default': ({ preset }, target) => presets.makeDefault(flowOf(target), preset),
    'preset-delete': ({ preset }, target) => presets.remove(flowOf(target), preset),
    'team-open': ({ preset }, target) => presets.openTeam(flowOf(target), preset),
    'temporary-add': ({ source, label }, target) => (source ? presets.choose(flowOf(target), source, label) : presets.openTemporary(flowOf(target))),
    'temporary-remove': ({ suppliers }, target) => handleRemoveTemporary(suppliers, target),
    'temporary-clear': ({ ids }, target) => handleTemporary('removeTemporary', { ids }, target),
    'temporary-keep': ({ item }, target) => handleTemporary('keepTemporary', { id: item }, target),
  };

  // from: { row, rows } of the drawing whose button or menu this is, for the focus afterwards.
  async function act(action, target, from) {
    userActed();
    const place = from && { location: target.directory, row: from.row, button: `${from.row}:${action.id}`, words: Boolean(action.words), order: from.rows.map((r) => r.key) };
    const here = place && MOVES.has(action.id) ? { ...place, done: false } : null;
    if (action.id === 'diff') {
      diffFrom = place || null;
    }
    const running = ACTIONS[action.id](action, target);
    landing = here;
    await running;
    if (here && landing === here) {
      here.done = true;
      refreshViews();
    }
  }

  // items: the actions of the menu. where: a point, or the button that it drops from.
  async function openMenu(row, where, target, from, items = row.actions) {
    const picked = await Menu.OpenAsync({
      ...where,
      label: row.name,
      items: items.map((a) => ({ id: a.id, title: a.title, icon: a.icon, danger: a.danger, enabled: !a.disabled })),
    });
    const action = items.find((a) => a.id === picked);
    if (action) {
      await act(action, target, from);
    }
  }

  // The two ways to add a repository, under the heading of them on the settings page.
  async function openAddMenu(target) {
    const flow = () => flowOf(targetOf(target.directory), viewOf(target.directory).state);
    const picked = await Menu.OpenAsync({
      anchorKey: 'repositories:add',
      align: 'end',
      label: 'Add a repository',
      items: [{ id: 'repository', title: 'Team repository…', icon: 'plus' }, { id: 'clone', title: 'Local clone…', icon: 'folder' }],
    });
    if (picked) {
      await (picked === 'clone' ? handleAddLocalClone(flow()) : handleAddRepository(flow()));
    }
  }

  function setOpen(key, open) {
    userActed();
    landing = null;
    folds.set(key, open);
    refreshViews();
  }

  const NAME_COLORS = { paused: 'status-info', danger: 'text-strong', faint: 'text-weaker' };
  const DETAIL_COLORS = { paused: 'status-info', warning: 'status-warning', danger: 'status-danger', faint: 'text-weaker' };
  const ICON_COLORS = { paused: 'status-info', danger: 'status-danger', faint: 'icon-weaker' };
  const slot = (child) => ui.row({ w: 16, h: 16, center: true, shrink: false }, child ? [child] : []);
  const about = (name, source) => [name, source].filter(Boolean).join(', ');
  const moreButton = (key, label, onPress) => ui.iconButton({ key, icon: 'dot-grid', label, size: 'small', menuTrigger: true, onPress });

  // The secondary text, as the texts of one line: the word of a mark has its color.
  function detailTexts(row, props) {
    const parts = (row.detail || '').split(' · ');
    const at = row.word ? parts.lastIndexOf(row.word.text) : -1;
    if (at < 0) {
      return [ui.text(row.detail || '', { ...props, grow: 1, minW: row.detail ? 32 : 0 })];
    }
    const before = parts.slice(0, at);
    const after = parts.slice(at + 1);
    return [
      ...(before.length > 0 ? [ui.text(`${before.join(' · ')} ·`, { ...props, shrink: true, minW: 0 })] : []),
      ui.text(row.word.text, { ...props, color: row.word.color, shrink: false }),
      ...(after.length > 0 ? [ui.text(`· ${after.join(' · ')}`, { ...props, shrink: true, minW: 0 })] : []),
    ];
  }

  // The name and the secondary text: one line cut at its end, or on lines of their own, whole.
  function rowText(row, stacked) {
    const alert = row.alert && row.open !== undefined; // the heading of Needs attention
    const name = {
      color: NAME_COLORS[row.tone] && !alert ? NAME_COLORS[row.tone] : alert ? 'status-warning' : row.nameColor || 'text-strong',
      ...(row.heading || alert ? { weight: 'semibold' } : row.alert ? { weight: 'medium' } : {}),
    };
    const detail = { size: 12, color: row.alert ? 'text-base' : DETAIL_COLORS[row.tone] || 'text-weak' };
    if (stacked) {
      return [ui.col({ grow: 1, minW: 0, py: 3 }, [
        ui.text(row.name, { ...name, wrap: true, w: 'full' }),
        row.word
          ? ui.row({ w: 'full', wrap: true }, detailTexts(row, { ...detail, wrap: true, pr: 4 })) // a gap would also part the lines
          : row.detail && ui.text(row.detail, { ...detail, wrap: true, w: 'full' }),
      ].filter(Boolean))];
    }
    return [ui.row({ grow: 1, minW: 0, gap: 6, align: 'center' }, [
      ui.text(row.name, { ...name, truncate: true, shrink: true, minW: 0 }),
      ui.row({ grow: 1, minW: row.detail ? 32 : 0, gap: 4, align: 'center' }, detailTexts(row, { ...detail, truncate: true })),
    ])];
  }

  // The first row of My setup. Its two buttons go to a second line, together, when the name leaves them no room.
  function drawProject(row, target, from) {
    const pick = row.actions.find((a) => a.id === 'preset-pick');
    const said = pick && `${pick.say}, ${pick.followsDefault ? 'default preset' : 'chosen for this project'}`;
    const menu = (where, items) => openMenu(row, where, target, from, items);
    return ui.row({ key: row.key, w: 'full', gap: 6, align: 'center', wrap: true, pl: 26 + row.depth * STEP, pr: 6, pb: 4 }, [
      ui.frame({
        key: `${row.key}:name`, direction: 'row', align: 'center', minH: 28, minW: 120, grow: 1, shrink: true, focusable: true,
        role: 'group', label: `${row.name}, ${row.path}`, help: row.path,
        onContextMenu: ({ x, y }) => menu({ x, y }, row.actions),
      }, [ui.text(row.name, { truncate: true, shrink: true, minW: 0, size: 15, weight: 'semibold', color: 'text-strong' })]),
      ui.row({ gap: 4, shrink: false, align: 'center' }, [
        // a frame, as a button has no icon after its text, and doesn't cut a long name
        ...(pick ? [ui.frame({
          key: `${row.key}:preset-pick`, direction: 'row', align: 'center', gap: 6, px: 8, h: 26, maxW: 200, radius: 6,
          border: 'border-base', fill: 'surface-1', hover: 'surface-hover', focusable: true, role: 'button',
          label: said, help: said, onPress: () => act(pick, target, from),
        }, [
          ui.icon('sliders', { size: 14, color: 'icon-base' }),
          ui.text(pick.words, { truncate: true, shrink: true, minW: 0, weight: 'medium' }),
          ui.icon('chevron-down', { size: 14, color: 'icon-weak' }),
        ])] : []),
        moreButton(`${row.key}:more`, `More actions for ${about(row.name, row.path)}`,
          () => menu({ anchorKey: `${row.key}:more`, align: 'end' }, row.actions.filter((a) => a !== pick))),
      ]),
    ]);
  }

  // The tint of Needs attention, behind a row of it: rounded where the block starts and ends.
  function tint(corners) {
    const opacity = Theme?.IsDark?.() === false ? 1 : 0.5;
    return ui.box({ pin: { top: 0, right: 0, bottom: 0, left: 0 }, opacity, fill: 'status-warning-bg', corners }, []);
  }

  // target: where the row's box sends its change (handleToggleItem). rows, index: the list that the row is in.
  function drawRow(row, target, { rows, index, narrow }) {
    const from = { row: row.key, rows };
    if (row.gap) {
      return ui.col({ key: row.key, w: 'full', pt: 12, pb: 8 }, [ui.divider({ color: 'border-weak' })]);
    }
    if (row.project) {
      return drawProject(row, target, from);
    }
    if (row.wrapped) {
      return longText(row.name, { key: row.key, pl: 26 + row.depth * STEP, pr: 6, pb: 4, size: 12, color: 'text-weak' });
    }
    const foldable = row.open !== undefined;
    const press = row.actions.find((a) => a.id === row.press);
    const buttons = row.plain ? [] : row.actions.filter((a) => a.words);
    const others = row.plain ? [] : row.actions.filter((a) => !a.words);
    // oneLine: a heading, which has only its count beside its name
    const stacked = narrow && !row.oneLine && !row.heading
      && (buttons.length > 0 || row.tone === 'warning' || row.tone === 'danger' || TWO_NAMES.test(row.name) || Boolean(row.same));
    const children = [slot(foldable && ui.icon(row.open ? 'chevron-down' : 'chevron-right', { size: 14, color: 'icon-weak' }))];
    if (row.depth > 0 && !row.noBox) {
      children.push(slot(row.clock ? ui.icon('clock', { size: 14, color: 'icon-weak' }) : row.box && ui.checkbox({
        key: `${row.key}:box`,
        text: '',
        label: row.name,
        w: 16,
        checked: row.box.checked,
        indeterminate: row.box.indeterminate,
        help: row.box.help || undefined,
        // a dash chooses the whole plugin
        onChange: () => handleToggleItem(row.box.id, !row.box.checked, target, { undo: Boolean(row.box.undo) }),
      })));
    }
    if (row.icon) {
      children.push(slot(ui.icon(row.icon, { size: 16, color: row.alert ? 'status-warning' : ICON_COLORS[row.tone] || 'icon-base' })));
    }
    children.push(...rowText(row, stacked));
    for (const action of buttons) {
      children.push(ui.button({
        key: `${row.key}:${action.id}`,
        text: action.words,
        label: action.say || `${action.words} for ${about(row.name, row.source)}`,
        help: action.help || (action.title !== action.words ? action.title : undefined),
        ...(action.showIcon ? { icon: action.icon } : {}),
        variant: row.heading || action.quiet ? 'ghost-muted' : 'neutral',
        size: 'small',
        shrink: false,
        disabled: Boolean(action.disabled),
        onPress: () => act(action, target, from),
      }));
    }
    if (others.length > 0) {
      const key = `${row.key}:more`;
      children.push(ui.row({ shrink: false, revealOnHover: true }, [moreButton(key, `More actions for ${about(row.name, row.source)}`,
        () => openMenu(row, { anchorKey: key, align: 'end' }, target, from, others))]));
    } else if (buttons.length > 0 && !row.heading) {
      children.push(ui.row({ w: MORE_WIDTH, shrink: false }, [])); // the buttons of all rows end at the same place
    }
    const corners = row.alert && [...Array(2).fill(foldable ? 8 : 0), ...Array(2).fill(rows[index + 1]?.alert ? 0 : 8)];
    const line = ui.frame({
      key: row.key,
      direction: 'row',
      align: 'center',
      gap: 6,
      w: 'full',
      minH: 28,
      pl: 4 + row.depth * STEP,
      pr: 6,
      ...(row.alert ? { corners } : { radius: 6 }),
      hover: 'surface-hover',
      hoverGroup: true,
      focusable: true,
      role: foldable || press ? 'button' : 'listitem',
      label: [row.name, row.detail, foldable && (row.open ? 'open' : 'folded')].filter(Boolean).join(', '),
      help: [[row.name, row.detail].filter(Boolean).join(' · '), row.help].filter(Boolean).join('\n'), // a narrow panel shortens both
      ...(foldable ? {
        onPress: () => setOpen(row.key, !row.open),
        keys: ['ArrowLeft', 'ArrowRight'],
        onKey: (event) => setOpen(row.key, event.keyName === 'ArrowRight'),
      } : {}),
      ...(press ? { onPress: () => act(press, target, from) } : {}),
      ...(row.actions.length > 0 ? { onContextMenu: ({ x, y }) => openMenu(row, { x, y }, target, from) } : {}),
    }, row.alert && !row.error ? [tint(corners), ...children] : children);
    if (!row.error) {
      return line;
    }
    const reason = longText(row.error, { pl: 48, pr: 6, pb: 4, size: 12, color: 'status-danger' });
    return ui.col({ key: `${row.key}:with-error`, w: 'full' }, [...(row.alert ? [tint(corners)] : []), line, reason]);
  }

  function button(id, text, onPress, props) {
    return ui.button({ key: id, text, size: 'small', onPress, ...props });
  }

  // The two ways to add a repository. prefix: of their keys, where they are drawn a second time.
  function addButtons(location, prefix = '') {
    const blocked = Boolean(viewOf(location).state?.configError);
    const flow = () => flowOf(targetOf(location), viewOf(location).state);
    return [
      button(`${prefix}add-repository`, 'Add repository', () => handleAddRepository(flow()), { disabled: blocked }),
      button(`${prefix}add-local-clone`, 'Add local clone', () => handleAddLocalClone(flow()), { disabled: blocked }),
    ];
  }

  // The first row of the settings page while there is nothing to use, or nothing is chosen anywhere (state.start).
  function startRow(location, start) {
    if (start === 'repository') {
      return { key: 'start', draw: () => ui.col({ w: 'full', gap: 8, pb: 8 }, [
        longText('Add the Git repository that holds your team\'s plugins, or the folder of a clone that you have. Then choose what each project uses, in the Team Plugins panel beside its chat.'),
        ui.row({ gap: 8 }, addButtons(location, 'start-')),
      ]) };
    }
    return start === 'choose' ? { key: 'start', draw: () => ui.col({ w: 'full', pb: 8 }, [
      longText('No project uses anything yet. Open a chat in a project and choose Open as panel: there you choose what it uses.'),
    ]) } : null;
  }

  function drawInterval(minutes) {
    return ui.row({ w: 'full', gap: 8, align: 'center', pl: NAME_AT }, [
      ui.text('Update interval', { color: 'text-weak' }),
      ui.select({
        key: 'interval',
        label: 'Update interval',
        value: String(minutes),
        options: intervalOptions(minutes),
        onChange: (event) => handleSetInterval(event.value),
      }),
    ]);
  }

  // What updates brought in every repository, and the button that marks it all as seen; nothing when there is none. It
  // is where removed items show.
  function drawBanner(repositories, from = null) {
    const total = { new: 0, updated: 0, removed: 0 };
    const seen = {};
    for (const { key, updates } of repositories || []) {
      if (updates && updates.new + updates.updated + updates.removed > 0) {
        total.new += updates.new;
        total.updated += updates.updated;
        total.removed += updates.removed;
        seen[key] = updates.head; // what was shown: a repository that moved since keeps its marks
      }
    }
    const text = countsText(total);
    return text && ui.row({ w: 'full', gap: 8, align: 'center', pl: NAME_AT, pr: 6 }, [
      ui.col({ grow: 1, minW: 0 }, [longText(text, { color: 'text-weak' })]),
      button('mark-seen', 'Mark all seen', async () => {
        const here = from && { location: from.location, row: 'updates', button: 'updates:mark-seen', order: from.rows.map((r) => r.key), done: false };
        const running = handleMarkSeen(seen);
        landing = here;
        await running;
        if (here && landing === here) {
          here.done = true;
          refreshViews();
        }
      }),
    ]);
  }

  // One list for all the rows, so that a row can be scrolled to. renderRow runs later than the drawing that made it, and
  // again for the same row: it only uses the rows and the target of that drawing, and OpenCode refuses a node made before.
  // After an action of a row, once the new state is drawn: where its button is gone, the row that has or takes its place
  // is to be focused. fresh: the rows are of the state after the action.
  function land(rows, location, { fresh, beside }) {
    if (!landing?.done || landing.location !== location || !fresh) {
      return;
    }
    const { row, button: key, words, order, dialog } = landing;
    landing = null;
    const stays = rows.some((r) => (r.draw ? r.key === row : r.actions.some((a) => `${r.key}:${a.id}` === key && Boolean(a.words) === words))); // one that went into the menu is gone too
    // not while the user is in the chat beside the panel
    if (stays || (beside && !dialog && Layout.RegionFocused?.() === false)) {
      return;
    }
    const next = nearestRow(rows, order, row);
    if (next && Layout.Focus) {
      forgetSought();
      sought = { location, key: next, expiry: setTimeout(forgetSought, SEEK_MS) };
    }
  }

  function drawList(rows, target, { narrow = false, fresh = false, beside = false } = {}) {
    land(rows, target.directory, { fresh, beside });
    const at = sought?.location === target.directory ? rows.findIndex((row) => row.key === sought.key) : -1;
    if (at >= 0 && !sought.focusing) {
      const found = sought;
      found.focusing = setTimeout(() => {
        if (sought === found) {
          Layout.Focus(found.key);
          forgetSought(); // or the same row could not be scrolled to again
          refreshViews();
        }
      }, FOCUS_WAIT_MS);
    }
    return ui.frame({ key: 'rows', direction: 'col', w: 'full', role: 'list', label: 'Team plugins', focusGroup: true }, [
      ui.virtualList({
        key: 'list', w: 'full', scrollY: false, count: rows.length, estimatedRowHeight: 28, version: ++drawings,
        rowKey: (i) => rows[i].key,
        renderRow: (i) => (rows[i].draw ? rows[i].draw(rows) : drawRow(rows[i], target, { rows, index: i, narrow })),
        ...(at < 0 ? {} : { scrollToIndex: at }),
      }),
    ]);
  }

  // The settings page has the presets and the repositories, a panel My setup and Catalog (gui/setupRows.js). width: of the
  // panel; the settings page isn't told its own, only whether the window is narrow.
  function drawTree(location, { beside = false, width } = {}) {
    const view = viewOf(location);
    if (view.stale && !view.loading) {
      load(location);
    }
    if (beside && sought?.location && sought.location !== location) {
      forgetSought(); // another project is drawn: the settings page can be open over any
    }
    const { state, error } = view;
    const children = [];
    if (error) {
      children.push(ui.row({ w: 'full', gap: 8 }, [
        ui.col({ grow: 1, minW: 0 }, [longText(`Error: ${error}`, { color: 'status-danger' })]),
        button('retry', 'Retry', () => loadState(location)),
      ]));
    }
    if (state?.configError) {
      const { file, message } = state.configError;
      children.push(longText(
        `Invalid configuration in ${file}: ${message}. Active plugins stay loaded from the last sync until fixed.`,
        { color: 'status-danger' },
      ));
    } else if (state) {
      const options = {
        isOpen: (key, byDefault) => folds.get(key) ?? byDefault,
        isSyncing: (key) => syncing.has('*') || syncing.has(key),
      };
      const place = { location };
      const banner = drawBanner(state.repositories)
        ? { key: 'updates', draw: (rows) => drawBanner(state.repositories, { ...place, rows }) }
        : null;
      const shared = { ...options, banner, syncing: syncing.has('*') };
      let rows;
      if (beside && state.project) {
        rows = panelRows(state, shared);
      } else if (beside) {
        rows = [banner, ...treeRows(state, options)].filter(Boolean);
      } else {
        const interval = { key: 'interval', draw: () => drawInterval(state.updateIntervalMinutes) };
        rows = settingsRows(state, { ...shared, interval, start: startRow(location, state.start) });
      }
      if (rows.length > 0) {
        const narrow = beside ? width < NARROW : Boolean(Layout.Narrow?.());
        children.push(drawList(rows, { directory: location, project: state.project?.key }, {
          narrow, beside, fresh: !view.stale && !view.loading,
        }));
      }
    } else if (!error) {
      children.push(ui.text('Loading…', { color: 'text-weak' }));
    }
    return ui.col({ w: 'full', gap: 12 }, children);
  }

  settingsPage = ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: 'Team Plugins',
    description: 'Your team\'s repositories and presets. Each project chooses its own in the panel.',
    icon: 'cube',
    render: () => drawTree(''),
    renderActions: () => ui.row({ gap: 8 }, [button('open-panel', 'Open as panel', openPanel, { variant: 'ghost-muted', icon: 'layout-right' })]),
  });

  panel = ctx.AddPanel({
    id: PANEL_ID,
    title: 'Team Plugins',
    description: 'Team plugin repositories and what is active',
    icon: 'cube',
    // a window narrower than 768 points offers only the panels that say so: as an entry of its More… menu
    mobile: { title: 'Team Plugins', order: 50, kind: 'menu', icon: 'cube' },
    render: (_view, { directory = '', width }) => ui.col({ w: 'full', h: 'full', scrollY: true, pad: 12, gap: 12 }, [
      drawTree(directory, { beside: true, width }),
    ]),
  });

  let eventSub = null;
  if (Server && typeof Server.OnEvent === 'function') {
    const ev = Server.OnEvent(`rpc.${RPC_ID}.stateChanged`);
    if (ev && typeof ev.Connect === 'function') {
      eventSub = ev.Connect(async () => {
        try {
          await reloadOpenDirectories();
        } catch (err) {
          console.warn('[team-plugins] reload failed:', err && err.message ? err.message : err);
        }
        invalidate();
      });
    }
  }

  if (message) {
    connections.push(message.Changed.Connect(() => onMessage()));
    if (ctx.FocusChanged) {
      connections.push(ctx.FocusChanged.Connect((focused) => {
        if (focused) {
          frontWindow.Set(windowId);
        }
      }));
    }
    onMessage(); // one that came before this window did
  }

  return {
    loadState,
    handleSync,
    handleAddRepository,
    handleAddLocalClone,
    handleSetInterval,
    handleRemoveRepository,
    handleToggleItem,
    handleMarkSeen,
    handleAcceptPaused,
    handleShowDiff,
    handleOpenFile,
    handleShowChanges,
    openPanel,
    getState: () => viewOf('').state,
    dispose: () => {
      disposed = true;
      closeViewer();
      clearTimeout(messageTimer);
      forgetSought();
      for (const connection of connections) {
        connection.Disconnect();
      }
      if (eventSub && typeof eventSub.Disconnect === 'function') {
        eventSub.Disconnect();
      }
    },
  };
}

let pluginMod = null;
let uiMod = null;
try {
  pluginMod = require('@opencode/plugin');
  uiMod = require('@opencode/ui');
} catch {
  // Running outside OpenCode Desktop (e.g., Node unit tests).
}

if (pluginMod && typeof pluginMod.defineWindow === 'function' && uiMod) {
  module.exports = pluginMod.defineWindow((ctx) => createWindowController(ctx, uiMod));
  module.exports.createWindowController = createWindowController;
} else {
  module.exports = { createWindowController };
}
