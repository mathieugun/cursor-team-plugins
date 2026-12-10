# Bugs and correctness review, 2026-11-29

Reviewed version `0.9.3` at `800ae35` by static inspection of `extension.js`, `lib/`, and `scripts/`, then cross-checked and re-ranked after a verification pass. Related reviews from the same pass: `04-architecture.md`, `05-code-smells.md`, `06-tests.md`. Earlier reviews: `01-review.md`, `02-review.md`.

## Tracked / resolved

- **P1 items 1–3** (stale-lock takeover race, unlocked initial partial-copy build, credentials in Git URLs): fixed in `32-lock-copy-and-url-safety.md`.
- **P2 items 5–7 and P3 items 8–15** (localized `git` output, `frontmatterField` divergence, wizard non-reentrancy, and the quick P3 fixes): fixed in `34-review-bug-fixes.md`.

## IPv6 follow-up

Fixed in `57-review-follow-up-fixes.md` #1, with regression tests for recognition of older global and project clone keys.

1. **IPv6 URL normalization (`lib/repos.js:39-55`).** *(P2, originally #4.)*
   `normalizeUrl` matches hosts with `[^/:?#]+` / `[^/:]+`, which stops at the first `:` inside bracketed IPv6 addresses (`ssh://[::1]:22/r.git`). Fix alongside URL parsing cleanup (`04-architecture.md` #4) while keeping existing clone-key compatibility (`legacyNormalizeUrl`) in mind.

   Rechecked on 2026-12-10 at `59aa100`. A Node probe gave `ssh/[::1]:22/r` for `ssh://[::1]:22/r.git` and
   `ssh/[::1]/r` for `ssh://[::1]/r.git`, so the same repository can still receive two keys. The related
   Add repository validation regression is described in `08-sample-and-follow-ups.md` #1. Both URL issues are
   tracked in `57-review-follow-up-fixes.md` #1.

## Dropped / skipped standalone work

- `selectedPrefixes` hooks filter (`lib/materialize.js`): hooks already have explicit handling in `syncCopy`, and there is no failing selection case. Revisit only if a failing case appears.
- `decorationEmitter` / `PluginTree._emitter` disposal and session `Set` growth (`extension.js`): no demonstrated lifecycle problem in normal single-activation Cursor sessions; fix opportunistically if touching activation/tree setup.
- Extra `await apply()` on failed child rename (`extension.js`): harmless small recovery cost; not worth standalone work.
