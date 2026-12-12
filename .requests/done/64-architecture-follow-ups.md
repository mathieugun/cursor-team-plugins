# 64. Architecture follow-ups of the full code review

From the user (2026-12-12), the architecture items of 09-full-code-review.md:

> Extract the partial-copy decision logic and more workflows from `extension.js`, consolidate shared Git URL,
> filesystem, locking, and original-removal code, make repository-name persistence atomic, and break the catalog /
> presets dependency cycle.

## Decisions (2026-12-12)

- Six parts, one change, version stays 1.0.16:
  1. The partial-copy reconciliation decisions move out of `syncCopy` into a pure module (review item A).
  2. Filesystem helpers (`removeTree`, `caseInsensitive`, an atomic text write) and generic interprocess locks move to
     their own modules; the repository lock keeps the stale `index.lock` recovery (item E).
  3. Original removal: the content keys and Share's removal checks leave `share`/`newRepo` for one module, with the
     removal loop shared by Share and Create team repository; this also breaks the `share` / `newRepo` cycle (items E, C).
  4. Name rules move to a dependency-free module, so `catalog` requires `presets` normally (item F).
  5. `repo-names.json` is read, updated and written under a lock, and written atomically (item E).
  6. Project settings scopes (workspace and folder settings) are listed and read by one module (item C).
- Not in this request: the Git URL consolidation (kept as an idea in ideas.md), extraction of branch management and
  contribution commands (they belong with review item B and 60-review-executable-updates.md), refresh measurements
  (item D, partly done in 63-checkout-and-refresh.md).
