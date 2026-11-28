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
demo; the first pick below is the gate for an organisation-wide rollout. The update summary, which kept
the value visible after day one, is request 15; the check before pushing, which keeps an adopted repository healthy,
is request 16.

1. **Review executable changes before they run.** When an update changes hooks, MCP servers or scripts, show the diff
   and ask before applying it. Today a team commit reaches everyone's agent with no check. Not a convincer for one
   developer, but what a lead or security team asks before rolling the extension out widely. Follow-up: pin a tag or
   commit, and roll back the last update.
2. **One repository for Cursor and Claude Code** (to check). Claude Code's plugin format
   (`.claude-plugin/marketplace.json`, skills, commands, agents, `.mcp.json`) is close to Cursor's: a repository that
   serves both lets a team using both tools adopt it as its one source of truth. Writing both manifests (when creating
   a repository or a plugin) looks cheap; syncing into Claude Code itself is out of scope. First check how far the two
   formats really match.

## Onboarding follow-ups

- **Set up this project for the team.** Let the maintainer pick the plugins a project needs and review a diff that
  adds the repository and selection to `.vscode/settings.json`. Commit the setup so teammates discover it when they
  open the project. Builds on **Add to this project**. Not recommending the extension in `.vscode/extensions.json`:
  pushing people to install something puts them off rather than convincing them.
- **Try it with a sample project.** Add a walkthrough option with a small bundled catalog and one sample task. Enable
  a shared review skill and see it used in a new chat without setting up a remote or getting repository access.
- **Show the contribution workflow in a short README animation.** Do this once **Create a team repository from what
  you already have** ships. Put the animation near the top of the extension README and verify it renders on the
  extension's details page. Briefly show the maintainer creating a team repository from existing rules or skills,
  then spend most of the animation on a teammate improving a shared skill in the chat where they found the problem.
  Show the diff under **Local changes**, then **Push to a branch** and the pull or merge request page. Use a teammate
  who can push a branch. [Cursor's Team Marketplace docs](https://cursor.com/docs/plugins#publish-a-skill-to-your-team)
  describe updating your own published skill, and teams with an imported Git repository can use their host's review
  workflow. The animation should show how Team Plugins takes a teammate from editing the shared skill in use to
  proposing the change for review.

## Personal plugin branches for Remote-SSH

Publish plugin work in progress from the local Cursor window and pick it up in an SSH window. Both windows already
read the same user setting for the repository and branch, but each machine has its own clone. A branch carries the
committed files between machines through the Git remote.

- Show the current branch and the team's default branch on the repository row. Offer **Switch branch** and
  **Create branch**. The picker also works for existing branches such as `stable` and `beta`. Make it clear that
  choosing a branch affects both local and SSH windows. If a clone has edits that prevent switching, keep them and
  report which machine could not switch.
- Add **Publish work in progress** to publish existing edits, including edits made directly by an agent and new
  untracked plugins, to a personal branch. Change the shared branch setting only after the push succeeds. Unlike the
  existing **Push to a branch** review flow, publication should leave the authoring clone following the personal
  branch. Later updates can use **Commit and push** and the existing sync. A plugin in **Drafts** needs to be moved
  into the repository before it can be published.
- When an authoring command writes to a managed repository on the team branch, offer to switch to or create a
  personal branch before continuing. Use the same prompt for creating plugins and items, renaming, sharing, and
  moving a draft into a repository.
- Keep the personal branch out of shared project settings when using **Add to this project**. Work pushed to a
  branch is visible to readers of its Git repository. Bring team updates into the personal branch with a Git merge.

Start with **Publish work in progress** and **Switch branch** so the workflow also covers edits made outside the
extension's commands. Add the authoring prompts afterward.

## Smaller follow-ups

- **Presets in `marketplace.json`** (taken out of request 29 on 2026-11-28: enabling every plugin of a new repository is
  enough for now). Named sets of plugins ("backend", "data") that follow a person's role: when a repository is added
  (by the invite link or otherwise), a quick pick offers them. Project lists (`projectPlugins`) follow the codebase, so
  the two don't overlap. The invite link would then carry `preset=`.
- **File patterns per plugin** (taken out of request 29 on 2026-11-28). A plugin declares patterns such as `**/*.py`
  in `marketplace.json`, and a project that matches them and has no `projectPlugins` list suggests the plugin. A weaker
  signal than a project list.
- **Check macOS** (no Mac available yet, 2026-11-28). Add `macos-latest` to the CI matrix and do one hand pass in
  Cursor on a Mac. Never run there: the case-folding code (APFS is case-insensitive by default, like NTFS), the
  process-group kill of a stopped git, `scripts/live-test.js`.
- **Author hooks and scripts from the tree.** On a plugin's right-click menu, offer **Add new hook** to choose an
  event and add a command to the plugin's hook configuration. Offer **Add new script** on both plugin and skill
  menus. Create the script in the selected plugin or skill and open it for editing.
- **MCP server readiness** (reworked 2026-11-28). A server that misses its token or its command fails silently in
  Cursor, which is the worst first day after an invite. Tokens passed as environment variables (`${env:NAME}` in
  `env`, `headers` or `url`) are cumbersome: a lasting variable to set, and a Cursor restart before it is seen. Cursor's
  stdio servers also accept `envFile`, so the team convention can be one file per user outside the repository, such
  as `"envFile": "${userHome}/.cursor/team.env"`: the shared `mcp.json` holds no secret and each person fills their
  own file. Remote (HTTP) servers have no `envFile`; most use OAuth, where Cursor shows the sign-in and no token is
  handled.
  - Show on an MCP server item what is missing: the `envFile` itself, a name a server references that the file or
    the environment doesn't hold, its command not on PATH (`npx` needs Node, `uvx` needs uv, `docker`).
  - Suggest `envFile` with a per-user file in the authoring and Create team repository flows (the latter already
    removes secrets from scanned servers).
  - Probe first (Cursor docs, 2026-11-28, don't say): whether `${userHome}` is expanded in `envFile` (the documented
    interpolation fields are `command`, `args`, `env`, `url` and `headers`), how a relative path is resolved, and
    whether `envFile` works in a plugin's `mcp.json` and in a Remote-SSH window.
- Search and filter in the view.
- **Pick the files to commit**: checkboxes in Local changes, so **Commit and push** leaves half-done edits out.
- Show in the view the `projectPlugins` entries that match nothing, instead of only in the log (the catalog warnings
  show in the view since request 16).
- Sync when the window gets focus again, if the last check is older than a few minutes.
- Isolated live runs in a Remote-SSH window (not probed).
- Hiding Cursor's sign-in screen during the isolated live runs.
- Running `scripts/live-test.js` on Linux (not checked: the Cursor path and the kill are written for it, but never
  run; macOS: see **Check macOS**).
- **Refresh cost on a large catalog** (2026-11-27 review). Each apply rereads every catalog synchronously, and each
  skill or rule parses and lints its frontmatter three times (`frontmatterField`, `checkItemText`, `itemContext` in
  `catalog.itemChild`). Measure an apply on a catalog of a few hundred items first; reuse one parse result only if it
  shows.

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

## Dropped

- Self-update from a VSIX carried by the team repository: publishing to Open VSX gives auto-update, local and remote.
- One window runs the update timer for all windows: `recentlySynced` (0.2.3) already skips redundant syncs; one timer
  instead of one per window gains little.
