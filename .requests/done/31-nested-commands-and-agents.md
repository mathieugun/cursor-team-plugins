# 31. Commands and agents in subfolders

Raised on 2026-11-28 while reviewing the README's known limitations.

## Request

Cursor loads commands and agents in subfolders of `commands/` and `agents/` (recursively, measured on Cursor 3.31).
The catalog lists only the top level (`filesWithExt` in `lib/catalog.js`). So those files reach the agent with no row
in the view, cannot be unticked, and are missing from the context cost estimate.

List them as items with their relative path, so a teammate can see and untick them like top-level files, and so the
selection and the cost cover them. Ids of top-level files do not change.

## Design decision

- Use flat rows labeled with the path relative to `commands/` or `agents/`, without the extension. Keep the full
  relative filename in the ID. Rename changes the filename in its folder. Scaffolding and sharing give new files
  a top-level destination.
- Keep the per-chat cost as it is. Estimate the instruction size of each command or agent in its own tooltip when
  it runs. The plugin's tooltip keeps the per-chat cost.
