import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  Bar, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import type { Screen } from "../types";
import ConfirmDialog from "../components/ConfirmDialog";
import Field from "../components/Field";
import { AXIS, GRID } from "../components/chart";
import {
  cancelRun,
  getBackendStatus,
  getScenarios,
  listPcaps,
  peekPcap,
  startSimulationRun,
  subscribeRunEvents,
  type BackendStatus,
  type PcapCatalog,
  type PcapPeek,
  type ScenarioDescriptor,
} from "../api/apiService";

/**
 * Controlled attack simulation on REAL test captures.
 *
 * Every number on this page comes from the backend: the PCAP list is the
 * contents of data/test, the preview is read from the file, and the timeline is
 * the live SSE journal of the agent pipeline (detector -> memory -> planner ->
 * investigator -> explainer -> response -> policy -> actuator).
 */

interface Props { onNavigate: (s: Screen) => void; }

/* ─── Pipeline stages ──────────────────────────────────────────────────────── */
type StageKey =
  | "ingest" | "features" | "detector" | "memory" | "planner"
  | "investigator" | "explainer" | "response" | "policy" | "actuator";
type StageStatus = "pending" | "active" | "done" | "degraded" | "failed" | "skipped";

const STAGES: { key: StageKey; title: string; agent: string; what: string }[] = [
  { key: "ingest", title: "Capture ingest", agent: "Edge gateway", what: "Reads the selected PCAP from the test folder and extracts addresses, protocols and rate." },
  { key: "features", title: "Preprocessing & feature extraction", agent: "iomt_runtime", what: "Decodes each packet header and builds causal per-packet features (short + long-horizon context)." },
  { key: "detector", title: "Detection", agent: "Detector agent", what: "Calibrated 13-class model scores every packet; a window fires when mean P(attack) ≥ 0.5." },
  { key: "memory", title: "Case memory recall", agent: "Memory agent", what: "Checks the secondary cache, then the primary case store, and gates reuse of prior responses." },
  { key: "planner", title: "Planner routing", agent: "Planner / controller", what: "Decides how much reasoning the incident needs and which specialists to run." },
  { key: "investigator", title: "Investigation", agent: "Investigator + 5 specialists", what: "Log, threat-intel, device-context, traffic and history specialists run in parallel; results are fused." },
  { key: "explainer", title: "Explanation", agent: "Explainer agent", what: "Writes the human-readable rationale with the top contributing features." },
  { key: "response", title: "Response recommendation", agent: "Response agent", what: "Selects a bounded, reversible action from the safe action catalog." },
  { key: "policy", title: "Policy safety gate", agent: "Deterministic policy", what: "Eight hard rules decide whether the action may run autonomously or must escalate." },
  { key: "actuator", title: "Execution & outcome validation", agent: "Actuator + monitor", what: "Applies the action through the gateway stub, measures availability and writes the case back." },
];

const SUBS = [
  { node: "sub.log", name: "Log correlation" },
  { node: "sub.threat", name: "Threat intel" },
  { node: "sub.device", name: "Device context" },
  { node: "sub.traffic", name: "Traffic profile" },
  { node: "sub.history", name: "Recurrence history" },
];

interface Artifact { title: string; payload: any; ts: number }
interface Decision { question: string; choice: string; rationale?: string; ts: number }
interface StageLog { level: string; msg: string; ts: number }
interface StageState {
  status: StageStatus;
  startTs?: number;
  endTs?: number;
  label?: string;
  artifacts: Artifact[];
  decisions: Decision[];
  logs: StageLog[];
}
interface SubState { status: string; label?: string; summary?: string; latency?: number }
type LogType = "info" | "warn" | "crit" | "success" | "route";
interface ConsoleLine { ts: number; text: string; type: LogType }

interface RunView {
  runId: string | null;
  stages: Record<StageKey, StageState>;
  subs: Record<string, SubState>;
  windows: any[];
  console: ConsoleLine[];
  state: string | null;
  end: { outcome: string; summary: string } | null;
  manifest: any | null;
  events: any[];
  lastTs: number;
}

function emptyStages(): Record<StageKey, StageState> {
  const out = {} as Record<StageKey, StageState>;
  for (const s of STAGES) out[s.key] = { status: "pending", artifacts: [], decisions: [], logs: [] };
  return out;
}

function emptyView(runId: string | null = null): RunView {
  return { runId, stages: emptyStages(), subs: {}, windows: [], console: [], state: null, end: null, manifest: null, events: [], lastTs: 0 };
}

const NODE_TO_STAGE: Record<string, StageKey> = {
  gateway: "ingest",
  detector: "detector",
  memory: "memory",
  planner: "planner",
  investigator: "investigator",
  explainer: "explainer",
  response: "response",
  policy: "policy",
  actuator: "actuator",
};

function stageFor(node: string | undefined, v: RunView): StageKey | null {
  if (!node) return null;
  if (node.startsWith("sub.")) return "investigator";
  // Memory write-back happens after execution; show it under the last stage.
  if (node === "memory" && v.stages.actuator.status !== "pending") return "actuator";
  return NODE_TO_STAGE[node] ?? null;
}

function exitStatus(raw: string | undefined): StageStatus {
  const s = String(raw ?? "ok").toLowerCase();
  if (s === "failed" || s === "error") return "failed";
  if (s === "degraded") return "degraded";
  return "done";
}

function levelType(level: string | undefined): LogType {
  const l = String(level ?? "info").toLowerCase();
  if (l === "error" || l === "alert") return "crit";
  if (l === "warn") return "warn";
  if (l === "ok") return "success";
  if (l === "route") return "route";
  return "info";
}

function touch(v: RunView, key: StageKey, fn: (s: StageState) => StageState): RunView {
  return { ...v, stages: { ...v.stages, [key]: fn(v.stages[key]) } };
}

function activate(s: StageState, ts: number, label?: string): StageState {
  if (s.status === "pending" || s.status === "skipped") return { ...s, status: "active", startTs: s.startTs ?? ts, label: label ?? s.label };
  return { ...s, label: label ?? s.label };
}

function applyEvent(v0: RunView, ev: any): RunView {
  const type = String(ev?.type ?? "");
  const ts = Number(ev?.ts ?? v0.lastTs) || 0;
  let v: RunView = { ...v0, events: [...v0.events, ev], lastTs: Math.max(v0.lastTs, ts) };
  const say = (text: string, t: LogType = "info") => { v = { ...v, console: [...v.console, { ts, text, type: t }] }; };

  switch (type) {
    case "run.start":
      say(`Run ${ev.runId ?? v.runId} started · source=${ev.sourceMode ?? "capture_replay"}`, "info");
      break;
    case "state":
      v = { ...v, state: ev.state ?? v.state };
      say(`Controller state → ${ev.state}`, "route");
      break;
    case "node.enter": {
      const key = stageFor(ev.node, v);
      if (!key) break;
      if (String(ev.node).startsWith("sub.")) {
        const prev = v.subs[ev.node] ?? { status: "running" };
        v = { ...v, subs: { ...v.subs, [ev.node]: { ...prev, label: ev.label, status: prev.status === "running" || !prev.status ? "running" : prev.status } } };
      }
      v = touch(v, key, (s) => activate(s, ts, String(ev.node).startsWith("sub.") ? s.label : ev.label));
      // Planner has no node of its own: it is active once memory has finished.
      break;
    }
    case "node.exit": {
      const key = stageFor(ev.node, v);
      if (!key) break;
      if (String(ev.node).startsWith("sub.")) {
        v = { ...v, subs: { ...v.subs, [ev.node]: { ...(v.subs[ev.node] ?? {}), status: String(ev.status ?? "ok") } } };
        break;
      }
      v = touch(v, key, (s) => ({ ...s, status: exitStatus(ev.status), endTs: ts, startTs: s.startTs ?? ts }));
      if (ev.node === "gateway") {
        v = touch(v, "features", (s) => (s.status === "active" || s.status === "pending" ? { ...s, status: "done", endTs: s.endTs ?? ts } : s));
      }
      if (key === "memory") v = touch(v, "planner", (s) => activate(s, ts));
      break;
    }
    case "artifact": {
      const title = String(ev.title ?? "Artifact");
      if (title === "Frozen run manifest") {
        v = { ...v, manifest: ev.payload };
        break;
      }
      if (title === "Capture ingest & preprocessing") {
        const art = { title, payload: ev.payload, ts };
        v = touch(v, "ingest", (s) => ({ ...activate(s, ts), artifacts: [...s.artifacts, art] }));
        v = touch(v, "features", (s) => ({ ...s, status: "done", startTs: ts, endTs: ts, artifacts: [...s.artifacts, { title: "Preprocessing trace", payload: ev.payload?.preprocessing, ts }] }));
        const o = ev.payload?.observed_traffic ?? {};
        const p = ev.payload?.preprocessing ?? {};
        say(`[GATEWAY] Read ${fmtInt(p.packets)} packets (${fmtBytes(p.bytes)}) from ${ev.payload?.capture?.file} · victim ${o.victim_ip ?? "?"}`, "info");
        say(`[PREPROCESS] decode ${p.decode_ms} ms · ${p.feature_count} features extracted (${p.model_feature_count ?? p.feature_count} used) · ${p.model} inference ${p.inference_ms} ms`, "info");
        break;
      }
      const key = stageFor(ev.node, v);
      if (String(ev.node ?? "").startsWith("sub.")) {
        const pl = ev.payload ?? {};
        v = { ...v, subs: { ...v.subs, [ev.node]: { ...(v.subs[ev.node] ?? { status: "ok" }), summary: pl.summary, latency: pl.latency_ms, status: pl.status ?? v.subs[ev.node]?.status ?? "ok" } } };
      }
      if (key) v = touch(v, key, (s) => ({ ...activate(s, ts), artifacts: [...s.artifacts, { title, payload: ev.payload, ts }] }));
      if (title === "Detector evidence") {
        const pl = ev.payload ?? {};
        say(`[DETECTOR] ${pl.attack_variant ?? "?"} · confidence ${num(pl.variant_confidence, 3)} · window w${pl.window_index}`, "crit");
      } else if (title === "Response recommendation") {
        say(`[RESPONSE] Recommended ${ev.payload?.action ?? "?"}`, "info");
      } else if (title === "Outcome validation") {
        say(`[VALIDATOR] Outcome ${ev.payload?.outcome ?? "?"}`, "success");
      }
      break;
    }
    case "decision": {
      const key = stageFor(ev.node, v) ?? "planner";
      const d: Decision = { question: ev.question ?? "", choice: ev.choice ?? "", rationale: ev.rationale, ts };
      v = touch(v, key, (s) => ({ ...activate(s, ts), decisions: [...s.decisions, d] }));
      if (key === "planner") v = touch(v, "planner", (s) => ({ ...s, status: "done", endTs: ts }));
      say(`[${String(ev.node ?? "planner").toUpperCase()}] ${d.question} → ${d.choice}`, d.choice === "ESCALATE" ? "warn" : "route");
      break;
    }
    case "fallback": {
      const key = stageFor(ev.node, v);
      if (key) v = touch(v, key, (s) => ({ ...s, logs: [...s.logs, { level: "warn", msg: `${ev.trigger ?? "Fallback"} — ${ev.action ?? ""}`, ts }] }));
      say(`[FALLBACK · ${ev.node}] ${ev.trigger ?? ""}`, "warn");
      break;
    }
    case "log": {
      const agent = String(ev.agent ?? "agent");
      const key = stageFor(agent === "monitor" ? undefined : agent, v);
      if (key) v = touch(v, key, (s) => ({ ...s, logs: [...s.logs, { level: ev.level ?? "info", msg: ev.msg ?? "", ts }] }));
      say(`[${agent.toUpperCase()}] ${ev.msg ?? ""}`, levelType(ev.level));
      break;
    }
    case "window": {
      const w = ev.window ?? {};
      v = { ...v, windows: [...v.windows, w] };
      v = touch(v, "detector", (s) => activate(s, ts));
      break;
    }
    case "run.end": {
      const stages = { ...v.stages };
      for (const s of STAGES) {
        const st = stages[s.key];
        if (st.status === "pending") stages[s.key] = { ...st, status: "skipped" };
        else if (st.status === "active") stages[s.key] = { ...st, status: "done", endTs: st.endTs ?? ts };
      }
      v = { ...v, stages, end: { outcome: String(ev.outcome ?? "UNVALIDATED"), summary: String(ev.summary ?? "") } };
      say(`[RUN-END] outcome=${ev.outcome ?? "?"} · ${ev.summary ?? ""}`, ev.outcome === "SUCCESS" ? "success" : "warn");
      break;
    }
    default:
      break;
  }
  return v;
}

type Action = { kind: "reset"; runId: string | null } | { kind: "event"; ev: any };
function reducer(v: RunView, a: Action): RunView {
  if (a.kind === "reset") return emptyView(a.runId);
  return applyEvent(v, a.ev);
}

/* ─── Formatting helpers ───────────────────────────────────────────────────── */
function fmtInt(n: any): string {
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x).toLocaleString() : "—";
}
function fmtBytes(n: any): string {
  const x = Number(n);
  if (!Number.isFinite(x)) return "—";
  if (x >= 1e9) return `${(x / 1e9).toFixed(2)} GB`;
  if (x >= 1e6) return `${(x / 1e6).toFixed(1)} MB`;
  if (x >= 1e3) return `${(x / 1e3).toFixed(1)} KB`;
  return `${x} B`;
}
function num(n: any, d = 2): string {
  const x = Number(n);
  return Number.isFinite(x) ? x.toFixed(d) : "—";
}
function pct(n: any, d = 0): string {
  const x = Number(n);
  return Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : "—";
}
function dur(s?: StageState): string {
  if (!s || s.startTs === undefined || s.endTs === undefined) return "";
  const ms = Math.max(0, (s.endTs - s.startTs) * 1000);
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}
function art(s: StageState, title: string): any {
  return s.artifacts.find((a) => a.title === title)?.payload;
}

const STATUS_STYLE: Record<StageStatus, { color: string; bg: string; line: string; label: string }> = {
  pending: { color: "var(--text-4)", bg: "var(--well)", line: "var(--border)", label: "Waiting" },
  active: { color: "var(--lime)", bg: "var(--lime-soft)", line: "var(--lime-line)", label: "Running" },
  done: { color: "var(--success)", bg: "var(--low-bg)", line: "var(--low-line)", label: "Done" },
  degraded: { color: "var(--warning)", bg: "var(--medium-bg)", line: "var(--medium-line)", label: "Degraded" },
  failed: { color: "var(--critical)", bg: "var(--critical-bg)", line: "var(--critical-line)", label: "Failed" },
  skipped: { color: "var(--text-4)", bg: "var(--well)", line: "var(--border)", label: "Not reached" },
};

const LOG_COLOR: Record<LogType, string> = {
  info: "var(--text-2)",
  warn: "var(--medium)",
  crit: "var(--critical)",
  success: "var(--lime)",
  route: "var(--info)",
};

const PACKET_OPTIONS = [1200, 3000, 6000, 12000] as const;
const SPEED_OPTIONS = [
  { label: "Slow", value: 1 },
  { label: "Normal", value: 4 },
  { label: "Fast", value: 12 },
] as const;
const ROLE_KEYS = ["low", "medium", "high"] as const;
const SIM_KEY = "medisoc_sim_run";

/* ─── Small UI pieces ──────────────────────────────────────────────────────── */
function Segmented<T extends string | number>({
  options, value, onChange, ariaLabel, disabled,
}: {
  options: readonly { label: string; value: T; sub?: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <div
      className="grid gap-1.5 p-1"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`, background: "var(--well)", border: "1px solid var(--border)", borderRadius: 8, opacity: disabled ? 0.6 : 1 }}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={String(o.value)}
            type="button"
            disabled={disabled}
            onClick={() => onChange(o.value)}
            aria-pressed={on}
            className="rounded-[5px] px-1 py-2 text-center transition-colors"
            style={{ background: on ? "var(--lime)" : "transparent", color: on ? "var(--on-lime)" : "var(--text-3)" }}
          >
            <div className="text-[13px] font-bold leading-tight">{o.label}</div>
            {o.sub && <div className="mono mt-0.5 truncate text-[10.5px] leading-tight" style={{ opacity: 0.8 }}>{o.sub}</div>}
          </button>
        );
      })}
    </div>
  );
}

function Chip({ children, tone = "default" }: { children: React.ReactNode; tone?: "default" | "lime" | "crit" | "warn" | "ok" }) {
  const t = {
    default: { bg: "var(--surface-3)", line: "var(--border-2)", c: "var(--text-3)" },
    lime: { bg: "var(--lime-soft)", line: "var(--lime-line)", c: "var(--lime)" },
    crit: { bg: "var(--critical-bg)", line: "var(--critical-line)", c: "var(--critical)" },
    warn: { bg: "var(--medium-bg)", line: "var(--medium-line)", c: "var(--medium)" },
    ok: { bg: "var(--low-bg)", line: "var(--low-line)", c: "var(--success)" },
  }[tone];
  return (
    <span className="mono inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold" style={{ background: t.bg, border: `1px solid ${t.line}`, color: t.c }}>
      {children}
    </span>
  );
}

function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (!shown.length) return null;
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
      {shown.map(([k, val]) => (
        <div key={k} className="flex items-baseline justify-between gap-3 border-b py-1 text-[12.5px]" style={{ borderColor: "var(--border)" }}>
          <span className="text-[var(--text-4)]">{k}</span>
          <span className="mono text-right font-semibold text-[var(--text-2)]">{val}</span>
        </div>
      ))}
    </div>
  );
}

function JsonBlock({ title, payload }: { title: string; payload: any }) {
  return (
    <details className="rounded-md" style={{ background: "var(--well)", border: "1px solid var(--border)" }}>
      <summary className="mono cursor-pointer px-3 py-2 text-[11.5px] font-semibold text-[var(--text-3)]">{title} · raw JSON</summary>
      <pre className="mono max-h-[320px] overflow-auto px-3 pb-3 text-[11px] leading-relaxed text-[var(--text-3)]">{JSON.stringify(payload, null, 2)}</pre>
    </details>
  );
}

/* ─── Stage summaries and details ──────────────────────────────────────────── */
function stageSummary(key: StageKey, s: StageState, v: RunView): string {
  const ingest = art(v.stages.ingest, "Capture ingest & preprocessing");
  switch (key) {
    case "ingest": {
      if (!ingest) return s.status === "pending" ? "" : "Reading capture…";
      const o = ingest.observed_traffic ?? {};
      const p = ingest.preprocessing ?? {};
      return `${fmtInt(p.packets)} packets · ${fmtBytes(p.bytes)} read in ${num(p.read_ms, 1)} ms · victim ${o.victim_ip ?? "?"} · ${o.distinct_sources_to_victim ?? "?"} source(s)`;
    }
    case "features": {
      const p = ingest?.preprocessing;
      if (!p) return "";
      return `decode ${num(p.decode_ms, 1)} ms · ${p.feature_count} features (${p.model_feature_count ?? p.feature_count} to model) · featurize ${num(p.featurize_ms, 1)} ms · ${p.model} ${num(p.inference_ms, 1)} ms · ${fmtInt(p.packets_per_sec_scored)} pkt/s`;
    }
    case "detector": {
      const d = art(s, "Detector evidence");
      if (d) return `${d.attack_variant} (${d.attack_family}) · confidence ${num(d.variant_confidence, 3)} · fired at window w${d.window_index} · mean P(attack) ${num(d.window_mean_attack_probability, 3)}`;
      if (v.windows.length) {
        const w = v.windows[v.windows.length - 1];
        const total = ingest?.preprocessing?.window_plan ? ingest.preprocessing.window_plan.benign_windows + ingest.preprocessing.window_plan.attack_windows : "?";
        return `window ${v.windows.length}/${total} · P(attack) ${num(w.p_mean, 3)} · ${w.attack_variant ?? "?"}${v.end ? " · no window crossed 0.5" : ""}`;
      }
      return "";
    }
    case "memory": {
      const r = art(s, "Retrieved cases + reuse gate");
      const t = art(s, "Memory tiers");
      if (!r && !t) return s.label ?? "";
      return `answered by ${t?.answered_by ?? r?.answered_by ?? "?"} · ${t?.primary_cases_scanned ?? "?"} cases scanned · ${r?.candidates?.length ?? 0} candidate(s) · reuse band ${r?.band ?? "?"}`;
    }
    case "planner":
      return s.decisions.map((d) => d.choice).join(" → ");
    case "investigator": {
      const r = art(s, "Structured investigation result");
      const subs = SUBS.map((x) => v.subs[x.node]).filter(Boolean);
      const okN = subs.filter((x) => x && ["ok", "done", "completed"].includes(String(x.status))).length;
      const head = subs.length ? `${okN}/${SUBS.length} specialists ok` : "";
      return [head, r ? `confirmed ${r.confirmed_family} · mode ${r.mode} · ${r.evidence_gaps?.length ?? 0} evidence gap(s)` : ""].filter(Boolean).join(" · ");
    }
    case "explainer": {
      const e = art(s, "Explanation (detailed)") ?? s.artifacts[0]?.payload;
      return e?.text ? `${String(e.text).slice(0, 150)}${String(e.text).length > 150 ? "…" : ""}` : "";
    }
    case "response": {
      const r = art(s, "Response recommendation");
      return r ? `${r.action} · ${r.reversible ? "reversible" : "not reversible"} · selected by ${r.selector}` : "";
    }
    case "policy": {
      const p = art(s, "Policy check results");
      const d = s.decisions[0];
      if (!p && !d) return "";
      const checks: any[] = p?.checks ?? [];
      const pass = checks.filter((c) => c.result === "PASS").length;
      return `${d?.choice ?? p?.verdict ?? "?"} · ${pass}/${checks.length} rules passed`;
    }
    case "actuator": {
      const o = art(s, "Outcome validation");
      const r = art(s, "Executor receipt");
      const a = art(s, "Availability probe (measured)");
      if (!o && !r) return v.end && s.status === "skipped" ? "No action executed" : "";
      return [r ? `executor ${r.status} (${r.mode})` : "", o ? `outcome ${o.outcome}` : "", a ? `availability after action ${a.post_action_availability_pct ?? "—"}%` : ""].filter(Boolean).join(" · ");
    }
  }
  return "";
}

function StageDetails({ stageKey, s, v }: { stageKey: StageKey; s: StageState; v: RunView }) {
  const ingest = art(v.stages.ingest, "Capture ingest & preprocessing");
  let facts: [string, React.ReactNode][] = [];
  let extra: React.ReactNode = null;

  if (stageKey === "ingest" && ingest) {
    const c = ingest.capture ?? {};
    const o = ingest.observed_traffic ?? {};
    const t = ingest.target ?? {};
    facts = [
      ["File", c.file],
      ["File size", fmtBytes(c.size_bytes)],
      ["Format / link type", `${c.format} / ${c.linktype}`],
      ["Label from filename", c.ground_truth_from_filename?.variant ?? "—"],
      ["Packets read", fmtInt(o.packets_read)],
      ["Capture duration", `${num(o.duration_s, 3)} s`],
      ["Packet rate", o.packets_per_sec ? `${fmtInt(o.packets_per_sec)} pkt/s` : "—"],
      ["Mean frame length", `${num(o.mean_frame_len, 1)} B`],
      ["Victim IP (most targeted)", `${o.victim_ip ?? "?"} (${pct(o.victim_share)})`],
      ["Sources → victim", fmtInt(o.distinct_sources_to_victim)],
      ["Target role", `${t.device_id} · ${t.role} · ${t.criticality}`],
      ["SYN-only packets", fmtInt(o.tcp_syn_only_packets)],
    ];
    extra = (
      <div className="mt-3 flex flex-wrap gap-1.5">
        {Object.entries(o.protocols ?? {}).map(([k, n]) => <Chip key={k}>{k} {fmtInt(n)}</Chip>)}
        {(o.top_sources_to_victim ?? []).map((x: any) => <Chip key={x.ip} tone="crit">{x.ip} · {fmtInt(x.packets)}</Chip>)}
      </div>
    );
  } else if (stageKey === "features" && ingest?.preprocessing) {
    const p = ingest.preprocessing;
    const plan = p.window_plan ?? {};
    facts = [
      ["Packets decoded", fmtInt(p.packets)],
      ["Malformed packets", fmtInt(p.malformed_packets)],
      ["Decode (headers)", `${num(p.decode_ms, 2)} ms`],
      ["Feature extraction", `${num(p.featurize_ms, 2)} ms`],
      ["Features per packet", p.model_feature_count ? `${p.feature_count} extracted → ${p.model_feature_count} used by model` : p.feature_count],
      ["Context window", `${p.context_packets} pkts short · ${fmtInt(p.long_context_packets)} pkts long-horizon`],
      ["Model", `${p.model} (${p.model_kind})`],
      ["Inference", `${num(p.inference_ms, 2)} ms`],
      ["Calibration", p.calibrated ? `Platt sigmoid · ${num(p.calibration_ms, 2)} ms` : "none"],
      ["Throughput", `${fmtInt(p.packets_per_sec_scored)} pkt/s`],
      ["Window plan", `${plan.benign_windows} benign + ${plan.attack_windows} attack × ${fmtInt(plan.packets_per_window)} pkts`],
      ["Baseline source", plan.benign_source ?? "—"],
    ];
    extra = p.classes ? <div className="mt-3 flex flex-wrap gap-1.5">{p.classes.map((c: string) => <Chip key={c}>{c}</Chip>)}</div> : null;
  } else if (stageKey === "detector") {
    const d = art(s, "Detector evidence");
    if (d) {
      const gt = d.ground_truth;
      facts = [
        ["Predicted variant", d.attack_variant],
        ["Subtype / family", `${d.attack_subtype} / ${d.attack_family}`],
        ["Variant confidence (calibrated)", num(d.variant_confidence, 4)],
        ["Window mean P(attack)", num(d.window_mean_attack_probability, 4)],
        ["Window max P(attack)", num(d.max_attack_probability, 4)],
        ["Trigger window", `w${d.window_index} · ${fmtInt(d.flows_classified_attack)}/${fmtInt(d.flows_scored)} packets attack`],
        ["Label from filename", gt?.label_from_filename ?? "—"],
        ["Match", gt ? (gt.variant_match ? "variant ✓" : gt.family_match ? "family ✓, variant ✗" : "✗ mismatch") : "—"],
        ["Model version", d.model_version],
      ];
    }
    extra = (
      <div className="mt-3 overflow-x-auto">
        <table className="data-table">
          <thead><tr><th>Window</th><th>Phase</th><th>Packets</th><th>Pred. attack</th><th>Mean P(attack)</th><th>Dominant class</th><th>Class counts</th></tr></thead>
          <tbody>
            {v.windows.map((w) => {
              const benignLead = ingest?.preprocessing?.window_plan ? w.index < ingest.preprocessing.window_plan.benign_windows : w.attack_rows === 0;
              return (
                <tr key={w.index} style={{ boxShadow: w.is_detection ? "inset 3px 0 0 var(--critical)" : undefined }}>
                  <td className="mono">w{w.index}</td>
                  <td className="mono text-[12px]" style={{ color: benignLead ? "var(--success)" : "var(--critical)" }}>{benignLead ? "benign baseline" : "selected capture"}</td>
                  <td className="mono">{fmtInt(w.rows)}</td>
                  <td className="mono">{fmtInt(w.predicted_attack_rows)}</td>
                  <td className="mono" style={{ color: w.p_mean >= 0.5 ? "var(--critical)" : "var(--success)" }}>{num(w.p_mean, 3)}</td>
                  <td className="mono">{w.attack_variant ?? "—"}</td>
                  <td className="mono text-[11px] text-[var(--text-4)]">
                    {Object.entries(w.hierarchy?.variant_counts ?? {})
                      .sort((a, b) => Number(b[1]) - Number(a[1]))
                      .slice(0, 3)
                      .map(([k, n]) => `${k} ${n}`)
                      .join(" · ")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {d?.top_features?.length ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            <span className="t-label mr-1 self-center">Top features</span>
            {d.top_features.slice(0, 8).map((f: any) => <Chip key={String(f.feature ?? f)}>{String(f.feature ?? f)}{f.z !== undefined ? ` z=${num(f.z, 1)}` : ""}</Chip>)}
          </div>
        ) : null}
      </div>
    );
  } else if (stageKey === "memory") {
    const r = art(s, "Retrieved cases + reuse gate");
    const t = art(s, "Memory tiers");
    facts = [
      ["Answered by", t?.answered_by],
      ["Cache lookup", t ? `${t.cache_lookup_us} µs over ${t.cache_entries_scored} entries` : undefined],
      ["Primary scan", t ? `${t.primary_cases_scanned} cases · ${t.primary_lookup_us} µs` : undefined],
      ["Reuse band", r?.band],
      ["Source cardinality", r?.source_cardinality],
    ];
    if (r?.candidates?.length) {
      extra = (
        <div className="mt-3 overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>Case</th><th>Device</th><th>Similarity</th><th>Reliability</th><th>Prior response</th><th>Gate</th></tr></thead>
            <tbody>
              {r.candidates.map((c: any) => (
                <tr key={c.case_id}>
                  <td className="mono">{c.case_id}</td>
                  <td className="mono text-[12px]">{c.device_type} · {c.device_criticality}</td>
                  <td className="mono">{num(c.similarity, 3)}</td>
                  <td className="mono">{num(c.reliability, 2)}</td>
                  <td className="text-[12px]">{c.executed_response}</td>
                  <td className="mono text-[12px]" style={{ color: c.gate === "BLOCK" ? "var(--critical)" : "var(--success)" }} title={c.reason}>{c.gate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
  } else if (stageKey === "investigator") {
    const r = art(s, "Structured investigation result");
    facts = [
      ["Mode", r?.mode],
      ["Confirmed family", r?.confirmed_family],
      ["Severity", r?.severity],
      ["Confidence source", r?.confidence_source],
      ["Evidence gaps", r?.evidence_gaps?.join("; ")],
    ];
    extra = (
      <>
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-5">
          {SUBS.map((x) => {
            const sub = v.subs[x.node];
            const st = String(sub?.status ?? "waiting");
            const okish = ["ok", "done", "completed"].includes(st);
            const color = !sub ? "var(--text-4)" : okish ? "var(--success)" : st === "running" ? "var(--lime)" : "var(--warning)";
            return (
              <div key={x.node} className="rounded-md p-2.5" style={{ background: "var(--well)", border: "1px solid var(--border)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--text-2)]">{x.name}</span>
                  <span className="mono text-[10.5px] font-bold uppercase" style={{ color }}>{st}</span>
                </div>
                {sub?.latency !== undefined && <div className="mono mt-0.5 text-[10.5px] text-[var(--text-4)]">{fmtInt(sub.latency)} ms</div>}
                {sub?.summary && <div className="mt-1.5 text-[11.5px] leading-snug text-[var(--text-3)]">{sub.summary}</div>}
              </div>
            );
          })}
        </div>
        {r?.narrative && <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--text-3)]">{r.narrative}</p>}
        {r?.response_constraints?.length ? (
          <ul className="mt-2 list-disc pl-5 text-[12px] text-[var(--text-3)]">{r.response_constraints.map((c: string) => <li key={c}>{c}</li>)}</ul>
        ) : null}
      </>
    );
  } else if (stageKey === "explainer") {
    const e = art(s, "Explanation (detailed)") ?? s.artifacts[0]?.payload;
    facts = [["Depth", e?.depth], ["Generated by", e?.generated_by]];
    extra = e?.text ? <p className="mt-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--text-2)]">{e.text}</p> : null;
  } else if (stageKey === "response") {
    const r = art(s, "Response recommendation");
    facts = [
      ["Action", r?.action],
      ["Duration", r?.duration_s !== undefined ? `${r.duration_s} s` : undefined],
      ["Reversible", r ? (r.reversible ? "yes" : "no") : undefined],
      ["Selector", r?.selector],
      ["Prior case action", r?.prior_case_action ?? (r ? "none" : undefined)],
    ];
    extra = r?.rationale ? <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--text-3)]">{r.rationale}</p> : null;
  } else if (stageKey === "policy") {
    const p = art(s, "Policy check results");
    facts = [["Verdict", s.decisions[0]?.choice ?? p?.verdict], ["Executed action", p?.executed_action ?? "none"]];
    extra = p?.checks?.length ? (
      <div className="mt-3 space-y-1">
        {p.checks.map((c: any) => (
          <div key={c.rule} className="flex items-start gap-2 text-[12.5px]">
            <span className="mono w-11 shrink-0 font-bold" style={{ color: c.result === "PASS" ? "var(--success)" : "var(--critical)" }}>{c.result}</span>
            <span className="text-[var(--text-2)]">{c.rule}</span>
            {c.detail && <span className="mono ml-auto text-[11px] text-[var(--text-4)]">{c.detail}</span>}
          </div>
        ))}
      </div>
    ) : null;
  } else if (stageKey === "actuator") {
    const o = art(s, "Outcome validation");
    const r = art(s, "Executor receipt");
    const a = art(s, "Availability probe (measured)");
    facts = [
      ["Executor", r ? `${r.status} · ${r.mode}${r.simulated ? " (simulated)" : ""}` : undefined],
      ["Action", r?.action],
      ["Outcome", o?.outcome],
      ["Basis", o?.basis],
      ["Containment latency", o?.containment_latency_s !== undefined && o?.containment_latency_s !== null ? `${num(o.containment_latency_s, 2)} s` : undefined],
      ["Availability baseline / attack / after", a ? `${a.baseline_availability_pct ?? "—"}% / ${a.during_attack_availability_pct ?? "—"}% / ${a.post_action_availability_pct ?? "—"}%` : undefined],
      ["Malicious traffic drop", o?.malicious_traffic_drop_pct !== undefined && o?.malicious_traffic_drop_pct !== -1 ? `${o.malicious_traffic_drop_pct}%` : o ? "not measured" : undefined],
    ];
  }

  const decisions = stageKey === "policy" ? [] : s.decisions;
  const rawArtifacts = s.artifacts;
  return (
    <div className="mt-3 space-y-3 border-t pt-3" style={{ borderColor: "var(--border)" }}>
      <Facts rows={facts} />
      {extra}
      {decisions.map((d, i) => (
        <div key={i} className="rounded-md p-3" style={{ background: "var(--info-bg)", border: "1px solid var(--info-line)" }}>
          <div className="text-[12px] text-[var(--text-3)]">{d.question}</div>
          <div className="mono mt-0.5 text-[13px] font-bold" style={{ color: "var(--info)" }}>{d.choice}</div>
          {d.rationale && <div className="mt-1 text-[12px] leading-relaxed text-[var(--text-3)]">{d.rationale}</div>}
        </div>
      ))}
      {s.logs.length > 0 && (
        <div className="mono space-y-0.5 text-[11.5px]">
          {s.logs.map((l, i) => (
            <div key={i} style={{ color: LOG_COLOR[levelType(l.level)] }}>+{num(l.ts, 2)}s {l.msg}</div>
          ))}
        </div>
      )}
      {rawArtifacts.length > 0 && (
        <div className="space-y-1.5">
          {rawArtifacts.map((a, i) => <JsonBlock key={`${a.title}-${i}`} title={a.title} payload={a.payload} />)}
        </div>
      )}
    </div>
  );
}

/* ─── Page ─────────────────────────────────────────────────────────────────── */
export default function AttackSimulation({ onNavigate }: Props) {
  const [catalog, setCatalog] = useState<PcapCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [scenarios, setScenarios] = useState<ScenarioDescriptor[]>([]);

  const [pcapFile, setPcapFile] = useState<string>("");
  const [role, setRole] = useState<(typeof ROLE_KEYS)[number]>("medium");
  const [packets, setPackets] = useState<number>(3000);
  const [speed, setSpeed] = useState<number>(4);
  const [useLlm, setUseLlm] = useState(false);

  const [peek, setPeek] = useState<PcapPeek | null>(null);
  const [peekError, setPeekError] = useState<string | null>(null);
  const [peekLoading, setPeekLoading] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [runConfig, setRunConfig] = useState<any>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [view, dispatch] = useReducer(reducer, emptyView());
  const unsubRef = useRef<(() => void) | null>(null);
  const consoleRef = useRef<HTMLDivElement | null>(null);

  const running = !!view.runId && !view.end;

  const refreshStatus = useCallback(async () => {
    const [cat, st, sc] = await Promise.all([listPcaps(), getBackendStatus(), getScenarios()]);
    if (cat.data) {
      setCatalog(cat.data);
      setCatalogError(null);
      setPcapFile((cur) => {
        if (cur && cat.data!.files.some((f) => f.name === cur)) return cur;
        const firstAttack = cat.data!.files.find((f) => !f.is_benign && f.label.in_scope);
        return firstAttack?.name ?? cat.data!.files[0]?.name ?? "";
      });
    } else {
      setCatalogError(cat.error);
    }
    setStatus(st);
    if (sc.data) setScenarios(sc.data);
  }, []);

  const subscribe = useCallback((runId: string) => {
    unsubRef.current?.();
    dispatch({ kind: "reset", runId });
    unsubRef.current = subscribeRunEvents(runId, (ev) => dispatch({ kind: "event", ev }));
  }, []);

  useEffect(() => {
    refreshStatus();
    // Re-attach to a run started earlier in this browser session (the SSE
    // stream replays the full journal from the first event).
    try {
      const saved = JSON.parse(sessionStorage.getItem(SIM_KEY) ?? "null");
      if (saved?.runId) {
        setRunConfig(saved.config ?? null);
        setStartedAt(saved.startedAt ?? null);
        if (saved.config?.pcap_file) setPcapFile(saved.config.pcap_file);
        if (saved.config?.scenario) setRole(saved.config.scenario);
        if (saved.config?.max_packets) setPackets(saved.config.max_packets);
        subscribe(saved.runId);
      }
    } catch {
      /* ignore */
    }
    return () => unsubRef.current?.();
  }, [refreshStatus, subscribe]);

  // Real preview of the selected capture.
  useEffect(() => {
    if (!pcapFile) { setPeek(null); return; }
    let alive = true;
    setPeekLoading(true);
    setPeekError(null);
    peekPcap(pcapFile, packets).then((res) => {
      if (!alive) return;
      setPeekLoading(false);
      if (res.data) setPeek(res.data);
      else { setPeek(null); setPeekError(res.error); }
    });
    return () => { alive = false; };
  }, [pcapFile, packets]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [running]);

  useEffect(() => {
    const el = consoleRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [view.console.length]);

  // Auto-expand the stage that is currently running.
  const activeStage = STAGES.find((s) => view.stages[s.key].status === "active")?.key;
  useEffect(() => {
    if (activeStage) setExpanded((e) => (e[activeStage] === undefined ? { ...e, [activeStage]: true } : e));
  }, [activeStage]);

  const llmConfigured = !!status?.health?.llm?.configured;
  const selected = catalog?.files.find((f) => f.name === pcapFile);
  const scenarioByKey = useMemo(() => Object.fromEntries(scenarios.map((s) => [s.key, s])), [scenarios]);

  const checklist = useMemo(() => {
    const h = status?.health;
    const r = status?.ready;
    return [
      { label: "Backend API reachable", ok: !!status?.reachable, detail: status?.reachable ? `${status.latencyMs} ms` : status?.error ?? "checking…", required: true },
      { label: "Database online", ok: !!r?.persistence?.available, detail: r?.persistence ? `${r.persistence.backend} · ${r.persistence.runs} runs` : "—", required: true },
      { label: "Detector bundle loaded", ok: !!h?.detector_status?.available, detail: h ? `${h.detector} mode` : "—", required: true },
      { label: "Pipeline worker running", ok: !!h?.worker, detail: h?.worker ? `${h.worker.embedded ? "embedded" : "dedicated"} · concurrency ${h.worker.concurrency}` : "—", required: true },
      { label: "Test PCAP folder found", ok: !!catalog?.dir_exists && (catalog?.files.length ?? 0) > 0, detail: catalog ? `${catalog.files.length} file(s)` : catalogError ?? "—", required: true },
      { label: "Benign baseline capture", ok: !!catalog?.benign_available, detail: catalog?.benign_file ?? "Benign_test.pcap missing", required: true },
      { label: "LLM reasoning keys", ok: llmConfigured, detail: llmConfigured ? (h?.llm?.chain ?? []).join(", ") : "optional · deterministic path", required: false },
    ];
  }, [status, catalog, catalogError, llmConfigured]);
  const blocking = checklist.filter((c) => c.required && !c.ok);
  const canRun = blocking.length === 0 && !!pcapFile && !running && !starting;

  async function handleStart() {
    setConfirmOpen(false);
    setStartError(null);
    setStarting(true);
    const config = {
      scenario: role,
      source_mode: "capture_replay" as const,
      pcap_file: pcapFile,
      max_packets: packets,
      speed,
      faults: useLlm && llmConfigured ? {} : { llmDown: true },
    };
    const res = await startSimulationRun(config);
    setStarting(false);
    if (!res.data?.run_id) {
      setStartError(res.error ?? "Backend refused the run");
      return;
    }
    const runId = res.data.run_id;
    const t0 = Date.now();
    setRunConfig(config);
    setStartedAt(t0);
    setExpanded({});
    sessionStorage.setItem(SIM_KEY, JSON.stringify({ runId, config, startedAt: t0 }));
    sessionStorage.setItem("medisoc_selected_incident_id", runId);
    subscribe(runId);
  }

  async function handleCancel() {
    if (view.runId) await cancelRun(view.runId);
  }

  function handleReset() {
    unsubRef.current?.();
    sessionStorage.removeItem(SIM_KEY);
    dispatch({ kind: "reset", runId: null });
    setRunConfig(null);
    setStartedAt(null);
    setExpanded({});
    refreshStatus();
  }

  function handleExport() {
    const det = art(view.stages.detector, "Detector evidence");
    const report = {
      generated_at: new Date().toISOString(),
      run_id: view.runId,
      request: runConfig,
      capture_preview: peek,
      outcome: view.end,
      final_state: view.state,
      detection: det ? {
        predicted_variant: det.attack_variant,
        family: det.attack_family,
        confidence: det.variant_confidence,
        trigger_window: det.window_index,
        ground_truth: det.ground_truth,
      } : null,
      stages: STAGES.map((s) => ({
        stage: s.title,
        status: view.stages[s.key].status,
        duration: dur(view.stages[s.key]),
        summary: stageSummary(s.key, view.stages[s.key], view),
      })),
      windows: view.windows,
      manifest: view.manifest,
      events: view.events,
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `medisoc-sim-${view.runId ?? "run"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Chart data from real scored windows.
  const plan = art(view.stages.ingest, "Capture ingest & preprocessing")?.preprocessing?.window_plan;
  const benignWindows: number = plan?.benign_windows ?? 0;
  const chartData = view.windows.map((w) => ({
    name: `w${w.index}`,
    attack: Number(w.predicted_attack_rows ?? 0),
    benign: Math.max(0, Number(w.rows ?? 0) - Number(w.predicted_attack_rows ?? 0)),
    p: Number(w.p_mean ?? 0),
    variant: w.attack_variant,
  }));
  const firstDetection = view.windows.find((w) => w.is_detection);
  const lastWindow = view.windows[view.windows.length - 1];
  const det = art(view.stages.detector, "Detector evidence");
  const elapsedS = startedAt ? Math.max(0, Math.round(((view.end ? startedAt + view.lastTs * 1000 + 1500 : now) - startedAt) / 1000)) : 0;
  const doneCount = STAGES.filter((s) => ["done", "degraded", "failed"].includes(view.stages[s.key].status)).length;

  const fileOptions = catalog?.files ?? [];
  const attackFiles = fileOptions.filter((f) => !f.is_benign);
  const benignFiles = fileOptions.filter((f) => f.is_benign);

  return (
    <div className="h-full overflow-y-auto">
      <div className="page max-w-[1440px]">
        <div className="page-header">
          <div>
            <div className="t-label mb-1.5" style={{ color: "var(--lime)" }}>CONTROLLED ATTACK SIMULATION · REAL TEST CAPTURES</div>
            <h1 className="page-title">PCAP Replay Through the Agent Pipeline</h1>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={refreshStatus}>Refresh folder &amp; status</button>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* ── Run setup ── */}
          <div className="panel lg:col-span-8">
            <div className="panel-head">
              <h2>Run Setup</h2>
              {catalog && <span className="mono truncate text-[11.5px] text-[var(--text-4)]" title={catalog.dir}>{catalog.dir}</span>}
            </div>
            <div className="panel-body">
              {catalog && catalog.files.length === 0 && (
                <div className="mb-5 rounded-lg p-4 text-[13px] leading-relaxed" style={{ background: "var(--medium-bg)", border: "1px solid var(--medium-line)", color: "var(--text-2)" }}>
                  No captures found. Copy your CICIoMT2024 test PCAPs (including <span className="mono">Benign_test.pcap</span>) into
                  <span className="mono"> {catalog.dir}</span>, keep their original file names, then click <b>Refresh folder &amp; status</b>.
                </div>
              )}

              <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
                <div className="md:col-span-2">
                  <Field label="TEST CAPTURE (PCAP)">
                    {(p) => (
                      <select {...p} value={pcapFile} disabled={running || !fileOptions.length} onChange={(e) => setPcapFile(e.target.value)}>
                        {!fileOptions.length && <option value="">— no captures in test folder —</option>}
                        {attackFiles.length > 0 && (
                          <optgroup label="Attack captures">
                            {attackFiles.map((f) => (
                              <option key={f.name} value={f.name}>
                                {f.name} — {f.label.in_scope ? f.label.variant : "out of scope"} · {fmtBytes(f.size_bytes)}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {benignFiles.length > 0 && (
                          <optgroup label="Benign captures">
                            {benignFiles.map((f) => (
                              <option key={f.name} value={f.name}>{f.name} — Benign · {fmtBytes(f.size_bytes)}</option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    )}
                  </Field>
                </div>

                <div className="md:col-span-2">
                  <div className="field-label">TARGET ROLE (DEVICE CRITICALITY DRIVES ROUTING)</div>
                  <Segmented
                    ariaLabel="Target role"
                    disabled={running}
                    value={role}
                    onChange={(v) => setRole(v)}
                    options={ROLE_KEYS.map((k) => {
                      const d = scenarioByKey[k]?.device;
                      return {
                        value: k,
                        label: d ? `${d.criticality} · ${d.name}` : k,
                        sub: d ? `${(d.type ?? d.device_type ?? "").replace(/-/g, " ")}` : undefined,
                      };
                    })}
                  />
                  <div className="mono mt-1.5 text-[11.5px] text-[var(--text-4)]">
                    Target IP comes from the capture: <span style={{ color: "var(--text-2)" }}>{peek?.victim_ip ?? "—"}</span>
                    {scenarioByKey[role]?.device?.clinical_role ? ` · ${scenarioByKey[role].device.clinical_role}` : ""}
                  </div>
                </div>

                <div>
                  <div className="field-label">PACKETS TO ANALYSE</div>
                  <Segmented ariaLabel="Packets" disabled={running} value={packets} onChange={setPackets}
                    options={PACKET_OPTIONS.map((n) => ({ value: n, label: n >= 1000 ? `${n / 1000}k` : String(n) }))} />
                  <div className="mono mt-1.5 text-[11.5px] text-[var(--text-4)]">{fmtInt(Math.floor(packets / 6))} packets per attack window × 6, after 2 benign windows</div>
                </div>

                <div>
                  <div className="field-label">PLAYBACK SPEED</div>
                  <Segmented ariaLabel="Speed" disabled={running} value={speed} onChange={setSpeed}
                    options={SPEED_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
                  <div className="mono mt-1.5 text-[11.5px] text-[var(--text-4)]">Paces window streaming only; scoring is real-time</div>
                </div>

                <div className="md:col-span-2 flex items-center justify-between gap-4 rounded-lg px-4 py-3" style={{ background: "var(--well)", border: "1px solid var(--border)" }}>
                  <div>
                    <div className="text-[13.5px] font-semibold text-[var(--text)]">Use LLM reasoning</div>
                    <div className="text-[12px] text-[var(--text-4)]">
                      {llmConfigured
                        ? `Investigator and Explainer call the configured LLM chain (${(status?.health?.llm?.providers ?? []).map((x: any) => x.name).join(" → ")}).`
                        : !status?.reachable
                          ? "Backend unreachable."
                          : (status?.health?.llm?.chain ?? []).length === 0
                            ? "LLM_PROVIDER_CHAIN is empty in the backend's environment — unset it and restart the backend."
                            : status?.health?.llm?.env_file_loaded === false
                              ? "Backend found no .env file — create backend/.env with GROQ_API_KEYS / GEMINI_API_KEYS, restart the backend, then click Refresh."
                              : `Backend loaded .env but found no keys for ${(status?.health?.llm?.chain ?? []).join(", ")} — check the variable names (GROQ_API_KEYS, GEMINI_API_KEYS), restart the backend, then click Refresh.`}
                    </div>
                  </div>
                  <button
                    type="button" role="switch" aria-checked={useLlm && llmConfigured} aria-label="Use LLM reasoning"
                    disabled={!llmConfigured || running}
                    onClick={() => setUseLlm((x) => !x)}
                    className="relative h-6 w-11 shrink-0 rounded-full transition-colors"
                    style={{ background: useLlm && llmConfigured ? "var(--lime)" : "var(--surface-4)", border: "1px solid var(--border-2)", opacity: llmConfigured ? 1 : 0.5 }}
                  >
                    <span className="absolute top-0.5 h-4 w-4 rounded-full transition-all" style={{ left: useLlm && llmConfigured ? 22 : 3, background: useLlm && llmConfigured ? "var(--on-lime)" : "#718578" }} />
                  </button>
                </div>
              </div>

              {/* Capture preview */}
              <div className="mt-5 rounded-lg p-4" style={{ background: "var(--well)", border: "1px solid var(--border)" }}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="t-label">Capture preview</span>
                  {selected && (selected.label.in_scope
                    ? <Chip tone={selected.is_benign ? "ok" : "crit"}>expected: {selected.label.variant}</Chip>
                    : <Chip tone="warn">{selected.label.reason}</Chip>)}
                  {peekLoading && <span className="mono text-[11.5px] text-[var(--text-4)]">reading first {fmtInt(packets)} packets…</span>}
                </div>
                {peekError && <div className="text-[12.5px]" style={{ color: "var(--critical)" }}>{peekError}</div>}
                {peek && (
                  <>
                    <Facts rows={[
                      ["Packets read", `${fmtInt(peek.packets_read)} in ${num(peek.read_ms, 1)} ms`],
                      ["Victim IP", `${peek.victim_ip ?? "—"} (${pct(peek.victim_share)})`],
                      ["Packet rate", peek.packets_per_sec ? `${fmtInt(peek.packets_per_sec)} pkt/s` : "—"],
                      ["Sources → victim", fmtInt(peek.distinct_sources_to_victim)],
                      ["File size", fmtBytes(peek.size_bytes)],
                      ["Mean frame", `${num(peek.mean_frame_len, 1)} B`],
                    ]} />
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {Object.entries(peek.protocols).map(([k, n]) => <Chip key={k}>{k} {fmtInt(n)}</Chip>)}
                      {peek.top_sources_to_victim.slice(0, 4).map((s) => <Chip key={s.ip} tone="crit">{s.ip} · {fmtInt(s.packets)}</Chip>)}
                    </div>
                  </>
                )}
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-3 border-t pt-5" style={{ borderColor: "var(--border)" }}>
                <button type="button" disabled={!canRun} onClick={() => setConfirmOpen(true)} className={`btn btn-danger ${!canRun ? "cursor-not-allowed opacity-60" : ""}`}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden><polygon points="6 4 20 12 6 20 6 4" /></svg>
                  <span>{starting ? "Starting…" : running ? "Pipeline running…" : "Run Pipeline on Capture"}</span>
                </button>
                {running && <button type="button" onClick={handleCancel} className="btn btn-secondary">Cancel run</button>}
                {view.runId && !running && <button type="button" onClick={handleReset} className="btn btn-ghost">New run</button>}
                {view.end && <button type="button" onClick={handleExport} className="btn btn-secondary">Export run report</button>}
                {view.end && det && (
                  <button type="button" onClick={() => onNavigate("incidents")} className="btn btn-ghost btn-sm ml-auto">Review in Incidents →</button>
                )}
              </div>
              {blocking.length > 0 && !running && (
                <div className="mt-3 text-[12.5px]" style={{ color: "var(--medium)" }}>Blocked by pre-flight: {blocking.map((b) => b.label).join(", ")}</div>
              )}
              {startError && <div className="mt-3 text-[12.5px]" style={{ color: "var(--critical)" }}>{startError}</div>}
            </div>
          </div>

          {/* ── Pre-flight checklist ── */}
          <div className="panel flex flex-col lg:col-span-4">
            <div className="panel-head"><h2>Pre-flight Checklist</h2></div>
            <div className="panel-body flex flex-1 flex-col justify-between">
              <ul className="space-y-3">
                {checklist.map((item) => (
                  <li key={item.label} className="flex items-start gap-3 text-[13.5px]">
                    <span className="mt-0.5 shrink-0" aria-hidden style={{ color: item.ok ? "var(--lime)" : item.required ? "var(--critical)" : "var(--text-4)" }}>
                      {item.ok ? "✓" : item.required ? "✗" : "○"}
                    </span>
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--text-2)]">{item.label}</div>
                      <div className="mono truncate text-[11.5px] text-[var(--text-4)]" title={String(item.detail)}>{item.detail}</div>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="mt-6 rounded-lg p-4" style={{ background: "var(--lime-soft)", border: "1px solid var(--lime-line)" }}>
                <div className="mono mb-1 text-[12px] font-bold" style={{ color: "var(--lime)" }}>OFFLINE REPLAY · NO LIVE TRAFFIC</div>
                <p className="text-[12.5px] leading-relaxed text-[var(--text-2)]">
                  Packets are read from the capture file and scored by the trained detector. The response is applied to the
                  in-process gateway stub only; nothing is sent onto a network.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* ── Live detection ── */}
        {view.runId && (
          <div className="panel mt-5">
            <div className="panel-head">
              <div>
                <h2>Detection on Real Packets</h2>
                <p className="mono mt-1 text-[12px] text-[var(--text-4)]">
                  {view.runId} · {runConfig?.pcap_file ?? ""} · {doneCount}/{STAGES.length} stages · {elapsedS}s · state {view.state ?? "QUEUED"}
                </p>
              </div>
              {running && (
                <span className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--lime)" }}>
                  <span className="h-2 w-2 rounded-full pulse-critical" style={{ background: "var(--lime)" }} aria-hidden /> LIVE
                </span>
              )}
            </div>
            <div className="panel-body">
              <div className="mb-4 grid grid-cols-2 gap-3 text-center md:grid-cols-6">
                {[
                  { label: "Window", value: lastWindow ? `${view.windows.length} / ${benignWindows + (plan?.attack_windows ?? 0) || "?"}` : "—", color: "var(--text)" },
                  { label: "Packets / window", value: lastWindow ? fmtInt(lastWindow.rows) : "—", color: "var(--text)" },
                  { label: "Pred. attack pkts", value: lastWindow ? fmtInt(lastWindow.predicted_attack_rows) : "—", color: "var(--critical)" },
                  { label: "Mean P(attack)", value: lastWindow ? num(lastWindow.p_mean, 3) : "—", color: lastWindow?.p_mean >= 0.5 ? "var(--critical)" : "var(--success)" },
                  { label: "Dominant class", value: lastWindow?.attack_variant ?? "—", color: "var(--medium)" },
                  { label: "Packet rate (ctx)", value: lastWindow?.stats?.Rate ? `${fmtInt(lastWindow.stats.Rate.mean)}/s` : "—", color: "var(--lime)" },
                ].map((m) => (
                  <div key={m.label} className="rounded-lg p-2.5" style={{ background: "var(--well)", border: "1px solid var(--border)" }}>
                    <div className="t-label">{m.label}</div>
                    <div className="mono truncate text-[15px] font-bold" style={{ color: m.color }}>{m.value}</div>
                  </div>
                ))}
              </div>

              <div style={{ height: 230 }}>
                {chartData.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-4)]">
                    {view.end ? "No windows were scored." : "Waiting for the first scored window…"}
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                      <CartesianGrid {...GRID} />
                      <XAxis dataKey="name" {...AXIS} />
                      <YAxis yAxisId="pk" {...AXIS} width={46} />
                      <YAxis yAxisId="p" orientation="right" domain={[0, 1]} {...AXIS} width={34} />
                      {benignWindows > 0 && chartData.length > 0 && (
                        <ReferenceArea yAxisId="pk" x1="w0" x2={`w${Math.min(benignWindows, chartData.length) - 1}`} fill="var(--low)" fillOpacity={0.06}
                          label={{ value: "BENIGN BASELINE", position: "insideBottom", fontSize: 10, fill: "var(--success)", fontFamily: "'JetBrains Mono', monospace" }} />
                      )}
                      <ReferenceLine yAxisId="p" y={0.5} stroke="var(--medium)" strokeDasharray="4 4"
                        label={{ value: "threshold 0.5", position: "insideBottomRight", fontSize: 10, fill: "var(--medium)", fontFamily: "'JetBrains Mono', monospace" }} />
                      {firstDetection && (
                        <ReferenceLine yAxisId="pk" x={`w${firstDetection.index}`} stroke="var(--critical)"
                          label={{ value: "DETECTED", position: "insideTopLeft", fontSize: 10, fill: "var(--critical)", fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" }} />
                      )}
                      <Tooltip
                        cursor={{ fill: "var(--surface-2)" }}
                        content={({ active, payload, label }: any) => {
                          if (!active || !payload?.length) return null;
                          const d = payload[0].payload;
                          return (
                            <div className="mono rounded-md px-3 py-2 text-[11.5px]" style={{ background: "var(--surface-2)", border: "1px solid var(--border-2)" }}>
                              <div className="font-bold text-[var(--text)]">{label} · {d.variant ?? "?"}</div>
                              <div style={{ color: "var(--critical)" }}>attack pkts {fmtInt(d.attack)}</div>
                              <div style={{ color: "var(--lime)" }}>benign pkts {fmtInt(d.benign)}</div>
                              <div style={{ color: "var(--info)" }}>mean P(attack) {num(d.p, 3)}</div>
                            </div>
                          );
                        }}
                      />
                      <Bar yAxisId="pk" dataKey="benign" stackId="a" fill="#A8FF35" fillOpacity={0.55} isAnimationActive={false} />
                      <Bar yAxisId="pk" dataKey="attack" stackId="a" fill="#FF5A5A" fillOpacity={0.8} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                      <Line yAxisId="p" type="monotone" dataKey="p" stroke="#38BDF8" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
              </div>
              <div className="legend mt-2">
                <span className="legend-item"><span className="legend-swatch" style={{ background: "#FF5A5A" }} aria-hidden />Packets predicted attack</span>
                <span className="legend-item"><span className="legend-swatch" style={{ background: "#A8FF35" }} aria-hidden />Packets predicted benign</span>
                <span className="legend-item"><span className="legend-swatch" style={{ background: "#38BDF8" }} aria-hidden />Window mean P(attack) (right axis)</span>
              </div>
            </div>
          </div>
        )}

        {/* ── Outcome ── */}
        {view.end && (
          <div className="panel mt-5" style={{ borderColor: view.end.outcome === "SUCCESS" ? "var(--low-line)" : "var(--medium-line)" }}>
            <div className="panel-body flex flex-wrap items-start gap-x-8 gap-y-3">
              <div>
                <div className="t-label">Outcome</div>
                <div className="mono text-[20px] font-bold" style={{ color: view.end.outcome === "SUCCESS" ? "var(--success)" : "var(--medium)" }}>{view.end.outcome}</div>
                <div className="mono text-[11.5px] text-[var(--text-4)]">final state {view.state}</div>
              </div>
              {det && (
                <div>
                  <div className="t-label">Detected</div>
                  <div className="mono text-[15px] font-bold text-[var(--text)]">{det.attack_variant}</div>
                  <div className="mt-0.5">
                    {det.ground_truth?.variant_match
                      ? <Chip tone="ok">matches filename label</Chip>
                      : det.ground_truth?.family_match
                        ? <Chip tone="warn">family ok · expected {det.ground_truth?.label_from_filename}</Chip>
                        : <Chip tone="crit">expected {det.ground_truth?.label_from_filename ?? "?"}</Chip>}
                  </div>
                </div>
              )}
              <p className="min-w-[260px] flex-1 text-[13px] leading-relaxed text-[var(--text-2)]">{view.end.summary}</p>
            </div>
          </div>
        )}

        {/* ── Step-by-step pipeline ── */}
        <div className="panel mt-5">
          <div className="panel-head">
            <div>
              <h2>Pipeline Execution · Step by Step</h2>
              <p className="mono mt-1 text-[12px] text-[var(--text-4)]">Live from the run journal (SSE). Click a stage to see its full evidence.</p>
            </div>
            {view.runId && (
              <div className="flex gap-2">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(Object.fromEntries(STAGES.map((s) => [s.key, true])))}>Expand all</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(Object.fromEntries(STAGES.map((s) => [s.key, false])))}>Collapse all</button>
              </div>
            )}
          </div>
          <div className="panel-body">
            <ol className="relative">
              {STAGES.map((stage, idx) => {
                const s = view.stages[stage.key];
                const st = STATUS_STYLE[s.status];
                const open = !!expanded[stage.key];
                const summary = stageSummary(stage.key, s, view);
                const hasDetail = s.status !== "pending" && s.status !== "skipped" || s.artifacts.length > 0;
                return (
                  <li key={stage.key} className="relative pb-3 pl-12 last:pb-0">
                    {idx < STAGES.length - 1 && (
                      <span className="absolute left-[17px] top-9 h-[calc(100%-28px)] w-px" style={{ background: s.status === "pending" || s.status === "skipped" ? "var(--border)" : st.line }} aria-hidden />
                    )}
                    <span
                      className={`mono absolute left-0 top-1 flex h-9 w-9 items-center justify-center rounded-full text-[12px] font-bold ${s.status === "active" ? "pulse-critical" : ""}`}
                      style={{ background: st.bg, border: `1px solid ${st.line}`, color: st.color }}
                      aria-hidden
                    >
                      {s.status === "done" ? "✓" : s.status === "failed" ? "✗" : s.status === "degraded" ? "!" : idx + 1}
                    </span>
                    <div className="rounded-lg transition-colors" style={{ background: s.status === "active" ? "var(--lime-soft)" : "var(--well)", border: `1px solid ${s.status === "active" ? "var(--lime-line)" : "var(--border)"}` }}>
                      <button
                        type="button"
                        disabled={!hasDetail}
                        onClick={() => setExpanded((e) => ({ ...e, [stage.key]: !open }))}
                        className="flex w-full items-start gap-3 px-4 py-3 text-left"
                        aria-expanded={open}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-bold text-[var(--text)]">{stage.title}</span>
                            <span className="mono text-[11px] text-[var(--text-4)]">{stage.agent}</span>
                            <span className="mono rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider" style={{ background: st.bg, border: `1px solid ${st.line}`, color: st.color }}>{st.label}</span>
                            {dur(s) && <span className="mono text-[11px] text-[var(--text-4)]">{dur(s)}</span>}
                            {stage.key === "detector" && det?.ground_truth && (
                              det.ground_truth.variant_match ? <Chip tone="ok">label ✓</Chip> : <Chip tone="warn">label ✗</Chip>
                            )}
                          </div>
                          <div className="mono mt-1 text-[12px] leading-relaxed" style={{ color: summary ? "var(--text-2)" : "var(--text-4)" }}>
                            {summary || (s.status === "skipped" ? "Not reached in this run." : stage.what)}
                          </div>
                        </div>
                        {hasDetail && <span className="mono mt-0.5 shrink-0 text-[12px] text-[var(--text-4)]">{open ? "▾" : "▸"}</span>}
                      </button>
                      {open && hasDetail && (
                        <div className="px-4 pb-4">
                          <div className="text-[12px] text-[var(--text-4)]">{stage.what}</div>
                          <StageDetails stageKey={stage.key} s={s} v={view} />
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>

            {/* Console */}
            <div className="mt-5 overflow-hidden rounded-lg" style={{ border: "1px solid var(--border)" }}>
              <div className="flex items-center justify-between px-4 py-2" style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--border)" }}>
                <span className="t-label">Run Journal Console</span>
                <span className="mono text-[11px] text-[var(--text-4)]">{view.events.length} events</span>
              </div>
              <div ref={consoleRef} className="mono h-[220px] space-y-1 overflow-y-auto p-4 text-[12px]" style={{ background: "var(--well)" }} role="log" aria-live="polite">
                {view.console.length === 0 ? (
                  <div style={{ color: "var(--text-4)" }}>Select a capture and click "Run Pipeline on Capture". Every line here comes from the backend run journal.</div>
                ) : (
                  view.console.map((l, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <span className="shrink-0" style={{ color: "var(--text-4)" }}>+{num(l.ts, 2)}s</span>
                      <span style={{ color: LOG_COLOR[l.type], fontWeight: l.type === "crit" || l.type === "success" ? 600 : 400 }}>{l.text}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>

        <ConfirmDialog
          open={confirmOpen}
          title="Run pipeline on real capture"
          variant="warning"
          confirmLabel="Run pipeline"
          cancelLabel="Cancel"
          description={`Replay ${fmtInt(packets)} packets of ${pcapFile} (after 2 benign baseline windows from ${catalog?.benign_file ?? "Benign_test.pcap"}) against ${scenarioByKey[role]?.device?.name ?? role} (${scenarioByKey[role]?.device?.criticality ?? ""})? The full agent pipeline will execute and the result is stored as an incident.`}
          onConfirm={handleStart}
          onCancel={() => setConfirmOpen(false)}
        />
      </div>
    </div>
  );
}
