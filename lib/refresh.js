'use strict';

// Each completion waits for the apply it joined. A completion during an apply needs another pass,
// since the running pass may already have read the catalog for that repository.
async function syncAndApply(targets, { syncRepo, beforeApply, apply, afterApply, onError }) {
  let chain = Promise.resolve();
  let pendingApply;

  function scheduleApply() {
    if (!pendingApply) {
      pendingApply = chain = chain.then(async () => {
        pendingApply = undefined;
        try {
          await apply();
        } catch (err) {
          onError('apply', err);
        }
      });
    }
    return pendingApply;
  }

  await Promise.all(
    targets.map(async (target) => {
      try {
        await syncRepo(target);
      } catch (err) {
        onError('sync', err, target);
      }
      beforeApply(target);
      await scheduleApply();
      try {
        await afterApply(target);
      } catch (err) {
        onError('reveal', err, target);
      }
    }),
  );
}

module.exports = { syncAndApply };
