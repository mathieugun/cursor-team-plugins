# 66. Run managed plugins from copies

## Context

66-run-plugins-from-copies.md, .claude/implement.md, main 2704806. Keep 1.0.18 until release.
The selection and copy steps in extension.js doApply and syncPartials prepare Cursor registrations
and flush edits before contributions. This change precedes request 60.

## Measured facts

Windows, isolated Cursor 3.34.8, 2026-12-13. Temporary startup scenarios on main via
node scripts/live-test.js startup --jobs 1 and the timing variant, local managed fixtures.

- Two runs adding and removing a skill, rule, command, agent and hooks file individually gave 20/20
  successful plugin reloads in 1.02–1.44 s without re-registration. Agent host dist/5675.js reloads
  content through 48577.Y_. Logs establish rediscovery, not signed-in agent use or hook execution.
- Four stdio runs removed a server for 6.5 or 36.5 s then restored it with new arguments. Python
  markers recorded the new tools/list within 1.2 s. Assigned server counts went 2 to 1 to 3 with
  another server added. Old process EOF at 31 s, old tool cache still visible at 36.5 s. Rapid
  changes before Cursor observes removal untested. Two runs launched a sibling script through
  `${CURSOR_PLUGIN_ROOT}/../shared/run.py` from the clone. The user accepts plugin-local scripts.
- 1,024 committed 8 KiB files under node_modules, 8,466,479 logical bytes in the holder. First
  syncCopy 6.771–12.676 s, first unchanged 225–268 ms, warm 36–41 ms. Tiny control 8–9 ms then
  1–3 ms. Lock held 2.5 s, first successful attempt at 4.03 s, registration observed at 4.1 s
  small or 11–17 s large from first attempt. Two runs each. No other OS or allocation measurement.
- lib/reconcile.js decideLeftOut keeps unsent edits. lib/materialize.js currently treats a missing
  file against a baseline as a deletion. Changing projections must distinguish those cases.

## Design, impact and ownership

### Registration implementer

Own extension.js, lib/selection.js, lib/repos.js, new lib/copyState.js and corresponding unit tests
(including selection, repos and copyState). Set plugin.managed = true for managed descriptors in
mergeCatalogs. Route all active managed plugins through the copy callback. Leave other routes alone.
Set plugin.copyOverrides = { enabled, disabled } on the managed plugin passed to holderName and
syncCopy, sorted distinct normalized project ids for this plugin only (plugin itself or slash prefix).
Keep the plugin object with these fields for flush, conflicts and discard. Opening an item stays on source.

Materialize implementer provides holderName(plugin, ids, hooksDisabled) for the desired path and
resolveHolderDir(filteredRoot, plugin, ids, hooksDisabled) to migrate the matching old copy under
lock. For managed copies compute the desired path without mutation before locking, call resolveHolderDir
inside syncOne before syncCopy. Leave syncCopy signature intact. Local/draft copies keep current policy.

Guard managed writes under the repository lock. Keep a shared selection revision in extension storage
outside the plugin (atomic, per clone or holder) and track what each window observed. Compare raw user
settings independently of item discovery. A window still on old settings cannot supersede a newer
revision on an ordinary apply or queued flush. Allow a genuine later toggle back and offline changes
on fresh activation. Invalidate cached ids on changes of projection (including hook state or new items),
check the entry revision on watcher/command flush, and defer stale work to fresh apply. Never silently
approve a stale contribution. Guard against stale catalogs after sync and recheck before writing.
Keep existing retries and no fallback to clone. If a changed projection cannot safely be built, defer
registration and retry apply. Keep conflicts actionable and use generic copy wording for managed copies.
Check rename, move, branch, discard, diagnostics, GC keep paths and test hooks.

### Materialize implementer

Own lib/materialize.js, lib/reconcile.js, any new projection helper, test/materialize.test.js,
test/reconcile.test.js and test/hooks.test.js. For plugin.managed use a stable safe holder hash of
plugin name, canonical source, registered folder and plugin.copyOverrides (default empty). Local and
draft holder names stay selection-based. Replace legacyHolderName with the prior 1.0.18 naming
function. Under lock rename the matching prior holder once, checking source, child and destination.
Never overwrite a different copy or discard edits on migration failure. Preserve conflict records.

For managed copies only, keep the same folder across selection changes. Preserve existing source
and link protections. Fully enabled copies have ordinary unmodified files including MCP and hooks
(honor saved hook exclusion). Track generated paths in the sync record so changing back to ordinary
never pushes filtered text or treats an omitted path as a source deletion. Remove excluded files
from the registered tree. Save pending ordinary changes outside it in the holder, including deletion
conflicts, preserving both versions. Show these through the existing conflict paths, comparison and
resolution API. Keeping the copy updates the source, keeping source drops the saved edit. Neither
reintroduces a disabled file. Preserve conflicts on re-enable and Discard. Keep edits of generated
files out of source, preserve displaced edits separately and report their location. Prevent GC of
unresolved saved work. Do not mistake storage for a plugin in markCopySynced. Fail safely on I/O errors.

Update refreshCopyNote for all copies. Heading "Editing this plugin copy". Name the working copy,
repository and absolute source. Agents may edit ordinary files directly in one place, synced both
ways while Cursor is open. Edit missing items in source. Keep scripts and supporting files inside
the plugin. Retain Conflicts, Local changes, Commit and push guidance and list only current generated
files as source-only. Keep the note beside the plugin and avoid rewriting unchanged text.

### Live implementer

Own test/live/ only. Adapt every scenario relying on managed source registration or path churn.
Use registrations for copy paths and independent clone paths for source assertions. Add coverage
to existing scenarios or a dedicated scenario for the cases below. Use existing hooks and fixtures.

## Tests

- Unit registration and state tests for managed full, partial, inactive, local, drafts, collisions,
  normalized project overrides, pinned clones, stale window apply and flush after untick, genuine
  re-enable, changed catalog, busy first build and recovery. Simulate independent window states.
- Unit materialization tests for stable names and distinct sources, folder and overrides, previous
  holder with edits/conflicts, mismatched source, ordinary to generated to ordinary transitions,
  excluded conflict and both resolutions, discard and GC, note updates full to partial and back.
- Isolated Cursor managed full registration with all kinds including hooks and MCP, same path on
  new item and toggles, copy edit to Local changes, incoming edit to copy, differing project
  overrides, branch and discard, rename and move. Check selection, presets, nested-actions and rename.

## Keep in step

Main agent owns this request and plan, README.md usage and script placement, docs/development.md
internals and limits, docs/code-shape.md rationale, .claude/implement.md probe facts and AGENTS.md
layout. No new settings, version change, hand checks or user installation.

## Commands

Baseline node scripts/test.js outside sandbox passed 942, skipped 3 (sandbox stalled on child
termination). Implementers run node --check on touched JS and node scripts/test.js with affected
unit test names. Live implementer runs syntax checks, main agent runs isolated live scenarios.
Final node --check extension.js, biome lint --error-on-warnings extension.js lib scripts test,
python scripts/live_check.py test --host <ssh host> and node scripts/live-test.js --jobs 3.

## Don't

No update pauses, shared script support, asynchronous builds, dependencies, unrelated fixes,
user settings changes, commits by implementers, merge or push. Use Codex patch edits and preserve
encoding and line endings. Coordinate interfaces with the other implementers.

## Hand checks

None: the unit tests and the isolated Cursor scenarios cover this change. Not seen in a real Cursor: a Remote-SSH
window, two computers on one host, and an upgrade from 1.0.18 (unit tests only).

## Changes after review

- The user approved implementation including the generated editing README. Keep the synchronous build
  and require plugin-local scripts. No sibling support or migration instructions for shared scripts.
- 1.0.18 could still be using an older holder. One previous naming function checks both marker forms
  with a matching recorded source. Projected paths and saved conflicts live in the v2 record. Pending
  ordinary edits and displaced generated edits use separate files beside the registered tree. Preserve
  executable permissions on re-enable and check for offline edits before collecting old holders.
- Managed conflict messages and lib/treeModel.js tooltip include pending one-sided edits. Cover in
  test/treeModel.test.js. test/live/conflicts.live.js also resolves a saved edit while unticked.
- Each managed clone has its own revision in copy-selection/<key>.json.

## Second review, 2026-12-13

A second agent took over and reviewed the code. These rules win over the sections above where they differ.
The code (lib/copyState.js, lib/materialize.js, extension.js), then the tests and docs listed under
**Tests left** and **Docs left**, are done.

### Measured facts (don't measure them again)

- The sync rules hold: 700 random sequences of 40 steps (edits and deletions on both sides, ticks, conflict
  resolutions, Discard, injected EBUSY errors) lost no unsent edit, wrote no generated text to the clone and
  deleted nothing in it. A scratch script, not in the repository.
- Before the fixes: one flush with 20 plugins of 10 skills spent about 3.5 s re-reading the catalog (175 ms for
  each plugin); a managed holder without its plugin folder or its record threw at every apply; a deleted selection
  record made a running window's ticks ignored; a holder half-deleted by the cleanup read as user deletions, which
  the next sync carried to the clone.
- Windows refuses to rename the parent of a registered plugin folder in any window (from .claude/implement.md, not
  checked again).

### Rules

1. **A copy that can't be updated keeps its plugin running** (user's choice). `keepsCopy` in lib/copyState.js
   decides. Not attempted (lock busy, sync running, settings or catalog moved): a plugin this window has registered
   stays registered, and a window's first apply starts from the existing copy. Failed: it stays unless an item or the
   hooks had to go off, then it is removed until a retry succeeds. A window's first apply accepts only a locked file
   (EBUSY, EPERM, EACCES). A plugin that was off and has just been ticked waits for the update. Nothing is flushed
   from a kept copy before an apply succeeds (its entry has no `revision`).
2. **The last tick wins** (user's choice). A change of `teamPlugins.enabled` or `excluded` makes the window adopt the
   recorded revision (`adopt`), so its next apply may replace it. Two computers on one SSH host with different ticks
   share one copy: both run the most recent selection. A missing or damaged record blocks nobody, and one that can't
   be read counts as "not attempted" in rule 1. A command that flushes first (Commit and push, Discard, Rename...) in
   a window whose ticks lost adopts the revision and applies its own ticks, or that window could never flush.
3. **One catalog check per repository and flush.** `flushPartialEntries` holds one lock for all the entries of a
   repository, and `syncPartials` checks the plan once under it.
4. **A damaged copy repairs itself.** Missing plugin folder: rebuilt in the same holder, saved edits and their
   conflicts kept. Missing or damaged record: every base is unknown, so a file that differs becomes a conflict,
   except a file that already holds the generated text; edits saved earlier are named in the log.
5. **Cleanup renames a holder before deleting it**, and keeps one that holds any saved edit.
6. **Migration copies a locked holder.** When the rename fails with a locked code, the holder is copied under its new
   name and the old one stays for the window that uses it.
7. **The executable bit is synced** (managed copies, not on Windows): `executable` in the sync record lists the files
   that had it. A change of it alone goes from the copy only when the copy's differs from the record and the
   repository's doesn't, else from the repository.
8. **Failures show.** The status bar warns, and its tooltip says `Plugin copies not updated: <names> (see the log)`.
9. **Discard** resets the copies under the lock whatever the settings or catalog became meanwhile.

### Changes after the outside review

An outside review of the finished change (Antigravity, 2026-12-13) found these, all fixed with a test:

- Rule 1: a copy that a window's first apply accepted without a sync (`unknown`) counted as checked, so a later failure
  could keep an unticked item running. It is now unregistered when its update fails again.
- Hooks turned off could stay on behind a link: one in the copy now fails the sync, one in the repository counts as a
  missing file.
- Unticking a whole plugin left an edit not sent yet in the holder without a word: the copy is synced once more with
  nothing selected, so the edit becomes a conflict.
- Cleanup deleted an old holder whose record was gone: kept while it has a plugin folder.
- One failed copy blocked the conflicts and the sync of the repository's other plugins (`plan.failed` is now apart
  from `plan.problem`), and a failure of the whole repository did not reach the status bar. The retry of a permanent
  failure stays (at most every 30 s): nothing else brings back an unregistered plugin once its cause is gone.
- A resolved conflict kept the old executable bit in the record. A rebuilt plugin folder is put in place after its
  record, so a failure between the two makes no false conflict.
- The GC tests passed an age of -1 ms, too little when the file clock runs ahead of `Date.now()`: -60000.

Its second round, on these fixes:

- A plugin that stopped because its copy failed was forgotten: its conflicts left the view, with a warning that the
  copy was no longer used, and so did the note of an edit not sent yet. Fixed: `keep` remembers it as not active.
- Not fixed, in docs/development.md: a project override added or removed moves the window to another copy, and an edit
  not sent yet stays in the former one. Syncing that one would apply old ticks to a copy another window can use.
- Not fixed: the log does not name a saved edit when the record and the plugin folder are both lost and the rebuild is
  then stopped between its last two steps. The saved file stays in the holder.

### Not handled

- One copy per computer on a shared SSH host. docs/development.md says so.
- A lost sync record while a hook or MCP file is generated and the clone's own file has just been deleted: the
  generated file comes back to the clone as a local change (found by the random sequences, record losses forced).
- Local and draft partial copies: no executable bit sync, and a half-deleted holder from before this version.

### Tests left

Follow the helpers and style already in each file (`managedCopy`, `setup`, `t.mock.method(fs, ...)`).

test/copyState.test.js (the old test file calls `observeSelection` and `projectionKey`, which are gone):
- Stale window: as now, but `second.observeSelection('clone', unticked)` becomes `second.adopt('clone')`, after which
  `second.apply('clone', enabled)` publishes a new revision. Before `adopt`, it still returns null.
- `adopt` with a different selection: window A publishes X; B (observed an older revision) adopts and applies Y ->
  new revision; A applies X -> null, then A adopts and applies X -> new revision.
- Damaged record (`{"rev`), fresh window: `observe` doesn't throw, `apply` returns a revision, the file is valid JSON
  again. Deleted record, running window with another selection: `apply` returns a revision, `mayApply` is true.
- `projectionKey` assertions removed; the `catalogKey` and `selectionKey` ones stay.
- `keepsCopy`, as a table (`entry.ids` / `old.ids`): code null: running -> true, fresh -> true, neither -> false.
  Code 'EPROJECTION', running: same ids -> true; an id added -> true; an id removed -> false; hooks newly disabled ->
  false; hooks disabled before and now -> true. Code 'EBUSY': fresh without old -> true; not running, not fresh ->
  false. Code 'EPROJECTION', fresh -> false. Code 'EBUSY', running, an id removed -> false.

test/materialize.test.js:
- Managed, plugin folder deleted from the holder: after `fs.rmSync(f.copyRoot, { recursive: true })`, `f.sync()` puts
  every file back, the clone is unchanged, no conflict.
- The same with an unresolved saved edit (made as in `an excluded managed conflict can keep...`): after the deletion,
  `f.sync(partial)` still reports that conflict and its saved file still holds the edit.
- Managed, record deleted, then record damaged: an unchanged copy -> no action, no conflict; a copy file edited
  before -> a conflict on that file, both versions intact, the clone untouched.
- Managed, record deleted while mcp.json is generated (one server off): no conflict on mcp.json, the clone's
  mcp.json unchanged.
- Record deleted with a saved edit in the holder: `notes` names the saved file, and `gcFiltered(f.filtered, [], -1)`
  returns [].
- `gcFiltered`: when deleting fails (mock `fs.rmSync` to throw EBUSY for paths holding `.tmp-`), the holder's own name
  no longer exists, only a `.tmp-<pid>-<hex>` one; after the mock is restored, the next `gcFiltered(..., -1)` removes
  that. When `fs.renameSync` throws EPERM, the holder is intact.
- Migration with a locked old holder: `fs.renameSync` throws EPERM only when its first argument is the old holder ->
  `resolveHolderDir` returns the new path, both holders exist, a pending edit and a conflict are in the new one, and
  `syncCopy` there sends the edit to the clone.
- Executable bit (`{ skip: process.platform === 'win32' }`, a script `scripts/run.sh`): +x in the clone -> +x in the
  copy; +x in the copy -> +x in the clone, action `toSource`; then -x in the clone -> -x in the copy; a second sync
  has no action. After `markCopySynced`, a +x made only in the copy is removed from the copy, the clone unchanged.
- `flushPartialEntries`: three entries of one repository call `withLockSync` once; a busy lock lists the three plugins
  in `busy`; an error in the first entry doesn't stop the other two.

test/live/selection.live.js: while the lock is held, review stays registered at `copy` with the files it had, and
after the unlock the copy follows the latest selection. Change the three steps that wait for `!registration()` and
assert `undefined` accordingly (wait for something that shows the apply ran, such as the tree's checked state, before
asserting). The first step (docs, never registered, stays unregistered until the unlock) doesn't change. Add a step: a
plugin folder deleted from a holder comes back (untick docs, idle, delete its plugin folder with `fs.rmSync`, retry
while EPERM, tick docs, wait for its registration and its SKILL.md).
Run it 5 times: `node scripts/live-test.js selection selection selection selection selection --jobs 3`.

### Docs left

- docs/development.md: rules 1, 2 (with the shared host limit, in the Remote-SSH section too), 4, 6 and 7, in the
  existing copy and `copy-selection` entries. Remove what they contradict ("wait for a fresh apply" stays true).
- docs/code-shape.md: why rules 1, 3 and 5 are so, in the existing lock, holder and `gcFiltered` entries.
- README.md: in the paragraph on copies, one sentence: a tick made while a repository is syncing takes effect when
  the sync ends. Nothing else.
- AGENTS.md (stay under 24,000 bytes): `copyState` exports (`createCopyState`, `selectionKey`, `keepsCopy`,
  `catalogKey`) and `readCopyConflicts` in the `materialize` list.
- No version change.

### Don't

No change to lib/ or extension.js: if a test shows a defect there, stop and report it with the failing case. No
commit, no edit of this plan or the request.

## Validation log, 2026-12-13

- Branch request/66-run-plugins-from-copies from 2704806. The requested code, tests and docs are in
  the working tree. New files include lib/copyState.js, test/copyState.test.js and this plan.
- Preliminary measurements above are complete. Baseline outside sandbox 942 passed, 3 skipped.
  Run Windows tests outside the sandbox because process termination and hard links fail inside it.
- Temporary probe66.live.js ran twice concurrently via node scripts/live-test.js probe66 probe66
  --jobs 2 --timeout 100. Separate isolated Cursor hosts activated with the same extension storage
  and local bare fixture. Both registered the same copy. Host A unticked security-check. Host B
  retained old settings, edited the other skill in the copy and a rule in the clone. Neither watcher
  nor apply restored security-check. After settings caught up, opposing project overrides registered
  distinct folders containing the expected skills. Both passed in 14.4 s. Temporary scenario removed.
- First isolated suite passed 23/23 in 88.9 s. Additional conflicts and hooks-and-scripts runs
  passed 4/4 in 22 s, including keeping a pending edit while the item stayed off. Package tests
  passed 4/4. Interim syntax and Biome clean. Implementation continued during these checks.
- After the second review, with the code final: the suite on Windows 979 tests, 975 passed, 0 failed, 4 skipped;
  on Linux (live_check.py test) 979 tests, 959 passed, 0 failed, 20 skipped. Live scenarios 23/23 in 81.7 s with
  --jobs 3. Biome and node --check clean.
- After the fixes of the outside review: Windows 987 tests, 982 passed, 0 failed, 5 skipped; Linux 987 tests, 967
  passed, 0 failed, 20 skipped; live scenarios 23/23 in 83.7 s.
- Random sequences of edits, ticks, locks and cleanups on both sides (temporary script): no edit lost and no filtered
  text in the clone, except the lost record case under "Not handled".
