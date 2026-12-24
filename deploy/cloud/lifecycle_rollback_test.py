"""Verify defensive upgrade/rollback hooks in deploy/cloud/lifecycle.sh."""
from pathlib import Path
import shutil
import subprocess
import unittest

SCRIPT = Path(__file__).with_name("lifecycle.sh")


class CloudLifecycleRollbackTest(unittest.TestCase):
    def test_contains_atomic_upgrade_and_rollback_hooks(self) -> None:
        text = SCRIPT.read_text(encoding="utf-8")
        for token in (
            "backup_profile_tar()",
            "tar -tzf",
            "cage-guest:previous",
            "rollback-point",
            "restore_rollback_point",
            "upgrade)",
            "rollback)",
        ):
            self.assertIn(token, text, f"missing defensive hook: {token}")

    def test_bash_syntax_when_available(self) -> None:
        bash = shutil.which("bash")
        if not bash:
            self.skipTest("bash unavailable")
        probe = subprocess.run([bash, "--version"], capture_output=True)
        if probe.returncode != 0:
            self.skipTest("bash stub unavailable (e.g., WSL not installed)")
        res = subprocess.run([bash, "-n", str(SCRIPT)], capture_output=True)
        self.assertEqual(res.returncode, 0, res.stderr.decode("utf-8", errors="replace"))


if __name__ == "__main__":
    unittest.main()
