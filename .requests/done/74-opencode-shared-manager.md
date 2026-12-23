# 74. OpenCode: one manager for all open projects

**Closed without being done (2026-12-23).** The only wrong state that the test of request 71 found is a sync status that the
settings page can't show, and nothing costs much: the projects show a change within 20 ms of each other, and one tick reloads each
once. A shared manager would change working code where it is delicate (a project closed while another syncs, two versions of the
plugin in one process) for no visible gain. No later request needs it: the servers of request 75 are run by OpenCode, and each
project registers its own.

Reopen it if:

- the settings page starts to show the status of the project on screen;
- a real bug comes from projects that disagree;
- request 75 turns out to need state shared between projects.

What follows is the request as it was.

Needs 71-opencode-one-calculation.md, whose test with two open projects decides whether this is worth doing. Comes after
73-convert-to-opencode.md and before 75-opencode-mcp-and-desktop.md, which adds more state to the manager.

Numbered 73 for part of 2026-12-23. It is suggestion B of 11-opencode-architecture.md, agreed for later on 2026-12-23.

## Problem

OpenCode loads the plugin once per open project, all in one process. Each project makes its own manager, with its own queue,
statuses and cache. In the reviews of request 70, a project kept showing an old status because it didn't know what another had
done. That was fixed by reading the shared files, but the cause is still there. Requests 73 and 75 add states and running servers,
so more that can differ from one project to another.

## Decide first

If the test shows a wrong state, this request moves up, right after 71-opencode-one-calculation.md.

**What it showed (2026-12-23)**: every project says the same and has loaded the same less than 80 ms after a tick or an accept, and
less than 300 ms after a sync (local repository), counted from the start of the action. The projects show the change within 20 ms of
each other, and one tick reloads each project once: no cost that matters. One status is stale: while a project syncs, the others say "ok"
instead of "syncing", until it ends. The settings page doesn't show it, as it always asks the app's own location, never the
project on screen. So by the rule above this request comes next, unless a status that nobody can see isn't worth it: to decide.

Read what the two-project test of request 71 showed. If it shows no wrong state and no cost that matters, close this request and
write why in `docs/code-shape.md`. Speed alone is not a reason: a publication with nothing to do took 2.9 ms (test repository, Mac).

## What should happen

- One manager per data folder in the process, next to the list of open projects that `opencode/index.js` already keeps: one queue,
  one set of statuses, one cache. A change tells every project directly.
- Each project keeps only what is its own: its name collisions, the skills and commands it loaded, and what it failed to load.
- **The locks stay**: a second OpenCode process is possible.
- **It outlives the project that created it.** Closing that project stops nothing for the others; closing the last one stops it.
- **Two versions of the plugin in one process never share one**: each version keeps its own.
- A command-line session still creates no manager and runs no git.

## Not in this request

- Any change of what a project loads or of what the settings page shows.
- One manager across processes.

## Done when

- Tests cover: two projects sharing one manager, the first one closed before the second, the last one closed, and two versions of
  the plugin side by side.
- The two-project test of request 71 still passes in the real app, with one project closed while the other syncs added to it.
- `docs/code-shape.md` and `AGENTS.md` (under 24,000 bytes) are updated.
- Or the request is closed with the reason, as above.
