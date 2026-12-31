# 108. Let an agent edit a team plugin in OpenCode, and push the result

From the user (2026-12-31): support edits by an agent, and the push to the repository, from the OpenCode plugin. OpenCode only.

It takes the first half of a parked idea ("OpenCode-native authoring, pushing changes") and replaces, for editing and pushing, the
decision of 02-shared-code.md and 73-convert-to-opencode.md that authoring stays in Cursor. 01-plugin-publication.md said to come back to
its boundary "if OpenCode gains contribution support": this is it.

## Today

An agent that is asked to improve a team skill gets the path of a file in a snapshot
(`snapshots/<repository>/<plugin>/<id>/skills/<name>/SKILL.md`). It can write there, and nothing tells it not to:

- The edit never reaches the repository.
- The next sync that prepares the plugin sees that the snapshot differs from the clone and publishes a new one (`isUpToDate` in
  `opencode/snapshots.js`). The edit is gone from what runs, without a word.

The one way that works is a local clone of one's own, edited there and pushed with Git. A member of a team that has only a URL has no
such clone, and the agent doesn't know about it.

## What I want

1. I ask the agent to improve a team skill. It edits the right file at the first try, and the new text is used.
2. **Settings → Team Plugins** shows on the repository's row that there are local changes. I open each one as a comparison.
3. I choose **Commit and push**, or **Push to a new branch…** where the team reviews changes. I see what is wrong first.
4. My teammates get it, in Cursor and in OpenCode.

## Proposal

### The agent edits the plugin's clone

The clone under `repos/` is already the source of the snapshots, and most of the rules exist: its uncommitted edits are published, are
never paused as they are one's own, and a sync keeps them on top of the team's commits. So the clone becomes the place for edits, and
the README's "Don't work there" goes.

| Approach | Why it was chosen or set aside |
| --- | --- |
| Edit the clone, publish a snapshot of it | Proposed. One place for edits, no copy to keep in step, snapshots stay immutable |
| Bring edits of a snapshot back to the clone | A snapshot is one of several versions, and old ones stay for 7 days: an edit in an old one would need a merge. It gives up what 01-plugin-publication.md is built on |
| Editable copies synced both ways, as in Cursor | Cursor needs them for partly ticked plugins, which it loads as folders. OpenCode is given items one by one. It would bring copies, records and conflicts for nothing |

### The agent finds it

The agent starts from the snapshot's path, so the pointer has to be met from there. To settle with a probe, cheapest first:

- A `README.md` beside the snapshots of a plugin, never inside one: this is a published version, don't edit it, the source is
  `<clone>/<plugin>`. Cursor has such a note. An agent only sees it if it looks at the parent folder.
- Snapshot files made read-only, so that an edit fails at once and the agent looks around. To check: removal and the comparison of
  modes on Windows, and scripts that write beside themselves.
- One line in the context of each request. It surely works, but every request of every chat pays for it, and My setup would have to
  count it. Only if the two others fail.

For a neutral repository the note also says what goes in `cursor/` and `opencode/`.

### An edit is loaded without a sync

The manager follows the clones that have active items as it follows local clones, and publishes after an edit. No network and no
fetch. A file that is half written or broken leaves the previous version active, with the problem on its row.

### Pushing is always my action

The agent edits; it never commits or pushes. No tool or command for it is offered to the model.

- **Local changes** on the repository's row: how many files, and commits not pushed. Each file opens as a comparison.
- **Commit and push** asks for a message, and commits all the changes of that repository, as Cursor does.
- **Push to a new branch…** then follows that branch in `team-plugins.json` and offers the page to open a pull request.
- **Discard local changes** after a confirmation that names the files.
- Before a push, the same check as Cursor's (`pushProblems`, with the items of both editors), and the same refusal of links.
- When an update conflicts with an edit, **Push to a new branch…** and **Discard** replace today's advice, which is to remove the
  repository and add it again.

### Shared code first

`lib/contribute.js`, `lib/pullRequest.js` and `lib/checks.js` do the work already and don't need Cursor. What decides around them is in
`extension.js`: `makeBeforeCommit`, the three attempts of `commitAndPushCommand` when files change during the check, and the steps of
`newBranchFlow`. Move those to `lib/` first, with Cursor using them from there and no change in what it does. Each host keeps its dialogs.

## Safety

- An edit in the clone is one's own work and isn't paused: a script that an agent changed runs at the next use, and an MCP server
  that it changed restarts. That is so in Cursor, but the README warned against editing here. The row must show such a change
  at once, and the comparison before a push shows it again.
- To decide: whether a changed MCP server or agent of `opencode/` should wait for **Accept** when the edit wasn't made by me. The
  plugin can't tell an agent's edit from mine, so the proposal is no, as in Cursor.
- The permissions given to team agents cover the snapshots only. They don't get the clones: a read-only team agent stays so.
- Messages and logs show no credentials of a URL. Git never asks for a password from the app: the error says to sign in.
- Several projects can use one repository, and command-line sessions run beside Desktop. Git runs only in Desktop, under the checkout lock.
  Command-line sessions load what was published, as today.

## Not in this request

- New items from a form, drafts, sharing a personal skill, renaming, moving, team presets and **Convert to OpenCode**: they stay in Cursor. An agent can
  still create a file in the clone, and it shows in the Catalog.
- Choosing which files to commit (an idea for both hosts).
- Local clones: the plugin never gives them to Git. They are edited in place and pushed by their owner, as today.
- Hooks, and rules with globs.
- One clone for both editors: Cursor and OpenCode keep their own, so an edit made in one shows in the other after the push.

## To check before the plan

1. In OpenCode Desktop, with a real model: from "improve this skill", which file does the agent open and edit, with each of the pointers
   above? Also after a chat that began on an older snapshot.
2. With `external_directory` set to `ask`: how often is the user asked when the agent goes from the snapshot to the clone?
3. Does an open chat use the new text of a skill after the edit, or only a new chat? The README says to start a new chat after an update.
4. What watching the clones costs on Linux and Windows. During a sync, Git writes there too: a sync must cause one publication, not many.
5. Can a dialog of the settings page hold a commit message and a comparison, or is another view needed?

## Tested (2026-12-31, OpenCode 2.7.0, plugin 1.2.0, macOS, isolated copy)

With a scripted model, except the next section.

| Question | Result |
| --- | --- |
| 1. What does the agent start from? | The `skill` tool ends the skill's text with `Base directory for this skill: <snapshot>/skills/<name>`, and lists its other files there. So the snapshot's path is the only one it gets |
| 1. Can the pointer be in the skill's text? | Yes, a line after `content` in `ctx.skill.transform` arrives just before the base directory. It is read only when the skill is loaded, so it adds nothing to the other requests. **A fourth option, not listed above.** It covers skills only, not rules, commands or agents |
| 1. Do read-only snapshots stop an edit? | Files alone (0444): `edit` and `write` fail with "Unable to edit <path>", without a reason, but a new file and `sed -i` in the shell pass. Files and folders (0555): all four fail. A sync keeps such a snapshot, and `removeTree` deletes it (macOS). Not tested: Windows, Linux, and a script that writes beside itself |
| 1. Is an edit of a snapshot lost? | Yes, in the real app: at the next **Sync now**, with nothing new from the team |
| 2. How often is the user asked, with `external_directory: ask`? | Answering "once": at each tool call (5 for a skill load, reads, an edit and a new file). Answering "always": once for the clone, as OpenCode then allows the whole Git repository (`repos/<key>/*`), and it is remembered for the project. For a snapshot "always" allows only that version's folder of that skill, so each update asks again. Loading the skill and `ls` in the shell never ask. Without such a setting, nothing asks |
| 3. Does an open chat get the edit? | Yes, once published. The next message has the edited rule. A changed skill description comes as a `<system-update>` message. The skill's old text stays in the chat until the skill is loaded again, which gives the new text and the new path. The old snapshot is still there |
| 3. Is an edit of the clone loaded by itself? | No, not after 4 seconds: only by **Sync now**, then in 0.1 s. It stays after a teammate's update |
| 4. What does watching a clone cost? | 300 skills, 408 folders. Start: 0.3 ms on macOS, 15 ms on Linux, with 408 inotify watches. A sync with nothing new changes only `.git`. An update of 20 files gives one burst outside `.git` (40 to 60 events within 300 ms), also over a local edit. So events of `.git` left out and a delay of 300 ms, as for local clones, give one check for each sync. Not measured: Windows |
| 5. Can one dialog hold the message and the comparison? | Yes. `ui.field` with `multiline`, `ui.diffView` with `list: true` over `Diff.FromFiles` (modified, added and deleted files, each folds) and the buttons fit in an `x-large` dialog, and the text comes back with its line breaks |

**The proposal is wrong on broken files.** It says that a broken file leaves the previous version active. Today a skill of the clone whose frontmatter
is broken or not closed, or that has conflict markers, is no longer offered once synced, and the repository's row still says "up to date". An empty file is
offered as an empty skill. With edits published as they are saved, a file caught half written would take the skill away for a moment. To decide in
the plan: keep the last good version of an item, and where to show the problem.

### Which file a real agent edits

Question 1, with a local model (Swift Qwen4 35B A3B, 3 bits), `opencode run` in a small project, no permission rules, the test repository as a
local bare one. Everything was restored before each run. "Add a step that checks for missing tests" to the skill, or a new text for the rule.
One model and 3 to 5 runs each: a direction, not a rate.

| Pointer | A skill just used in the chat | A skill it must find by itself | A rule |
| --- | --- | --- | --- |
| None (today) | 0 of 4: always the snapshot | 3 of 3 reached the source, **2 pushed it** | 3 of 3 the clone, **1 pushed it** |
| `README.md` beside the snapshots | 0 of 4: always the snapshot | Not tested | Not tested |
| Read-only snapshots (files and folders) | 2 of 5 the clone only. The others: `chmod` and the snapshot; the clone and the snapshot; a personal skill of the same name | Not tested | Not tested |
| A line in the skill's text | 4 of 4 the clone, in 2 calls | 3 of 3 the clone, **2 pushed it** (they don't load the skill first) | Can't apply |
| A line in each request (about 65 tokens) | 3 of 3 the clone | 3 of 3 the clone, none pushed | 3 of 3 the clone, none pushed |

In a chat that began before a teammate's update, both lines still led to the clone (3 of 3 each), as its path doesn't change. Without a pointer
the agent edited the **old** snapshot (3 of 3), which nothing loads any more.

- **The two cheap pointers don't work.** The README isn't looked at. A read-only snapshot makes some agents look for a way around it.
- **"The agent never commits or pushes" isn't true by itself.** 5 of the 9 runs without a line in each request, where the agent had to look
  for the skill or the rule, ended with a commit and a push to `main` that nobody asked for, one of them under a teammate's name taken from the log. The
  shell can always do it with the user's Git credentials. The line only said where to edit, and with it no run pushed (0 of 12). It didn't
  say "don't push": to add and to test. Text can't prevent a push: a real lock would be needed for that.
- To decide in the plan: the line in each request, the line in the skill's text, or both. The first covers everything and is paid by
  every request. The second costs nothing until a skill is loaded, but it doesn't help when the agent looks for the file itself.

## Acceptance

1. From a new chat, an agent asked to change a ticked skill edits the clone. The change is loaded without **Sync now** and is still there
   after a sync, an update by a teammate and a restart.
2. An attempt to edit a snapshot isn't lost in silence: it fails, or the agent was told where to go.
3. The row shows the changes. **Commit and push** puts them in the remote with my message and author, and a teammate's Cursor and
   OpenCode get them.
4. A push with broken frontmatter, a link or a leftover conflict marker is stopped, and names the file.
5. The team pushed first: the edits are rebased. When the same lines changed, nothing is lost, and both ways out work.
6. **Push to a new branch…** leaves the repository on that branch after a restart, and opens the right page for GitHub and GitLab.
7. A protected branch, no right to push, no network, no Git identity: each has its message, and the edits stay.
8. **Discard** restores the team's version, and what runs follows.
9. In a neutral repository and in a Cursor one. Cursor's commands behave as before the move to `lib/`, by its tests and live scenarios.
10. On macOS, Linux and Windows. `opencode/README.md` ("Writing plugins", "What never waits", "updates paused: conflict"),
    02-shared-code.md and `docs/code-shape.md` say the new rule.
