'use strict';

// macOS: a copy of an app that never takes the focus and shows no window, for live-test.js.
//
// macOS has no hidden desktop like the one win_desktop_run.py uses. An app whose Info.plist has LSBackgroundOnly can't
// be activated, even when it asks for it, and Cursor still runs its windows and extension host. The key is read at
// launch: setting it on a running app does nothing. Changing Info.plist breaks the signature, so the copy gets a local
// (ad hoc) one. The installed app is only read.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CURSOR_BUNDLE_ID = 'com.todesktop.230313mzl4w4u92';
const APP_NAMES = ['Cursor.app', 'Grok Build.app']; // the same app, renamed (3.35)
// The local signature is not the one the Keychain knows: without these, macOS could ask for access to Cursor's secrets.
const KEYCHAIN_ARGS = ['--use-mock-keychain', '--use-inmemory-secretstorage'];

function run(command, args) {
  const res = spawnSync(command, args, { encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    const why = res.error ? res.error.message : (res.stderr || res.stdout || `exit code ${res.status}`).trim();
    throw new Error(`cannot prepare the background copy of Cursor: ${path.basename(command)}: ${why}`);
  }
  return res.stdout;
}

function plistValue(app, key) {
  const res = spawnSync('/usr/bin/plutil', ['-extract', key, 'raw', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : '';
}

// The executable of the installed Cursor, or null.
function findMacCursor(folders = ['/Applications', path.join(os.homedir(), 'Applications')]) {
  for (const folder of folders) {
    for (const name of APP_NAMES) {
      const app = path.join(folder, name);
      if (plistValue(app, 'CFBundleIdentifier') === CURSOR_BUNDLE_ID) {
        return path.join(app, 'Contents', 'MacOS', plistValue(app, 'CFBundleExecutable'));
      }
    }
  }
  return null;
}

// The .app folder that `exe` is the executable of, or null.
function appOf(exe) {
  const match = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe);
  return match ? match[1] : null;
}

// Copies the app of `exe` into the folder `dir` (made here, must not exist) and returns { command, args } to launch the
// copy. On APFS the copy shares its data with the original (`cp -c`).
function backgroundCopy(exe, dir) {
  const app = appOf(exe);
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, 'Cursor Test.app');
  run('/bin/cp', ['-Rc', app, copy]);
  const plist = path.join(copy, 'Contents', 'Info.plist');
  run('/usr/bin/plutil', ['-replace', 'LSBackgroundOnly', '-bool', 'true', plist]);
  const entitlements = path.join(dir, 'entitlements.plist');
  fs.writeFileSync(entitlements, run('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', app]));
  const keep = fs.statSync(entitlements).size > 0 ? ['--entitlements', entitlements] : [];
  run('/usr/bin/codesign', ['--force', '--sign', '-', ...keep, copy]);
  return { command: path.join(copy, 'Contents', 'MacOS', path.basename(exe)), args: KEYCHAIN_ARGS };
}

module.exports = { findMacCursor, appOf, backgroundCopy };
