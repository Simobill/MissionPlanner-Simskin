# HCDI GCS: controls review (14 Dec 2026)

Review of every control for ease of use, done on build `91efd4e` in demo mode at 1920×1080 and 1366×768. Severity:
S1 can cause a wrong or missed command in flight · S2 error-prone · S3 slows the operator · S4 polish. *Verify* = seen
with demo data; confirm on SITL before fixing. The full per-tab review is the Claude doc "HCDI GCS controls review".

## Bugs

| ID | Sev | Where | Bug | Status |
|---|---|---|---|---|
| B1 | S1 | FLY mode bar | At 1366×768 the bar is wider than the map: LAND ALL off-screen, HOLD ALL clipped. | **Open** |
| B2 | S1 | FLY right-click | "Go to here" sent GO TO without the terrain mask. | Fixed (menu removed, cb44dfd) |
| B3 | S1 | FLY ACTIONS | "Change mode…" on copter MR-2 listed plane/QuadPlane modes. Host sends the active link's list. | Open, *verify* |
| B4 | S2 | FLY mode bar | CONTINUE, GO TO, RETURN, LAND HERE enabled on a disarmed grounded vehicle with no mission. | Open, *verify* host `verbs[].ok` |
| B5 | S2 | FLY right rail, PLAN checks | At 768 px height, content below the fold with no scroll cue. | Partly fixed (ALERTS moved to the bottom tabs); PLAN lock line still below the fold |
| B6 | S2 | PLAN ZONES | Zone editor fly-out stays open across tab changes. | Fixed (closes on MISSION/ZONES and FLY/PLAN changes); confirm on the laptop |
| B7 | S2 | FLY ACTIONS | Esc does not close "Change mode…". | Fixed 18 Dec |
| B8 | S2 | FLY fleet card | Task chip "MANUAL · LOITER" while mode STABILIZE. | Open, *verify* |
| B9 | S2 | FLY timeline | FW-1's profile kept when MR-2 (no mission) selected. | Open, *verify* |
| B10 | S3 | FLY, PLAN | Threat banner draws over the Missions and Link Manager pop-overs. | Fixed (pop-overs at z 1500 over the banner; seen 18 Dec in demo) |
| B11 | S3 | FLY fleet rail | First card covered the "ALL" group chip. | Fixed (cb44dfd) |
| B12 | S3 | MAP LAYERS | Stray "Map layers and legend" text behind the title. | Fixed 18 Dec (hover label hidden while open; the open panel also sits over the mode bar) |
| B13 | S4 | PLAN checks | Fix button text overflowed its border. | Fixed (cb44dfd) |
| B14 | S4 | FLY map | FIT ignores the mode bar. | Fixed 18 Dec (bottom padding from the mode bar) |
| B15 | S4 | MAP LAYERS | "1 threats", zero counts. | Fixed 18 Dec |
| B16 | S4 | PREFERENCES | COMMANDS help named HOLD HERE. | Fixed (cb44dfd) |
| B17 | S4 | PREFERENCES | Voice controls stay active when "Speak alerts" is off; Test voice with no voices. | Fixed 18 Dec |

## Operational priorities

| ID | Sev | Where | Problem | Proposed fix | Status |
|---|---|---|---|---|---|
| O1 | S1 | LINK MANAGER | Close and DISCONNECT act at once, even on the link carrying airborne vehicles; DISCONNECT is green. | Hold-to-confirm listing every airborne vehicle on the link; neutral or red styling. | Done 18 Dec |
| O2 | S1 | FLY | Four confirmation models (hold on button, modal hold, map hold, two-stage). | Hold on the control with target and command in a pop-over; two-stage only for LAND ALL. | Open |
| O3 | S1 | PLAN checks | Into-terrain legs are engineer-overridable. | Make terrain penetration blocking (grouping and red styling done 15 Dec; override rule unchanged). | Done 18 Dec: into-terrain legs are BLOCKING, no override |
| O4 | S1 | FLY mode bar | LAND ALL next to LAND HERE at the same size. | Separate corner group, solid red, ≥ 24 px clear. | Open |
| O5 | S1 | FLY, PLAN | Under 1600 px the rails and profile leave a small map. | Rails collapse to icon width; profile to its header. | Open |
| O6 | S2 | FLY alerts | Threat exposure is a banner outside ALERTS; no acknowledge. | Partly done (ALERTS tab with unseen badge). Route threats through ALERTS; ack per alert. | Open |
| O7 | S2 | PLAN | Write target follows the FLY selection. | Tie the target to the draft. | Open |
| O8 | S2 | FLY ACTIONS | "Change mode…" duplicates the mode bar in raw firmware names. | Engineer-only. | Open |
| O9 | S2 | All | A disabled control's reason is only in a tooltip. | Reason in the sub-label. | Open |
| O10 | S2 | All | Esc, outside clicks and tab changes close different things. | One overlay stack. | Open |

## Decided 14 Dec (built on cb44dfd)

| ID | Change |
|---|---|
| D1 | FLY top health strip removed; each fleet card has a drop-down with full health and vehicle data; the selected card opens by itself. |
| D2 | Right-click map menu removed; map points only through the hold with the terrain mask. |
| D3 | Terrain WARNING → alert and automatic ORBIT (max-bank radius, clear side) or HOLD after a cancellable 5 s countdown; engineer enables per sysid. |
| D4 | Endurance off limits → X on the route, rest painted red, point of no return, vehicle ring, card END figure, alert. FLY live battery draw; PLAN FLEET role. |
| D5 | ETA hover on every waypoint (FLY from now, PLAN from takeoff). |
| D6 | Bottom panel tabs TERRAIN, ALERTS (moved from the right rail), LIVE DATA (all live values, like stock Status). Pinning values to the card: not built yet. |
| D7 | PLAN checks grouped into GENERAL, TAKEOFF, CRUISE, LANDING. |
