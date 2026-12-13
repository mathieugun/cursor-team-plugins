# 66. Run every plugin of a team repository from a copy

Needed by 60-review-executable-updates.md, to be done first. From the user (2026-12-13):

> if implementation wise we need to make every plugin run from a copy, should we implement that first in its own request?

A partly ticked plugin is registered in Cursor from a partial copy that only the extension updates. A fully ticked one is
registered from the managed clone itself (`desiredRegistrations` in lib/selection.js), so Cursor sees every file as soon
as Git writes it. Request 60 must turn an item off before Cursor sees its new files. That needs a step between the clone
and Cursor for every plugin, text-only ones included: an update can add their first hook or script.

This request only changes where fully ticked plugins run from. It pauses nothing and asks nothing.

## What changes

- Every active plugin of a managed repository is registered from a copy, fully ticked or not, with the copies that exist
  today (`syncCopy` in lib/materialize.js): edits go both ways, conflicts show under **Conflicts**.
- Local repositories and drafts don't change: Git runs there outside the extension.
- The copy of a fully ticked plugin holds the whole plugin, with no generated MCP or hook file.
- A copy keeps its folder when the selection or the plugin's items change (see **The copy's folder**).
- Opening an item from the view still opens the file of the clone.
- At the upgrade, each fully ticked plugin is registered again from its copy, once. Local changes in the clone are kept.

## The copy's folder

Today its name is a hash of the plugin, its clone, the ticked items, whether hooks are off, the project branch and the
registered folder name (`holderName`). The ticked items are there because several windows share the copies and a
project's settings can give two windows different selections. But the user's own ticks are the same in every window, so
most of the time the hash only makes the plugin move, and register again, at every tick and at every added skill.

- The name depends on the plugin, its clone, its registered folder name (it changes when two repositories have a plugin
  of the same name) and the project's own overrides for that plugin (`projectEnabled`, `projectPlugins`,
  `projectDisabled`), when there are any. Not on the resulting list of items, the hook state or the project branch (a
  pinned branch already has its own clone).
- So a plugin has one copy, plus one for each different set of project overrides. Ticking, unticking, an added item and a
  pause (request 60) change the files of that copy, with no new registration. `syncCopy` can already remove the files of
  an unticked item without deleting them from the clone.
- Copies made under the old names move once: their unsent edits and unresolved conflicts are carried over. The code that
  finds copies by older names (`legacyHolderName`) is then replaced, not added to.

## To test first when implementing

None of this is tested yet (user, 2026-12-13: test it when implementing). Run these in isolated Cursor before writing the
code, since the first three can change the design:

1. **Ticks inside a registered folder.** Add and remove each kind of item (skill, rule, command, agent, MCP server,
   hooks) in a folder Cursor already uses. Known: added and removed MCP servers are followed within seconds. If Cursor
   misses a kind, register the plugin again from the same folder after such a change.
2. **A server removed, changed and put back.** Does it run with its new configuration? One changed in place keeps the old
   one until the window reloads. Request 60 relies on this. If it keeps the old one, try registering the plugin again,
   else ask the user to reload the window.
3. **A file outside the plugin folder.** Can a hook or an MCP server use `../shared/run.sh` when the plugin runs from the
   clone? It can't from a copy. If it works today, this request breaks it for fully ticked plugins: stop and ask the user.
4. **Large plugins.** The time and disk space a copy takes with a committed `node_modules`, at the first build and at each
   sync.
5. **First start.** How long plugins are missing in Cursor when there is no copy yet and a sync holds the repository lock.

To settle in the plan:

- An unticked item whose file in the copy has an edit that can't reach the clone (a conflict). Today `syncCopy` keeps that
  file, so in the same folder the item would stay on. It must be off, and the edit must not be lost.
- A window that hasn't seen a tick yet must not put the item's files back.

## Done when

- A fully ticked plugin works from its copy in isolated Cursor: skills, rules, commands, agents, MCP servers and hooks.
- An edit in the copy reaches the clone and shows under **Local changes**, and a pulled change reaches the copy.
- Adding an item, unticking it and ticking it again keep the registered folder, and Cursor follows each change.
- Two windows whose projects override the same plugin differently each get their own selection.
- Edits and conflicts waiting in a copy made by the previous version are still there after the upgrade.
- Two windows, a project branch, **Discard local changes**, **Switch branch**, Rename and Move still work.
- The tests and live scenarios that expect a registration from the clone are updated (at least `selection`, `presets`,
  `nested-actions`, `rename`).
- README.md, docs/development.md and docs/code-shape.md no longer say that only partly ticked plugins use copies.

## Limits

- The same file edited in the clone and in the copy before they sync becomes a conflict. Today that happens only to
  partly ticked plugins.
- Edits made in a copy while no Cursor window is open reach the clone when one opens.

## Decisions (2026-12-13)

- Keep scripts and supporting files inside the plugin. Document placement, no shared-script migration.
- Keep synchronous builds and the existing retry policy. Typical plugins have few scripts.
- Keep unsent edits to unticked items outside the registered folder and available under Conflicts.
- Update the editing README from request 59 beside each copy. Tell agents they can edit ordinary files
  directly, where missing items and scripts belong, and exactly which files require editing at the source.
- When a copy cannot be updated right now, its plugin keeps running on the copy as it is. It is removed only if turning
  an item off fails.
- The last tick wins. Two computers on the same SSH host share one copy of each plugin.
