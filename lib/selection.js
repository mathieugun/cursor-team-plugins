'use strict';

const { CHILD_SUFFIX, followRenames } = require('./repos');
const { hookId } = require('./hooks');

function uniqSorted(list) {
  return [...new Set(list)].sort();
}

function childIds(plugin) {
  return plugin.children.map((c) => c.id);
}

const isChildOfPrefix = (prefix, id) => id.startsWith(`${prefix}/`) && CHILD_SUFFIX.test(id.slice(prefix.length + 1));

function hasChildSuffix(id) {
  for (let at = id.indexOf('/'); at >= 0; at = id.indexOf('/', at + 1)) {
    if (CHILD_SUFFIX.test(id.slice(at + 1))) {
      return true;
    }
  }
  return false;
}

// Ownership index for a catalog: maps plugin names, known child ids and synthetic hook ids
// without splitting on the first `/`, and detects ambiguous collisions.
function catalogIndex(catalog) {
  const plugins = new Map();
  const childOwners = new Map();
  const addOwner = (id, pluginName) => {
    let owners = childOwners.get(id);
    if (!owners) {
      owners = new Set();
      childOwners.set(id, owners);
    }
    owners.add(pluginName);
  };
  for (const plugin of catalog?.plugins || []) {
    plugins.set(plugin.name, plugin);
    for (const child of plugin.children || []) {
      addOwner(child.id, plugin.name);
    }
    addOwner(hookId(plugin), plugin.name);
  }
  const knownOf = (id) => {
    const asPlugin = plugins.get(id);
    const owners = childOwners.get(id);
    if (asPlugin && owners?.size) {
      return {
        ambiguous: true,
        owners: new Set([asPlugin.name, ...owners]),
        reason: `Ownership of ${id} is ambiguous: it matches both plugin ${asPlugin.name} and an item of ${[...owners].sort().join(', ')}.`,
      };
    }
    if (owners?.size > 1) {
      return {
        ambiguous: true,
        owners: new Set(owners),
        reason: `Ownership of ${id} is ambiguous: it matches items in ${[...owners].sort().join(', ')}.`,
      };
    }
    if (asPlugin) {
      return { known: true, kind: 'plugin', plugin: asPlugin.name };
    }
    if (owners?.size === 1) {
      const owner = [...owners][0];
      return { known: true, kind: 'item', plugin: owner, hooks: id === hookId(plugins.get(owner)) };
    }
    return { known: false };
  };
  const unavailableOwner = (id, extraPlugins = []) => {
    const candidates = [];
    for (const name of plugins.keys()) {
      if (isChildOfPrefix(name, id)) {
        candidates.push(name);
      }
    }
    for (const name of extraPlugins) {
      if (name !== id && !plugins.has(name) && isChildOfPrefix(name, id) && !candidates.includes(name)) {
        candidates.push(name);
      }
    }
    if (candidates.length > 1) {
      return {
        ambiguous: true,
        candidates,
        reason: `Ownership of ${id} is ambiguous between ${candidates.sort().join(' and ')}.`,
      };
    }
    return { plugin: candidates[0] || null, knownPlugin: candidates.length === 1 && plugins.has(candidates[0]) };
  };
  return { plugins, knownOf, unavailableOwner };
}

// Whether `id` is owned as a child of `pluginName` in `catalog` (known child, hook id, or unambiguous
// unavailable child). Throws when ownership is ambiguous.
function ownedBy(catalog, pluginName, id, extraPlugins = []) {
  const idx = catalogIndex(catalog);
  const k = idx.knownOf(id);
  if (k.ambiguous) {
    if (k.owners.has(pluginName)) {
      throw new Error(k.reason);
    }
    return false;
  }
  if (k.known) {
    return k.kind === 'item' && k.plugin === pluginName;
  }
  const u = idx.unavailableOwner(id, extraPlugins);
  if (u.ambiguous) {
    if (u.candidates.includes(pluginName)) {
      throw new Error(u.reason);
    }
    return false;
  }
  return u.plugin === pluginName;
}

// A project decision on an item wins over its plugin, then the personal preset supplies
// the rest.
function effective(catalog, user, project) {
  const enabled = new Set(user.enabled);
  const excluded = new Set(user.excluded);
  const plus = new Set(project?.enabled);
  const minus = new Set(project?.disabled);
  const choice = (id) => minus.has(id) ? false : plus.has(id) ? true : undefined;
  const result = new Map();
  for (const plugin of catalog.plugins) {
    const { name, children, neutral } = plugin;
    const whole = choice(name);
    const inherited = (id) => enabled.has(name) ? !excluded.has(id) : enabled.has(id);
    const included = new Set();
    for (const { id } of children) {
      if (choice(id) ?? whole ?? inherited(id)) {
        included.add(id);
      }
    }
    const active = children.length || neutral ? included.size > 0 : whole ?? enabled.has(name);
    // An explicit exclusion also suppresses a temporarily missing or invalid hook configuration.
    const hooks = hookId(plugin);
    const hooksDisabled = !(choice(hooks) ?? whole ?? (!excluded.has(hooks) || inherited(hooks)));
    result.set(name, { active, full: active && included.size === children.length, included, hooksDisabled });
  }
  return result;
}

// What at least one of several selections of the same catalog turns on.
function anyOf(effs) {
  const result = new Map();
  for (const eff of effs) {
    for (const [name, e] of eff) {
      const r = result.get(name);
      result.set(name, r ? {
        active: r.active || e.active,
        full: r.full || e.full,
        included: new Set([...r.included, ...e.included]),
        hooksDisabled: r.hooksDisabled && e.hooksDisabled,
      } : e);
    }
  }
  return result;
}

function findOwner(catalog, id) {
  for (const plugin of catalog.plugins) {
    if (plugin.name === id) {
      return { plugin, child: null };
    }
    if (plugin.children.some((c) => c.id === id)) {
      return { plugin, child: id };
    }
  }
  return null;
}

// promote: false keeps a plugin whose items are all ticked one by one from being ticked itself, which would turn on its future
// items too.
function toggle(catalog, user, id, checked, { promote = true } = {}) {
  const enabled = new Set(user.enabled || []);
  const excluded = new Set(user.excluded || []);
  const owner = findOwner(catalog, id);
  if (owner) {
    const { plugin, child } = owner;
    const P = plugin.name;
    const ids = childIds(plugin);
    if (child === null) {
      for (const i of [...ids, hookId(plugin)]) {
        enabled.delete(i);
        excluded.delete(i);
      }
      if (checked) {
        enabled.add(P);
      } else {
        enabled.delete(P);
      }
    } else if (enabled.has(P)) {
      if (checked) {
        excluded.delete(child);
      } else {
        excluded.add(child);
      }
    } else if (checked) {
      enabled.add(child);
    } else {
      enabled.delete(child);
    }
    if (ids.length > 0) {
      if (enabled.has(P) && ids.every((i) => excluded.has(i))) {
        enabled.delete(P);
        for (const i of ids) {
          enabled.delete(i);
          excluded.delete(i);
        }
      } else if (promote && !enabled.has(P) && ids.every((i) => enabled.has(i))) {
        for (const i of ids) {
          enabled.delete(i);
        }
        enabled.add(P);
      }
    }
  }
  return { enabled: uniqSorted(enabled), excluded: uniqSorted(excluded) };
}

// An opposite tick is a new choice, even when it agrees with the preset. Only a deliberate
// whole-plugin tick replaces that plugin's child choices (including unambiguous unavailable children).
// Reset (checked === undefined) removes one row only. Refuses destructive changes when ownership is ambiguous.
function customize(catalog, project, id, checked, extra = null) {
  if (checked === undefined) {
    return {
      enabled: uniqSorted(project.enabled.filter((x) => x !== id)),
      disabled: uniqSorted(project.disabled.filter((x) => x !== id)),
    };
  }
  const idx = catalogIndex(catalog);
  const target = idx.knownOf(id);
  if (target.ambiguous) {
    throw new Error(target.reason);
  }
  if (!target.known) {
    throw new Error(`Cannot change ${id}: its ownership cannot be determined while it is unavailable.`);
  }
  const drop = new Set([id]);
  if (target.kind === 'plugin') {
    const P = target.plugin;
    const own = [...project.enabled, ...project.disabled];
    const all = [...new Set([...own, ...(extra?.enabled || []), ...(extra?.excluded || [])])];
    const hasStoredChild = (parent) => all.some((x) => x !== parent && isChildOfPrefix(parent, x));
    for (const other of own) {
      if (other === P) {
        continue;
      }
      const k = idx.knownOf(other);
      if (k.ambiguous) {
        if (k.owners.has(P)) {
          throw new Error(k.reason);
        }
        continue;
      }
      if (k.known) {
        if (k.kind === 'item' && k.plugin === P) {
          drop.add(other);
        }
        continue;
      }
      const u = idx.unavailableOwner(other, all);
      if (u.ambiguous) {
        if (u.candidates.includes(P)) {
          throw new Error(u.reason);
        }
        continue;
      }
      if (u.plugin === P) {
        if (hasStoredChild(other)) {
          throw new Error(`Ownership of ${other} is ambiguous: it matches both an item of ${P} and a plugin with its own items.`);
        }
        drop.add(other);
      }
    }
  }
  const enabled = project.enabled.filter((x) => !drop.has(x));
  const disabled = project.disabled.filter((x) => !drop.has(x));
  (checked ? enabled : disabled).push(id);
  return { enabled: uniqSorted(enabled), disabled: uniqSorted(disabled) };
}

// A reusable selection keeps the distinction between a plugin (including future children)
// and a collection of individual items. Uses actual catalog ownership, preserves unavailable ids,
// and refuses destructive merges when ownership is ambiguous.
function combinedSelection(catalog, user, project) {
  const userEnabled = user?.enabled || [];
  const userExcluded = user?.excluded || [];
  const projEnabled = project?.enabled || [];
  const projDisabled = project?.disabled || [];
  if (!projEnabled.length && !projDisabled.length) {
    return { enabled: uniqSorted(userEnabled), excluded: uniqSorted(userExcluded) };
  }
  const idx = catalogIndex(catalog);
  const all = [...new Set([...userEnabled, ...userExcluded, ...projEnabled, ...projDisabled])];
  const hasStoredChild = (parent) => all.some((x) => x !== parent && isChildOfPrefix(parent, x));
  for (const id of all) {
    const k = idx.knownOf(id);
    if (k.ambiguous) {
      throw new Error(k.reason);
    }
  }
  const unavailableParents = all.filter((id) => !idx.knownOf(id).known);
  const ownerOf = (id, { checkAmbiguous = false } = {}) => {
    const k = idx.knownOf(id);
    if (k.known) {
      return k.kind === 'plugin' ? { kind: 'plugin', plugin: k.plugin } : { kind: 'item', plugin: k.plugin, hooks: k.hooks };
    }
    const u = idx.unavailableOwner(id, unavailableParents);
    if (u.ambiguous) {
      if (checkAmbiguous) {
        throw new Error(u.reason);
      }
      return { kind: 'ambiguous', reason: u.reason, candidates: u.candidates };
    }
    if (u.plugin && hasStoredChild(id)) {
      const reason = `Ownership of ${id} is ambiguous: it matches both an item of ${u.plugin} and a plugin with its own items.`;
      if (checkAmbiguous) {
        throw new Error(reason);
      }
      return { kind: 'ambiguous', reason, candidates: [u.plugin] };
    }
    const hooks = u.plugin && /^(?:cursor\/)?hooks$/.test(id.slice(u.plugin.length + 1));
    return u.plugin ? { kind: 'item', plugin: u.plugin, hooks } : { kind: 'unavailable', plugin: null };
  };

  const projDisabledSet = new Set(projDisabled);
  const whole = new Set([...projEnabled, ...projDisabled].filter((id) => {
    if (idx.plugins.has(id)) {
      return true;
    }
    const info = ownerOf(id);
    return info.kind === 'unavailable' && !hasChildSuffix(id);
  }));
  const enabled = new Set(userEnabled);
  const excluded = new Set(userExcluded);

  for (const id of [...userEnabled, ...userExcluded]) {
    if (whole.has(id)) {
      enabled.delete(id);
      excluded.delete(id);
      continue;
    }
    const info = ownerOf(id);
    if (info.kind === 'ambiguous') {
      if (info.candidates.some((c) => whole.has(c))) {
        throw new Error(info.reason);
      }
      continue;
    }
    const owner = info.plugin;
    if (owner && whole.has(owner)) {
      enabled.delete(id);
      excluded.delete(id);
    }
  }

  for (const id of projEnabled) {
    if (projDisabledSet.has(id)) {
      continue;
    }
    const info = ownerOf(id, { checkAmbiguous: true });
    if (info.kind === 'plugin' || whole.has(id)) {
      enabled.add(id);
      continue;
    }
    if (info.kind === 'unavailable' && hasStoredChild(id) && userExcluded.some((x) => isChildOfPrefix(id, x))) {
      throw new Error(`Cannot combine choices for unavailable plugin ${id}: its ownership of saved items is ambiguous while it is unavailable.`);
    }
    excluded.delete(id);
    if (!info.plugin || !enabled.has(info.plugin)) {
      enabled.add(id);
    }
  }

  for (const id of projDisabled) {
    const info = ownerOf(id, { checkAmbiguous: true });
    if (info.kind === 'plugin' || whole.has(id)) {
      continue;
    }
    if (info.kind === 'unavailable' && hasStoredChild(id)) {
      throw new Error(`Cannot combine choices for unavailable plugin ${id}: its ownership of saved items is ambiguous while it is unavailable.`);
    }
    enabled.delete(id);
    if ((info.plugin && enabled.has(info.plugin)) || info.hooks) {
      excluded.add(id);
    }
  }

  return { enabled: uniqSorted(enabled), excluded: uniqSorted(excluded) };
}

function moveChoices(catalog, user, project, from, to, move = (id) => to + id.slice(from.length)) {
  const idx = catalogIndex(catalog);
  const fromInfo = idx.knownOf(from);
  if (fromInfo.ambiguous) {
    throw new Error(fromInfo.reason);
  }
  const combined = combinedSelection(catalog, user, project);
  const all = [...new Set([...(project?.enabled || []), ...(project?.disabled || []), ...combined.enabled, ...combined.excluded])];
  const hasStoredChild = (parent) => all.some((x) => x !== parent && isChildOfPrefix(parent, x));
  const belongs = (id) => {
    if (id === from) {
      return true;
    }
    if (fromInfo.known && fromInfo.kind === 'item') {
      return false;
    }
    const k = idx.knownOf(id);
    if (k.ambiguous) {
      if (k.owners.has(from)) {
        throw new Error(k.reason);
      }
      return false;
    }
    if (k.known) {
      return k.kind === 'item' && k.plugin === from;
    }
    const u = idx.unavailableOwner(id, [...all, from]);
    if (u.ambiguous) {
      if (u.candidates.includes(from)) {
        throw new Error(u.reason);
      }
      return false;
    }
    if (u.plugin === from) {
      if (hasStoredChild(id)) {
        throw new Error(`Ownership of ${id} is ambiguous: it matches both an item of ${from} and a plugin with its own items.`);
      }
      return true;
    }
    return false;
  };
  const carry = (own, inherited) => uniqSorted([
    ...own.map((id) => (belongs(id) ? move(id) : id)),
    ...inherited.filter((id) => belongs(id) && !project.enabled.includes(id) && !project.disabled.includes(id)).map(move),
  ]);
  return { enabled: carry(project.enabled, combined.enabled), disabled: carry(project.disabled, combined.excluded) };
}

function desiredRegistrations(catalog, eff, filteredPathFor, { lasting = eff } = {}) {
  const desired = new Map();
  for (const plugin of catalog.plugins) {
    const e = eff.get(plugin.name);
    if (!e || !e.active) {
      continue;
    }
    // a renamed plugin (same folder name as another repository's) is always registered from a copy under its new folder
    const saved = lasting.get(plugin.name);
    const fromSource = !plugin.managed && !plugin.folder && !plugin.neutral && e.full && !e.hooksDisabled && saved.full && !saved.hooksDisabled;
    desired.set(plugin.name, fromSource ? plugin.dir : filteredPathFor(plugin, [...e.included].sort(), e.hooksDisabled));
  }
  return desired;
}

// The ids of `next` as they were written in `raw` (one { enabled, excluded } or several). Stored names are followed through the
// recorded renames when they are read and never replaced: another project can be on a branch without the rename, and a rename
// that isn't committed can be discarded. An item of a renamed plugin gets the plugin's old name too.
function preserveAliases(catalog, raw, next) {
  const idx = catalogIndex(catalog);
  const written = new Set([raw].flat().flatMap((r) => [...(r?.enabled || []), ...(r?.excluded || [])]));
  const aliases = new Map();
  for (const id of written) {
    const resolved = typeof id === 'string' ? followRenames(catalog, id) : id;
    if (resolved !== id && !aliases.has(resolved)) {
      aliases.set(resolved, id);
    }
  }
  const spelled = (id) => {
    if (written.has(id) || aliases.has(id)) {
      return written.has(id) ? id : aliases.get(id);
    }
    const k = idx.knownOf(id);
    const plugin = k.known && k.kind === 'item' ? k.plugin : !k.ambiguous ? idx.unavailableOwner(id).plugin : null;
    const alias = plugin && !written.has(plugin) && aliases.has(plugin) ? aliases.get(plugin) + id.slice(plugin.length) : id;
    return followRenames(catalog, alias) === id ? alias : id;
  };
  const list = (ids) => uniqSorted((ids || []).map(spelled));
  return { ...next, enabled: list(next.enabled), excluded: list(next.excluded) };
}

module.exports = {
  effective,
  anyOf,
  findOwner,
  ownedBy,
  toggle,
  customize,
  combinedSelection,
  moveChoices,
  desiredRegistrations,
  preserveAliases,
};
