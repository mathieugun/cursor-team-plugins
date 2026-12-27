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
