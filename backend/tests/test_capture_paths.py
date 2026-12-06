"""Every PCAP capture path the runtime resolves must exist on disk.

Regression guard ensuring `agents/detector/captures.py`, `agents/detector/agent.py`,
and `backend/app/incidents.py` resolve to valid `.pcap` files in the test PCAP folder.

The full captures are not committed, so these tests skip on a fresh checkout and run
wherever the captures (or the trimmed CI fixtures) are present - see tests/_captures.py.

Run from `backend/` with `.venv/Scripts/python -m unittest discover -s tests`.
"""
import os
import unittest
from unittest.mock import patch

from agents.detector import captures as caps
from agents.detector.agent import ATTACK_CAPTURE, BENIGN_CAPTURE

try:  # `unittest discover -s tests` puts tests/ on sys.path; `-m unittest tests.x` does not
    from _captures import requires_any_capture, requires_captures
except ImportError:  # pragma: no cover
    from tests._captures import requires_any_capture, requires_captures


class CapturePathTests(unittest.TestCase):
    @requires_any_capture()
    def test_detector_captures_exist(self):
        self.assertTrue(BENIGN_CAPTURE.exists(), f"missing benign capture: {BENIGN_CAPTURE}")
        self.assertTrue(ATTACK_CAPTURE.exists(), f"missing attack capture: {ATTACK_CAPTURE}")

    @requires_any_capture()
    def test_every_registered_attack_capture_exists(self):
        for key, path in caps.ATTACK_CAPTURES.items():
            with self.subTest(capture=key):
                self.assertTrue(path.exists(), f"ATTACK_CAPTURES[{key!r}] -> {path}")

    def test_benign_capture_matches_the_registry_entry(self):
        self.assertEqual(caps.BENIGN_CAPTURE, BENIGN_CAPTURE)

    def test_no_path_still_points_at_the_removed_detector_folder(self):
        """`data/detector/` was removed; captures now live under `data/pcap_test/`."""
        stale = [
            p
            for p in (ATTACK_CAPTURE, BENIGN_CAPTURE, *caps.ATTACK_CAPTURES.values())
            if "detector" in p.parts
        ]
        self.assertEqual(stale, [], f"stale data/detector path(s): {stale}")

    @requires_any_capture()
    def test_multiclass_sample_captures_exist(self):
        from agents.detector.multiclass import SAMPLE_CAPTURES

        for key, path in SAMPLE_CAPTURES.items():
            with self.subTest(capture=key):
                self.assertTrue(path.exists(), f"SAMPLE_CAPTURES[{key!r}] -> {path}")


@requires_captures("benign", "tcp-dos-tcp", "tcp-ddos-tcp")
class PcapReplayTests(unittest.TestCase):
    """PCAP scenario replay must produce scored windows and a triggering incident."""

    def test_pcap_replay_works_for_core_scenarios(self):
        from app.incidents import build_event, replay_scenario

        for key in ("low", "medium", "high"):
            with self.subTest(scenario=key):
                windows, trigger = replay_scenario(key)
                self.assertTrue(windows)
                self.assertIsNotNone(trigger, f"{key} produced no detection window")
                event = build_event(key, trigger)
                self.assertTrue(0.0 <= event.confidence <= 1.0)

    def test_both_pcap_and_multiclass_modes_produce_a_detection(self):
        from app.incidents import replay_scenario

        for mode in ("pcap", "multiclass"):
            with self.subTest(mode=mode):
                with patch.dict(os.environ, {"IDS_DETECTOR": mode}):
                    windows, trigger = replay_scenario("low")
                    self.assertIsNotNone(trigger, f"{mode} produced no detection window")


if __name__ == "__main__":
    unittest.main()
