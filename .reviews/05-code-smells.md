# Code smells and maintainability review, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `extension.js`, `lib/`, and `scripts/`. Related reviews from the same pass: `03-bugs.md`, `04-architecture.md`, `06-tests.md`. Earlier reviews: `01-review.md`, `02-review.md` (kept readability item from `02-review.md` is folded in below).

## P1 — High-complexity functions and host-blocking patterns

1. **Oversized functions that mix control flow, I/O, and state transitions.**
   Several functions are 140–400 lines long with deeply nested branches, making regressions easy to introduce:
   - `syncCopy` (`lib/materialize.js:428-825`, ~400 lines)
   - `createRepositoryFlow` (`extension.js:3594-3792`, ~200 lines)
   - `lintFrontmatter` (`lib/checks.js:99-264`, ~165 lines)
   - `readCatalog` (`lib/catalog.js:389-548`, ~160 lines)
   - `syncLocked` (`lib/sync.js:476-628`, ~150 lines)
   - `replaceOriginals` (`extension.js:3885-4027`, ~140 lines)
   - `mergeByHand` (`extension.js:3250-3388`, ~140 lines)
   - Direction: extract pure decision/planning helpers and named step functions as these areas are next modified (see `04-architecture.md` #5 for `syncCopy`).

2. **Synchronous event-loop blocking via `Atomics.wait` (`lib/materialize.js:323`).**
   `writeManifest` retries Windows `EPERM` renames using `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)` up to 4 times (40 ms of synchronous main-thread blocking on the extension host per manifest write). `docs/code-shape.md` explains why `writeManifest` retries (Windows locks on rename inside synchronous `syncCopy`), and notes a lost manifest write is harmless.
   - Direction: if `syncCopy` ever becomes async, replace with non-blocking backoff; while it stays synchronous, document the blocking budget and keep retry count strictly bounded (or fail fast on `EPERM` since a missed manifest write is already self-healing on the next sync).

## P2 — Polling loops, in-place mutation, and avoidable work

3. **Polling loops instead of event-driven waiters (`extension.js:3799-3827`, `lib/updates.js:351`).**
   - `waitForNewPlugin` (up to 120 s) and `waitForRegistration` (up to 30 s) poll `catalog` and `registrar` every 500 ms (`extension.js:3799-3827`). Since `doApply` runs in the same process, a simple listener/promise notified at the end of `doApply` removes the polling lag and timer churn.
   - `updateSeen` (`lib/updates.js:351`) polls its lock file up to 100×50 ms.

4. **In-place mutation of caller/domain objects (`lib/newRepo.js:1164`, `extension.js:3365`, `extension.js:3379`).**
   - `lib/newRepo.js:1164` mutates objects via `delete r.order` instead of projecting clean output records.
   - `mergeByHand` (`extension.js:3365`, `extension.js:3379`) mutates `group.replaced` and `group.suspects` in place during an interactive merge flow; if the user cancels or retries, prior edits have already mutated the scan result.
   - Direction: return new objects or isolate mutable working state per merge attempt.

5. **Full synchronous `readCatalog` just to check plugin name collisions (`lib/authoring.js:369`, `lib/rename.js:293`).**
   Both `createPlugin` and `renamePlugin` invoke `readCatalog(repoDir)` synchronously — reading, linting, and estimating context cost for every item in every plugin — solely to verify whether a plugin name already exists.
   - Direction: add a lightweight `pluginNames(repoDir)` helper (reading only `marketplace.json` and top-level plugin folders) for collision checks.

6. **Triple frontmatter parsing per item during catalog reads (`lib/catalog.js:247-259`).**
   Every skill and rule file is parsed three times per `readCatalog` (`frontmatterField`, `checkItemText`, and `itemContext`), running `splitFrontmatter` + `lintFrontmatter` twice. (Related to the refresh-cost item in `01-review.md` and `ideas.md`, and to `lib/frontmatter.js` in `04-architecture.md`.)

## P3 — Minor duplication and clarity smells

7. **Name the two sources of selection in `lib/selection.js` (`lib/selection.js:35-43`, `lib/selection.js:69-104`).**
   *(Folded from `02-review.md`.)* In `effective`, renaming `u` and `r` to `userIncluded` and `projectIncluded` makes it immediately clear why a user exclusion still lets the project include an item and what feeds `fromProject`. In `toggle`, renaming `P` to `pluginName` makes the collapse-to-whole-plugin branches read directly. Fold into any nearby cleanup pass.

8. **Duplicated small regexes and path helpers across modules.**
   - `NAME` validation regex appears in `lib/authoring.js:13` and `lib/hooks.js:185`.
   - Windows path normalization (`samePath`/`norm`) is repeated at `extension.js:261`, `extension.js:1368`, `extension.js:2973`, and `lib/rename.js:325`.

9. **Silent empty-catch blocks in several filesystem helpers.**
   While many `catch {}` blocks have clear explanatory comments (good practice), a few paths swallow unexpected errors without logging or distinguishing `ENOENT` from permission/I/O failures (e.g. `lib/sync.js:206` in `writeState`, `lib/updates.js:494` in `readGitData`). Adding narrow `ENOENT` checks or optional debug logging makes troubleshooting easier without breaking fail-open behavior.
