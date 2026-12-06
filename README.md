# MediSOC — Adaptive Autonomous Cyber Defense for IoMT Networks

[![Backend CI](https://github.com/HaiderAbbas0/FYP/actions/workflows/backend-ci.yml/badge.svg)](https://github.com/HaiderAbbas0/FYP/actions/workflows/backend-ci.yml)
[![Frontend CI](https://github.com/HaiderAbbas0/FYP/actions/workflows/frontend-ci.yml/badge.svg)](https://github.com/HaiderAbbas0/FYP/actions/workflows/frontend-ci.yml)
[![System Smoke Test](https://github.com/HaiderAbbas0/FYP/actions/workflows/system-smoke.yml/badge.svg)](https://github.com/HaiderAbbas0/FYP/actions/workflows/system-smoke.yml)

MediSOC is a final-year project that detects resource-exhaustion attacks (DoS, DDoS and MQTT floods) on
Internet-of-Medical-Things networks and responds to them through a multi-agent pipeline. A trained 13-class
detector scores raw network packets; a controller then routes each incident through case memory, five
investigation specialists, an explainer, a response agent and a deterministic safety policy before a bounded,
reversible action is applied and its outcome is measured.

The **MediSOC dashboard** lets you replay real CICIoMT2024 test captures through the whole pipeline and watch every
step execute live, with the evidence each agent produced.

## Team

| Name | Student ID |
| --- | --- |
| Mohammad Haider Abbas | 23i-2558 |
| Hamd Ul Haq | 23i-0081 |
| Ayesha Ikram | 23i-0109 |

---

## Contents

- [How it works](#how-it-works)
- [Detector results](#detector-results)
- [Repository layout](#repository-layout)
- [Requirements](#requirements)
- [Quick start (Windows)](#quick-start-windows)
- [Running a simulation](#running-a-simulation)
- [Dashboard pages](#dashboard-pages)
- [Configuration](#configuration)
- [Tests and CI](#tests-and-ci)
- [Docker deployment](#docker-deployment)
- [API reference](#api-reference)
- [Troubleshooting](#troubleshooting)
- [Scope and limitations](#scope-and-limitations)
- [Further documentation](#further-documentation)

---

## How it works

```mermaid
flowchart LR
    P[Test PCAP<br/>data/test] --> G[Capture ingest<br/>edge gateway]
    G --> F[Feature extraction<br/>74 causal features]
    F --> D[Detector<br/>calibrated decision tree<br/>13 classes]
    D -->|window fires| M[Case memory<br/>cache + case store]
    M --> PL[Planner<br/>routing depth]
    PL --> I[Investigator<br/>5 specialists]
    I --> E[Explainer]
    E --> R[Response agent<br/>bounded action]
    R --> PO{Policy gate<br/>8 hard rules}
    PO -->|PASS| A[Actuator<br/>gateway stub]
    PO -->|ESCALATE| H[Human analyst]
    A --> O[Outcome validation<br/>availability probe]
    O --> W[Case write-back<br/>only if measured]
```

| Stage | What it does |
| --- | --- |
| **Capture ingest** | Reads the selected capture, finds the victim IP, attacking sources, protocol mix and packet rate. |
| **Feature extraction** | Decodes packet headers and builds causal per-packet features over a 20-packet context and a 1,024-packet attacker-cardinality horizon (74 extracted, 69 used by the model). |
| **Detector** | Calibrated 13-class decision tree (`run_c53a51becb`). A window of packets fires when its mean P(attack) ≥ 0.5. |
| **Case memory** | Two-tier store (10-entry secondary cache, then the primary case store) with a reuse gate. |
| **Planner** | Chooses how much reasoning the incident needs (LOW / MEDIUM / HIGH path) and which specialists to run. |
| **Investigator** | Log, threat-intel, device-context, traffic and history specialists run in parallel, isolated processes; results are fused, with an LLM when keys are configured. |
| **Explainer** | Writes the human-readable rationale (LLM or deterministic template). |
| **Response** | Selects an action from the pre-approved, reversible action catalog. |
| **Policy gate** | Eight deterministic rules (allowlist, confidence ≥ 0.8, 300 s unattended limit, device class, reversibility, evidence, catalog, attack shape). Fails closed to human escalation. |
| **Actuator + validation** | Applies the action to the in-process gateway stub, probes service availability, and stores the case only if the outcome was independently measured. |

LLM reasoning (Groq and Gemini, with key rotation and a circuit breaker) is optional. Without keys, every agent
uses its deterministic path and the safety properties are unchanged.

---

## Detector results

Measured on the **held-out CICIoMT2024 test captures** (1,299,644 packets), run `run_c53a51becb`. Source:
[`FYP_IoMT_PCAP_Detector.ipynb`](FYP_IoMT_PCAP_Detector.ipynb) and
[`agents/Detector_Run_2/run_c53a51becb/`](agents/Detector_Run_2/run_c53a51becb/).

| Metric (test, selected decision tree) | Value |
| --- | --- |
| Macro-F1, variant level (13 classes) | **0.8835** |
| Macro-F1, subtype / family / binary | 0.9947 / 0.9694 / 0.9870 |
| Accuracy / balanced accuracy | 0.9084 / 0.8994 |
| ROC-AUC (macro, one-vs-rest) | 0.9876 |
| Benign false-alarm rate | 0.0017 |
| VAL macro-F1 (same capture sessions as training) | 0.9806 |
| Inference latency (1,000-packet batch, p95, 2-core CPU) | 3.59 ms |
| Peak inference RAM / model size on disk | 17.0 MB / 0.106 MB |

The deployed bundle adds Platt calibration so the controller can route on confidence; its test variant macro-F1 is
**0.8584**. Nine models were compared (decision tree, logistic regression, AdaBoost, XGBoost, LightGBM, BiRNN,
random forest, Transformer and a dummy floor). All non-trivial models scored between 0.8799 and 0.8908 test macro-F1;
the decision tree was selected on a composite of VAL macro-F1 (0.6), latency (0.2) and memory (0.2).

**Known weaknesses.** The protocol (subtype) is almost always right; most remaining error is DoS vs DDoS of the same
protocol (swap rate 0.0919). The weakest classes are MQTT-DDoS-Publish (recall 0.1157, mostly predicted as
MQTT-DoS-Publish) and DoS-ICMP (recall 0.7511). The **Evaluation** page shows every table: per-class results, the
13×13 confusion matrix, the generalisation gap, leave-capture-out recall and the feature ablations.

---

## Repository layout

```
FYP-main/
├── agents/                     Agent implementations
│   ├── controller/             Pipeline coordination and routing
│   ├── detector/               Capture registry, model adapters
│   ├── investigator/           Evidence fusion + specialists/ (log, threat, device, traffic, history)
│   ├── memory/  explainer/  response/
│   └── Detector_Run_2/run_c53a51becb/   Trained bundle, reports, figures, notebook copy
├── backend/                    FastAPI service (port 8099)
│   ├── app/                    API, auth, persistence, worker, policy, detector runtime, PCAP catalog
│   ├── tests/                  Unit and integration tests (+ fixtures/pcap for CI)
│   ├── gateway/                Optional isolated Linux lab gateway (nftables)
│   ├── migrations/             Database schema
│   ├── requirements.txt
│   └── .env.example
├── frontend/                   MediSOC dashboard (React 19 + Vite + Tailwind, port 5178)
├── src/                        Earlier dashboard prototype (port 8443)
├── data/
│   ├── test/                   Put the CICIoMT2024 test PCAPs here (git-ignored)
│   └── *.pcap.csv              CICIoMT2024 CSV feature files
├── docs/                       Architecture, runbooks, evidence (see Further documentation)
├── scripts/                    Evaluation export and test-fixture tools
├── FYP_IoMT_PCAP_Detector.ipynb    Detector training notebook (PCAP-native)
├── compose.yaml                PostgreSQL + API + worker
└── .github/workflows/          CI pipelines
```

---

## Requirements

- **Python 3.12 or 3.13**
- **Node.js 22**
- **Git with Git LFS**, so that images and model files download as real files
- The **CICIoMT2024 test PCAPs** (`*_test.pcap`, including `Benign_test.pcap`) for simulations
- About 8 GB of RAM is comfortable. A run only reads the first 1,200–12,000 packets of a capture, so the 1+ GB files are fine.

No database server is needed for local use (SQLite is created automatically). LLM API keys are optional.

---

## Quick start (Windows)

All commands are for **PowerShell**. On macOS/Linux use `.venv/bin/python` instead of `.\.venv\Scripts\python.exe`.

### 1. Get the code

```powershell
git lfs install
git clone https://github.com/HaiderAbbas0/FYP.git
cd FYP
```

If you already have a copy without LFS, run `git lfs pull` inside it to replace the image placeholders.

### 2. Add the test captures

Copy the CICIoMT2024 test PCAPs into `data\test\`, **keeping their original file names**. The expected label of
each capture is read from its name. `Benign_test.pcap` is required: every run starts with two benign windows from it.

### 3. Backend (terminal 1)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m pip install --no-deps -e ..

# every time you start it
$env:IDS_AUTH_DEV_LOCALHOST = 'true'
$env:IDS_SESSION_SECRET = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8099
```

Check it at <http://127.0.0.1:8099/api/health>.

### 4. Frontend (terminal 2)

```powershell
cd frontend
npm ci
npm run dev
```

Open <http://localhost:5178> and sign in:

| Role | Email | Password |
| --- | --- | --- |
| Super Admin | `admin@iomt-testbed.local` | `admin123` |
| Analyst | `analyst@iomt-testbed.local` | `analyst123` |
| Viewer | `viewer@iomt-testbed.local` | `viewer123` |

These accounts are seeded for local development; change them before any shared deployment.

### 5. Optional: LLM reasoning

Create `backend\.env` (plain text) with one or both keys, then restart the backend:

```
GROQ_API_KEYS=gsk_...
GEMINI_API_KEYS=AIza...
```

The **Use LLM reasoning** switch on the Simulation page unlocks once the backend reports the keys.

---

## Running a simulation

1. Open **Attack Simulation**. The pre-flight checklist confirms the API, database, detector, worker, capture folder
   and benign baseline.
2. Pick a **test capture**. The preview reads the real file: victim IP, attacking sources, protocols, packet rate and
   the expected label from the file name.
3. Pick the **target role**. Device criticality changes the route through the pipeline:

   | Role | Device | Criticality |
   | --- | --- | --- |
   | Low | Sensor-02 (`SN-02`) | Low |
   | High | Broker-01 (`BR-01`) | High |
   | Critical | Gateway-01 (`GW-01`) | Critical |

4. Choose how many packets to analyse (1.2k–12k) and the playback speed, then **Run Pipeline on Capture**.

The page streams the run journal live:

- **Detection chart:** packets predicted attack vs benign per window and the window's mean P(attack) against the
  0.5 threshold. The first two windows are the benign baseline.
- **Step-by-step timeline:** ten stages, from capture ingest to outcome validation. Each one expands to show its
  measured timings, decisions, specialist findings, policy checks and the raw JSON evidence.
- **Label check:** whether the detected class matches the capture's file-name label.
- **Export run report:** downloads the full journal and a stage-by-stage summary as JSON.

Every run is also stored as an incident, so it appears on the Dashboard and the Incidents page.

**Why outcomes say `UNVALIDATED`.** The gateway stub can measure service availability but not whether malicious
traffic actually dropped. By design the system then refuses to store the run as reusable precedent. A
`SUCCESS` outcome requires the optional live lab gateway and an independent traffic sensor (see
[`backend/gateway/README.md`](backend/gateway/README.md)).

---

## Dashboard pages

| Page | Data |
| --- | --- |
| **Overview** | Live: recent runs and incidents, latest capture replay, detections per day, detector macro-F1, service health. |
| **Attack Simulation** | Live: real test captures replayed through the full pipeline. |
| **Evaluation** | Detection tab: measured notebook results (toggle between the selected and the calibrated model). Safe Reuse, Response and System tabs: illustrative values, clearly marked, not measured results. |
| **System** | Live: measured API latency, worker queue, case cache, LLM status, database. |
| Incidents, Devices, Case Memory, Audit Log, Reports | Live backend data where available; may fall back to demonstration data when the backend has none. |

To refresh the Evaluation page after retraining the detector:

```powershell
python scripts\export_evaluation_results.py
```

---

## Configuration

Set these as environment variables or in `backend\.env`. See [`backend/.env.example`](backend/.env.example) for the full list.

| Variable | Purpose | Default |
| --- | --- | --- |
| `IDS_AUTH_DEV_LOCALHOST` | Grants admin access to requests from this computer (local development only). | `false` |
| `IDS_SESSION_SECRET` | Signing secret for browser sessions (at least 32 characters). | none |
| `IDS_API_KEYS_JSON` | Hashed API keys and roles (`viewer`, `operator`, `admin`) for shared deployments. | `{}` |
| `GROQ_API_KEYS`, `GEMINI_API_KEYS` | Optional LLM keys (comma-separated pools). | none |
| `LLM_PROVIDER_CHAIN` | Provider order. An empty value disables the LLM. | `groq,gemini` |
| `IDS_PCAP_DIR` | Use another folder for test captures. | `data/test` |
| `DATABASE_URL` | PostgreSQL URL; empty means local SQLite. | SQLite |
| `IDS_AUTH_TRUSTED_ORIGINS_JSON` | Extra browser origins allowed to start runs (local ports 5178, 5173 and 8443 are always trusted). | `[]` |
| `IDS_DETECTOR` | `pcap` (trained bundle) or `legacy`. | `pcap` |

`backend\.env` may be saved as UTF-8 or UTF-16; both are read. It is git-ignored and must never be committed.

---

## Tests and CI

Run the backend tests the way CI does:

```powershell
cd backend
$env:LLM_PROVIDER_CHAIN = ''
.\.venv\Scripts\python.exe -m unittest discover -s tests
```

Frontend checks:

```powershell
cd frontend
npx tsc --noEmit
npm run build
```

**Capture-dependent tests.** The full captures are too large for git, so tests that replay them are skipped with an
explicit reason on a checkout without captures (for example GitHub Actions) and run wherever the captures exist. To
run them in CI too, commit trimmed real captures (the first 4,500 packets of each, ≈10–25 MB in total):

```powershell
python scripts\make_test_fixtures.py
git add backend/tests/fixtures/pcap
```

Set `IDS_REQUIRE_CAPTURES=1` to make those tests fail instead of skip on a machine that should have the captures.

| Workflow | What it checks |
| --- | --- |
| **Backend CI** | Ruff lint, unit tests on Python 3.12 and 3.13, PostgreSQL integration tests |
| **Frontend CI** | TypeScript type-check, Vite build, format check |
| **System Smoke Test** | 45 paired pipeline runs through separate API and worker processes |
| **Docker Build** | Compose file validation and image build |
| **Release** | Backend tests and frontend build on release |

---

## Docker deployment

[`compose.yaml`](compose.yaml) runs PostgreSQL 16, the API and a dedicated worker. Set the secrets first:

```powershell
$env:IDS_DB_PASSWORD = '<database password>'
$env:IDS_SESSION_SECRET = '<at least 32 random characters>'
$env:IDS_API_KEYS_JSON = '{"soc-admin":{"sha256":"<sha256 of your raw key>","role":"admin"}}'
docker compose up --build
```

The API is published on `127.0.0.1:8099` only. The image includes seed cases and fixtures; mount the test captures
separately for capture replay. Details: [`docs/haider/RUNTIME_RUNBOOK.md`](docs/haider/RUNTIME_RUNBOOK.md).

---

## API reference

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health`, `/api/ready` | Service status, LLM status, queue, persistence |
| `POST` | `/api/auth/login` | Dashboard sign-in (signed HttpOnly session cookie) |
| `GET` | `/api/pcaps` | Captures in the test folder, labelled from their file names |
| `GET` | `/api/pcaps/{name}/peek?packets=N` | Victim IP, sources, protocols and rate from the first N packets |
| `POST` | `/api/runs` | Start a run, for example `{"scenario":"medium","source_mode":"capture_replay","pcap_file":"TCP_IP-DoS-TCP_test.pcap","max_packets":3000}` |
| `GET` | `/api/runs/{id}/events` | Live run journal (Server-Sent Events) |
| `GET` | `/api/runs/{id}/journal` | Full persisted journal |
| `POST` | `/api/runs/{id}/cancel` | Cancel a run |
| `GET` | `/api/incidents`, `/api/scenarios`, `/api/devices` | Incidents, scenario roles, device registry |
| `GET` | `/api/detector/info` | Model card with held-out test metrics |
| `GET` | `/api/memory/cases`, `/api/memory/cache` | Case store and secondary cache |

`source_mode` can also be `fixture` (seeded synthetic evidence, no captures or model needed) or `live_lab`.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Logo and background images don't load | The images are Git LFS files. Run `git lfs install` then `git lfs pull`. |
| **Use LLM reasoning** switch is locked | The text under the switch names the cause. Save `backend\.env` as plain text with `GROQ_API_KEYS` / `GEMINI_API_KEYS`, restart the backend, then click **Refresh folder & status**. |
| `403 Cross-origin cookie mutation rejected` | Open the dashboard at `http://localhost:5178`. For another address, add it to `IDS_AUTH_TRUSTED_ORIGINS_JSON`. |
| Pre-flight shows no captures or no benign baseline | Put the PCAPs, including `Benign_test.pcap`, in `data\test\` with their original names. |
| Port 5178 is already in use | Close the other process. A different port needs adding to `IDS_AUTH_TRUSTED_ORIGINS_JSON`. |
| `401` after restarting the backend | The session secret changed; sign in again. |
| Tests report `skipped ... real CICIoMT2024 test captures are not present` | Expected without captures; see [Tests and CI](#tests-and-ci). |

---

## Scope and limitations

- **Offline replay.** Simulations read packets from capture files; the response is applied to an in-process gateway
  stub. Nothing is sent onto a network unless the separate lab gateway is deployed and enabled.
- **Outcome measurement.** Attack suppression is not measured without the lab gateway's independent sensor, so
  outcomes stay `UNVALIDATED` and no reusable precedent is stored.
- **Source cardinality.** The pipeline treats attacker count as unknown, so the policy disallows single-source
  blocking and prefers upstream rate limiting, even though raw captures contain source addresses.
- **DoS vs DDoS.** The detector separates protocols reliably but confuses attack scale for some classes (see
  [Detector results](#detector-results)).
- **Clinical safety.** Passing tests and simulations does not establish clinical safety, live suppression or
  production readiness.

---

## Further documentation

| Document | Contents |
| --- | --- |
| [`docs/AGENT_ARCHITECTURE.md`](docs/AGENT_ARCHITECTURE.md) | Agent architecture |
| [`docs/AGENT_ORCHESTRATION_ARCHITECTURE.md`](docs/AGENT_ORCHESTRATION_ARCHITECTURE.md) | Orchestration and routing |
| [`docs/haider/RUNTIME_RUNBOOK.md`](docs/haider/RUNTIME_RUNBOOK.md) | Runtime, authentication, PostgreSQL, workers, lab activation |
| [`docs/haider/EVALUATION_GUIDE.md`](docs/haider/EVALUATION_GUIDE.md) | Paired architecture evaluation harness |
| [`docs/hamd/PCAP_README.md`](docs/hamd/PCAP_README.md) | Overview of the 15 test PCAPs |
| [`docs/hamd/IoMT_PCAP_Detector_HANDOFF.md`](docs/hamd/IoMT_PCAP_Detector_HANDOFF.md) | Detector training handoff |
| [`agents/README.md`](agents/README.md) | Agent package ownership |
| [`backend/README.md`](backend/README.md) | Backend service details |
| [`backend/gateway/README.md`](backend/gateway/README.md) | Isolated lab gateway |

The CICIoMT2024 dataset is published by the Canadian Institute for Cybersecurity, University of New Brunswick.
