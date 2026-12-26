# 73. Convert to OpenCode

Comes after 78-opencode-local-clones.md, which lets someone try a converted file in OpenCode before pushing it, and before
75-opencode-mcp-and-desktop.md, whose MCP servers use the files this command writes. Numbered 72
for part of 2026-12-23.

From the user (2026-12-23, after the review of request 70):

> I don t think we should try to convert things on the fly, a better way to handle this would be to have an opencode branch
> in the repo with opencode specific synthax, the extension could propose a one way `convert to opencode` that would make the
> change, the user can review it and create its branch from it. Script with invalid stuff would be flagued in the UI as invalid
> (we already have that in cursor)

And, after comparing a separate branch with a folder on the same branch:

> same-branch folder, I like your idea, write the request for the convert command

## Problem

At first, request 70 translated Cursor agents into OpenCode agents in memory, each time they loaded, and request 75 planned the
same for MCP servers. Nobody on the team sees the result. The plugin decides alone what `readonly: true` means as OpenCode permissions, and it
drops `model`. A team can't correct a translation or use a setting that only OpenCode has.

## Decisions (settled 2026-12-23)

1. **Conversion is explicit and one way**, from Cursor to OpenCode. It writes files that the user reviews and commits. Nothing is
   translated when OpenCode loads a plugin.
2. **The OpenCode files are in a folder of the plugin, on the same branch.** A separate branch would need every fix of a shared
   skill merged into it, and would fall behind without anyone noticing.
3. **Only what differs is duplicated**: agents and MCP servers. Skills, commands and `alwaysApply` rules keep one source and load as
   in request 70.

## What should happen

### The files

In each plugin:

```
review/
  agents/reviewer.md             Cursor's agent, unchanged
  mcp.json                       Cursor's servers, unchanged
  opencode/
    agents/reviewer.md           the same agent for OpenCode
    mcp.json                     the same servers for OpenCode
    converted.json               what each one was converted from
```

- An agent keeps its path below `agents/`, always with the extension `.md`. Two Cursor agents that would give the same file
  (`a.md` and `a.mdc`) are an error naming both; neither is written.
- The content is OpenCode's own syntax, so that the team can edit it with OpenCode's documentation at hand.
- `converted.json` holds, per item, a hash of the Cursor source and a hash of the OpenCode version last written. Hashes ignore line
  endings, and for a server the order and spacing of the JSON (`canonical` in `lib/codeVersions.js`). No date and no user name, so
  that converting again without a change writes nothing.
- An item keeps one ID, the one it has in Cursor. The selection doesn't change.

### The command

**Convert to OpenCode** in the Cursor extension, on the right-click menu of a plugin, an agent and an MCP server, for managed
repositories, local clones and drafts. On a plugin it converts everything that needs it.

- It writes the files as ordinary uncommitted changes and never commits. What comes next is what already exists for each place:
  - **managed repository**: the files are in **Local changes**. The user reviews them there, then uses **Commit and push** or **Push to a
    new branch…**, as for any edit;
  - **local clone**: the user reviews and commits with their own Git tools, as the extension never does it there;
  - **draft**: the files stay with the draft, and **Move to a repository** takes them along.
- The message at the end says which of the three applies.
- A message then says what was converted, what was left alone and what could not be converted, with **Show changes**.
- **It never overwrites a hand edit without asking.** When the OpenCode version differs from the one last written, the command
  shows both and asks: keep it, or replace it. Keeping it marks it as up to date with the current Cursor source.
- **Mark as up to date** does that without converting, for someone who has carried the change over by hand.
- For team repositories, apply 03-team-repository-symlinks.md before conversion and when loading the result.
  Check existing output paths too, including `opencode/` and `converted.json`. A linked destination must stop the
  operation before any write, rename or deletion, even after the user confirmed an overwrite.
- What has no equivalent is not dropped silently: the message names it (a Cursor `model`, for example).

### What a conversion writes

- **Agent**: the body, the description, `mode: subagent` and the name. Cursor's `model` is left out.
- **`readonly: true`** becomes explicit permissions in the file: everything denied, then reading and searching allowed, with
  `.env` files still asking. Access outside the project is `ask`, not `allow` as in request 70. The team can change it, and the
  change is visible in a diff.
- **MCP server**: `command`, `args`, `env` and `cwd`, or `url` and `headers`, in OpenCode's structure, as request 75 lists them.
  Variables keep their names, and **a value is never expanded into the file**.

### States

| State | When | In OpenCode |
| --- | --- | --- |
| Converted | the source hash matches | an agent loads; a server loads from request 75 on |
| Not converted | there is no OpenCode version | doesn't load, listed with the reason |
| Outdated | the Cursor source changed since the conversion | the version that is there is **still used**, flagged |
| Invalid | the OpenCode version doesn't parse or misses something required | doesn't load, listed with the error |
| Orphan | the Cursor item no longer exists | doesn't load, flagged |

- **In OpenCode's settings page**, every state but the first shows on the item's row.
- **In Cursor**, they show the way existing problems do (row, tooltip, Problems panel, the check before a push). An invalid file is
  an error; the others are warnings. A plugin with no `opencode/` folder shows none of them: a team that only uses Cursor must see
  nothing new.
- Both tools decide the state with the same code in `lib/`.

### Renaming and deleting

- **Rename** on an agent or a server also renames its OpenCode version and its entry in `converted.json`, and undoes them together
  if it fails.
- Deleting the Cursor item leaves an orphan. The command offers to delete orphans, after confirmation.

## Security

- A converted file is team content: a change by a teammate arrives with an update. An MCP server in `opencode/mcp.json` runs code, so
  request 75 must pause **that** entry, not the Cursor one. The component keys of `lib/codeVersions.js` don't read this file today.
- **Any change of an agent's permissions is paused** until accepted (settled 2026-12-23), hand edits by a teammate included, even
  one that looks stricter: judging what is stricter is where a mistake would hide, and accepting is one click. Only the spacing
  doesn't count: the order does, because it can decide which rule applies. Until then the accepted version of the agent keeps
  running, whole: a new text never runs with old permissions. A change of the text alone isn't paused, as for a skill. Agents
  aren't paused in Cursor, and that doesn't change.
- An agent that arrives in a plugin already ticked: its permissions were never accepted. The plan says whether it waits too.
- An agent that can't be read is an error for the publication, not a missing one: `readStrictly` (`lib/strictRead.js`), as
  01-plugin-publication.md asks.

- **Agents are paused in OpenCode only.** `lib/pausing.js` pauses every kind of `ALL_KINDS` unless told otherwise, and Cursor relies on
  that: the kind for agents must not reach Cursor through this default.
- **Upgrade**: `lib/codeVersions.js` keeps the code of the last commits in a cache. `CODE_VERSION` goes up, or a commit read before the
  upgrade has no agent in it and nothing is paused.

## Update marks

If 76-opencode-update-notices.md is done first, this request adds the marks of agents: they follow `opencode/agents/`, not Cursor's
file, and the agents already there are recorded as seen, so that they aren't all marked as new. For that, the
seen record gets a field with the kinds it covers; a record without it covers skills, rules and commands. `computeMarks` and `mergeSeen`
(`lib/updates.js`) build a new record each time: they must keep the field.

## What this changes in other requests

- **70** (done): it no longer converts agents. Until this request is done, they are listed as "Not converted".
- **75**: everything that happens when a server runs. This request writes `opencode/mcp.json`, checks it and lets the team review
  it; until 75 is done, a converted server is listed as "Converted, not loaded yet". 75 loads the servers from that file in place
  of its conversion in memory, pauses them and expands their variables: that depends on each user's environment and must never be
  written to the repository.

## Checked (2026-12-23, Cursor 3.35.19 on macOS)

- **Cursor ignores `<plugin>/opencode/`.** In an isolated Cursor, the servers of two plugins' `mcp.json` started and those of their
  `opencode/mcp.json` did not. For agents this comes from reading Cursor's loader (`cursor-agent-exec/dist/main.js`): it only looks
  in the plugin's own `agents/`, unless `plugin.json` declares another path. Neither gave a row in the view.
- **Partial copies hold the whole `opencode/` folder**, the versions of unticked items included. Harmless, as Cursor doesn't read it.

## To check before the plan

- **Edits in a copy**: an edit of an `opencode/` file in the copy given to Cursor must reach the clone like any other, without
  a conflict.
- **OpenCode's agent file format** in 2.6.x: the exact frontmatter keys for permissions, mode and name, and whether an unknown key is
  an error.
- **OpenCode's default for access outside the project**, and whether a read-only agent with `ask` can open the supporting files of a
  skill, whose copy is outside the project, without a prompt each time.
- **Declared `agents` and `mcpServers`** in `plugin.json` are not selectable today. Leave them out unless it turns out to be free.

## Not in this request

- Converting from OpenCode to Cursor, or keeping the two in step automatically.
- Items that exist only in OpenCode.
- Hooks, and rules without `alwaysApply: true`.
- A command in OpenCode's settings page: conversion is authoring, and authoring is in the Cursor extension.
- Converting in CI or from a command line.

## Done when

- Converting `review` of the test team repository writes its agent and its two servers. Both are reviewed in **Local changes**,
  committed. The agent loads in OpenCode with the permissions of the file. The servers are valid files with the structure request
  75 lists, shown with their state in OpenCode's settings page; nothing starts them yet.
- Tests cover: a permission change paused, then accepted; a text change that isn't; each kind converted; a second run that writes
  nothing; a hand edit kept and replaced; every state in the table, line endings included; two agents giving the same file; rename
  with its undo; an orphan deleted; a server whose secrets stay variables.
- Tests also cover the upgrade: with a code cache and a record written by the version before, a later permission change is paused; and
  Cursor pauses no agent.
- In the real OpenCode (`scripts/opencode-live-test.js`), an update that arrives while the changes of a paused item are shown is
  not accepted with them: only a unit test covers this today (11-opencode-architecture.md).
- A converted draft moved to a repository keeps its `opencode/` files, and a local clone gets no commit from the extension (tests).
- Tests cover a linked `opencode/` directory and a linked output file in a team repository. Both leave the target untouched.
- A plugin without `opencode/` looks the same in Cursor as before, and a Cursor window with a converted plugin runs each agent and
  server once (live scenario).
- OpenCode translates nothing when it loads an agent.
- `README.md`, `opencode/README.md`, `docs/development.md`, `docs/code-shape.md` and `AGENTS.md` (under 24,000 bytes) are updated.
- If 76 is done: a change only in `opencode/agents/` is marked, a change only in the Cursor agent isn't (tests).
- The suite passes on Windows and Linux, and the lint passes.
