'use strict';

// Copy invite link and URI handler over local HTTP git-http-backend:
// already configured (reveal + no Open view button), modal cancel, modal confirm (unticked + reveal), invalid & local-path links.

const http = require('http');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { buildInviteLink } = require('../../lib/invite');

function startOpenGitServer(root) {
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    const env = {
      ...process.env,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: decodeURIComponent(parsed.pathname),
      QUERY_STRING: parsed.search.replace(/^\?/, ''),
      REQUEST_METHOD: req.method,
      CONTENT_TYPE: req.headers['content-type'] || '',
      REMOTE_ADDR: '127.0.0.1',
    };
    if (req.headers['content-encoding']) {
      env.HTTP_CONTENT_ENCODING = req.headers['content-encoding'];
    }
    if (req.headers['git-protocol']) {
      env.GIT_PROTOCOL = req.headers['git-protocol'];
    }
    const cgi = spawn('git', ['http-backend'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    cgi.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
    cgi.stderr.resume();
    cgi.stdin.on('error', () => {});
    req.pipe(cgi.stdin);

    let head = Buffer.alloc(0);
    let headDone = false;
    cgi.stdout.on('data', (chunk) => {
      if (headDone) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) {
        return;
      }
      headDone = true;
      let status = 200;
      const headers = {};
      for (const line of head.slice(0, end).toString('utf8').split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) {
          continue;
        }
        const key = line.slice(0, i).trim();
        const val = line.slice(i + 1).trim();
        if (key.toLowerCase() === 'status') {
          status = Number.parseInt(val, 10) || 200;
        } else {
          headers[key] = val;
        }
      }
      res.writeHead(status, headers);
      const rest = head.slice(end + 4);
      if (rest.length) {
        res.write(rest);
      }
    });
    cgi.stdout.on('end', () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: (name) => `http://127.0.0.1:${port}/${name}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

module.exports = {
  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    execFileSync('git', ['--git-dir', bare, 'branch', 'stable', 'main']);
    ctx.makeTestRepo(path.join(ctx.repos, 'team-two.git'), { name: 'team-two' });
    return {
      settings: {},
      data: { reposRoot: ctx.repos },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const server = await startOpenGitServer(data.reposRoot);
    try {
      const repoOneUrl = server.url('team.git');
      const repoTwoUrl = server.url('team-two.git');

      t.step('configure team-test over HTTP');
      await vscode.workspace
        .getConfiguration('teamPlugins')
        .update('repositories', [repoOneUrl], vscode.ConfigurationTarget.Global);
      await t.waitFor(() => t.find('plugin:team-test:review'), 'team-test loaded', 60000);
      await t.idle();

      t.step('copy invite link on team-test and open it while already configured');
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.copyInviteLink');
      const clipboardCalls = t.messages('writeClipboard');
      assert.equal(clipboardCalls.length, 1, JSON.stringify(clipboardCalls));
      const copied = clipboardCalls[0].text;
      assert.ok(
        copied.startsWith('cursor://mathieugun.cursor-team-plugins/add?url=http%253A%252F%252F127.0.0.1'),
        `unexpected invite link: ${copied}`,
      );
      const copyInfo = t.messages('showInformationMessage');
      assert.ok(
        copyInfo.some((m) => m.message.includes('copied invite link for team-test to the clipboard.')),
        JSON.stringify(copyInfo),
      );

      hook.clearCalls();
      await hook.handleUri(copied);
      const alreadyInfo = t.messages('showInformationMessage');
      assert.equal(alreadyInfo.length, 1, JSON.stringify(alreadyInfo));
      assert.ok(alreadyInfo[0].message.includes('already configured'), JSON.stringify(alreadyInfo[0]));
      assert.deepEqual(alreadyInfo[0].buttons, []);
      assert.equal(hook.reveals().length, 1, JSON.stringify(hook.reveals()));
      assert.ok(hook.reveals()[0].startsWith('repo:'), JSON.stringify(hook.reveals()));
      assert.equal(vscode.workspace.getConfiguration('teamPlugins').get('repositories').length, 1);

      t.step('copy invite link omits branch when following a non-default branch');
      await vscode.workspace
        .getConfiguration('teamPlugins')
        .update('repositories', [{ url: repoOneUrl, branch: 'stable' }], vscode.ConfigurationTarget.Global);
      await t.waitFor(
        () => {
          const r = hook.states().find((s) => s.key);
          const node = r && t.find(`repo:${r.key}`);
          return node && node.description.startsWith('stable · ');
        },
        'team-test on stable',
        60000,
      );
      await t.idle();
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.copyInviteLink');
      assert.equal(t.messages('showQuickPick').length, 0, JSON.stringify(t.messages('showQuickPick')));
      const stableClip = t.messages('writeClipboard');
      assert.equal(stableClip.length, 1, JSON.stringify(stableClip));
      assert.ok(!stableClip[0].text.includes('branch='), `unexpected branch in invite link: ${stableClip[0].text}`);
      await vscode.workspace
        .getConfiguration('teamPlugins')
        .update('repositories', [repoOneUrl], vscode.ConfigurationTarget.Global);
      await t.idle();

      t.step('open invite link for team-two and cancel modal');
      const linkTwo = buildInviteLink({ url: repoTwoUrl });
      hook.clearCalls();
      hook.respond(() => undefined);
      await hook.handleUri(linkTwo);
      await t.idle();
      const cancelModal = t.messages('showInformationMessage');
      assert.equal(cancelModal.length, 1, JSON.stringify(cancelModal));
      assert.equal(cancelModal[0].message, 'Add team plugin repository?');
      assert.deepEqual(cancelModal[0].buttons, ['Add repository']);
      assert.equal(vscode.workspace.getConfiguration('teamPlugins').get('repositories').length, 1);
      assert.equal(t.find('plugin:team-two:review'), undefined);
      assert.equal(hook.reveals().length, 0, JSON.stringify(hook.reveals()));

      t.step('open invite link for team-two and confirm modal');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showInformationMessage' ? 'Add repository' : undefined));
      await hook.handleUri(linkTwo);
      await t.waitFor(() => t.find('plugin:team-two:review'), 'team-two loaded', 60000);
      await t.idle();
      const reposAfter = vscode.workspace.getConfiguration('teamPlugins').get('repositories');
      assert.equal(reposAfter.length, 2, JSON.stringify(reposAfter));
      const reviewTwo = t.find('plugin:team-two:review');
      const docsTwo = t.find('plugin:team-two:docs');
      assert.ok(reviewTwo, 'team-two:review should appear in the tree');
      assert.ok(docsTwo, 'team-two:docs should appear in the tree');
      assert.equal(reviewTwo.checked, false, 'team-two:review must start unticked');
      assert.equal(docsTwo.checked, false, 'team-two:docs must start unticked');
      const regs = hook.registrations();
      assert.equal(regs['team-two:review'], undefined, JSON.stringify(regs));
      assert.equal(regs['team-two:docs'], undefined, JSON.stringify(regs));
      assert.equal(hook.reveals().length, 1, JSON.stringify(hook.reveals()));
      assert.ok(hook.reveals()[0].startsWith('repo:'), JSON.stringify(hook.reveals()));

      t.step('open invalid and local-path invite links');
      hook.respond(null);
      hook.clearCalls();
      await hook.handleUri('cursor://mathieugun.cursor-team-plugins/wrong?url=https%3A%2F%2Fexample.com%2Fr.git');
      await hook.handleUri('cursor://mathieugun.cursor-team-plugins/add?url=-bad');
      await hook.handleUri('cursor://mathieugun.cursor-team-plugins/add?url=%2Fsrv%2Fgit%2Fteam.git');
      const warnings = t.messages('showWarningMessage');
      assert.equal(warnings.length, 3, JSON.stringify(warnings));
      for (const w of warnings) {
        assert.ok(w.message.includes('invalid invite link:'), JSON.stringify(w));
      }
      assert.equal(vscode.workspace.getConfiguration('teamPlugins').get('repositories').length, 2);
    } finally {
      await server.close();
    }
  },
};
