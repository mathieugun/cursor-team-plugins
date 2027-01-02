# 110. Make Team Plugins easier to scan in OpenCode Desktop

Draft for discussion. OpenCode Desktop only.

## What I want

I open the panel beside a chat. At a glance I can tell which project I'm changing, which preset it uses, what's
temporary and what needs my attention. I can leave the panel narrow and still have room to work in the chat.
When I open Settings, it feels like the other pages of OpenCode.

## Where to start

Use the same examples as docs/media/opencode-panel.png, docs/media/opencode-settings.png and
docs/media/opencode-control.png so we can judge the change side by side.

- **The project panel.** I have to read to the end of a path to find the project name. The preset sits below
  it with up to four icons at the far end of its row. Bring `acme-web` and `backend` together at the top of
  **My setup**, keep the full path available and make it obvious how to switch presets. Leave a little space
  above **Catalog** so I can spot the boundary between my setup and everything the team offers.
- **The rows.** Expand **Active items → Skills**. By the time I reach `code-review`, indentation, empty slots,
  a tick and an icon have taken a good part of the line. Use a smaller step between levels and align names at
  the same level. Give the name and any problem first claim on the space. Let the source, counts and estimates
  take less. Keep the text still when actions appear.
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

## How to judge it

1. Compare the panel beside a chat at its usual width and as narrow as Desktop allows, in light and dark themes.
   Try a long path, two items with the same name from different repositories and an agent with two names.
   I can distinguish them without widening the panel. No control overlaps text or falls off the edge.
2. In `acme-web`, I can see that the previous version of `reviewer` still runs and that `lint` isn't connected.
   I can find **Show changes** and **Try again** without decoding a letter, a colour or a row of icons.
3. In `acme-api`, I add `debugging` temporarily, keep `trace-requests` and clear the rest. Before each choice
   I can tell which chats it affects. The skill stays active, the temporary count disappears and the menu and
   panel agree on the new estimate.
4. Start with empty Settings, add a repository, copy a team preset and find where to choose it for a project.
   Repeat with a failed sync. The reason and the way to retry stay together.
5. Do the same tasks with the keyboard. Focus stays visible, every action is reachable without hovering and a
   refresh leaves me typing in the chat. Check that long lists still scroll and **Reveal in Catalog** still works.

Use OpenCode's own controls and theme colours. Keep the existing rules for selection, temporary additions, review
and sync. Search and filtering stay in ideas.md. No changes to Cursor or the command line.

Show the proposed panel first, with real data at both widths, before carrying the design through the other views.
For the finished change, compare screenshots from the isolated Desktop run and update the pictures and instructions
in opencode/README.md where they changed.
