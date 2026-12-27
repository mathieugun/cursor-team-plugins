# 85. Plan and results

Read 85-opencode-documentation.md first, **Measured** and **Decisions** above all. Written by the main model, not delegated: the work is wording.

## Changes

- `opencode/README.md`: first use at the top (requirements, install, approval, repository, tick, check), then the comparison with Cursor, what runs and
  what waits, Desktop and the command line, the reference sections, and troubleshooting last. **Pausing** and **When a repository can't be
  read** go into the new sections. Absolute links only, as npm shows the file alone.
- `README.md`: a link near the top and one in **Agents and MCP servers for OpenCode**, both absolute.
- `opencode/gui/plugin.toml` (description), `opencode/package.json` (`homepage`), `docs/code-shape.md` (agents and servers are registered; whose
  environment the server has; what the command line shares).
- `test/opencode-readme.test.js`: the configuration example is accepted and keeps both repositories; both conversion examples are what the converter writes;
  every link is absolute or an anchor that exists; every row text named in the troubleshooting table is in the code.

## Not to do

No change of behaviour, no version, no release history. The Cursor wording in shared messages was to stay; it changed after the review, see **Results**.

## Results

2026-12-27, macOS, Node 24.24.0, OpenCode 2.6.7.

- Suite: 1,587 passed, 12 skipped (1,580 and 12 before). Linux: 1,571 passed, 28 skipped. Lint clean.
- `scripts/opencode-live-test.js --npm`: all passed on the final code. One run beside two suites lost a click on a checkbox (load 15); alone,
  it passed.
- The tarball verifies, and its root README is the guide; the packaged Cursor README has both links.
- Six breaks in a copy (an example, the converter, a link, an anchor, a row's text): the new test failed each time.
- `opencode mcp list` tried in the sandboxed copy. A sentence that a repository needs a `marketplace.json` was wrong and went before the review.
- agy: approved in round 2. Five findings, all right and fixed: a repository listed twice has no row in OpenCode; a missing variable needs a restart
  of the server, not a sync; **Convert to OpenCode** isn't in Cursor's command palette; two gaps in the test.
- Not tested: Windows; whose environment the server has on Linux and Windows; the page on npm, which changes with the next release.
- After the review, at the user's request: a branch or repository that isn't found, or refused, names `team-plugins.json` in OpenCode (`openCodeResult` in
  `lib/remoteErrors.js`). It rewords what is shown, not the state file, so a state saved by 0.1.0 is right too. agy has not seen this change.
