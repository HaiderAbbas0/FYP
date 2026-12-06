import React, { useState, useEffect } from "react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine, BarChart, Bar,
} from "recharts";
import {
  getIncidents, getSystemHealth, getDetectorCard, getRunJournal, getScenarios,
  type Incident, type ServiceStatus, type ScenarioDescriptor,
} from "../api/apiService";
import type { Screen } from "../types";
import { outcomeTone, severityTone, statusTone } from "../components/severity";
import { AXIS, GRID, ChartTooltip } from "../components/chart";

interface Props { onNavigate: (s: Screen) => void; }

const STAGES = ["Detect", "Route", "Investigate", "Respond", "Validate"];

/** Controller state -> index of the last reached dashboard stage. */
function stageIndex(state?: string): number {
  switch (String(state ?? "").toUpperCase()) {
    case "CAPTURED": return -1;
    case "DETECTED": return 0;
    case "SIMILARITY_CLASSIFIED":
    case "RISK_ASSESSED": return 1;
    case "FULL_INV":
    case "PARTIAL_INV":
    case "FAST_PATH": return 2;
    case "RESPONSE_READY":
    case "POLICY_CHECKED":
    case "EXECUTED":
    case "ESCALATED":
    case "SAFE_HOLD": return 3;
    case "VALIDATED":
    case "FINALIZED": return 4;
    default: return -1;
  }
}

function serviceColor(status: string): string {
  if (status === "Online") return "var(--success)";
  if (status === "Disabled") return "var(--text-4)";
  if (status === "Degraded") return "var(--warning)";
  return "var(--danger)";
}

const CRIT_COLORS: Record<string, string> = { Critical: "#FF5A5A", High: "#F97316", Medium: "#EAB308", Low: "#22C55E" };

function KpiCard({
  label, value, sub, tone, onClick,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "critical" | "warning" | "success" | "default";
  onClick?: () => void;
}) {
  const color =
    tone === "critical" ? "var(--critical)"
    : tone === "warning" ? "var(--warning)"
    : tone === "success" ? "var(--success)"
    : "var(--text)";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={`kpi-card text-left ${onClick ? "clickable" : ""}`}
      style={{ opacity: onClick ? 1 : 0.95 }}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="kpi-label">{label}</span>
        {tone && tone !== "default" && (
          <span className="dot mt-1.5" style={{ background: color }} aria-hidden />
        )}
      </div>
      <div className="kpi-value mt-1.5" style={{ color }}>{value}</div>
      <div className="kpi-sub">{sub}</div>
    </button>
  );
}

function PanelHeader({ title, meta, action, onAction }: {
  title: string;
  meta?: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="panel-head">
      <div className="flex min-w-0 items-baseline gap-2.5">
        <h2 className="truncate">{title}</h2>
        {meta && <span className="t-label truncate">{meta}</span>}
      </div>
      {action && (
        <button
          type="button"
          onClick={onAction}
          className="shrink-0 text-[12px] text-[var(--text-4)] transition-colors duration-150 hover:text-[var(--text)]"
        >
          {action} →
        </button>
      )}
    </div>
  );
}

export default function Dashboard({ onNavigate }: Props) {
  const [hoveredInc, setHoveredInc] = useState<string | null>(null);
  const [incidentList, setIncidentList] = useState<Incident[]>([]);
  const [registry, setRegistry] = useState<ScenarioDescriptor[]>([]);
  const [serviceList, setServiceList] = useState<ServiceStatus[]>([]);
  const [detector, setDetector] = useState<any>(null);
  const [replay, setReplay] = useState<{ incident: Incident; windows: any[]; benignWindows: number } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [backendUp, setBackendUp] = useState(true);

  useEffect(() => {
    let activeFetch = true;
    const load = async () => {
      const [incRes, scRes, srvRes, detRes] = await Promise.all([
        getIncidents({ liveOnly: true }),
        getScenarios(),
        getSystemHealth(),
        getDetectorCard(),
      ]);
      if (!activeFetch) return;
      const items = incRes.data?.items ?? [];
      setIncidentList(items);
      setRegistry(scRes.data ?? []);
      setServiceList(srvRes.data ?? []);
      setBackendUp(!!scRes.data);
      setDetector(detRes.data);
      setLoaded(true);
      // Traffic panel: the most recent real capture replay.
      const latest = items.find((i) => i.sourceMode === "capture_replay");
      if (latest) {
        const j = await getRunJournal(latest.id);
        if (!activeFetch) return;
        const events = (j.data?.events ?? []).map((r: any) => r?.event ?? r);
        const windows = events.filter((e: any) => e?.type === "window").map((e: any) => e.window);
        const ingest = events.find((e: any) => e?.type === "artifact" && e?.title === "Capture ingest & preprocessing")?.payload;
        setReplay({ incident: latest, windows, benignWindows: ingest?.preprocessing?.window_plan?.benign_windows ?? 0 });
      } else {
        setReplay(null);
      }
    };
    load();
    const timer = setInterval(load, 20000);
    return () => { activeFetch = false; clearInterval(timer); };
  }, []);

  const detected = incidentList.filter((i) => i.attack !== "No detection" && i.attack !== "Pending");
  const active = incidentList.filter((i) => i.status === "Investigating" || i.status === "Escalated");
  const lead = active[0];
  const leadStage = stageIndex(lead?.state);
  const devices = registry.map((r) => r.device);
  const criticalDevs = devices.filter((d) => d.criticality === "Critical");
  const contained = detected.filter((i) => i.outcome === "SUCCESS").length;
  const containPct = detected.length > 0 ? `${((contained / detected.length) * 100).toFixed(1)}%` : "—";
  const vm = detector?.test_metrics?.variant;
  const labelled = detected.filter((i) => i.labelMatch !== undefined);
  const labelOk = labelled.filter((i) => i.labelMatch).length;

  const traffic = (replay?.windows ?? []).map((w: any) => ({
    t: `w${w.index}`,
    malicious: Number(w.predicted_attack_rows ?? 0),
    legit: Math.max(0, Number(w.rows ?? 0) - Number(w.predicted_attack_rows ?? 0)),
  }));
  const detWindow = (replay?.windows ?? []).find((w: any) => w.is_detection);

  // Detections over the last 7 days, by device criticality (real runs only).
  const trend = Array.from({ length: 7 }, (_, k) => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (6 - k));
    const next = new Date(d);
    next.setDate(d.getDate() + 1);
    const row: Record<string, any> = { day: d.toLocaleDateString([], { weekday: "short" }), Critical: 0, High: 0, Medium: 0, Low: 0 };
    for (const i of detected) {
      const t = i.createdAt ? new Date(i.createdAt) : null;
      if (t && t >= d && t < next) row[i.criticality] = (row[i.criticality] ?? 0) + 1;
    }
    return row;
  });
  const trendTotal = trend.reduce((a, r) => a + r.Critical + r.High + r.Medium + r.Low, 0);

  return (
    <div className="h-full overflow-y-auto">
      <div className="page">
        {!backendUp && loaded && (
          <div className="card mb-5 px-5 py-4 text-[13px]" style={{ borderColor: "var(--critical-line)", color: "var(--text-2)" }}>
            Backend unreachable at 127.0.0.1:8099 — start the FastAPI service to see live data. No demo data is shown.
          </div>
        )}

        {/* ── Active incident strip ── */}
        {lead && (
          <button
            type="button"
            onClick={() => {
              sessionStorage.setItem("medisoc_selected_incident_id", lead.id);
              onNavigate("incident-overview");
            }}
            className="card edge-critical mb-5 flex w-full flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4 text-left transition-colors duration-200 hover:bg-[var(--surface-2)]"
          >
            <div className="flex min-w-0 items-center gap-3">
              <span className="dot pulse-critical shrink-0" style={{ background: "var(--critical)" }} aria-hidden />
              <span className="t-label shrink-0" style={{ color: "var(--critical)" }}>{lead.status === "Escalated" ? "Escalated Incident" : "Active Incident"}</span>
              <span className="mono text-[13px] font-semibold" style={{ color: "var(--text)" }}>{lead.id}</span>
              <span className="truncate text-[13px] text-[var(--text-2)]">
                {lead.type} · {lead.attack} · {lead.target}{lead.pcapFile ? ` · ${lead.pcapFile}` : ""}
              </span>
            </div>
            <div className="ml-auto flex items-center gap-4">
              <div className="hidden items-center gap-1 lg:flex">
                {STAGES.map((s, i) => {
                  const reached = i <= leadStage;
                  const current = i === leadStage;
                  return (
                    <React.Fragment key={s}>
                      <span
                        className="mono rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wider"
                        style={{
                          background: current ? "var(--critical-bg)" : reached ? "var(--low-bg)" : "var(--surface-3)",
                          color: current ? "var(--critical)" : reached ? "var(--success)" : "var(--text-4)",
                          border: `1px solid ${current ? "var(--critical-line)" : reached ? "var(--low-line)" : "transparent"}`,
                        }}
                      >
                        {s}
                      </span>
                      {i < STAGES.length - 1 && (
                        <span className="h-px w-2" style={{ background: i < leadStage ? "var(--low-line)" : "var(--border)" }} aria-hidden />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
              <span className="mono shrink-0 text-[12px] text-[var(--text-4)]">
                {statusTone(lead.status as any).label} · {lead.state ?? "—"} · {lead.time}
              </span>
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="shrink-0 text-[var(--text-4)]" aria-hidden>
                <path d="M3.5 2l4 3.5-4 3.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
          </button>
        )}

        {/* ── KPI strip ── */}
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard
            label="Active Incidents"
            value={loaded ? String(active.length) : "…"}
            sub={`${detected.length} detections · ${incidentList.filter((i) => i.status === "Escalated").length} escalated`}
            tone={active.length ? "critical" : "default"}
            onClick={() => onNavigate("incidents")}
          />
          <KpiCard
            label="Critical Devices"
            value={loaded ? String(criticalDevs.length) : "…"}
            sub={criticalDevs.length ? criticalDevs.map((d) => d.name).join(", ") : `${devices.length} devices in registry`}
            tone="warning"
            onClick={() => onNavigate("devices")}
          />
          <KpiCard
            label="Detector Macro-F1"
            value={vm?.macro_f1 !== undefined ? Number(vm.macro_f1).toFixed(3) : "—"}
            sub={vm ? `13-class · held-out test · ROC-AUC ${Number(vm.roc_auc_ovr_macro).toFixed(3)}` : "detector card unavailable"}
            tone="success"
          />
          <KpiCard
            label="Containment Rate"
            value={containPct}
            sub={`${contained} / ${detected.length} detections contained${labelled.length ? ` · labels ${labelOk}/${labelled.length} ✓` : ""}`}
            tone={detected.length ? "success" : "default"}
          />
        </div>

        {/* ── Latest capture replay ── */}
        <div className="panel mb-5">
          <PanelHeader
            title={replay ? `Latest Capture Replay · ${replay.incident.target}` : "Latest Capture Replay"}
            meta={replay ? `${replay.incident.pcapFile ?? replay.incident.id} · packets per window` : "no runs yet"}
            action="Simulation"
            onAction={() => onNavigate("simulation-configure")}
          />
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b px-[18px] py-2.5" style={{ borderColor: "var(--border)" }}>
            <div className="legend">
              <span className="legend-item">
                <span className="legend-swatch" style={{ background: "var(--critical)" }} aria-hidden />
                Predicted attack packets
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ background: "var(--lime)" }} aria-hidden />
                Predicted benign packets
              </span>
              {replay?.benignWindows ? (
                <span className="legend-item" style={{ color: "var(--text-4)" }}>first {replay.benignWindows} windows = benign baseline</span>
              ) : null}
            </div>
            {replay && <span className="demo-banner ml-auto">{replay.incident.id} · {replay.incident.attack}{replay.incident.groundTruth ? ` (expected ${replay.incident.groundTruth})` : ""}</span>}
          </div>
          <div className="panel-body">
            <div style={{ height: 240 }}>
              {traffic.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-[var(--text-4)]">
                  <span>{loaded ? "No capture replay has been run yet." : "Loading…"}</span>
                  {loaded && <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate("simulation-configure")}>Run a simulation on a test PCAP →</button>}
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={traffic} margin={{ top: 8, right: 12, bottom: 0, left: -12 }}>
                    <defs>
                      <linearGradient id="dashMal" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#FF5A5A" stopOpacity={0.24} />
                        <stop offset="100%" stopColor="#FF5A5A" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="dashLeg" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#A8FF35" stopOpacity={0.14} />
                        <stop offset="100%" stopColor="#A8FF35" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid {...GRID} />
                    <XAxis dataKey="t" {...AXIS} />
                    <YAxis {...AXIS} width={44} />
                    <Tooltip
                      cursor={{ stroke: "var(--border-3)", strokeWidth: 1 }}
                      content={<ChartTooltip unit=" pkts" />}
                    />
                    {replay && replay.benignWindows > 0 && (
                      <ReferenceLine x={`w${replay.benignWindows}`} stroke="var(--medium)" strokeWidth={1} strokeOpacity={0.6}
                        label={{ value: "CAPTURE STARTS", position: "insideBottomLeft", fontSize: 10, fontFamily: "'JetBrains Mono', monospace", fill: "var(--medium)", fontWeight: 700 }} />
                    )}
                    {detWindow && (
                      <ReferenceLine x={`w${detWindow.index}`} stroke="var(--critical)" strokeWidth={1} strokeOpacity={0.6}
                        label={{ value: "DETECTED", position: "insideTopLeft", fontSize: 10, fontFamily: "'JetBrains Mono', monospace", fill: "var(--critical)", fontWeight: 700 }} />
                    )}
                    <Area type="monotone" dataKey="malicious" name="attack" stroke="#FF5A5A" strokeWidth={1.6} fill="url(#dashMal)" dot={false} isAnimationActive={false} />
                    <Area type="monotone" dataKey="legit" name="benign" stroke="#A8FF35" strokeWidth={1.6} fill="url(#dashLeg)" dot={false} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </div>

        {/* ── Recent incidents table (full width) ── */}
        <div className="panel mb-5">
          <PanelHeader title="Recent Runs & Incidents" action="View all" onAction={() => onNavigate("incidents")} />
          <div className="overflow-x-auto">
            {incidentList.length === 0 ? (
              <div className="px-[18px] py-6 text-[13px] text-[var(--text-4)]">{loaded ? "No runs recorded yet. Start one from the Simulation page." : "Loading…"}</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Detected</th>
                    <th>Capture</th>
                    <th>Device</th>
                    <th>Severity</th>
                    <th>Status</th>
                    <th>Route</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {incidentList.slice(0, 6).map((inc) => {
                    const sv = severityTone(inc.criticality as any);
                    const st = statusTone(inc.status as any);
                    const out = outcomeTone(inc.outcome as any);
                    return (
                      <tr
                        key={inc.id}
                        className="cursor-pointer"
                        style={{
                          background: hoveredInc === inc.id ? "var(--surface-2)" : "transparent",
                          boxShadow: `inset 3px 0 0 ${sv.solid}`,
                        }}
                        onClick={() => {
                          sessionStorage.setItem("medisoc_selected_incident_id", inc.id);
                          onNavigate("incident-overview");
                        }}
                        onMouseEnter={() => setHoveredInc(inc.id)}
                        onMouseLeave={() => setHoveredInc(null)}
                      >
                        <td>
                          <div className="mono text-[12.5px] font-semibold text-[var(--text)]">{inc.id}</div>
                          <div className="mono mt-0.5 text-[11px] text-[var(--text-4)]">{inc.time} · {inc.type}</div>
                        </td>
                        <td className="font-medium text-[var(--text-2)]">
                          {inc.attack}
                          {inc.labelMatch !== undefined && (
                            <span className="mono ml-1.5 text-[11px]" style={{ color: inc.labelMatch ? "var(--success)" : "var(--warning)" }}>
                              {inc.labelMatch ? "✓" : `≠ ${inc.groundTruth}`}
                            </span>
                          )}
                        </td>
                        <td className="mono max-w-[220px] truncate text-[12px] text-[var(--text-4)]" title={inc.pcapFile}>{inc.pcapFile ?? inc.sourceMode ?? "—"}</td>
                        <td className="mono text-[12.5px] text-[var(--text-4)]">{inc.target}</td>
                        <td>
                          <span className="badge" style={{ background: sv.bg, color: sv.text, borderColor: sv.line }}>
                            <span className="h-1.5 w-1.5 rounded-full" style={{ background: sv.solid }} aria-hidden />
                            {inc.criticality}
                          </span>
                        </td>
                        <td>
                          <span className="badge" style={{ background: st.bg, color: st.text, borderColor: st.line }}>{st.label}</span>
                        </td>
                        <td className="mono text-[12px]" style={{ color: inc.route === "SHORT" ? "var(--success)" : inc.route === "PARTIAL" ? "var(--warning)" : inc.route === "DEEP" ? "var(--violet)" : "var(--text-4)" }}>
                          {inc.route}
                        </td>
                        <td className="font-medium" style={{ color: out.text }}>{out.label}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* ── Trend + health ── */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <div className="panel">
            <PanelHeader title="Detections" meta={`last 7 days · ${trendTotal} total · by device criticality`} />
            <div className="panel-body">
              <div style={{ height: 190 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trend} margin={{ top: 4, right: 8, bottom: 0, left: -18 }}>
                    <CartesianGrid {...GRID} />
                    <XAxis dataKey="day" {...AXIS} />
                    <YAxis {...AXIS} width={36} allowDecimals={false} />
                    <Tooltip cursor={{ fill: "var(--surface-2)" }} content={<ChartTooltip />} />
                    <Bar dataKey="Critical" fill={CRIT_COLORS.Critical} stackId="a" isAnimationActive={false} />
                    <Bar dataKey="High" fill={CRIT_COLORS.High} stackId="a" isAnimationActive={false} />
                    <Bar dataKey="Medium" fill={CRIT_COLORS.Medium} stackId="a" isAnimationActive={false} />
                    <Bar dataKey="Low" fill={CRIT_COLORS.Low} stackId="a" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="legend mt-3">
                {Object.entries(CRIT_COLORS).map(([label, color]) => (
                  <span key={label} className="legend-item">
                    <span className="legend-swatch" style={{ background: color }} aria-hidden />
                    {label}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="panel">
            <PanelHeader title="System Health" action="Details" onAction={() => onNavigate("system-health")} />
            <div>
              {serviceList.length === 0 && <div className="px-[18px] py-4 text-[13px] text-[var(--text-4)]">Checking services…</div>}
              {serviceList.map((s, i) => (
                <div
                  key={s.name}
                  className="flex items-center gap-3 px-[18px] py-3"
                  style={{ borderTop: i > 0 ? "1px solid var(--border)" : "none" }}
                >
                  <span className="dot" style={{ background: serviceColor(s.status) }} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-[var(--text-2)]">{s.name} <span className="mono text-[11px]" style={{ color: serviceColor(s.status) }}>{s.status}</span></div>
                    <div className="mono truncate text-[11.5px] text-[var(--text-4)]">{s.detail}</div>
                  </div>
                  <span className="mono shrink-0 text-[12px] font-semibold" style={{ color: serviceColor(s.status) }}>{s.latency}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
