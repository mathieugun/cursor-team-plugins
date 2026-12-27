'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { redactUrls } = require('./remoteErrors');

const CHECKOUT_CHANGED = 'the managed checkout or its incoming revision changed. Run Sync now and try again.';

function realPathOr(dir) {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    try {
      return fs.realpathSync(dir);
    } catch {
      return path.resolve(dir);
    }
  }
}

function sameDir(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function sameOrigin(a, b) {
  return a === b || (path.isAbsolute(a) && path.isAbsolute(b) && sameDir(path.resolve(a), path.resolve(b)));
}

async function verifyCheckout(run, expectedDir) {
  const expected = realPathOr(expectedDir);
  const top = await run(['rev-parse', '--show-toplevel'], expectedDir);
  if (top.code !== 0 || !top.stdout) {
    return { ok: false, message: redactUrls(`cannot verify repository root of ${expectedDir}: ${top.stderr || 'not a git repository'}`) };
  }
  const actual = realPathOr(path.resolve(top.stdout));
  if (!sameDir(expected, actual)) {
    return { ok: false, message: `refusing to modify ${actual}: expected repository ${expected}` };
  }
  return { ok: true, root: actual };
}

async function readCommit(run, repo, ref) {
  const r = await run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], repo);
  return r.code === 0 && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(r.stdout) ? r.stdout : '';
}

// Capture the source checkout separately from the incoming ref. Most callers use the upstream as the candidate.
// Switching and merging the default branch name a different incoming ref explicitly.
async function captureCheckout({
  run, repo, expectedOrigin, expectedBranch, expectedUpstream, ref = '', bindUpstream = false, allowIncomplete = false,
}) {
  const root = await verifyCheckout(run, repo);
  if (!root.ok) {
    return { ...root, reason: 'root' };
  }
  const configured = await run(['config', '--get', 'remote.origin.url'], repo);
  if (configured.code !== 0 || !configured.stdout) {
    return { ok: false, reason: 'origin', message: CHECKOUT_CHANGED };
  }
  // Git runs in the C locale. Include every push URL in the fingerprint, even when
  // a user has configured more than one destination for origin.
  const remotes = await run(['remote', '-v'], repo);
  const urls = remotes.stdout.split('\n').filter((line) => line.startsWith('origin\t'));
  const fetchUrl = urls.find((line) => line.endsWith(' (fetch)'))?.slice('origin\t'.length, -' (fetch)'.length);
  const pushUrls = urls.filter((line) => line.endsWith(' (push)')).map((line) => line.slice('origin\t'.length, -' (push)'.length));
  if (remotes.code !== 0 || !fetchUrl || !pushUrls.length) {
    return { ok: false, reason: 'origin', message: CHECKOUT_CHANGED };
  }
  if (expectedOrigin && !sameOrigin(expectedOrigin, configured.stdout) && !sameOrigin(expectedOrigin, fetchUrl)) {
    // Resolve Git's insteadOf rules without contacting the server. A shared clone key alone
    // cannot establish a destination (it ignores the scheme, user and port).
    const resolved = await run(['ls-remote', '--get-url', '--', expectedOrigin], repo);
    if (resolved.code !== 0 || !sameOrigin(resolved.stdout, fetchUrl) || !pushUrls.every((url) => sameOrigin(resolved.stdout, url))) {
      return {
        ok: false, reason: 'origin',
        message: 'the configured repository URL differs from this checkout. Restore the previous URL to push local changes, or discard them before switching.',
      };
    }
  }
  // Keep the effective URLs in the comparison without exposing credentials in a returned candidate.
  const origin = crypto.createHash('sha256')
    .update(JSON.stringify([configured.stdout, urls]))
    .digest('hex');
  // Read the active branch, both tips, the upstream mapping, the saved upstream ref and any concrete incoming ref in a
  // single Git process. Keep %(objecttype) last so the first six fields stay stable.
  const upstreamPrefix = expectedUpstream ? `refs/remotes/origin/${expectedUpstream}` : 'refs/remotes/origin';
  const concreteRef = Boolean(ref) && ref.startsWith('refs/') && !/[*?[\]]/.test(ref);
  const patterns = ['refs/heads', upstreamPrefix, 'refs/team-plugins/upstream'];
  if (concreteRef && !patterns.includes(ref)) {
    patterns.push(ref);
  }
  const refs = await run([
    'for-each-ref', '--format=%(HEAD)%00%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(objecttype)',
    ...patterns,
  ], repo);
  if (refs.code !== 0) {
    return { ok: false, reason: 'branch', message: CHECKOUT_CHANGED };
  }
  const rows = refs.stdout.split('\n').map((line) => line.split('\0'));
  const active = rows.find(([marker]) => marker === '*');
  const [, localRef, hash, remote, remoteRef, tracking] = active || [];
  let branch = localRef?.startsWith('refs/heads/') ? localRef.slice('refs/heads/'.length) : '';
  let head = hash || '';
  if (!active && allowIncomplete) {
    // A switch can repair a detached HEAD or populate an unborn branch.
    const symbolic = await run(['symbolic-ref', '--quiet', 'HEAD'], repo);
    if (symbolic.code !== 0 && symbolic.code !== 1) {
      return { ok: false, reason: 'branch', message: CHECKOUT_CHANGED };
    }
    branch = symbolic.stdout.startsWith('refs/heads/') ? symbolic.stdout.slice('refs/heads/'.length) : '';
    head = await readCommit(run, repo, 'HEAD');
  }
  if ((!branch && !allowIncomplete) || (expectedBranch && branch !== expectedBranch)) {
    return { ok: false, reason: 'branch', message: CHECKOUT_CHANGED };
  }
  if (!head && !allowIncomplete) {
    return { ok: false, reason: 'head', message: CHECKOUT_CHANGED };
  }
  const trackingHead = tracking ? rows.find((row) => row[1] === tracking)?.[2] || '' : '';
  const savedUpstream = rows.find((row) => row[1] === 'refs/team-plugins/upstream')?.[2] || '';
  let upstreamRef = '';
  let upstreamHead = '';
  let upstreamBranch = '';
  if (bindUpstream) {
    if (remote === 'origin' && remoteRef?.startsWith('refs/heads/')) {
      upstreamBranch = remoteRef.slice('refs/heads/'.length);
      upstreamRef = `refs/remotes/origin/${upstreamBranch}`;
      if ((!expectedUpstream || upstreamBranch === expectedUpstream) && tracking === upstreamRef) {
        upstreamHead = trackingHead;
      }
    }
    if (!upstreamHead) {
      return { ok: false, reason: 'upstream', message: 'cannot verify the managed checkout upstream. Check the configured branch and resolve local changes before switching.' };
    }
  }
  let tip = upstreamHead;
  if (ref) {
    if (concreteRef) {
      const row = rows.find((r) => r[1] === ref);
      const isHash = (v) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v || '');
      if (row && (row[6] === 'commit' || row[6] === undefined) && isHash(row[2])) {
        tip = row[2];
      } else if (row && row[6] === 'tag') {
        tip = await readCommit(run, repo, ref);
      } else {
        tip = '';
      }
    } else {
      tip = await readCommit(run, repo, ref);
    }
  }
  if (ref && !tip) {
    return { ok: false, reason: 'incoming', message: CHECKOUT_CHANGED };
  }
  return {
    ok: true,
    candidate: { root: root.root, origin, branch, head, upstreamRef, upstreamHead, upstreamBranch, ref, tip },
    trackingHead,
    savedUpstream,
  };
}

// Compare under the repository lock before using the candidate's immutable commit IDs. An operation that moved
// HEAD or the upstream itself passes the resulting commit ID explicitly.
async function validateCheckout({
  run, repo, candidate, head = candidate.head, upstreamHead = candidate.upstreamHead,
  ref = candidate.ref, bindUpstream = Boolean(candidate.upstreamRef), expectedUpstream,
}) {
  const current = await captureCheckout({
    run, repo, ref, bindUpstream, expectedUpstream: expectedUpstream || candidate.upstreamBranch,
    allowIncomplete: !candidate.branch || !candidate.head,
  });
  if (!current.ok) {
    return { ok: false, reason: current.reason, message: expectedUpstream && current.reason === 'upstream' ? current.message : CHECKOUT_CHANGED };
  }
  const next = current.candidate;
  if (
    !sameDir(candidate.root, next.root) || candidate.origin !== next.origin || candidate.branch !== next.branch ||
    head !== next.head || (candidate.upstreamRef && candidate.upstreamRef !== next.upstreamRef) ||
    (upstreamHead && upstreamHead !== next.upstreamHead) ||
    (candidate.ref && (ref !== candidate.ref || candidate.tip !== next.tip))
  ) {
    return { ok: false, message: CHECKOUT_CHANGED };
  }
  return current;
}

// What a checkout is on, read from its `.git` folder without a git process: `''` (no repository), the commit of a
// detached HEAD, or `<ref> <commit>` (just `<ref>` for a branch without a commit). `HEAD` alone names the branch and
// never changes with a commit, so the ref file (or its line of `packed-refs`) is read too.
function headOf(dir) {
  const gitDir = path.join(dir, '.git');
  let head;
  try {
    head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
  } catch (err) {
    // a `.git` file (a linked worktree, never a managed clone): ENOTDIR, or ENOENT on Windows
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return '';
    }
    throw err;
  }
  if (!head.startsWith('ref:')) {
    return head;
  }
  const ref = head.slice('ref:'.length).trim();
  let commit = '';
  try {
    commit = fs.readFileSync(path.join(gitDir, ref), 'utf8').trim();
  } catch (err) {
    if (!['ENOENT', 'ENOTDIR', 'EISDIR'].includes(err.code)) {
      throw err;
    }
  }
  if (!commit) {
    try {
      const line = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8')
        .split(/\r?\n/)
        .find((l) => l.endsWith(` ${ref}`) && !l.startsWith('#') && !l.startsWith('^'));
      commit = line ? line.slice(0, line.length - ref.length - 1).trim() : '';
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
    }
  }
  return commit ? `${ref} ${commit}` : ref;
}

// The branch in what headOf returns; '' for a detached commit and for no repository.
const branchOf = (head) => (head.startsWith('refs/heads/') ? head.split(' ')[0].slice('refs/heads/'.length) : '');

module.exports = { CHECKOUT_CHANGED, verifyCheckout, readCommit, captureCheckout, validateCheckout, headOf, branchOf };
