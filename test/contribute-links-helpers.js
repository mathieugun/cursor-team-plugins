'use strict';

// Shared fixtures for the symlink refusal tests (contribute-links.test.js, contribute-links-sync.test.js).

const assert = require('node:assert/strict');
const sync = require('../lib/sync');
const { writeFile, git, commitAll, copyFixture } = require('./helpers');
const { fwd, OPTS, fixtureOf, buildSetup } = require('./contribute-helpers');

const REFUSED = {
  kind: 'error',
  step: 'links',
  message: 'git records p/rules/link.mdc as a symbolic link. Delete it and commit, then add an ordinary file.',
};
const LINK = 'p/rules/link.mdc';

function commitLink(repo, rel, message = 'a link') {
  writeFile(repo, rel, '../../f.md');
  const oid = git(['hash-object', '-w', rel], repo);
  git(['update-index', '--add', '--cacheinfo', `120000,${oid},${rel}`], repo);
  git([...OPTS, 'commit', '-m', message], repo);
}

async function buildWithPlugin(root) {
  await buildSetup(root);
  const f = fixtureOf(root);
  git(['config', 'core.symlinks', 'false'], f.work);
  git(['config', 'core.symlinks', 'false'], f.clone);
  writeFile(f.work, 'p/.cursor-plugin/plugin.json', '{"name":"p"}');
  writeFile(f.work, 'p/rules/a.mdc', 'a\n');
  commitAll(f.work, 'plugin p');
  git(['push', 'origin', 'main'], f.work);
  assert.equal((await sync.syncManaged(f.sargs)).kind, 'updated');
}

// setup() with a plugin p, pushed by the team and synced, copied from a per-process template
async function withPlugin(t) {
  const f = fixtureOf(await copyFixture(t, 'with-plugin', buildWithPlugin));
  const args = { ...f.args, repoUrl: fwd(f.origin) };
  const teamLink = (rel = LINK) => {
    commitLink(f.work, rel, 'team link');
    git(['push', 'origin', 'main'], f.work);
  };
  const snapshot = () => ({
    head: git(['rev-parse', 'HEAD'], f.clone),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD'], f.clone),
    status: git(['status', '--porcelain', '-uall'], f.clone),
    branches: git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], f.origin),
  });
  const repair = () => {
    git(['rm', '-q', '-f', LINK], f.work);
    git([...OPTS, 'commit', '-q', '-m', 'repair'], f.work);
    git(['push', 'origin', 'main'], f.work);
  };
  return { ...f, args, teamLink, repair, snapshot };
}

module.exports = { REFUSED, LINK, commitLink, withPlugin };
