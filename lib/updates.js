'use strict';

// The update summary: what the user has seen of a repository (fingerprints of its items at HEAD, kept in
// <storage>/seen/<key>.json), which items are new or updated since, who changed them last, and the texts that say so.
// Pure logic and git readers (they take `run`, like lib/sync.js); never requires `vscode`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const catalogLib = require('./catalog');
const checks = require('./checks');
const { MANIFEST_FILES, manifestFromEntries, matchesDeclaredComponent } = require('./hooks');
const { serverIn } = require('./openCode');
const { catFiles } = require('./git');
const { followRenames } = require('./repos');
const { writeFileAtomic } = require('./fsUtil');
const { marketplacePath, NEUTRAL_MARKETPLACE } = require('./layout');
const { withLockRetry } = require('./lock');

const SEEN_VERSION = 1;
// The kinds that a record without `kinds` covers: those that a host marked before it could mark agents' own files. A host
// that names its kinds gets them noted in the record, and what a new kind brings is taken as seen.
const UNNAMED_KINDS = Object.freeze(['skill', 'rule', 'command']);
const LOG_LIMIT = 1000;
const TREE_MODE = '040000';
// A full object id (SHA-1 or SHA-256): what may reach git as a revision.
const HEX_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const withRoot = (obj, src) => (src?.root ? { ...obj, root: true } : obj);

// ---- parsing git's output ----------------------------------------------------------------------------------------

// `git ls-tree -r -t -z`: Map path -> object id (trees included).
function parseLsTree(text, modes) {
  const map = new Map();
  for (const record of String(text).split('\0')) {
    const m = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(record);
    if (m) {
      map.set(m[3], m[2]);
      modes?.set(m[3], m[1]);
    }
  }
  return map;
}

// `git log -z --name-only --format=%x01%H%x00%an%x00%ae%x00%aI%x00%s`: newest first.
function parseLog(text) {
  const commits = [];
  for (const piece of String(text).split('\x01').slice(1)) {
    const fields = piece.split('\0');
    if (fields.length < 5) {
      continue;
    }
    const [hash, author, email, date, subject, ...rest] = fields;
    const files = rest.map((f, i) => (i === 0 ? f.replace(/^\n/, '') : f)).filter((f) => f !== '');
    commits.push({ hash, author, email: email.toLowerCase(), date, subject, files });
  }
  return commits;
}

// `git var GIT_AUTHOR_IDENT` ("Name <email> 1795716034 +0100"): the email, lower-cased, or ''.
function parseIdent(text) {
  const s = String(text);
  const open = s.lastIndexOf('<');
  const close = open < 0 ? -1 : s.indexOf('>', open);
  return open >= 0 && close > open ? s.slice(open + 1, close).trim().toLowerCase() : '';
}

// ---- items and fingerprints --------------------------------------------------------------------------------------

// Where an item lives in the repository: a skill's folder (or SKILL.md for a root skill), else its file (an MCP server:
// the file it comes from).
function itemPath(item, repoDir) {
  return path.relative(repoDir, item.kind === 'skill' && !item.root ? path.dirname(item.file) : item.file).replace(/\\/g, '/');
}

function pluginPath(plugin, repoDir) {
  return path.relative(repoDir, plugin.dir).replace(/\\/g, '/');
}

// The items of a repository's plugins as the update pass uses them: { id (local), kind, name, path, root? }.
function updateItems(plugins, repoDir) {
  // A hook group can be part of the plugin manifest alongside unrelated settings.
  return plugins.flatMap((p) =>
    p.children
      .filter((c) => c.kind !== 'hooks')
      .map((c) => withRoot({ id: c.id, kind: c.kind, name: c.name, path: itemPath(c, repoDir) }, c)),
  );
}

// The entry of a server in the text of an MCP file, or undefined.
function serverEntry(text, name) {
  if (typeof text !== 'string') {
    return undefined;
  }
  let obj;
  try {
    obj = checks.parseJsonc(text);
  } catch {
    return undefined;
  }
  if (!catalogLib.mcpServerNames(obj).includes(name)) {
    return undefined;
  }
  return (catalogLib.serverTable(obj) || obj)[name];
}

// What a diff shows of one server: its entry alone ('' when the file has no such server).
function serverText(text, name) {
  const entry = serverEntry(text, name);
  return entry === undefined ? '' : JSON.stringify({ [name]: entry }, null, 2) + '\n';
}

// A server item: Cursor's (kind `mcp`, in either of the plugin's two MCP files) or OpenCode's (`openCodeServer`, in its own
// file only). The kind says which, never the path: a Cursor plugin can be named `opencode`.
const isServer = (item) => item?.kind === 'mcp' || item?.kind === 'openCodeServer';
const serverPaths = (item) => (item.kind === 'mcp' ? mcpPaths(item.path) : [item.path]);
const entryIn = (item, text) => (item.kind === 'mcp' ? serverEntry(text, item.name) : serverIn(text, item.name));

// Map local id -> fingerprint at one revision: the object id of the item's folder or file, for an MCP server the hash
// of its entry. tree: Map path -> id (parseLsTree); mcpTexts: Map path -> text of the MCP files; git (optional): when
// provided, skills and rules must also be discovered by the committed manifest at HEAD.
function fingerprints(items, tree, mcpTexts, git) {
  const fps = new Map();
  for (const item of items) {
    if (isServer(item)) {
      const entry = entryIn(item, mcpTexts.get(item.path));
      if (entry !== undefined) {
        fps.set(item.id, `mcp:${sha1(JSON.stringify(entry))}`);
      }
    } else if (tree.has(item.path)) {
      if (git && (item.kind === 'skill' || item.kind === 'rule') && committedPresence(item, git) === false) {
        continue;
      }
      fps.set(item.id, tree.get(item.path));
    }
  }
  return fps;
}

function mcpPaths(file) {
  const name = path.posix.basename(file);
  if (name !== '.mcp.json' && name !== 'mcp.json') {
    return [file];
  }
  const other = name === '.mcp.json' ? 'mcp.json' : '.mcp.json';
  return [file, file.slice(0, -name.length) + other];
}

function mcpFilesOf(items) {
  return [...new Set(items.flatMap((item) => isServer(item) && typeof item.path === 'string' ? serverPaths(item) : []))].sort();
}

function unresolvedPath(file, modes) {
  while (file !== '.') {
    const mode = modes?.get(file);
    if (mode === '120000' || mode === '160000') {
      return true;
    }
    const parent = path.posix.dirname(file);
    if (parent === file) {
      break;
    }
    file = parent;
  }
  return false;
}

function pluginRelOf(itemPathStr, activeManifests) {
  if (!activeManifests) {
    return null;
  }
  let best = null;
  for (const dir of activeManifests.keys()) {
    if (dir === '' || itemPathStr === dir || itemPathStr.startsWith(`${dir}/`)) {
      if (best === null || dir.length > best.length) {
        best = dir;
      }
    }
  }
  return best;
}

// Paths whose history attributes a removed item's removal commit: always an array ([] when invalid, [item.path] when
// the file was deleted, or the plugin's manifest paths and any shadowing parent SKILL.md when the file still exists).
function removalPaths(item, git) {
  if (!item || typeof item.path !== 'string') {
    return [];
  }
  if (git?.tree && (item.kind === 'skill' || item.kind === 'rule')) {
    const file = item.kind === 'skill' && !item.root ? `${item.path}/SKILL.md` : item.path;
    if (git.tree.has(file) && git.modes?.get(file) !== '040000') {
      const pluginRel = pluginRelOf(item.path, git.activeManifests);
      const candidates = [];
      if (pluginRel !== null && !git.neutral) {
        for (const rel of MANIFEST_FILES) {
          candidates.push(pluginRel ? `${pluginRel}/${rel}` : rel);
        }
      }
      if (item.kind === 'skill' && !item.root) {
        const parent = path.posix.dirname(item.path);
        const parentSkill = parent === '.' ? 'SKILL.md' : `${parent}/SKILL.md`;
        if (git.tree.has(parentSkill) && git.modes?.get(parentSkill) !== '040000') {
          candidates.push(parentSkill);
        }
      }
      if (candidates.length > 0) {
        return candidates;
      }
    }
  }
  return [item.path];
}

// True or false when HEAD supplies evidence, undefined when it cannot answer.
function committedPresence(item, git) {
  if (!git?.tree || typeof item?.path !== 'string') {
    return undefined;
  }
  const { tree, modes, mcpTexts } = git;
  if (isServer(item)) {
    const files = serverPaths(item);
    if (files.some((file) => entryIn(item, mcpTexts?.get(file)) !== undefined)) {
      return true;
    }
    return files.every((file) => !unresolvedPath(file, modes) && (!tree.has(file) || mcpTexts?.has(file))) ? false : undefined;
  }
  const file = item.kind === 'skill' && !item.root ? `${item.path}/SKILL.md` : item.path;
  if (!tree.has(file) || modes?.get(file) === '040000') {
    return unresolvedPath(file, modes) ? undefined : false;
  }
  if (git.activeManifests && (item.kind === 'skill' || item.kind === 'rule')) {
    const pluginRel = pluginRelOf(item.path, git.activeManifests);
    if (pluginRel !== null) {
      const manifest = git.activeManifests.get(pluginRel);
      if (manifest === undefined) {
        return undefined;
      }
      const relInside = pluginRel ? item.path.slice(pluginRel.length + 1) : item.path;
      const hasFile = (directRel) => {
        const directFull = pluginRel ? `${pluginRel}/${directRel}` : directRel;
        return Boolean(tree.has(directFull) && modes?.get(directFull) !== '040000');
      };
      if (!matchesDeclaredComponent({ kind: item.kind, rel: item.root ? '' : relInside, root: Boolean(item.root), manifest, hasFile })) {
        return false;
      }
    }
  }
  return true;
}

// ---- who changed what last ---------------------------------------------------------------------------------------

// paths: Map key -> path (or array of paths); commits: parseLog (newest first). Map key -> the newest commit that
// touched any of the paths (the file itself or anything below it).
function lastChanges(paths, commits) {
  const found = new Map();
  const wanted = new Map(paths);
  const touches = (commit, p) => {
    const prefix = `${p}/`;
    return p === '' ? commit.files.length > 0 : commit.files.some((f) => f === p || f.startsWith(prefix));
  };
  for (const commit of commits) {
    if (wanted.size === 0) {
      break;
    }
    for (const [key, p] of wanted) {
      const hit = Array.isArray(p) ? p.some((x) => touches(commit, x)) : touches(commit, p);
      if (hit) {
        found.set(key, commit);
        wanted.delete(key);
      }
    }
  }
  return found;
}

const MISSING_PATH_RE = /does not exist|exists on disk, but not in|path .* not in/i;

// Finds the newest commit in `commits` that actually added, edited, or removed a specific MCP server entry.
// Returns { commit, uncertain }. When history is truncated or a commit cannot be read, returns { commit: null, uncertain: true }.
async function mcpServerCommit({ run, repoDir, item, commits, cache, stopAt = '' }) {
  const paths = serverPaths(item);
  const touching = [];
  for (const c of commits || []) {
    if (stopAt && c.hash === stopAt) {
      break;
    }
    if (c.files.some((f) => paths.includes(f))) {
      touching.push(c);
    }
  }
  if (touching.length === 0) {
    return { commit: null, uncertain: true };
  }
  const readFileAt = async (rev, p) => {
    const key = `${rev}:${p}`;
    if (cache.has(key)) {
      return cache.get(key);
    }
    const r = await run(['show', `${rev}:./${p}`], repoDir, undefined, { trim: false });
    let val;
    if (r.code === 0) {
      val = { ok: true, text: r.stdout };
    } else if (r.code === 128 && MISSING_PATH_RE.test(r.stderr || '')) {
      val = { ok: true, text: null };
    } else {
      val = { ok: false, text: null };
    }
    cache.set(key, val);
    return val;
  };
  const readEntryAt = async (rev) => {
    for (const p of paths) {
      const file = await readFileAt(rev, p);
      if (!file.ok) {
        return { ok: false, entry: undefined };
      }
      if (file.text !== null) {
        const entry = entryIn(item, file.text);
        if (entry !== undefined) {
          return { ok: true, entry };
        }
      }
    }
    return { ok: true, entry: undefined };
  };
  const parentOf = async (hash) => {
    const key = `parent:${hash}`;
    if (cache.has(key)) {
      return cache.get(key);
    }
    const r = await run(['rev-parse', '--verify', '--quiet', `${hash}^`], repoDir);
    const val = r.code === 0 && r.stdout ? r.stdout : null;
    cache.set(key, val);
    return val;
  };
  for (const c of touching) {
    const after = await readEntryAt(c.hash);
    if (!after.ok) {
      return { commit: null, uncertain: true };
    }
    const parent = await parentOf(c.hash);
    const before = parent ? await readEntryAt(parent) : { ok: true, entry: undefined };
    if (!before.ok) {
      return { commit: null, uncertain: true };
    }
    if (!isDeepStrictEqual(after.entry, before.entry)) {
      return { commit: c, uncertain: false };
    }
  }
  return { commit: null, uncertain: true };
}

// Per-server commit attribution for MCP items. Shares one cache across all items so each rev:path is read at most once.
// Returns Map<id, commit>; uncertain items are omitted so computeMarks never falsely attributes them to self.
// Each item may carry `stopAt` (the last seen commit hash) so the walk stops before already-seen history.
async function resolveMcpChanges({ run, repoDir, mcpItems, commits }) {
  const out = new Map();
  const cache = new Map();
  for (const item of mcpItems || []) {
    if (!isServer(item)) {
      continue;
    }
    const res = await mcpServerCommit({ run, repoDir, item, commits, cache, stopAt: item.stopAt || '' });
    if (!res.uncertain && res.commit) {
      out.set(item.id, res.commit);
    }
  }
  return out;
}

// ---- marks -------------------------------------------------------------------------------------------------------

function entryOf(item, oid, head) {
  return withRoot({ oid, commit: head, path: item.path, kind: item.kind, name: item.name }, item);
}

const seenRecord = (items, kinds) => ({ version: SEEN_VERSION, ...(kinds ? { kinds } : {}), items });

// A record of everything as it is now: nothing is new or updated. kinds: those it covers, for a host that names them.
function baselineRecord(items, fps, head, kinds) {
  const out = {};
  for (const item of items) {
    if (fps.has(item.id)) {
      out[item.id] = entryOf(item, fps.get(item.id), head);
    }
  }
  return seenRecord(out, kinds);
}

// items: { id, kind, name, path } in catalog order; fps: fingerprints; record: the seen record or null (never seen);
// last: lastChanges; self: the user's email ('' when unknown); head; git: committed tree and files; renamed: the
// committed `renamed` object;
// plugins: its catalog plugins (for followRenames); kinds: the kinds the host marks, when not all have always been marked. Returns { marks: Map id -> 'new' | 'updated', removed: [{ id, path,
// kind, name, commit }], record, changed }.
function computeMarks({ items, fps, record, last, self, head, git, renamed, plugins, kinds }) {
  const marks = new Map();
  if (record === null || record === undefined) {
    return { marks, removed: [], record: baselineRecord(items, fps, head, kinds), changed: true };
  }
  const recItems = { ...record.items };
  let changed = false;
  const byId = new Map(items.map((i) => [i.id, i]));
  let covered = record.kinds;
  const added = (kinds || []).filter((kind) => !(covered || UNNAMED_KINDS).includes(kind));
  if (added.length > 0) {
    for (const item of items) {
      if (added.includes(item.kind) && !recItems[item.id] && fps.has(item.id) && committedPresence(item, git) !== false) {
        recItems[item.id] = entryOf(item, fps.get(item.id), head);
      }
    }
    covered = [...(covered || UNNAMED_KINDS), ...added];
    changed = true;
  }
  const own = (id) => {
    const c = last.get(id);
    return self !== '' && !!c && c.email === self;
  };

  // A rename carries the record once both sides of the move are confirmed at HEAD.
  const known = { plugins: plugins || [{ name: '', children: items }], renamed: new Map(Object.entries(renamed || {})) };
  for (const id of Object.keys(recItems)) {
    if (byId.has(id) || committedPresence(recItems[id], git) !== false) {
      continue;
    }
    const to = followRenames(known, id);
    if (fps.has(to) && committedPresence(byId.get(to), git) === true && recItems[to] === undefined) {
      const prior = recItems[id];
      const item = byId.get(to);
      recItems[to] = prior.oid === fps.get(to) && !hasOverrides(prior, item)
        ? entryOf(item, prior.oid, head)
        : {
          ...entryOf(item, prior.oid, prior.commit),
          seenPath: prior.seenPath ?? prior.path,
          seenName: prior.seenName ?? prior.name,
          ...(prior.files ? { files: prior.files } : {}),
        };
      delete recItems[id];
      changed = true;
    }
  }

  for (const item of items) {
    if (!fps.has(item.id) || committedPresence(item, git) === false) {
      continue; // not committed: left alone
    }
    const oid = fps.get(item.id);
    const rec = recItems[item.id];
    // files seen one by one may differ from a tree that came back to the one recorded: let the file pass decide
    if (rec && rec.oid === oid && !hasOverrides(rec, item)) {
      continue;
    }
    if (own(item.id)) {
      recItems[item.id] = entryOf(item, oid, head);
      changed = true;
    } else {
      marks.set(item.id, rec ? 'updated' : 'new');
    }
  }

  const removed = [];
  for (const id of Object.keys(recItems)) {
    if (byId.has(id)) {
      continue;
    }
    const rec = recItems[id];
    if (committedPresence(rec, git) !== false) {
      continue;
    }
    if (own(id)) {
      delete recItems[id];
      changed = true;
    } else {
      removed.push(withRoot({ id, path: rec.path, kind: rec.kind, name: rec.name, commit: rec.commit }, rec));
    }
  }
  return { marks, removed, record: seenRecord(recItems, covered), changed };
}

// A copy of the record with the item marked seen (entry) or forgotten (entry null: a removed item).
function markSeen(record, id, entry) {
  return mergeSeen(record, [{ id, previous: record?.items[id], entry }]);
}

function sameSkillBase(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  return (
    a.oid === b.oid &&
    a.commit === b.commit &&
    a.path === b.path &&
    a.kind === b.kind &&
    a.name === b.name &&
    Boolean(a.root) === Boolean(b.root) &&
    a.seenPath === b.seenPath &&
    a.seenName === b.seenName
  );
}

// Only change an entry that still matches the version shown by the window, or merge compatible per-file skill sightings.
function mergeSeen(record, changes) {
  const items = { ...record?.items };
  let changed = false;
  for (const change of changes) {
    const { id, previous, entry, seeFiles: sf } = change;
    if (sf) {
      const current = items[id];
      if (!current) {
        continue;
      }
      if (current.oid === sf.headTree && !hasOverrides(current, sf.item)) {
        continue;
      }
      if (!sameSkillBase(current, previous)) {
        continue;
      }
      const latestChanges = fileChanges({
        seen: sf.seen,
        seenTree: current.oid,
        head: sf.headFiles,
        files: current.files,
      });
      if (latestChanges.size === 0) {
        items[id] = entryOf(sf.item, sf.headTree, sf.head);
        changed = true;
        continue;
      }
      if (!sf.rels.some((rel) => latestChanges.has(rel))) {
        continue;
      }
      const next = seeFiles({
        entry: current,
        item: sf.item,
        rels: sf.rels,
        changes: latestChanges,
        headTree: sf.headTree,
        head: sf.head,
      });
      if (!isDeepStrictEqual(current, next)) {
        items[id] = next;
        changed = true;
      }
      continue;
    }
    if (!isDeepStrictEqual(items[id], previous)) {
      continue;
    }
    if (entry === null) {
      delete items[id];
    } else {
      items[id] = entry;
    }
    changed = true;
  }
  return changed ? seenRecord(items, record?.kinds) : record;
}

// ---- the seen record's file --------------------------------------------------------------------------------------

// null when the file is missing, unreadable or of another version (the repository then counts as never seen).
function readSeen(file) {
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (record && typeof record === 'object' && record.version === SEEN_VERSION && record.items && typeof record.items === 'object') {
      return record;
    }
  } catch {
    // none yet
  }
  return null;
}

// Writes the record unless the file already holds it (the folder is watched: a write that changes nothing would make
// every window apply again). Returns whether it wrote; throws when it cannot.
function writeSeen(file, record) {
  const text = JSON.stringify(record, null, 2);
  try {
    if (fs.readFileSync(file, 'utf8') === text) {
      return false;
    }
  } catch {
    // none yet
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, text);
  return true;
}

// Read the latest record, compute its replacement and publish it under the repository's seen lock.
// An undefined replacement leaves the file alone.
async function updateSeen(file, update, { attempts = 100 } = {}) {
  const locked = await withLockRetry({ lockFile: `${file}.lock`, attempts, delayMs: 50 }, async () => {
    const record = await update(readSeen(file));
    if (record) {
      writeSeen(file, record);
    }
  });
  if (locked.kind !== 'done') {
    throw new Error('the seen record is busy in another window');
  }
}

// ---- the summary of a repository -----------------------------------------------------------------------------------

function updateCounts(marks, removed) {
  const counts = { new: 0, updated: 0, removed: removed.length };
  for (const mark of marks.values()) {
    counts[mark]++;
  }
  return counts;
}

// Reads git at HEAD (once per HEAD) and compares it with what the user has seen, which it records where nothing is new to
// the user (first look, own commits). Returns { git, items, fps, last, marks, removed, record, files, trees, counts }, or
// null when git can't tell. items: those to mark and record, of `plugins`; baseline: record everything as it is now;
// previous: the summary of the last call, for what it read from git; expectedHead: the commit that `plugins` were read
// at: at another HEAD, nothing is written and the answer is null. prompt: for a caller that is waited for: the lock is
// taken only when there is something to record, and when it stays busy, or the write fails, the summary comes without
// that, its `unsaved` saying why. kinds: see computeMarks.
async function readSummary({
  run, repoDir, seenFile, plugins, items = updateItems(plugins, repoDir), baseline = false, previous = null, expectedHead, prompt = false,
  kinds,
}) {
  let summary = null;
  const compute = async (latest) => {
    const before = summary || previous; // a second pass has what the first one read
    summary = null;
    const record = baseline ? null : latest;
    const head = await readHead({ run, repoDir });
    if (!head || (expectedHead !== undefined && head !== expectedHead)) {
      return undefined;
    }
    const mcpFiles = mcpFilesOf([...items, ...Object.values(record?.items || {})]);
    const pluginDirs = [...new Set(plugins.map((p) => pluginPath(p, repoDir)))].sort();
    const gitKey = JSON.stringify([mcpFiles, pluginDirs]);
    const cached = before?.git;
    const git =
      cached && cached.complete && cached.head === head && cached.gitKey === gitKey
        ? cached
        : await readGitData({ run, repoDir, head, mcpFiles, pluginDirs });
    if (!git) {
      return undefined;
    }
    git.gitKey = gitKey;
    const fps = fingerprints(items, git.tree, git.mcpTexts, git);
    const paths = new Map(items.map((i) => [i.id, i.path]));
    for (const p of plugins) {
      paths.set(p.name, pluginPath(p, repoDir));
    }
    for (const [id, entry] of Object.entries(record?.items || {})) {
      if (!paths.has(id) && entry && typeof entry.path === 'string') {
        paths.set(id, removalPaths(entry, git)); // a removed item: its last change is the one that removed it
      }
    }
    const last = lastChanges(paths, git.commits);
    if (record && git.commits.length > 0) {
      const mcpItems = [
        ...items
          .filter((i) => isServer(i) && fps.has(i.id) && record.items[i.id]?.oid !== fps.get(i.id))
          .map((i) => ({ ...i, stopAt: record.items[i.id]?.commit || '' })),
        ...Object.entries(record.items || {})
          .filter(([id, entry]) => !items.some((i) => i.id === id) && isServer(entry) && typeof entry.path === 'string')
          .map(([id, entry]) => ({ id, kind: entry.kind, path: entry.path, name: entry.name, stopAt: entry.commit || '' })),
      ];
      if (mcpItems.length > 0) {
        const mcpLastKey = JSON.stringify(mcpItems.map((i) => [i.id, i.path, i.name, i.stopAt]).sort());
        if (!git.mcpLast || git.mcpLastKey !== mcpLastKey) {
          git.mcpLast = await resolveMcpChanges({ run, repoDir, mcpItems, commits: git.commits });
          git.mcpLastKey = mcpLastKey;
        }
        for (const item of mcpItems) {
          if (git.mcpLast.has(item.id)) {
            last.set(item.id, git.mcpLast.get(item.id));
          } else {
            last.delete(item.id);
          }
        }
      }
    }
    const result = computeMarks({
      items,
      fps,
      record,
      last,
      self: git.self,
      head: git.head,
      git,
      renamed: git.renamed,
      plugins,
      kinds,
    });
    // The files of each updated skill that differ from what the user saw (a skill with a root SKILL.md is one unit)
    const trees = new Map(); // tree id -> treeEntries, for this pass
    const files = new Map(); // local id -> fileChanges
    for (const item of items) {
      if (item.kind !== 'skill' || item.root || result.marks.get(item.id) !== 'updated') {
        continue;
      }
      const entry = result.record.items[item.id];
      if (typeof entry.oid !== 'string' || entry.oid === '') {
        continue; // not a tree id: treeEntries would refuse it anyway
      }
      let seen = trees.get(entry.oid) ?? before?.trees?.get(entry.oid);
      if (!seen) {
        seen = await treeEntries({ run, repoDir, treeish: entry.oid });
      }
      if (!seen) {
        continue; // git cannot list it: no file marks, the skill stays one unit
      }
      trees.set(entry.oid, seen);
      const changes = fileChanges({
        seen,
        seenTree: entry.oid,
        head: skillFiles(git.tree, git.modes, item.path),
        files: entry.files,
      });
      if (changes.size === 0) {
        // every file was already seen one by one: the entry folds back into a plain one
        result.marks.delete(item.id);
        result.record.items[item.id] = entryOf(item, fps.get(item.id), git.head);
        result.changed = true;
        continue;
      }
      files.set(item.id, changes);
    }
    summary = {
      git,
      items,
      fps,
      last,
      marks: result.marks,
      removed: result.removed,
      record: result.record,
      files,
      trees,
      counts: updateCounts(result.marks, result.removed),
    };
    return result.changed ? result.record : undefined;
  };
  if (!prompt) {
    await updateSeen(seenFile, compute);
  } else if (await compute(readSeen(seenFile))) {
    const unlocked = summary;
    try {
      await updateSeen(seenFile, compute, { attempts: 5 });
    } catch (err) {
      summary = { ...unlocked, unsaved: err.message };
    }
  }
  return summary;
}

// Writes the changes to the seen record if HEAD is still the one of the summary. Returns whether it was.
async function acknowledge({ run, repoDir, seenFile, summary, changes }) {
  let same = false;
  await updateSeen(seenFile, async (latest) => {
    same = (await readHead({ run, repoDir })) === summary.git.head;
    return same ? mergeSeen(latest, changes) : undefined;
  });
  return same;
}

// The changes that mark entries ({ id, verb }, with the item's fields) of a summary as seen.
function seenChanges(summary, entries) {
  return entries.map((item) => ({
    id: item.id,
    previous: summary.record.items[item.id],
    entry: item.verb === 'removed' ? null : entryOf(item, summary.fps.get(item.id), summary.git.head),
  }));
}

// The change that marks the files rels of an updated skill as seen ([] when none of them changed): the skill stays marked
// while another file of it is unseen.
function seenFileChanges(summary, item, rels) {
  const changes = summary.files?.get(item.id);
  if (!changes || !rels.some((rel) => changes.has(rel))) {
    return [];
  }
  const previous = summary.record.items[item.id];
  const headTree = summary.fps.get(item.id);
  const head = summary.git.head;
  const seen = previous && summary.trees?.get(previous.oid);
  if (!seen) {
    return [{ id: item.id, previous, entry: seeFiles({ entry: previous, item, rels, changes, headTree, head }) }];
  }
  const headFiles = skillFiles(summary.git.tree, summary.git.modes, item.path);
  return [{ id: item.id, previous, seeFiles: { item, rels, seen, headFiles, headTree, head } }];
}

// The changes that mark as seen what the user approved, and nothing else. approved: paused entries (lib/pausing.js
// pausedItems); prefix: that of their ids, `<repo>:`. A script is the file of an item (an executable command) or one of a
// skill, whose other files stay unseen.
function approvedChanges(summary, approved, prefix) {
  const ids = new Set(approved.map((p) => p.id));
  const scripts = approved.filter((p) => p.kind === 'script').map((p) => p.path);
  return summary.items.filter((item) => summary.marks.has(item.id)).flatMap((item) => {
    if (ids.has(prefix + item.id) || (!isServer(item) && scripts.includes(item.path))) {
      return seenChanges(summary, [{ ...item, verb: summary.marks.get(item.id) }]);
    }
    const dir = `${item.path}/`;
    return seenFileChanges(summary, item, scripts.filter((file) => file.startsWith(dir)).map((file) => file.slice(dir.length)));
  });
}

// ---- the notification --------------------------------------------------------------------------------------------

// The items to name in the notification: { id, verb, author, name }. marks: Map id -> mark; removed: computeMarks'
// list; last: lastChanges; range: Set of the hashes of the commits just fetched; items: the catalog's items (their
// order); enabled: Set of the ids the user's selection includes. Enabled items come first, removed ones last.
function noticeEntries({ marks, removed, last, range, items, enabled }) {
  const entry = (id, verb, name) => {
    const c = last.get(id);
    return c && range.has(c.hash) ? { id, verb, author: c.author, name } : null;
  };
  const marked = items
    .filter((i) => marks.has(i.id))
    .map((i) => ({ i, e: entry(i.id, marks.get(i.id) === 'new' ? 'added' : 'updated', i.name) }))
    .filter((x) => x.e);
  const on = (x) => enabled.has(x.i.id);
  const ordered = [...marked.filter(on), ...marked.filter((x) => !on(x))].map((x) => x.e);
  for (const r of removed) {
    const e = entry(r.id, 'removed', r.name);
    if (e) {
      ordered.push(e);
    }
  }
  return ordered;
}

function noticeText(repoName, entries, { kept = 0 } = {}) {
  const p = (e) => `${e.author} ${e.verb} ${e.name}`;
  let list;
  if (entries.length === 1) {
    list = p(entries[0]);
  } else if (entries.length === 2) {
    list = `${p(entries[0])} and ${p(entries[1])}`;
  } else {
    list = `${p(entries[0])}, ${p(entries[1])} and ${entries.length - 2} more`;
  }
  return `Team plugins (${repoName}): ${list}. Start a new chat to use the changes.${kept > 0 ? ' Your local changes were kept.' : ''}`;
}

// What the notification of an update says: { text, button } (button: it offers What changed), or null when the user
// made every commit of it. entries: noticeEntries; count: the number of new commits; range: Set of their hashes;
// commits: parseLog; self: the user's email; paused: the sentence naming what the update paused (pausedSentence of
// lib/pausing.js, which this module can't require: '' for nothing), appended to the message. With a sentence the
// message is never null: when every commit was the user's and no item is named it is `Team plugins: <repo> updated.`
// and the sentence.
function noticeMessage({ repoName, entries, kept = 0, count, range, commits, self, paused = '' }) {
  if (entries.length > 0) {
    return { text: noticeText(repoName, entries, { kept }) + (paused ? ` ${paused}` : ''), button: true };
  }
  const inRange = commits.filter((c) => range.has(c.hash));
  if (self !== '' && inRange.length > 0 && inRange.every((c) => c.email === self)) {
    return paused ? { text: `Team plugins: ${repoName} updated. ${paused}`, button: false } : null;
  }
  return {
    text:
      `Team plugins: ${repoName} updated (${count} new commit(s)). Start a new chat to use the changes.${
        kept > 0 ? ' Your local changes were kept.' : ''
      }` + (paused ? ` ${paused}` : ''),
    button: false,
  };
}

// ---- ages and dates ----------------------------------------------------------------------------------------------

function ago(date, now) {
  const seconds = (new Date(now).getTime() - new Date(date).getTime()) / 1000;
  const unit = (n, name) => `${n} ${name}${n === 1 ? '' : 's'} ago`;
  if (!(seconds >= 60)) {
    return 'just now';
  }
  if (seconds < 3600) {
    return unit(Math.floor(seconds / 60), 'minute');
  }
  if (seconds < 86400) {
    return unit(Math.floor(seconds / 3600), 'hour');
  }
  const days = seconds / 86400;
  if (days < 30) {
    return unit(Math.floor(days), 'day');
  }
  if (days < 365) {
    return unit(Math.floor(days / 30), 'month');
  }
  return unit(Math.floor(days / 365), 'year');
}

// Local time, YYYY-MM-DD HH:MM.
function shortDate(date) {
  const d = new Date(date);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function lastLine(commit, now) {
  return `Last changed by ${commit.author}, ${ago(commit.date, now)} (${shortDate(commit.date)})`;
}

// ---- git ---------------------------------------------------------------------------------------------------------

async function readHead({ run, repoDir }) {
  const result = await run(['rev-parse', 'HEAD'], repoDir);
  return result.code === 0 && result.stdout !== '' ? result.stdout : null;
}

// Read all evidence from the same commit. A failed tree read gives no evidence, even for an empty repository.
async function readGitData({ run, repoDir, items = [], head, mcpFiles = mcpFilesOf(items), pluginDirs = [] }) {
  head ??= await readHead({ run, repoDir });
  if (!head) {
    return null;
  }
  const treeResult = await run(['ls-tree', '-r', '-t', '-z', head], repoDir, undefined, { trim: false });
  if (treeResult.code !== 0) {
    return null;
  }
  const modes = new Map();
  const tree = parseLsTree(treeResult.stdout, modes);
  const marketplace = marketplacePath((rel) => tree.has(rel));
  const neutral = marketplace === NEUTRAL_MARKETPLACE;
  const manifestFiles = neutral ? [] : MANIFEST_FILES;
  const mcpPresent = mcpFiles.filter((file) => tree.has(file));
  const wantedOids = new Set();
  for (const p of mcpPresent) {
    wantedOids.add(tree.get(p));
  }
  for (const dir of pluginDirs) {
    for (const rel of manifestFiles) {
      const full = dir ? `${dir}/${rel}` : rel;
      if (tree.has(full) && modes.get(full) !== '120000') {
        wantedOids.add(tree.get(full));
      }
    }
  }
  if (tree.has(marketplace)) {
    wantedOids.add(tree.get(marketplace));
  }
  let blobs = new Map();
  if (wantedOids.size > 0) {
    try {
      blobs = await catFiles(run, repoDir, [...wantedOids]);
    } catch {
      blobs = new Map();
    }
  }
  const mcpTexts = new Map();
  for (const p of mcpPresent) {
    const buf = blobs.get(tree.get(p));
    if (buf !== undefined) {
      mcpTexts.set(p, buf.toString('utf8'));
    }
  }
  const activeManifests = new Map();
  let manifestsComplete = true;
  for (const dir of pluginDirs) {
    const entries = [];
    let failed = false;
    for (const rel of manifestFiles) {
      const full = dir ? `${dir}/${rel}` : rel;
      if (!tree.has(full) || modes.get(full) === '120000') {
        entries.push({ file: full, manifest: undefined });
        continue;
      }
      const buf = blobs.get(tree.get(full));
      if (buf === undefined) {
        failed = true;
        manifestsComplete = false;
        break;
      }
      let manifest;
      try {
        manifest = JSON.parse(buf.toString('utf8'));
      } catch {
        manifest = undefined;
      }
      entries.push({ file: full, manifest });
    }
    activeManifests.set(dir, failed ? undefined : manifestFromEntries(entries).manifest ?? null);
  }
  let renamed = {};
  if (tree.has(marketplace)) {
    const buf = blobs.get(tree.get(marketplace));
    if (buf !== undefined) {
      try {
        const value = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''))?.renamed;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          renamed = Object.fromEntries(Object.entries(value).filter(([from, to]) => from && typeof to === 'string' && to && from !== to));
        }
      } catch {
        // An invalid manifest supplies no rename evidence.
      }
    } else {
      renamed = null; // A failed read can be retried at this HEAD.
    }
  }
  const logResult = await run(
    [
      'log',
      '-z',
      `--max-count=${LOG_LIMIT}`,
      '--no-renames',
      '--relative', // paths from repoDir, as those of ls-tree: it can be a folder of a larger repository
      '--no-show-signature', // else a setting of the user's runs their signature program on each commit
      '--name-only',
      '--format=%x01%H%x00%an%x00%ae%x00%aI%x00%s',
      head,
    ],
    repoDir,
    undefined,
    { trim: false },
  );
  const commits = logResult.code === 0 ? parseLog(logResult.stdout) : [];
  const ident = await run(['var', 'GIT_AUTHOR_IDENT'], repoDir);
  const complete =
    logResult.code === 0 &&
    renamed !== null &&
    mcpFiles.every((file) => !tree.has(file) || mcpTexts.has(file)) &&
    manifestsComplete;
  return {
    head,
    tree,
    modes,
    mcpTexts,
    activeManifests,
    neutral,
    renamed,
    complete,
    commits,
    self: ident.code === 0 ? parseIdent(ident.stdout) : '',
  };
}

// The hashes of the commits in from..to.
async function rangeHashes({ run, repoDir, from, to }) {
  const r = await run(['rev-list', `${from}..${to}`], repoDir);
  return new Set(r.code === 0 ? r.stdout.split(/\r?\n/).filter((h) => h !== '') : []);
}

// The files of a tree-ish (a tree id, or `<rev>:<dir>`): Map path relative to it -> { oid, mode }, in git's order. ''
// is no tree: nothing. null when git cannot read it (a folder absent at that revision, an unknown id) or when it is
// not an object id or HEAD.
async function treeEntries({ run, repoDir, treeish }) {
  if (treeish === '') {
    return new Map();
  }
  // only an object id or HEAD, with an optional path: never anything git could read as an option
  if (typeof treeish !== 'string' || !/^(HEAD|[0-9a-f]{40}([0-9a-f]{24})?)(:.+)?$/.test(treeish)) {
    return null;
  }
  // --full-tree: else git looks in the tree for the path of repoDir in a larger repository
  const r = await run(['ls-tree', '--full-tree', '-r', '-z', treeish], repoDir, undefined, { trim: false });
  if (r.code !== 0) {
    return null;
  }
  const modes = new Map();
  const oids = parseLsTree(r.stdout, modes);
  const out = new Map();
  for (const [rel, oid] of oids) {
    if (modes.get(rel) !== TREE_MODE) {
      out.set(rel, { oid, mode: modes.get(rel) });
    }
  }
  return out;
}

// The files of the folder dir of `git.tree` / `git.modes` (readGitData): Map path relative to dir -> { oid, mode }.
function skillFiles(tree, modes, dir) {
  const prefix = `${dir}/`;
  const out = new Map();
  for (const [p, oid] of tree) {
    if (p.startsWith(prefix) && modes.get(p) !== TREE_MODE) {
      out.set(p.slice(prefix.length), { oid, mode: modes.get(p) });
    }
  }
  return out;
}

// The sorted paths whose presence, object id or mode differ between two file maps (treeEntries, skillFiles).
function changedFiles(left, right) {
  const rels = new Set([...left.keys(), ...right.keys()]);
  return [...rels].filter((rel) => {
    const a = left.get(rel);
    const b = right.get(rel);
    return !a || !b || a.oid !== b.oid || a.mode !== b.mode;
  }).sort();
}

// A per-file override of a seen entry: { tree, oid, mode } with oid and mode both null (the file was absent) or both set.
function validOverride(o) {
  const id = (v) => typeof v === 'string' && HEX_ID.test(v);
  return !!o && typeof o === 'object' && !Array.isArray(o) && id(o.tree)
    && (o.oid === null || id(o.oid)) && (o.mode === null || (typeof o.mode === 'string' && /^\d{6}$/.test(o.mode)))
    && (o.oid === null) === (o.mode === null);
}

// Whether the seen entry of an item holds at least one valid per-file override (only a non-root skill is split in files).
function hasOverrides(entry, item) {
  const files = entry?.files;
  return item?.kind === 'skill' && !item.root
    && !!files && typeof files === 'object' && !Array.isArray(files) && Object.values(files).some(validOverride);
}

// The files of a skill that differ from what the user saw: Map rel -> { mark: 'new' | 'updated' | 'deleted', seenTree,
// oid, mode }, sorted by path. seen: treeEntries of the entry's oid (seenTree); head: skillFiles at HEAD; files: the
// entry's per-file overrides (one-by-one sightings), which may be missing or invalid. seenTree is '' for a new file,
// oid and mode are HEAD's (null for a deleted file).
function fileChanges({ seen, seenTree, head, files }) {
  const overrides = new Map();
  if (files && typeof files === 'object' && !Array.isArray(files)) {
    for (const [rel, o] of Object.entries(files)) {
      if (validOverride(o)) {
        overrides.set(rel, o);
      }
    }
  }
  const rels = [...new Set([...seen.keys(), ...head.keys(), ...overrides.keys()])].sort();
  const out = new Map();
  for (const rel of rels) {
    const o = overrides.get(rel);
    const before = o ? (o.oid === null ? undefined : { oid: o.oid, mode: o.mode }) : seen.get(rel);
    const tree = o ? o.tree : seenTree;
    const now = head.get(rel);
    if (!before && !now) {
      continue;
    }
    if (before && now && before.oid === now.oid && before.mode === now.mode) {
      continue;
    }
    if (!before) {
      out.set(rel, { mark: 'new', seenTree: '', oid: now.oid, mode: now.mode });
    } else if (!now) {
      out.set(rel, { mark: 'deleted', seenTree: tree, oid: null, mode: null });
    } else {
      out.set(rel, { mark: 'updated', seenTree: tree, oid: now.oid, mode: now.mode });
    }
  }
  return out;
}

// The entry after the user saw the files rels of a skill (changes: fileChanges; headTree: the skill's fingerprint at
// head). Every changed file seen: a plain entry again. Else the entry with its per-file overrides, one for each seen file.
function seeFiles({ entry, item, rels, changes, headTree, head }) {
  const seenRels = rels.filter((rel) => changes.has(rel));
  if ([...changes.keys()].every((rel) => seenRels.includes(rel))) {
    return entryOf(item, headTree, head);
  }
  const files = {};
  if (entry.files && typeof entry.files === 'object' && !Array.isArray(entry.files)) {
    for (const [rel, o] of Object.entries(entry.files)) {
      if (validOverride(o)) {
        files[rel] = o;
      }
    }
  }
  for (const rel of seenRels) {
    const c = changes.get(rel);
    files[rel] = { oid: c.oid, mode: c.mode, tree: headTree };
  }
  return { ...entry, files };
}

// ---- what to show of an item ---------------------------------------------------------------------------------------

// Whether a side of itemPairs has no file, as opposed to one that can't be read: the error of `git show` is the same for a
// commit that is gone.
async function isAbsent({ run, repoDir, rev, path: file }) {
  const whole = file.startsWith('./') ? [] : ['--full-tree'];
  const r = await run(['ls-tree', ...whole, '-z', rev, '--', file], repoDir);
  return r.code === 0 && r.stdout === '';
}

// The files of an item between two versions, for a diff: [{ rel, left, right }]. A side is { rev, path } (`server` too
// for an MCP server, `openCodeServer` for OpenCode's), or null when the file is absent there. rel: the path inside a skill, '' for an item that is one
// file. A path of a commit starts with ./, as git else takes it from the top of the repository, which can be a folder
// above repoDir; that of a tree is inside the tree. A revision of '' is an absent side. item, leftItem: { kind, name, path, root }, as leftItem was at leftRev.
async function itemPairs({ run, repoDir, item, leftItem = item, leftRev, rightRev }) {
  const side = async (rev, at) => {
    const file = `./${at.path}`;
    return !rev || await isAbsent({ run, repoDir, rev, path: file }) ? null
      : { rev, path: file, ...(at.kind === 'mcp' ? { server: at.name } : {}), ...(at.kind === 'openCodeServer' ? { openCodeServer: at.name } : {}) };
  };
  if (item.kind !== 'skill' || item.root || leftItem.root) {
    return [{ rel: '', left: await side(leftRev, leftItem), right: await side(rightRev, item) }];
  }
  const listed = async (rev, dir) => (await treeEntries({ run, repoDir, treeish: rev ? `${rev}:./${dir}` : '' })) || new Map();
  const [before, after] = await Promise.all([listed(leftRev, leftItem.path), listed(rightRev, item.path)]);
  return changedFiles(before, after).map((rel) => ({
    rel,
    left: before.has(rel) ? { rev: leftRev, path: `./${leftItem.path}/${rel}` } : null,
    right: after.has(rel) ? { rev: rightRev, path: `./${item.path}/${rel}` } : null,
  }));
}

// The same for files of an updated skill that the user has not seen (changes: fileChanges).
function pairsOfChanges(summary, item, changes) {
  return [...changes].map(([rel, c]) => ({
    rel,
    left: c.mark === 'new' ? null : { rev: c.seenTree, path: rel },
    right: c.mark === 'deleted' ? null : { rev: summary.git.head, path: `./${item.path}/${rel}` },
  }));
}

// What changed in a marked or removed item since the user last saw it. entry: the item with its `verb`.
async function seenPairs({ run, repoDir, summary, entry }) {
  const changes = entry.verb === 'updated' ? summary.files?.get(entry.id) : undefined;
  if (changes) {
    return pairsOfChanges(summary, entry, changes);
  }
  const seen = entry.verb === 'new' ? undefined : summary.record.items[entry.id];
  return itemPairs({
    run,
    repoDir,
    item: entry,
    leftItem: seen && withRoot({ kind: seen.kind, path: seen.seenPath ?? seen.path, name: seen.seenName ?? seen.name }, seen),
    leftRev: seen?.commit || '',
    rightRev: entry.verb === 'removed' ? '' : summary.git.head,
  });
}

// What the last commit that touched an item changed in it, or in the file rel of a skill, with that file's commit; null
// when no commit is known.
async function lastChangePairs({ run, repoDir, summary, item, rel = '', commit = summary.last.get(item.id) }) {
  if (!commit) {
    return null;
  }
  const parent = await run(['rev-parse', `${commit.hash}^`], repoDir);
  const pairs = await itemPairs({
    run, repoDir, item: rel ? { kind: 'file', path: `${item.path}/${rel}` } : item,
    leftRev: parent.code === 0 ? parent.stdout : '', rightRev: summary.git.head,
  });
  return rel ? pairs.map((p) => ({ ...p, rel })) : pairs;
}

module.exports = {
  parseLsTree,
  parseLog,
  parseIdent,
  withRoot,
  itemPath,
  pluginPath,
  updateItems,
  serverEntry,
  serverText,
  fingerprints,
  mcpFilesOf,
  removalPaths,
  lastChanges,
  resolveMcpChanges,
  baselineRecord,
  computeMarks,
  entryOf,
  markSeen,
  mergeSeen,
  readSeen,
  writeSeen,
  updateSeen,
  readSummary,
  acknowledge,
  seenChanges,
  seenFileChanges,
  approvedChanges,
  noticeEntries,
  noticeText,
  noticeMessage,
  ago,
  shortDate,
  lastLine,
  readHead,
  readGitData,
  rangeHashes,
  treeEntries,
  skillFiles,
  changedFiles,
  fileChanges,
  seeFiles,
  pairsOfChanges,
  seenPairs,
  lastChangePairs,
  isAbsent,
};
