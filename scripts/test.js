'use strict';

const fs = require('fs');
const os = require('os');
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

// at least 8 files at once: the tests mostly wait on git processes, so Node's default (one less than the cores, 3 on a
// 4-vCPU CI runner) leaves time unused (request 45: Windows CI median 82 s at 3, 68 s at 8)
const concurrency = Math.max(os.availableParallelism() - 1, 8);
const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${concurrency}`, ...files], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(result.status === null ? 1 : result.status);
