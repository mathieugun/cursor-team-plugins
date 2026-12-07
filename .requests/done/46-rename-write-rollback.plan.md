# Plan 46: publish rewritten files through a temporary file, and report what a failed Rename could not undo

## Context

- Repository: cursor-team-plugins, branch `request/46-rename-write-rollback`. Request: 46-rename-write-rollback.md
  (read its **Decisions** section). Version stays 1.0.11 (bumped at release, not here).
- `lib/rename.js`:
  - `writeMarketplace` (lines 439-456) writes `marketplace.json` in place and returns a restore closure.
  - `runUndo` (458-466) runs the closures in reverse and swallows their errors.
  - `renameItem` (471-627): MCP branch reads each file as a utf8 string (499-510) and writes it in place (599-605);
    the item branch moves the file or folder, then rewrites the frontmatter in place (606-617); then the record
    (618-621). Undo closures are pushed only after each write returns (the bug).
  - `renamePlugin` (631-751): moves the folder, rewrites `plugin.json` in place, writes the marketplace (732-750).
- `lib/authoring.js`:
  - `addMcpServer` (213-272) rewrites the existing (or new) MCP file in place: `fs.writeFileSync(file, out)` at 268.
  - `addMarketplaceEntry` (378-385) rewrites `marketplace.json` in place at 384; called by `createPlugin` (388-410)
    and `movePlugin` (413-441), whose catch blocks remove the new plugin folder and return `{ error: err.message }`.
  - `exists` (95-102) is `lstat`-based.
- Caller: `extension.js` around 3768 shows `Team plugins: ${result.error}` for a failed Rename. No change there.

## Measured facts (don't measure them again)

- The bug reproduces on the current code (scratch script, Node 24.22.1, Windows): `.mcp.json` and `mcp.json` both
  hold server `b`; a `fs.writeFileSync` wrapper that writes 5 characters then throws `EIO` for any path whose basename
  starts with `mcp.json` gives `result { error: 'EIO: short write' }`, `.mcp.json same: true`,
  `mcp.json now: "{ \"z\""`. `MCP_FILES` order is `.mcp.json` first.
- Windows probe (Node 24.22.1, 2026-12-07): `fs.renameSync(tmp, file)` replaces an existing file; with the target open
  by a Node reader (`fs.openSync(f, 'r')`) it fails with `EPERM`; renaming over a file symlink replaces the link with a
  plain file (the link's target keeps its old content); over a read-only file it fails with `EPERM` (an in-place
  `writeFileSync` fails the same way). File symlinks can be created on the maintainer's machine; tests skip on `EPERM`
  (pattern at test/rename.test.js:453-458).
- From notes, not checked again: `materialize.writeManifest` (lib/materialize.js:330-360) retries a rename over a file
  on `EPERM`/`EACCES`/`EBUSY` 5 times with `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)`
  (docs/code-shape.md:58).
- Tests inject faults with `t.mock.method(fs, '<name>', ...)` (restored automatically at the end of the test; see
  test/updates.test.js:419-470 for a short write through `fs.openSync`/`fs.writeSync` on the real function captured
  before mocking). `lib/` calls `fs.<name>` through the module object, so such mocks reach it.
- `os.tmpdir()` on Windows can be an 8.3 short path: a mock that matches a path must compare basenames (or the
  path's last two segments), never a full path built from the fixture root against one `lib/` computed.
- All files to edit use LF line endings.

## Design

### 1. `publishFile(file, data)` in `lib/authoring.js` (exported)

Add `const crypto = require('crypto');` and `const PUBLISH_RETRY = ['EPERM', 'EACCES', 'EBUSY'];`.

```js
// Replaces (or creates) a file through a temporary file beside it renamed over it: the file holds its old bytes or its
// new ones, never part of the new ones. A link is followed (the file it leads to is replaced: renaming over the link
// would turn it into a plain file). Off Windows the file keeps its mode. On Windows a rename over a file another
// process has open fails (EPERM, EACCES, EBUSY): retried 5 times, 10 ms apart. On failure the temporary file is
// removed and the error thrown; err.tempFile is the temporary file's path when that removal failed too.
function publishFile(file, data) {
  let target = file;
  let mode;
  if (exists(file)) {
    if (fs.lstatSync(file).isSymbolicLink()) {
      target = fs.realpathSync(file);
    }
    mode = fs.statSync(target).mode & 0o7777;
  }
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    if (mode !== undefined && process.platform !== 'win32') {
      fs.chmodSync(tmp, mode);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        fs.renameSync(tmp, target);
        return;
      } catch (err) {
        if (attempt >= 5 || !PUBLISH_RETRY.includes(err.code)) {
          throw err;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      err.tempFile = tmp;
    }
    throw err;
  }
}

// err.message, and the temporary file publishFile could not remove (relative to repoDir).
function publishError(err, repoDir) {
  return err.tempFile
    ? `${err.message} (temporary file ${path.relative(repoDir, err.tempFile).split(path.sep).join('/')} was left behind)`
    : err.message;
}
```

`data` is a string or a Buffer. Errors from `lstat`/`realpath`/`stat` before the `try` are thrown as they are.

### 2. The other authoring writes

- `addMcpServer`: line 268 becomes `publishFile(file, out);`, its catch returns `{ error: publishError(err, repoDir) }`.
- `addMarketplaceEntry`: line 384 becomes `publishFile(file, JSON.stringify(obj, null, 2) + '\n');`.
- `createPlugin`'s catch and `movePlugin`'s second catch (around `addMarketplaceEntry`) return
  `{ error: publishError(err, repoDir) }` (still after `removeTree(dir)`). Nothing else changes in them: the
  `plugin.json` of `createPlugin` is a new file in a new folder that the catch removes.
- `lib/share.js` is not changed (its `renameSkill` only rewrites the fresh copy, which a failure removes).

### 3. `lib/rename.js`

Import `publishFile` from `./authoring`. Add `const rel = (root, p) => posix(path.relative(root, p));`.

**Undo steps** become objects `{ run, left }`: `run()` puts one change back; `left()` returns the text that describes
the change when `run` threw. `left()` is called only after every step has run (a path may depend on a later step).

Replace `runUndo` with:

```js
// Puts back what a rename changed (latest first) and builds its error: { error }.
function failure(err, undo, repo) {
  const failed = [];
  for (const step of [...undo].reverse()) {
    try {
      step.run();
    } catch (e) {
      failed.push({ step, e });
    }
  }
  const temp = (e) => (e.tempFile ? [`temporary file ${rel(repo, e.tempFile)} was left behind`] : []);
  const left = [...temp(err), ...failed.flatMap(({ step, e }) => [step.left(), ...temp(e)])];
  return {
    error: left.length === 0
      ? `Rename failed, nothing was changed: ${err.message}`
      : `Rename failed: ${err.message}. Not undone: ${left.join('; ')}.`,
  };
}
```

Both `catch (err)` blocks of `renameItem` and `renamePlugin` become `return failure(err, undo, repo);`
(`repo` is `repoDir || pluginDir` in `renameItem`, `repoDir` in `renamePlugin`).

An undo step is pushed **after** the change returns: a `publishFile` that throws has changed nothing, and a
`fs.renameSync` that throws has moved nothing.

**`writeMarketplace(file, obj)`**: the marketplace is always the last write of a rename, so it returns nothing and
needs no undo step. It removes a `.cursor-plugin` folder it had to create when the write fails:

```js
// Writes marketplace.json, the last write of a rename (nothing after it can fail, so it has no undo step). A folder it
// had to create is removed again when the write fails.
function writeMarketplace(file, obj) {
  const dir = path.dirname(file);
  const madeDir = !exists(dir);
  fs.mkdirSync(dir, { recursive: true });
  try {
    publishFile(file, JSON.stringify(obj, null, 2) + '\n');
  } catch (err) {
    if (madeDir) {
      try {
        fs.rmdirSync(dir);
      } catch {
        // not empty (a temporary file left behind is reported) or gone
      }
    }
    throw err;
  }
}
```

Both callers become `writeMarketplace(market.file, market.obj);` (no `undo.push`).

**`renameItem`, MCP branch**: read each file as bytes and keep them:
`buf = fs.readFileSync(full); text = buf.toString('utf8'); obj = parseJsonc(text);` and push
`{ fileName, full, buf, text, obj }`. The write loop:

```js
publishFile(t.full, jsonc.renameKey(t.text, serverTable(t.obj) ? ['mcpServers'] : [], name, newName));
undo.push({ run: () => publishFile(t.full, t.buf), left: () => `${rel(repo, t.full)} has the server named ${newName}` });
```

**`renameItem`, item branch**:

```js
fs.renameSync(from, to);
undo.push({ run: () => fs.renameSync(to, from), left: () => `${rel(repo, to)} was not moved back to ${rel(repo, from)}` });
const textFile = kind === 'skill' ? path.join(to, 'SKILL.md') : to;
const backFile = kind === 'skill' ? path.join(from, 'SKILL.md') : from; // where it is once the move is undone
const buf = fs.readFileSync(textFile);
const text = buf.toString('utf8');
// stem / next as today
if (next !== text) {
  publishFile(textFile, next);
  undo.push({
    run: () => publishFile(textFile, buf),
    left: () => `${rel(repo, exists(textFile) ? textFile : backFile)} still has the name ${newName}`,
  });
}
```

**`renamePlugin`**:

```js
fs.renameSync(plugin.dir, newDir);
undo.push({
  run: () => fs.renameSync(newDir, plugin.dir),
  left: () => `${rel(repoDir, newDir)} was not moved back to ${rel(repoDir, plugin.dir)}`,
});
if (manifest) {
  // next as today
  const movedManifest = path.join(newDir, '.cursor-plugin', 'plugin.json');
  const buf = fs.readFileSync(movedManifest);
  publishFile(movedManifest, JSON.stringify(next, null, 2) + '\n');
  undo.push({
    run: () => publishFile(movedManifest, buf),
    left: () => `${rel(repoDir, exists(movedManifest) ? movedManifest : manifestFile)} still names ${newName}`,
  });
}
if (market) {
  writeMarketplace(market.file, market.obj);
}
```

Update the file's header comment: "a failure after that puts back what was changed (best effort)" becomes "a failure
after that puts back what was changed, and the error names what could not be put back".

### Exact messages (the user sees them after `Team plugins: `)

- Everything undone: `Rename failed, nothing was changed: <error message>`
- Otherwise: `Rename failed: <error message>. Not undone: <item>; <item>.` with, in this order: the first error's
  temporary file, then for each failed undo step in the order they ran (latest change first) its text and its own
  temporary file:
  - `temporary file <rel> was left behind`
  - `<rel MCP file> has the server named <new>`
  - `<rel to> was not moved back to <rel from>` (item or plugin folder)
  - `<rel text file where it now is> still has the name <new>`
  - `<rel plugin.json where it now is> still names <new>`

## Impact

- `extension.js` Rename command: shows `result.error` as before; the text changes only for a failure after the first
  write. No change.
- `extension.js` callers of `addMcpServer`, `createPlugin`, `movePlugin`: unchanged contract (`{ error }` string), the
  text gains ` (temporary file ... was left behind)` only when a temporary file is left. No change.
- `lib/newRepo.js`, `lib/share.js` and other `writeFileSync` users: not changed.
- Existing tests: no test asserts the error text of a failure after a first write (checked:
  test/rename.test.js failure tests reject before writing; test/live/rename.live.js asserts no error text). The
  successful-rename tests must pass unchanged.

## Not handled

- A crash between two files of one rename: each file is whole, but the set may be half-renamed (say so in
  docs/development.md).
- Other in-place writes (`lib/newRepo.js`, `lib/share.js`, `createItem`'s new file): new files or fresh copies that a
  failure removes, not rewrites of existing data.
- No live scenario: a fault can't be injected into the extension's `lib` from a scenario (docs: replacing a lib export
  from a live scenario has no effect); `test/live/rename.live.js` keeps covering the success path.

## Tests

Injected error everywhere: `const eio = () => Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' });`.
A "short write" mock: capture `const write = fs.writeFileSync;` before mocking, then for a matching path call
`write(file, String(data).slice(0, 5), options)` and throw `eio()`; other paths call `write(file, data, options)`.
Match paths by basename (`path.basename(String(file)).startsWith('mcp.json')` matches `mcp.json` and its temporary
file, not `.mcp.json`). Byte checks compare `fs.readFileSync(f)` Buffers with `assert.deepEqual` (or `.equals`).
"No temporary file" means no entry containing `.tmp-` in the folder(s) concerned.

### test/rename.test.js

**Write this first test before changing `lib/rename.js`, run `node scripts/test.js rename` on the unchanged code and
put the failing assertion's output in your report** (it must fail on the `mcp.json` bytes), then implement.

1. MCP short write (regression): plugin `review` (via `makePlugin`), `.mcp.json` =
   `'{\n  // first\n  "mcpServers": { "b": { "command": "x" } }\n}\n'`, `mcp.json` =
   `'{ "b": { "command": "y" },   "c": {} }  // tail\n'`. Short write on `mcp.json*`. `renameItem(item mcp b, 'z',
   { repoDir: root, record: true })` -> `{ error: 'Rename failed, nothing was changed: EIO: i/o error, write' }`;
   both files byte-identical to the originals; no `.tmp-` in `review/`; no `marketplace.json`.
2. MCP restore fails: same files; short write on `mcp.json*`; `fs.renameSync` mocked to throw `eio()` on the
   **second** rename whose destination basename is `.mcp.json` (the first is the publish). -> `{ error: 'Rename
   failed: EIO: i/o error, write. Not undone: review/.mcp.json has the server named z.' }`; `.mcp.json` parses
   (`parseJsonc`) with server `z` and its comment kept; `mcp.json` byte-identical.
3. Temporary file left: same files; short write on `mcp.json*`; `fs.rmSync` throws `EPERM` for paths whose basename
   starts with `mcp.json.tmp-`. -> error matches
   `/^Rename failed: EIO: i\/o error, write\. Not undone: temporary file review\/mcp\.json\.tmp-\d+-[0-9a-f]{8} was left behind\.$/`;
   `.mcp.json` byte-identical; `mcp.json`'s bytes are the original ones.
4. Skill frontmatter write fails after the move: `listed(root)`, `makePlugin(root, 'review', { skills: ['old'] })`;
   `fs.writeFileSync` throws `eio()` for basename starting with `SKILL.md`. `renameItem(skill old, 'new', record
   true)` -> `Rename failed, nothing was changed: ...`; `review/skills/old/SKILL.md` byte-identical; `review/skills/new`
   absent; `marketplace.json` byte-identical.
5. Item frontmatter restore fails and the move back succeeds: as 4, but the frontmatter publish succeeds and the
   marketplace write throws (writeFileSync on `marketplace.json*` throws), and the restore publish of `SKILL.md`
   fails (second `fs.renameSync` with destination basename `SKILL.md` throws). -> `Rename failed: EIO: i/o error,
   write. Not undone: review/skills/old/SKILL.md still has the name new.`; folder back at `skills/old`, `skills/new`
   absent, its `SKILL.md` says `name: new`.
6. Marketplace write fails with no marketplace before (record true, no root `.cursor-plugin`): `makePlugin(root,
   'review', { skills: ['old'] })`; writeFileSync on `marketplace.json*` throws. -> `Rename failed, nothing was
   changed: ...`; root `.cursor-plugin` absent; `skills/old/SKILL.md` byte-identical; `skills/new` absent.
7. Plugin rename, marketplace publish fails: `listed(root)` but write the marketplace with unusual spacing (e.g.
   `JSON.stringify(obj, null, 4) + '\n\n'`), `review/.cursor-plugin/plugin.json` =
   `'{ "version": "1.0.0",\n "name": "review" }\n'`; `fs.renameSync` throws `eio()` when the destination basename is
   `marketplace.json`. `renamePlugin(review -> audit, record true)` -> `Rename failed, nothing was changed: ...`;
   `review/` present, `audit` absent; plugin.json and marketplace byte-identical; no `.tmp-` in the root or
   `review/.cursor-plugin`.
8. Plugin rename, manifest short write after the move: same fixture; short write on basename starting `plugin.json`.
   -> nothing-changed message; `review/` present, `audit` absent; both files byte-identical.
9. Plugin folder not moved back: as 7, plus `fs.renameSync` throws `eio()` when moving a directory whose basename is
   `audit` back to `review`. -> `Rename failed: EIO: i/o error, write. Not undone: audit was not moved back to
   review.`; `audit/.cursor-plugin/plugin.json` byte-identical to the original (its restore worked).
10. Manifest restore fails, folder moved back: as 7, plus the second `fs.renameSync` with destination basename
    `plugin.json` throws. -> `... Not undone: review/.cursor-plugin/plugin.json still names audit.`; `review/`
    present, `audit` absent; that plugin.json is complete JSON with `name: 'audit'`; marketplace byte-identical.
11. Both fail: 9 and 10 together. -> `... Not undone: audit/.cursor-plugin/plugin.json still names audit; audit was
    not moved back to review.`
12. A link inside the repository stays a link: `shared/mcp.json` (inside root) holds `{ "mcpServers": { "b": {...} } }`;
    `review/mcp.json` is a file symlink to it (skip on `EPERM`). Item built by hand:
    `{ pluginDir, pluginName: 'review', kind: 'mcp', name: 'b', file: path.join(pluginDir, 'mcp.json') }`. Rename to
    `z` succeeds; `fs.lstatSync(review/mcp.json).isSymbolicLink()` is true; `shared/mcp.json` has server `z`.
13. Mode kept (skip on win32): `review/mcp.json` with `fs.chmodSync(..., 0o640)`; rename succeeds;
    `fs.statSync(...).mode & 0o777 === 0o640`.

### test/authoring.test.js

14. `publishFile` creates a missing file and replaces an existing one; afterwards the folder holds only that file.
15. `publishFile` retries: `fs.renameSync` throws `EPERM` on its first two calls, then calls the real function -> the
    new content is there, the mock was called 3 times.
16. `publishFile` gives up: `fs.renameSync` always throws `EPERM` -> throws `EPERM` after 5 calls; original bytes; no
    `.tmp-` left. And a non-retried error (`EIO`) -> 1 call.
17. `publishFile` short write (writeFileSync writes part, throws `EIO`) -> throws `EIO`; original bytes; no `.tmp-`.
18. `publishFile` cannot remove its temporary file (`fs.rmSync` throws) -> thrown error has `tempFile`, an existing
    file beside the target matching `/\.tmp-\d+-[0-9a-f]{8}$/`; `publishError(err, dir)` equals
    `EIO: i/o error, write (temporary file <basename> was left behind)`; `publishError(new Error('x'), dir)` is `x`.
19. `addMcpServer` short write: existing `mcp.json` with a comment; short write on `mcp.json*` -> `{ error: 'EIO: i/o
    error, write' }`; bytes unchanged; no `.tmp-`.
20. `createPlugin` with a marketplace that lists plugins (follow the existing createPlugin tests' fixture);
    `fs.renameSync` throws `eio()` for destination basename `marketplace.json` -> `{ error: 'EIO: i/o error, write' }`;
    marketplace byte-identical; the new plugin folder absent.
21. `movePlugin` with a marketplace that lists plugins (follow the existing movePlugin tests); short write on
    `marketplace.json*` -> error `EIO: i/o error, write`; marketplace byte-identical; destination folder absent; the
    draft still there with its files.

Existing tests that must still pass unchanged: all of test/rename.test.js and test/authoring.test.js.

## Keep in step

- `README.md`, the **Rename** bullet (around line 243): add "If a write fails partway, Rename puts back what it
  changed, and the error names anything it could not put back."
- `docs/development.md`, the authoring paragraph that ends around line 456 (after the `destinationError` sentence):
  "Existing files are rewritten through `authoring.publishFile`: Rename's files and its restores, the MCP file of
  Add MCP server, and the marketplace entry of New plugin and Move to a repository. It writes a temporary file beside
  the file and renames it over it, so a failed write leaves the old bytes. A failed Rename undoes its steps, latest
  first, and its error lists what it could not undo (`Not undone: ...`, paths relative to the repository). A crash
  between two files of one rename can still leave the set half-renamed (each file whole)."
- `docs/code-shape.md`, after the bullet "Add MCP server and Rename edit `mcp.json` as text ..." (around line 264):
  "Rename, Add MCP server and the marketplace entry rewrite existing files with `publishFile` (temporary file and
  rename), never `writeFileSync` in place: a short write in place truncated `mcp.json` with no undo (request 46). It
  follows a link (a rename over the link would replace it with a plain file), keeps the mode off Windows, and retries
  `EPERM`/`EACCES`/`EBUSY` (on Windows a rename over a file another process has open fails, even a Node reader:
  probe, Node 24.22.1, 2026-12-07). Rename pushes an undo step only after its change returns: a publish that throws
  changed nothing."
- `AGENTS.md`, Layout, the `authoring` list: add `publishFile`, `publishError` after `clashError`.

## Commands

```
node --check extension.js
node scripts/test.js rename authoring
node scripts/test.js
biome lint --error-on-warnings extension.js lib scripts test
```

## Hand checks

None: the faults can only be injected in unit tests, and `test/live/rename.live.js` (run by the main agent after
review) covers the success path in Cursor.

## Don't

- No commit. No change outside `lib/rename.js`, `lib/authoring.js`, `test/rename.test.js`, `test/authoring.test.js`,
  `README.md`, `docs/development.md`, `docs/code-shape.md`, `AGENTS.md` without reporting it. Don't edit the request
  or this plan.
- Don't touch `extension.js`, `lib/share.js` or `lib/newRepo.js`.
- Don't run `cursor --install-extension` or launch Cursor; don't run `scripts/live-test.js` (the main agent does).
- Edit with the Edit tool (no `sed -i`: it rewrites line endings).
- Fix any Biome warning (remove an unused parameter, or prefix it with `_`).

## Changes after review

- The line numbers in **Context** are wrong (read from a combined listing): the functions are the ones named, at
  other lines. The working copies are CRLF (`core.autocrlf=true`, `git ls-files --eol`: `i/lf w/crlf`), not LF.
- Test 1 asserts the file bytes before the error text, so that on the old code it fails on the truncated `mcp.json`.
- The plugin-rename test helper is `renameToAudit` (a module-level `rename` was shadowed inside `failRenames`).
- Antigravity review, round 1 (fixed): a temporary file left inside a folder that the undo moved back was reported at
  its old path (`failure` now maps it through the undone move: `moved: { now, back }` on the move steps);
  `err.tempFile` is set only when the temporary file still exists, and nothing is removed on `EEXIST`; leftover paths
  are shown through `authoring.repoRelative` (the repository's real path when the file was reached through a link);
  the temporary file of an existing file is created `0o600` and gets `mode & 0o777`; its removal retries
  (`{ force: true, recursive: true, maxRetries: 5, retryDelay: 10 }`). Tests added for each, for both MCP files
  restored after a marketplace failure, and for a skill whose restore and move back both fail. Declined: an empty
  `.cursor-plugin` folder left silently when its removal fails (untracked by git, read by nothing), and dot-prefixed
  temporary names (a leftover is reported; a transient one is gone at the next sync).
- Antigravity review, round 2: every fix complete, the declined reasons accepted; one nit declined (remapping a leftover reached through a link inside a folder moved back, under a linked or 8.3 repository path: four conditions at once, and only the message's path would be off).
