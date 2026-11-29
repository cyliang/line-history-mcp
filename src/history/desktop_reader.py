#!/usr/bin/env python3
"""LINE History DB-only adapter. The upstream reader owns helper/key/decryption.

Only verified-snapshot is accepted. All extraction happens in one read
transaction after an integrity and required-schema check. No LINE UI, attachment
paths, media keys, or full-account snapshot crosses this process boundary.
"""
import argparse
import datetime
import hashlib
import importlib.util
import json
import os
import shutil
import signal
import stat
from pathlib import Path
import sys
import tempfile

READER_VERSION = "line-history-desktop-v1"


class ReaderError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def load_upstream():
    try:
        import apsw  # noqa: F401
    except ImportError:
        raise ReaderError("READER_UNAVAILABLE") from None
    here = Path(__file__).resolve().parent
    path = here / "linedb.py"
    if not path.is_file():
        path = here.parent / "linedb.py"
    spec = importlib.util.spec_from_file_location("line_history_upstream", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def validate_schema(con):
    required = {
        "_profile": {"_mid"},
        "_chat": {"_id", "_lastUpdatedTime", "_lastMessage"},
        "_groupChat": {"_chatMid", "_chatName"},
        "_contact": {"_mid", "_displayNameOverridden", "_displayName", "_targetProfileDetail"},
        "_message": {"_id", "_chatId", "_from", "_createdTime", "_text", "_contentType"},
    }
    try:
        for table, columns in required.items():
            actual = {row[1] for row in con.execute('PRAGMA table_info("' + table + '")')}
            if not columns.issubset(actual):
                raise ReaderError("SCHEMA_UNSUPPORTED")
        schemas = list(con.execute("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name"))
    except ReaderError:
        raise
    except Exception:
        raise ReaderError("SCHEMA_UNSUPPORTED") from None
    return READER_VERSION + ":" + hashlib.sha256(json.dumps(schemas).encode()).hexdigest()


def account_id(con):
    ids = list(con.execute("SELECT _mid FROM _profile"))
    if len(ids) != 1 or not isinstance(ids[0][0], str) or not ids[0][0]:
        # Logged-out profiles and ambiguous multiple profiles cannot be used.
        raise ReaderError("ACCOUNT_UNAVAILABLE")
    return ids[0][0]


def extract(con, upstream, chat_ids=None):
    version = validate_schema(con)
    account = account_id(con)
    acquired = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")
    if chat_ids is None:
        chats = upstream.list_chats(con, 1000000)
        return {"accountId": account, "version": version, "conversations": [
            {"nativeChatId": row["chatId"], "name": row["name"]} for row in chats]}
    if not isinstance(chat_ids, list) or len(chat_ids) > 10000 or any(
            not isinstance(cid, str) or not cid or len(cid) > 512 for cid in chat_ids):
        raise ReaderError("INVALID_SELECTION")
    if len(set(chat_ids)) != len(chat_ids):
        raise ReaderError("INVALID_SELECTION")
    conversations = []
    for cid in chat_ids:
        if not con.execute("SELECT 1 FROM _chat WHERE _id=?", (cid,)).fetchone():
            # A missing selected chat must not be converted into a successful,
            # complete empty observation. Retain prior data and stop the source.
            raise ReaderError("CHAT_UNAVAILABLE")
        rows = con.execute(
            "SELECT _id,_from,_createdTime,_text,_contentType FROM _message "
            "WHERE _chatId=? ORDER BY _createdTime,_id", (cid,))
        messages = []
        for ordinal, row in enumerate(rows):
            mid, sender, timestamp, text, ct = row
            if mid is None or not str(mid):
                raise ReaderError("SCHEMA_UNSUPPORTED")
            issues = []
            time_text = None
            valid_ts = timestamp if isinstance(timestamp, int) and not isinstance(timestamp, bool) else None
            if valid_ts is not None:
                try:
                    time_text = datetime.datetime.fromtimestamp(
                        valid_ts / 1000, datetime.timezone.utc).isoformat(timespec="milliseconds")
                except (ValueError, OverflowError, OSError):
                    valid_ts = None
            if valid_ts is None:
                issues.append("MISSING_OR_INVALID_TIMESTAMP")
            if ct != 0:
                issues.append("ATTACHMENT_OR_UNSUPPORTED_CONTENT_NOT_ARCHIVED")
            if not isinstance(text, (str, type(None))):
                raise ReaderError("SCHEMA_UNSUPPORTED")
            # Names are observed labels. Stable sender IDs remain separate.
            label = upstream.chat_name(con, sender) if sender else None
            messages.append({
                "ordinal": ordinal, "nativeId": str(mid), "senderId": sender,
                "sender": label or sender, "timestamp": valid_ts,
                "timeText": time_text,
                "timePrecision": "millisecond" if valid_ts is not None else "unknown",
                "timeZone": "UTC" if valid_ts is not None else None,
                "contentType": "text" if ct == 0 else "line:" + str(ct), "text": text,
                "raw": json.dumps({"_id": mid, "_from": sender, "_createdTime": timestamp,
                                   "_text": text, "_contentType": ct}, ensure_ascii=False),
                "issues": issues,
            })
        conversations.append({"nativeChatId": cid, "name": upstream.chat_name(con, cid), "messages": messages})
    digest = hashlib.sha256(json.dumps({"accountId": account, "version": version,
                                       "conversations": conversations}, sort_keys=True,
                                      ensure_ascii=False).encode()).hexdigest()
    return {"accountId": account, "version": version, "acquiredAt": acquired,
            "checkpoint": digest, "conversations": conversations}


def cleanup_orphan_snapshots():
    # A SIGKILL/power loss cannot run finally. On the next reader invocation,
    # delete only our private, same-owner directories whose PID no longer exists.
    for path in Path(tempfile.gettempdir()).glob("line-history-reader-*-*"):
        try:
            pid_text = path.name.removeprefix("line-history-reader-").split("-", 1)[0]
            if not pid_text.isdigit():
                continue
            info = path.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                continue
            try:
                os.kill(int(pid_text), 0)
            except ProcessLookupError:
                shutil.rmtree(path)
            except PermissionError:
                pass
        except OSError:
            pass


def read_verified(upstream, chat_ids):
    cleanup_orphan_snapshots()
    with tempfile.TemporaryDirectory(prefix=f"line-history-reader-{os.getpid()}-") as folder:
        os.chmod(folder, 0o700)
        key = os.environ.get("LINE_DB_KEY", "").strip() or None
        fifo = None
        fd = None
        if not key:
            fifo = os.path.join(folder, "key.fifo")
            os.mkfifo(fifo, 0o600)
            fd = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)
        try:
            try:
                result = upstream.run_helper(["verified-snapshot"] + (["--key-fifo", fifo] if fifo else []), folder)
            except SystemExit as exc:
                try:
                    failure = json.loads(str(exc))
                except ValueError:
                    failure = {}
                fixed_codes = {"HELPER_LAUNCH_FAILED", "HELPER_TIMEOUT", "SOURCE_DIRECTORY_MISSING",
                               "SOURCE_ACCESS_DENIED", "SOURCE_DATABASE_MISSING", "SOURCE_AMBIGUOUS", "SNAPSHOT_BUSY"}
                helper_code = failure.get("code") if isinstance(failure, dict) else None
                helper_error = failure.get("error") if isinstance(failure, dict) else None
                if isinstance(helper_code, str) and helper_code in fixed_codes:
                    raise ReaderError(helper_code) from None
                # Upstream run_helper wraps the helper's error with this exact
                # prefix. Match only known categories, never paths/names or
                # arbitrary fragments from a native error diagnostic.
                if isinstance(helper_error, str) and helper_error.removeprefix("LINE Reader: ") in fixed_codes:
                    raise ReaderError(helper_error.removeprefix("LINE Reader: ")) from None
                if helper_error in ("LINE Reader: unknown command or arguments: verified-snapshot",
                                    "unknown command or arguments: verified-snapshot"):
                    raise ReaderError("HELPER_UPGRADE_REQUIRED") from None
                raise ReaderError("SOURCE_UNAVAILABLE") from None
            if result.get("snapshotConsistency") != "quiet-window-v1":
                raise ReaderError("SNAPSHOT_UNVERIFIED")
            if fd is not None:
                try:
                    key = os.read(fd, 64).decode("ascii").strip() or None
                except (BlockingIOError, UnicodeError):
                    key = None
            if not key:
                raise ReaderError("KEY_UNAVAILABLE")
            try:
                con = upstream.open_snapshot(folder, key)
            except (SystemExit, Exception):
                raise ReaderError("DECRYPT_FAILED") from None
            key = None
            try:
                con.execute("BEGIN")
                if list(con.execute("PRAGMA integrity_check")) != [("ok",)]:
                    raise ReaderError("SNAPSHOT_INVALID")
                result = extract(con, upstream, chat_ids)
                con.execute("ROLLBACK")
                return result
            except ReaderError:
                raise
            except Exception:
                raise ReaderError("SNAPSHOT_INVALID") from None
            finally:
                con.close()
        finally:
            key = None
            if fd is not None:
                os.close(fd)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=("discover", "read"))
    args = ap.parse_args()
    # Ensure timeout/normal termination runs TemporaryDirectory cleanup too.
    def terminate(_signum, _frame):
        raise SystemExit(143)
    signal.signal(signal.SIGTERM, terminate)
    try:
        chat_ids = None if args.command == "discover" else json.load(sys.stdin)
        result = read_verified(load_upstream(), chat_ids)
        print(json.dumps(result, ensure_ascii=False))
    except ReaderError as exc:
        print(json.dumps({"error": exc.code, "code": exc.code}))
        sys.exit(1)
    except Exception:
        # Exception strings can contain private paths, SQL values, and tokens.
        print(json.dumps({"error": "READER_FAILED", "code": "READER_FAILED"}))
        sys.exit(1)


if __name__ == "__main__":
    main()
