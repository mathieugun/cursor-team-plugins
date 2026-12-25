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

## Outcome (2026-12-25)

Implemented across `lib/git.js`, `lib/checkout.js`, `lib/catalog.js`, `lib/hooks.js`, `lib/codeVersions.js`,
`lib/teamLinks.js`, `lib/pausing.js`, `lib/updates.js`, `lib/sync.js`, and `lib/contribute.js`:

- **`lib/git.js`**: added optional `input` (stdin), `buffer` (raw stdout), and `maxBuffer` to `makeGit`, and shared
  `catFiles` (`git cat-file --batch`, chunked under 8 MB and scaling `maxBuffer` when a plugin reads a larger file).
- **`lib/codeVersions.js` + `lib/catalog.js` + `lib/hooks.js` + `lib/teamLinks.js` + `lib/pausing.js`**:
  - Added optional `fs` injection to `readCatalog`, `discoverCandidates` (exported as `catalogFolders`),
    `manifestOptions`, and `readHooks`.
  - Replaced `writeTree` (`read-tree` + `checkout-index` + temp disk checkout) with `git ls-tree -r -l -z` + `catFiles`
    + demand-driven `readTree` / `createTreeFs` (preloading small likely metadata/text files `<= 1 MB`, symlink
    targets, and `.gitattributes`, then fetching any remaining requested blobs on demand — including symlink targets
    and files > 16 MB used by a plugin). When `.gitattributes` or `.git/info/attributes` configures a non-LFS git
    filter (e.g., `git-crypt`), filtered files are read via `read-tree` + `checkout-index -z --stdin` using
    `GIT_WORK_TREE` in a temporary directory so the incoming commit's own `.gitattributes` apply.
  - Matched disk case and Unicode normalization rules (`keyOfDisk` via `fsUtil.caseInsensitive`, NTFS single-char
    case table, and macOS NFD normalization) across `treeNodes`, `componentsOfPlugin`, `declaredComponent`,
    `belowPlugin`, and `teamLinks.inFolders`; bumped `CODE_VERSION` to `3` so cached entries pick up scripts in
    differently-cased plugin folders.
  - `codeOf` runs in 2 git calls (zero disk I/O); `refusedLink` runs in 1–2 git calls (reading only `marketplace.json`
    and symlink targets when links exist).
- **`scripts/test.js`**: set `maintenance.auto = false` in the test global git config so background maintenance
  started by pushes/commits cannot race `copyFixture`.
- **`lib/updates.js`**: batched all MCP, manifest, and `marketplace.json` reads in `readGitData` into one `catFiles`
  call (constant 4 git calls instead of `4 + N_mcp + up to 3 * N_plugins`).
- **`lib/checkout.js`**: folded concrete `refs/*` reads into `for-each-ref` (with `%(objecttype)` appended last),
  short-circuited `remote -v` on missing `remote.origin.url`, and exposed `trackingHead` and `savedUpstream` from the
  same `for-each-ref` call.
- **`lib/sync.js` + `lib/contribute.js`**:
  - Read `ahead` from `status --porcelain=v1 -uall -z -b --ahead-behind` in `localChanges` (2 → 1 spawn).
  - Cached passing Git >= 2.38 checks per underlying `run` via `ensureGitVersion`.
  - Passed known `{ tip, saved }` or pushed commit hashes to `rememberUpstream` (skipping `rev-parse`, and skipping
    `update-ref` when `refs/team-plugins/upstream` already matches).
  - Consolidated `syncChecked` prelude branch + upstream reads into one `for-each-ref`, skipped `rev-list` when
    `head === candidate.tip`, reused `ahead` in `localChanges` / fast-forward `rebasedTree` / `newHead` / clone `HEAD`,
    and removed per-branch `rev-parse` and trailing `rev-parse HEAD` in `switchInPlace`.
  - In `lib/contribute.js`, skipped `rev-parse --git-dir` in `worktreeTreeHash` when `.git` is a directory, passed
    known `ahead` to `changedPaths` (while still re-reading working-tree files after `worktreeTreeHash` so late saves
    are checked), reused `aheadAfter` when `behind === 0`, replaced 2× `merge-base --is-ancestor` + `rev-list --count`
    in `mergeDefault` with one `rev-list --left-right --count`, and reused `pushed` after `merge --ff-only`.

### Before / after measurements

Full unit suite (`node scripts/test.js`, 1,329 tests passed, including new tests added on this branch):
- `lib/` Git spawns: **7,245 → 5,483** (-1,762 spawns, -24.3%), with zero temp-tree disk checkouts.
  - `lib/sync.js`: 3,158 → 2,054 (-35.0%)
  - `lib/checkout.js`: 2,112 → 1,818 (-13.9%)
  - `lib/codeVersions.js` + `lib/teamLinks.js`: 1,077 → 830 (-22.9%, zero `read-tree`/`checkout-index`)
  - `lib/contribute.js`: 657 → 560 (-14.8%)
  - `git rev-parse` across suite: 2,490 → 1,606 (-35.5%)

Single-operation benchmark (against `scripts/make-test-repo.js`):
- `syncManaged` (clone): 5 → 4
- `syncManaged` (up-to-date): 12 → 9 (10 on first sync after clone)
- `syncManaged` (remote update): 26 → 21 (20 warm)
- `codeOf`: 3 + full checkout → 2 (in-memory)
- `refusedLink` (outside link): 4 + full checkout → 2 (in-memory)
- `updates.readGitData` (2 plugins, 1 MCP): 7 → 4 (constant)
- `localChanges`: 2 → 1
- `commitAndPush` (clean repo): 38 → 34 (35 with `beforeCommit`; `test/checkout.test.js` budget tightened 40 → 35)
- `createBranch` (with edit): 24 → 22
- `mergeDefault`: 37 → 26
