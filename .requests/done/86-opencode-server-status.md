# 86. OpenCode: show whether a team MCP server works

**Status.** Agreed on 2026-12-27, for OpenCode 0.2.0. Built the same day. Plan and results: 86-opencode-server-status.plan.md.

## Problem

A team server can be ticked, accepted and loaded, and still not work: its token isn't set, its program isn't installed, or it needs a
sign-in. Its row in the Team Plugins tree then looks like that of a server that works. The guide (`opencode/README.md`,
**Troubleshooting**) sends the user to `opencode mcp list` and to a terminal.

Example: a teammate joins, ticks `review` and asks for their tickets. The model has no such tool. The tree shows `tickets` ticked, with
nothing wrong unless a variable is missing.

## Measured before writing

OpenCode 2.6.7, macOS, 2026-12-27, an isolated `opencode-cli serve` with a probe plugin that gave it nine servers.

| Server | `status` | `error` |
| --- | --- | --- |
| Works | `connected` | |
| Its program ends at once (code 3, a line on stderr) | `failed` | `Connection closed: MCP server process exited with code 3: ` and the line |
| Its program doesn't exist | `failed` | `NotFound: ChildProcess.spawn (no-such-program SECRET-ARG)`: **the whole command line** |
| Never answers | `pending`, still so after 30 s in one run | |
| HTTP 401 | `needs_auth` | `Unauthorized` |
| HTTP 500 | `pending`, then `failed` | `Error POSTing to endpoint: ` and the body of the answer |
| Nothing listens | `failed` | `... ECONNREFUSED ...` |
| `disabled: true` | `disabled` | |
| `enabled: false` | `connected`: this field does nothing | |

- `ctx.mcp` has `list`, `transform` and `reload`. It has no call to connect a server.
- `ctx.event.subscribe()` gives `mcp.status.changed` with the server's name, also when the process of a connected server is killed. So
  nothing has to be polled.
- `reload()` alone doesn't try a failed server again, also after its cause is repaired, nor one that was killed.
- A failed server that one reload leaves out and the next gives again **is** started again, and connects once its cause is repaired. The
  other servers weren't restarted. Not tried on a killed one.
- The server has `POST /api/experimental/mcp/{server}/connect`. It started a failed server and a killed one again. It is marked
  experimental, and answers 204 also when the connection fails. A page of ours would need the `server-write` right for it; it has
  only `server-rpc` today.
- Desktop has its own list of MCP servers in a session's header, with a switch per server, the error, and the sign-in (found in the texts
  of its program and the description of its built-in `details` plugin; not opened, and not checked with a server that a plugin gives).

## Proposed

1. **State on the server's row**, for a ticked server that is loaded in this project:

   | `status` | Row |
   | --- | --- |
   | `connected` | nothing added |
   | `pending` | `starting` |
   | `needs_auth` | `needs a sign-in`, with a warning |
   | `failed` | `not connected`, with a warning |
   | `disabled` | `turned off in OpenCode` |

   The row follows `mcp.status.changed`. The state is that of the project that the page shows.
2. **The reason in the tooltip, in our words.** OpenCode's `error` is never shown, stored or logged: it can hold a token
   (`docs/code-shape.md` has the rule). It is only sorted into one of a few fixed texts: the program wasn't found, it ended (with its exit code), the
   address doesn't answer, the server answered with an error (with the HTTP code), anything else. A missing variable is named first, as today, since it is
   the likely cause. The tooltip says where the full error is: Desktop's own list.
3. **Try again** on the row of a server that failed or needs a sign-in: it is left out and given again, in every open project where it is so. No new
   right for the plugin.
4. The guide's troubleshooting table and its **Connected** row follow.

## Not in this request

- Signing in, and turning a server on or off: Desktop does both.
- **Check git.** In Cursor it checks git's version, name and e-mail, mostly for pushing, which OpenCode doesn't do. What a user needs here is
  the reason of a failed sync, which the row already has. Checking what a missing git looks like there is worth its own small probe.
- Showing the state in the command line: `opencode mcp list` has it.

## Checked before the plan

OpenCode Desktop 2.6.7, macOS, 2026-12-27: a sandboxed copy with a probe plugin that gave 17 servers to three locations (the app's own and two
projects).

- **Desktop's own list has them all.** It is under **Session details**, **MCP**, in a session's header: a colored dot, a switch, **Details for
  (name)** on a failed one and **Sign in to (name)** on one that needs it. It needs an open session.
- **Left out and given again** starts a failed server and a killed one again, in about 50 ms, with two `reload()` one right after the other and none
  awaited. Only the project that does it is changed: the same server stayed failed in the other one. The other servers kept their processes, and a
  server that hangs didn't hold it up.
- **A server that hangs** is `pending` for 30 s (remote) to 37 s (local), then `failed` with `Request timed out`.
- **Events reach every instance, those of the other projects too**: each has `location.directory`, spelled as in `ctx.location.directory`, also for a
  project opened through a link. So an instance keeps only its own. `subscribe({ types })` gives an async iterator, and its `return()` ends it.
- `list` right after an event has the new status. One start gives two or three events per server, so they are gathered before the windows are told.
- **Turned off in Desktop**: `disabled`, in that project alone. It stays so after a `reload()` and after another server was tried again. Left out
  and given again, it comes back on: **Try again** isn't offered for it.
- `list` wasn't made to fail. When it does, nothing is known, and the row says nothing.

More texts of `error`, raw. Those of 404 and 500 hold the body of the answer, and the one of a program that ended holds its stderr:

| Server | `status` | `error` |
| --- | --- | --- |
| Ends with code 3 | `failed` | `Connection closed: MCP server process exited with code 3: SECRET-STDERR` |
| Killed, at its start or later | `failed` | `Connection closed: MCP server process exited` |
| Not executable | `failed` | `PermissionDenied: ChildProcess.spawn (/…/good.js SECRET-ARG)` |
| Its `cwd` doesn't exist | `failed` | `NotFound: FileSystem.access (/…/nope)` |
| HTTP 403 | `failed` | `Version negotiation failed: the server denied access (HTTP 403)` |
| HTTP 404 | `failed` | `Error POSTing to endpoint: SECRET-BODY (HTTP 404)` |
| HTTP 500 | `failed` | `Error POSTing to endpoint: boom SECRET-BODY (HTTP 500)` |
| Answers with a web page | `failed` | `Version negotiation probe failed: the server answered with an unusable reply (Unexpected content type: text/html)` |
| Unknown host | `failed` | `Version negotiation probe failed: getaddrinfo ENOTFOUND no-such-host.invalid` |
| Nothing listens | `failed` | `Version negotiation probe failed: ECONNREFUSED: Unable to connect. Is the computer able to access the url?` |

What follows for the proposal:

- A 401 also comes from a wrong or missing token, which no sign-in repairs. The tooltip of `needs a sign-in` names both.
- The settings page asks the app's own location (the home folder), so its state isn't that of an open project.

## Decisions (the user, 2026-12-27)

- **Try again** is included, also if Desktop's own switch does the same: the user is on that row.
- **Check git** is out.
- **Try again** starts the server in every open project where it isn't connected, from the settings page as from the panel: a click on the settings
  page would else repair the home folder alone. Projects where it works, or where it was turned off in OpenCode, are left alone.
- agy reviews the code.
