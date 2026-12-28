'use strict';

// The rows of My setup: what is active, what needs attention and the project's own choices (request 94). lib/treeModel.js
// has the rows of Catalog.

const { costOf, costLines, formatTokens, itemLine } = require('./context');
const { effective } = require('./selection');
const { baseName } = require('./repos');
const { repoStatus, pausedDescription, pausedLine } = require('./treeModel');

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

// The ids of the items that are selected, not paused (eff: the selection with the pauses applied) and in what Cursor
// received. registered: Map plugin name -> the registered path; copies: Map plugin name -> the entry of the plugin copy.
function activeItems({ catalog, eff, registered, copies }) {
  const active = new Set();
  for (const plugin of catalog.plugins) {
    const e = eff.get(plugin.name);
    const at = registered.get(plugin.name);
    if (!e || at === undefined) {
      continue;
    }
    let received = e.included;
    if (at !== plugin.dir) {
      // a copy holds what the last sync that succeeded put in it
      const copy = copies.get(plugin.name);
      const ids = new Set(copy && copy.copyRoot === at ? copy.ids : []);
      received = new Set([...e.included].filter((id) => ids.has(id)));
    }
    for (const { id } of plugin.children) {
      if (received.has(id)) {
        active.add(id);
      }
    }
  }
  return active;
}

const activeCost = (catalog, active) => costOf(catalog.plugins.flatMap((p) => p.children.filter((c) => active.has(c.id))));

// Both pass by themselves and are retried.
const TRANSIENT = new Set(['ESTALECOPY', 'EBUSY']);

// Whether an apply that ended tells what is active. One that registered nothing because a sync or another window held a
// repository is tried again: until then nothing is known, and 0 would be wrong. plans: Map repo key -> { problem }.
function knowsActive({ registered, plans }) {
  return registered.size > 0 || ![...plans.values()].some(({ problem }) => problem && TRANSIENT.has(problem.code));
}

const row = (id, label, description, tooltip, target, icon) => ({
  id: `problem:${id}`, kind: 'problem', contextValue: 'problem', label, description, tooltip, target, icon, children: [],
});

// The rows of Needs attention, one per cause. api: Cursor can load plugins; repos: [{ desc, state, planProblem, failed: Map
// plugin name -> error }]; registrationErrors: of the last apply, [{ name, action: 'add' | 'remove', message }];
// registered: Map plugin name -> path; eff and paused: the selection with the pauses applied, and what is paused.
function problems({ api, catalog, repos, registrationErrors = [], registered, eff, paused, conflicts = [] }) {
  const plugins = new Map(catalog.plugins.map((p) => [p.name, p]));
  const nameOf = (desc) => desc.name || baseName(desc.source);
  const repoOf = (name) => plugins.get(name)?.repo;
  const rows = [];
  for (const p of paused.values()) {
    const of = [p.pluginName, repoOf(p.plugin)].filter(Boolean).join(' · ');
    rows.push(row(`paused:${p.id}`, p.name, pausedDescription(p.reason).toLowerCase(), `${of}\n${pausedLine(p.reason)}`, { paused: p.id }, 'debug-pause'));
  }
  for (const c of conflicts) {
    const plugin = plugins.get(c.plugin);
    rows.push(row(
      `conflict:${c.holder}|${c.rel}`, c.rel.split('/').pop(), `conflict · ${plugin?.displayName || c.plugin}`,
      `${c.plugin}/${c.rel}\nChanged in the repository and in the plugin copy. Both versions are kept until you choose one.`,
      { row: `conflict:${c.holder}|${c.rel}` }, 'git-merge',
    ));
  }
  if (!api) {
    rows.push(row('api', 'Plugins cannot be loaded', 'update Cursor', 'This Cursor cannot register plugins from extensions.', 'log', 'error'));
  }
  const repoRows = new Set(); // the repositories that have a row
  const failedRows = [];
  for (const { desc, state, planProblem, failed = new Map() } of repos) {
    // a sync in progress keeps what the last one said, so that the row doesn't come and go
    const status = repoStatus(desc, { ...state, syncing: false });
    const transient = planProblem && TRANSIENT.has(planProblem.code);
    if (status.problem) {
      const more = planProblem && !transient ? `\n${planProblem.message}` : '';
      rows.push(row(`repo:${desc.key}`, nameOf(desc), status.text, `${desc.source}\n${status.text}${more}`, 'log', 'warning'));
      repoRows.add(desc.key);
    } else if (planProblem && !transient) {
      rows.push(row(`repo:${desc.key}`, nameOf(desc), 'plugins not updated', planProblem.message, 'log', 'warning'));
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
      const state = running || !eff.get(name)?.raw?.active ? 'not up to date' : 'not loaded';
      failedRows.push({ name, state, message: err.message });
    }
  }
  if (api) {
    for (const { name, action, message } of registrationErrors) {
      if (!failedRows.some((r) => r.name === name)) {
        failedRows.push({ name, state: action === 'remove' ? 'could not be unloaded' : 'not loaded', message });
      }
    }
  }
  for (const { name, state, message } of failedRows) {
    const plugin = plugins.get(name);
    const of = [plugin?.displayName || name, plugin?.repo].filter(Boolean).join(' · ');
    rows.push(row(`plugin:${name}`, plugin?.displayName || name, state, `${of}\n${message}`, 'log', 'warning'));
  }
  for (const { desc, state } of repos) {
    if (state.changes?.error) {
      rows.push(row(`changes:${desc.key}`, nameOf(desc), 'local changes cannot be read', state.changes.error, 'log', 'warning'));
    }
  }
  return rows;
}

function buildCustomizationsNode(catalog, project, preset) {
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
    const lines = [key, on ? 'Added in this project' : 'Excluded in this project', inheritedLine(plugin, item, on)];
    const label = item ? `${plugin.displayName} / ${item.name}` : plugin?.displayName || key;
    return {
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
    children: [...[...enabled].map((id) => child(id, 'plus')), ...[...disabled].map((id) => child(id, 'minus'))],
  };
}

const scriptLine = (p) =>
  `${p.rel}: ${p.reason === 'added' ? 'added by an update, left out until you accept it' : 'changed by an update, keeps its previous version until you accept it'}`;

function activeGroups({ catalog, preset, project, active, paused }) {
  const chosen = new Set(project?.enabled);
  const items = catalog.plugins.flatMap((plugin) => plugin.children.filter((c) => active.has(c.id)).map((item) => ({ plugin, item })));
  return GROUPS.map(([kind, label]) => {
    const found = items
      .filter(({ item }) => item.kind === kind)
      // every hook group is called "Hooks": its plugin says which it is
      .map(({ plugin, item }) => ({ plugin, item, name: kind === 'hooks' ? plugin.displayName : item.name }))
      .sort((a, b) => a.name.localeCompare(b.name) || String(a.plugin.repo).localeCompare(String(b.plugin.repo)) || a.item.id.localeCompare(b.item.id));
    if (found.length === 0) {
      return null;
    }
    const looks = (f) => JSON.stringify([f.name, f.plugin.repo]);
    const seen = new Map();
    for (const f of found) {
      seen.set(looks(f), (seen.get(looks(f)) || 0) + 1);
    }
    return {
      id: `active-group:${kind}`,
      kind: 'activeGroup',
      contextValue: 'activeGroup',
      label,
      description: String(found.length),
      tooltip: '',
      children: found.map((f) => {
        const { plugin, item, name } = f;
        const scripts = [...paused.values()].filter((p) => p.kind === 'script' && p.skill === item.id);
        const scriptText = scripts.length > 0 ? `${scripts.length} ${scripts.length === 1 ? 'script' : 'scripts'} paused` : '';
        const added = chosen.has(item.id) || chosen.has(plugin.name);
        return {
          id: `active:${item.id}`,
          key: item.id,
          kind,
          contextValue: 'activeItem',
          label: name,
          description: [plugin.repo, seen.get(looks(f)) > 1 ? plugin.displayName : '', scriptText].filter(Boolean).join(' · '),
          tooltip: [
            `Plugin: ${plugin.displayName}`,
            `Repository: ${plugin.repo}`,
            itemLine(item),
            added ? 'Added in this project' : `On in ${preset.name}`,
            ...scripts.map(scriptLine),
          ].filter(Boolean).join('\n'),
          file: item.file,
          checked: true,
          children: [],
        };
      }),
    };
  }).filter(Boolean);
}

// The roots of My setup. preset: the personal preset in use ({ id, name, enabled, excluded }); active: the Set of
// activeItems, null before the first apply ended; problems: the rows of problems(); undo: { label } of the last untick
// while it can still be undone.
function buildSetupTree({ preset, followsDefault, project, catalog, active, paused = new Map(), problems: found = [], undo = null }) {
  const roots = [];
  if (preset.id) {
    roots.push({
      id: 'active-preset', kind: 'preset', label: preset.name,
      description: followsDefault ? 'Following default' : 'Personal preset',
      tooltip: 'Choose or manage personal and team presets', children: [],
    });
  }
  if (found.length > 0) {
    // above the customizations: the section shows about five rows, and a few customizations would push it out of sight
    roots.push({
      id: 'needs-attention', kind: 'attention', contextValue: 'attention', label: 'Needs attention',
      description: String(found.length), tooltip: '', children: found,
    });
  }
  const customizations = buildCustomizationsNode(catalog, project, preset);
  if (customizations) {
    roots.push(customizations);
  }
  let description = 'loading…';
  let tooltip = 'What Cursor received in this window';
  let children = [];
  if (active) {
    const cost = activeCost(catalog, active);
    description = [String(active.size), cost.total > 0 ? `~${formatTokens(cost.total)} tokens per chat` : ''].filter(Boolean).join(' · ');
    tooltip = [`${active.size} active item${active.size === 1 ? '' : 's'}`, ...costLines(cost, 'In every chat')].join('\n');
    children = activeGroups({ catalog, preset, project, active, paused });
    if (undo) {
      children.unshift({
        id: UNDO_ROW, kind: 'undo', contextValue: 'activeUndo', label: `Undo: ${undo.label} removed`,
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

module.exports = { activeItems, activeCost, knowsActive, problems, buildSetupTree, buildCustomizationsNode, nextAfterUntick };
