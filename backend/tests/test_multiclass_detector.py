"""PCAP joblib multiclass detector tests backed by Detector_Run_2 and data/pcap_test."""
from __future__ import annotations

import hashlib
import json
import os
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd

from agents.detector.captures import ATTACK_CAPTURES, BENIGN_CAPTURE

try:  # `unittest discover -s tests` puts tests/ on sys.path; `-m unittest tests.x` does not
    from _captures import requires_captures
except ImportError:  # pragma: no cover
    from tests._captures import requires_captures
from agents.detector.multiclass import (
    BUNDLE_PATH,
    CIC_COLUMNS,
    DEFAULT_DETECTOR_MODE,
    FeatureSchemaError,
    MulticlassDetectorAdapter,
    detector_mode,
    incidents_from_proba,
    validate_input_frame,
)

ROOT = Path(__file__).resolve().parents[2]


def _bundle():
    classes = ["Benign", "DoS-TCP", "MQTT-DoS-Connect"]
    return {
        "classes": classes,
        "train_level": "variant",
        "eval_levels": {
            "variant": {"names": classes, "matrix": np.eye(3).tolist()},
            "subtype": {"names": ["Benign", "TCP", "MQTT-Connect"], "matrix": np.eye(3).tolist()},
            "family": {"names": ["Benign", "DoS", "MQTT-Flood"], "matrix": np.eye(3).tolist()},
            "binary": {"names": ["Benign", "Attack"], "matrix": [[1.0, 0.0], [0.0, 1.0], [0.0, 1.0]]},
        },
        "features": ["frame_len", "is_tcp"],
        "top_features": ["lh_pair_share_min"],
        "model_name": "decision_tree",
        "config_hash": "test-hash",
    }


class SchemaTests(unittest.TestCase):
    def test_rejects_frame_with_no_model_features(self):
        with self.assertRaises(FeatureSchemaError):
            validate_input_frame(
                pd.DataFrame({"timestamp": [1.0], "packet_no": [1]}),
                expected_columns=CIC_COLUMNS,
                model_features=["frame_len", "is_tcp"],
            )

    def test_rejects_empty_rows(self):
        with self.assertRaises(FeatureSchemaError):
            validate_input_frame(
                pd.DataFrame(columns=["frame_len", "is_tcp"]),
                expected_columns=CIC_COLUMNS,
                model_features=["frame_len", "is_tcp"],
            )

    def test_aligns_when_some_model_features_exist(self):
        aligned = validate_input_frame(
            pd.DataFrame({"frame_len": [64.0], "extra": [1]}),
            expected_columns=["frame_len", "is_tcp"],
            model_features=["frame_len", "is_tcp"],
        )
        self.assertEqual(list(aligned.columns), ["frame_len", "is_tcp"])
        self.assertEqual(aligned.loc[0, "frame_len"], 64.0)
        self.assertTrue(pd.isna(aligned.loc[0, "is_tcp"]))


class IncidentMappingTests(unittest.TestCase):
    def test_keeps_variant_confidence_separate_from_attack_probability(self):
        probability = np.array([[0.1, 0.7, 0.2]])
        incident = incidents_from_proba(probability, _bundle())[0]
        self.assertEqual(incident["attack_variant"], "DoS-TCP")
        self.assertEqual(incident["attack_subtype"], "TCP")
        self.assertEqual(incident["attack_family"], "DoS")
        self.assertEqual(incident["attack_binary"], "Attack")
        self.assertAlmostEqual(incident["confidence"], 0.7)
        self.assertAlmostEqual(incident["attack_probability"], 0.9)
        self.assertNotEqual(incident["confidence"], incident["attack_probability"])
        self.assertEqual(incident["confidence_kind"], "calibrated")
        self.assertEqual(incident["model_version"], "test-hash")


class LiveBundleTests(unittest.TestCase):
    def test_bundle_scores_local_pcap_captures(self):
        if not BUNDLE_PATH.exists():
            self.skipTest("PCAP detector bundle is not in the workspace")
        adapter = MulticlassDetectorAdapter()
        info = adapter.info()
        self.assertTrue(info["loaded"])
        self.assertTrue(info["active_in_runtime"])
        self.assertEqual(info["model"], "decision_tree")
        self.assertEqual(info["class_count"], 13)
        self.assertEqual(info["feature_count"], 69)
        self.assertNotIn("timestamp", info["features"])
        self.assertNotIn("packet_no", info["features"])

        attack = ATTACK_CAPTURES["tcp-dos-tcp"]
        if not BENIGN_CAPTURE.exists() or not attack.exists():
            self.skipTest("PCAP test captures are not in the workspace")
        benign_window = adapter.score_pcap(BENIGN_CAPTURE, max_packets=1500)
        attack_window = adapter.score_pcap(attack, max_packets=1500)
        self.assertLess(benign_window.window_mean_attack_probability, 0.5)
        self.assertGreater(attack_window.window_mean_attack_probability, 0.9)
        self.assertNotEqual(
            attack_window.chosen_variant_mean_confidence,
            attack_window.window_mean_attack_probability,
        )


class RouteIsolationTests(unittest.TestCase):
    def test_detector_info_routes_present(self):
        import ast

        src = (ROOT / "backend" / "app" / "main.py").read_text(encoding="utf-8")
        tree = ast.parse(src)
        functions = {
            node.name: ast.get_source_segment(src, node)
            for node in tree.body
            if isinstance(node, ast.AsyncFunctionDef)
        }
        self.assertIn("return get_detector().info()", functions["detector_info"])
        self.assertIn("multiclass_detector_info", functions)


class HttpRouteTests(unittest.TestCase):
    def setUp(self):
        keys = {"viewer": {"sha256": hashlib.sha256(b"viewer").hexdigest(), "role": "viewer"}}
        self.env = patch.dict(os.environ, {
            "IDS_API_KEYS_JSON": json.dumps(keys),
            "IDS_SESSION_SECRET": "test-only-session-signing-secret-32-characters",
            "IDS_AUTH_DEV_LOCALHOST": "false",
            "IDS_EMBEDDED_WORKER": "false",
        })
        self.env.start()
        import app.main as main
        from app.auth import AuthManager
        from fastapi.testclient import TestClient

        self.auth = patch.object(main, "AUTH", AuthManager())
        self.auth.start()
        self.context = TestClient(main.app)
        self.client = self.context.__enter__()
        self.headers = {"Authorization": "Bearer viewer"}

    def tearDown(self):
        self.context.__exit__(None, None, None)
        self.auth.stop()
        self.env.stop()

    def test_detector_info_reports_pcap_decision_tree_bundle(self):
        response = self.client.get("/api/detector/info", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertTrue(body["loaded"])
        self.assertEqual(body["model"], "decision_tree")
        self.assertEqual(body["feature_count"], 69)
        self.assertEqual(body["class_count"], 13)

    def test_multiclass_info_is_loaded_and_active_by_default(self):
        response = self.client.get("/api/detector/multiclass/info", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertTrue(body["loaded"])
        self.assertTrue(body["active_in_runtime"])
        self.assertEqual(body["model"], "decision_tree")
        self.assertEqual(body["class_count"], 13)
        self.assertEqual(body["feature_count"], 69)

    def test_multiclass_info_separates_declared_from_verified(self):
        """The card must not read as a validated 13-class detector."""
        response = self.client.get("/api/detector/multiclass/info", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(len(body["declared_classes"]), 13)
        self.assertLessEqual(body["verified_class_count"], 13)
        summary = body["verification"]["summary"]
        self.assertEqual(summary["declared"], 13)
        self.assertEqual(summary["unevaluated"] + summary["verified"] + summary["not_separable"], 13)
        standard = body["verification"]["standard"]
        for key in ("min_support", "min_recall", "min_precision"):
            self.assertIn(key, standard)

    @requires_captures("benign")
    def test_multiclass_sample_scores_benign_pcap(self):
        response = self.client.get("/api/detector/multiclass/sample?capture=benign&rows=16", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["rows"], 16)
        self.assertEqual(len(body["incidents"]), 16)

    def test_multiclass_info_reports_legacy_fallback_when_requested(self):
        with patch.dict(os.environ, {"IDS_DETECTOR": "legacy"}):
            response = self.client.get("/api/detector/multiclass/info", headers=self.headers)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertFalse(response.json()["active_in_runtime"])


class DetectorModeTests(unittest.TestCase):
    def test_default_mode_is_pcap(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("IDS_DETECTOR", None)
            self.assertEqual(DEFAULT_DETECTOR_MODE, "pcap")
            self.assertEqual(detector_mode(), "pcap")

    def test_mode_aliases_resolve_cleanly(self):
        with patch.dict(os.environ, {"IDS_DETECTOR": "legacy"}):
            self.assertEqual(detector_mode(), "legacy")
        with patch.dict(os.environ, {"IDS_DETECTOR": "multiclass"}):
            self.assertEqual(detector_mode(), "pcap")

    def test_manifest_hashes_detector_run_2_bundle_by_default(self):
        from app.manifest import freeze

        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("IDS_DETECTOR", None)
            multi = freeze({"source_mode": "capture_replay", "scenario": "low"}, [])
            self.assertEqual(multi["public_config"]["detector"], "pcap")
            self.assertIn("detector_bundle.joblib", multi["model_artifacts"])
            self.assertIn("detector_model.pipeline.joblib", multi["model_artifacts"])
            self.assertNotEqual(multi["model_artifacts"]["detector_bundle.joblib"], "missing")

    @requires_captures("benign", "tcp-dos-tcp")
    def test_capture_replay_keeps_unknown_source_cardinality(self):
        if not BUNDLE_PATH.exists():
            self.skipTest("PCAP bundle is not in the workspace")
        with patch.dict(os.environ, {"IDS_DETECTOR": "pcap"}):
            from app.incidents import build_event, detector_artifact, replay_scenario

            windows, trigger = replay_scenario("low")
            self.assertIsNotNone(trigger)
            self.assertTrue(trigger.is_detection)
            event = build_event("low", trigger)
            self.assertEqual(event.connection_fanout, 0)
            self.assertEqual(event.confidence_kind, "calibrated")
            self.assertEqual(event.attack_variant, "DoS-TCP")
            self.assertNotEqual(event.confidence, event.anomaly_score)
            artifact = detector_artifact(trigger, event)
            self.assertEqual(artifact["active_detector"], "pcap")
            self.assertIn("attacker count", " ".join(artifact["not_derivable_from_capture"]))


if __name__ == "__main__":
    unittest.main()
