# Plan for 73. Convert to OpenCode

Specification: 73-convert-to-opencode.md, with its decisions of 2026-12-23 and 2026-12-26. Baseline on `087907d`: `node scripts/test.js`
1389 tests, 1379 pass, 10 skipped, 21 s on macOS. Read `docs/code-shape.md` for a file before changing it.

## Parts

| Part | Files | Who |
| --- | --- | --- |
| A. Core | `lib/openCode.js`, `lib/catalog.js`, `test/openCode.test.js` | main model, first |
| B. Cursor | `lib/openCodeConvert.js`, `lib/rename.js`, `extension.js`, `package.json`, `lib/treeModel.js` (menu marker only), their tests, `test/live/convert.live.js`, `README.md` | agent 1 |
| C. OpenCode | `lib/codeVersions.js`, `lib/pausing.js`, `lib/updates.js`, `opencode/**`, their tests, `scripts/opencode-live-test.js`, `opencode/README.md` | agent 2 |
| D. Notes | `docs/development.md`, `docs/code-shape.md`, `AGENTS.md`, `.claude/implement.md` | main model, last |

B and C run at the same time in one working tree: neither touches a file of the other, or of A. A fault found in A is reported, not worked around.

## A. The core

`lib/openCode.js` is pure and never requires `vscode`. It takes an `fs`, as `lib/catalog.js` does, so that it also reads a commit.

- `parseAgent(text)`: `{ agent }` or `{ error, line }`. The frontmatter is a strict part of YAML: one key per line; `permissions` is `[]`, or a list whose
  rules are in block form or `{ }` on one line, each with exactly `action`, `resource` and `effect`. Everything else is an error, never a guess: a wrong
  guess would give an agent permissions that nobody wrote.
- `parseServer(entry)`: `{ server }` or `{ error }`.
- `convertAgent({ name, text })`, `convertServer(entry)`: `{ text | entry, lost }` or `{ error }`.
- `readVersions(pluginDir, children, fs)`: null without an `opencode/` folder, else the state of each agent and server, the orphans and the problems.
- `permissionsKey(file, permissions)`: the key of what is accepted.

The catalog sets `child.openCode = { state, reason, file, text }` and `plugin.openCode = { orphans }` when the folder exists, and adds the problems. Without the
folder nothing is added: Cursor shows what it did before.

`opencode/mcp.json` is `{ "servers": { "<name>": { ... } } }`, the table that OpenCode has under `mcp` in its own settings.
`converted.json` is `{ "version": 1, "agents": { "<path below agents/>": { "source", "written" } }, "servers": { "<name>": { ... } } }`, keys sorted.

An OpenCode version with no entry in `converted.json` was written by hand: it is used, and "Outdated" until it is marked as up to date.

## B. Cursor

1. `lib/openCodeConvert.js`: `planConversion({ plugin, ids, repoDir })` reads only, and returns what would be written, what is up to date, the hand edits (each
   with its current and its proposed text), what failed and why, what has no equivalent, and the orphans. `applyConversion(plan, { replace, keep, removeOrphans })`
   writes. It reads everything again first and refuses if a file changed since the plan, so no question is asked under a lock. `markUpToDate(...)`.
   All writes or none: undo as `lib/rename.js` does.
2. Links: before the first write, `linkOnDisk` for the repository and `destinationError` for every output path.
3. Commands `teamPlugins.convertToOpenCode` (plugin, agent, server) and `teamPlugins.markOpenCodeUpToDate` (agent, server), only on repositories the user can
   edit (managed, local, drafts). Refuse a paused item as `renameCommand` does. Same order as there: `flushCopies`, `ensureFlushed`, `enqueue`, `withRepoLock`, `apply`.
   Every dialog goes through `ui`. A hand edit opens as a diff and asks **Keep it** or **Replace it**; closing the question changes nothing.
4. The menu needs to tell agents and servers from other items. The `when` expressions of `package.json` are anchored: a new marker in `contextValue` must leave
   every other command where it was. Write the test first: each expression against every `contextValue`, before and after.
5. Rename: the OpenCode version, its `name` when it is the old one, and its entry in `converted.json` follow, inside the same undo. A hash is brought up to date
   only when it matched before the rename: an outdated version stays outdated. Refuse when the new output path exists.

Traps: a CRLF checkout (hashes use LF); `a.md` and `a.mdc` give one file (an error naming both, neither written); case-insensitive disks; `converted.json`
that doesn't parse (say so and write nothing); two servers files (`.mcp.json` wins over `mcp.json`, as in the catalog).

## C. OpenCode

1. `lib/codeVersions.js`: an agent with a valid OpenCode version has one component `{ key: permissionsKey(file, permissions), type: 'agent', file }`, `file` being
   the OpenCode version. **The path is part of the key**, unlike a script's: otherwise full access accepted for one agent would be accepted for all of them.
   `keyAt` knows the type. `CODE_VERSION` goes to 4.
2. `lib/pausing.js`: `'agent'` is a known kind but **not in `ALL_KINDS`**, the default that Cursor relies on. A paused agent's OpenCode file is in `held`. Its record key
   and `path` are the OpenCode file.
3. `opencode/manager.js`: `kinds: ['script', 'agent']`. `opencode/snapshots.js`: a held agent file is the last version whose permissions were accepted, whole (current
   snapshot, else git), else it is left out. Never new text with old permissions.
4. `opencode/convert.js`, `effective.js`: an agent loads when its state is Converted or Outdated (with a warning) and it isn't `disabled`. Its `file` is the OpenCode
   version, everywhere: publication, **Open file**, marks. A valid server is "Converted, not loaded yet". Orphans are rows that don't load.
5. `opencode/index.js`:
   - Agents are added in `ctx.agent.transform`, through `resolveCollisions`. Built-in names come from `editor.list()` in the first transform. A name that is
     taken is never touched: `editor.update` would merge the two.
   - The draft starts with OpenCode's defaults; the file's rules are appended, then `external_directory` allow for the snapshots folder and the local clones in use, only when
     the file's own rules end in `ask` there.
   - **The user's global rules are applied after our transform.** From the first `session.hook('context')`, register once a second transform that appends the same rules again;
     each message waits for it. The first transform keeps its rules too, so a failure never leaves an agent without them.
   - `reload`, `check`, `given` and `loadedList` include agents, with their permissions.
6. Marks: agents follow the OpenCode file. The seen record gets `kinds`; a record without `agent` in it notes the agents already there as seen. `computeMarks`
   and `mergeSeen` keep the field. Cursor's records don't change.
7. The page: paused agents are rows like paused scripts ("agent · paused"), with **Show changes** and **Accept**. States and reasons on the rows.

## Measured in OpenCode 2.6.7, for the fakes of C

- `ctx.agent` has `get, list, transform, reload`. `ctx.agent.transform((editor) => ...)`; the editor has `list, get, default, update, remove`.
  `editor.update(id, (draft) => ...)` makes the agent when there is none. The draft: `{ id, name, request, mode: 'primary', hidden, permissions: [...],
  model?: { id, providerID, variant }, system, description, color, steps }`. `system` is the text of the agent.
- The permissions a new draft already has, in this order: `* * allow`, `read *.env ask`, `read *.env.* ask`, `read *.env.example allow`
  (each `{ action, resource, effect }`). The last matching rule wins; no match asks.
- Built-in agents: `build, general, explore, compaction, title, summary, plan`.
- After the plugins' transforms, OpenCode's own `opencode.config.agent` adds the user's global `permissions` at the end of **every** agent's list, and
  merges a personal agent into one of the same id. A transform registered later runs after it: `ctx.session.hook('context', async () => ...)` is awaited before
  the first message, so register the second transform there, once. A timer isn't reliable.
- OpenCode's `opencode.browser` transform adds `browser * deny` and `skill browser deny` at the end of every agent's list, after the global rules. They must
  stay last: the second transform puts the team's rules right before them.
- The converted files, and hand-written ones in both rule forms, give the same agent in OpenCode as in `parseAgent` (compared through `/api/agent`, 7 files).
- `ctx.agent.reload()` runs all the transforms again, on fresh drafts, and works in a running session.
- `external_directory` asks for a folder, as `/path/to/folder/*`. The rule to add is `{ action: 'external_directory', resource: '<folder>/*', effect: 'allow' }`.

## Tests that must fail when the guard is broken

| Guard | Test |
| --- | --- |
| Cursor pauses no agent | `pausing`: default kinds, an agent whose permissions changed |
| Any change of an agent paused, line endings aside | `codeVersions`, `opencode-manager-safety` |
| Accepted for one agent isn't accepted for another | `codeVersions` |
| Held agent is whole | `opencode-snapshots`: new text and new permissions, both old in the snapshot |
| Upgrade: a version 3 cache and a record without agents | `opencode-manager-safety` |
| A name that is taken | `opencode-index`: personal, project, built-in |
| Team rules after the user's global ones | `opencode-index` with a fake `ctx` that appends between the two; then live |
| Deny outside stays deny | `opencode-index` |
| Unknown key, `readonly` left in | `openCode` |
| Nothing written after a linked `opencode/`, output file or `converted.json` | `openCodeConvert` |
| Second run writes nothing | `openCodeConvert`: file times and content |
| A plugin without `opencode/` is as before | `catalog`: deep equality |

## Added while writing A

`request` is refused in a team agent, although OpenCode has it: it sends anything to the model's provider. A `readonly` of the Cursor agent that isn't surely read
makes the conversion fail. Errors about `converted.json` and `opencode/mcp.json` quote nothing of the file, which can hold a password.

## Not to be done

No YAML dependency, no translation when OpenCode loads, no server started (75), no conversion of declared agents or servers.

## Result (2026-12-26)

Built as specified, with decisions 10 to 14 added during the review. Final code: `8fd743d` on the request's branch.

**Reviews.** Codex, 3 rounds: 33 findings and questions, the last 11 still open when its usage limit was reached. They were fixed afterwards, each with a test
except Show changes (`extension.js` has none), but Codex didn't check those fixes. The user then chose agy: 2 rounds with changes, a third for a last small
one, and a fresh pass over the whole branch, approved with nothing open. `breaks:` lines: Codex 4 run, 0 noticed, 22 s (round 1 only); agy 5 run, 0 noticed, 21 s
(round 1 only). Each of those nine gaps has a test now.

**What the reviews changed.** An agent was first accepted by its permissions alone, with its object id beside them. Special cases for the text, a disabled agent, an
executable file and other capitals kept growing until two simpler rules replaced them: the whole file is accepted, and its name is exact.

**Fixed here with the user's agreement, older than the request**: a rename lost the comment of a `name:` line (`lib/share.js`), and a paused script reached Cursor's
copies under the other Unicode normalization (`lib/materialize.js`).

Checks on the final code:
- the suite on macOS: 1502 tests, none failed, 12 skipped; on Linux: 1502 tests, none failed, 28 skipped; the lint;
- `scripts/live-test.js`: 32 of 32 scenarios; `scripts/opencode-live-test.js`: all steps, OpenCode 2.6.7;
- `convertAgent` against Ruby's YAML parser, 64,260 spellings: 14,854 read as `readonly: true`, none gave an unrestricted agent (on `eaa1a07`; `convertAgent` is the same since);
- 30 breaks of the last fixes, in a copy: a test failed for each, one of them after a test was added.

Not tested: Windows, which CI covers; an agent of a local clone in the real OpenCode (unit tests only); that Cursor still runs each converted agent once in a
chat (from reading its loader only).
