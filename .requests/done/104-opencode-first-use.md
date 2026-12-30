# 104. First use and the complete OpenCode workflow

**Status.** Done on 2026-12-30, with results in 104-opencode-first-use.plan.md. Agreed after 99-opencode-project-selection.md through 103-opencode-current-setup.md. "Decided before the plan" below wins over the rest.
Bring the six changes together for OpenCode. Release version and publication are separate decisions.

## A first visit

I have just installed Team Plugins and have no chat yet. **Settings → Team Plugins** should let me
add a repository or local clone, preview its team presets and make a personal copy. I can skip that
step and start with individual ticks. Copying never makes a preset the default. Explain exactly
which projects **Make default** will change before I confirm.

- With no repository, show **Add repository** and **Add local clone** in Settings. From an empty
  panel, lead directly there. Keep invalid configuration, Git errors and recovery actions visible.
- No upgrade help: 0.1.0 and 0.1.1 were only used for tests (99, the user, 2026-12-30).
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
which file holds the repositories and which one the choices. Keep developer details,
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
4. **Protect existing work.** Start a CLI before Desktop and check that no selection runs. Verify that choices
   survive a restart. Exercise a closed project, an interrupted publication, simultaneous writers,
   a paused server, held scripts and agents, an automatic restart prompt and local clone edits.
   Check for leaked credentials or expanded server arguments in messages and stored state.
5. **Inspect the UI.** Test keyboard navigation, narrow layouts, inaccessible or slow RPC, two
   identical names, switching chats mid-dialog, warnings with the panel folded, and the composer
   menu with and without host support. Record any cases still requiring a hand check.
6. **Check both hosts.** Run the repository's cross-platform tests and lint, verify the OpenCode
   tarball and isolated install including the local npm route. Exercise Cursor regressions for shared
   code. Record host versions, actual results and outstanding checks before choosing a release.

## Tested before the plan (2026-12-30, OpenCode 2.7.0, macOS, isolated copy)

| Question | Result |
| --- | --- |
| Is there a moment without a session? | Hardly. A new OpenCode opens an unsent chat in the home folder by itself, so **Open as panel** almost always meets an unsent chat. A panel needs a sent one |
| Does the plugin work when it is installed while OpenCode runs? | Yes, at once. The open window asks for the approval, and the server that was running already has the plugin. No restart is needed, which the README asks for |
| What does a command-line session do before Desktop was ever opened? | Nothing of the team is in the request to the model, no folder is written, and Desktop then starts as on a new computer |
| What does an address with a mistake say? | **Repository added**, as if it had worked. The error is only under its row |
| What does the panel offer without a repository? | Dead ends: the preset, **Add temporarily…** and **Active items, 0**, above "No repositories configured yet." |
| And with a repository and nothing chosen? | `Default`, **Active items, 0** and a folded repository. Nothing says how to start, nor does Settings after **Skip** or a copy |
| Can the real pictures be taken in the live test? | Yes, at double size, without a window |

All five live scenarios and the 1,894 Node tests pass before the change.

## Decided before the plan

Agreed with the user on 2026-12-30. Reviewer: codex.

**The panel**

- *Nothing chosen* is what `isEmptySetup` of `lib/setupTree.js` says, as in Cursor: it follows an empty default, and has no active item, problem, customization, temporary addition or Undo. Never
  before the first load. An empty preset that was chosen keeps its row and its name.
- **My setup** then has one sentence and three rows in place of the preset and **Active items**: **Choose a preset…**, **Browse catalog**, **Add temporarily…**. The first tick brings the usual rows back.
- **Browse catalog** unfolds Catalog and its first repository that has a plugin (else the first; decided after the review, 2026-12-30), and gives that row the focus.
- Without a repository there is one sentence and one row, **Add a repository in Settings…**, and no Catalog. Customizations and temporary additions that are left keep their rows.

**Settings**

- Without a repository, the page starts with what to add, and has **Add repository** and **Add local clone** beside that text.
- With a repository, when nothing is on now (no project has a preset, a tick, an untick or a temporary addition, and the default preset is empty; decided after the review, 2026-12-30), one line says where to choose: in the panel beside a project's chat. A copy says the same once it is saved.
- A repository that can't be used (not read, a conflict, a name that is taken) stays in the list, and the message says so with the reason, in place of **Repository added**: after a sign-in, **Sync now** is enough. A wrong address is removed and added again.
  One that another window of the same user is still downloading counts as added, without a word about it: the user is doing that, and its row says it (decided after the review, 2026-12-30).
- **Make default** says that it also counts for projects opened later, and on the command line.
- **Open as panel** without a sent chat says: `Open a chat in your project and send a first message. The Team Plugins panel shows beside it.`

**The README**: the journey of this request with the demo's repository (`scripts/make-demo.js`), in new pictures of the settings, the panel and the control. A new live scenario, `first`, walks the same
journey and checks the README's figures, so that they can't go out of date unseen.

**Checks**: most of the list above has a test since 99 to 103. The plan says which ones, and adds the missing: a command line before Desktop, a first visit from nothing, a restart with lasting choices, a
third folder opened by the command line with a default that isn't empty, and what the host and the model receive, with versions and paths, against the panel and the control.
