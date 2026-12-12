'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeGit } = require('../lib/git');
const { defaultBranchName, commitAndPush, branchNameError, createBranch, IDENTITY_MESSAGE } = require('../lib/contribute');
const { writeFile, git } = require('./helpers');
const { fwd, withLine, OPTS, setup } = require('./contribute-helpers');

test('nothing to push on a clean clone', async (t) => {
  const f = await setup(t);
  assert.deepEqual(await commitAndPush(f.args), { kind: 'nothing' });
});

test('commitAndPush commits files and pushes them', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  writeFile(f.clone, 'skills/new/SKILL.md', 'new\n');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.equal(r.branch, 'main');
  assert.equal(r.commits, 1);
  assert.equal(git(['log', '-1', '--format=%s', 'main'], f.origin), 'my change');
  assert.equal(git(['status', '--porcelain'], f.clone), '');
  const state = JSON.parse(fs.readFileSync(f.args.stateFile, 'utf8'));
  assert.equal(state.kind, 'upToDate');
  assert.equal(state.head, r.head);
  assert.equal(r.head, git(['rev-parse', 'HEAD'], f.clone));
  assert.equal(git(['show', 'main:f.md'], f.origin), withLine(1, 'mine').trim());
  assert.equal(git(['show', 'main:skills/new/SKILL.md'], f.origin), 'new');
});

test('commitAndPush pushes an unpushed local commit', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  git(['add', '-A'], f.clone);
  git([...OPTS, 'commit', '-m', 'earlier'], f.clone);
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.equal(r.commits, 1);
  assert.equal(git(['log', '-1', '--format=%s', 'main'], f.origin), 'earlier');
});

test('commitAndPush rebases on team commits to other files', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  f.teamPush('g.md', 'team\n', 'team g');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.deepEqual(git(['log', '-2', '--format=%s', 'main'], f.origin).split('\n'), ['my change', 'team g']);
});

test('commitAndPush reports a conflict and keeps the commit', async (t) => {
  const f = await setup(t);
  const before = git(['rev-parse', 'main'], f.origin);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const teamHead = git(['rev-parse', 'main'], f.origin);
  assert.notEqual(teamHead, before);
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'conflict');
  assert.deepEqual(r.files, ['f.md']);
  assert.equal(git(['log', '-1', '--format=%s'], f.clone), 'my change');
  assert.equal(git(['rev-parse', 'main'], f.origin), teamHead);
  assert.ok(!fs.existsSync(path.join(f.clone, '.git', 'rebase-merge')));
});

test('commitAndPush reports a rejected push', async (t) => {
  const f = await setup(t);
  const hook = '#!/bin/sh\necho "GitLab: You are not allowed to push code to protected branches on this project." >&2\nexit 1\n';
  writeFile(f.origin, 'hooks/pre-receive', hook);
  fs.chmodSync(path.join(f.origin, 'hooks', 'pre-receive'), 0o755);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'push');
  assert.equal(r.reason, 'pushRejected');
  assert.ok(r.actions.includes('pullRequest'));
  assert.ok(r.message.includes('You are not allowed to push code to protected branches'), r.message);
});

test('commitAndPush reports an unreachable server', async (t) => {
  const f = await setup(t);
  git(['remote', 'set-url', 'origin', 'http://127.0.0.1:1/x.git'], f.clone);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'fetch');
  assert.equal(r.reason, 'unreachable');
});

test('a push and a fetch that fail never leak the credentials of the URL', async (t) => {
  const f = await setup(t);
  const secretUrl = 'https://user:secret@127.0.0.1:9/team.git';
  // the wording of an older git, which repeats the URL with its user info
  const stderr = `fatal: unable to access '${secretUrl}/': Could not connect to server`;
  const logLines = [];
  const failing = (names) => (args, cwd, timeoutMs, opts) => {
    const name = args.find((a) => names.includes(a));
    if (name) {
      return Promise.resolve({ code: 128, stdout: '', stderr });
    }
    return f.run(args, cwd, timeoutMs, opts);
  };
  const common = { ...f.args, repoUrl: secretUrl, expectedOrigin: fwd(f.origin), log: (line) => logLines.push(line) };
  writeFile(f.clone, 'g.md', 'mine\n');
  const results = [await commitAndPush({ ...common, run: failing(['fetch']) })];
  assert.equal(results[0].step, 'fetch');
  assert.equal(results[0].reason, 'unreachable');
  results.push(await commitAndPush({ ...common, run: failing(['push']) }));
  assert.equal(results[1].step, 'push');
  // the commit of the first failed push is already made: push it to a branch, failing the same way
  results.push(await createBranch({ ...common, run: failing(['push']), branch: 'team-plugins/leak' }));
  assert.equal(results[2].step, 'push');
  for (const r of results) {
    assert.ok(!JSON.stringify(r).includes('secret'), JSON.stringify(r));
  }
  assert.ok(logLines.length > 0);
  assert.ok(!logLines.join('\n').includes('secret'), logLines.join('\n'));
  // a failed push or fetch writes no state file (only a successful one does, with no message): nothing more to check
});

test('commitAndPush is busy while the lock is held', async (t) => {
  const f = await setup(t);
  fs.writeFileSync(f.args.lockFile, 'other');
  assert.deepEqual(await commitAndPush(f.args), { kind: 'busy' });
});

test('commitAndPush is not blocked by a stale index.lock', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  const lock = path.join(f.clone, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 2 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const r = await commitAndPush(f.args);
  assert.equal(r.kind, 'pushed');
  assert.ok(!fs.existsSync(lock));
});

test('defaultBranchName', () => {
  assert.equal(defaultBranchName('Jane D.', new Date(2026, 10, 22, 14, 5)), 'team-plugins/jane-d-20261122-1405');
  assert.equal(defaultBranchName('', new Date(2026, 0, 2, 3, 4)), 'team-plugins/20260102-0304');
});

test('commitAndPush reports an old git', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'f.md', withLine(1, 'mine'));
  f.teamPush('f.md', withLine(1, 'team'), 'team f');
  const run = (args, cwd, timeoutMs, opts) =>
    args[args.length - 1] === 'version'
      ? Promise.resolve({ code: 0, stdout: 'git version 2.37.1', stderr: '' })
      : f.run(args, cwd, timeoutMs, opts);
  const r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'conflicts');
  assert.match(r.message, /git 2\.38 or later/);
});

test('a failing status is an error, not "nothing"', async (t) => {
  const f = await setup(t);
  const run = (args, cwd, timeoutMs, opts) =>
    args.includes('status')
      ? Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: boom' })
      : f.run(args, cwd, timeoutMs, opts);
  let r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'status');
  assert.match(r.message, /git status failed/);
  r = await createBranch({ ...f.args, run, branch: 'dev/mine' });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'status');
  assert.match(r.message, /git status/);
});

test('commitAndPush says how to set a missing git identity', async (t) => {
  const f = await setup(t);
  // no global or system identity, no guessing from the machine: as on a computer where git was never set up
  const emptyConfig = writeFile(f.root, 'empty.gitconfig', '');
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = emptyConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  t.after(() => {
    for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_NOSYSTEM', saved.nosystem]]) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
  const plain = makeGit('git');
  const run = (args, cwd, timeoutMs, opts) => plain(['-c', 'user.useConfigOnly=true', ...args], cwd, timeoutMs, opts);
  writeFile(f.clone, 'g.md', 'mine\n');
  const r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.equal(r.step, 'commit');
  assert.equal(r.message, IDENTITY_MESSAGE);
  assert.ok(r.message.startsWith("git doesn't know your name and email"), r.message);
  assert.ok(r.message.includes('git config --global user.email'));
  assert.equal(git(['status', '--porcelain'], f.clone), 'M g.md');
});

test('branchNameError accepts what git accepts and prints back unchanged', async (t) => {
  const f = await setup(t);
  const check = (name) => branchNameError({ run: f.run, cwd: f.clone, name });
  assert.equal(await check(''), 'Enter a branch name');
  assert.equal(await check('   '), 'Enter a branch name');
  assert.equal(await check('a..b'), 'a..b is not a valid branch name');
  assert.equal(await check('wip/x'), null);
  // `@{-1}` is a valid ref format that git prints as the previous branch's name: it is no name
  git(['checkout', '-b', 'other'], f.clone);
  git(['checkout', 'main'], f.clone);
  assert.equal(await check('@{-1}'), '@{-1} is not a valid branch name');
});

test('P2.2: commitAndPush with beforeCommit stops before staging/committing/pushing and binds approval to tree', async (t) => {
  const f = await setup(t);
  const headBefore = git(['rev-parse', 'HEAD'], f.origin);
  writeFile(f.clone, 'g.md', '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n');

  // beforeCommit rejects: leaves index clean, does not commit or push.
  const stopped = await commitAndPush({
    ...f.args,
    beforeCommit: async ({ tree, changed }) => {
      assert.ok(tree);
      assert.ok(changed.includes('g.md'));
      return {
        ok: false,
        problems: [{ file: 'g.md', line: 1, severity: 'error', message: 'conflict marker' }],
        key: 'g.md|1|error|conflict marker',
      };
    },
  });
  assert.equal(stopped.kind, 'checksChanged');
  assert.equal(stopped.key, 'g.md|1|error|conflict marker');
  assert.ok(stopped.tree);
  assert.equal(git(['rev-parse', 'HEAD'], f.origin), headBefore);
  assert.equal(git(['diff', '--cached', '--name-only'], f.clone), '');

  // Approving that exact tree succeeds and pushes.
  const approvedTree = stopped.tree;
  const pushed = await commitAndPush({
    ...f.args,
    beforeCommit: async ({ tree }) => ({ ok: tree === approvedTree }),
  });
  assert.equal(pushed.kind, 'pushed');
  assert.notEqual(git(['rev-parse', 'HEAD'], f.origin), headBefore);
});

test('P2.2: commitAndPush detects mid-check file edits (contentChanged) and preserves error messages without problems', async (t) => {
  const f = await setup(t);
  const headBefore = git(['rev-parse', 'HEAD'], f.origin);
  writeFile(f.clone, 'g.md', 'initial\n');

  // File edited during beforeCommit: write-tree mismatches expectedTree -> contentChanged, clean index, nothing pushed.
  const raced = await commitAndPush({
    ...f.args,
    beforeCommit: async () => {
      writeFile(f.clone, 'g.md', 'mutated during check\n');
      return { ok: true };
    },
  });
  assert.equal(raced.kind, 'checksChanged');
  assert.equal(raced.reason, 'contentChanged');
  assert.equal(git(['rev-parse', 'HEAD'], f.origin), headBefore);
  assert.equal(git(['diff', '--cached', '--name-only'], f.clone), '');

  // beforeCommit failing with message and no problems array preserves problems === undefined.
  const failed = await commitAndPush({
    ...f.args,
    beforeCommit: async () => ({ ok: false, message: 'validator exploded' }),
  });
  assert.equal(failed.kind, 'checksChanged');
  assert.equal(failed.problems, undefined);
  assert.equal(failed.message, 'validator exploded');
  assert.equal(git(['rev-parse', 'HEAD'], f.origin), headBefore);
});
