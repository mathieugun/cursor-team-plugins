'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeGit, cleanProgress, catFiles } = require('../lib/git');
const fs = require('fs');
const path = require('path');
const { tmpDir, rmDir, git, writeFile } = require('./helpers');

test('run trims stdout unless asked not to', async () => {
  const run = makeGit('git');
  const trimmed = await run(['--version'], process.cwd());
  assert.equal(trimmed.code, 0);
  assert.ok(trimmed.stdout.startsWith('git version'));
  assert.ok(!trimmed.stdout.endsWith('\n'));
  const raw = await run(['--version'], process.cwd(), undefined, { trim: false });
  assert.equal(raw.code, 0);
  assert.ok(raw.stdout.endsWith('\n'));
});

// A fake git: node itself, running a script.
const fake = makeGit(process.execPath);

test('an idle command is stopped', async () => {
  const started = Date.now();
  const r = await fake(['-e', 'setTimeout(() => {}, 30000)'], process.cwd(), 0, { idleMs: 1000 });
  assert.equal(r.timedOut, 'idle');
  assert.equal(r.limitMs, 1000);
  assert.notEqual(r.code, 0);
  assert.ok(r.stderr.endsWith('git stopped: no output for 1 s'), r.stderr);
  assert.ok(Date.now() - started < 10000);
});

test('output keeps an idle limit from firing', async () => {
  const script = "let n = 0; const t = setInterval(() => { process.stderr.write('.'); if (++n === 8) clearInterval(t); }, 200);";
  const r = await fake(['-e', script], process.cwd(), 0, { idleMs: 600 });
  assert.equal(r.code, 0);
  assert.equal(r.timedOut, undefined);
});

test('a command running too long is stopped', async () => {
  const r = await fake(['-e', "setInterval(() => process.stderr.write('.'), 100)"], process.cwd(), 800);
  assert.equal(r.timedOut, 'total');
  assert.ok(r.stderr.endsWith('git stopped: still running after 1 s'), r.stderr);
});

async function stopCommandWithChild(t, stdio) {
  const script =
    "const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], " +
    `{ stdio: ${JSON.stringify(stdio)} }); ` +
    "require('fs').writeSync(1, String(child.pid)); setTimeout(() => {}, 30000);";
  // The PID reports readiness and resets the idle timer. Allow time for both processes to start on CI.
  const result = await fake(['-e', script], process.cwd(), 0, { idleMs: 3000 });
  const pid = Number(result.stdout);
  assert.ok(
    Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff && pid !== process.pid,
    `expected a child PID, got ${JSON.stringify(result.stdout)} (${result.stderr})`,
  );
  t.after(() => {
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
  });
  assert.equal(result.timedOut, 'idle');
  return pid;
}

test('stopping a command kills its child processes too', async (t) => {
  const pid = await stopCommandWithChild(t, 'ignore');
  // the kill is not awaited: give it up to 10 s under a loaded machine
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err.code !== 'ESRCH';
    }
  };
  for (let i = 0; i < 100 && alive(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(alive(), false, `child ${pid} still runs`);
});

test("a child process holding the output open doesn't keep a stopped command waiting", async (t) => {
  // the grandchild shares the stderr pipe (stdio: 'inherit') and outlives git unless the whole tree is killed
  const started = Date.now();
  await stopCommandWithChild(t, 'inherit');
  assert.ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`);
});

test('a git that cannot start reports the error', async (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const r = await makeGit(path.join(dir, 'no-such-git'))(['--version'], process.cwd());
  assert.equal(r.code, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /ENOENT/);
});

test('output over 16 MB stops the command', async () => {
  const script = 'process.stdout.write(Buffer.alloc(17 * 1024 * 1024, 97)); setTimeout(() => {}, 30000);';
  const r = await fake(['-e', script], process.cwd(), 20000);
  assert.notEqual(r.code, 0);
  assert.equal(r.timedOut, undefined);
  assert.ok(r.stderr.endsWith('git output exceeded 16 MB'), r.stderr);
});

test('git runs without prompts', async () => {
  const script = 'console.log(JSON.stringify({ g: process.env.GCM_INTERACTIVE, t: process.env.GIT_TERMINAL_PROMPT }))';
  const r = await fake(['-e', script], process.cwd());
  assert.deepEqual(JSON.parse(r.stdout), { g: 'never', t: '0' });
});

test('stdin is closed', async () => {
  const r = await fake(['-e', "process.stdin.resume(); process.stdin.on('end', () => console.log('eof'));"], process.cwd(), 10000);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'eof');
});

test('cleanProgress keeps the last update of each line', () => {
  assert.equal(
    cleanProgress(
      'Cloning into x...\nremote: Counting objects:  50% (1/2)   \rremote: Counting objects: 100% (2/2), done.   \nReceiving objects: 100%\r\n',
    ),
    'Cloning into x...\nremote: Counting objects: 100% (2/2), done.\nReceiving objects: 100%\n',
  );
});

test('git forces LC_ALL=C and LANG=C regardless of parent locale', async (t) => {
  const prevLcAll = process.env.LC_ALL;
  const prevLang = process.env.LANG;
  t.after(() => {
    if (prevLcAll === undefined) {
      delete process.env.LC_ALL;
    } else {
      process.env.LC_ALL = prevLcAll;
    }
    if (prevLang === undefined) {
      delete process.env.LANG;
    } else {
      process.env.LANG = prevLang;
    }
  });
  process.env.LC_ALL = 'fr_FR.UTF-8';
  process.env.LANG = 'de_DE.UTF-8';
  const script = 'console.log(JSON.stringify({ LC_ALL: process.env.LC_ALL, LANG: process.env.LANG }))';
  const r = await fake(['-e', script], process.cwd());
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), { LC_ALL: 'C', LANG: 'C' });
});

test('P1.5: makeGit strips inherited repo-redirecting env vars while keeping author, config, and explicit per-call env', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const outer = path.join(root, 'outer');
  const inner = path.join(outer, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  git(['init', '-b', 'main'], outer);
  git(['config', 'user.name', 'Test'], outer);
  git(['config', 'user.email', 'test@example.com'], outer);
  writeFile(outer, 'outer.txt', 'outer');
  git(['add', 'outer.txt'], outer);
  git(['commit', '-m', 'outer'], outer);

  git(['init', '-b', 'main'], inner);
  git(['config', 'user.name', 'Test'], inner);
  git(['config', 'user.email', 'test@example.com'], inner);
  writeFile(inner, 'inner.txt', 'inner');
  git(['add', 'inner.txt'], inner);
  git(['commit', '-m', 'inner'], inner);
  writeFile(inner, 'inner.txt', 'inner modified');

  const keys = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_COMMON_DIR',
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_KEY_0',
    'GIT_CONFIG_VALUE_0',
  ];
  const saved = new Map(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  });
  process.env.GIT_DIR = path.join(outer, '.git');
  process.env.GIT_WORK_TREE = outer;
  process.env.GIT_INDEX_FILE = path.join(outer, '.git', 'index');
  process.env.GIT_OBJECT_DIRECTORY = path.join(outer, '.git', 'objects');
  process.env.GIT_COMMON_DIR = path.join(outer, '.git');
  process.env.GIT_AUTHOR_NAME = 'Custom Author';
  process.env.GIT_AUTHOR_EMAIL = 'custom@example.com';
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'teamplugins.probe';
  process.env.GIT_CONFIG_VALUE_0 = 'kept';

  const run = makeGit('git');
  const top = await run(['rev-parse', '--show-toplevel'], inner);
  assert.equal(top.code, 0);
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  assert.equal(norm(fs.realpathSync.native(path.resolve(top.stdout))), norm(fs.realpathSync.native(inner)));

  const status = await run(['status', '--porcelain'], inner);
  assert.equal(status.code, 0);
  assert.equal(status.stdout, 'M inner.txt');

  // Preserved author and GIT_CONFIG_* env vars
  const cfg = await run(['config', '--get', 'teamplugins.probe'], inner);
  assert.equal(cfg.code, 0);
  assert.equal(cfg.stdout, 'kept');

  const ident = await run(['var', 'GIT_AUTHOR_IDENT'], inner);
  assert.equal(ident.code, 0);
  assert.ok(ident.stdout.startsWith('Custom Author <custom@example.com>'));

  // Explicit per-call env override (e.g. GIT_INDEX_FILE) is preserved
  const tmpIdx = path.join(inner, '.git', 'custom-index');
  const script = 'console.log(JSON.stringify({ idx: process.env.GIT_INDEX_FILE, dir: process.env.GIT_DIR }))';
  const envCheck = await fake(['-e', script], inner, 10000, { env: { GIT_INDEX_FILE: tmpIdx } });
  assert.equal(envCheck.code, 0);
  assert.deepEqual(JSON.parse(envCheck.stdout), { idx: tmpIdx });
});

test('catFiles reads multiple blobs (including multi-byte UTF-8) in one batch and omits missing objects', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  git(['init', '-q', '-b', 'main'], root);
  const utf8Text = 'café ☕ — 日本語\nsecond line\n';
  const asciiText = '{"ok":true}';
  writeFile(root, 'a.txt', utf8Text);
  writeFile(root, 'b.json', asciiText);
  git(['add', '-A'], root);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init'], root);
  const oidA = git(['rev-parse', 'HEAD:a.txt'], root);
  const oidB = git(['rev-parse', 'HEAD:b.json'], root);
  const missingOid = '0'.repeat(40);

  const base = makeGit('git');
  let spawns = 0;
  const counted = (...args) => {
    spawns++;
    return base(...args);
  };
  const blobs = await catFiles(counted, root, [oidA, oidB, oidA, missingOid]);
  assert.equal(spawns, 1);
  assert.equal(blobs.get(oidA).toString('utf8'), utf8Text);
  assert.equal(blobs.get(oidB).toString('utf8'), asciiText);
  assert.equal(blobs.has(missingOid), false);

  // empty input spawns no git process
  const empty = await catFiles(counted, root, []);
  assert.equal(empty.size, 0);
  assert.equal(spawns, 1);

  // sizeOf splits batches when over 8 MB
  const splitSize = new Map([[oidA, 5 * 1024 * 1024], [oidB, 5 * 1024 * 1024]]);
  const split = await catFiles(counted, root, [oidA, oidB], splitSize);
  assert.equal(spawns, 3);
  assert.equal(split.get(oidA).toString('utf8'), utf8Text);
  assert.equal(split.get(oidB).toString('utf8'), asciiText);

  // non-zero exit throws
  const failing = () => Promise.resolve({ code: 1, stdout: Buffer.alloc(0), stderr: 'bad object' });
  await assert.rejects(() => catFiles(failing, root, [oidA]), /git cat-file --batch failed: bad object/);
});
