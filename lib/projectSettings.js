'use strict';

// The scopes that hold the project's settings (each workspace folder's .vscode/settings.json and the workspace file),
// with what they read and the order they are walked in. Pure: it takes the configuration objects of the host
// (`inspect(key)` returns { workspaceValue, workspaceFolderValue, ... }) and never requires `vscode`.

function stringList(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

// The scopes that hold project settings, in write order: each folder (except `except`, compared by uri.toString()),
// then the workspace when `withWorkspace`.
// -> [{ config, valueKey: 'workspaceFolderValue' | 'workspaceValue', target, folder (null for the workspace) }]
// `config` is asked for (configOf(folder), workspaceConfigOf()) each time it is read, not when the list is made: a
// configuration is a snapshot, and a walk that writes one scope then reads the next must see the earlier writes (in a
// single-folder workspace the folder and workspace scopes are one file).
function projectScopes({ folders = [], configOf, workspaceConfigOf, targets, except = null, withWorkspace = true }) {
  const scope = (folder, valueKey, target, getConfig) => ({
    get config() {
      return getConfig();
    },
    valueKey,
    target,
    folder,
  });
  const scopes = [];
  for (const folder of folders) {
    if (except && folder.uri.toString() === except.uri.toString()) {
      continue;
    }
    scopes.push(scope(folder, 'workspaceFolderValue', targets.folder, () => configOf(folder)));
  }
  if (withWorkspace) {
    scopes.push(scope(null, 'workspaceValue', targets.workspace, workspaceConfigOf));
  }
  return scopes;
}

// The values of `key` in `scopes`, the workspace scope first, then the folders in order:
// parse(scope.config.inspect(key)?.[scope.valueKey]) concatenated.
function projectValues(scopes, key, parse = stringList) {
  const ordered = [...scopes.filter((s) => s.folder === null), ...scopes.filter((s) => s.folder !== null)];
  const all = [];
  for (const scope of ordered) {
    all.push(...parse(scope.config.inspect(key)?.[scope.valueKey]));
  }
  return all;
}

// One scope's project selection: { enabled, legacy, disabled, hasEnabled, hasLegacy, hasDisabled }. `normalize` is
// applied to each list of ids (the host's id normalisation).
function readProjectScope(config, valueKey, normalize = (ids) => ids) {
  const rawEnabled = config.inspect('projectEnabled')?.[valueKey];
  const rawLegacy = config.inspect('projectPlugins')?.[valueKey];
  const rawDisabled = config.inspect('projectDisabled')?.[valueKey];
  return {
    enabled: normalize(stringList(rawEnabled)),
    legacy: normalize(stringList(rawLegacy)),
    disabled: normalize(stringList(rawDisabled)),
    hasEnabled: Array.isArray(rawEnabled),
    hasLegacy: Array.isArray(rawLegacy),
    hasDisabled: Array.isArray(rawDisabled),
  };
}

module.exports = { stringList, projectScopes, projectValues, readProjectScope };
