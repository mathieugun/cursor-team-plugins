# 103. Current setup above the OpenCode composer

**Status.** Done on 2026-12-30, with results in 103-opencode-current-setup.plan.md. Agreed after 102-opencode-temporary-additions.md. "Decided before the plan" below wins over the rest. Bring the shortcut and reminder of
96-setup-status-bar.md to the place where I write a message.

## With the panel closed

In an isolated OpenCode Desktop 2.7.0 window a button contributed with ctx.AddComposerPill opened a menu
and received the new directory and session ID when the chat changed. Use that control for the current
project. The example numbers only illustrate the layout.

```text
  Backend · ◷ 2 · ~180

  acme-api · Backend · 12 active items
  ~180 tokens in each request of a new chat
  Temporary for all chats in this project on this server

  + Add temporarily…
  × Remove Debugging                  Team · acme
  × Remove Debugging                  Personal
  × Clear all temporary additions
    Switch preset…
    Open Team Plugins panel           1 needs attention
    Team Plugins settings
```

- Show the current preset, the number of removable additions and the estimated cost. Keep the clock
  and warnings legible with a long name or small composer. Omit empty removal actions. Include the
  full name, project, scope, units, source, saving and problem count in the accessible text or menu.
  A click on a removal targets the same entry as the panel. Escape changes nothing.
- **Switch preset…** chooses for this project. The panel opens beside this chat. Settings manages
  shared choices. Make **Current setup…** accessible by keyboard as well. With no project, guide me to
  Settings or an open session. Never silently target the home directory: OpenCode opens an unsent chat there
  by itself, and the control shows in it. An unsent chat in a project has a directory and no session: the
  control works, and **Open Team Plugins panel** says that a first message is needed.
- Keep the reminder while syncing, offline or waiting for a reload. Distinguish stale, loading and
  unavailable information. A tab change never carries another project's name, count or action into
  this one. Update all views of the same project even when the panel has never opened.
- The host calls show synchronously. Render from project state and refresh outside that call. In 2.7.0 it
  is called on Refresh(), on a change of chat (with the new directory), on a reconnection and after any
  activity of the plugin, and never while the plugin is idle. A timer or a call made from show could loop.
  The rows of the host's menu have a label, an icon and a detail only: draw the heading and the scope
  with renderMenu. The type file gives the control no minimum version and plugin.toml already requires contract
  1.23, so no fallback for an older Desktop is needed. If the control is absent all the same, the
  command and the panel still work.

## What the estimate means

Give an estimate of the team instructions in each request of a **new chat**. Keep it separate from the
model's total context usage, chat history and tokens already spent. Measured with the 2.7.0 fake model:

- Rules and skill descriptions are in every request, also each step after a tool call, so “per message” says
  too little. The request that makes the title has none.
- In an open chat an unticked rule is gone from the next message. The skill list stays as the chat began, and
  OpenCode adds a message that names the skills gone or describes the new ones. The estimate is therefore that
  of a new chat: say so beside a saving, which an open chat doesn't get for its skills.
- A description of 3,500 characters arrived whole. A skill with alwaysApply sent its description, not its body.

- Count loaded always-applied rule bodies and the skill descriptions actually advertised. Exclude
  unsupported rules, shadowed or refused items, on-demand bodies and commands. Don't claim to know
  the overhead of tools, MCP schemas, agent prompts or the provider's formatting. Explain omissions.
  Leave out Cursor's rules in lib/context.js: descriptions cut at 1,536 characters, and the body of a skill
  with alwaysApply. A skill hidden from the model counts zero once the plugin passes that on (fixed separately).
- Share arithmetic, rounding and formatting with lib/context.js. Pass OpenCode's measured inputs.
  Show a breakdown in My setup. Use the same totals in the composer and project picker. Label estimates
  in Settings as prospective because a project's own names and loaded versions may differ.
- Preview the difference between totals before and after each choice, including overlaps, collisions
  and pauses. A replacement can reduce the cost. Removing one of two suppliers can save zero.
  Distinguish a known zero from an estimate still waiting for a load.

## Checks

1. Use the local fake model to inspect messages with a long description, an always-applied rule, a
   glob rule, a command, a hidden skill and a shadowed skill. Compare with the breakdown and
   rounded totals. Repeat after editing the local clone, switching presets and clearing temporary entries.
2. Add two identically named entries from different sources with the panel closed. Remove the intended
   one, switch projects during a delayed response, dismiss the menu and reopen the panel. Verify the
   target and cost after every step. Repeat with a refused registration and a disconnected server.
3. Exercise the real composer control, keyboard command, focus after dismissal, narrow windows,
   long names, server restart and an unsupported control in a fake host. No repeated RPC per redraw.

## Tested before the plan (2026-12-30, OpenCode 2.7.0, macOS, isolated copy)

| Question | Result |
| --- | --- |
| What does a skill add to each request? | More than its description: `  <skill>\n    <id>…</id>\n    <name>…</name>\n    <description>…</description>\n  </skill>\n`, 85 characters, its name twice and the description, unescaped. Six short skills: 43 tokens of descriptions, 199 in fact. One without a description costs 93 characters and more |
| What else of the team is in each request? | The text of the rules, and one line `- <name>: <description>` for each agent whose mode is `subagent` or `all`, in the description of the `subagent` tool. Not a `primary` or hidden agent, a hidden skill, a rule with globs, a command, nor any skill's text. The request for the title has none of it |
| How much room has the control? | At most 300 points, also in a window of 420. The end is cut with "…": a long name hides the clock and the cost |
| Does its menu close by itself? | On Escape and on a click outside: the focus is then on the control. Not after a press in it: it is drawn again in place after `Refresh()`. A dialog opened from it closes it. `Layout.OpenPanel` and `Composer.Focus` don't, and nothing in the API does. Opening a dialog of ours and closing it at once does, and `Composer.Focus()` then works |
| Can a command open the menu? | No. A dialog of ours opens from a shortcut. Tab goes to its rows, the arrows move in them |
| Where is the focus after a dialog of ours is closed? | Nowhere, until `Composer.Focus()` is called |
| Does `show` loop when it starts a question? | No, when it asks only for what is stale: one question (2 to 22 ms) and one more drawing |
| And when the server is killed? | The control keeps what it said, and has the new server's answer after 0.8 s |
| A chat that wasn't sent, without a project | `directory` is the home folder and `sessionId` is empty |

## Decided before the plan

Agreed with the user on 2026-12-30. Reviewer: agy.

**The control**

- It is above every composer, as Cursor's entry is in every window: preset, clock with the number of additions, estimate. As there, a single personal preset shows as
  "Team plugins", and a cost of zero or not known yet is left out. The name is shortened at 18 characters, so that the clock and the cost fit. One function in `lib/statusBar.js` decides the state and the parts for both hosts.
- The icon says the state, the first that applies: unavailable, not configured, syncing, needs attention, offline. The rest of the text stays.
- Earlier information stays when it can't be read again, with a warning, the reason and **Try again** in the menu. Without any, the menu says `Loading…` or why it is unavailable.
- An unsent chat in the home folder has no project: "Team plugins", and a menu that says to choose a project or open a chat of one, with **Team Plugins settings**. A chat that was
  sent there is one of a project like any other.

**The menu**

- Rows as drawn above. A removal has the source and what it saves on a second line. After a removal the menu stays open and shows the new state. A row that leads elsewhere closes it.
- **Current setup…** in the command palette shows the same rows in a dialog, for the chat in front, without a default shortcut: OpenCode's settings can give it one.
- After a dialog that was opened from here is closed, the focus is in the composer.

**The estimate**

- It counts all that is sent, as measured, so it is higher than Cursor's for the same skills: the text of the rules, the whole entry of each skill that the model is offered, and the line of each agent that the model can start.
- Not counted, and said in the breakdown: MCP servers and their tools, commands, the text of skills and agents, and a chat whose agent may not use some of them.
- It is worked out from what the project gave to OpenCode, so a previous version counts as it is. Unknown until OpenCode took everything once: `loading…`, never 0. A known zero is said in words.
- My setup: on **Active items** with the breakdown in its help, on each item, and what each addition saves. A removal counts what then takes a freed name.
- The confirmation of a preset or an addition in a project says `~180 → ~240 tokens in each request of a new chat`, and its first number is the control's. The picker of additions says the difference in each row.
- Lists of presets show the preset's own estimate. In Settings its help says that a project's own files, names and loaded versions can change it.
- Beside a saving: an open chat keeps the skills it started with.
