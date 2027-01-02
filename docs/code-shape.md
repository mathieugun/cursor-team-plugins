# Why the code is shaped this way (Cursor 3.31)

- `vscode.cursor.plugins` has only `addPlugin` and `removePlugin`, both taking `{ path }` (a plain string makes
  `removePlugin` throw); `registerPath` of Cursor's docs does not exist. One call registers one plugin root, named
  after its **folder** (not `plugin.json`'s `name`): filtered copies keep the plugin's folder name
  (`filtered/<name>-<hash>/<folder>`). Every plugin of a managed repository needs a copy, even a text-only plugin, since
  Git can add its first script or hook during a pull. Registering the clone would expose files as Git writes them.
  The copy's hash uses the plugin name, canonical source, registered folder and project window slot. A project pin
  already has its own clone. Two projects with different presets and no customizations must have different copies,
  while a change of preset or customizations keeps the same editing path. `syncCopy` rejects a different source or
  a holder with another child instead of the expected plugin. `gcFiltered` matches temporary builds with
  `\.tmp-\d+-[0-9a-f]{8}$`. It renames a holder to such a name before deleting it, and keeps one that holds any
  saved edit: a deletion that stops half-way
  (a locked file) would leave a holder whose missing files the next sync reads as deleted by the user and carries to
  the clone, while a renamed leftover is only an unfinished build, removed later.
- There is one set of rules for copies (request 80). A partly ticked plugin of a local clone or of the drafts used a
  second one, with a folder for each selection: an edit not sent yet stayed in the former copy without a word, and was
  sent by itself when the same items were ticked again. The only difference left is `skipUnreadable`: a local clone and
  the drafts hold more than what the team gets, so a folder of the source that can't be opened is left out. A folder of
  the copy that can't be opened always fails, or it would be saved as a deletion, and `syncCopies` tries again soon. A plugin that doesn't run from a copy,
  off or read in place (fully ticked, local clone or drafts), has an inactive entry in `doApply`: if it ran from the copy
  at the last apply, the copy is synced once with what is now included, which sends a waiting edit, and its conflicts
  stay listed. A copy synced with every item ticked takes what changed in the source meanwhile at the next sync,
  deletions included, so reading in place needs no state of its own. What only Git knows (pauses, the commit) is asked
  of managed repositories alone (`planMatches`). A sync writes its record before it adds or removes what the ticks
  changed: when only the files went in and the record was locked, every window took the copy as still without the hooks
  just ticked, and kept it running after they were unticked. Four rare cases can lose a waiting change (`docs/development.md`,
  limits). They were kept on purpose: telling a re-created draft apart takes the identity of its folder, which some Linux
  file systems reuse at once; failing the sync for a locked folder would turn the plugin off; and a conflict on the executable bit
  alone would have two versions with the same text. A sync that stops halfway doesn't save what it had done either, so a
  source that goes back meanwhile can get the copy's version (same limits): it takes two quick branch switches, Git
  restores the files, and saving the progress at every failure would add a second way to write the record.
- Cursor watches registered folders and reloads plugins after additions and removals. A copy sync can
  therefore change the selection without registering again.
- Registrations are per window and not persisted: register at every activation, which also makes the per-project
  selection per window.
- A `SKILL.md` is a skill only below a `.cursor/plugins` path: the managed clone and the filtered copies live under
  the extension's global storage in `.cursor/plugins`.
- Cursor reads a plugin's MCP servers from `.mcp.json` then `mcp.json` (first file wins per name; `plugin.json`'s
  `mcpServers` overrides) and drops a server as soon as it leaves the registered folder's file (probe, Cursor 3.31): a
  copy holds a generated MCP file without the servers left out; it only goes repository -> copy (`syncCopy`'s
  projection); declared `skills`/`rules` are read the way Cursor's loader reads them (string vs array differ),
  through `hooks.manifestOptions` (the manifest Cursor picks); declared `commands`, `agents`, `mcpServers` are not
  selectable.
- Copies pick the most specific owner of a path (a declared rule can live in a skill folder, a skill in
  another's). A file shared by a declared rule and an MCP file stays in the copy when either is ticked (filtering out
  unchecked MCP servers when only the rule is ticked; keeping the file intact when an MCP server is ticked, without
  rewriting `plugin.json`).
- Default `commands/` and `agents/` discovery retains every logical path for selection.
- The update summary reads each plugin's committed manifest, MCP files and `marketplace.json` at `HEAD` in one batched
  `git cat-file --batch` call in `readGitData` (keyed by catalog plugin folders, not arbitrary nested `plugin.json`
  files) to confirm committed discovery for declared `skills`/`rules`, detect manifest-only or parent-shadowed removals,
  and attribute those removals via `removalPaths` to the manifest or parent `SKILL.md` commit.
- Other `vscode.cursor.*` functions throw for a non-built-in extension: use nothing but `plugins`.
- The exit code of `git rebase --autostash` can't be trusted (a stash that conflicts when re-applied exits 0, with
  conflict markers left in the files): `sync.checkConflicts` runs first.
- The clone follows a branch it just pushed by renaming its local branch (`git branch -m`), not by a checkout or a
  reset: editors and agents write to the clone during the push, and a rename touches no file, staged change or
  untracked file. The upstream (`branch.<current>.merge refs/heads/<new>`) is set **before** the rename, which carries
  it along: set after, a failure would leave a branch named like the new one that still tracks the old one, which the
  sync never repairs (the names match) and where Commit and push would push to the old branch. A local branch already
  named like the new one is kept under `refs/team-plugins/old/` and deleted first: `branch -M` over it would merge its
  config into the renamed branch's (two `merge` values). The push source is the commit's hash, never `HEAD` (git 2.47
  probe, 2026-12-06, request 41: a pushed hash updates `refs/remotes/origin/<new>`; status unchanged by the rename). For
  project-pinned branches, `createBranch` runs with `follow: false` and builds the commit via a temporary
  `GIT_INDEX_FILE` + `commit-tree` (which skips `pre-commit`/`commit-msg` hooks) so the shared project-branch checkout
  is never renamed or retargeted; `resetPushedCheckout` resets it only after `.vscode/settings.json` is written and only
  when `HEAD` and the working tree still match what was pushed.
- Project cleanup uses the temporary index to compare the carried files again after checkout validation.
  A Windows fixture (request 63, 2026-12-12) lost a tracked edit and a new file to a hard reset and clean.
  Two-tree `read-tree -m -u` refused the edited file and left the new file alone, but restored a file
  deleted during validation. An explicit `diff-files --quiet` checks for late deletions before the update.
  The mixed reset then updates the real index and branch without writing working files.
- A fetch in another window can move the upstream while a confirmation is open. Capture the checkout and
  incoming commit before asking, then validate them under the repository lock. Pass the commit ID to Git
  so even a ref change after validation cannot substitute another incoming commit. The lock coordinates
  extension windows. External Git clients can still change files or refs independently.
- `git merge-tree --write-tree --name-only <incoming> <git stash create>` finds the real conflicts (committed or not)
  without touching the clone: exit 1 lists the files; `stash create` skips untracked files, which are compared with
  `diff --name-only HEAD...<incoming>`.
- `git.js` trims stdout: calls that parse `status -z` or read `git show` content need `{ trim: false }` (the trim drops
  the first status column and the last newline).
- `syncCopy` decides by content, not mtimes (Cursor's runtime on Windows keeps the source's mtime on copy, and mtimes
  can't tell which side changed when both did): `.team-plugins-sync.json` v2 holds each file's sha1 at the last sync (`""` =
  unknown, after a lost or old-format record) and the files in conflict. A file changed on both sides is a conflict and
  neither side is touched until the user picks one (`resolveConflict`). The three-way decisions are the pure
  functions of `lib/reconcile.js` (`decideFile`, `pendingProjectionEdit`); the filesystem work stays in
  `syncCopy`.
- The editing README sits in the holder beside the registered plugin folder. That placement keeps it outside Cursor's
  registration and the two-way file scan. `syncCopy` builds its one-way file list from the MCP and hook projection
  branches, so it only suggests editing files that still have a source. It rewrites the note only when its text
  changes or the file is missing. A write failure reports the final holder path, including during initial staging.
  The v2 `source` and `note` fields point to the source folder and the note independently of the file hashes used for sync.
- `listFiles` reports folders it can't list (`unreadable`, any error, `rel ''` for the start folder). An incomplete
  listing read as 'deleted' would delete the other side, so `syncCopy` fails (in the source with `skipUnreadable`, it
  decides nothing below the folder) and `markCopySynced` keeps the record below it.
- On Windows `fs.renameSync` over a file another process has open fails with EPERM: `writeManifest` retries, and a lost
  manifest write is harmless (files already equal on both sides are settled by content).
- `syncLocked` switches the managed clone (URL or branch change) only after git confirmed it: a failed git command
  (missing binary, wrong `git.path`) has empty stdout, like a clean `status`. In the extension a URL change is another
  repository (the key hashes the URL), so only a branch change switches a clone.
- `localChanges` throws when `git status` fails (a failure must never read as "no changes"): the view shows a
  `changes.error` node and the commands report it.
- Windows git (`core.ignorecase`) ignores a case-only rename and NTFS resolves any spelling: `syncCopy` compares paths by
  `toLowerCase` when a side is case-insensitive and carries a spelling with a rename through an intermediate name (a
  direct `a` -> `A` rename is unreliable on Windows). Case sensitivity is per folder on Windows (`fsutil file
  setCaseSensitiveInfo`): `caseInsensitive` (`lib/fsUtil.js`) probes a name inside the folder (swapping the folder's own name tests its
  parent), and the record's `foldCase` keeps Discard and conflict resolution comparing as the sync did.
- Windows refuses to delete or rename the parent of a registered plugin folder (EPERM, in every window that
  registered it); the registered folder itself can be deleted, but while a window has it registered it is only "delete
  pending" (still listed by `readdir`, `lstat` fails with EPERM, gone at that window's reload): unregister it first
  (`Registrar.remove`, as **Move to a repository** does). So a URL or branch change switches the managed clone
  in place (`switchInPlace`: fetch the branch into `refs/team-plugins/switch`, `checkout -B`, then `set-url`, the
  upstream and the other branches; the URL changes last so a failed step is retried), never deletes it.
- An entry of `teamPlugins.repositories` without a branch is resolved at each sync with
  `git ls-remote --symref <url> HEAD` (`origin/HEAD` is only the default at clone time). With a branch set the same
  call also names it, so every sync records the default branch and notices a deleted branch before it fetches.
- The last upstream tip is kept under `refs/team-plugins/upstream` because a squash or rebase merge rewrites the pushed
  commits and the server deletes the branch: `fetch --prune` then drops `origin/<branch>` (it prunes only
  `refs/remotes/origin/*`, so the kept ref stays), and `--branches --not --remotes` would count the pushed commits as
  unpushed. With `--glob=refs/team-plugins/*` only commits made after the kept tip count (measured with git 2.47).
  A switch also keeps the tips of the local branches it deletes under `refs/team-plugins/old/<branch>`, with `%` and
  `/` written `%25` and `%2F` (`oldBranchRef` in `lib/sync.js`): git refuses a ref below another, so `old/wip` kept as is would
  make the later `old/wip/x` impossible and that switch would fail at every sync (git 2.47, `update-ref`).
- **Create new branch** and **Push to a new branch** (`createBranch`) push a commit hash to `refs/heads/<new>` with
  `--force-with-lease=refs/heads/<new>:` (an empty expected value): with local changes the commit that carries them,
  without the hash of `refs/remotes/origin/<current>`, never `HEAD` by name. The lease creates the branch only when it
  is absent: where it exists, even one the push would fast-forward, git rejects it with `(stale info)` and changes
  nothing (measured with git 2.47).
- **Merge default branch into this branch** (`mergeDefault`, request 43) builds the merge commit with
  `git merge-tree --write-tree` and `git commit-tree` and pushes it by hash before touching the clone, then
  fast-forwards the clone (`git merge --ff-only`): a refused or raced push (`[rejected] ... (fetch first)`) then leaves
  no merge commit and no conflict markers, so there is nothing to undo (`git reset --keep` would need a merge first).
  The push is leased on the `HEAD` the checks saw: without a lease, a branch deleted on the server after the fetch (a
  merged pull request) would be created again by the push (agy review of request 43). A fast-forward that fails after
  the push writes no `upToDate` state: the clone is behind, and that record would make timed syncs skip it.
  `commit-tree` does not read `commit.gpgSign`: the code passes `-S` when `git config --bool commit.gpgSign` is
  `true`. It merges rather than rebases because the branch's pushed commits are shared with the user's other machines:
  a rebase would need a forced push and leave the other clones diverged, while a merge fast-forwards them (git 2.47).
- A branch name is valid only when `git check-ref-format --branch <name>` exits 0 **and** prints the name:
  `@{-1}` exits 0 and prints the name of the previously checked-out branch.
- Every operation that changes a managed clone holds that repository's lock file (`locks/<key>.lock`): `withCheckoutLock`
  (sync, commit and push, push to a new branch, discard: `lock.withLock` of `lib/lock.js` plus the removal of a stale
  `index.lock`; the lock's mtime is refreshed every minute, so a 30-minute clone
  is never taken for a stale lock) and `lock.withLockSync` (copy syncs and conflict resolution, including
  local repositories where windows also edit the same source). Within a window they also go through the operation
  queue (`enqueue`). When another operation holds the repository lock, `doApply` defers the update of the copy
  and escalates the retry timer
  to run `doApply` once the lock clears (continuing on capped backoff past 60 s so long remote operations never leave a
  deferred copy waiting, while re-evaluating the current selection on each retry). Meanwhile a plugin the window has
  registered stays registered from its copy. A new window waits for a successful sync before registering
  an existing copy. A shared preset could have changed while this project was closed. After a failed
  sync, an existing registration goes when an item or the
  hooks had to go off, since that item could still be running from the old copy. The copies of a repository are
  flushed and synced under one hold of the lock, with the catalog checked once (`flushCopyEntries`,
  `syncCopies`): the check re-read the whole catalog for each plugin (175 ms each, about 3.5 s for 20 plugins of 10
  skills), and one hold makes the check true for every entry.
- `enqueue` returns the operation's promise. The queue logs and recovers from failures on a separate promise, and
  registered commands show the reason through `ui`. Move and Rename apply again if a write throws after unregistering
  a plugin.
- `Registrar` keeps a registration when Cursor rejects its removal, retries on the next apply and defers a replacement
  for the same name or resolved path until removal succeeds. It remembers the physical path at registration, so a
  failed removal can be retried even if the catalog's alias changes or disappears. A tracked copy stays
  protected from cleanup. Direct removal before Move or Rename rejects with Cursor's reason.
- `acquireLock` publishes complete owner records (`<pid> <iso> <token> <host>`) atomically via a temporary file and
  `fs.linkSync` (verified on Windows and Linux: fails with `EEXIST` without overwriting and never exposes an empty lock
  file). It never deletes a lock that vanished between `link` and `stat`, and treats empty, malformed, unreadable,
  foreign-host, and live-PID locks as busy regardless of age. A lock or recovery claim is reclaimed only when it is
  older than 10 minutes and its local owner PID is confirmed exited (`process.kill(pid, 0)` throws `ESRCH`). Stale-lock
  recovery uses immutable generation-chained claims (`<lock>.recover-<fingerprint>-<gen>`), advancing to `<gen + 1>`
  without unlinking an earlier claim only after that claim's owner has exited, and sweeps the chain only after the stale
  lock is replaced. `lock.withLock`/`lock.withLockSync` verify lock ownership tokens before refreshing or releasing.
- The README is the extension's details page, which opens only `http`, `https` and `mailto` links (`command` only for
  built-in extensions): a relative link to a file does nothing, so the README names files in plain text
  (`package.test.js` checks it).
- Symbolic links in a team plugin are an error of its repository (`lib/teamLinks.js`, 03-team-repository-symlinks.md). A
  junction reads as `isSymbolicLink()`, never `isDirectory()`.
  - A commit with a link is never installed (`refusedLink` in `lib/codeVersions.js`). The check is on the commit that arrives,
    not on the one the clone is at, so the repair passes it. For a day the clone moved to such a commit, and everything that
    reads it had to go on as before: an older catalog and older pauses, the ticks each copy was built with, a rule for
    each action. All of that was only there because the clone had moved.
  - When the clone has commits of its own, the check is on the files that the rebase gives (`rebasedTree`): the same rebase is done
    first in a temporary worktree, with the git hooks off: they would run for an update that is then refused or put off, and twice
    for one that is installed. The result can hold a link in a plugin although neither side breaks the rule. A merge
    (`git merge-tree`, used for a day) can't stand in for it: the rebase leaves out a commit whose change the team already made, also
    when the team undid it since, so a plugin that the merge drops from `marketplace.json` can still be there. **Asking** about pauses
    uses the same tree. Commit and push does this after its commit, as a commit hook can add a link.
  - A fetch still brings the refused commit into the clone's `@{u}`. Discard and `resetPushedCheckout` reset to `@{u}`, which would
    install it: `cleanTip` goes back to the merge base then, checked too (after a force-push back to the refused commit, that
    commit is the merge base). With nothing safe to go back to, or a check that fails, the clone stays as it is.
  - `codeOf` and `refusedLink` read commit trees directly from Git (`ls-tree -r -l -z` + `cat-file --batch`, request 81)
    through an in-memory `fs` adapter passed to `readCatalog` / `catalogFolders`, with no temporary checkout on disk.
    Except with a git filter (`usesFilter`: git-crypt, not git-lfs, whose files are never downloaded here): the files read then
    go through `checkout-index` into `workRoot`. An encrypted `mcp.json` read as git stores it has no server, and nothing paused it.
    `cat-file --batch --filters` doesn't do: its header gives the size before the filter.
    git takes the commit's own `.gitattributes` only with an empty work tree, and runs the filters there: `./bin/decrypt.sh` wasn't
    found, and its server was missing again. `filtersFromClone` puts a `cd` to the clone before each configured command, so the
    clone's script runs and never the incoming one. `git --attr-source` would do it too, but needs git 2.41 (2.38 is supported).
    The reader runs again with every file it asked for that wasn't loaded (`readTree`), until none is left, and a blob that git
    can't give is an error: a `marketplace.json` that can't be read must never pass for an absent one and fall back to
    top-level plugin folders. No list says which files a catalog reads: such a list missed the target of a link, and loading every text
    file at once failed on one over git's 16 MB output limit, in no plugin.
  - That tree finds names as the clone's disk does (`fsUtil.caseInsensitive`): on Windows and macOS `MCP.json` is loaded as
    `mcp.json`, so a tree that took them for two files left the server out of `codeOf`, and nothing paused it. Folders that
    differ only in case are merged. `keyOfDisk` isn't plain `toUpperCase`, which takes `ı` for `i` (and on NTFS `ß` for `ss`, `ς` for `σ`):
    two files that the disk keeps apart stopped every update. Two files that are one on the disk are an error, as they were for
    `checkout-index`: only one would be there.
    Scripts are found in the tree, not by the catalog, so `componentsOfPlugin` compares their paths by the same rule: a plugin whose
    folder `marketplace.json` spells in another case had no script, and a changed one ran unpaused. Older releases never recorded
    those scripts as accepted, so they are paused once after the upgrade (agreed with the user, 2026-12-25): accepting them silently
    could accept a changed one. `inFolders` compares by it too: a link in such a folder was only found on disk, after the clone had
    moved to its commit.
  - A new clone whose commit can't be read is not kept: only `rev-parse` failing without a message means an empty repository.
  - `readCatalog` returns `folders`, every plugin folder that `marketplace.json` names: a broken link is no plugin of the
    catalog, and a link to another plugin is dropped as a duplicate name.
  - On disk, only the user makes a link: `syncCopy` fails for that plugin, as for any other error. The
    catalog of a local clone is still read: without it the clone would lose its name, and the managed repository it replaces
    would come back.
  - The disk check of a local clone or the drafts that can't be done (a folder that is locked) acts on the plugins read in
    place like a link, but it has its own code (`ELINKCHECK`): it is tried again soon. A plugin read in place that runs stays on, a new one waits
    for a check that passes. A folder that can be neither listed nor entered is skipped instead (`local`):
    no host can load from it, and it kept the clone's plugins off in every new window. One that can be entered still fails the
    check, as a file in it is read by its name (`hooks/hooks.json`). So does any on Windows, which doesn't tell the two apart.
  - The questions that came up about the rule, with what was tried and declined, are in 03-team-repository-symlinks.md,
    "Questions already answered".
  - Folders are skipped by their name only, also in a local clone. Recognising a Python environment by its `pyvenv.cfg` was tried
    and removed: it let linked skills through in three ways. Git's ignore rules aren't used: an OpenCode session never runs git
    in a local clone, and both hosts must agree.
  - A `SKILL.md`, in any case (Windows and macOS open `skill.md` as `SKILL.md`; the rule is the same on Linux), directly in a folder with a skipped name (`skills/venv`) is refused like a link, although it may be an ordinary
    file: nothing there is checked, and OpenCode loaded a linked one from a local clone. `linkError` tells the two apart by the
    path alone, as nothing else is ever reported in such a folder. Deeper ones don't count, such as those of npm packages
    (`node_modules/<package>/SKILL.md`): the catalog lists one only for a path that `plugin.json` declares, and then drops a link
    that leaves the plugin. `shareItem` checks the copy it made, also for a new repository: what is pushed first there
    doesn't go through `linkRefusal`. A plugin can't be renamed to such a name either: with a `SKILL.md` at its root it would
    be refused.
  - Links *in* `node_modules`, `.venv` and the like are fine, not one with such a name: `scripts/venv` can be a linked file.
  - With `core.symlinks=false`, git writes a link as a text file, and records an edit of that file as a link again: only the
    check of the commit sees it, and the message says to delete the file first. Not covered on purpose: such a file outside the
    plugins, whose folder an uncommitted edit of `marketplace.json` makes a plugin. The copy then holds a file with the link's
    target as its text. No link is followed and the edit can't be pushed, and seeing it meant reading the links of the
    commit at every refresh (`stillText`, removed on 2026-12-24).
  - The check runs again in `syncCopy`, `conflictPaths` and `listSourceFiles`: a folder can become a link after its
    catalog was read, and a write or a listing would follow it.
  - `lib/catalog.js` still follows links, for the plugins from outside the team (`lib/outside.js`).
- `fs.rmSync` fails with EPERM on git's read-only files with Cursor's runtime on Windows: use `fsUtil.removeTree`.
- Copy hashes are cached per window (`hashCache`, by full path): the key holds size, mtime, ctime, birthtime and
  ino because a copy keeps the source's mtime and ctime on Windows; a file changed less than 2 s ago is never cached
  (two writes in one clock tick share their timestamps); the module's own writes and deletions drop their entry.
- An excluded file must leave the registered folder even when edited, since keeping it there
  would leave the item enabled. Preserve pending edits separately so resolving a conflict remains possible.
  When the item is ticked again, the saved edit goes back in place as an ordinary conflict: the copy then holds the user's text, so
  nothing else overwrites it, and `resolveConflict` needs no case of its own. Its record entry is `'unresolved'`, not
  `''`: an unknown base settles a deletion on one side by itself (`decideFile`), and the conflict would vanish. The
  repository's text copied back instead (1.0.19) made a later edit of the copy overwrite the clone and left the copy
  stale after a resolution.
- A plugin's Hooks group is one item (`<repository>:<plugin>/hooks`). The catalog reads the hook configuration
  Cursor would load, lists its events and opens the original file. File rows (a skill's folder, a plugin's `scripts/`)
  have no checkbox: a skill owns its whole folder in copies and updates, so its files follow it. Copies with hooks left
  out strip the hook table from a default file shared with MCP and generate `hooks: {}` in
  manifests that declare hooks. A file containing only default hooks is omitted. The holder stays filtered while a saved exclusion has no catalog item.
  A file with nothing to strip (a default hook file without `hooks`, a manifest without hooks) is an ordinary file:
  treated as generated, it listed one-way paths that were no different from the source and displaced the copy's edits.
  The record's `projected` entry of such a file only tells the next sync to put the repository's text
  back, which it does in one sync without a backup.
- Two plugins registered with the same folder name both load, and both are named after that folder (Cursor 3.31.15,
  probe with two extension plugins `a/same` and `b/same`): so `mergeCatalogs` gives a plugin whose folder name is taken
  the folder `<folder>-<repository>` (`plugin.folder`), and `desiredRegistrations` always registers it from a copy
  (`copyRootOf`/`syncCopy` use `plugin.folder`).
- Every repository has its own storage, lock and state: `.cursor/plugins/repos/<base>-<sha1:8>` (the key is a hash of
  `normalizeUrl`, which runs `withoutCredentials` and strips `<transport>::` prefixes first, so `https://h/o/a.git` and
  `git@h:o/a` are one repository), `locks/<key>.lock`, `state/<key>.json`.
  Local repositories have a lock too.
- `normalizeUrl`, `remoteHost` and `parseRemote` read a URL through `parseGitUrl` (`lib/gitUrl.js`). `normalizeUrl`
  keeps odd readings of malformed URLs (`https://h:abc/x` gives `https/h:abc/x`, `ssh://u@/x` gives `u@/x`): its
  result names clone folders, so a corrected one would clone again. `isNetworkGitUrl`, `isLocalPath`, `repoUrlError` and
  `urlError` don't use the parser: they decide what is accepted, on the text as typed. Git reads `https:/h/x` (one slash) as SCP form, host `https`, and `https:///h/x` and `https://h:/x` as
  HTTPS URLs (`git ls-remote`, Git for Windows, 2026-12-12).
- Git accepts a remote absolute path in SCP form, including `git.example.com:/srv/team.git` and `[::1]:/r.git`.
  `h:/srv/team.git` is also SCP syntax on POSIX. Git for Windows reads it as a drive path. On Windows
  `path.isAbsolute` also accepts `\repos\team.git`, which depends on the current drive, so the repository validator
  checks for a drive root or UNC share explicitly.
- `copyMissing` uses `lstat` on each destination directory below extension storage because following a symlink or
  junction there would redirect later file operations. `mkdir` checks a raced `EEXIST` entry again, while
  `COPYFILE_EXCL` protects destination files. Node's portable pathname APIs perform the directory checks and file
  writes separately, so a concurrent directory replacement can still intervene.
- Ids are `<repository>:<id>` through the merged catalog (the repository name is the `name` of `marketplace.json`, else
  the last part of the URL; of two repositories with one name the first, locals first, loads). `normalizeIds`
  follows renames when reading each preset and project against the catalog of that window. Rewriting the preset on
  every read could impose one project's branch-specific rename on another branch.
- `doRefresh` syncs repositories in parallel. Each `doApply` reads catalogs across repositories, so
  `syncAndApply` shares a queued pass among all syncs that finish before it starts. A sync that finishes
  during a pass needs another pass because its catalog may already have been read. While a repository is syncing
  (`repoStates` `syncing`), `doApply` keeps the catalog read before that sync (its folder is changing under git) and
  skips its local changes.
- Tree ids are `repo:<key>`, `plugin:<repo>:<plugin>` and `item:<repo>:<id>`, `changes:<key>`, `conflicts:<key>`,
  `customization:<key>` (a plugin named `changes` would collide with a built-in node); the selection id is the
  node's `key`.
- Tree checkboxes have only two states (no mixed state in Cursor 3.31): a partial plugin is unticked and shows a
  `pie-chart` icon. A plugin action replaces all item choices, including temporarily unavailable ones. A reset
  removes just the selected customization. Ticking an item always stores an explicit choice, even when it agrees
  with the preset. The distinction matters after a switch. OpenCode writes the choices of one project.
- Cursor stores the personal presets and project choices together in `setup.json` in global storage, which belongs
  to the extension host (on the server for Remote-SSH). Workspace files get one identity even if the roots are
  reordered. A folder opened alone is a different project. Windows with neither share the no-folder setup.
  Atomic replacement under one lock makes the file's existence sufficient to distinguish a deliberately empty
  Default from a first upgrade. Retain the old application-scoped settings for that one read. No project setting
  is trusted to supply a selection. The tree and the installed copies use the same snapshot. A file watcher
  signals changes from other windows. Applying and flushing compare the current project's choices and preset
  with that snapshot under the repository lock. A different project's edit does not invalidate this one's plan.
- Clones and the record of accepted code serve every project, while ticks belong to one. So whatever moves a clone or
  accepts code looks at the choices of all projects (`selectionOfAll`): judged by this window alone, a tick here accepted
  a hook waiting for review in another project, and the timer switched off another project's hook without a question.
- `setup.json` is written outside the queue: a first clone or a slow fetch holds the queue for minutes, and a tick that
  only waited there was lost with the window. For the same reason a start reads it without the lock, which a killed window
  leaves behind for 10 minutes, and registers the view and the commands before reading it.
- Renamed ids are followed at each read and never saved. Saving them (1.x did, and so did a first version of request 92's
  fixes) turned the plugin off for a project on a branch without the rename and after a rename was discarded before its commit.
  The cost is that an old name can't be used again: `followRenames` never redirects an id that exists, so an old stored id would
  turn on the new, unrelated plugin. The extension refuses that name (rule 1 of 04-simple-rules.md).
- A record leads to an agent (OpenCode gives it permissions), to a server, to hooks or to a whole plugin only from an old id that
  can't have been another kind of item (`LEADS_TO`). One
  written by hand from a skill to a server turned that server on for everyone who had the skill, without a question if its code was
  accepted already. Comparing the kinds of both ids was tried first. It can't work: an old id only has its text, a plugin's name can hold
  a `/`, and `docs/mcp/tools/skills/w` or `review/skills/mcp` read like a server. The cost: after the rename of a plugin with a
  `/` in its name, its agents, servers and hooks that were ticked one by one have to be ticked again. All other renames are followed.
- A rename waits until all the code it moves was accepted, whatever is on. The first check looked at what this project has
  paused, and a rename from a project with the plugin off let another project's unreviewed script through.
- The project key ignores letter case on Windows and macOS. Two folders that differ only in case, possible on a
  case-sensitive macOS volume, share their choices: rarer than one folder opened under two spellings.
- Both recent managed copy formats used the same hash with two empty override lists for an ordinary copy. The
  first project to take the repository lock adopts it by rename, so it inherits saved conflicts and unsent edits.
  Other projects build their own copies from the source. Never switch holders as a way to change ticks.
- Temporary additions (request 95) belong to one activation. On macOS with Cursor 3.36.19, a test window loaded
  a temporary skill before both Reload Window and Restart Extension Host. Each command started a new host with
  only the lasting selection, in the same registered folder. In two isolated Cursor processes opening the same
  folder with shared extension storage, the same plugin loaded different skills from different folders. After both
  exited, a third launch recovered an unsent edit in the second copy as a conflict and kept the skill off.
- `showQuickPick` drops the headings and sorts by label once something is typed: an active `apple` came before an available
  `zz apple` (request 105, 3.36.19, macOS). `lib/orderedPick.js` uses `createQuickPick` with `sortByLabel = false`, a proposed
  property that the extension host takes without a check. If a later version refuses it, the picker opens sorted as before.
- Take a slot before registering anything. Moving to a private copy on the first temporary choice would strand
  editors writing to the original path. Slot zero keeps the ordinary project key. The others use the key and a
  number so a future session can recover a closed window's edits. `openSetup` takes it, not `activate`: a storage folder that
  can't be written then shows its reason in the view and is tried again. A local plugin that becomes full only through
  temporary choices stays in a copy, or Cursor would see new items in the source before the next apply.
- A window slot is held for days, so "its pid is alive" and "another host" can't mean busy for ever as they do for the other
  locks: after a crash, a reused pid or a renamed machine kept the slot, its edits and its ids. Each window refreshes its slot's lock
  every minute and looks at the others. One whose lock did not change for ten beats of the watching window is freed
  (`freeAbandonedSlots`). It counts beats and doesn't compare times: after a machine slept, every lock looks old until its own
  window beats, and a window that just woke up would have lost its slot. All projects are looked at, as the ids of a dead window
  count in every project. The other locks keep their rule.
- A window that hung that long can wake up without its slot. It used to go on writing there, and wiped the ids that the new owner
  shares to protect paused code. So it asks (`owned`) before it publishes, cleans up or syncs a copy (`checkCopyPlan`), and
  `holdWindowSlot` takes another slot and shares its additions there. Its beat notices too (`lost`), as nothing else may happen in it.
  A lock that can't be read counts as lost: it may be the new owner's. When the beat saw that, the slot stays lost, as nothing
  refreshes its lock any more; opening one again usually gives the same slot. While the setup can't be read, what runs stays, except from a
  lost slot (`leaveLostCopies`): the other window decides what is in those copies.
- A slot of before that can't be used is passed over, at the start (`openWindow`) and when its copies are checked
  (`withIdleSlots`). Only a new slot's error is thrown, and its folder removed: the storage
  itself can't be written, and trying more numbers would never end.
- One copy left by a closed window that can't be read or synced is logged and passed over (`recoverCopies`). Its error used to stop
  the whole repository. A conflict found earlier in it stays listed, also while the repository is busy.
- The ids of the other windows are never guessed: when one can't be read, `liveIds` throws. A tick is then saved but accepts no
  code, and an update that would ask first ends with an error until the ids can be read.
- Originals are removed only when their replacement is on without the temporary additions (`isOnNow`): those end with the window.
- The memory of an addition is a list of available ids in their original repositories. Following a preset, a
  plugin wildcard or a replacement repository of the same name could enable something the user never picked.
  The list has no effect on preset saving. The host shares just the ids under its slot lock to guard code review
  across windows. Without them, ticking an item elsewhere could accept a change paused here, and a timed sync
  could skip the question before pausing it. The ids follow recorded renames as a lasting choice does (`overlay`), only within
  their repository. A draft has no such record, so its rename or move changes the ids themselves (`moveEntries`).
  The lock token ties the shared ids to one live session. They never
  restore an addition. OpenCode uses a shared publication and has no Cursor window selection.
- `collapsibleState` counts only the first time Cursor draws a row: a refresh keeps the rows as the user left them, so
  `PluginTree` opens what an update marked or paused with `treeView.reveal(node, { expand: true, select: false, focus: false })`
  (Cursor 3.33, live scenario `pausing`). It also returns `Expanded` for those rows: one drawn later starts open, and then
  Cursor fires no `onDidExpandElement`. `reveal` brings a hidden view up, so the rows wait until the view is visible.
  `_shown` remembers what was opened, so that the many refreshes don't reopen a row the user closed.
  A repository starts collapsed: its groups of local changes and conflicts are among what opens it (`rowsToShow`), once,
  until they are gone and back. So `refreshChanges` assigns `s.changes` only after git has answered: a `null` meanwhile
  would read as gone, and the next draw would open the repository again. Rows drawn for the first time below a
  repository that `reveal` opens start open and fire no `onDidExpandElement`.
- The sidebar's sections (request 94; probe extension, Cursor 3.36.16 for behaviour and VS Code 1.151.1 for the look,
  as the sign-in screen covers a signed-out Cursor's sidebar, 2026-12-28, macOS): both refuse less than 120 px for an
  open section. `initialSize` weights of 1, 8 and 1 gave My setup that 120 px minimum (with 2, 6 and 2 it got 37%, as
  a closed section's share goes to the others; a section without `initialSize` counts as 20); request 97 raised My
  setup to 2, 8 and 1 (~20% of sidebar height) so its 1-line, 3-button empty welcome (~180 px with `.welcome-view-content`'s
  `1em` vertical margins) fits without scrolling on standard windows. They are 5, 5 and 1 since
  2026-12-30: repositories start collapsed, so a short Catalog left much of its 80% empty while My setup had to scroll. Measured in Cursor 3.36.19 (macOS, sidebar of
  708 px): 364 px for My setup and 322 px for Catalog in a new layout. Cursor saves the sizes per workspace once it lays
  the sidebar out again, and a saved size wins over the weights: where 1.2.0 had saved its one open section (686 px), My
  setup still gets the minimum (142 px with its header) and Catalog 544 px, until the user drags the divider.
  `reveal` selects a row in another section, also below collapsed rows, in a closed section
  and with the sidebar on another view: it is the only way to expand a row already drawn, it brings the view up, and it
  scrolls to the row when it is out of sight (read in Cursor's code). So a row of My setup is selected only while that
  section is visible. A refresh keeps the open rows open; a selected row that leaves the tree leaves nothing selected.
  At about 285 px a row shows its name and secondary text, at about 160 px the secondary text is cut off: counts come
  first in it. Seen in a signed-in Cursor 3.36.16 too: the same heights, and after a restart of Cursor the rows that
  changed open again. A window covered by others stops drawing: a screenshot of it is old unless Cursor runs with
  `--disable-backgrounding-occluded-windows`. Not measured: keys in the lists.
- Undo of an untick in Active items restores the exact raw project entry captured before the untick (`restoreUndoProject`,
  `lib/setup.js`), **without** `acceptTurnedOn`: code that an update changed between the untick and the undo was never
  reviewed, so it comes back paused, as after Remove customization, and pre-rename spellings stay usable on older
  branches. `resolveUndoTarget` follows recorded renames, selects the restored row under its current name, and cancels
  Undo if the item disappeared, moved repositories, changed kind, or gained/changed a rename record at its old id since
  the untick (name reuse; a pre-existing record at untick time, captured via `undoRenameSnapshot`, does not hide Undo).
- Plugin names can contain `/` (`@org/review` alongside `@org`), so `customize`, `combinedSelection`, `moveChoices`,
  `preserveAliases`, `presetOfSelection`, `preview`, `snapshotChoice` and `followRenames` use catalog ownership (and
  `CHILD_SUFFIX` for unavailable ids) instead of splitting on the first `/`. An unavailable id with no item suffix and no
  parent is treated as a whole plugin so stale choices on a removed repository or branch do not block unrelated commands;
  genuinely ambiguous ownership (a catalog collision between a plugin name and another plugin's child/hooks, an
  unavailable id matching two plugins, or an unavailable id with an item suffix that also has stored children) refuses
  destructive changes with an explanation. `followRenames` ignores unrenamed live plugins claiming a child suffix so a
  reused plugin name still follows its own rename record while an unrenamed slash-named sibling is not redirected.
- Catalog plugin counts (`x/y`) and active token costs (`buildTree` in `lib/treeModel.js`) use the same `active` set of
  delivered items (`setupTree.activeItems`) as the repository row, **My setup** and the status bar, leaving selection
  checkboxes independent of delivery. When `active` is `null` during startup, plugin counts and active costs stay
  unknown; when a selected plugin has 0 delivered items, its description shows `0/N` with no active tokens and its
  tooltip labels the estimate `If loaded, in every chat`.
- **My setup**'s first-use empty state uses `viewsWelcome` gated by `when: teamPlugins.emptySetup` (left unset at
  startup, serialized via `syncEmptySetup`), and `buildSetupTree` (`lib/setupTree.js`) returns `[]` only when
  `isEmptySetup` is true. Cursor's `shouldShowWelcome()` treats a view as empty before its provider loads, so an
  inverted `when` clause (`!teamPlugins.nothingToShow`) would flash the welcome on every window reload before activation
  finishes; leaving `teamPlugins.emptySetup` unset until the first apply confirms the empty state prevents that flash.
  `isEmptySetup` also requires `followsDefault` so an explicitly chosen empty personal preset keeps its preset row
  visible, and keeps customizations, paused items, diagnostics, temporary additions and undo accessible even when 0
  items are active. In `lib/statusBar.js`, `picker` checks `preset.id` instead of `root('active-preset')` so
  **Switch preset…** stays available while the welcome view is shown.
- `treeView.reveal` of a row and a refresh of the view (Cursor 3.36.4, macOS 27.3, 2026-12-23, probes and Cursor's code;
  request 77). `reveal` first waits for a pending refresh, which makes new node objects: with `getParent` looking the
  parent up by object, the old node had none, Cursor took it for a root and it failed with "Cannot resolve tree item".
  `PluginTree.getParent` goes by id. The same error can still come when more refreshes arrive while `reveal` waits (seen
  once in `pausing`). A refresh 0 to 5 ms after the call often makes it resolve without an error and select nothing, and
  the selection can arrive a moment after it resolves: **Show** and `revealRepo` go through
  `lib/revealRow.js`, which checks the selection and calls again. During a refresh `treeView.selection` reads as empty,
  then the old selection is back without an `onDidChangeSelection` (probed), so the selection alone proves nothing: a try
  counts when the call didn't fail, the row is selected, and either Cursor reported it during the try or no refresh came.
  Each `reveal` opens the view, so after the first try it stops once the view is hidden or the last selection reported is
  another row: kept from the event, as a refresh would hide it (an event during a refresh can be empty too). Accepted
  limit: with such an empty event and the selection still empty at the next try, a row the user selected is replaced.
  Of two requests at once the newer wins: the older stops at its next try, and the row its call already made may still
  select (Cursor can't cancel it) is not taken for the user's. **Show** also
  checks that the item is still paused: until the view asks for its rows again, the old ones say so after a tick.
- The view is opened through `openView` (`lib/openView.js`), never with `workbench.view.extension.teamPlugins` alone:
  after a reload Cursor can leave the side bar blank, without even the section headers (Cursor 3.34.14, 2026-12-14,
  request 68). Its side bar restores the last view before the extension's container is registered, logs `no composite
  descriptor found for workbench.view.extension.teamPlugins` (a console error: in Cursor's own output with
  `--enable-logging=stderr`, not in `renderer.log`), gives up, and ignores every later request for the same view.
  Reproduced when the side bar was closed on Team Plugins before the reload, and with it open in a window without a
  folder. Showing another view first is the only way out found: `closeSidebar`, `toggleSidebarVisibility` twice,
  `teamPlugins.plugins.focus` and the view command twice leave it blank. From the extension, blank looks the same as
  every section collapsed (`visible` is false): `openView` runs `teamPlugins.plugins.focus`, which also opens the
  section, so that only a blank view is still not visible 500 ms later (a healthy one takes up to 80 ms) and goes
  through the Explorer. Nothing repairs it at startup: the extension can't tell that the user has moved on to another
  view, and the view must not come up by itself.
- The status bar entry (request 96; Cursor 3.36.19, macOS, 2026-12-29: read in `workbench.desktop.main.js` and its
  CSS; only the cut of a long name was seen on screen, not the focus or the label as read):
  - An entry is at most 40% of the window wide and its text is cut at the end without "…". So the preset name, which
    comes first, is cut at 24 characters, else a long one hides the additions and the cost.
  - With no accessible label of its own, an entry is read as its text followed by the whole tooltip: it has its own.
  - A quick pick gives the focus back to the element that had it, after a click that is the entry. So the picker's
    command gives it to the editor (`workbench.action.focusActiveEditorGroup`) before the action, which can wait
    minutes for a sync. With no row picked nothing touches the focus: Escape and a click elsewhere get the same answer,
    and after a click into the chat the focus must stay there.
  - `setup.json`'s watcher applies also when only the number of presets changed: another window's second preset makes
    the entry name this window's.
- `merge-tree --write-tree` needs git 2.38: `checkConflicts` and `mergeDefault` call `ensureGitVersion`, which checks
  `git version` once per underlying `run` function and caches a passing result.
- git runs non-interactive and in the C locale: `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` (GCM 2.6 then fails
  with "Cannot prompt because user interactivity has been disabled" instead of opening a window), `LC_ALL=C`, `LANG=C`
  (so English git output is parsed regardless of the user's locale), stdin closed. The status
  that follows each apply (`localChanges` with `background`) also has `GIT_OPTIONAL_LOCKS=0`: `git status` otherwise takes
  `index.lock` to save the refreshed index, and a `git checkout` run in the clone at that moment failed on it in 4 of 8
  live runs (2026-12-14). Never set it for every call: `git stash create` fails on an index no status has refreshed, so
  syncs with local edits stopped with an error. `lib/git.js` (`cleanGitEnv`) also
  strips inherited repository-redirecting variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, etc.) while keeping
  `GIT_CONFIG_*`, author/committer, SSH, and explicit per-call `env` overrides; `sync.verifyCheckout` confirms
  `rev-parse --show-toplevel` matches the expected checkout before destructive git operations (`discardLocalChanges`,
  `switchInPlace`, `resetPushedCheckout`).
- SSH keys with a passphrase are not supported (checked by hand): an agent started in a terminal sets `SSH_AUTH_SOCK`
  only there, so Cursor's git never sees it; only Windows' agent service with `core.sshCommand` set to Windows'
  OpenSSH would work.
- Git's bundled ssh fails fast without a console (unknown host: `Host key verification failed.`; passphrase without
  agent: `Permission denied (publickey).`); Windows' own OpenSSH and plink wait silently: network commands have no total
  limit but stop after 2 minutes without output (`--progress` keeps a transfer talking), and the stop kills the process
  tree (`taskkill /T /F`: killing git alone leaves ssh running).
- On macOS, `killpg` on a group that was just killed gives EPERM until its leader is waited for (Linux accepts it). `stop` of
  `scripts/live_check.py` sends it twice to a stalled run, so it ignores that error.
- `vscode.env.openExternal` is given the URL as a string, through `ui.openExternal`: Cursor re-encodes a `Uri` with
  `encodeURI(uri.toString(true))`, which decodes the `%26`/`%2B`/`%23` of a branch name; a string is opened as is (read
  in the Cursor 3.32 bundles; checked by hand: `source=team-plugins%2Fa%2Bb%26c` reached the browser unchanged).
- A deleted upstream branch: `fetch --prune` succeeds, then `HEAD...@{u}` fails with "no such branch": check
  `refs/remotes/origin/<branch>`.
- `offline` (server unreachable) is quiet when a clone exists, never counts as a sync for `recentlySynced`, retried after
  5 minutes.
- Timed syncs leave out each repository whose `state/<key>.json` records another window's sync younger than half the
  interval (`recentlySynced`); every window touches its registered copies every hour so another window's 7-day
  cleanup never removes them.
- In a Remote-SSH window the agent host and its plugin registry run in the remote extension host: the extension is
  `extensionKind: ["workspace"]` and must be installed on the remote. From the UI side `addPlugin` reaches the remote
  agent host with a local path and fails (ENOENT). On the remote, `globalStorageUri` is under
  `~/.cursor-server/data/User/globalStorage`, and watchers outside the workspace work.
- In a remote window `application`-scope settings come from (and are written to) the local user settings,
  `machine`-scope ones from the remote settings: `localRepositories` is `machine` (paths), the rest `application`
  (`repositories` included); `git.path` is `machine`.
- Live tests on macOS run a background-only copy of Cursor (`scripts/mac-background-app.js`; Cursor 3.35.19, macOS 27.3,
  2026-12-23, every activation and on-screen window recorded): over all 27 scenarios it never took the focus and showed no
  window. What doesn't work: `open -g -j` (Cursor activates itself when it shows its window, about 8 s in front),
  `LSUIElement` (a forced activation still succeeds), changing the application type of the running process (it doesn't
  stick) and `--enable-smoke-test-driver --headless` (release builds drop the first flag, on purpose: don't work around
  it). A remote debugging port (`--remote-debugging-port`) can't be used with the official Grok Build install either
  (told by the maintainer, 2026-12-30; a probe of a copy of 3.36.19 found no answer on the port): read the state Cursor
  saves in its profile instead, don't work around it. The launcher uses the real path of the temp folder, as Cursor logs `/private/var/...` for `/var/...`.
- git runs through `spawn`, not `execFile` (which ignores `detached`): on Linux/macOS git gets its own process group
  and a stop kills the group; killing git alone leaves `git-remote-http`/`ssh` holding the stderr pipe and the command
  never ends.
- On a Linux remote (Cursor 3.31 server) a recursive `createFileSystemWatcher` outside the workspace watches a new folder
  but not the subfolders it already holds when it appears (`mkdir -p a/b`: files in `b` are never reported; a plugin
  copy is built aside and renamed into place, so none of it was watched). On Linux `lib/treeWatcher.js` restarts the
  watcher on every new folder (outside `.git`); a restarted watcher covers the whole tree as it is then. The old
  watcher must end first, with a gap: the window's `FileService` counts the watchers of one path and options
  (`activeWatchers`) and starts only the first, and the watcher process keeps a watch whose request is the same before
  and after, so a new watcher that overlaps the old one watches nothing new (read in Cursor 3.34.8's code; seen over
  SSH: edits of a copy created while the window was open were not sent before a reload). What changes in the gap is
  never reported, so the tree is synced once 2 s after the new watcher starts. A recursive watcher must not be disposed
  right after its start either: the window waits for a `stat` before it registers the watch (`$watch` of
  `MainThreadFileSystemEventService`), an end that arrives meanwhile (`$unwatch`) finds nothing, and the watch that then
  starts is never released, so no later restart starts anything before a window reload. Hence the 2 s minimum life, and
  `watchRepositories` starts or stops only the repositories that changed (each finished clone used to restart every
  watcher). A watcher of a missing folder works: Cursor polls for the folder, then watches it (a local repository
  created, or deleted and created again, showed within 1.3 s; later edits in 0.3 s; live probe on Windows, Cursor
  3.34.8, 2026-12-13). Windows and macOS watch a tree natively:
  no restart there, where a new watcher also missed the writes of its first 60 ms (Windows, request 53).
- Linux git says `repository '<path>' does not exist` for a missing local path (Windows git: `does not appear to be a
  git repository`).
- Cursor's extension gallery (`marketplace.cursorapi.com`) mirrors Open VSX live: publishing there is how the extension
  auto-updates (local and remote). The Open VSX namespace must equal `publisher` (`mathieugun`).
- A VSIX install is pinned (`installGivenVersion`): Cursor never auto-updates it.
- The credentials of URLs never reach the log or a message: the log (`logged`, `log()`), the messages the lib returns
  (`sync.redacted`, also what the state files hold) and the notifications (`redactingUi`) go through `redactUrls`
  (free text: may remove more than the user info, never less); one URL (project settings, `baseName`, `remoteHost`)
  goes through `withoutCredentials` (anchored: touches nothing after the authority). The view and the settings keep
  the URL as typed; an SSH user name is kept (only its password goes).
- Drafts (`<storage>/.cursor/plugins/drafts`, under `.cursor/plugins` so its skills are skills) are a repository of
  `kind: 'drafts'` listed first when the folder exists, which never counts as a configured repository (`unconfigured`
  state, status text); the folder is never deleted (it is the parent of registered
  plugin folders, which Windows can't delete or rename); authoring writes go to the repository's folder under its lock,
  never to a plugin copy (the copy follows through `syncCopy`).
- A registered plugin folder (and the items inside it) can be renamed in place with `fs.renameSync` (probe, Cursor
  3.32.4), but **Rename** unregisters the plugin first like Move does. `"renamed"` in `marketplace.json` is safe in a
  repository also imported as a Cursor marketplace: Cursor's schema ignores unknown keys. An id that exists in the
  catalog is never redirected (`followRenames`). Repository names are remembered in `<storage>/repo-names.json`, outside
  `state/` (watched: a write there applies in every window). The file is read and written under
  `repo-names.json.lock` and replaced atomically, so two windows applying at once can't lose a name.
- A plugin folder built from repository data (`metadata.pluginRoot`, a rename) is checked with
  `authoring.pluginDirError` before any write; a plugin whose folder is the repository root or the `pluginRoot` folder
  is never renamed (it would move the clone or every plugin).
- An Explorer context command gets `(clickedUri, selectedUris)` and its `when` is evaluated on the clicked item only;
  `resourcePath` is `fsPath` for `file:` (backslashes on Windows), `uri.path` otherwise: `share.shareKind` and the
  menu's regexes must match (`share.test.js` checks it).
- A Remote-SSH window's file system has no trash (`workspace.fs.delete` with `useTrash` fails: "provider does not
  support it"): `removeSharedOriginals` and `replaceOriginals` delete for good there, only after a modal confirmation (`vscode.env.remoteName`).
- Every dialog goes through `ui`. A test runner gets its own `vscode` object, so it can't patch the extension's
  `vscode.window` (probe, Cursor 3.31). In Test mode (`context.extensionMode`, only under `--extensionTestsPath`) `ui`
  is a recorder that never blocks, and `activate` returns the test hook. Outside Test mode it returns nothing.
- The isolated instance exits 0 even when the runner fails, so the result is a file. Settings written during a run
  persist in the profile, so the script rewrites them.
- With `--extensionTestsPath`, restarting the extension host or reloading the window ends the run (Cursor quits when
  the extension host exits), so the live runner chains scenarios by restarting the extension in place
  (`hook.shutdown()`, the modules reloaded, `activate` with a substitute context). A registered plugin folder stays
  locked until Cursor exits, hence a storage folder per scenario (request 52 probes, Cursor 3.33.34).
- The live runner shortens the watcher debounces through the hook (`debounce`: 200 ms before an apply, 100 ms before
  a copy sync; production keeps 1 s and 500 ms), after every start, since a restart reloads the module. The
  hook's `idle` keeps its 300 ms quiet window. That window covers Cursor's file watcher, which delivers an event 77-160 ms
  after a write in the clone or in `state/`, both on an idle machine and beside the full suite with 5 workers (probe
  scenario, Cursor 3.33.34, 2026-12-09, request 53). `idle` also waits for `watchTree`'s pending restarts (Linux only
  now). When Windows restarted its watchers too, a write within about 70 ms of a restart was lost, which the 500 ms
  copy debounce used to hide: with 100 ms `updates` failed 5 times in 18 runs (a deletion in a new plugin copy never
  reached the clone).
- In `remote.test.js` the HTTP server runs in the test process, so a synchronous git against it deadlocks.
- Walkthrough steps tick only from a change after Cursor registered the walkthrough (it puts an already-matching
  `onContext` in `sessionEvents` and never progresses it): `teamPlugins.gitReady` is set only by Check git, never at
  activation, and the other steps tick on `onSettingChanged`. `onCommand` of an extension's own command fires only
  through the workbench, so it is not used. Right after startup `Get started` opens the generic Welcome page until
  Cursor has registered the walkthrough (a few seconds).
- A local clone can be a folder of a larger repository. There `git ls-tree <commit>` gives paths from the folder, but `git log --name-only` and
  `<commit>:<path>` count from the top of the repository, and `ls-tree <tree>` looks for the folder inside that tree. Hence `--relative`,
  `<commit>:./<path>` and `--full-tree` in `lib/updates.js`: without them own commits were marked, and diffs were empty.
- Git in a local clone runs through `readOnlyGit` (`lib/git.js`), in Cursor as in OpenCode: reading the history of a partial clone would
  download it into the user's folder. Without the history there are no marks, and a version that isn't there is said in the diff: an
  empty side would mean that the file didn't exist (`isAbsent`).
- What the user has seen is `<storage>/seen/<key>.json` (version 1, outside `state/`, watched across windows).
  Marks use fingerprints and removal or rename evidence from one resolved HEAD. All changes to the seen file use
  `updateSeen` under its `.json.lock`, and changed JSON is published by renaming a unique temporary file. The user's
  own changes (author email = `git var GIT_AUTHOR_IDENT`, which honours the environment unlike `git config user.email`)
  are recorded without a mark.
- A committed rename with changed content adds `seenPath` and `seenName` to the record. What changed uses them for
  the last-seen side of its diff, and the current path and name are used to check for removal.
- The per-file seen state of a skill lives inside the skill's entry (`files`), so the record stays version 1 and older
  builds keep reading it. The seen side of a file diff is `<tree id>:<rel>`, which does not depend on where the skill
  was at the time.
- `vscode.changes` takes `[label, left, right]` and both sides are required (an absent side is a
  `team-plugins-git:` URI with an empty rev); a `FileDecoration` badge is at most 2 characters (`PN`, `PM`). A
  decoration's tooltip is appended to a tree row's own tooltip on its last line (`... • ...`, hand check of request 51,
  Cursor 3.33): decorations carry none, the rows' tooltips say it.
- The update pass skips a repository whose catalog this apply read during a sync, or before a sync that has ended
  since (`syncs`, compared in `refreshUpdates`), and a catalog of a missing folder (`missing`): a sync can end in the
  middle of an apply started by another repository's sync, and marks or a baseline from the old catalog against the
  new HEAD made every item of a first clone `new` (seen in the request 51 hand check).
- Cursor drops a skill, rule, command or agent whose frontmatter gray-matter can't parse, silently (no log line), and
  keeps one with no frontmatter or no description (an agent with an empty body is dropped too). Our own YAML checker
  (`lintFrontmatter`) is calibrated against gray-matter 4.0.3 / js-yaml 3 (tabs are not flagged, `yes` is a string) and
  must never flag valid YAML: when in doubt it says nothing.
- `plugin.json` and `marketplace.json` are strict JSON in Cursor (a BOM makes it ignore them); `mcp.json` is JSONC
  (comments, trailing commas): `parseJsonc` reads it, `checkJsonText` reports what Cursor would ignore.
- Add MCP server and Rename edit `mcp.json` as text (`lib/jsonc.js`), not `JSON.stringify` of the parsed object: a
  rewrite would drop the comments Cursor accepts there.
- Rename, Add MCP server and the marketplace entry rewrite existing files with `publishFile` (temporary file and
  rename), never `writeFileSync` in place: a short write in place truncated `mcp.json` with no undo (request 46). It
  follows a link (a rename over the link would replace it with a plain file), keeps the permission bits off Windows
  (the temporary file is created `0o600` first, so a private `mcp.json` is never readable by others meanwhile), and
  retries `EPERM`/`EACCES`/`EBUSY` (on Windows a rename over a file another process has open fails, even a Node reader:
  probe, Node 24.22.1, 2026-12-07). Removing a failed temporary file retries too (`rmSync`'s `maxRetries` works only
  with `recursive: true`). Rename pushes an undo step only after its change returns: a publish that throws changed
  nothing; a temporary file left in a folder that the undo moves back is reported at its new place.
- The agent's `ReadLints` tool reads an extension's diagnostics of any file by absolute path (code reading, not seen
  live yet; only errors and warnings;
  markers older than an open document's version are dropped): `updateDiagnostics` runs at every apply, sets the
  collection again when the problems or an open document's version changed, and mirrors them on the copy's file,
  which is the path the agent edits.
- The update notification is shown by `refreshUpdates` (after the apply that follows the sync), not by
  `notifyAfterSync`: it needs the marks.
- A rule's type is decided in Cursor's agent host in the order `alwaysApply` (boolean `true`) > `globs` > `description` >
  manual, skills too (an `alwaysApply` skill is a whole-text rule), and descriptions are cut at 1536 characters; the
  prompt is built server side, so the context cost (`lib/context.js`) is an estimate.
- The loose IDE discovery probe (Cursor 3.32.10, 2026-11-29) found root `AGENTS.md`, `.mdc` rules and nested
  `.cursor` skills. Rules and `AGENTS.md` also appeared from ancestors. Descendant roots contributed rules and
  skills in the Git fixture. Ancestor skills and subagents were absent, and a descendant subagent directory
  needed its own explicit workspace root. User discovery included personal skills and subagents, with
  `~/.cursor/rules` absent when the fixture was outside home. Loose skill names come from the folder, including
  `skills` for `.cursor/skills/SKILL.md`. The loose and plugin loaders kept two logical skill paths to one physical
  file. Loose subagents use their frontmatter name or normalized leaf stem and a case-insensitive extension test.
  The default team plugin subagent extension test is case-sensitive. Workbench loose command keys keep subfolders
  and add the workspace name in multi-root. Team commands use the leaf filename. Replayed file events caused the
  rule and skill loaders to reread the files. The command service also republished changed content after Refresh.
- Loose loaders and links (code read of Cursor 3.32.10's `cursor-agent-exec/dist/main.js`, 2026-11-29). Rules:
  ripgrep over `.cursor/rules` for `**/*.mdc` with `--follow`, so linked folders count wherever they point.
  Skills and subagents: one async walker, depth 10, that follows links, skips dot folders and `node_modules`,
  `__pycache__`, `dist` and `build`, and dedupes visited real folders. Skills pass no containment root.
  Subagents pass the workspace (or home) as containment root unless the server gate
  `subagents_discovery_allow_external_symlinks` is on (off when it can't be read), so a linked `.cursor/agents`
  outside the workspace loads nothing. `lib/outside.js` mirrors this per kind; workbench command discovery was not
  read, so commands stay contained.
- In isolated Cursor 3.32.10, renaming keys in two project MCP configs and a personal config updated the workbench's
  three distinct scoped identifiers. Editing arguments of the same personal key also updated its tool. The
  workbench reads `mcpServers` from JSONC and resolves enablement with internal disabled and policy state.
  The path getters use the UI home for personal commands and the remote environment home for personal MCP.
  Personal skills and subagents use the agent-exec host's `os.homedir()` (confirmed in the 3.32.4 and 3.31.15
  Linux server builds).
- An empty remote has no default branch before the first push (`ls-remote --symref` prints nothing), and after a push to a
  bare repository whose HEAD names another branch HEAD is dangling and `ls-remote --symref` prints nothing again, so
  a `syncManaged` without a branch would clone nothing: **Create team repository** names the pushed branch in the new
  `teamPlugins.repositories` entry unless `checkRemote` reports it as the default (request 26, `lib/newRepo.js`).
- **Replace the originals** (end of Create team repository) removes nothing before the new plugin is cloned and
  registered, and only what the repository represents starts ticked; an MCP server is removed with
  `jsonc.removeMember` after a `wx` backup of `mcp.json` in `<storage>/replaced-originals`.
- A diff side given as a `file:` URI is editable: Create team repository shows the originals in its compare and merge
  diffs as `team-plugins-readonly:` documents (a content provider's documents are read-only), so only the merge file
  can be edited (hand check, request 26: an edit typed in a Compare tab of real files never reached the merge). No
  quick pick opens while the user reads the preview or a diff: a quick pick with `ignoreFocusOut` covers the editor's top.
- Invite links (`lib/invite.js`, `vscode.window.registerUriHandler`, `onUri` activation event) accept only network Git
  URLs (`https://`, `http://`, `ssh://`, `git://`, or SCP-style `[user@]host:path`) so a link cannot point git at a
  local path, network share, `file:` URL, or custom `<transport>::` helper. They double-encode `url` and `branch`
  because Cursor's `URI.parse` decodes `uri.query` once (otherwise `&`, `=`, `+`, `#` or `%` in a URL or branch would
  be ambiguous or corrupted). `parseInviteUri` splits the query by hand instead of using `URLSearchParams` so literal
  `+` is preserved rather than turned into a space. `handleInviteUri` always confirms with a modal dialog before
  modifying settings or cloning because Cursor delivers `cursor://` links with no prompt at all in a Remote-SSH window
  when the extension is already installed locally. `uriHandler.handleUri` catches its own async errors because Cursor's
  `$handleExternalUri` calls `handleUri` inside a synchronous `try/catch` and does not await the returned Promise.
  `PluginTree` implements `getParent` so `treeView.reveal` can focus and expand a repository node. The `preset`
  parameter is double-encoded like `url` and validated with the plugin name rule (`authoring.nameError`); a link for a
  repository already followed opens the preset picker instead of the "already configured" message (the suggestion only opens a
  preview and switching always needs a separate confirmation).
- Personal presets (request 93) reuse the private setup. A plugin id means its future items are included.
  The editor shows the future choice separately from the current ones, so selecting all items individually
  never opts into a later addition. A personal copy stores no reference to the team preset. Saving changes
  into the current preset clears the source project's choices in the same write, or they would hide the next
  edit. For a shared change, review the base selections without project overrides. A local exclusion could
  hide a server another project would start. Preset actions never call `acceptTurnedOn`, since selecting
  a group must leave changed executable code paused for review.
- Team presets (requests 55 and 93). The picker after a
  repository is added starts from `doApply` in a `setTimeout`, never inside `enqueue`: it waits for the user, and
  every apply and sync would wait behind it, the apply of the preset's own settings change included. `pickRepo`
  returns the repository a menu passes without running its `filter`, so `offerPresets` checks `isActive` itself: a
  repository hidden by another of the same name would otherwise prefix its ids with that name and tick the other
  repository's plugins.
- Other plugins in **Outside team plugins** (Cursor 3.32.24, `cursor-agent-host/dist/{3185,4846}.js`, Node 24 runs of
  `72467.Y_` and `72467.wp`): marketplace cache lives at `~/.cursor/plugins/cache/<slug>/<pluginId>/<version>/` with a
  `.cache-complete` marker (no on-disk enabled/disabled list; disabled plugins remain cached and fallback picks the
  newest `.cache-complete` `mtimeMs`). User-local plugins (`~/.cursor/plugins/local/`) reject symlinks/junctions
  resolving outside `local/`. Claude Code plugins (`~/.claude/plugins/installed_plugins.json` + user/workspace
  `.claude/settings*.json`) are gated by internal `thirdPartyExtensibilityEnabled` (not readable via
  `workspace.getConfiguration()`). All three use `72467.Y_`: declared `commands`/`agents` replace defaults (string =
  recursive dir, array = files only); declared `mcpServers` (string, object, or array) merge over fallback `.mcp.json`
  and `mcp.json` with manifest overriding duplicates; undeclared `skills` includes root `SKILL.md` and undeclared
  `rules/` is recursive. Commands collide by leaf filename and subagents by plain name; MCP servers are namespaced per
  plugin. On Remote-SSH `cursor-agent-host` reads all three under remote `os.homedir()`.
- A per-project branch override in `teamPlugins.projectRepositories` uses an isolated clone key
  `<canonical>+<sha8(projectBranch)>`. `+` is never emitted by `safeFs`, so global clone lookup excludes those keys.
  For bracketed IPv6 hosts and single-letter hosts on POSIX, `listRepos` also matches the normalized origin and
  branch suffix to reuse the old folder when the canonical project clone is absent. `holderName` in
  `lib/materialize.js` hashes the source folder, so two checkouts keep separate copies and two-way `syncCopy`.
- Stored ids stay in the original spelling when a tick or a preset is saved (`preserveAliases`).
  It looks at the ids of the preset and of the project together: saving a preset or a tick can move an id between them.
  Drafts have no recorded renames. A move or rename carries their choices in the current project only.
- Copy flushes (`flushCopyEntries` / `flushBlockMessage` in `lib/materialize.js`) track status per repository
  (`ok`, `conflict`, `busy`, `error`) so a busy lock or read error on one repository blocks only commands targeting that
  repository without stalling unrelated repositories.
- A branch switch (`switchBranchCommand`, `clearProjectBranch`, Switch to default branch) flushes the copies first
  (`flushedBeforeSwitch`): an edit still waiting for its debounce is not in the clone yet, so the check for local
  changes would see a clean clone, switch it in place and carry the edit to another branch. `flushCopies` runs
  `applyIfStale` before it, because a flush that finds its plan outdated by a settings change, a catalog change or a
  commit would fail on what the next apply settles; an apply already waiting is run now rather than pushed back (a
  copy edit that needs an apply only schedules one when none is waiting, or frequent edits would starve it).
  `checkout.headOf` reads the commit from the ref files, not from `git`: the plan is checked for every flush, under the
  lock, and `.git/HEAD` alone (`ref: refs/heads/<branch>`) never changes with a commit, a pull or a reset.
- Pre-commit validation (`beforeCommit` in `lib/contribute.js`) runs under the repository lock against the exact
  candidate tree (`worktreeTreeHash` / `HEAD^{tree}`) and verifies `git write-tree` after `git add -A` matches it, so
  an edit saved while a confirmation dialog is open forces a fresh check instead of committing unvalidated content.
  The initial approval binds to `problemsKey` (and to `tree` after a recheck); rare index flags (`skip-worktree` or
  `assume-unchanged`) can differ between `worktreeTreeHash` and the real index.
- Pausing (request 60): keys come from content only (a hash of a server entry, of a hook configuration, a git object id for a
  script), never from names or paths, so a rename or a move of an accepted file pauses nothing, and an identical file
  elsewhere counts as accepted. `items` of the record is per clone: with one entry per item, two windows on two branches
  would overwrite each other at every apply and each write would wake the other; it never decides a pause. Accepting
  comes before the settings write: an apply between them would see the item on and unaccepted. A changed script
  is held (not copied) and paused by itself, whatever runs it: which hook, server or skill does can't be read from a command
  line, and the first version, which paused every hook and server of the plugin for it, paused a server that is only a URL
  and freed the hooks with that server's tick (hand check, 2026-12-14). A script of a skill that is off is held but not
  paused in the view, since the skill's tick accepts it. The pause shows on the script's file row, which stays after the tick: a
  row only for the pause went away when ticked, which made no sense to the user. The copy of a plugin that is off is synced
  too (its edits must reach the repository), so its scripts are held as well: otherwise turning it off and on again
  installed the unreviewed script. Copies are per project, so a new one takes the accepted version from Git: without the
  script, the hook that calls it would fail. A plugin
  paused as a whole is frozen because writing its new `plugin.json` would start the new servers, also in another window that
  still has it registered (a registration takes 1 to 1.4 s to change). `trustOwn` goes past an accepted commit
  (`behind`) instead of stopping at it: a merge can hide a teammate's commit on the other side of it. It reads the history of
  every file the key comes from (`files`) and trusts nothing unless one of those commits gave that very key: with the
  manifest's history alone, a teammate's edit of the MCP file it names counted as the user's. `pauseCheck` reads
  the repositories and their catalogs itself (`reposAndCatalogs`): the first sync of a session runs before any apply, when
  `descs`, `catalogs` and `stateOf().paused` are empty, and a check over them found nothing to pause, so a start never asked.
- Polling intervals (`lib/polling.js`) clamp enabled delays to `[5, 10080]` minutes (well below Node's 32-bit
  `2147483647` ms signed timer limit) to prevent `TimeoutOverflowWarning` 1 ms hot loops, and setting `0` cancels both
  the periodic interval and any pending offline retry timer.
- OpenCode 2.6.7 plugin contracts (`opencode/`, verified by probes 2026-12-22):
  - The project's folder is `ctx.location.directory`; there is no `ctx.directory`, and `process.cwd()` is the server's, the same
    for every project (OpenCode 2.6.7). Read from the wrong place, a project's own commands and skills are not seen.
  - `ctx.command.transform` receives `{ add }` only (no `editor.list`), so built-in command names are read via
    `ctx.command.list()` outside the transform. A command's `execute(invocation)` return value is discarded; it must
    call `await ctx.session.prompt({ ...invocation.prompt, sessionID: invocation.sessionID, text, delivery: invocation.delivery })`.
  - Agents and MCP servers are registered from their OpenCode versions only: nothing is translated when OpenCode loads a plugin (requests 70, 73 and 75).
    `ctx.agent.transform` mutates `draft` in place inside `editor.update(id, draft => ...)`, with plural
    `draft.permissions` (`{ action, resource, effect }`). OpenCode appends user/project permissions after plugins, and
    `read * -> allow` needs the `.env` rules after it again (`*.env` and `*.env.*` ask, `*.env.example` allow).
  - `ctx.session.hook('context', ...)` pushes `{ type: 'text', text }` objects into `input.system`; plain strings are
    ignored.
  - `opencode.config.{agent,command,skill}` run after user plugins, so `editor.list()` inside transforms contains
    built-ins only (in 2.7.0 that of the skills has the user's and the project's too, see request 109); `opencode/collisions.js` scans OpenCode's discovery paths (project ancestors, global XDG/compat
    dirs, managed dir) at load time.
  - `ctx.rpc.register` validates every method `input`, `output`, `errors[type]`, and `events[name].schema` using
    Standard Schema (`'~standard' in schema`), collapses undeclared error types to `rpc.internal`, and `rpcCtx.error(code, message)`
    returns an `RpcError` instance rather than throwing: `opencode/rpc.js` attaches a zero-dependency Standard Schema
    pass-through (`ANY_SCHEMA`), declares `errors` as a `{ [type]: schema }` map (`validation`, `config_invalid`,
    `not_found`, `git_error`, `busy`), wraps events as `{ schema }`, and throws `rpcCtx.error(code, message)`.
  - Desktop GUI splits lifecycle into `app.js` (`plugin.defineApp`, once per Desktop process, owns startup/periodic sync
    timers) and `init.js` (`plugin.defineWindow`, once per window, Settings page/diff dialog/SSE reload). Both live
    self-contained under `opencode/gui/` with all mutable data outside the plugin folder so syncs never trigger
    re-approval. In `AddDialog` (`size: 'large'`), the body `ui.col` must set `w: 'full', h: 'full'` and `ui.diffView`
    must set `grow: 1, minH: 0, w: 'full'` plus `file` (with `Diff.FromFiles` created once per open and closed on
    dismiss), otherwise the diff viewport collapses empty.
  - Installing (2.6.7, probed 2026-12-27): `opencode plugin add` takes an npm or Git package only, not a tarball, and installs into
    `$XDG_CACHE_HOME/opencode/npm/<package>@<version or latest>/<time>/`. A copy in `plugins/` is loaded before it, and the npm one then fails with
    `Duplicate plugin ID: team-plugins`. `opencode plugin list` can say "No plugins found" right after the server starts: it
    doesn't wait for the plugins.
  - OpenCode Desktop without a window (2.6.7, macOS 27.3, 2026-12-23, `scripts/opencode-live-test.js`): it is a native app, so
    the background-only copy used for Cursor isn't enough: a native process can call `setActivationPolicy(.regular)`, and a
    probe that did took the focus in spite of `LSBackgroundOnly`. With `OPENCODE_DRIVE=<name>` the app draws off screen and
    runs without the window server, so `sandbox-exec` can refuse it (`com.apple.windowserver*`): no window is possible.
    It reads `$XDG_STATE_HOME/opencode-drive/instances/<name>.json` (`endpoints.ui`, `viewport`, `display`) and serves
    JSON-RPC over a WebSocket: `simulation.handshake`, `ui.snapshot`, `ui.click` (needs `target`, `x` and `y`), `ui.type`,
    `ui.press` (Command is `{ super: true }`), `ui.captureImage`. An error about the parameters has a null `id`. While a
    dialog is open, `ui.snapshot` lists only the dialog. The interface isn't documented: an update may change it.
  - `ctx.rpc.register`, `ctx.skill.transform`, `ctx.command.transform` and `ctx.session.hook` return Promises, all awaited:
    without it, `events` of the first one is undefined and `stateChanged` is never sent, and a registration that fails goes
    unseen. Events sent from a timer work too.
  - Server events reach windows (`init.js`) but never `app.js`, whatever the options of `Server.OnEvent` (`server: 'local'`,
    `'*'`, `allServers`, an empty prefix; probed 2026-12-23 in the sandboxed copy). So the sync after a fixed
    `team-plugins.json` starts in `opencode/index.js`. `app.js` asks for the state every `checkMs` (5 minutes) in every case,
    so that a first repository or a new interval is noticed. It restarts its sync timer only when `syncMs` changed (restarted at
    each question, a longer interval would never end), and an offline retry keeps its time for the same reason. Turning the
    interval off takes effect at once, as the server part refuses a timed sync then. `app.js` also has no `globalThis`.
  - The window can't load `lib/`: `require('../../lib/polling')` fails in `app.js` and `init.js` with `require path escapes
    script folder` (2.6.7, probed 2026-12-23). The server part sends what the window needs (`syncMs`, `checkMs`, each
    repository's `kind` and `text`).
  - Settings page: `ui.text` doesn't wrap by itself, whatever the type file says: it needs `wrap: true` and a box with a
    width (`w: 'full'`; in a row, a column with `grow: 1, minW: 0`), or a long path runs off the page.
  - Because OpenCode loads one server plugin instance per project directory in the same server process, RPC calls from
    Desktop Settings hit only one location; `opencode/index.js` registers every instance in a `globalThis` `Symbol.for`
    registry to fan out `check()` across all active project instances sharing `dataDir`, which reloads the kinds that differ for its
    project (emitting `command.updated` / `skill.updated` for every open tab without `/reload`), and `opencode/gui/init.js` also reloads
    open `Tabs.List()` directories on `rpc.team-plugins.stateChanged`. The event follows every publication (a sync status
    or a paused script may have changed), but the generation moves only when the items, a snapshot or what a
    project uses did. `check` notes it as loaded, or the `reload` that each window sends would load everything again. An instance
    counts a generation as loaded (`applied` in `opencode/index.js`) only when OpenCode took what it had to give, and stays
    registered when that fails, so its next reload tries again.
  - Each project has its own choices (request 99), in `setup.json`, and one publication. Pauses and snapshots are decided on the union
    of what the default and the projects tick: there is one accepted version on the computer. The union is never what one project gets:
    `resolved.json` lists its items once and, for the default and each project, the positions it uses (and the choices for the local
    clones, which each session reads itself). A session takes its setup before it reads a file, so a file of another project's item that
    can't be read fails nothing here. A repository that can't be read keeps its previous items, chosen for each setup by the same
    `selectionOf`, on a small catalog made of those items.
  - A change names the project that its window showed, and the instance refuses a missing or another one. The window's location can
    have changed since it drew the box, and the Settings page asks from the home folder: without the check, a click could write the
    choices of a folder that nobody looked at.
  - The Settings page stands beside no project, so it says nothing of loading, connections, refusals or name collisions: the home
    folder's answers would be read as the project's. It shows the default's ticks, without boxes, and all paused items.
  - Each version of a plugin has its own folder (`opencode/snapshots.js`, `snapshots/<repository key>/<plugin folder>/<id>/`), never written to once published, and replacing `resolved.json` is the whole
    publication. Files changed in place, even with an undo, let a CLI session, which takes no lock, read a new text through
    the old list: a rule made manual went to the model at every message. A failure or a kill before that step leaves only a
    folder that nothing names, removed by the next publication. Per plugin and not per repository: a tick in one project adds a plugin
    for everybody, and a folder for the whole repository would give every other project new paths, restarting its servers. The
    plugins of a repository are built under one checkout lock, and if one fails the repository keeps all it had. Losing power is not covered: nothing is flushed to disk.
  - A snapshot is compared with its expected content at every publication, not trusted by its id: an agent or a script can
    write to it. One that differs is replaced, never repaired in place.
  - A replaced snapshot stays 7 days (`retired` in `resolved.json`), and the latest one of a plugin always: a chat, and
    every new chat of a running CLI process, keeps the skill paths it was given. A removed repository leaves none.
  - `loadActiveFromResolved` reads the list and all files again when one can't be read, as its snapshot may just have been
    removed. If that doesn't help it skips that whole repository and loads the others. Desktop shows it in the settings page.
    A CLI session writes `load-errors.log`: a server plugin has no way to show a message, and what it prints goes nowhere
    (OpenCode 2.6.7, probed 2026-12-23).
  - A new snapshot folder can bring a permission prompt back: "always allow" is saved for one folder and one project. Only
    for users whose own rule asks about `external_directory`, as the default allows everything, and a rule added by a plugin
    comes before theirs and loses (OpenCode 2.6.7's CLI, probed 2026-12-23 with a fake model). The README gives the rule.
  - What `resolved.json` says of an item is read from the finished snapshot, never from the clone: a paused file (a command
    with the executable bit counts as a script) isn't there, or is the version accepted before. One such item listed from
    the clone made sessions skip its whole repository. HEAD is read before the catalog, as another project's instance can
    sync the clone at any moment.
  - The catalog readers take a file they can't read for a missing one: right for a view, but a publication would drop that
    item from every session without an error. It reads the clone, the finished snapshot, `resolved.json` and the list of
    snapshots with `readStrictly` (`lib/strictRead.js`), which tries again, then throws: the repository keeps its previous
    snapshot, or nothing is published. Outside it `noteReadError` does nothing, so Cursor's behaviour is unchanged.
  - A damaged `resolved.json` keeps every snapshot, 7 more days. Cleanup enters no link.
  - A source folder or file that can't be read stops its repository's build: treated as empty, it made the snapshot lose its
    accepted files.
  - Pauses are decided on the commit, snapshots are built from the working tree: `withTreeNames` matches their plugins by folder,
    or a rename that isn't committed would copy a script that is still paused.
  - Why a repository keeps its previous snapshot is published in `resolved.json` (`errors`), and a sync result in the state file
    wins over an instance's own older one: each project has its own instance, and any of them may do the work.
  - `opencode/config.js` finds the place of a JSON error itself: the message of `JSON.parse` quotes the text around the error,
    which can be part of a password in a URL.
  - A setting of a wrong type makes the whole `team-plugins.json` invalid (`settingsError`, request 82). 0.1.0 read it as its default: an
    `excluded` that was a text turned an excluded MCP server on, and an `enabled` that was an object unloaded everything. The message
    names the place, never the value. The choices are in `setup.json` since request 99, with the same rule: a damaged one stops syncs,
    publications and changes, and is never read as empty.
  - Credentials in a URL make it invalid too, instead of stopping that repository alone: with one rule there is no second kind of
    error, and no save rewrites a file that holds a password. A user name alone counts, as a token is often pasted there
    (`hasCredentials`). `localRepositories` is checked as well: its rows show the path as written. Correcting the URL keeps the clone,
    whose key ignores credentials, and the next sync changes its `origin`. Cursor's settings are unchanged. Not covered: a token in the
    path or the query of a URL.
  - A save through a symbolic link replaces the link's target, with the lock beside that target, so all links to it share one. Refusing
    the save was considered: it needs a check before every action, and people who keep their settings in another folder couldn't
    tick anything. A link to nothing, the file's or a folder's above it, is invalid: as a missing file it would mean the defaults, and unload everything.
  - `toggleItem` accepts the items turned on inside the lock of `setup.json`: a file that can't be saved has accepted nothing. What
    another project has on already isn't turned on, so it isn't accepted.
  - `opencode/snapshots.js` copies uncommitted edits of a clone, scripts included: they are the user's own work, never paused,
    as in Cursor (request 60). A held script takes nothing from the clone.
  - A clone that can't be read (`evaluatePauses`, `readErrors`), or that is gone although it has published items, keeps its
    previous items and snapshots; only its row shows the error. Which of them stay is decided from what is ticked, on a catalog of
    the previous items: the new catalog may no longer have an item that the kept snapshot still has.
  - What is active is worked out in one place, `opencode/effective.js`, for one repository at a time: the publication gives it the
    plugins of the finished snapshot, inside `readStrictly`, and `getState` those of the clone, so that a paused item keeps its row.
    The order of the repositories is the one the callers go through them in, and items kept from an earlier publication are
    already in order: nothing is sorted a second time.
  - `getState` tells three things apart for each item: `selected` (the project's tick), `published` (in the current generation; not
    yet when its repository can't be read) and `loaded` (this project gave it to OpenCode). `loaded` is noted by each transform of
    `opencode/index.js`, not read from the list: a reload can fail for the commands after the skills were taken. So is `refused`.
    Items that OpenCode can't load have the three too: a rule that is no longer always applied still runs while its new version
    can't be published. Published and loaded items are matched by `repoKey` as well as id: two repositories can have the same name,
    and the second takes over the ids of the first when that one goes away.
  - OpenCode ticks with `tickProject` (`lib/setup.js`), Cursor's own steps: ticking every item of a plugin one by one doesn't tick
    the plugin, or its future items would come on by themselves.
  - Several projects open at once (OpenCode 2.6.7, `scripts/opencode-live-test.js`, 2026-12-23): all say the same and have loaded the
    same less than 80 ms after the start of a tick or an accept in one of them, and less than 300 ms after that of a sync (local
    repository). They show the change within 20 ms of each other, and one tick reloads each of them once (when every project had
    the same ticks: since request 99 only those whose list differs). To see that a
    project has loaded a new version, compare the `path` that `/api/skill` gives with the published one: the generation in its state
    comes from the shared list, and a script stops being paused before it is published. The one difference is
    during a sync: the project that syncs says "syncing", the others keep the last result ("ok") until it ends. The settings page
    doesn't show it, as it names no project and always asks the app's own location (the home folder, not the project on screen).
    That is why each project keeps its own manager: sharing one would only fix that status, and it would have to outlive the
    project that made it and never serve two versions of the plugin (74-opencode-shared-manager.md, closed).
  - Whose server it is (2.6.7, macOS, probed 2026-12-27 in the sandboxed copy): `opencode` and `opencode run` use the background server that Desktop uses,
    in the same process, so a tick reaches them as it reaches another project. Only `--standalone` and `opencode serve` have a server of their own,
    where nothing calls RPC: they keep the list they read at the start. The server has the environment of who started it, and outlives the app. Desktop
    gives it that of a login shell (`.zprofile` and `.zshrc` were read, though the app had neither variable); started or restarted from a terminal, it has
    that terminal's, also with Desktop open.
  - A plugin's RPC isn't there at once in a project that was just opened: the first calls answer `rpc.unavailable`.
  - Command line (2.6.7, probed 2026-12-23): `opencode-cli run` sends `/name` to the model as plain text, it runs no command. The
    API does (`POST /api/session/<id>/command`, `{ name, text }`), and `run --server` takes the password in `OPENCODE_PASSWORD`. A
    request names its project with `?location[directory]=`. An `@ai-sdk/openai-compatible` provider on `localhost` needs no network.
  - The tree (`opencode/gui/tree.js`, drawn by `init.js`; OpenCode 2.6.7, request 72, 2026-12-23):
    - An item that can't load has a checkbox only when it is ticked and a version from before is published or loaded (the user's decision). On every ticked
      one, a plugin ticked as a whole would show ticked hooks that never run.
    - A plugin's box shows the choice of the project, else of its preset (`whole`, `checked` and `indeterminate` in `getState`), never what its
      items add up to: with every item ticked one by one, future items stay off. "2/3" counts the items that can load, but a
      left-out item that can't load makes a dash too.
    - Only `loaded` says what runs: a published item can be shadowed by the project's own. Why a published item isn't
      loaded comes from the project's own load (`shadowed`): the winner can be in a previous snapshot only. Any other collision is
      worked out from what is ticked in the clones, so a loaded item can have one, while the winner isn't published. `held`: the
      item's own file is a script that isn't accepted, and no sync
      publishes it before it is. In an unticked skill such a script isn't listed as paused: `heldSkill`.
    - No action is refused in the window because of `configError`: one place can hold an old answer. The server refuses, with a message.
    - The panel asks `getState` for its session's folder and the settings page for the app's own location, as `loaded` and name
      collisions differ. Each location's answer is only marked stale when something changes, and read again when it is
      drawn: a panel that isn't on screen costs nothing, and a change that comes during a read isn't lost.
    - The panel of a project that was just opened gets `rpc.unavailable` first: it asks again every 500 ms, 20 times, before it
      shows an error.
    - The rows above what becomes marked (new, updated, a warning, or a paused script) are unfolded, as `PluginTree` does in Cursor
      (`markedRows`, `openMarked`): one that the user closed stays closed until something else is marked below it. The settings
      page and the panel share their folds, so a mark that one already shows isn't new in the other. No scroll to it: the
      interface only scrolls lists of its own.
    - `Tabs.List()` still says which tab is active while the settings cover it. `Tabs.Focus` leaves the settings, and
      `Layout.OpenPanel` then works; on an unsent chat there is no `sessionId` and nothing would open.
    - Only `ui.frame` has `onContextMenu`, `keys` and `focusGroup`. With `focusGroup`, Up and Down go from row to row, and Tab goes
      to the checkbox and the buttons, also those that `revealOnHover` hides. `ui.checkbox` keeps the room of an empty `text`:
      it has a width of 16.
    - In the automation interface, `ui.focus` presses the element, `ui.state` gives places and the focus, `ui.mouse` is the one that
      hovers and right-clicks, and a menu's elements are replaced a moment after it opens: a click on the first ones only closes it.
  - Local clones (request 78):
    - A session reads a clone itself, at load: `resolved.json` lists its folder and ticks (`local`), not its items. Listed like
      those of a managed repository, a renamed skill would be a missing file that skips the whole repository in every command-line
      session until Desktop publishes again; reading `team-plugins.json` instead would lose the clones while it is invalid.
    - What an item is and what it says come from one read of its file (`keepText` in `readCatalog`). With two, a rule made
      manual in between was still loaded, with its new text, and nothing corrects that in a command-line session.
    - A link in a plugin fails the whole clone (`linkOnDisk`): read in place, it has no snapshot to fall back on. Its catalog is
      still read for its name, so that it keeps replacing the managed repository of the same name.
    - A clone inside the plugin's storage pauses all updates (`openConfig`): git and the cleanups work there. The folder is noted
      in `user-folders.json` before anything else, as taking its line out wouldn't protect it from the next cleanup. Real paths are
      compared, as the storage folder may be a link; links that someone makes inside the storage aren't handled.
    - `fs.watch(folder, { recursive: true })` in the server part (Bun 1.4.4, OpenCode 2.6.7, macOS, probed 2026-12-23) reports a
      write, a rename over a file, a new nested folder and a write in it within about 50 ms, and still does after the folder was
      moved away and back. It also reports neighbours whose name starts the same way, so an event only means "look again".
      On a busy Mac an edit made just after the start can go unreported (up to 3 in 24 while the suite ran), so the clones are
      checked once more 2 seconds after a watcher starts. Linux and Windows weren't probed: **Sync now** makes the same check.
    - A checkout that another process holds no longer stops a publication: that repository keeps what it had and is published
      again every 5 seconds. A repository that seems to have no active plugin any more is checked again under its lock, as a
      catalog read during a checkout can list nothing without an error.
  - The watchers of the local clones are one per folder for the whole process (`opencode/index.js`, on `globalThis` as the
    instance registry): each project has its own instance, and one watcher each made one edit check every project several times,
    and left those of the other projects open when a clone was removed. Only a call that manages plugins starts them; `reload` and
    `check` close those of folders that left the published list; the last project that used them closes them. The `reload` and
    `check` of one project run one after the other, or an earlier one would clear `behind` after a later one failed.
  - What a project gave to OpenCode (request 84, probes with OpenCode 2.6.7, 2026-12-27; `given` in `opencode/index.js`):
    - OpenCode runs the first transforms after `setup` returned, and all of them again by itself when a skill of the project or a settings file
      changes: MCP twice, then skills, commands and agents, over about 100 ms. Each reads the clones again. An edit that came between two of them was
      lost, even to **Sync now**, as the next check compared two readings of the new text. So each kind is compared with what its own
      transform last had. Ids and the generation don't change with an edit: the texts, paths, permissions and order are compared.
    - Only the kinds that differ are reloaded. A rule is read at each message: its edit reloads nothing and only tells the windows.
    - `asked` keeps a check from asking again for a list whose reload is still to run its transform: the MCP reload isn't awaited.
    - **An error that leaves a transform ends every later reload of the project, of every kind**, until OpenCode restarts. `reload()` still resolves, and
      nothing is logged. So each item is given in a `try`. An agent whose `update` threw stays in the editor, half made: it is removed. When
      the second transform can't put the rules of an agent last, its messages fail.
    - `editor.set` and `editor.add` only check the shape, so the same entry is refused each time. A manual sync still gives it again (the user's
      decision), in case a later OpenCode refuses for a passing reason; at each check it would be a reload for nothing.
  - `Dialog.PromptAsync` resolves with text when submitted (`''` when blank) and `null` or `undefined` when cancelled.
  - Update marks and the message (OpenCode 2.6.7, request 76, probed 2026-12-25):
    - Colors follow Cursor's: new green, updated yellow, paused blue, on the name and the letter. Cursor takes the first two from the git colors
      of the theme; OpenCode's theme has none, so `status-success`, `status-warning` and `status-info` stand for them. A
      warning is yellow too, on the detail only, as Cursor has it on the icon only.
    - Files and changes open in a dialog, for reading only. `Workspace.OpenFile` and `Workspace.OpenDocument` take files of a session's folder
      (the second fails with `no session is open` on the settings page), and team files are outside every project. `ui.code` shows
      a text, `Diff.FromFiles` any two versions of several files. `ui.diffView` is blank when each drawing makes a new document: keep one.
    - A click on a marked row opens its changes, where Cursor opens the file: there the diff of a new item is its whole text, and
      a dialog has no second tab to compare with. Which versions are compared is `seenPairs` and `lastChangePairs`, shared with Cursor.
      The item is marked as seen after the dialog opened, with the commit it showed.
    - A toast from `app.js` shows, but its button fails (`function belongs to a previous VM`), and `app.js` has no `Layout`. So
      `app.js` sets a `Store.Memory` value and a window shows the toast. `ctx.FocusChanged` tells a window that it gained the focus: that one
      shows it at once, any other after 300 ms if nobody did, so a window that is gone never keeps a message from showing.
      A toast closes after about 5 s whatever its `duration`, unless it is `persistent`. The message is: timed updates come while nobody looks,
      and at the first real try it was gone before it was seen. Each window closes its own when the next one comes.
    - No notice is stored: the banner is worked out from the marks. The sync that the server part starts after a fixed
      `team-plugins.json` has no message, only marks: `app.js` doesn't see its answer.
    - `markSeen` takes the commit that was on screen, or an update that came meanwhile would be marked as seen without a look.
      `readSummary` takes the commit that the catalog was read at (`expectedHead`): another project's instance can move the clone
      in between, and a first record made from the old catalog would mark the rest as new.
    - A local clone without its own `.git` has no marks, unlike in Cursor: only a `.git` in the folder tells the watcher that a commit came.
    - An event in a clone's `.git` has its commit compared (`headOf`), whatever file it names. Waiting for the event of `logs/HEAD` worked on macOS and
      Linux but not on Windows (CI run 51847740658), probably because
      a commit writes many files at once: Windows then gives an event with no name. A
      pull that changes no loaded item would else leave the old marks on screen. A worktree's `.git` is a file: there, marks follow at the next change.
    - Git in a local clone runs with `GIT_NO_LAZY_FETCH` (`readOnlyGit`), or reading the history of a partial clone downloads it. Without its
      history a repository has no marks: the user's own commits would have some. `git log` has `--no-show-signature`, or a
      `log.showSignature` in the user's settings runs their `gpg.program` on up to 1000 commits.
    - `getState` reads marks with `prompt`: it takes the lock of `seen/` only to record something, and gives up soon. A lock left by a killed
      OpenCode counts as held for 10 minutes, and each opening of the page waited 5 s for it. Marks that can't be read now stay as they were:
      a row that loses its mark and gets it back would open again.
    - An item of a local clone that isn't recorded, and whose file has an uncommitted edit, isn't marked: that edit may be why it loads.
    - A branch switched by hand in a local clone is compared with the old one, as in Cursor: nothing tells it from a pull.
    - A script outside a skill's folder isn't an item: in a local clone, where nothing is paused, nothing says that a pull changed it.
  - `opencode/manager.js` passes `kinds: ['script', 'agent', 'openCodeServer']` to `lib/pausing.js` and keeps `lib/selection.js`
    on the full catalog. `openCodeServer` is a kind of its own, not Cursor's `mcp`, so that a record written before servers
    loaded has accepted none of them.
  - Team MCP servers (request 75, probes with OpenCode 2.6.7):
    - `ctx.mcp.reload()` isn't awaited: it lasts until every new server has started or failed (12 s for two slow ones, 30 s for
      one that hangs), and a tick or a sync would wait with it. Its transform runs at once all the same, also while an earlier reload waits.
    - OpenCode expands no variable in a server that a plugin gives, so the entry point does, in memory. Neither an expanded value
      nor OpenCode's `status.error` (or a reload's error) is stored, answered or logged: they hold the command line.
    - The editor of the transform is built again at each run, with the user's and the project's servers in it: a name that
      `editor.get` knows is left alone.
    - A paused server is left out of the publication, after the items were read from the snapshot: the snapshot keeps the
      commit's `opencode/mcp.json`, which also holds the other servers. So a paused one has no earlier version that runs.
      The file is left out of the scripts, or an executable one would be held at an older version.
    - `snapshots.js` passes over `__pycache__` when it checks a snapshot: a Python server writes one next to its script, and
      each sync would make a new folder and restart it. Any other added file still makes a new snapshot.
    - A change in a plugin makes a new folder for it, so every server that runs from it restarts. Another plugin of the repository
      doesn't count. Each server is asked with the choices of the project it runs in. An automatic update asks first,
      only for connected servers: nothing is lost with one that failed or is off. Whether a server stays is read from the
      whole code of the incoming commit: it also goes when its Cursor server or its plugin does, or when the ticks don't
      reach it any more.
    - A change of `marketplace.json` alone can move a plugin's folder, or rename it, so the merged catalog is made as the
      publication would (`mergedWith`) for the clone's commit and for what the update would give. Commits are compared, not
      the files of the clone: an edit made by hand there isn't a change of the team, and would make every update ask. It asks a
      little too often (a script that will be held, a folder that moves with the same files): knowing better means building
      the snapshot before the update is installed.
    - A switch is checked once the target branch is fetched, as only then is there a commit to look at. A branch named in the
      settings is the user's choice and never asks; a change of the server's default isn't, and can't be told from a return to
      the default written by hand without storing more.
    - A recent sync counts only when the clone is on the wanted branch (OpenCode only). One that waited doesn't count: it may
      be about a branch that isn't wanted any more.
    - Gaps kept, as closing them costs a new state or a check of every repository (`docs/development.md`, **Known limits**):
      which of two accepted servers of one name comes first isn't compared (only entries are); what was added by hand in a
      clone is in no commit, so losing and regaining it goes unseen; `snapshots.js` repairs a snapshot that has an added file,
      whatever the sync decided; only the servers of the updated repository are checked, not what its new name does to
      another one; the comparison keeps the present name, so a leftover tick that the new one matches goes unseen; and a default branch that the server no longer has is never fetched, so there is nothing to switch to.
    - The transform tells the windows when what OpenCode took has changed: it can run after they asked, as nothing waits for it.
    - States of the servers (request 86, probes with OpenCode 2.6.7). `mcp.status.changed` reaches the instances of **all** projects,
      each with `location.directory` spelled as in `ctx.location.directory` (also through a link): an instance keeps its own. One
      start gives two or three events, so they are gathered. A window's `getState` is never the baseline of what was told, as other
      windows didn't see it; one that differs from it has the next look tell them, or a row stays on `starting` when a new try
      ends in the same failure.
    - `ctx.mcp` can't connect a server, and `reload()` alone doesn't try a failed one again, also once its cause is repaired. One
      that a reload leaves out and the next gives again is started, in about 50 ms, with neither awaited; the others keep their
      processes. The transform leaves it out and asks for the second reload itself, as nothing says when a reload runs it. Only the
      project that does it changes, so **Try again** goes to each. A server turned off in Desktop would come back on: it isn't offered.
    - A server that hangs is `pending` for 30 s (remote) to 37 s (local), then `failed`.
    - `status.error` holds the whole command line (a program that isn't found or can't run), the program's stderr (one that
      ended) or the body of the answer (HTTP 404 and 500): `opencode/connection.js` sorts it into fixed words and numbers.
  - Team agents (request 73, probes with OpenCode 2.6.7):
    - An agent given by `ctx.agent.transform` doesn't get what OpenCode does to an agent file, so `opencode/agents.js` does it: `~` and `$HOME` in paths
      (or a deny of `~/...` would do nothing), two renamed actions, and the order of the rules.
    - OpenCode adds the user's global `permissions` after the plugins' transforms, and the last matching rule wins: with a global `shell: allow`, a
      read-only team agent ran a command. A second transform, registered from the first `session.hook('context')`, adds the team's rules again after them.
      A timer isn't reliable (0 ms is too early, 1 s too late). When it can't be registered, the hook throws for a team agent: OpenCode then fails that
      message before the agent's request to the model (probe), and the next message tries again. Other agents go on.
    - OpenCode's browser part ends every list with `browser * deny` and `skill browser deny`: they stay last, or `* allow` gives the browser back.
    - The rule that opens the team's own files is decided again in the second transform, or it would reopen what a global `external_directory: deny` closed.
      It is added only where a rule that covers the whole folder asks, and not when a deny for a part of the folder would come before it. A folder with `*`, `?`
      or, outside Windows, `\` in its name gets none: OpenCode has no escape for them, and the rule would open other folders.
    - `editor.update` on a name that exists merges the two agents, permissions included: a taken name is left alone.
    - An agent is accepted as a whole file, like a script: any change by a teammate waits (the user's decision). A key made of the permissions
      alone was tried: it let a new text, or an agent that was disabled, run without a question, and needed the object id beside it. The file's path is in
      the key: a text accepted for one agent says nothing of another.
    - Of an agent only the last accepted version counts, unlike a script, whose accepted versions all stay: a revert, or another branch, that brings an
      older one back asks again (the user's decision). Accepting a key removes the others of the same file, which is why the file comes first in the key.
    - An agent that an installed commit doesn't have, or that OpenCode can't read there, loses its approval (`endingVersions`), as the user decided. Nothing is stored
      for it: the accepted keys whose file isn't among the commit's agents go. One deleted and added again between two updates is never seen gone.
      Whose change it is counts the history of Cursor's file too: a teammate who deletes and restores that one alone has changed the agent.
    - An OpenCode version has exactly the name of its agent (`spellingError`) and isn't executable, or it is an error and never runs. Finding it by a name that
      some disk takes for the same was tried: a case-sensitive disk can hold both files, and one was read for the other. An executable one would be a script
      too, with an approval of its own. So the pauses leave every file of `opencode/agents/` out of the scripts, and a snapshot gets only the accepted ones.
    - Held files are looked up with `keyOfDisk`: macOS takes an `é` written as one character and one written as two for the same name, and
      spells the folder as the first that came: a paused agent got through under the other spelling.
    - `agent` isn't in `ALL_KINDS` (`lib/pausing.js`), which Cursor uses: Cursor runs its own agent files and pauses none.
- OpenCode project scope (requests 99–104, OpenCode Desktop and bundled CLI 2.7.0, macOS). A throwaway copy of
  the plugin in the sandbox of `scripts/opencode-live-test.js` logged a distinct setup identifier per instance,
  the editor arguments and the session IDs in the context hook. A test switch in one directory added a skill
  in that instance's transform and called `ctx.skill.reload()`. A local fake model recorded the messages.
  - Settings reached the home directory. A and B had separate instances. The skill, command, agent and MCP
    transforms each received one editor argument without a session ID. The context hook did receive one.
    Two different `run --server` chats in A reached the same instance and both sent the skill description to
    the model. Neither sent its body. B sent neither. The skill list changed in A alone and reverted on removal.
    A session-specific UI control therefore can't promise session-specific registration of a set of tools.
  - With the skill on again, killing the isolated Desktop process left its server running. Another CLI chat on
    that server in A still sent the description. Closing a window is an unreliable boundary for temporary tools.
  - A test `ctx.AddComposerPill` in the window half, using the existing plugin manifest, showed as a button.
    Clicking it opened its menu. Opening another project's chat changed both `sessionId` and `directory`
    passed to `show`. The installed `opencode.d.ts` requires a synchronous answer. Use already computed state
    for that directory and obtain changes outside rendering. This probe did not measure older Desktop versions,
    normal idle disposal or a specific time after which an instance goes away.
  - Second probe (2.7.0, macOS, 2026-12-30), same method:
    - `ctx.location.directory` keeps the spelling it was asked with: a link and another case each got an instance of their own.
      `ctx.location.project.directory` was the real folder for both, the root for a git subfolder, and each worktree's own
      folder (`canonical` is the main checkout). A subfolder outside git is its own project. `opencode run` in a link used the real folder's.
    - The same holds outside Git and in a repository without a commit (link, other case, final `/`). `project.id` is shared by the
      worktrees of a repository, so only `project.directory` tells them apart. Settings has the home folder for both. The `location` object
      can't be sent in an RPC answer (`Server failed to encode its response`): texts only.
    - Each instance runs its own copy of `index.js`, and all share the modules it requires. With 32 servers in 16 instances, a reload
      that changed one server restarted that one alone.
    - `opencode service restart` with Desktop open: same address, another process, and Desktop sets the plugin up again by itself.
    - OpenCode cleans up by calling the function that `setup` returned, and waits for it. An object with `dispose` is ignored: up to 0.1.1
      the plugin returned one, so an ended instance stayed in the registry with its timers, its subscription and its use of the watchers, and
      reloaded at each tick (8 instances for 2 folders after three location reloads; OpenCode sends no `skill.updated` for those). `setup` now returns the function. A reload, a check or a
      sync can be under way then: each looks at `ended` before it asks OpenCode for anything, tells the windows or follows something. A
      sync still publishes, as that is for every project, and an open project tells the windows. A message of a team agent whose rules
      can't be put last any more fails, rather than go without them.
    - `POST /api/location/reload` for one project set up those of all projects again. A changed `opencode.json` or project skill
      didn't. After the server was killed, Desktop started another and the plugin was set up again.
    - Replacing the files of an unpacked plugin set it up again with the new `index.js` and the old modules it requires, also after a
      location reload. With Desktop restarted and the server left running, the window was new and the server old.
    - The released 0.1.1 takes a `resolved.json` of another version for a damaged one and publishes its own over it. It drops
      a field it doesn't know, and deletes every snapshot that its own list doesn't name.
    - The text of the rules and the skill list is in every request to the model, also after a tool call, but not in the one for the title.
      In an open chat a rule goes at the next message, while the skill list stays and a `<system-update>` message names what changed.
      A description of 3,500 characters wasn't cut. `editor.add` takes `autoinvoke: false`, which keeps a skill out of that list;
      OpenCode sets it itself for a skill file with `disable-model-invocation: true`, or `opencode/autoinvoke: false` below `metadata:`, which
      wins. A team skill goes through `editor.add`, so the plugin reads both (`isHidden` in `opencode/skills.js`), with the values that OpenCode
      takes: `true`, `yes`, `on`, `1` and `false`, `no`, `off`, `0`, in any case, also quoted (2.7.0, request 109). With `alwaysApply: true` as well, Cursor puts the
      skill in every chat; OpenCode has no such skill, and it is hidden there.
    - Skills (2.7.0, request 109): the ID is the folder's name and `name:` a label. Permissions and `@` take the ID only, and the model is given both.
      `editor.add` with an ID that is there replaces that skill without an error, also the user's: `resolveCollisions` is what protects it. So
      `namesFromList` takes the IDs of skills and not their labels, and the user's names are looked up before OpenCode's own, whose list has both.
      `withContent` works the ID out from the item's path, as a list published by 1.2.0 or older holds the `name:`.
    - A composer pill's `show` is called on `Refresh()`, a change of chat, a reconnection and any activity of the plugin (a timer,
      an answer), and not in 5 idle seconds. In an unsent chat it gets a `directory` and an empty `sessionId`. OpenCode opens such
      a chat in the home folder. The pill shows in a window of 420 points; a panel without a `mobile` view goes below 768.
- Personal presets in OpenCode (request 100, probes of 2.7.0):
  - The rules are Cursor's, but it can't load every item, so `lib/personal.js` and `lib/presetActions.js` take `usable`. Cursor's
    preview and counts were wrong there: a Cursor server and hooks were said to be turned on, 7 items counted where 2 load, and a
    finite copy wrote all 7. An unusable item gets no box, and the editor writes no exclusion for one that it didn't show. One that
    was ticked by itself is kept by a save: it is the user's choice.
  - A question (`Dialog.PromptAsync`, `SelectAsync`) opens over a dialog of ours and leaves it open. A confirmation can't hold the
    preview: 60 servers made it 836 points high, its buttons out of sight in a window of 600. So the last look is a view of our
    dialog, whose list scrolls and whose buttons don't. 600 boxes with a filter took 30 ms.
  - `SelectAsync` suits the picker (groups, a second line, search). A click on an entry answers at once. It shows about four
    entries at a time, so it holds presets only: what a project can do with its setup are buttons of the panel's row.
  - An RPC answer with an `undefined` value is refused by the server (`Server failed to encode its response`), after the change was made.
  - What is shown is what is saved: the preview gives a token of the change and of the view, and both are worked out again under
    the lock. A tick of another project changes neither.
  - A preset switch accepts no code, unlike a tick: the user chose a list of names, and read no file.
- My setup in the panel (request 101, `opencode/setupView.js`, `opencode/gui/setupRows.js`; probes of 2.7.0):
  - Active items come from what the project gave to OpenCode, not from the catalog: with a repository that keeps its previous version, a
    skill deleted by its team still ran and had no row (3 items ran, 2 shown). Each given item is mapped to its id of now one by one, so a
    renamed repository keeps its box.
  - Until OpenCode took every kind once (`delivered`), the count is unknown, never 0. All four kinds were taken within 50 ms of the start and
    the first question came after 400 ms, but nothing promises that order.
  - `Layout.Focus` on a row out of sight gives it the focus and leaves the list where it is. `ui.virtualList` with `scrollToIndex` scrolls to
    it, also inside the panel's own scroll (`scrollY: false`) and twice to the same row once `scrollToIndex` was dropped between. Focus works 80 ms
    later. Rows are drawn again only when `version` differs. `renderRow` is
    asked for a row at any time, and a node built outside it shows as "a node from an earlier render can't be reused". The keyboard reaches rows that weren't drawn.
  - `Layout.Focus` is called only for what the user just did (Reveal, Undo): on a refresh it would take the keyboard from the chat.
  - An untick keeps the focus by itself: OpenCode gives it to the next row. A change of chat draws the new folder's own state at once, so another
    project's choices don't flash.
  - A window narrower than 768 points offers only panels with a `mobile` view (a tab, or an entry of **More…** with `kind: 'menu'`).
  - Undo lives in the server part's memory, one per project, with the raw project entry from before. It is offered only while the project's
    setup is what the untick left, so every other change ends it without being told.
- Temporary additions (request 102, OpenCode 2.7.0): a location reload ended all instances within 20 ms, then recreated them about 130 ms
  later. They share the server's `globalThis`, so a store keyed by data folder survives this gap. Cmd+Q left the server running, and an
  open project stayed loaded through four idle minutes. The store is scoped to the process and each entry owns its publication result, so
  a result written after removal belongs to a detached record. That lets Clear unload while a sync is still in progress.
  - The native picker showed four rows. The plugin's virtual list held 600 choices, opened in 25 ms and filtered in 10 ms, with 11 rows
    visible at 1,100 points. Tab moves from the filter to the rows and Enter chooses.
  - OpenCode reads the project's lasting items before the additions, which gives them priority when names collide. A separate server
    sharing the data folder has only its own in-memory additions, so ticks there guard only the temporary uses known to that process.
- Current setup (request 103, OpenCode 2.7.0, probed 2026-12-30):
  - A request holds, for each skill that the model is offered, 85 characters, its name twice and its description, unescaped; the text
    of the rules; and a line `- <name>: <description>` for each agent of mode `subagent` or `all`, in the `subagent` tool. So
    `opencode/cost.js` doesn't use `itemContext` of `lib/context.js`, which is what Cursor sends; only its sums.
  - A changed agent or script that waits for a review is loaded in its last accepted version when it is turned on, so the estimate of a
    change takes the items as a publication would have them (`asPublished` of `opencode/manager.js`), not as the clone has them. The
    estimates of the preset lists stay those of the clone.
  - The estimate is added to a view after its token: what is loaded can change between the look and the save.
  - The composer pill has at most 300 points and cuts the end, so the name is cut at 18 characters (Cursor: 24). Its menu has no
    heading or second line of its own, so the rows are drawn frames.
  - Nothing closes the menu but a dialog: for the panel and the settings an empty dialog of ours is opened and closed at once. After a
    dialog of a plugin is closed the focus is nowhere until `Composer.Focus()`.
  - A command can't open the menu, so it shows the same rows in a dialog. A chat that wasn't sent and has no project reports the home
    folder.
  - `show` of the pill is synchronous: it asks only for a folder whose state is stale, so it doesn't loop.
- First use (request 104, `opencode/setupView.js`, `opencode/gui/setupRows.js`, `opencode/gui/init.js`):
  - `start` isn't stored: what the project has says it at each question, so nothing has to be kept in step or upgraded. A tick that
    is unticked through Catalog stays as the project's own exclusion, as in Cursor: that is a customization, and the usual rows stay.
  - Without a repository the panel has no Catalog, which could only say that it is empty. Customizations, temporary additions and
    what still runs keep their rows: they are the project's, and it must be able to remove them.
  - An address with a mistake is kept, as a sign-in that git can't do yet fails the same way: after it, **Sync now** is enough. So
    the message says that the repository was added and can't be used yet, with the reason, and offers no team preset. The reason is that
    of its row: git can clone a repository that can't be read or whose name is taken, and a conflict's result has no message.
- One design for the panel and the settings page (request 110, OpenCode Desktop 2.7.0, probed 2027-01-02):
  - `frame` with `wrap: true` doesn't help a row in a narrow panel: the text ran under the button. A row is put on several lines instead, by the width
    that `PanelProps.width` gives. The settings page is given no width, so it goes by `Layout.Narrow()`. A `gap` also parts the lines that wrap.
  - `rowsToOpen` (`opencode/marks.js`) goes by the `depth` of the rows of `treeRows`. Headings and lines are added around those rows, in `setupRows.js`.
  - The tint of **Needs attention** is a pinned box behind each row, at half its strength in a dark theme, so that the row keeps its hover color.
  - A menu opened with `anchorKey` drops from its button, and gives it the focus back when it is dismissed. An icon name that doesn't exist
    draws a folder, without an error.
  - An action can take away the button that had the focus, and the focus is then nowhere. `landing` in `init.js` keeps the row and the order of the rows
    from before, and uses them once the new state is drawn. Only what the user did sets it, and not while they are in the chat.
  - A repository's `cause` and `again` come from its last sync, apart from its state, which a running sync replaces: the row of **Needs attention** would
    go and come back with each sync.
    A button that became an entry of the row's menu counts as gone: **Sync again** does once the sync works.
    The settings page can be open over any panel, so a panel that is drawn meanwhile only forgets the row that another project's panel looks for.
  - **Clear all** sends the ids that were shown: another window can have added one meanwhile. Each addition has an id of its own (`additions.js`), as
    that window can also have removed one and added the same thing again. `currentId` says what it was made from.
  - Two plugins of a repository can choose one displayed name. `mergeCatalogs` then adds the folder name to it, so every row, picker and message of both
    editors has its own, and no view needs a rule for it.
- Cursor's `workspace.name` is the folder's name, `team (Workspace)` for a workspace file and undefined without a folder (probe of 3.36.19), so
  `scopeName` (`lib/setupTree.js`) works it out from the file and the folders, in the order of `projectKey`.
- Convert to OpenCode (request 73, `lib/openCode.js`, `lib/openCodeConvert.js`):
  - The frontmatter of an OpenCode agent is read by a strict parser of our own, and what isn't surely read is an error. OpenCode reads a file with an
    unknown key and none of its new ones in its old format: the agent then has every tool (probe, OpenCode 2.6.7: `readonly: true` restricted nothing).
    Seven files, converted and written by hand, gave the same agent in OpenCode as here (`/api/agent`).
  - `request` is refused, although OpenCode has it: it adds anything to what is sent to the model's provider, which nobody expects of an agent file.
  - The conversion refuses a Cursor agent whose `readonly` it can't surely read, rather than give it every tool: the value must be on the line of the key, and
    every key made of plain characters (an escape or a YAML merge can hide one). Compared with a YAML parser (Ruby's Psych) on 64,260 spellings: of the
    14,854 that it reads as true, none gave an unrestricted agent.
  - Two agents whose versions some disk holds as one file (case, Unicode normalization) are refused on every disk (`foldName`), as the repository is shared.
    The version of an agent is the file with its exact name, else one that some disk takes for it (`versionOf`), for the state, the conversion and the
    rename, on every disk. On Linux, `Old.md` and `old.md` are two files, and a rename must not replace one with the other.
  - A link in any plugin of the repository stops a conversion, as the repository then loads nothing new. `readVersions` also passes over links itself: the
    link check doesn't look into folders such as `venv`.
  - Errors about `converted.json` and `opencode/mcp.json` never quote the parser's message, which holds a piece of the file: it can be a password.
  - `written` in `converted.json` is the hash of what the extension wrote, never of an edit: a version kept by hand keeps the old value (`none` without
    one), so the next change of the source asks again. An edited version whose source didn't change is left alone without a question.
  - The questions are asked with no lock held. `applyConversion` plans again under the lock and refuses when anything it read has changed.
  - An orphan server isn't listed for deletion while a Cursor MCP file can't be parsed: its servers only seem to be gone.
  - Agents and servers have their own marker in `contextValue` (`child.convertible`), right after `child`: the `when` expressions are anchored, and
    `test/package.test.js` compares the whole menu of each row with what it was.
- Two layouts of a team repository (request 107, 05-team-repository-layout.md, `lib/layout.js`):
  - The marketplace's place alone tells them apart: `.team-plugins/marketplace.json` is neutral, anything else is a Cursor repository. A
    `cursor/` folder says nothing: an existing repository can have one, and removing the last Cursor item would change the layout. With
    both marketplaces, or a neutral one that can't be read, the catalog has an `error` and no plugin. It never falls back to a scan.
  - `readCatalog(dir, { view })` reads once and gives `cursor` (the default), `opencode` or `all`. A neutral plugin with nothing for Cursor
    isn't in Cursor's view. Whatever judges the repository itself takes `all`: team presets, the check before a push, renames.
    Otherwise a preset that names an OpenCode agent would be "unknown" in Cursor, and a push would let a broken one through.
    A neutral plugin with something to repair stays in view although it has no item: without a row, a broken `opencode/mcp.json` was a server that
    was gone without a word. OpenCode shows what can't be read there as an "Invalid" row (`unusable`), Cursor the problems of both.
  - In a neutral repository the items of one host have its folder in their id (`review/cursor/mcp/lint`). `opencode/` items have it in both
    layouts, as `review/agents/a.md` was the id of Cursor's agent. Accepting one never accepts the other.
    `followRenames` never leads from one host to the other. An id without a host counts as Cursor's, so a repository that moves to the
    neutral layout can record `review/agents/a.md` -> `review/cursor/agents/a.md`. Only items have a host: a plugin can be named `docs/opencode/mcp/custom`.
  - Cursor loads the plugin from a copy, always: it only looks for `agents/`, `hooks/` and the MCP files at the root of the folder. `publishedPath` and
    `cursorPath` are the two directions. The copy's record holds the paths of the copy, and everything shown to the user or given to Git has the
    source's. A path that doesn't come back to itself (`opencode/x`, `cursor/x`, a manifest) can't be carried from the copy: `ECOPYLAYOUT`, and
    nothing is written.
  - The layout is part of a neutral copy's name and record. A repository that changes its layout gets new copies. An edit left in an old one
    would be written at the wrong place by the other mapping, so that copy stays on disk, as any copy with an edit does.
  - Names that differ only in case or Unicode form are refused on every system in a neutral plugin (`validateNeutralPlugin`), as two
    source files could give one file of the copy. Existing Cursor repositories keep the rule of the disk they are on: they were valid before.
  - Two kinds of error. A wrong layout is repaired by an edit, a failed read by trying again: `needsEdit` tells them apart by the error's `cause`
    (none for the first, bad JSON included). While the team's last commit is refused for an edit, local changes can still be discarded (`cleanTip`). A link to the marketplace is `ETEAMLINK`, as in a plugin. The commit that a sync brings is checked before the clone
    moves to it (`refusedLink`), as for links.
  - A repository whose marketplace is refused has no name. OpenCode's manager doesn't record one then, or the last part of its URL would become its
    new name and the real one a former name.
- An OpenCode agent or server is a conversion only when `opencode/converted.json` says so (request 107). Before, any file of `opencode/` was the version of the
  Cursor item with its name, and one without such an item was an orphan and didn't load. Without a record it is now `Native`. The record is looked up by
  the output path too: that of `reviewer.mdc` still owns `reviewer.md` once `reviewer.mdc` is gone. A record that can't be read is an error for every item
  of the plugin, as nothing says which ones are native. No upgrade of older hybrid repositories: no team had one (the user's decision, 2026-12-31).
- Upgrades (request 107): from every release of the Cursor extension before 24 December 2026, up to 1.1.0, without a step in between. It replaces the decision
  of 2026-12-24 to drop those up to 1.0.18, which 04-simple-rules.md records. The team never had 1.2.0 or 2.x. What each part is for:
  - `importRepositories`: 0.4 had one repository, in `repoUrl`, `branch` and `localRepoPath`. The old setting is removed only once the new one is written.
  - `setup.qualifyImportedIds`: its ticks had no repository in their ids. They get it when a catalog has the plugin, not before: the
    clone may not be there yet. A plugin and its exclusions change together, or an excluded server would run in between.
  - `adoptSharedCopy`: up to 1.0.18 (1.1.0 for a local clone) a copy was named after the exact ticks. Such a copy is taken over with its record and the edits in it. A name that
    doesn't hold the source isn't proof enough: the record must name the same source.
  - The clone folders that 0.9.3 named otherwise are still not found: such a repository is cloned again and the old folder stays.
