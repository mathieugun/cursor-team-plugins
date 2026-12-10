# 57. Fix repository URLs, sample copy destinations, and release retries

Fix all three findings in `08-sample-and-follow-ups.md`. Include IPv6 normalization from `03-bugs.md` #1 in
the repository URL fix. The findings were verified at `59aa100`.

## 1. Accept valid Git URLs and normalize bracketed IPv6 hosts

Add repository and the project repository add path reject valid SCP-style SSH URLs such as
`git.example.com:/srv/team.git`. On Windows they accept `\repos\team.git`, which depends on the current drive.
`normalizeUrl` also splits bracketed IPv6 hosts at a colon inside the address and gives equivalent URLs different
repository keys. Keep validation consistent with Create team repository where the rules are shared.

- Accept a remote absolute path in SCP-style SSH URLs with or without a username, including bracketed IPv6 hosts.
- Keep refusing `~/…` and relative local paths. On Windows, require a fully qualified local path with a drive or UNC
  share. Keep accepting supported absolute local paths and Git URL forms.
- Treat the bracketed IPv6 address as the host. Under the existing normalization rules, `ssh://[::1]:22/r.git`,
  `ssh://[::1]/r.git`, and `[::1]:/r.git` should resolve to the same repository key. Distinct hosts and repository
  paths should keep distinct keys.
- Keep finding managed clones created with the old IPv6 keys. Following an equivalent URL must reuse the existing
  clone and preserve any local changes. Preserve existing non-IPv6 clone-key compatibility and credential redaction.

## 2. Keep sample copies inside their storage directories

Both sample commands use `lib/sample.js` to restore missing files. The check on the destination filename leaves
parent directories unchecked, so a link or junction in the destination can redirect a write.

- Check the destination root and directory components below the extension's storage before creating directories or
  copying files. Refuse linked destination directories, including Windows junctions, and report the failure through
  the existing command error path. A refused destination must not be added as a catalog or opened as the project.
- Preserve existing and edited files, including file links. Continue to restore missing files in ordinary sample
  directories.

## 3. Let a release retry reuse main and the existing VSIX

A rerun of an older tag stops at the branch update if `main` has moved past that tag. If it gets to the GitHub
release step, `--clobber` deletes the working VSIX before trying to upload its replacement.

- Skip the branch update when the tagged commit is already reachable from `origin/main`, including when `main` has
  advanced. Fast-forward `main` when it is behind the tag. A divergent history must still stop publishing.
- Reuse an existing GitHub release and its valid VSIX asset. Create the release or upload the VSIX when missing.
  An upload failure must leave an existing valid download in place. Continue to the Open VSX step once the GitHub
  asset is available, preserving the existing token handling.

## Acceptance

- Regression coverage exercises the shared URL validation, equivalent and distinct IPv6 repository keys, and reuse
  of a clone stored under an old IPv6 key. Keep the existing URL and credential coverage passing.
- Sample copy tests cover linked destination roots and nested directories using temporary fixtures, with a junction
  case on Windows. Verify that the linked directories receive no files and that ordinary retries preserve edits and
  restore missing files.
- Verify release decisions with local Git history and stubbed release commands. Cover a first release, a rerun with
  `main` ahead and the asset present, an existing release with a missing asset, and divergent history. No tag push
  or hosted publish is needed to verify the fix.

## Design decisions (2026-12-10)

- Reuse old IPv6 clone keys for the global repository and for an existing clone of the same project branch. Leave
  the working tree and the existing sync safeguards in place.
- Give POSIX single-letter SCP hosts the same identity as their SSH URL forms. Reuse earlier global and pinned
  clone keys by origin. Windows drive paths retain their existing identity.
- If a same-named GitHub asset fails verification, stop with the asset still in place. Upload only when the
  filename is missing. Pin the Node version used to build the release archive for reproducible retries.
- Keep version `1.0.14` on the request branch. The version is bumped in the release commit.

## Verification (2026-12-10)

- The Node suite passed after the review fixes on Windows (844 passed, 3 skipped) and Linux (828 passed, 19 skipped).
- All 23 isolated Cursor scenarios and all 36 Python tests passed. Release tests used local Git and stubbed GitHub
  commands. Extension syntax, Biome lint, and whitespace checks passed.
