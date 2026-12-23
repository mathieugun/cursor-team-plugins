# 79. Refuse symbolic links in team plugins

Implements 03-team-repository-symlinks.md for Cursor and OpenCode. Comes before 78-opencode-local-clones.md, which uses the same check
when it reads a local clone in place.

It should leave **less code than before**: most of the work is removing what follows links today.

## What should happen

- A link in a plugin of a team repository is an error of that repository, with its path and what to do: replace the link with ordinary
  files. 03-team-repository-symlinks.md says where links are looked for and which folders are skipped.
- Its catalog is still read, and what was active stays active: "When there is a link" in 03-team-repository-symlinks.md. No new state, and
  no special case for an upgrade.
- **Commit and push**, Share, Move, Create team repository and the conversion of 73-convert-to-opencode.md refuse to put a link in a team
  plugin. A link in an older commit doesn't matter.
- Personal and project items and plugins installed in another way keep their behaviour.

## The check

One module in `lib/`, with two functions:

- the links on disk, by `lstat`, without following any. Enough for a session, which makes no Git call;
- the links in a commit, from `git ls-tree`, for a managed repository and before a push. It is the only one that sees a link written as
  a text file. The extension never pushes a local clone, so there that case shows once
  the commit reaches the managed clones.

A check that can't be done is an error too. Where they are called:

- after the catalog is read, before anything is copied, loaded or published;
- in `syncCopy` and `resolveConflict` (`lib/materialize.js`), before they write. Both can run later with a plugin read earlier, for managed
  repositories, local clones and drafts alike, and a folder replaced by a link since then would send the write elsewhere;
- before a push;
- never in `pauseCheck` (`extension.js`) or `lib/codeVersions.js`, so that a repair can arrive.

## What goes away

- `lib/materialize.js`: `listFiles` stops following links on the repository's side, as it already does on the copy's side.
  `outsideActions`, `outsideFolders` and what uses them go, `matchesDeclaredFile` included. A link met in a skipped folder is
  left out.
- `opencode/snapshots.js` and `opencode/manager.js`: `realRel`, the second name in `buildHeldLookup`, and the check of linked plugin
  folders.
- The tests of those behaviours, and their paragraphs in `docs/development.md` and `docs/code-shape.md`.
- `lib/catalog.js` also reads plugins from outside the team (`lib/outside.js`), so its link handling stays.

The plan checks each one for another use before removing it.

## Done when

- In both hosts, each of these is an error that names the path: a tracked link inside the plugin, one to the outside, a broken one, a
  linked plugin folder, a linked manifest, an untracked link added after loading, and a junction on Windows. The targets are untouched.
- A tracked link checked out as text is an error in a managed repository and refuses a push.
- No error for: `CLAUDE.md` linked to `AGENTS.md` at the root of a repository with plugins in folders, `node_modules/.bin`, `.venv`, `venv`.
- A linked `rules/.name.mdc` and a linked `.mcp.json` are errors too.
- A plugin folder replaced by a link after loading: an edit in its copy and a resolved conflict write nothing through it, for a managed
  repository, a local clone and a draft.
- A repository that has a link when the extension is upgraded, with no record of accepted versions yet, receives the commit that removes it.
- A local clone with a link still replaces the managed repository of the same name.
- With a link in an update, the previous copies and snapshot stay active, an edit in a Cursor copy is kept, and a second repository is
  updated. After the repair, everything is up to date without any action.
- A shared `scripts/` helper works with either skill ticked.
- Links outside team repositories behave as before (existing tests).
- `lib/materialize.js` and `opencode/snapshots.js` are shorter.
- `README.md`, `opencode/README.md`, `docs/development.md` and `docs/code-shape.md` are updated. The suite and both hosts' live scenarios
  pass.
