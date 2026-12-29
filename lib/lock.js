'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');

const HOSTNAME = os.hostname().replace(/\s+/g, '_') || 'local';
const MAX_RECOVERY_GEN = 100;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HEX_TOKEN = /^[0-9a-f]{16}$/;

function makeLockToken() {
  return `${process.pid} ${new Date().toISOString()} ${crypto.randomBytes(8).toString('hex')} ${HOSTNAME}`;
}

function parseLockOwner(content) {
  if (typeof content !== 'string') {
    return null;
  }
  const parts = content.trim().split(/\s+/);
  if ((parts.length !== 2 && parts.length !== 4) || !/^[1-9]\d*$/.test(parts[0]) || !ISO_UTC.test(parts[1])) {
    return null;
  }
  if (parts.length === 4 && !HEX_TOKEN.test(parts[2])) {
    return null;
  }
  const pid = Number(parts[0]);
  if (!Number.isSafeInteger(pid)) {
    return null;
  }
  const host = parts.length === 4 ? parts[3] : '';
  return { pid, host };
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

function localOwnerExited(owner) {
  return owner && (!owner.host || owner.host === HOSTNAME) && !isProcessAlive(owner.pid);
}

// Used by records tied to a long-lived lock owner, without taking or refreshing the lock.
function liveLockToken(lockFile) {
  let token;
  try {
    token = fs.readFileSync(lockFile, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  const owner = parseLockOwner(token);
  return owner && !localOwnerExited(owner) ? token : null;
}

// Publishes a complete owner record atomically via a temp file + hard link, so the destination never appears empty or
// half-written and an existing lock is never overwritten (linkSync fails with EEXIST).
function writeLockFile(file, content) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const buf = Buffer.from(content, 'utf8');
  const fd = fs.openSync(tmp, 'wx');
  try {
    try {
      let offset = 0;
      while (offset < buf.length) {
        const written = fs.writeSync(fd, buf, offset, buf.length - offset);
        if (written <= 0) {
          throw new Error(`short write to ${tmp}`);
        }
        offset += written;
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(tmp, file);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignored
    }
  }
}

// A lock or recovery claim is stale only when it is older than staleMs AND its owner record identifies a local process
// that has exited (process.kill(pid, 0) throws ESRCH). Empty, malformed, unreadable, foreign-host, and live-process
// locks are always treated as fresh (busy), except the one whose content the caller gives as `abandoned`.
function inspectLock(file, staleMs, abandoned) {
  let st;
  try {
    st = fs.statSync(file, { bigint: true });
  } catch (err) {
    return { state: err.code === 'ENOENT' ? 'vanished' : 'fresh' };
  }
  if (Date.now() - Number(st.mtimeMs) <= staleMs) {
    return { state: 'fresh' };
  }
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { state: err.code === 'ENOENT' ? 'vanished' : 'fresh' };
  }
  if (content !== abandoned && !localOwnerExited(parseLockOwner(content))) {
    return { state: 'fresh' };
  }
  const id = crypto
    .createHash('sha1')
    .update(`${st.dev}:${st.ino}:${st.mtimeNs}:${st.size}:${content}`)
    .digest('hex')
    .slice(0, 16);
  return { state: 'stale', id };
}

function sweepRecoveryClaims(lockFile, id) {
  const dir = path.dirname(lockFile);
  const prefix = `${path.basename(lockFile)}.recover-${id}-`;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) {
      continue;
    }
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      // ignored
    }
  }
}

// Immutable generation-chained recovery claims keyed by the stale lock's fingerprint: a caller never deletes another
// caller's claim to take over; it advances to gen + 1 only after confirming gen is stale and its local owner exited.
function acquireRecoveryClaim(lockFile, id, staleMs) {
  const claimToken = makeLockToken();
  for (let gen = 0; gen < MAX_RECOVERY_GEN; gen++) {
    const claimFile = `${lockFile}.recover-${id}-${gen}`;
    try {
      writeLockFile(claimFile, claimToken);
      return { claimFile, claimToken };
    } catch (err) {
      if (err.code !== 'EEXIST') {
        return null;
      }
      const info = inspectLock(claimFile, staleMs);
      if (info.state !== 'stale') {
        return null;
      }
    }
  }
  return null;
}

// abandoned: the content of a lock whose holder the caller has watched stop refreshing it (lib/windowCopies.js).
function acquireLockToken(lockFile, staleMs = 10 * 60 * 1000, { abandoned } = {}) {
  const token = makeLockToken();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeLockFile(lockFile, token);
      return token;
    } catch (err) {
      if (err.code !== 'EEXIST') {
        throw err;
      }
      const info = inspectLock(lockFile, staleMs, abandoned);
      if (info.state === 'vanished') {
        // vanished: its holder released it. Try again without deleting anything, since the file may already be
        // another window's fresh lock: only a confirmed-dead stale lock is ever removed.
        continue;
      }
      if (info.state !== 'stale') {
        return null;
      }
      const claim = acquireRecoveryClaim(lockFile, info.id, staleMs);
      if (!claim) {
        return null;
      }
      let replaced = false;
      try {
        const recheck = inspectLock(lockFile, staleMs, abandoned);
        if (recheck.state !== 'stale' || recheck.id !== info.id) {
          return null;
        }
        try {
          fs.unlinkSync(lockFile);
        } catch (unlinkErr) {
          if (unlinkErr.code !== 'ENOENT') {
            return null;
          }
        }
        replaced = true;
        try {
          writeLockFile(lockFile, token);
          return token;
        } catch (claimErr) {
          if (claimErr.code === 'EEXIST') {
            return null;
          }
          throw claimErr;
        }
      } finally {
        if (replaced) {
          sweepRecoveryClaims(lockFile, info.id);
        } else {
          releaseLock(claim.claimFile, claim.claimToken);
        }
      }
    }
  }
  return null;
}

function acquireLock(lockFile, staleMs = 10 * 60 * 1000) {
  return acquireLockToken(lockFile, staleMs) !== null;
}

function releaseLock(lockFile, token) {
  if (token !== undefined) {
    try {
      if (fs.readFileSync(lockFile, 'utf8') !== token) {
        return;
      }
    } catch {
      return;
    }
  }
  try {
    fs.unlinkSync(lockFile);
  } catch {
    // ignored
  }
}

const LOCK_HEARTBEAT_MS = 60 * 1000;

// Shows that the holder is still there. Never touches a lock that has another owner now.
function refreshLock(lockFile, token) {
  try {
    if (fs.readFileSync(lockFile, 'utf8') !== token) {
      return;
    }
    const now = new Date();
    fs.utimesSync(lockFile, now, now);
  } catch {
    // ignored
  }
}

// Runs fn (async) while holding the lock file. { kind: 'busy' } when another process holds it. The lock's mtime is
// refreshed every heartbeatMs, so a long operation (a 30-minute clone) is never taken for a stale lock (10 min).
async function withLock({ lockFile, heartbeatMs = LOCK_HEARTBEAT_MS }, fn) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const token = acquireLockToken(lockFile);
  if (!token) {
    return { kind: 'busy' };
  }
  const beat = setInterval(() => refreshLock(lockFile, token), heartbeatMs);
  if (beat.unref) {
    beat.unref();
  }
  try {
    return await fn();
  } finally {
    clearInterval(beat);
    releaseLock(lockFile, token);
  }
}

// For the short synchronous operations (plugin copy syncs): { kind: 'busy' } or { kind: 'done', value }.
function withLockSync(lockFile, fn) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const token = acquireLockToken(lockFile);
  if (!token) {
    return { kind: 'busy' };
  }
  try {
    return { kind: 'done', value: fn() };
  } finally {
    releaseLock(lockFile, token);
  }
}

// withLock, tried `attempts` times `delayMs` apart while another process holds it.
// -> { kind: 'done', value } or { kind: 'busy' } after the last attempt.
async function withLockRetry({ lockFile, attempts = 100, delayMs = 50 }, fn) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await withLock({ lockFile }, async () => ({ kind: 'done', value: await fn() }));
    if (result.kind === 'done') {
      return result;
    }
    if (attempt < attempts - 1) {
      await delay(delayMs);
    }
  }
  return { kind: 'busy' };
}

module.exports = { acquireLock, acquireLockToken, liveLockToken, refreshLock, releaseLock, withLock, withLockSync, withLockRetry, LOCK_HEARTBEAT_MS };
