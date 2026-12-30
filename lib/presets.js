'use strict';

// Presets: the named sets of plugins and items a team repository declares under "teamPresets" in
// .cursor-plugin/marketplace.json (ids relative to the repository), what adding choices changes in the selection,
// and the edits of the file (save, remove, follow a rename). Pure: never requires `vscode`.
// lib/catalog.js requires this module, so it must not require catalog or authoring (the name rules are in lib/names.js).

const { nameError, NAME_RULE } = require('./names');
const checks = require('./checks');
const jsonc = require('./jsonc');
const { CHILD_SUFFIX, repoOfId } = require('./repos');
const selection = require('./selection');

const PRESETS_KEY = 'teamPresets';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const stripBom = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
const withoutRepo = (id) => id.slice(id.indexOf(':') + 1);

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

// Authoring and sharing can add choices to this project. Keep its explicit exclusions,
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
  return { project: next, user: selection.combinedSelection(catalog, user, next), blocked, ...additions(catalog, before, after) };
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

// The repository-relative ids the team preset can save, and its omitted choices. The selection has already
// followed renames. Only an explicit whole-plugin choice without exclusions can include future items. An active plugin
// without items is always one: its name is all there is to save.
function presetOfSelection(catalog, user, project, repo) {
  const { enabled, excluded } = selection.combinedSelection(catalog, user, project);
  const eff = selection.effective(catalog, user, project);
  const plugins = catalog.plugins.filter((plugin) => plugin.repoKey === repo.key);
  const known = new Set(plugins.flatMap((plugin) => [plugin.name, ...plugin.children.map((c) => c.id)]));
  const inRepo = (id) => repoOfId(id) === repo.name;
  const omitted = [...new Set([...excluded, ...project.disabled].filter(inRepo))].sort();
  const unavailable = [...new Set([...enabled, ...project.enabled, ...omitted].filter((id) => inRepo(id) && !known.has(id)))].sort();
  const ids = [];
  for (const plugin of plugins) {
    const e = eff.get(plugin.name);
    const whole = e.full && enabled.includes(plugin.name) && !omitted.some((id) => selection.ownedBy(catalog, plugin.name, id));
    if (whole || (e.active && !plugin.children.length)) {
      ids.push(plugin.pluginName);
    } else if (e.active) {
      ids.push(...plugin.children.filter((c) => e.included.has(c.id)).map((c) => withoutRepo(c.id)));
    }
  }
  return { ids, unavailable: unavailable.map(withoutRepo), excluded: omitted.filter((id) => known.has(id)).map(withoutRepo) };
}

const normalizeId = (id) => id.trim();

// The "teamPresets" value after `oldId` became `newId` (a plugin or an item, ids relative to the repository): the
// entries of every preset that name it, or an item of it (when renaming a plugin), follow. Not an object: as it is.
function renamePresetIds(raw, oldId, newId, { isPlugin = true, otherPlugins = [] } = {}) {
  if (!isPlainObject(raw)) {
    return raw;
  }
  const from = normalizeId(String(oldId));
  const to = normalizeId(String(newId));
  const others = otherPlugins.filter((p) => p !== from);
  const claimedByOther = (id) => others.some((p) => id === p || (id.startsWith(`${p}/`) && CHILD_SUFFIX.test(id.slice(p.length + 1))));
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
      if (!isPlugin || claimedByOther(id)) {
        return entry;
      }
      return id.startsWith(`${from}/`) && CHILD_SUFFIX.test(id.slice(from.length + 1)) ? to + id.slice(from.length) : entry;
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
  presetOfSelection,
  renamePresetIds,
  editableMarketplace,
  savePreset,
  removePreset,
};
