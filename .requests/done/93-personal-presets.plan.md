# 93. Personal presets across repositories

See 93-personal-presets.md, 92-project-selection.md, 02-shared-code.md and 04-simple-rules.md.

## Choices

- Reuse the private preset ids, enabled and excluded lists and project references from request 92.
  The agreed 1.1.0 and 1.2.0 import and existing team files stay as they are. No release bump here.
- New presets and team imports start with today's items. Offer to keep whole plugins, including
  future items, when the source selected them that way. In the editor, each plugin has a separate
  choice for future items. A duplicate copies the exact choices. Keep unavailable ids and the
  original spelling of aliases, and let the user explicitly forget an unavailable choice.
- Saving the current setup creates a separate preset. Saving customizations into the current preset
  shows the shared changes first and clears only this project's customizations in the same write.
  Other edits and switches keep every customization. Deletion replaces explicit choices with an
  explicit replacement and changes the default only when deleting it.
- A team preset is copied once. Copying and switching are separate options. Show what the switch
  replaces and which servers and hooks it can turn on. A preset action never accepts changed code.
  Temporary additions and the split view belong to 95-temporary-additions.md and 94-my-setup-and-catalog.md.

## Implementation and checks

1. Keep composition, preset management and change previews in lib/. Check two projects, default followers,
   exclusions, aliases, unavailable items, whole and partial plugins, and replacements in Node.
2. Open the picker from the active name and Command Palette. Reuse its team flow after adding a repository
   or following an invite. Refuse stale edits under the setup lock. Keep team authoring separate with a
   repository-only preview and the usual publication path.
3. Exercise the commands with isolated Cursor, including cancellation, unchanged files and code review,
   and run the Node suite, syntax and lint checks before the local review commit.

## Verification on macOS

- The Node suite passed 1,624 tests with 12 skips. Syntax, Biome and whitespace checks passed.
- All 34 isolated Cursor scenarios passed. The five affected scenarios passed again after adding
  a check for a changed team declaration during confirmation. The new personal preset scenario
  exercises the actual commands and a second project recorded in the same private setup file.
- No Windows or Linux run, merge or push for this local review commit.
