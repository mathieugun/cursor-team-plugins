# 80. One copy system for managed repositories, local clones and drafts

From the review of unnecessary constraints (2026-12-24), where it was the third simplification. The user asked for the
rules and the risks to settle first.

66-run-plugins-from-copies.md gave the managed repositories (followed by URL) a new way to keep copies, and left local
clones and drafts out of its scope. Their partly ticked plugins still use the older way. No other reason for having two is
written in the notes. `lib/materialize.js` names `managed` on 45 lines, many of them to choose between the two.

It should leave **less code than before** (estimate: 100 to 150 lines; to measure in the plan). If the plan can't show that,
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
6. The view, the log and the messages say **plugin copy** everywhere. "Partial copy" goes away.

`managed` then means only "the extension runs Git there": it stays where Git or pauses are concerned, and goes from
`lib/materialize.js`.

## Settled with the user (2026-12-24)

1. **Two windows with different ticks** share the copy, and the last tick wins, as for managed repositories.
2. **A fully ticked plugin** of a local clone or a draft stays read in place.
3. **No upgrade step.** Nobody uses local repositories today, so nothing is carried over from the copies of 1.1.0 and before. They stay on
   disk: cleanup keeps the ones that hold an edit or a conflict.
4. **The last item ticked**: the edit waiting in the copy is sent first, then the plugin runs in place. When the copy can't be synced
   (a busy lock), it runs in place anyway and the edit is sent by a retry. Its conflicts stay under **Conflicts**.
5. **A folder nobody can open** is left out when it is in the local clone, as today. In the copy it stops the sync of that plugin, as for
   a managed repository.
6. **A link in a local clone** stops only the copy of the plugin that holds it (it stopped every copy of the clone). An unticked
   item then turns the plugin off until the repair, more ticks leave it running as it was (`keepsCopy`). Plugins read in place keep
   their rule.
7. **A draft deleted and created again with the same name**: no special code. In a test nothing of the former copy reached the new draft,
   and an edit it still held shows as a conflict, so nothing is lost.
8. **A copy that can't be updated** shows in the status bar for a local clone and a draft too.
9. It lands before the next release.

## Known gaps (from a review, discussed with the user on 2026-12-24)

Real, improbable, and left out because a fix would make the code convoluted. The first can delete a file of a new draft. Point 7 above was too
optimistic: it holds for a changed file, not for one that was added or deleted.

- A draft deleted by hand and created again with the same name receives what waited in the former copy.
- The last item ticked while a folder of the source can't be opened: an edit below it stays in the copy.
- A file deleted in the copy, its item unticked while the source folder can't be opened: the deletion is forgotten.
- The executable bit alone changed, then the item unticked before the sync: the change is forgotten.

Two others of that review are fixed: a conflict choice is refused while the plugin, or the path of the copy's file, has a link.
A second review found four more, all fixed: that check now covers the copy's own holder and comes before any read, Compare looks
the files up when it is clicked, and what was just ticked doesn't go in a copy whose sync record is locked.
A third review found that Compare failed when another conflict couldn't be read (fixed) and three effects of replacing a copy's folder
with a link: not supported, see "What can be changed by hand" in 04-simple-rules.md.
A fourth review found that the record check missed files already in the copy, and that a folder of the copy that can't be opened
stopped the sync without a retry: both fixed. Left as it is: after a rename that only changes the case, Compare or Keep from an
older notification says that the conflict is gone, while **Conflicts** lists it under its new name.
A fifth review found that a sync that stops halfway, then a source that goes back before a retry, sends the copy's files to the clone.
Discussed with the user on 2026-12-25 and documented only (`docs/development.md`): improbable, already so on `main`, and Git restores
the files.

## To test first when implementing

In an isolated Cursor, before the rest is written:

1. A partly ticked plugin of a local clone, then a draft, through the managed path: each kind of item ticked and unticked, with one
   registered folder.
2. The last item ticked and unticked again: from the copy to the clone and back, with an edit waiting in the copy.
3. A branch switched by hand in the local clone while Cursor runs, with a partly ticked plugin.

## Done when

- `lib/materialize.js` has no `managed`, and the change removes more lines of code than it adds (tests and docs apart).
- For a local clone and for a draft: ticking keeps the registered folder, an edit in the copy reaches the clone, and an edit to
  an unticked item shows under **Conflicts**.
- A fully ticked plugin of a local clone is still registered from its own folder.
- A local clone with a folder nobody can open still loads its partly ticked plugins.
- Managed repositories behave as before: their tests change only where a name did.
- The live scenarios cover a partly ticked plugin of a local clone and of a draft. Today only `links.live.js` has one, for the
  link.
- README.md, docs/development.md, docs/code-shape.md and AGENTS.md no longer describe two kinds of copies.

## Out of scope

- OpenCode: it reads local clones in place and builds its own snapshots (`opencode/snapshots.js`), without `syncCopy`.
- Pinning a branch for one project, also named in the review: a documented feature, kept.
