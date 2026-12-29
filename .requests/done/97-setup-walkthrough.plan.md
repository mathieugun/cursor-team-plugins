# Plan: 97. First use and the complete v2.0.0 workflow

## Goal

Finish the first-use flow, user documentation, walkthrough, sample catalog, demo script, developer docs and end-to-end
verification scenarios before the Cursor v2.0.0 release.

## Design choices

1. **First-use empty state in My setup (`lib/setupTree.js`, `lib/statusBar.js`, `extension.js`, `package.json`).**
   - Add pure `isEmptySetup({ preset, project, active, paused, problems, undo, temporary })` in `lib/setupTree.js`. It is
     true only when the setup loaded (`preset.id`), active items are known (`active !== null`) and empty (`active.size === 0`),
     `problems` and `paused` are empty, the project has no customizations (`enabled` and `disabled` empty), the active preset
     has no selections (`enabled` and `excluded` empty), there are no temporary additions, and no `undo` row is waiting.
   - When `isEmptySetup` is true, `buildSetupTree` returns `[]` so Cursor renders a `viewsWelcome` entry on
     `teamPlugins.setup` (`when: "!teamPlugins.nothingToShow"`):
     - Text: `Set up your environment` / `Choose a preset to get started, or explore the available plugins.`
     - Buttons: `[Choose a preset…](command:teamPlugins.usePersonalPreset)` and
       `[Browse catalog…](command:teamPlugins.browseCatalog)`.
   - No new stored state in `setup.json` and no extra context key (per `04-simple-rules.md`): `viewsWelcome` renders only
     when `getChildren()` returns `[]`. A deliberately empty selection stays empty; customizations, paused items,
     diagnostics, temporary additions and undo keep the full tree visible even when nothing is active.
   - `lib/statusBar.js` `picker` checks `preset.id` instead of `root('active-preset')`, so **Switch preset…** remains in
     the status bar picker when `My setup` shows the welcome view.
   - `teamPlugins.browseCatalog` (hidden from the Command Palette; `teamPlugins.openView` stays there) focuses **Catalog**
     and reveals/expands the first repository (`revealRepo(first.key)`), falling back to `openView()`.
2. **Saving a reusable setup from the preset name (`lib/setupTree.js`, `package.json`).**
   - Give `active-preset` `contextValue: customizations ? 'preset.customized' : 'preset'` and update its tooltip to mention
     saving a reusable setup.
   - Add `icon: "$(save-as)"` to `teamPlugins.savePersonalPreset` and add `view/item/context` entries on `teamPlugins.setup`
     for `preset` / `preset.customized`: inline **Save current setup as…**, plus context menu items **Choose or manage
     presets…**, **Save current setup as…**, and (when `preset.customized`) **Save customizations to preset…**.
3. **Walkthrough, sample, demo script and documentation.**
   - `package.json`: keep `pickPlugins` `completionEvents: ["onContext:teamPlugins.hasSelection"]` (already triggers on both
     preset selection and item ticks, not `teamPlugins.enabled`) and update its description for presets and **My setup** /
     **Catalog**.
   - `resources/walkthrough-{plugins,repository,chat,create}.md` and `resources/sample/project/README.md`: bring wording in
     line with v2.0.0 (**My setup** / **Catalog**, presets, temporary additions, **Switch branch…**, invite links, private
     project choices, context cost). Add a `reviewer` team preset to `resources/sample/catalog/.cursor-plugin/marketplace.json`
     so first-use **Choose a preset…** also works with the sample catalog.
   - `scripts/make-demo.js`: add `teamPresets` (`backend`, `debugging`), a second workspace (`acme-api`), and a `debug`
     plugin so the demo seeds the realistic two-project journey with temporary debugging and context cost changes; update
     recording steps.
   - `README.md`: update **Getting started** and **My setup** for the empty state and inline preset save, add a concise
     two-project workflow story (including temporary debugging and context cost delta), and add a clear summary table of
     what stays in this window, stays private to this project, affects other projects, and edits team files.
   - `opencode/README.md`: update the **Compared with Cursor** table with **My setup** / **Catalog**, temporary additions,
     status bar picker, and estimated context cost.
   - `docs/development.md`, `docs/code-shape.md`, `AGENTS.md`: document the v2.0.0 upgrade rules (1.1.0/1.2.0 import,
     retired `projectEnabled`/`projectDisabled`, empty `Default` rules), the `My setup` empty state and preset row menu,
     post-review 94 adjustments, the missing `opencode` path in the lint command, and the new live scenarios.
4. **Tests and end-to-end verification.**
   - Unit tests: `test/setupTree.test.js` (`isEmptySetup`, `preset` / `preset.customized` contextValue and tooltip),
     `test/statusBar.test.js` (picker with empty `roots` still offers **Switch preset…**), `test/package.test.js`
     (`viewsWelcome` for `teamPlugins.setup`, `browseCatalog`, `preset` / `preset.customized` menus), `test/sample.test.js`
     (sample `reviewer` preset).
   - Live scenarios:
     - Update `test/live/personal-presets.live.js` for the initial empty state in `My setup` before choosing a preset.
     - Add `test/live/first-use.live.js` covering end-to-end check 1 (empty profile -> sample -> invite link skipping preset
       -> single skill -> reopen -> inspect source -> reveal in Catalog -> untick & undo -> deliberately empty stays empty ->
       customizations/paused/diagnostics visible when nothing active, `Browse catalog…`, inline save from preset row).
     - Add `test/live/upgrade.live.js` covering end-to-end check 6 (1.1.0/1.2.0 settings with `enabled`, `excluded`, object
       repo branch, retired `projectEnabled`/`projectDisabled`, `projectRepositories` branch pin -> imported into **Default**
       for two projects -> editing/clearing **Default** and restarting never re-imports; fresh profile starts with empty
       **Default**).
   - Record remaining hand checks (keyboard navigation in lists, narrow sidebar widths, visual look of `viewsWelcome` and
     refreshed v2.0.0 screenshots/GIF, Remote-SSH, Windows test run).

## Remaining hand checks before releasing v2.0.0

1. **Visual & keyboard UI inspection in a signed-in Cursor window** (live scenarios run signed out where the sign-in
   screen covers the sidebar and release builds disallow CDP):
   - Verify the **My setup** empty welcome state (`Choose a preset, browse the catalog, or add tools for this window.`,
     `[ Choose a preset… ]`, `[ Browse catalog… ]`, `[ Add temporarily… ]`) renders without scrolling at `initialSize: 2`
     on standard window heights and degrades cleanly at narrow (~160 px) sidebar widths, and never flashes on reload for
     an active setup.
   - Verify keyboard navigation across **My setup**, **Catalog**, and the status bar quick pick, plus the inline
     **Save current setup as…** icon on the active preset row.
   - Verify blank view recovery after reload (`openView` fallback through Explorer) and an update arriving while the
     sidebar is folded.
2. **Refreshed v2.0.0 README screenshots and GIF**: run `node scripts/make-demo.js` and recapture `docs/media/sidebar.png`,
   `docs/media/what-changed.png`, and `docs/media/demo.gif` showing **My setup**, **Catalog**, presets, two projects,
   temporary debugging, and context cost changes.
3. **Remote-SSH**: verify private per-host `setup.json`, branch pin, and paused executable review on a Remote-SSH host
   (per `test/manual-remote-checks.md`).
4. **Windows test run**: run the Node and Python test suites on Windows (or confirm CI on `main` after merge), as
   macOS runs cover macOS only.

