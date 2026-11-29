# Test suite audit, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `test/`, `test/live/`, `scripts/test.js`, `scripts/live_check_test.py`, and `.github/workflows/checks.yml`. Related reviews from the same pass: `03-bugs.md`, `04-architecture.md`, `05-code-smells.md`.

## P1 — Major coverage gap

1. **`extension.js` (5,035 lines) has zero unit test coverage in CI.**
   `scripts/test.js` and `.github/workflows/checks.yml` only run `test/*.test.js` and `scripts/live_check_test.py`. `extension.js` is checked only with `node --check extension.js` in CI; `test/live/` requires a local Cursor installation and is not run by CI.
   - Impact: bugs in `doApply`, watchers, command handlers, diagnostics mirroring, update notifications, and the 1,085-line `Create team repository` wizard cannot be caught by CI.
   - Direction: once `extension.js` is split into controllers with an injected `vscode`/`ui` adapter (see `04-architecture.md` #1 and #3, starting with moving repository subtree assembly into `lib/treeModel.js`), add fast unit tests for orchestration logic (`doApply` lock/retry behavior, watcher restarts, rename/move recovery, `createTeamRepository` flows).

## P2 — Non-pertinent tests to remove, merge, or rewrite

### Tautologies and trivial / unreachable checks

2. **`test/gitCheck.test.js:124-126` — `'the download page'`.**
   Asserts a hardcoded URL constant (`https://git-scm.com/downloads`) with no logic under test.
   - Action: remove.

3. **`test/materialize.test.js:934-944` — `'caseInsensitive tells the filesystem of a folder'`.**
   Re-implements the exact same `fs.existsSync` probe in the test body as `caseInsensitive()` itself, asserting `actual === actual`.
   - Action: remove, or test against a mocked/injected probe.

4. **`test/repos.test.js:280-283` — `'repoOfId'`.**
   Tests a 2-line `indexOf(':')` slice already exercised throughout `test/repos.test.js`.
   - Action: remove.

5. **`test/materialize.test.js:331-335` — `'resolveConflict without the versions shown throws'`.**
   Tests an internal defensive missing-argument check rather than real caller behavior.
   - Action: remove (the stale-version safety guarantee is already covered by the surrounding conflict-resolution tests).

### Brittle exact-prose change-detector tests

6. **`test/gitCheck.test.js:83-122` — 4 `'gitCheckMessage: ...'` tests.**
   Assert exact multi-sentence English prose; any copy edit breaks the tests without catching a functional bug.
   - Action: replace with focused assertions on key facts (detected version, configured path, actionable suggestion).

7. **`test/remoteErrors.test.js:195-214` — `'the messages that point at a setting name teamPlugins.repositories'`.**
   Duplicates `test('remoteResult')` earlier in the same file and locks down exact wording.
   - Action: remove or fold the single setting-name invariant into `test('remoteResult')`.

8. **`test/authoring.test.js:94-114` — `'itemFile'`.**
   Asserts exact generated scaffold prose; structural validity is already verified by `'createItem writes files the catalog reads back'`.
   - Action: assert frontmatter/structure (valid YAML, expected fields) instead of full boilerplate strings, or drop in favor of the round-trip test.

9. **`test/newRepo.test.js:317-358` — `'previewMarkdown'`.**
   40-line exact-equality Markdown snapshot that breaks on any heading, punctuation, or wording tweak.
   - Action: assert structural sections, item presence, counts, redaction markers, and warnings rather than byte-for-byte prose.

10. **`test/context.test.js:138-159` vs. `test/treeModel.test.js:568-605`.**
    Both files assert exact tooltip/description prose for token-cost formatting.
    - Action: keep formatting assertions in `test/context.test.js` and assert only that `treeModel` passes through/attaches the formatted fields.

### Redundant and overlapping tests

11. **`test/make-test-repo.test.js:43-45` (`'the fixture team repository'`) and `test/catalog.test.js:532-543` (`'the fixture repository has no problem'`).**
    Both lint the static `test/fixtures/team-repo` fixture, duplicating the next test in `test/make-test-repo.test.js:59` (which builds the repo from the fixture and validates the catalog).
    - Action: keep one fixture-integrity check in `test/make-test-repo.test.js` and drop the duplicate in `test/catalog.test.js`.

12. **`test/catalog.test.js:545-548` — `'filterMcpJson reads comments and trailing commas'`.**
    4-line duplicate of `test('filterMcpJson')` at `test/catalog.test.js:333` plus `parseJsonc` in `test/checks.test.js`.
    - Action: fold the one JSONC assertion into `test('filterMcpJson')` or remove.

13. **`test/authoring.test.js:152-159` — `'clashError'`.**
    Already covered by `createItem` (`test/authoring.test.js:143-147`) and `shareNameError` (`test/share.test.js:162`).
    - Action: remove.

14. **`test/authoring.test.js:227-241` — `'addMcpServer keeps comments and accepts a trailing comma'`.**
    Copy-pastes `INPUT_4`/`EXPECTED_4` from `test/jsonc.test.js:8-11` to re-test `jsonc.addMember`.
    - Action: remove (or replace with a minimal integration check that `addMcpServer` delegates to `jsonc.addMember`).

15. **`test/materialize.test.js:636-640` (`'copyRootOf is the copy root that syncCopy returns'`) and `813-817` (`'copyRootOf uses the renamed folder'`).**
    One-line assertions already checked in `test/materialize.test.js:64` and `799`.
    - Action: remove.

16. **`test/selection.test.js:135-157` — `'toggle of a command and an MCP server'`.**
    `lib/selection.js` is kind-agnostic (except `/hooks`), so this exercises zero new branches beyond `test('toggle')`.
    - Action: remove.

17. **`test/newRepo.test.js:913-918` and `991-996`.**
    Appended post-review tests that fragment and overlap earlier `redactServer` (`test/newRepo.test.js:49`) and `urlError` (`test/newRepo.test.js:599`) test blocks in the same file.
    - Action: merge any unique cases into the original test blocks and drop duplicates.

18. **`test/contribute.test.js:134-184` vs. `test/remote.test.js:245-269`.**
    Both spin up full bare Git repositories with `pre-receive` hooks to test server rejection classification.
    - Action: keep the end-to-end hook test in `test/remote.test.js` and test `contribute.js` rejection handling with a lightweight stubbed runner (or keep one end-to-end test total).

### Environment-gated tests that silently skip in CI

19. **`test/materialize.test.js:1102-1268` (7 per-folder Windows case-sensitivity tests).**
    Depend on `fsutil.exe file setCaseSensitiveInfo` (requires elevated privilege / WSL) and silently call `t.skip(...)` on both Linux CI and non-elevated Windows runs, adding ~170 lines of brittle setup that rarely executes.
    - Action: make case-sensitivity injectable (or test via manifest `foldCase` + simulated case-folding) so the sync logic runs on every platform in CI, and keep at most one small integration probe for `caseInsensitive`.

## P3 — Test scaffolding duplication

20. **Duplicated test helpers across 6–8 files.**
    Local copies of `fixture`, `makeRun`/`OPTS`, `fwd`, and `junction` are re-declared across `test/sync.test.js`, `test/contribute.test.js`, `test/updates.test.js`, `test/materialize.test.js`, `test/newRepo.test.js`, `test/authoring.test.js`, and `test/rename.test.js` instead of being shared from `test/helpers.js`.
    - Action: consolidate common temp-repo, git-runner, and symlink/junction helpers into `test/helpers.js`.
