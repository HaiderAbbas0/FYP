"""Compatibility adapter presenting the PCAP joblib detector cleanly.

Backed by `agents/Detector_Run_2/run_c53a51becb/models/detector_bundle.joblib`
and `backend/app/detector.py`.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

_HERE = Path(__file__).resolve()
_PROJECT_ROOT = _HERE.parents[2]  # agents/detector/multiclass.py -> FYP root
_BACKEND = _PROJECT_ROOT / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from .captures import BENIGN_CAPTURE, SAMPLE_CAPTURES, VARIANT_CLASSES  # noqa: E402

from .captures import PCAP_DIR  # single source of truth
MODELS_DIR = _PROJECT_ROOT / "agents" / "Detector_Run_2" / "run_c53a51becb" / "models"
BUNDLE_PATH = MODELS_DIR / "detector_bundle.joblib"
DEFAULT_DETECTOR_MODE = "pcap"

# Back-compat name referenced by unit tests.
CIC_COLUMNS = VARIANT_CLASSES


class FeatureSchemaError(Exception):
    """Raised when input columns don't match the bundle's feature schema."""


class DetectorUnavailable(Exception):
    """Raised when the detector bundle cannot be loaded."""


def detector_mode() -> str:
    """Return active detector mode ('pcap' by default, or 'legacy' if requested)."""
    raw = os.getenv("IDS_DETECTOR", DEFAULT_DETECTOR_MODE).strip().lower()
    if raw == "legacy":
        return "legacy"
    return "pcap"


def get_multiclass_detector():
    """Return the singleton PCAPDetector loaded with the joblib bundle."""
    from app.detector import get_detector  # noqa: E402

    det = get_detector()
    try:
        det._load_bundle()
    except FileNotFoundError as exc:
        raise DetectorUnavailable(str(exc)) from exc
    return det


def validate_input_frame(frame: pd.DataFrame, expected_columns: list[str], model_features: list[str]) -> pd.DataFrame:
    """Validate and align a feature frame against expected schema columns."""
    if frame.empty:
        raise FeatureSchemaError("input frame contains no rows")
    present = [c for c in model_features if c in frame.columns]
    if not present:
        raise FeatureSchemaError(f"no model features found in frame; expected some of {model_features[:5]}")
    return frame.reindex(columns=expected_columns)


def incidents_from_proba(proba: np.ndarray, bundle: dict[str, Any]) -> list[dict[str, Any]]:
    """Map an (n, K) calibrated probability matrix into hierarchical incident dicts."""
    P = np.asarray(proba, dtype=np.float64)
    if P.ndim == 1:
        P = P[None, :]
    classes = list(bundle.get("classes", VARIANT_CLASSES))
    eval_levels = bundle.get("eval_levels", {})
    binary_cfg = eval_levels.get("binary")
    family_cfg = eval_levels.get("family")
    subtype_cfg = eval_levels.get("subtype")

    benign_idx = classes.index("Benign") if "Benign" in classes else None
    model_version = str(bundle.get("config_hash", "unknown"))

    out: list[dict[str, Any]] = []
    for row in P:
        top = int(np.argmax(row))
        variant = classes[top] if top < len(classes) else "unknown"
        if binary_cfg:
            b_names = binary_cfg["names"]
            b_mat = np.asarray(binary_cfg["matrix"], dtype=np.float64)
            b_probs = row @ b_mat
            atk_col = b_names.index("Attack") if "Attack" in b_names else 1
            atk_prob = float(b_probs[atk_col])
            binary = b_names[int(np.argmax(b_probs))]
        else:
            atk_prob = float(1.0 - row[benign_idx]) if benign_idx is not None else float(row[top])
            binary = "Benign" if variant == "Benign" else "Attack"

        if family_cfg:
            f_names = family_cfg["names"]
            f_mat = np.asarray(family_cfg["matrix"], dtype=np.float64)
            family = f_names[int(np.argmax(row @ f_mat))]
        else:
            family = "Benign" if variant == "Benign" else ("MQTT-Flood" if "MQTT" in variant else variant.split("-")[0])

        if subtype_cfg:
            s_names = subtype_cfg["names"]
            s_mat = np.asarray(subtype_cfg["matrix"], dtype=np.float64)
            subtype = s_names[int(np.argmax(row @ s_mat))]
        else:
            subtype = variant

        out.append({
            "attack_variant": variant,
            "attack_subtype": subtype,
            "attack_family": family,
            "attack_binary": binary,
            "confidence": float(row[top]),
            "attack_probability": atk_prob,
            "confidence_kind": "calibrated",
            "model_version": model_version,
        })
    return out


class MulticlassDetectorAdapter:
    """Adapter exposing PCAP joblib bundle scoring, info(), and sample_capture()."""

    def __init__(self, bundle: dict[str, Any] | None = None, bundle_path: Path | str | None = None):
        from app.detector import PCAPDetector  # noqa: E402

        self._det = PCAPDetector(bundle_path=bundle_path or BUNDLE_PATH)
        if bundle is not None:
            self._det._bundle = bundle

    @property
    def bundle(self) -> dict[str, Any]:
        return self._det._load_bundle()

    def info(self) -> dict[str, Any]:
        return self._det.info()

    def score_pcap(self, pcap_path: Path | str, max_packets: int = 2000):
        return self._det.score_pcap_window(Path(pcap_path), max_packets=max_packets)

    def sample_capture(self, capture: str = "benign", rows: int = 32) -> dict[str, Any]:
        return self._det.sample_capture(capture=capture, rows=rows)


def evaluate_verification() -> dict[str, Any]:
    from .verification import evaluate_verification as _ev

    return _ev()


__all__ = [
    "BUNDLE_PATH",
    "MODELS_DIR",
    "PCAP_DIR",
    "BENIGN_CAPTURE",
    "SAMPLE_CAPTURES",
    "CIC_COLUMNS",
    "FeatureSchemaError",
    "DetectorUnavailable",
    "MulticlassDetectorAdapter",
    "incidents_from_proba",
    "validate_input_frame",
    "detector_mode",
    "get_multiclass_detector",
    "DEFAULT_DETECTOR_MODE",
    "VARIANT_CLASSES",
    "evaluate_verification",
]
