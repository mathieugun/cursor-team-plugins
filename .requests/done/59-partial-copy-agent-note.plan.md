# Plan for request 59

## Context

- Request `59-partial-copy-agent-note.md`. Workflow notes `.claude/implement.md`.
- Version stays at `1.0.15` until release from `main`.
- `extension.js` calls `lib/materialize.js` from both registration and watched partial-copy sync, under the repository lock. The implementation belongs in `lib/materialize.js` so both entry points behave alike.

## Measured facts

- Source inspection of `copyRootOf`, `syncCopy`, `startCopyWatcher` and `mergeCatalogs` confirmed the registered folder is a child of the holder, only the registered subtree is scanned for copy edits, and merged plugins expose the display names as `pluginName` and `repo`.
- Source inspection of `syncCopy` and `withoutDefaultHooks` confirmed the default hook file can be omitted entirely, a manifest can return to ordinary two-way sync when its hook declaration is removed, and an edited filtered MCP file is kept locally and reported without reaching the source. These branches determine which files the note describes.
- Baseline `node scripts/test.js materialize hooks repos --test-reporter=dot` passed with 151 tests. The sandboxed attempt failed creating junctions with `EPERM`; the same baseline passed outside the sandbox.

## Design

- Place `README.md` beside the registered plugin folder at first materialization.
- Identify the plugin, team repository, and absolute source plugin folder. Tell readers to edit ordinary files in one place, expect sync within about a second while Cursor is open, use **Conflicts** for competing edits, and use **Local changes** and **Commit and push** on the managed clone. The source path also works for local repositories.
- List the sorted, plugin-relative paths of the files handled one-way in the copy, using the existing MCP or hook generation branches. List generated files that have a source, including filtered MCP files whose local edits are being kept. Leave out dropped files and manifests that have returned to two-way sync. Tell readers to edit the source as local edits to generated files never sync back and may be overwritten.
- Compare the note text on each successful sync and write it atomically only if it differs or is missing. A failed note write logs the absolute path in the final holder, and a later sync retries it. Copy registration and sync continue.
- Record the absolute `source` and relative note filename `note` as optional additions to the v2 record. Refresh them during ordinary sync, including when migrating older records with no other changes. Preserve them during conflict resolution and Discard. Keep existing record recovery and copy semantics.

## Impact

- Change `lib/materialize.js`, focused tests in `test/materialize.test.js`, and the existing registered-copy scenario in `test/live/selection.live.js`.
- The note is holder metadata, outside the registered folder and the two-way file sync. A source plugin's own `README.md` remains a normal plugin file.

## Tests

- First build and existing copy with a legacy v2 record produce the note and metadata, using the correct absolute source and display names. An unchanged sync leaves the note untouched. A source plugin README and a holder README stay separate.
- Filtered MCP, a stripped manifest, and a retained default hook projection are listed in sorted order. A dropped hook file and dropped MCP file are omitted. Removing the hook declaration or changing the MCP configuration updates the note in place. One-way edits remain out of the source.
- A failed atomic note write leaves sync usable and retries on a later sync.
- Existing conflict resolution and Discard paths preserve the metadata. The isolated Cursor selection scenario checks the holder beside the real registered location and confirms the note does not reach either plugin tree.

## Keep in step

- Add one line under editing in `README.md`. Document the placement, optional record fields and update rule in `docs/code-shape.md` and `docs/development.md`.

## Commands

- Baseline `node scripts/test.js materialize hooks repos --test-reporter=dot`.
- Final `node --check extension.js`, `node scripts/test.js`, `biome lint --error-on-warnings extension.js lib scripts test`, and `git diff --check`.
- Python CI checks `python scripts/live_check_test.py`, `python scripts/check_vsix_test.py`, and `python scripts/release_test.py`.
- Isolated Cursor `node scripts/live-test.js --jobs 3`. The scenario verifies the on-disk contract without asking a Cursor agent to interpret the note, so the requested behavior needs no hand check.
- Before merging, `python scripts/live_check.py test --host <test-host>` checks Windows and Linux. A merge still requires the user's approval.

## Validation results

- Full Node suite with Node 24.22.1 passed on Windows (855 passed, 3 platform skips) and Linux (839 passed, 19 platform skips).
- All 23 isolated Cursor scenarios passed. The selection scenario checked the note and record beside the folder Cursor registered and confirmed the note stayed outside both plugin folders.
- Syntax, Biome, whitespace and all three Python CI checks passed on Windows.

## Changes after review

- When a cached catalog still lists a deleted MCP source, keep the edited copy under the existing sync rules and omit it from the README's source-edit list.
- Put the final holder's `README.md` path in failed-write messages. The first-build test checks this path even when the write failed in the staging folder.

## Don't

- Add a file to the registered plugin namespace, ship an agent skill or rule, or alter copy selection, conflict handling, or one-way sync. Leave commits to the main agent.
