# Plan 61: Fix P1 safety, isolation, and related findings from 09-full-code-review.md

## Context

- **Repository:** `cursor-team-plugins`
- **Request:** `61-review-p1-safety-and-isolation.md` (addressing items 1, 2, and 3 of `09-full-code-review.md`: P1.1, P1.2, P2.4, P1.3, P1.5, P1.4, P2.1)
- **Workflow notes:** `.claude/implement.md`
- **Version:** `1.0.16` (unchanged until release)
- **Files and functions involved:**
  - `lib/materialize.js`: `holderName` (L208-218), `syncCopy` (L498-985), `gcFiltered` (L1178-1209), exports (L1320-1337)
  - `lib/git.js`: `makeGit` (L21-145)
  - `lib/sync.js`: `verifyCheckout` (new), `discardLocalChanges` (L921-937), `switchInPlace` (search for `checkout -B`), exports (L944-972)
  - `lib/share.js`: `shareItem` (L172-231), original-removal snapshot/verification helpers (sharing key/link logic with `lib/newRepo.js`)
  - `lib/newRepo.js`: `contentKey` (L265-277), `skillFiles` (L224-243), `skillLinks` (L246-262), `stillSame` (L631-643), `keyBytes` (L215-217)
  - `lib/contribute.js`: `createBranch` (L155-291), `resetPushedCheckout` (new helper for P1.4 guarded cleanup)
  - `lib/repos.js`: `mergeCatalogs` (L451-500), `normalizeIds` (L542-556)
  - `lib/selection.js`: `preserveBranchAliases` (new)
  - `extension.js`: `doApply` / `migrateIds` (L820-941), `warnDroppedConflicts` (L1577-1607), `startCopyWatcher` (L1816-1839), `onCheckboxChange` (L2310-2345), `newBranchFlow` (L3462-3616), `enableNew` (L3681-3707), `offerPresets` (L3747-3824), `renameCommand` (L4415-4441), `shareCommand` / `removeOriginals` (L4521-4710), `replaceOriginals` dirty-doc check (L5708-5720)

## Measured facts (don't measure them again)

- **Git temp-index commit-tree & toplevel check** (measured 2026-12-12, Node 24, Git 2.47 on Windows):
  - `git rev-parse --show-toplevel` prints forward-slash paths (`C:/.../tp-probe-...`), and `path.resolve(top).toLowerCase() === fs.realpathSync(dir).toLowerCase()` matches.
  - With `env = { GIT_INDEX_FILE: tmpIdx }`, running `git read-tree HEAD`, `git add -A`, `git write-tree`, `git commit-tree <tree> -p HEAD -m <msg>` produces a valid commit containing modified and untracked files while leaving `HEAD` unchanged and `git status --porcelain` untouched (`"M a.txt\n?? b.txt"`).
- **From `.claude/implement.md` (already established):**
  - `commit-tree` does not read `commit.gpgSign`: pass `-S` when `git config --bool commit.gpgSign` is `'true'` (as `mergeDefault` in `lib/contribute.js` does).
  - Live scenarios pass `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_0`, `GIT_CONFIG_VALUE_0`, and `GIT_CONFIG_PARAMETERS` via `env`: `makeGit` must preserve `GIT_CONFIG_*` and `GIT_AUTHOR_*`/`GIT_COMMITTER_*`/`GIT_SSH*`.
  - On Windows, `fs.rmSync` throws `EPERM` on git's read-only object files: use `sync.removeTree`.
  - On Windows, the parent of a registered plugin folder cannot be deleted or renamed while registered; `holderDir` is such a parent.
  - `extension.js` is not covered by unit tests: always run `node --check extension.js` and `biome lint --error-on-warnings extension.js lib scripts test`.

## Design

### 1. P1.1, P1.2, P2.4 — Partial-copy ownership, conflicts, and recovery (`lib/materialize.js`, `extension.js`)

1. **Canonical source helper (`lib/materialize.js`):**
   - `canonicalSource(dir)`: returns `path.resolve(dir)` lowercased on `process.platform === 'win32'`, else `path.resolve(dir)`.
2. **`holderName(plugin, includedIds, hooksDisabled = false)` (`lib/materialize.js`):**
   - Compute:
     - `marker = suppressHooks(plugin, includedIds, hooksDisabled) ? '\0hooks-disabled' : ''`
     - `branchMarker = plugin && plugin.projectBranch ? `\0branch:${plugin.projectBranch}` : ''`
     - `base = plugin && plugin.dir ? path.basename(plugin.dir) : ''`
     - `folderMarker = plugin && plugin.folder && plugin.folder !== base ? `\0folder:${plugin.folder}` : ''`
     - `sourceMarker = plugin && plugin.dir ? `\0source:${canonicalSource(plugin.dir)}` : ''`
   - Hash `${plugin.name}\n${[...includedIds].sort().join('\n')}${marker}${branchMarker}${folderMarker}${sourceMarker}` with sha1, `.slice(0, 12)`.
   - Keep `safe = plugin.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)` and return `${safe}-${hash}`.
3. **Source & holder ownership guards in `syncCopy` (`lib/materialize.js`):**
   - Before checking `!fs.existsSync(copyRoot)` or doing any deletion/reconciliation, if `fs.existsSync(holderDir)`:
     - Read `existingManifest = readManifest(holderDir)`.
     - **Source mismatch guard (P1.2):** If `existingManifest && typeof existingManifest.source === 'string' && existingManifest.source !== '' && canonicalSource(existingManifest.source) !== canonicalSource(plugin.dir)`:
       - Throw `new Error(\`partial copy holder belongs to another source (${existingManifest.source})\`)`. Do NOT delete `holderDir` and do NOT write to `plugin.dir` or `copyRoot`.
     - Note: Older v2 manifests without `m.source` (or empty `m.source`) are allowed and will backfill `source: path.resolve(plugin.dir)` on the next manifest write.
   - Inside `if (!fs.existsSync(copyRoot))` when `fs.existsSync(holderDir)`:
     - **Conflict / foreign-folder guard (P1.1):** Check if `existingManifest && Array.isArray(existingManifest.conflicts) && existingManifest.conflicts.length > 0`, OR if `fs.readdirSync(holderDir, { withFileTypes: true }).some((e) => e.isDirectory())` (another child plugin folder exists inside `holderDir`).
     - If either is true, do NOT call `removeTree(holderDir)`; throw `new Error(\`partial copy holder ${holderDir} already holds another copy or unresolved conflicts\`)`.
     - Only remove `holderDir` if it has no child directories and no recorded conflicts (e.g., an empty leftover holder).
4. **Temp build directory matching (P2.4) (`lib/materialize.js`, `extension.js`):**
   - In `lib/materialize.js`, define `const TEMP_BUILD_RE = /\.tmp-\d+-[0-9a-f]{8}$/;` and helper `isTempBuildName(name)` (`TEMP_BUILD_RE.test(name)`), exported for tests.
   - In `gcFiltered`: replace `name.includes('.tmp-')` with `isTempBuildName(name)`.
   - In `extension.js` `startCopyWatcher`: remove `if (uri.fsPath.includes('.tmp-')) { return; }`. Rely on the existing `inside` check against registered `e.copyRoot` paths (neither sibling temp build directories nor holder-level `.team-plugins-sync.json.tmp-*` / `README.md.tmp-*` are inside any `e.copyRoot`).

### 2. P1.5 — Isolate Git environment and verify checkout (`lib/git.js`, `lib/sync.js`)

1. **Strip inherited repository-redirecting env vars (`lib/git.js`):**
   - Define `STRIPPED_GIT_ENV = new Set([...])` (uppercase names):
     - `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_COMMON_DIR`, `GIT_NAMESPACE`, `GIT_SUPER_PREFIX`, `GIT_PREFIX`, `GIT_CEILING_DIRECTORIES`, `GIT_DISCOVERY_ACROSS_FILESYSTEM`, `GIT_GRAFT_FILE`, `GIT_REPLACE_REF_BASE`, `GIT_NO_REPLACE_OBJECTS`, `GIT_SHALLOW_FILE`, `GIT_INDEX_VERSION`.
   - Build `cleanGitEnv(baseEnv = process.env, extraEnv = null)`:
     - Copy entries of `baseEnv` whose `key.toUpperCase()` is NOT in `STRIPPED_GIT_ENV`.
     - Set `GIT_TERMINAL_PROMPT: '0'`, `GCM_INTERACTIVE: 'never'`, `LC_ALL: 'C'`, `LANG: 'C'`.
     - If `extraEnv` is a plain object, merge its entries on top (so explicit caller overrides like `GIT_INDEX_FILE` for temp-index commits still work).
   - Export `cleanGitEnv` from `lib/git.js` and accept `env` in `run(args, cwd, timeoutMs = 120000, { trim = true, idleMs = 0, env } = {})`.
2. **Verify intended checkout before destructive operations (`lib/sync.js`):**
   - Add `async function verifyCheckout(run, expectedDir)`:
     - Resolve `expected = realPathOr(expectedDir)` (`fs.realpathSync(expectedDir)` fallback `path.resolve(expectedDir)`).
     - Run `git(['rev-parse', '--show-toplevel'], expectedDir)`.
     - If `code !== 0 || !stdout`, return `{ ok: false, message: \`cannot verify repository root of ${expectedDir}: ${stderr || 'not a git repository'}\` }`.
     - Resolve `actual = realPathOr(path.resolve(stdout))`.
     - Compare `sameDir(expected, actual)` (exact match off Windows, `.toLowerCase()` match on `win32`).
     - If not equal, return `{ ok: false, message: \`refusing to modify ${actual}: expected repository ${expected}\` }`.
     - Return `{ ok: true }`.
   - Call `verifyCheckout` inside `discardLocalChanges` (before `git reset --hard @{u}` and `git clean -fd`) and at the start of `switchInPlace` (before `git checkout -B`). Export `verifyCheckout` from `lib/sync.js`.

### 3. P1.3 — Share original-removal safeguards (`lib/newRepo.js`, `lib/share.js`, `extension.js`)

1. **Shared content/snapshot helpers (`lib/newRepo.js` & `lib/share.js`):**
   - `lib/newRepo.js` already exports `contentKey`, `skillFiles`, `skillLinks`, `stillSame`, `normalizeText`, `isText`. Also export `keyBytes` from `lib/newRepo.js`.
   - In `lib/share.js`, add and export:
     - `snapshotOriginal(item)`: captures `{ kind: item.kind, name: item.name, src: item.src, entryFile: item.entryFile || '', originalParent: realOf(path.dirname(item.src)), originalKey, links }` (returns `null` if unreadable).
       - For non-skill: `originalKey = contentKey({ kind: item.kind, src: item.src })`, `links = []`.
       - For skill: `links = skillLinks(item.src)`. Compute `originalKey` hashing all regular files from `skillFiles(item.src)` (via `keyBytes`) AND, if `item.entryFile` is a symlinked `SKILL.md` (not in `skillFiles`), also hash `'SKILL.md\0' + keyBytes(fs.readFileSync(item.entryFile)) + '\0'` in sorted position.
     - `expectedDestinationKey(item, destName)`: computes the expected `contentKey` of the destination in `plugin.dir` right after copying:
       - For non-skill: `contentKey({ kind: item.kind, src: item.src })`.
       - For skill: hash all regular files (plus symlinked `entryFile` as `SKILL.md` if applicable), replacing `SKILL.md`'s text with `renameSkillName(text, item.name, destName)` when `destName !== item.name` (preserving binary bytes if not UTF-8 text).
     - `canRemoveSharedOriginal({ item, snapshot, destFile, destName, skipped, inCatalog, canRemoveLocation })`:
       - Returns `{ ok: true }` only if ALL hold:
         1. `inCatalog === true` (the shared item was found in the refreshed catalog)
         2. `Array.isArray(skipped) && skipped.length === 0` (no symlinks were skipped during copy)
         3. `snapshot !== null` and `snapshot.originalParent` is non-empty
         4. If `canRemoveLocation` is provided (Outside: `() => outside.canRemoveOriginal(item)`), it returns `true`; AND `realOf(path.dirname(item.src)) === snapshot.originalParent`
         5. Original still matches snapshot: re-run `snapshotOriginal(item)` -> non-null, `now.originalKey === snapshot.originalKey`, `JSON.stringify(now.links) === JSON.stringify(snapshot.links)`
         6. Destination still exists and represents the original:
            - `destFile` exists (`fs.existsSync(destFile)`)
            - For non-skill: `contentKey({ kind: item.kind, src: destFile }) === snapshot.expectedDestKey`
            - For skill: `destDir = path.dirname(destFile)`; `skillLinks(destDir).length === 0` and `contentKey({ kind: 'skill', src: destDir }) === snapshot.expectedDestKey`
       - Otherwise returns `{ ok: false, reason }` (specific reason: `'missingFromCatalog' | 'skippedLinks' | 'moved' | 'originalChanged' | 'destinationChanged'`).
2. **Extension wiring (`extension.js`):**
   - Extract a shared `hasUnsavedDocument(targetPath, isDir)` helper used by BOTH `replaceOriginals` (Create team repository, L5708-5713) and `shareCommand`/`removeOriginals` (Share, L4589-4710):
     ```js
     function hasUnsavedDocument(targetPath, isDir) {
       return vscode.workspace.textDocuments.some(
         (d) => d.isDirty && (samePath(d.uri.fsPath, targetPath) || (isDir && insideFolded(targetPath, d.uri.fsPath))),
       );
     }
     ```
   - In `shareCommand`:
     - Before calling `share.shareItem`, capture `snapshot = share.snapshotOriginal(item)` (with `expectedDestKey = share.expectedDestinationKey(item, names[i])`) for each item.
     - After `await apply()`, record `inCatalog = Boolean(child)` on each entry in `shared`.
     - Define `checkRemovable(entry)`: returns `!hasUnsavedDocument(entry.item.src, entry.item.kind === 'skill') && share.canRemoveSharedOriginal({ item: entry.item, snapshot: entry.snapshot, destFile: entry.result.file, destName: entry.name, skipped: entry.result.skipped, inCatalog: entry.inCatalog, canRemoveLocation: fromOutside ? () => outside.canRemoveOriginal(entry.item) : null }).ok`.
     - Set `offerRemove = !disabledInProject && shared.some(checkRemovable)`.
     - In `removeOriginals`: recheck `checkRemovable(entry)` immediately before deleting each item (and in remote mode, only ask modal confirmation for the currently removable items; if none remain removable, show an info message and return without deleting). Any item that fails the recheck is left in place and reported (`Team plugins: left ${left.length === 1 ? left[0] : `${left.length} originals`} in place because the original changed, has unsaved edits, moved, or its copy is no longer intact.`).

### 4. P1.4 — Project-branch checkout isolation (`lib/contribute.js`, `extension.js`)

1. **Separate publishing from following in `createBranch` (`lib/contribute.js`):**
   - Add `follow = true` parameter to `createBranch({ run, repo, branch, from = '', message = '', follow = true, lockFile, repoUrl, log = () => {} })`.
   - When `follow === true`: keep exact existing behavior (commit with `commitAll`, push, rename local branch and update upstream in place).
   - When `follow === false`:
     - If `!carry`: push `refs/remotes/origin/${current}:refs/heads/${branch}` with `--force-with-lease=refs/heads/${branch}:`. Do NOT run `follow()`. Return `{ kind: 'created', branch, from: current, head: source, carried: false }`.
     - If `carry`:
       - Verify `HEAD` (`git rev-parse --verify HEAD`).
       - If `blocking.files > 0`:
         - Require non-empty `message` (same error as `follow: true`).
         - Check git identity (`git var GIT_AUTHOR_IDENT` / `GIT_COMMITTER_IDENT`, returning the same `IDENTITY_MESSAGE` error if missing).
         - Create a unique temporary index path inside `path.join(repo, '.git', \`tp-branch-index-${process.pid}-${crypto.randomBytes(4).toString('hex')}\`)` (use `git rev-parse --git-dir` to locate `.git` cleanly).
         - In a `try / finally` (always removing the temp index file in `finally`):
           - `git(['read-tree', 'HEAD'], repo, undefined, { env: { GIT_INDEX_FILE: tmpIndex } })`
           - `git(['add', '-A'], repo, undefined, { env: { GIT_INDEX_FILE: tmpIndex } })`
           - `const treeRes = await git(['write-tree'], repo, undefined, { env: { GIT_INDEX_FILE: tmpIndex } })`
           - Check `commit.gpgSign` (`git(['config', '--bool', 'commit.gpgSign'], repo)`): pass `-S` if `'true'`.
           - `const commitRes = await git(['commit-tree', ...(signed ? ['-S'] : []), tree, '-p', headHash, '-m', message], repo)`
           - `source = commitRes.stdout`; `pushedTree = tree`; `baseHead = headHash`.
       - Else (`blocking.files === 0 && blocking.unpushed > 0`):
         - `source = headHash`; `pushedTree = (await git(['rev-parse', 'HEAD^{tree}'], repo)).stdout`; `baseHead = headHash`.
       - Push `${source}:refs/heads/${branch}` with `--force-with-lease=refs/heads/${branch}:`.
       - Do NOT run `follow()` (never rename `current` or change `branch.${current}.merge`).
       - Return `{ kind: 'created', branch, from: current, head: source, carried: true, baseHead, pushedTree, pullRequest: ... }`.
2. **Guarded cleanup helper `resetPushedCheckout` (`lib/contribute.js`):**
   - `async function resetPushedCheckout({ run, repo, lockFile, baseHead, pushedTree, log = () => {} })`:
     - Under `withLock({ lockFile, repo, log })`:
       - Verify checkout via `sync.verifyCheckout(git, repo)` (if not ok, return `{ kind: 'error', message }`).
       - Check `currentHead = (await git(['rev-parse', 'HEAD'], repo)).stdout`; if `currentHead !== baseHead`, return `{ kind: 'kept', reason: 'headChanged' }`.
       - Compute current working-tree hash using a temporary `GIT_INDEX_FILE` (`read-tree HEAD`, `add -A`, `write-tree`, clean up temp index in `finally`).
       - If `currentTree !== pushedTree`, return `{ kind: 'kept', reason: 'editedDuringPush' }`.
       - Verify `@{u}` exists (`git(['rev-parse', '--verify', '--quiet', '@{u}'], repo)`). If missing, return `{ kind: 'kept', reason: 'noUpstream' }`.
       - Run `git(['reset', '--hard', '@{u}'], repo)` and `git(['clean', '-fd'], repo)`.
       - Return `{ kind: 'reset' }`.
3. **Wire `newBranchFlow` (`extension.js`):**
   - Pass `follow: !d.projectBranch` to `contribute.createBranch(...)`.
   - In `case 'created':` when `d.projectBranch` is set:
     - Wrap `await setProjectRepositoryBranch(projectFolder, d, name)` in `try / catch`.
     - If it throws: log the error, show `Team plugins: created branch ${name} on ${labelOf(d)}, but could not update .vscode/settings.json (${err.message}). The ${d.projectBranch} checkout was left untouched.`, and do NOT reset the old checkout.
     - If it succeeds:
       - If `result.carried`: call `contribute.resetPushedCheckout({ run, repo: d.dir, lockFile: d.lockFile, baseHead: result.baseHead, pushedTree: result.pushedTree, log })` inside `enqueue(...)`.
         - If it returns `{ kind: 'kept' }`: log and inform the user that edits saved during the push remain in the `${d.projectBranch}` checkout.
         - If it returns `{ kind: 'reset' }`: call `resetPartialCopies(d.key)` so partial copies of the old checkout don't push old edits back.
       - Set `created = name`, show the existing confirmation / PR message.
   - At the end of `newBranchFlow`: call `await refresh({ sync: Boolean(d.projectBranch && created) })` so a newly pinned project branch immediately clones and activates its own allocated checkout (`<canonical>+<sha8(name)>`).

### 5. P2.1 — Project-branch selection isolation (`lib/repos.js`, `lib/selection.js`, `extension.js`)

1. **Track project-branch repos on merged catalog (`lib/repos.js`):**
   - In `mergeCatalogs(entries)`: build `projectBranchRepos = new Set()` containing `desc.name` for every entry with `Boolean(desc.projectBranch)`. Return `{ plugins, warnings, renamed, formerNames, projectBranchRepos }`.
2. **Allow skipping project-branch repos in `normalizeIds` (`lib/repos.js`):**
   - Update `normalizeIds(catalog, list, { skipRepos = null } = {})`:
     - When `skipRepos && skipRepos.size > 0`:
       - For an ID with `:`, if `skipRepos.has(repoOfId(id))` (or its `formerNames` target is in `skipRepos`), keep `id` as-is without calling `followRenames`.
       - For a 0.4 ID without `:`, if the matching plugin `p` has `skipRepos.has(p.repo)`, keep `id` as-is.
3. **Preserve raw global aliases when persisting selection changes (`lib/selection.js`):**
   - Add and export `preserveBranchAliases(catalog, rawUser, nextUser)`:
     - Uses `skipRepos = catalog.projectBranchRepos`. If `!skipRepos || skipRepos.size === 0`, return `nextUser`.
     - For each key of `['enabled', 'excluded']`:
       - Build a map `aliasToRaw = new Map()` from `rawUser[key] || []`: for each `rawId` whose repo (or `formerNames` target) is in `skipRepos`, compute `resolved = followRenames(catalog, rawId)`; if `resolved !== rawId`, map `resolved -> rawId` (keeping the first if multiple).
       - Map each `id` in `nextUser[key] || []`: if `aliasToRaw.has(id)`, replace with `aliasToRaw.get(id)`, else keep `id`.
       - Return deduplicated sorted list (`uniqSorted`).
4. **Extension wiring (`extension.js`):**
   - In `migrateIds()`: call `normalizeIds(catalog, raw, { skipRepos: catalog.projectBranchRepos })`.
   - In `renameCommand`: call `await renameUserIds(from, to)` ONLY when `!repo.projectBranch`.
   - Add helper `rawUserSelection()` reading raw `stringList(cfg().get('enabled'))` and `stringList(cfg().get('excluded'))`.
   - In `onCheckboxChange`, `enableNew`, and `offerPresets`: pass the computed next user selection through `selection.preserveBranchAliases(catalog, rawUserSelection(), next)` before writing `enabled`/`excluded` to `vscode.ConfigurationTarget.Global`.

## Impact

- `lib/materialize.js` (`holderName`, `syncCopy`, `gcFiltered`):
  - `extension.js` (`doApply`, `syncPartials`, `warnDroppedConflicts`, `startCopyWatcher`): benefits automatically from separate holders for folder collisions and distinct sources; `startCopyWatcher` updated to remove `.tmp-` substring ignore.
  - Existing tests in `test/materialize.test.js`: `holderName depends on the plugin and the selection only` (L149) checks `holderName` invariance; check whether it passes different `dir` values or needs updating for `folder`/`source` sensitivity.
- `lib/git.js` (`makeGit`):
  - All callers (`sync`, `contribute`, `updates`, `newRepo`, `extension.js`) automatically get clean Git env; `createBranch` uses the new `env` option for `GIT_INDEX_FILE`.
- `lib/sync.js` (`discardLocalChanges`, `switchInPlace`):
  - Callers in `extension.js` receive `{ ok: false, message }` / `{ kind: 'error', message }` if checkout verification fails.
- `lib/contribute.js` (`createBranch`):
  - Default `follow = true` preserves all existing global-branch callers and tests; `extension.js` passes `follow: !d.projectBranch`.
- `lib/repos.js` (`mergeCatalogs`, `normalizeIds`):
  - Default `skipRepos = null` preserves all existing callers (`userSelection`, `projectOverrides`); `migrateIds` passes `catalog.projectBranchRepos`.
- `lib/share.js` & `lib/newRepo.js`:
  - `shareItem` return shape stays `{ file, skipped }` / `{ error }`; new helpers are additive.

## Not handled

- Items 4–7 of `09-full-code-review.md` (P2.2, P2.3, P2.5–P2.7, P3.1, and architectural refactors A–F outside shared original-removal helpers).
- Moving `09-full-code-review.md` to `.reviews/done/` (items 4–7 remain open).

## Tests

1. **`test/materialize.test.js`**:
   - **P1.1**: Introduce a folder-name collision (`review` -> `review-acme`) while an unresolved conflict exists, then remove the collision (`review-acme` -> `review`). Verify `holderName` allocates distinct holders, the user's conflicting version stays recoverable in the previous holder through both transitions, and direct `syncCopy` refuses to wipe a holder containing another child folder or unresolved conflicts.
   - **P1.2**: Two separate source directories (managed vs local) with identical baseline files and the same marketplace/plugin name. Edit the managed copy, then switch to local (and reverse): verify `holderName` differs, neither source receives the other copy's edits, direct `syncCopy` against a mismatched `m.source` throws without modifying either side, and an older v2 manifest without `m.source` still syncs and backfills `m.source`.
   - **P2.4**: Legal plugin name `review.tmp-beta` and nested filename containing `.tmp-`: verify `gcFiltered` keeps `review.tmp-beta-<12hex>` past 2 hours (within 7 days) while removing `<holder>.tmp-1234-deadbeef` after 2 hours, and `isTempBuildName` distinguishes them.
   - Update existing `holderName` test at L149 if needed to reflect `folder` and `source` in the key.
2. **`test/git.test.js`**:
   - **P1.5**: Two temporary git repos (outer + inner). Set `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_COMMON_DIR` in `process.env` (restored in `t.after`) pointing to the outer repo while running `makeGit()` in the inner repo: verify status/rev-parse operates on the inner repo, NOT the outer repo. Verify intentional `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`, `GIT_CONFIG_COUNT`/`KEY_0`/`VALUE_0`, and explicit per-call `env` (`GIT_INDEX_FILE`) are preserved.
3. **`test/sync.test.js`**:
   - **P1.5**: `verifyCheckout` rejects a directory that resolves to an outer parent repo (e.g. missing `.git` inside an outer repo) and `discardLocalChanges` refuses to run `reset --hard`/`clean -fd` against the outer repo.
4. **`test/share.test.js`**:
   - **P1.3**: Test `snapshotOriginal`, `expectedDestinationKey`, and `canRemoveSharedOriginal` for:
     - unchanged file & skill (including renamed skill whose `SKILL.md` frontmatter `name:` changed via `renameSkillName`) -> `{ ok: true }`
     - edited original file -> `{ ok: false, reason: 'originalChanged' }`
     - newly added file in skill folder -> `{ ok: false, reason: 'originalChanged' }`
     - skipped symlinks (`skipped: ['link']`) -> `{ ok: false, reason: 'skippedLinks' }`
     - missing from catalog (`inCatalog: false`) -> `{ ok: false, reason: 'missingFromCatalog' }`
     - removed or modified destination -> `{ ok: false, reason: 'destinationChanged' }`
     - moved original parent / Outside `canRemoveLocation: () => false` -> `{ ok: false, reason: 'moved' }`
     - symlinked `SKILL.md` (`entryFile`) -> `{ ok: true }` when unchanged, `{ ok: false }` when edited.
5. **`test/contribute-branch.test.js`**:
   - **P1.4**: Create a branch with `follow: false` from a checkout pinned to `stable`:
     - Clean checkout: `origin/next` created, `stable` checkout stays on `stable` tracking `origin/stable`, untouched.
     - With local edits (`carry: true`): `origin/next` receives the new commit, `stable` checkout stays on `stable` tracking `origin/stable` with `HEAD` unchanged (no branch rename, no upstream change).
     - `resetPushedCheckout`: when no edits arrived during push, resets `stable` cleanly to `origin/stable`; when an edit was saved during the push, returns `{ kind: 'kept', reason: 'editedDuringPush' }` and preserves the edit.
     - Simulated failed settings write (don't call `resetPushedCheckout`): `stable` checkout keeps both its branch/upstream and local edits intact.
6. **`test/repos.test.js` & `test/selection.test.js`**:
   - **P2.1**:
     - `mergeCatalogs` populates `projectBranchRepos` only for repos with `projectBranch`.
     - `normalizeIds(catalog, list, { skipRepos: catalog.projectBranchRepos })` keeps global IDs for project-branch repos unchanged while still normalizing non-project-branch repos.
     - Two catalogs (global `main` with `old`, project branch `feat` with `renamed: { old -> new }`): verify `userSelection` (`normalizeIds` without `skipRepos`) resolves `old -> new` on `feat` for both `enabled` and `excluded`, while `preserveBranchAliases` keeps `old` in global settings when toggling another item on `feat`, and removes `old` when the user explicitly unticks/re-enables `new`.
7. **Live scenarios (`test/live/`)**:
   - Check existing `test/live/branches.live.js`, `test/live/conflicts.live.js`, `test/live/outside.live.js`, `test/live/rename.live.js`, `test/live/project-overrides.live.js`: ensure all pass; add a focused assertion or scenario coverage if appropriate without bloating runtime (e.g., in `test/live/branches.live.js` for P1.4 two-project / project-branch createBranch, and `test/live/outside.live.js` or `test/live/selection.live.js` for P1.3 dirty/edited original left in place).

## Keep in step

- `docs/code-shape.md`:
  - Update the `holderName` / `filtered/<name>-<hash>` notes (lines 5-7, 386-388) to mention `folder` and `source` in the holder key, source verification in `syncCopy`, and exact temp-build matching (`\.tmp-\d+-[0-9a-f]{8}$`).
  - Add a bullet on `lib/git.js` stripping inherited repo/worktree/index env vars and `verifyCheckout` before destructive git operations.
  - Update the `createBranch` note (lines 39-46) to note `follow: false` for project-pinned branches (temp-index `commit-tree`, preserving the shared checkout).
  - Add a bullet on P2.1 (project-branch renames resolved dynamically in `userSelection`, never written back to global settings by `migrateIds`, `renameCommand`, or `preserveBranchAliases`).
- `AGENTS.md`:
  - Update `lib/sync`, `lib/share`, `lib/selection`, `lib/contribute`, `lib/git` export lists in Layout if new exports are added (keep file under 24,000 bytes).
- `docs/development.md`:
  - Check if any section mentions partial-copy holder keys, `.tmp-` cleanup, or `createBranch` project-branch behavior and update if stale.
- `README.md`: no user-facing settings or commands added; no change needed unless wording contradicts the fixes.

## Commands

```
node --check extension.js
biome lint --error-on-warnings extension.js lib scripts test
node scripts/test.js
python scripts/live_check_test.py
python scripts/check_vsix_test.py
python scripts/release_test.py
node scripts/live-test.js
```

## Hand checks

None: all 7 fixes are internal safety/isolation invariants fully covered by the unit test suite (`node scripts/test.js`) and the isolated Cursor live scenarios (`node scripts/live-test.js`). No UI layout, Remote-SSH-only, or OS-dialog visual behavior changes.

## Don't

- Never commit, merge, tag, or push.
- Do not edit `.requests/61-review-p1-safety-and-isolation.md` or `.requests/61-review-p1-safety-and-isolation.plan.md`.
- Do not add npm dependencies, TypeScript, or a bundler.
- Do not require `vscode` anywhere under `lib/` or `scripts/`.
- Fix all Biome warnings (zero warnings allowed by `biome lint --error-on-warnings extension.js lib scripts test`).
- Do not change files outside the scope of this plan without reporting it.
- Keep `AGENTS.md` under 24,000 bytes.

## Changes after review

- **Upgrade migration (H1):** Added `legacyHolderName` and `resolveHolderDir` in `lib/materialize.js` and used `resolveHolderDir` in `extension.js:doApply` so pre-upgrade (`1.0.16`) partial-copy holders with matching `source` (or older v2 manifests without `source`) are reused instead of silently abandoned.
- **Project-branch copy safety (M1):** Removed `resetPartialCopies(d.key)` after `resetPushedCheckout` in `extension.js:newBranchFlow` so unsynced copy edits become conflicts on normal three-way sync rather than being overwritten.
- **Missing copyRoot & source-mismatch handling (M2):** `syncCopy` refuses `removeTree(holderDir)` only when another child folder exists (`hasChildDir`), and tags source-mismatch errors with `err.code = 'ESOURCEMISMATCH'` so `syncCopyLocked` never registers a foreign copy.
- **Windows 8.3 short paths (M3):** Switched `realPathOr` in `lib/sync.js` to `fs.realpathSync.native` (with fallback) so `verifyCheckout` matches Git's expanded path on Windows runners.
- **Checkout verification & alias preservation (L1–L7):** Added `verifyCheckout` before rebase in `lib/sync.js` and at the start of `commitAndPush` and `createBranch` in `lib/contribute.js`; preserved raw IDs already present in `rawUser` in `preserveBranchAliases`; documented `commit-tree` hook skipping in `docs/code-shape.md`, updated `docs/development.md` and `AGENTS.md`, and deduplicated messages/checks.
- **Temporary clone cleanup (approved out-of-scope fix):** Added `isTempCloneName` (`\.tmp-\d+(?:-\d+)?$`) in `lib/sync.js` and used it in `removeLeftovers`, `lib/repos.js`, and `extension.js`.
