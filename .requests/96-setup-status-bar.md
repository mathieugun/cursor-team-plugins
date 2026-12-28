# 96. See and change the setup from the status bar

**Target.** Cursor v2.0.0, after 95-temporary-additions.md.

## Why

A debugging session can last ten minutes in a window I keep open for two weeks. I need a reminder of
what I added, and a quick way to take it out without leaving the editor.

## Behaviour

Use the existing Team plugins entry. Show the current preset and estimated context cost. While temporary
additions are active, show a clock and the number of additions I can remove.

```text
  ◫ Backend · ~1.2k
  ◫ Backend · ◷ 2 · ~1.8k
```

The two additions below supply seven extra items. Clicking the entry opens a quick pick.

```text
  Backend · 31 active items · ~1,810 tokens/chat

  ＋ Add temporarily…
  × Remove Debugging
  × Remove Performance analysis
  × Clear all temporary additions

    Switch preset…
    Open Team Plugins
```

- Use the same actions, count, cost and temporary entries as My setup. Omit removal actions when there
  is nothing to remove. Escape changes nothing. Keep focus in the editor after a quick change.
- Keep the reminder visible with the sidebar closed. Distinguish additions with the same name. The tooltip
  gives the full preset name, temporary additions and context breakdown, including units.
- Preserve the existing status information for syncing, offline, unconfigured, unavailable API, paused
  code, failed copies, conflicts and registration errors. Keep problems conspicuous. Check long names,
  status bar space and the accessible label.
- Today's click runs **Open Team Plugins**, which also recovers a blank view. Keep that route through the
  picker and the standalone command. Update the troubleshooting instructions with the new click path.

## Checks

With the sidebar closed, add two overlapping presets, remove one, switch the everyday preset and clear
all. Compare with My setup after each step. Try a temporary addition during an offline sync and while
a warning is present. Check recovery after reloading a blank view and isolation between windows.
