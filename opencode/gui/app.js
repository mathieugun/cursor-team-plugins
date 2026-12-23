'use strict';

// OpenCode Desktop process-wide app half (runs once per Desktop process).
// Self-contained: never requires files outside opencode/gui/ so it runs cleanly inside Desktop's sandbox.

const RPC_ID = 'team-plugins';
const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 10080;
const MAX_TIMER_MS = 2147483647;
const OFFLINE_RETRY_MS = 5 * 60 * 1000;
const DEFAULT_INTERVAL_MINUTES = 60;

function normalizeIntervalMinutes(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return 0;
  }
  return Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, n));
}

function pollDelayMs(raw) {
  const minutes = normalizeIntervalMinutes(raw);
  if (minutes === 0) {
    return 0;
  }
  return Math.min(MAX_TIMER_MS, Math.round(minutes * 60000));
}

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
    offlineRetryMs = OFFLINE_RETRY_MS,
  } = {},
) {
  const Server = ctx.GetService('Server');
  let timer = null;
  let offlineTimer = null;
  let disposed = false;
  let intervalMinutes = DEFAULT_INTERVAL_MINUTES;
  let started = false; // whether the server did a sync yet

  function clearTimers() {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    if (offlineTimer !== null) {
      clearTimeoutFn(offlineTimer);
      offlineTimer = null;
    }
  }

  function clearOffline() {
    if (offlineTimer !== null) {
      clearTimeoutFn(offlineTimer);
      offlineTimer = null;
    }
  }

  function schedulePeriodic(minutes, hasRepos) {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    const delayMs = pollDelayMs(minutes);
    if (disposed || delayMs === 0 || !hasRepos) {
      clearOffline();
      return 0;
    }
    timer = setIntervalFn(() => {
      runSync({ timed: true });
    }, delayMs);
    return delayMs;
  }

  function scheduleOffline(minutes, hasOffline) {
    clearOffline();
    if (disposed || pollDelayMs(minutes) === 0 || !hasOffline) {
      return false;
    }
    offlineTimer = setTimeoutFn(() => {
      offlineTimer = null;
      runSync({ timed: true });
    }, offlineRetryMs);
    return true;
  }

  // getState or the startup sync failed, or team-plugins.json is invalid: nothing says when to sync next. Ask again later, or automatic sync
  // stays off for the session. The startup sync is sent again when none was done; the periodic timer, if any, stays.
  function scheduleRetry() {
    clearOffline();
    offlineTimer = setTimeoutFn(() => {
      offlineTimer = null;
      if (started) {
        refreshSchedule();
      } else {
        runSync({ startup: true });
      }
    }, offlineRetryMs);
  }

  async function refreshSchedule() {
    if (disposed) {
      return null;
    }
    try {
      const state = unwrapRpc(await Server.RpcAsync(RPC_ID, 'getState', {}));
      if (disposed) {
        return null;
      }
      if (!state) {
        throw new Error('empty answer');
      }
      if (state.configError) {
        scheduleRetry(); // the server part syncs as soon as the file is fixed; this restarts the timer
        return state;
      }
      intervalMinutes =
        typeof state.updateIntervalMinutes === 'number' ? state.updateIntervalMinutes : DEFAULT_INTERVAL_MINUTES;
      const repos = Array.isArray(state.repositories) ? state.repositories : [];
      const hasRepos = repos.length > 0;
      const hasOffline = repos.some((r) => r && r.status === 'offline');
      const delayMs = schedulePeriodic(intervalMinutes, hasRepos);
      scheduleOffline(intervalMinutes, hasOffline);
      if ((delayMs === 0 || !started) && !disposed) {
        // no repository or no interval yet (OpenCode sends this part no event when one is added), or the startup sync
        // failed: don't wait for the interval, which may be a week
        scheduleRetry();
      }
      return state;
    } catch (err) {
      console.warn('[team-plugins] failed to refresh sync schedule:', err && err.message ? err.message : err);
      if (!disposed) {
        scheduleRetry();
      }
      return null;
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
    getIntervalMinutes: () => intervalMinutes,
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
  module.exports.normalizeIntervalMinutes = normalizeIntervalMinutes;
  module.exports.pollDelayMs = pollDelayMs;
} else {
  module.exports = {
    createAppController,
    normalizeIntervalMinutes,
    pollDelayMs,
  };
}
