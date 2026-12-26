# 75. OpenCode MCP servers: plan

For 75-opencode-mcp-and-desktop.md, which has the decisions. Branch `request/75-opencode-mcp`, from `93882b2`.
Baseline: 1502 tests, 1490 pass, 12 skipped, 0 fail, 24.8 s (macOS, Node 24).

Read first: AGENTS.md, 02-shared-code.md, 04-simple-rules.md, the "Team agents" notes of `docs/code-shape.md`. Servers follow what agents
already do wherever this plan doesn't say otherwise.

## 1. `lib/`: the component of an OpenCode server

One name everywhere for the entry of `opencode/mcp.json`: the kind `openCodeServer`. In the catalog and in rows the item stays `mcp`, with
the same id.

- `lib/openCode.js`
  - `serverIn(text, name)`: the raw entry of `servers[name]` in the text of `opencode/mcp.json`, or undefined (none, own property only, not JSON).
  - `openCodeServerKeyStart(file, name)` = `opencode-server:<sha1(file#name)>:` and `openCodeServerKey(file, name, entry)` = that and the hash of
    the canonical entry, so spacing and key order don't count. Same shape as `agentKey`: file and name come first.
- `lib/codeVersions.js`: a `mcp` item whose version has a `server` also gets `openCode: { path, own: [{ key, type: 'openCodeServer', file, name }] }`,
  `path` as git spells it (`spelledInTree`). Don't touch `item.path` and `item.own`: they are Cursor's. A plugin gets `serverFiles` (its
  `opencode/mcp.json`, found with `keyOf`), beside `agentFiles`. `keyAt` handles the type: `serverIn` and `parseServer` without error, else
  null; Cursor's file isn't looked at, so a teammate's old entry stays theirs when the user adds the Cursor server. `CODE_VERSION` 5.
- `lib/pausing.js`
  - `openCodeServer` joins `KNOWN_KINDS`, not `ALL_KINDS`.
  - One function gives the items that count for a host: those of an allowed kind, and for `openCodeServer` each `mcp` item with
    `openCode`, seen as `{ ...item, path: openCode.path, own: openCode.own }`. Used by `acceptedItems`, `allKeys`, `pausedItems`,
    `componentsToAccept` and `endingAgents`. `itemKey` then gives `<path>#<name>`; a paused entry has the kind `mcp`.
  - `scriptsOf` also leaves out `serverFiles` for a host that pauses `openCodeServer`. Trap: an executable `opencode/mcp.json` would be a held script,
    and the snapshot would keep an old file whose servers nobody accepted in that state.
  - `accepting` keeps only the last version for both prefixes. `endingAgents` (rename it) forgets servers that are gone too, for the kinds the
    host has. Trap: the `items` table is keyed by `<path>#<name>` for a server.
  - `acceptedCommit({ run, repoDir, record, cloneKey, key })`: `recordedCommit` of `extension.js`, moved as it is. `extension.js` uses it, and
    `getDiff` in place of `findAcceptedCommit`, which goes.
  - `claimQuestion(file)`: the "once a day" of `askAboutUpdate` (`askedDue`, `asked`), moved, returns whether to ask. `extension.js` uses it.
- `lib/updates.js`: an item or a recorded entry of kind `openCodeServer` is read with `serverIn`, from its own path only (`mcpPaths` is for Cursor's
  pair of files). Every place that tests `kind === 'mcp'` needs a look: `fingerprints`, `mcpFilesOf`, `committedPresence`, `resolveMcpChanges` and its
  callers (keep the entry's kind there), `itemPairs`. Never decide by the path: a Cursor plugin can be named `opencode`.

Cursor's behaviour doesn't change: no existing test of `lib/` or `extension.js` may need another expected value, except the code version.

## 2. `opencode/servers.js` (new, pure)

- `expandServer(server, { env, pluginDir, projectDir, home })` → `{ server, missing }`. Every text of `command`, `cwd`, `url`, and the values
  of `environment` and `headers`; other fields as they are. One pass: a value is never expanded again. `${CURSOR_PLUGIN_ROOT}`, `${userHome}`, `${workspaceFolder}`,
  `${workspaceFolderBasename}`, `${pathSeparator}`, `${/}`; `${env:NAME}` (any name without `}`: Cursor's documentation uses `api-key`), `${NAME}`,
  `${NAME:-default}`. Anything else stays. `missing`: names of the unset ones without a default, once each; set to '' is set.
- `usesPluginRoot(server)`: whether an expanded text names `${CURSOR_PLUGIN_ROOT}`.
- The plugin's folder is the parent of the `opencode/` folder that holds the file.

## 3. Publication and loading

- `opencode/convert.js`: `classifyServer` like `classifyAgent` (supported; "Disabled"; "Outdated" as a warning; "Not converted"; "Invalid"). `withContent`
  for `mcp`: `serverIn`, `parseServer`, null when it can't be used or is disabled; the item gets `server`, unexpanded. `NOT_LOADED_YET` goes.
  A local clone (`opencode/localClones.js`) takes `child.openCode.server`.
- `opencode/manager.js`
  - `OPENCODE_PAUSING_KINDS` = script, agent, openCodeServer.
  - **A paused server is not published**: leave it out of the published items, after they were read from the snapshot. The snapshot itself keeps the file
    of the commit.
  - `getState`: paused servers like paused agents (row `paused`, `pausedCount`). A ticked server with `missing` names gets the warning
    `TICKETS_TOKEN isn't set where OpenCode runs` (several: `A and B aren't set…`). Not for an unticked one: a warning opens its rows.
  - `getDiff` of a server: only its entry, before and after, as `JSON.stringify({ [name]: entry }, null, 2)` and a newline, never the file, which holds the
    other servers.
  - `noticesOf`, `isPausedEntry`: servers count.
- `opencode/collisions.js`: servers in `resolveCollisions`. Names already in OpenCode's editor come in `builtins.servers`, and are said as `local`
  ("personal/project OpenCode item"): OpenCode has no server of its own.
- `opencode/index.js`
  - `ctx.mcp.transform((editor) => …)`: names from `editor.list()` into `builtins.servers`, `refreshLocalState()`, then for each active server: skip when
    `editor.get(name)` has one; expand; skip when `parseServer` refuses the result (an empty address, say); `editor.set(name, expanded)` in its own `try`, so
    that one bad server doesn't take the others along. `given.servers` = those set. Entries of the list can be a text, an object with a name, or `[name, config]`.
  - The editor is rebuilt at each run: our own servers of last time aren't in it.
  - `giveToOpenCode`: skills, commands and agents first, as now, then `ctx.mcp.reload()` **not awaited**. It takes as long as every new server needs to start (12 s for
    two slow ones; 30 s for one that hangs). A failure is logged without its text and leaves `behind` true. OpenCode queues overlapping reloads itself.
  - `loadedList` includes the servers, or an edit in a local clone isn't noticed.
  - `loadedItems` includes them.
- **Never** in `getState`, `resolved.json`, a log or an error: an expanded value, or OpenCode's `status.error`, which holds the expanded command line. A real one:
  `{"name":"bad","status":{"status":"failed","error":"NotFound: ChildProcess.spawn (/nope/S3CRET-CMD S3CRET-ARG)"}}`
- `opencode/snapshots.js`: `isUpToDate` passes over folders named `__pycache__` in the snapshot. Only those: any other added file still makes a new snapshot.
- `opencode/gui/tree.js`: "MCP server · paused", `1 paused MCP server` beside `1 paused agent`; an unloaded server's reason also says that a variable may be missing.

## 4. An automatic update asks

- `opencode/index.js`: each instance has `runningServers()`: its given servers whose status in `(await ctx.mcp.list()).data` is `connected`, as
  `{ repoKey, id, name, file, usesPluginRoot }`; [] when it can't be told. The manager gets a function that joins those of every instance of the same data
  folder (one entry per server). Answer of `ctx.mcp.list()`: `{"location":{…},"data":[{"name":"a","status":{"status":"connected"}},{"name":"off","status":{"status":"disabled"}}]}`
- `opencode/manager.js` `syncNow`: with `startup` or `timed`, `syncManaged` gets a `prepare` (`lib/sync.js`; it has been there for Cursor). It answers [] for `switching` or without
  running servers of that repository, before any git call. Else the servers `{ id, name }` for which
  - `usesPluginRoot`, and `git diff --name-only -z <head> <tree>` has a file below a ticked plugin's folder, or
  - `keyAt` differs between head and `tree` (null when it is gone).
  The result is `kind: 'waiting'`, which `repoStatus` already shows as "Update available". Not the manager's own `waiting`, which means another process.
- `syncNow` answers `questions: [{ repoKey, text }]` for those where `claimQuestion` says yes. Text: `Team plugins: an update of <repo> restarts the MCP server
  <a> (servers <a> and <b>), which stops what it is doing.`
- The repository in `getState` gets `restarts: [names]` while it waits, for the row's tooltip: `Updating restarts <names>. Sync installs it.`
- `opencode/gui/app.js` puts `questions` into the message it shares; `opencode/gui/init.js` shows it with the title "Team plugins: update available" and the
  actions **Update now** (a sync of those repositories only, without `timed`) and **Open Team Plugins**. A message without a question stays as it is.
  A button must be made in `init.js`: one of `app.js` fails.

## 5. Tests

Fast on Windows: `makeManager`, `makeBase`, `copyFixture`. New files `test/opencode-servers.test.js` (pure and session) and
`test/opencode-manager-servers.test.js`; small additions elsewhere. `openProject` gets a fake `ctx.mcp` with an editor rebuilt at each run. Each line is a test that fails
without its code:

1. `acceptedCommit`: the first recorded commit is gone from git, another clone's is taken; both hosts use it (source check for `extension.js`).
2. Expansion: each form; a value holding `${X}` isn't expanded again; unset, empty and default; missing names; a Windows path in `pluginDir`.
3. A local server (with `cwd`) and a remote one are set expanded; `resolved.json`, `getState`, the log and `load-errors.log` hold no expanded value, also when
   the reload fails with an error that has one.
4. Paused: a changed server is not set and not published, its neighbour is; accepted, it is set. An added one waits. Ticking its plugin again accepts nothing.
   A first tick accepts.
5. A, then B accepted, then A again: paused. A server deleted and added again with the same text: paused.
6. Upgrade: a record and a code cache written with `kinds` script and agent and code version 4, plugin ticked: its servers are paused, a changed agent still is.
7. An executable `opencode/mcp.json`: the servers of the accepted commit run, no script is paused for it.
8. The user's own commit isn't paused; a teammate's entry that the user's commit only gives its Cursor server is.
9. Cursor's kinds: a change in `opencode/mcp.json` pauses nothing.
10. `getDiff`: only the entry; before, after, added; a second update while it is shown is refused (`stale`).
11. Collisions: personal wins, also a disabled one; two teams' servers: the first in order wins and the other names it.
12. A local clone: loads without a pause, an edit reaches OpenCode, a linked `opencode/mcp.json` registers nothing while a personal server stays.
13. A `reload` that never ends delays neither a tick nor a sync.
14. A bad server (`editor.set` throws) doesn't stop the next one.
15. Marks: a change only in `opencode/mcp.json` marks the server, one only in Cursor's file doesn't; a record without the kind takes them as seen; the changes shown are the
    entry's only; a Cursor plugin named `opencode` keeps its marks (`lib/`).
16. `__pycache__` keeps the snapshot; another added file doesn't.
17. Asking: connected and uses the root, a file of the plugin changes, `timed` → `waiting`, one question, none the second time, nothing installed; `syncNow` without `timed`
    installs. No question when: not connected; the change is in a plugin that isn't ticked; an `npx` server and another item changes; no server runs. Asked when only the
    entry of an `npx` server changes.
18. GUI: the tree rows; the message with a question has both buttons, and **Update now** syncs only those repositories.

## 6. Documentation

`opencode/README.md`: a section **MCP servers** (states, variables and where they come from, secrets only in `environment` or `headers`, names already used, restarts at an update and the
question, servers keep their data outside the plugin folder, an edited script in a local clone); the table; **Pausing**. `docs/development.md`, `docs/code-shape.md` (the measurements, why the
reload isn't awaited, why paused servers are left out at the publication, `__pycache__`). `AGENTS.md`: it has 23,986 of 24,000 bytes, so shorten something for each addition.
`scripts/package-opencode.js` if it lists files.

## Not to do

No change to what the conversion writes. No restart logic for scripts. No polling of server states. No status or error of a server in the tree. Nothing about hooks or declared servers.
`scripts/opencode-live-test.js` is changed separately.

## Result (2026-12-26)

Built as specified. Final code: `22e4791` on the request's branch.

**Changed from the plan.**
- A server is published only when the installed commit's code has it and it isn't paused. The first version left out only the paused ones: an entry whose Cursor
  server existed only as an edit in the managed clone ran unchecked.
- The question compares the servers of the incoming commit's code with those of the installed one, by id and key, not only the entry of `opencode/mcp.json`. A plugin
  renamed with a `renamed` entry can so ask without need.
- The transform tells the windows when what OpenCode took has changed: it can run after they asked.
- A sync that starts when a broken `team-plugins.json` is repaired waits but asks nothing, as no window reads its answer.

**Review.** agy (Gemini Neon High), 2 rounds: 2 majors and 6 minors, all fixed; approved with one new minor, fixed afterwards in `22e4791`, which no reviewer saw.
`breaks:` 5 run, 0 noticed, 43 s (round 1 only). Each of those five gaps has a test now.

Checks on the final code:
- the suite on macOS: 1534 tests, none failed, 12 skipped; on Linux: 1534 tests, none failed, 28 skipped; the lint;
- `scripts/live-test.js`: 32 of 32 scenarios; `scripts/opencode-live-test.js`: all steps, OpenCode 2.6.7;
- 17 breaks in copies: a test failed for each, one of them after a test was added.

Not tested: Windows, which CI covers; servers of a local clone in the real OpenCode (unit tests only); a server that uses OAuth.
