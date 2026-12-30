# Plan: 98. Keep saved exclusions, Undo and Catalog counts true to My setup

## Goal

Fix the three pre-v2.0.0 review findings (slash-named plugin ownership in saved exclusions/presets/moves, Undo after a
recorded rename, and unified delivery-based active counts/costs on Catalog plugin rows), align the two-project demo
walkthrough and figures, and record all automated and remaining hand checks.

## Design choices

1. **Catalog-backed ownership across selection, presets, snapshots, exports and moves (`lib/selection.js`, `lib/repos.js`,
   `lib/personal.js`, `lib/presetActions.js`, `lib/presets.js`, `lib/temporary.js`, `lib/rename.js`, `extension.js`).**
   - Add a shared catalog ownership index in `lib/selection.js` (`CHILD_SUFFIX = /^(?:skills\/.+|rules\/.+|commands\/.+|agents\/.+|mcp\/.+|hooks)$/`).
     Every known plugin (`plugin.name`), known child (`c.id`), and synthetic hooks ID (`${plugin.name}/hooks`) resolves by
     actual catalog ownership rather than splitting on the first `/`.
   - Refuse destructive changes with a clear `Error` when ownership is ambiguous (for example, an ID matching both a plugin
     and a child/hooks of another plugin in the catalog, an unavailable ID matching `CHILD_SUFFIX` under two or more
     plugins, or an unavailable whole-plugin override with dependent stored entries).
   - Update `customize(catalog, project, id, checked)` to take `catalog` first:
     - Reset (`checked === undefined`) removes only exact `other === id`.
     - Item ticks/unticks replace only `id` and never change the whole-plugin choice.
     - Whole-plugin ticks/unticks replace only `P`, `P`'s known children (and `${P}/hooks` when not a separate plugin),
       and unambiguous unavailable children of `P`; sibling and nested plugins (such as `@org/review` when acting on
       `@org`, or `@org/review-extra`) are untouched.
   - Update `combinedSelection(catalog, user, project)` to take `catalog` first, applying whole-plugin overrides and
     item-level overrides per actual owner (so unticking `team:@org/review/mcp/lint` when `team:@org/review` is enabled
     in `Default` records `team:@org/review/mcp/lint` in `excluded` instead of dropping it), while preserving unavailable
     choices and refusing ambiguous destructive merges.
   - Update `moveChoices(catalog, user, project, from, to)` and `preserveAliases(catalog, raw, next)` to resolve plugin
     ownership through `catalog` instead of `id.split('/')[0]` / `startsWith(from + '/')`.
   - Update `followRenames(catalog, id)` in `lib/repos.js` to match plugin-level rename prefixes only where the remainder
     matches `CHILD_SUFFIX` (unambiguous single match), fixing slash-named plugin renames for non-restricted kinds and
     preventing prefix bleed from `@org` to `@org/review`, while keeping `LEADS_TO` unchanged.
   - Update `lib/personal.js` (`snapshot`), `lib/presetActions.js` (`preview`: use `catalog.plugins` for `Follows future
     items` / `Stops following future items`), `lib/presets.js` (`presetChanges`, `presetOfSelection`, `renamePresetIds`),
     `lib/rename.js` (`recordRename`), `lib/temporary.js` (`moveEntries`), and `extension.js` (`snapshotChoice`,
     `savePresetCommand`, `showWhatChanged`, `moveDraftChoices`, `applyTicks`, `changeCustomization`, `keepInProject`).
   - Keep `opencode/manager.js` out of scope (report its `localEntries` `id.split('/')[0]` finding separately).

2. **Undo after a recorded rename (`lib/setup.js`, `extension.js`).**
   - Add pure `resolveUndoTarget(catalog, undo)` and `restoreUndoProject(data, key, undo)` in `lib/setup.js`:
     - At untick time (`untickActive`), capture the exact raw project entry before mutation (`hadBefore`, cloned
       `rawBefore` of `data.projects[key]`), plus `{ projectKey, id, plugin, repoKey, kind, label, covered, after }`.
     - `resolveUndoTarget(catalog, undo)` follows renames (`followRenames`) and verifies the target is still a child item
       of the same `repoKey` and `kind`, and not an unrelated item reusing an ID that `catalog.renamed` maps away. If
       invalid or unrelated, Undo is cancelled and never applied.
     - `restoreUndoProject` restores the exact raw project entry (keeping branch-before-rename spellings intact) only when
       `JSON.stringify(setupOf(data, key)) === undo.after`.
     - `undoUntickCommand` never calls `acceptTurnedOn` (so a renamed server or script with a pending code change comes
       back paused) and reveals `active:${target.id}` only if restoration succeeded.

3. **One active count (`lib/treeModel.js`, `extension.js`).**
   - Pass `active` (`Set | null`, default `null`) from `buildRepositoryTree` into `buildTree` so Catalog plugin rows use
     the exact same delivery evidence (`setupTree.activeItems`) as the repository row, **My setup**, and the status bar.
   - When `active === null` (startup): omit plugin `x/y` and active `~N tokens`, and never claim `In every chat` in the
     tooltip (unselected plugins still show prospective `If enabled, in every chat`).
   - When `active` is known (`Set`):
     - Compute `delivered = plugin.children.filter((c) => active.has(c.id))`.
     - Show `${delivered.length}/${plugin.children.length}` whenever `partial || (raw.active && !pausedWhole && delivered.length < plugin.children.length)`.
     - Show `~N tokens` in description and `In every chat` in tooltip from `costOf(delivered)` only when `delivered.length > 0`.
     - When `delivered.length === 0` and `e.active` (selected, not paused, failed registration / 0 delivered), show no
       active tokens in description and label the tooltip estimate `If loaded, in every chat`.
     - Keep selection checkboxes (`checked`, `partial`, `checkboxTooltip`) independent of delivery and keep failure reasons
       in **Needs attention**.

4. **Walkthrough, demo script, docs and verification (`README.md`, `scripts/make-demo.js`, `docs/code-shape.md`, `test/`).**
   - Fix `README.md` (`docs/rules/changelog.mdc` is a rule, not a skill; update the two-project walkthrough token figures
     to match `scripts/make-demo.js`: `~67`, `~190`, then `~88`).
   - Align `scripts/make-demo.js` recording steps with the two-project walkthrough (`Full-stack`, `acme-api` untick,
     temporary `debugging` + `cut-release`, **Keep in this project** on `trace-requests`, clear temporary additions).
   - Add unit regression tests in `test/selection.test.js`, `test/personal.test.js`, `test/presetActions.test.js`,
     `test/presets.test.js`, `test/repos.test.js`, `test/rename.test.js`, `test/temporary.test.js`, `test/setup.test.js`,
     and `test/treeModel.test.js`.
   - Add isolated Cursor live scenarios exercising all three fixes end to end (slash-named plugin save/reload/two
     projects/sibling prefix/reset/cancel, Undo after skill/plugin/server rename & pending code change, and plugin counts
     vs registered files across failed registration/stale copy/paused/temporary/recovery).
   - Run Node tests, Python checks, Biome lint, and isolated Cursor live scenarios (and Linux remote suite if reachable),
     and record which checks ran and which remain (signed-in Cursor visual/keyboard checks, recaptured media, Windows,
     Remote-SSH requiring approval).

## Verification checklist (recorded results)

### Checks run and passed
- [x] Failing regression tests written before fixes (Parts 1, 2, 3, OpenCode `localEntries`, and review round) and verified failing on unfixed code
- [x] `node --check extension.js`
- [x] `biome lint --error-on-warnings extension.js lib opencode scripts test` (239 files, 0 warnings/errors)
- [x] `node scripts/test.js` on macOS (Node v24.24.0): 1,698 passed, 0 failed (12 skipped)
- [x] `python3 scripts/live_check.py test --host gnosis` on Linux (Cursor server Node v24.22.3): 1,682 passed, 0 failed (28 skipped)
- [x] `python3 scripts/live_check_test.py` (18 passed), `python3 scripts/check_vsix_test.py` (9 passed), `python3 scripts/release_test.py` (15 passed)
- [x] Isolated Cursor live scenarios (`personal-presets`, `my-setup`, `first-use`, `temporary`, `status-bar`, `context`, `project-overrides`, `upgrade`, `setup-review`): 9/9 passed, plus `setup-review` re-run after review round fixes (1/1 passed)
- [x] Demo fixture verification: `scripts/make-demo.js` confirmed exact figures (`Full-stack` ~67 + 19 globbed, `+debugging +cut-release` ~190, kept `trace-requests` ~88, `acme-api` minus `security-check` ~50)

### Still outstanding (require user environment / approval)
- [ ] **Signed-in Cursor UI checks & media recapture**: recapture `docs/media/sidebar.png`, `docs/media/what-changed.png`, and `docs/media/demo.gif` following `scripts/make-demo.js`'s updated steps; verify welcome actions, narrow (~160 px) sidebar, keyboard navigation, picker focus, folded updates, and blank-view recovery in signed-in Cursor (isolated Cursor runs signed out with sign-in overlay and no CDP).
- [ ] **Windows test run**: macOS + Linux (`gnosis`) ran; Windows has not been run locally yet (will run on Windows machine or CI on `main`).
- [ ] **Remote-SSH check**: requires user's explicit approval before installing on / probing a Remote-SSH Cursor server (per `AGENTS.md` and `test/manual-remote-checks.md`).

### Out-of-scope finding (approved and fixed)
- [x] `opencode/manager.js` (`localEntries`): replaced `id.split('/')[0]` with `repos.CHILD_SUFFIX` ownership check when filtering `before.enabled` for an unreadable local clone, with regression coverage in `test/opencode-local.test.js`.
