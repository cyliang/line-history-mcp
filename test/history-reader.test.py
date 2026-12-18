#!/usr/bin/env python3
"""Synthetic reader/schema/WAL tests. Never opens LINE folders or keychain."""
import importlib.util
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("history_reader", ROOT / "src/history/desktop_reader.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)

# The adapter's extraction reuses the actual upstream naming/list functions.
# sqlite3 provides equivalent execute cursors for synthetic, unencrypted data.
try:
    import apsw
    APSW_AVAILABLE = True
except ImportError:
    APSW_AVAILABLE = False
    sys.modules.setdefault("apsw", types.SimpleNamespace(SQLError=sqlite3.OperationalError))
upstream = reader.load_upstream()


def database():
    con = sqlite3.connect(":memory:")
    con.executescript("""
      CREATE TABLE _square(_mid TEXT,_name TEXT);
      CREATE TABLE _profile(_mid TEXT);
      CREATE TABLE _chat(_id TEXT,_lastUpdatedTime INTEGER,_lastMessage TEXT);
      CREATE TABLE _groupChat(_chatMid TEXT,_chatName TEXT);
      CREATE TABLE _contact(_mid TEXT,_displayNameOverridden TEXT,_displayName TEXT,_targetProfileDetail TEXT);
      CREATE TABLE _message(_id TEXT,_chatId TEXT,_from TEXT,_createdTime INTEGER,_text TEXT,_contentType INTEGER);
      INSERT INTO _profile VALUES('uSyntheticAccount');
      INSERT INTO _chat VALUES('cOne',1700000000000,'hello');
      INSERT INTO _chat VALUES('cTwo',1700000000000,'private');
      INSERT INTO _groupChat VALUES('cOne','Same name');
      INSERT INTO _groupChat VALUES('cTwo','Same name');
      INSERT INTO _contact VALUES('uAlice',NULL,'Alice',NULL);
      INSERT INTO _message VALUES('m1','cOne','uAlice',1700000000000,'line one\nline two',0);
      INSERT INTO _message VALUES('m2','cOne','uAlice',1700000000000,NULL,14);
      INSERT INTO _message VALUES('m3','cTwo','uAlice',1600000000000,'private',0);
    """)
    return con


class ExtractionTests(unittest.TestCase):
    def test_helper_diagnostics_are_filtered_before_leaving_python(self):
        safe = {"stage": "open", "exitCode": 1, "domain": "NSOSStatusErrorDomain", "domainCode": -10827}
        def failed(_args, _folder):
            raise SystemExit(json.dumps({"code": "HELPER_LAUNCH_FAILED", "error": "private path",
                                         "diagnostic": {**safe, "stderr": "private path", "errno": "private"}}))
        with self.assertRaises(reader.ReaderError) as caught:
            reader.run_reader_helper(types.SimpleNamespace(run_helper=failed), "verified-snapshot", "unused")
        self.assertEqual(caught.exception.diagnostic, safe)
        self.assertIsNone(reader.helper_diagnostic({"stage": "private"}))
        self.assertEqual(reader.helper_diagnostic({"stage": "spawn", "errno": 13, "domain": "private", "domainCode": 1}),
                         {"stage": "spawn", "errno": 13})

    def test_launch_error_categories_survive_product_adapter(self):
        for code in ("HELPER_LAUNCH_FAILED", "HELPER_TIMEOUT"):
            def unavailable(_args, _folder):
                raise SystemExit(json.dumps({"error": "sanitized launch failure", "code": code}))
            fake = types.SimpleNamespace(run_helper=unavailable)
            with patch.dict(os.environ, {"LINE_DB_KEY": "00112233445566778899aabbccddeeff"}, clear=True):
                with self.assertRaisesRegex(reader.ReaderError, code):
                    reader.read_verified(fake, ["cSynthetic"])

    def test_source_discovery_categories_survive_product_adapter_exactly(self):
        categories = ("SOURCE_DIRECTORY_MISSING", "SOURCE_ACCESS_DENIED", "SOURCE_DATABASE_MISSING", "SOURCE_AMBIGUOUS", "SNAPSHOT_BUSY")
        for category in categories:
            for envelope in ({"error": category}, {"error": "LINE Reader: " + category},
                             {"error": "sanitized source failure", "code": category}):
                def unavailable(_args, _folder):
                    raise SystemExit(json.dumps(envelope))
                fake = types.SimpleNamespace(run_helper=unavailable)
                with patch.dict(os.environ, {"LINE_DB_KEY": "00112233445566778899aabbccddeeff"}, clear=True):
                    with self.assertRaisesRegex(reader.ReaderError, "^" + category + "$"):
                        reader.read_verified(fake, ["cSynthetic"])
        # Diagnostic prose containing a category is not a trusted code.
        def prose(_args, _folder):
            raise SystemExit(json.dumps({"error": "private path with SOURCE_ACCESS_DENIED in its name"}))
        with patch.dict(os.environ, {"LINE_DB_KEY": "00112233445566778899aabbccddeeff"}, clear=True):
            with self.assertRaisesRegex(reader.ReaderError, "^SOURCE_UNAVAILABLE$"):
                reader.read_verified(types.SimpleNamespace(run_helper=prose), ["cSynthetic"])

    def test_selected_ids_and_provenance(self):
        with closing(database()) as con:
            discovery = reader.extract(con, upstream)
            self.assertEqual(len(discovery["conversations"]), 2)
            self.assertEqual(discovery["accountId"], "uSyntheticAccount")
            result = reader.extract(con, upstream, ["cOne"])
            self.assertEqual(len(result["conversations"]), 1)
            messages = result["conversations"][0]["messages"]
            self.assertEqual([m["nativeId"] for m in messages], ["m1", "m2"])
            self.assertEqual(messages[0]["senderId"], "uAlice")
            self.assertEqual(messages[0]["text"], "line one\nline two")
            self.assertEqual(json.loads(messages[0]["raw"])["_text"], messages[0]["text"])
            self.assertEqual(messages[0]["timePrecision"], "millisecond")
            self.assertEqual(messages[0]["timeZone"], "UTC")
            self.assertEqual(messages[1]["contentType"], "line:14")
            self.assertEqual(messages[1]["text"], None)
            self.assertIn("NOT_ARCHIVED", messages[1]["issues"][0])
            self.assertNotIn("private", json.dumps(result))
            self.assertEqual(reader.extract(con, upstream, ["cOne"])["checkpoint"], result["checkpoint"])
            con.execute("UPDATE _message SET _text='revised' WHERE _id='m1'")
            self.assertNotEqual(reader.extract(con, upstream, ["cOne"])["checkpoint"], result["checkpoint"])

    def test_missing_schema_profile_and_chat_stop(self):
        with closing(database()) as con:
            con.execute("DELETE FROM _profile")
            with self.assertRaisesRegex(reader.ReaderError, "ACCOUNT_UNAVAILABLE"):
                reader.extract(con, upstream, ["cOne"])
        with closing(database()) as con:
            con.execute("ALTER TABLE _message RENAME COLUMN _createdTime TO changed")
            with self.assertRaisesRegex(reader.ReaderError, "SCHEMA_UNSUPPORTED"):
                reader.extract(con, upstream, ["cOne"])
        with closing(database()) as con:
            with self.assertRaisesRegex(reader.ReaderError, "CHAT_UNAVAILABLE"):
                reader.extract(con, upstream, ["cMissing"])
            with self.assertRaisesRegex(reader.ReaderError, "INVALID_SELECTION"):
                reader.extract(con, upstream, ["cOne", "cOne"])

    def test_invalid_time_retained_without_fabrication(self):
        with closing(database()) as con:
            con.execute("UPDATE _message SET _createdTime=NULL WHERE _id='m1'")
            message = reader.extract(con, upstream, ["cOne"])["conversations"][0]["messages"][0]
            self.assertIsNone(message["timestamp"])
            self.assertEqual(message["timePrecision"], "unknown")
            self.assertIn("MISSING_OR_INVALID_TIMESTAMP", message["issues"])


class MetadataInspectionTests(unittest.TestCase):
    def test_counts_exclude_private_names_and_never_request_keys_or_snapshots(self):
        folders = []
        def inspect(args, folder):
            self.assertEqual(args, ["inspect-db"])
            self.assertFalse((Path(folder) / "key.fifo").exists())
            self.assertFalse((Path(folder) / "m.edb").exists())
            folders.append(Path(folder))
            return {"scope": "line-desktop-db-directory", "truncated": False, "entries": [
                {"name": "qwbsynthetic.edb", "type": "file", "bytes": 20},
                {"name": "qwb_backup_PRIVATE_ACCOUNT.edb", "type": "file", "bytes": 30},
                {"name": "PRIVATE_ACCOUNT.edb-wal", "type": "file", "bytes": 40},
                {"name": "PRIVATE_ACCOUNT.db", "type": "file", "bytes": 50},
                {"name": "PRIVATE_SUBDIRECTORY", "type": "directory"},
                {"name": "qwbsymlink.edb", "type": "symlink"},
                {"name": "PRIVATE_FIFO", "type": "other"},
            ]}
        with patch.object(upstream, "run_helper", inspect), patch.dict(os.environ, {"LINE_DB_KEY": "PRIVATE_KEY_NOT_USED"}):
            result = reader.inspect_source(upstream)
        self.assertEqual(result["entriesReturned"], 7)
        self.assertEqual(result["fileCount"], 4)
        self.assertEqual(result["directoryCount"], 1)
        self.assertEqual(result["symlinkCount"], 1)
        self.assertEqual(result["otherEntryCount"], 1)
        self.assertEqual(result["extensionCounts"]["edb"], 2)
        self.assertEqual(result["extensionCounts"]["wal"], 1)
        self.assertEqual(result["extensionCounts"]["db"], 1)
        self.assertEqual(result["strictMainCandidateCount"], 1)
        self.assertEqual(result["legacyQwbCandidateCount"], 2)
        self.assertFalse(result["fileContentsRead"])
        self.assertFalse(result["keyRequested"])
        self.assertNotIn("PRIVATE_", json.dumps(result))
        self.assertTrue(all(not folder.exists() for folder in folders))

    def test_invalid_metadata_fails_closed_and_truncation_remains_explicit(self):
        valid = {"scope": "line-desktop-db-directory", "truncated": True, "entries": []}
        with patch.object(upstream, "run_helper", return_value=valid):
            self.assertTrue(reader.inspect_source(upstream)["listingTruncated"])
        invalid = [dict(valid, scope="wrong"), dict(valid, entries=[{"name": "../private", "type": "file"}]),
                   dict(valid, entries=[{"name": "test", "type": []}]), dict(valid, entries=[{"name": "test", "type": "file"}] * 257)]
        for result in invalid:
            with patch.object(upstream, "run_helper", return_value=result):
                with self.assertRaisesRegex(reader.ReaderError, "INVALID_SOURCE_INSPECTION"):
                    reader.inspect_source(upstream)

    def test_main_candidate_format_does_not_require_an_account_filename_prefix(self):
        result = {"scope": "line-desktop-db-directory", "mainDbSelection": reader.MAIN_DB_SELECTION, "truncated": False, "entries": [
            {"name": "newprimarySYNTHETIC.EDB", "type": "file"},
            {"name": "newprimary_backup_SYNTHETIC.edb", "type": "file"},
            {"name": ".hiddenSYNTHETIC.edb", "type": "file"},
            {"name": "otherSYNTHETIC.edb", "type": "symlink"},
        ]}
        with patch.object(upstream, "run_helper", return_value=result):
            summary = reader.inspect_source(upstream)
        self.assertEqual(summary["strictMainCandidateCount"], 1)
        self.assertEqual(summary["legacyQwbCandidateCount"], 0)
        self.assertEqual(summary["extensionMainCandidateCount"], 1)
        self.assertEqual(summary["sourceSelectionPolicy"], reader.MAIN_DB_SELECTION)
        self.assertNotIn("SYNTHETIC", json.dumps(summary))
        del result["mainDbSelection"]
        with patch.object(upstream, "run_helper", return_value=result):
            old_summary = reader.inspect_source(upstream)
        self.assertEqual(old_summary["strictMainCandidateCount"], 0)
        self.assertEqual(old_summary["extensionMainCandidateCount"], 1)
        self.assertEqual(old_summary["sourceSelectionPolicy"], "qwb-prefix-v1")

    def test_history_rejects_snapshot_from_an_older_selection_policy(self):
        with patch.object(upstream, "run_helper", return_value={"snapshotConsistency": "quiet-window-v1"}), \
                patch.dict(os.environ, {"LINE_DB_KEY": "SYNTHETIC_UNUSED_KEY"}):
            with self.assertRaisesRegex(reader.ReaderError, "HELPER_UPGRADE_REQUIRED"):
                reader.read_verified(upstream, [])

    def test_old_helper_reports_upgrade_and_cleans_private_metadata_folder(self):
        folders = []
        def old_helper(args, folder):
            folders.append(Path(folder))
            raise SystemExit(json.dumps({"error": "LINE Reader: unknown command or arguments: inspect-db"}))
        with patch.object(upstream, "run_helper", old_helper):
            with self.assertRaisesRegex(reader.ReaderError, "HELPER_UPGRADE_REQUIRED"):
                reader.inspect_source(upstream)
        self.assertTrue(all(not folder.exists() for folder in folders))


@unittest.skipUnless(sys.platform == "darwin", "native helper is macOS-only")
class NativeSnapshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="line-history-native-test-")
        cls.folder = Path(cls.temp.name)
        cls.app = cls.folder / "LINE Reader Test.app"
        subprocess.run(["bash", str(ROOT / "scripts/build-helper.sh"), str(cls.app)],
                       env={**os.environ, "LINE_READER_TEST": "1"}, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.binary = cls.app / "Contents/MacOS/line-reader"
        cls.home = cls.folder / "home"
        cls.dbdir = cls.home / "Library/Containers/jp.naver.line.mac/Data/Library/Containers/jp.naver.line/Data/db"
        cls.dbdir.mkdir(parents=True)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def outdir(self):
        return Path(tempfile.mkdtemp(prefix="out-", dir=self.folder))

    def run_helper(self, output, extra_env=None):
        return subprocess.run([str(self.binary), "verified-snapshot", "--out", str(output)],
                              env={"LINE_READER_TEST_HOME": str(self.home), **(extra_env or {})},
                              capture_output=True, timeout=15)

    def tearDown(self):
        for file in self.dbdir.iterdir():
            file.unlink()

    def test_stable_db_wal_and_no_shm(self):
        con = sqlite3.connect(self.dbdir / "qwbsynthetic.edb")
        try:
            con.execute("PRAGMA journal_mode=WAL")
            con.execute("PRAGMA wal_autocheckpoint=0")
            con.execute("CREATE TABLE example(id INTEGER,body TEXT)")
            con.execute("INSERT INTO example VALUES(1,'synthetic WAL message')")
            con.commit()
            output = self.outdir()
            result = self.run_helper(output)
            self.assertEqual(result.returncode, 0, result.stderr)
            metadata = json.loads((output / "result.json").read_text())
            self.assertEqual(metadata["snapshotConsistency"], "quiet-window-v1")
            self.assertFalse((output / "m.edb-shm").exists())
            with closing(sqlite3.connect(f"file:{output / 'm.edb'}?mode=ro", uri=True)) as snapshot:
                self.assertEqual(snapshot.execute("PRAGMA integrity_check").fetchone(), ("ok",))
                self.assertEqual(snapshot.execute("SELECT body FROM example").fetchone(), ("synthetic WAL message",))
        finally:
            con.close()

    @unittest.skipUnless(APSW_AVAILABLE, "run .venv/bin/python with apsw-sqlite3mc for encrypted integration")
    def test_encrypted_selected_reader_wal_and_failures(self):
        key = "00112233445566778899aabbccddeeff"
        source = self.dbdir / "modernsynthetic.edb"
        con = apsw.Connection(str(source))
        con.pragma("cipher", "aes128cbc")
        con.pragma("kdf_iter", 1)
        con.pragma("key", key)
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA wal_autocheckpoint=0")
        schema = database()
        try:
            for statement in schema.iterdump():
                con.execute(statement)
        finally:
            schema.close()

        include_key = [True]
        folders = []
        def fake_run_helper(args, folder):
            folders.append(Path(folder))
            result = subprocess.run([str(self.binary), *args, "--out", folder],
                                    env={"LINE_READER_TEST_HOME": str(self.home), **({"LINE_READER_TEST_KEY": key} if include_key[0] else {})},
                                    capture_output=True, timeout=15)
            body = json.loads((Path(folder) / "result.json").read_text())
            if result.returncode or not body.get("ok"):
                raise SystemExit(json.dumps(body))
            return body
        try:
            with patch.object(upstream, "run_helper", fake_run_helper), patch.dict(os.environ, {}, clear=True):
                output = reader.read_verified(upstream, ["cOne"])
                self.assertEqual(output["accountId"], "uSyntheticAccount")
                self.assertEqual(len(output["conversations"][0]["messages"]), 2)
                self.assertEqual(output["conversations"][0]["messages"][0]["nativeId"], "m1")
                self.assertNotIn("private", json.dumps(output))
                include_key[0] = False
                with self.assertRaisesRegex(reader.ReaderError, "KEY_UNAVAILABLE"):
                    reader.read_verified(upstream, ["cOne"])
                include_key[0] = True
                with patch.dict(os.environ, {"LINE_DB_KEY": "ffeeddccbbaa99887766554433221100"}):
                    with self.assertRaisesRegex(reader.ReaderError, "DECRYPT_FAILED"):
                        reader.read_verified(upstream, ["cOne"])
                con.execute("DELETE FROM _profile")
                with self.assertRaisesRegex(reader.ReaderError, "ACCOUNT_UNAVAILABLE"):
                    reader.read_verified(upstream, ["cOne"])
                con.execute("INSERT INTO _profile VALUES('uSyntheticAccount')")
                con.execute("ALTER TABLE _message RENAME COLUMN _createdTime TO changed")
                with self.assertRaisesRegex(reader.ReaderError, "SCHEMA_UNSUPPORTED"):
                    reader.read_verified(upstream, ["cOne"])
        finally:
            con.close()
        self.assertTrue(all(not folder.exists() for folder in folders))

    def test_multiple_account_database_candidates_stop(self):
        (self.dbdir / "qwbone.edb").write_bytes(b"one")
        (self.dbdir / "qwbtwo.edb").write_bytes(b"two")
        output = self.outdir()
        result = self.run_helper(output)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(json.loads((output / "result.json").read_text())["error"], "SOURCE_AMBIGUOUS")

    def test_changing_wal_fails_closed_and_removes_copies(self):
        (self.dbdir / "qwbsynthetic.edb").write_bytes(b"synthetic DB")
        wal = self.dbdir / "qwbsynthetic.edb-wal"
        wal.write_bytes(b"a")
        stop = threading.Event()
        def mutate():
            count = 0
            while not stop.is_set():
                wal.write_bytes(str(count).encode())
                count += 1
                time.sleep(0.003)
        writer = threading.Thread(target=mutate)
        writer.start()
        try:
            output = self.outdir()
            result = self.run_helper(output, {"LINE_READER_TEST_SNAPSHOT_PAUSE_US": "50000"})
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(json.loads((output / "result.json").read_text())["error"], "SNAPSHOT_BUSY")
            self.assertFalse((output / "m.edb").exists())
            self.assertFalse((output / "m.edb-wal").exists())
        finally:
            stop.set()
            writer.join()


if __name__ == "__main__":
    unittest.main()
