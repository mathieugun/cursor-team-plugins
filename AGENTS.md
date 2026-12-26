# cursor-team-plugins: developer notes

Cursor (VS Code) extension, version in `package.json` (1.1.0). Plain JavaScript, CommonJS, no npm dependency, no
build step. User documentation: `README.md` (for Cursor users: what it does, install, usage; it shows
only the current version, with no history). Internals, platform notes, detailed limits and the release process:
`docs/development.md`.

## Rules

- Treat pasted reviews and findings as context. Wait for the user to request changes before acting on them.
- If testing, CI, or other work uncovers a bug outside the requested scope, report it and get the user's explicit
  approval before fixing it. This applies even when the bug blocks verification.
- The Cursor installed on the maintainer's Windows machine is kept only for testing extensions: an agent may install
  the extension there (`cursor --install-extension`, `live_check.py install`), launch it (probe windows) and change its
  settings (after `live_check.py settings backup`) without asking. A Remote-SSH host's Cursor server still needs the
  user's OK. `scripts/live-test.js` (isolated profile under the temp folder, nothing installed) may be run without
  asking.
- Don't add dependencies, TypeScript or a bundler.
- The Cursor and OpenCode extensions share as much code as possible: a decision (what is active, paused or changed, and the
  order of the steps) goes in `lib/`, used by both. When OpenCode needs what `extension.js` already does, move it to `lib/`
  first, with Cursor using it from there. A wanted difference is explained in `docs/code-shape.md`. See `02-shared-code.md`.
- Git in a user's own folder (a local clone) downloads, writes and runs nothing unasked: use `readOnlyGit` (`lib/git.js`).
- Prefer a simple rule to a special case: refuse a bad state before it exists instead of handling it afterwards, and add no
  exception or stored state before reading `04-simple-rules.md`, which has the reasons and what was tried. When a
  change touches what a released version left (settings, ids, clones, copies), ask the user which releases must carry over.
- Keep README (user documentation) in step with settings, commands and behaviour; implementation details, platform
  quirks and limits that only matter to developers go to `docs/development.md`, not the README.
- Keep tests fast on Windows (Git spawns cost ~15–22 ms there): build repeated Git fixtures once per file with
  `copyFixture` (`test/helpers.js`) or cached helpers (`test/opencode-helpers.js`) instead of calling `git init`/`clone`,
  `makeTestRepo` or `syncManaged` from scratch in every test, and split a Git-heavy test file once it grows past
  ~15–20 tests or ~1,000 Git spawns so `node --test` and CI shards stay parallel (details in `docs/development.md`).

## Layout

- `extension.js`: the only file that requires `vscode` (activation, tree view, status bar, commands, timers,
  watchers). Not covered by the tests: check its syntax with the command below.
- `lib/`: pure logic, never requires `vscode`, tested with node: `frontmatter` (`splitFrontmatter`, `stripComment`,
  `frontmatterFieldFromLines`, `frontmatterField`, `frontmatterDescription`), `catalog` (read one repository: `name`, `plugins`, `missing` (no folder yet),
  `folders` (the plugin folders it names), `renamed` (the `renamed` record of `marketplace.json`), `presets` (its valid `teamPresets`, see `presets` below), `catalogFolders`, `listPluginNames`, `readPlugin` (single plugin reader with `includeDeclared` and
  `budget`), `mcpServerNames`, `filterMcpJson`, `inside`;
  `problems` on the catalog, its plugins and its items (see `checks`); declared `skills`/`rules` are read as Cursor does;
  its plugins carry `customPaths`, the kinds `plugin.json` declares, and `declaredPaths` for declared `skills`/`rules`;
  default `commands`/`agents` use full paths and their children carry `instructionChars` for the item tooltip),
  `checks` (`splitFrontmatter`, `lintFrontmatter`, `parseItemFrontmatter`, `itemMeta`, `checkItemText`, `conflictMarkerLine`,
  `parseJsonc`, `checkJsonText`, `skillKey`, `pushProblems`, `problemsKey`: problems Cursor would drop or misread, shown in the view, as
  diagnostics and before a push), `repos` (the list of repositories: `isLocalPath`, `repoUrlError`, `normalizeUrl`, `listRepos`
  (takes the `drafts` folder), `assignNames`, `mergeCatalogs`, `normalizeIds`, `followRenames`, `rememberNames`,
  `originUrl`, `missingRepos`, `unlocatedRepos`, `projectRepoEntry`,
  `withProjectRepo`, `withoutProjectRepo`, `withProjectBranch`, `projectBranchOf`, `followsDefault`, `withBranch`, `isAbsolutePath`), `hooks` (plugin hook configuration discovery, `normalizeDeclaredPath`,
  `matchesDeclaredComponent`, `manifestFromEntries`, `manifestOptions`, event validation and manifest filtering), `selection` (selection model, on the merged catalog, including `preserveBranchAliases`), `treeModel` (`isActive`, `isEmptyDrafts`, `buildTree`,
  `buildRepositoryTree`, `buildChangesNode`, `buildConflictsNode`, `repoStatus`, `buildRepoNode`, `buildMissingNodes`, `itemDecoration`, `rowsToShow`, `rowsNotShown`), `configured` (`readExistingClones`, `rememberRepoNames`, `nameAndMerge`, `selectionOf`: the
  steps from the settings to the merged catalog and selection, used by both extensions), `materialize`
  (`holderName`, `copyRootOf`, `syncCopy`, `markCopySynced`, `resolveConflict`, `conflictVersions`, `readCopyConflicts`, `unsentEdits`, `gcFiltered`, `isTempBuildName`, `hashCache`, `createCopyRetry`, `flushCopyEntries`, `flushBlockMessage`: the plugin copies, kept
  in sync both ways), `copyState` (`createCopyState` (`adoptAll`), `selectionKey`, `keepsCopy`, `catalogKey`: copy selection revisions and checks across windows),
  `reconcile` (`UNRESOLVED`, `decideFile`, `pendingProjectionEdit`: copy decisions over
  hashes), `fsUtil` (`removeTree`, `caseInsensitive`, `foldName`, `renameOver`, `writeFileAtomic`, `isTempCloneName`), `lock` (`acquireLock`, `releaseLock`,
  `withLock`, `withLockSync`, `withLockRetry`: generic interprocess locks), `git` (`makeGit`, `cleanProgress`, `cleanGitEnv`, `catFiles`), `refresh` (`syncAndApply` batches completed
  syncs), `checkout` (`verifyCheckout`, `readCommit`, `captureCheckout`, `validateCheckout` for managed checkouts, `headOf`),
  `sync` (managed clone: `syncManaged`, `prepareDiscard`, `localChanges`, `checkConflicts`, `rebasedTree`, `cleanTip`, `gitVersionOf`, `ensureGitVersion`, `parseStatusZ`,
  `discardLocalChanges`, `changedPaths`, `withCheckoutLock`, `removeStaleIndexLock`, `removeLeftovers`, `recentlySynced`,
  `revFileArgs`, `checkRemote`, `listRemoteBranches`, `blockingChanges`, `rememberUpstream`, `oldBranchRef`, `writeState`, `syncedAtOf`), `updates` (`parseLsTree`, `parseLog`, `parseIdent`, `withRoot`, `itemPath`, `pluginPath`,
  `updateItems`, `serverEntry`, `fingerprints`, `lastChanges`, `baselineRecord`,
  `computeMarks`, `markSeen`, `mergeSeen`, `updateSeen`, `noticeEntries`, `readGitData`, `readSummary`,
  `changedFiles`, `seeFiles`, `isAbsent` and more: the update summary), `contribute` (`commitAndPush`, `branchNameError`, `createBranch`, `resetPushedCheckout`, `mergeDefault`, `defaultBranchName`, `commitAll`, `IDENTITY_MESSAGE`), `pullRequest` (`parseRemote`,
  `pullRequestPage`: the hosting service's new pull request page of a pushed branch), `cursorApi`,
  `registrar`, `remoteErrors` (`classify`, `remoteHost`, `describeRemote`, `remoteResult`, `projectBranchResult`, `withoutCredentials`, `redactUrls`,
  `redactingUi`: classified git failures with a message and the actions to offer, and the credentials of URLs removed
  from settings, the log, messages and notifications), `strictRead` (`noteReadError`,
  `readStrictly`: a failed read is an error for a publication, not a missing file), `gitUrl` (`TRANSPORT`, `parseScp`,
  `parseGitUrl`: the parts of a Git URL, no dependency; which URLs are accepted stays each caller's rule), `names` (`nameError`, `serverNameError`, `NAME_RULE`,
  `SERVER_RULE`: the name rules, no dependency), `authoring` (scaffolds and drafts: `nameError`, `serverNameError` (from `names`), `itemNameError`, `yamlScalar`,
  `itemFile`, `createItem`, `splitCommandLine`, `mcpEntry`, `addMcpServer`, `topLevelNameError`, `pluginLocation`,
  `destinationError`, `pluginDirError`, `createPlugin`, `movePlugin`, `renameIds`, `declaredPathsError`, `clashError`, `publishFile`, `publishError`, `repoRelative`), `jsonc` (`tokens`, `addMember`,
  `setMember`, `renameKey`, `removeMember`: edits of JSONC files that keep comments and layout), `share` (`shareKind`, `shareableItem`, `projectItems`,
  `suggestName`, `shareNameError`, `shareItem`, `renameSkillName`: copying a project item into a plugin), `originals` (`contentKey`, `skillFiles`, `skillLinks`,
  `snapshotOriginal`, `expectedDestinationKey`, `canRemoveSharedOriginal`, `removeOriginals`: content keys and original
  removal shared by Share and Create team repository), `projectSettings` (`stringList`, `projectScopes`,
  `projectValues`, `readProjectScope`: the scopes of the project's settings), `outside`
  (`scan`, `match`, `shareItem`, `canRemoveOriginal`: loose project and personal inventory, other plugins from
  `~/.cursor/plugins/{local,cache}` and `~/.claude/plugins/`, team marks and Share),
  `rename`
  (`renamePlugin`, `renameItem`, `recordRename`: renaming a plugin or an item and recording it in `marketplace.json`),
  `openCode` (`parseAgent`, `parseServer`, `convertAgent`, `convertServer`, `agentKey`, `readVersions`, `STATES`: a plugin's OpenCode
  versions in `<plugin>/opencode/`, read by both hosts), `openCodeConvert` (`planConversion`, `applyConversion`, `markUpToDate`,
  `resultText`: Convert to OpenCode),
  `presets` (`parsePresets`, `presetChanges`, `rowDetail`, `confirmText`, `presetOfSelection`, `renamePresetIds`,
  `editableMarketplace`, `savePreset`, `removePreset`: the repository's presets, `teamPresets` in `marketplace.json`),
  `codeVersions` (`keyOfDisk`, `codeOf`, `refusedLink` (no commit with a link is installed or pushed), `keyAt`, `readCode`, `isScript`: the code a commit holds, keys from content only), `pausing` (`ALL_KINDS`, `recordFile`,
  `updateRecord`, `baselineRecord`, `pausedItems`, `applyPauses` (`raw`, `held`), `componentsToAccept`, `trustOwn`, `pausedBeyondOwn`, `commitOf`, `selfOf`, `codeAt`, `writeBaseline`, `changeRecord`, `loadPauses`, `acceptKeys`, `acceptPaused`, `acceptTurnedOn`, `pauseStateMatches`, the message texts: what an
  update changed that runs code stays paused until accepted; optional `kinds` filter defaults to `ALL_KINDS`), `teamLinks` (`SKIPPED`, `gitBlobOid`, `linkError`, `linkOnPath`, `linkOnDisk`, `linksInTree`, `inFolders`, `repoLink`:
  symbolic links in team plugins, an error in both hosts), `gitCheck` (`checkGit`, `gitCheckMessage`: the Check git command's check and message), `context` (`itemContext`,
  `splitGlobs`, `formatTokens`, `costOf`, `costLines`, `selectionCost`, `statusLines`, `viewDescription`, `itemLine`: the
  context cost estimate), `newRepo` (`scan`, `previewMarkdown`, `redactServer`, `stillSame`, `buildRepository`,
  `checkEmptyRemote`, `initAndCommit`, `pushNew`, `remoteBranchState`, `repositoryEntry`, `originalsOf`, `removeServers`,
  `urlError`: creating a team repository from existing items), `invite` (`isNetworkGitUrl`, `buildInviteLink`,
  `parseInviteUri`, `inviteTarget`, `findConfiguredRepo`, `alreadyConfiguredMessage`: `cursor://` invite links), `polling` (`normalizeIntervalMinutes`, `pollDelayMs`, `createPollingController`: bounded polling and offline retry timers), `treeWatcher` (`createTreeWatcher`: restarts a
  tree's watcher on Linux when a folder appears), `openView` (`createViewOpener`: opens the view, also when Cursor left
  it blank), `revealRow` (`createRowRevealer`: selects a row also while the view refreshes), `sample` (`samplePaths`, `copyMissing`,
  `readmeToShow`: copies the bundled sample catalog and project, checking destination directories).
- `resources/`: the icon, the walkthrough pages and `resources/sample/` (`catalog/`, `project/`: the bundled sample,
  packaged recursively).
- `scripts/`: `test.js` (test runner: requires git, test-owned global git config and `XDG_CONFIG_HOME`, no inherited
  `GIT_*` variable, takes test file names or paths and Node's `--flag=value` flags; first removes `team-plugins-*` temp folders over an hour old), `zip.js` + `package.js` (VSIX writer), `make-test-repo.js` (bare test team
  repository for live tests, from `test/fixtures/team-repo`; `--name` gives a copy another repository name, `--presets` gives it sample `teamPresets`),
  `make-demo.js` (seeds a sample `acme` repo and `acme-web` workspace for README screenshots/GIFs; `push-update` pushes a commit by Alice),
  `live-test.js` (isolated-Cursor scenario runner, each worker's Cursor runs scenarios one after another, parallel workers with `--jobs`, root `%TEMP%\tp-live`), `win_desktop_run.py` (stdlib Python, hidden Win32 desktop launcher for `live-test.js`, not packaged), `mac-background-app.js` (its macOS counterpart: `findMacCursor`, `appOf`, `backgroundCopy`, a copy of Cursor that can't take the focus), `opencode-live-test.js` (the OpenCode plugin in the real OpenCode Desktop, two projects open, then its command-line program with a fake model; macOS, sandboxed copy with no window),
  `live_check.py`
  (hand live tests in the user's Cursor: logs since an install or reload, installed files against the working tree,
  install, settings backup and restore; local or over SSH; `test`: the suite here and on a Linux host at once, before
  a merge; stdlib Python, not packaged), `live_check_test.py` (stdlib `unittest` of `live_check.py`'s archive check,
  `working_tree_archive` and a stalled test run (fake local and ssh commands), run by CI on Ubuntu and Windows: `python scripts/live_check_test.py`), `check_vsix.py` (stdlib Python, independent check of a
  VSIX: CRCs, XML, manifest assets, content types; not packaged) and `check_vsix_test.py` (its `unittest`, run by CI on
  Ubuntu and Windows), `release.py` (checks the tag is on `main` and prepares its GitHub release; not packaged),
  `release_test.py` (Git fixtures and GitHub stubs, run by CI on Ubuntu and Windows; not packaged), and `make_icon.py`
  (regenerates `resources/icon.png`: three stacked package boxes on a blue rounded square, drawn from no source image:
  `uv run --with pillow python scripts/make_icon.py`; not packaged). Nothing under `lib/` or `scripts/` may require `vscode`.
- `test/`: one test file per module (`*.test.js`, `node:test`; `contribute` is split in five, `sync` in three,
  `opencode-manager` in three and `opencode-local` in two, with `contribute-helpers.js`, `contribute-links-helpers.js`,
  `sync-helpers.js` and `opencode-helpers.js`), `helpers.js` for fixtures (`copyFixture`: a git
  fixture built once per file and copied for each test), `test-runner.test.js` (tests of `scripts/test.js`). Tests use only local bare
  git repositories, no network. `fixtures/team-repo/` is the test team repository (plugins `review`: skills
  `code-review`, `security-check`, rule `style.mdc`, command `review-pr`, agent `reviewer` and `mcp.json` with servers
  `lint` and `tickets`; `docs`: skill `write-readme`, with a folded description);
  `make-test-repo.test.js` checks its catalog, so change the two together. `fixtures/git-urls.json` holds the
  outputs of the URL functions before `lib/gitUrl.js`, for `gitUrl.test.js`: never regenerate it to make a test pass (a
  changed `normalizeUrl` clones every such repository again). `remote.test.js` with `remote-helpers.js`
  and `fake-ssh.js` runs the remote cases against a fake ssh and a `git http-backend` server, with git isolated from the
  user's config. `live/` (`runner.js`, the scenarios `*.live.js`) needs Cursor's extension host and is not run by
  `scripts/test.js`. `live-test.test.js` runs the launcher against a fake Cursor (`fixtures/live-fake/`).
  `pausing.live.js`, `pausing-ask.live.js` and `pausing-commands.live.js` check pausing, the question before an automatic
  update that would pause, and the commands that don't ask.
  `local-copies.live.js` checks partly ticked plugins of a local clone and of a draft.
  `links.live.js` checks a symbolic link in a plugin, pushed (never installed) or made on disk, and its repair.
  `outside.live.js` checks the lazy view, opening, refresh, team marks and Share. `presets.live.js` checks presets
  (apply, save, remove, the invite link's preset and the picker after adding a repository); `open-git-server.js` serves
  a repository over http for it and for `invite-link.live.js`. `sample.live.js` checks the sample catalog and project
  (linked-directory refusal, copies into storage, local repository, `ui.openFolder`). `copy-edits.live.js` holds an
  edit in a plugin copy (watcher debounce stretched) through branch switches, a conflict, a commit on the same branch
  and a plugin leaving the catalog.
  `manual-remote-checks.md` is the short hand checklist for what these can't cover (the real ssh and
  credential manager, a protected branch on a real server).
- `biome.json`: read-only JavaScript correctness checks for `extension.js`, `lib/`, `opencode/`, `scripts/` and `test/`.
- `opencode/`: standalone OpenCode plugin (`@mathieugun/opencode-team-plugins`, plain CommonJS, zero dependencies, shares
  `../lib/` directly): `package.json`, `index.js`, `paths.js`, `config.js`, `convert.js`, `collisions.js`, `agents.js` (permission rules),
  `effective.js` (what is active, for the publication and `getState`), `snapshots.js`, `resolved.js`, `localClones.js` (the user's local clones, read in place by each session, never given to
  git), `manager.js` (`kinds: ['script']`), `marks.js` (update marks), `rpc.js`, `README.md`, and self-contained Desktop GUI
  `gui/` (`plugin.toml`, `app.js`, `init.js`, `tree.js`: the rows of the settings page and the side panel).
- `scripts/package-opencode.js`: zero-dependency POSIX tar + gzip builder/verifier for
  `dist/opencode-team-plugins-<version>.tgz` (`package/opencode/` and `package/lib/` side by side).
- `.github/workflows/release-opencode.yml`: called by `checks.yml` for `Release: opencode-v<version>` commits on `main`;
  verifies the tarball, publishes via `scripts/release.py` (`RELEASE_ASSET`), and runs `npm publish` when `NPM_TOKEN` is set.
- `.githooks/pre-commit`: Python, the same Biome lint as CI before each commit (LF line endings: `.gitattributes`).
- `.claude/settings.json` and `.claude/hooks/lint.py`: Claude Code `Stop` and `SubagentStop` hooks that run the
  pre-commit hook, so an agent fixes the lint before it finishes (not `PostToolUse`: half-written code would be flagged).
- `.github/workflows/checks.yml`: on branch pushes, runs tests on Ubuntu and Windows (2-way sharded, `TEMP` on
  `$RUNNER_TEMP`, native `ucrt64\bin` git), lint on Ubuntu and the Python checks in parallel on both. For a
  `Release: v<version>` commit pushed to `main`, it calls the release job after checks pass.
- `.github/workflows/release.yml`: checks the release commit subject against `package.json`, builds the VSIX,
  checks it with `check_vsix.py`, and uses `release.py` to verify the checked commit is on `origin/main` and matches the remote tag before publishing
  the GitHub release asset. It publishes to Open VSX when `OVSX_PAT` is set.
- `.requests/`: requests being worked on (`NN-<name>.md`) with their plans (`NN-<name>.plan.md`), finished ones in
  `done/`, ideas not picked yet in `ideas.md` (the `/implement` skill's layout; not packaged).
- `.reviews/`: code and architecture reviews with findings still open (`NN-<name>.md`, numbered apart from requests),
  moved to `done/` once every finding is fixed, kept as an idea or declined (not packaged).
- `.design/`: active design discussions and decisions (`NN-<name>.md`, numbered independently), moved to `done/`
  when implemented, superseded or declined (not packaged).
- Requests, plans, reviews and designs name each other by file name only (no folder, no link) and code by its path from the
  repository root, as plain text, so a move to `done/` breaks nothing. Older documents are not updated.

## Commands

The pre-commit hook (`.githooks/pre-commit`, enabled once per clone with `git config core.hooksPath .githooks`) and
CI run `biome lint --error-on-warnings extension.js lib opencode scripts test` with standalone Biome 2.6.9 on `PATH` (see
`docs/development.md`): a warning fails it.

Node 24 is on `PATH` (24.22.1, the version inside Cursor 3.31's runtime; CI uses 24). From the repository root:

```
node --check extension.js
node scripts/test.js [name | path ...] [--node-test-flag=value ...]
node scripts/package.js
node scripts/package-opencode.js [--verify <tgz>]
node scripts/make-test-repo.js <target.git> [--name <marketplace name>] [--presets]
node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>] [--visible]
node scripts/opencode-live-test.js [--keep]
python scripts/live_check_test.py
python scripts/check_vsix_test.py
python scripts/release_test.py
```

The VSIX is written to `dist/cursor-team-plugins-<version>.vsix`. The runner passes explicit test files to
`--test`: with Cursor's runtime (a Cursor server's node) a directory argument fails.

Branches: work on a branch (`request/<NN>-<name>` for a numbered request, `fix/<name>` for anything else), never
directly on `main`. Everything a change needs is written on its branch and lands in its commit: the request, its plan,
the `ideas.md` entry it takes, and the lines of the docs, `AGENTS.md` and `.claude/implement.md` it changes. A branch
holds one commit when it is merged: fold follow-up fixes and doc edits into it (`git commit --amend`, or
`git reset --soft <base>` and commit again) while the branch is unpushed. Exception: a change with no code that
belongs to no feature (a review, a batch of new requests, an idea, a project rule) is one commit directly on `main`.
Never rewrite a pushed commit.
When it is ready, squash it into `main` locally (`git merge --squash <branch>`, then `git commit -C <branch>` to keep its
message): one maintainer, so no pull request. `main` gets exactly one commit per branch and no merge commit; branches built on
one another are squashed in order, each after the one before.
Before the merge, the suite passes on Windows and on Linux: `python scripts/live_check.py test --host <ssh host>` runs
it on this machine and on a Linux host at once, on the working tree, and fails if either run fails; the lint runs in
the pre-commit hook. The branch is not pushed: CI on `main` only confirms. When CI fails where both runs passed, find
out why the environments differ before changing anything on `main`.
Get the user's explicit approval before any push, including a release push. Delete the branch after the push succeeds
(`git branch -D`: Git doesn't see a squashed branch as merged, so check first that its changes are in `main`).

Release from `main` after the merge. Bump `version`, commit with subject `Release: v<version>`, create
`git tag v<version>`, and push both refs with `git push --atomic origin refs/heads/main refs/tags/v<version>`.
The maintainer's Git credentials push workflow changes. The `main` push starts one run for checks and publishing.

On a Linux machine with a Cursor server (a Remote-SSH host), the suite runs with the server's node:
`~/.cursor-server/bin/linux-x64/<commit>/node scripts/test.js` (`live_check.py test` sends the working tree with LF
line endings, as CI checks it out, and uses the newest server's node, else `node` on `PATH`).

## Why the code is shaped this way (Cursor 3.31)

The reasons behind the code (Cursor, git and platform behaviour found by probes and live tests) are in
`docs/code-shape.md`. Read it before changing `extension.js`, `lib/` or `scripts/`: much of what looks odd there is
deliberate. New findings go there, not here. Keep this file under 24,000 bytes: Antigravity cuts off the rest.
