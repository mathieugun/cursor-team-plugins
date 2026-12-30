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

// Refuses when what was shown differs from a fresh read under the setup lock. A different project's ticks can change
// freely, but a new user of a preset about to be deleted must be included in the replacement question.
function checkAction(data, key, shown, { type, id }) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (data.defaultId !== shown.defaultId || !same(data.presets, shown.presets) ||
      !same(setupOf(data, key), setupOf(shown, key)) ||
      (type === 'delete' && !same(usage(data, id), usage(shown, id)))) {
    throw new Error('Your setup changed in another window. Review the preset again.');
  }
}

// The change itself, for a host that has made its own check. key: the project's, which only `use` and `absorb` need.
// Returns the id of the preset that was created or acted on.
function changeSetup(data, key, action) {
  const { type, id, name, value, replacement } = action;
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
      return created;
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
  return id;
}

function applyAction(data, key, shown, action) {
  checkAction(data, key, shown, action);
  changeSetup(data, key, action);
}

function list(lines, title, names) {
  if (names.length) {
    lines.push(`${title} · ${names.join(', ')}`);
  }
}

// What a change of the ticks, from `from` to `to`, turns on and off. With `usable`, only the items that the host loads
// count, and nothing is said of the servers that plugin.json declares, which are no items.
function selectionData(catalog, from, to, { usable } = {}) {
  const only = ({ items, plugins }) => (usable ? { items: items.filter(usable), plugins: [] } : { items, plugins });
  const added = only(additions(catalog, from, to));
  const removed = only(additions(catalog, to, from));
  const servers = added.items.filter((c) => c.kind === 'mcp').map((c) => c.id);
  for (const plugin of added.plugins) {
    if (plugin.customPaths?.includes('mcpServers')) {
      servers.push(`${plugin.name} (servers declared in plugin.json)`);
    }
  }
  return { added, removed, servers, hooks: added.items.filter((c) => c.kind === 'hooks').map((c) => c.id) };
}

// Two presets, with the choices of a project when given, as data: what each turns on (`from`, `to`), what differs, the
// plugins that start or stop being followed, and the unavailable choices that come or go.
function previewData(catalog, before, after, project = null, options = {}) {
  const from = selectionOf({ catalog, user: before, project });
  const to = selectionOf({ catalog, user: after, project });
  const previous = project ? combinedSelection(catalog, from.user, from.project) : from.user;
  const next = project ? combinedSelection(catalog, to.user, to.project) : to.user;
  const changed = (a, b) => {
    const known = new Set(b);
    return a.filter((id) => !known.has(id));
  };
  const pluginNames = new Set(catalog.plugins.map((p) => p.name));
  const plugins = (a, b) => changed(a.enabled, b.enabled).filter((id) => pluginNames.has(id));
  const available = new Set(catalog.plugins.flatMap((p) => [p.name, ...p.children.map((c) => c.id)]));
  const missing = (field, a, b) => changed(a[field], b[field]).filter((id) => !available.has(id));
  const unavailable = Object.fromEntries(['enabled', 'excluded'].map((field) =>
    [field, { added: missing(field, next, previous), removed: missing(field, previous, next) }]));
  return {
    from: from.eff,
    to: to.eff,
    ...selectionData(catalog, from.eff, to.eff, options),
    follows: plugins(next, previous),
    stops: plugins(previous, next),
    unavailable,
  };
}

// On a switch show what changes here. For a shared edit, compare the presets themselves:
// a project exclusion here must never hide a server that another project could start.
function preview(catalog, before, after, project = null) {
  const data = previewData(catalog, before, after, project);
  const { runsCommands, lines } = changesText(data);
  list(lines, 'Follows future items', data.follows);
  list(lines, 'Stops following future items', data.stops);
  for (const [field, what] of [['enabled', 'selections'], ['excluded', 'exclusions']]) {
    list(lines, `Adds unavailable ${what}`, data.unavailable[field].added);
    list(lines, `Removes unavailable ${what}`, data.unavailable[field].removed);
  }
  return { runsCommands, detail: lines.join('\n') };
}

function changesText({ added, removed, servers, hooks }) {
  const ids = ({ items, plugins }) => [
    ...items.map((c) => c.id), ...plugins.filter((p) => !p.children.length).map((p) => p.name),
  ];
  const lines = [];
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

// Shared by the preset preview and a temporary addition. Check declared servers even when it is a single
// skill that brings its plugin on.
function selectionChanges(catalog, from, to) {
  return changesText(selectionData(catalog, from, to));
}

module.exports = { nameError, usage, applyAction, checkAction, changeSetup, preview, previewData, selectionChanges, selectionData };
