# Request 61: Fix P1 safety, isolation, and related findings from 09-full-code-review.md

Implement items 1, 2, and 3 from the suggested order of work in 09-full-code-review.md:

1. Protect partial-copy ownership, conflicts, and recovery (P1.1, P1.2, P2.4).
2. Protect original removal in Share and isolate Git environments (P1.3, P1.5).
3. Fix project-branch checkout and selection isolation (P1.4, P2.1).

## Approved decisions

- Implement all 7 findings together on branch `request/61-review-p1-safety-and-isolation` (version stays `1.0.16` until release).
- **P1.1**: Include `plugin.folder` in `holderName` when it differs from `path.basename(plugin.dir)` so folder-name collisions allocate a separate holder and preserve the previous holder for the 7-day recovery window (and let `warnDroppedConflicts` warn). Guard `syncCopy` against deleting a non-empty existing holder that holds conflicts or another child folder.
- **P1.2**: Include a canonical source identity (`plugin.dir`) in `holderName`, and verify `m.source` in `syncCopy` before any reconciliation or deletion. Preserve existing holders during migration (including older manifests without `m.source`).
- **P2.4**: Match only the exact temporary build directory suffix (`/\.tmp-\d+-[0-9a-f]{8}$/`) in `gcFiltered`, and remove the blanket `.tmp-` substring ignore from `startCopyWatcher` (relying on the existing `inside` check against registered `copyRoot` paths).
- **P1.3**: Share original-removal safeguards between Share and Create team repository. Verify catalog presence, no skipped links, no dirty open documents, parent path integrity, copy-time content fingerprint, and destination equivalence (accounting for `renameSkillName` and linked `SKILL.md`) before offering removal and again immediately before deleting each original.
- **P1.5**: Strip inherited Git repository/worktree/index/object override variables (case-insensitively) in `makeGit` while preserving authentication, identity, transport, and config variables; support explicit per-call `env` overrides. Verify the intended checkout via `git rev-parse --show-toplevel` before destructive operations.
- **P1.4**: Separate publishing a branch from following it (`follow = true` default, `follow = false` for project branches). For `follow: false`, never rename or re-point the old project checkout; when carrying local changes, build the commit with a temporary index (`GIT_INDEX_FILE` + `read-tree` + `add -A` + `write-tree` + `commit-tree`). Wrap `setProjectRepositoryBranch` in error handling; on success, if changes were carried and the old checkout's HEAD and working tree still match the pushed tree (no edits saved during the push), reset the old checkout to `@{u}` and clean it (otherwise preserve edits saved during the push and notify the user), then activate the new branch through its own allocated checkout (`refresh({ sync: true })`).
- **P2.1**: Record `projectBranchRepos` on the merged catalog. Skip project-branch repositories in `migrateIds` and `renameCommand`'s global `renameUserIds`. Preserve raw global IDs for project-branch aliases when writing global selections (`onCheckboxChange`, `enableNew`, `offerPresets`).
