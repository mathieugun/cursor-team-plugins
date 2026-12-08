# 51. Show update marks and focused diffs for files inside a skill folder

## Problem

When a teammate updates a file next to a skill's `SKILL.md` (directly in the skill folder or in a subfolder, displayed
as child file rows under the skill since 39-skill-files.md), update tracking already marks the parent skill row as
`updated`, but two UX gaps make the change easy to miss:

1. **No mark or `Show changes` on the skill's child file rows**: `fileRows` in lib/treeModel.js creates `file` and
   `folder` rows without any update mark, badge or context value, and package.json binds `teamPlugins.showChanges`
   only to the skill item row (`child`), not to its child file rows. In the tree, the modified file row itself looks
   unchanged and offers no diff action.
2. **Unchanged files clutter the skill diff**: `openItemDiff` in extension.js lists every file in the skill folder
   at `leftRev` and `rightRev` (`updates.treeFiles`) and passes all of them alphabetically to `vscode.changes`. When
   only a sibling file changed, an unchanged `SKILL.md` still appears first in the multi-file diff, hiding the actual
   change below it.

## Scope

- Mark changed/added child file rows (and optionally ancestor folders) under an updated skill in lib/treeModel.js and
  extension.js, and offer `Show changes` on a skill's file rows to open that file's diff directly.
- Filter `openItemDiff` in extension.js to only the files that actually differ between `leftRev` and `rightRev`:
  open a single-file `vscode.diff` when only one file changed, and `vscode.changes` when two or more files changed.
- Add unit and live-test coverage (test/updates.test.js, test/treeModel.test.js, test/live/updates.live.js) for a
  commit that updates only a sibling file next to `SKILL.md` without modifying `SKILL.md`.

## Decisions (design review, 2026-12-08)

- Each file of a skill is its own unit, like an item: SKILL.md is the skill row, the other files their file rows. Each
  has its own mark, its own `Show changes` and its own seen state (opening or diffing a file marks only that file seen).
- The skill row stays `updated` while any of its files is unseen, with the same mark and badge as today; its tooltip
  names the changed files. Its `Show changes` opens only the unseen files, never padded with an unchanged SKILL.md.
- A `new` skill stays one unit (its file rows carry no mark).

## Out of scope

- Root skills (`SKILL.md` at the plugin root, whose sibling files are not listed in the tree).
- Plugin-level `scripts/` folders.
- Symlinks inside a skill folder pointing to files outside the skill folder.
