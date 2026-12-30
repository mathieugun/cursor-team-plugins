# 101. My setup and Catalog beside an OpenCode chat

**Status.** Done on 2026-12-30, results in the plan. Checked with OpenCode 2.7.0 and agreed with the user on the same day. After 100-opencode-personal-presets.md. Apply the layout of 94-my-setup-and-catalog.md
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
2.7.0 offers only panels with a `mobile` view, which ours lacks: add one, in its **More…** menu.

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
  subsequent selection change. Keep a way to stop a previously accepted version
  whose replacement is unusable, as in 84-opencode-loaded-items.md.
- **Catalog** keeps the repository → plugin → item tree. Start repositories collapsed. Show source,
  active/available counts and which entries can't load. Use one definition of available across
  parent rows, explain it and keep unsupported entries inspectable. Active numerators reconcile
  with the inventory. Checkboxes represent lasting choices. Preserve whole, partial and future ticks.
- Keep update marks, automatic reveal once per new problem or update, **Show changes**, **Accept**,
  **Mark all seen**, sync and read-only files. Reviewing code is a shared action. Say so before
  acceptance. Link to Settings for repository changes. Settings must never label its own home
  directory's registrations as the active chat's.

## Rules added after the checks

**The panel**
- The folder of the project stays at the top, with a button that opens Settings. **Sync now** is the button of the Catalog heading. Adding and
  removing repositories leaves the panel: **Manage repositories…** opens Settings. The banner of new and updated items, with **Mark all seen**, stands under Catalog.
- **Add temporarily…** and the token estimate are left out until 102 and 103.
- Both headings fold. Settings and the panel share their folds, as today, so repositories start folded in both. Settings keeps the sync state and time on its
  rows and shows no count of active items.

**Active items**
- The list is made of what this project gave to OpenCode, not of the catalog with a filter: an item that its repository no longer has can still run. Such an
  item is listed and counted, without a box, and says that it stops when its repository can be published again.
- An unticked item that still runs is listed, unticked, as `still loaded`. A hidden skill counts, as OpenCode has it.
- The count says `loading…` until OpenCode has taken every kind once, never 0.
- A click opens the file. **Reveal in Catalog** unfolds the parents, scrolls to the row and gives it the focus.
- `8/74` on a repository and on each plugin: loaded items, out of those that OpenCode can load or still runs. The tooltip says so, and how many others there are.

**Needs attention**
- One row per cause, in this order: what waits for a review, repositories with an error, names already taken, items that OpenCode refused or that could not be loaded, servers that
  failed or need a sign-in. Several items that one failed reload left out make one row. An item of a repository with an error gets no row of its own for it.
- A click goes to the row in Catalog, which has **Show changes** and **Accept**. Nothing is accepted here. **Try again** is also on the row of a server, and says that it
  starts the server again in every open project where it isn't connected.
- A name already taken counts until the team's item is unticked in that project (the user, 2026-12-30).
- No problem: a server that is starting or that was turned off in OpenCode, being offline, a waiting update, a variable that isn't set (its server's row says it).

**Undo**
- The server part keeps it in memory, one per project. It goes with the next change of the project's choices or preset, and when its item is gone or replaced.
- It stays when another chat is opened (the user, 2026-12-30). It stands in its own project's list and names its item, so it can't undo a choice of another project.
- Undo accepts nothing: code that changed since the untick comes back paused.

**A narrow window** offers the panel in OpenCode's **More…** menu, not as a tab of every chat (the user, 2026-12-30).

**Shared with Cursor**, moved or used from `lib/`: the groups, their order and the way equal names are told apart, the list of customizations, and what Undo records, checks and restores.

**Reviewer**: agy (the user, 2026-12-30).

## Checked before the plan

OpenCode Desktop 2.7.0, macOS, 2026-12-30, a throwaway copy of the plugin in the sandbox of scripts/opencode-live-test.js, and Node 24.

| Assumption | Result |
| --- | --- |
| A narrow window needs a `mobile` view | Yes. At 800 points the side panel shows, at 767 it is gone. With `mobile`, a tab (`kind: 'tab'`) or an entry of **More…** (`'menu'`) shows it, drawn right at 420 |
| Moving the focus shows the row | No. `Layout.Focus` on a row out of sight gives it the focus and leaves the list where it is |
| A list can scroll to a row | Yes, with `ui.virtualList` and `scrollToIndex`, also inside the panel's own scroll (`scrollY: false`) and a second time to the same row. `Layout.Focus` works 80 ms later |
| The keyboard still works in that list | Yes. 25 presses of Down went to rows that weren't drawn before, and the list followed |
| An untick loses the focus | No. When the row that has the focus leaves, OpenCode gives it to the next row, also when its box had it. Tab then goes to that row's box |
| Another project's choices can flash after a change of chat | No. The first drawing already has the new folder, whose own state is empty until its answer comes |
| The panel lists what runs | No. With a repository that keeps its previous version, a skill deleted by its team ran and had no row (3 items ran, 2 shown) |
| The first answer can come before OpenCode took the items | Not seen: all four kinds were taken within 50 ms of the start, the first question came after 400 ms. Nothing promises it |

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
