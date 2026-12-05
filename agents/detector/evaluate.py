"""PCAP-based evaluation entry point backed by Detector_Run_2 artifacts."""

from __future__ import annotations

import json
from pathlib import Path

from .verification import evaluate_verification

_HERE = Path(__file__).resolve()
_PROJECT_ROOT = _HERE.parents[2]  # agents/detector/evaluate.py -> FYP root
CARD_PATH = _PROJECT_ROOT / "agents" / "Detector_Run_2" / "run_c53a51becb" / "models" / "model_card.json"


def run_evaluation(output_dir: Path | str) -> dict:
    """Write evaluation summary derived from the bundle's held-out test metrics."""
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)

    card = {}
    if CARD_PATH.exists():
        card = json.loads(CARD_PATH.read_text(encoding="utf-8"))

    verification = evaluate_verification()
    test_metrics = card.get("test_metrics", {})
    variant = test_metrics.get("variant", {})

    summary = {
        "rows_scored": verification.get("rows_scored", 0),
        "classes_present": len(card.get("classes", [])) - verification["summary"]["unevaluated"],
        "classes_missing": verification["summary"]["unevaluated"],
        "variant_macro_f1": variant.get("macro_f1"),
        "variant_accuracy": variant.get("accuracy"),
        "min_class_recall": variant.get("min_class_recall"),
        "benign_false_alarm_rate": variant.get("benign_false_alarm_rate"),
        "verification": verification,
    }

    (output / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    (output / "model_card.json").write_text(json.dumps(card, indent=2), encoding="utf-8")
    return summary


__all__ = ["run_evaluation"]
