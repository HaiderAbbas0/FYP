"""Tests for the test-PCAP simulation features (no real captures needed).

Covers the PCAP catalog (labels, safe lookup, preview), folder resolution, the
run API's pcap_file validation, the trigger-window statistics handed to the
specialists, zero-baseline TCP-flag reporting, trusted local origins and .env
encoding detection. Small synthetic captures are written with dpkt into a
temporary folder.
"""

from __future__ import annotations

import hashlib
import json
import os
import socket
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import dpkt

from app import pcap_catalog
from app.detector import WindowResult

VICTIM = "192.168.137.250"


def _write_pcap(path: Path, sources: list[str], n: int = 300, syn: bool = True) -> None:
    with path.open("wb") as fh:
        writer = dpkt.pcap.Writer(fh, linktype=1)
        t = 1_693_000_000.0
        for k in range(n):
            tcp = dpkt.tcp.TCP(sport=40000 + k % 500, dport=1883,
                               flags=dpkt.tcp.TH_SYN if syn else dpkt.tcp.TH_ACK, win=512)
            ip = dpkt.ip.IP(src=socket.inet_aton(sources[k % len(sources)]), dst=socket.inet_aton(VICTIM),
                            p=6, ttl=64, data=tcp)
            ip.len = len(ip)
            eth = dpkt.ethernet.Ethernet(src=b"\x01" * 6, dst=b"\x02" * 6, type=dpkt.ethernet.ETH_TYPE_IP, data=ip)
            writer.writepkt(bytes(eth), ts=t)
            t += 0.0001


class LabelTests(unittest.TestCase):
    """Ground truth comes from the file name, with the notebook's LABEL_RULES."""

    CASES = {
        "Benign_test.pcap": ("Benign", "Benign", "Benign"),
        "TCP_IP-DoS-SYN_test.pcap": ("DoS-SYN", "SYN", "DoS"),
        "TCP_IP-DoS-TCP_test.pcap": ("DoS-TCP", "TCP", "DoS"),
        "TCP_IP-DoS-UDP_test.pcap": ("DoS-UDP", "UDP", "DoS"),
        "TCP_IP-DoS-ICMP_test.pcap": ("DoS-ICMP", "ICMP", "DoS"),
        "TCP_IP-DDoS-SYN_test.pcap": ("DDoS-SYN", "SYN", "DDoS"),
        "TCP_IP-DDoS-TCP_test.pcap": ("DDoS-TCP", "TCP", "DDoS"),
        "TCP_IP-DDoS-UDP1_test.pcap": ("DDoS-UDP", "UDP", "DDoS"),
        "TCP_IP-DDoS-ICMP2_test.pcap": ("DDoS-ICMP", "ICMP", "DDoS"),
        "MQTT-DoS-Connect_Flood_test.pcap": ("MQTT-DoS-Connect", "MQTT-Connect", "MQTT-Flood"),
        "MQTT-DoS-Publish_Flood_test.pcap": ("MQTT-DoS-Publish", "MQTT-Publish", "MQTT-Flood"),
        "MQTT-DDoS-Connect_Flood_test.pcap": ("MQTT-DDoS-Connect", "MQTT-Connect", "MQTT-Flood"),
        "MQTT-DDoS-Publish_Flood_test.pcap": ("MQTT-DDoS-Publish", "MQTT-Publish", "MQTT-Flood"),
    }

    def test_every_cic_iomt_test_capture_name_is_labelled(self):
        for name, (variant, subtype, family) in self.CASES.items():
            with self.subTest(name=name):
                label = pcap_catalog.parse_label(name)
                self.assertTrue(label["in_scope"])
                self.assertEqual((label["variant"], label["subtype"], label["family"]), (variant, subtype, family))
                self.assertEqual(label["split"], "test")
                self.assertEqual(label["binary"], "Benign" if variant == "Benign" else "Attack")

    def test_out_of_scope_and_unknown_names_are_not_labelled(self):
        self.assertFalse(pcap_catalog.parse_label("Recon-Port_Scan_test.pcap")["in_scope"])
        self.assertFalse(pcap_catalog.parse_label("ARP_Spoofing_test.pcap")["in_scope"])
        self.assertFalse(pcap_catalog.parse_label("my_capture.pcap")["in_scope"])


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        _write_pcap(self.dir / "Benign_test.pcap", ["192.168.137.48"], syn=False)
        _write_pcap(self.dir / "TCP_IP-DDoS-SYN_test.pcap", ["192.168.137.37", "192.168.137.48", "192.168.137.212"])
        (self.dir / "notes.txt").write_text("not a capture")
        self.env = patch.dict(os.environ, {"IDS_PCAP_DIR": str(self.dir)})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def test_folder_listing_shows_only_captures_with_labels(self):
        cat = pcap_catalog.list_pcaps()
        self.assertEqual(Path(cat["dir"]), self.dir.resolve())
        self.assertTrue(cat["benign_available"])
        self.assertEqual(cat["benign_file"], "Benign_test.pcap")
        names = [f["name"] for f in cat["files"]]
        self.assertEqual(sorted(names), ["Benign_test.pcap", "TCP_IP-DDoS-SYN_test.pcap"])
        ddos = next(f for f in cat["files"] if f["name"].startswith("TCP_IP"))
        self.assertEqual(ddos["label"]["variant"], "DDoS-SYN")
        self.assertFalse(ddos["is_benign"])

    def test_resolve_rejects_paths_outside_the_folder(self):
        for bad in ("../secret.pcap", "..\\secret.pcap", "/etc/passwd", ".hidden.pcap", "sub/x.pcap"):
            with self.subTest(name=bad), self.assertRaises(ValueError):
                pcap_catalog.resolve(bad)
        with self.assertRaises(ValueError):
            pcap_catalog.resolve("notes.txt")
        with self.assertRaises(FileNotFoundError):
            pcap_catalog.resolve("TCP_IP-DoS-UDP_test.pcap")

    def test_peek_reports_victim_sources_and_protocols_from_the_file(self):
        peek = pcap_catalog.peek("TCP_IP-DDoS-SYN_test.pcap", packets=200)
        self.assertEqual(peek["packets_read"], 200)
        self.assertEqual(peek["victim_ip"], VICTIM)
        self.assertEqual(peek["victim_share"], 1.0)
        self.assertEqual(peek["distinct_sources_to_victim"], 3)
        self.assertEqual(peek["protocols"], {"TCP": 200})
        self.assertEqual(peek["tcp_syn_only_packets"], 200)
        self.assertEqual(peek["label"]["variant"], "DDoS-SYN")
        self.assertGreater(peek["packets_per_sec"], 0)


class FolderResolutionTests(unittest.TestCase):
    def test_env_override_wins(self):
        with patch.dict(os.environ, {"IDS_PCAP_DIR": "/tmp/some-folder"}):
            self.assertEqual(pcap_catalog.pcap_dir(), Path("/tmp/some-folder").resolve())

    def test_first_folder_with_captures_is_used(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b, tempfile.TemporaryDirectory() as c:
            empty, legacy, fixtures = Path(a), Path(b), Path(c)
            _write_pcap(fixtures / "Benign_test.pcap", ["10.0.0.1"], n=5)
            env = {k: v for k, v in os.environ.items() if k != "IDS_PCAP_DIR"}
            with patch.dict(os.environ, env, clear=True), \
                    patch.object(pcap_catalog, "DEFAULT_PCAP_DIR", empty), \
                    patch.object(pcap_catalog, "LEGACY_PCAP_DIR", legacy), \
                    patch.object(pcap_catalog, "FIXTURE_PCAP_DIR", fixtures):
                self.assertEqual(pcap_catalog.pcap_dir(), fixtures)
                _write_pcap(empty / "Benign_test.pcap", ["10.0.0.1"], n=5)
                self.assertEqual(pcap_catalog.pcap_dir(), empty)


class RunRequestValidationTests(unittest.TestCase):
    def setUp(self):
        keys = {"op": {"sha256": hashlib.sha256(b"op").hexdigest(), "role": "operator"}}
        self.tmp = tempfile.TemporaryDirectory()
        _write_pcap(Path(self.tmp.name) / "TCP_IP-DDoS-SYN_test.pcap", ["10.0.0.1"], n=20)
        self.env = patch.dict(os.environ, {
            "IDS_API_KEYS_JSON": json.dumps(keys),
            "IDS_SESSION_SECRET": "test-only-session-signing-secret-32-characters",
            "IDS_AUTH_DEV_LOCALHOST": "false",
            "IDS_EMBEDDED_WORKER": "false",
            "IDS_PCAP_DIR": self.tmp.name,
        })
        self.env.start()
        import app.main as main
        from app.auth import AuthManager
        from fastapi.testclient import TestClient

        self.auth = patch.object(main, "AUTH", AuthManager())
        self.auth.start()
        self.context = TestClient(main.app)
        self.client = self.context.__enter__()
        self.headers = {"Authorization": "Bearer op"}

    def tearDown(self):
        self.context.__exit__(None, None, None)
        self.auth.stop()
        self.env.stop()
        self.tmp.cleanup()

    def _post(self, body):
        return self.client.post("/api/runs", headers=self.headers, json={"scenario": "medium", **body})

    def test_pcap_file_requires_capture_replay(self):
        r = self._post({"source_mode": "fixture", "pcap_file": "TCP_IP-DDoS-SYN_test.pcap"})
        self.assertEqual(r.status_code, 422, r.text)

    def test_unknown_or_unsafe_pcap_file_is_rejected(self):
        for name in ("missing_test.pcap", "../../etc/passwd"):
            with self.subTest(name=name):
                r = self._post({"source_mode": "capture_replay", "pcap_file": name})
                self.assertEqual(r.status_code, 422, r.text)

    def test_missing_benign_baseline_is_reported(self):
        r = self._post({"source_mode": "capture_replay", "pcap_file": "TCP_IP-DDoS-SYN_test.pcap"})
        self.assertEqual(r.status_code, 422, r.text)
        self.assertIn("Benign_test.pcap", r.json()["detail"])

    def test_pcaps_endpoints_list_and_peek(self):
        listing = self.client.get("/api/pcaps", headers=self.headers)
        self.assertEqual(listing.status_code, 200, listing.text)
        self.assertEqual([f["name"] for f in listing.json()["files"]], ["TCP_IP-DDoS-SYN_test.pcap"])
        peek = self.client.get("/api/pcaps/TCP_IP-DDoS-SYN_test.pcap/peek?packets=50", headers=self.headers)
        self.assertEqual(peek.status_code, 200, peek.text)
        self.assertEqual(peek.json()["packets_read"], 20)
        self.assertEqual(self.client.get("/api/pcaps/nope.pcap/peek", headers=self.headers).status_code, 404)


class TriggerWindowStatsTests(unittest.TestCase):
    """Specialists must analyse the window that fired, not the benign lead-in."""

    @staticmethod
    def _window(i, rate):
        return WindowResult(i, float(i), 500, 0, 0, 0, 0.0, 0.0, i >= 2,
                            stats={"Rate": {"mean": rate, "max": rate, "baseline_mean": 8000.0,
                                            "ratio_vs_baseline": round(rate / 8000.0, 3)}})

    def test_trigger_window_is_selected_over_benign_baseline(self):
        from agents.controller.agent import trigger_window_stats

        windows = [self._window(0, 8000.0), self._window(1, 8010.0), self._window(2, 40000.0)]
        stats = trigger_window_stats(windows, SimpleNamespace(window_index=2), {})
        self.assertEqual(stats["Rate"]["ratio_vs_baseline"], 5.0)

    def test_falls_back_to_detector_evidence_then_any_window(self):
        from agents.controller.agent import trigger_window_stats

        evidence = {"window_flow_statistics": {"Rate": {"mean": 1.0}}}
        self.assertEqual(trigger_window_stats([], SimpleNamespace(window_index=4), evidence), evidence["window_flow_statistics"])
        only = [self._window(3, 16000.0)]
        self.assertEqual(trigger_window_stats(only, SimpleNamespace(window_index=None), None)["Rate"]["mean"], 16000.0)
        self.assertEqual(trigger_window_stats(None, SimpleNamespace(window_index=1), None), {})


class ZeroBaselineFlagTests(unittest.TestCase):
    """A ratio against a zero baseline is unknown, never 'normal'."""

    def test_new_flag_activity_is_reported(self):
        from agents.investigator.specialists.common import FAMILY_CONNECTION, _connection_state_summary

        stats = {c: {"baseline_mean": 0, "max": 1, "mean": m, "ratio_vs_baseline": None}
                 for c, m in (("syn_count", 0.202), ("rst_count", 0.204), ("fin_count", 0.218))}
        text = _connection_state_summary(FAMILY_CONNECTION, None, stats)
        self.assertNotIn("within normal range", text)
        for part in ("SYN in 20.2%", "RST in 20.4%", "FIN in 21.8%"):
            self.assertIn(part, text)

    def test_quiet_counters_stay_normal(self):
        from agents.investigator.specialists.common import _connection_state_summary

        stats = {c: {"baseline_mean": 0, "max": 0, "mean": 0, "ratio_vs_baseline": None}
                 for c in ("syn_count", "rst_count", "fin_count")}
        self.assertEqual(_connection_state_summary("bandwidth", None, stats),
                         "Connection-state counters are within normal range for this device.")
        self.assertEqual(_connection_state_summary("bandwidth", None),
                         "Connection-state counters are within normal range for this device.")


class TrustedOriginTests(unittest.TestCase):
    def test_local_frontends_stay_trusted_when_env_lists_other_origins(self):
        from app.auth import AuthManager

        env = {"IDS_AUTH_TRUSTED_ORIGINS_JSON": '["http://localhost:8443","http://localhost:5173"]'}
        with patch.dict(os.environ, env):
            origins = AuthManager().origins
        for origin in ("http://localhost:5178", "http://127.0.0.1:5178", "http://localhost:8443"):
            self.assertIn(origin, origins)
        self.assertNotIn("http://evil.example", origins)

    def test_extra_origins_are_added(self):
        from app.auth import AuthManager

        with patch.dict(os.environ, {"IDS_AUTH_TRUSTED_ORIGINS_JSON": '["http://192.168.1.20:5178/"]'}):
            self.assertIn("http://192.168.1.20:5178", AuthManager().origins)


class EnvEncodingTests(unittest.TestCase):
    def test_bom_detection(self):
        from app.config import env_file_encoding

        body = "GROQ_API_KEYS=gsk_test\r\n"
        with tempfile.TemporaryDirectory() as d:
            for encoding, expected in (("utf-16", "utf-16"), ("utf-8-sig", "utf-8-sig"), ("utf-8", "utf-8")):
                path = Path(d) / f"{encoding}.env"
                path.write_bytes(body.encode(encoding))
                with self.subTest(encoding=encoding):
                    self.assertEqual(env_file_encoding(path), expected)
                    self.assertEqual(path.read_text(encoding=expected).strip(), body.strip())


if __name__ == "__main__":
    unittest.main()
