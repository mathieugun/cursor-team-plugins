# 36. Repeated synchronous work

From `05-code-smells.md` (P2 item #1 and paired P3 item #6) and `ideas.md` ("Refresh cost on a large catalog"). `lib/frontmatter.js` was already extracted in `34-review-bug-fixes.md`, so frontmatter splitting and linting can now share a single parse result.

## Scope

### 1. Lightweight plugin-name collision checks (`lib/authoring.js`, `lib/rename.js`)

`createPlugin` (`lib/authoring.js:371`) and `renamePlugin` (`lib/rename.js:340`) call full synchronous `readCatalog(repoDir)` — reading, linting, and estimating context cost for every plugin and item in the repository — solely to check whether a plugin name already exists.

Expected outcome:
- Replace both full `readCatalog(repoDir)` calls with a lightweight helper (for example, listing plugin names from `marketplace.json` and plugin directories without reading or linting item files) that preserves the exact collision semantics (including implicit/unlisted plugins and case handling).

### 2. Single frontmatter parse per item (`lib/catalog.js`, `lib/checks.js`, `lib/context.js`)

In `lib/catalog.js:186-200`, `itemChild` reads an item's text and parses its frontmatter multiple times:
- `frontmatterField(text, 'description')`
- `checks.checkItemText(kind, text, file)` (runs `splitFrontmatter` + `lintFrontmatter`)
- `itemContext(kind, text)` (runs `splitFrontmatter` + `lintFrontmatter` again for rules/skills)
- `splitFrontmatter(text).body.trim().length` for `instructionChars` on commands and agents

Expected outcome:
- Parse and lint an item's frontmatter once per file read (passing the parsed frontmatter/lint result through to `checkItemText` and `itemContext`, or sharing a single helper) with no behavior change to descriptions, problems, context estimates, or `instructionChars`.
- Keep existing public signatures of `checkItemText` and `itemContext` working for direct callers and tests (accepting an optional pre-parsed result).

### 3. Avoid double file read for external plugins (`lib/catalog.js`, `lib/outside.js`)

From `05-code-smells.md` #6: for every rule, skill, command, and subagent inside an external plugin under **Outside team plugins**, `catalog.readPlugin` reads and parses the file in `itemChild`, and `outside.js` (`pluginItemRow`, `lib/outside.js:535`) synchronously reads and parses the same file a second time via `classifyText(base, child.kind, readText(child.file), ...)`.

Expected outcome:
- Reuse the metadata already computed by `readPlugin` / `itemChild` in `pluginItemRow` without keeping raw file text on catalog nodes, eliminating the redundant `fs.readFileSync` and frontmatter parse per item.

### 4. Benchmark on a large catalog

From `ideas.md` ("Refresh cost on a large catalog"): measure `readCatalog` on a synthetic catalog of a few hundred items before and after the change (in a scratch/benchmark run during implementation) to confirm the reduction in synchronous work.

## Acceptance

- `createPlugin` and `renamePlugin` no longer run a full `readCatalog` to check plugin-name collisions, with unit tests covering listed and unlisted plugin collisions.
- `itemChild` parses frontmatter once per item, and `outside.scan` / `pluginItemRow` does not re-read files already read by `catalog.readPlugin`.
- All existing catalog, checks, context, authoring, rename, and outside tests pass unchanged, plus focused tests for the new/updated helpers.
- `node --check extension.js`, `node scripts/test.js`, `python scripts/live_check_test.py`, and Biome lint pass on Windows and Linux.
