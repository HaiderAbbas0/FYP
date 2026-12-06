"""Export the detector's measured results into the Evaluation page's data file.

Every number on the Evaluation page's Detection tab is copied, unchanged, from
the training run that produced the deployed bundle (run_c53a51becb):

* agents/Detector_Run_2/run_c53a51becb/final_model_comparison.csv
* agents/Detector_Run_2/run_c53a51becb/reports/*.csv, test_results_full.json
* agents/Detector_Run_2/run_c53a51becb/models/model_card.json
* FYP_IoMT_PCAP_Detector.ipynb (only the VAL calibration table, which the
  notebook prints in §15 but does not save to a file)

Standard library only. Run from the repository root after retraining:

    python scripts/export_evaluation_results.py

It rewrites frontend/src/data/evaluationResults.ts.
"""

from __future__ import annotations

import csv
import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUN_DIR = ROOT / "agents" / "Detector_Run_2" / "run_c53a51becb"
REPORTS = RUN_DIR / "reports"
NOTEBOOK = ROOT / "FYP_IoMT_PCAP_Detector.ipynb"
OUT = ROOT / "frontend" / "src" / "data" / "evaluationResults.ts"

LEVELS = ("variant", "subtype", "family", "binary")
SELECTED = "decision_tree"
CALIBRATED = "decision_tree+calibrated"


def num(v):
    """CSV cell -> float/int/str/None, keeping the full stored precision."""
    if v is None:
        return None
    s = str(v).strip()
    if s == "" or s.lower() == "nan":
        return None
    if s in ("True", "False"):
        return s == "True"
    try:
        f = float(s)
    except ValueError:
        return s
    if math.isnan(f):
        return None
    return int(f) if f.is_integer() and "." not in s and "e" not in s.lower() else f


def read_csv(path: Path, index: str | None = None) -> list[dict]:
    with path.open(newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    out = []
    for r in rows:
        row = {}
        for k, v in r.items():
            key = (index if k == "" and index else k)
            row[key] = num(v)
        out.append(row)
    return out


def clean(obj):
    """JSON-safe copy (NaN -> None)."""
    if isinstance(obj, float):
        return None if math.isnan(obj) or math.isinf(obj) else obj
    if isinstance(obj, dict):
        return {k: clean(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [clean(v) for v in obj]
    return obj


def model_results(full: dict, key: str) -> dict:
    res = {}
    for lv in LEVELS:
        block = full[key][lv]
        res[lv] = {
            "summary": block["summary"],
            "names": block["names"],
            "per_class": [
                {"class": pc["index"], **{k: v for k, v in pc.items() if k != "index"}}
                for pc in block["per_class"]
            ],
            "cm": block["cm"],
        }
    return res


def top_confusions(names: list[str], cm: list[list[float]], n: int = 12) -> list[dict]:
    """Largest off-diagonal cells, the same table the notebook prints in §17."""
    def dos_ddos(a: str, b: str) -> bool:
        strip = lambda s: s.replace("DDoS", "DoS")
        return a != b and strip(a) == strip(b) and ("DDoS" in a) != ("DDoS" in b)

    cells = []
    for i, t in enumerate(names):
        total = sum(cm[i])
        for j, p in enumerate(names):
            if i != j and cm[i][j] > 0:
                cells.append({
                    "true": t,
                    "predicted": p,
                    "packets": int(cm[i][j]),
                    "share_of_true_class": cm[i][j] / total if total else None,
                    "dos_ddos_pair": dos_ddos(t, p),
                })
    cells.sort(key=lambda c: -c["packets"])
    return cells[:n]


def notebook_calibration_table() -> dict | None:
    """Parse the §15 'raw vs calibrated (cross-fitted)' VAL table from notebook output."""
    if not NOTEBOOK.exists():
        return None
    nb = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
    for cell in nb.get("cells", []):
        for o in cell.get("outputs", []) or []:
            text = "".join(o.get("text", [])) if "text" in o else "".join(o.get("data", {}).get("text/plain", []))
            if "raw calibrated (cross-fitted)" not in text:
                continue
            table = {}
            for metric in ("ece", "log_loss", "brier", "macro_f1", "accuracy"):
                m = re.search(rf"^\s*{metric}\s+([-0-9.eE]+)\s+([-0-9.eE]+)", text, re.M)
                if m:
                    table[metric] = {"raw": float(m.group(1)), "calibrated": float(m.group(2))}
            return {"partition": "VAL", "method": "Platt sigmoid", "val_packets": _calibration_packets(),
                    "source": "FYP_IoMT_PCAP_Detector.ipynb §15 output", "metrics": table}
    return None


def _calibration_packets() -> int | None:
    """VAL packet count the calibrator was fitted on (printed when it was first fitted)."""
    for nb_path in [NOTEBOOK, *sorted(RUN_DIR.glob("*.ipynb"))]:
        try:
            nb = json.loads(nb_path.read_text(encoding="utf-8"))
        except Exception:
            continue
        for cell in nb.get("cells", []):
            for o in cell.get("outputs", []) or []:
                text = "".join(o.get("text", [])) if "text" in o else "".join(o.get("data", {}).get("text/plain", []))
                m = re.search(r"fitted on VAL \(([\d,]+) packets\)", text)
                if m:
                    return int(m.group(1).replace(",", ""))
    return None


def main() -> int:
    if not RUN_DIR.exists():
        print(f"run folder not found: {RUN_DIR}", file=sys.stderr)
        return 1
    card = json.loads((RUN_DIR / "models" / "model_card.json").read_text(encoding="utf-8"))
    full = json.loads((REPORTS / "test_results_full.json").read_text(encoding="utf-8"))
    raw = model_results(full, SELECTED)
    cal = model_results(full, CALIBRATED)

    data = {
        "meta": {
            "run": "run_c53a51becb",
            "config_hash": card.get("config_hash"),
            "created_utc": card.get("created_utc"),
            "selected_model": SELECTED,
            "model_kind": card.get("model_kind"),
            "params": card.get("params"),
            "train_level": card.get("train_level"),
            "classes": card.get("classes"),
            "feature_count": len(card.get("features") or []),
            "feature_version": card.get("feature_version"),
            "context_n": card.get("context_n"),
            "long_context_n": card.get("long_context_n"),
            "selection": {k: v for k, v in (card.get("selection") or {}).items() if k != "table"},
            "hardware": card.get("hardware"),
            "test_packets": int(sum(pc["support"] for pc in raw["variant"]["per_class"])),
            "sources": [
                "agents/Detector_Run_2/run_c53a51becb/final_model_comparison.csv",
                "agents/Detector_Run_2/run_c53a51becb/reports/test_results_full.json",
                "agents/Detector_Run_2/run_c53a51becb/reports/*.csv",
                "agents/Detector_Run_2/run_c53a51becb/models/model_card.json",
                "FYP_IoMT_PCAP_Detector.ipynb (sections 14-20 outputs)",
            ],
        },
        "test": {
            "raw": raw,
            "calibrated": cal,
            "top_confusions": {
                "raw": top_confusions(raw["variant"]["names"], raw["variant"]["cm"]),
                "calibrated": top_confusions(cal["variant"]["names"], cal["variant"]["cm"]),
            },
            "dos_ddos_pairs_calibrated": read_csv(REPORTS / "test_dos_ddos_decision_tree.csv"),
            "error_vs_floor_calibrated": read_csv(REPORTS / "error_vs_floor.csv"),
        },
        "val": {"selected": card.get("val_metrics"), "calibration": notebook_calibration_table()},
        "models": read_csv(RUN_DIR / "final_model_comparison.csv"),
        "generalization_gaps": read_csv(REPORTS / "generalization_gaps.csv", index="model"),
        "leave_capture_out": [{k: v for k, v in r.items() if k != "key"} for r in read_csv(REPORTS / "leave_capture_out.csv")],
        "shortcut_ablation": [{k: v for k, v in r.items() if k != "key"} for r in read_csv(REPORTS / "shortcut_ablation.csv")],
        "dos_ddos_ablation": [{k: v for k, v in r.items() if k != "key"} for r in read_csv(REPORTS / "dos_ddos_before_after.csv")],
        "feature_importance": read_csv(REPORTS / "feature_importance_decision_tree.csv", index="feature")[:15],
    }

    body = json.dumps(clean(data), indent=1)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        "/* AUTO-GENERATED by scripts/export_evaluation_results.py - do not edit by hand.\n"
        " * Measured results of detector run_c53a51becb (the deployed bundle).\n"
        " * Re-run the script after retraining to refresh every number on the Evaluation page. */\n"
        f"const EVAL_RESULTS = {body} as const;\n\n"
        "export type EvalResults = typeof EVAL_RESULTS;\n"
        "export default EVAL_RESULTS;\n",
        encoding="utf-8",
    )
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
