# 104. First use and the complete OpenCode workflow

**Status.** Draft, after 99-opencode-project-selection.md through 103-opencode-current-setup.md.
Bring the six changes together for OpenCode. Release version and publication are separate decisions.

## A first visit

I have just installed Team Plugins and have no chat yet. **Settings → Team Plugins** should let me
add a repository or local clone, preview its team presets and make a personal copy. I can skip that
step and start with individual ticks. Copying never makes a preset the default. Explain exactly
which projects **Make default** will change before I confirm.

- With no repository, show **Add repository** and **Add local clone** in Settings. From an empty
  panel, lead directly there. Keep invalid configuration, Git errors and recovery actions visible.
- On upgrade from OpenCode 0.1.0 or 0.1.1, explain in the upgrade instructions and empty-state help
  that repositories remain configured and old ticks and exclusions are ignored. Start from an empty
  Default and let me choose again. Include the background server restart in the instructions, and show the
  same advice when the window finds an older server (99).
- With a catalog and no selection, offer **Choose a preset…**, **Browse catalog** and **Add
  temporarily…** in the project panel. A first tick works immediately and comes back next time.
  Offer **Save current setup as…** from the preset name. Link to management in Settings.
- Never fill an intentionally empty setup. Preserve an explicitly chosen empty preset's name.
  Keep exclusions, unavailable choices, review, errors, Undo and temporary entries accessible when
  nothing is loaded. Wait for the first load before showing an empty state.
- **Open as panel** takes me to the current session. Without one, or in an unsent chat, tell me to open a
  chat in the intended project and send a message. Keep the Settings and panel commands
  discoverable from either place.

## Teach one journey

Update opencode/README.md, the Cursor comparison and real screenshots. Start from installation and
Desktop approval. Configure the repository once, copy Backend in Settings and choose it in two
projects. Exclude one tool in acme-web. Add Debugging to acme-api from the composer, inspect the
change in estimated cost, keep a skill and clear the rest. Reopen each project from the command line.
Use figures from the fixture. Show how to recognize a held agent, an unsupported rule and a server
that loaded but failed to connect.

Make the scope of each action easy to look up, especially changes to a shared preset, accepting code,
retrying servers and temporary additions. Explain that a shared CLI sees live project additions and
an independent server loads lasting choices. Closing Desktop can leave its server running. Describe
upgrade behaviour and which configuration fields are still authoritative. Keep developer details,
host limits and the reasons for differences from Cursor in docs/development.md and docs/code-shape.md.

## Before release

Bring the preceding requests' tests together in scripts/opencode-live-test.js with isolated storage,
local repositories and the fake model. Keep fast selection tests in Node. Compare what the host and
model receive, including paths and versions, with the panel and composer. A matching generation
number alone proves too little.

1. **Start small.** Fresh install, no session, add a repository, skip the preset, open a project,
   tick one skill, restart, preview, reveal, untick and undo. Deliberately empty the setup and reopen.
2. **Reuse.** Copy a team preset, mix repositories, choose it in two projects and customize one.
   Switch away and back. Edit, rename, change default and replace a deleted preset. Check a third
   directory first opened by CLI. Confirm that team repositories and project files stay clean.
3. **Debug.** Exercise the overlapping additions of request 102 in two chats of A and one of B,
   including a new plugin, an exclusion and a collision. Check the shared CLI and an independent
   server. Keep one item, clear, then repeat through Desktop exit, reconnection and server restart.
4. **Protect existing work.** Upgrade from 0.1.0 and 0.1.1 using valid, linked and invalid
   configurations. Start a CLI before Desktop and check no prior selection runs. Verify new choices
   survive restart. Exercise a closed project, an interrupted publication, simultaneous writers,
   a paused server, held scripts and agents, an automatic restart prompt and local clone edits.
   Check for leaked credentials or expanded server arguments in messages and stored state.
5. **Inspect the UI.** Test keyboard navigation, narrow layouts, inaccessible or slow RPC, two
   identical names, switching chats mid-dialog, warnings with the panel folded, and the composer
   menu with and without host support. Record any cases still requiring a hand check.
6. **Check both hosts.** Run the repository's cross-platform tests and lint, verify the OpenCode
   tarball and isolated install including the local npm route. Exercise Cursor regressions for shared
   code. Record host versions, actual results and outstanding checks before choosing a release.
