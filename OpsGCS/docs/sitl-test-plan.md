# HCDI GCS: SITL test plan for the next release

Run on Windows with the CI build of `opsgcs/main`. Pass every block, then tag `ops-v0.3` (release rule, 29 Nov).
Record failures as issues with the build sha.

## Setup
- SITL from the web SIM tab (PIN), or `sim_vehicle.py -I0..2` on Linux/WSL: ArduPlane (sysid 1), QuadPlane (2),
  ArduCopter (3), each on its own UDP port with a unique `SYSID_THISMAV`. Join them in LINK MANAGER.
- Set `BATT_CAPACITY` on each. In FLEET give each role `cruiseMs`, `enduranceMin`, `reservePct`.
- PREFERENCES → TERRAIN WARNING: automatic escape for sysids `1,3`, countdown 5 s.

## 1. Links and fleet
- [ ] UDP listen, TCP client and serial (if a radio is present) connect without Mission Planner pop-ups.
- [ ] All three vehicles appear; card drop-down shows battery A/mAh, GPS, EKF, vibration, link age.
- [ ] Selecting a vehicle opens its card; the chevron folds it.
- [ ] Closing the selected vehicle's link moves the selection; one `.tlog` per link.

## 2. PLAN read and write (release blocker)
- [ ] Read a mission from each vehicle; edit; write; read back identical (items, frames, home).
- [ ] Checks group by phase; an into-terrain leg shows red; fixes work; engineer override works.
- [ ] Endurance check: a route longer than the role allows shows the X, red route and an ENGINEER OVERRIDE item.
- [ ] ETA hover on every item.

## 3. FLY actions and verbs
- [ ] ARM/DISARM (disarm refused airborne), TAKEOFF (copter), SPEED, ALT, WP SET, ORBIT R, RTL ALT.
- [ ] Command panel: START / CONTINUE, LOITER, RETURN, LAND (two-stage), HOLD, ORBIT AT, LOOK AT, LAND AT, RESTART on one vehicle and on a selection. Disabled verbs on a grounded, disarmed vehicle (bug B4).
- [ ] MODES lists the selected vehicle's own modes (bug B3), each once; hold 1.5 s sends it, a short press does nothing.
- [ ] From RTL: AUTO rejoins the mission and LOITER stops the return (plain modes, the verbs are not valid there).
- [ ] ENGINEER OVERRIDE: asks for the PIN; FORCE ARM / FORCE DISARM; the tick clears after one command and on a new selection.
- [ ] SET rows: NOW follows the vehicle; after SET, ORBIT R and RTL ALT show the new value.
- [ ] Fleet strip: hover opens the full data on any card, moving off closes it; more vehicles than fit scroll sideways.
- [ ] Engineer idle lock: unlock, leave the PC untouched past `EngineerRelockMin` (set 1 in opsgcs.json), then resize the window: OPERATOR shows, no error box.
- [ ] No right-click menu on the FLY map.

## 4. Terrain escape
- [ ] Fly the plane at low altitude towards rising SRTM terrain: CAUTION, then WARNING with the 5 s countdown.
- [ ] CANCEL keeps control and logs it; the warning stays.
- [ ] Without cancel: ORBIT on the clear side at about 1.2·V²/(g·tan φmax); alert names radius and bank.
- [ ] Copter: BRAKE then LOITER. A boxed-in plane (no clear circle): LOITER with "climb now".

## 5. Endurance in flight
- [ ] END figure on each card counts down plausibly against `BATT_CAPACITY` and current.
- [ ] Shorten `BATT_CAPACITY` in SITL: X and red route appear on the active route, vehicle ring turns red, alert after 3 s.

## 6. Bottom tabs
- [ ] TERRAIN profile as before; ALERTS badge counts unseen warnings and clears on viewing.
- [ ] LIVE DATA lists the selected vehicle's values at 2 Hz; search filters; the stream stops when the tab closes or
      the panel folds.

## 7. Survey (PLAN → Survey)
- [ ] Copter, 4 lanes by distance: write, fly; photos (CAMERA_FEEDBACK or the camera count) only along the lanes.
- [ ] Plane with lanes to skip: the turn joins the next lane before the trigger starts.
- [ ] DO_DIGICAM_CONTROL survey: read the mission back; item 203 still has param 5 = 1 and each photo point fires.
- [ ] Above terrain over a hill with TERRAIN_ENABLE 1: height above ground holds.
- [ ] Save a camera; Mission Planner's `cameras.xml` keeps its other entries.

## 8. Fleet survey (SIM with 2-3 vehicles, FLEET roles set)
- [ ] Set real `enduranceMin`, `reservePct` and a survey camera per role first: the starter figures are notional.
- [ ] Whole fleet: shares, altitudes and times look right for each vehicle; write each; read one back and compare.
- [ ] FLY: select them all, START. Order and interval as in the plan; watch the distance between neighbours at the seams.
- [ ] Compare the flown time of each with the planned one (the check allows 5 % drift).
- [ ] Switch vehicle in PLAN while a write runs: the draft on screen must not change until it ends.

## 9. Inside WebView2
- [ ] Survey: KML as the area; drag a corner; the angle slider updates the preview.
- [ ] KML/KMZ dialog and drag-drop; mission file open/save; QGC WPL download.
- [ ] 1366×768 and 125 % scaling: note what clips (bug B1).

## 10. Landing blocks (17 Dec; SIM: ArduPlane, QuadPlane, ArduCopter, Rover)
- [ ] PLAN → Landing on each airframe: write, read back, compare; fly the mission to the end. Plane: watch the
      LOITER_TO_ALT exit on the tangent, final aligned before the final WP, flare at LAND_FLARE_ALT.
- [ ] Plane go-around: DO_GO_AROUND during the final → climbs to the abort altitude, flies the block again.
- [ ] Two alternates (plane, RTL_AUTOLAND 2): RTL near each one → it flies that block, not the home one.
- [ ] Copter: Auto RTL near an alternate pad → flies that block; QuadPlane: VTOL_LAND entry into the wind, slows, lands.
- [ ] FLY LAND on a plane whose mission has no DO_LAND_START: block added after the last item, DO_LAND_START taken,
      lands. Repeat with a hill under the pattern (SIM home beside terrain): another heading or refusal, never a block into terrain.
- [ ] LAND on that plane and a copter selected together: the plane gets its block, the copter lands where it is.

## 11. New start, fleet write, LOITER, gimbal survey (17 Dec)
- [ ] Draw a no-fly zone and a fence, write, close the program, start it: no zones, FLY first, panels at their defaults;
      ZONES offers the last session's zones and brings them back.
- [ ] SIM: write a mission with a fence, STOP, START without Wipe: no fence or mission on the vehicle (FENCE_ENABLE 0), console says so.
- [ ] PARAMETERS: change one outside the old list (e.g. WP_LOITER_RAD) and read it back.
- [ ] Fleet survey with WP_LOITER_RAD 300: the landing passes its check; "Set them on the whole fleet plan" sets RTL_AUTOLAND 2.
- [ ] Write all to 2-4 vehicles; read one back and compare. Cut one link during the write: the others still get theirs.
- [ ] LOITER from MISSION, RETURN and ORBIT AT on a plane, a copter and a hovering QuadPlane; CONTINUE rejoins the mission.
- [ ] LAND on two planes without a landing in their missions: both get a block, one after the other.
- [ ] Gimbal survey with a simulated mount (MNT1_TYPE 1): the pitch goes to the angle at the first item.
