"""Test-PCAP catalog for the Simulation page.

Every capture dropped into the test folder (default ``<repo>/data/test``) becomes
selectable in the dashboard. Nothing here is synthetic:

* the ground-truth label comes from the capture file name, using exactly the
  rules of the training notebook (``FYP_IoMT_PCAP_Detector.ipynb`` §4,
  ``LABEL_RULES``) - CICIoMT2024 PCAPs carry no label field;
* ``peek`` reads the first packets of the real file and reports the observed
  victim IP, attacking sources, protocol mix and packet rate.

Folder resolution (first match wins):

1. ``IDS_PCAP_DIR`` (absolute path), if set;
2. ``data/test`` if it holds any capture;
3. the older ``data/pcap_test`` if it holds any capture;
4. ``backend/tests/fixtures/pcap`` if it holds any capture (trimmed real
   captures made by scripts/make_test_fixtures.py, used by CI);
5. otherwise ``data/test`` (empty; the dashboard explains what to add).
"""

from __future__ import annotations

import os
import re
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PCAP_DIR = _PROJECT_ROOT / "data" / "test"
LEGACY_PCAP_DIR = _PROJECT_ROOT / "data" / "pcap_test"
FIXTURE_PCAP_DIR = _PROJECT_ROOT / "backend" / "tests" / "fixtures" / "pcap"
CAPTURE_EXT = (".pcap", ".pcapng", ".cap")

# (filename regex, variant, subtype, family) - copied from the notebook, same order.
LABEL_RULES: list[tuple[str, str, str, str]] = [
    (r"^benign", "Benign", "Benign", "Benign"),
    (r"^tcp_ip-dos-syn", "DoS-SYN", "SYN", "DoS"),
    (r"^tcp_ip-dos-tcp", "DoS-TCP", "TCP", "DoS"),
    (r"^tcp_ip-dos-udp", "DoS-UDP", "UDP", "DoS"),
    (r"^tcp_ip-dos-icmp", "DoS-ICMP", "ICMP", "DoS"),
    (r"^tcp_ip-ddos-syn", "DDoS-SYN", "SYN", "DDoS"),
    (r"^tcp_ip-ddos-tcp", "DDoS-TCP", "TCP", "DDoS"),
    (r"^tcp_ip-ddos-udp", "DDoS-UDP", "UDP", "DDoS"),
    (r"^tcp_ip-ddos-icmp", "DDoS-ICMP", "ICMP", "DDoS"),
    (r"^mqtt-dos-connect", "MQTT-DoS-Connect", "MQTT-Connect", "MQTT-Flood"),
    (r"^mqtt-dos-publish", "MQTT-DoS-Publish", "MQTT-Publish", "MQTT-Flood"),
    (r"^mqtt-ddos-connect", "MQTT-DDoS-Connect", "MQTT-Connect", "MQTT-Flood"),
    (r"^mqtt-ddos-publish", "MQTT-DDoS-Publish", "MQTT-Publish", "MQTT-Flood"),
]
OUT_OF_SCOPE_RULES = [
    (r"recon|ping_sweep|port_scan|os_scan|vulnerability", "Recon - excluded (Dataset Strategy 5.2)"),
    (r"(^|[_-])arp", "ARP spoofing - excluded (5.2)"),
    (r"malformed", "MQTT malformed data - excluded (5.2)"),
    (r"bluetooth|(^|[_/-])ble([_/.-]|$)", "BLE - optional extension, excluded (5.2)"),
]


def _has_captures(folder: Path) -> bool:
    try:
        return folder.is_dir() and any(
            p.suffix.lower() in CAPTURE_EXT and p.is_file() for p in folder.iterdir()
        )
    except OSError:
        return False


def pcap_dir() -> Path:
    """Folder that holds the test captures (resolved on every call)."""
    env = os.getenv("IDS_PCAP_DIR", "").strip()
    if env:
        return Path(env).expanduser().resolve()
    for folder in (DEFAULT_PCAP_DIR, LEGACY_PCAP_DIR, FIXTURE_PCAP_DIR):
        if _has_captures(folder):
            return folder
    return DEFAULT_PCAP_DIR


def parse_label(name: str) -> dict[str, Any]:
    """Ground-truth label from the capture file name (notebook rules)."""
    low = name.lower()
    for pat, reason in OUT_OF_SCOPE_RULES:
        if re.search(pat, low):
            return {"in_scope": False, "reason": reason}
    split = None
    m = re.search(r"(train|test)(?=\.(pcapng|pcap|cap)$)", low)
    if m:
        split = m.group(1)
    for pat, variant, subtype, family in LABEL_RULES:
        if re.search(pat, low):
            return {
                "in_scope": True,
                "variant": variant,
                "subtype": subtype,
                "family": family,
                "binary": "Benign" if variant == "Benign" else "Attack",
                "split": split,
            }
    return {"in_scope": False, "reason": "file name does not match any CICIoMT2024 label rule"}


def _is_capture(p: Path) -> bool:
    return p.is_file() and p.suffix.lower() in CAPTURE_EXT and not p.name.startswith(".")


def list_pcaps() -> dict[str, Any]:
    folder = pcap_dir()
    files: list[dict[str, Any]] = []
    if folder.exists():
        for p in sorted(folder.iterdir(), key=lambda x: x.name.lower()):
            if not _is_capture(p):
                continue
            st = p.stat()
            label = parse_label(p.name)
            files.append({
                "name": p.name,
                "size_bytes": st.st_size,
                "modified_epoch": round(st.st_mtime, 3),
                "label": label,
                "is_benign": label.get("variant") == "Benign",
            })
    benign = benign_path()
    return {
        "dir": str(folder),
        "dir_exists": folder.exists(),
        "benign_file": benign.name if benign else None,
        "benign_available": benign is not None,
        "files": files,
    }


def resolve(name: str) -> Path:
    """Safe lookup: a bare file name inside the test folder only."""
    if not name or name != Path(name).name or name.startswith("."):
        raise ValueError("pcap_file must be a bare file name from the test folder")
    path = pcap_dir() / name
    if path.suffix.lower() not in CAPTURE_EXT:
        raise ValueError(f"unsupported capture extension: {path.suffix}")
    if not path.is_file():
        raise FileNotFoundError(f"PCAP not found in test folder: {name}")
    return path


def benign_path() -> Path | None:
    """Benign capture used for the pre-attack baseline windows."""
    folder = pcap_dir()
    preferred = folder / "Benign_test.pcap"
    if preferred.is_file():
        return preferred
    if folder.exists():
        for p in sorted(folder.iterdir(), key=lambda x: x.name.lower()):
            if _is_capture(p) and parse_label(p.name).get("variant") == "Benign":
                return p
    return None


_PEEK_CACHE: dict[tuple[str, float, int], dict[str, Any]] = {}
_PEEK_LOCK = threading.Lock()
_L4 = {6: "TCP", 17: "UDP", 1: "ICMP", 58: "ICMPv6"}


def peek(name: str, packets: int = 2000) -> dict[str, Any]:
    """Read the first ``packets`` packets of a real capture and summarise them."""
    path = resolve(name)
    packets = max(50, min(int(packets), 50000))
    key = (str(path), path.stat().st_mtime, packets)
    with _PEEK_LOCK:
        if key in _PEEK_CACHE:
            return _PEEK_CACHE[key]

    from .detector import _rt  # runtime module shipped with the trained bundle

    t0 = time.perf_counter()
    src = _rt.PcapSource(str(path))
    records: list[tuple[float, int, bytes]] = []
    for rec in src.iter_all():
        records.append(rec)
        if len(records) >= packets:
            break
    read_ms = (time.perf_counter() - t0) * 1000
    raw = _rt.decode_records(records, src.linktype)

    dst_c: Counter[str] = Counter()
    src_c: Counter[str] = Counter()
    pair_c: Counter[tuple[str, str]] = Counter()
    for _ts, _ol, data in records:
        s, d = _rt.packet_addresses(data, src.linktype)
        if s and d and ":" not in s:  # IPv4/ARP addresses; MAC fallbacks contain ':'
            src_c[s] += 1
            dst_c[d] += 1
            pair_c[(s, d)] += 1

    proto: Counter[str] = Counter()
    if len(raw):
        l4 = raw["l4"].to_numpy()
        arp = raw["is_arp"].to_numpy()
        mqtt = (raw["mqtt_type"].to_numpy() >= 0)  # TCP payload on an MQTT port
        for i in range(len(raw)):
            if arp[i]:
                proto["ARP"] += 1
            elif l4[i] == 6 and mqtt[i]:
                proto["MQTT"] += 1
            else:
                proto[_L4.get(int(l4[i]), "Other")] += 1
    flags = raw["tcp_flags"].to_numpy() if len(raw) else []
    tcp_mask = raw["l4"].to_numpy() == 6 if len(raw) else []
    syn_only = int(sum(1 for f, t in zip(flags, tcp_mask) if t and (f & 0x02) and not (f & 0x10)))

    ts = [r[0] for r in records]
    duration = (max(ts) - min(ts)) if len(ts) > 1 else 0.0
    victim = dst_c.most_common(1)[0][0] if dst_c else None
    victim_inbound = Counter({s: n for (s, d), n in pair_c.items() if d == victim})
    total_bytes = int(sum(r[1] for r in records))

    result = {
        "name": path.name,
        "size_bytes": path.stat().st_size,
        "format": src.format,
        "linktype": src.linktype,
        "label": parse_label(path.name),
        "packets_read": len(records),
        "bytes_read": total_bytes,
        "read_ms": round(read_ms, 1),
        "first_packet_epoch": round(min(ts), 6) if ts else None,
        "duration_s": round(duration, 4),
        "packets_per_sec": round(len(records) / duration, 1) if duration > 0 else None,
        "victim_ip": victim,
        "victim_share": round(dst_c[victim] / max(1, sum(dst_c.values())), 4) if victim else None,
        "distinct_sources": len(src_c),
        "distinct_sources_to_victim": len(victim_inbound),
        "top_sources_to_victim": [{"ip": ip, "packets": n} for ip, n in victim_inbound.most_common(5)],
        "top_destinations": [{"ip": ip, "packets": n} for ip, n in dst_c.most_common(5)],
        "protocols": dict(proto.most_common()),
        "tcp_syn_only_packets": syn_only,
        "mean_frame_len": round(total_bytes / max(1, len(records)), 1),
    }
    with _PEEK_LOCK:
        if len(_PEEK_CACHE) > 64:
            _PEEK_CACHE.clear()
        _PEEK_CACHE[key] = result
    return result
