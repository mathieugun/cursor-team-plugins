# Architecture and module organization review, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `extension.js`, `lib/`, and `scripts/`. Related reviews from the same pass: `03-bugs.md`, `05-code-smells.md`, `06-tests.md`. Earlier reviews: `01-review.md`, `02-review.md` (kept items from `02-review.md` are folded in below).

## P1 — Structural bottlenecks

1. **Monolithic `extension.js` (5,035 lines, ~37% of all production code).**
   `extension.js` concentrates ~40 module-level mutable globals (`catalog`, `descs`, `catalogs`, `repoStates`, `partialCopies`, `copyConflicts`, `diagnostics`, `queue`, `checkboxChain`, `readonlyFiles`, `projectStates`, `loggedWarnings`, `conflictShown`, `conflictsNotified`, `missingNotified`, test-mode state, etc.) and 10+ distinct concerns:
   - settings reading and 0.4 migration
   - serialized operation queue and repository sync orchestration
   - filtered-copy lifecycle, watchers, and conflict resolution
   - update tracking (`seen` state, diffs, notifications)
   - diagnostics, status bar, tree view, file decorations, and text content providers
   - repository/project settings commands
   - authoring, share, and rename commands
   - the ~1,085-line `Create team repository` wizard (`extension.js:2943-4027`)
   - Git contribution commands
   - the ~230-line Test-mode harness (`extension.js:4676-4903`)

   Because everything shares module-level globals and directly touches `vscode`, **none of `extension.js` has unit test coverage** (see `06-tests.md`).
   - Proposal: introduce an explicit `ExtensionState` container and an injected `vscode`/`ui` boundary, then split into cohesive modules under `extension/` (keeping `extension.js` as the thin activation entry point):
     - `extension/state.js` — runtime state, queue, timers, disposables
     - `extension/syncController.js` — `doRefresh`, `doApply`, watchers, locks
     - `extension/partialsController.js` — filtered copies, conflict notifications, keep-alive/cleanup
     - `extension/updatesController.js` — `seen` updates, diff documents, notifications
     - `extension/views/treeView.js`, `diagnostics.js`, `statusBar.js`, `providers.js`
     - `extension/commands/repos.js`, `authoring.js`, `contribute.js`, `createRepo.js`
     - `extension/testHarness.js` — `teamPlugins._test` instrumentation

2. **Non-recursive VSIX packager blocks subfolder organization (`scripts/package.js:55-76`).**
   `filesOf(dir)` only collects top-level files (`if (e.isFile())`), and `vsixEntries()` hardcodes `['package.json', 'extension.js', 'README.md', 'LICENSE.txt', ...filesOf('lib'), ...filesOf('resources')]`. Splitting `extension.js` into `extension/` or grouping `lib/` into subfolders will silently omit nested files from the packaged VSIX until this is updated.
   - Proposal: make `filesOf(dir)` walk subdirectories recursively in deterministic sorted order, include `extension/` (if introduced), and update `test/package.test.js` to assert nested module inclusion.

## P2 — Oversized `lib/` modules and fragmented cross-cutting domains

3. **Move repository subtree assembly into `lib/treeModel.js` (`extension.js:1733-1791`, `lib/treeModel.js`).**
   *(Folded from `02-review.md`.)* `PluginTree.getChildren` currently mixes VS Code state lookup with pure tree assembly: conflict/change groups, repository-prefixed update marks and commit maps (`${d.name}:`), empty-draft filtering, plugin rows, the `sync-error:${d.key}` fallback row, and `buildRepoNode` / `buildMissingNodes`.
   - Proposal: move per-repository subtree assembly into `lib/treeModel.js` so `PluginTree` only supplies window state and publishes decorations. This shrinks `extension.js` and makes row ordering, prefixed marks, and empty/error states directly unit-testable with plain objects.

4. **Decompose `lib/newRepo.js` (1,243 lines, 39 exports).**
   `lib/newRepo.js` mixes six distinct domains in one file: secret detection/redaction, file hashing/diffing, cross-item reference scanning, source scanning/grouping/preview Markdown generation, Git initialization/push/remote checks, and original MCP server removal.
   - Proposal (after making `scripts/package.js` recursive): split into `lib/newRepo/` submodules — `secrets.js`, `references.js`, `scan.js`, `preview.js`, `git.js`, `replace.js` — with `lib/newRepo.js` re-exporting the public facade if desired for minimal caller churn.

5. **Decompose `lib/materialize.js` (1,052 lines, ~400-line `syncCopy`).**
   *(Includes the ordinary-file decision item folded from `02-review.md`.)* `syncCopy` (`lib/materialize.js:428-825`) interleaves initial copy creation, manifest v1→v2 migration, case-spelling alignment, hook suppression, MCP filtering, and 3-way content reconciliation.
   - Proposal: isolate the ordinary-file 3-way decision (`(sourceHash, copyHash, baseHash)` -> `{ action, nextHash }`, including absent files and unknown baselines) into a pure function with a table of cases; keep scanning, case-only renames, unreadable paths, and generated MCP/hooks content in the filesystem workflow (separate manifest persistence/hash caching as well). Take up the pure decision extraction when sync rules next change, keeping the existing filesystem tests alongside the decision tests.

6. **Extract `lib/frontmatter.js` to break circular-dependency workarounds and triple parsing.**
   Frontmatter handling is currently spread across `lib/catalog.js:52-98`, `lib/checks.js:29-264`, `lib/context.js:1-110`, and `lib/share.js:180-234`. To avoid circular `require('./catalog')`, `checks.checkItemText` and `context.itemContext` accept `frontmatterField` as a callback parameter. In addition, `lib/catalog.js:247-259` parses every skill/rule frontmatter three times per catalog read (`frontmatterField`, `checkItemText`, and `itemContext`, running `splitFrontmatter` + `lintFrontmatter` twice).
   - Proposal: move `splitFrontmatter`, `frontmatterField`, and YAML scalar helpers into `lib/frontmatter.js`, fix the divergence documented in `03-bugs.md`, and pass one parsed frontmatter object into both `checks` and `context`.

7. **Consolidate Git URL parsing into `lib/gitUrl.js`.**
   Git URL parsing is implemented four separate times with diverging edge-case behavior:
   - `lib/repos.js:20-51` (`normalizeUrl`)
   - `lib/remoteErrors.js:46-59` (`remoteHost`)
   - `lib/pullRequest.js:18-39` (`parseRemote`)
   - `lib/newRepo.js:974-1010` (`isLocalPath`, `urlError`)
   - Proposal: create a single `lib/gitUrl.js` owning URL parsing, local-path detection, credential stripping (`withoutCredentials` / `redactUrls`), normalization, and host/repo extraction.

8. **Extract shared filesystem, locking, and kind-metadata utilities (`lib/fsUtil.js`, `lib/kinds.js`).**
   *(Broadens the filesystem/locking boundary item folded from `02-review.md`.)*
   - `lib/authoring.js`, `lib/share.js`, `lib/newRepo.js`, and `lib/materialize.js` import `removeTree` from `lib/sync.js`, while `lib/contribute.js:203` imports `caseInsensitive` from `lib/materialize.js`.
   - File locking has a similar split: `lib/updates.js:352` needs only the generic lock and heartbeat, whereas repository operations also need stale Git index-lock cleanup (`removeStaleIndexLock`) under the lock.
   - `isPlainObject` is duplicated in 5 modules (`lib/catalog.js:162`, `lib/authoring.js:111`, `lib/rename.js:30`, `lib/newRepo.js:75`, `lib/hooks.js:21`).
   - `inside`/`within`/`insideFolded` is duplicated in 4 files (`lib/catalog.js:102`, `lib/materialize.js:14`, `lib/hooks.js:135`, `extension.js:2972`) with inconsistent `..` handling (see `03-bugs.md`).
   - `realOr`/`realOf`/`realPathOr`/`resolvedPath` is duplicated in 6 files (`lib/materialize.js:19`, `lib/authoring.js:296`, `lib/newRepo.js:316`, `lib/registrar.js:5`, `lib/rename.js:265`, `extension.js:2963`).
   - `stripBom`, `readJson`, `isDir`, `isFile`, and Windows case-folding `samePath`/`norm` are similarly repeated.
   - Item kind tables (`KINDS`, `KIND_LABELS`, `KIND_WORDS`, `ITEM_KINDS`, `KIND_ORDER`) are scattered across `catalog`, `authoring`, `treeModel`, `newRepo`, and `share`.
   - Proposal: centralize filesystem helpers (`removeTree`, `caseInsensitive`, `inside`, `realOr`, `stripBom`, `readJson`, `isPlainObject`) and generic file locking in `lib/fsUtil.js` (keeping the Git index-lock wrapper in `lib/sync.js`), and put item-kind metadata in `lib/kinds.js`.

9. **Move low-level Git query helpers out of `lib/sync.js` into `lib/git.js`.**
   *(Folded from `02-review.md`, scoped internally without an external-package goal.)* `lib/gitCheck.js:5` imports `gitVersionOf` from `lib/sync.js`, and `lib/contribute.js` imports `localChanges` from `lib/sync.js`.
   - Proposal: move `parseStatusZ`, `localChanges`, `changedPaths`, and `gitVersionOf` into `lib/git.js` (currently 145 lines), keeping the injected `run` parameter so callers retain control over logging and tests, while leaving managed-clone switching, rebase orchestration, and user-facing sync status in `lib/sync.js`.

## P3 — Secondary cleanups

10. **Share JSONC tokenization between `lib/checks.js` and `lib/jsonc.js`.**
    `lib/checks.js:400-457` (`parseJsonc`) and `lib/jsonc.js:11-55` (`tokens`) both implement hand-written JSONC lexical scanners for strings, comments, and trailing commas. Having `parseJsonc` reuse `lib/jsonc.js` tokenization (or strip comments/trailing commas from its token stream) eliminates duplicate lexer maintenance.

11. **Standardize result/error contracts across `lib/`.**
    Modules currently use three different error conventions:
    - `{ error: string }` (`lib/authoring.js`, `lib/rename.js`, `lib/share.js`)
    - `{ kind: 'error', message: string }` (`lib/sync.js`, `lib/contribute.js`, `lib/newRepo.js`)
    - thrown `Error`s (`lib/materialize.js`, `lib/jsonc.js`, `lib/sync.js:localChanges`)
    - Proposal: document and gradually align return conventions when touching these modules (especially when extracting `extension/` controllers) so callers do not have to remember three failure shapes.
