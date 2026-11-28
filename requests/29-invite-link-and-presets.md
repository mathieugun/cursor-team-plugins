# 29. Invite link and presets

Picked from `ideas.md` (top pick 1) on 2026-11-28. Not designed yet: this file holds the request, the brainstorm and
what the probes showed.

## Request

**Copy invite link** gives a `cursor://mathieugun.cursor-team-plugins/add?url=…&preset=…` link
(`registerUriHandler`): the champion posts it in the team chat, and one click adds the repository and ticks the
preset's plugins. `marketplace.json` declares named presets ("backend", "data") and file patterns per plugin (for
example `**/*.py`): a new user picks a preset in one click, and a matching project suggests the plugin.

## Brainstorm (2026-11-28)

- The link is only worth it if it also installs the extension: if a teammate has to install it first, posting the link
  or the repository URL makes little difference. The probes below show that it does install it.
- Three parts that stand on their own:
  1. **Presets in `marketplace.json`**: when a repository is added (however it was found), a quick pick offers its
     presets. Presets follow the person's role; project lists (`projectPlugins`) follow the codebase, so they don't
     overlap.
  2. **File patterns per plugin**: a weaker signal, to suggest plugins in a project that has no list.
  3. **The invite link**: adds the repository and applies a preset.
- Rejected: recommending the extension in `.vscode/extensions.json` from **Add to this project**. Pushing people to
  install something puts them off rather than convincing them.
- Open: chat apps (Slack, Teams) may not make a `cursor://` link clickable, and a browser asks "Open Cursor?" first.
  An `https://` page that redirects to the link would fix the first, but it is something to host.

## What the probes showed (Cursor 3.32.10, 2026-11-28)

Static reading of `workbench.desktop.main.js` and `main.js`, then three live runs in isolated instances (own
`--user-data-dir` and `--extensions-dir`, the link passed with `--open-url`; the remote runs used Remote-SSH to a Linux
host with `remote.SSH.serverInstallPath` pointing at a throwaway server folder). The published 0.9.1 has no URI
handler, so the runs show the install, not the link reaching the extension.

| Link opened in | Extension already installed | Result |
|---|---|---|
| A local window | Nowhere | Install prompt naming the link, then "trust publisher mathieugun?"; installs locally from the gallery and activates without a reload |
| A Remote-SSH window | Nowhere | The same two dialogs; installs on the remote server only (the local extensions folder is untouched) and activates there without a reload |
| A Remote-SSH window | Locally only | **No dialog at all**; installs on the remote and activates there without a reload |

How Cursor handles a `cursor://<publisher>.<name>/…` link (`extensionUrlHandler`):

- **Which window**: the link goes to the window named by a `windowId` query parameter, else to the last active window,
  local or remote (`URLHandlerRouter`). Where the extension lands follows from that window.
- **Extension missing**: Cursor skips its "Allow '{0}' extension to open this URI?" question and runs
  `workbench.extensions.installExtension` with a justification ("This extension wants to open a URI:" + the link,
  button **Open URI**), which shows the install prompt. The publisher trust dialog follows the first time. After the
  install it hands the link to the extension as trusted (no Allow question); if the extension isn't running yet it
  offers **Reload Window and Open** (not seen in the runs: the extension activated at once on `onStartupFinished`).
- **Where it installs**: by extension kind (`getInstallableExtensionManagementServers`). Ours is `workspace`, so in a
  remote window it goes to the remote server, which is where it has to run.
- **Installed locally, opened in a remote window**: the local copy is disabled by its kind there, so the window sees no
  running extension and runs the install command. That command takes a shortcut for an extension disabled by kind:
  `installFromGallery` on the server that can run it, with no justification, so no prompt. The publisher was already
  trusted. Then the link goes to the extension as trusted. The remote got 0.9.1 while the local copy had just
  auto-updated to 0.9.3 (likely a cached gallery answer; auto-update fixes it later).
- **Already installed and running**: Cursor asks "Allow … to open this URI?" (with "Do not ask me again for this
  extension") unless the extension was trusted before.
- **Encoding**: Cursor decodes the query once (`uri.query` reads
  `url=https://example.com/org/team.git&preset=backend`), so a repository URL containing `&` or `=` would be
  ambiguous. Encode the values twice, or carry one base64url parameter.
- **Settings**: `teamPlugins.repositories` is `application` scope, so a repository added from a remote window lands in
  the local user settings and every window sees it; only the extension itself is per side.

## Consequences for the design

- The handler must ask before it adds a repository or enables anything: in the third case Cursor asks nothing before
  the extension gets the link. The confirmation shows the URL and what the preset enables, MCP servers and hooks in
  particular (they run commands).
- A teammate who clicked the link in a local window and later opens a Remote-SSH window can click it again there to
  get the extension on the remote.

## Not tested yet

- The link reaching the extension after the install (the handler registered in `activate`; Cursor buffers the link
  for 5 minutes until a handler registers).
- Clicking the link from a chat app or a browser rather than `--open-url`.
- Cursor not running when the link is clicked.
