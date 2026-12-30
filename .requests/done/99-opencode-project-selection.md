# 99. A private setup for each OpenCode project

**Status.** Done on 2026-12-30, results in the plan. Claims checked with OpenCode 2.7.0 on the same day.
The six requests below describe one OpenCode workflow with its own release number: nothing is released between them. See
92-project-selection.md through 97-setup-walkthrough.md and the corrections in 98-setup-review.md.

| Request | What I can do |
| --- | --- |
| 99-opencode-project-selection.md | Use different tools in two projects, including from the command line |
| 100-opencode-personal-presets.md | Share a personal setup across projects and copy a team's preset |
| 101-opencode-my-setup.md | See what this project actually loaded and change it beside the chat |
| 102-opencode-temporary-additions.md | Add debugging tools for a while and remove them together |
| 103-opencode-current-setup.md | See the cost and change the setup with the panel closed |
| 104-opencode-first-use.md | Get started and verify the whole workflow before release |

## What goes where

**Settings → Team Plugins** manages repositories, local clones, sync, the update interval, personal presets
and the default. Keep access to updates, review and repository problems here. It works without a chat.

**The Team Plugins panel** manages the project whose chat it sits beside, and shows its folder. A tick, an
exclusion, a preset switch or a reset here belongs to that project.

**In this request**, no screen is built that the next ones replace (the user, 2026-12-30):

- The panel keeps its tree and its checkboxes, which now change this project only.
- The tree of Settings loses its checkboxes. It still shows every repository, plugin and item, with sync, marks,
  files, changes and **Accept**. Its editor of presets, the default included, is that of request 100: a box that ticks
  the default would be a second way to do the same, written for one day. Until then the default is empty,
  and the tests write the presets they need.
- What a project chose, one choice removed or all reset, and the switch to another preset exist in the server part,
  with their tests. Their controls come with 100 (preset) and 101 (list, remove, reset).

## What a project remembers

- Start with one personal preset. Apply this project's additions and exclusions, then its temporary
  additions (102). Keep executable review, supported versions and the project's own names in effect.
- A new project follows my default until I choose a preset explicitly. Start with an empty **Default**
  for a new user. A tick works without first creating a preset. I can make different choices for two
  worktrees.
- An item choice wins over its plugin. An opposite tick creates an explicit choice. Removing it restores
  inheritance. Additions and exclusions are listed even when redundant or unavailable. Reset one or all.
  A deliberate whole-plugin action replaces its child choices and includes future items when turned on.
  Ticking the last child never opts into future items. Preserve aliases and exclusions through renames.
- Store choices privately for OpenCode, in `setup.json` in its data folder. Leave project files, team repositories,
  local clones and Cursor's setup alone. This is selection only. Repository lists, branches and accepted versions
  remain shared.

**Which project it is** comes from `ctx.location.project.directory`, never from `ctx.location.directory`: the second
keeps the spelling it was asked with, and each spelling has its own instance. Every instance of a project
follows its choices. `projectKey` in lib/setup.js takes Cursor's URIs and follows no link, so OpenCode passes its own
key. Outside Git a subfolder is a project of its own: say so in the README.

**The target of a change** is checked by the server part. The panel sends the project it was showing with each
change, and an instance refuses one that is missing or isn't its own. Never infer it from the tab that is in front
when a dialog closes. Settings reaches the home folder: opening it, or anything done there, never creates a choice for
that folder.

## What is published

opencode/manager.js computes one selection from team-plugins.json, builds snapshots only for the selected
plugins, then publishes one list in resolved.json. A filter in the panel alone would leave unwanted tools
running, and couldn't load a plugin that only another project selects.

- Publish enough for the default and every saved project, including closed ones: one atomic file with the items that
  any of them uses, and for each the ones it has. The union tells what to prepare and protect. It is never a
  project's selection. Apply the right subset before name collisions, permission grants, server expansion and
  registration. Include local clones, read in place.
- A choice in A never restarts B's connected server. Today it would: a snapshot holds all the ticked plugins of a
  repository, so ticking docs gives review a new folder, and its servers that use ${CURSOR_PLUGIN_ROOT}
  restart. Give each plugin its own snapshot, which only a change of that plugin replaces. What decides whether an
  update restarts a server follows the same rule.
- Keep the last verified publication on failed reads. A retained repository version respects the exclusions and removals
  of each project. Preserve snapshot retention for running chats. Protect concurrent edits and stale
  builds. After a successful write, refresh the affected projects, including when an item only moves from one
  project to another with an unchanged union. A project whose items stay the same reloads nothing.
- A selection change must never approve code pending in another project. Preserve the existing review rules for
  explicit ticks, scripts, agents and MCP servers. An automatic update is checked against the connected servers of every
  project. **Accept** stays separate and says that it counts for every project that uses the item.
- The CLI reads a publication without Git, locks, sync, migration or watchers. A new directory gets the published
  default without a prior visit in Desktop. A standalone server reads lasting choices on startup.
  Keep the existing reload behaviour for clients of Desktop's server.
- A damaged `setup.json` is treated like an invalid team-plugins.json: nothing is published or synced, what runs
  stays, and Settings and the panel say which file it is, that correcting it is enough, and that deleting it loses every
  choice. It is never taken for an empty one. Messages quote nothing of either file.

## No upgrade

**Nothing in the plugin handles 0.1.0 or 0.1.1** (the user, 2026-12-30). They were only used for tests, on one Mac. No
import, no check of the server's version, no new file names, no advice in the README. `enabled` and `excluded` in
team-plugins.json are no longer settings: they are kept as any unknown key, and never read. On that Mac, the
background server is restarted by hand once (`opencode service restart`). Cursor keeps its agreed 1.x import.

This replaces the earlier decision to start fresh with new file names and a version check.

## Checked before the plan

OpenCode Desktop and its command line 2.7.0, macOS, 2026-12-30, a throwaway plugin in the sandbox of
scripts/opencode-live-test.js.

| Opened as | `location.directory` | `location.project.directory` |
| --- | --- | --- |
| Settings | the home folder | the home folder |
| A folder outside Git, a link to it, another case, a final `/` | as asked, without the `/` | the real folder, in its own case |
| A subfolder outside Git | the subfolder | the subfolder: another project |
| A repository, a link to it, another case, a subfolder of either | as asked | the root, in its own case |
| A worktree, also in another case | as asked | the worktree. `project.id` is that of the repository, so it can't be the key |
| A repository without a commit | as asked | its root |

- With 16 instances that each ran two servers, a reload that changed one server started that one again and left the 31
  others alone.
- `ctx.location` can't be sent in an RPC answer as it is (`Server failed to encode its response`): send texts.
- `opencode service restart` works with Desktop open. The address stays the same, and Desktop sets the plugin up again.
- Each instance has its own copy of `index.js`, while the modules it requires are shared: what is for the whole process
  stays on `globalThis`, as today.

## Checks

1. Select different subsets of one plugin in A and B. Switch an item from A to B with the same union.
   Verify host transforms and a fake model, a project collision, a local replacement and two worktrees.
   Open A through a link, in another case and from a git subfolder: same choices, one stored project.
   Tick another plugin of the same repository in A and check that B's connected server keeps its process.
2. Keep B closed during a preset edit. Open it from a standalone CLI. Simulate a busy clone, bad config, a damaged
   setup, an interrupted publication and concurrent edits. No project inherits another's items or approvals.
   A third folder that nobody opened before gets the default from the command line.
3. Pause a changed server in B. Tick its plugin in A and sync from Settings. Check both registrations,
   the approval record and the prompt before an automatic update would interrupt a connected server.
4. A change sent with another project's key, or none, is refused and writes nothing. Settings writes no project.

Follow 02-shared-code.md throughout. Reuse lib/setup.js, lib/configured.js, lib/selection.js and lib/pausing.js.
Move common decisions still in extension.js into lib/ for both hosts. Keep publication and registration
host-specific. Each request carries its Node tests, relevant isolated OpenCode scenarios and documentation.

**Reviewer**: agy (the user, 2026-12-30).
