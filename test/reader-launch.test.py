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
    def invoke(self, effect=None, returncode=0, times=(0, 1), stderr=b"", result=None):
        with tempfile.TemporaryDirectory(prefix="reader-launch-unit-") as folder:
            app = Path(folder) / "Synthetic Reader.app"
            app.mkdir()
            if result is not None:
                Path(folder, "result.json").write_text(result)
            with patch.object(reader, "HELPER_APP", str(app)), \
                    patch.object(reader.subprocess, "run", side_effect=effect,
                                 return_value=subprocess.CompletedProcess([], returncode, stderr=stderr)) as run, \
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
        body = self.invoke(returncode=1, stderr=b"private-path Error Domain=NSOSStatusErrorDomain Code=-10827 fake-secret")
        self.assertEqual(body["code"], "HELPER_LAUNCH_FAILED")
        self.assertEqual(body["diagnostic"], {"stage": "open", "exitCode": 1,
                                              "domain": "NSOSStatusErrorDomain", "domainCode": -10827})
        self.assertNotIn("fake-secret", str(body))

    def test_existing_specific_failure_wins_over_nonzero_open(self):
        for code in ("SOURCE_ACCESS_DENIED", "SNAPSHOT_BUSY"):
            body = self.invoke(returncode=1, result=json.dumps({"ok": False, "error": code}))
            self.assertEqual(body["code"], code)
            self.assertEqual(body["diagnostic"], {"stage": "helper", "exitCode": 1})

    def test_untrusted_or_success_result_cannot_mask_failed_launch(self):
        for result in ('{"ok":true}', '{"ok":false,"error":"private-path"}', 'incomplete'):
            body = self.invoke(returncode=2, result=result, stderr=b"Error Domain=private-path Code=-1")
            self.assertEqual(body["code"], "HELPER_LAUNCH_FAILED")
            self.assertEqual(body["diagnostic"], {"stage": "open", "exitCode": 2})

    def test_os_error_is_sanitized(self):
        body = self.invoke(effect=OSError(13, "private-path fake-secret"))
        self.assertEqual(body["code"], "HELPER_LAUNCH_FAILED")
        self.assertEqual(body["diagnostic"], {"stage": "spawn", "errno": 13})

    def test_subprocess_timeout_is_sanitized(self):
        body = self.invoke(effect=subprocess.TimeoutExpired("private-path fake-secret", 1))
        self.assertEqual(body["code"], "HELPER_TIMEOUT")
        self.assertEqual(body["diagnostic"], {"stage": "open"})

    def test_result_poll_uses_original_launch_deadline(self):
        body = self.invoke(returncode=0)
        self.assertEqual(body["code"], "HELPER_TIMEOUT")
        self.assertEqual(body["diagnostic"], {"stage": "result", "exitCode": 0})


if __name__ == "__main__":
    unittest.main()
