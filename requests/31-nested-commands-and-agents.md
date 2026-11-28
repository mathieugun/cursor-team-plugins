# 31. Commands and agents in subfolders

Raised on 2026-11-28 while reviewing the README's known limitations. Not designed yet.

## Request

Cursor loads commands and agents in subfolders of `commands/` and `agents/` (recursively, measured on Cursor 3.31).
The catalog lists only the top level (`filesWithExt` in `lib/catalog.js`). So those files reach the agent with no row
in the view, cannot be unticked, and are missing from the context cost estimate.

List them as items with their relative path, so a teammate can see and untick them like top-level files, and so the
selection and the cost cover them. Ids of top-level files do not change.

## Open questions

- Id form: `<repository>:<plugin>/commands/<sub path>.md`. Check that the rename, the scaffold, the share-with-team
  copy and the partial copy handle a `/` in the name.
- View: flat rows, or a folder row per subfolder.
- Partial copies: a left-out nested file must be a file prefix of the copy, as a top-level one is. Check the
  nested-path case in `lib/materialize.js`.
- Once done, update the README's known limitations and `docs/development.md` (the subfolder note).
