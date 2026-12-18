/* OpsGCS PLAN screen. The page edits a draft mission; Mission Planner supplies terrain profiles
   (planProfile) and does the MAVLink transfer (planGet / planWrite). Write stays locked until
   every check passes, and the write itself is a hold-to-confirm that names the vehicle. */
(function () {
  'use strict';
  var U = window.Ops.u;
  var Ops = window.Ops;
  if (!Ops) return;
  var $ = Ops.$, esc = Ops.esc, map = Ops.map, send = Ops.send, setHtml = Ops.setHtml;

  // ---------------------------------------------------------------- command catalogue (ArduPilot)
  // pos: 'req' needs a position, 'opt' may have one, 'none' never; alt: carries an altitude
  var CMDS = {
    16: { n: 'WAYPOINT', pos: 'req', alt: true, ps: { 1: 'Hold s' } },
    82: { n: 'SPLINE_WAYPOINT', pos: 'req', alt: true, ps: { 1: 'Hold s' } },
    17: { n: 'LOITER_UNLIM', pos: 'req', alt: true, ps: { 3: 'Radius m' } },
    18: { n: 'LOITER_TURNS', pos: 'req', alt: true, ps: { 1: 'Turns', 3: 'Radius m' } },
    19: { n: 'LOITER_TIME', pos: 'req', alt: true, ps: { 1: 'Time s', 3: 'Radius m' } },
    31: { n: 'LOITER_TO_ALT', pos: 'req', alt: true, ps: { 2: 'Radius m', 4: 'Leave on tangent (1)' } },
    22: { n: 'TAKEOFF', pos: 'opt', alt: true, ps: { 1: 'Pitch ° (plane)' } },
    84: { n: 'VTOL_TAKEOFF', pos: 'opt', alt: true, ps: {} },
    21: { n: 'LAND', pos: 'opt', alt: false, ps: { 1: 'Abort alt m (plane)', 2: 'Precision land (copter 1)' } },
    85: { n: 'VTOL_LAND', pos: 'req', alt: false, ps: {} },
    20: { n: 'RETURN_TO_LAUNCH', pos: 'none', alt: false, ps: {} },
    93: { n: 'DELAY', pos: 'none', alt: false, ps: { 1: 'Seconds' } },
    177: { n: 'DO_JUMP', pos: 'none', alt: false, ps: { 1: 'To item #', 2: 'Repeat' } },
    178: { n: 'DO_CHANGE_SPEED', pos: 'none', alt: false, ps: { 1: 'Type 0 air 1 gnd', 2: 'Speed m/s', 3: 'Throttle % (-1 keep)' } },
    206: { n: 'DO_SET_CAM_TRIGG_DIST', pos: 'none', alt: false, ps: { 1: 'Distance m', 3: 'Trigger once (1)' } },
    183: { n: 'DO_SET_SERVO', pos: 'none', alt: false, ps: { 1: 'Servo', 2: 'PWM' } },
    184: { n: 'DO_REPEAT_SERVO', pos: 'none', alt: false, ps: { 1: 'Servo', 2: 'PWM', 3: 'Count', 4: 'Cycle s' } },
    203: { n: 'DO_DIGICAM_CONTROL', pos: 'none', alt: false, ps: { 1: 'Session (1 on)' } },
    115: { n: 'CONDITION_YAW', pos: 'none', alt: false, ps: { 1: 'Heading °', 2: 'Rate °/s', 3: 'Dir 1 cw -1 ccw', 4: 'Relative (1)' } },
    201: { n: 'DO_SET_ROI', pos: 'req', alt: true, ps: {} },
    189: { n: 'DO_LAND_START', pos: 'opt', alt: false, ps: {} }
  };
  CMDS[205] = { n: 'DO_MOUNT_CONTROL', pos: 'none', alt: false, ps: { 1: 'Pitch ° (-90 down)', 2: 'Roll °', 3: 'Yaw ° from nose' } };
  var ORDER = [16, 82, 17, 18, 19, 31, 22, 84, 21, 85, 20, 189, 93, 177, 178, 206, 203, 183, 184, 115, 201];
  var FRAMES = { REL: 3, AGL: 10, AMSL: 0 };
  var FRAME_SHORT = { 0: 'AMSL', 3: 'REL', 10: 'AGL' };
  var FLOWN = { 16: 1, 82: 1, 17: 1, 18: 1, 19: 1, 31: 1, 22: 1, 84: 1, 21: 1, 85: 1 };
  function cmdOf(c) { return CMDS[c] || { n: 'CMD ' + c, pos: 'opt', alt: true, ps: { 1: 'Param 1', 2: 'Param 2', 3: 'Param 3', 4: 'Param 4' } }; }
  // a command without a position may still use the lat field (DO_DIGICAM_CONTROL: the shutter is param 5)
  function hasPos(it) { return !(CMDS[it.cmd] && CMDS[it.cmd].pos === 'none') && (Math.abs(it.lat) > 1e-7 || Math.abs(it.lon) > 1e-7); }
  function flownPos(it) { return FLOWN[it.cmd] && hasPos(it); }

  // ---------------------------------------------------------------- draft state
  var P = {
    name: 'Untitled mission', items: [], home: null, sel: -1, homeSel: false,
    rev: 0, prof: null, profRev: -1, reqId: 0, reqRev: {}, timer: null,
    baseline: null, baselineFrom: '', busy: null, addMode: false, undo: [], loadedOnce: false,
    defaults: { minClearance: 60, defaultAlt: 120, defaultFrame: 'REL' },
    los: { on: true, every: '1', mast: 2, mhz: 900, fresnel: true },
    fp: null, slot: null, sep: null, sepRev: -1,   // fleet plan: one draft per vehicle, P.items being the selected one's (slot)
    surveys: {}, svEdit: null   // survey areas by id (survey.js); the items each one made carry its id in .sv
  };
  var CTX = null;               // the vehicle whose draft is being checked while another one is on screen (withDraft)
  function act() { return CTX || Ops.active(); }
  var MAX_ITEMS = 718;          // PlanCodec.MaxItems: ArduPilot's largest mission storage
  try { var ls = JSON.parse(Ops.store('opsgcs.plan.los') || 'null'); if (ls) for (var lk in ls) P.los[lk] = ls[lk]; } catch (e) { /* defaults */ }
  P.los.on = false; // map layers start off; the antenna settings are remembered

  function sig() { return sigOf(P.items, P.home); }
  function sigOf(items, home) {
    var r = function (n) { return Math.round((n || 0) * 1e6) / 1e6; };
    return JSON.stringify({ h: home ? [r(home.lat), r(home.lon)] : null,
      i: items.map(function (it) { return [it.cmd, it.frame, r(it.lat), r(it.lon), r(it.alt), r(it.p1), r(it.p2), r(it.p3), r(it.p4)]; }) });
  }
  function save() {
    if (P.fp) stash();
    Ops.store('opsgcs.plan', JSON.stringify({ fp: P.fp ? fpOut() : undefined, slot: P.slot || undefined, name: P.name, items: P.items, home: P.home, surveys: P.surveys, baseline: P.baseline, baselineFrom: P.baselineFrom, repoId: P.repoId, savedSig: P.savedSig,
      fence: Ops.zones ? Ops.zones.fenceGet() : [] }));
  }
  // The planner starts empty every time. The previous session's draft is kept aside so the mission
  // library can bring it back; nothing is seeded from the vehicle until the operator presses Read.
  function startEmpty() {
    try {
      var d = JSON.parse(Ops.store('opsgcs.plan') || 'null');
      if (d && Array.isArray(d.items) && (d.items.length || d.fp || d.home || (d.fence && d.fence.length))) {
        d.keptUtc = new Date().toISOString();
        Ops.store('opsgcs.plan.last', JSON.stringify(d));
      }
    } catch (e) { /* ignore a damaged draft */ }
    Ops.store('opsgcs.plan', '');
    P.loadedOnce = true;
  }
  function lastSession() {
    try { var d = JSON.parse(Ops.store('opsgcs.plan.last') || 'null'); return d && Array.isArray(d.items) ? d : null; } catch (e) { return null; }
  }
  function restoreLast() {
    var d = lastSession();
    if (!d) return;
    pushUndo(true);
    P.fp = d.fp || null; P.slot = P.fp ? d.slot : null; P.sep = null;
    P.name = d.name || 'Untitled mission'; P.items = d.items.map(normItem); P.home = d.home || null; P.surveys = d.surveys || {};
    P.baseline = d.baseline || null; P.baselineFrom = d.baselineFrom || '';
    P.repoId = d.repoId || null; P.savedSig = d.savedSig || null;
    P.sel = -1; P.homeSel = false;
    if (Ops.zones) Ops.zones.fenceSet(d.fence || []);
    changed();
    if (Ops.planFit) Ops.planFit();
    Ops.toast('Last session restored: ' + P.name + '. Ctrl+Z undoes it.');
  }
  function normItem(it) {
    return { cmd: +it.cmd || 16, frame: it.frame == null ? 3 : +it.frame, lat: +it.lat || 0, lon: +it.lon || 0, alt: +it.alt || 0,
      p1: +it.p1 || 0, p2: +it.p2 || 0, p3: +it.p3 || 0, p4: +it.p4 || 0, note: it.note ? String(it.note) : undefined, sv: it.sv || undefined, lb: it.lb || undefined };
  }

  function snapshot(whole) {
    return JSON.stringify({ whole: whole ? { fp: P.fp ? fpOut() : null, slot: P.slot } : undefined, items: P.items, home: P.home, sel: P.sel, name: P.name, surveys: P.surveys,
      fence: Ops.zones ? Ops.zones.fenceGet() : null, shared: Ops.zones ? Ops.zones.sharedGet() : null });
  }
  /** whole: the step also changes the fleet plan itself (made, dropped, replaced), not just the selected vehicle's draft. */
  function pushUndo(whole) { if (P.fp) stash(); P.undo.push(snapshot(whole === true)); if (P.undo.length > 100) P.undo.shift(); }
  function undo() {
    var s = P.undo.pop();
    if (!s) { Ops.toast('Nothing to undo'); return; }
    var d = JSON.parse(s);
    if (d.whole) { P.fp = d.whole.fp; P.slot = d.whole.slot; P.sep = null; }
    P.items = d.items; P.home = d.home; P.sel = d.sel; P.name = d.name; P.surveys = d.surveys || {}; P.homeSel = false;
    if (Ops.zones && d.fence) Ops.zones.fenceSet(d.fence);
    if (Ops.zones && d.shared) Ops.zones.sharedSet(d.shared, true);
    changed();
  }

  // ---------------------------------------------------------------- fleet plan: one draft per vehicle
  // Made by a fleet survey. The draft on screen is the selected vehicle's; the others wait in P.fp.plans and are drawn
  // in their own colour. Every check and every write stays per vehicle, and the separation check covers them together.
  function fpOut() {
    var f = { id: P.fp.id, name: P.fp.name, def: P.fp.def, plans: {} };
    Object.keys(P.fp.plans).forEach(function (k) { var p = Object.assign({}, P.fp.plans[k]); delete p.undo; delete p.pr; f.plans[k] = p; });
    return f;
  }
  function stash() {
    if (!P.fp || !P.slot) return;
    var p = P.fp.plans[P.slot] = P.fp.plans[P.slot] || {};
    p.items = P.items; p.home = P.home; p.name = P.name; p.surveys = P.surveys; p.baseline = P.baseline; p.baselineFrom = P.baselineFrom;
    p.repoId = P.repoId; p.savedSig = P.savedSig; p.undo = P.undo;
  }
  function loadSlot(key) {
    var p = P.fp.plans[key], v = ((Ops.state() || {}).vehicles || []).filter(function (x) { return x.key === key; })[0];
    P.slot = key;
    P.items = p ? p.items : []; P.home = p ? p.home : v && v.home ? { lat: v.home.lat, lon: v.home.lon, alt: v.home.alt != null ? v.home.alt : null } : null;
    P.name = p && p.name || 'Untitled mission'; P.surveys = p && p.surveys || {}; P.baseline = p && p.baseline || null; P.baselineFrom = p && p.baselineFrom || '';
    P.repoId = p && p.repoId || null; P.savedSig = p && p.savedSig || null; P.undo = p && p.undo || [];
    P.sel = -1; P.homeSel = false;
    if (Ops.flyItem) Ops.flyItem.close();
    changed(false, true);
  }
  /** The vehicles with a part in the fleet plan, in START order. */
  function parts() { return P.fp ? Object.keys(P.fp.plans).filter(function (k) { return P.fp.plans[k].part; }).sort(function (a, b) { return P.fp.plans[a].part.order - P.fp.plans[b].part.order; }) : []; }
  function inFleet() { return !!(P.fp && P.slot && P.fp.plans[P.slot] && P.fp.plans[P.slot].part); }
  /** The selected vehicle changed: put its own draft on screen. */
  function syncSlot() {
    var a = Ops.active();
    if (P.expect && (Date.now() > P.expect.until || (a && a.key === P.expect.key))) P.expect = null;
    if (!P.fp || !a || a.key === P.slot || P.busy || P.expect) return false;
    stash();
    loadSlot(a.key);
    return true;
  }
  var sepTimer = null, sepReq = 0, sepReqRev = -1;
  function requestSep() {
    clearTimeout(sepTimer);
    if (!P.fp || parts().length < 2) { P.sep = null; return; }
    sepTimer = setTimeout(function () {
      if (!P.fp) return;
      stash();
      sepReqRev = P.rev;
      var vs = (Ops.state() || {}).vehicles || [];
      send({ type: 'planFleetCheck', id: ++sepReq, gapSec: startGap(), routes: parts().map(function (k) {
        var p = P.fp.plans[k], v = vs.filter(function (x) { return x.key === k; })[0];
        return { key: k, name: v ? v.name : p.part.name, airframe: p.part.airframe, cruise: v && Ops.endu ? Ops.endu.cruiseOf(v) : p.part.cruise, home: p.home,
          items: p.items.map(function (it) { var o = Object.assign({}, it); o.sv = !!it.sv; delete o.note; return o; }) };
      }) });
    }, 260);
  }
  Ops.on('planFleetCheck', function (m) { if (m.id !== sepReq) return; P.sep = m; P.sepRev = sepReqRev; render(); });
  function startGap() { return Ops.multi ? Ops.multi.startSec : 60; }
  function partName(k) { var v = ((Ops.state() || {}).vehicles || []).filter(function (x) { return x.key === k; })[0]; return v ? v.name : P.fp.plans[k].part.name; }
  /** Separation from the rest of the fleet plan, for the vehicle on screen. Returns how many red items; -1 while waiting. */
  function fleetChecks(add) {
    if (!inFleet() || parts().length < 2) return 0;
    if (!P.sep || P.sepRev !== P.rev) { add('pending', 'Checking separation from the fleet…'); return -1; }
    if (P.sep.error) { add('fail', 'Fleet separation not checked: ' + P.sep.error, { ovr: 1 }); return 1; }
    var H = P.defaults.sepH || 150, V = P.defaults.sepV || 30, n = 0, min = U.d(H) + ' / ' + U.a(V);
    (P.sep.conflicts || []).forEach(function (c) {
      if (c.a !== P.slot && c.b !== P.slot) return;
      n++;
      add('fail', 'Too close to ' + partName(c.a === P.slot ? c.b : c.a) + ' at T+' + Ops.fmtDur(c.t) + ': ' + U.d(c.h) + ' apart and ' + U.a(c.v) + ' in height, minimum ' + min, { ovr: 1, deep: 1,
        fix: { label: 'Show on map', fn: function () { map.setView([c.lat, c.lon], Math.max(map.getZoom(), 15)); } } });
    });
    var gapOk = P.sep.gapOk;
    if (n && gapOk) add('caution', 'The vehicles start ' + startGap() + ' s apart. At ' + gapOk + ' s the fleet plan keeps its distances', {
      fix: { label: 'START ' + gapOk + ' s apart', fn: function () { Ops.setStartGap(gapOk); } } });
    if (!n) add('ok', 'Keeps ' + min + ' from the fleet plan, STARTs ' + startGap() + ' s apart');
    return n;
  }
  function fleetArrivals(add) {
    if (!inFleet() || !P.sep || P.sepRev !== P.rev || !P.sep.arrivals) return;
    var me = P.sep.arrivals.filter(function (x) { return x.key === P.slot; })[0];
    if (!me) return;
    P.sep.arrivals.forEach(function (x) {
      if (x.key === P.slot || Math.abs(x.t - me.t) >= 120) return;
      add('caution', 'Lands ' + Math.round(Math.abs(x.t - me.t)) + ' s ' + (x.t > me.t ? 'before ' : 'after ') + partName(x.key) + ': have the landing area clear, or hold one of them');
    });
  }

  // ---------------------------------------------------------------- checks of the drafts that are not on screen (17 Dec)
  // Write all needs every draft of the fleet plan checked as strictly as the one on screen. Each gets its own terrain
  // profile from the host (kept with the draft, by its content), and checks() runs on it with the draft swapped in.
  var fpProf = { id: 1000000, want: {}, timer: null };
  function profKey(p) { return sigOf(p.items, p.home) + JSON.stringify([P.los.mast, P.los.mhz, P.los.fresnel, Ops.zones ? Ops.zones.threats() : []]); }
  function requestFleetProfiles() {
    clearTimeout(fpProf.timer);
    if (!P.fp) return;
    fpProf.timer = setTimeout(function () {
      if (!P.fp) return;
      stash();
      parts().forEach(function (k) {
        var p = P.fp.plans[k], s = profKey(p);
        if (k === P.slot || !p.home || (p.pr && p.pr.sig === s && !p.pr.again)) return;
        if (!p.pr || p.pr.sig !== s) p.pr = { sig: s, n: 0 };
        p.pr.again = false;
        var id = ++fpProf.id;
        fpProf.want[k] = id;
        send({ type: 'planProfile', id: id, home: p.home, items: p.items, los: { mast: +P.los.mast || 0, mhz: +P.los.mhz || 0, fresnel: !!P.los.fresnel }, threats: Ops.zones ? Ops.zones.threats() : [] });
      });
    }, 400);
  }
  Ops.on('planProfile', function (m) {
    if (!P.fp || m.id < 1000000) return;
    var k = Object.keys(fpProf.want).filter(function (x) { return fpProf.want[x] === m.id; })[0], p = k && P.fp.plans[k];
    if (!p || !p.pr) return;
    p.pr.data = m;
    // terrain tiles still downloading: ask again, as for the draft on screen
    if ((m.pending || m.threatPending || m.terrainMissing > 0) && p.pr.n++ < 10) setTimeout(function () { if (p.pr) { p.pr.again = true; requestFleetProfiles(); } }, 3000);
    render();
  });
  function vehOfKey(k) { return ((Ops.state() || {}).vehicles || []).filter(function (x) { return x.key === k; })[0] || null; }
  /** Runs fn with vehicle k's draft in place of the one on screen; everything is put back whatever happens. */
  function withDraft(k, fn) {
    if (k === P.slot) return fn();
    var p = P.fp.plans[k], keep = { items: P.items, home: P.home, name: P.name, prof: P.prof, profRev: P.profRev, slot: P.slot, sel: P.sel }, was = CTX;
    var fresh = p.pr && p.pr.data && p.pr.sig === profKey(p);
    CTX = vehOfKey(k) || { key: k, name: p.part.name, connected: false };
    P.items = p.items; P.home = p.home; P.name = p.name; P.slot = k; P.sel = -1;
    P.prof = fresh ? p.pr.data : null; P.profRev = fresh ? P.rev : -1;
    try { return fn(); } finally { CTX = was; for (var x in keep) P[x] = keep[x]; }
  }
  function written(k) { return k === P.slot ? !!P.baseline && P.baseline === sig() : !!P.fp.plans[k].baseline && P.fp.plans[k].baseline === sigOf(P.fp.plans[k].items, P.fp.plans[k].home); }
  /** The state of every mission of the fleet plan: [{k, name, c: checks(), written}]. Worked out again only when something changed. */
  var fcSig = '', fcVal = [];
  function fleetState(cur) {
    if (!P.fp) return [];
    var st = Ops.state() || {};
    var s = JSON.stringify([P.rev, P.profRev, P.profN, P.sepRev, st.role, $('p-override').checked, !!P.busy, startGap(), parts().map(function (k) {
      var v = vehOfKey(k) || {}, p = P.fp.plans[k];
      return [k, v.connected, v.armed, v.mode, v.landing, v.terrain, v.fence, v.perf, p.pr && p.pr.data && p.pr.data.id, k !== P.slot && p.baseline, P.baseline && k === P.slot];
    })]);
    if (s === fcSig) return fcVal;
    fcSig = s;
    fcVal = parts().map(function (k) { return { k: k, name: partName(k), written: written(k), c: k === P.slot ? cur || checks() : withDraft(k, checks) }; });
    return fcVal;
  }

  /** Every edit ends here: bump the revision, persist, ask for a fresh profile, redraw. */
  function changed(keepProfile, slotOnly) {
    P.rev++;
    if (P.fp) { if (slotOnly && P.sep && P.sepRev === P.rev - 1) P.sepRev = P.rev; else requestSep(); }   // another draft on screen changes no route
    if (P.sel >= P.items.length) P.sel = P.items.length - 1;
    // a survey whose items are all gone (deleted, or another mission loaded) goes too; undo brings it back
    Object.keys(P.surveys).forEach(function (id) { if (!P.items.some(function (it) { return it.sv === id; })) delete P.surveys[id]; });
    save();
    if (!keepProfile) requestProfile();
    if (P.fp) requestFleetProfiles();
    render();
  }

  // ---------------------------------------------------------------- terrain profile from the host
  function requestProfile() {
    clearTimeout(P.timer);
    P.timer = setTimeout(function () {
      if (!P.home) { P.prof = null; P.profRev = P.rev; render(); return; }
      var id = ++P.reqId;
      P.reqRev[id] = P.rev;
      send({ type: 'planProfile', id: id, home: P.home, items: P.items, los: { mast: +P.los.mast || 0, mhz: +P.los.mhz || 0, fresnel: !!P.los.fresnel },
        threats: Ops.zones ? Ops.zones.threats() : [] });
    }, 220);
  }
  var retry = { rev: -1, n: 0, timer: null };
  Ops.on('planProfile', function (m) {
    if (m.id !== P.reqId) return; // an older request
    P.prof = m;
    P.profRev = P.reqRev[m.id];
    P.profN = (P.profN || 0) + 1;
    if (m.minClearance) P.defaults.minClearance = m.minClearance;
    // SRTM tiles download on first use: ask again until terrain is complete (up to about 30 s)
    if ((m.pending || m.threatPending || m.terrainMissing > 0) && P.profRev === P.rev) {
      if (retry.rev !== P.rev) { retry.rev = P.rev; retry.n = 0; }
      if (retry.n++ < 10) { clearTimeout(retry.timer); retry.timer = setTimeout(function () { if (retry.rev === P.rev) requestProfile(); }, 3000); }
    }
    render();
  });
  /** Home height used for planning: set explicitly, else terrain at home from the host. */
  function homeAmsl() {
    if (!P.home) return null;
    if (P.home.alt != null) return P.home.alt;
    return P.prof && P.profRev === P.rev && !P.prof.pending ? P.prof.homeAmsl : null;
  }

  // ---------------------------------------------------------------- vehicle transfer
  function target() { var v = Ops.active(); return v && v.connected ? v : null; }

  Ops.on('planData', function (m) {
    var fromVehicle = m.source === 'vehicle';
    var hadDraft = P.items.length > 0 && sig() !== P.baseline;
    if (m.defaults) applyDefaults(m.defaults);
    if (!fromVehicle && P.loadedOnce) return; // cached copy only seeds an empty planner
    if (hadDraft) pushUndo();
    P.items = (m.items || []).map(normItem);
    P.home = m.home || P.home;
    if (fromVehicle && m.fence && Ops.zones) Ops.zones.fenceSet(m.fence);
    P.sel = P.items.length ? 0 : -1;
    P.homeSel = false;
    P.loadedOnce = true;
    P.baseline = sig();
    P.baselineFrom = m.vehicle || m.key;
    changed();
    fit();
    if (hadDraft && fromVehicle) Ops.toast('Draft replaced by the mission on ' + m.vehicle + '. Ctrl+Z restores it.');
    if (fromVehicle && P.items.length) archive('read', m.vehicle, toWaypoints(), P.items.length);
    P.repoId = null; P.savedSig = null;
  });
  Ops.planParts = parts;
  Ops.planGapChanged = function () { if (P.fp) { P.sep = null; P.rev++; P.profRev = P.profRev === P.rev - 1 ? P.rev : P.profRev; requestSep(); render(); } };
  // SIM start cleared these vehicles: what was written to them is no longer there
  Ops.on('planCleared', function (m) {
    var ks = m.keys || [], a = Ops.active();
    if (P.fp) ks.forEach(function (k) { var p = P.fp.plans[k]; if (p) p.baseline = null; });
    if (P.slot ? ks.indexOf(P.slot) >= 0 : a && ks.indexOf(a.key) >= 0) P.baseline = null;
    fcSig = '';
    save(); render();
  });
  Ops.on('planProgress', function (m) { P.busy = { op: m.op, pct: m.pct, text: m.text }; renderStatus(); renderButtons(); });
  Ops.on('planResult', function (m) {
    P.busy = null;
    if (P.wq && m.op === 'write') {           // several vehicles, one after another: record, then the next one
      var job = P.wq.jobs[P.wq.i];
      if (m.ok) P.wq.ok.push(job.name); else P.wq.bad.push(job.name + ' (' + String(m.text || 'failed').replace(/^(Not written|Write failed): /, '') + ')');
      if (m.ok) job.done();
      P.wq.i++;
      setTimeout(writeNext, 400);
      return;
    }
    if (m.ok && m.op === 'write') {
      P.baseline = P.lastWriteSig; P.baselineFrom = P.lastWriteVeh; save();
      if (P.lastWriteText) archive('written', P.lastWriteVeh, P.lastWriteText, P.lastWriteItems);
    }
    Ops.toast(m.text);
    render();
  });

  function readFromVehicle() {
    var v = target();
    if (!v) { Ops.toast('Connect and select a vehicle to read its mission.'); return; }
    P.busy = { op: 'read', pct: 0, text: 'Requesting mission' };
    send({ type: 'planGet', key: v.key, fromVehicle: true });
    render();
  }

  function writeToVehicle() {
    var v = target(), c = checks();
    if (!v || !c.canWrite) return;
    var grp = P.writeGroup ? groupKeys() : null;
    if (grp && grp.length) return writeToGroup(grp, c);
    var navs = P.items.filter(flownPos), alts = navs.map(function (it) { return it.alt; });
    var frames = {};
    navs.forEach(function (it) { frames[FRAME_SHORT[it.frame] || it.frame] = 1; });
    var facts = [['Items', P.items.length + ' (' + navs.length + ' with a position)'],
      ['Route', P.prof && P.prof.totalM ? Ops.fmtDist(P.prof.totalM) : '--'],
      ['Altitude', alts.length ? U.aR(Math.min.apply(null, alts)) + '–' + U.a(Math.max.apply(null, alts)) + ' ' + Object.keys(frames).join('/') : '--'],
      ['Lowest clearance', c.lowest != null ? U.a(c.lowest) + ' above terrain' : '--', c.lowest != null && c.lowest < P.defaults.minClearance ? 'caution' : null],
      ['Vehicle now', (v.armed ? 'ARMED · ' : 'disarmed · ') + (v.mode || '?').toUpperCase(), v.armed ? 'caution' : null]];
    var fence = Ops.zones ? Ops.zones.writeFence() : null;
    if (fence) facts.push(['Fence', fence.summary, fence.clear ? 'caution' : null]);
    if (c.overridden) facts.push(['Checks', 'Failed checks overridden', 'caution']);
    var key = v.key, items = JSON.parse(JSON.stringify(P.items)), home = JSON.parse(JSON.stringify(P.home)), override = c.overridden;
    if (home.alt == null) home.alt = homeAmsl();
    var go = function (d) {
      var kicker = 'CONFIRM MISSION WRITE', note = 'Replaces the mission on this vehicle only.', hold = 'Hold to write mission';
      if (d) {
        kicker = 'CONFIRM IN-FLIGHT EDIT'; hold = 'Hold to update in flight';
        if (d.method === 'Partial') {
          facts.unshift(['In flight', 'only the changes go up: ' + d.sent + ' item' + (d.sent === 1 ? '' : 's') + ' (' + d.ranges.map(function (r) { return r[0] === r[1] ? r[0] : r[0] + '–' + r[1]; }).join(', ') + '), read back; it keeps flying AUTO']);
          if (d.resend) facts.splice(1, 0, ['Active item', 'item ' + d.newCurrent + ' itself changed: its leg starts again from where the vehicle is', 'caution']);
          note = 'The rest of the mission is not touched.';
        } else if (d.method === 'HoldAndRewrite') {
          facts.unshift(['In flight', d.why + '. It HOLDS where it is, the whole mission (' + items.length + ' items) is rewritten and read back, then it resumes AUTO at item ' + d.newCurrent, 'caution']);
          note = 'If the check fails it stays holding and you decide.';
        } else if (d.method === 'None') {
          if (!fence) { Ops.toast(v.name + ' already flies this mission: nothing to send'); return; }
          facts.unshift(['In flight', 'the mission is unchanged; only the fence goes up']);
        }
        else facts.unshift(['In flight', 'only the changed items go up; inserting or deleting items holds it while the mission is rewritten', 'caution']);
        if (d.known === false) facts.push(['First', 'its mission is read from the vehicle (not held here yet)']);
      }
      Ops.confirmHold({
        kicker: kicker, title: (d ? 'Update "' : 'Write "') + P.name + '"', veh: v.name, facts: facts, hold: hold,
        vdet: esc(v.firmware) + ' · sysid ' + esc(v.sysid) + '<br><span class="muted">' + note + '</span>',
        onConfirm: function () {
          P.lastWriteSig = sig(); P.lastWriteVeh = v.name; P.lastWriteText = toWaypoints(); P.lastWriteItems = P.items.length;
          P.busy = { op: 'write', pct: 0, text: 'Starting' };
          send({ type: 'planWrite', key: key, home: home, items: items, override: override, fence: fence ? fence.msg : null });
          render();
        }
      });
    };
    if (!inFlight(v)) return go(null);
    // the host says how it will go (it holds what the vehicle flies); without an answer in 3 s the host still decides at write time
    var id = ++DIFF.id, t = setTimeout(function () { if (DIFF.cb && DIFF.id === id) { DIFF.cb = null; go({ method: '?', known: false }); } }, 3000);
    DIFF.cb = function (d) { clearTimeout(t); go(d.ok ? d : { method: '?', known: false }); };
    send({ type: 'planDiff', id: id, key: key, home: home, items: items });
  }
  // ---------------------------------------------------------------- in-flight edits (18 Dec, host OpsGcsPlugin.MissionEdit)
  var DIFF = { id: 0, cb: null };
  Ops.on('planDiff', function (m) { if (DIFF.cb && m.id === DIFF.id) { var f = DIFF.cb; DIFF.cb = null; f(m); } });
  function inFlight(v) { return !!(v && v.armed && /^auto$/i.test(String(v.mode || '').trim())); }

  /** The same mission to every connected vehicle of a fleet group, one after another. */
  function writeToGroup(vs, c) {
    var armed = vs.filter(function (x) { return x.armed; });
    var fence = Ops.zones ? Ops.zones.writeFence() : null;
    var items = JSON.parse(JSON.stringify(P.items)), home = JSON.parse(JSON.stringify(P.home)), override = c.overridden;
    if (home.alt == null) home.alt = homeAmsl();
    var facts = [['Items', P.items.length + ''], ['Route', P.prof && P.prof.totalM ? Ops.fmtDist(P.prof.totalM) : '--'],
      ['Vehicles', vs.map(function (x) { return x.name; }).join(', ')],
      ['Armed now', armed.length ? armed.map(function (x) { return x.name; }).join(', ') : 'none', armed.length ? 'caution' : null],
      ['Order', 'one vehicle after another; a failure is reported and the rest continue']];
    if (fence) facts.push(['Fence', fence.summary, fence.clear ? 'caution' : null]);
    Ops.confirmHold({
      kicker: 'CONFIRM MISSION WRITE · ' + vs.length + ' VEHICLES', title: 'Write "' + P.name + '" to ' + vs.length, veh: vs.map(function (x) { return x.name; }).join(', '),
      facts: facts, hold: 'Hold to write to ' + vs.length + ' vehicles',
      vdet: '<span class="muted">Replaces the mission on each of them. Home in the mission is replaced by each vehicle\'s own home when it arms.</span>',
      onConfirm: function () {
        var sg = sig(), who = vs.length + ' vehicles', text = toWaypoints(), n = P.items.length, first = true;
        startQueue(vs.map(function (x) {
          return { key: x.key, name: x.name, msg: { home: home, items: items, override: override, fence: fence ? fence.msg : null }, done: function () {
            if (first) archive('written', who, text, n);
            first = false;
            P.baseline = sg; P.baselineFrom = who; save();
          } };
        }));
      }
    });
  }
  /** Why Write all is not offered now, or null. */
  function writeAllBlock(fs) {
    if (P.busy) return 'Transfer in progress.';
    var off = fs.filter(function (x) { var v = vehOfKey(x.k); return !v || !v.connected; });
    if (off.length) return 'No link to ' + off.map(function (x) { return x.name; }).join(', ') + '.';
    if (fs.some(function (x) { return x.c.pending; })) return 'Checking every mission…';
    var bad = fs.filter(function (x) { return !x.c.canWrite; });
    if (bad.length) return 'Red items on ' + bad.map(function (x) { return x.name; }).join(', ') + ': click a vehicle to see them' + (bad.some(function (x) { return x.c.hardFail; }) ? '.' : (bad[0].c.eng ? ', or tick the override on the right.' : ', or an engineer overrides them.'));
    return null;
  }
  /** Every mission of the fleet plan, each to its own vehicle, with one confirm (owner's decision, 17 Dec). */
  function writeAll() {
    if (!P.fp) return;
    stash();
    fcSig = '';
    var fs = fleetState(), why = writeAllBlock(fs);
    if (why) { Ops.toast(why, 6000); return; }
    var jobs = fs.map(function (x) {
      return withDraft(x.k, function () {
        var v = vehOfKey(x.k), fence = Ops.zones ? Ops.zones.writeFence(v) : null, home = JSON.parse(JSON.stringify(P.home)), sg = sig(), text = toWaypoints(), n = P.items.length;
        if (home.alt == null) home.alt = homeAmsl();
        return { key: x.k, name: v.name, c: x.c, armed: v.armed, mode: v.mode, n: n, len: P.prof && P.prof.totalM, fence: fence,
          msg: { home: home, items: JSON.parse(JSON.stringify(P.items)), override: x.c.overridden, fence: fence ? fence.msg : null },
          done: function () {
            archive('written', v.name, text, n);
            if (!P.fp || !P.fp.plans[x.k]) return;
            if (x.k === P.slot) { P.baseline = sg; P.baselineFrom = v.name; } else { P.fp.plans[x.k].baseline = sg; P.fp.plans[x.k].baselineFrom = v.name; }
            save();
          } };
      });
    });
    var facts = jobs.map(function (j) {
      var ca = j.c.list.filter(function (y) { return y.lvl === 'caution'; }).length;
      return [j.name, j.n + ' items · ' + (j.len ? Ops.fmtDist(j.len) : '--') + (j.c.lowest != null ? ' · lowest clearance ' + U.a(j.c.lowest) : '') + (ca ? ' · ' + ca + ' caution' + (ca > 1 ? 's' : '') : '') +
        (j.c.overridden ? ' · FAILED CHECKS OVERRIDDEN' : '') + (j.armed ? ' · ARMED, ' + (j.mode || '?').toUpperCase() : ''), j.c.overridden ? 'warning' : j.armed ? 'caution' : null];
    });
    var stray = jobs.filter(function (j) { return j.fence && j.fence.clear; }), fenced = jobs.filter(function (j) { return j.fence && !j.fence.clear; });
    if (fenced.length) facts.push(['Fence', fenced[0].fence.summary + ' · on ' + (fenced.length === jobs.length ? 'all of them' : fenced.map(function (j) { return j.name; }).join(', '))]);
    if (stray.length) facts.push(['Fence', 'none in this plan: removed and switched off on ' + stray.map(function (j) { return j.name; }).join(', '), 'caution']);
    facts.push(['Order', 'one vehicle after another; a failure is reported and the rest continue']);
    Ops.confirmHold({
      kicker: 'CONFIRM MISSION WRITE · ' + jobs.length + ' VEHICLES', title: 'Write "' + P.fp.name + '" to all ' + jobs.length, veh: jobs.map(function (j) { return j.name; }).join(', '),
      facts: facts, hold: 'Hold to write ' + jobs.length + ' missions', vdet: '<span class="muted">Each vehicle gets its own mission and replaces the one it has.</span>',
      onConfirm: function () { startQueue(jobs); }
    });
  }
  function startQueue(jobs) { P.wq = { jobs: jobs, i: 0, ok: [], bad: [] }; writeNext(); }
  function writeNext() {
    var q = P.wq;
    if (!q) return;
    if (q.i >= q.jobs.length) {
      P.wq = null;
      Ops.toast('Mission written to ' + q.ok.length + ' of ' + q.jobs.length + (q.bad.length ? ' · failed: ' + q.bad.join(', ') : ''), q.bad.length ? 9000 : 5000);
      render();
      return;
    }
    P.busy = { op: 'write', pct: 0, text: 'Writing to ' + q.jobs[q.i].name + ' (' + (q.i + 1) + '/' + q.jobs.length + ')' };
    send(Object.assign({ type: 'planWrite', key: q.jobs[q.i].key }, q.jobs[q.i].msg));
    render();
  }

  // ---------------------------------------------------------------- editing
  function defAlt() { var a = parseFloat($('p-alt').value); return isFinite(a) ? Math.round(U.aIn(a) * 100) / 100 : P.defaults.defaultAlt; }
  /** NEW ITEM ALTITUDE is kept in metres (opsgcs.plan.altm) and shown in the chosen unit. */
  function showNewAlt() {
    var m = parseFloat(Ops.store('opsgcs.plan.altm'));
    if (!isFinite(m)) m = P.defaults.defaultAlt;
    $('p-alt').value = Math.round(U.aN(m));
    $('p-alt').step = U.aL() === 'ft' ? 10 : 5;
  }
  function unitLabels() {
    [].forEach.call($('p-frame').options, function (o) { o.textContent = U.aL() + ' ' + o.dataset.t; });
    $('p-h-alt').textContent = 'ALT ' + U.aL();
    $('p-h-leg').textContent = 'LEG ' + U.dL();
  }
  function defFrame() { return FRAMES[$('p-frame').value] != null ? FRAMES[$('p-frame').value] : 3; }
  function isTakeoff(c) { return c === 22 || c === 84; }
  function hasTakeoff() { return P.items.some(function (it) { return isTakeoff(it.cmd); }); }
  /** NEW ITEM type; once the mission has a TAKEOFF, a picked TAKEOFF means WAYPOINT. */
  function pickedType() {
    var t = +($('p-type').value || 16);
    if (!CMDS[t]) t = 16;
    return isTakeoff(t) && hasTakeoff() ? 16 : t;
  }
  /** After a TAKEOFF goes in, NEW ITEM moves on to WAYPOINT. */
  function afterAdd(it) {
    if (isTakeoff(+$('p-type').value) && hasTakeoff()) { $('p-type').value = '16'; $('p-type').dispatchEvent(new Event('change')); }
  }
  /** Type for a map click: a click is a position, so position-less commands (RTL, DELAY, DO_*) fall back to WAYPOINT. */
  function newType() { var t = pickedType(); return CMDS[t].pos !== 'none' ? t : 16; }
  function newItem(cmd, lat, lon) {
    return { cmd: cmd, frame: defFrame(), lat: cmd === 203 ? 1 : lat || 0, lon: lon || 0, alt: cmdOf(cmd).alt ? defAlt() : 0, p1: cmd === 22 ? 15 : cmd === 203 ? 1 : 0, p2: 0, p3: 0, p4: 0 };
  }
  function insertAfterSel(it, noZone) {
    pushUndo();
    var at = P.sel >= 0 ? P.sel + 1 : P.items.length;
    P.items.splice(at, 0, it);
    P.sel = at; P.homeSel = false;
    // a mission ROI also joins the shared zone picture (ZONES · ROI), in the same undo step
    if (it.cmd === 201 && hasPos(it) && !noZone && Ops.zones && Ops.zones.addRoi) Ops.zones.addRoi(it.lat, it.lon);
    changed();
    afterAdd(it);
  }
  function addAt(latlng) {
    if (!P.home) {
      pushUndo();
      P.home = { lat: latlng.lat, lon: latlng.lng, alt: null };
      P.homeSel = true;
      changed();
      Ops.toast('Home set here. Keep clicking to add waypoints.');
      return;
    }
    insertAfterSel(newItem(newType(), latlng.lat, latlng.lng));
  }
  function addItem() {
    var c = map.getCenter();
    if (!P.home) { addAt(c); return; }
    var t = pickedType();
    if (CMDS[t].pos === 'none') { insertAfterSel(newItem(t, 0, 0)); return; }
    var prev = null;
    for (var i = (P.sel >= 0 ? P.sel : P.items.length - 1); i >= 0; i--) if (hasPos(P.items[i])) { prev = P.items[i]; break; }
    // place it beside the previous position so it is visible and easy to drag
    var lat = prev ? prev.lat + 0.004 : c.lat, lon = prev ? prev.lon + 0.004 : c.lng;
    insertAfterSel(newItem(newType(), lat, lon));
  }
  function delSel() {
    if (P.sel < 0) return;
    pushUndo();
    P.items.splice(P.sel, 1);
    renumberJumps(P.sel + 1, -1);
    P.sel = Math.min(P.sel, P.items.length - 1);
    changed();
  }
  function move(d) {
    var i = P.sel, j = i + d;
    if (i < 0 || j < 0 || j >= P.items.length) return;
    pushUndo();
    var t = P.items[i]; P.items[i] = P.items[j]; P.items[j] = t;
    P.sel = j;
    changed();
  }
  /** Moves item from → to (indexes); DO_JUMP targets follow the items they pointed at. */
  function moveTo(from, to) {
    if (from === to || from < 0 || to < 0 || from >= P.items.length || to >= P.items.length) return;
    pushUndo();
    var order = P.items.map(function (_, k) { return k; });
    var it = P.items.splice(from, 1)[0];
    P.items.splice(to, 0, it);
    order.splice(to, 0, order.splice(from, 1)[0]);
    var newSeq = {};                                   // old seq -> new seq
    order.forEach(function (old, k) { newSeq[old + 1] = k + 1; });
    P.items.forEach(function (x) { if (x.cmd === 177 && newSeq[x.p1]) x.p1 = newSeq[x.p1]; });
    P.sel = to; P.homeSel = false;
    changed();
  }
  /** Keeps DO_JUMP targets pointing at the same items after a delete. */
  function renumberJumps(fromSeq, delta) {
    P.items.forEach(function (it) { if (it.cmd === 177 && it.p1 > fromSeq) it.p1 += delta; });
  }
  function setMode(on) {
    if (on && Ops.survey) Ops.survey.close();              // both take map clicks
    if (on && Ops.xyOn && Ops.xyOn()) Ops.setXY(false);   // +WP and XY both take map clicks: one at a time
    P.addMode = on;
    $('p-addmode').classList.toggle('on', on);
    $('p-addmode').setAttribute('aria-pressed', on ? 'true' : 'false');
    $('app').classList.toggle('plan-adding', on);
    if (Ops.zones) Ops.zones.render();                      // zones stop taking clicks while adding
    if (on) Ops.toast(P.home ? 'Click the map to add waypoints after the selected item. Esc stops.' : 'Click the map to set home, then add waypoints. Esc stops.');
  }

  // ---------------------------------------------------------------- checks
  function checks() {
    var out = [], v = act(), st = Ops.state() || {}, minC = P.defaults.minClearance;
    // each check belongs to a phase of the flight (14 Dec): GENERAL, TAKEOFF, CRUISE, LANDING
    var phase = 'general';
    var add = function (lvl, text, extra) { var c = { lvl: lvl, text: text, phase: phase }; for (var k in extra || {}) c[k] = extra[k]; out.push(c); return c; };
    var tk0 = P.items[0] && (P.items[0].cmd === 22 || P.items[0].cmd === 84) ? 2 : 1;   // the leg into the first waypoint after TAKEOFF is the climb-out
    var lowest = null, overridable = 0, hardFail = 0, pending = false;

    if (!v || !v.connected) { add('fail', 'No connected vehicle selected', { hard: 1 }); hardFail++; }
    else if (P.fp && v.key !== P.slot) { add('fail', 'The draft on screen belongs to another vehicle of the fleet plan: switching to ' + v.name, { hard: 1 }); hardFail++; }
    else add('ok', 'Target ' + v.name + ' · ' + v.firmware);
    humsChecks(v, add);
    // 18 Dec: an in-flight write sends only the changes; an insert or delete holds the vehicle while the mission is rewritten
    if (inFlight(v)) add('caution', v.name + ' is flying AUTO: Write sends only the changed items; inserting or deleting items holds it where it is while the mission is rewritten');

    // a home height that disagrees with the ground under it makes every "above home" altitude wrong
    var ht = P.prof && P.profRev === P.rev ? P.prof.homeTerrain : null;
    if (P.home && P.home.alt != null && ht != null && Math.abs(P.home.alt - ht) > 30 && !(v && v.home && v.home.alt != null && Math.abs(v.home.alt - P.home.alt) < 1)) {
      add('caution', 'Home height ' + U.a(P.home.alt) + ' AMSL, but the ground there is ' + U.a(ht), {
        fix: { label: 'Use ground height', fn: function () { pushUndo(); P.home.alt = null; changed(); } }
      });
    }
    if (!P.home) { add('fail', 'Home position not set (click the map with +WP on)', { hard: 1 }); hardFail++; }
    else if (v && v.home) {
      var dh = dist(P.home.lat, P.home.lon, v.home.lat, v.home.lon);
      if (dh > 100) add('caution', 'Home is ' + Ops.fmtDist(dh) + ' from ' + v.name + '’s home', { fix: { label: 'Use vehicle home', fn: function () { pushUndo(); P.home = { lat: v.home.lat, lon: v.home.lon, alt: v.home.alt != null ? v.home.alt : null }; changed(); } } });
      else add('ok', 'Home set · ' + U.d(dh) + ' from vehicle home');
    } else add('ok', 'Home set');

    var navs = P.items.filter(flownPos);
    if (!navs.length) { add('fail', 'No waypoints yet', { hard: 1 }); hardFail++; }
    if (P.items.length > MAX_ITEMS) { add('fail', P.items.length + ' items: a vehicle holds at most ' + MAX_ITEMS + '. Split the survey into parts, or trigger the camera by distance', { hard: 1 }); hardFail++; }

    P.items.forEach(function (it, i) {
      var c = cmdOf(it.cmd);
      if (c.pos === 'req' && !hasPos(it)) { add('fail', 'Item ' + (i + 1) + ' ' + c.n + ' has no position', { hard: 1, seq: i + 1 }); hardFail++; }
      if (it.cmd === 177 && (it.p1 < 1 || it.p1 > P.items.length || it.p1 === i + 1)) { add('fail', 'Item ' + (i + 1) + ' DO_JUMP points at item ' + it.p1 + ', which does not exist', { hard: 1, seq: i + 1 }); hardFail++; }
    });

    var prof = P.prof;
    if (P.home && navs.length) {
      if (P.profRev !== P.rev || !prof) { add('pending', 'Checking terrain clearance…'); pending = true; }
      else if (prof.pending) { add('pending', 'Waiting: ' + prof.pending); pending = true; }
      else if (prof.error) { add('fail', 'Terrain check failed: ' + prof.error, { ovr: 1 }); overridable++; }
      else {
        var lowLegs = [], appr = approachSeqs();
        (prof.legs || []).forEach(function (l) {
          if (!l.checked || l.minClear == null) return;
          // the landing approach descends on purpose: there only going into the ground counts
          if (appr[l.to] === 'skip') return;
          // O3 (18 Dec): a leg into the ground blocks Write outright; no engineer override
          if (appr[l.to]) { if (l.minClear < 0) { add('fail', 'Landing approach leg to item ' + l.to + ' goes ' + U.a(-l.minClear) + ' into terrain: raise it or move the approach', { hard: 1, seq: l.to, phase: 'landing', deep: 1 }); hardFail++; } return; }
          if (lowest == null || l.minClear < lowest) lowest = l.minClear;
          if (l.minClear < minC) lowLegs.push(l);
        });
        lowLegs.forEach(function (l) {
          var need = Math.ceil((minC - l.minClear) / 5) * 5;
          var where = l.minClear < 0 ? 'goes ' + U.a(-l.minClear) + ' into terrain' : 'passes only ' + U.a(l.minClear) + ' above terrain';
          var into = l.minClear < 0;
          add('fail', 'Leg to item ' + l.to + ' ' + where + '; minimum is ' + U.a(minC) + '.', {
            ovr: into ? 0 : 1, hard: into ? 1 : 0, seq: l.to, phase: l.to <= tk0 ? 'takeoff' : 'cruise', deep: into ? 1 : 0,
            fix: { label: 'Raise leg by ' + U.a(need), fn: function () { raiseLeg(l.to, need); } }
          });
          if (into) hardFail++; else overridable++;
        });
        if (lowLegs.length > 1) add('fail', lowLegs.length + ' legs are too low.', {
          ovr: 1, phase: 'cruise', fix: { label: 'Raise all low legs', fn: function () { raiseAll(lowLegs); } }
        });
        if (prof.terrainMissing > 0) add('caution', 'No terrain data for part of the route: clearance there is not checked');
        phase = 'cruise';
        if (!lowLegs.length && lowest != null) add('ok', 'Terrain clearance ≥ ' + U.a(minC) + ' on cruise legs (lowest ' + U.a(lowest) + ')');
        losChecks(prof, add);
        if (prof.totalM) add('ok', 'Route ' + Ops.fmtDist(prof.totalM));
      }
    }

    phase = 'cruise';
    var fc = fleetChecks(add);
    if (fc < 0) pending = true; else overridable += fc;
    overridable += enduranceCheck(v, add);
    if (Ops.zones) overridable += Ops.zones.checks(add, { prof: P.prof && P.profRev === P.rev && !P.prof.error ? P.prof : null, home: P.home, items: P.items, flown: flownPos, vehicle: v, quiet: !!CTX });

    if (navs.length) {
      var first = P.items[0];
      var rover = v && /rover|boat/i.test(v.firmware || '');
      phase = 'takeoff';
      if (!rover && first && first.cmd !== 22 && first.cmd !== 84 && !(v && v.armed)) add('caution', 'First item is not a TAKEOFF');
      if (!rover) overridable += takeoffKind(v, add);
      phase = 'landing';
      if (!rover) overridable += landingChecks(v, add);
    }
    phase = 'takeoff';
    takeoffChecks(v, add);
    phase = 'landing';
    if (v && v.connected) landingParamCheck(v, add);
    terrainChecks(v, add);
    fleetArrivals(add);

    var eng = st.role === 'ENGINEER';
    var overridden = eng && $('p-override').checked && overridable > 0;
    var canWrite = !!(v && v.connected) && !P.busy && !pending && hardFail === 0 && (overridable === 0 || overridden);
    return { list: out, canWrite: canWrite, lowest: lowest, overridable: overridable, overridden: overridden, pending: pending, hardFail: hardFail, eng: eng };
  }

  // HUMS in PLAN is an advisory snapshot of the ArduPilot telemetry already shown on FLY.
  // It adds no write gate: the operator reviews the signals, while the normal PLAN checks decide write eligibility.
  // The figures move on every telemetry tick: they are held for 10 s (a changed finding shows at once), because each new
  // text redraws the whole list of checks and takes the focus off its buttons.
  var humsHeld = {};
  function humsChecks(v, add) {
    if (!v || !v.connected) return;
    var sig = v.hums ? [v.hums.available, (v.hums.signals || []).length].concat((v.hums.findings || []).map(function (f) { return f.key + f.level; })).join() : '';
    var held = humsHeld[v.key];
    if (!held || held.sig !== sig || Date.now() - held.t > 10000) held = humsHeld[v.key] = { sig: sig, t: Date.now(), h: v.hums };
    var h = held.h;
    if (!h || !h.available) { add('caution', 'HUMS telemetry is not available for this vehicle'); return; }
    var signals = h.signals || [], findings = h.findings || [];
    if (!signals.length) { add('caution', 'HUMS telemetry has no BATT, EKF or VIBE readings yet'); return; }
    var readings = signals.map(function (s) { return s.key + ' ' + s.value; }).join(' · ');
    var used = +h.batteryUsedMah;
    if (h.batteryUsedMah != null && isFinite(used) && used >= 1) readings += ' · ' + Math.round(used) + ' mAh used since power-up';
    // a green tick only when nothing below is amber or red (18 Dec): the readings line is information, not a pass
    add(findings.length ? 'info' : 'ok', 'HUMS snapshot: ' + readings);
    findings.forEach(function (f) {
      var clip = f.key === 'VIBE_CLIP', det = f.detail ? String(f.detail) : '';
      if (clip) det = det.replace(/\s*clipping events?$/i, '');   // "VIBE clipping 3 · X 0, Y 0, Z 3", not "clipping" twice
      add('caution', 'HUMS: ' + (clip ? 'VIBE clipping' : f.key) + ' ' + f.value + (+f.level >= 3 ? ' (red on FLY)' : '') + (det ? ' · ' + det : ''));
    });
  }

  // ---------------------------------------------------------------- endurance and ETA (14 Dec)
  // From takeoff at the cruise speed (vehicle parameter, else the FLEET role), the TAKEOFF climb added; RTL at the end
  // adds the way home. Usable time = the FLEET role's enduranceMin less its reservePct (20 % when not given).
  function planWalk() {
    if (!P.home || !Ops.endu) return null;
    var v = act(), pts = [[P.home.lat, P.home.lon]], seqs = [0], pe = primaryEnd();
    var upTo = function (i) { return pe < 0 || i <= pe; };          // alternate landings are not flown in the normal mission
    P.items.forEach(function (it, i) { if (flownPos(it) && upTo(i)) { pts.push([it.lat, it.lon]); seqs.push(i + 1); } });
    var lastIt = pe >= 0 ? P.items[pe] : P.items[P.items.length - 1];
    if (lastIt && lastIt.cmd === 20 && pts.length > 1) { pts.push([P.home.lat, P.home.lon]); seqs.push('home'); }
    if (pts.length < 2) return null;
    var sp = Ops.endu.cruiseOf(v), em = v && v.perf && v.perf.enduranceMin, rp = Ops.endu.reservePct(v);
    var usable = em > 0 ? em * 60 * (1 - rp / 100) : null;
    var tk = P.items[0], t0 = tk && (tk.cmd === 22 || tk.cmd === 84) && tk.alt > 0 ? tk.alt / (v && v.vclass === 'Plane' ? 3 : 2.5) : 0;
    // speed and time per leg: DO_CHANGE_SPEED holds until the next one, timed items add their time, and survey legs
    // get Mission Planner's 20 % allowance for the turns
    var copter = v && v.vclass === 'Copter', cur = sp, dwell = 0, legSp = [sp], legDw = [0], slow = false;
    P.items.forEach(function (it, i) {
      if (!upTo(i)) return;
      if (it.cmd === 178 && it.p2 > 0 && it.p1 < 2) { cur = it.p2; slow = true; }
      if (it.cmd === 93) dwell += Math.max(0, it.p1);
      if (!flownPos(it)) return;
      legSp.push(cur * (it.sv ? .8 : 1)); legDw.push(dwell);
      if (it.sv) slow = true;
      dwell = it.cmd === 19 || (copter && (it.cmd === 16 || it.cmd === 82)) ? Math.max(0, it.p1) : 0;
    });
    while (legSp.length < pts.length) { legSp.push(cur); legDw.push(dwell); dwell = 0; }
    var w = Ops.endu.walk(pts, sp, usable, [P.home.lat, P.home.lon], t0, { sp: legSp, dwell: legDw });
    w.mixed = slow || legDw.some(function (x) { return x > 0; });
    w.seqs = seqs; w.sp = sp; w.usable = usable; w.em = em; w.rp = rp;
    return w;
  }
  function enduranceCheck(v, add) {
    var w = planWalk();
    if (!w || !v) return 0;
    if (w.usable == null) { add('caution', 'No endurance figure for ' + v.name + ': give its FLEET role enduranceMin (and reservePct) to check the route'); return 0; }
    var txt = 'route ' + Ops.fmtDur(w.total) + ' at ' + U.s(w.sp, 0) + (w.mixed ? ' and the speeds, holds and survey turns in the mission' : '') + ', usable ' + Ops.fmtDur(w.usable) + ' (' + w.em + ' min less ' + w.rp + ' % reserve)';
    if (w.x) { add('fail', 'Endurance: ' + txt + '. The X on the map marks where the reserve is reached', { ovr: 1, deep: 1 }); return 1; }
    if (w.total > 0.8 * w.usable) add('caution', 'Endurance tight: ' + txt);
    else add('ok', 'Endurance: ' + txt);
    return 0;
  }
  /** PLAN hover label on an item: time from takeoff, distance, and how much usable endurance is left there. */
  function planEta(seq) {
    var w = planWalk();
    if (!w) return 'Item ' + seq;
    var i = w.seqs.indexOf(seq);
    if (i < 0) return 'Item ' + seq;
    var t = w.times[i];
    return '<b>Item ' + seq + '</b> · ETA T+' + Ops.fmtDur(t) + ' from takeoff · ' + Ops.fmtDist(w.dists[i]) + (w.mixed ? '' : ' at ' + U.s(w.sp, 0)) +
      (w.usable ? (t > w.usable ? ' · <span class="bad">past the battery reserve</span>' : ' · ' + Ops.fmtDur(w.usable - t) + ' to reserve') : '');
  }

  // ---------------------------------------------------------------- landing: never leave the vehicle in the air
  /**
   * Rule: the mission brings the aircraft back to the ground. Each airframe comes down its own way:
   *   Copter    LAND (straight down where the item is) or RTL (returns and lands at home).
   *   QuadPlane VTOL_LAND (transitions to hover, lands vertically), or RTL with Q_RTL_MODE ≥ 1.
   *   Plane     a landing approach: DO_LAND_START, approach waypoints into the wind, LAND; RTL lands only with
   *             RTL_AUTOLAND ≥ 1 and such an approach in the mission (otherwise it circles home for ever).
   * Red items block Write (engineer override); each has a fix that builds the missing part.
   */
  function airframe(v) {
    if (!v) return null;
    if (v.vclass === 'Copter') return 'copter';
    if (v.vclass === 'Plane') return v.landing && (v.landing.vtol || v.landing.Q_ENABLE > 0) ? 'quad' : 'fw';
    return null;
  }
  /**
   * Seq numbers (1-based) of the legs that make up a landing approach: after DO_LAND_START, up to LAND / VTOL_LAND (1),
   * for the primary and for every alternate. The leg into an alternate's first point is no leg at all (the vehicle gets
   * there only by jumping to its DO_LAND_START): 'skip'.
   */
  function approachSeqs() {
    var o = {}, li = lastNav();
    if (li < 0 || (P.items[li].cmd !== 21 && P.items[li].cmd !== 85)) return o;
    for (var i = li - 1; i >= 0; i--) { if (P.items[i].cmd === 189) { for (var k = i + 1; k <= li; k++) o[k + 1] = 1; break; } }
    var first = false;
    for (var j = li + 1; j < P.items.length; j++) {
      if (P.items[j].cmd === 189) { first = true; continue; }
      if (flownPos(P.items[j])) { o[j + 1] = first ? 'skip' : 1; first = false; }
    }
    return o;
  }
  /** Index of the item where the mission comes down (first LAND / VTOL_LAND / RTL), or -1: items after it are alternates. */
  function primaryEnd() {
    for (var k = 0; k < P.items.length; k++) if (P.items[k].cmd === 20 || P.items[k].cmd === 21 || P.items[k].cmd === 85) return k;
    return -1;
  }
  /**
   * The item where the mission comes down: the first LAND / VTOL_LAND / RTL (the vehicle never flies past it; alternate
   * landing blocks after it are reached only through DO_LAND_START), else the last flown item.
   */
  function lastNav() {
    for (var k = 0; k < P.items.length; k++) if (P.items[k].cmd === 20 || P.items[k].cmd === 21 || P.items[k].cmd === 85) return k;
    for (var i = P.items.length - 1; i >= 0; i--) if (FLOWN[P.items[i].cmd]) return i;
    return -1;
  }
  /** The airframe's landing block (landing.js / Core/LandingBlocks) at touch, landing on hdg, from the active vehicle's figures. */
  function landSeqAt(touch, hdg, af) {
    var v = act();
    af = af || airframe(v) || 'fw';
    var b = Ops.landing.build(af, { lat: touch.lat, lon: touch.lon, hdg: hdg }, Ops.landing.profileOf(v, af));
    return b.items.map(function (x) { var it = normItem(x); it.lb = 'p'; return it; });
  }
  function windHdg(v) {
    var w = v && v.windMs > 2 && v.windFrom != null ? v.windFrom : null;
    return w;
  }
  function endWith(items, replaceFrom) {
    pushUndo();
    if (replaceFrom != null) P.items.splice(replaceFrom);
    items.forEach(function (x) { P.items.push(x); });
    P.sel = P.items.length - 1; P.homeSel = false;
    changed();
  }
  function landingChecks(v, add) {
    var af = airframe(v), ovr = 0, ld = (v && v.landing) || {};
    var li = lastNav(), last = li >= 0 ? P.items[li] : null;
    var fail = function (text, fix) { add('fail', text, { ovr: 1, seq: li >= 0 ? li + 1 : null, fix: fix }); ovr++; };
    var who = af === 'copter' ? 'copter' : af === 'quad' ? 'QuadPlane' : af === 'fw' ? 'fixed-wing plane' : 'vehicle';
    // where to put a landing: home, coming in on the wind (else continuing the last leg)
    var lastPos = null;
    for (var k = P.items.length - 1; k >= 0; k--) if (flownPos(P.items[k])) { lastPos = P.items[k]; break; }
    var touch = P.home ? { lat: P.home.lat, lon: P.home.lon } : lastPos;
    var hdg = windHdg(v);
    if (hdg == null && touch && lastPos && dist(lastPos.lat, lastPos.lon, touch.lat, touch.lon) > 50) hdg = brgOf(lastPos.lat, lastPos.lon, touch.lat, touch.lon);
    if (hdg == null) hdg = 0;
    var fwFix = touch ? { label: 'Add landing approach at ' + (P.home ? 'home' : 'the last point') + ' (' + pad3(hdg) + '°' + (windHdg(v) != null ? ', into the wind' : '') + ')',
      fn: function () { endWith(landSeqAt(touch, hdg, 'fw'), last && last.cmd === 20 ? li : null); Ops.toast('Landing block added: DO_LAND_START, LOITER_TO_ALT down to the pattern, final approach, LAND, sized from this plane\'s speed and turn radius. Check the approach is clear. Ctrl+Z undoes it.', 7000); } } : null;
    var quadFix = touch ? { label: 'End with VTOL_LAND at ' + (P.home ? 'home' : 'the last point'),
      fn: function () { endWith(landSeqAt(touch, hdg, 'quad'), last && last.cmd === 20 ? li : null); Ops.toast('Landing block added: DO_LAND_START, entry into the wind, VTOL_LAND. Ctrl+Z undoes it.', 6000); } } : null;
    var copFix = { label: 'End with RTL (returns and lands at home)', fn: function () { endWith([{ cmd: 20, frame: 3, lat: 0, lon: 0, alt: 0, p1: 0, p2: 0, p3: 0, p4: 0 }]); } };
    var fixFor = af === 'fw' ? fwFix : af === 'quad' ? quadFix : copFix;

    // never ends: LOITER_UNLIM, or a DO_JUMP that repeats for ever
    P.items.forEach(function (it, i) {
      if (it.cmd === 17) { add('fail', 'Item ' + (i + 1) + ' LOITER_UNLIM circles for ever: the mission never reaches a landing', { ovr: 1, seq: i + 1, fix: { label: 'Make it LOITER_TIME 60 s', fn: function () { pushUndo(); it.cmd = 19; it.p1 = 60; changed(); } } }); ovr++; }
      if (it.cmd === 177 && it.p2 < 0) { add('fail', 'Item ' + (i + 1) + ' DO_JUMP repeats for ever: the mission never reaches a landing', { ovr: 1, seq: i + 1, fix: { label: 'Repeat 3 times', fn: function () { pushUndo(); it.p2 = 3; changed(); } } }); ovr++; }
    });

    if (!last || (last.cmd !== 20 && last.cmd !== 21 && last.cmd !== 85)) {
      fail('Never left in the air: the mission ends with ' + (last ? cmdOf(last.cmd).n : 'no flight item') + ', so the ' + who + ' stays airborne. ' +
        (af === 'fw' ? 'A plane lands along an approach: DO_LAND_START, approach waypoints into the wind, LAND.' : af === 'quad' ? 'End with VTOL_LAND (vertical landing).' : 'End with RTL or LAND.'), fixFor);
      return ovr;
    }

    var tp = last.cmd === 20 ? (P.home ? { lat: P.home.lat, lon: P.home.lon } : null) : hasPos(last) ? last : lastPos;
    if (last.cmd === 20) {
      if (af === 'copter') add('ok', 'Ends with RTL: returns and lands at home');
      else if (af === 'quad') {
        if (ld.Q_RTL_MODE >= 1) add('ok', 'Ends with RTL: returns, then lands vertically at home (Q_RTL_MODE ' + ld.Q_RTL_MODE + ')');
        else if (ld.Q_RTL_MODE != null) fail('Never left in the air: RTL on this QuadPlane circles home for ever (Q_RTL_MODE 0). End with VTOL_LAND instead, or set Q_RTL_MODE 1', quadFix);
        else add('caution', 'Ends with RTL: a QuadPlane lands only with Q_RTL_MODE ≥ 1 (parameters not loaded yet)');
      } else if (af === 'fw') {
        var hasLs = P.items.some(function (x) { return x.cmd === 189; });
        if (ld.RTL_AUTOLAND >= 1 && hasLs) add('ok', 'Ends with RTL: returns and lands on the mission approach (RTL_AUTOLAND ' + ld.RTL_AUTOLAND + ')');
        else fail('Never left in the air: RTL on a fixed-wing plane circles home for ever' + (ld.RTL_AUTOLAND >= 1 ? ' (no DO_LAND_START approach in the mission)' : ' (RTL_AUTOLAND 0)') + '. Replace it with a landing approach', fwFix);
      } else add('caution', 'Ends with RTL: copters land at home; a plane lands only with RTL_AUTOLAND and a landing approach, a QuadPlane with Q_RTL_MODE ≥ 1. Select the vehicle to check');
    } else if (last.cmd === 85) {
      if (af === 'fw') fail('VTOL_LAND needs a QuadPlane: this plane would not land. Use a landing approach', fwFix);
      else if (af === 'copter') fail('VTOL_LAND is for QuadPlanes: use LAND', { label: 'Make it LAND', fn: function () { pushUndo(); last.cmd = 21; changed(); } });
      else add('ok', 'Ends with VTOL_LAND: transitions to hover over item ' + (li + 1) + ' and lands vertically');
    } else if (last.cmd === 21) {
      if (af === 'copter') add('ok', 'Ends with LAND: straight down at item ' + (li + 1));
      else if (af === 'quad') add('caution', 'LAND on a QuadPlane is a fixed-wing (runway) landing; for a vertical landing use VTOL_LAND', { seq: li + 1, fix: { label: 'Make it VTOL_LAND', fn: function () { pushUndo(); last.cmd = 85; if (!hasPos(last) && tp) { last.lat = tp.lat; last.lon = tp.lon; } changed(); } } });
      if (af === 'fw') add('ok', 'Ends on the ground: LAND at item ' + (li + 1) + ' after the approach');
      if (af === 'fw' || !af) ovr += approachChecks(v, li, add);
      if (!af) add('ok', 'Ends with LAND at item ' + (li + 1));
    }

    // where it touches down: not in a no-fly zone or a threat's reach
    if (tp && Ops.zones && Ops.zones.pointHits) Ops.zones.pointHits(tp.lat, tp.lon).forEach(function (h) {
      add('fail', 'Touchdown is inside ' + h.what + ' "' + h.name + '"', { ovr: 1, seq: li + 1 }); ovr++;
    });
    ovr += blockOrder(v, af, li, add);
    return ovr;
  }
  /**
   * Landing order: mission, primary block, alternates. After the primary touchdown only DO_LAND_START blocks can be
   * reached (nearest to the aircraft); anything else there is never flown. Alternates: each must start with
   * DO_LAND_START, end on the ground, and not touch down in a zone; RTL_AUTOLAND 2 is what makes a plane use them.
   */
  function blockOrder(v, af, li, add) {
    var ovr = 0, ld = (v && v.landing) || {};
    var bad = Ops.landing.unreachable(P.items.map(function (x) { return x.cmd; }));
    if (bad.length) {
      add('fail', 'Item' + (bad.length > 1 ? 's ' + bad[0] + '–' + bad[bad.length - 1] : ' ' + bad[0]) + ' after the landing ' + (bad.length > 1 ? 'are' : 'is') + ' never flown: an alternate landing must start with DO_LAND_START', {
        ovr: 1, seq: bad[0], fix: { label: 'Insert DO_LAND_START before item ' + bad[0], fn: function () { pushUndo(); var a = P.items[bad[0] - 1]; P.items.splice(bad[0] - 1, 0, { cmd: 189, frame: 3, lat: a.lat, lon: a.lon, alt: 0, p1: 0, p2: 0, p3: 0, p4: 0, lb: a.lb }); renumberJumps(bad[0] - 1, 1); changed(); } }
      });
      ovr++;
    }
    var alts = [];
    for (var i = li + 1; i < P.items.length; i++) if (P.items[i].cmd === 189) alts.push(i);
    if (!alts.length) return ovr;
    alts.forEach(function (s, n) {
      var e = -1;
      for (var k = s + 1; k < P.items.length && P.items[k].cmd !== 189; k++) if (P.items[k].cmd === 21 || P.items[k].cmd === 85) { e = k; break; }
      if (e < 0) { add('fail', 'Alternate landing ' + (n + 1) + ' (from item ' + (s + 1) + ') never comes down: end it with ' + (af === 'quad' ? 'VTOL_LAND' : 'LAND'), { ovr: 1, seq: s + 1 }); ovr++; return; }
      var td = P.items[e];
      if (hasPos(td) && Ops.zones && Ops.zones.pointHits) Ops.zones.pointHits(td.lat, td.lon).forEach(function (h) { add('fail', 'Alternate landing ' + (n + 1) + ' touches down inside ' + h.what + ' "' + h.name + '"', { ovr: 1, seq: e + 1 }); ovr++; });
    });
    var how = af === 'fw' ? (ld.RTL_AUTOLAND === 2 ? 'RTL flies to the nearest one (RTL_AUTOLAND 2)' : 'set RTL_AUTOLAND 2 so RTL flies to the nearest one') :
      af === 'copter' ? 'Auto RTL, a DO_LAND_START failsafe and LAND fly to the nearest one' : 'LAND and RTL_AUTOLAND 2 fly to the nearest one';
    add(af === 'fw' && ld.RTL_AUTOLAND !== 2 ? 'caution' : 'ok', alts.length + ' alternate landing' + (alts.length > 1 ? 's' : '') + ' after the primary: ' + how, { seq: alts[0] + 1 });
    return ovr;
  }
  /** TAKEOFF vs VTOL_TAKEOFF for the airframe. */
  function takeoffKind(v, add) {
    var af = airframe(v), ovr = 0;
    P.items.forEach(function (it, i) {
      if (it.cmd === 22 && af === 'quad') add('caution', 'Item ' + (i + 1) + ' TAKEOFF on a QuadPlane is a fixed-wing (runway / catapult) take-off. For a vertical take-off use VTOL_TAKEOFF', { seq: i + 1, fix: { label: 'Make it VTOL_TAKEOFF', fn: function () { pushUndo(); it.cmd = 84; it.p1 = 0; changed(); } } });
      if (it.cmd === 84 && (af === 'fw' || af === 'copter')) {
        add('fail', 'Item ' + (i + 1) + ' VTOL_TAKEOFF is for QuadPlanes: this ' + (af === 'fw' ? 'plane' : 'copter') + ' would not take off', { ovr: 1, seq: i + 1, fix: { label: 'Make it TAKEOFF', fn: function () { pushUndo(); it.cmd = 22; it.p1 = af === 'fw' ? 15 : 0; changed(); } } });
        ovr++;
      }
      if (it.cmd === 84 && af === 'quad') add('ok', 'VTOL_TAKEOFF: climbs vertically to ' + U.a(it.alt) + ', then transitions to forward flight');
    });
    return ovr;
  }
  /** Fixed-wing approach: DO_LAND_START before it, long enough, a glide the plane can fly, into the wind. */
  function approachChecks(v, li, add) {
    var ovr = 0, land = P.items[li], ls = -1;
    for (var i = li - 1; i >= 0; i--) if (P.items[i].cmd === 189) { ls = i; break; }
    var prev = -1;
    for (var j = li - 1; j >= 0; j--) if (flownPos(P.items[j])) { prev = j; break; }
    if (ls < 0) {
      add('caution', 'No DO_LAND_START before the landing: RTL (RTL_AUTOLAND) and LAND cannot find the approach', {
        seq: li + 1, fix: prev >= 0 ? { label: 'Insert DO_LAND_START before item ' + (prev + 1), fn: function () { pushUndo(); var a = P.items[prev]; P.items.splice(prev, 0, { cmd: 189, frame: 3, lat: a.lat, lon: a.lon, alt: 0, p1: 0, p2: 0, p3: 0, p4: 0 }); renumberJumps(prev, 1); changed(); } } : null
      });
    }
    if (prev < 0 || !hasPos(land)) return ovr;
    var A = P.items[prev], d = dist(A.lat, A.lon, land.lat, land.lon);
    var r = Math.abs((v && v.landing && v.landing.WP_LOITER_RAD) || 80), need = Math.max(400, r * 4);
    // 2 %: a block built to exactly this length comes back a hair shorter after rounding
    if (d < need * .98) {
      add('fail', 'Landing approach is ' + Ops.fmtDist(d) + ' from item ' + (prev + 1) + ': too short to line up (at least ' + Ops.fmtDist(need) + ', 4 × the ' + U.a(r) + ' loiter radius)', { ovr: 1, seq: li + 1,
        fix: { label: 'Rebuild the landing for this plane', fn: function () {
          var h = brgOf(A.lat, A.lon, land.lat, land.lon);
          Ops.planLanding.put('primary', landSeqAt({ lat: land.lat, lon: land.lon }, h, 'fw'));
          Ops.toast('Landing rebuilt from ' + (v ? v.name + '\'s' : 'the plane\'s') + ' own figures, same touchdown and heading. Ctrl+Z undoes it.', 6000);
        } } });
      ovr++;
    }
    if (A.frame === land.frame || land.frame === 3) {
      var h = (A.alt || 0) - (land.alt || 0), slope = Math.atan2(h, d) * 180 / Math.PI;
      if (slope > 6) add('caution', 'Approach glide ' + slope.toFixed(1) + '° from item ' + (prev + 1) + ': steeper than 6°, the plane may overshoot or go around. Lower item ' + (prev + 1) + ' or move it back', { seq: prev + 1 });
      else if (slope < 1 && d > 200) add('caution', 'Approach glide ' + slope.toFixed(1) + '°: very flat, a long low final over the ground before the field', { seq: prev + 1 });
      else add('ok', 'Approach ' + Ops.fmtDist(d) + ' on a ' + slope.toFixed(1) + '° glide');
    }
    var crs = brgOf(A.lat, A.lon, land.lat, land.lon);
    if (v && v.windMs > 2 && v.windFrom != null) {
      var rel = (v.windFrom - crs) * Math.PI / 180, head = v.windMs * Math.cos(rel), cross = Math.abs(v.windMs * Math.sin(rel));
      var turn = { label: 'Turn the approach into the wind (' + pad3(v.windFrom) + '°)', fn: function () { rotateApproach(ls >= 0 ? ls : prev, li, v.windFrom); } };
      if (head < -1) add('caution', 'Tailwind ' + U.s(-head, 1) + ' on the approach (' + pad3(crs) + '°, wind from ' + pad3(v.windFrom) + '°): land into the wind', { seq: li + 1, fix: turn });
      else if (cross > 8) add('caution', 'Crosswind ' + U.s(cross, 1) + ' on the approach', { seq: li + 1, fix: turn });
      else add('ok', 'Approach ' + pad3(crs) + '° into the wind (headwind ' + U.s(head, 1) + ')');
    }
    return ovr;
  }
  /** Turn the approach (items from..li) round the touchdown so the plane lands heading into the wind. */
  function rotateApproach(from, li, windFrom) {
    var land = P.items[li], A = null;
    for (var j = li - 1; j >= from; j--) if (flownPos(P.items[j])) { A = P.items[j]; break; }
    if (!A) return;
    pushUndo();
    var turnBy = windFrom - brgOf(A.lat, A.lon, land.lat, land.lon);
    for (var i = from; i < li; i++) {
      var it = P.items[i];
      if (!hasPos(it)) continue;
      var b = brgOf(land.lat, land.lon, it.lat, it.lon) + turnBy, dd = dist(land.lat, land.lon, it.lat, it.lon), o = offsetLL(land.lat, land.lon, b, dd);
      it.lat = o.lat; it.lon = o.lon;
    }
    changed();
    Ops.toast('Approach turned to land on ' + pad3(windFrom) + '°. Check it is clear of terrain and zones. Ctrl+Z undoes it.', 6000);
  }

  function brgOf(a, b, c, d) {
    var r = Math.PI / 180;
    return (Math.atan2((d - b) * Math.cos((a + c) / 2 * r), c - a) / r + 360) % 360;
  }
  function pad3(n) { n = Math.round(n) % 360; return (n < 10 ? '00' : n < 100 ? '0' : '') + n; }
  function offsetLL(lat, lon, brg, m) {
    var r = Math.PI / 180;
    return { lat: lat + m * Math.cos(brg * r) / 111195, lon: lon + m * Math.sin(brg * r) / (111195 * Math.cos(lat * r)) };
  }

  /**
   * TAKEOFF: climb-out direction and the climb to the next waypoint.
   * Plane: ArduPlane climbs out on the heading it is launched on (the takeoff item's position is not flown); the
   * planned takeoff point draws that climb-out line, so it should lie toward the next waypoint. After the takeoff
   * altitude it climbs at most TECS_CLMB_MAX at cruise speed: a next waypoint higher than that gradient allows is
   * reached low (the plane counts it reached by position, not height), so the following leg starts low.
   * Copter climbs vertically, then turns toward the next waypoint and slows its horizontal speed as needed.
   */
  function takeoffChecks(v, add) {
    var ti = -1;
    P.items.some(function (it, i) { if (it.cmd === 22 || it.cmd === 84) { ti = i; return true; } return false; });
    if (ti < 0 || !P.home) return;
    var tk = P.items[ti], nx = -1;
    for (var i = ti + 1; i < P.items.length; i++) if (flownPos(P.items[i])) { nx = i; break; }
    if (nx < 0) return;
    var wp = P.items[nx], plane = v ? v.vclass === 'Plane' : true, copter = v && v.vclass === 'Copter';
    var from = hasPos(tk) && dist(P.home.lat, P.home.lon, tk.lat, tk.lon) > 20 ? tk : P.home;
    var toWp = brgOf(from.lat, from.lon, wp.lat, wp.lon), dWp = dist(from.lat, from.lon, wp.lat, wp.lon);
    var tkHdg = from === tk ? brgOf(P.home.lat, P.home.lon, tk.lat, tk.lon) : null;
    var t = (v && v.terrain) || {};

    if (plane && tk.cmd === 22) {
      var climbOut = Math.max(150, Math.min(dWp * 0.5, (tk.alt || 30) * 6));
      var put = function () {
        pushUndo();
        var o = offsetLL(P.home.lat, P.home.lon, brgOf(P.home.lat, P.home.lon, wp.lat, wp.lon), climbOut);
        tk.lat = o.lat; tk.lon = o.lon;
        changed();
        Ops.toast('TAKEOFF point put on the line to item ' + (nx + 1) + '. Launch the aircraft on ' + pad3(brgOf(P.home.lat, P.home.lon, wp.lat, wp.lon)) + '°. Ctrl+Z undoes it.', 6000);
      };
      if (tkHdg == null) {
        add('caution', 'TAKEOFF has no direction: the plane climbs out on the heading it is launched. Item ' + (nx + 1) + ' is at ' + pad3(toWp) + '°.',
          { seq: ti + 1, fix: { label: 'Take off toward item ' + (nx + 1), fn: put } });
      } else {
        var turn = ((toWp - tkHdg + 540) % 360) - 180, off = Math.abs(turn);
        if (off > 30) add('caution', 'Takeoff heading ' + pad3(tkHdg) + '° is ' + Math.round(off) + '° off item ' + (nx + 1) + ' (' + pad3(toWp) + '°): it turns ' + (turn > 0 ? 'right' : 'left') + ' ' + Math.round(off) + '° after climb-out. Change the takeoff heading?',
          { seq: ti + 1, fix: { label: 'Turn takeoff to ' + pad3(brgOf(P.home.lat, P.home.lon, wp.lat, wp.lon)) + '°', fn: put } });
        else add('ok', 'Takeoff heading ' + pad3(tkHdg) + '° lines up with item ' + (nx + 1) + ': launch on ' + pad3(tkHdg) + '°');
      }
    } else if (copter) {
      add('ok', 'Copter climbs straight up to ' + U.a(tk.alt) + ', then turns to ' + pad3(toWp) + '° for item ' + (nx + 1));
    }

    // climb from the takeoff altitude to the next waypoint
    if (!cmdOf(wp.cmd).alt || tk.frame !== wp.frame || dWp < 1) return;
    var rise = wp.alt - tk.alt;
    if (rise <= 0) return;
    var need = rise / dWp;
    if (plane) {
      var vz = t.TECS_CLMB_MAX != null ? t.TECS_CLMB_MAX : 5;
      var vx = t.AIRSPEED_CRUISE != null ? t.AIRSPEED_CRUISE : t.TRIM_ARSPD_CM != null ? t.TRIM_ARSPD_CM / 100 : 15;
      var can = vz / Math.max(5, vx), src = t.TECS_CLMB_MAX != null ? '' : ' (default figures: parameters not loaded)';
      if (need > can) {
        var short = Math.round(rise - can * dWp), newTk = Math.ceil((wp.alt - can * dWp * 0.9) / 5) * 5;
        add('caution', 'Item ' + (nx + 1) + ' is ' + U.a(rise) + ' above the takeoff altitude over ' + Ops.fmtDist(dWp) + ' (' + Math.round(need * 100) + ' % climb). At ' +
          vz + ' m/s climb and ' + Math.round(vx) + ' m/s the plane makes ' + Math.round(can * 100) + ' %: it reaches item ' + (nx + 1) + ' about ' + U.a(short) + ' low' + src, {
          seq: nx + 1,
          fix: { label: 'Take off to ' + U.a(newTk), fn: function () { pushUndo(); tk.alt = newTk; changed(); Ops.toast('TAKEOFF altitude ' + U.a(newTk) + '. Ctrl+Z undoes it.'); } }
        });
      } else add('ok', 'Climb to item ' + (nx + 1) + ': ' + Math.round(need * 100) + ' % needed, the plane makes ' + Math.round(can * 100) + ' %' + src);
    } else if (copter) {
      var up = t.WPNAV_SPEED_UP != null ? t.WPNAV_SPEED_UP / 100 : 2.5, hz = t.WPNAV_SPEED != null ? t.WPNAV_SPEED / 100 : 10;
      if (need > up / hz) add('ok', 'Climb to item ' + (nx + 1) + ' (' + Math.round(need * 100) + ' %) is steeper than ' + up + ' m/s up at ' + hz + ' m/s: the copter slows to about ' + U.s(up / need) + ' on that leg');
    }
  }

  /**
   * RTL height reference on the vehicle (from its parameters, once loaded). Plane follows terrain in RTL only with
   * TERRAIN_FOLLOW bit 0 (all modes) or bit 4 (RTL); Copter needs RTL_ALT_TYPE 1. Both need TERRAIN_ENABLE 1.
   * The fixes set one whitelisted parameter (engineer, hold-to-confirm).
   */
  function terrainChecks(v, add) {
    var t = v && v.connected && v.terrain;
    if (!t) return;
    var plane = v.vclass === 'Plane', copter = v.vclass === 'Copter';
    if (!plane && !copter) return;
    var usesTerrain = P.items.some(function (it) { return it.frame === 10 && cmdOf(it.cmd).alt; });
    if (t.TERRAIN_ENABLE === 0) {
      if (usesTerrain || plane) add('caution', v.name + ': terrain is off (TERRAIN_ENABLE 0), so above-terrain items and terrain-following RTL cannot work',
        { fix: paramFix(v, 'TERRAIN_ENABLE', 1, 'Turn terrain on') });
      return;
    }
    var rtl = plane ? (t.RTL_ALTITUDE != null ? t.RTL_ALTITUDE : t.ALT_HOLD_RTL != null ? t.ALT_HOLD_RTL / 100 : null) : (t.RTL_ALT != null ? t.RTL_ALT / 100 : null);
    var rtlTxt = rtl == null ? '' : rtl < 0 ? ' (holds its altitude)' : ' (' + U.a(rtl) + ')';
    if (plane && t.TERRAIN_FOLLOW != null) {
      var f = t.TERRAIN_FOLLOW | 0;
      if ((f & 1) || (f & 16)) add('ok', 'RTL follows terrain' + rtlTxt + ' above the ground');
      else add('caution', 'RTL flies its return height above home' + rtlTxt + ', not above terrain: TERRAIN_FOLLOW has no RTL bit',
        { fix: paramFix(v, 'TERRAIN_FOLLOW', f | 16, 'Follow terrain in RTL') });
    }
    if (copter && t.RTL_ALT_TYPE != null) {
      if (t.RTL_ALT_TYPE === 1) add('ok', 'RTL follows terrain' + rtlTxt + ' above the ground');
      else add('caution', 'RTL flies its return height above home' + rtlTxt + ', not above terrain (RTL_ALT_TYPE 0)',
        { fix: paramFix(v, 'RTL_ALT_TYPE', 1, 'Follow terrain in RTL') });
    }
  }
  /**
   * What the landing in this draft needs set on the vehicle: [[name, value, why]]. Nothing here blocks Write: the mission
   * lands without them; they make RTL and failsafes land too, and the approach be flown at a known speed.
   */
  function landingParams(v, items) {
    var af = airframe(v), l = v && v.landing, o = [];
    if (!l || !items.some(function (x) { return x.cmd === 189; })) return o;
    if (af === 'fw') {
      var alts = 0, down = false;
      items.forEach(function (x) { if (down && x.cmd === 189) alts++; if (x.cmd === 21) down = true; });
      if (l.RTL_AUTOLAND != null && (l.RTL_AUTOLAND < 1 || (alts && l.RTL_AUTOLAND !== 2))) o.push(['RTL_AUTOLAND', 2, 'RTL and failsafes fly this landing instead of circling home']);
      if (l.TECS_LAND_ARSPD != null && !(l.TECS_LAND_ARSPD > 0)) {
        var min = l.AIRSPEED_MIN || l.ARSPD_FBW_MIN || 0;
        o.push(['TECS_LAND_ARSPD', Math.round(Math.max(Ops.landing.approachSpeed(Ops.landing.profileOf(v, 'fw')), min * 1.1) * 10) / 10, 'approach speed, m/s']);
      }
    } else if (af === 'quad' && l.Q_RTL_MODE != null && l.Q_RTL_MODE < 1) o.push(['Q_RTL_MODE', 1, 'RTL lands vertically at home instead of circling']);
    return o;
  }
  /** One check and one button for them, for every vehicle of the fleet plan at once. */
  function landingParamCheck(v, add) {
    var need = landingParams(v, P.items);
    if (!need.length) return;
    var vs = (Ops.state() || {}).vehicles || [], jobs = [];
    (inFleet() ? parts() : [v.key]).forEach(function (k) {
      var x = vs.filter(function (y) { return y.key === k; })[0], its = inFleet() && k !== P.slot ? P.fp.plans[k].items : P.items;
      if (x && x.connected) landingParams(x, its).forEach(function (p) { jobs.push({ key: k, veh: x.name, name: p[0], value: p[1], why: p[2], now: x.landing[p[0]] }); });
    });
    var many = jobs.some(function (j) { return j.key !== v.key; });
    add('caution', 'This landing wants ' + need.map(function (p) { return p[0] + ' ' + p[1] + ' (' + p[2] + ')'; }).join(' and ') + ' on ' + v.name + '. The mission lands without it', {
      fix: { label: many ? 'Set them on the whole fleet plan' : 'Set ' + (need.length > 1 ? 'them' : 'it') + ' on ' + v.name, fn: function () { setLandingParams(jobs); } } });
  }
  function setLandingParams(jobs) {
    if ((Ops.state() || {}).role !== 'ENGINEER') { send({ type: 'engineer' }); return; }   // the PIN; then press it again
    var names = jobs.map(function (j) { return j.veh; }).filter(function (n, i, a) { return a.indexOf(n) === i; });
    Ops.confirmHold({
      kicker: 'CONFIRM · ENGINEER', title: 'Set ' + jobs.length + ' landing parameter' + (jobs.length > 1 ? 's' : ''), veh: names.join(', '),
      facts: jobs.map(function (j) { return [j.veh, j.name + '  ' + j.now + '  →  ' + j.value + ' · ' + j.why]; }),
      hold: 'Hold to set ' + jobs.length, vdet: '<span class="muted">Written one after the other, each confirmed by its vehicle. The mission in PLAN is not changed.</span>',
      onConfirm: function () { Ops.setParams(jobs, function () { render(); }); }
    });
  }
  Ops.planLandingParams = function (v) { return landingParams(v, P.items.some(function (x) { return x.cmd === 189; }) ? P.items : [{ cmd: 189 }]).map(function (p) { return { key: v.key, veh: v.name, name: p[0], value: p[1], why: p[2], now: v.landing[p[0]] }; }); };
  Ops.planSetLandingParams = setLandingParams;
  function paramFix(v, name, value, label) {
    return { label: label, fn: function () {
      var st = Ops.state() || {};
      if (st.role !== 'ENGINEER') { send({ type: 'engineer' }); return; }   // the PIN; then press it again
      Ops.confirmHold({
        kicker: 'CONFIRM · ENGINEER', title: 'Set ' + name + ' = ' + value, veh: v.name,
        facts: [['Parameter', name], ['New value', String(value)], ['Effect', label]],
        hold: 'Hold to set ' + name,
        vdet: esc(v.firmware) + ' · sysid ' + esc(v.sysid) + '<br><span class="muted">Written to this vehicle only.</span>',
        onConfirm: function () { Ops.setParams([{ key: v.key, name: name, value: value }]); }
      });
    } };
  }

  /** Raises both ends of a leg (never home) so the whole leg clears the minimum. */
  function raiseLeg(toSeq, by) {
    pushUndo();
    var to = toSeq - 1, from = -1;
    for (var i = to - 1; i >= 0; i--) if (flownPos(P.items[i])) { from = i; break; }
    [from, to].forEach(function (i) { if (i >= 0 && cmdOf(P.items[i].cmd).alt) P.items[i].alt = Math.round((P.items[i].alt + by) * 10) / 10; });
    P.sel = to;
    changed();
  }

  // ---------------------------------------------------------------- line of sight to home
  /** Stretches of the route where the GCS antenna cannot see the aircraft (state 0) or the Fresnel zone is cut (1). */
  function losStretches(prof, state) {
    var out = [], cur = null, pts = prof.profile || [];
    pts.forEach(function (p, i) {
      var bad = p.los != null && (state === 0 ? p.los === 0 : p.los <= 1);
      if (bad && !cur) cur = { d0: i ? pts[i - 1].d : p.d, d1: p.d, i0: Math.max(0, i - 1), i1: i };
      else if (bad) { cur.d1 = p.d; cur.i1 = i; }
      else if (cur) { out.push(cur); cur = null; }
    });
    if (cur) out.push(cur);
    return out;
  }
  function itemsAround(prof, d0, d1) {
    var a = null, b = null;
    (prof.wpMarks || []).forEach(function (w) { if (w.d <= d0 + 1) a = w; if (b == null && w.d >= d1 - 1) b = w; });
    return (a ? (a.seq ? 'item ' + a.seq : 'home') : 'start') + ' and ' + (b ? 'item ' + b.seq : 'the end');
  }
  function losChecks(prof, add) {
    var pts = prof.profile || [];
    if (!pts.length || pts[0].los == null) return; // no terrain at home yet, or not computed
    var total = pts[pts.length - 1].d || 1;
    var blocked = losStretches(prof, 0), weak = losStretches(prof, 1);
    var sum = function (l) { return l.reduce(function (s, x) { return s + (x.d1 - x.d0); }, 0); };
    var ant = prof.losAntenna || {}, what = 'antenna ' + ant.mast + ' m' + (ant.mhz ? ', ' + ant.mhz + ' MHz' : '');
    if (blocked.length) {
      var longest = blocked.slice().sort(function (a, b) { return (b.d1 - b.d0) - (a.d1 - a.d0); })[0];
      add('caution', 'No line of sight to home for ' + Ops.fmtDist(sum(blocked)) + ' (' + Math.round(sum(blocked) / total * 100) + ' % of the route, ' + blocked.length +
        (blocked.length === 1 ? ' stretch' : ' stretches') + '); longest between ' + itemsAround(prof, longest.d0, longest.d1) + '.', {
        fix: { label: 'Show on map', fn: function () { showStretch(longest); } }
      });
    }
    var weakOnly = sum(weak) - sum(blocked);
    if (P.los.fresnel && weakOnly > 1) add('caution', 'Fresnel zone obstructed for a further ' + Ops.fmtDist(weakOnly) + ': the link may fade there.');
    if (!blocked.length && weakOnly <= 1) add('ok', 'Line of sight to home along the whole route (' + what + ')');
  }
  function showStretch(s) {
    var pts = (P.prof.profile || []).slice(s.i0, s.i1 + 1).map(function (p) { return [p.lat, p.lon]; });
    if (P.home) pts.push([P.home.lat, P.home.lon]);
    if (pts.length) map.fitBounds(pts, { padding: [60, 60], maxZoom: 15 });
    if (!P.los.on) { P.los.on = true; saveLos(); }
    render();
  }
  function saveLos() { Ops.store('opsgcs.plan.los', JSON.stringify(P.los)); }

  // map: red under the route where the aircraft is hidden from home; rays from home to the route
  Ops.vectorPane('losPane').style.zIndex = 390;
  var lyrLos = L.layerGroup();
  var losSig = '';
  function renderLos() {
    var prof = P.prof && P.profRev === P.rev ? P.prof : null;
    var s = JSON.stringify([P.los, prof ? P.profN : -1, Ops.screen(), P.home]);
    if (s === losSig) return;
    losSig = s;
    lyrLos.clearLayers();
    if (!prof || !P.home || !P.los.on || Ops.screen() !== 'PLAN') return;
    var pts = prof.profile || [];
    if (!pts.length || pts[0].los == null) return;
    // the route stretches without line of sight
    [0, 1].forEach(function (state) {
      losStretches(prof, state).forEach(function (st) {
        var line = pts.slice(st.i0, st.i1 + 1).map(function (p) { return [p.lat, p.lon]; });
        L.polyline(line, { pane: 'losPane', color: '#E5484D', weight: state === 0 ? 9 : 6, opacity: state === 0 ? .6 : .35, interactive: false }).addTo(lyrLos);
      });
    });
    // rays: at waypoints, or every N km along the route
    var at = [];
    if (P.los.every === 'wp') (prof.wpMarks || []).forEach(function (w) { if (w.seq) at.push(w.d); });
    else { var step = (+P.los.every || 1) * 1000, total = pts[pts.length - 1].d; for (var d = step; d < total; d += step) at.push(d); at.push(total); }
    var j = 0;
    at.forEach(function (d) {
      while (j < pts.length - 1 && Math.abs(pts[j + 1].d - d) <= Math.abs(pts[j].d - d)) j++;
      var p = pts[j];
      if (p.los == null) return;
      var col = p.los === 2 ? '#3FB96E' : '#E5484D';
      var ray = L.polyline([[P.home.lat, P.home.lon], [p.lat, p.lon]], {
        pane: 'losPane', color: col, weight: p.los === 0 ? 2 : 1.5, opacity: p.los === 2 ? .55 : .9, dashArray: p.los === 2 ? null : '6 5'
      }).addTo(lyrLos);
      var txt = U.d(d, 1) + ' along: ' + (p.los === 2 ? 'line of sight, ' + U.a(p.losM) + ' spare' :
        p.los === 1 ? 'Fresnel zone cut by ' + U.a(-p.losM) : 'no line of sight, terrain ' + U.a(-p.losM) + ' above the line');
      ray.bindTooltip(txt, { sticky: true, className: 'ptip' + (p.los === 2 ? '' : ' bad') });
    });
  }

  /** Raises every low leg in one undo step, then lets the next profile confirm it. */
  function raiseAll(legs) {
    pushUndo();
    var minC = P.defaults.minClearance, bump = {};
    legs.forEach(function (l) {
      var need = Math.ceil((minC - l.minClear) / 5) * 5, to = l.to - 1, from = -1;
      for (var i = to - 1; i >= 0; i--) if (flownPos(P.items[i])) { from = i; break; }
      [from, to].forEach(function (i) { if (i >= 0) bump[i] = Math.max(bump[i] || 0, need); });
    });
    Object.keys(bump).forEach(function (i) { var it = P.items[+i]; if (cmdOf(it.cmd).alt) it.alt = Math.round((it.alt + bump[i]) * 10) / 10; });
    changed();
    Ops.toast('Raised ' + Object.keys(bump).length + ' items. Ctrl+Z undoes it.');
  }

  function dist(a, b, c, d) {
    var R = 6371000, r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r;
    return Math.sqrt(x * x + y * y) * R;
  }

  // ---------------------------------------------------------------- render
  var lyr = L.layerGroup();
  function render() {
    if (Ops.screen() !== 'PLAN') return;
    var c = checks();
    renderToolbar();
    renderFleet(c);
    renderList(c);
    renderChecks(c);
    renderEditor();
    renderMap(c);
    renderLos();
    renderLosControls();
    renderProfile(c);
    renderStatus();
    renderButtons(c);
    if (MP.open) renderMissions();
    if (Ops.zones) Ops.zones.render();
  }

  function badSeqs(c) {
    var b = {};
    c.list.forEach(function (x) { if (x.lvl === 'fail' && x.seq) b[x.seq] = 1; });
    return b;
  }

  function renderToolbar() {
    var st = Ops.state() || {}, vs = st.vehicles || [], a = Ops.active();
    // a fleet plan holds a different mission for each vehicle: writing one to a group would undo it
    var groups = !P.fp && vs.length > 1 && Ops.fleetGroups ? Ops.fleetGroups() : [];
    if (P.writeGroup && !groups.some(function (g) { return g.id === P.writeGroup; })) P.writeGroup = null;
    var html = vs.length ? '<optgroup label="Vehicle">' + vs.map(function (v) {
      return '<option value="' + esc(v.key) + '"' + (v.active && !P.writeGroup ? ' selected' : '') + '>' + esc(v.name) + ' · ' + esc(v.firmware) + (v.connected ? '' : ' (lost)') + '</option>';
    }).join('') + '</optgroup>' +
      (groups.length ? '<optgroup label="Write to a fleet group">' + groups.map(function (g) {
        return '<option value="g:' + esc(g.id) + '"' + (P.writeGroup === g.id ? ' selected' : '') + '>' + (g.id === 'all' ? 'ALL FLEET' : esc(g.label)) + ' · ' + g.keys.length + ' vehicles</option>';
      }).join('') + '</optgroup>' : '') : '<option value="">No vehicle</option>';
    var sel = $('p-veh');
    if (document.activeElement !== sel) setHtml(sel, html);
    sel.disabled = !vs.length;
    $('p-read').textContent = a ? 'Read from ' + a.name : 'Read';
    var wg = P.writeGroup ? groupKeys() : null;
    $('p-write').textContent = wg ? 'Write to ' + wg.length + ' vehicles…' : a ? 'Write to ' + a.name + '…' : 'Write…';
    if (document.activeElement !== $('p-name')) $('p-name').value = P.name;
    $('p-namev').textContent = P.name;
    $('p-minclr').textContent = U.a(P.defaults.minClearance);
  }

  /** The fleet plan's strip over the item list: one chip per vehicle, in START order. */
  function renderFleet(c) {
    var el = $('p-fleet'), ks = parts();
    el.hidden = !P.fp;
    if (!P.fp) return;
    var done = 0, fs = fleetState(c), why = writeAllBlock(fs);
    var html = fs.map(function (f, i) {
      var k = f.k, p = P.fp.plans[k], cur = k === P.slot, v = vehOfKey(k), wr = f.written, bad = f.c.hardFail + f.c.overridable;
      if (wr) done++;
      return '<button class="flp-v' + (cur ? ' on' : '') + (v && v.connected ? '' : ' off') + '" data-k="' + esc(k) + '" title="' + (i + 1) + ' to start"><i style="background:' + p.part.color + '"></i><b>' + esc(partName(k)) + '</b><span>' +
        (!(v && v.connected) ? 'no link' : wr ? 'written' : f.c.pending ? 'checking…' : bad && !f.c.overridden ? '<em class="bad">' + bad + ' to fix</em>' : 'ready') + '</span></button>';
    }).join('');
    Ops.setHtml(el, '<div class="flp-hd"><span>FLEET PLAN · ' + esc(P.fp.name) + '</span><em>' + done + '/' + ks.length + ' written</em></div><div class="flp-l">' + html + '</div>' +
      '<button class="pbtn primary flp-all" data-a="all"' + (why ? ' disabled' : '') + '>' + (done === ks.length ? 'Write all ' + ks.length + ' again…' : 'Write all ' + ks.length + ' missions…') + '</button>' + (why ? '<div class="flp-n">' + esc(why) + '</div>' : '') +
      '<div class="flp-a"><button class="pbtn small" data-a="edit">Edit survey</button><button class="pbtn small" data-a="drop">Close plan</button></div>' +
      (done === ks.length ? '<div class="flp-n">All written. In FLY select these vehicles and press START: they go in this order, ' + startGap() + ' s apart.</div>' : inFleet() ? '' : '<div class="flp-n">The selected vehicle has no part in this plan.</div>'));
  }
  $('p-fleet').addEventListener('click', function (e) {
    var v = e.target.closest('[data-k]'), a = e.target.closest('[data-a]');
    if (v) { send({ type: 'select', key: v.dataset.k }); return; }
    if (!a || !P.fp) return;
    if (a.dataset.a === 'edit') { if (Ops.survey) Ops.survey.edit(P.fp.id); return; }
    if (a.dataset.a === 'all') { writeAll(); return; }
    // closing keeps the draft on screen as an ordinary one
    pushUndo(true);
    P.fp = null; P.slot = null; P.sep = null;
    changed();
    Ops.toast('Fleet plan closed. This draft stays; Ctrl+Z brings the plan back.');
  });

  function legLen(i) {
    var it = P.items[i];
    if (!flownPos(it)) return null;
    // the first point of an alternate landing: reached by a jump to its DO_LAND_START, not by a leg
    var pe = primaryEnd();
    if (pe >= 0 && i > pe) for (var k = i - 1; k > pe; k--) { if (P.items[k].cmd === 189) return null; if (flownPos(P.items[k])) break; }
    var l = P.prof && P.profRev === P.rev && (P.prof.legs || []).filter(function (x) { return x.to === i + 1; })[0];
    if (l) return l.len;
    for (var j = i - 1; j >= 0; j--) if (flownPos(P.items[j])) return dist(P.items[j].lat, P.items[j].lon, it.lat, it.lon);
    return P.home ? dist(P.home.lat, P.home.lon, it.lat, it.lon) : null;
  }

  function label(it) {
    var c = cmdOf(it.cmd), n = c.n;
    switch (it.cmd) {
      case 22: return n + (it.p1 ? ' ' + it.p1 + '°' : '');
      case 201: return n + (it.note ? ' · ' + it.note : '');
      case 19: return n + ' ' + it.p1 + ' s';
      case 18: return n + ' ' + it.p1 + '×';
      case 16: case 82: return n + (it.p1 ? ' hold ' + it.p1 + ' s' : '');
      case 177: return 'DO_JUMP → ' + it.p1 + (it.p2 ? ' ×' + it.p2 : '');
      case 178: return 'DO_CHANGE_SPEED ' + U.s(it.p2, 1);
      case 206: return 'DO_SET_CAM_TRIGG ' + (it.p1 > 0 ? it.p1 + ' m' : 'off');
      case 183: return 'DO_SET_SERVO ' + it.p1 + ' → ' + it.p2;
      case 184: return 'DO_REPEAT_SERVO ' + it.p1 + ' ×' + it.p3;
      case 115: return 'CONDITION_YAW ' + it.p1 + '°';
      case 93: return 'DELAY ' + it.p1 + ' s';
      default: return n;
    }
  }

  function losDot(seq) {
    var prof = P.prof && P.profRev === P.rev ? P.prof : null;
    if (!prof) return '';
    var w = (prof.wpMarks || []).filter(function (x) { return x.seq === seq; })[0], pts = prof.profile || [];
    if (!w || !pts.length) return '';
    var best = pts[0];
    pts.forEach(function (p) { if (Math.abs(p.d - w.d) < Math.abs(best.d - w.d)) best = p; });
    if (best.los == null || best.los === 2) return '';
    return '<span class="losdot' + (best.los === 1 ? ' fres' : '') + '" title="' + (best.los === 0 ? 'No line of sight to home here' : 'Fresnel zone obstructed here') + '"></span>';
  }
  function renderList(c) {
    var bad = badSeqs(c), errs = {};
    c.list.forEach(function (x) { if (x.hard && x.seq) errs[x.seq] = 1; });
    var total = 0;
    var rows = P.home ? ['<button class="p-row home' + (P.homeSel ? ' sel' : '') + '" data-i="-1"><span class="seq">0</span><span class="cmd">HOME</span><span class="alt">' +
      (homeAmsl() != null ? U.aR(homeAmsl()) + '<span class="fr">' + (P.home.alt != null ? 'AMSL' : 'GND') + '</span>' : '<span class="dim">…</span>') + '</span><span class="dim">—</span></button>'] : [];
    P.items.forEach(function (it, i) {
      var cm = cmdOf(it.cmd), len = legLen(i);
      if (len) total += len;
      rows.push('<button class="p-row' + (i === P.sel && !P.homeSel ? ' sel' : '') + (bad[i + 1] ? ' bad' : '') + (errs[i + 1] ? ' err' : '') + (it.sv ? ' sv' : '') + (it.lb ? ' lb' : '') + '" data-i="' + i + '">' +
        '<span class="seq">' + (i + 1) + losDot(i + 1) + '</span><span class="cmd">' + esc(label(it)) + '</span>' +
        '<span class="alt">' + (cm.alt ? U.aR(it.alt) + '<span class="fr">' + (FRAME_SHORT[it.frame] || it.frame) + '</span>' : '<span class="dim">—</span>') + '</span>' +
        '<span>' + (len ? U.dN(len).toFixed(2) : '<span class="dim">—</span>') + '</span></button>');
    });
    var html = rows.join('') || '<div class="p-empty">No mission yet.<br>Turn on <b>+WP</b> on the map and click to set home, then click again to add waypoints. Or read the mission from the vehicle, or open a .waypoints file.</div>';
    var list = $('p-list');
    var top = list.scrollTop;
    if (setHtml(list, html)) {
      list.scrollTop = top;
      var s = list.querySelector('.sel');
      if (s && (s.offsetTop < list.scrollTop || s.offsetTop > list.scrollTop + list.clientHeight - 30)) s.scrollIntoView({ block: 'nearest' });
    }
    $('p-count').textContent = 'ITEMS · ' + P.items.length;
    var km = P.prof && P.profRev === P.rev && P.prof.totalM ? P.prof.totalM : total;
    $('p-total').textContent = km ? Ops.fmtDist(km) : '';
  }
  // select an item (i = -1: home) and open its editor beside the list; the same item again closes it
  function selRow() { return document.querySelector('#p-list .p-row.sel'); }
  function pickItem(i) {
    var same = i < 0 ? P.homeSel : !P.homeSel && P.sel === i;
    if (i < 0) { P.homeSel = true; P.sel = -1; } else { P.homeSel = false; P.sel = i; }
    render();
    if (Ops.survey) Ops.survey.close();              // one editor beside the list at a time; the survey keeps its area
    if (Ops.landingTool) Ops.landingTool.close();
    if (same && Ops.flyItem.isOpen()) Ops.flyItem.close();
    else Ops.flyItem.open(selRow);
  }
  // drag a row to reorder (home stays first). A press without movement is an ordinary click.
  var DR = null;
  $('p-list').addEventListener('pointerdown', function (e) {
    var b = e.target.closest('.p-row[data-i]');
    if (!b || e.button !== 0 || +b.dataset.i < 0) return;
    DR = { from: +b.dataset.i, y: e.clientY, on: false, to: +b.dataset.i, id: e.pointerId };
  });
  $('p-list').addEventListener('pointermove', function (e) {
    if (!DR || e.pointerId !== DR.id) return;
    var list = $('p-list');
    if (!DR.on) {
      if (Math.abs(e.clientY - DR.y) < 6) return;
      DR.on = true;
      list.setPointerCapture(e.pointerId);
      list.classList.add('dragging');
    }
    var rows = Array.prototype.slice.call(list.querySelectorAll('.p-row[data-i]')).filter(function (r) { return +r.dataset.i >= 0; });
    // insertion point: before the first row whose middle is below the pointer
    var ins = rows.length;
    for (var k = 0; k < rows.length; k++) { var R = rows[k].getBoundingClientRect(); if (e.clientY < R.top + R.height / 2) { ins = k; break; } }
    DR.to = Math.max(0, Math.min(P.items.length - 1, ins > DR.from ? ins - 1 : ins));
    rows.forEach(function (r) { r.classList.remove('drop-above', 'drop-below', 'dragged'); });
    if (rows[DR.from]) rows[DR.from].classList.add('dragged');
    if (DR.to !== DR.from) { if (ins < rows.length) rows[ins].classList.add('drop-above'); else rows[rows.length - 1].classList.add('drop-below'); }
    // scroll near the edges
    var LR = list.getBoundingClientRect();
    if (e.clientY < LR.top + 24) list.scrollTop -= 12; else if (e.clientY > LR.bottom - 24) list.scrollTop += 12;
  });
  function dragEnd(e) {
    if (!DR) return;
    var d = DR;
    DR = null;
    if (!d.on) return;
    var list = $('p-list');
    list.classList.remove('dragging');
    list.querySelectorAll('.p-row').forEach(function (r) { r.classList.remove('drop-above', 'drop-below', 'dragged'); });
    try { list.releasePointerCapture(e.pointerId); } catch (x) { /* already released */ }
    P.dragJustEnded = Date.now();
    if (d.to !== d.from) { moveTo(d.from, d.to); Ops.toast('Item ' + (d.from + 1) + ' moved to ' + (d.to + 1) + '. Ctrl+Z undoes it.', 2500); }
  }
  $('p-list').addEventListener('pointerup', dragEnd);
  $('p-list').addEventListener('pointercancel', dragEnd);
  $('p-list').addEventListener('click', function (e) {
    if (P.dragJustEnded && Date.now() - P.dragJustEnded < 300) return;
    var b = e.target.closest('.p-row[data-i]');
    if (!b) { if (Ops.flyItem.isOpen()) Ops.flyItem.close(); return; }   // empty part of the list closes the editor
    var i = +b.dataset.i;
    pickItem(i);
    var it = i < 0 ? P.home : P.items[i];
    if (it && hasPos(it) && !map.getBounds().contains([it.lat, it.lon])) map.panTo([it.lat, it.lon]);
  });

  // checks grouped by phase (14 Dec). Inside a phase: BLOCKING, ENGINEER OVERRIDE, pending, CAUTION, then passed.
  // A phase with nothing wrong folds to its header; a click on a header opens or folds it.
  var PHASES = [['general', 'GENERAL', 'vehicle, home, route'], ['takeoff', 'TAKEOFF', 'launch and climb-out'], ['cruise', 'CRUISE', 'clearance, line of sight, zones, endurance'], ['landing', 'LANDING', 'return and landing sequence']];
  P.phOpen = {};
  function chkRank(x) { return x.lvl === 'fail' ? (x.hard ? 0 : 1) : x.lvl === 'pending' ? 2 : x.lvl === 'caution' ? 3 : 4; }
  function renderChecks(c) {
    var icon = { ok: '✓', info: 'i', caution: '!', fail: '!', pending: '…' };
    var TAG = ['BLOCKING', 'ENGINEER OVERRIDE', '', 'CAUTION', ''];
    P.fixes = {};
    var html = PHASES.map(function (ph) {
      var items = c.list.map(function (x, k) { return { x: x, k: k }; }).filter(function (o) { return (o.x.phase || 'general') === ph[0]; });
      if (!items.length) return '';
      items.sort(function (a, b) { return chkRank(a.x) - chkRank(b.x) || a.k - b.k; });
      var worst = chkRank(items[0].x), nBad = 0, nCau = 0, nOk = 0;
      items.forEach(function (o) { var r = chkRank(o.x); if (r <= 1) nBad++; else if (r === 3) nCau++; else if (r === 4) nOk++; });
      var cls = ['hard', 'ovr', 'pending', 'caution', 'ok'][worst];
      var open = P.phOpen[ph[0]] != null ? P.phOpen[ph[0]] : worst < 4;
      var sum = (nBad ? nBad + ' to fix' : '') + (nCau ? (nBad ? ' · ' : '') + nCau + ' caution' + (nCau > 1 ? 's' : '') : '') + (!nBad && !nCau ? (worst === 2 ? 'checking…' : 'all passed') : '');
      var body = open ? items.map(function (o) {
        var x = o.x, k = o.k, r = chkRank(x);
        if (x.fix) P.fixes[k] = x.fix.fn;
        return '<div class="chk ' + x.lvl + (x.hard ? ' hard' : '') + (x.deep ? ' deep' : '') + '"><span class="ic" aria-hidden="true">' + icon[x.lvl] + '</span><span>' +
          (TAG[r] ? '<em class="ctag t' + r + '">' + TAG[r] + '</em>' : '') + esc(x.text) +
          (x.fix ? '<button class="fix" data-k="' + k + '">' + esc(x.fix.label) + '</button>' : '') + '</span></div>';
      }).join('') : '';
      return '<div class="phase ' + cls + (open ? ' open' : '') + '"><button class="ph-hd" data-ph="' + ph[0] + '" aria-expanded="' + open + '" title="' + esc(ph[2]) + '">' +
        '<span class="ph-ic">' + (worst <= 1 ? '!' : worst === 2 ? '…' : worst === 3 ? '!' : '✓') + '</span><b>' + ph[1] + '</b><span class="ph-sum">' + sum + '</span><i class="chev"></i></button>' + body + '</div>';
    }).join('');
    // only touch the DOM when something changed: a button rebuilt under the pointer never gets its click
    // Compare with what we last wrote, not innerHTML: the browser re-serialises text ('&quot;' comes back as '"'),
    // so innerHTML never matched and the list was rebuilt on every state tick, eating clicks on its buttons.
    setHtml($('p-checks'), html);
    $('p-override-row').hidden = !(c.eng && (c.overridable > 0 || fleetState(c).some(function (x) { return x.c.overridable > 0; })));
    var note;
    if (P.busy) note = 'Transfer in progress.';
    else if (c.pending) note = 'Write unlocks when the terrain check finishes.';
    else if (c.hardFail) note = 'Write stays locked until the red items are fixed.';
    else if (c.overridable && !c.overridden) note = 'Write stays locked until every check passes' + (c.eng ? ' or you override the terrain checks.' : ' or an engineer overrides it.');
    else note = 'Write asks for a hold-to-confirm naming the vehicle.';
    $('p-locknote').textContent = note;
  }
  $('p-override').onchange = function () { render(); };

  function renderLosControls() {
    $('t-los').classList.toggle('on', !!P.los.on);
    $('t-los').parentNode.classList.toggle('on', !!P.los.on);
    var prof = P.prof && P.profRev === P.rev ? P.prof : null, pts = prof ? prof.profile || [] : [];
    var nb = pts.filter(function (p) { return p.los === 0; }).length;
    $('los-status').textContent = !P.home ? 'Set home first' : !pts.length || pts[0].los == null ? 'Waiting for terrain' :
      nb ? 'Hidden from home on ' + Math.round(nb / pts.length * 100) + ' % of the route' : 'Visible from home along the route';
    if (document.activeElement !== $('los-every')) $('los-every').value = P.los.every;
    if (document.activeElement !== $('los-mast')) $('los-mast').value = P.los.mast;
    if (document.activeElement !== $('los-mhz')) $('los-mhz').value = P.los.mhz;
    $('los-fres').checked = !!P.los.fresnel;
  }
  $('t-los').onclick = function () { P.los.on = !P.los.on; saveLos(); render(); };
  $('los-every').onchange = function () { P.los.every = this.value; saveLos(); render(); };
  $('los-fres').onchange = function () { P.los.fresnel = this.checked; saveLos(); changed(true); requestProfile(); };
  [['los-mast', 'mast', 0, 100], ['los-mhz', 'mhz', 0, 100000]].forEach(function (f) {
    $(f[0]).onchange = function () {
      var v = parseFloat(this.value);
      if (!isFinite(v)) { this.value = P.los[f[1]]; return; }
      P.los[f[1]] = Math.max(f[2], Math.min(f[3], v));
      saveLos();
      changed(true);
      requestProfile();
    };
    $(f[0]).onkeydown = function (e) { if (e.key === 'Enter') this.blur(); };
  });
  // pointerdown, not click: a rebuild between press and release must not lose the fix
  var fixPressed = 0;
  function runFix(e) {
    var ph = e.target.closest('[data-ph]');
    if (ph) { var cur = ph.getAttribute('aria-expanded') === 'true'; P.phOpen[ph.dataset.ph] = !cur; render(); return; }
    var b = e.target.closest('button.fix');
    if (b && P.fixes && P.fixes[+b.dataset.k]) P.fixes[+b.dataset.k]();
  }
  $('p-checks').addEventListener('pointerdown', function (e) { if (e.button === 0) { fixPressed = Date.now(); runFix(e); } });
  // keyboard (Enter/Space) still arrives as click; skip the click that follows a pointer press
  $('p-checks').addEventListener('click', function (e) { if (Date.now() - fixPressed > 1000) runFix(e); });

  // editor --------------------------------------------------------
  var edSig = '';
  function renderEditor() {
    var ed = $('p-editor');
    setTimeout(Ops.flyItem.place, 0);
    var key = P.homeSel ? 'home|' + JSON.stringify(P.home) : P.sel >= 0 ? P.sel + '|' + JSON.stringify(P.items[P.sel]) : 'none';
    if (key === edSig && ed.contains(document.activeElement)) return; // don't clobber typing
    edSig = key;
    if (P.homeSel && P.home) {
      $('p-ed-title').textContent = 'HOME';
      ed.innerHTML = field('LAT', 'h-lat', P.home.lat.toFixed(7)) + field('LON', 'h-lon', P.home.lon.toFixed(7)) +
        field('ALT m AMSL', 'h-alt', P.home.alt != null ? P.home.alt : '', 'full') +
        '<div class="hint">Drag the green H on the map to move home. Leave altitude empty to use the ground height there' +
        (P.home.alt == null && homeAmsl() != null ? ' (now ' + Math.round(homeAmsl()) + ' m)' : '') + '. The vehicle sets its own home when it arms.</div>';
      bind('h-lat', function (v) { P.home.lat = clamp(v, -90, 90); }, true);
      bind('h-lon', function (v) { P.home.lon = clamp(v, -180, 180); }, true);
      bind('h-alt', function (v, raw) { P.home.alt = raw === '' ? null : v; }, true, true);
      return;
    }
    if (P.sel < 0 || !P.items[P.sel]) {
      Ops.flyItem.close();
      $('p-ed-title').textContent = 'ITEM';
      ed.innerHTML = '<div class="hint">Select an item in the list or on the map to edit it.</div>';
      return;
    }
    var it = P.items[P.sel], c = cmdOf(it.cmd), seq = P.sel + 1;
    $('p-ed-title').textContent = 'ITEM ' + seq + ' · ' + c.n;
    var opts = ORDER.map(function (k) { return '<option value="' + k + '"' + (k === it.cmd ? ' selected' : '') + '>' + CMDS[k].n + '</option>'; }).join('');
    if (!CMDS[it.cmd]) opts += '<option value="' + it.cmd + '" selected>' + esc(c.n) + '</option>';
    var h = '<label class="full">COMMAND<select id="e-cmd">' + opts + '</select></label>';
    if (c.pos === 'opt') h += '<label class="full chkrow"><input type="checkbox" id="e-haspos"' + (hasPos(it) ? ' checked' : '') + '> Has a position</label>';
    if (c.pos !== 'none' && (c.pos === 'req' || hasPos(it))) h += field('LAT', 'e-lat', it.lat.toFixed(7)) + field('LON', 'e-lon', it.lon.toFixed(7));
    if (c.alt) {
      h += field('ALT ' + U.aL(), 'e-alt', Math.round(U.aN(it.alt) * 10) / 10) +
        '<label>REFERENCE<select id="e-frame">' + [3, 10, 0].map(function (f) {
          return '<option value="' + f + '"' + (f === it.frame ? ' selected' : '') + '>' + { 3: 'Above home', 10: 'Above terrain', 0: 'AMSL' }[f] + '</option>';
        }).join('') + '</select></label>';
    }
    [1, 2, 3, 4].forEach(function (k) { if (c.ps[k]) h += field(c.ps[k].toUpperCase(), 'e-p' + k, it['p' + k]); });
    var pt = P.prof && P.profRev === P.rev && (P.prof.wpMarks || []).filter(function (w) { return w.seq === seq; })[0];
    var svOf = it.sv && (P.surveys[it.sv] || (P.fp && P.fp.id === it.sv ? P.fp : null));
    if (svOf) h = '<div class="sv-of full"><span>Part of <b>' + esc(svOf.name) + '</b>. Changes made here are lost when the survey is updated.</span><button class="pbtn small" id="e-sv">Edit survey</button></div>' + h;
    if (pt) h += '<div class="hint">Terrain here ' + U.a(pt.terrain) + ' AMSL · planned ' + U.a(pt.amsl) + ' AMSL · ' + U.a(pt.amsl - pt.terrain) + ' above terrain</div>';
    ed.innerHTML = h;
    if ($('e-sv')) $('e-sv').onclick = function () { if (Ops.survey) Ops.survey.edit(it.sv); };
    $('e-cmd').onchange = function () {
      pushUndo();
      var n = +this.value, nc = cmdOf(n);
      it.cmd = n;
      if (nc.pos === 'none') { it.lat = n === 203 ? 1 : 0; it.lon = 0; }
      else if (nc.pos === 'req' && !hasPos(it)) { var m = map.getCenter(); it.lat = m.lat; it.lon = m.lng; }
      if (nc.alt && !it.alt) it.alt = defAlt();
      if (!nc.alt) it.alt = 0;
      // sensible first values for the parameters that matter
      var first = { 19: { p1: 30 }, 18: { p1: 1 }, 22: { p1: 15 }, 177: { p1: 1, p2: 1 }, 178: { p1: 0, p2: 20, p3: -1 }, 206: { p1: 25 }, 203: { p1: 1 }, 184: { p1: 5, p2: 1100, p3: 1, p4: 2 } }[n] || {};
      ['p1', 'p2', 'p3', 'p4'].forEach(function (k) { it[k] = first[k] != null ? first[k] : 0; });
      changed();
    };
    if ($('e-haspos')) $('e-haspos').onchange = function () {
      pushUndo();
      if (this.checked) { var m = map.getCenter(); it.lat = m.lat; it.lon = m.lng; } else { it.lat = 0; it.lon = 0; }
      changed();
    };
    bind('e-lat', function (v) { it.lat = clamp(v, -90, 90); });
    bind('e-lon', function (v) { it.lon = clamp(v, -180, 180); });
    bind('e-alt', function (v) { it.alt = Math.round(U.aIn(v) * 100) / 100; });
    if ($('e-frame')) $('e-frame').onchange = function () { pushUndo(); it.frame = +this.value; changed(); };
    [1, 2, 3, 4].forEach(function (k) { bind('e-p' + k, function (v) { it['p' + k] = v; }); });
  }
  function field(lbl, id, val, cls) {
    return '<label' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(lbl) + '<input id="' + id + '" value="' + esc(val) + '" inputmode="decimal" autocomplete="off"></label>';
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function bind(id, set, undoable, allowEmpty) {
    var el = $(id);
    if (!el) return;
    el.onchange = function () {
      var raw = this.value.trim(), v = parseFloat(raw);
      if (!(allowEmpty && raw === '') && !isFinite(v)) { this.value = ''; edSig = ''; render(); return; }
      pushUndo();
      set(v, raw);
      edSig = '';
      changed();
    };
    el.onkeydown = function (e) { if (e.key === 'Enter') this.blur(); };
  }

  // map ------------------------------------------------------------
  var mapSig = '';
  /** Where the mission comes down, on the PLAN map: the approach (plane), the descent circle (QuadPlane), RTL home. */
  function drawLanding() {
    var li = lastNav(), last = li >= 0 ? P.items[li] : null, v = Ops.active(), af = airframe(v), ld = (v && v.landing) || {};
    if (!last) return;
    var col = '#FF8A8A', ALTC = '#F2C46D';
    var tip = function (ll, text, alt) { L.marker(ll, { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="landlbl' + (alt ? ' alt' : '') + '">' + esc(text) + '</div>' }) }).addTo(lyr); };
    // the pattern circles of LOITER_TO_ALT in landing blocks
    P.items.forEach(function (it, i) { if (it.cmd === 31 && hasPos(it) && it.p2) L.circle([it.lat, it.lon], { radius: Math.abs(it.p2), color: i > li ? ALTC : col, weight: 1.5, dashArray: '4 6', fill: false, interactive: false }).addTo(lyr); });
    // alternates: reached only by jumping to their DO_LAND_START
    var n = 0;
    for (var a = li + 1; a < P.items.length; a++) {
      if (P.items[a].cmd !== 189) continue;
      var ap = [], td = null;
      for (var b = a + 1; b < P.items.length && P.items[b].cmd !== 189; b++) { if (flownPos(P.items[b])) ap.push([P.items[b].lat, P.items[b].lon]); if (P.items[b].cmd === 21 || P.items[b].cmd === 85) { td = P.items[b]; break; } }
      n++;
      if (ap.length > 1) L.polyline(ap, { color: ALTC, weight: 2.5, dashArray: '8 6', interactive: false }).addTo(lyr);
      if (td && hasPos(td)) { L.circleMarker([td.lat, td.lon], { radius: 7, color: ALTC, weight: 2, fillColor: ALTC, fillOpacity: .3, interactive: false }).addTo(lyr); tip([td.lat, td.lon], 'ALTERNATE ' + n + (td.cmd === 85 ? ' · VTOL' : ''), true); }
    }
    if (last.cmd === 21 && hasPos(last)) {
      var ls = -1;
      for (var i = li - 1; i >= 0; i--) if (P.items[i].cmd === 189) { ls = i; break; }
      var pts = [];
      for (var k = ls >= 0 ? ls : li; k <= li; k++) if (flownPos(P.items[k])) pts.push([P.items[k].lat, P.items[k].lon]);
      if (pts.length > 1) L.polyline(pts, { color: col, weight: 9, opacity: .28, interactive: false }).addTo(lyr);
      L.circleMarker([last.lat, last.lon], { radius: 9, color: col, weight: 2.5, fill: true, fillColor: col, fillOpacity: .35, interactive: false }).addTo(lyr);
      tip([last.lat, last.lon], af === 'quad' ? 'TOUCHDOWN · runway (fixed-wing landing)' : 'TOUCHDOWN' + (ls < 0 && af !== 'copter' ? ' · no DO_LAND_START' : ''));
    } else if (last.cmd === 85 && hasPos(last)) {
      var r = Math.abs(ld.WP_LOITER_RAD || 80), qa = ld.Q_RTL_ALT || 15;
      L.circle([last.lat, last.lon], { radius: r, color: col, weight: 2, dashArray: '8 6', fill: true, fillColor: col, fillOpacity: .05, interactive: false }).addTo(lyr);
      L.circleMarker([last.lat, last.lon], { radius: 6, color: col, weight: 2, fillColor: '#05080C', fillOpacity: 1, interactive: false }).addTo(lyr);
      tip([last.lat, last.lon], 'VTOL ↓ hovers, lands vertically');
    } else if (last.cmd === 20 && P.home) {
      var lands = af === 'copter' || (af === 'quad' && ld.Q_RTL_MODE >= 1) || (af === 'fw' && ld.RTL_AUTOLAND >= 1 && P.items.some(function (x) { return x.cmd === 189; }));
      var from = null;
      for (var j = li; j >= 0; j--) if (flownPos(P.items[j])) { from = P.items[j]; break; }
      if (from) L.polyline([[from.lat, from.lon], [P.home.lat, P.home.lon]], { color: lands ? col : '#F2C46D', weight: 2, dashArray: '6 6', interactive: false }).addTo(lyr);
      tip([P.home.lat, P.home.lon], !af ? 'RTL → home' : lands ? 'RTL → lands at home' : 'RTL → circles home, does NOT land');
    }
  }
  function renderMap(c) {
    var bad = badSeqs(c);
    var av = Ops.active();
    var s = JSON.stringify([P.items, P.home, P.sel, P.homeSel, bad, P.svEdit, P.fp ? [P.fp.id, P.slot, P.rev] : 0, av ? [av.key, av.perf, av.det && av.det.cruise] : null]);
    if (s === mapSig) return;
    mapSig = s;
    lyr.clearLayers();
    var line = [], pe = primaryEnd();
    if (P.home) line.push([P.home.lat, P.home.lon]);
    P.items.forEach(function (it, i) { if (flownPos(it) && (pe < 0 || i <= pe)) line.push([it.lat, it.lon]); });
    if (P.fp) Object.keys(P.fp.plans).forEach(function (k) {
      var p = P.fp.plans[k];
      if (k === P.slot || !p.part || P.svEdit) return;
      var l = p.home ? [[p.home.lat, p.home.lon]] : [];
      p.items.forEach(function (it) { if (flownPos(it)) l.push([it.lat, it.lon]); });
      L.polyline(l, { color: p.part.color, weight: 2, opacity: .75, interactive: false }).addTo(lyr);
      var mid = p.items.filter(function (it) { return it.sv && flownPos(it); })[0];
      if (mid) L.marker([mid.lat, mid.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="svflag" style="border-color:' + p.part.color + '">' + esc(partName(k)) + '</div>' }) }).addTo(lyr);
    });
    drawLanding();
    if (line.length > 1) L.polyline(line, { color: '#E0A832', weight: 2.5, opacity: P.svEdit ? .3 : .95, interactive: false }).addTo(lyr);
    var ew = planWalk();
    if (ew && ew.red && ew.red.length > 1) L.polyline(ew.red, { color: '#E5484D', weight: 5, opacity: .9, dashArray: '10 8', interactive: false }).addTo(lyr);
    if (ew && ew.pnr && ew.x) L.marker(ew.pnr, { keyboard: false, icon: L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="pnrmk"></div>' }) })
      .bindTooltip('Point of no return: beyond here home is out of reach before the battery reserve', { direction: 'top', className: 'ptip bad' }).addTo(lyr);
    if (ew && ew.x) L.marker(ew.x, { keyboard: false, zIndexOffset: 900, icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13], html: '<div class="endx">✕</div>' }) })
      .bindTooltip('Battery reaches its reserve here (' + ew.em + ' min less ' + ew.rp + ' %, at ' + U.s(ew.sp, 0) + '). Shorten the route or plan a battery change', { direction: 'top', className: 'ptip bad' }).addTo(lyr);
    // "+" in the middle of each leg: click to insert a waypoint there, or drag it to where it should go
    var legs = [], prev = P.home ? { lat: P.home.lat, lon: P.home.lon, i: -1, alt: null, frame: null } : null;
    P.items.forEach(function (it, i) {
      if (!flownPos(it)) return;
      if (pe >= 0 && i > pe && (P.items[i - 1] || {}).cmd === 189) prev = null;   // an alternate starts: no leg into it
      if (prev) legs.push({ a: prev, b: it, at: i });
      prev = { lat: it.lat, lon: it.lon, i: i, alt: it.alt, frame: it.frame, sv: it.sv };
    });
    legs.forEach(function (lg) {
      if (lg.b.sv && lg.a.sv === lg.b.sv) return;      // inside a survey the lanes come from its settings
      var mid = [(lg.a.lat + lg.b.lat) / 2, (lg.a.lon + lg.b.lon) / 2];
      var h = L.marker(mid, {
        draggable: true, keyboard: false, zIndexOffset: -100,
        icon: L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="pmid" title="Insert a waypoint here (click, or drag to place)">+</div>' })
      }).addTo(lyr);
      var insert = function (ll) {
        pushUndo();
        var it = newItem(newType(), ll.lat, ll.lng);
        // same reference as the leg's end; altitude halfway along it when both ends share that reference
        it.frame = lg.b.frame;
        if (cmdOf(it.cmd).alt) it.alt = lg.a.frame === lg.b.frame && lg.a.alt != null ? Math.round((lg.a.alt + lg.b.alt) / 2) : lg.b.alt;
        P.items.splice(lg.at, 0, it);
        renumberJumps(lg.at, 1);
        P.sel = lg.at; P.homeSel = false;
        changed();
      };
      h.on('click', function () { insert(h.getLatLng()); });
      h.on('dragend', function (e) { insert(e.target.getLatLng()); });
    });
    // the leg the vehicle flies after the last item is not drawn: RTL goes home by its own path
    P.items.forEach(function (it, i) {
      if (!hasPos(it) || (it.sv && it.sv === P.svEdit)) return;   // the survey being edited is drawn by its preview
      var seq = i + 1, sel = i === P.sel && !P.homeSel, roi = it.cmd === 201;
      // a camera point (DO_SET_ROI) is drawn beside its point with a leader, so the object it points at stays visible
      var mk = L.marker([it.lat, it.lon], {
        draggable: true, keyboard: false, zIndexOffset: sel ? 1000 : 0,
        icon: roi ? L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [-12, 40],
          html: '<svg class="roi-lead" width="1" height="1" aria-hidden="true"><line x1="2" y1="22" x2="-12" y2="40"/><circle cx="-12" cy="40" r="3"/></svg>' +
            '<div class="pwp roi' + (sel ? ' sel' : '') + (bad[seq] ? ' bad' : '') + '" title="' + esc('Camera point' + (it.note ? ' on ' + it.note : '')) + '">' + seq + '</div>' })
          : L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12],
          html: '<div class="pwp' + (it.sv ? ' sv' : '') + (sel ? ' sel' : '') + (bad[seq] ? ' bad' : '') + '">' + seq + '</div>' })
      }).addTo(lyr);
      if (sel) mk.bindTooltip((bad[seq] ? 'Low clearance · ' : '') + 'Item ' + seq + ' · ' + U.a(it.alt) + ' ' + (FRAME_SHORT[it.frame] || '') + ' · drag to move',
        { permanent: true, direction: 'right', offset: [14, 0], className: 'ptip' + (bad[seq] ? ' bad' : '') });
      else mk.bindTooltip(function () { return planEta(seq); }, { direction: 'top', offset: [0, -12], className: 'ptip eta' });
      mk.on('click', function () { pickItem(i); });
      mk.on('dragstart', function () { pushUndo(); P.sel = i; P.homeSel = false; });
      mk.on('dragend', function (e) { var ll = e.target.getLatLng(); it.lat = ll.lat; it.lon = ll.lng; changed(); });
    });
    if (P.home) {
      var hm = L.marker([P.home.lat, P.home.lon], {
        draggable: true, keyboard: false, zIndexOffset: 500,
        icon: L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12], html: '<div class="phome' + (P.homeSel ? ' sel' : '') + '">H</div>' })
      }).addTo(lyr);
      hm.on('click', function () { pickItem(-1); });
      hm.on('dragstart', function () { pushUndo(); });
      hm.on('dragend', function (e) { var ll = e.target.getLatLng(); P.home = { lat: ll.lat, lon: ll.lng, alt: null }; P.homeSel = true; changed(); });
    }
  }
  map.on('click', function (e) {
    if (Ops.screen() !== 'PLAN' || !P.addMode || (Ops.zones && Ops.zones.drawing())) return;
    addAt(e.latlng);
  });

  // profile --------------------------------------------------------
  function renderProfile(c) {
    if (drag) return; // the dot under the pointer stays where it is being dragged
    var fresh = P.prof && P.profRev === P.rev && !P.prof.error;
    var prof = P.prof && !P.prof.error ? P.prof : null; // keep showing the last one while a new one is computed
    Ops.profileSvg($('p-profile'), prof ? prof.profile : [], {
      marks: prof ? prof.wpMarks : [], legs: prof ? prof.legs : null, minClearance: P.defaults.minClearance,
      selSeq: P.homeSel ? 0 : P.sel + 1, badSeq: badSeqs(c), labels: true, los: true, thr: true,
      empty: P.home ? 'Add waypoints to see planned altitude against terrain.' : 'Set home and add waypoints to see the altitude profile.'
    });
    $('p-prof-status').textContent = !P.home || !P.items.length ? '' : fresh ? (P.prof.terrainMissing ? 'terrain data incomplete' : 'terrain: SRTM') : 'updating…';
  }
  // In the profile: click selects the nearest item; drag an item's dot up or down to change its altitude.
  var drag = null;
  function profPoint(e) {
    var svg = $('p-profile'), r = svg.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, sc: svg._scale };
  }
  function nearestMark(px, onlyNear) {
    var prof = P.prof, sc = px.sc;
    if (!prof || !prof.wpMarks || !sc) return null;
    var best = null, bd = 1e9;
    prof.wpMarks.forEach(function (w) {
      var dx = Math.abs(sc.x(w.d) - px.x), dy = Math.abs(sc.y(w.amsl) - px.y);
      var dd = onlyNear ? (dx < 14 && dy < 14 ? dx + dy : 1e9) : dx;
      if (dd < bd) { bd = dd; best = w; }
    });
    return bd < 1e9 ? best : null;
  }
  $('p-profile').addEventListener('pointerdown', function (e) {
    var px = profPoint(e), w = nearestMark(px, true);
    if (!w || w.seq === 0) {
      w = nearestMark(px, false);
      if (!w) return;
      if (w.seq === 0) { P.homeSel = true; P.sel = -1; } else { P.homeSel = false; P.sel = w.seq - 1; }
      render();
      return;
    }
    var it = P.items[w.seq - 1];
    P.homeSel = false; P.sel = w.seq - 1;
    if (!it || !cmdOf(it.cmd).alt) { render(); return; }
    drag = { w: w, it: it, y0: px.y, sc: px.sc, moved: false, amsl: w.amsl };
    this.setPointerCapture(e.pointerId);
    render();
  });
  $('p-profile').addEventListener('pointermove', function (e) {
    if (!drag) return;
    var px = profPoint(e), sc = drag.sc;
    if (!drag.moved && Math.abs(px.y - drag.y0) < 3) return;
    drag.moved = true;
    var y = Math.max(sc.T, Math.min(sc.B, px.y));
    drag.amsl = Math.round(sc.minA + (sc.B - y) / (sc.B - sc.T) * (sc.maxA - sc.minA));
    var c = $('p-profile').querySelector('circle[data-seq="' + drag.w.seq + '"]');
    if (c) c.setAttribute('cy', sc.y(drag.amsl));
    var t = $('p-profile').querySelector('.dragtxt');
    if (!t) { t = document.createElementNS('http://www.w3.org/2000/svg', 'text'); t.setAttribute('class', 'dragtxt'); $('p-profile').appendChild(t); }
    var alt = altFor(drag.it, drag.amsl, drag.w.terrain);
    t.textContent = U.a(alt) + ' ' + (FRAME_SHORT[drag.it.frame] || '') + ' · ' + U.a(drag.amsl - drag.w.terrain) + ' above ground';
    t.setAttribute('x', Math.min(sc.x(drag.w.d) + 10, sc.R - 260));
    t.setAttribute('y', Math.max(sc.T + 12, sc.y(drag.amsl) - 8));
  });
  function endDrag() {
    if (!drag) return;
    var d = drag;
    drag = null;
    if (d.moved) {
      pushUndo();
      d.it.alt = Math.round(altFor(d.it, d.amsl, d.w.terrain));
      changed();
    } else render();
  }
  $('p-profile').addEventListener('pointerup', endDrag);
  $('p-profile').addEventListener('pointercancel', function () { drag = null; render(); });
  /** The item altitude that puts it at a given height above sea level, in the item's own reference. */
  function altFor(it, amsl, terrain) {
    if (it.frame === 0) return amsl;
    if (it.frame === 10) return amsl - terrain;
    var h = homeAmsl();
    return amsl - (h != null ? h : 0);
  }

  // status + buttons -----------------------------------------------
  function renderStatus() {
    var el = $('p-status'), a = Ops.active();
    if (P.busy) { el.innerHTML = '<b>' + (P.busy.op === 'write' ? 'Writing' : 'Reading') + '… ' + Math.round(P.busy.pct || 0) + '%</b> · ' + esc(P.busy.text || ''); return; }
    if (!P.items.length) { el.textContent = ''; return; }
    var same = P.baseline && P.baseline === sig();
    el.innerHTML = same ? 'Matches the mission on <b>' + esc(P.baselineFrom) + '</b>' : '<b class="lv-caution">Draft</b> · not on ' + esc(a ? a.name : 'any vehicle') + ' yet';
  }
  function renderButtons(c) {
    c = c || checks();
    var v = target();
    $('p-write').disabled = !c.canWrite;
    $('p-read').disabled = !v || !!P.busy;
    $('p-del').disabled = P.sel < 0;
    $('mp-save').disabled = $('mp-copy').disabled = $('mp-export').disabled = !P.items.length;
  }

  // ---------------------------------------------------------------- files (QGC WPL 110)
  function toWaypoints() {
    var n = function (v, d) { return (+v || 0).toFixed(d); };
    var lines = ['QGC WPL 110'];
    var h = P.home || { lat: 0, lon: 0, alt: 0 };
    lines.push(['0', '1', '0', '16', '0', '0', '0', '0', n(h.lat, 8), n(h.lon, 8), n(h.alt != null ? h.alt : (P.prof && P.prof.homeAmsl) || 0, 2), '1'].join('\t'));
    P.items.forEach(function (it, i) {
      lines.push([i + 1, 0, it.frame, it.cmd, n(it.p1, 6), n(it.p2, 6), n(it.p3, 6), n(it.p4, 6), n(it.lat, 8), n(it.lon, 8), n(it.alt, 2), 1].join('\t'));
    });
    return lines.join('\r\n') + '\r\n';
  }
  function fromWaypoints(text) {
    var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
    if (!/^QGC WPL 1[01]0/.test(lines[0] || '')) throw new Error('not a QGC WPL waypoint file');
    var home = null, items = [];
    var frameMap = { 0: 0, 3: 3, 10: 10, 5: 0, 6: 3, 11: 10, 2: 3 };
    lines.slice(1).forEach(function (l, k) {
      var f = l.trim().split(/\s+/);
      if (f.length < 12) throw new Error('line ' + (k + 2) + ' has ' + f.length + ' fields');
      var it = { cmd: +f[3], frame: frameMap[+f[2]] != null ? frameMap[+f[2]] : 3, p1: +f[4], p2: +f[5], p3: +f[6], p4: +f[7], lat: +f[8], lon: +f[9], alt: +f[10] };
      if (+f[0] === 0 && !items.length && home === null) { home = (it.lat || it.lon) ? { lat: it.lat, lon: it.lon, alt: it.alt || null } : null; return; }
      items.push(normItem(it));
    });
    return { home: home, items: items };
  }
  // ---------------------------------------------------------------- mission library
  // Files are written by Mission Planner, not downloaded by the page: WebView2's download panel opens
  // off screen in a DPI-unaware window, and the library keeps every mission in one known folder.
  var MP = { open: false, list: [], root: '', src: '', q: '', armed: null };
  function missionPanel(open) {
    MP.open = open;
    $('mpanel').hidden = !open;
    $('p-missions').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('p-missions').classList.toggle('on', open);
    if (!open) return;
    var r = $('p-missions').getBoundingClientRect();
    $('mpanel').style.top = (r.bottom + 6) + 'px';
    $('mpanel').style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    send({ type: 'missionList' });
    renderMissions();
    $('mp-q').focus();
  }
  function routeM() { return P.prof && P.profRev === P.rev && P.prof.totalM ? P.prof.totalM : 0; }
  function saveToLibrary(copy) {
    if (!P.items.length) return;
    // a copy gets its own name, and the draft continues as the copy
    // the name typed in the panel becomes the mission's name when it is saved (the left label follows)
    var typed = ($('p-name').value || '').trim();
    if (typed && typed !== P.name) { pushUndo(); P.name = typed; }
    if (copy) { pushUndo(); P.name = /\bcopy$/.test(P.name) ? P.name + ' 2' : P.name + ' copy'; }
    save(); renderToolbar();
    send({ type: 'missionSave', source: 'saved', name: P.name, text: toWaypoints(), items: P.items.length, routeM: routeM(), replaceId: copy ? null : P.repoId || null });
    P.savingSig = sig();
  }
  /** Copies of what went to or came from a vehicle, kept without asking. */
  function archive(source, vehicle, text, items) {
    send({ type: 'missionSave', source: source, vehicle: vehicle, name: (vehicle || 'Vehicle') + ' mission', text: text, items: items, routeM: routeM() });
  }
  function applyMission(text, name, id, source) {
    var d = fromWaypoints(text);
    pushUndo();
    P.items = d.items; P.home = d.home || P.home; P.sel = P.items.length ? 0 : -1; P.homeSel = false;
    P.name = name || 'Mission';
    P.repoId = source === 'saved' ? id : null;
    P.savedSig = source === 'saved' ? sig() : null;
    P.loadedOnce = true;
    changed(); fit();
    return d;
  }
  Ops.on('missionList', function (m) { MP.list = m.items || []; MP.root = m.root || ''; renderMissions(); });
  Ops.on('missionData', function (m) {
    try {
      var d = applyMission(m.text, m.name, m.id, m.source);
      missionPanel(false);
      Ops.toast('Loaded "' + P.name + '": ' + d.items.length + ' items' + (d.home ? '' : ' (no home in it)') + '. Ctrl+Z restores the previous draft.', 5000);
    } catch (e) { Ops.toast('Could not load "' + (m.name || '') + '": ' + e.message, 7000); }
  });
  Ops.on('missionResult', function (m) {
    if (m.op === 'save' && m.ok) { P.repoId = m.id; P.savedSig = P.savingSig; save(); renderStatus(); renderMissions(); }
    Ops.toast(m.text, m.ok ? 3000 : 7000);
  });
  function ago(iso) {
    var t = Date.parse(iso);
    if (!t) return '';
    var s = (Date.now() - t) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    var d = new Date(t), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return (s < 86400 ? '' : d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ') + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  var TAG = { saved: 'SAVED', written: 'WRITTEN', read: 'READ', imported: 'FILE' };
  function renderMissions() {
    var last = lastSession();
    $('mp-cur').innerHTML = 'Draft: <b>' + esc(P.name) + '</b> · ' + P.items.length + ' items' +
      (P.repoId ? (P.savedSig === sig() ? ' · saved' : ' · <span class="lv-caution">changed since saved</span>') : ' · not saved') +
      (last ? '<div class="mp-last">Last session: <b>' + esc(last.name || 'Untitled mission') + '</b> · ' + last.items.length + ' items' +
        (last.keptUtc ? ' · ' + ago(last.keptUtc) : '') + ' <button id="mp-last" class="pbtn">Restore</button></div>' : '');
    if (last) $('mp-last').onclick = function () { restoreLast(); missionPanel(false); };
    if (!MP.open) return;
    var q = MP.q.toLowerCase();
    var rows = MP.list.filter(function (e) {
      return (!MP.src || e.source === MP.src) && (!q || (e.name || '').toLowerCase().indexOf(q) >= 0 || (e.vehicle || '').toLowerCase().indexOf(q) >= 0);
    });
    var html = rows.map(function (e) {
      var who = e.source === 'written' ? ' to ' + (e.vehicle || '?') : e.source === 'read' ? ' from ' + (e.vehicle || '?') : '';
      return '<div class="mp-item' + (e.id === P.repoId ? ' cur' : '') + '"><div class="nm" title="' + esc(e.id) + '">' + esc(e.name || e.id) + '</div>' +
        '<div class="acts"><button class="load" data-id="' + esc(e.id) + '">Load</button>' +
        '<button class="rm' + (MP.armed === e.id ? ' arm' : '') + '" data-rm="' + esc(e.id) + '" aria-label="Remove ' + esc(e.name || e.id) + '">' + (MP.armed === e.id ? 'Remove?' : '×') + '</button></div>' +
        '<div class="meta"><span class="tag ' + esc(e.source) + '">' + (TAG[e.source] || esc(e.source).toUpperCase()) + '</span>' + esc(who) + ' ' + ago(e.savedUtc) +
        ' · ' + e.items + ' items' + (e.routeM ? ' · ' + Ops.fmtDist(e.routeM) : '') + '</div></div>';
    }).join('') || '<div class="lp-note" style="padding:6px 0">' + (MP.list.length ? 'No mission matches.' :
      'The library is empty. Save the draft here; missions read from or written to a vehicle are kept automatically.') + '</div>';
    setHtml($('mp-list'), html);
    $('mp-root').textContent = MP.root;
    $('mp-root').title = MP.root;
  }
  $('p-missions').onclick = function (e) { e.stopPropagation(); missionPanel(!MP.open); };
  $('mp-x').onclick = function () { missionPanel(false); };
  document.addEventListener('mousedown', function (e) {
    if (MP.open && !$('mpanel').contains(e.target) && !$('p-missions').contains(e.target) && !(e.target.closest && e.target.closest('.osel-pop'))) missionPanel(false);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && MP.open && $('modal').hidden) missionPanel(false); });
  $('mp-q').oninput = function () { MP.q = this.value; renderMissions(); };
  $('mp-src').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-src]');
    if (!b) return;
    MP.src = b.dataset.src;
    this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
    renderMissions();
  });
  $('mp-list').addEventListener('click', function (e) {
    var l = e.target.closest('button.load'), r = e.target.closest('button.rm');
    if (l) send({ type: 'missionLoad', id: l.dataset.id });
    if (r) {
      // two clicks: the first arms it, the second removes (it goes to the folder's _removed, not away)
      if (MP.armed === r.dataset.rm) { send({ type: 'missionRemove', id: r.dataset.rm }); MP.armed = null; }
      else { MP.armed = r.dataset.rm; setTimeout(function () { if (MP.armed === r.dataset.rm) { MP.armed = null; renderMissions(); } }, 4000); }
      renderMissions();
    }
  });
  $('mp-save').onclick = function () { saveToLibrary(false); };
  $('mp-copy').onclick = function () { saveToLibrary(true); };
  $('mp-open').onclick = function () { send({ type: 'missionOpen' }); };
  $('mp-export').onclick = function () { send({ type: 'missionExport', text: toWaypoints(), name: P.name }); };
  $('mp-folder').onclick = function () { send({ type: 'missionFolder' }); };
  $('mp-new').onclick = function () { newMission(); missionPanel(false); };

  // ---------------------------------------------------------------- wiring
  $('p-add').onclick = addItem;
  $('p-del').onclick = delSel;
  $('p-read').onclick = readFromVehicle;
  $('p-write').onclick = writeToVehicle;
  $('p-addmode').onclick = function () { setMode(!P.addMode); };
  function newMission() {
    if (!P.items.length && !P.home && !P.fp) return;
    var had = !!P.fp;
    pushUndo(had);
    if (Ops.survey) Ops.survey.forget();
    P.fp = null; P.slot = null; P.sep = null;
    var v = Ops.active();
    P.items = []; P.surveys = {}; P.sel = -1; P.homeSel = false; P.name = 'Untitled mission'; P.loadedOnce = true; P.repoId = null; P.savedSig = null;
    P.home = v && v.home ? { lat: v.home.lat, lon: v.home.lon, alt: v.home.alt != null ? v.home.alt : null } : null;
    changed();
    Ops.toast(had ? 'New mission. The fleet plan is closed; Ctrl+Z brings it back.' : 'New mission. Ctrl+Z brings the previous one back.');
  }
  $('p-name').onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); saveToLibrary(false); } };
  $('p-namebtn').onclick = function () { missionPanel(true); setTimeout(function () { $('p-name').select(); }, 0); };
  $('p-veh').onchange = function () {
    if (!this.value) return;
    if (this.value.indexOf('g:') === 0) { P.writeGroup = this.value.slice(2); render(); return; }
    P.writeGroup = null;
    send({ type: 'select', key: this.value });
  };
  /** Connected vehicles of the chosen fleet group, in fleet order. */
  function groupKeys() {
    var g = (Ops.fleetGroups ? Ops.fleetGroups() : []).filter(function (x) { return x.id === P.writeGroup; })[0];
    var vs = (Ops.state() || {}).vehicles || [];
    return g ? vs.filter(function (v) { return g.keys.indexOf(v.key) >= 0 && v.connected; }) : [];
  }
  $('p-alt').onchange = function () { var v = parseFloat(this.value); if (isFinite(v)) Ops.store('opsgcs.plan.altm', String(Math.round(U.aIn(v) * 100) / 100)); };
  U.onChange(function () { unitLabels(); showNewAlt(); edSig = ''; mapSig = ''; render(); });
  unitLabels();
  $('p-type').innerHTML = ORDER.map(function (k) { return '<option value="' + k + '">' + CMDS[k].n + '</option>'; }).join('');
  $('p-type').value = Ops.store('opsgcs.plan.type') || '16';
  if (!$('p-type').value) $('p-type').value = '16';
  $('p-type').onchange = function () { Ops.store('opsgcs.plan.type', this.value); };
  $('p-frame').onchange = function () { Ops.store('opsgcs.plan.frame', this.value); };

  document.addEventListener('keydown', function (e) {
    if (Ops.screen() !== 'PLAN' || !$('modal').hidden) return;
    var typing = /INPUT|SELECT|TEXTAREA/.test((document.activeElement || {}).tagName || '');
    if (e.key === 'Escape' && P.addMode) { setMode(false); return; }
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (e.key === 'Delete') { delSel(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      var n = P.items.length;
      if (!n) return;
      P.homeSel = false;
      P.sel = Math.max(0, Math.min(n - 1, (P.sel < 0 ? -1 : P.sel) + (e.key === 'ArrowDown' ? 1 : -1)));
      render();
    }
  });

  function applyDefaults(d) {
    var first = !P.defaultsSeen;
    P.defaultsSeen = true;
    for (var k in d) P.defaults[k] = d[k];
    if (first) {
      // older builds stored the field as typed (metres then)
      if (Ops.store('opsgcs.plan.altm') == null && isFinite(parseFloat(Ops.store('opsgcs.plan.alt')))) Ops.store('opsgcs.plan.altm', Ops.store('opsgcs.plan.alt'));
      showNewAlt();
      var fr = Ops.store('opsgcs.plan.frame') || (P.defaults.defaultFrame || 'REL').toUpperCase();
      $('p-frame').value = FRAMES[fr] != null ? fr : 'REL';
    }
  }

  function fit() {
    var pts = [];
    if (P.home) pts.push([P.home.lat, P.home.lon]);
    P.items.forEach(function (it) { if (hasPos(it)) pts.push([it.lat, it.lon]); });
    if (!pts.length) return false;
    if (pts.length === 1) map.setView(pts[0], Math.max(map.getZoom(), 14));
    else map.fitBounds(pts, { padding: [50, 50], maxZoom: 17 });
    return true;
  }
  function fitFleet() {
    var pts = [];
    parts().forEach(function (k) { P.fp.plans[k].items.forEach(function (it) { if (hasPos(it)) pts.push([it.lat, it.lon]); }); });
    if (pts.length) map.fitBounds(pts, { padding: [50, 50], maxZoom: 17 });
  }
  Ops.planFit = fit;
  Ops.planAddMode = function () { return !!P.addMode; };
  Ops.planSetAddMode = function (on) { if (!!P.addMode !== !!on) setMode(!!on); };
  Ops.planPushUndo = pushUndo;
  Ops.planChanged = function (keepProfile) { changed(keepProfile); };
  Ops.planMeta = function () { return { home: P.home, items: P.items, defaults: P.defaults, flown: flownPos, prof: P.prof && P.profRev === P.rev ? P.prof : null }; };
  /** Adds a waypoint or a target (DO_SET_ROI on the ground) after the selected item; used by the coordinate cursor. */
  Ops.planAddPoint = function (lat, lon, kind, opts) {
    opts = opts || {};
    if (!P.home) {
      var v = Ops.active();
      if (v && v.home) P.home = { lat: v.home.lat, lon: v.home.lon, alt: v.home.alt != null ? v.home.alt : null };
    }
    if (!P.home) {
      addAt({ lat: lat, lng: lon });
      return 'No home yet: this point is now Home. Pin the next point to add a waypoint.';
    }
    var it = newItem(kind === 'target' ? 201 : kind === 'land' ? 21 : 16, lat, lon);
    if (kind === 'target') { it.frame = 10; it.alt = 0; if (opts.name) it.note = opts.name; }
    if (kind === 'land') { it.frame = 3; it.alt = 0; }
    insertAfterSel(it, !!opts.noZone);
    return (kind === 'target' ? 'Camera point (DO_SET_ROI' + (opts.name ? ' on ' + opts.name : '') + ') added as item ' : kind === 'land' ? 'LAND added as item ' : 'Waypoint added as item ') + (P.sel + 1) +
      (Ops.screen() === 'PLAN' ? '.' : ' of the PLAN draft.');
  };
  // ---------------------------------------------------------------- surveys (survey.js)
  /** Where a survey goes: ahead of the landing sequence (DO_LAND_START or the final RTL / LAND / VTOL_LAND), else at the end. */
  function landingStart() {
    var li = lastNav();
    if (li < 0 || [20, 21, 85].indexOf(P.items[li].cmd) < 0) return P.items.length;
    for (var i = li - 1; i >= 0; i--) if (P.items[i].cmd === 189) return i;
    return li;
  }
  Ops.planSurvey = {
    max: MAX_ITEMS,
    get: function (id) { return P.surveys[id] ? JSON.parse(JSON.stringify(P.surveys[id])) : null; },
    count: function () { return Object.keys(P.surveys).length; },
    othersCount: function (id) { return P.items.filter(function (it) { return !id || it.sv !== id; }).length; },
    /**
     * A fleet survey's missions: one draft per vehicle, replacing the fleet plan of the same id. One undo step, which
     * any of the vehicles' drafts can take back. plans: [{key, name, color, airframe, cruise, home, items}] in START order.
     */
    putFleet: function (id, name, def, plans) {
      pushUndo(true);
      var back = P.undo, a = Ops.active();
      P.fp = { id: id, name: name, def: JSON.parse(JSON.stringify(def)), plans: {} };
      P.slot = null; P.sep = null; P.svEdit = null;
      plans.forEach(function (p, i) {
        P.fp.plans[p.key] = { name: name + ' · ' + p.name, home: p.home, surveys: {}, undo: back.slice(),
          items: p.items.map(function (it) { var sv = it.sv; it = normItem(it); it.sv = sv ? id : undefined; return it; }),
          part: { order: i, name: p.name, color: p.color, airframe: p.airframe, cruise: p.cruise } };
      });
      var first = plans.filter(function (p) { return a && p.key === a.key; })[0] || plans[0];
      loadSlot(first.key);
      // the host takes a moment to select it: until then the draft on screen is not the active vehicle's, and Write is locked
      if (!a || a.key !== first.key) { P.expect = { key: first.key, until: Date.now() + 3000 }; send({ type: 'select', key: first.key }); }
      fitFleet();
    },
    fleet: function () { return P.fp ? { id: P.fp.id, name: P.fp.name, def: JSON.parse(JSON.stringify(P.fp.def)) } : null; },
    ofSelected: function () { var it = P.homeSel ? null : P.items[P.sel]; return it && it.sv && (P.surveys[it.sv] || (P.fp && P.fp.id === it.sv)) ? it.sv : null; },
    homeAmsl: homeAmsl,
    defaults: function () { return { alt: defAlt(), frame: defFrame() }; },
    airframe: function () { return airframe(Ops.active()); },
    editing: function (id) { P.svEdit = id || null; render(); },
    addMode: function (on) { if (P.addMode !== on) setMode(on); },
    /**
     * Puts a survey's items in the draft, as one undo step: in place of its earlier items, else ahead of the landing.
     * ends: 'land' adds a takeoff and the airframe's own landing, 'rtl' a takeoff and RTL; only what is missing.
     */
    put: function (id, def, items, ends) {
      pushUndo();
      if (!P.home) { var v0 = Ops.active(); if (v0 && v0.home) P.home = { lat: v0.home.lat, lon: v0.home.lon, alt: v0.home.alt != null ? v0.home.alt : null }; }
      var old = P.items, at = -1, kept = [], newSeq = {}, n = items.length;
      old.forEach(function (it, i) {
        if (it.sv === id) { if (at < 0) at = kept.length; return; }
        kept.push(it);
        newSeq[i + 1] = kept.length;
      });
      P.items = kept;
      if (at < 0) at = landingStart();
      // DO_JUMP targets follow the items they pointed at; one that pointed into the old lanes goes to the survey's start
      kept.forEach(function (it) {
        if (it.cmd !== 177 || it.p1 < 1 || it.p1 > old.length) return;
        var t = newSeq[it.p1];
        it.p1 = !t ? at + 1 : t > at ? t + n : t;
      });
      P.items = kept.slice(0, at).concat(items.map(function (it) { it = normItem(it); it.sv = id; return it; }), kept.slice(at));
      P.surveys[id] = JSON.parse(JSON.stringify(def));
      var v = Ops.active(), af = airframe(v), added = [], rover = v && v.vclass === 'Rover';
      if (ends && !rover) {
        if (!hasTakeoff()) {
          P.items.unshift({ cmd: af === 'quad' ? 84 : 22, frame: 3, lat: 0, lon: 0, alt: 30, p1: af === 'fw' ? 15 : 0, p2: 0, p3: 0, p4: 0 });
          renumberJumps(0, 1);
          at++;
          added.push('take-off');
        }
        var li = lastNav();
        if (li < 0 || [20, 21, 85].indexOf(P.items[li].cmd) < 0) {
          var h = P.home ? { lat: P.home.lat, lon: P.home.lon } : null;
          if (ends === 'rtl' || !h || !af || af === 'copter') P.items.push({ cmd: 20, frame: 3, lat: 0, lon: 0, alt: 0, p1: 0, p2: 0, p3: 0, p4: 0 });
          else {
            var wh = windHdg(v), le = items.filter(flownPos).pop();
            landSeqAt(h, wh != null ? wh : le ? brgOf(le.lat, le.lon, h.lat, h.lon) : 0, af).forEach(function (x) { P.items.push(x); });
          }
          added.push(ends === 'rtl' ? 'RTL' : 'landing');
        }
      }
      P.sel = at; P.homeSel = false; P.svEdit = null;
      changed();
      return { at: at + 1, added: added };
    }
  };
  Ops.planHome = function () { return P.home ? { lat: P.home.lat, lon: P.home.lon } : null; };

  // ---------------------------------------------------------------- landing blocks (landing.js)
  /** The primary landing in the draft: [from, to] item indexes (its DO_LAND_START when it has one, to the touchdown / RTL). */
  function primaryRange() {
    var li = lastNav();
    if (li < 0 || [20, 21, 85].indexOf(P.items[li].cmd) < 0) return null;
    var from = li;
    if (P.items[li].lb === 'p') { while (from > 0 && P.items[from - 1].lb === 'p') from--; return [from, li]; }
    // an older block: back to its DO_LAND_START over approach items only (at most 6), else just the landing item
    for (var i = li - 1; i >= 0 && li - i <= 6; i--) {
      var c = P.items[i].cmd;
      if (c === 189) { from = i; break; }
      if ([16, 31, 178].indexOf(c) < 0) break;
    }
    return [from, li];
  }
  Ops.planLanding = {
    home: function () { return P.home ? { lat: P.home.lat, lon: P.home.lon } : null; },
    addMode: function (on) { if (P.addMode !== on) setMode(on); },
    /** Where the aircraft comes from towards the site: the last flown point before the landing. */
    comingFrom: function (site) {
      var r = primaryRange(), end = r ? r[0] : P.items.length;
      for (var i = end - 1; i >= 0; i--) { var it = P.items[i]; if (flownPos(it) && (!site || dist(it.lat, it.lon, site.lat, site.lon) > 50)) return { lat: it.lat, lon: it.lon }; }
      return null;
    },
    info: function () {
      var r = primaryRange(), n = 0;
      if (r) for (var i = r[1] + 1; i < P.items.length; i++) if (P.items[i].cmd === 189) n++;
      return { primary: r ? { from: r[0] + 1, to: r[1] + 1, cmd: P.items[r[1]].cmd } : null, alternates: n };
    },
    /** role 'primary' replaces the primary landing (or goes at the end), 'alternate' goes after everything. One undo step. */
    put: function (role, items, af) {
      pushUndo();
      if (!P.home) { var v0 = Ops.active(); if (v0 && v0.home) P.home = { lat: v0.home.lat, lon: v0.home.lon, alt: v0.home.alt != null ? v0.home.alt : null }; }
      var tag = role === 'alternate' ? 'a' + Date.now().toString(36) : 'p';
      var add = items.map(function (x) { var it = normItem(x); it.lb = tag; return it; }), at;
      if (role === 'alternate') { at = P.items.length; P.items = P.items.concat(add); }
      else {
        var r = primaryRange();
        at = r ? r[0] : P.items.length;
        var gone = r ? r[1] - r[0] + 1 : 0;
        P.items.splice.apply(P.items, [at, gone].concat(add));
        renumberJumps(at + gone, add.length - gone);
      }
      P.sel = at + add.length - 1; P.homeSel = false;
      changed();
      return { from: at + 1, to: at + add.length };
    }
  };

  var lastKey = null;
  Ops.onState(function (st) {
    if (st.planDefaults) applyDefaults(st.planDefaults);
    var a = Ops.active();
    // first time PLAN has a vehicle and no draft: start from what Mission Planner holds for it
    if (Ops.screen() === 'PLAN' && a && !P.loadedOnce && a.key !== lastKey) { lastKey = a.key; send({ type: 'planGet', key: a.key, fromVehicle: false }); }
    if (Ops.screen() === 'PLAN' && syncSlot()) return;
    if (Ops.screen() === 'PLAN') { renderToolbar(); var c = checks(); renderFleet(c); renderStatus(); renderChecks(c); renderButtons(c); }
  });
  Ops.onScreen(function (name) {
    if (name === 'PLAN') {
      lyr.addTo(map);
      lyrLos.addTo(map);
      losSig = '';
      var a = Ops.active();
      if (a && !P.loadedOnce) { lastKey = a.key; send({ type: 'planGet', key: a.key, fromVehicle: false }); }
      edSig = ''; mapSig = '';
      requestProfile();
      render();
      if (!fit() && a && a.hasPos) map.setView([a.lat, a.lon], 13);
    } else {
      map.removeLayer(lyr);
      map.removeLayer(lyrLos);
      if (P.addMode) setMode(false);
    }
  });

  applyDefaults(P.defaults);
  startEmpty();
})();
