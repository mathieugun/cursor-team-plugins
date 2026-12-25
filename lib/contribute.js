'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  withCheckoutLock,
  writeState,
  logged,
  redacted,
  localChanges,
  changedPaths,
  checkConflicts,
  rebasedTree,
  cleanTip,
  blockingChanges,
  rememberUpstream,
  oldBranchRef,
  ensureGitVersion,
  verifyCheckout,
  NETWORK_IDLE_MS,
} = require('./sync');
const { remoteResult, redactUrls, describeRemote } = require('./remoteErrors');
const { pullRequestPage } = require('./pullRequest');
const { CHECKOUT_CHANGED, readCommit, captureCheckout, validateCheckout } = require('./checkout');
const { refusedLink } = require('./codeVersions');

// 'team-plugins/<user>-YYYYMMDD-HHMM' (local time); the user part is left out when the name has no letter or digit.
function defaultBranchName(userName, date) {
  const slug = String(userName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
  return `team-plugins/${slug ? `${slug}-` : ''}${stamp}`;
}

const IDENTITY_MESSAGE =
  'git doesn\'t know your name and email, which every commit records. Set them once in a terminal: git config --global user.name "Your Name" and git config --global user.email "you@example.com", then try again.';

// Why `treeish` can't go to the team repository (codeVersions.refusedLink), as a result; else null. There is no "Push
// anyway".
async function linkRefusal(git, repo, treeish, workRoot) {
  const link = await refusedLink({ run: git, repoDir: repo, treeish, workRoot });
  return link && { kind: 'error', step: 'links', message: link.message };
}

// Stages everything and commits it. null on success, an error or checksChanged result otherwise.
async function commitAll(git, repo, message, expectedTree = '') {
  const add = await git(['add', '-A'], repo);
  if (add.code !== 0) {
    return { kind: 'error', step: 'add', message: `git add failed: ${add.stderr}` };
  }
  if (expectedTree) {
    const wt = await git(['write-tree'], repo);
    if (wt.code !== 0 || !wt.stdout) {
      await git(['reset', '-q'], repo);
      return { kind: 'error', step: 'add', message: `git write-tree failed: ${wt.stderr}` };
    }
    if (wt.stdout !== expectedTree) {
      await git(['reset', '-q'], repo);
      return { kind: 'checksChanged', reason: 'contentChanged' };
    }
  }
  const commit = await git(['commit', '-m', message], repo);
  if (commit.code !== 0) {
    await git(['reset', '-q'], repo);
    if (/Author identity unknown|Please tell me who you are/.test(commit.stderr)) {
      return { kind: 'error', step: 'commit', message: IDENTITY_MESSAGE };
    }
    return { kind: 'error', step: 'commit', message: `git commit failed: ${commit.stderr || commit.stdout}` };
  }
  return null;
}

function checkoutError(result, step = 'status') {
  return { kind: 'error', step, message: result.message || CHECKOUT_CHANGED };
}

async function commitAndPush({
  run, repo, message, lockFile, stateFile, repoUrl, expectedOrigin = repoUrl, expectedBranch, beforeCommit, workRoot,
  log = () => {},
}) {
  const url = repoUrl || 'the team repository';
  const result = await withCheckoutLock({ lockFile, repo, log }, async () => {
    const git = logged(run, log);
    const location = { run: git, repo };
    const base = await captureCheckout({ ...location, expectedOrigin });
    if (!base.ok) {
      return checkoutError(base);
    }
    // before the prune: a branch the server deleted after a squash merge loses origin/<branch> here, and its pushed
    // commits would then block every switch
    await rememberUpstream(git, repo, { tip: base.trackingHead, saved: base.savedUpstream });
    const fetch = await git(['fetch', '--progress', '--prune', 'origin'], repo, 0, { idleMs: NETWORK_IDLE_MS });
    if (fetch.code !== 0) {
      return {
        ...remoteResult(fetch, { url, op: 'read' }, `git fetch failed: ${fetch.stderr}`),
        kind: 'error',
        step: 'fetch',
      };
    }
    let local;
    try {
      local = await localChanges({ run: git, repo });
    } catch (err) {
      return { kind: 'error', step: 'status', message: err.message };
    }
    const { files, ahead } = local;
    if (files.length === 0 && ahead === 0) {
      return { kind: 'nothing' };
    }
    const captured = await validateCheckout({
      ...location, candidate: base.candidate, bindUpstream: true, expectedUpstream: expectedBranch,
    });
    if (!captured.ok) {
      return checkoutError(captured, 'fetch');
    }
    const { candidate } = captured;
    let head = candidate.head;
    // the tree to push: checked before anything is committed, and the commit must hold exactly it
    let tree;
    if (files.length > 0) {
      const built = await worktreeTreeHash(git, repo);
      if (!built.ok) {
        return { kind: 'error', step: 'status', message: built.message };
      }
      tree = built.tree;
    } else {
      const tr = await git(['rev-parse', `${head}^{tree}`], repo);
      if (tr.code !== 0 || !tr.stdout) {
        return { kind: 'error', step: 'status', message: `cannot read the tree to push: ${tr.stderr}` };
      }
      tree = tr.stdout;
    }
    const refused = await linkRefusal(git, repo, tree, workRoot);
    if (refused) {
      return refused;
    }
    if (beforeCommit) {
      let changed;
      try {
        // the files are read again: one saved since `local` is in the tree too
        changed = await changedPaths({ ...location, head, upstream: candidate.tip, ahead });
      } catch (err) {
        return { kind: 'error', step: 'status', message: err.message };
      }
      const check = await beforeCommit({ git, repo, tree, changed });
      if (!check || !check.ok) {
        return {
          kind: 'checksChanged',
          problems: Array.isArray(check && check.problems) ? check.problems : undefined,
          key: (check && check.key) || '',
          tree,
          message: (check && check.message) || '',
        };
      }
    }
    if (files.length > 0) {
      const ready = await validateCheckout({ ...location, candidate });
      if (!ready.ok) {
        return checkoutError(ready);
      }
      const failed = await commitAll(git, repo, message, tree);
      if (failed) {
        return failed;
      }
      const committed = await git(['rev-list', '--parents', '-1', 'HEAD'], repo);
      const [tip, parent] = committed.stdout.split(' ');
      if (committed.code !== 0 || !tip || parent !== candidate.head) {
        return checkoutError({});
      }
      head = tip;
    }
    const counts = await git(['rev-list', '--left-right', '--count', `${head}...${candidate.tip}`], repo);
    if (counts.code !== 0) {
      return { kind: 'error', step: 'fetch', message: `no upstream branch: ${counts.stderr}` };
    }
    const [aheadAfter, behind] = counts.stdout.split(/\s+/).map((n) => Number(n) || 0);
    let conflicts = [];
    let toPush = head;
    if (behind > 0) {
      try {
        conflicts = await checkConflicts({ ...location, files: [], head, upstream: candidate.tip });
      } catch (err) {
        return { kind: 'error', step: 'conflicts', message: err.message };
      }
      if (conflicts.length === 0) {
        try {
          toPush = await rebasedTree({ ...location, head, tip: candidate.tip, workRoot });
        } catch (err) {
          return { kind: 'error', step: 'rebase', message: err.message };
        }
      }
    }
    if (files.length > 0 || behind > 0) {
      // before the rebase, which would install it: a commit hook can add a link, and the team's commits can bring one or
      // list a folder that holds one
      const refusedPush = await linkRefusal(git, repo, toPush, workRoot);
      if (refusedPush) {
        return refusedPush;
      }
    }
    if (behind > 0) {
      const rebaseReady = await validateCheckout({ ...location, candidate, head });
      if (!rebaseReady.ok) {
        return checkoutError(rebaseReady, 'rebase');
      }
      if (conflicts.length > 0) {
        return { kind: 'conflict', files: conflicts };
      }
      const rebase = await git(['rebase', candidate.tip], repo);
      if (rebase.code !== 0) {
        await git(['rebase', '--abort'], repo);
        return { kind: 'error', step: 'rebase', message: `git rebase failed: ${rebase.stderr}` };
      }
      head = await readCommit(git, repo, 'HEAD');
      if (!head) {
        return checkoutError({}, 'rebase');
      }
    }
    const commits =
      behind === 0
        ? aheadAfter
        : Number((await git(['rev-list', '--count', `${candidate.tip}..${head}`], repo)).stdout) || 0;
    const pushReady = await validateCheckout({ ...location, candidate, head });
    if (!pushReady.ok) {
      return checkoutError(pushReady, 'push');
    }
    const branch = candidate.upstreamBranch;
    const push = await git(['push', '--progress', 'origin', `${head}:refs/heads/${branch}`], repo, 0, {
      idleMs: NETWORK_IDLE_MS,
    });
    if (push.code !== 0) {
      return {
        ...remoteResult(push, { url, branch, op: 'push' }, `git push failed: ${push.stderr}`),
        kind: 'error',
        step: 'push',
      };
    }
    const afterPush = await validateCheckout({ ...location, candidate, head, upstreamHead: head });
    if (afterPush.ok) {
      writeState(stateFile, { kind: 'upToDate', head });
    } else {
      log(`pushed ${head}, but the managed checkout changed during the push (the next sync checks it)`);
    }
    return { kind: 'pushed', head, branch, commits };
  });
  return redacted(result);
}

// The message that says why `name` can't be a branch name, or null. git must accept it and print it back unchanged:
// `@{-1}` is accepted and printed as the name of the previously checked-out branch.
async function branchNameError({ run, cwd, name }) {
  if (typeof name !== 'string' || name.trim() === '') {
    return 'Enter a branch name';
  }
  const r = await run(['check-ref-format', '--branch', name], cwd);
  return r.code === 0 && r.stdout === name ? null : `${name} is not a valid branch name`;
}

// Creates `branch` on the server and makes the managed clone follow it, in two modes. With local changes (uncommitted
// files or commits no remote branch has) it commits the files (`message`) and pushes that commit: the way out of a
// conflict, of a refused push, or the start of work in progress. Without, it pushes the last fetched tip of the branch
// the clone follows (never HEAD). The source is a commit hash in both, and the lease with an empty expected value
// makes the push create the branch only when it is absent: an existing branch is never fast-forwarded. Only after the
// push the local branch gets origin/<branch> as its upstream and is renamed onto the new name (`git branch -m`: no
// file, staged change or untracked file is touched, so edits saved during the push stay local changes); a local branch
// that already had the name keeps its tip under refs/team-plugins/old/ and is deleted first. A failed step is reported
// as `followError` and left to the next sync. `from` (optional, clean clone only): the branch the user was told the new
// one starts from; a clone on another branch is refused (step 'from'). A detached HEAD is always refused.
async function worktreeTreeHash(git, repo, useIndex) {
  let gitDir = '';
  const direct = path.join(repo, '.git');
  try {
    if (fs.lstatSync(direct).isDirectory()) {
      gitDir = direct;
    }
  } catch {
    // fall back to git rev-parse
  }
  if (!gitDir) {
    const gitDirRes = await git(['rev-parse', '--git-dir'], repo);
    if (gitDirRes.code !== 0 || !gitDirRes.stdout) {
      return { ok: false, message: `cannot locate .git directory: ${gitDirRes.stderr}` };
    }
    gitDir = path.resolve(repo, gitDirRes.stdout);
  }
  const tmpIndex = path.join(gitDir, `tp-branch-index-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  const opts = { env: { GIT_INDEX_FILE: tmpIndex } };
  try {
    const readTree = await git(['read-tree', 'HEAD'], repo, undefined, opts);
    if (readTree.code !== 0) {
      return { ok: false, message: `git read-tree failed: ${readTree.stderr}` };
    }
    const add = await git(['add', '-A'], repo, undefined, opts);
    if (add.code !== 0) {
      return { ok: false, message: `git add failed: ${add.stderr}` };
    }
    const writeTree = await git(['write-tree'], repo, undefined, opts);
    if (writeTree.code !== 0 || !writeTree.stdout) {
      return { ok: false, message: `git write-tree failed: ${writeTree.stderr}` };
    }
    return useIndex ? await useIndex(writeTree.stdout, opts) : { ok: true, tree: writeTree.stdout };
  } finally {
    try {
      fs.rmSync(tmpIndex, { force: true });
    } catch {
      // ignored
    }
  }
}

async function createBranch({
  run,
  repo,
  branch,
  from = '',
  message = '',
  follow = true,
  lockFile,
  repoUrl,
  beforeCommit,
  workRoot,
  log = () => {},
}) {
  const url = repoUrl || 'the team repository';
  const result = await withCheckoutLock({ lockFile, repo, log }, async () => {
    const git = logged(run, log);
    const verified = await verifyCheckout(git, repo);
    if (!verified.ok) {
      return { kind: 'error', step: 'status', message: verified.message };
    }
    const nameError = await branchNameError({ run: git, cwd: repo, name: branch });
    if (nameError) {
      return { kind: 'error', step: 'branch', message: nameError };
    }
    let blocking;
    try {
      blocking = await blockingChanges({ run: git, repo });
    } catch (err) {
      return { kind: 'error', step: 'status', message: err.message };
    }
    const carry = blocking.files > 0 || blocking.unpushed > 0;
    const current = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).stdout;
    if (!carry && from && current !== from) {
      return {
        kind: 'error',
        step: 'from',
        message: `the managed clone is on ${current || 'no branch'}, not ${from}: sync it first, then create the branch`,
      };
    }
    if (current === 'HEAD' || current === '') {
      return {
        kind: 'error',
        step: 'from',
        message: 'the managed clone is on no branch (a detached HEAD): sync it first, then create the branch',
      };
    }
    let source;
    let baseHead;
    let pushedTree;
    let checkout;
    if (carry) {
      if (blocking.files > 0 && String(message).trim() === '') {
        return {
          kind: 'error',
          step: 'commit',
          message: 'new local changes appeared in the managed clone: try again to give them a commit message',
        };
      }
      let tree;
      if (blocking.files > 0) {
        const built = await worktreeTreeHash(git, repo);
        if (!built.ok) {
          return { kind: 'error', step: 'status', message: built.message };
        }
        tree = built.tree;
      } else {
        const tr = await git(['rev-parse', 'HEAD^{tree}'], repo);
        if (tr.code !== 0 || !tr.stdout) {
          return { kind: 'error', step: 'status', message: `cannot read the tree to push: ${tr.stderr}` };
        }
        tree = tr.stdout;
      }
      const refused = await linkRefusal(git, repo, tree, workRoot);
      if (refused) {
        return refused;
      }
      if (beforeCommit) {
        let changed;
        try {
          changed = await changedPaths({ run: git, repo });
        } catch (err) {
          return { kind: 'error', step: 'status', message: err.message };
        }
        const check = await beforeCommit({ git, repo, tree, changed });
        if (!check || !check.ok) {
          return {
            kind: 'checksChanged',
            problems: Array.isArray(check && check.problems) ? check.problems : undefined,
            key: (check && check.key) || '',
            tree,
            message: (check && check.message) || '',
          };
        }
      }
      if (follow) {
        if (blocking.files > 0) {
          const failed = await commitAll(git, repo, message, tree);
          if (failed) {
            return failed;
          }
        }
        const head = await git(['rev-parse', '--verify', 'HEAD'], repo);
        if (head.code !== 0 || head.stdout === '') {
          // an empty source would make the refspec `:refs/heads/<branch>`, a deletion
          return { kind: 'error', step: 'commit', message: `cannot read the commit to push: ${head.stderr}` };
        }
        source = head.stdout;
        const refusedHead = blocking.files > 0 ? await linkRefusal(git, repo, source, workRoot) : null; // a commit hook's link
        if (refusedHead) {
          return refusedHead;
        }
      } else {
        const head = await git(['rev-parse', '--verify', 'HEAD'], repo);
        if (head.code !== 0 || head.stdout === '') {
          return { kind: 'error', step: 'commit', message: `cannot read the commit to push: ${head.stderr}` };
        }
        const headHash = head.stdout;
        baseHead = headHash;
        if (blocking.files > 0) {
          const author = await git(['var', 'GIT_AUTHOR_IDENT'], repo);
          const committer = await git(['var', 'GIT_COMMITTER_IDENT'], repo);
          if (author.code !== 0 || committer.code !== 0) {
            return { kind: 'error', step: 'commit', message: IDENTITY_MESSAGE };
          }
          const sign = await git(['config', '--bool', 'commit.gpgSign'], repo);
          const signed = sign.code === 0 && sign.stdout === 'true';
          const commitRes = await git(
            ['commit-tree', ...(signed ? ['-S'] : []), tree, '-p', headHash, '-m', message],
            repo,
          );
          if (commitRes.code !== 0 || !commitRes.stdout) {
            return { kind: 'error', step: 'commit', message: `git commit-tree failed: ${commitRes.stderr}` };
          }
          source = commitRes.stdout;
          pushedTree = tree;
        } else {
          source = headHash;
          pushedTree = tree;
        }
      }
    } else {
      const tip = await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${current}`], repo);
      if (tip.code !== 0 || tip.stdout === '') {
        return {
          kind: 'error',
          step: 'upstream',
          message: `the managed clone has no remote branch ${current} to start from: sync it first`,
        };
      }
      source = tip.stdout;
    }
    if (carry && !follow) {
      const captured = await captureCheckout({ run: git, repo, expectedBranch: current, bindUpstream: true });
      checkout = captured.ok && captured.candidate.head === baseHead ? captured.candidate : null;
    }
    const push = await git(
      ['push', '--progress', 'origin', `--force-with-lease=refs/heads/${branch}:`, `${source}:refs/heads/${branch}`],
      repo,
      0,
      { idleMs: NETWORK_IDLE_MS },
    );
    if (push.code !== 0) {
      if (/\(stale info\)/.test(push.stderr)) {
        return {
          kind: 'error',
          step: 'push',
          reason: 'branchExists',
          message: `branch ${branch} already exists on ${url}: pick it in Switch branch, or choose another name`,
        };
      }
      return {
        ...remoteResult(push, { url, branch, op: 'branch' }, `git push failed: ${push.stderr}`),
        kind: 'error',
        step: 'push',
      };
    }
    if (!follow) {
      const created = { kind: 'created', branch, from: current, head: source, carried: carry };
      if (carry) {
        created.baseHead = baseHead;
        created.pushedTree = pushedTree;
        created.checkout = checkout;
        created.pullRequest = pullRequestPage({ url: repoUrl, branch, target: current, pushOutput: push.stderr });
      }
      return created;
    }
    // the push succeeded: follow the new branch, the first failing step stops the rest (the push is never undone)
    let followError = '';
    const followStep = async (args) => {
      const r = await git(args, repo);
      if (r.code !== 0) {
        followError = r.stderr || `git ${args.join(' ')} failed`;
        return null;
      }
      return r;
    };
    // The upstream is set on the current branch before the rename, which carries it along: a failure at any step leaves
    // the clone on its old branch name, which the sync after the settings write switches, and never a branch named
    // like the new one that still tracks the old one (Commit and push would push there).
    const doFollow = async () => {
      if (
        !(await followStep(['config', `branch.${current}.remote`, 'origin'])) ||
        !(await followStep(['config', `branch.${current}.merge`, `refs/heads/${branch}`]))
      ) {
        return;
      }
      if (current !== branch) {
        const local = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo);
        if (local.code === 0 && local.stdout !== '') {
          // deleted, not overwritten by `branch -M`, which would merge its config into the renamed branch's (two
          // `merge` values)
          if (
            !(await followStep(['update-ref', oldBranchRef(branch), local.stdout])) ||
            !(await followStep(['branch', '-D', branch]))
          ) {
            return;
          }
          log(`kept local branch ${branch} (was ${local.stdout}) as ${oldBranchRef(branch)} before following the new branch`);
        }
        if (!(await followStep(['branch', '-m', current, branch]))) {
          return;
        }
      }
      await rememberUpstream(git, repo, source);
    };
    await doFollow();
    if (followError) {
      log(`the managed clone still follows ${current}: ${followError} (the next sync switches it)`);
    }
    const created = { kind: 'created', branch, from: current, head: source, carried: carry };
    if (carry) {
      created.pullRequest = pullRequestPage({ url: repoUrl, branch, target: current, pushOutput: push.stderr });
    }
    if (followError) {
      created.followError = followError;
    }
    return created;
  });
  return redacted(result);
}

async function resetPushedCheckout({ run, repo, lockFile, baseHead, pushedTree, checkout, workRoot, log = () => {} }) {
  const result = await withCheckoutLock({ lockFile, repo, log }, async () => {
    const git = logged(run, log);
    const location = { run: git, repo };
    if (checkout === null) {
      return { kind: 'kept', reason: 'noUpstream' };
    }
    const captured = checkout
      ? await validateCheckout({ ...location, candidate: checkout })
      : await captureCheckout({ ...location, bindUpstream: true });
    if (!captured.ok) {
      if (captured.reason === 'upstream' && !checkout) {
        return { kind: 'kept', reason: 'noUpstream' };
      }
      return { kind: 'error', message: captured.message };
    }
    const { candidate } = captured;
    if (candidate.head !== baseHead) {
      return { kind: 'kept', reason: 'headChanged' };
    }
    let target;
    try {
      target = await cleanTip({ ...location, head: candidate.head, tip: candidate.tip, workRoot });
    } catch (err) {
      return { kind: 'error', message: err.message };
    }
    // The temporary index includes the carried untracked files. A two-tree checkout checks
    // for later edits and only replaces paths in the transition. Never clean the directory.
    const restored = await worktreeTreeHash(git, repo, async (tree, opts) => {
      if (tree !== pushedTree) {
        return { kind: 'kept', reason: 'editedDuringPush' };
      }
      const ready = await validateCheckout({ ...location, candidate });
      if (!ready.ok) {
        return { kind: 'error', message: ready.message };
      }
      // read-tree can restore a missing file. Check for deletions as well as edits since
      // the temporary index was built, immediately before installing the upstream tree.
      const dirty = await git(['diff-files', '--quiet', '--'], repo, undefined, opts);
      if (dirty.code === 1) {
        return { kind: 'kept', reason: 'editedDuringPush' };
      }
      if (dirty.code !== 0) {
        return { kind: 'error', message: `git diff-files failed: ${dirty.stderr}` };
      }
      const update = await git(['read-tree', '-m', '-u', tree, target], repo, undefined, opts);
      if (update.code !== 0) {
        return { kind: 'error', message: `git read-tree failed: ${update.stderr}` };
      }
      const reset = await git(['reset', '--mixed', target], repo);
      if (reset.code !== 0) {
        return { kind: 'error', message: `git reset failed: ${reset.stderr}` };
      }
      const remaining = await git(['status', '--porcelain', '-uall'], repo);
      if (remaining.code !== 0) {
        return { kind: 'error', message: `git status failed: ${remaining.stderr}` };
      }
      return remaining.stdout ? { kind: 'kept', reason: 'editedDuringPush' } : { kind: 'reset' };
    });
    return restored.kind ? restored : { kind: 'error', message: restored.message };
  });
  return redacted(result);
}

// Merges the team's default branch into `branch`, the branch the managed clone follows, and pushes `branch`. The merge
// commit is built outside the clone (`merge-tree --write-tree` finds the tree, `commit-tree` makes the commit) and
// pushed by its hash: the clone is not touched until the push has succeeded, so a refused push leaves no merge commit
// and no conflict markers, and there is nothing to undo. Only then the clone fast-forwards to it. It never rebases: the
// branch's pushed commits are shared with the user's other machines, which a rewrite would leave diverged. A branch
// with nothing of its own (its tip is an ancestor of the default branch) is fast-forwarded to it, with no merge commit.
// Refused unless the clone is on `branch`, clean (untracked files included) and level with its upstream: the push would
// otherwise publish local work unasked, or be rejected. The commit runs no hook (commit-tree has none).
async function mergeDefault({
  run,
  repo,
  branch,
  defaultBranch,
  lockFile,
  stateFile,
  repoUrl,
  workRoot,
  log = () => {},
}) {
  const url = repoUrl || 'the team repository';
  const result = await withCheckoutLock({ lockFile, repo, log }, async () => {
    const git = logged(run, log);
    if (!branch || !defaultBranch || branch === defaultBranch) {
      return {
        kind: 'error',
        step: 'branch',
        message: "the repository follows the team's default branch: there is nothing to merge into",
      };
    }
    const tooOld = await ensureGitVersion(git, repo, 'merge the default branch');
    if (tooOld) {
      return { kind: 'error', step: 'git', message: tooOld };
    }
    const location = { run: git, repo };
    const base = await captureCheckout({ ...location, expectedOrigin: repoUrl });
    if (!base.ok) {
      return checkoutError(base, base.reason === 'branch' ? 'branch' : 'status');
    }
    await rememberUpstream(git, repo, { tip: base.trackingHead, saved: base.savedUpstream });
    const fetch = await git(['fetch', '--progress', '--prune', 'origin'], repo, 0, { idleMs: NETWORK_IDLE_MS });
    if (fetch.code !== 0) {
      return {
        ...remoteResult(fetch, { url, op: 'read' }, `git fetch failed: ${fetch.stderr}`),
        kind: 'error',
        step: 'fetch',
      };
    }
    const current = base.candidate.branch;
    if (current !== branch) {
      return {
        kind: 'error',
        step: 'branch',
        message: `the managed clone is on ${current || 'no branch'}, not ${branch}: sync it first (Sync now), then merge again`,
      };
    }
    const noUpstream = {
      kind: 'error',
      step: 'upstream',
      message: `branch ${branch} has no remote branch on ${url}: sync it first`,
    };
    const captured = await validateCheckout({
      ...location, candidate: base.candidate, ref: `refs/remotes/origin/${defaultBranch}`, bindUpstream: true, expectedUpstream: branch,
    });
    if (!captured.ok && captured.reason === 'upstream') {
      return noUpstream;
    }
    if (!captured.ok && captured.reason === 'incoming') {
      return {
        kind: 'error',
        step: 'default',
        message: `branch ${defaultBranch} not found on ${url}: sync first (Sync now), then merge again`,
      };
    }
    if (!captured.ok) {
      return checkoutError(captured);
    }
    const { candidate } = captured;
    const { head: ours, tip: theirs } = candidate;
    const status = await git(['status', '--porcelain', '-uall'], repo);
    if (status.code !== 0) {
      return { kind: 'error', step: 'status', message: `git status failed: ${status.stderr}` };
    }
    const files = status.stdout.split(/\r?\n/).filter((l) => l.trim() !== '').length;
    let ahead = 0;
    let behind = 0;
    if (ours !== candidate.upstreamHead) {
      const counts = await git(['rev-list', '--left-right', '--count', `${ours}...${candidate.upstreamHead}`], repo);
      if (counts.code !== 0) {
        return noUpstream;
      }
      [ahead, behind] = counts.stdout.split(/\s+/).map((n) => Number(n) || 0);
    }
    if (files > 0 || ahead > 0 || behind > 0) {
      return { kind: 'notLevel', files, ahead, behind };
    }
    if (ours === theirs) {
      return { kind: 'upToDate' };
    }
    const div = await git(['rev-list', '--left-right', '--count', `${ours}...${theirs}`], repo);
    if (div.code !== 0) {
      return { kind: 'error', step: 'merge', message: `git rev-list failed: ${div.stderr}` };
    }
    const [oursOnly, commits] = div.stdout.split(/\s+/).map((n) => Number(n) || 0);
    if (commits === 0) {
      return { kind: 'upToDate' };
    }
    let pushed;
    let fastForward;
    if (oursOnly === 0) {
      pushed = theirs;
      fastForward = true;
    } else {
      const merge = await git(['-c', 'core.quotePath=false', 'merge-tree', '--write-tree', '--name-only', ours, theirs], repo);
      if (merge.code === 1) {
        const paths = [];
        for (const line of merge.stdout.split(/\r?\n/).slice(1)) {
          if (line === '') {
            break;
          }
          paths.push(line);
        }
        return { kind: 'conflict', files: [...new Set(paths)].sort() };
      }
      if (merge.code !== 0) {
        return { kind: 'error', step: 'merge', message: `git merge-tree failed: ${merge.stderr}` };
      }
      const tree = merge.stdout.split(/\r?\n/)[0];
      const signed = (await git(['config', '--bool', 'commit.gpgSign'], repo)).stdout === 'true';
      const commit = await git(
        [
          'commit-tree',
          ...(signed ? ['-S'] : []),
          tree,
          '-p',
          ours,
          '-p',
          theirs,
          '-m',
          `Merge branch '${defaultBranch}' into ${branch}`,
        ],
        repo,
      );
      if (commit.code !== 0) {
        if (/Author identity unknown|Please tell me who you are/.test(commit.stderr)) {
          return { kind: 'error', step: 'commit', message: IDENTITY_MESSAGE };
        }
        return { kind: 'error', step: 'commit', message: `git commit-tree failed: ${commit.stderr}` };
      }
      pushed = commit.stdout;
      fastForward = false;
    }
    const refused = await linkRefusal(git, repo, pushed, workRoot);
    if (refused) {
      return refused;
    }
    // leased on the tip the checks saw: a branch moved or deleted on the server since the fetch is refused, never
    // overwritten or created again
    const ready = await validateCheckout({ ...location, candidate });
    if (!ready.ok) {
      return checkoutError(ready, 'push');
    }
    const push = await git(
      ['push', '--progress', 'origin', `--force-with-lease=refs/heads/${branch}:${ours}`, `${pushed}:refs/heads/${branch}`],
      repo,
      0,
      { idleMs: NETWORK_IDLE_MS },
    );
    if (push.code !== 0) {
      if (/\(stale info\)/.test(push.stderr)) {
        return {
          kind: 'error',
          step: 'push',
          reason: 'notFastForward',
          ...describeRemote('notFastForward', { url, branch, op: 'merge' }),
        };
      }
      return {
        ...remoteResult(push, { url, branch, op: 'merge' }, `git push failed: ${push.stderr}`),
        kind: 'error',
        step: 'push',
      };
    }
    const afterPush = await validateCheckout({ ...location, candidate, upstreamHead: pushed });
    if (!afterPush.ok) {
      log(`merged and pushed ${pushed}, but the managed checkout changed during the push`);
      return { kind: 'merged', head: pushed, commits, fastForward, cloneBehind: true, checkoutChanged: true };
    }
    const ff = await git(['merge', '--ff-only', pushed], repo);
    if (ff.code !== 0) {
      // an edit saved in the clone during the push: the clone stays behind its upstream, so no "up to date" record
      // (a timed sync would skip it); the caller syncs it, which puts the edit back on top or reports a conflict
      log(
        redactUrls(
          `merged and pushed ${pushed}, but the fast-forward of the managed clone failed: ${ff.stderr} (the next sync brings it)`,
        ),
      );
      return { kind: 'merged', head: pushed, commits, fastForward, cloneBehind: true };
    }
    await rememberUpstream(git, repo, pushed);
    writeState(stateFile, { kind: 'upToDate', head: pushed });
    return { kind: 'merged', head: pushed, commits, fastForward, cloneBehind: false };
  });
  return redacted(result);
}

module.exports = {
  defaultBranchName,
  commitAll,
  IDENTITY_MESSAGE,
  commitAndPush,
  branchNameError,
  createBranch,
  resetPushedCheckout,
  mergeDefault,
};
