# Full code review, 2026-12-12

Reviewed version `1.0.16` at `c909e2d`. The review covers the extension, core libraries, Git workflows,
configuration, tests, packaging and release automation. All line numbers refer to that revision.
The behavior requested in 60-review-executable-updates.md was still pending at review time.

## Closed on 2026-12-12 at `729fc35`

All 13 findings are fixed: P1.1 to P1.5, P2.1 and P2.4 in `61-review-p1-safety-and-isolation.md`, P2.2, P2.3, P2.5 to
P2.7 and P3.1 in `62-review-p2-p3-fixes.md`. Of the architecture items, B is done in `63-checkout-and-refresh.md`
(the approval step itself is request 60-review-executable-updates.md), A and F in `64-architecture-follow-ups.md`, and
E there and in `65-git-url-parser.md`. The release job now runs `scripts/check_vsix.py` on the VSIX it publishes.
What is left of C and D moved to `10-remaining-items.md`. The text below is the review as written.

## Summary at review time

The review found **13 open issues**. The five P1 findings deserve attention before a wider rollout. They
involve losing unpublished edits, writing to an unintended checkout, or breaking isolation between projects.
The existing tests cover many individual operations well. The biggest gaps occur when the source, selection,
branch or files change between operations.

Each finding describes the evidence available at review time and a suggested regression test. The tests
proposed below have not been added.

## P1 — Protect unpublished work and checkout isolation

### P1.1 — A registration folder change can delete an unresolved conflict

`lib/repos.js:468-489` assigns a different registration folder when an earlier plugin in the merged catalog
already uses the same folder name. The folder is absent from the key computed by `holderName` in
`lib/materialize.js:208-218`. When the new child folder is missing, `syncCopy` removes the entire existing
holder before rebuilding it (`lib/materialize.js:601-608`).

**Reproduced in temporary folders.** Editing a file differently on both sides produced a conflict. Changing
the expected registration folder from `review` to `review-acme` and syncing again removed the old copy,
retained only the repository version and reported no conflict. `warnDroppedConflicts` in
`extension.js:1577-1588` also treats a reused holder as retained. The promised week for recovering the copy
is lost.

**Fix and regression test.** Migrate the existing copy safely or allocate a separate holder and preserve
the old one for recovery. In `test/materialize.test.js`, introduce and then remove a folder-name collision
while a conflict exists. Check that the user's version remains recoverable through both transitions.

### P1.2 — A partial copy can carry edits into a different repository

`holderName` in `lib/materialize.js:208-218` hashes the qualified plugin name, selection, hook state and
project branch. A local checkout that replaces a managed repository with the same marketplace name can
therefore reuse its partial copy. The two repositories have different locks. The manifest records the
absolute source path, but `syncCopy` uses that path only when deciding whether to rewrite the manifest
(`lib/materialize.js:661`, `lib/materialize.js:970-980`).

**Reproduced in temporary folders.** Two separate source directories started with identical file contents.
After editing the managed repository's copy, syncing it against the local checkout returned `toSource`
and wrote the pending edit into that checkout.

**Fix and regression test.** Include a stable source identity in the holder key and verify the recorded
source before any reconciliation. Preserve existing holders during migration, including older manifests
without a source. Test a managed-to-local replacement and the reverse transition with identical baselines,
pending edits and distinct repository locks. Neither source should receive the other copy's edits.

### P1.3 — Share can delete an original edited after the copy

`extension.js:4589-4615` copies items and looks them up in the refreshed catalog. The removal notification
at `extension.js:4659-4675` can stay open while editing continues. `removeOriginals` at
`extension.js:4680-4702` deletes recursively without checking for changed contents, dirty documents, new
files in a skill or a missing destination. A shared item missing from the refreshed catalog can still be
offered for removal. For Outside rows, `lib/outside.js:785-787` checks only the original's parent directory.

**Confirmed by inspection.** An edit made after copying can be absent from the destination when the user
accepts removal. Remote-SSH deletes permanently. The separate Create team repository flow already checks
fingerprints, dirty documents and location at `extension.js:5708-5719` and again before removal at
`extension.js:5758-5763`.

**Fix and regression test.** Share the original-removal safeguards between the two workflows. Verify that
the destination represents the original, accounting for renames and skipped links. Recheck each original
immediately before deletion. Exercise both Explorer and Outside entry points with an edited original, an
unsaved document, a newly added skill file and a removed destination. Leave affected originals in place.

### P1.4 — Creating a branch from a project pin changes the checkout shared by other projects

`lib/repos.js:379-391` allocates one checkout per repository and pinned branch. Two projects pinned to
`stable` share that checkout. `newBranchFlow` passes it to `createBranch` before updating the initiating
project's pin (`extension.js:3554-3578`). After publishing, `lib/contribute.js:251-277` changes the
checkout's upstream and renames its local branch in place.

**Reproduced with a disposable local Git remote.** Immediately after creating `next` from `stable`, the
checkout allocated to `stable` was on `next` and tracked `origin/next`. The path allocated to `next` was
different and did not yet exist. Another project still pinned to `stable` can use the wrong branch until
sync repairs the checkout. Edits saved during the push can remain in the checkout the initiating project
leaves behind and can block that repair.

**Fix and regression test.** Separate publishing the branch from following it. Preserve the old project
checkout and activate the new branch through its own allocated checkout. Test two projects pinned to the
same branch, create a branch from one, and verify both worktrees and upstreams. Include edits saved during
the push and a failed settings write.

### P1.5 — Inherited Git environment variables can redirect operations to another repository

`makeGit` passes the extension host's environment to Git in `lib/git.js:69-74`. Repository-specific
variables can override the intended working directory. The same runner handles status, staging, commits,
rebases and the hard reset and clean in `lib/sync.js:921-931`.

**Reproduced with a read-only status check.** With two temporary repositories, `GIT_DIR` and
`GIT_WORK_TREE` pointing to the outer repository, and the managed repository passed as the working
directory, `localChanges` returned the outer repository's untracked file. The risk to mutating commands
follows from their use of the same runner. The probe did not perform a destructive operation.

**Fix and regression test.** Remove inherited repository, worktree and index overrides from the production
Git environment. Keep intentional authentication, identity and transport settings. Verify the intended
checkout before destructive operations. Add a two-repository test to `test/git.test.js` that sets the
overrides inside the test, since `scripts/test.js:80-96` already strips inherited Git variables.

## P2 — Business logic and reliability

### P2.1 — A rename on a project branch can rewrite global selections

`migrateIds` in `extension.js:927-941` resolves enabled and excluded IDs against the current window's
catalog and writes the result to global settings. Explicit renames also update global IDs through
`extension.js:4238-4247` and `extension.js:4435-4438`.

**Reproduced with the selection model.** A globally enabled plugin excluded skill `old`. A project branch
renamed it to `new`. Normalizing the exclusion on that branch and applying the result to the original
catalog enabled `old` again. An individually enabled item can disappear in the same way.

**Fix and regression test.** Resolve branch-specific aliases when reading the selection. Keep the global
IDs usable in windows following other branches. Test both enabled and excluded IDs across two catalogs
where only the pinned branch contains the rename, including a rename initiated from that window.

### P2.2 — Commit and push can include changes that skipped validation

`extension.js:6362-6405` runs `confirmChecks` before asking for the commit message, acquiring the
repository lock and fetching the upstream. `commitAll` in `lib/contribute.js:34-47` then stages the entire
working tree with `git add -A`. The new-branch flow has a similar gap at `extension.js:3480-3569`.

**Confirmed by inspection.** A file added or edited while a dialog or fetch is pending can enter the commit
without being checked. A previous **Push anyway** choice can also cover a different set of problems.

**Fix and regression test.** Validate the staged content that will be committed. Bind any confirmation to
that content and recheck if it changes. Add a file with conflict markers after the initial check and verify
that both contribution paths stop for a fresh decision before publishing it.

### P2.3 — A failed partial-copy flush lets dependent commands continue

`syncPartials` in `extension.js:1750-1789` catches errors and schedules retries for some failures and busy
locks. `flushPartials` at `extension.js:1791-1798` waits for the attempt without learning whether all
pending edits reached the repository. Contribution, branch creation, rename and moving drafts rely on it.

**Confirmed by inspection.** A contribution can succeed while the latest copy edits are still pending.
A rename or draft move can also retire the copy before the retry succeeds.

**Fix and regression test.** Return a result per repository that distinguishes success, pending work,
conflicts and failures. Require dependent commands to handle that result and identify affected files.
Exercise a busy lock and a file read failure immediately before each operation. Verify that unrelated
repositories remain usable and a retry includes the pending edit.

### P2.4 — Valid names containing `.tmp-` disable copy watching and shorten recovery

`extension.js:1820-1822` ignores any copy event whose absolute path contains `.tmp-`. The cleanup rule at
`lib/materialize.js:1199` gives any holder containing the same substring a one-hour lifetime. The normal
retention period is seven days (`extension.js:752-755`).

**Reproduced for cleanup, confirmed by inspection for watching.** `review.tmp-beta` passes name validation.
Its generated holder was deleted after two hours with a seven-day cleanup threshold. The holder name also
makes the watcher ignore every edit below it.

**Fix and regression test.** Match the exact temporary build directory format or use a separate staging
directory. Test a legal plugin name and a nested filename containing `.tmp-`. Verify that edits sync,
ordinary holders survive for the recovery period and abandoned temporary builds still expire.

### P2.5 — Editing one MCP server can hide a teammate's update to another

`lib/updates.js:114-129` fingerprints each server separately. `lastChanges` at `lib/updates.js:247-267`
attributes changes by file. `computeMarks` at `lib/updates.js:327-342` automatically records an item as
seen when the last author is the user. `docs/development.md:1099-1104` mentions the attribution limitation.
The consequence extends to the user's unseen changes.

**Reproduced with the update model.** Given a teammate's change to server A followed by the user's change
to server B in the same file, the model advanced A's seen record without displaying an update mark.

**Fix and regression test.** Determine authorship from the changed entry or keep the mark when ownership
is uncertain. Use two commits by different authors touching different servers in the same configuration.
Verify that A stays reviewable and its diff still starts at the last version the user saw.

### P2.6 — Two windows can lose an acknowledgement for a file in the same skill

`extension.js:1294-1322` prepares a replacement skill entry from the displayed summary. Under the seen
lock, `mergeSeen` in `lib/updates.js:370-385` skips the update if the entire previous entry no longer
matches. This also rejects compatible acknowledgements of different files at the same HEAD.

**Reproduced with the update model.** Two acknowledgements for files A and B started from the same
summary. Applying A and then B retained only A. B remained marked after the user opened it.

**Fix and regression test.** Merge compatible per-file acknowledgements against the latest record under
the lock. Keep the revision guard and avoid reviving a completed or superseded entry. Test both orders,
a third unseen file, completion of the skill and a HEAD change between acknowledgements.

### P2.7 — Large polling intervals can become a one-millisecond timer

`package.json:76-82` sets a minimum for `teamPlugins.updateIntervalMinutes` and no maximum.
`extension.js:2513-2521` multiplies the configured minutes by 60,000 and passes the result to
`setInterval`. Even a skipped poll reads configuration and state at `extension.js:2533-2545`.

**Reproduced on Node 24.22.1.** A 30-day interval of 43,200 minutes produced a `TimeoutOverflowWarning`.
Node set the delay to one millisecond. Failed syncs can also queue repeated refreshes. Separately, changing
the setting to zero stops the periodic timer but leaves an already scheduled offline retry active
(`extension.js:654-669`, `extension.js:7022-7024`).

**Fix and regression test.** Bound the delay in both configuration and runtime validation, or schedule
long waits in smaller increments. Clear the offline retry when disabling polling. Test zero, the minimum,
the timer limit, an interval above it and disabling polling while a retry is pending.

## P3 — Preset consistency

### P3.1 — Renaming can invalidate a preset whose IDs contain surrounding spaces

`parsePresets` in `lib/presets.js:65-75` trims each ID before matching. `renamePresetIds` at
`lib/presets.js:174-205` compares the original strings directly.

**Reproduced with the preset helpers.** A preset containing `" review "` parsed successfully. After the
plugin was renamed to `reviewed`, the preset still named `review` and the parser reported an unknown ID.

**Fix and regression test.** Use the same ID normalization when reading and rewriting presets. Cover
surrounding spaces on both plugin and item IDs, including duplicates after normalization.

## Architecture and refactoring opportunities

### A. Separate partial-copy decisions from filesystem operations

`syncCopy` in `lib/materialize.js:498-984` combines copy identity, file discovery, ownership and selection,
generated MCP and hook files, case handling, three-way reconciliation and filesystem writes. Start with
the ordinary-file decision at `lib/materialize.js:920-967`. Give it explicit source, copy and baseline
states, including absent files and unknown baselines. Return the action and next baseline.

Test the decision table independently. Retain the filesystem tests for Windows case handling, links,
unreadable paths and conflict recovery. Keep identity checks ahead of any destructive operation.
This supports P1.1, P1.2 and P2.3 and extends the recommendation in 04-architecture.md.

### B. Centralize decisions that change a managed checkout

`lib/sync.js`, `lib/contribute.js` and `extension.js` share responsibility for locking, fetching, checking
and applying changes. A common decision point would help enforce 60-review-executable-updates.md across
background sync, Sync now, branch switches, Commit and push, Merge default branch and Discard local changes.

1. Identify the intended repository, checkout and branch.
2. Resolve the candidate revision and determine whether it needs approval.
3. Keep the current files available while the user reviews the candidate.
4. Revalidate the checkout and candidate under the repository lock after any interaction.
5. Apply only the reviewed revision, preserve local work and publish the resulting state.

Keep pending reviews independent so that one repository cannot stall the others. Test a newer candidate
arriving during review and each command that can consume a fetched revision.

### C. Extract workflows from the extension host incrementally

`extension.js` has 7,069 lines at the reviewed revision. Several decisions can be tested independently
of Cursor if the library receives the operations it needs as arguments. Keep direct VS Code API access
in `extension.js` and extract one workflow at a time when modifying it.

| Workflow | Starting point |
| --- | --- |
| Repository synchronization and scheduling | `extension.js:435` |
| Update tracking and acknowledgements | `extension.js:1086` |
| Project settings and overrides | `extension.js:2349` |
| Branch management | `extension.js:3062` |
| Repository creation and original replacement | `extension.js:4723` |
| Contribution commands | `extension.js:6261` |

The repository tree extraction listed in 04-architecture.md is already complete at this revision.
`extension.js:2235` delegates to `buildRepositoryTree` in `lib/treeModel.js:663`.

### D. Measure and reduce repeated full-catalog processing

`doRefresh` at `extension.js:471-491` schedules a complete `doApply` after each repository finishes.
Each apply can reread multiple catalogs, reconcile copies, update diagnostics, compute Git status and
refresh update summaries. The total work can grow quadratically with repository count.

This is a performance hypothesis. Measure startup and refresh with 5, 10 and 25 repositories, counting
catalog reads, file scans and Git invocations. Consider coalescing pending applies and reusing unchanged
catalogs while still displaying completed repositories promptly. Retain the safeguards against combining
a stale catalog with a newer HEAD.

### E. Consolidate duplicated infrastructure

- **Git URLs.** Share a parsed representation across `lib/repos.js`, `lib/remoteErrors.js`, `lib/invite.js`,
  `lib/pullRequest.js` and `lib/newRepo.js`. Preserve the different validation rules and existing clone keys.
  *(Done in `65-git-url-parser.md`: `lib/gitUrl.js`; the validation functions keep their own rules.)*
- **Filesystem helpers.** Move `removeTree` and case-sensitivity detection into a small filesystem module
  when changing their callers.
- **Locking.** Separate generic interprocess locks and heartbeats from stale Git index-lock recovery.
  Seen-record updates need only the generic behavior.
- **Original removal.** Share content verification, dirty-document detection and deletion eligibility
  between Share and Create team repository. See P1.3.
- **State persistence.** `rememberRepoNames` at `extension.js:896-912` writes shared JSON directly. Use
  atomic publication and protect the read-modify-write sequence from competing windows.

### F. Remove the catalog and presets dependency cycle

`lib/catalog.js:1005` loads `lib/presets.js` lazily. Presets imports `lib/authoring.js` for name validation,
and authoring imports the catalog. Extract the shared naming rules and validation into a dependency-free
module so that loading these modules no longer depends on initialization order.

## Test coverage and verification

The regression cases above focus on transitions between otherwise well-tested states. Prioritize the five
P1 cases. The current CI workflow exercises the libraries extensively, while most command orchestration
runs only in local Cursor scenarios. Extracting the decisions in section C would let CI exercise those
paths using plain Node tests. See also 06-tests.md.

The Python checks in `.github/workflows/checks.yml` test the VSIX checker. Consider also running
`scripts/check_vsix.py` against the actual artifact built in `.github/workflows/release.yml` before
publishing it.

| Check at the reviewed revision | Result |
| --- | --- |
| `node --check extension.js` | Passed |
| Biome 2.6.9 lint | Passed, 117 files |
| `node scripts/test.js --test-reporter=dot` | Passed |
| `python scripts/live_check_test.py` | 17/17 passed |
| `python scripts/check_vsix_test.py` | 9/9 passed |
| `python scripts/release_test.py` | 14/14 passed |
| `node scripts/live-test.js` | 23/23 isolated Cursor scenarios passed |

Verification ran on Windows. The sandbox blocked Git's shell and process management during initial runs.
The affected suites passed outside the sandbox. Linux and real Remote-SSH sessions were not exercised.
Focused probes used temporary directories, local Git fixtures and library-level inputs. The findings
identify which results were reproduced and which were established by tracing the code.

## Suggested order of work

1. Protect partial-copy ownership, conflicts and recovery (P1.1, P1.2, P2.4).
2. Protect original removal and isolate Git environments (P1.3, P1.5).
3. Fix project-branch checkout and selection isolation (P1.4, P2.1).
4. Bind contribution checks to the committed content and handle failed flushes (P2.2, P2.3).
5. Establish the shared checkout validation needed for 60-review-executable-updates.md.
6. Fix update tracking, polling and preset consistency (P2.5–P2.7, P3.1).
7. Extract workflows incrementally and use measurements to guide refresh optimization.
