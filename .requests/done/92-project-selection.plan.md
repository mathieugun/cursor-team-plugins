# 92. Private selection and editable copies

See 92-project-selection.md, 80-one-copy-system.md, 02-shared-code.md and 04-simple-rules.md.

## Boundaries and checks before implementation

- Cursor registers a plugin per window. The existing managed holder in 1.1.0 and the common holder in
  1.2.0 hash the source, registered folder and project override lists. Two presets with empty overrides
  would overwrite each other. Changing a list would strand a waiting edit in a different holder.
- Use one project per workspace file, otherwise the single folder. All windows with neither share a separate
  no-folder setup. Hash the URI, keeping workspace and folder distinct. Storage belongs to the extension
  host, so SSH has its own presets, project choices and copies. Reopening the same URI finds the same setup.
- One private setup.json per global storage directory, replaced atomically under its own lock. The first
  writer imports 1.1.0/1.2.0 global enabled and excluded even if empty. A damaged file is an error. Read
  again on apply, watch for replacements, and compare the latest project and preset under the repository
  lock before applying or flushing. This replaces the last-writer-wins copy-selection records.
- One holder per project and plugin, stable through every selection change. Under the repository lock adopt
  the old neutral holder once so pending changes and conflicts follow. Keep source, copy, pause and checkout
  checks. Different projects can run different files concurrently. Request 95 must separate simultaneous
  windows of one project when it introduces temporary choices, without changing paths mid-session.

## Changes

1. Keep selection composition in lib/. A tick sets the explicit sign. A plugin action replaces its item
   choices, a reset removes just the selected sign, and individual choices never turn into a plugin tick.
   Resolve recorded renames against each catalog. Preserve the existing OpenCode path.
2. Store presets by stable id and keep project choices separately. Offer basic personal save and switch
   commands for the checks here. Full management and team preset copies belong to 93-personal-presets.md.
   Until then applying a team preset adds choices here only and respects explicit exclusions.
3. Replace shared selection settings, menus, decorations and recommendations with a private list, removal
   and reset. Keep branch pin scopes. Route authoring, team presets and the sample through the new rules.
   Keep acceptance of paused code separate from selection changes.
4. Exercise simultaneous upgrade, reopening, aliases, switching and editing, projected files, pending edits,
   pauses and unchanged settings in Node and isolated Cursor. Run the suite including OpenCode and lint.

## Verification on macOS

- The Node suite passed 1,588 tests with 12 skips, including OpenCode selection and packaging. The new
  test/setup.test.js checks the import race, an intentionally empty Default, two projects with different
  presets and no customizations, edits, conflicts and adoption of a shared copy.
- All 32 isolated Cursor scenarios passed, including preset switching, unchanged branch pins and workspace
  files, pausing, authoring, the sample and multi-root workspaces. Node syntax and Biome lint passed.
- In a separate two-window check, two isolated Cursor profiles used the same temporary extension storage
  and local catalog. Both imported the same Default and registered distinct copies of a partial plugin.
  B excluded SQL. A kept SQL and saved an edited Default adding another skill. B received the new skill
  through the watcher and kept SQL off. Both kept their registered paths.
- Windows and Linux remain to be checked before merging. Remote-SSH identity was covered in the project
  key test only.
