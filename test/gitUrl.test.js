'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseGitUrl } = require('../lib/gitUrl');
const { isLocalPath, repoUrlError, normalizeUrl } = require('../lib/repos');
const { remoteHost } = require('../lib/remoteErrors');
const { parseRemote } = require('../lib/pullRequest');
const { isNetworkGitUrl } = require('../lib/invite');
const { urlError } = require('../lib/newRepo');

// What the functions returned before they shared a parser. normalizeUrl is null where it depends on the current folder.
const frozen = require('./fixtures/git-urls.json');

const PLATFORMS = { win32: 'win32', posix: 'linux' };

test('parseGitUrl', () => {
  const url = { transport: '', kind: 'url', scheme: 'https', user: null, host: 'h.test', port: null, path: '/a' };
  const scp = { transport: '', kind: 'scp', scheme: '', user: null, host: 'h.test', port: null, path: 'a' };
  const local = { transport: '', kind: 'path', scheme: '', user: null, host: '', port: null };
  const cases = [
    ['https://h.test/a', url],
    ['HTTPS://H.Test/a', { ...url, host: 'H.Test' }],
    ['https://u:p@ss@h.test:8443/a@b', { ...url, user: 'u:p@ss', port: '8443', path: '/a@b' }],
    ['https://h.test:/a', { ...url, port: '' }],
    ['https://h.test:abc/a', { ...url, port: 'abc' }],
    ['https://h.test', { ...url, path: '' }],
    ['https://h.test?x=/a@b', { ...url, path: '?x=/a@b' }],
    ['https:///h.test/a', url],
    ['ssh://git@[fe80::1]:22/a', { ...url, scheme: 'ssh', user: 'git', host: '[fe80::1]', port: '22' }],
    ['ssh://u@/a', { ...url, scheme: 'ssh', user: 'u', host: '' }],
    ['https::https://h.test/a', { ...url, transport: 'https::' }],
    // one slash: a URL only after a transport prefix
    ['https::https:/h.test/a', { ...url, transport: 'https::' }],
    ['https:/h.test/a', { ...scp, host: 'https', path: '/h.test/a' }],
    ['h.test:a', scp],
    ['git@h.test:a', { ...scp, user: 'git' }],
    ['git@[::1]:a', { ...scp, user: 'git', host: '[::1]' }],
    ['C:\\a', { ...scp, host: 'C', path: '\\a' }],
    ['C://h.test/a', { ...scp, host: 'C', path: '//h.test/a' }],
    ['/srv/a', { ...local, path: '/srv/a' }],
    ['ext::sh -c x', { ...local, transport: 'ext::', path: 'sh -c x' }],
    ['', { ...local, path: '' }],
    [undefined, { ...local, path: '' }],
  ];
  for (const [text, expected] of cases) {
    assert.deepEqual(parseGitUrl(text), expected, text);
  }
});

test('clone keys and the accepted URLs are the same as before the shared parser', () => {
  for (const row of frozen) {
    for (const [name, platform] of Object.entries(PLATFORMS)) {
      const at = `${JSON.stringify(row.url)} on ${name}`;
      if (row.normalizeUrl[name] !== null) {
        assert.equal(normalizeUrl(row.url, platform), row.normalizeUrl[name], `normalizeUrl ${at}`);
      }
      assert.equal(isLocalPath(row.url, platform), row.isLocalPath[name], `isLocalPath ${at}`);
      assert.equal(repoUrlError(row.url, platform), row.repoUrlError[name], `repoUrlError ${at}`);
      assert.equal(urlError(row.url, platform), row.urlError[name], `urlError ${at}`);
    }
    assert.equal(isNetworkGitUrl(row.url), row.isNetworkGitUrl, `isNetworkGitUrl ${row.url}`);
  }
});

test('remoteHost and parseRemote changed only for the URLs they misread', () => {
  const hosts = new Map([
    ['https::https:/h.test/a/b', 'h.test'],
    ['git@[::1]:a/b', '[::1]'],
    ['[::1]:a/b', '[::1]'],
    ['git@[fe80::1]:/a/b.git', '[fe80::1]'],
    ['C://u@x/a', ''],
  ]);
  const ab = (host) => ({ host, path: 'a/b' });
  const remotes = new Map([
    ['https://u:p@ss@github.com/a/b', ab('github.com')],
    ['https://u:p@ss@org.visualstudio.com/proj/_git/r', { host: 'org.visualstudio.com', path: 'proj/_git/r' }],
    ['https:///h.test/a/b', ab('h.test')],
    ['https::https://h.test/a/b', ab('h.test')],
    ['https::https://u:p@h.test/a/b', ab('h.test')],
    ['https::https:/h.test/a/b', ab('h.test')],
    ['https://h.test:/a/b', ab('h.test')],
    ['git@[::1]:a/b', ab('[::1]')],
    ['[::1]:a/b', ab('[::1]')],
    ['git@[fe80::1]:/a/b.git', ab('[fe80::1]')],
    // no host, no path, or a command run by the `ext` transport
    ['https://h.test?x=/a', null],
    ['ext::sh -c x', null],
    ['ext::ssh h.test:a', null],
    ['ssh://u@/a', null],
    ['ssh://a@b@/a', null],
    ['ssh://@/a', null],
    ['ssh://u@:22/a', null],
  ]);
  const urls = new Set(frozen.map((row) => row.url));
  for (const url of [...hosts.keys(), ...remotes.keys()]) {
    assert.ok(urls.has(url), `${url} is in the fixture`);
  }
  for (const row of frozen) {
    const host = hosts.has(row.url) ? hosts.get(row.url) : row.remoteHost;
    const remote = remotes.has(row.url) ? remotes.get(row.url) : row.parseRemote;
    assert.equal(remoteHost(row.url), host, `remoteHost ${row.url}`);
    assert.deepEqual(parseRemote(row.url), remote, `parseRemote ${row.url}`);
  }
});
