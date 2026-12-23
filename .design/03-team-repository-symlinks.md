# 03. No symbolic links in team repositories

**Decision (2026-12-23).** Cursor and OpenCode require ordinary files and directories in a team plugin repository.
This applies to managed checkouts and to the user's own local clones. A link fails the repository check even if its
target stays inside the same plugin. Report the repository and the offending path so the maintainer can fix it.

**Status.** Decided, pending implementation in 79-refuse-team-symlinks.md, before 78-opencode-local-clones.md
adds local clones to OpenCode.

## What the rule covers

- Every symbolic link in the Git tree, including a broken link, a link to a directory and a link outside the
  selected plugins. Git records a link with mode `120000`. The mode still matters on a checkout where Git writes
  the target as an ordinary text file. Check the mode when consuming or publishing a Git tree. A session reading
  only local files can detect links on disk but cannot distinguish such a text file from any other.
- Links present only on disk in team plugin content, including uncommitted links and Windows junctions. A local
  edit can reach the agent before anyone commits it. Check the files and directories the extension uses, including
  manifests and supporting files. Leave Git's own metadata alone.
- The rule ends at the team repository. People can still link personal or project skills, rules and independently
  installed plugins wherever their tool allows it. Discovery and sharing from those sources keep their existing
  behaviour. Files added to a team repository must satisfy the team rule.

The path used to reach a checkout and the location of extension storage are separate questions. For example, a
perfectly ordinary Git tree can be sitting in a folder that OpenCode cleans up. Request 78 still has to protect
that folder. Checking the Git tree alone cannot establish that it is safe to sync or delete a directory.

## Why

Supporting links requires separate decisions about discovery, copying and which path owns an edit or a paused
script. Git records the script at its target path. A skill can refer to it through a different
path. Cursor must reconcile edits through its copies and OpenCode must decide which version of the script to
publish. A checkout can also look different on a machine without symlink support.

The useful case is sharing one helper between skills. Keep it at the root of their plugin, outside either skill.

```text
review/
  scripts/analyze.py
  skills/code-review/SKILL.md
  skills/security-review/SKILL.md
```

Both skills can refer to `../../scripts/analyze.py` relative to their own folder. The helper is available when
either skill is selected and has one path for reviewing updates. The same layout works for shared templates and
references. For several tools, point their manifests at the same ordinary files where supported, or generate
ordinary files for the layouts that differ.

## Failure and recovery

One shared check in `lib/` supplies the result to both hosts, as in 02-shared-code.md. Refuse the affected
repository as a unit. Never follow the link to repair it, replace it, or copy its target. Keep the user's files,
edits and selection. Other repositories continue working.

An invalid update cannot replace a previously verified, independent managed copy or snapshot. A local clone read
in place has no such fallback. Stop loading it while the link exists. Recheck after the maintainer replaces the
link with ordinary content. An older installation may already have followed links, so check existing repositories
on upgrade too.
