"""Explicit incident sources. Fixtures contain synthetic evidence only."""
from __future__ import annotations

import hashlib
import json
import math
import random
from typing import Any

from .detector import WindowResult
from .incidents import DEVICES, SCENARIOS, build_event, detector_artifact, replay_scenario
from .pcap_catalog import parse_label, peek
from .schemas import DetectorEvent


def _prepare_test_pcap(request: Any, pcap_file: str) -> tuple[list[WindowResult], DetectorEvent | None, dict]:
    """Replay a real capture chosen on the Simulation page from the test folder."""
    budget = int(getattr(request, "max_packets", None) or 3000)
    trace: dict[str, Any] = {}
    windows, trigger = replay_scenario(request.scenario, max_packets=budget, pcap_file=pcap_file, trace=trace)
    observed = peek(pcap_file, packets=budget)
    top_src = (observed.get("top_sources_to_victim") or [{}])[0].get("ip")
    scn = SCENARIOS[request.scenario]
    dev = DEVICES[scn.device_id]
    truth = parse_label(pcap_file)
    ingest = {
        "capture": {
            "file": pcap_file,
            "size_bytes": observed.get("size_bytes"),
            "format": observed.get("format"),
            "linktype": observed.get("linktype"),
            "ground_truth_from_filename": truth,
        },
        "observed_traffic": {
            k: observed.get(k) for k in (
                "packets_read", "bytes_read", "duration_s", "packets_per_sec", "victim_ip", "victim_share",
                "distinct_sources", "distinct_sources_to_victim", "top_sources_to_victim", "top_destinations",
                "protocols", "tcp_syn_only_packets", "mean_frame_len", "first_packet_epoch",
            )
        },
        "preprocessing": trace,
        "target": {
            "device_id": dev.device_id,
            "role": dev.device_type,
            "criticality": dev.criticality,
            "clinical_role": dev.clinical_role,
            "ip_from_capture": observed.get("victim_ip"),
        },
    }
    if not trigger:
        return windows, None, {"source": "capture_replay", "detected": False, "ingest": ingest}
    event = build_event(request.scenario, trigger, src_ip=top_src, dst_ip=observed.get("victim_ip"),
                        packets_per_sec=observed.get("packets_per_sec"))
    artifact = detector_artifact(trigger, event)
    predicted = event.attack_variant
    artifact["ingest"] = ingest
    artifact["ground_truth"] = {
        "label_from_filename": truth.get("variant"),
        "predicted_variant": predicted,
        "variant_match": bool(predicted and truth.get("variant") == predicted),
        "family_match": bool(truth.get("family") and truth.get("family") == event.attack_family),
    }
    return windows, event, artifact


def prepare(request: Any) -> tuple[list[WindowResult], DetectorEvent | None, dict]:
    mode = request.source_mode
    if mode == "capture_replay":
        pcap_file = getattr(request, "pcap_file", None)
        if not pcap_file:
            windows, trigger = replay_scenario(request.scenario)
            event = build_event(request.scenario, trigger) if trigger else None
            return windows, event, detector_artifact(trigger, event) if trigger and event else {"source": mode, "detected": False}
        return _prepare_test_pcap(request, pcap_file)
    if mode == "live_lab":
        raw = getattr(request, "incident_detector", None)
        if raw is None:
            raise ValueError("live_lab requires an incident_detector event from the authenticated detector API")
        event = DetectorEvent.model_validate(raw)
        dev = DEVICES.get(event.device_id)
        if dev is None or (event.device_type, event.device_criticality, event.dst_ip) != (dev.device_type, dev.criticality, dev.ip):
            raise ValueError("detector device attribution does not match the trusted registry")
        if event.detector_source == "synthetic":
            raise ValueError("synthetic detector evidence cannot drive live_lab")
        if not 0 <= event.confidence <= 1 or not 0 <= event.anomaly_score <= 1:
            raise ValueError("detector probabilities must be in [0,1]")
        supplied = getattr(request, "window_stats", {}) or {}
        stats = {}
        for name, measurement in supplied.items():
            if name not in {"Rate", "Srate", "Drate", "Duration", "Header_Length", "IAT", "Number", "Tot size", "Tot sum", "Min", "Max", "AVG", "Std", "Magnitue", "Variance", "syn_count", "ack_count", "fin_count", "rst_count", "syn_flag_number", "ack_flag_number", "psh_flag_number", "rst_flag_number", "fin_flag_number", "TCP", "UDP", "ICMP", "ARP", "HTTP", "HTTPS", "DNS"}:
                raise ValueError(f"unsupported flow statistic: {name}")
            if not isinstance(measurement, dict) or not {"mean", "max", "baseline_mean", "ratio_vs_baseline"}.issubset(measurement):
                raise ValueError(f"incomplete flow statistic: {name}")
            for key, value in measurement.items():
                if key not in {"mean", "max", "baseline_mean", "ratio_vs_baseline"} or (value is None and key != "ratio_vs_baseline") or (value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value))):
                    raise ValueError(f"invalid flow statistic: {name}.{key}")
            stats[name] = measurement
        return [], event, {"source": "external authenticated detector event", "incident_object": event.model_dump(mode="json"), "window_flow_statistics": stats, "evidence_gaps": [] if stats else ["capture flow statistics not supplied"]}
    if mode != "fixture":
        raise ValueError(f"unsupported source mode: {mode}")
    seed = getattr(request, "fixture_seed", 42)
    rng = random.Random(seed)
    scn = SCENARIOS[request.scenario]
    windows = []
    for i in range(6):
        attack = i >= 2
        probability = round((0.96 if request.scenario != "high" else 0.86) + rng.uniform(-0.005, 0.005), 4) if attack else 0.01
        windows.append(WindowResult(i, float(i), 40, 40 if attack else 0, 0 if attack else 40, 40 if attack else 0, probability, min(1.0, probability + .02), attack))
    trigger = windows[2]
    event = build_event(request.scenario, trigger)
    event.detector_source = "synthetic"
    event.ts = 0
    event.incident_id = "FIX-" + hashlib.sha256(f"{request.scenario}:{seed}".encode()).hexdigest()[:12]
    # Fixtures deliberately expose their statistics; consumers must retain provenance.
    trigger.stats = {
        "Rate": {"mean": 1000., "max": 1200., "baseline_mean": 20., "ratio_vs_baseline": 50.},
        "Tot size": {"mean": 64., "max": 80., "baseline_mean": 256., "ratio_vs_baseline": .25},
        **{name: {"mean": value, "max": value, "baseline_mean": 1., "ratio_vs_baseline": value}
           for name, value in (("rst_count", 1.), ("syn_count", 100.), ("ack_count", 2.), ("fin_count", 1.))},
    }
    artifact = {"source": "synthetic seeded fixture; no trained detector or dataset", "synthetic": True, "fixture_seed": seed, "incident_object": event.model_dump(mode="json"), "window_flow_statistics": trigger.stats, "top_features": [], "not_derivable_from_capture": ["source cardinality", "attack suppression"]}
    artifact["fixture_hash"] = hashlib.sha256(json.dumps([w.to_json() for w in windows], sort_keys=True).encode()).hexdigest()
    return windows, event, artifact
