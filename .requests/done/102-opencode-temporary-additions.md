# 102. Add tools temporarily to an OpenCode project

**Status.** Done on 2026-12-30, with results in 102-opencode-temporary-additions.plan.md. Agreed after 101-opencode-my-setup.md. Use the overlap and removal rules of
95-temporary-additions.md. The lifetime differs from Cursor's. "Decided before the plan" below wins over the rest.

## What “temporary” means

I am tracing an incident in acme-api. I want the debugging tools available in its chats while I work,
then one action that takes them out. My everyday setup and acme-web must stay as they were.

In the OpenCode 2.7.0 probe, two chats in one directory shared a skill registration. Another directory
didn't get it. The composer knows the session, but skill, command, agent and server registration happens
for the project. A CLI chat still received the skill after the Desktop process ended. See docs/code-shape.md.

**Rule.** Add to this project on this running server. All its chats, windows and CLI clients
on that server share the addition. It ends on removal or when the server restarts, and survives a location
reload. A separate server gets only lasting choices. Closing a panel, chat, window or Desktop doesn't end it.

Probed in 2.7.0: a changed settings file or project skill keeps the instance. Killing the server ends it, and
Desktop starts another. `POST /api/location/reload` for one project replaces the instances of every project
on that server. OpenCode ends an instance by calling the function that setup returned (190e054 returns one).

Show the scope before adding, especially for code, and beside the list.

> Every chat in acme-api on this OpenCode server, command line included. Stays after you quit Desktop,
> until you clear it or the server restarts.

Keep the reminder accessible with the panel closed (103-opencode-current-setup.md). Never tell users
that removing a skill erases context already sent to a chat.

## Add, inspect, keep, clear

- Keep **Add temporarily…** visible even with no entries. Search personal presets, team presets,
  plugins and individual items. Offer the action in Catalog and the preset picker too. Show source,
  additional usable items, skipped choices with reasons and the cost difference once available.
- Capture the available, supported members the user saw, with their supplying repository. Follow
  safe recorded renames. Never pick up later additions to a plugin or preset, another repository
  reusing a name, or a previously unsupported item just because it becomes usable.
- Apply the additions after project customizations. They can temporarily restore an excluded item.
  Keep one expandable entry per choice, with a way to remove just that entry and **Clear all**.
  Identify equal names by source. Explain overlap and show the saving from removing an entry now.
- Mark contributions in My setup and Catalog. A temporary-only item has a clock and **Keep in this
  project**. A lasting tick with a temporary supplier explains why unticking leaves a clock. Offer
  removal of a supplier, asking which one when several apply. Keeping an item writes one lasting choice.
- Recompute after every change, including preset edits, switches, updates and project ticks during
  debugging. Removing a supplier reveals the current choices and any remaining suppliers. Count the
  resulting items once.

## Isolation and review

Keep additions in the memory of the running server. Never save them as choices, approvals, or instructions
for a later process to activate. A temporary-only plugin may have no published snapshot yet. Obtain its
verified contents through Desktop, keeping the standalone publication usable and free of temporary
activation. Keep required files available while in use. A failed refresh or late transform must never
bring a cleared addition back. The CLI still performs no Git operations.

Use the same preview, trust warnings, confirmation and stale-choice checks as lasting presets when an
addition would turn on code. Adding,
keeping or clearing never accepts pending code. Include live additions when guarding shared approvals
and automatic updates. Keep held versions and stop paused servers. If an unload fails, say what remains
loaded and how to retry. Keep concurrent changes from other projects intact.

## Checks

1. Start with A active and B excluded. Add Debugging (A, B, C) and Performance (C, D). See A–D once.
   Remove Debugging and get A, C, D. Keep D and clear all to get A, D. Confirm B's exclusion survives.
   Repeat with a preset switch, overlapping costs, a renamed skill and a project collision.
2. With two chats in one directory, a chat in another, a shared CLI and an independent server, add a
   previously unused plugin. Compare actual host tools and fake-model messages. Close Desktop and
   reconnect: the addition is still there. Reload the location: it stays, in A only. After the reload, one
   tick must reload each live instance once and no dead one. Restart the server: it is gone. Compare saved
   choices and approval records throughout.
3. Cancel a server confirmation. Exercise a paused server, a held agent and a slow reload racing Clear.
   Edit the source preset and replace its repository. Check no new item runs and no other project gains
   a temporary choice or loses a running server.

Reuse lib/temporary.js for membership, suppliers and differences. Share decisions about confirmation
and review in lib/. Cursor's editable window copies have no role in OpenCode.

## Decided before the plan (2026-12-30)

- **Lifetime**: until the user clears it or the server restarts. OpenCode reloads all projects together, so an end at a reload would take
  acme-api's tools away because of acme-web. A project that is closed and opened again on the same server still has them.
- **Same name**: the everyday item keeps its name. The addition's item is left out, and the picker, the preview and the list say why. An
  addition never replaces what the project had.
- **Preview only for code**: an agent, an MCP server or a script that would come on is shown first and asks for a confirmation, as in
  Cursor. A skill, rule or command is added with one click. The picker and the list show the scope in both cases.
- Adding, keeping and clearing accept no code. What waits for a review waits, and says so.
- The rows show numbers of items. Token estimates and the reminder in the composer come with 103-opencode-current-setup.md.
- The picker is a dialog of our own (measured below).
- Two server processes with a window each on one data folder: a tick in one can't know what is only temporary in the other, and accepts
  its code as for any item that is off. Documented, not handled: OpenCode Desktop runs one server.
- Reviewer: agy.

## Tested before the plan (2026-12-30, OpenCode 2.7.0, macOS, isolated copy)

| Question | Result |
| --- | --- |
| Which comes first in a location reload, the end of the old instances or the start of the new ones? | Three reloads: all projects ended first, within 20 ms, then all started again about 130 ms later, in the same process. A question asked between the two is refused (`RPC is unavailable`), and answered again after it |
| Can OpenCode's own question hold the picker? | It takes 400 entries and searches their second line, but shows four at a time |
| Can a dialog of ours? | 600 entries opened in 25 ms, filtered in 10 ms, 11 in view at 1,100 points. The focus starts in the filter. Tab goes to the list, Up and Down move in it, Enter chooses |
| Does OpenCode end a project that nobody uses? | Not within 4 idle minutes with the window open. No promise beyond that |
| Does quitting Desktop (Cmd+Q) end the server? | No: same process, no instance ended, and project A answered afterwards |

Read in the code, not probed:

- An update never accepts code that is off (`endingVersions`, `recordingItems` in `lib/pausing.js`). Only a tick, Accept or the user's own
  commit does. So an addition that another server process doesn't know of can't have its code accepted by a sync there.
- `retiredSnapshots` keeps a replaced snapshot for 7 days. The one of a plugin that only an addition uses stays that long after another process published.
