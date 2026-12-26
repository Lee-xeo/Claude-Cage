"""Cross-platform unit tests for scripts/desktop-ime-stress.py."""
from __future__ import annotations

import importlib.util
from pathlib import Path
import unittest

SCRIPT = Path(__file__).with_name("desktop-ime-stress.py")
spec = importlib.util.spec_from_file_location("desktop_ime_stress", SCRIPT)
assert spec is not None and spec.loader is not None
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class DesktopIMEStressTest(unittest.TestCase):
    def test_generate_gb2312_corpus_unique_and_deterministic(self) -> None:
        c1 = mod.generate_gb2312_corpus(3000, seed=42)
        c2 = mod.generate_gb2312_corpus(3000, seed=42)
        self.assertEqual(len(c1), 3000)
        self.assertEqual(len(set(c1)), 3000)
        self.assertEqual(c1, c2)
        # Every character must round-trip strictly through GB2312.
        for ch in c1:
            self.assertEqual(ch.encode("gb2312").decode("gb2312"), ch)

    def test_verify_integrity_detects_all_failure_modes(self) -> None:
        base = "一二三四五六七八九十"
        ok = mod.verify_integrity(base, base)
        self.assertTrue(ok["ok"])
        self.assertEqual((ok["dropped"], ok["duplicated"], ok["corrupted"], ok["reordered"]), (0, 0, 0, 0))

        dropped = mod.verify_integrity(base, "一二三五六七八九十")
        self.assertFalse(dropped["ok"])
        self.assertEqual(dropped["dropped"], 1)

        corrupted = mod.verify_integrity(base, "一二三甲五六七八九十")
        self.assertFalse(corrupted["ok"])
        self.assertEqual(corrupted["corrupted"], 1)

        reordered = mod.verify_integrity(base, "一二四三五六七八九十")
        self.assertFalse(reordered["ok"])
        self.assertGreater(reordered["reordered"], 0)

        duplicated = mod.verify_integrity(base, "一二三三四五六七八九十")
        self.assertFalse(duplicated["ok"])
        self.assertEqual(duplicated["duplicated"], 1)

    def test_cancel_must_succeed_and_invalidate_the_session(self) -> None:
        for response in ({"error": "cancel failed"}, {"available": False}):
            with self.subTest(response=response):
                state = mod.MockIMEState()

                def send(payload):
                    if payload["mode"] == "cancel":
                        return response
                    return state.apply(payload)

                with self.assertRaisesRegex(RuntimeError, "cancel"):
                    mod.inject_corpus(send, "一二三四五六七八九十", cancel_every=1)

    def test_mock_mode_3000_chars_under_stalls(self) -> None:
        summary = mod.run_mock_mode(count=3000, seed=20261224, stall_ms=15, stall_interval_ms=60)
        self.assertTrue(summary["ok"], summary)
        self.assertEqual(summary["expected_len"], 3000)
        self.assertEqual(summary["actual_len"], 3000)
        self.assertEqual(summary["dropped"], 0)
        self.assertEqual(summary["duplicated"], 0)
        self.assertEqual(summary["corrupted"], 0)
        self.assertEqual(summary["reordered"], 0)
        self.assertGreater(summary["cancelled_sessions"], 0)
        self.assertGreater(summary["stalls_injected"], 0)


if __name__ == "__main__":
    unittest.main()
