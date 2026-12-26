# 02. One shared core for the Cursor and OpenCode extensions

**Aim** (from the user, 2026-12-23). The two extensions share as much code as possible.

**Status.** The aim is decided. Its main rule is in `AGENTS.md`, and the moves below are in requests 75, 76 and 78 (2026-12-23).
Request 78 is done: the clones on disk, the repository names, the steps to the selection (`lib/configured.js`), the state of a
repository (`repoStatus`) and the interval limits (the server sends the delays) now exist once. The tables below are as measured
before it.

## Where we are

Measured at `2b4ede1` by following the `require` calls. Nothing was run.

| Code | Lines | Used by |
| --- | --- | --- |
| 24 modules of `lib/` | 9,181 | both |
| 19 modules of `lib/` | 7,316 | Cursor only: mostly authoring, sharing, editable copies |
| `extension.js` | 8,319 | Cursor only |
| `opencode/*.js` | 3,103 | OpenCode's server part |
| `opencode/gui/*.js` | 1,027 | OpenCode's window |

The base is sound. Git sync, the catalog, the selection, the pausing rules, locks and error messages have one implementation, and
OpenCode uses `lib/` directly, with no copy of a module.

What is duplicated is the layer above: the steps that call those modules in the right order. Cursor's are in `extension.js`, which
requires `vscode`, so OpenCode could not use them and wrote its own in `opencode/manager.js`. The next requests need more of these
steps, so without a change the duplication grows.

## What exists twice today

The rows done by request 78 are marked; Cursor's behaviour was kept where the two differed.

| What | Cursor | OpenCode | Do they differ? |
| --- | --- | --- | --- |
| List the clones on disk (done) | `readExistingClones` | `listExistingClones` | Yes: Cursor leaves out a folder whose origin can't be read, OpenCode keeps it. With another clone of the same repository on disk, Cursor uses that one and OpenCode the unreadable folder |
| Remember repository names (done) | `rememberRepoNames` | `updateRepoNames` (`opencode/config.js`) | Yes: with the lock taken, Cursor still follows a rename for this refresh, OpenCode keeps the names of the file |
| From the settings to the merged catalog and the selection (done) | `doApply`, `reposAndCatalogs` | `loadCatalogsAndSelection` | Same order of steps. OpenCode reads strictly, Cursor skips a repository that is syncing: both wanted |
| Find the version accepted before, for a diff | `recordedCommit` | `findAcceptedCommit` | Yes: Cursor checks that Git still has the commit and tries the other clones, OpenCode takes the first and shows an empty "before" if it is gone |
| The state of a repository (done) | `repoStatus` (`lib/treeModel.js`) | `statusFromSyncResult`, `STATUS_TEXT` | Yes: a sync held by another process is normal in Cursor, an error in OpenCode |
| Which rows the tree opens itself at (done, request 76) | `rowsToShow`, `rowsNotShown` | `markedRows`, `openMarked` | Same rule, different rows |
| Limits of the update interval (done) | `lib/polling.js` | copied in `opencode/gui/app.js` | No |

The four differences on clones, names, accepted versions and repository state don't look deliberate: nothing in
`docs/code-shape.md` explains them. The one on clones was reproduced with `listRepos` (2026-12-23), the others were found by reading.
Each needs a decision when its code is shared.

## Rules

1. **A decision goes in `lib/`.** What is active, what is paused, what changed, what state something is in, and what order the
   steps come in: one function, tested with Node, used by both.
2. **The host keeps what only it can do**: read its settings, draw, notify, register with its API, store its files.
3. **Share when the second host needs it.** A request that needs something `extension.js` already does moves it to `lib/` first, with
   Cursor using it from there, then builds OpenCode's part on it. Code that only one host needs stays where it is.
4. **Pass data and functions, not the name of the host.** `lib/` never asks whether it runs in Cursor or OpenCode. An option says what
   it changes, as `kinds` (`lib/pausing.js`) and `promote` (`lib/selection.js`) do.
5. **A difference is written down.** When the two behave differently on purpose, `docs/code-shape.md` says why. Otherwise it is a bug.
6. **OpenCode's window receives results.** `opencode/gui/` can't use `lib/` today, so the server part computes with `lib/` and sends the
   answer in `getState`. The window only draws and keeps what is folded.

Rule 6 is confirmed by a probe (OpenCode 2.6.7, 2026-12-23): in `app.js` and `init.js`, `require('../../lib/polling')` fails with
`require path escapes script folder`.

## What stays separate

- **How files reach the host.** `lib/materialize.js` keeps editable copies in step both ways, `opencode/snapshots.js` publishes
  read-only versions. 01-plugin-publication.md says why.
- **Registration, settings storage, drawing**: `lib/registrar.js`, `opencode/config.js`, the tree view, `opencode/gui/init.js`.
- **What only OpenCode has**: name collisions with the project, filling in a command's arguments, the expansion of server variables.
- **Authoring**: creating, renaming, sharing and pushing stay in Cursor, as 73-convert-to-opencode.md decided for conversion.
- **Small helpers** such as `isPlainObject`, repeated in many files: a few lines each, with no decision in them.

## Considered and set aside

- **One common manager with an adapter per host.** The two life cycles differ too much: Cursor applies to editable copies in several
  windows, OpenCode publishes for several projects and a command line. The adapter would carry most of the code.
- **One pass that moves everything first.** It would change code that works, mostly in `extension.js`, which CI doesn't run, before
  knowing what OpenCode needs from it.
- **One tree model for both.** The rows differ (published, loaded, name collisions on one side; project overrides, files, drafts on the
  other). Share the states and the rule for opening rows, not the rows.

## What it means for the open requests

77-show-during-refresh.md, 78-opencode-local-clones.md and 79-refuse-team-symlinks.md are done. So are 76-opencode-update-notices.md and 73-convert-to-opencode.md. Next is 75. The shared repository check in 03-team-repository-symlinks.md applies to both hosts.

| Request | Move to `lib/` first | Why there |
| --- | --- | --- |
| 79-refuse-team-symlinks.md (done) | One check for links in team plugins (`lib/teamLinks.js`) | Both hosts need the same decision before they read, copy or publish team content. Outside plugins keep their own rules |
| 78-opencode-local-clones.md | Listing the clones, remembering names, the steps from settings to selection, the state of a repository | `opencode/manager.js` calls `listRepos` in four places, each with `localRepositories: []`. One place to change instead of four, and "local clone" and "offline" already have their text in `repoStatus` |
| 73-convert-to-opencode.md (done) | Nothing: its states are already planned in `lib/` | Conversion and the reading of converted files belong there too |
| 75-opencode-mcp-and-desktop.md | Finding the accepted version for a diff | Servers add a second kind of diff to `getDiff` |
| 76-opencode-update-notices.md (done) | `updateRepo` (`extension.js`, 127 lines) and the rule for opening rows | The request reuses the parts in `lib/updates.js`, but the steps that join them are only in `extension.js`: they would be written a second time. **The largest risk of duplication** |

The copied interval limits can go in request 78, which adds the choice of an interval: the server sends the delay, ready to use.

Sharing the list of repositories brings local clones to code written for managed ones. What syncs or deletes a folder must say that it
is for managed repositories only: see request 78.

Each move is a step of its request, before the new behaviour, with Cursor's behaviour unchanged unless the plan says otherwise. Moving
code out of `extension.js` also makes it testable in CI, as 10-remaining-items.md asks (item 1).

## Done when

- Each row of "What exists twice today" is shared, or its difference is explained in `docs/code-shape.md`.
- Requests 73, 75, 76, 78 and 79 are done without adding a row to it.
