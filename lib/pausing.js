'use strict';

// Pausing (request 60): what a team update changed that runs code does not run until the user accepts it. The record of the
// accepted versions of one repository on this machine (<storage>/accepted/<key>.json), the decisions over the code a
// commit holds (lib/codeVersions.js), the user's own commits and the message texts. Pure logic and git readers (they
// take `run`, like lib/sync.js); never requires `vscode`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { headOf } = require('./checkout');
const { codeOf, keyAt, readCode } = require('./codeVersions');
const { writeFileAtomic } = require('./fsUtil');
const { agentKey, agentKeyStart, openCodeServerKeyStart, serverKeyStartOf } = require('./openCode');
const { withLockRetry } = require('./lock');
const { gitBlobOid } = require('./teamLinks');
const { parseIdent, parseLsTree } = require('./updates');

const RECORD_VERSION = 1;
const LOG_LIMIT = 500;
const ASKED_REPEAT_MS = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 5;
const ALL_KINDS = Object.freeze(['declared', 'mcp', 'hooks', 'script']);
const DEFAULT_KINDS = new Set(ALL_KINDS);
// `agent` and `openCodeServer` (an agent's and a server's OpenCode version) are paused only by a host that asks for them:
// Cursor runs its own files and passes no kinds.
const KNOWN_KINDS = new Set([...ALL_KINDS, 'agent', 'openCodeServer']);
// The keys of which only the last one accepted counts.
const ONE_VERSION = ['agent:', 'opencode-server:'];

// The kinds as a Set (all of them by default). An unknown one throws: it would match nothing, and nothing would pause.
function kindSet(kinds) {
  if (kinds === undefined || kinds === null) {
    return DEFAULT_KINDS;
  }
  const set = kinds instanceof Set ? kinds : new Set(kinds);
  for (const kind of set) {
    if (!KNOWN_KINDS.has(kind)) {
      throw new Error(`unknown kind of code to pause: ${kind}`);
    }
  }
  return set;
}

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// ---- the record --------------------------------------------------------------------------------------------------

// <storage>/accepted/<16 characters of the hash of the normalised URL>.json: one per repository, shared by its clones.
function recordFile(storage, normalized) {
  return path.join(storage, 'accepted', `${sha1(String(normalized)).slice(0, 16)}.json`);
}

const damagedRecord = () => ({ version: RECORD_VERSION, damaged: true, revision: 'damaged', accepted: {}, items: {} });

// null when the file is missing; a damaged or foreign file is a record that accepts nothing (everything that runs code
// pauses, and an accepting tick writes a good record); any other read error is thrown.
function readRecord(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  try {
    const record = JSON.parse(text);
    if (
      isObject(record) && record.version === RECORD_VERSION && typeof record.revision === 'string' &&
      isObject(record.accepted) && isObject(record.items)
    ) {
      return record;
    }
  } catch {
    // damaged
  }
  return damagedRecord();
}

// Writes the record unless the file already holds it (the folder is watched). Returns whether it wrote.
function writeRecord(file, record) {
  const { damaged: _damaged, ...clean } = record;
  const text = JSON.stringify(clean, null, 2);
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

// Reads the latest record, lets `fn` compute its replacement and publishes it under the record's lock. `fn` gets
// readRecord's result and returns the new record, or undefined to leave the file alone. Returns the record the file holds
// afterwards (null when there is none).
async function updateRecord(file, fn) {
  const locked = await withLockRetry({ lockFile: `${file}.lock`, attempts: 100, delayMs: 50 }, async () => {
    const current = readRecord(file);
    const next = await fn(current);
    if (next) {
      writeRecord(file, next);
      return next;
    }
    return current;
  });
  if (locked.kind !== 'done') {
    throw new Error('the record of accepted versions is busy in another window');
  }
  return locked.value;
}

// ---- components --------------------------------------------------------------------------------------------------

// How the record names an item or a script: its path, and an MCP server's name too (one file holds several servers).
const itemKey = (item) => (item.kind === 'mcp' ? `${item.path}#${item.name}` : item.path);

const isAccepted = (record, component) => !!record && has(record.accepted, component.key);
const unaccepted = (record, components) => components.filter((c) => !isAccepted(record, c));
const codeOfKeys = (components) => sha1(components.map((c) => c.key).sort().join('\n'));

// The scripts of a plugin that count for a host. For one that pauses agents or OpenCode's servers, their files are never also
// scripts: they are accepted as what they are, and a held one would keep an old file whose entries nobody accepted so.
const scriptsOf = (plugin, allowed) => {
  const others = [
    ...(allowed.has('agent') ? plugin.agentFiles || [] : []),
    ...(allowed.has('openCodeServer') ? plugin.serverFiles || [] : []),
  ];
  const openCode = allowed.has('agent') || allowed.has('openCodeServer');
  return plugin.scripts.filter((s) => (openCode || !s.openCodeOnly) && !others.includes(s.file));
};

// The items that count for a host: those of an allowed kind, and for one that pauses OpenCode's servers, each MCP server that
// has one, as that entry.
const itemsFor = (items, allowed) => items.flatMap((item) => [
  ...(allowed.has(item.kind) ? [item] : []),
  ...(item.openCode && allowed.has('openCodeServer') ? [{ ...item, path: item.openCode.path, own: item.openCode.own }] : []),
]);

// The servers, hook groups and scripts of `code` whose version is accepted: { <record key>: { commit, code } } (the MCP
// servers a plugin declares: by the path of its folder). commit: the commit `code` is of. kinds: optional iterable/Set
// of executable kinds the host loads (defaults to ALL_KINDS).
function acceptedItems(code, record, commit, kinds) {
  const allowed = kindSet(kinds);
  const entries = {};
  const note = (key, components) => {
    if (components.length > 0 && unaccepted(record, components).length === 0) {
      entries[key] = { commit, code: codeOfKeys(components) };
    }
  };
  for (const plugin of code.plugins) {
    for (const item of itemsFor(plugin.items, allowed)) {
      note(itemKey(item), item.own);
    }
    if (allowed.has('script')) {
      for (const script of scriptsOf(plugin, allowed)) {
        note(script.file, [script]);
      }
    }
    if (allowed.has('declared')) {
      note(plugin.path, plugin.whole);
    }
  }
  return entries;
}

function allKeys(code, kinds) {
  const allowed = kindSet(kinds);
  const hasDeclared = allowed.has('declared');
  const hasScript = allowed.has('script');
  return code.plugins.flatMap((p) => [
    ...(hasDeclared ? p.whole : []),
    ...(hasScript ? scriptsOf(p, allowed) : []),
    ...itemsFor(p.items, allowed).flatMap((i) => i.own),
  ].map((c) => c.key));
}

// The record of a repository that never had one on this machine: every component of every clone is accepted.
// clones: [{ cloneKey, commit, code }]. kinds: optional iterable/Set of executable kinds (defaults to ALL_KINDS).
function baselineRecord(clones, now = new Date(), kinds) {
  const allowed = kindSet(kinds);
  const accepted = {};
  for (const { code } of clones) {
    for (const key of allKeys(code, allowed)) {
      accepted[key] = now.toISOString();
    }
  }
  const record = { version: RECORD_VERSION, revision: crypto.randomUUID(), accepted, items: {} };
  for (const { cloneKey, commit, code } of clones) {
    record.items[cloneKey] = acceptedItems(code, record, commit, allowed);
  }
  return record;
}

// The record with `keys` accepted: { record, changed }. A damaged record is replaced by a good one. `revision` is new
// whenever `accepted` changes, and only then. Every accepted version of a server, hook or script stays accepted; of an
// agent or an OpenCode server only the last, so that a return to an older one asks again (lib/openCode.js).
function accepting(record, keys, now = new Date()) {
  const base = !record || record.damaged ? { version: RECORD_VERSION, revision: crypto.randomUUID(), accepted: {}, items: {} } : record;
  const fresh = [...new Set(keys)].filter((k) => !has(base.accepted, k));
  if (fresh.length === 0) {
    return { record: base, changed: base !== record };
  }
  const accepted = { ...base.accepted };
  for (const key of fresh) {
    if (ONE_VERSION.some((prefix) => key.startsWith(prefix))) {
      const file = key.slice(0, key.lastIndexOf(':') + 1);
      for (const old of Object.keys(accepted).filter((k) => k.startsWith(file))) {
        delete accepted[old];
      }
    }
    accepted[key] = now.toISOString();
  }
  return { record: { ...base, revision: crypto.randomUUID(), accepted }, changed: true };
}

// The record without the agents and OpenCode servers that `code` no longer has, or that OpenCode can't read there, for the
// kinds the host has: { record, changed }. One that comes back waits like a new one, even with the same text.
function endingVersions(record, code, allowed) {
  const items = code.plugins.flatMap((p) => p.items);
  const here = new Set([
    ...items.flatMap((i) => i.own).filter((c) => c.type === 'agent').map((c) => agentKeyStart(c.file)),
    ...items.flatMap((i) => i.openCode?.own || []).map((c) => openCodeServerKeyStart(c.file, c.name)),
  ]);
  // [the start of the keys, what that start is for an entry of `items`]
  const kinds = [
    ...(allowed.has('agent') ? [['agent:', agentKeyStart]] : []),
    ...(allowed.has('openCodeServer') ? [['opencode-server:', serverKeyStartOf]] : []),
  ];
  const startOf = (key) => key.slice(0, key.lastIndexOf(':') + 1);
  const gone = new Set(Object.keys(record.accepted)
    .filter((key) => kinds.some(([prefix]) => key.startsWith(prefix))).map(startOf).filter((start) => !here.has(start)));
  if (gone.size === 0) {
    return { record, changed: false };
  }
  const accepted = Object.fromEntries(Object.entries(record.accepted).filter(([key]) => !gone.has(startOf(key))));
  const kept = (clone) => Object.fromEntries(Object.entries(clone).filter(([key]) => !kinds.some(([, start]) => gone.has(start(key)))));
  const clones = Object.entries(record.items).map(([cloneKey, clone]) => [cloneKey, isObject(clone) ? kept(clone) : clone]);
  return {
    record: { ...record, revision: crypto.randomUUID(), accepted, items: Object.fromEntries(clones) },
    changed: true,
  };
}

// The record with this clone's `items` brought up to date for `code` (a commit): an entry is written only when it is
// missing or its code differs. { record, changed }.
function recordingItems(record, cloneKey, commit, code, kinds) {
  const wanted = acceptedItems(code, record, commit, kinds);
  const have = (record.items && record.items[cloneKey]) || {};
  const changes = Object.entries(wanted).filter(([key, entry]) => !has(have, key) || have[key].code !== entry.code);
  if (changes.length === 0) {
    return { record, changed: false };
  }
  const items = { ...record.items, [cloneKey]: { ...have, ...Object.fromEntries(changes) } };
  return { record: { ...record, items }, changed: true };
}

// ---- deciding ----------------------------------------------------------------------------------------------------

function isOn(e, item, id) {
  return e.included.has(id) && !(item.kind === 'hooks' && e.hooksDisabled);
}

// The path of a file of a plugin, relative to the plugin's folder. By the number of folders: the two paths can spell the plugin's
// folder differently (codeVersions.componentsOfPlugin).
const belowPlugin = (plugin, file) => (plugin.path === '' ? file : file.split('/').slice(plugin.path.split('/').length).join('/'));

// What is paused for a repository's `code` (the commit its clone is on), the `record` and the raw selection `eff`
// (selection.effective, before pauses; ids carry `prefix`, `<repo>:`): { paused: Map id -> { id, reason, whole, name,
// kind, path, plugin, pluginName, components }, held: Map plugin id -> Set of the paths (relative to the plugin's
// folder) of the scripts and agent files that must stay out of its copy, agents: Map plugin id -> Map of the agent
// files among them -> their path in the repository }. A script is an entry of its own (kind `script`, id
// `<plugin id>/script/<rel>`, with `rel` and `skill`, the id of the skill whose folder holds it or null): the copy keeps
// its last version, and the hooks, servers and skills that may run it stay on. A script of a skill that is off is not
// paused (the copy has no such folder), only held. cloneKey is not needed to decide: `items` only tells the wording.
function pausedItems({ code, record, eff, prefix, kinds }) {
  const allowed = kindSet(kinds);
  const hasScript = allowed.has('script');
  const hasDeclared = allowed.has('declared');
  const paused = new Map();
  const held = new Map();
  const agents = new Map();
  const known = (key) => !!record && Object.values(record.items || {}).some((clone) => isObject(clone) && has(clone, key));
  const reasonOf = (key) => (known(key) ? 'changed' : 'added');
  for (const plugin of code.plugins) {
    const pid = prefix + plugin.id;
    const e = eff.get(pid);
    if (!e || !e.active) {
      continue;
    }
    const scripts = hasScript ? unaccepted(record, scriptsOf(plugin, allowed)) : [];
    // every agent file but the accepted ones, also one that no agent uses: a copy without it can't take it for another's version
    const runs = new Set(plugin.items.filter((item) => item.kind === 'agent').flatMap((item) => item.own)
      .filter((c) => isAccepted(record, c)).map((c) => c.file));
    const agentFiles = allowed.has('agent') ? (plugin.agentFiles || []).filter((file) => !runs.has(file)) : [];
    if (agentFiles.length > 0) {
      agents.set(pid, new Map(agentFiles.map((file) => [belowPlugin(plugin, file), file])));
    }
    if (scripts.length > 0 || agentFiles.length > 0) {
      held.set(pid, new Set([...scripts.map((c) => c.file), ...agentFiles].map((file) => belowPlugin(plugin, file))));
    }
    const declared = hasDeclared ? unaccepted(record, plugin.whole) : [];
    if (declared.length > 0) {
      paused.set(pid, {
        id: pid, reason: reasonOf(plugin.path), whole: true, name: plugin.id, kind: 'plugin', path: plugin.path,
        plugin: pid, pluginName: plugin.id, components: declared,
      });
      continue; // nothing else of it is listed until the plugin is back
    }
    for (const item of itemsFor(plugin.items, allowed)) {
      const id = prefix + item.id;
      const components = isOn(e, item, id) ? unaccepted(record, item.own) : [];
      if (components.length > 0) {
        paused.set(id, {
          id, reason: reasonOf(itemKey(item)), whole: false, name: item.name, kind: item.kind, path: item.path,
          plugin: pid, pluginName: plugin.id, components,
        });
      }
    }
    for (const script of scripts) {
      const skill = script.skill ? prefix + script.skill : null;
      if (skill && !e.included.has(skill)) {
        continue;
      }
      const rel = belowPlugin(plugin, script.file);
      const id = `${pid}/script/${rel}`;
      paused.set(id, {
        id, reason: reasonOf(script.file), whole: false, name: path.posix.basename(rel), kind: 'script', path: script.file,
        rel, skill, plugin: pid, pluginName: plugin.id, components: [script],
      });
    }
  }
  return { paused, held, agents };
}

// The selection with the pauses applied, in the shape of selection.effective: a paused item leaves `included`, a paused
// hook group also sets `hooksDisabled`, `full` is false, `active` is false when nothing is left or the plugin is paused
// as a whole. A paused script or agent changes nothing here: its copy is held instead. Every entry keeps its values
// before the pauses in `raw`.
function applyPauses(eff, paused) {
  const byPlugin = new Map();
  for (const p of paused.values()) {
    if (p.kind !== 'script' && p.kind !== 'agent') {
      byPlugin.set(p.plugin, [...(byPlugin.get(p.plugin) || []), p]);
    }
  }
  const result = new Map();
  for (const [name, e] of eff) {
    const raw = e.raw || { active: e.active, full: e.full, included: e.included, hooksDisabled: e.hooksDisabled };
    const list = byPlugin.get(name);
    if (!list) {
      result.set(name, { ...e, raw });
    } else if (list.some((p) => p.whole)) {
      result.set(name, { ...e, raw, included: new Set(), full: false, active: false });
    } else {
      const gone = new Set(list.map((p) => p.id));
      const included = new Set([...e.included].filter((id) => !gone.has(id)));
      result.set(name, {
        ...e,
        raw,
        included,
        full: false,
        active: included.size > 0,
        hooksDisabled: e.hooksDisabled || list.some((p) => p.kind === 'hooks'),
      });
    }
  }
  return result;
}

// The components a tick turns on: the items below `ids` (a plugin id: all its items) that the raw selection `eff` (in Cursor
// what any project has on, as they share the record) doesn't include now, with the scripts in the folder of a skill turned on. A plugin that was off altogether also brings its
// declared MCP servers and its scripts outside skills, whichever of its rows is ticked. What is on already is left out,
// so what is paused stays paused.
function componentsToAccept({ code, eff, prefix, ids, kinds }) {
  const allowed = kindSet(kinds);
  const wanted = new Set(ids);
  const components = [];
  for (const plugin of code.plugins) {
    const pid = prefix + plugin.id;
    const e = eff.get(pid);
    const all = wanted.has(pid);
    const turnedOn = plugin.items.filter((item) => {
      const id = prefix + item.id;
      return (all || wanted.has(id)) && !(e && isOn(e, item, id));
    });
    components.push(...itemsFor(turnedOn, allowed).flatMap((item) => item.own));
    const skills = new Set(turnedOn.map((item) => item.id));
    const comesOn = !(e && e.active) && (all || turnedOn.length > 0);
    if (comesOn && allowed.has('declared')) {
      components.push(...plugin.whole);
    }
    if (allowed.has('script')) {
      components.push(...scriptsOf(plugin, allowed).filter((s) => (s.skill ? skills.has(s.skill) : comesOn)));
    }
  }
  return components;
}

// The keys of the code that the raw selection `eff` has on in `code`, its scripts included.
function keysOn({ code, eff, prefix, kinds }) {
  const allowed = kindSet(kinds);
  const keys = new Set();
  for (const plugin of code.plugins) {
    const e = eff.get(prefix + plugin.id);
    if (!e || !e.active) {
      continue;
    }
    const components = [
      ...(allowed.has('declared') ? plugin.whole : []),
      ...itemsFor(plugin.items, allowed).filter((item) => isOn(e, item, prefix + item.id)).flatMap((item) => item.own),
      ...(allowed.has('script') ? scriptsOf(plugin, allowed).filter((s) => !s.skill || e.included.has(prefix + s.skill)) : []),
    ];
    components.forEach((c) => keys.add(c.key));
  }
  return keys;
}

// The first code of the plugin or item `id` that was never accepted, on or off, as an entry for pauseName; null when there is
// none. A rename waits for it: the pause names the old id and path, so the code would run under the new ones. This is judged
// without any selection, since another project, or this one after a change of preset, can have it on.
function unreviewed({ code, record, prefix, id, kinds }) {
  const allowed = kindSet(kinds);
  for (const plugin of code.plugins) {
    const all = prefix + plugin.id === id;
    const entry = (kind, name) => ({ kind, name, whole: kind === 'plugin', pluginName: plugin.id });
    if (all && allowed.has('declared') && unaccepted(record, plugin.whole).length > 0) {
      return entry('plugin', plugin.id);
    }
    const item = itemsFor(plugin.items, allowed).find((i) => (all || prefix + i.id === id) && unaccepted(record, i.own).length > 0);
    if (item) {
      return entry(item.kind, item.name);
    }
    const script = unaccepted(record, scriptsOf(plugin, allowed)).find((s) => all || (s.skill && prefix + s.skill === id));
    if (script) {
      return entry('script', path.posix.basename(script.file));
    }
  }
  return null;
}

// The commit at which the record last saw the item `key` with everything accepted: this clone's, else another clone's,
// when git still has it. '' when there is none.
async function acceptedCommit({ run, repoDir, record, cloneKey, key }) {
  const clones = [record.items[cloneKey], ...Object.entries(record.items).filter(([k]) => k !== cloneKey).map(([, v]) => v)];
  for (const items of clones) {
    const entry = items && items[key];
    if (entry && typeof entry.commit === 'string' && entry.commit) {
      const r = await run(['cat-file', '-e', `${entry.commit}^{commit}`], repoDir);
      if (r.code === 0) {
        return entry.commit;
      }
    }
  }
  return '';
}

// ---- the accepted version of a file --------------------------------------------------------------------------------

// Whether the bytes of a script are an accepted version, wherever it is.
function isAcceptedScriptBytes(buf, record) {
  return ['sha1', 'sha256'].some((algo) => isAccepted(record, { key: `script:${gitBlobOid(buf, algo)}` }));
}

// The same for the text of an agent file. file: its path in the repository.
function isAcceptedAgentBytes(buf, file, record) {
  return isAccepted(record, { key: agentKey(file, buf.toString('utf8')) });
}

// A file as the commit that the record notes for it has it: { bytes, mode }, or null.
async function readRecordedBlob({ run, repoDir, record, cloneKey, repoRel }) {
  const clones = record && isObject(record.items) ? record.items : {};
  const commits = [clones[cloneKey], ...Object.values(clones)]
    .map((clone) => (isObject(clone) && has(clone, repoRel) ? clone[repoRel]?.commit : ''))
    .filter((commit) => /^[0-9a-f]{40,64}$/.test(commit));
  const git = (args) => run(args, repoDir, undefined, { trim: false, buffer: true });
  for (const commit of new Set(commits)) { // git may no longer have the first
    const listed = await git(['ls-tree', '-z', commit, '--', repoRel]);
    const match = listed.code === 0 && /^(\d+) blob ([0-9a-f]{40,64})\t/.exec(listed.stdout.toString('utf8'));
    const blob = match && await git(['cat-file', 'blob', match[2]]);
    if (blob && blob.code === 0) {
      return { bytes: blob.stdout, mode: match[1] };
    }
  }
  return null;
}

// The last accepted version of a held file of a plugin, whole, as { bytes, exec }: that of `current` (the file a host has
// now), else the last accepted one in git, else null. repoRel: its path in the repository. agent: it is held as an agent's
// file, else as a script.
async function acceptedVersion({ run, repoDir, record, cloneKey, repoRel, agent = false, current = '' }) {
  const accepted = (bytes) => (agent ? isAcceptedAgentBytes(bytes, repoRel, record) : isAcceptedScriptBytes(bytes, record));
  try {
    const stat = current ? fs.lstatSync(current) : null;
    const bytes = stat?.isFile() ? fs.readFileSync(current) : null;
    const exec = (stat?.mode & 0o111) !== 0;
    if (bytes && accepted(bytes)) {
      return { bytes, exec };
    }
  } catch {
    // not there, or damaged
  }
  const found = await readRecordedBlob({ run, repoDir, record, cloneKey, repoRel });
  return found && accepted(found.bytes) ? { bytes: found.bytes, exec: found.mode === '100755' } : null;
}

// The scripts that no plugin copy may get yet, whatever is on: a plugin that is off still has its copy, which would run them
// once it is back on. Map plugin id -> Map of their path in the plugin -> the accepted version to put in a copy that has none
// (acceptedVersion; read only for the plugins that are on), or null.
async function heldScripts({ run, repoDir, cloneKey, code, record, eff, prefix }) {
  const held = new Map();
  for (const plugin of code.plugins) {
    const pid = prefix + plugin.id;
    const files = new Map();
    for (const { file } of unaccepted(record, plugin.scripts)) {
      files.set(belowPlugin(plugin, file), eff.get(pid)?.active
        ? await acceptedVersion({ run, repoDir, record, cloneKey, repoRel: file })
        : null);
    }
    if (files.size > 0) {
      held.set(pid, files);
    }
  }
  return held;
}

// ---- the user's own commits --------------------------------------------------------------------------------------

const untrusted = new Set(); // not trusted answers, per repository, revisions, key, record and user

async function out(run, repoDir, args) {
  const r = await run(args, repoDir, undefined, { trim: false });
  if (r.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  }
  return r.stdout;
}

// The keys of the unaccepted `components` that only the user's own commits (author email `self`) brought into `revs`: every
// commit that changed the component since an accepted version must be theirs. A commit that touched another part of the
// file is skipped; one whose version is accepted ends that line of history (its own history of the file is behind it).
// `self` empty: none. At most 500 commits are read; more, or none, is not trusted.
async function trustOwn({ run, repoDir, revs, self, components, record }) {
  const trusted = new Set();
  if (!self) {
    return trusted;
  }
  const memo = new Map();
  const at = async (rev, component) => {
    const id = `${rev}\0${component.type}\0${component.file}\0${component.name || ''}`;
    if (!memo.has(id)) {
      memo.set(id, await keyAt({ run, repoDir, rev, component }));
    }
    return memo.get(id);
  };
  for (const component of new Map(components.map((c) => [c.key, c])).values()) {
    const remembered = [repoDir, revs.join(','), component.key, record && record.revision, self].join('\0');
    if (untrusted.has(remembered)) {
      continue;
    }
    if (await ownOnly({ run, repoDir, revs, self, component, record, at })) {
      trusted.add(component.key);
    } else {
      untrusted.add(remembered);
    }
  }
  return trusted;
}

// What `code` pauses once the user's own commits of `revs` count as accepted: { paused, trusted (their keys), record (with
// them accepted; not written) }. selfOf: reads the user's email, only when something is paused. Repeated while it finds
// own commits: a plugin paused as a whole hides its hooks and scripts until its declared servers are accepted. trustOwn
// gets the record as it was: the accepted copy has a new `revision` each time, which its memory of answers is kept by.
async function pausedBeyondOwn({ run, repoDir, revs, selfOf, code, record, eff, prefix, kinds }) {
  const allowed = kindSet(kinds);
  const trusted = new Set();
  let accepted = record;
  let { paused } = pausedItems({ code, record, eff, prefix, kinds: allowed });
  const self = paused.size > 0 ? await selfOf() : '';
  while (paused.size > 0) {
    const components = [...paused.values()].flatMap((p) => p.components);
    const found = await trustOwn({ run, repoDir, revs, self, components, record });
    if (found.size === 0) {
      break;
    }
    for (const key of found) {
      trusted.add(key);
    }
    accepted = accepting(record, [...trusted]).record;
    ({ paused } = pausedItems({ code, record: accepted, eff, prefix, kinds: allowed }));
  }
  return { paused, trusted: [...trusted], record: accepted };
}

async function ownOnly({ run, repoDir, revs, self, component, record, at }) {
  const files = component.files || [component.file]; // declared servers: the manifest and the files it reads; a converted agent: Cursor's file too
  const log = await out(run, repoDir, [
    'log', '--topo-order', '-n', String(LOG_LIMIT), '--format=%H%x00%P%x00%ae', ...revs.filter(Boolean), '--', ...files,
  ]);
  const commits = log.split(/\r?\n/).filter((line) => line !== '').map((line) => {
    const [hash, parents, email] = line.split('\0');
    return { hash, parents: parents ? parents.split(' ') : [], email: String(email || '').toLowerCase() };
  });
  if (commits.length === 0 || commits.length >= LOG_LIMIT) {
    return false;
  }
  const behind = new Set();
  let explained = false; // a commit read here gave the version in question: else its change came from somewhere else
  for (const commit of commits) {
    if (behind.has(commit.hash)) {
      continue;
    }
    const key = await at(commit.hash, component);
    explained ||= key === component.key;
    const parentKeys = commit.parents.length > 0 ? [] : [null]; // nothing before the first commit
    for (const parent of commit.parents) {
      parentKeys.push(await at(parent, component));
    }
    if (parentKeys.includes(key)) {
      continue; // it touched another part of the file
    }
    if (key !== null && isAccepted(record, { key })) {
      const own = await out(run, repoDir, ['rev-list', commit.hash, '--', ...files]);
      for (const hash of own.split(/\r?\n/).filter((h) => h !== '')) {
        behind.add(hash);
      }
      continue;
    }
    if (commit.email !== self) {
      return false;
    }
    if (commit.parents.length > 0 && parentKeys.every((k) => k === null) && (await movedFrom(run, repoDir, commit, component))) {
      return false; // the user moved somebody's file without changing it
    }
  }
  return explained;
}

// Whether the object the commit holds at the component's file is also somewhere in a parent's tree.
async function movedFrom(run, repoDir, commit, component) {
  const own = await out(run, repoDir, ['ls-tree', '-z', commit.hash, '--', component.file]);
  const oid = /^\d+ \w+ ([0-9a-f]+)\t/.exec(own.split('\0')[0] ?? '')?.[1];
  if (!oid) {
    return false;
  }
  for (const parent of commit.parents) {
    const tree = parseLsTree(await out(run, repoDir, ['ls-tree', '-r', '-z', parent]));
    if ([...tree.values()].includes(oid)) {
      return true;
    }
  }
  return false;
}

// ---- orchestration -----------------------------------------------------------------------------------------------

// The commit of what headOf read ('' for an empty repository).
function commitOf(checkout) {
  const m = /(?:^|\s)([0-9a-f]{40,64})$/.exec(String(checkout || ''));
  return m ? m[1] : '';
}

// The user's email in a clone ('' when git has none), lower case, as the update summary reads it.
async function selfOf(run, repoDir) {
  const r = await run(['var', 'GIT_AUTHOR_IDENT'], repoDir);
  return r.code === 0 ? parseIdent(r.stdout) : '';
}

// The code of a commit of a repository (in `repoDir`): the cache file, else git.
function codeAt({ run, repoDir, commit, cacheFile, workRoot }) {
  return readCode({
    file: cacheFile,
    commit,
    compute: async () => (await codeOf({ run, repoDir, rev: commit, workRoot })).code,
  });
}

// The record of a repository that has none on this machine: everything of every existing clone in `dirs` is accepted.
// A record that appeared meanwhile wins. Errors from `primaryDir` are thrown; non-primary errors are passed to
// `onCloneError(dir, err)`. checkout: what headOf read in `primaryDir` when the caller decided (default: read now); a
// commit that landed since is then not accepted. Returns `{ record, count }`.
async function writeBaseline({
  dirs, primaryDir, checkout, run, cacheFile, workRoot, recordFile: file, kinds, readHead = headOf, onCloneError,
}) {
  const allowed = kindSet(kinds);
  const uniqueDirs = new Set();
  if (primaryDir) {
    uniqueDirs.add(primaryDir);
  }
  for (const dir of dirs || []) {
    if (dir) {
      uniqueDirs.add(dir);
    }
  }
  const clones = [];
  for (const dir of uniqueDirs) {
    if (!fs.existsSync(path.join(dir, '.git'))) {
      continue;
    }
    try {
      const commit = commitOf(dir === primaryDir && checkout !== undefined ? checkout : readHead(dir));
      if (commit) {
        clones.push({ cloneKey: path.basename(dir), commit, code: await codeAt({ run, repoDir: dir, commit, cacheFile, workRoot }) });
      }
    } catch (err) {
      if (dir === primaryDir) {
        throw err;
      }
      if (onCloneError) {
        onCloneError(dir, err);
      }
    }
  }
  const record = await updateRecord(file, (current) => current || baselineRecord(clones, undefined, allowed));
  return { record, count: clones.length };
}

// Changes an existing record under its lock: fn(record) -> { record, changed }. It must exist. Returns what the file holds.
function changeRecord(file, fn) {
  return updateRecord(file, (current) => {
    if (!current) {
      throw new Error('the record of accepted versions is missing');
    }
    const r = fn(current);
    return r.changed ? r.record : undefined;
  });
}

// Reads the code of the commit a managed clone is on, the record of accepted versions (creating the baseline when it has
// none), forgets the agents and OpenCode servers that are gone, accepts what only the user's own commits brought and notes the clone's items. Returns `{ commit, code, record }`;
// an empty repository has no code, and the record is the file's (or null): pauseStateMatches compares its revision.
async function loadPauses({
  run, repoDir, cloneKey, checkout, cacheFile, workRoot, recordFile: file, rawEff, prefix,
  selfOf: readSelf, kinds, cachedCode, writeBaseline: createBaseline,
}) {
  const allowed = kindSet(kinds);
  const commit = commitOf(checkout);
  if (!commit) {
    return { commit: '', code: null, record: readRecord(file) };
  }
  const code = cachedCode && cachedCode.commit === commit
    ? cachedCode.code
    : await codeAt({ run, repoDir, commit, cacheFile, workRoot });
  let record = readRecord(file);
  if (!record) {
    record = createBaseline
      ? await createBaseline()
      : (await writeBaseline({
        dirs: [repoDir], primaryDir: repoDir, checkout, run, cacheFile, workRoot, recordFile: file, kinds: allowed,
      })).record;
  }
  if (!record.damaged && endingVersions(record, code, allowed).changed) {
    record = await changeRecord(file, (current) => endingVersions(current, code, allowed));
  }
  const { trusted } = await pausedBeyondOwn({
    run, repoDir, revs: [commit], selfOf: readSelf || (() => selfOf(run, repoDir)), code, record, eff: rawEff, prefix, kinds: allowed,
  });
  if (trusted.length > 0) {
    record = await changeRecord(file, (current) => accepting(current, trusted));
  }
  if (!record.damaged && recordingItems(record, cloneKey, commit, code, allowed).changed) {
    record = await changeRecord(file, (current) => recordingItems(current, cloneKey, commit, code, allowed));
  }
  return { commit, code, record };
}

// Accepts the component keys in the record and notes the clone's items for `code`. Returns the updated record, or null
// when `keys` is empty or `code` is missing.
async function acceptKeys({ recordFile: file, cloneKey, commit, code, keys, kinds }) {
  if (!keys || keys.length === 0 || !code) {
    return null;
  }
  const allowed = kindSet(kinds);
  return changeRecord(file, (current) => {
    const accepted = accepting(current, keys);
    const items = recordingItems(accepted.record, cloneKey, commit, code, allowed);
    return { record: items.record, changed: accepted.changed || items.changed };
  });
}

// Accepts the components of the named paused IDs. Returns the updated record, or null when nothing was accepted.
function acceptPaused({ recordFile: file, cloneKey, commit, code, paused, ids, kinds }) {
  const allowed = kindSet(kinds);
  const keys = ids.flatMap((id) => (paused.get(id)?.components || []).map((c) => c.key));
  return acceptKeys({ recordFile: file, cloneKey, commit, code, keys, kinds: allowed });
}

// Accepts components newly turned on by `ids` (honouring `kinds`), leaving already-paused siblings untouched. onElsewhere: the
// keys that another clone of the repository has on (keysOn): the same code can wait for a review there under another name.
function acceptTurnedOn({ recordFile: file, cloneKey, commit, code, rawEff, prefix, ids, kinds, onElsewhere = new Set() }) {
  const allowed = kindSet(kinds);
  const components = componentsToAccept({ code, eff: rawEff, prefix, ids, kinds: allowed }).filter((c) => !onElsewhere.has(c.key));
  return acceptKeys({ recordFile: file, cloneKey, commit, code, keys: components.map((c) => c.key), kinds: allowed });
}

// Whether `repoDir` is still on `checkout` and `recordFile` is still on `acceptedRevision`. Propagates non-ENOENT
// readRecord errors.
function pauseStateMatches({ repoDir, checkout, recordFile: file, acceptedRevision, readHead = headOf }) {
  if (readHead(repoDir) !== checkout) {
    return false;
  }
  const record = readRecord(file);
  return (record ? record.revision : null) === acceptedRevision;
}

// ---- texts -------------------------------------------------------------------------------------------------------

// How a paused entry is named in a message: `MCP server <name>`, `hooks of <plugin>`, `script <file name>`, `plugin <name>`
// (paused as a whole).
function pauseName(p) {
  if (p.whole) {
    return `plugin ${p.pluginName}`;
  }
  if (p.kind === 'mcp') {
    return `MCP server ${p.name}`;
  }
  if (p.kind === 'hooks') {
    return `hooks of ${p.pluginName}`;
  }
  return `${p.kind} ${p.name}`;
}

// The names in the order given, five at most, then ` and <n> more`.
function pauseList(entries, nameOf = pauseName) {
  const names = entries.slice(0, LIST_LIMIT).map(nameOf);
  const more = entries.length - LIST_LIMIT;
  return `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

// What an update that waits says: `Team plugins: updating <label> will pause <n> items until you review them: <list>.`
// `elsewhere`: only other projects have it on. Said here only: the state file, which the tooltip reads, is for every window.
function waitingMessage(label, entries) {
  const n = entries.length;
  const what = n === 1 ? '1 item until you review it' : `${n} items until you review them`;
  const nameOf = (p) => `${pauseName(p)}${p.elsewhere ? ' (in another project)' : ''}`;
  return `Team plugins: updating ${label} will pause ${what}: ${pauseList(entries, nameOf)}.`;
}

// What an update that paused something says: `<n> items are paused until you review them: <list>.`
function pausedSentence(entries) {
  const n = entries.length;
  const what = n === 1 ? '1 item is paused until you review it' : `${n} items are paused until you review them`;
  return `${what}: ${pauseList(entries)}.`;
}

// Whether the question may be shown again: the time of the last one is missing, in the future or a day old.
function askedDue(asked, now = Date.now()) {
  const at = typeof asked === 'string' ? Date.parse(asked) : NaN;
  return !Number.isFinite(at) || at > now || now - at >= ASKED_REPEAT_MS;
}

// Whether this caller is the one to ask about an update that waits: once a day per repository, whatever the number of
// windows (`asked` in the record).
async function claimQuestion(file) {
  let due = false;
  await updateRecord(file, (record) => {
    if (!record || !askedDue(record.asked)) {
      return undefined;
    }
    due = true;
    return { ...record, asked: new Date().toISOString() };
  });
  return due;
}

module.exports = {
  ALL_KINDS,
  RECORD_VERSION,
  recordFile,
  readRecord,
  writeRecord,
  updateRecord,
  itemKey,
  acceptedItems,
  baselineRecord,
  accepting,
  recordingItems,
  pausedItems,
  applyPauses,
  componentsToAccept,
  keysOn,
  unreviewed,
  trustOwn,
  pausedBeyondOwn,
  commitOf,
  selfOf,
  codeAt,
  writeBaseline,
  changeRecord,
  loadPauses,
  acceptKeys,
  acceptPaused,
  acceptTurnedOn,
  pauseStateMatches,
  pauseName,
  belowPlugin,
  pauseList,
  waitingMessage,
  pausedSentence,
  askedDue,
  claimQuestion,
  acceptedCommit,
  isAcceptedScriptBytes,
  acceptedVersion,
  heldScripts,
};
