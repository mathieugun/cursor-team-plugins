'use strict';

// What updates added or changed that the user hasn't seen (lib/updates.js, as in Cursor): one record per repository in
// seen/<key>.json, shared by every project's instance and window. Only the desktop part gets here.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { catFiles, readOnlyGit } = require('../lib/git');
const { openCodeServerText } = require('../lib/openCode');
const pausing = require('../lib/pausing');
const { rowsNotShown, rowsToShow } = require('../lib/treeModel');
const updates = require('../lib/updates');
const convert = require('./convert');
const { treeRows } = require('./gui/tree');

const MAX_SHOWN_BYTES = 1024 * 1024;
// What OpenCode marks, noted in the seen record (lib/updates.js).
const MARK_KINDS = Object.freeze(['skill', 'rule', 'command', 'agent', 'openCodeServer']);

// The items of a repository's plugins that OpenCode can load, ticked or not: only those are marked and recorded.
function loadableItems(plugins, repoDir) {
  // an agent or a server is marked by its OpenCode version, not by Cursor's file
  const loadable = plugins.map((p) => ({
    ...p,
    children: convert.classifyPlugin(p).supported.map(({ child }) => ({
      ...child,
      ...(child.kind === 'mcp' ? { kind: 'openCodeServer' } : {}),
      file: convert.itemFile(child),
    })),
  }));
  const files = loadable.flatMap((p) => p.children.map((c) => c.file));
  return updates.updateItems(loadable, repoDir).map((item, i) => ({ ...item, file: files[i] }));
}

// Whether the repository has marks at all. A local folder needs its own .git (a file in a worktree): the
// watcher of a folder in a larger repository doesn't see its commits (opencode/index.js).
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

  const runIn = (desc) => (desc.kind === 'local' ? readOnlyGit(run) : run);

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
        kinds: MARK_KINDS,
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

  // What a window shows of an item (local id) that changed: { mark, about, note, files: [{ path, before, after, status }] },
  // since the user last looked when it is marked, else its last change. null when there is nothing to tell.
  async function changes(desc, summary, id) {
    const item = summary.items.find((i) => i.id === id);
    if (!item) {
      return null;
    }
    const git = runIn(desc);
    const mark = summary.marks.get(id) || null;
    const about = { run: git, repoDir: desc.dir, summary };
    const pairs = mark ? await updates.seenPairs({ ...about, entry: { ...item, verb: mark } }) : await updates.lastChangePairs({ ...about, item });
    if (!pairs) {
      return null;
    }
    const spec = (side) => (side && !side.path.includes('\n') ? `${side.rev}:${side.path}` : ''); // git reads one name per line
    const blobs = await catFiles(git, desc.dir, pairs.flatMap((p) => [spec(p.left), spec(p.right)]));
    const notes = [];
    const files = pairs.map((p) => {
      const file = p.rel ? `${item.name}/${p.rel}` : path.posix.basename((p.right || p.left).path);
      const [before, after] = [p.left, p.right].map((side) => {
        const blob = blobs.get(spec(side));
        if (side && !blob) {
          notes.push(`${file}: ${side === p.left ? 'the version before' : 'the new version'} can't be read.`);
        }
        if (!blob) {
          return '';
        }
        // of a server, only its entry: the file holds the other servers
        return side.openCodeServer ? openCodeServerText(blob.toString('utf8'), side.openCodeServer) : shownText(blob);
      });
      const server = Boolean((p.right || p.left).openCodeServer);
      if (!server && p.left && p.right && blobs.has(spec(p.left)) && before === after) {
        notes.push(`${file}: only its permissions changed.`);
      }
      const status = !p.left || (server && !before) ? 'added' : !p.right || (server && !after) ? 'deleted' : 'modified';
      return { path: file, before, after, status };
    });
    const commit = summary.last.get(id);
    const by = commit ? `${commit.author}, ${updates.ago(commit.date, new Date())}: ${commit.subject}` : '';
    const what = { new: 'New since you last looked', updated: 'Changes since you last looked' }[mark];
    return { mark, about: what ? [what, by && `last by ${by}`].filter(Boolean).join(', ') : `Last change, by ${by}`, note: notes.join('\n'), files };
  }

  // Everything marked or removed in the summary, or only the item `id` (local), unless HEAD moved since.
  async function acknowledge(desc, summary, id = null) {
    const entries = [
      ...summary.items.filter((i) => summary.marks.has(i.id)).map((i) => ({ ...i, verb: summary.marks.get(i.id) })),
      ...summary.removed.map((r) => ({ ...r, verb: 'removed' })),
    ].filter((entry) => id === null || entry.id === id);
    if (entries.length > 0) {
      await updates.acknowledge({
        run: runIn(desc), repoDir: desc.dir, seenFile: seenFile(desc.key), summary, changes: updates.seenChanges(summary, entries),
      });
    }
  }

  // What the user approved at `commit` counts as seen. approved: paused entries, prefix: that of their ids. A failure leaves
  // the marks: the approval stands.
  async function approve(desc, catalog, { commit, approved, prefix }) {
    const summary = await read(desc, catalog, { expectedHead: commit, prompt: true });
    const changes = summary ? updates.approvedChanges(summary, approved, prefix) : [];
    if (changes.length > 0) {
      try {
        await updates.acknowledge({ run: runIn(desc), repoDir: desc.dir, seenFile: seenFile(desc.key), summary, changes });
      } catch (err) {
        log(`cannot mark what was accepted in ${desc.name} as seen: ${err.message}`);
      }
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

  return { read, changes, acknowledge, approve, notice, forget, last: (key) => summaries.get(key) || null };
}

// The text of a file as a window shows it.
function shownText(blob) {
  const binary = blob.includes(0);
  if (!binary && blob.length <= MAX_SHOWN_BYTES) {
    return blob.toString('utf8');
  }
  const id = crypto.createHash('sha1').update(blob).digest('hex').slice(0, 8); // so that two versions differ
  return `(${binary ? 'not text' : 'too long to show here'}: ${blob.length} bytes, ${id})\n`;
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

module.exports = { createMarks, shownText, loadableItems, canMark, lastOf, rowsToOpen };
