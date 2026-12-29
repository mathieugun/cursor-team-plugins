# 95. Add tools temporarily in this window

**Target.** Cursor v2.0.0, after 94-my-setup-and-catalog.md.

## Why

I want debugging skills for an incident, then my usual context cost back in one click. I also want to
try a single skill I just found without creating a preset or remembering to untick it later.

## When debugging

```text
▼ MY SETUP
  ◉ Backend                              ▾
  ▸ Project customizations           +3 −2

  ▾ Temporary                    Clear all
    ▸ Debugging                 ~+420    ×
    ▸ Performance analysis      ~+150    ×
      Explain stack trace        ~+30    ×
    ＋ Add temporarily…

  ▸ Active items      32 · ~1,840 tokens/chat
```

- Keep **Add temporarily…** visible even when the list is empty. Open a searchable picker for personal
  presets, team presets, whole plugins and individual items. Show source, additional items and estimated
  extra context. This picker is useful independently of future Catalog filtering.
- Offer the same action via a clock on hover and a named menu action in Catalog, including on individual
  items. Offer it when choosing a preset too. Keep it accessible by keyboard.
- Show one entry per thing I added. Expand a preset or plugin to inspect its contents. Remove it with
  one click. **Clear all** removes all temporary additions. Keep the compact layout when none are left.
- Mark temporary contributions in both views. **Keep in this project** on a temporary skill makes it
  part of my everyday project selection, even after I remove the preset that supplied it.

## Rules

1. Additions only, in this window. They can temporarily bring back an item explicitly excluded in this
   project. They never alter the preset, saved project choices, other windows or files under version control.
   The effect is window-wide, including other chats in it. Closing the window clears the additions.
2. Count each active item once. Removing an addition removes only its contribution. Recompute from the
   current preset, current project choices and remaining additions. Never restore an old snapshot over
   edits made while debugging.
3. An entry can overlap another. The total and picker previews use the actual difference in context cost.
   Make clear what each displayed estimate measures. Removing one of two overlapping entries may save zero.
4. Apply the same confirmations and executable review rules as for lasting choices. Cancelling leaves the
   selection untouched. Clearing additions must never accept paused code or lose a pending copy edit.

## Settle before the plan

- For a temporary-only row, prefer a clock and **Keep in this project** over a misleading tick. Offer
  removal of the supplying entry. Decide how to show several suppliers and an ordinary tick that is also
  covered temporarily. Avoid an unexplained tick that reappears after an untick.
- Check window reload and extension host restart. Decide whether these end a temporary session and say so
  in the UI. Check switching the base preset during a session and a source preset edited while active.
  A team edit must never quietly expand a temporary selection.

## Checks

Use Backend with A active and B excluded. Add Debugging (A, B, C), then Performance (C, D).
The inventory contains A, B, C and D once each. Remove Debugging. A, C and D remain and the exclusion
of B takes effect again. Keep D in this project and clear all. A and D remain. Check cost after every step.

Repeat with two windows, including different temporary selections of the same plugin. Inspect the copies
Cursor receives, edit a file in one, then close and reopen. Only lasting choices survive and the edit is
accounted for. Exercise a paused server, a team preset, a whole plugin and an individual skill.
