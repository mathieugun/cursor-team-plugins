'use strict';

// One atomic file makes the first import and a choice of preset visible together, even across extension hosts.
const fs = require('fs');
const { createHash, randomUUID } = require('crypto');
const configured = require('./configured');
const { writeFileAtomic } = require('./fsUtil');
const { withLockRetry } = require('./lock');
const { stringList } = require('./projectSettings');
const { followRenames, normalizeIds, repoOfId } = require('./repos');
const { customize, findOwner, toggle, preserveAliases } = require('./selection');

// On Windows and macOS a path typed in another case opens the same folder, and the URI keeps the case that was typed.
function projectKey({ workspaceFile, workspaceFolders }, platform = process.platform) {
  const spelled = (uri) => (platform === 'win32' || platform === 'darwin' ? String(uri).toLowerCase() : String(uri));
  const folder = workspaceFolders?.[0]?.uri;
  const identity = workspaceFile ? ['workspace', spelled(workspaceFile)] : folder ? ['folder', spelled(folder)] : ['empty'];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function initialSetup(legacy) {
  return {
    defaultId: 'default',
    presets: [{ id: 'default', name: 'Default', enabled: stringList(legacy.enabled), excluded: stringList(legacy.excluded) }],
    projects: {},
  };
}

// Before multiple repositories, settings named a plugin or item without its repository.
// Wait until that repository has a catalog, then qualify the plugin and its exclusions together.
function qualifyImportedIds(data, catalog) {
  const preset = data.presets.find((p) => p.id === 'default');
  if (!preset || ![...preset.enabled, ...preset.excluded].some((id) => !id.includes(':'))) {
    return false;
  }
  let changed = false;
  const qualify = (id) => {
    if (id.includes(':')) {
      return id;
    }
    const matches = catalog.plugins.filter((p) => p.repo !== 'drafts' &&
      (id === p.pluginName || id.startsWith(`${p.pluginName}/`)));
    if (matches.length !== 1) {
      return id;
    }
    changed = true;
    return `${matches[0].repo}:${id}`;
  };
  preset.enabled = preset.enabled.map(qualify);
  preset.excluded = preset.excluded.map(qualify);
  return changed;
}

function setupOf(data, key) {
  const project = data.projects[key] || { enabled: [], excluded: [] };
  const preset = data.presets.find((p) => p.id === (project.presetId || data.defaultId));
  if (!preset) {
    throw new Error('The selected personal preset is missing.');
  }
  return { preset, project };
}

// The setup of every project on this machine, with its key: those with a choice of their own, and one that only follows the
// default, whose key is ''. A project whose preset is missing runs nothing.
function allSetups(data) {
  const usable = Object.keys(data.projects).filter((key) =>
    data.presets.some((p) => p.id === (data.projects[key].presetId || data.defaultId)));
  return [{ key: '', ...setupOf({ ...data, projects: {} }, '') }, ...usable.map((key) => ({ key, ...setupOf(data, key) }))];
}

// A setup with its ids brought up to date with the catalog, the project's in the form that selection.customize takes.
function normalizedSetup(catalog, { preset, project }) {
  const { user, project: overrides } = configured.selectionOf({ catalog, user: preset, project });
  return { preset: { name: preset.name, ...user }, project: overrides };
}

// Saves what the project chose, as { enabled, disabled }, keeping the old spellings that other branches use.
function setProjectChoices(data, key, catalog, choices) {
  const { preset, project } = setupOf(data, key);
  const next = preserveAliases(catalog, [project, preset], { enabled: choices.enabled, excluded: choices.disabled });
  data.projects[key] = { ...project, ...next };
}

// Ticks in one project. ticks: { id, checked }. Every choice is made first, as one can be refused; then accept(the ids ticked
// on); then they are saved. So a tick that can't be made accepts nothing.
async function tickProject(data, key, catalog, ticks, accept) {
  let { preset, project } = normalizedSetup(catalog, setupOf(data, key));
  for (const { id, checked } of ticks) {
    project = customize(catalog, project, id, checked, preset);
  }
  await accept(ticks.filter((t) => t.checked).map((t) => t.id));
  setProjectChoices(data, key, catalog, project);
}

// Removes what the project chose for `id`, which then follows the preset again; without an id, every choice.
function resetProject(data, key, catalog, id) {
  const { project } = normalizedSetup(catalog, setupOf(data, key));
  const next = id ? customize(catalog, project, normalizeIds(catalog, [id])[0]) : { enabled: [], disabled: [] };
  setProjectChoices(data, key, catalog, next);
}

// Adds plugins and items to every personal preset. Each project follows one, so they come on everywhere but where a project
// excludes them.
function turnOnEverywhere(data, catalog, ids) {
  for (const preset of data.presets) {
    let next = { enabled: normalizeIds(catalog, preset.enabled), excluded: normalizeIds(catalog, preset.excluded) };
    for (const id of ids) {
      next = toggle(catalog, next, id, true, { promote: false });
    }
    Object.assign(preset, preserveAliases(catalog, preset, next));
  }
}

function choosePreset(data, key, id) {
  const { project } = setupOf(data, key);
  if (id) {
    project.presetId = id;
  } else {
    delete project.presetId;
  }
  data.projects[key] = project;
}

function savePreset(data, name, { enabled = [], excluded = [] }) {
  let preset = data.presets.find((p) => p.name === name);
  if (!preset) {
    preset = { id: randomUUID(), name };
    data.presets.push(preset);
  }
  Object.assign(preset, { enabled, excluded });
  return preset.id;
}

function readSetup(file) {
  return parseSetup(file, fs.readFileSync(file, 'utf8'));
}

// The setup that `text`, read from `file`, says.
function parseSetup(file, text) {
  const invalid = () => Object.assign(new Error(`Invalid personal setup in ${file}`), { code: 'EINVALIDSETUP' });
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid();
  }
  const valid = (row) => row && [row.enabled, row.excluded].every((ids) =>
    Array.isArray(ids) && ids.every((id) => typeof id === 'string'));
  if (!Array.isArray(data?.presets) || !data.presets.every(valid) || !data.presets.some((p) => p.id === data.defaultId) ||
      !data.projects || Array.isArray(data.projects) || typeof data.projects !== 'object' || !Object.values(data.projects).every(valid)) {
    throw invalid();
  }
  return data;
}

// The setup as it is, without the lock (the file is replaced in one step): a lock that a closed window left behind must not
// keep a window from starting. The first time, imports `legacy` under the lock.
async function loadSetup(file, legacy) {
  try {
    return readSetup(file);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw err;
    }
  }
  return updateSetup(file, () => {}, legacy);
}

// Mutate only a fresh read under the lock. Never reimport because a preset is empty or a read failed.
async function updateSetup(file, change, legacy) {
  const locked = await withLockRetry({ lockFile: `${file}.lock` }, async () => {
    let data;
    let before;
    try {
      data = readSetup(file);
      before = JSON.stringify(data);
    } catch (err) {
      if (err.code !== 'ENOENT' || !legacy) {
        throw err;
      }
      data = initialSetup(legacy());
    }
    await change(data);
    const after = JSON.stringify(data);
    if (after !== before) {
      writeFileAtomic(file, after);
    }
    return data;
  });
  if (locked.kind !== 'done') {
    throw Object.assign(new Error('Another window is updating your personal setup. Try again.'), { code: 'busy' });
  }
  return locked.value;
}

const withoutRepo = (x) => (typeof x === 'string' ? x.slice(x.indexOf(':') + 1) : null);

// Records any rename entry already targeting `id` or `plugin` at untick time so Undo only refuses
// when a rename record appears or changes afterwards (name reuse), never for a pre-existing record.
function undoRenameSnapshot(catalog, id, plugin) {
  const renamed = catalog.renamed || new Map();
  return {
    renamedId: withoutRepo(renamed.get(id)),
    renamedPlugin: plugin ? withoutRepo(renamed.get(plugin)) : null,
  };
}

// Resolves an untick Undo target against the current catalog (following recorded renames).
// Returns `{ id, label }` when the same item still exists in the same repository with the same kind,
// or null when the item disappeared or an unrelated item now sits at the old id.
function resolveUndoTarget(catalog, undo) {
  if (!undo?.id || !undo.repoKey || !undo.kind) {
    return null;
  }
  const renamed = catalog.renamed || new Map();
  const formerNames = catalog.formerNames || new Map();
  const mapRepo = (x) => {
    const repo = repoOfId(x);
    return formerNames.has(repo) ? formerNames.get(repo) + x.slice(repo.length) : x;
  };
  const mappedId = mapRepo(undo.id);
  const mappedPlugin = undo.plugin ? mapRepo(undo.plugin) : '';
  const resolved = followRenames(catalog, undo.id);
  const curRenamedId = withoutRepo(renamed.get(mappedId));
  const curRenamedPlugin = mappedPlugin ? withoutRepo(renamed.get(mappedPlugin)) : null;
  const idRenamedSince = curRenamedId !== null && curRenamedId !== (undo.renamedId ?? null);
  const pluginRenamedSince = curRenamedPlugin !== null && curRenamedPlugin !== (undo.renamedPlugin ?? null);
  if (resolved === mappedId && (idRenamedSince || pluginRenamedSince)) {
    return null;
  }
  const owner = findOwner(catalog, resolved);
  if (!owner || owner.child !== resolved || owner.plugin.repoKey !== undo.repoKey) {
    return null;
  }
  const item = owner.plugin.children.find((c) => c.id === resolved);
  if (!item || item.kind !== undo.kind) {
    return null;
  }
  return { id: resolved, label: item.kind === 'hooks' ? owner.plugin.displayName : item.name };
}

// What an untick of `id` in Active items needs to be undone, read before the change; null when `id` is not an item of the
// catalog. The caller adds `after`: JSON.stringify(setupOf(data, key)) once the change is made.
function captureUndo(data, key, catalog, id) {
  const owner = findOwner(catalog, id);
  if (owner?.child !== id) {
    return null;
  }
  const { plugin } = owner;
  const kind = plugin.children.find((c) => c.id === id).kind;
  if (!plugin.name || !plugin.repoKey || !kind) {
    return null;
  }
  const hadBefore = Object.hasOwn(data.projects, key);
  return {
    projectKey: key, id, plugin: plugin.name, repoKey: plugin.repoKey, kind,
    ...undoRenameSnapshot(catalog, id, plugin.name),
    hadBefore,
    rawBefore: hadBefore ? structuredClone(data.projects[key]) : undefined,
  };
}

// The Undo to offer, with `currentId` and `label` of its item as they are now, or null: it is gone with the next change of the
// project's setup, and when its item is gone or replaced. setup: what setupOf gives now.
function offeredUndo(undo, { key, setup, catalog }) {
  if (!undo || undo.projectKey !== key || undo.after !== JSON.stringify(setup)) {
    return null;
  }
  const target = resolveUndoTarget(catalog, undo);
  return target ? { ...undo, currentId: target.id, label: target.label } : null;
}

// Restores the exact raw project entry captured before an Active-items untick, only if nothing in the
// project's setup changed since. Preserves the pre-rename spelling for other branches.
function restoreUndoProject(data, key, undo) {
  if (!undo) {
    return false;
  }
  const now = setupOf(data, key);
  if (JSON.stringify(now) !== undo.after) {
    return false;
  }
  if (undo.hadBefore) {
    data.projects[key] = structuredClone(undo.rawBefore);
  } else {
    delete data.projects[key];
  }
  return true;
}

module.exports = {
  projectKey, initialSetup, qualifyImportedIds, setupOf, allSetups, normalizedSetup, setProjectChoices, tickProject, resetProject, turnOnEverywhere,
  choosePreset, savePreset, undoRenameSnapshot, captureUndo, offeredUndo, resolveUndoTarget, restoreUndoProject, readSetup, parseSetup, loadSetup,
  updateSetup,
};
