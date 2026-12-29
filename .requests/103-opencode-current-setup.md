# 103. Current setup above the OpenCode composer

**Status.** Draft, after 102-opencode-temporary-additions.md. Bring the shortcut and reminder of
96-setup-status-bar.md to the place where I write a message.

## With the panel closed

In an isolated OpenCode Desktop 2.7.0 window a button contributed with ctx.AddComposerPill opened a menu
and received the new directory and session ID when the chat changed. Use that control for the current
project. The example numbers only illustrate the layout.

```text
  Backend · ◷ 2 · ~180

  acme-api · Backend · 12 active items
  ~180 tokens per message from rules and skill descriptions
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
  Settings or an open session. Never silently target the home directory.
- Keep the reminder while syncing, offline or waiting for a reload. Distinguish stale, loading and
  unavailable information. A tab change never carries another project's name, count or action into
  this one. Update all views of the same project even when the panel has never opened.
- The host calls show synchronously. Render from project state and refresh outside that call. Check
  what invalidates the control on a server event, project switch or reconnection. Verify support on
  the Desktop versions targeted for release. If the control is absent, keep the command and panel
  functional and document the limitation.

## What the estimate means

Give an estimate of recurring team instructions for a new message. Keep it separate from the model's
total context usage, chat history and tokens already spent. The 2.7.0 fake model received the test
skill's description in each new chat and never its body. Verify which text reaches the model on later
messages, including rules, before settling the exact label.

- Count loaded always-applied rule bodies and the skill descriptions actually advertised. Exclude
  unsupported rules, shadowed or refused items, on-demand bodies and commands. Don't claim to know
  the overhead of tools, MCP schemas, agent prompts or the provider's formatting. Explain omissions.
  Avoid Cursor-only assumptions about truncation, frontmatter or when a skill body is sent.
- Share arithmetic, rounding and formatting with lib/context.js. Pass OpenCode's measured inputs.
  Show a breakdown in My setup. Use the same totals in the composer and project picker. Label estimates
  in Settings as prospective because a project's own names and loaded versions may differ.
- Preview the difference between totals before and after each choice, including overlaps, collisions
  and pauses. A replacement can reduce the cost. Removing one of two suppliers can save zero.
  Distinguish a known zero from an estimate still waiting for a load.

## Checks

1. Use the local fake model to inspect messages with a long description, an always-applied rule, a
   glob rule, a command and a shadowed skill. Compare with the breakdown and rounded totals. Repeat
   after editing the local clone, switching presets and clearing temporary entries.
2. Add two identically named entries from different sources with the panel closed. Remove the intended
   one, switch projects during a delayed response, dismiss the menu and reopen the panel. Verify the
   target and cost after every step. Repeat with a refused registration and a disconnected server.
3. Exercise the real composer control, keyboard command, focus after dismissal, narrow windows,
   long names, server restart and an unsupported control in a fake host. No repeated RPC per redraw.
