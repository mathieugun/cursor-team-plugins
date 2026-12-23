'use strict';

// Zero-dependency npm tarball builder and verifier for @mathieugun/opencode-team-plugins.
// Builds dist/opencode-team-plugins-<version>.tgz with package/opencode/ and package/lib/ side by side
// so require('../lib/...') inside opencode/ works unchanged without rewriting.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const BLOCK_SIZE = 512;

function writeOctal(buf, offset, length, value) {
  const oct = Math.floor(value).toString(8).padStart(length - 1, '0');
  buf.write(oct.slice(-(length - 1)), offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function writeHeader({ name, size, mode = 0o644, typeflag = '0', prefix = '' }) {
  const header = Buffer.alloc(BLOCK_SIZE, 0);
  header.write(name, 0, Math.min(Buffer.byteLength(name), 100), 'utf8');
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0); // uid
  writeOctal(header, 116, 8, 0); // gid
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0); // deterministic mtime 0
  header.fill(0x20, 148, 156); // checksum placeholder (8 spaces)
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) {
    header.write(prefix, 345, Math.min(Buffer.byteLength(prefix), 155), 'utf8');
  }
  let checksum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) {
    checksum += header[i];
  }
  const chkStr = checksum.toString(8).padStart(6, '0');
  header.write(chkStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function splitUstarName(fullName) {
  if (Buffer.byteLength(fullName) <= 100) {
    return { name: fullName, prefix: '', needsPax: false };
  }
  let idx = fullName.lastIndexOf('/');
  while (idx > 0) {
    const prefix = fullName.slice(0, idx);
    const name = fullName.slice(idx + 1);
    if (Buffer.byteLength(name) <= 100 && Buffer.byteLength(prefix) <= 155) {
      return { name, prefix, needsPax: false };
    }
    idx = fullName.lastIndexOf('/', idx - 1);
  }
  return { name: path.posix.basename(fullName).slice(0, 100), prefix: '', needsPax: true };
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + String(Buffer.byteLength(body)).length;
  while (Buffer.byteLength(`${len}${body}`) !== len) {
    len = Buffer.byteLength(`${len}${body}`);
  }
  return Buffer.from(`${len}${body}`, 'utf8');
}

function padBlock(data) {
  const rem = data.length % BLOCK_SIZE;
  if (rem === 0) {
    return data;
  }
  return Buffer.concat([data, Buffer.alloc(BLOCK_SIZE - rem, 0)]);
}

function createTar(entries) {
  const chunks = [];
  for (const entry of entries) {
    const name = String(entry.name).replace(/\\/g, '/');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const mode = entry.mode ?? 0o644;
    const split = splitUstarName(name);
    if (split.needsPax) {
      const paxData = paxRecord('path', name);
      chunks.push(writeHeader({ name: 'PaxHeaders/entry', size: paxData.length, mode: 0o644, typeflag: 'x' }));
      chunks.push(padBlock(paxData));
    }
    chunks.push(writeHeader({ name: split.name, prefix: split.prefix, size: data.length, mode, typeflag: '0' }));
    if (data.length > 0) {
      chunks.push(padBlock(data));
    }
  }
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2, 0));
  return Buffer.concat(chunks);
}

function readString(buf, start, end) {
  const slice = buf.subarray(start, end);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul >= 0 ? nul : slice.length).toString('utf8');
}

function parseOctal(buf, start, end) {
  const text = readString(buf, start, end).trim();
  return text ? parseInt(text, 8) : 0;
}

function parsePax(data) {
  const text = data.toString('utf8');
  const out = {};
  let pos = 0;
  while (pos < text.length) {
    const sp = text.indexOf(' ', pos);
    if (sp < 0) {
      break;
    }
    const len = parseInt(text.slice(pos, sp), 10);
    if (!Number.isFinite(len) || len <= 0) {
      break;
    }
    const rec = text.slice(sp + 1, pos + len - 1);
    const eq = rec.indexOf('=');
    if (eq > 0) {
      out[rec.slice(0, eq)] = rec.slice(eq + 1);
    }
    pos += len;
  }
  return out;
}

function parseTar(tarBuf) {
  const entries = [];
  let offset = 0;
  let paxPath = null;
  let gnuLongName = null;
  while (offset + BLOCK_SIZE <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;
    if (header.every((b) => b === 0)) {
      break;
    }
    const storedChecksum = parseOctal(header, 148, 156);
    let computed = 0;
    for (let i = 0; i < BLOCK_SIZE; i++) {
      computed += i >= 148 && i < 156 ? 0x20 : header[i];
    }
    if (storedChecksum !== computed) {
      throw new Error(`Invalid tar header checksum at offset ${offset - BLOCK_SIZE}`);
    }
    const rawName = readString(header, 0, 100);
    const prefix = readString(header, 345, 500);
    const mode = parseOctal(header, 100, 108);
    const size = parseOctal(header, 124, 136);
    const typeflag = String.fromCharCode(header[156] || 0x30);
    const data = Buffer.from(tarBuf.subarray(offset, offset + size));
    offset += Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;

    if (typeflag === 'x') {
      const pax = parsePax(data);
      if (pax.path) {
        paxPath = pax.path;
      }
      continue;
    }
    if (typeflag === 'L') {
      gnuLongName = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    const name = paxPath || gnuLongName || (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;
    gnuLongName = null;
    if (typeflag === '0' || typeflag === '\0') {
      entries.push({ name, mode, data });
    }
  }
  return entries;
}

function collectFiles(absDir, relPrefix, { skip } = {}) {
  const out = [];
  if (!fs.existsSync(absDir)) {
    return out;
  }
  const names = fs.readdirSync(absDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of names) {
    const full = path.join(absDir, name);
    const rel = `${relPrefix}/${name}`;
    if (skip && skip(rel, name)) {
      continue;
    }
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      out.push(...collectFiles(full, rel, { skip }));
    } else if (st.isFile()) {
      out.push({ name: rel, data: fs.readFileSync(full), mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644 });
    }
  }
  return out;
}

function tarballEntries() {
  const pkgPath = path.join(ROOT, 'opencode', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const rootPkg = {
    ...pkg,
    main: './opencode/index.js',
    exports: {
      '.': './opencode/index.js',
      './gui-experimental': './opencode/gui/plugin.toml',
    },
    files: ['opencode', 'lib', 'README.md', 'LICENSE.txt'],
  };
  const entries = [{ name: 'package/package.json', data: Buffer.from(`${JSON.stringify(rootPkg, null, 2)}\n`), mode: 0o644 }];

  const readmePath = path.join(ROOT, 'opencode', 'README.md');
  if (fs.existsSync(readmePath)) {
    entries.push({ name: 'package/README.md', data: fs.readFileSync(readmePath), mode: 0o644 });
  }
  const licensePath = path.join(ROOT, 'LICENSE.txt');
  if (fs.existsSync(licensePath)) {
    entries.push({ name: 'package/LICENSE.txt', data: fs.readFileSync(licensePath), mode: 0o644 });
  }

  entries.push(
    ...collectFiles(path.join(ROOT, 'opencode'), 'package/opencode', {
      skip: (rel, name) => rel === 'package/opencode/package.json' || name.endsWith('.test.js'),
    }),
  );
  entries.push(...collectFiles(path.join(ROOT, 'lib'), 'package/lib'));
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return entries;
}

function buildTarball(outPath) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'opencode', 'package.json'), 'utf8'));
  const out = path.resolve(outPath || path.join(ROOT, 'dist', `opencode-team-plugins-${pkg.version}.tgz`));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tar = createTar(tarballEntries());
  const tgz = zlib.gzipSync(tar, { level: 9, mtime: 0 });
  fs.writeFileSync(out, tgz);
  return out;
}

function verifyTarball(tgzPath) {
  const tarBuf = zlib.gunzipSync(fs.readFileSync(tgzPath));
  const entries = parseTar(tarBuf);
  const byName = new Map(entries.map((e) => [e.name, e.data]));
  const pkgBuf = byName.get('package/package.json');
  if (!pkgBuf) {
    throw new Error('Missing package/package.json in tarball');
  }
  const pkg = JSON.parse(pkgBuf.toString('utf8'));
  if (!pkg.exports || typeof pkg.exports !== 'object') {
    throw new Error('package/package.json is missing exports');
  }
  for (const key of ['.', './gui-experimental']) {
    const target = pkg.exports[key];
    if (typeof target !== 'string' || !target) {
      throw new Error(`package/package.json is missing export "${key}"`);
    }
    const archivePath = `package/${target.replace(/^\.\//, '')}`;
    if (!byName.has(archivePath)) {
      throw new Error(`Export "${key}" target "${archivePath}" not found in tarball`);
    }
  }
  if (!byName.has('package/lib/pausing.js')) {
    throw new Error('Missing shared package/lib/pausing.js in tarball');
  }
  const tomlBuf = byName.get('package/opencode/gui/plugin.toml');
  if (!tomlBuf) {
    throw new Error('Missing package/opencode/gui/plugin.toml in tarball');
  }
  const versionMatch = /^version\s*=\s*"([^"]+)"/m.exec(tomlBuf.toString('utf8'));
  if (!versionMatch || versionMatch[1] !== pkg.version) {
    throw new Error(
      `plugin.toml version (${versionMatch ? versionMatch[1] : 'missing'}) does not match package.json version (${pkg.version})`,
    );
  }
  return {
    ok: true,
    name: pkg.name,
    version: pkg.version,
    entryCount: entries.length,
  };
}

module.exports = {
  createTar,
  parseTar,
  tarballEntries,
  buildTarball,
  verifyTarball,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--verify') {
    if (!args[1]) {
      console.error('usage: node scripts/package-opencode.js --verify <tarball>');
      process.exit(2);
    }
    try {
      const info = verifyTarball(args[1]);
      console.log(`Verified ${info.name}@${info.version} (${info.entryCount} files)`);
    } catch (err) {
      console.error(`Verification failed: ${err.message}`);
      process.exit(1);
    }
  } else {
    console.log(buildTarball(args[0]));
  }
}
