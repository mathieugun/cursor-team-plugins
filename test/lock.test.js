'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acquireLock, releaseLock, withLock, withLockSync, withLockRetry } = require('../lib/lock');
const { tmpDir, rmDir } = require('./helpers');

test('acquireLock / releaseLock', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  assert.equal(acquireLock(lock), true);
  assert.equal(acquireLock(lock), false);
  releaseLock(lock);
  assert.equal(acquireLock(lock), true);
});

test('withLock', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'sub', 'x.lock');

  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, 'other');
  let called = false;
  assert.deepEqual(await withLock({ lockFile }, () => { called = true; }), { kind: 'busy' });
  assert.equal(called, false);
  fs.rmSync(lockFile);

  assert.equal(await withLock({ lockFile }, async () => 42), 42);
  assert.ok(!fs.existsSync(lockFile));

  await assert.rejects(
    withLock({ lockFile }, async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.ok(!fs.existsSync(lockFile));

  // the heartbeat keeps a long operation from being taken for a stale lock
  await withLock({ lockFile, heartbeatMs: 20 }, async () => {
    const hourAgo = new Date(Date.now() - 3600 * 1000);
    fs.utimesSync(lockFile, hourAgo, hourAgo);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(Date.now() - fs.statSync(lockFile).mtimeMs < 5000);
  });
});

test('withLockSync', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'x.lock');
  fs.writeFileSync(lockFile, 'other');
  assert.deepEqual(withLockSync(lockFile, () => 1), { kind: 'busy' });
  fs.rmSync(lockFile);
  assert.deepEqual(withLockSync(lockFile, () => 7), { kind: 'done', value: 7 });
  assert.ok(!fs.existsSync(lockFile));
  assert.throws(
    () =>
      withLockSync(lockFile, () => {
        throw new Error('boom');
      }),
    /boom/,
  );
  assert.ok(!fs.existsSync(lockFile));
});

test('a vanished lock is tried again, never deleted', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  fs.writeFileSync(lock, 'third window');
  const real = fs.statSync;
  let thrown = false;
  fs.statSync = (p, ...rest) => {
    if (!thrown && path.resolve(String(p)) === path.resolve(lock)) {
      thrown = true;
      const err = new Error('ENOENT: no such file or directory');
      err.code = 'ENOENT';
      throw err;
    }
    return real(p, ...rest);
  };
  try {
    assert.equal(acquireLock(lock), false);
  } finally {
    fs.statSync = real;
  }
  assert.ok(thrown);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'third window');
});

const LOCAL_HOST = os.hostname().replace(/\s+/g, '_') || 'local';

function deadPid() {
  const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  assert.equal(child.status, 0);
  assert.ok(child.pid > 0);
  return child.pid;
}

function writeDeadLock(file, ageMs = 20 * 60 * 1000, pid = deadPid()) {
  const when = new Date(Date.now() - ageMs);
  fs.writeFileSync(file, `${pid} ${when.toISOString()} deadbeef01234567 ${LOCAL_HOST}`);
  fs.utimesSync(file, when, when);
}

function lockFingerprint(file) {
  const st = fs.statSync(file, { bigint: true });
  const content = fs.readFileSync(file, 'utf8');
  return crypto
    .createHash('sha1')
    .update(`${st.dev}:${st.ino}:${st.mtimeNs}:${st.size}:${content}`)
    .digest('hex')
    .slice(0, 16);
}

function leftoverLockFiles(root, baseName = 'x.lock') {
  return fs.readdirSync(root).filter((n) => n.startsWith(`${baseName}.recover-`) || n.startsWith(`${baseName}.tmp-`));
}

test('acquireLock treats empty, malformed, foreign-host, and live-owner locks as busy even when old', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const old = new Date(Date.now() - 60 * 60 * 1000);
  const exited = deadPid();
  const cases = [
    ['empty', ''],
    ['malformed', 'stale-owner'],
    ['malformed-timestamp', `${exited} incomplete`],
    ['truncated-token', `${exited} ${old.toISOString()} deadbeef ${LOCAL_HOST}`],
    ['three-fields', `${exited} ${old.toISOString()} deadbeef01234567`],
    ['foreign-host', `${exited} ${old.toISOString()} deadbeef01234567 other-host.invalid`],
    ['live-owner', `${process.pid} ${old.toISOString()} deadbeef01234567 ${LOCAL_HOST}`],
  ];
  for (const [name, content] of cases) {
    const lock = path.join(root, `${name}.lock`);
    fs.writeFileSync(lock, content);
    fs.utimesSync(lock, old, old);
    assert.equal(acquireLock(lock), false, name);
    assert.equal(fs.readFileSync(lock, 'utf8'), content, name);
    assert.deepEqual(leftoverLockFiles(root, `${name}.lock`), [], name);
  }

  // A valid legacy 2-token lock (<pid> <iso>) whose local owner exited is reclaimed.
  const legacy = path.join(root, 'legacy.lock');
  fs.writeFileSync(legacy, `${exited} ${old.toISOString()}`);
  fs.utimesSync(legacy, old, old);
  assert.equal(acquireLock(legacy), true);
  assert.ok(fs.readFileSync(legacy, 'utf8').startsWith(`${process.pid} `));
  releaseLock(legacy);
});

test('writeLockFile loops on short writes and cleans up temp file on write failure', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');

  const realWriteSync = fs.writeSync;
  let chunks = 0;
  t.mock.method(fs, 'writeSync', (fd, buf, offset, length) => {
    chunks++;
    return realWriteSync(fd, buf, offset, Math.min(length, 5));
  });

  let seenContent = '';
  const res = withLockSync(lock, () => {
    seenContent = fs.readFileSync(lock, 'utf8');
    return 'ok';
  });
  t.mock.restoreAll();
  assert.deepEqual(res, { kind: 'done', value: 'ok' });
  assert.ok(chunks > 1, `expected multiple short writes, got ${chunks}`);
  assert.match(seenContent, new RegExp(`^${process.pid} \\d{4}-\\d{2}-\\d{2}T.* [0-9a-f]{16} `));
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(leftoverLockFiles(root), []);

  // A write failure cleans up the temp file and leaves no lock file behind.
  t.mock.method(fs, 'writeSync', () => {
    throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
  });
  assert.throws(() => acquireLock(lock), { code: 'ENOSPC' });
  t.mock.restoreAll();
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock loses cleanly when a creator pauses before linkSync publication and another worker wins', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');

  const realLinkSync = fs.linkSync;
  let injected = false;
  t.mock.method(fs, 'linkSync', (src, dst) => {
    if (!injected && dst === lock) {
      injected = true;
      fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()} winner ${LOCAL_HOST}`);
    }
    return realLinkSync(src, dst);
  });

  assert.equal(acquireLock(lock), false);
  assert.ok(injected);
  assert.match(fs.readFileSync(lock, 'utf8'), /winner/);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock does not delete a fresh lock that replaced a stale lock before recovery', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  writeDeadLock(lock);

  const realStatSync = fs.statSync;
  let injected = false;
  t.mock.method(fs, 'statSync', (p, opts) => {
    const st = realStatSync(p, opts);
    if (!injected && p === lock) {
      injected = true;
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()} caller-a-fresh ${LOCAL_HOST}`);
    }
    return st;
  });

  assert.equal(acquireLock(lock), false);
  assert.match(fs.readFileSync(lock, 'utf8'), /caller-a-fresh/);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock does not overwrite a fresh lock created in the mid-recovery gap', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  writeDeadLock(lock);

  const realUnlinkSync = fs.unlinkSync;
  let injected = false;
  t.mock.method(fs, 'unlinkSync', (p) => {
    realUnlinkSync(p);
    if (!injected && p === lock) {
      injected = true;
      fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()} caller-c-fresh ${LOCAL_HOST}`);
    }
  });

  assert.equal(acquireLock(lock), false);
  assert.match(fs.readFileSync(lock, 'utf8'), /caller-c-fresh/);
  assert.deepEqual(leftoverLockFiles(root), []);
});

test('acquireLock does not let Worker B take over when Worker A pauses after its final check before unlinkSync', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  const paused = path.join(root, 'paused');
  const resume = path.join(root, 'resume');
  writeDeadLock(lock);
  const id = lockFingerprint(lock);
  const claim0 = `${lock}.recover-${id}-0`;

  const lockPath = path.resolve(__dirname, '..', 'lib', 'lock.js');
  const workerScript = `
    const fs = require('fs');
    const lockLib = require(${JSON.stringify(lockPath)});
    const lock = ${JSON.stringify(lock)};
    const paused = ${JSON.stringify(paused)};
    const resume = ${JSON.stringify(resume)};
    const realUnlink = fs.unlinkSync;
    const waitBuf = new Int32Array(new SharedArrayBuffer(4));
    let pausedOnce = false;
    fs.unlinkSync = (p) => {
      if (!pausedOnce && p === lock) {
        pausedOnce = true;
        fs.writeFileSync(paused, String(process.pid));
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(resume) && Date.now() < deadline) {
          Atomics.wait(waitBuf, 0, 0, 10);
        }
      }
      return realUnlink(p);
    };
    const got = lockLib.acquireLock(lock);
    process.stdout.write(got ? 'ACQUIRED\\n' : 'BUSY\\n');
  `;

  const workerA = spawn(process.execPath, ['-e', workerScript], { stdio: ['ignore', 'pipe', 'pipe'] });
  let outA = '';
  let errA = '';
  workerA.stdout.on('data', (d) => {
    outA += d.toString();
  });
  workerA.stderr.on('data', (d) => {
    errA += d.toString();
  });
  const doneA = new Promise((resolve, reject) => {
    workerA.on('error', reject);
    workerA.on('close', (code) => resolve({ code, out: outA, err: errA }));
  });

  try {
    // Wait until Worker A has passed its final recheck and paused right before unlinkSync(lock).
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(paused) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(fs.existsSync(paused), `Worker A did not reach pause point (${errA})`);
    assert.ok(fs.existsSync(claim0), 'Worker A should hold claim-0');

    // Backdate Worker A's claim past staleMs: Worker B must still back off because Worker A's PID is alive.
    const old = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(claim0, old, old);
    assert.equal(acquireLock(lock), false);
    assert.equal(fs.existsSync(`${lock}.recover-${id}-1`), false);
  } finally {
    fs.writeFileSync(resume, 'go');
  }

  const resA = await doneA;
  assert.equal(resA.code, 0, resA.err);
  assert.equal(resA.err, '');
  assert.equal(resA.out.trim(), 'ACQUIRED');
  assert.ok(fs.readFileSync(lock, 'utf8').startsWith(`${workerA.pid} `));
  assert.deepEqual(leftoverLockFiles(root), []);
});

// Starts `count` node processes that race for `lock`; each holder creates `active` exclusively (a second holder at the
// same time would throw EEXIST), keeps it 80 ms, then releases. Resolves with each process's { code, out, err }.
function raceForLock(root, lock, count) {
  const active = path.join(root, 'active');
  const lockPath = path.resolve(__dirname, '..', 'lib', 'lock.js');
  const script = `
    const fs = require('fs');
    const lockLib = require(${JSON.stringify(lockPath)});
    const lock = ${JSON.stringify(lock)};
    const active = ${JSON.stringify(active)};
    if (lockLib.acquireLock(lock)) {
      const fd = fs.openSync(active, 'wx');
      fs.closeSync(fd);
      setTimeout(() => {
        fs.unlinkSync(active);
        lockLib.releaseLock(lock);
        process.stdout.write('ACQUIRED\\n');
      }, 80);
    }
  `;

  const runChild = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => {
        out += d.toString();
      });
      child.stderr.on('data', (d) => {
        err += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, err }));
    });

  return Promise.all(Array.from({ length: count }, runChild));
}

function assertOneHolderAtATime(results, root, lock) {
  for (const r of results) {
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, '');
  }
  const acquired = results.filter((r) => r.out.includes('ACQUIRED')).length;
  assert.ok(acquired >= 1, `expected at least 1 acquisition, got ${acquired}`);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(leftoverLockFiles(root), []);
}

test('concurrent workers racing on a dead lock and dead claim-0 advance to claim-1 with at most one winner', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  writeDeadLock(lock);
  const id = lockFingerprint(lock);
  const claim0 = `${lock}.recover-${id}-0`;
  writeDeadLock(claim0);

  const results = await raceForLock(root, lock, 4);
  assertOneHolderAtATime(results, root, lock);
});

test('multi-process stale-lock race allows at most one concurrent holder', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lock = path.join(root, 'x.lock');
  writeDeadLock(lock);

  const results = await raceForLock(root, lock, 6);
  assertOneHolderAtATime(results, root, lock);
});

test('withLock heartbeat and release do not touch a lock owned by someone else', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'x.lock');
  const backdated = new Date(Date.now() - 60 * 60 * 1000);

  await withLock({ lockFile, heartbeatMs: 20 }, async () => {
    fs.writeFileSync(lockFile, 'other-owner');
    fs.utimesSync(lockFile, backdated, backdated);
    await new Promise((resolve) => setTimeout(resolve, 80));
  });

  assert.equal(fs.existsSync(lockFile), true);
  assert.equal(fs.readFileSync(lockFile, 'utf8'), 'other-owner');
  assert.ok(Math.abs(fs.statSync(lockFile).mtimeMs - backdated.getTime()) < 2000);
});

test('withLockRetry runs fn at once when the lock is free', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'sub', 'x.lock');
  const result = await withLockRetry({ lockFile }, async () => 'value');
  assert.deepEqual(result, { kind: 'done', value: 'value' });
  assert.ok(!fs.existsSync(lockFile));
});

test('withLockRetry returns busy after its attempts when another token holds the lock', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'x.lock');
  assert.equal(acquireLock(lockFile), true); // a live owner: this process
  const owner = fs.readFileSync(lockFile, 'utf8');
  let called = false;
  const result = await withLockRetry({ lockFile, attempts: 3, delayMs: 1 }, () => {
    called = true;
  });
  assert.deepEqual(result, { kind: 'busy' });
  assert.equal(called, false);
  assert.equal(fs.readFileSync(lockFile, 'utf8'), owner);
  releaseLock(lockFile);
});

test('withLockRetry runs a throwing fn once, rejects with its error and releases the lock', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'x.lock');
  let calls = 0;
  await assert.rejects(
    withLockRetry({ lockFile, attempts: 3, delayMs: 1 }, () => {
      calls++;
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(calls, 1);
  assert.ok(!fs.existsSync(lockFile));
});

test('withLockRetry gets the lock when it is released between attempts', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const lockFile = path.join(root, 'x.lock');
  fs.writeFileSync(lockFile, 'other');
  setTimeout(() => fs.rmSync(lockFile), 30);
  const result = await withLockRetry({ lockFile, attempts: 200, delayMs: 5 }, () => 7);
  assert.deepEqual(result, { kind: 'done', value: 7 });
  assert.ok(!fs.existsSync(lockFile));
});
