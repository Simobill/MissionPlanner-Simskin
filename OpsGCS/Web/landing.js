/* HCDI GCS · LANDING (PLAN): the landing block each airframe flies, built from the aircraft's own figures.
   Mirrors Core/LandingBlocks.cs (keep the two in step; tools/landing-check.js runs the reference cases of
   LandingBlocksTests against this file).

   Order in a mission: the mission, then the PRIMARY block (flown at the end), then ALTERNATE blocks. Every flying block
   starts with DO_LAND_START at the point where the block starts: ArduPilot jumps to the DO_LAND_START nearest the
   aircraft (Plane RTL_AUTOLAND, Copter Auto RTL and failsafes, LAND here), so an alternate is reached only that way.
     fw      DO_LAND_START · LOITER_TO_ALT (down to the pattern height, leaves on the tangent) · final WP · NAV_LAND
     quad    DO_LAND_START · entry WP into the wind · VTOL_LAND
     copter  DO_LAND_START · WP over the pad (2 s) · NAV_LAND (p2 precision landing)
     rover / boat   DO_CHANGE_SPEED slow · gate WP · recovery WP (no DO_LAND_START in Rover: one recovery only) */
(function () {
  'use strict';
  var Ops = window.Ops;
  if (!Ops) return;
  var G = 9.81, D2R = Math.PI / 180, R_E = 6371000;

  // ---------------------------------------------------------------- the generator (as Core/LandingBlocks.cs)
  function norm(d) { d %= 360; return d < 0 ? d + 360 : d; }
  function up50(m) { return Math.ceil(m / 50 - 1e-9) * 50; }
  function dest(lat, lon, az, m) {
    var d = m / R_E, b = az * D2R, p1 = lat * D2R, l1 = lon * D2R;
    var p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    var l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return { lat: p2 / D2R, lon: ((l2 / D2R + 540) % 360) - 180 };
  }
  function prof(o) {
    var p = { cruiseMs: 20, approachMs: 0, bankDeg: 30, loiterRadiusM: 80, glideDeg: 5, abortAltM: 30, approachAltM: 0, qRtlAltM: 15, qTransDecel: 2, precisionLand: false, slowMs: 1.5, gateM: 30 };
    for (var k in o || {}) if (o[k] != null && p.hasOwnProperty(k)) p[k] = o[k];
    return p;
  }
  function approachSpeed(p) { return p.approachMs > 0 ? p.approachMs : Math.max(8, 0.8 * p.cruiseMs); }
  function turnRadius(p) { var b = Math.max(15, Math.min(30, p.bankDeg)) * D2R; return Math.max(Math.abs(p.loiterRadiusM), p.cruiseMs * p.cruiseMs / (G * Math.tan(b))); }
  function finalM(p) { return up50(Math.max(400, 4 * turnRadius(p), 25 * approachSpeed(p))); }
  function entryM(p) { var d = p.qTransDecel > 0.2 ? p.qTransDecel : 2; return up50(Math.max(300, 3 * turnRadius(p), p.cruiseMs * p.cruiseMs / (2 * d) + 10 * p.cruiseMs)); }
  function heading(windFrom, windMs, comingIn) { return windFrom != null && (windMs == null ? 3 : windMs) > 2 ? norm(windFrom) : norm(comingIn); }
  function item(cmd, ll, alt, role, ps) {
    var it = { cmd: cmd, frame: 3, lat: ll ? ll.lat : 0, lon: ll ? ll.lon : 0, alt: alt, p1: 0, p2: 0, p3: 0, p4: 0, role: role };
    for (var k in ps || {}) it[k] = ps[k];
    return it;
  }
  function round1(x) { return Math.round(x * 10) / 10; }

  /** site {lat, lon, hdg, groundRel}; o: profile figures. Returns {airframe, items, notes, radiusM, approachMs, finalM, finalAltM, patternM, patternAltM, glideDeg}. */
  function build(af, site, o) {
    if (!site || (!site.lat && !site.lon)) throw new Error('the landing site has no position');
    var p = prof(o), s = { lat: site.lat, lon: site.lon, hdg: norm(site.hdg || 0), g: site.groundRel || 0 };
    var back = function (m) { return dest(s.lat, s.lon, s.hdg + 180, m); };
    var b = { airframe: af, heading: s.hdg, items: [], notes: [], radiusM: 0, approachMs: 0, finalM: 0, finalAltM: 0, patternM: 0, patternAltM: 0, glideDeg: 0 };
    if (af === 'fw') {
      var tan = Math.tan(Math.max(2, Math.min(8, p.glideDeg)) * D2R), abort = Math.max(15, p.abortAltM);
      b.radiusM = turnRadius(p); b.approachMs = approachSpeed(p); b.finalM = finalM(p);
      b.finalAltM = Math.round(Math.max(30, b.finalM * tan));
      b.patternM = b.finalM + up50(Math.max(300, 3 * b.radiusM));
      b.patternAltM = Math.round(b.finalAltM + (b.patternM - b.finalM) * tan);
      b.glideDeg = round1(Math.atan2(b.finalAltM, b.finalM) / D2R);
      var f = back(b.finalM), c = back(b.patternM);
      b.items.push(item(189, c, 0, 'start'));
      b.items.push(item(31, c, s.g + b.patternAltM, 'pattern', { p2: Math.round(b.radiusM), p4: 1 }));
      b.items.push(item(16, f, s.g + b.finalAltM, 'final'));
      b.items.push(item(21, s, s.g, 'touchdown', { p1: abort }));
      b.notes.push('Circles down to ' + b.patternAltM + ' m, ' + b.patternM + ' m out, then a ' + b.finalM + ' m final on a ' + b.glideDeg + '° glide at ' + round1(b.approachMs) + ' m/s.');
      b.notes.push('A go-around (DO_GO_AROUND, or throttle above LAND_ABORT_THR) climbs to ' + abort + ' m and flies the block again from DO_LAND_START.');
      b.notes.push('RTL lands here only with RTL_AUTOLAND 1 (after circling home) or 2 (straight to the nearest DO_LAND_START).');
    } else if (af === 'quad') {
      b.radiusM = turnRadius(p); b.approachMs = p.cruiseMs; b.finalM = entryM(p);
      b.finalAltM = Math.round(Math.max(p.approachAltM > 0 ? p.approachAltM : 40, p.qRtlAltM + 10));
      b.patternM = b.finalM; b.patternAltM = b.finalAltM;
      var e = back(b.finalM);
      b.items.push(item(189, e, 0, 'start'));
      b.items.push(item(16, e, s.g + b.finalAltM, 'final'));
      b.items.push(item(85, s, s.g, 'touchdown'));
      b.notes.push('Enters ' + b.finalM + ' m out at ' + b.finalAltM + ' m heading into the landing, slows on the fixed-wing approach, then lands vertically.');
      b.notes.push('With Q_OPTIONS bit 16 set it changes to hover at the entry point and flies the rest as a multicopter.');
      b.notes.push('RTL lands vertically only with Q_RTL_MODE 1 or 3; RTL_AUTOLAND 2 uses this block.');
    } else if (af === 'copter') {
      b.finalAltM = Math.round(p.approachAltM > 0 ? p.approachAltM : 20); b.patternAltM = b.finalAltM;
      b.items.push(item(189, s, 0, 'start'));
      b.items.push(item(16, s, s.g + b.finalAltM, 'final', { p1: 2 }));
      b.items.push(item(21, s, s.g, 'touchdown', { p2: p.precisionLand ? 1 : 0 }));
      b.notes.push('Stops ' + b.finalAltM + ' m over the pad for 2 s, then lands straight down (LAND_SPEED near the ground).');
      if (p.precisionLand) b.notes.push('Precision landing on the beacon: needs PLND_ENABLED and a target sensor; without a target it lands normally.');
      b.notes.push('Auto RTL mode and failsafes set to use DO_LAND_START fly the nearest block.');
    } else if (af === 'rover' || af === 'boat') {
      b.finalM = Math.max(10, p.gateM); b.approachMs = Math.max(0.3, p.slowMs);
      b.items.push(item(178, null, 0, 'speed', { p1: 1, p2: round1(b.approachMs), p3: -1 }));
      b.items.push(item(16, back(b.finalM), 0, 'gate'));
      b.items.push(item(16, s, 0, 'touchdown'));
      b.notes.push('Slows to ' + b.approachMs + ' m/s, lines up at the gate ' + b.finalM + ' m out, stops at the recovery point.');
      b.notes.push(af === 'boat' ? 'Set MIS_DONE_BEHAVE 1 so the boat keeps station there (LOITER) when the mission ends.' : 'The mission end holds it there (MIS_DONE_BEHAVE 0, HOLD).');
    } else throw new Error("no landing for airframe '" + af + "'");
    return b;
  }
  /** Seqs (1-based) after the primary touchdown that no DO_LAND_START block reaches (as LandingBlocks.Unreachable). */
  function unreachable(cmds) {
    var bad = [], end = -1, i;
    for (i = 0; i < cmds.length; i++) if (cmds[i] === 21 || cmds[i] === 85 || cmds[i] === 20) { end = i; break; }
    if (end < 0) return bad;
    var inB = false;
    for (i = end + 1; i < cmds.length; i++) {
      if (cmds[i] === 189) { inB = true; continue; }
      if (!inB) bad.push(i + 1);
      if (cmds[i] === 21 || cmds[i] === 85) inB = false;
    }
    return bad;
  }
  /** Profile figures from a vehicle's parameters (state v.landing), as LandingProfile.FromParams; cruise falls back to FLEET. */
  function profileOf(v, af) {
    var l = (v && v.landing) || {}, o = {};
    var cruise = l.AIRSPEED_CRUISE != null ? l.AIRSPEED_CRUISE : l.TRIM_ARSPD_CM != null ? l.TRIM_ARSPD_CM / 100 : null;
    if (af === 'copter') cruise = l.WPNAV_SPEED != null ? l.WPNAV_SPEED / 100 : null;
    if (!(cruise > 1) && v && Ops.endu && af !== 'copter') cruise = Ops.endu.cruiseOf(v);
    if (cruise > 1) o.cruiseMs = cruise;
    if (l.TECS_LAND_ARSPD > 0) o.approachMs = l.TECS_LAND_ARSPD;
    var roll = l.ROLL_LIMIT_DEG != null ? l.ROLL_LIMIT_DEG : l.LIM_ROLL_CD != null ? l.LIM_ROLL_CD / 100 : null;
    if (roll > 5) o.bankDeg = roll;
    if (l.WP_LOITER_RAD != null && Math.abs(l.WP_LOITER_RAD) > 1) o.loiterRadiusM = Math.abs(l.WP_LOITER_RAD);
    if (l.Q_RTL_ALT > 0) o.qRtlAltM = l.Q_RTL_ALT;
    if (l.Q_TRANS_DECEL > 0) o.qTransDecel = l.Q_TRANS_DECEL;
    o.precisionLand = l.PLND_ENABLED > 0;
    return o;
  }
  function airframeOf(v) {
    if (!v) return null;
    if (v.vclass === 'Copter') return 'copter';
    if (v.vclass === 'Plane') return v.landing && (v.landing.vtol || v.landing.Q_ENABLE > 0) ? 'quad' : 'fw';
    if (v.vclass === 'Rover') return v.mavType === 11 || /boat/i.test(v.frameName || '') ? 'boat' : 'rover';
    return null;
  }

  Ops.landing = { build: build, unreachable: unreachable, profileOf: profileOf, airframeOf: airframeOf, heading: heading,
    approachSpeed: function (o) { return approachSpeed(prof(o)); }, turnRadius: function (o) { return turnRadius(prof(o)); } };
  if (typeof module !== 'undefined') module.exports = Ops.landing;

  // ---------------------------------------------------------------- the LANDING tool (PLAN)
  var PL = Ops.planLanding, map = Ops.map, $ = Ops.$, esc = Ops.esc, U = Ops.u;
  if (!PL || !map || !$('p-landing')) return;
  var fly = Ops.flyLanding, COL = '#FF8A8A', ALT = '#F2C46D';
  var AF_NAME = { fw: 'Fixed-wing plane', quad: 'QuadPlane', copter: 'Copter / heli', rover: 'Rover', boat: 'Boat' };
  var S = { open: false, role: 'primary', af: null, afSet: false, site: 'home', pick: null, picking: false, hdgMode: 'wind', hdg: 0,
    o: { glideDeg: 5, abortAltM: 30, approachAltM: 0, precisionLand: false, slowMs: 1.5, gateM: 30 }, groundRel: 0, b: null, err: null };
  var lyr = L.layerGroup();

  function act() { return Ops.active(); }
  function af() { return S.afSet ? S.af : (airframeOf(act()) || S.af || 'fw'); }
  function flies() { var a = af(); return a === 'fw' || a === 'quad' || a === 'copter'; }
  function siteLL() { return S.site === 'pick' ? S.pick : PL.home(); }
  function wind() { var v = act(); return v && v.windFrom != null && v.windMs > 2 ? { from: v.windFrom, ms: v.windMs } : null; }
  function hdgNow() {
    var s = siteLL();
    if (S.hdgMode === 'set') return norm(S.hdg);
    var w = wind();
    if (S.hdgMode === 'wind' && w) return norm(w.from);
    var c = PL.comingFrom(s);
    return c && s ? brg(c.lat, c.lon, s.lat, s.lon) : 0;
  }
  function brg(a, b, c, d) { return norm(Math.atan2((d - b) * Math.cos((a + c) / 2 * D2R), c - a) / D2R); }
  function pad3(n) { n = Math.round(n) % 360; return (n < 10 ? '00' : n < 100 ? '0' : '') + n; }

  function compute() {
    S.b = null; S.err = null;
    var s = siteLL();
    if (!s) { S.err = S.site === 'pick' ? 'Click the map where it should land.' : 'Set home first (or pick the site on the map).'; return; }
    var o = Object.assign({}, profileOf(act(), af()), S.o);
    if (!S.o.precisionLand) o.precisionLand = false;
    try { S.b = build(af(), { lat: s.lat, lon: s.lon, hdg: hdgNow(), groundRel: S.groundRel }, o); } catch (e) { S.err = e.message; }
  }
  /** What the vehicle's parameters say about this block, beyond the block's own notes. */
  function advice() {
    var v = act(), l = (v && v.landing) || {}, a = af(), out = [], info = PL.info();
    if (!v || !v.landing) { out.push(['caution', 'No vehicle parameters: the block uses defaults (cruise ' + U.s(prof(profileOf(v, a)).cruiseMs, 0) + '). Connect the vehicle for its own figures.']); return out; }
    if (a === 'fw') {
      if (!(l.TECS_LAND_ARSPD > 0)) out.push(['caution', 'TECS_LAND_ARSPD not set: the approach assumes 80 % of cruise. Set it just above AIRSPEED_MIN.']);
      if (l.RTL_AUTOLAND == null || l.RTL_AUTOLAND < 1) out.push(['caution', 'RTL_AUTOLAND ' + (l.RTL_AUTOLAND == null ? 'unknown' : l.RTL_AUTOLAND) + ': RTL circles home and never flies this block. Set 2 (straight to the nearest DO_LAND_START) or 1.']);
      else if (info.alternates + (S.role === 'alternate' ? 1 : 0) > 0 && l.RTL_AUTOLAND !== 2) out.push(['caution', 'With alternates, RTL_AUTOLAND 2 flies to the nearest block; 1 circles home first, so the home block wins.']);
      if (l.LAND_FLARE_ALT != null) out.push(['ok', 'Flare at ' + U.a(l.LAND_FLARE_ALT) + ' (LAND_FLARE_ALT).']);
    } else if (a === 'quad') {
      if (!(l.Q_RTL_MODE >= 1)) out.push(['caution', 'Q_RTL_MODE ' + (l.Q_RTL_MODE == null ? 'unknown' : l.Q_RTL_MODE) + ': RTL does not land vertically. Set 1 (or 3 for the airbrake approach).']);
      if (l.Q_OPTIONS != null && (l.Q_OPTIONS & 65536)) out.push(['ok', 'Q_OPTIONS bit 16 set: no fixed-wing approach, it hovers in from the entry point.']);
    } else if (a === 'copter') {
      if (S.o.precisionLand && !(l.PLND_ENABLED > 0)) out.push(['caution', 'Precision landing asked, but PLND_ENABLED is 0: it lands on GPS.']);
    } else if (S.role === 'alternate') out.push(['fail', 'A rover or boat has no DO_LAND_START: an alternate recovery could never be reached.']);
    return out;
  }

  function seg(id, cur, opts) {
    return '<div class="seg full" id="' + id + '">' + opts.map(function (x) { return '<button data-v="' + x[0] + '" class="' + (cur === x[0] ? 'on' : '') + '"' + (x[2] ? ' disabled title="' + esc(x[2]) + '"' : '') + '>' + esc(x[1]) + '</button>'; }).join('') + '</div>';
  }
  function num(id, label, val, min, max, step) { return '<label>' + esc(label) + '<input id="' + id + '" inputmode="decimal" value="' + val + '" data-min="' + min + '" data-max="' + max + '"' + (step ? ' step="' + step + '"' : '') + '></label>'; }

  function render() {
    if (!S.open) return;
    compute();
    var a = af(), info = PL.info(), w = wind(), s = siteLL(), h = $('lb-body');
    $('lb-title').textContent = S.role === 'alternate' ? 'ALTERNATE LANDING' : 'LANDING';
    var html = '<label class="full">AIRFRAME<select id="lb-af">' + ['fw', 'quad', 'copter', 'rover', 'boat'].map(function (k) { return '<option value="' + k + '"' + (k === a ? ' selected' : '') + '>' + AF_NAME[k] + (k === airframeOf(act()) ? ' (this vehicle)' : '') + '</option>'; }).join('') + '</select></label>' +
      seg('lb-role', S.role, [['primary', info.primary ? 'Replace primary' : 'Primary'], ['alternate', 'Alternate', flies() ? (info.primary && info.primary.cmd !== 20 ? '' : 'Add the primary landing first') : 'A rover or boat recovers at one point only']]) +
      seg('lb-site', S.site, [['home', 'At home', PL.home() ? '' : 'No home set'], ['pick', S.pick ? 'Picked site' : 'Pick on map']]) +
      (S.site === 'pick' ? '<div class="sv-draw full"><span>' + (S.picking ? 'Click the map where it lands (the touchdown). Esc stops.' : S.pick ? 'Touchdown ' + S.pick.lat.toFixed(5) + ', ' + S.pick.lon.toFixed(5) + '. Drag the marker to move it.' : '') + '</span>' +
        '<div class="row"><button class="pbtn" id="lb-pick">' + (S.picking ? 'Stop picking' : 'Pick again') + '</button></div></div>' : '') +
      seg('lb-hdg', S.hdgMode, [['wind', w ? 'Into wind ' + pad3(w.from) + '°' : 'Into wind', w ? '' : 'No wind over 2 m/s from the vehicle'], ['in', 'As it comes in'], ['set', 'Heading']]) +
      (S.hdgMode === 'set' ? num('lb-hdgv', 'LANDING HEADING °', Math.round(S.hdg), 0, 359) : '') +
      num('lb-grel', 'FIELD vs HOME m', S.groundRel, -500, 500) ;
    if (a === 'fw') html += num('lb-glide', 'GLIDE °', S.o.glideDeg, 3, 6, 0.5) + num('lb-abort', 'GO-AROUND ALT m', S.o.abortAltM, 15, 150);
    else if (a === 'quad') html += num('lb-appr', 'ENTRY ALT m', S.o.approachAltM || (S.b ? S.b.finalAltM : 40), 10, 300);
    else if (a === 'copter') html += num('lb-appr', 'OVER THE PAD m', S.o.approachAltM || 20, 3, 120) + '<label class="chkrow full"><input type="checkbox" id="lb-prec"' + (S.o.precisionLand ? ' checked' : '') + '> Precision landing on a beacon (PLND)</label>';
    else html += num('lb-slow', 'SLOW TO m/s', S.o.slowMs, 0.3, 10, 0.1) + num('lb-gate', 'GATE m', S.o.gateM, 10, 500);
    h.innerHTML = html;
    // figures, notes and advice
    var b = S.b, rows = [];
    var chk = function (k, t) { return '<div class="chk ' + k + '"><span class="ic">' + (k === 'ok' ? '✓' : '!') + '</span><span>' + esc(t) + '</span></div>'; };
    if (S.err) rows.push(chk('caution', S.err));
    if (b) {
      var fig = a === 'fw' ? [['Approach', U.s(b.approachMs, 1)], ['Turn radius', Ops.fmtDist(b.radiusM)], ['Final', Ops.fmtDist(b.finalM) + ' · ' + U.a(b.finalAltM)], ['Pattern', Ops.fmtDist(b.patternM) + ' · ' + U.a(b.patternAltM)], ['Glide', b.glideDeg + '°'], ['Heading', pad3(b.heading) + '°']]
        : a === 'quad' ? [['Entry', Ops.fmtDist(b.finalM) + ' · ' + U.a(b.finalAltM)], ['Heading', pad3(b.heading) + '°'], ['Turn radius', Ops.fmtDist(b.radiusM)]]
        : a === 'copter' ? [['Over the pad', U.a(b.finalAltM)]]
        : [['Gate', Ops.fmtDist(b.finalM)], ['Speed', U.s(b.approachMs, 1)], ['Heading', pad3(b.heading) + '°']];
      rows.push('<div class="lb-figs mono">' + fig.map(function (f) { return '<span>' + esc(f[0]) + '</span><b>' + esc(f[1]) + '</b>'; }).join('') + '</div>');
      rows.push('<div class="lb-items mono">' + b.items.map(function (it) { return '<span>' + ({ 189: 'DO_LAND_START', 31: 'LOITER_TO_ALT', 16: 'WAYPOINT', 21: 'LAND', 85: 'VTOL_LAND', 178: 'DO_CHANGE_SPEED' })[it.cmd] + '</span><span>' + (it.cmd === 189 || it.cmd === 178 ? '' : U.a(it.alt)) + '</span>'; }).join('') + '</div>');
      b.notes.forEach(function (n) { rows.push(chk('ok', n)); });
    }
    advice().forEach(function (x) { rows.push(chk(x[0], x[1])); });
    // the parameters it wants, with one button (17 Dec); the block itself is added with or without them
    var want = act() && act().connected && Ops.planLandingParams ? Ops.planLandingParams(act()) : [];
    if (want.length) rows.push('<button class="fix" id="lb-par">Set ' + esc(want.map(function (p) { return p.name + ' ' + p.value; }).join(', ')) + ' on ' + esc(act().name) + '</button>');
    $('lb-foot').innerHTML = rows.join('');
    if ($('lb-par')) $('lb-par').onclick = function () { Ops.planSetLandingParams(want); };
    var blocked = !b || (S.role === 'alternate' && (!flies() || !info.primary || info.primary.cmd === 20));
    $('lb-add').disabled = blocked;
    $('lb-add').textContent = S.role === 'alternate' ? 'Add alternate' : info.primary ? 'Replace landing' : 'Add landing';
    wire();
    draw();
    setTimeout(fly.place, 0);
  }
  function wire() {
    var on = function (id, ev, fn) { var e = $(id); if (e) e[ev] = fn; };
    on('lb-af', 'onchange', function () { S.af = this.value; S.afSet = this.value !== airframeOf(act()); if (!flies()) S.role = 'primary'; render(); });
    ['lb-role', 'lb-site', 'lb-hdg'].forEach(function (id) {
      var e = $(id); if (!e) return;
      e.onclick = function (ev) {
        var t = ev.target.closest('button'); if (!t || t.disabled) return;
        var v = t.dataset.v;
        if (id === 'lb-role') { S.role = v; if (v === 'alternate' && S.site === 'home') { S.site = 'pick'; if (!S.pick) S.picking = true; } }
        if (id === 'lb-site') { S.site = v; S.picking = v === 'pick' && !S.pick; }
        if (id === 'lb-hdg') { if (v === 'set' && S.hdgMode !== 'set') S.hdg = Math.round(hdgNow()); S.hdgMode = v; }
        render();
      };
    });
    on('lb-pick', 'onclick', function () { S.picking = !S.picking; render(); });
    var nums = { 'lb-hdgv': function (x) { S.hdg = x; }, 'lb-grel': function (x) { S.groundRel = x; }, 'lb-glide': function (x) { S.o.glideDeg = x; }, 'lb-abort': function (x) { S.o.abortAltM = x; },
      'lb-appr': function (x) { S.o.approachAltM = x; }, 'lb-slow': function (x) { S.o.slowMs = x; }, 'lb-gate': function (x) { S.o.gateM = x; } };
    Object.keys(nums).forEach(function (id) {
      var e = $(id); if (!e) return;
      e.onchange = function () {
        var x = parseFloat(this.value);
        if (!isFinite(x)) { render(); return; }
        x = Math.max(+this.dataset.min, Math.min(+this.dataset.max, x));
        nums[id](x); render();
      };
    });
    on('lb-prec', 'onchange', function () { S.o.precisionLand = this.checked; render(); });
  }

  function draw() {
    lyr.clearLayers();
    if (!S.open || !S.b) { if (S.open && S.picking) map.getContainer().style.cursor = 'crosshair'; return; }
    map.getContainer().style.cursor = S.picking ? 'crosshair' : '';
    var b = S.b, col = S.role === 'alternate' ? ALT : COL, pts = b.items.filter(function (it) { return it.lat || it.lon; });
    var path = pts.filter(function (it) { return it.cmd !== 189; }).map(function (it) { return [it.lat, it.lon]; });
    if (path.length > 1) L.polyline(path, { color: col, weight: 3, dashArray: '8 6', interactive: false }).addTo(lyr);
    var lbl = function (ll, t) { L.marker(ll, { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="landlbl' + (S.role === 'alternate' ? ' alt' : '') + '">' + esc(t) + '</div>' }) }).addTo(lyr); };
    b.items.forEach(function (it) {
      if (it.role === 'pattern') { L.circle([it.lat, it.lon], { radius: b.radiusM, color: col, weight: 2, fill: false, dashArray: '4 6', interactive: false }).addTo(lyr); lbl([it.lat, it.lon], 'PATTERN ↓ ' + U.a(it.alt)); }
      if (it.role === 'final') lbl([it.lat, it.lon], (b.airframe === 'quad' ? 'ENTRY ' : b.airframe === 'copter' ? 'HOVER ' : 'FINAL ') + U.a(it.alt));
      if (it.role === 'gate') lbl([it.lat, it.lon], 'GATE');
    });
    var td = b.items[b.items.length - 1];
    var mk = L.marker([td.lat, td.lon], { draggable: true, keyboard: false, icon: L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: '<div class="lb-td" style="border-color:' + col + '">' + (b.airframe === 'copter' || b.airframe === 'quad' ? 'H' : '▼') + '</div>' }) }).addTo(lyr);
    mk.bindTooltip((S.role === 'alternate' ? 'ALTERNATE ' : '') + 'TOUCHDOWN ' + pad3(b.heading) + '° · drag to move', { direction: 'right', offset: [14, 0], className: 'ptip' });
    mk.on('dragend', function (e) { var ll = e.target.getLatLng(); S.site = 'pick'; S.pick = { lat: ll.lat, lon: ll.lng }; S.picking = false; render(); });
  }

  function show(role) {
    if (Ops.survey) Ops.survey.close();
    if (Ops.zones) { Ops.zones.stopDrawing(); Ops.zones.toItems(); }
    PL.addMode(false);
    Ops.flyItem.close();
    S.open = true;
    S.role = role || 'primary';
    if (S.role === 'primary' && PL.home()) { S.site = 'home'; S.picking = false; }
    if (S.role === 'alternate') { S.site = 'pick'; S.pick = null; S.picking = true; }   // an alternate is somewhere else
    if (!PL.home()) { S.site = 'pick'; S.picking = !S.pick; }
    if (!wind() && S.hdgMode === 'wind') S.hdgMode = 'in';
    lyr.addTo(map);
    fly.open($('p-landing'));
    $('p-landing').classList.add('on');
    render();
  }
  function close() {
    if (!S.open) return;
    S.open = false; S.picking = false;
    fly.close();
    $('p-landing').classList.remove('on');
    map.removeLayer(lyr);
    map.getContainer().style.cursor = '';
  }
  fly.onClose = close;
  // a real landing block at the end already: the next one is an alternate; an RTL or nothing: the primary
  $('p-landing').onclick = function () { var i = PL.info(); if (S.open) close(); else show(i.primary && i.primary.cmd !== 20 && flies() ? 'alternate' : 'primary'); };
  $('lb-cancel').onclick = close;
  $('lb-add').onclick = function () {
    if (!S.b) return;
    var r = PL.put(S.role, S.b.items, af());
    Ops.toast((S.role === 'alternate' ? 'Alternate landing added as items ' : 'Landing added as items ') + r.from + '–' + r.to + '. Check the approach is clear of terrain and zones. Ctrl+Z undoes it.', 7000);
    if (S.role === 'alternate') { S.pick = null; S.picking = true; }
    close();
  };
  map.on('click', function (e) {
    if (!S.open || !S.picking || Ops.screen() !== 'PLAN') return;
    S.pick = { lat: e.latlng.lat, lon: e.latlng.lng }; S.site = 'pick'; S.picking = false;
    render();
  });
  document.addEventListener('keydown', function (e) { if (S.open && S.picking && e.key === 'Escape') { S.picking = false; render(); e.stopPropagation(); } });
  Ops.onState(function () { if (S.open && !S.picking) { var sig = JSON.stringify([wind(), act() && act().landing, PL.home(), PL.info()]); if (sig !== S.sig) { S.sig = sig; render(); } } });
  Ops.onScreen(function (n) { if (n !== 'PLAN') close(); });
  Ops.landingTool = { open: show, close: close, isOpen: function () { return S.open; } };
})();
