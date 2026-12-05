"""Verification standard backed by the PCAP joblib bundle's held-out evaluation.

Reads per-class test metrics and confusion matrix from
`agents/Detector_Run_2/run_c53a51becb/reports/test_results_full.json`
(or `summary.json` in test fixtures) so the API reports declared classes
separately from empirically verified classes.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .captures import VARIANT_CLASSES

_HERE = Path(__file__).resolve()
_PROJECT_ROOT = _HERE.parents[2]  # agents/detector/verification.py -> FYP root

STATUS_VERIFIED = "verified"
STATUS_UNEVALUATED = "unevaluated"
STATUS_NOT_SEPARABLE = "not_separable"

VERIFICATION_STANDARD = {
    "min_support": 100,
    "min_recall": 0.80,
    "min_precision": 0.80,
    "max_pair_swap_note": 0.02,
    "source": "PCAP joblib bundle (Detector_Run_2, run_c53a51becb) test_results_full.json",
    "note": (
        "Declared classes come from the bundle label space; verified classes meet "
        "recall >= 0.80, precision >= 0.80, and support >= 100 on the held-out test split."
    ),
}

EVIDENCE_DIR = _PROJECT_ROOT / "agents" / "Detector_Run_2" / "run_c53a51becb" / "reports"

_DOS_DDOS_PARTNERS = {
    "DoS-SYN": "DDoS-SYN",
    "DDoS-SYN": "DoS-SYN",
    "DoS-TCP": "DDoS-TCP",
    "DDoS-TCP": "DoS-TCP",
    "DoS-UDP": "DDoS-UDP",
    "DDoS-UDP": "DoS-UDP",
    "DoS-ICMP": "DDoS-ICMP",
    "DDoS-ICMP": "DoS-ICMP",
    "MQTT-DoS-Connect": "MQTT-DDoS-Connect",
    "MQTT-DDoS-Connect": "MQTT-DoS-Connect",
    "MQTT-DoS-Publish": "MQTT-DDoS-Publish",
    "MQTT-DDoS-Publish": "MQTT-DoS-Publish",
}


def _empty_report() -> dict[str, Any]:
    classes = {
        label: {
            "label": label,
            "status": STATUS_UNEVALUATED,
            "detail": "no held-out evaluation report present",
            "precision": None,
            "recall": None,
            "f1": None,
            "support": 0,
        }
        for label in VARIANT_CLASSES
    }
    return {
        "evidence_present": False,
        "rows_scored": 0,
        "summary": {
            "declared": len(VARIANT_CLASSES),
            "verified": 0,
            "unevaluated": len(VARIANT_CLASSES),
            "not_separable": 0,
        },
        "classes": classes,
        "standard": VERIFICATION_STANDARD,
    }


def _pair_swap_rate(
    label: str,
    labels: list[str] | None,
    matrix: list[list[float]] | None,
) -> float | None:
    partner = _DOS_DDOS_PARTNERS.get(label)
    if not partner or not labels or not matrix:
        return None
    if label not in labels or partner not in labels:
        return None
    i = labels.index(label)
    j = labels.index(partner)
    if i >= len(matrix) or j >= len(matrix):
        return None
    row_i = matrix[i]
    row_j = matrix[j]
    total_i = sum(row_i) if i < len(matrix) else 0
    total_j = sum(row_j) if j < len(matrix) else 0
    if total_i + total_j <= 0:
        return None
    swaps = (row_i[j] if j < len(row_i) else 0) + (row_j[i] if i < len(row_j) else 0)
    return float(swaps) / float(total_i + total_j)


def _load_evidence(evidence_dir: Path) -> tuple[int, list[dict[str, Any]], list[str] | None, list[list[float]] | None] | None:
    full_path = evidence_dir / "test_results_full.json"
    if full_path.exists():
        try:
            data = json.loads(full_path.read_text(encoding="utf-8"))
            block = (
                data.get("decision_tree+calibrated")
                or data.get("decision_tree")
                or next(iter(data.values()), {})
            )
            variant = block.get("variant", {}) if isinstance(block, dict) else {}
            per_class_raw = variant.get("per_class", [])
            per_class = []
            rows_scored = 0
            for item in per_class_raw:
                lbl = item.get("label") or item.get("index")
                sup = int(round(float(item.get("support", 0) or 0)))
                rows_scored += sup
                per_class.append({
                    "label": lbl,
                    "precision": float(item.get("precision", 0.0)),
                    "recall": float(item.get("recall", 0.0)),
                    "f1": float(item.get("f1", 0.0)),
                    "support": sup,
                })
            return rows_scored, per_class, variant.get("names"), variant.get("cm")
        except Exception:
            return None

    summary_path = evidence_dir / "summary.json"
    if summary_path.exists():
        try:
            data = json.loads(summary_path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or "metrics" not in data:
                return None
            metrics = data.get("metrics") or {}
            rows_scored = int(data.get("rows_scored", 0) or 0)
            per_class = list(metrics.get("per_class") or [])
            labels = metrics.get("labels")
            matrix = metrics.get("confusion_matrix")
            return rows_scored, per_class, labels, matrix
        except Exception:
            return None

    return None


def evaluate_verification() -> dict[str, Any]:
    """Evaluate which declared classes meet the verification standard."""
    loaded = _load_evidence(EVIDENCE_DIR)
    if loaded is None:
        return _empty_report()

    rows_scored, per_class_list, labels, matrix = loaded
    by_label = {item.get("label"): item for item in per_class_list if item.get("label")}

    min_support = VERIFICATION_STANDARD["min_support"]
    min_recall = VERIFICATION_STANDARD["min_recall"]
    min_precision = VERIFICATION_STANDARD["min_precision"]
    swap_note_floor = VERIFICATION_STANDARD["max_pair_swap_note"]

    classes: dict[str, dict[str, Any]] = {}
    counts = {STATUS_VERIFIED: 0, STATUS_UNEVALUATED: 0, STATUS_NOT_SEPARABLE: 0}

    for label in VARIANT_CLASSES:
        rec = by_label.get(label)
        if not rec:
            classes[label] = {
                "label": label,
                "status": STATUS_UNEVALUATED,
                "detail": "absent from held-out evaluation report",
                "precision": None,
                "recall": None,
                "f1": None,
                "support": 0,
            }
            counts[STATUS_UNEVALUATED] += 1
            continue

        support = int(round(float(rec.get("support", 0) or 0)))
        precision = float(rec.get("precision", 0.0))
        recall = float(rec.get("recall", 0.0))
        f1 = float(rec.get("f1", 0.0))
        swap_rate = _pair_swap_rate(label, labels, matrix)
        partner = _DOS_DDOS_PARTNERS.get(label)

        entry: dict[str, Any] = {
            "label": label,
            "precision": round(precision, 4),
            "recall": round(recall, 4),
            "f1": round(f1, 4),
            "support": support,
        }

        if support < min_support:
            entry["status"] = STATUS_UNEVALUATED
            entry["detail"] = f"insufficient support ({support} < {min_support})"
        elif recall >= min_recall and precision >= min_precision:
            entry["status"] = STATUS_VERIFIED
            entry["detail"] = f"verified (recall {recall:.3f}, precision {precision:.3f}, support {support})"
            if swap_rate is not None and swap_rate >= swap_note_floor:
                entry["label_caveat"] = (
                    f"{label}/{partner} DoS/DDoS swap at {swap_rate * 100:.2f}% on test"
                )
        else:
            entry["status"] = STATUS_NOT_SEPARABLE
            if swap_rate is not None and swap_rate >= swap_note_floor:
                entry["detail"] = (
                    f"{label}/{partner} DoS/DDoS swap at {swap_rate * 100:.2f}% "
                    f"(recall {recall:.3f}, precision {precision:.3f})"
                )
            else:
                entry["detail"] = (
                    f"below verification threshold (recall {recall:.3f}, precision {precision:.3f})"
                )

        classes[label] = entry
        counts[entry["status"]] += 1

    return {
        "evidence_present": True,
        "rows_scored": rows_scored,
        "summary": {
            "declared": len(VARIANT_CLASSES),
            "verified": counts[STATUS_VERIFIED],
            "unevaluated": counts[STATUS_UNEVALUATED],
            "not_separable": counts[STATUS_NOT_SEPARABLE],
        },
        "classes": classes,
        "standard": VERIFICATION_STANDARD,
    }


__all__ = [
    "evaluate_verification",
    "VERIFICATION_STANDARD",
    "STATUS_VERIFIED",
    "STATUS_UNEVALUATED",
    "STATUS_NOT_SEPARABLE",
    "VARIANT_CLASSES",
    "EVIDENCE_DIR",
]
