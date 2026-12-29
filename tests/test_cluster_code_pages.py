"""Regression check for the standalone Cluster Code Pages route."""
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ClusterCodePagesTest(unittest.TestCase):
    def test_pages_publishes_standalone_ui(self):
        subprocess.run([sys.executable, "scripts/build.py", "--pages-only"],
                       cwd=ROOT, check=True)
        source = ROOT / "cluster-code"
        published = ROOT / "pages-dist" / "cluster-code"
        expected = {"index.html"}
        expected.update(p.relative_to(source).as_posix()
                        for p in (source / "ui").iterdir()
                        if p.is_file() and p.suffix in {".css", ".mjs"})
        actual = {p.relative_to(published).as_posix()
                  for p in published.rglob("*") if p.is_file()}
        self.assertEqual(actual, expected)
        for name in expected:
            self.assertEqual((published / name).read_bytes(),
                             (source / name).read_bytes(), name)
