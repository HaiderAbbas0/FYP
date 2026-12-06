# Handoff — Test-PCAP Simulation, Live Dashboard, Evaluation Results and CI

**Date:** 6 December 2026
**Scope:** everything changed in this work session: replaying real CICIoMT2024 test captures through the agent
pipeline from the dashboard, the bugs that the first real runs exposed, the Evaluation page, the live Dashboard and
System Health pages, runtime fixes (LLM keys, login origins), the backend CI fix, and the root README.
**Status:** pushed to `main`. Two real-capture runs verified end to end on the developer's Windows machine. Backend
tests pass on Python 3.12 and 3.13.

---

## 1. Summary

| Area | Before | After |
| --- | --- | --- |
| Simulation page | Hard-coded attack vectors, devices, checklist, phase cards and random metrics; started a fixed scenario | Lists the real PCAPs in `data/test`, previews each file, replays the chosen capture through the full pipeline and shows all ten stages live with their evidence |
| Specialists | Analysed the **first** scored window, which is a benign baseline window when the replay has benign lead-in | Analyse the window that triggered detection |
| Log specialist | TCP flags present where the baseline had none were reported as "within normal range" | Reported as abnormal connection churn |
| Dashboard / System Health | Seeded with mock incidents, traffic, F1 0.957 and fake latencies/uptime | Real runs, latest capture replay, real detector macro-F1, measured service status |
| Evaluation page | Invented numbers (F1 0.957, 2×2 confusion matrix, made-up model comparison) | Detection tab uses the exact notebook / run `run_c53a51becb` results; other tabs kept but marked illustrative |
| LLM reasoning | Keys in a UTF-16 `.env` silently ignored | `.env` read in UTF-8, UTF-8-BOM or UTF-16; the UI explains why the switch is locked |
| Starting runs | `403 Cross-origin cookie mutation rejected` when `.env` was copied from `.env.example` | Local dashboard origins always trusted |
| Backend CI | 53 tests failing on GitHub (captures not in the repo) | 220 tests, 0 failures on 3.12 and 3.13; capture tests skip with a reason; 18 new tests |

---

## 2. How the test-PCAP simulation works

### 2.1 Where the captures live

Put the CICIoMT2024 test captures in **`data/test/`** with their original file names. The backend resolves the
capture folder in this order (`backend/app/pcap_catalog.py → pcap_dir()`):

1. `IDS_PCAP_DIR` environment variable, if set
2. `data/test/`, if it holds any capture
3. `data/pcap_test/` (older location), if it holds any capture
4. `backend/tests/fixtures/pcap/` (trimmed CI fixtures), if it holds any capture
5. otherwise `data/test/` (empty; the dashboard says what to add)

`data/test/*` is git-ignored except its `README.md`, so the multi-GB captures can never be committed by accident.
The capture registry (`agents/detector/captures.py`), the detector agent constants, the multiclass adapter and the
backend config all use this one resolution.

### 2.2 Ground truth

CICIoMT2024 captures carry no label field. The expected class is parsed from the file name using the **same
`LABEL_RULES` as the training notebook** (§4): 13 variants → subtype → family → binary. Recon, ARP spoofing,
malformed MQTT and BLE captures are reported as out of scope. Each run compares the predicted variant with this
label (`variant_match`, `family_match`).

### 2.3 Run timeline

For a run on capture *X* with a packet budget *N* (1,200 / 3,000 / 6,000 / 12,000 on the page):

| Windows | Source | Packets per window |
| --- | --- | --- |
| w0–w1 | `Benign_test.pcap` (benign baseline) | N ÷ 6 |
| w2–w7 | first N packets of capture *X*, unmixed | N ÷ 6 |

Every packet is decoded, featurised and scored by the calibrated decision tree. A window **fires** when its mean
P(attack) ≥ 0.5, and the first window that fires becomes the incident. The incident carries the predicted variant
and calibrated confidence, the **victim IP** (most frequent destination in the capture), the **top attacking
source** and the **capture's real packet rate**.

### 2.4 Target role

The page offers three roles that map to the backend's device registry. Criticality is what changes routing and policy:

| Role on page | Scenario key | Device | Criticality |
| --- | --- | --- | --- |
| Low | `low` | Sensor-02 (`SN-02`) | Low |
| High | `medium` | Broker-01 (`BR-01`) | High |
| Critical | `high` | Gateway-01 (`GW-01`) | Critical |

### 2.5 What the page shows

- **Pre-flight checklist**, all real: API reachable (measured latency), database, detector bundle loaded, worker,
  test folder found, benign baseline present, LLM keys (optional).
- **Capture preview** read from the file: packets read and time, victim IP and share, packet rate, sources →
  victim, protocol mix, top attacking IPs, expected label.
- **Detection chart:** predicted attack vs benign packets per window, mean P(attack), the 0.5 threshold, the benign
  baseline band and the detection marker.
- **Ten-stage timeline:** capture ingest, preprocessing & features, detection, case memory, planner, investigation
  (5 specialists), explanation, response, policy gate, execution & outcome validation. Each stage shows its
  duration, a one-line summary, the facts, decisions, logs and raw JSON evidence.
- **Outcome panel**, **run-journal console**, **Export run report** (full journal + stage summaries as JSON) and
  **Cancel run**. Leaving and returning to the page re-attaches to the running run.

### 2.6 New API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/pcaps` | Captures in the test folder with labels, sizes and benign-baseline status |
| `GET` | `/api/pcaps/{name}/peek?packets=N` | Summary of the first N packets of one capture |
| `POST` | `/api/runs` | New optional fields: `pcap_file` and `max_packets` (capture_replay only) |

`/api/runs` rejects with 422: `pcap_file` outside `capture_replay`, unknown or unsafe names (path traversal),
unsupported extensions, and a missing `Benign_test.pcap`. `/api/health` now reports `pcap_test` folder status and
`llm.env_file_loaded`.

---

## 3. Results from the real runs

Both runs used the real test captures on the developer's machine, a 3,000-packet budget, target role **High
(Broker-01)** and LLM reasoning on (Groq → Gemini).

### Run A — `TCP_IP-DoS-TCP_test.pcap` (647.5 MB) · `RUN-0A4DA439DABA`

| Item | Result |
| --- | --- |
| Capture preview | 3,000 packets in 23.9 ms, victim 192.168.137.250 (99%), 1 source (192.168.137.48), 15,783 pkt/s, mean frame 60.6 B |
| Preprocessing | decode 72.4 ms, featurise 29.0 ms, inference 7.85 ms, calibration 3.87 ms, 26,507 pkt/s |
| Baseline windows w0–w1 | Benign 500/500, mean P(attack) 0.000 |
| Detection | w2, **DoS-TCP**, calibrated confidence 0.9779, **matches the file-name label** |
| Attack windows w2–w7 | 454–500 of 500 packets DoS-TCP per window (w4: 42 DDoS-TCP, 4 MQTT-DoS-Connect) |
| Route | HIGH path, all 5 specialists (threat intel unavailable, as designed) |
| Response / policy | `upstream_rate_limit(300s)`, chosen by the LLM; policy PASS 8/8 |
| Outcome | Applied to gateway stub, availability 100% → 0% → 50%, containment latency 18.99 s, **UNVALIDATED** (by design) |
| Bug exposed | Specialists reported 1.01× rate and 1,514 B packets (benign window w0) while the detector window showed 4.98× rate and 61 B. **Fixed** (§4.1). |

### Run B — `MQTT-DDoS-Connect_Flood_test.pcap` (354.5 MB) · `RUN-13D8C0C46883`

| Item | Result |
| --- | --- |
| Capture preview | 3,000 packets in 17.8 ms, victim 192.168.137.250 (61%), 4 sources, 34,609 pkt/s, MQTT 641 / TCP 2,359, 288 SYN-only packets |
| Baseline windows w0–w1 | Benign 500/500, mean P(attack) 0.000 |
| Detection | w2, **MQTT-DDoS-Connect**, confidence 0.9316, **matches the file-name label**; w3–w7 500/500 MQTT-DDoS-Connect |
| Specialists | Traffic: 144.09× baseline rate, 0.045× packet size, connection-shaped attack (confirms fix §4.1) |
| Response / policy | `upstream_rate_limit(300s)` (LLM); policy PASS 8/8; LLM response step took 26.89 s |
| Outcome | Containment latency 40.97 s (mostly LLM time), availability 100% → 0% → 50%, **UNVALIDATED** |
| Bugs exposed | Class-count column showed the wrong classes; log specialist called 20% SYN/RST/FIN activity "normal". **Both fixed** (§4.2, §4.3). |

### What the runs establish

- The real benign baseline stays clean (0/500 attack packets in w0–w1 in both runs), so detection fires on the
  selected capture, not on the lead-in.
- Detection, label match, LLM reasoning, the policy gate and the stub actuator all work end to end on real captures.
- They do **not** establish detector accuracy across the dataset (two captures, first 3,000 packets each) or real
  attack suppression (stub actuator). Dataset-level accuracy is in the notebook results (§6).

---

## 4. Bugs found and fixed

| # | Bug | Cause | Fix | Pre-existing? |
| --- | --- | --- | --- | --- |
| 4.1 | Specialists and the LLM described a benign window as the attack | Controller took the first window with statistics (`next(w.stats for w in windows if w.stats)`) | `trigger_window_stats()` in `agents/controller/agent.py` selects the window whose index matches the incident's `window_index`, then falls back to detector evidence | Yes, in the original code; exposed by the benign lead-in |
| 4.2 | Log specialist reported "within normal range" during a connection flood | A ratio against a zero baseline is `None`, and `None` fell through to "normal" | `_new_flag_activity()` in `common.py` reports SYN/RST/FIN present where the baseline has none | Yes |
| 4.3 | Class-count column listed the wrong classes | Journal stores JSON with alphabetically sorted keys; the UI took the first three | UI sorts counts by value | No (introduced and fixed in this session) |
| 4.4 | Incident said "500 packets per second" | `packets_per_sec = rows / window_seconds` | PCAP runs use the capture's measured rate | Yes |
| 4.5 | "74 features" shown while the model uses 69 | Trace reported extracted columns only | Trace adds `model_feature_count`; UI shows "74 extracted → 69 used by model" | No |
| 4.6 | "BR-01 is non-critical" next to High criticality | Wording meant "not life-critical" | "BR-01 (High criticality) is not life-critical…" | Yes |
| 4.7 | LLM switch locked although keys were in `.env` | `.env` saved as UTF-16 by PowerShell/Notepad; python-dotenv read no keys | BOM detection (`env_file_encoding()` in `config.py`) | Yes |
| 4.8 | `403 Cross-origin cookie mutation rejected` | `.env.example`'s `IDS_AUTH_TRUSTED_ORIGINS_JSON` replaced the built-in list and omitted port 5178 | Local dashboard origins (localhost/127.0.0.1 on 5178, 5173, 8443) always trusted; env adds to them | Partly (config template) |
| 4.9 | `captures.py`, `multiclass.py`, `agents/detector/agent.py` pointed at `data/pcap_test` | Hard-coded paths | Single resolution via `pcap_catalog.pcap_dir()` | Yes |
| 4.10 | 53 backend tests failing in CI | Full captures (0.3–1.4 GB each) not in git; CI checks out without LFS | Capture tests skip with an explicit reason; fixture script; strict mode | Yes |

---

## 5. Dashboard and System Health

**Overview (Dashboard)** — no mock seeds. Shows:

- active incidents, critical devices from the registry, detector macro-F1 from the model card, containment rate
  (contained ÷ detected, `—` when there are none) and label matches;
- latest capture replay (predicted attack / benign packets per window, "capture starts" and "detected" markers);
- recent runs with capture name and label check;
- detections over the last 7 days by device criticality;
- measured service health.

The active-incident strip follows the run's real controller state, refreshing every 20 s.

**System Health** — six services with measured values: Edge Gateway (executor mode), Detector (test PCAP count,
benign present), Controller (queue counts), Case Memory (cache size, hit rate, last lookup µs), LLM Reasoning (chain,
calls, failures; "Disabled" when no keys), Database (runs stored, schema version). The fake 99.98% uptime and the
"MQTT Broker" card were removed. Refreshes every 15 s.

**Top bar / sidebar** — the "INC-104" chip now shows the newest real active run (hidden when there is none), and
"Online" comes from `/api/health` + `/api/ready`. The sidebar badge reads "Live runs · some demo pages".

**Still on demo fallback:** Incidents, Devices, Device detail, Case Memory, Audit Log and Reports may show
demonstration data when the backend has none. The incident mapper itself now reads real run evidence (incident
object, capture file, label match, planner route) and fixes the old scenario → device mapping.

---

## 6. Evaluation page

**Detection tab — measured.** All numbers are generated from run `run_c53a51becb` by
`scripts/export_evaluation_results.py` into `frontend/src/data/evaluationResults.ts`. Sources:
`final_model_comparison.csv`, `reports/*.csv`, `reports/test_results_full.json`, `models/model_card.json`; the VAL
calibration table is parsed from the notebook's §15 output. A toggle switches between the **selected
(uncalibrated) decision tree, 0.8835** (headline, by decision) and the **deployed calibrated bundle, 0.8584**.

Sections:

1. core test metrics and the four label levels;
2. nine-model comparison (composite score, latency, RAM);
3. per-class results, 13×13 confusion matrix, top confusions, DoS↔DDoS swap by protocol;
4. robustness: generalisation gap, leave-capture-out, DoS/DDoS feature ablation, shortcut ablation, calibration,
   feature importance.

Key numbers (test, selected model):

| Metric | Value |
| --- | --- |
| Macro-F1 variant / subtype / family / binary | 0.8835 / 0.9947 / 0.9694 / 0.9870 |
| Accuracy / balanced accuracy / ROC-AUC | 0.9084 / 0.8994 / 0.9876 |
| Benign false-alarm rate / DoS↔DDoS swap rate | 0.0017 / 0.0919 |
| Weakest classes (recall) | MQTT-DDoS-Publish 0.1157, DoS-ICMP 0.7511 |
| VAL macro-F1 | 0.9806 |
| Calibrated (deployed) macro-F1 | 0.8584 |

The calibrated top-confusion list derived by the export script matches `reports/top_confusions.csv` row for row.

**Safe Reuse, Response and System tabs — illustrative.** Kept by decision but labelled "· illustrative" with a
banner stating they are not measured results. Attack suppression and safe-reuse precision have never been
measured; the only measured pipeline data in the repo is the 45-run smoke test and the 140-check pipeline
evaluation, both on synthetic fixture inputs.

**After retraining:** point `RUN_DIR` in the script at the new run, then run
`python scripts/export_evaluation_results.py`.

---

## 7. Tests and CI

| Check | Result |
| --- | --- |
| Backend unit tests, Python 3.12 | 220 run, 0 failures, 21 skipped |
| Backend unit tests, Python 3.13 | 220 run, 0 failures, 21 skipped |
| Skips | 16 need real captures, 4 need PostgreSQL (separate CI job), 1 pre-existing capture check |
| System smoke test | 45/45 paired runs pass |
| Ruff blocking rules (E9, F63, F7, F82) | Pass |
| Frontend `tsc --noEmit` and `vite build` | Pass |

**New test file** `backend/tests/test_pcap_simulation.py` (18 tests, no captures needed): label parsing for all 13
classes and out-of-scope names, unsafe-name rejection, folder listing and preview on generated PCAPs, folder
resolution order, `/api/runs` validation, `/api/pcaps` endpoints, trigger-window selection, zero-baseline flags,
trusted origins, `.env` encoding detection.

**Capture gating** (`backend/tests/_captures.py`): tests that replay real captures are skipped with an explicit
reason when the captures are absent and run when they are present. `IDS_REQUIRE_CAPTURES=1` turns skips into
failures.

**Fixtures (optional):** `python scripts/make_test_fixtures.py` copies the first 4,500 packets of each capture
(byte-for-byte; a scenario replay reads 4,000 benign + 3,000 attack packets) into `backend/tests/fixtures/pcap/`.
Committing them (≈10–25 MB) makes CI run the scenario tests on real traffic. Verified identical packets on sample
files; **not yet run with the real captures**.

---

## 8. Assumptions and design decisions

| Decision | Rationale / implication |
| --- | --- |
| Benign lead-in of 2 windows, then 6 attack windows | Shows the moment detection fires. Requires `Benign_test.pcap`. |
| Attack windows are unmixed real packets (`attack_ratio = 1.0`) | No synthetic benign contamination in user-selected runs. |
| Windows are **packet-count** windows labelled 1 s apart | The time axis is nominal; real timing is in the preview and the incident's packet rate. |
| Only the first N packets of a capture are read | Fast on 1+ GB files; results describe the capture's opening traffic, not the whole file. |
| Victim = most frequent destination IP; attacker = top source to the victim | Real addresses from the capture replace the registry's 10.0.0.x addresses. |
| Target role chosen by the user | The capture's IP is real; device criticality (which drives routing) comes from the registry role. |
| Source cardinality left **unknown** (`connection_fanout = 0`) | Deliberately unchanged: the policy keeps disallowing single-source blocking. See open item 9.1. |
| First window with mean P(attack) ≥ 0.5 becomes the incident | Unchanged detection rule. |
| Outcomes stay `UNVALIDATED` with the stub actuator | No independent suppression measurement, so no reusable precedent is written. |
| Evaluation headline = uncalibrated 0.8835 | Team decision; calibrated 0.8584 is shown alongside. |
| Local origins always trusted | Dev convenience; `IDS_AUTH_DEV_LOCALHOST` already grants localhost admin. Shared deployments should still configure keys and HTTPS. |
| Capture-dependent tests skip in CI | Honest about what CI can check without data; strict mode and fixtures restore full coverage. |

---

## 9. Open items and recommended next steps

1. **Source cardinality.** Raw captures contain addresses (Run B: 4 attacking IPs), but specialists still say "no
   source addresses in the feature schema" and the LLM rejects source blocking for that reason. Wiring the real
   source count into `connection_fanout` would let the policy consider blocking specific attackers. This changes
   policy behaviour, so it needs a team decision.
2. **Inflated `Rate` statistic.** The window `Rate` is the mean of per-packet instantaneous rates, so packets in the
   same microsecond dominate (Run B: mean 1,153,086 pkt/s, max 19,000,005, reported as 144× baseline, while the
   capture's real rate is 34,609 pkt/s). Proposed: use the median or packets ÷ window duration. Changes what
   specialists measure, so it was left for review.
3. **Logo and background images.** Every PNG in `frontend/public/` is a Git LFS pointer in copies made without LFS.
   Run `git lfs install` then `git lfs pull`. An optional code fallback (built-in wordmark when the image is
   missing) was offered but not built.
4. **CI fixtures.** Run `scripts/make_test_fixtures.py` on the real captures and commit the result so CI exercises
   the scenario tests.
5. **Remaining demo pages.** Incidents, Devices, Case Memory, Audit Log and Reports still fall back to mock data.
6. **Illustrative Evaluation tabs.** Replace with measured data once suppression and reuse experiments exist (the
   lab gateway in `backend/gateway/` provides the independent counters).
7. **Stale specialist wording.** Several messages ("captures carry no addresses", "feature schema has no source
   addresses") date from the CSV era. Update them together with item 1.
8. **LLM latency.** The response step took 26.89 s in Run B and dominates containment latency (40.97 s). Consider
   tighter `LLM_TIMEOUT_S` / `LLM_TOTAL_BUDGET_S` for demos, or run with LLM off when timing matters.
9. **Benign capture selected as the target.** A benign file is replayed after the benign lead-in; with real data no
   window should fire, and the run ends "No window crossed the detection threshold". Not yet tried on the real
   `Benign_test.pcap`.

---

## 10. Files changed

### Backend

| File | Change |
| --- | --- |
| `backend/app/pcap_catalog.py` | **New.** Folder resolution, notebook label rules, listing, safe lookup, preview |
| `backend/app/detector.py` | Folder resolution, per-stage timing trace, model feature count, per-window class counts |
| `backend/app/incidents.py` | Replay of a chosen capture with benign lead-in; real addresses and packet rate in the incident |
| `backend/app/sources.py` | Capture-run preparation: ingest evidence, ground-truth comparison |
| `backend/app/schemas.py` | `RunRequest.pcap_file`, `max_packets` |
| `backend/app/main.py` | `/api/pcaps` endpoints, run validation, no-detection timeline streaming, health fields |
| `backend/app/config.py` | `.env` encoding detection, shared capture folder |
| `backend/app/auth.py` | Local dashboard origins always trusted |
| `backend/.env.example` | Trusted-origins comment and empty default |

### Agents

| File | Change |
| --- | --- |
| `agents/controller/agent.py` | Ingest evidence artifact; `trigger_window_stats()` |
| `agents/investigator/specialists/common.py` | Zero-baseline TCP flag detection |
| `agents/investigator/specialists/log_analysis.py` | Passes window stats to the summary |
| `agents/investigator/specialists/device_context.py` | "not life-critical" wording |
| `agents/detector/captures.py`, `agents/detector/agent.py`, `agents/detector/multiclass.py` | Shared capture folder |

### Frontend

| File | Change |
| --- | --- |
| `frontend/src/screens/AttackSimulation.tsx` | Rebuilt Simulation page |
| `frontend/src/screens/Dashboard.tsx` | Live data, no mock seeds |
| `frontend/src/screens/SystemHealth.tsx` | Measured services |
| `frontend/src/screens/Evaluation.tsx` | Measured Detection tab; illustrative banners |
| `frontend/src/data/evaluationResults.ts` | **New**, generated |
| `frontend/src/api/apiService.ts` | PCAP, status, cancel and detector APIs; real incident mapping; honest health |
| `frontend/src/components/TopBar.tsx`, `Sidebar.tsx` | Real active run and status; honest data badge |

### Tests, scripts, docs

| File | Change |
| --- | --- |
| `backend/tests/test_pcap_simulation.py` | **New**, 18 tests |
| `backend/tests/_captures.py` | **New**, capture gating |
| `backend/tests/test_capture_paths.py`, `test_multiclass_detector.py`, `test_pipeline_evaluation.py` | Gated on captures |
| `backend/tests/fixtures/pcap/README.md` | **New** (optional) |
| `scripts/export_evaluation_results.py` | **New** |
| `scripts/make_test_fixtures.py` | **New** |
| `data/test/README.md` | **New** |
| `.gitignore` | Ignore `data/test/*` except README |
| `README.md` | **New**, root project guide |
| `docs/PCAP_SIMULATION_HANDOFF.md` | This document |

---

## 11. How to verify

```powershell
# backend
cd backend
$env:IDS_AUTH_DEV_LOCALHOST = 'true'
$env:IDS_SESSION_SECRET = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8099

# frontend (second terminal)
cd frontend
npm run dev
```

1. <http://127.0.0.1:8099/api/health>: `pcap_test.file_count` is 15, `benign_available` is true; with keys,
   `llm.configured` is true.
2. Attack Simulation → `TCP_IP-DoS-TCP_test.pcap`, role High, 3k → run. Expect w0–w1 Benign 0.000, detection at
   w2 as DoS-TCP with label ✓, and a traffic specialist reporting about **4.98×** rate and **0.04×** packet size.
3. Run `MQTT-DDoS-Connect_Flood_test.pcap`. Expect the log specialist to report SYN/RST/FIN of about 20% "where the
   benign baseline has none", and class counts led by MQTT-DDoS-Connect.
4. Evaluation → Detection shows 0.8835; the toggle shows 0.8584.
5. Tests: `cd backend; $env:LLM_PROVIDER_CHAIN=''; .\.venv\Scripts\python.exe -m unittest discover -s tests` ends `OK`.
