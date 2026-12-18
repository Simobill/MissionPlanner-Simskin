# HCDI GCS: hand-off

Start here when you pick the product up on another machine, in another tool, or with another person. This file says
where the product stands, how to build and run it, where everything lives and what comes next. The detailed feature
reference is `OpsGCS/README.md`; the design records are in `OpsGCS/docs/`.

## Where it stands (15 Dec 2026)

| | |
|---|---|
| Product | HCDI GCS (codename OpsGCS): an operational ground control station built on ArduPilot Mission Planner |
| Creator | Vasilis Simos, HCDI / ΕΛΚΑΚ |
| Repository | https://github.com/Simobill/MissionPlanner-Simskin |
| Integrated branch | **`opsgcs/main`**: every earlier `opsgcs/*` branch is contained in it |
| Upstream baseline | ArduPilot/MissionPlanner `master` @ 4129869 (19 Nov 2026), kept on `master` |
| CI | GitHub Actions **OpsGCS Windows Build**: builds the solution, runs the OpsGCS tests (192, all passing), uploads `OpsGCS-<sha>.zip`. A tag `ops-v*` publishes a pre-release. |
| Verified | Demo mode in a browser for every web screen. Runtime confirmed by the user: FLY fixes, single pointer, all basemaps. |
| **Not yet verified** | **SITL**: PLAN read/write, FLY ACTIONS and verbs, links (UDP/TCP/serial), terrain escape, LIVE DATA, endurance with real battery data, KML dialog and drag-drop inside WebView2. The release rule (below) needs this before `ops-v0.3`. |
| Licence | GPL-3.0 (inherits Mission Planner). Give source with any binary that leaves the organisation. |

**Release rule (owner's decision, 29 Nov):** SITL test of PLAN read/write → merge → tag → new features, one branch each.
The integrated build on `opsgcs/main` is not tagged yet. Tag `ops-v0.3` (CI then publishes a pre-release) once the
SITL pass in `docs/sitl-test-plan.md` is done. Until then, use the CI zip of the `opsgcs/main` run (kept 90 days).

## Work on it from another machine

```bash
git clone https://github.com/Simobill/MissionPlanner-Simskin.git
cd MissionPlanner-Simskin
git checkout opsgcs/main
git checkout -b opsgcs/<feature>      # one branch per feature, stacked on opsgcs/main
```

- **Web UI only (any OS):** everything under `OpsGCS/Web` runs in a normal browser on demo data.
  `cd OpsGCS/Web && python3 -m http.server 8765`, then open http://127.0.0.1:8765/index.html.
  `demo.js` fakes the host: three vehicles, links, PLAN terrain, actions, live data, a terrain escape
  (`window.__demoTerr = Date.now()` in the console).
- **Full build (Windows only):** push the branch; CI builds it. Locally: VS 2022 with `vs2022.vsconfig`,
  `git submodule update --init`, `.nuget\nuget.exe restore MissionPlanner.sln`,
  `msbuild -restore -p:Configuration=Release MissionPlanner.sln`. Output in `bin\Release\net461\`.
  There is no Linux or macOS build of the WinForms app.
- **Tests:** `MissionPlannerTests/OpsGCS/*` (MSTest). CI runs them; locally run `vstest.console.exe` on `MissionPlannerTests.dll`.
- **Tests on Linux or macOS (no Visual Studio, no NuGet):** `OpsGCS/tools/localtest/run.sh` builds `OpsGCS/Core` and most of its tests
  against small stubs (a tiny MSTest shim, Newtonsoft.Json from the .NET 8 SDK) and runs them; `run.sh FleetPatrol` runs one class.
  Left out: tests that need WebUI or Mission Planner's own types (grid, rally, zones, roles). Known: one path test is Windows-only.
- **With Claude Code:** the root `CLAUDE.md` points here. Read this file and `docs/architecture.md` before changing code.

## Where everything lives

| Area | Files |
|---|---|
| Host (C#, compiled into MissionPlanner.exe, loaded by PluginLoader "self" scan) | `OpsGCS/OpsGcsPlugin*.cs`: one partial class per feature (Web, State, Plan, Links, Zones, Actions, Verbs, Hold, Multi, Fleet, Missions, Params, Prefs, Pin, Sim, Tiles, Watch, FlyUx) |
| Pure logic, unit-tested | `OpsGCS/Core/*` (health, zones, KML, line of sight, viewshed, weather, flight actions, command table, hold logic, terrain warning and escape, fleet registry, mission repo, parameters, prefs) |
| Web host plumbing | `OpsGCS/WebUI/*` (WebView2 host, tile proxy and stores, mission profile, PLAN and fence codecs) |
| Operator screens (HTML/JS) | `OpsGCS/Web`: `index.html`, `app.js` (FLY, shared `window.Ops` API), `select.js`, `actions.js`, `orbit.js`, `endurance.js`, `plan.js`, `survey.js`, `zones.js`, `app6.js`, `coords.js`, `grid.js`, `fleet.js`, `params.js`, `prefs.js`, `sim.js`, `demo.js`, `app.css`; vendored Leaflet, leaflet-rotate, milsymbol, fonts |
| Older WinForms layer (fallback) | `OpsGCS/UI/*`, `OpsGCS/Services/*` (Layout v2 when WebView2 is missing) |
| Upstream changes | `MainV2.ShortcutFilter` hook, csproj copy rules, `app.config` (auto-update off), workflow guards. Nothing else. |

### Files on a fielded laptop

| File | Where | What |
|---|---|---|
| `opsgcs.json` | next to `MissionPlanner.exe` | deployment config: thresholds, viewshed, weather, PLAN defaults, UI mode, engineer PIN hash |
| `opsgcs-prefs.json` | `Documents\Mission Planner\` | PREFERENCES saved by the operator or engineer (overrides `opsgcs.json`) |
| `OpsGCS\commands.json` | `Documents\Mission Planner\` | operational verb → MAVLink table; versioned, upgraded with a backup |
| `OpsGCS\fleet.json` | `Documents\Mission Planner\` | FLEET roles (cruiseMs, enduranceMin, reservePct, sensors, capabilities) and vehicle bindings; editable outside the app |
| `OpsGCS\zones.json` | `Documents\Mission Planner\` | shared zones: no-fly, threats, units, ROIs. Emptied at each start into `zones-previous.json` |
| `OpsGCS\missions\` | `Documents\Mission Planner\` | mission library |
| `OpsGCS\tiles.json` | `Documents\Mission Planner\` | basemap and offline tile folders (z/x/y and MBTiles) |

## Web ↔ host contract

The page and the host talk only through JSON messages (WebView2 `postMessage`). The contract is independent of
Mission Planner so a different engine (MissionPlannerRust crates) can replace the host later.

- **State out, 4 Hz:** `vehicles[]` (position, attitude, health, task, mode, link, `det` card details, `perf` FLEET
  endurance inputs, `terrWarn` with `escape`), `links[]`, `mission`, `alerts[]`, `modes`, `verbs`, `layers`, `weather`,
  `planDefaults`, and `live` while LIVE DATA is open.
- **Requests in:** select, verb, hold, action, setMode, plan*, zones*, link*, fleet*, params*, prefs*, sim*, pin,
  `liveData {on}`, `pageAlert {veh, level, text}`, `terrEscapeCancel {key}`.
- Every vehicle command and mission write goes through a 1.5 s hold-to-confirm that names the vehicle; the host
  re-validates the key. Exceptions, each recorded: START / HOLD / LOITER / LAND on a selection and PLAN Write all (several vehicles, one confirm) and the
  automatic terrain escape (cancellable countdown, engineer-enabled per vehicle).

`docs/architecture.md` has the full message list and the reasoning behind the host design.

## Decisions that shape the product

The owner's decisions, in order. Keep them unless he changes them.

| Date | Decision |
|---|---|
| 27 Nov | Continue this fork as the base (not Mission-Planner-2, MissionPlannerRust or the LLM demo). Keep the message contract engine-neutral. |
| 29 Nov | Rename to HCDI GCS with the HCDI mark. No phone-home (update checks, crash reports, analytics off). Generic mesh/radio, no vendor brand. Internet-only features carry an ONLINE badge. |
| 30 Nov | KML/KMZ zone import. APP-6(D) symbols, switchable. Placeable APP-6 ground units with a basic WEZ. |
| 5 Dec | Fleet mission planning wanted (see `docs/fleet-mission-planning-design.md`): 150 m / 30 m separation, profiles pre-filled from params, min-time and min-risk variants, synchronised and advisory launch, LLM log kept with the plan. |
| 6 Dec | PLAN: editing from the left panel with a fly-out editor; right panel only for checks. FLY panels revamped one at a time. |
| 8 Dec | Flight modes as a bar on the FLY map (hold 1.5 s; AUTO shown as MISSION, LOITER as ORBIT). NATIVE and SETUP removed (setup stays in stock Mission Planner). Web PARAMETERS replaces CONFIG; web SIM. EGSA87 grid overlay (orange). |
| 9–11 Dec | PREFERENCES tab (engineer items padlocked, PIN on use). Same top bar on every tab. FLEET tab with roles in `fleet.json`. PAUSE/RESUME + HOLD ALL with a time/battery limit. GO TO by long press with a terrain mask. |
| 12 Dec | Map mission tools as operational verbs translated to MAVLink (`commands.json`). Interim multi-vehicle values: GO TO spreads vehicles, RETURN stacked 50 ft, START staggered 1 min (onboard Lua swarming later). Simpler MAP LAYERS: one satellite map plus offline folders. |
| 13 Dec | PLAN never leaves a vehicle in the air. LAND per airframe. LAND ALL emergency button. HOLD HERE removed; camera under LOOK AT. |
| 15 Dec | Selection: a click selects one vehicle (a second click on it folds or opens its card); the tick box or Ctrl-click builds a multi-vehicle selection. Mode bar, ACTIONS and engineer buttons (FORCE ARM/DISARM, REBOOT, CAL BARO) act on every selected vehicle, each checked on its own, one confirm listing who gets it and who is skipped. Selected vehicles are gold-outlined in the fleet and ringed on the map; the rest dim. ALERTS: one line each, time first, filtered to the selection (ALL VEHICLES toggle). CAM in the map tools is the only camera field-of-view switch and overrides the viewshed (now GCS radio only). LIVE DATA: focused vehicle only. Smaller confirm dialog. |
| 15 Dec (2) | GO TO removed from the mode bar (ORBIT covers moving a vehicle to a point; the GUIDED goto verb stays in commands.json). No SELECTED banner or k/n badges: tick boxes, gold cards and the ACTIONS banner show the selection. CAM draws one camera footprint per selected vehicle (web sends `layers.camKeys`; host keeps one footprint per vehicle, state `camView = {ver, views[]}`). ALERTS follow the selection only (no ALL toggle); the scope line counts what other vehicles hold and the tab badge still counts every vehicle. A card click opens the vehicle details in a panel beside the fleet (`#vdet-pop`), not inside the card; a map click selects without opening it. |
| 15 Dec (3) | Battery: MP's CurrentState stores MAVLink "unknown" (-1) as 0 %; `Core/BatteryPct` turns a 0 that the consumed mAh cannot explain back into unknown (volts shown). SIM writes BATT_MONITOR=4, BATT_CAPACITY and SIM_BATT_CAP_AH per model (QuadPlane 30 Ah, Plane 16, Copter/Heli 10, Rover 20): the 3300 mAh default emptied a QuadPlane within minutes. ORBIT works on a selection: one centre, one ring per vehicle (operator radius, then + GO TO spacing each), present heights, one confirm; a running mission is left at its waypoint and CONTINUE rejoins it. Mode bar shows MISSION RUNNING (green, WP n/m) instead of a grey CONTINUE. |
| 16 Dec (2) | Fleet survey (branch `opsgcs/fleet-survey`, README "Fleet survey"): one area shared by the aircraft by speed, endurance and camera, the same ground resolution for all; one PLAN draft per vehicle; separation 150 m / 30 m checked over time. Each mission is still written with its own confirm. |
| 16 Dec | Survey in PLAN with Mission Planner's survey grid options (branch `opsgcs/survey-grid`, README "Survey"). PLAN endurance and ETA now follow DO_CHANGE_SPEED, holds and a 20 % allowance for survey turns; a mission over 718 items blocks Write. |
| 14 Dec | After the controls review: no FLY top strip (card drop-downs instead); no right-click on the map; automatic terrain escape (ORBIT/HOLD by max bank, cancellable countdown); endurance X and red route; ETA hover on waypoints; TERRAIN / ALERTS / LIVE DATA tabs under the map; PLAN checks grouped by flight phase. |
| 17 Dec | Landing blocks per airframe from the vehicle's own parameters (`Core/LandingBlocks`): mission → primary → alternates, each alternate behind its own DO_LAND_START. PLAN Landing tool; FLY LAND / LAND ALL adds a terrain-checked block at home for a plane without one (it writes the mission after the LAND confirm: recorded here as part of that confirm). |
| 17 Dec (2) | Branch `opsgcs/fleet-ops`. Every start: no zones, default screen on every tab; SIM start clears the last run's mission and fence. ORBIT → ORBIT AT; LOITER added after HOLD; HOLD ALL / LAND ALL → HOLD / LAND on the selection (LAND HERE folded into LAND). Landing parameters set with one button; one path for parameter writes. MSN map button for every vehicle's mission. Write all with one confirm (replaces "each mission with its own confirm" of 16 Dec). Gimbal camera in the survey with the CAM defaults. |
| 17 Dec (3) | `opsgcs/hums-planning` merged into `opsgcs/fleet-ops`: BATT, EKF, VIBE, mAh used and vibration clipping in PLAN's GENERAL checks, for the vehicle of each draft. Advisory, never blocks Write. Figures held 10 s so the list is not redrawn on every tick. |
| 18 Dec | Branch `opsgcs/ops-fixes`. HUMS: clipping named once, the snapshot line an "i" (not a green tick) while a HUMS finding is amber. Every vehicle fully visible (no fading in the fleet list); the focused vehicle has a solid gold ring, other selected ones a dashed ring. Bugs B7, B12, B14, B15, B17 fixed. O1: Close / DISCONNECT on a link is held like a command and names the vehicles it carries, airborne ones in red; DISCONNECT is neutral, not green. O3: a leg into terrain blocks Write with no engineer override. LOOK AT can also save the point to ZONES · ROI (tick box, off by default). |
| 18 Dec (2) | Branch `opsgcs/mission-edit`: in-flight mission edits (`Core/MissionEdit`, host `OpsGcsPlugin.MissionEdit.cs`). Write to a vehicle armed in AUTO: same item count → only the changed items go up (own MISSION_WRITE_PARTIAL_LIST with the right end index, waits for the first request, read back), the vehicle stays in AUTO, the current item is set again when it changed (Plane does not restart the leg by itself); a different count (insert/delete) → the class's hold mode (LOITER / BRAKE / HOLD / QLOITER), full rewrite (MISSION_COUNT truncates), read back from the first change, set current (the same item found again, or a new point inserted in front of it), AUTO. A failed check leaves it holding and says so. Page asks `planDiff {id,key,home,items}` → `planDiff {ok, method None/Partial/HoldAndRewrite/Full, sent, ranges, newCurrent, resend, why, known}` and the write confirm says which. The hold and resume are part of that one write confirm. |
| 18 Dec (3) | Branch `opsgcs/mavftp-mission`: ground writes of the mission, fence and rally go up as one file over MAVFTP (`@MISSION/mission.dat`, `fence.dat`, `rally.dat`; `Core/MissionFtpFile` packs the 10-byte header and 38-byte items), the vehicle loads it when the session closes, then the item count is checked and Mission Planner's cache updated. Any FTP problem falls back to the item protocol. In-flight edits keep the item protocol. `"MissionFtp": false` in opsgcs.json turns it off. Chunks stay at Mission Planner's 80 bytes (a constant in upstream `MAVFtp.cs`; 239-byte chunks would need that file changed). |
| 18 Dec (4) | Branch `opsgcs/fleet-patrol`: fleet patrol phase 1 (`Core/FleetPatrol`, design in the claude.ai Project doc `fleet-patrol-design.md`). PLAN · Survey · Whole fleet · **Continuous patrol**: Johnson criteria per priority level (task, chance, target L × W; defaults P1 recognise 80 %, P2/P3 detect 90 %), squares of 100/300/500 m, revisit time per level (10/20/40 min). Each aircraft gets a strip sized so loop time / revisit time is as even as the fleet allows, at the height its camera needs, flown as a closed loop (DO_JUMP repeat −1, then DO_LAND_START). Fewer cells when the fleet cannot keep them covered through battery swaps; spare aircraft become best-fit reliefs per cell. ZONES · + Priority draws P1/P2 areas (kind `prio`, shared). Not yet: a loop visiting P1 squares more often than the rest, oblique far-edge resolution, viewshed swath, the live relief handover and "last seen" layer (phase 3; its automatic handover is a recorded exception to the one-confirm rule, not built). |

## Open work

1. **SITL pass** (`docs/sitl-test-plan.md`), then tag `ops-v0.3`.
2. **Open bugs** from the controls review (`docs/controls-review.md`): B1 (mode bar clipping at 1366×768) fixed 17 Dec, to confirm on the laptop
   (S1); B3–B5, B8, B9 (state and layout, several need SITL to confirm). B6, B7, B10, B12, B14, B15, B17 fixed by 18 Dec.
3. **Operational fixes** O2, O4–O10 in the same review (O1 and O3 done 18 Dec): one confirmation
   model, LAND ALL placement, small-screen layout, alert acknowledge, PLAN target tied to the draft.
4. **Roadmap:** shared line-of-sight engine; PLAN line of sight to the GCS antenna; weather-limited sensor viewshed;
   mesh node counts; ONLINE badges; ANALYZE; fleet mission planning and the MCP bridge
   (`docs/fleet-mission-planning-design.md`, MCP server fork https://github.com/Simobill/missionplanner-mcp-server);
   CoT/TAK and APP-6 phase 2.
5. **Upstream sync:** `git remote add upstream https://github.com/ArduPilot/MissionPlanner.git`, merge
   `upstream/master` into `master`, then into `opsgcs/main`. Conflicts stay in `MainV2.cs`, the csproj,
   `app.config` and the workflows.

## Outside the repository

- Controls review with bugs, operational fixes and the 14 Dec decisions: Claude doc "HCDI GCS controls review"
  (copied to `docs/controls-review.md`).
- Roadmap whiteboard: "OpsGCS roadmap: LOS, mesh, multi-vehicle, SITL" (claude.ai artifact).
- Screen mockups: design canvas "OpsGCS screen mockups".
- The claude.ai Project "mission planner mod" holds the same architecture and fleet design records.
