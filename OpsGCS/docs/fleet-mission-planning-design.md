# HCDI GCS: Fleet mission planning (heterogeneous multi-UAV), design

**Status:** design draft, 2026-12-05. The user's decisions are recorded in §13. The feature is wanted. It starts after the locked procedure (SITL test of PLAN read/write → merge → release tag), on its own branch chain (`opsgcs/fleet-*`). Since then, `fleet.json` roles, the FLEET tab and a first endurance model (FLY live, PLAN from the role) have been built; see `../HANDOFF.md`.
**Related:** `architecture.md`; MCP server fork https://github.com/Simobill/missionplanner-mcp-server (MIT, upstream ahmetkca).

## 1. Goal
The operator states an intent over an area, for example:

> "2 FW ISR + 1 VTOL relay + 1 MR close-look; survey this polygon at 5 cm GSD, keep link to GCS, MR inspects marked POIs."

HCDI GCS then produces one validated, deconflicted ArduPilot mission per vehicle, with a shared timeline from a common start time (T0). The operator reviews it, writes it vehicle by vehicle, and launches either by a synchronised start or by advisory offsets. The same engine serves two front ends: the PLAN → FLEET web screen, and an MCP tool surface for Claude or a local LLM.

## 2. Principles
1. **The LLM proposes, solvers compute, the operator approves.**
   - The LLM turns intent into structured tasks and explains trade-offs.
   - Allocation, geometry, deconfliction and validation are deterministic C# in `OpsGCS/Core`: pure and unit-tested.
2. **It works with no LLM at all.** FLEET is a normal GCS feature; MCP is just another client of the same engine.
3. **The LLM never invents coordinates.** Areas, points and corridors are referenced by zone, POI or drawing IDs that the operator created on the map. Free-form polygons are accepted only through the propose tool and are shown flagged for review.
4. **No vehicle write or command without the operator.** MCP can stage a plan but never upload it or start vehicles. Each vehicle's mission goes through the existing `planWrite` path, PlanCodec validation and 1.5 s hold-to-confirm, which names the target vehicle.
5. **Offline-capable.** Nothing in the planning pipeline needs internet. Weather-based wind is an input when available, otherwise there is a configured default with a caution.
6. **Upstream untouched.** Everything lives in the plugin layer, like the rest of OpsGCS. The web↔host message contract stays independent of Mission Planner, so the MissionPlannerRust engine trial stays possible.

## 3. Architecture
```
 Operator (web PLAN → FLEET)          Claude / local LLM (MCP client)
            │ web↔host messages                    │ stdio / HTTP (MCP)
            ▼                                      ▼
   OpsGcsPlugin.Fleet.cs  ◄── localhost bridge ── missionplanner-mcp-server (TS)
            │                  (HttpListener 127.0.0.1:9999, token)
            ▼
   OpsGCS/Core/Fleet/*  (pure, tested)
     FleetRegistry · ProfilePrefill · TaskLibrary · Allocator · Generators
     Deconflictor · FleetValidator · EnduranceModel · SyncStart · FleetPlanCodec
            │ reuses
            ▼
   MissionProfile (SRTM) · LineOfSight · Zones/airThreats · Weather
   PlanCodec · MissionRepo · MainV2.Comports (multilink)
```
**LLM placement (decision 6):**
- **Now:** model runtime, MCP client and MCP server all on the GCS laptop.
- **Later:** the model runtime (Ollama / vLLM) moves to a separate server on the GCS LAN. The MCP client and server stay on the laptop next to the bridge, so the bridge stays localhost-only. Only model traffic (prompts and completions) crosses the LAN.

## 4. Fleet registry
**File:** `fleet.json` (built: `Documents\Mission Planner\OpsGCS\fleet.json`). Profiles are bound to vehicles by `SYSID_THISMAV`; an unbound vehicle can be assigned a profile in the UI.

```json
{
  "profiles": [{
    "id": "fw-isr-a",
    "name": "FW ISR (20 kg)",
    "class": "FW | VTOL | MR | ROVER | BOAT",
    "firmware": "ArduPlane | ArduCopter | Rover",
    "cruiseMs": 22, "minMs": 15, "maxMs": 30, "climbMs": 3, "sinkMs": 2,
    "minTurnRadiusM": 80,
    "ceilingM": 3000,
    "maxWindMs": 12,
    "batteryMah": 22000, "cruiseCurrentA": 14,
    "enduranceMin": 120, "reservePct": 25,
    "linkRangeKm": 30, "canRelay": false,
    "launch": "runway | catapult | vtol | hand",
    "recovery": "runway | belly | vtol | net",
    "maxMissionItems": 700,
    "sensors": [{ "id": "eo1", "type": "EO|IR|EOIR|LIDAR|SIGINT",
                  "hfovDeg": 62, "vfovDeg": 48, "px": 6000, "py": 4000,
                  "gimbal": "fixed-nadir | gimbal", "maxTiltDeg": 90 }],
    "capabilities": ["survey", "route-recon", "orbit", "relay", "inspect", "patrol"],
    "source": { "cruiseMs": "param", "minTurnRadiusM": "param", "enduranceMin": "manual" },
    "paramSnapshot": { "hash": "…", "at": "…" }
  }],
  "bindings": [{ "sysid": 11, "profile": "fw-isr-a", "callsign": "HAWK-1" }]
}
```

### 4.1 Pre-fill from parameters, then manual (decision 2)
When a bound vehicle is connected and its params have loaded, `ProfilePrefill` fills the fields below and marks them `source: param`. The operator then reviews and edits; any edited field becomes `source: manual` and is never overwritten.

Both old and new parameter names are read, because names changed across firmware versions; the name actually used is logged.

| Field | ArduPlane | ArduCopter | Rover |
|---|---|---|---|
| cruise / min / max speed | `AIRSPEED_CRUISE` (`TRIM_ARSPD_CM`), `AIRSPEED_MIN`/`MAX` (`ARSPD_FBW_MIN`/`MAX`) | `WPNAV_SPEED` (cm/s) | `CRUISE_SPEED`, `WP_SPEED` |
| climb / sink | `TECS_CLMB_MAX`, `TECS_SINK_MAX` | `WPNAV_SPEED_UP`/`_DN` | — |
| turn radius | from `ROLL_LIMIT_DEG` + cruise | n/a (0) | `TURN_RADIUS` |
| VTOL flag | `Q_ENABLE` = 1 → class VTOL | — | — |
| battery | `BATT_CAPACITY` | `BATT_CAPACITY` | `BATT_CAPACITY` |
| failsafe timeouts (for the LOS check) | `FS_LONG_TIMEOUT`, `FS_LONG_ACTN` | `FS_GCS_TIMEOUT`, `FS_GCS_ENABLE` | `FS_TIMEOUT`, `FS_GCS_ENABLE` |

Not available from params, so always manual: `cruiseCurrentA` (or `enduranceMin` directly), ceiling, wind limit, sensors, link range, launch/recovery, capabilities.

**Drift check:** at plan time the current param hash is compared with `paramSnapshot`. A changed param that feeds a `param`-sourced field → caution: "profile pre-filled from older params; refresh?".

**Endurance:**
- Ground estimate = `batteryMah × (1 − reservePct) / (cruiseCurrentA × 1000/60)`, or `enduranceMin` if set manually (manual wins).
- In flight it is refined from battery remaining and consumed mAh.

## 5. Task library
Each task type declares its parameters, required capabilities, a generator and a time/energy estimate.

| Type | Key params | Requires | Generator output |
|---|---|---|---|
| `survey` | area (zone/drawing id), GSD or alt, overlap/sidelap, heading (auto = longest edge) | sensor + `survey` | Lawnmower lanes. Splittable across vehicles. |
| `route-recon` | polyline id, offset, alt | `route-recon` | Waypoints along the route, with turn handling |
| `orbit` | point/POI id, radius, alt, duration or "until relieved" | `orbit` | LOITER_TURNS / LOITER_TIME (FW radius ≥ min turn) |
| `relay` | endpoints (GCS + task areas), alt | `relay`, `canRelay` | Station point chosen by LOS optimisation + loiter |
| `inspect` | POI list, standoff, alt, dwell | `inspect` (MR/VTOL) | Point sequence, LOITER_TIME, optional DO_SET_ROI |
| `patrol` | corridor/area, laps or duration | `patrol` | Racetrack or perimeter loop |
| `on-call` | staging point, task to react to | any | Loiter at staging. Shown as standby in the timeline. |

**Common fields on every task:** `priority` (1–3), `earliestStart`/`latestEnd` (relative to T0), `minAltAgl`/`maxAltAgl`, `avoidThreats` (bool, default true).

**Survey GSD → altitude:** `alt = GSD · px · f / sensor_w`, or from the FOV: `alt = GSD · px / (2·tan(hfov/2))`. Lane spacing = footprint width × (1 − sidelap). The trigger distance is set with DO_SET_CAM_TRIGG_DIST.

## 6. Planning pipeline
1. **Intent → tasks.** From the operator (FLEET form) or the LLM (`propose_plan`). Output is a structured task list (§5) that references map objects by id.
2. **Feasibility filter.** For each task × vehicle pair: capability match, ceiling, wind limit, sensor able to reach the GSD at an altitude within the allowed band, range/endurance gross check. Infeasible pairs come back with reasons.
3. **Split.** Survey areas assigned to several vehicles are split into strips along the lane direction. Each strip's area is proportional to that vehicle's coverage rate (`lane width × cruise`), so the vehicles finish at about the same time.
4. **Allocation (decision 3).**
   - Cost = transit time from launch + task time + return, plus penalties for threat exposure and LOS gaps. Priority-1 tasks must be covered.
   - The objective is pluggable (`IPlanObjective`). v1 ships two, and every proposal returns **both variants side by side**:
     - **Min-time:** minimise makespan.
     - **Min-risk:** minimise the time spent inside threat WEZs plus LOS-gap time, weighted by threat type, with makespan as the tie-break.
   - The operator picks one, or edits a variant. A third variant slot is reserved.
   - Later objectives: min-energy (max reserve), max coverage within a time limit, link robustness (relay redundancy).
   - Solver v1: exact branch-and-bound for ≤ 8 vehicles × ≤ 20 tasks; greedy + 2-opt / swap improvement above that.
   - Pure C#, no native dependency. Google OR-Tools stays an option later if fleets grow, but it needs checking against .NET Framework x64 packaging.
5. **Path generation.** Per vehicle: launch item (TAKEOFF / VTOL_TAKEOFF) → transit → task items in order → return (RTL, or LAND / VTOL_LAND per recovery type). Transit legs are routed around no-fly/keep-out zones and threat WEZs by a visibility-graph shortest path over zone polygons, buffered by `ZoneBufferM`.
6. **Deconfliction (decision 1).**
   - **Minima:** `SepHorzM` 150 m and `SepVertM` 30 m by default. **Only an engineer can change them** (PIN role), and a change is logged in the plan package.
   - **Altitude bands:** each vehicle gets a transit band separated by `SepVertM`, with a consistent band per class.
   - **Launch and climb-out:** because every vehicle starts at T0 (decision 4), vehicles that share a launch site get separate climb-out sectors (bearing split) and staggered first-waypoint altitudes. Departure conflicts are checked first.
   - **4D check:** sample every trajectory at 1 s (speed profile from the profile; wind-corrected groundspeed). Separation must hold across the whole start-skew tolerance (`StartSkewS`, default 10 s): every pair is checked at its offsets −skew…+skew.
   - **Fixes, in order:** change the band; insert a hold (LOITER_TIME at a safe point after climb-out — not a delayed launch, since T0 is common); reroute the transit. Unresolved conflicts block.
7. **Validation**, reusing existing checks wherever possible:
   - Endurance with reserve and wind.
   - Terrain clearance through `MissionProfile` (`PlanMinClearanceM`).
   - Zones: no-fly, keep-in/out, fence. Threat exposure through `airThreats()` and terrain LOS.
   - Link: LOS to the GCS antenna, or to the relay, along every leg. This uses the shared LOS engine and the failsafe timeouts from params (§4.1); a gap longer than the vehicle's failsafe timeout → block.
   - Turn radius versus orbit radius and lane turns.
   - Mission item count ≤ `maxMissionItems`; firmware-valid commands per class.
   - Sync-start readiness rules (§6.10), for example a hand-launched FW needs an AUTO takeoff configured.
   - Severity follows PLAN's model: blocking / engineer-overridable / caution, grouped by flight phase.
8. **Review.** Map with per-vehicle colours, a timeline (Gantt per vehicle from T0: climb-out, transit, task, hold, return, reserve), and a validation panel with "fix" actions. The min-time and min-risk variants are shown side by side, with a metrics delta (makespan, threat exposure, minimum reserve).
9. **Write.** Per vehicle, through the existing `planWrite` → PlanCodec → `mav_mission.upload`, with hold-to-confirm naming the vehicle. After upload, the mission is read back and compared with the plan (count + item hash) and stamped with the plan id/version. The package is saved to `MissionRepo`.
10. **Launch: synchronised start and advisory, both (decision 4).** Two start modes, chosen per plan. Both use the same T0 for every vehicle.
    - **Advisory:** a T0 countdown is shown; the operator or crew starts each vehicle by the usual means. The actual takeoff time per vehicle is recorded, and skew greater than `StartSkewS` → alert, plus an offer to re-run the deconfliction check with the actual times.
    - **Synchronised:**
      1. **Readiness board** per vehicle: link fresh, prearm OK, GPS/EKF OK, battery ≥ plan requirement, mission on vehicle = plan id/version (readback hash), mode, armed state.
      2. **Arm:** per vehicle, with the existing hold-to-confirm. Arming stays one vehicle at a time.
      3. **SYNC START:** one 1.5 s hold-to-confirm whose panel **lists every vehicle by callsign and sysid**. The host then sends `MAV_CMD_MISSION_START` (falling back to mode AUTO) to each vehicle back to back on its own link, and waits for each acknowledgement (COMMAND_ACK / mode change in the heartbeat) within 3 s.
      4. **Crew-launched aircraft** (hand or catapult): placed in AUTO armed with an auto-takeoff trigger on acceleration (ArduPlane `TKOFF_THR_MINACC`). The GCS shows a "LAUNCH NOW" cue to the crew at T0, and skew is measured from takeoff detection.
      5. **Partial failure:** vehicles that started keep flying (separation holds within the skew tolerance). A vehicle that failed to start is held on the ground and flagged. The operator retries it — the start is re-validated against actual elapsed time and, if separation fails, the system proposes an added hold — or scratches it, which offers reallocation of its tasks (P6).
      6. **Abort:** a FLEET-level "HOLD ALL" (LOITER on each airborne vehicle, one confirm listing all) is available from T0 on.
    - **Policy note:** SYNC START and HOLD ALL act on several vehicles with one confirm. This is a deliberate exception to the one-vehicle confirm rule. Only plans in status `written` with a green readiness board can use it.

## 7. Fleet plan package (`FleetPlanCodec`)
```json
{
  "id": "fp-20261205-01", "version": 3, "created": "…", "author": "operator|llm:<model>",
  "intent": "free text as given",
  "inputs": { "zones": ["z12"], "pois": ["p3","p4"], "vehicles": [11,12,13,14] },
  "settings": { "sepHorzM":150, "sepVertM":30, "sepChangedBy":null,
                "objectives":["min-time","min-risk"], "selected":"min-risk",
                "startMode":"sync|advisory", "startSkewS":10,
                "windSrc":"open-meteo|ekf|default" },
  "tasks": [ { "id":"t1", "type":"survey", "area":"z12", "gsdCm":5, "overlap":70, "sidelap":65, "priority":1 } ],
  "variants": { "min-time": { "assignments":[…], "missions":{…}, "timeline":[…], "metrics":{…} },
                "min-risk": { … } },
  "validation": { "blocking":[…], "overridable":[…], "cautions":[…] },
  "execution": { "t0":"…", "starts": [ { "vehicle":11, "cmdAt":"…", "ackAt":"…", "takeoffAt":"…", "skewS":1.2 } ] },
  "llmLog": { "model":"…", "quant":"Q4_K_M", "host":"laptop|server", "entries":[ { "t":"…", "kind":"prompt|tool_call|tool_result|reply", "body":"…" } ] },
  "status": "draft|validated|staged|written|started|completed"
}
```
- **Provenance:** `author` records whether an LLM proposed the plan and which model, so it is clear in the log and the AAR.
- **LLM log (decision 5).** Every prompt, tool call, tool result and reply that touched this plan is kept with the package in `MissionRepo`, with model id, quantisation, host and timestamps. It is exported with the plan for the AAR.
  - Capped at 2 MB per plan; when full, tool results are truncated first.
  - The log contains plan and area data, so it gets the same handling and classification as the plan itself.
  - It is captured on the bridge side (every bridge call is tagged with the MCP session), so it does not depend on the LLM client.
  - Prompts and replies are captured only when the client sends them through `log_note` (§10). The tool calls are always captured.

## 8. UI (PLAN → FLEET tab)
- **Left:** fleet list (bound vehicles + profiles, `param`/`manual` field markers, drift caution, ready state), task list (add / edit / priority).
- **Map:** per-vehicle routes in vehicle colours, survey strips, relay station with LOS lines, climb-out sectors, conflicts marked.
- **Bottom:** timeline from T0. Hover a segment to highlight its leg on the map.
- **Right:** validation panel with fixes; variant compare (min-time | min-risk).
- **Actions:** Propose · Validate · Save · Write vehicle N (hold-to-confirm) · Write all (sequential, one confirm per vehicle) · Readiness · Arm N · SYNC START · HOLD ALL.
- Engineer-only: separation minima, `StartSkewS`.
- An LLM-proposed plan shows an "AI-proposed" badge until the operator edits or accepts it, and the LLM log is viewable from the plan.
- `demo.js` gets a 4-vehicle demo fleet, synthetic replies and a simulated sync start, including one failed acknowledgement, for headless review.

## 9. Web↔host messages (new)
- `fleetGet` → `fleetData {profiles, bindings, vehicles}`
- `fleetProfileSave {profile}` / `fleetBind {sysid, profile, callsign}` / `fleetPrefill {sysid}` → `fleetProfile {profile, diff}`
- `fleetPropose {tasks, vehicles, settings}` → `fleetPlan {plan}` (both variants + validation)
- `fleetModify {planId, variant, changes}` → `fleetPlan`
- `fleetValidate {planId, variant}` → `fleetValidation`
- `fleetWrite {planId, variant, sysid}` → reuses `planProgress` / `planResult`, keyed per vehicle, plus `fleetReadback {sysid, match}`
- `fleetReadiness {planId}` → `fleetReady {vehicles[{sysid, checks[], ok}]}` (also pushed at 1 Hz in state while FLEET is open)
- `fleetSyncStart {planId, sysids[]}` → `fleetStartResult {starts[], failed[]}`
- `fleetHoldAll {planId}` → `fleetHoldResult`
- `fleetPlans` (list from MissionRepo), `fleetPlanLoad {id}`

## 10. MCP integration
**Bridge.** It is implemented in the plugin (`OpsGcsPlugin.Bridge.cs`, HttpListener on `127.0.0.1:9999`), not as an upstream edit, so the `feat/mcp-bridge` MP fork is not needed. It keeps the existing `/status` and `/params` contract, so the current server keeps working.
- Security: localhost only, plus a random bearer token stored in `opsgcs.json` and passed to the MCP server through an env var. It stays localhost-only when the model moves to a server (§3).
- `bridge_api_version` goes to 2.0 when the fleet endpoints are added.

**New endpoints:**
- `GET /fleet`
- `GET /tasks/types`
- `GET /map/objects` (zones, POIs, drawings with ids)
- `POST /plans/propose`
- `POST /plans/{id}/modify`
- `POST /plans/{id}/validate`
- `GET /plans/{id}`
- `POST /plans/{id}/stage` (sets the status to `staged` and opens the plan in FLEET for operator review; no upload)
- `POST /plans/{id}/log` (adds prompt/reply text to `llmLog`)
- There are no endpoints for write, arm, start or hold.

**MCP tools** (TypeScript server, additions to `src/tools/`):

| Tool | Purpose |
|---|---|
| `get_fleet()` | Vehicles, profiles, ready state, endurance |
| `list_task_types()` | Task schemas and required capabilities |
| `list_map_objects(kind?)` | Zones, POIs, drawings with ids, for referencing |
| `propose_plan(tasks, vehicles?, settings?)` | Runs the full pipeline; returns both variants: summary, assignments, metrics, issues |
| `modify_plan(plan_id, variant, changes)` | e.g. remove a vehicle, change GSD, raise priority |
| `validate_plan(plan_id, variant)` | The validation report |
| `explain_plan(plan_id, variant?)` | Compact per-vehicle narrative data, plus the variant delta, for the LLM to explain |
| `stage_plan(plan_id, variant)` | Hands the plan to the operator in FLEET. **No vehicle write, arm or start tool exists.** |
| `log_note(plan_id, kind, text)` | Optional: the client records the prompt and reply text into `llmLog` |

**Output discipline:** tools return summaries and metrics, not full item lists, to keep the context small for local models; `get_plan_detail` returns items on request.

**Offline LLM:** build the server locally (`npm ci && npm run build`, vendored `node_modules`) and run `node dist/index.js`; no `npx`. Clients: LM Studio, mcphost/ollmcp, Open WebUI + mcpo.
- **Laptop phase:** sizing depends on the laptop GPU (typically 8–16 GB VRAM) → 7–14B tool-calling models, quantised. Expect reliable single-step use (propose, modify, explain); multi-turn refinement is weaker. The coarse tools above are designed for this.
- **Server phase:** ~30B+ class models on a 24–48 GB GPU server for multi-step planning dialogue. The tool contract does not change.
- The evaluation set (P5) is run on both.

## 11. Phases (one branch each, after the release tag)
| Phase | Branch | Content | Done when |
|---|---|---|---|
| P0 | (existing roadmap) | Shared LOS engine; PLAN Survey area template; single-vehicle endurance estimate (first version built 15 Dec) | Unit tests; Survey + endurance visible in PLAN |
| P1 | `opsgcs/fleet-registry` | `fleet.json`, profiles UI, param pre-fill + manual override + drift check, sysid binding, EnduranceModel (wind) | Profiles pre-filled from SITL Plane/QuadPlane/Copter params; endurance shown per vehicle |
| P2 | `opsgcs/fleet-tasks` | Task library + generators (survey split, orbit, relay placement, inspect, route, patrol) | Generator unit tests; demo-mode rendering |
| P3 | `opsgcs/fleet-plan` | Allocator with min-time + min-risk variants, zone-avoiding transit, climb-out sectors, skew-tolerant deconfliction, FleetValidator, FLEET UI + timeline, per-vehicle write + readback | 4-vehicle SITL plan written; both variants valid |
| P3b | `opsgcs/fleet-start` | Readiness board, advisory mode, SYNC START, HOLD ALL, start logging; policy exception recorded | 4-vehicle SITL sync start, skew < 2 s, no separation violation; failed-ack scenario handled |
| P4 | `opsgcs/mcp-bridge` + MCP server repo | In-plugin bridge (v2), token, fleet endpoints, MCP tools, bridge-side `llmLog` capture | Claude Code proposes → operator stages → writes, in SITL; log exported with the plan |
| P5 | — | Local LLM evaluation: 20 reference intents, scored on valid tool calls, task correctness, plan accepted without edits; laptop models and server models | Model recommendation per host; server hardware spec |
| P6 | later | In-flight advisory replanning (vehicle lost, low battery or failed start → reallocate); more objectives; CoT/TAK export of the plan | — |

## 12. Test plan
- **Unit (Core):** GSD↔altitude; strip split proportionality; allocator optimality on small cases (brute-force comparison), for both objectives; visibility-graph routing around zones; 4D separation detection, including across the skew window; climb-out sector assignment; endurance with headwind/tailwind; param pre-fill (old and new parameter names) and drift detection; codec round-trip, including `llmLog` truncation.
- **SITL:** multi-instance `sim_vehicle.py -I0..3` (ArduPlane, QuadPlane, ArduCopter ×2) on separate UDP ports with unique `SYSID_THISMAV`, joined through the LINKS panel. Scenarios: (a) split survey + relay; (b) survey with a threat WEZ in the transit path (the min-risk variant must differ); (c) one vehicle removed mid-planning; (d) strong wind, which pushes the endurance check to block; (e) sync start of 4 from one launch site; (f) sync start with one vehicle refusing (prearm fail injected); (g) HOLD ALL after T0.
- **Demo mode:** a full FLEET flow in a browser, for design review.

## 13. Decisions (user, 2026-12-05)
1. **Separation minima:** 150 m horizontal / 30 m vertical by default. Only an engineer can change them, and the change is logged.
2. **Profiles:** pre-filled from params when connected, then reviewed and edited by hand. A manual edit wins and is never overwritten. (§4.1)
3. **Objectives:** min-time and min-risk both computed and shown as variants. More objectives come later through a pluggable interface. (§6.4)
4. **Launch:** both synchronised start and advisory mode. Every vehicle uses the same T0. (§6.10)
5. **LLM log:** kept with the plan package for the AAR. (§7)
6. **LLM host:** the GCS laptop now, a separate server on the GCS LAN later. The bridge stays on localhost. (§3, §10)

## 14. Risks
- **Endurance model accuracy** drives every allocation. Mitigation: conservative reserve, in-flight refinement, flown-vs-planned comparison logged per sortie.
- **A local LLM on the laptop is too weak for multi-step dialogue.** Mitigation: coarse tools, two variants returned per call, the operator edits in FLEET. The server phase fixes it.
- **A local LLM produces malformed or wrong tasks.** Mitigation: strict schemas, ids instead of coordinates, server-side validation, operator review is mandatory.
- **Sync start with mixed launch types** (hand or catapult vs VTOL or copter). Crew timing adds skew. Mitigation: skew-tolerant deconfliction, a launch cue, measured skew, re-check on overrun.
- **A multi-vehicle confirm weakens the one-vehicle rule.** Mitigation: limited to SYNC START and HOLD ALL, explicit callsign list, readiness gate, logged.
- **Mission Planner single-active-vehicle assumptions** (`MainV2.comPort`) during sequential writes and the start burst. Mitigation: send on each vehicle's own link and sysid, as `planWrite` already re-validates the key; test in P3/P3b.
- **Parameter names differ across firmware versions.** Mitigation: an alias table with both names; a missing param leaves the field manual, with a caution.
- **Licence mix:** the plugin is GPL-3; the MCP server is MIT, runs as a separate process and talks HTTP. Fine; keep the MIT notice when redistributing.
