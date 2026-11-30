# Code smells and maintainability review, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `extension.js`, `lib/`, and `scripts/`, then trimmed after a verification pass to remove false positives and keep non-bug cleanups opportunistic. Related reviews from the same pass: `03-bugs.md`, `04-architecture.md`, `06-tests.md`. Earlier reviews: `01-review.md`, `02-review.md`.

## P2 — Repeated synchronous work (tie to existing measurement item)

1. **Full synchronous `readCatalog` for plugin-name collision checks (`lib/authoring.js:369`, `lib/rename.js:293`) and triple frontmatter parsing (`lib/catalog.js:247-259`).**
   - `createPlugin` and `renamePlugin` invoke a full synchronous `readCatalog(repoDir)` — reading, linting, and estimating context cost for every item — solely to check whether a plugin name already exists.
   - `readCatalog` parses every skill and rule frontmatter three times (`frontmatterField`, `checkItemText`, and `itemContext`), running `splitFrontmatter` + `lintFrontmatter` twice.
   - Direction: keep both paired with the existing large-catalog measurement item in `ideas.md` ("Refresh cost on a large catalog"), and reuse a single frontmatter parse when touching `lib/catalog.js` / `lib/frontmatter.js` (`04-architecture.md` #3).

## P3 — Opportunistic maintainability notes (do when touching those areas)

2. **Large functions worth incremental extraction when modified.**
   Function size does not warrant standalone refactoring, but these are the main hotspots to split into smaller helpers when next changed:
   - `syncCopy` (`lib/materialize.js:428-825`, ~400 lines — see `04-architecture.md` #2)
   - `createRepositoryFlow` (`extension.js:3594-3792`, ~200 lines)
   - `lintFrontmatter` (`lib/checks.js:99-264`, ~165 lines)
   - `readCatalog` (`lib/catalog.js:389-548`, ~160 lines)
   - `syncLocked` (`lib/sync.js:476-628`, ~150 lines)
   - `replaceOriginals` (`extension.js:3885-4027`, ~140 lines)
   - `mergeByHand` (`extension.js:3250-3388`, ~140 lines)

3. **Bounded synchronous backoff in `writeManifest` (`lib/materialize.js:323`).**
   `Atomics.wait(..., 10)` retries Windows `EPERM` renames up to 4 times (40 ms max). This is already bounded and handles a real Windows file-lock failure (`docs/code-shape.md`); only revisit if `syncCopy` ever becomes asynchronous.

4. **Polling loops (`extension.js:3799-3827`, `lib/updates.js:351`).**
   `waitForNewPlugin` / `waitForRegistration` poll every 500 ms and `updateSeen` polls its lock up to 100×50 ms. Functional as-is; only simplify to event-driven notification if modifying those flows.

5. **Minor local clarity and duplication notes.**
   - *(Folded from `02-review.md`.)* In `lib/selection.js:35-43` and `69-104`, renaming `u`/`r`/`P` to `userIncluded`/`projectIncluded`/`pluginName` improves readability when next editing `lib/selection.js`.
   - `NAME` regex appears in `lib/authoring.js:13` and `lib/hooks.js:185`; Windows path case-folding (`samePath`/`norm`) is repeated in `extension.js:261`, `1368`, `2973` and `lib/rename.js:325`.
   - A few silent `catch {}` blocks (e.g. `lib/sync.js:206`, `lib/updates.js:494`) swallow unexpected errors without distinguishing `ENOENT` or logging.

6. **Double file read when scanning other plugins (`lib/catalog.js` `itemChild` + `lib/outside.js` `pluginItemRow`).** *(Added 2026-11-30, review of `35-outside-other-plugins.md`.)*
   - For every rule, skill, command and subagent inside an external plugin under **Outside team plugins**, `catalog.readPlugin` reads the file once in `itemChild` (computing `description`, `problems`, `context`, `instructionChars`), and then `outside.js` `pluginItemRow` reads the same file synchronously a second time to run `classifyText` (frontmatter lint, empty-command check, agent name/body, key).
   - Fine at small cache sizes, but adds redundant synchronous I/O and frontmatter parsing across a large marketplace cache.
   - Direction: pair with #1 above when refactoring `lib/catalog.js` frontmatter parsing so `readPlugin` / `itemChild` passes the already-read metadata (or single parse result) without keeping raw text on catalog nodes.
