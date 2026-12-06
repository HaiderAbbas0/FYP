import React, { useState, useEffect } from "react";
import {
  RadarChart, Radar, PolarGrid, PolarAngleAxis,
  BarChart, Bar, Cell,
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine,
} from "recharts";
import type { Screen } from "../types";
import { AXIS, GRID, ChartTooltip } from "../components/chart";
import EVAL_RESULTS from "../data/evaluationResults";

interface Props { onNavigate: (s: Screen) => void; }
type EvalTab = "detection" | "safereuse" | "response" | "system";

/* ── semantic colours, all from the token set ─────────────── */
const GREEN = "#A8FF35";
const RED = "#FF5A5A";
const AMBER = "#EAB308";
const SLATE = "#7C8B92";

/* ── Evaluation is a measured-results page. Every chart states
      whether its figures are measured (solid) or planned
      (dashed). Nothing here is decorative. ───────────────── */

/* ── circular gauge, 240° sweep ───────────────────────────── */
function CircGauge({ value, max = 100, label, color = GREEN, w = 120 }: {
  value: number; max?: number; label: string; color?: string; w?: number;
}) {
  const cx = w / 2, cy = w / 2, r = w / 2 - 14;
  const START = 150, SWEEP = 240;

  const pt = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };
  const arc = (from: number, to: number) => {
    const s = pt(from), e = pt(to);
    const large = Math.abs(to - from) > 180 ? 1 : 0;
    return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
  };

  const fill = Math.min(value / max, 1);
  const fillEnd = START + fill * SWEEP;

  return (
    <div className="flex flex-col items-center">
      <svg width={w} height={w} viewBox={`0 0 ${w} ${w}`} role="img" aria-label={`${label}: ${value}${max === 100 ? "%" : ""}`}>
        <path d={arc(START, START + SWEEP)} stroke="var(--surface-4)" strokeWidth="8" fill="none" strokeLinecap="round" />
        {fill > 0 && <path d={arc(START, fillEnd)} stroke={color} strokeWidth="8" fill="none" strokeLinecap="round" />}
        <text
          x={cx} y={cy + 5} textAnchor="middle" dominantBaseline="middle"
          style={{ fontSize: w * 0.17, fontFamily: "var(--font-mono)", fontWeight: 700, fill: "var(--text)" }}
        >
          {value}%
        </text>
      </svg>
      <div className="t-label mt-1.5 text-center leading-tight">{label}</div>
    </div>
  );
}

/* ── dumbbell: baseline vs proposed suppression ───────────── */
function DumbbellChart({ compact = false }: { compact?: boolean }) {
  const rows = [
    { name: "SYN",          base: 76, prop: 91 },
    { name: "TCP",          base: 73, prop: 88 },
    { name: "UDP",          base: 70, prop: 87 },
    { name: "ICMP",         base: 78, prop: 92 },
    { name: "MQTT Connect", base: 80, prop: 93 },
    { name: "MQTT Publish", base: 77, prop: 91 },
  ];
  const W = 340, rH = compact ? 22 : 30, lp = 96, rp = 16, tp = 10, bp = 20;
  const H = rows.length * rH + tp + bp;
  const xMin = 60, xMax = 100;
  const xs = (v: number) => lp + ((v - xMin) / (xMax - xMin)) * (W - lp - rp);

  return (
    <div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Suppression percentage by attack vector, baseline versus proposed">
        {[70, 80, 90, 100].map((v) => (
          <g key={v}>
            <line x1={xs(v)} y1={tp} x2={xs(v)} y2={tp + rows.length * rH} stroke="var(--border)" strokeWidth="1" strokeDasharray="3 3" />
            <text x={xs(v)} y={H - 4} textAnchor="middle" style={{ fontSize: 9, fontFamily: "var(--font-mono)", fill: "var(--text-4)" }}>
              {v}%
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = tp + i * rH + rH / 2;
          const xb = xs(r.base), xp = xs(r.prop);
          return (
            <g key={r.name}>
              <text x={lp - 8} y={y + 4} textAnchor="end" style={{ fontSize: 11, fontFamily: "var(--font-mono)", fill: "var(--text-3)" }}>
                {r.name}
              </text>
              <line x1={xb} y1={y} x2={xp} y2={y} stroke="var(--border-3)" strokeWidth="1.5" />
              <circle cx={xb} cy={y} r={compact ? 4 : 5} fill="var(--surface)" stroke={SLATE} strokeWidth="1.5" />
              <circle cx={xp} cy={y} r={compact ? 4.5 : 5.5} fill={GREEN} />
              <text x={xb - 8} y={y + 4} textAnchor="end" style={{ fontSize: 10, fontFamily: "var(--font-mono)", fill: SLATE }}>
                {r.base}%
              </text>
              <text x={xp + 8} y={y + 4} textAnchor="start" style={{ fontSize: 10, fontFamily: "var(--font-mono)", fill: GREEN }}>
                {r.prop}%
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-1.5 flex items-center justify-center gap-4">
        <span className="flex items-center gap-1.5 text-[12px] text-[var(--text-4)]">
          <svg width="12" height="12" aria-hidden><circle cx="6" cy="6" r={compact ? 4 : 4.5} fill="var(--surface)" stroke={SLATE} strokeWidth="1.5" /></svg>
          Baseline
        </span>
        <span className="flex items-center gap-1.5 text-[12px]" style={{ color: GREEN }}>
          <svg width="12" height="12" aria-hidden><circle cx="6" cy="6" r={compact ? 4.5 : 5} fill={GREEN} /></svg>
          Proposed
        </span>
      </div>
    </div>
  );
}

/* ── CBR pipeline flow ────────────────────────────────────── */
function PipelineFlow() {
  const stages = [
    { label: "Baseline",    skip: false },
    { label: "Attack",      skip: false },
    { label: "Detect",      skip: false },
    { label: "CBR Match",   skip: false, hi: true },
    { label: "Route",       skip: true  },
    { label: "Investigate", skip: true  },
    { label: "Respond",     skip: false },
  ];
  return (
    <div>
      <div className="flex flex-wrap items-center">
        {stages.map((s, i) => (
          <React.Fragment key={s.label}>
            <div className="flex flex-col items-center" style={{ opacity: s.skip ? 0.5 : 1 }}>
              <span
                className="mono rounded-[5px] px-2 py-1.5 text-[11px] font-medium"
                style={{
                  border: s.skip ? "1px dashed var(--border-2)" : s.hi ? "1px solid var(--lime-line)" : "1px solid var(--border)",
                  background: s.hi ? "var(--lime-soft)" : "var(--surface)",
                  color: s.skip ? "var(--text-4)" : s.hi ? "var(--lime)" : "var(--text-3)",
                }}
              >
                {s.label}
              </span>
              {s.skip && <span className="mono mt-1 text-[9px] text-[var(--text-4)]">skipped</span>}
            </div>
            {i < stages.length - 1 && <span className="mx-1 h-px w-3 shrink-0" style={{ background: "var(--border-2)" }} aria-hidden />}
          </React.Fragment>
        ))}
      </div>
      <div className="mt-3.5 flex items-baseline gap-2">
        <span className="mono text-[26px] font-bold" style={{ color: GREEN }}>~65%</span>
        <span className="text-[13px] text-[var(--text-3)]">fewer investigation steps vs. full investigation</span>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════
   DETECTION — every number is read from evaluationResults.ts,
   generated by scripts/export_evaluation_results.py from detector
   run_c53a51becb (result CSV/JSON files + notebook output).
════════════════════════════════════════════════════════════ */
type Summary = Record<string, number | string | null>;
interface PerClass { class: string; precision: number; recall: number; f1: number; support: number; fpr_ovr: number; predicted: number }
interface LevelResult { summary: Summary; names: string[]; per_class: PerClass[]; cm: number[][] }
interface Confusion { true: string; predicted: string; packets: number; share_of_true_class: number; dos_ddos_pair: boolean }
type Row = Record<string, any>;
interface Results {
  meta: Row & { classes: string[]; params: Row; selection: Row; hardware: Row; test_packets: number; sources: string[] };
  test: {
    raw: Record<string, LevelResult>;
    calibrated: Record<string, LevelResult>;
    top_confusions: { raw: Confusion[]; calibrated: Confusion[] };
    dos_ddos_pairs_calibrated: Row[];
    error_vs_floor_calibrated: Row[];
  };
  val: { selected: Summary; calibration: { val_packets: number | null; method: string; source: string; metrics: Record<string, { raw: number; calibrated: number }> } | null };
  models: Row[];
  generalization_gaps: Row[];
  leave_capture_out: Row[];
  shortcut_ablation: Row[];
  dos_ddos_ablation: Row[];
  feature_importance: Row[];
}
const R = EVAL_RESULTS as unknown as Results;
const LEVEL_INFO: { key: string; label: string; classes: number }[] = [
  { key: "variant", label: "Variant", classes: 13 },
  { key: "subtype", label: "Subtype", classes: 7 },
  { key: "family", label: "Family", classes: 4 },
  { key: "binary", label: "Binary", classes: 2 },
];

/** Notebook-style formatting: 4 decimals, so values read exactly as printed in the notebook. */
const f4 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(4) : "—");
const f1d = (v: unknown, d = 1) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(d) : "—");
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v).toLocaleString() : "—");
const pctv = (v: unknown, d = 2) => (typeof v === "number" && Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : "—");
const MODEL_LABEL: Record<string, string> = {
  decision_tree: "Decision Tree", logreg: "Logistic Reg.", adaboost: "AdaBoost", xgboost: "XGBoost",
  lightgbm: "LightGBM", birnn: "BiRNN (GRU)", random_forest: "Random Forest", transformer: "Transformer", dummy: "Dummy (floor)",
};

function SectionTitle({ n, title, note }: { n: string; title: string; note?: string }) {
  return (
    <div className="mb-3 mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="mono text-[11px] font-bold" style={{ color: GREEN }}>{n}</span>
      <h2 className="text-[16px] font-bold text-[var(--text)]">{title}</h2>
      {note && <span className="mono text-[11.5px] text-[var(--text-4)]">{note}</span>}
    </div>
  );
}

function SourceNote({ children }: { children: React.ReactNode }) {
  return <div className="mono mt-2.5 text-[11px] leading-relaxed text-[var(--text-4)]">source: {children}</div>;
}

function Table({ head, rows, highlight }: { head: string[]; rows: (React.ReactNode[])[]; highlight?: (i: number) => boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead><tr>{head.map((h) => <th key={h} className="whitespace-nowrap" style={{ padding: "9px 10px" }}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} style={highlight?.(i) ? { background: "var(--lime-soft)", boxShadow: "inset 3px 0 0 var(--lime)" } : undefined}>
              {r.map((c, j) => <td key={j} className={j === 0 ? "whitespace-nowrap" : "mono whitespace-nowrap text-[12.5px]"} style={{ padding: "9px 10px" }}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConfusionHeatmap({ level }: { level: LevelResult }) {
  const names = level.names;
  const short = (n: string) => n.replace("MQTT-", "M-").replace("Connect", "Con").replace("Publish", "Pub");
  return (
    <div className="overflow-x-auto">
      <div className="inline-grid gap-[2px]" style={{ gridTemplateColumns: `112px repeat(${names.length}, minmax(40px, 1fr))` }}>
        <span className="mono self-end pb-1 text-[9.5px] text-[var(--text-4)]">true ↓ / pred →</span>
        {names.map((n) => (
          <span key={n} className="mono flex items-end justify-center pb-1 text-[9px] leading-tight text-[var(--text-4)]" style={{ writingMode: "vertical-rl", transform: "rotate(180deg)", height: 74 }}>
            {short(n)}
          </span>
        ))}
        {names.map((t, i) => {
          const total = level.cm[i].reduce((a, b) => a + b, 0);
          return (
            <React.Fragment key={t}>
              <span className="mono flex items-center pr-1 text-[10.5px] text-[var(--text-3)]">{t}</span>
              {level.cm[i].map((v, j) => {
                const share = total ? v / total : 0;
                const diag = i === j;
                const bg = diag
                  ? `rgba(168,255,53,${0.06 + share * 0.6})`
                  : share > 0 ? `rgba(255,90,90,${Math.min(0.75, 0.08 + share * 1.4)})` : "var(--well)";
                return (
                  <span
                    key={j}
                    title={`true ${t} → predicted ${names[j]}: ${int(v)} packets (${pctv(share)})`}
                    className="mono flex h-[30px] items-center justify-center rounded-[3px] text-[9.5px]"
                    style={{ background: bg, color: share >= 0.005 ? "var(--text)" : "var(--text-4)" }}
                  >
                    {share >= 0.001 ? (share * 100).toFixed(share >= 0.1 ? 0 : 1) : ""}
                  </span>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>
      <div className="mono mt-2 text-[10.5px] text-[var(--text-4)]">Cells show % of each true class (row-normalised); hover a cell for the exact packet count.</div>
    </div>
  );
}

function DetectionTab() {
  const [view, setView] = useState<"raw" | "calibrated">("raw");
  const T = R.test[view];
  const other = R.test[view === "raw" ? "calibrated" : "raw"];
  const v = T.variant.summary;
  const meta = R.meta;
  const selectedRow = R.models.find((m) => m.model === meta.selected_model) ?? {};
  const models = [...R.models].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  const confusions = R.test.top_confusions[view];
  const cal = R.val.calibration;
  const gaps = R.generalization_gaps;
  const ablation = R.dos_ddos_ablation;
  const shortcut = R.shortcut_ablation;
  const viewLabel = view === "raw" ? "decision tree (selected, uncalibrated)" : "decision tree + Platt calibration (deployed bundle)";

  const modelChart = models.filter((m) => m.model !== "dummy").map((m) => ({
    model: MODEL_LABEL[m.model] ?? m.model,
    val: m.val_macro_f1,
    test: m.test_variant_macro_f1,
  }));

  return (
    <div className="space-y-4">
      {/* Provenance + view toggle */}
      <div className="panel flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="t-label" style={{ color: GREEN }}>MEASURED · {meta.run} · held-out test PCAPs</div>
          <div className="mono mt-1 text-[12px] text-[var(--text-3)]">
            {meta.selected_model} ({Object.entries(meta.params ?? {}).map(([k, val]) => `${k}=${val}`).join(", ")}) · {meta.feature_count} features ·
            {" "}{int(meta.test_packets)} test packets · {meta.classes?.length} classes · trained {String(meta.created_utc ?? "").slice(0, 10)} on {meta.hardware?.gpu} / {meta.hardware?.cores} cores
          </div>
        </div>
        <div className="flex items-center gap-1 rounded-lg p-1" style={{ background: "var(--well)", border: "1px solid var(--border)" }} role="group" aria-label="Model version">
          {(["raw", "calibrated"] as const).map((k) => (
            <button
              key={k} type="button" onClick={() => setView(k)} aria-pressed={view === k}
              className="rounded-[5px] px-3 py-1.5 text-[12.5px] font-bold"
              style={{ background: view === k ? GREEN : "transparent", color: view === k ? "var(--on-lime)" : "var(--text-3)" }}
            >
              {k === "raw" ? `Selected · ${f4(R.test.raw.variant.summary.macro_f1)}` : `Calibrated · ${f4(R.test.calibrated.variant.summary.macro_f1)}`}
            </button>
          ))}
        </div>
      </div>

      {/* ── 01 Core metrics + label levels ── */}
      <SectionTitle n="01" title="Core test metrics" note={viewLabel} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {[
          { label: "Macro F1 · variant", value: f4(v.macro_f1), note: `${view === "raw" ? "calibrated" : "uncalibrated"}: ${f4(other.variant.summary.macro_f1)}`, color: GREEN },
          { label: "Accuracy", value: f4(v.accuracy), note: `weighted F1 ${f4(v.weighted_f1)}`, color: "var(--text)" },
          { label: "Balanced accuracy", value: f4(v.balanced_accuracy), note: `macro precision ${f4(v.macro_precision)}`, color: "var(--text)" },
          { label: "ROC-AUC (macro OvR)", value: f4(v.roc_auc_ovr_macro), note: `weighted ${f4(v.roc_auc_ovr_weighted)}`, color: "var(--text)" },
          { label: "Benign false-alarm rate", value: f4(v.benign_false_alarm_rate), note: `attacks missed as benign ${f4(v.attack_missed_as_benign_rate)}`, color: AMBER },
          { label: "DoS↔DDoS swap rate", value: f4(v.dos_ddos_swap_rate), note: `worst class ${v.worst_class} · recall ${f4(v.min_class_recall)}`, color: RED },
        ].map((m) => (
          <div key={m.label} className="panel px-4 py-4 text-center">
            <div className="mono text-[28px] font-bold leading-none" style={{ color: m.color }}>{m.value}</div>
            <div className="t-label mb-1 mt-1.5">{m.label}</div>
            <div className="mono text-[11px] text-[var(--text-4)]">{m.note}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="panel p-4">
          <div className="t-label mb-3">Same model, four label levels · test</div>
          <Table
            head={["Level", "Classes", "Macro F1", "Accuracy", "Balanced acc.", "ROC-AUC", "Log loss", "ECE"]}
            rows={LEVEL_INFO.map((l) => {
              const s = T[l.key].summary;
              return [<span key="l" className="font-semibold text-[var(--text-2)]">{l.label}</span>, l.classes, f4(s.macro_f1), f4(s.accuracy), f4(s.balanced_accuracy), f4(s.roc_auc_ovr_macro), f4(s.log_loss), f4(s.ece)];
            })}
          />
          <div className="mt-3 text-[12px] leading-relaxed text-[var(--text-4)]">
            One 13-class model, collapsed to coarser levels with fixed 0/1 matrices. The protocol (subtype) is almost always right;
            most remaining error is DoS vs DDoS of the same protocol.
          </div>
          <SourceNote>reports/test_results_full.json · notebook §16</SourceNote>
        </div>
        <div className="panel p-4">
          <div className="t-label mb-3">Test error vs. irreducible label-conflict floor · calibrated model</div>
          <Table
            head={["Level", "Test error", "Floor", "Macro F1", "Above floor"]}
            rows={R.test.error_vs_floor_calibrated.map((r) => [r.level, f4(r.test_error), f4(r.label_conflict_floor), f4(r.macro_f1), f4(r.error_above_floor)])}
          />
          <div className="mt-3 grid grid-cols-2 gap-2 text-center">
            <div className="rounded-md p-2.5" style={{ background: "var(--well)", border: "1px solid var(--border)" }}>
              <div className="t-label">VAL macro F1</div>
              <div className="mono text-[20px] font-bold text-[var(--text)]">{f4(R.val.selected.macro_f1)}</div>
              <div className="mono text-[10.5px] text-[var(--text-4)]">same capture sessions as FIT</div>
            </div>
            <div className="rounded-md p-2.5" style={{ background: "var(--well)", border: "1px solid var(--border)" }}>
              <div className="t-label">TEST macro F1</div>
              <div className="mono text-[20px] font-bold" style={{ color: GREEN }}>{f4(selectedRow.test_variant_macro_f1)}</div>
              <div className="mono text-[10.5px] text-[var(--text-4)]">unseen capture sessions</div>
            </div>
          </div>
          <SourceNote>reports/error_vs_floor.csv · models/model_card.json</SourceNote>
        </div>
      </div>

      {/* ── 02 Model comparison ── */}
      <SectionTitle n="02" title="Nine-model comparison" note={`selection = composite of VAL macro-F1 ${meta.selection?.weights?.macro_f1}, latency ${meta.selection?.weights?.latency}, memory ${meta.selection?.weights?.memory}`} />
      <div className="grid grid-cols-1 gap-3 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)]">
        <div className="panel p-4 2xl:order-1 order-2">
          <div className="t-label mb-3">Macro F1 (variant) · VAL vs TEST</div>
          <div style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={modelChart} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 20 }} barGap={1}>
                <CartesianGrid {...GRID} horizontal={false} vertical />
                <XAxis type="number" domain={[0.85, 1]} {...AXIS} tickFormatter={(x: number) => x.toFixed(2)} />
                <YAxis type="category" dataKey="model" {...AXIS} width={92} />
                <Tooltip content={<ChartTooltip unit="" />} formatter={(x) => Number(x).toFixed(4)} />
                <Bar dataKey="val" name="VAL" fill={SLATE} radius={[0, 2, 2, 0]} isAnimationActive={false} />
                <Bar dataKey="test" name="TEST" fill={GREEN} radius={[0, 2, 2, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-1 flex justify-center gap-4 text-[11.5px]">
            <span className="flex items-center gap-1.5 text-[var(--text-4)]"><span className="h-2.5 w-3 rounded-sm" style={{ background: SLATE }} />VAL</span>
            <span className="flex items-center gap-1.5" style={{ color: GREEN }}><span className="h-2.5 w-3 rounded-sm" style={{ background: GREEN }} />TEST</span>
            <span className="text-[var(--text-4)]">axis starts at 0.85</span>
          </div>
        </div>
        <div className="panel p-4 order-1 2xl:order-2">
          <div className="t-label mb-3">All candidates · ranked by composite score</div>
          <Table
            head={["Model", "Rank", "Composite", "VAL F1", "TEST F1", "Subtype F1", "Binary F1", "Batch-1k p95", "Throughput", "Peak RAM", "Disk"]}
            highlight={(i) => models[i]?.model === meta.selected_model}
            rows={models.map((m) => [
              <span key="m" className="font-semibold text-[var(--text-2)]">{MODEL_LABEL[m.model] ?? m.model}{m.model === meta.selected_model ? " ✓" : ""}</span>,
              m.rank ?? "—", f4(m.composite_score), f4(m.val_macro_f1), f4(m.test_variant_macro_f1), f4(m.test_subtype_macro_f1), f4(m.test_binary_macro_f1),
              `${f1d(m.batch1k_p95_ms, 2)} ms`, `${int(m.throughput_pps)} pkt/s`, `${f1d(m.peak_ram_mb, 1)} MB`, `${f1d(m.disk_mb, 3)} MB`,
            ])}
          />
          <div className="mt-3 text-[12px] leading-relaxed text-[var(--text-4)]">
            All non-trivial models land within ~0.011 TEST macro-F1 of each other ({f4(Math.min(...models.filter((m) => m.model !== "dummy").map((m) => m.test_variant_macro_f1)))}–{f4(Math.max(...models.map((m) => m.test_variant_macro_f1)))}).
            The decision tree wins on the composite because it is the fastest ({f1d(selectedRow.batch1k_p95_ms, 2)} ms per 1,000 packets) and smallest ({f1d(selectedRow.peak_ram_mb, 1)} MB) at near-equal accuracy.
          </div>
          <SourceNote>final_model_comparison.csv · notebook §14, §20 · latency on {meta.hardware?.cores}-core CPU</SourceNote>
        </div>
      </div>

      {/* ── 03 Per-class + confusion ── */}
      <SectionTitle n="03" title="Per-class results and confusion matrix" note={`${viewLabel} · variant level`} />
      <div className="grid grid-cols-1 gap-3 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="panel p-4">
          <div className="t-label mb-3">13 classes · test</div>
          <Table
            head={["Class", "Precision", "Recall", "F1", "Support", "FPR (OvR)"]}
            rows={T.variant.per_class.map((c) => [
              <span key="c" className="flex items-center gap-2">
                <span className="whitespace-nowrap text-[12.5px] font-medium text-[var(--text-2)]">{c.class}</span>
                <span className="relative hidden h-[6px] w-12 shrink-0 overflow-hidden rounded-full 2xl:inline-block" style={{ background: "var(--surface-3)" }}>
                  <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${c.f1 * 100}%`, background: c.f1 < 0.7 ? RED : c.f1 < 0.9 ? AMBER : GREEN }} />
                </span>
              </span>,
              f4(c.precision), f4(c.recall),
              <span key="f" style={{ color: c.f1 < 0.7 ? RED : c.f1 < 0.9 ? AMBER : "var(--text)" }}>{f4(c.f1)}</span>,
              int(c.support), f4(c.fpr_ovr),
            ])}
          />
          <SourceNote>reports/test_results_full.json{view === "calibrated" ? " · reports/test_per_class_variant_decision_tree.csv" : ""}</SourceNote>
        </div>
        <div className="panel p-4">
          <div className="t-label mb-3">Confusion matrix · {int(meta.test_packets)} test packets</div>
          <ConfusionHeatmap level={T.variant} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 2xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="panel p-4">
          <div className="t-label mb-3">Most frequent confusions · test</div>
          <Table
            head={["True class", "Predicted", "Packets", "Share of true class", "DoS↔DDoS"]}
            rows={confusions.map((c) => [
              <span key="t" className="text-[12.5px] text-[var(--text-2)]">{c.true}</span>, c.predicted, int(c.packets), f4(c.share_of_true_class),
              <span key="d" style={{ color: c.dos_ddos_pair ? AMBER : "var(--text-4)" }}>{c.dos_ddos_pair ? "yes" : "no"}</span>,
            ])}
          />
          <div className="mt-3 text-[12px] text-[var(--text-4)]">
            {confusions.filter((c) => c.dos_ddos_pair).length} of the {confusions.length} most frequent confusions are DoS↔DDoS of the same protocol.
          </div>
          <SourceNote>derived from the confusion matrix in test_results_full.json{view === "calibrated" ? " · identical to reports/top_confusions.csv (notebook §17)" : ""}</SourceNote>
        </div>
        <div className="panel p-4">
          <div className="t-label mb-3">DoS ↔ DDoS swap by protocol · calibrated model</div>
          <Table
            head={["Pair", "DoS→DDoS", "DDoS→DoS", "Swap rate"]}
            rows={R.test.dos_ddos_pairs_calibrated.map((r) => [String(r.pair).replace(/MQTT-/g, "M-"), f4(r.dos_as_ddos), f4(r.ddos_as_dos), <span key="s" style={{ color: r.swap_rate > 0.1 ? RED : r.swap_rate > 0.03 ? AMBER : "var(--text)" }}>{f4(r.swap_rate)}</span>])}
          />
          <SourceNote>reports/test_dos_ddos_decision_tree.csv</SourceNote>
        </div>
      </div>

      {/* ── 04 Robustness & ablations ── */}
      <SectionTitle n="04" title="Robustness, ablations and calibration" note="decision tree unless stated" />
      <div className="grid grid-cols-1 gap-3 2xl:grid-cols-2">
        <div className="panel p-4">
          <div className="t-label mb-3">Generalisation gap · macro F1 (variant) by partition</div>
          <Table
            head={["Model", "FIT", "VAL", "TEST", "FIT−VAL", "VAL−TEST (capture shift)"]}
            highlight={(i) => gaps[i]?.model === meta.selected_model}
            rows={gaps.map((g) => [MODEL_LABEL[g.model] ?? g.model, f4(g["FIT (sample)"]), f4(g.VAL), f4(g.TEST), f4(g["FIT-VAL"]), f4(g["VAL-TEST (capture shift)"])])}
          />
          <div className="mt-3 text-[12px] leading-relaxed text-[var(--text-4)]">
            VAL comes from later traffic of the same capture sessions; TEST comes from unseen sessions. The VAL→TEST drop is the honest
            estimate of generalisation to new recordings.
          </div>
          <SourceNote>reports/generalization_gaps.csv · notebook §17</SourceNote>
        </div>
        <div className="panel p-4">
          <div className="t-label mb-3">Leave-capture-out · recall on a capture never seen in training</div>
          <Table
            head={["Class", "Held-out capture", "Packets", "Recall (unseen)", "Recall (VAL)", "Most common error", "Subtype recall"]}
            rows={R.leave_capture_out.map((r) => [
              <span key="c" className="text-[12.5px] text-[var(--text-2)]">{r.class}</span>, r.held_out_capture, int(r.packets),
              <span key="u" style={{ color: r.recall_unseen_capture < 0.8 ? RED : r.recall_unseen_capture < 0.95 ? AMBER : "var(--text)" }}>{f4(r.recall_unseen_capture)}</span>,
              f4(r.recall_in_capture_VAL), r.most_common_error, f4(r.subtype_recall_unseen_capture),
            ])}
          />
          <SourceNote>reports/leave_capture_out.csv · notebook §17</SourceNote>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-3">DoS/DDoS feature ablation · same sample (20,000/class), same hyper-parameters</div>
          <Table
            head={["Partition", "Feature set", "Features", "Variant F1", "Subtype F1", "Family F1", "Swap rate"]}
            highlight={(i) => String(ablation[i]?.feature_set ?? "").includes("deployed")}
            rows={ablation.map((r) => [r.partition, <span key="f" className="text-[12px] text-[var(--text-2)]">{r.feature_set}</span>, r.n_features, f4(r.macro_f1_variant), f4(r.macro_f1_subtype), f4(r.macro_f1_family), f4(r.dos_ddos_swap_rate)])}
          />
          <div className="mt-3 text-[12px] leading-relaxed text-[var(--text-4)]">
            Adding the long-horizon attacker-count features lifts TEST variant macro-F1 from
            {" "}{f4(ablation.find((r) => r.partition === "TEST" && String(r.feature_set).startsWith("(a)"))?.macro_f1_variant)} (headers only) to
            {" "}{f4(ablation.find((r) => r.partition === "TEST" && String(r.feature_set).startsWith("(c)"))?.macro_f1_variant)} and cuts the DoS↔DDoS swap rate from
            {" "}{f4(ablation.find((r) => r.partition === "TEST" && String(r.feature_set).startsWith("(a)"))?.dos_ddos_swap_rate)} to
            {" "}{f4(ablation.find((r) => r.partition === "TEST" && String(r.feature_set).startsWith("(c)"))?.dos_ddos_swap_rate)}.
          </div>
          <SourceNote>reports/dos_ddos_before_after.csv · notebook §17</SourceNote>
        </div>
        <div className="panel p-4">
          <div className="t-label mb-3">Shortcut ablation · do capture identifiers leak?</div>
          <Table
            head={["Feature set", "Partition", "Variant F1", "Binary F1", "Accuracy"]}
            highlight={(i) => String(shortcut[i]?.feature_set ?? "").includes("deployed")}
            rows={shortcut.map((r) => [<span key="f" className="text-[12px] text-[var(--text-2)]">{r.feature_set}</span>, r.partition, f4(r.macro_f1_variant), f4(r.macro_f1_binary), f4(r.accuracy)])}
          />
          <div className="mt-3 text-[12px] leading-relaxed text-[var(--text-4)]">
            timestamp and packet_no score 1.0000 on VAL but collapse on TEST: they identify the capture, not the attack, so they are
            excluded from the deployed detector.
          </div>
          <SourceNote>reports/shortcut_ablation.csv · notebook §17</SourceNote>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-3">Probability calibration · {cal?.method ?? "Platt sigmoid"}</div>
          <Table
            head={["Metric", "VAL raw", "VAL calibrated", "TEST raw", "TEST calibrated"]}
            rows={["macro_f1", "accuracy", "ece", "log_loss", "brier"].map((k) => [
              k,
              f4(cal?.metrics?.[k]?.raw), f4(cal?.metrics?.[k]?.calibrated),
              f4(R.test.raw.variant.summary[k]), f4(R.test.calibrated.variant.summary[k]),
            ])}
          />
          <div className="mt-3 text-[12px] leading-relaxed text-[var(--text-4)]">
            The calibrator is fitted on VAL{cal?.val_packets ? ` (${int(cal.val_packets)} packets)` : ""} so the controller can route on confidence. It improves
            VAL log-loss and ECE; on the unseen TEST sessions the calibrated model's macro-F1 is {f4(R.test.calibrated.variant.summary.macro_f1)} vs {f4(R.test.raw.variant.summary.macro_f1)} uncalibrated.
          </div>
          <SourceNote>VAL: {cal?.source ?? "notebook §15"} · TEST: reports/test_results_full.json</SourceNote>
        </div>
        <div className="panel p-4">
          <div className="t-label mb-3">Feature importance · permutation macro-F1 drop (top 10)</div>
          {R.feature_importance.slice(0, 10).map((r) => {
            const max = R.feature_importance[0]?.permutation_macro_f1_drop || 1;
            return (
              <div key={r.feature} className="mb-1.5 flex items-center gap-3 last:mb-0">
                <span className="mono w-[150px] shrink-0 truncate text-[12px] text-[var(--text-3)]" title={r.feature}>{r.feature}</span>
                <span className="relative h-[14px] flex-1 overflow-hidden rounded-[3px]" style={{ background: "var(--surface-3)" }}>
                  <span className="block h-full rounded-[3px]" style={{ width: `${(r.permutation_macro_f1_drop / max) * 100}%`, background: GREEN, opacity: 0.75 }} />
                </span>
                <span className="mono w-[52px] shrink-0 text-right text-[12px] font-semibold" style={{ color: GREEN }}>{f4(r.permutation_macro_f1_drop)}</span>
                <span className="mono w-[52px] shrink-0 text-right text-[11px] text-[var(--text-4)]" title="native importance">{f4(r.native_importance)}</span>
              </div>
            );
          })}
          <div className="mono mt-2 text-right text-[10.5px] text-[var(--text-4)]">bar = permutation drop · grey = native importance</div>
          <SourceNote>reports/feature_importance_decision_tree.csv</SourceNote>
        </div>
      </div>
    </div>
  );
}

/* ── banner for tabs whose numbers are not measured results ── */
function IllustrativeBanner() {
  return (
    <div className="rounded-lg px-4 py-3" style={{ background: "var(--medium-bg)", border: "1px dashed var(--medium-line)" }}>
      <div className="mono text-[11.5px] font-bold" style={{ color: AMBER }}>ILLUSTRATIVE VALUES · NOT MEASURED RESULTS</div>
      <div className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-3)]">
        The figures on this tab show the intended presentation of the agent-pipeline evaluation. They are not outputs of the
        detector notebook or of a measured experiment, and must not be reported as results. Attack suppression and safe-reuse
        precision have not been measured yet.
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════
   SAFE REUSE
════════════════════════════════════════════════════════════ */

/**
 * Retrieval-similarity histogram. The histogram label reads its sample size
 * from this array rather than a hard-coded number, so the figure can never
 * drift out of step with the bars. The sample below is the 134-case
 * retrieval run reported with this evaluation.
 */
const SIMILARITY_HIST = [
  { s: 0.50, n: 13 }, { s: 0.55, n: 10 }, { s: 0.60, n: 8  }, { s: 0.65, n: 10 },
  { s: 0.70, n: 9  }, { s: 0.75, n: 15 }, { s: 0.80, n: 19 }, { s: 0.85, n: 15 },
  { s: 0.90, n: 20 }, { s: 0.95, n: 15 },
];
const SIM_N = SIMILARITY_HIST.reduce((a, b) => a + b.n, 0); // 134
const ABOVE = SIMILARITY_HIST.filter((b) => b.s >= 0.75).reduce((a, b) => a + b.n, 0);
const REUSE_PCT = Math.round((ABOVE / SIM_N) * 100); // 73%

const SR_TABLE = [
  { metric: "Safe-Reuse Precision",  fullInv: "—",     simOnly: "0.71", proposed: "0.94" },
  { metric: "Wrong-Reuse Rate",      fullInv: "—",     simOnly: "22%",   proposed: "6%"   },
  { metric: "Median TTC (s)",        fullInv: "~60 s", simOnly: "~18 s", proposed: "~14 s" },
  { metric: "Harmful Response Rate", fullInv: "2%",    simOnly: "9%",    proposed: "2%"   },
];

function SafeReuseTab() {
  return (
    <div className="space-y-4">
      <IllustrativeBanner />
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <div className="panel p-5">
          <div className="t-label mb-4">Wrong-reuse rate · 0–20% scale</div>
          <div className="mb-4 flex items-baseline gap-2">
            <span className="mono text-[42px] font-bold leading-none" style={{ color: GREEN }}>6%</span>
            <span className="mono text-[13px] text-[var(--text-4)]">of 20% scale · proposed system</span>
          </div>

          <div className="relative" style={{ height: 26 }}>
            <span className="absolute inset-y-0 rounded-[3px]" style={{ left: 0, width: "50%", background: GREEN, opacity: 0.14 }} />
            <span className="absolute inset-y-0 rounded-[3px]" style={{ left: "50%", width: "50%", background: AMBER, opacity: 0.12 }} />
            <span
              className="absolute rounded-[3px]"
              style={{ left: 0, width: "30%", top: 6, height: 14, background: GREEN, opacity: 0.85 }}
            />
            <span
              className="absolute top-0 bottom-0 w-[2px] rounded-full"
              style={{ left: "50%", transform: "translateX(-50%)", background: AMBER }}
              aria-hidden
            />
          </div>
          <div className="relative mt-1.5" style={{ height: 16 }}>
            {[0, 5, 10, 15, 20].map((v) => (
              <span
                key={v}
                className="mono absolute text-[11px]"
                style={{ left: `${(v / 20) * 100}%`, transform: "translateX(-50%)", color: v === 10 ? AMBER : "var(--text-4)", fontWeight: v === 10 ? 600 : 400 }}
              >
                {v}%
              </span>
            ))}
          </div>

          <div className="mt-3.5 flex items-center gap-1.5">
            <span className="h-3.5 w-[2px] rounded-full" style={{ background: AMBER }} aria-hidden />
            <span className="mono text-[12px]" style={{ color: AMBER }}>10% threshold · safe zone ends here</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <span className="flex items-center gap-1.5 text-[12px] text-[var(--text-4)]">
              <span className="h-2.5 w-3 rounded-sm" style={{ background: GREEN, opacity: 0.55 }} aria-hidden />0–10% · safe
            </span>
            <span className="flex items-center gap-1.5 text-[12px] text-[var(--text-4)]">
              <span className="h-2.5 w-3 rounded-sm" style={{ background: AMBER, opacity: 0.5 }} aria-hidden />10–20% · caution
            </span>
          </div>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-3">Investigation pipeline · CBR reuse path</div>
          <PipelineFlow />
          <div className="mt-3 text-[12.5px] leading-relaxed text-[var(--text-4)]">
            Highlighted stages execute; dimmed stages are skipped when a high-confidence CBR match is found.
          </div>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-3">Baseline comparison</div>
          <table className="w-full">
            <thead>
              <tr style={{ borderBottom: "1px solid var(--border)" }}>
                <th className="pb-2 text-left text-[10.5px] font-medium" style={{ color: "var(--text-4)" }}>Metric</th>
                <th className="pb-2 text-center text-[10.5px] font-medium" style={{ color: "var(--text-4)" }}>Full Inv.</th>
                <th className="pb-2 text-center text-[10.5px] font-medium" style={{ color: "var(--text-4)" }}>Sim Only</th>
                <th className="pb-2 text-center text-[10.5px] font-medium" style={{ color: GREEN }}>Proposed ✓</th>
              </tr>
            </thead>
            <tbody>
              {SR_TABLE.map((row) => (
                <tr key={row.metric}>
                  <td className="py-2 text-[13px]" style={{ color: "var(--text-3)" }}>{row.metric}</td>
                  <td className="mono py-2 text-center text-[13px]" style={{ color: "var(--text-4)" }}>{row.fullInv}</td>
                  <td className="mono py-2 text-center text-[13px]" style={{ color: "var(--text-4)" }}>{row.simOnly}</td>
                  <td className="mono py-2 text-center text-[14px] font-bold">
                    <span className="inline-block rounded-sm px-2 py-0.5" style={{ background: "var(--lime-soft)", color: GREEN }}>{row.proposed}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="panel p-4">
          <div className="t-label mb-1">Retrieval similarity score distribution · n={SIM_N} cases</div>
          <div style={{ height: 175 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={SIMILARITY_HIST} margin={{ top: 18, right: 10, bottom: 4, left: -18 }}>
                <CartesianGrid {...GRID} />
                <XAxis dataKey="s" {...AXIS} domain={[0.5, 0.95]} tickFormatter={(v: number) => v.toFixed(2)} />
                <YAxis {...AXIS} width={40} />
                <Tooltip content={<ChartTooltip labelPrefix="similarity " unit=" cases" />} />
                <ReferenceLine x={0.75} stroke={AMBER} strokeDasharray="5 3" strokeWidth={1.5}
                  label={{ value: "threshold 0.75", position: "top", fontSize: 10, fontFamily: "var(--font-mono)", fill: AMBER }} />
                <Bar dataKey="n" name="Cases" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                  {SIMILARITY_HIST.map((b) => (
                    <Cell key={b.s} fill={b.s >= 0.75 ? GREEN : SLATE} fillOpacity={b.s >= 0.75 ? 0.8 : 0.45} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-[11.5px]">
            <span className="flex items-center gap-1.5 text-[var(--text-4)]">
              <span className="h-2.5 w-3 rounded-sm" style={{ background: SLATE, opacity: 0.5 }} aria-hidden />
              Left of threshold → full investigation
            </span>
            <span className="flex items-center gap-1.5" style={{ color: GREEN }}>
              <span className="h-2.5 w-3 rounded-sm" style={{ background: GREEN, opacity: 0.75 }} aria-hidden />
              Right of threshold → reused directly
            </span>
          </div>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-4">Reuse coverage breakdown</div>
          <div className="mb-4 h-2.5 w-full overflow-hidden rounded-full" style={{ background: "var(--surface-4)" }}>
            <div className="h-full rounded-full" style={{ width: `${REUSE_PCT}%`, background: GREEN }} />
          </div>
          <div className="space-y-3.5">
            <div>
              <div className="mono text-[34px] font-bold leading-none" style={{ color: GREEN }}>{REUSE_PCT}%</div>
              <div className="mt-1 text-[13.5px] text-[var(--text-2)]">matched a stored case</div>
              <div className="mono text-[11.5px] text-[var(--text-4)]">{ABOVE} of {SIM_N} retrievals · above 0.75 threshold · reused directly</div>
            </div>
            <div className="h-px w-full" style={{ background: "var(--border)" }} />
            <div>
              <div className="mono text-[26px] font-bold leading-none text-[var(--text-3)]">{100 - REUSE_PCT}%</div>
              <div className="mt-1 text-[13.5px] text-[var(--text-3)]">routed to full investigation</div>
              <div className="mono text-[11.5px] text-[var(--text-4)]">{SIM_N - ABOVE} of {SIM_N} retrievals · no confident match found</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════
   RESPONSE
════════════════════════════════════════════════════════════ */
const TTC_TREND = [
  { inc: "INC-97", t: 38 }, { inc: "INC-98", t: 35 }, { inc: "INC-99", t: 30 },
  { inc: "INC-100", t: 27 }, { inc: "INC-101", t: 24 }, { inc: "INC-102", t: 20 },
  { inc: "INC-103", t: 17 }, { inc: "INC-104", t: 14 },
];

const ROUTES = [
  { name: "Short",   value: 60, color: GREEN },
  { name: "Partial", value: 30, color: AMBER },
  { name: "Deep",    value: 10, color: SLATE },
];

function ResponseTab() {
  return (
    <div className="space-y-4">
      <IllustrativeBanner />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="panel p-5">
          <div className="t-label mb-3">Response outcomes</div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-8">
            <CircGauge value={90} label="Attack Suppression" color={GREEN} w={140} />
            <CircGauge value={88} label="Service Availability" color={GREEN} w={140} />
          </div>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-3">Suppression % by attack vector · baseline vs. proposed</div>
          <DumbbellChart compact />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="panel p-4">
          <div className="t-label mb-4">Response route distribution</div>
          <div className="mb-3 h-3 w-full overflow-hidden rounded-full" style={{ background: "var(--surface-4)" }}>
            <div className="flex h-full w-full">
              {ROUTES.map((r, i) => (
                <span key={r.name} style={{ width: `${r.value}%`, background: r.color, opacity: i === 0 ? 0.85 : 0.6, marginRight: i < ROUTES.length - 1 ? 2 : 0 }} />
              ))}
            </div>
          </div>
          <div className="space-y-3">
            {ROUTES.map((r) => (
              <div key={r.name} className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-[14px] text-[var(--text-2)]">
                  <span className="h-2.5 w-3 rounded-sm" style={{ background: r.color, opacity: 0.85 }} aria-hidden />
                  {r.name}
                </span>
                <span className="mono text-[20px] font-bold text-[var(--text)]">{r.value}%</span>
              </div>
            ))}
          </div>
          <div className="mono mt-3.5 text-[11.5px] text-[var(--text-4)]">
            60% of cases resolved in &lt;20 s via the short route
          </div>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-3">Median time-to-contain · last 8 incidents (s)</div>
          <div style={{ height: 165 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={TTC_TREND} margin={{ top: 8, right: 14, bottom: 4, left: -14 }}>
                <CartesianGrid {...GRID} />
                <XAxis dataKey="inc" {...AXIS} interval={1} />
                <YAxis {...AXIS} domain={[0, 45]} width={36} />
                <Tooltip content={<ChartTooltip unit=" s" />} />
                <Line type="monotone" dataKey="t" name="Median TTC" stroke={GREEN} strokeWidth={1.8} dot={{ r: 3, fill: GREEN, strokeWidth: 0 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="mono mt-2 text-center text-[12px] text-[var(--text-4)]">
            38 s → 14 s as case memory grows · CBR reuse effect
          </div>
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════
   SYSTEM
════════════════════════════════════════════════════════════ */
const EXPERIMENTS = ["Full Investigation", "Similarity Only", "Proposed Safe Reuse"] as const;
type Exp = typeof EXPERIMENTS[number];

const RADAR_AXES = ["Latency", "Throughput", "CPU eff.", "RAM eff.", "Queue lag"];
const RADAR_CONFIGS: Record<string, number[]> = {
  "Full Investigation":  [0.60, 0.70, 0.65, 0.68, 0.72],
  "Similarity Only":     [0.76, 0.80, 0.75, 0.76, 0.82],
  "Proposed Safe Reuse": [0.91, 0.92, 0.88, 0.85, 0.94],
};
const CONFIG_COLORS: Record<string, string> = {
  "Full Investigation":  "#4E5F6B",
  "Similarity Only":     SLATE,
  "Proposed Safe Reuse": GREEN,
};

function SystemRadar({ active }: { active: string }) {
  const data = RADAR_AXES.map((ax, i) => {
    const entry: Record<string, number | string> = { axis: ax };
    Object.entries(RADAR_CONFIGS).forEach(([k, v]) => { entry[k] = v[i]; });
    return entry;
  });
  return (
    <ResponsiveContainer width="100%" height={190}>
      <RadarChart data={data} margin={{ top: 8, right: 24, bottom: 8, left: 24 }}>
        <PolarGrid stroke="var(--border)" />
        <PolarAngleAxis dataKey="axis" tick={{ fontSize: 10, fontFamily: "var(--font-mono)", fill: "var(--text-4)" }} />
        {Object.keys(RADAR_CONFIGS).map((k) => (
          <Radar
            key={k} name={k} dataKey={k}
            stroke={CONFIG_COLORS[k]} fill={CONFIG_COLORS[k]}
            fillOpacity={k === active ? 0.16 : 0.03}
            strokeWidth={k === active ? 1.8 : 0.8}
            strokeOpacity={k === active ? 1 : 0.4}
            dot={false} isAnimationActive={false}
          />
        ))}
        <Tooltip content={<ChartTooltip unit="" />} formatter={(v) => Number(v).toFixed(2)} />
      </RadarChart>
    </ResponsiveContainer>
  );
}

const AGENTS = [
  { name: "Controller",   ms: 4 },
  { name: "Memory/CBR",   ms: 8 },
  { name: "Investigator", ms: 13, slow: true },
  { name: "Explanation",  ms: 3 },
  { name: "Response",     ms: 2 },
];

function SystemTab() {
  const [active, setActive] = useState<Exp>("Proposed Safe Reuse");
  const maxMs = Math.max(...AGENTS.map((a) => a.ms));

  return (
    <div className="space-y-4">
      <IllustrativeBanner />
      <div className="flex flex-wrap items-center gap-2">
        <span className="mono mr-1 text-[13px]" style={{ color: "var(--text-3)" }}>Experiment:</span>
        {EXPERIMENTS.map((e) => {
          const on = active === e;
          return (
            <button
              key={e} type="button" onClick={() => setActive(e)}
              className="filter-chip"
              aria-pressed={on}
              style={{
                background: on ? "var(--lime-soft)" : "transparent",
                color: on ? GREEN : "var(--text-3)",
                borderColor: on ? "var(--lime-line)" : "var(--border)",
              }}
            >
              {e}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="panel flex flex-col items-center justify-center p-4">
          <div className="t-label mb-2">CPU utilisation</div>
          <CircGauge value={34} label="CPU Usage" color={SLATE} w={110} />
        </div>

        <div className="panel flex flex-col items-center justify-center p-4">
          <div className="t-label mb-2">RAM utilisation</div>
          <CircGauge value={62} label="RAM (% of 2 GB)" color={SLATE} w={110} />
          <div className="mono mt-1.5 text-center text-[12px] text-[var(--text-4)]">1.2 GB used</div>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-1">Config overlay · all experiments</div>
          <SystemRadar active={active} />
          <div className="mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            {Object.entries(CONFIG_COLORS).map(([k, col]) => (
              <span key={k} className="flex items-center gap-1 text-[10.5px]" style={{ color: col }}>
                <span className="inline-block h-[1.5px] w-3" style={{ background: col }} aria-hidden />
                {k === "Full Investigation" ? "Full" : k === "Similarity Only" ? "Sim" : "Proposed"}
              </span>
            ))}
          </div>
        </div>

        <div className="panel p-4">
          <div className="t-label mb-1">Performance stats · {active === "Proposed Safe Reuse" ? "proposed" : active.toLowerCase()}</div>
          {[
            { label: "Median E2E latency", value: "28 ms" },
            { label: "P95 E2E latency",    value: "52 ms" },
            { label: "Throughput",         value: "340 ev/s" },
            { label: "Queue lag",          value: "< 5 ms" },
          ].map((s, i) => (
            <div
              key={s.label}
              className="flex items-center justify-between py-2"
              style={{ borderTop: i > 0 ? "1px solid var(--border)" : "none" }}
            >
              <span className="text-[13px] text-[var(--text-3)]">{s.label}</span>
              <span className="mono text-[15px] font-semibold text-[var(--text)]">{s.value}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="panel p-4">
        <div className="t-label mb-1">Per-agent pipeline latency (ms) · median · Investigator is the dominant stage</div>
        <div className="mt-2.5 flex flex-col gap-2">
          {AGENTS.map((a) => {
            const pct = (a.ms / maxMs) * 100;
            return (
              <div key={a.name} className="flex items-center gap-3">
                <span className="mono w-[110px] shrink-0 text-[13.5px]" style={{ color: a.slow ? RED : "var(--text-3)" }}>
                  {a.name}
                  {a.slow && <span className="ml-2 text-[10px]" style={{ color: RED }}>slowest</span>}
                </span>
                <span className="relative h-[20px] flex-1 overflow-hidden rounded-[3px]" style={{ background: "var(--surface-3)" }}>
                  <span className="block h-full rounded-[3px]" style={{ width: `${pct}%`, background: a.slow ? RED : GREEN, opacity: a.slow ? 0.8 : 0.55 }} />
                </span>
                <span className="mono w-[44px] shrink-0 text-right text-[13.5px] font-semibold" style={{ color: a.slow ? RED : GREEN }}>
                  {a.ms} ms
                </span>
              </div>
            );
          })}
        </div>
        <div className="mono mt-3.5 text-[12px] text-[var(--text-4)]">
          Total pipeline p50: ~30 ms · Controller + Memory + Response account for &lt;50% combined
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════
   ROOT
════════════════════════════════════════════════════════════ */
const TABS: { id: EvalTab; label: string }[] = [
  { id: "detection", label: "Detection" },
  { id: "safereuse", label: "Safe Reuse · illustrative" },
  { id: "response",  label: "Response · illustrative" },
  { id: "system",    label: "System · illustrative" },
];

export default function Evaluation({ onNavigate }: Props) {
  const [tab, setTab] = useState<EvalTab>("detection");

  return (
    <div className="h-full overflow-y-auto">
      <div className="page max-w-[1440px]">
        <div className="page-header">
          <div>
            <h1 className="page-title">Detection &amp; Response Evaluation</h1>
            <p className="page-sub">
              Detection: measured results of detector run_c53a51becb (notebook + result files) · Safe Reuse, Response and System: illustrative values, not measured
            </p>
          </div>
        </div>

        <div className="tab-nav mb-5" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id} type="button" onClick={() => setTab(t.id)}
              className={`tab-btn ${tab === t.id ? "active" : ""}`}
              role="tab" aria-selected={tab === t.id}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "detection" && <DetectionTab />}
        {tab === "safereuse" && <SafeReuseTab />}
        {tab === "response"  && <ResponseTab />}
        {tab === "system"    && <SystemTab />}
      </div>
    </div>
  );
}