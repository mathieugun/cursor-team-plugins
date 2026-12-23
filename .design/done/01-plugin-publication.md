# 01. Reliable plugin publication in Cursor (Grok Build) and OpenCode

**Decision.** Aim for Level 2, reliable publication. Protect a reader while it loads a publication. An
existing chat can retain old instructions or file paths. We do not promise to keep its environment alive.

**Current recommendation.** Share the logic that decides which content can run. Keep Cursor's editable
working copies. For OpenCode, build immutable snapshots per repository and publish them together through
one atomic replacement of resolved.json. Do this in request 70, before agents and MCP servers arrive.

**Status.** Implemented in request 70 (opencode/snapshots.js, opencode/resolved.js, opencode/manager.js) and
tested on macOS and Linux. Not tested on Windows. It replaces the in-place refresh that
70-opencode-server-plugin.md first specified.

## What went wrong

OpenCode reads resolved.json to find eligible items, then opens the files it names. The manifest contains
decisions about those files. For example, only a rule with `alwaysApply: true` belongs in the system context.

In the third review we changed an always-on rule to a manual rule and changed its body. We then made the
manifest write fail after the copy had been updated. A fresh reader followed the old manifest to the new
file and injected the manual rule into every conversation. No crash or concurrent reader was needed.

In opencode/copies.js the backups had already gone by the time opencode/manager.js tried to publish the
manifest. Keeping backups longer would help with write failures. A concurrent CLI could still read during
the moves, and a process killed midway could leave the old manifest pointing at partially updated files.
A second test exposed a separate risk when rollback attempted to undo writes that had never happened.

## How much consistency do we need?

| Level | Promise | Decision |
| --- | --- | --- |
| 1. Eventual repair | A later sync repairs an interrupted update. A fresh reader can see mixed versions until then. | Too weak |
| 2. Reliable publication | A successful load sees one complete publication. If publishing fails, the last successful publication remains usable. | Chosen |
| 3. Conversation lifetime | Every chat can keep using its original version, including every supporting file and script path, until it ends. | Unnecessary |

For OpenCode, one publication can deliberately combine a newly prepared repository A with the last good
version of repository B if B failed. The manifest records that exact combination. Metadata, instructions
and supporting files for each repository must agree. Independent repositories need no common Git revision.

After an update, advise users to start a new chat for fresh context. A CLI process reads its setup at
startup, so start a new CLI process. Verify that a new Desktop chat picks up a completed reload. Refreshing
registrations cannot erase instructions or paths already in a conversation.

## Where the hosts differ

Both hosts follow the same team repositories. Each keeps its own configuration, selection, trust decisions
and storage. Reuse catalog discovery, Git sync, selection and pausing logic where the rules agree. Distinguish
what the user selected, what was successfully published and what a project actually loaded after collisions.

**Cursor (Grok Build).** Agents can edit registered working copies. lib/materialize.js reconciles those
edits with the source, preserves conflicts and supports contribution. An editor or another window can still
save to an old path after a switch. Discarding that directory could lose work even if the user starts a new
chat. Keep the existing editable copies and bidirectional sync. lib/registrar.js changes registrations one
at a time. An atomic manifest alone cannot make Cursor switch them all at once. Preserving edits and
recovering safely are goals for Cursor. This design makes no claim that its current API or implementation
provides an atomic switch across plugins.

**OpenCode.** Desktop manages sync and publication. The CLI must load without Git, locks, writes or timers.
The plugin controls the reader in opencode/resolved.js and has no write-back contract for snapshot files.
That makes an atomic manifest practical here. Revisit this boundary if OpenCode gains contribution support.

## Alternatives considered

| Approach | Benefit | Why we chose or set it aside |
| --- | --- | --- |
| Update files directly in place | Stable paths and little extra storage | Readers can see partial updates. |
| Stage changes, replace files in place and undo on error | Stable paths and incremental writes | Tracking completed moves, retaining backups through publication and journaling recovery still leave a window for concurrent readers. |
| Embed instructions and metadata in resolved.json, keep supporting files at stable paths | One atomic read for registered text | Scripts and supporting files can disagree with the text. Requires checking whether the host rereads skill files and maintaining two publication mechanisms. |
| Immutable repository snapshots and one manifest | A single commit point, safe reuse of unchanged repositories and no file-by-file undo | Preferred for OpenCode. Costs extra disk space and copying. Old paths eventually expire. |
| Immutable snapshots for both hosts, with separate editable directories | A common read model | Cursor would need a way to capture late edits and reconcile multiple generations. Defer that redesign. |

Stable paths for old chats were the main argument against versioned directories in the review. Level 2
removes that requirement. Cursor still needs to protect outstanding edits independently of chat lifetime.

## Recommended OpenCode publication sequence

1. Under the existing publication lock, read the current manifest and valid configuration. Invalid config
   keeps the last publication active and surfaces the error.
2. Reuse unchanged snapshots. For each changed repository, build a fresh directory, for example
   `snapshots/acme/42/`. A selection change, acceptance or local edit can change the output at the same
   Git commit. Never reuse a directory name that a reader could still reference.
3. Under the checkout lock, verify the checkout and pause record before and after preparation. Retry stale
   work. For a held script, use only a verified accepted version or omit it. Never take it from the clone.
   Derive names, eligibility and metadata from the prepared content. Never reread a moving clone for them.
4. If one repository fails, report it and retain its previous items and files where still allowed. Honor
   explicit removals, deselections and trust restrictions even during fallback. If no safe version exists,
   omit the affected content. A failed scan is no evidence that the user removed a repository.
5. Recheck configuration. Finish every referenced directory before atomically replacing resolved.json.
   **This replacement commits the publication.** Until then, readers use the previous manifest and files.
6. Reload Desktop registrations and report reload failures separately. A failure after the commit can leave
   a running project behind the published generation. Retry its reload. Cleanup can also be retried.

Start with ordinary copies for changed repositories. Measure copying time and disk usage before adding
incremental reconstruction or sharing files between generations.

## Showing tolerates a failed read, publishing does not

Discovery takes a file it can't read for one that isn't there, so that a view still shows the rest. In a
publication, that incomplete result would become what every later session loads: a command would disappear
without an error. "Absent" and "unreadable" must therefore stay distinct wherever a result is published or
decides what to delete.

- Read the clone's catalog, the finished snapshot, the current manifest and the list of snapshots through
  `readStrictly` (lib/strictRead.js). It tries again for a moment, then throws.
- A failure in one repository keeps its previous publication. A failure of the manifest or of the list of
  snapshots stops the publication.
- A new reader used by a publication reports the errors it tolerates with `noteReadError`. This applies to
  the agents of request 72 and the MCP servers of request 74.

## Cleanup and verification

Protect all directories referenced by the current manifest. For ordinary updates, initially retain the
previous version per repository and recently superseded versions for a grace period. Clean abandoned builds
under the publication lock. Decided: a replaced version stays 7 days, and the previous one of each repository
always. If the manifest is damaged, every version on disk stays for 7 more days.

A grace period alone cannot protect a slow reader. If a referenced file disappears during loading, reread
the manifest, discard the partial result and retry the whole load. If a repository still can't be read, skip
all of it, load the others and report it. Never silently register a subset. No chat registry or per-session leases are needed.

Explicit repository removal in 70-opencode-server-plugin.md calls for immediate deletion. Publish the
removal first, then delete its clone and snapshots without ordinary retention. Keep the saved selection IDs.
Deleting a referenced directory before committing the removal would break the previous publication on error.

Before accepting the design, verify the following cases.

- Repeat the manual-rule failure above. Interrupt publication before and after manifest replacement.
  A fresh reader must load the complete old or new version as appropriate.
- Pause a CLI reader after it reads the manifest. Publish several times and run cleanup, including explicit
  removal. The reader must finish consistently or retry without exposing partial registrations.
- Fail one repository while another updates. Check fallback, explicit deselection and held scripts together.
- Check a new Desktop chat and a fresh CLI process against the same publication. Test ongoing Cursor edits
  and conflict preservation whenever shared preparation logic changes.

Carry this boundary into 72-convert-to-opencode.md for agent definitions and permissions, then
74-opencode-mcp-and-desktop.md for MCP configuration. Keep expanded secrets in memory.
