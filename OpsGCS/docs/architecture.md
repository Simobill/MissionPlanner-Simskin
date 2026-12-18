# HCDI GCS (OpsGCS): architecture record

Technical record of how the product is built and why. Status, decisions and open work are in `../HANDOFF.md`;
the user-facing feature reference is `../README.md`.

## Base
- Fork of ArduPilot Mission Planner, baseline `master` @ 4129869 (19 Nov 2026).
- Profile: operational GCS (plan, monitor, control) for ArduPlane/QuadPlane, ArduCopter and Rover/Boat. ISTAR later.
- Rejected as bases (27 Nov): Simobill/Mission-Planner-2 (AI Studio web app, no MAVLink),
  Simobill/llm-based-drone-mission-planner (PX4/MAVSDK demo), Simobill/MissionPlannerRust (pixel-faithful Rust port,
  GPL-3; its crates `mavlink`, `link`, `mission`, `terrain`, `headless-planner` are the candidate future engine under
  the web UI). The web↔host contract stays engine-neutral to keep that option open.

## Integration with Mission Planner
- The custom layer is compiled into MissionPlanner.exe and loaded by PluginLoader's "self" scan.
- Upstream code changes: the `MainV2.ShortcutFilter` hook, csproj copy rules (`opsgcs.json`, `opsgcs-web/`, theme),
  `app.config` auto-update values blanked, upstream workflow jobs guarded to `ArduPilot/MissionPlanner`.
  Upstream controls are found by name; no Designer edits.
- Phone-home is off: update checks, crash reports and analytics.

## UI architecture
- Operator screens are HTML/CSS/JS in WebView2 (`OpsGCS/Web`, served as `https://opsgcs.local/` from `opsgcs-web/`).
  Mission Planner stays the engine for MAVLink, missions, SRTM, tiles, parameters, SITL and logs.
- Screens (top bar, identical on every tab): FLY, PLAN, ANALYZE (not built), FLEET, LINK MANAGER, PREFERENCES;
  PARAMETERS and SIM behind a padlock (PIN on use). OPERATOR/ENGINEER is a sign, not a control.
- Engineer screens SETUP and NATIVE were removed (8 Dec); hardware setup stays in stock Mission Planner for now.
  CONFIG is replaced by the web PARAMETERS screen (grouped by subsystem; operator reads, engineer edits).
- Fallbacks: no WebView2 → Layout v2 (WinForms, `OpsGCS/UI`) → `"Layout": "stock"`. `"Ui": "native"` turns the web
  UI off.
- WebView2 hosting is window-to-visual (`COREWEBVIEW2_FORCED_HOSTING_MODE`) because Mission Planner is DPI-unaware:
  windowed WebView2 at 125 % showed a second pointer. Fallback `"WebHosting": "windowed"`. Side effect: text is
  bitmap-scaled at 125 % (blurry, not larger), so keep in-flight text ≥ 12 px.
- The web view hides `MainV2.panel1` (the 47 px menu holder) and restores it afterwards so upstream auto-hide works.
- Roles: Operator at every start; Engineer needs a PIN (SHA-256 in `opsgcs.json` or the user PIN file). A UI
  restriction, not a security boundary.

## Commands
- Every vehicle command and mission write needs a 1.5 s hold-to-confirm naming the target vehicle; the host
  re-validates the key and acts only on that vehicle.
- Operational verbs (CONTINUE, PAUSE/RESUME, GO TO, ORBIT, LOOK AT, RETURN, LAND, LAND AT, HOLD, LOITER)
  are translated to MAVLink by `commands.json` (`Core/CommandTable.cs`, versioned and upgraded with a backup), with
  per-class rules and a task-state layer (`Core/TaskState.cs`) that separates commands from vehicle state.
- GO TO, ORBIT AT and LOOK AT pick their map point only by a 1.5 s hold on the map, masked by terrain
  (`Core/GotoMask.cs`). The right-click map menu was removed on 14 Dec.
- Multi-vehicle interim behaviour (`Core/MultiPlan.cs`): GO TO spreads vehicles round the point, RETURN goes via
  GUIDED to home at altitudes stacked 50 ft apart then RTL, START is staggered 1 min. Onboard Lua swarming later.
- Exceptions to the one-vehicle confirm: START / HOLD / LOITER / LAND on a selection, and PLAN Write all (one confirm listing every vehicle;
  LAND is two-stage) and the automatic terrain escape (below).
- Flight actions (ARM/DISARM, WP, SPEED, ALT, ORBIT R, RTL ALT, TAKEOFF; engineer FORCE ARM/DISARM, REBOOT,
  CAL BARO): rules in `Core/FlightActions.cs`, mirrored in `Web/actions.js`; the host decides.

## Terrain warning and escape
- `Core/TerrainWarning.cs` projects each airborne vehicle along its track for `LookaheadSec` and raises CAUTION
  (below `ClearanceM`), WARNING (contact within `WarnSec`) or impact.
- Automatic escape (14 Dec), for sysids in `Terrain.EscapeSysids` (engineer setting; `*` = all, empty = off): on a
  WARNING a countdown of `EscapeDelaySec` (default 5 s) shows on the FLY banner with CANCEL. If not cancelled and still
  a WARNING: fixed-wing ORBITs beside the track at r = 1.2·V²/(g·tan φmax), φmax from `ROLL_LIMIT_DEG` / `LIM_ROLL_CD`
  (else 45°), on the side whose whole circle clears terrain by `ClearanceM` at the present altitude
  (`Core/TerrainEscape.cs`, tested). Otherwise HOLD: copter BRAKE then LOITER, QuadPlane hover QLOITER, plane LOITER
  with a "climb now" alert. Every step is logged in ALERTS.

## Endurance and ETA (14 Dec, `Web/endurance.js`)
- FLY: time to reserve = (BATT_CAPACITY·(1 − reserve) − mAh used) / smoothed current (≈ 12 s EMA); without a
  capacity, the FLEET role's `enduranceMin` × battery %. Reserve = role `reservePct`, else 20 %.
- PLAN: role `enduranceMin` less `reservePct`; cruise speed from parameters (`AIRSPEED_CRUISE`, `TRIM_ARSPD_CM`,
  `WPNAV_SPEED`, `CRUISE_SPEED`) or the role's `cruiseMs`; TAKEOFF climb added; RTL at the end adds the way home.
- Display: X where the reserve is reached, the rest of the route dashed red, point of no return, a ring on the vehicle
  (amber within 20 %, red past it), END figure on the card, alert after 3 s red (`pageAlert`).
- ETA hover on every waypoint: FLY from now along the remaining route (live GS, else cruise), with battery on arrival;
  PLAN T+ from takeoff with time to reserve.

## Web ↔ host messages
- State out at 4 Hz: `vehicles[]` (position, attitude, `vclass`, `inAir`, health, task, mode, link, home with AMSL,
  `det` card details, `hums` telemetry review (BATT/EKF/VIBE health bands, battery used since power-up, vibration clipping
  counters), `perf` role endurance inputs, `terrWarn` with `escape`, zones exposure), `links[]`, `mission`,
  `alerts[]`, `modes`, `verbs`, `layers`, `weather`, `planDefaults`, `live` (only while LIVE DATA is open; 2 Hz;
  every CurrentState value by reflection).
- Requests in: hello, select, setMode, connect, layers, weatherRefresh, engineer/pin, action, verb, hold, planGet,
  planProfile, planWrite, zones*, link* (linkAdd/linkClose/linkCancel), fleet*, mission library, params*, prefs*,
  sim*, `liveData {on}`, `pageAlert {veh, level, text}`, `terrEscapeCancel {key}`.
- PLAN: `planGet {key, fromVehicle}` → `planData {home, items, defaults}`; `planProfile {id, home, items}` → SRTM legs
  (`minClear`, `checked`) and `terrainMissing`; `planWrite {key, home, items, override}` → PlanCodec, then upload (armed in AUTO: in-flight edit, see `Core/MissionEdit`; `planDiff` previews it);
  `planSurvey {id, area, home, homeAmsl, options}` → `planSurvey {id, ok, why, items, track, shots, others, stats}` (Core/SurveyGrid;
  `pending` while SRTM loads); `planFleetSurvey {id, area, gsdCm, gapSec, options, vehicles[]}` → per vehicle `items, strip, track, altM, durSec, usableSec` or `why`, plus
  `left`, `conflicts`, `arrivals` (Core/FleetSurvey); `planFleetCheck {id, gapSec, routes[]}` → `conflicts`, `arrivals` (Core/FleetSeparation);
  `fleetCamera {sysid, camera}`; `planSurveyCams` / `planSurveyCamSave {camera}` → `planSurveyCams {cameras, saved, error}`;
  progress `planProgress`, outcome `planResult`.
- Page item format: `{cmd, frame (3 REL / 10 terrain / 0 AMSL), lat, lon, alt, p1..p4}`; home is kept apart and
  written as item 0.
- Demo mode: `demo.js` stands in for the host when the page is opened in a normal browser.

## Tiles and basemaps
- `https://tiles.opsgcs.local/{basemap}/{z}/{x}/{y}` through GMap.NET providers and Mission Planner's cache.
- Simplified MAP LAYERS (12 Dec): one satellite map plus offline maps from folders set in PREFERENCES (z/x/y and
  MBTiles; `TileStore`, `tiles.json`).
- OSM-family servers get an honest User-Agent and their own HTTP client; at most 6 fetches per basemap, 12 s timeout
  (GMap's sync-over-async starved the thread pool otherwise). `tileStatus` tells the page when a source fails.
- OSM and OpenTopoMap are light-use only (no bulk pre-caching). For MoD deployment, check each source's licence or
  point at a licensed or self-hosted tile server.

## Multiple links and vehicles
- Any vehicle heard on any open link appears in FLEET; each needs a unique `SYSID_THISMAV`.
- LINK MANAGER adds UDP listen, TCP client, UDP client or serial in the background (subclassed transports, no
  Mission Planner pop-ups); Mission Planner's heartbeat wait decides success; one `.tlog` per link.
- Closing the selected vehicle's link moves the selection first. CONNECT acts on the selected vehicle's link.

## PLAN
- Left panel: MISSION items and ZONES; editor fly-out beside the list (click opens, second click closes). Right
  panel: pre-write checks only.
- Undo (Ctrl+Z, 100 steps), draft in localStorage, QGC WPL 110 open/save, mission library.
- Checks (14 Dec: grouped by phase GENERAL, TAKEOFF, CRUISE, LANDING; tagged BLOCKING / ENGINEER OVERRIDE /
  CAUTION): vehicle and home, item positions, DO_JUMP targets, terrain clearance per leg (`PlanMinClearanceM`, default
  60 m, with one-click raise fixes; climb-out and approach legs excluded), line of sight and Fresnel to home, zones
  and threat exposure, endurance, TAKEOFF kind, never leaving a vehicle in the air (landing sequence per airframe),
  RTL terrain following.
- HUMS review in GENERAL uses existing ArduPilot telemetry: BATT/EKF/VIBE health bands, battery mAh used since
  power-up, and vibration clipping counters. Findings are advisory and do not change mission-write eligibility;
  they are not cumulative engine hours or a maintenance-life record.

## Zones, KML, symbols
- Parameters: one path for every page (`paramSet` → `OpsGcsPlugin.Params`), engineer only, checked against the documented
  range. Until 17 Dec a five-name whitelist in Actions caught every `paramSet` first and refused PARAMETERS' writes.
- `routes {on}` → state `routes {ver, list[{key, name, n, unread, pts}]}` (MSN); `planCleared {keys}` after a SIM start;
  vehicle state `fence` (a fence switched on in the vehicle) and `cam {fov, pitch, from, mount}`.
- The page address carries `?s=<id>`, one per start of the program: a new id resets the view state, a page reload keeps it.
- Shared zone store (`zones.json`, emptied at each start into `zones-previous.json`): fence, no-fly, keep-in/out, threats (presets with notional ranges), APP-6 units
  (squad to battalion, 16 types, ground and air WEZ), ROIs (convertible to a threat).
- KML/KMZ import with a review step (`Core/KmlImport.cs`): polygons with holes, circles from regular rings, no-fly
  bands from extruded geometry or ExtendedData.
- APP-6(D) symbols (switchable) via vendored milsymbol 3.0.6; SIDC mapping in `Web/app6.js`.

## Weather
- Open-Meteo grid (buy a key for MoD use: `OpenMeteoUrl`, `OpenMeteoApiKey`), aviationweather.gov METAR (nearest
  within 60 km), vehicle EKF wind. Weather accepts gzip only (.NET Framework's deflate broke on Open-Meteo).

## Mesh and radio
- Generic, no vendor integration: line of sight predicted from terrain; optional neighbour table as JSON over UDP from
  any radio or onboard computer (planned).

## Components
- `Core` (pure, unit-tested): AlertLog, CameraView, CommandTable, FleetRegistry, FlightActions, GotoMask,
  HealthEvaluator, HoldLogic, KmlImport, LineOfSight, LinkSpec, MissionRepo, MultiPlan, OpsConfig, OpsPrefs,
  OpsRoles, ParamGroups, SimPlan, TaskState, TerrainEscape, TerrainWarning, Viewshed, Weather, ZoneStore, Zones.
- `WebUI`: Basemaps, FenceCodec, MissionProfile, OpsWebHost, PlanCodec, TileStore, TileUrl.
- `Services`: ViewshedService, WeatherService. `UI`: the WinForms fallback layer.
- Licence: GPL-3.0. Vendored web components (no CDN): Leaflet (BSD-2), leaflet-rotate (GPL-3.0), milsymbol (MIT),
  Inter and JetBrains Mono (OFL).
