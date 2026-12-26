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
  - Registered via `ctx.mcp.transform` (`editor.set`) + `ctx.mcp.reload()`. The editor starts without the plugin's own servers at each
    run, so a server that left is just not set again. The reload is not awaited by a tick, an accept or a sync: it lasts until every
    new server has started or failed. Its failure is logged without OpenCode's text (see the secrets below).
  - A server with `disabled: true` isn't loaded and is listed as "Disabled", as agents are.
- **Structure of a server**, as this request reads it and request 73 writes it from Cursor's `.mcp.json` / `mcp.json`:
  - Stdio (`command` + optional `args`, `env`, `cwd`) → `{ type: "local", command: [command, ...args], environment: env, ...(cwd ? { cwd } : {}) }`.
  - Remote (`url` + optional `headers`) → `{ type: "remote", url, headers }`.
  - `plugin.json`-declared `mcpServers` remain unsupported in v1 and stay listed under **Not loaded in OpenCode**.
- **Variable expansion** (OpenCode 2.6.7 does not expand `{env:NAME}` on plugin-registered MCP servers, verified 2026-12-22):
  - `resolved.json` names the servers to load; each session reads their unexpanded text from `opencode/mcp.json` in the snapshot, as
    it does for agents. Expansion runs in memory at load time in each OpenCode session (Desktop or CLI), using that process's
    environment.
  - **Never** send an expanded value (`headers`, `environment`, `command`, `args`, `cwd`, `url`) through `getState` RPC responses or to
    logs, nor OpenCode's own error text for a server: it holds the expanded command line.
  - OpenCode writes the command line of a local server that can't start to its own log. The README says to pass a secret in
    `environment` or `headers`, never in `command` or `args`.
  - Expand across `command`, `args`, `env` values, `cwd`, `url`, and `headers` values:
    - `${CURSOR_PLUGIN_ROOT}` → the plugin's folder in the current snapshot (managed; a new path at each update) or local clone path.
    - `${env:VAR}` → `process.env[VAR] ?? ''`.
    - `${VAR}` → `process.env[VAR]` when set, else kept literal.
    - Cursor's other documented variables: `${userHome}`, `${workspaceFolder}` (the project's folder), `${workspaceFolderBasename}`,
      `${pathSeparator}` and `${/}`. Left alone, they would reach the server as text.
    - `${VAR:-default}` → `process.env[VAR]` if set and non-empty, else `default` (matching standard shell / `docs/development.md`
      expectations; documented explicitly in `opencode/README.md`).
  - A server that names a variable that isn't set, without a default, gets a warning on its row with the variable's name, never a value.
    It is still started (user, 2026-12-26).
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
  - In `lib/`, `mcp` already means Cursor's entry: the entry of `opencode/mcp.json` gets a kind of its own, which only OpenCode lists.
    The file is left out of the scripts for a host that pauses its servers, as the files of agents are.
  - Only the last accepted version of a server counts, as for agents: after accepting A then B, a return to A is paused again (user,
    2026-12-26). Cursor's servers keep their rule.
  - Add that kind to OpenCode's pausing `kinds`, and **keep those already there**: scripts, and the agents of request 73. `'hooks'` and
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
  - Accepting a changed script needs no restart of its own: it builds a new snapshot, so the path in the server's command changes and
    OpenCode restarts it. In a local clone nothing is paused and the path stays: a server keeps running the old script until it is
    started again. The README says so.
- **Restarts at an update** (user, 2026-12-26): any change in a repository's ticked plugins builds a new snapshot, so every running
  server whose expanded entry names `${CURSOR_PLUGIN_ROOT}` restarts, also when only another plugin changed. A folder per plugin would
  avoid it, at the cost of reworking the publication. The README says so.
- **An automatic update asks first when it would stop a running server** (user, 2026-12-26). Automatic: at startup and on the timer.
  - It asks only when a team server of the repository is given to OpenCode and connected in a project open in this process, and the update
    would stop or restart it: its command names `${CURSOR_PLUGIN_ROOT}` and a file of a ticked plugin of that repository changes, or its own
    entry changes or goes, also with its Cursor server or its plugin. Any other update comes as before, also when it only adds a server.
  - The update waits (`waiting`, as in Cursor): the row says "Update available" and its tooltip names the servers. The pop-up names them too,
    with **Update now**; closing it means later. It asks once a day per repository at most, as Cursor does.
  - **Sync**, **Sync now** and **Update now** install it without asking. So do ticks and accepts: the user asked for them.
  - A command-line session is another process: its servers aren't looked at. It gets a new version at its next start.
- **Python's cache**: a `__pycache__` folder that a server writes in its snapshot doesn't count as a change of the snapshot. Without
  this, each sync builds a new one and restarts the server. Any other file written there is still removed that way: the README tells
  servers to keep their data elsewhere.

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
- After that upgrade, a change of an agent is still paused (test).
- The servers of a local clone (78-opencode-local-clones.md) load without being paused, as in Cursor.
- A linked `opencode/mcp.json` in a local clone prevents registration from that clone in Desktop and the CLI.
  A personal server with the same name still runs (test).
- Verified live in OpenCode Desktop and CLI on macOS against `scripts/make-test-repo.js`: tick plugin, confirm local +
  remote MCP servers connect, push an MCP server change, inspect the diff in `ui.diffView`, accept it, and confirm the new
  server takes effect live while CLI honours the same pause/accept state.
- If 76 is done: a change only in `opencode/mcp.json` is marked, a change only in Cursor's file isn't (tests).
- A return to a server version accepted earlier is paused (test). An unset variable is named on the row, and no value is (test).
- An automatic update that would restart a connected server waits and is asked about once; **Update now** installs it. One that touches no
  running server, or a sync that the user asked for, doesn't wait (tests, and live).
- A slow server doesn't delay a tick, an accept or a sync (test). A `__pycache__` in a snapshot keeps the snapshot (test).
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

## Evidence: probe before the plan (2026-12-26)

OpenCode 2.6.7's `opencode-cli serve` on macOS, in a sandbox with its own home:

- Personal and project servers, a `disabled` one too, are in the editor at the plugin's first run, so checking `editor.get(name)` lets
  them all win. A personal server added while OpenCode runs takes the name back from the team's.
- `ctx.mcp.reload()` with nothing changed: 1 ms, same processes. One server's arguments changed: 56 ms, only that one restarted.
  Removed: 8 ms, its process ended. A script edited on disk with the same command: the old process keeps running.
- Two added servers that take 6 s each to start: `ctx.mcp.reload()` took 12.1 s. `ctx.mcp.transform` at setup returned at once.
- A second reload while a slow one runs: OpenCode runs the transform at once, but stops and starts servers only after the first one ended.
- A remote server received its custom header, and the value was in no OpenCode file. A local server whose program is missing: its whole
  expanded command line was in `ctx.mcp.list()`, `/api/mcp` and `opencode.log`.
- Each open project starts its own copy of every local server. Default `cwd`: the project's folder.
- Read in OpenCode's source, not tried: a call running while its server restarts fails.

Snapshots (`prepareSnapshot`): an untouched one is kept; one with an added `__pycache__` folder is replaced. Python 3.14 (uv) writes that
folder next to the script, macOS's own Python 3.9 wrote none (`sys.dont_write_bytecode` was on).

Cursor's documentation (cursor.com/docs/mcp) lists the variables `${env:NAME}`, `${userHome}`, `${workspaceFolder}`,
`${workspaceFolderBasename}`, `${pathSeparator}` and `${/}`, in `command`, `args`, `env`, `url` and `headers`. Not tried in Cursor.

Suite before the work (`93882b2`, macOS, Node 24.24.0): 1502 tests, 1490 pass, 12 skipped, 0 fail, 24.8 s.
