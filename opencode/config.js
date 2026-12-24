'use strict';

// team-plugins.json, read and written under an interprocess lock, and the rule that keeps the user's folders out of the plugin's
// storage. Everything goes through `openConfig`, so that nothing reads the file without that rule.

const fs = require('fs');
const path = require('path');
const { caseInsensitive, writeFileAtomic } = require('../lib/fsUtil');
const { withLockRetry, withLockSync } = require('../lib/lock');
const repos = require('../lib/repos');

const DEFAULT_INTERVAL_MINUTES = 60;

class ConfigInvalidError extends Error {
  constructor(message, file = '') {
    super(message);
    this.name = 'ConfigInvalidError';
    this.code = 'config_invalid';
    this.file = file;
  }
}

function defaultConfig() {
  return {
    repositories: [],
    localRepositories: [],
    updateIntervalMinutes: DEFAULT_INTERVAL_MINUTES,
    enabled: [],
    excluded: [],
  };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function stringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value.filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean))];
}

function rawRepositories(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const out = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const url = item.trim();
      if (url) {
        out.push(url);
      }
    } else if (isPlainObject(item) && typeof item.url === 'string') {
      const url = item.url.trim();
      if (!url) {
        continue;
      }
      const branch = typeof item.branch === 'string' ? item.branch.trim() : '';
      out.push(branch ? { ...item, url, branch } : { ...item, url });
    }
  }
  return out;
}

function normalizeConfig(obj) {
  const rawRepos = rawRepositories(obj.repositories);
  const intervalRaw = obj.updateIntervalMinutes;
  const updateIntervalMinutes =
    typeof intervalRaw === 'number' && Number.isFinite(intervalRaw) && intervalRaw >= 0
      ? intervalRaw
      : DEFAULT_INTERVAL_MINUTES;
  return {
    ...obj,
    repositories: rawRepos,
    localRepositories: stringArray(obj.localRepositories),
    updateIntervalMinutes,
    enabled: stringArray(obj.enabled),
    excluded: stringArray(obj.excluded),
  };
}

const JSON_TOKEN =
  /[ \t\r\n]*(?:([{}[\],:])|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null))/y;

// Where invalid JSON stops being valid, as `line L, column C`. The text of JSON.parse's error isn't used: it can quote the
// file, and the URL of a repository may hold a password.
function jsonErrorPlace(text) {
  const open = []; // the `{` and `[` still open
  let expect = 'value'; // or `first value`, `first key` (its closing bracket fits too), `key`, `:`, `next`
  let at = 0;
  for (;;) {
    JSON_TOKEN.lastIndex = at;
    const match = JSON_TOKEN.exec(text);
    if (!match) {
      break;
    }
    const [, mark, string] = match;
    const inside = open.at(-1);
    if (expect.endsWith('value') && (mark === '{' || mark === '[')) {
      open.push(mark);
      expect = mark === '{' ? 'first key' : 'first value';
    } else if (expect.endsWith('value') && !mark) {
      expect = 'next';
    } else if (expect.endsWith('key') && string) {
      expect = ':';
    } else if (expect === ':' && mark === ':') {
      expect = 'value';
    } else if (expect === 'next' && inside && mark === ',') {
      expect = inside === '{' ? 'key' : 'value';
    } else if ((expect === 'next' || expect.startsWith('first')) && inside && mark === (inside === '{' ? '}' : ']')) {
      open.pop();
      expect = 'next';
    } else {
      break;
    }
    at = JSON_TOKEN.lastIndex;
  }
  while (at < text.length && ' \t\r\n'.includes(text[at])) {
    at++;
  }
  const lines = text.slice(0, at).split('\n');
  return `line ${lines.length}, column ${lines.at(-1).length + 1}${at === text.length ? ' (the end of the file)' : ''}`;
}

// The file alone, without the rule of `openConfig`.
function readConfig(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { ok: true, missing: true, file, config: defaultConfig(), parsedRepositories: [], raw: null, error: null };
    }
    return { ok: false, missing: false, file, config: null, parsedRepositories: [], raw: null, error: err.message };
  }
  const text = stripBom(raw);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const error = `Invalid JSON at ${jsonErrorPlace(text)}`;
    return { ok: false, missing: false, file, config: null, parsedRepositories: [], raw: null, error };
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      missing: false,
      file,
      config: null,
      parsedRepositories: [],
      raw: null,
      error: 'Configuration root must be a JSON object',
    };
  }
  const config = normalizeConfig(parsed);
  return {
    ok: true,
    missing: false,
    file,
    config,
    parsedRepositories: repos.parseRepositories(config.repositories),
    raw,
    error: null,
  };
}

async function updateConfig(file, mutateFn, read = () => readConfig(file)) {
  const lockFile = `${file}.lock`;
  const locked = await withLockRetry({ lockFile, attempts: 100, delayMs: 50 }, async () => {
    const res = read();
    if (!res.ok) {
      throw new ConfigInvalidError(`Invalid configuration in ${file}: ${res.error}`, file);
    }
    const next = await mutateFn(res.config, res);
    if (next !== undefined) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
      return next;
    }
    return res.config;
  });
  if (locked.kind !== 'done') {
    const err = new Error('Configuration file is busy in another process');
    err.code = 'busy';
    throw err;
  }
  return locked.value;
}

// The real path, also of something that isn't there: its nearest folder that is, and the rest as written.
function realPath(target) {
  const rest = [];
  for (let dir = path.resolve(target); ; dir = path.dirname(dir)) {
    try {
      return path.join(fs.realpathSync.native(dir), ...rest);
    } catch {
      if (path.dirname(dir) === dir) {
        return path.resolve(target);
      }
      rest.unshift(path.basename(dir));
    }
  }
}

// Where a folder is in the plugin's storage, as a path relative to it with '/' ('' for the storage itself), its own path
// taken as written or real; null when it is elsewhere. The storage folder itself may be a link.
function placeInStorage(folder, root) {
  const fold = caseInsensitive(root) ? (p) => p.toLowerCase() : (p) => p;
  for (const [target, base] of [[path.resolve(folder), path.resolve(root)], [realPath(folder), realPath(root)]]) {
    const above = base.endsWith(path.sep) ? base : base + path.sep;
    if (fold(target) === fold(base)) {
      return '';
    }
    if (fold(target).startsWith(fold(above))) {
      return target.slice(above.length).split(path.sep).join('/');
    }
  }
  return null;
}

function isThere(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (err) {
    return err.code !== 'ENOENT' && err.code !== 'ENOTDIR';
  }
}

// team-plugins.json (`file`) with one more rule: it is invalid while a local clone is inside the plugin's storage (`paths`),
// where git and the cleanups work. An invalid file stops every sync, publication, pause and cleanup, and what was
// published stays active. Taking the line out isn't enough, as the next cleanup would delete the folder: it is noted in
// user-folders.json first, and the file stays invalid until the folder is moved or deleted.
function openConfig({ file, paths }) {
  const ownFolders = Object.values(paths).map((p) => placeInStorage(p, paths.root));
  // as the storage folder compares names
  const folded = (name) => (caseInsensitive(paths.root) ? name.toLowerCase() : name);

  function readFolders() {
    let text;
    try {
      text = fs.readFileSync(paths.userFoldersFile, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        return [];
      }
      throw new Error(`${paths.userFoldersFile} can't be read (${err.code})`);
    }
    try {
      const { folders } = JSON.parse(text);
      if (Array.isArray(folders) && folders.every((f) => typeof f === 'string')) {
        return folders;
      }
    } catch {
      // damaged
    }
    throw new Error(`${paths.userFoldersFile} is damaged. It lists your own folders inside this plugin's storage: move those elsewhere, then delete it`);
  }

  const present = (folders) => folders.filter((f) => isThere(path.join(paths.root, f)));

  // Another process may write the file at the same time. Throws when `added` can't be noted; an old entry can wait.
  function noteFolders(added) {
    for (let attempt = 1; attempt <= 25; attempt++) {
      const { kind } = withLockSync(`${paths.userFoldersFile}.lock`, () => {
        const folders = [...new Map([...present(readFolders()), ...added].map((f) => [folded(f), f])).values()].sort();
        writeFileAtomic(paths.userFoldersFile, `${JSON.stringify({ folders }, null, 2)}\n`);
      });
      if (kind === 'done' || added.length === 0) {
        return;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    throw new Error(`${paths.userFoldersFile} is busy in another process`);
  }

  // Why the configuration can't be used, or ''.
  function storageError(config) {
    // wider than repos.isAbsolutePath: on Windows `\folder`, which is refused as a clone, is still a folder to protect
    const inside = config.localRepositories.filter((p) => path.isAbsolute(p))
      .map((folder) => ({ folder, place: placeInStorage(folder, paths.root) })).filter(({ place }) => place !== null);
    try {
      const noted = readFolders();
      const still = present(noted);
      // the storage and its own folders are no user's: a line that names one is wrong, and nothing has to move
      const known = new Set([...ownFolders, ...noted].filter((f) => f !== null).map(folded));
      const added = present(inside.map(({ place }) => place)).filter((f) => !known.has(folded(f)));
      if (added.length > 0 || still.length < noted.length) {
        noteFolders(added);
      }
      if (inside.length > 0) {
        return `the local clone ${inside[0].folder} is inside the folder where this plugin keeps its own files. Move it elsewhere and write its new path`;
      }
      return still.length > 0
        ? `${path.join(paths.root, still[0])} was a local clone, inside the folder where this plugin keeps its own files. Move it elsewhere, or delete it`
        : '';
    } catch (err) {
      return err.message;
    }
  }

  function read() {
    const res = readConfig(file);
    const error = res.ok ? storageError(res.config) : '';
    return error ? { ...res, ok: false, config: null, parsedRepositories: [], raw: null, error } : res;
  }

  return { file, read, update: (mutateFn) => updateConfig(file, mutateFn, read) };
}

module.exports = {
  DEFAULT_INTERVAL_MINUTES,
  ConfigInvalidError,
  defaultConfig,
  readConfig,
  updateConfig,
  placeInStorage,
  openConfig,
};
