# Plan: 36. Repeated synchronous work

## Context

- Repository: `cursor-team-plugins`
- Request: `36-repeated-synchronous-work.md`
- Workflow notes: `.claude/implement.md`
- Version: `1.0.3` (unchanged on the request branch; version bumps happen on `main` at release)
- Files and functions involved:
  - `lib/frontmatter.js`: `frontmatterField` (lines 50-132), exports (lines 136-141)
  - `lib/checks.js`: `checkItemText` (lines 325-371), exports (lines 511-522)
  - `lib/context.js`: `globsOf` (lines 72-107), `itemContext` (lines 113-157)
  - `lib/catalog.js`: `readText` (lines 177-183), `itemChild` (lines 186-204), `markDuplicates` (lines 209-226), `readChildren` (lines 352-653, especially root `SKILL.md` at lines 404-413 and 450-459), `readCatalog` (lines 730-890), exports (lines 892-904)
  - `lib/authoring.js`: `placePlugin` (lines 350-375, collision check at line 371)
  - `lib/rename.js`: `renamePlugin` (lines 300-421, collision check at line 340)
  - `lib/outside.js`: `classifyText` (lines 90-112), `itemRow` (lines 114-124), `pluginItemRow` (lines 498-544), `teamKey` (lines 682-696)
  - `AGENTS.md`: Layout entries for `frontmatter`, `catalog`, `checks` (lines 23-32)
  - Tests: `test/frontmatter.test.js`, `test/checks.test.js`, `test/context.test.js`, `test/catalog.test.js`, `test/authoring.test.js`, `test/rename.test.js`, `test/outside.test.js`

## Measured facts (don't measure them again)

- Baseline benchmark on a synthetic 10-plugin, 400-item catalog (15 skills, 15 globbed rules, 5 commands, 5 agents per plugin) + 5 local external plugins (200 items) on Node 24.22.1 / Windows (average of 20 runs after warmup):
  - `catalog.readCatalog(repo)`: `137.5 ms`, `432` `fs.readFileSync` calls (400 items + 3x per `plugin.json` + 2x `marketplace.json`).
  - `outside.scan([], home, false)`: `129.04 ms`, `416` `fs.readFileSync` calls (each of the 200 external plugin items is read twice: once in `catalog.readPlugin` -> `itemChild` and again in `outside.js` -> `pluginItemRow`).
- `lib/repos.js` `mergeCatalogs` (line 402) copies children via `{ ...c, id: ... }`, so any property on `child` (such as `child.meta`) is preserved on merged catalog children.
- No existing test asserts `deepEqual` on full `child` objects from `readCatalog` or `readPlugin`.
- `extension.js` and `lib/` never `JSON.stringify` catalog `child` objects.

## Design

### 1. Lightweight plugin-name collision checks (`lib/catalog.js`, `lib/authoring.js`, `lib/rename.js`)

In `lib/catalog.js`:
- Extract candidate discovery into a shared internal helper `discoverCandidates(repoDir, repoProblem)` (or similar):
  - If `!repoDir || !isDir(repoDir)`, return `{ root: '', name: '', renamed: {}, candidates: [] }` (handling the missing folder case in `readCatalog` exactly as today).
  - Resolve `root = path.resolve(repoDir)`.
  - Check `marketplaceFile = path.join(root, '.cursor-plugin', 'marketplace.json')`.
  - When `isFile(marketplaceFile)`:
    - Parse with `readJson(marketplaceFile)` (with `stripBom`). In `readCatalog`, also run `checks.checkJsonText` and collect `name`, `renamed`, `warnings`, `problems` identically to today.
    - Compute `root0 = market && market.metadata && typeof market.metadata.pluginRoot === 'string' && market.metadata.pluginRoot ? path.join(root, market.metadata.pluginRoot) : root`.
    - If `market && market.plugins === undefined`, leave `candidates = null` (fall back to folder scan).
    - Else if `!market || !Array.isArray(market.plugins)`, set `candidates = []` (no fallback to folder scan).
    - Else iterate `market.plugins`, resolve `folder` from string `e.source` or `e.source.path`, skip entries that are unsupported, outside `root` (`!inside(root, folder)`), or not an existing directory (`!isDir(folder)`), and push `{ folder, entry: e }`.
    - On JSON parse/read error, leave `candidates = null` (fall back to folder scan).
  - If `candidates === null`, scan top-level directories:
    `sortedNames(root, (e) => e.isDirectory() && !e.name.startsWith('.')).map((n) => path.join(root, n)).filter((f) => isFile(path.join(f, '.cursor-plugin', 'plugin.json'))).map((folder) => ({ folder, entry: {} }))`.
- Export `listPluginNames(repoDir)` from `lib/catalog.js`:
  - Returns `[]` if `!repoDir || !isDir(repoDir)`.
  - Uses the shared candidate discovery helper (without running `checkJsonText`, `manifestOptions`, `readChildren`, `readHooks`, or `readScripts`).
  - For each `{ folder, entry }` of `candidates`:
    - Reads `manifest` from `path.join(folder, '.cursor-plugin', 'plugin.json')` if `isFile` (catching parse/read errors to `{}`), without reading any item files.
    - Computes `pluginName = str(manifest.name) || str(entry.name) || path.basename(folder)`.
    - Deduplicates via a `Set` in discovery order and returns `[...taken]`.
  - Exact invariant: for any repository, `listPluginNames(repoDir)` returns the exact same array of names as `readCatalog(repoDir).plugins.map((p) => p.name)`.
- In `lib/authoring.js`:
  - Import `listPluginNames` instead of `readCatalog` from `./catalog`.
  - In `placePlugin` (line 371), replace `readCatalog(repoDir).plugins.some((p) => p.name === name)` with `listPluginNames(repoDir).includes(name)`. Keep the existing `listed` check (`location.marketplace && location.marketplace.obj.plugins.some((e) => e && e.name === name)`) untouched, because `listed` also catches marketplace entries whose folder does not exist on disk.
- In `lib/rename.js`:
  - Import `listPluginNames` instead of `readCatalog` from `./catalog`.
  - In `renamePlugin` (line 340), replace `readCatalog(repoDir).plugins.some((p) => p.name === newName)` with `listPluginNames(repoDir).includes(newName)`. Keep the existing `listed` check untouched.

### 2. Single frontmatter parse per item (`lib/frontmatter.js`, `lib/checks.js`, `lib/context.js`, `lib/catalog.js`)

In `lib/frontmatter.js`:
- Extract `frontmatterFieldFromLines(lines, key)` containing the line-scanning logic currently in `frontmatterField` (lines 55-131 of `lib/frontmatter.js`). If `!Array.isArray(lines)` or `lines.length === 0`, return `''`.
- Keep `frontmatterField(text, key)` as:
  ```js
  function frontmatterField(text, key) {
    const { frontmatter } = splitFrontmatter(text);
    return frontmatter ? frontmatterFieldFromLines(frontmatter.lines, key) : '';
  }
  ```
- Export `frontmatterFieldFromLines` alongside `splitFrontmatter`, `stripComment`, `frontmatterField`, `frontmatterDescription`.

In `lib/checks.js`:
- Import `frontmatterFieldFromLines` from `./frontmatter`.
- Add and export `parseItemFrontmatter(text)`:
  ```js
  function parseItemFrontmatter(text) {
    const fm = splitFrontmatter(text);
    const lint = fm.frontmatter ? lintFrontmatter(fm.frontmatter.lines) : null;
    return { fm, lint };
  }
  ```
- Update `checkItemText(kind, text, file, frontmatterFieldOrParsed = defaultFrontmatterField)`:
  - Backward-compatible 4th parameter:
    - If `typeof frontmatterFieldOrParsed === 'function'`, treat it as a custom `frontmatterField` callback (`customField = frontmatterFieldOrParsed`, `parsed = null`).
    - If `frontmatterFieldOrParsed && typeof frontmatterFieldOrParsed === 'object'`, treat it as `parsed` (`{ fm, lint, description }`) and `customField = null`.
    - Otherwise `parsed = null`, `customField = null`.
  - Use `const fm = parsed ? parsed.fm : splitFrontmatter(text);`.
  - When `fm.frontmatter` is truthy, use `r = parsed ? parsed.lint : lintFrontmatter(fm.frontmatter.lines);`.
  - For the description check (lines 353-366):
    - Compute `desc`:
      - If `parsed && parsed.description !== undefined`, use `parsed.description`.
      - Else if `customField && customField !== defaultFrontmatterField`, use `customField(text, 'description')`.
      - Else use `fm.frontmatter ? frontmatterFieldFromLines(fm.frontmatter.lines, 'description') : ''`.
    - Check `desc.trim() === ''` in place of `frontmatterField(text, 'description').trim() === ''`.
  - Behavior is 100% identical to before for all valid and invalid inputs.

In `lib/context.js`:
- Import `frontmatterFieldFromLines` from `./frontmatter`.
- Update `globsOf(entry, lines, text, customField)`:
  - For `plain`/`quoted`/`block`: use `customField ? customField(text, 'globs') : frontmatterFieldFromLines(lines, 'globs')` instead of re-splitting `text`.
- Update `itemContext(kind, text, frontmatterFieldOrParsed = defaultFrontmatterField)`:
  - Same backward-compatible parameter handling as `checkItemText`:
    - Function -> `customField = frontmatterFieldOrParsed === defaultFrontmatterField ? null : frontmatterFieldOrParsed`, `parsed = null`.
    - Non-null object -> `parsed = frontmatterFieldOrParsed`, `customField = null`.
    - Otherwise -> `parsed = null`, `customField = null`.
  - Use `const fm = parsed ? parsed.fm : checks.splitFrontmatter(text);`.
  - When `fm.frontmatter`:
    - If `!fm.frontmatter.closed`, return `null`.
    - `lines = fm.frontmatter.lines`.
    - `const r = parsed ? parsed.lint : checks.lintFrontmatter(lines);`.
    - If `r.error || r.unknown`, return `null`.
    - If `r.keys`, `keys = r.keys`.
  - Compute `description`:
    - If `parsed && parsed.description !== undefined`, use `parsed.description`.
    - Else if `customField`, use `customField(text, 'description')`.
    - Else use `fm.frontmatter ? frontmatterFieldFromLines(lines, 'description') : ''`.
  - Pass `customField` to `globsOf(keys.get('globs'), lines, text, customField)`.

In `lib/catalog.js`:
- Import `frontmatterFieldFromLines` from `./frontmatter`.
- Add `readTextOrNull(file)` that returns `fs.readFileSync(file, 'utf8')` or `null` on error.
- Update `itemChild(id, kind, name, file, preRead = null)`:
  - `preRead` is an optional `{ raw, parsed, fmName }` for root `SKILL.md` so root `SKILL.md` is never read or parsed twice.
  - Otherwise `raw = readTextOrNull(file)`, `text = raw ?? ''`, `parsed = checks.parseItemFrontmatter(text)`.
  - `const lines = parsed.fm.frontmatter ? parsed.fm.frontmatter.lines : null;`
  - `const description = lines ? frontmatterFieldFromLines(lines, 'description') : '';`
  - `const fmName = preRead ? preRead.fmName : (lines ? frontmatterFieldFromLines(lines, 'name') : '');`
  - `const parsedWithDesc = { fm: parsed.fm, lint: parsed.lint, description };`
  - `const problems = checks.checkItemText(kind, text, file, parsedWithDesc);`
  - `const itemCost = itemContext(kind, text, parsedWithDesc);`
  - `const bodyChars = parsed.fm.body.trim().length;`
  - `if ((kind === 'command' || kind === 'agent') && !problems.some((p) => p.severity === 'error') && bodyChars > 0) { child.instructionChars = bodyChars; }`
  - Attach `child.meta`:
    ```js
    child.meta = {
      unreadable: raw === null,
      hasContent: text.trim().length > 0,
      hasFrontmatter: Boolean(parsed.fm.frontmatter),
      frontmatterInvalid: Boolean(parsed.fm.frontmatter && (!parsed.fm.frontmatter.closed || parsed.lint.error)),
      frontmatterUnknown: Boolean(parsed.lint && parsed.lint.unknown),
      hasBody: bodyChars > 0,
      name: fmName,
    };
    ```
  - Return `{ child, fmName }` (no longer returning raw `text`).
- Update `markDuplicates(entries, label)`:
  - Use `checks.skillKey(entry.fmName || entry.stem)` instead of `checks.skillKey(frontmatterField(entry.text, 'name') || entry.stem)`.
  - Update all `skills.push(...)` and `rules.push(...)` call sites in `readChildren` to pass `fmName` instead of `text`.
- Update the two root `SKILL.md` branches in `readChildren` (lines 404-413 and 450-459):
  - Read `raw = readTextOrNull(file)`, parse `parsed = checks.parseItemFrontmatter(raw ?? '')`, extract `fmName = parsed.fm.frontmatter ? frontmatterFieldFromLines(parsed.fm.frontmatter.lines, 'name') : ''`, check `fmName.trim()`, and pass `{ raw, parsed, fmName }` as `preRead` to `itemChild`.

### 3. Avoid double file read for external plugins (`lib/outside.js`)

In `lib/outside.js`:
- Import `frontmatterFieldFromLines` from `./frontmatter`.
- In `classifyText(row, kind, text, { label, shareFields = {}, keyOf, contextOf, agentFallback })` (used for loose project/personal files in `itemRow`):
  - Use `const parsed = checks.parseItemFrontmatter(text);` (`const { fm: { frontmatter, body }, lint: metadata } = parsed;`) instead of separate `splitFrontmatter` + `lintFrontmatter`.
  - For `agent`, use `frontmatterFieldFromLines(frontmatter.lines, 'name').trim() || agentName(agentFallback)`.
  - Pass `parsed` into `contextOf(text, parsed)` so `itemRow` calls `itemContext(kind, text, parsed)` (single parse for loose files too).
- Add `classifyPluginChild(row, child)` (used by `pluginItemRow` for `rule`, `skill`, `command`, `agent` children from `readPlugin`):
  - Uses `child.meta` directly without calling `readText(child.file)` or parsing frontmatter:
    - If `child.meta.unreadable`, return `{ ...row, label: child.name, error: 'Could not read file' }`.
    - If `child.kind === 'command'`: return `child.meta.hasContent ? { ...row, label: child.name, key: commandKey(path.basename(child.file)), trigger: 'Manual' } : null`.
    - If `child.meta.frontmatterInvalid`: return `{ ...row, label: child.name, error: 'Invalid frontmatter' }`.
    - If `child.kind === 'agent'`:
      - If `!child.meta.hasFrontmatter || !child.meta.hasBody`, return `null`.
      - `const name = child.meta.name.trim() || agentName(stem(child.file));`
      - `const trigger = child.meta.frontmatterUnknown ? undefined : 'On request';`
      - Return `{ ...row, label: name, key: checks.skillKey(agentName(name)), trigger }`.
    - Otherwise (`rule` / `skill`):
      - `const context = child.context;`
      - Return `{ ...row, label: child.name, key: checks.skillKey(child.meta.name || child.name), trigger: TRIGGERS[context?.apply], globs: context?.globs }`.
- In `teamKey(child)` (lines 682-696):
  - For `agent`, `skill`, and `rule`: read `const fmName = child.meta ? child.meta.name : frontmatterField(readText(child.file) ?? '', 'name');` so `outside.match` also avoids re-reading team catalog files while remaining compatible with synthetic `child` objects in tests.

## Impact

- `lib/frontmatter.js`: adds `frontmatterFieldFromLines` export; `frontmatterField` and `frontmatterDescription` unchanged.
- `lib/checks.js`: adds `parseItemFrontmatter` export; `checkItemText` keeps full compatibility with `(kind, text, file)` and `(kind, text, file, frontmatterField)` callers.
- `lib/context.js`: `itemContext` keeps full compatibility with `(kind, text)` and `(kind, text, frontmatterField)` callers.
- `lib/catalog.js`: adds `listPluginNames` export; `readCatalog` and `readPlugin` return the same structure plus compact `child.meta` on skill/rule/command/agent children (no raw text). `lib/repos.js` `mergeCatalogs` spreads `{ ...c, id }`, preserving `child.meta` for `outside.match`.
- `lib/authoring.js` (`placePlugin`, called by `createPlugin` and `movePlugin`) and `lib/rename.js` (`renamePlugin`): drop `readCatalog` dependency in favor of `listPluginNames`.
- `lib/outside.js`: `pluginItemRow` and `teamKey` consume `child.meta` directly, eliminating redundant `fs.readFileSync` and frontmatter parses.
- `extension.js`: no changes required.

## Not handled

- Async rewrite of `readCatalog` or caching catalogs across applies (catalog reading remains synchronous).
- `extension.js:619` (`readCatalog(d.dir).name` on initial clone) — out of scope for this request.
- Reducing duplicate reads of `plugin.json` / `marketplace.json` across `readCursorManifest` and `manifestOptions` — minor (~2 reads per plugin), not part of this request's scope.

## Tests

Add focused unit tests (while keeping all existing tests passing unchanged):
1. `test/frontmatter.test.js`:
   - `frontmatterFieldFromLines` reads plain, quoted, folded, literal, and commented scalars directly from `splitFrontmatter(text).frontmatter.lines`, returning `''` for `null`/empty lines or missing keys.
2. `test/checks.test.js`:
   - `parseItemFrontmatter` returns `{ fm, lint }` for valid frontmatter, broken frontmatter, unclosed frontmatter, and files without frontmatter.
   - `checkItemText(kind, text, file, parsed)` produces identical results to `checkItemText(kind, text, file)` across valid/invalid/missing-description/empty-agent-body cases, and does not re-split/re-lint when given `parsed`.
3. `test/context.test.js`:
   - `itemContext(kind, text, parsed)` produces identical results to `itemContext(kind, text)` for rules (`always`, `globs` scalar/flow/nested, `agent`, `manual`), skills (`always`, `description`, `hidden`), and invalid/unclosed frontmatter.
4. `test/catalog.test.js`:
   - `listPluginNames(repoDir)` matches `readCatalog(repoDir).plugins.map((p) => p.name)` across:
     - `marketplace.json` with `plugins` (string source, `{ path }` source, `metadata.pluginRoot`, `plugin.json` `name` overriding `entry.name`, fallback to folder basename, duplicate names deduped, missing/outside-repo sources skipped)
     - unlisted/implicit plugins (no `marketplace.json`, `marketplace.json` without `plugins`, invalid `marketplace.json`)
     - `marketplace.json` with non-array `plugins` -> `[]`
     - missing/non-directory `repoDir` -> `[]`
   - `listPluginNames(repoDir)` does NOT read item files (`SKILL.md`, rules, commands, agents, `mcp.json`) — verified by counting/recording `fs.readFileSync` paths.
   - `readPlugin` / `readCatalog` reads each item file (including root `SKILL.md`) at most once and attaches `child.meta` without storing raw file text on `child`.
5. `test/authoring.test.js` and `test/rename.test.js`:
   - Collision tests for both listed (`marketplace.json`) and unlisted (folder-scan) plugins, including when a plugin's `plugin.json` `name` differs from its folder name or `marketplace.json` entry name, and verifying that `createPlugin` / `renamePlugin` do not read item files inside existing plugins during the collision check (e.g., via `fs.readFileSync` spy).
6. `test/outside.test.js`:
   - Verify `outside.scan` on external plugins (local/marketplace/Claude) reads each item file only once (spy on `fs.readFileSync` and assert each skill/rule/command/agent file path is read at most once).
   - Verify `pluginItemRow` edge cases still match: whitespace-only command skipped, non-empty command with invalid frontmatter still listed as `Manual`, invalid frontmatter on rule/skill/agent shows `Invalid frontmatter`, agent without frontmatter or empty body skipped, `lint.unknown` agent has `trigger: undefined`, unreadable file (if testable on platform, or via unit test of unreadable/empty distinction) shows `Could not read file`.
   - Verify `outside.match` does not re-read team catalog files when `child.meta` is present, and still falls back cleanly when a synthetic child has no `meta`.

## Keep in step

- `AGENTS.md`: update the `lib/` Layout line to mention `frontmatterFieldFromLines` under `frontmatter`, `listPluginNames` under `catalog`, and `parseItemFrontmatter` under `checks` (keep `AGENTS.md` under 24,000 bytes).
- `README.md`, `docs/development.md`, `docs/code-shape.md`, `package.json`: no user-facing behavior, setting, command, or version change — no edits needed.

## Commands

```
node --check extension.js
node scripts/test.js
python scripts/live_check_test.py
biome lint --error-on-warnings extension.js lib scripts test
```

## Hand checks

None: this is a pure internal performance refactor with no user-visible UI, setting, or command change; unit tests (including `fs.readFileSync` call-count assertions), the synthetic large-catalog benchmark, and the existing isolated live scenarios (`node scripts/live-test.js`) cover everything. No new live scenario is added because `test/live/` tests end-to-end Cursor extension behavior, which is unchanged.

## Don't

- Do NOT commit anything.
- Do NOT edit files outside the ones listed in Context / Keep in step / Tests (and never edit `.requests/36-repeated-synchronous-work.md` or `.requests/36-repeated-synchronous-work.plan.md`).
- Do NOT run `cursor --install-extension` or launch the user's Cursor.
- Do NOT add npm dependencies, TypeScript, or a bundler.
- Do NOT leave unused parameters or Biome warnings (`biome lint --error-on-warnings extension.js lib scripts test` must exit 0).
- Do NOT store raw file text or frontmatter line arrays on catalog `child` nodes.

## Changes after review

- **After-change benchmark** (same synthetic 10-plugin, 400-item catalog + 5 local external plugins / 200 items, Node 24.22.1 / Windows, average of 20 runs after warmup):
  - `catalog.readCatalog(repo)`: `137.5 ms` → `133.5 ms` (`432` `fs.readFileSync` calls; CPU profile confirms `readCatalog` is I/O-bound in `readFileUtf8` / `lstat` / `realpathSync`, with frontmatter parsing ~1%).
  - `catalog.listPluginNames(repo)` (replacing `readCatalog` in `createPlugin`/`renamePlugin`): `137.5 ms, 432 reads` → `3.46 ms, 11 reads`.
  - `outside.scan([], home, false)`: `129.04 ms, 416 reads` → `81.99 ms, 216 reads`.
- Simplified `checkItemText` and `itemContext` to take a single-typed optional `parsed = null` parameter (dropping the unused legacy `frontmatterField` callback overload and updating the 3 test call sites that passed the default callback).
- Extracted `checks.itemMeta(raw, parsed)` and unified `lib/outside.js`'s `classifyText` and `classifyPluginChild` into a single `classifyMeta` classifier.
- Extracted `pluginNameOf(manifest, entry, folder)` and `readItem(file)` in `lib/catalog.js`, renamed `discoverCandidates`'s option to `readMetadata`, and consolidated the missing-folder guard.
- Documented `child.meta` in `docs/development.md` and removed the unrelated process rule from `AGENTS.md`.
