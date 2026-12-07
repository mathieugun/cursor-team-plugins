# Plan: 50. Run the live tests without taking the focus on Windows

## Context
- Repo: `cursor-team-plugins` (plain JavaScript CommonJS + stdlib Python helper scripts; no npm dependencies, no build step).
- Request: `50-live-tests-without-focus.md`.
- Workflow notes: `.claude/implement.md`.
- Version: `1.0.11` (unchanged: developer test-runner change only, nothing packaged in the VSIX changes).
- Files involved:
  - `scripts/win_desktop_run.py` (new): stdlib Python 3 `ctypes` helper that creates a Win32 desktop (`CreateDesktopW`), launches a child process on `WinSta0\<name>` (`CreateProcessW` with `STARTUPINFOW.lpDesktop`), binds it to a Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), waits for exit, and cleans up.
  - `scripts/live-test.js` (lines 6, 31, 110-138, 283-369, 469-607): add `--visible`, `findPython()`, `launchCommand()`, and per-worker hidden-desktop launching on Windows by default.
  - `test/live-test.test.js` (lines 1-60, end of file): update `parseArgs` tests, add `launchCommand` tests, and add a Windows-only `runAll` test with `desktop: true` against `test/fixtures/live-fake/cursor.js`.
  - `docs/development.md` (lines 90-115): document `--visible`, `scripts/win_desktop_run.py`, and hidden-desktop behaviour/timings.
  - `AGENTS.md` (lines 67-72, 115): list `win_desktop_run.py` under `scripts/` and `[--visible]` in Commands (keep file under 24,000 bytes).
  - `.claude/implement.md`: add the Win32 desktop probe fact under **Facts for plans**.

## Measured facts (don't measure them again)
- **Win32 secondary desktop with Cursor 3.33.23 (2026-12-07, Windows 11, 16 logical cores):**
  - Scratch `win_desktop_probe.py` (`CreateDesktopW` + `STARTUPINFOW.lpDesktop = "WinSta0\\<name>"` + `CreateProcessW(..., CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT)` + `AssignProcessToJobObject` with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `STARTF_USESTDHANDLES`) ran:
    - `startup` (`--jobs 1`, cold): `PASS` in `17.9 s` (setup 0.3, start 15.0, steps 2.3, shutdown 0.3), 0 visible windows.
    - `walkthrough`, `create-repo`, `updates` (`--jobs 3`): `3/3 PASS` in `25.9 s` (walkthrough 8.4 s, create-repo 11.2 s, updates 25.9 s), 0 visible windows.
    - Full suite (`--jobs 3`): `19/19 PASS` in `94.0 s` (vs 101.8-102.0 s on the visible desktop in request 48), 0 visible windows.
  - No `--disable-gpu` or Chromium occlusion flags were needed.
- **Fake Cursor timeout & exit-code propagation through `win_desktop_probe.py` (2026-12-07, Windows 11):**
  - `runAll` against `test/fixtures/live-fake/cursor.js` with `names: ['pass', 'hang', 'crash']`, `jobs: 2`:
    - `pass`: `PASS` (0.2 s)
    - `crash`: `FAIL` (`no result (Cursor exited with code 3; see ...cursor.log)`)
    - `hang`: `FAIL` (`timed out after 1 s`) — `taskkill /pid <python_pid> /T /F` killed the helper and its Job Object terminated the child cleanly.
- **Monitor blind spot from sandboxed agent shells (2026-12-07, Windows 11):**
  - The agent's shell runs on a non-input desktop (`exebox-*` in Session 6), where `GetForegroundWindow()` returns `0`. Confirming zero focus steal on `WinSta0\Default` requires a hand check from a normal terminal on `WinSta0\Default`.
- **Packaging (`scripts/package.js`):**
  - `vsixEntries()` packages only `package.json`, `extension.js`, `README.md`, `LICENSE.txt`, `lib/`, and `resources/`; `scripts/` is never packaged.
- **CI (`checks.yml`):**
  - `windows-latest` has `python` on `PATH` and runs `node scripts/test.js` and `python scripts/live_check_test.py`.

## Design

### 1. `scripts/win_desktop_run.py`
Stdlib Python 3 script (Windows-only, no third-party packages):
- CLI: `python scripts/win_desktop_run.py <desktop_name> <exe> [args...]`
  - Fewer than 3 argv items: print `usage: win_desktop_run.py <desktop_name> <exe> [args...]` to stderr and exit `2`.
  - If `sys.platform != 'win32'`: print `win_desktop_run: Windows only` to stderr and exit `2`.
- Win32 steps (`ctypes.WinDLL("kernel32", use_last_error=True)` and `user32`):
  1. `hdesk = user32.CreateDesktopW(desktop_name, None, None, 0, GENERIC_ALL, None)` (`GENERIC_ALL = 0x10000000`).
  2. `hjob = kernel32.CreateJobObjectW(None, None)` and `SetInformationJobObject(hjob, JobObjectExtendedLimitInformation=9, ...)` with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000`.
  3. Fill `STARTUPINFOW`:
     - `cb = ctypes.sizeof(STARTUPINFOW)`
     - `lpDesktop = f"WinSta0\\{desktop_name}"`
     - `dwFlags = STARTF_USESTDHANDLES` (`0x00000100`)
     - `hStdInput`, `hStdOutput`, `hStdError` from `kernel32.GetStdHandle(-10 / -11 / -12)`
  4. `cmdline = ctypes.create_unicode_buffer(subprocess.list2cmdline([exe, *args]))`
  5. `CreateProcessW(exe, cmdline, None, None, True, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, None, None, byref(si), byref(pi))`
  6. `AssignProcessToJobObject(hjob, pi.hProcess)`
  7. `ResumeThread(pi.hThread)` (check `!= 0xFFFFFFFF`)
  8. `WaitForSingleObject(pi.hProcess, INFINITE)` (`0xFFFFFFFF`)
  9. `GetExitCodeProcess(pi.hProcess, byref(exit_code))`
  10. `finally`: close `pi.hThread`, `pi.hProcess`, `hjob` (kills any remaining child processes on that desktop), and `user32.CloseDesktop(hdesk)`.
- Error handling: if any Win32 call fails, clean up any already-opened handles, print `win_desktop_run: <step> failed: <OSError message>` to stderr, and exit `1`.

### 2. `scripts/live-test.js`
- `USAGE`: `'usage: node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>] [--visible]'` (and update top comment).
- `parseArgs(argv)`:
  - Add boolean `visible = false`.
  - When `arg === '--visible'`, set `visible = true` and `continue` (no value consumed).
  - Return `{ names, jobs, timeoutSec, visible }`.
- `findPython()`:
  - Checks in order:
    1. If `process.env.PYTHON` is set: probe `[process.env.PYTHON, []]`; if `spawnSync(cmd, ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0`, return `{ command: process.env.PYTHON, args: [] }`; otherwise throw `UsageError('PYTHON is set but failed to run: ...')`.
    2. Otherwise probe `['python', []]` then `['py', ['-3']]` with `['--version']` (`status === 0`).
    3. If none works: throw `UsageError('Python 3 not found (needed for the hidden Windows desktop; install Python 3 or pass --visible)')`.
- `launchCommand(cursor, { desktop = false, desktopName = '', python = null, platform = process.platform } = {})`:
  - When `desktop && platform === 'win32'`:
    - Return `{ command: python.command, args: [...python.args, DESKTOP_HELPER, desktopName, cursor.command, ...cursor.args], windowsHide: true }` where `DESKTOP_HELPER = path.join(__dirname, 'win_desktop_run.py')`.
  - Otherwise:
    - Return `{ command: cursor.command, args: cursor.args, windowsHide: false }`.
- `runLaunch(launch, { cursor, slot, worker, outRoot, gitconfig, timeoutSec: timeoutOpt, desktop = false, python = null, log })`:
  - Compute `const desktopName = `tp-live-${slot.name}-${worker.name}`;` (one hidden desktop per worker so parallel Cursor windows never fight each other for focus).
  - Compute `const launchCmd = launchCommand(cursor, { desktop, desktopName, python });`.
  - Call `spawn(launchCmd.command, [...launchCmd.args, ...args], { env, stdio: ['ignore', logFd, logFd], windowsHide: launchCmd.windowsHide, detached: process.platform !== 'win32' })`.
  - Keep the existing comment explaining why `windowsHide: false` is used when launching Cursor directly (`--visible`).
- `runAll({ names = [], jobs = DEFAULT_JOBS, timeoutSec = 0, desktop = false, python = null, cursor, liveDir = LIVE_DIR, tmp = os.tmpdir(), log = console.log } = {})`:
  - Passes `desktop` and `python` through to `runLaunch`.
  - Default `desktop = false` so existing programmatic callers (like `test/live-test.test.js`) stay unaffected unless they opt in.
- `main()`:
  - When `process.platform === 'win32' && !args.visible`: call `findPython()` inside the `UsageError` try/catch and pass `desktop: true, python` to `runAll`.
  - Otherwise pass `desktop: false` to `runAll`.
- Exports: `{ parseArgs, gitEnv, acquireSlot, graceMs, findPython, launchCommand, runAll, DEFAULT_JOBS }`.

## Impact
- `test/live-test.test.js`: `parseArgs` return object gains `visible: false`; update existing `assert.deepEqual(parseArgs(...), ...)` assertions. All other `runAll` tests default to `desktop: false` and keep working unchanged on both Windows and Linux.
- `scripts/package.js` and `test/package.test.js`: unaffected (`scripts/` is not packaged).
- Linux / macOS: `desktop` is never enabled in `main()` on non-Windows, and `--visible` is accepted as a harmless no-op.

## Not handled
- Linux / macOS focus hiding (live tests on Linux run over SSH; noted in `docs/development.md` that `--visible` is Windows-only).
- Fallback to visible mode when Python is missing on Windows (deliberately fails with a clear message pointing to `--visible` so focus-stealing windows don't pop up unexpectedly).
- Windows 11 virtual desktops (Win+Ctrl+D) — Win32 desktops (`CreateDesktopW`) are documented, standard, and don't require undocumented COM APIs.

## Tests
In `test/live-test.test.js`:
1. `parseArgs`:
   - `parseArgs(['a', '--jobs', '3', '--timeout', '30', 'b'])` -> `{ names: ['a', 'b'], jobs: 3, timeoutSec: 30, visible: false }`
   - `parseArgs([])` -> `{ names: [], jobs: DEFAULT_JOBS, timeoutSec: 0, visible: false }`
   - `parseArgs(['--visible', 'a'])` -> `{ names: ['a'], jobs: DEFAULT_JOBS, timeoutSec: 0, visible: true }`
   - `parseArgs(['a', '--visible', '--jobs', '1'])` -> `{ names: ['a'], jobs: 1, timeoutSec: 0, visible: true }`
2. `launchCommand`:
   - `desktop: false` (Windows or Linux) -> `{ command: cursor.command, args: cursor.args, windowsHide: false }`.
   - `desktop: true, platform: 'linux'` -> `{ command: cursor.command, args: cursor.args, windowsHide: false }`.
   - `desktop: true, platform: 'win32', desktopName: 'tp-live-s1-w1', python: { command: 'py', args: ['-3'] }` -> `{ command: 'py', args: ['-3', <path to scripts/win_desktop_run.py>, 'tp-live-s1-w1', cursor.command, ...cursor.args], windowsHide: true }`.
3. Windows-only end-to-end test (`{ skip: process.platform !== 'win32' }`):
   - `runAll({ ...options, names: ['pass', 'hang', 'crash'], jobs: 2, desktop: true, python: findPython() })`:
     - `pass` -> `ok: true`
     - `hang` -> `ok: false`, `failure === 'timed out after 1 s'`
     - `crash` -> `ok: false`, `failure` matches `/^no result \(Cursor exited with code 3/`

## Keep in step
- `docs/development.md`:
  - Update `scripts/live-test.js` usage line to include `[--visible]`.
  - Document that on Windows, `scripts/live-test.js` launches each worker on its own hidden Win32 desktop (`tp-live-<slot>-<worker>`) via `scripts/win_desktop_run.py` (stdlib Python, Job Object for clean process-tree teardown) so Cursor windows don't appear or steal focus; `--visible` runs on the user's desktop for diagnosing a scenario by eye (no-op on non-Windows).
  - Update the profile timings note with the hidden-desktop timings (filled in after Step 7 runs `--jobs 3` and `--jobs 1` if desired, or the measured 94.0 s `--jobs 3` result).
- `AGENTS.md`:
  - Mention `win_desktop_run.py` (stdlib Python, hidden Win32 desktop launcher for `live-test.js`, not packaged) in the `scripts/` bullet.
  - Update `node scripts/live-test.js [scenario ...] [--jobs <n>] [--timeout <seconds>] [--visible]` in `## Commands`.
  - Keep `AGENTS.md` under 24,000 bytes.
- `.claude/implement.md`:
  - Add a **Facts for plans** entry for the Win32 secondary desktop probe (Cursor 3.33.23, 2026-12-07: `CreateDesktopW` + `lpDesktop` + Job Object passes 19/19 in 94.0 s with `--jobs 3`, no GPU flags needed; note that agent shells on `exebox-*` see `GetForegroundWindow() === 0`).

## Commands
- `node --check extension.js`
- `node --check scripts/live-test.js`
- `node scripts/test.js`
- `python scripts/live_check_test.py`
- `biome lint --error-on-warnings extension.js lib scripts test`
- `node scripts/live-test.js startup` (isolated live check)

## Hand checks
Because the agent's shell runs on a non-input Win32 desktop (`exebox-*`), `GetForegroundWindow()` from the agent cannot observe `WinSta0\Default`. One short hand check from the user's own terminal confirms zero visible windows and zero focus stealing on `WinSta0\Default`, and that `--visible` still opens a visible window.

### Setup
- None (isolated temp profile under `%TEMP%\tp-live`; does not install anything or touch the user's Cursor).

### Test 1: Hidden desktop does not steal focus or show windows
1. Open a normal Windows terminal (PowerShell or cmd) in the repository root.
2. Run `node scripts/live-test.js startup updates`.
3. Immediately click into another window (e.g. an editor or browser) and type for a few seconds while the two scenarios run.
- 👁 No Cursor window appears on screen or in the taskbar, and every keystroke stays in the window you clicked.
- 📋 Terminal output ends with `2/2 scenarios passed`.

### Test 2: `--visible` fallback opens a visible window
1. In the same terminal, run `node scripts/live-test.js --visible startup`.
- 👁 A Cursor window opens visibly on your desktop and closes when the scenario finishes.
- 📋 Terminal output ends with `1/1 scenarios passed`.

### Cleanup
- None required (`scripts/live-test.js` leaves only its normal `%TEMP%\tp-live` cache).

## Changes after review
- `scripts/win_desktop_run.py`: if `AssignProcessToJobObject` fails after `CreateProcessW` succeeds, call `TerminateProcess(pi.hProcess, 1)` before raising so the suspended process is not leaked.

## Don't
- Do not commit.
- Do not edit `.requests/50-live-tests-without-focus.md` or `.requests/50-live-tests-without-focus.plan.md`.
- Do not edit files outside the listed files without reporting it.
- Never run `cursor --install-extension` or launch the user's own Cursor.
- Do not add npm dependencies, TypeScript, or third-party Python packages.
- Fix all Biome lint warnings (`biome lint --error-on-warnings extension.js lib scripts test`); keep `AGENTS.md` under 24,000 bytes.
