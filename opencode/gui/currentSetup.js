'use strict';

// The control above the message box and its menu (request 103): plain data first, then how the menu is drawn. view: what
// init.js has of a folder, { state, error }. chat: { directory, sessionId }, without a session for one that wasn't sent.
// Self-contained: see init.js.

const NO_PROJECT = 'This chat has no project yet. Choose one below the message, or open a chat of a project.';
const OPEN_CHAT = 'An open chat keeps the skills it started with.';
const ICONS = { syncing: 'refresh', offline: 'circle-ban-sign' };
const WARNING = { icon: 'warning', tone: 'warning' };

const folderName = (directory) => String(directory).split(/[\\/]/).filter(Boolean).pop() || directory;

// OpenCode opens an unsent chat in the home folder by itself: that is no project that anybody chose.
const hasNoProject = (state, { directory, sessionId }) => !directory || (!sessionId && Boolean(state?.project?.home));

// What the control shows. syncing: whether this window syncs.
function pillOf(view, chat, { syncing = false } = {}) {
  const plain = { label: 'Team plugins', icon: 'cube' };
  const { state, error } = view;
  if (!chat.directory) {
    return plain;
  }
  if (state?.configError || (!state && error)) {
    return { ...plain, ...WARNING, title: `Team plugins: ${error ? 'not available' : 'needs attention'}` };
  }
  const entry = state?.setup?.entry;
  if (!entry || hasNoProject(state, chat)) {
    return plain;
  }
  const shown = { label: entry.label, title: entry.title };
  // the first that applies: unavailable, not configured, syncing, needs attention, offline
  const kind = syncing && entry.state !== 'unconfigured' ? 'syncing' : entry.state;
  if (error) {
    return { ...shown, ...WARNING, title: `${entry.title}, couldn't be read again` };
  }
  return kind === 'warning' ? { ...shown, ...WARNING } : { ...shown, icon: ICONS[kind] || 'cube' };
}

const note = (key, text, more) => ({ key: `current:${key}`, text, ...more });
const button = (key, text, icon, id, more) => ({ key: `current:${key}`, text, icon, action: { id }, ...more });
const settings = () => button('settings', 'Team Plugins settings', 'settings-gear', 'settings');
const retry = () => button('retry', 'Try again', 'refresh', 'retry');
const divider = (key) => ({ key: `current:${key}`, divider: true });

// The additions of the menu, and from two of them the entry that removes them all, apart: one Remove does the same. The
// ids: those shown.
function additionRows(additions) {
  const remove = additions.map((entry) => button(`remove:${entry.id}`, `Remove ${entry.label}`, 'close', 'remove', {
    second: [entry.source, entry.saves].filter(Boolean).join(' · '),
    action: { id: 'remove', entry: entry.id },
  }));
  if (additions.length < 2) {
    return remove;
  }
  const clear = button('clear', `Clear all ${additions.length} temporary additions`, 'trash', 'clear', {
    action: { id: 'clear', ids: additions.map((entry) => entry.id) },
  });
  return [...remove, divider('before-clear'), clear];
}

function setupRows(state, chat) {
  const { project, setup, presets } = state;
  const { active, cost, temporary, problems } = setup;
  const items = active ? `${active.total} active item${active.total === 1 ? '' : 's'}` : 'loading…';
  const additions = temporary.entries;
  const panel = 'Open Team Plugins panel';
  const attention = problems.length > 0 ? { end: `${problems.length} ${problems.length === 1 ? 'needs' : 'need'} attention` } : {};
  return [
    note('heading', `${folderName(project.directory)} · ${project.preset.name} · ${items}`, { heading: true }),
    note('cost', cost ? cost.line : 'Estimate: loading…', cost ? { help: cost.lines.join('\n') } : {}),
    ...(additions.length > 0 ? [note('scope', `Temporary for all chats in this project on this server. ${OPEN_CHAT}`)] : []),
    divider('before-actions'), // above: what there is; below: what can be done
    button('add', 'Add temporarily…', 'plus', 'add', { help: temporary.scope }),
    ...additionRows(additions),
    ...(presets ? [button('switch', 'Switch preset…', 'selector', 'switch')] : []),
    chat.sessionId
      ? button('panel', panel, 'cube', 'panel', attention)
      : note('panel', panel, { icon: 'cube', second: 'Send a first message to open it', ...attention }),
    settings(),
  ];
}

// The rows of the menu: { key, text, heading?, second?, end?, icon?, help?, action? }, or { key, divider }. One without an action
// is only read.
function menuOf(view, chat) {
  const { state, error } = view;
  if (!chat.directory) {
    return [note('message', NO_PROJECT), settings()];
  }
  if (!state) {
    return error
      ? [note('error', `Team Plugins isn't available in this chat: ${error}`), retry(), settings()]
      : [note('message', 'Loading…')];
  }
  const stale = error ? [note('error', `Couldn't be read again: ${error}. This is what was last known.`), retry()] : [];
  const rows = () => {
    if (state.configError) {
      const { file, message } = state.configError;
      return [note('message', `Invalid configuration in ${file}: ${message}. Active plugins stay loaded from the last sync until fixed.`), settings()];
    }
    if (hasNoProject(state, chat)) {
      return [note('message', NO_PROJECT), settings()];
    }
    if (!state.setup?.entry) {
      return [note('message', 'Loading…')];
    }
    if (state.setup.entry.state === 'unconfigured') {
      return [note('message', 'No repository is configured yet.'), settings()];
    }
    return setupRows(state, chat);
  };
  return [...stale, ...rows()];
}

// OpenCode's own menu rows have no heading and no second line. act: what a press does with the row's action.
function drawMenu(ui, rows, act) {
  // a long path has no other place to wrap, and would leave the menu
  const text = (content, props) => ui.text(content.replace(/[\\/]/g, '$&\u200b'), { wrap: true, w: 'full', ...props });
  const drawRow = (row) => {
    if (row.divider) {
      return ui.col({ key: row.key, w: 'full', py: 4 }, [ui.divider({ color: 'border-weak' })]);
    }
    const lines = [
      text(row.text, row.heading ? { weight: 'semibold' } : row.action ? {} : { size: 12, color: 'text-weak' }),
      ...(row.second ? [text(row.second, { size: 12, color: 'text-weak' })] : []),
    ];
    const children = [
      ...(row.icon ? [ui.row({ w: 16, h: 16, center: true, shrink: false }, [ui.icon(row.icon, { size: 16, color: 'icon-base' })])] : []),
      ui.col({ grow: 1, minW: 0 }, lines),
      ...(row.end ? [ui.text(row.end, { shrink: false, size: 12, color: 'status-warning' })] : []),
    ];
    return ui.frame({
      key: row.key,
      direction: 'row',
      align: 'center',
      gap: 8,
      w: 'full',
      px: 8,
      py: 4,
      radius: 6,
      label: [row.text, row.second, row.end, row.action ? '' : row.help].filter(Boolean).join(', '),
      ...(row.help ? { help: row.help } : {}),
      ...(row.action
        ? { minH: 28, hover: 'surface-hover', focusable: true, role: 'button', onPress: () => act(row.action) }
        : {}),
    }, children);
  };
  return ui.frame({ key: 'current-setup', direction: 'col', w: 'full', role: 'group', label: 'Current setup', focusGroup: true }, rows.map(drawRow));
}

module.exports = { pillOf, menuOf, drawMenu };
