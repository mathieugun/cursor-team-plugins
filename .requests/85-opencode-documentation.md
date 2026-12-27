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
