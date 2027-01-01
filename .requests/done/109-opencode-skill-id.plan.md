# 109. Plan and results

Read 109-opencode-skill-id.md first. Baseline (878af1a, macOS, Node 24): 1968 tests, 1956 pass, 12 skipped, 0 fail.

## Build

- `opencode/skills.js`: `skillId` (the folder, or the plugin's name for a root skill, from the item's id) and `isHidden` (both settings, as
  OpenCode reads them). `withContent` (`opencode/convert.js`) takes ID, `label` and `autoinvoke` from there, never the ID of the published list.
- `editor.add` gets the ID and the label; the cost counts each once; a new label alone reloads the skills (`textOf`).
- `shownName` and `shownNames` (`opencode/effective.js`): `ID (label)` for skills.
- Names that are taken: only IDs of OpenCode's list (`namesFromList`); the user's skills are found as OpenCode finds them (`scanSkillsDir`);
  the user's names are looked up before the built-in ones.
- Cursor: `nameProblem` (`lib/checks.js`), a warning with `push: false`, which `pushProblems` leaves out.

## Traps, and the test that fails without the guard

| Trap | Test |
| --- | --- |
| A team skill takes the place of the user's, without an error | `opencode-skills`, `opencode-collisions`, live `native` |
| A label of the user's keeps a team skill out | `opencode-skills` |
| The published list of 1.2.0 gives the old ID | `opencode-skills`, `opencode-convert` |
| A new label alone isn't loaded | `opencode-skills` |
| The ID of a root skill is `.` or its label | `opencode-skills`, `opencode-convert` |
| A spelling of the settings is read otherwise than by OpenCode | `opencode-convert`, each value measured |
| A push asks about two names, or no longer checks the file | `catalog`, live `checks` |

## Results (2027-01-01, OpenCode 2.7.0 and Cursor on macOS)

Reviewer agy (Gemini Neon High), 1 round, **approved** with 7 minors, all fixed afterwards and read by no reviewer. It broke the code 5 times
and no test noticed. Each of those breaks, and the sixth place it suspected, now fails a test.

| Check | Result |
| --- | --- |
| macOS, Node 24, last code | 1,977 tests, 1,965 passed, 12 skipped |
| Local OrbStack Arch Linux, Node 26, last code, two shards | 1,977 tests, 1,949 passed, 28 skipped |
| OpenCode Desktop live, last code | `main` and `native` (a new step each), `first`, `presets`, `setup`, `temporary`, `current` |
| Cursor live, before the review's fixes, which changed only `opencode/` and tests | 43 of 43 scenarios (`checks` has a new step) |
| Biome, extension syntax | Passed |

- Not tested: Windows.
- A Linux run on an archive made by macOS `tar` failed: its `._*` files were taken for tests and for items of the fixtures. `git archive` has none.

Changed after the review:
- `metadata: { ... }` is read with its quotes and comments (`"PR #42"` cut the line), and a list there is no longer read as a mapping.
- Tests for a label edited in a local clone, the label in Active items, the label of the version that runs, a root skill of a repository that
  can't be read, and a `SKILL.md` named in `opencode.json`.

## For the release notes of the OpenCode plugin

- The ID of a team skill is now the name of its folder, as for OpenCode's own skills, and `name:` is its label. A skill in `quick-review/`
  with `name: Quick review` was `Quick review` and is now `quick-review`. Change agents' permissions and instructions that use the old name.
- A team skill whose folder has the name of a skill of yours or of OpenCode, such as `report`, is now left out, and its row says so.
- `opencode/autoinvoke` below `metadata:` counts, and wins over `disable-model-invocation`. Both take `yes`, `on`, `1` and quoted values too. Some
  skills can change between offered to the model and hidden.
