# 93. Personal presets across repositories

**Target.** Cursor v2.0.0, after 92-project-selection.md.

## Why

The team gives me a useful starting point. I usually leave out a few skills, add others from another
repository and want to reuse the result. Today applying two team presets accumulates their contents,
and saving my selection edits one repository's marketplace.

## Choosing and editing

- Give me one picker for **My presets** and **Team presets**, available from the active preset name and
  the Command Palette. Show the current choice, default, source of team presets, item counts and estimated
  context cost. A team and I can both have a preset called Backend.
- **Use in this project** switches the personal preset. Keep the project's customizations. Switching from
  Backend to Frontend drops items supplied only by Backend. **Use default** follows my default again.
- **New preset…**, **Duplicate**, **Rename**, **Edit…**, **Make default** and **Delete** manage my presets.
  A personal preset can mix whole plugins and individual items from several repositories. Editing uses a
  dedicated picker with the preset's own contents. Cancel leaves everything untouched.
- Editing Backend changes every project that uses it. Say so before saving. Renaming it preserves those
  choices. For deletion, show the consequences and provide a clear replacement for a preset still in use.
- **Save current setup as…** creates a personal preset from my everyday selection, including project
  customizations. **Save customizations to preset…** previews what will change for other projects. Neither
  incorporates temporary additions. Keep the separate action to reset project customizations.
- A preset has one format. I can also **Add temporarily…** with 95-temporary-additions.md. No separate role,
  nested presets, inheritance or personal blacklist.

## Team presets

Keep `teamPresets` in .cursor-plugin/marketplace.json and the authoring, validation, rename and invite
support from 55-presets.md. A team preset is a starting point. Let me preview it and make my own copy,
or add it temporarily. Later edits to the team's list never silently change my copy. A repository update
can still update the contents of the selected skills.

Offer this choice when adding a repository and when an invite names a preset. Preselecting a name never
consents to activation. Make the effect on the current setup clear before replacing it. Keep the review
of newly enabled MCP servers and hooks, and existing protections for changed executable code.

Make **Save as team preset…** an explicit repository authoring action. Show the selection for that
repository only, including any items the team format would leave out. Keep the usual review, commit and
push workflow. Saving a personal preset never edits marketplace.json.

## Settle before the plan

- A colleague adds a skill tomorrow. Proposed default for new personal presets is to keep the items I
  chose today. Decide whether to offer an explicit way to follow future items in a plugin. Ticking the
  last item individually must not silently change that choice. Include partial plugins and imports.
- Decide what happens to customizations after explicitly saving them into the preset, and how the picker
  explains the result. Ordinary preset edits and switches always preserve them.
- Distinguish an unavailable repository or item from an intentional removal when editing. Check repository
  aliases, recorded renames, project branches, and a local clone temporarily replacing a managed one.

## Checks

1. Start with the team's Backend. Omit a skill and add a rule from a second repository. Save my Backend.
   Confirm both repositories stay clean. Change the team's list and verify mine stays as chosen.
2. Select my Backend in two projects. Edit and rename it. Both projects follow, each keeping its own
   exceptions. Change the default and verify only projects following the default switch.
3. Preview a preset that adds a server and cancel. Check the selection, accepted code, files and running
   plugins. Repeat the check with an invite to a repository already configured.
