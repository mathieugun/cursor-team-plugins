'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isNetworkGitUrl,
  buildInviteLink,
  parseInviteUri,
  inviteTarget,
  findConfiguredRepo,
  alreadyConfiguredMessage,
} = require('../lib/invite');
const { normalizeUrl } = require('../lib/repos');

// Simulates Cursor's URI.parse: splits path and query and decodes query once.
function simulateCursorUri(link) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+(\/[^?#]*)?(?:\?([^#]*))?/i.exec(link);
  assert.ok(m, `expected URI shape: ${link}`);
  return {
    path: m[1] || '',
    query: decodeURIComponent(m[2] || ''),
  };
}

test('isNetworkGitUrl accepts network Git URLs and rejects local paths, shares, file:, and transports', () => {
  for (const ok of [
    'https://github.com/org/team.git',
    'http://127.0.0.1:8080/team.git',
    'ssh://git@git.example.com:2222/org/team.git',
    'git://git.example.com/org/team.git',
    'git@github.com:org/team.git',
    'git.example.com:org/team.git',
  ]) {
    assert.equal(isNetworkGitUrl(ok), true, `expected valid: ${ok}`);
  }
  for (const bad of [
    '',
    '   ',
    '/srv/git/team.git',
    'C:\\repos\\team.git',
    'D:/repos/team.git',
    '\\\\server\\share\\team.git',
    '//server/share/team.git',
    'file:///srv/git/team.git',
    'file://server/share/team.git',
    'fd::17',
    'ext::sh -c evil',
    '-u=evil',
    'https://',
    'http://',
    'ftp://example.com/team.git',
    'host://',
    '-host:org/repo.git',
    'host://foo',
    'a:b',
    'javascript:alert(1)',
    'file:/etc/passwd',
    'mailto:a@b',
    'a\\b:c',
  ]) {
    assert.equal(isNetworkGitUrl(bad), false, `expected rejected: ${bad}`);
  }
});

test('buildInviteLink builds a basic HTTPS link without branch', () => {
  const link = buildInviteLink({ url: 'https://github.com/org/team.git' });
  assert.equal(
    link,
    'cursor://mathieugun.cursor-team-plugins/add?url=https%253A%252F%252Fgithub.com%252Forg%252Fteam.git',
  );
});

test('buildInviteLink includes double-encoded branch when non-empty', () => {
  const link = buildInviteLink({ url: 'https://github.com/org/team.git', branch: 'release/v1+2' });
  assert.equal(
    link,
    'cursor://mathieugun.cursor-team-plugins/add?url=https%253A%252F%252Fgithub.com%252Forg%252Fteam.git&branch=release%252Fv1%252B2',
  );
});

test('buildInviteLink strips HTTP/HTTPS credentials and SSH passwords but keeps SSH user', () => {
  const httpsLink = buildInviteLink({ url: 'https://user:secret@github.com/org/team.git' });
  assert.deepEqual(parseInviteUri(simulateCursorUri(httpsLink)), {
    ok: true,
    url: 'https://github.com/org/team.git',
    branch: '',
    preset: '',
  });

  const sshPassLink = buildInviteLink({ url: 'ssh://git:secret@git.example.com/org/team.git' });
  assert.deepEqual(parseInviteUri(simulateCursorUri(sshPassLink)), {
    ok: true,
    url: 'ssh://git@git.example.com/org/team.git',
    branch: '',
    preset: '',
  });

  const scpLink = buildInviteLink({ url: 'git@github.com:org/team.git' });
  assert.deepEqual(parseInviteUri(simulateCursorUri(scpLink)), {
    ok: true,
    url: 'git@github.com:org/team.git',
    branch: '',
    preset: '',
  });
});

test('buildInviteLink supports custom scheme and extensionId', () => {
  const link = buildInviteLink({
    scheme: 'cursor-insiders',
    extensionId: 'pub.ext',
    url: 'https://github.com/org/team.git',
  });
  assert.ok(link.startsWith('cursor-insiders://pub.ext/add?url='));
});

test('buildInviteLink throws on empty, whitespace-only, or non-network URL', () => {
  assert.throws(() => buildInviteLink({ url: '' }), /empty/i);
  assert.throws(() => buildInviteLink({ url: '   ' }), /empty/i);
  assert.throws(() => buildInviteLink({}), /empty/i);
  assert.throws(() => buildInviteLink({ url: '/srv/git/team.git' }), /network Git URLs/i);
  assert.throws(() => buildInviteLink({ url: '\\\\server\\share\\team.git' }), /network Git URLs/i);
  assert.throws(() => buildInviteLink({ url: 'file:///srv/git/team.git' }), /network Git URLs/i);
});

test('round-trip buildInviteLink -> Cursor single decode -> parseInviteUri preserves special characters', () => {
  const cases = [
    { url: 'https://github.com/org/team.git', branch: '' },
    { url: 'git@github.com:org/repo.git', branch: 'main' },
    { url: 'ssh://git@git.example.com:2222/org/repo.git', branch: 'team/dev' },
    { url: 'http://127.0.0.1:8080/org/team.git', branch: '' },
    { url: 'git://git.example.com/org/team.git', branch: 'release/1.0' },
    { url: 'https://example.com/a&b=c+d%20e#f g/repo.git', branch: 'feat/a+b&c=d%e' },
  ];
  for (const c of cases) {
    const link = buildInviteLink(c);
    const parsed = parseInviteUri(simulateCursorUri(link));
    assert.deepEqual(parsed, { ok: true, url: c.url, branch: c.branch, preset: '' });
  }
});

test('parseInviteUri accepts hand-written single-encoded and unencoded queries and preserves +', () => {
  assert.deepEqual(
    parseInviteUri({ path: '/add', query: 'url=https://github.com/org/team.git&branch=main+next' }),
    { ok: true, url: 'https://github.com/org/team.git', branch: 'main+next', preset: '' },
  );
  assert.deepEqual(
    parseInviteUri({ path: '/add', query: 'url=https%3A%2F%2Fgithub.com%2Forg%2Fteam.git&branch=feat%2Fa%2Bb' }),
    { ok: true, url: 'https://github.com/org/team.git', branch: 'feat/a+b', preset: '' },
  );
});

test('parseInviteUri accepts /add/ and rejects other or empty paths', () => {
  assert.equal(parseInviteUri({ path: '/add/', query: 'url=https://example.com/r.git' }).ok, true);
  assert.equal(parseInviteUri({ path: '/other', query: 'url=https://example.com/r.git' }).ok, false);
  assert.equal(parseInviteUri({ path: '', query: 'url=https://example.com/r.git' }).ok, false);
});

test('parseInviteUri rejects invalid, local, share, file:, transport, and bad branch values', () => {
  for (const query of [
    '',
    'branch=main',
    'url=--upload-pack=evil',
    'url=https://example.com/a%0Ab',
    'url=https://example.com/a%0Db',
    'url=https://example.com/a%00b',
    'url=https://example.com/r.git&branch=-bad',
    'url=https://example.com/r.git&branch=a%20b',
    'url=https://example.com/r.git&branch=a%0Ab',
    'url=/srv/git/team.git',
    'url=C:\\repos\\team.git',
    'url=\\\\server\\share\\team.git',
    'url=//server/share/team.git',
    'url=file:///srv/git/team.git',
    'url=fd::17',
    'url=ext::sh%20-c%20evil',
  ]) {
    assert.equal(parseInviteUri({ path: '/add', query }).ok, false, `expected rejected: ${query}`);
  }
});

test('parseInviteUri strips credentials from incoming url', () => {
  assert.deepEqual(
    parseInviteUri({ path: '/add', query: 'url=https://user:pass@github.com/org/team.git&branch=main' }),
    { ok: true, url: 'https://github.com/org/team.git', branch: 'main', preset: '' },
  );
});

test('parseInviteUri handles malformed percent sequences without throwing', () => {
  assert.deepEqual(
    parseInviteUri({ path: '/add', query: 'url=https://example.com/%ZZ/repo.git&branch=%E0%A4%A' }),
    { ok: true, url: 'https://example.com/%ZZ/repo.git', branch: '%E0%A4%A', preset: '' },
  );
});

test('buildInviteLink adds a double-encoded preset after the branch', () => {
  const url = 'https://github.com/org/team.git';
  assert.ok(buildInviteLink({ url, preset: 'writer' }).endsWith('&preset=writer'));
  const both = buildInviteLink({ url, branch: 'main', preset: ' writer ' });
  assert.ok(both.endsWith('&branch=main&preset=writer'));
  assert.ok(!buildInviteLink({ url, preset: '' }).includes('preset='));
  assert.throws(() => buildInviteLink({ url, preset: 'Bad_Name' }), /Invalid preset name/);
});

test('a preset round-trips through Cursor single decode and parseInviteUri', () => {
  const url = 'https://github.com/org/team.git';
  const link = buildInviteLink({ url, branch: 'main', preset: 'writer' });
  assert.deepEqual(parseInviteUri(simulateCursorUri(link)), { ok: true, url, branch: 'main', preset: 'writer' });
  assert.equal(parseInviteUri(simulateCursorUri(buildInviteLink({ url }))).preset, '');
});

test('parseInviteUri rejects an invalid preset name', () => {
  assert.deepEqual(parseInviteUri({ path: '/add', query: 'url=https://example.com/r.git&preset=Bad_Name' }), {
    ok: false,
    error: 'Invalid preset name.',
  });
});

test('inviteTarget handles managed, local, drafts, missing origin, and non-network URLs', () => {
  const target = inviteTarget({ kind: 'managed', url: 'https://u:p@github.com/org/team.git', branch: 'dev' });
  assert.deepEqual(target, { ok: true, url: 'https://github.com/org/team.git', branch: '' });
  assert.ok(!buildInviteLink(target).includes('branch='));
  assert.deepEqual(
    inviteTarget({ kind: 'local', dir: '/work/team' }, { readOrigin: () => 'git@github.com:org/team.git' }),
    { ok: true, url: 'git@github.com:org/team.git', branch: '' },
  );
  assert.equal(inviteTarget({ kind: 'local', dir: '/work/team' }, { readOrigin: () => '' }).ok, false);
  assert.equal(inviteTarget({ kind: 'local', dir: '/work/team' }, { readOrigin: () => '/bare/team.git' }).ok, false);
  assert.equal(inviteTarget({ kind: 'managed', url: '/bare/team.git', branch: '' }).ok, false);
  assert.equal(inviteTarget({ kind: 'drafts' }).ok, false);
});

test('findConfiguredRepo matches managed repos and local clones by origin', () => {
  const url = 'https://github.com/org/team.git';
  const norm = normalizeUrl(url);
  const managed = { kind: 'managed', key: 'm1', normalized: norm, branch: 'main' };
  const local = { kind: 'local', key: 'l1', dir: '/work/team', normalized: normalizeUrl('/work/team') };
  assert.equal(findConfiguredRepo([local, managed], norm, { readOrigin: () => url }), managed);
  assert.equal(findConfiguredRepo([local], norm, { readOrigin: () => url }), local);
  assert.equal(findConfiguredRepo([local], norm, { readOrigin: () => 'https://github.com/org/other.git' }), null);
});

test('alreadyConfiguredMessage reports normal and branch-mismatch cases', () => {
  assert.equal(
    alreadyConfiguredMessage({ kind: 'managed', branch: 'main' }, { label: 'team-test', branch: '' }),
    'Team plugins: team-test is already configured. Pick its plugins in the Team Plugins view.',
  );
  assert.equal(
    alreadyConfiguredMessage({ kind: 'managed', branch: 'main' }, { label: 'team-test', branch: 'main' }),
    'Team plugins: team-test is already configured. Pick its plugins in the Team Plugins view.',
  );
  assert.equal(
    alreadyConfiguredMessage({ kind: 'managed', branch: 'main' }, { label: 'team-test', branch: 'dev' }),
    'Team plugins: team-test is already configured (following main, not dev).',
  );
  assert.equal(
    alreadyConfiguredMessage({ kind: 'managed', branch: '' }, { label: 'team-test', branch: 'dev' }),
    'Team plugins: team-test is already configured (following the default branch, not dev).',
  );
  assert.equal(
    alreadyConfiguredMessage({ kind: 'local' }, { label: 'team-test', branch: 'dev' }),
    'Team plugins: team-test is already configured. Pick its plugins in the Team Plugins view.',
  );
});
