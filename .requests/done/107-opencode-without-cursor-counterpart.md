# 107. A shared repository layout and native OpenCode agents and servers

**Status.** Done on 2026-12-31, with results in 107-opencode-without-cursor-counterpart.plan.md.

**Target.** Cursor and OpenCode. See 05-team-repository-layout.md for the decision, examples and mapping.

## Why

Extracting the OpenCode config out of `web-loader-mcp` (31 Dec 2026) means putting native OpenCode
agents in a team repository: `web` and `verify` from that repository's `opencode/agents/`, plus
`diagnostic`, `hypothesis-tester`, `implementer`, `plan-checker` and `reviewer`, which live only in
`~/.config/opencode/agents/`. None of them has a Cursor form.

Today lib/openCode.js and lib/catalog.js attach OpenCode versions to Cursor children. Without a Cursor
child an agent or server is an orphan. A stub would force an author to maintain two files and put the native
one at risk during conversion. The native agents use primary and all modes, steps and permission lists that
a conversion from Cursor cannot reproduce.

Existing teams have Cursor repositories. The maintainer confirmed that nobody else has had access to the
OpenCode work. Support existing Cursor repositories in place. We can replace the earlier hybrid convention.

**Upgrade scope.** Support direct upgrades from Cursor extension releases before 24 December 2026,
through v1.1.0 (15 December). No upgrade support is required from v1.2.0 (27 December) or v2.x
(31 December). The team never deployed v2.x. The cutoff does not limit which Cursor repositories can be read.

## What to build

1. **Discovery.** Use .team-plugins/marketplace.json for new repositories. Its plugin list is sufficient
   without per-plugin manifests. Put skills, commands, rules and shared helpers at the plugin root, Cursor
   agents, hooks and MCP files under cursor/, and OpenCode agents and servers under opencode/. Either
   host folder can be absent. Keep existing Cursor marketplace discovery, folder scans and custom paths.
   Diagnose competing catalogs, broken neutral metadata, links and ambiguous published paths early.
2. **Catalog.** Share the layout and item decisions in lib/ across the working tree, Git trees, snapshots
   and local clones. Preserve the existing repository names and IDs for Cursor teams. Resolve team presets
   against the whole repository and show each editor its own items and the applicable shared ones.
3. **Cursor.** Register a normal editable plugin copy of a neutral plugin, even for a fully selected local
   clone. Keep shared paths and translate Cursor paths both ways, including new files and conflicts. Keep
   selection, hook and server filtering, update marks and code review tied to the right source. Authoring,
   renames, presets and conversion must read and write the chosen layout. Keep existing copies and local
   registration behavior for existing Cursor repositories.
4. **OpenCode.** Discover opencode/agents/**/*.md and entries of opencode/mcp.json independently. Give
   native items ordinary selectable rows, with no outdated warning. Keep the existing parser, filename and
   executable checks. Invalid items show an error and disabled ones stay off. Local edits load in place.
5. **Conversion.** Only a record in opencode/converted.json establishes a relationship. A same-named
   native item stays independent. Keep converted, outdated and orphan handling for recorded items.
   Never overwrite or offer to clean up a native item during whole-plugin conversion.
6. **Review.** Reuse the OpenCode agent key (file and normalized text) and server key (file, name and
   entry). A native agent's history needs no Cursor source. Adding the repository establishes the baseline.
   A tick accepts changes made while off, respecting items already active elsewhere. An update from a
   teammate waits for **Show changes** and **Accept**. The previously accepted agent can run while
   waiting. A paused server stops.
7. **Documentation.** Update README.md and opencode/README.md with the layouts, what loads in each
   editor, conversion and deletion examples, and which versions understand a neutral repository. Record
   the mapping and upgrade constraints in docs/code-shape.md and docs/development.md.

## Out of scope

- OpenCode plugins (`plugins/*.ts`, such as `web-tools.ts` or `opencode-single-slot`): the team plugin
  still does not carry them. That is a separate decision, not part of this request.
- `opencode.json`, providers, `default_agent` and other host config: machine-local, outside team
  repositories.
- The `web` MCP server's host and key path: whether it stays in the local `opencode.json` or moves into
  `opencode/mcp.json` with `${env:...}` variables is decided when `web-loader-mcp`'s `opencode/`
  folder is extracted, not here.
- Changing the conversion itself (`convertAgent` / `convertServer`) beyond what the native split forces.

## Acceptance

1. Existing Cursor fixtures work unchanged with and without a marketplace. Check custom paths, IDs,
   team presets and renames. Opening an existing repository creates no neutral files. Adding an ordinary
   cursor/ folder there does not change discovery. Test a direct upgrade from v1.1.0 and cover distinct
   earlier formats within the cutoff. Verify that global selections and exclusions import once, branch
   pins survive, paused code stays paused and a pending edit in a working copy is recoverable.
2. An OpenCode-only fixture has no .cursor-plugin folder, Cursor items or conversion record. Ticking its
   primary auditor and server loads both. The published agent file is byte-for-byte identical, including
   permissions and steps. Cover invalid, executable, misnamed and disabled items and a local edit.
3. In a neutral hybrid fixture, both hosts get their compatible shared items. Select independent agents
   and servers with the same names without crossing host boundaries. A team preset can select either.
   Deleting a Cursor source orphans only its recorded conversion. Renaming, converting and removing
   orphans preserve independent native files and server entries.
4. Verify acceptance on add, first tick, re-tick, ordinary sync and an update while active. Change one
   server in a multi-server file. Only that entry waits. Verify **Show changes**, **Accept** and a restart.
5. Exercise a managed and a local neutral plugin in Cursor. Check full and partial selections, hooks,
   filtered MCP files, creating and editing an agent in the copy, a conflict, and a branch switch with
   an unsent edit. No write lands at the wrong source or in opencode/. Verify the actual registered
   paths and what Cursor loads in an isolated live test.
6. Reject ambiguous sources, competing marketplaces, unreadable neutral metadata and forbidden links
   in both hosts. Check the incoming Git tree as well as local files. Keep the last safe publication.
7. Keep existing Cursor compatibility tests. Update the hybrid tests whose assumptions changed, keeping
   coverage of recorded conversions and orphans. Run the Node suite, syntax check, Biome and relevant
   live scenarios for both hosts.

## Follow-on in web-loader-mcp

Once this lands, the extraction it unblocks: move `opencode/agents/web.md` and `verify.md` (and the
live-only `diagnostic`, `hypothesis-tester`, `implementer`, `plan-checker`, `reviewer` agents plus
the `quick-review` skill) into a team-plugin repository with no Cursor counterparts, reconcile the
live `web.md` with that repository's newer copy, then delete `web-loader-mcp`'s `opencode/` folder and
its install table in its README (lines 318–330). That follow-on is its own work; this request is only
the plugin support it depends on.
