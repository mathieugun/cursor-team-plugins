# 82. OpenCode 0.1.1 — keep the last working setup when settings are unsafe

**Status:** done on 2026-12-27. The decisions below replace what the rest says otherwise.

Findings A, B and H of 12-opencode.md. The reproductions there give the starting fixtures.

An accidental edit must never turn on an excluded server, a pasted password must never become a saved setting,
and changing a setting must leave the user's configuration link intact.

## What should happen

### A. Validate the supplied settings

- Check the shape of the known fields of `team-plugins.json` before `opencode/config.js` normalizes them.
  Missing optional settings keep their defaults. Preserve unrelated keys on a write.
- Check the lists and their members. `repositories` accepts URL strings and objects with a URL and an optional
  branch. `localRepositories`, `enabled` and `excluded` are lists of strings. Keep the existing rules for local
  path errors, duplicate repositories, whitespace, unknown selection IDs and temporarily missing items.
- A supplied interval must be a finite, nonnegative number. Keep zero for off and the existing bounds for
  positive values. Don't replace a wrong type with the default interval.
- On a wrong type or an unusable entry, identify the field, including the index for a list member. Never quote a
  potentially sensitive value. Use the existing invalid-configuration behavior for startup, timed and manual sync,
  publication, cleanup and mutations. Keep the last published setup available to the CLI. Desktop should recover
  when the file is corrected.

### B. Keep credentials out of repository settings

- Refuse an HTTP(S) repository URL containing credentials in **Add repository** before any config write or Git
  call, including branch validation. Give a redacted explanation and suggest a URL without credentials and a Git
  credential helper. Cover both forms of repository entry.
- Detect credentials already present in a hand-edited or older config. Explain how to correct the entry without
  echoing its contents. Leave the file untouched. Don't copy the credential into a new config, clone, log, message,
  state file or RPC response.
- Reuse the URL parsing and credential handling in `lib/gitUrl.js` and `lib/remoteErrors.js`. SSH usernames such
  as `git@` still work. Leave `normalizeUrl`, repository keys and Cursor behavior unchanged.

### H. Preserve a linked configuration file

The reader already supports a symbolic link. A normal atomic save replaces that link with a separate file.
Prefer refusing a Desktop write through a linked config with a message telling the user to edit its target.
Keep reading a valid linked file. A dangling link must never turn into a new regular file during a save.

The alternative is to preserve the link and write its target atomically, locking the same file for every alias.
It costs more to handle relative or broken links and concurrent writers. Settle the choice before implementation.
Apply it to every settings change, including the changes to approvals or clones that a toggle or removal can trigger
before the config write. The rule about links inside team plugins is independent.

## Upgrade decision

Before planning, ask which releases must carry over, as in 04-simple-rules.md. Include 0.1.0 users with malformed
settings, a credential-bearing URL or a linked config. Explain what would stop updating or become read-only and
how to recover. No automatic migration or deletion of old files is requested.

## Done when

- Reproduce A with an accepted, excluded server. A string in place of its exclusion list leaves the server off,
  the last publication and snapshots unchanged, and an error visible until repair. Test a malformed list member,
  branch and interval, omitted options, and a valid config with unrelated keys.
- Extend the redaction test to inspect the file itself and verify zero Git calls, including a URL with a branch.
  Use dummy values and no network. Test an existing file, ordinary HTTPS, SSH and a local bare repository.
- Change the interval and a selection through a temporary linked config. Verify the link survives and either the
  target changes atomically or the operation fails clearly with no partial changes. Cover a broken link too.
- Use `test/opencode-config.test.js` and manager fixtures in `test/opencode-helpers.js`. Extend the Desktop
  invalid-config recovery scenario. Update `opencode/README.md` and record decisions in `docs/code-shape.md`.

## Measured on 0.1.0 (2026-12-27)

Throwaway folders, dummy passwords, no network. A, B and H reproduce. Also:

- `"enabled": {}` or `"repositories": "<url>"` unloads every plugin without an error.
- A dangling link is read as "no file": 3 published items became 0, and the next save replaced the link.
- A URL with a password in `localRepositories` reaches the RPC reply unredacted, as the row's path.
- After the password is taken out of a repository's URL, the next sync removes it from the clone's `.git/config` too, without
  cloning again.
- A linked folder (`~/.config/opencode` itself) keeps its link: only a linked file is concerned.

## Decisions

By the user, 2026-12-27:

- **A password already in the file, after an upgrade:** the file is invalid, like broken JSON. What was loaded stays; no repository
  syncs and no setting changes until it is corrected. One rule for every unsafe setting.
- **A user name alone** (`https://my-org@dev.azure.com/...`) is refused too: a token is often pasted there.
- **A linked file:** the save goes to the file the link leads to, and the link stays. This is the alternative of section H, not its
  preference. A link to nothing, the file or a folder above it, is an invalid configuration.
- **Review** by agy.

Chosen without asking: 0.1.0 is the only release, so nothing is migrated. `null` and blank entries are wrong types. Spaces around a
value are trimmed as before. `localRepositories` gets the check for credentials. An HTTP port that isn't a number counts as a
password (`https://user:pa/ss@host/x`).
