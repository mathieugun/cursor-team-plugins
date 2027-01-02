'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classify,
  shortCause,
  remoteHost,
  describeRemote,
  remoteResult,
  projectBranchResult,
  openCodeResult,
  withoutCredentials,
  hasCredentials,
  redactUrls,
  redactingUi,
} = require('../lib/remoteErrors');

const CHANGED_KEY = [
  '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
  '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @',
  '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
  'IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!',
  'Host key for github.com has changed and you have requested strict checking.',
  'Host key verification failed.',
  'fatal: Could not read from remote repository.',
].join('\n');

const GITLAB_REJECTED = [
  'remote: GitLab: You are not allowed to push code to protected branches on this project.',
  'To host:o/r.git',
  ' ! [remote rejected] main -> main (pre-receive hook declined)',
  "error: failed to push some refs to 'host:o/r.git'",
].join('\n');

const DENIED_403 = [
  'remote: Permission to o/r.git denied to someone.',
  "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403",
].join('\n');

const SAMPLES = [
  [
    'Host key verification failed.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.',
    'hostKeyUnknown',
  ],
  [CHANGED_KEY, 'hostKeyChanged'],
  ['git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'sshAuth'],
  ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'credentials'],
  [
    "fatal: Cannot prompt because user interactivity has been disabled.\nfatal: could not read Username for 'https://github.com/o/r': terminal prompts disabled",
    'credentials',
  ],
  [
    "remote: Invalid username or token. Password authentication is not supported for Git operations.\nfatal: Authentication failed for 'https://github.com/o/r.git/'",
    'authFailed',
  ],
  [
    "fatal: unable to access 'http://127.0.0.1:1/x.git/': Failed to connect to 127.0.0.1 port 1 after 2050 ms: Could not connect to server",
    'unreachable',
  ],
  ['ssh: connect to host 127.0.0.1 port 1: Connection refused\nfatal: Could not read from remote repository.', 'unreachable'],
  [
    'ssh: Could not resolve hostname nonexistent.invalid: Name or service not known\nfatal: Could not read from remote repository.',
    'unreachable',
  ],
  ["fatal: unable to access 'https://nonexistent.invalid/x.git/': Could not resolve host: nonexistent.invalid", 'unreachable'],
  ["fatal: 'C:/x/missing.git' does not appear to be a git repository\nfatal: Could not read from remote repository.", 'notFound'],
  ["fatal: repository '/tmp/missing.git' does not exist", 'notFound'],
  ["remote: Repository not found.\nfatal: repository 'https://github.com/o/r.git/' not found", 'notFound'],
  ['ERROR: Repository not found.\nfatal: Could not read from remote repository.', 'notFound'],
  ["Cloning into 'x'...\nfatal: Remote branch nope not found in upstream origin", 'branchNotFound'],
  ["fatal: couldn't find remote ref refs/heads/nope", 'branchNotFound'],
  [GITLAB_REJECTED, 'pushRejected'],
  [
    'remote: error: GH006: Protected branch update failed for refs/heads/main.\n ! [remote rejected] main -> main (protected branch hook declined)',
    'pushRejected',
  ],
  [' ! [rejected]        HEAD -> main (fetch first)\nerror: failed to push some refs to', 'notFastForward'],
  [DENIED_403, 'denied'],
  ['fatal: something else entirely', null],
];

test('classify', () => {
  for (const [stderr, reason] of SAMPLES) {
    assert.equal(classify({ stderr }), reason, stderr);
  }
  assert.equal(classify({ stderr: '', timedOut: 'idle', limitMs: 120000 }), 'timeout');
});

test('remoteHost', () => {
  const cases = [
    ['https://github.com/o/r.git', 'github.com'],
    ['https://user@git.example.com:8443/r.git', 'git.example.com'],
    ['ssh://git@host.example:2222/r.git', 'host.example'],
    ['git@github.com:o/r.git', 'github.com'],
    ['host.example:repo.git', 'host.example'],
    ['C:/repos/team.git', ''],
    ['C:\\repos\\team.git', ''],
    ['/srv/team.git', ''],
    ['file:///C:/r.git', ''],
    ['ssh://[::1]:22/r.git', '[::1]'],
    // a raw `@` in the password: the user info ends at the last one
    ['https://user:part@secret@host.test/team.git', 'host.test'],
    // a no-break space or an angle bracket in the password never ends the user info
    ['https://sec ret@host.test/team.git', 'host.test'],
    ['https://user:sec<ret@host.test/team.git', 'host.test'],
    // no path: the query is not part of the host
    ['https://host.test?access_token=secret@tag', 'host.test'],
    // git's transport prefix, extra slashes
    ['https::https://user:secret@host.test/x', 'host.test'],
    ['https:///user:secret@host.test/team.git', 'host.test'],
  ];
  for (const [url, host] of cases) {
    assert.equal(remoteHost(url), host, url);
  }
});

test('remoteResult', () => {
  const offline = remoteResult(
    { code: 128, stderr: "fatal: unable to access 'https://h.example/x.git/': Could not resolve host: h.example" },
    { url: 'https://h.example/x.git', op: 'read' },
    'fb',
  );
  assert.equal(offline.kind, 'offline');
  assert.equal(offline.reason, 'unreachable');
  assert.ok(offline.message.includes('h.example'), offline.message);
  assert.ok(offline.message.includes('Could not resolve host: h.example'), offline.message);
  assert.deepEqual(offline.actions, ['retry']);

  const rejected = remoteResult({ code: 1, stderr: GITLAB_REJECTED }, { url: 'git@h:o/r.git', branch: 'main', op: 'push' }, 'fb');
  assert.equal(rejected.kind, 'error');
  const gitlabLine = 'GitLab: You are not allowed to push code to protected branches on this project.';
  assert.ok(rejected.message.includes('main'), rejected.message);
  assert.ok(rejected.message.includes(gitlabLine), rejected.message);
  assert.deepEqual(rejected.actions, ['pullRequest', 'showLog']);

  const refusedBranch = remoteResult(
    { code: 1, stderr: GITLAB_REJECTED },
    { url: 'git@h:o/r.git', branch: 'team-plugins/x', op: 'branch' },
    'fb',
  );
  assert.ok(refusedBranch.message.includes('team-plugins/x'), refusedBranch.message);
  assert.ok(refusedBranch.message.includes(gitlabLine), refusedBranch.message);
  assert.deepEqual(refusedBranch.actions, ['pushToBranch', 'showLog']);

  const ctx = { url: 'https://github.com/o/r.git', branch: 'main' };
  assert.deepEqual(remoteResult({ stderr: DENIED_403 }, { ...ctx, op: 'push' }, 'fb').actions, ['pullRequest', 'showLog']);
  const deniedBranch = remoteResult({ stderr: DENIED_403 }, { ...ctx, op: 'branch' }, 'fb');
  assert.deepEqual(deniedBranch.actions, ['showLog']);
  assert.ok(deniedBranch.message.includes('https://github.com/o/r.git'), deniedBranch.message);
  assert.deepEqual(remoteResult({ stderr: DENIED_403 }, { ...ctx, op: 'read' }, 'fb').actions, ['repositories', 'showLog']);

  const stalled = remoteResult(
    { stderr: 'git stopped: no output for 120 s', timedOut: 'idle', limitMs: 120000 },
    { url: 'git@h.example:o/r.git', op: 'read' },
    'fb',
  );
  assert.ok(stalled.message.includes('h.example'), stalled.message);
  assert.ok(stalled.message.includes('120 s'), stalled.message);
  assert.deepEqual(stalled.actions, ['terminal', 'retry']);

  assert.deepEqual(remoteResult({ stderr: 'fatal: something else entirely' }, { url: 'x' }, 'fb'), {
    kind: 'error',
    message: 'fb',
  });
});

// GitHub's refusal of a push to a branch under a ruleset, as git prints it with --progress: progress lines come first.
test('a push refused by a GitHub ruleset quotes the server, not the progress', () => {
  const stderr = [
    'Enumerating objects: 9, done.',
    'Counting objects: 100% (9/9), done.',
    'Writing objects: 100% (5/5), 412 bytes | 412.00 KiB/s, done.',
    'Total 5 (delta 3), reused 0 (delta 0), pack-reused 0',
    'remote: Resolving deltas: 100% (3/3), completed with 3 local objects.',
    'remote: error: GH013: Repository rule violations found for refs/heads/main.',
    'remote: Review all repository rules at https://github.com/o/r/rules?ref=refs%2Fheads%2Fmain',
    'remote: - Changes must be made through a pull request.',
    'To https://github.com/o/r.git',
    ' ! [remote rejected] HEAD -> main (push declined due to repository rule violations)',
    "error: failed to push some refs to 'https://github.com/o/r.git'",
  ].join('\n');
  const r = remoteResult({ code: 1, stderr }, { url: 'https://github.com/o/r.git', branch: 'main', op: 'push' }, 'fb');
  assert.equal(r.reason, 'pushRejected');
  assert.ok(r.message.includes('(error: GH013: Repository rule violations found for refs/heads/main.)'), r.message);
  assert.ok(!r.message.includes('Enumerating objects'), r.message);
  assert.ok(!r.message.includes('Resolving deltas'), r.message);
  assert.deepEqual(r.actions, ['pullRequest', 'showLog']);
});

test('describeRemote with op merge says that nothing was merged in the clone', () => {
  const opts = { url: 'https://h/o/r.git', branch: 'stable', op: 'merge' };
  const rejected = describeRemote('pushRejected', { ...opts, detail: 'error: stable is protected' });
  const nothingMerged = /nothing was merged in your clone/i;
  assert.ok(rejected.message.includes('stable'), rejected.message);
  assert.ok(rejected.message.includes('(error: stable is protected)'), rejected.message);
  assert.match(rejected.message, nothingMerged);
  assert.deepEqual(rejected.actions, ['showLog']);
  const raced = describeRemote('notFastForward', opts);
  assert.ok(raced.message.includes('stable'), raced.message);
  assert.match(raced.message, nothingMerged);
  assert.deepEqual(raced.actions, ['retry']);
  const denied = describeRemote('denied', opts);
  assert.ok(denied.message.includes('https://h/o/r.git'), denied.message);
  assert.match(denied.message, nothingMerged);
  assert.deepEqual(denied.actions, ['showLog']);
});

test('the messages that point at a setting name teamPlugins.repositories', () => {
  const denied = describeRemote('denied', { url: 'https://h/o/r.git', op: 'read' });
  assert.ok(denied.message.includes('https://h/o/r.git'), denied.message);
  assert.ok(denied.message.includes('teamPlugins.repositories'), denied.message);
  assert.deepEqual(denied.actions, ['repositories', 'showLog']);
  const branch = describeRemote('branchNotFound', { url: 'https://h/o/r.git', branch: 'nope' });
  assert.ok(branch.message.includes('nope'), branch.message);
  assert.ok(branch.message.includes('https://h/o/r.git'), branch.message);
  assert.ok(branch.message.includes('teamPlugins.repositories'), branch.message);
  assert.deepEqual(branch.actions, ['switchToDefault', 'repositories']);
  const noBranch = describeRemote('branchNotFound', { url: 'https://h/o/r.git' });
  assert.deepEqual(noBranch.actions, ['repositories']);
  const pinned = describeRemote('branchNotFound', { url: 'https://h/o/r.git', branch: 'nope', inProject: true });
  assert.ok(pinned.message.includes('.vscode/settings.json (teamPlugins.projectRepositories)'), pinned.message);
  assert.ok(!pinned.message.includes('teamPlugins.repositories'), pinned.message);
  assert.deepEqual(pinned.actions, ['switchToDefault']);
  const missing = describeRemote('notFound', { url: 'https://h/o/r.git' });
  assert.ok(missing.message.includes('https://h/o/r.git'), missing.message);
  assert.ok(missing.message.includes('teamPlugins.repositories'), missing.message);
  assert.deepEqual(missing.actions, ['repositories', 'showLog']);
});

test('redactUrls removes the credentials of URLs', () => {
  const cases = [
    ['git clone -- https://user:secret@host/o/r.git dir', 'git clone -- https://host/o/r.git dir'],
    ['HTTP://tok@host/p', 'HTTP://host/p'],
    ["fatal: unable to access 'https://u:p@h/x/': boom", "fatal: unable to access 'https://h/x/': boom"],
    ['https://u:p@ss@h/x', 'https://h/x'],
    ['a https://u:s@h1/x b http://t@h2:8080/y', 'a https://h1/x b http://h2:8080/y'],
    ['ssh://git:pw@h/x', 'ssh://git@h/x'],
    ['git+ssh://u:pw@h/x', 'git+ssh://u@h/x'],
    // curl accepts quotes, angle brackets and a no-break space in a password
    ["git clone -- https://user:sec'ret@host.test/team.git", 'git clone -- https://host.test/team.git'],
    ['https://u:a"b<c>@h/x', 'https://h/x'],
    ['https://user:sec ret@host.test/team.git', 'https://host.test/team.git'],
    // no path
    ['https://user:secret@host.test', 'https://host.test'],
    ["cannot reach 'https://user:secret@host.test': boom", "cannot reach 'https://host.test': boom"],
    // a URL starts anywhere, after punctuation too
    ['remote: ...https://user:secret@host.test/team.git', 'remote: ...https://host.test/team.git'],
    ['remote: see/https://user:secret@host.test/team.git', 'remote: see/https://host.test/team.git'],
    // free text: more than the user info may go, never less
    ['docs=https://docs.test,email=alice@example.test', 'docs=https://example.test'],
    // a password pasted with a space (git refuses the URL, but logs it first)
    ['git clone -- https://user:sec ret@host.test/team.git dir', 'git clone -- https://host.test/team.git dir'],
    // extra slashes, git's transport prefix
    ['https:///user:secret@host.test/team.git', 'https:///host.test/team.git'],
    ['git clone -- https::https://user:secret@host.test x', 'git clone -- https::https://host.test x'],
    ['git clone -- https::https:/user:secret@host.test x', 'git clone -- https::https:/host.test x'],
    ['line one https://host.test\nmail a@b.c', 'line one https://host.test\nmail a@b.c'],
  ];
  for (const [text, expected] of cases) {
    assert.equal(redactUrls(text), expected);
  }
  for (const same of [
    'ssh://git@h/x',
    'git@host:org/p.git',
    'C:\\repos\\x.git',
    'file:///srv/x.git',
    'https://host/x',
    'mail me at a@b.c',
    // a drive letter is no scheme
    'C://team@work/plugins.git',
  ]) {
    assert.equal(redactUrls(same), same);
  }
  assert.equal(redactUrls(undefined), '');
  assert.equal(redactUrls(null), '');
});

test('withoutCredentials removes the user info of one URL and touches nothing else', () => {
  const cases = [
    ['https://user:secret@host.test/team.git', 'https://host.test/team.git'],
    ['HTTP://tok@host/p', 'HTTP://host/p'],
    ['https://user:secret@host.test', 'https://host.test'],
    ['https://u:p@ss@h/x', 'https://h/x'],
    ['https://user:sec<ret>@host.test/x', 'https://host.test/x'],
    ['https://user:sec ret@host.test/x', 'https://host.test/x'],
    ['ssh://git:pw@h/x', 'ssh://git@h/x'],
    // git's transport prefix, extra slashes
    ['https::https://user:secret@host.test', 'https::https://host.test'],
    ['https:///user:secret@host.test/team.git', 'https:///host.test/team.git'],
    ['ext::ssh://git:pw@h/x', 'ext::ssh://git@h/x'],
    ['https::https:/user:secret@host.test/team.git', 'https::https:/host.test/team.git'],
  ];
  for (const [url, expected] of cases) {
    assert.equal(withoutCredentials(url), expected);
  }
  for (const same of [
    'ssh://git@host/org/p.git',
    'git@host:org/p.git',
    'C://team@work/plugins.git',
    'D:\\src\\a',
    // a URL in the path or the query is not the URL's user info
    'https://host.test/repo/https://build@mirror.test.git',
    'https://host.test/team.git?redirect=https://build@mirror.test/path',
    // a file URL has no credentials: this is the path /alice@work/team.git
    'file:///alice@work/team.git',
  ]) {
    assert.equal(withoutCredentials(same), same);
  }
  assert.equal(withoutCredentials(undefined), '');
});

test('redactingUi redacts the text and the detail of notifications, nothing else', () => {
  const calls = [];
  const record = (kind) => (...a) => {
    calls.push([kind, ...a]);
    return 'answer';
  };
  const base = {
    showInformationMessage: record('info'),
    showWarningMessage: record('warning'),
    showErrorMessage: record('error'),
    showInputBox: record('input'),
  };
  const ui = redactingUi(base);
  const url = 'https://user:secret@host.test/team.git';
  assert.equal(ui.showErrorMessage(`cannot reach ${url}`, 'Sync now'), 'answer');
  ui.showWarningMessage('problems', { modal: true, detail: `x: ${url}` }, 'Push anyway');
  ui.showInformationMessage(url);
  ui.showInputBox({ value: url });
  assert.deepEqual(calls, [
    ['error', 'cannot reach https://host.test/team.git', 'Sync now'],
    ['warning', 'problems', { modal: true, detail: 'x: https://host.test/team.git' }, 'Push anyway'],
    ['info', 'https://host.test/team.git'],
    ['input', { value: url }],
  ]);
});

test('projectBranchResult names the project settings for a branch not found, and only then', () => {
  const checked = {
    kind: 'error',
    reason: 'branchNotFound',
    defaultBranch: 'main',
    message: 'branch gone not found on https://h/o/r.git: ... check its branch in teamPlugins.repositories.',
    actions: ['switchToDefault', 'repositories'],
  };
  const pinned = projectBranchResult(checked, { url: 'https://tok:secret@h/o/r.git', branch: 'gone' });
  assert.equal(pinned.kind, 'error');
  assert.equal(pinned.defaultBranch, 'main');
  assert.deepEqual(pinned.actions, ['switchToDefault']);
  assert.match(pinned.message, /^branch gone not found on https:\/\/h\/o\/r\.git: .*\(teamPlugins\.projectRepositories\)\.$/);
  assert.doesNotMatch(pinned.message, /secret/);
  const offline = { kind: 'offline', reason: 'unreachable', message: 'm', actions: ['retry'] };
  assert.equal(projectBranchResult(offline, { url: 'u', branch: 'b' }), offline);
  assert.equal(projectBranchResult(undefined, { url: 'u', branch: 'b' }), undefined);
});

test('openCodeResult names team-plugins.json where Cursor names its setting, and changes nothing else', () => {
  const url = 'https://h/o/r.git';
  for (const [stderr, message] of [
    ['remote: Permission to o/r denied', `you have no access to ${url} (Permission to o/r denied). Ask for access, or check its URL in team-plugins.json.`],
    ['fatal: Remote branch nope not found in upstream origin', `branch nope not found on ${url}: deleted after a merge, or misspelt. Correct or remove its "branch" in team-plugins.json, then Sync now.`],
    ['fatal: Repository not found', `repository ${url} not found, or you have no access to it. Check its URL in team-plugins.json.`],
  ]) {
    const result = remoteResult({ code: 128, stderr }, { url, branch: 'nope', op: 'read' }, 'failed');
    assert.match(result.message, /teamPlugins\.repositories/);
    assert.deepEqual(openCodeResult(result), { ...result, message });
  }
  const offline = { kind: 'offline', reason: 'unreachable', message: 'm' };
  assert.equal(openCodeResult(offline), offline);
  assert.equal(openCodeResult(null), null);
});

test('hasCredentials: a password, a user name of an HTTP URL, but not the user name of SSH nor an @ elsewhere', () => {
  for (const url of [
    'https://u:pw@h/r.git', 'https://token@h/r.git', 'HTTP://u:p@h/r', 'https::https://u:p@h/r', 'https:///u:p@h/r',
    'https://u:p@w@h/r', 'https://u:p w@h/r', 'https://u:p/w@h/r', 'https://u:p#w@h/r', 'https://u:p?w@h/r', 'http://u:p/w@h/r', 'ssh://git:pw@h/r',
  ]) {
    assert.equal(hasCredentials(url), true, url);
  }
  for (const url of [
    'https://h/r.git', 'https://h:8443/r.git', 'https://h:/r', 'https://[::1]:80/r', 'https://h/@scope/r', 'https://h/r?u=https://b@m/p',
    'git@h:o/r.git', 'ssh://git@h/r', 'ssh://git@h:22/r', 'ssh://git@h:org/r', 'file:///alice@work/x', '/srv/a@b/team.git', 'C:/a@b/x', 'C://dir@x/y', '', null, undefined,
  ]) {
    assert.equal(hasCredentials(url), false, url);
  }
});

test('shortCause has a few words for what a sync answered, whatever its message', () => {
  const cause = (stderr) => shortCause(remoteResult({ stderr }, { url: 'https://github.com/acme/team.git' }, 'boom'));
  assert.equal(cause('fatal: Authentication failed for https://github.com/acme/team.git'), 'sign-in needed');
  assert.equal(cause('fatal: could not read Username for https://github.com: terminal prompts disabled'), 'sign-in needed');
  assert.equal(cause(CHANGED_KEY), 'SSH host key');
  assert.equal(cause('remote: Repository not found.'), 'not found');
  assert.equal(cause('fatal: something nobody has seen'), 'sync failed');
  assert.equal(shortCause({ kind: 'conflict' }), 'sync conflict');
  assert.equal(shortCause({ kind: 'error', reason: 'localChanges', message: 'long' }), 'sync failed');
  assert.equal(shortCause(null), 'sync failed');
});
