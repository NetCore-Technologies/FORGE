import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
CLI = REPOSITORY_ROOT / "bin" / "forge.js"


class PythonAdapterIntegrationTests(unittest.TestCase):
    def test_verify_runs_python_syntax_pytest_unittest_ruff_and_mypy(self):
        with tempfile.TemporaryDirectory(prefix="forge-python-e2e-") as temporary:
            root = Path(temporary)
            (root / "pyproject.toml").write_text(
                '[project]\nname = "forge-e2e-fixture"\nversion = "0.1.0"\n'
                '[tool.ruff]\nline-length = 100\ntarget-version = "py310"\n'
                '[tool.mypy]\npython_version = "3.10"\n',
                encoding="utf-8",
            )
            (root / "tests").mkdir()
            (root / "tests" / "__init__.py").write_text("", encoding="utf-8")
            (root / "tests" / "test_sample.py").write_text(
                "def test_policy():\n    assert 2 + 2 == 4\n",
                encoding="utf-8",
            )
            (root / "tests" / "test_unittest.py").write_text(
                "import unittest\n\n\nclass PolicyTests(unittest.TestCase):\n"
                "    def test_policy(self):\n        self.assertEqual(2 + 2, 4)\n",
                encoding="utf-8",
            )
            env = dict(os.environ)
            env["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] = "1"
            lint = subprocess.run(
                [sys.executable, "-m", "ruff", "check", "."],
                cwd=root,
                env=env,
                capture_output=True,
                text=True,
                check=False,
                timeout=30,
            )
            self.assertEqual(lint.returncode, 0, msg=lint.stdout + lint.stderr)
            result = subprocess.run(
                ["node", str(CLI), "verify", str(root), "--profile", "release", "--json"],
                cwd=root,
                env=env,
                capture_output=True,
                text=True,
                check=False,
                timeout=90,
            )
            self.assertEqual(result.returncode, 0, msg=result.stderr + result.stdout)
            report = json.loads(result.stdout)
            self.assertEqual(report["profile"], "release")
            self.assertEqual(report["status"], "passed")
            self.assertEqual(
                [step["name"] for step in report["checks"]],
                ["python:syntax", "python:tests", "python:unittest", "python:ruff", "python:mypy"],
            )


if __name__ == "__main__":
    unittest.main()
