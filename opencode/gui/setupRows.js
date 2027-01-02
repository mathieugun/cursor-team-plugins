'use strict';

// The rows of the panel, as plain data: My setup, then Catalog with the rows of tree.js. init.js draws them.

const {
  ADD_TITLE, COVERED_HELP, KIND_ICONS, differingEnds, diffAction, libraryRows, pathOf, presetRow, retryAction, syncAgain,
  tellApart, temporaryActions, treeRows, withWords,
} = require('./tree');

// A row of My setup: depth only indents it, and it keeps no room for a box.
const row = (one) => ({ detail: '', tone: '', help: '', actions: [], noBox: true, ...one });
const lines = (...parts) => parts.filter(Boolean).join('\n');
const joined = (...parts) => parts.filter(Boolean).join(' · ');
const folderName = (directory) => String(directory).split(/[\\/]/).filter(Boolean).pop() || directory;
const syncAll = (disabled) => withWords('Sync now', { id: 'sync-all', title: 'Sync now', icon: 'refresh', disabled, say: 'Sync now, all repositories' });

// The button of a problem: what repairs it, where something does. syncing(repository key): whether one is being synced.
function problemButton(problem, syncing) {
  if (problem.paused) {
    return [diffAction(problem.paused)];
  }
  if (problem.retry) {
    return [retryAction(problem.retry)];
  }
  if (problem.sync) {
    return [syncAgain({ key: problem.sync }, syncing(problem.sync))];
  }
  return problem.syncAll ? [syncAll(syncing('*'))] : [];
}

// A problem of a repository has no source: its name is one. Two of one name say where they differ.
function problemRows(problems, repositories, syncing) {
  const places = repositories.map((repo) => (repo.local ? repo.path : repo.url) || '');
  const ends = new Map(differingEnds(places).map((end, i) => [repositories[i].key, { end, place: places[i] }]));
  const ofRepo = (problem) => (problem.source || problem.reveal?.item ? null : ends.get(problem.reveal?.repo)); // `2 items` has an item, and no source
  const group = problems.map((problem) => ({
    name: problem.name,
    apart: [problem.source || ofRepo(problem)?.end || '', problem.pluginName || '', problem.path || ''],
  }));
  const apart = tellApart(group);
  return problems.map((problem, i) => {
    const place = problem.reveal?.repo ? problem.reveal : null;
    const repo = ofRepo(problem);
    const more = apart[i].filter((part) => part !== problem.source);
    return row({
      key: `problem:${problem.key}`,
      depth: 2,
      alert: true,
      name: problem.name,
      source: repo?.place || joined(problem.source, ...more),
      ...(group.some((one, j) => j !== i && one.name === problem.name) ? { same: true } : {}),
      detail: joined(problem.text, problem.source, ...more),
      tone: 'warning',
      help: lines(problem.help, repo?.place, joined(problem.source, problem.pluginName, problem.path)),
      // without a place in Catalog, nothing else says the whole reason
      ...(place ? { press: 'reveal' } : { error: problem.help }),
      actions: [
        ...problemButton(problem, syncing),
        ...(place ? [{ id: 'reveal', title: 'Reveal in Catalog', icon: 'folder', to: place }] : []),
      ],
    });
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
    source: choice.detail,
    ...(customizations.items.some((other) => other !== choice && other.label === choice.label) ? { same: true } : {}),
    detail: choice.detail, // tells two of one name apart already (lib/setupTree.js)
    help: lines(choice.help, choice.detail),
    actions: [{ id: 'reset', title: 'Remove customization', icon: 'trash', choice: choice.id }],
  })) : [])];
}

// The name of a row that is itself the action says what it does: it has no menu.
const addRow = (scope, depth) => row({
  key: 'add-temporary', depth, icon: 'plus', name: 'Add temporarily…', help: scope, press: 'temporary-add', plain: true,
  actions: [{ id: 'temporary-add', title: 'Add temporarily…', icon: 'plus', help: scope }],
});

const removeAddition = (entry, words) => ({
  id: 'temporary-remove', title: 'Remove temporary addition', icon: 'trash', suppliers: [entry],
  ...(words ? { words, say: `Remove temporary addition ${entry.label}, ${entry.source}` } : {}),
});
const keepItem = (item, words, source) => (item?.temporaryOnly ? [{
  id: 'temporary-keep', title: 'Keep in this project', icon: 'check', item: item.id,
  ...(words ? { words, help: 'Keep in this project', say: `Keep ${item.name} in this project, ${source}` } : {}),
}] : []);

// A choice that was added: its row, and those of its items unless it is a single item, whose state the row then has.
function entryRows(entry, isOpen, placeOf) {
  const key = `temporary:${entry.id}`;
  const single = entry.single ? entry.items[0] : null;
  const head = row({
    key,
    depth: 2,
    ...(single ? {} : { open: isOpen(key, false) }),
    icon: 'clock',
    name: entry.label,
    source: entry.source,
    detail: joined(single ? single.state : `${entry.count} item${entry.count === 1 ? '' : 's'}`, entry.source, entry.saves),
    help: lines(
      `Removing it turns off ${entry.removes} item${entry.removes === 1 ? '' : 's'} now.`,
      entry.saves?.startsWith('Saves ~') && 'An open chat keeps the skills it started with.',
      single?.help,
    ),
    ...(single?.openable ? { press: 'file' } : {}),
    actions: [
      ...keepItem(single),
      removeAddition(entry, 'Remove'),
      ...(single?.openable ? [{ id: 'file', title: 'Open file', icon: 'file-document', item: { id: single.id } }] : []),
    ],
  });
  if (single || !head.open) {
    return [head];
  }
  const group = entry.items.map((item) => ({ name: item.name, apart: [item.id.split(':')[0], item.plugin, pathOf(item.id)] }));
  const apart = tellApart(group);
  return [head, ...entry.items.map((item, i) => {
    const place = placeOf.get(item.id);
    const [repo] = group[i].apart;
    const source = joined(repo, ...apart[i].filter((part) => part !== repo));
    return row({
      key: `temporary-item:${entry.id}:${item.id}`,
      depth: 3,
      icon: KIND_ICONS[item.kind] || 'file-document',
      name: item.name,
      source,
      ...(group.some((one, j) => j !== i && one.name === item.name) ? { same: true } : {}),
      detail: joined(item.detail, ...apart[i].filter((part) => part !== item.plugin)), // which has the plugin
      help: lines(item.help, pathOf(item.id)),
      ...(item.openable ? { press: 'file' } : {}),
      actions: [
        ...keepItem(item, 'Keep', source),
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
    oneLine: true,
    detail: String(entries.length),
    help: scope,
    actions: [
      { id: 'temporary-add', title: ADD_TITLE, icon: 'plus', help: scope },
      // with one addition, its Remove does the same; the ids: those shown, not one that another window added meanwhile
      ...(entries.length > 1 ? [withWords('Clear all', {
        id: 'temporary-clear', title: 'Clear all', icon: 'trash', ids: entries.map((entry) => entry.id), say: 'Clear all temporary additions', quiet: true,
      })] : []),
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

// placeOf: item id -> where its row is in Catalog. same: another row of its group has its name; apart: what else then
// tells it from that one.
function activeItemRow(item, placeOf, additions, { same, apart }) {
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
    ...(same ? { same } : {}),
    name: item.name,
    source: joined(item.source, apart),
    // no icon of its kind: the group says it
    detail: joined(item.note, item.source, apart),
    tone: item.gone ? 'faint' : item.note && !item.quiet ? 'warning' : '',
    help: lines(item.help, pathOf(item.id)),
    ...(file.length > 0 ? { press: 'file' } : {}),
    actions: [...reveal, ...file, ...temporary],
  });
}

// The rows of one group of Active items.
function groupRows(items, placeOf, additions) {
  const apart = tellApart(items.map((item) => ({ name: item.name, apart: [item.source, '', pathOf(item.id)] })));
  return items.map((item, i) => activeItemRow(item, placeOf, additions, {
    same: items.some((other) => other !== item && other.name === item.name),
    // the source has the repository, and the plugin where that was needed
    apart: apart[i].includes(pathOf(item.id)) ? pathOf(item.id) : '',
  }));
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
      name: `${undo.label} removed`,
      tone: 'faint',
      help: 'Restore what this project said about it before',
      press: 'undo',
      actions: [withWords('Undo', {
        id: 'undo', title: 'Undo', icon: 'refresh', item: undo.id, say: `Undo removing ${undo.label}, ${undo.id.split(':')[0]}`,
      })],
    }));
  }
  const additions = new Map((setup.temporary?.entries || []).map((entry) => [entry.id, entry]));
  for (const group of active?.groups || []) {
    const key = `active-group:${group.kind}`;
    const open = isOpen(key, false);
    rows.push(row({ key, depth: 2, open, name: group.label, detail: String(group.items.length) }));
    if (open) {
      rows.push(...groupRows(group.items, placeOf, additions));
    }
  }
  return rows;
}

// In place of the preset and Active items while nothing is chosen (state.start): only the ways to start.
function chooseRows(state) {
  const repositories = state.repositories || [];
  const repo = repositories.find((r) => (state.plugins || []).some((p) => p.repoKey === r.key)) || repositories[0];
  const way = (key, name, icon, id, more) => row({
    key, depth: 1, icon, name, press: id, plain: true, actions: [{ id, title: name, icon, ...more }],
  });
  return [
    projectRow(state, null),
    row({ key: 'start', depth: 1, name: 'Nothing is chosen for this project yet.', wrapped: true }),
    way('start-preset', 'Choose a preset…', 'sliders', 'preset-pick', { state }),
    way('start-browse', 'Browse catalog', 'folder', 'reveal', { to: { repo: repo.key } }),
    addRow(state.setup.temporary.scope, 1),
  ];
}

// The first row of My setup: the project, the button of its preset and the menu of its setup. preset: presetRow, or null
// for no button.
function projectRow(state, preset) {
  const { directory } = state.project;
  return row({
    key: 'project',
    depth: 1,
    project: true,
    name: folderName(directory),
    source: '',
    path: directory,
    actions: [...(preset?.actions || []), { id: 'settings', title: 'Team Plugins settings', icon: 'settings-gear' }],
  });
}

const repositoryRows = () => [
  row({
    key: 'start', depth: 1, wrapped: true,
    name: 'No repository is configured yet. Your team\'s plugins come from a Git repository, or from a clone of it on this computer.',
  }),
  row({
    key: 'start-settings', depth: 1, icon: 'settings-gear', name: 'Add a repository in Settings…', press: 'settings', plain: true,
    actions: [{ id: 'settings', title: 'Add a repository in Settings…', icon: 'settings-gear' }],
  }),
];

// The preset that My setup has a button for: none without a repository and without a choice of one.
const shownPreset = (state) => (state.start === 'repository' && state.project.followsDefault ? null : presetRow(state));

// The rows of My setup. Without a repository, only what is left of the project has any beside the way to add one.
function mySetupRows(state, isOpen, syncing) {
  if (state.start === 'choose') {
    return chooseRows(state);
  }
  const none = state.start === 'repository';
  const rows = [projectRow(state, shownPreset(state)), ...(none ? repositoryRows() : [])];
  const setup = state.setup;
  if (setup?.problems.length > 0) {
    const open = isOpen('attention', true);
    rows.push(row({
      key: 'attention', depth: 1, open, alert: true, oneLine: true, icon: 'warning', name: 'Needs attention', detail: String(setup.problems.length), tone: 'warning',
    }));
    if (open) {
      rows.push(...problemRows(setup.problems, state.repositories || [], syncing));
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

// A line with space around it, above the part of a page that is not the one above it.
const gap = () => row({ key: 'gap', depth: 0, gap: true });

// state: the answer of getState for a project. banner: the row that init.js draws itself, { key, draw } or null. syncing:
// whether this window syncs all repositories.
function panelRows(state, { isOpen, isSyncing = () => false, now, syncing = false, banner = null }) {
  const heading = (key, name, more) => row({ key, depth: 0, open: isOpen(key, true), heading: true, name, ...more });
  const mine = heading('section:setup', 'My setup');
  if (!mine.open) {
    // what it is the setup of stays in sight
    mine.detail = joined(folderName(state.project.directory), state.start !== 'choose' && shownPreset(state)?.name);
  }
  const rows = [mine];
  if (mine.open) {
    const repoSyncs = (key) => (key === '*' ? syncing : isSyncing(key) || Boolean(state.repositories?.find((r) => r.key === key)?.syncing));
    rows.push(...mySetupRows(state, isOpen, repoSyncs));
  }
  if (state.start === 'repository') {
    return rows; // no Catalog: there is nothing in it
  }
  const catalog = heading('section:catalog', 'Catalog', { actions: [syncAll(syncing)] });
  rows.push(gap(), catalog);
  if (catalog.open) {
    rows.push(...[banner].filter(Boolean), ...treeRows(state, { isOpen, isSyncing, now }));
    rows.push(row({
      key: 'manage', depth: 0, icon: 'settings-gear', name: 'Manage repositories…', help: 'Add and remove repositories in Settings',
      press: 'settings', plain: true, actions: [{ id: 'settings', title: 'Manage repositories…', icon: 'settings-gear' }],
    }));
  }
  return rows;
}

// The rows of the settings page. start, interval, banner: rows that init.js draws itself, or null. Without a repository
// there is nothing to sync: no heading for them, and the ways to add one are in `start` only.
function settingsRows(state, { isOpen, isSyncing = () => false, now, syncing = false, start = null, interval = null, banner = null }) {
  const library = state.presets ? libraryRows(state.presets, isOpen) : [];
  if (state.start === 'repository' || !state.repositories?.length) {
    return [start, ...library].filter(Boolean);
  }
  const repositories = row({
    key: 'repositories', depth: 0, heading: true, name: 'Repositories',
    actions: [
      syncAll(syncing),
      withWords('Add', { id: 'add', title: 'Add…', icon: 'plus', showIcon: true, say: 'Add a repository' }),
    ],
  });
  return [start, ...library, gap(), repositories, interval, banner, ...treeRows(state, { isOpen, isSyncing, now })].filter(Boolean);
}

module.exports = { panelRows, settingsRows };
