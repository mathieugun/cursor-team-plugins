# Plan for request 31

## Context

- Request `31-nested-commands-and-agents.md`. Workflow notes `.claude/implement.md`. Base `7ae52f0` on `main`.
- `package.json` stays at `0.9.3`. The version is bumped at release.
- Entry points are `readCatalog` and `readChildren` in `lib/catalog.js`, `buildTree` in `lib/treeModel.js`,
  `syncCopy` in `lib/materialize.js`, and `renameCommand` in `extension.js`. `lib/context.js` formats the item
  tooltips. Settings and update tracking use the path-based item IDs.

## Measured facts

- With Cursor 3.32.10 and Node 24.22.1 on Windows on 2026-11-29, a scratch fixture run through the bundled agent
  host's `4846.js` module `72467.Y_` loaded `.markdown` files several folders deep in both kinds. Nested `.txt`
  was accepted for commands only, and `.MD` was ignored. String and empty declarations each overrode their default
  folder. In-plugin file and directory links worked, including links at `commands/` and `agents/`. Targets outside
  the plugin were skipped. A link cycle terminated.
- The same probe returned the first file for a normalized name. Cursor uses the frontmatter name or filename stem
  and visits files before descending into child folders. Distinct frontmatter names both reached agent-host
  discovery even with equal basenames. Workbench source shows a further command deduplication by filename.
- Workbench `_gatherCursorCommands` sends the selected command's trimmed, frontmatter-free body with arguments
  expanded. Agent-host parsing gives a subagent the trimmed body as its prompt. Client request context carries
  that prompt and its description separately. Server-side prompt assembly and billing were outside the probe.
- A local Node scratch probe with two nested `plugin.children` entries confirmed that `syncCopy` excluded one by
  its nested file path and retained selected files. `renameItem` moved the nested file within its folder but
  returned a flattened ID. Source inspection confirmed that New and Share with team write top-level files with
  validated single-component names.
- Baseline `python -B scripts/live_check.py test --host gnosis` passed in Node 24.22.1 (Windows 554 passed, 2
  skipped, Linux 537 passed, 19 skipped). `node --check extension.js`, Biome and the 12 Python tests also passed.

## Design

- For the existing default command and agent paths, recurse into folders. Use the current case-sensitive extension
  sets. Sort the relative paths deterministically within each kind and keep the existing order of kinds. IDs include
  the full relative filename with `/` separators, such as `team:review/commands/build/run.md`. The flat item label
  and update name use the kind-relative path with the extension removed (`build/run`). Top-level names and IDs keep
  their current form. Follow files and directories resolved within the plugin. Stop link cycles, skip `.git`, and
  list distinct logical paths so each can be left out of a partial copy, including names Cursor may shadow while
  another file is enabled. Reuse the catalog's recursive Markdown walk where it keeps declared rule behavior intact.
- Keep the existing manifest gating for command and agent discovery. The source-side partial-copy walker skips a
  supported file of an active default command or agent folder if its path goes through a link outside the plugin.
  This prevents those links from turning into active files in a registered copy without rows. Apply the existing
  file ownership and two-way sync rules to the discovered paths, including the existing safeguards for edited
  files in a reused partial copy. Whole-plugin selections include the discovered items. Item-by-item selections
  cover the IDs already enabled. No settings rewrite is needed for discovery.
- Rename pre-fills the leaf stem, identifies the full path in its prompt and keeps the folder and extension. Check
  clashes against sibling files of all supported extensions. Keep existing validation of a single-component name.
  Update a frontmatter `name` matching the old stem and use the full relative path in old/new IDs and the rename
  record. The existing enabled/excluded updates and project rename resolution use those IDs. Scaffolds and project
  item copies keep their top-level destinations. Distinct filenames can exist in separate folders even when Cursor
  gives a colliding invocation name precedence.
- Store the trimmed Markdown body length for commands and agents with a nonempty body and no error from the item
  checks, including top-level items. Compute the estimate at four characters per token, rounded up as elsewhere.
  The item tooltip says `When run (~N tokens of instructions)` for commands and
  `When launched (~N tokens of instructions)` for agents. Count only instruction text for that item. Keep plugin,
  status and view text and totals on the current skill and rule model. An agent with instructions and a missing
  description can still have a size estimate alongside the warning.

## Impact and tests

- Extend `test/catalog.test.js` for both kinds with files several levels deep, extension matching, same leaf name
  across folders, preserved top-level IDs, command/agent manifest overrides and in-plugin link handling. Add an
  estimate case with frontmatter, body trimming and malformed frontmatter. Preserve unrelated catalog tests.
- In `test/materialize.test.js`, exercise copy from the real catalog with nested items selected and excluded in the
  same folder. Check a repo-internal but plugin-external link under a default component path stays out of the
  partial copy and unrelated support files still copy. Use suite conventions for symlink tests.
- In `test/rename.test.js`, cover nested command and agent rename, extension and old stem handling, full IDs and
  marketplace record, rejection of sibling clashes across extensions, and successful rename when only the top
  level has the same stem. Verify top-level scaffolding/sharing rules still use top-level paths.
- Add a focused check in `test/context.test.js` for item tooltip text and aggregate cost isolation. Add/update an
  isolated scenario in `test/live/` for flat rows, per-item and per-chat tooltips, untick and tick with the
  registration/copy, and Rename through the extension with the nested ID in settings and the record. Use a generic
  fixture local to the scenario.

## Keep in step

- `README.md` repository layout, setting ID forms, known limits, Rename, and context cost documentation.
- `docs/development.md` discovery, partial copy, rename, context cost model and known limits. Document invocation
  name collisions and the meaning of the estimate. `docs/code-shape.md` explains the discover/copy link boundary.
- `AGENTS.md` catalog layout if the exposed helpers or item fields warrant it. Keep it under 24,000 bytes.
- `.claude/implement.md` record the verified loader observations with date, release and method.
- Leave `package.json` at `0.9.3`. Settings, commands and menus already support item rows and require no additions.

## Commands

- Baseline and final `node --check extension.js`, `python -B scripts/live_check.py test --host gnosis`,
  `biome lint --error-on-warnings extension.js lib scripts test`, and `python -B scripts/live_check_test.py`.
- Final isolated Cursor `node scripts/live-test.js` for the new scenario and the related selection, rename,
  and context scenarios. Project notes authorize the isolated profile. The live harness can verify the tree's labels,
  tooltips, registered path, copy contents and settings, so no user-run hand checks are needed for this scope.

## Don't

- Keep declared command and agent paths, nested project imports/sharing, and the general partial-copy conflict
  protocol outside this change. Keep unrelated code, the user's Cursor installation and settings out of the work.
- The implementer owns code, tests and affected repository docs, except this request and plan. Leave Git commits
  and verified workflow notes to the main agent.

## Changes after review

- A reused partial copy drops unchanged action files that are now reached through links leaving the plugin. It
  preserves edited files without writing through those links. A selected source file sharing a folded case key
  prevents cleanup under that key.
- The outside-link Rename test now verifies two guards. The catalog omits the outside path, and a stale descriptor
  passed directly to `renameItem` still gets the existing write-boundary error.
- Rename preserves the extension of a nested extension-only filename such as `build/.md`.

## Verification

- Final Windows and Linux suite passed on 2026-11-29. Windows had 563 passes and two platform skips. Linux had
  546 passes and 19 platform skips. The syntax check, Biome, 12 Python tests and `git diff --check` passed.
- Isolated Cursor 3.32.10 passed `nested-actions`, `selection`, `rename`, and `context`. The test shell supplies
  empty numbered Git config values that Cursor drops from its child environment. The retry encoded the same
  entries in `GIT_CONFIG_PARAMETERS` after checking byte-for-byte equality of `git config --list --null`.
