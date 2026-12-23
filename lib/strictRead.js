'use strict';

// Reading a catalog takes a file that can't be read for one that isn't there: right for a view, wrong for a publication,
// which would drop that item from every later session. The readers report such an error with noteReadError, which does
// nothing except inside readStrictly.

const ATTEMPTS = 4;
const RETRY_MS = 40;
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);

let noted = null; // the errors of the readStrictly call in progress

function noteReadError(err) {
  if (noted && typeof err?.code === 'string' && !ABSENT.has(err.code)) {
    noted.push(err);
  }
}

// The result of `read`, a synchronous function, when it met no such error. Else it is called again a few times, as another
// program (an antivirus) may hold a file for a moment, then the error is thrown.
function readStrictly(read) {
  for (let attempt = 1; ; attempt++) {
    const outer = noted;
    noted = [];
    let error;
    try {
      const result = read();
      error = noted[0];
      if (!error) {
        return result;
      }
    } finally {
      noted = outer;
    }
    if (attempt === ATTEMPTS) {
      throw error;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
  }
}

module.exports = { ATTEMPTS, noteReadError, readStrictly };
