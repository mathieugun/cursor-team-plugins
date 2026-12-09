---
name: commit-message
description: Write a commit message for the staged changes in the team's style. Use when the user asks for a commit message.
---
# Commit message (sample team skill)

1. Read the staged diff (`git diff --cached`).
2. Subject: imperative mood, at most 60 characters, no final period ("Fix the cart total for empty carts").
3. A blank line, then the body: why the change was needed, in short lines of plain sentences.
4. Name the issue or request it closes on the last line, when the user mentioned one.
