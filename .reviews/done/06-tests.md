# Test suite audit, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `test/`, `test/live/`, `scripts/test.js`, `scripts/live_check_test.py`, and `.github/workflows/checks.yml`, then updated after a verification pass. Related reviews from the same pass: `03-bugs.md`, `04-architecture.md`, `05-code-smells.md`.

## Closed on 2026-12-12 at `729fc35`

The P1 coverage is complete. The CI gap on `extension.js` and the test notes that still hold moved to
`10-remaining-items.md`.

## P1 — Regression tests for top bugs (covered)

1. **Regression coverage for `32-lock-copy-and-url-safety.md` is complete.** Verified on 2026-12-10 at `59aa100`.
   - `test/sync.test.js` checks that stale-lock recovery preserves a freshly acquired lock and that concurrent
     processes admit at most one holder.
   - `test/live/selection.live.js` checks that the initial filtered copy waits while the repository is locked and
     registers after release. It also checks selection changes during the wait. The isolated scenario passed.
   - `test/repos.test.js` and `test/newRepo.test.js` cover transport prefixes, credentials containing `@`, and
     existing clone keys for the old layouts. The Windows suite passed.

## P2 — CI coverage gap on `extension.js`

2. **`extension.js` (5,035 lines) has no automated execution in CI.**
   `.github/workflows/checks.yml` runs `node scripts/test.js`, Biome lint (`extension.js lib scripts test`), and `scripts/live_check_test.py` (it does not run `node --check extension.js` or `scripts/live-test.js`). Existing isolated-Cursor live tests in `test/live/` (`selection.live.js`, `rename.live.js`, `create-repo.live.js`, etc.) do cover key flows locally, so a full controller rewrite is not a prerequisite for adding targeted regression tests — but bugs in `doApply`, lock-retry paths, and wizard re-entry currently rely on local live runs rather than CI.
   - Direction: add targeted tests when fixing `extension.js` bugs (starting with `32-lock-copy-and-url-safety.md` #2) and when extracting pure helpers like repository subtree assembly into `lib/treeModel.js` (`04-architecture.md` #1).

   - Status on 2026-12-10. The CI execution gap remains. `49-cursor-smoke-and-integration-coverage.md` records
     the decision to keep Cursor scenarios local and adds coverage for conflict handling, project overrides,
     merge cancellation, and pull request links.

## P3 — Overly exact or duplicative assertions (relax opportunistically, no standalone cleanup project)

Status on 2026-12-10. `47-test-assertions-and-repetition.md` relaxed scaffold and Git-message assertions, removed
the standalone `clashError` case and a redundant `copyRootOf` case, and shared fixture code. The remaining
snapshot, assertion, and helper notes below can be revisited alongside related changes.

Do not spend a dedicated pass deleting or rewriting working tests. Relax overly exact prose assertions when the associated output changes, and preserve unique edge cases if regrouping tests:

- **Exact-prose / snapshot assertions to relax when output changes:**
  - `test/gitCheck.test.js:83-122` (4 `gitCheckMessage` exact-sentence checks) and `124-126` (`'the download page'` URL constant check).
  - `test/remoteErrors.test.js:195-214` (`'the messages that point at a setting name teamPlugins.repositories'`).
  - `test/authoring.test.js:94-114` (`'itemFile'` exact scaffold prose).
  - `test/newRepo.test.js:317-358` (`'previewMarkdown'` 40-line exact Markdown snapshot).
  - `test/context.test.js:138-159` vs. `test/treeModel.test.js:568-605` (both assert exact token-cost prose).
- **Duplicative or weak assertions (low priority; fold only if touching the file):**
  - `test/repos.test.js:280-283` (`'repoOfId'`).
  - `test/authoring.test.js:152-159` (`'clashError'`).
  - `test/materialize.test.js:636-640` and `813-817` (`copyRootOf` one-liners already asserted at lines 64 and 799).
  - `test/newRepo.test.js:913-918` and `991-996` (appended `redactServer` and `urlError` blocks — preserve unique cases if regrouped into the earlier blocks at lines 49 and 599).
  - `test/materialize.test.js:934-944` (`caseInsensitive` mirrors the implementation's own probe, though it still serves as a smoke check on the host filesystem).
- **Test helper duplication:**
  - `fixture`, `makeRun`/`OPTS`, `fwd`, and `junction` are re-declared across several `test/*.test.js` files; move to `test/helpers.js` opportunistically when editing those test files.

## Verified tests to keep

The following tests were re-evaluated and are **pertinent** (keep them):
- `test/materialize.test.js:1102-1268` — all 7 mixed-case Windows filesystem tests run and pass on Windows locally (whether hosted Windows CI runs them remains unverified, but they validate real per-folder NTFS case-sensitivity behavior).
- `test/materialize.test.js:331-335` (`resolveConflict` missing-versions guard).
- `test/catalog.test.js:532-543` and `test/make-test-repo.test.js:43-45` (fixture diagnostics/integrity checks).
- `test/catalog.test.js:545-548` and `test/authoring.test.js:227-241` (JSONC handling verified through caller APIs `filterMcpJson` and `addMcpServer`).
- `test/selection.test.js:135-157` (selection behavior across item kinds).
- `test/contribute.test.js:134-184` and `test/remote.test.js:245-269` (distinct push rejection outcomes).
