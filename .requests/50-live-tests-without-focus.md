# 50. Run the live tests without taking the focus on Windows

## Problem

`scripts/live-test.js` starts one isolated Cursor per scenario, three at a time by default since
48-live-test-isolation-and-performance.md. On Windows each test window becomes the foreground window when it
opens: during the 100 s full suite, keys typed in another application go to a test window, and the user can't
work while the suite runs. The goal is a live suite that runs without taking the focus (ideally without any
visible window), with the same scenarios and results.

## What was tested (2026-12-07, Cursor 3.33.23, Windows 11)

Probe: a Python `ctypes` monitor sampled `GetForegroundWindow` and the visible top-level windows of the test
`Cursor.exe` processes (`EnumWindows`, `IsWindowVisible`; the pids of the user's own Cursor excluded) every 0.2 s
during one `startup` launch. The launch was started from the agent's shell, while the foreground application was
the Claude desktop app.

| Start | Window visible | Foreground | Scenario |
| --- | --- | --- | --- |
| As today (`spawn` with `windowsHide: false`) | yes | test window | passes |
| `windowsHide: true` (SW_HIDE in `STARTUPINFO`) | no | the hidden test window | passes |
| SW_SHOWMINNOACTIVE through a Python shim (`subprocess.STARTUPINFO`, `wShowWindow = 7`) | yes, not minimized | test window | passes |

- Hiding works for the look only: the hidden window still becomes the foreground window, so typed keys go to an
  invisible window. That is worse than a visible one, so the launcher keeps `windowsHide: false` (comment beside it).
- Cursor ignores the show mode its process is started with and activates its own window: a launch option alone
  can't keep the focus away.
- The monitor and shim were scratch scripts, not kept; the result is a fact in `.claude/implement.md`.

## Ideas not tested yet

1. **A separate desktop.** Create a Win32 desktop (`CreateDesktop`) in the user's session and start Cursor on it
   (`STARTUPINFO.lpDesktop = "WinSta0\\<name>"`, `CreateProcessW`). Windows on a desktop that isn't the input
   desktop are never shown and can't take the foreground of the user's desktop. To find out:
   - whether Cursor (Electron, GPU process) starts and renders there, and how long the scenarios take;
   - whether the scenarios that open editor tabs (`updates`, `walkthrough`, `create-repo`) or depend on window
     focus behave the same (Electron may slow timers of a window that is never shown);
   - how the launcher would do it: Node has no `lpDesktop`, so a small helper (Python `ctypes` or a launcher
     binary) that starts Cursor on the desktop, passes the environment and stdio, returns the exit code and lets
     the launcher kill the process tree; close the desktop at the end.
   - Not the Windows 11 virtual desktops (Win+Ctrl+D): a new window opens on the current one, and moving windows
     between them needs undocumented COM interfaces.
2. **A start not descended from the foreground application.** Windows lets a process take the foreground when the
   foreground process started it (here: Claude -> shell -> node -> Cursor). Started through a parent that isn't
   (Task Scheduler in the interactive session, `Win32_Process.Create` through WMI), the window may only flash in
   the taskbar. Cost: environment, stdio, exit code and process-tree kill through that parent.
3. **`LockSetForegroundWindow(LSFW_LOCK)`** from the launcher: the documentation reserves it to the foreground
   process, so it probably fails from a console child; cheap to try.
4. **Another session or user** (a second local account, Windows Sandbox, a VM): full isolation, but heavy to set up
   and far from what users run; only if 1 and 2 fail.

## Acceptance

- The full suite passes with the chosen method, with the timing in the same form as request 48's runs (same
  machine, `--jobs 3` and `--jobs 1`), and the monitor shows no foreground change during the run.
- The current visible start stays available (an option or a fallback) for diagnosing a scenario by eye.
- Linux: note what the same problem looks like there (an X or Wayland session; `xvfb-run` for a headless run) and
  whether 49-cursor-smoke-and-integration-coverage.md's CI job needs it.
