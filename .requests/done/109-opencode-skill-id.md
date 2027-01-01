# 109. Give a team skill the ID that OpenCode would give it

Found when a personal OpenCode setup was moved to a neutral repository (2026-12-31). The fix is in the OpenCode plugin. The warning is
for both editors.

## Today

A skill has two names: its folder, and `name:` in the frontmatter of `SKILL.md`. OpenCode and our plugin don't take the same one as its ID.

| Loaded by | ID | `name:` |
| --- | --- | --- |
| OpenCode, from `~/.config/opencode/skills` or `.opencode/skills` | The folder | A label |
| Team Plugins | `name:`, or the folder without one | The ID and the label |

OpenCode's rule: https://opencode.ai/docs/skills/ ("The file path determines the skill ID. The frontmatter `name` is only a display label").

The ID is what an agent's permissions, the `skill` tool and `@skill-id` in a message use. So a skill that works in OpenCode can stop
working once it comes from a team repository, and nothing says so.

Example: `skills/quick-review/SKILL.md` with `name: Quick review`, and an agent that may load only that skill:

```yaml
permissions:
  - { action: skill, resource: "*", effect: deny }
  - { action: skill, resource: "quick-review", effect: allow }
```

As personal files, the skill is `quick-review` and the rule matches it. From a team repository it is `Quick review`, so only the
`deny` matches.

Measured with OpenCode 2.7.0 and version 1.2.0 of the plugin, on Windows: `GET /api/skill` listed the ID `Quick review` for that file,
and `quick-review` once `name:` was the folder's name. The agent then loaded it.

Cursor's documentation says that `name` must match the folder (https://cursor.com/docs/context/skills), so a skill written for Cursor
rarely has this. One written for OpenCode can, as `name: Git Release` in `git-release/` is the example of OpenCode's own documentation.

## Proposal

1. **The ID is the folder's name, and `name:` the label**, as in OpenCode. `openCodeName` of a skill comes from `child.name` in
   `opencode/convert.js`, and `editor.add` in `opencode/index.js` gets the two apart.
2. **The search for names that are taken follows the same rule.** `addSkillFromFile` in `opencode/collisions.js` reads `name:` first for
   the user's and the project's skills too. A personal `quick-review/` with another `name:` is then not seen as the `quick-review` of
   the team.
3. **A warning when the two names differ**, in `lib/checks.js`, shown in both editors: `The skill's name is "Quick review" and its folder
   "quick-review". Cursor expects the same name.` It is a warning, so it doesn't stop a push. `docs/development.md` says today that this
   isn't checked.
4. **The lists show both names where they differ**, in the way that 106-opencode-names-and-waiting-text.md settles for agents.

Only the warning, without 1 and 2, would be less work, but a valid OpenCode skill would go on having another ID here than in OpenCode.

## What changes for a team

A skill whose two names differ gets another ID with the update. A permission or an instruction that uses the old one has to be corrected:
the release notes must say so, with the example above. A skill whose names are the same, or that has no `name:`, keeps its ID. Ticks and
presets use the folder already, so they stay.

No alias for the old ID: OpenCode would list the skill twice.

## Not in this request

- Agents and commands. An agent's `name:` is also read before its file name, and 106-opencode-names-and-waiting-text.md is about showing it.
- Rewriting `name:` in a repository.
- How Cursor finds two skills of the same name in a plugin (`markDuplicates` in `lib/catalog.js`).

## To check before the plan

1. A plugin that is itself one skill, with `SKILL.md` at its root: which folder name does it have in OpenCode, where the plugin is a
   snapshot with a generated folder name? The plugin's name is the likely answer.
2. Two skills with the same folder name under two declared `skills` paths of one plugin: today `name:` can tell them apart, and then it no
   longer would. The second must be shown as left out, as for two plugins.
3. Where a label is shown in OpenCode Desktop, and that a label with spaces is fine there.
4. That `cost.js` counts the ID and the label, no longer the ID twice (`2 * item.openCodeName.length`).

## Acceptance

1. The skill of the example is listed by OpenCode with the ID `quick-review` and the name `Quick review`, from a synced repository and from
   a local clone, and the agent of the example loads it.
2. A personal skill in a folder `quick-review`, whatever its `name:`, wins over the team's, and the team's row says so.
3. A skill with two names has the warning in the Cursor view and in OpenCode, and can be pushed. One without `name:` has none.
4. What was ticked, and the presets, are the same after the update.
5. `opencode/README.md` ("What loads") says which name is the ID, and the release notes say what to correct.

## Measured before the plan (2027-01-01, OpenCode 2.7.0 on macOS, an isolated server and Desktop)

- The ID is the name of the folder that has `SKILL.md`, also below grouping folders (`teams/release/SKILL.md` is `release`), and for a source
  that is itself a skill (`extra/SKILL.md` is `extra`). A file `flat.md` at the root of `skills` is `flat`. `name:` is only the label.
- `editor.add` takes an ID and a label that differ, and a label with spaces, brackets and quotes. It refuses a skill without a label.
- A permission matches the ID only. With a rule for the label, the skill isn't offered and can't be loaded.
- The model is given both: `<id>team-review</id>` and `<name>Team review label</name>`. Desktop's list after `@` shows and inserts the ID.
- **`editor.add` with an ID that is there already replaces that skill, without an error**, also a personal one. So the search for names that are
  taken is what protects the user's skills.
- In a transform, `editor.list()` has the personal and project skills too, nested and flat ones included, and not only the built-in ones
  that `docs/code-shape.md` names for 2.6.7. Two effects with version 1.2.0:
  - A personal skill `other` with `name: labelled` keeps the team's `labelled` out, as `namesFromList` takes IDs and labels.
  - For a personal skill in a grouping folder, or a flat file, the team's row names "OpenCode built-in" as the winner.
- A root `SKILL.md` is a skill of the catalog only when `plugin.json` declares `skills: ["."]`. Without `name:`, it is called `.` today, in lists
  and as the ID.
- Two skills `a/same` and `b/same` of one plugin with different `name:` both load today. With the folder as the ID, `resolveCollisions` leaves out
  the second and names the first.
- A team skill in the folder `report` with another `name:` loads today. It then has the ID of a built-in skill, and is left out.
- The published list (`resolved.json`) holds the folder's name beside the old ID, so the new ID can be taken from a list that an earlier
  version wrote.
- Before a push from Cursor, `confirmChecks` asks for every problem of a plugin that the push touches, also for a warning.
- `opencode/autoinvoke: false` below `metadata:` hides a personal skill from the model, and a team skill is still offered: version 1.2.0 reads only
  `disable-model-invocation`, and of that only a plain `true`. OpenCode reads `true`, `yes`, `on` and `1` as true, and `false`, `no`, `off` and
  `0` as false, in any case and also in quotes, for both settings. `opencode/autoinvoke` wins when it has one of these values. It counts
  only directly below `metadata:`, also as `{ ... }` and with a quoted key.
- Baseline (878af1a, macOS, Node 24): 1968 tests, 1956 pass, 12 skipped, 0 fail, 47 s.

## Decided with the user (2027-01-01)

Reviewer: agy.

- The warning shows in Cursor only: a skill with two names is valid in OpenCode, whose lists show both, as `git-release (Git Release)`. This
  replaces "both editors" above, in the third point of the proposal and of the acceptance.
- No question about it before a push.
- The ID of a skill at the root of a plugin is the plugin's name.
- Only IDs are compared with the user's own skills, never labels. Those in a grouping folder, and flat files, count as the user's in the text
  of the row.
- Also in this request: whether the model is offered a team skill follows both settings of OpenCode, read as OpenCode reads them.
- The new ID and the setting work from a list that an earlier version published. Nothing else has to be carried over.
