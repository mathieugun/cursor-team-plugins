'use strict';

// Presets: the named sets of plugins and items a team repository declares under "teamPresets" in
// .cursor-plugin/marketplace.json (ids relative to the repository), what applying one changes in the selection, the
// texts of the picker, and the edits of the file (save, remove, follow a rename). Pure: never requires `vscode`.
// lib/catalog.js requires this module, so it must not require catalog or authoring (the name rules are in lib/names.js).

const { nameError, NAME_RULE } = require('./names');
const checks = require('./checks');
const { costOf, formatTokens } = require('./context');
const jsonc = require('./jsonc');
const selection = require('./selection');

const PRESETS_KEY = 'teamPresets';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const stripBom = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
const withoutRepo = (id) => id.slice(id.indexOf(':') + 1);
const runsCommands = (child) => child.kind === 'mcp' || child.kind === 'hooks';

// { presets, problems } of the raw "teamPresets" value (undefined when absent) of a repository whose plugins (as
// readCatalog returns them, ids without the repository's name) are `plugins`. presets: [{ name, description, enable }]
// in the file's order, the valid ones only, each with the ids the repository has; problems: the messages of what was
// left out.
function parsePresets(raw, plugins) {
  const presets = [];
  const problems = [];
  if (raw === undefined) {
    return { presets, problems };
  }
  if (!isPlainObject(raw)) {
    return { presets, problems: ['marketplace.json: "teamPresets" is not an object'] };
  }
  const known = new Set();
  for (const p of plugins) {
    known.add(p.name);
    for (const c of p.children) {
      known.add(c.id);
    }
  }
  for (const [name, v] of Object.entries(raw)) {
    const label = `marketplace.json: preset "${name}"`;
    if (nameError(name)) {
      problems.push(`${label}: invalid name. ${NAME_RULE}`);
      continue;
    }
    if (!isPlainObject(v)) {
      problems.push(`${label} is not an object`);
      continue;
    }
    if (!Array.isArray(v.enable) || !v.enable.every((x) => typeof x === 'string')) {
      problems.push(`${label}: "enable" is not a list of strings`);
      continue;
    }
    let description = '';
    if (v.description !== undefined) {
      if (typeof v.description === 'string') {
        description = v.description.trim();
      } else {
        problems.push(`${label}: "description" is not a string`);
      }
    }
    const enable = [];
    for (const entry of v.enable) {
      const id = normalizeId(entry);
      if (!known.has(id)) {
        problems.push(`${label}: no plugin or item "${id}" in this repository`);
      } else if (!enable.includes(id)) {
        enable.push(id);
      }
    }
    presets.push({ name, description, enable });
  }
  return { presets, problems };
}

// A team preset adds choices in this project. Keep the project's explicit exclusions,
// even when the preset names a whole plugin. Never turn individual ticks into a plugin tick.
function presetChanges(catalog, user, ids, project = { enabled: [], disabled: [] }) {
  const before = selection.effective(catalog, user, project);
  const enabled = new Set(project.enabled);
  const disabled = new Set(project.disabled);
  const requested = ids.map((id) => selection.findOwner(catalog, id)).filter(Boolean);
  const selected = (eff, { plugin, child }) => child ? eff.get(plugin.name).included.has(child) : eff.get(plugin.name).full;
  // A plugin whose missing items are all excluded here gains nothing: a tick would only keep it on in other personal presets.
  const gains = ({ plugin, child }) => child || !plugin.children.length ||
    plugin.children.some((c) => !before.get(plugin.name).included.has(c.id) && !disabled.has(c.id));
  for (const owner of requested) {
    const id = owner.child || owner.plugin.name;
    if (!selected(before, owner) && !disabled.has(id) && !disabled.has(owner.plugin.name) && gains(owner)) {
      enabled.add(id);
    }
  }
  const next = { enabled: [...enabled].sort(), disabled: project.disabled };
  const after = selection.effective(catalog, user, next);
  const blocked = requested.some((owner) => !selected(after, owner));
  return { project: next, user: selection.combinedSelection(user, next), blocked, ...additions(catalog, before, after) };
}

function additions(catalog, before, after) {
  const items = [];
  const plugins = [];
  for (const plugin of catalog.plugins) {
    const b = before.get(plugin.name);
    const a = after.get(plugin.name);
    if (!b.active && a.active) {
      plugins.push(plugin);
    }
    items.push(...plugin.children.filter((c) => a.included.has(c.id) && !b.included.has(c.id)));
  }
  return { items, plugins };
}

// The `detail` line of a picker row: the plugins the preset names (pluginNames, without the repository prefix), then
// what it would add: `review · adds 7 items · ~120 tokens per chat · runs commands (MCP servers or hooks)`. A preset
// that names nothing the repository has: `nothing in this repository`.
function rowDetail(pluginNames, changes) {
  if (pluginNames.length === 0) {
    return 'nothing in this repository';
  }
  const names = pluginNames.join(', ');
  if (changes.items.length === 0 && changes.plugins.length === 0) {
    return changes.blocked ? `${names} · project exclusions apply` : `${names} · already enabled`;
  }
  const n = changes.items.length;
  const parts = [names, `adds ${n} item${n === 1 ? '' : 's'}`];
  if (changes.blocked) {
    parts.push('project exclusions apply');
  }
  const cost = costOf(changes.items);
  if (cost.total > 0) {
    parts.push(`~${formatTokens(cost.total)} tokens per chat`);
  }
  if (changes.items.some(runsCommands)) {
    parts.push('runs commands (MCP servers or hooks)');
  }
  return parts.join(' · ');
}

// The modal that asks before applying: null when nothing in `changes` runs commands (ticking the presets is the
// confirmation then), else { message, detail } naming the MCP servers and hook groups it turns on.
function confirmText(presetNames, repoLabel, changes) {
  const servers = changes.items.filter((c) => c.kind === 'mcp').map((c) => withoutRepo(c.id));
  const hooks = [
    ...new Set(changes.items.filter((c) => c.kind === 'hooks').map((c) => withoutRepo(c.id).split('/')[0])),
  ];
  if (servers.length === 0 && hooks.length === 0) {
    return null;
  }
  const lines = [];
  if (servers.length > 0) {
    lines.push(`MCP servers it turns on: ${servers.join(', ')}`);
  }
  if (hooks.length > 0) {
    lines.push(`Hooks it turns on: ${hooks.join(', ')}`);
  }
  lines.push('They run commands on your machine.');
  return { message: `Enable ${presetNames.join(', ')} from ${repoLabel}?`, detail: lines.join('\n') };
}

// The ids (relative to the repository) of what the selection ticks in the repository `repoKey`: the name of a
// fully ticked plugin, else the ids of the ticked items.
function presetOfSelection(catalog, user, repoKey) {
  const eff = selection.effective(catalog, user, null);
  const ids = [];
  for (const plugin of catalog.plugins) {
    if (plugin.repoKey !== repoKey) {
      continue;
    }
    const e = eff.get(plugin.name);
    if (e.full) {
      ids.push(plugin.pluginName);
    } else if (e.active) {
      ids.push(...plugin.children.filter((c) => e.included.has(c.id)).map((c) => withoutRepo(c.id)));
    }
  }
  return ids;
}

const normalizeId = (id) => id.trim();

// The "teamPresets" value after `oldId` became `newId` (a plugin or an item, ids relative to the repository): the
// entries of every preset that name it, or an item of it, follow. Not an object: as it is.
function renamePresetIds(raw, oldId, newId) {
  if (!isPlainObject(raw)) {
    return raw;
  }
  const from = normalizeId(String(oldId));
  const to = normalizeId(String(newId));
  const out = {};
  for (const [name, v] of Object.entries(raw)) {
    if (!isPlainObject(v) || !Array.isArray(v.enable)) {
      out[name] = v;
      continue;
    }
    const moved = v.enable.map((entry) => {
      if (typeof entry !== 'string') {
        return entry;
      }
      const id = normalizeId(entry);
      if (id === from) {
        return to;
      }
      return id.startsWith(`${from}/`) ? to + id.slice(from.length) : entry;
    });
    const seen = new Set();
    out[name] = {
      ...v,
      enable: moved.filter((entry) => {
        if (typeof entry !== 'string') {
          return true;
        }
        const key = normalizeId(entry);
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      }),
    };
  }
  return out;
}

// { obj } (the parsed file; {} for a file that does not exist: text null) or { error } when the file can't be edited.
function editableMarketplace(text) {
  if (text === null) {
    return { obj: {} };
  }
  if (checks.conflictMarkerLine(text) > 0) {
    return { error: 'marketplace.json has conflict markers from a merge: resolve them first.' };
  }
  let obj;
  try {
    obj = JSON.parse(stripBom(text));
  } catch (err) {
    return { error: `marketplace.json is not valid JSON (${err.message}): fix it first.` };
  }
  if (!isPlainObject(obj)) {
    return { error: 'marketplace.json is not a JSON object: fix it first.' };
  }
  if (obj[PRESETS_KEY] !== undefined && !isPlainObject(obj[PRESETS_KEY])) {
    return { error: 'marketplace.json: "teamPresets" is not an object: fix it first.' };
  }
  return { obj };
}

// The text of marketplace.json with the preset `name` = value ({ description?, enable }) saved: added at the end of
// "teamPresets" (which is added at the end of the file when missing), or replaced where it is. text: null when the file
// does not exist.
function savePreset(text, name, value) {
  if (text === null) {
    return `${JSON.stringify({ [PRESETS_KEY]: { [name]: value } }, null, 2)}\n`;
  }
  const obj = JSON.parse(stripBom(text));
  if (obj[PRESETS_KEY] === undefined) {
    return jsonc.addMember(text, [], PRESETS_KEY, { [name]: value });
  }
  return jsonc.setMember(text, [PRESETS_KEY], name, value);
}

// The text without the preset `name`, and without "teamPresets" when it was the last one.
function removePreset(text, name) {
  const out = jsonc.removeMember(text, [PRESETS_KEY], name);
  const left = JSON.parse(stripBom(out))[PRESETS_KEY];
  return isPlainObject(left) && Object.keys(left).length === 0 ? jsonc.removeMember(out, [], PRESETS_KEY) : out;
}

module.exports = {
  PRESETS_KEY,
  parsePresets,
  presetChanges,
  additions,
  rowDetail,
  confirmText,
  presetOfSelection,
  renamePresetIds,
  editableMarketplace,
  savePreset,
  removePreset,
};
