'use strict';

// Fixtures shared by the sync tests (sync.test.js, sync-files.test.js, sync-server.test.js).

const fs = require('fs');
const path = require('path');
const { makeGit } = require('../lib/git');
const { writeFile, makePlugin, git, commitAll, copyFixture } = require('./helpers');

const fwd = (p) => p.replace(/\\/g, '/');

// git with an identity and without line-ending conversion, whatever the machine's configuration
const OPTS = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
function makeRun() {
  const run = makeGit('git');
  return (args, cwd, timeoutMs, opts) => run([...OPTS, ...args], cwd, timeoutMs, opts);
}

// origin.git (bare) + work clone with one commit pushed to main
function makeOrigin(root, name = 'origin') {
  const origin = path.join(root, `${name}.git`);
  const work = path.join(root, `${name}-work`);
  fs.mkdirSync(origin);
  git(['init', '--bare', '-b', 'main'], origin);
  fs.mkdirSync(work);
  git(['init', '-b', 'main'], work);
  writeFile(work, '.cursor-plugin/marketplace.json', JSON.stringify({ plugins: [{ name: 'p', source: './p' }] }));
  makePlugin(work, 'p', { skills: ['s'] });
  commitAll(work, 'initial');
  git(['remote', 'add', 'origin', fwd(origin)], work);
  git(['push', '-u', 'origin', 'main'], work);
  return { origin: fwd(origin), work };
}

// what `setup` returns, computed from the root of the folder `makeOrigin(root)` filled (the template's or a copy's)
function setupOf(root) {
  const store = path.join(root, 'store');
  const origin = fwd(path.join(root, 'origin.git'));
  const work = path.join(root, 'origin-work');
  const args = {
    run: makeRun(),
    workRoot: path.join(root, 'incoming'),
    managedRepo: path.join(store, '.cursor', 'plugins', 'repo'),
    repoUrl: origin,
    branch: '',
    lockFile: path.join(store, 'sync.lock'),
    stateFile: path.join(store, 'state.json'),
  };
  return { root, store, origin, work, args };
}

async function setup(t) {
  return setupOf(await copyFixture(t, 'origin', (root) => makeOrigin(root)));
}

function pushCommit(work, file, text, message) {
  writeFile(work, file, text);
  const sha = commitAll(work, message);
  git(['push', 'origin', 'main'], work);
  return sha;
}

const refsOf = (clone, pattern) => git(['for-each-ref', '--format=%(refname:short)', pattern], clone);

// a `dev` branch on origin with p/dev.txt
function pushDev(f) {
  git(['checkout', '-b', 'dev'], f.work);
  writeFile(f.work, 'p/dev.txt', 'dev');
  commitAll(f.work, 'dev commit');
  git(['push', 'origin', 'dev'], f.work);
  git(['checkout', 'main'], f.work);
}

const MIN2_AGO = () => new Date(Date.now() - 2 * 60 * 1000);

module.exports = { fwd, makeOrigin, setupOf, setup, pushCommit, refsOf, pushDev, MIN2_AGO };
