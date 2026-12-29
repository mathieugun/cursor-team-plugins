# 100. Personal presets and team starting points in OpenCode

**Status.** Draft, after 99-opencode-project-selection.md. Carry over the workflow of
93-personal-presets.md. Team repositories stay read-only in OpenCode.

## Why

I use the team's Backend preset, leave out its tickets server and add a rule from another repository.
I want to reuse that combination without imposing it on the team. I also want to see what OpenCode
can actually use before I choose a preset written in Cursor.

## Settings owns the library

- **My presets** shows the default, contents and counts. Offer **New preset…**, **Duplicate**,
  **Rename**, **Edit…**, **Make default** and **Delete**. Use stable references. A rename follows
  every project using the preset. Changing the default moves only followers.
- Edit the preset's own contents across repositories. Show individual items and a separate choice
  to follow future items in each plugin. Keep unavailable choices and their original spelling unless
  explicitly removed. Duplicating preserves the exact choices. Don't silently turn the last tick into
  a whole plugin. Use the same rule for names containing a slash as 98-setup-review.md.
- Before a shared change, explain who follows it and preview additions, removals and future choices.
  Include changes hidden by this project's exclusions. An in-use preset needs a replacement before
  deletion. Keep at least one preset. Explicit choices stay explicit, even when replaced by today's default.
- **Team presets** reads teamPresets in .cursor-plugin/marketplace.json. Show the repository and
  description, supported items, omissions and reasons. Let me inspect files and **Make a personal copy…**.
  Offer this after adding a repository, with an easy way to skip. Copying in Settings activates nothing.
  A team and I can both have a preset called Backend.

## The panel chooses what this project uses

- Click the current preset to choose from **My presets** and **Team presets**. Identify the current
  choice, default, source and item counts. Add the estimate from 103-opencode-current-setup.md when
  available. **Manage presets…** opens Settings.
- **Use in this project** replaces the base and keeps every project choice. **Use default** resumes
  following. Show what the switch gains and loses. A team preset offers **Copy and use in this project…**
  with an explicit confirmation, or just a copy. Both kinds can be added temporarily with request 102.
- **Save current setup as…** creates a personal preset from lasting choices and leaves the project
  on its existing preset. For copies and saves, offer today's items first and an explicit choice to
  follow already selected whole plugins, keeping exclusions. Later edits to the team's list never
  change a copy. Updates to the contents of chosen items still apply.
- **Save customizations to preset…** shows the effect on all users of that personal preset. On
  confirmation, update the preset and clear only this project's customizations in one change.
  Keep **Reset project customizations** separate. Neither save includes temporary additions.

## What can run

Use OpenCode's classification and converted files. Show unsupported rules, hooks, missing or invalid
versions and name collisions separately from usable items. A finite team copy takes only the usable
items shown. A project collision doesn't erase a portable choice. Explain what following a plugin
can add later. Keep existing unavailable selections when editing a personal preset.

Call out newly enabled agents, servers and scripts, including permission implications and the trust
of local clones. A preset action never accepts changed code. Cancel or refuse stale choices without
changing the setup, publication, running tools or approval record. Recheck the team declaration, source,
target project and shared setup when saving. Keep secrets out of previews.

## Checks

1. Copy Backend, add a second repository's always-applied rule, exclude tickets and save. Use the result
   in A and B. Change the team list, then edit and rename the personal preset. Check both actual loads
   and clean repositories. Compare an explicit choice with a default follower.
2. Switch away and back with a redundant minus in A. Save A's customizations into the preset. Check
   the preview, B's independent overrides and a third project opened later. Replace a deleted default.
3. Preview a mixed Cursor preset with a glob rule, hooks, a converted agent and a paused server.
   Cancel, change the declaration during confirmation, and try a concurrent edit from another window.
   Check finite versus following copies after a new item arrives.

Use lib/personal.js, lib/presetActions.js and lib/presets.js. Share the review decisions in lib/ with
Cursor, passing the kinds and capabilities each host supports. Keep native controls in opencode/gui/.
