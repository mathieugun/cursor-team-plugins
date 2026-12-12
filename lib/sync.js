'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describeRemote, remoteResult, redactUrls } = require('./remoteErrors');
const { verifyCheckout, captureCheckout, validateCheckout } = require('./checkout');

// The result with the credentials of URLs removed from its message (a new object; the other fields are untouched).
function redacted(result) {
  if (result && typeof result.message === 'string') {
    return { ...result, message: redactUrls(result.message) };
  }
  return result;
}

// fs.rmSync can fail on read-only files, including the objects and packs git writes on Windows. Add write permission
// without removing permissions such as directory traversal, then retry.
function removeTree(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return;
  } catch {
    if (!fs.existsSync(target)) {
      return;
    }
  }
  const makeWritable = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      return;
    }
    try {
      fs.chmodSync(p, st.mode | 0o200);
    } catch {
      // ignored
    }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) {
        makeWritable(path.join(p, name));
      }
    }
  };
  makeWritable(target);
  fs.rmSync(target, { recursive: true, force: true });
}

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
// locks are always treated as fresh (busy).
function inspectLock(file, staleMs) {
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
  const owner = parseLockOwner(content);
  if (!owner || (owner.host && owner.host !== HOSTNAME) || isProcessAlive(owner.pid)) {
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

function acquireLockToken(lockFile, staleMs = 10 * 60 * 1000) {
  const token = makeLockToken();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeLockFile(lockFile, token);
      return token;
    } catch (err) {
      if (err.code !== 'EEXIST') {
        throw err;
      }
      const info = inspectLock(lockFile, staleMs);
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
        const recheck = inspectLock(lockFile, staleMs);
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

// Network git commands have no total limit (a first clone may take long) but are stopped after this long without
// output (--progress keeps a transfer talking): this is the default, `syncManaged` takes an `idleMs` (the tests make it
// short); CHECK_IDLE_MS is for the quick repository check.
const NETWORK_IDLE_MS = 2 * 60 * 1000;
const CHECK_IDLE_MS = 30 * 1000;
const INDEX_LOCK_STALE_MS = 60 * 1000;
const LOCK_HEARTBEAT_MS = 60 * 1000;

// Removes <repo>/.git/index.lock when it is older than maxAgeMs (left by a killed git: every later git command that
// writes the index fails). Safe because it is called only while holding the sync lock: no git of this extension runs,
// and no other git holds an index lock for a minute. Returns true when it removed the file; never throws.
function removeStaleIndexLock(repo, log = () => {}, maxAgeMs = INDEX_LOCK_STALE_MS) {
  const file = path.join(repo, '.git', 'index.lock');
  try {
    const age = Date.now() - fs.statSync(file).mtimeMs;
    if (age <= maxAgeMs) {
      return false;
    }
    fs.unlinkSync(file);
    log(`removed a stale ${file} (${Math.round(age / 1000)} s old)`);
    return true;
  } catch {
    return false;
  }
}

// Runs fn (async) while holding the lock file. { kind: 'busy' } when another process holds it. The lock's mtime is
// refreshed every heartbeatMs, so a long operation (a 30-minute clone) is never taken for a stale lock (10 min).
async function withLock({ lockFile, repo, log = () => {}, heartbeatMs = LOCK_HEARTBEAT_MS }, fn) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const token = acquireLockToken(lockFile);
  if (!token) {
    return { kind: 'busy' };
  }
  const beat = setInterval(() => {
    try {
      if (fs.readFileSync(lockFile, 'utf8') !== token) {
        return;
      }
      const now = new Date();
      fs.utimesSync(lockFile, now, now);
    } catch {
      // ignored
    }
  }, heartbeatMs);
  if (beat.unref) {
    beat.unref();
  }
  try {
    if (repo) {
      removeStaleIndexLock(repo, log);
    }
    return await fn();
  } finally {
    clearInterval(beat);
    releaseLock(lockFile, token);
  }
}

// For the short synchronous operations (partial-copy syncs): { kind: 'busy' } or { kind: 'done', value }.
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

const TEMP_CLONE_RE = /\.tmp-\d+(?:-\d+)?$/;

function isTempCloneName(name) {
  return TEMP_CLONE_RE.test(name);
}

// Removes the temporary clones (<managed clone>.tmp-<pid>-<timestamp>) that a failed or killed clone left. Called while holding the lock.
function removeLeftovers(managedRepo, log = () => {}) {
  const parent = path.dirname(managedRepo);
  const prefix = `${path.basename(managedRepo)}.tmp-`;
  let names;
  try {
    names = fs.readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !isTempCloneName(name)) {
      continue;
    }
    const full = path.join(parent, name);
    try {
      removeTree(full);
      log(`removed leftover ${full}`);
    } catch (err) {
      log(`cannot remove leftover ${full}: ${err.message}`);
    }
  }
}

async function renameWithRetry(from, to, attempts = 5, delayMs = 500) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= attempts || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

// Writes the result and the time to the state file. The server's default branch is kept across results that don't
// know it (an offline or failed sync): it is the last one a result recorded. Returns the record, written or not.
function writeState(stateFile, result) {
  const record = { ...result, at: new Date().toISOString() };
  if (typeof result.defaultBranch !== 'string' || result.defaultBranch === '') {
    try {
      const previous = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (previous && typeof previous.defaultBranch === 'string' && previous.defaultBranch !== '') {
        record.defaultBranch = previous.defaultBranch;
      }
    } catch {
      // no previous state, or a broken one
    }
  }
  let tmp;
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    tmp = `${stateFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(record));
    fs.renameSync(tmp, stateFile);
  } catch {
    if (tmp) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // ignored
      }
    }
    // the state file is informative only
  }
  return record;
}

async function syncManaged({
  run,
  managedRepo,
  repoUrl,
  branch,
  lockFile,
  stateFile,
  log = () => {},
  idleMs = NETWORK_IDLE_MS,
  machine = '',
}) {
  const locked = await withLock({ lockFile, repo: managedRepo, log }, () =>
    syncLocked({ run, managedRepo, repoUrl, branch, log, idleMs, machine }).catch((err) => ({
      kind: 'error',
      message: err.message,
    })),
  );
  if (locked.kind === 'busy') {
    return locked;
  }
  return writeState(stateFile, redacted(locked));
}

// Whether a timed sync can be skipped: the state file records a sync (not an error, not an unreachable server) by any
// window less than half an interval ago. Startup, Sync now and settings changes always sync.
function recentlySynced(state, intervalMs, now = Date.now()) {
  const failed = ['error', 'busy', 'offline'];
  if (!state || !state.kind || failed.includes(state.kind) || typeof state.at !== 'string') {
    return false;
  }
  const at = Date.parse(state.at);
  if (!Number.isFinite(at)) {
    return false;
  }
  const age = now - at;
  return age >= 0 && age < intervalMs / 2;
}

// Wraps `run` so that every git command is logged as `git <args> -> <code>: <stderr>`, without the credentials of URLs.
function logged(run, log) {
  return async (args, cwd, timeoutMs, opts) => {
    const r = await run(args, cwd, timeoutMs, opts);
    log(redactUrls(`git ${args.join(' ')} -> ${r.code}${r.stderr ? `: ${r.stderr}` : ''}`));
    return r;
  };
}

// Parses `git status --porcelain=v1 -uall -z` (untrimmed) into [{ path, status, from? }], in git's order.
function parseStatusZ(text) {
  const tokens = String(text).split('\0');
  const files = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '') {
      continue;
    }
    const xy = token.slice(0, 2);
    const entry = { path: token.slice(3) };
    let from;
    if (xy[0] === 'R' || xy[0] === 'C') {
      from = tokens[++i];
    }
    if (xy === '??') {
      entry.status = 'untracked';
    } else if (xy.includes('D')) {
      entry.status = 'deleted';
    } else if (xy[0] === 'R') {
      entry.status = 'renamed';
    } else if (xy[0] === 'A') {
      entry.status = 'added';
    } else {
      entry.status = 'modified';
    }
    if (from !== undefined) {
      entry.from = from;
    }
    files.push(entry);
  }
  return files;
}

// The uncommitted files and the number of commits ahead of the upstream. A failing `git status` throws: it never reads
// as "no changes" (a missing upstream, which makes the ahead count fail, is normal and reads as 0).
async function localChanges({ run, repo, head = 'HEAD', upstream = '@{u}' }) {
  const status = await run(['status', '--porcelain=v1', '-uall', '-z'], repo, undefined, { trim: false });
  if (status.code !== 0) {
    throw new Error(redactUrls(`git status failed: ${status.stderr}`));
  }
  const files = parseStatusZ(status.stdout);
  const count = await run(['rev-list', '--count', `${upstream}..${head}`], repo);
  const ahead = count.code === 0 ? Number(count.stdout) || 0 : 0;
  return { files, ahead };
}

// Keeps the current upstream tip under refs/team-plugins/upstream. A squash or rebase merge rewrites the pushed commits
// and the server deletes the branch, so after `fetch --prune` nothing else records that they were pushed. Failures are
// ignored (no upstream yet, an empty repository).
async function rememberUpstream(git, repo) {
  const tip = await git(['rev-parse', '--verify', '--quiet', '@{u}'], repo);
  if (tip.code === 0 && tip.stdout !== '') {
    await git(['update-ref', 'refs/team-plugins/upstream', tip.stdout], repo);
  }
}

// The changes that block a switch: { files, unpushed }, the uncommitted files and the commits of local branches that no
// remote branch and no ref under refs/team-plugins/ has (the saved upstream tip, an interrupted switch's target, the
// tips of branches a switch deleted). Works on a branch without upstream. A failing git command throws: it never reads
// as "no changes".
async function blockingChanges({ run, repo }) {
  await rememberUpstream(run, repo);
  const check = async (args) => {
    const r = await run(args, repo);
    if (r.code !== 0) {
      throw new Error(redactUrls(`git ${args.join(' ')} failed: ${r.stderr}`));
    }
    return r.stdout;
  };
  // -uall: each untracked file counts, as in Local changes (not one line per new folder)
  const status = await check(['status', '--porcelain', '-uall']);
  const unpushed = await check(['rev-list', '--count', '--branches', '--not', '--remotes', '--glob=refs/team-plugins/*']);
  return { files: status.split(/\r?\n/).filter((l) => l !== '').length, unpushed: Number(unpushed) || 0 };
}

// The repository-relative paths (POSIX, sorted, once each) a push would carry: the uncommitted files (a rename: both
// paths) and, when commits are unpushed, the files they changed. Throws if status or the diff of unpushed commits fails.
async function changedPaths({ run, repo, head = 'HEAD', upstream = '@{u}' }) {
  const { files, ahead } = await localChanges({ run, repo, head, upstream });
  const paths = new Set();
  for (const f of files) {
    paths.add(f.path);
    if (f.from) {
      paths.add(f.from);
    }
  }
  if (ahead > 0) {
    // --no-renames: a moved file lists its old path too (the push deletes it there)
    const diff = await run(
      ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', '-z', `${upstream}...${head}`],
      repo,
      undefined,
      { trim: false },
    );
    if (diff.code !== 0) {
      throw new Error(redactUrls(`git diff failed: ${diff.stderr}`));
    }
    for (const p of diff.stdout.split('\0')) {
      if (p !== '') {
        paths.add(p);
      }
    }
  }
  return [...paths].sort();
}

// [major, minor, patch] of the text `git version` prints (e.g. 'git version 2.47.0.windows.1'), or null.
function gitVersionOf(text) {
  const m = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
}

// The files where the team's changes (as of the last fetch) and the local ones (uncommitted, untracked or committed)
// touch the same lines or the same new path. Changes nothing in the clone. Needs git 2.38 (merge-tree --write-tree).
async function checkConflicts({ run, repo, files, head = 'HEAD', upstream = '@{u}' }) {
  const v = await run(['version'], repo);
  const ver = v.code === 0 ? gitVersionOf(v.stdout) : null;
  if (ver && (ver[0] < 2 || (ver[0] === 2 && ver[1] < 38))) {
    throw new Error(
      `git 2.38 or later is needed to merge team updates (it finds conflicts with git merge-tree --write-tree); this git is ${ver.join('.')}: update git`,
    );
  }
  const conflicts = new Set();
  const stash = await run(['stash', 'create'], repo);
  if (stash.code !== 0) {
    throw new Error(redactUrls(`git stash create failed: ${stash.stderr}`));
  }
  const w = stash.stdout || head;
  // quotePath off: names with non-ASCII characters are printed as they are, as `status -z` and `diff -z` give them
  const merge = await run(['-c', 'core.quotePath=false', 'merge-tree', '--write-tree', '--name-only', upstream, w], repo);
  if (merge.code === 1) {
    for (const line of merge.stdout.split(/\r?\n/).slice(1)) {
      if (line === '') {
        break;
      }
      conflicts.add(line);
    }
  } else if (merge.code !== 0) {
    throw new Error(redactUrls(`git merge-tree failed: ${merge.stderr}`));
  }
  const untracked = files.filter((f) => f.status === 'untracked').map((f) => f.path);
  if (untracked.length > 0) {
    const diff = await run(['diff', '--name-only', '-z', `${head}...${upstream}`], repo, undefined, { trim: false });
    if (diff.code !== 0) {
      throw new Error(redactUrls(`git diff failed: ${diff.stderr}`));
    }
    const team = new Set(diff.stdout.split('\0').filter((n) => n !== ''));
    for (const p of untracked) {
      if (team.has(p)) {
        conflicts.add(p);
      }
    }
  }
  return [...conflicts].sort();
}

// The git arguments for a team-plugins-git: document: `show <rev>:<file>` of a repository's HEAD or of a full object id
// (a commit, or the tree of a skill folder the user last saw, with a path relative to it), never anything the URI could turn into a git option or another repository. null when
// the request is anything else.
function revFileArgs(request, repoDir) {
  if (
    !request ||
    typeof request.rev !== 'string' ||
    !/^(HEAD|[0-9a-f]{40}|[0-9a-f]{64})$/.test(request.rev) ||
    typeof request.path !== 'string' ||
    request.path === ''
  ) {
    return null;
  }
  if (typeof request.repo !== 'string' || !repoDir || path.resolve(request.repo) !== path.resolve(repoDir)) {
    return null;
  }
  return ['show', `${request.rev}:${request.path}`];
}

// Asks the server for its HEAD (and for `branch` when given) without touching any clone: { kind: 'reachable',
// defaultBranch, empty }, or the classified failure (kind 'offline' or 'error', with reason, message, actions).
async function checkRemote({ run, cwd, repoUrl, branch = '', idleMs = NETWORK_IDLE_MS }) {
  const args = ['ls-remote', '--symref', '--', repoUrl, 'HEAD'];
  if (branch) {
    args.push(`refs/heads/${branch}`);
  }
  const r = await run(args, cwd, 0, { idleMs });
  if (r.code !== 0) {
    return redacted(remoteResult(r, { url: repoUrl, branch, op: 'read' }, `cannot reach ${repoUrl}: ${r.stderr}`));
  }
  const m = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(r.stdout);
  const defaultBranch = m ? m[1] : '';
  if (branch && !r.stdout.split(/\r?\n/).some((line) => line.endsWith(`\trefs/heads/${branch}`))) {
    return redacted({
      kind: 'error',
      reason: 'branchNotFound',
      defaultBranch,
      ...describeRemote('branchNotFound', { url: repoUrl, branch }),
    });
  }
  return { kind: 'reachable', defaultBranch, empty: r.stdout === '' };
}

// The server's branches, without touching any clone: { kind: 'reachable', defaultBranch, branches } (the names sorted,
// once each; both empty for an empty repository), or the classified failure like checkRemote's.
async function listRemoteBranches({ run, cwd, repoUrl, idleMs = NETWORK_IDLE_MS }) {
  // not --heads: it leaves out the `ref: ... HEAD` line that names the default branch
  const r = await run(['ls-remote', '--symref', '--', repoUrl, 'HEAD', 'refs/heads/*'], cwd, 0, { idleMs });
  if (r.code !== 0) {
    return redacted(remoteResult(r, { url: repoUrl, op: 'read' }, `cannot reach ${repoUrl}: ${r.stderr}`));
  }
  const m = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(r.stdout);
  const names = new Set();
  for (const line of r.stdout.split(/\r?\n/)) {
    const b = /^[0-9a-f]+\trefs\/heads\/(.+)$/.exec(line);
    if (b) {
      names.add(b[1]);
    }
  }
  const branches = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { kind: 'reachable', defaultBranch: m ? m[1] : '', branches };
}

// The ref that keeps the tip of a local branch a switch deletes. One level only (`%` -> `%25`, `/` -> `%2F`): kept
// as is, `old/wip` would make `old/wip/x` impossible (git refuses a ref below another), and that switch would fail at
// every sync.
function oldBranchRef(branch) {
  return `refs/team-plugins/old/${branch.replace(/%/g, '%25').replace(/\//g, '%2F')}`;
}

// Switches the managed clone to repoUrl and branch `target` in place. It is never deleted or renamed: Windows refuses
// both while Cursor has a plugin folder of it registered (EPERM), in every window. Ordered so that a failure at any
// step leaves a state the next sync completes: the URL changes last, and the fetched target stays in
// refs/team-plugins/switch until the end, so the switched branch never counts as unpushed on a retry. Pushed commits
// don't block a switch, so the tip of each local branch it deletes is kept as refs/team-plugins/old/<branch> first
// (a branch whose tip wasn't kept is never deleted).
async function switchInPlace({ git, managedRepo, repoUrl, target, urlChanged, base, checkLocal, idleMs = NETWORK_IDLE_MS, log = () => {} }) {
  const location = { run: git, repo: managedRepo };
  const SWITCH_REF = 'refs/team-plugins/switch';
  const failed = (r) => ({
    kind: 'error',
    message: `switching the managed clone to ${repoUrl} (${target}) failed: ${r.stderr}`,
  });
  const fetch = await git(
    ['fetch', '--progress', '--no-tags', '--', repoUrl, `+refs/heads/${target}:${SWITCH_REF}`],
    managedRepo,
    0,
    { idleMs },
  );
  if (fetch.code !== 0) {
    return remoteResult(fetch, { url: repoUrl, branch: target, op: 'read' }, failed(fetch).message);
  }
  const captured = await validateCheckout({ ...location, candidate: base, ref: SWITCH_REF });
  if (!captured.ok) {
    return { kind: 'error', message: captured.message };
  }
  const blocked = await checkLocal();
  if (blocked) {
    return blocked;
  }
  const { candidate } = captured;
  const ready = await validateCheckout({ ...location, candidate });
  if (!ready.ok) {
    return { kind: 'error', message: ready.message };
  }
  const steps = [['checkout', '-B', target, candidate.tip]];
  if (urlChanged) {
    steps.push(['remote', 'set-url', 'origin', repoUrl]);
  }
  steps.push(['config', `branch.${target}.remote`, 'origin'], ['config', `branch.${target}.merge`, `refs/heads/${target}`]);
  for (const step of steps) {
    const r = await git(step, managedRepo);
    if (r.code !== 0) {
      return failed(r);
    }
  }
  const refs = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], managedRepo);
  if (refs.code !== 0) {
    return failed(refs);
  }
  for (const b of refs.stdout.split(/\r?\n/).filter((n) => n !== '' && n !== target)) {
    const tip = await git(['rev-parse', '--verify', `refs/heads/${b}`], managedRepo);
    if (tip.code !== 0) {
      return failed(tip);
    }
    const kept = oldBranchRef(b);
    const keep = await git(['update-ref', kept, tip.stdout], managedRepo);
    if (keep.code !== 0) {
      return failed(keep);
    }
    const r = await git(['branch', '-D', b], managedRepo);
    if (r.code !== 0) {
      return failed(r);
    }
    log(`deleted local branch ${b} of the managed clone (was ${tip.stdout}, kept as ${kept})`);
  }
  await git(['update-ref', '-d', SWITCH_REF], managedRepo);
  // result ignored: the next sync fetches
  await git(['fetch', '--progress', '--prune', 'origin'], managedRepo, 0, { idleMs });
  const head = (await git(['rev-parse', 'HEAD'], managedRepo)).stdout;
  return { kind: 'switched', head, branch: target };
}

// The sync under the lock. Every result after the server answered carries its default branch.
async function syncLocked(options) {
  const known = {};
  const result = await syncChecked(options, known);
  if (typeof known.defaultBranch === 'string' && result && result.defaultBranch === undefined) {
    return { ...result, defaultBranch: known.defaultBranch };
  }
  return result;
}

// `known.defaultBranch` is set once the server's answer is in.
async function syncChecked(
  { run, managedRepo, repoUrl, branch, log, idleMs = NETWORK_IDLE_MS, machine = '' },
  known,
) {
  const git = logged(run, log);

  // we hold the lock: no other window is cloning
  removeLeftovers(managedRepo, log);

  const clone = async () => {
    const parent = path.dirname(managedRepo);
    fs.mkdirSync(parent, { recursive: true });
    const tmp = `${managedRepo}.tmp-${process.pid}-${Date.now()}`;
    const args = ['clone', '--progress'];
    if (branch) {
      args.push('--branch', branch);
    }
    args.push('--', repoUrl, tmp);
    const r = await git(args, parent, 0, { idleMs });
    if (r.code !== 0) {
      removeTree(tmp);
      return remoteResult(r, { url: repoUrl, branch, op: 'read' }, `git clone failed: ${r.stderr}`);
    }
    try {
      await renameWithRetry(tmp, managedRepo);
    } catch (err) {
      try {
        removeTree(tmp);
      } catch {
        // ignored
      }
      return { kind: 'error', message: `cannot move the new clone into place: ${err.code || err.message}` };
    }
    const head = await git(['rev-parse', 'HEAD'], managedRepo);
    return { kind: 'cloned', head: head.stdout };
  };

  // A git command that fails (git missing, a wrong git.path, a timeout) must never read as "clean": the clone is
  // deleted only when git confirmed a different URL or branch and no local work.
  const cannot = (args, r) => ({
    kind: 'error',
    message: `cannot check the managed clone: git ${args.join(' ')} failed: ${r.stderr}`,
  });
  let remote = null; // null: no clone yet
  if (fs.existsSync(managedRepo)) {
    const remoteArgs = ['remote', 'get-url', 'origin'];
    remote = await git(remoteArgs, managedRepo);
    if (remote.code !== 0) {
      if (fs.existsSync(path.join(managedRepo, '.git'))) {
        return cannot(remoteArgs, remote);
      }
      removeTree(managedRepo); // not a clone: no .git, so nothing of the user's
      remote = null;
    } else {
      const verified = await verifyCheckout(git, managedRepo);
      if (!verified.ok) {
        return { kind: 'error', message: verified.message };
      }
      await rememberUpstream(git, managedRepo);
    }
  }
  // every sync asks the server first (one ls-remote, also before a clone): the default branch, which can change after
  // the clone (origin/HEAD is only the default at clone time), and whether the followed branch still exists
  let cwd = managedRepo;
  if (!remote) {
    cwd = path.dirname(managedRepo);
    fs.mkdirSync(cwd, { recursive: true });
  }
  const check = await checkRemote({ run: git, cwd, repoUrl, branch, idleMs });
  if (check.kind !== 'reachable') {
    return check;
  }
  known.defaultBranch = check.defaultBranch;
  if (!remote) {
    return clone();
  }
  const desired = branch || check.defaultBranch; // empty repository: no branch yet
  const configuredOrigin = remote.stdout === repoUrl ? remote.stdout : (await git(['config', '--get', 'remote.origin.url'], managedRepo)).stdout;
  const urlChanged = remote.stdout !== repoUrl && configuredOrigin !== repoUrl;
  let current = '';
  if (urlChanged || desired) {
    // fails on an empty repository (no commit yet): then only the checks below decide
    const b = await git(['rev-parse', '--abbrev-ref', 'HEAD'], managedRepo);
    current = b.code === 0 ? b.stdout : '?';
  }
  const mismatch = urlChanged || (desired !== '' && current !== desired);
  if (mismatch) {
    const captured = await captureCheckout({
      run: git,
      repo: managedRepo,
      expectedOrigin: remote.stdout,
      expectedBranch: current !== '?' && current !== 'HEAD' ? current : '',
      allowIncomplete: true,
    });
    if (!captured.ok) {
      return { kind: 'error', message: captured.message };
    }
    const checkLocal = async () => {
      let blocking;
      try {
        blocking = await blockingChanges({ run: git, repo: managedRepo });
      } catch (err) {
        return { kind: 'error', message: `cannot check the managed clone: ${err.message}` };
      }
      if (blocking.files > 0 || blocking.unpushed > 0) {
        return {
          kind: 'error',
          reason: 'localChanges',
          message: `the managed clone on ${machine || 'this machine'} follows ${remote.stdout} (${current}) and has local changes, so it can't switch to ${desired || 'the default branch'}: push them to a new branch or discard them first`,
        };
      }
      return null;
    };
    const blocked = await checkLocal();
    if (blocked) {
      return blocked;
    }
    if (!desired) {
      return { kind: 'error', message: `${repoUrl} has no branch yet: the managed clone can't switch to it` };
    }
    return switchInPlace({ git, managedRepo, repoUrl, target: desired, urlChanged, base: captured.candidate, checkLocal, idleMs, log });
  }

  const fetch = await git(['fetch', '--progress', '--prune', 'origin'], managedRepo, 0, { idleMs });
  if (fetch.code !== 0) {
    return remoteResult(
      fetch,
      { url: repoUrl, branch: desired, op: 'read' },
      `git fetch failed: ${fetch.stderr}`,
    );
  }
  const location = { run: git, repo: managedRepo };
  const captured = await captureCheckout({
    ...location, expectedOrigin: remote.stdout, expectedBranch: desired, expectedUpstream: desired, bindUpstream: true,
  });
  if (!captured.ok && captured.reason === 'upstream') {
    // the followed branch was deleted on the server: `fetch --prune` succeeded and removed its remote-tracking ref
    const cur = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], managedRepo)).stdout;
    const tracking = await git(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${cur}`], managedRepo);
    if (tracking.code !== 0) {
      const described = describeRemote('branchNotFound', { url: repoUrl, branch: cur });
      // following the default branch already: Switch to default branch would change nothing
      const actions = branch ? described.actions : described.actions.filter((a) => a !== 'switchToDefault');
      return { kind: 'error', reason: 'branchNotFound', ...described, actions };
    }
  }
  if (!captured.ok) {
    return { kind: 'error', message: captured.message };
  }
  const { candidate } = captured;
  const { head } = candidate;
  const counts = await git(['rev-list', '--left-right', '--count', `${head}...${candidate.tip}`], managedRepo);
  if (counts.code !== 0) {
    return { kind: 'error', message: `cannot compare the managed checkout to its upstream: ${counts.stderr}` };
  }
  const behind = Number(counts.stdout.split(/\s+/)[1]) || 0;
  if (behind === 0) {
    return { kind: 'upToDate', head };
  }
  const local = await localChanges({ ...location, head, upstream: candidate.tip });
  const conflicts = await checkConflicts({ ...location, files: local.files, head, upstream: candidate.tip });
  const ready = await validateCheckout({ ...location, candidate });
  if (!ready.ok) {
    return { kind: 'error', message: ready.message };
  }
  if (conflicts.length > 0) {
    return { kind: 'conflict', head, upstream: candidate.tip, behind, files: conflicts };
  }
  // the exit code of an autostash rebase can't be trusted (a conflicting stash pop exits 0): conflicts were checked above
  const rebase = await git(['rebase', '--autostash', candidate.tip], managedRepo);
  if (rebase.code !== 0) {
    await git(['rebase', '--abort'], managedRepo);
    return { kind: 'error', message: `git rebase failed: ${rebase.stderr}` };
  }
  const unmerged = await git(['diff', '--name-only', '--diff-filter=U', '-z'], managedRepo, undefined, { trim: false });
  if (unmerged.code !== 0) {
    return { kind: 'error', message: `git diff failed: ${unmerged.stderr}` };
  }
  const left = unmerged.stdout.split('\0').filter((n) => n !== '');
  if (left.length > 0) {
    return {
      kind: 'error',
      message: `conflict markers left in ${left.join(', ')}: resolve them in the repository folder`,
    };
  }
  const newHead = (await git(['rev-parse', 'HEAD'], managedRepo)).stdout;
  return {
    kind: 'updated',
    from: head,
    to: newHead,
    commits: behind,
    kept: local.files.length + local.ahead,
  };
}

function discardResult(locked) {
  if (locked.kind === 'busy') {
    return { ok: false, busy: true, message: 'another Cursor window is syncing the team plugins: try again in a moment' };
  }
  return redacted(locked);
}

async function prepareDiscard({ run, managedRepo, lockFile, log = () => {} }) {
  return discardResult(await withLock({ lockFile, repo: managedRepo, log }, () =>
    captureCheckout({ run, repo: managedRepo, bindUpstream: true }),
  ));
}

async function discardLocalChanges({ run, managedRepo, lockFile, candidate, log = () => {} }) {
  const locked = await withLock({ lockFile, repo: managedRepo, log }, async () => {
    const location = { run, repo: managedRepo };
    const ready = candidate
      ? await validateCheckout({ ...location, candidate })
      : await captureCheckout({ ...location, bindUpstream: true });
    if (!ready.ok) {
      return ready;
    }
    const reset = await run(['reset', '--hard', ready.candidate.tip], managedRepo);
    if (reset.code !== 0) {
      return { ok: false, message: `git reset failed: ${reset.stderr}` };
    }
    const clean = await run(['clean', '-fd'], managedRepo);
    if (clean.code !== 0) {
      return { ok: false, message: `git clean failed: ${clean.stderr}` };
    }
    return { ok: true, message: 'local changes discarded' };
  });
  return discardResult(locked);
}

async function localStatus({ run, repoDir }) {
  const r = await run(['rev-parse', 'HEAD'], repoDir);
  return { kind: 'local', head: r.code === 0 ? r.stdout : null };
}

module.exports = {
  removeTree,
  acquireLock,
  releaseLock,
  withLock,
  withLockSync,
  removeStaleIndexLock,
  isTempCloneName,
  removeLeftovers,
  NETWORK_IDLE_MS,
  CHECK_IDLE_MS,
  checkRemote,
  listRemoteBranches,
  rememberUpstream,
  blockingChanges,
  oldBranchRef,
  writeState,
  logged,
  redacted,
  parseStatusZ,
  localChanges,
  changedPaths,
  checkConflicts,
  gitVersionOf,
  revFileArgs,
  recentlySynced,
  syncManaged,
  verifyCheckout,
  prepareDiscard,
  discardLocalChanges,
  localStatus,
};
