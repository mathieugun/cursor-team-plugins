'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseArgs, testEnv, gitConfigText, UsageError } = require('../scripts/test');
const { tmpDir, rmDir, writeFile, git, commitAll } = require('./helpers');

const REPO = path.resolve(__dirname, '..');
const OPTS = { cwd: REPO, testDir: path.join(REPO, 'test') };
const testFile = (name) => path.join(REPO, 'test', `${name}.test.js`);

test('the runner runs every test file by default, largest first', () => {
  const { files, nodeArgs } = parseArgs([], OPTS);
  const all = fs
    .readdirSync(OPTS.testDir)
    .filter((n) => n.endsWith('.test.js'))
    .map((n) => {
      const full = path.join(OPTS.testDir, n);
      return { name: n, full, size: fs.statSync(full).size };
    })
    .sort((a, b) => b.size - a.size || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((e) => e.full);
  assert.deepEqual(files, all);
  assert.equal(nodeArgs[0], '--test');
  assert.ok(nodeArgs[1].startsWith('--test-concurrency='), nodeArgs[1]);
  assert.deepEqual(nodeArgs.slice(2), all);
});

test('the runner takes a test name and keeps Node flags in place', () => {
  const { files, nodeArgs } = parseArgs(['contribute', '--test-name-pattern=pushes'], OPTS);
  assert.deepEqual(files, [testFile('contribute')]);
  assert.equal(nodeArgs.length, 4);
  assert.equal(nodeArgs[0], '--test');
  assert.ok(nodeArgs[1].startsWith('--test-concurrency='), nodeArgs[1]);
  assert.deepEqual(nodeArgs.slice(2), ['--test-name-pattern=pushes', testFile('contribute')]);
});

test('the runner takes a path, and a file given twice runs once', () => {
  const { files } = parseArgs(['test/sync.test.js', 'sync'], OPTS);
  assert.deepEqual(files, [testFile('sync')]);
});

test('the runner leaves out its own concurrency when one is given', () => {
  const { nodeArgs } = parseArgs(['--test-concurrency=2'], OPTS);
  assert.equal(nodeArgs.filter((a) => a.startsWith('--test-concurrency')).length, 1);
  assert.ok(nodeArgs.includes('--test-concurrency=2'));
});

test('the runner refuses a flag that needs a value but has no =', () => {
  // `contribute` is a test name: without the check it would become the pattern's value or a file
  for (const flag of ['--test-name-pattern', '--test-concurrency']) {
    assert.throws(
      () => parseArgs([flag, 'contribute'], OPTS),
      (err) => err instanceof UsageError && err.message === `give ${flag} its value as ${flag}=<value>`,
    );
  }
  assert.ok(parseArgs(['--test-only', 'contribute'], OPTS).nodeArgs.includes('--test-only'));
});

test('the runner refuses a word that is no test file', () => {
  assert.throws(
    () => parseArgs(['--test-reporter=dot', 'dot'], OPTS),
    (err) => {
      assert.ok(err instanceof UsageError);
      assert.ok(err.message.startsWith('unknown test file: dot'), err.message);
      assert.ok(err.message.includes('--flag=value'), err.message);
      return true;
    },
  );
});

test('the test environment drops every GIT_ variable and sets the global config', () => {
  const base = {
    PATH: 'p',
    HOME: 'h',
    GIT_DIR: 'x',
    git_ssh_command: 'y',
    GIT_CONFIG_COUNT: '1',
    GIT_ASKPASS: 'a',
    xdg_config_home: '/mine',
  };
  assert.deepEqual(testEnv(base, '/g/gitconfig', '/g/xdg'), {
    PATH: 'p',
    HOME: 'h',
    GIT_CONFIG_GLOBAL: '/g/gitconfig',
    XDG_CONFIG_HOME: '/g/xdg',
  });
});

test('the test git config points the ignore and attributes files at a missing file and turns maintenance off', () => {
  const dir = path.join(path.parse(REPO).root, 'a b');
  const fwd = dir.split(path.sep).join('/');
  assert.equal(
    gitConfigText(dir),
    `[core]\n\texcludesFile = "${fwd}/none"\n\tattributesFile = "${fwd}/none"\n[maintenance]\n\tauto = false\n`,
  );
});

test('the runner exits with a message when git is missing', () => {
  const empty = tmpDir();
  try {
    const env = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (!/^path$/i.test(name)) {
        env[name] = value;
      }
    }
    env.PATH = empty;
    const r = spawnSync(process.execPath, ['scripts/test.js', 'helpers'], { cwd: REPO, env, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes('git is required to run the tests'), r.stderr);
    assert.ok(!r.stdout.includes('tests '), r.stdout);
  } finally {
    rmDir(empty);
  }
});

test('a push starts no background maintenance, which could change a fixture while it is copied', (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '--bare', 'team.git'], root);
  git(['init', '-q', '-b', 'main', 'work'], root);
  const work = path.join(root, 'work');
  writeFile(work, 'a.md', 'a\n');
  commitAll(work, 'a');
  const trace = path.join(root, 'trace');
  const r = spawnSync('git', ['push', '-q', '../team.git', 'main'], {
    cwd: work, encoding: 'utf8', env: { ...process.env, GIT_TRACE: trace },
  });
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(trace, 'utf8');
  assert.match(text, /receive-pack/);
  assert.doesNotMatch(text, /maintenance run/);
});

test('the suite runs isolated from the git setup of the machine', () => {
  const config = process.env.GIT_CONFIG_GLOBAL;
  assert.ok(config && fs.existsSync(config), `GIT_CONFIG_GLOBAL: ${config}`);
  assert.ok(fs.readFileSync(config, 'utf8').includes('excludesFile'));
  const inherited = Object.keys(process.env).filter((n) => /^GIT_/i.test(n) && n.toUpperCase() !== 'GIT_CONFIG_GLOBAL');
  assert.deepEqual(inherited, []);
  assert.ok(!fs.existsSync(process.env.XDG_CONFIG_HOME), `XDG_CONFIG_HOME: ${process.env.XDG_CONFIG_HOME}`);
});
