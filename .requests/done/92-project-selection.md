# 92. A private setup for each project

**Target.** Cursor v2.0.0, agreed 2026-12-28. Start here for the whole change.

## Why

I work in several projects and keep changing the same ticks when I switch windows. A tick today changes my
global selection and can also edit a file my teammates commit. I want to open a project and find my tools
ready, even when a colleague has different preferences.

## The v2.0.0 requests, in order

| Request | What I can do |
| --- | --- |
| 92-project-selection.md | Tick things privately in this project and keep those choices across preset switches |
| 93-personal-presets.md | Reuse a setup across projects and make my own copy of a team's preset |
| 94-my-setup-and-catalog.md | See what's active at a glance and browse all repositories separately |
| 95-temporary-additions.md | Add debugging tools for a while and remove them together |
| 96-setup-status-bar.md | See temporary additions and change the setup without leaving the editor |
| 97-setup-walkthrough.md | Get started in an empty window and check the whole workflow before release |

Ship these together as Cursor v2.0.0. The version bump belongs to the release. Search and filtering across the
Catalog get their own brainstorm in ideas.md. The OpenCode UI and its release version are separate.

## One rule

Start with one personal preset. Apply my project's additions and exclusions. Then add what I need temporarily
in this window. The existing checks on what can safely run still apply.

- A new user starts with an empty **Default** preset. A project follows my default until I choose another
  preset for it. I can use checkboxes without ever creating or editing a preset.
- The project remembers my choice of preset and my customizations privately. An ordinary tick or untick
  changes only my setup for this project. It never writes to the project, a team repository or another preset.
  Keep the existing review action on paused code distinct from changing a selection.
- **Project customizations** lists my explicit additions and exclusions, with counts and a way to remove each
  one. **Reset project customizations** clears them together. Removing a customization returns to whatever
  the current preset says. An opposite tick and a reset are different actions.
- Keep each customization when I switch presets or edit a preset, even when it makes no difference today.
  Show it once, with an explanation such as "Already off in Frontend" in the tooltip. Count it among
  customizations. Only count actual active items toward context cost.
- Keep whole-plugin and individual choices. A specific item choice wins over its plugin. Let me change a
  whole plugin deliberately, with a clear result for a partially selected plugin.

## Retire the shared project selection

Drop the project recommendations idea in ideas.md and the shared selection from 38-project-overrides.md.
Retire `teamPlugins.projectEnabled`, `teamPlugins.projectDisabled`, their commands, badges and the prompts
to add repositories on a project's recommendation. The maintainer confirmed that this feature has no
production users and needs no migration. Leave existing files alone.

Keep the separate **Switch branch…** and **Use global branch** behaviour. Today a project branch pin uses
`teamPlugins.projectRepositories` too. A selection change must never clear a pin or change a repository.
Check the other ways a tick happens, including creating, sharing, moving and renaming items, applying a
preset and opening a sample. None should silently change every project.

## Upgrade to v2.0.0 (agreed)

On the first upgrade, automatically create the personal **Default** preset from `teamPlugins.enabled`
and `teamPlugins.excluded`. Support the current settings format used by recent 1.x releases, including
1.1.0 (December 15) and 1.2.0 (December 27). Preserve whole-plugin selections, individually selected
items and exclusions so users can keep working without ticking anything again.

All projects initially follow **Default**. Keep repository configurations and project branch pins.
Ignore the retired project enable and disable settings. Leave the old settings untouched.

Import once, even if several windows open together. Reopening Cursor must never restore old ticks over
later choices, including an intentionally emptied preset. New users start with an empty **Default**.

## Before the plan

- Define the project boundary for a multi-root workspace, a window with no folder and Remote-SSH. Verify how
  private choices survive reopening, and how two windows learn of a change to the same personal preset.
- Check the assumptions in docs/code-shape.md and 80-one-copy-system.md. Today all windows share user ticks
  and a plugin copy can be shared. Two projects with different presets and no customizations must be able to
  run different subsets of the same plugin simultaneously. Preserve unsent edits, conflicts and review of
  executable updates across switches, including the temporary additions in 95-temporary-additions.md.
- Keep selection decisions in lib/ under 02-shared-code.md. Exercise OpenCode's current selection as well.
  89-agents-window-opt-in.md assumes a global selection. Revisit that assumption if the opt-in goes ahead.

## Checks

1. Backend includes SQL analysis. Frontend omits it. Untick it in project A, switch A to Frontend, close and
   reopen, then switch back. The minus stays visible throughout and SQL stays off. Reset just that minus and
   SQL comes back. Repeat with a plus that becomes redundant.
2. Project B also uses Backend. Its SQL stays on throughout. Edit Backend and both projects pick up the edit
   subject to their own choices. Verify the files Cursor receives in both windows and the unchanged project files.
3. Open an old workspace with both shared selection settings and a branch pin. Only the pin still takes effect.
   Switching setups leaves the pin intact. No prompt offers to follow a recommended repository.
4. Upgrade with one whole plugin, an exclusion in it and one skill from another plugin. Open two projects
   together. Both follow the same Default and match the old global selection. Empty Default, restart and
   open a third project. Default stays empty and the original settings remain intact.
