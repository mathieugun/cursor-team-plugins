'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { removeOldTempDirs, tmpDir, rmDir } = require('../test/helpers');

const USAGE = 'usage: node scripts/test.js [<name> | <path to a .test.js file> ...] [--<node test flag>=<value> ...]';

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

// Node's test flags that take a value: given without `=`, their value would be read as a test file (or a test file as
// their value), so they must be written `--flag=value`.
const VALUE_FLAGS = new Set([
  '--test-concurrency',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-timeout',
  '--test-shard',
  '--test-isolation',
  '--test-global-setup',
  '--test-coverage-include',
  '--test-coverage-exclude',
  '--test-coverage-lines',
  '--test-coverage-branches',
  '--test-coverage-functions',
]);

const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();

// `argv`: test files by name (`contribute`) or path (`test/contribute.test.js`), and Node's flags (`--flag=value`),
// which go to `node --test` unchanged and in order. No file: every test file of `testDir`.
function parseArgs(argv, { cwd = process.cwd(), testDir = path.resolve(__dirname, '..', 'test') } = {}) {
  const flags = [];
  const picked = [];
  for (const arg of argv) {
    if (arg.startsWith('-')) {
      if (VALUE_FLAGS.has(arg)) {
        throw new UsageError(`give ${arg} its value as ${arg}=<value>`);
      }
      flags.push(arg);
      continue;
    }
    const asPath = path.resolve(cwd, arg);
    const byName = path.join(testDir, `${arg}.test.js`);
    if (asPath.endsWith('.test.js') && isFile(asPath)) {
      picked.push(asPath);
    } else if (/^[\w.-]+$/.test(arg) && isFile(byName)) {
      picked.push(byName);
    } else {
      throw new UsageError(
        `unknown test file: ${arg} (give a file of test/, by name or path, and Node's flags as --flag=value)`,
      );
    }
  }
  // Default run: largest files first (tie-broken by name), so the heaviest files start right away and Node's
  // round-robin `--test-shard` balances shards without a hand-maintained list.
  const files =
    picked.length > 0
      ? [...new Set(picked)]
      : fs
          .readdirSync(testDir)
          .filter((n) => n.endsWith('.test.js'))
          .map((n) => {
            const full = path.join(testDir, n);
            return { name: n, full, size: fs.statSync(full).size };
          })
          .sort((a, b) => b.size - a.size || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .map((e) => e.full);
  // at least 8 files at once: the tests mostly wait on git processes, so Node's default (one less than the cores, 3 on a
  // 4-vCPU CI runner) leaves time unused (request 45: Windows CI median 82 s at 3, 68 s at 8)
  const ownConcurrency = flags.some((f) => f.startsWith('--test-concurrency='));
  const concurrency = ownConcurrency ? [] : [`--test-concurrency=${Math.max(os.availableParallelism() - 1, 8)}`];
  return { files, nodeArgs: ['--test', ...concurrency, ...flags, ...files] };
}

// The environment of the tests: every GIT_* variable of `base` removed (an outer git, Cursor's terminal (`GIT_ASKPASS`)
// or a hook would otherwise reach the tests: `GIT_DIR`, `GIT_CONFIG_*`, `GIT_SSH_COMMAND`, `GIT_AUTHOR_*`), and the
// global git config replaced by `globalConfig`. The system config stays, as users and CI have it. Git reads
// `$XDG_CONFIG_HOME/git/ignore` and `attributes` (or `~/.config/git/...`) whatever `GIT_CONFIG_GLOBAL` says:
// `xdgConfigHome`, a folder that is never created, keeps them away even from a test that supplies its own global config.
function testEnv(base, globalConfig, xdgConfigHome) {
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    if (!/^GIT_/i.test(name) && !/^XDG_CONFIG_HOME$/i.test(name)) {
      env[name] = value;
    }
  }
  env.GIT_CONFIG_GLOBAL = globalConfig;
  env.XDG_CONFIG_HOME = xdgConfigHome;
  return env;
}

// The test-owned global config also points the ignore and attributes files away (at a file that is never created), in
// case a test sets its own XDG_CONFIG_HOME. No background maintenance: a push or commit starts one that outlives it, and its
// `objects/maintenance.lock` can vanish while copyFixture copies the repository, which fails the copy. No identity, as on CI (the identity tests supply their own empty config).
function gitConfigText(dir) {
  const none = `${dir.split(path.sep).join('/')}/none`;
  return `[core]\n\texcludesFile = "${none}"\n\tattributesFile = "${none}"\n[maintenance]\n\tauto = false\n`;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      console.error(USAGE);
      process.exit(2);
    }
    throw err;
  }

  // leftovers of interrupted runs; an hour old at least, so a suite running at the same time keeps its folders
  const removed = removeOldTempDirs();
  if (removed > 0) {
    console.log(`Removed ${removed} leftover test folder${removed === 1 ? '' : 's'}`);
  }

  // the `team-plugins-` prefix of tmpDir lets removeOldTempDirs clean this folder if the run is interrupted
  const dir = tmpDir();
  let status = 1;
  try {
    const config = path.join(dir, 'gitconfig');
    fs.writeFileSync(config, gitConfigText(dir));
    const env = testEnv(process.env, config, path.join(dir, 'xdg'));
    const version = spawnSync('git', ['--version'], { env, encoding: 'utf8' });
    if (version.error || version.status !== 0) {
      const why = version.error ? version.error.message : String(version.stderr).trim() || `exit code ${version.status}`;
      console.error(`git is required to run the tests: ${why}`);
    } else {
      const result = spawnSync(process.execPath, parsed.nodeArgs, { stdio: 'inherit', env });
      status = result.status === null ? 1 : result.status;
    }
  } finally {
    rmDir(dir);
  }
  process.exit(status);
}

if (require.main === module) {
  main();
}

module.exports = { parseArgs, testEnv, gitConfigText, UsageError };
