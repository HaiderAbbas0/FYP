"""Detector capture pointers and legacy path constants.

Points `ATTACK_CAPTURE` and `BENIGN_CAPTURE` at the active `data/pcap_test`
PCAP captures while retaining `DETECTOR_DIR` pointing at the archived legacy
artifacts folder for metadata compatibility.
"""

from __future__ import annotations

from pathlib import Path

_HERE = Path(__file__).resolve()
_PROJECT_ROOT = _HERE.parents[2]  # agents/detector/agent.py -> FYP root
PCAP_DIR = _PROJECT_ROOT / "data" / "pcap_test"

ATTACK_CAPTURE = PCAP_DIR / "TCP_IP-DoS-SYN_test.pcap"
BENIGN_CAPTURE = PCAP_DIR / "Benign_test.pcap"
DETECTOR_DIR = _HERE.parent / "artifacts" / "legacy"

__all__ = ["ATTACK_CAPTURE", "BENIGN_CAPTURE", "DETECTOR_DIR", "PCAP_DIR"]
