'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkGit, gitCheckMessage, DOWNLOAD_URL } = require('../lib/gitCheck');

// A fake `run`: canned results by command line, recording the calls.
const fake = (answers) => {
  const calls = [];
  return {
    calls,
    run: async (args) => {
      calls.push(args.join(' '));
      return answers[args.join(' ')] || { code: 1, stdout: '', stderr: '' };
    },
  };
};

const version = (text) => ({ '--version': { code: 0, stdout: text, stderr: '' } });

test('checkGit: git is missing', async () => {
  const f = fake({ '--version': { code: 1, stdout: '', stderr: 'spawn nogit ENOENT' } });
  assert.deepEqual(await checkGit({ run: f.run, cwd: 'x' }), {
    status: 'missing',
    version: '',
    name: '',
    email: '',
    error: 'spawn nogit ENOENT',
  });
  assert.deepEqual(f.calls, ['--version']);
});

test('checkGit: git fails to run', async () => {
  const a = await checkGit({
    run: fake({ '--version': { code: 128, stdout: '', stderr: 'fatal: bad config line 1' } }).run,
    cwd: 'x',
  });
  assert.equal(a.status, 'error');
  assert.equal(a.error, 'fatal: bad config line 1');
  const b = await checkGit({ run: fake({ '--version': { code: 1, stdout: '', stderr: '' } }).run, cwd: 'x' });
  assert.equal(b.status, 'error');
  assert.equal(b.error, 'exit code 1');
});

test('checkGit: unexpected output of --version', async () => {
  const r = await checkGit({ run: fake(version('hello')).run, cwd: 'x' });
  assert.equal(r.status, 'error');
  assert.equal(r.error, 'unexpected output of git --version: hello');
});

test('checkGit: a recent git with a name and an email', async () => {
  const f = fake({
    ...version('git version 2.47.0.windows.1'),
    'config --get user.name': { code: 0, stdout: 'Ann', stderr: '' },
    'config --get user.email': { code: 0, stdout: 'ann@example.com', stderr: '' },
  });
  assert.deepEqual(await checkGit({ run: f.run, cwd: 'x' }), {
    status: 'ok',
    version: '2.47.0',
    name: 'Ann',
    email: 'ann@example.com',
    error: '',
  });
});

test('checkGit: the minimum version is 2.38', async () => {
  const of = async (text) => checkGit({ run: fake(version(text)).run, cwd: 'x' });
  assert.equal((await of('git version 2.38.0')).status, 'ok');
  const old = await of('git version 2.37.9');
  assert.equal(old.status, 'old');
  assert.equal(old.version, '2.37.9');
  assert.equal((await of('git version 1.9.5')).status, 'old');
  assert.equal((await of('git version 3.0.0')).status, 'ok');
});

test('checkGit: no name and no email configured', async () => {
  const r = await checkGit({ run: fake(version('git version 2.47.0')).run, cwd: 'x' });
  assert.equal(r.status, 'ok');
  assert.equal(r.name, '');
  assert.equal(r.email, '');
});

test('gitCheckMessage: git is missing', () => {
  const missing = { status: 'missing', version: '', name: '', email: '', error: 'spawn git ENOENT' };
  const r = gitCheckMessage(missing);
  assert.equal(r.level, 'error');
  assert.deepEqual(r.actions, ['downloadGit']);
  assert.ok(r.message.includes('git is not on PATH'), r.message);
  assert.ok(r.message.includes('2.38'), r.message);
  const named = gitCheckMessage(missing, { gitPath: 'C:\\tools\\git.exe', machine: 'devbox' }).message;
  assert.ok(named.includes('devbox'), named);
  assert.ok(named.includes('git.path is C:\\tools\\git.exe'), named);
});

test('gitCheckMessage: git fails to run', () => {
  const r = gitCheckMessage({ status: 'error', version: '', name: '', email: '', error: 'fatal: x' });
  assert.equal(r.level, 'error');
  assert.deepEqual(r.actions, []);
  assert.ok(r.message.includes('fatal: x'), r.message);
});

test('gitCheckMessage: git is too old', () => {
  const r = gitCheckMessage({ status: 'old', version: '2.30.1', name: 'Ann', email: 'a@b.c', error: '' });
  assert.equal(r.level, 'warning');
  assert.deepEqual(r.actions, ['downloadGit']);
  assert.ok(r.message.includes('2.30.1'), r.message);
  assert.ok(r.message.includes('2.38'), r.message);
});

test('gitCheckMessage: git is ready', () => {
  const ready = { status: 'ok', version: '2.47.0', name: 'Ann', email: 'ann@example.com', error: '' };
  const r = gitCheckMessage(ready, { machine: 'devbox' });
  assert.equal(r.level, 'info');
  assert.deepEqual(r.actions, []);
  assert.ok(r.message.includes('2.47.0'), r.message);
  assert.ok(r.message.includes('devbox'), r.message);
  assert.ok(!r.message.includes('git config'), r.message);
  const noEmail = gitCheckMessage({ ...ready, email: '' }).message;
  assert.ok(noEmail.includes('git config --global user.name "Your Name"'), noEmail);
  assert.ok(noEmail.includes('git config --global user.email "you@example.com"'), noEmail);
});

test('the download page', () => {
  assert.equal(DOWNLOAD_URL, 'https://git-scm.com/downloads');
});
