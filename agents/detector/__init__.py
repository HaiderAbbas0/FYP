"""Compatibility shim: re-exports the PCAP detector from backend.app.detector.

The specialist agents and controller import from `agents.detector.confidence`;
this package exports `event_confidence_fields`, `detector_window_log`, and
`window_stream_payload` backed by the trained joblib bundle in
`agents/Detector_Run_2/run_c53a51becb/models/`.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

# Make backend importable as `app` from the agents package.
_HERE = Path(__file__).resolve()
_PROJECT_ROOT = _HERE.parents[2]  # agents/detector/__init__.py -> FYP root
_BACKEND = _PROJECT_ROOT / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from app.detector import (  # noqa: E402
    DETECTOR_BUNDLE_PATH,
    PCAP_TEST_DIR,
    DetectorUnavailable,
    FeatureSchemaError,
    PCAPDetector,
    ReplayProfile,
    WindowResult,
    detector_mode,
    get_detector,
    multiclass_runtime_status,
    window_stream_payload,
)


def _field(event: Any, name: str, default: Any = None) -> Any:
    if isinstance(event, dict):
        return event.get(name, default)
    return getattr(event, name, default)


def event_confidence_fields(event: Any) -> dict[str, Any]:
    """Confidence fields read off a DetectorEvent (or dict) for specialist narratives."""
    variant = _field(event, "attack_variant")
    binary = _field(event, "attack_binary")
    if binary is None:
        family = _field(event, "attack_family")
        binary = "Benign" if (variant == "Benign" or family == "Benign") else "Attack"
    return {
        "confidence": float(_field(event, "confidence", 0.0) or 0.0),
        "confidence_kind": _field(event, "confidence_kind", "unknown"),
        "anomaly_score": float(_field(event, "anomaly_score", 0.0) or 0.0),
        "attack_variant": variant,
        "attack_family": _field(event, "attack_family"),
        "attack_subtype": _field(event, "attack_subtype"),
        "attack_binary": binary,
        "model_version": _field(event, "model_version", "unknown"),
        "feature_schema_version": _field(event, "feature_schema_version", "unknown"),
        "detector_source": _field(event, "detector_source", "model"),
        "window_index": _field(event, "window_index"),
    }


def detector_window_log(window: Any, detection: bool = True) -> str:
    """One-line log message for a scored detection window."""
    kind = "DETECTION" if detection else "window"
    if isinstance(window, dict):
        variant = window.get("attack_variant") or "?"
        p_mean = window.get("p_mean")
        idx = window.get("index")
        rows = window.get("rows")
        pred_atk = window.get("predicted_attack_rows")
    else:
        variant = getattr(window, "attack_variant", None) or "?"
        p_mean = getattr(window, "p_mean", None)
        idx = getattr(window, "index", None)
        rows = getattr(window, "rows", None)
        pred_atk = getattr(window, "predicted_attack_rows", None)
    prefix = f"[{kind}]" if idx is None else f"[{kind} w{idx}]"
    parts = [prefix, f"variant={variant}"]
    if p_mean is not None:
        parts.append(f"p_mean={float(p_mean):.3f}")
    if pred_atk is not None and rows is not None:
        parts.append(f"attack_pkts={pred_atk}/{rows}")
    return " ".join(parts)


__all__ = [
    "PCAPDetector",
    "ReplayProfile",
    "WindowResult",
    "get_detector",
    "detector_mode",
    "multiclass_runtime_status",
    "DetectorUnavailable",
    "FeatureSchemaError",
    "window_stream_payload",
    "event_confidence_fields",
    "detector_window_log",
    "DETECTOR_BUNDLE_PATH",
    "PCAP_TEST_DIR",
]
