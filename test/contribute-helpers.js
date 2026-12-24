'use strict';

// Fixtures shared by the contribute tests (contribute.test.js, contribute-branch.test.js, contribute-merge.test.js).

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeGit } = require('../lib/git');
const sync = require('../lib/sync');
const { writeFile, git, commitAll, copyFixture } = require('./helpers');

const fwd = (p) => p.replace(/\\/g, '/');
const EIGHT = '1\n2\n3\n4\n5\n6\n7\n8\n';
const withLine = (n, text) => EIGHT.split('\n').map((l) => (l === String(n) ? text : l)).join('\n');

// git with an identity, whatever the machine's configuration
const OPTS = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
function makeRun() {
  const run = makeGit('git');
  return (args, cwd, timeoutMs, opts) => run([...OPTS, ...args], cwd, timeoutMs, opts);
}

// everything the fixture holds, computed from its root (the template's while building, a copy's afterwards)
function fixtureOf(root) {
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  const store = path.join(root, 'store');
  const run = makeRun();
  const workRoot = path.join(root, 'incoming');
  const sargs = {
    run,
    workRoot,
    managedRepo: path.join(store, 'repo'),
    repoUrl: fwd(origin),
    branch: '',
    lockFile: path.join(store, 'sync.lock'),
    stateFile: path.join(store, 'state.json'),
  };
  const clone = sargs.managedRepo;
  const args = { run, workRoot, repo: clone, lockFile: sargs.lockFile, stateFile: sargs.stateFile, message: 'my change' };
  const teamPush = (file, text, message) => {
    writeFile(work, file, text);
    commitAll(work, message);
    git(['push', 'origin', 'main'], work);
  };
  return { root, origin, work, clone, args, sargs, teamPush, run };
}

async function buildSetup(root) {
  const { origin, work, clone, sargs } = fixtureOf(root);
  fs.mkdirSync(origin);
  git(['init', '--bare', '-b', 'main'], origin);
  fs.mkdirSync(work);
  git(['init', '-b', 'main'], work);
  git(['config', 'core.autocrlf', 'false'], work);
  writeFile(work, 'f.md', EIGHT);
  writeFile(work, 'g.md', 'g\n');
  commitAll(work, 'initial');
  git(['remote', 'add', 'origin', fwd(origin)], work);
  git(['push', '-u', 'origin', 'main'], work);
  assert.equal((await sync.syncManaged(sargs)).kind, 'cloned');
  git(['config', 'core.autocrlf', 'false'], clone);
}

// bare origin, a work clone of it (the team's) and a synced managed clone
async function setup(t) {
  return fixtureOf(await copyFixture(t, 'setup', buildSetup));
}

module.exports = { fwd, EIGHT, withLine, OPTS, fixtureOf, buildSetup, setup };
