"""Tests of live_check.py: the archive check (safe_extract), working_tree_archive and a stalled test run. Standard
library only: python scripts/live_check_test.py"""

import argparse
import contextlib
import io
import os
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import time
import unittest
import warnings
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import live_check  # noqa: E402


def make_archive(path, members):
    """members: (name, type, content or None, linkname) tuples, written in this order."""
    with tarfile.open(path, "w:gz") as tar:
        for name, kind, content, linkname in members:
            info = tarfile.TarInfo(name)
            info.type = kind
            info.mode = 0o755 if kind == tarfile.DIRTYPE else 0o644
            if linkname:
                info.linkname = linkname
            if content is not None:
                data = content.encode()
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            else:
                tar.addfile(info)


def regular(name, content="x"):
    return (name, tarfile.REGTYPE, content, None)


class SafeExtractTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name).resolve()
        self.dest = self.tmp / "dest"
        self.dest.mkdir()
        self.archive = self.tmp / "remote.tgz"

    def refuses(self, bad):
        # a valid file first: nothing of the archive may be on disk when a later member is refused
        make_archive(self.archive, [regular("first.txt", "first"), bad])
        with self.assertRaises(ValueError):
            live_check.safe_extract(self.archive, self.dest)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_sibling_folder_with_the_same_prefix(self):
        self.refuses(regular("../dest-other/x"))
        self.assertFalse((self.tmp / "dest-other").exists())

    def test_parent_part_that_comes_back_inside(self):
        # resolves inside dest, but tarfile would create ../new-sibling while making the parent folders
        self.refuses(regular("../new-sibling/../dest/x"))
        self.assertFalse((self.tmp / "new-sibling").exists())

    def test_parent_part_inside_dest(self):
        self.refuses(regular("a/../b"))

    def test_drive_member(self):
        self.refuses(regular("C:x"))

    @unittest.skipUnless(os.name == "nt", "Windows device names")
    def test_windows_device_names(self):
        for name in ("NUL", "a/com1.txt", "Con ", "COM¹", "lpt³.log"):
            with self.subTest(name=name):
                self.refuses(regular(name))

    @unittest.skipUnless(os.name == "nt", "NTFS alternate data streams")
    def test_alternate_data_stream(self):
        self.refuses(regular("logs.txt:review"))

    def test_member_that_overwrites_the_archive(self):
        # fetch_remote writes the archive inside the folder it extracts to
        archive = self.dest / "remote.tgz"
        make_archive(archive, [regular("first.txt", "first"), regular("remote.tgz", "garbage")])
        with self.assertRaises(ValueError):
            live_check.safe_extract(archive, self.dest)
        self.assertEqual([p.name for p in self.dest.iterdir()], ["remote.tgz"])

    def test_absolute_member(self):
        self.refuses(regular(self.tmp.anchor + "x"))

    def test_fifo(self):
        self.refuses(("pipe", tarfile.FIFOTYPE, None, None))

    def test_character_device(self):
        self.refuses(("dev", tarfile.CHRTYPE, None, None))

    def test_symlink(self):
        self.refuses(("link", tarfile.SYMTYPE, None, "x"))

    def test_valid_archive(self):
        make_archive(self.archive, [("a", tarfile.DIRTYPE, None, None), regular("a/b.txt", "hello")])
        live_check.safe_extract(self.archive, self.dest)
        self.assertEqual((self.dest / "a" / "b.txt").read_text(), "hello")

    def test_valid_archive_without_a_warning(self):
        make_archive(self.archive, [regular("b.txt", "hello")])
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            live_check.safe_extract(self.archive, self.dest)


class InstalledTest(unittest.TestCase):
    def test_missing_extensions_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp)
            self.assertEqual(live_check.installed(empty, "x.y"), (None, None, None))
            buf = io.StringIO()
            old = sys.stdout
            try:
                sys.stdout = buf
                live_check.print_installed(empty, empty, "x.y", "1.0.0")
            finally:
                sys.stdout = old
            self.assertIn("not installed", buf.getvalue())


class GitIsolatedCase(unittest.TestCase):
    """A temporary folder and git isolated from the user's configuration (as the project's suite does it)."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name).resolve()
        empty = self.tmp / "empty.gitconfig"
        empty.write_text("")
        # no inherited GIT_* variable (a hook's GIT_DIR or GIT_INDEX_FILE, a caller's GIT_CONFIG_COUNT)
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
        env.update(GIT_CONFIG_GLOBAL=str(empty), GIT_CONFIG_NOSYSTEM="1", XDG_CONFIG_HOME=str(self.tmp / "no-xdg"))
        patch = mock.patch.dict(os.environ, env, clear=True)
        patch.start()
        self.addCleanup(patch.stop)

    def git(self, repo, *args):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-c",
                               "commit.gpgsign=false", *args], cwd=repo, check=True, capture_output=True).stdout

    def make_repo(self, name="repo"):
        repo = self.tmp / name
        repo.mkdir()
        self.git(repo, "init", "-q")
        return repo


class WorkingTreeArchiveTest(GitIsolatedCase):
    def setUp(self):
        super().setUp()
        self.repo = self.make_repo()
        self.git(self.repo, "config", "core.autocrlf", "true")
        files = {".gitattributes": b"*.txt text\n*.bat text eol=crlf\n*.bin -text\n", "edit.txt": b"old\r\n",
                 "gone.txt": b"gone\r\n", "keep.txt": b"a\r\nb\r\n", "run.bat": b"echo\r\n", "data.bin": b"1\r\n2\n"}
        for name, data in files.items():
            (self.repo / name).write_bytes(data)
        self.git(self.repo, "add", "-A")
        self.git(self.repo, "commit", "-q", "-m", "first")
        (self.repo / "edit.txt").write_bytes(b"new\r\n")
        (self.repo / "gone.txt").unlink()
        (self.repo / "added.txt").write_bytes(b"added\r\n")

    def test_changes_line_endings_and_index(self):
        status = self.git(self.repo, "status", "--porcelain")
        self.assertEqual(status.decode().splitlines(), [" M edit.txt", " D gone.txt", "?? added.txt"])
        index = (self.repo / ".git" / "index").read_bytes()
        archive = live_check.working_tree_archive(self.repo)
        self.assertEqual((self.repo / ".git" / "index").read_bytes(), index)
        self.assertEqual(self.git(self.repo, "status", "--porcelain"), status)
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
            sent = {m.name: tar.extractfile(m).read() for m in tar.getmembers() if m.isfile()}
        self.assertEqual(sent, {".gitattributes": b"*.txt text\n*.bat text eol=crlf\n*.bin -text\n",
                                "added.txt": b"added\n", "edit.txt": b"new\n", "keep.txt": b"a\nb\n",
                                "run.bat": b"echo\r\n", "data.bin": b"1\r\n2\n"})

    def test_export_ignore_refused(self):
        with (self.repo / ".gitattributes").open("ab") as f:
            f.write(b"edit.txt export-ignore\n")
        with self.assertRaises(SystemExit) as raised:
            live_check.working_tree_archive(self.repo)
        self.assertIn("export-ignore?): edit.txt", str(raised.exception))


# The stand-in for node and for ssh: `fake.py <log> <mode>`, any other argument ignored (ssh's options and the remote
# script follow the mode). `pass` prints a passing run; `stall` prints the start of a run, starts a child that appends
# to <log> every 0.1 s and then sleeps: while the child lives the log grows. The child gives up after 60 s, so a broken
# stop() can't leave it running for good.
FAKE = textwrap.dedent(r'''
    import subprocess, sys, time
    sys.stdout.reconfigure(encoding="utf-8")
    log, mode = sys.argv[1], sys.argv[2]
    print("node v0-fake")
    print("ℹ tests 3")
    print("ℹ pass 2", flush=True)
    if mode == "pass":
        print("ℹ fail 0", flush=True)
        sys.exit(0)
    loop = ("import sys, time\nend = time.monotonic() + 60\nwhile time.monotonic() < end:\n"
            "    with open(sys.argv[1], 'a') as f:\n        f.write('x\\n')\n    time.sleep(0.1)\n")
    subprocess.Popen([sys.executable, "-c", loop, log], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(600)
''')


class StalledRunTest(GitIsolatedCase):
    def setUp(self):
        super().setUp()
        self.repo = self.make_repo()
        (self.repo / "file.txt").write_text("x\n")
        self.git(self.repo, "add", "-A")
        self.git(self.repo, "commit", "-q", "-m", "first")
        self.fake = self.tmp / "fake.py"
        self.fake.write_text(FAKE, encoding="utf-8")
        self.logs = {"local": self.tmp / "local.log", "host": self.tmp / "host.log"}

    def run_test_command(self, local_mode, host_mode):
        args = argparse.Namespace(repo=str(self.repo), host="fakehost", timeout=5)
        out = io.StringIO()
        start = time.monotonic()
        with mock.patch.object(live_check, "HOST_GRACE", 1), contextlib.redirect_stdout(out):
            with self.assertRaises(SystemExit) as raised:
                live_check.cmd_test(args, local_command=[sys.executable, str(self.fake), str(self.logs["local"]), local_mode],
                                    ssh_command=[sys.executable, str(self.fake), str(self.logs["host"]), host_mode])
        self.assertEqual(raised.exception.code, 1)
        return out.getvalue(), time.monotonic() - start

    def assert_stopped_growing(self, name):
        """The stalled run's child is gone: its log stops growing (a pid is never probed with os.kill: on Windows any
        signal but the CTRL events terminates the process)."""
        time.sleep(1)
        self.assertTrue(self.logs[name].exists(), f"the {name} child never ran")
        size = self.logs[name].stat().st_size
        self.assertGreater(size, 0, f"the {name} child never ran")
        time.sleep(1)
        self.assertEqual(self.logs[name].stat().st_size, size, f"the {name} child still runs")

    def test_both_stall(self):
        output, elapsed = self.run_test_command("stall", "stall")
        self.assertLess(elapsed, 5 + 1 + 20)
        self.assertIn("== this machine: FAILED (stopped after 5 s)", output)
        self.assertIn("== fakehost (Linux): FAILED (stopped after 6 s)", output)
        self.assertEqual(output.count("ℹ tests 3"), 2, output)
        self.assert_stopped_growing("local")
        self.assert_stopped_growing("host")

    def test_local_stalls_host_passes(self):
        output, _ = self.run_test_command("stall", "pass")
        self.assertIn("== this machine: FAILED (stopped after 5 s)", output)
        self.assertIn("== fakehost (Linux): passed", output)
        self.assert_stopped_growing("local")


if __name__ == "__main__":
    unittest.main()
