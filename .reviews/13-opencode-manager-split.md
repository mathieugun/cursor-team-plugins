# OpenCode manager: split `manager.js`, 2026-12-27

From the design and architecture part of 12-opencode.md, kept open when that review was closed. Line numbers refer to
`main` at `5234889`.

`opencode/manager.js` is 1,463 lines (1,426 at the review). It holds repository management, publication,
synchronization, pause evaluation, update notices, item inspection and the state that Desktop shows.

None of this is a known bug, and no general rewrite is needed: extract one module when a change touches that code, and
keep the existing tests.

| Possible module | Responsibility | Starting point |
| --- | --- | --- |
| `opencode/publication.js` | Snapshot planning, preservation, publication and retirement | `rebuildAndPublishUnlocked` (`opencode/manager.js:378`) |
| `opencode/state.js` | The state Desktop shows and the explanation of differences | `getState` (`opencode/manager.js:581`) |
| `opencode/inspection.js` | Files, diffs and acceptance checks | `findItem` (`opencode/manager.js:855`), `getDiff` (`opencode/manager.js:1328`) |

`manager.js` keeps the order of the operations and the locks. Decisions shared with Cursor stay in `lib/`.
