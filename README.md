# Team plugins

**Share your team's Cursor rules, skills, commands, agents, MCP servers and hooks from git repositories, always up to
date, in every project.**

Without a shared home, a team's best Cursor rules and skills get copied from project to project, drift apart, and
improvements never reach everyone else. Team plugins keeps them in normal git repositories and brings them into Cursor:

- **One source of truth.** Follow one git repository per team (or several); the extension clones them and registers
  your selected plugins in each Cursor project.
- **Always current.** Repositories pull in the background (hourly by default), with notifications and diffs showing
  what changed.
- **Review before it runs.** Hooks, MCP servers and scripts that a teammate changed stay paused until you tick them.
- **Only what you need.** Tick whole plugins or individual skills, rules, commands, agents, MCP servers and hook
  groups, with an estimate of their per-chat context cost.
- **Private project choices.** Start from a personal preset and tick or untick items just for this project.
  Your teammates keep their own setup.
- **Temporary tools.** Add a skill or a debugging preset to one window and clear it when you're done.
- **Improve skills in place.** Edit a team skill (or ask the agent to) while working; review it under **Local
  changes**, then **Commit and push** or **Push to a new branch…** and open a pull request.
- **Author and share.** Create local drafts, scaffold new items, inspect items loaded **Outside team plugins**, and
  promote project rules or skills into a team plugin with one click.

<p align="center">
  <img src="https://raw.githubusercontent.com/mathieugun/cursor-team-plugins/main/docs/media/demo.gif" alt="Edit a shared team skill in place, review the diff under Local changes, and push to a branch" width="944">
</p>

**Using OpenCode too?** A companion plugin loads the same repositories there: see
[Team plugins for OpenCode](https://github.com/mathieugun/cursor-team-plugins/blob/main/opencode/README.md).

> **Editor windows only.** The plugins you tick don't reach Cursor's Agents Window, although the Team Plugins view in the
> editor still shows them ticked: their skills, rules and MCP servers are missing there. Run your agents from an editor
> window (from the Agents Window: **Open IDE** in the Command Palette).

## Install

### From Cursor's marketplace (recommended)

1. Open the Extensions view (`Ctrl+Shift+X`, `Cmd+Shift+X` on macOS).
2. Search for **Team plugins** (publisher `mathieugun`) and click **Install**.

Also listed on Open VSX: https://open-vsx.org/extension/mathieugun/cursor-team-plugins

### From a VSIX file

Download `cursor-team-plugins-<version>.vsix` from https://github.com/mathieugun/cursor-team-plugins/releases, then
install via **...** > **Install from VSIX...** or `cursor --install-extension cursor-team-plugins-<version>.vsix` and
reload. (VSIX installs do not auto-update.)

### Remote-SSH windows

In a Remote-SSH window, Cursor's agent runs on the remote machine. Click **Install in SSH: \<host\>** in the remote
window's Extensions view and reload. Repositories are cloned on the remote machine using its git credentials.
Your personal presets and project choices stay on the remote host. Computers connecting to the same remote
account share them. Your local windows have their own presets.

## Getting started

Cursor opens a guided walkthrough after install (reopen anytime via **Team Plugins: Get started**):

1. **Check git.** Git 2.38+ must reach your repository without prompting (`git clone <url>` works non-interactively;
   see "Repository access" below). Run **Team Plugins: Check git** to verify git and your commit name/email.
2. **No team repository yet?** Run **Team Plugins: Create team repository...** to build one from your existing
   `.cursor` rules, skills, commands, agents and MCP servers.
3. **Add the repository.** Open **Team Plugins** in the activity bar and click **Add repository**, or add URLs to
   `teamPlugins.repositories`.
4. **Pick your plugins.** Open **Team Plugins** in the activity bar. When nothing is selected yet, **My setup** offers
   **Choose a preset…**, **Browse catalog…** and **Add temporarily…**. Choose a preset, or skip it and expand a
   repository under **Catalog** to tick plugins or individual items directly. Your choices are available immediately in
   new chats.

No team repository to follow yet? Run **Team Plugins: Try the sample catalog**: it adds a small catalog bundled with the
extension (plugins `review` and `writing`, nothing to clone) and offers a sample project. Open the
sample project (**Team Plugins: Open the sample project**), tick `review` there and ask a new chat to `Review cart.js`. The answer
starts with a line that shows the shared skill was used. Remove the sample with **Remove repository**. An edited sample
keeps your edits. If a sample destination uses a linked directory, including a Windows junction, the command reports
the path and stops before adding the catalog or opening the project.

If a plugin with the same name is already installed from another marketplace, remove the duplicate so only one provides
it.

### Invite link

Right-click a repository (or run **Team Plugins: Copy invite link**) to share a
`cursor://mathieugun.cursor-team-plugins/add?...` link. Copied invite links always point to the team's default branch.
Opening it installs the extension if needed, asks before adding the repository and opens **Team Plugins**.
**Copy invite link** can suggest a team preset, even for someone who already follows the repository.
The suggestion appears first in the picker. Previewing it activates nothing. If
a chat app doesn't link `cursor://` URLs, paste it in a browser address bar or run `cursor --open-url "<link>"`.

### Presets

Click the preset name at the top of **My setup** or run **Team Plugins: Choose or manage presets…**.
The picker shows your presets and the team's, with the source, item count and estimated context per chat.
You and a team can both have a preset called Backend.

New projects follow your default. The initial **Default** preset starts empty for new users. On upgrade,
the extension imports your previous global ticks and exclusions once and leaves the original settings alone.

- Choose **Use in this project** to switch presets. Items supplied only by the previous preset go away.
  Your project's additions and exclusions stay. **Use default** follows your default again. **Make default**
  changes only projects following the default.
- **New preset…** and **Edit…** let you pick items across repositories. The editor shows the preset's own
  choices. Select current items individually and tick **Follow future items** for any plugin whose new
  items you also want. Selecting the last current item never enables future items. Leave unavailable choices
  checked to keep them for when you switch back to another branch or reconnect a repository.
- **Duplicate** makes an independent copy. **Rename** keeps the preset selected in every project using it.
  Before **Delete**, choose a replacement if the preset is in use.
- **Save current setup as…** creates a personal preset from your selection, including project customizations,
  and leaves this project as it was. For whole plugins, choose **Only current items** to keep today's list
  or **Follow whole plugins** to include future items too. A plugin that only declares commands, agents or MCP servers
  in `plugin.json` has no items to list, so it stays whole.
- **Save customizations to preset…** previews changes to the current preset for every project that uses it.
  Saving clears this project's customizations, including redundant ones. Other projects keep their own.
  To discard your customizations instead, use **Reset project customizations**.

### Team presets

When you add a repository or follow an invite, choose a team preset to preview its contents, or press
`Esc` to skip. You can also right-click a repository and choose **Browse team presets…**.
If a plugin can only be copied whole, the preview lists it by name and shows that future items are
included. Select the plugin to read its `plugin.json`.

- **Make a personal copy…** saves the preset privately. **Copy and use in this project…** also offers to
  replace your current preset and shows what you'll gain and lose. The team's later edits to its list
  leave your copy alone. You'll still receive updates to the items you selected.
- Review new MCP servers and hooks before switching. They can run commands on your machine.
  Code paused after an update still needs its own review.
- To share a selection, right-click the repository and choose **Save as team preset…**. Review the
  included and omitted choices for that repository. Whole plugins with exclusions are saved as individual
  items. **Remove team preset…** removes an entry. During a sync, you can preview either edit right away.
  The file is updated after the sync finishes. If the sync brings in new commits, a save is refused and you review it
  again. A removal is refused only if that preset changed.
  Review **Local changes** and use **Commit and push** to publish your edits.
- The view and pre-push checks flag unknown names, and the picker skips them. Renaming a plugin or an item
  from the view updates the team presets that name it.

Team presets live under `teamPresets` in the repository’s chosen marketplace file.
Use IDs relative to that repository. Cursor ignores this key.

```json
{
  "name": "acme",
  "plugins": [{ "name": "review", "source": "./review" }, { "name": "docs", "source": "./docs" }],
  "teamPresets": {
    "reviewer": { "description": "Code review helpers", "enable": ["review"] },
    "writer": { "description": "Documentation", "enable": ["docs", "review/skills/code-review"] }
  }
}
```

## Compared with Cursor's team marketplaces

Cursor has two built-in options (https://cursor.com/docs/plugins): a team marketplace in Cursor's dashboard, and
**Import from Disk** in **Customize**. Team plugins reads the same `.cursor-plugin/` format, so existing repositories
work as-is (enable each plugin from one place only).

| | Team marketplace | Import from Disk | Team plugins |
| --- | --- | --- | --- |
| **Setup** | Cursor dashboard, Teams & Enterprise plans (admins only on Enterprise) | Each person clones and imports (requires admin setting on Enterprise) | Anyone with the URL adds it; follow as many repositories as you need |
| **Git host** | GitHub, GitLab, Bitbucket or Azure DevOps | Any git server, cloned by hand | Any git server your git can reach (including self-hosted/on-prem), local folder or network share |
| **Updates** | On startup/focus; auto-sync via GitHub App, otherwise manual **Refresh** | Pinned copy: pull, remove, re-import, reload and re-tick | Background pull every hour (or **Sync now**) with your git credentials |
| **What changed** | Not shown | Not shown | Notifications ("Alice updated code-review"), `N`/`M` badges and diffs |
| **Granularity** | Whole plugins (MCP toggleable) | Whole plugins (MCP toggleable) | Whole plugins or individual skills, rules, commands, agents, MCP servers and hook groups, with context cost |
| **Per project** | Chosen per user | Chosen per user | Private customizations over a personal preset |
| **Improving a skill** | Publish a personal skill to the Default marketplace and sync edits | Edit copy, carry files back to clone by hand, push and re-import | Edit in place (or ask the agent); **Local changes** diff; **Commit and push** or **Push to a new branch…** + PR |
| **Authoring** | Template repo; test in `~/.cursor/plugins/local` after reload | Template repo; test in `~/.cursor/plugins/local` after reload | Drafts, scaffolds, rename, share project items, create repo from existing files, pre-push checks |

A team marketplace fits better when you need admin-enforced plugins or IdP group access, plugins in Cursor's hosted
cloud agents, or teammates without git access to the repository.

## Choosing plugins

The **Team Plugins** sidebar has three sections. **My setup** holds what runs here and what needs you, **Catalog**
holds everything you can pick, and **Outside team plugins** what Cursor loads without the extension. Click any item to
open its file in a preview tab without leaving the sidebar.

**Catalog** lists each repository's plugins and their items (skills, rules, commands, agents, MCP servers, hook groups
and the files bundled with skills). Repositories start collapsed. A repository row shows its active and available items
(`8/124`), then only what is worth knowing: another branch, a state other than up to date, local changes and updates.
It opens by itself when an update marks or pauses something in it, and for its first local change or conflict. The last
row is **Add repository…**.

<img src="https://raw.githubusercontent.com/mathieugun/cursor-team-plugins/main/docs/media/sidebar.png" alt="Team Plugins sidebar showing multiple repositories, per-item selection, context cost and Outside team plugins" width="470">

- **Tick a plugin** to enable all its items (including future additions).
- **Tick individual items** to enable a plugin partially (shown with a pie-chart icon and `2/3`). Items paused by an update
  aren't counted.
- **Untick an item** in a fully enabled plugin to exclude just that item.

### My setup

When you have a catalog and are following an empty default preset with nothing set up yet, **My setup** offers three
starting actions: **Choose a preset…**, **Browse catalog…** and **Add temporarily…**. You can skip the preset picker and
tick items directly under **Catalog**, and your choices stay active the next time you open the project. An empty
selection you choose deliberately stays empty (explicitly choosing an empty personal preset keeps its preset row
visible).

Beside its title, **My setup** names the folder or workspace whose choices it shows (`Windows with no folder` in a window
without one).

Once you have a selection, a customization, a temporary addition, a paused item, a problem to review or an **Undo**
row, **My setup** shows its rows (even when nothing is active):

- The first row is your preset. Click it to switch or manage presets, or use the inline **Save current setup as…**
  action (also in its right-click menu) to save your current setup as a reusable personal preset. When this project has
  customizations, the right-click menu also offers **Save customizations to preset…**.
- **Needs attention** appears when something needs you: paused code, conflicts, a repository with an error, a plugin
  that is not loaded or not up to date, local changes that can't be read. Each row says why in a few words and where a
  click leads: `Paused · Show in Catalog`, `Sign-in needed · Show log`. The tooltip has the whole reason. When two rows
  have the same name, they also say their repository, plugin or path, here and in the other groups and **Catalog**.
- **Project customizations** shows how many items this project adds and excludes (`+3 −2`).
- **Add temporarily…** makes extra tools available to all chats in this window.
- **Active items** lists what Cursor received, by kind, with its repository: selected, not paused, and in a registered
  plugin. A click opens the file. **Reveal in Catalog** (on the row) finds it in the tree. Untick a row to remove it
  from this project, and click **Undo** to restore what the project said about it before. There is one undo, gone with
  the next change of your selection, preset or project. A server or hook that an update changed meanwhile comes back
  paused.

### Temporary additions

Choose **Add temporarily…** in **My setup** or run **Team Plugins: Add temporarily…** from the Command Palette.
Search personal presets, team presets, plugins and individual items. **Available to add** comes first, with the
extra items of each choice and the estimated extra tokens per chat. **Can't come on now** says what blocks a choice, such
as a server waiting for your review. **Already active** comes last: add one of those to keep it when you switch
presets. What you added isn't listed again until you remove it. You can also use the clock or right-click menu in **Catalog**, or
choose **Add temporarily…** when viewing a preset.

- A temporary addition can bring back an item you excluded. It lasts across preset switches in this window.
  Closing or reloading the window, or restarting the extension host, clears it. Other windows keep their own tools.
- Expand a temporary preset or plugin to see what you added. Its list stays fixed, even if the preset changes
  or a teammate adds a skill. The tools themselves still receive updates. Adding or removing them leaves
  paused code waiting for review.
- A clock marks items supplied only temporarily. Choose **Keep in this project** on an item to save it as a
  project choice. Saving a preset leaves temporary additions out.
- A tick marked **also temporary** controls your everyday choice. Untick it and the item stays available with a
  clock. Hover to see which additions supply it. **Remove temporary addition** lets you choose between suppliers.
- Click **×** on an entry to remove it or **Clear all temporary additions** on **Temporary** to remove them all.
  Each estimate shows how many tokens per chat removing that entry would save now. An item supplied twice
  counts once, so removing one entry can save zero. Your current preset and project choices still apply.

### Status bar

The **Team plugins** entry in the status bar stays in sight with the sidebar closed:
`Backend · ◷ 2 · ~1.8k` is your preset, the number of temporary additions you can remove and the estimated tokens
per chat. It says `Team plugins` in place of the name while you have a single personal preset, and it shortens a name
over 24 characters. Hover to see the full name, the additions with their source, the cost and the repositories.

The icon says the state: an error when Cursor can't load plugins, a spinner while a repository syncs, a warning when
**Needs attention** has something or your setup can't be read, a plug-off when offline, else a plug.

Click the entry, or run **Team Plugins: Current setup…**, to add or remove temporary additions, switch preset or
**Open Team Plugins**. With no repository, draft or addition, it opens the view directly.

### Project customizations

Every tick or untick saves a private addition or exclusion for the open project. A multi-root workspace has one
setup, separate from opening any of its folders alone. Windows with no folder share a separate setup. Opening the
same folder or workspace again brings back your choices. Ticking items never edits your workspace settings or a preset.

- Expand **Project customizations** to see your additions and exclusions. Hover over one to see whether it already
  agrees with the current preset. It still counts and takes effect again if you change presets.
- Use **Remove customization** on a row to inherit the choice again. **Reset project customizations** clears all
  additions and exclusions. An opposite tick sets a new choice.
- An item choice wins over its plugin. Ticking the last item individually keeps your list of individual choices.
  Use **Turn on whole plugin** or **Turn off whole plugin** on the plugin menu to replace all its individual choices,
  even when only some items are ticked. The plugin checkbox also replaces those choices.
- A tick on a paused row reviews and accepts that change. It leaves your project choices alone.

### Context cost

The view estimates the per-chat context cost of your active selection (~4 chars/token):

- **Active items** (`24 · ~1.2k tokens per chat`, with the breakdown in its tooltip) and the status bar show the total
  for active items in this window.
- Enabled plugins show their token count; tooltips break down always-applied rules, skill/rule descriptions, and
  glob-matched rules (shown separately, not in the always-on total).
- Command and agent tooltips estimate the instructions loaded when invoked.

### A workflow across two projects

Suppose you work in `acme-web` and `acme-api`:

1. **Start in `acme-web`.** Click **Choose a preset…**, preview the team's `backend` preset and choose
   **Copy and use in this project…**. Add an extra rule from **Catalog** (for example `docs/rules/changelog.mdc`,
   which appears under **Project customizations**; because it is glob-matched to `CHANGELOG.md`, it adds 0 to the
   always-on total), then click the inline **Save current setup as…** button on the preset name to save it as a
   personal preset called `Full-stack` and switch `acme-web` to `Full-stack` (**Use in this project**).
2. **Reuse it in `acme-api`.** Switch to `acme-api`, click **Choose a preset…** in **My setup** and choose
   **Use in this project** on `Full-stack`. Untick one skill there (for example `security-check`)—`acme-api` records a
   private exclusion (`Full-stack · ~50`), while `acme-web` keeps it active (`Full-stack · ~67`).
3. **Debug an incident in `acme-web`.** With the sidebar closed, click the status bar entry (`Full-stack · ~67`),
   choose **Add temporarily…**, and add the team's `debugging` preset plus a single `release/skills/cut-release` skill.
   The status bar updates to `Full-stack · ◷ 2 · ~190`.
4. **Keep what helped, clear the rest.** Choose **Keep in this project** on `trace-requests` (from `debugging`) so
   it stays in `acme-web`, then open the status bar picker and choose **Clear all temporary additions**. The estimate
   drops to `Full-stack · ~88` for your everyday selection plus the kept skill—and `acme-api` never received any of the
   temporary tools.

### Scope of each action

| Scope | Actions |
| --- | --- |
| **This window only** | Temporary additions (**Add temporarily…**, removing or clearing them). Lost when the window closes or reloads. |
| **This project only (private)** | Ticks and unticks (except paused items), **Turn on whole plugin** / **Turn off whole plugin**, **Remove customization** / **Reset project customizations**, **Keep in this project**, **Use in this project** / **Use default**, **Switch branch… → This project** (writes `.vscode/settings.json`). |
| **Other projects on this machine** | **Edit…** / **Save customizations to preset…**, **Make default**, **Delete** / **Rename** a personal preset, ticking a paused row to accept executable code, **Switch branch… → Global**, adding or removing repositories. |
| **Team repository files** *(in your clone until pushed)* | **Save as team preset…**, **Remove team preset…**, **New plugin**, **New skill / rule / command / agent / MCP server**, **Rename** a plugin or item, **Share with team...**, editing plugin files. |

## Outside team plugins

Expand **Outside team plugins** below **Catalog** to see rules, skills, commands, subagents, MCP servers and
`AGENTS.md` loaded from each open workspace root's `.cursor/` folder and your personal `~/.cursor`—even before adding a
team repository.

It also lists **Other plugins** found on disk: user-local plugins (`~/.cursor/plugins/local/`), cached marketplace
plugins (`~/.cursor/plugins/cache/`, noting that disabled marketplace plugins stay cached on disk), and enabled Claude
Code plugins (`~/.claude/plugins/`, which require third-party plugin import in Cursor), with each plugin's rules,
skills, commands, subagents, MCP servers and **Hooks** (expand to see events).

- Click any row to open its file; click **Refresh** in the header to rescan.
- Rows show **Also in enabled team plugin** (name match) or **Linked to team plugin** (resolved target) so you can spot
  duplicates.
- Right-click a loose project or personal rule, skill, command or subagent and choose **Share with team...** to move it
  into a team plugin (items under **Other plugins** are open-only).

## Improving a team skill

Edit any team skill directly—or ask Cursor's agent to fix it while you work. Edits land in the extension's clone and
appear under **Local changes** for that repository (click a file to view its diff). They stay on this machine (the
remote host in a Remote-SSH window) until you push them:

- **Commit and push** commits all local changes in that repository, rebases onto the latest team commits and pushes.
- **Push to a new branch…** commits your local changes (an agent's edits and new files included), pushes them to a new
  branch and keeps the repository on it: every Cursor window, local or Remote-SSH, then follows that branch, so you can
  go on there and push more with **Commit and push**. It offers **Open pull request** (GitHub, GitLab, Azure DevOps, or
  any server that prints a PR URL). **Switch branch…** takes you back to the team's default branch.
- **Discard local changes** resets local edits after confirmation. If the branch or its latest fetched commit
  changes while the confirmation is open, the extension stops. Check the changes again before retrying.

If you change a repository URL while you have local edits, the extension may be unable to verify the new
push destination. Restore the previous URL to push those edits first. If you no longer need the edits,
**Discard local changes** still works on the existing checkout.

Cursor runs each enabled plugin of a repository that you follow by URL from a working copy. A plugin of your own local
clone or drafts normally runs from its own folder when every item is ticked, else from a copy too. Opening an item in the
view opens the source file. An agent can edit ordinary files directly in the copy. Edit each file in one place
and Team Plugins syncs it both ways while Cursor is open. A README beside the copy lists any generated files to
edit only at the source. If an item is missing from the copy, edit it in the source folder named there. A tick made
while a repository is syncing takes effect when the sync ends.

Keep scripts and their supporting files inside the plugin folder, for example in `scripts/`. A server can refer
to `${CURSOR_PLUGIN_ROOT}/scripts/run.py`. Sibling folders such as `../shared/` aren't included in the copy.

Before pushing, the extension checks changed plugins for issues Cursor silently drops (invalid YAML frontmatter,
missing descriptions, invalid JSON, conflict markers) and reports them in the view, Problems panel and push dialog.
A skill whose `name` isn't the name of its folder has a warning too, but not in the push dialog.

Background updates keep your local changes on top of new team commits. If the same lines conflict, updates pause until
you push to a new branch or discard. If you edit the same file differently in the copy and the repository before
they sync, use **Conflicts** (in orange, `teamPlugins.conflictForeground`) to **Compare** and choose **Keep repository version** or **Keep copy version**.
Unticking an item or clearing a temporary addition keeps any unsent edit as a conflict outside the active copy. Ticking it again puts
your edit back in the copy, still in conflict. Commands that act on a
repository (**Commit and push**, **Push to a new branch…**, **Merge default branch**, **Switch branch…**, **Use global
branch**, **Rename**, **Move to a repository**, and team preset edits) stop for that repository if its copies have unresolved conflicts, a busy sync
lock, or a sync failure (**Discard local changes** still allows conflicts); other repositories stay usable.

### Following another branch

Right-click a team repository and choose **Switch branch…**. When a workspace folder is open, choose whether the change
applies **Global** (your user settings, `teamPlugins.repositories`, so every Cursor window, local or Remote-SSH, follows
it) or **This project** (saved as `"branch"` in `.vscode/settings.json`'s `teamPlugins.projectRepositories`, overriding
your global branch in this project only; right-click the repository and choose **Use global branch** to remove the
override). The list holds the server's branches, the team's default
branch first. **Create new branch…** creates one on the server from the branch you follow, with your local changes if
you have any (the same as **Push to a new branch…**). With
local changes, a switch to an existing branch is refused until you push or discard them. The row shows the branch when
it isn't the team's default (or `<branch> (project)` when pinned in this project), and its tooltip shows both.

Projects pinned to the same branch share a checkout. When you push to a new branch from a pinned project,
the extension warns you if changes may remain in the previous checkout. Review those changes before
pushing from another project that still uses the previous branch.

While a repository follows another branch, right-click it for two more actions. **Merge default branch into this
branch** brings the team's latest default branch into it and pushes it, after a confirmation that names the branch. It
needs a clean clone that is level with the server: commit and push, discard or sync first. On conflicting lines nothing is
merged: the message names the files, to merge by hand in the repository folder. It merges, never rebases, so your other
windows simply fast-forward. **Open pull request** (GitHub, GitLab, Azure DevOps) opens the page that proposes the branch
into the default branch. Once the pull request is merged, delete the branch on the hosting service and **Switch
branch…** back to the default branch rather than reusing the branch.

When the branch you follow is deleted on the server (a merged pull request, for example), the error offers **Switch to
default branch**.

### Working on the plugins in your own clone

Plugin maintainers can add their own checkout via **Add a local clone** (`teamPlugins.localRepositories`). The
extension reads it live without running mutating git commands, replacing any URL-followed repository of the same name.

## Staying up to date

Repositories sync at startup, every `teamPlugins.updateIntervalMinutes` (60 by default; 5–10080 minutes when enabled, `0` disables polling and retries), and on
**Sync now**. Start a new chat to pick up updated items.

After an update, a notification summarizes who changed what ("Alice updated code-review"), and the view marks new or
updated items (`N` / `M`, theme colours `teamPlugins.newItemForeground` and `teamPlugins.updatedItemForeground`).
Catalog opens itself at the rows an update marked or paused; a row you close stays closed until something else changes in it. Use
**What changed** (on the notification or repository) or **Show changes** (on an item) to view diffs against the version
you last saw; opening a diff or file marks it seen, or use **Mark all as seen**. The files inside a skill are marked
too and have their own **Show changes**: a file's diff shows only that file, and a skill stays marked until each of its
changed files is seen (its tooltip lists them); its own **Show changes** opens only the files that changed. When
offline, cloned plugins keep working and sync retries automatically.

### Reviewing code before it runs

Hooks, MCP servers and scripts run on your machine. When an update changes one of them, or adds one, the extension
installs the update but keeps that code **paused**: its row is unticked, with a pause icon and `Paused: changed by update`
(or `added by update`), and the registered plugin doesn't receive it.

- A paused **MCP server** or **hook group** is off until you tick it. A plugin that declares MCP servers in `plugin.json`
  is paused as a whole.
- A paused **script** keeps its old version, and the hooks, servers and skills that use it keep running. The pause shows on
  the script's file row, with a box only while it is paused. A script that an update added is left out until you tick it.
- Paused rows, and the folders and skills that hold a paused script, have their own colour
  (`teamPlugins.pausedItemForeground`), also when they are updated.
- **Show changes** on a paused row opens what changed since the version you accepted.
- **Tick the row** to accept it. Each tick accepts only its own row. Ticking a plugin that is already on does not accept
  what is paused in it.
- Accepting a change accepts it for all your projects. Turning a plugin on in one project does not accept a change that
  is waiting for your review in another: it is paused here too.
- A notification names what an update paused, with **Show**.
- An automatic update (at startup or on the timer) that would pause something is not installed at once: a message asks
  first (**Update now** or **Later**, once a day), also when only another of your projects uses the item, and the repository's row shows `Update available`. **Update now** and
  **Sync now** install it; each paused row still waits for its tick.

What never pauses: text (skills, rules, commands, agents), items you have turned off, versions you accepted before
(also when the repository goes back to them), and code that only your own commits changed (git author email).
Repositories you already followed when this feature came are accepted as they are. Local repositories and drafts are
yours and never pause.

<p align="center">
  <img src="https://raw.githubusercontent.com/mathieugun/cursor-team-plugins/main/docs/media/what-changed.png" alt="What changed diff view showing a teammate's update to a shared skill" width="1387">
</p>

## Writing plugins

- **New plugin** (view **...** menu or right-click a repository): creates a plugin in a repository (showing under
  **Local changes** in a managed clone) or in local **drafts** (machine-only, not pushed). Right-click a draft and
  choose **Move to a repository** when it is ready to share. In a neutral repository a new plugin starts with a
  README. Use the command palette to add its first item. It appears in Catalog once it has Cursor content.
  Move translates a draft’s standard paths. Move drafts with custom manifest fields or an existing `cursor/` folder by hand.
- **New skill / rule / command / agent / MCP server** (right-click a plugin or command palette): scaffolds the file
  with valid frontmatter (or edits `mcp.json` in place, preserving comments and layout), enables it in this project only
  and opens it.
- **Share with team...** (right-click in Explorer or **Outside team plugins**, or command palette): copies a project or
  personal rule, skill, command or agent into a plugin (or creates one) and offers to remove the original so the agent
  doesn't read it twice (unless the target is disabled in this project, in which case it warns instead of offering to
  remove the original). The plugin is turned on in this project only, so before it removes a personal original, or one
  of a multi-root workspace, it asks
  whether to **Turn on everywhere** (adds it to all your personal presets) or in **This project only**.
- **Rename** (`F2` or right-click a plugin or item): renames the folder, file, frontmatter `name`, or `mcp.json` key,
  updates `marketplace.json` and records the rename in `marketplace.json`'s `renamed` list so teammates' selections
  follow automatically on their next sync. The old name can't be used again for something else, only to undo the rename.
  A plugin or item with a version you haven't accepted can't be renamed until you tick it. If a write fails partway, Rename puts back what it
  changed, and the error names anything it could not put back.

### Agents and MCP servers for OpenCode

An OpenCode agent or server can stand on its own. For example, `opencode/agents/auditor.md` can be a
primary agent with its own permissions and steps. Its name can match a Cursor agent. Neither editor runs the
other’s file. The [OpenCode guide](https://github.com/mathieugun/cursor-team-plugins/blob/main/opencode/README.md)
shows complete agent and server examples.

To make a conversion, right-click a Cursor agent, MCP server or plugin and choose **Convert to OpenCode**.
Review the changes before committing. A draft takes the files along when you move it. The message names
settings with no equivalent, such as a Cursor `model`. An agent with `readonly: true` gets explicit permissions.

Only an entry in `opencode/converted.json` links the two versions. Converting a whole plugin skips independent
files and server entries. To replace one, convert the individual Cursor item and confirm **Replace it**.
If you edit a recorded conversion by hand and the source changes, you can compare the two and choose
**Keep it** or **Replace it**. **Mark as up to date** records a change you already carried over.

Renaming a Cursor item moves a recorded conversion with it. Deleting `cursor/agents/auditor.mdc` leaves
its recorded `opencode/agents/auditor.md` as an orphan. OpenCode stops loading it. Convert the plugin to
review the offer to delete orphans. An independent auditor stays in place and keeps working.

| State | Meaning |
| --- | --- |
| Converted | The recorded source still matches. |
| Not converted | The Cursor item has no recorded OpenCode version. |
| Outdated | The source changed. OpenCode can still use the earlier conversion. |
| Invalid | The file, entry or conversion record needs repair. |
| Orphan | The recorded source is gone. |

### Sharing a file between skills

A team plugin is made of ordinary files and folders: symbolic links (and Windows junctions) aren't supported. Keep a
helper that several skills use at the root of their plugin:

```text
review/
  scripts/analyze.py
  skills/code-review/SKILL.md
  skills/security-review/SKILL.md
```

Both skills refer to `../../scripts/analyze.py`, and the file is there whichever one is ticked.

- **Links outside the plugin folders are fine**, such as `CLAUDE.md` linked to `AGENTS.md` at the root of the repository.
  When the repository is itself one plugin, its root is the plugin folder, so that link is refused too. Make `CLAUDE.md` an
  ordinary file with the line `@AGENTS.md` instead: Claude Code then reads the other file.
- **Links in `node_modules`, `.venv`, `venv` and `.direnv` don't stop the repository**, but a plugin that runs from a copy
  (any neutral plugin, any plugin you follow by URL, or a partly ticked local plugin) doesn't get them: commands in
  `node_modules/.bin` and packages installed by pnpm are missing there.
- **A skill can't be named** `node_modules`, `__pycache__`, `.venv`, `venv` or `.direnv`, and neither can a plugin that you create
  or rename. A `SKILL.md` directly in such a folder is refused in the same way as a link, until the folder is renamed.
- **A Python environment inside a plugin** must be named `.venv` or `venv`: under another name, the links that Python makes in
  it are refused.
- **In your own local clone and drafts**, a folder that you have no access to is skipped.

## Creating a team repository

Don't have a team repository yet? Create an empty repository on your Git host (no initial commit), then run **Team
Plugins: Create team repository...**:

1. **Scan.** Searches open workspace roots' `.cursor/` folders, `~/.cursor`, and any extra project folders you pick for
   rules, skills, commands, agents and MCP servers.
2. **Preview.** Opens a read-only summary showing deduplicated items, conflicting versions across projects, suspected
   secrets, external file references and invalid names.
3. **Choose.** Tick what to include. For items with multiple versions, pick one, **Compare** them, **Merge by hand**,
   or **Keep each under its own name**.
4. **Configure & push.** Enter the empty repository URL and plugin name, review the confirmation summary, and push.
5. **Replace originals (optional).** Remove the imported originals (backing up modified `mcp.json` files first) and
   enable the new team plugin so the agent doesn't load items twice.
   When an original is personal, or belongs to another project or a multi-root workspace, it first asks whether to turn the plugin on in your
   other projects too.

**Secrets.** Secret-looking values in MCP `env` or headers (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `AUTHORIZATION`) are
never pushed: they are replaced with `${env:NAME}` (set the variable on each machine and restart Cursor; test servers
using secret headers once). Other suspected secrets (URL credentials, tokens in rules/skills, `.env` files) are
flagged and start unticked.

## The team repository

### New repositories

**Create team repository** writes `.team-plugins/marketplace.json`. This neutral layout needs Cursor
Team plugins 2.2.1 and the OpenCode companion 1.2.0. Older versions show no plugins from such a repository.
Upgrade every editor that uses the repository before switching layouts.

List the plugins in that file. No per-plugin manifest is needed.

```json
{
  "name": "acme",
  "plugins": [{ "name": "review", "source": "./review" }],
  "teamPresets": {
    "checks": { "enable": ["review/skills/check", "review/cursor/mcp/lint", "review/opencode/mcp/lint"] }
  }
}
```

| Inside `review/` | Cursor | OpenCode |
| --- | --- | --- |
| `skills/check/SKILL.md`, `commands/review.md` | Yes | Yes |
| `rules/style.mdc` | Yes | With `alwaysApply: true` |
| `scripts/check.py` | Shared helper | Shared helper |
| `cursor/agents/auditor.md`, `cursor/hooks/hooks.json`, `cursor/mcp.json` or `cursor/.mcp.json` | Yes | No |
| `opencode/agents/auditor.md`, `opencode/mcp.json` | No | Yes |

Either editor’s folder can be absent. A preset can name the whole plugin (`review`) or individual items
as above. Each editor takes its own items and compatible shared ones. Use one marketplace per repository.
Keep `agents/`, `hooks/`, `mcp.json`, `.mcp.json` and plugin manifests out of a neutral plugin’s root.
Avoid names differing only in case or Unicode spelling.

Cursor uses an editable copy even for a fully selected local neutral plugin. The copy leaves out `opencode/`
and exposes Cursor components at its root. Creating `agents/new.md` there writes `cursor/agents/new.md`
in the source. Edit filtered MCP files and suppressed hook settings in the source.

### Existing Cursor repositories

Keep the existing layout. Opening or editing one leaves its paths, IDs and marketplace format in place.
A folder named `cursor/` alone has no effect on discovery.

The extension reads `.cursor-plugin/marketplace.json` at the repository root (folder-based `source` entries), or
discovers every top-level folder containing `.cursor-plugin/plugin.json`. Set `name` in `marketplace.json` to name the
repository in the view and in item IDs (otherwise the last URL segment is used).

```
team-plugins/
├── .cursor-plugin/marketplace.json     optional: { "name": "acme", "plugins": [...] }
├── review/
│   ├── .cursor-plugin/plugin.json      { "name": "review", "description": "..." }
│   ├── skills/
│   │   ├── code-review/SKILL.md
│   │   └── security-check/SKILL.md
│   ├── rules/style.mdc
│   ├── commands/build/review-pr.md
│   ├── agents/review/reviewer.md
│   ├── hooks/hooks.json
│   └── mcp.json                        { "mcpServers": { "lint": {...}, "tickets": {...} } }
└── docs/
    ├── .cursor-plugin/plugin.json
    └── skills/write-readme/SKILL.md
```

Skills, rules (`.mdc`/`.md`), commands (`.md`/`.mdc`/`.markdown`/`.txt`), agents (`.md`/`.mdc`/`.markdown`) and
individual servers in `mcp.json`/`.mcp.json` are selectable one by one; `plugin.json` custom `skills`/`rules` paths are
followed as Cursor reads them. **Hooks** (`hooks/hooks.json` or manifest-declared hooks) toggle as a group. The other
files of a skill's folder (references, templates, `scripts/`) and a plugin's `scripts/` folder appear as folders and
click-to-open rows that follow their skill or plugin.

## Several repositories

Click **Add repository** again or list repositories in `teamPlugins.repositories` (a URL or `{ "url", "branch" }`):

```json
{
  "teamPlugins.repositories": [
    "https://example.com/org/team-plugins.git",
    { "url": "git@example.com:org/other-team.git", "branch": "next" }
  ]
}
```

- Give a repository on disk by its absolute path. On Windows, include the drive (`C:\repos\team.git`) or the server
  and share (`\\server\share\team.git`).
- Each repository syncs independently; an offline or failing repository never blocks the others.
- Repositories are identified by `name`: a local clone wins over a URL entry, and otherwise the first entry wins.
- **Remove repository** (right-click) unregisters its plugins while leaving the clone and any local changes on disk.

## Repository access

Because git runs in the background without prompting, set up non-interactive access once in a terminal (on the remote
machine for Remote-SSH):

- **HTTPS**: run `git ls-remote <url>` once so your credential helper stores credentials (e.g. `gh auth setup-git` on
  Linux/macOS).
- **SSH**: use a passphrase-less key for the team server and accept the host key once with `git ls-remote <url>`. On
  Windows, keep the `ssh` bundled with Git for Windows.

If access fails, the error notification offers **Open terminal** to run `git ls-remote` interactively, then click
**Sync now**.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `teamPlugins.repositories` | `[]` | Repositories to follow: Git URLs or `{ "url", "branch" }` objects (omitted branch = default branch); **Switch branch…** writes the branch for you. |
| `teamPlugins.localRepositories` | `[]` | Your own local clones; each replaces the followed repository of the same name. |
| `teamPlugins.updateIntervalMinutes` | `60` | Minutes between background syncs (5–10080 when enabled; `0` = startup and **Sync now** only, disables polling and offline retries). |
| `teamPlugins.projectRepositories` | `[]` | Project branch pins written by **Switch branch…** > **This project** and cleared by **Use global branch**. |

## Troubleshooting

- **Logs**: check **Output > Team Plugins** (URL credentials are redacted) and **Output > Cursor Plugins** (look for
  `Registered extension plugin: <name>`).
- **Status bar**: hover for per-repository status, last commit and registered plugins. A warning icon means that
  **Needs attention** has something or that your setup can't be read; a plug-off icon means offline.
- **Blank Team Plugins view after a reload**: a Cursor bug. Click the Team plugins entry in the status bar and choose
  **Open Team Plugins**, run **Team Plugins: Open view**, or open another view and come back. The view's own icon
  can't repair it.
- **Missing item**: look under **Needs attention** in **My setup**, then check its row in Catalog for an error icon
  explaining why Cursor drops it.
- **`vscode.cursor.plugins is missing`**: update Cursor. **`git was not found`**: install git 2.38+ (or set `git.path`)
  and run **Team Plugins: Check git**.

| Message | What to do |
| --- | --- |
| SSH does not know the host key | **Open terminal**, verify fingerprint with your admin, answer yes, **Sync now**. |
| The SSH host key has changed | Don't accept it: verify with your admin, then `ssh-keygen -R <host>` and reconnect. |
| SSH could not log in | Server doesn't know your key, or the key has a passphrase. **Open terminal** to inspect. |
| No stored credentials / credentials refused | **Open terminal**, sign in again, **Sync now**. |
| No access to, or repository not found | Check the URL in `teamPlugins.repositories` and verify access. |
| Branch not found | Deleted after a merge, or misspelt: click **Switch to default branch**, or check `branch` in `teamPlugins.repositories`. |
| No answer for 2 minutes | Git was waiting for a prompt: **Open terminal**, answer it, **Sync now**. |
| git records ... as a symbolic link | Someone pushed a link in a plugin. Nothing is installed: you keep the version and the edits you have until the link is removed from the repository, with git: delete it, commit, then add an ordinary file. Your own push is refused for the same reason. |
| ... is a symbolic link | The link is in your own clone, your drafts or the managed clone on this machine. Replace it with an ordinary file: nothing of that plugin is updated or sent before, and an edit made meanwhile is sent afterwards. |
| The server refused the push | Protected branch or read-only: use **Open a pull request** (pushes to a new branch and follows it). Fork PRs are not supported. |

## Known limitations

- **SSH passphrases**: passphrase-protected SSH keys and terminal `ssh-agent` sessions are not supported; use a key
  without a passphrase for the team server.
- **No three-way merge**: copy/repo conflicts are resolved by picking one version; upstream clashes with local changes
  are resolved by pushing to a new branch or discarding.
- **All-or-nothing commits**: **Commit and push** commits all local changes in that repository (no per-file staging).
- **MCP servers** keep their old configuration while running. Reload the window to pick up changes. Unticking
  removes a server from Cursor within seconds and its process stops about 30 seconds later. When only some
  servers in a file are enabled, edit the original file. The generated copy omits comments and edits there
  won't sync back.
- **Paused items**: pausing protects against surprises, not against a hostile teammate: the author email of a commit can
  be faked. A skill's text can still tell the agent to run any command. Until you tick every paused row of a plugin, a
  hook, server or skill can be newer than the script it runs, or name a script that isn't there yet. An MCP server that is
  already running uses an accepted script the next time it starts. Not followed: a file outside every plugin folder,
  a script with neither a known extension nor Git's executable bit, and what a command downloads when it runs.
  Without an author email in git, your own commits pause too. **Sync now** does not
  name what it pauses in your other projects; their views show it.
- **Hooks & custom manifest paths**: hooks toggle as one group; custom `commands`, `agents` or `mcpServers` paths in
  `plugin.json` are not individually selectable; non-folder marketplace sources are skipped.
- **Symbolic links**: a commit with a link in a plugin is never installed or pushed. A plugin that runs directly from your
  own local clone is off until the link is replaced.
- **Drafts, renames & branches**: drafts are local-only and not backed up; renames don't rewrite references inside
  other files; two branches of one repository can't be followed at the same time.
- **Create team repository**: scans open workspace roots' `.cursor/` folders, `~/.cursor` and picked folders (not
  `.cursorrules`, `.claude/`, `AGENTS.md` or hooks), creates one plugin per repository, and reports rather than
  rewrites broken references.
- **Context cost**: estimates team plugins' skills and rules at ~4 chars/token; excludes MCP tool schemas, agent
  descriptions, project/user items and Cursor's prompt framing.

For full platform and edge-case details, see the
[development notes](https://github.com/mathieugun/cursor-team-plugins/blob/main/docs/development.md#known-limits-details).

## Contributing

Issues and pull requests are welcome: https://github.com/mathieugun/cursor-team-plugins

## License

MIT. Copyright (c) 2026 Mathieu Gunther. Full text in `LICENSE.txt` (in the repository and installed extension folder).
