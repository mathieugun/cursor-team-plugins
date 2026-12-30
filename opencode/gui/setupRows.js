'use strict';

// The rows of the panel, as plain data: My setup, then Catalog with the rows of tree.js. init.js draws them.

const { COVERED_HELP, KIND_ICONS, RETRY_HELP, presetRow, temporaryActions, treeRows } = require('./tree');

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

const addRow = (scope, depth) => row({
  key: 'add-temporary', depth, icon: 'plus', name: 'Add temporarily…', help: scope, press: 'temporary-add',
  actions: [{ id: 'temporary-add', title: 'Add temporarily…', icon: 'plus', help: scope }],
});

// A choice that was added: its row, and those of its items unless it is a single item, whose state the row then has.
function entryRows(entry, isOpen, placeOf) {
  const key = `temporary:${entry.id}`;
  const single = entry.single ? entry.items[0] : null;
  const keep = (item) => (item?.temporaryOnly ? [{ id: 'temporary-keep', title: 'Keep in this project', icon: 'check', item: item.id }] : []);
  const head = row({
    key,
    depth: 2,
    ...(single ? {} : { open: isOpen(key, false) }),
    icon: 'clock',
    name: entry.label,
    detail: [single ? single.state : `${entry.count} item${entry.count === 1 ? '' : 's'}`, entry.source, entry.saves].filter(Boolean).join(' · '),
    help: [
      `Removing it turns off ${entry.removes} item${entry.removes === 1 ? '' : 's'} now.`,
      entry.saves?.startsWith('Saves ~') && 'An open chat keeps the skills it started with.',
      single?.help,
    ].filter(Boolean).join('\n'),
    ...(single?.openable ? { press: 'file' } : {}),
    actions: [
      ...keep(single),
      { id: 'temporary-remove', title: 'Remove temporary addition', icon: 'trash', suppliers: [entry] },
      ...(single?.openable ? [{ id: 'file', title: 'Open file', icon: 'file-document', item: { id: single.id } }] : []),
    ],
  });
  if (single || !head.open) {
    return [head];
  }
  return [head, ...entry.items.map((item) => {
    const place = placeOf.get(item.id);
    return row({
      key: `temporary-item:${entry.id}:${item.id}`,
      depth: 3,
      icon: KIND_ICONS[item.kind] || 'file-document',
      name: item.name,
      detail: item.detail,
      help: item.help,
      ...(item.openable ? { press: 'file' } : {}),
      actions: [
        ...keep(item),
        ...(place ? [{ id: 'reveal', title: 'Reveal in Catalog', icon: 'folder', to: place }] : []),
        ...(item.openable ? [{ id: 'file', title: 'Open file', icon: 'file-document', item: { id: item.id } }] : []),
      ],
    });
  })];
}

// The temporary additions of the project, between its customizations and what runs.
function temporaryRows({ scope, entries }, isOpen, placeOf) {
  if (entries.length === 0) {
    return [addRow(scope, 1)];
  }
  const head = row({
    key: 'temporary',
    depth: 1,
    open: isOpen('temporary', true),
    name: 'Temporary',
    detail: String(entries.length),
    help: scope,
    alwaysShowActions: true,
    actions: [
      { id: 'temporary-add', title: 'Add temporarily…', icon: 'plus', help: scope },
      { id: 'temporary-clear', title: 'Clear all', icon: 'trash' },
    ],
  });
  if (!head.open) {
    return [head];
  }
  return [
    head,
    row({ key: 'temporary-scope', depth: 2, name: scope, wrapped: true }),
    ...entries.flatMap((entry) => entryRows(entry, isOpen, placeOf)),
    addRow(scope, 2),
  ];
}

// placeOf: item id -> where its row is in Catalog.
function activeItemRow(item, kind, placeOf, additions) {
  const place = item.gone ? null : placeOf.get(item.id);
  const reveal = place ? [{ id: 'reveal', title: 'Reveal in Catalog', icon: 'folder', to: place }] : [];
  const file = item.openable ? [{ id: 'file', title: 'Open file', icon: 'file-document', item: { id: item.id } }] : [];
  const temporary = temporaryActions({ ...item, selected: item.checked }, additions);
  const only = temporary.length > 0 && !item.checked; // only an addition has it: a clock, and no box
  const help = temporary.length > 0 ? COVERED_HELP : '';
  return row({
    key: `active:${item.key}`,
    depth: 3,
    noBox: false,
    ...(item.gone || only ? {} : {
      box: { id: item.id, checked: item.checked, indeterminate: false, undo: true, help: item.checked ? help : 'Tick to add it to this project.' },
    }),
    ...(only ? { clock: true } : {}),
    icon: KIND_ICONS[kind],
    name: item.name,
    detail: [item.source, item.note].filter(Boolean).join(' · '),
    tone: item.gone ? 'faint' : item.note && !item.quiet ? 'warning' : '',
    help: item.help,
    ...(file.length > 0 ? { press: 'file' } : {}),
    actions: [...reveal, ...file, ...temporary],
  });
}

const placesOf = (plugins) => new Map(plugins.flatMap((plugin) => [...(plugin.items || []), ...(plugin.unsupported || [])]
  .map((item) => [item.id, { repo: plugin.repoKey, plugin: plugin.id, item: `item:${item.id}` }])));

function activeRows(setup, placeOf, isOpen) {
  const { active, undo, cost } = setup;
  const head = row({
    key: 'active',
    depth: 1,
    open: isOpen('active', false),
    name: 'Active items',
    detail: active ? [String(active.total), cost?.text && `${cost.text} tokens`].filter(Boolean).join(' · ') : 'loading…',
    help: ['What OpenCode was given in this project', ...(cost?.lines || [])].join('\n'),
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
  const additions = new Map((setup.temporary?.entries || []).map((entry) => [entry.id, entry]));
  for (const group of active?.groups || []) {
    const key = `active-group:${group.kind}`;
    const open = isOpen(key, false);
    rows.push(row({ key, depth: 2, open, name: group.label, detail: String(group.items.length) }));
    if (open) {
      rows.push(...group.items.map((item) => activeItemRow(item, group.kind, placeOf, additions)));
    }
  }
  return rows;
}

// In place of the preset and Active items while nothing is chosen (state.start): only the ways to start.
function chooseRows(state) {
  const repositories = state.repositories || [];
  const repo = repositories.find((r) => (state.plugins || []).some((p) => p.repoKey === r.key)) || repositories[0];
  const way = (key, name, icon, id, more) => row({
    key, depth: 1, icon, name, press: id, actions: [{ id, title: name, icon, ...more }],
  });
  return [
    row({ key: 'start', depth: 1, name: 'Nothing is chosen for this project yet.', wrapped: true }),
    way('start-preset', 'Choose a preset…', 'sliders', 'preset-pick', { state }),
    way('start-browse', 'Browse catalog', 'folder', 'reveal', { to: { repo: repo.key } }),
    addRow(state.setup.temporary.scope, 1),
  ];
}

const repositoryRows = () => [
  row({
    key: 'start', depth: 1, wrapped: true,
    name: 'No repository is configured yet. Your team\'s plugins come from a Git repository, or from a clone of it on this computer.',
  }),
  row({
    key: 'start-settings', depth: 1, icon: 'settings-gear', name: 'Add a repository in Settings…', press: 'settings',
    actions: [{ id: 'settings', title: 'Add a repository in Settings…', icon: 'settings-gear' }],
  }),
];

// The rows of My setup. Without a repository, only what is left of the project has any beside the way to add one.
function mySetupRows(state, isOpen) {
  if (state.start === 'choose') {
    return chooseRows(state);
  }
  const none = state.start === 'repository';
  const rows = none ? repositoryRows() : [];
  const preset = presetRow(state);
  if (preset && !(none && state.project.followsDefault)) {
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
    const placeOf = placesOf(state.plugins || []);
    // without a repository there is nothing to add
    if (setup.temporary && !(none && setup.temporary.entries.length === 0)) {
      rows.push(...temporaryRows(setup.temporary, isOpen, placeOf));
    }
    if (!none || setup.undo || setup.active?.total !== 0) {
      rows.push(...activeRows(setup, placeOf, isOpen));
    }
  }
  return rows;
}

// state: the answer of getState for a project. banner: the row that init.js draws itself, { key, draw } or null. syncing:
// whether this window syncs all repositories.
function panelRows(state, { isOpen, isSyncing, now, syncing = false, banner = null }) {
  const heading = (key, name, actions = []) => row({ key, depth: 0, open: isOpen(key, true), heading: true, name, actions, alwaysShowActions: true });
  const mine = heading('section:setup', 'My setup');
  const rows = [mine];
  if (mine.open) {
    rows.push(...mySetupRows(state, isOpen));
  }
  if (state.start === 'repository') {
    return rows; // no Catalog: there is nothing in it
  }
  const catalog = heading('section:catalog', 'Catalog', [{ id: 'sync-all', title: 'Sync now', icon: 'refresh', disabled: syncing }]);
  rows.push(catalog);
  if (catalog.open) {
    rows.push(...[banner].filter(Boolean), ...treeRows(state, { isOpen, isSyncing, now }));
    rows.push(row({
      key: 'manage', depth: 0, icon: 'settings-gear', name: 'Manage repositories…', help: 'Add and remove repositories in Settings',
      press: 'settings', actions: [{ id: 'settings', title: 'Manage repositories…', icon: 'settings-gear' }],
    }));
  }
  return rows;
}

module.exports = { panelRows };
