# 65: one Git URL parser

From `ideas.md` (left out of request 64 on 2026-12-12; `09-full-code-review.md` item E, `04-architecture.md` #4):
`repos`, `remoteErrors`, `pullRequest`, `invite` and `newRepo` each parse Git URLs with their own regexes. Share one
parsed form and keep each caller's rules. Clone keys come from `normalizeUrl`: freeze the current outputs over a corpus
of URLs on `win32` and `posix` first.

## Decisions (2026-12-12)

- A shared parser, used by `normalizeUrl`, `remoteHost` and `parseRemote`.
- `normalizeUrl` gives the same result as before. `remoteHost` and `parseRemote` are corrected where they misread a URL:
  - a raw `@` in a password: `https://me:pa@ss@org.visualstudio.com/p/_git/r` opened a pull request page at
    `https://ss@org.visualstudio.com/...` (the end of the password in the link), and GitHub got no page;
  - `https::https://github.com/o/r` got no pull request page;
  - `git@[::1]:a/b`: the host was not recognised in error messages.
- `isNetworkGitUrl`, `isLocalPath`, `repoUrlError` and `urlError` keep their own rules: they decide what is accepted.
  `legacyNormalizeUrl` stays as it was in 0.9.3, to find old clones.
