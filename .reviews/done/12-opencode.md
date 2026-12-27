# 12. OpenCode 0.1.0 review

Reviewed `main` at `68d7197` on 2026-12-27. Scope includes the shared libraries, conversion in Cursor, the OpenCode
server and Desktop plugin, packaging, tests and documentation. A, B and H are fixed (82-opencode-settings.md), and so are C
and E (83-opencode-sync.md) and D, F and G (84-opencode-loaded-items.md). The
documentation is done (85-opencode-documentation.md). Closed on 2026-12-27; `ideas.md` points to the roadmap below.

The split between Desktop and the CLI works well. The main risk is that the configuration, checkout, publication and
running project can disagree without the user knowing. Fix those cases before extending the feature set.

| Finding | Priority | Proposed for 0.1.1 |
| --- | --- | --- |
| A. A malformed exclusion can enable a server | High | 82-opencode-settings.md |
| B. A Git password remains in the configuration | High | 82-opencode-settings.md |
| C. A catalog change can restart a connected server without asking | High | 83-opencode-sync.md |
| D. An edit can be missed even after Sync now | Medium | 84-opencode-loaded-items.md |
| E. The tree can show the requested branch while another is loaded | Medium | 83-opencode-sync.md |
| F. Sync now does not retry a refused MCP registration | Medium | 84-opencode-loaded-items.md |
| G. An active agent can lose its checkbox | Medium | 84-opencode-loaded-items.md |
| H. Saving settings replaces a symbolic link | Medium | 82-opencode-settings.md |
| Documentation and installation guidance | | 85-opencode-documentation.md |

## Reproductions

Use temporary repositories, config and storage. `makeManager(t, files)` in `test/opencode-helpers.js` starts with
`team-test:review` ticked, a bare remote and a second working tree. Its `push` writes a teammate's commit to that
local remote. For A and C, include this `review/opencode/mcp.json` in the initial commit. The fixture already has
the corresponding Cursor server. No server process is needed to check the publication or its path.

```json
{
  "servers": {
    "lint": { "type": "local", "command": ["node", "${CURSOR_PLUGIN_ROOT}/lint.js"] }
  }
}
```

The observations below come from targeted probes. C simulates the connected server list, D and F control the host
callbacks, and G checks the tree data. The separate live run covered the existing scenarios.

### A. A malformed exclusion can enable a server

`opencode/config.js:41–85,161` (`stringArray`, `normalizeConfig`).

1. Untick `team-test:review/mcp/lint` under the ticked plugin. Check that the active list contains no server.
2. In `team-plugins.json`, change `"excluded": ["team-test:review/mcp/lint"]` to
   `"excluded": "team-test:review/mcp/lint"`. The file is still valid JSON.
3. Run `syncNow({ startup: true })` and load the publication again.

The sync reported no configuration error and `lint` returned to the active list. The reader turns a string into an
empty list. A wrong type can also empty the list of repositories or restore the default polling interval.

**Recommendation.** Validate supplied fields and individual entries before normalization. Report the offending field,
block mutations and keep the last publication until the user fixes the file. Keep defaults for omitted fields.

### B. A Git password remains in the configuration

`opencode/manager.js:1092–1124` (`addRepository`), `opencode/config.js:173–184`.

1. Create a manager with a temporary config file and a nonexistent `gitPath` so no connection is possible.
2. Add `https://example:DUMMY@host.invalid/team.git` without a branch.
3. Compare the RPC result and the contents of `team-plugins.json` after the clone fails.

The response hid `DUMMY`. The file contained the entire URL. The existing test in `test/opencode-manager.test.js:182`
checks only the serialized state. Saving the URL happens before the first sync.

**Recommendation.** Refuse embedded HTTP(S) credentials before saving or invoking Git. Explain how to use a Git
credential helper. Detect existing entries without quoting the secret or silently rewriting the file. Keep SSH usernames.

### C. A catalog change can restart a connected server without asking

`opencode/manager.js:966–995` (`serversToRestart`), `opencode/snapshots.js:268–331`.

1. Tick `team-test:docs` too. Have `runningServers` report `team-test:review/mcp/lint` connected with
   `usesPluginRoot: true`. Save the current path from `pluginDirOf`.
2. Remove only the `docs` entry from `.cursor-plugin/marketplace.json`. Leave both plugin folders untouched.
3. Age the fixture's last sync as in `test/opencode-manager-servers.test.js`. Run `syncNow({ timed: true })`.
4. Compare the result, questions and path of `review` with the previous publication.

The result was `updated`, the questions were empty and the path changed. That changes the expanded command of the
connected server. The probe measured the changed path. It did not interrupt a real tool call.

The prediction checks files under currently ticked folders. Dropping a plugin from the catalog also changes the
contents of the shared snapshot, even when the remaining server entry is identical.

**Recommendation.** Compare the selected plugin folders for the incoming tree with those in use. Share that decision
with publication. An automatic update that changes a connected server's root should wait before the checkout moves.

### D. An edit can be missed even after Sync now

`opencode/index.js:181–195,490–529,575–589,642–646` (`refreshLocalState`, `check` and the transforms).

1. Add a local clone, tick `review` and register its skills in a fake host. Record the text passed to `editor.add`.
2. Change the body of `review/skills/code-review/SKILL.md` to `new text`.
3. Before the watcher checks the edit, invoke the registered MCP transform with an editor whose `list()` returns
   an empty list. This simulates a late callback from an earlier reload.
4. Invoke the Desktop `syncNow` handler and the ordinary, unforced `reload`. Compare the registered body with a fresh
   load from disk.

The skill transform ran only once. The host still had the old body, while a fresh load returned `new text`.
The MCP transform refreshed the shared state, so the next check compared two reads of the new text. A local edit
doesn't advance the publication generation.

**Recommendation.** Compare what each kind was successfully given with what it should receive. Reading another kind
must never acknowledge a pending change. Keep the comparison in memory and cover the ordering deterministically.

### E. The tree can show the requested branch while another is loaded

`opencode/manager.js:645,1039–1044`, `lib/sync.js:175` (`recentlySynced`).

1. Sync `main`. On the fixture remote create `topic` with a different body for the code-review skill.
2. Change the repository entry in `team-plugins.json` to `{ "url": "<same URL>", "branch": "topic" }`.
3. While the previous sync is recent, run the startup sync. Inspect the repository row, the managed checkout's
   current branch and the published skill. Then run **Sync now**.

Startup returned `skipped`. The row showed `topic` and `up to date`, while the checkout and skill were from `main`.
The manual sync switched to `topic` and loaded the expected text.

**Recommendation.** Only skip a recent sync when the checkout still matches the requested target. Show the difference
between requested and actual branches while a switch is pending or has failed.

### F. Sync now does not retry a refused MCP registration

`opencode/index.js:460–488,499–509,648–668`, `opencode/gui/tree.js:62–65`.

1. Publish a valid team server. Use the fake MCP editor pattern in `test/opencode-servers.test.js`.
2. Make `editor.set` throw on the first registration. Let subsequent calls succeed.
3. Without changing any file, call **Sync now**, then the ordinary `reload`. Count calls to `set`.

There was only one attempt and the server was still absent. A rejected reload sets `behind`, but a refusal of one
entry is caught inside the transform and forgotten. The tooltip promises that **Sync now** retries.

**Recommendation.** Retry refused registrations on explicit sync even with an unchanged generation. Keep other
servers available. Avoid a retry loop and keep expanded values and host errors out of logs and RPC replies.

### G. An active agent can lose its checkbox

`opencode/convert.js:113–123`, `opencode/gui/tree.js:180–192` (`unloadedRow`).

1. Start with `review/opencode/agents/reviewer.md` containing a valid agent named `reviewer` and the body `Old`.
2. Have a teammate add `disabled: true` to its frontmatter and change its body to `New`. Sync without accepting.
3. Load the published agents. Pass them as `loadedItems` to `getState` and expand all rows in `treeRows`.

The running body was `Old`. Its row said “agent · paused” and offered **Show changes**, **Accept** and **Open file**,
with no checkbox. The user had to accept the change or turn off the whole plugin to stop that agent in the tree.

**Recommendation.** Let people untick a selected catalog item even when the incoming version can't load. Preserve
the reason and the pause actions. Don't offer to enable an unusable item.

### H. Saving settings replaces a symbolic link

`opencode/config.js:173–184`, `lib/fsUtil.js:117–121`, `opencode/index.js:252–255`.

1. In a temporary folder, create `dotfiles/team-plugins.json` with `updateIntervalMinutes` set to 30.
2. Make the manager's configuration path a symbolic link to that file.
3. Set the interval to 60 in Desktop. Inspect the link with `lstat` and read both paths.

The original target still said 30. The configuration path was now an ordinary file containing 60. The atomic rename
replaced the link. Further edits to the dotfiles copy no longer reach OpenCode.

**Recommendation.** Either lock and update the real target while preserving the link, or refuse the write with a clear
explanation. The latter is simpler. This concerns the user's configuration file, separate from links in team plugins.

## Design and architecture

Keep the shared catalog, selection, Git and approval logic in `lib/`. The immutable snapshots and atomic publication
give the CLI a consistent list without requiring Git, synchronization or locks. Explicit agent and MCP conversions
let authors review the result before committing. The different pause rules for scripts, agents and servers fit the
way they run. Keep the dependency-free packaging and the record of host probes in `docs/code-shape.md`.

Keep the per-project managers. The two-project live scenarios passed, and the previous decision in
74-opencode-shared-manager.md still holds. A shared manager wouldn't fix D, which occurs within one project.

Separate the user's selection, the checkout, accepted versions, the snapshot, the published list, the items given
to OpenCode and the processes actually running. C, D, F and G each illustrate a different point where these can diverge.

At 1,426 lines, `opencode/manager.js` is a candidate for gradual extraction as behavior changes. Leave sequencing
and locks there. Possible boundaries are snapshot planning and retirement in `opencode/publication.js`, tree state
and explanations in `opencode/state.js`, and file inspection, diffs and acceptance checks in `opencode/inspection.js`.
Keep shared decisions in `lib/`. No general rewrite is needed for 0.1.1.

Production discards most internal log messages. Promote the logging idea in ideas.md when adding diagnostics.
Preserve redaction, particularly for errors that can contain expanded MCP commands.

## Documentation gaps

- The root `README.md` describes conversion without linking prominently to installation of the standalone plugin.
- `opencode/README.md:89–93` shows the same repository via HTTPS and SSH. Normalization drops the second entry
  and its branch. The local example can also hide a managed repository with the same marketplace name.
- `opencode/README.md:153–154` says agents have the same path. `lib/openCode.js:605` always writes a `.md` version,
  even for a `.mdc` or `.markdown` source.
- `opencode/gui/plugin.toml:5` omits agents and MCP servers. `docs/code-shape.md:619` still says agents aren't registered.
- Add a first-run walkthrough, requirements and troubleshooting, trust limits, a Cursor/OpenCode comparison and a
  worked example of both conversions. See 85-opencode-documentation.md.

## Suggested roadmap beyond 0.1.1

These are candidates, without a release commitment.

| When | Candidate | Benefit |
| --- | --- | --- |
| 0.2.0 | Diagnostics and Check Git | Explain Desktop authentication, PATH and environment differences |
| 0.2.0 | MCP connection status and reconnect | Distinguish registration from a working connection |
| 0.2.0 | Apply repository presets | Reuse team onboarding choices |
| 0.2.0 | Change branch from the repository menu | Avoid manual config edits |
| 0.3.0 | Per-project selection overrides | Limit tools and instructions to the projects that need them |
| 0.3.0 | Search and filter the tree | Find active, paused, outdated or unsupported items in large catalogs |
| 0.3.0 | Context cost estimate | Reuse the estimates in `lib/context.js` |
| Later | Read-only CLI status | Inspect active, excluded and paused items from a terminal |

Defer OpenCode-native authoring, pushing, hooks and automatic translation of glob-scoped rules. The first two overlap
with Cursor's workflow. The others need a clear account of how their behavior would carry over.

## Verification at the reviewed commit

macOS, Node 24.24.0. The focused run is a subset of the full suite.

| Check | Result |
| --- | --- |
| `node scripts/test.js` | 1,522 passed, 12 skipped, 0 failed |
| OpenCode, conversion, code versions and pausing tests | 364 passed, 1 skipped, 0 failed |
| Biome lint | 211 files passed |
| `node --check extension.js` | Passed |
| Verification of the 0.1.0 tarball | Passed, 70 files |
| `node scripts/opencode-live-test.js` | Desktop and CLI scenarios passed in 94 seconds |

Five watcher tests initially failed in the command sandbox and passed outside it with isolated fixtures.
Windows, Linux and the `--npm` live variant were not rerun. The probes above identify gaps in the passing suite.
