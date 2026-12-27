# 83. OpenCode 0.1.1 — check the incoming catalog and the requested branch before syncing

Findings C and E of 12-opencode.md. Both affect automatic syncs. One can interrupt a running tool call and the
other can leave a project using the wrong instructions while its row says “up to date”.

## C. Ask before a catalog change moves a connected server

In `opencode/manager.js`, `serversToRestart` looks for changed files below currently ticked folders. A change to
`marketplace.json` alone can remove one of those folders from the next snapshot. Every server using
`${CURSOR_PLUGIN_ROOT}` in that repository then gets a new path, even if its own plugin didn't change.

- Use the incoming tree supplied by `lib/sync.js` to account for the selected plugin folders that publication
  will include. Reuse the catalog, naming and selection rules used by publication. Check the effect of removing,
  adding, moving or renaming a selected plugin, including selections followed through a rename.
- When this would change the root of a connected team server in any open project, wait before moving the
  checkout. Keep its snapshot and running configuration. Show **Update available**, name the affected servers
  and ask at most once per day per repository, as for a changed server entry.
- Keep the checks for changed and removed server entries, including servers that don't use their plugin's root.
  A change to marketplace descriptions alone or to an unticked plugin needn't hold an update when the snapshot
  and running servers would stay the same.
- Preserve manual **Sync**, **Sync now**, **Update now**, the existing handling of a switch to a branch named in the settings
  and the rule for a repaired config where no window receives the question. Leave Cursor's sync policy unchanged.

## E. Honor a branch change even after a recent sync

The age of a previous sync only helps if it applies to the requested target. A managed repository keeps the same
key when its configured branch changes.

- At startup and on the timer, skip a recent sync only if it still applies to the configured target. Cover a
  switch between named branches and the return to following the default. Keep the existing deduplication for
  several projects opening on the same target. Keep the interval's off behavior.
- The repository row must distinguish the requested branch from the one actually in use when a switch is
  pending or failed. Avoid claiming that the requested branch is up to date while loading the previous one.
- Reuse the checkout and upstream information already available. If a change to stored data is proposed, settle
  which releases must carry over with the user before planning, as in 04-simple-rules.md.

## Done when

- With `review` and `docs` selected and a connected server rooted in `review`, remove only the `docs` entry
  from the marketplace. Test startup and timed sync. The first waits and asks, a repeat waits without a second
  question, and manual approval installs the update. Check the checkout, snapshot path and expanded command.
- Cover the same change with `docs` unticked, an unchanged root-independent server, a disconnected server and
  a connected server in a second project. Keep the existing positive and negative restart tests.
- Give `main` and `topic` different skill text. Change the configured branch immediately after syncing. Check the
  row, checkout and loaded text after startup, on a timed sync and when switching back. A missing branch reports
  the failure and leaves the working version available. A recent sync on the same target is still skipped.
- Build on `test/opencode-manager-servers.test.js`, `test/opencode-manager-sync.test.js` and their cached fixtures.
  Exercise the catalog-only update with the real local test server in `scripts/opencode-live-test.js`. Verify
  that its process stays up while the question is open. Update `opencode/README.md` and `docs/code-shape.md`.

No branch picker, new restart controls or change to the CLI's read-only loading is requested.

## Measured on 0.1.0 (2026-12-27)

Throwaway repositories, `review` and `docs` ticked, a simulated connected server `lint` that names `${CURSOR_PLUGIN_ROOT}`, a timed sync.

| A teammate's change | Result today | Folder of `lint` moves |
| --- | --- | --- |
| `docs` leaves the marketplace, or a ticked `docs` comes back | installed, no question | yes |
| `docs` without a `plugin.json` renamed in the marketplace, with a `renamed` record | installed, no question | yes |
| The server's default branch goes from `main` to `trunk`, with another skill text | switched, no question | yes |
| The default branch is renamed, same commit | switched, no question | no |
| Descriptions only, an unticked `docs` leaves, or the marketplace gets another name | installed, no question | no |
| Only a script, which is then held | waits and asks | no |
| The folder of `docs` moves with the same files, or `docs` is renamed in its `plugin.json` too | waits and asks | no |
| `review` renamed with a record, only a server that doesn't use its folder is connected | waits and asks | no |

E, with the last sync recent: after `main` -> `topic`, startup and timed syncs answer `skipped`, the row says "up to date · topic" and
`main` is loaded. The same happens on the way back to the default branch, and with a branch that doesn't exist, until **Sync now**. After an
`error`, `offline` or `busy` result nothing is skipped, so going back from a missing branch works already.

`extension.js` (`pauseCheck`) already works out the selection that an incoming catalog gives, for Cursor's own question.

## Decisions

By the user, 2026-12-27:

- **The server's default branch changes:** an automatic sync asks first, like any other update, when it would restart or stop a connected
  server. So does a return to the default branch that the user wrote in the settings by hand: the two can't be told apart
  without storing more. A switch to a branch named in the settings still never asks.
- **Review:** codex, of this document before the plan, and of the code at the end.

Chosen without asking:

- **One rule for an update that waits.** The selection is worked out with the steps of the publication (renames, ticks), for the commit the clone is
  on and for what the update would give, with the other repositories as they are. The update waits when
  - a connected server uses its plugin's folder, and the ticked plugins that have something active differ by name or folder between the two, or a
    file changes below the folder of one that is active in the clone or after the update; or
  - a connected server is gone, isn't selected any more, or has another key (file, name and entry). A renamed plugin or server counts as gone, as
    before: it needs a new approval when its file or name changed, so it would stop.
- **Commits are compared, not the clone's files**: an edit made by hand in the clone isn't a change of the team, and must not make every update ask.
- **The repository keeps its present name** in that comparison: a new marketplace name moves no folder and unticks nothing (see the known limits).
- **Local changes in the clone come before the question** when both stop a switch (by the user, 2026-12-27): approving it would only fail.
- **It still asks a little too often:** for a script that will be held, and a folder that moves with the same files. Knowing better means building the
  snapshot before the update is installed (04-simple-rules.md, rule 3).
- **Working it out writes nothing.** A failure to read the incoming tree ends the sync with an
  error and leaves the checkout, as today.
- **The selection step is shared**: it moves from `extension.js` to `lib/`, and both hosts use it. Cursor behaves as before.
- **A switch is checked once the target branch is fetched**, so the same rule applies to it. A default branch that is only renamed switches without
  a question. While it waits, **Sync**, **Sync now** and **Update now** install it.
- **A recent sync counts only when the clone is on the requested branch**: the one in the settings, else the default branch that the last sync
  recorded. When either isn't known, it syncs. A recent `waiting` result doesn't count either: it may be about a branch that isn't wanted any
  more. This is for OpenCode alone; Cursor's timed sync stays as it is. Nothing new is stored, so nothing is migrated from 0.1.0.
- **The row names both branches** when the clone isn't on the requested one. It never says which branch a failed sync tried, as the result doesn't:
  - `waiting to switch · main (topic requested)`, in place of "up to date";
  - `error · main (topic requested)`, with the last error under it;
  - `Update available · main (trunk requested)`.

  Otherwise the row is as before, also when one of the two isn't known or the repository isn't cloned yet.

## Known limits

Found by codex in its review of this document (2026-12-27). The user decided to document them, in `docs/development.md` (**Known limits**) and
in `docs/code-shape.md` for the reasons; the third is already in `opencode/README.md`. None loses data or runs code that wasn't accepted.

- Two ticked plugins of a repository have a server of the same name, both accepted. A rename of one plugin that keeps its folder can change which
  one comes first: the other server takes over without a question.
- The only ticked item of a plugin is one added by hand in the clone. When the team removes that plugin from the marketplace and puts it back, the
  repository's servers restart without a question, as no commit has that item.
- A server that writes a file beside its script restarts at the next publication, with or without an update, also while a question is open: the
  snapshot is repaired. Python's cache is the exception.
- An update that gives a repository the name of another one, or a former name that ticks still use, can hide that other repository or untick its
  plugins: its servers stop. Only the servers of the repository that is updated are checked.
- A new marketplace name that a leftover tick in the settings already uses (`company:docs`) turns that plugin on: the servers restart without a
  question. Found in the review of the code, documented by the user's decision.
- The Git server's default branch no longer exists and the settings go back to the default: the clone stays where it is, and the row goes
  on saying `waiting to switch`.

## Review of this document

codex, one round, 2026-12-27: 5 majors, 3 questions, 1 minor. Corrected above: renamed servers, the row of a failed switch, an outdated `waiting`
result, two inaccurate sentences. The others are the known limits, by the user's decision. The comparison of commits came from
checking its findings. No second round.
