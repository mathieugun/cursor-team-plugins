# Picking plugins

The **Team Plugins** view has two main sections: **My setup** (what runs in this project) and **Catalog** (everything
you can pick from the repositories you follow).

## My setup

- **First use**: choose **Choose a preset…** to start from a personal or team preset, **Browse catalog…** to pick
  individual items right away, or **Add temporarily…** to load tools just for this window.
- **Preset row**: click your preset name to switch or manage presets, or click **Save current setup as…** to save this
  project's setup as a reusable personal preset.
- **Needs attention**: appears when something needs you, such as paused code, conflicts, or repository errors.
- **Project customizations**: lists your private additions and exclusions over the current preset. Remove a row to
  follow the preset again, or use **Reset project customizations** to clear them all.
- **Temporary** / **Add temporarily…**: adds a preset, plugin or item to this window only, for work like debugging.
  Clear entries when you are done.
- **Active items**: lists what Cursor receives in this project, by kind. Untick a row to remove it (with **Undo** for
  the last untick), or use **Reveal in Catalog** to jump to it.

## Catalog

- **Tick a plugin** to enable all of its items, including future additions.
- **Expand a plugin** to pick single items. A partially enabled plugin stays unticked and shows a pie chart icon.
  Use **Turn on whole plugin** (or **Turn off whole plugin**) on the plugin menu to replace individual item choices.

## Context cost

Estimated per-chat token cost appears on **Active items**, on enabled plugins, and in the status bar. Click the status
bar entry to add or remove temporary tools, switch preset, or open the view.

## What stays private vs what affects other projects

- **Private to this project**: ticking or unticking items, **Project customizations**, and switching presets here.
- **Private to this window**: **Temporary** additions (cleared when the window closes or reloads).
- **Affects other projects**: **Edit…** on a personal preset, **Save customizations to preset…**, **Make default**, and
  ticking paused code (hooks, MCP servers or scripts changed by an update).

When a teammate improves a plugin, the update reaches you by itself: start a new chat to use it.
