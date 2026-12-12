# 63. Checkout validation and refresh scheduling

## Context

63-checkout-and-refresh.md, .claude/implement.md, main 5a4df36. Keep 1.0.16 until release.

## Measured facts

- lib/sync.js and lib/contribute.js use mutable upstream refs for rebases, checkout and reset. Merge
  already uses hashes and a push lease. extension.js confirms Discard before resolving the reset target.
- Windows Node 24.22.1, 2026-12-12. For 5/10/25 simultaneous completions with distinct team-repo copies,
  doRefresh made 5/10/25 applies, 25/100/625 catalog reads and 200/800/5000 readdirSync calls.
  Git calls in the apply path were 90/330/1950 cold, 75/300/1875 warm. Controlled harness with real catalog,
  changes and update logic, fixed Git responses and in-memory seen data. Excludes sync, UI and copy work.
- Two repeat runs with syncAndApply made one pass, 5/10/25 reads, 40/80/200 directory scans,
  30/60/150 cold and 15/30/75 warm Git calls. Staggered completions can require more passes.

## Design and impact

1. Checkout implementer owns lib/checkout.js, lib/sync.js, lib/contribute.js, the Discard section of
   extension.js and its contribution and reset call sites, checkout, sync and contribution unit tests
   and test/live/contribute.live.js.
   Introduce one reusable candidate capture and validation API. Check the expected root, origin, symbolic
   branch, HEAD, incoming ref identity and exact commit. Bind upstream to the intended origin branch.
   Keep identity in memory. Compare again under the existing lock before applying. On drift stop with
   a clear retry message, without exposing credentials or recording success. Use immutable hashes for
   conflict checks and mutations. Keep initial clone and no-update behavior, deleted branch errors,
   autostash, switch recovery and push leases. No new UI for successful operations.
   - Background and manual sync share the same rebase and switch paths. Capture switch target after
     fetching the switch ref and verify local work is still safe before checkout.
   - Commit and push validates the incoming candidate for rebase accounting for its own local commit.
     Merge default validates before publishing and before local fast-forward, accounting for the tracking
     ref changed by its own push. Preserve the existing pushed-but-behind outcome.
   - Discard snapshots the target before confirmation, releases any lock during the prompt, compares
     again before reset and skips clean and partial-copy reset on refusal. Also cover resetPushedCheckout
     if it consumes upstream. Keep existing guards. No prompt under a lock or queued review.
2. Refresh implementer owns lib/refresh.js, doRefresh in extension.js, test/refresh.test.js and
   test/live/startup.live.js. Extract scheduling with injected operations. Start syncs in parallel.
   Schedule one apply for completions queued together, no timed delay. Completions during an apply
   get a subsequent serialized pass. Mark pending presets before apply and reveal after the covering
   pass. Log errors and continue. Await all work before offline retry. Preserve empty, targeted and
   apply-only paths, readAt/syncs checks, existing queue and direct VS Code calls in extension.js.

## Tests

- Real disposable repositories and injected ref changes. Exercise each incoming path with stable and
  moved targets, changed branch or HEAD, wrong root or origin, and refusal without unintended worktree
  writes or pushes. Include Discard drift at confirmation in isolated Cursor.
- Deterministic 5/10/25 bursts, delayed repo, arrival during apply, sync and apply errors, preset and
  reveal ordering, no overlapping passes. Check multiple repositories visible in isolated Cursor.

## Keep in step

Main agent owns request, plan, AGENTS.md module list, docs/development.md measurements and behavior,
docs/code-shape.md scheduling and Git rationale, README.md retry guidance. No migration or settings change.

## Commands

Baseline node scripts/test.js. Implementers run node --check extension.js and node scripts/test.js with
their test files. Main agent runs biome lint --error-on-warnings extension.js lib scripts test,
python scripts/live_check.py test --host gnosis and node scripts/live-test.js --jobs 3 (isolated).
Repeat controlled measurements. No hand checks required.

## Don't

No executable classification, approval flow, long-lived catalog cache, unrelated refactors, dependencies,
version bump, installs, commits by implementers, merge or push.

## Changes after review

- Preserve the failed branch rename case in test/contribute-branch.test.js. After the new upstream is set,
  a failed local rename can leave main tracking origin/topic. Bind Commit and push to the actual origin
  upstream and check the requested destination against it. Capture the symbolic local branch separately
  so a change to either identity stops the operation.
- After a successful push, skip the up-to-date record if checkout validation fails. For Merge default
  branch, report the successful push and suggest Sync now without immediately syncing a changed checkout.
  Keep the existing automatic sync when a saved file blocks the fast-forward.
- The sandbox blocked termination of a timer child in test/git.test.js. The unchanged main baseline outside
  the sandbox passed 882 tests with 3 skipped. Use the same environment for final checks.
- Review follow-up, findings 1 and 3. Replace project cleanup's hard reset and clean with a temporary
  index, a final diff-files check, a two-tree checkout and a mixed reset. Test a tracked edit, deletion
  and new file during validation. Warn when cleanup leaves work or fails, covered by branches.live.js.
- Finding 2. Capture the existing origin before Discard and compare it again after confirmation.
  Accept a rewritten URL for contribution only when Git verifies the destination. Test changed URL
  spellings, a different destination, and origin drift during confirmation.
- Findings 4 and 5. Batch branch and URL queries. The no-rebase push fixture fell from 57 to 38 calls.
  Compare the intended upstream before counting commits and test a different upstream level with HEAD.
