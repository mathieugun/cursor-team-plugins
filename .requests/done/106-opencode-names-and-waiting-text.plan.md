# 106. Plan and results

Read 106-opencode-names-and-waiting-text.md first. Baseline (234cca5, macOS, Node 24): 1956 tests, 1944 pass, 12 skipped, 0 fail, 39 s.

## Build

### Names

- `opencode/effective.js`, next to `runningNames`:
  - `shownName({ kind, name, openCodeName })`: `reviewer (trusted-audit)` for an agent whose two names differ, else `name`.
  - `shownNames({ published, effectives })`: agent id -> its shown name. The OpenCode name is that of the item in `published` (`asPublished`)
    when it is `supported` there, else that of the clone when it can load (never accepted: the name that it would have), else there is
    none and the agent has no entry.
  - `shownCatalog(merged, names)`: a shallow copy of the catalog whose agents have their shown name. Only for what is displayed: a copy, never
    the catalog that is published, classified or given to git. Labels made in `lib/` (customizations, additions, Undo) then need no
    change there, and Cursor none at all.
- `opencode/manager.js` `getState`: `running` also for Settings (take away `!settings &&`). Items and unsupported items get `name` from the
  names. Take away their `openCodeName`, which no view uses. `setup.offeredUndo`, `temporary.overlay` and `setupView` get the shown catalog.
- `opencode/manager.js` `presetContext`: `names`, and `merged` is the shown catalog, once all that reads the real one is done.
- `opencode/presets.js`: `indexOf` takes the names (`child.name` is the file's), and `temporaryList` takes `names` from the index.
- **Active items**: `loadedOf` (`opencode/index.js`) also gives `openCodeName`, and `activeItem` (`opencode/setupView.js`) shows an agent by
  `shownName(ref)`, the name that was loaded, also one that is gone from the repository. Without `openCodeName`, as before.

### The line

- `getItemFile` (`opencode/manager.js`) also returns `note` when there is something to say. Texts exactly as in the request.
  - A local clone never waits: no note.
  - Its repository is `locked`, has an `error`, or has no `code` or `record`: the "can't be told" line.
  - It waits when `pause.paused` has its id (agent, server), or when its own file is a held script: in `pause.held` of its plugin and not in
    `pause.agents`. That is what `heldOf` of `getState` finds. Move the lookup out of `getState` and use it in both.
  - The version accepted before is used when `asPublished` says `supported` for it. So a changed server isn't.
  - It isn't queued, and must stay so. Evaluate the one repository only.
- `opencode/gui/init.js` already draws `note` (`openViewer`). `drawFile` (`opencode/gui/presetDialog.js`) has to, in `status-warning`.

### Documentation

`opencode/README.md`: both names in the lists, and the line, where the panel and the opened files are described. `docs/development.md` (beside the
paragraph on `runningNames`): the three functions and why the catalog is copied. `AGENTS.md` needs nothing unless a file is added.

## Samples for the tests

An agent file, as `test/opencode-manager-agents.test.js` writes it: `---\nname: trusted-audit\nmode: subagent\npermissions:\n  - { action: "*",
resource: "*", effect: deny }\n---\nBody\n`. The servers file is `{"servers":{"lint":{"type":"local","command":["node","v1"]}}}`. A command that
waits needs Git's executable bit: a first line `#!/bin/sh` alone is no script. On Windows `chmod` doesn't give it: use
`git update-index --chmod=+x`.

What `getState` said before the change, after the rename that waits:
`"paused":{…,"reason":"changed"}, "name":"reviewer", "openCodeName":"full-audit", "published":true`, while the session had `trusted-audit`.

## Traps, and the test that fails without the guard

| Trap | Test |
| --- | --- |
| The new name is shown while the old one runs | A rename that waits: panel, Settings, preset, editor, picker, preview; then after the review |
| Settings keeps the clone's name | The same, with `settings: true` |
| An agent that a waiting update disables loses its second name | It is in `unsupported`, and still shows the name that runs |
| An agent never accepted has no second name | It shows the one that it would have |
| The reload failed after the review | **Active items** shows what was loaded, Catalog the accepted name |
| The shown name gets into what is published | `resolved.json` and the loaded agent are the same as before |
| Nothing differs | `reviewer` with `name: reviewer` stays `reviewer`; skills, commands and servers never change |
| A label of `lib/` has one name only | Customizations, Temporary with its suppliers, Undo, the message after an addition |
| "The version accepted before is used" for a changed server | A changed server says that it isn't used |
| An agent that only another project ticks says nothing | `getItemFile` has the line |
| An agent that nobody ticks, a local clone or an accepted one has a line | No `note` |
| A held script inside a skill marks its `SKILL.md` | Opening the skill has no line |
| The line is missing in the presets dialog | GUI test of `drawFile`, and of the Catalog viewer |
| A search finds one name only | The picker and the preset editor, by each name |

## May change

`opencode/{effective,manager,presets,setupView,index}.js`, `opencode/gui/presetDialog.js`, `test/opencode-*.test.js`, `opencode/README.md`,
`docs/development.md`. Nothing in `lib/` or `extension.js`. The live scenario (`scripts/opencode-live-native.js`) is done apart from this.

## Not to be done

No change to what runs, waits, is accepted or is published, nor to the names that collisions compare. No skills (109-opencode-skill-id.md). No
button in the viewer. Titles of the viewers stay as they are: they name the file.

## Results (2027-01-01, OpenCode Desktop on macOS)

Reviewer agy (Gemini Neon High), 2 rounds, **approved**. Round 1: 1 major and 3 minors, all fixed. Round 2: 1 minor, fixed after the
approval and read by no reviewer. It broke the code 4 times in round 1, and a test noticed 2. Each fix has a test that fails without it.

| Check, on the last code | Result |
| --- | --- |
| macOS, Node 24 | 1,966 tests, 1,954 passed, 12 skipped |
| Local OrbStack Arch Linux, Node 26 | 1,966 tests, 1,938 passed, 28 skipped |
| OpenCode Desktop live | `main`, `first`, `presets`, `setup`, `temporary`, `current`, `native` (with a new step for a rename that waits) |
| Biome, extension syntax | Passed |

- Not tested: Windows. Cursor's live scenarios weren't run, as nothing of Cursor or `lib/` changed.
- With all seven scenarios at the same time, `presets` timed out once: a click on **Save…** was lost. It then passed three times alone. The
  same scenario had timeouts under load in request 105. Load is the likely cause, not a proven one.
- `getState` with 300 agents: 72 to 84 ms, as before. When all 300 were accepted once, have changed and nobody ticks them: 372 ms, 70 before, as
  each accepted version is read from git.

Departures from the plan:
- `getState` always works out the versions that run. Nothing is listed as paused for a plugin that nobody ticks, and the plan would have
  shown the new name there.
- A repository that can't be read gives its agents no second name, unless what was published before tells it.

Changed after the review:
- The message after a sync names an agent by both names too.
- A file that is a script of a skill that nobody ticks has no line: there is nothing to review yet.
- A script named `null` no longer puts the line on every file of its plugin.
- Tests for the names on preset and plugin rows of **Add temporarily…**, and for a skill, which keeps one name.
