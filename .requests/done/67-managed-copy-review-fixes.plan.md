# 67. Fix managed-copy review findings: plan

## Context

Request: 67-managed-copy-review-fixes.md (read it first, with its **Decisions**). Branch
`request/67-managed-copy-review-fixes`. Version stays 1.0.19 (the release commit bumps it). Lines are those of the branch
before the change.

| File | What changes |
|---|---|
| `lib/reconcile.js` | `UNRESOLVED` constant |
| `lib/materialize.js` | `syncCopy` (`projection` 603, managed tasks 1037-1163, hook branch 1217, first build 773, end 1325-1360), new `unsentEdits` beside `holderHasWork` (1630) |
| `lib/copyState.js` | `adoptAll` |
| `lib/checkout.js` | `headOf` |
| `lib/sync.js` | `discardLocalChanges` (687): `onReset` |
| `extension.js` | `copyCheckout` 802, `adoptCopySelection` 840, `doApply` 946, `warnDroppedConflicts` 1877, `syncPartials` 2059, `flushPartials` 2142, `resetPartialCopies` 2171, `ACTIONS.switchToDefault` 602, `clearProjectBranch` 3541, `switchBranchCommand` 3585, the Discard command 6465, `resolveConflictCommand` 6586 |

## Measured facts (don't measure them again)

From scripts run against the branch, 2026-12-13, Windows:

- Conflict on `skills/a/SKILL.md`, untick, tick again: the copy gets the repository's text while `saved` and `conflicts`
  keep the entry. An edit of the copy then gives `toSource` and overwrites the clone.
- Same state, `resolveConflict(..., 'copy')`: the clone takes the saved edit, the copy keeps the old text. With `'source'`:
  `action: 'deletedInCopy'` although the file is in the copy.
- Same state, the repository's file changes, untick again: a `.team-plugins-displaced-*` file with the repository's text.
- `decideFile` with base `''`: copy missing -> `toCopy`, source missing -> `toSource` (the conflict settles itself). With
  any non-empty base that equals neither side: `conflict` in all three cases, and `same` once both sides are equal.
- `hooks/hooks.json` holding only `mcpServers`, hooks off: listed in `projected`, an edit in the copy is displaced. Local
  copy of the same plugin: the edit is overwritten with no backup.
- `hooks` removed from `.cursor-plugin/plugin.json`, hooks off: still in `projected` after the next sync, an edit made then
  is displaced.
- A window that observed a revision and didn't adopt since can't apply once another window has published one; `observe`
  again changes nothing, `adopt` does.
- `lock.withLockSync` is not reentrant: taken again by its own holder it returns `{ kind: 'busy' }`.

From notes, not checked again: Cursor's watcher delivers an event 77-160 ms after the write; `.git` changes never reach
`debouncedApply` (`onRepoFile`).

Baseline: `node scripts/test.js`, `node --check` and the lint pass.

## Design

### 1. Saved conflicts of an item ticked again (`lib/reconcile.js`, `lib/materialize.js`)

`lib/reconcile.js` exports `const UNRESOLVED = 'unresolved';` with this comment: the base of a conflict put back in place
after its path was left out: the version of the last sync is gone, and unlike `''` this one never settles a side that is
missing. `decideFile` itself doesn't change. Add it to the record's description above `readManifest` (`files`: sha1, `""` =
unknown, `"unresolved"` = a conflict put back in place).

In the first loop of the managed tasks (1065-1124):

```js
const savedRel = savedByKey.get(key);
if (wanted === undefined && !prior && !(savedRel !== undefined && sEnt)) {
  continue;
}
const c = ...; const s = ...;            // as today
// An ordinary path again, whose edit was saved while it was left out, or that was written in the copy meanwhile:
// that version goes back in place, as a conflict while it differs from the repository's.
const held = heldEdit(...)
const expected = held ? held.hash : wanted === undefined ? s : wanted === null ? undefined : sha1(wanted);
```

`held` is null unless `wanted === undefined && sEnt`. Then:
- `savedRel !== undefined`: `{ file: savedFile(holderDir, savedRel, saved[savedRel]), hash }`, `hash` undefined when
  `saved[savedRel] === null` (a deletion), else `hashFile(file)`;
- else, `prior?.hash === null && c !== undefined`: `{ file: null, hash: c }`;
- else null.

When the repository's file is missing (`!sEnt`) nothing changes: the edit stays saved aside and listed.

The preservation branches that follow:
- `becameProjected || appearedWhileOmitted`: in the `pendingProjectionEdit` call, `conflict` becomes
  `oldConflictKeys.has(key) && savedRel === undefined` (once the edit is saved, the copy's file is only worth keeping when
  it was edited since). The rest as it is.
- the `else if` (an edit of a generated file): condition
  `cFile && c !== expected && c !== (prior ? prior.hash : b) && !(held && c === s)`. `prior` with a null hash never gets
  there with a `c` that differs (it is `appearedWhileOmitted`). The note keeps its text with a `prior`, else reads like the
  other one: `another copy edit was saved at <path>`.

Put `held`, `s` and `savedRel` in the task. In the second loop (1135-1162): the write of `wanted === undefined` copies
`held?.file ?? sEnt.full` (the mode from the same file), and its `setBase`/`continue` must not skip the new step. After
the write (or at once when `c === expected`), for a task with `held`:

```js
const conflicting = held.hash !== s;
setBase(rel, conflicting ? UNRESOLVED : s, conflicting ? undefined : sEnt.full);
if (conflicting) conflicts.push({ rel, source: sEnt.full, copy: target });   // target: as in the write
if (savedRel !== undefined) { delete saved[savedRel]; /* remember held.file when held.hash !== undefined */ }
continue;
```

`saved` must lose the entry only here, after the checkpoint is written. Once the final record is written (after line 1359),
delete the remembered saved files (`fs.rmSync(file, { force: true })` and `forget`), each in its own try with an empty
catch: a leftover only keeps the holder from cleanup. Never delete them before the record.

Crash safety to keep: after any step, a second `syncCopy` gives the same result and no `displaced` file (the copy then
already holds `expected`).

`resolveConflict` doesn't change: the conflict is in place, so its ordinary path gives `toCopy`/`toSource` and updates the
copy, `files` and `executable`.

### 2. Flush before a branch switch (`extension.js`)

```js
// Copy edits not sent yet reach the clone before this window leaves its branch, so that the check for local changes sees
// them. False, with the message shown, when they can't.
async function flushedBeforeSwitch(d) {
  if (!fs.existsSync(path.join(d.dir, '.git'))) {
    return true;
  }
  return ensureFlushed(await flushPartials(), d.key, { action: 'switch branches' });
}
```

Called, returning when false:
- `clearProjectBranch`: inside the `checkDirty && .git exists` block, before `readBlocking` (return false).
- `switchBranchCommand`, This project: after the "already pins" check, before the `if (d.projectBranch && ...)` block,
  whether or not the project already pins a branch.
- `switchBranchCommand`, Global: inside `if (cloned && ... !== onBranch)`, before `readBlocking`, only when
  `!d.projectBranch` (else the global clone isn't the one this window's copies belong to).
- `ACTIONS.switchToDefault.run`, when `!d.projectBranch`: `async`, flush, then `setRepositoryBranch(d, '')`. The sync that
  follows already refuses to move a clone with local changes.

`checkDirty` has no caller that passes it: leave it.

### 3. The commit in `copyCheckout` (`lib/checkout.js`, `extension.js`)

`headOf(dir)` in `lib/checkout.js`, synchronous, no git process:
- reads `<dir>/.git/HEAD`, trimmed; `ENOENT` -> `''`, any other error is thrown;
- not `ref: <ref>` (detached): returns it (the commit);
- else the commit is `<dir>/.git/<ref>` trimmed; missing (`ENOENT`, `ENOTDIR`, `EISDIR`) or empty: the line
  `<hash> <ref>` of `.git/packed-refs` (missing file: none; `#` and `^` lines never match);
- returns `<ref> <commit>`, or `<ref>` alone for a branch without a commit.

Remove `copyCheckout` from `extension.js` and call `checkout.headOf(d.dir)` (follow how the other lib modules are
required) at its four uses.

### 4. Edits left in a copy its plugin no longer uses (`lib/materialize.js`, `extension.js`)

`unsentEdits(holderDir)` in `lib/materialize.js`, exported: `[{ rel, copy }]` sorted by `rel`, the files of a managed copy
that differ from its last sync (edited, added, deleted), without those in `m.conflicts`.
- `readManifest(holderDir, { strict: true })`; no v2 record, or no `folder`: `[]`.
- Lists `path.join(holderDir, m.folder)` with `listFiles`; an unreadable folder: throw
  `Error('<rel or "the plugin folder"> can\'t be read (<code>)')`.
- Compares with the record by key (`lower` when `m.foldCase`), so a spelling difference alone is no edit. A recorded file
  that is missing is an edit (a deletion); `copy` is its path either way.

`extension.js`: rename `warnDroppedConflicts` to `warnDroppedCopies(before, after, current)`. `current`: the set of the
holders of every entry in `entries` (the managed plugins of the catalog just read, on or off), built in `doApply`. For each
entry of `before` whose holder isn't in `after`:
- `dropped = entry.plugin.managed && !current.has(entry.holder)`: its plugin left the catalog or runs from another copy now.
- managed, not `dropped`, and its plan has a `problem`: skip, as today. A `dropped` one is never skipped: no later apply
  remembers it.
- `unsent`: `unsentEdits(entry.holder)` when `dropped`, else `[]`; an error is logged
  (`cannot read the dropped plugin copy of <name>: <message>`) and gives `[]`.
- nothing in `conflicts` nor `unsent`: skip.
- `with` text: `<n> unresolved conflict(s)`, `<n> edit(s) that never reached the repository`, or both joined by ` and `.
  Log line and message otherwise keep their text:
  `Team plugins: the plugin copy of <name> is no longer used, with <with text>. Its versions of those files stay in its folder.`
- **Open files** and the "deleted these files" message use both lists.

Update the comment above the function. Not synced with `ids = []` (the request's other option): the plugin's folder may be
gone from the clone, and `syncCopy` refuses an unreadable source.

### 5. Ticks, plans and the apply timer (`lib/copyState.js`, `extension.js`)

- `adoptAll()` in `createCopyState`: `adopt` for every key of `observed`; one key's error doesn't stop the others; returns
  `[{ key, err }]` of the failures. `adoptCopySelection()` calls it and logs
  `cannot read plugin copy selection for <label or key>: <message>` (the label from `managedCopyPlans`, else the key).
- New, beside `flushPartials`:

```js
// Runs now the apply that is waiting for its debounce, or that a plan needs because the settings, the catalog or the
// clone's commit moved since: a command must not fail on what the next apply settles. Only from the queue (`enqueue`).
async function applyIfStale()
```
  `stale`: a plan of `managedCopyPlans` for which `checkManagedPlan(plan, copySettings())` throws. When `debounceTimer` or
  `stale`: clear the timer (and set it to null), `await doApply()`.
- `flushPartials`, in its queued function: when a plan has the `ECOPYSELECTION` problem, `adoptCopySelection()`; then
  `applyIfStale()`; when a plan has that problem now (ticks applied elsewhere since the last apply), `adoptCopySelection()`
  and `doApply()`; then `return syncPartials()`. Keep the reason in the comment (the user is acting here).
- `syncPartials`: `if (needsApply && !debounceTimer) debouncedApply();` with a comment: an apply already scheduled comes
  soon enough, and pushing it back at each edit would starve it.
- `resolveConflictCommand`: first thing in its queued function, for a managed `shownEntry`: `await applyIfStale();` (a commit
  made in a terminal outdates the plan, see 3; `shown` still guards the choice). It doesn't adopt ticks.

### 6. Discard resets the copies under its lock (`lib/sync.js`, `extension.js`)

- `discardLocalChanges({ ..., onReset })`: after `git clean` succeeded and before returning, `onReset?.()`, inside the
  locked function. Say in a comment why (another window could take the lock in between and send the copies' edits back).
- `resetPartialCopies(repoKey)` no longer takes the lock (its comment says the caller holds it); the loop, the `try` and the
  message on failure stay. The Discard command passes `onReset: () => resetPartialCopies(d.key)` and loses its own call.

### 7. Hook files without hooks (`lib/materialize.js`)

`projection(rel, full, mcp)` (drop `copyFull` and the `wanted = text` case), only called for managed copies:

```js
const text = fs.readFileSync(full, 'utf8');
const stripped = defaultHook(rel) ? withoutDefaultHooks(text) : hookManifest(rel) ? withoutHooks(text) : null;
if (stripped === null && defaultHook(rel)) return null;
if (mcp) return filterMcpJson(stripped ?? text, plan.filtered.get(mcp));
return stripped === null || stripped === text ? undefined : stripped;   // nothing to strip: an ordinary file
```

The hook branch of the ordinary loop (1217) becomes `if (!managed && hookSource(rel))`. **Without this guard the managed
file would reach that branch and be overwritten with no backup.**

In that branch, for local and draft copies, a default hook file with nothing to strip is ordinary: with
`basis = sourceText ?? copyText`, when `stripDefault && (basis === null || withoutDefaultHooks(basis) === basis)`, go on to
the code below the branch (the MCP filter, then the three-way decision). A copy-only file that holds hooks is still deleted.
The first build (773-787) does the same: a `hookless` equal to the text read counts as not stripped. Manifests of local and
draft copies keep today's behaviour.

Consequence, wanted: hooks added in the copy of such a file while hooks are off reach the repository, then the next sync
strips them from the copy.

## Impact

- `conflictVersions`, `conflictPaths`, `readCopyConflicts`, `markCopySynced`, `holderHasWork`: no change. A conflict put back
  is an ordinary one; `markCopySynced` keeps the record entry of a conflict, `'unresolved'` included.
- `prepareManagedCopies`, `checkManagedPlan`: the checkout comparison now also refuses after a commit on the same branch;
  their retries (`copyRetry`, `debouncedApply`) already handle `ESTALECOPY`.
- `refreshUpdates`, `keepsCopy`, `catalogKey`: no change.
- `conflictsNotified` keys on `holder|rel`: a conflict put back isn't announced again.

## Not handled

- Conflicts and unsent edits that only another window or computer knows; a branch changed by editing the settings by hand.
- Manifests (`plugin.json`) of local and draft copies.
- A clone using Git's `reftable` format: its `HEAD` file never changes, so a commit isn't noticed (as before).

## Tests

`test/reconcile.test.js`: `UNRESOLVED` with a missing copy, a missing source, two different sides -> `conflict` with the same
base; equal sides -> `same`, base = the hash.

`test/materialize.test.js` (use `managedCopy`, `SKILL_A`, `partial` = without `p/skills/a`; "conflict" = the source is
`source edit`, the copy `pending copy edit`, `f.sync(partial)`; "no leftover" = no `.team-plugins-conflict-*` nor
`.team-plugins-displaced-*` in the holder):

1. Ticked again: `f.sync()` -> conflicts `[{ rel: SKILL_A, source: f.src(SKILL_A), copy: f.cp(SKILL_A) }]`, the copy holds
   `pending copy edit`, the source `source edit`, no leftover, record `saved` `{}` and `files[SKILL_A] === 'unresolved'`. The
   copy edited to `second edit`, `f.sync()` -> the source still `source edit`, the conflict still listed.
2. For `source` and `copy`: 1, then `resolveConflict` -> action `toCopy` / `toSource`, both sides equal to the kept text,
   `files[SKILL_A]` its sha1; `f.sync()` -> no action, no conflict.
3. Ticked again, the source becomes `source v2`, `f.sync(partial)` -> the conflict with `pending copy edit` saved aside, no
   `displaced` file, no note. Resolved with `source` and synced: `gcFiltered(f.filtered, [], -60000)` removes the holder.
4. Existing test `managed excluded deletions stay conflicts through discard and re-enable`: after the re-enabling `f.sync()` the
   conflict is in place (`copy: f.cp(SKILL_A)`) and the copy's file is **absent** (it expected the repository's text). The rest
   of the test stays.
5. The repository's file is gone: same with `skills/a/ref.md` (a supporting file created in `prepare`), then the source file
   deleted, `f.sync()` -> absent from the copy, the conflict's `copy` below the holder; resolved with `copy` and synced -> both
   sides hold the edit, no conflict.
6. Written while left out: `f.sync(partial)` with no conflict, then `SKILL_A` written in the copy, `f.sync()` -> conflict in
   place, the copy keeps that text, the source unchanged, no leftover.
7. A record of 1.0.19 (conflict, then by hand: the source copied to `f.cp(SKILL_A)`, `files[SKILL_A]` = its sha1,
   `projected[SKILL_A]` removed, `saved` and `conflicts` kept): (a) `f.sync()` -> as 1, no leftover; (b) the copy edited first ->
   as 1 plus one `displaced` file with that edit and a note; (c) `f.sync(partial)` -> still saved aside, no `displaced` file.
8. The source takes the same text as the saved edit, `f.sync()` -> no conflict, no leftover, `files` = its sha1.
9. `mcp.json`: the source `MCP_SOURCE` plus a trailing space, the copy another edit, one server unticked (`f.sync`) -> generated
   with the edit saved; all ticked -> conflict in place with the edit, no `displaced` file.
10. The record can't be written (the `renameSync` mock of `a failed managed record write...`) while ticking again: throws; the
    next `f.sync()` -> as 1, no leftover.
11. Not on Windows (`skip` with a reason): a saved edit with mode 0755 is back with 0755.
12. Managed, `plugin.json` with `"mcpServers": "./hooks/hooks.json"`, `hooks/hooks.json` holding only `mcpServers`,
    `f.sync(f.ids, true)`: `projected` without it, the README without it; an edit in the copy -> in the source, no leftover.
    Then hooks added to it in the copy: one sync -> the source has them; another -> the copy has no `hooks` key, the source
    still does.
13. Managed, hooks inline in `plugin.json`, `ids` without `p/hooks`, hooks off; the source rewritten without `hooks`: one sync ->
    both sides equal, `projected` without it; an edit in the copy -> in the source, no leftover.
14. Local copy (`managed` unset), hooks off, the file of 12: an edit in the copy -> in the source. A `hooks/hooks.json` created
    only in the copy: without hooks -> in the source; with hooks -> deleted from the copy, as today.
15. `unsentEdits`: nothing after a sync (a generated `mcp.json` included); an edited, an added and a deleted file -> the three,
    sorted; a file in conflict isn't listed; no record -> `[]`.

`test/copyState.test.js`: two states on one folder: `a` and `b` observe `one` and `two`, `b` publishes both; `a.apply` returns
null for both; `a.adoptAll()` -> `[]`, then `a.apply` works for both. A read error on one key (mock `fs.readFileSync` for its
file, code `EIO`) -> that key in the result, the other adopted.

`test/checkout.test.js`, `headOf` with a real repository: `refs/heads/main <sha>`; another commit -> another value; a new branch
at the same commit -> another value; `git pack-refs --all` -> the same value; detached -> the sha; an unborn branch ->
`refs/heads/<name>`; no repository -> `''`.

`test/sync.test.js`: `discardLocalChanges` with `onReset`: called once, the file already restored, and
`withLockSync(lockFile, ...)` inside it returns `busy`; not called when the lock is held by someone else (result `busy`) nor
when the candidate is refused.

Live, new `test/live/copy-edits.live.js` (setup and `answer` helper as in `branches.live.js`: a `stable` branch, `review`
enabled; the debounces are `{ applyMs: 200, copyMs: 100 }` from `runner.js`). To hold an edit in the copy:
`hook.debounce({ applyMs: 200, copyMs: 60000 })`, write, then wait 500 ms so the watcher's event has started its timer (a command
that flushes clears it; an event after it would keep `t.idle()` waiting 60 s); restore the debounces before any `t.idle()`.
1. An edit held in the copy stops a global switch: pick `stable` -> the `warnLocalChanges` warning with
   `1 uncommitted file(s)`, the clone holds the edit and is on `main`, the setting is unchanged. Then restore the file with git.
2. An apply still waiting doesn't fail the flush: `applyMs: 60000`, a new skill folder written in the clone, 500 ms, pick
   `stable` -> the same warning, no error message. Then remove the folder.
3. A conflict stops it: both sides edited, the conflict listed, pick `stable` -> an error message starting
   `Team plugins: Cannot switch branches: unresolved plugin copy conflicts in review`, the setting unchanged. Resolve it and restore the
   file.
4. This project, `stable` pinned; an edit held in the project clone's copy; `teamPlugins.useGlobalBranch` -> the
   `warnProjectCloneChanges` warning, still pinned, the project clone holds the edit. Restore, then the command returns to the global
   clone.
5. A commit on the same branch: `git commit --allow-empty` in the clone, then an edit in the copy -> it reaches the clone, and
   `hook.logLines()` since then has `cannot sync the plugin copy of review: The plugin copy selection or catalog changed`.
   Then `git reset --hard HEAD~1`.
6. A plugin gone from the catalog: an edit held in the copy, `review` removed from the clone's `.cursor-plugin/marketplace.json`
   -> the warning `Team plugins: the plugin copy of team-test:review is no longer used, with 1 edit(s) that never reached the
   repository. Its versions of those files stay in its folder.`, the copy still holds the edit, the clone doesn't. Then the manifest
   restored, the plugin registered again, the edit in the clone; write the copy's file again with the normal debounces so the
   held timer is replaced before `t.idle()`.

Live, `test/live/conflicts.live.js`: before the last resolution (the skill unticked, its edit saved): tick it again -> the copy
file holds `pending`, the clone `original`, the conflict listed; untick it -> the file leaves the copy, the conflict listed. The rest
stays.

## Keep in step

- `README.md`, "Unticking a conflicted item..." paragraph: after its first sentence, "Ticking it again puts your edit back in the copy,
  still in conflict."; add **Switch branch…** and **Use global branch** to the list of commands that stop.
- `docs/development.md`: the copy record paragraph (373-377: a conflict put back in place and `unresolved`); hooks (406-412: a
  default hook file or a manifest with no hooks is an ordinary file; in local copies only the default file); `copy-selection` (448-459:
  every repository observed adopts, not only the active ones; a flush first runs an apply that is pending or outdated; the commit is
  part of the check); the Discard part of the lock paragraph (460): the copies are reset under the same lock; the message for a
  copy no longer used with unsent edits, next to the cleanup of unused holders (443-445).
- `docs/code-shape.md`: at "An excluded file must leave the registered managed folder" why the edit goes back in place and why the
  base is `'unresolved'` and not `''`; at "Copies with hooks left out" that a file with nothing to strip is ordinary and why; near
  "Partial-copy flushes" why a branch switch flushes first, why `headOf` reads the ref files (the check runs for every flush, under the lock:
  no git process; `HEAD` alone doesn't change with a commit), and why `applyIfStale` exists. Short entries, in the style there.
- `AGENTS.md` (stay under 24,000 bytes; 18,694 now): `unsentEdits` in `materialize`, `UNRESOLVED` in `reconcile`, `headOf` in
  `checkout`, `adoptAll` if `copyState` members are listed, one sentence for `copy-edits.live.js` beside the other scenarios.

## Commands

```
node --check extension.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/test.js materialize reconcile copyState checkout sync
node scripts/test.js
node scripts/live-test.js copy-edits conflicts branches
```

The live test needs no OK and installs nothing.

## Hand checks

None: the messages, the registrations and the files of every change are asserted by the live scenarios, and nothing changes
in the look.

## Don't

- No commit. No change outside the files named here without reporting it; the request and this plan are not yours to edit.
- No dependency, no `vscode` under `lib/` or `scripts/`, no version change.
- Don't touch `.requests/66-run-plugins-from-copies.live.md` (untracked, the user's).
- Don't install the extension anywhere, don't touch the other worktrees.
- Don't change `decideFile`, `resolveConflict`, `withoutHooks` or `withoutDefaultHooks`.

## Changes after review

- `lib/checkout.js` is imported as `const { headOf }` in `extension.js` (the Discard command has a local `checkout`).
- `copy-edits.live.js` has one more step: a conflict choice made after a commit on the same branch is applied (it fails
  without the `applyIfStale` of `resolveConflictCommand`). Its git calls check their exit code.
- The sync test of `onReset` also covers a prepared candidate outdated by a commit.
- From agy's review: a path with a saved edit stays a managed task even when its repository file is missing (the condition is
  `!prior && savedRel === undefined`): a file written in the copy there is displaced instead of being sent to the repository. The
  1.0.19 test (c) moves the repository's file first, or it passes without the rule. `headOf` returns `''` for a `.git` file on
  every platform.
- Added by the user after the review: the status after each apply (`localChanges` with `background`) has `GIT_OPTIONAL_LOCKS=0`; in `syncCopy` a path already
  listed in conflict whose base is `''` or missing is decided with `UNRESOLVED` (local, draft and managed copies). `decideFile` is unchanged.
