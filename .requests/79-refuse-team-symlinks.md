# 79. Refuse symbolic links in team repositories

Implements 03-team-repository-symlinks.md for Cursor and OpenCode. Comes before 78-opencode-local-clones.md,
which uses the same check when reading a local clone in place.

## What should happen

- Reject a team repository containing a Git symlink, including internal links and links outside a ticked plugin.
  Also reject symlinks and Windows junctions encountered in working-tree plugin content, including untracked files.
  Show the repository and relative path, with advice to replace the link with ordinary content.
- Check before reading through a link, registering a plugin, copying files in either direction or publishing them.
  Keep the selection and pending edits. A failure in one repository leaves the others usable. Follow the recovery
  rule in 03-team-repository-symlinks.md.
- Refuse to push a tree containing a link. Allow the maintainer to remove the link, commit the repair and sync again.
  A link in an older commit must not block a repaired tree.
- Keep personal and project discovery, independently installed plugins and drafts working as today. Check what
  enters a team repository through Share, Move or Create team repository.

## Shared code

Put the rule in `lib/` and its tests in `test/`. As in 02-shared-code.md, both hosts use the same decision.
Keep the team check separate from readers
also used for outside plugins. Review `lib/catalog.js`, `lib/materialize.js`, `lib/codeVersions.js` and
`opencode/snapshots.js` together. Existing tests deliberately follow some links.

Check Git mode `120000` in the tree being consumed or pushed, including when `core.symlinks=false`. Inspect
working-tree entries without following links. A failed check must surface an error. Recheck when the checkout
or files change. Keep read-only sessions free of Git calls. The plan must say what can be verified from disk
alone for local folders without Git metadata and for checkouts that materialize links as text.

## Done when

- Both hosts reject a tracked internal link, an external link, a broken link and a linked plugin directory.
  Tests include a Git link checked out as text, an untracked link introduced after loading, a junction on Windows,
  a linked manifest and a script reached by a link. No target is read through the link or modified.
- Tests cover an existing checkout on upgrade, a refused update, a refused push, repair, an unaffected second
  repository and outstanding edits in a Cursor copy. A shared `scripts/` helper works with either skill selected.
- Tests preserve the existing behaviour of links outside team repositories. Request 78 covers OpenCode's new
  local-clone reader in Desktop and the CLI.
- If 76-opencode-update-notices.md landed first, test its seen record and notices across rejection and repair.
- Update `README.md`, `opencode/README.md`, `docs/development.md` and `docs/code-shape.md` with the compatibility
  change, check boundaries and migration example. Run the suite and both hosts' live scenarios.
