'use strict';

// The rows of the tree that the settings page and the side panel show, as plain data. init.js draws them.

const KIND_ICONS = {
  skill: 'post-skill',
  rule: 'checklist',
  command: 'console',
  agent: 'models',
  mcp: 'mcp',
  hooks: 'link',
  commands: 'console',
  agents: 'models',
  mcpServers: 'mcp',
};

const ACCEPT_SCOPE = 'Accepting it counts for every project that uses it.';
const ACCEPT = { id: 'accept', title: 'Accept', icon: 'check', help: `Accept. ${ACCEPT_SCOPE}` };

const RETRY_HELP = 'Try again. Starts it in every open project where it isn\'t connected.';

const KIND_NAMES = {
  mcp: 'MCP server',
  mcpServers: 'MCP servers',
};

const kindName = (kind) => KIND_NAMES[kind] || kind;
const lines = (...parts) => parts.filter(Boolean).join('\n');
const joined = (...parts) => parts.filter(Boolean).join(' · ');

// Why an item isn't loaded, in a few words. The tooltip has the whole reason.
function shortReason(item) {
  if (item.state) {
    return item.state.toLowerCase();
  }
  if (['mcp', 'mcpServers', 'hooks', 'commands', 'agents'].includes(item.kind)) {
    return 'not supported';
  }
  return item.kind === 'rule' && /alwaysApply/.test(item.reason) ? 'not always applied' : 'not loaded';
}

// Whether an item should run in this project: ticked, or supplied by a temporary addition.
const wanted = (item) => Boolean(item.selected || item.temporary);

const COVERED_HELP = 'Unticking changes this project only. A temporary addition still supplies it.';

// The actions of an item that additions supply. additions: id -> { id, label, source } of those of the project.
function temporaryActions(item, additions) {
  if (!item.temporary) {
    return [];
  }
  const suppliers = item.temporary.map((id) => additions.get(id) || { id, label: id, source: '' });
  return [
    ...(item.selected || item.unusable ? [] : [{ id: 'temporary-keep', title: 'Keep in this project', icon: 'check', item: item.id }]),
    { id: 'temporary-remove', title: 'Remove temporary addition', icon: 'trash', suppliers },
  ];
}

// Whether the panel offers to add a plugin or an item: one that OpenCode can load and that isn't on.
const addAction = (source, label, scope) => ({ id: 'temporary-add', title: 'Add temporarily…', icon: 'plus', source, label, help: scope });

// What differs between what should run and what does, as { text, why }; null when nothing does.
function difference(item, repo) {
  if (!wanted(item)) {
    return item.loaded
      ? { text: 'still loaded', why: 'Not chosen any more, but still loaded. Sync now tries again.' }
      : null;
  }
  if (!item.published && item.held) {
    return {
      text: 'script to accept',
      why: item.heldSkill
        ? `Tick “${item.heldSkill}”, the skill its script belongs to.`
        : 'Accept its paused script first.',
    };
  }
  if (!item.published) {
    return { text: 'not published yet', why: `Not published yet: ${repo.error || 'it comes with the next sync.'}` };
  }
  if (item.collision) {
    const { winner } = item.collision; // of a loaded item, worked out from what is ticked: the winner may not be published yet
    return {
      text: 'name already used',
      why: item.loaded ? `Still loaded, until ${winner} takes its name.` : `Not loaded in this project: ${winner} has the same name.`,
    };
  }
  if (item.refused && !item.loaded) {
    return {
      text: 'refused by OpenCode',
      why: `Not loaded in this project: OpenCode refused ${item.kind === 'mcp' ? 'its entry in opencode/mcp.json' : 'it'}, which probably has to be corrected in the repository. Sync now tries again.`,
    };
  }
  const why = item.kind === 'mcp'
    ? 'Not loaded in this project: a variable that it needs isn\'t set, or the last reload failed. Sync now tries again.'
    : 'Not loaded in this project: its last reload failed. Sync now tries again.';
  return item.loaded ? null : { text: 'not loaded in this project', why };
}

const SERVER_LIST = 'in a chat of this project, under Session details, MCP'; // Desktop's own list
const FAILURES = {
  'no-program': () => 'Its program wasn\'t found on this computer.',
  'not-allowed': () => 'This computer doesn\'t let its program run.',
  'no-folder': () => 'The folder it runs in (cwd) doesn\'t exist.',
  ended: (code) => (code === undefined ? 'Its program ended.' : `Its program ended with code ${code}.`),
  'no-answer': () => 'It didn\'t answer in time.',
  unreachable: () => 'Its address can\'t be reached.',
  http: (code) => `Its server answered with an error (HTTP ${code}).`,
  other: () => 'OpenCode couldn\'t connect to it.',
};

// Whether a loaded server works, as { text, why, tone, retry }; null when it does, or when nothing is known.
function connectionNote({ connection }) {
  switch (connection?.status) {
    case 'pending':
      return { text: 'starting', why: 'OpenCode is starting it.' };
    case 'needs_auth':
      return {
        text: 'needs a sign-in',
        why: 'Its server asks for a sign-in or a valid token. Sign in from a chat of this project, under Session details, MCP, or check its token.',
        tone: 'warning',
        retry: true,
      };
    case 'failed':
      return {
        text: 'not connected',
        why: lines((FAILURES[connection.reason] || FAILURES.other)(connection.code), `The full error is ${SERVER_LIST}.`),
        tone: 'warning',
        retry: true,
      };
    case 'disabled':
      return { text: 'turned off in OpenCode', why: `Turn it on again ${SERVER_LIST}.` };
    default:
      return null;
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// When a repository was last synced.
function syncedText(at, now) {
  const day = dayText(at, now);
  return day && `synced ${day}`;
}

function pluginBox(plugin) {
  if (!plugin.indeterminate) {
    return { id: plugin.id, checked: Boolean(plugin.checked), indeterminate: false, help: '' };
  }
  return {
    id: plugin.id,
    checked: false,
    indeterminate: true,
    help: `${plugin.whole ? 'New items of this plugin will come on by themselves.' : 'New items of this plugin will not come on by themselves.'} Click to choose the whole plugin.`,
  };
}

const MARK_LETTERS = { new: 'N', updated: 'M' };
// As in Cursor (package.json, teamPlugins.*ItemForeground): green, the yellow of a modified file, and blue. A warning has
// the same yellow, but on the detail: the name and the letter only tell the mark.
const LETTER_COLORS = { N: 'status-success', M: 'status-warning', P: 'status-info' };
const MARK_LINES = { new: 'New since you last looked', updated: 'Updated since you last looked' };

const letterOf = (letter) => (letter ? { letter, letterColor: LETTER_COLORS[letter] } : {});

// A day or a time of day, not an age, which would be wrong by the next drawing.
function dayText(at, now) {
  const date = new Date(at || NaN);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const two = (n) => String(n).padStart(2, '0');
  return date.toDateString() === now.toDateString()
    ? `${two(date.getHours())}:${two(date.getMinutes())}`
    : `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

// '1 new, 2 updated, 1 removed', without what is 0; '' for none.
function countsText(counts) {
  return ['new', 'updated', 'removed'].filter((what) => counts?.[what] > 0).map((what) => `${counts[what]} ${what}`).join(', ');
}

// What the tooltip of a marked row says.
function markHelp({ mark, last }, now) {
  if (!mark) {
    return '';
  }
  const when = last && dayText(last.date, now);
  return lines(MARK_LINES[mark], last && `Last changed by ${last.author}${when ? `, ${when}` : ''}: ${last.subject}`);
}

// What can be opened of an item. As in Cursor, what changed stays within reach once the mark is gone. press: the action
// of a click on the row.
function openActions(item) {
  const changed = item.mark || item.last;
  return {
    press: item.mark ? 'changes' : 'file',
    alwaysShowActions: Boolean(item.mark),
    actions: [
      ...(changed ? [{ id: 'changes', title: item.mark ? 'Show changes' : 'Show last change', icon: 'eye', item }] : []),
      ...(item.openable ? [{ id: 'file', title: 'Open file', icon: 'file-document', item }] : []),
    ],
  };
}

// An agent or a server that an update brought or changed: the row shows that in place of the rest, with what a paused script
// has.
function pausedRow(item) {
  const added = item.paused.reason === 'added';
  return {
    detail: `${kindName(item.kind)} · paused`,
    tone: 'paused',
    ...letterOf('P'),
    help: lines(
      `It was ${added ? 'added' : 'changed'} by an update: ${item.published ? 'the version accepted before is used' : 'it is left out'} until you accept it.`,
      item.collision && `${item.collision.winner} has the same name.`,
      ...(item.warnings || []),
    ),
    alwaysShowActions: true,
    press: 'diff',
    actions: [
      { id: 'diff', title: 'Show changes', icon: 'eye', script: item.paused },
      { ...ACCEPT, script: item.paused },
      ...(item.openable ? [{ id: 'file', title: 'Open file', icon: 'file-document', item }] : []),
    ],
  };
}

// The row of an item that additions supply: a clock in place of the box when only they do, and what can be done about them.
function temporaryRow(row, item, additions) {
  if (!item.temporary) {
    return row;
  }
  const actions = temporaryActions(item, additions);
  const { suppliers } = actions.at(-1);
  const note = `${item.selected ? 'also temporary' : 'temporary'}${suppliers.length > 1 ? ` (${suppliers.length})` : ''}`;
  const { box, ...rest } = row;
  return {
    ...rest,
    ...(item.selected ? { box: box && { ...box, help: lines(box.help, COVERED_HELP) } } : { clock: true }),
    detail: joined(row.detail, note),
    help: lines(row.help, `Temporary in this project from ${suppliers.map((s) => (s.source ? `${s.label} (${s.source})` : s.label)).join(', ')}`),
    actions: [...row.actions, ...actions],
  };
}

function itemRow(item, repo, now) {
  const differs = difference(item, repo);
  const warnings = item.warnings || [];
  const state = item.state?.toLowerCase(); // 'outdated', which its warning says more about
  const server = item.kind === 'mcp' && wanted(item) && item.loaded && !differs ? connectionNote(item) : null;
  const open = openActions(item);
  const row = {
    key: `item:${item.id}`,
    depth: 2,
    box: { id: item.id, checked: Boolean(item.selected), indeterminate: false, help: '' },
    icon: KIND_ICONS[item.kind],
    name: item.name,
    mark: item.mark || '',
    ...letterOf(MARK_LETTERS[item.mark]),
    detail: joined(kindName(item.kind), differs?.text, server?.text, item.collision && differs?.text !== 'name already used' && 'name already used', state || (warnings.length > 0 && server?.tone !== 'warning' && 'warning')),
    tone: differs || item.collision || warnings.length > 0 ? 'warning' : server?.tone || '',
    // A tooltip is plain text, with no bold: what to do comes first.
    help: lines(differs?.why, item.collision && differs?.text !== 'name already used' && `${item.collision.winner} has the same name.`, ...warnings, server?.why, markHelp(item, now), item.description),
    ...open,
    ...(server?.retry ? {
      alwaysShowActions: true,
      actions: [{ id: 'retry', title: 'Try again', icon: 'refresh', help: RETRY_HELP, ref: item.connection.ref }, ...open.actions],
    } : {}),
  };
  return item.paused ? { ...row, ...pausedRow(item) } : row;
}

// An item whose version in the repository can't load. It has a checkbox only while a version from before is there to stop.
function unloadedRow(item) {
  const stoppable = item.selected && (item.published || item.loaded);
  const row = {
    key: `item:${item.id}`,
    depth: 2,
    ...(stoppable ? {
      box: {
        id: item.id, checked: true, indeterminate: false,
        help: 'Untick to stop its previous version. It can only be ticked again once the repository has a version that loads.',
      },
    } : {}),
    icon: KIND_ICONS[item.kind] || 'file-document',
    name: item.name,
    detail: joined(kindName(item.kind), item.loaded ? 'its previous version is loaded' : shortReason(item)),
    tone: 'faint',
    help: lines(`${item.state ? `${item.state}. ` : ''}${item.reason}`, item.loaded && 'Its previous version is still loaded.'),
    ...openActions(item),
  };
  // a version that is paused, while the file in the folder is edited into one that doesn't load
  if (!item.paused) {
    return row;
  }
  const paused = pausedRow(item);
  return { ...row, ...paused, help: lines(paused.help, `The new version can't be loaded: ${item.reason}`) };
}

// The paused items of a plugin; kind: those of one kind only.
const pausedItems = (plugin, kind) => [...(plugin.items || []), ...(plugin.unsupported || [])]
  .filter((i) => i.paused && (!kind || i.kind === kind)).length;
const counted = (n, what) => n > 0 && `${n} paused ${what}${n > 1 ? 's' : ''}`;

function scriptRow(script) {
  return {
    key: `script:${script.id}`,
    depth: 2,
    icon: 'code',
    name: script.rel,
    detail: 'script · paused',
    tone: 'paused',
    ...letterOf('P'),
    help: `${script.reason === 'added' ? 'Added' : 'Changed'} by an update: ${script.reason === 'added' ? 'it is left out' : 'the version accepted before is used'} until you accept it.`,
    alwaysShowActions: true,
    press: 'diff',
    actions: [
      { id: 'diff', title: 'Show changes', icon: 'eye', script },
      { ...ACCEPT, script },
    ],
  };
}

const itemsText = (n) => `${n} item${n === 1 ? '' : 's'}`;

// '8/74' of a repository or plugin in a panel, and what its tooltip says of it; '' while it isn't known.
const countText = (counts) => (counts ? `${counts.active}/${counts.available}` : '');
const countHelp = (counts) => counts && `${counts.active} loaded, of ${counts.available} that OpenCode can load.${
  counts.other > 0 ? ` ${counts.other} other${counts.other === 1 ? '' : 's'} can't be loaded in OpenCode.` : ''}`;

const ESTIMATE_HELP = 'Estimate for a new chat, from the repositories as they are now. A project\'s own files, names and loaded versions can change it.';

// The library of presets, above the repositories of the settings page. A click on a preset opens it.
function libraryRows({ mine, team }, isOpen) {
  const section = (key, name, actions) => ({
    key, depth: 0, open: isOpen(key, true), icon: 'sliders', name, detail: '', tone: '', help: '', actions,
  });
  const action = (id, title, icon, preset, more) => ({ id, title, icon, preset, ...more });
  const rows = [section('presets:mine', 'My presets', [{ id: 'preset-new', title: 'New preset…', icon: 'plus' }])];
  if (rows[0].open) {
    rows.push(...mine.map((preset) => ({
      key: `preset:${preset.id}`,
      depth: 1,
      icon: 'checklist',
      name: preset.name,
      detail: joined(
        preset.isDefault && 'default',
        `${itemsText(preset.items)}${preset.unused ? `, ${preset.unused} not used in OpenCode` : ''}`,
        preset.cost,
        preset.projects > 0 && `${preset.projects} project${preset.projects === 1 ? '' : 's'}`,
        preset.unavailable > 0 && `${preset.unavailable} unavailable`,
      ),
      tone: '',
      help: preset.cost ? ESTIMATE_HELP : '',
      press: 'preset-edit',
      actions: [
        action('preset-edit', 'Edit…', 'edit', preset),
        action('preset-duplicate', 'Duplicate…', 'copy', preset),
        action('preset-rename', 'Rename…', 'pencil-line', preset),
        ...(preset.isDefault ? [] : [action('preset-default', 'Make default', 'check', preset)]),
        action('preset-delete', 'Delete…', 'trash', preset, { danger: true }),
      ],
    })));
  }
  if (team.length === 0) {
    return rows;
  }
  const header = section('presets:team', 'Team presets', []);
  rows.push(header);
  if (header.open) {
    rows.push(...team.map((preset) => ({
      key: `team-preset:${preset.repoKey}:${preset.name}`,
      depth: 1,
      icon: 'checklist',
      name: preset.name,
      detail: joined(preset.repoName, itemsText(preset.items), preset.cost),
      tone: '',
      help: lines(preset.description, preset.cost && ESTIMATE_HELP),
      press: 'team-open',
      actions: [action('team-open', 'Open', 'eye', preset)],
    })));
  }
  return rows;
}

// The row of a panel that names the preset of its project, and opens the picker.
function presetRow(state) {
  if (!state.project || !state.presets) {
    return null;
  }
  const { enabled, excluded } = state.project.choices;
  return {
    key: 'preset',
    depth: 0,
    icon: 'sliders',
    name: state.project.preset.name,
    detail: state.project.followsDefault ? 'default preset' : 'preset',
    tone: '',
    help: 'Choose the preset of this project',
    alwaysShowActions: true,
    press: 'preset-pick',
    // not in the picker, which shows four entries at a time
    actions: [
      { id: 'preset-pick', title: 'Choose a preset', icon: 'selector', state },
      { id: 'preset-save', title: 'Save current setup as…', icon: 'plus', state },
      ...(enabled.length + excluded.length > 0
        ? [{ id: 'preset-absorb', title: `Save customizations to ${state.project.preset.name}…`, icon: 'arrow-up', state }]
        : []),
      { id: 'preset-manage', title: 'Manage presets…', icon: 'settings-gear' },
    ],
  };
}

// state: the answer of getState. isOpen(key, byDefault): whether a row is unfolded. isSyncing(repository key): a sync that this
// window started. Returns the rows to show, in order. A row with `open` folds; one with `press` does
// that action; one with `error` has a line of text under it.
function treeRows(state, { isOpen, isSyncing = () => false, now = new Date() }) {
  const rows = [];
  const panel = Boolean(state.project); // beside a chat: how much of each is loaded, and no action that Settings has
  const temporary = panel ? state.setup?.temporary : null;
  const additions = new Map((temporary?.entries || []).map((entry) => [entry.id, entry]));
  // the settings page stands beside no project, and has the library
  if (state.project === null && state.presets) {
    rows.push(...libraryRows(state.presets, isOpen));
  }
  for (const repo of state.repositories || []) {
    const plugins = (state.plugins || []).filter((p) => p.repoKey === repo.key);
    const paused = plugins.reduce((n, p) => n + (p.pausedScripts || []).length + pausedItems(p), 0);
    const syncing = !repo.local && (isSyncing(repo.key) || repo.kind === 'syncing');
    const repoRow = {
      key: `repo:${repo.key}`,
      depth: 0,
      open: isOpen(`repo:${repo.key}`, false),
      icon: 'folder',
      name: repo.name,
      detail: joined(
        panel && countText(repo.counts),
        syncing ? 'updating…' : !(panel && repo.text === 'up to date') && repo.text,
        repo.onBranch ? `${repo.onBranch} (${repo.requestedBranch} requested)` : repo.branch,
        !panel && !repo.local && !syncing && syncedText(repo.syncedAt, now),
        paused > 0 && `${paused} paused`,
        countsText(repo.updates),
      ),
      tone: !syncing && (repo.kind === 'error' || repo.kind === 'conflict') ? 'danger' : '',
      help: lines(
        panel && countHelp(repo.counts),
        ...(repo.local ? [repo.path] : [repo.restarts && `Updating restarts ${repo.restarts.join(', ')}. Sync installs it.`, repo.url]),
      ),
      error: repo.error || '',
      actions: [
        ...(repo.local ? [] : [{ id: 'sync', title: 'Sync', icon: 'refresh', repo, disabled: syncing }]),
        ...(panel ? [] : [{ id: 'remove', title: 'Remove', icon: 'trash', repo, danger: true }]),
      ],
    };
    rows.push(repoRow);
    if (!repoRow.open) {
      continue;
    }
    const nameOf = (plugin) => plugin.displayName || plugin.name;
    for (const plugin of plugins) {
      const sameName = plugins.some((p) => p !== plugin && nameOf(p) === nameOf(plugin));
      const scripts = plugin.pausedScripts || [];
      const items = plugin.items || [];
      const waits = scripts.length + pausedItems(plugin) > 0;
      const key = `plugin:${plugin.id}`;
      const row = {
        key,
        depth: 1,
        open: isOpen(key, false),
        box: pluginBox(plugin),
        icon: 'cube',
        name: nameOf(plugin),
        detail: joined(sameName && plugin.name, panel && countText(plugin.counts)),
        tone: waits ? 'paused' : '',
        mark: plugin.mark || '',
        ...letterOf(waits ? 'P' : MARK_LETTERS[plugin.mark]),
        help: lines(plugin.id, panel && countHelp(plugin.counts), plugin.description, counted(scripts.length, 'script'), counted(pausedItems(plugin, 'agent'), 'agent'), counted(pausedItems(plugin, 'mcp'), 'MCP server'), markHelp(plugin, now)),
        actions: temporary && items.some((i) => !wanted(i))
          ? [addAction({ kind: 'plugin', repoKey: plugin.repoKey, id: plugin.id }, nameOf(plugin), temporary.scope)] : [],
      };
      rows.push(row);
      if (row.open) {
        const itemOf = (item) => {
          const one = itemRow(item, repo, now);
          const add = temporary && !wanted(item)
            ? [addAction({ kind: 'item', repoKey: plugin.repoKey, id: item.id }, item.name, temporary.scope)] : [];
          return temporaryRow({ ...one, actions: [...one.actions, ...add] }, item, additions);
        };
        rows.push(...scripts.map(scriptRow), ...items.map(itemOf),
          ...(plugin.unsupported || []).map((item) => temporaryRow(unloadedRow(item), { ...item, unusable: true }, additions)));
      }
    }
  }
  // The settings page stands beside no project: it has no box to tick.
  return state.project === null ? rows.map(({ box: _box, ...row }) => row) : rows;
}

module.exports = {
  ACCEPT_SCOPE, COVERED_HELP, KIND_ICONS, RETRY_HELP, treeRows, presetRow, countsText, difference, connectionNote, wanted, temporaryActions,
};
