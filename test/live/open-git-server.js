'use strict';

// A node http server that serves the bare repositories under `root` through `git http-backend`, without credentials:
// a team repository with a network URL for the live scenarios (an invite link needs one). Not a scenario (no
// `.live.js`): invite-link.live.js and presets.live.js require it.

const http = require('http');
const { spawn } = require('child_process');

// Resolves { url(name), close() }.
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

module.exports = { startOpenGitServer };
