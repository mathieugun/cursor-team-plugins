'use strict';

const {
  withLock,
  writeState,
  logged,
  redacted,
  localChanges,
  checkConflicts,
  blockingChanges,
  rememberUpstream,
  oldBranchRef,
  NETWORK_IDLE_MS,
} = require('./sync');
const { remoteResult } = require('./remoteErrors');
const { pullRequestPage } = require('./pullRequest');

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

// Stages everything and commits it. null on success, an error result otherwise.
async function commitAll(git, repo, message) {
  const add = await git(['add', '-A'], repo);
  if (add.code !== 0) {
    return { kind: 'error', step: 'add', message: `git add failed: ${add.stderr}` };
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

// { remote, branch } of the upstream (for example origin/main).
async function upstream(git, repo) {
  const up = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repo);
  if (up.code !== 0) {
    return { error: { kind: 'error', step: 'upstream', message: `no upstream branch: ${up.stderr}` } };
  }
  const i = up.stdout.indexOf('/');
  return { remote: up.stdout.slice(0, i), branch: up.stdout.slice(i + 1) };
}

async function commitAndPush({ run, repo, message, lockFile, stateFile, repoUrl, log = () => {} }) {
  const url = repoUrl || 'the team repository';
  const result = await withLock({ lockFile, repo, log }, async () => {
    const git = logged(run, log);
    // before the prune: a branch the server deleted after a squash merge loses origin/<branch> here, and its pushed
    // commits would then block every switch
    await rememberUpstream(git, repo);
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
    if (files.length > 0) {
      const failed = await commitAll(git, repo, message);
      if (failed) {
        return failed;
      }
    }
    const counts = await git(['rev-list', '--left-right', '--count', 'HEAD...@{u}'], repo);
    if (counts.code !== 0) {
      return { kind: 'error', step: 'fetch', message: `no upstream branch: ${counts.stderr}` };
    }
    const behind = Number(counts.stdout.split(/\s+/)[1]) || 0;
    if (behind > 0) {
      let conflicts;
      try {
        conflicts = await checkConflicts({ run: git, repo, files: [] });
      } catch (err) {
        return { kind: 'error', step: 'conflicts', message: err.message };
      }
      if (conflicts.length > 0) {
        return { kind: 'conflict', files: conflicts };
      }
      const rebase = await git(['rebase', '@{u}'], repo);
      if (rebase.code !== 0) {
        await git(['rebase', '--abort'], repo);
        return { kind: 'error', step: 'rebase', message: `git rebase failed: ${rebase.stderr}` };
      }
    }
    const up = await upstream(git, repo);
    if (up.error) {
      return up.error;
    }
    const count = await git(['rev-list', '--count', '@{u}..HEAD'], repo);
    const commits = Number(count.stdout) || 0;
    const push = await git(['push', '--progress', up.remote, `HEAD:refs/heads/${up.branch}`], repo, 0, {
      idleMs: NETWORK_IDLE_MS,
    });
    if (push.code !== 0) {
      return {
        ...remoteResult(push, { url, branch: up.branch, op: 'push' }, `git push failed: ${push.stderr}`),
        kind: 'error',
        step: 'push',
      };
    }
    const head = (await git(['rev-parse', 'HEAD'], repo)).stdout;
    writeState(stateFile, { kind: 'upToDate', head });
    return { kind: 'pushed', head, branch: up.branch, commits };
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
async function createBranch({ run, repo, branch, from = '', message = '', lockFile, repoUrl, log = () => {} }) {
  const url = repoUrl || 'the team repository';
  const result = await withLock({ lockFile, repo, log }, async () => {
    const git = logged(run, log);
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
    if (carry) {
      if (blocking.files > 0) {
        if (String(message).trim() === '') {
          return {
            kind: 'error',
            step: 'commit',
            message: 'new local changes appeared in the managed clone: try again to give them a commit message',
          };
        }
        const failed = await commitAll(git, repo, message);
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
    const follow = async () => {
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
      await rememberUpstream(git, repo);
    };
    await follow();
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

module.exports = {
  defaultBranchName,
  commitAll,
  IDENTITY_MESSAGE,
  commitAndPush,
  branchNameError,
  createBranch,
};
