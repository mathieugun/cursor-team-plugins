'use strict';

// The rows of the panel, as plain data: My setup, then Catalog with the rows of tree.js. init.js draws them.

const { KIND_ICONS, RETRY_HELP, presetRow, treeRows } = require('./tree');

// A row of My setup: depth only indents it, and it keeps no room for a box.
const row = (one) => ({ detail: '', tone: '', help: '', actions: [], noBox: true, ...one });

function problemRow(problem) {
  const reveal = problem.reveal.repo ? [{ id: 'reveal', title: 'Reveal in Catalog', icon: 'folder', to: problem.reveal }] : [];
  return row({
    key: `problem:${problem.key}`,
    depth: 2,
    name: problem.name,
    detail: [problem.text, problem.source].filter(Boolean).join(' · '),
    tone: 'warning',
    help: problem.help,
    ...(reveal.length > 0 ? { press: 'reveal' } : {}),
    alwaysShowActions: Boolean(problem.retry),
    actions: [...reveal, ...(problem.retry ? [{ id: 'retry', title: 'Try again', icon: 'refresh', help: RETRY_HELP, ref: problem.retry }] : [])],
  });
}

function customizationRows(customizations, preset, isOpen) {
  const head = row({
    key: 'customizations',
    depth: 1,
    open: isOpen('customizations', false),
    name: 'Project customizations',
    detail: `+${customizations.added} −${customizations.excluded}`,
    help: customizations.help,
    actions: [{ id: 'reset-all', title: 'Reset project customizations…', icon: 'trash', preset }],
  });
  return [head, ...(head.open ? customizations.items.map((choice) => row({
    key: `choice:${choice.id}`,
    depth: 2,
    name: choice.label,
    detail: choice.detail,
    help: choice.help,
    actions: [{ id: 'reset', title: 'Remove customization', icon: 'trash', choice: choice.id }],
  })) : [])];
}

// placeOf: item id -> where its row is in Catalog.
function activeItemRow(item, kind, placeOf) {
  const place = item.gone ? null : placeOf.get(item.id);
  const reveal = place ? [{ id: 'reveal', title: 'Reveal in Catalog', icon: 'folder', to: place }] : [];
  const file = item.openable ? [{ id: 'file', title: 'Open file', icon: 'file-document', item: { id: item.id } }] : [];
  return row({
    key: `active:${item.key}`,
    depth: 3,
    noBox: false,
    ...(item.gone ? {} : {
      box: { id: item.id, checked: item.checked, indeterminate: false, undo: true, help: item.checked ? '' : 'Tick to add it to this project.' },
    }),
    icon: KIND_ICONS[kind],
    name: item.name,
    detail: [item.source, item.note].filter(Boolean).join(' · '),
    tone: item.gone ? 'faint' : item.note ? 'warning' : '',
    help: item.help,
    ...(file.length > 0 ? { press: 'file' } : {}),
    actions: [...reveal, ...file],
  });
}

function activeRows(setup, plugins, isOpen) {
  const { active, undo } = setup;
  const head = row({
    key: 'active',
    depth: 1,
    open: isOpen('active', false),
    name: 'Active items',
    detail: active ? String(active.total) : 'loading…',
    help: 'What OpenCode was given in this project',
  });
  if (!head.open) {
    return [head];
  }
  const rows = [head];
  if (undo) {
    rows.push(row({
      key: 'undo',
      depth: 2,
      name: `Undo: ${undo.label} removed`,
      help: 'Restore what this project said about it before',
      press: 'undo',
      alwaysShowActions: true,
      actions: [{ id: 'undo', title: 'Undo', icon: 'refresh', item: undo.id }],
    }));
  }
  const placeOf = new Map(plugins.flatMap((plugin) => [...(plugin.items || []), ...(plugin.unsupported || [])]
    .map((item) => [item.id, { repo: plugin.repoKey, plugin: plugin.id, item: `item:${item.id}` }])));
  for (const group of active?.groups || []) {
    const key = `active-group:${group.kind}`;
    const open = isOpen(key, false);
    rows.push(row({ key, depth: 2, open, name: group.label, detail: String(group.items.length) }));
    if (open) {
      rows.push(...group.items.map((item) => activeItemRow(item, group.kind, placeOf)));
    }
  }
  return rows;
}

// state: the answer of getState for a project. extras: the rows that init.js draws itself, { banner, empty }, each
// { key, draw } or null. syncing: whether this window syncs all repositories.
function panelRows(state, { isOpen, isSyncing, now, syncing = false, banner = null, empty = null }) {
  const heading = (key, name, actions = []) => row({ key, depth: 0, open: isOpen(key, true), heading: true, name, actions, alwaysShowActions: true });
  const mine = heading('section:setup', 'My setup');
  const rows = [mine];
  if (mine.open) {
    const preset = presetRow(state);
    if (preset) {
      rows.push({ ...preset, depth: 1, noBox: true });
    }
    const setup = state.setup;
    if (setup?.problems.length > 0) {
      const open = isOpen('attention', true);
      rows.push(row({ key: 'attention', depth: 1, open, name: 'Needs attention', detail: String(setup.problems.length), tone: 'warning' }));
      if (open) {
        rows.push(...setup.problems.map(problemRow));
      }
    }
    if (setup?.customizations) {
      rows.push(...customizationRows(setup.customizations, state.project.preset.name, isOpen));
    }
    if (setup) {
      rows.push(...activeRows(setup, state.plugins || [], isOpen));
    }
  }
  const catalog = heading('section:catalog', 'Catalog', [{ id: 'sync-all', title: 'Sync now', icon: 'refresh', disabled: syncing }]);
  rows.push(catalog);
  if (catalog.open) {
    rows.push(...[banner].filter(Boolean), ...treeRows(state, { isOpen, isSyncing, now }), ...[empty].filter(Boolean));
    rows.push(row({
      key: 'manage', depth: 0, icon: 'settings-gear', name: 'Manage repositories…', help: 'Add and remove repositories in Settings',
      press: 'settings', actions: [{ id: 'settings', title: 'Manage repositories…', icon: 'settings-gear' }],
    }));
  }
  return rows;
}

module.exports = { panelRows };
