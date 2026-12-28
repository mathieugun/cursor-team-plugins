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
  ▸ Active items     24 · ~1,240 tokens/chat

▼ CATALOG                               ↻
  ▸ acme                             8/124
  ▸ engineering-tools                 6/85
  ▸ platform                          7/47
  ▸ personal                          3/12
  ＋ Add repository…

▶ OUTSIDE TEAM PLUGINS
```

The sketches describe the information and actions. Check the actual spacing, icons, keyboard access and
row actions in Cursor. Keep the compact layout in a narrow sidebar.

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
  ▾ Active items     24 · ~1,240 tokens/chat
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

## Checks

1. With two repositories supplying similarly named skills, preview and reveal each one. Toggle one,
   undo, refresh, then switch presets. Compare counts, costs, rows and the actual registrations.
2. With the inventory folded, receive an update that pauses code and follow its notification. Review the
   change and check the resulting inventory. Repeat with a copy conflict.
3. Check an empty setup, a partially ticked plugin, a long preset name, keyboard-only navigation and a
   narrow sidebar. Check the blank-view recovery covered by 96-setup-status-bar.md.
