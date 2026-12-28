'use strict';

// One atomic file makes the first import and a choice of preset visible together, even across extension hosts.
const fs = require('fs');
const { createHash, randomUUID } = require('crypto');
const { writeFileAtomic } = require('./fsUtil');
const { withLockRetry } = require('./lock');
const { stringList } = require('./projectSettings');
const { normalizeIds } = require('./repos');
const { toggle, preserveAliases } = require('./selection');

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

function setupOf(data, key) {
  const project = data.projects[key] || { enabled: [], excluded: [] };
  const preset = data.presets.find((p) => p.id === (project.presetId || data.defaultId));
  if (!preset) {
    throw new Error('The selected personal preset is missing.');
  }
  return { preset, project };
}

// The setup of every project on this machine: those with a choice of their own, and one that only follows the default. A
// project whose preset is missing runs nothing.
function allSetups(data) {
  const usable = Object.keys(data.projects).filter((key) =>
    data.presets.some((p) => p.id === (data.projects[key].presetId || data.defaultId)));
  return [setupOf({ ...data, projects: {} }, ''), ...usable.map((key) => setupOf(data, key))];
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
  const text = fs.readFileSync(file, 'utf8');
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
    throw new Error('Another window is updating your personal setup. Try again.');
  }
  return locked.value;
}

module.exports = {
  projectKey, setupOf, allSetups, turnOnEverywhere, choosePreset, savePreset, readSetup, loadSetup, updateSetup,
};
