#!/usr/bin/env python3
"""Generic upstream LaunchServices error handling; no OS app launch/data/key."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

# run_helper does not use APSW. A stub keeps these unit tests independent of
# the optional native encryption dependency, without replacing any OS calls.
had_apsw = "apsw" in sys.modules
sys.modules.setdefault("apsw", types.SimpleNamespace())
spec = importlib.util.spec_from_file_location("upstream_reader_launch", Path(__file__).resolve().parent.parent / "src/linedb.py")
reader = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(reader)
finally:
    if not had_apsw:
        del sys.modules["apsw"]


class LaunchFailureTests(unittest.TestCase):
    def invoke(self, effect=None, returncode=0, times=(0, 1)):
        with tempfile.TemporaryDirectory(prefix="reader-launch-unit-") as folder:
            app = Path(folder) / "Synthetic Reader.app"
            app.mkdir()
            with patch.object(reader, "HELPER_APP", str(app)), \
                    patch.object(reader.subprocess, "run", side_effect=effect,
                                 return_value=subprocess.CompletedProcess([], returncode)) as run, \
                    patch.object(reader.time, "monotonic", side_effect=times), \
                    patch.object(reader.time, "sleep") as sleep:
                with self.assertRaises(SystemExit) as failure:
                    reader.run_helper(["snapshot"], folder, timeout=0.1)
                run.assert_called_once()
                sleep.assert_not_called()
                body = json.loads(str(failure.exception))
                self.assertNotIn("private-path", str(failure.exception))
                return body

    def test_nonzero_open_status_fails_immediately_without_result_polling(self):
        self.assertEqual(self.invoke(returncode=1)["code"], "HELPER_LAUNCH_FAILED")

    def test_os_error_is_sanitized(self):
        self.assertEqual(self.invoke(effect=OSError("private-path fake-secret"))["code"], "HELPER_LAUNCH_FAILED")

    def test_subprocess_timeout_is_sanitized(self):
        self.assertEqual(self.invoke(effect=subprocess.TimeoutExpired("private-path fake-secret", 1))["code"], "HELPER_TIMEOUT")

    def test_result_poll_uses_original_launch_deadline(self):
        self.assertEqual(self.invoke(returncode=0)["code"], "HELPER_TIMEOUT")


if __name__ == "__main__":
    unittest.main()
