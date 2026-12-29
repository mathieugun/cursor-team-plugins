# 99. A private setup for each OpenCode project

**Status.** Draft. We agreed on the roles of Settings and the panel, and on a fresh start on upgrade.
The six requests below describe one OpenCode workflow with its own release number. See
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
Show a way to open the panel for the current session. When there is none, explain how to start.

**The Team Plugins panel** manages the project whose chat it sits beside. Show the directory. A tick,
an exclusion, a preset switch or a reset here belongs to that project. Give a direct way to reach Settings.
Never infer the target of an edit from whichever tab happens to be in front when a dialog closes.
Keep the existing panel checkboxes usable throughout the work. The later requests add the preset
picker and the new layout. Exercise switching with prepared personal presets in this request.

## What a project remembers

- Start with one personal preset. Apply this project's additions and exclusions, then its temporary
  additions (102). Keep executable review, supported versions and the project's own names in effect.
- A new project follows my default until I choose a preset explicitly. Start with an empty **Default**
  for a new user. A tick works without first creating a preset. I can make different choices for two
  worktrees. Use the directory OpenCode supplies to the server. Two chats in that directory share choices.
  Document and test path spelling, case and links. Keep two genuinely different projects separate.
- An item choice wins over its plugin. An opposite tick creates an explicit choice. Removing it restores
  inheritance. Show additions and exclusions even when redundant or unavailable. Reset one or all.
  A deliberate whole-plugin action replaces its child choices and includes future items when turned on.
  Ticking the last child never opts into future items. Preserve aliases and exclusions through renames.
- Store choices privately for OpenCode. Leave project files, team repositories, local clones and Cursor's
  setup alone. This is selection only. Repository lists, branches and accepted versions remain shared.

## What the investigation changes

In the 2.7.0 probe recorded in docs/code-shape.md, Settings reached the home directory and the panel
had the session directory. opencode/gui/init.js already routes getState by directory, but toggleItem
has no directory option today. Route project actions to their own instance and verify the target there.
Refuse a missing or stale target. Opening Settings must never create a project choice for the home folder.

opencode/manager.js currently computes one selection from team-plugins.json. It builds snapshots only
for selected plugins, then publishes one item list and local clone choices in resolved.json.
opencode/resolved.js applies project collisions after reading that list. A panel-only filter would leave
unwanted tools running and couldn't load a plugin selected exclusively by another project.

- Publish enough for the default and every saved project, including closed ones. Prefer one atomic
  publication with a default and project choices sharing immutable snapshot content where possible.
  A union can tell the publisher what to prepare and protect. It is never a project's selection.
  Apply the right subset before name collisions, permission grants, server expansion and registration.
  Include local clones, read in place. Don't let A's choice alone restart B's connected server.
- Keep the last verified project-aware publication on failed reads. A retained repository version must respect
  exclusions and removals in each project. Preserve snapshot retention for running chats. Protect
  concurrent edits and stale builds. After a successful write, refresh affected projects, including
  changes that only move items between projects with an unchanged union.
- A selection change must never approve code pending in another project. Preserve the existing review
  rules for explicit ticks, scripts, agents and MCP servers. Check automatic updates against connected
  servers across projects. Keep explicit **Accept** separate and say when it affects other projects.
- The CLI reads a publication without Git, locks, sync, migration or watchers. A new directory gets
  the published default without a prior visit in Desktop. A standalone server reads lasting choices
  on startup. Keep the existing reload behaviour for clients of Desktop's server.

## Upgrade decision

**Start fresh without importing selections.** The user confirmed this for OpenCode 0.1.0 and 0.1.1,
both tagged December 27. The new plugin starts with an empty Default and no project choices. Users
choose their tools again. This decision applies only to OpenCode. Cursor keeps its agreed 1.x import.

- Leave the old enabled and excluded lists alone. Never read them as choices, even after a manual
  edit, a sync, concurrent starts, a failed read or a restart. No import command or migration prompt.
  Keep repository settings, unknown keys, linked configurations, approvals, clones and pending work.
- A new server starting before Desktop's first publication must load no team items from an old
  resolved.json, including local clone entries. Distinguish the old publication format from a damaged
  new one. Preserve existing snapshot files needed by running clients. Explain the server restart
  required to leave an older plugin already running in memory.
- Once a user makes new choices, keep them across restarts. A deliberately emptied Default stays empty.
  Invalid settings or damaged setup must never become an empty exclusion list. Explain repair and retry
  without revealing secrets.

## Checks

1. Seed each old release with a whole plugin, an exclusion, an individual skill, a local clone and
   a published server. Start the new CLI before Desktop, then A and B together. Verify no team item
   loads. Choose one skill, restart and open C. Check that only new choices apply. Repeat with a
   fresh profile and confirm the old settings and repository files remain intact.
2. Select different subsets of one plugin in A and B. Switch an item from A to B with the same union.
   Verify host transforms and a fake model, a project collision, a local replacement and two worktrees.
3. Keep B closed during a preset edit. Open it from a standalone CLI. Simulate a busy clone, bad config,
   an interrupted publication and concurrent edits. No project inherits another's items or approvals.
4. Pause a changed server in B. Tick its plugin in A and sync from Settings. Check both registrations,
   the approval record and the prompt before an automatic update would interrupt a connected server.

Follow 02-shared-code.md throughout. Reuse lib/setup.js, lib/configured.js, lib/selection.js and lib/pausing.js.
Move common decisions still in extension.js into lib/ for both hosts. Keep publication and registration
host-specific. Each request carries its Node tests, relevant isolated OpenCode scenarios and documentation.
