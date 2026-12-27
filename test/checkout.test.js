'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { captureCheckout, validateCheckout, headOf, branchOf } = require('../lib/checkout');
const { commitAndPush, createBranch, resetPushedCheckout } = require('../lib/contribute');
const { syncManaged, prepareDiscard, discardLocalChanges } = require('../lib/sync');
const { tmpDir, rmDir, writeFile, git, commitAll } = require('./helpers');
const { fwd, setup } = require('./contribute-helpers');

const changed = /checkout or its incoming revision changed.*Sync now/;

test('sync refuses a different upstream even when it is level with HEAD', async (t) => {
  const f = await setup(t);
  git(['branch', 'other', 'main'], f.origin);
  git(['fetch', 'origin'], f.clone);
  git(['branch', '--set-upstream-to=origin/other'], f.clone);
  f.teamPush('incoming.md', 'new\n', 'team change');
  const result = await syncManaged({ ...f.sargs, branch: 'main' });
  assert.equal(result.kind, 'error');
  assert.match(result.message, /upstream/);
  assert.equal(JSON.parse(fs.readFileSync(f.sargs.stateFile, 'utf8')).kind, 'error');
  assert.equal(fs.existsSync(path.join(f.clone, 'incoming.md')), false);
});

test('URL changes allow local discard and only verified aliases can push', async (t) => {
  const f = await setup(t);
  const old = 'https://example.test/team/repo.git';
  const next = 'git@example.test:team/repo.git';
  git(['remote', 'set-url', 'origin', old], f.clone);
  git(['config', `url.${fwd(f.origin)}.insteadOf`, old], f.clone);
  writeFile(f.clone, 'g.md', 'mine\n');
  const refused = await commitAndPush({ ...f.args, repoUrl: next });
  assert.equal(refused.kind, 'error');
  assert.match(refused.message, /previous URL/);
  git(['config', '--add', `url.${fwd(f.origin)}.insteadOf`, next], f.clone);
  assert.equal((await syncManaged({ ...f.sargs, repoUrl: next })).reason, 'localChanges');
  const prepared = await prepareDiscard({ ...f.sargs, expectedOrigin: next });
  assert.equal(prepared.ok, true);
  git(['remote', 'set-url', 'origin', next], f.clone);
  assert.equal((await discardLocalChanges({ ...f.sargs, candidate: prepared.candidate })).ok, false);
  git(['remote', 'set-url', 'origin', old], f.clone);
  assert.equal((await discardLocalChanges({ ...f.sargs, candidate: prepared.candidate })).ok, true);
  writeFile(f.clone, 'g.md', 'push this\n');
  const pushed = await commitAndPush({ ...f.args, repoUrl: next });
  assert.equal(pushed.kind, 'pushed', pushed.message);
  assert.equal(git(['show', 'main:g.md'], f.origin), 'push this');
});

test('ordinary Commit and push batches checkout reads at mutation boundaries', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  let calls = 0;
  const run = (...args) => {
    calls++;
    return f.run(...args);
  };
  const pushed = await commitAndPush({ ...f.args, run, beforeCommit: async () => ({ ok: true }) });
  assert.equal(pushed.kind, 'pushed', pushed.message);
  assert.ok(calls <= 35, `expected at most 35 calls after batching, got ${calls}`);
});

test('the checks before a commit are told of a file saved while the tree was built', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  let saved = false;
  const run = (args, ...rest) => {
    if (args[0] === 'read-tree' && !saved) {
      saved = true;
      writeFile(f.clone, 'late.md', 'late\n');
    }
    return f.run(args, ...rest);
  };
  let told;
  const r = await commitAndPush({ ...f.args, run, beforeCommit: async ({ changed: paths }) => { told = paths; return { ok: true }; } });
  assert.equal(r.kind, 'pushed', r.message);
  assert.deepEqual(told, ['g.md', 'late.md']);
  assert.equal(git(['show', 'main:late.md'], f.origin), 'late');
});

test('captureCheckout reads a concrete ref inside for-each-ref without an extra rev-parse', async (t) => {
  const f = await setup(t);
  let calls = 0;
  const run = (args, ...rest) => {
    calls++;
    return f.run(args, ...rest);
  };
  const r = await captureCheckout({ run, repo: f.clone, ref: 'refs/remotes/origin/main', bindUpstream: true });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.candidate.tip, r.candidate.upstreamHead);
  assert.equal(calls, 4, `expected 4 calls (no separate rev-parse for concrete ref), got ${calls}`);
});

for (const change of ['edit', 'delete', 'new file only']) {
  test(`project cleanup preserves changes during final validation (${change})`, async (t) => {
    const f = await setup(t);
    writeFile(f.clone, 'g.md', 'carried\n');
    const r = await createBranch({ ...f.args, branch: 'next', follow: false, repoUrl: fwd(f.origin) });
    assert.ok(r.checkout);
    let checks = 0;
    const run = afterCommand(f, (args) => args.includes('--show-toplevel') && ++checks === 2, () => {
      if (change === 'edit') {
        writeFile(f.clone, 'g.md', 'saved during validation\n');
      } else if (change === 'delete') {
        fs.unlinkSync(path.join(f.clone, 'g.md'));
      }
      writeFile(f.clone, 'late.md', 'late\n');
    });
    const result = await resetPushedCheckout({ ...f.args, run, baseHead: r.baseHead, pushedTree: r.pushedTree, checkout: r.checkout });
    assert.equal(result.kind, 'kept', result.message);
    assert.equal(fs.readFileSync(path.join(f.clone, 'late.md'), 'utf8'), 'late\n');
    if (change === 'delete') {
      assert.equal(fs.existsSync(path.join(f.clone, 'g.md')), false);
    } else {
      assert.equal(fs.readFileSync(path.join(f.clone, 'g.md'), 'utf8'), change === 'edit' ? 'saved during validation\n' : 'g\n');
    }
  });
}

function afterCommand(f, match, action) {
  let ran = false;
  return async (args, ...rest) => {
    const r = await f.run(args, ...rest);
    if (!ran && match(args) && r.code === 0) {
      ran = true;
      action(args);
    }
    return r;
  };
}

test('checkout capture rejects the wrong root and origin, and supports a Git URL rewrite', async (t) => {
  const f = await setup(t);
  const location = { run: f.run, repo: f.clone, bindUpstream: true };
  const nested = path.join(f.clone, 'nested');
  fs.mkdirSync(nested);
  assert.equal((await captureCheckout({ ...location, repo: nested })).reason, 'root');
  assert.equal((await captureCheckout({ ...location, expectedOrigin: fwd(f.work) })).reason, 'origin');
  const alias = 'https://example.test/team.git';
  git(['config', `url.${fwd(f.origin)}.insteadOf`, alias], f.clone);
  git(['remote', 'set-url', 'origin', alias], f.clone);
  const r = await captureCheckout({ ...location, expectedOrigin: alias });
  assert.equal(r.ok, true, r.message);
  assert.equal(JSON.stringify(r).includes(alias), false);
  assert.equal((await validateCheckout({ ...location, candidate: r.candidate })).ok, true);
  git(['config', `url.${fwd(f.origin)}.insteadOf`, 'https://example.test/unrelated.git'], f.clone);
  assert.match((await validateCheckout({ ...location, candidate: r.candidate })).message, changed);
});

test('checkout validation detects a switch to the same commit, a moved HEAD, and an upstream moved at the same commit', async (t) => {
  const f = await setup(t);
  const location = { run: f.run, repo: f.clone, bindUpstream: true };
  const { candidate } = await captureCheckout(location);
  git(['switch', '-c', 'other'], f.clone);
  assert.match((await validateCheckout({ ...location, candidate })).message, changed);
  git(['switch', 'main'], f.clone);
  git(['branch', 'remote-other', candidate.head], f.origin);
  git(['fetch', 'origin'], f.clone);
  git(['branch', '--set-upstream-to=origin/remote-other'], f.clone);
  assert.match((await validateCheckout({ ...location, candidate })).message, changed);
  git(['branch', '--set-upstream-to=origin/main'], f.clone);
  writeFile(f.clone, 'new.md', 'local\n');
  commitAll(f.clone, 'local');
  assert.match((await validateCheckout({ ...location, candidate })).message, changed);
});

test('sync keeps local edits when upstream changes during the conflict check', async (t) => {
  const f = await setup(t);
  const head = git(['rev-parse', 'HEAD'], f.clone);
  writeFile(f.clone, 'g.md', 'mine\n');
  f.teamPush('team.md', 'team\n', 'team change');
  const incoming = git(['rev-parse', 'HEAD'], f.work);
  const run = afterCommand(f, (args) => args.includes('merge-tree'), (args) => {
    assert.ok(args.includes(incoming));
    f.teamPush('later.md', 'more\n', 'later change');
    git(['fetch', 'origin'], f.clone);
  });
  const r = await syncManaged({ ...f.sargs, run });
  assert.equal(r.kind, 'error');
  assert.match(r.message, changed);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(fs.readFileSync(path.join(f.clone, 'g.md'), 'utf8'), 'mine\n');
  assert.equal(fs.existsSync(path.join(f.clone, 'team.md')), false);
});

test('switch refuses when the fetched switch ref moves before checkout', async (t) => {
  const f = await setup(t);
  const head = git(['rev-parse', 'HEAD'], f.clone);
  f.teamPush('team.md', 'team\n', 'team change');
  git(['push', 'origin', 'main:refs/heads/next'], f.work);
  const ref = 'refs/team-plugins/switch';
  const run = afterCommand(f, (args) => args.includes('for-each-ref') && args.includes(ref), () => {
    git(['update-ref', ref, head], f.clone);
  });
  const r = await syncManaged({ ...f.sargs, branch: 'next', run });
  assert.equal(r.kind, 'error');
  assert.match(r.message, changed);
  assert.equal(git(['branch', '--show-current'], f.clone), 'main');
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), head);
  assert.equal(fs.existsSync(path.join(f.clone, 'team.md')), false);
});

test('switch refuses after an edit arrives during the fetch', async (t) => {
  const f = await setup(t);
  f.teamPush('team.md', 'team\n', 'team change');
  git(['push', 'origin', 'main:refs/heads/next'], f.work);
  const run = afterCommand(f, (args) => args.includes('fetch'), () => {
    writeFile(f.clone, 'g.md', 'saved during fetch\n');
  });
  const r = await syncManaged({ ...f.sargs, branch: 'next', run });
  assert.equal(r.kind, 'error');
  assert.equal(r.reason, 'localChanges');
  assert.equal(git(['branch', '--show-current'], f.clone), 'main');
  assert.equal(fs.readFileSync(path.join(f.clone, 'g.md'), 'utf8'), 'saved during fetch\n');
  assert.equal(fs.existsSync(path.join(f.clone, 'team.md')), false);
});

test('Commit and push keeps a local commit when the fetched tip changes during the conflict check', async (t) => {
  const f = await setup(t);
  f.teamPush('team.md', 'team\n', 'team change');
  writeFile(f.clone, 'g.md', 'mine\n');
  const run = afterCommand(f, (args) => args.includes('merge-tree'), () => {
    f.teamPush('later.md', 'more\n', 'later change');
    git(['fetch', 'origin'], f.clone);
  });
  const r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'error');
  assert.match(r.message, changed);
  assert.equal(git(['log', '-1', '--format=%s'], f.clone), 'my change');
  assert.equal(git(['log', '-1', '--format=%s'], f.origin), 'later change');
  assert.equal(fs.existsSync(path.join(f.clone, 'team.md')), false);
});

test('Commit and push reports a successful push without recording stale sync state', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  const head = git(['rev-parse', 'HEAD'], f.clone);
  const stateBefore = fs.readFileSync(f.sargs.stateFile, 'utf8');
  const run = afterCommand(f, (args) => args.includes('push'), () => {
    git(['update-ref', 'refs/remotes/origin/main', head], f.clone);
  });
  const r = await commitAndPush({ ...f.args, run });
  assert.equal(r.kind, 'pushed');
  assert.equal(r.head, git(['rev-parse', 'HEAD'], f.origin));
  assert.equal(fs.readFileSync(f.sargs.stateFile, 'utf8'), stateBefore);
});

test('Discard leaves tracked and untracked work alone when the confirmed upstream changes', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'g.md', 'mine\n');
  writeFile(f.clone, 'extra.md', 'untracked\n');
  const args = { ...f.sargs, expectedOrigin: f.sargs.repoUrl };
  const prepared = await prepareDiscard(args);
  assert.equal(prepared.ok, true, prepared.message);
  assert.equal(fs.existsSync(args.lockFile), false);
  f.teamPush('team.md', 'team\n', 'team change');
  git(['fetch', 'origin'], f.clone);
  const refused = await discardLocalChanges({ ...args, candidate: prepared.candidate });
  assert.equal(refused.ok, false);
  assert.match(refused.message, changed);
  assert.equal(fs.readFileSync(path.join(f.clone, 'g.md'), 'utf8'), 'mine\n');
  assert.equal(fs.readFileSync(path.join(f.clone, 'extra.md'), 'utf8'), 'untracked\n');
  const fresh = await prepareDiscard(args);
  assert.equal((await discardLocalChanges({ ...args, candidate: fresh.candidate })).ok, true);
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), fresh.candidate.tip);
  assert.equal(fs.existsSync(path.join(f.clone, 'extra.md')), false);
});

test('branchOf names the branch of what headOf gives, and none for a detached commit or no repository', () => {
  const commit = 'a'.repeat(40);
  assert.deepEqual([`refs/heads/a/b ${commit}`, 'refs/heads/a/b', commit, ''].map(branchOf), ['a/b', 'a/b', '', '']);
});

test('headOf follows the commit of the branch, with no git process', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  assert.equal(headOf(root), '');
  git(['init', '-b', 'main'], root);
  assert.equal(headOf(root), 'refs/heads/main', 'an unborn branch');
  writeFile(root, 'a.md', 'one\n');
  const first = commitAll(root, 'one');
  const onMain = headOf(root);
  assert.equal(onMain, `refs/heads/main ${first}`);
  writeFile(root, 'a.md', 'two\n');
  const second = commitAll(root, 'two');
  assert.equal(headOf(root), `refs/heads/main ${second}`);
  git(['checkout', '-b', 'other'], root);
  assert.equal(headOf(root), `refs/heads/other ${second}`, 'a new branch at the same commit');
  git(['pack-refs', '--all'], root);
  assert.equal(headOf(root), `refs/heads/other ${second}`, 'packed refs');
  git(['checkout', '--detach'], root);
  assert.equal(headOf(root), second);
  git(['checkout', 'main'], root);
  git(['reset', '--hard', first], root);
  assert.equal(headOf(root), `refs/heads/main ${first}`);
  writeFile(root, 'linked/.git', 'gitdir: ../.git\n');
  assert.equal(headOf(path.join(root, 'linked')), '', 'a .git file');
});

test('project branch cleanup keeps carried edits when the original checkout upstream changes', async (t) => {
  const f = await setup(t);
  writeFile(f.clone, 'extra.md', 'carried\n');
  const r = await createBranch({ ...f.args, branch: 'next', follow: false, repoUrl: fwd(f.origin) });
  assert.equal(r.kind, 'created');
  assert.ok(r.checkout);
  f.teamPush('team.md', 'team\n', 'team change');
  git(['fetch', 'origin'], f.clone);
  const cleanup = await resetPushedCheckout({ ...f.args, baseHead: r.baseHead, pushedTree: r.pushedTree, checkout: r.checkout });
  assert.equal(cleanup.kind, 'error');
  assert.match(cleanup.message, changed);
  assert.equal(fs.readFileSync(path.join(f.clone, 'extra.md'), 'utf8'), 'carried\n');
  assert.equal(git(['rev-parse', 'HEAD'], f.clone), r.baseHead);
});
