# 71. OpenCode: one calculation of what is active, and the missing real-app tests

Needs 70-opencode-server-plugin.md, which is done. Followed by 72-opencode-tree-view.md, which redraws the settings
page from the one calculation below, then by 73-convert-to-opencode.md, which adds states that both would have to know.

From the user (2026-12-23, after the merge of request 70):

> write the missing requests, include the 2 small fixes in the small request before 73, renumber the opened requests accordantly
> to the plan

It holds suggestions A and C of 11-opencode-architecture.md, the most useful of the tests that document lists as missing, and two
small fixes of the tooling. Nothing changes for users.

## One calculation of what is active

**Today** `opencode/manager.js` (1,155 lines) works out the same thing twice: `rebuildAndPublishUnlocked` for what OpenCode loads,
and `getState` for what the settings page shows. Each classifies the items, applies the selection and sorts, and the sort is
written three times. If one changes without the other, the page says one thing and OpenCode does another.

**Wanted**: one function, in a new `opencode/effective.js`, that gives each repository's plugins and their items (kind, name, ticked
or not, why not loaded) in the final order. The publication keeps the items to load, the settings page shows everything.

Two differences between the sides are wanted and must stay:

- The settings page reads the clone, so that an item whose file is paused still has its row. The publication reads the finished
  snapshot, so that it never lists a file that isn't there. The function takes the plugins it is given and doesn't choose.
- The publication reads with `readStrictly` (`lib/strictRead.js`): a failed read is an error there, not a missing item.

Three things stay apart, by name, in the code and in what `getState` returns, as 01-plugin-publication.md asks:

- **selected**: what the user ticked. The shared function gives it.
- **published**: what the current generation holds. It can be behind the selection, when a repository can't be read.
- **loaded**: what this project took from it. It depends on the project: a name collision, a reload that failed.

The shared function knows nothing of the last one: name collisions stay where they are. 72-opencode-tree-view.md needs all three.

## One selection function

`toggleOpenCodeSelection` in `opencode/manager.js` repeats part of `toggle` in `lib/selection.js`. The one difference is wanted:
ticking every item of a plugin one by one must not tick the plugin itself, or its future items would come on by themselves.

**Wanted**: an option of the shared function, such as `toggle(catalog, user, id, checked, { promote: false })`, and no copy. Without
the option, Cursor's behaviour doesn't change.

## Tests in the real OpenCode app

**Written first**, before any code moves, and run on today's code: their results are what the new code is compared with.

With no window and in a sandbox, as in `scripts/opencode-live-test.js`:

1. **Two projects open at once.** Tick, sync and accept in one; the other shows the same state and loads the same items, without a
   reload by hand. Note what it costs today (repeated work, late or stale statuses): 74-opencode-shared-manager.md is decided on it.
   If it shows a wrong state, 74 comes right after this request.
2. **A real command-line session** that loads what was published: its skills and commands are there, with a fake model on this
   machine and no network. In the same session, an `alwaysApply` rule reaches the request to the model, and a command gets its
   arguments.
3. **A repository that can't be read** in a command-line session: the others load, and `load-errors.log` names it.

## Small fixes

- **`actions/setup-node`**: `checks.yml`, `release.yml` and `release-opencode.yml` use v5, which prints a `punycode` deprecation
  warning (DEP0040) in each CI job. v7.2.0 is out (2026-12-02). Whether it removes the warning isn't known. From the release notes:
  v6 limits automatic caching to npm, v7 moves to ESM and no longer sets a dummy `NODE_AUTH_TOKEN`. The npm publication sets its own
  token with `npm config set`, so that should not matter; check it. Keep the exact Node version of the release workflows.
- **`scripts/live_check.py:280`**: `tar.extractall(dest)` prints a `DeprecationWarning`, because Python 3.14 filters archives by
  default. Every member is already checked before. The `filter` argument doesn't exist in every Python in use here: the Mac's
  `python3` is 3.9.6, and it came to 3.9 with 3.9.17. Use it only where it exists.

## Not in this request

- One manager for all open projects (74-opencode-shared-manager.md).
- An update that arrives while the changes of a script are shown: a unit test covers it.
- One function for all timers (E in 11-opencode-architecture.md): when a sixth timer is needed.

## Done when

- The classification, the selection and the order each exist once, and `toggleOpenCodeSelection` is gone.
- The existing tests pass without weaker checks. A test compares the two sides: with nothing paused, the ticked items of `getState`
  are those of the publication, in the same order.
- The three real-app tests pass on macOS, several times in a row, before and after the change.
- CI passes on Windows and Linux with the new `setup-node`, and its log has neither warning, or this file says why one stays. The
  release workflows only run at a release: their change is checked by reading, and said so.
- `docs/code-shape.md`, `docs/development.md` and `AGENTS.md` (under 24,000 bytes) are updated.

## Result (2026-12-23)

- **Before and after**: the real-app tests passed three times in a row on the code of request 70, then three times on this one.
- **Two projects**: all projects say the same and have loaded the same less than 80 ms after a tick or an accept, and less than
  300 ms after a sync (local repository), counted from the start of the action, in three runs. They show the change within 20 ms of
  each other, and one tick reloads each of them once. No repeated work was seen. **One stale status**: while one project syncs, the others still say
  "ok". The settings page can't show it today, as it always asks the app's own location. 74-opencode-shared-manager.md has this.
- **Visible change**: the items of a plugin are listed in the order of the publication (commands, rules, skills), not skills first.
- **After a review**: an item that OpenCode can't load has `selected`, `published` and `loaded` too, as its previous version may
  still run. The times above replace a first "40 ms", which was counted from after the action and other checks;
  a project counts as up to date once its skills come from the new snapshot. Published and loaded items are matched within their own
  repository, as two can share a name and ids.
- **`setup-node` v7**: v5's files load Node's `punycode`, v7.2.0's don't, and DEP0040 is gone
  from the CI log (Windows and Linux, 2026-12-23). Read in v7's files: `NODE_AUTH_TOKEN` is only passed on when it is set and is only used with `registry-url`, which
  no workflow here has, so the npm publication's own token isn't touched. The two release workflows are checked by reading only.
- **`extractall`**: `filter="data"` where `tarfile` has it. The Mac's Python 3.9.6 hasn't, so only CI runs that branch:
  no warning in its log.
