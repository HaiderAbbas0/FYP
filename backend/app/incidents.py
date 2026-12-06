"""Incident construction from real PCAP capture traffic.

Bridges the PCAP Detector Agent (backed by `Detector_Run_2` joblib models) to
the Planner: replays a capture timeline, finds the window where detection fires,
and turns that window into the structured `DetectorEvent` the agent chain
consumes.

The device registry lives here as testbed metadata (device criticality drives
the routing difference between scenarios and is not inferred by the model).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from .detector import (
    PCAP_TEST_DIR,
    ReplayProfile,
    WindowResult,
    detector_mode,
    get_detector,
)
from .pcap_catalog import resolve as resolve_pcap
from .schemas import DetectorEvent


@dataclass(frozen=True)
class Device:
    device_id: str
    name: str
    device_type: str
    criticality: str
    ip: str
    clinical_role: str


DEVICES = {
    "SN-02": Device("SN-02", "Sensor-02", "medical-sensor", "Low", "10.0.0.22",
                    "non-clinical lab test sensor"),
    "BR-01": Device("BR-01", "Broker-01", "mqtt-broker", "High", "10.0.0.5",
                    "MQTT transport for 40+ downstream devices"),
    "GW-01": Device("GW-01", "Gateway-01", "patient-monitor-gateway", "Critical", "10.0.0.10",
                    "continuous vitals telemetry for 14 beds"),
}


@dataclass(frozen=True)
class Scenario:
    key: str
    name: str
    blurb: str
    device_id: str
    src_ip: str
    profile: ReplayProfile
    attack_capture: str = "tcp-dos-syn"
    pcap_file: str | None = None  # PCAP capture under data/pcap_test to replay


# PCAP captures under data/pcap_test, keyed by scenario.
PCAP_SCENARIO_MAP = {
    "low": "TCP_IP-DoS-TCP_test.pcap",
    "medium": "TCP_IP-DDoS-TCP_test.pcap",
    "high": "TCP_IP-DoS-TCP_test.pcap",
    "mqtt-dos-connect": "MQTT-DoS-Connect_Flood_test.pcap",
    "mqtt-ddos-publish": "MQTT-DoS-Publish_Flood_test.pcap",
}

SCENARIOS: dict[str, Scenario] = {
    "low": Scenario(
        key="low",
        name="LOW · saturated TCP flood on a non-critical sensor",
        blurb=(
            "A fully saturated flood, so the detector is near-certain, and the target is a lab "
            "sensor with a validated near-identical prior case. The Planner takes the fast path: "
            "no specialists, no explanation, straight to a bounded response."
        ),
        device_id="SN-02",
        src_ip="10.0.0.61",
        profile=ReplayProfile(attack_ratio=1.0, seed=42),
        attack_capture="tcp-dos-tcp",
        pcap_file="TCP_IP-DoS-TCP_test.pcap",
    ),
    "medium": Scenario(
        key="medium",
        name="MEDIUM · TCP flood on the MQTT broker",
        blurb=(
            "Same attack family, but the target now carries transport for 40+ devices and the "
            "closest prior case ran against a different device class. The Planner reuses what "
            "still holds and re-investigates only the changed evidence."
        ),
        device_id="BR-01",
        src_ip="10.0.0.45",
        profile=ReplayProfile(attack_ratio=0.97, seed=7),
        attack_capture="tcp-ddos-tcp",
        pcap_file="TCP_IP-DDoS-TCP_test.pcap",
    ),
    "high": Scenario(
        key="high",
        name="HIGH · partially-contaminated flood on a patient-monitor gateway",
        blurb=(
            "The flood is mixed with legitimate telemetry, so the detector's real confidence "
            "drops below the fast-path floor - and the target is life-critical. Memory blocks "
            "the closest prior case because its action was recorded HARMFUL."
        ),
        device_id="GW-01",
        src_ip="10.0.0.77",
        profile=ReplayProfile(attack_ratio=0.85, seed=13),
        attack_capture="tcp-dos-tcp",
        pcap_file="TCP_IP-DoS-TCP_test.pcap",
    ),
    "mqtt-dos-connect": Scenario(
        key="mqtt-dos-connect",
        name="MQTT · DoS Connect flood on the MQTT broker",
        blurb=(
            "Scores MQTT-DoS-Connect_Flood_test.pcap with the joblib bundle; the trained "
            "detector labels MQTT-Connect flood packets directly."
        ),
        device_id="BR-01",
        src_ip="10.0.0.81",
        profile=ReplayProfile(attack_ratio=1.0, seed=21),
        attack_capture="mqtt-dos-connect",
        pcap_file="MQTT-DoS-Connect_Flood_test.pcap",
    ),
    "mqtt-ddos-publish": Scenario(
        key="mqtt-ddos-publish",
        name="MQTT · DDoS Publish flood on the MQTT broker",
        blurb=(
            "Scores MQTT-DoS-Publish_Flood_test.pcap with the joblib bundle; distinct from the "
            "TCP flood scenarios."
        ),
        device_id="BR-01",
        src_ip="10.0.0.82",
        profile=ReplayProfile(attack_ratio=1.0, seed=22),
        attack_capture="mqtt-dos-publish",
        pcap_file="MQTT-DoS-Publish_Flood_test.pcap",
    ),
}


def source_cardinality(event: DetectorEvent) -> str:
    """Derive source cardinality, or admit that we cannot.

    `connection_fanout == 0` means source cardinality is kept conservative/unknown
    by design so the Policy Gate refuses unverified single-source blocking.
    """
    n = event.connection_fanout
    if n <= 0:
        return "unknown"
    if n == 1:
        return "single"
    return "few" if n <= 8 else "distributed"


def scenario(key: str) -> Scenario:
    return SCENARIOS.get(key, SCENARIOS["medium"])


#: benign lead-in windows before the selected attack capture starts
BENIGN_LEAD_WINDOWS = 2
ATTACK_WINDOWS = 6


def replay_scenario(
    key: str,
    max_packets: int | None = None,
    pcap_file: str | None = None,
    trace: dict[str, Any] | None = None,
) -> tuple[list[WindowResult], WindowResult | None]:
    """Score a PCAP capture and return windows plus the triggering window.

    With ``pcap_file`` the user-selected capture from the test folder is replayed
    unmixed (attack_ratio 1.0, real packets only) after benign lead-in windows
    from Benign_test.pcap; ``max_packets`` sets how many of its packets are read.
    """
    scn = scenario(key)
    if pcap_file:
        pcap_path = resolve_pcap(pcap_file)
        budget = int(max_packets or 3000)
        profile = ReplayProfile(
            attack_ratio=1.0,
            seed=scn.profile.seed,
            window_seconds=scn.profile.window_seconds,
            rows_per_window=max(50, budget // ATTACK_WINDOWS),
            windows=BENIGN_LEAD_WINDOWS + ATTACK_WINDOWS,
            attack_start=BENIGN_LEAD_WINDOWS,
        )
        window_results = get_detector().replay_capture_profile(
            pcap_path, profile, max_packets=budget, trace=trace
        )
    else:
        pcap_path = PCAP_TEST_DIR / scn.pcap_file if scn.pcap_file else None
        if pcap_path is None or not pcap_path.exists():
            raise ValueError(f"no PCAP capture configured for scenario '{key}' (expected {scn.pcap_file})")
        window_results = get_detector().replay_capture_profile(
            pcap_path, scn.profile, max_packets=max_packets, trace=trace
        )
    trigger = next((w for w in window_results if w.is_detection), None)
    return window_results, trigger


def build_event(
    key: str,
    trigger: WindowResult,
    src_ip: str | None = None,
    dst_ip: str | None = None,
    packets_per_sec: float | None = None,
) -> DetectorEvent:
    """Turn the triggering window into the structured incident object.

    ``src_ip``/``dst_ip`` carry the addresses observed in a real capture (top
    attacking source and victim). Without them the testbed registry values are used.
    """
    scn = scenario(key)
    dev = DEVICES[scn.device_id]
    src_ip = src_ip or scn.src_ip
    dst_ip = dst_ip or dev.ip

    confidence = trigger.p_mean
    if packets_per_sec is None:
        packets_per_sec = trigger.rows / max(scn.profile.window_seconds, 1e-6)

    hierarchy = getattr(trigger, "hierarchy", None)
    if hierarchy:
        return DetectorEvent(
            incident_id=f"INC-{uuid.uuid4().hex[:6].upper()}",
            attack_family=str(hierarchy.get("attack_family") or "unknown"),
            attack_subtype=str(hierarchy.get("attack_subtype") or "unknown"),
            attack_variant=hierarchy.get("attack_variant"),
            confidence=round(float(hierarchy["chosen_variant_mean_confidence"]), 4),
            confidence_kind="calibrated",
            model_version=str(hierarchy.get("model_version") or "unknown"),
            feature_schema_version=str(hierarchy.get("feature_schema_version") or "unknown"),
            anomaly_score=round(float(hierarchy["window_mean_attack_probability"]), 4),
            device_id=dev.device_id,
            device_type=dev.device_type,
            device_criticality=dev.criticality,  # type: ignore[arg-type]
            src_ip=src_ip,
            dst_ip=dst_ip,
            packets_per_sec=round(packets_per_sec, 1),
            connection_fanout=0,
            top_features=[f["feature"] for f in trigger.top_features],
            detector_source="model",
            window_index=trigger.index,
            attack_flows=trigger.predicted_attack_rows,
            total_flows=trigger.rows,
        )

    return DetectorEvent(
        incident_id=f"INC-{uuid.uuid4().hex[:6].upper()}",
        attack_family="DoS",
        attack_subtype="TCP-flood",
        confidence=round(confidence, 4),
        anomaly_score=round(trigger.p_max, 4),
        device_id=dev.device_id,
        device_type=dev.device_type,
        device_criticality=dev.criticality,  # type: ignore[arg-type]
        src_ip=src_ip,
        dst_ip=dst_ip,
        packets_per_sec=round(packets_per_sec, 1),
        connection_fanout=0,
        top_features=[f["feature"] for f in trigger.top_features],
        detector_source="model",
        window_index=trigger.index,
        attack_flows=trigger.predicted_attack_rows,
        total_flows=trigger.rows,
    )


def detector_artifact(trigger: WindowResult, event: DetectorEvent) -> dict[str, Any]:
    """The evidence payload shown under the Detector node in the UI."""
    hierarchy = getattr(trigger, "hierarchy", None)
    if hierarchy:
        return {
            "source": "PCAP joblib bundle (Detector_Run_2, run_c53a51becb) over raw captures",
            "active_detector": detector_mode(),
            "window_index": trigger.index,
            "window_t_offset_s": trigger.t_offset_s,
            "flows_scored": trigger.rows,
            "flows_classified_attack": trigger.predicted_attack_rows,
            "mean_attack_probability": round(float(hierarchy["window_mean_attack_probability"]), 4),
            "window_mean_attack_probability": round(float(hierarchy["window_mean_attack_probability"]), 4),
            "max_attack_probability": round(float(hierarchy["window_max_attack_probability"]), 4),
            "chosen_variant_mean_confidence": round(float(hierarchy["chosen_variant_mean_confidence"]), 4),
            "variant_confidence": round(float(hierarchy["chosen_variant_mean_confidence"]), 4),
            "routing_confidence_field": "chosen_variant_mean_confidence",
            "predicted_label": hierarchy.get("attack_variant"),
            "attack_variant": hierarchy.get("attack_variant"),
            "attack_subtype": hierarchy.get("attack_subtype"),
            "attack_family": hierarchy.get("attack_family"),
            "attack_binary": hierarchy.get("attack_binary"),
            "model": hierarchy.get("model"),
            "model_version": hierarchy.get("model_version"),
            "feature_schema_version": hierarchy.get("feature_schema_version"),
            "top_features": trigger.top_features,
            "attribution_method": (
                "bundle top_features from training over causal PCAP features. "
                "Window-mean P(Attack) is kept separate from calibrated variant confidence."
            ),
            "sample_flow": trigger.sample_row,
            "window_flow_statistics": trigger.stats,
            "incident_object": event.model_dump(mode="json"),
            "not_derivable_from_capture": [
                "source / destination addresses (hashed only during feature computation)",
                "source cardinality (single vs distributed)",
                "attacker count — a DoS vs DDoS label is not evidence of source count",
                "device identity - supplied by the testbed registry",
            ],
        }
    return {
        "source": "PCAP joblib bundle (Detector_Run_2, run_c53a51becb) over raw captures",
        "active_detector": detector_mode(),
        "window_index": trigger.index,
        "window_t_offset_s": trigger.t_offset_s,
        "flows_scored": trigger.rows,
        "flows_classified_attack": trigger.predicted_attack_rows,
        "mean_attack_probability": round(trigger.p_mean, 4),
        "window_mean_attack_probability": round(trigger.p_mean, 4),
        "max_attack_probability": round(trigger.p_max, 4),
        "variant_confidence": None,
        "predicted_label": "TCP_Flood",
        "top_features": trigger.top_features,
        "attribution_method": "PCAP joblib bundle",
        "sample_flow": trigger.sample_row,
        "window_flow_statistics": trigger.stats,
        "incident_object": event.model_dump(mode="json"),
        "not_derivable_from_capture": [
            "source / destination addresses",
            "source cardinality (single vs distributed)",
            "device identity - supplied by the testbed registry",
        ],
    }
