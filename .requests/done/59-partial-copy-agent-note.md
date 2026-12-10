# 59: Tell agents where to edit a partially enabled plugin

From the user (2026-12-10):

> When I ask an agent to modify a skill from a partially activated plugin, it gets confused which file to edit, it
> sees that one is a virtual copy, then wants to edit the one from the git repo, how can we make it easier for the
> agent?

Cursor hands the agent the partial copy's path
(`<global storage>/.cursor/plugins/filtered/<name>-<hash>/<folder>/...`). The path looks like a copy, so the agent goes
looking for the "real" file in the managed clone. For ordinary files either place works: `syncCopy` keeps the copy and
the clone in step both ways, by content, within about a second while a window is open. Nothing next to the copy says
so, and there are real exceptions:

- an MCP file with some servers left out is generated in the copy and only goes repository -> copy;
- with hooks left out, the copy's hook files are generated (hooks stripped) and only go repository -> copy;
- the same file edited differently on both sides becomes a conflict (**Conflicts** in the view).

Decisions (2026-12-10):

- **A note beside each partial copy.** The extension writes `README.md` in the holder folder
  (`filtered/<name>-<hash>/`, the parent of the registered plugin folder). It is outside the registered folder, so
  Cursor never loads it and `syncCopy` never carries it to the clone. It says, in a few lines:
  - this folder is a partial copy of plugin `<name>` from repository `<repository>`, kept in sync both ways with
    `<clone plugin folder>` (absolute path);
  - edit a file in one place only, either one; the change reaches the other side within about a second;
  - the files generated in this copy, by their path in the plugin (the filtered MCP files, the hook files when hooks
    are left out): edit those in the clone, an edit here is overwritten;
  - commits and pushes happen from the clone (the Team Plugins view: **Local changes**, **Commit and push**).
  The note is written when the copy is built and rewritten at a sync when its text would change (the generated files
  can change with the repository). An unchanged note is not rewritten.
- **The sync record points to the source.** `.team-plugins-sync.json` (same folder) gains `source` (the clone plugin
  folder, absolute) and a one-line `note` pointing to `README.md`. Older records without them still read as today.
- No skill or rule shipped by the extension for now: it would show in Cursor's plugin list and cost context in every
  chat. Reconsider only if agents still hesitate with the note in place.
- Nothing is written inside the registered plugin folder: a file there would sync back into the repository.

Done when: a partial copy's holder folder holds the note with the right plugin, repository, clone path and generated
files; the note never reaches the clone; the sync record carries `source`; README (one line on what an agent sees),
`docs/code-shape.md` and `docs/development.md` say what they need to.
