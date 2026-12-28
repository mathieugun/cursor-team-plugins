# 91. Say Grok Build, and compare with what it does today

**Status.** Draft, 2026-12-28. Not agreed. Texts only: no behaviour changes.

## Problem

Cursor has been called Grok Build since November 30, 2026 (https://grok.com/news/cursor-is-now-grok-build). `README.md`, the walkthrough, the description of the
extension and `opencode/README.md` say only "Cursor".

- Someone who searches the Extensions view for "Grok Build plugins" has no word to find us by: neither `package.json` nor the README has that name, and
  `package.json` has no `keywords`.
- Someone who starts with the app now meets it as Grok Build, and has to know that Cursor is the same one.

The table **Compared with Cursor's team marketplaces** has also aged. Its source (https://docs.grok.com/build/agents-window/plugins, read on 2026-12-28) now has:

- three ways to give a plugin to a team: off, on, or required;
- members who publish a personal skill to the team's marketplace;
- the import of a repository by one person, on an individual plan (https://docs.grok.com/build/agents-window/skills);
- a copy served to teammates who have no access to the repository (GitHub only).

And the table doesn't say what matters most: a team marketplace reaches the Agents Window, and we don't (87-agents-window.md).

## Proposed

1. **"Grok Build (formerly Cursor)" once, at the top** of each README and in the description of the extension, then "Cursor" as before for the format, the
   folders (`.cursor/`, `.cursor-plugin/`), which kept their names. Not a replacement of every "Cursor".
2. **`keywords` in `package.json`**: `cursor`, `grok build`, `skills`, `rules`, `mcp`, `team`, `opencode`.
3. **The table, checked line by line** against the documentation, with a line on where each option works: editor, Agents Window, cloud agents. Also where we
   lose.
4. Links to `cursor.com/docs` that have moved.

The name **Team plugins**, the id `mathieugun.cursor-team-plugins`, the settings and the `cursor://` links stay: changing an id would cut everyone off from
updates.

## To check

- `cursor://` invite links on a computer that only ever had Grok Build, and the `cursor` command that the README uses for a VSIX and for invite links.
- Where Grok Build installs itself on Windows: `docs/development.md` names a macOS app of that name, but one Windows path.
- That Open VSX and the app's search use `keywords`.

## Question

Release it alone, as 1.2.1, or with the next change? Proposed: with the README warning of 87-agents-window.md, soon: both are texts, and both are about what
people meet first.
