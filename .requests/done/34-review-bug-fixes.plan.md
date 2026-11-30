# Plan: 34 — Review bug fixes (localized git, frontmatter, wizard re-entry, and quick P3s)

## Context
- Repo: `cursor-team-plugins`
- Request file: `.requests/34-review-bug-fixes.md` (plus `04-architecture.md` #3: extracting shared `lib/frontmatter.js`, approved by user)
- Workflow notes: `.claude/implement.md`
- Version: `1.0.1` (unchanged on the request branch; bumped on `main` at release time)
- Files involved:
  - `lib/frontmatter.js` (new: `splitFrontmatter`, `stripComment`, `frontmatterField`, `frontmatterDescription`)
  - `lib/git.js` (`makeGit`, line 71)
  - `lib/catalog.js` (`frontmatterField` lines 52–100, callers at lines 256–280, 455, exports line 790)
  - `lib/checks.js` (`stripComment` lines 25–28, `splitFrontmatter` lines 309–325, `checkItemText` line 350, exports line 537)
  - `lib/context.js` (`globsOf` line 71, `itemContext` line 113)
  - `lib/outside.js` (imports line 6, callers lines 98–111, 270–273)
  - `lib/sync.js` (`writeState` lines 383–392, post-rebase `git diff -z` lines 795–802)
  - `lib/newRepo.js` (`scan` `.cursor/mcp.json` check, line 508)
  - `lib/updates.js` (`readGitData` `marketplace.json` parse, line 590)
  - `scripts/live_check.py` (`installed`, lines 182–193)
  - `extension.js` (`showRemoteError` line 565, `notifyAfterSync` lines 623 & 648, `filteredHolders` lines 686–688, `changesUnreadable` line 964, `updateDiagnostics` line 1403, `updateConflicts` lines 1486 & 1504, `startCopyWatcher` line 1585, `updateStatus` line 1681, `makeStaging` lines 3326–3363, `createTeamRepositoryCommand` lines 3915–3937, `createRepositoryFlow` closing callback line 4136, `reportContribute` lines 4749 & 4770)

## Measured facts (don't measure them again)
- **Git locale (2026-11-30, Windows Git):** `execFileSync('git', ['status', '--invalid-flag'], { env: { ...process.env, LANG: 'C', LC_ALL: 'C', LANGUAGE: 'fr' } })` outputs English `error: unknown option \`invalid-flag'`.
- **Cursor's `gray-matter` 4.0.3 (2026-11-30, `$LOCALAPPDATA/Programs/cursor/resources/app/node_modules/gray-matter`):**
  - `"---\nname: a # comment\n---\nbody"` → `{"name":"a"}`
  - `"---\nname: a\n---   \nbody\ndescription: leaked"` → `{"name":"a"}`
  - `"---   \nname: a\n---\nbody"` → `{"name":"a"}`
  - `"---\nname: a#b # c\n---\nbody"` → `{"name":"a#b"}` (`#` without preceding space/tab is not a comment)
  - `"---\ndescription: > # comment\n  hello # not comment\n---\nbody"` → `{"description":"hello # not comment\n"}`
  - `"---\ndescription: \"foo # bar\" # comment\n---\nbody"` → `{"description":"foo # bar"}`
  - `"---\ndescription: 'foo # bar' # comment\n---\nbody"` → `{"description":"foo # bar"}`
  - `"---\ndescription: # comment only\n---\nbody"` → `{"description":null}` (`''` in `frontmatterField`)
  - `"---\ndescription: a\n  b # c\n  # d\n---\nbody"` → `{"description":"a b"}`
  - `"---\nname: x\n"` (unclosed) → `{"name":"x"}`
- **`scripts/package.js`:** `filesOf('lib')` automatically packages every file in `lib/`, so `lib/frontmatter.js` is packaged with no change to `scripts/package.js`.
- **`extension.js` helpers:** `insideFolded(root, p)` (line 3319) and `samePath(a, b)` already exist in `extension.js`. `inside` is already imported from `lib/catalog.js`.
- **`lib/sync.js` `logged(run, log)`:** forwards `(args, cwd, timeoutMs, opts)` to `run`, so `git(['diff', ...], managedRepo, undefined, { trim: false })` works directly inside `syncLocked`.

## Design

### 1. Localized `git` output (`lib/git.js`)
In `makeGit` (`lib/git.js:71`), set `LC_ALL: 'C'` and `LANG: 'C'` in the spawned `env`:
```js
env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C', LANG: 'C' },
```

### 2. Shared `lib/frontmatter.js` and `frontmatterField` parity (`04-architecture.md` #3)
Create `lib/frontmatter.js` (pure, zero `vscode` or other `lib/` dependencies) exporting:
- `splitFrontmatter(text)`: moved verbatim from `lib/checks.js:309–325`. Strips UTF-8 BOM, normalizes `\r\n` and lone `\r` to `\n`, requires opening `---` (not `----`), closes on the first line matching `line.startsWith('---')`, returns `{ frontmatter: null | { lines, closed }, body }`.
- `stripComment(text)`: moved from `lib/checks.js:25–28`: cuts at the first `/[ \t]#/` and calls `.trimEnd()`.
- `frontmatterField(text, key)`:
  1. Call `const { frontmatter } = splitFrontmatter(text); if (!frontmatter) return ''; const lines = frontmatter.lines;`
  2. Scan `lines` for `const m = new RegExp(\`^${key}:\\s*(.*)$\`).exec(line);` (same key match as before).
  3. Collect continuation lines `more` while `j < lines.length && (l.trim() === '' || l[0] === ' ' || l[0] === '\t')`. (No `l !== '---'` check needed because `splitFrontmatter` already stopped at the closing delimiter.)
  4. Let `v = m[1].trim()`.
  5. **Block scalars (`|` or `>`):** Let `header = stripComment(v)`. If `/^[|>][1-9+-]{0,2}$/.test(header)`:
     - Drop trailing blank lines from `more`; if empty, return `''`.
     - Compute `indent` of the first non-blank line in `more`, strip `Math.min(indent, lead(l))` from each non-blank line, join with `\n` for `|` or `fold(block)` for `>`, `.trimEnd()`. (Never strip `#` inside block scalar bodies.)
  6. **Quoted scalars (`"` or `'`):** If `v[0] === '"' || v[0] === "'"`:
     - Scan from index `1` for the matching closing quote `q` on the same line: for `"`, skip escaped characters (`\\` advances by 2); for `'`, skip doubled `''` (advances by 2).
     - When the closing quote is found at index `c`, if `/^[ \t]*(#.*)?$/.test(v.slice(c + 1))`, return `v.slice(1, c)`.
     - Otherwise (unclosed or multi-line quote), keep the existing fallback: return `v`.
  7. **Plain scalars:**
     - If `v[0] === '#'`, return `''` (comment-only value; do not read `more`).
     - Let `first = stripComment(v)` and `ended = /[ \t]#/.test(v)`.
     - Build `parts = [first]`. For each `l` of `more`:
       - If `ended`, break.
       - If `/^[ \t]*#/.test(l)`, break (comment-only continuation line ends the plain scalar).
       - If `l.trim() === ''`, push `''`.
       - Else push `stripComment(l.trim())`; if `/[ \t]#/.test(l)`, set `ended = true`.
     - Return `fold(parts).trimEnd()`.
- `frontmatterDescription`: `(text) => frontmatterField(text, 'description')`.

Wire existing modules to `lib/frontmatter.js`:
- `lib/checks.js`: require `{ splitFrontmatter, stripComment, frontmatterField: defaultFrontmatterField }` from `./frontmatter`; remove local `splitFrontmatter` and `stripComment` definitions; keep `splitFrontmatter` in `module.exports`; default the 4th parameter of `checkItemText(kind, text, file, frontmatterField = defaultFrontmatterField)` so callers need not pass it while existing tests passing it continue to work.
- `lib/context.js`: require `{ frontmatterField: defaultFrontmatterField }` from `./frontmatter`; default `frontmatterField = defaultFrontmatterField` in `itemContext(kind, text, frontmatterField = defaultFrontmatterField)` and `globsOf`.
- `lib/catalog.js`: require `{ splitFrontmatter, frontmatterField, frontmatterDescription }` from `./frontmatter`; remove local `fold`, `frontmatterField`, `frontmatterDescription`; keep `frontmatterField` and `frontmatterDescription` in `module.exports`; simplify `checks.checkItemText(kind, text, file)` and `itemContext(kind, text)` calls (and `splitFrontmatter(text)` at line 266).
- `lib/outside.js`: require `{ splitFrontmatter, frontmatterField }` from `./frontmatter` (still keeping `{ inside }` from `./catalog`); simplify `itemContext(kind, text)`.

### 3. `Create team repository` wizard non-reentrancy (`extension.js`)
- Add module-level state near `makeStaging` / `createTeamRepositoryCommand`:
  - `let stagingSeq = 0;`
  - `let createRepoActive = false;`
- In `makeStaging()` (`extension.js:3348`): change `${Date.now()}-${process.pid}` to `${Date.now()}-${process.pid}-${++stagingSeq}`.
- In `createTeamRepositoryCommand()` (`extension.js:3915–3937`):
  - At the very start of `createTeamRepositoryCommand()`:
    ```js
    if (createRepoActive) {
      notify('showInformationMessage', 'Team plugins: Create team repository is already open.');
      return undefined;
    }
    createRepoActive = true;
    ```
  - Wrap the body (including `newRepo.gitReady` and `makeStaging`) in `try { ... } finally { createRepoActive = false; }` (keeping the inner `staging` cleanup `finally` as is, and resetting `createRepoActive = false` before invoking `closing()` so the wizard is no longer considered open once staging is torn down and only the closing notification remains).
  - Double-check: `staging` is created inside `try`, so if `gitReady` returns `!ready.ok`, `createRepoActive` is still reset to `false` in `finally`.

### 4. Missing `extensions.json` unpack crash (`scripts/live_check.py`)
In `installed(ext_root, ext_id)` (`scripts/live_check.py:182–193`):
- Update docstring to `"""(version, folder, when) of the extension as Cursor's extensions.json records it, else (None, None, None)."""`.
- Line 186: change `return None, None` to `return None, None, None`.

### 5. Post-rebase `git diff -z` (`lib/sync.js:795–802`)
```js
const unmerged = await git(['diff', '--name-only', '--diff-filter=U', '-z'], managedRepo, undefined, { trim: false });
if (unmerged.code !== 0) {
  return { kind: 'error', message: `git diff failed: ${unmerged.stderr}` };
}
const left = unmerged.stdout.split('\0').filter((n) => n !== '');
```

### 6. Containment checks rejecting `..foo` (`extension.js:1403, 1585`)
- `updateDiagnostics` (`extension.js:1403`):
  ```js
  const rel = path.relative(plugin.dir, file);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    continue;
  }
  ```
- `startCopyWatcher` (`extension.js:1585`):
  ```js
  const rel = path.relative(e.copyRoot, uri.fsPath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  ```

### 7. `fs.statSync` TOCTOU race in `newRepo.scan` (`lib/newRepo.js:508`)
Replace:
```js
if (fs.existsSync(file) && fs.statSync(file).isFile()) {
```
with:
```js
let stat = null;
try {
  stat = fs.statSync(file);
} catch (err) {
  if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
    errors.push({ file, message: err.code || 'unreadable' });
  }
}
if (stat && stat.isFile()) {
```
This eliminates the `existsSync` → `statSync` TOCTOU window entirely: a missing file (`ENOENT`/`ENOTDIR`) is silently skipped, any other stat error is recorded in `errors` without aborting `scan`, and a disappearance before `readFileSync` is already caught by the existing `try/catch` and recorded in `errors`.

### 8. Unique temp filename in `writeState` (`lib/sync.js:383–392`)
`crypto` is already required in `lib/sync.js` (verify; require it if not). Update `writeState`:
```js
function writeState(stateFile, result) {
  let tmp;
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    tmp = `${stateFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify({ ...result, at: new Date().toISOString() }));
    fs.renameSync(tmp, stateFile);
  } catch {
    if (tmp) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // ignored
      }
    }
    // the state file is informative only
  }
}
```
Export `writeState` (or test it via `syncManaged` / direct export — exporting `writeState` on `lib/sync.js` makes direct unit testing clean and straightforward).

### 9. Boundary-safe, case-folded `filteredRoot` check (`extension.js:686–688, 1681`)
Define a small helper `isFilteredPath(filteredRoot, p)` (or inline using existing `insideFolded` and `samePath`):
```js
const isFilteredPath = (filteredRoot, p) => insideFolded(filteredRoot, p) && !samePath(filteredRoot, p);
```
Use it in:
- `filteredHolders(filteredRoot, registeredPaths)` (`extension.js:687`): `registeredPaths.filter((p) => isFilteredPath(filteredRoot, p)).map((p) => path.dirname(p))`
- `updateStatus()` (`extension.js:1681`): `([name, p]) => name + (isFilteredPath(filteredRoot, p) ? ' (partial)' : '')`

### 10. Unhandled promise rejections in notification callbacks (`extension.js`)
Attach `.then(undefined, (err) => log(...))` (matching the existing convention in `extension.js:879, 1136, 1367, 2701, 2931, 3040, 3253, 3302, 5009`) to all 9 notification chains, and `return` the `vscode.commands.executeCommand(...)` calls inside the callbacks so command rejections are caught:
1. `showRemoteError` (~line 565): `.then(undefined, (err) => log(\`remote error action failed: ${err.message}\`))`
2. `notifyAfterSync` cloned (~line 623): `return vscode.commands.executeCommand(VIEW_COMMAND);` + `.then(undefined, (err) => log(\`cannot open Team Plugins view: ${err.message}\`))`
3. `notifyAfterSync` conflict (~line 648): `return vscode.commands.executeCommand(...)` for all three branches + `.then(undefined, (err) => log(\`conflict action failed: ${err.message}\`))`
4. `changesUnreadable` (~line 964): `.then(undefined, (err) => log(\`cannot open log: ${err.message}\`))`
5. `updateConflicts` single (~line 1486): `.then(undefined, (err) => log(\`conflict action failed: ${err.message}\`))`
6. `updateConflicts` multiple (~line 1504): `.then(undefined, (err) => log(\`cannot open Team Plugins view: ${err.message}\`))`
7. `createRepositoryFlow` closing callback (~line 4136): `.then(undefined, (err) => log(\`replace originals failed: ${err.message}\`))`
8. `reportContribute` pushed-to-branch (~line 4749): `.then(undefined, (err) => log(\`branch action failed: ${err.message}\`))`
9. `reportContribute` conflict (~line 4770): `return vscode.commands.executeCommand(...)` for both branches + `.then(undefined, (err) => log(\`conflict action failed: ${err.message}\`))`

### 11. BOM in committed `marketplace.json` (`lib/updates.js:590`)
In `readGitData` (`lib/updates.js:590`):
```js
const value = JSON.parse(market.stdout.replace(/^\uFEFF/, ''))?.renamed;
```

## Impact
- `lib/catalog.js`, `lib/checks.js`, `lib/context.js`, `lib/outside.js`: all still export the same public functions (`catalog.frontmatterField`, `catalog.frontmatterDescription`, `checks.splitFrontmatter`, `checks.checkItemText`, `context.itemContext`), so no external callers or existing tests break.
- `test/authoring.test.js`, `test/catalog.test.js`, `test/checks.test.js`, `test/context.test.js`: existing tests keep working; new tests in `test/frontmatter.test.js` (or `test/catalog.test.js`) cover the new module and edge cases.
- `test/live/create-repo.live.js`: awaits `createTeamRepository` sequentially (lines 197, 277, 295); `createRepoActive` is reset in `finally` before returning `closing()`, so sequential runs work identically.

## Not handled
- `05-code-smells.md` #1 (reusing one frontmatter parse per file during catalog reads): separate optimization, left out of this bug-fix request.
- IPv6 URL normalization (`03-bugs.md` remaining open item #1): stays open in `.reviews/03-bugs.md`.
- No user-facing settings, commands, or UI copy changes in `README.md` or `docs/development.md`.

## Tests
Add focused regression tests for each fix:
1. `test/git.test.js`:
   - `makeGit` forces `LC_ALL=C` and `LANG=C` in the child environment even when the parent process has localized `LC_ALL`/`LANG` (use the existing `fake = makeGit(process.execPath)` to print `JSON.stringify({ LC_ALL: process.env.LC_ALL, LANG: process.env.LANG })`).
2. `test/frontmatter.test.js` (new) or `test/catalog.test.js`:
   - Closing delimiter with trailing spaces (`---\nname: a\n---   \nbody\ndescription: leaked`) → `frontmatterField(..., 'description') === ''`, `frontmatterField(..., 'name') === 'a'`.
   - Opening delimiter with trailing spaces (`---   \nname: a\n---\nbody`) → `'a'`.
   - Lone `\r` line endings (`---\rname: a\r---\rbody`) → `'a'`.
   - Plain scalar inline `# comment` (`name: a # comment` → `'a'`, `name: a#b # c` → `'a#b'`, `description: # comment only` → `''`).
   - Plain scalar multi-line continuation with `# comment` (`description: a\n  b # c\n  # d` → `'a b'`).
   - Block scalar with header `# comment` and literal `#` in body (`description: > # comment\n  hello # not comment` → `'hello # not comment'`).
   - Quoted scalar with `#` inside and `# comment` after closing quote (`description: "foo # bar" # comment` → `'foo # bar'`, `description: 'foo # bar' # comment` → `'foo # bar'`).
   - `checkItemText` and `itemContext` work without passing a `frontmatterField` callback.
3. `scripts/live_check_test.py`:
   - Add test class/method checking `live_check.installed(empty_dir, "x.y") == (None, None, None)` when `extensions.json` does not exist, and `print_installed` does not raise `ValueError`.
4. `test/sync.test.js`:
   - Post-rebase `git diff --name-only --diff-filter=U -z`:
     - Uses `{ trim: false }` so a leading space in the first unmerged filename (e.g. `' lead.md\0other.md\0'`) is preserved in the error message (`conflict markers left in  lead.md, other.md: ...`).
     - Non-zero exit code from `git diff` returns `{ kind: 'error', message: 'git diff failed: ...' }` instead of succeeding as `updated`.
     (Test with a wrapped/mocked `run` passed to `syncManaged` that delegates to real git except for the post-rebase `diff` call.)
   - `writeState`:
     - Writes valid JSON with `at` timestamp, uses a unique per-write temp filename (never `${stateFile}.tmp`, verified by pre-creating a directory or read-only blocker at `${stateFile}.tmp` or intercepting/checking leftover files), and leaves no `.tmp-*` files behind on success or failure.
5. `test/newRepo.test.js`:
   - `scan`: when `.cursor/mcp.json` throws an unexpected `statSync` error (e.g. simulated via monkey-patching `fs.statSync` or a test stub restored in `finally`), `scan` does not throw and records `{ file, message }` in `errors`; when `.cursor/mcp.json` is absent (`ENOENT`), `scan` records no error.
6. `test/updates.test.js`:
   - `readGitData`: committed `marketplace.json` with a leading UTF-8 BOM (`\uFEFF`) still parses `renamed` and supplies rename evidence.

## Keep in step
- `AGENTS.md`: add `frontmatter` (`splitFrontmatter`, `stripComment`, `frontmatterField`, `frontmatterDescription`) to the `lib/` layout list (keep file under 24,000 bytes).
- `docs/code-shape.md`: update the non-interactive git bullet (around line 140) to mention `LC_ALL=C`, `LANG=C` so English git output is parsed regardless of locale.
- `.reviews/04-architecture.md`: note that item #3 (`lib/frontmatter.js`) is resolved in `34-review-bug-fixes.md`.
- No changes to `README.md`, `docs/development.md`, or `package.json`.

## Commands
```
node --check extension.js
node scripts/test.js
python scripts/live_check_test.py
biome lint --error-on-warnings extension.js lib scripts test
node scripts/live-test.js
```

## Hand checks
None: all 11 fixes are unit-testable bug fixes or internal guards (locale env, frontmatter parsing, re-entry flag, `live_check.py` tuple, `sync.js` diff/temp file, path boundary checks, TOCTOU guard, promise rejection logging, BOM stripping) with no new UI layout or Remote-SSH-only behaviour that isolated tests cannot cover. No new live scenario is added because `test/live/create-repo.live.js` already exercises `createTeamRepository` end-to-end and the rest are pure unit regressions.

## Don't
- Never commit, push, merge, or bump `package.json` version.
- Never edit `.requests/34-review-bug-fixes.md`, `.requests/34-review-bug-fixes.plan.md`, or `.reviews/03-bugs.md`.
- Never run `cursor --install-extension` or launch the user's own Cursor.
- Never add npm dependencies, TypeScript, or a bundler.
- Never leave Biome lint warnings (fix unused parameters or prefix with `_`).
- Do not edit files outside the listed scope without reporting it.

## Changes after review
- Dropped the `.then(undefined, ...)` on `createRepositoryFlow`'s closing callback (`extension.js`) so rejections from `replaceOriginals` still propagate to `reg`'s error handler and show an error dialog.
- Updated `frontmatterField` (`lib/frontmatter.js`) so a comment-only first line (`key: # comment`) continues reading indented plain-scalar lines below it (matching Cursor's `gray-matter`), and updated `test/frontmatter.test.js` accordingly.
- Updated the `Create team repository` re-entry notice (`extension.js`) to mention the notification centre.
- Added `writeState` to the `sync` export list in `AGENTS.md` and updated `.reviews/03-bugs.md` to say "fixed in `34-review-bug-fixes.md`".
