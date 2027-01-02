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
// A menu entry has no tooltip: one that reaches further than its row says so in its title.
const ACCEPT = { id: 'accept', title: 'Accept for all projects', icon: 'check', help: `Accept. ${ACCEPT_SCOPE}` };
const ADD_TITLE = 'Add temporarily for all chats of this project on this server';

// An action with `words` is drawn as the row's button, every other one is in the row's menu (init.js). A row has one such
// button at most, except a heading.
const withWords = (words, action) => ({ ...action, words });
const diffAction = (script) => withWords('Show changes', { id: 'diff', title: 'Show changes', icon: 'eye', script });
const retryAction = (ref) => withWords('Try again', { id: 'retry', title: 'Try again in every open project', icon: 'refresh', help: RETRY_HELP, ref });
const syncAgain = (repo, disabled) => withWords('Sync again', { id: 'sync', title: 'Sync again', icon: 'refresh', repo, disabled });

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
const addAction = (source, label, scope) => ({ id: 'temporary-add', title: ADD_TITLE, icon: 'plus', source, label, help: scope });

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

// As in Cursor (package.json, teamPlugins.*ItemForeground): green, and the yellow of a modified file. A warning has the
// same yellow, but on the secondary text: the name and the word only tell the mark.
const MARK_COLORS = { new: 'status-success', updated: 'status-warning' };
const MARK_LINES = { new: 'New since you last looked', updated: 'Updated since you last looked' };

// The mark of a row as a word of its secondary text, in its color; the name has the color too.
const markWord = (mark) => (mark ? { word: { text: mark, color: MARK_COLORS[mark] }, nameColor: MARK_COLORS[mark] } : {});

// The end of each path or URL that tells it from the others, for repositories of one name.
function differingEnds(places) {
  const parts = places.map((place) => String(place).split(/[\\/:]+/).filter(Boolean));
  return parts.map((own, i) => {
    let n = 1;
    while (n < own.length && parts.some((other, j) => j !== i && places[j] !== places[i] && other.slice(-n).join('/') === own.slice(-n).join('/'))) {
      n++;
    }
    return own.slice(-n).join('/');
  });
}

// What tells each row of a group from the others of its name: the repository, else the plugin, else the path inside the
// plugin, as many of them as it takes. apart: those three of a row, in this order. [] for a name that is there once.
function tellApart(rows) {
  return rows.map((row) => {
    let rest = rows.filter((other) => other !== row && other.name === row.name);
    const parts = [];
    for (const [i, part] of row.apart.entries()) {
      if (rest.some((other) => other.apart[i] !== part)) {
        parts.push(part);
        rest = rest.filter((other) => other.apart[i] === part);
      }
    }
    return parts.filter(Boolean);
  });
}

// The path of an item inside its plugin, from its id.
const pathOf = (id) => id.slice(id.indexOf('/') + 1);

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
    detail: joined('paused', kindName(item.kind), item.mark),
    tone: 'paused',
    help: lines(
      `It was ${added ? 'added' : 'changed'} by an update: ${item.published ? 'the version accepted before is used' : 'it is left out'} until you accept it.`,
      item.collision && `${item.collision.winner} has the same name.`,
      ...(item.warnings || []),
    ),
    press: 'diff',
    actions: [
      diffAction(item.paused),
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
    ...markWord(item.mark),
    // what is wrong comes first: a narrow row cuts its end
    detail: joined(
      differs?.text,
      server?.text,
      item.collision && differs?.text !== 'name already used' && 'name already used',
      state || (warnings.length > 0 && server?.tone !== 'warning' && 'warning'),
      kindName(item.kind),
      item.mark,
    ),
    tone: differs || item.collision || warnings.length > 0 ? 'warning' : server?.tone || '',
    // A tooltip is plain text, with no bold: what to do comes first.
    help: lines(differs?.why, item.collision && differs?.text !== 'name already used' && `${item.collision.winner} has the same name.`, ...warnings, server?.why, markHelp(item, now), item.description),
    ...open,
    ...(server?.retry ? { actions: [retryAction(item.connection.ref), ...open.actions] } : {}),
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
    detail: 'paused · script',
    tone: 'paused',
    help: `${script.reason === 'added' ? 'Added' : 'Changed'} by an update: ${script.reason === 'added' ? 'it is left out' : 'the version accepted before is used'} until you accept it.`,
    press: 'diff',
    actions: [
      diffAction(script),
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
    key, depth: 0, open: isOpen(key, true), heading: true, name, detail: '', tone: '', help: '', actions,
  });
  const action = (id, title, icon, preset, more) => ({ id, title, icon, preset, ...more });
  const preset = (one) => ({ depth: 1, noBox: true, tone: '', name: one.name });
  const rows = [section('presets:mine', 'My presets', [withWords('New preset', { id: 'preset-new', title: 'New preset…', icon: 'plus', showIcon: true, say: 'New preset' })])];
  if (rows[0].open) {
    rows.push(...mine.map((one) => ({
      ...preset(one),
      key: `preset:${one.id}`,
      source: 'personal',
      detail: joined(
        one.isDefault && 'default',
        `${itemsText(one.items)}${one.unused ? `, ${one.unused} not used in OpenCode` : ''}`,
        one.cost,
        one.projects > 0 && `${one.projects} project${one.projects === 1 ? '' : 's'}`,
        one.unavailable > 0 && `${one.unavailable} unavailable`,
      ),
      help: one.cost ? ESTIMATE_HELP : '',
      press: 'preset-edit',
      actions: [
        action('preset-edit', 'Edit…', 'edit', one),
        action('preset-duplicate', 'Duplicate…', 'copy', one),
        action('preset-rename', 'Rename…', 'pencil-line', one),
        ...(one.isDefault ? [] : [action('preset-default', 'Make default', 'check', one)]),
        action('preset-delete', 'Delete…', 'trash', one, { danger: true }),
      ],
    })));
  }
  if (team.length === 0) {
    return rows;
  }
  const header = section('presets:team', 'Team presets', []);
  rows.push(header);
  if (header.open) {
    rows.push(...team.map((one) => ({
      ...preset(one),
      ...(team.some((other) => other !== one && other.name === one.name) ? { same: true } : {}), // their repositories tell them apart
      key: `team-preset:${one.repoKey}:${one.name}`,
      source: one.repoName,
      detail: joined(one.repoName, itemsText(one.items), one.cost),
      help: lines(one.description, one.cost && ESTIMATE_HELP),
      press: 'team-open',
      actions: [action('team-open', 'Open', 'eye', one)],
    })));
  }
  return rows;
}

// The preset of a panel's project: its button, which opens the picker, and what else its setup offers, for the menu of the
// project's row (setupRows.js).
function presetRow(state) {
  if (!state.project || !state.presets) {
    return null;
  }
  const { enabled, excluded } = state.project.choices;
  const { name } = state.project.preset;
  return {
    name,
    detail: state.project.followsDefault ? 'default preset' : 'preset',
    actions: [
      withWords(name, {
        id: 'preset-pick', title: 'Choose a preset', icon: 'selector', state, say: `Switch preset, ${name}`,
        followsDefault: state.project.followsDefault,
      }),
      // not in the picker, which shows four entries at a time
      { id: 'preset-save', title: 'Save current setup as…', icon: 'plus', state },
      ...(enabled.length + excluded.length > 0
        ? [{ id: 'preset-absorb', title: `Save customizations to ${name}…`, icon: 'arrow-up', state }]
        : []),
    ],
  };
}

// The names that more than one item of a repository has: their rows say the plugin too.
function repeatedNames(plugins) {
  const seen = new Set();
  const repeated = new Set();
  for (const plugin of plugins) {
    for (const item of [...(plugin.items || []), ...(plugin.unsupported || [])]) {
      (seen.has(item.name) ? repeated : seen).add(item.name);
    }
  }
  return repeated;
}

// The rows of one plugin, with what tells two of a name apart: in the secondary text, and in what its buttons are called.
function toldApart(rows, plugin, repo, repeated) {
  const group = rows.map((row) => ({ name: row.name, apart: [row.kind, row.path] }));
  const apart = tellApart(group);
  return rows.map(({ kind: _kind, path, ...row }, i) => {
    const twin = group.filter((one) => one.name === row.name).length > 1;
    // the kind is there already: only the path is added, and only where the kind is the same too
    const extra = apart[i].includes(path) ? path : '';
    return {
      ...row,
      ...(twin ? { same: true, detail: joined(row.detail, extra), help: lines(row.help, `${repo.name} · ${plugin.displayName} · ${path}`) } : {}),
      source: joined(repo.name, repeated.has(row.name) && plugin.displayName, extra),
    };
  });
}

// state: the answer of getState. isOpen(key, byDefault): whether a row is unfolded. isSyncing(repository key): a sync that this
// window started. Returns the rows to show, in order. A row with `open` folds; one with `press` does
// that action; one with `error` has a line of text under it.
function treeRows(state, { isOpen, isSyncing = () => false, now = new Date() }) {
  const rows = [];
  const panel = Boolean(state.project); // beside a chat: how much of each is loaded, and no action that Settings has
  const temporary = panel ? state.setup?.temporary : null;
  const additions = new Map((temporary?.entries || []).map((entry) => [entry.id, entry]));
  const repositories = state.repositories || [];
  const places = repositories.map((repo) => (repo.local ? repo.path : repo.url) || '');
  const ends = differingEnds(places);
  for (const [at, repo] of repositories.entries()) {
    const plugins = (state.plugins || []).filter((p) => p.repoKey === repo.key);
    const paused = plugins.reduce((n, p) => n + (p.pausedScripts || []).length + pausedItems(p), 0);
    const syncing = !repo.local && (isSyncing(repo.key) || repo.kind === 'syncing' || Boolean(repo.syncing));
    const status = syncing ? 'updating…' : !(panel && repo.text === 'up to date') && repo.text;
    const trouble = !syncing && (Boolean(repo.cause) || ['error', 'conflict', 'offline'].includes(repo.kind));
    const twin = repositories.some((other) => other !== repo && other.name === repo.name);
    const repoRow = {
      key: `repo:${repo.key}`,
      depth: 0,
      open: isOpen(`repo:${repo.key}`, false),
      icon: 'folder',
      name: repo.name,
      source: places[at],
      ...(twin ? { same: true } : {}),
      detail: joined(
        trouble && status,
        paused > 0 && `${paused} paused`,
        countsText(repo.updates),
        panel && countText(repo.counts),
        !trouble && status,
        repo.onBranch ? `${repo.onBranch} (${repo.requestedBranch} requested)` : repo.branch,
        !panel && !repo.local && !syncing && syncedText(repo.syncedAt, now),
        twin && ends[at],
      ),
      tone: !syncing && (repo.kind === 'error' || repo.kind === 'conflict') ? 'danger' : '',
      help: lines(
        panel && countHelp(repo.counts),
        ...(repo.local ? [repo.path] : [repo.restarts && `Updating restarts ${repo.restarts.join(', ')}. Sync installs it.`, repo.url]),
      ),
      error: repo.error || '',
      actions: [
        ...(repo.local ? [] : [repo.again ? syncAgain(repo, syncing) : { id: 'sync', title: 'Sync', icon: 'refresh', repo, disabled: syncing }]),
        ...(panel ? [] : [{ id: 'remove', title: 'Remove', icon: 'trash', repo, danger: true }]),
      ],
    };
    rows.push(repoRow);
    if (!repoRow.open) {
      continue;
    }
    const nameOf = (plugin) => plugin.displayName || plugin.name;
    const repeated = repeatedNames(plugins);
    for (const plugin of plugins) {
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
        source: repo.name,
        // a pause covers the mark
        detail: joined(
          waits && `${scripts.length + pausedItems(plugin)} paused`,
          !waits && plugin.mark,
          panel && countText(plugin.counts),
        ),
        tone: waits ? 'paused' : '',
        mark: plugin.mark || '',
        ...markWord(waits ? '' : plugin.mark),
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
          return { ...temporaryRow({ ...one, actions: [...one.actions, ...add] }, item, additions), kind: item.kind, path: pathOf(item.id) };
        };
        const unloaded = (item) => ({
          ...temporaryRow(unloadedRow(item), { ...item, unusable: true }, additions), kind: item.kind, path: pathOf(item.id),
        });
        const own = [
          ...scripts.map((script) => ({ ...scriptRow(script), kind: 'script', path: script.rel })),
          ...items.map(itemOf),
          ...(plugin.unsupported || []).map(unloaded),
        ];
        rows.push(...toldApart(own, plugin, repo, repeated));
      }
    }
  }
  // The settings page stands beside no project: it has no box to tick.
  return state.project === null ? rows.map(({ box: _box, ...row }) => ({ ...row, noBox: true })) : rows;
}

module.exports = {
  ACCEPT_SCOPE, ADD_TITLE, COVERED_HELP, KIND_ICONS, treeRows, libraryRows, presetRow, countsText, difference, connectionNote, wanted,
  temporaryActions, tellApart, differingEnds, pathOf, diffAction, retryAction, syncAgain, withWords,
};
