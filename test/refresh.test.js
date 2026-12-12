'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { syncAndApply } = require('../lib/refresh');

const unexpectedError = (stage, err) => assert.fail(`${stage}: ${err}`);

for (const count of [5, 10, 25]) {
  test(`one apply covers ${count} repository syncs that complete together`, async () => {
    const targets = Array.from({ length: count }, (_, i) => i);
    const started = [];
    const presets = [];
    const revealed = [];
    const syncs = Promise.withResolvers();
    let applies = 0;
    const refreshing = syncAndApply(targets, {
      syncRepo(target) {
        started.push(target);
        return syncs.promise;
      },
      beforeApply: (target) => presets.push(target),
      apply() {
        applies++;
        assert.deepEqual(presets, targets);
        assert.deepEqual(revealed, []);
      },
      afterApply: (target) => revealed.push(target),
      onError: unexpectedError,
    });

    assert.deepEqual(started, targets);
    syncs.resolve();
    await refreshing;
    assert.equal(applies, 1);
    assert.deepEqual(revealed, targets);
  });
}

test('a fast repository is applied and revealed while another sync is pending', async () => {
  const slowSync = Promise.withResolvers();
  const firstReveal = Promise.withResolvers();
  const secondReveal = Promise.withResolvers();
  const finishReveal = Promise.withResolvers();
  let applies = 0;
  let finished = false;
  const refreshing = syncAndApply(['fast', 'slow'], {
    syncRepo: (target) => target === 'slow' ? slowSync.promise : undefined,
    beforeApply() {},
    apply() {
      applies++;
    },
    afterApply(target) {
      if (target === 'fast') {
        firstReveal.resolve();
        return;
      }
      secondReveal.resolve();
      return finishReveal.promise;
    },
    onError: unexpectedError,
  }).then(() => {
    finished = true;
  });

  await firstReveal.promise;
  assert.equal(applies, 1);
  slowSync.resolve();
  await secondReveal.promise;
  assert.equal(applies, 2);
  assert.equal(finished, false);
  finishReveal.resolve();
  await refreshing;
  assert.equal(finished, true);
});

test('syncs finishing during an apply share a subsequent pass and reveal after it', async () => {
  const lateSyncs = Promise.withResolvers();
  const firstApply = Promise.withResolvers();
  const finishFirstApply = Promise.withResolvers();
  const lateCompletion = Promise.withResolvers();
  const secondApply = Promise.withResolvers();
  const finishSecondApply = Promise.withResolvers();
  const ready = [];
  const revealed = [];
  let active = false;
  let applies = 0;
  const refreshing = syncAndApply(['first', 'second', 'third'], {
    syncRepo: (target) => target === 'first' ? undefined : lateSyncs.promise,
    beforeApply(target) {
      ready.push(target);
      if (target === 'third') {
        lateCompletion.resolve();
      }
    },
    async apply() {
      assert.equal(active, false, 'applies do not overlap');
      active = true;
      applies++;
      if (applies === 1) {
        assert.deepEqual(ready, ['first']);
        firstApply.resolve();
        await finishFirstApply.promise;
      } else {
        assert.deepEqual(ready, ['first', 'second', 'third']);
        secondApply.resolve();
        await finishSecondApply.promise;
      }
      active = false;
    },
    afterApply: (target) => revealed.push(target),
    onError: unexpectedError,
  });

  await firstApply.promise;
  lateSyncs.resolve();
  await lateCompletion.promise;
  assert.deepEqual(revealed, []);
  assert.equal(applies, 1);
  finishFirstApply.resolve();
  await secondApply.promise;
  assert.deepEqual(revealed, ['first']);
  finishSecondApply.resolve();
  await refreshing;
  assert.deepEqual(revealed, ['first', 'second', 'third']);
  assert.equal(applies, 2);
});

test('sync, apply and reveal errors are reported and other repositories continue', async () => {
  const delayedSync = Promise.withResolvers();
  const firstReveal = Promise.withResolvers();
  const reported = [];
  const presets = [];
  const revealed = [];
  let applies = 0;
  const refreshing = syncAndApply(['first', 'second'], {
    syncRepo(target) {
      if (target === 'first') {
        throw new Error('sync failure');
      }
      return delayedSync.promise;
    },
    beforeApply: (target) => presets.push(target),
    apply() {
      if (++applies === 1) {
        throw new Error('apply failure');
      }
    },
    afterApply(target) {
      revealed.push(target);
      if (target === 'first') {
        firstReveal.resolve();
        throw new Error('reveal failure');
      }
    },
    onError: (stage, err, target) => reported.push([stage, err.message, target]),
  });

  await firstReveal.promise;
  delayedSync.resolve();
  await refreshing;
  assert.deepEqual(reported, [
    ['sync', 'sync failure', 'first'],
    ['apply', 'apply failure', undefined],
    ['reveal', 'reveal failure', 'first'],
  ]);
  assert.deepEqual(presets, ['first', 'second']);
  assert.deepEqual(revealed, ['first', 'second']);
  assert.equal(applies, 2);
});
