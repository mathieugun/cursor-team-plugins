# 101. My setup and Catalog beside an OpenCode chat

**Status.** Draft, after 100-opencode-personal-presets.md. Apply the layout of 94-my-setup-and-catalog.md
to the project panel. Settings keeps control of repositories, personal presets and defaults.

## An ordinary day

```text
Team Plugins                 acme-api   ⚙
▼ My setup
    Backend                            ▾
  ▾ Needs attention                    2
      reviewer   previous version in use
      tickets              not connected
  ▸ Project customizations         +3 −2
    + Add temporarily…
  ▸ Active items                      18

▼ Catalog                              ↻
  ▸ acme                            8/74
  ▸ engineering                    10/85
    Manage repositories…
```

Show the full directory on inspection. Keep the preset, problems and active total easy to find in a
narrow panel. Omit empty problem and customization groups. Temporary actions arrive in request 102
and estimates in 103. Preserve keyboard access, focus and folding across refreshes. Changing tabs
must never briefly show another project's choices as this one's. In a window narrower than 768 points OpenCode
2.7.0 offers only panels with a `mobile` view, which ours lacks: add one.

## What runs here

- **Active items** starts collapsed. Group skills, rules, commands, agents and MCP servers by kind.
  Sort by name, distinguish the repository and plugin, and explain whether each came from the
  preset, this project or a temporary addition. Offer read-only preview and **Reveal in Catalog**.
- Count each loaded item once. Use what this project handed to OpenCode, including rules ready for
  the next message and accepted versions still running. A refused, shadowed, unsupported or paused
  item with no loaded version contributes zero. Mark a previously accepted agent or a held script.
  If something unticked is still loaded, say so until it stops. Show loading while delivery is unknown.
- A registered MCP server can still be disconnected. Keep connection status and **Try again** from
  86-opencode-server-status.md distinct from registration and **Accept**. State the scope of a retry.
- **Needs attention** links to the relevant row or explanation. Include pending reviews, failed
  publication or reload, unresolved selected collisions, connection problems and settings errors.
  Avoid repeating a repository failure for every child. Leave routine offline and update information
  on the repository. Keep problems reachable with zero active items.

## Changing the selection

- **Project customizations** counts explicit additions and exclusions. Explain a redundant choice
  such as “Already off in Frontend”. Remove one or reset all. Preserve unavailable choices.
- Tick in Catalog and the item appears when loaded. Untick in Active items to change this project.
  Offer one **Undo** for that removal, returning to the exact earlier choice without accepting code.
  Restore focus to the item. Handle a recorded rename as in 98-setup-review.md. Invalidate Undo on a
  subsequent selection change or project switch. Keep a way to stop a previously accepted version
  whose replacement is unusable, as in 84-opencode-loaded-items.md.
- **Catalog** keeps the repository → plugin → item tree. Start repositories collapsed. Show source,
  active/available counts and which entries can't load. Use one definition of available across
  parent rows, explain it and keep unsupported entries inspectable. Active numerators reconcile
  with the inventory. Checkboxes represent lasting choices. Preserve whole, partial and future ticks.
- Keep update marks, automatic reveal once per new problem or update, **Show changes**, **Accept**,
  **Mark all seen**, sync and read-only files. Reviewing code is a shared action. Say so before
  acceptance. Link to Settings for repository changes. Settings must never label its own home
  directory's registrations as the active chat's.

## Checks

1. Two projects select the same items. Only A has a local command of the same name. Compare the
   panels, actual host registrations and totals. Try two identically named team items and reveal each.
2. Exercise an update with a held agent, held script and stopped MCP server, a refused registration
   and a registered server that fails to connect. Check actions and counts before and after recovery.
3. Untick, refresh, undo, switch projects during a delayed response and repeat with the keyboard in a
   narrow panel and in a window under 768 points. Check folded groups stay folded, updates find their
   rows, and Settings still works with all sessions closed.

Use the existing selected, published and loaded evidence in opencode/manager.js and opencode/index.js.
Share grouping, customization and Undo rules in lib/ where applicable. Send computed state through RPC.
Keep rendering, focus and fold state in the GUI.
