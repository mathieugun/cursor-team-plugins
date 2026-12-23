# 03. No symbolic links in team plugins

**Decision (2026-12-23).** The plugins of a team repository are made of ordinary files and folders, in Cursor and OpenCode. A link in
one of them is an error for its repository, even when it points inside the same plugin. The error names the repository and the path.

**Status.** Done in 79-refuse-team-symlinks.md. 78-opencode-local-clones.md uses the same check for its local clones.

The guide for every choice here is what is easiest to build and maintain: nobody uses links in a team repository today.

## What the rule covers

- **Where**: the folder of each plugin the repository lists, ticked or not, the folders that lead to it, and `marketplace.json`. A link
  elsewhere, such as `CLAUDE.md` to `AGENTS.md` at the root, is fine. In a repository that is itself one plugin, the root is that
  plugin's folder.
- **Which repositories**: managed ones, local clones and drafts. A draft is a team plugin being written, read and copied by the same code.
- **In Git**: a tracked link, broken or not (mode `120000`). The mode counts also where Git writes the link as a text file
  (`core.symlinks=false`, usual on Windows).
- **On disk**: a link or a Windows junction, tracked or not. Folders named exactly `.git`, `node_modules`, `__pycache__`, `.venv` or `venv`
  are skipped: `npm install` and Python environments make links there. Such a name that is
  itself a link is an error, except `.git`. Other names that start with a dot are checked, as the catalog
  loads some of them (`.mcp.json`, `rules/.name.mdc`).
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
