'use strict';

// Pure XDG path resolution for the OpenCode team-plugins plugin (never touches disk).

const crypto = require('crypto');
const os = require('os');
const path = require('path');

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function configFile({ env = process.env, home = os.homedir(), platform: _platform = process.platform } = {}) {
  const override = trimmed(env.OPENCODE_TEAM_PLUGINS_CONFIG);
  if (override) {
    return path.resolve(override);
  }
  const xdgConfig = trimmed(env.XDG_CONFIG_HOME) || path.join(home, '.config');
  return path.join(xdgConfig, 'opencode', 'team-plugins.json');
}

function dataDir({ env = process.env, home = os.homedir(), platform: _platform = process.platform } = {}) {
  const override = trimmed(env.OPENCODE_TEAM_PLUGINS_DATA);
  if (override) {
    return path.resolve(override);
  }
  const xdgData = trimmed(env.XDG_DATA_HOME) || path.join(home, '.local', 'share');
  return path.join(xdgData, 'opencode', 'team-plugins');
}

function storagePaths(root) {
  const base = path.resolve(root);
  return {
    root: base,
    setupFile: path.join(base, 'setup.json'),
    reposDir: path.join(base, 'repos'),
    snapshotsDir: path.join(base, 'snapshots'),
    resolvedFile: path.join(base, 'resolved.json'),
    resolvedLockFile: path.join(base, 'locks', 'resolved.json.lock'),
    loadErrorsFile: path.join(base, 'load-errors.log'),
    publishLockFile: path.join(base, 'locks', 'publish.lock'),
    locksDir: path.join(base, 'locks'),
    stateDir: path.join(base, 'state'),
    acceptedDir: path.join(base, 'accepted'),
    seenDir: path.join(base, 'seen'),
    codeCacheDir: path.join(base, 'code-cache'),
    incomingDir: path.join(base, 'incoming'),
    repoNamesFile: path.join(base, 'repo-names.json'),
    userFoldersFile: path.join(base, 'user-folders.json'),
  };
}

// The key of a project in setup.json and in resolved.json. folder: the one OpenCode names as the project's, which is the real
// one, in its own case.
function projectKey(folder) {
  return crypto.createHash('sha256').update(String(folder)).digest('hex');
}

module.exports = {
  projectKey,
  configFile,
  dataDir,
  storagePaths,
};
