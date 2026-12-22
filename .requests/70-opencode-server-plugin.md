# 70. OpenCode plugin: core sync, loading, script pausing and minimal desktop settings page

Needs 69-shared-pausing-lib.md first. Followed by 71-opencode-mcp-and-desktop.md and 72-opencode-update-notices.md.

From the user (2026-12-22):

> in my team we are using both cursor (now grok build), the visual code fork, and opencode. Today the extension has been
> built for cursor only. Copying the skills from cursor to opencode seems to work (the format is the same). But it s a pain to
> keep up to date. The need is to keep plugins synced accross cursor and opencode. I don t think the selection set should be
> shared between them

## Decisions (settled 2026-12-22)

1. **OpenCode Desktop GUI is the only way to interact with team plugins**: add/remove repositories, sync, tick/untick
   plugins and items, inspect diffs, and accept paused items. No CLI helper and no in-session management commands.
2. **OpenCode CLI sessions only load the active setup** configured in the Desktop GUI: no sync at startup or on a timer in
   CLI, no git calls or pause calculations in CLI, and GUI changes take effect in CLI on its next start.
3. **Minimal desktop settings page lands in Request 70** (together with the server plugin and RPC) so Request 70 is usable
   and testable end-to-end on its own. MCP servers, local clones, and remaining settings controls follow in Request 71.

## Specification

### Package, layout, versioning, CI and releases

- **Own package & version**: lives under `opencode/` with its own `package.json` (`0.1.0`, plain CommonJS, zero
  dependencies, no TypeScript or bundler), exporting `"."` (`./index.js`) and `"./gui-experimental"` (`./gui/plugin.toml`).
- **Shared `lib/`**: in the repository, `opencode/` requires `../lib/...` directly; `lib/` is never duplicated in git and
  never requires `vscode`.
- **Packaging (`scripts/package-opencode.js`)**: zero-dependency Node script building a self-contained npm tarball
  (`dist/opencode-team-plugins-<version>.tgz`) with `opencode/` and `lib/` side by side under a generated root
  `package.json` (`exports: { ".": "./opencode/index.js", "./gui-experimental": "./opencode/gui/plugin.toml" }`) — no path
  rewriting needed. Usable via npm / `opencode plugin add` / `opencode.json` or unpacked into
  `~/.config/opencode/plugins/<name>/`.
- **Release workflow**: tag format `opencode-v<version>`, separate release job/workflow (e.g.
  `.github/workflows/release-opencode.yml`) that verifies the tag and `opencode/package.json` version, builds and verifies
  the `.tgz`, publishes it on GitHub Releases, and publishes to npm when `NPM_TOKEN` is configured (mirroring `OVSX_PAT` in
  `release.yml`).
- **Cursor VSIX untouched**: `scripts/package.js` packages nothing from `opencode/`.
- **Lint & CI**: add `opencode` to `biome.json`, `.githooks/pre-commit`, `.github/workflows/checks.yml`, and `scripts/test.js`
  so OpenCode plugin code and tests run on Ubuntu and Windows.

### Configuration, storage and resolved manifest (outside the plugin folder)

OpenCode Desktop re-prompts for plugin approval whenever any file inside the plugin folder changes, so all mutable data
lives outside the plugin folder, following OpenCode's own XDG paths across OSes (`opencode-cli debug paths` verified on
2026-12-22):

- **Config file**: `$XDG_CONFIG_HOME/opencode/team-plugins.json` (default `~/.config/opencode/team-plugins.json`,
  overridable via `OPENCODE_TEAM_PLUGINS_CONFIG` for tests):
  ```json
  {
    "repositories": [
      "https://github.com/org/team-plugins.git",
      { "url": "git@github.com:org/team-plugins.git", "branch": "main" }
    ],
    "updateIntervalMinutes": 60,
    "enabled": [],
    "excluded": []
  }
  ```
  - Remote Git URLs (string or `{ url, branch }`), cloned using the user's own Git credentials (URLs redacted via
    `lib/remoteErrors.js` in logs, state, and RPC responses).
  - `enabled` / `excluded`: same ID grammar as Cursor (`<repo>:<plugin>`, `<repo>:<plugin>/skills/<name>`, `/rules/<file>`,
    `/commands/<file>`, `/agents/<file>`), using `lib/selection.js`, `followRenames`, and `rememberNames`.
  - **Resilience & concurrency**: if `team-plugins.json` is invalid JSON, keep the last known good config/selection and
    surface the error in the settings page rather than wiping active plugins; all writes go through `lib/lock.js`
    (`<config>.lock`) and `writeFileAtomic`.
- **Runtime storage**: `$XDG_DATA_HOME/opencode/team-plugins/` (default `~/.local/share/opencode/team-plugins/`,
  overridable via `OPENCODE_TEAM_PLUGINS_DATA` for tests):
  - `repos/<key>/`: OpenCode's own managed clones (never shared with Cursor's).
  - `copies/<holder>/`: one-way snapshot copies of active managed plugins.
  - `resolved.json`: atomic resolved manifest written by GUI-driven sync/tick/accept actions, listing the exact post-pause
    active items to load (pointing into the already-verified snapshot copies) plus a `generation` counter.
  - `locks/`, `state/`, `accepted/`, `code-cache/`, `repo-names.json`: shared across instances via `lib/lock.js`.

### Sync ownership, one-way copies and script pausing

- **GUI-driven sync**:
  - The desktop GUI triggers startup and periodic syncs via RPC (subject to verifying in pre-plan probe that `gui/init.js`
    runs at app startup while the settings page is closed; otherwise document fallback in plan).
  - The server plugin never runs background git syncs by itself, so OpenCode CLI sessions never run git, never contend on
    checkout locks, and never compute pauses — they simply read `resolved.json` and the snapshot copy files at startup.
  - When multiple Desktop windows trigger startup/timer syncs, `withCheckoutLock` and `recentlySynced` deduplicate them.
- **One-way snapshot copies (`opencode/copies.js`)**:
  - One-way clone → copy sync for active managed plugins (never writes back to the clone; does not reuse two-way
    `lib/materialize.js`).
  - **Race-safe build**: under the repository's checkout lock, verify `pausing.pauseStateMatches` (from Request 69: commit
    and accepted-record revision still match what pauses were computed against) before writing/updating any copy and before
    publishing `resolved.json`. If stale, abort the copy pass and re-evaluate from the current clone/record.
  - Purpose: isolates OpenCode from in-progress `git` operations and enforces script pausing (changed scripts keep their
    last accepted file in the copy; newly added scripts stay out of the copy until accepted). Copies refresh in place on
    sync/tick/accept (files may update between turns).
  - Removes stale/unused copy holders when plugins are disabled or removed.
- **Script pausing** (using `lib/pausing.js` from Request 69 with `kinds: ['script']`):
  - Sync pulls automatically (`syncManaged`), runs `loadPauses(..., { kinds: ['script'] })` before updating copies or
    `resolved.json`.
  - **The rule to keep**: neither Desktop nor CLI may ever expose a changed or added script in a copy before the user
    accepts it.
  - First clone baselines `kinds: ['script']` only (so when Request 71 adds `'mcp'`, MCP servers on already-ticked plugins
    will start paused rather than auto-running).
  - User's own commits (by git author email) never pause; turning on an off item via GUI accepts its current version via
    `acceptTurnedOn`; a paused script only resumes when explicitly accepted. Hooks and `plugin.json`-declared `mcpServers`
    are excluded from `kinds` and never pause anything.

### What loads in OpenCode (verified on OpenCode 2.6.7, 2026-12-22)

Conversions happen in memory when loading into OpenCode — never written back to the repository.

| Cursor item | Loaded in Request 70? | How it is loaded |
| --- | --- | --- |
| **Skill** (`skills/<name>/SKILL.md` or declared `skills`) | Yes | Registered via `ctx.skill.transform` (`editor.add({ id, name, description, content, path })`) from the snapshot copy, preserving supporting files minus held/paused scripts. Name: frontmatter `name` if set, else folder name. |
| **Rule with `alwaysApply: true`** (`child.context?.apply === 'always'`) | Yes | Frontmatter stripped; injected via `ctx.session.hook("context", async (input) => { input.system.push({ type: "text", text }); })` (must push `{ type: "text", text }` objects; plain strings are ignored). Updates/removals take effect on the next turn. |
| **Other rules** (`globs`, `description`-only, manual) | No | Listed per plugin under **Not loaded in OpenCode** with reason. |
| **Command** (`commands/*.md\|mdc\|markdown\|txt`) | Yes | Registered via `ctx.command.transform` (`editor.add({ name, description, execute })`; `/` allowed). Frontmatter stripped; `execute` expands `$ARGUMENTS` and `$1`, `$2`, …; **never** executes `` !`cmd` `` (leaves literal and records a warning if present). |
| **Agent** (`agents/*.md\|mdc\|markdown`) | Yes | Registered via `ctx.agent.transform` (`editor.update(id, (draft) => ...)` mutating `draft` in place): `mode: "subagent"`, `system` (stripped body), `description`, `name` (frontmatter `name` else normalized stem). `readonly: true` maps to read-only `permissions` (exact rule set finalized after pre-plan permission-inheritance probe, ensuring user rules like `.env` protection are respected). Cursor's `model` field is omitted (inherits OpenCode's default model) and noted. Empty body or invalid frontmatter skipped & reported. |
| **MCP servers** (`.mcp.json` / `mcp.json`) | Not yet (Request 71) | Listed under **Not loaded in OpenCode** until Request 71 adds MCP support. |
| **Hooks** | No | Listed per plugin under **Not loaded in OpenCode**. |
| **`plugin.json`-declared `commands`, `agents`, `mcpServers`** | No | Not selectable in `lib/catalog.js`; listed per plugin under **Not loaded in OpenCode**. |

### Name collisions (per-project at load time)

OpenCode uses one flat namespace per kind (skills, commands, agents) where a later registration silently overwrites an
earlier one.

- **Personal / project items always win**: never overwrite an existing user or project OpenCode item. Prefer inspecting the
  existing items inside `transform` if OpenCode runs our plugin after its own discovery (verified in pre-plan probe), with a
  fallback scan covering all OpenCode discovery locations (`skill/`, `skills/`, `command/`, `commands/`, `agent/`, `agents/`,
  `mode/`, `modes/`, nested files, and configured skill/command/agent paths in `opencode.json`). Evaluated per project
  directory at load time.
- **Between two selected team items of the same kind and name**: **deterministic order wins** (repository order in config,
  then plugin name, then item ID). The skipped duplicate is reported as a collision naming the winner.
- `alwaysApply: true` rules are appended in deterministic order and do not collide by name.

### Minimal Desktop settings page (`./gui-experimental`, contract 1.23) & RPC

All business logic stays in the server part; `opencode/gui/` is a thin presentation layer talking over `Server.RpcAsync`:

- **Server RPC (`ctx.rpc.register`)**: plain JSON contract with `events: {}` (required in OpenCode 2.6.7):
  - `getState`: revision/generation, configured repositories + sync status/redacted errors, plugins & supported items with
    checked/paused/collision state, paused scripts, and per-plugin **Not loaded in OpenCode** list.
  - `syncNow` (with optional `{ startup?: boolean, timed?: boolean }` to respect `recentlySynced` on automatic triggers).
  - `addRepository`, `removeRepository`.
  - `toggleItem`: toggles a plugin or single item, accepts newly turned-on items via `acceptTurnedOn` (never accepting
    paused scripts when ticking a parent plugin), updates copies + `resolved.json`, reloads OpenCode.
  - `getDiff`: returns `{ path, before, after, title }` for a paused script (from last accepted commit to `HEAD`, or empty
    `before` if added).
  - `acceptPaused`: accepts specified paused script ID(s), updates copies + `resolved.json`, reloads OpenCode.
- **Desktop GUI (`opencode/gui/plugin.toml` + `opencode/gui/init.js`)**:
  - `plugin.toml`: `contract = "1.23"`, `capabilities = ["server-rpc"]`, `entry = "init.js"`.
  - `AddSettingsPage` ("Team Plugins") + `AddCommand` ("Open Team Plugins settings").
  - Minimal controls for Request 70:
    - **Sync now** (`ui.button`), **Add repository** (`Dialog.PromptAsync` for URL + optional branch), repository list with
      status/redacted errors and **Remove** (`Dialog.ConfirmAsync`).
    - **Paused scripts** section with **Show changes** (`AddDialog` + `ui.diffView` via `Diff.FromFiles`) and **Accept**.
    - Plugin rows (`ui.collapsible` + `ui.checkbox` with `indeterminate`) and indented item checkboxes (skills,
      `alwaysApply` rules, commands, agents, paused scripts), collision badges, and per-plugin **Not loaded in OpenCode**.
  - Cross-window refresh in Desktop via RPC events (if supported by probe) or `Server.RpcAsync` / `Store` revision refresh;
    each open Desktop server instance reloads registrations when `resolved.json`'s generation advances.

### CLI vs Desktop differences (documented in `opencode/README.md`)

- OpenCode Desktop is required to add/remove repositories, sync, change selection, inspect diffs, and accept paused items;
  OpenCode CLI sessions only load the active setup from `resolved.json` at startup (GUI changes apply on next CLI start).
- A CLI session may still skip a team item shown active in Desktop if that CLI session's project folder defines a local
  item with the same name (personal/project always wins), or if project `opencode.json` / `XDG_*` overrides apply.
- Install caveat: OpenCode loads the server part immediately when installed while Desktop prompts for approval for
  `./gui-experimental` (and re-prompts on plugin upgrades, never on syncs because all data lives outside the plugin folder).

## Not in this request

- MCP server loading, env expansion & MCP pausing (71-opencode-mcp-and-desktop.md).
- Local clones (`localRepositories` / `PickDirectoryAsync`) and update-interval UI controls (71-opencode-mcp-and-desktop.md).
- Update marks and notices (72-opencode-update-notices.md).
- CLI helper / in-session management commands (explicitly excluded).
- Authoring (editing, committing, pushing, branching), hooks, non-`alwaysApply` rules, per-project overrides, presets,
  invite links.

## Done when

- `opencode/` loads both `.` and `./gui-experimental` in OpenCode 2.6.x as plain CommonJS with zero dependencies, sharing
  `lib/` without copying it in git.
- `scripts/package-opencode.js` builds a self-contained `.tgz` with `opencode/` and `lib/` side by side; automated tests
  verify the archive loads cleanly outside the repo and exports both `.` and `./gui-experimental`.
- Release workflow (`.github/workflows/release-opencode.yml`) handles `opencode-v<version>` tags, publishes the `.tgz` to
  GitHub Releases, and publishes to npm when `NPM_TOKEN` is set.
- Automated tests cover:
  - Config read/write, invalid-JSON fallback, concurrent locked writes, remote repos, rename-following.
  - Conversion of skills, `alwaysApply: true` rules, commands (`$ARGUMENTS`/`$1`, literal `` !`cmd` `` with warning), and
    agents (`mode: "subagent"`, `system`, `readonly` permissions, `model` omitted, empty body skipped).
  - Unsupported-item reporting (hooks, non-`alwaysApply` rules, declared `commands`/`agents`/`mcpServers`, MCP servers,
    invalid items).
  - Per-project deterministic collision resolution (personal/project wins; repo → plugin → ID order between team items).
  - One-way snapshot copies guarded by `pauseStateMatches`, script pausing (`kinds: ['script']`, changed script keeps old
    version in copy, added script omitted), `getDiff`, `acceptPaused`, `resolved.json` atomic writes, and CLI read-only load
    path (no git calls, no syncs).
  - RPC handlers and thin GUI contract tests (mocking `AddSettingsPage`, `Server.RpcAsync`, `Diff.FromFiles`, `Dialog.*`).
- Verified live in OpenCode Desktop AND OpenCode CLI on macOS against `scripts/make-test-repo.js`: add repo in Desktop,
  tick plugin, confirm skill + `alwaysApply` rule + command + agent load in both Desktop and CLI; push a text edit and a
  script edit, confirm text updates live while the old script stays in the copy in both Desktop and CLI until inspected in
  `ui.diffView` and accepted.
- `biome lint --error-on-warnings`, `.githooks/pre-commit`, CI, `node scripts/test.js`, and Cursor's `scripts/package.js`
  all pass.
- Documentation updated (`opencode/README.md`, `docs/development.md`, `docs/code-shape.md`, `AGENTS.md` under 24,000 bytes).

## Evidence: spike and desktop trial (2026-12-22)

Restored from the original OpenCode request, before the split. The MCP results are in 71-opencode-mcp-and-desktop.md.

Throwaway plugin outside the repository, on macOS, with the CLI bundled in the OpenCode desktop app (2.6.7, Bun 1.4.4 inside),
its own home folder and port, the test team repository, and a fake local model that recorded what it was sent. Nothing found
stops this design.

| Question | Result |
| --- | --- |
| Plain JavaScript, no build, no dependency | Yes: a folder with `package.json` and a CommonJS `index.js` exporting `{ id, setup }` |
| `lib/` inside OpenCode | Yes: `git`, `sync` and `catalog` loaded unchanged; clone, update and catalog worked |
| A skill's other files | Yes: the model gets the skill's folder and a sample of its files, the same as for a skill OpenCode finds itself |
| Converted agent | Listed as a subagent with its instructions (not run) |
| Command | Yes, but the plugin gets a function to write, not a template: `execute({ sessionID, prompt: { text }, delivery })` |
| Update without a restart | Yes, after `ctx.<kind>.reload()`: a changed skill, a deleted skill and a removed server all followed |
| Two skills of one name | The last one registered replaces the other, with no message |
| Instances | One per project folder, each loading its own copy of the module, all in one process |

Desktop trial (OpenCode Desktop 2.6.6, plugin contract 1.23, macOS, removed since):

- One folder in `~/.config/opencode/plugins/` (and a local package entry in `opencode.json`) with both parts in plain
  CommonJS works: `package.json` with exports `.` and `./gui-experimental`, `index.js`, `gui/plugin.toml` and `gui/init.js`.
- `ui.checkbox` rows with `indeterminate` for a plugin partly ticked, and **Sync now**, both through `Server.RpcAsync`. The
  answer is in `res.json.output`. A plain object is accepted as the RPC contract (`events: {}` required), so
  `@opencode/plugin/rpc` isn't needed.
- The running app loaded the server part as soon as the folder was there, **without asking**: only the desktop part waits for
  an approval.
- Verified on OpenCode 2.6.7 (2026-12-22): `ctx.session.hook("context", ...)` pushing `{ type: "text", text }` objects
  injects `alwaysApply` rules live without restart (plain strings are ignored); `ctx.agent.transform` mutates `draft` in
  `editor.update(id, draft => ...)`; `ui.diffView` + `Diff.FromFiles` renders in-memory diffs natively.
- Verified in round-2 probes on OpenCode 2.6.7 (2026-12-22):
  - **GUI lifecycle & RPC events**: `plugin.defineApp` (`app` in `plugin.toml`) runs once per Desktop process before any
    window half; `plugin.defineWindow` (`init.js`) runs once per window (not gated on Settings being open).
    `ctx.rpc.register(def, handlers)` returns `{ dispose, events: { emit } }`; `rpc.events.emit(name, payload)` publishes
    `rpc.<def.id>.<name>` on `/api/event` SSE, which the Desktop GUI subscribes to with
    `Server.OnEvent("rpc.<rpcId>.<name>")` (no polling needed).
  - **Agent `readonly: true` permissions**: OpenCode appends user/project `opencode.json` permissions *after* plugin
    `agent.transform` (so user rules apply on top). Base rules include `read *.env -> ask`, `read *.env.* -> ask`,
    `read *.env.example -> allow`; a plugin adding `read * -> allow` must re-append those `.env` rules after `read *` (as
    built-in `explore` does) so `.env` protection is preserved.
  - **Plugin load order & discovery paths**: `opencode.config.mcp` runs *before* user plugins, while
    `opencode.config.{agent,command,skill}` run *after* user plugins. Therefore, inside `agent`/`command`/`skill`
    `transform`, `editor.list()` contains built-ins only; personal/project collisions must scan OpenCode's discovery paths:
    agents (`{agent,agents}/**/*.md`, `{mode,modes}/*.md`), commands (`{command,commands}/**/*.md`), skills (`skill/`,
    `skills/`, plus `opencode.json` `skills` entries).
  - Server plugin must default-export `{ id, setup }` or `{ id, effect }` (not `{ id, server }`).
