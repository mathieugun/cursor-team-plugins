# 04. Simple rules before special cases

**Aim** (from the user, 2026-12-24). Write down the decisions that made the last simplifications possible, so that a later session
doesn't make things complicated again.

**Status.** Decided, and applied in the commits named below. It stays here, like 02-shared-code.md, as a guide for new work. Read it
before planning a request, fixing a review's findings, adding a state or an exception, or changing what a
released version left.

## The rules

1. **Refuse early instead of living with a bad state.** Check what is about to be installed, and stay on what works when it is
   refused. Don't let the clone move and then teach everything that reads it to cope.
2. **Check the thing itself, not something close to it.** The commit that arrives, not the one installed. The files that the rebase
   gives, not a merge that is usually the same. What can't be read is an error, never "nothing there".
3. **A plain rule that refuses a little too much beats an exact one with cases.** If it needs a table to explain, change the rule. The
   same rule on every system, and in both hosts.
4. **A second special case for the same rule is the signal to question the rule**, not to add a third.
5. **Ask the user about upgrades, every time.** The user may not think of it. When a change touches what a released version left (a
   setting, an id, a folder name, a record, a copy and the edits in it), ask before writing the plan: which releases must carry over,
   when they came out, and what someone who upgrades loses without it. The same goes before removing support for an old release.
   Propose to support the recent ones and to drop the very old ones. Never delete what an old release left on disk: it can hold an
   edit.
6. **A rare gap can be documented instead of closed**, when closing it costs a check at every refresh or
   a new state. Write the limit in `docs/development.md` and the reason in `docs/code-shape.md`.
7. **Ask who has the problem.** "No team is known to do this" is a reason to refuse or to leave out. A case that a review can
   build isn't by itself a case that someone has.

A finding of a review is real or not, and that is one question. How to answer it is another: fix it, change the rule so that it
can't happen, or document it. Give the user these choices, with what each one costs.

## What can be changed by hand

Agreed with the user on 2026-12-24, about the extension's private storage:

- **Supported:** editing, adding or deleting files inside a plugin, either in its live copy or in its source (the clone or draft).
  Agents usually edit the live copy, and the sync carries the changes both ways.
- **Not supported:** changing anything around those files. That means replacing the copy's folders with links, moving them, or
  touching the sync record and the saved edits.

A finding that needs the second kind is answered with this rule and gets no code. The checks that exist stay: they are small, and a link
inside a plugin can come from ordinary editing. A file that another program locks for a moment is not a change by hand.

## Where they come from

| Before | What it cost | Now | Commit |
| --- | --- | --- | --- |
| A commit with a link was installed, for fear that refusing it would also refuse its repair | An older catalog, older pauses, the ticks of each copy and a rule for each action, for a clone ahead of what was running | Never installed (rules 1 and 2). The repair passes, as the check is on the commit that arrives | 9846579: 155 lines of code fewer |
| A Python environment was recognised by its `pyvenv.cfg`, under any name | Three reviews in a row found a link that it let through, and each fix added a case | A fixed list of folder names (rules 3 and 4) | 6a65237 |
| A skill in a folder that isn't checked (`skills/venv`): first a line in the README | A table to explain what happened in each host | The name is refused everywhere (rule 3), whatever the case of `SKILL.md` since a23e96c | 6a65237 |
| What releases up to 1.0.18 left was still read and moved, and so was the deprecated `projectPlugins` | A third list in every project tick, old names in each lookup | Dropped (rule 5). The user confirmed the two recent ones, 1.0.18 and `projectPlugins`, on 2026-12-24. Request 107 (2026-12-31) brought back the upgrades from 0.4 to 1.1.0, without `projectPlugins`: the team still has those releases | 6e4b28d: 410 lines of code fewer |
| The check of an update used a merge | A rebase leaves out a commit that the team already made: a plugin with a link could be installed | The rebase itself is tried first, in a temporary folder (rule 2) | a4063ed |
| A link that Git wrote as text, outside the plugins, whose folder an uncommitted edit makes a plugin | Seeing it meant reading the commit's links at every refresh | Documented (rule 6): no link is followed, and the edit can't be pushed | a4063ed |

"Lines of code" counts `extension.js`, `lib/` and `opencode/`, without tests and docs.

The details on links, with what was tried and declined, are in 03-team-repository-symlinks.md.

## Before adding complexity

Ask these when a plan or a fix adds a state, a stored field, an exception or a second way to do the same thing:

- Can the bad state be refused before it exists?
- Is there already a rule that covers this, and could it be a little wider?
- Can it be said to a user in one sentence?
- Does it touch what a released version left? Then ask the user (rule 5).
- Is it the second exception to the same rule?
- Who has this problem today? If nobody is known to, what happens to them if we only document it?

If the answer is still to add it, write why in `docs/code-shape.md`.

## Complex on purpose

Looked at in the same review (2026-12-24) and kept. Don't simplify these without a new reason:

- **Copies that are edited and sent back** (`lib/materialize.js`): the agent edits the file it loaded, and that edit must reach the
  repository.
- **The shared record of ticks** (`lib/copyState.js`): two computers can use one Remote-SSH host with different settings.
- **The recovery of a lock** (`lib/lock.js`): a window can close at any moment. It is heavy, but in one file.
- **A branch pinned for one project**: a documented feature with its own clone.

**Data loss is always discussed with the user, but the rule against it is not absolute** (from the user, 2026-12-24). When a case can lose
an edit or a file, say so, with how it happens and what each answer costs. The user may then decide to drop an improbable case whose fix
would make the code convoluted: document it (rule 6). Never drop one without asking. The first four are under "Known gaps" in
80-one-copy-system.md.

Following a link, or running code that wasn't accepted, is still never the price of a simpler rule.
