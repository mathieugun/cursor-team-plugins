# 107. An OpenCode repo without Cursor counterparts

**Target.** OpenCode only.

## Why

Extracting the OpenCode config out of `web-loader-mcp` (31 Dec 2026) means putting native OpenCode
agents in a team repository: `web` and `verify` from that repository's `opencode/agents/`, plus
`diagnostic`, `hypothesis-tester`, `implementer`, `plan-checker` and `reviewer`, which live only in
`~/.config/opencode/agents/`. None of them has a Cursor form.

Today `readVersions` in lib/openCode.js keys every OpenCode version on a Cursor child: agents are found
by walking the plugin's Cursor `agents/` children and looking for the matching `opencode/agents/<same
path>.md`, and servers by walking the Cursor `mcp.json` children and looking the name up in
`opencode/mcp.json` (lines 748–816). lib/catalog.js `addOpenCodeVersions` attaches the result to those
children only. A version with no Cursor item is reported as an orphan and is not loaded:

> The OpenCode version of the agent <name> has no Cursor item any more: OpenCode doesn't load it

The same for a server. `opencode/converted.json` is not the blocker: opencode/README.md already says it
is not needed for hand-written `opencode/` files, and an unrecorded version is only marked outdated,
still used. The blocker is that there is no Cursor child to attach the version to.

A Cursor stub does not fix it. `convertAgent` in lib/openCode.js preserves only `name`, `description`,
`model` and `readonly`, and always writes `mode: subagent`. The agents to be extracted are native
OpenCode: `web` and `verify` are `mode: primary`, `diagnostic` is `mode: all`, `reviewer` sets
`steps: 45`, and all carry long `permissions:` lists. Keeping a stub beside a hand-written real file
keeps two files in step for no benefit, and **Convert to OpenCode** would overwrite the real one with
the lossy form.

Skills, commands and `alwaysApply` rules need none of this: their `SKILL.md`, `.md` and `.mdc` files are
already shared as they are. Only agents and MCP servers go through the `opencode/` conversion, and only
they need the change.

## What to build

1. **Agents.** Discover `opencode/agents/**/*.md` independently of the plugin's Cursor `agents/`
   children. A file with a Cursor counterpart keeps today's behaviour exactly (converted / outdated /
   not-converted, `converted.json` record, **Convert to OpenCode**). A file without one is a native
   item: its own selectable row, published when ticked, loaded with its own `mode`, `permissions`,
   `steps` and other OpenCode fields as written. An invalid native file (`parseAgent` error, executable,
   misnamed) is shown as an error row and not loaded, as today.
2. **MCP servers.** Discover entries of `opencode/mcp.json` independently of the plugin's Cursor
   `mcp.json`. Same split: a name with a Cursor entry keeps today's behaviour; a name without one is a
   native server, selectable and published as written. A `disabled: true` native server is not loaded,
   as today.
3. **Pausing.** A native agent or server accepted by ticking (or by adding the repository) is the
   baseline. A later change to the native file pauses it the same way a changed converted version does:
   the accepted version runs, the new one waits for **Show changes** and **Accept**. First acceptance
   must not pause everything, and a native file must not be re-accepted after every sync.
4. **Local clones.** The same discovery applies when a repository is added as a local clone (read in
   place, opencode/localClones.js): a native agent edited in the clone loads without a sync, as a
   converted one does.
5. **Documentation.** opencode/README.md: the "What loads" table, the Agents and MCP servers sections,
   and "Converting an agent and a server" (say when conversion is needed and when a hand-written native
   file is the way). README.md only if a row or rule there states the counterpart requirement.

## To decide before the plan

- **Native, or deleted?** Today an `opencode/` file whose Cursor item was deleted is an orphan warning.
  If every counterpart-less file simply becomes native, a deletion stops warning and the stale file
  loads again. Decide how the two are told apart, for example: (a) no marker — counterpart-less means
  native, and the orphan warning goes away; (b) a marker in `opencode/converted.json` (an entry
  recording the file as native, with no source hash); (c) a declaration in `plugin.json`. Weigh that
  against the author's friction: (b) and (c) reintroduce a bookkeeping file for the case this request
  removes.
- **What the row says.** Native items have no "outdated" state (nothing to be outdated against). Decide
  the label and tooltip, and whether the tree shows them under the plugin with the same checkbox / dash
  rules as Cursor items.
- **Pausing keys.** Pausing today is keyed on the Cursor source hash and the server entry hash. Decide
  the key for a native file (its own text hash) and how the first tick and **Add repository** establish
  the baseline, so a native file changed while unticked is accepted when ticked, as today.
- **Item identity.** Native items need stable IDs for `enabled` / `excluded` in `team-plugins.json`
  (today `<repo>:<plugin>/agents/<path>` style, from the Cursor child). Decide the ID form and whether a
  native item that later gains a Cursor counterpart keeps its ID or is re-created.
- **Cursor-only users.** A team that only uses Cursor sees nothing new today for a plugin with no
  `opencode/` folder. Decide what a native-only plugin shows there (a faint row, nothing, or the same
  plugin row with no Cursor items), so it does not look broken.
- **Convert to OpenCode on a native file.** Decide whether the Cursor command refuses a plugin with
  native items, converts only the Cursor items, or is left alone. It must never silently replace a
  native file.
- **Skills inside a native plugin.** A native-only plugin may still hold `skills/` and `commands/`.
  Confirm they publish as today, independently of the agent / server discovery.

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

1. A fixture plugin with only `opencode/agents/auditor.md` (primary, with `permissions:` and
   `steps:`) and an `opencode/mcp.json` server, no Cursor `agents/` or `mcp.json`: both rows appear,
   ticking publishes and loads them, and the published agent text is byte-for-byte the file as written.
   Tests in `test/opencode-*.test.js` (or the nearest existing file) cover this, plus an invalid
   native agent and an invalid native server.
2. A native agent and a native server changed after acceptance pause and need **Accept**; ticking them
   (or adding the repository) accepts without pausing. A native file changed while unticked is
   accepted on ticking.
3. Every existing test passes unchanged, including the converted / outdated / not-converted flows,
   `converted.json` handling, and the orphan warning for the case the design keeps it in.
   `node --check extension.js` and the Biome lint pass.
4. The deletion case chosen under "To decide" is covered by a test and by the docs.
5. opencode/README.md describes native agents and servers where the "What loads" table and the
   Agents / MCP sections now describe only converted ones.

## Follow-on in web-loader-mcp

Once this lands, the extraction it unblocks: move `opencode/agents/web.md` and `verify.md` (and the
live-only `diagnostic`, `hypothesis-tester`, `implementer`, `plan-checker`, `reviewer` agents plus
the `quick-review` skill) into a team-plugin repository with no Cursor counterparts, reconcile the
live `web.md` with that repository's newer copy, then delete `web-loader-mcp`'s `opencode/` folder and
its install table in its README (lines 318–330). That follow-on is its own work; this request is only
the plugin support it depends on.
