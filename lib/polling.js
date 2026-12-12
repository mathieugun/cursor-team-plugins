'use strict';

const MIN_INTERVAL_MINUTES = 5;
const MAX_TIMER_MS = 2147483647;
const MAX_INTERVAL_MINUTES = 10080;
const OFFLINE_RETRY_MS = 5 * 60 * 1000;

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

function createPollingController({
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  offlineRetryMs = OFFLINE_RETRY_MS,
} = {}) {
  let timer = null;
  let offlineTimer = null;

  function clearTimer() {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  }

  function clearOffline() {
    if (offlineTimer !== null) {
      clearTimeoutFn(offlineTimer);
      offlineTimer = null;
    }
  }

  function update({ minutes, hasManaged, onTick }) {
    clearTimer();
    const delayMs = pollDelayMs(minutes);
    if (delayMs === 0 || !hasManaged) {
      clearOffline();
      return 0;
    }
    timer = setIntervalFn(() => onTick(delayMs), delayMs);
    return delayMs;
  }

  function scheduleOffline({ minutes, hasOffline, onTick }) {
    clearOffline();
    if (pollDelayMs(minutes) === 0 || !hasOffline) {
      return false;
    }
    offlineTimer = setTimeoutFn(() => {
      offlineTimer = null;
      onTick();
    }, offlineRetryMs);
    return true;
  }

  function dispose() {
    clearTimer();
    clearOffline();
  }

  return { update, scheduleOffline, dispose };
}

module.exports = {
  MIN_INTERVAL_MINUTES,
  MAX_TIMER_MS,
  MAX_INTERVAL_MINUTES,
  OFFLINE_RETRY_MS,
  normalizeIntervalMinutes,
  pollDelayMs,
  createPollingController,
};
