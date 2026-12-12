# 62. Fix P2 and P3 reliability findings from full code review

From the user (2026-12-12), splitting items 4 and 6 of 09-full-code-review.md ahead of the architectural follow-ups (items 5 and 7):

- **P2.2 — Commit and push can include changes that skipped validation**: bind pre-push checks (`lib/checks.js`) to the exact content being committed in both **Commit and push** and **Create/Push to a new branch**, and stop for a fresh decision if files or problems change after the initial check.
- **P2.3 — A failed partial-copy flush lets dependent commands continue**: return a per-repository flush result distinguishing success, busy lock, conflicts, and errors, and require dependent commands to stop for the affected repository (naming affected plugins/files) while leaving unrelated repositories usable.
- **P2.5 — Editing one MCP server can hide a teammate's update to another**: resolve MCP server authorship per server entry (falling back to uncertain/marked when history cannot prove the user authored that server's change) so editing server B does not auto-mark server A as seen.
- **P2.6 — Two windows can lose an acknowledgement for a file in the same skill**: merge compatible per-file skill acknowledgements against the latest seen record under the seen lock while preserving the revision guard and never reviving a completed or superseded entry.
- **P2.7 — Large polling intervals can become a one-millisecond timer**: bound `teamPlugins.updateIntervalMinutes` in `package.json` and at runtime so it never overflows Node's 32-bit signed timer limit, and cancel any pending offline retry when polling is disabled (`0`).
- **P3.1 — Renaming can invalidate a preset whose IDs contain surrounding spaces**: normalize preset entry IDs with `.trim()` in `renamePresetIds` to match `parsePresets`, including deduplication after normalization.
