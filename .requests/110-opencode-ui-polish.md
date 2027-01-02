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
