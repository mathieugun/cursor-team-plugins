# 46. Preserve the original files when Rename hits a write error

## Problem

In the test audit of 9a52266 on 2026-12-07, an injected short write to the second of a plugin's two MCP
configuration files reproduced data loss. Rename returned an error. It restored .mcp.json, which it had fully
rewritten first, but left mcp.json truncated. lib/rename.js registers a restore action only after the write
returns. A write that changes the destination and then throws has no restore action.

The same write-then-register order occurs when updating a moved item's frontmatter, a moved plugin's manifest,
and the marketplace file. The existing failure tests in test/rename.test.js largely reject invalid inputs before
the first write.

## Acceptance

- Add a regression that simulates a short write to mcp.json after successfully renaming a server in .mcp.json.
  The command reports an error, and both files retain their original bytes, including any comments and whitespace.
  Run it against the current code first to show that it catches the truncation.
- Inject failure while publishing the marketplace file during a plugin rename. After the failure the old folder
  and original manifest and marketplace bytes are present, and the proposed new folder is absent. Cover a failed
  frontmatter or manifest write after a move as well.
- Successful renames keep the current folder layout, JSONC behavior, and rename records. Check what happens when
  publishing or restoring a file fails so that the reported result describes the state the user can recover.

## Decisions (2026-12-07)

- Every file Rename rewrites is published through a temporary file beside it and a rename over it, so it holds either
  its old or its new bytes. Restores go the same way and put back the original bytes.
- A failed rename reports what it could not undo, with paths relative to the repository.
- The same publish helper also covers the two other in-place rewrites of an existing file found during the
  investigation: Add MCP server (`mcp.json`) and the marketplace entry written by New plugin and Move to a repository.
  Share's `SKILL.md` rewrite stays as it is: it only writes the fresh copy, which a failure deletes.
