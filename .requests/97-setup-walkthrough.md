# 97. First use and the complete v2.0.0 workflow

**Target.** Cursor v2.0.0, after 92-project-selection.md through 96-setup-status-bar.md.

## Why

Someone who just wants to tick two skills should be able to start immediately. Someone who switches
projects all day should discover how to save and reuse that setup without reading the settings reference.

## First use

Keep adding a repository and trying the bundled sample easy to find when there is no catalog yet. Once
I have a catalog and no selection, give me two obvious ways to start in My setup.

```text
  Set up your environment

  Choose a preset to get started,
  or explore the available plugins.

  [ Choose a preset… ]
  [ Browse catalog… ]
```

Let me skip the preset picker, tick an item, and find it active when I come back. Make saving a reusable
setup discoverable from the preset name. An empty selection I chose deliberately must stay empty. Keep
access to customizations, paused items and diagnostics even when nothing is active.

## Teach the new workflow

- Keep README.md and command descriptions current in each request. Finish the walkthrough, sample,
  screenshots and demo here. Show one realistic journey across two projects, including temporary debugging
  and the change in estimated context. Explain which actions affect other projects and which write team files.
- Check package.json walkthrough completion events. The current tick step waits for a change to
  `teamPlugins.enabled`. Both using a preset and ticking an item should let the user progress.
- Check resources/walkthrough-plugins.md, resources/sample/ and scripts/make-demo.js for old instructions,
  project settings and shortcuts. Update the comparison in opencode/README.md for the features Cursor gets.
  Keep technical details, upgrade decisions and platform limits in the developer docs.

## Before releasing v2.0.0

Cover each selection rule with Node tests and each changed interaction with an isolated Cursor scenario
as it lands. Bring the scenarios together for these end-to-end checks.

1. **Start small.** From an empty profile try the sample. Then add a repository by invitation, skip its
   preset and choose a single skill. Reopen, inspect its source, find it in Catalog, untick and undo.
2. **Reuse.** Copy a team preset, add an item from another repository and select the result in two
   projects. Customize one. Switch away and back. Edit the preset and verify both windows, including
   a customization that temporarily makes no difference.
3. **Debug.** Add a preset and a single skill from the editor, inspect the inventory, keep one item,
   remove the rest and compare costs. Repeat with the sidebar closed. Close and reopen with additions
   outstanding. Check that the other project never acquired them.
4. **Protect existing work.** Exercise a branch pin, a multi-root project, Remote-SSH, paused executable
   changes and an unsent edit in a copy. Check ordinary use leaves Git clean. Separately author a team
   preset and verify exactly the intended repository change.
5. **Inspect the UI.** Check keyboard access, narrow widths, two similarly named items, the empty state,
   an update while the view is folded and recovery of a blank view. Record what still needs a hand check.
6. **Upgrade without reselecting tools.** Exercise 92-project-selection.md with settings from 1.1.0 and
   1.2.0. Compare the old global selection with what Cursor receives through **Default** in two projects.
   Check exclusions, repository configurations and branch pins. Change the preset, restart and verify
   the import never runs again. With a fresh profile, verify **Default** starts empty.

Follow the repository release process after the requests land. The target is one Cursor release,
v2.0.0, with its own version commit.
