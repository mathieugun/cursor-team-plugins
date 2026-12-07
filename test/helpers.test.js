'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir, removeOldTempDirs, rmDir, writeFile, git, gitAvailable, commitAll, copyFixture } = require('./helpers');

const fwd = (p) => p.replace(/\\/g, '/');

// every file of `root` outside `objects` folders
function filesOutsideObjects(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'objects') {
          walk(full);
        }
      } else if (entry.isFile()) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found;
}

// the build of key 'k1': a bare origin and a work clone with one commit pushed to it
let k1Calls = 0;
let k1Template = '';
function buildK1(root) {
  k1Calls++;
  k1Template = root;
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  fs.mkdirSync(origin);
  git(['init', '--bare', '-b', 'main'], origin);
  fs.mkdirSync(work);
  git(['init', '-b', 'main'], work);
  writeFile(work, 'f.md', 'f\n');
  commitAll(work, 'initial');
  git(['remote', 'add', 'origin', fwd(origin)], work);
  git(['push', '-u', 'origin', 'main'], work);
}

test('build runs once, copies are separate', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const a = await copyFixture(t, 'k1', buildK1);
  const b = await copyFixture(t, 'k1', buildK1);
  assert.equal(k1Calls, 1);
  assert.notEqual(a, b);
  assert.ok(fs.existsSync(a));
  assert.ok(fs.existsSync(b));
  assert.notEqual(a, k1Template);
  assert.notEqual(b, k1Template);
});

test('paths point into the copy', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const root = await copyFixture(t, 'k1', buildK1);
  assert.equal(git(['remote', 'get-url', 'origin'], path.join(root, 'work')), fwd(path.join(root, 'origin.git')));
  const templateName = Buffer.from(path.basename(k1Template));
  for (const file of filesOutsideObjects(root)) {
    assert.ok(!fs.readFileSync(file).includes(templateName), `${file} still holds the template's folder name`);
  }
});

test('the template is untouched', async (t) => {
  if (!gitAvailable()) {
    return t.skip('git is not available');
  }
  const root = await copyFixture(t, 'k1', buildK1);
  const work = path.join(root, 'work');
  writeFile(work, 'g.md', 'g\n');
  commitAll(work, 'second');
  git(['push', 'origin', 'main'], work);
  assert.equal(git(['log', '--format=%s', 'main'], path.join(root, 'origin.git')).split('\n').length, 2);
  assert.equal(git(['log', '--format=%s', 'main'], path.join(k1Template, 'origin.git')).split('\n').length, 1);
});

test('binary-safe, same length', async (t) => {
  let templateName = '';
  const root = await copyFixture(t, 'k4', (templateRoot) => {
    templateName = path.basename(templateRoot);
    fs.writeFileSync(path.join(templateRoot, 'bin'), Buffer.from([0, 255, ...Buffer.from(templateName), 0]));
    writeFile(templateRoot, 'x/objects/kept', templateName);
  });
  const copyName = path.basename(root);
  assert.notEqual(copyName, templateName);
  const bin = fs.readFileSync(path.join(root, 'bin'));
  assert.deepEqual([...bin], [0, 255, ...Buffer.from(copyName), 0]);
  assert.equal(bin.length, 2 + Buffer.byteLength(templateName) + 1);
  assert.equal(fs.readFileSync(path.join(root, 'x', 'objects', 'kept'), 'utf8'), templateName);
});

test('the copy is removed after its test', async (t) => {
  let inner = '';
  await t.test('inner', async (st) => {
    inner = await copyFixture(st, 'k5', (root) => {
      writeFile(root, 'a', 'x');
    });
    assert.ok(fs.existsSync(inner));
  });
  assert.ok(inner);
  assert.equal(fs.existsSync(inner), false);
});

test('a failing build', async (t) => {
  let calls = 0;
  const build = () => {
    calls++;
    throw new Error('boom');
  };
  await assert.rejects(copyFixture(t, 'bad', build), /boom/);
  await assert.rejects(copyFixture(t, 'bad', build), /boom/);
  assert.equal(calls, 1);
});

test('templates are removed at process exit, also after a failure', () => {
  const helpers = JSON.stringify(require.resolve('./helpers'));
  const script = (ending) => `
    const fs = require('fs');
    const path = require('path');
    const { copyFixture } = require(${helpers});
    (async () => {
      const root = await copyFixture({ after() {} }, 'k', (root) => {
        console.log(root);
        fs.writeFileSync(path.join(root, 'a'), 'x');
      });
      console.log(root);
      ${ending}
    })();
  `;
  for (const [ending, status] of [['', 0], ["throw new Error('fail');", 1]]) {
    const r = spawnSync(process.execPath, ['-e', script(ending)], { encoding: 'utf8' });
    const [template, copy] = r.stdout.trim().split(/\r?\n/);
    assert.ok(template && copy, `no roots printed: ${r.stdout} ${r.stderr}`);
    try {
      assert.equal(r.status === 0, status === 0, r.stderr);
      assert.equal(fs.existsSync(template), false, 'the template is still there');
      assert.equal(fs.existsSync(copy), true, 'the copy was removed by the fake t.after');
    } finally {
      rmDir(copy);
      if (fs.existsSync(template)) {
        rmDir(template);
      }
    }
  }
});

test('removeOldTempDirs removes only the old folders tmpDir made', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const hoursAgo = (n) => new Date(Date.now() - n * 60 * 60 * 1000);
  const make = (name, age, file = false) => {
    const full = path.join(dir, name);
    if (file) {
      fs.writeFileSync(full, 'x');
    } else {
      writeFile(full, 'a', 'x');
      fs.chmodSync(path.join(full, 'a'), 0o444); // read-only, as git's objects
    }
    fs.utimesSync(full, age, age);
  };
  make('team-plugins-Old1aZ', hoursAgo(2));
  make('team-plugins-New1aZ', hoursAgo(0.5));
  make('team-plugins-short', hoursAgo(2));
  make('other-Old1aZ', hoursAgo(2));
  make('team-plugins-File1Z', hoursAgo(2), true);
  assert.equal(removeOldTempDirs({ dir }), 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'other-Old1aZ',
    'team-plugins-File1Z',
    'team-plugins-New1aZ',
    'team-plugins-short',
  ]);
  // a shorter age limit takes the newer one too; a missing folder removes nothing
  assert.equal(removeOldTempDirs({ dir, maxAgeMs: 10 * 60 * 1000 }), 1);
  assert.ok(!fs.existsSync(path.join(dir, 'team-plugins-New1aZ')));
  assert.equal(removeOldTempDirs({ dir: path.join(dir, 'missing') }), 0);
});
