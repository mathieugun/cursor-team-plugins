# 63. Validate incoming commits and reduce repeated refresh work

From the user (2026-12-12), items 5 and 7 in the suggested order of 09-full-code-review.md.

- Establish shared checkout validation for 60-review-executable-updates.md. Keep executable detection,
  diffs and interactive approval in request 60.
- Extract refresh scheduling and use startup and refresh measurements to guide optimization. Keep completed
  repositories responsive and retain safeguards against stale catalog and HEAD combinations.

The user also requested all five review fixes. Protect late edits during project cleanup, allow recovery
after a URL change, warn when the previous checkout may retain changes, reduce Git calls and verify the
upstream before reporting a checkout as current.
