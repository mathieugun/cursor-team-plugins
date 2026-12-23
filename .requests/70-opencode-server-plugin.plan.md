# 70. OpenCode plugin: core sync, loading, script pausing and minimal desktop settings page

## Context

Request: `70-opencode-server-plugin.md` (follows `69-shared-pausing-lib.md`, merged to `main` at `2d6ed23`; precedes
`71-opencode-mcp-and-desktop.md` and `72-opencode-update-notices.md`).
Branch: `request/70-opencode-server-plugin` from `main`.
Cursor's root `package.json` stays `1.1.0` and `scripts/package.js` remains untouched.

Changed on 2026-12-23 (73-convert-to-opencode.md): nothing is translated when OpenCode loads a plugin, so agents are no longer
registered. They are listed as "Not converted".

Settled decisions:
- Scoped npm package name: `@mathieugun/opencode-team-plugins` (`version: "0.1.0"`, `publishConfig: { "access": "public" }`).
- OpenCode plugin & RPC ID: `team-plugins`.
- Release trigger on `main`: commit subject `Release: opencode-v<version>`, tag `opencode-v<version>`, workflow
  `.github/workflows/release-opencode.yml` invoked from `.github/workflows/checks.yml`.
- Invalid `team-plugins.json`: keep existing `resolved.json` active (so Desktop sessions and CLI keep working), surface the
  parse error and file path in Desktop Settings, and block config-mutating RPC actions (`addRepository`, `removeRepository`,
  `toggleItem`) until fixed.
- Removing a repository: immediately delete its managed clone (`repos/<key>/`) and copies and republish `resolved.json`,
  while keeping its `enabled`/`excluded` IDs in `team-plugins.json` (like Cursor).

Verified OpenCode 2.6.7 runtime contracts (from `plugin-types/{opencode.d.ts,plugin.schema.json}` and `opencode-cli`):
- Server plugin default export: `{ id: 'team-plugins', setup(ctx) { ... } }` (plain CommonJS, zero dependencies).
- `ctx.skill.transform`: `editor.list()` returns `Skill.Info[]`; `editor.add({ id, name, description, content, path })` takes
  full file path to `SKILL.md` in `path` and frontmatter-stripped Markdown body in `content`.
- `ctx.command.transform`: passes `{ add }` **only** (`editor.list` is NOT exposed; inspect built-ins via
  `await ctx.command.list()` outside transform). `execute(invocation)` receives
  `{ sessionID, prompt: { text, files, agents, skills }, delivery }` and its return value is **discarded** — must call
  `await ctx.session.prompt({ ...invocation.prompt, sessionID: invocation.sessionID, text, delivery: invocation.delivery })`.
- `ctx.agent.transform`: `editor.list()` returns `Agent.Info[]`; `editor.update(id, (draft) => ...)` mutates `draft` in place.
  Permission field is `draft.permissions` (plural), array of `{ action, resource, effect }`. Built-in base rules include
  `read *.env -> ask`, `read *.env.* -> ask`, `read *.env.example -> allow`; any `read * -> allow` rule must re-append those
  three `.env` rules afterward.
- `ctx.session.hook('context', async (input) => ...)`: mutates `input.system` in place pushing `{ type: 'text', text }`.
- `ctx.skill.reload()`, `ctx.command.reload()`, `ctx.agent.reload()` reload per-instance transforms live.
- `ctx.rpc.register(def, handlers)`: returns `{ dispose(), events: { emit(name, payload) } }`; `events.emit('stateChanged', payload)`
  publishes `rpc.team-plugins.stateChanged` on SSE. Handlers receive `(input, rpcCtx)` where `rpcCtx.error(type, message, data)`
  must use a `type` declared in `def.methods[m].errors` (otherwise OpenCode collapses errors to `rpc.internal`).
- Desktop GUI (`contract = "1.23"`, `capabilities = ["server-rpc"]`): `plugin.toml` requires `id`, `name`, `version`, `contract`
  plus `app = "app.js"` and `entry = "init.js"`.
  - `app.js` exports `plugin.defineApp((ctx) => ...)` — has `Server.RpcAsync`, `Server.OnEvent`, `setTimeout`/`setInterval`!
    Runs once per Desktop process (no duplicate timers across windows).
  - `init.js` exports `plugin.defineWindow((ctx) => ...)` — uses `require('@opencode/plugin')`, `require('@opencode/ui')`,
    `ctx.AddSettingsPage`, `ctx.AddCommand`, `ctx.AddDialog`, `Dialog.Open/Close/PromptAsync/ConfirmAsync`, `Layout.OpenSettings`,
    `Diff.FromFiles`, `Server.RpcAsync` (result in `res.json.output`), `Server.OnEvent`, `ui.button` (`onPress`), `ui.checkbox`
    (`checked`, `indeterminate`, `onChange` → `event.checked`), `ui.collapsible` (`title`, `open`, `badge`, `onToggle` →
    `event.open`), `ui.badge`, `ui.diffView`.

---

## Architecture & File Plan

### 1. Package, packaging, lint, test runner and CI/release

1. **`opencode/package.json`**:
   ```json
   {
     "name": "@mathieugun/opencode-team-plugins",
     "version": "0.1.0",
     "description": "Keeps a team's Cursor plugins (skills, alwaysApply rules and commands) in sync with team Git repositories in OpenCode.",
     "license": "MIT",
     "author": "Mathieu Gunther",
     "repository": {
       "type": "git",
       "url": "https://github.com/mathieugun/cursor-team-plugins.git"
     },
     "publishConfig": {
       "access": "public"
     },
     "main": "./index.js",
     "exports": {
       ".": "./index.js",
       "./gui-experimental": "./gui/plugin.toml"
     }
   }
   ```
2. **`scripts/package-opencode.js`**:
   - Zero-dependency Node script implementing a minimal deterministic POSIX USTAR tar builder (supporting paths >100 chars via
     USTAR prefix/PAX header, deterministic mtime `0`, uid/gid `0`, proper 512-byte blocks + 2 zero EOF blocks + octal checksum)
     compressed with `zlib.gzipSync(..., { level: 9, mtime: 0 })`.
   - Builds `dist/opencode-team-plugins-<version>.tgz` containing under `package/`:
     - `package/package.json`: copied from `opencode/package.json` with `main: "./opencode/index.js"`,
       `exports: { ".": "./opencode/index.js", "./gui-experimental": "./opencode/gui/plugin.toml" }`, and `files: ["opencode", "lib", "README.md", "LICENSE.txt"]`.
     - `package/README.md`: from `opencode/README.md`.
     - `package/LICENSE.txt`: from root `LICENSE.txt`.
     - `package/opencode/...`: all runtime files under `opencode/` (excluding `opencode/package.json` and any `*.test.js` if ever added).
     - `package/lib/...`: all files under `lib/` (so `require('../lib/...')` inside `package/opencode/` resolves identically without rewriting!).
   - Exports `{ buildTarball, tarballEntries, createTar, parseTar }` (including a small pure-JS tar reader for tests & verification).
   - Add `verifyTarball(tgzPath)` CLI mode (`--verify` or separate check) confirming `package/package.json` exports `.` and
     `./gui-experimental`, both targets exist in the archive, and `package/opencode/gui/plugin.toml` version matches
     `opencode/package.json` version.
3. **`scripts/release.py`** (and **`scripts/release_test.py`**):
   - Read asset path from `os.environ.get('RELEASE_ASSET') or os.environ['VSIX']` (preserving full backward compatibility for
     Cursor's `release.yml` and existing tests; add a unit test for `RELEASE_ASSET`).
4. **`.github/workflows/release-opencode.yml`** & **`.github/workflows/checks.yml`**:
   - `checks.yml`:
     - Update Biome lint command to include `opencode`:
       `"$biome" lint --error-on-warnings extension.js lib opencode scripts test`
     - Add `release-opencode` job (alongside Cursor's `release` job):
       `if: github.ref == 'refs/heads/main' && startsWith(github.event.head_commit.message, 'Release: opencode-v')`
       calling `./.github/workflows/release-opencode.yml` with `secrets: { NPM_TOKEN: ${{ secrets.NPM_TOKEN }} }`.
   - `release-opencode.yml`:
     - Checks `git log -1 --format=%s` equals `Release: opencode-v<opencode/package.json version>` and matches
       `opencode/gui/plugin.toml` `version`.
     - Runs `node scripts/package-opencode.js` → `tgz`, runs `node scripts/package-opencode.js --verify "$tgz"`.
     - Runs `python3 scripts/release.py` with `RELEASE_TAG=opencode-v<version>` and `RELEASE_ASSET=$tgz`.
     - If `NPM_TOKEN != ''`: configures `//registry.npmjs.org/:_authToken=${NPM_TOKEN}` and runs `npm publish "$tgz" --access public`.
     - Else logs `::warning::NPM_TOKEN is not set: the tarball is on the GitHub release only, not on npm`.
5. **Lint & test runner updates**:
   - `biome.json`: add `"opencode/**/*.js"`, `"opencode/**/*.cjs"`, `"opencode/**/*.mjs"` to `files.includes`.
     Note: `opencode/gui/app.js` and `opencode/gui/init.js` run in OpenCode Desktop's sandbox where `setTimeout`/`clearTimeout`/`setInterval`/`clearInterval`/`console`/`require`/`module` are standard JS globals (all already allowed by Biome's default globals).
   - `.githooks/pre-commit`: add `"opencode"` to the `biome lint` argument list.
   - `scripts/test.js`: keep tests in `test/` (e.g., `test/opencode-*.test.js`) so `node scripts/test.js` discovers and runs all
     OpenCode tests automatically on Ubuntu and Windows (and `node scripts/test.js opencode-copies` works by name!).

---

### 2. Core OpenCode server modules (`opencode/`)

#### `opencode/paths.js`
Pure path resolver (never touches disk):
- `configFile({ env = process.env, home = os.homedir(), platform = process.platform } = {})`:
  - If `env.OPENCODE_TEAM_PLUGINS_CONFIG` (non-empty trimmed) → `path.resolve(...)`.
  - Else `path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'team-plugins.json')`.
- `dataDir({ env = process.env, home = os.homedir(), platform = process.platform } = {})`:
  - If `env.OPENCODE_TEAM_PLUGINS_DATA` (non-empty trimmed) → `path.resolve(...)`.
  - Else `path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'team-plugins')`.
- `storagePaths(root)`:
  - Returns `{ root, reposDir: join(root, 'repos'), copiesDir: join(root, 'copies'), resolvedFile: join(root, 'resolved.json'), locksDir: join(root, 'locks'), stateDir: join(root, 'state'), acceptedDir: join(root, 'accepted'), codeCacheDir: join(root, 'code-cache'), incomingDir: join(root, 'incoming'), repoNamesFile: join(root, 'repo-names.json') }`.

#### `opencode/config.js`
Config and repo-name persistence with locking and atomic writes:
- `DEFAULT_INTERVAL_MINUTES = 60`
- `defaultConfig()` → `{ repositories: [], updateIntervalMinutes: 60, enabled: [], excluded: [] }`.
- `class ConfigInvalidError extends Error` (`code = 'config_invalid'`).
- `readConfig(file)`:
  - Reads UTF-8 (strips BOM). On `ENOENT`, returns `{ ok: true, missing: true, file, config: defaultConfig(), raw: null, error: null }`.
  - Parses JSON; rejects non-plain-object root.
  - Normalizes fields:
    - `repositories`: keeps valid string or `{ url, branch? }` entries (trimmed), plus parsed list via `repos.parseRepositories`.
    - `updateIntervalMinutes`: finite number >= 0 if set, else `60`.
    - `enabled`, `excluded`: arrays of non-empty strings (filtered).
  - On JSON syntax error or invalid root shape: returns `{ ok: false, missing: false, file, config: null, raw: null, error: err.message }`.
- `updateConfig(file, mutateFn)`:
  - Acquires `withLockRetry({ lockFile: `${file}.lock`, attempts: 100, delayMs: 50 })`.
  - Re-reads `readConfig(file)` inside lock:
    - If `!res.ok`: throws `new ConfigInvalidError(...)` (never overwrites invalid user JSON!).
  - Computes `next = await mutateFn(res.config)`.
  - If `next` returned: creates parent directory, writes `JSON.stringify(next, null, 2) + '\n'` via `writeFileAtomic(file, ...)`.
  - Returns final config.
- `readRepoNames(file)`: reads `<data>/repo-names.json` (returns `{}` on missing/invalid).
- `updateRepoNames(file, descs, readable)`: acquires `${file}.lock` via `withLockRetry`, runs `repos.rememberNames`, writes via `writeFileAtomic` only when `changed`.

#### `opencode/copies.js`
> Replaced by `opencode/snapshots.js`: one folder per version instead of copies updated in place (01-plugin-publication.md).
> What this plan says of `copies/`, `syncPluginCopy` and `gcCopies` is history.

One-way snapshot copy builder guarded by `pausing.pauseStateMatches`:
- `holderName(repoKey, pluginName)`:
  - Safe folder name `<safeRepo>-<safePlugin>-<sha8(repoKey + '\0' + pluginName)>` (each part sanitized with `repos.safeFs`, sliced to 32 chars).
- `gitBlobOid(buf)`:
  - `sha1(Buffer.concat([Buffer.from('blob ' + buf.length + '\0'), buf]))`.
- `listSourceFiles(pluginDir)`:
  - Resolves `pluginRoot = fs.realpathSync(pluginDir)`.
  - Recursively walks `pluginDir`, skipping `.git`, `node_modules`, `__pycache__`, and any symlink whose `realpathSync` escapes `pluginRoot` (`catalog.inside(pluginRoot, real)`), guarding against symlink cycles with an ancestor `Set`.
  - Returns `Map<posixRel, { full, mode }>` (only regular files).
- `readAcceptedScriptBlob({ run, repoDir, record, cloneKey, repoRel })`:
  - Checks `const entry = record?.items?.[cloneKey]?.[repoRel]` (or fallback scanning other clone entries in `record.items` if `cloneKey` lacks one).
  - If `entry?.commit`: runs `git ls-tree -z <commit> -- <repoRel>` (`{ trim: false }`), extracts `(mode, oid)`.
  - Verifies `oid && Object.prototype.hasOwnProperty.call(record.accepted, 'script:' + oid)`.
  - If verified, reads raw bytes via `git cat-file blob <oid>` (`encoding: 'buffer'` or binary-safe helper — note `lib/git.js` decodes UTF-8 strings; for exact binary-safe extraction, add a small `readGitBlobBuffer(gitPath, repoDir, oid)` helper using `execFile` with `encoding: 'buffer'` + `cleanGitEnv`! That also guarantees binary scripts like `.wasm`/`.exe`/non-UTF-8 files match `gitBlobOid` byte-for-byte!).
  - Returns `{ bytes, mode }` or `null` if unavailable/unaccepted.
- `syncPluginCopy({ run, gitPath, repoDir, pluginDir, copyDir, pluginPath, held, record, cloneKey, checkout, recordFile, acceptedRevision, readHead })`:
  - **Pre-check**: if `!pausing.pauseStateMatches({ repoDir, checkout, recordFile, acceptedRevision, readHead })` → return `{ ok: false, stale: true }`.
  - Enumerates `sourceFiles = listSourceFiles(pluginDir)`.
  - Ensures `copyDir` exists.
  - Tracks `keptRel = new Set()`.
  - For each `[rel, src]` of `sourceFiles`:
    - If `held && held.has(rel)`:
      - Destination path `dest = path.join(copyDir, ...rel.split('/'))`.
      - Check if `dest` already exists as a regular file whose `gitBlobOid(existingBuf)` is in `record?.accepted` (`'script:' + oid`).
        - If yes: keep `dest` untouched, add `rel` to `keptRel`.
        - Else: try `readAcceptedScriptBlob({ gitPath, repoDir, record, cloneKey, repoRel: pluginPath ? `${pluginPath}/${rel}` : rel })`.
          - If found: write bytes atomically to `dest` (creating parent dirs, setting executable bit if `mode === '100755'`), add `rel` to `keptRel`.
          - Else: omit (if `dest` exists, unlink it — never leave or write an unaccepted script!).
      - Continue.
    - Non-held file:
      - Read source bytes; if `dest` does not exist or bytes differ (or executable mode differs on non-Windows), write atomically via `writeFileAtomic` (using Buffer support — note `fsUtil.writeFileAtomic` passes `text` directly to `fs.writeFileSync`, which natively accepts `Buffer` too!) and apply mode.
      - Add `rel` to `keptRel`.
  - Walk `copyDir` and remove any file not in `keptRel`, then prune empty subdirectories.
  - **Post-check**: if `!pausing.pauseStateMatches({ repoDir, checkout, recordFile, acceptedRevision, readHead })` → return `{ ok: false, stale: true }`.
  - Return `{ ok: true, copyDir }`.
- `gcCopies(copiesDir, keepHolders)`:
  - Removes every direct child directory/file under `copiesDir` whose basename is not in `keepHolders` (using `fsUtil.removeTree`).

#### `opencode/convert.js`
Pure item classification, conversion, and command template expansion:
- `SHELL_BANG_RE = /!`[^`]+`/`: detects `` !`cmd` `` syntax in commands (never executed, emits warning).
- `parseCommandArgs(rawArgs)`:
  - Splits `rawArgs` into positional arguments supporting `"..."` and `'...'` quotes and `\"` / `\'` escapes.
- `expandCommandTemplate(body, rawArgs)`:
  - Single-pass regex `/\$ARGUMENTS|\$([1-9]\d*)/g` so expanded values are never re-expanded.
  - Replaces `$ARGUMENTS` with `trimmed`, `$N` with `args[N - 1] ?? ''`.
  - If no placeholder matched and `trimmed !== ''`, appends `\n\n${trimmed}` to `body.trimEnd()`.
  - Never executes `` !`...` ``.
- `classifyChild(plugin, child)`:
  - Returns `{ supported: boolean, kind, openCodeName, description, warnings, reason, state }` (pure metadata derived from `child` + reading `child.file` frontmatter/body cleanly):
    - `skill`:
      - If `hasErrorProblem(child)` → unsupported (`firstError.message`).
      - Else supported, `openCodeName = frontmatterFieldFromLines(lines, 'name').trim() || child.name`.
    - `rule`:
      - If `child.context?.apply !== 'always'` → unsupported with specific reason (`globs` / `description` / `manual` rule is not loaded in OpenCode; only `alwaysApply: true` rules load).
      - Else if `hasErrorProblem(child)` → unsupported (`firstError.message`).
      - Else if `body.trim() === ''` → unsupported (`Empty rule body`).
      - Else supported.
    - `command`:
      - If `hasErrorProblem(child)` → unsupported (`firstError.message`).
      - Else if `body.trim() === ''` → unsupported (`Empty command body`).
      - Else supported, `openCodeName = child.name`; if `SHELL_BANG_RE.test(body)` add warning.
    - `agent`: unsupported, `state: 'Not converted'`, whatever the file holds.
    - `mcp`: unsupported (`MCP servers are not loaded in this version (planned for Request 71)`).
    - `hooks`: unsupported (`Cursor hooks are not loaded in OpenCode`).
- `classifyPlugin(plugin)`:
  - Classifies all `plugin.children` into `{ supported, unsupported }`.
  - Also appends entries to `unsupported` for any kind in `plugin.customPaths` (`commands`, `agents`, `mcpServers`) because
    `lib/catalog.js` omits them from `children` (`plugin.json declared <kind> are not selectable or loaded in OpenCode`).
- `mapPathToCopy(pluginDir, copyDir, filePath)`:
  - Maps a catalog child's `file` inside `pluginDir` to its corresponding path inside `copyDir`.
- `readItemContent(kind, filePath)`:
  - Reads file from `copyDir`, splits frontmatter (`lib/frontmatter.js`), returns `{ body: fm.body.trim(), description, ... }`
    (returns `null` if file missing/unreadable).

#### `opencode/collisions.js`
Per-project discovery scanner + deterministic collision resolver:
- `managedConfigDir(platform, env)`:
  - `darwin`: `'/Library/Application Support/opencode'`
  - `win32`: `path.join(env.ProgramData || 'C:\\ProgramData', 'opencode')`
  - default (Linux): `'/etc/opencode'`
- `ancestorDirs(projectDir)`:
  - Walks upward from `path.resolve(projectDir)` to filesystem root (safe loop guard).
- `discoverLocalItems({ projectDir, env = process.env, home = os.homedir(), platform = process.platform })`:
  - Returns `{ skills: Set<string>, commands: Set<string>, agents: Set<string> }`.
  - Helper `readJsoncFile(file)`: reads file, parses with `checks.parseJsonc`, ignores missing/invalid.
  - Scans:
    1. Managed dir (`managedConfigDir`)
    2. Global config dir (`env.XDG_CONFIG_HOME ? path.join(env.XDG_CONFIG_HOME, 'opencode') : path.join(home, '.config', 'opencode')`)
    3. Global compat dirs (`path.join(home, '.claude')`, `path.join(home, '.agents')`)
    4. For each ancestor dir of `projectDir`:
       - `.opencode`, `.claude`, `.agents`
       - `opencode.json`, `opencode.jsonc`
    5. Also `opencode.json` / `opencode.jsonc` inside global & managed config dirs.
  - In each config dir:
    - Skills: `skill/*/SKILL.md` and `skills/*/SKILL.md` (name = frontmatter `name` if set else folder name).
    - Commands (in `.opencode` / global / managed): `{command,commands}/**/*.md` (name = relative POSIX path without `.md`).
    - Agents (in `.opencode` / global / managed): `{agent,agents}/**/*.md` and `{mode,modes}/*.md` (name = frontmatter `name` else relative POSIX path / stem without `.md`).
  - In each `opencode.json` / `opencode.jsonc`:
    - `skills` (array of paths or `{ path }` entries): scans listed directories or `SKILL.md` paths for skills.
    - `commands` / `command` (plain object): adds its keys to `commands`.
    - `agents` / `agent` (plain object): adds its keys to `agents`.
- `resolveCollisions({ items, builtins = {}, local = {} })`:
  - Deterministic input order: callers sort items by `(repoIndex, pluginName, itemId)`.
  - `builtins`: `{ skills?: Set|Iterable, commands?: Set|Iterable, agents?: Set|Iterable }`.
  - `local`: `{ skills?: Set|Iterable, commands?: Set|Iterable, agents?: Set|Iterable }`.
  - Rules (`kind === 'rule'`) never collide; all added to `active.rules`.
  - For `skill`, `command`, `agent`:
    - Check `builtins` → if hit, record collision `{ kind: 'builtin', name, winner: 'OpenCode built-in' }`, skip.
    - Check `local` → if hit, record collision `{ kind: 'local', name, winner: 'personal/project OpenCode item' }`, skip.
    - Check `teamWinners` → if hit, record collision `{ kind: 'team', name, winner: winner.id }`, skip.
    - Else keep in `active[pluralKind]` and record `teamWinners.set(name, item)`.
  - Returns `{ active: { skills, rules, commands, agents }, collisions }` (`collisions` is `Map<itemId, collision>`).

#### `opencode/resolved.js`
Atomic `resolved.json` reader/writer + read-only session loader (used by CLI & Desktop `setup`):
- `RESOLVED_VERSION = 1`.
- `readResolved(file)`:
  - Reads JSON; on missing or invalid returns `{ version: 1, generation: 0, updatedAt: null, items: [] }`.
- `writeResolved(file, lockFile, items, { contentChanged = true })`:
  - Acquires `lockFile` (`withLockRetry`), reads current generation, writes `{ version: 1, generation: current.generation + 1, updatedAt: new Date().toISOString(), items }` via `writeFileAtomic`.
  - Keeps the file and its generation when the items are the same and no copy was written to (`contentChanged: false`).
  - Returns the written manifest.
- `loadActiveFromResolved({ resolvedFile, projectDir, builtins, env, home, platform })`:
  - **Zero git calls, zero locks, zero writes, zero pause calculation!**
  - Calls `readResolved(resolvedFile)`.
  - Filters entries whose copy file exists and reads body from copy (`convert.readItemContent`); drops unreadable entries gracefully.
  - Discovers local items via `collisions.discoverLocalItems({ projectDir, env, home, platform })`.
  - Runs `collisions.resolveCollisions({ items, builtins, local })`.
  - Returns `{ generation: resolved.generation, active, collisions }`.

#### `opencode/manager.js`
Server-side orchestration (invoked ONLY via RPC handlers):
- `createManager({ configFile, dataDir, gitPath = 'git', env = process.env, home = os.homedir(), platform = process.platform, log = () => {}, onStateChanged = () => {} })`:
  - Uses `makeGit(gitPath)`, `lib/sync`, `lib/repos`, `lib/catalog`, `lib/selection`, `lib/pausing` with `OPENCODE_PAUSING_KINDS = Object.freeze(['script'])`, `lib/remoteErrors` (`withoutCredentials`, `redactUrls`), `lib/checkout.headOf`, `lib/polling.pollDelayMs`, `lib/contribute.branchNameError`.
  - Maintains per-repo runtime status map (`syncStatus`: `idle` | `syncing` | `ok` | `offline` | `error`, redacted error message, `lastSyncAt`, `defaultBranch`), cached `code` per repo key, and serialized mutation queue `enqueue(fn)`.
  - Internal helpers:
    - `loadCatalogsAndSelection(config)`:
      - Lists repos via `repos.listRepos({ repositories: config.repositories, localRepositories: [], pluginsRoot: paths.root, storage: paths.root, existingClones: ... })`.
      - Reads each existing clone's catalog (`catalog.readCatalog(desc.dir)`), assigns names (`repos.assignNames`), remembers names (`config.updateRepoNames`), merges catalogs (`repos.mergeCatalogs`), follows renames (`repos.normalizeIds` on `config.enabled` / `config.excluded`), and computes raw effective selection (`selection.effective(merged, user)`).
    - `evaluatePauses(descs, rawEff)`:
      - For each active managed repo with an existing `.git` checkout: reads `checkout = headOf(desc.dir)`, runs
        `pausing.loadPauses({ run, repoDir: desc.dir, cloneKey: desc.key, checkout, cacheFile, workRoot: paths.incomingDir, recordFile, rawEff, prefix: `${desc.name}:`, kinds: OPENCODE_PAUSING_KINDS, cachedCode })`.
      - A repository that can't be read gets an `error` instead: the others go on, and what it last published stays.
      - Computes `{ paused, held } = pausing.pausedItems({ code, record, eff: rawEff, prefix, kinds: OPENCODE_PAUSING_KINDS })`.
      - Returns per-repo `{ checkout, commit, code, record, paused, held }`.
    - `rebuildAndPublish()` (retries up to 3 times if `pauseStateMatches` detects a concurrent change):
      - Reads config; if invalid JSON, does NOT overwrite `resolved.json`, returns `{ ok: false, configError }`.
      - Loads catalogs, selection, and pauses.
      - Builds snapshot copies for every active managed plugin:
        - Holds `sync.withCheckoutLock({ lockFile: desc.lockFile, repo: desc.dir, log })` per repo.
        - Calls `copies.syncPluginCopy(...)` with `pauseStateMatches` verification and `held` set for each active plugin.
        - If any plugin returns `{ stale: true }`, aborts pass and retries from scratch (re-reading checkout & record!).
      - Collects all active supported items in deterministic order `(repoIndex, pluginName, itemId)`, pointing to their snapshot copy paths.
      - Calls `resolved.writeResolved(paths.resolvedFile, resolvedLockFile, items)`.
      - Calls `copies.gcCopies(paths.copiesDir, activeHolders)` AFTER `resolved.json` is published (so CLI never sees a deleted holder referenced by an older `resolved.json`!).
      - Calls `onStateChanged(written.generation, { changed })`: projects reload only when the generation moved.
      - Returns `{ ok: true, generation: written.generation }`.
  - Public RPC-backing methods:
    - `getState({ projectDir, builtins })`:
      - Returns `{ generation, configError, configFile, updateIntervalMinutes, repositories, plugins, pausedScripts }`:
        - Every repo has `{ key, name, url: withoutCredentials(url), branch, status, error: redactUrls(error), lastSyncAt, pluginCount, missing }`.
        - Every plugin has `{ id, name, displayName, description, repoKey, repoName, checked, indeterminate, pausedCount, collisionCount, items, pausedScripts, unsupported }`:
          - `checked` = `supportedItems.length > 0 && supportedItems.every(i => i.checked)` (or for empty plugins, `eff.active`).
          - `indeterminate` = `!checked && supportedItems.some(i => i.checked)`.
          - Each supported item has `{ id, kind, name, openCodeName, description, checked, collision, warnings }`.
        - Top-level `pausedScripts`: `[{ id, repoKey, repoName, pluginId, pluginName, rel, name, reason, skill }]`.
    - `syncNow({ startup = false, timed = false, repoKeys = null } = {})`:
      - Checks config; if invalid returns `{ configError }`.
      - Syncs managed repos in parallel (skipping any repo where `(startup || timed)` and `sync.recentlySynced(desc.stateFile, intervalMs)`).
      - Calls `sync.syncManaged(...)`, records redacted status, updates `state/<key>.json`.
      - Calls `rebuildAndPublish()`.
      - Returns `{ results, generation, configError }`.
    - `addRepository({ url, branch = '' })`:
      - Validates URL (`repos.repoUrlError`) and optional branch (`contribute.branchNameError(run, branch)`).
      - Adds entry to `team-plugins.json` via `updateConfig` (rejects duplicates with `validation`, rejects invalid config with `config_invalid`).
      - Runs `syncNow({ repoKeys: [newRepoKey] })`.
      - Returns updated state summary + `{ key, generation }`.
    - `removeRepository({ key })`:
      - Updates `team-plugins.json` via `updateConfig` removing matching repository (keeping `enabled`/`excluded` IDs intact!).
      - Acquires repo checkout lock and removes `repos/<key>/` (using `fsUtil.removeTree`), removes `state/<key>.json` and `code-cache/<key>.json`.
      - Runs `rebuildAndPublish()` (which also GCs copies for the removed repo).
      - Returns `{ removed: true, generation }`.
    - `toggleItem({ id, checked })`:
      - Validates `id` exists in merged catalog (`not_found` if unknown).
      - Captures current catalogs, raw effective selection, and pauses BEFORE modifying config.
      - When `checked === true`: calls `pausing.acceptTurnedOn` with `kinds: ['script']` for the target repo(s) (accepts scripts only for newly turned-on skills/plugins; never accepts already-paused scripts!).
      - Applies `selection.toggle(mergedCatalog, user, id, checked)` over the FULL catalog and writes `enabled`/`excluded` via `updateConfig`.
      - Runs `rebuildAndPublish()`.
      - Returns `{ generation }`.
    - `getDiff({ id })`:
      - Finds paused script entry across repos (`not_found` if not paused).
      - Reads `after` via `git show HEAD:<script.file>` (`{ trim: false }`).
      - For `reason === 'changed'`, reads `before` via `git show <acceptedCommit>:<script.file>` (`{ trim: false }`); for `'added'` or missing commit, `before = ''`.
      - Returns `{ id, path: rel, before, after, title: `${pluginName}: ${rel}`, status: reason === 'added' ? 'added' : 'modified' }`.
    - `acceptPaused({ ids })`:
      - Validates non-empty array of string `ids`.
      - Groups matching paused IDs by repository, calls `pausing.acceptPaused(..., { kinds: ['script'] })`.
      - Runs `rebuildAndPublish()`.
      - Returns `{ acceptedCount, generation }`.

#### `opencode/rpc.js`
Plain-object RPC definition (`id: 'team-plugins'`) and handler adapter:
- Error types declared on methods: `['validation', 'config_invalid', 'not_found', 'git_error', 'busy']`.
- Methods: `getState`, `syncNow`, `addRepository`, `removeRepository`, `toggleItem`, `getDiff`, `acceptPaused`, `reload`.
- `events: { stateChanged: {} }` (plain JSON schema `{ type: 'object', properties: { generation: { type: 'number' } } }`).
- Error wrapper converts thrown errors with `.code` matching a declared error type into `rpcCtx.error(err.code, redactUrls(err.message))`.

#### `opencode/index.js`
Main server plugin entrypoint (`module.exports = { id: 'team-plugins', setup }`):
- Pure read-only load on `setup(ctx)`:
  - Resolves `configFile` and `dataDir` from `paths.js` (respecting `OPENCODE_TEAM_PLUGINS_CONFIG` / `OPENCODE_TEAM_PLUGINS_DATA`).
  - Loads initial snapshot from `resolved.loadActiveFromResolved(...)` (no git calls, no sync, no locks!).
  - Captures built-in command names once via `ctx.command?.list ? await ctx.command.list() : []` (since `ctx.command.transform` receives `{ add }` only).
  - Registers transforms:
    - `ctx.skill.transform((editor) => { ... })`: gathers built-ins from `editor.list()`, resolves active skills against built-ins + local collisions, calls `editor.add({ id, name, description, content, path })` (`path` = copy `SKILL.md` path, `content` = stripped body).
    - `ctx.command.transform(({ add }) => { ... })`: registers active commands via `add({ name, description, execute })`; `execute(invocation)` extracts argument tail from `invocation.prompt.text`, runs `convert.expandCommandTemplate(body, args)`, and calls `await ctx.session.prompt({ ...invocation.prompt, sessionID: invocation.sessionID, text: expanded, delivery: invocation.delivery })`.
    - `ctx.session.hook('context', async (input) => { ... })`: pushes `{ type: 'text', text: rule.body }` for each currently loaded `alwaysApply` rule.
  - Registers RPC (`ctx.rpc?.register`) with a lazily created `manager` (so CLI sessions that never invoke RPC never even instantiate `manager` or touch git!).
  - `reload(force = false)`: checks `resolved.readResolved(paths.resolvedFile).generation`; if `force || nextGen !== loadedGen`, reloads `resolved.json` + local collisions, updates in-memory state, and calls `await ctx.skill.reload()`, `await ctx.command.reload()`.

---

### 3. Desktop GUI (`opencode/gui/`)

#### `opencode/gui/plugin.toml`
```toml
id = "team-plugins"
name = "Team Plugins"
version = "0.1.0"
contract = "1.23"
description = "Sync Cursor team plugin repositories (skills, rules and commands) in OpenCode."
capabilities = ["server-rpc"]
app = "app.js"
entry = "init.js"
```

#### `opencode/gui/app.js`
Process-wide app half (`plugin.defineApp`):
- Uses `Server = ctx.GetService('Server')`.
- Pure timer helper matching `lib/polling.js` bounds (5–10080 minutes, 0 disables periodic checks & offline retries, 5-minute offline retry) — self-contained inside `app.js` so Desktop's plugin sandbox never needs cross-package Node `require` paths!
- On startup: calls `Server.RpcAsync('team-plugins', 'syncNow', { startup: true })`, reads `updateIntervalMinutes` via `getState`, schedules periodic `syncNow({ timed: true })` timer (and offline retry when any repo is offline).
- Subscribes to `Server.OnEvent('rpc.team-plugins.stateChanged').Connect(...)` to refresh `updateIntervalMinutes` and reschedule timer when config changes.
- Cleanly exports helper factory for unit testing without requiring Desktop runtime.

#### `opencode/gui/init.js`
Per-window UI half (`plugin.defineWindow`):
- Uses `Server`, `Dialog`, `Diff`, `Layout`, `Toast` via `ctx.GetService(...)` and `ui` from `require('@opencode/ui')`.
- Helper `rpc(method, input)` calling `Server.RpcAsync('team-plugins', method, input)` returning `res.json.output` or surfacing `res.json.error.message` / `res.error`.
- Subscribes to `Server.OnEvent('rpc.team-plugins.stateChanged').Connect(...)`:
  - Calls `rpc('reload', {})` so this window's server instance reloads if `resolved.json` advanced.
  - Refreshes cached settings page state and calls `settingsPage.Refresh()`.
- Registers `ctx.AddCommand({ id: 'open-settings', title: 'Open Team Plugins settings', description: 'Manage team plugin repositories and selections', run: () => Layout.OpenSettings('team-plugins') })`.
- Registers `ctx.AddDialog({ id: 'script-diff', title: 'Script changes', size: 'large', render(view, props) { ... } })`:
  - Renders `ui.diffView({ diff: Diff.FromFiles([{ path, before, after, status }]), mode: 'unified' })` plus header/close & **Accept** button!
- Registers `ctx.AddSettingsPage({ id: 'team-plugins', title: 'Team Plugins', description: 'Sync team plugin repositories and pick active skills, rules and commands.', render(view) { ... } })`:
  - Lazily triggers initial `getState` load on first render; keeps expanded plugin map in memory.
  - Renders:
    1. **Toolbar**: **Sync now** button (`onPress`, `loading` while syncing), **Add repository** button (`onPress` → `Dialog.PromptAsync` for Git URL, then optional branch `Dialog.PromptAsync`, disabled when `configError`).
    2. **Config error banner** (when `state.configError`): displays file path + parse error + message that active plugins stay loaded from last sync until fixed.
    3. **Repositories** section: list of configured repos showing name, redacted URL, branch badge (if set), status/error badge, and **Remove** button (`Dialog.ConfirmAsync` with `destructive: true`, disabled when `configError`).
    4. **Paused scripts** section (when `pausedScripts.length > 0`): each paused script row with plugin name, relative path, `added`/`changed` badge, **Show changes** button (calls `getDiff`, opens `script-diff` dialog), and **Accept** button (calls `acceptPaused`).
    5. **Plugins** section: for each plugin, `ui.row` with `ui.checkbox({ text: displayName, checked, indeterminate, disabled: Boolean(configError), onChange })` + `ui.collapsible({ title, open, badge, onToggle }, children)` showing:
       - Supported items: indented `ui.checkbox` rows with kind badge (`skill` / `rule` / `command`), description, collision badge (naming winner), and warning badges (literal `` !`cmd` ``).
       - Paused scripts in this plugin (with **Show changes** & **Accept**).
       - **Not loaded in OpenCode** subsection listing `plugin.unsupported` with states and reasons.
- Exports testable pure controller/builder helpers (via a thin `opencode/gui/ui-helpers.js` or guarded module exports) so Node unit tests can exercise `app.js` and `init.js` directly with mock `@opencode/plugin` and `@opencode/ui`!

---

## Automated Tests (`test/`)

All run automatically by `node scripts/test.js` on Ubuntu, macOS, and Windows:

1. **`test/opencode-config.test.js`**:
   - XDG path resolution & `OPENCODE_TEAM_PLUGINS_CONFIG` / `OPENCODE_TEAM_PLUGINS_DATA` overrides.
   - Default config on missing file, valid read/write, BOM handling.
   - Invalid JSON returns `ok: false` without throwing, and `updateConfig` refuses to overwrite invalid JSON (`ConfigInvalidError`).
   - Concurrent `updateConfig` calls under `<config>.lock` preserve all updates.
   - `updateRepoNames` persists renamed repository names across calls.
2. **`test/opencode-convert.test.js`**:
   - Skill classification (frontmatter `name`, fallback folder name, error problems skipped).
   - Rule classification (`alwaysApply: true` loads; `globs`, `description`-only, manual, empty body, invalid frontmatter go to `unsupported` with reasons).
   - Command classification & `expandCommandTemplate`: `$ARGUMENTS`, `$1..$N`, quoted args, missing args → `""`, no-re-expansion of `$1` inside args, fallback append when no placeholder, literal `` !`cmd` `` with warning (never executed).
   - Agents: always unsupported, "Not converted".
   - Unsupported reporting: MCP servers, hooks, `plugin.json`-declared `commands`/`agents`/`mcpServers`.
3. **`test/opencode-collisions.test.js`**:
   - `discoverLocalItems`: walks project ancestors (`.opencode`, `.claude`, `.agents`, `opencode.json`, `opencode.jsonc`), global config (`XDG_CONFIG_HOME/opencode`, `~/.claude`, `~/.agents`), and managed dir for skills, commands, agents, and `mode`/`modes`.
   - `resolveCollisions`: built-in wins, personal/project wins, deterministic team order wins (repo order → plugin name → item ID) with winner reported, `alwaysApply` rules never collide and keep deterministic order.
4. **`test/opencode-copies.test.js`**:
   - One-way snapshot copy mirrors non-held files, skips `.git`/`node_modules`/`__pycache__` and symlinks escaping plugin root, deletes removed files.
   - **Held-script safety**:
     - Newly added unaccepted script is omitted from copy.
     - Changed unaccepted script keeps existing accepted copy file (verified by `gitBlobOid` in `record.accepted`).
     - Changed unaccepted script on a fresh/empty copy dir restores last accepted blob from git via `record.items` (verified in `record.accepted`), or omits it if no accepted blob exists — NEVER writes unaccepted `HEAD` script.
   - **`pauseStateMatches` race guard**: returns `{ ok: false, stale: true }` if `HEAD` or `record.revision` changes before or during copy sync.
   - `gcCopies` removes stale holders and preserves active ones.
5. **`test/opencode-manager.test.js`**:
   - End-to-end against local bare git fixtures (`scripts/make-test-repo.js` / `test/helpers.js`):
     - `addRepository` clones, baselines `kinds: ['script']` only (verifying Request 70 → 71 invariant: MCP servers are NOT in `accepted`!), rejects duplicate/invalid URLs, redacts credentials in `getState`.
     - `toggleItem`: ticking plugin enables whole plugin; ticking individual supported item does NOT auto-promote to whole-plugin `<repo>:<plugin>`; ticking a plugin while a script is paused NEVER accepts the paused script.
     - Push a text edit + a script edit + a new script by another author → `syncNow` updates text in copy + `resolved.json`, keeps old script in copy, omits new script, lists both in `pausedScripts`; `getDiff` returns exact `before`/`after`; `acceptPaused` accepts only specified ID, updates copy + `resolved.json`.
     - Own commits auto-trust scripts without pausing.
     - Invalid `team-plugins.json` keeps `resolved.json` intact, surfaces `configError` in `getState`, and blocks `addRepository` / `removeRepository` / `toggleItem`.
     - `removeRepository` deletes clone and copies, updates `resolved.json`, keeps `enabled`/`excluded` IDs.
     - Rename-following (`marketplace.json` `renamed` + repo rename).
     - CLI read-only load path (`loadActiveFromResolved` + `opencode/index.js` `setup()`): loads skills, `alwaysApply` rules, commands from `resolved.json` with **zero git calls** and **zero writes**, executes command via `ctx.session.prompt`, injects `alwaysApply` rules as `{ type: 'text', text }` in context hook, reloads on `reload` RPC when generation advances.
6. **`test/opencode-gui.test.js`**:
   - Mocks `@opencode/plugin`, `@opencode/ui`, `Server.RpcAsync`, `Server.OnEvent`, `Dialog.*`, `Diff.FromFiles`, `Layout.OpenSettings`.
   - Verifies `app.js` triggers startup sync, schedules periodic timer, and updates interval on `rpc.team-plugins.stateChanged`.
   - Verifies `init.js` registers `AddSettingsPage`, `AddCommand`, `AddDialog`; handles **Sync now** (`onPress`), **Add repository** (`Dialog.PromptAsync`), **Remove** (`Dialog.ConfirmAsync`), plugin checkbox (`checked`/`indeterminate`), item checkboxes, **Show changes** (`getDiff` + `Diff.FromFiles` + `Dialog.Open` + `ui.diffView`), **Accept** (`acceptPaused`), `configError` banner blocking mutations, and live refresh + `reload` RPC on `rpc.team-plugins.stateChanged`.
7. **`test/opencode-package.test.js`**:
   - Builds `.tgz` via `scripts/package-opencode.js`, verifies archive entries, extracts to an isolated temp directory outside the
     repo, confirms `require(extracted)` loads `{ id: 'team-plugins', setup }` cleanly with zero external dependencies, confirms
     `exports['.']` and `exports['./gui-experimental']` resolve, confirms `plugin.toml` version matches `opencode/package.json`,
     and confirms Cursor's `scripts/package.js` includes nothing from `opencode/`.
8. **`scripts/release_test.py`**:
   - Add test confirming `scripts/release.py` accepts `RELEASE_ASSET` as well as `VSIX`.

---

## Documentation Updates

- **`opencode/README.md`**: install instructions (npm / `opencode plugin add` / tarball / `~/.config/opencode/plugins/`),
  configuration (`team-plugins.json`), what loads & what doesn't (with conversion notes), script pausing, CLI vs Desktop
  differences (including per-project collision behavior and Desktop approval caveats).
- **`docs/development.md`**: add OpenCode plugin section (layout, `scripts/package-opencode.js`, `opencode-v<version>` release
  process, `OPENCODE_TEAM_PLUGINS_CONFIG` / `OPENCODE_TEAM_PLUGINS_DATA`).
- **`docs/code-shape.md`**: document OpenCode 2.6.7 runtime quirks discovered in probes (`command.transform` `{ add }` only,
  `execute` return value discarded → `ctx.session.prompt`, config-after-plugin
  load order, `rpc.register` declared error types, `defineApp` vs `defineWindow`).
- **`AGENTS.md`**: add concise `opencode/` + `scripts/package-opencode.js` summary; keep strictly under 24,000 bytes.

---

## Verification

1. `node --check extension.js` and syntax-check all `opencode/**/*.js`
2. `node scripts/test.js` (all existing + new OpenCode tests pass)
3. `biome lint --error-on-warnings extension.js lib opencode scripts test`
4. `python3 scripts/live_check_test.py && python3 scripts/check_vsix_test.py && python3 scripts/release_test.py`
5. `node scripts/package.js` (Cursor VSIX untouched) and `node scripts/package-opencode.js` + `--verify`
6. `wc -c AGENTS.md` (< 24,000 bytes)
7. Live verification in OpenCode Desktop AND OpenCode CLI on macOS against a bare test repo built with
   `scripts/make-test-repo.js` (add repo, tick plugin, verify skill + `alwaysApply` rule + command in both Desktop and
   CLI; push text edit + script edit, verify text updates live while old script stays in copy until diffed in `ui.diffView` and
   accepted).
