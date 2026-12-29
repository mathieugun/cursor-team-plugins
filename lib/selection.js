'use strict';

const { followRenames } = require('./repos');

function uniqSorted(list) {
  return [...new Set(list)].sort();
}

function childIds(plugin) {
  return plugin.children.map((c) => c.id);
}

// A project decision on an item wins over its plugin, then the personal preset supplies
// the rest. OpenCode uses the same calculation with only the user selection.
function effective(catalog, user, project) {
  const enabled = new Set(user.enabled);
  const excluded = new Set(user.excluded);
  const plus = new Set(project?.enabled);
  const minus = new Set(project?.disabled);
  const choice = (id) => minus.has(id) ? false : plus.has(id) ? true : undefined;
  const result = new Map();
  for (const { name, children } of catalog.plugins) {
    const whole = choice(name);
    const inherited = (id) => enabled.has(name) ? !excluded.has(id) : enabled.has(id);
    const included = new Set();
    for (const { id } of children) {
      if (choice(id) ?? whole ?? inherited(id)) {
        included.add(id);
      }
    }
    const active = children.length ? included.size > 0 : whole ?? enabled.has(name);
    // An explicit exclusion also suppresses a temporarily missing or invalid hook configuration.
    const hooks = `${name}/hooks`;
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
// items too (OpenCode).
function toggle(catalog, user, id, checked, { promote = true } = {}) {
  const enabled = new Set(user.enabled || []);
  const excluded = new Set(user.excluded || []);
  const owner = findOwner(catalog, id);
  if (owner) {
    const { plugin, child } = owner;
    const P = plugin.name;
    const ids = childIds(plugin);
    if (child === null) {
      for (const i of [...ids, `${P}/hooks`]) {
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
// whole-plugin tick replaces child choices (including unavailable children). Reset removes one row.
function customize(project, id, checked) {
  const remove = (other) => other === id || (checked !== undefined && !id.includes('/') && other.startsWith(`${id}/`));
  const enabled = project.enabled.filter((x) => !remove(x));
  const disabled = project.disabled.filter((x) => !remove(x));
  if (checked !== undefined) {
    (checked ? enabled : disabled).push(id);
  }
  return { enabled: uniqSorted(enabled), disabled: uniqSorted(disabled) };
}

// A reusable selection keeps the distinction between a plugin (including future children)
// and a collection of individual items. Keep unavailable ids, too.
function combinedSelection(user, project) {
  const pluginOf = (id) => id.split('/')[0];
  const whole = new Set([...project.enabled, ...project.disabled].filter((id) => !id.includes('/')));
  const keep = (id) => !whole.has(pluginOf(id));
  const enabled = new Set((user.enabled || []).filter(keep));
  const excluded = new Set((user.excluded || []).filter(keep));
  for (const id of project.enabled.filter((x) => whole.has(x))) {
    enabled.add(id);
  }
  for (const id of project.enabled.filter((x) => x.includes('/'))) {
    excluded.delete(id);
    if (!enabled.has(pluginOf(id))) {
      enabled.add(id);
    }
  }
  for (const id of project.disabled.filter((x) => x.includes('/'))) {
    enabled.delete(id);
    if (enabled.has(pluginOf(id)) || id.endsWith('/hooks')) {
      excluded.add(id);
    }
  }
  return { enabled: uniqSorted(enabled), excluded: uniqSorted(excluded) };
}

function moveChoices(user, project, from, to) {
  const belongs = (id) => id === from || id.startsWith(`${from}/`);
  const move = (id) => to + id.slice(from.length);
  const carry = (own, inherited) => uniqSorted([
    ...own.map((id) => belongs(id) ? move(id) : id),
    ...inherited.filter((id) => belongs(id) && !project.enabled.includes(id) && !project.disabled.includes(id)).map(move),
  ]);
  const combined = combinedSelection(user, project);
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
    const fromSource = !plugin.managed && !plugin.folder && e.full && !e.hooksDisabled && saved.full && !saved.hooksDisabled;
    desired.set(plugin.name, fromSource ? plugin.dir : filteredPathFor(plugin, [...e.included].sort(), e.hooksDisabled));
  }
  return desired;
}

// The ids of `next` as they were written in `raw` (one { enabled, excluded } or several). Stored names are followed through the
// recorded renames when they are read and never replaced: another project can be on a branch without the rename, and a rename
// that isn't committed can be discarded. An item of a renamed plugin gets the plugin's old name too.
function preserveAliases(catalog, raw, next) {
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
    const plugin = id.split('/')[0];
    const alias = !written.has(plugin) && aliases.has(plugin) ? aliases.get(plugin) + id.slice(plugin.length) : id;
    return followRenames(catalog, alias) === id ? alias : id;
  };
  const list = (ids) => uniqSorted((ids || []).map(spelled));
  return { ...next, enabled: list(next.enabled), excluded: list(next.excluded) };
}

module.exports = {
  effective,
  anyOf,
  findOwner,
  toggle,
  customize,
  combinedSelection,
  moveChoices,
  desiredRegistrations,
  preserveAliases,
};
