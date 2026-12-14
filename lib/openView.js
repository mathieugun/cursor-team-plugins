'use strict';

const OPEN_COMMAND = 'teamPlugins.plugins.focus';
const OTHER_COMMAND = 'workbench.view.explorer';
const WAIT_MS = 500;
const POLL_MS = 25;

// Opens the Team Plugins view and makes sure Cursor draws it. After a reload Cursor can leave the side bar blank while it
// believes the view is open, and then ignores any request to open it until another view was shown (docs/code-shape.md).
// `run` executes a command, `isVisible` tells whether a section of the view is open on screen. A call made while another
// one runs gets the same promise: their steps must not mix.
function createViewOpener({ run, isVisible, log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let opening = null;

  async function shown() {
    for (let waited = 0; waited < WAIT_MS && !isVisible(); waited += POLL_MS) {
      await sleep(POLL_MS);
    }
    return isVisible();
  }

  async function open() {
    await run(OPEN_COMMAND);
    if (await shown()) {
      return;
    }
    await run(OTHER_COMMAND);
    await run(OPEN_COMMAND);
    log(`Cursor had left the Team Plugins view blank: ${(await shown()) ? 'drawn again' : 'could not draw it again'}`);
  }

  return () => {
    if (!opening) {
      opening = open().finally(() => {
        opening = null;
      });
    }
    return opening;
  };
}

module.exports = { OPEN_COMMAND, OTHER_COMMAND, WAIT_MS, createViewOpener };
