'use strict';

// Convert to OpenCode (request 73): writes the OpenCode versions of a plugin's agents and MCP servers in its `opencode/`
// folder. lib/openCode.js reads the files and converts an item; here is the order of the steps. `planConversion` only reads,
// so the caller can ask its questions with no lock held; `applyConversion` reads everything again, refuses when something
// changed since the plan, and writes every file or none. A version that is not the one last written (`written` in
// converted.json) is a hand edit: it is never replaced without the caller's answer. Errors are returned as
// { error: '<message>' }, and no message quotes a server's values, which can be passwords. Pure: never requires vscode.

const fs = require('fs');
const path = require('path');
const { exists, destinationError, publishFile, repoRelative } = require('./authoring');
const { catalogFolders, readCatalog, serverTable } = require('./catalog');
const { parseJsonc } = require('./checks');
const { cursorPath } = require('./layout');
const { readStrictly } = require('./strictRead');
const jsonc = require('./jsonc');
const oc = require('./openCode');
const { repoLink } = require('./teamLinks');

// `written` of an item marked as up to date that nothing was converted into: no hash is this, so it stays a hand edit
const NOT_WRITTEN = 'none';
const MCP_FILES = ['.mcp.json', 'mcp.json'];
const EMPTY_SERVERS = '{\n  "servers": {}\n}\n';

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
// the tables are keyed by names from the files (`__proto__` too): they are only rebuilt from their entries
const get = (table, key) => (has(table, key) ? table[key] : undefined);
const without = (table, key) => Object.fromEntries(Object.entries(table).filter(([k]) => k !== key));
const put = (table, key, value) => Object.fromEntries([...Object.entries(without(table, key)), [key, value]]);

// The text of a file, null when there is none. Throws when it can't be read.
function readOptional(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

const readError = (repoDir, file, err) => `${repoRelative(repoDir, file)} can't be read (${err.code || err.message})`;

// The entry of a Cursor server, as the catalog reads it from the file it names.
function cursorEntry(child) {
  const obj = parseJsonc(fs.readFileSync(child.file, 'utf8'));
  return (serverTable(obj) || obj)[child.name];
}

// Whether one of the plugin's Cursor MCP files is there and can't be read: its servers are then missing from the catalog,
// and their OpenCode versions only seem to be orphans.
function cursorServersUnreadable({ dir, neutral }) {
  return MCP_FILES.some((name) => {
    try {
      const text = readOptional(path.join(dir, cursorPath(name, neutral)));
      if (text !== null) {
        parseJsonc(text);
      }
      return false;
    } catch {
      return true;
    }
  });
}

// Everything a conversion decides from, read from the disk: the plugin again, its record and its versions.
// { plugin, children, record, recordText, serversFile, serversText, serversError } or { error }.
function readState({ plugin: { dir }, repoDir, local = false }) {
  const rel = path.relative(repoDir, dir).split(path.sep).join('/');
  // before anything is read through it. A link in any plugin is an error of the whole repository, which then loads nothing new.
  let link;
  try {
    link = repoLink({ repoDir, folders: [...new Set([...catalogFolders(repoDir), rel])], local });
  } catch (err) {
    return { error: err.message };
  }
  if (link) {
    return { error: link.message };
  }
  const at = (name) => path.join(dir, ...name.split('/'));
  const serversFile = at(oc.SERVERS_FILE);
  const recordFile = at(oc.RECORD_FILE);
  for (const file of [at(oc.FOLDER), at(oc.AGENTS), serversFile, recordFile]) {
    const bad = destinationError(repoDir, file);
    if (bad) {
      return { error: bad };
    }
  }
  let plugin;
  try {
    // A failed read of the Cursor tree cannot establish that an output is an orphan.
    const catalog = readStrictly(() => readCatalog(repoDir));
    if (catalog.error) {
      return { error: catalog.error.message };
    }
    plugin = catalog.plugins.find((p) => path.resolve(p.dir) === path.resolve(dir));
  } catch (err) {
    return { error: err.message };
  }
  if (!plugin) {
    return { error: `${rel || 'the plugin'} is no longer a plugin of this repository` };
  }
  let record = oc.emptyRecord();
  let recordRaw;
  try {
    recordRaw = readOptional(recordFile);
  } catch (err) {
    return { error: readError(repoDir, recordFile, err) };
  }
  if (recordRaw !== null) {
    const read = oc.parseRecord(recordRaw);
    if (read.error) {
      return { error: `${repoRelative(repoDir, recordFile)} can't be used: ${read.error}. Fix or delete it first.` };
    }
    record = read.record;
  }
  let serversText = null;
  let servers = {};
  let serversError = '';
  try {
    serversText = readOptional(serversFile);
    if (serversText !== null) {
      const read = oc.parseServersFile(serversText);
      serversError = read.error ? `${oc.SERVERS_FILE}: ${read.error}` : '';
      servers = read.servers || {};
    }
  } catch (err) {
    serversError = readError(repoDir, serversFile, err);
  }
  return { plugin, record, recordRaw, serversFile, serversText, servers, serversError };
}

// The agents and servers asked for (ids: those of the catalog of the repository; null: all of the plugin), each with what
// is there: { id, kind, name, key (in the record), file, source (hash), current (text or null), currentHash, entry (of the
// record), usable, convert() } or, in `failed`, { id, kind, name, error }.
function readItems(state, ids, repoDir) {
  const { plugin, record, serversFile, servers, serversError } = state;
  const wanted = (child) => !ids || ids.includes(child.id);
  const items = [];
  const failed = [];
  const fail = (child, error) => failed.push({ id: child.id, kind: child.kind, name: child.name, error });
  const agents = plugin.children.filter((c) => c.kind === 'agent').map((child) => {
    const rel = oc.agentRel(plugin.dir, child.file, plugin.neutral);
    return { child, rel };
  });
  for (const { child, rel } of agents) {
    if (!wanted(child)) {
      continue;
    }
    const owner = Object.keys(record.agents).find((key) => oc.outputKey(key) === oc.outputKey(rel));
    if (owner && owner !== rel) {
      fail(child, `${oc.agentOutput(rel)} belongs to the recorded conversion of ${owner}`);
      continue;
    }
    const same = agents.filter((a) => oc.outputKey(a.rel) === oc.outputKey(rel));
    if (same.length > 1) {
      fail(child, `${same.map((a) => `agents/${a.rel}`).join(' and ')} would have the same OpenCode version`);
      continue;
    }
    const file = path.join(plugin.dir, ...oc.agentOutput(rel).split('/'));
    const bad = destinationError(repoDir, file);
    if (bad) {
      return { error: bad };
    }
    const refused = oc.fileError(fs, plugin.dir, oc.agentOutput(rel));
    if (refused) {
      fail(child, refused);
      continue;
    }
    let text;
    let current;
    try {
      text = fs.readFileSync(child.file, 'utf8');
      current = readOptional(file);
    } catch (err) {
      fail(child, readError(repoDir, err.path || file, err));
      continue;
    }
    items.push({
      id: child.id,
      kind: 'agent',
      name: child.name,
      key: rel,
      file,
      source: oc.textHash(text),
      current,
      currentHash: current === null ? null : oc.textHash(current),
      entry: get(record.agents, rel),
      usable: current !== null && !oc.parseAgent(current).error,
      convert: () => {
        const done = oc.convertAgent({ stem: path.posix.basename(oc.stemOf(rel)), text });
        return done.error ? done : { proposed: done.text, hash: oc.textHash(done.text), lost: done.lost };
      },
    });
  }
  for (const child of plugin.children.filter((c) => c.kind === 'mcp' && wanted(c))) {
    if (serversError) {
      fail(child, serversError);
      continue;
    }
    let source;
    try {
      source = cursorEntry(child);
    } catch {
      fail(child, `${path.basename(child.file)} can't be read`);
      continue;
    }
    const there = has(servers, child.name);
    const current = there ? servers[child.name] : null;
    items.push({
      id: child.id,
      kind: 'mcp',
      name: child.name,
      key: child.name,
      file: serversFile,
      source: oc.serverHash(source),
      current: there ? JSON.stringify(current, null, 2) : null,
      currentHash: there ? oc.serverHash(current) : null,
      entry: get(record.servers, child.name),
      usable: there && !oc.parseServer(current).error,
      convert: () => {
        const done = oc.convertServer(source);
        return done.error
          ? done
          : { proposed: JSON.stringify(done.entry, null, 2), value: done.entry, hash: oc.serverHash(done.entry), lost: done.lost };
      },
    });
  }
  // a kind whose paths plugin.json declares has no items here
  for (const [declared, kind] of [['agents', 'agent'], ['mcpServers', 'mcp']]) {
    if (!ids && (plugin.customPaths || []).includes(declared)) {
      failed.push({ id: '', kind, name: declared, error: 'plugin.json sets their paths: they have no OpenCode version' });
    }
  }
  return { items, failed };
}

// The versions whose Cursor item is gone, for the whole plugin only: [{ kind, name, file }].
function readOrphans(state) {
  const all = (state.plugin.openCode && state.plugin.openCode.orphans) || [];
  return cursorServersUnreadable(state.plugin) ? all.filter((o) => o.kind !== 'mcp') : all;
}

// What a conversion of `ids` (null: the whole plugin) would do, reading only: { error } or a plan:
// - items: each with `action`: 'upToDate' (nothing to do), 'write', 'record' (the version already is what would be
//   written: only converted.json changes) or 'handEdit' (current: its text, proposed: the converted one);
// - failed: [{ id, kind, name, error }]; orphans: [{ kind, name, file }] (only for a whole plugin).
// plugin: { dir }; repoDir: the repository (or drafts folder); local: a local clone.
function planConversion({ plugin, ids = null, repoDir, local = false }) {
  const args = { plugin: { dir: plugin.dir }, ids, repoDir, local };
  const state = readState(args);
  if (state.error) {
    return state;
  }
  const read = readItems(state, ids, repoDir);
  if (read.error) {
    return read;
  }
  const items = [];
  const failed = [...read.failed];
  for (const item of read.items) {
    // No implicit adoption, even for an identical file. A native item can only be replaced
    // through an explicit conversion of its Cursor counterpart and a second confirmation.
    const native = !item.entry && item.current !== null;
    if (native && !ids) {
      continue;
    }
    // only what needs converting: a version made from the Cursor item as it is now stays, edited by hand or not
    if (item.usable && item.entry && item.entry.source === item.source) {
      items.push({ ...item, action: 'upToDate' });
      continue;
    }
    const done = item.convert();
    if (done.error) {
      failed.push({ id: item.id, kind: item.kind, name: item.name, error: done.error });
      continue;
    }
    let action = 'handEdit';
    if (item.current === null || (item.entry && item.entry.written === item.currentHash)) {
      action = 'write';
    }
    if (!native && item.currentHash === done.hash) {
      action = 'record';
    }
    items.push({ ...item, native, action, proposed: done.proposed, value: done.value, proposedHash: done.hash, lost: done.lost });
  }
  const orphans = ids ? [] : readOrphans(state);
  const orphanTexts = [];
  for (const orphan of orphans) {
    const bad = destinationError(repoDir, orphan.file);
    if (bad) {
      return { error: bad };
    }
    try {
      orphanTexts.push([orphan.kind, orphan.name, orphan.kind === 'agent' ? readOptional(orphan.file) : null]);
    } catch (err) {
      return { error: readError(repoDir, orphan.file, err) };
    }
  }
  // all that was read: applyConversion refuses when one of these moved while the user was answering
  const snapshot = JSON.stringify([
    items.map((i) => [i.id, i.action, i.source, i.current]),
    failed.map((f) => [f.id, f.name, f.error]),
    state.recordRaw,
    state.serversText,
    orphanTexts,
  ]);
  return { args, items, failed, orphans, snapshot, state };
}

// Writes the operations [{ file, data (null: delete) }], all of them or none. { error } or {}.
function writeAll(repoDir, ops) {
  for (const { file } of ops) {
    const bad = destinationError(repoDir, file);
    if (bad) {
      return { error: bad };
    }
  }
  const done = []; // { file, before (Buffer or null), made: the folders created for it, deepest first }
  try {
    for (const { file, data } of ops) {
      const step = { file, before: exists(file) ? fs.readFileSync(file) : null, made: [] };
      for (let dir = path.dirname(file); !exists(dir); dir = path.dirname(dir)) {
        step.made.push(dir);
      }
      done.push(step);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (data === null) {
        fs.unlinkSync(file);
      } else {
        publishFile(file, data);
      }
    }
    return {};
  } catch (err) {
    const left = err.tempFile ? [`temporary file ${repoRelative(repoDir, err.tempFile)} was left behind`] : [];
    for (const { file, before, made } of done.reverse()) {
      try {
        if (before !== null) {
          publishFile(file, before);
        } else if (exists(file)) {
          fs.unlinkSync(file);
        }
        for (const dir of made) {
          if (exists(dir)) {
            fs.rmdirSync(dir);
          }
        }
      } catch {
        left.push(`${repoRelative(repoDir, file)} was not put back`);
      }
    }
    return {
      error: left.length === 0
        ? `nothing was written: ${err.message}`
        : `writing failed: ${err.message}. Not undone: ${left.join('; ')}.`,
    };
  }
}

// The record file's operation, when its content changes.
function recordOps(state, record) {
  const text = oc.recordText(record);
  return text === oc.recordText(state.record) ? [] : [{ file: path.join(state.plugin.dir, ...oc.RECORD_FILE.split('/')), data: text }];
}

const slim = ({ id, kind, name, file }) => ({ id, kind, name, file });

// Carries out a plan. replace, keep: ids of hand edits (one in neither is left as it is, and unrecorded); removeOrphans:
// delete the plan's orphans. { error } or { written, kept, upToDate, unanswered, failed, lost: [{ id, kind, name, lost }],
// removed, orphansLeft, files: the changed files }.
function applyConversion(plan, { replace = [], keep = [], removeOrphans = false } = {}) {
  const now = planConversion(plan.args);
  if (now.error) {
    return now;
  }
  if (now.snapshot !== plan.snapshot) {
    return { error: 'the files changed in the meantime: nothing was written. Run the command again.' };
  }
  const { state, orphans } = now;
  let record = state.record;
  let serversText = state.serversText;
  const ops = [];
  const result = { written: [], kept: [], upToDate: [], unanswered: [], failed: now.failed, lost: [], removed: [], orphansLeft: [] };
  const setRecord = (table, key, value) => {
    record = { ...record, [table]: put(record[table], key, value) };
  };
  const noteLost = (item) => {
    if (item.lost.length > 0) {
      result.lost.push({ ...slim(item), lost: item.lost });
    }
  };
  try {
    for (const item of now.items) {
      const table = item.kind === 'agent' ? 'agents' : 'servers';
      if (item.action === 'upToDate') {
        result.upToDate.push(slim(item));
      } else if (item.action === 'record') {
        setRecord(table, item.key, { source: item.source, written: item.proposedHash });
        result.upToDate.push(slim(item));
        noteLost(item);
      } else if (item.action === 'write' || replace.includes(item.id)) {
        if (item.kind === 'agent') {
          ops.push({ file: item.file, data: item.proposed });
        } else {
          serversText = jsonc.setMember(serversText ?? EMPTY_SERVERS, ['servers'], item.name, item.value);
        }
        setRecord(table, item.key, { source: item.source, written: item.proposedHash });
        result.written.push(slim(item));
        noteLost(item);
      } else if (!item.native && keep.includes(item.id)) {
        // marked as up to date; `written` stays, so that the next conversion asks again
        setRecord(table, item.key, { source: item.source, written: item.entry ? item.entry.written : NOT_WRITTEN });
        result.kept.push(slim(item));
        noteLost(item);
      } else {
        result.unanswered.push(slim(item));
      }
    }
    for (const orphan of orphans) {
      if (!removeOrphans) {
        result.orphansLeft.push(orphan);
        continue;
      }
      if (orphan.kind === 'agent') {
        ops.push({ file: orphan.file, data: null });
        record = { ...record, agents: without(record.agents, orphan.rel) };
      } else {
        serversText = jsonc.removeMember(serversText, ['servers'], orphan.name);
        record = { ...record, servers: without(record.servers, orphan.name) };
      }
      result.removed.push(orphan);
    }
  } catch (err) {
    // an edit of opencode/mcp.json that can't be made: nothing is written yet
    return { error: `${oc.SERVERS_FILE} can't be edited: ${err.message}` };
  }
  if (serversText !== state.serversText) {
    ops.push({ file: state.serversFile, data: serversText });
  }
  ops.push(...recordOps(state, record));
  const done = writeAll(plan.args.repoDir, ops);
  return done.error ? done : { ...result, files: ops.map((o) => o.file) };
}

// Records the versions of `ids` as up to date with their Cursor items, without converting: for someone who carried the
// change over by hand. { error } or { marked, upToDate, failed, files }.
function markUpToDate({ plugin, ids, repoDir, local = false }) {
  const state = readState({ plugin, repoDir, local });
  if (state.error) {
    return state;
  }
  const read = readItems(state, ids, repoDir);
  if (read.error) {
    return read;
  }
  let record = state.record;
  const result = { marked: [], upToDate: [], failed: [...read.failed] };
  for (const item of read.items) {
    const table = item.kind === 'agent' ? 'agents' : 'servers';
    if (!item.entry && item.current !== null) {
      result.failed.push({ id: item.id, kind: item.kind, name: item.name, error: 'the OpenCode item is independent' });
    } else if (!item.usable) {
      const error = item.current === null ? 'it has no OpenCode version' : 'its OpenCode version is invalid: fix it first';
      result.failed.push({ id: item.id, kind: item.kind, name: item.name, error });
    } else if (item.entry && item.entry.source === item.source) {
      result.upToDate.push(slim(item));
    } else {
      const written = item.entry ? item.entry.written : NOT_WRITTEN;
      record = { ...record, [table]: put(record[table], item.key, { source: item.source, written }) };
      result.marked.push(slim(item));
    }
  }
  const ops = recordOps(state, record);
  const done = writeAll(repoDir, ops);
  return done.error ? done : { ...result, files: ops.map((o) => o.file) };
}

// ---- the message of a conversion ---------------------------------------------------------------------------------------

const label = ({ kind, name }) => `${kind === 'mcp' ? 'server' : 'agent'} ${name}`;
const labels = (list) => list.map(label).join(', ');

const NEXT = {
  managed: 'The changes are in Local changes: review them there, then commit and push.',
  local: 'Review and commit them in your clone with your own git tools.',
  drafts: 'They stay with the draft: Move to a repository takes them along.',
};

// The message at the end of a conversion, from applyConversion's result. place: the repository's kind.
function resultText(result, place) {
  const left = [
    ...(result.upToDate.length ? [`${labels(result.upToDate)} (up to date)`] : []),
    ...(result.kept.length ? [`${labels(result.kept)} (your version kept)`] : []),
    ...(result.unanswered.length ? [`${labels(result.unanswered)} (edited by hand)`] : []),
    ...(result.orphansLeft.length ? [`${labels(result.orphansLeft)} (no Cursor item any more)`] : []),
  ];
  const failed = result.failed.map((f) => `${f.id ? label(f) : f.name}: ${f.error}`);
  const parts = [
    result.written.length ? `Converted to OpenCode: ${labels(result.written)}.` : 'Nothing to convert.',
    ...(result.removed.length ? [`Deleted: ${labels(result.removed)}.`] : []),
    ...(left.length ? [`Left alone: ${left.join('; ')}.`] : []),
    ...(failed.length ? [`Not converted: ${failed.join('; ')}.`] : []),
    ...(result.lost.length
      ? [`No equivalent in OpenCode: ${result.lost.map((l) => `${label(l)}: ${l.lost.join(', ')}`).join('; ')}.`]
      : []),
    ...(result.files.length ? [NEXT[place]] : []),
  ];
  return parts.join(' ');
}

module.exports = { planConversion, applyConversion, markUpToDate, resultText };
