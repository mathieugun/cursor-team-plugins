'use strict';

const RESTART_DELAY_MS = 300; // folders that appear together cause one restart
const RESTART_GAP_MS = 250; // between the old watcher's end and the new one's start
const CATCH_UP_MS = 2000; // from the new watcher's start until it surely watches (a Remote-SSH round trip included)
const MIN_LIFE_MS = 2000; // a watcher is never ended sooner after its start

// Keeps a recursive watcher of one tree complete; returns { restart, dispose }. On Linux Cursor's recursive watcher
// watches a new folder but not the subfolders it already holds when it appears (a plugin copy built aside and renamed
// into place, `mkdir -p`): a new folder restarts the watcher, which then watches the whole tree as it is. Windows and
// macOS watch a tree natively and need no restart, unless the folder itself was replaced (`restart`).
// The old watcher ends first, with a gap: Cursor counts the watchers of one path with the same options and only starts
// the first, so a new one that overlaps the old starts nothing. For the same reason a watcher is never ended in its
// first MIN_LIFE_MS: Cursor loses an end that arrives while the start still waits for a `stat`, and the watch that
// then starts is never released, so no later restart would start anything.
// What changes between the two watchers is never reported, so `catchUp` is called once the new one watches: the caller
// looks at the whole tree.
// `watch(onCreate, onChange)` starts a watcher and returns { dispose }, `onFile(uri)` gets every event, `isNewFolder(uri)`
// tells whether a created path is a folder to watch, `onBusy(1 | -1)` counts the trees between the start of a restart
// and its catch-up.
function createTreeWatcher({
  watch,
  onFile,
  isNewFolder,
  catchUp,
  onBusy = () => {},
  restarts = process.platform === 'linux',
}) {
  let current = null; // { watcher, since }
  let timer = null;
  let phase = 'idle'; // 'delay' (old watcher on), 'gap' (none), 'catchUp' (new watcher on)
  let disposed = false;

  const next = (to, ms, fn) => {
    clearTimeout(timer);
    phase = to;
    timer = setTimeout(fn, ms);
  };
  const youngFor = ({ since }) => Math.min(MIN_LIFE_MS, Math.max(0, since + MIN_LIFE_MS - Date.now()));
  const start = () => {
    const report = (uri) => {
      if (!disposed) {
        onFile(uri);
      }
    };
    const watcher = watch((uri) => {
      if (restarts && !disposed && phase !== 'delay' && isNewFolder(uri)) {
        restart();
      }
      report(uri);
    }, report);
    current = { watcher, since: Date.now() };
  };
  const restart = () => {
    if (disposed || phase === 'delay' || phase === 'gap') {
      return;
    }
    if (phase === 'idle') {
      onBusy(1);
    }
    next('delay', Math.max(RESTART_DELAY_MS, youngFor(current)), () => {
      current.watcher.dispose();
      current = null;
      next('gap', RESTART_GAP_MS, () => {
        start();
        next('catchUp', CATCH_UP_MS, () => {
          settle();
          catchUp();
        });
      });
    });
  };
  const settle = () => {
    clearTimeout(timer);
    timer = null;
    if (phase !== 'idle') {
      phase = 'idle';
      onBusy(-1);
    }
  };

  start();
  return {
    restart,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      settle();
      if (current) {
        const { watcher } = current;
        const wait = youngFor(current);
        current = null;
        if (wait === 0) {
          watcher.dispose();
        } else {
          setTimeout(() => watcher.dispose(), wait);
        }
      }
    },
  };
}

module.exports = { createTreeWatcher, RESTART_DELAY_MS, RESTART_GAP_MS, CATCH_UP_MS, MIN_LIFE_MS };
