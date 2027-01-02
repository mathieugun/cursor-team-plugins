'use strict';

// Everything about the list of team repositories: URL normalisation, folder keys, repository names, the merged catalog
// and project branch pins. Pure: never requires vscode.

const crypto = require('crypto');
const path = require('path');
const { TRANSPORT, parseScp, parseGitUrl } = require('./gitUrl');
const { withoutCredentials } = require('./remoteErrors');
const { isTempCloneName } = require('./fsUtil');

function sha8(s) {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
}

function pathModule(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

const SCHEME_URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_LIKE = [
  /^[^\s/\\@:]+@[^\s/\\:]+:/,
  /^[A-Za-z0-9.-]{2,}:[^\\]/,
  /^[A-Za-z0-9.-]:\//,
  /^(?:[^\s/\\@:]+@)?\[[^\s/\\\]]+\]:/,
];
const DRIVE_PREFIX = /^[a-z]:/i;
const WINDOWS_ABSOLUTE = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i;

// True when git would read the text as a local path: no `<transport>::`, no scheme, not `user@host:` or `host:path`.
function isLocalPath(t, platform = process.platform) {
  return (
    !TRANSPORT.test(t) &&
    ((platform === 'win32' && DRIVE_PREFIX.test(t)) || (!SCHEME_URL.test(t) && !SCP_LIKE.some((re) => re.test(t))))
  );
}

// Whether a path says where it is by itself. On Windows `\folder` and `C:folder` don't: they depend on the current drive.
function isAbsolutePath(text, platform = process.platform) {
  return platform === 'win32' ? WINDOWS_ABSOLUTE.test(text) : path.posix.isAbsolute(text);
}

// '' when the text can be added to teamPlugins.repositories, else why not. A local path must be absolute: git
// expands neither `~` nor a path relative to the extension host's folder, and clones from the plugins folder.
function repoUrlError(text, platform = process.platform) {
  const t = String(text).trim();
  if (!t) {
    return 'Enter a Git URL';
  }
  if (t.startsWith('-')) {
    return "A Git URL can't start with -";
  }
  if (isLocalPath(t, platform) && !isAbsolutePath(t, platform)) {
    return 'Give the absolute path of a local repository.';
  }
  return '';
}

// `host/path`: the host lower-cased, the path without extra slashes or a final `.git`.
function hostKey(host, rest) {
  const p = rest.replace(/\/\/+/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  return `${host.toLowerCase()}/${p}`;
}

// The same repository written two ways gives the same string: host and path of a URL (scheme, user, port and a final
// `.git` dropped, host lower-cased), the resolved path of a local one (`file:` prefix; lower-cased on Windows).
// Clone folders are named after it: a changed result clones the repository again (`test/fixtures/git-urls.json`).
function normalizeUrl(url, platform = process.platform) {
  let s = withoutCredentials(String(url || '').trim());
  const transport = (TRANSPORT.exec(s) || [''])[0];
  s = s.slice(transport.length);
  const oneLetterScp = platform !== 'win32' && !transport && /^[a-z]:\/(?!\/)/i.test(s);
  if (/^file:\/\//i.test(s)) {
    s = s.slice(7);
    if (/^\/[A-Za-z]:[\\/]/.test(s)) {
      s = s.slice(1);
    }
  }
  const drivePath = !oneLetterScp && /^[A-Za-z]:[\\/]/.test(s);
  if (drivePath || /^\\\\/.test(s) || /^\//.test(s) || /^\.\.?([\\/]|$)/.test(s) || /^~/.test(s)) {
    let p = pathModule(platform).resolve(s).replace(/\\/g, '/').replace(/\/$/, '');
    if (platform === 'win32') {
      p = p.toLowerCase();
    }
    return `file:${p}`;
  }
  const p = parseGitUrl(transport + s);
  if (p.kind === 'url' && (p.port === null || /^\d+$/.test(p.port)) && /^(?:\/|$)/.test(p.path)) {
    // without a host the user stands in for it (`ssh://u@/x` -> `u@/x`): the key such an entry always had
    const user = p.user === null || p.user.includes(':') ? '' : `${p.user.slice(p.user.lastIndexOf('@') + 1)}@`;
    const host = p.host || user;
    if (host) {
      return hostKey(host, p.path);
    }
  }
  // any other URL (a bad port, a query right after the host) is read as `host:path` too, for the same reason
  const scp = parseScp(s);
  return scp ? hostKey(scp.host, scp.path) : s;
}

// The last part of a URL or path, without `.git`: the repository's name when its marketplace.json has none. Credentials
// are removed first: a URL without a path (`https://user:token@host`) would otherwise put the token in the name, the
// clone's folder and the state file.
function baseName(source) {
  let s = withoutCredentials(source).replace(/[\\/]+$/, '');
  s = s.split(/[\\/]/).pop();
  if (s.includes(':')) {
    s = s.slice(s.lastIndexOf(':') + 1);
  }
  s = s.replace(/\.git$/i, '');
  return s || 'repo';
}

// A repository name is used in ids (`<repository>:<plugin>`): no ':' and no separators.
function repoName(raw) {
  return String(raw || '').trim().replace(/[:/\\\s]+/g, '-');
}

function safeFs(s) {
  return String(s).replace(/[^A-Za-z0-9._-]/g, '_');
}

// The url of [remote "origin"] in the text of a .git/config (git writes a Windows path with doubled backslashes).
function originUrl(text) {
  if (typeof text !== 'string') {
    return '';
  }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*\[\s*remote\s+"origin"\s*\]\s*$/.test(l));
  if (start < 0) {
    return '';
  }
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      return '';
    }
    const m = /^\s*url\s*=\s*(.*)$/i.exec(lines[i]);
    if (m) {
      const raw = m[1].trim();
      let out = '';
      for (let j = 0; j < raw.length; j++) {
        const c = raw[j];
        if (c === '\\' && j + 1 < raw.length) {
          const n = raw[j + 1];
          const map = { '\\': '\\', '"': '"', t: '\t', n: '\n', b: '\b' };
          if (Object.prototype.hasOwnProperty.call(map, n)) {
            out += map[n];
            j++;
            continue;
          }
        }
        if (c !== '"') {
          out += c;
        }
      }
      return out;
    }
  }
  return '';
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function parseRepositories(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const list = [];
  for (const item of value) {
    if (typeof item === 'string') {
      if (item.trim()) {
        list.push({ url: item.trim(), branch: '' });
      }
    } else if (item && typeof item === 'object' && str(item.url)) {
      list.push({ url: str(item.url), branch: str(item.branch) });
    }
  }
  return list;
}

function parseLocalRepositories(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean) : [];
}

function parseProjectRepository(item) {
  if (typeof item === 'string' && item.trim()) {
    return { name: '', url: item.trim(), branch: '' };
  }
  if (item && typeof item === 'object' && str(item.url)) {
    return { name: str(item.name), url: str(item.url), branch: str(item.branch) };
  }
  return null;
}

function parseProjectRepositories(value) {
  return Array.isArray(value) ? value.map(parseProjectRepository).filter(Boolean) : [];
}

// Every configured repository, drafts (when `drafts`, the folder of the plugins being written, is set) then locals
// first: { key, kind, source, url, branch, normalized, dir, lockFile, stateFile, duplicateOf }. key names the folder of
// a managed clone and its lock and state files. Read older clones in place when their origin still matches.
function listRepos({
  repositories,
  localRepositories,
  projectRepositories = [],
  drafts = '',
  pluginsRoot,
  storage,
  legacyOrigin = '',
  existingClones = [],
  platform = process.platform,
}) {
  const P = pathModule(platform);
  const legacy = legacyOrigin ? normalizeUrl(legacyOrigin, platform) : '';
  const clones = new Map();
  for (const { key, origin } of existingClones) {
    if (!origin || !key || key === 'repo' || key === 'drafts' || key.startsWith('dup-') || isTempCloneName(key)
      || /[\\/:]/.test(key) || key === '.' || key === '..') {
      continue;
    }
    const url = normalizeUrl(origin, platform);
    if (!clones.has(url)) {
      clones.set(url, []);
    }
    clones.get(url).push(key);
  }
  const projectBranchByNorm = new Map();
  for (const e of parseProjectRepositories(projectRepositories)) {
    if (!e.branch) {
      continue;
    }
    const n = normalizeUrl(e.url, platform);
    if (!projectBranchByNorm.has(n)) {
      projectBranchByNorm.set(n, e.branch);
    }
  }
  const items = [
    ...(localRepositories || []).map((p) => ({ kind: 'local', source: p })),
    ...(repositories || []).map((r) => ({ kind: 'managed', source: r.url, branch: r.branch || '' })),
  ];
  const descs = [];
  const seen = new Map();
  if (drafts) {
    const draftsDesc = {
      key: 'drafts',
      kind: 'drafts',
      source: drafts,
      url: '',
      branch: '',
      globalBranch: '',
      projectBranch: '',
      normalized: normalizeUrl(drafts, platform),
      dir: P.resolve(drafts),
      lockFile: P.join(storage, 'locks', 'drafts.lock'),
      stateFile: P.join(storage, 'state', 'drafts.json'),
      duplicateOf: null,
    };
    seen.set(draftsDesc.normalized, draftsDesc);
    descs.push(draftsDesc);
  }
  items.forEach((item, i) => {
    const normalized = normalizeUrl(item.source, platform);
    const earlier = seen.get(normalized);
    let key;
    let dir;
    let globalBranch = '';
    let projectBranch = '';
    let globalDir;
    let globalLockFile;
    let globalStateFile;
    if (earlier) {
      key = `dup-${i}`;
      dir = P.join(pluginsRoot, 'repos', key);
    } else if (item.kind === 'local') {
      key = `local-${safeFs(baseName(item.source)).slice(0, 40)}-${sha8(normalized)}`;
      dir = P.resolve(item.source);
    } else {
      const canonical = `${safeFs(baseName(item.source)).slice(0, 40)}-${sha8(normalized)}`;
      const matching = (clones.get(normalized) || []).sort();
      const globalKey = legacy && normalized === legacy ? 'repo' : matching.includes(canonical)
        ? canonical : matching.find((k) => !k.includes('+')) || canonical;
      globalBranch = item.branch;
      globalDir = globalKey === 'repo' ? P.join(pluginsRoot, 'repo') : P.join(pluginsRoot, 'repos', globalKey);
      globalLockFile = P.join(storage, 'locks', `${globalKey}.lock`);
      globalStateFile = P.join(storage, 'state', `${globalKey}.json`);
      projectBranch = projectBranchByNorm.get(normalized) || '';
      if (projectBranch) {
        const suffix = `+${sha8(projectBranch)}`;
        const preferred = `${canonical}${suffix}`;
        key = matching.includes(preferred) ? preferred : matching.find((k) => k.endsWith(suffix)) || preferred;
        dir = P.join(pluginsRoot, 'repos', key);
      } else {
        key = globalKey;
        dir = globalDir;
      }
    }
    const desc = {
      key,
      kind: item.kind,
      source: item.source,
      url: item.kind === 'managed' ? item.source : '',
      branch: item.kind === 'managed' ? projectBranch || item.branch : '',
      globalBranch,
      projectBranch,
      normalized,
      dir,
      lockFile: P.join(storage, 'locks', `${key}.lock`),
      stateFile: P.join(storage, 'state', `${key}.json`),
      duplicateOf: earlier ? earlier.key : null,
      ...(globalDir ? { globalDir, globalLockFile, globalStateFile } : {}),
    };
    if (!earlier) {
      seen.set(normalized, desc);
    }
    descs.push(desc);
  });
  return descs;
}

// Whether git may work in the repository's folder, and what is in it may be paused or deleted: never a local clone.
function isManaged(desc) {
  return desc.kind === 'managed' && !desc.duplicateOf;
}

// Adds the name of each repository (its marketplace.json name, else the last part of its URL) and hiddenBy: the
// earlier repository that already has that name (the later one is not loaded; a local clone replaces a managed one).
// catalogNames: Map key -> marketplace name.
function assignNames(descs, catalogNames) {
  const winners = new Map();
  return descs.map((d) => {
    if (d.duplicateOf) {
      return { ...d, name: '', hiddenBy: null };
    }
    const name = repoName(catalogNames && catalogNames.get(d.key)) || repoName(baseName(d.source)) || 'repo';
    const w = winners.get(name);
    if (w) {
      return {
        ...d,
        name,
        hiddenBy: { key: w.key, source: w.source, reason: w.kind === 'local' && d.kind === 'managed' ? 'local' : 'name' },
      };
    }
    winners.set(name, d);
    return { ...d, name, hiddenBy: null };
  });
}

// One catalog of the plugins of every loaded repository: ids are `<repository>:<plugin>` (and `<repository>:<plugin>/
// skills/<folder>`...). Cursor names a registered plugin after its folder, so a plugin whose folder name is taken by
// an earlier one gets another (`folder`, used for its copy).
// Also returns `renamed` (Map `<repository>:<old id>` -> `<repository>:<new id>`, from the repositories' records) and
// `formerNames` (Map old repository name -> its current name, from desc.formerNames).
function mergeCatalogs(entries) {
  const plugins = [];
  const warnings = [];
  const taken = new Set();
  const renamed = new Map();
  const formerNames = new Map();
  const projectBranchRepos = new Set();
  const names = new Set(entries.map((e) => e.desc.name));
  for (const { desc, catalog } of entries) {
    if (desc.projectBranch) {
      projectBranchRepos.add(desc.name);
    }
    for (const [from, to] of Object.entries(catalog.renamed || {})) {
      renamed.set(`${desc.name}:${from}`, `${desc.name}:${to}`);
    }
    for (const former of desc.formerNames || []) {
      if (!names.has(former) && !formerNames.has(former)) {
        formerNames.set(former, desc.name);
      }
    }
    const shownAs = (p) => p.displayName || p.name;
    for (const p of catalog.plugins) {
      const base = path.basename(p.dir);
      let folder;
      if (taken.has(base.toLowerCase())) {
        const stem = `${base}-${safeFs(desc.name)}`;
        let candidate = stem;
        for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
          candidate = `${stem}-${n}`;
        }
        folder = candidate;
      }
      taken.add((folder || base).toLowerCase());
      const merged = {
        ...p,
        name: `${desc.name}:${p.name}`,
        pluginName: p.name,
        // two plugins of a repository can choose one displayed name: each row, picker and message then has its own
        ...(catalog.plugins.some((other) => other !== p && shownAs(other) === shownAs(p)) ? { displayName: `${shownAs(p)} (${p.name})` } : {}),
        repo: desc.name,
        repoKey: desc.key,
        children: p.children.map((c) => ({ ...c, id: `${desc.name}:${c.id}` })),
      };
      if (folder) {
        merged.folder = folder;
      }
      if (desc.kind === 'managed') {
        merged.managed = true;
      }
      if (desc.projectBranch) {
        merged.projectBranch = desc.projectBranch;
      }
      plugins.push(merged);
    }
    for (const w of catalog.warnings || []) {
      warnings.push(`${desc.name}: ${w}`);
    }
  }
  return { plugins, warnings, renamed, formerNames, projectBranchRepos };
}

function repoOfId(id) {
  const i = String(id).indexOf(':');
  return i < 0 ? '' : String(id).slice(0, i);
}

// Every item id in a plugin ends with one of these segments after `<plugin>/` (lib/catalog.js).
const CHILD_SUFFIX = /^(?:skills\/.+|rules\/.+|commands\/.+|(?:(?:cursor|opencode)\/)?(?:agents\/.+|mcp\/.+|hooks))$/;

// The old ids that a record may lead to what runs code or grants permissions (an agent does in OpenCode), or to a whole plugin.
// The name of a plugin can hold a `/`, so an old id doesn't always say what it was: only one that can't be another kind of item
// counts. It can be a plugin (`docs/mcp/x`): who chose one also gets any plugin that it is renamed to.
const LEADS_TO = {
  agent: /^[^/]+\/(?:(?:cursor|opencode)\/)?agents\/(?!(?:.*\/)?(?:skills|rules|commands|mcp|hooks)(?:\/|$))/,
  mcp: /^[^/]+\/(?:(?:cursor|opencode)\/)?mcp\/[^/]+$/,
  hooks: /^[^/]+\/(?:cursor\/)?hooks$/,
  plugin: /^(?!.*\/(?:skills|rules|commands|agents|mcp|hooks)(?:\/|$))/,
};
// The host folder in an id. Without one, as in every existing Cursor repository, an item is Cursor's or shared.
const explicitHost = (id) => /^[^/]+\/(cursor|opencode)\/(?:agents\/.+|mcp\/.+|hooks$)/.exec(id)?.[1];

// The id a selected id stands for now: through the former name of its repository, then through the records of
// renames (a plugin's rename also moves its items). An id that exists in the catalog is never redirected, and who chose a
// skill didn't choose an agent, a server, hooks or a whole plugin: `id` is returned then (LEADS_TO). Else the id reached last is
// returned, known or not.
function followRenames(catalog, id) {
  const itemOf = (x) => catalog.plugins.flatMap((p) => p.children).find((c) => c.id === x);
  const known = (x) => catalog.plugins.some((p) => p.name === x || p.children.some((c) => c.id === x));
  if (known(id)) {
    return id;
  }
  const renamed = catalog.renamed || new Map();
  const formerNames = catalog.formerNames || new Map();
  let cur = id;
  const repo = repoOfId(cur);
  if (formerNames.has(repo)) {
    cur = formerNames.get(repo) + cur.slice(repo.length);
  }
  const seen = new Set([cur]);
  const livePlugins = (catalog.plugins || []).map((p) => p.name);
  for (let i = 0; i < 10 && !known(cur); i++) {
    let next = renamed.get(cur);
    if (next === undefined && cur.includes('/')) {
      const claimedByLive = livePlugins.some((p) => !renamed.has(p) && cur.startsWith(`${p}/`) && CHILD_SUFFIX.test(cur.slice(p.length + 1)));
      if (!claimedByLive) {
        const matches = [];
        for (let at = cur.indexOf('/'); at >= 0; at = cur.indexOf('/', at + 1)) {
          const p = cur.slice(0, at);
          if (renamed.has(p) && CHILD_SUFFIX.test(cur.slice(at + 1))) {
            matches.push(renamed.get(p) + cur.slice(at));
          }
        }
        if (matches.length === 1) {
          next = matches[0];
        }
      }
    }
    if (next === undefined || seen.has(next)) {
      break;
    }
    seen.add(next);
    cur = next;
  }
  if (catalog.plugins.some((p) => p.name === cur)) {
    return LEADS_TO.plugin.test(id) ? cur : id;
  }
  const item = itemOf(cur);
  const allowed = LEADS_TO[item?.kind];
  const sameHost = (explicitHost(id) ?? 'cursor') === ((item ? item.host : explicitHost(cur)) ?? 'cursor');
  return (allowed && !allowed.test(id)) || !sameHost ? id : cur;
}

// Every id followed through the renames of plugins, items and repositories.
function normalizeIds(catalog, list, { skipRepos = null } = {}) {
  const skip = skipRepos && skipRepos.size > 0 ? skipRepos : null;
  const formerNames = catalog.formerNames || new Map();
  const out = [];
  for (const id of list || []) {
    if (typeof id !== 'string') {
      continue;
    }
    const repo = repoOfId(id);
    const skipped = skip && (skip.has(repo) || skip.has(formerNames.get(repo)));
    out.push(skipped ? id : followRenames(catalog, id));
  }
  return [...new Set(out)].sort();
}

// What the extension remembers of the names of the repositories it follows (<storage>/repo-names.json:
// { "<key>": { name, former: [names] } }), so a repository renamed by its marketplace.json is still found under its
// old name in the ids users and projects kept. descs: the repositories with their names (assignNames); readable(d):
// whether the name of d was read from its catalog (not the name its URL gives before the first clone). Returns a new
// memory, `changed` (it must be written) and `renamed` ({ key, from, to } for each name that changed).
function rememberNames(memory, descs, readable) {
  const out = {};
  if (memory !== null && typeof memory === 'object' && !Array.isArray(memory)) {
    for (const [key, e] of Object.entries(memory)) {
      out[key] = JSON.parse(JSON.stringify(e));
    }
  }
  const isEntry = (e) => e !== null && typeof e === 'object' && !Array.isArray(e) && typeof e.name === 'string';
  let changed = false;
  const renamed = [];
  for (const d of descs) {
    if ((d.kind !== 'managed' && d.kind !== 'local') || d.duplicateOf || d.hiddenBy || !readable(d)) {
      continue;
    }
    const e = out[d.key];
    if (!isEntry(e)) {
      out[d.key] = { name: d.name, former: [] };
      changed = true;
    } else if (e.name !== d.name) {
      const former = Array.isArray(e.former) ? e.former.filter((f) => typeof f === 'string') : [];
      out[d.key] = { name: d.name, former: [...new Set([...former, e.name])].filter((f) => f !== d.name) };
      changed = true;
      renamed.push({ key: d.key, from: e.name, to: d.name });
    }
  }
  return { memory: out, changed, renamed };
}

function clean(e) {
  const out = {};
  if (str(e.name)) {
    out.name = str(e.name);
  }
  out.url = str(e.url);
  if (str(e.branch)) {
    out.branch = str(e.branch);
  }
  return out;
}

// The branch a projectRepositories list pins for a repository (matched by name or normalised URL, as withProjectBranch
// matches), '' when it pins none.
function projectBranchOf(list, { name = '', url = '' }, platform = process.platform) {
  const targetNorm = normalizeUrl(url, platform);
  const cleanName = str(name);
  const pinned = parseProjectRepositories(list).find(
    (e) => e.branch && ((cleanName && e.name === cleanName) || normalizeUrl(e.url, platform) === targetNorm),
  );
  return pinned ? pinned.branch : '';
}

// Changes the matching branch entries in one settings scope, preserving the other entries as written.
function withProjectBranch(list, { name = '', url = '' }, branch) {
  const items = Array.isArray(list) ? list : [];
  const targetNorm = normalizeUrl(url);
  const cleanName = str(name);
  const cleanUrl = withoutCredentials(str(url));
  const cleanBranch = str(branch);
  const entries = items.map(parseProjectRepository);
  const matches = (entry) => entry && ((cleanName && entry.name === cleanName) || normalizeUrl(entry.url) === targetNorm);
  if (!cleanBranch) {
    return items.filter((_, i) => !matches(entries[i]) || !entries[i].branch);
  }
  const index = entries.findIndex(matches);
  if (index < 0) {
    return [...items, clean({ name: cleanName, url: cleanUrl, branch: cleanBranch })];
  }
  return items.map((item, i) => {
    const entry = entries[i];
    if (i === index) {
      const sameUrl = normalizeUrl(entry.url) === targetNorm;
      return clean({
        name: entry.name || cleanName,
        url: (sameUrl && withoutCredentials(entry.url)) || cleanUrl,
        branch: cleanBranch,
      });
    }
    if (matches(entry) && entry.branch) {
      return clean({ name: entry.name, url: withoutCredentials(entry.url) });
    }
    return item;
  });
}

// Whether a repository follows the team's default branch: no branch set, or the branch set is the recorded default. A
// branch set while the default was never recorded counts as not the default.
function followsDefault(branch, defaultBranch) {
  if (!branch) {
    return true;
  }
  return typeof defaultBranch === 'string' && defaultBranch !== '' && defaultBranch === branch;
}

// The raw user-level list `value` with the branch of the first entry whose URL normalises to `normalized` set to
// `branch` (empty: none). The other entries are kept as they are, unknown keys included. null when no entry matches.
function withBranch(value, normalized, branch, platform = process.platform) {
  if (!Array.isArray(value)) {
    return null;
  }
  const index = value.findIndex((item) => {
    const url = typeof item === 'string' ? item : item && typeof item === 'object' ? item.url : undefined;
    return typeof url === 'string' && normalizeUrl(url, platform) === normalized;
  });
  if (index < 0) {
    return null;
  }
  const entry = value[index];
  let replacement;
  if (branch) {
    replacement = typeof entry === 'string' ? { url: entry.trim(), branch } : { ...entry, branch };
  } else if (typeof entry === 'string') {
    replacement = entry;
  } else {
    replacement = { ...entry };
    delete replacement.branch;
  }
  const next = [...value];
  next[index] = replacement;
  return next;
}

module.exports = {
  isLocalPath,
  repoUrlError,
  normalizeUrl,
  followsDefault,
  withBranch,
  baseName,
  repoName,
  safeFs,
  originUrl,
  parseRepositories,
  parseLocalRepositories,
  parseProjectRepositories,
  listRepos,
  isManaged,
  isAbsolutePath,
  assignNames,
  mergeCatalogs,
  normalizeIds,
  followRenames,
  CHILD_SUFFIX,
  rememberNames,
  repoOfId,
  withProjectBranch,
  projectBranchOf,
};
