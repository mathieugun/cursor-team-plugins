# 81. Fewer Git processes in `lib/`

Drafted on 2026-12-25, from the Windows CI timing investigation.

## Problem

Git process startup on Windows costs about 15 ms per call with native `git.exe` and about 22 ms through the default
`Git\bin\git.exe` shim (against 1–3 ms on Linux and macOS). That cost hits both real users on Windows (sync, commit
and push, branch switch, merge, discard, OpenCode reload) and the unit test suite.

When request 44 and request 45 were done on 2026-12-07, the unit suite spawned 2,833 Git processes in total and both
requests kept `lib/` out of scope. By 2026-12-25 (at `9cea94b`), the suite spawns **10,924 Git processes**, and
**66.3% (7,245)** of them come from `lib/` itself — not test fixtures. On the exact same 662 tests that existed on
2026-12-07, summed test time more than doubled even on Linux (30.0 s → 67.0 s) and on Windows (221 s → 511–690 s),
because `lib/` now spawns significantly more Git processes per operation.

## Measurements (2026-12-25, `9cea94b`)

Every `child_process` Git spawn across the full unit suite (`node scripts/test.js`), attributed to the caller above
`lib/git.js`, `lib/sync.js:logged` and `test/helpers.js:git`:

| Module | Git spawns | Share | Main callers |
| --- | ---: | ---: | --- |
| `lib/sync.js` | 3,158 | 28.9% | `syncChecked` (763), `rememberUpstream` (595), `clone` (352), `checkConflicts` (302), `checkRemote` (278), `localChanges` (272), `switchInPlace` (241) |
| `lib/checkout.js` | 2,112 | 19.3% | `captureCheckout` (1,390), `verifyCheckout` (658) |
| `lib/codeVersions.js` | 747 | 6.8% | `writeTree` (`read-tree` + `checkout-index`, 400), `codeOf` (210) |
| `lib/contribute.js` | 657 | 6.0% | `worktreeTreeHash` (180), push/rebase/merge steps |
| `lib/teamLinks.js` | 330 | 3.0% | `linksInTree` (`ls-tree`) |
| `lib/updates.js` | 129 | 1.2% | commit/tree readers |
| `lib/pausing.js` | 85 | 0.8% | `trustOwn`, `selfOf` |
| tests + `scripts/make-test-repo.js` | 3,679 | 33.7% | fixtures and test assertions |
| **Total** | **10,924** | **100%** | |

Top Git subcommands across the suite:

- `git rev-parse`: 2,490 (22.8%)
- `git remote`: 753 (6.9%)
- `git config`: 736 (6.7%)
- `git ls-tree`: 719 (6.6%)
- `git for-each-ref`: 657 (6.0%)

## Main opportunities to investigate

1. **`lib/checkout.js` (`captureCheckout`, `validateCheckout`, `verifyCheckout` — 2,112 spawns, 19.3%).**
   Every call to `captureCheckout` (and therefore every `validateCheckout`) currently spawns at least 4 Git processes:
   `rev-parse --show-toplevel`, `config --get remote.origin.url`, `remote -v`, and `for-each-ref` (plus `rev-parse`
   when `ref` is given, and `ls-remote --get-url` when `expectedOrigin` differs). Check whether:
   - `config --get` and `remote -v` / `rev-parse` calls can be combined or reduced without weakening URL alias /
     multi-push-URL checks (`test/checkout.test.js` covers the invariants).
   - Redundant back-to-back `validateCheckout` calls inside a single held-lock critical section in `lib/sync.js` and
     `lib/contribute.js` can be trimmed without losing TOCTOU protection across lock releases or user prompts.
2. **`lib/codeVersions.js` (`codeOf` / `writeTree` — 747 spawns, 6.8% + temp-tree disk I/O).**
   `codeOf` currently writes the entire commit tree to disk (`git read-tree` + `git checkout-index -a --prefix=...`),
   reads the catalog from disk, and deletes the folder (`removeTree`). On Windows, writing and deleting temp trees is
   also 3–5× slower than on Linux. Check whether `codeOf` (or `refusedLink`'s catalog-folder lookup) can read only the
   needed metadata blobs (`marketplace.json`, `plugin.json`, `mcp.json`, `hooks.json`) directly from Git via
   `git cat-file --batch` instead of materializing every file in the tree to disk.
3. **`lib/sync.js` (`syncChecked`, `rememberUpstream`, `checkConflicts`, `localChanges` — 3,158 spawns, 28.9%).**
   Audit repeated `rev-parse`, `for-each-ref`, `config`, and `status` calls within a single `syncManaged` or
   `commitAndPush` call where the same state was already read under the same lock.

## Desired behaviour

- Measurably fewer Git process spawns in `lib/` for common operations (`syncManaged` up-to-date and update,
  `commitAndPush`, `createBranch`, `mergeDefault`, `discardLocalChanges`, `codeOf`), recorded before and after.
- No weakening of checkout verification (request 63), symlink refusal (request 79), or executable-code pausing
  (request 60).
- All existing unit tests (`test/checkout.test.js`, `test/contribute*.test.js`, `test/sync*.test.js`,
  `test/codeVersions.test.js`, `test/pausing.test.js`, `test/opencode-*.test.js`) pass unchanged or with updated
  call-count expectations (e.g. the `<= 40` budget in `test/checkout.test.js` tightened).

## Constraints

- No new npm dependencies, plain CommonJS, shared by Cursor and OpenCode.
- Keep `lib/checkout.js` and `lib/codeVersions.js` readable and faithful to the simplicity rules in `04-simple-rules.md`:
  only fold calls where the semantics stay identical and clear.
- Separate branch and review from CI/test-only optimizations.
