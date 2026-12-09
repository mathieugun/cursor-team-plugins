# 55. Presets in `marketplace.json`

Picked from `ideas.md` (Smaller follow-ups) on 2026-12-09. This file holds the request, the brainstorm and the
decisions; the design review of 2026-12-09 (at the end) settles what the brainstorm left open. Plan:
55-presets.plan.md.

## Problem

Since 29-invite-link.md (settled 2026-11-29), adding a repository, by **Add repository** or by an invite link, leaves
every plugin unticked: a newcomer lands on a full tree and has to work out which plugins matter to them. Request 29
left curated enabling to presets. (The `ideas.md` entry still said "enabling every plugin of a new repository is enough
for now", written before that decision.)

## Request

A team repository declares named sets of plugins and items ("backend", "data") that follow a person's role. When a
repository is added, a quick pick offers them; picking one enables its plugins and items once. Champions create and
remove presets from the view and publish them with the usual **Commit and push**. Project lists
(`teamPlugins.projectEnabled`) follow the codebase, presets follow the person, so the two don't overlap.

## Decisions (brainstorm, 2026-12-09)

- **Format**: a top-level `teamPresets` key in `.cursor-plugin/marketplace.json` (not `presets`, to avoid a clash if
  Cursor adds a key of its own; Cursor's schema ignores unknown keys, as for `renamed`, see docs/code-shape.md):

  ```jsonc
  "teamPresets": {
    "backend": { "description": "API and database work", "enable": ["review", "api", "docs/skills/write-readme"] },
    "data":    { "description": "Notebooks and pipelines", "enable": ["review", "notebooks"] }
  }
  ```

  Ids are relative to the repository (no `acme:` prefix: the repository's local name is assigned per person by
  `assignNames`), with the same grammar as `teamPlugins.enabled` after the prefix: plugins and single items. `enable`
  only, no `exclude`. Preset names follow the plugin name rule.
- **One-time activation**: applying a preset adds its ids to the global `teamPlugins.enabled`. It only adds: it never
  unticks anything and never touches `teamPlugins.excluded` or the project lists. Nothing remembers which presets
  were applied; once applied, a preset is a starting point. Running **Apply preset…** again picks up a preset's
  newer contents.
- **One picker**, multi-select (presets are unioned), each row with the preset's description, its plugins and the
  context cost of what it would add (`lib/context.js`), plus "None, I'll pick in the view". Before enabling, the
  confirmation names the MCP servers and hook groups it would turn on (they run commands; request 29's consequences).
  It is shown:
  - after **Add repository** and after an invite link, once the clone has finished (the catalog cannot be read
    before), only when the repository declares presets;
  - from **Apply preset…** on a repository's right-click menu;
  - with the invite link's `preset=<name>` parameter, which pre-selects that preset (still confirmed: when the
    extension is already installed, Cursor asks nothing before the link reaches it). An unknown name falls back to
    the plain picker with a short note. The value is encoded twice like `url` (Cursor decodes the query once) and
    validated with the name rule.
- **Copy invite link** offers "No preset" and the repository's presets.
- **Save my selection as preset…** on a managed or local repository's right-click menu (not drafts): a quick pick of
  the existing presets ("Replace backend") and **New preset…**; a name (validated, a taken name asks to replace) and
  an optional description (pre-filled when replacing). It saves the global selection for that repository only (no
  project overrides). A plugin enabled with some items excluded is saved as the list of its ticked items, so the
  preset matches what the user sees (it then won't follow items added to that plugin later). The edit keeps the
  file's comments and layout (`lib/jsonc.js`), shows under **Local changes**, and a message offers **Commit and push**;
  nothing is pushed by itself. Refused with a reason when nothing of that repository is ticked, or when
  `marketplace.json` is invalid or holds conflict markers.
- **Remove preset…** on the same menu: pick a preset, confirm, remove it with `lib/jsonc.js`, same **Local changes**
  path. It changes nothing for people who already applied it.
- **Checks** (`lib/checks.js`, through the catalog's `problems`): a malformed `teamPresets`, a preset naming a plugin
  or item the repository doesn't have, or an invalid preset name is shown in the view, as a diagnostic and before a
  push (`pushProblems`).
- **Renames**: renaming a plugin or an item (`lib/rename.js`) rewrites the matching `teamPresets` entries in the same
  write as the `renamed` record.
- Presets stay out of the tree.

## Rejected (brainstorm, 2026-12-09)

- **Subscription** (the user follows `acme:@backend`, resolved at every apply): one commit to a preset could bring a
  plugin with MCP servers or hooks onto everyone's machine without asking, and it needs a new id kind in
  `lib/selection.js`, `normalizeIds`, `followRenames`, the tree's tick states and the project overrides.
- **One-time activation plus a "preset changed" notice**, with a baseline per applied preset (`seen`, `added`) in an
  `application`-scoped setting so local and Remote-SSH sides share it, removal rules (only ids the preset added,
  still enabled, not kept by another applied preset), rename following and branch-switch handling: too much
  machinery for a rare case that re-running **Apply preset…** covers.
- An `exclude` list in presets: not needed yet; partial plugins are saved as their ticked items.
- A **Presets** node in the tree.

## Out of scope

- Drafts (no invite link, no `marketplace.json` to publish).
- Presets spanning several repositories (the parked "company index repository" idea).
- Applying a preset to a project (`projectEnabled`): presets follow the person.
- Following a preset after it is applied (see Rejected).

## Decisions (design review, 2026-12-09)

- **Applying ticks fully**: a preset id is applied like ticking it in the view (`selection.toggle(id, true)`, as
  `enableNew` does) when it is not ticked yet: a named plugin becomes fully ticked, and a named item that was excluded
  is ticked again. So the exclusions of the preset's own ids are cleared; nothing is ever unticked and no other entry
  of `teamPlugins.excluded` changes. This replaces "never touches `teamPlugins.excluded`" above.
- **No "None" row**: the picker is multi-select, so a "None" row could be ticked with a preset. Esc, or OK with nothing
  ticked, means none; the placeholder says so.
- **Invite link for a repository already followed**: with a `preset` parameter and a repository that declares presets,
  the picker opens with that preset pre-selected (still confirmed) instead of the "already configured" message.
- **Add local repository** offers the presets too, like **Add repository** and the invite link.
- **Confirmation only when it runs commands**: the modal shows only when the picked presets would turn on MCP servers
  or hooks, and names them; otherwise ticking presets in the picker and pressing OK is the confirmation.
- **Malformed presets are warnings** (Cursor ignores `teamPresets`, so nothing breaks for it): the bad preset, or the
  unknown id, is skipped by the picker.
- Removing the last preset removes the `teamPresets` key. Replacing a preset keeps its place in the file.
