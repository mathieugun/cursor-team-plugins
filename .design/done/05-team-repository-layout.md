# 05. A team repository for Cursor and OpenCode

**Decision.** New team repositories put shared content at the root of each plugin and give each host its
own folder. Keep reading and editing existing Cursor repositories in place. See 107-opencode-without-cursor-counterpart.md.

## What an author writes

An OpenCode team needs one catalog and its actual files. This example uses .team-plugins/marketplace.json.

```json
{
  "name": "team-agents",
  "plugins": [
    { "name": "engineering", "source": "./engineering" },
    { "name": "web", "source": "./web" }
  ]
}
```

```text
team-agents/
  .team-plugins/marketplace.json
  engineering/
    skills/quick-review/SKILL.md
    opencode/agents/diagnostic.md
    opencode/agents/reviewer.md
  web/
    opencode/agents/web.md
    opencode/agents/verify.md
    opencode/mcp.json
```

No Cursor files, conversion records or per-item lists. Adding a plugin for both editors is just another entry in
the same marketplace. A plugin can have any subset of these files.

```text
review/
  skills/code-review/SKILL.md
  commands/review-pr.md
  rules/style.mdc
  scripts/check.py
  cursor/
    agents/reviewer.md
    hooks/hooks.json
    mcp.json
  opencode/
    agents/reviewer.md
    agents/diagnostic.md
    mcp.json
    converted.json
```

Each host still decides which shared content it can load. For example, OpenCode takes always-on rules.
A team can use either host alone. Adding the first file for the other host changes no repository setting.

## How to tell the layouts apart

Use one explicit choice for the whole repository. Looking for a folder named `cursor` in each plugin would
reinterpret an ordinary folder in an existing repository, and deleting the last Cursor item could change the layout.

| Repository | How plugins are found | Cursor files relative to the plugin |
| --- | --- | --- |
| Neutral | .team-plugins/marketplace.json lists the plugins | cursor/agents/, cursor/hooks/, cursor/mcp.json or cursor/.mcp.json |
| Existing Cursor | .cursor-plugin/marketplace.json or today's scan for .cursor-plugin/plugin.json | agents/, hooks/, mcp.json or .mcp.json, including today's declared paths |

The neutral catalog uses the existing name, plugin sources, metadata.pluginRoot, teamPresets and renamed.
An explicit list makes a plugin's folder unambiguous even if it holds only one agent. A separate manifest for
each plugin is unnecessary. Keep the existing rules for resolving a source inside the repository.

If both marketplaces exist, report the two paths and ask the author to choose one. An unreadable or malformed
neutral catalog is an error. Never fall back to a scan on that error. Apply the same rule to a Git tree, a managed
checkout and a local clone, including the link checks in 03-team-repository-symlinks.md.

Creating a new repository uses the neutral layout. Adding, sharing, moving, renaming or converting an item in an
existing repository, and writing a preset, respect the layout of the destination. No automatic migration or
second copy of the marketplace. An older extension can keep using an existing repository. Everyone needs a
release that understands the neutral catalog before the team switches to it.

## One catalog, two views

Resolve the layout once in lib/ and carry it through each read, including a single plugin read from a snapshot
without its parent marketplace. Keep the repository path of every file for Git, history, reviews and edits. The
path an editor sees can be different. Both hosts use the same discovery and validation rules (02-shared-code.md).

Validate team presets against the complete catalog. Each editor takes only the items it can use. An OpenCode
plugin with a shared skill contributes that skill to Cursor. A plugin with no Cursor content needs no registration
or empty selectable row there. An absent counterpart alone is never a reason to run a different item.

For neutral repositories, use the host folder in the IDs of host-specific items. A team preset can name
`review/cursor/mcp/lint` or `review/opencode/mcp/lint` independently. Naming `review` takes the whole plugin
as each host sees it. A shared item such as `review/skills/code-review` has the same ID in both. The usual
repository prefix still applies in personal selections. Converting an agent or changing its conversion status
leaves its OpenCode ID alone. Include the host in the checks for following a rename in lib/repos.js.

## What reaches Cursor

Cursor registers a folder. A neutral source folder is never registered directly, even for a fully ticked local
clone. Reuse the editable copy and its reconciliation rules (01-plugin-publication.md). Map just the Cursor
component paths, leaving shared files in place.

| Source in the neutral plugin | Path in the registered copy |
| --- | --- |
| skills/code-review/SKILL.md | skills/code-review/SKILL.md |
| scripts/check.py | scripts/check.py |
| cursor/agents/reviewer.md | agents/reviewer.md |
| cursor/hooks/hooks.json | hooks/hooks.json |
| cursor/mcp.json | mcp.json |
| cursor/.mcp.json | .mcp.json |
| opencode/ | left out |

Apply the inverse mapping to edits, creations, renames, deletions and conflict resolution. If a user creates
`agents/new.md` in the copy, the source is `cursor/agents/new.md`. A generated host manifest, if needed,
belongs only to the copy. A filtered MCP file or suppressed hook keeps today's protections for edits to a generated
file. Keep the Git path for the approval and show the actual source path in a diff.

Reserve the root destinations in a neutral source. Refuse an ambiguous source before registration, including
case and Unicode collisions and a manifest that could introduce another set of components. A root-only
`mcp.json` in a neutral plugin is a layout error even if `cursor/mcp.json` is absent.

Keep the direct-registration and copy rules for existing Cursor repositories. A copy left by another window or
branch can have pending edits. Never apply the inverse mapping for a different layout to them. Exercise that
case with a real edit before shipping.

## What reaches OpenCode

Read the shared items and opencode/ directly, in a local clone or from a published snapshot. Keep the snapshot
and review rules of 01-plugin-publication.md. Native agents retain their file contents, including permissions,
mode and steps. Keep the strict parser and the checks for links, executable files, ambiguous names and disabled
items. Read servers one entry at a time. An agent update can keep the previously accepted file running. A
paused server stays stopped. Local clones continue to load in place without pausing.

## Native or converted

The maintainer confirmed that teams use only the Cursor layout so far. We can replace the earlier hybrid
convention. There is no need to migrate a team's old hybrid repository or to keep two meanings of converted.json.

Only an explicit entry in opencode/converted.json relates an OpenCode item to a Cursor source. Agent records
use the relative Cursor agent path, including its extension. Server records use the server name.

| OpenCode content | Record | Cursor source | Result |
| --- | --- | --- | --- |
| Present | None | Either | Native, including a same-named independent item |
| Present | Present | Present | Converted or outdated, according to the source hash |
| Present | Present | Gone | Orphan, warned and left unloaded |
| Absent | Either | Present | Not converted |
| Absent | Either | Gone | Nothing to load |

A damaged record is an error. It cannot establish that an item is native. An unreadable source cannot prove
deletion. Check for ownership by the output path too, so a recorded conversion of reviewer.mdc still owns
opencode/agents/reviewer.md when reviewer.mdc disappears.

Converting a plugin skips native items and never offers to delete them. To replace one with a conversion,
explicitly convert its Cursor counterpart and confirm the replacement. Renaming or deleting a Cursor item
leaves an independent OpenCode item alone. A recorded conversion continues to follow a rename.

## Compatibility

The maintainer set the upgrade cutoff at **before 24 December 2026**. The last qualifying release of
the Cursor extension was v1.1.0 (15 December). Upgrades from v1.2.0 (27 December) and v2.x (31 December)
are outside the compatibility requirement. The team never deployed v2.x. Users must be able to upgrade
directly without installing an intermediate release.

Use the pre-cutoff settings and editable copies as the starting point for upgrade checks. Preserve the
one-time import of global selections and exclusions into Default, repository choices and branch pins.
Verify that approvals, paused changes and unsent edits survive. Check older data formats against the
retirements recorded in 04-simple-rules.md before assuming the current upgrade test covers them.

The cutoff applies to extension upgrades. Keep reading and writing the existing Cursor repository
layout regardless of the repository's age, with its IDs, team presets and rename records intact.
Moving a team to a different directory layout is separate from upgrading the extension.
A repository author who changes the file layout must be able to review the resulting changes to runnable
code. An equal display name never transfers approval between hosts.

90-one-repository-for-more-tools.md concerns external marketplace installers. Its draft assumes Cursor's
catalog and physical paths and will need revisiting if taken up.
