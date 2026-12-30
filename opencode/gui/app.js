'use strict';

// OpenCode Desktop process-wide app half (runs once per Desktop process).
// Self-contained: never requires files outside opencode/gui/ so it runs cleanly inside Desktop's sandbox.

const RPC_ID = 'team-plugins';
// Only for a server that never answered: the server part sends the delays, and has the limits (lib/polling.js).
const FALLBACK_CHECK_MS = 5 * 60 * 1000;

function unwrapRpc(res) {
  if (!res) {
    return null;
  }
  if (res.error) {
    throw new Error(String(res.error));
  }
  if (res.json && res.json.error) {
    throw new Error(res.json.error.message || String(res.json.error));
  }
  return res.json ? res.json.output : res;
}

function createAppController(
  ctx,
  {
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
  } = {},
) {
  const Server = ctx.GetService('Server');
  let message = null; // what a window shows of the last update: a button in a toast of this half fails
  try {
    message = ctx.GetService('Store').Memory('update-message', null);
  } catch {
    message = null;
  }
  let timer = null; // the timed syncs
  let offlineTimer = null;
  let checkTimer = null;
  let disposed = false;
  let syncMs = null; // between two timed syncs, 0 for none; null until the server said it
  let checkMs = FALLBACK_CHECK_MS;
  let started = false; // whether the server did a sync yet

  function clearOffline() {
    if (offlineTimer !== null) {
      clearTimeoutFn(offlineTimer);
      offlineTimer = null;
    }
  }

  function clearTimers() {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    if (checkTimer !== null) {
      clearTimeoutFn(checkTimer);
      checkTimer = null;
    }
    clearOffline();
  }

  // Restarted only when the delay changed: restarted at each question, one longer than checkMs would never end. Returns whether
  // there is another delay to sync at than before.
  function schedulePeriodic(delayMs) {
    if (delayMs === syncMs) {
      return false;
    }
    const changed = syncMs !== null && delayMs > 0;
    syncMs = delayMs;
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    if (delayMs > 0) {
      timer = setIntervalFn(() => {
        runSync({ timed: true });
      }, delayMs);
    }
    return changed;
  }

  // A retry that waits keeps its time: started again at each question, it might never come.
  function scheduleOffline(hasOffline) {
    if (!hasOffline || !syncMs) {
      clearOffline();
    } else if (offlineTimer === null) {
      offlineTimer = setTimeoutFn(() => {
        offlineTimer = null;
        runSync({ timed: true });
      }, checkMs);
    }
  }

  // Asks for the state every checkMs, whatever else goes on: the server part sends this part no event for a new interval or a
  // first repository. The startup sync is sent again until one was done.
  function scheduleCheck() {
    if (disposed || checkTimer !== null) {
      return;
    }
    checkTimer = setTimeoutFn(() => {
      checkTimer = null;
      if (started) {
        refreshSchedule();
      } else {
        runSync({ startup: true });
      }
    }, checkMs);
  }

  async function refreshSchedule() {
    if (disposed) {
      return null;
    }
    try {
      const state = unwrapRpc(await Server.RpcAsync(RPC_ID, 'getState', { settings: true }));
      if (disposed) {
        return null;
      }
      if (!state) {
        throw new Error('empty answer');
      }
      checkMs = state.checkMs > 0 ? state.checkMs : checkMs;
      scheduleCheck();
      // With an invalid team-plugins.json the timers stay: the server part syncs as soon as the file is fixed.
      if (!state.configError) {
        const changed = schedulePeriodic(state.syncMs > 0 ? state.syncMs : 0);
        scheduleOffline((state.repositories || []).some((r) => r && r.kind === 'offline'));
        if (changed) {
          await runSync({ timed: true }); // the server skips it when the last sync is recent enough for the new interval
        }
      }
      return state;
    } catch (err) {
      console.warn('[team-plugins] failed to refresh sync schedule:', err && err.message ? err.message : err);
      scheduleCheck();
      return null;
    }
  }

  // id: another one each time, so that the windows show the same text again. questions: the updates that wait, whose button
  // a window makes.
  function announce(notices = [], questions = []) {
    if (message && (notices.length > 0 || questions.length > 0)) {
      message.Set({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        lines: notices.map((n) => n.text),
        ...(questions.length > 0 ? { questions } : {}),
      });
    }
  }

  async function runSync(input) {
    if (disposed) {
      return null;
    }
    try {
      const result = unwrapRpc(await Server.RpcAsync(RPC_ID, 'syncNow', input || {}));
      if (!(result && result.configError)) {
        started = true;
      }
      announce(result?.notices, result?.questions);
    } catch (err) {
      console.warn('[team-plugins] sync failed:', err && err.message ? err.message : err);
    }
    return refreshSchedule();
  }

  let eventSub = null;
  if (Server && typeof Server.OnEvent === 'function') {
    const ev = Server.OnEvent(`rpc.${RPC_ID}.stateChanged`);
    if (ev && typeof ev.Connect === 'function') {
      eventSub = ev.Connect(() => {
        refreshSchedule();
      });
    }
  }

  const startupPromise = runSync({ startup: true });

  return {
    startupPromise,
    runSync,
    refreshSchedule,
    getSyncMs: () => syncMs,
    dispose: () => {
      disposed = true;
      clearTimers();
      if (eventSub && typeof eventSub.Disconnect === 'function') {
        eventSub.Disconnect();
      }
    },
  };
}

let pluginMod = null;
try {
  pluginMod = require('@opencode/plugin');
} catch {
  // Running outside OpenCode Desktop (e.g., Node unit tests).
}

if (pluginMod && typeof pluginMod.defineApp === 'function') {
  module.exports = pluginMod.defineApp((ctx) => createAppController(ctx));
  module.exports.createAppController = createAppController;
} else {
  module.exports = { createAppController };
}
