'use strict';

// team-plugins.json, read and written under an interprocess lock, and the rule that keeps the user's folders out of the plugin's
// storage. Everything goes through `openConfig`, so that nothing reads the file without that rule. It also reads what each
// project chose (setup.json, lib/setup.js): while either file is invalid, nothing is synced, published or saved.

const fs = require('fs');
const path = require('path');
const { caseInsensitive, writeFileAtomic } = require('../lib/fsUtil');
const { withLockRetry, withLockSync } = require('../lib/lock');
const { hasCredentials } = require('../lib/remoteErrors');
const repos = require('../lib/repos');
const setup = require('../lib/setup');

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
  };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

const isText = (v) => typeof v === 'string' && v.trim() !== '';

const CREDENTIALS_ADVICE = 'Write the URL without the part before the @ (https://host/path), and let a Git credential helper keep the password or token. An SSH URL keeps its user name, but no password';

// What is wrong with the known settings as written, or ''. An omitted one has its default, but a wrong one never does: a
// `repositories` read as an empty list would unload everything. It names the place and never quotes the value, which can be a
// password.
function settingsError(obj) {
  const lists = { repositories: 'a Git URL, or an object with a "url"', localRepositories: 'the path of a folder' };
  for (const [name, what] of Object.entries(lists)) {
    if (!Object.hasOwn(obj, name)) {
      continue;
    }
    if (!Array.isArray(obj[name])) {
      return `"${name}" must be a list`;
    }
    for (const [i, item] of obj[name].entries()) {
      const place = `${name}[${i}]`;
      const entry = name === 'repositories' && isPlainObject(item) ? item : { url: item };
      if (!isText(entry.url)) {
        return `${place} must be ${what}`;
      }
      if (Object.hasOwn(entry, 'branch') && typeof entry.branch !== 'string') {
        return `${place}.branch must be the name of a branch`;
      }
      // a URL can be in the wrong list
      if (hasCredentials(entry.url.trim())) {
        return `${place} has a user name or a password in its URL. ${CREDENTIALS_ADVICE}`;
      }
    }
  }
  const minutes = obj.updateIntervalMinutes;
  if (Object.hasOwn(obj, 'updateIntervalMinutes') && !(Number.isFinite(minutes) && minutes >= 0)) {
    return '"updateIntervalMinutes" must be a number of minutes, or 0 for off';
  }
  return '';
}

function normalizeRepository(item) {
  if (typeof item === 'string') {
    return item.trim();
  }
  const { branch, ...rest } = item;
  return { ...rest, url: item.url.trim(), ...(isText(branch) ? { branch: branch.trim() } : {}) };
}

// obj: settings that settingsError accepts.
function normalizeConfig(obj) {
  const all = { ...defaultConfig(), ...obj };
  const texts = (list) => [...new Set(list.map((v) => v.trim()))];
  return {
    ...obj,
    updateIntervalMinutes: all.updateIntervalMinutes,
    repositories: all.repositories.map(normalizeRepository),
    localRepositories: texts(all.localRepositories),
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

function isLink(file) {
  return Boolean(fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink());
}

// Whether a file isn't there because it, or a folder above it, is a symbolic link to nothing.
function leadsNowhere(file) {
  for (let place = file; !fs.existsSync(place) && path.dirname(place) !== place; place = path.dirname(place)) {
    if (isLink(place)) {
      return true;
    }
  }
  return false;
}

// The file alone, without the rule of `openConfig`.
function readConfig(file) {
  const failed = (error) => ({ ok: false, missing: false, file, config: null, parsedRepositories: [], raw: null, error });
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && leadsNowhere(file)) {
      return failed("The file, or a folder above it, is a symbolic link to something that isn't there"); // no defaults: they would unload everything
    }
    if (err.code === 'ENOENT') {
      return { ok: true, missing: true, file, config: defaultConfig(), parsedRepositories: [], raw: null, error: null };
    }
    return failed(err.message);
  }
  const text = stripBom(raw);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return failed(`Invalid JSON at ${jsonErrorPlace(text)}`);
  }
  if (!isPlainObject(parsed)) {
    return failed('Configuration root must be a JSON object');
  }
  const wrong = settingsError(parsed);
  if (wrong) {
    return failed(wrong);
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

// The file that a save replaces: the target of a symbolic link, so that the link stays. The lock is beside it, one for all
// the links to it. Throws for a link that leads nowhere.
function writtenFile(file) {
  return isLink(file) ? fs.realpathSync.native(file) : file;
}

async function updateConfig(file, mutateFn, read = () => readConfig(file)) {
  const valid = () => {
    const res = read();
    if (!res.ok) {
      throw new ConfigInvalidError(`Invalid configuration in ${res.file}: ${res.error}`, res.file);
    }
    return res;
  };
  valid(); // first: no folder for a lock can be made behind a link to nothing
  const written = writtenFile(file);
  const checkPlace = () => {
    if (writtenFile(file) !== written) {
      throw Object.assign(new Error(`${file} was replaced during the change; try again`), { code: 'busy' });
    }
  };
  const lockFile = `${written}.lock`;
  const locked = await withLockRetry({ lockFile, attempts: 100, delayMs: 50 }, async () => {
    checkPlace();
    const res = valid();
    const next = await mutateFn(res.config, res);
    if (next !== undefined) {
      checkPlace();
      fs.mkdirSync(path.dirname(written), { recursive: true });
      writeFileAtomic(written, `${JSON.stringify(next, null, 2)}\n`);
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

// What `file` (setup.json) says, as { data, raw }, or { error }, which quotes nothing of it. One that isn't there has an empty
// default and no project; it is made by the first change. projectKey: also refuses a project whose preset is missing.
function readChoices(file, projectKey) {
  const failed = (what) => ({
    error: `${what}. Correcting the file is enough. Deleting it makes every project start again from an empty default`,
  });
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      return failed(`It can't be read (${err.code})`);
    }
    return leadsNowhere(file)
      ? failed("The file, or a folder above it, is a symbolic link to something that isn't there")
      : { data: setup.initialSetup({}), raw };
  }
  let data;
  try {
    data = setup.parseSetup(file, raw);
  } catch {
    return failed("It isn't the choices of your projects as this plugin writes them");
  }
  if (projectKey !== undefined) {
    try {
      setup.setupOf(data, projectKey);
    } catch {
      return failed('The preset that this project follows is missing, so it runs nothing');
    }
  }
  return { data, raw };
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

  // Also `setup`: what setup.json says, and `raw`: the texts of both files. The result names the file that is wrong.
  // projectKey: the project that asks.
  function read(projectKey) {
    const res = readConfig(file);
    const invalid = (where, error) => ({ ...res, ok: false, file: where, config: null, parsedRepositories: [], raw: null, error });
    if (!res.ok) {
      return res;
    }
    const wrong = storageError(res.config);
    if (wrong) {
      return invalid(file, wrong);
    }
    const choices = readChoices(paths.setupFile, projectKey);
    return choices.error
      ? invalid(paths.setupFile, choices.error)
      : { ...res, setup: choices.data, raw: JSON.stringify([res.raw, choices.raw]) };
  }

  return { file, read, update: (mutateFn) => updateConfig(file, mutateFn, () => read()) };
}

module.exports = {
  DEFAULT_INTERVAL_MINUTES,
  CREDENTIALS_ADVICE,
  ConfigInvalidError,
  defaultConfig,
  readConfig,
  updateConfig,
  placeInStorage,
  openConfig,
};
