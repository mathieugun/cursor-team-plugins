# Plan: 72. OpenCode, a tree like Cursor's

Request: `72-opencode-tree-view.md`. Branch: `request/72-opencode-tree-view` from `main`.

## Design

- `opencode/gui/tree.js`: `treeRows(state, { isOpen, isSyncing })`, the rows as plain data (depth, box, icon, name, detail, tone,
  letter, tooltip, actions). `opencode/gui/init.js` draws them with one function, for the settings page and the panel.
- `getState`: a plugin's `checked` and `indeterminate` come from the user's list, and `whole` says whether the plugin itself is
  chosen (the tooltip of a dash). `toggleItem` is unchanged: a click on a dash ticks the plugin, which clears what was left out.
- Folding is one map per window, shared by both places. Repositories start open and plugins folded, except those with a paused
  script.
- The panel asks for the state of its session's folder, the settings page for the app's own: what is loaded differs. Both are only
  marked stale by a change and read again when drawn.
- Actions are icon buttons with a name and a tooltip, so that they fit in a narrow panel. The same list makes the right-click menu.
- Keyboard: the list is one `focusGroup`. Up and Down between rows, Left and Right fold, Tab to the checkbox and the buttons.
- **Open as panel**: the session of the active tab, which OpenCode still gives while the settings cover it. No session: a message.
- OpenCode's own icons are enough: no `icons/` folder. `scripts/package-opencode.js` packs whatever is under `opencode/`.

## Tests

- `test/opencode-gui.test.js`: the rows, what a row says when the tick isn't what runs, each line of the checkbox table and a click
  on it with a real manager, folding shared by both places, menu, buttons, panel.
- `scripts/opencode-live-test.js`: the same in the real app, with a real pointer, keys, a session and a narrow window.
- By eye: light and dark themes, wide and narrow panel.
