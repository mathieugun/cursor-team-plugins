# 86. Plan and results

Read 86-opencode-server-status.md first, **Checked before the plan** and **Decisions** above all. They win over this plan.

## Changes

### `opencode/connection.js` (new, pure)

`connectionOf(status)`: from the `status` object of one server in `ctx.mcp.list()`, gives `{ status }`, plus `reason` and maybe `code` for a failed
one. Only fixed words and small numbers leave this function, never a piece of `error`. An unknown `status` gives null.

| `reason` | `error` |
| --- | --- |
| `no-program` | starts with `NotFound: ChildProcess.spawn` |
| `not-allowed` | starts with `PermissionDenied: ChildProcess.spawn` |
| `no-folder` | starts with `NotFound: FileSystem.access` |
| `ended`, `code` when there is one | starts with `Connection closed: MCP server process exited`, then ` with code N` |
| `no-answer` | is `Request timed out` |
| `unreachable` | starts with `Version negotiation`, and has `ECONNREFUSED` or `ENOTFOUND` |
| `http`, `code` | starts with `Version negotiation` or `Error POSTing to endpoint`, and ends with `(HTTP NNN)` |
| `other` | anything else, also no text |

Test it with the raw texts of the request's two tables, which came from the real OpenCode.

### `opencode/index.js`

- **States.** `connections()`: for each of `givenServers`, `{ repoKey, id, ...connectionOf(status) }`, from `ctx.mcp.list()` by name. A server that the
  list lacks has none. When `list` fails: `[]`, and nothing is thrown or logged but a fixed text. `getContextInfo` awaits it and passes
  `connections` to `getState`.
- **Events.** `watchServers()`: subscribes once with `ctx.event.subscribe({ types: ['mcp.status.changed'] })`, an async iterable of
  `{ type, location: { directory }, data: { server } }`. Keep only events whose `location.directory` is `ctx.location.directory` and whose server is in
  `givenServers`: **each instance receives those of all projects**. 200 ms after the first one (a later one doesn't move it back), work out
  the states and, when they differ from those last sent, `emitStateChanged`. Compare with what this timer last sent, never with what a
  `getState` answered: another window may have asked in between.
  - It starts in `followed`, **before** the answer is awaited, or a change between the two is lost. So a command-line session, which receives only `reload`,
    never subscribes. No `ctx.event`: nothing happens.
  - When the iterator ends or throws, the next `followed` subscribes again. `dispose` calls the iterator's `return()` and clears the timer. The
    timer is `unref`ed.
- **Try again.** `retryServer({ repoKey, id })` on the instance: when `connections()` says `failed` or `needs_auth` for that server, note it in
  `leftOut` and call `reloadServers()`. The transform passes over a server in `leftOut`, takes it out of `leftOut`, and once it is done asks for one more
  `reloadServers()`, outside the transform's own call. The transform decides, and not the caller, as nothing says when a reload runs it. A server passed
  over this way stays in `given.servers.items` and `givenServers`: else its row says `not loaded in this project` for a moment. It never throws: `inInstances`
  logs messages.
- The RPC method `retryServer` runs it with `inAllInstances`. `repoKey` and `id` must be texts, else a `validation` error. Declare it in `opencode/rpc.js`.
  Its answer is `{ retried }`, the number of projects.

### `opencode/manager.js`

`getState` takes `connections` and gives a loaded item `connection: { status, reason?, code?, ref: { repoKey, id } }`. Ids go through `currentIds`, as those of
`shadowedItems` do; `ref` is what the project was given, unchanged, for `retryServer`.

### `opencode/gui/tree.js` and `opencode/gui/init.js`

For a ticked, loaded server with a `connection` and nothing from `difference`. Not on a paused row.

| | Detail | Tone | Tooltip |
| --- | --- | --- | --- |
| `connected` | nothing | | |
| `pending` | `starting` | none | `OpenCode is starting it.` |
| `needs_auth` | `needs a sign-in` | warning | `Its server asks for a sign-in or a valid token. Sign in from a chat of this project, under Session details, MCP, or check its token.` |
| `failed` | `not connected` | warning | the reason, then `The full error is in a chat of this project, under Session details, MCP.` |
| `disabled` | `turned off in OpenCode` | none | `Turn it on again in a chat of this project, under Session details, MCP.` |

Reasons: `Its program wasn't found on this computer.` / `This computer doesn't let its program run.` / `The folder it runs in (cwd) doesn't exist.` /
`Its program ended with code 3.` or `Its program ended.` / `It didn't answer in time.` / `Its address can't be reached.` /
`Its server answered with an error (HTTP 500).` / `OpenCode couldn't connect to it.`

- The item's warnings (a variable that isn't set) come before the reason. The word `warning` isn't added to the detail beside `not connected` or
  `needs a sign-in`.
- `failed` and `needs_auth` have the action `retry`, **Try again**, icon `refresh`, first in the list, with `alwaysShowActions`. A click on the row does what it
  did. `init.js` calls `retryServer` with `ref`, shows an error as the other actions do, then `invalidate()`.
- `gui/` requires nothing outside its folder: the texts are in `tree.js`.

### Documents

- `opencode/README.md`: the **Connected** row of **An item is missing**, and a point in **MCP servers**. A variable that was just set still needs
  `opencode service restart`: **Try again** doesn't read variables again.
- `docs/code-shape.md`, under **Team MCP servers**: events of every project, why the transform decides, the measured times, what `error` may hold.
- `AGENTS.md`: `connection.js` in the list of `opencode/`. The file stays under 24,000 bytes.

## Tests

The fake of `test/opencode-reloads.test.js` runs the transforms as OpenCode does; give it a `list` with states and an `event.subscribe`.

| Behaviour | Fails when |
| --- | --- |
| Each raw text gives its reason; a secret in any of them is in no answer, log or file | `error` is passed on |
| The state is on the row of the right item, also after a repository is renamed; none when `list` throws or lacks it | ids aren't followed |
| An event of this project tells the windows once for several; one of another project, or of a server that isn't the team's, doesn't | the location isn't compared |
| The same states again tell nothing; a `getState` between the event and the timer doesn't swallow the change | the answer is the baseline |
| Only `reload` was called: no subscription. After `dispose`: ended, no timer | it starts in `setup` |
| Try again: one run without the server, one with it, neighbours in both; the row stays loaded | one reload only |
| Try again in two projects: failed in both, both; connected or disabled in one, that one isn't reloaded | all are reloaded |
| Try again while a `reload` never ends, and when `list` or `reload` rejects: the answer comes, no secret in the log | it is awaited |
| Rows, tooltips, order with a missing variable, the action and its RPC call | |

Live (`scripts/opencode-live-test.js`), a step after the refused server: a server that prints the token on stderr and ends with code 3 until a file exists. Its row says
`not connected` in the settings page, and the tooltip has the code. The token is in no element on screen, no answer of `getState` and no file of the plugin's data folder.
The file is made, **Try again** is clicked: connected in both projects, and `tickets` wasn't started again. Its processes are killed: the row
says `not connected` without a click. Leave the servers as the next steps expect them.

Baseline: 1,587 passed, 12 skipped (macOS, 31 s).

## Not to do

No polling, nothing stored, no call of OpenCode's `connect` route, no new capability in `plugin.toml`, no sign-in, no version change.

## Results

2026-12-27, macOS, Node 24.24.0, OpenCode 2.6.7.

- Suite: 1,600 passed, 12 skipped (1,587 and 12 before). Linux: 1,584 passed, 28 skipped. Lint clean.
- `scripts/opencode-live-test.js`: all passed, with one new step: a server that prints its token and ends, **Try again** in every project,
  a killed one seen without a click, and one turned off in a project left off.
- 13 behaviours were broken in copies, one at a time: a test failed each time.
- Beyond the plan: a window that is answered something else than what was last sent makes the next look tell the windows. Else a row could stay on
  `starting` when a new try ended in the same failure.
- agy, one round: approved, with six minor findings. One was a bug: **Try again** did nothing for a server whose repository had just been renamed, as it
  was left out by its id. It is by its name now. The other five were gaps in the tests, and have a test. agy has not seen these fixes.
- As for any new warning, a server that newly fails opens its plugin's rows once, also when the user had folded them.
- Not tested: Windows (its texts for a program that isn't found may differ: the reason is then the general one), a real sign-in, and a `list` that
  fails in the real OpenCode.
