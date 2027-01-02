'use strict';

// The rows of My setup: what is active, what needs attention and the project's own choices (request 94). lib/treeModel.js
// has the rows of Catalog.

const path = require('path');
const { costOf, costLines, formatTokens, itemLine, perChat } = require('./context');
const { effective } = require('./selection');
const { temporaryMembers } = require('./temporary');
const { baseName } = require('./repos');
const { withoutCredentials } = require('./remoteErrors');
const { KIND_LABELS, endOf, repoStatus, repoCause, pausedDescription, pausedLine, showTemporary } = require('./treeModel');

// The groups of Active items, in this order: kind of an item -> label.
const GROUPS = [
  ['skill', 'Skills'],
  ['rule', 'Rules'],
  ['command', 'Commands'],
  ['agent', 'Agents'],
  ['mcp', 'MCP servers'],
  ['hooks', 'Hooks'],
];

const UNDO_ROW = 'active-undo';

// The ids of the items in what Cursor received, selected or not: a copy that can't be updated keeps an unticked one.
// registered: Map plugin name -> the registered path; copies: Map plugin name -> the entry of the plugin copy.
function receivedItems({ catalog, registered, copies }) {
  const received = new Set();
  for (const plugin of catalog.plugins) {
    const at = registered.get(plugin.name);
    if (at === undefined) {
      continue;
    }
    // a copy holds what the last sync that succeeded put in it
    const copy = copies.get(plugin.name);
    const ids = at === plugin.dir ? null : new Set(copy?.copyRoot === at ? copy.ids : []);
    for (const { id } of plugin.children) {
      if (!ids || ids.has(id)) {
        received.add(id);
      }
    }
  }
  return received;
}

// Those of them that are selected and not paused. eff: the selection with the pauses applied.
function activeItems({ catalog, eff, registered, copies }) {
  const received = receivedItems({ catalog, registered, copies });
  return new Set(catalog.plugins.flatMap((plugin) =>
    plugin.children.filter(({ id }) => received.has(id) && eff.get(plugin.name)?.included.has(id)).map(({ id }) => id)));
}

const activeCost = (catalog, active) => costOf(catalog.plugins.flatMap((p) => p.children.filter((c) => active.has(c.id))));

// Both pass by themselves and are retried.
const TRANSIENT = new Set(['ESTALECOPY', 'EBUSY']);

// Whether an apply that ended tells what is active. One that registered nothing because a sync or another window held a
// repository is tried again: until then nothing is known, and 0 would be wrong. plans: Map repo key -> { problem }.
function knowsActive({ registered, plans }) {
  return registered.size > 0 || ![...plans.values()].some(({ problem }) => problem && TRANSIENT.has(problem.code));
}

// Where a click on a row leads (extension.js showProblem), in the words of its description and of its command.
const cueOf = (target) => (target === 'log' ? 'Show log' : 'Show in Catalog');

// names: what can tell it apart from another row of its label, { repo, plugin, path (inside the plugin), source (of a
// repository) }; keep: the one of them that its description has anyway.
const row = (id, label, cause, tooltip, target, icon, names = {}, keep = '') => ({
  id: `problem:${id}`, kind: 'problem', contextValue: 'problem', label, cause, tooltip, target, cue: cueOf(target), icon, names, keep,
  children: [],
});

// What tells a row apart from the others of its label: the repository, else the plugin, else the path inside the plugin,
// and for two repositories of one name the end of where they are.
function toldApart({ label, names, keep }, rows) {
  let others = rows.filter((r) => r.label === label && r.names !== names);
  const parts = [];
  for (const key of ['repo', 'plugin', 'path']) {
    const differs = others.some((r) => r.names[key] !== names[key]);
    if (differs || keep === key) {
      parts.push(names[key]);
    }
    if (differs) {
      others = others.filter((r) => r.names[key] === names[key]);
    }
  }
  const sources = others.map((r) => r.names.source).filter((source) => source && source !== names.source);
  if (names.source && sources.length > 0) {
    parts.push(endOf(names.source, sources));
  }
  // the name of a plugin or repository that is the row's label says nothing more
  return parts.filter((part) => part && part !== label);
}

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// The rows of Needs attention, one per cause. api: Cursor can load plugins; repos: [{ desc, state, planProblem, failed: Map
// plugin name -> error }]; registrationErrors: of the last apply, [{ name, action: 'add' | 'remove', message }];
// registered: Map plugin name -> path; eff and paused: the selection with the pauses applied, and what is paused.
function problems({ api, catalog, repos, registrationErrors = [], registered, eff, paused, conflicts = [] }) {
  const plugins = new Map(catalog.plugins.map((p) => [p.name, p]));
  const nameOf = (desc) => desc.name || baseName(desc.source);
  const repoOf = (name) => plugins.get(name)?.repo;
  const sourceOf = (desc) => withoutCredentials(desc.source);
  const repoRow = (id, desc, cause, detail) =>
    row(id, nameOf(desc), cause, `${sourceOf(desc)}\n${detail}`, 'log', 'warning', { repo: nameOf(desc), source: sourceOf(desc) });
  const rows = [];
  for (const p of paused.values()) {
    const of = [p.pluginName, repoOf(p.plugin)].filter(Boolean).join(' · ');
    const script = p.kind === 'script' ? p.rel : '';
    rows.push(row(
      `paused:${p.id}`, p.name, 'Paused', [of, script, pausedLine(p.reason)].filter(Boolean).join('\n'), { paused: p.id }, 'debug-pause',
      { repo: repoOf(p.plugin), plugin: p.pluginName, path: script || p.id.slice(p.plugin.length + 1) },
    ));
  }
  for (const c of conflicts) {
    const plugin = plugins.get(c.plugin);
    rows.push(row(
      `conflict:${c.holder}|${c.rel}`, c.rel.split('/').pop(), 'Conflict',
      `${c.plugin}/${c.rel}\nChanged in the repository and in the plugin copy. Both versions are kept until you choose one.`,
      { row: `conflict:${c.holder}|${c.rel}` }, 'git-merge',
      { repo: plugin?.repo, plugin: plugin?.displayName || c.plugin, path: c.rel }, 'plugin',
    ));
  }
  if (!api) {
    rows.push(row('api', 'Plugins cannot be loaded', 'Update Cursor', 'This Cursor cannot register plugins from extensions.', 'log', 'error'));
  }
  const repoRows = new Set(); // the repositories that have a row
  const failedRows = [];
  for (const { desc, state, planProblem, failed = new Map() } of repos) {
    // a sync in progress keeps what the last one said, so that the row doesn't come and go
    const status = repoStatus(desc, { ...state, syncing: false });
    const transient = planProblem && TRANSIENT.has(planProblem.code);
    if (status.problem) {
      const more = planProblem && !transient ? `\n${planProblem.message}` : '';
      rows.push(repoRow(`repo:${desc.key}`, desc, capital(repoCause(desc, state)), `${status.text}${more}`));
      repoRows.add(desc.key);
    } else if (planProblem && !transient) {
      rows.push(repoRow(`repo:${desc.key}`, desc, 'Plugins not updated', planProblem.message));
    }
    if (!api || (planProblem && !transient)) {
      continue;
    }
    for (const [name, err] of failed) {
      if (TRANSIENT.has(err.code) || (err.code === 'ETEAMLINK' && repoRows.has(desc.key))) {
        continue;
      }
      const running = registered.has(name);
      // an unticked plugin with an edit still in its copy is not meant to be loaded
      const state = running || !eff.get(name)?.raw?.active ? 'Not up to date' : 'Not loaded';
      failedRows.push({ name, state, message: err.message });
    }
  }
  if (api) {
    for (const { name, action, message } of registrationErrors) {
      if (!failedRows.some((r) => r.name === name)) {
        failedRows.push({ name, state: action === 'remove' ? 'Could not be unloaded' : 'Not loaded', message });
      }
    }
  }
  for (const { name, state, message } of failedRows) {
    const plugin = plugins.get(name);
    const of = [plugin?.displayName || name, plugin?.repo].filter(Boolean).join(' · ');
    const label = plugin?.displayName || name;
    rows.push(row(`plugin:${name}`, label, state, `${of}\n${message}`, 'log', 'warning', { repo: plugin?.repo, plugin: label }));
  }
  for (const { desc, state } of repos) {
    if (state.changes?.error) {
      rows.push(repoRow(`changes:${desc.key}`, desc, 'Local changes cannot be read', state.changes.error));
    }
  }
  // a short cause, what tells it apart, where a click leads: the tooltip has the whole explanation
  return rows.map(({ cause, names, keep, ...shown }) => {
    const twin = rows.some((r) => r.label === shown.label && r.names !== names);
    return {
      ...shown,
      description: [cause, ...toldApart({ label: shown.label, names, keep }, rows), shown.cue].join(' · '),
      tooltip: twin && names.path && !shown.tooltip.includes(names.path) ? `${shown.tooltip}\n${names.path}` : shown.tooltip,
    };
  });
}

// unused: the ids that the host can't load.
function buildCustomizationsNode(catalog, project, preset, unused) {
  const enabled = new Set(project?.enabled);
  const disabled = new Set(project?.disabled);
  if (enabled.size + disabled.size === 0) {
    return null;
  }
  const base = effective(catalog, preset);
  const owners = new Map();
  for (const plugin of catalog.plugins) {
    owners.set(plugin.name, { plugin });
    for (const item of plugin.children) {
      owners.set(item.id, { plugin, item });
    }
  }
  const hasChoice = (id) => enabled.has(id) || disabled.has(id);
  const inheritedLine = (plugin, item, on) => {
    if (!plugin) {
      return 'Currently unavailable';
    }
    const status = on ? 'on' : 'off';
    if (item && hasChoice(plugin.name)) {
      return on === !disabled.has(plugin.name) ? `Already ${status} by the whole-plugin customization` : '';
    }
    const basePlugin = base.get(plugin.name);
    let unchanged = basePlugin.active === on;
    if (item) {
      unchanged = basePlugin.included.has(item.id) === on;
    } else if (plugin.children.length > 0) {
      const inherited = plugin.children.filter((c) => !hasChoice(c.id));
      if (inherited.length === 0) {
        return 'Each available item has its own customization';
      }
      unchanged = inherited.every((c) => basePlugin.included.has(c.id) === on);
    }
    return unchanged ? `Already ${status} in ${preset.name}` : '';
  };
  const child = (key, direction) => {
    const on = direction === 'plus';
    const { plugin, item } = owners.get(key) || {};
    const lines = [
      key, on ? 'Added in this project' : 'Excluded in this project', inheritedLine(plugin, item, on),
      unused?.has(key) && 'Not used in OpenCode',
    ];
    const label = item ? `${plugin.displayName} / ${item.name}` : plugin?.displayName || key;
    return {
      looks: `${label} ${plugin?.repo}`,
      id: `customization:${key}`,
      key,
      kind: 'customization',
      contextValue: 'customization',
      direction,
      label: `${on ? '+' : '−'} ${label}`,
      description: plugin ? plugin.repo || '' : 'Unavailable',
      tooltip: lines.filter(Boolean).join('\n'),
      children: [],
    };
  };
  const counts = `${enabled.size} addition${enabled.size === 1 ? '' : 's'}, ${disabled.size} exclusion${disabled.size === 1 ? '' : 's'}`;
  return {
    id: 'project-customizations',
    kind: 'customizations',
    contextValue: 'customizations',
    label: 'Project customizations',
    description: `+${enabled.size} −${disabled.size}`,
    tooltip: `${counts} for this project, applied over ${preset.name}. Remove a customization to restore the inherited choice.`,
    children: withPaths([...[...enabled].map((id) => child(id, 'plus')), ...[...disabled].map((id) => child(id, 'minus'))]),
  };
}

// Rows that look the same say where their item is in its plugin. looks: what a row says of its item, without its state or
// whether it was added or excluded.
function withPaths(rows) {
  return rows.map(({ looks, ...one }, i) => {
    if (!rows.some((other, j) => j !== i && other.looks === looks)) {
      return one;
    }
    const where = one.key.slice(one.key.indexOf('/') + 1);
    return {
      ...one,
      description: [one.description, where].filter(Boolean).join(' · '),
      tooltip: one.tooltip.includes(where) ? one.tooltip : `${one.tooltip}\n${where}`,
    };
  });
}

const scriptLine = (p) =>
  `${p.rel}: ${p.reason === 'added' ? 'added by an update, left out until you accept it' : 'changed by an update, keeps its previous version until you accept it'}`;

const TEMPORARY_LIFETIME = 'Temporary additions end when this window closes or reloads, or when the extension host restarts.';

function buildTemporaryNode({ catalog, paused, temporary, active }) {
  const add = {
    id: 'add-temporary', kind: 'addTemporary', label: 'Add temporarily…', tooltip: TEMPORARY_LIFETIME, icon: 'add', children: [],
  };
  if (!temporary?.entries.length) {
    return add;
  }
  const { entries } = temporary;
  const children = entries.map((entry) => {
    const { id, label, source, kind, savings } = entry;
    const members = withPaths(temporaryMembers({ catalog, paused, temporary }, entry).map(({ key, plugin, item, pause, kept }) => {
      const status = !plugin ? 'Unavailable' : pause ? pausedDescription(pause.reason) : kept ? 'Also in this project' : '';
      const location = [item && (KIND_LABELS[item.kind] || item.kind), plugin?.displayName, plugin?.repo].filter(Boolean).join(' · ');
      const name = item?.name || plugin?.displayName || key;
      return {
        looks: `${name} ${location}`,
        id: `temporary-member:${id}:${key}`,
        key,
        kind: 'temporaryMember',
        contextValue: item ? `temporaryMember${kept ? '' : '.temporaryOnly'}` : undefined,
        label: name,
        description: [status, location].filter(Boolean).join(' · '),
        tooltip: [location, status, item && itemLine(item)].filter(Boolean).join('\n'),
        file: item?.file,
        children: [],
      };
    }));
    const estimate = savings > 0 ? `~${formatTokens(savings)}` : '0';
    const estimateLine = active
      ? `Removing this addition would save ${estimate} tokens per chat at the current selection.`
      : 'The estimate appears once the active items are known.';
    const single = kind === 'item' ? members[0] : null;
    return {
      id: `temporary:${id}`,
      kind: 'temporaryEntry',
      contextValue: single?.contextValue?.endsWith('.temporaryOnly') ? 'temporaryEntry.temporaryOnly' : 'temporaryEntry',
      temporaryId: id,
      key: single?.key,
      file: single?.file,
      label,
      description: [active && `Save ${estimate} tokens`, source].filter(Boolean).join(' · '),
      tooltip: [source, estimateLine, single?.tooltip].filter(Boolean).join('\n'),
      icon: 'clock',
      children: single ? [] : members,
    };
  });
  return {
    id: 'temporary', kind: 'temporary', contextValue: 'temporary', label: 'Temporary', description: String(entries.length),
    tooltip: TEMPORARY_LIFETIME, children: [...children, add],
  };
}

// The groups of Active items, in the order of GROUPS: { kind, label, items }, only the kinds that have some. Each item,
// { id, kind, name, repo, plugin (its displayed name) } and whatever else the host keeps on it, gets `source`: its repository,
// and its plugin too when two rows of the group would look the same.
function groupItems(items) {
  return GROUPS.map(([kind, label]) => {
    const found = items
      .filter((item) => item.kind === kind)
      .sort((a, b) => a.name.localeCompare(b.name) || String(a.repo).localeCompare(String(b.repo)) || a.id.localeCompare(b.id));
    if (found.length === 0) {
      return null;
    }
    const looks = (item) => JSON.stringify([item.name, item.repo]);
    const seen = new Map();
    for (const item of found) {
      seen.set(looks(item), (seen.get(looks(item)) || 0) + 1);
    }
    return {
      kind,
      label,
      items: found.map((item) => ({ ...item, source: [item.repo, seen.get(looks(item)) > 1 ? item.plugin : ''].filter(Boolean).join(' · ') })),
    };
  }).filter(Boolean);
}

function activeGroups({ catalog, preset, project, active, paused, temporary }) {
  const chosen = new Set(project?.enabled);
  const items = catalog.plugins.flatMap((plugin) => plugin.children.filter((c) => active.has(c.id)).map((item) => ({
    id: item.id,
    kind: item.kind,
    // every hook group is called "Hooks": its plugin says which it is
    name: item.kind === 'hooks' ? plugin.displayName : item.name,
    repo: plugin.repo,
    plugin: plugin.displayName,
    owner: plugin,
    item,
  })));
  return groupItems(items).map(({ kind, label, items: found }) => ({
    id: `active-group:${kind}`,
    kind: 'activeGroup',
    contextValue: 'activeGroup',
    label,
    description: String(found.length),
    tooltip: '',
    children: found.map(({ owner: plugin, item, name, source }) => {
      // two of one plugin under one name: only where they are tells them apart
      const twin = found.some((other) => other.item !== item && other.name === name && other.source === source);
      const from = [source, twin ? item.id.slice(plugin.name.length + 1) : ''].filter(Boolean).join(' · ');
      const sameName = found.some((other) => other.item !== item && other.name === name);
      const scripts = [...paused.values()].filter((p) => p.kind === 'script' && p.skill === item.id);
      const scriptText = scripts.length > 0 ? `${scripts.length} ${scripts.length === 1 ? 'script' : 'scripts'} paused` : '';
      const added = chosen.has(item.id) || chosen.has(plugin.name);
      const lasting = !temporary || temporary.lasting.get(plugin.name)?.included.has(item.id);
      return showTemporary({
        id: `active:${item.id}`,
        key: item.id,
        kind,
        contextValue: 'activeItem',
        label: name,
        description: [scriptText, from].filter(Boolean).join(' · '),
        tooltip: [
          `Plugin: ${plugin.displayName}`,
          `Repository: ${plugin.repo}`,
          sameName && `Path: ${item.id.slice(plugin.name.length + 1)}`,
          itemLine(item),
          lasting && (added ? 'Added in this project' : `On in ${preset.name}`),
          ...scripts.map(scriptLine),
        ].filter(Boolean).join('\n'),
        file: item.file,
        checked: true,
        children: [],
      }, temporary?.suppliers.get(item.id), lasting, { first: [scriptText], rest: [from] });
    }),
  }));
}

// The scope of the project's own choices in words, beside the title of My setup: in the order of projectKey (lib/setup.js),
// so that it names what the choices belong to. Not workspace.name, which adds `(Workspace)` for a workspace file.
function scopeName({ workspaceFile, workspaceFolders }) {
  if (workspaceFile) {
    return workspaceFile.scheme === 'untitled' ? 'Untitled workspace' : path.posix.basename(workspaceFile.path).replace(/\.code-workspace$/, '');
  }
  return workspaceFolders?.[0]?.name || 'Windows with no folder';
}

// Whether My setup has nothing to show yet (following an empty default preset, no active items, no problems, no
// customizations, no temporary additions and no undo), so Cursor renders its first-use welcome actions instead of an
// empty tree. An explicitly chosen empty preset keeps its row so its name and Personal preset state stay visible.
function isEmptySetup({ preset, followsDefault, project, active, paused, problems: found = [], undo = null, temporary }) {
  return Boolean(
    preset?.id &&
    followsDefault &&
    active &&
    active.size === 0 &&
    found.length === 0 &&
    (!paused || paused.size === 0) &&
    !project?.enabled?.length &&
    !project?.disabled?.length &&
    !preset.enabled?.length &&
    !preset.excluded?.length &&
    !temporary?.entries?.length &&
    !undo,
  );
}

// The roots of My setup. preset: the personal preset in use ({ id, name, enabled, excluded }); active: the Set of
// activeItems, null before the first apply ended; problems: the rows of problems(); undo: { label } of the last untick
// while it can still be undone. temporary: { entries, lasting, suppliers } with each entry's snapshot of ids
// and its estimated savings in tokens per chat if removed.
function buildSetupTree(args) {
  const { preset, followsDefault, project, catalog, active, paused = new Map(), problems: found = [], undo = null, temporary } = args;
  if (isEmptySetup(args)) {
    return [];
  }
  const roots = [];
  const customizations = buildCustomizationsNode(catalog, project, preset);
  if (preset.id) {
    roots.push({
      id: 'active-preset',
      kind: 'preset',
      contextValue: customizations ? 'preset.customized' : 'preset',
      label: preset.name,
      description: followsDefault ? 'Following default' : 'Personal preset',
      tooltip: customizations
        ? "Choose or manage presets, or save this project's setup for other projects"
        : 'Choose, save or manage personal and team presets',
      children: [],
    });
  }
  if (found.length > 0) {
    // above the customizations: the section shows about five rows, and a few customizations would push it out of sight
    roots.push({
      id: 'needs-attention', kind: 'attention', contextValue: 'attention', label: 'Needs attention',
      description: String(found.length), tooltip: '', children: found,
    });
  }
  if (customizations) {
    roots.push(customizations);
  }
  roots.push(buildTemporaryNode({ catalog, paused, temporary, active }));
  let description = 'loading…';
  let tooltip = 'What Cursor received in this window';
  let children = [];
  if (active) {
    const cost = activeCost(catalog, active);
    description = [String(active.size), perChat(cost)].filter(Boolean).join(' · ');
    tooltip = [`${active.size} active item${active.size === 1 ? '' : 's'}`, ...costLines(cost, 'In every chat')].join('\n');
    children = activeGroups({ catalog, preset, project, active, paused, temporary });
    if (undo) {
      children.unshift({
        id: UNDO_ROW, kind: 'undo', contextValue: 'activeUndo', label: `Undo: ${undo.label} ${undo.covered ? 'excluded in this project' : 'removed'}`,
        description: '', tooltip: 'Restore what this project said about it before', children: [],
      });
    }
  }
  roots.push({ id: 'active-items', kind: 'activeItems', contextValue: 'activeItems', label: 'Active items', description, tooltip, children });
  return roots;
}

// The row to select once the item row `id` of these roots is unticked: the next item of its group, else the previous one,
// else the Undo row.
function nextAfterUntick(roots, id) {
  for (const group of roots.find((r) => r.id === 'active-items')?.children || []) {
    const at = group.children.findIndex((c) => c.id === id);
    if (at >= 0) {
      return (group.children[at + 1] || group.children[at - 1])?.id || UNDO_ROW;
    }
  }
  return UNDO_ROW;
}

module.exports = {
  receivedItems, activeItems, activeCost, knowsActive, problems, isEmptySetup, buildSetupTree, buildCustomizationsNode, groupItems, scriptLine, nextAfterUntick,
  scopeName,
};
