'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { removeOldTempDirs } = require('../test/helpers');

// leftovers of interrupted runs; an hour old at least, so a suite running at the same time keeps its folders
const removed = removeOldTempDirs();
if (removed > 0) {
  console.log(`Removed ${removed} leftover test folder${removed === 1 ? '' : 's'}`);
}

const dir = path.resolve(__dirname, '..', 'test');
const files = fs
  .readdirSync(dir)
  .filter((n) => n.endsWith('.test.js'))
  .sort()
  .map((n) => path.join(dir, n));

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env: process.env });
process.exit(result.status === null ? 1 : result.status);
