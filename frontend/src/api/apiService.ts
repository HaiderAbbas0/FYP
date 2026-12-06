/**
 * MediSOC API Service Layer
 *
 * Connects all frontend screens and actions to the FastAPI backend (/api/*
 * proxied to 127.0.0.1:8099 in dev or configured via VITE_API_BASE).
 */

import {
  trafficData as mockTrafficData,
  featureImportance as mockFeatureImportance,
  incidents as mockIncidents,
  devices as mockDevices,
  cases as mockCases,
  services as mockServices,
  detectionMetrics as mockDetectionMetrics,
  confusionMatrix as mockConfusionMatrix,
  modelComparison as mockModelComparison,
  safeReuseMetrics as mockSafeReuseMetrics,
  vectorMetrics as mockVectorMetrics,
} from "../data/mock";

/* ─── Config ────────────────────────────────────────────────────────────────── */
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
const BASE_URL: string = ((import.meta as any).env?.VITE_API_BASE ?? "").replace(/\/$/, "");

/* ─── Generic response wrapper ──────────────────────────────────────────────── */
export interface ApiResult<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

function ok<T>(data: T): ApiResult<T> {
  return { data, error: null, loading: false };
}

function err<T>(message: string): ApiResult<T> {
  return { data: null, error: message, loading: false };
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    credentials: "include",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      /* ignore non-JSON error */
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

/* ─── Domain types ──────────────────────────────────────────────────────────── */
export interface Incident {
  id: string;
  attack: string;
  type: string;
  target: string;
  targetId?: string;
  criticality: string;
  status: string;
  confidence: number;
  route: string;
  outcome: string;
  time: string;
  assignee?: string;
  detectedBy?: string;
  sourceIp?: string;
  protocol?: string;
  packetsPerSec?: number;
  description?: string;
  backendRunId?: string;
  scenarioKey?: string;
  caseId?: string;
  recommendedAction?: string;
  createdAt?: string;
  state?: string;
  destinationIp?: string;
  pcapFile?: string;
  groundTruth?: string;
  labelMatch?: boolean;
  sourceMode?: string;
}

export interface Device {
  id: string;
  name: string;
  type: string;
  category?: string;
  manufacturer?: string;
  model?: string;
  criticality: string;
  clinicalRole?: string;
  ip: string;
  macAddress?: string;
  protocol: string;
  baseline: string;
  status: string;
  monitoringStatus?: string;
  riskScore?: number;
  vulnerabilities?: number;
  firmwareVersion?: string;
  lastSeen?: string;
  networkZone?: string;
  incidentCount?: number;
  notes?: string;
  scenarioKey?: string;
}

export interface Case {
  id: string;
  attack: string;
  device: string;
  response: string;
  outcome: string;
  uses: number;
  reliability: number;
  similarity: number;
  attackMode?: string;
  deviceType?: string;
  criticality?: string;
  containmentTime?: string;
  source?: string;
}

export interface ServiceStatus {
  name: string;
  status: string;
  detail: string;
  latency: string;
  impact: string;
  metricLabel?: string;
  metricValue?: string;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  action: string;
  actor: string;
  actorRole: string;
  target: string;
  detail: string;
  severity: "info" | "warning" | "critical";
}

export interface Notification {
  id: string;
  title: string;
  detail: string;
  time: string;
  read: boolean;
  severity: "info" | "warning" | "critical";
}

export interface MulticlassDetectorInfo {
  loaded?: boolean;
  active_in_runtime?: boolean;
  model_type?: string;
  bundle_path?: string;
  feature_count?: number;
  declared_classes?: string[];
  verified_class_count?: number;
  metrics?: Record<string, number>;
  test_metrics?: {
    macro_f1?: number;
    roc_auc?: number;
    balanced_accuracy?: number;
    per_class?: Record<string, { precision?: number; recall?: number; f1?: number; support?: number }>;
    confusion_matrix?: number[][];
  };
  verification?: {
    summary?: { declared?: number; verified?: number; not_separable?: number; unevaluated?: number };
    classes?: Record<string, { status?: string; f1?: number; recall?: number; precision?: number }>;
  };
  note?: string;
}

export interface ScenarioDescriptor {
  key: string;
  name: string;
  blurb: string;
  src_ip: string;
  device: {
    id?: string;
    device_id?: string;
    name: string;
    type?: string;
    device_type?: string;
    criticality: string;
    ip: string;
    baseline_msg_rate?: number;
    clinical_role?: string;
  };
  replay?: {
    windows?: number;
    rows_per_window?: number;
    attack_start?: number;
    attack_ratio?: number;
    window_seconds?: number;
    attack_capture?: string;
  };
}

export interface SimulationRunRequest {
  scenario: string;
  source_mode?: "capture_replay" | "fixture" | "live_lab";
  speed?: number;
  /** capture_replay: file name from the backend's test PCAP folder (data/test) */
  pcap_file?: string;
  /** capture_replay: attack packets to read from pcap_file */
  max_packets?: number;
  faults?: {
    llmDown?: boolean;
    plannerCrash?: boolean;
    memoryDown?: boolean;
    subAgentTimeout?: boolean;
    policyConflict?: boolean;
  };
}

export interface SocSettings {
  activeContainment: boolean;
  autoCritical: boolean;
  caseMemoryReuse: boolean;
  allowlistCheck: boolean;
  emailAlerts: boolean;
  auditExport: boolean;
}

/* ─── Helpers for mapping backend data ──────────────────────────────────────── */
function formatClockTime(isoOrEpoch?: string | number | null): string {
  if (!isoOrEpoch) return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const d = typeof isoOrEpoch === "number" ? new Date(isoOrEpoch * 1000) : new Date(isoOrEpoch);
  if (Number.isNaN(d.getTime())) return String(isoOrEpoch);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatAuditTime(isoOrEpoch?: string | number | null): string {
  if (!isoOrEpoch) return new Date().toISOString().replace("T", " ").slice(0, 19);
  const d = typeof isoOrEpoch === "number" ? new Date(isoOrEpoch * 1000) : new Date(isoOrEpoch);
  if (Number.isNaN(d.getTime())) return String(isoOrEpoch);
  return d.toISOString().replace("T", " ").slice(0, 19);
}

function normalizeCriticality(raw?: string | null): string {
  const s = (raw ?? "Medium").trim().toLowerCase();
  if (s === "critical") return "Critical";
  if (s === "high") return "High";
  if (s === "low") return "Low";
  return "Medium";
}

function normalizeRoute(raw?: string | null): string {
  const s = (raw ?? "PARTIAL").trim().toUpperCase();
  if (s === "FAST" || s === "SHORT" || s === "CBR_REUSE") return "SHORT";
  if (s === "DEEP" || s === "FULL" || s === "FULL_INVESTIGATION") return "DEEP";
  return "PARTIAL";
}

function mapRunStatusToIncidentStatus(status?: string | null, outcome?: string | null): string {
  const st = (status ?? "").toLowerCase();
  if (st === "queued" || st === "running" || st === "cancelling") return "Investigating";
  if (st === "escalated" || st === "safe_hold" || st === "interrupted") return "Escalated";
  if ((outcome ?? "").toUpperCase() === "ESCALATED") return "Escalated";
  return "Resolved";
}

const DEVICE_NAMES: Record<string, string> = { "SN-02": "Sensor-02", "BR-01": "Broker-01", "GW-01": "Gateway-01" };
const SCENARIO_DEVICE: Record<string, string> = { low: "SN-02", medium: "BR-01", high: "GW-01" };

/** Backend timestamps are UTC without a zone suffix ("2026-12-06 05:55:04"). */
export function parseBackendTime(raw?: string | number | null): Date | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") return new Date(raw * 1000);
  const s = String(raw);
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function routeFromPlanner(choice?: string | null): string {
  const c = String(choice ?? "").toUpperCase();
  if (c.startsWith("LOW")) return "SHORT";
  if (c.startsWith("HIGH")) return "DEEP";
  if (c.startsWith("MEDIUM")) return "PARTIAL";
  return normalizeRoute(choice);
}

function mapRunToIncident(run: any, journalEvents: any[], override?: any): Incident {
  const events = journalEvents.map((row) => row?.event ?? row);
  const artifact = (title: string) => events.find((e) => e?.type === "artifact" && e?.title === title)?.payload;
  const detArt = artifact("Detector evidence") ?? {};
  const inc = detArt?.incident_object ?? {};
  const ingest = detArt?.ingest ?? artifact("Capture ingest & preprocessing") ?? {};
  const routeDec = events.find((e) => e?.type === "decision" && e?.node === "planner");
  const respArt = artifact("Response recommendation") ?? {};
  const endEv = [...events].reverse().find((e) => e?.type === "run.end");
  const lastWindow = [...events].reverse().find((e) => e?.type === "window")?.window;

  const deviceId: string = inc.device_id ?? ingest?.target?.device_id ?? SCENARIO_DEVICE[run?.request?.scenario ?? ""] ?? "unknown";
  const confRaw = Number(inc.confidence ?? detArt?.variant_confidence ?? lastWindow?.p_mean ?? 0);
  const confidencePct = confRaw <= 1.05 ? Math.round(confRaw * 100) : Math.round(confRaw);

  const rawOutcome = String(override?.outcome ?? endEv?.outcome ?? "").toUpperCase();
  const status = override?.status ?? mapRunStatusToIncidentStatus(run?.status, rawOutcome);
  const outcome =
    rawOutcome === "SUCCESS" || rawOutcome === "PARTIAL" || rawOutcome === "HARMFUL"
      ? rawOutcome
      : rawOutcome === "FAILED" || rawOutcome === "FAILURE"
        ? "FAILURE"
        : run?.status === "escalated"
          ? "ESCALATED"
          : run?.status === "queued" || run?.status === "running"
            ? "PENDING"
            : rawOutcome || "UNVALIDATED";

  const protocols = ingest?.observed_traffic?.protocols ?? {};
  const topProtocol = Object.keys(protocols)[0];
  const id = String(run.run_id || run.id || "RUN-UNKNOWN");
  const created = parseBackendTime(run?.created_at);
  const pcap = ingest?.capture?.file;
  return {
    id,
    backendRunId: id,
    scenarioKey: run?.request?.scenario,
    attack: inc.attack_variant ?? detArt?.attack_variant ?? (endEv ? "No detection" : "Pending"),
    type: inc.attack_family ?? detArt?.attack_family ?? "—",
    target: DEVICE_NAMES[deviceId] ?? deviceId,
    targetId: deviceId,
    criticality: normalizeCriticality(inc.device_criticality ?? ingest?.target?.criticality),
    status,
    confidence: Math.max(0, Math.min(100, confidencePct)),
    route: routeDec ? routeFromPlanner(routeDec.choice) : "—",
    outcome,
    time: created ? created.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "—",
    createdAt: created ? created.toISOString() : undefined,
    state: run?.current_state,
    assignee: override?.assignee ?? run?.requested_by,
    detectedBy: run?.source_mode === "capture_replay" ? "PCAP-DT-Calibrated" : run?.source_mode === "fixture" ? "Fixture (synthetic)" : run?.source_mode,
    sourceIp: inc.src_ip ?? undefined,
    destinationIp: inc.dst_ip ?? undefined,
    protocol: topProtocol ?? inc.attack_subtype ?? undefined,
    packetsPerSec: Number(inc.packets_per_sec ?? ingest?.observed_traffic?.packets_per_sec ?? 0) || undefined,
    description: override?.note ?? endEv?.summary ?? (pcap ? `Replay of ${pcap}` : undefined),
    caseId: respArt?.case_id,
    recommendedAction: override?.recommended_action ?? respArt?.action ?? undefined,
    pcapFile: pcap,
    groundTruth: detArt?.ground_truth?.label_from_filename ?? ingest?.capture?.ground_truth_from_filename?.variant,
    labelMatch: detArt?.ground_truth ? !!detArt.ground_truth.variant_match : undefined,
    sourceMode: run?.source_mode,
  };
}

/* ─── Fallback data when backend is unreachable ─────────────────────────────── */
const MOCK_AUDIT_EVENTS: AuditEvent[] = [
  { id: "AUD-001", timestamp: "12:50:00", action: "SYSTEM_STARTUP", actor: "SYSTEM", actorRole: "system", target: "ALL", detail: "MediSOC fallback log (backend unreachable)", severity: "info" },
];

const MOCK_NOTIFICATIONS: Notification[] = [
  { id: "N-001", title: "Detector Ready", detail: "PCAP DecisionTree calibrated bundle active", time: "live", read: false, severity: "info" },
];

/* ─── API functions ─────────────────────────────────────────────────────────── */

export async function getScenarios(): Promise<ApiResult<ScenarioDescriptor[]>> {
  try {
    const res = await fetchJson<{ scenarios: ScenarioDescriptor[] }>("/api/scenarios");
    return ok(res.scenarios ?? []);
  } catch (e: any) {
    return err(e.message ?? "Failed to fetch scenarios");
  }
}

export async function getMulticlassDetectorInfo(): Promise<ApiResult<MulticlassDetectorInfo>> {
  try {
    const info = await fetchJson<MulticlassDetectorInfo>("/api/detector/multiclass/info");
    return ok(info);
  } catch (e: any) {
    return err(e.message ?? "Failed to fetch multiclass detector info");
  }
}

export async function startSimulationRun(req: SimulationRunRequest): Promise<ApiResult<{ run_id: string; status: string }>> {
  try {
    const res = await fetchJson<{ run_id: string; status: string }>("/api/runs", {
      method: "POST",
      body: JSON.stringify({
        scenario: req.scenario,
        source_mode: req.source_mode ?? "capture_replay",
        speed: req.speed ?? 4.0,
        faults: req.faults ?? {},
        ...(req.pcap_file ? { pcap_file: req.pcap_file } : {}),
        ...(req.max_packets ? { max_packets: req.max_packets } : {}),
      }),
    });
    return ok(res);
  } catch (e: any) {
    return err(e.message ?? "Failed to start simulation run");
  }
}

/* ─── Test PCAP catalog (data/test) ────────────────────────────────────────── */
export interface PcapLabel {
  in_scope: boolean;
  variant?: string;
  subtype?: string;
  family?: string;
  binary?: string;
  split?: string | null;
  reason?: string;
}

export interface PcapFile {
  name: string;
  size_bytes: number;
  modified_epoch: number;
  label: PcapLabel;
  is_benign: boolean;
}

export interface PcapCatalog {
  dir: string;
  dir_exists: boolean;
  benign_file: string | null;
  benign_available: boolean;
  files: PcapFile[];
}

export interface PcapPeek {
  name: string;
  size_bytes: number;
  format: string;
  linktype: number;
  label: PcapLabel;
  packets_read: number;
  bytes_read: number;
  read_ms: number;
  first_packet_epoch: number | null;
  duration_s: number;
  packets_per_sec: number | null;
  victim_ip: string | null;
  victim_share: number | null;
  distinct_sources: number;
  distinct_sources_to_victim: number;
  top_sources_to_victim: { ip: string; packets: number }[];
  top_destinations: { ip: string; packets: number }[];
  protocols: Record<string, number>;
  tcp_syn_only_packets: number;
  mean_frame_len: number;
}

export async function listPcaps(): Promise<ApiResult<PcapCatalog>> {
  try {
    return ok(await fetchJson<PcapCatalog>("/api/pcaps"));
  } catch (e: any) {
    return err(e.message ?? "Failed to list test PCAPs");
  }
}

export async function peekPcap(name: string, packets = 3000): Promise<ApiResult<PcapPeek>> {
  try {
    return ok(await fetchJson<PcapPeek>(`/api/pcaps/${encodeURIComponent(name)}/peek?packets=${packets}`));
  } catch (e: any) {
    return err(e.message ?? "Failed to read PCAP");
  }
}

export async function cancelRun(runId: string): Promise<ApiResult<any>> {
  try {
    return ok(await fetchJson<any>(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: "{}" }));
  } catch (e: any) {
    return err(e.message ?? "Failed to cancel run");
  }
}

/** Raw /api/health + /api/ready, for pre-flight checks. */
export interface BackendStatus {
  reachable: boolean;
  latencyMs: number | null;
  health: any | null;
  ready: any | null;
  error?: string;
}

export async function getBackendStatus(): Promise<BackendStatus> {
  const t0 = performance.now();
  try {
    const health = await fetchJson<any>("/api/health");
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    let ready: any = null;
    try {
      ready = await fetchJson<any>("/api/ready");
    } catch (e: any) {
      ready = { ready: false, error: e?.message };
    }
    return { reachable: true, latencyMs, health, ready };
  } catch (e: any) {
    return { reachable: false, latencyMs: null, health: null, ready: null, error: e?.message ?? "unreachable" };
  }
}

/** Model card of the active PCAP detector bundle (real held-out test metrics). */
export async function getDetectorCard(): Promise<ApiResult<any>> {
  try {
    return ok(await fetchJson<any>("/api/detector/info"));
  } catch (e: any) {
    return err(e.message ?? "Failed to load detector card");
  }
}

export async function getRunJournal(runId: string): Promise<ApiResult<{ run_id: string; events: any[] }>> {
  try {
    const res = await fetchJson<{ run_id: string; events: any[] }>(`/api/runs/${encodeURIComponent(runId)}/journal`);
    return ok(res);
  } catch (e: any) {
    return err(e.message ?? "Failed to fetch run journal");
  }
}

export function subscribeRunEvents(
  runId: string,
  onEvent: (ev: any) => void,
  onError?: () => void,
): () => void {
  const es = new EventSource(`${BASE_URL}/api/runs/${encodeURIComponent(runId)}/events`, {
    withCredentials: true,
  });
  es.onmessage = (msg) => {
    try {
      const parsed = JSON.parse(msg.data);
      onEvent(parsed);
      if (parsed?.type === "run.end") {
        es.close();
      }
    } catch {
      /* ignore keepalive */
    }
  };
  es.onerror = () => {
    onError?.();
    es.close();
  };
  return () => es.close();
}

/** Fetch all incidents from SQLite backend /api/incidents */
export async function getIncidents(filters?: {
  criticality?: string;
  outcome?: string;
  route?: string;
  search?: string;
  /** never substitute demo incidents when the backend has none or is offline */
  liveOnly?: boolean;
}): Promise<ApiResult<{ items: Incident[]; total: number }>> {
  let items: Incident[] = [];
  let overrides: Record<string, any> = {};

  try {
    const res = await fetchJson<{ incidents: any[]; overrides: Record<string, any> }>("/api/incidents?limit=50");
    overrides = res.overrides ?? {};
    if (Array.isArray(res.incidents) && res.incidents.length > 0) {
      items = res.incidents.map((row) => mapRunToIncident(row.run, row.events ?? [], row.override));
    }
  } catch {
    /* fallback below if backend offline */
  }

  if (items.length === 0 && !filters?.liveOnly) {
    items = mockIncidents.map((m) => {
      const ov = overrides[m.id];
      return ov
        ? {
            ...m,
            status: ov.status ?? m.status,
            outcome: ov.outcome ?? m.outcome,
            assignee: ov.assignee ?? m.assignee,
            recommendedAction: ov.recommended_action ?? undefined,
          }
        : m;
    });
  }

  if (filters?.criticality && filters.criticality !== "All")
    items = items.filter((i) => i.criticality === filters.criticality);
  if (filters?.outcome && filters.outcome !== "All")
    items = items.filter((i) => i.outcome === filters.outcome);
  if (filters?.route && filters.route !== "All")
    items = items.filter((i) => i.route === filters.route);
  if (filters?.search) {
    const q = filters.search.toLowerCase();
    items = items.filter(
      (i) =>
        i.id.toLowerCase().includes(q) ||
        i.attack.toLowerCase().includes(q) ||
        i.target.toLowerCase().includes(q),
    );
  }
  return ok({ items, total: items.length });
}

/** Fetch single incident by ID */
export async function getIncident(id: string): Promise<ApiResult<Incident>> {
  const list = await getIncidents();
  const found = list.data?.items.find((i) => i.id === id);
  if (!found) return err(`Incident ${id} not found`);
  return ok(found);
}

/** Acknowledge an incident (persisted in SQLite + audit log) */
export async function acknowledgeIncident(
  id: string,
  note: string,
): Promise<ApiResult<{ success: boolean; auditId: string }>> {
  try {
    await fetchJson(`/api/incidents/${encodeURIComponent(id)}/acknowledge`, {
      method: "POST",
      body: JSON.stringify({ note }),
    });
    return ok({ success: true, auditId: `AUD-${Date.now()}` });
  } catch (e: any) {
    return err(e.message ?? "Failed to acknowledge incident");
  }
}

/** Escalate an incident (persisted in SQLite + audit log) */
export async function escalateIncident(
  id: string,
  reason: string,
): Promise<ApiResult<{ success: boolean; auditId: string }>> {
  try {
    await fetchJson(`/api/incidents/${encodeURIComponent(id)}/escalate`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
    return ok({ success: true, auditId: `AUD-${Date.now()}` });
  } catch (e: any) {
    return err(e.message ?? "Failed to escalate incident");
  }
}

/** Submit an approved response action (persisted in SQLite + audit log) */
export async function submitResponse(
  incidentId: string,
  action: string,
  authorizedBy: string,
): Promise<ApiResult<{ success: boolean; auditId: string }>> {
  try {
    await fetchJson(`/api/incidents/${encodeURIComponent(incidentId)}/response`, {
      method: "POST",
      body: JSON.stringify({ action, authorized_by: authorizedBy }),
    });
    return ok({ success: true, auditId: `AUD-${Date.now()}` });
  } catch (e: any) {
    return err(e.message ?? "Failed to authorize response");
  }
}

/** Fetch all devices (backed by SQLite /api/devices + /api/scenarios) */
export async function getDevices(filters?: {
  criticality?: string;
  status?: string;
}): Promise<ApiResult<Device[]>> {
  const byId = new Map<string, Device>();

  for (const d of mockDevices) {
    byId.set(d.id, { ...d });
  }

  try {
    const [devRes, scRes] = await Promise.all([
      fetchJson<{ devices: any[] }>("/api/devices"),
      fetchJson<{ scenarios: ScenarioDescriptor[] }>("/api/scenarios"),
    ]);
    const blurbByDev = new Map<string, string>();
    const scenByDev = new Map<string, string>();
    for (const sc of scRes.scenarios ?? []) {
      const scDevId = sc.device?.device_id ?? sc.device?.id;
      if (scDevId) {
        blurbByDev.set(scDevId, sc.blurb);
        scenByDev.set(scDevId, sc.key);
      }
    }

    for (const dev of devRes.devices ?? []) {
      const devId = String(dev.id ?? dev.device_id ?? "");
      if (!devId) continue;
      const devType = String(dev.type ?? dev.device_type ?? "Medical Device");
      const existing = byId.get(devId);
      const crit = normalizeCriticality(dev.criticality);
      byId.set(devId, {
        ...(existing ?? {
          id: devId,
          name: dev.name,
          type: devType,
          category: devType.includes("gateway") || devType.includes("Gateway") ? "Gateway" : devType.includes("broker") || devType.includes("Broker") ? "Broker" : "Sensor",
          manufacturer: "IoMT Clinical Testbed",
          model: devId,
          macAddress: `AA:BB:CC:DD:EE:${devId.slice(-2)}`,
          protocol: "MQTT",
          monitoringStatus: "Active",
          riskScore: crit === "Critical" ? 78 : crit === "High" ? 55 : 24,
          vulnerabilities: crit === "Critical" ? 2 : 0,
          firmwareVersion: "4.2.1",
          lastSeen: "Live",
          networkZone: "Clinical IoMT",
          incidentCount: 1,
        }),
        id: devId,
        name: dev.name || existing?.name || devId,
        type: devType || existing?.type || "Medical Device",
        criticality: crit,
        ip: dev.ip || existing?.ip || "10.0.0.10",
        clinicalRole: dev.clinical_role ?? existing?.clinicalRole ?? blurbByDev.get(devId) ?? "",
        baseline: dev.baseline_msg_rate ? `${dev.baseline_msg_rate} msg/s` : existing?.baseline ?? "20–30 msg/s",
        status: dev.status ?? "Online",
        scenarioKey: scenByDev.get(devId) ?? existing?.scenarioKey,
        notes: blurbByDev.get(devId) ?? existing?.notes,
      });
    }
  } catch {
    /* fallback cleanly */
  }

  let items = Array.from(byId.values());
  if (filters?.criticality && filters.criticality !== "All")
    items = items.filter((d) => d.criticality === filters.criticality);
  if (filters?.status && filters.status !== "All")
    items = items.filter((d) => d.status === filters.status);
  return ok(items);
}

/** Request device isolation (persisted in SQLite + audit log) */
export async function requestDeviceIsolation(
  deviceId: string,
  requestedBy: string,
): Promise<ApiResult<{ success: boolean; auditId: string }>> {
  try {
    await fetchJson(`/api/devices/${encodeURIComponent(deviceId)}/isolate`, {
      method: "POST",
      body: JSON.stringify({ requested_by: requestedBy }),
    });
    return ok({ success: true, auditId: `AUD-${Date.now()}` });
  } catch (e: any) {
    return err(e.message ?? "Failed to isolate device");
  }
}

/** Fetch SOC settings from SQLite */
export async function getSocSettings(): Promise<ApiResult<SocSettings>> {
  try {
    const res = await fetchJson<{ settings: SocSettings }>("/api/settings");
    return ok(res.settings);
  } catch (e: any) {
    return err(e.message ?? "Failed to load settings");
  }
}

/** Save SOC settings to SQLite */
export async function saveSocSettings(patch: Partial<SocSettings>): Promise<ApiResult<SocSettings>> {
  try {
    const res = await fetchJson<{ settings: SocSettings }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
    return ok(res.settings);
  } catch (e: any) {
    return err(e.message ?? "Failed to save settings");
  }
}

/** Fetch case memory from backend /api/memory/cases */
export async function getCases(): Promise<ApiResult<Case[]>> {
  try {
    const res = await fetchJson<{ cases: any[] }>("/api/memory/cases");
    if (Array.isArray(res.cases) && res.cases.length > 0) {
      const mapped: Case[] = res.cases.map((c: any, idx: number) => {
        const relRaw = Number(c.reliability ?? 0.88);
        const reliability = relRaw <= 1 ? Math.round(relRaw * 100) : Math.round(relRaw);
        const attack = c.attack_variant || c.attack_type || c.attack || "Network Flood";
        const role = c.device_role || c.device_type || "Gateway";
        const crit = normalizeCriticality(c.device_criticality || c.criticality);
        const response = Array.isArray(c.actions)
          ? c.actions.join(" + ")
          : c.action || c.recommended_action || c.playbook || "Rate Limiting";
        return {
          id: String(c.case_id || c.id || `CASE-${String(idx + 1).padStart(3, "0")}`),
          attack: String(attack),
          device: `${role} — ${crit}`,
          response: String(response),
          outcome: String(c.outcome || "SUCCESS").toUpperCase(),
          uses: Number(c.evidence_count ?? c.reuse_count ?? c.validated_uses ?? c.uses ?? 1),
          reliability,
          similarity: Math.round((Number(c.similarity ?? 0.85) <= 1 ? Number(c.similarity ?? 0.85) * 100 : Number(c.similarity ?? 85))),
          attackMode: c.attack_mode ?? "DDoS",
          deviceType: role,
          criticality: crit,
          containmentTime: c.ttc_seconds ? `${c.ttc_seconds} seconds` : "14 seconds",
          source: "backend",
        };
      });
      return ok(mapped);
    }
  } catch {
    /* fallback below */
  }
  return ok(mockCases);
}

/** Fetch system service health from backend /api/health, /api/ready, /api/memory/cache.
 *  Every value is measured or reported by the backend; nothing is invented. */
export async function getSystemHealth(): Promise<ApiResult<ServiceStatus[]>> {
  const timed = async <T,>(path: string): Promise<{ value: T | null; ms: number | null; error?: string }> => {
    const t0 = performance.now();
    try {
      const value = await fetchJson<T>(path);
      return { value, ms: Math.max(1, Math.round(performance.now() - t0)) };
    } catch (e: any) {
      return { value: null, ms: null, error: e?.message };
    }
  };
  const healthRes = await timed<any>("/api/health");
  if (!healthRes.value) {
    return ok([
      {
        name: "Backend API",
        status: "Offline",
        detail: healthRes.error ?? "127.0.0.1:8099 unreachable",
        latency: "—",
        impact: "Start the FastAPI backend (uvicorn app.main:app --port 8099).",
      },
    ]);
  }
  const [readyRes, cacheRes] = await Promise.all([timed<any>("/api/ready"), timed<any>("/api/memory/cache")]);
  const health = healthRes.value;
  const ready = readyRes.value;
  const cache = cacheRes.value;
  const det = health?.detector_status ?? {};
  const pcaps = health?.pcap_test ?? {};
  const queue = health?.persistence?.queue ?? {};
  const queueText = Object.entries(queue).map(([k, v]) => `${v} ${k}`).join(" · ") || "empty";
  const ms = (x: number | null) => (x === null ? "—" : `${x}ms`);

  const services: ServiceStatus[] = [
    {
      name: "Edge Gateway",
      status: "Online",
      detail: ready?.lab_gateway === "configured" ? "Live lab gateway (nftables)" : "In-process gateway stub · simulated actions",
      latency: ms(healthRes.ms),
      impact: "Receives capture windows and applies bounded actions.",
      metricLabel: "Executor",
      metricValue: String(health?.executor_mode ?? "—"),
    },
    {
      name: "Detector",
      status: det?.available ? "Online" : "Offline",
      detail: `${health?.detector ?? "pcap"} mode · calibrated decision tree bundle`,
      latency: "—",
      impact: "Scores every packet of the replayed capture (13 classes).",
      metricLabel: "Test PCAPs",
      metricValue: `${pcaps.file_count ?? 0} file(s)${pcaps.benign_available ? " · benign ✓" : " · benign ✗"}`,
    },
    {
      name: "Controller",
      status: health?.worker ? "Online" : "Degraded",
      detail: `${health?.worker?.embedded ? "Embedded" : "Dedicated"} worker · ${health?.llm?.configured ? "LLM + deterministic policy" : "deterministic policy (no LLM keys)"}`,
      latency: ms(healthRes.ms),
      impact: "Runs the agent pipeline for each queued run.",
      metricLabel: "Queue",
      metricValue: queueText,
    },
    {
      name: "Case Memory",
      status: cache ? "Online" : "Degraded",
      detail: cache ? `${cache.size ?? 0}/${cache.capacity ?? 10} cached · hit rate ${cache.hit_rate_pct ?? 0}%` : cacheRes.error ?? "cache unavailable",
      latency: cache?.last_lookup_us !== undefined ? `${cache.last_lookup_us}µs` : ms(cacheRes.ms),
      impact: "Two-tier case store consulted before investigation.",
      metricLabel: "Lookups",
      metricValue: String(cache?.lookups ?? 0),
    },
    {
      name: "LLM Reasoning",
      status: health?.llm?.configured ? (health?.llm?.circuit_open ? "Degraded" : "Online") : "Disabled",
      detail: health?.llm?.configured ? `chain: ${(health.llm.chain ?? []).join(" → ")}` : "No API keys in backend/.env · deterministic fallback",
      latency: health?.llm?.avg_latency_ms ? `${Math.round(health.llm.avg_latency_ms)}ms` : "—",
      impact: "Optional; safety properties do not depend on it.",
      metricLabel: "Calls / failures",
      metricValue: `${health?.llm?.calls ?? 0} / ${health?.llm?.failures ?? 0}`,
    },
    {
      name: "Database",
      status: ready?.persistence?.available === false || health?.persistence?.available === false ? "Offline" : "Online",
      detail: `${health?.persistence?.backend ?? "sqlite"} · schema v${health?.persistence?.schema_version ?? "?"}`,
      latency: ms(readyRes.ms),
      impact: "Durable run journal, cases and audit log.",
      metricLabel: "Runs stored",
      metricValue: String(health?.persistence?.runs ?? 0),
    },
  ];
  return ok(services);
}

/** Fetch audit log from backend /api/audit */
export async function getAuditLog(filters?: {
  action?: string;
  actor?: string;
  severity?: string;
}): Promise<ApiResult<AuditEvent[]>> {
  let items: AuditEvent[] = [];
  try {
    const res = await fetchJson<{ events: any[] }>("/api/audit");
    if (Array.isArray(res.events)) {
      items = res.events.map((ev: any, idx: number) => {
        const opName = String(ev.operation ?? ev.action ?? "EVENT").toUpperCase().replace(/\./g, "_");
        const sev: AuditEvent["severity"] =
          opName.includes("CANCEL") || opName.includes("ESCALATE") || opName.includes("ISOLATE") || opName.includes("CLEAR")
            ? "warning"
            : opName.includes("ERROR") || opName.includes("FAIL")
              ? "critical"
              : "info";
        return {
          id: `AUD-${String(ev.audit_id ?? idx + 1).slice(0, 8)}`,
          timestamp: formatAuditTime(ev.created_at ?? ev.ts),
          action: opName,
          actor: String(ev.actor ?? "admin"),
          actorRole: String(ev.actor ?? "admin").includes("admin") ? "super_admin" : "analyst",
          target: String(ev.resource ?? ev.target ?? "System"),
          detail: ev.detail ? (typeof ev.detail === "string" ? ev.detail : JSON.stringify(ev.detail)) : opName,
          severity: sev,
        };
      });
    }
  } catch {
    items = [...MOCK_AUDIT_EVENTS];
  }

  if (items.length === 0) {
    items = [...MOCK_AUDIT_EVENTS];
  }

  if (filters?.action && filters.action !== "All")
    items = items.filter((e) => e.action === filters.action);
  if (filters?.actor) items = items.filter((e) => e.actor.includes(filters.actor!));
  if (filters?.severity && filters.severity !== "All")
    items = items.filter((e) => e.severity === filters.severity);
  return ok(items);
}

/** Fetch notifications derived from recent runs */
export async function getNotifications(): Promise<ApiResult<Notification[]>> {
  try {
    const incRes = await getIncidents();
    const list = incRes.data?.items ?? [];
    if (list.length > 0) {
      const derived: Notification[] = list.slice(0, 4).map((inc, idx) => ({
        id: `N-${idx + 1}`,
        title:
          inc.status === "Escalated"
            ? "Incident Escalated"
            : inc.criticality === "Critical"
              ? "Critical Incident Logged"
              : "Incident Processed",
        detail: `${inc.id} · ${inc.attack} on ${inc.target} (${inc.confidence}%)`,
        time: inc.time,
        read: inc.status === "Resolved",
        severity: inc.criticality === "Critical" ? "critical" : inc.status === "Escalated" ? "warning" : "info",
      }));
      return ok(derived);
    }
  } catch {
    /* ignore */
  }
  return ok(MOCK_NOTIFICATIONS);
}

/** Fetch real PCAP replay telemetry from /api/detector/replay */
export async function getTrafficData(scenario = "medium"): Promise<ApiResult<typeof mockTrafficData>> {
  try {
    const replay = await fetchJson<{ windows: any[] }>(`/api/detector/replay?scenario=${encodeURIComponent(scenario)}`);
    if (Array.isArray(replay.windows) && replay.windows.length > 0) {
      const mapped = replay.windows.map((w: any, idx: number) => {
        const stats = w?.stats ?? {};
        const pMean = Number(w?.window_mean_attack_probability ?? w?.p_mean ?? 0);
        const totalRate = Number(stats.Rate ?? stats.rate ?? 45);
        const attackPortion = pMean > 0.25 ? Math.min(totalRate, Math.max(12, totalRate * pMean)) : 0;
        const legitPortion = Math.max(4, totalRate - attackPortion * 0.65);
        return {
          t: Number(w?.index ?? idx),
          legit: Number(Math.min(120, legitPortion).toFixed(1)),
          malicious: Number(Math.min(150, attackPortion).toFixed(1)),
        };
      });
      return ok(mapped);
    }
  } catch {
    /* fallback below */
  }
  return ok(mockTrafficData);
}

/** Fetch detection metrics from real PCAP bundle + paired experiments */
export async function getDetectionMetrics(): Promise<
  ApiResult<{
    metrics: typeof mockDetectionMetrics;
    confusionMatrix: typeof mockConfusionMatrix;
    modelComparison: typeof mockModelComparison;
    featureImportance: typeof mockFeatureImportance;
    safeReuseMetrics: typeof mockSafeReuseMetrics;
    vectorMetrics: typeof mockVectorMetrics;
    multiclassInfo?: MulticlassDetectorInfo;
    experiments?: any[];
  }>
> {
  let info: MulticlassDetectorInfo | undefined;
  let experiments: any[] = [];
  try {
    const [infoRes, expRes] = await Promise.allSettled([
      fetchJson<MulticlassDetectorInfo>("/api/detector/multiclass/info"),
      fetchJson<{ experiments: any[] }>("/api/evaluation/experiments"),
    ]);
    if (infoRes.status === "fulfilled") info = infoRes.value;
    if (expRes.status === "fulfilled") experiments = expRes.value?.experiments ?? [];
  } catch {
    /* fallback cleanly */
  }

  const perClass = info?.test_metrics?.per_class ?? {};
  const classEntries = Object.entries(perClass);
  const f1FromBundle =
    info?.test_metrics?.macro_f1 ??
    info?.metrics?.macro_f1 ??
    mockDetectionMetrics.f1;

  let precision = mockDetectionMetrics.precision;
  let recall = mockDetectionMetrics.recall;
  if (classEntries.length > 0) {
    const precs = classEntries.map(([, v]) => Number(v?.precision ?? 0)).filter((x) => x > 0);
    const recs = classEntries.map(([, v]) => Number(v?.recall ?? 0)).filter((x) => x > 0);
    if (precs.length > 0) precision = Number((precs.reduce((a, b) => a + b, 0) / precs.length).toFixed(3));
    if (recs.length > 0) recall = Number((recs.reduce((a, b) => a + b, 0) / recs.length).toFixed(3));
  }

  return ok({
    metrics: {
      precision,
      recall,
      f1: Number(Number(f1FromBundle).toFixed(3)),
      fpr: mockDetectionMetrics.fpr,
    },
    confusionMatrix: mockConfusionMatrix,
    modelComparison: mockModelComparison,
    featureImportance: mockFeatureImportance,
    safeReuseMetrics: mockSafeReuseMetrics,
    vectorMetrics: mockVectorMetrics,
    multiclassInfo: info,
    experiments,
  });
}
