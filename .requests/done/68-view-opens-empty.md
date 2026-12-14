# 68. The Team Plugins view sometimes opens empty

From the user (2026-12-14, during the hand checks of 60-review-executable-updates.md):

> I reloaded the window, there is a bug where clicking team plugins on the bottom would open an empty UI, then switching to
> another tab (like the git view or the extension view) and switching back to team plugins would actually display the tree

The user had seen it before, in earlier versions.

## What should happen

Clicking **Team plugins** in the status bar opens the view with its repositories and plugins, the first time too and right
after `Developer: Reload Window`. While the extension is still starting, the view may say so, but the rows then appear by
themselves: the user never has to switch to another view and back.

The same for the other ways in: the icon of the view, **Show** in a notification, **Open view** and the commands that reveal a
row.

## What is known

- Seen in Cursor on Windows with one repository and two windows open, after a reload. Nobody has reproduced it on purpose yet.
- The status bar item runs `workbench.view.extension.teamPlugins` (`VIEW_COMMAND` in `extension.js`). The item and the two tree
  views (`teamPlugins.plugins`, `teamPlugins.outside`) are created in `activate`, which runs on `onStartupFinished`.
- The extension started normally after that reload: active in about 25 ms, the plugin registered about a second later. No error
  about the view in its log, nor in Cursor's `renderer.log`, `views.log` and `exthost.log`.
- Request 60 did not cause it: at that time, its changes did not touch how the view is created, filled or opened. Since then it
  makes the tree open its rows by itself (`PluginTree.showRowsSoon`, with `treeView.reveal`): check that this neither hides
  the bug nor makes it worse.

## Find the cause first

No fix before the cause is shown. The first question is which side fails:

- **The extension gives no rows**: `getChildren` is not called, or returns nothing because the repositories are not read yet
  (`descs` is empty until then) and no refresh follows.
- **Cursor doesn't draw the rows it has**: `getChildren` returned them while the view was empty.

Temporary log lines for `getChildren` (number of rows), `treeView.visible`, `onDidChangeVisibility` and each refresh tell them
apart. Also note what "empty" is: whether the headers **Plugins** and **Outside team plugins** are there.

- `scripts/live-test.js` can open the view early and repeatedly in an isolated Cursor; its hook has `viewVisible`, `toggles` and
  `tree`. `tree` calls `getChildren` itself, so it doesn't show what Cursor drew.
- What the window draws can't be read from outside: release builds of Cursor refuse `--remote-debugging-port`, on purpose. Don't
  work around it. A look by the user may be needed, with exact steps.

If the cause is in Cursor, say so, and only add a workaround that is shown to work.

## Limits

- The view must not come up by itself: nothing may open it that the user didn't click.
- The welcome text with no repository configured stays as it is.

## What was decided (2026-12-14)

The cause is in Cursor: after a reload its side bar restores the view before the extension's container exists, gives up, and
ignores later requests for the same view (`docs/code-shape.md`).

- Repaired on a click only: the status bar item, the notifications, the walkthrough, the commands that open the view and the new
  **Team Plugins: Open view** go through `lib/openView.js`. A blank view is drawn again through the Explorer, in about 0.7 s.
- Nothing repairs it at startup: it could bring Team Plugins over a view the user has just opened.
- The view's own icon can't repair it: the extension isn't told about that click. The README says what to do.

Checked by the user in their own window on 2026-12-15: after a reload, one click on **Team plugins** fills the blank panel.
