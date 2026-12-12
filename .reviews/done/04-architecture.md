# Architecture and module organization review, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `extension.js`, `lib/`, and `scripts/`, then re-ranked after a verification pass to prioritize focused extractions over broad rewrites. Related reviews from the same pass: `03-bugs.md`, `05-code-smells.md`, `06-tests.md`. Earlier reviews: `01-review.md`, `02-review.md` (kept items folded in below).

## Closed on 2026-12-12 at `729fc35`

#1 (request 58), #2, #6 and the settings readers of #8 (request 64) are done since the status below, as are #3 and #4.
What is left of #5 and #7 moved to `10-remaining-items.md`.

## Status on 2026-12-10 at `59aa100`

- **#1 and #2 remain open.** `PluginTree.getChildren` still assembles the repository subtree, and `syncCopy`
  still handles the ordinary-file reconciliation within its filesystem workflow.
- **#3 is complete.** Request 34 extracted `lib/frontmatter.js`.
- **#4 is complete.** Request 65 (2026-12-12) extracted `lib/gitUrl.js`, used where a host or path is read; the
  validation functions keep their own rules.
- **#5 and #6 are partly addressed.** Request 56 made `filesOf` recursive in `scripts/package.js` and tests the
  nested sample files in the VSIX. Request 34 fixed the `..foo` containment check. Broader decomposition and
  shared filesystem and locking helpers remain deferred.
- **#7 and #8 remain opportunistic.** The Git queries still live in `lib/sync.js`. Both push paths use `commitAll`,
  and workspace and folder settings traversal is still repeated in `extension.js`.

## P2 — Focused extractions (do when touching these areas or fixing linked bugs)

1. **Move repository subtree assembly into `lib/treeModel.js` (`extension.js:1733-1791`, `lib/treeModel.js`).**
   *(Folded from `02-review.md`.)* `PluginTree.getChildren` currently mixes VS Code state lookup with pure tree assembly: conflict/change groups, repository-prefixed update marks and commit maps (`${d.name}:`), empty-draft filtering, plugin rows, the `sync-error:${d.key}` fallback row, and `buildRepoNode` / `buildMissingNodes`.
   - When to do it: next time the view or tree model changes. Moving this assembly into `lib/treeModel.js` shrinks `extension.js` and makes row order, prefixed marks, and error fallback rows unit-testable with plain objects.
   - Tracked in `58-repository-tree-assembly.md`.

2. **Isolate the ordinary-file 3-way decision in `lib/materialize.js` (`lib/materialize.js:428-825`).**
   *(Folded from `02-review.md`.)* `syncCopy` (~400 lines) interleaves scanning, case-spelling alignment, hook suppression, MCP filtering, and 3-way content reconciliation.
   - When to do it: next time sync rules change. Extract the pure `(sourceHash, copyHash, baseHash)` -> `{ action, nextHash }` decision table (including absent files and unknown baselines) while keeping filesystem traversal, renames, unreadable paths, and generated MCP/hooks files in the existing workflow, retaining filesystem tests alongside decision tests.

3. **Unify frontmatter parsing to support the frontmatter bug fix (`lib/catalog.js:52-98`, `lib/checks.js:29-264`, `lib/context.js:1-110`).** *(Resolved in `34-review-bug-fixes.md`: extracted `lib/frontmatter.js`.)*
   Frontmatter handling is currently split across `catalog`, `checks`, `context`, and `share`, with `frontmatterField` passed as a callback to avoid circular `require('./catalog')`, and `frontmatterField` diverging from `splitFrontmatter` (`03-bugs.md` #6).
   - When to do it: alongside fixing `03-bugs.md` #6 (and measuring refresh cost per `ideas.md`). Moving `splitFrontmatter` and `frontmatterField` into a small `lib/frontmatter.js` resolves the divergence and removes the circular-dependency workaround.

4. **Consolidate Git URL parsing to support the URL credential and IPv6 fixes (`lib/repos.js:20-51`, `lib/remoteErrors.js:46-59`, `lib/pullRequest.js:18-39`, `lib/newRepo.js:974-1010`).**
   Git URL parsing is implemented four times with diverging handling of credentials, transport prefixes, and IPv6.
   - When to do it: alongside fixing `03-bugs.md` #3 and #4, keeping existing clone-key compatibility intact.

## P3 — Opportunistic / deferred direction (not standalone rewrites)

5. **Gradual decomposition of `extension.js` (5,035 lines) and `lib/newRepo.js` (1,243 lines), with recursive VSIX packaging (`scripts/package.js:55-76`).**
   File size alone does not justify a standalone rewrite, but both files have clear seams (`extension/` controllers/commands vs. activation wiring; `lib/newRepo/` secrets, scanning, preview, Git bootstrap, original replacement).
   - Prerequisite when nested production modules are introduced: `filesOf(dir)` in `scripts/package.js:55-76` is currently non-recursive (`if (e.isFile())`) and hardcodes top-level directories, so update it to walk subdirectories recursively and assert nested inclusion in `test/package.test.js` at that time.

6. **Shared path containment and opportunistic filesystem/lock boundary cleanup (`lib/sync.js`, `lib/materialize.js`, `lib/updates.js`, `lib/hooks.js`).**
   - Fix the `..foo` containment bug (`03-bugs.md` #10) where it rejects valid files using the component-boundary check from `lib/hooks.js:135-138`.
   - Opportunistically (folded from `02-review.md`): `removeTree` (currently in `lib/sync.js`) and `caseInsensitive` (currently in `lib/materialize.js`) belong in a small filesystem helper rather than Git sync or copy sync, and generic file locking (also used by `lib/updates.js:352`) separates cleanly from stale Git index-lock cleanup. Skip a broad utility, kind-table, JSONC-lexer, or error-contract consolidation project.

7. **Move low-level Git queries into `lib/git.js` (`lib/git.js`, `lib/sync.js`, `lib/gitCheck.js`, `lib/contribute.js`).**
   *(Folded from `02-review.md`, scoped internally.)* `parseStatusZ`, `localChanges`, `changedPaths`, and `gitVersionOf` fit naturally in `lib/git.js` (keeping the injected `run` parameter) when next working on those modules.

8. **Local readability cleanups from `02-review.md` (when nearby).**
   - Workspace and folder settings readers (`projectList` and `projectRepositories` at `extension.js:284-305`) repeat the same traversal.
   - `commitAndPush` and `pushToBranch` (`lib/contribute.js:61-76`, `151-166`) share their local-change check and commit step.
   Both can wait for nearby changes in those files.
