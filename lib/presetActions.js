'use strict';

const { setupOf, choosePreset, savePreset } = require('./setup');
const { selectionOf } = require('./configured');
const { additions } = require('./presets');
const { combinedSelection } = require('./selection');

function nameError(data, name, exceptId) {
  if (!name.trim()) {
    return 'Enter a name for your preset.';
  }
  if (data.presets.some((p) => p.id !== exceptId && p.name === name.trim())) {
    return 'You already have a preset with this name. Choose another name.';
  }
  return null;
}

function usage(data, id) {
  const count = Object.values(data.projects).filter((p) => p.presetId === id).length;
  return { count, isDefault: data.defaultId === id, inUse: !!count || data.defaultId === id };
}

// A replacement for an explicit choice stays explicit, even when it happens to be the default today.
function deletePreset(data, id, replacement) {
  const used = usage(data, id);
  if (used.inUse && !data.presets.some((p) => p.id !== id && p.id === replacement)) {
    throw new Error('Choose a different preset to replace this one.');
  }
  if (used.isDefault) {
    data.defaultId = replacement;
  }
  for (const project of Object.values(data.projects)) {
    if (project.presetId === id) {
      project.presetId = replacement;
    }
  }
  data.presets = data.presets.filter((p) => p.id !== id);
}

// Apply the decision to a fresh read under the setup lock. A different project's ticks can change
// freely, but a new user of a preset about to be deleted must be included in the replacement question.
function applyAction(data, key, shown, action) {
  const { type, id, name, value, replacement } = action;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (data.defaultId !== shown.defaultId || !same(data.presets, shown.presets) ||
      !same(setupOf(data, key), setupOf(shown, key)) ||
      (type === 'delete' && !same(usage(data, id), usage(shown, id)))) {
    throw new Error('Your setup changed in another window. Review the preset again.');
  }
  const preset = data.presets.find((p) => p.id === id);
  if (type === 'create' || type === 'rename') {
    const error = nameError(data, name, type === 'rename' ? id : undefined);
    if (error) {
      throw new Error(error);
    }
    if (type === 'rename') {
      preset.name = name;
    } else {
      const created = savePreset(data, name, value);
      if (action.use) {
        choosePreset(data, key, created);
      }
    }
  } else if (type === 'use') {
    choosePreset(data, key, id);
  } else if (type === 'default') {
    data.defaultId = id;
  } else if (type === 'delete') {
    deletePreset(data, id, replacement);
  } else if (type === 'edit') {
    Object.assign(preset, value);
    if (action.absorb) {
      const { project } = setupOf(data, key);
      project.enabled = [];
      project.excluded = [];
    }
  } else {
    throw new Error('Unknown preset action.');
  }
}

function list(lines, title, names) {
  if (names.length) {
    lines.push(`${title} · ${names.join(', ')}`);
  }
}

// On a switch show what changes here. For a shared edit, compare the presets themselves:
// a project exclusion here must never hide a server that another project could start.
function preview(catalog, before, after, project = null) {
  const from = selectionOf({ catalog, user: before, project });
  const to = selectionOf({ catalog, user: after, project });
  const { runsCommands, lines } = selectionChanges(catalog, from.eff, to.eff);
  const previous = project ? combinedSelection(catalog, from.user, from.project) : from.user;
  const next = project ? combinedSelection(catalog, to.user, to.project) : to.user;
  const changed = (a, b) => {
    const known = new Set(b);
    return a.filter((id) => !known.has(id));
  };
  const pluginNames = new Set(catalog.plugins.map((p) => p.name));
  const plugins = (a, b) => changed(a.enabled, b.enabled).filter((id) => pluginNames.has(id));
  list(lines, 'Follows future items', plugins(next, previous));
  list(lines, 'Stops following future items', plugins(previous, next));
  const available = new Set(catalog.plugins.flatMap((p) => [p.name, ...p.children.map((c) => c.id)]));
  for (const field of ['enabled', 'excluded']) {
    const missing = (a, b) => changed(a[field], b[field]).filter((id) => !available.has(id));
    const what = field === 'enabled' ? 'selections' : 'exclusions';
    list(lines, `Adds unavailable ${what}`, missing(next, previous));
    list(lines, `Removes unavailable ${what}`, missing(previous, next));
  }
  return { runsCommands, detail: lines.join('\n') };
}

// Shared by the preset preview and a temporary addition. Check declared servers even when it is a single
// skill that brings its plugin on.
function selectionChanges(catalog, from, to) {
  const added = additions(catalog, from, to);
  const removed = additions(catalog, to, from);
  const ids = ({ items, plugins }) => [
    ...items.map((c) => c.id), ...plugins.filter((p) => !p.children.length).map((p) => p.name),
  ];
  const lines = [];
  const servers = added.items.filter((c) => c.kind === 'mcp').map((c) => c.id);
  for (const plugin of added.plugins) {
    if (plugin.customPaths?.includes('mcpServers')) {
      servers.push(`${plugin.name} (servers declared in plugin.json)`);
    }
  }
  const hooks = added.items.filter((c) => c.kind === 'hooks').map((c) => c.id);
  list(lines, 'MCP servers it turns on', servers);
  list(lines, 'Hooks it turns on', hooks);
  const runsCommands = !!(servers.length || hooks.length);
  if (runsCommands) {
    lines.push('They run commands on your machine. Changes paused for review stay paused.');
  }
  list(lines, 'Adds', ids(added).filter((id) => !servers.includes(id) && !hooks.includes(id)));
  list(lines, 'Removes', ids(removed));
  if (!lines.length) {
    lines.push('No change to the items selected in this catalog.');
  }
  return { runsCommands, lines };
}

module.exports = { nameError, usage, applyAction, preview, selectionChanges };
