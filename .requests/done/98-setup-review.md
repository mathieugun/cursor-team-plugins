# 98. Keep saved exclusions, Undo and Catalog counts true to My setup

**Target.** Cursor, before v2.0.0. Review of 92-project-selection.md through 97-setup-walkthrough.md.
Keep the agreed 1.1.0 and 1.2.0 import and the existing IDs. No version bump or release here.

## Saving an exclusion can turn a server on

Start with the whole plugin team:@org/review in Default. It has a skill and an already accepted MCP server
called lint. Untick just lint in this project. **Save customizations to preset…** reports no change, clears
the project exclusion and selects lint again. This can start a command the user deliberately turned off.
Fix this before release.

- lib/selection.js (customize and combinedSelection) treats the first slash as the end of the plugin
  name. A catalog can contain both @org and @org/review. Use the actual owner. A whole-plugin action
  replaces that plugin's child choices only. An item action never changes the future-items choice.
- Check the same assumption in previews, personal snapshots, team exports and moves. Preserve unavailable
  and aliased choices. If ownership is ambiguous, refuse a destructive change with an explanation.
  Keep the existing restrictions on what a recorded rename can turn on.
- Exercise both personal save actions, following future items and taking today's items. Compare the preview,
  the reloaded selection and the registered files in two projects. Saving into Default must say that lint
  will go off in the preset, keep it off here after clearing the override and respect the other project's
  own choices. Verify cancellation, reset, whole-plugin on/off and a sibling with a common prefix.

## Undo after a recorded rename

Untick a preset skill in **Active items**. Receive an update renaming it before clicking **Undo**.
The exclusion now resolves to the new ID. extension.js (undoUntickCommand) still removes the old ID
from the normalized choices and nothing comes back.

- Restore exactly the previous project choice and select the restored row under its current name.
  Keep the saved spelling usable on a branch before the rename. Never accept changed code through Undo.
- Test an inherited skill and a project addition, a plugin rename, and a renamed server with a pending
  change. A different project choice still cancels Undo. Never apply it to an unrelated item.

## One active count

Select one skill of two, then fail registration. The repository says 0/2 while its plugin can still
say 1/2 and charge tokens. lib/treeModel.js uses the active set on the repository and the requested
selection after pauses on the plugin.

- Use the same evidence of delivery for plugin counts and active costs as for the repository, My setup
  and the status bar. Keep selection checkboxes independent, the reason under **Needs attention** and
  clearly labelled estimates for prospective choices. Unknown during startup stays unknown.
- Check a failed registration, a copy still serving the previous subset, a paused item, an overlapping
  temporary addition and recovery. Compare the counts with the files actually registered.

## Finish the walkthrough and checks

- Replay the two-project journey in README.md with scripts/make-demo.js. changelog.mdc is a rule.
  The fixture currently gives about 67 tokens, 190 with debugging and cut-release, then 88 after
  keeping trace-requests and clearing the additions. Use reproducible figures and align the recording steps.
- Recapture docs/media/sidebar.png, docs/media/what-changed.png and docs/media/demo.gif with the new
  workflow. Check the welcome actions, narrow sidebar, keyboard, picker focus, folded updates and
  blank-view recovery in signed-in Cursor.
- Add failing regression tests for the three behaviours above, then exercise the commands in isolated
  Cursor. Finish the outstanding checks in 97-setup-walkthrough.plan.md, including Windows and Linux
  and, with the user's approval, Remote-SSH. Record which checks actually ran and any still outstanding.
