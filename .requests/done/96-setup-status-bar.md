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

## Measured (Cursor 3.36.19, macOS, 2026-12-29)

Read in `workbench.desktop.main.js` and its CSS, not yet seen on screen:

- A status bar entry is at most 40% of the window wide (`max-width:40vw`). Its label is a flex box, so what is too long is
  cut at the end with no "…". The preset name comes first and has no length limit: a long one hides the clock and the cost.
- With no accessible label of its own, an entry is read as its text followed by the whole tooltip.
- When a row is picked or Escape is pressed, a quick pick gives the focus back to the element that had it. After a click
  that is the status bar entry, not the editor. Closed by a click elsewhere, it leaves the focus there. The extension gets
  the same answer for Escape and for a click elsewhere.

Read in `extension.js`:

- While a repository syncs, or with no plugin API, the entry is only an icon and "Team plugins": the reminder would go.
- Before the first apply the list of repositories is empty, so the entry says "not configured" during the first sync. It
  says so too with drafts only, and that text hides a missing API and a setup that can't be read.
- Paused code changes the tooltip only. A copy that fails for a moment (`EBUSY`) warns here, but not in Needs attention.
- A setup that can't be read warns here and above the view, but has no row in Needs attention.
- The start and some refreshes redraw My setup without the status bar.

## Decided (with the user, 2026-12-29)

The entry:

- The icon alone says the state, the first that applies: no plugin API (error), syncing, warning, offline, else the plug. The
  rest of the text stays, during a sync too.
- It warns when Needs attention has a row, paused code included, or when the setup can't be read. The tooltip keeps today's
  lines, also for what passes by itself.
- "Not configured" only when no repository is configured, there is no draft and no addition, and the setup can be read. It is
  the rule that hides My setup, and it doesn't wait for the first apply. The click then opens the view directly, and so does
  the command.
- With a single personal preset the entry says "Team plugins" in place of its name: every new user has only "Default",
  which wouldn't say what the entry belongs to. The tooltip and the picker name the preset all the same.
- With no preset known (the setup was never read) it says "Team plugins", and nothing names a preset, as in My setup.
- A preset name over 24 characters is shortened with "…" in the entry. The tooltip and the picker have it in full.
- The cost is written as in My setup (`~1.8k`) and left out while it is unknown or zero.
- The number after the clock counts additions, not the items they supply.
- The accessible label always starts with "Team plugins", then the state in words, the preset, the number of additions and
  the cost with its unit. In the states without a preset it is "Team plugins" and the state.
- The tooltip starts with the preset, the additions with their source and the cost, then today's lines. The number of
  registered plugins moves there from the text.
- The status bar is redrawn with My setup, always.

The picker:

- Its rows come from those of My setup. Removal rows carry the source and the saving shown there, which tells additions of
  the same name apart. **Switch preset…** is there when My setup has its preset row.
- **Open Team Plugins** says how many rows Needs attention has, or that the setup can't be read, now that a click on a
  warning no longer opens the view.
- After a click on the entry, picking a row gives the focus to the editor at once, before the action runs: an apply can wait
  minutes for a sync, and must not take the focus later. **Open Team Plugins** leaves it in the view. With no row picked the
  extension doesn't touch the focus: it can't tell Escape from a click into the chat.
- The picker is also a command, **Team Plugins: Current setup…**, for the keyboard. Cursor gives the focus back itself then.

## Checks

With the sidebar closed, add two overlapping presets, remove one, switch the everyday preset and clear
all. Compare with My setup after each step. Try a temporary addition during an offline sync and while
a warning is present. Check recovery after reloading a blank view and isolation between windows.

- **Text**: one preset and then two, a name over 24 characters, no cost, additions, the first sync of a window, a sync with
  additions, offline after a failed sync, drafts only, nothing configured, no API, a setup that can't be read. The tooltip and
  the accessible label in each.
- **Needs attention**: the icon and the count in the picker with paused code, a conflict and a copy that failed.
- **Same name**: two additions with one name, told apart in the tooltip and in the removal rows. The right one goes.
- **Sync**: add an item of a repository that isn't syncing, and remove it, while another one syncs. The entry changes at once.
- **Focus, on screen**: the editor after a removal by click, also during a slow sync. The view after **Open Team Plugins**.
  The chat after closing the picker by a click there.
