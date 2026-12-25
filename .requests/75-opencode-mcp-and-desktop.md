# 75. OpenCode MCP servers

Needs 73-convert-to-opencode.md first. 74-opencode-shared-manager.md was closed without being done: reopen it if the servers need
state shared between open projects. 76-opencode-update-notices.md can be done before or after it.
Numbered 71 until 2026-12-23, then 74 for part of that day: earlier commits and 69-shared-pausing-lib.md use that number.
Local clones and the update interval left it on 2026-12-23, for 78-opencode-local-clones.md: the file keeps its name.

## Goal

Load the MCP servers of `<plugin>/opencode/mcp.json`, with variable expansion and MCP pausing, in the OpenCode
plugin, and show them in the tree of request 72.

## Shared code to move first

From 02-shared-code.md. Finding the version accepted before, for a diff, moves to `lib/pausing.js`, used by both extensions, before
`getDiff` learns about servers. Today `recordedCommit` (`extension.js`) checks that Git still has the commit and tries the other clones;
`findAcceptedCommit` (`opencode/manager.js`) takes the first one and shows an empty "before" if it is gone. Cursor's behaviour is kept.

## Specification

### MCP servers, variable expansion and pausing

- **What is whose**: request 73 writes `opencode/mcp.json`, checks it, decides each server's state and lets the team review it.
  This request loads, expands, pauses and runs what that file holds, and writes nothing to the repository.
- **Discovery**: servers load from `<plugin>/opencode/mcp.json`, which request 73's **Convert to OpenCode** writes and the
  team reviews. Nothing is converted when a session loads: a server with no OpenCode version is listed as "Not converted",
  and the other states are those of request 73, decided by its code in `lib/`. Its "Converted, not loaded yet" goes away.
  - Apply 03-team-repository-symlinks.md before reading the team server file or starting a server from a local
    clone. This leaves personal and project servers and the user's tools on `PATH` outside the repository check.
  - Registered via `ctx.mcp.transform` (`editor.set` / `editor.remove` + `ctx.mcp.reload()`).
- **Structure of a server**, as this request reads it and request 73 writes it from Cursor's `.mcp.json` / `mcp.json`:
  - Stdio (`command` + optional `args`, `env`, `cwd`) → `{ type: "local", command: [command, ...args], environment: env, ...(cwd ? { cwd } : {}) }`.
  - Remote (`url` + optional `headers`) → `{ type: "remote", url, headers }`.
  - `plugin.json`-declared `mcpServers` remain unsupported in v1 and stay listed under **Not loaded in OpenCode**.
- **Variable expansion** (OpenCode 2.6.7 does not expand `{env:NAME}` on plugin-registered MCP servers, verified 2026-12-22):
  - `resolved.json` stores the **unexpanded** server templates; expansion runs in memory at load time in each OpenCode
    session (Desktop or CLI), using that process's environment.
  - **Never** send expanded `headers` or `environment` values through `getState` RPC responses or to logs.
  - Expand across `command`, `args`, `env` values, `cwd`, `url`, and `headers` values:
    - `${CURSOR_PLUGIN_ROOT}` → the plugin's folder in the current snapshot (managed; a new path at each update) or local clone path.
    - `${env:VAR}` → `process.env[VAR] ?? ''`.
    - `${VAR}` → `process.env[VAR]` when set, else kept literal.
    - `${VAR:-default}` → `process.env[VAR]` if set and non-empty, else `default` (matching standard shell / `docs/development.md`
      expectations; documented explicitly in `opencode/README.md`).
  - Document in `opencode/README.md` that variables come from the environment of the process loading the plugin, so Desktop
    (macOS LaunchServices) and a terminal CLI session may see different values / `PATH`.
- **Collisions**:
  - Existing user/project MCP servers (from `opencode.json` and `ctx.mcp.list()`) always win over team servers. Handle
    OpenCode's config-vs-plugin registration order explicitly based on the pre-plan probe (checking `opencode.json` before
    registering if the plugin runs before config loading, so a team server can never cause OpenCode to skip a personal one).
  - Between two selected team MCP servers with the same name: deterministic order (repo → plugin → ID) wins, and the
    skipped server is reported as a collision naming the winner.
- **MCP server pausing & safe upgrade from Request 70**:
  - What pauses is the entry of `opencode/mcp.json`, the one that runs, not Cursor's. The component keys of
    `lib/codeVersions.js` don't read this file yet.
  - Add `'mcp'` to OpenCode's pausing `kinds`, and **keep those already there**: scripts, and the agents of request 73. `'hooks'` and
    `'declared'` stay out.
  - `CODE_VERSION` (`lib/codeVersions.js`) goes up, or a commit read before the upgrade has no server of `opencode/mcp.json` in its cache.
  - Cursor keeps pausing its own servers, never those of `opencode/mcp.json`, which it doesn't run.
  - Because Request 70 baselined only `['script']` (Request 69), upgrading from 70 to 75 leaves MCP servers on already-ticked
    plugins **unaccepted → paused** until the user explicitly reviews and accepts them, rather than silently starting them.
  - A paused MCP server stays **unregistered** until accepted (never runs unaccepted code and never caches old server
    credentials in `accepted/`).
  - `getDiff` returns before/after server JSON (from last accepted commit to `HEAD`, or empty `before` if added) for
    `ui.diffView` — raw/unexpanded JSON only.
  - Accepting a paused server requires its own explicit accept/tick; ticking its parent plugin never silently accepts a
    paused server.
  - Document (and handle based on pre-plan probe) whether accepting a changed script restarts an already-running local MCP
    server whose config did not change (e.g. remove+reload or inform user if OpenCode keeps the old process).

### In the tree

- MCP servers, their name collisions and the paused ones are rows of the tree of 72-opencode-tree-view.md, so also in the side
  panel.
- If 76-opencode-update-notices.md is done first, this request adds the marks of servers: they follow `opencode/mcp.json`, not
  Cursor's file, and the servers already there are recorded as seen, with the field that
  73-convert-to-opencode.md describes (whichever of the two comes first adds it).

## Done when

- Both extensions find the accepted version with the same function, with a test where Git no longer has the first commit.
- Local stdio (including `cwd`) and remote HTTP MCP servers load from `opencode/mcp.json`, expand `${CURSOR_PLUGIN_ROOT}` / `${env:VAR}` /
  `${VAR}` / `${VAR:-default}` in memory without leaking secrets to `resolved.json`, `getState`, or logs, load and reload
  live in OpenCode, pause on updates until accepted, and respect personal/project-wins collisions.
- Upgrading a Request 70 state with an already-ticked plugin pauses its MCP servers until accepted (covered by unit test), also when the
  code cache already holds the current commit.
- After that upgrade, a change of an agent's permissions is still paused (test).
- The servers of a local clone (78-opencode-local-clones.md) load without being paused, as in Cursor.
- A linked `opencode/mcp.json` in a local clone prevents registration from that clone in Desktop and the CLI.
  A personal server with the same name still runs (test).
- Verified live in OpenCode Desktop and CLI on macOS against `scripts/make-test-repo.js`: tick plugin, confirm local +
  remote MCP servers connect, push an MCP server change, inspect the diff in `ui.diffView`, accept it, and confirm the new
  server takes effect live while CLI honours the same pause/accept state.
- If 76 is done: a change only in `opencode/mcp.json` is marked, a change only in Cursor's file isn't (tests).
- `opencode/README.md`, `docs/development.md`, `docs/code-shape.md`, and `AGENTS.md` updated.

## Evidence: spike and desktop trial (2026-12-22)

Restored from the original OpenCode request, before the split. The general spike and desktop trial results are in
70-opencode-server-plugin.md.

MCP servers (OpenCode 2.6.7, verified 2026-12-22):

- Local (stdio) and remote HTTP (`type: "remote"`, `{ url, headers }`) MCP servers both connected (`status: "connected"`)
  and exposed tools end-to-end.
- A server removed by an update went away without a restart, after `ctx.mcp.reload()`.
- `{env:NAME}` is **not** expanded by OpenCode in plugin-registered MCP servers (verified on `command`, `environment`,
  `url`, and `headers`), so the plugin must expand variables in memory at load time.
- **MCP load order** (round-2 probe, 2026-12-22): `opencode.config.mcp` runs *before* user plugins, so `editor.get(name)`
  inside `ctx.mcp.transform` already sees personal/project MCP servers from `opencode.json`. Without checking
  `editor.get(name)`, a plugin's `editor.set(name, ...)` overwrites the user's server; checking `editor.get(name)` first
  cleanly guarantees personal/project MCP servers always win.
- **MCP reload on script edit** (round-2 probe, 2026-12-22): overwriting a script file on disk while keeping the same MCP
  server name and `command` array and calling `ctx.mcp.reload()` does **not** restart the already-running stdio process.
  After accepting a paused script, the plugin must either cycle the affected server (remove → reload → re-add → reload) or
  inform the user that running servers using that script need a reconnect/restart.
