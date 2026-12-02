# 39. Show a skill's other files in the tree

Skills can reference other files (in the skill directory or a subdirectory): we should show them in the tree.

Design approved in chat on 2026-12-02:

- Every file of a skill's folder except its own `SKILL.md` is listed under the skill row, nested like the Explorer:
  a collapsed folder row per subfolder, folders first then files, each by name. Files open on click; no checkbox (they
  follow their skill, as partial copies already do). A skill's `scripts/` becomes a `scripts` folder row like any other.
- A plugin's own top-level `scripts/` folder is shown the same way: one collapsed `scripts` folder row under the plugin.
- Skipped: names starting with `.`, `node_modules`, `__pycache__`. Links are followed only inside the plugin, cycles
  stop. At most 500 files per skill (or per plugin `scripts/`); beyond that a last row says `more files not shown`.
- A root skill (`SKILL.md` at the plugin root) lists no files; a subfolder that is itself a skill of the plugin is left
  out of its parent skill's list.
- Only the team plugins view: the outside view (loose project and personal items, other plugins) stays as it is.
