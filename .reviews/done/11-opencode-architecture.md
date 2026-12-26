# OpenCode plugin: architecture suggestions, 2026-12-23

## Closed on 2026-12-26

A, C and D are done, B and F are declined, and E is in `ideas.md`. Of the tests missing in the real app, the one left (an update
that arrives while the changes of a script are shown) is in 73-convert-to-opencode.md.

It answers the five suggestions of the second review of request 70 and adds one. Measured on the test repository (two plugins) on a
Mac: opening the settings page computes its state in 1.3 ms, a publication with nothing to do takes 2.9 ms. So speed is not a reason for any of these; simpler code and fewer ways to go wrong are.

| | Suggestion | My advice | When |
| --- | --- | --- | --- |
| A | One calculation of what is active | Yes | 71-opencode-one-calculation.md |
| B | One manager for all open projects | Not now | declined on the test of request 71: 74-opencode-shared-manager.md says why |
| C | One selection function for Cursor and OpenCode | Yes, small | 71-opencode-one-calculation.md |
| D | A new folder for each snapshot | Yes | done in request 70 |
| E | All timers decided in one function | Not now | when a sixth timer is needed |
| F | No scan of agents until request 73 | No | |

## A. One calculation of what is active

**Today.** `opencode/manager.js` (1,134 lines) works out the same thing twice: `rebuildAndPublishUnlocked` for what OpenCode loads,
and `getState` for what the settings page shows. Each classifies the items, applies the selection and sorts, and the sort is
written three times. If one changes without the other, the page says one thing and OpenCode does another.

**Suggestion.** A new `opencode/effective.js` with one function that reads nothing but the clones and returns, per repository: its
plugins, their items (kind, name, ticked or not, why not loaded) in the final order, the paused scripts and the errors.
Publication keeps the items to load; the settings page shows everything. Name collisions stay where they are, because they depend
on the project.

**Why now.** Request 73 adds five states (converted, not converted, outdated, invalid, orphan) that both sides must agree on.
Doing it first means adding them once.

**Risk.** Low: nothing visible changes, and the existing tests cover both sides. The manager should lose about 150 lines (a guess).

## B. One manager for all open projects

**Today.** OpenCode loads the plugin once per project, in one process. Each project makes its own manager, with its own queue,
statuses and cache. The review's "an old status stays" came from that: one project didn't know what another had done. It is
fixed by reading the shared files, but the cause is still there.

**Suggestion.** Share one manager per data folder inside the process, next to the list of open projects `opencode/index.js` already
keeps. Each project keeps only what is its own: its collisions and its loaded skills. The locks stay, since a second OpenCode
process is possible.

**Gain.** One status, one cache, one queue; a change tells every project directly.

**Risk.** Medium: the shared manager must outlive the project that created it, and two versions of the plugin in one process must
not share one. To check in the real app with two projects open, which no live test does yet.

## C. One selection function

**Today.** `toggleOpenCodeSelection` repeats part of `toggle` in `lib/selection.js`. The one difference is wanted: ticking every item
of a plugin one by one must not tick the plugin itself, or future items would come on by themselves.

**Suggestion.** An option on the shared function, `toggle(catalog, user, id, checked, { promote: false })`, and the copy goes away.
Cursor's behaviour doesn't change.

## D. A new folder for each snapshot

Decided and done in request 70: see 01-plugin-publication.md. This draft first advised against it, claiming that an error could
no longer leave a mix of versions. That was wrong, as the third review showed.

## E. All timers in one function

Four of the timers are in `opencode/gui/app.js` (the interval, offline, failed startup, nothing to sync yet) and one is in the server part
(an invalid file). They now share one retry, and each case has a test. One function returning "what next, and when" would read
better, but it replaces code that works and can only be fully checked in the real app.

## F. No scan of agents until request 73

The scan is useless today, as the review says. But the whole scan of a project's own items takes 0.24 ms here, and request 73 needs
the agent part back. Removing it would be work for nothing.

## Decided since

A and C are in 71-opencode-one-calculation.md, with the first three tests below and the command with arguments. B is
declined after the two-project test: 74-opencode-shared-manager.md says why, and when to reopen it. For 73-convert-to-opencode.md, a change of an agent's permissions is
paused unless it is clearly the same or stricter (proposed, to confirm in its plan). E stays an idea, and F is declined.

Section A is older than the last fixes of request 70: the publication now reads the finished snapshot, not the clone. Request 71 says
what that changes.

## Tests still missing in the real app

From the same review, by value: two projects open at once (needed for B), a real command-line session loading what was
published, a rule reaching a request to the model, a command run with arguments, an update that arrives while the changes of a
script are shown (covered by a unit test only).
