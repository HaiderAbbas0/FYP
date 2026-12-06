"""Make small, real test fixtures from the full CICIoMT2024 test captures.

The full captures are 0.3-1.4 GB each, too large for git, so GitHub Actions has
none and the capture-dependent backend tests are skipped there. This script
copies the first N packets of each capture (byte-for-byte, classic pcap) into
backend/tests/fixtures/pcap. Scenario replays read captures from the first
packet, so the trimmed files give the tests exactly the traffic they would get
from the full files. Commit that folder and CI runs the full test suite.

Usage, from the repository root (standard library only):

    python scripts/make_test_fixtures.py                 # from data/test
    python scripts/make_test_fixtures.py --src D:\\pcaps   # another folder
    python scripts/make_test_fixtures.py --packets 6000

Default 4,500 packets: a scenario replay reads 4,000 benign and 3,000 attack
packets (2 benign + 6 attack windows of 500).
"""

from __future__ import annotations

import argparse
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SRC = ROOT / "data" / "test"
DEFAULT_DST = ROOT / "backend" / "tests" / "fixtures" / "pcap"

# The capture names the backend registry and tests expect (agents/detector/captures.py).
EXPECTED = [
    "Benign_test.pcap",
    "TCP_IP-DoS-SYN_test.pcap",
    "TCP_IP-DoS-TCP_test.pcap",
    "TCP_IP-DoS-UDP_test.pcap",
    "TCP_IP-DoS-ICMP_test.pcap",
    "TCP_IP-DDoS-SYN_test.pcap",
    "TCP_IP-DDoS-TCP_test.pcap",
    "TCP_IP-DDoS-UDP1_test.pcap",
    "TCP_IP-DDoS-UDP2_test.pcap",
    "TCP_IP-DDoS-ICMP1_test.pcap",
    "TCP_IP-DDoS-ICMP2_test.pcap",
    "MQTT-DoS-Connect_Flood_test.pcap",
    "MQTT-DoS-Publish_Flood_test.pcap",
    "MQTT-DDoS-Connect_Flood_test.pcap",
    "MQTT-DDoS-Publish_Flood_test.pcap",
]

MAGIC = {
    b"\xd4\xc3\xb2\xa1": "<", b"\xa1\xb2\xc3\xd4": ">",   # microsecond
    b"\x4d\x3c\xb2\xa1": "<", b"\xa1\xb2\x3c\x4d": ">",   # nanosecond
}


def trim(src: Path, dst: Path, packets: int) -> int:
    """Copy the global header and the first `packets` records. Returns records written."""
    with src.open("rb") as fh:
        header = fh.read(24)
        if len(header) < 24 or header[:4] not in MAGIC:
            raise ValueError("not a classic pcap file (pcapng is not supported by this script)")
        endian = MAGIC[header[:4]]
        rec = struct.Struct(endian + "IIII")
        out = bytearray(header)
        written = 0
        while written < packets:
            rh = fh.read(16)
            if len(rh) < 16:
                break
            _sec, _frac, incl_len, _orig = rec.unpack(rh)
            data = fh.read(incl_len)
            if len(data) < incl_len:
                break
            out += rh + data
            written += 1
    dst.write_bytes(bytes(out))
    return written


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", type=Path, default=DEFAULT_SRC, help="folder with the full test captures")
    ap.add_argument("--dst", type=Path, default=DEFAULT_DST, help="fixture output folder")
    ap.add_argument("--packets", type=int, default=4500, help="packets to keep per capture")
    args = ap.parse_args()

    args.dst.mkdir(parents=True, exist_ok=True)
    missing, total = [], 0
    for name in EXPECTED:
        src = args.src / name
        if not src.is_file():
            missing.append(name)
            continue
        n = trim(src, args.dst / name, args.packets)
        size = (args.dst / name).stat().st_size
        total += size
        print(f"  {name:40s} {n:6d} packets  {size / 1e6:6.2f} MB")
    print(f"\nwrote {len(EXPECTED) - len(missing)} fixtures, {total / 1e6:.1f} MB total -> {args.dst}")
    if missing:
        print("missing from source folder (tests needing them will be skipped):")
        for name in missing:
            print(f"  - {name}")
    return 0 if len(missing) < len(EXPECTED) else 1


if __name__ == "__main__":
    sys.exit(main())
