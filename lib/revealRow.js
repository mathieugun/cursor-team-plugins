'use strict';

const TRIES = 5;
const WAIT_MS = 250; // Cursor groups the refreshes of 200 ms
const POLL_MS = 25;

// Selects a row of the tree and opens those above it, also while the view refreshes: `treeView.reveal` can then select
// nothing, even without an error, so the selection is checked and the call made again (docs/code-shape.md). `view` has
// the `visible`, `selection`, `reveal` and `onDidChangeSelection` of a TreeView, `refreshes` counts the refreshes of the tree.
// The function returned takes `find`, which gives the row's current node (none: the item is gone), and resolves to the
// id of the row selected, else null.
function createRowRevealer({ view, refreshes, log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const idsOf = (nodes) => nodes.map((n) => n.id);
  const running = new Set(); // the requests not finished: { id } of the row each one selects
  let newest = null; // the last request that found its row: the older ones stop at their next try

  // `reported()`: the ids Cursor last said are selected, null when it said nothing since the start
  async function run(request, find, focus, reported) {
    // a call already made can't be cancelled: the row it selects is not one the user selected
    const older = [...running].filter((r) => r !== request);
    let id = null;
    let error = null;
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (attempt && newest !== request) {
        return null;
      }
      const node = find();
      if (!node) {
        return null;
      }
      id = node.id;
      if (!attempt) {
        request.id = id;
        newest = request;
      }
      // Never takes the view back from a user who has moved on. An event that came during a refresh can be empty: the
      // selection as it is now then tells.
      let last = reported() || [];
      if (reported() && last.length === 0) {
        last = idsOf(view.selection);
      }
      const theirs = last.length > 0 && !last.includes(id) && !last.every((s) => older.some((r) => r.id === s));
      if (attempt && (!view.visible || theirs)) {
        return null;
      }
      const lastBefore = reported();
      const count = refreshes();
      error = null;
      try {
        await view.reveal(node, { select: true, focus: focus && attempt === 0, expand: true });
      } catch (err) {
        error = err;
      }
      // During a refresh the selection reads as empty, then the old one is back, with no event: when the row may have
      // been selected before, only an event or a try without a refresh shows that this call selected it.
      const done = () =>
        !error &&
        idsOf(view.selection).includes(id) &&
        (refreshes() === count || (reported() !== lastBefore && reported().includes(id)));
      for (let waited = 0; waited < WAIT_MS && !done(); waited += POLL_MS) {
        await sleep(POLL_MS);
      }
      if (done()) {
        return id;
      }
    }
    const why = error ? (error.message ? error.message : String(error)) : 'the view kept refreshing';
    log(`cannot reveal ${id}: ${why}`);
    return null;
  }

  return async (find, { focus = false } = {}) => {
    let reported = null;
    const request = { id: null };
    running.add(request);
    const listener = view.onDidChangeSelection((e) => {
      reported = idsOf(e.selection);
    });
    try {
      return await run(request, find, focus, () => reported);
    } finally {
      running.delete(request);
      listener.dispose();
    }
  };
}

module.exports = { TRIES, WAIT_MS, POLL_MS, createRowRevealer };
