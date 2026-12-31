# 105. Show what I can add first in Add temporarily…

**Target.** Cursor (Grok Build) and OpenCode. Refines the pickers from 95-temporary-additions.md
and 102-opencode-temporary-additions.md.

## Why

When I open **Add temporarily…** to find a debugging tool, I have to look past rows of
`+0 items` from my everyday setup. I want to see what I can gain first. Sometimes I do want to
add an active skill temporarily so I can keep using it when I switch presets.

## Picker

- **Available to add** comes first. Include any personal preset, team preset, plugin or individual
  item that would bring at least one more item into use now. For a partial overlap, show only the
  extra items and their estimated extra cost. A new item can cost zero tokens and still belong here.
- **Already active** comes last. When everything a choice supplies is already active, replace the
  `+0 items` and zero cost estimate with **Already active**. Keep the choice searchable and selectable.
  Adding it gives it its own entry under **Temporary**, just like any other addition.
- Hide a choice already listed in **Temporary**, even in search results. Match the exact source,
  including recorded renames. Adding a plugin still leaves its individual skills available to choose
  separately. Two presets with the same name from different repositories remain distinct.
- Keep the source visible and preserve the usual order within each section. Omit empty headings.
  Search both sections, including when every match is already active. Keep keyboard selection working.

Use the current setup, including project exclusions and other temporary additions. A zero count alone
doesn't mean **Already active**. Keep paused, unavailable and skipped items distinct and explain why
they can't come on now. For example, OpenCode may already have a different tool with the same name.
Keep existing review, confirmation and eligibility rules, including for direct actions in Catalog.

Share the grouping decision in lib/ and use each host's picker to display it. Keep the existing
window and project lifetimes. Update README.md and opencode/README.md.

## Checks in both hosts

1. Start with A active and B excluded in the project. Debugging (A, B, C) shows `+2 items` for B
   and C. A is searchable under **Already active**. Check a partly active plugin too.
2. Add A from that section. Reopen the picker and verify that the individual A row is gone.
   Switch to a preset without A. A stays active until its temporary entry is removed.
3. Add Debugging. Its own row disappears, while C can still be added separately. Add C, then remove
   Debugging. C stays active, B is excluded again and Debugging reappears with the updated count.
4. Check an all-active catalog, a search with only active matches, a paused server and an OpenCode
   name collision. No blocked item should be described as already active.
