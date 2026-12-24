'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { removeTree, caseInsensitive, writeFileAtomic } = require('./fsUtil');
const { withLockSync: defaultWithLockSync } = require('./lock');
const { UNRESOLVED, decideFile, decideLeftOut, decideGenerated, pendingProjectionEdit } = require('./reconcile');
const { filterMcpJson } = require('./catalog');
const { linkError, linkOnDisk, linkOnPath } = require('./teamLinks');
const { DEFAULT_FILE, MANIFEST_FILES, withoutHooks, withoutDefaultHooks } = require('./hooks');

const MANIFEST = '.team-plugins-sync.json';
const COPY_NOTE = 'README.md';
const LOCKED_CODES = ['EBUSY', 'EPERM', 'EACCES'];
const SAVED_FILE = /^\.team-plugins-(?:conflict|displaced)-[0-9a-f]{40}$/;

// { files: Map(rel (with '/') -> full path of every file below dir, skipping .git folders), skipped: [{ rel, reason }],
// unreadable: [{ rel, code }] }.
// A link (a symlink or a junction: a junction reads as isSymbolicLink(), never isDirectory()) is never followed: it is
// left out of `files` and reported in `skipped` with `linkReason`. In a plugin folder only the folders where the team
// repository rule doesn't look can hold one (lib/teamLinks.js).
// A folder that can't be listed (any error, the start folder included: rel '') is reported in `unreadable` and its
// content is missing from `files`: a caller must decide nothing below it.
function listFiles(dir, linkReason = 'link in the partial copy') {
  const files = new Map();
  const skipped = [];
  const unreadable = [];
  const walk = (current, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (err) {
      unreadable.push({ rel, code: err.code || err.message });
      return;
    }
    for (const e of entries) {
      if (e.name === '.git') {
        continue;
      }
      const full = path.join(current, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        skipped.push({ rel: r, reason: linkReason });
      } else if (e.isDirectory()) {
        walk(full, r);
      } else {
        files.set(r, full);
      }
    }
  };
  walk(dir, '');
  return { files, skipped, unreadable };
}

// Is rel the folder u (rel '' = the whole start folder) or below it?
const belowFolder = (rel, u) => u === '' || rel === u || rel.startsWith(`${u}/`);

const lower = (rel) => rel.toLowerCase();
const identity = (rel) => rel;

// The folder of a partial copy that Cursor registers: the plugin's folder name below the holder folder.
function copyRootOf(plugin, holderDir) {
  return path.join(holderDir, plugin.folder || path.basename(plugin.dir));
}

// The folder name of a partial copy: plugin name and selection, not the files (the copy keeps its path while its files
// change, so an agent editing it keeps writing to a registered folder). The name part is the plugin name with every
// character other than a letter, digit, '.', '_' and '-' replaced by '_', at most 64 characters, so it is always one safe
// folder name; the hash (of the real name and the selection) keeps two names that clean up the same apart.
function suppressHooks(plugin, includedIds, hooksDisabled) {
  const id = `${plugin.name}/hooks`;
  return !includedIds.includes(id) && (hooksDisabled || plugin.hasHookConfig || plugin.children.some((c) => c.kind === 'hooks'));
}

function canonicalSource(dir) {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function legacyHolderName(plugin, includedIds, hooksDisabled = false, includeSource = true) {
  const marker = suppressHooks(plugin, includedIds, hooksDisabled) ? '\0hooks-disabled' : '';
  const branchMarker = plugin && plugin.projectBranch ? `\0branch:${plugin.projectBranch}` : '';
  const base = plugin && plugin.dir ? path.basename(plugin.dir) : '';
  const folderMarker = includeSource && plugin.folder && plugin.folder !== base ? `\0folder:${plugin.folder}` : '';
  const sourceMarker = includeSource && plugin.dir ? `\0source:${canonicalSource(plugin.dir)}` : '';
  const hash = crypto
    .createHash('sha1')
    .update(`${plugin.name}\n${[...includedIds].sort().join('\n')}${marker}${branchMarker}${folderMarker}${sourceMarker}`)
    .digest('hex')
    .slice(0, 12);
  const safe = plugin.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
  return `${safe}-${hash}`;
}

function holderName(plugin, includedIds, hooksDisabled = false) {
  if (!plugin.managed) {
    return legacyHolderName(plugin, includedIds, hooksDisabled);
  }
  const { enabled = [], disabled = [] } = plugin.copyOverrides || {};
  const folder = plugin.folder || path.basename(plugin.dir);
  const overrides = [[...new Set(enabled)].sort(), [...new Set(disabled)].sort()];
  const hash = sha1(JSON.stringify([plugin.name, canonicalSource(plugin.dir), folder, overrides])).slice(0, 12);
  const safe = plugin.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
  return `${safe}-${hash}`;
}

const tempName = (target) => `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

// Moves a 1.0.18 holder to its new name. Windows refuses while a window still on the old version has the plugin
// registered from it: the new holder then starts as a full copy, and that window keeps the old one.
function moveHolder(from, to) {
  try {
    fs.renameSync(from, to);
    return;
  } catch (err) {
    if (!LOCKED_CODES.includes(err.code)) {
      throw err;
    }
  }
  const tmp = tempName(to);
  try {
    fs.cpSync(from, tmp, { recursive: true });
    fs.renameSync(tmp, to);
  } catch (err) {
    removeTree(tmp);
    throw err;
  }
}

// Under the repository lock, move the matching 1.0.18 holder as a unit, including its record and pending edits.
function resolveHolderDir(filteredRoot, plugin, includedIds, hooksDisabled = false) {
  const canonical = path.join(filteredRoot, holderName(plugin, includedIds, hooksDisabled));
  if (fs.lstatSync(canonical, { throwIfNoEntry: false })) {
    return canonical;
  }
  // 1.0.18 could already be using a holder from before its source and folder markers were introduced.
  for (const includeSource of plugin.managed ? [true, false] : [false]) {
    const legacy = path.join(filteredRoot, legacyHolderName(plugin, includedIds, hooksDisabled, includeSource));
    if (
      legacy === canonical ||
      !fs.lstatSync(legacy, { throwIfNoEntry: false })?.isDirectory() ||
      !fs.lstatSync(copyRootOf(plugin, legacy), { throwIfNoEntry: false })?.isDirectory()
    ) {
      continue;
    }
    const m = readManifest(legacy, { strict: plugin.managed });
    const hasSource = typeof m?.source === 'string' && m.source !== '';
    const sameSource = hasSource && canonicalSource(m.source) === canonicalSource(plugin.dir);
    if (!plugin.managed) {
      return sameSource || (!hasSource && m?.version === 2) ? legacy : canonical;
    }
    if (sameSource) {
      moveHolder(legacy, canonical);
      break;
    }
  }
  return canonical;
}

const sha1 = (data) => crypto.createHash('sha1').update(data).digest('hex');

// What the selection does to the MCP files of the plugin (plugin.mcpFiles: file name -> its server names): `dropped`
// are the files whose every server is left out (never copied), `filtered` maps the files with some servers left out to
// the names to remove (the copy holds a generated version); the other files are normal files.
function mcpPlan(plugin, includedIds) {
  const included = new Set(includedIds);
  const left = new Set(plugin.children.filter((c) => c.kind === 'mcp' && !included.has(c.id)).map((c) => c.name));
  const dropped = [];
  const filtered = new Map();
  for (const [fileName, names] of Object.entries(plugin.mcpFiles || {})) {
    const remove = names.filter((n) => left.has(n));
    if (remove.length === 0) {
      continue;
    }
    if (remove.length === names.length) {
      dropped.push(fileName);
    } else {
      filtered.set(fileName, remove);
    }
  }
  return { dropped, filtered };
}

// Owners of paths inside the plugin folder: each skill, rule, command and agent (MCP servers and hooks have none).
// A skill owns its folder, except a root skill which owns only SKILL.md; any other item owns its file.
function itemOwners(plugin, includedIds) {
  const included = new Set(includedIds);
  const owners = [];
  for (const c of plugin.children) {
    if (c.kind === 'mcp' || c.kind === 'hooks') {
      continue;
    }
    const file = path.relative(plugin.dir, c.file).split(path.sep).join('/');
    const target = c.kind === 'skill' && !c.root ? path.dirname(c.file) : c.file;
    const prefix = path.relative(plugin.dir, target).split(path.sep).join('/');
    owners.push({ prefix, file, selected: included.has(c.id) });
  }
  return owners;
}

// Content hashes by full path, so a sync reads only the files whose stat changed. A copy keeps the source's mtime and
// ctime on Windows, so birthtime and ino are part of the key; two writes within one clock tick share their timestamps,
// so a file changed less than racyMs ago is never cached.
const hashCache = { racyMs: 2000, entries: new Map() };

function statKey(st) {
  return `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.birthtimeMs}:${st.ino}`;
}

function hashFile(full) {
  const key = path.resolve(full);
  let before = null;
  try {
    before = fs.statSync(full);
  } catch {
    // no caching: reading the file below reports the error as before
  }
  if (!before) {
    return crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex');
  }
  const beforeKey = statKey(before);
  const cached = hashCache.entries.get(key);
  if (cached && cached.stat === beforeKey) {
    return cached.hash;
  }
  const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex');
  let after = null;
  try {
    after = fs.statSync(full);
  } catch {
    // not cached
  }
  if (after && statKey(after) === beforeKey && Date.now() - Math.max(before.mtimeMs, before.ctimeMs) > hashCache.racyMs) {
    hashCache.entries.set(key, { stat: beforeKey, hash });
  } else {
    hashCache.entries.delete(key);
  }
  return hash;
}

function forget(full) {
  hashCache.entries.delete(path.resolve(full));
}

// The record of the last sync, <holderDir>/.team-plugins-sync.json:
//   v2: { version: 2, syncedAt, files: { rel: sha1 of the content at the last sync ("" = unknown, "unresolved" = a
//         conflict put back in place) }, conflicts: [rel],
//         foldCase?: true (the last sync compared paths without case: one side looks names up without case),
//         source?: absolute plugin folder, note?: filename in the holder,
//         folder?: registered child, projected?: { rel: generated hash or null if omitted },
//         saved?: { rel: conflict filename in the holder or null for a deletion },
//         executable?: [rel] (managed copies, not on Windows: the files with an executable bit at the last sync),
//         selection?: { ids, hooksDisabled } (managed copies: at least what the copy was built with, see builtWith) }
//   v1 (old): { syncedAt, files: [rel] }
// Returns the v2 fields other than syncedAt, { version: 1, syncedAt, list } or null (missing or damaged). Managed copies
// surface I/O errors.
function readManifest(holderDir, { strict = false } = {}) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(holderDir, MANIFEST), 'utf8'));
    if (m && m.version === 2 && m.files && typeof m.files === 'object' && !Array.isArray(m.files) && Array.isArray(m.conflicts)) {
      const { files, conflicts, source, note, folder, projected, saved, executable, selection } = m;
      const foldCase = m.foldCase === true;
      return { version: 2, files, conflicts, foldCase, source, note, folder, projected, saved, executable, selection };
    }
    if (m && typeof m.syncedAt === 'number' && Array.isArray(m.files)) {
      return { version: 1, syncedAt: m.syncedAt, list: m.files };
    }
  } catch (err) {
    // a JSON error has no code: a damaged record reads as missing
    if (strict && err.code && err.code !== 'ENOENT') {
      throw err;
    }
  }
  return null;
}

function sortedFiles(files) {
  return Object.fromEntries(Object.keys(files).sort().map((rel) => [rel, files[rel]]));
}

function writeManifest(
  holderDir, files, conflicts, { foldCase, source, note, folder, projected, saved, executable, selection },
) {
  const data = {
    version: 2,
    syncedAt: Date.now(),
    files: sortedFiles(files),
    conflicts: [...conflicts].sort(),
    ...(foldCase ? { foldCase: true } : {}),
    source,
    note,
    folder,
    projected: projected && sortedFiles(projected),
    saved: saved && sortedFiles(saved),
    executable: executable && [...executable].sort(),
    selection,
  };
  const target = path.join(holderDir, MANIFEST);
  const text = JSON.stringify(data);
  if (folder) {
    writeFileAtomic(target, text);
    return true;
  }
  return writeHolderText(target, text);
}

// What a managed copy was built with, { ids, hooksDisabled }, from its record: also right in a window that opens later.
// Never less than the copy holds, as a sync that adds an item notes it first. undefined for a record written by 1.1.0 or
// earlier, which has no selection; null without a usable record (missing, damaged, unreadable).
function builtWith(holderDir) {
  const m = readManifest(holderDir);
  if (m?.version !== 2) {
    return null;
  }
  return m.selection === undefined || Array.isArray(m.selection?.ids) ? m.selection : null;
}

// Atomic (writeFileAtomic): true when written, false when it failed.
function writeHolderText(target, text) {
  try {
    writeFileAtomic(target, text);
    return true;
  } catch {
    return false;
  }
}

function refreshCopyNote(holderDir, plugin, { source, note }, generated) {
  const name = plugin.pluginName || plugin.name;
  const repo = plugin.repo || path.basename(plugin.repoDir || path.dirname(source));
  const lines = [
    '# Editing this plugin copy',
    '',
    `The working copy of plugin \`${name}\` from team repository \`${repo}\` is in \`${path.basename(copyRootOf(plugin, holderDir))}\` beside this note.`,
    `Source plugin folder: \`${source}\``,
    '',
    'You can edit ordinary files directly in this copy. Edit each file in one place only.',
    'Ordinary edits sync both ways within about a second while Cursor is open.',
    'Edit missing items in the source. Keep scripts and supporting files inside the plugin.',
    'Use **Conflicts** in the Team Plugins view to resolve competing edits.',
    'For a managed clone, use **Local changes** and **Commit and push** in the Team Plugins view.',
    '',
  ];
  if (generated.length > 0) {
    lines.push(
      'Edit these generated files in the source. Local edits to them never sync back and may be overwritten.',
      '',
      ...generated.sort().map((rel) => `- \`${rel}\``),
      '',
    );
  }
  const text = lines.join('\n');
  const target = path.join(holderDir, note);
  try {
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(target, 'utf8') === text) {
      return true;
    }
  } catch {
    // Try publishing a new note even if the existing one could not be read.
  }
  return writeHolderText(target, text);
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  forget(to);
}

const isExecutable = (file) => (fs.statSync(file).mode & 0o111) !== 0;

function writeText(to, text) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, text);
  forget(to);
}

function projectionError(rel, reason) {
  return Object.assign(new Error(`cannot prepare plugin copy${rel ? ` at ${rel}` : ''} (${reason})`), { code: 'EPROJECTION' });
}

// Store edits alongside the registered tree. The content-addressed name allows a retry to reuse its backup and
// keeps different edits separate. A null record denotes a saved deletion with no file to read.
function savedFile(holderDir, rel, name) {
  if (name !== null && (typeof name !== 'string' || !SAVED_FILE.test(name))) {
    throw new Error(`invalid saved edit for ${rel}`);
  }
  const file = path.join(holderDir, name ?? `.team-plugins-deletion-${sha1(rel)}`);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (name === null ? Boolean(st) : !st?.isFile()) {
    throw new Error(`cannot read the saved edit of ${rel} at ${file}`);
  }
  return file;
}

function saveEdit(holderDir, rel, file, hash, kind) {
  const content = fs.readFileSync(file);
  if (sha1(content) !== hash) {
    throw projectionError(rel, 'copy changed while saving the edit');
  }
  const name = `.team-plugins-${kind}-${sha1(JSON.stringify([rel, hash]))}`;
  const target = path.join(holderDir, name);
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile() || hashFile(target) !== hash) {
      throw projectionError(rel, `saved edit already exists at ${target}`);
    }
  } else {
    writeFileAtomic(target, content);
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(target, fs.statSync(file).mode & 0o777);
  }
  return name;
}

const MCP_LEFT_OUT = 'MCP servers left out of the selection: an edit in the copy never reaches the repository';

// Deletes a file and the folders it leaves empty, up to but excluding root.
function deleteFile(file, root) {
  fs.rmSync(file, { force: true });
  forget(file);
  let dir = path.dirname(file);
  const stop = path.resolve(root);
  while (path.resolve(dir) !== stop && path.resolve(dir).startsWith(stop + path.sep)) {
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) {
        break; // a link folder is never removed
      }
      if (fs.readdirSync(dir).length > 0) {
        break;
      }
      fs.rmdirSync(dir);
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

// Renames `from` to `to` (paths that differ only in case) through an intermediate name: a direct rename may be a no-op
// or fail on Windows.
function renameCase(from, to) {
  const mid = `${from}.team-plugins-case-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.renameSync(from, mid);
  try {
    fs.renameSync(mid, to);
  } catch (err) {
    try {
      fs.renameSync(mid, from);
    } catch {
      // the first error is the one to report
    }
    throw err;
  }
  forget(from);
  forget(to);
}

// Makes the on-disk spelling of the existing path `wantRel` below `root` equal `wantRel`, part by part from the top.
// Returns true when something was renamed; throws when a part can't be found or renamed.
function alignSpelling(root, wantRel) {
  const parts = wantRel.split('/');
  let renamed = false;
  for (let i = 0; i < parts.length; i++) {
    const dir = path.join(root, ...parts.slice(0, i));
    const matches = fs.readdirSync(dir).filter((n) => n.toLowerCase() === parts[i].toLowerCase());
    if (matches.length !== 1) {
      throw new Error(`cannot find ${parts.slice(0, i + 1).join('/')}`);
    }
    if (matches[0] !== parts[i]) {
      renameCase(path.join(dir, matches[0]), path.join(dir, parts[i]));
      renamed = true;
    }
  }
  return renamed;
}

const DUPLICATE_CASE = 'another file has the same name in another case: left out';
const byRel = (a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

// What a selection does to the paths of a plugin: its MCP plan, its hook file, its owners and `excluded(rel)`, whether the
// selection leaves a path out. `keyOf`: how two paths are compared.
function selectionRules(plugin, includedIds, insensitiveSource, keyOf) {
  const plan = mcpPlan(plugin, includedIds);
  const hooks = plugin.children.find((c) => c.kind === 'hooks' && includedIds.includes(c.id));
  const hookFile = hooks && path.relative(plugin.dir, hooks.file).split(path.sep).join('/');
  const owners = itemOwners(plugin, includedIds);
  const selectedOwners = owners.filter((o) => o.selected);
  const sourceKeyOf = insensitiveSource ? lower : identity;
  const selectedHookFile = (rel) => hookFile && sourceKeyOf(hookFile) === sourceKeyOf(rel);
  for (const fileName of plan.dropped) {
    if (selectedHookFile(fileName) || selectedOwners.some((o) => sourceKeyOf(o.file) === sourceKeyOf(fileName))) {
      // A custom hook config or declared rule can also hold MCP servers. Filter the servers while retaining the file.
      plan.filtered.set(fileName, plugin.mcpFiles[fileName]);
    }
  }
  const activeMcpFiles = Object.keys(plugin.mcpFiles || {}).filter((name) => !plan.dropped.includes(name));
  // Most specific owner wins: a selected item's own file is never excluded; else the longest matching owner prefix
  // decides (folded case matches an unselected prefix only when no selected prefix shares its folded key, so a
  // case-sensitive repository holding both `skills/UP` and `skills/up` matches each by its exact spelling).
  const excluded = (rel) => {
    if (selectedHookFile(rel) || activeMcpFiles.some((name) => keyOf(name) === keyOf(rel))) {
      return false;
    }
    if (selectedOwners.some((o) => rel === o.file)) {
      return false;
    }
    const k = keyOf(rel);
    let best = null;
    for (const o of owners) {
      const exact = rel === o.prefix || rel.startsWith(`${o.prefix}/`);
      let folded = false;
      if (!exact) {
        const kp = keyOf(o.prefix);
        if ((k === kp || k.startsWith(`${kp}/`)) && (o.selected || !selectedOwners.some((y) => keyOf(y.prefix) === kp))) {
          folded = true;
        }
      }
      if (!exact && !folded) {
        continue;
      }
      if (
        !best ||
        o.prefix.length > best.owner.prefix.length ||
        (o.prefix.length === best.owner.prefix.length &&
          ((exact && !best.exact) || (exact === best.exact && o.selected && !best.owner.selected)))
      ) {
        best = { owner: o, exact };
      }
    }
    if (best) {
      return !best.owner.selected;
    }
    return plan.dropped.some((x) => {
      if (rel === x || rel.startsWith(`${x}/`)) {
        return true;
      }
      const kx = keyOf(x);
      return k === kx || k.startsWith(`${kx}/`);
    });
  };
  return { plan, hookFile, owners, selectedOwners, sourceKeyOf, excluded };
}

// Keeps the partial copy <holderDir>/<plugin folder> and the plugin folder of the repository in step both ways, so an
// edit made in the copy (where Cursor registered the plugin) reaches the repository. Decides by content: the record
// holds the hash of each file at the last sync (the base); a file changed on one side only goes to the other, a file
// changed on both sides is a conflict and neither side is touched. Returns the copy root (the path to register), what
// was done: [{ action: 'toCopy' | 'toSource' | 'deletedInCopy' | 'deletedInSource', rel }], the conflicts:
// [{ rel, source, copy }] (either path may not exist: a deletion on one side) and what was left out of the sync:
// [{ rel, reason }] (links, which are never followed, folders it can't list, with `unreadable: true`, and files
// of the copy below a skill or rule that is not in the selection, which never reach the repository; neither side of
// such a path is touched, and nothing below an unreadable folder is decided). An MCP file with some
// servers left out is generated in the copy (the repository's file without them) and only goes from the repository to
// the copy: an edit or deletion there never reaches the repository.
// On a case-insensitive filesystem (`caseInsensitive`) paths that differ only in case are one file: everything is
// compared by the lower-cased path, and a spelling that differs between the sides is carried by a rename (`renamedInSource`
// / `renamedInCopy` actions) in the direction the record tells (the side whose spelling differs from the record's was
// renamed), else reported in `notes`: [{ rel, reason }]. A conflict below a folder that was left out stays in the record.
// `held` (managed copies only): the paths of the scripts whose new version is not accepted yet (request 60). A held file is
// not created, and a change of the repository's file is not copied (neither side is touched and the record keeps its
// entry), nor is the executable bit; deletions, edits of the copy and conflicts are decided as for any file.
// A symbolic link in the plugin folder (lib/teamLinks.js) throws before anything is read or written: the plugin may
// have been read before the link appeared, and a write would go wherever it leads.
function syncCopy(plugin, includedIds, holderDir, hooksDisabled = false, held = new Set()) {
  const repo = plugin.repoDir || plugin.dir;
  // a folder that can't be listed is reported by listFiles below, and nothing below it is decided or written
  const link = linkOnDisk(repo, [path.relative(repo, plugin.dir).split(path.sep).join('/')], {
    skipUnlistable: true, local: plugin.managed !== true,
  });
  if (link !== null) {
    throw linkError(link);
  }
  const base = plugin.folder || path.basename(plugin.dir);
  const managed = plugin.managed === true;
  const trackModes = managed && process.platform !== 'win32';
  const copyRoot = copyRootOf(plugin, holderDir);
  const metadata = {
    source: path.resolve(plugin.dir),
    note: COPY_NOTE,
    selection: managed ? { ids: [...includedIds].sort(), hooksDisabled } : undefined,
  };
  const generated = [];
  const notes = [];
  const refreshNote = (dir) => {
    if (!refreshCopyNote(dir, plugin, metadata, generated)) {
      notes.push({ rel: '', reason: `could not write the partial copy editing note at ${path.join(holderDir, COPY_NOTE)}` });
    }
  };
  const noteSavedEdits = () => {
    for (const name of fs.readdirSync(holderDir).filter((n) => SAVED_FILE.test(n))) {
      notes.push({ rel: '', reason: `the sync record was lost; an edit saved earlier is at ${path.join(holderDir, name)}` });
    }
  };
  const suppress = suppressHooks(plugin, includedIds, hooksDisabled);
  const insensitiveSource = caseInsensitive(plugin.dir);
  let keyOf = identity; // set below, once the copy exists: where case does not count, paths are compared lower-cased
  const { plan, hookFile, owners, selectedOwners, sourceKeyOf, excluded } = selectionRules(
    plugin, includedIds, insensitiveSource, (rel) => keyOf(rel),
  );
  const heldRels = managed ? [...held] : [];
  const isHeld = (rel) => heldRels.length > 0 && heldRels.some((h) => keyOf(h) === keyOf(rel));
  const generate = (rel) => filterMcpJson(fs.readFileSync(path.join(plugin.dir, rel), 'utf8'), plan.filtered.get(rel));
  const defaultHook = (rel) => suppress && keyOf(rel) === keyOf(DEFAULT_FILE);
  const hookManifest = (rel) => suppress && MANIFEST_FILES.some((name) => keyOf(rel) === keyOf(name));
  const hookSource = (rel) => defaultHook(rel) || hookManifest(rel);
  // Managed copies only. undefined is ordinary (a hook file with nothing to strip too), null is omitted. When a file
  // carries both kinds, apply both filters to the same text.
  const projection = (rel, full, mcp) => {
    if (excluded(rel)) {
      return null;
    }
    if (!hookSource(rel) && !mcp) {
      return undefined;
    }
    if (!full) {
      return null;
    }
    const text = fs.readFileSync(full, 'utf8');
    const stripped = defaultHook(rel) ? withoutDefaultHooks(text) : hookManifest(rel) ? withoutHooks(text) : null;
    if (stripped === null && defaultHook(rel)) {
      return null;
    }
    if (mcp) {
      return filterMcpJson(stripped ?? text, plan.filtered.get(mcp));
    }
    return stripped === null || stripped === text ? undefined : stripped;
  };
  const source = () => {
    const listed = listFiles(plugin.dir, 'symbolic link');
    const excludedFiles = new Map();
    for (const [rel, full] of listed.files) {
      if (excluded(rel)) {
        excludedFiles.set(rel, full);
        listed.files.delete(rel);
      }
    }
    // no warning for the parts that are not selected
    const unreadable = listed.unreadable
      .filter(
        (u) =>
          !excluded(u.rel) ||
          (hookFile && belowFolder(keyOf(hookFile), keyOf(u.rel))) ||
          selectedOwners.some((o) => belowFolder(keyOf(o.prefix), keyOf(u.rel))),
      )
      .map((u) => ({ rel: u.rel, reason: `folder can't be read in the repository (${u.code})`, unreadable: true }));
    return { ...listed, excludedFiles, skipped: [...listed.skipped.filter((s) => !excluded(s.rel)), ...unreadable] };
  };

  let existingManifest = null;
  const holderStat = managed ? fs.lstatSync(holderDir, { throwIfNoEntry: false }) : null;
  if (holderStat && !holderStat.isDirectory()) {
    throw projectionError('', `invalid holder at ${holderDir}`);
  }
  const copyStat = managed && holderStat ? fs.lstatSync(copyRoot, { throwIfNoEntry: false }) : null;
  if (copyStat && !copyStat.isDirectory()) {
    throw projectionError('', `invalid plugin folder at ${copyRoot}`);
  }
  if (holderStat || (!managed && fs.existsSync(holderDir))) {
    existingManifest = readManifest(holderDir, { strict: managed });
    if (
      existingManifest &&
      typeof existingManifest.source === 'string' &&
      existingManifest.source !== '' &&
      canonicalSource(existingManifest.source) !== canonicalSource(plugin.dir)
    ) {
      const err = new Error(`partial copy holder belongs to another source (${existingManifest.source})`);
      err.code = 'ESOURCEMISMATCH';
      throw err;
    }
  }

  // only a missing copy folder is rebuilt: an unreadable record never deletes a copy that may hold unsynced edits
  if (!fs.existsSync(copyRoot)) {
    const emptyHolder = fs.existsSync(holderDir);
    if (emptyHolder) {
      const hasChildDir = fs
        .readdirSync(holderDir, { withFileTypes: true })
        .some((e) => e.isDirectory() && !(managed && e.name === base));
      if (hasChildDir) {
        throw new Error(`partial copy holder ${holderDir} already holds another copy`);
      }
      if (!managed) {
        removeTree(holderDir);
      }
    }
    fs.mkdirSync(path.dirname(holderDir), { recursive: true });
    const tmp = tempName(holderDir);
    fs.mkdirSync(path.join(tmp, base), { recursive: true });
    const firstFold = insensitiveSource || caseInsensitive(path.join(tmp, base));
    keyOf = firstFold ? lower : identity;
    const listed = source();
    if (managed && listed.unreadable.length) {
      removeTree(tmp);
      throw projectionError(listed.unreadable[0].rel, listed.unreadable[0].code);
    }
    // two source files that one copy file would hold (names that differ only in case): both are left out, as below
    const byLower = new Map();
    for (const rel of listed.files.keys()) {
      byLower.set(lower(rel), [...(byLower.get(lower(rel)) || []), rel]);
    }
    const dups = firstFold ? [...byLower.values()].filter((rels) => rels.length > 1).flat() : [];
    const filteredFirst = new Map([...plan.filtered.keys()].map((name) => [sourceKeyOf(name), name]));
    try {
      const hashes = Object.create(null);
      const projected = Object.create(null);
      for (const [rel, full] of listed.files) {
        if (dups.includes(rel) || isHeld(rel)) {
          continue;
        }
        const filteredMcp = filteredFirst.get(sourceKeyOf(rel));
        const target = path.join(tmp, base, rel);
        if (managed) {
          const wanted = projection(rel, full, filteredMcp);
          if (wanted === undefined) {
            copyFile(full, target);
          } else {
            projected[rel] = wanted === null ? null : sha1(wanted);
            if (wanted === null) {
              continue;
            }
            writeText(target, wanted);
            generated.push(rel);
          }
        } else {
          const stripDefault = defaultHook(rel);
          const text = hookSource(rel) ? fs.readFileSync(full, 'utf8') : null;
          const hookless = text === null ? null : (stripDefault ? withoutDefaultHooks : withoutHooks)(text);
          if (stripDefault && hookless === null) {
            continue;
          }
          // a default hook file with nothing to strip is an ordinary file
          if (hookless !== null && !(stripDefault && hookless === text)) {
            writeText(target, hookless);
            generated.push(rel);
          } else if (filteredMcp) {
            writeText(target, generate(filteredMcp));
            generated.push(rel);
          } else {
            copyFile(full, target);
          }
        }
        // A source change during the build goes to the copy on the next sync, never back to the source.
        hashes[rel] = hashFile(target);
      }
      const executable = trackModes ? Object.keys(hashes).filter((rel) => isExecutable(path.join(tmp, base, rel))) : undefined;
      // A managed holder that lost its plugin folder still holds the saved edits: only the folder is put back.
      const savedEdits = (managed && emptyHolder && existingManifest?.saved) || {};
      const record = [hashes, Object.keys(savedEdits), {
        foldCase: firstFold,
        ...metadata,
        ...(managed ? { folder: base, projected, saved: savedEdits, executable } : {}),
      }];
      if (managed && emptyHolder) {
        if (!existingManifest) {
          noteSavedEdits();
        }
        // The record first: the folder is then still missing after a failure, so the next sync builds it again. A new
        // folder with the old record would make a generated file look like an edit.
        writeManifest(holderDir, ...record);
        fs.renameSync(path.join(tmp, base), copyRoot);
      } else {
        writeManifest(tmp, ...record);
        refreshNote(tmp);
      }
    } catch (err) {
      removeTree(tmp);
      throw err;
    }
    if (managed && emptyHolder) {
      removeTree(tmp);
      generated.length = 0; // the sync below finds the saved edits again
    } else {
      try {
        fs.renameSync(tmp, holderDir);
        const skipped = [...listed.skipped, ...dups.map((rel) => ({ rel, reason: DUPLICATE_CASE }))].sort(byRel);
        return { copyRoot, actions: [], conflicts: [], skipped, notes };
      } catch (err) {
        removeTree(tmp);
        if (!fs.existsSync(copyRoot)) {
          throw err;
        }
        // another process built it meanwhile: whatever its record holds, the sync below copes
        generated.length = 0;
        notes.length = 0;
      }
    }
  }

  // Without a usable record every base is unknown: a file that differs between the sides becomes a conflict.
  const m = readManifest(holderDir, { strict: managed });
  if (managed && m?.folder && m.folder !== base) {
    throw projectionError('', `the holder at ${holderDir} belongs to another folder name (${m.folder})`);
  }
  if (managed && !m) {
    noteSavedEdits();
  }
  // Until this sync is done, the copy can hold what it was built with and what is ticked now. A damaged selection is
  // ignored, and replaced at the end of the sync.
  const before = Array.isArray(m?.selection?.ids) ? m.selection : undefined;
  const during = before && {
    ids: [...new Set([...before.ids, ...includedIds])].sort(),
    hooksDisabled: before.hooksDisabled && hooksDisabled,
  };
  if (before && JSON.stringify(during) !== JSON.stringify(before)) {
    writeManifest(holderDir, m.files, m.conflicts, { ...m, selection: during });
  }
  const insensitiveCopy = caseInsensitive(copyRoot);
  const fold = insensitiveSource || insensitiveCopy; // paths that differ only in case are one file
  const carry = insensitiveSource && insensitiveCopy; // a spelling may be carried by a rename
  keyOf = fold ? lower : identity;
  const filteredByKey = new Map([...plan.filtered.keys()].map((n) => [keyOf(n), n]));

  // Both sides as maps key -> { rel, full }, what was left out of the sync and the keys that two files of one side
  // share (possible on a case-sensitive side only: both are left out).
  let src;
  let excludedSource;
  let copy;
  let skipped;
  let isSkipped;
  let duplicateKeys;
  const dupSkipped = [];
  const scan = () => {
    const srcListed = source();
    const copyListed = listFiles(copyRoot);
    const unreadable = srcListed.unreadable[0] || copyListed.unreadable[0];
    if (managed && unreadable) {
      throw projectionError(unreadable.rel, unreadable.code);
    }
    if (managed) {
      const projectionPaths = [
        ...filteredByKey.keys(),
        ...owners.filter((o) => !o.selected).map((o) => keyOf(o.prefix)),
        ...(suppress ? [DEFAULT_FILE, ...MANIFEST_FILES].map(keyOf) : []),
      ];
      const blocked = copyListed.skipped.find(({ rel }) => excluded(rel) || hookSource(rel) ||
        projectionPaths.some((target) => belowFolder(target, keyOf(rel))));
      if (blocked) {
        throw projectionError(blocked.rel, blocked.reason);
      }
    }
    const copyUnreadable = copyListed.unreadable.map((u) => ({
      rel: u.rel,
      reason: `folder can't be read in the partial copy (${u.code})`,
      unreadable: true,
    }));
    const dupKeys = new Set();
    duplicateKeys = dupKeys;
    dupSkipped.length = 0;
    const toMap = (files) => {
      const map = new Map();
      const rels = new Map();
      for (const [rel, full] of files) {
        const k = keyOf(rel);
        if (map.has(k)) {
          dupKeys.add(k);
        } else {
          map.set(k, { rel, full });
        }
        rels.set(k, [...(rels.get(k) || []), rel]);
      }
      for (const k of dupKeys) {
        for (const rel of rels.get(k) || []) {
          if (!dupSkipped.some((d) => d.rel === rel)) {
            dupSkipped.push({ rel, reason: DUPLICATE_CASE });
          }
        }
      }
      return map;
    };
    src = toMap(srcListed.files);
    excludedSource = managed ? toMap(srcListed.excludedFiles) : null;
    copy = toMap(copyListed.files);
    const skippedByKey = new Map();
    for (const s of [...srcListed.skipped, ...copyListed.skipped, ...copyUnreadable]) {
      if (!skippedByKey.has(keyOf(s.rel))) {
        skippedByKey.set(keyOf(s.rel), s);
      }
    }
    skipped = [...skippedByKey.values()].sort(byRel);
    isSkipped = (key) => skipped.some((s) => belowFolder(key, keyOf(s.rel))) || dupKeys.has(key);
  };
  scan();

  // The record by key: { rel (its spelling), hash, ambiguous }. Two entries with one key (a record written where case
  // counted) keep the first rel in sorted order, an unknown hash unless both agree, and never decide a spelling.
  const baseOf = new Map();
  const addBase = (rel, hash) => {
    const k = keyOf(rel);
    const old = baseOf.get(k);
    if (!old) {
      baseOf.set(k, { rel, hash, ambiguous: false });
    } else {
      baseOf.set(k, { rel: old.rel, hash: old.hash === hash ? hash : '', ambiguous: old.ambiguous || old.rel !== rel });
    }
  };
  if (m && m.version === 2) {
    for (const rel of Object.keys(m.files).sort()) {
      addBase(rel, m.files[rel]);
    }
  } else if (m) {
    // v1 record: a file not modified since the last sync still has its synced content, any other has an unknown base
    for (const rel of m.list) {
      const entry = copy.get(keyOf(rel)) || src.get(keyOf(rel));
      if (entry) {
        addBase(rel, fs.statSync(entry.full).mtimeMs <= m.syncedAt ? hashFile(entry.full) : '');
      }
    }
  } else {
    for (const entry of [...src.values(), ...copy.values()]) {
      addBase(entry.rel, '');
    }
  }
  const oldConflicts = m && m.version === 2 ? m.conflicts : [];
  const oldConflictKeys = new Set(oldConflicts.map(keyOf));
  const oldProjectedKeys = new Set(Object.keys(m?.projected || {}).map(keyOf));

  const actions = [];
  const conflicts = [];
  const keptConflicts = [];
  const excludedSkipped = [];
  const newBase = Object.create(null);
  const oldExecutable = trackModes && m?.executable ? new Set(m.executable.map(keyOf)) : null;
  const executable = trackModes ? [] : undefined;
  // `file`: where the recorded content now is on both sides; without it the record keeps the executable bit it had.
  const setBase = (rel, hash, file) => {
    if (hash !== undefined) {
      newBase[rel] = hash;
      if (trackModes && (file ? isExecutable(file) : oldExecutable?.has(keyOf(rel)))) {
        executable.push(rel);
      }
    }
  };
  // Git tracks the executable bit, so a change of it alone is carried too: from the copy when only the copy's differs
  // from the last sync, else from the repository. Returns the action, or null when both sides agree.
  const syncExecutable = (key, sFile, cFile, heldPath) => {
    const source = isExecutable(sFile);
    if (source === isExecutable(cFile)) {
      return null;
    }
    const fromCopy = oldExecutable !== null && oldExecutable.has(key) === source;
    if (heldPath && !fromCopy) {
      return null; // a held file takes nothing from the repository, not even its mode
    }
    const [from, to] = fromCopy ? [cFile, sFile] : [sFile, cFile];
    fs.chmodSync(to, fs.statSync(from).mode & 0o777);
    return fromCopy ? 'toSource' : 'toCopy';
  };
  // Whether the copy file `cFile` is left out and still what the last sync wrote (hashed only when there is a baseline).
  const leftOut = (cFile, base) => decideLeftOut({ copy: cFile && base ? hashFile(cFile) : undefined, base }) === 'delete';

  // Spelling: a file or folder that is spelled differently on the two sides (a case-only rename on one of them) gets
  // the spelling of the side that was renamed, which the record tells (it holds the spelling of the last sync).
  let attempted = false;
  for (const key of [...src.keys()].sort()) {
    const s = src.get(key);
    const c = copy.get(key);
    if (!c || c.rel === s.rel || excluded(s.rel) || isSkipped(key) || filteredByKey.has(key) || hookSource(s.rel) ||
      oldProjectedKeys.has(key)) {
      continue;
    }
    const b = baseOf.get(key);
    const spelled = `spelled ${s.rel} in the repository and ${c.rel} in the partial copy: rename one of them so both match`;
    let toRoot = null;
    let want;
    let action;
    if (carry && b && !b.ambiguous && b.rel === s.rel) {
      [toRoot, want, action] = [plugin.dir, c.rel, 'renamedInSource'];
    } else if (carry && b && !b.ambiguous && b.rel === c.rel) {
      [toRoot, want, action] = [copyRoot, s.rel, 'renamedInCopy'];
    }
    if (!toRoot) {
      notes.push({ rel: c.rel, reason: spelled });
      continue;
    }
    attempted = true;
    try {
      if (alignSpelling(toRoot, want)) {
        actions.push({ action, rel: want });
      }
    } catch (err) {
      notes.push({
        rel: c.rel,
        reason: `spelled ${s.rel} in the repository: the rename to match failed (${err.code || err.message})`,
      });
    }
  }
  if (attempted) {
    scan();
  }

  const storedConflict = (key) => oldConflicts.find((x) => keyOf(x) === key);
  const keys = new Set([...src.keys(), ...copy.keys(), ...baseOf.keys(), ...oldConflictKeys]);
  const shownRel = (key) => (src.get(key) || copy.get(key) || baseOf.get(key) || {}).rel ?? storedConflict(key);
  const saved = Object.assign(Object.create(null), m?.saved);
  const projected = Object.create(null);
  const managedTasks = new Map();
  const putBack = []; // saved edits that went back into the copy: their files go once the record no longer names them
  if (managed) {
    const previous = new Map(Object.entries(m?.projected || {}).map(([rel, hash]) => [keyOf(rel), { rel, hash }]));
    if (m && !m.folder && m.note === COPY_NOTE) {
      // 1.0.18's editing note listed its generated paths. On migration those files remain one-way even if
      // the new catalog no longer describes the original projection.
      const note = path.join(holderDir, COPY_NOTE);
      if (fs.lstatSync(note, { throwIfNoEntry: false })?.isFile()) {
        const candidates = new Set([
          ...Object.keys(plugin.mcpFiles || {}), '.mcp.json', 'mcp.json', DEFAULT_FILE, ...MANIFEST_FILES,
        ].map(keyOf));
        for (const match of fs.readFileSync(note, 'utf8').matchAll(/^- `([^`\r\n]+)`\r?$/gm)) {
          const rel = match[1];
          const key = keyOf(rel);
          const entry = baseOf.get(key);
          if (candidates.has(key) && entry?.hash) {
            previous.set(key, { rel: entry.rel, hash: entry.hash });
          }
        }
      }
    }
    const savedByKey = new Map(Object.keys(saved).map((rel) => [keyOf(rel), rel]));
    // Publish the saved versions and one-way baselines before replacing any registered file. A retry can
    // then distinguish a partially applied projection from an ordinary copy edit or deletion.
    const checkpoint = Object.assign(Object.create(null), Object.fromEntries(
      [...previous.values()].map(({ rel, hash }) => [rel, hash]),
    ));
    const checkpointConflicts = new Set(oldConflicts);
    let checkpointNeeded = false;
    for (const key of new Set([...keys, ...previous.keys()])) {
      const prior = previous.get(key);
      const rel = shownRel(key) ?? prior.rel;
      const sEnt = src.get(key);
      const cEnt = copy.get(key);
      const b = baseOf.get(key)?.hash;
      const sFile = sEnt?.full || excludedSource.get(key)?.full;
      const cFile = cEnt?.full;
      if (duplicateKeys.has(key) && (excluded(rel) || hookSource(rel) || filteredByKey.has(key) || prior)) {
        throw projectionError(rel, DUPLICATE_CASE);
      }
      // A skipped hook or MCP file that must be filtered is a link in the repository only (one in the copy was refused
      // above): it counts as missing there, so the copy doesn't keep the hooks or servers that went off.
      if (isSkipped(key) && !excluded(rel) && !hookSource(rel) && !filteredByKey.has(key)) {
        if (prior) {
          projected[prior.rel] = prior.hash;
        }
        continue;
      }
      const wanted = projection(rel, sEnt?.full, filteredByKey.get(key));
      const savedRel = savedByKey.get(key);
      // a path with a saved edit stays here even without its repository file: as an ordinary path, a file written in the
      // copy would reach the repository while the conflict is still listed
      if (wanted === undefined && !prior && savedRel === undefined) {
        continue;
      }
      const c = cFile ? hashFile(cFile) : undefined;
      const s = sFile ? hashFile(sFile) : undefined;
      // An ordinary path again, whose edit was saved while it was left out, or that was written in the copy meanwhile:
      // that version goes back in place, as a conflict while it differs from the repository's.
      let held = null;
      if (wanted === undefined && sEnt) {
        if (savedRel !== undefined) {
          const file = savedFile(holderDir, savedRel, saved[savedRel]);
          held = { file, hash: saved[savedRel] === null ? undefined : hashFile(file) };
        } else if (prior?.hash === null && c !== undefined) {
          held = { file: null, hash: c };
        }
      }
      if (wanted === undefined && prior && sEnt && !held && isHeld(rel)) {
        // left out or generated until now, and an ordinary file whose new version waits for the user: it stays as it
        // is in the copy and in the record until it is released
        projected[prior.rel] = prior.hash;
        continue;
      }
      const expected = held ? held.hash : wanted === undefined ? s : wanted === null ? undefined : sha1(wanted);
      const becameProjected = !prior && wanted !== undefined;
      const appearedWhileOmitted = prior?.hash === null && c !== undefined && c !== expected;
      if (becameProjected || appearedWhileOmitted) {
        // after a lost record, a file that already holds the generated text is no edit
        const generatedBefore = b === '' && c !== undefined && c === expected;
        // once the edit is saved, the copy's file is only worth keeping when it was edited since
        if (!generatedBefore && pendingProjectionEdit({
          source: s,
          copy: c,
          base: appearedWhileOmitted ? undefined : b,
          conflict: oldConflictKeys.has(key) && savedRel === undefined,
        })) {
          if (!savedByKey.has(key)) {
            saved[rel] = cFile ? saveEdit(holderDir, rel, cFile, c, 'conflict') : null;
            savedByKey.set(key, rel);
            checkpointConflicts.add(storedConflict(key) ?? rel);
          } else if (cFile) {
            const name = saveEdit(holderDir, rel, cFile, c, 'displaced');
            notes.push({ rel, reason: `another copy edit was saved at ${path.join(holderDir, name)}` });
          }
        }
        if (prior && prior.rel !== rel) {
          delete checkpoint[prior.rel];
        }
        checkpoint[rel] = c ?? null;
        checkpointNeeded = true;
      } else if (cFile && c !== expected && c !== (prior ? prior.hash : b) && !(held && c === s)) {
        const name = saveEdit(holderDir, rel, cFile, c, 'displaced');
        const what = prior ? 'an edit of a generated file' : 'another copy edit';
        notes.push({ rel, reason: `${what} was saved at ${path.join(holderDir, name)}` });
      }
      if (wanted !== undefined) {
        projected[rel] = expected ?? null;
        if (wanted !== null) {
          generated.push(cEnt?.rel ?? rel);
        }
      }
      managedTasks.set(key, { rel, wanted, expected, c, s, cEnt, sEnt, held, savedRel });
    }
    if (checkpointNeeded) {
      writeManifest(holderDir, Object.fromEntries([...baseOf.values()].map(({ rel, hash }) => [rel, hash])), checkpointConflicts, {
        ...metadata,
        foldCase: fold,
        folder: base,
        projected: checkpoint,
        saved,
        executable: m?.executable,
        selection: during,
      });
    }
    for (const { rel, wanted, expected, c, s, cEnt, sEnt, held, savedRel } of managedTasks.values()) {
      const target = cEnt?.full ?? path.join(copyRoot, rel);
      if (c !== expected) {
        const actual = fs.lstatSync(target, { throwIfNoEntry: false });
        if (cEnt ? !actual?.isFile() || hashFile(target) !== c : actual) {
          throw projectionError(rel, 'copy changed while preparing the selection');
        }
        if (expected === undefined) {
          deleteFile(cEnt.full, copyRoot);
          actions.push({ action: 'deletedInCopy', rel });
        } else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          if (wanted === undefined) {
            const from = held?.file ?? sEnt.full;
            copyFile(from, target);
            if (process.platform !== 'win32') {
              fs.chmodSync(target, fs.statSync(from).mode & 0o777);
            }
            actions.push({ action: 'toCopy', rel });
            if (!held) {
              setBase(rel, hashFile(target), target);
              continue;
            }
          } else {
            writeFileAtomic(target, wanted);
            forget(target);
            actions.push({ action: 'toCopy', rel });
          }
        }
      }
      if (held) {
        // the held version is back in place: a conflict while it differs from the repository's, never a base that
        // lets one side overwrite the other
        const conflicting = held.hash !== s;
        setBase(rel, conflicting ? UNRESOLVED : s, conflicting ? undefined : sEnt.full);
        if (conflicting) {
          conflicts.push({ rel, source: sEnt.full, copy: target });
        }
        if (savedRel !== undefined) {
          delete saved[savedRel];
          if (held.hash !== undefined) {
            putBack.push(held.file);
          }
        }
        continue;
      }
      setBase(rel, expected);
    }
  }
  for (const key of [...keys].sort((a, b) => byRel({ rel: shownRel(a) }, { rel: shownRel(b) }))) {
    if (managedTasks.has(key)) {
      continue;
    }
    const sEnt = src.get(key);
    const cEnt = copy.get(key);
    const baseEnt = baseOf.get(key);
    const sFile = sEnt && sEnt.full;
    const cFile = cEnt && cEnt.full;
    const rel = shownRel(key);
    if (excluded(rel)) {
      // The selection leaves this path out. Never write it back to the repository.
      if (cFile) {
        const eb = baseEnt ? baseEnt.hash : undefined;
        if (leftOut(cFile, eb)) {
          deleteFile(cFile, copyRoot); // synced earlier, unchanged since: the repository keeps it, the copy drops it
          actions.push({ action: 'deletedInCopy', rel: cEnt.rel });
        } else {
          excludedSkipped.push({ rel: cEnt.rel, reason: 'not in the selection: never copied to the repository' });
        }
      }
      continue; // no record entry
    }
    if (isSkipped(key)) {
      // neither side is touched, and the record keeps what it had (a conflict too: a complete scan will judge it)
      if (baseEnt) {
        setBase(baseEnt.rel, baseEnt.hash);
      }
      if (oldConflictKeys.has(key)) {
        keptConflicts.push(storedConflict(key));
      }
      continue;
    }
    if (!managed && hookSource(rel)) {
      const stripDefault = defaultHook(rel);
      const sourceText = sFile ? fs.readFileSync(sFile, 'utf8') : null;
      const hookless = sourceText === null ? null : (stripDefault ? withoutDefaultHooks : withoutHooks)(sourceText);
      const copyText = cFile ? fs.readFileSync(cFile, 'utf8') : null;
      // a default hook file with nothing to strip is an ordinary file: an edit of it goes both ways
      const basis = sourceText ?? copyText;
      const ordinaryDefault = stripDefault && (basis === null || withoutDefaultHooks(basis) === basis);
      if (!ordinaryDefault && (stripDefault || hookless !== null || (copyText !== null && withoutHooks(copyText) !== null))) {
        const wanted = stripDefault ? hookless : hookless ?? sourceText;
        if (wanted === null && cFile) {
          deleteFile(cFile, copyRoot);
          actions.push({ action: 'deletedInCopy', rel: cEnt.rel });
        } else if (wanted !== null) {
          const target = cEnt ? cEnt.rel : sEnt.rel;
          if (wanted !== copyText) {
            writeText(path.join(copyRoot, target), wanted);
            actions.push({ action: 'toCopy', rel: target });
          }
          setBase(target, crypto.createHash('sha1').update(wanted).digest('hex'));
          if (hookless !== null) {
            generated.push(target);
          }
        }
        continue;
      }
    }
    if (filteredByKey.has(key)) {
      // generated in the copy, repository -> copy only; the copy's file is replaced only while it still is what was
      // last written (or is missing)
      const name = filteredByKey.get(key);
      const fb = baseEnt ? baseEnt.hash : undefined;
      const fc = cFile ? hashFile(cFile) : undefined;
      const keep = () => {
        excludedSkipped.push({ rel: name, reason: MCP_LEFT_OUT });
        setBase(name, fb);
      };
      if (!sFile) {
        if (cFile) {
          if (decideLeftOut({ copy: fc, base: fb }) === 'delete') {
            deleteFile(cFile, copyRoot);
            actions.push({ action: 'deletedInCopy', rel: name });
          } else {
            keep();
          }
        }
        continue;
      }
      const text = generate(name);
      const g = crypto.createHash('sha1').update(text).digest('hex');
      const target = cEnt ? cEnt.rel : name;
      const gen = decideGenerated({ generated: g, copy: fc, base: fb });
      if (gen.keep) {
        keep();
      } else {
        if (gen.write) {
          writeText(path.join(copyRoot, target), text);
          actions.push({ action: 'toCopy', rel: name });
        }
        setBase(name, gen.base);
      }
      generated.push(target);
      continue;
    }
    const s = sFile ? hashFile(sFile) : undefined;
    const c = cFile ? hashFile(cFile) : undefined;
    const b = baseEnt ? baseEnt.hash : undefined;
    // a new file is written in the other side's spelling; the record spells a path as the repository does
    const sPath = path.join(plugin.dir, sEnt ? sEnt.rel : cEnt ? cEnt.rel : rel);
    const cPath = path.join(copyRoot, cEnt ? cEnt.rel : sEnt ? sEnt.rel : rel);
    const recordRel = sEnt ? sEnt.rel : cEnt ? cEnt.rel : rel;
    const toCopy = () => {
      if (s !== undefined) {
        copyFile(sFile, cPath);
        actions.push({ action: 'toCopy', rel });
      } else {
        deleteFile(cFile, copyRoot);
        actions.push({ action: 'deletedInCopy', rel });
      }
      setBase(recordRel, s, sFile);
    };
    const toSource = () => {
      if (c !== undefined) {
        copyFile(cFile, sPath);
        actions.push({ action: 'toSource', rel });
      } else {
        deleteFile(sFile, plugin.dir);
        actions.push({ action: 'deletedInSource', rel });
      }
      setBase(recordRel, c, cFile);
    };
    const conflict = (keptBase) => {
      conflicts.push({ rel, source: sPath, copy: cPath });
      setBase(recordRel, keptBase);
    };
    // once a conflict is listed, deleting one side is not the user's choice of the other: an unknown base (`''`), or none
    // (a file added on both sides), would settle it
    const decision = decideFile({ source: s, copy: c, base: !b && oldConflictKeys.has(key) ? UNRESOLVED : b });
    if (decision.action === 'same') {
      const heldPath = isHeld(rel);
      const action = trackModes && sFile && cFile ? syncExecutable(key, sFile, cFile, heldPath) : null;
      if (action) {
        actions.push({ action, rel });
      }
      setBase(rel, decision.base, heldPath ? cFile : sFile);
    } else if (decision.action === 'toCopy') {
      if (s !== undefined && isHeld(rel)) {
        // neither side is touched, and the record keeps what it had
        if (baseEnt) {
          setBase(baseEnt.rel, baseEnt.hash);
        }
      } else {
        toCopy();
      }
    } else if (decision.action === 'toSource') {
      toSource();
    } else {
      conflict(decision.base);
    }
  }

  if (managed) {
    const currentByKey = new Map(conflicts.map((c) => [keyOf(c.rel), c]));
    for (const rel of Object.keys(saved)) {
      const srcPath = (src.get(keyOf(rel)) || excludedSource.get(keyOf(rel)))?.full ?? path.join(plugin.dir, rel);
      const version = { rel, source: srcPath, copy: savedFile(holderDir, rel, saved[rel]) };
      const current = currentByKey.get(keyOf(rel));
      if (current) {
        Object.assign(current, version);
      } else {
        conflicts.push(version);
      }
    }
  }
  const conflictRels = [...new Set([...conflicts.map((x) => x.rel), ...keptConflicts])].sort();
  const unchanged =
    m &&
    m.version === 2 &&
    JSON.stringify(sortedFiles(m.files)) === JSON.stringify(sortedFiles(newBase)) &&
    JSON.stringify([...m.conflicts].sort()) === JSON.stringify(conflictRels) &&
    m.foldCase === fold &&
    m.source === metadata.source &&
    m.note === metadata.note &&
    JSON.stringify(m.selection) === JSON.stringify(metadata.selection) &&
    (!managed || (
      m.folder === base &&
      JSON.stringify(sortedFiles(m.projected || {})) === JSON.stringify(sortedFiles(projected)) &&
      JSON.stringify(sortedFiles(m.saved || {})) === JSON.stringify(sortedFiles(saved)) &&
      JSON.stringify(m.executable) === JSON.stringify(executable?.sort())
    ));
  if (actions.length > 0 || !unchanged) {
    writeManifest(holderDir, newBase, conflictRels, {
      foldCase: fold,
      ...metadata,
      ...(managed ? { folder: base, projected, saved, executable } : {}),
    });
  }
  for (const file of putBack) {
    try {
      fs.rmSync(file, { force: true });
      forget(file);
    } catch {
      // a leftover only keeps the holder from cleanup
    }
  }
  refreshNote(holderDir);
  const allSkipped = [...skipped, ...dupSkipped, ...excludedSkipped].sort(byRel);
  return { copyRoot, actions, conflicts, skipped: allSkipped, notes: notes.sort(byRel) };
}

function checkConflictRel(rel) {
  if (typeof rel !== 'string' || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
    throw new Error('invalid conflict file');
  }
}

// The path of rel below root as it is on disk. Without `fold` it is rel joined to root. With it, each part is looked up
// without case; from the first part that is missing the rest is joined as given. A folder that can't be listed (any
// error but ENOENT/ENOTDIR), or two entries that match a part without case (a case-sensitive folder): throws, never
// guesses.
function findPath(root, rel, fold) {
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (!fold) {
    return path.join(root, ...parts);
  }
  let dir = root;
  for (let i = 0; i < parts.length; i++) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        return path.join(dir, ...parts.slice(i)); // not there: the rest is missing too
      }
      // a folder that can't be listed may hold the file under another spelling: never read it as missing
      throw new Error(`${parts.slice(0, i).join('/') || '.'} can't be read (${err.code || err.message})`);
    }
    const matches = names.filter((n) => lower(n) === lower(parts[i]));
    if (matches.length === 0) {
      return path.join(dir, ...parts.slice(i));
    }
    if (matches.length > 1) {
      // picking one (even the exact spelling) could miss the file under the other and read it as deleted
      throw new Error(`${parts.slice(0, i + 1).join('/')} matches several names that differ only in case`);
    }
    dir = path.join(dir, matches[0]);
  }
  return dir;
}

// Whether conflicts of this copy compare paths without case: as the last sync did (its record), or as either side
// looks names up now.
function conflictFold(plugin, holderDir, m) {
  return (m && m.foldCase) || caseInsensitive(plugin.dir) || caseInsensitive(copyRootOf(plugin, holderDir));
}

function savedRelOf(m, rel, fold) {
  const keyOf = fold ? lower : identity;
  return Object.keys(m?.saved || {}).find((other) => keyOf(other) === keyOf(rel));
}

// The actual paths of a conflicting file on both sides: { src, cp } (either may not exist).
function conflictPaths(plugin, holderDir, rel, fold, m) {
  if (m?.source && canonicalSource(m.source) !== canonicalSource(plugin.dir)) {
    throw new Error(`plugin copy holder belongs to another source (${m.source})`);
  }
  const src = findPath(plugin.dir, rel, fold);
  const link = linkOnPath(plugin.repoDir || plugin.dir, src);
  if (link !== null) {
    throw linkError(link);
  }
  const savedRel = savedRelOf(m, rel, fold);
  if (savedRel !== undefined) {
    return { src, cp: savedFile(holderDir, savedRel, m.saved[savedRel]) };
  }
  return { src, cp: findPath(copyRootOf(plugin, holderDir), rel, fold) };
}

function readCopyConflicts(plugin, holderDir) {
  const m = readManifest(holderDir, { strict: plugin.managed });
  if (m?.version !== 2) {
    return [];
  }
  const fold = conflictFold(plugin, holderDir, m);
  return m.conflicts.map((rel) => {
    checkConflictRel(rel);
    const { src, cp } = conflictPaths(plugin, holderDir, rel, fold, m);
    return { rel, source: src, copy: cp };
  });
}

// The two versions of a conflicting file as the user sees them: { source, copy }, each the sha1 (hex) of that side's
// file or null when it does not exist. Taken before the dialog and handed to resolveConflict, which applies the choice
// only if both still are what was shown. Each side's file is found as it is spelled on that side.
function conflictVersions(plugin, holderDir, rel) {
  checkConflictRel(rel);
  // only a file that is not there is a deletion: one that can't be read (access denied...) stops the choice
  const of = (file, side) => {
    try {
      return hashFile(file);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        return null;
      }
      throw new Error(`the ${side} version of ${rel} can't be read (${err.code || err.message})`);
    }
  };
  const m = readManifest(holderDir, { strict: plugin.managed });
  const fold = conflictFold(plugin, holderDir, m);
  const { src, cp } = conflictPaths(plugin, holderDir, rel, fold, m);
  const savedRel = savedRelOf(m, rel, fold);
  const copy = of(cp, plugin.managed ? 'plugin copy' : 'partial copy');
  if (savedRel !== undefined && m.saved[savedRel] !== null && copy === null) {
    throw new Error(`the saved copy of ${rel} disappeared`);
  }
  return { source: of(src, 'repository'), copy };
}

// Takes one side of a conflict found by syncCopy: keep 'source' (the repository's version) or 'copy' (the partial
// copy's). A side that does not exist (a deletion) is kept as a deletion. `shown` is what conflictVersions returned
// when the choice was offered: if the conflict is gone from the record (another window resolved it) or a side no longer
// has the version shown, nothing is written and { changed: true, rel } is returned. Otherwise returns { action, rel }.
function resolveConflict(plugin, holderDir, rel, keep, shown) {
  checkConflictRel(rel);
  if (keep !== 'source' && keep !== 'copy') {
    throw new Error('keep must be "source" or "copy"');
  }
  const isVersion = (v) => v === null || typeof v === 'string';
  if (!shown || typeof shown !== 'object' || !isVersion(shown.source) || !isVersion(shown.copy)) {
    throw new Error('the versions shown are missing');
  }
  const copyRoot = copyRootOf(plugin, holderDir);
  const m = readManifest(holderDir, { strict: plugin.managed });
  if (!m || m.version !== 2) {
    throw new Error('the partial copy has no sync record');
  }
  const fold = conflictFold(plugin, holderDir, m);
  const keyOf = fold ? lower : identity;
  const { src, cp } = conflictPaths(plugin, holderDir, rel, fold, m);
  if (!m.conflicts.some((x) => keyOf(x) === keyOf(rel))) {
    return { changed: true, rel };
  }
  const now = conflictVersions(plugin, holderDir, rel);
  if (now.source !== shown.source || now.copy !== shown.copy) {
    return { changed: true, rel };
  }
  const savedRel = savedRelOf(m, rel, fold);
  if (savedRel !== undefined) {
    let action = 'deletedInCopy';
    if (keep === 'copy') {
      if (now.copy !== null) {
        copyFile(cp, src);
        action = 'toSource';
      } else {
        if (now.source !== null) {
          deleteFile(src, plugin.dir);
        }
        action = 'deletedInSource';
      }
    }
    const saved = { ...m.saved };
    delete saved[savedRel];
    writeManifest(holderDir, m.files, m.conflicts.filter((x) => keyOf(x) !== keyOf(rel)), { ...m, saved });
    if (now.copy !== null) {
      fs.rmSync(cp, { force: true });
    }
    return { action, rel };
  }
  const [from, to, toRoot, copied, deleted] =
    keep === 'source'
      ? [src, cp, copyRoot, 'toCopy', 'deletedInCopy']
      : [cp, src, plugin.dir, 'toSource', 'deletedInSource'];
  let action;
  const files = {};
  for (const [k, v] of Object.entries(m.files)) {
    if (keyOf(k) !== keyOf(rel)) {
      files[k] = v;
    }
  }
  // decided from the versions just checked (`now`), never from a second look that could read an error as absence
  const [kept, replaced] = keep === 'source' ? [now.source, now.copy] : [now.copy, now.source];
  if (kept !== null) {
    copyFile(from, to);
    action = copied;
    files[rel] = kept;
  } else {
    if (replaced !== null) {
      deleteFile(to, toRoot);
    }
    action = deleted;
  }
  // the kept version came with its executable bit: an old one in the record would undo the next change of it
  const executable = m.executable && [
    ...m.executable.filter((x) => keyOf(x) !== keyOf(rel)),
    ...(kept !== null && isExecutable(to) ? [rel] : []),
  ];
  writeManifest(holderDir, files, m.conflicts.filter((x) => keyOf(x) !== keyOf(rel)), { ...m, executable });
  return { action, rel };
}

// Called after the repository was reset to the team version: the next syncCopy then takes the repository's side for
// every difference, except the conflicts, which stay conflicts (a copy version that never reached the repository is
// not lost). Nothing is deleted here: on Windows a folder Cursor watches cannot be removed (EPERM).
function markCopySynced(holderDir) {
  const m = readManifest(holderDir);
  const folder = m?.folder || (fs.existsSync(holderDir)
    ? fs.readdirSync(holderDir, { withFileTypes: true }).find((e) => e.isDirectory())?.name
    : null);
  if (!folder || path.basename(folder) !== folder || folder === '.' || folder === '..') {
    return false;
  }
  const conflicts = m && m.version === 2 ? m.conflicts : [];
  const old = m && m.version === 2 ? m.files : {};
  const copyFolder = path.join(holderDir, folder);
  if (!fs.lstatSync(copyFolder, { throwIfNoEntry: false })?.isDirectory()) {
    return false;
  }
  // as the last sync compared (the repository may look names up without case while the copy does not)
  const foldCase = (m && m.version === 2 && m.foldCase) || caseInsensitive(copyFolder);
  const keyOf = foldCase ? lower : identity;
  const listed = listFiles(copyFolder);
  const files = listed.files;
  const protectedKeys = new Set([...conflicts, ...Object.keys(m?.projected || {})].map(keyOf));
  const oldByKey = new Map(Object.keys(old).map((rel) => [keyOf(rel), rel]));
  const listedKeys = new Set([...files.keys()].map(keyOf));
  const newBase = {};
  const newKeys = new Set();
  const keep = (rel) => {
    newBase[rel] = old[rel];
    newKeys.add(keyOf(rel));
  };
  for (const [rel, full] of files) {
    const k = keyOf(rel);
    if (protectedKeys.has(k)) {
      // the record's own spelling stays, so the next sync still finds the entry
      if (oldByKey.has(k)) {
        keep(oldByKey.get(k));
      }
    } else {
      newBase[rel] = hashFile(full);
      newKeys.add(k);
    }
  }
  for (const k of protectedKeys) {
    if (!listedKeys.has(k) && !newKeys.has(k) && oldByKey.has(k)) {
      keep(oldByKey.get(k));
    }
  }
  // what is below a folder that can't be listed was not seen: its record entries stay
  for (const rel of Object.keys(old)) {
    if (!newKeys.has(keyOf(rel)) && listed.unreadable.some((u) => belowFolder(keyOf(rel), keyOf(u.rel)))) {
      keep(rel);
    }
  }
  const executable = m?.executable && [...files].filter(([, full]) => isExecutable(full)).map(([rel]) => rel);
  writeManifest(holderDir, newBase, conflicts, { ...m, foldCase, executable });
  return true;
}

const TEMP_BUILD_RE = /\.tmp-\d+-[0-9a-f]{8}$/;

function isTempBuildName(name) {
  return TEMP_BUILD_RE.test(name);
}

// An unregistered holder can still contain an edit made before shutdown or before migration. Check only holders
// already old enough to collect, and leave the holder alone when a complete comparison is unavailable.
function holderHasWork(holderDir, m) {
  const entries = fs.readdirSync(holderDir, { withFileTypes: true });
  if (entries.some((e) => SAVED_FILE.test(e.name))) {
    return true;
  }
  if (!m) {
    return entries.some((e) => e.name === MANIFEST || e.isDirectory()); // a plugin folder without its record
  }
  if (m.version !== 2 || m.conflicts.length || Object.keys(m.saved || {}).length > 0) {
    return true;
  }
  const dirs = entries.filter((e) => e.isDirectory());
  if (dirs.length !== 1 || (m.folder && dirs[0].name !== m.folder)) {
    return true;
  }
  const { files, unreadable, skipped } = listFiles(path.join(holderDir, dirs[0].name));
  if (unreadable.length || skipped.length || files.size !== Object.keys(m.files).length) {
    return true;
  }
  const executable = executableOf(m, identity);
  return [...files].some(
    ([rel, file]) => m.files[rel] !== hashFile(file) || (executable !== null && executable.has(rel) !== isExecutable(file)),
  );
}

// Whether the executable bit of a copy file differs from the last sync, which carries such a change too (syncCopy).
// executableOf is null for a record without the bits (a local partial copy, or Windows).
const executableOf = (m, keyOf) => (m.executable && process.platform !== 'win32' ? new Set(m.executable.map(keyOf)) : null);

// The files of a copy that differ from its last sync (edited, added, deleted, made executable or not), without the ones
// in conflict: [{ rel, copy }] sorted by rel, `copy` being the path in the copy (a deleted file's too): what no sync has
// taken to the repository. `folder`: the copy's folder in the holder, which the record of a local partial copy doesn't
// name. Throws when the copy can't be listed.
function unsentEdits(holderDir, folder) {
  const m = readManifest(holderDir, { strict: true });
  if (m?.version !== 2 || !(folder || m.folder)) {
    return [];
  }
  const copyRoot = path.join(holderDir, folder || m.folder);
  const listed = listFiles(copyRoot);
  if (listed.unreadable.length) {
    const { rel, code } = listed.unreadable[0];
    throw new Error(`${rel || 'the plugin folder'} can't be read (${code})`);
  }
  const keyOf = m.foldCase ? lower : identity;
  const conflictKeys = new Set(m.conflicts.map(keyOf));
  const recorded = new Map(Object.keys(m.files).sort().map((rel) => [keyOf(rel), { rel, hash: m.files[rel] }]));
  const executable = executableOf(m, keyOf);
  const edits = [];
  const seen = new Set();
  for (const [rel, full] of listed.files) {
    const key = keyOf(rel);
    seen.add(key);
    if (!conflictKeys.has(key) &&
      (recorded.get(key)?.hash !== hashFile(full) || (executable && executable.has(key) !== isExecutable(full)))) {
      edits.push({ rel, copy: full });
    }
  }
  for (const [key, { rel }] of recorded) {
    if (!seen.has(key) && !conflictKeys.has(key)) {
      edits.push({ rel, copy: path.join(copyRoot, rel) });
    }
  }
  return edits.sort(byRel);
}

// For a repository with a symbolic link (`link`: its error), where nothing is synced: an action on the repository is
// refused only for a copy that holds something not sent, which must reach it after the repair. A file that the copy's
// selection leaves out never reaches it, unless a sync recorded it (a new catalog can give its item another id, and the
// recorded selection then looks like it leaves the file out), and Python's caches are no work: neither counts. Returns the conflicts its
// record holds, read without looking at the repository; throws for unsent edits, and without a usable record, as nothing
// then tells whether the copy holds some.
function checkLinkedCopy({ plugin, ids, holder: holderDir, copyRoot }, link) {
  if (!fs.existsSync(copyRoot)) {
    return {};
  }
  const m = readManifest(holderDir, { strict: true });
  if (m?.version !== 2) {
    throw Object.assign(new Error(`the sync record of the copy is missing or damaged, so it may hold edits not sent. ${link.message}`), {
      code: 'ETEAMLINK',
    });
  }
  const keyOf = caseInsensitive(copyRoot) ? lower : identity;
  const { excluded } = selectionRules(plugin, builtWith(holderDir)?.ids ?? ids, keyOf === lower, keyOf);
  const synced = new Set(Object.keys(m.files).map(keyOf));
  const edits = unsentEdits(holderDir, path.basename(copyRoot))
    .filter(({ rel }) => (synced.has(keyOf(rel)) || !excluded(rel)) && !rel.split('/').includes('__pycache__'));
  if (edits.length > 0) {
    throw Object.assign(new Error(`${edits.map((e) => e.rel).join(', ')} edited in the copy and not sent. ${link.message}`), {
      code: 'ETEAMLINK',
    });
  }
  return { conflicts: m.conflicts };
}

function gcFiltered(filteredRoot, keepPaths, maxAgeMs = 24 * 60 * 60 * 1000, now = Date.now()) {
  let names;
  try {
    names = fs.readdirSync(filteredRoot);
  } catch {
    return [];
  }
  const keep = new Set(keepPaths.map((p) => path.resolve(p)));
  const removed = [];
  for (const name of names) {
    const full = path.join(filteredRoot, name);
    if (keep.has(path.resolve(full))) {
      continue;
    }
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      continue;
    }
    const age = now - stat.mtimeMs;
    if (age > maxAgeMs || (isTempBuildName(name) && age > 60 * 60 * 1000)) {
      try {
        // A temporary name holds no work: an unfinished build, or a holder checked below before it got that name.
        let target = full;
        if (!isTempBuildName(name)) {
          if (stat.isDirectory() && holderHasWork(full, readManifest(full, { strict: true }))) {
            continue;
          }
          if (statKey(fs.lstatSync(full)) !== statKey(stat)) {
            continue;
          }
          // Renamed first: a deletion that stops half-way must never leave a holder whose missing files a later
          // sync would read as deleted by the user.
          target = tempName(full);
          fs.renameSync(full, target);
        }
        removeTree(target);
        removed.push(full);
      } catch {
        // ignored
      }
    }
  }
  return removed;
}

function syncCopyLocked({
  lockFile,
  copyRoot,
  syncOne,
  keep,
  withLockSync = defaultWithLockSync,
  existsSync = fs.existsSync,
  lockedCodes = LOCKED_CODES,
}) {
  try {
    const locked = withLockSync(lockFile, syncOne);
    if (locked.kind === 'done') {
      return { path: locked.value, retry: '', retryApply: false, error: null };
    }
    if (existsSync(copyRoot)) {
      return { path: keep(), retry: 'another window holds the sync lock', retryApply: false, error: null };
    }
    return { path: null, retry: 'another window holds the sync lock', retryApply: true, error: null };
  } catch (err) {
    const retryable = lockedCodes.includes(err.code);
    if (err.code === 'ESOURCEMISMATCH' || !existsSync(copyRoot)) {
      return { path: null, retry: retryable ? err.code : '', retryApply: retryable, error: err };
    }
    return { path: keep(), retry: retryable ? err.code : '', retryApply: false, error: err };
  }
}

function createCopyRetry({
  delayMs,
  maxRetries,
  maxBackoffMs = 30 * 1000,
  onSync,
  onApply,
  log = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let timer = null;
  let retries = 0;
  let needsApply = false;
  let capLogged = false;

  function schedule(reason, { apply = false } = {}) {
    if (apply) {
      needsApply = true;
    }
    if (timer) {
      return;
    }
    let wait = delayMs;
    if (retries >= maxRetries) {
      if (!needsApply) {
        log(`partial-copy sync still failing after ${maxRetries} retries (${reason}): the next change retries it`);
        retries = 0;
        capLogged = false;
        return;
      }
      if (!capLogged) {
        capLogged = true;
        log(`partial-copy build still waiting after ${maxRetries} retries (${reason}): retrying with backoff`);
      }
      const over = retries - maxRetries;
      wait = Math.min(maxBackoffMs, delayMs * 2 ** Math.min(over + 1, 10));
    }
    retries++;
    timer = setTimer(() => {
      timer = null;
      (needsApply ? onApply : onSync)();
    }, wait);
  }

  function finishApply({ retry = '', retryApply = false } = {}) {
    if (retryApply) {
      schedule(retry || 'another window holds the sync lock', { apply: true });
    } else if (retry) {
      if (needsApply || capLogged) {
        retries = 0;
        capLogged = false;
      }
      needsApply = false;
      schedule(retry, { apply: false });
    } else {
      stop();
    }
  }

  function finishSync({ retry = '' } = {}) {
    if (retry) {
      schedule(retry, { apply: false });
    } else if (!needsApply) {
      retries = 0;
      capLogged = false;
    }
  }

  function stop() {
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
    retries = 0;
    needsApply = false;
    capLogged = false;
  }

  function pending() {
    return timer !== null;
  }

  return { schedule, finishApply, finishSync, stop, pending };
}

const FLUSH_SEVERITY = { ok: 0, conflict: 1, busy: 2, error: 3 };

function raiseStatus(repoResult, status) {
  if ((FLUSH_SEVERITY[status] || 0) > (FLUSH_SEVERITY[repoResult.status] || 0)) {
    repoResult.status = status;
  }
}

// Flushes copy entries per repository, isolating busy locks, errors, and conflicts to their own repository. The entries
// of a repository are flushed under one lock, so a check made for the first one holds for the others.
// entries: iterable of { plugin, ids, holder, hooksDisabled }; lockOf(entry) -> lockFile; syncOne(entry) -> syncCopy result.
function flushPartialEntries({ entries, lockOf, syncOne, withLockSync, lockedCodes = [] }) {
  const repos = new Map();
  let toSource = false;
  let retry = '';
  const getRepo = (repoKey) => {
    let r = repos.get(repoKey);
    if (!r) {
      r = { status: 'ok', toSource: false, plugins: [], conflicts: [], errors: [], busy: [] };
      repos.set(repoKey, r);
    }
    return r;
  };
  const groups = new Map(); // repository -> { lockFile, items: [{ pluginName, runSync }] }
  for (const entry of entries || []) {
    const repoKey = entry.plugin.repoKey;
    const repoResult = getRepo(repoKey);
    if (entry.plugin.managed) {
      repoResult.managed = true;
    }
    const pluginName = entry.plugin.pluginName || entry.plugin.name;
    if (!repoResult.plugins.includes(pluginName)) {
      repoResult.plugins.push(pluginName);
    }
    const runSync = () => {
      try {
        const res = syncOne(entry);
        if (res && res.toSource) {
          toSource = true;
          repoResult.toSource = true;
        }
        if (res && Array.isArray(res.conflicts) && res.conflicts.length > 0) {
          raiseStatus(repoResult, 'conflict');
          repoResult.conflicts.push({ plugin: pluginName, files: res.conflicts.map((c) => c.rel || c) });
        }
      } catch (err) {
        const code = (err && err.code) || '';
        const message = (err && err.message) || String(err);
        raiseStatus(repoResult, 'error');
        repoResult.errors.push({ plugin: pluginName, message, code });
        if (code && lockedCodes.includes(code)) {
          retry = retry || code;
        }
      }
    };
    if (!groups.has(repoKey)) {
      groups.set(repoKey, { lockFile: lockOf ? lockOf(entry) : '', items: [] });
    }
    groups.get(repoKey).items.push({ pluginName, runSync });
  }
  for (const [repoKey, { lockFile, items }] of groups) {
    const runAll = () => {
      for (const { runSync } of items) {
        runSync();
      }
    };
    if (!lockFile || !withLockSync) {
      runAll();
      continue;
    }
    const locked = withLockSync({ lockFile }, runAll);
    if (locked && locked.kind === 'busy') {
      const repoResult = getRepo(repoKey);
      raiseStatus(repoResult, 'busy');
      repoResult.busy.push(...new Set(items.map((i) => i.pluginName)));
      retry = retry || 'another window holds the sync lock';
    }
  }
  return { repos, toSource, retry };
}

function flushBlockMessage(repoResult, { action = 'continue', allowConflicts = false } = {}) {
  if (!repoResult || repoResult.status === 'ok') {
    return null;
  }
  if (allowConflicts && repoResult.status === 'conflict') {
    return null;
  }
  if (repoResult.status === 'busy') {
    const plugins = repoResult.busy.length > 0 ? repoResult.busy.join(', ') : repoResult.plugins.join(', ');
    return `Cannot ${action}: another Cursor window holds the sync lock for ${plugins}. Try again in a moment.`;
  }
  if (repoResult.status === 'error') {
    const plugins = [...new Set(repoResult.errors.map((e) => e.plugin))].join(', ') || repoResult.plugins.join(', ');
    const firstError = repoResult.errors[0] ? repoResult.errors[0].message : 'unknown error';
    return `Cannot ${action}: pending edits in ${plugins} could not be synced to the repository (${firstError}). Fix the issue and try again.`;
  }
  if (repoResult.status === 'conflict') {
    const plugins = [...new Set(repoResult.conflicts.map((c) => c.plugin))].join(', ') || repoResult.plugins.join(', ');
    const files = repoResult.conflicts.flatMap((c) => c.files || []);
    const listedFiles = files.length > 3 ? `${files.slice(0, 3).join(', ')} (+${files.length - 3} more)` : files.join(', ');
    const copy = repoResult.managed ? 'plugin copy' : 'partial-copy';
    return `Cannot ${action}: unresolved ${copy} conflicts in ${plugins} (${listedFiles}). Resolve them first.`;
  }
  return null;
}

module.exports = {
  holderName,
  legacyHolderName,
  resolveHolderDir,
  copyRootOf,
  builtWith,
  syncCopy,
  markCopySynced,
  resolveConflict,
  conflictVersions,
  readCopyConflicts,
  unsentEdits,
  checkLinkedCopy,
  gcFiltered,
  isTempBuildName,
  hashCache,
  syncCopyLocked,
  createCopyRetry,
  flushPartialEntries,
  flushBlockMessage,
};
