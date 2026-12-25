'use strict';

// What updates added or changed that the user hasn't seen (lib/updates.js, as in Cursor): one record per repository in
// seen/<key>.json, shared by every project's instance and window. Only the desktop part gets here.

const fs = require('fs');
const path = require('path');
const { catFiles } = require('../lib/git');
const pausing = require('../lib/pausing');
const { rowsNotShown, rowsToShow } = require('../lib/treeModel');
const updates = require('../lib/updates');
const convert = require('./convert');
const { treeRows } = require('./gui/tree');

// The items of a repository's plugins that OpenCode can load, ticked or not: only those are marked and recorded.
function loadableItems(plugins, repoDir) {
  const loadable = plugins.map((p) => ({ ...p, children: convert.classifyPlugin(p).supported.map((s) => s.child) }));
  const files = loadable.flatMap((p) => p.children.map((c) => c.file));
  return updates.updateItems(loadable, repoDir).map((item, i) => ({ ...item, file: files[i] }));
}

// Whether the repository has marks at all. A local folder needs its own .git (a file in a worktree): in a larger
// repository, git gives paths from that one's root, and the user's own commits would be marked.
function canMark(desc, catalog, readErrors) {
  if (readErrors.has(desc.key) || catalog.missing) {
    return false;
  }
  const git = path.join(desc.dir, '.git');
  return desc.kind !== 'local' || fs.existsSync(path.join(git, 'HEAD')) || Boolean(fs.statSync(git, { throwIfNoEntry: false })?.isFile());
}

// The items without those that only an edit the user hasn't committed can make new: not in the record, and their file isn't
// the committed one. What loads is read from the folder, but only commits are marked.
async function withoutOwnEdits({ run, desc, items, seenFile }) {
  const record = updates.readSeen(seenFile);
  const unknown = record ? items.filter((i) => !record.items[i.id]) : [];
  if (unknown.length === 0) {
    return items;
  }
  const fileOf = (i) => (i.kind === 'skill' && !i.root ? `${i.path}/${path.basename(i.file)}` : i.path);
  const lf = (text) => String(text).replace(/\r\n/g, '\n');
  const committed = await catFiles(run, desc.dir, unknown.map((i) => `HEAD:${fileOf(i)}`));
  const edited = new Set(unknown.filter((i) => {
    const blob = committed.get(`HEAD:${fileOf(i)}`);
    return blob && lf(blob) !== lf(fs.readFileSync(path.join(desc.dir, fileOf(i))));
  }));
  return items.filter((i) => !edited.has(i));
}

function createMarks({ seenDir, run, log }) {
  const summaries = new Map(); // repository key -> its last summary
  const seenFile = (key) => path.join(seenDir, `${key}.json`);

  // In a folder of the user's, git downloads nothing: in a partial clone, reading the history would.
  const runIn = (desc) => (desc.kind !== 'local' ? run
    : (args, cwd, ms, options) => run(args, cwd, ms, { ...options, env: { ...options?.env, GIT_NO_LAZY_FETCH: '1' } }));

  // The summary of a repository (lib/updates.js readSummary), or null. A failure means no marks, never a broken
  // repository. catalog: its own, whose ids don't start with the repository's name. prompt: for a window that waits.
  async function read(desc, catalog, { baseline = false, expectedHead, prompt = false } = {}) {
    let summary = null;
    try {
      const git = runIn(desc);
      const loadable = loadableItems(catalog.plugins, desc.dir);
      summary = await updates.readSummary({
        run: git,
        repoDir: desc.dir,
        seenFile: seenFile(desc.key),
        plugins: catalog.plugins,
        items: desc.kind === 'local' ? await withoutOwnEdits({ run: git, desc, items: loadable, seenFile: seenFile(desc.key) }) : loadable,
        baseline,
        previous: summaries.get(desc.key),
        expectedHead,
        prompt,
      });
      if (summary?.unsaved) {
        log(`cannot record the updates of ${desc.name}: ${summary.unsaved}`);
      }
      if (summary && !summary.git.complete) {
        summary = null; // without the history, the user's own commits would be marked
      }
    } catch (err) {
      log(`cannot read the updates of ${desc.name}: ${err.message}`);
    }
    if (summary) {
      summaries.set(desc.key, summary);
    }
    return summary;
  }

  // Everything marked or removed in the summary, unless HEAD moved since.
  async function acknowledge(desc, summary) {
    const entries = [
      ...summary.items.filter((i) => summary.marks.has(i.id)).map((i) => ({ ...i, verb: summary.marks.get(i.id) })),
      ...summary.removed.map((r) => ({ ...r, verb: 'removed' })),
    ];
    if (entries.length > 0) {
      await updates.acknowledge({
        run: runIn(desc), repoDir: desc.dir, seenFile: seenFile(desc.key), summary, changes: updates.seenChanges(summary, entries),
      });
    }
  }

  // What the message says of an update, or '' when the user made every commit of it. result: that of the sync;
  // enabled: the ticked ids, without the repository's name; paused: the scripts that the sync paused.
  async function notice(desc, summary, result, { enabled, paused }) {
    const range = await updates.rangeHashes({ run, repoDir: desc.dir, from: result.from, to: result.to });
    const entries = summary
      ? updates.noticeEntries({ marks: summary.marks, removed: summary.removed, last: summary.last, range, items: summary.items, enabled })
      : [];
    const message = updates.noticeMessage({
      repoName: desc.name,
      entries,
      kept: result.kept,
      count: result.commits,
      range,
      commits: summary ? summary.git.commits : [],
      self: summary ? summary.git.self : '',
      paused: paused.length > 0 ? pausing.pausedSentence(paused) : '',
    });
    return message ? message.text : '';
  }

  function forget(key) {
    summaries.delete(key);
    try {
      fs.rmSync(seenFile(key), { force: true });
    } catch (err) {
      log(`cannot delete what was seen of ${key}: ${err.message}`); // its repository is removed all the same
    }
  }

  return { read, acknowledge, notice, forget, last: (key) => summaries.get(key) || null };
}

// The mark of a plugin or item (local id, or the plugin's name) and who changed it last.
function lastOf(summary, id) {
  const c = summary?.last.get(id);
  return c ? { author: c.author, date: c.date, subject: c.subject } : null;
}

// The rows of the tree to open (lib/treeModel.js, as in Cursor). shown: what each view opened itself at already, as
// objects row key -> state. Returns { marked: row key -> state, open: key of each row that no view showed -> the keys of
// the rows above it }.
function rowsToOpen(state, shown) {
  const roots = [];
  const above = [];
  for (const row of treeRows(state, { isOpen: () => true })) {
    const item = row.depth === 2; // the rows above only sum up
    const node = {
      id: row.key,
      paused: item && row.tone === 'paused',
      mark: item ? row.mark || null : null,
      warning: item && row.tone === 'warning',
      children: [],
    };
    above.length = row.depth;
    (row.depth === 0 ? roots : above[row.depth - 1].children).push(node);
    above.push(node);
  }
  const rows = rowsToShow(roots);
  const fresh = (Array.isArray(shown) ? shown : [])
    .filter((one) => one && typeof one === 'object')
    .map((one) => new Set(rowsNotShown(rows, new Map(Object.entries(one)))));
  const open = [...rows].filter(([id]) => fresh.every((set) => set.has(id)));
  return {
    marked: Object.fromEntries([...rows].map(([id, row]) => [id, row.state])),
    open: Object.fromEntries(open.map(([id, row]) => [id, row.parents])),
  };
}

module.exports = { createMarks, loadableItems, canMark, lastOf, rowsToOpen };
