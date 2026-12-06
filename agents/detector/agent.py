"""Detector capture pointers and legacy path constants.

Points `ATTACK_CAPTURE` and `BENIGN_CAPTURE` at captures in the active test PCAP
folder (see `captures.py`) while retaining `DETECTOR_DIR` pointing at the archived legacy
artifacts folder for metadata compatibility.
"""

from __future__ import annotations

from pathlib import Path

_HERE = Path(__file__).resolve()
_PROJECT_ROOT = _HERE.parents[2]  # agents/detector/agent.py -> FYP root
from .captures import BENIGN_CAPTURE as _REGISTRY_BENIGN, PCAP_DIR  # single source of truth

ATTACK_CAPTURE = PCAP_DIR / "TCP_IP-DoS-SYN_test.pcap"
BENIGN_CAPTURE = _REGISTRY_BENIGN
DETECTOR_DIR = _HERE.parent / "artifacts" / "legacy"

__all__ = ["ATTACK_CAPTURE", "BENIGN_CAPTURE", "DETECTOR_DIR", "PCAP_DIR"]
