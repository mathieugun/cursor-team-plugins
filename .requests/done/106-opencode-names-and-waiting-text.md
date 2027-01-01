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

## Acceptance

1. An agent with two names shows both in each list and preview, and a search by either finds it.
2. With a rename that waits, the lists show the name that runs; after the review, the new one.
3. An opened file that waits says so, from a team preset and from Catalog. One that doesn't wait says nothing.
   So for a server and an executable command, each with the line that is true for it.

## Measured before the plan (2027-01-01, OpenCode Desktop on macOS, and the manager with a test repository)

- OpenCode lists an agent by its `name:` also when its file is in a subfolder: `team/auditor.md` with `name: auditor` is `auditor`
  (live scenario `native`). Team Plugins calls it `team/auditor`. **Convert to OpenCode** always writes `name:`, so every converted agent
  in a subfolder has two names.
- With a rename that waits (`trusted-audit`, then `full-audit`), a session gets `trusted-audit`, and `getState` says `full-audit`, for a
  project and for Settings. Settings never works out the version that runs (`running` in `getState`).
- An update that disables an agent waits too: the accepted version still runs, and its row is among those that can't load, without any
  `openCodeName`.
- "An earlier version runs" isn't right for everything that waits:

| What waits | What is used until the review |
| --- | --- |
| A changed agent | The version accepted before |
| A changed MCP server | Nothing: it is stopped |
| A new agent, server or executable command | Nothing |

- An MCP server and an executable command wait too, and their opened file says nothing either.
- A file can wait without a sign on its row: an agent that only another project has ticked is paused in Settings, and has no mark in this
  project's Catalog. Its changes can be reviewed in Settings (`getDiff` finds them for every project).
- The viewer of Catalog can already draw a line under the title (`note` of `openViewer`). The one of the presets dialog can't.
- Baseline: 1956 tests, 1944 pass, 12 skipped.

## Decided with the user (2027-01-01)

Reviewer: agy.

- The line only: the accepted text isn't opened from there. **Show changes**, on the row in Catalog or Settings, has both texts.

- `reviewer (trusted-audit)` wherever the two names differ, subfolders included, in: Catalog (panel and Settings), **Active items**, **Needs
  attention**, **Project customizations**, **Temporary**, **Undo**, the team preset, the preset editor, the previews, **Add temporarily…** and the
  messages that name an item.
- **Active items** shows the name of what the project has loaded. An agent that was never accepted shows the name that it would have, as
  105-temporary-picker.md decided for names and permissions.
- The line in the viewer, from every place that opens a file, for agents, servers and executable commands:
  - `This version waits for your review. Until then, the version you accepted before is used.`
  - `This version waits for your review. It isn't used until you accept it.`
  - When the repository's state can't be read: `Whether this version waits for a review can't be told now.`
- Agents only for the names: 109-opencode-skill-id.md does it for skills, whose ID it changes first.
