# OpsGCS — operational GCS layer on Mission Planner

> Start with [`HANDOFF.md`](HANDOFF.md) for status, build, decisions and open work. This file is the feature
> reference; some early sections (Health strip, Layout v2, engineer SETUP/NATIVE) describe screens that the web UI has
> since replaced; `HANDOFF.md` and `docs/architecture.md` are current.

A purpose-built operational Ground Control Station (GCS) for ArduPlane/QuadPlane, ArduCopter and Rover/Boat. It is a fork of
ArduPilot Mission Planner that keeps full MAVLink and ArduPilot compatibility.
It adds a separate interface layer and changes upstream code as little as possible.

## Design

| Layer | Where | Upstream diff |
|---|---|---|
| Role model, menus, shortcuts, map menu | `OpsGCS/OpsGcsPlugin.cs` | none (compiled into the exe, loaded by `PluginLoader` "self" scan) |
| Health/mission logic (pure, unit-tested) | `OpsGCS/Core/*` | none |
| Dashboard panels, map layers | `OpsGCS/UI/*`, `OpsGCS/Services/*` | none |
| Shortcut hook | `MainV2.ShortcutFilter` | +13 lines in `MainV2.cs` |
| Dark theme | `custom.mpsystheme` (applied once per profile, re-applied when the file changes) | new file + csproj copy rule |
| Skin (menu bar, fonts, tabs, buttons, Quick view, HUD) | `OpsGCS/UI/OpsSkin.cs`, re-applied after every screen switch | none |
| Deployment config | `opsgcs.json` | new file + csproj copy rule |
| Auto-update off | `app.config` | 2 values blanked |
| CI | `.github/workflows/opsgcs.yml`; upstream jobs guarded to `ArduPilot/MissionPlanner` | 1 line per upstream job |

Hiding is done through upstream `DisplayView` flags wherever they exist. That way upstream's own code removes tabs and pages,
and the fork does not patch the designer files. Those files are where merge conflicts would otherwise build up.

## Roles

- **Operator** (default at every start): Flight Data and Flight Plan only. The Setup, Config, Simulation and Help menus are hidden.
  Flight Data keeps the Quick, Pre-Flight, Actions (simple), Telemetry logs, Messages and Payload tabs, plus OPS.
  Standard flight modes only. Map right-click is limited to `OperatorMapMenuAllowlist`.
  Developer shortcuts are blocked (F4 and Ctrl+F/P/G/X/L/W/Z/T/Y/J).
- **Engineer**: the stock Advanced view. To switch, press Ctrl+Shift+E or the button on the OPS tab, then enter the PIN.
  Engineer mode is disabled until a PIN hash is set.

Set the PIN hash (PowerShell):

```powershell
$pin = Read-Host -AsSecureString "PIN"
$plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pin))
-join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($plain)) | % { $_.ToString("x2") })
```

Paste the output into `EngineerPinSha256` in `opsgcs.json`, which sits next to `MissionPlanner.exe`.

> The role lock is a UI restriction, not a security boundary. Anyone with write access to the install folder or to
> `%USERPROFILE%\Documents\Mission Planner\config.xml` can get around it. Lock down those folders with NTFS permissions
> on fielded laptops.

## Dashboard

- **Health strip** (top of the map): vehicle, mode, arm/failsafe state, and LINK / BATT / GPS / EKF / VIBE tiles.
  Each tile is green, amber or red against the `Thresholds` set in `opsgcs.json`. Hover a tile for detail.
- **Mission strip** (bottom of the map): WP n/N, distance and ETA to the active waypoint, ground speed, altitude,
  distance to home, time in air, and a progress bar with one tick per mission item.
- **OPS tab** (Flight Data left pane): a fleet table showing every vehicle on every open link, plus a health breakdown of
  the active vehicle. Click a row to make that vehicle the active one.

The overlay always shows SI units (m, m/s), whatever display units are set in the Planner settings.

## Operator web UI (FLY)

The FLY screen is a web page, for operators and engineers alike, (`opsgcs-web/`) rendered in WebView2 on top of the Flight Data view. It reproduces the mockups: Inter and JetBrains Mono fonts, a Leaflet map, vehicle callouts, map layers, the weather card, the attitude display, hold-to-confirm commands, alerts and the altitude-profile timeline. Mission Planner remains the engine underneath.

- **State:** Mission Planner pushes state to the page 4 times a second.
- **Page requests:** select vehicle, mode change (only after the 1.5 s hold), connect/disconnect, layer toggles, PLAN, and engineer unlock. The page sends these back and Mission Planner carries them out.
- **Map tiles:** these come from Mission Planner's own map provider and tile cache (`https://tiles.opsgcs.local/{z}/{x}/{y}`). The web map shows the same imagery as before, and cached areas work offline.
- **Fallback screens:** PLAN and the engineer screens are still Mission Planner's own, skinned. If WebView2 isn't available, FLY falls back to Layout v2 and the alert list says so. `"Ui": "native"` in `opsgcs.json` turns the web UI off.
- **Runtime:** WebView2 ships with Windows 10 and 11. On older or stripped images, install the Evergreen runtime. The page stores its data in `%USERPROFILE%\Documents\Mission Planner\opsgcs-webview2`.
- **Review without Mission Planner:** open `opsgcs-web/index.html` in a normal browser. It runs on built-in demo data (`demo.js`).
- **Licences:** fonts are SIL OFL 1.1 and Leaflet is BSD-2. Both licence files are under `opsgcs-web/`.

### Engineers on FLY
- Engineers get the same web FLY, plus engineer-only controls. The top bar adds **SETUP**, **CONFIG** and **SIM** (Mission Planner's own screens) and **NATIVE**, which opens Mission Planner's own Flight Data for any panel not yet ported. **HCDI FLY** on its OPS tab returns to the web FLY. Dropping back to Operator always returns to the web FLY.

### Command panel (left rail; replaces Actions, Actions Simple and the quick-action buttons)
- **ARM / DISARM** with a state badge. Disarm is refused while the vehicle looks airborne (armed and above 3 m or faster than 3 m/s); an engineer can **FORCE DISARM**.
- MODES has one button per flight mode; HOLD, ORBIT AT, LOOK AT, LAND AT and RESTART sit under it (23 Dec, replaces the map's mode bar and **Change mode…**).
- **START MISSION** (`MISSION_START`), **WP · SET** (`MISSION_SET_CURRENT`, items 1…n), **TAKEOFF** (Copter only: GUIDED, then `NAV_TAKEOFF`, 2–300 m), **SPEED** (`DO_CHANGE_SPEED`: airspeed on Plane, ground speed otherwise, 1–60 m/s), **ALT** (Plane: alt-only MISSION_ITEM, current=3; Copter: GUIDED target at the present position, in GUIDED only; 5–3000 m; not on Rover).
- Engineer only: **FORCE ARM**, **FORCE DISARM**, **REBOOT** and **CAL BARO** (disarmed only).
- Each action goes through the hold-to-confirm and names its vehicle. The host re-checks the same rules (`Core/FlightActions.cs`, unit-tested), sends only to that vehicle, and reports `Sent` / `accepted` / `failed` in ALERTS. A refusal comes back as a toast. Message: `action {key, act, value?, force?}`, answered with `actionResult {key, act, ok, why}`.

## Layout v2 (FLY screen)

Set `"Layout": "stock"` in `opsgcs.json` to get Mission Planner's own layout back.

Layout v2 re-hosts Mission Planner's own controls in three columns rather than copying them:

| Column | Contents |
|---|---|
| Left | Fleet list (click a row to select that vehicle) above Mission Planner's tabs (HEALTH, LAYERS, Quick, Messages, Actions…) |
| Centre | The map. The distance bar, wind indicator, legend, hdop/sats labels and tuning graph are hidden, because the strips above and below replace them |
| Right | Compact HUD, command buttons for the selected vehicle, alert history |

- **Commands:** Loiter (Hold on rovers), Return (RTL), Resume mission (Auto), and Change mode… with the vehicle's full mode list.
  - Each one opens a dialog that shows the target vehicle, the mode change, distance home, battery and mission position.
  - The command is sent only after the button (or Space) is held for 1.5 s.
  - About 3 s later the alert list shows whether the vehicle confirmed the new mode.
- **Alerts:** a health item getting worse, recovering, a mode change, and vehicle messages of WARNING or higher severity.
- **HUD/map swap:** the context-menu option to swap the HUD and the map is hidden. Double-clicking the HUD still pops it out into its own window.

## Map layers (LAYERS tab)

Both layers are off by default. Each toggle is saved per user.

**Live viewshed** is computed on a background thread from the SRTM terrain data (about 30 m resolution). It recomputes when the observer moves `RecomputeMoveM` or climbs, at most every `MinIntervalSec`.

- **From vehicle sensor:** the ground the vehicle can see within `SensorRangeM` of its position and altitude. It checks visibility all the way round and ignores where the gimbal is pointing.
- **GCS radio coverage:** where a vehicle at its current altitude keeps line of sight to an antenna `GcsMastHeightM` above home, within `RadioRangeM`. This is geometry only: it doesn't model signal fade or antenna patterns.
- **Map colours:** blue means visible, hatched means hidden by terrain, and grey means no terrain data yet. The grey clears by itself once Mission Planner's terrain cache has the tile.
- **Accuracy:** earth curvature and atmospheric refraction are included (k is 0.07 for optical and 0.13 for radio). SRTM includes neither buildings nor trees, so in towns and forest the shading is too optimistic.

**Weather** (needs internet) refreshes every `RefreshMin` minutes, or when the vehicle has moved a third of the grid away.

- **Forecast grid from api.open-meteo.com:** a `GridN`×`GridN` grid over `GridSpanKm`, centred on the vehicle or on the map. The map shows a wind barb per grid point and violet cells for precipitation.
- **Airport observation (METAR) from aviationweather.gov:** the nearest station within `MetarSearchKm`, or a fixed `MetarStation`. It supplies cloud ceiling, visibility and observed wind.
- **Vehicle wind:** the wind the vehicle itself estimates (from its EKF), always taken from telemetry.
- **Weather card:** shows which source each value came from and how old it is. It turns amber after `StaleMin` minutes and shows a precipitation alert above `PrecipCautionMm`.
- **Network access:** the laptop needs outbound HTTPS to `api.open-meteo.com` and `aviationweather.gov`. If one source fails, the other keeps working.

> **Open-Meteo licence:** the free endpoint is for non-commercial use and requires attribution (CC BY 4.0). For government or contract use, buy an API key and set
> `"OpenMeteoUrl": "https://customer-api.open-meteo.com/v1/forecast"` and `"OpenMeteoApiKey"`.
> The aviationweather.gov data API is public and needs no key.

## PLAN HUMS review

PLAN shows the selected vehicle's existing BATT, EKF and VIBE telemetry bands, battery used since power-up, and
vibration clipping counters. The figures refresh every 10 s, a new finding at once. Findings are advisory; the existing PLAN checks and mission write flow remain
authoritative. This telemetry snapshot is not a cumulative service-life or maintenance record.

## Zones: KML / KMZ import (PLAN → ZONES)

**Import KML / KMZ…** (or drop a .kml/.kmz on the PLAN map) reads zones from Google Earth or GIS exports.
The host parses the file (`Core/KmlImport.cs`, unit-tested); the page shows a review in the right rail
before anything changes.

- **Read:** Polygon (outer ring; holes kept), LinearRing, closed LineString, Point, MultiGeometry parts.
  KML 2.0–2.2 and gx namespaces. No DTDs or external entities. Limits: 20 MB file, 500 shapes, 5000 corners.
- **Skipped and listed:** open lines, tracks, 3-D models, bad coordinates, rings under 3 corners.
- **Circles:** a ring of 12+ corners within 2 % of one radius is read as a circle (one fence item, and a threat needs a circle).
- **Altitude band (no-fly):** an extruded polygon at one absolute height gives its ceiling (AMSL);
  ExtendedData `floor`/`lower`/… and `ceiling`/`upper`/… in m, ft, FL, SFC/GND, UNL. Heights above ground are reported and left out.
- **Kinds:** import all as no-fly, fence keep-in, fence keep-out or threat, with a per-shape override.
  Points become threats (preset range) or the fence return point. A keep-in's holes become keep-out zones;
  for no-fly and keep-out the holes are ignored (zone treated as solid) and the review says so.
- **Review warnings:** duplicates of existing zones (unticked), crossing edges, fence corner total over ~100, bands the 2-D fence cannot hold.
- One undo step (Ctrl+Z). Messages: `zonesImport` (native file dialog), `zonesImportData {name, b64}` (drop) → `zonesImportResult {ok, file, title, items[], skipped[], warnings[]}`.

## Symbols: APP-6(D) and greyscale map (MAP LAYERS)

- **SYMBOLS:** "GCS icons" (default) or "APP-6(D)". Kept per workstation. Zones keep their own styling either way.
- Codes are 20-digit APP-6(D) / MIL-STD-2525D SIDCs built in `Web/app6.js` from the heartbeat `mavType`
  (the host sends it with each vehicle), drawn by milsymbol 3.0.6 (`Web/vendor/milsymbol`, MIT).
  - Own vehicles (friend): fixed wing → Air UA 110300; QuadPlane/VTOL → 110300 + VTOL modifier; multirotor and heli → VT-UAV 110400;
    boat → Sea surface USV 120700; sub → Sea subsurface UUV 110400.
  - Rover: APP-6(D) has no unmanned ground vehicle entity, so a utility vehicle (Land equipment 140100) with "UGV" in the type field.
  - Status digit = operational condition from the GCS health roll-up: fully capable (all OK) or damaged (any caution or warning, or link lost).
    "Destroyed" is never inferred from telemetry.
  - Text fields: callsign, altitude (m above home), flight mode. Land and sea use the standard direction stem;
    air symbols get a longer white heading arrow from the centre, because milsymbol's air arrow is too short to read on the map.
  - Threat sites (hostile): gun → AD gun 15/110500; MANPADS → AD missile launcher light 111101; short-range SAM → medium 111104;
    jammer → EW unit 10/150500; laser → 15/201000; sensor → radar 15/220300; custom → weapon system 15/110000.
- **Greyscale map:** grey filter on the basemap tiles only, so symbols, routes and zones keep their colours. Kept per workstation.

## Survey (PLAN → MISSION → Survey)

Mission Planner's survey grid with its options, over the PLAN map. Lanes and spirals come from Mission Planner's own
`ExtLibs/Utilities/Grid.cs`; `Core/SurveyGrid.cs` adds the camera figures, the mission items and the ground under the track.

- **Area:** draw it, take a zone's outline, or import a KML / KMZ. Drag corners and the dots between them; double-click deletes.
- **Patterns:** grid, cross grid, corridor (a centre line and a width), spiral.
- **Simple:** camera, altitude and reference (home / terrain / AMSL), ground resolution (typing it sets the altitude),
  angle (longest side, across the wind, by hand), overlap, sidelap, camera direction, speed, take-off and landing, parts.
- **Grid options:** spacing by hand, overshoot and lead-in per direction, start corner, lanes to skip (plane), hold,
  heading hold and spline (copter), laps (spiral).
- **Camera config:** focal length, sensor, image size, saved to Mission Planner's `cameras.xml`; trigger by distance,
  DO_DIGICAM_CONTROL, DO_REPEAT_SERVO, DO_SET_SERVO, or none (video), with the trigger off between lanes.
- **Warnings with a fix:** turn wider than the lane gap, overlap lost over high ground, track into the ground, more than
  718 items.
- **Add to mission** is one undo step and goes ahead of the landing. Take-off and landing are added only when missing,
  the landing by airframe. Select a survey item and press **Edit survey** to change it in place.
- **Differences from Mission Planner:** parts are separate sorties (choose which one to add) instead of DO_JUMPs in one
  mission; the corridor works with two points and with segments in line; the angle is a true bearing and the start corner
  is right across a UTM zone edge (24°E); the flying height is checked against SRTM.
- **Not carried over:** `.grid` files and camera figures from a sample photo. The survey's settings live in the draft: a
  mission saved to the library or read from a vehicle comes back as plain items.

## Fleet survey (PLAN → Survey → Whole fleet)

One area flown by several different aircraft at once, all at the same ground resolution (owner's decision, 16 Dec).

- **Share:** each aircraft gets one strip, as wide as it covers in the time they all take (lane gap × speed). No strip asks
  for more than `enduranceMin` less `reservePct`, the way out and back included. What the fleet cannot reach is drawn red.
- **Per aircraft:** altitude and lane gap from its own camera, lanes to skip from its turn, take-off and landing by
  airframe, and its own altitude to and from the strip.
- **Left out, with the reason:** ground vehicles, no survey camera, no endurance figure, altitude over `ceilingM` or under
  the terrain clearance, endurance too short for the area.
- **Cameras:** choose one per vehicle in the list. It is kept with the vehicle's binding in `fleet.json` (`camera`); a role
  may give a default (`surveyCamera`, a name from the camera list).
- **Make N missions** gives PLAN one draft per vehicle. The strip over the item list switches between them; checks, edits
  and Write stay per vehicle, each with its own hold-to-confirm. While the plan is open, writing one mission to a group is off.
- **Separation:** the drafts are flown on the clock against each other, hand edits included, with a window of 10 s plus 5 %
  of the time flown. Two vehicles inside both `SepHorzM` (150) and `SepVertM` (30, `opsgcs.json`) block Write (engineer
  override). Take-off and landing are left out of it; arrivals under 2 min apart are a caution.
- **START:** in FLY select the vehicles and press START; they go in fleet order, PREFERENCES · START interval apart.
- **Not covered:** wind in the endurance figure, replanning when a vehicle drops out, cross / corridor / spiral patterns.

### Gimbal camera in a survey (17 Dec)
- CAMERA → **Gimbal camera**: the field of view CAM draws (FLEET role `hfovDeg`, else PREFERENCES · CAMERA) and its assumed
  angle (-30°), both editable; -90° is straight down. The image is taken as 1920 × 1080 until changed.
- Looking ahead, the photo is a trapezium in front of the aircraft. Lane gap: from its near (narrowest) edge. Resolution:
  at its centre. Lanes start earlier by the near distance, so the edge of the area is covered. No spiral, no held heading.
- The first survey item is DO_MOUNT_CONTROL with the angle. Without a gimbal (MNT1_TYPE 0) the panel says so.

### Write all (17 Dec)
- The fleet plan strip has one **Write all N missions** button. Every draft is checked as strictly as the one on screen
  (own terrain profile); one red item on any vehicle keeps the button locked unless an engineer overrides.
- One hold-to-confirm lists every vehicle; the missions then go one after another and a failure does not stop the rest.
- When the START interval is what breaks the separation, the check offers the shortest one that keeps it.

## A new start (17 Dec)
- Every start of the program opens each tab on its default screen and with no zones. What PREFERENCES sets, the basemap and
  symbols, the vehicles' survey cameras and the SIM set-up are kept. The last session's shared zones wait in
  `zones-previous.json`: PLAN → ZONES → **Bring them back**. The last draft is in Missions, as before.
- SIM START clears the mission, fence and rally points the simulator kept from its last run, and switches its fence off.
- A vehicle with a fence switched on that the plan does not show gets a caution; writing a plan without a fence removes it.

## FLY bar (17 Dec)
- HOLD, LOITER and LAND act on the selection (they were HOLD ALL and LAND ALL). The ALL chip in the fleet list selects
  everyone. LOITER holds from any flying state, RETURN included: plane LOITER, copter BRAKE, rover HOLD, boat LOITER.
- ORBIT is called ORBIT AT. MSN (map tools, FLY and PLAN) draws every vehicle's mission in its own colour.

## Landing blocks (PLAN → MISSION → Landing; FLY LAND)

Each airframe comes down its own way, as a **block** of mission items built from the aircraft's own parameters
(`Core/LandingBlocks.cs`, mirrored in `Web/landing.js`; `node OpsGCS/tools/landing-check.js` runs the C# test cases
against the page's copy).

| Airframe | Block | Sized from |
|---|---|---|
| Fixed-wing | DO_LAND_START · LOITER_TO_ALT (circle down to the pattern, leave on the tangent) · final WP · LAND (p1 go-around altitude) | turn radius = max(WP_LOITER_RAD, V²/(g·tan φ), φ ≤ 30°); final = max(400 m, 4 R, 25 s at TECS_LAND_ARSPD or 80 % of cruise), up to 50 m; 5° glide (3–6° settable); pattern 3 R / 300 m further out on the same glide |
| QuadPlane | DO_LAND_START · entry WP into the wind · VTOL_LAND | entry = max(300 m, 3 R, cruise²/(2·Q_TRANS_DECEL) + 10 s); height ≥ Q_RTL_ALT + 10 m (40 m default) |
| Copter / heli | DO_LAND_START · WP over the pad (2 s hold) · LAND (p2 precision landing) | approach height 20 m; precision landing needs PLND_ENABLED |
| Rover / boat | DO_CHANGE_SPEED (slow) · gate WP · recovery WP; the mission end holds it (boat: MIS_DONE_BEHAVE 1 to keep station) | 1.5 m/s, gate 30 m |

- **Order:** mission → **primary** block (flown at the end; replaces a final RTL or an older landing) → **alternates**.
  Every flying block starts with DO_LAND_START placed where the block starts, because ArduPilot jumps to the
  DO_LAND_START nearest the aircraft (Plane RTL_AUTOLAND 2, Copter Auto RTL and DO_LAND_START failsafes, LAND).
  Alternates are reached only that way. Rovers have no DO_LAND_START, so one recovery point only.
- **The tool:** airframe (the vehicle's own, or chosen), primary / alternate, site at home or picked on the map (drag
  the touchdown to move it), heading into the wind / as it comes in / set, field height against home, and the
  airframe's own settings. It shows the figures, the items, what each block does and what the vehicle's parameters
  say (RTL_AUTOLAND, Q_RTL_MODE, TECS_LAND_ARSPD, PLND_ENABLED). One undo step; block items carry a red mark in the list.
- **Checks (LANDING):** items after the primary touchdown outside a DO_LAND_START block are never flown (red, with a
  fix); each alternate must come down and not touch down in a zone; a plane with alternates and RTL_AUTOLAND ≠ 2 is a
  caution. Alternates are left out of the route line, endurance, leg lengths and cruise clearance (their approach legs
  still go red into terrain). The PLAN fixes and the survey's added landing use the same blocks; so does the fleet
  survey (fixed-wing and QuadPlane).
- **FLY:** LAND on a fixed-wing plane whose mission has no DO_LAND_START now adds the landing block at home
  and flies it (`OpsGcsPlugin.Landing.cs`): into the wind (else as it comes in), proved clear of terrain from SRTM
  (pattern circle ≥ 30 m; approach at least half its planned height; other headings tried in 30° steps; missing terrain
  fails), appended after the mission's last item, then DO_LAND_START. The confirmation says so and draws it. If it
  cannot be added, LAND falls back to AUTOLAND, then RTL, with a warning.

## Units with WEZ (PLAN → ZONES → + Unit)

- Ground units placed as shared zones (`kind: "unit"`, saved in zones.json with the other shared zones), always drawn as
  APP-6(D) Land unit symbols (set 10), whatever the SYMBOLS setting.
- Fields: identity (hostile, suspect, unknown, neutral, friend), size squad / section / platoon / company / battalion
  (echelon digits 12–16), headquarters, type, ground WEZ, air WEZ, air max height, site height, terrain LOS, notes.
- Types and APP-6(D) entities: infantry 121100, motorised infantry 121104, mechanised infantry 121102, armour 120500,
  reconnaissance 121300, anti-armour 120400, field artillery 130300, mortar 130800, air defence 130100, engineer 140700,
  UAS unit 121900, signal 111000, supply 163400, transport 163600, maintenance 161100, medical 161300.
- **WEZ defaults are notional** (typical organic weapons per type and echelon, table in `Web/app6.js`). Changing type or
  size resets them. Set real figures from the intelligence picture.
  - Ground WEZ: the ring around the unit (identity colour, dashed).
  - Air WEZ: range and max height against a small UAV. A **hostile or suspect** unit with an air WEZ counts as a threat
    (`ZoneKind.AsAirThreat`): PLAN route exposure, FLY "Exposed to …" alerts and the threat-reach layer use it
    (magenta dotted ring). Friend, neutral and unknown units are drawn only.

## PARAMETERS (top bar, replaces Mission Planner's CONFIG)

The selected vehicle's parameters by subsystem (prefix groups in `Core/ParamGroups.cs`), with ArduPilot's
display name, description, units, range, options, default and reboot flag. Search, "changed from default",
Read from vehicle. The operator reads; the engineer edits (padlock → PIN), edits stay pending until **Write
changes**, one 1.5 s hold names the vehicle, and the host checks each value against the documented range and
options before writing it to that vehicle only. Mission Planner's own config (calibration, firmware, tuning pages)
is still one link away, with its own top bar.

## PREFERENCES (top bar tab, operator mode)

An overlay over FLY / PLAN. Every section is visible to the operator; sections marked **ENGINEER** are locked
(click the padlock for the PIN) and the host refuses their changes in operator mode.
- UNITS (moved here from MAP LAYERS): altitude, speed, distance; vehicle trail length (5–60 min). Kept on this PC.
- VOICE: speaks new alerts (warnings only, or warnings and cautions) and repeats "terrain" every 8 s during a
  terrain warning. Uses the Windows voices through the web view (offline); voices marked ONLINE send the text to a
  cloud service. A Greek voice needs the Windows Greek speech pack. Kept on this PC.
- VEHICLES ON THE MAP: course line (ground track, 30 s–5 min of travel), line to the target waypoint, turn radius
  circle while banking, fade the vehicles that are not selected. Kept on this PC.
- ADS-B TRAFFIC: Mission Planner's ADS-B client: a local receiver (dump1090/readsb, SBS on 30003; offline) or an
  http(s) API (online). Aircraft drawn with callsign and altitude; threat level colours them.
- CONNECTION (engineer): read the mission on connect, parameters in the background, reset on USB connect, slow computer.
- LOGS: the telemetry log folder, Open folder.
- MAP TILES: ServerAndCache / CacheOnly (offline) / ServerOnly, Mission Planner's own mapCache setting.
- CAMERA (engineer): field of view, "real figures" flag, footprint range.
- TERRAIN WARNING (engineer): on/off, look-ahead, warning time, caution clearance.
- LINK & TELEMETRY (engineer): GCS MAVLink id; stream rates (attitude, position, status, RC, sensors), sent to
  every vehicle on every link and kept in Mission Planner's settings.
Camera and terrain figures go to `Documents\Mission Planner\opsgcs-prefs.json` (survives a new build) and are
applied over opsgcs.json at start.

Engineer screens (PARAMETERS, SIM) stay in the top bar in operator mode with a padlock. The role in the top bar is a
sign, not a button: every padlock asks for the PIN in an HCDI-style dialog on the page (the host checks it) and then
carries on with what was clicked. Five wrong PINs lock the prompt for 60 s. Engineer mode locks again after
`EngineerRelockMin` (opsgcs.json, default 10) minutes without mouse or keyboard input; Ctrl+Shift+E locks at once.
SIM opens on PLAN, from any screen.

## ROI (PLAN → ZONES → + ROI)

- Points of interest are a shared zone kind (`roi`, shape `point`), kept in zones.json with the threats and units.
- Every DO_SET_ROI added to a mission (XY **+ Target**, PLAN add) also lands in ZONES · ROI, unless one is within 10 m;
  it joins the same undo step. Moving or deleting the mission item afterwards does not move or delete the ROI.
- An ROI's editor: name, position, notes; **Make threat** (pick a threat type: the name and position stay, the type's
  notional range and heights apply); **Add to mission as ROI**. ROIs within sensor range are listed under TARGET on FLY.

## Camera footprint (FLY)

- After CAMERA (point camera) or ORBIT with the camera on the centre is accepted, the selected vehicle's camera view
  is drawn in lime: the terrain viewshed from the vehicle cut to a cone of the camera's field of view around the line
  to the point (ground hidden by terrain inside the cone keeps the dark hatch). Recomputed when the vehicle moves 60 m.
  CAMERA FREE clears it.
- `opsgcs.json` → `Camera`: `FovDeg` (default **60**, a stand-in until the real camera specs are entered; the legend
  says "(default)" until `SpecsEntered` is true), `MaxRangeM` (15 km), `RecomputeMoveM`.

## Terrain warning (FLY)

Every 2 s, for each armed aircraft, the present course, ground speed and climb rate are projected 30 s ahead over SRTM:
- projected ground contact within 15 s → **WARNING** (blinking red banner + alert); later in the 30 s → CAUTION;
- clearance under 30 m now or on the projection → CAUTION;
- an aircraft that was airborne in the last minute and is now stopped at ground level, not in a landing mode and not
  able to hover → **Possible ground impact** (must hold for two checks).
Landing modes (LAND, QLAND, QRTL) get no projection warnings; rovers and boats none at all. `opsgcs.json` →
`Terrain`: `Enabled`, `LookaheadSec`, `WarnSec`, `ClearanceM`, `GroundM`, `AirborneM`. SRTM is about 30 m: treat
the figures as a guide.

## Build

Building needs Windows. Push to any `opsgcs/**` branch: the **OpsGCS Windows Build** workflow builds `MissionPlanner.sln`,
runs the OpsGCS tests and uploads `OpsGCS-<sha>.zip`. Push a tag `ops-vX.Y.Z` to publish a pre-release.

To build locally, use VS 2022 with `vs2022.vsconfig`. Run `git submodule update --init` first, then
`msbuild -restore -p:Configuration=Release MissionPlanner.sln`.

## Keeping up with upstream

```bash
git remote add upstream https://github.com/ArduPilot/MissionPlanner.git
git fetch upstream
git merge upstream/master     # conflicts are limited to MainV2.cs, MissionPlanner.csproj, app.config and the workflows
```

## Licence

Mission Planner is GPL-3.0, so this fork is GPL-3.0 too. If binaries go to anyone outside your organisation
(for example an industry partner or another nation), the matching source must go with them or be offered to them.
Internal MoD use creates no distribution obligation.

Vendored web components (offline, no CDN): Leaflet (BSD-2), leaflet-rotate 0.6.2 (GPL-3.0,
`Web/vendor/leaflet-rotate/LICENSE`; map bearing for vehicle up), milsymbol (MIT, `Web/vendor/milsymbol/LICENSE`),
Inter and JetBrains Mono (OFL).

Map orientation (FLY map tools, under FLW): **N** = north up; **HDG** = vehicle up, the map turns so the selected
vehicle's heading points up and follow turns on. The needle on the button points to north. PLAN is always north up;
the choice is remembered. Vector layers (tiles, routes, zones, grid lines) turn with the map; markers and labels stay
level, and heading arrows and wind barbs are drawn at heading + map bearing. Custom panes: `Ops.vectorPane(name)` for
vectors, `Ops.uprightPane(name)` for markers (a vector in a plain `map.createPane` pane would not turn).
The EGSA87 / GGRS87 grid is drawn in orange (#FF8A1F).
