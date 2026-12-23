# Plan: 71. OpenCode, one calculation of what is active

Request: `71-opencode-one-calculation.md`. Branch: `request/71-opencode-one-calculation` from `main`.

## Order

1. The three real-app tests in `scripts/opencode-live-test.js`, run several times on the code of request 70. Results below.
2. `opencode/effective.js`, `toggle(..., { promote })`, then the manager uses them.
3. The small fixes (`actions/setup-node`, `scripts/live_check.py`).
4. Documents, then the whole suite, the lint and the real-app tests again.

## Design

- `effective.effectivePlugins({ plugins, selection })` (`opencode/effective.js`): the plugins of **one** repository, sorted, each
  with its `items` sorted: what `convert.classifyPlugin` says (supported or why not) and `selected`. The caller goes through the
  repositories in their configured order, so the order of repositories isn't a sort key any more. It reads the files of the plugins
  it is given: the publication gives the snapshot's, inside `readStrictly`, the settings page the clone's.
- The items kept from an earlier publication belong to repositories that give nothing new, and are already in order: they take
  their repository's place, with no second sort.
- `getState`, for each item: `selected` (replaces `checked`), `published` (in the current `resolved.json`) and `loaded` (this
  project gave it to OpenCode). `opencode/index.js` notes what each registration gave, as a reload can fail for commands only.
  A plugin's `checked` and `indeterminate` stay: request 72 redefines them.
- Rows of the settings page follow the order of the publication (by id inside a plugin): commands, rules, then skills. Before,
  skills came first. It is the only visible change, and the comparison of the two sides asks for it.

## Real-app tests

- Two projects: the settings page works in the first, the second is asked through the app's API (`location[directory]`).
- Command line: `opencode-cli serve`, then `run --server` with a fake model on `localhost`. `run` sends `/name` as plain text (probed),
  so the command goes through `POST /api/session/<id>/command`, in the same session.
