# 102. Add tools temporarily to an OpenCode project

**Status.** Draft, after 101-opencode-my-setup.md. Use the overlap and removal rules of
95-temporary-additions.md. The proposed lifetime below differs from Cursor's.

## What “temporary” means

I am tracing an incident in acme-api. I want the debugging tools available in its chats while I work,
then one action that takes them out. My everyday setup and acme-web must stay as they were.

In the OpenCode 2.7.0 probe, two chats in one directory shared a skill registration. Another directory
didn't get it. The composer knows the session, but skill, command, agent and server registration happens
for the project. A CLI chat still received the skill after the Desktop process ended. See docs/code-shape.md.

**Proposed rule.** Add to this project on this running server. All its chats, windows and CLI clients
on that server share the addition. It ends on removal, when OpenCode unloads that project instance, or
when the server restarts. A separate server gets only lasting choices. Closing a panel, chat, window
or Desktop is no guarantee of removal. No promise of a particular idle timeout.

Probed in 2.7.0: a changed settings file or project skill keeps the instance. Killing the server ends it, and
Desktop starts another. `POST /api/location/reload` for one project replaces the instances of every project
on that server, so B's additions end with A's reload: say so in the README. OpenCode ends an instance by
calling the function that setup returned. The plugin returns an object, so nothing is cleaned up today and
dead instances keep reloading. That bug is fixed separately and must be in before this request.

Show the scope before adding, especially for code, and beside the list.

> All chats in acme-api on this server, including the CLI. May stay on after you quit Desktop.
> Clear here when done. Ends when the project unloads or the server restarts.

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
  debugging. Removing a supplier reveals the current choices and any remaining suppliers. A collision
  can change which item wins. Count the resulting items once.

## Isolation and review

Keep additions in the project's running instance. Never save them as choices, approvals, or instructions
for a later process to activate. A temporary-only plugin may have no published snapshot yet. Obtain its
verified contents through Desktop, keeping the standalone publication usable and free of temporary
activation. Keep required files available while in use. A failed refresh or late transform must never
bring a cleared addition back. The CLI still performs no Git operations.

Use the same preview, trust warnings, confirmation and stale-choice checks as lasting presets. Adding,
keeping or clearing never accepts pending code. Include live additions when guarding shared approvals
and automatic updates. Keep held versions and stop paused servers. If an unload fails, say what remains
loaded and how to retry. Keep concurrent changes from other projects intact.

## Checks

1. Start with A active and B excluded. Add Debugging (A, B, C) and Performance (C, D). See A–D once.
   Remove Debugging and get A, C, D. Keep D and clear all to get A, D. Confirm B's exclusion survives.
   Repeat with a preset switch, overlapping costs, a renamed skill and a project collision.
2. With two chats in one directory, a chat in another, a shared CLI and an independent server, add a
   previously unused plugin. Compare actual host tools and fake-model messages. Close Desktop and
   reconnect. Check the reminder if still live. Reload the location and restart the server separately.
   After the reload, one tick must reload each live instance once and no dead one.
   Neither recreates the addition. Compare saved choices and approval records throughout.
3. Cancel a server confirmation. Exercise a paused server, a held agent and a slow reload racing Clear.
   Edit the source preset and replace its repository. Check no new item runs and no other project gains
   a temporary choice or loses a running server.

Reuse lib/temporary.js for membership, suppliers and differences. Share decisions about confirmation
and review in lib/. Cursor's editable window copies have no role in OpenCode.
