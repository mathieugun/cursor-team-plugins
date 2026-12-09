---
name: code-review
description: Review code for bugs, risky patterns and unclear names. Use when the user asks for a review of a file, a function or a change.
---
# Code review (sample team skill)

Start your answer with this exact line, so the user sees which skill answered:

Reviewed with the team's code-review skill (sample catalog).

Then:

1. Read the whole file or change before writing anything.
2. List each finding as `line N - bug|risk|style - what is wrong - the fix`, bugs first.
3. Check loop bounds, equality (`==` against `===`), money computed with floating point or rounded too early, and
   input that is never validated.
4. End with one line: `Verdict: ship it`, `Verdict: fix first` or `Verdict: rewrite`.

Don't change the files: the user decides what to fix.
