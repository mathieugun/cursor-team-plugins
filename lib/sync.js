'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { removeTree, writeFileAtomic, isTempCloneName } = require('./fsUtil');
const { withLock } = require('./lock');
const { describeRemote, remoteResult, redactUrls } = require('./remoteErrors');
const { verifyCheckout, captureCheckout, validateCheckout } = require('./checkout');
const { refusedLink } = require('./codeVersions');
const { needsEdit } = require('./layout');

// The result with the credentials of URLs removed from its message (a new object; the other fields are untouched).
function redacted(result) {
  if (result && typeof result.message === 'string') {
    return { ...result, message: redactUrls(result.message) };
  }
  return result;
}

// Network git commands have no total limit (a first clone may take long) but are stopped after this long without
// output (--progress keeps a transfer talking): this is the default, `syncManaged` takes an `idleMs` (the tests make it
// short); CHECK_IDLE_MS is for the quick repository check.
const NETWORK_IDLE_MS = 2 * 60 * 1000;
const CHECK_IDLE_MS = 30 * 1000;
const INDEX_LOCK_STALE_MS = 60 * 1000;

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
  } catch (err) {
    // ENOTDIR: .git is a file (a linked worktree), so there is no lock in it
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      log(`cannot remove a stale ${file}: ${err.message}`);
    }
    return false;
  }
}

// The lock of a checkout: withLock of lib/lock.js (the lock's mtime is refreshed while fn runs), then the stale
// index.lock of `repo` removed before fn runs. { kind: 'busy' } when another process holds the lock.
async function withCheckoutLock({ lockFile, repo, log = () => {}, heartbeatMs }, fn) {
  return withLock({ lockFile, heartbeatMs }, () => {
    if (repo) {
      removeStaleIndexLock(repo, log);
    }
    return fn();
  });
}

// Removes the temporary clones (<managed clone>.tmp-<pid>-<timestamp>) that a failed or killed clone left. Called while holding the lock.
function removeLeftovers(managedRepo, log = () => {}) {
  const parent = path.dirname(managedRepo);
  const prefix = `${path.basename(managedRepo)}.tmp-`;
  let names;
  try {
    names = fs.readdirSync(parent);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      log(`cannot look for leftover clones in ${parent}: ${err.message}`);
    }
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

const FAILED_KINDS = new Set(['error', 'conflict', 'offline', 'busy']);

// When a sync last worked, as a state record says it, or undefined. One written before `syncedAt` existed has only the
// time of its result.
function syncedAtOf(state) {
  const at = state?.syncedAt ?? (FAILED_KINDS.has(state?.kind) ? undefined : state?.at);
  return typeof at === 'string' ? at : undefined;
}

// Writes the result and the time to the state file. The server's default branch is kept across results that don't
// know it (an offline or failed sync): it is the last one a result recorded. So is `syncedAt`, when a sync last worked.
// Returns the record, written or not.
function writeState(stateFile, result) {
  const at = new Date().toISOString();
  const failed = FAILED_KINDS.has(result.kind);
  const record = { ...result, at, ...(failed ? {} : { syncedAt: at }) };
  const knowsBranch = typeof result.defaultBranch === 'string' && result.defaultBranch !== '';
  if (failed || !knowsBranch) {
    try {
      const previous = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!knowsBranch && typeof previous.defaultBranch === 'string' && previous.defaultBranch !== '') {
        record.defaultBranch = previous.defaultBranch;
      }
      const syncedAt = syncedAtOf(previous);
      if (failed && syncedAt) {
        record.syncedAt = syncedAt;
      }
    } catch {
      // no previous state, or a broken one
    }
  }
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileAtomic(stateFile, JSON.stringify(record));
  } catch {
    // the state file is informative only
  }
  return record;
}

// A commit with a symbolic link in a plugin is never installed (codeVersions.refusedLink): the sync ends with an error and
// the clone stays where it is, or isn't made. `workRoot`: where the check reads the plugins of a commit that records links.
// `prepare({ head, tip, tree, switching })` (optional, async) is called under the checkout lock right before an update
// would be installed (after the conflict check), and before a switch of branch or URL (`switching`), once the target is
// fetched. `tree`: what the update would give (rebasedTree; the target itself for a switch); `head` is '' for an unborn
// branch. It returns the items the update would pause, or []. A non-empty list gives { kind: 'waiting', head, upstream,
// items } (and `behind` for an update) and leaves the clone as it is. When it throws the sync ends with an error.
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
  workRoot,
  prepare,
}) {
  const locked = await withCheckoutLock({ lockFile, repo: managedRepo, log }, () =>
    syncLocked({ run, managedRepo, repoUrl, branch, log, idleMs, machine, workRoot, prepare }).catch((err) => ({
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

const RAW_RUN = Symbol('rawRun');
const VERIFIED_GIT_RUNS = new WeakSet();

// Wraps `run` so that every git command is logged as `git <args> -> <code>: <stderr>`, without the credentials of URLs.
function logged(run, log) {
  const wrapped = async (args, cwd, timeoutMs, opts) => {
    const r = await run(args, cwd, timeoutMs, opts);
    log(redactUrls(`git ${args.join(' ')} -> ${r.code}${r.stderr ? `: ${r.stderr}` : ''}`));
    return r;
  };
  wrapped[RAW_RUN] = run?.[RAW_RUN] || run;
  return wrapped;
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
// as "no changes" (a missing upstream, which makes the ahead count fail, is normal and reads as 0). `background`: the
// status doesn't hold index.lock, which would fail a git command the user runs in the clone at that moment. An operation
// never asks for it: its `stash create` and `rebase` need the index that a plain status refreshes. When `ahead` is
// already known (or read from `--porcelain=v1 -z -b --ahead-behind` for `@{u}..HEAD`), no separate `rev-list` runs.
async function localChanges({ run, repo, head = 'HEAD', upstream = '@{u}', background = false, ahead: knownAhead }) {
  const useBranchHeader = knownAhead === undefined && head === 'HEAD' && upstream === '@{u}';
  const args = useBranchHeader
    ? ['status', '--porcelain=v1', '-uall', '-z', '-b', '--ahead-behind']
    : ['status', '--porcelain=v1', '-uall', '-z'];
  const status = await run(args, repo, undefined, {
    trim: false,
    ...(background ? { env: { GIT_OPTIONAL_LOCKS: '0' } } : {}),
  });
  if (status.code !== 0) {
    throw new Error(redactUrls(`git status failed: ${status.stderr}`));
  }
  let body = status.stdout;
  let ahead = knownAhead;
  if (useBranchHeader && body.startsWith('## ')) {
    const nul = body.indexOf('\0');
    const header = nul === -1 ? body : body.slice(0, nul);
    body = nul === -1 ? '' : body.slice(nul + 1);
    const m = /\[ahead (\d+)(?:, behind \d+)?\]$/.exec(header);
    ahead = m ? Number(m[1]) : 0;
  }
  const files = parseStatusZ(body);
  if (ahead === undefined) {
    const count = await run(['rev-list', '--count', `${upstream}..${head}`], repo);
    ahead = count.code === 0 ? Number(count.stdout) || 0 : 0;
  }
  return { files, ahead };
}

// Keeps the current upstream tip under refs/team-plugins/upstream. A squash or rebase merge rewrites the pushed commits
// and the server deletes the branch, so after `fetch --prune` nothing else records that they were pushed. Failures are
// ignored (no upstream yet, an empty repository). Optional `known`: a commit hash string, or `{ tip, saved }` already
// read from `for-each-ref` (skips `rev-parse`, and skips `update-ref` when `saved === tip`).
async function rememberUpstream(git, repo, known) {
  let tip = '';
  if (typeof known === 'string') {
    tip = known;
  } else if (known && typeof known === 'object') {
    if (!known.tip || known.tip === known.saved) {
      return;
    }
    tip = known.tip;
  } else {
    const r = await git(['rev-parse', '--verify', '--quiet', '@{u}'], repo);
    tip = r.code === 0 ? r.stdout : '';
  }
  if (tip !== '') {
    await git(['update-ref', 'refs/team-plugins/upstream', tip], repo);
  }
}

// The changes that block a switch: { files, unpushed }, the uncommitted files and the commits of local branches that no
// remote branch and no ref under refs/team-plugins/ has (the saved upstream tip, an interrupted switch's target, the
// tips of branches a switch deleted). Works on a branch without upstream. A failing git command throws: it never reads
// as "no changes".
async function blockingChanges({ run, repo, skipRemember = false }) {
  if (!skipRemember) {
    await rememberUpstream(run, repo);
  }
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
// `ahead`: the number of unpushed commits, when it is already known.
async function changedPaths({ run, repo, head = 'HEAD', upstream = '@{u}', ahead: knownAhead }) {
  const { files, ahead } = await localChanges({ run, repo, head, upstream, ahead: knownAhead });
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

// Checks that git is 2.38+ (needed for `merge-tree --write-tree`), caching a passing check per underlying `run`.
// Returns an error message string when git is too old, else null.
async function ensureGitVersion(run, repo, purpose) {
  const raw = run?.[RAW_RUN] || run;
  if (raw && VERIFIED_GIT_RUNS.has(raw)) {
    return null;
  }
  const v = await run(['version'], repo);
  const ver = v.code === 0 ? gitVersionOf(v.stdout) : null;
  if (ver && (ver[0] < 2 || (ver[0] === 2 && ver[1] < 38))) {
    return `git 2.38 or later is needed to ${purpose} (it finds conflicts with git merge-tree --write-tree); this git is ${ver.join('.')}: update git`;
  }
  if (ver && raw) {
    VERIFIED_GIT_RUNS.add(raw);
  }
  return null;
}

// The files where the team's changes (as of the last fetch) and the local ones (uncommitted, untracked or committed)
// touch the same lines or the same new path. Changes nothing in the clone. Needs git 2.38 (merge-tree --write-tree).
async function checkConflicts({ run, repo, files, head = 'HEAD', upstream = '@{u}' }) {
  const tooOld = await ensureGitVersion(run, repo, 'merge team updates');
  if (tooOld) {
    throw new Error(tooOld);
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

// What `git rebase <tip>` would install in a clone on `head`: the tip when the clone has no commit of its own, else the tree
// of the same rebase, done in a temporary worktree below `workRoot`, without the user's git hooks. A merge can't tell: a
// rebase leaves out a commit whose change the team already made, even when the team undid it since. The clone's branch and
// files stay as they are.
async function rebasedTree({ run, repo, head, tip, workRoot }) {
  if ((await run(['merge-base', '--is-ancestor', head, tip], repo)).code === 0) {
    return tip;
  }
  const options = [
    ['core.longpaths', 'true'], ['commit.gpgSign', 'false'], ['rebase.updateRefs', 'false'],
    ['core.hooksPath', path.join(workRoot, 'no-hooks')], // no such folder: no hook runs
  ].flatMap(([key, value]) => ['-c', `${key}=${value}`]);
  const dir = path.join(workRoot, crypto.randomBytes(6).toString('hex'));
  const git = async (cwd, ...args) => {
    const r = await run([...options, ...args], cwd, undefined, { env: { GIT_LFS_SKIP_SMUDGE: '1' } });
    if (r.code !== 0) {
      throw new Error(redactUrls(`git ${args[0]} failed: ${r.stderr || r.stdout}`));
    }
    return r.stdout;
  };
  fs.mkdirSync(workRoot, { recursive: true });
  try {
    await git(repo, 'worktree', 'add', '--detach', dir, head);
    await git(dir, 'rebase', tip);
    return await git(dir, 'rev-parse', 'HEAD^{tree}');
  } finally {
    try {
      await git(repo, 'worktree', 'remove', '--force', dir);
    } catch {
      // the folder is removed by a later check (codeVersions.codeOf), git's record of it by `git gc`
    }
  }
}

// The team's commit that a clone goes back to without its local work: the last fetched one, or, when that one has a
// link or a wrong layout and so isn't installed, the last one that the clone and the server share. Throws when that one is refused too, or
// when a check fails: the clone then stays as it is.
async function cleanTip({ run, repo, head, tip, workRoot }) {
  const link = await refusedLink({ run, repoDir: repo, treeish: tip, workRoot });
  if (!link) {
    return tip;
  }
  if (!needsEdit(link)) {
    throw link;
  }
  const base = await run(['merge-base', head, tip], repo);
  if (base.code !== 0 || !base.stdout) {
    throw new Error(redactUrls(`git merge-base failed: ${base.stderr}`));
  }
  const shared = await refusedLink({ run, repoDir: repo, treeish: base.stdout, workRoot });
  if (shared) {
    throw shared;
  }
  return base.stdout;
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
async function switchInPlace({
  git, managedRepo, repoUrl, target, urlChanged, base, checkLocal, refused, prepare, idleMs = NETWORK_IDLE_MS, log = () => {},
}) {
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
  const { candidate } = captured;
  const link = await refused(managedRepo, candidate.tip, `not switched to ${target}`);
  if (link) {
    return link;
  }
  // only now is there a commit of the target to look at
  const held = await heldUpdate(prepare, { head: candidate.head, tip: candidate.tip, tree: candidate.tip, switching: true });
  // after `prepare`, which can take a while: a file deleted meanwhile would come back with the target. And before its
  // answer: a question whose approval would then fail helps nobody.
  const blocked = (await checkLocal()) || held;
  if (blocked) {
    return blocked;
  }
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
  const refs = await git(['for-each-ref', '--format=%(refname:short)%00%(objectname)', 'refs/heads/'], managedRepo);
  if (refs.code !== 0) {
    return failed(refs);
  }
  for (const line of refs.stdout.split(/\r?\n/).filter((l) => l !== '')) {
    const [b, tip] = line.split('\0');
    if (!b || b === target) {
      continue;
    }
    const kept = oldBranchRef(b);
    const keep = await git(['update-ref', kept, tip], managedRepo);
    if (keep.code !== 0) {
      return failed(keep);
    }
    const r = await git(['branch', '-D', b], managedRepo);
    if (r.code !== 0) {
      return failed(r);
    }
    log(`deleted local branch ${b} of the managed clone (was ${tip}, kept as ${kept})`);
  }
  await git(['update-ref', '-d', SWITCH_REF], managedRepo);
  // result ignored: the next sync fetches
  await git(['fetch', '--progress', '--prune', 'origin'], managedRepo, 0, { idleMs });
  return { kind: 'switched', head: candidate.tip, branch: target };
}

// The result that ends a sync instead of installing what `info` describes (see syncManaged), or null.
async function heldUpdate(prepare, info) {
  if (!prepare) {
    return null;
  }
  let items;
  try {
    items = await prepare(info);
  } catch (err) {
    return { kind: 'error', message: `cannot check what the update would pause: ${err.message}` };
  }
  return items && items.length > 0 ? { kind: 'waiting', head: info.head, upstream: info.tip, items } : null;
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
  { run, managedRepo, repoUrl, branch, log, idleMs = NETWORK_IDLE_MS, machine = '', workRoot, prepare },
  known,
) {
  const git = logged(run, log);

  const refused = async (repoDir, treeish, what) => {
    const link = await refusedLink({ run: git, repoDir, treeish, workRoot });
    return link && { kind: 'error', message: `${what}: ${link.message}` };
  };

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
    // an empty repository has no commit to check: git then fails without a message
    const cloned = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], tmp);
    let link = null;
    if (cloned.code === 0) {
      link = await refused(tmp, cloned.stdout, 'not cloned');
    } else if (cloned.code !== 1 || cloned.stderr) {
      link = { kind: 'error', message: `not cloned: git rev-parse failed: ${cloned.stderr}` };
    }
    if (link) {
      removeTree(tmp);
      return link;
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
    return { kind: 'cloned', head: cloned.code === 0 ? cloned.stdout : '' };
  };

  // A git command that fails (git missing, a wrong git.path, a timeout) must never read as "clean": the clone is
  // deleted only when git confirmed a different URL or branch and no local work.
  const cannot = (args, r) => ({
    kind: 'error',
    message: `cannot check the managed clone: git ${args.join(' ')} failed: ${r.stderr}`,
  });
  let remote = null; // null: no clone yet
  let knownBranch = null; // branch read from for-each-ref during prelude (null if detached/unborn/unreadable)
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
      // Read the current branch, its upstream tip, and the saved upstream ref in one Git call.
      const pre = await git([
        'for-each-ref', '--format=%(HEAD)%00%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)',
        'refs/heads', 'refs/remotes/origin', 'refs/team-plugins/upstream',
      ], managedRepo);
      if (pre.code === 0) {
        const rows = pre.stdout.split('\n').map((line) => line.split('\0'));
        const active = rows.find(([marker]) => marker === '*');
        const [, localRef, , , , tracking] = active || [];
        if (localRef?.startsWith('refs/heads/')) {
          knownBranch = localRef.slice('refs/heads/'.length);
        }
        const trackingHead = tracking ? rows.find((row) => row[1] === tracking)?.[2] || '' : '';
        const savedUpstream = rows.find((row) => row[1] === 'refs/team-plugins/upstream')?.[2] || '';
        await rememberUpstream(git, managedRepo, { tip: trackingHead, saved: savedUpstream });
      } else {
        await rememberUpstream(git, managedRepo);
      }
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
    if (knownBranch !== null) {
      current = knownBranch;
    } else {
      // detached or unborn HEAD (no active branch in refs/heads): fall back to rev-parse
      const b = await git(['rev-parse', '--abbrev-ref', 'HEAD'], managedRepo);
      current = b.code === 0 ? b.stdout : '?';
    }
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
    const checkLocal = async (skipRemember = false) => {
      let blocking;
      try {
        blocking = await blockingChanges({ run: git, repo: managedRepo, skipRemember });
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
    const blocked = await checkLocal(true);
    if (blocked) {
      return blocked;
    }
    if (!desired) {
      return { kind: 'error', message: `${repoUrl} has no branch yet: the managed clone can't switch to it` };
    }
    return switchInPlace({
      git, managedRepo, repoUrl, target: desired, urlChanged, base: captured.candidate,
      checkLocal: () => checkLocal(true), refused, prepare, idleMs, log,
    });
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
  if (head === candidate.tip) {
    return { kind: 'upToDate', head };
  }
  const counts = await git(['rev-list', '--left-right', '--count', `${head}...${candidate.tip}`], managedRepo);
  if (counts.code !== 0) {
    return { kind: 'error', message: `cannot compare the managed checkout to its upstream: ${counts.stderr}` };
  }
  const [ahead, behind] = counts.stdout.split(/\s+/).map((n) => Number(n) || 0);
  if (behind === 0) {
    return { kind: 'upToDate', head };
  }
  const local = await localChanges({ ...location, head, upstream: candidate.tip, ahead });
  const conflicts = await checkConflicts({ ...location, files: local.files, head, upstream: candidate.tip });
  let tree;
  let link = null;
  if (conflicts.length === 0) {
    // ahead === 0 proves head is an ancestor of candidate.tip, so rebase fast-forwards directly to candidate.tip
    tree = ahead === 0 ? candidate.tip : await rebasedTree({ ...location, head, tip: candidate.tip, workRoot });
    link = await refused(managedRepo, tree, 'not updated');
  }
  const ready = await validateCheckout({ ...location, candidate });
  if (!ready.ok) {
    return { kind: 'error', message: ready.message };
  }
  if (conflicts.length > 0) {
    return { kind: 'conflict', head, upstream: candidate.tip, behind, files: conflicts };
  }
  if (link) {
    return link;
  }
  const held = await heldUpdate(prepare, { head, tip: candidate.tip, tree, switching: false });
  if (held) {
    return held.kind === 'waiting' ? { ...held, behind } : held;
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
  const newHead = ahead === 0 ? candidate.tip : (await git(['rev-parse', 'HEAD'], managedRepo)).stdout;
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
  return discardResult(await withCheckoutLock({ lockFile, repo: managedRepo, log }, () =>
    captureCheckout({ run, repo: managedRepo, bindUpstream: true }),
  ));
}

// `onReset()` runs once the clone is reset, still under the lock: another window that took it in between could send the
// edits of its copies back to the clone that was just cleaned.
async function discardLocalChanges({ run, managedRepo, lockFile, candidate, onReset, workRoot, log = () => {} }) {
  const locked = await withCheckoutLock({ lockFile, repo: managedRepo, log }, async () => {
    const location = { run, repo: managedRepo };
    const ready = candidate
      ? await validateCheckout({ ...location, candidate })
      : await captureCheckout({ ...location, bindUpstream: true });
    if (!ready.ok) {
      return ready;
    }
    const { head, tip } = ready.candidate;
    let target;
    try {
      target = await cleanTip({ run, repo: managedRepo, head, tip, workRoot });
    } catch (err) {
      return { ok: false, message: err.message };
    }
    const reset = await run(['reset', '--hard', target], managedRepo);
    if (reset.code !== 0) {
      return { ok: false, message: `git reset failed: ${reset.stderr}` };
    }
    const clean = await run(['clean', '-fd'], managedRepo);
    if (clean.code !== 0) {
      return { ok: false, message: `git clean failed: ${clean.stderr}` };
    }
    onReset?.();
    return { ok: true, message: 'local changes discarded' };
  });
  return discardResult(locked);
}

async function localStatus({ run, repoDir }) {
  const r = await run(['rev-parse', 'HEAD'], repoDir);
  return { kind: 'local', head: r.code === 0 ? r.stdout : null };
}

module.exports = {
  withCheckoutLock,
  removeStaleIndexLock,
  removeLeftovers,
  NETWORK_IDLE_MS,
  CHECK_IDLE_MS,
  checkRemote,
  listRemoteBranches,
  rememberUpstream,
  blockingChanges,
  oldBranchRef,
  writeState,
  syncedAtOf,
  logged,
  redacted,
  parseStatusZ,
  localChanges,
  changedPaths,
  checkConflicts,
  rebasedTree,
  cleanTip,
  gitVersionOf,
  ensureGitVersion,
  revFileArgs,
  recentlySynced,
  syncManaged,
  verifyCheckout,
  prepareDiscard,
  discardLocalChanges,
  localStatus,
};
