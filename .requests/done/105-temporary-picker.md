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

## Measured before the plan (2026-12-31, Grok Build 3.36.19 on macOS)

- `showQuickPick` drops the headings and sorts by label as soon as something is typed: with an available `zz preset` (which holds
  `apple`) and `zz apple`, and an active `apple`, typing `apple` gave `apple` first. A picker made with `createQuickPick` and
  `sortByLabel = false` gave `zz preset`, `zz apple`, `apple`. Up and Down reach every row in both. `sortByLabel` is a proposed
  property that the installed extension host takes without a check.
- The shared picker gives an active skill, a paused server and a preset of the two the same text: `+0 items · ~+0 tokens per chat`.
- OpenCode's picker shows a ticked server that waits for a review with 0 items and no reason. A teammate's new agent, never accepted, shows `+1 item`.

## Decided with the user (2026-12-31)

Reviewer: codex.

- A third section, **Can't come on now**, between the two others, for a choice that brings nothing more into use and has something that is
  blocked. Each row says why. It stays selectable, with the same confirmations.
- In Cursor the sections stay in place during a search, as in OpenCode: a preset that holds a skill comes before the skill itself.
- Active means loaded. What is chosen and not loaded says so and is never **Already active**.
- A partial overlap names what is blocked beside what it adds.
- What OpenCode can never use doesn't keep a choice from being **Already active**; the row still says it.
- A changed OpenCode agent whose last accepted version can run counts as an extra item.

Asked by the reviewer, decided with the user (2026-12-31):

- A preset's items that the repository no longer has don't count for its section: with the rest active it is **Already active**, and the
  row says `1 unavailable`.
- Until the host has reported what is loaded (the start, a busy repository), the choices decide: what is chosen is **Already active**.
- OpenCode's search also finds a row by what it says is blocked, as Cursor's does.
- A tool that waits for a review and whose name is taken gives the name as the reason: accepting it wouldn't help. A tool that waits takes no
  name from another.
- A third review round.
- An empty plugin says **Has no items** under **Can't come on now**, also when it is ticked and registered or waits for a
  review.
- During a sync in another window, a choice of that repository stays under **Available to add**: it comes on when the sync ends.
- In OpenCode, names and permissions are those of the version that runs in every view: the picker and its preview, a preset switch, **Copy
  and use**, a team preset and Catalog. What was never accepted is shown as it would be accepted.
- An agent that a waiting update turns off isn't offered for a new addition. Where it is chosen it runs until the review, and a preset
  switch says that it comes on.
- An agent's own OpenCode name in the lists and the search, and a note on an opened file that waits: a separate request.
