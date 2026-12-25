'use strict';

const { execFile, spawn } = require('child_process');

const MAX_BUFFER = 16 * 1024 * 1024;

const STRIPPED_GIT_ENV = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_SUPER_PREFIX',
  'GIT_PREFIX',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_SHALLOW_FILE',
  'GIT_INDEX_VERSION',
]);

function cleanGitEnv(baseEnv = process.env, extraEnv = null) {
  const out = {};
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (!STRIPPED_GIT_ENV.has(key.toUpperCase())) {
      out[key] = value;
    }
  }
  out.GIT_TERMINAL_PROMPT = '0';
  out.GCM_INTERACTIVE = 'never';
  out.LC_ALL = 'C';
  out.LANG = 'C';
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [key, value] of Object.entries(extraEnv)) {
      out[key] = value;
    }
  }
  return out;
}

// Progress output ends its updates with '\r': keep the last update of each line.
function cleanProgress(text) {
  return String(text)
    .split('\n')
    .map((line) => {
      const pieces = line.split('\r').map((s) => s.trimEnd()).filter((s) => s !== '');
      return pieces.length ? pieces[pieces.length - 1] : '';
    })
    .join('\n');
}

// run(args, cwd, timeoutMs, { trim, idleMs, env, input, buffer, maxBuffer }): timeoutMs is a total limit and idleMs a limit
// on the time without output (0 = none). A stopped command resolves with timedOut ('idle' | 'total') and limitMs, and its
// whole process tree is killed (taskkill /T on Windows, the process group elsewhere).
function makeGit(gitPath = 'git') {
  return function run(args, cwd, timeoutMs = 120000, { trim = true, idleMs = 0, env, input, buffer = false, maxBuffer = MAX_BUFFER } = {}) {
    return new Promise((resolve) => {
      let timedOut;
      let limitMs;
      let overflow = false;
      let settled = false;
      let totalTimer = null;
      let idleTimer = null;

      const kill = () => {
        if (child.pid === undefined) {
          return;
        }
        if (process.platform === 'win32') {
          execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
        } else {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
        }
      };
      const stop = (kind, ms) => {
        if (timedOut) {
          return;
        }
        timedOut = kind;
        limitMs = ms;
        kill();
      };
      const startIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => stop('idle', idleMs), idleMs);
      };
      const settle = (result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(totalTimer);
        clearTimeout(idleTimer);
        resolve(result);
      };

      // On Linux/macOS git gets its own process group, so a stop kills the helpers it started (an orphaned
      // `git-remote-http` or `ssh` keeps the output pipe open and the command never ends); `execFile` ignores `detached`.
      const child = spawn(gitPath, args, {
        cwd,
        env: cleanGitEnv(process.env, env),
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const out = { chunks: [], bytes: 0 };
      const errOut = { chunks: [], bytes: 0 };
      const collect = (box) => (chunk) => {
        box.chunks.push(chunk);
        box.bytes += chunk.length;
        if (box.bytes > maxBuffer && !overflow) {
          overflow = true;
          kill();
        }
      };
      child.stdout.on('data', collect(out));
      child.stderr.on('data', collect(errOut));

      child.on('error', (error) => {
        // a spawn failure (ENOENT...): there is no `close` to wait for. A later error (a failed kill) is ignored.
        if (child.pid === undefined) {
          settle({ code: 1, stdout: buffer ? Buffer.alloc(0) : '', stderr: String(error.message).trim() });
        }
      });
      child.on('close', (exitCode) => {
        const rawOut = Buffer.concat(out.chunks);
        const stdoutValue = buffer ? rawOut : trim ? rawOut.toString('utf8').trim() : rawOut.toString('utf8');
        const cleaned = cleanProgress(Buffer.concat(errOut.chunks).toString('utf8')).trim();
        let code = exitCode === null ? 1 : exitCode;
        let err = cleaned;
        if (overflow) {
          code = code || 1;
          const note = `git output exceeded ${Math.round(maxBuffer / 1024 / 1024)} MB`;
          err = cleaned ? `${cleaned}\n${note}` : note;
        }
        if (timedOut) {
          // the kill's own error says nothing: git's output and the reason it was stopped do
          code = code || 1;
          const note =
            timedOut === 'idle'
              ? `git stopped: no output for ${Math.round(limitMs / 1000)} s`
              : `git stopped: still running after ${Math.round(limitMs / 1000)} s`;
          err = cleaned ? `${cleaned}\n${note}` : note;
        }
        const result = {
          code,
          stdout: stdoutValue,
          stderr: err.trim(),
        };
        if (timedOut) {
          result.timedOut = timedOut;
          result.limitMs = limitMs;
        }
        settle(result);
      });

      if (child.stdin) {
        child.stdin.on('error', () => {});
        if (input !== undefined) {
          child.stdin.end(input);
        } else {
          child.stdin.end();
        }
      }
      if (timeoutMs > 0) {
        totalTimer = setTimeout(() => stop('total', timeoutMs), timeoutMs);
      }
      if (idleMs > 0) {
        startIdle();
        for (const stream of [child.stdout, child.stderr]) {
          if (stream) {
            stream.on('data', startIdle);
          }
        }
      }
    });
  };
}

const BATCH_MAX_BYTES = 8 * 1024 * 1024;

// Reads multiple git objects in batched `git cat-file --batch` processes: Map<objectSpec, Buffer>. Missing objects are
// omitted from the map; throws if git exits non-zero or its output is malformed. Optional `sizeOf` (Map<spec, bytes>)
// splits large requests into batches well below MAX_BUFFER, and lets a single larger object through.
async function catFiles(run, repoDir, specs, sizeOf = null) {
  const unique = [...new Set(specs.filter(Boolean))];
  const blobs = new Map();
  if (unique.length === 0) {
    return blobs;
  }
  const batches = [];
  let batch = [];
  let batchBytes = 0;
  for (const spec of unique) {
    const est = (sizeOf && sizeOf.get(spec)) || 0;
    if (batch.length > 0 && batchBytes + est > BATCH_MAX_BYTES) {
      batches.push({ specs: batch, bytes: batchBytes });
      batch = [];
      batchBytes = 0;
    }
    batch.push(spec);
    batchBytes += est + 64;
  }
  if (batch.length > 0) {
    batches.push({ specs: batch, bytes: batchBytes });
  }
  for (const { specs: chunk, bytes } of batches) {
    const r = await run(['cat-file', '--batch'], repoDir, undefined, {
      trim: false,
      buffer: true,
      maxBuffer: MAX_BUFFER + bytes,
      input: `${chunk.join('\n')}\n`,
    });
    if (r.code !== 0) {
      throw new Error(`git cat-file --batch failed: ${r.stderr}`);
    }
    const buf = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(String(r.stdout || ''), 'utf8');
    let offset = 0;
    for (const requested of chunk) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl === -1) {
        throw new Error(`git cat-file --batch truncated while reading ${requested}`);
      }
      const header = buf.subarray(offset, nl).toString('utf8').trimEnd();
      offset = nl + 1;
      if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
        continue;
      }
      const parts = header.split(' ');
      const size = Number(parts[2]);
      if (parts.length !== 3 || !Number.isInteger(size) || size < 0 || offset + size > buf.length) {
        throw new Error(`git cat-file --batch unexpected header: ${header}`);
      }
      blobs.set(requested, buf.subarray(offset, offset + size));
      offset += size;
      if (buf[offset] === 0x0a) {
        offset += 1;
      }
    }
  }
  return blobs;
}

// run for a folder of the user's own, where git only looks: in a partial clone it doesn't download what is missing (git
// 2.45 or later), and it doesn't refresh the index.
function readOnlyGit(run) {
  return (args, cwd, timeoutMs, options) => run(args, cwd, timeoutMs, {
    ...options, env: { ...options?.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
  });
}

module.exports = { makeGit, readOnlyGit, cleanProgress, cleanGitEnv, catFiles };
