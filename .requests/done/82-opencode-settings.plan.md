# 82. Plan and results

## Plan

- `lib/remoteErrors.js`: `hasCredentials(url)`, beside `withoutCredentials`, which stays as it is, like `normalizeUrl`.
- `opencode/config.js`: `settingsError` before `normalizeConfig`, so that every reader (sync, publication, cleanup, changes) gets it through
  `openConfig`. A dangling link is an error. `updateConfig` locks and replaces the link's target, and stops when the link changed
  meanwhile.
- `opencode/manager.js`: `addRepository` refuses credentials before the branch check, which is the first git call. `toggleItem` accepts
  inside the config's lock, so a tick that can't be saved accepts nothing.
- Traps: never quote a value; keep the unrelated keys and their order; the lock belongs beside the target, or two links to one file
  would have two locks.

| Guard | Test that fails without it |
| --- | --- |
| Types, entries, interval | `opencode-config`: a setting of a wrong type; `opencode-manager-safety`: unsafe settings turn on nothing |
| Credentials in the file, in both lists | the same two |
| Credentials in **Add repository**, a password with a `/` | `opencode-manager`: addRepository refuses credentials; `remoteErrors`: hasCredentials |
| Link kept, one lock, link changed meanwhile | `opencode-config`: a save through symbolic links; `opencode-manager-safety`: a linked configuration |
| Dangling link | `opencode-config`: a symbolic link to nothing; `opencode-manager-safety`: a linked configuration |
| Nothing accepted by a tick that isn't saved | `opencode-manager-safety`: a tick that cannot be saved |

## Results

2026-12-27, macOS, Node 24.24.0.

- Suite: 1,531 passed, 12 skipped (1,522 and 12 before). Linux: 1,515 passed, 28 skipped. Lint clean.
- `scripts/opencode-live-test.js`: all passed, with new steps for a wrong type, a password in the file, a password in **Add repository**,
  and settings that are a link from the first tick on.
- Each guard was broken in a copy: a test failed every time.
- agy approved after 2 rounds. Round 1 found one major defect: behind a linked folder that is gone, three actions gave a raw system error,
  as the lock's folder was made before the file was read. It also found a link that breaks during a save being replaced, and gaps in tests.
  All are fixed, with tests that failed before.
- Not tested: Windows, where the tests of linked files are skipped for an account that can't make symbolic links.
