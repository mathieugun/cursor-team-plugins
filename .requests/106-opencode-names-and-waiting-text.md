# 106. Show an OpenCode agent's own name, and say when an opened file waits

Found by the review of 105-temporary-picker.md (2026-12-31). OpenCode only. Both were so before request 105.

## The name

An agent's OpenCode version can have another name than its file: `reviewer.md` with `name: trusted-audit`. OpenCode lists it as
`trusted-audit`, and every list of Team Plugins as `reviewer`: Catalog, **Active items**, the presets, the previews and **Add
temporarily…**. A search for `trusted-audit` finds nothing.

- Show both names where they differ, for example `reviewer (trusted-audit)`, and find both in a search.
- Use the name of the version that runs, not that of an update that waits (`runningNames` in `opencode/effective.js`). What
  `getState` gives as `openCodeName` is still that of the clone; no view uses it today.

## The text that waits

Opening an agent from a team preset or Catalog shows the repository's text (`getItemFile`). While its update waits for a review, an earlier
version runs, maybe with other permissions, and nothing says so.

- One line in the viewer: `This version waits for your review. An earlier one runs.` For one never accepted: that it doesn't run yet.
- To settle: whether the accepted text can be opened too, or the review's comparison is enough.

## Acceptance

1. An agent with two names shows both in each list and preview, and a search by either finds it.
2. With a rename that waits, the lists show the name that runs; after the review, the new one.
3. An opened file that waits says so, from a team preset and from Catalog. One that doesn't wait says nothing.
