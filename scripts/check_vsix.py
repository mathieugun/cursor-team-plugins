"""Checks a VSIX on its own: CRCs, XML files, manifest assets and content types. Standard library only.

Usage: python scripts/check_vsix.py [file.vsix]
Without a file, builds one from the working tree (node scripts/package.js) into a temporary folder and checks it.
Prints each problem on its own line and exits 1, or prints "VSIX ok" and exits 0.

Why Python: scripts/zip.js reads a ZIP without checking CRCs, so a writer that emitted zero CRCs passed
test/package.test.js. zipfile checks them the way another tool will.
"""

import os
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
import zlib
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VSX = "{http://schemas.microsoft.com/developer/vsx-schema/2011}"
TYPES = "{http://schemas.openxmlformats.org/package/2006/content-types}"
CONTENT_TYPES = "[Content_Types].xml"
MANIFEST = "extension.vsixmanifest"


def problems(path):
    """The problems of the VSIX at `path`: an empty list when it is good."""
    try:
        zf = zipfile.ZipFile(path)
    except zipfile.BadZipFile as err:
        return [f"not a ZIP file: {err}"]
    except OSError as err:
        return [f"cannot read {path}: {err}"]
    with zf:
        found = []
        names = zf.namelist()
        for name, count in Counter(names).items():
            if count > 1:
                found.append(f"duplicate entry: {name}")
        try:
            bad = zf.testzip()
            if bad is not None:
                found.append(f"bad CRC or data: {bad}")
        except (zipfile.BadZipFile, zlib.error, EOFError, OSError) as err:
            found.append(f"unreadable entry data: {err}")
        parsed = {}
        for name in (CONTENT_TYPES, MANIFEST):
            if name not in names:
                found.append(f"missing {name}")
                continue
            try:
                parsed[name] = ET.fromstring(zf.read(name))
            except ET.ParseError as err:
                found.append(f"{name} is not well-formed XML: {err}")
            except (zipfile.BadZipFile, zlib.error, EOFError, OSError):
                pass  # already reported as unreadable entry data
        # a well-formed file with another root (or namespace) would otherwise pass: nothing below would match in it
        for name, root in ((MANIFEST, f"{VSX}PackageManifest"), (CONTENT_TYPES, f"{TYPES}Types")):
            if name in parsed and parsed[name].tag != root:
                found.append(f"{name} has the root element {parsed[name].tag}, not {root}")
                del parsed[name]
        manifest = parsed.get(MANIFEST)
        if manifest is not None:
            named = [a.get("Path") for a in manifest.iter(f"{VSX}Asset")]
            named += [i.text for i in manifest.iter(f"{VSX}Icon")]
            for p in named:
                p = (p or "").strip()
                if not p:
                    found.append("the manifest has an Asset or Icon without a path")
                elif p not in names:
                    found.append(f"the manifest names {p}, which is not in the VSIX")
        types = parsed.get(CONTENT_TYPES)
        if types is not None:
            # OPC writes the extension with or without its dot; Override names one part
            known = {(d.get("Extension") or "").lower().lstrip(".") for d in types.iter(f"{TYPES}Default")}
            overridden = {(o.get("PartName") or "").lstrip("/") for o in types.iter(f"{TYPES}Override")}
            for name in names:
                if name == CONTENT_TYPES or name.endswith("/") or name in overridden:
                    continue
                ext = os.path.splitext(name.rsplit("/", 1)[-1])[1].lower().lstrip(".")
                if ext not in known:
                    found.append(f"no content type for {name}")
        return found


def build(dest_dir):
    """Builds the working tree's VSIX into `dest_dir` and returns its path."""
    out = Path(dest_dir) / "check.vsix"
    subprocess.run(["node", str(ROOT / "scripts" / "package.js"), str(out)], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
    return out


def main():
    if len(sys.argv) > 2:
        print(__doc__.split("\n\n")[1], file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(sys.argv[1]) if len(sys.argv) == 2 else build(tmp)
        found = problems(path)
        if found:
            print("\n".join(found))
            return 1
        with zipfile.ZipFile(path) as zf:
            count = len(zf.namelist())
        print(f"VSIX ok: {count} entries ({sys.argv[1] if len(sys.argv) == 2 else 'built from the working tree'})")
        return 0


if __name__ == "__main__":
    sys.exit(main())
