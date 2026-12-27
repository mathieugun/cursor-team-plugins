# 85. OpenCode 0.1.1 — explain installation, compatibility and trust

From the documentation section of 12-opencode.md. Finish after 82-opencode-settings.md, 83-opencode-sync.md
and 84-opencode-loaded-items.md so the examples and recovery instructions match the shipped behavior.

Someone arriving from the Cursor repository or npm should be able to install the plugin, load a team skill,
understand what runs and diagnose a missing item without reading developer notes.

## First use

- Link prominently from `README.md` to the standalone OpenCode guide. Keep the main guide aimed at Cursor users.
  Use a link that works when viewed outside the repository. Mention the companion plugin in the conversion section.
- In `opencode/README.md`, give a short path from one installation method through Desktop approval, adding a
  repository, ticking a plugin or item and checking it in a project. Explain when to start a new CLI session.
  Keep the existing warning about installing twice and the effect of restarting the service.
- State the tested OpenCode version and the Git requirements for Desktop sync, including non-interactive access.
  Distinguish tested versions from any verified minimum. Explain how Desktop's environment can differ from a shell.
- Use distinct repositories in the config example so both entries take effect. Explain the local override
  separately. Show a realistic item ID and exclusion. Include no real credentials.

## What runs

- Add a compact Cursor/OpenCode comparison covering global and project selection, presets, authoring, supported
  items, updates and approval behavior. Distinguish OpenCode Desktop management from CLI loading.
- Explain the initial baseline, what ticking an item accepts, future items under a whole-plugin tick, the limits
  of matching Git author email, edits in managed and local clones, and the limits of script detection. Explain
  that unpaused instructions can still ask an agent to run commands. Spell out what keeps running while an agent,
  server or script is paused and when a connected server's restart requires a decision.
- Give a worked conversion of a read-only Cursor agent and an MCP server with a variable. Show source and
  generated paths, the effective permissions, what needs human review, and what to commit. Use a `.mdc` or
  `.markdown` agent to show that the relative folders and stem are preserved and the output ends in `.md`.
  Use the converter to check the example. Keep the npm guide self-contained.

## Troubleshooting and consistency

- Explain what to do when a repository or item is absent, a branch switch fails, configuration is rejected,
  an item is shadowed, a variable is missing or registration fails. Describe where to look in Desktop and
  what `load-errors.log` records. Distinguish selection, publication, registration and a connected server.
  Cover credential-bearing URLs and linked settings using the behavior chosen for 82-opencode-settings.md.
- Update the description in `opencode/gui/plugin.toml` to include agents and MCP servers. Correct the obsolete
  claim in `docs/code-shape.md` that agents aren't registered. Keep host probes and implementation details in
  developer documentation.

## Done when

- Check the getting-started steps against the isolated Desktop and CLI scenarios. Validate the JSON example with
  the config reader and verify that both managed entries survive normalization. Compare both conversion examples
  with actual converter output. Check that every referenced action exists in the named host.
- Build and verify the OpenCode tarball. Inspect its root README and GUI manifest, including links as seen from npm.
  Check that the main README's link works from the packaged Cursor extension too.
- Keep both guides about current behavior. No release history, version bump, publication or implementation of
  later feature suggestions belongs to this request.

## Measured before writing (2026-12-27, OpenCode 2.6.7 on macOS, git 2.56.1, Node 24.24.0)

Probes with the manager on temporary repositories, the converter, and the live test's sandboxed copy of the app.

- **The command line shares Desktop's server.** `opencode` and `opencode run` use the background server unless `--standalone` is given: a
  `run` in a second folder loaded a probe plugin in the process that Desktop had started. So what is ticked in Desktop reaches those sessions
  as it reaches another project. Only `--standalone` and `opencode serve` read the published list once, at their start. The guide says
  "the next CLI start" for all.
- **The server has the environment of whoever started it.** Started by Desktop on macOS, it had the variables of `.zprofile` and `.zshrc`, although the
  app was given none; the guide says that they may be missing. Started or restarted from a terminal, it had that terminal's variables, also with
  Desktop open afterwards. It outlives the app. Linux and Windows weren't tried.
- **A tick accepts what is paused.** Unticking a plugin with a paused script, agent and server, then ticking it again, left nothing paused. A
  script that a teammate had added to an unticked plugin was accepted by the tick, without a question.
- **The author email is only text.** A commit by someone else with the user's email was not paused.
- **Script detection** goes by extension or executable bit: a new file without either (`#!/bin/sh` in `noext`) was published, as was a new skill
  that tells the agent to run a command. The same bytes as an accepted script are accepted.
- **What runs while paused**: the earlier script and the earlier agent; no version of the server.
- An uncommitted edit in `repos/` runs. When a teammate changes the same lines, the repository stops at `updates paused: conflict`, and Desktop has
  no action to resolve it.
- The config example keeps one of its two entries; two different repositories both stay.
- `agents/security/auditor.mdc` gives `opencode/agents/security/auditor.md`. `readonly: true` gives `shell: ask`, not a refusal.
- git 2.38 is checked only before local edits are merged with an update. No older git and no other OpenCode was tried.
- npm has no `homepage` of the package, so its page links to the Cursor README.
- Messages in OpenCode name what only Cursor has: `Check its URL in teamPlugins.repositories`, `Switch to the default branch`
  (`lib/remoteErrors.js`).

## Decisions (user, 2026-12-27)

- The scope above, with the corrections that the measurements ask for, and a `homepage` in `opencode/package.json`.
- The guide says that the real app was tested on macOS with OpenCode 2.6.7 only, and that no minimum version is known.
- The messages that name Cursor's setting are reworded for OpenCode in this request too (decided after the review): they name `team-plugins.json`.
- Reviewer: agy.
