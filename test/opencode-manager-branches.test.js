'use strict';

// A change of the requested branch after a recent sync, and the row while the clone isn't on it (request 83).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { headOf, branchOf } = require('../lib/checkout');
const managerLib = require('../opencode/manager');
const { git, writeFile, commitAll } = require('./helpers');
const { SKILL, skillChange, watching, pinBranch, loadAll, skillOf, inProject } = require('./opencode-helpers');

// `main`, `topic` and `feature` on the server with other skill texts, and a sync of `main` just done.
async function branches(t) {
  const w = await watching(t);
  const { m, mgr } = w;
  for (const name of ['topic', 'feature']) {
    git(['checkout', '-q', '-b', name, 'main'], m.work);
    writeFile(m.work, SKILL, skillChange(name)[SKILL]);
    commitAll(m.work, name);
    git(['push', '-q', 'origin', name], m.work);
  }
  git(['checkout', '-q', 'main'], m.work);
  await mgr.syncNow();
  const sync = async (how, manager = mgr) => (await manager.syncNow(how)).results[0]?.kind;
  const row = async () => {
    const [repo] = (await mgr.getState()).repositories;
    return [repo.kind, repo.text, repo.onBranch, repo.requestedBranch];
  };
  const on = () => branchOf(headOf(m.clone));
  // what a session loads
  const text = () => {
    const body = skillOf(loadAll(mgr, m.root), 'code-review').body.trim();
    return ['topic', 'feature'].includes(body) ? body : 'main';
  };
  return { ...w, sync, row, on, text };
}

test('a branch that the settings change is loaded by the next startup or timed sync, both ways', async (t) => {
  const { m, sync, row, on, text, state } = await branches(t);
  assert.equal(await sync({ timed: true }), 'skipped');
  for (const how of [{ startup: true }, { timed: true }]) {
    pinBranch(m, 'topic');
    assert.deepEqual(await row(), ['pending', 'waiting to switch', 'main', 'topic']);
    assert.equal(await sync(how), 'switched');
    assert.deepEqual([on(), text(), await row()], ['topic', 'topic', ['ok', 'up to date', undefined, undefined]]);
    assert.equal(await sync(how), 'skipped', 'the same target');
    assert.equal(await sync(how, inProject(managerLib.createManager(m.options))), 'skipped', 'in another project too');

    pinBranch(m, '');
    assert.deepEqual(await row(), ['pending', 'waiting to switch', 'topic', 'main']);
    assert.equal(await sync(how), 'switched');
    assert.deepEqual([on(), text()], ['main', 'main']);
  }
  const { defaultBranch: _gone, ...saved } = JSON.parse(fs.readFileSync(state, 'utf8'));
  fs.writeFileSync(state, JSON.stringify(saved));
  assert.equal(await sync({ timed: true }), 'upToDate', 'the default branch is not known');
});

test('a switch between two named branches is not taken for a recent sync', async (t) => {
  const { m, sync, row, on, text } = await branches(t);
  let from = 'main';
  for (const [name, how] of [['topic', { startup: true }], ['feature', { startup: true }], ['topic', { timed: true }]]) {
    pinBranch(m, name);
    assert.deepEqual(await row(), ['pending', 'waiting to switch', from, name]);
    assert.equal(await sync(how), 'switched');
    assert.deepEqual([on(), text(), (await row())[1]], [name, name, 'up to date']);
    from = name;
  }
});

test('a branch that does not exist is an error, and the version that was loaded stays', async (t) => {
  const { m, sync, row, on, text } = await branches(t);
  pinBranch(m, 'gone');
  assert.equal(await sync({ timed: true }), 'error');
  assert.deepEqual(await row(), ['error', 'error', 'main', 'gone']);
  assert.deepEqual([on(), text()], ['main', 'main']);
});

test('a recent result that waited does not count', async (t) => {
  const { m, running, server, automatic, sync, row } = await branches(t);
  running.push(server('lint', true));
  git(['push', '-q', 'origin', 'topic:trunk'], m.work);
  git(['symbolic-ref', 'HEAD', 'refs/heads/trunk'], path.join(m.root, 'team.git'));
  assert.equal((await automatic())[0], 'waiting');
  pinBranch(m, 'main'); // where the clone is
  assert.equal(await sync({ timed: true }), 'upToDate');
  assert.deepEqual(await row(), ['ok', 'up to date', undefined, undefined]);
});

test('with the timed syncs off, a startup still syncs', async (t) => {
  const { m, sync } = await branches(t);
  const config = JSON.parse(fs.readFileSync(m.options.configFile, 'utf8'));
  fs.writeFileSync(m.options.configFile, JSON.stringify({ ...config, updateIntervalMinutes: 0 }));
  assert.equal(await sync({ timed: true }), undefined);
  assert.equal(await sync({ startup: true }), 'upToDate');
});

test('a branch or repository that is not found names team-plugins.json, in the answer, on the row and in another project', async (t) => {
  const { m, mgr } = await watching(t);
  const shown = async (hint) => {
    const [{ message }] = (await mgr.syncNow()).results;
    assert.ok(message.endsWith(hint), message);
    for (const one of [mgr, inProject(managerLib.createManager(m.options))]) { // the second one knows it from the state file
      const [{ error }] = (await one.getState()).repositories;
      assert.equal(error, message);
    }
  };
  pinBranch(m, 'nope');
  await shown('Correct or remove its "branch" in team-plugins.json, then Sync now.');
  pinBranch(m, '');
  fs.renameSync(path.join(m.root, 'team.git'), path.join(m.root, 'gone.git'));
  await shown('Check its URL in team-plugins.json.');
});
