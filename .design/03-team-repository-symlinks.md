# 03. No symbolic links in team plugins

**Decision (2026-12-23).** The plugins of a team repository are made of ordinary files and folders, in Cursor and OpenCode. A link in
one of them is an error for its repository, even when it points inside the same plugin. The error names the repository and the path.

**Status.** Done in 79-refuse-team-symlinks.md. 78-opencode-local-clones.md uses the same check for its local clones. Reviewed on
2026-12-24, before the first release with the rule: "Questions already answered" below.

The guide for every choice here is what is easiest to build and maintain: nobody uses links in a team repository today.

## What the rule covers

- **Where**: the folder of each plugin the repository lists, ticked or not, the folders that lead to it, and `marketplace.json`. A link
  elsewhere, such as `CLAUDE.md` to `AGENTS.md` at the root, is fine. In a repository that is itself one plugin, the root is that
  plugin's folder.
- **Which repositories**: managed ones, local clones and drafts. A draft is a team plugin being written, read and copied by the same code.
- **In Git**: a tracked link, broken or not (mode `120000`). The mode counts also where Git writes the link as a text file
  (`core.symlinks=false`, usual on Windows).
- **On disk**: a link or a Windows junction, tracked or not. Folders named exactly `.git`, `node_modules`, `__pycache__`, `.venv`, `venv`
  or `.direnv` are skipped: `npm install`, Python environments and direnv make links there. In a local clone and the drafts, so is a
  folder that can be neither listed nor entered. A skipped name that is itself a link is an error, except `.git`. Other names that start
  with a dot are checked, as the catalog loads some of them (`.mcp.json`, `rules/.name.mdc`).
- **A skill in a folder with a skipped name** (a `SKILL.md` directly in it) is refused in the same way, linked or not. The extension gives
  neither a skill nor a plugin such a name.
- **Not covered**: personal and project skills and rules, and plugins installed in another way. Links there work as today.

Whether the user's folder is safe from Git and cleanups is another question: see 78-opencode-local-clones.md.

## Why

Following links needs separate decisions about discovery, copying and which path owns an edit or a paused script. Git records a
script under its real path, and a skill can reach it by another. A checkout also looks different on a machine without links.

The useful case is a helper shared by two skills. Keep it at the root of their plugin:

```text
review/
  scripts/analyze.py
  skills/code-review/SKILL.md
  skills/security-review/SKILL.md
```

Both skills name `../../scripts/analyze.py`, relative to their folder. The helper is there when either skill is ticked, and has one path
for reviewing updates. The same goes for templates and references.

## When there is a link

- One check in `lib/` for both hosts, as in 02-shared-code.md. It never follows, replaces or repairs a link.
- **The catalog is still read. What stops is copying, loading, publishing and pushing.** So the repository keeps its name, and a local
  clone still replaces the managed repository of the same name. Rejecting the catalog would bring that one back, with the same ticks.
- What is active stays active, ticks and edits are kept, other repositories go on, and the next refresh checks again. In Cursor, the
  link is a problem of the repository's copies (`plan.problem` in `extension.js`), which keeps those that run. In OpenCode, the
  previous snapshot is kept (`keepPrevious`). A plugin of a local clone read in
  place has nothing to fall back on and isn't loaded; one that Cursor runs from a partial copy stays on that copy.
- Nothing is special for a repository that had links before the upgrade: it gets the same error.
- **The sync itself isn't refused**, nor the check of what an update would pause, which reads the current and the new commit. Refusing
  there could block the very commit that removes the link.

## Questions already answered (2026-12-24)

How the code does it is in `docs/code-shape.md`, "Symbolic links in a team plugin".

**Should `CLAUDE.md` linked to `AGENTS.md` be accepted at the root of a plugin?** No. At the root of a repository with plugins in folders
it is accepted already. In a plugin's folder the file has hardly any use: it isn't plugin content, so the team doesn't get it by
installing the plugin. In a repository that is itself one plugin it has one, for the people who edit the repository, but that layout is
rare, and `CLAUDE.md` can be an ordinary file with the line `@AGENTS.md`. Accepting any link at a plugin's root would also accept a linked
`skills/` or `mcp.json`.

**Why not ignore the links that git ignores?** An OpenCode session never runs git in a local clone (78-opencode-local-clones.md), and both
hosts must agree. An ignored link, such as Nix's `result`, is an error like any other.

**Can a Python environment have another name than `.venv` or `venv`?** No: its links are errors, as in any other folder. For a day, a
local clone recognised one under any name by its `pyvenv.cfg`. Three reviews in a row found a link that this let through: a `SKILL.md`
beside the file, then `skills/bin`, then the same in a folder that `plugin.json` declares. Each fix added a case, for a problem that
nobody had reported. A fixed list of names has no such cases. Whoever has an `env` in a plugin makes it again as `.venv`, or outside the plugin.

**Why skip only a folder that can't be entered?** In one that can, a file is opened by its name without a listing, so a host loads it.

**What happens to the links in `node_modules`?** They are no error, and a copy leaves them out, so the commands of `node_modules/.bin` and pnpm's
packages are missing there. Version 1.1.0 copied the files they lead to. Accepted, and in the README: no team is known to ship
`node_modules` in a plugin.

**Can a skill be in a folder with a skipped name (`skills/venv/SKILL.md`)?** No. It is refused like a link, whether its file is one or
not: an error of its repository, in both hosts, on disk and in what is pushed. The extension also refuses the name for a skill that it
creates, renames or shares, or for a plugin (`itemNameError`), and a skill to share or import that holds such a one (`examples/venv/SKILL.md`), as the
whole repository would be refused afterwards.

Nothing below such a folder is checked, so a linked `SKILL.md` there went unseen, and OpenCode loaded it from a local clone. What came
of it depended on the host and on whether the plugin ran from a copy. First we only wrote in the README not to use these names, but that
took a table to explain. One rule for the name is easier to understand, and no team is known to use one. The cost: a repository that has
such a skill gets no update until the folder is renamed. Not done:

- *Never listing such a skill.* Cursor finds the skills of a plugin folder by itself: it could load one that has no row, which the user
  can't see or untick.
- *Checking the file of every item listed, wherever it is.* More code, and one more case to explain.
