"""Regression check for the legacy Cluster Code Pages redirect."""
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ClusterCodePagesTest(unittest.TestCase):
    def test_pages_keeps_legacy_url_without_duplicate_ui(self):
        published = ROOT / "pages-dist" / "cluster-code"
        stale = published / "ui" / "old.mjs"
        stale.parent.mkdir(parents=True, exist_ok=True)
        stale.write_text("// stale output", encoding="utf-8")
        subprocess.run([sys.executable, "scripts/build.py", "--pages-only"],
                       cwd=ROOT, check=True)
        source = ROOT / "ui" / "cluster-code-redirect.html"
        self.assertEqual({p.relative_to(published).as_posix()
                          for p in published.rglob("*") if p.is_file()},
                         {"index.html"})
        self.assertEqual((published / "index.html").read_bytes(), source.read_bytes())
        html = source.read_text(encoding="utf-8")
        self.assertIn('content="0;url=https://xcxc84584-prog.github.io/ClusterCode/"', html)
        self.assertIn('href="https://xcxc84584-prog.github.io/ClusterCode/"', html)
        self.assertFalse((ROOT / "cluster-code" / "index.html").exists())
        self.assertFalse((ROOT / "cluster-code" / "ui").exists())
