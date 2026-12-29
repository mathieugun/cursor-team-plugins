'use strict';

const fs = require('fs');
const path = require('path');
const { copyRootOf, holderName, readCopyConflicts, syncCopy, unsentEdits } = require('./materialize');
const { writeFileAtomic } = require('./fsUtil');
const { acquireLockToken, liveLockToken, refreshLock, releaseLock, LOCK_HEARTBEAT_MS } = require('./lock');

// A confirmed-dead extension host can give up its slot immediately.
const SLOT_STALE_MS = -Infinity;
// One that can't be confirmed dead (its pid was reused, or the machine has another name now) gives it up once this many
// beats of another window passed without one of its own. Beats and not a time: both windows miss them while the machine
// sleeps, so a window that just woke up never loses its slot.
const ABANDONED_BEATS = 10;
const windowRoot = (storage) => path.join(storage, 'window-copies');
const lockOf = (slotDir) => path.join(slotDir, 'owner.lock');
const selectionOf = (slotDir) => path.join(slotDir, 'selection.json');
const copyProjectOf = (projectKey, slot) => slot === 0 ? projectKey : [projectKey, slot];

function directories(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

function usedSlots(projectDir) {
  return directories(projectDir).filter((name) => /^(0|[1-9]\d*)$/.test(name)).map(Number).sort((a, b) => a - b);
}

// Keep the least free slot for the full extension host session, even with no temporary additions. Its directory
// remains discoverable when the window closes, so edits waiting in that slot's copies can still be recovered.
// skipped(slotDir, err): a slot of before that can't be used now. The next one is tried, but an error in a new slot is thrown:
// the storage itself can't be written, and more slots would fail the same way.
// lost(): this window hung for so long that its slot was given up. Its owner opens another.
function openWindow(storage, projectKey, { heartbeatMs = LOCK_HEARTBEAT_MS, skipped = () => {}, lost = () => {} } = {}) {
  const projectDir = path.join(windowRoot(storage), projectKey);
  const take = (slot) => {
    const lockFile = lockOf(path.join(projectDir, String(slot)));
    const token = acquireLockToken(lockFile, SLOT_STALE_MS);
    return token && windowSlot({ storage, projectDir, projectKey, slot, lockFile, token, heartbeatMs, lost });
  };
  const used = usedSlots(projectDir);
  for (const slot of used) {
    try {
      const window = take(slot);
      if (window) {
        return window;
      }
    } catch (err) {
      skipped(path.join(projectDir, String(slot)), err);
    }
  }
  for (let slot = used.length ? used.at(-1) + 1 : 0; ; slot++) {
    const slotDir = path.join(projectDir, String(slot));
    fs.mkdirSync(slotDir, { recursive: true });
    let window;
    try {
      window = take(slot);
    } catch (err) {
      try {
        fs.rmdirSync(slotDir); // or each new try would leave one more
      } catch {
        // another window is using it
      }
      throw err;
    }
    if (window) {
      return window; // else another window that is opening just took it
    }
  }
}

// Called at each beat of a window. seen: Map lock file -> { mark, beats }, what the last beats found there. Frees the
// slots of every project whose owner stopped beating: their ids stop counting as live, and the next apply of a window of
// that project finds the edits in their copies.
function freeAbandonedSlots(storage, own, seen) {
  const root = windowRoot(storage);
  for (const project of directories(root)) {
    for (const slot of usedSlots(path.join(root, project))) {
      const lockFile = lockOf(path.join(root, project, String(slot)));
      if (lockFile === own) {
        continue;
      }
      let content;
      let mark;
      try {
        content = fs.readFileSync(lockFile, 'utf8');
        mark = `${fs.statSync(lockFile).mtimeMs} ${content}`;
      } catch {
        seen.delete(lockFile); // free, or not readable now
        continue;
      }
      const last = seen.get(lockFile);
      const beats = last?.mark === mark ? last.beats + 1 : 0;
      seen.set(lockFile, { mark, beats });
      if (beats >= ABANDONED_BEATS) {
        try {
          const token = acquireLockToken(lockFile, SLOT_STALE_MS, { abandoned: content });
          if (token) {
            releaseLock(lockFile, token);
          }
        } catch {
          // not writable now: the next beat tries again
        }
      }
    }
  }
}

function windowSlot({ storage, projectDir, projectKey, slot, lockFile, token, heartbeatMs, lost }) {
  const copyProject = copyProjectOf(projectKey, slot);
  const selectionFile = selectionOf(path.dirname(lockFile));
  let published = '[]';
  let closed = false;
  let gone = false; // for good, even if the lock can be read again: nothing refreshes it any more
  const seen = new Map();
  // A lock that can't be read may be another window's: it counts as lost, and opening a slot again gives the same one back
  // when the reason has passed.
  const owned = () => {
    try {
      return fs.readFileSync(lockFile, 'utf8') === token;
    } catch {
      return false;
    }
  };
  const beat = setInterval(() => {
    if (!owned()) {
      gone = true;
      clearInterval(beat);
      lost();
      return;
    }
    refreshLock(lockFile, token);
    try {
      freeAbandonedSlots(storage, lockFile, seen);
    } catch {
      // a folder that can't be read: the next beat tries again
    }
  }, heartbeatMs);
  beat.unref();
  return {
    copyProject,
    // Asked before anything is written to the slot or its copies: they can be another window's now.
    owned: () => !closed && !gone && owned(),
    publish(ids) {
      if (closed) {
        return;
      }
      const sorted = [...new Set(ids)].sort();
      const next = JSON.stringify(sorted);
      if (next === published) {
        return;
      }
      if (gone || !owned()) {
        throw new Error('Another window uses the plugin copies of this one now. Try again.');
      }
      if (sorted.length) {
        writeFileAtomic(selectionFile, JSON.stringify({ token, ids: sorted }));
      } else {
        fs.rmSync(selectionFile, { force: true });
      }
      published = next;
    },
    // The caller holds the repository lock for this synchronous visit. The slot lease prevents a new window
    // from taking the same editing paths until the visit returns. unusable(copyProject, err): a slot that can't be taken.
    withIdleSlots(visit, unusable) {
      if (closed) {
        return;
      }
      for (const idle of usedSlots(projectDir)) {
        if (idle === slot) {
          continue;
        }
        const idleLock = lockOf(path.join(projectDir, String(idle)));
        let idleToken;
        try {
          idleToken = acquireLockToken(idleLock, SLOT_STALE_MS);
        } catch (err) {
          unusable(copyProjectOf(projectKey, idle), err);
          continue;
        }
        if (idleToken) {
          try {
            visit(copyProjectOf(projectKey, idle));
          } finally {
            releaseLock(idleLock, idleToken);
          }
        }
      }
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      clearInterval(beat);
      try {
        if (owned()) {
          fs.rmSync(selectionFile, { force: true });
        }
      } catch {
        // The owner token also makes an advertisement unusable after the lease is released.
      }
      releaseLock(lockFile, token);
    },
  };
}

function advertisement(slotDir) {
  const lockFile = lockOf(slotDir);
  const token = liveLockToken(lockFile);
  if (!token) {
    return [];
  }
  const file = selectionOf(slotDir);
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') {
      return [];
    }
    throw err;
  }
  if (record.token !== token || liveLockToken(lockFile) !== token) {
    return [];
  }
  if (!Array.isArray(record.ids) || !record.ids.every((id) => typeof id === 'string')) {
    throw new Error(`Invalid window selection in ${file}`);
  }
  return record.ids;
}

// An advertisement is only a fact about a live window; it is never an input to a window's own selection.
function liveIds(storage) {
  const root = windowRoot(storage);
  const ids = new Set();
  for (const project of directories(root)) {
    const projectDir = path.join(root, project);
    for (const slot of usedSlots(projectDir)) {
      for (const id of advertisement(path.join(projectDir, String(slot)))) {
        ids.add(id);
      }
    }
  }
  return [...ids].sort();
}

// A second window can close just after an edit, with no second window ever opened again. Check its
// idle copies under the repository lock before updating ours. The ordinary projection puts an unsent
// edit to an omitted file aside as a conflict. An idle holder is never registered.
// failed(plugin, holder, err): a copy that can't be read or synced now, or whose slot can't be taken: it is left as it is.
// It must not stop the others, nor this window's own.
function recoverCopies(window, entries, report, failed) {
  const recovered = [];
  const copiesOf = (copyProject) => entries.map((entry) => {
    const plugin = { ...entry.plugin, copyProject };
    const holder = path.join(path.dirname(entry.holder), holderName(plugin));
    return { entry, plugin, holder, copyRoot: copyRootOf(plugin, holder) };
  }).filter(({ copyRoot }) => fs.existsSync(copyRoot));
  window.withIdleSlots((copyProject) => {
    for (const { entry, plugin, holder, copyRoot } of copiesOf(copyProject)) {
      try {
        let conflicts;
        if (!entry.frozen && unsentEdits(holder).length) {
          const result = syncCopy(plugin, entry.ids, holder, entry.hooksDisabled, entry.held, { skipUnreadable: !plugin.managed });
          report(plugin, result);
          conflicts = result.conflicts;
        } else {
          conflicts = readCopyConflicts(plugin, holder);
        }
        if (conflicts.length) {
          recovered.push({ plugin, holder, copyRoot, conflicts, active: false, idle: true });
        }
      } catch (err) {
        failed(plugin, holder, err);
      }
    }
  }, (copyProject, err) => {
    for (const { plugin, holder } of copiesOf(copyProject)) {
      failed(plugin, holder, err);
    }
  });
  return recovered;
}

// The copies of the last apply (`before`) that no sync reaches any more. An idle one is not among `entries`, this window's
// own, even when all is well: it is dropped only once its plugin is, not when a window took its slot again.
function droppedCopies(before, entries) {
  const own = new Set(entries.map((e) => e.holder));
  return before.filter((last) => {
    if (!last.idle) {
      return !own.has(last.holder);
    }
    const { copyProject } = last.plugin;
    return !entries.some((e) => holderName({ ...e.plugin, copyProject }) === path.basename(last.holder));
  });
}

module.exports = { openWindow, liveIds, recoverCopies, droppedCopies };
