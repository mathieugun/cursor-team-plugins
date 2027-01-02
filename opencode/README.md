# @mathieugun/opencode-team-plugins

Keeps a team's plugins (skills, `alwaysApply: true` rules, commands, agents and
MCP servers) in sync with team Git repositories
inside OpenCode. Plain CommonJS, zero dependencies.

It is the companion of [Team plugins for Cursor](https://github.com/mathieugun/cursor-team-plugins#readme), and reads the same
repositories. You don't need Cursor to use it. Writing plugins is done in Cursor, or with an editor and Git.

[Requirements](#requirements) · [First use](#first-use) · [One setup for two projects](#one-setup-for-two-projects) ·
[What each action changes](#what-each-action-changes) · [Compared with Cursor](#compared-with-cursor) ·
[What runs, and what waits](#what-runs-and-what-waits) · [Desktop and the command line](#desktop-and-the-command-line) ·
[The tree](#the-tree) · [The panel](#the-panel) · [Current setup](#current-setup) · [Presets](#presets) · [Configuration](#configuration) · [Local clones](#local-clones) · [What loads](#what-loads) ·
[Agents](#agents) · [MCP servers](#mcp-servers) · [Converting an agent and a server](#converting-an-agent-and-a-server) ·
[Troubleshooting](#troubleshooting)

## Requirements

- **OpenCode Desktop**, to add repositories and choose what is active. Tested with OpenCode 2.7.0 on macOS. The parts that don't need the
  app are also tested on Windows and Linux. Older versions weren't tried, so no minimum is known.
- **Git 2.38 or later** on the `PATH` of OpenCode. An older one is refused when an update has to be merged with edits in the plugin's clone. Command-line
  sessions don't need git.
- **Access without a question.** Syncs run in the background, where git can't ask for a password, a passphrase or a host key. In a terminal,
  `git ls-remote <url>` must answer without asking you anything. Over HTTPS, sign in once with a
  [credential helper](https://git-scm.com/doc/credential-helpers). Over SSH, accept the host key once, and use a key that needs no typing.

## First use

1. **Install the plugin**, from npm:

   ```bash
   opencode plugin add @mathieugun/opencode-team-plugins
   ```

   If your terminal has no `opencode` command, the app holds it. On macOS:

   ```bash
   /Applications/OpenCode.app/Contents/Resources/opencode-cli plugin add @mathieugun/opencode-team-plugins
   ```

2. **Open OpenCode Desktop** and approve the plugin's desktop extension when it asks. If the app was open, it asks at once: nothing has to be
   restarted. Without the approval, there is no Team Plugins page.
3. **Add your team's repository**: **Settings → Team Plugins → Add repository**. Give its Git URL, then a branch, or nothing for the
   repository's default branch. A repository that can't be read stays in the list with the reason: sign in and choose **Sync now**, or
   **Remove** it and add the right address. If it has [team presets](#presets), they are offered next; **Skip** leaves them. Nothing is
   active yet.
4. **Open the panel of a project.** Open a chat in that project, send a first message, and choose **Open as panel** on the Team Plugins page
   (or the command **Open Team Plugins panel**). OpenCode shows a panel only beside a chat that was sent.
5. **Choose what the project uses.** Until you do, **My setup** has three ways to start:
   - **Browse catalog**: unfold a plugin and tick what you need. A tick is loaded at once, and is there again next time.
   - **Choose a preset…**: a set of your team's, or one of yours.
   - **Add temporarily…**: until you clear it or the server restarts.

   Read [What runs, and what waits](#what-runs-and-what-waits) first: a tick lets scripts, agents and MCP servers run. To run a ticked
   command, type `/` and its name.
6. **On the command line**, a new `opencode` session in that folder has the same items: see
   [Desktop and the command line](#desktop-and-the-command-line) for those that have to be restarted.

### Without npm

Unpack the tarball of a [release](https://github.com/mathieugun/cursor-team-plugins/releases)
(`opencode-team-plugins-<version>.tgz`) into the plugins folder. `opencode plugin add` doesn't take a tarball.

```bash
mkdir -p ~/.config/opencode/plugins/team-plugins
tar xzf opencode-team-plugins-<version>.tgz -C ~/.config/opencode/plugins/team-plugins --strip-components 1
```

**Install it one way only.** With both, OpenCode uses the unpacked copy and the npm one fails with `Duplicate plugin ID:
team-plugins`. Before you install from npm, delete `~/.config/opencode/plugins/team-plugins`: your repositories and what you ticked are
kept, as they are stored elsewhere.

### Updating the plugin

Run `opencode plugin update` (or replace the files of an unpacked copy), then `opencode service restart`, and restart OpenCode Desktop.

The background server keeps running when you quit OpenCode Desktop, with the old version in memory: that is why it is restarted too.
The restart interrupts chats that are still working, and gives the server the environment of the terminal it is typed in (see
[Desktop and the command line](#desktop-and-the-command-line)).

OpenCode Desktop asks for its approval again after an update of the plugin, never after a sync of your repositories.

## One setup for two projects

An example from start to end. The team `acme` has a repository with a team preset `backend` for everyday work and another one, `debugging`, for
incidents. You work on `acme-web` and `acme-api`.

**1. Copy the preset once.** In **Settings → Team Plugins**, click `backend` under **Team presets**, then **Make a personal copy…**. You are shown
its 7 items, ~170 tokens (three skills, a rule, a command, an agent and an MCP server) and what OpenCode can't use. The copy is yours, and turns
nothing on. It isn't your default either: only **Make default** does that, after it says which projects change.

![The settings page with a personal and two team presets](https://raw.githubusercontent.com/mathieugun/cursor-team-plugins/main/docs/media/opencode-settings.png)

**2. Choose it in both projects.** In the panel of each, **Choose a preset…**, then `backend`. The last look names the agent and the server that
start. The control above the message box now says `backend` and the estimate, `~170`: what these tools add to each request of a new chat.

**3. Leave one tool out of acme-web.** Untick `security-check` there, in **Active items** or in **Catalog**. **Project customizations** says
`+0 −1`, and the estimate is `~120`. acme-api and the preset stay as they are.

**4. Trace an incident in acme-api.** Click the control above the message box, choose **Add temporarily…** and type `debugging`. Its row says
~+130 tokens before you choose it. The control then says `backend · ◷ 1 · ~300`. Every chat of acme-api on this server has the tools, a
chat of the shared command line too; acme-web doesn't.

![The control above the message box, with its menu](https://raw.githubusercontent.com/mathieugun/cursor-team-plugins/main/docs/media/opencode-control.png)

**5. Keep one, clear the rest.** In the panel, unfold **Temporary** and `debugging`, and choose **Keep** on `trace-requests`. Then
**Remove** on `debugging`. The control says `backend · ~220`: the skill stayed and the long rule went.

**6. Go on from the command line.** `opencode` in each folder has that folder's setup. You didn't configure it there, and no file was written
in the projects.

**What the panel tells you meanwhile**, here in acme-web after an update by a teammate:

![My setup and Catalog beside a chat of acme-web](https://raw.githubusercontent.com/mathieugun/cursor-team-plugins/main/docs/media/opencode-panel.png)

- `reviewer`, `previous version in use`: the update changed this agent. The version that you accepted runs until you choose **Show changes**, then **Accept**.
- `changelog`, `rule · not always applied`, faint: OpenCode can't load it, and it isn't counted.
- `lint`, `not connected`: the server was loaded, but its program isn't on this computer. Install it, then **Try again**.

## What each action changes

| Action | Whom it changes | Until |
| --- | --- | --- |
| A tick, an untick, **Choose a preset…**, **Reset** | This project, in every chat and on the command line | You change it |
| **Add temporarily…**, **Remove** and **Clear all** under **Temporary** | Every chat of this project on this server, command line included. Not a server of its own (`--standalone`, `serve`) | You clear it, or the server restarts. Closing a chat or quitting Desktop doesn't end it |
| **Keep** (**Keep in this project**) | This project: one tick | You change it |
| **Edit…** and **Delete…** of a preset, **Save customizations to …** | Every project that uses the preset. You are shown how many | You change it |
| **Make default** | Every project that didn't choose a preset, also one that you open later | You change it |
| **Make a personal copy…**, **Save current setup as…** | No project, unless you choose **Copy and use in this project…** | |
| **Accept**, and what a tick accepts | Every project that uses the item: there is one accepted version on your computer | The next change of its code |
| **Sync now**, **Update now**, adding and removing a repository | Every project | |
| **Try again** on a server | Every open project where it isn't connected | |

Two files hold all of it: `team-plugins.json`, in OpenCode's configuration folder, has the repositories, and `setup.json`, in the plugin's storage folder, has
your presets and what each project chose (see [Configuration](#configuration)). Temporary additions are in neither: they are in the memory of the
server, which goes on running when you quit Desktop.

## Compared with Cursor

The two extensions read the same repositories, and keep their own settings: what you tick in one isn't ticked in the other.

| | Cursor | OpenCode |
| --- | --- | --- |
| **Sidebar** | `My setup` active inventory, `Needs attention`, `Project customizations`, `Catalog` and `Outside team plugins` | The side panel has `My setup` and `Catalog`; the settings page has the repositories. No `Outside team plugins` |
| **Getting started** | A walkthrough and a sample catalog | The first rows of the settings and the panel, and [the example above](#one-setup-for-two-projects) |
| **Choosing** | Plugins or single items | The same |
| **Per project** | Private additions and exclusions over a personal preset | Private choices for each project, ticked in its panel |
| **Presets** | Personal presets and shared team presets | [Personal presets](#presets), and copies of the team's |
| **Temporary additions** | Window-only presets, plugins or items with **Keep in this project** | [Project-wide on the running server](#temporary-additions), including command-line chats on that server |
| **Status bar** | Current preset, temporary count, context cost and quick picker | [A control above the message box](#current-setup), and a command |
| **Context cost** | Per-chat token estimate in the view, pickers and status bar | Per-request estimate in the control, the panel and the pickers |
| **Writing plugins** | Drafts, new items, rename, share, commit and push | Read only. Edit in a [local clone](#local-clones) and push with Git |
| **Skills and commands** | Yes | Yes |
| **Rules** | All | Those with `alwaysApply: true` |
| **Agents, MCP servers** | Cursor's own files | Their OpenCode versions, [converted](#converting-an-agent-and-a-server) in Cursor or written by hand |
| **Hooks** | Yes | No |
| **Automatic updates** | Every hour by default, while Cursor runs | Every hour by default, while OpenCode Desktop runs |
| **What an update pauses** | Hooks, MCP servers and scripts, until ticked | Agents, MCP servers and scripts, until **Accept** |
| **When an automatic update asks first** | It would pause something | It would restart or stop a connected MCP server |

## What runs, and what waits

A team plugin can hold scripts, agents and MCP servers, which run with your rights. Pausing protects you from a surprise in an update. It isn't
a protection from a teammate who means harm: add only repositories whose authors you trust.

**What you accept**

- **Adding a repository** accepts everything that is in it that day, ticked or not. It is the starting point that later updates are
  compared with. Nothing runs until you tick it. A repository that you remove and add again keeps what you had ticked and accepted.
- **Accept**, and a tick, count for every project that uses the item: there is one accepted version on your computer.
- **Ticking** a plugin or an item accepts its scripts, agents and MCP servers as they are now, also what changed while it was unticked. No
  changes are shown, so read them before (click the item). Unticking a plugin and ticking it again accepts what was paused in it. What
  another project has ticked already isn't accepted by a tick: it waits for **Accept**.
- **A ticked plugin** gets its future items by itself. New skills, rules and commands are active at once; new scripts, agents and MCP servers wait
  for **Accept**. Tick single items instead, and nothing is added.

**What waits after an update**, until you choose **Show changes** on its row, then **Accept**

| Changed or added by someone else | Meanwhile |
| --- | --- |
| Script | The version you accepted runs. A new one is left out |
| Agent, any change in its OpenCode file, its instructions included | The version you accepted runs. A new one isn't loaded |
| MCP server, any change in its entry of `opencode/mcp.json` | It is stopped, also in its earlier version. Only that entry is shown, not the program it starts |
| Skill, rule, command | Nothing waits: the new text is used |

- **Accept** takes what **Show changes** showed: if another update arrived meanwhile, look again. What you accepted counts as seen: its `new` or
  `updated` goes away. A skill keeps it while another of its files has changes that you haven't seen.
- An agent or a server that goes back to an earlier version, by a revert or on another branch, waits again. So does an agent that was deleted and
  comes back. A script goes back to a version you accepted without a question.

**What never waits**

- **Your own commits**, known by their author email: that of your git settings. Anyone can write that email in a commit, so it is a convenience
  and no proof. Without an email in git, your own commits wait too.
- **Edits by hand** in the plugin's clones, under `repos/` in the storage folder. Don't work there: when an update changes the same lines, that
  repository stops updating (see [Troubleshooting](#troubleshooting)).
- **Everything in a local clone**, scripts included, also what you pull into it. What is in the folder is what runs.
- **A script that isn't recognized.** A file counts as a script when it has a known extension (`.sh`, `.py`, `.js`, `.ps1`, `.exe` and so on) or is
  executable in git. A program without either, or commands inside a text file, aren't seen.
- **What a text asks for.** A new skill, rule or command can tell the agent to run any command or to download a program. Whether that
  asks you first is decided by OpenCode's permissions, not by this plugin.

**Restarts of MCP servers.** When an automatic update would restart or stop a server that is connected, it isn't installed: a message asks, with **Update
now**, and the repository's row says `Update available`. **Sync now** and **Sync** install an update without asking.

## Desktop and the command line

**OpenCode Desktop** is the only place to add and remove repositories and local clones, sync, tick, compare and accept. Nothing is synced while it is
closed.

**The command line** only loads what Desktop published. It never runs git, a sync or a pause calculation. When it sees a change depends
on its server:

| Session | A change made in Desktop |
| --- | --- |
| `opencode`, `opencode run` | Loaded at once: they share Desktop's background server |
| `opencode --standalone`, `opencode serve` | Loaded at the next start: quit and start it again |

After an update, start a new chat in any of them: an open one goes on with the skills it has read.

**The environment of the background server** decides which git, `PATH` and variables your syncs and MCP servers have. It is that of whoever
started the server, and stays until the server is restarted, also when you quit Desktop:

- Started by OpenCode Desktop on macOS, it has the variables of your shell's profile (tested with zsh). Windows and Linux weren't
  tried.
- Started by `opencode` or `opencode service restart` in a terminal, it has the variables of that terminal.

So after you set a variable or install a program, open a new terminal that has it and run `opencode service restart`. This interrupts chats that are
still working.

**Names that are taken.** OpenCode's own items and those of you or the project (`.opencode`, `.claude`, `.agents`,
`opencode.json`/`opencode.jsonc`, global config, managed config) always win over a team item of the same name. Between two ticked
team items of the same kind and name, the first wins: by repository order, then plugin name, then item ID.

## The tree

**Settings → Team Plugins** (command **Open Team Plugins settings**) and a panel beside a chat (**Open as panel**, or the command
**Open Team Plugins panel**) show the same tree: repositories, their plugins, and the items of each. In both, repositories start folded.
Only the panel has checkboxes, as a choice belongs to a project. The panel needs a chat that was sent. The settings page stands beside no
project: it says nothing of what is loaded. In a window narrower than 768 points, the panel is in the **More…** menu.

**A row** has one button with words at most, for what it needs: **Show changes**, **Try again**, **Sync again**, **Remove**, **Keep** or **Undo**. Its
other actions are in its **…** menu, which shows when the pointer or the focus is on the row, and all of them are in its right-click menu. Secondary text
starts with what is wrong. In a narrow panel a row with a button or a problem takes several lines, and the tooltip always has the whole text.

**What a project is.** Its folder, as OpenCode names it: the root of a Git repository (each worktree is a project of its own), or, outside
Git, the folder that was opened, so that a subfolder of it is another project.

- **A plugin's checkbox** is ticked when you chose the whole plugin: its future items come on by themselves. A dash means that
  you left some items out, or ticked items one by one; its tooltip says whether new items will come on. Click a dash to choose the
  whole plugin.
- `paused`, in blue: an update changed a script, an agent or an MCP server, which waits for you. **Show changes** is on its row, with **Accept** under
  the changes; **Accept for all projects** is also in the row's **…** menu. See [What runs, and what waits](#what-runs-and-what-waits).
- `new`, in green, and `updated`, in yellow: what others added or changed since you last looked, ticked or not, their name in the same color. The tooltip says who and when. The
  line under **Repositories** (in the panel, under **Catalog**) counts them, with what was removed, and **Mark all seen** clears them. It accepts nothing that is paused. When
  a plugin has something paused, its row says that instead. Your own commits aren't marked, nor is what is there when you add a repository.
- When an update comes by itself, a message says what changed, in the window you used last. It stays until you close it or the next one
  comes.
- **Faint rows** aren't loaded in OpenCode. The tooltip says why. One has a checkbox while an earlier version of it still runs, as when
  a teammate disabled an agent and you haven't accepted that yet: untick it to stop that version. You can tick it again once the
  repository has a version that loads.
- A row also says when what you ticked isn't what runs: not published yet, not loaded in this project, or refused by OpenCode. An
  item that OpenCode refuses probably has to be corrected in the repository; **Sync now** gives it once more, automatic syncs don't.
- Click a marked item to see what changed since you last looked: every changed file of a skill, or the whole text of a new one. The item then
  counts as seen. **Show last change** in its **…** menu keeps the last change within reach. Click any other item to read its file, also
  one that OpenCode can't load. Files open for reading only, with the text of the repository. While an agent, an MCP server or an
  executable command waits for your review, a line under its title says so: either the version that you accepted before is used until
  you accept the new one, or it isn't used until you accept it. The same line is on a file opened from a preset or from **Active items**.
- An agent whose OpenCode version names it otherwise than its file is shown with both names, such as `reviewer (trusted-audit)`: its
  file is `reviewer.md`, and OpenCode lists it as `trusted-audit`. Lists, previews and searches have both. While an update waits for
  your review, the name is that of the version that runs. A skill with a label of its own has both names too, its ID first.
- The tree opens by itself at an item that needs attention (paused, new, updated, or with a warning). Fold it, and it stays folded until another does.
- **Sync** and, on the settings page, **Remove** are in the **…** menu of a repository. One whose last sync failed has the button **Sync again**, with the
  reason below its row. A local clone has **Remove** only. Repositories are added (**Add**, beside **Repositories**) and removed on the settings page
  (**Manage repositories…** under the panel's tree opens it).
- Two rows of one name say what tells them apart: the repository, the plugin or the path. For two repositories it is the end of their URL or path.
  Two plugins of a repository that chose one displayed name have their folder name after it, such as `Review (backend-review)`.
- On the settings page a repository's row says whether it is up to date, offline or in error, and when it was last synced. In the panel it
  starts with its count, such as `8/74`, and names a state only when it isn't up to date. While its clone isn't on the
  branch that you want (the one in the settings, else the server's default), it names both, as in `main (topic requested)`.
- **Update interval**, under **Repositories** on the settings page (the panel doesn't have it): how often repositories are synced while OpenCode Desktop runs, from 5 minutes to a week, or
  off. A shorter or longer interval takes effect within 5 minutes; off takes effect at once.
- **Keyboard**: Up and Down move between rows, Left and Right fold them, Tab goes to the checkbox and the buttons of a row, and
  Space presses them.

## The panel

The panel has two parts that fold, **My setup** and **Catalog**. Folded, **My setup** still names the project and its preset.

Without a repository, it only leads to the settings. While nothing is chosen for the project, **My setup** has three ways to start, **Choose a
preset…**, **Browse catalog** and **Add temporarily…**, in place of the list below. A preset without anything in it that you chose yourself is shown by its name:
the panel never fills it.

**My setup** is what this project has:

- the project's name, with its path in the tooltip, a button with its preset (see [Presets](#presets)), and a **…** menu that also opens the settings.
- **Needs attention**, only when there is something: what waits for your review, repositories with an error, names already taken, items
  that OpenCode refused or that couldn't be loaded, and servers that failed or need a sign-in. Each has the button that repairs it, where there is one, and a click goes to its row in
  **Catalog**. **Accept**, under **Show changes**, counts for every project that uses the item.
- **Project customizations**, only when there are some: `+3 −2` says how many additions and exclusions this project has over its preset.
  Each can be removed (**Remove customization**), or all at once (**Reset project customizations…**), and the project then follows its
  preset again.
- **Temporary** lists the project's temporary additions and what removing each one would turn off. **Add temporarily…** is available even when
  the list is empty. See [Temporary additions](#temporary-additions).
- **Active items**: what this project was given by the plugin, by kind, with the repository and plugin of each. It shows `loading…` until
  OpenCode has taken everything. A click on an item opens its file, **Reveal in Catalog** goes to its row, and its box unticks it in this
  project. After that untick, **Undo** puts the project back exactly as it was, until the next change of its choices or preset. Undo
  accepts no code: what an update changed meanwhile waits for **Accept** again. An item that was unticked but still runs says
  `still loaded`. One that its repository no longer has has no box, and stops when the repository can be published again.

**Catalog** is the tree of repositories, plugins and items, with **Sync now** on its heading. `8/74` on a repository or plugin means 8 items
loaded in this project, out of 74 that OpenCode can load or still runs. The tooltip also says how many others can't be loaded in OpenCode.

**Try again**, on a server that failed, starts it again in every open project where it isn't connected.

## Current setup

A control above every message box shows the preset of the chat's project, `◷` with the number of temporary additions, and the
estimate, such as `Backend · ◷ 1 · ~180`. With a single preset of your own it says `Team plugins`, and a long name is cut. Its icon
says the state: not available, not configured, syncing, needs attention or offline; the tooltip says it in words, with the full name.

A click opens a menu: the project and its active items, the estimate with its details in the tooltip, **Add temporarily…**, one row to
remove each temporary addition (with what that saves), **Switch preset…**, **Open Team Plugins panel** and the settings. The menu stays
open after a removal. The panel needs a chat that was sent. A new chat in your home folder, where OpenCode opens one by itself, has no
project yet: choose one below the message.

**Team Plugins: Current setup…** in the command palette shows the same rows in a dialog, for the chat in front. It has no shortcut; you
can give it one in OpenCode's settings.

### The estimate

It is about four characters to a token, of what team plugins add to each request of a new chat: the text of the rules, the whole entry of
each skill that the model is offered (its name and description) and the line of each agent that the model can start. It is higher than
Cursor's figure for the same skills, because OpenCode sends more around each description. It doesn't count MCP servers and their tools,
commands, or the text of skills and agents, and an agent that may not use a skill or another agent gets less.

It is worked out from what the project was given, so a version that you haven't accepted yet counts as the one still in use. Until
OpenCode has taken everything once, there is no number. Before a change in a project you are shown `~180 → ~240 tokens`; a preset in a
list shows its own estimate, to which a project's files, names and loaded versions can make a difference. An open chat keeps the skills
it started with, so a saving shows in new chats.

## Presets

A preset is a set of choices with a name. Each project uses one, and its own ticks in the panel are added to it. You always have one:
**Default**, empty until you change it. Presets are yours: they are in your storage folder, and nothing is written in a repository.

**In Settings → Team Plugins** you look after them. These actions change no project's choices, though an edit, a new default or a
deletion changes what the projects that use the preset have.

| Action | What it does |
| --- | --- |
| **New preset…**, **Duplicate…**, **Rename…** | A preset of yours. It is used only where you choose it |
| **Edit…** (a click) | Its items. It changes every project that uses it; each keeps its own ticks |
| **Make default** | What every project that didn't choose a preset uses |
| **Delete…** | If projects use it, you choose another preset for them. Your only preset can't be deleted |
| **Make a personal copy…** (on a team preset) | A preset of yours with its items. Nothing is turned on |

**In the panel**, the button beside the project's name has the preset of this project; its tooltip says whether the project follows your default. It opens the
list to choose another, and the **…** menu beside it has the rest:

- Choose a preset, or **Use default** to follow your default again. The project keeps its own ticks.
- **Copy and use in this project…** on a team preset.
- **Save current setup as…**: a new preset of what this project has. The project stays on its preset.
- **Save customizations to …**: your ticks of this project go into its preset, for every project that uses it, and are cleared here.
- **Team Plugins settings** opens the settings page, where presets are made and edited.

Before a change is saved you are shown what it turns on and off, with what each agent may do without asking, and [the
estimate](#the-estimate) before and after. If anything changed
meanwhile, nothing is saved and you are asked to look again. **A preset accepts nothing**: what an update paused stays paused, and is
listed under `Waits for your review`.

**Team presets** are lists that a repository offers. You never use one directly: you make a copy, which is then yours and doesn't follow
the team's changes to the list. A copy takes the items that OpenCode can load today; it can instead follow the preset's whole plugins,
and so also get what the team adds to them later. The same choice is offered when you save a setup.

Projects are counted and not named, because no name or path of a project is stored. A folder that no longer exists still counts.

## Temporary additions

Choose **Add temporarily…** in **My setup**, the preset picker or **Catalog**. Search personal presets, team presets, plugins and individual items.
**Available to add** comes first, with the source, how many items the choice adds, about how many tokens and what is skipped. **Can't come on now**
says what blocks a choice: code waiting for **Accept**, or a name that another tool has. **Already active** comes last: add one of those to keep it when
you switch presets. What you added isn't listed again until you remove it. A choice that would turn on an agent, an MCP server or a
script asks for confirmation. Pending code still waits for **Accept**.

An addition applies to every chat in the project on the running OpenCode server, including command-line clients connected to that server. It survives
closing Desktop and reloading the location. It ends when you remove it or restart the server. An independent server uses the saved setup.

The addition captures the supported items available when you choose it. Later preset edits and new plugin items leave that list as it was. A direct
addition can bring back a project exclusion temporarily. If a name is taken, the tool already in the project keeps it and **Temporary** shows why
the added tool was skipped.

A clock marks a temporary-only item. **Keep** saves that one choice for this project. **Remove** removes one addition, and with two or more,
**Clear all** removes those that are shown. Each entry says what removing it
saves. A tool stays if a lasting choice or another addition supplies it. Removing a tool
doesn't take back what a chat has already been told. If a tool still shows `still loaded`, **Sync now** retries the unload.

## Configuration

Config lives at `$XDG_CONFIG_HOME/opencode/team-plugins.json` (default `~/.config/opencode/team-plugins.json`,
overridable via `OPENCODE_TEAM_PLUGINS_CONFIG`):

```json
{
  "repositories": [
    "https://github.com/acme/team-plugins.git",
    { "url": "git@github.com:acme/data-plugins.git", "branch": "develop" }
  ],
  "updateIntervalMinutes": 60
}
```

- **`repositories`**: Git URLs, or objects with a `branch` to follow another branch than the default. A repository counts once: the HTTPS and
  the SSH address of the same one are the same repository, and only the first entry is used.
- **`localRepositories`**: folders of yours that are used in place of a repository, see [Local clones](#local-clones).

After an edit by hand, choose **Sync now**.

Runtime storage lives at `$XDG_DATA_HOME/opencode/team-plugins/` (default `~/.local/share/opencode/team-plugins/`,
overridable via `OPENCODE_TEAM_PLUGINS_DATA`): `setup.json`, `repos/`, `snapshots/`, `resolved.json`, `locks/`, `state/`, `accepted/`,
`code-cache/`, `incoming/`, `seen/`, `repo-names.json`, `user-folders.json`, and `load-errors.log`.

**What you ticked**, and your [presets](#presets), are in `setup.json` in that folder: they are yours and no project's files hold
them. If `setup.json` can't be used (it isn't what the plugin writes, or can't
be read), nothing is synced or changed and what was loaded stays, as for `team-plugins.json`: the message names the file. Correcting it is
enough. Deleting it loses your presets, and makes every project start again from an empty default.

Each update of a plugin gets a new folder under `snapshots/`, so an open chat keeps the files it started with. A replaced
one is deleted after 7 days, except the latest. After an update, start a new chat.

OpenCode asks nothing about these folders by default. If your own `opencode.json` asks about folders outside the project, it
would ask again after each update; allow the snapshots once instead, with the full path of your storage folder:

```json
{ "permission": { "external_directory": { "*": "ask", "/Users/me/.local/share/opencode/team-plugins/snapshots/*": "allow" } } }
```

If `team-plugins.json` can't be used, the plugins loaded last stay active, no repository is synced, and the tree's place shows
the config path and what to correct. **Add repository**, **Remove**, the checkboxes and the interval are blocked until the file is
fixed. OpenCode Desktop then syncs at once. The file can't be used when:

- it isn't valid JSON (the message gives the line and column);
- a setting has the wrong type, such as a text in place of the `repositories` list, or a list has an empty or unusable entry (the
  message names it, as in `repositories[2]`). A setting you leave out has its default;
- a repository's URL holds a user name or a password, such as `https://name:token@host/path`. Remove the part before the `@`, and
  let a [Git credential helper](https://git-scm.com/doc/credential-helpers) keep the password. The next sync also removes it from
  the clone. **Add repository** refuses such a URL, also one with a user name alone (Azure DevOps and Bitbucket offer these): the
  URL works without that part. SSH URLs such as `git@host:org/repo.git` are fine;
- the file, or a folder above it, is a symbolic link to something that isn't there.

The file can be a symbolic link, for example to a folder where you keep all your settings: changes made in Desktop are saved in the
file it leads to.

Removing a repository deletes its clone and snapshots immediately. What you ticked in it is kept.

## Local clones

**Add local clone** asks for a folder that holds a clone of a team repository (or any folder laid out like one): its plugins
are used from there, where you edit them. `localRepositories` in `team-plugins.json` lists these folders, as absolute paths:

```json
{ "localRepositories": ["/Users/me/work/team-plugins"] }
```

- A local clone replaces the configured repository of the same name (its row says "replaced by your local clone").
- The folder is yours: the plugin never syncs it, or writes or deletes a file there. **Remove** only forgets the path.
- OpenCode Desktop reads its git history to mark what you pulled from others (`new` and `updated`). What you haven't committed has no
  mark. Switching to another branch there marks the differences too. There are no marks without git, or when the folder is only a part of a larger repository. Command-line sessions never run git.
- **Its scripts are never paused**: what is in the folder is what runs.
- An edit is loaded by the open sessions of OpenCode Desktop without a sync. If that doesn't happen, **Sync now** looks again.
- A symbolic link in one of its plugins fails the whole clone: replace it with an ordinary file. The links that Python makes in
  an environment named `.venv` or `venv` are fine, and a folder that you have no access to is skipped.
- A clone must not be inside the storage folder (see [Configuration](#configuration)). If one is, all updates stop, and the plugins loaded last stay active,
  until you move it (removing its line isn't enough, as the next cleanup would delete it).
- OpenCode reads the files of the clone, outside your project. If your own `opencode.json` asks about folders outside the
  project, allow the clone as you would the snapshots (above), for example `"/Users/me/work/team-plugins/*": "allow"`.

## What loads

For a new repository, write `.team-plugins/marketplace.json` and list the plugin folders.

```json
{
  "name": "team-agents",
  "plugins": [{ "name": "engineering", "source": "./engineering" }],
  "teamPresets": { "audit": { "enable": ["engineering/opencode/agents/auditor.md", "engineering/opencode/mcp/lint"] } }
}
```

An OpenCode-only team can start with just these two files under `engineering/`. There is no need for a
Cursor counterpart, a plugin manifest or a conversion record.

**opencode/agents/auditor.md**

```markdown
---
name: auditor
description: Check a change against its requirements.
mode: primary
steps: 8
permissions:
  - { action: shell, resource: "*", effect: ask }
---
Read the requirements and report any gaps with file names and line numbers.
```

**opencode/mcp.json**

```json
{ "servers": { "lint": { "type": "local", "command": ["node", "${CURSOR_PLUGIN_ROOT}/scripts/lint.js"] } } }
```

For that server, include the program at `engineering/scripts/lint.js` or substitute your own command.
Skills, commands, rules and helpers live at the plugin root. Cursor reads its agents, hooks and MCP files
under `cursor/`. A preset can select `engineering/cursor/mcp/lint` separately or name `engineering` to
take the whole plugin as each editor sees it. OpenCode leaves Cursor’s folder alone.

This neutral layout needs version 1.2.0 of this plugin and Cursor Team plugins 2.2.1. Older versions show no
plugins from such a repository. Existing Cursor repositories still
use `.cursor-plugin/marketplace.json` or top-level plugins with `.cursor-plugin/plugin.json`, with agents,
hooks and MCP files at the plugin root. Keep just one marketplace. Both layouts use the same `opencode/` files.

| Item | Loaded? | Notes |
| --- | --- | --- |
| Skill (`skills/<name>/SKILL.md` or declared `skills`) | Yes | Registered from the snapshot with frontmatter-stripped body; supporting files preserved minus paused scripts. Its ID is the name of its folder, see [The name of a skill](#the-name-of-a-skill). One with `opencode/autoinvoke: false` below `metadata:`, or `disable-model-invocation: true`, is registered too, but the model isn't offered it: its description stays out of the prompt. The first of the two wins. |
| Rule with `alwaysApply: true` | Yes | Injected as `{ type: "text", text }` via the session context hook; updates apply on the next turn. |
| Other rules (`globs`, `description`-only, manual) | No | Shown as a faint row. |
| Command (`commands/*.md\|mdc\|markdown\|txt`) | Yes | Expands `$ARGUMENTS` and `$1..$N` (single-pass); appends args when no placeholder is present. Quotes group words; a backslash is kept, as in `C:\docs\a.md`, except before a quote or a space (`my\ file`). `` !`cmd` `` stays literal and is never executed. |
| Agent (`opencode/agents/**/*.md`) | Yes | Can be native or converted. |
| MCP servers (`opencode/mcp.json`) | Yes | Each entry in `servers` has its own tick and review. |
| Cursor hooks and custom commands, agents and servers declared in `plugin.json` | No | Only the shared content and OpenCode items can run. |

### The name of a skill

As in OpenCode, the ID of a skill is the name of its folder, and `name:` in `SKILL.md` is only a label. `skills/git-release/SKILL.md` with
`name: Git Release` is the skill `git-release`, which lists show as `git-release (Git Release)`. The ID is what an agent's permissions and
`@git-release` in a message use:

```yaml
permissions:
  - { action: skill, resource: "*", effect: deny }
  - { action: skill, resource: "git-release", effect: allow }
```

A plugin that is itself a skill (`"skills": ["."]` in `plugin.json`) gives it the name of the plugin. A team skill with the ID of one of
yours, or of OpenCode, isn't loaded, and its row says so. Labels can be the same.

Up to version 1.2.0 the ID was `name:`. A permission or an instruction that uses such a name has to be changed to the folder's.

## Agents

Write native agents in `opencode/agents/`, including subfolders. The published file keeps the original
instructions, mode, permissions and steps. OpenCode loads no executable, invalid, misnamed or disabled agent.
For converted agents the output path matches the Cursor path below `agents/`, with a `.md` extension.

- An outdated conversion remains usable. A recorded conversion whose source is gone stays off.
- An agent of yours, of the project or of OpenCode with the same name wins: the team's is left out.
- Your own settings come first and the agent's permissions after them, as for an agent file of yours: a team agent that may
  not run commands stays so, even if you allow them everywhere. `ask` still asks you, and `opencode --auto` answers yes in your place: use
  `deny` for what an agent must never do.
- A team agent may read the folders that team plugins are used from without a question, unless it or your settings deny them.

## MCP servers

Write servers directly in the plugin’s `opencode/mcp.json` or convert them in Cursor. Invalid entries,
entries with `disabled: true` and recorded conversions whose source is gone stay off. A changed entry
waits for review independently of the other servers in the file.

- **Variables** are filled in when a project loads the server, and are never written to a file: `${env:NAME}`, `${NAME}`,
  `${NAME:-default}` (the default when `NAME` is unset or empty), `${CURSOR_PLUGIN_ROOT}` (the plugin's folder), `${userHome}`,
  `${workspaceFolder}`, `${workspaceFolderBasename}`, `${pathSeparator}` and `${/}`. They work in the command, `cwd`, the
  address and the values of `environment` and `headers`.
- **Environment variables are those of OpenCode's background server**, which may not be those of your terminal: see
  [Desktop and the command line](#desktop-and-the-command-line). A ticked server's row warns when a variable that it names
  isn't set. The server is still started: `${env:NAME}` is then empty, and `${NAME}` stays as it is written.
  It isn't loaded when its
  address, its `cwd` or its program is then empty. Set the variable, then restart the background server.
- **Put secrets in `environment` or `headers` only**: OpenCode writes the command line of a server that fails to start to
  its log.
- **A loaded server's row says when it doesn't work**: `starting`, `needs a sign-in`, `not connected` or `turned off in OpenCode`,
  for the project that you look at (the settings page: none, so your home folder). The tooltip gives the reason in a few words.
  OpenCode's own error, which can hold a token, is in **Session details**, **MCP**, of a chat, where you also sign in and turn a
  server on or off. **Try again** starts a server that failed or needs a sign-in, in every open project where it is so. It doesn't
  read variables again: after you set one, run `opencode service restart`.
- A server of yours or of the project with the same name wins, also a disabled one. Between two team servers of one name,
  the first in order is loaded.
- **An update restarts** the servers that run from the plugin's folder (`${CURSOR_PLUGIN_ROOT}`) when a file of that plugin changes,
  as it then gets a new folder, and those whose entry changed. Another plugin of the repository doesn't count. A restart stops what
  the server is doing. When an automatic update would restart or
  stop a server that is connected, it waits: a message asks, with **Update now**, and the repository's row says
  "Update available". **Sync now** installs it too.
- A change of the server's default branch, or going back to it by editing the settings by hand, waits in the same way. A branch
  that you name in the settings is loaded without a question.
- `timeout` is an object of whole milliseconds, such as `{ "startup": 5000 }`. OpenCode refuses a number alone, so such an entry is invalid.
- A server should keep its data outside the plugin's folder, which is replaced at each update.
- In a local clone, editing a script doesn't restart the server that runs it: it runs the old code until it restarts.

## Converting an agent and a server

Done once per item, by someone who writes the team's plugins, in the [Cursor extension](https://github.com/mathieugun/cursor-team-plugins#readme). You can
also write the files of `opencode/` by hand; `converted.json` is then not needed.

This example uses an existing Cursor repository. In a neutral repository the two Cursor inputs are
under `review/cursor/`. The three outputs are the same in both layouts.

A plugin `review` has a read-only agent in `review/agents/security/auditor.mdc`:

```markdown
---
name: auditor
description: Looks for security problems in a change.
model: claude-4-sonnet
readonly: true
---

Read the changed files and list the security problems you find. Change nothing.
```

and a server that needs a token, in `review/mcp.json`:

```json
{
  "mcpServers": {
    "tickets": {
      "command": "node",
      "args": ["${CURSOR_PLUGIN_ROOT}/servers/tickets.js"],
      "env": { "TICKETS_TOKEN": "${env:TICKETS_TOKEN}" }
    }
  }
}
```

In Cursor, right-click the plugin and choose **Convert to OpenCode**. It writes three files and commits nothing.

`review/opencode/agents/security/auditor.md`: the subfolder and the name are kept, and the extension becomes `.md`.

```markdown
---
name: auditor
description: Looks for security problems in a change.
mode: subagent
permissions:
  - { action: "*", resource: "*", effect: deny }
  - { action: read, resource: "*", effect: allow }
  - { action: read, resource: "*.env", effect: ask }
  - { action: read, resource: "*.env.*", effect: ask }
  - { action: read, resource: "*.env.example", effect: allow }
  - { action: glob, resource: "*", effect: allow }
  - { action: grep, resource: "*", effect: allow }
  - { action: webfetch, resource: "*", effect: allow }
  - { action: websearch, resource: "*", effect: allow }
  - { action: skill, resource: "*", effect: allow }
  - { action: shell, resource: "*", effect: ask }
  - { action: external_directory, resource: "*", effect: ask }
---

Read the changed files and list the security problems you find. Change nothing.
```

`review/opencode/mcp.json`:

```json
{
  "servers": {
    "tickets": {
      "type": "local",
      "command": [
        "node",
        "${CURSOR_PLUGIN_ROOT}/servers/tickets.js"
      ],
      "environment": {
        "TICKETS_TOKEN": "${env:TICKETS_TOKEN}"
      }
    }
  }
}
```

`review/opencode/converted.json` records which Cursor text each version was made from, to tell when one is outdated.

**What the permissions mean.** The last rule that matches wins. This agent reads and searches files, uses the web and skills, and asks before a `.env`
file, a shell command or a folder outside the project. Everything else is refused: edits, and the tools of MCP servers too.

**What to review**

- The message at the end names what has no equivalent, here `model: claude-4-sonnet`. The agent then uses OpenCode's choice, unless you add a
  `model: provider/model` line.
- An agent without `readonly: true` gets no `permissions`: it may do what OpenCode lets any agent do. Add rules if that is too much.
- `shell` asks, because OpenCode can't tell which commands change something. Make it `deny` if the agent never needs one.
- The server's program and its variables. The token itself is in neither file: each person sets `TICKETS_TOKEN` on their computer.

**What to commit**: the three files, with the Cursor files they were made from. Teammates get them with their next sync, and whoever has the whole
plugin ticked has to accept the agent and the server.

**Independent items and deletion.** Only entries in `opencode/converted.json` link a file or server to
Cursor. A whole-plugin conversion skips native items even if their names match. To replace one, select
the individual Cursor item and confirm replacement. Renaming a Cursor source carries its recorded output.
Deleting `agents/security/auditor.mdc` makes the recorded `opencode/agents/security/auditor.md` an orphan.
It stops loading and Cursor offers to remove it on the next whole-plugin conversion. Without a record,
the OpenCode agent remains independent. The same rule applies to each server name.

## Troubleshooting

### An item is missing

An item goes through four steps. Its row in the tree says where it stopped, and its tooltip says why. Look at the **panel beside a chat**: the settings page
belongs to no project, and doesn't know the project's own items.

| Step | What you see when it stopped there | What to do |
| --- | --- | --- |
| **Chosen** | The box is empty (in this project's panel), or the row is faint: this item can't load in OpenCode, or has no OpenCode version | Tick it in the panel of the project. For a faint row, see [What loads](#what-loads) |
| **Published** by Desktop | `not published yet`, `paused` or `script to accept` | **Show changes** and **Accept**, or correct the error under the repository's row and choose **Sync now** |
| **Loaded** in this project | `name already used` | Rename or remove your own item of that name, or keep yours |
| | `refused by OpenCode` | Its file has to be corrected in the repository. **Sync now** tries again |
| | `not loaded in this project` | A failed reload: **Sync now** tries again. If a server's row names a variable that isn't set, set it in a terminal and run `opencode service restart` there: **Sync now** doesn't read variables again |
| **Connected** (MCP servers only) | `starting`, `needs a sign-in`, `not connected` or `turned off in OpenCode` | The tooltip says why, and a chat of the project has the full error under **Session details**, **MCP**. Repair the cause, then **Try again** on the row. In a terminal, `opencode mcp list` gives the status (just after a start it can list none: run it again) |

If the row is fine and a chat doesn't know the item, start a new chat, and restart a `--standalone` or `serve` session.

### A whole repository or plugin is missing

- **The Team Plugins page isn't there**: the desktop extension isn't approved, or the server still runs without the plugin. Run
  `opencode service restart` and restart OpenCode Desktop.
- **Error under the repository's row**: its last working version stays active, and the other repositories go on syncing. A local clone is
  read where it is, so it has no earlier version: nothing of it loads until it can be read again.
- **Git can't sign in, or gets no answer**: run `git ls-remote <url>` in a terminal, answer what it asks, then **Sync now**. If the terminal works and
  Desktop doesn't, the background server has another environment: run `opencode service restart` in that terminal.
- **It has no row, though it is in `team-plugins.json`**: another entry is the same repository, also by its other address (HTTPS or SSH). The
  first entry is used.
- **`same name as …: not loaded`**: two repositories have the same name, and the first is used. **`replaced by your local clone`** is as
  intended.
- **No plugins under the repository**: its layout, on the branch that you follow, isn't that of a
  [team repository](https://github.com/mathieugun/cursor-team-plugins#the-team-repository). When a marketplace lists plugins, only those are read.
- **A command-line session has nothing of a repository**: look in `load-errors.log`, below.

### A branch switch fails

The row names both branches, as in `main (topic requested)`, and the plugins of the first stay active. `waiting to switch` means that the next sync does
it. With an error, the branch may be misspelt, or deleted after a merge: correct or remove its `branch` in `team-plugins.json`, then
**Sync now**. There is no menu for the branch in Desktop.

### `updates paused: conflict`

Someone edited a file in the plugin's own clone, and an update changes the same lines. The version from before stays. Copy the edit elsewhere if you want
to keep it, then **Remove** the repository, which deletes that clone, and add it again: your ticks are kept. For edits that last, use a
[local clone](#local-clones).

### The configuration is refused

The tree's place shows the path of the file, `team-plugins.json` or `setup.json`, and what to correct; what was loaded stays active. For a URL with a password and for a linked
file, see [Configuration](#configuration).

### `load-errors.log`

In the storage folder. A session writes it when it can't load a whole repository, as OpenCode has no place for a plugin's message in a command-line
session. It has the time, the project's folder and a line for each repository with the reason. The next failure replaces it, and a success
doesn't delete it: look at its time. It says nothing of single items, variables or servers that don't start.

### A symbolic link in a plugin

A commit with a symbolic link in a plugin is never installed, as in the Cursor extension: a team plugin is made of ordinary
files and folders. Replace the link in the repository. For a file that several skills use, keep it at the root of the plugin
(`scripts/analyze.py`) and refer to it from each skill (`../../scripts/analyze.py`). If the message says that git records
the file as a link, delete it and commit, then add an ordinary file. `node_modules`, `__pycache__`, `.venv`, `venv` and
`.direnv` may hold links: those aren't copied. A Python environment under another name is
refused. Links outside the plugin folders don't matter.

A skill's folder can't have one of those five names: such a skill is an error of its repository too, until the folder is renamed.
