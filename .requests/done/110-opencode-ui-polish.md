# 110. Make Team Plugins easier to scan in OpenCode Desktop and Cursor

## Design reference

Open 110-ui-mockups.html in a browser. Use the arrows below the panel to switch between **OpenCode** and
**Cursor**. The first shows the proposed redesign. The second keeps Cursor's native sidebar and changes a few
labels and descriptions. Both use sample data. The controls, dialogs and estimates illustrate the design.
The existing behaviour of each extension takes precedence wherever the examples differ from it.

## What I want in both editors

I open **My setup**. At a glance I can tell which project I'm changing, which preset it uses, what's temporary
and what needs my attention. I can leave the panel narrow and still tell items apart. On a crowded row, give
the name and any problem priority over the kind, source and estimates. Keep enough of the source to distinguish
two items with the same name.

## OpenCode Desktop

Use the same examples as docs/media/opencode-panel.png, docs/media/opencode-settings.png and
docs/media/opencode-control.png so we can judge the change side by side. Use OpenCode's controls and theme colours.

- **The project panel.** I have to read to the end of a path to find the project name. The preset sits below
  it with up to four icons at the far end of its row. Bring `acme-web` and `backend` together at the top of
  **My setup**, keep the full path available and make it obvious how to switch presets. Leave a little space
  above **Catalog** so I can spot the boundary between my setup and everything the team offers.
- **Needs attention.** Give the group a subtle warning background and a heading with an icon and count.
  Put **Show changes** beside `reviewer` and **Try again** beside `lint`. In a narrow panel let the reason
  wrap below the name so the action stays in sight. Keep the way to reveal the item in Catalog.
- **The rows.** Expand **Active items → Skills**. By the time I reach `code-review`, indentation, empty slots,
  a tick and an icon have taken a good part of the line. Use a smaller step between levels and align names at
  the same level. Keep the text still when actions appear.
- **The actions.** A check mark can mean **Keep in this project** or **Accept** for every project. A circular
  arrow can mean **Undo**, **Try again** or **Sync now**. Use words where guessing wrong matters. Keep the
  common action in sight and group the less frequent ones in a labelled menu where that saves space.
- **Settings.** Four buttons beside the title squeeze the introduction onto three lines. On first use the two
  ways to add a repository appear again below. Offer each once, next to the instructions when the page is empty.
  Once set up, group adding and syncing with the repositories. Make it easy to tell my copy of `backend` from
  the team's preset of the same name and to find **Open as panel**.
- **Current setup and the dialogs.** In the menu above the message box, separate the summary from the actions.
  Keep removing one addition distinct from clearing all of them. Carry the same spacing, labels and treatment of
  secondary text into the preset and temporary pickers and their previews.

## Cursor

Keep the native tree views, theme, row spacing, checkboxes, context menus and status bar. Cursor already
separates **My setup**, **Catalog** and **Outside team plugins**. Three improvements carry over.

- **Show the project.** Put `acme-web` beside **My setup** and keep the clickable preset name first. For a
  workspace with several folders show the workspace name. With no folder open, make the shared scope clear.
- **Say where a click leads.** In **Needs attention**, a paused server could read `lint   Paused · Show in Catalog`.
  Give a conflict the same cue. Use **Show log** for rows that open the log. Keep the cause visible and the
  full explanation in the tooltip.
- **Put the important detail first.** In Catalog, put a pause or problem before the item kind and update mark.
  In **Active items**, show a paused script or a temporary addition before a long repository name. Keep the
  native **Show changes** action on the paused row in Catalog.

The two examples of `lint` are deliberately different. In OpenCode the server loaded and failed to connect.
In Cursor an update paused it. Revealing it in Catalog leaves it paused. Ticking its box accepts the change
for all projects. The OpenCode retry action belongs only to the connection failure.

## How to judge it

1. Compare both editors at the usual width and in a narrow sidebar, in light and dark themes. Try a long path,
   two items with the same name from different repositories and, in OpenCode, an agent with two names.
   I can distinguish them without widening the panel. No control overlaps text or falls off the edge.
2. In OpenCode's `acme-web`, I can see that the previous version of `reviewer` still runs and that `lint` isn't connected.
   I can find **Show changes** and **Try again** without decoding a letter, a colour or a row of icons.
3. In Cursor, open a folder, a multi-root workspace and an empty window. Check the project shown in each.
   Follow a paused server and a conflict to Catalog and a sync error to the log. Opening the comparison leaves
   the server paused and the selection unchanged.
4. In both editors, add `debugging` temporarily in `acme-api`, keep `trace-requests` and clear the rest.
   I can tell the scope before acting. Cursor additions apply to this window. OpenCode additions apply to all
   chats in the project on this server. The skill stays active, the temporary count disappears and each editor's
   summary agrees with its own panel.
5. Start with empty OpenCode Settings, add a repository, copy a team preset and find where to choose it for a project.
   Repeat with a failed sync. The reason and the way to retry stay together.
6. Do the same tasks with the keyboard. Focus stays visible, every action is reachable without hovering and a
   refresh leaves me typing in the chat or editor. Check that long lists still scroll and **Reveal in Catalog** still works.

Keep the existing rules for selection, temporary additions, review and sync. Search and filtering stay in
ideas.md. No changes to the OpenCode command line.

Compare the two panels with the mockups using real data at both widths before carrying the design through the
other OpenCode views. Record any limits of the native controls. Update the pictures and instructions in
README.md and opencode/README.md where they changed.

## What was checked (2027-01-02)

With a throwaway prototype in the real OpenCode Desktop 2.7.0 (sandboxed, no window), on the demo's data with a second
repository that has a `code-review` too, in light and dark, at panel widths of 562, 394 and 302–304 points. Cursor 3.36.19
was asked in the isolated profile of the live tests.

- Today at 302 points the reasons are cut (`previous version in…`, `name already u…`), and so are names, even where nothing is
  beside them: buttons that show on hover keep their place while hidden. The text already stays still, but at the
  cost of the name. One small **…** in place of up to four icons gives that room back.
- A frame with `wrap: true` doesn't help in a narrow panel: the reason ran under **Show changes**. What works is to
  put the reason below the name when the panel is narrow. OpenCode gives the panel its width (`PanelProps.width`).
- The rows of a tinted group can stay rows of the one list, so Reveal, the arrows and scrolling keep working.
  `status-warning-bg` is subtle in light and heavy in dark; at half strength it is subtle in dark and hardly seen in light.
  `IsDark()` tells the theme, so each gets its own strength.
- The background part reads the panel's rows too: `rowsToOpen` (`opencode/marks.js`) goes by a row's `depth` and `tone`. A heading row
  without a `depth` broke the whole page (`Invalid array length`), and a changed `tone` would change what unfolds by itself.
- OpenCode's own settings pages (Projects, Extensions, Providers) have at most one quiet action beside the title, and bold section headings with
  their own quiet actions. `renderActions` is that place beside the title.
- A plugin can't add a button to the strip with the panel's tab, where the mockup has the settings gear.
- `Menu.OpenAsync` opens beside its button (`anchorKey`), and Escape gives the focus back to that button. The tooltip with the
  full path shows on keyboard focus too. An icon name that doesn't exist is drawn as a folder, without an error.
- `vscode.workspace.name` is `ws` for a folder, `team (Workspace)` for a workspace file and undefined in an empty window.
- Cursor's `TreeView.description` exists and is drawn beside the section title. What is left of it in a narrow sidebar was
  not seen: no automated run can look at Cursor's window.
- Long names, tried at 562, 394 and 302 points: a name that wraps (`reviewer (trusted-security-audit)`) stays whole beside its button, and
  a project row with `wrap: true` puts the preset button on a second line when the two don't fit.
- A menu entry has a title and muted text at its end, but no tooltip. **Sync now** tries to publish the list again, also without a
  repository; a list that still can't be read is never overwritten.

## Design

Where this differs from the mockup, this section wins. Every action and state that the rows have today stays, unless it is named here.

### OpenCode: one design for the panel and the settings page

The two pages are drawn with the same parts, so that they can't drift apart:

- **Section heading**: bold, with its actions as quiet text buttons (no border) at the end of the line. Panel: **My setup** and **Catalog** (**Sync
  now**), which fold as today. Settings: **My presets** (**New preset**) and **Team presets**, which fold as today, and **Repositories** (**Sync now**,
  **Add**), which doesn't fold: its repositories do, so a new problem is never hidden behind it.
- A line with space around it stands above **Catalog** and above **Repositories**.
- **Row**, from left to right: fold arrow; checkbox, or the clock of an item that only a temporary addition supplies; kind icon; name; secondary
  text in one smaller size; at most one button with words; **…**.
- **…** shows on hover and on focus, and is left out when it would be empty. It has every action of the row except the one that has a button. The
  right-click menu has them all. A click on the row does what it does today.
- A level is 12 points instead of 18. Within a group, names start at the same place: when one of its rows can have a checkbox or a clock, all
  keep room for it; otherwise none does (**Needs attention**, and everything in Settings).
- The kind icon goes where the heading says the same: in the groups of **Active items**, and for presets. It stays in **Catalog**, in
  **Repositories** and for the items of a temporary addition.
- The letters N, M and P become the words `new`, `updated` and `paused` in the same colours. Secondary text starts with a pause or a problem,
  then the kind, then `new` or `updated`, then the rest.
- A menu entry has no tooltip, so one that reaches further than its row says so in its title: **Add temporarily for all chats of this project on
  this server**, **Accept for all projects**.
- The accessible name of every button and **…** says what it does and to what: `Show changes for reviewer, acme`. The source is always in it. The
  preset button says `Switch preset, backend`. A menu that is dismissed gives the focus back to where it was. An action that
  leads elsewhere (Reveal, a dialog, Settings) takes the focus there. When an action removes the button it came from, the focus goes to its row, and when the row is
  gone too, to the row that takes its place. A refresh in the background never moves the focus.

**The button with words.** The first that applies:

| Row | Button |
|---|---|
| Waits for a review (script, agent, server), in **Catalog**, **Repositories** and **Needs attention** | **Show changes** |
| Server whose connection failed or that needs a sign-in (today's `retry`), in **Catalog** and **Needs attention**. Not for one that is starting or that was turned off | **Try again** |
| Managed repository whose last sync failed or conflicts, in **Catalog**, **Repositories** and **Needs attention**; one that is offline, only in the first two | **Sync again**, disabled while it syncs |
| **All repositories** (the published list can't be read) | **Sync now** |
| The line of an item just unticked | **Undo** |
| A temporary addition, under **Temporary** | **Remove** |
| An item of a temporary addition, under **Temporary**, that no preset or choice of the project has (another addition may) | **Keep** (tooltip: **Keep in this project**) |
| Any other row | none |

- `new` or `updated` alone adds no button: a click on the row opens the changes and marks them as seen, as today. A server with such a mark that doesn't
  connect still has **Try again**.
- Being offline is no problem, as today: no row in **Needs attention**, no warning on the control above the message box.
- **Accept for all projects** is in the **…** of paused rows in **Catalog** and **Repositories**, and under the changes that **Show changes** opens from
  anywhere. It is not in **Needs attention** or **Active items**. It always sends the version that was shown, as today.
- **Remove temporary addition** stays in the **…** of rows in **Active items** and **Catalog**, and still asks which addition when there are several.
- A local clone that can't be read, and a repository whose name is taken, have no button: a sync doesn't repair them. Their reason says what does.

**Narrow and long.** Where the page is narrower than 440 points, a row stands on several lines when it has a button with words (**…** doesn't count), a
problem, two names (`reviewer (trusted-audit)`), or the name of another row of its group: the name, whole and wrapped, then the secondary text, wrapped. Elsewhere a row is one line, cut at its end, with everything in its
tooltip. At any width, a failed repository has its whole reason below its row, in **Catalog** and **Repositories**.

**Same names.** When two rows of a group have the same name, the secondary text adds what tells them apart: the repository, else the plugin, else the path
inside the plugin. The tooltip always has all three. For a repository it is the end of its path or of its URL (without credentials) that differs, and the
whole of it in the tooltip; for a preset, `personal` or its repository. This holds for both editors.

### OpenCode: the panel

- First row of **My setup**: the project's name, a button with the preset's name that opens the preset picker, and **…** with **Save current setup as…**,
  **Save customizations to <preset>…** (only when there are any, as today) and **Team Plugins settings**. The path is in the name's tooltip and its
  accessible name. The row with the path and the gear goes.
- When the two don't fit beside each other, the preset button and **…** go to a second line. A name that is still too long is cut, and is whole in its tooltip.
- The tooltip and the accessible name of the preset button say whether the project follows the default preset or has chosen this one. The picker shows it too.
- Nothing chosen yet: the project's name, without a preset button, then today's text and three ways to start. Without a repository: the project's name, then
  today's text and the way to Settings, and what is left of the project (preset, customizations, additions, **Undo**) under the same conditions as today.
- Folded, the heading says `acme-web · backend`, or `acme-web` where there is no preset button.
- **Needs attention** is tinted, with an icon and a count. A click on a row reveals it in **Catalog**, and **…** has **Reveal in Catalog**. A row without a
  place there (**All repositories**) has neither, and shows its whole reason.
- **Temporary** keeps its text on how long it lasts. **Clear all** is a quiet text button on its heading when there are two additions or more; with one,
  **Remove** does the same. After **Keep**, the addition stays and its item says `also in this project`: **Remove** then turns off the others only.

### OpenCode: the settings page

- Beside the title only **Open as panel**, as a quiet text button with an icon. The four bordered buttons go. The line below the title gets shorter:
  `Your team's repositories and presets. Each project chooses its own in the panel.`
- **Add** opens a menu with **Team repository…** and **Local clone…**.
- Under **Repositories**: **Update interval** with its choices as today, then what updates brought with **Mark all seen**, then the repositories.
- Without a repository: the instructions with **Add repository** and **Add local clone** as buttons come first. **Repositories**, **Update interval** and the line
  above them are not drawn, as there is nothing to sync, and each way is offered once.
- A preset under **Team presets** starts its secondary text with its repository. My copy of it stands under **My presets**.

### OpenCode: the control above the message box, and the dialogs

- **Current setup**: the summary on top, a line, then the actions. Each addition has its **Remove debugging**. With two additions or more, **Clear all 2
  temporary additions** stands apart from them, below a line. In both places **Clear all** removes the additions that were shown, not one that another window added
  meanwhile. The states without a project, loading, offline or with an error stay as they are.
- The preset picker stays OpenCode's own list with its search. The temporary picker keeps what a choice shows today, on lines of
  its own (what it adds, its source, its items, what it skips), and takes the fonts, colours and spacing above.
- The previews of a preset change and of an addition keep their text and order. Headings and secondary text are drawn as above, warnings in the warning
  colour, everything wraps, and the buttons stay below the part that scrolls.

### Cursor

- Beside the title of **My setup**: the name of the workspace file without its extension, whatever its number of folders (`Untitled workspace` for one that
  isn't saved); else the folder's name; else `Windows with no folder`. It is the same order as in `projectKey` (`lib/setup.js`), so it names the scope.
- **Needs attention**: a short cause, then what tells two rows apart, then where a click leads: `Paused · Show in Catalog`, `Conflict · review · Show in
  Catalog`, `Sign-in needed · Show log`. The whole explanation, with the whole path of a script, is in the tooltip.
- The short cause of a failed sync comes from its classified reason, in `lib/remoteErrors.js`: `No answer`, `SSH host key`, `Sign-in needed`, `No access`, `Not
  found`, `Branch not found`, else `Sync failed`. OpenCode's **Needs attention** shows the same.
- **Catalog**: a pause or a problem, then the kind, then the mark. **Active items**: paused scripts and `temporary`, then the repository.

No other change to selection, additions, review, sync or the command line.

### For the plan

- `rowsToOpen` (`opencode/marks.js`) and `openMarked` go by `depth` and `tone` of the rows of `treeRows`. Headings, lines and the interval are added around those
  rows, not by `treeRows`, and an item keeps `depth` 2.
- `getState` gives a repository one combined status, which a running sync replaces. It also has to give the kind and the classified reason of the last sync, and
  whether one is running: the short cause, **Sync again** and its disabled state need them.
- A problem of OpenCode's **Needs attention** has to carry the paused component and its version, or its repository, for its button.
