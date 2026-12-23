'use strict';

// OpenCode Desktop per-window UI half (contract 1.23).
// Self-contained: never requires files outside opencode/gui/ so it runs cleanly inside Desktop's sandbox.

const RPC_ID = 'team-plugins';
const SETTINGS_PAGE_ID = 'team-plugins';
const DIFF_DIALOG_ID = 'script-diff';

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
  let Tabs = null;
  try {
    Tabs = ctx.GetService('Tabs');
  } catch {
    Tabs = null;
  }

  let state = null;
  let loadError = '';
  let loading = false;
  let syncing = false;
  let loadedOnce = false;
  const expandedPlugins = new Set();
  let settingsPage = null;
  let activeDiff = null;

  function closeActiveDiff() {
    if (activeDiff && activeDiff.doc && typeof activeDiff.doc.Close === 'function') {
      try {
        activeDiff.doc.Close();
      } catch {
        // ignored
      }
    }
    activeDiff = null;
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

  function refreshView() {
    if (settingsPage && typeof settingsPage.Refresh === 'function') {
      settingsPage.Refresh();
    }
  }

  async function loadState() {
    loadedOnce = true;
    loading = true;
    loadError = '';
    refreshView();
    try {
      state = await rpc('getState', {});
    } catch (err) {
      loadError = err && err.message ? err.message : String(err);
    } finally {
      loading = false;
      refreshView();
    }
    return state;
  }

  async function handleSyncNow() {
    syncing = true;
    refreshView();
    try {
      await rpc('syncNow', {});
      await loadState();
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    } finally {
      syncing = false;
      refreshView();
    }
  }

  async function handleAddRepository() {
    if (state && state.configError) {
      return;
    }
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
      await rpc('addRepository', {
        url: String(url).trim(),
        branch: branch.trim(),
      });
      notifySuccess('Repository added');
      await loadState();
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  async function handleRemoveRepository(repo) {
    if (state && state.configError) {
      return;
    }
    const confirmed = await Dialog.ConfirmAsync({
      title: `Remove ${repo.name}?`,
      body: `Deletes the local clone and snapshots for ${repo.url}. Your enabled/excluded IDs are kept in team-plugins.json.`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await rpc('removeRepository', { key: repo.key });
      notifySuccess(`Removed ${repo.name}`);
      await loadState();
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  async function handleToggleItem(id, checked) {
    if (state && state.configError) {
      return;
    }
    try {
      await rpc('toggleItem', { id, checked: Boolean(checked) });
      await loadState();
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  async function handleAcceptPaused(ids, expectedKeys) {
    try {
      const payload = { ids: Array.isArray(ids) ? ids : [ids] };
      if (expectedKeys && typeof expectedKeys === 'object') {
        payload.expectedKeys = expectedKeys;
      }
      await rpc('acceptPaused', payload);
      notifySuccess('Accepted paused script');
      await loadState();
      return true;
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
      await loadState();
      return false;
    }
  }

  async function handleShowDiff(script) {
    try {
      const diffData = await rpc('getDiff', { id: script.id });
      closeActiveDiff();
      const filePath = diffData.path || 'script';
      const doc = Diff.FromFiles([
        {
          path: filePath,
          before: typeof diffData.before === 'string' ? diffData.before : '',
          after: typeof diffData.after === 'string' ? diffData.after : '',
          status: diffData.status || 'modified',
        },
      ]);
      if (doc && typeof doc.Focus === 'function') {
        doc.Focus(filePath);
      }
      activeDiff = { data: diffData, doc, filePath };
      Dialog.Open(DIFF_DIALOG_ID, diffData);
    } catch (err) {
      notifyError(err && err.message ? err.message : err);
    }
  }

  ctx.AddCommand({
    id: 'open-settings',
    title: 'Open Team Plugins settings',
    description: 'Manage team plugin repositories and selections',
    run: () => Layout.OpenSettings(SETTINGS_PAGE_ID),
  });

  ctx.AddDialog({
    id: DIFF_DIALOG_ID,
    title: 'Script changes',
    size: 'large',
    onDismiss() {
      closeActiveDiff();
    },
    render(_view, props) {
      const diffData = (activeDiff && activeDiff.data) || (props && props.data) || {};
      const filePath = (activeDiff && activeDiff.filePath) || diffData.path || 'script';
      let doc = activeDiff && activeDiff.doc;
      if (!doc) {
        doc = Diff.FromFiles([
          {
            path: filePath,
            before: typeof diffData.before === 'string' ? diffData.before : '',
            after: typeof diffData.after === 'string' ? diffData.after : '',
            status: diffData.status || 'modified',
          },
        ]);
        if (doc && typeof doc.Focus === 'function') {
          doc.Focus(filePath);
        }
        activeDiff = { data: diffData, doc, filePath };
      }
      return ui.col(
        { w: 'full', h: 'full', gap: 12, pad: 16 },
        [
          ui.text(diffData.title || filePath || 'Script diff'),
          ui.diffView({
            diff: doc,
            mode: 'unified',
            file: filePath,
            expand: true,
            grow: 1,
            minH: 0,
            w: 'full',
          }),
          ui.row({ gap: 8 }, [
            ui.button({
              text: 'Accept',
              variant: 'primary',
              onPress: async () => {
                if (diffData.id) {
                  const expectedKeys = diffData.componentKey ? { [diffData.id]: diffData.componentKey } : undefined;
                  await handleAcceptPaused([diffData.id], expectedKeys);
                }
                closeActiveDiff();
                Dialog.Close();
              },
            }),
            ui.button({
              text: 'Close',
              onPress: () => {
                closeActiveDiff();
                Dialog.Close();
              },
            }),
          ]),
        ],
      );
    },
  });

  // Paths and git errors can be longer than the page. Text wraps only when told to, inside a box with a width.
  function longText(text) {
    return ui.text(text, { wrap: true, w: 'full' });
  }

  function renderRepositories(configBlocked) {
    const repos = state && Array.isArray(state.repositories) ? state.repositories : [];
    if (repos.length === 0) {
      return ui.text('No repositories configured yet.');
    }
    return ui.col(
      { gap: 8 },
      repos.map((repo) => {
        const badges = [ui.badge({ text: repo.status || 'idle' })];
        if (repo.branch) {
          badges.push(ui.badge({ text: repo.branch }));
        }
        const details = [longText(`${repo.name} — ${repo.url}`), ...badges];
        if (repo.error) {
          details.push(longText(repo.error));
        }
        return ui.row({ w: 'full', gap: 8 }, [
          ui.col({ gap: 4, grow: 1, minW: 0 }, details),
          ui.button({
            text: 'Remove',
            disabled: configBlocked,
            onPress: () => handleRemoveRepository(repo),
          }),
        ]);
      }),
    );
  }

  function renderPausedScriptRow(script) {
    const label = `${script.repoName ? `${script.repoName} / ` : ''}${script.pluginName}: ${script.rel}`;
    const expectedKeys = script.componentKey ? { [script.id]: script.componentKey } : undefined;
    return ui.row({ gap: 8 }, [
      ui.text(label),
      ui.badge({ text: script.reason || 'changed' }),
      ui.button({
        text: 'Show changes',
        onPress: () => handleShowDiff(script),
      }),
      ui.button({
        text: 'Accept',
        onPress: () => handleAcceptPaused([script.id], expectedKeys),
      }),
    ]);
  }

  function renderPluginRow(plugin, configBlocked) {
    const open = expandedPlugins.has(plugin.id);
    const body = [];

    for (const item of plugin.items || []) {
      const badges = [ui.badge({ text: item.kind })];
      if (item.collision) {
        badges.push(ui.badge({ text: `collision: ${item.collision.winner}` }));
      }
      for (const warn of item.warnings || []) {
        badges.push(ui.badge({ text: warn }));
      }
      body.push(
        ui.row({ gap: 8 }, [
          ui.checkbox({
            text: item.name,
            checked: Boolean(item.selected),
            disabled: configBlocked,
            onChange: (event) => handleToggleItem(item.id, event.checked),
          }),
          ...badges,
        ]),
      );
    }

    for (const script of plugin.pausedScripts || []) {
      body.push(renderPausedScriptRow(script));
    }

    if (Array.isArray(plugin.unsupported) && plugin.unsupported.length > 0) {
      body.push(ui.text('Not loaded in OpenCode'));
      for (const u of plugin.unsupported) {
        body.push(longText(`• ${u.name} (${u.kind}): ${u.state ? `${u.state}. ` : ''}${u.reason}`));
      }
    }

    const badgeText =
      plugin.pausedCount > 0
        ? `${plugin.pausedCount} paused`
        : plugin.collisionCount > 0
          ? `${plugin.collisionCount} collision`
          : undefined;

    return ui.row({ w: 'full', gap: 8 }, [
      ui.checkbox({
        text: plugin.displayName || plugin.name,
        checked: Boolean(plugin.checked),
        indeterminate: Boolean(plugin.indeterminate),
        disabled: configBlocked,
        onChange: () => {
          // Clicking unchecked or indeterminate enables whole plugin; clicking checked disables it.
          handleToggleItem(plugin.id, !plugin.checked);
        },
      }),
      ui.col({ grow: 1, minW: 0 }, [
        ui.collapsible(
          {
            title: `${plugin.repoName}:${plugin.name}`,
            open,
            badge: badgeText,
            onToggle: (event) => {
              if (event && event.open) {
                expandedPlugins.add(plugin.id);
              } else {
                expandedPlugins.delete(plugin.id);
              }
              refreshView();
            },
          },
          body,
        ),
      ]),
    ]);
  }

  settingsPage = ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: 'Team Plugins',
    description: 'Sync team plugin repositories and pick active skills, rules and commands.',
    render() {
      if (!loadedOnce && !loading) {
        loadState();
      }
      const configBlocked = Boolean(state && state.configError);
      const children = [
        ui.row({ gap: 8 }, [
          ui.button({
            text: 'Sync now',
            loading: syncing,
            onPress: () => handleSyncNow(),
          }),
          ui.button({
            text: 'Add repository',
            disabled: configBlocked,
            onPress: () => handleAddRepository(),
          }),
        ]),
      ];

      if (loadError) {
        children.push(
          ui.row({ w: 'full', gap: 8 }, [
            ui.col({ grow: 1, minW: 0 }, [longText(`Error: ${loadError}`)]),
            ui.button({
              text: 'Retry',
              onPress: () => loadState(),
            }),
          ]),
        );
      }

      if (state && state.configError) {
        children.push(
          longText(
            `Invalid configuration in ${state.configError.file}: ${state.configError.message}. Active plugins stay loaded from the last sync until fixed.`,
          ),
        );
      }

      children.push(ui.text('Repositories'));
      children.push(renderRepositories(configBlocked));

      const paused = state && Array.isArray(state.pausedScripts) ? state.pausedScripts : [];
      if (paused.length > 0) {
        children.push(ui.text('Paused scripts'));
        for (const script of paused) {
          children.push(renderPausedScriptRow(script));
        }
      }

      const plugins = state && Array.isArray(state.plugins) ? state.plugins : [];
      if (plugins.length > 0) {
        children.push(ui.text('Plugins'));
        for (const plugin of plugins) {
          children.push(renderPluginRow(plugin, configBlocked));
        }
      }

      return ui.col({ w: 'full', gap: 12 }, children);
    },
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
        await loadState();
      });
    }
  }

  return {
    loadState,
    handleSyncNow,
    handleAddRepository,
    handleRemoveRepository,
    handleToggleItem,
    handleAcceptPaused,
    handleShowDiff,
    getState: () => state,
    dispose: () => {
      closeActiveDiff();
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
