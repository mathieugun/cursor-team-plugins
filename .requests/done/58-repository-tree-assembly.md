# 58. Extract repository tree assembly into the tree model

Implement `04-architecture.md` #1. `PluginTree.getChildren` in `extension.js` currently assembles repository
rows from repository status, conflicts, local changes, plugin selections, and update summaries. The existing
tests for `lib/treeModel.js` exercise the individual row builders. Move the assembly into that module so the
complete tree can be tested with plain objects through the existing Node suite.

## Expected outcome

- Reuse the existing row builders. Build the tree from resolved repository and catalog data, selection state,
  conflicts, and update summaries. Keep VS Code state lookup, reads of recorded default branches, decoration
  updates, and node and parent indexing in `extension.js`.
- Preserve the current root and child order. The missing and unlocated repository rows come before configured
  repositories when displayed. A repository's conflict and local changes groups come before its plugins. Keep
  the current empty-view behavior, the rule for hiding empty drafts, and the repository rows for duplicate and
  shadowed entries.
- Use the repository's catalog name to scope update marks, last-change metadata, and skill-file marks to its own
  plugin and item IDs. Preserve repository counts, catalog problem summaries, and the plugin and file rows used
  for project decorations.
- Keep the `sync-error:<key>` fallback for an error or offline result when the repository has no plugin rows.
  Preserve the existing repository status and tree IDs, including those used by reveal, menus, and commands.

## Acceptance

- Add focused tests in `test/treeModel.test.js` for root and child ordering, empty drafts and drafts with conflicts,
  and repositories whose plugins are hidden. Cover both the presence of the sync-error row when there are no
  plugin rows and its absence when plugins are already shown.
- With the same plugin and skill names in two repositories, verify that each repository's update marks,
  last-change metadata, and skill-file marks reach only its own rows. Check that the input summaries retain their
  repository-relative IDs.
- Run `node --check extension.js`, `node scripts/test.js`, and the repository lint. Run the existing isolated
  Cursor `selection` and `updates` scenarios to check integration with the extension's tree provider.
