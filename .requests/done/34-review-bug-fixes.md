# 34. Review bug fixes (localized git, frontmatter, wizard re-entry, and quick P3s)

From `03-bugs.md` (P2 items 5–7 and P3 items 8–15, verified against `1.0.1`). Grouped into the three P2 functional bugs worth fixing before new features, plus the small standalone P3 edge-case fixes.

## P2 — Worth fixing before new features

### 1. Localized `git` output breaks error classification and push cleanup reporting

In `lib/git.js:71`, `makeGit` sets `GIT_TERMINAL_PROMPT: '0'` and `GCM_INTERACTIVE: 'never'`, but omits `LC_ALL: 'C'` (and `LANG: 'C'`). `lib/remoteErrors.js`, `lib/contribute.js`, and `lib/sync.js` match English Git output. Under localized Git builds, error classification falls through to generic failures and `pushToBranch` loses the list of paths that blocked `reset --keep` (though `reset --keep` itself still refuses safely).

Expected outcome. `makeGit` forces the `C` locale (`LC_ALL: 'C'`, `LANG: 'C'`) so Git messages parsed by the extension are always English regardless of the user's system locale.

### 2. `frontmatterField` diverges from `splitFrontmatter`

In `lib/catalog.js:52-98`, `frontmatterField` requires exact `---\n` (line 54) and `line === '---'` (line 60), whereas `lib/checks.js` (`splitFrontmatter`) allows trailing spaces after `---` and lone `\r` newlines. A closing `---   ` causes `frontmatterField` to scan into the markdown body (reading body lines as `description`). Plain scalars also keep inline `# comment` text (unlike `lintFrontmatter` and `lib/context.js`), polluting names and descriptions.

Note: pairs naturally with `04-architecture.md` #3 (unifying `splitFrontmatter` and `frontmatterField` in `lib/frontmatter.js`) and `05-code-smells.md` #1 (reusing one frontmatter parse during catalog reads).

Expected outcome. `frontmatterField` and `splitFrontmatter` agree on frontmatter delimiters (including trailing spaces and lone `\r`) and plain-scalar `# comment` handling.

### 3. `Create team repository` wizard non-reentrancy

In `extension.js:3326` and `extension.js:3916-3940`, invoking `Create team repository` while another run is already open causes shared cleanup in `finally` (`readonlyFiles.clear()`, `closeScratchTabs`) to clear the active run's read-only guard and close its tabs, and `makeStaging` uses `${Date.now()}-${process.pid}` without a counter/random suffix.

Expected outcome. The command guards against concurrent re-entry (ignoring or focusing the active run cleanly without disturbing its state), and `makeStaging` includes a unique counter or random suffix so two staging directories can never collide.

## P3 — Quick edge-case and correctness fixes

### 4. Missing `extensions.json` unpack crash in developer helper

In `scripts/live_check.py:182-201`, `installed()` returns `(None, None)` at line 186 instead of a 3-tuple `(None, None, None)`, causing `v, folder, when = installed(...)` at line 201 to raise `ValueError`.

### 5. Post-rebase `git diff -z` trims stdout and ignores exit code

In `lib/sync.js:795-802`, `git(['diff', '--name-only', '--diff-filter=U', '-z'], managedRepo)` omits `{ trim: false }` (mangling a leading space in the first reported unmerged filename) and does not check `unmerged.code !== 0`. Fix both together.

### 6. Containment checks reject valid `..foo` names

In `extension.js:1403` and `extension.js:1585`, `rel.startsWith('..')` falsely rejects files or folders legitimately named `..foo` inside the root. (`lib/catalog.js:102-105` and `lib/materialize.js` already handle this.) Use the component-boundary check from `lib/hooks.js` (`rel !== '..' && !rel.startsWith('..' + path.sep)`).

### 7. Uncaught `fs.statSync` TOCTOU race in new-repository scan

In `lib/newRepo.js:508`, `if (fs.existsSync(file) && fs.statSync(file).isFile())` sits outside `try/catch`. Deletion between the two calls throws and aborts the scan instead of recording an entry in `errors`.

### 8. Fixed temp filename in `writeState`

In `lib/sync.js:383-392`, `writeState` writes to `${stateFile}.tmp` rather than a unique per-write temp filename (unlike `writeManifest` and `writeSeen`). Concurrent writers can collide and lose a sync-status update.

### 9. Case-sensitive and boundary-unsafe `startsWith(filteredRoot)`

In `extension.js:686-687` (`filteredHolders`) and `extension.js:1681` (`updateStatus`), `p.startsWith(filteredRoot)` checks containment without a path separator boundary or Windows case folding.

### 10. Unhandled promise rejections in notification callbacks

Fire-and-forget notification `.then(...)` chains in `extension.js` (lines `565`, `623`, `648`, `964`, `1486`, `1504`, `4136`, `4749`, `4770`) lack `.catch()` / rejection handlers if a button action throws or rejects.

### 11. BOM inconsistency when reading committed `marketplace.json`

In `lib/updates.js:590`, `JSON.parse(market.stdout)` does not strip a UTF-8 BOM, whereas `lib/catalog.js` strips BOMs when reading `marketplace.json`, causing committed BOM-prefixed manifests to lose rename evidence in update tracking.

## Acceptance

- Focused regression tests cover each fix in `lib/` and `scripts/live_check_test.py` (locale env in `lib/git.js`, frontmatter delimiter and `#` comment parity, `live_check.py` missing `extensions.json`, post-rebase `git diff -z` untrimmed leading space and non-zero exit, `newRepo` scan missing-file race, `writeState` unique temp file, `updates` BOM-prefixed committed `marketplace.json`).
- `node --check extension.js`, `node scripts/test.js`, `python scripts/live_check_test.py`, and Biome lint pass on Windows and Linux.
