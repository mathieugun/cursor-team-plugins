'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { buildVsix } = require('../scripts/package');
const { readZip } = require('../scripts/zip');
const { createTar, parseTar, buildTarball, verifyTarball } = require('../scripts/package-opencode');
const { tmpDir, rmDir } = require('./helpers');

test('createTar/parseTar round trip handles normal and long PAX paths', () => {
  const longName = `package/lib/${'nested-dir/'.repeat(12)}deep-file.js`;
  const tar = createTar([
    { name: 'package/short.txt', data: Buffer.from('hello'), mode: 0o644 },
    { name: longName, data: Buffer.from('deep'), mode: 0o755 },
  ]);
  const parsed = parseTar(tar);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'package/short.txt');
  assert.equal(parsed[0].data.toString('utf8'), 'hello');
  assert.equal(parsed[1].name, longName);
  assert.equal(parsed[1].data.toString('utf8'), 'deep');
});

test('buildTarball builds self-contained verified archive that loads outside repo', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));

  const tgz = buildTarball(path.join(dir, 'opencode-team-plugins.tgz'));
  const verified = verifyTarball(tgz);
  assert.equal(verified.ok, true);
  assert.equal(verified.name, '@mathieugun/opencode-team-plugins');

  // Unpack into isolated directory outside repo and require it directly.
  const extractDir = path.join(dir, 'unpacked');
  const entries = parseTar(zlib.gunzipSync(fs.readFileSync(tgz)));
  for (const entry of entries) {
    const dest = path.join(extractDir, ...entry.name.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.data, { mode: entry.mode });
  }

  const pkgRoot = path.join(extractDir, 'package');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(pkgJson.exports['.'], './opencode/index.js');
  assert.equal(pkgJson.exports['./gui-experimental'], './opencode/gui/plugin.toml');

  const loaded = require(pkgRoot);
  assert.equal(loaded.id, 'team-plugins');
  assert.equal(typeof loaded.setup, 'function');

  // Verify plugin.toml version matches opencode/package.json.
  const toml = fs.readFileSync(path.join(pkgRoot, 'opencode', 'gui', 'plugin.toml'), 'utf8');
  assert.match(toml, new RegExp(`^version\\s*=\\s*"${pkgJson.version}"`, 'm'));
});

test('Cursor VSIX excludes everything from opencode/', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const vsix = buildVsix(path.join(dir, 'cursor.vsix'));
  const entries = readZip(fs.readFileSync(vsix));
  assert.ok(!entries.some((e) => e.name.includes('opencode')));
});
