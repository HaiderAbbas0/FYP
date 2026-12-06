"""PCAP-based detector backed by the trained joblib bundle from `Detector_Run_2`.

Loads `agents/Detector_Run_2/run_c53a51becb/models/detector_bundle.joblib` and
streams PCAP captures through `iomt_runtime` + the trained sklearn Pipeline and
Platt calibrator, aggregating per-packet scores and PCAP telemetry into windows
that the planner, specialists, and UI consume.
"""

from __future__ import annotations

import importlib.util
import json
import os
import random
import sys
import time
import types as _types
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

# ---------------------------------------------------------------------------
# Stub torch only when torch is not installed, so the joblib bundle (which
# references torch.torch_version.TorchVersion in its metadata dict even for a
# tabular decision-tree model) unpickles without requiring PyTorch.
# ---------------------------------------------------------------------------
if importlib.util.find_spec("torch") is None and "torch" not in sys.modules:
    _torch_stub = _types.ModuleType("torch")
    _torch_stub.__path__ = []  # mark as package so `torch.torch_version` resolves

    class _StubTensor:
        def __init__(self, *a, **k):
            pass

        def to(self, *a, **k):
            return self

        def cpu(self):
            return self

        def numpy(self):
            return np.array([])

    _torch_stub.Tensor = _StubTensor
    _torch_stub.nn = _types.ModuleType("torch.nn")
    _torch_stub.nn.Module = object
    _torch_stub.utils = _types.ModuleType("torch.utils")
    _torch_stub.float32 = "float32"
    _torch_stub.float64 = "float64"
    _torch_stub.int64 = "int64"
    _torch_stub.device = "cpu"

    def _stub_no_grad():
        class _Ctx:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        return _Ctx()

    _torch_stub.no_grad = _stub_no_grad
    _torch_stub.jit = _types.ModuleType("torch.jit")
    _torch_stub.jit.ScriptModule = object

    class TorchVersion(str):
        """String subclass matching PyTorch's pickled TorchVersion."""

    _torch_version_stub = _types.ModuleType("torch.torch_version")
    _torch_version_stub.__version__ = "0.0.0"
    _torch_version_stub.TorchVersion = TorchVersion
    _torch_stub.torch_version = _torch_version_stub

    sys.modules["torch"] = _torch_stub
    sys.modules["torch.nn"] = _torch_stub.nn
    sys.modules["torch.utils"] = _torch_stub.utils
    sys.modules["torch.jit"] = _torch_stub.jit
    sys.modules["torch.torch_version"] = _torch_version_stub

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
_HERE = Path(__file__).resolve()
_BACKEND = _HERE.parent.parent
_PROJECT_ROOT = _BACKEND.parent

DETECTOR_RUN_DIR = _PROJECT_ROOT / "agents" / "Detector_Run_2" / "run_c53a51becb"
DETECTOR_MODELS_DIR = DETECTOR_RUN_DIR / "models"
DETECTOR_BUNDLE_PATH = DETECTOR_MODELS_DIR / "detector_bundle.joblib"
DETECTOR_PIPELINE_PATH = DETECTOR_MODELS_DIR / "detector_model.pipeline.joblib"
from .pcap_catalog import benign_path as _benign_path, pcap_dir as _pcap_dir  # noqa: E402

# Test captures live in <repo>/data/test (override: IDS_PCAP_DIR). Resolved at
# import for backwards compatibility; runtime lookups call _pcap_dir() so files
# added while the server runs are picked up.
PCAP_TEST_DIR = _pcap_dir()
BENIGN_PCAP_PATH = _benign_path() or (PCAP_TEST_DIR / "Benign_test.pcap")

MODEL_CARD_PATH = DETECTOR_MODELS_DIR / "model_card.json"
FEATURE_SCHEMA_PATH = DETECTOR_MODELS_DIR / "feature_schema.json"

if str(DETECTOR_MODELS_DIR) not in sys.path:
    sys.path.insert(0, str(DETECTOR_MODELS_DIR))

import iomt_runtime as _rt  # noqa: E402
from iomt_inference import load_detector, predict_pcap_stream  # noqa: E402


# ---------------------------------------------------------------------------
# Window / profile dataclasses consumed by incidents.py, sources.py, and UI
# ---------------------------------------------------------------------------
@dataclass
class ReplayProfile:
    """Configuration for one PCAP capture-replay run (attack mix + windowing)."""

    attack_ratio: float = 1.0
    seed: int = 42
    window_seconds: float = 1.0
    rows_per_window: int = 500
    windows: int = 8
    attack_start: int = 2


@dataclass
class WindowResult:
    """One scored slice of traffic — matches both fixture positional args and PCAP fields."""

    index: int
    t_offset_s: float
    rows: int
    attack_rows: int
    benign_rows: int
    predicted_attack_rows: int
    p_mean: float
    p_max: float
    is_detection: bool
    top_features: list[dict[str, Any]] = field(default_factory=list)
    sample_row: dict[str, Any] = field(default_factory=dict)
    stats: dict[str, Any] = field(default_factory=dict)
    hierarchy: dict[str, Any] = field(default_factory=dict)
    attack_family: str = "unknown"
    attack_subtype: str = "unknown"
    attack_variant: str | None = None
    attack_binary: str = "Benign"
    model_version: str = "unknown"
    feature_schema_version: str = "unknown"

    @property
    def chosen_variant(self) -> str | None:
        return self.attack_variant

    @property
    def window_mean_attack_probability(self) -> float:
        if self.hierarchy and "window_mean_attack_probability" in self.hierarchy:
            return float(self.hierarchy["window_mean_attack_probability"])
        return float(self.p_mean)

    @property
    def chosen_variant_mean_confidence(self) -> float:
        if self.hierarchy and "chosen_variant_mean_confidence" in self.hierarchy:
            return float(self.hierarchy["chosen_variant_mean_confidence"])
        return float(self.p_mean)

    def to_json(self) -> dict[str, Any]:
        return window_stream_payload(self) or {}


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------
class DetectorUnavailable(Exception):
    """Raised when the detector bundle cannot be loaded."""


class FeatureSchemaError(Exception):
    """Raised when a capture's feature schema does not match the bundle's."""


# ---------------------------------------------------------------------------
# Scoring helpers
# ---------------------------------------------------------------------------
def _sanitize_json(value: Any) -> Any:
    """Replace non-finite floats (NaN/Inf) with None for valid RFC 8259 JSON."""
    if isinstance(value, float):
        return value if np.isfinite(value) else None
    if isinstance(value, dict):
        return {k: _sanitize_json(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_sanitize_json(v) for v in value]
    return value


def _extract_packet_telemetry(raw_df, feats_df) -> dict[str, np.ndarray]:
    """Derive per-packet telemetry arrays for specialist flow/connection statistics."""
    n = len(raw_df)
    if n == 0:
        return {}
    l4 = raw_df["l4"].to_numpy(np.int32)
    is_tcp = (l4 == 6).astype(np.float64)
    is_udp = (l4 == 17).astype(np.float64)
    is_icmp = ((l4 == 1) | (l4 == 58)).astype(np.float64)
    is_arp = raw_df["is_arp"].to_numpy(np.float64)
    flags = np.where(l4 == 6, raw_df["tcp_flags"].to_numpy(np.int32), 0)
    pkt_rate = np.maximum(0.0, np.power(10.0, feats_df["ctx_log_pkt_rate"].to_numpy(np.float64)) - 1.0)
    return {
        "Rate": pkt_rate,
        "Tot size": raw_df["frame_len"].to_numpy(np.float64),
        "Header_Length": raw_df["ip_hdr_len"].to_numpy(np.float64) + raw_df["tcp_hdr_len"].to_numpy(np.float64),
        "TCP": is_tcp,
        "UDP": is_udp,
        "ICMP": is_icmp,
        "ARP": is_arp,
        "rst_count": ((flags & 0x04) > 0).astype(np.float64),
        "syn_count": ((flags & 0x02) > 0).astype(np.float64),
        "ack_count": ((flags & 0x10) > 0).astype(np.float64),
        "fin_count": ((flags & 0x01) > 0).astype(np.float64),
        "ack_flag_number": ((flags & 0x10) > 0).astype(np.float64),
    }


def _baseline_summary(telemetry: dict[str, np.ndarray], feats_df) -> tuple[dict[str, float], dict[str, tuple[float, float]]]:
    base_stats: dict[str, float] = {}
    for k, arr in telemetry.items():
        base_stats[k] = float(np.mean(arr)) if len(arr) else 0.0
    feat_stats: dict[str, tuple[float, float]] = {}
    for col in feats_df.columns:
        v = feats_df[col].to_numpy(np.float64)
        feat_stats[col] = (float(np.mean(v)), float(np.std(v))) if len(v) else (0.0, 0.0)
    return base_stats, feat_stats


def _build_window_stats(
    telemetry: dict[str, np.ndarray],
    baseline: dict[str, float],
) -> dict[str, dict[str, Any]]:
    stats: dict[str, dict[str, Any]] = {}
    for col, arr in telemetry.items():
        if len(arr) == 0:
            continue
        mean_val = float(np.mean(arr))
        max_val = float(np.max(arr))
        base_val = baseline.get(col, 0.0)
        ratio = round(mean_val / base_val, 3) if base_val > 1e-9 else None
        stats[col] = {
            "mean": round(mean_val, 4),
            "max": round(max_val, 4),
            "baseline_mean": round(base_val, 4),
            "ratio_vs_baseline": ratio,
        }
    return stats


def _build_top_features(
    feats_df,
    bundle: dict[str, Any],
    baseline_feats: dict[str, tuple[float, float]],
) -> list[dict[str, Any]]:
    names = bundle.get("top_features") or []
    out: list[dict[str, Any]] = []
    for idx, name in enumerate(names[:5]):
        if name not in feats_df.columns:
            continue
        vals = feats_df[name].to_numpy(np.float64)
        mean_val = float(np.mean(vals)) if len(vals) else 0.0
        b_mean, b_std = baseline_feats.get(name, (0.0, 0.0))
        z = (mean_val - b_mean) / max(b_std, 1e-6)
        out.append({
            "feature": name,
            "importance": round(max(0.05, 1.0 - idx * 0.15), 4),
            "mean": round(mean_val, 4),
            "baseline_mean": round(b_mean, 4),
            "z_score": round(z, 3),
        })
    return out


# ---------------------------------------------------------------------------
# Detector
# ---------------------------------------------------------------------------
class PCAPDetector:
    """Live PCAP detector wrapping the trained joblib bundle from `Detector_Run_2`."""

    def __init__(self, bundle_path: Path | str | None = None):
        self.bundle_path = Path(bundle_path or DETECTOR_BUNDLE_PATH)
        self._bundle: dict[str, Any] | None = None
        self._model_card: dict[str, Any] | None = None
        self._feature_schema: dict[str, Any] | None = None
        self._benign_cache: dict[int, tuple[Any, Any, np.ndarray, list[tuple[float, int, bytes]], int]] = {}

    # -- loading -----------------------------------------------------------
    def _load_bundle(self) -> dict[str, Any]:
        if self._bundle is None:
            if not self.bundle_path.exists():
                raise FileNotFoundError(f"detector bundle not found: {self.bundle_path}")
            self._bundle = load_detector(str(self.bundle_path))
        return self._bundle

    def _load_json(self, path: Path) -> dict[str, Any]:
        if path.exists():
            return _sanitize_json(json.loads(path.read_text(encoding="utf-8")))
        return {}

    def info(self) -> dict[str, Any]:
        """Model card for the trained PCAP joblib detector."""
        if self._model_card is None:
            self._model_card = self._load_json(MODEL_CARD_PATH)
        card = dict(self._model_card)
        bundle = None
        try:
            bundle = self._load_bundle()
            loaded = True
        except Exception:
            loaded = False

        classes = card.get("classes") or (bundle.get("classes", []) if bundle else [])
        features = card.get("features") or (bundle.get("features", []) if bundle else [])
        model_name = card.get("model_name") or (bundle.get("model_name") if bundle else "decision_tree")
        schema_version = card.get("feature_version") or (bundle.get("feature_version") if bundle else "unknown")
        runtime_version = card.get("runtime_version") or (bundle.get("runtime_version") if bundle else "unknown")
        model_version = card.get("config_hash") or (bundle.get("config_hash") if bundle else "unknown")
        test_roc_auc = (
            card.get("test_metrics", {}).get("variant", {}).get("roc_auc_ovr_macro")
        )
        top_feats = card.get("top_features") or (bundle.get("top_features", []) if bundle else [])

        card.update({
            "bundle_path": str(self.bundle_path),
            "models_dir": str(DETECTOR_MODELS_DIR),
            "pcap_test_dir": str(_pcap_dir()),
            "loaded": loaded,
            "active_in_runtime": loaded and detector_mode() != "legacy",
            "detector_mode": detector_mode(),
            "model": model_name,
            "model_name": model_name,
            "model_type": "DecisionTreeClassifier (calibrated)" if model_name == "decision_tree" else model_name,
            "model_kind": card.get("model_kind") or (bundle.get("model_kind") if bundle else "tabular"),
            "model_version": model_version,
            "class_count": len(classes),
            "feature_count": len(features),
            "n_features": len(features),
            "classes": list(classes),
            "attack_scope": ["Benign", f"{max(0, len(classes) - 1)} Attack Variants"],
            "features": list(features),
            "top_features": list(top_feats),
            "top_importances": [{"feature": f} for f in top_feats],
            "test_roc_auc": round(float(test_roc_auc), 4) if test_roc_auc is not None else None,
            "dataset": "CICIoMT2024 PCAPs (data/test)",
            "feature_schema_version": schema_version,
            "runtime_version": runtime_version,
            "note": (
                f"PCAP joblib bundle ({model_name}, model_version={model_version}, "
                f"{len(features)} features across {len(classes)} declared classes)."
            ),
        })
        return card

    # -- low-level PCAP scoring using the joblib bundle --------------------
    def _score_records_with_bundle(
        self,
        records: list[tuple[float, int, bytes]],
        linktype: int,
        trace: dict[str, Any] | None = None,
    ) -> tuple[Any, Any, np.ndarray]:
        """Decode raw packet records, extract 69 causal features, and run calibrated joblib model.

        When ``trace`` is given it receives the measured cost of every stage so the
        dashboard can show the real preprocessing pipeline step by step.
        """
        bundle = self._load_bundle()
        t0 = time.perf_counter()
        raw = _rt.decode_records(records, linktype)
        t1 = time.perf_counter()
        fz = _rt.StreamFeaturizer(bundle["context_n"], bundle.get("long_context_n", _rt.DEFAULT_LONG_CONTEXT_N))
        feats, wins, _warm = fz.transform(raw)
        t2 = time.perf_counter()
        X = wins if bundle["model_kind"] == "sequence" else feats
        P = np.asarray(bundle["predictor"].predict_proba(X), dtype=np.float64)
        t3 = time.perf_counter()
        calibrated = bundle.get("calibrator") is not None
        if calibrated:
            P = np.asarray(bundle["calibrator"].predict_proba(P), dtype=np.float64)
        t4 = time.perf_counter()
        if trace is not None:
            n = len(raw)
            trace.update({
                "packets": int(n),
                "bytes": int(sum(r[1] for r in records)),
                "linktype": int(linktype) if linktype is not None else None,
                "malformed_packets": int(raw["malformed"].sum()) if n else 0,
                "decode_ms": round((t1 - t0) * 1000, 2),
                "featurize_ms": round((t2 - t1) * 1000, 2),
                "inference_ms": round((t3 - t2) * 1000, 2),
                "calibration_ms": round((t4 - t3) * 1000, 2),
                "feature_count": int(getattr(feats, "shape", (0, 0))[1]),
                "model_feature_count": len(bundle.get("features") or []) or None,
                "context_packets": int(bundle["context_n"]),
                "long_context_packets": int(bundle.get("long_context_n", _rt.DEFAULT_LONG_CONTEXT_N)),
                "model_kind": str(bundle["model_kind"]),
                "model": str(bundle.get("model_name", "decision_tree")),
                "calibrated": calibrated,
                "classes": list(bundle["classes"]),
                "packets_per_sec_scored": round(n / max(t4 - t0, 1e-9), 1) if n else 0.0,
            })
        return raw, feats, P

    def _read_pcap_records(self, pcap_path: Path, max_packets: int) -> tuple[list[tuple[float, int, bytes]], int]:
        src = _rt.PcapSource(str(pcap_path))
        records: list[tuple[float, int, bytes]] = []
        for rec in src.iter_all():
            records.append(rec)
            if len(records) >= max_packets:
                break
        return records, src.linktype

    def _benign_prefix(self, n_packets: int):
        if n_packets not in self._benign_cache:
            benign = _benign_path()
            if benign is None:
                raise FileNotFoundError(
                    f"benign PCAP not found: put Benign_test.pcap in {_pcap_dir()} for the baseline windows"
                )
            recs, linktype = self._read_pcap_records(benign, max(n_packets, 1000))
            raw, feats, P = self._score_records_with_bundle(recs, linktype)
            self._benign_cache[n_packets] = (raw, feats, P, recs, linktype)
        return self._benign_cache[n_packets]

    def _make_window_from_slice(
        self,
        window_idx: int,
        t_offset_s: float,
        raw_df,
        feats_df,
        P: np.ndarray,
        baseline: dict[str, float],
        baseline_feats: dict[str, tuple[float, float]],
        true_attack_rows: int,
        true_benign_rows: int,
        sample_src_dst: tuple[str | None, str | None] = (None, None),
    ) -> WindowResult:
        bundle = self._load_bundle()
        classes: list[str] = list(bundle["classes"])
        eval_levels = bundle["eval_levels"]
        model_version = f"run_{bundle.get('config_hash', 'unknown')}"
        schema_version = str(bundle.get("feature_version", "v1.1-long-horizon"))
        model_name = str(bundle.get("model_name", "decision_tree"))

        n = len(P)
        variant_idx = P.argmax(axis=1)
        benign_idx = classes.index("Benign") if "Benign" in classes else 0
        binary_mat = np.asarray(eval_levels["binary"]["matrix"], dtype=np.float64)
        binary_names = eval_levels["binary"]["names"]
        atk_col = binary_names.index("Attack") if "Attack" in binary_names else 1
        p_attack = (P @ binary_mat)[:, atk_col]
        predicted_attack_rows = int((p_attack >= 0.5).sum())

        p_mean = float(np.mean(p_attack)) if n else 0.0
        p_max = float(np.max(p_attack)) if n else 0.0

        # Choose dominant predicted variant in the window (preferring attack classes if detection fires)
        is_detection = p_mean >= 0.5 and predicted_attack_rows > 0
        counts = np.bincount(variant_idx, minlength=len(classes))
        if is_detection:
            atk_counts = counts.copy()
            atk_counts[benign_idx] = -1
            chosen_idx = int(np.argmax(atk_counts))
        else:
            chosen_idx = int(np.argmax(counts))
        chosen_variant = classes[chosen_idx]

        # Variant confidence over the window (distinct from binary P(Attack))
        chosen_variant_conf = float(np.mean(P[:, chosen_idx])) if n else 0.0

        # Coarse hierarchy levels via eval_levels collapse matrices on mean window distribution
        mean_P = P.mean(axis=0, keepdims=True)
        coarse: dict[str, str] = {}
        for lv, d in eval_levels.items():
            names = d["names"]
            M = np.asarray(d["matrix"], dtype=np.float64)
            coarse[lv] = names[int((mean_P @ M).argmax(axis=1)[0])]

        family = coarse.get("family", "Benign" if chosen_variant == "Benign" else "unknown")
        subtype = coarse.get("subtype", chosen_variant)
        binary = "Attack" if is_detection else "Benign"

        telemetry = _extract_packet_telemetry(raw_df, feats_df)
        stats = _build_window_stats(telemetry, baseline)
        top_features = _build_top_features(feats_df, bundle, baseline_feats)

        sample_row = {}
        if n > 0:
            r0 = raw_df.iloc[0]
            sample_row = {
                "frame_len": int(r0["frame_len"]),
                "ttl": int(r0["ttl"]),
                "l4": int(r0["l4"]),
                "tcp_flags": int(r0["tcp_flags"]),
                "src_ip": sample_src_dst[0],
                "dst_ip": sample_src_dst[1],
                "attack_variant": chosen_variant,
                "p_attack": round(float(p_attack[0]), 4),
            }

        hierarchy = {
            "variant_counts": {
                classes[i]: int(c) for i, c in sorted(enumerate(counts), key=lambda kv: -kv[1]) if c > 0
            },
            "attack_variant": chosen_variant,
            "attack_subtype": subtype,
            "attack_family": family,
            "attack_binary": binary,
            "chosen_variant_mean_confidence": round(chosen_variant_conf, 4),
            "window_mean_attack_probability": round(p_mean, 4),
            "window_max_attack_probability": round(p_max, 4),
            "confidence_kind": "calibrated",
            "model": model_name,
            "model_version": model_version,
            "feature_schema_version": schema_version,
        }

        return WindowResult(
            index=window_idx,
            t_offset_s=round(t_offset_s, 3),
            rows=n,
            attack_rows=true_attack_rows,
            benign_rows=true_benign_rows,
            predicted_attack_rows=predicted_attack_rows,
            p_mean=round(p_mean, 4),
            p_max=round(p_max, 4),
            is_detection=is_detection,
            top_features=top_features,
            sample_row=sample_row,
            stats=stats,
            hierarchy=hierarchy,
            attack_family=family,
            attack_subtype=subtype,
            attack_variant=chosen_variant,
            attack_binary=binary,
            model_version=model_version,
            feature_schema_version=schema_version,
        )

    def score_pcap_window(self, pcap_path: Path | str, max_packets: int = 2000) -> WindowResult:
        """Score up to `max_packets` from a single PCAP into one WindowResult."""
        path = Path(pcap_path)
        if not path.exists():
            raise FileNotFoundError(f"PCAP file not found: {path}")
        b_raw, b_feats, _, _, _ = self._benign_prefix(1000)
        base_stats, base_feats = _baseline_summary(_extract_packet_telemetry(b_raw, b_feats), b_feats)

        recs, linktype = self._read_pcap_records(path, max_packets)
        raw, feats, P = self._score_records_with_bundle(recs, linktype)
        src_dst = _rt.packet_addresses(recs[0][2], linktype) if recs else (None, None)
        is_benign_file = "benign" in path.name.lower()
        return self._make_window_from_slice(
            window_idx=0,
            t_offset_s=0.0,
            raw_df=raw,
            feats_df=feats,
            P=P,
            baseline=base_stats,
            baseline_feats=base_feats,
            true_attack_rows=0 if is_benign_file else len(recs),
            true_benign_rows=len(recs) if is_benign_file else 0,
            sample_src_dst=src_dst,
        )

    def replay_capture_profile(
        self,
        attack_pcap: Path | str,
        profile: ReplayProfile,
        max_packets: int | None = None,
        trace: dict[str, Any] | None = None,
    ) -> list[WindowResult]:
        """Replay a scenario timeline: benign baseline windows followed by attack windows.

        ``trace`` (optional) receives the measured ingest/preprocessing/inference
        cost of the attack capture plus the window plan.
        """
        path = Path(attack_pcap)
        if not path.exists():
            raise FileNotFoundError(f"PCAP capture not found: {path}")

        n_benign_win = max(0, min(profile.attack_start, profile.windows))
        n_attack_win = max(1, profile.windows - n_benign_win)
        per_win = max(50, int(profile.rows_per_window))

        need_benign = max(1000, n_benign_win * per_win + n_attack_win * per_win)
        b_raw, b_feats, b_P, b_recs, b_link = self._benign_prefix(need_benign)
        base_stats, base_feats = _baseline_summary(_extract_packet_telemetry(b_raw, b_feats), b_feats)

        attack_cap = max_packets if max_packets is not None else n_attack_win * per_win
        t_read = time.perf_counter()
        a_recs, a_link = self._read_pcap_records(path, max(per_win, attack_cap))
        read_ms = (time.perf_counter() - t_read) * 1000
        score_trace: dict[str, Any] = {}
        a_raw, a_feats, a_P = self._score_records_with_bundle(a_recs, a_link, trace=score_trace)
        if trace is not None:
            benign = _benign_path()
            trace.update({
                "capture_file": path.name,
                "capture_size_bytes": path.stat().st_size,
                "read_ms": round(read_ms, 2),
                **score_trace,
                "window_plan": {
                    "benign_windows": n_benign_win,
                    "attack_windows": n_attack_win,
                    "packets_per_window": per_win,
                    "window_seconds": profile.window_seconds,
                    "attack_ratio": profile.attack_ratio,
                    "benign_source": benign.name if benign else None,
                    "benign_packets_scored": int(len(b_P)),
                },
            })

        windows: list[WindowResult] = []
        t_offset = 0.0

        # 1. Pre-attack benign baseline windows (from Benign_test.pcap)
        b_cursor = 0
        for idx in range(n_benign_win):
            end = min(b_cursor + per_win, len(b_P))
            sl_raw = b_raw.iloc[b_cursor:end].reset_index(drop=True)
            sl_feats = b_feats.iloc[b_cursor:end].reset_index(drop=True)
            sl_P = b_P[b_cursor:end]
            src_dst = _rt.packet_addresses(b_recs[b_cursor][2], b_link) if b_cursor < len(b_recs) else (None, None)
            windows.append(
                self._make_window_from_slice(
                    window_idx=idx,
                    t_offset_s=t_offset,
                    raw_df=sl_raw,
                    feats_df=sl_feats,
                    P=sl_P,
                    baseline=base_stats,
                    baseline_feats=base_feats,
                    true_attack_rows=0,
                    true_benign_rows=len(sl_P),
                    sample_src_dst=src_dst,
                )
            )
            b_cursor = end % max(1, len(b_P) - per_win)
            t_offset += profile.window_seconds

        # 2. Attack windows (with real Benign_test.pcap telemetry mixed in when attack_ratio < 1.0)
        import pandas as pd

        rng = random.Random(profile.seed)
        ratio = max(0.0, min(1.0, float(profile.attack_ratio)))
        a_cursor = 0
        for w_i in range(n_attack_win):
            idx = n_benign_win + w_i
            if a_cursor >= len(a_P):
                break
            n_atk = min(max(1, int(round(per_win * ratio))), len(a_P) - a_cursor)
            n_ben = max(0, per_win - n_atk)

            a_end = a_cursor + n_atk
            sl_a_raw = a_raw.iloc[a_cursor:a_end]
            sl_a_feats = a_feats.iloc[a_cursor:a_end]
            sl_a_P = a_P[a_cursor:a_end]
            src_dst = _rt.packet_addresses(a_recs[a_cursor][2], a_link) if a_cursor < len(a_recs) else (None, None)
            a_cursor = a_end

            if n_ben > 0 and len(b_P) > n_ben:
                b_off = rng.randint(0, len(b_P) - n_ben)
                sl_raw = pd.concat([sl_a_raw, b_raw.iloc[b_off:b_off + n_ben]], ignore_index=True)
                sl_feats = pd.concat([sl_a_feats, b_feats.iloc[b_off:b_off + n_ben]], ignore_index=True)
                sl_P = np.concatenate([sl_a_P, b_P[b_off:b_off + n_ben]], axis=0)
            else:
                sl_raw = sl_a_raw.reset_index(drop=True)
                sl_feats = sl_a_feats.reset_index(drop=True)
                sl_P = sl_a_P

            windows.append(
                self._make_window_from_slice(
                    window_idx=idx,
                    t_offset_s=t_offset,
                    raw_df=sl_raw,
                    feats_df=sl_feats,
                    P=sl_P,
                    baseline=base_stats,
                    baseline_feats=base_feats,
                    true_attack_rows=n_atk,
                    true_benign_rows=n_ben,
                    sample_src_dst=src_dst,
                )
            )
            t_offset += profile.window_seconds

        return windows

    # -- public streaming / sample helpers --------------------------------
    def _score_pcap(
        self,
        pcap_path: Path,
        batch_size: int = 1000,
        max_packets: int | None = None,
    ) -> list[dict[str, Any]]:
        """Run `iomt_inference.predict_pcap_stream` over one capture; returns incident dicts."""
        bundle = self._load_bundle()
        return list(
            predict_pcap_stream(
                str(pcap_path), bundle, batch_size=batch_size, emit="all", max_packets=max_packets
            )
        )

    def detect_capture(self, pcap_path: Path | str, max_packets: int | None = None) -> list[dict[str, Any]]:
        """Score one PCAP file and return raw incident dicts."""
        return self._score_pcap(Path(pcap_path), max_packets=max_packets)

    def sample_capture(self, capture: str = "benign", rows: int = 32) -> dict[str, Any]:
        """Score a small capture prefix using the joblib bundle."""
        from agents.detector.captures import SAMPLE_CAPTURES  # noqa: E402

        if capture in SAMPLE_CAPTURES:
            path = SAMPLE_CAPTURES[capture]
        else:
            candidate = Path(capture)
            path = candidate if candidate.is_absolute() else (PCAP_TEST_DIR / capture)
        if not path.exists():
            raise FileNotFoundError(f"unknown or missing capture: {capture}")
        incidents = self.detect_capture(path, max_packets=rows)
        return {
            "capture": str(path),
            "rows": len(incidents),
            "incidents": incidents,
        }


DetectorAgent = PCAPDetector


# ---------------------------------------------------------------------------
# Module-level singleton + helpers
# ---------------------------------------------------------------------------
_detector: PCAPDetector | None = None


def get_detector() -> PCAPDetector:
    global _detector
    if _detector is None:
        _detector = PCAPDetector()
    return _detector


def detector_mode() -> str:
    """Return active detector mode ('pcap' by default, or 'legacy' if explicitly requested)."""
    raw = os.getenv("IDS_DETECTOR", "pcap").strip().lower()
    if raw == "legacy":
        return "legacy"
    return "pcap"


def multiclass_runtime_status() -> dict[str, Any]:
    """Report availability of the PCAP joblib bundle."""
    mode = detector_mode()
    try:
        get_detector()._load_bundle()
        return {"requested": mode, "available": True, "mode": mode}
    except Exception as exc:  # pragma: no cover - defensive
        return {"requested": mode, "available": False, "mode": mode, "detail": str(exc)}


def get_multiclass_detector() -> PCAPDetector:
    det = get_detector()
    try:
        det._load_bundle()
    except FileNotFoundError as exc:
        raise DetectorUnavailable(str(exc)) from exc
    return det


def evaluate_verification() -> dict[str, Any]:
    from agents.detector.verification import evaluate_verification as _ev  # noqa: E402

    return _ev()


def window_stream_payload(window: WindowResult | None) -> dict[str, Any] | None:
    """Serialize a WindowResult for SSE events and /api/detector/replay."""
    if window is None:
        return None
    h = window.hierarchy or {}
    payload: dict[str, Any] = {
        "index": window.index,
        "t_offset_s": window.t_offset_s,
        "rows": window.rows,
        "attack_rows": window.attack_rows,
        "benign_rows": window.benign_rows,
        "predicted_attack_rows": window.predicted_attack_rows,
        "p_mean": window.p_mean,
        "p_max": window.p_max,
        "is_detection": window.is_detection,
        "stats": window.stats,
    }
    if h:
        payload.update({
            "attack_variant": window.attack_variant,
            "attack_family": window.attack_family,
            "attack_subtype": window.attack_subtype,
            "attack_binary": window.attack_binary,
            "variant_confidence": h.get("chosen_variant_mean_confidence"),
            "chosen_variant_mean_confidence": h.get("chosen_variant_mean_confidence"),
            "window_mean_attack_probability": h.get("window_mean_attack_probability", window.p_mean),
            "window_max_attack_probability": h.get("window_max_attack_probability", window.p_max),
            "confidence_kind": h.get("confidence_kind", "calibrated"),
            "model_version": window.model_version,
            "feature_schema_version": window.feature_schema_version,
            "hierarchy": h,
            "top_features": window.top_features,
            "sample_row": window.sample_row,
        })
    return payload


__all__ = [
    "PCAPDetector",
    "DetectorAgent",
    "ReplayProfile",
    "WindowResult",
    "get_detector",
    "get_multiclass_detector",
    "evaluate_verification",
    "detector_mode",
    "multiclass_runtime_status",
    "DetectorUnavailable",
    "FeatureSchemaError",
    "window_stream_payload",
    "DETECTOR_BUNDLE_PATH",
    "DETECTOR_PIPELINE_PATH",
    "PCAP_TEST_DIR",
]
