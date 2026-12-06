"""Capture registry and variant classes backed by the test PCAP folder.

The folder is resolved by `app.pcap_catalog.pcap_dir()`: `IDS_PCAP_DIR`, then
`data/test`, then the older `data/pcap_test`, then the trimmed CI fixtures in
`backend/tests/fixtures/pcap`.

The joblib detector (`Detector_Run_2/run_c53a51becb/models/detector_bundle.joblib`)
scores raw PCAP captures (not CSVs). Scenario routing lives in
`backend/app/incidents.py`; this module exposes the canonical PCAP paths and
the 13-class label space.
"""

from __future__ import annotations

from pathlib import Path

from app.pcap_catalog import pcap_dir as _pcap_dir

PCAP_DIR = _pcap_dir()

# Every PCAP capture in the test folder, keyed by scenario-friendly names.
ATTACK_CAPTURES = {
    "tcp-dos": PCAP_DIR / "TCP_IP-DoS-SYN_test.pcap",
    "tcp-ddos-syn": PCAP_DIR / "TCP_IP-DDoS-SYN_test.pcap",
    "tcp-ddos-tcp": PCAP_DIR / "TCP_IP-DDoS-TCP_test.pcap",
    "tcp-ddos-udp": PCAP_DIR / "TCP_IP-DDoS-UDP1_test.pcap",
    "tcp-ddos-udp2": PCAP_DIR / "TCP_IP-DDoS-UDP2_test.pcap",
    "tcp-ddos-icmp": PCAP_DIR / "TCP_IP-DDoS-ICMP1_test.pcap",
    "tcp-ddos-icmp2": PCAP_DIR / "TCP_IP-DDoS-ICMP2_test.pcap",
    "tcp-dos-syn": PCAP_DIR / "TCP_IP-DoS-SYN_test.pcap",
    "tcp-dos-tcp": PCAP_DIR / "TCP_IP-DoS-TCP_test.pcap",
    "tcp-dos-udp": PCAP_DIR / "TCP_IP-DoS-UDP_test.pcap",
    "tcp-dos-icmp": PCAP_DIR / "TCP_IP-DoS-ICMP_test.pcap",
    "mqtt-dos-connect": PCAP_DIR / "MQTT-DoS-Connect_Flood_test.pcap",
    "mqtt-dos-publish": PCAP_DIR / "MQTT-DoS-Publish_Flood_test.pcap",
    "mqtt-ddos-connect": PCAP_DIR / "MQTT-DDoS-Connect_Flood_test.pcap",
    "mqtt-ddos-publish": PCAP_DIR / "MQTT-DDoS-Publish_Flood_test.pcap",
}

BENIGN_CAPTURE = PCAP_DIR / "Benign_test.pcap"

# The 13 variant classes the trained joblib bundle emits.
VARIANT_CLASSES = [
    "Benign",
    "DoS-SYN",
    "DoS-TCP",
    "DoS-UDP",
    "DoS-ICMP",
    "DDoS-SYN",
    "DDoS-TCP",
    "DDoS-UDP",
    "DDoS-ICMP",
    "MQTT-DoS-Connect",
    "MQTT-DoS-Publish",
    "MQTT-DDoS-Connect",
    "MQTT-DDoS-Publish",
]

SAMPLE_CAPTURES = {
    "benign": BENIGN_CAPTURE,
    **ATTACK_CAPTURES,
}


def capture_for(key: str) -> Path:
    """Resolve a capture key to a path in the test PCAP folder."""
    if key == "benign":
        return BENIGN_CAPTURE
    return ATTACK_CAPTURES[key]


__all__ = [
    "ATTACK_CAPTURES",
    "BENIGN_CAPTURE",
    "VARIANT_CLASSES",
    "SAMPLE_CAPTURES",
    "capture_for",
    "PCAP_DIR",
]
