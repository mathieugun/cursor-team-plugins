'use strict';

// Config and remembered-repository-name persistence with interprocess locks and atomic writes.

const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../lib/fsUtil');
const { withLockRetry } = require('../lib/lock');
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

async function updateConfig(file, mutateFn) {
  const lockFile = `${file}.lock`;
  const locked = await withLockRetry({ lockFile, attempts: 100, delayMs: 50 }, async () => {
    const res = readConfig(file);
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

function readRepoNames(file) {
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function updateRepoNames(file, descs, readable) {
  const lockFile = `${file}.lock`;
  const locked = await withLockRetry({ lockFile, attempts: 100, delayMs: 50 }, () => {
    const current = readRepoNames(file);
    const { memory, changed, renamed } = repos.rememberNames(current, descs, readable);
    if (changed) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeFileAtomic(file, `${JSON.stringify(memory, null, 2)}\n`);
    }
    return { memory, changed, renamed };
  });
  if (locked.kind !== 'done') {
    const err = new Error('Repository names file is busy in another process');
    err.code = 'busy';
    throw err;
  }
  return locked.value;
}

module.exports = {
  DEFAULT_INTERVAL_MINUTES,
  ConfigInvalidError,
  defaultConfig,
  readConfig,
  updateConfig,
  readRepoNames,
  updateRepoNames,
};
