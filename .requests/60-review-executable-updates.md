# 60. Pause changed hooks, MCP servers and scripts after an update

Needs 66-run-plugins-from-copies.md first.

From the user (2026-12-10):

> When an update changes hooks, MCP servers or scripts, show the diff and ask before applying it.

Simplified with the user on 2026-12-13. An earlier version held back updates behind an approval screen for every
command; the user found it too complicated. Their idea: turn off what is about to change, before it changes, mark it,
and let a click turn it back on. An automatic update first asks whether to run now.

Today a teammate's commit reaches everyone's agent as soon as the managed clone updates, with no check.

## Pausing

When an update changes something that runs code and that the user has on, the update installs and that item is paused:

| What changed | What is paused |
| --- | --- |
| An MCP server's configuration | That server |
| A plugin's hook configuration | That plugin's hook group |
| A script inside a skill | That skill |
| A script elsewhere in the plugin | That plugin's hook group and MCP servers |
| MCP servers declared in `plugin.json` (they have no tick) | The whole plugin |

- A paused item is off in Cursor, shown unticked and marked **Paused: changed by update**. Ticking it accepts the new
  version: the mark goes away and it runs again. It can stay paused for as long as the user likes.
- **Show changes** on a paused item opens the diff since the accepted version, including the scripts that caused the
  pause. Looking at a change, or marking it as seen, never turns the item on.
- An item that runs code, added to a fully ticked plugin, starts paused and marked **Paused: added by update**.
- A script is a file with a known script extension or Git's executable bit. Text-only edits (skill, rule, command, agent,
  documentation, a manifest's description or version) never pause anything.
- Removed items just go away. A renamed item whose content is the same isn't paused.
- Applies to the repositories the extension clones. Local repositories and drafts are never paused.

## Accepting

An item is paused when it is on, runs code, and its committed content isn't a version accepted on this machine. No other
list of paused items is kept: an item that changes again stays paused, one that goes back to an accepted version runs.

- **A paused item only comes back with its own tick.** Ticking its plugin or applying a preset leaves it paused. A plugin
  paused as a whole comes back with the plugin's tick.
- **Turning on something that was off accepts its current version**, whether the user ticks it, ticks its plugin or
  applies a preset. Items that are off are never paused: they show as new or updated, like today.
- When a script elsewhere in the plugin paused several items, ticking one accepts that script for all of them. An item
  whose own configuration also changed stays paused.
- Ticking a paused item that a project's settings turned on only accepts it. It isn't added to the user's own selection.
- Nothing in a repository or in a project's settings can accept a version.
- The user's own changes never pause anything: every commit that touched the item's code since the accepted version must
  be theirs (by author email, like the update marks), not only the latest.
- Accepted versions are kept per repository, for every project, window and branch, apart from the "seen" record. Several
  versions of an item can be accepted, so going back and forth between two branches doesn't pause it again.
- What is installed when this feature first runs is accepted, and so is a repository's first clone on the machine. The
  clone of a branch pinned by a project isn't a first clone when the repository is already there.

## Asking before an automatic update

- If an automatic update (startup or timer) would pause nothing, it installs silently, like today.
- Otherwise nothing is installed yet, and one message names the items:

  > Updating `acme` will pause 2 items until you review them: MCP server `tickets`, hooks of `review`.
  > **Update now** · **Later**

- **Update now** installs the update and pauses the items. It doesn't accept them: each still needs its tick.
- **Later** (or closing the message) changes nothing: everything keeps working on the current version. The repository
  row shows **Update available**. The whole repository waits, text edits included.
- The message comes back at most once a day, whatever arrives meanwhile. The windows share this, startup included: one
  window asks, and the answer counts for all.
- What the user starts doesn't ask: **Sync now**, a branch switch, **Commit and push**, **Merge default branch**,
  **Discard local changes**. It goes ahead and pauses what it changes, even after **Later**.
- After any update that paused something, the usual update notification says how many items were paused, with **Show**.

## The rule to keep

Cursor must never see a changed file of an item before that item is off, in any open window.

With request 66, Cursor only reads copies. So a copy takes files from the clone only once the pauses are worked out for
the commit the clone is on. Today `doApply` refreshes the copies before it reads the updates, and `syncPartials` can
refresh a copy with the selection from before the update, also from another window. Both must follow the rule: when the
clone has moved, leave the copy alone until the next apply.

## Done when

- Each row of the table, an added item, a removed item, a rename and a text-only edit behave as above.
- So do the cases of **Accepting**: a teammate's script change under the user's own later commit, a branch pinned by a
  project, two accepted branches, a plugin tick, a preset, an item turned on by a project.
- In isolated Cursor, with a fully ticked and a partly ticked plugin, a text-only plugin that gets its first hook, and two
  windows, nothing changed runs before its tick.
- **Update now**, **Later**, the daily reminder, a restart while waiting, and each command the user can start behave as
  above. Another repository keeps updating while one waits.
- README.md explains pausing and its limits.

## Limits

- A skill's text can tell the agent to run a script elsewhere in the plugin, or any command. Only the items in the table
  are paused.
- A file outside every plugin folder, a script with neither a known extension nor the executable bit, or something a
  command downloads when it runs, isn't followed.
- The message looks at what is on in the window that updates. An item that only another window's project turns on can be
  paused without a question. It still doesn't run before its tick.
- The author's email of a commit can be faked, so this protects against surprises, not against a hostile teammate.
- Not included: review at first install, pinning a version, going back to an earlier one.
