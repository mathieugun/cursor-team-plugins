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

## Decisions (settled 2026-12-26, after the probes below)

4. **Team agents open the team's own plugin files without asking.** The plugin adds one rule after the agent's own, for its folder of
   snapshots and the local clones in use, only where the agent's rules would ask. An agent that denies access outside the project
   stays blocked, and anything else outside still asks.
5. **A converted read-only agent asks for each shell command**, as Cursor's `readonly` still allows harmless ones such as `git diff`.
6. **The team agent's permissions win over the user's global ones**, the order OpenCode has for an agent file. A user who wants
   something else makes an agent of the same name, which replaces the team's.
7. **An agent that arrives in a plugin already ticked waits until it is accepted**, as a new script does. The user's own commits don't wait.
8. **Permissions are written as OpenCode's documentation does**, or one rule per line in braces. Any other form, and any key that OpenCode
   doesn't have, is "Invalid": the agent doesn't load. `request` too, though OpenCode has it: it sends anything to the
   model's provider.
9. **Upgrades**: the OpenCode plugin was never released. An existing install must keep its record and cache working, nothing more.

10. **Any change from the version an agent has now is asked about, also a return to one accepted before** (settled in the review): a
   reverted commit, or a switch to another branch. Scripts differ: each version accepted once stays accepted.
11. **Show changes only where there is a commit to compare with** (settled in the review).
12. **An agent that was gone waits when it comes back**, with the same text too (settled in the review): deleted, without its
    OpenCode version, or unreadable for OpenCode in a commit that was installed. So does one that another branch doesn't have, after a return.
13. **Every change of a team agent waits** (settled in the review; replaces "only its permissions"): any edit by a teammate of its
    OpenCode version, instructions included, and the version accepted before keeps running. The user's own commits don't wait, and nothing
    changes in Cursor.
14. **An OpenCode agent file has exactly its agent's name, capitals included, and isn't executable** (settled in the review). Else it is
    "Invalid" and never runs. A rename stops, with nothing changed, when it isn't sure what the files are.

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
- A message then says what was converted, what was left alone and what could not be converted, with **Show changes**. A draft, or a
  local folder that isn't the root of a Git repository, has no commit to compare with: no **Show changes** there (decision 11).
- **It never overwrites a hand edit without asking.** When the OpenCode version differs from the one last written, the command
  shows both and asks: keep it, or replace it. Keeping it marks it as up to date with the current Cursor source.
- **Mark as up to date** does that without converting, for someone who has carried the change over by hand.
- For team repositories, apply 03-team-repository-symlinks.md before conversion and when loading the result.
  Check existing output paths too, including `opencode/` and `converted.json`. A linked destination must stop the
  operation before any write, rename or deletion, even after the user confirmed an overwrite.
- What has no equivalent is not dropped silently: the message names it (a Cursor `model`, for example).

### What a conversion writes

- **Agent**: the body, the description, `mode: subagent` and the name. Cursor's `model` is left out.
- **`readonly: true`** becomes explicit permissions in the file: everything denied, then reading, searching and loading skills allowed, with
  `.env` files still asking. A shell command and access outside the project are `ask`. The team can change it, and the
  change is visible in a diff.
- **MCP server**: `command`, `args`, `env` and `cwd`, or `url` and `headers`, in OpenCode's structure, as request 75 lists them.
  Variables keep their names, and **a value is never expanded into the file**.

### States

| State | When | In OpenCode |
| --- | --- | --- |
| Converted | the source hash matches | an agent loads; a server loads from request 75 on |
| Not converted | there is no OpenCode version | doesn't load, listed with the reason |
| Outdated | the Cursor source changed since the conversion | the version that is there is **still used**, flagged |
| Invalid | the OpenCode version doesn't parse, misses something required, is executable, or has other capitals than its agent | doesn't load, listed with the error |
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
- **Any change of an agent's OpenCode version is paused** until accepted (decision 13), hand edits by a teammate included, even one that
  looks harmless: judging that is where a mistake would hide, and accepting is one click. Only the line endings don't count. Until
  then the accepted version of the agent keeps running, whole. Agents aren't paused in Cursor, and that doesn't change.
- **A return to a version accepted before waits too** (decision 10): only the last version accepted for an agent counts.
- An agent that arrives in a plugin already ticked waits too: it was never accepted (decision 7), or it was gone since (decision 12).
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

## Checked before the plan (2026-12-26, OpenCode 2.6.7, macOS)

Probes in a sandboxed `opencode-cli serve` with its own home folder and a fake model that calls tools, and OpenCode's documentation.

- **Edits in a copy**: an edit of an `opencode/` file in Cursor's copy reaches the clone, a new file in the clone reaches the copy,
  and a change on both sides is a conflict (`syncCopy` on the test team repository). The files add no row and no problem today.
- **Agent file**: `name`, `description`, `mode`, `model` (`provider/model#variant`), `permissions` (an ordered list of `action`, `resource`,
  `effect`), `steps`, `color`, `hidden`, `disabled`, `request`; the text is the body. The last matching rule wins. Without `mode` an agent is
  `primary`. A wrong `mode` or `effect`, or a rule without `resource`, makes OpenCode skip the file. An unknown action is accepted.
- **An unknown key is no error, and `readonly: true` restricts nothing**: with no OpenCode-only key beside it, OpenCode reads the
  file in its old format, gives the agent every tool and sends `readonly` to the model's provider. So a key that isn't in the list above
  is an error here.
- **OpenCode allows access outside the project by default.** With `ask`, a read-only agent loads a skill without a question, but each
  folder of its other files asks, again after each update as the snapshot's path changes, and `opencode run` refuses. A rule that
  allows the plugin's own folder, after the agent's, opens those files and still asks for any other.
- **The user's global `permissions` come after those of an agent that a plugin adds**, unlike those of an agent file, and the last one wins:
  with a global `shell: allow`, a read-only agent of the plugin ran a command. Adding the team's rules again once OpenCode has
  applied its settings restores the order: from the first `session.hook('context')` the command was refused in 3 runs of 3, though
  the model was still offered the tool in one. A timer isn't reliable (0 ms is too early, 1 s too late).
- **A personal agent of the same name is merged with the plugin's**, permissions included. The plugin must not add an agent whose name is
  taken: `opencode/collisions.js` already finds them.
- `ctx.agent.reload()` brings a changed agent without a restart. A subagent called by the main agent gets the team's text and only its own tools.
- **Declared `agents` and `mcpServers`** stay out: they have no row to convert from.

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
- Tests cover: a change of the permissions or of the text paused, then accepted; each kind converted; a second run that writes
  nothing; a hand edit kept and replaced; every state in the table, line endings included; two agents giving the same file; rename
  with its undo; an orphan deleted; a server whose secrets stay variables.
- Tests also cover the upgrade: with a code cache and a record written by the version before, a later change of an agent is paused; and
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
