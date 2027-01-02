import contextlib
import datetime as dt
import concurrent.futures
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("usage", Path(__file__).with_name("token_usage.py"))
usage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(usage)


class UsageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        self.root = self.home / "stats"
        self.accounts = self.home / "accounts"
        self.path = self.home / ".claude/projects/project/session.jsonl"
        self.path.parent.mkdir(parents=True)

    def row(self, key="msg_1", **extra):
        return {"type": "assistant", "uuid": "block-" + key,
                "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
                "message": {"id": key, "model": "claude-sonnet-4-6", "content": "PRIVATE prompt credential",
                            "usage": dict(zip(usage.FIELDS, [10, 20, 30, 40]))}, **extra}

    def write(self, rows, path=None):
        path = path or self.path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(row) + "\n" for row in rows))
        return path

    def collect(self, **kwargs):
        return usage.collect(self.root, self.home, self.accounts, **kwargs)

    def test_pricing_counts_complete_cache_splits_and_separate_prompt_sizes(self):
        def row(key, read, short, hour):
            line = self.row(key)
            line["message"]["usage"].update(
                cache_read_input_tokens=read,
                cache_creation={"ephemeral_5m_input_tokens": short, "ephemeral_1h_input_tokens": hour})
            return line
        # Count each request once. A later copy without detail must not
        # discard a complete breakdown or turn unknown writes into 5m writes.
        self.write([self.row("a"), row("a", 30, 32, 8), self.row("a"),
                    row("b", 99950, 0, 40), row("c", 99951, 40, 0),
                    self.row("d"), row("e", 30, 80, 40), row("f", 30, True, 39)])
        by_size = {day["over_100k"]: day for day in self.collect()["days"]}
        self.assertEqual(set(by_size), {False, True})
        self.assertEqual(by_size[True]["requests"], 1)
        self.assertEqual(by_size[True]["cache_write_5m"], 40)
        self.assertEqual(by_size[False]["requests"], 5)
        self.assertEqual(by_size[False]["cache_creation_input_tokens"], 200)
        self.assertEqual(by_size[False]["cache_write_5m"], 32)
        self.assertEqual(by_size[False]["cache_write_1h"], 48)
        self.assertEqual(self.collect(scan=False)["days"], self.collect()["days"])

    def test_later_copy_can_supply_missing_model_for_pricing(self):
        partial = self.row()
        del partial["message"]["model"]
        self.write([partial])
        self.assertEqual(self.collect()["days"][0]["model"], "unknown")

        self.write([partial, self.row(), partial])
        day, = self.collect()["days"]
        self.assertEqual(day["model"], "claude-sonnet-4-6")
        self.assertEqual(day["requests"], 1)
        self.assertEqual(self.collect(scan=False)["days"], [day])

    def test_streaming_copies_subagents_and_restart_preserve_counters_without_content(self):
        row = self.row()
        partial = self.row()
        partial["message"]["usage"]["output_tokens"] = 5
        self.write([partial, row, row])
        self.write([row], self.accounts / ("a" * 24) / "config/projects/other/copy.jsonl")
        self.write([self.row("msg_child")], self.path.parent / "session/subagents/agent-child.jsonl")
        first = self.collect()
        self.assertEqual(sum(d["output_tokens"] for d in first["days"]), 40)
        self.assertEqual(sum(d["requests"] for d in first["days"]), 2)
        self.assertIn("unknown", [d["source"] for d in first["days"]])
        self.assertEqual(first["days"], self.collect()["days"])
        self.path.unlink()
        self.assertEqual(first["days"], self.collect()["days"])
        self.assertNotIn("PRIVATE", json.dumps(first))
        for path in self.root.iterdir():
            self.assertNotIn(b"PRIVATE", path.read_bytes())
            self.assertNotIn(b"msg_1", path.read_bytes())
            self.assertNotIn(b"project/session", path.read_bytes())
            if os.name != "nt": self.assertEqual(path.stat().st_mode & 0o077, 0)

    def test_append_partial_line_replacement_and_malformed_records(self):
        row = self.row()
        self.path.write_text(json.dumps(row)[:-6])
        self.assertTrue(self.collect()["pending"])
        self.assertEqual(self.collect()["days"], [])
        self.write([row])
        first = self.collect()
        self.assertEqual(first["days"][0]["requests"], 1)
        with self.path.open("a") as stream:
            stream.write("not-json\n" + json.dumps(self.row("bad",timestamp=None)) + "\n" + json.dumps(self.row("msg_2")) + "\n")
        second = self.collect()
        self.assertEqual(second["days"][0]["requests"], 2)
        self.assertEqual(second["invalid_records"], 2)
        self.write([self.row("msg_3")])
        self.assertEqual(self.collect()["days"][0]["requests"], 3)

    @unittest.skipUnless(os.name == "posix", "permission fixture requires POSIX")
    def test_unreadable_project_does_not_block_other_usage_records(self):
        blocked = self.path.parent.parent / "closed-project"
        non_searchable = self.path.parent.parent / "noexec-project"
        self.write([self.row("blocked")], blocked / "session.jsonl")
        self.write([self.row("noexec")], non_searchable / "session.jsonl")
        self.write([self.row("readable")])
        # Unreadable or non-searchable historical projects must not disable
        # collection from readable siblings. Mark pending and retry later.
        blocked.chmod(0)
        non_searchable.chmod(0o400)
        try:
            if os.access(blocked, os.R_OK) or os.access(non_searchable, os.X_OK):
                self.skipTest("test user can read inaccessible directories")
            partial = self.collect()
            self.assertTrue(partial["pending"])
            self.assertEqual(sum(day["requests"] for day in partial["days"]), 1)
            blocked.chmod(0o700)
            partial_noexec = self.collect()
            self.assertTrue(partial_noexec["pending"])
            self.assertEqual(sum(day["requests"] for day in partial_noexec["days"]), 2)
        finally:
            blocked.chmod(0o700)
            non_searchable.chmod(0o700)
        final = self.collect()
        self.assertFalse(final["pending"])
        self.assertEqual(sum(day["requests"] for day in final["days"]), 3)
        self.assertEqual(final["days"], self.collect()["days"])

    @unittest.skipUnless(os.name == "posix", "permission fixture requires POSIX")
    def test_unreadable_session_subagents_and_account_directories_are_partial(self):
        subagents = self.path.parent / "session/subagents"
        locked_session = self.path.parent / "locked-session"
        locked_account = self.accounts / ("b" * 24)
        locked_config = self.accounts / ("c" * 24) / "config"
        readable_account = self.accounts / ("a" * 24)
        self.write([self.row("child")], subagents / "agent-child.jsonl")
        self.write([self.row("locked-child")], locked_session / "subagents/agent-locked.jsonl")
        self.write([self.row("locked-account")], locked_account / "config/projects/project/session.jsonl")
        self.write([self.row("locked-config")], locked_config / "projects/project/session.jsonl")
        self.write([self.row("readable-account")], readable_account / "config/projects/project/session.jsonl")
        self.write([self.row("readable")])
        for directory in (subagents, locked_session, locked_account, locked_config):
            directory.chmod(0)
        try:
            if any(os.access(d, os.R_OK) or os.access(d, os.X_OK)
                   for d in (subagents, locked_session, locked_account, locked_config)):
                self.skipTest("test user can read inaccessible directories")
            partial = self.collect()
            self.assertTrue(partial["pending"])
            self.assertEqual(sum(day["requests"] for day in partial["days"]), 2)
        finally:
            for directory in (subagents, locked_session, locked_account, locked_config):
                directory.chmod(0o700)
        self.accounts.chmod(0)
        try:
            if os.access(self.accounts, os.R_OK):
                self.skipTest("test user can read inaccessible directories")
            partial_accounts = self.collect()
            self.assertTrue(partial_accounts["pending"])
            self.assertEqual(sum(day["requests"] for day in partial_accounts["days"]), 4)
        finally:
            self.accounts.chmod(0o700)
        final = self.collect()
        self.assertFalse(final["pending"])
        self.assertEqual(sum(day["requests"] for day in final["days"]), 6)
        self.assertEqual(final["days"], self.collect()["days"])

    def test_directory_oserror_marks_pending_and_keeps_siblings(self):
        # Cross-platform coverage (including Windows where chmod(0) does not
        # deny directory reads): permission errors and concurrent removals on
        # one history directory must leave readable siblings intact.
        blocked = self.path.parent.parent / "blocked-project"
        vanished = self.path.parent.parent / "vanished-project"
        locked_session = self.path.parent / "locked-session"
        self.write([self.row("blocked")], blocked / "session.jsonl")
        self.write([self.row("vanished")], vanished / "session.jsonl")
        self.write([self.row("locked-subagent")], locked_session / "subagents/agent.jsonl")
        self.write([self.row("readable")])
        path_cls = type(self.home)
        real_iterdir = path_cls.iterdir
        real_lstat = path_cls.lstat

        def failing_iterdir(path):
            if path == blocked:
                raise PermissionError("access denied")
            if path == vanished:
                raise FileNotFoundError("removed during scan")
            return real_iterdir(path)

        def failing_lstat(path):
            if path == locked_session / "subagents":
                raise PermissionError("parent not traversable")
            return real_lstat(path)

        with patch.object(path_cls, "iterdir", failing_iterdir), \
                patch.object(path_cls, "lstat", failing_lstat):
            partial = self.collect()
        self.assertTrue(partial["pending"])
        self.assertEqual(sum(day["requests"] for day in partial["days"]), 1)

        final = self.collect()
        self.assertFalse(final["pending"])
        self.assertEqual(sum(day["requests"] for day in final["days"]), 4)
        self.assertEqual(final["days"], self.collect()["days"])

    @unittest.skipUnless(os.name == "posix", "symlink and permission fixture requires POSIX")
    def test_broken_symlinks_and_unreadable_default_config(self):
        missing = self.home / "does-not-exist"
        (self.path.parent.parent / "dangling-project").symlink_to(missing)
        (self.path.parent / "dangling.jsonl").symlink_to(missing)
        self.write([self.row("default-msg")])
        self.write([self.row("account-msg")], self.accounts / ("a" * 24) / "config/projects/p/session.jsonl")
        clean = self.collect()
        self.assertFalse(clean["pending"])
        self.assertEqual(sum(day["requests"] for day in clean["days"]), 2)

        default_config = self.home / ".claude"
        default_config.chmod(0)
        try:
            if os.access(default_config, os.X_OK):
                self.skipTest("test user can traverse inaccessible directories")
            self.write([self.row("account-msg"), self.row("account-msg-2")],
                       self.accounts / ("a" * 24) / "config/projects/p/session.jsonl")
            partial = self.collect()
            self.assertTrue(partial["pending"])
            self.assertEqual(sum(day["requests"] for day in partial["days"]), 3)
        finally:
            default_config.chmod(0o700)
        recovered = self.collect()
        self.assertFalse(recovered["pending"])
        self.assertEqual(sum(day["requests"] for day in recovered["days"]), 3)

    def test_clear_does_not_reimport_history_or_modify_transcripts(self):
        old = self.row()
        old["timestamp"] = "2025-01-01T00:00:00Z"
        self.write([old])
        self.collect()
        cutoff = time.time()
        cleared = self.collect(cutoff=cutoff, scan=False)
        self.assertEqual(cleared["days"], [])
        self.assertTrue(self.path.exists())
        self.assertEqual(self.collect(cutoff=cutoff)["days"], [])
        self.assertEqual(self.collect(cutoff=0)["days"], [])
        # time.time() and datetime.now() can read different clocks (Windows),
        # so a row stamped "now" may sort before cutoff. Stamp it explicitly.
        new = self.row("msg_new")
        new["timestamp"] = dt.datetime.fromtimestamp(cutoff + 1, dt.timezone.utc).isoformat()
        self.write([old, new])
        self.assertEqual(self.collect(cutoff=cutoff)["days"][0]["requests"], 1)

    def test_symlinks_and_oversized_lines_cannot_escape_log_roots(self):
        outside = self.home / "private.jsonl"
        self.write([self.row("outside")], outside)
        try:
            (self.path.parent / "linked.jsonl").symlink_to(outside)
            (self.path.parent / "linked").symlink_to(self.home, target_is_directory=True)
        except OSError:
            self.skipTest("symlink privilege unavailable")
        with patch.object(usage, "MAX_LINE", 1024):
            self.path.write_text("x" * 1500 + "\n" + json.dumps(self.row()) + "\n")
            result = self.collect()
        self.assertEqual(result["days"][0]["requests"], 1)
        self.assertEqual(result["invalid_records"], 1)
        self.assertTrue(outside.exists())
        database = self.root / "counters.sqlite3"
        database.unlink()
        database.symlink_to(outside)
        with self.assertRaises(ValueError): self.collect()

    @unittest.skipUnless(os.name == "posix", "guest relocation runs on POSIX")
    def test_recovered_transcript_counts_appends_without_counting_other_links(self):
        share = self.home / ".local/share"
        share.mkdir(parents=True)
        self.accounts = share / "workbench/claude-accounts"
        account = "a" * 24
        relative = Path("claude-accounts", account, "config/projects/project/session.jsonl")
        recovery = share / "workbench.recovered-fixture"
        recovery.mkdir(mode=0o700)
        backing = self.write([self.row("first")], recovery / "cage" / relative)
        normal = share / "workbench" / relative
        normal.parent.mkdir(parents=True)
        normal.symlink_to(backing)
        different = self.write([self.row("other")], backing.with_name("elsewhere.jsonl"))
        normal.with_name("mismatched.jsonl").symlink_to(different)

        self.assertEqual(self.collect()["days"][0]["requests"], 1)
        with backing.open("a", encoding="utf-8") as writer:
            writer.write(json.dumps(self.row("next")) + "\n")
        result = self.collect()
        self.assertEqual(result["days"][0]["requests"], 2)
        self.assertEqual(self.collect()["days"], result["days"])

    def test_read_only_snapshot_and_local_calendar_boundary(self):
        if not hasattr(time,"tzset"):
            self.skipTest("runtime timezone override unavailable")
        row = self.row()
        row["timestamp"] = "2026-01-01T23:30:00Z"
        self.write([row])
        with patch.dict(os.environ, {"TZ": "UTC-8"}):
            time.tzset()
            try:
                result = self.collect()
                self.assertEqual(result["days"][0]["date"], "2026-01-02")
                self.write([row, self.row("later")])
                self.assertEqual(self.collect(scan=False)["days"], result["days"])
            finally:
                os.environ.pop("TZ", None)
                time.tzset()

    def test_daily_totals_are_reused_only_while_requests_and_timezone_are_unchanged(self):
        self.write([self.row("first")])
        first = self.collect()["days"]
        database = self.root / "counters.sqlite3"
        def grouped():
            with contextlib.closing(sqlite3.connect(database)) as db, db:
                cached = db.execute("SELECT value FROM summary WHERE key='daily'").fetchone()
            return json.loads(cached[0])["key"]
        key = grouped()
        self.assertEqual(self.collect()["days"], first)
        self.assertEqual(grouped(), key, "an unchanged scan advanced the revision")
        self.write([self.row("first"), self.row("second")])
        second = self.collect()["days"]
        self.assertEqual(second[0]["requests"], 2)
        self.assertNotEqual(grouped(), key)
        # A writer that does not know about the cache (an older helper or a
        # manual repair) still invalidates it through the table triggers.
        with contextlib.closing(sqlite3.connect(database)) as db, db:
            db.execute("UPDATE requests SET input=input+5")
        self.assertEqual(self.collect(scan=False)["days"][0]["input_tokens"], second[0]["input_tokens"] + 10)
        with contextlib.closing(sqlite3.connect(database)) as db, db:
            db.execute("DELETE FROM requests WHERE id=(SELECT id FROM requests LIMIT 1)")
        self.assertEqual(self.collect(scan=False)["days"][0]["requests"], 1)
        if hasattr(time, "tzset"):
            row = self.row("late")
            row["timestamp"] = "2026-01-01T23:30:00Z"
            self.write([row])
            try:
                with patch.dict(os.environ, {"TZ": "UTC"}):
                    time.tzset()
                    utc = self.collect()["days"]
                with patch.dict(os.environ, {"TZ": "UTC-8"}):
                    time.tzset()
                    shifted = self.collect(scan=False)["days"]
            finally:
                time.tzset()
            self.assertIn("2026-01-01", [day["date"] for day in utc])
            self.assertIn("2026-01-02", [day["date"] for day in shifted])
            self.assertNotEqual([day["date"] for day in shifted], [day["date"] for day in utc])

    def test_oversized_record_skipping_resumes_within_scan_budget(self):
        self.path.write_text("x" * 5000 + "\n" + json.dumps(self.row()) + "\n")
        with patch.object(usage,"MAX_LINE",1024), patch.object(usage,"MAX_BYTES",1500):
            results = [self.collect() for _ in range(5)]
        self.assertTrue(results[0]["pending"])
        self.assertEqual(results[0]["days"],[])
        self.assertEqual(results[-1]["days"][0]["requests"],1)
        self.assertEqual(results[-1]["invalid_records"],1)

    def test_clear_serializes_with_an_old_collector_process(self):
        old=self.row(timestamp="2025-01-01T00:00:00Z")
        self.write([old])
        self.collect()
        entered, release=threading.Event(),threading.Event()
        original=usage.sources
        def blocked_sources(home, accounts, unreadable=None):
            entered.set()
            if not release.wait(5): raise RuntimeError("test barrier timeout")
            yield from original(home, accounts, unreadable) if unreadable is not None else original(home, accounts)
        with concurrent.futures.ThreadPoolExecutor() as pool:
            with patch.object(usage,"sources",blocked_sources):
                future=pool.submit(self.collect)
                self.assertTrue(entered.wait(3))
                cutoff=time.time()
                try:
                    with self.assertRaises(sqlite3.OperationalError):
                        self.collect(cutoff=cutoff,scan=False)
                finally:
                    release.set()
                future.result(timeout=3)
        self.assertEqual(self.collect(cutoff=cutoff,scan=False)["days"],[])
        self.assertEqual(self.collect(cutoff=0)["days"],[])

    def test_entrypoints_are_per_request_and_copies_never_claim_a_new_origin(self):
        original=self.row("copied",entrypoint="cli")
        copied={**original,"entrypoint":"claude-desktop"}
        records=[original,copied,original]
        expected={"unknown":2,"terminal":1,"desktop_code":1,"cowork":1,"ide":1,"automation":1,"remote":1}
        for index,entrypoint in enumerate(["cli","claude-desktop-3p","local-agent","claude-vscode","sdk-ts","remote_mobile","future-client"]):
            records.append(self.row("request-"+str(index),entrypoint=entrypoint))
        self.write(records)
        result=self.collect()
        self.assertEqual({day["client"]:day["requests"] for day in result["days"]},expected)
        self.assertEqual(sum(day["input_tokens"] for day in result["days"]),80)
        # Repeated scanning or a later original copy cannot erase a conflict.
        self.write(records+[original])
        self.assertEqual(result["days"],self.collect()["days"])

    def test_upgrade_rescans_saved_files_once_when_clients_are_already_known(self):
        row = self.row(entrypoint="claude-desktop")
        row["message"]["usage"]["cache_creation"] = {"ephemeral_1h_input_tokens": 40}
        self.write([row])
        other = self.path.parent / "missing.jsonl"
        self.write([self.row("deleted", entrypoint="claude-desktop")], other)
        self.collect()
        other.unlink()
        # Simulate the previous release with a complete scan and known clients.
        with sqlite3.connect(self.root / "counters.sqlite3") as db:
            db.executescript("""
                ALTER TABLE requests RENAME TO current_requests;
                CREATE TABLE requests (id TEXT PRIMARY KEY, stamp REAL, model TEXT, source TEXT,
                    input INTEGER, output INTEGER, read INTEGER, write INTEGER, client TEXT, client_conflict INTEGER DEFAULT 0);
                INSERT INTO requests SELECT id,stamp,model,source,input,output,read,write,client,client_conflict FROM current_requests;
                DROP TABLE current_requests;
                DELETE FROM summary;
            """)
        db.close()
        rows = self.collect()["days"]
        self.assertEqual(sum(r["requests"] for r in rows), 2)
        self.assertEqual(sum(r["cache_creation_input_tokens"] for r in rows), 80)
        self.assertEqual(sum(r["cache_write_1h"] for r in rows), 40)
        self.assertEqual(sum(r["cache_write_5m"] for r in rows), 0)
        self.assertEqual(self.collect()["days"], rows)

    def test_old_database_migration_keeps_deleted_history_and_backfills_retained_origins(self):
        row=self.row(entrypoint="claude-desktop")
        row["message"]["usage"]["cache_creation"] = {"ephemeral_5m_input_tokens": 28, "ephemeral_1h_input_tokens": 12}
        self.write([row])
        self.root.mkdir(mode=0o700)
        db=sqlite3.connect(self.root/"counters.sqlite3")
        db.executescript("""
            CREATE TABLE requests (id TEXT PRIMARY KEY,stamp REAL,model TEXT,source TEXT,input INTEGER,output INTEGER,read INTEGER,write INTEGER);
            CREATE TABLE files (id TEXT PRIMARY KEY,signature TEXT,offset INTEGER,modified INTEGER,size INTEGER,invalid INTEGER,skipping INTEGER);
            CREATE TABLE meta (key TEXT PRIMARY KEY,value REAL);
            INSERT INTO meta VALUES ('cutoff',0);
        """)
        timestamp=dt.datetime.fromisoformat(row["timestamp"]).timestamp()
        db.execute("INSERT INTO requests VALUES (?,?,?,?,?,?,?,?)",(usage.digest("msg_1"),timestamp,"claude-sonnet-4-6","default",10,20,30,40))
        db.execute("INSERT INTO requests VALUES (?,?,?,?,?,?,?,?)",(usage.digest("deleted"),timestamp,"claude-sonnet-4-6","default",50,0,0,0))
        info=self.path.stat()
        signature=usage.digest(f"{info.st_dev}:{info.st_ino}:"+self.path.read_bytes()[:64].hex())
        file_key=usage.digest("default:"+str(self.path.relative_to(self.home/".claude")))
        db.execute("INSERT INTO files VALUES (?,?,?,?,?,?,?)",(file_key,signature,info.st_size,info.st_mtime_ns,info.st_size,0,0))
        db.commit();db.close()
        result=self.collect()
        self.assertEqual({day["client"]:day["input_tokens"] for day in result["days"]},{"desktop_code":10,"unknown":50})
        self.assertEqual(sum(day["requests"] for day in result["days"]),2)
        self.assertEqual(sum(sum(day[field] for field in usage.FIELDS) for day in result["days"]),150)
        self.assertEqual(sum(day["cache_write_1h"] for day in result["days"]),12)
        self.assertEqual(sum(day["cache_write_5m"] for day in result["days"]),28)
        self.assertEqual(self.collect()["days"],result["days"])


if __name__ == "__main__":
    unittest.main()
