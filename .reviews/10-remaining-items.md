# Remaining review items, 2026-12-12

What is still open from `04-architecture.md`, `05-code-smells.md`, `06-tests.md` and `09-full-code-review.md`, checked
against version `1.0.18` at `729fc35` by static inspection. Line numbers refer to that revision. Items that were fixed
since, or no longer hold, stay in those files.

None of these is a known bug, and none needs a pass of its own: take each one when a change touches that code.

## 1. Workflows still inside `extension.js` (7,305 lines)

From `04-architecture.md` #5 and `09-full-code-review.md` C. The file isn't run by CI (item 5), so a decision that moves
to `lib/` becomes testable with plain Node. Extract one workflow at a time and keep the VS Code calls in `extension.js`.

| Workflow | Starting point |
| --- | --- |
| Update tracking and acknowledgements | `extension.js:1074` |
| Branch management | `switchBranchCommand` (`extension.js:3242`), `newBranchFlow` (`extension.js:3479`) |
| Repository creation and original replacement | `extension.js:4852` |
| Contribution commands | `extension.js:6202` |

Request 60-review-executable-updates.md will touch branch management and contribution: a good time for those two.
`lib/newRepo.js` (1,171 lines) has the same kind of seams: secrets, scanning, preview, Git bootstrap.

## 2. Large functions

From `05-code-smells.md` #2, measured again. Split when next changed:

- `syncCopy` (`lib/materialize.js:465`, 503 lines). Its file decisions are already in `lib/reconcile.js`; scanning,
  ownership, generated files and writes are still together.
- `readChildren` (`lib/catalog.js:405`, 311 lines)
- `newBranchFlow` (`extension.js:3479`, 219 lines) and `switchBranchCommand` (`extension.js:3242`, 214 lines)
- `createRepositoryFlow` (`extension.js:5515`, 199 lines)
- `syncChecked` (`lib/sync.js:479`, 194 lines)
- `lintFrontmatter` (`lib/checks.js:94`, 166 lines)
- `mergeByHand` (`extension.js:5162`, 139 lines) and `replaceOriginals` (`extension.js:5806`, 138 lines)

## 3. Refresh cost when repositories finish far apart

From `09-full-code-review.md` D. Request 63 made completions that arrive together share one pass (25 repositories: 25
passes to 1). Completions spread over time can still need one full pass each, and each pass reads every catalog again.
Elapsed time was never measured. Measure with real sync times before reusing unchanged catalogs, and keep the safeguard
against pairing a stale catalog with a newer HEAD.

## 4. Small cleanups

- **Git queries** (`04-architecture.md` #7). `parseStatusZ`, `localChanges`, `changedPaths` and `gitVersionOf`
  (`lib/sync.js:169-276`) fit in `lib/git.js`, with the injected `run` kept.
- **Path case-folding** (`05-code-smells.md` #5). The `norm` in `extension.js:1715` repeats the one inside `samePath`
  (`extension.js:361`).
- **Variable name** (`05-code-smells.md` #5). `P` in `lib/selection.js:110` reads better as `pluginName`.
- **Rename retry** (`05-code-smells.md` #3). `lib/authoring.js:124` and `lib/fsUtil.js:115` both wait with
  `Atomics.wait` between attempts. The wait is deliberate (Windows file locks, `docs/code-shape.md`); revisit it only
  if the callers become asynchronous.
- **Polling** (`05-code-smells.md` #4). `waitForNewPlugin` and `waitForRegistration` (`extension.js:5720`, `5739`) and
  `updateSeen` (`lib/updates.js:571`) poll. They work: replace with events only when changing those flows.
- **Silent `catch`** (`05-code-smells.md` #5). `lib/sync.js:38` (stale `index.lock`) and `67` (leftover clones) treat
  every error like a missing file or folder, with no log.

## 5. `extension.js` is not executed in CI

From `06-tests.md` #2. CI runs the unit tests, lint and the Python checks. The Cursor scenarios of `test/live/` stay
local, as decided in `49-cursor-smoke-and-integration-coverage.md`. Add a targeted live scenario when fixing an
`extension.js` bug, and a unit test when extracting a decision (item 1).

## 6. Test notes

From `06-tests.md`. Don't rewrite working tests for these; fold them in when editing the file.

- **Exact text.** The full Markdown snapshot of `previewMarkdown` (`test/newRepo.test.js:278`), the download URL constant
  (`test/gitCheck.test.js:123`), and the token-cost wording asserted in both `test/context.test.js:115-189` and
  `test/treeModel.test.js:895-901`.
- **Split or weak cases.** The later `redactServer` and `urlError` tests (`test/newRepo.test.js:878`, `956`, `963`)
  belong with the earlier ones (`50`, `560`): keep their unique cases. `repoOfId` (`test/repos.test.js:377`) only checks
  two one-liners.
- **Repeated helpers.** `OPTS` and `makeRun` (`test/newRepo.test.js`, `contribute-helpers.js`, `sync-helpers.js`),
  `junction` (`test/authoring.test.js`, `materialize.test.js`, `rename.test.js`) and `fwd` (`contribute-helpers.js`,
  `sync-helpers.js`, `remote-helpers.js`, `helpers.test.js`) could move to `test/helpers.js`.
