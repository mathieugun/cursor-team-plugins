# 107. Implementation plan

Follow 107-opencode-without-cursor-counterpart.md and 05-team-repository-layout.md.
The upgrade decision includes v1.1.0 and earlier Cursor releases, including the formats retired in
04-simple-rules.md. Existing Cursor repositories keep their layout regardless of age.

1. Resolve the marketplace once per catalog read. Validate sources on disk and in incoming Git trees,
   then resolve presets over all items before projecting each editor's view. Pass the layout into snapshot reads.
2. Keep source paths for Git and review. Translate at the boundary of Cursor's editable copies, including
   pending edits, conflict resolution and filtered files. Check the actual registration in isolated Cursor.
3. Discover OpenCode content by output path. Use converted.json alone for ownership. Exercise the
   existing acceptance, pause, diff and restart paths with native files and per-server changes.
4. Write the destination layout in Cursor's authoring commands, including draft moves, presets and renames.
   Require explicit replacement of native content. Never infer deletion from a failed read.
5. Exercise the old settings, clone names, review records and copies. Document the two layouts. Run
   the Node suite, syntax, lint, packaging and relevant isolated live scenarios before local review.

## Results (2026-12-31, macOS)

- Implemented on `request/107-team-repository-layout`. Reviewed by agy (Gemini) in two rounds: two
  major and five minor findings, all fixed, then approved. The suite passes on macOS and Linux
  (`live_check.py test`). CI on `main` is the first Windows check.
- The Node suite, syntax, Biome, both packages and the Python checks pass. So do all 43 Cursor scenarios and all 7 OpenCode ones.
- OpenCode's panel lists the items of a plugin by id. Agents and servers now come after the commands, as their ids start with `opencode/`.
- Known and left: the clone folders that 0.9.3 named otherwise are cloned again, and nothing moves a repository to the neutral layout.
