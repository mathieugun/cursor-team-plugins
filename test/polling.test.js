'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MIN_INTERVAL_MINUTES,
  MAX_TIMER_MS,
  MAX_INTERVAL_MINUTES,
  OFFLINE_RETRY_MS,
  normalizeIntervalMinutes,
  pollDelayMs,
  createPollingController,
} = require('../lib/polling');

test('pollDelayMs disables on 0, negative, NaN, and Infinity', () => {
  assert.equal(normalizeIntervalMinutes(0), 0);
  assert.equal(pollDelayMs(0), 0);
  assert.equal(pollDelayMs(-5), 0);
  assert.equal(pollDelayMs(Number.NaN), 0);
  assert.equal(pollDelayMs(Number.POSITIVE_INFINITY), 0);
  assert.equal(pollDelayMs(Number.NEGATIVE_INFINITY), 0);
});

test('pollDelayMs enforces minimum 5 minutes and clamps at 10080 minutes without overflow', () => {
  assert.equal(MIN_INTERVAL_MINUTES, 5);
  assert.equal(MAX_INTERVAL_MINUTES, 10080);
  assert.equal(pollDelayMs(1), 300000);
  assert.equal(pollDelayMs(5), 300000);
  assert.equal(pollDelayMs(10080), 604800000);
  assert.equal(pollDelayMs(35791), 604800000);
  assert.equal(pollDelayMs(43200), 604800000);
  assert.equal(pollDelayMs(1e9), 604800000);
  assert.ok(pollDelayMs(1e9) <= MAX_TIMER_MS);
});

test('createPollingController clears both interval and offline retry timer when disabled', () => {
  let nextId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  const ticks = [];
  const controller = createPollingController({
    setIntervalFn: (fn, ms) => {
      const id = nextId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearIntervalFn: (id) => {
      intervals.delete(id);
    },
    setTimeoutFn: (fn, ms) => {
      const id = nextId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeoutFn: (id) => {
      timeouts.delete(id);
    },
  });

  const delay = controller.update({ minutes: 43200, hasManaged: true, onTick: (ms) => ticks.push(ms) });
  assert.equal(delay, 604800000);
  assert.equal(intervals.size, 1);
  assert.equal([...intervals.values()][0].ms, 604800000);

  const scheduled = controller.scheduleOffline({ minutes: 43200, hasOffline: true, onTick: () => ticks.push('offline') });
  assert.equal(scheduled, true);
  assert.equal(timeouts.size, 1);
  assert.equal([...timeouts.values()][0].ms, OFFLINE_RETRY_MS);

  // Disabling polling clears both the periodic interval AND the pending offline retry timer.
  const disabled = controller.update({ minutes: 0, hasManaged: true, onTick: (ms) => ticks.push(ms) });
  assert.equal(disabled, 0);
  assert.equal(intervals.size, 0);
  assert.equal(timeouts.size, 0);

  // Scheduling offline retry while disabled does nothing.
  assert.equal(controller.scheduleOffline({ minutes: 0, hasOffline: true, onTick: () => ticks.push('offline') }), false);
  assert.equal(timeouts.size, 0);

  // Re-enabling starts the interval without overflow.
  const reenabled = controller.update({ minutes: 10, hasManaged: true, onTick: (ms) => ticks.push(ms) });
  assert.equal(reenabled, 600000);
  assert.equal(intervals.size, 1);
  [...intervals.values()][0].fn();
  assert.deepEqual(ticks, [600000]);

  controller.dispose();
  assert.equal(intervals.size, 0);
  assert.equal(timeouts.size, 0);
});
