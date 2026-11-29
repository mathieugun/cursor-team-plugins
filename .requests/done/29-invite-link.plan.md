# Plan: 29. Invite link

## Context
- Repository: `cursor-team-plugins` (branch `request/29-invite-link`)
- Request file: `29-invite-link.md`
- Workflow notes: `.claude/implement.md`
- Version: `0.9.3` (unchanged; version is bumped on `main` at release time)
- Files involved:
  - New: `lib/invite.js` (pure invite-link builder, parser, and validator)
  - New: `test/invite.test.js` (unit tests for `lib/invite.js`)
  - New: `test/live/invite-link.live.js` (isolated Cursor live scenario)
  - Modified: `extension.js` (`realUi` lines 78–89, `addRepositoryEntry` lines 2197–2206, `registerCommands` lines 4132–4146, `makeTestUi` lines 4770–4801, `testHook` lines 4875–4946, `activate` lines 4948–5063)
  - Modified: `package.json` (`contributes.commands`, `contributes.menus["view/item/context"]`)
  - Modified: `README.md`, `docs/development.md`, `docs/code-shape.md`, `AGENTS.md`

## Measured facts (don't measure them again)
- Cursor 3.32.10 `product.json` sets `urlProtocol: "cursor"`; `vscode.env.uriScheme` reads `environment.appUriScheme` (`extensionHostProcess.js`).
- Cursor's `extensionHostProcess.js` `$handleExternalUri` calls `n.handleUri(C.revive(r))` inside a synchronous `try/catch` and does **not** await a returned Promise: `handleUri` must catch its own async errors to avoid unhandled rejections.
- Cursor 3.32.10 probes (`29-invite-link.md`, 2026-11-28):
  - `cursor://mathieugun.cursor-team-plugins/add?...` installs the extension from the gallery when missing (locally or on Remote-SSH, by `extensionKind: ["workspace"]`) and activates it without a reload.
  - When installed locally and opened in a Remote-SSH window, Cursor installs on the remote and delivers the URI with **no dialog at all**, so the handler must always confirm with the user before modifying settings or cloning.
  - Cursor decodes `uri.query` once (`URI.parse`), so a repository URL or branch containing `&`, `=`, `+`, `#`, or `%` would be ambiguous or corrupted unless double-encoded.
- `test/package.test.js` enforces that `README.md` only uses `http:`, `https:`, or `mailto:` in Markdown `[text](url)` links: write `cursor://...` in backticks, never as a Markdown link.

## Design

### 1. Pure module: `lib/invite.js`
Exports: `{ buildInviteLink, parseInviteUri }`. Never requires `vscode`. Uses `{ withoutCredentials }` from `./remoteErrors`.

- **`buildInviteLink({ scheme = 'cursor', extensionId = 'mathieugun.cursor-team-plugins', url, branch = '' })`**:
  - Clean `url` with `withoutCredentials(String(url || '').trim()).trim()`.
  - If empty, throws `new Error('Repository URL is empty')`.
  - Clean `branch` with `String(branch || '').trim()`.
  - Double-encode values: `const enc = (v) => encodeURIComponent(encodeURIComponent(v));`.
  - Query: `url=${enc(cleanUrl)}` plus `&branch=${enc(cleanBranch)}` when `cleanBranch` is non-empty.
  - Return `${scheme}://${extensionId}/add?${query}`.

- **`parseInviteUri(uri)`**:
  - Accepts an object `{ path, query }` (compatible with `vscode.Uri`).
  - Path check: `const p = String((uri && uri.path) || '').replace(/\/+$/, '');` — if `p !== '/add'`, return `{ ok: false, error: 'Unsupported invite link path.' }`.
  - Query parsing (do **not** use `URLSearchParams`, which converts literal `+` to a space):
    - Split `String((uri && uri.query) || '')` on `&`, skipping empty parts.
    - For each part, split on the first `=` (`idx = part.indexOf('=')`); if `idx < 0`, key is `part` and raw value is `''`.
    - Decode each value once with `try { decodeURIComponent(raw) } catch { raw }`. Keep the first value per key (`params.has(key)`).
  - Read `rawUrl = (params.get('url') || '').trim()` and `branch = (params.get('branch') || '').trim()`.
  - Validation:
    - If `!rawUrl`: return `{ ok: false, error: 'Missing repository URL.' }`.
    - If `/[\x00-\x1f\x7f]/.test(rawUrl)`: return `{ ok: false, error: 'Invalid repository URL.' }`.
    - Strip credentials: `const url = withoutCredentials(rawUrl).trim();`.
    - If `!url` or `url.startsWith('-')`: return `{ ok: false, error: 'Invalid repository URL.' }`.
    - If `branch && (branch.startsWith('-') || /[\x00-\x20\x7f]/.test(branch))`: return `{ ok: false, error: 'Invalid branch name.' }`.
  - Return `{ ok: true, url, branch }`.

### 2. Clipboard helper on `ui` (`extension.js`)
- Add `writeClipboard: (text) => vscode.env.clipboard.writeText(text)` to `realUi` (lines 78–89).
- Add `writeClipboard: make('writeClipboard', (args) => ({ record: { text: args[0] } }))` to `makeTestUi()` (lines 4770–4801).
- `redactingUi` spreads `...base`, so `ui.writeClipboard` passes through unchanged.

### 3. Command: `teamPlugins.copyInviteLink` (`extension.js`, `package.json`)
- `package.json`:
  - Add command `{ "command": "teamPlugins.copyInviteLink", "title": "Copy invite link", "category": "Team Plugins" }`.
  - In `menus["view/item/context"]`, add `{ "command": "teamPlugins.copyInviteLink", "when": "view == teamPlugins.plugins && viewItem =~ /^repo\\.(managed|local)$/", "group": "1_repo@2" }` and move `teamPlugins.removeRepository` to `"group": "1_repo@3"`.
- `extension.js`:
  - `copyInviteLinkCommand(arg)`:
    - Pick repository via `pickRepo(arg, { filter: (x) => x.kind !== 'drafts', placeHolder: 'Repository to copy an invite link for' })`. If none, return.
    - For `d.kind === 'managed'`: `url = d.url`, `branch = d.branch || ''`.
    - For `d.kind === 'local'`: read `path.join(d.dir, '.git', 'config')` (try/catch) and extract `originUrl(text)` (from `lib/repos.js`), `branch = ''`. If empty, call `ui.showWarningMessage(\`Team plugins: ${labelOf(d)} has no origin remote URL to share.\`)` and return.
    - Build link via `invite.buildInviteLink({ scheme: vscode.env.uriScheme || 'cursor', extensionId: context.extension.id, url, branch })`.
    - `await ui.writeClipboard(link)`.
    - `ui.showInformationMessage(\`Team plugins: copied invite link for ${labelOf(d)} to the clipboard.\`)`.
  - Register `teamPlugins.copyInviteLink` in `registerCommands(context)`.

### 4. URI handler (`extension.js`)
- Helper `findConfiguredRepo(normalizedUrl)`:
  - Checks `listConfigured()` (or `descs` / `listConfigured()`):
    - First, any managed repository (`d.kind === 'managed' && !d.duplicateOf && d.normalized === normalizedUrl`).
    - Second, any local repository (`d.kind === 'local' && !d.duplicateOf`) whose `<d.dir>/.git/config` `originUrl` normalizes to `normalizedUrl` (also check `d.normalized === normalizedUrl` in case the invite URL is a local path).
  - Returns the matching descriptor `d`, or `null`.
- `handleInviteUri(uri)`:
  - `const parsed = invite.parseInviteUri(uri);`
  - If `!parsed.ok`:
    - `log(\`invite link rejected: ${parsed.error}\`);`
    - `ui.showWarningMessage(\`Team plugins: invalid invite link: ${parsed.error}\`);`
    - return.
  - `const { url, branch } = parsed;`
  - `const normalized = normalizeUrl(url);`
  - `const existing = findConfiguredRepo(normalized);`
  - If `existing`:
    - `const name = labelOf(existing);`
    - If `existing.kind === 'managed' && branch && existing.branch !== branch`:
      - `const current = existing.branch || 'the default branch';`
      - `const choice = await ui.showInformationMessage(\`Team plugins: ${name} is already configured (following ${current}, not ${branch}).\`, 'Open view');`
      - If `choice === 'Open view'`, `await vscode.commands.executeCommand(VIEW_COMMAND);`
      - return.
    - Else:
      - `const choice = await ui.showInformationMessage(\`Team plugins: ${name} is already configured. Pick its plugins in the Team Plugins view.\`, 'Open view');`
      - If `choice === 'Open view'`, `await vscode.commands.executeCommand(VIEW_COMMAND);`
      - return.
  - Not configured yet — modal confirmation:
    - `const detailLines = [url];`
    - If `branch`: `detailLines.push(\`Branch: ${branch}\`);`
    - `detailLines.push('Team plugins will clone this repository with your git credentials. Its plugins stay unticked until you enable them in the Team Plugins view.');`
    - `const choice = await ui.showInformationMessage('Add team plugin repository?', { modal: true, detail: detailLines.join('\n') }, 'Add repository');`
    - If `choice !== 'Add repository'`: return.
    - `await addRepositoryEntry({ url, branch });`
    - `await vscode.commands.executeCommand(VIEW_COMMAND);`
- In `activate(context)`:
  - Create handler:
    ```js
    const uriHandler = {
      handleUri(uri) {
        return handleInviteUri(uri).catch((err) => {
          log(`error handling invite link: ${err && err.stack ? err.stack : err}`);
          ui.showErrorMessage(`Team plugins: could not open invite link: ${err.message}`);
        });
      },
    };
    context.subscriptions.push(vscode.window.registerUriHandler(uriHandler));
    ```
  - Pass `uriHandler` into `testHook(context, uriHandler)` and expose `handleUri: (raw) => uriHandler.handleUri(vscode.Uri.parse(raw))` on the Test-mode hook.

## Impact
- `addRepositoryEntry` (`extension.js` lines 2197–2206): called unchanged by `handleInviteUri`, `addRepository`, `addProjectRepository`, and `createTeamRepository`. Plain **Add repository** behavior is unchanged (plugins start unticked).
- `redactingUi` (`lib/remoteErrors.js`): spreads `...base`, so `ui.writeClipboard` works without changing `lib/remoteErrors.js`.
- `package.json` `view/item/context` menu: `teamPlugins.removeRepository` shifts from `1_repo@2` to `1_repo@3` so **Copy invite link** sits between **Open repository folder** and **Remove repository**. No test hardcodes the menu group index.
- `scripts/package.js`: automatically includes `lib/invite.js` via `filesOf('lib')`.
- `scripts/test.js`: automatically runs `test/invite.test.js`.

## Not handled
- Auto-enabling plugins or presets on invite link (both invite links and plain **Add repository** leave plugins unticked; presets stay in `.requests/ideas.md`).
- Hosted `https://` redirect page for chat apps that do not linkify `cursor://` (documented in `README.md`: paste in a browser address bar or run `cursor --open-url "<link>"`).

## Tests

### Unit tests: `test/invite.test.js`
1. `buildInviteLink` basic HTTPS URL without branch -> `cursor://mathieugun.cursor-team-plugins/add?url=https%253A%252F%252Fgithub.com%252Forg%252Fteam.git`.
2. `buildInviteLink` with branch -> includes `&branch=<double-encoded>`.
3. `buildInviteLink` strips HTTP/HTTPS credentials and SSH passwords via `withoutCredentials`, while keeping SSH user (`git@github.com:org/team.git`).
4. `buildInviteLink` custom `scheme` and `extensionId`.
5. `buildInviteLink` throws on empty / whitespace-only URL.
6. Round-trip `buildInviteLink` -> simulated single decode (as Cursor's `URI.parse` does to `query`) -> `parseInviteUri`:
   - HTTPS URL, SSH `git@host:org/repo.git`, `ssh://` URL, Windows UNC / POSIX path.
   - URL containing `&`, `=`, `+`, `%20`, `#`, spaces.
   - Branch containing `/`, `+`, `&`, `=`, `%`.
7. `parseInviteUri` accepts hand-written single-encoded and unencoded queries (`url=https://github.com/org/team.git&branch=main`, and `+` in branch is preserved, not turned into a space).
8. `parseInviteUri` accepts `/add/` (trailing slash), rejects `/other` or empty path.
9. `parseInviteUri` rejects missing `url`, `url` starting with `-`, `url` with control chars (`\n`, `\r`, `\0`), `branch` starting with `-`, `branch` with whitespace or control chars.
10. `parseInviteUri` strips credentials from an incoming `url` before returning `{ ok: true, url, branch }`.
11. `parseInviteUri` handles malformed `%` sequence gracefully without throwing.

### Live scenario: `test/live/invite-link.live.js`
1. Setup: two bare test repos (`team.git` configured in settings as `team-test`; `team-two.git` created with `--name team-two` and NOT in settings).
2. Copy invite link on `team-test`: run `teamPlugins.copyInviteLink` -> `writeClipboard` called with `cursor://mathieugun.cursor-team-plugins/add?url=...`, info message shown; opening that link via `hook.handleUri(copied)` reports `already configured` with `Open view` button and does not duplicate `teamPlugins.repositories`.
3. Open invite link for `team-two` with modal **cancelled** (`responder` returns `undefined`): `teamPlugins.repositories` unchanged, `team-two` not cloned.
4. Open invite link for `team-two` with modal **confirmed** (`responder` returns `'Add repository'`): `teamPlugins.repositories` gains `team-two`, `team-two` clones and appears in tree, and its plugins (`review`, `docs`) are **unticked** (not registered).
5. Open an invalid invite link (`cursor://mathieugun.cursor-team-plugins/wrong?url=x` and `cursor://mathieugun.cursor-team-plugins/add?url=-bad`): warning message shown, settings unchanged.

## Keep in step
- `README.md`:
  - Under **Getting started** or a short **Invite link** subsection: explain **Copy invite link** (right-click a repository or Command Palette), what clicking the link does (installs the extension if needed — including on Remote-SSH when clicked in a remote window — asks to confirm, adds the repository with plugins unticked), and note that if a chat app does not make `cursor://` clickable, teammates can paste it in a browser address bar or run `cursor --open-url "<link>"`. Write `cursor://...` in backticks, never as a Markdown link.
- `docs/development.md`:
  - Mention `test/live/invite-link.live.js` and `handleUri` / `writeClipboard` in the live-test hook list.
- `docs/code-shape.md`:
  - Add a bullet explaining why invite links double-encode `url` and `branch` (Cursor's `URI.parse` decodes `uri.query` once), why `parseInviteUri` doesn't use `URLSearchParams` (`+` handling), why `handleUri` always confirms with a modal dialog (Cursor delivers links without prompting in Remote-SSH when installed locally), and why `handleUri` catches its own async errors (`$handleExternalUri` does not await it).
- `AGENTS.md`:
  - Add `invite` (`buildInviteLink`, `parseInviteUri`) to the `lib/` layout paragraph. Keep `AGENTS.md` under 24,000 bytes.

## Commands
- `node --check extension.js`
- `node scripts/test.js`
- `biome lint --error-on-warnings extension.js lib scripts test`
- `node scripts/live-test.js invite-link`
- `python scripts/live_check_test.py`

## Hand checks
What the live scenario cannot test: OS/Cursor `--open-url` routing to `registerUriHandler` in the user's Cursor, window focus, and the real clipboard + modal dialog look.

### Setup
- Build VSIX (`node scripts/package.js`) and install in the user's Cursor (`python scripts/live_check.py install`, with user OK).
- Back up settings (`python scripts/live_check.py settings backup <scratch>/backup`).
- Create two bare fixture repositories in `<scratch>/repos`: `team-one.git` and `team-two.git` (`--name team-two`), served over a local `git http-backend` server (`http://127.0.0.1:<port>/team-one.git` and `http://127.0.0.1:<port>/team-two.git`, since invite links only accept network Git URLs).
- Configure `http://127.0.0.1:<port>/team-one.git` in `teamPlugins.repositories` (leave `team-two.git` unconfigured).

### Test 1: Copy invite link and open it via `--open-url` (already configured)
Window: any
1. Open the **Team Plugins** view, right-click `team-test`, and click `Copy invite link`.
2. Check the clipboard — it starts with `cursor://mathieugun.cursor-team-plugins/add?url=http%253A%252F%252F127.0.0.1`.
3. In a terminal, run `cursor --open-url "<the copied link>"` (or paste it in a browser address bar and accept **Open Cursor**).
4. If Cursor asks "Allow Team plugins to open this URI?", click `Open`.

Expected:
- 👁 Notification says `Team plugins: copied invite link for team-test to the clipboard.` after step 1.
- 👁 After step 3–4, Cursor comes to the front with the **Team Plugins** view open and `team-test` selected, and a short notification says `Team plugins: team-test is already configured. Pick its plugins in the Team Plugins view.` (no **Open view** button).
- 📋 `live_check.py status --since install` shows no errors and `teamPlugins.repositories` still has only `team-one.git`.

### Test 2: Open an invite link for a new repository via `--open-url`
Window: any
1. In a terminal, run `cursor --open-url "<pre-built link for http://127.0.0.1:<port>/team-two.git>"`.
2. If Cursor asks to allow the URI, click `Open`.
3. In the modal dialog `Add team plugin repository?`, check that the URL of `team-two.git` and the unticked-plugins note are shown, then click `Add repository`.

Expected:
- 👁 Modal dialog shows the URL and says plugins stay unticked until enabled.
- 👁 After clicking `Add repository`, the **Team Plugins** view opens, `team-two` clones, appears with all its plugins unticked, and is selected/revealed once the first sync finishes.
- 📋 `live_check.py status --since install` shows `team-two` cloned, 0 registrations for `team-two:*`, and `teamPlugins.repositories` contains `team-two.git`.

### Cleanup
- Stop the local `git http-backend` server.
- Run `python scripts/live_check.py settings diff <scratch>/backup` (verify only the test changes), then `settings restore <scratch>/backup`, then `settings diff` (no difference).
- Remove `<scratch>/repos` and `<scratch>/backup`.

## Don't
- Do not commit anything.
- Do not edit `.requests/29-invite-link.md` or `.requests/29-invite-link.plan.md`.
- Do not add npm dependencies, TypeScript, or a bundler.
- Do not run `cursor --install-extension` or launch the user's own Cursor.
- Do not put `cursor://...` inside a Markdown `[text](url)` link in `README.md` (`test/package.test.js` will fail).
- Fix any Biome lint warnings (no unused variables or parameters; prefix positional unused params with `_`).

## Changes after review (round 2, 2026-11-29)
- **Network URLs only (`lib/invite.js`)**:
  - Add `isNetworkGitUrl(url)`: rejects empty strings, control chars, leading `-`, `<transport>::` prefixes (`TRANSPORT.test(s)` from `./remoteErrors`), local paths (`C:\...`, `/...`, `\\host\share`, `//host/share`), `file:` URLs, and other non-Git schemes. Accepts only `https://`, `http://`, `ssh://`, `git://` (with non-empty host) and SCP-style `[user@]host:path` (host length > 1, not starting with `-`, non-empty path not starting with `//` or `\\`).
  - Both `buildInviteLink` and `parseInviteUri` enforce `isNetworkGitUrl`.
  - Add pure helpers in `lib/invite.js` and export `{ isNetworkGitUrl, buildInviteLink, parseInviteUri, inviteTarget, findConfiguredRepo, alreadyConfiguredMessage }`:
    - `inviteTarget(d, { readOrigin })`: handles managed/local/drafts, reads origin for local, strips credentials, checks `isNetworkGitUrl`, returns `{ ok, url, branch }` or `{ ok: false, error }`.
    - `findConfiguredRepo(configured, normalizedUrl, { readOrigin, platform })`: finds matching managed or local repository (by normalized URL or origin).
    - `alreadyConfiguredMessage(existing, { label, branch })`: builds the short already-configured notification text (with branch mismatch note when applicable).
- **Shared `localOrigin(d)` helper (`extension.js`)**:
  - Extract one `localOrigin(d)` helper that reads `.git/config` and also resolves `.git` file `gitdir:` pointers (plus `commondir` for git worktrees). Use it in `addToProjectCommand`, `copyInviteLinkCommand`, and `findConfiguredRepo`.
- **Reveal repository in view (`extension.js`)**:
  - Add `getParent(node)` and `findById(id)` to `PluginTree` (tracking parent links while building the tree in `getChildren`).
  - Add `revealRepo(repoKey)`: opens `VIEW_COMMAND`, finds `repo:<repoKey>`, calls `treeView.reveal(node, { select: true, focus: true, expand: true })`, and records the revealed id in Test mode (`hook.reveals()`).
  - Already-configured invite link: calls `revealRepo(existing.key)` and shows `alreadyConfiguredMessage(...)` with no **Open view** button.
  - New repository confirmed via invite link: tracks `pendingRevealRepos.add(normalized)` and calls `revealRepo(d.key)` in `doRefresh` once that repository's first sync and `doApply()` finish.
- **URI handler error handling (`extension.js`)**: guard `err && err.message ? err.message : String(err)`.
- **Activation events (`package.json`)**: add `"onUri"` to `activationEvents`.
- **Docs (`README.md`, `docs/code-shape.md`, `docs/development.md`, `AGENTS.md`)**:
  - Move `### Invite link` in `README.md` below the "If a plugin with the same name is already installed from another marketplace..." paragraph; update wording to say the view opens on the repository; add one sentence noting the link uses the URL form (HTTPS or SSH) of whoever copied it.
  - Update `AGENTS.md` `invite` exports list, `docs/development.md` (`reveals` in hook list), and `docs/code-shape.md` (network-only URLs, `onUri`, `getParent` for `reveal`).
- **Tests (`test/invite.test.js`, `test/live/invite-link.live.js`)**:
  - `test/invite.test.js`: reject local paths, UNC shares, `//host/share`, `file://`, `fd::17`, `ext::sh -c ...`; test `isNetworkGitUrl`, `inviteTarget`, `findConfiguredRepo`, `alreadyConfiguredMessage` (including branch mismatch and local clone origin).
  - `test/live/invite-link.live.js`: serve the bare test repos over a local `http://127.0.0.1:<port>/` `git http-backend` server inside `run(t)` (closed in `finally`) so all tested invite links use real network `http://` URLs; verify `hook.reveals()` for both already-configured and newly-added repos; verify local-path invite links are rejected.
- **File hygiene (`.gitignore`)**: add `__pycache__/` to `.gitignore` and remove `scripts/__pycache__/`.
