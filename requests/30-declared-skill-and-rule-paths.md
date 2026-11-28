# 30. Declared skill and rule paths

Raised on 2026-11-28 while reviewing the README's known limitations. Not designed yet.

## Request

When a plugin's `plugin.json` declares `skills` or `rules` paths, Cursor reads those paths instead of the default
`skills/` and `rules/` folders (measured on Cursor 3.31, see `docs/development.md`). Today the view always lists the
default folders and never reads the declared paths. So it can show skills or rules that Cursor does not load, and it
does not show the ones Cursor does load.

The view should show what Cursor loads: read the declared paths, and use the default folder only when no path is
declared. Checkboxes, partial copies, the update summary and the context cost estimate should follow the same rule.

## Open questions

- Re-check on the current Cursor that the default folder is ignored when a path is declared, before building on it.
- Partial copies: the declared paths have to be copied and kept in sync like the default folders.
- A declared path outside the plugin folder: refuse it the way the other writes refuse paths that leave the repository.
- Once done, update the README's known limitations and `docs/development.md` (the custom path notes).
