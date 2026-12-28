# Ideas

Ideas not yet planned, reassessed on 2026-11-26 after the walkthrough (request 14), for adoption. Done since the
2026-11-22 review: Remote-SSH windows (request 04), several repositories (05), a reliable remote repository (06),
commands, agents and MCP servers selectable (0.6.0), authoring (08), share with team (09), rename (12), pull request
after Push to a branch (13), Getting started walkthrough (14). Each idea below becomes a numbered request when it's
picked.

## Top picks

Ranked for adoption. Two people must say yes before the walkthrough even starts: the **champion**, who creates and
fills the team repository, and each **teammate**, who installs the extension and must see why it's worth it. The
walkthrough assumes a team repository URL already exists. Request 26 covers having no repository yet (create one from
what you already have); request 29 (invite link) covers getting teammates in, and together they make a two-minute
demo. Pausing what an update changes (request 60) is the gate for an organisation-wide rollout. The update summary
(request 15) kept the value visible after day one. The check before pushing (request 16) keeps an adopted repository
healthy.

1. **Check a team repository without the extension** (2026-12-28). The check before a push runs only in Cursor. Whoever
   edits the repository with Git, from OpenCode, or on the hosting service's page can merge a skill with broken
   frontmatter, which every teammate then gets, or a link, which stops their updates. `lib/` needs neither Cursor nor a
   dependency (`readCatalog`, `pushProblems` in `lib/checks.js`, `lib/teamLinks.js`), so a command that prints the same problems and
   fails could run in the repository's own CI. To settle: where it is published (the npm package of the OpenCode plugin
   already carries `lib/`), and whether **Create team repository** offers the CI file. It matters more once
   90-one-repository-for-more-tools.md brings in people who don't have the extension.

## Onboarding follow-ups

- **Set up this project for the team.** Let the maintainer pick the plugins a project needs and review a diff that
  adds the repository and selection to `.vscode/settings.json`. Commit the setup so teammates discover it when they
  open the project. Builds on **Add to this project**. Not recommending the extension in `.vscode/extensions.json`:
  pushing people to install something puts them off rather than convincing them.

## Smaller follow-ups

- **Ask before new text too** (2026-12-28). Skills, rules and commands that others change are used at once: only code
  is paused. A text can still tell the agent to run anything, which the guides say. An option, off by default, could
  hold a repository's updates until they were looked at. Compare with pinning, below: it may be enough.
- **Pin and roll back updates** (after `60-review-executable-updates.md`, which is done: it can be picked now). Pin a
  tag or commit, and roll back the last applied update.
- **File patterns per plugin** (taken out of request 29 on 2026-11-28). A plugin declares patterns such as `**/*.py`
  in `marketplace.json`, and a project that matches them and has no `projectPlugins` list suggests the plugin. A weaker
  signal than a project list.
- **Check Cursor on macOS by hand.** The suite runs on macOS in CI and `scripts/live-test.js` runs there; what is left is one hand
  pass of the extension in Cursor on a Mac.
- **Author hooks and scripts from the tree.** On a plugin's right-click menu, offer **Add new hook** to choose an
  event and add a command to the plugin's hook configuration. Offer **Add new script** on both plugin and skill
  menus. Create the script in the selected plugin or skill and open it for editing.
- **Read repositories in the Agent Plugins layout** (parked 2026-12-28). The open standard
  (https://agent-plugins.org/specification, supported by Cursor, VS Code, Codex and Copilot) puts `plugin.json` at the
  plugin's root, with `skills/` and `mcp.json`. Tested with `readCatalog` on `main` at `3d4b988`: listed by
  `.cursor-plugin/marketplace.json`, such a plugin is already read, with its skill and its server. Without that file,
  nothing is found, whether the repository is the plugin or its folders are. The work: find those two layouts in both
  hosts, take the name, description and version from the root `plugin.json`, and deal with `${PLUGIN_ROOT}` in
  `mcp.json`, which Cursor doesn't expand (its documentation). Not checked: that Cursor loads such a plugin when the
  extension registers it. Worth picking when a team wants to follow a repository that has no Cursor files.
- Search and filter in the view.
- **Pick the files to commit**: checkboxes in Local changes, so **Commit and push** leaves half-done edits out.
- Show in the view the `projectPlugins` entries that match nothing, instead of only in the log (the catalog warnings
  show in the view since request 16).
- Sync when the window gets focus again, if the last check is older than a few minutes.
- Isolated live runs in a Remote-SSH window (not probed).
- Hiding Cursor's sign-in screen during the isolated live runs.
- Running `scripts/live-test.js` on Linux (not checked: the Cursor path and the kill are written for it, but never
  run).
- **Align team `readCatalog` with undeclared root `SKILL.md` and recursive default `rules/`** (2026-11-30 review of
  request 35). Cursor's `72467.Y_` loader loads an undeclared root `SKILL.md` and walks default `rules/` recursively
  (`.md`/`.mdc`/`.markdown`), while `readCatalog` (`includeDeclared: false`) reads only flat `rules/*.{md,mdc}` and no
  root skill. Check partial-copy ownership, filtering and update marks for both before changing `readCatalog`.

## OpenCode

From the roadmap and architecture advice of 12-opencode.md. MCP server status and reconnect is
86-opencode-server-status.md.

- **Diagnostics.** A log file: `opencode/index.js` throws away every message `lib/` logs, such as a cleanup that failed.
  Keep credentials and expanded MCP commands out of it.
- **Check Git**: explain authentication, `PATH` and environment differences between Desktop and a terminal.
- **Apply repository presets**, to reuse the team's onboarding choices.
- **Change branch from the repository menu**, instead of editing `team-plugins.json`.
- **A selection per project**: every project now gets the same one. Limit tools and instructions to the projects that
  need them.
- **Search and filter the tree**: active, paused, outdated or unsupported items in large catalogs.
- **Context cost estimate**, from `lib/context.js`.
- **Read-only status in the command line**: the active, excluded and paused items.
- Splitting `opencode/manager.js`: 13-opencode-manager-split.md.

## Parked

- A company index repository that lists the team repositories: only worth it beyond a handful of teams; presets and
  `projectRepositories` cover discovery meanwhile.
- A commit message proposed from the list of changed files: small value.
- Preview a skill before enabling it: clicking an item already opens its file.
- Usage statistics (which skills the agent actually uses): Cursor exposes no API for it.
- Real clicks in the isolated Cursor (live tests, layer 3; was request 11): scenarios that click the workbench
  through the Chrome DevTools Protocol (a tree checkbox, a notification button, a context menu, the status bar item)
  and attach a screenshot of each step. Blocked: Cursor's release build refuses `--remote-debugging-port`,
  `--remote-debugging-pipe` and `--inspect*` and exits (probe, Cursor 3.32.4, 2026-11-25). Considered and set aside:
  workbench commands from the extension host (no checkbox, context menu or status bar click, no screenshots) and
  Windows UI Automation (Windows only, a driver outside the repository's plain JavaScript, brittle). Revisit if Cursor
  allows the switch again.
- One function for all the timers of the OpenCode plugin (E in 11-opencode-architecture.md): when a sixth timer is needed.
- OpenCode-native authoring, pushing changes, hooks and translating glob-scoped rules (deferred by 12-opencode.md): the
  first two overlap with what Cursor does, the others need a clear account of how their behaviour would carry over.

## Dropped

- Self-update from a VSIX carried by the team repository: publishing to Open VSX gives auto-update, local and remote.
- One window runs the update timer for all windows: `recentlySynced` (0.2.3) already skips redundant syncs; one timer
  instead of one per window gains little.
