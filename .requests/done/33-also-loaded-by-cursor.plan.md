# Plan for request 33

## Context

- Request 33-also-loaded-by-cursor.md. Workflow notes `.claude/implement.md`. Base `15e4f2f` on `main`.
- The maintainer approved the first-release scope after the Claude review and the Cursor probes. Version `0.9.3`
  follows the existing release convention.
- Entry points are the `teamPlugins` view contributions in `package.json`, activation and `doApply` in
  `extension.js`, the new pure inventory module `lib/outside.js`, and the existing `shareCommand` flow.

## Measured facts

- On 2026-11-29, Windows Node 24.22.1 ran the installed Cursor 3.32.10 IDE discovery factory (`9877.js`, module
  49877, with the `ide` surface and `project`/`user` sources from `5655.js`) twice on distinct Git workspace
  and fake-home fixtures. The bundled ripgrep was used. It loaded `.mdc` rules, root `AGENTS.md` as global, nested
  skill `group/x/SKILL.md` as `x` despite a different frontmatter name, and nested subagent `a/b.md` as its
  frontmatter name or the normalized leaf stem if `name` was absent. A subagent without frontmatter and a loose
  `.md` rule were skipped. All explicit workspace roots contributed. Opening a child alone found ancestor rules
  and `AGENTS.md`, while ancestor skills and agents were absent. Descendant `.cursor` roots contributed rules and
  skills in the Git fixture, while a descendant agents root needed to be an explicit workspace root. The isolated
  user provider omitted `~/.cursor/rules` and loaded the control skill and agent. The rule appeared through ancestor
  traversal when the project was beneath the fake home.
- A follow-up native loader probe twice returned `.cursor/skills/SKILL.md` as a skill called `skills`, next to a
  nested skill. The loose subagent extension check folds case. The default plugin subagent check is case-sensitive.
- The actual loose, plugin and merged skill loaders (`4846.js`, modules 34846 and 72467, fixture registry adapter)
  kept a linked skill and the team plugin skill at distinct logical paths with the same real file. This tested two
  different names in the catalog. Chat inclusion and precedence were outside the probe.
- Node ran the installed workbench's command discovery and publishing methods with filesystem and URI adapters.
  The nested `.md` displayed as `category/nested-command` in a single folder and `Fixture One/category/nested-command`
  in multi-root. The other workspace folder and personal directory contributed. The `.mdc` control was absent. A
  refresh published changed content. Agent-exec source uses the leaf filename for plugin commands, and the
  workbench display-name helper strips `.md`, `.txt` and `.mcp`. Native loose
  rules use the `.mdc` basename. The workbench source wires command changes to Refresh; agent-exec watches rules,
  skills and subagents. Two trials of the native rule and skill services with injected file events reread edited
  files and noticed additions and removals. The watcher scope is narrower for ancestors and descendant roots.
- In a live signed-out, isolated Cursor window with a fake home and two workspace roots, renaming each of three
  MCP entries was picked up in about 0.1 seconds. Two project entries sharing a name with the personal entry
  got three scoped identifiers. Editing the personal entry's arguments under the same key produced the new fixture
  tool. Project entries were observed as configured and disconnected. The installed file parser accepts JSONC and
  reads the `mcpServers` object. Runtime enablement combines internal disabled and policy state in the workbench.
- Bundled path getters run with distinct UI and remote home adapters selected the UI home for personal commands
  and the remote environment home for MCP. Agent-exec `os.homedir()` feeds the personal skill and agent loaders.
  Read-only SSH inspection confirmed the same skill and agent wiring on the Linux host's installed 3.32.4 and
  3.31.15 builds. Live Remote-SSH discovery in 3.32.10 and prompt precedence are unverified.
- `share.projectItems` in a scratch fixture skipped nested skills, commands and agents and accepted a loose `.mdc`
  command. `newRepo.scanSource` intentionally skips personal rules and scans content for import. The existing
  Share path checks and Explorer menu agree on the old patterns. Leave those entry points alone.
- Baseline `python -B scripts/live_check.py test --host gnosis` passed on Windows (582 passed, 2 skipped) and Linux
  (564 passed, 20 skipped). `node --check extension.js`, Biome and the 12 Python tests passed. `startup`,
  `contribute` and `create-repo` also passed in isolated Cursor against a clean archive of the baseline.

## Design

### Discovery and presentation

- Contribute `teamPlugins.outside` after `teamPlugins.plugins` in the same container, named **Outside team plugins**
  with `visibility: collapsed`. Use its own tree provider and **Refresh** title action. Keep the view present in
  empty and unconfigured windows. The editor owns collapse and visibility persistence.
- Scan each open file-backed workspace folder. Label a single root **Project**, or label each root by its workspace
  folder name in multi-root. Add **Personal** after the project groups. Show each kind under its source in order
  Rules, Skills, Commands, Subagents, MCP servers. Omit empty kind groups. Expand source groups by default and
  collapse kind groups. Source IDs use the root identity, with kind and relative path (and MCP server key) in row
  IDs. Equal names in different sources and distinct lexical aliases keep distinct IDs. Order rows by path and key,
  and show the path in the row and its tooltip.
- At a project root, scan `AGENTS.md`, `.cursor/rules` recursively for case-sensitive `.mdc`, `.cursor/skills`
  recursively for `SKILL.md`, `.cursor/commands` recursively for lowercase `.md` and `.txt`, `.cursor/agents`
  recursively for `.md`, `.mdc` and `.markdown` case-insensitively, and `.cursor/mcp.json`. Apply the command
  and subagent loaders' directory depth limit of ten. Skip empty/whitespace-only commands and subagents without
  a frontmatter block and body. Use `AGENTS.md` as the label and **Always** as its trigger. For other rules use the
  `.mdc` stem. Show skill folder names, subagent frontmatter names or the stem with whitespace/underscores folded
  to `-`, and the command's extension-free relative key (including workspace folder name in multi-root).
  A literal `.cursor/skills/SKILL.md` has the name `skills` and is open-only because its folder also holds every
  sibling skill.
- Personal scans use the extension host's home, with skills, subagents, MCP and local-window commands. The Personal
  group includes `Manage User Rules in Cursor Settings.` Remote windows also include `Open a local Cursor window
  to see your personal commands.` Skip unrelated virtual folders. Keep project and personal open URIs on the
  correct file system authority. A window with no supported files says `No supported files found.`
- Keep the logical path and separately resolve physical paths for link and cycle detection. A link to a supported
  file, or a skill-directory link with its own `SKILL.md`, can contribute a row. Follow directory links inside the
  source root with ancestor-cycle protection, allowing distinct logical aliases. Limit external directory traversal
  to inspecting the directly linked skill entry. Broken links and missing directories are ordinary absences.
- Use existing frontmatter and `itemContext` helpers for supported rule/skill triggers. Display **Always**,
  **Matching files** (globs in tooltip), **Agent decides**, or **Manual** where known. A regular skill uses
  **Agent decides**, or **Manual** for `disable-model-invocation: true`. Commands are manual, subagents on request.
  Omit a trigger when metadata cannot be interpreted. Use fixed error text where parsing or reading a supported
  file fails. An error row with a file can open it. Omit raw parser errors and config contents from rows and logs.
- Parse loose `mcp.json` with `checks.parseJsonc`. Use the `mcpServers` object, including an empty object. A server
  needs an object and a nonblank string command or URL. A truthy command takes precedence over URL, as in the
  workbench parser. Keep valid siblings of invalid entries and add one fixed `Invalid MCP configuration` error
  row. Distinguish an unreadable file with `Could not read MCP configuration`. The server row model contains its
  key, source file, and generic metadata only. Never include actual config values or parser text in a description,
  tooltip, error, log, command argument or snapshot. MCP rows have no enablement or Share action.
- Click any file-backed row to open the original file with `showTextDocument` and `preserveFocus: true`. A skill
  opens its `SKILL.md`. Use the current row ID to resolve a command target. If the file disappeared, show a short
  message and refresh the view rather than failing the provider.

### Team matches and Share

- Against `selection.effective`, index only selected children of the same kind for **Also in enabled team plugin**.
  Include project requirements and exclusions via the existing selection model. For a team skill/rule use the
  plugin's normalized frontmatter name or stem, with the loose skill/rule deriving its key from the displayed
  folder/file name. For a team subagent use the normalized frontmatter name or leaf stem, and for loose subagents
  normalize the resolved name for comparison. For commands compare the loose display key to the team command's
  leaf filename with `.md`, `.txt` or `.mcp` removed, following the workbench display helper. For MCP compare exact
  keys. Use `checks.skillKey` where appropriate, and
  compare command keys case-insensitively while preserving their path components. This is an advisory name match.
- Also compare physical files against the current team catalog and the paths of registered copies, with copies
  resolved by the item path relative to its plugin. Show **Linked to team plugin** for a linked row with a match,
  independent of the effective selection. Neither marker hides rows. A tooltip lists the relevant qualified plugin
  names. Unexpected or missing team files should simply contribute no physical match. Make both markers visible
  when both apply. Unreadable/error rows and `AGENTS.md` carry no name-match marker.
- Expose the existing **Share with team...** command in this view for discovered `.cursor` rules, skills, commands
  and subagents. Accept a separate, validated outside-view row argument at the same entry point. Resolve the row
  against the current snapshot and check it still points to a shareable on-disk item. Derive the shared item directly
  from the logical row path (skill folder, or file extension and leaf stem) so nested paths work without broadening
  `shareKind` or the Explorer patterns. A nested command/agent copies under its leaf stem, and existing destination
  naming and collision checks apply. Lowercase the copied file extension for a loose subagent with an uppercase
  extension so the plugin can discover and enable the copy. If a skill's own `SKILL.md` is a link, materialize its
  contents only for this entry point so the copied skill works. Preserve the existing destination picker, declared
  path checks, repo lock, enablement, opening of the copy and offer to remove the original. Pass the logical URI
  to removal so a direct link is the original offered for removal. For a row reached through a linked parent
  directory, leave the source in place because deleting that path would delete its target entry. Recheck the
  parent when the user accepts the removal offer so a replaced parent cannot redirect removal. `AGENTS.md` and
  MCP are open-only.

### Refresh and state

- No inventory filesystem scan as part of activation, Git sync, polling, or a collapsed/hidden view. Initialize
  on first expanded access, refresh on `onDidChangeVisibility` becoming visible, on workspace-folder changes while
  visible and via the view's explicit **Refresh**. Coalesce the initial visibility/children path into one scan. The
  team's `doApply` updates marks from the scan snapshot while visible, or marks them stale for the next open. It
  does not re-enumerate workspace/personal files. Refresh the visible inventory after the new view's Share flow
  removes originals. Store state in memory only. Workspace settings, registration and context costs keep their
  existing model, with no migration or new settings.

## Impact and tests

- `lib/outside.js` is pure Node inventory and name/link match logic. `extension.js` handles source URI mapping,
  tree lifecycle, open and Share. `lib/share.js` accepts an optional entry file for an Outside skill with a
  linked `SKILL.md`. `package.json` contributes the second view and action and scopes the Share menu to shareable
  rows. Keep the existing main view's actions scoped to `teamPlugins.plugins`.
- `test/outside.test.js` covers source and kind order, nested supported files and extension controls, distinct names
  within multi-root, Personal/Remote policy, bounded traversal and a link cycle/alias, row naming and trigger
  variants, MCP JSONC and same name in two files, malformed input and credential sentinel exclusion, and selected
  vs excluded team children and linked paths. Follow test helpers for Windows junctions where applicable. Verify
  equivalent normal relative names stay distinct in filesystems that distinguish case.
  Cover the aggregate `skills` row without Share, the lowercase destination extension for loose `.MD` agents,
  copying a directly linked `SKILL.md`, and the difference between a direct link and a row below a linked parent
  for the remove-original offer.
- `test/live/outside.live.js` runs in the isolated Cursor host. Verify the contribution and lazy provider, open
  a concrete row and MCP config, change a fixture and run Refresh, change an enabled team selection and verify the
  marker updates without picking up an unrelated disk addition, then share a nested row using the existing command.
  Verify the destination file, enabled selection and offer to remove the original. Use fixture data only and
  a Test-mode hook for snapshots/dispatch if needed. Check the view works before a team repo is configured. Where
  appropriate, assert that open-only rows carry the appropriate context and the MCP row carries no sentinel value.
- Exercise the `startup`, `contribute` and `create-repo` isolated scenarios as regressions, as well as the new
  `outside` scenario. Test the visual layout in a running Cursor window when one can show the workbench. A live
  Remote-SSH check should use temporary fixture paths and leave personal files in place.

## Keep in step

- `README.md` documents expanding and refreshing the view, scope, markers, opening and sharing, and Remote-SSH
  personal command visibility. `docs/development.md` covers discovery and name matching, link bounds, versioned
  platform evidence and omissions. Record reusable verified Cursor findings once in `docs/code-shape.md`.
  Summarize the new module and live scenario in `AGENTS.md` and keep that file under 24,000 bytes.
- Main agent owns this plan and the request. The implementer owns the source, tests and corresponding docs above.
  The version remains `0.9.3` until release. There is no selected entry to remove from `ideas.md`.

## Commands

- Baseline and final commands are `node --check extension.js`, `biome lint --error-on-warnings extension.js lib scripts test`,
  `python -B scripts/live_check_test.py`, and `python -B scripts/live_check.py test --host gnosis`.
- Run `node --test test/outside.test.js` for the unit cases in isolation and `node scripts/live-test.js outside
  startup contribute create-repo` for the Cursor host checks. Build the VSIX with `node scripts/package.js`.

## Hand checks

Use the isolated scenario first. The remaining look and actual Remote-SSH observations can be checked against a
fixture workspace in a window with this build. An install in the maintainer's Cursor needs their explicit approval.

- Open the `Team Plugins` sidebar in the fixture workspace. 👁 `Outside team plugins` starts collapsed beneath
  `Plugins` on first use.
- Expand `Outside team plugins`. 👁 The sources and kinds group the expected fixture files, and both views can be
  resized with their sash.
- Select the fixture's nested `SKILL.md` row. 👁 The file opens and the tree remains focused.
- Open the fixture folder in a `Remote-SSH` window and expand `Outside team plugins`. 👁 The project files can be
  opened and the Personal group points to a local window for personal commands. 📋 Compare project open URI
  authority and displayed personal items with the fixture and read-only listings of the remote home.

Use the repository hand-check template if the maintainer participates. Back up only settings that setup changes,
restore and verify them after the check, and remove the fixtures. The install and visual checks are separate from
the standalone plugin discovery probes. Actual remote Cursor scope and signed-in chat application are independent.

## Changes after review

- The aggregate `SKILL.md` is open-only after the loader probe confirmed its row. Loose uppercase subagent
  extensions use lowercase destinations so the plugin can discover the copy.
- Share materializes a skill's directly linked entry. Removal uses the logical path for direct links and leaves
  originals behind a parent directory link in place. The removal handler rechecks the parent after confirmation.
- Second review (2026-11-29): a code read of Cursor 3.32.10's loose loaders showed rules and skills follow links
  anywhere and subagents stay inside the workspace. The scan now does the same per kind, so a linked `.cursor` or
  `~/.cursor/skills` is listed; a subagent or command folder linked outside shows a note. Skill and subagent walks
  skip dot folders, `node_modules`, `__pycache__`, `dist` and `build`, skills stop at depth ten, and one scan
  visits at most 2,000 folders, then says so. Empty project groups are left out. Rows behind an outside link can be
  shared but stay in place. README states what the view leaves out; the development notes record the Remote-SSH
  hand check.

## Verification

- Final `live_check.py test --host gnosis` passed on Windows (589 passed, 2 skipped) and Linux (571 passed,
  20 skipped). Syntax, Biome, the 12 Python tests and the seven inventory tests passed. The plan checker checked
  the files, version, planned cases, documentation and whitespace.
- Isolated Cursor 3.32.10 passed `outside`, `startup`, `contribute` and `create-repo`. The Outside scenario
  verified the lazy view, opening files, Refresh, matching without a rescan, sharing and reopening the view.
- Built `cursor-team-plugins-0.9.3.vsix` and compared the packaged README, entry point, two inventory and Share
  modules, and contribution manifest to the working tree.
- Hand checks passed locally (layout, collapsed default, resizing, opening nested `SKILL.md` with focus kept in the
  tree) and over Remote-SSH on `gnosis` (project `AGENTS.md`, rule and nested skill discovery, opening over
  `ssh-remote+gnosis` with focus kept in the tree, Personal User Rules and local-window commands notices matching
  the remote `~/.cursor/`, clean remote logs). Both local and remote hand-check fixtures were removed afterwards.

## Don't

- Keep the findings about `.mdc` and Remote-SSH personal commands in the existing Share and import scanners outside
  this change. Keep Explorer patterns and `newRepo.scanSource` behavior. Use no new dependency, Cursor internal API,
  config writer or watcher. No install, push, merge, version bump, or commits by the implementer.
