'use strict';

// OpenCode Desktop per-window UI half (contract 1.23).
// Self-contained: never requires files outside opencode/gui/ so it runs cleanly inside Desktop's sandbox.

const { drawMenu, menuOf, pillOf } = require('./currentSetup');
const { createPresetFlows } = require('./presets');
const { ACCEPT_SCOPE, countsText, treeRows } = require('./tree');
const { panelRows } = require('./setupRows');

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
        return removeFromMenu(null, target);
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
              await handleAcceptPaused([accept.id], accept.componentKey ? { [accept.id]: accept.componentKey } : undefined);
              close();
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
    settings: () => Layout.OpenSettings(SETTINGS_PAGE_ID),
    accept: ({ script }) => handleAcceptPaused([script.id], script.componentKey ? { [script.id]: script.componentKey } : undefined),
    'preset-pick': ({ state }, target) => presets.pick(flowOf(target, state), state),
    'preset-save': ({ state }, target) => presets.saveSetup(flowOf(target, state)),
    'preset-absorb': ({ state }, target) => presets.saveCustomizations(flowOf(target, state)),
    'preset-manage': () => Layout.OpenSettings(SETTINGS_PAGE_ID),
    'preset-new': (_action, target) => presets.create(flowOf(target)),
    'preset-edit': ({ preset }, target) => presets.edit(flowOf(target), preset.id, preset.name),
    'preset-duplicate': ({ preset }, target) => presets.duplicate(flowOf(target), preset),
    'preset-rename': ({ preset }, target) => presets.rename(flowOf(target), preset),
    'preset-default': ({ preset }, target) => presets.makeDefault(flowOf(target), preset),
    'preset-delete': ({ preset }, target) => presets.remove(flowOf(target), preset),
    'team-open': ({ preset }, target) => presets.openTeam(flowOf(target), preset),
    'temporary-add': ({ source, label }, target) => (source ? presets.choose(flowOf(target), source, label) : presets.openTemporary(flowOf(target))),
    'temporary-remove': ({ suppliers }, target) => handleRemoveTemporary(suppliers, target),
    'temporary-clear': (_action, target) => handleTemporary('removeTemporary', { ids: null }, target),
    'temporary-keep': ({ item }, target) => handleTemporary('keepTemporary', { id: item }, target),
  };

  function act(action, target) {
    userActed();
    return ACTIONS[action.id](action, target);
  }

  async function openMenu(row, { x, y }, target) {
    const picked = await Menu.OpenAsync({
      x,
      y,
      label: row.name,
      items: row.actions.map((a) => ({ id: a.id, title: a.title, icon: a.icon, danger: a.danger, enabled: !a.disabled })),
    });
    const action = row.actions.find((a) => a.id === picked);
    if (action) {
      await act(action, target);
    }
  }

  function setOpen(key, open) {
    userActed();
    folds.set(key, open);
    refreshViews();
  }

  const NAME_COLORS = { paused: 'status-info', danger: 'text-strong', faint: 'text-weaker' };
  const DETAIL_COLORS = { paused: 'status-info', warning: 'status-warning', danger: 'status-danger', faint: 'text-weaker' };
  const ICON_COLORS = { paused: 'status-info', danger: 'status-danger', faint: 'icon-weaker' };

  // target: where the row's box sends its change (handleToggleItem).
  function drawRow(row, target) {
    if (row.wrapped) {
      return longText(row.name, { key: row.key, pl: 24 + row.depth * 18, pr: 6, pb: 4, size: 12, color: 'text-weak' });
    }
    const foldable = row.open !== undefined;
    const press = row.actions.find((a) => a.id === row.press);
    const slot = (child) => ui.row({ w: 16, h: 16, center: true, shrink: false }, child ? [child] : []);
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
    children.push(
      ...(row.heading ? [] : [slot(row.icon && ui.icon(row.icon, { size: 16, color: ICON_COLORS[row.tone] || 'icon-base' }))]),
      ui.text(row.name, {
        truncate: true, shrink: true, minW: 0, color: NAME_COLORS[row.tone] || row.letterColor || 'text-strong',
        ...(row.heading ? { weight: 'semibold' } : {}),
      }),
      ui.text(row.detail || '', { truncate: true, grow: 1, minW: row.detail ? 32 : 0, size: 12, color: DETAIL_COLORS[row.tone] || 'text-weak' }),
    );
    if (row.actions.length > 0) {
      children.push(ui.row({ gap: 2, shrink: false, revealOnHover: !row.alwaysShowActions }, row.actions.map((action) => ui.iconButton({
        key: `${row.key}:${action.id}`,
        icon: action.icon,
        label: action.title,
        help: action.help || action.title,
        size: 'small',
        disabled: Boolean(action.disabled),
        onPress: () => act(action, target),
      }))));
    }
    if (row.letter) {
      children.push(ui.text(row.letter, { w: 12, shrink: false, textAlign: 'center', weight: 'semibold', size: 12, color: row.letterColor }));
    }
    const line = ui.frame({
      key: row.key,
      direction: 'row',
      align: 'center',
      gap: 6,
      w: 'full',
      minH: 28,
      pl: 4 + row.depth * 18,
      pr: 6,
      radius: 6,
      hover: 'surface-hover',
      hoverGroup: true,
      focusable: true,
      role: foldable || press ? 'button' : 'listitem',
      label: [row.name, [row.detail, row.mark].filter(Boolean).join(' · '), foldable && (row.open ? 'open' : 'folded')].filter(Boolean).join(', '),
      help: [[row.name, row.detail].filter(Boolean).join(' · '), row.help].filter(Boolean).join('\n'), // a narrow panel shortens both
      ...(foldable ? {
        onPress: () => setOpen(row.key, !row.open),
        keys: ['ArrowLeft', 'ArrowRight'],
        onKey: (event) => setOpen(row.key, event.keyName === 'ArrowRight'),
      } : {}),
      ...(press ? { onPress: () => act(press, target) } : {}),
      ...(row.actions.length > 0 ? { onContextMenu: (event) => openMenu(row, event, target) } : {}),
    }, children);
    return row.error
      ? ui.col({ key: `${row.key}:with-error`, w: 'full' }, [line, longText(row.error, { pl: 48, pr: 6, pb: 4, size: 12, color: 'status-danger' })])
      : line;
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

  function drawActions(location) {
    return [button('sync-now', 'Sync now', () => handleSync(), { loading: syncing.has('*') }), ...addButtons(location)];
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
    return ui.row({ w: 'full', gap: 8, align: 'center' }, [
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
  function drawBanner(repositories) {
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
    return text && ui.row({ w: 'full', gap: 8, align: 'center' }, [
      ui.col({ grow: 1, minW: 0 }, [longText(text)]),
      button('mark-seen', 'Mark all seen', () => handleMarkSeen(seen)),
    ]);
  }

  // One list for all the rows, so that a row can be scrolled to. renderRow runs later than the drawing that made it, and
  // again for the same row: it only uses the rows and the target of that drawing, and OpenCode refuses a node made before.
  function drawList(rows, target) {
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
        renderRow: (i) => (rows[i].draw ? rows[i].draw() : drawRow(rows[i], target)),
        ...(at < 0 ? {} : { scrollToIndex: at }),
      }),
    ]);
  }

  // The settings page shows the tree, and has the interval; a panel also has My setup, above Catalog.
  function drawTree(location, { beside = false } = {}) {
    const view = viewOf(location);
    if (view.stale && !view.loading) {
      load(location);
    }
    if (beside && sought && sought.location !== location) {
      forgetSought(); // another project is drawn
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
      if (!beside) {
        children.push(drawInterval(state.updateIntervalMinutes));
      }
      // whose choices the boxes change
      if (state.project) {
        children.push(ui.row({ w: 'full', gap: 8, align: 'center' }, [
          // text wraps at a space or a hyphen only: the zero-width space lets a path wrap after each folder too
          ui.col({ grow: 1, minW: 0 }, [longText(state.project.directory.replace(/[\\/]/g, '$&\u200b'), { size: 12, color: 'text-weak' })]),
          ui.iconButton({
            key: 'settings', icon: 'settings-gear', label: 'Team Plugins settings', help: 'Team Plugins settings', size: 'small',
            onPress: () => act({ id: 'settings' }),
          }),
        ]));
      }
      const banner = drawBanner(state.repositories) ? { key: 'updates', draw: () => drawBanner(state.repositories) } : null;
      const rows = beside && state.project
        ? panelRows(state, { ...options, banner, syncing: syncing.has('*') })
        : [!beside && startRow(location, state.start), banner, ...treeRows(state, options)].filter(Boolean);
      if (rows.length > 0) {
        children.push(drawList(rows, { directory: location, project: state.project?.key }));
      }
    } else if (!error) {
      children.push(ui.text('Loading…', { color: 'text-weak' }));
    }
    return ui.col({ w: 'full', gap: 12 }, children);
  }

  settingsPage = ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: 'Team Plugins',
    description: 'Team plugin repositories. Choose what a project uses in the Team Plugins panel beside its chat.',
    icon: 'cube',
    render: () => drawTree(''),
    renderActions: () => ui.row({ gap: 8 }, [...drawActions(''), button('open-panel', 'Open as panel', openPanel)]),
  });

  panel = ctx.AddPanel({
    id: PANEL_ID,
    title: 'Team Plugins',
    description: 'Team plugin repositories and what is active',
    icon: 'cube',
    // a window narrower than 768 points offers only the panels that say so: as an entry of its More… menu
    mobile: { title: 'Team Plugins', order: 50, kind: 'menu', icon: 'cube' },
    render: (_view, { directory = '' }) => ui.col({ w: 'full', h: 'full', scrollY: true, pad: 12, gap: 12 }, [
      drawTree(directory, { beside: true }),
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
