# 72. OpenCode: a tree like Cursor's, in settings and beside the chat

Needs 71-opencode-one-calculation.md, whose single calculation gives the rows. Followed by 78-opencode-local-clones.md,
then 73-convert-to-opencode.md, 75-opencode-mcp-and-desktop.md and 76-opencode-update-notices.md, which each add rows or marks to
this view.

From the user (2026-12-23):

> Also we need to work on the UI, it s currently the ugliest UI I have seen in quite some time. What are our options to make something
> closer to the cursor UI we have?

And, after seeing a prototype in the real app:

> Love it! Option B settings + side panel is perfect. Just one thing, the grey background color in the settings view is kind of weird,
> we should keep the opencode background as is I think (and adapt to active theme)

## Problem

`opencode/gui/init.js` draws one flat list. Paused scripts are listed twice, a plugin's name is shown twice, badges stretch over
the whole width, and what OpenCode can't load is a block of text. There are no icons, no colours, no grouping by repository and no
descriptions, although `getState` already returns them. The page can also only be seen by leaving the chat.

## Decisions (settled 2026-12-23)

1. **One tree, drawn by one function, in two places**: the settings page and a side panel beside the chat (`ctx.AddPanel`). The
   settings page stays, because OpenCode only shows panels inside a session.
2. **The tree has no background of its own.** It sits on OpenCode's, in both places.
3. **Only theme colours** (names such as `text-strong`, `status-warning`), never a fixed colour, so the view follows the active theme.
4. **Rows are our own**, not `ui.tree`, which has no checkboxes, no colour per row and no buttons.

## The tree

Repository, then plugin, then item, in the order of request 71's calculation. A row has, from left to right: chevron,
checkbox, icon, name, grey detail, buttons, coloured letter. Only plugins and the items that can load have a checkbox: a repository
has none, as in Cursor.

| Row | Detail | Buttons and menu |
|---|---|---|
| Repository | up to date, syncing or error; the chosen branch; how many are paused | Sync; Remove |
| Plugin | "1/3" when it isn't ticked as a whole and some items are | |
| Skill, rule, command | its kind; a name collision or a warning | |
| Paused script, first under its plugin | "script · paused" | Show changes; Accept |
| Not loaded (agent, MCP server, other rules) | its kind and why, in a few words | |

- **A plugin's checkbox says what was chosen**, not what adds up. Today a plugin shows as ticked once each of its items is, though
  its future items won't come on (`checked` of a plugin in `getState`, `opencode/manager.js`).

  | Chosen | Checkbox | Detail |
  |---|---|---|
  | the whole plugin, nothing left out | ticked | |
  | the whole plugin, some items left out | dash | "2/3" |
  | some items, one by one | dash | "1/3" |
  | every item, one by one | dash | "3/3" |
  | nothing | empty | |

  The tooltip of a dash says whether new items will come on by themselves. A click on a dash chooses the whole plugin, with nothing
  left out. A plugin with nothing that can load has a checkbox too: it can be chosen for its future items.
- **When what is ticked isn't what runs**, the row says so (the three names of request 71): not published yet, with the reason;
  not loaded in this project, because of a name collision or a failed reload.
- **Colours**: a paused script and its plugin use the warning colour with the letter **P**; an error uses the danger colour. What
  isn't loaded is faint and has no checkbox.
- **Tooltips** give what doesn't fit: an item's description, the whole reason why it isn't loaded, the winner of a collision, a
  repository's URL. A repository's error is also readable without the pointer, on a line under its row.
- **Buttons** show when the pointer is on the row or the row has the focus. Those of a paused script always show.
- **Right-click** opens the same actions as a menu (`Menu.OpenAsync`).
- **Keyboard**: each row can be reached and used without a mouse, and has its role and name for screen readers.
- **Folding**: a click on the row folds it. The two places share it, and it is kept when the view redraws and when settings are
  closed and opened again.
- **Page header**: **Sync now**, **Add repository** and **Open as panel** (`renderActions`). With no session open, **Open as panel**
  says that it needs one. The panel has **Sync now** and **Add repository** too, and a command opens it.
- **Icons** are OpenCode's own, or SVG files in `opencode/gui/icons/` where none fits. `scripts/package-opencode.js` must then
  pack them.
- What exists today stays: confirmations, the dialog of the changes, a broken `team-plugins.json` that blocks changes, an empty list.

## Not in this request

- **New** and **Updated** marks, the update banner (76-opencode-update-notices.md).
- Local clones, the update interval (78-opencode-local-clones.md). MCP servers that run (75-opencode-mcp-and-desktop.md).
- The token cost Cursor shows: nothing computes it for OpenCode.

## Done when

- `scripts/opencode-live-test.js` uses the new view in the real app: ticks, shows changes, accepts, removes, folds, opens the
  panel in a session, and sees a change made in one place in the other. It uses labels of today's page, so it changes with it.
- Hover buttons, the right-click menu and the keyboard were tried in the real app: the prototype didn't test them.
- Screenshots in a light and a dark theme, and at a narrow panel width, were looked at: nothing is cut or stretched.
- `test/opencode-gui.test.js` covers the rows, and each line of the checkbox table with a click on it. `opencode/README.md` (with
  a picture), `docs/development.md` and `docs/code-shape.md` are updated.

## Evidence (2026-12-23, OpenCode 2.6.7, macOS)

A throwaway prototype drew this tree in the real app, in the settings page and in a panel, in the light and dark themes, without a
background. Found on the way:

- `Layout.OpenPanel` works in a session. On a new, unsent chat there is no session, and nothing opens.
- `ui.checkbox` keeps the room of its empty label, so the icon after it sits too far right. `label` gives it a name without text.
- A `ui.badge` in a column stretches over the whole width: that is the grey bar of today's page.
- From the type file: `revealOnHover` needs `hoverGroup` on the row, and only `ui.frame`, not `ui.row` or `ui.box`, has
  `onContextMenu`, with the pointer's position.

## Result (2026-12-23)

- **Real app** (OpenCode 2.6.7, macOS): `scripts/opencode-live-test.js` has four new steps (dash, folding and keyboard, right-click menu
  and hover button, panel in a session and a narrow window). Light and dark themes were looked at, down to a panel 300 points wide.
- **The panel shows its own project**: it asks for the state of its session's folder, so that "not loaded in this project" is about the
  project beside it. The settings page still asks the app's own location.
- **Found on the way**: the panel of a project that was just opened first gets "RPC is unavailable". It now waits up to 10 seconds
  instead of showing an error.
- **Choices**: buttons are icons with a name and a tooltip, or they wouldn't fit in a narrow panel. A plugin with a paused script is
  unfolded once. The separate list of paused scripts is gone: the repository says how many there are.
- **OpenCode's icons were enough**: there is no `icons/` folder.
