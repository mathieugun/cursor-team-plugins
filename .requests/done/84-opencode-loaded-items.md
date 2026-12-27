# 84. OpenCode 0.1.1 — keep track of what each project actually loaded

Findings D, F and G of 12-opencode.md. An edit must reach its project, a refused server must be retried when the
user asks, and a user must be able to turn off a selected agent even while a replacement waits for approval.

## D. A late transform must not hide another item's edit

`opencode/index.js` refreshes the state from disk in several transforms. A delayed MCP transform can read a new
skill before the watcher checks it. Comparing the next read with that state then misses the edit.

- Compare the desired items with what the host successfully received for each kind in that project. An
  independent transform may update its own registration. Reading the other items doesn't acknowledge their edits.
  Include changes to content, permissions, names, order and paths even when IDs and generation stay the same.
- Keep this distinction in memory. Reuse the current registration bookkeeping where possible. Keep per-project
  collisions, the shared watchers, serialized checks, retries after partial failures and rules applied at the next
  message. Avoid reloading an unchanged project on every check.
- Preserve the asynchronous MCP reload. A slow server must never hold up a tick or a sync.

## F. Make the promised retry work

When `editor.set` refuses one server the transform continues with the others. **Sync now** must try that registration
again even if nothing on disk changed. Clear the need to retry on success or when the server is no longer wanted.
Don't turn a persistent refusal into continuous reloads. A paused, disabled or shadowed server is intentionally
absent. Keep expanded variables and the host's raw errors out of UI responses, persistent data and logs.

This concerns handing a definition to OpenCode. Connection status and reconnecting a server that OpenCode already
registered are separate feature ideas.

## G. Let users turn off a selected agent while its replacement is unusable

- In the shared settings and panel tree, allow an individually selected catalog item to be unticked even if the
  incoming version is disabled or invalid. Keep the reason visible, say when a previous version is loaded and
  keep the applicable **Show changes** and **Accept** actions while it waits.
- Unticking removes the running version without accepting the pending change or disturbing siblings. Keep the
  existing selection semantics for a whole plugin with exclusions and for individual choices.
- Don't let the new control enable an unusable version. Synthetic rows for orphans or declared paths have no
  selection of their own.

## Done when

- In a deterministic fake host, register a local skill, edit its body, invoke a late MCP transform and only then
  let the watcher check. Assert the new body passed to the skill editor. Repeat with **Sync now** as the first
  check. Subsequent unchanged checks do no more work. Include an agent permission edit and two projects with
  different collisions. Check the host callbacks directly, since the current IDs can be identical.
- Make a fake editor refuse one server once. A second server remains available. A manual sync retries and registers
  the first with unchanged files. Cover repeated refusal, removal before retry, a late transform, a rejected reload
  and a reload that never finishes. Check that the host error containing a dummy secret is never exposed.
- Change a running agent to `disabled: true` in a teammate's update. Before accepting, verify the old body is
  active and the row has an operable checkbox. Untick it and verify publication, host registration, the approval
  record and sibling selections. Test both a whole-plugin tick and an individual tick.
- Extend the relevant cases in `test/opencode-local-watch.test.js`, `test/opencode-servers.test.js`,
  `test/opencode-manager-agents.test.js` and `test/opencode-gui.test.js`. Exercise the agent checkbox in
  `scripts/opencode-live-test.js`. Keep the CLI free of Git, locks, syncs and watchers. Update `opencode/README.md`
  and `docs/code-shape.md`.

No shared manager, new on-disk registration record or general reorganization of `opencode/manager.js` is requested.

## Measured (OpenCode 2.6.7, macOS, 2026-12-27)

A probe plugin in the app's own command-line server, with a home of its own, in the sandbox of `scripts/opencode-live-test.js`.

- D, F and G reproduce at `6da6bbf` as in the review. For G, `toggleItem` with `checked: false` already works: only the checkbox is missing.
- OpenCode runs the first transforms after `setup` has returned. `ctx.<kind>.reload()` runs its transform before it gives control back, also
  while an earlier MCP reload waits for a server.
- OpenCode runs all transforms again by itself when a skill of the project, its settings or the global ones change: MCP twice, then
  skills, commands and agents, over about 100 ms. An edit that lands between two of them is the real case of D.
- **An error that leaves a transform ends every later reload of that project, of every kind.** `reload()` still resolves, no transform runs,
  and a change of the settings doesn't help. Only `ctx.mcp.transform` caught the errors of its editor.
- `editor.set` and `editor.add` only check the shape (`SchemaError`). The same entry is refused each time. Refused: a number as `timeout`
  (`Expected object`), a fraction in it, an unknown `protocol`. Not refused: a missing program, a bad address, an empty command.
  `parseServer` accepted a number as `timeout`, so such a server never loaded.
- No name, description or text of a skill, command or agent that was tried is refused.

## Decisions (the user, 2026-12-27)

- **F: a refused item says so, and a manual sync tries again.** The row says that OpenCode refused the entry and that it probably has to be
  corrected in the repository. **Sync now** and a repository's **Sync** give it again, once each. Startup, timed syncs and the check
  after an edit don't. The user knows that the retry can't succeed today with unchanged files.
- **G: a checkbox only while there is something to stop**: the item is ticked and an earlier version is published or loaded. Hooks,
  unsupported rules and what never ran keep a plain row. Once unticked, the checkbox is gone until a version that loads arrives; its tooltip says so.
- **Two bugs found by the probes are fixed here too**:
  - a `timeout` that isn't an object of whole numbers is an error of the entry, in both hosts;
  - no error leaves a transform. A refused skill, command or agent is left out and noted, as a server is. When the team's rules can't be put
    after the user's for one agent, its messages fail, as when that transform can't be registered.
- The reviewer is agy.
