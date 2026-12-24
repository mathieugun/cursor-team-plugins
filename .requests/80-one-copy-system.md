# 80. One copy system for managed repositories, local clones and drafts

From the review of unnecessary constraints (2026-12-24), where it was the third simplification. The user asked for the
rules and the risks to settle first. No code is written yet.

66-run-plugins-from-copies.md gave the managed repositories (followed by URL) a new way to keep copies, and left local
clones and drafts out of its scope. Their partly ticked plugins still use the older way. No other reason for having two is
written in the notes. `lib/materialize.js` names `managed` on 45 lines, many of them to choose between the two.

It should leave **less code than before** (estimate: 100 to 150 lines, without the upgrade step; to measure in the plan). If the plan can't show that,
stop and tell the user: having one set of rules is the point, not a third variant.

## Today

Checked on 2026-12-24 at a23e96c, with `syncCopy` on throwaway folders (macOS) and by reading `extension.js`:

| | Managed repository | Local clone, draft |
|---|---|---|
| Runs from a copy | always | when an item is unticked, its hooks are off, or two repositories have the same plugin folder name |
| Copy's folder after a tick changes | the same | another one, registered again |
| Item unticked while its file has an edit not sent yet | off, the edit saved and shown under **Conflicts** | off, the edit stays in the former copy and nothing says so |
| The same item ticked again | the conflict is still there to resolve | the edit is sent to the repository by itself, when the same items are ticked as before |
| Executable bit changed later | goes both ways (not on Windows) | not copied |
| Folder nobody can open | the copy fails | left out and reported in the log |
| Windows with other ticks | share the copy, the last tick wins | one copy each |

An edit is "not sent yet" for about half a second, or longer while another window holds the lock, so the third and fourth rows
are rare.

## The rules

1. **One set of rules for every copy**: the ones of the managed repositories. A plugin has one copy, plus one for each
   different set of project overrides, and ticks change the files in it.
2. **A fully ticked plugin of a local clone or a draft is still read in place.** An edit there is live at once, which is what
   these are for (`teamPlugins.localRepositories` says so). Only what runs from a copy today does after this.
3. **The extension still runs no Git command that changes a local clone**, and a repository without Git (drafts) works as
   before.
4. **No pauses** for local clones and drafts, as today.
5. **A folder nobody can open is still left out** in a local clone and the drafts: the rule for links says so (README,
   "In your own local clone and drafts"), and failing would turn the plugin off. In `syncCopy` this is an option of its own, not a
   question about `managed`.
6. **Copies made by a recent release carry over**: an edit or a conflict waiting in one is still there after the upgrade. Ask the
   user which releases that means when the plan is written (04-simple-rules.md, rule 5).
7. The view, the log and the messages say **plugin copy** everywhere. "Partial copy" goes away.

`managed` then means only "the extension runs Git there": it stays where Git or pauses are concerned, and goes from
`lib/materialize.js`.

## To settle with the user

1. **Two windows with different ticks.** The user's ticks are shared by the windows of one computer, so this concerns two computers
   on one Remote-SSH host. For local clones they would share one copy, and the last tick wins, as for managed repositories.
   - *Recommended:* accept it. It is the rule that already applies to the others.
2. **Fully ticked plugins from a copy too.** It would be the simplest code (`fromSource` in `lib/selection.js` goes), but an edit
   in the clone would reach Cursor through a copy, a script that uses a file outside its plugin folder would stop working, and
   every start would build copies.
   - *Recommended:* no (rule 2).

## Risks to settle in the plan

- **The upgrade** (rule 6). The folder's name changes, so without a step for it each partly ticked plugin of a local clone gets a new copy
  and its waiting edits stay in the old one. Nothing says so: `unsentEdits` finds none, as the old record has no `folder`.
  In a test, the new rules used on an old copy took it over and sent its edit, so renaming the folder may be enough. A plugin can have
  several old copies, one for each selection it had: rename the one of the current ticks, and decide what is said about edits in the
  others (cleanup keeps those folders). Keep this code in one place, so that it can go once these releases are very old.
- **From a copy to in place.** When the last item is ticked, the copy is left. An edit waiting in it must be sent first, and its
  conflicts must stay under **Conflicts**. The managed code has no such step, as it never leaves its copy. Today the edit stays in
  the copy without a word; a conflict gives a warning (`warnDroppedCopies`).
- **What only Git knows.** The managed path checks the clone's commit, its accepted versions and its sync before a copy is written
  (`prepareManagedCopies`, `checkManagedPlan`). A local clone has none of these, and drafts have no commit at all. Leave the check
  out for them in one place, instead of asking at each step.
- **The user's own Git commands.** A checkout or a rebase in a local clone changes many files while a copy may be syncing. The
  check that the catalog is still the one the copy was planned for (`catalogKey`) then sees a change more often than in a
  managed clone: it must retry soon, and not leave the plugin off or keep retrying while the user works.
- **A name used again.** A draft deleted and created again with the same name finds the copy of the former one, as the folder no
  longer depends on the items. In a test nothing went into the new draft, but an edit that the former copy still held came up as
  a conflict of the new one. Decide whether deleting, moving or renaming a draft also drops its copy (today only
  `partialCopies` forgets it), without losing an edit.
- **An unticked folder that can't be opened** (rule 5): what is left out must never read as deleted, on either side.
- **A link in a local clone** keeps its rules (03-team-repository-symlinks.md): a plugin running from a copy stays on it, and
  nothing is sent to or from it. As ticks no longer change the folder, new ticks can't be applied then: say whether an unticked
  item stays on until the repair or turns the plugin off, as `keepsCopy` does for managed repositories.

## To test first when implementing

In an isolated Cursor, before the rest is written:

1. A partly ticked plugin of a local clone, then a draft, through the managed path: each kind of item ticked and unticked, with one
   registered folder.
2. The last item ticked and unticked again: from the copy to the clone and back, with an edit waiting in the copy.
3. A branch switched by hand in the local clone while Cursor runs, with a partly ticked plugin.

## Done when

- `lib/materialize.js` has no `managed`, and the change removes more lines of code than it adds (tests, docs and the upgrade step apart).
- For a local clone and for a draft: ticking keeps the registered folder, an edit in the copy reaches the clone, and an edit to
  an unticked item shows under **Conflicts**.
- After an upgrade from the latest release, an edit and a conflict waiting in the copy of a local clone's plugin are still there.
- A fully ticked plugin of a local clone is still registered from its own folder.
- A local clone with a folder nobody can open still loads its partly ticked plugins.
- Managed repositories behave as before: their tests change only where a name did.
- The live scenarios cover a partly ticked plugin of a local clone and of a draft. Today only `links.live.js` has one, for the
  link; add to `conflicts.live.js` and `copy-edits.live.js`.
- README.md, docs/development.md, docs/code-shape.md and AGENTS.md no longer describe two kinds of copies.

## Out of scope

- OpenCode: it reads local clones in place and builds its own snapshots (`opencode/snapshots.js`), without `syncCopy`.
- Pinning a branch for one project, also named in the review: a documented feature, kept.

## When

After the next release: the two systems work, and that release already changes how links and old versions are handled.
