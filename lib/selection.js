'use strict';

const { withProjectRepo, withoutProjectRepo, followRenames } = require('./repos');

function uniqSorted(list) {
  return [...new Set(list)].sort();
}

function childIds(plugin) {
  return plugin.children.map((c) => c.id);
}

function effective(catalog, user, project) {
  const uEnabled = new Set(user.enabled || []);
  const uExcluded = new Set(user.excluded || []);
  const proj = project || {};
  const pEnabled = new Set(proj.enabled || []);
  const pDisabled = new Set(proj.disabled || []);
  const itemProjectState = (name, id) => {
    if (pDisabled.has(id)) {
      return 'disabled';
    }
    if (pEnabled.has(id)) {
      return 'enabled';
    }
    if (pDisabled.has(name)) {
      return 'disabled';
    }
    if (pEnabled.has(name)) {
      return 'enabled';
    }
    return null;
  };
  const result = new Map();
  for (const plugin of catalog.plugins) {
    const ids = childIds(plugin);
    const name = plugin.name;
    const hooks = `${name}/hooks`;
    const hooksState = itemProjectState(name, hooks);
    // An existing exclusion still applies while the hook configuration is temporarily missing or invalid.
    const hooksDisabled =
      hooksState === 'disabled'
        ? true
        : hooksState === 'enabled'
          ? false
          : uExcluded.has(hooks) && (uEnabled.has(name) || !uEnabled.has(hooks));
    const projectDisabled = pDisabled.has(name);
    const projectPlugin = !projectDisabled && pEnabled.has(name);
    if (ids.length === 0) {
      const active = projectDisabled ? false : projectPlugin ? true : uEnabled.has(name);
      result.set(name, {
        active,
        full: active,
        included: new Set(),
        fromProject: projectPlugin ? new Set([name]) : new Set(),
        disabledByProject: projectDisabled ? new Set([name]) : new Set(),
        projectPlugin,
        projectDisabled,
        hooksDisabled,
      });
      continue;
    }
    const included = new Set();
    const fromProject = new Set();
    const disabledByProject = new Set();
    for (const i of ids) {
      const st = itemProjectState(name, i);
      if (st === 'disabled') {
        disabledByProject.add(i);
      } else if (st === 'enabled') {
        fromProject.add(i);
        included.add(i);
      } else if (uEnabled.has(name) ? !uExcluded.has(i) : uEnabled.has(i)) {
        included.add(i);
      }
    }
    const active = included.size > 0;
    result.set(name, {
      active,
      full: active && included.size === ids.length,
      included,
      fromProject,
      disabledByProject,
      projectPlugin,
      projectDisabled,
      hooksDisabled,
    });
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

function removeFromProject(catalog, list, id) {
  const set = new Set(list || []);
  const owner = findOwner(catalog, id);
  if (!owner) {
    set.delete(id);
    return uniqSorted(set);
  }
  const { plugin, child } = owner;
  const ids = childIds(plugin);
  if (child === null) {
    set.delete(plugin.name);
    for (const i of [...ids, `${plugin.name}/hooks`]) {
      set.delete(i);
    }
  } else if (set.has(plugin.name)) {
    set.delete(plugin.name);
    for (const i of ids) {
      if (i !== child) {
        set.add(i);
      }
    }
  } else {
    set.delete(child);
  }
  return uniqSorted(set);
}

// Removes a conflicting disable override for id without expanding a whole-plugin disable when id is a single child.
function clearDisabledOverride(catalog, list, id) {
  const set = new Set(list || []);
  const owner = findOwner(catalog, id);
  if (!owner) {
    set.delete(id);
    return uniqSorted(set);
  }
  const { plugin, child } = owner;
  if (child === null) {
    set.delete(plugin.name);
    for (const i of [...childIds(plugin), `${plugin.name}/hooks`]) {
      set.delete(i);
    }
  } else {
    set.delete(child);
  }
  return uniqSorted(set);
}

// Removes a conflicting enable override for id without expanding a whole-plugin enable when id is a single child.
function clearEnabledOverride(catalog, state, id) {
  return withSets(state, (enabled, legacy) => {
    const owner = findOwner(catalog, id);
    if (!owner) {
      enabled.delete(id);
      legacy.delete(id);
      return;
    }
    const { plugin, child } = owner;
    if (child === null) {
      enabled.delete(plugin.name);
      legacy.delete(plugin.name);
      for (const i of [...childIds(plugin), `${plugin.name}/hooks`]) {
        enabled.delete(i);
        legacy.delete(i);
      }
    } else {
      enabled.delete(child);
      legacy.delete(child);
    }
  });
}

function isDisabledByProject(catalog, eff, id) {
  const owner = findOwner(catalog, id);
  if (!owner) {
    return false;
  }
  const e = eff.get(owner.plugin.name);
  if (!e) {
    return false;
  }
  if (owner.child === null) {
    return !e.full && e.disabledByProject.size > 0;
  }
  return !e.included.has(owner.child) && e.disabledByProject.has(owner.child);
}

function withSets(state, fn) {
  const enabled = new Set(state.enabled || []);
  const legacy = new Set(state.legacy || []);
  const disabled = new Set(state.disabled || []);
  fn(enabled, legacy, disabled);
  return { enabled: uniqSorted(enabled), legacy: uniqSorted(legacy), disabled: uniqSorted(disabled) };
}

function enableInProject(catalog, state, id) {
  return withSets(state, (enabled, legacy, disabled) => {
    const owner = findOwner(catalog, id);
    if (!owner) {
      enabled.add(id);
      disabled.delete(id);
      legacy.delete(id);
      return;
    }
    const { plugin, child } = owner;
    const P = plugin.name;
    const ids = childIds(plugin);
    const allChildren = [...ids, `${P}/hooks`];
    if (child === null) {
      enabled.add(P);
      disabled.delete(P);
      legacy.delete(P);
      for (const i of allChildren) {
        disabled.delete(i);
        legacy.delete(i);
        enabled.delete(i);
      }
    } else {
      disabled.delete(child);
      legacy.delete(child);
      if (!enabled.has(P) && !legacy.has(P)) {
        enabled.add(child);
      }
      if (ids.length > 0 && ids.every((i) => enabled.has(i) || legacy.has(i))) {
        for (const i of allChildren) {
          enabled.delete(i);
          legacy.delete(i);
          disabled.delete(i);
        }
        disabled.delete(P);
        legacy.delete(P);
        enabled.add(P);
      }
    }
  });
}

function disableInProject(catalog, state, id) {
  return withSets(state, (enabled, legacy, disabled) => {
    const owner = findOwner(catalog, id);
    if (!owner) {
      disabled.add(id);
      enabled.delete(id);
      legacy.delete(id);
      return;
    }
    const { plugin, child } = owner;
    const P = plugin.name;
    const ids = childIds(plugin);
    const allChildren = [...ids, `${P}/hooks`];
    if (child === null) {
      disabled.add(P);
      enabled.delete(P);
      legacy.delete(P);
      for (const i of allChildren) {
        enabled.delete(i);
        legacy.delete(i);
        disabled.delete(i);
      }
    } else {
      enabled.delete(child);
      legacy.delete(child);
      if (!disabled.has(P)) {
        disabled.add(child);
      }
      if (ids.length > 0 && ids.every((i) => disabled.has(i))) {
        for (const i of allChildren) {
          disabled.delete(i);
          enabled.delete(i);
          legacy.delete(i);
        }
        enabled.delete(P);
        legacy.delete(P);
        disabled.add(P);
      }
    }
  });
}

function removeEnabledSets(enabled, legacy, owner, id) {
  if (!owner) {
    enabled.delete(id);
    legacy.delete(id);
    return;
  }
  const { plugin, child } = owner;
  const P = plugin.name;
  const ids = childIds(plugin);
  const allChildren = [...ids, `${P}/hooks`];
  if (child === null) {
    enabled.delete(P);
    legacy.delete(P);
    for (const i of allChildren) {
      enabled.delete(i);
      legacy.delete(i);
    }
  } else {
    if (legacy.has(P)) {
      legacy.delete(P);
      for (const i of ids) {
        if (i !== child) {
          enabled.add(i);
        }
      }
    } else {
      legacy.delete(child);
    }
    if (enabled.has(P)) {
      enabled.delete(P);
      for (const i of ids) {
        if (i !== child) {
          enabled.add(i);
        }
      }
    } else {
      enabled.delete(child);
    }
  }
}

function resetProjectOverride(catalog, state, id) {
  return withSets(state, (enabled, legacy, disabled) => {
    const owner = findOwner(catalog, id);
    removeEnabledSets(enabled, legacy, owner, id);
    if (!owner) {
      disabled.delete(id);
      return;
    }
    const { plugin, child } = owner;
    const P = plugin.name;
    const ids = childIds(plugin);
    if (child === null) {
      disabled.delete(P);
      for (const i of [...ids, `${P}/hooks`]) {
        disabled.delete(i);
      }
    } else if (disabled.has(P)) {
      disabled.delete(P);
      for (const i of ids) {
        if (i !== child) {
          disabled.add(i);
        }
      }
    } else {
      disabled.delete(child);
    }
  });
}

function removeProjectEnabled(catalog, state, id) {
  return withSets(state, (enabled, legacy) => {
    const owner = findOwner(catalog, id);
    removeEnabledSets(enabled, legacy, owner, id);
  });
}

function projectScopeUpdates(
  before,
  after,
  { repoName = '', addRepo = false, repoEntry = null, prevRepos = undefined, hasRepos = false } = {},
) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const updates = [];
  const enabledChanged = !same(before.enabled, after.enabled);
  const legacyChanged = Boolean(before.hasLegacy) && !same(before.legacy, after.legacy);
  const disabledChanged = !same(before.disabled, after.disabled);
  if (enabledChanged) {
    updates.push({ key: 'projectEnabled', value: after.enabled.length > 0 ? after.enabled : undefined });
  }
  if (legacyChanged) {
    updates.push({ key: 'projectPlugins', value: after.legacy.length > 0 ? after.legacy : undefined });
  }
  if (disabledChanged) {
    updates.push({ key: 'projectDisabled', value: after.disabled.length > 0 ? after.disabled : undefined });
  }
  if (addRepo && repoEntry) {
    const nextRepos = withProjectRepo(prevRepos, repoEntry);
    if (!same(nextRepos, prevRepos || [])) {
      updates.push({ key: 'projectRepositories', value: nextRepos });
    }
  } else if (!addRepo && (enabledChanged || legacyChanged) && hasRepos) {
    const nextRepos = withoutProjectRepo(prevRepos, repoName, [...after.enabled, ...after.legacy]);
    if (!same(prevRepos, nextRepos)) {
      updates.push({ key: 'projectRepositories', value: nextRepos.length > 0 ? nextRepos : undefined });
    }
  }
  return updates;
}

function withCopyOverrides(plugin, project = {}) {
  const owned = (ids) => uniqSorted((ids || []).filter((id) => id === plugin.name || id.startsWith(`${plugin.name}/`)));
  return { ...plugin, copyOverrides: { enabled: owned(project.enabled), disabled: owned(project.disabled) } };
}

function desiredRegistrations(catalog, eff, filteredPathFor, project) {
  const desired = new Map();
  for (const plugin of catalog.plugins) {
    const e = eff.get(plugin.name);
    if (!e || !e.active) {
      continue;
    }
    // a renamed plugin (same folder name as another repository's) is always registered from a copy under its new folder
    const fromSource = !plugin.managed && e.full && !plugin.folder && !e.hooksDisabled;
    const selected = plugin.managed ? withCopyOverrides(plugin, project) : plugin;
    desired.set(plugin.name, fromSource ? plugin.dir : filteredPathFor(selected, [...e.included].sort(), e.hooksDisabled));
  }
  return desired;
}

function preserveBranchAliases(catalog, rawUser, nextUser) {
  const skipRepos = catalog && catalog.projectBranchRepos;
  if (!skipRepos || skipRepos.size === 0) {
    return nextUser;
  }
  const formerNames = (catalog && catalog.formerNames) || new Map();
  const out = { ...nextUser };
  for (const key of ['enabled', 'excluded']) {
    const rawList = (rawUser && rawUser[key]) || [];
    const rawSet = new Set(rawList);
    const aliasToRaw = new Map();
    for (const rawId of rawList) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const colon = rawId.indexOf(':');
      const repo = colon < 0 ? '' : rawId.slice(0, colon);
      if (skipRepos.has(repo) || skipRepos.has(formerNames.get(repo))) {
        const resolved = followRenames(catalog, rawId);
        if (resolved !== rawId && !aliasToRaw.has(resolved)) {
          aliasToRaw.set(resolved, rawId);
        }
      }
    }
    const list = (nextUser && nextUser[key]) || [];
    out[key] = uniqSorted(list.map((id) => (!rawSet.has(id) && aliasToRaw.has(id) ? aliasToRaw.get(id) : id)));
  }
  return out;
}

module.exports = {
  effective,
  toggle,
  removeFromProject,
  clearDisabledOverride,
  clearEnabledOverride,
  isDisabledByProject,
  enableInProject,
  disableInProject,
  resetProjectOverride,
  removeProjectEnabled,
  projectScopeUpdates,
  desiredRegistrations,
  withCopyOverrides,
  preserveBranchAliases,
};
