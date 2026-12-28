# 94. My setup and Catalog

**Target.** Cursor v2.0.0, after 93-personal-presets.md. Includes the places for 95-temporary-additions.md.

## Why

With 20 items active across 2,000 available, finding what runs should take the same effort as with a
catalog of 20. I want to change my setup quickly and leave most of the sidebar free for browsing.

## The sidebar on an ordinary day

```text
TEAM PLUGINS

▼ MY SETUP
  ◉ Backend                             ▾
  ▸ Project customizations          +3 −2
  ＋ Add temporarily…
  ▾ Needs attention                    2
      lint            paused: changed by update
      SKILL.md        conflict · review
  ▸ Active items     24 · ~1.2k tokens per chat

▼ CATALOG                               ↻
  ▸ acme                             8/124
  ▸ engineering-tools                 6/85
  ▸ platform                          7/47
  ▸ personal                          3/12
  ＋ Add repository…

▶ OUTSIDE TEAM PLUGINS
```

The sketches describe the information and actions. Check the actual spacing, icons, keyboard access and
row actions in Cursor. Keep the compact layout in a narrow sidebar. **Add temporarily…** comes with
95-temporary-additions.md, not here. **Needs attention** is there only when it has something to say.

- **My setup** comes first. Click the preset name to switch or manage presets. Review and remove individual
  customizations under the counts, including the ones with no effect on today's preset. Keep reset easy to find.
- **Active items** starts collapsed. Its summary shows unique active items and estimated context per chat.
  Remember the user's expansion choices across refreshes. Keep the existing breakdown of context cost.
- **Catalog** keeps the repository → plugin → item tree, with active/available counts. Include drafts,
  add repository, team presets, sync, authoring, review and contribution actions. Keep **Outside team
  plugins** separate from the managed selection. Catalog search and filtering stay in ideas.md.
- Keep local changes, conflicts, failed syncs and paused code discoverable even with the inventory collapsed.
  Preserve navigation from notifications, diffs, update marks and the commands that reveal a row. A refresh
  should leave the user's place intact.

## Inspecting the selection

```text
  ▾ Active items     24 · ~1.2k tokens per chat
    ▾ Skills                             12
      ☑ Analyze database               acme
      ☑ Code review                    acme
      ☑ Generate tests              tooling
    ▸ Rules                               5
    ▸ Commands                            3
    ▸ Agents                              2
    ▸ MCP servers                         1
    ▸ Hooks                               1
```

Group by kind. Show the source as secondary text, with the plugin, repository and reason for activation
available on inspection. Distinguish same-named items from different sources. Click to preview the file.
**Reveal in Catalog** finds the same item, including when its parents are collapsed.

Both views use one selection. Tick in Catalog and the item appears here. Untick here and it disappears
from the inventory and becomes unticked in Catalog. Offer **Undo** for a disappearing row, restoring the
previous project choice. Temporary rows follow 95-temporary-additions.md.

Distinguish a requested item from one Cursor actually received. A paused server is absent from the active
total. A script held at its previously accepted version must still be identifiable. Keep errors visible
when a copy or registration fails.

## Decisions (agreed 2026-12-28)

"Expand" and "collapse" are about a row (▸ and ▾). Nothing here opens a file unless it says so.

**Sections.** My setup, Catalog and Outside team plugins are three sections of the same sidebar container. Catalog
keeps the id of today's view (`teamPlugins.plugins`), so its place and size carry over. My setup starts at the
smallest height Cursor allows (about five rows) and Catalog gets the rest.
- While Catalog has nothing to show (no repository and no draft), My setup is hidden, and Catalog is empty, without
  **Add repository…**, so that today's welcome text shows. First use is 97-setup-walkthrough.md. With drafts only,
  both sections show.
- A personal setup that can't be read is said at the top of My setup, which then shows in every case.

**What counts as active.** An item that is selected, not paused, and in what Cursor received: its plugin is
registered, and the item is in the copy registered now (for a plugin read in place, any item of it). The list, the
counts, the context cost of Active items and the cost in the status bar use this one calculation.
- Each item counts once. The counts of the repositories in Catalog add up to the total of Active items.
- An item ticked while its copy can't be updated, or while a sync holds the queue, appears once Cursor has it. An
  item unticked meanwhile leaves the list at once. When the copy could not be updated, Needs attention says so.
- A plugin whose registration failed has no active item. It stays ticked in Catalog, and Needs attention says that
  it is not loaded.
- A paused script doesn't stop the item it belongs to. The item is counted, and its row says `1 script paused`. The
  tooltip says whether the script keeps its previous version (changed) or is left out (added). A script that belongs
  to the plugin and not to an item is only listed in Needs attention.
- Before the first apply of a window ends, Active items says `loading…`, never 0.
- Estimates keep today's rounding (`~1.2k`) and breakdown, which moves to the tooltip of Active items. The Catalog
  title no longer shows the cost.

**Active items.** Groups in the order Skills, Rules, Commands, Agents, MCP servers, Hooks, without the empty ones.
All start collapsed. Items are sorted by name. Plugins are not listed, so a plugin without any item is neither
listed nor counted here. It is visible in Catalog, and in Needs attention when it isn't loaded.
- The secondary text is the repository, then the plugin too when two rows of a group would otherwise look the same.
  A row of Hooks has the name of its plugin, as every hook group is called "Hooks". The tooltip has the plugin, the
  repository, the cost of the item and why it is on: added in this project, or by the preset.
- A click opens the file. **Reveal in Catalog** is an icon on the row and in its menu. Other actions stay in
  Catalog.

**Undo.** Unticking a row of Active items removes it and puts one row at the top of Active items, `Undo: Code review
removed`. A click restores what the project said about that item before (added, excluded or nothing), and nothing
else.
- There is one undo, for the last untick in this window. It goes away with the next change of the selection, of the
  preset or of the project. Unticking in Catalog offers none, as the row stays there to be ticked.
- After an untick the next item of the group is selected, else the previous one, else the Undo row. After an undo it
  is the restored item. Active items stays expanded while it only has the Undo row.

**Project customizations.** Expanded at the start and hidden without any customization, as today. Its secondary text
becomes `+3 −2`, and the tooltip says it in words. The first sketch shows it collapsed, as the user can leave it.

**Needs attention.** One row per problem, expanded when it appears, in this order: paused items and scripts,
conflicts, repositories with an error (a failed sync, a conflict with the remote, a link, a duplicate), plugins that
are not loaded, not up to date or could not be unloaded, local changes that can't be read.
- A click on a paused row or a conflict goes to its row in Catalog, which has the diff and the actions. A click on
  any other row opens the log. The tooltip gives the reason.
- One cause gives one row: when Cursor can't load plugins at all, or when a link blocks a repository, its plugins
  get no rows of their own.
- Nothing is accepted here: a paused row is ticked in Catalog, next to its diff.
- Being offline, an available update and local changes are not problems. They stay on the repository's row.

**Catalog.** Repositories start collapsed, whatever their number. One expands by itself, and the list scrolls there,
when an update marks or pauses something in it, as today, and when its first local change or conflict appears. It
does that once: a repository that the user collapses stays so until something else is marked or paused, or until its
local changes or conflicts are gone and come back.
- The row of a loaded repository starts with its counts (`8/124`). One that is not loaded (a duplicate, one replaced
  by a local clone, one not cloned yet) has none.
- Then it says only what is worth knowing: the branch when it isn't the default or when this project pins it, a
  state other than "up to date", `2 local changes`, the new, updated and removed items, and the problems of the
  repository itself.
- The header keeps **Sync now**, and **Commit and push** when there are changes. The other actions move to the `…`
  menu, and **Add repository…** becomes the last row.
- Notifications and commands that reveal a row go to Catalog, as today.

**Unchanged.** The rules for pausing, selecting and customizing, the ids of rows and commands, the text and click of
the status bar (96-setup-status-bar.md) and the OpenCode plugin.

**Changed after the user saw the result (2026-12-29).**
- Needs attention comes right after the preset, above Project customizations: three customizations were enough to push
  it out of the visible rows. The first sketch shows the older order.
- A plugin row counts like its repository row: a paused item is not in `6/7`. Its box stays ticked, as a tick on it
  would accept the paused code.

## Measured before the plan (2026-12-28, macOS)

A probe extension with three sections, in isolated copies. Behaviour in Cursor 3.36.16, the look in VS Code 1.151.1,
because the sign-in screen covers the sidebar of a signed-out Cursor.

- Both programs refuse less than 120 px for an open section. `initialSize` weights of 1, 8 and 1 give My setup that
  height, also over the stored layout of the two sections of 1.2.0. With 2, 6 and 2 it got 37% of the height: a
  closed section's share goes to the others. A section without `initialSize` counts as 20.
- `reveal` selects a row in another section, also below collapsed rows, in a closed section and with the sidebar on
  another view. It is the only way to expand a row already drawn, and it always scrolls to it when it is out of
  sight (read in Cursor's code).
- A refresh keeps the open rows open. A selected row that leaves the tree leaves nothing selected.
- At about 285 px a row shows its name and source. At about 160 px the secondary text is cut off, so counts come
  first in it, and the tooltips repeat it. A long preset name hides its secondary text.
- Not measured: the look in Cursor itself, keys pressed in the lists, a window reload.

## Checks

1. With two repositories supplying similarly named skills, preview and reveal each one. Toggle one,
   undo, refresh, then switch presets. Compare counts, costs, rows and the actual registrations.
2. With the inventory folded, receive an update that pauses code and follow its notification. Review the
   change and check the resulting inventory. Repeat with a copy conflict.
3. Check an empty setup, a partially ticked plugin, a long preset name, keyboard-only navigation and a
   narrow sidebar. Check the blank-view recovery covered by 96-setup-status-bar.md.
