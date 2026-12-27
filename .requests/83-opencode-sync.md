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
- Preserve manual **Sync**, **Sync now**, **Update now**, the existing handling of user-requested branch changes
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
