# Plan 65: one Git URL parser

## Context
Request `65-git-url-parser.md`, version 1.0.17 (no bump). Callers: `lib/repos.js` `normalizeUrl`, `lib/remoteErrors.js`
`remoteHost`, `lib/pullRequest.js` `parseRemote`; `lib/invite.js` and `lib/newRepo.js` only import `TRANSPORT`.

## Measured facts
- `test/fixtures/git-urls.json` (71 URLs) holds the outputs of the seven functions at `b7f6000`, before any change. A
  `null` `normalizeUrl` depends on the current folder or drive (found by running it from two drives).
- The new `normalizeUrl` against the old one over 503,845 generated URLs, both platforms: two differences, both text no
  git server can have (`ssh://[h@\:b]`, `https://h@/~ :@1@`). The four validation functions: none.
- Git 2.47 (`git ls-remote`): `https:/h/a` is SCP form (host `https`), `https:///h/a` and `https://h:/a` are HTTPS URLs.

## Design
- `lib/gitUrl.js`: `TRANSPORT` (moved from `remoteErrors`), `parseScp`, `parseGitUrl` ->
  `{ transport, kind: 'url' | 'scp' | 'path', scheme, user, host, port, path }`. The user info ends at the last `@` before
  the first `/`, `?` or `#`. One slash after the scheme is a URL only after a transport prefix. A scheme has two
  characters at least.
- `normalizeUrl`: a URL with a bad port, or a query right after the host, is still read as `host:path`, and a URL
  without a host still takes its user as the host: those keys existed.
- `remoteHost`: the host of a URL other than `file:`, or of an SCP form without backslash and longer than one letter.
- `parseRemote`: http, https, ssh or git, digits or nothing as the port, a path starting with `/`; or an SCP form with
  no transport prefix.

## Impact
Pull request pages (`pullRequestPage`, also the `.pullRequest` suffix of a repository row) appear for the corrected URLs.
Clone folders, invite links and the validation of typed URLs don't change.

## Not handled
The validation functions and `legacyNormalizeUrl` (see the request).

## Tests
`test/gitUrl.test.js`: the parsed form case by case; the corpus against the fixture, with every intended difference of
`remoteHost` and `parseRemote` listed in the test. `test/pullRequest.test.js`: the page of a URL whose password has a
raw `@`, and of one with a transport prefix.

## Keep in step
`AGENTS.md` (layout, tests), `docs/code-shape.md`, `.requests/ideas.md` (entry removed), `04-architecture.md` #4 and
`09-full-code-review.md` item E (status). README: nothing (no setting or command changes).

## Commands
`node scripts/test.js gitUrl pullRequest remoteErrors repos invite newRepo`, then `node scripts/test.js` and the lint.

## Hand checks
None: pure functions, covered by the unit tests. No live scenario is added for the same reason.
