# 70. OpenCode plugin: core sync, loading, script pausing and minimal desktop settings page

Needs 69-shared-pausing-lib.md first. Followed by 71-opencode-one-calculation.md, 72-opencode-tree-view.md, 73-convert-to-opencode.md,
74-opencode-shared-manager.md, 75-opencode-mcp-and-desktop.md and 76-opencode-update-notices.md.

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
   and testable end-to-end on its own. MCP servers follow in Request 75, local clones and remaining settings controls in Request 78.
4. **Package, ID, and release trigger**: npm package name `@mathieugun/opencode-team-plugins` (`publishConfig.access = "public"`),
   OpenCode plugin & RPC ID `team-plugins`, release commit subject `Release: opencode-v<version>` with tag `opencode-v<version>`.
5. **Invalid `team-plugins.json` handling**: keep the last valid `resolved.json` active (so running sessions and CLI never lose
   active plugins), surface the parse error and config path in Desktop Settings, and block config-mutating RPC actions
   (`addRepository`, `removeRepository`, `toggleItem`) until the user fixes the file.
6. **Removing a repository**: immediately delete its managed clone (`repos/<key>/`) and snapshots and republish
   `resolved.json`, while keeping its `enabled`/`excluded` IDs in `team-plugins.json` (matching Cursor, in case it is re-added).
7. **Nothing is translated when OpenCode loads a plugin** (2026-12-23, see 73-convert-to-opencode.md). Skills, commands and
   `alwaysApply` rules load from Cursor's own files. Agents don't load: they are listed as "Not converted" until request 73
   adds OpenCode versions of them.

## Specification

### Package, layout, versioning, CI and releases

- **Own package & version**: lives under `opencode/` with its own `package.json` (`name: "@mathieugun/opencode-team-plugins"`,
  `version: "0.1.0"`, `publishConfig: { "access": "public" }`, plain CommonJS, zero dependencies, no TypeScript or bundler),
  exporting `"."` (`./index.js`) and `"./gui-experimental"` (`./gui/plugin.toml`).
- **Shared `lib/`**: in the repository, `opencode/` requires `../lib/...` directly; `lib/` is never duplicated in git and
  never requires `vscode`.
- **Packaging (`scripts/package-opencode.js`)**: zero-dependency Node script (pure JS tar + `zlib.gzipSync`) building a
  self-contained npm tarball (`dist/opencode-team-plugins-<version>.tgz`) with `package/opencode/` and `package/lib/` side by
  side under a generated root `package/package.json` (`exports: { ".": "./opencode/index.js", "./gui-experimental": "./opencode/gui/plugin.toml" }`)
  — no path rewriting needed. Usable via npm / `opencode plugin add` / `opencode.json` or unpacked into
  `~/.config/opencode/plugins/<name>/`.
- **Release workflow**: tag format `opencode-v<version>`, release commit subject `Release: opencode-v<version>` on `main`
  (called from `.github/workflows/checks.yml` after checks pass, mirroring Cursor's `Release: v<version>`). Separate reusable
  workflow `.github/workflows/release-opencode.yml` verifies the commit subject and `opencode/package.json` version, builds and
  verifies the `.tgz`, publishes it to GitHub Releases via `scripts/release.py`, and runs `npm publish --access public` when
  `NPM_TOKEN` is configured (mirroring `OVSX_PAT` in `release.yml`).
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
    - `lib/selection.js` operates on the full catalog so ticking individual supported items never auto-promotes to whole-plugin
      `<repo>:<plugin>` (preserving the Request 70 → 75 guarantee that MCP servers on individually-ticked plugins stay off, while
      MCP servers on whole-plugin ticks start paused).
    - In Desktop Settings, a plugin's checkbox reflects its supported items (checked when all supported items are enabled,
      indeterminate when some are enabled, unchecked when none are); clicking an unchecked or indeterminate plugin checkbox
      enables `<repo>:<plugin>`, clicking a checked plugin checkbox disables `<repo>:<plugin>` and clears its child entries.
  - **Resilience & concurrency**: if `team-plugins.json` is invalid JSON, keep the existing `resolved.json` active, surface
    the error and file path in the settings page, and block config-mutating RPC actions (`addRepository`, `removeRepository`,
    `toggleItem`) until the user fixes the file; all writes go through `lib/lock.js` (`<config>.lock`) and `writeFileAtomic`.
- **Runtime storage**: `$XDG_DATA_HOME/opencode/team-plugins/` (default `~/.local/share/opencode/team-plugins/`,
  overridable via `OPENCODE_TEAM_PLUGINS_DATA` for tests):
  - `repos/<key>/`: OpenCode's own managed clones (never shared with Cursor's).
  - `snapshots/<key>/<id>/`: one folder per version of a repository's active plugins, never changed once published.
  - `resolved.json`: atomic resolved manifest written by GUI-driven sync/tick/accept actions, listing the exact post-pause
    active items to load (pointing into the already-verified snapshots) plus a `generation` counter, and naming each repository's snapshot.
  - `locks/`, `state/`, `accepted/`, `code-cache/`, `repo-names.json`: shared across instances via `lib/lock.js`.

### Sync ownership, one-way snapshots and script pausing

- **GUI-driven sync**:
  - The desktop GUI app half (`opencode/gui/app.js` via `plugin.defineApp`, `app = "app.js"` in `plugin.toml`, running once per
    Desktop process with `Server.RpcAsync`) triggers startup and periodic syncs (`lib/polling.js` intervals) via RPC.
  - The server plugin never runs background git syncs or file watchers by itself, so OpenCode CLI sessions never run git, never
    contend on checkout locks, never keep timers/watchers open, and never compute pauses — they simply read `resolved.json` and
    the snapshot files at startup. One exception, for Desktop only: once an RPC answer has said that
    `team-plugins.json` is invalid, the server part reads the file again every second until it is fixed, then syncs.
  - When multiple Desktop instances trigger startup/timer syncs, `withCheckoutLock` and `recentlySynced` deduplicate them.
- **One-way snapshots (`opencode/snapshots.js`)**, as decided in 01-plugin-publication.md:
  - One-way clone → snapshot for active managed plugins (never writes back to the clone; does not reuse two-way
    `lib/materialize.js`). An unchanged repository keeps its snapshot; anything else (an update, a tick, an accepted
    script, a snapshot someone wrote to) builds a new folder.
  - **One step publishes**: replacing `resolved.json`. Until then every session loads the previous snapshots, whatever fails.
  - **Race-safe build**: under the repository's checkout lock, verify `pausing.pauseStateMatches` (from Request 69: commit
    and accepted-record revision still match what pauses were computed against) before and after building. If stale, start
    again from the current clone/record.
  - **Nothing is lost to an error**: a file or folder that can't be read, a plugin folder that is a link, or a clone that
    is gone keeps that repository's previous snapshot and items, with the reason in the settings page of every project.
  - **Held-script safety**: a paused `'changed'` script is taken from the current snapshot only if its git blob OID matches a
    key in `record.accepted`; otherwise restore the last accepted blob from git via
    `record.items[cloneKey][script.file].commit` after verifying its OID is in `record.accepted`, else omit it. Newly added
    unaccepted scripts are always omitted. Never write an unaccepted `HEAD` script to a snapshot.
  - **Loading**: a session that can't read a file reads the list and all files again, then skips that whole repository, loads
    the others and reports it (settings page; `load-errors.log` for the CLI).
  - **Cleanup**: a replaced snapshot stays 7 days, and the latest one of a repository always, for the sessions that know its
    paths. Removing a repository publishes that first, then deletes its clone; its snapshots go at once.
  - Purpose: isolates OpenCode from in-progress `git` operations and enforces script pausing.
- **Script pausing** (using `lib/pausing.js` from Request 69 with `kinds: ['script']`):
  - Sync pulls automatically (`syncManaged`), runs `loadPauses(..., { kinds: ['script'] })` before updating snapshots or
    `resolved.json`.
  - **The rule to keep**: neither Desktop nor CLI may ever expose a changed or added script in a snapshot before the user
    accepts it. An uncommitted edit in a clone is the user's own work and is copied, as in Cursor (request 60); a paused
    script takes nothing from the clone, edited or not.
  - First clone baselines `kinds: ['script']` only (so when Request 75 adds `'mcp'`, MCP servers on already-ticked plugins
    will start paused rather than auto-running).
  - User's own commits (by git author email) never pause; turning on an off item via GUI accepts its current version via
    `acceptTurnedOn`; a paused script only resumes when explicitly accepted. Hooks and `plugin.json`-declared `mcpServers`
    are excluded from `kinds` and never pause anything.

### What loads in OpenCode (verified on OpenCode 2.6.7, 2026-12-22)

Nothing is converted. The frontmatter is read for the name and description, and only the body is passed on.

| Cursor item | Loaded in Request 70? | How it is loaded |
| --- | --- | --- |
| **Skill** (`skills/<name>/SKILL.md` or declared `skills`) | Yes | Registered via `ctx.skill.transform` (`editor.add({ id, name, description, content, path })`) from the snapshot, preserving supporting files minus held/paused scripts. `path` is the full path to `SKILL.md`; `content` is the frontmatter-stripped Markdown body. Name: frontmatter `name` if set, else folder name. Items with error `problems` skipped & reported. |
| **Rule with `alwaysApply: true`** (`child.context?.apply === 'always'`) | Yes | Frontmatter stripped (non-empty body, no error `problems`); injected via `ctx.session.hook("context", async (input) => { input.system.push({ type: "text", text }); })` (must push `{ type: "text", text }` objects; plain strings are ignored). Updates/removals take effect on the next turn. |
| **Other rules** (`globs`, `description`-only, manual) | No | Listed per plugin under **Not loaded in OpenCode** with reason. |
| **Command** (`commands/*.md\|mdc\|markdown\|txt`) | Yes | Registered via `ctx.command.transform` (`add({ name, description, execute })`; `/` allowed; note `command.transform` receives `{ add }` only). Frontmatter stripped; `execute(invocation)` expands `$ARGUMENTS` and `$1`, `$2`, … (appending `\n\n<args>` if neither placeholder is present and arguments were passed), **never** executes `` !`cmd` `` (leaves literal and records a warning if present), and submits the prompt via `ctx.session.prompt({ ...invocation.prompt, sessionID: invocation.sessionID, text, delivery: invocation.delivery })` (return value is discarded by OpenCode). |
| **Agent** (`agents/*.md\|mdc\|markdown`) | Not yet (Request 73) | Listed under **Not loaded in OpenCode** as "Not converted". |
| **MCP servers** (`.mcp.json` / `mcp.json`) | Not yet (Request 75) | Listed under **Not loaded in OpenCode** until Request 75 adds MCP support. |
| **Hooks** | No | Listed per plugin under **Not loaded in OpenCode**. |
| **`plugin.json`-declared `commands`, `agents`, `mcpServers`** | No | Not selectable in `lib/catalog.js`; listed per plugin under **Not loaded in OpenCode**. |

### Name collisions (per-project at load time)

OpenCode uses one flat namespace per kind (skills and commands here) where a later registration silently overwrites an
earlier one, and `opencode.config.{agent,command,skill}` run *after* user plugins.

- **Built-ins and personal / project items always win**: never overwrite an OpenCode built-in (checked via `editor.list()` for
  skills and `ctx.command.list()` for commands) or an existing user/project OpenCode item. Scan OpenCode's discovery
  paths per project directory at load time: walking upward from project directory (`.opencode`, `.claude`, `.agents`,
  `opencode.json`, `opencode.jsonc`), global config (`$XDG_CONFIG_HOME/opencode`, `~/.claude`, `~/.agents`), and managed dir
  (`/Library/Application Support/opencode` on macOS, `/etc/opencode` on Linux, `%ProgramData%\opencode` on Windows), covering
  skills (`skill/`, `skills/`, `opencode.json` `skills`), commands (`{command,commands}/**/*.md`, `opencode.json` `commands`),
  and agents (`{agent,agents}/**/*.md`, `{mode,modes}/*.md`, `opencode.json` `agents`).
- **Between two selected team items of the same kind and name**: **deterministic order wins** (repository order in config,
  then plugin name, then item ID). The skipped duplicate is reported as a collision naming the winner.
- `alwaysApply: true` rules are appended in deterministic order and do not collide by name.

### Minimal Desktop settings page (`./gui-experimental`, contract 1.23) & RPC

All business logic stays in the server part; `opencode/gui/` is a thin presentation layer talking over `Server.RpcAsync`:

- **Server RPC (`ctx.rpc.register`)**: id `"team-plugins"`, plain JSON contract with `events: { stateChanged: ... }` and
  explicit declared error types (`validation`, `config_invalid`, `not_found`, `git_error`, `busy`) so `ctx.error(type, message)`
  surfaces clean redacted messages instead of `rpc.internal`:
  - `getState`: revision/generation, config error (if `team-plugins.json` is invalid), `updateIntervalMinutes`, configured
    repositories + sync status/redacted errors, plugins & supported items with checked/paused/collision/warning state, paused
    scripts, and per-plugin **Not loaded in OpenCode** list (`{ id, kind, name, reason }`, with `state: "Not converted"` for
    an agent). A clone that can't be read shows its error and keeps the version it last published; the other repositories
    go on working.
  - `syncNow` (with optional `{ startup?: boolean, timed?: boolean }` to respect `recentlySynced` on automatic triggers).
  - `addRepository` (accepts remote Git URLs and absolute local bare repo paths via `repos.repoUrlError`, optional `branch`),
    `removeRepository` (deletes clone + snapshots, preserves `enabled`/`excluded` IDs).
  - `toggleItem`: toggles a plugin or single item (blocked when `team-plugins.json` is invalid), accepts newly turned-on items
    via `acceptTurnedOn` (never accepting paused scripts when ticking a parent plugin), updates snapshots + `resolved.json`, reloads
    OpenCode, and emits `stateChanged`.
  - `getDiff`: returns `{ path, before, after, title }` for a paused script (from last accepted commit to `HEAD`, or empty
    `before` if added).
  - `acceptPaused`: accepts specified paused script ID(s), updates snapshots + `resolved.json`, reloads OpenCode, and emits
    `stateChanged`.
  - `reload`: re-reads `resolved.json` and calls `ctx.{skill,command}.reload()` if the local instance's loaded generation
    is behind `resolved.json`'s generation (called by other Desktop windows on `stateChanged`).
- **Desktop GUI (`opencode/gui/plugin.toml`, `opencode/gui/app.js`, `opencode/gui/init.js`)**:
  - `plugin.toml`: `contract = "1.23"`, `capabilities = ["server-rpc"]`, `app = "app.js"`, `entry = "init.js"`.
  - `app.js` (`plugin.defineApp`): runs once per Desktop process; triggers startup `syncNow({ startup: true })` and runs the
    periodic timer (`lib/polling.js`) based on `updateIntervalMinutes`, subscribing to `Server.OnEvent("rpc.team-plugins.stateChanged")`
    to keep the interval up to date (OpenCode 2.6.7 never delivers it there, see `docs/code-shape.md`). When the server
    doesn't answer, the config is invalid or there is no repository or interval yet, it asks again 5 minutes later.
  - `init.js` (`plugin.defineWindow`): `AddSettingsPage` ("Team Plugins") + `AddCommand` ("Open Team Plugins settings") +
    `AddDialog` (script diff viewer) + `Server.OnEvent("rpc.team-plugins.stateChanged")` (triggers `reload` RPC for the window's
    server instance and refreshes the Settings page state).
  - Minimal controls for Request 70:
    - Config error banner (when `team-plugins.json` is invalid JSON, disabling config-mutating actions).
    - **Sync now** (`ui.button` with `onPress`), **Add repository** (`Dialog.PromptAsync` for URL + optional branch), repository
      list with status/redacted errors and **Remove** (`Dialog.ConfirmAsync`).
    - **Paused scripts** section with **Show changes** (`AddDialog` + `ui.diffView` via `Diff.FromFiles`) and **Accept**.
    - Plugin rows (`ui.collapsible` + `ui.checkbox` with `indeterminate`) and indented item checkboxes (skills,
      `alwaysApply` rules, commands, paused scripts), collision/warning badges, and per-plugin **Not loaded in OpenCode**.

### CLI vs Desktop differences (documented in `opencode/README.md`)

- OpenCode Desktop is required to add/remove repositories, sync, change selection, inspect diffs, and accept paused items;
  OpenCode CLI sessions only load the active setup from `resolved.json` at startup (GUI changes apply on next CLI start).
- A CLI session may still skip a team item shown active in Desktop if that CLI session's project folder defines a local
  item with the same name (personal/project always wins), or if project `opencode.json` / `XDG_*` overrides apply.
- Install caveat: OpenCode loads the server part immediately when installed while Desktop prompts for approval for
  `./gui-experimental` (and re-prompts on plugin upgrades, never on syncs because all data lives outside the plugin folder).

## Not in this request

- Agents, and the OpenCode versions of them (73-convert-to-opencode.md).
- MCP server loading, env expansion & MCP pausing (75-opencode-mcp-and-desktop.md).
- Local clones (`localRepositories` / `PickDirectoryAsync`) and update-interval UI controls (78-opencode-local-clones.md).
- Update marks and notices (76-opencode-update-notices.md).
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
  - Loading of skills, `alwaysApply: true` rules and commands (`$ARGUMENTS`/`$1`, literal `` !`cmd` `` with warning).
  - Agents listed as "Not converted" and never registered.
  - Unsupported-item reporting (hooks, non-`alwaysApply` rules, declared `commands`/`agents`/`mcpServers`, MCP servers,
    invalid items).
  - Per-project deterministic collision resolution (personal/project wins; repo → plugin → ID order between team items).
  - One-way snapshots guarded by `pauseStateMatches`, script pausing (`kinds: ['script']`, changed script keeps old
    version in the snapshot, added script omitted), `getDiff`, `acceptPaused`, `resolved.json` atomic writes, and CLI read-only load
    path (no git calls, no syncs).
  - RPC handlers and thin GUI contract tests (mocking `AddSettingsPage`, `Server.RpcAsync`, `Diff.FromFiles`, `Dialog.*`).
- Verified live in OpenCode Desktop AND OpenCode CLI on macOS against `scripts/make-test-repo.js`: add repo in Desktop,
  tick plugin, confirm skill + `alwaysApply` rule + command load in both Desktop and CLI; push a text edit and a
  script edit, confirm text updates live while the old script stays in the snapshot in both Desktop and CLI until inspected in
  `ui.diffView` and accepted.
- `biome lint --error-on-warnings`, `.githooks/pre-commit`, CI, `node scripts/test.js`, and Cursor's `scripts/package.js`
  all pass.
- Documentation updated (`opencode/README.md`, `docs/development.md`, `docs/code-shape.md`, `AGENTS.md` under 24,000 bytes).

## Evidence: spike and desktop trial (2026-12-22)

Restored from the original OpenCode request, before the split. The MCP results are in 75-opencode-mcp-and-desktop.md.

Throwaway plugin outside the repository, on macOS, with the CLI bundled in the OpenCode desktop app (2.6.7, Bun 1.4.4 inside),
its own home folder and port, the test team repository, and a fake local model that recorded what it was sent. Nothing found
stops this design.

| Question | Result |
| --- | --- |
| Plain JavaScript, no build, no dependency | Yes: a folder with `package.json` and a CommonJS `index.js` exporting `{ id, setup }` |
| `lib/` inside OpenCode | Yes: `git`, `sync` and `catalog` loaded unchanged; clone, update and catalog worked |
| A skill's other files | Yes: the model gets the skill's folder and a sample of its files, the same as for a skill OpenCode finds itself |
| Converted agent (dropped since, see decision 7) | Listed as a subagent with its instructions (not run) |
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
