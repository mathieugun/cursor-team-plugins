"""Tests of check_vsix.py. Standard library only: python scripts/check_vsix_test.py"""

import struct
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_vsix  # noqa: E402


def zero_crcs(data):
    """The ZIP writer fault: every CRC field of the central directory and of the local headers set to 0."""
    data = bytearray(data)
    eocd = data.rfind(b"PK\x05\x06")
    count, _size, off = struct.unpack_from("<HII", data, eocd + 10)
    p = off
    for _ in range(count):
        struct.pack_into("<I", data, p + 16, 0)
        local = struct.unpack_from("<I", data, p + 42)[0]
        struct.pack_into("<I", data, local + 14, 0)
        n, m, k = struct.unpack_from("<HHH", data, p + 28)
        p += 46 + n + m + k
    return bytes(data)


class CheckVsixTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls._tmp.cleanup)
        cls.good = check_vsix.build(cls._tmp.name)

    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._dir.cleanup)
        self.dir = Path(self._dir.name)

    def copy(self, drop=(), replace=None, add=None):
        """A copy of the good VSIX, rewritten with zipfile: entries in `drop` left out, `replace` ({name: bytes})
        swapped, `add` ({name: bytes}) appended."""
        out = self.dir / "copy.vsix"
        with zipfile.ZipFile(self.good) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
            for info in src.infolist():
                if info.filename in drop:
                    continue
                data = (replace or {}).get(info.filename, src.read(info.filename))
                dst.writestr(info.filename, data)
            for name, data in (add or {}).items():
                dst.writestr(name, data)
        return out

    def test_the_working_trees_vsix_is_valid(self):
        self.assertEqual(check_vsix.problems(self.good), [])

    def test_zeroed_crcs_are_found(self):
        broken = self.dir / "zero-crc.vsix"
        broken.write_bytes(zero_crcs(self.good.read_bytes()))
        self.assertIn("bad CRC or data: [Content_Types].xml", check_vsix.problems(broken))

    def test_a_malformed_manifest_is_found(self):
        with zipfile.ZipFile(self.good) as zf:
            text = zf.read("extension.vsixmanifest").decode("utf-8")
        self.assertIn("</PackageManifest>", text)
        broken = self.copy(replace={"extension.vsixmanifest": text.replace("</PackageManifest>", "").encode("utf-8")})
        found = check_vsix.problems(broken)
        self.assertEqual(len(found), 1, found)
        self.assertTrue(found[0].startswith("extension.vsixmanifest is not well-formed XML"), found)

    def test_a_missing_asset_is_found(self):
        broken = self.copy(drop={"extension/LICENSE.txt"})
        self.assertIn("the manifest names extension/LICENSE.txt, which is not in the VSIX", check_vsix.problems(broken))

    def test_an_unknown_extension_is_found(self):
        broken = self.copy(add={"extension/notes.yaml": b"a: 1\n"})
        self.assertEqual(check_vsix.problems(broken), ["no content type for extension/notes.yaml"])

    def test_a_manifest_in_another_namespace_is_found(self):
        with zipfile.ZipFile(self.good) as zf:
            text = zf.read("extension.vsixmanifest").decode("utf-8")
        other = text.replace("http://schemas.microsoft.com/developer/vsx-schema/2011", "urn:other")
        self.assertNotEqual(other, text)
        found = check_vsix.problems(self.copy(replace={"extension.vsixmanifest": other.encode("utf-8")}))
        self.assertEqual(len(found), 1, found)
        self.assertTrue(found[0].startswith("extension.vsixmanifest has the root element {urn:other}PackageManifest"), found)

    def test_a_missing_file_is_reported(self):
        found = check_vsix.problems(self.dir / "missing.vsix")
        self.assertEqual(len(found), 1, found)
        self.assertTrue(found[0].startswith("cannot read "), found)

    def test_content_types_written_the_opc_way_are_valid(self):
        # extensions without their dot, a folder entry and a part named by an Override, as other packagers write them
        with zipfile.ZipFile(self.good) as zf:
            types = zf.read("[Content_Types].xml").decode("utf-8")
        types = types.replace('Extension=".', 'Extension="').replace(
            "</Types>", '<Override PartName="/extension/NOTICE" ContentType="text/plain"/></Types>'
        )
        ok = self.copy(replace={"[Content_Types].xml": types.encode("utf-8")}, add={"extension/docs/": b"", "extension/NOTICE": b"n\n"})
        self.assertEqual(check_vsix.problems(ok), [])

    def test_a_file_that_is_no_zip_is_found(self):
        broken = self.dir / "not-a-zip.vsix"
        broken.write_bytes(b"not a zip")
        found = check_vsix.problems(broken)
        self.assertEqual(len(found), 1, found)
        self.assertTrue(found[0].startswith("not a ZIP file"), found)


if __name__ == "__main__":
    unittest.main()
