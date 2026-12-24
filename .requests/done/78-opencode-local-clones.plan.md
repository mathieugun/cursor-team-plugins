# Plan: 78. OpenCode, local clones and the update interval

Request: `78-opencode-local-clones.md`. Branch: `request/78-opencode-local-clones` from `main`.
Implement after 79-refuse-team-symlinks.md supplies the shared check described in 03-team-repository-symlinks.md.

## What the probes showed

OpenCode 2.6.7, macOS, 2026-12-23, in the sandboxed copy of `scripts/opencode-live-test.js`:

- **Watching a folder works.** The server part runs on Bun 1.4.4, and `fs.watch(folder, { recursive: true })` reported, within
  about 50 ms: a write, a file replaced by a rename, a new nested folder and a later write in it. It still worked after the folder
  was moved away and back. Not probed: Linux and Windows.
- **It also reports neighbours whose name starts the same way**: watching `probe` gave events for `probe-result.txt`. An event
  only means "look again", never "this file changed".
- **The window can't load `lib/`**: `require('../../lib/polling')` fails in `app.js` and `init.js` with `require path escapes
  script folder`. The server part must send what the window needs. This also answers the open question of request 76.

## Decisions

1. **A session reads a local clone itself, at load.** `resolved.json` gets a list `local`: for each clone in use, its key, name,
   folder and ticks. Each session reads the plugins from the folder with the same code as the publication.
   - Listing the items there, as for managed repositories, would break the command line: a skill renamed in the clone would be a
     missing file, and its whole repository would be skipped until Desktop runs again.
   - Reading `team-plugins.json` in each session would lose the clones as soon as that file is invalid.
   - So the path is also in `resolved.json`, in the user's own data folder. It still goes nowhere else.
2. **An edit is followed by watching the folder** in Desktop. **Sync now** does the same check, for where watching fails. A
   command-line session reads the clone when it starts.
3. **The three differences**: Cursor's behaviour for all.
   - A clone folder whose origin can't be read is left out of the choice, so another clone of the same repository is used. Alone,
     it is still used, through its usual folder name, and shows its error.
   - A sync held by another process is no error: "another window is updating it". The publication that follows is no error either:
     see step 2.
   - With the names file locked, a rename is still followed for that refresh.
4. **A change of interval takes effect within 5 minutes.** Turning it off takes effect at once, as the server part refuses a timed
   sync when the interval is 0.
5. **A link in a plugin fails the whole clone**, by the check of request 79, with the folders it skips. The error names the clone and the
   path, its ticks are kept and the other repositories load. A clone read in place has no snapshot to fall back on. Its catalog is still
   read for its name, so that it keeps replacing the managed repository of the same name.
6. **A local clone inside the plugin's own storage pauses all updates until it is moved** (step 3). This protects
   the folder from Git and cleanup even when its contents pass the check in decision 5. Already loaded plugins stay
   active while the configuration is invalid.

## Steps

Request 79 changes Cursor's handling of team links. Each step here keeps that behaviour and ends with the suite passing.

### 1. Shared code: `lib/configured.js`

- `readExistingClones(reposDir)`: Cursor's version.
- `rememberRepoNames({ file, named, readable, log })`: Cursor's, with its answer when the lock is held.
- `nameAndMerge({ list, catalogs, remember })`: names, former names, which are in use, merged catalog. Used by `doApply`,
  `reposAndCatalogs` and `loadCatalogsAndSelection`. Reading the catalogs stays with each caller: OpenCode reads strictly, Cursor
  skips a repository that is syncing.
- `selectionOf({ catalog, user, project })`: the ids brought up to date, then `selection.effective`; returns both. A second
  function, not the end of `nameAndMerge`, because Cursor runs `migrateIds` between the two and then reads its settings again.
  Cursor passes its project overrides, OpenCode none. Used by the same three callers.
- `isManaged` moves to `lib/repos.js`.
- `repoStatus` (`lib/treeModel.js`) also returns `kind`, so that OpenCode can put a long error under the row. Its texts stay.

`listExistingClones` and `updateRepoNames` go away.

### 2. OpenCode on the shared code

- `opencode/manager.js` gets one `configuredRepos(cfgRes)`, in place of its four calls of `listRepos`.
- `getState` sends each repository's `text`, `kind` and `problem` from `repoStatus`. `statusFromSyncResult` and `STATUS_TEXT` go
  away. A repository replaced by another one now says so.
- **A checkout locked by another process no longer stops the publication.** Today `rebuildAndPublishUnlocked` throws `busy`, for
  every repository. Instead, the locked one keeps its previous items and snapshot, without what was unticked since, and with no
  entry in `errors`; the others are published. A read that fails while the lock is held counts as locked too. An item ticked
  meanwhile says "not published yet".
- **No active plugin is believed only under the lock.** During a checkout, a catalog can be read without an error and list nothing, and
  the loop skips such a repository before its lock: its items would go. When a repository has published items and now shows no active
  plugin, its lock is taken and its catalog read again before they are removed. If the lock is held, it is the case above.
- The answer names the repositories left waiting, and `opencode/index.js` publishes again every 5 seconds until none is.
- **Waiting isn't a sync.** `recordStatus` gives a busy result the current time today. It keeps the time of the last sync instead,
  and "another window is updating it" goes away once a publication gets the lock, also when the other process wrote no new state.

### 3. The user's folder is safe

Before a local clone can be configured.

- **One rule, in `opencode/config.js`**: the configuration is invalid while a local clone is inside the plugin's storage, its path taken as
  written or real. The storage folder itself can be a link. Links that someone makes inside the storage aren't handled.
- An invalid configuration already stops syncs, publications, pauses and cleanups, and keeps the last published plugins active. The
  message names the folder to move.
- **The rule comes with the reading**: one function gives the configuration to `opencode/manager.js`, for reads and changes alike,
  and to the timer of `opencode/index.js` that waits for a fixed file. Nothing else reads it.
- **Removing the line isn't enough**, as the next cleanup would delete the folder. When the rule first applies, its path is written to
  `user-folders.json`, in the storage folder, before anything else. The configuration stays invalid until the folder is moved or
  deleted; the entry then goes. If that file is damaged or can't be read, the configuration is invalid too, and the message names it.
- The kind is checked as well, for local clones elsewhere: `syncNow` takes managed repositories only, whatever keys it is given;
  `evaluatePauses` and the snapshots skip local clones, so no Git command runs in them and no record is written for them.
- `removeRepository` deletes a folder in one place, just after reading the configuration again, and only for a managed repository
  directly under `repos/`.
- The configuration is read once more right before `removeOtherSnapshots`, as `writeResolved` can wait for a lock. If it is invalid by
  then, nothing is removed.

### 4. Local clones

- `opencode/config.js`: `localRepositories`. A path that isn't absolute stays in the file and has a row with an error; it is never
  read.
- `opencode/localClones.js`: `readLocalItems(entry)`, from a `local` entry of `resolved.json` to its items, with
  `opencode/effective.js`. Used by sessions and by `getState`. A clone that is gone or can't be read is one failed repository,
  named in the error; the others load.
- `readLocalItems` applies the rule of step 3 to the real path: a published path can lead into the storage since then. That clone is an
  error and isn't loaded.
- The check of request 79 on the disk comes before anything is loaded, in Desktop and in a command-line session. No Git call.
- `readCatalog` gets one option, `keepText`, off for Cursor. Each item keeps the text it was read from.
  **What an item is and what it says then come from one read.** `opencode/convert.js` classifies and loads that
  text, and doesn't open the file again. With two reads, a rule made manual in between was still loaded, with its
  new text (reproduced), and nothing corrects that in a command-line session.
- `writeResolved` compares `local` too, so a tick there moves the generation. Local items come first, as in Cursor.
- `addLocalRepository({ path })` refuses: a path that isn't absolute, isn't a folder, is already listed, or breaks the rule of
  step 3. `removeRepository` on a local clone removes the path and publishes, and does nothing else.
- Window: **Add local clone** (`Workspace.PickDirectoryAsync`). A local clone's row has **Remove** only, and the confirmation says
  that the folder stays.

### 5. Following edits

- `opencode/index.js` watches the folders of `local`. **Watching, and the 5-second retry of step 2, start only from the calls that
  manage plugins**: `getState`, `syncNow` and those that change something. `reload` never starts them: a command-line session can
  receive it.
- Events in `.git` are ignored. The first event starts one check 300 ms later; later events don't push it back, or a busy folder
  would never be checked.
- The check reads the clones again. A clone with a new link is an error, like one that can't be read: its items go, and come back with
  the first check after the repair.
- Reload skills and commands only if the resulting list differs from what is loaded. Compare the id, kind,
  name, description, text and path of each item, in order. The path counts because OpenCode was given it: a skill moved with the
  same text would lose its other files. A half-written file is corrected by the event of its end.
- A publication that changes nothing makes the same check: that is what **Sync now** uses.
- A folder that can't be watched is tried again at each `getState` and sync.

### 6. Update interval

- `setUpdateInterval({ minutes })`, and a list above the tree: Off, 5, 15, 30 minutes, 1 hour, 4 hours, 1 day, 1 week, plus the
  value of the file when it is another one.
- `getState` sends `syncMs` and `checkMs`, and `app.js` loses its copy of the limits. It asks for the state every `checkMs` (5
  minutes) in every case.
- `syncMs` is 0 when the interval is off or there is no managed repository, so adding the first one changes it.
- **The sync timer restarts only when `syncMs` changed.** Restarted at each question, an interval over 5 minutes would never end.
  On a change, `app.js` also asks for a timed sync, which the server skips if the last one is recent enough.
- **The offline retry keeps its time while a repository stays offline.** Today each answer cancels it and starts it again; with a
  question every 5 minutes, a retry after 5 minutes might never come. It starts again only after it ran, and stops when nothing is
  offline or the interval is 0.
- A managed repository's row shows when it was last synced.

## Tests

- `test/configured.test.js`: the four functions, `selectionOf` with and without project overrides; a clone without a readable
  origin beside another of the same repository, and alone; names with the lock held.
- `test/opencode-manager.test.js`:
  - a clone alone, one that replaces a managed repository, one removed, a missing folder, a relative path, a changed script that
    isn't paused, a skill renamed with no publication since;
  - **the folder is safe**: a clone with uncommitted, untracked and unpushed work has the same files and Git state after **Remove**
    and after a startup, timed and asked sync;
  - **a clone in the storage**: written by hand under `repos/` with the origin of a managed repository and an old `index.lock`, under
    `repos/` with the name of a temporary clone, at `snapshots/mine`, at `snapshots/<key>/<id>`, in `incoming/` and older than an hour,
    and once through a link from outside. For each, after `getState`, every kind of sync, each change and a publication: same files, same
    Git state, no record written, the loaded plugins still active. Again after its line is removed. Once it is moved, syncs start
    again by themselves. Once more with the storage folder itself behind a link;
  - a clone configured at `snapshots/mine` while `writeResolved` waits: nothing is removed;
  - a published clone path that leads into `repos/` since then: not loaded, in Desktop and in a command-line session;
  - a damaged `user-folders.json` blocks and says so;
  - a clone with a link that replaces a managed repository: the managed one doesn't come back;
  - a link added to a clone after loading: its items go in Desktop and in a new command-line session, the error names the path, and they
    come back once it is an ordinary file with the same text;
  - a rule made manual between two reads: never loaded with its new text;
  - a skill folder moved with the same text: reloaded with its new path;
  - a checkout lock held during a whole sync, with a plugin ticked: no error, its previous version stays, the other repository is
    updated, and the time of its last sync doesn't move. Once the lock is released, the plugin is published and the status gone,
    with a holder that synced and with one that didn't;
  - a catalog read as empty during a checkout: the items stay, and the plugin is right once the lock is released. A repository that
    really has no plugin left loses its items;
  - `reload` alone starts no watcher and no timer; `getState` does, and `dispose` ends them;
  - a timed sync with the interval at 0 does nothing.
- `test/catalog.test.js`: `keepText`, on and off.
- `test/opencode-gui.test.js`: the rows, the two dialogs, the list of intervals; with a 1-week and a 1-hour interval, repeated
  questions don't restart the timer; a changed one does, and so does the first managed repository. Offline with a 1-week interval,
  repeated questions don't move the retry.
- `scripts/opencode-live-test.js`: add a clone, tick a skill, edit it, see the new text in both projects; a command-line session
  loads it; change the interval, then turn it off. The copy of the plugin gets shorter limits in its `lib/polling.js`, so that
  this takes seconds. The folder picker is a system dialog that can't open there: the clone is added through RPC.
- Cursor: the suite, then all of `scripts/live-test.js`, as steps 1 and 4 touch `doApply` and `lib/catalog.js`.

By hand: the folder picker, once, in the real app.

## Docs

`opencode/README.md` (local clones, storage limits, scripts there are never paused, replacing links with ordinary files, the
`external_directory`
rule for a clone's folder, the interval), `docs/development.md`, `docs/code-shape.md` (the probes, decisions 1, 5 and 6, one read
per item), `AGENTS.md` (`lib/configured.js`, `opencode/localClones.js`, under 24,000 bytes), 02-shared-code.md (the rows
done, rule 6 confirmed) and request 76 (the window can't load `lib/`).
