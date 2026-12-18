/* HCDI GCS · SURVEY (PLAN): Mission Planner's survey grid with its options, over the PLAN map.
   The operator draws or picks an area; the host (planSurvey → Core/SurveyGrid) returns the mission items, the track to
   preview and the statistics, at every change. "Add to mission" puts the items in the PLAN draft as one undo step, and
   they keep the survey they came from: select one of them and press Edit survey to change it in place.
   Values are kept in metres, m/s and degrees; the fields show the units chosen in PREFERENCES. */
(function () {
  'use strict';
  var Ops = window.Ops, U = Ops && Ops.u;
  if (!Ops || !Ops.planSurvey) return;
  var $ = Ops.$, esc = Ops.esc, map = Ops.map, send = Ops.send, PS = Ops.planSurvey, fly = Ops.flySurvey;
  var COL = '#C8F04B', R = 6371000, D2R = Math.PI / 180;

  var DEF = {
    pattern: 'grid', camera: null, camForward: true, alt: null, frame: 3, angleMode: 'long', angle: 0, overlap: 50, sidelap: 60,
    speed: null, useSpeed: false, ends: 'land', split: 1, part: 1, footprints: false, photos: true,
    manual: false, laneM: 50, shotM: 50, overshoot1: 0, overshoot2: 0, leadIn1: 0, leadIn2: 0, startFrom: 'home', startPoint: 1,
    corridorW: 100, laps: 0, clockwiseLaps: 0, matchPerimeter: false, minLaneSep: 0, optimise: false,
    delay: 0, hold: false, holdDeg: 0, spline: false,
    fleet: false, gsd: null, gTilt: null,
    // fleet patrol (18 Dec, Core/FleetPatrol): continuous revisits; Johnson resolution per priority level
    patrol: false, pTarL: 5, pTarW: 3, pGrid: 100, pSwap: 15, pMaxAlt: 1000, pPx: 2,
    p1Task: 'Recognition', p1Prob: 80, p1Min: 10, p2Task: 'Detection', p2Prob: 90, p2Min: 20, p3Task: 'Detection', p3Prob: 90, p3Min: 40,
    trigger: 'dist', breakStarts: true, repServo: 5, repPwm: 1100, repCycle: 2, setServo: 5, setLow: 1100, setHigh: 1900
  };
  // what belongs to one survey only and is not carried into the next
  var NOT_KEPT = ['angleMode', 'angle', 'speed', 'useSpeed', 'split', 'part', 'hold', 'holdDeg', 'startPoint', 'fleet'];

  var S = { open: false, id: null, name: '', isNew: true, pts: [], o: null, tab: 'simple', draw: null, res: null, resRev: -1, rev: 0, req: 0, cams: [], camName: '', importing: 0, n: 0, fv: {} };   // fv: fleet survey, by vehicle key {on, cam}

  // ---------------------------------------------------------------- the gimbal camera (17 Dec)
  // Instead of a mapping camera: the one CAM draws, with the same field of view (FLEET role, else PREFERENCES · CAMERA)
  // and the same angle below the horizon. The host turns the angle into the photo's footprint, spacing and resolution
  // and sends the gimbal there at the start of the survey. A field of view has no pixels: 1920 × 1080 unless changed.
  var GIMBAL = 'Gimbal camera';
  function camOf(v) { return v && v.cam || { fov: 60, pitch: -30, from: 'default' }; }
  function gimbalCam(fov, pitch, imgw) {
    var f = 10, w = 2 * f * Math.tan(fov / 2 * D2R), px = imgw || 1920;
    return { name: GIMBAL, gimbal: true, fov: fov, tilt: Math.max(15, Math.min(90, -pitch)), flen: f, senw: w, senh: w * 9 / 16, imgw: px, imgh: Math.round(px * 9 / 16) };
  }
  function isGimbal(c) { return !!(c && c.gimbal); }
  function oblique(c) { return isGimbal(c) && c.tilt < 89.5; }
  function sinTilt(c) { return isGimbal(c) ? Math.sin(c.tilt * D2R) : 1; }
  function mountNote(v) { var m = camOf(v).mount; return m === 0 || m === null && v && v.landing ? v.name + ' has no gimbal set up (MNT1_TYPE): the survey cannot point its camera.' : null; }

  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function act() { return Ops.active(); }
  function vclass() { var v = act(); return v ? v.vclass : null; }
  function bankDeg() { var v = act(), b = v && v.det && v.det.maxBank; return b >= 10 && b <= 70 ? b : 45; }
  function cruise() { return Ops.endu ? Ops.endu.cruiseOf(act()) : 10; }
  function home() { var h = Ops.planHome(), v = act(); return h || (v && v.home ? { lat: v.home.lat, lon: v.home.lon } : null); }
  function homeAmsl() { var h = PS.homeAmsl(), v = act(); return h != null ? h : !Ops.planHome() && v && v.home && v.home.alt != null ? v.home.alt : null; }
  function corridor() { return S.o && S.o.pattern === 'corridor'; }
  function least() { return corridor() ? 2 : 3; }

  // ---------------------------------------------------------------- open, edit, close
  function fresh() {
    var o = clone(DEF), kept = {}, d = PS.defaults();
    try { kept = JSON.parse(Ops.store('opsgcs.survey.o') || '{}') || {}; } catch (e) { /* damaged: defaults */ }
    Object.keys(DEF).forEach(function (k) { if (kept[k] !== undefined && NOT_KEPT.indexOf(k) < 0) o[k] = kept[k]; });
    if (o.alt == null) { o.alt = d.alt; o.frame = d.frame; }
    o.speed = Math.round(cruise() * 10) / 10;
    return o;
  }
  function keep() {
    var o = clone(S.o);
    NOT_KEPT.forEach(function (k) { delete o[k]; });
    Ops.store('opsgcs.survey.o', JSON.stringify(o));
  }
  function start() {
    S.id = 'sv' + Date.now().toString(36);
    S.fv = {};
    S.name = 'Survey ' + (PS.count() + 1);
    S.isNew = true; S.pts = []; S.kml = null; S.o = fresh();   // nothing of the last survey's area, imported shapes included
    S.res = null; S.tab = 'simple';
    show();
    startDraw();
  }
  function edit(id) {
    var fp = PS.fleet(), d = fp && fp.id === id ? Object.assign({ name: fp.name }, fp.def) : PS.get(id);
    if (!d) return;
    if (d.fv) S.fv = d.fv;
    S.id = id; S.name = d.name; S.isNew = false; S.pts = d.pts; S.o = Object.assign(clone(DEF), d.o); S.res = null; S.tab = 'simple';
    stopDraw();
    show();
    PS.editing(id);
    request();
  }
  function show() {
    if (Ops.zones) { Ops.zones.stopDrawing(); Ops.zones.toItems(); }
    PS.addMode(false);
    if (Ops.setXY) Ops.setXY(false);
    Ops.flyItem.close();
    if (Ops.landingTool) Ops.landingTool.close();
    S.open = true;
    if (!S.cams.length) send({ type: 'planSurveyCams' });
    fly.open($('p-survey'));
    $('p-survey').classList.add('on');
    render();
  }
  function close() {
    if (!S.open) return;
    S.open = false; S.importing = 0;
    stopDraw();
    fly.close();
    $('p-survey').classList.remove('on');
    if (S.isNew && S.pts.length < least()) S.id = null;       // nothing drawn: the next Survey starts afresh
    PS.editing(null);
    draw();
  }
  fly.onClose = function () { close(); };
  $('p-survey').onclick = function () {
    if (S.open) { close(); return; }
    var sel = PS.ofSelected();
    if (sel) edit(sel);
    else if (S.id && S.isNew && S.pts.length >= least()) { show(); request(); }   // closed before it was added: carry on
    else start();
  };

  // ---------------------------------------------------------------- the host
  var timer = null, again = null;
  function changed() { S.rev++; render(); draw(); request(); }
  function request() {
    clearTimeout(timer); clearTimeout(again);
    if (!S.open || S.draw || S.pts.length < least()) return;
    if (S.o.fleet) { timer = setTimeout(requestFleet, 200); return; }
    timer = setTimeout(function () {
      var o = S.o, v = act(), cls = vclass(), copter = cls !== 'Plane' && cls !== 'Rover', cam = o.camera;
      var id = ++S.req;
      S.reqRev = S.rev;
      send({ type: 'planSurvey', id: id, area: S.pts, home: home(), homeAmsl: homeAmsl(), options: {
        pattern: o.pattern, camera: cam, camForward: o.camForward, alt: o.alt, frame: o.frame, angle: o.angleMode === 'long' ? null : o.angle,
        overlap: o.overlap, sidelap: o.sidelap, manual: o.manual || !cam, laneM: o.laneM, shotM: o.shotM,
        overshoot1: o.overshoot1, overshoot2: o.overshoot2, leadIn1: o.leadIn1, leadIn2: o.leadIn2, startFrom: o.startFrom, startPoint: o.startPoint,
        corridorW: o.corridorW, laps: o.laps, clockwiseLaps: o.clockwiseLaps, matchPerimeter: o.matchPerimeter, minLaneSep: o.minLaneSep, optimise: o.optimise,
        delay: copter ? o.delay : 0, headingHold: copter && o.hold ? o.holdDeg : null, spline: copter && o.spline,
        trigger: o.trigger, breakStarts: o.breakStarts, repServo: o.repServo, repPwm: o.repPwm, repCycle: o.repCycle, setServo: o.setServo, setLow: o.setLow, setHigh: o.setHigh,
        speed: o.speed, useSpeed: o.useSpeed, speedType: cls === 'Plane' ? 0 : 1, restoreSpeed: v ? cruise() : 0, split: o.split, part: o.part
      } });
    }, 120);
  }
  Ops.on('planSurvey', function (m) {
    if (m.id !== S.req || !S.open) return;
    S.res = m; S.resRev = S.reqRev;
    if (m.ok && S.o.angleMode === 'long') S.o.angle = m.stats.angle;
    // terrain tiles download on first use
    if (m.pending || (m.ok && m.stats.terrainMissing)) { if ((S.tries = (S.tries || 0) + 1) < 12) again = setTimeout(request, 3000); } else S.tries = 0;
    render(); draw();
  });
  // ---------------------------------------------------------------- the fleet
  // One area, every ticked aircraft at once: the host (planFleetSurvey → Core/FleetSurvey) gives each a strip by its
  // speed, endurance and camera, all at the same ground resolution.
  function vehicles() { return ((Ops.state() || {}).vehicles || []).filter(function (v) { return v.connected; }); }
  function vehOf(key) { return vehicles().filter(function (v) { return v.key === key; })[0]; }
  function nameOf(key) { var v = vehOf(key); return v ? v.name : key; }
  function frameOf(v) { return v.vclass === 'Copter' ? 'copter' : v.vclass === 'Plane' ? (v.landing && (v.landing.vtol || v.landing.Q_ENABLE > 0) ? 'quad' : 'fw') : v.vclass === 'Rover' ? 'rover' : ''; }
  function colorOf(key) { return Ops.vehColor(key); }
  function startGap() { return Ops.multi ? Ops.multi.startSec : 60; }
  function myCams() { try { return JSON.parse(Ops.store('opsgcs.survey.cams') || '{}') || {}; } catch (e) { return {}; } }
  function fvOf(v) {
    var f = S.fv[v.key];
    if (!f) f = S.fv[v.key] = { on: frameOf(v) !== 'rover' && frameOf(v) !== '', cam: v.surveyCam || myCams()[v.sysid] || '' };
    return f;
  }
  function camByName(n) { var c = S.cams.filter(function (x) { return x.name === n; })[0]; return c ? { name: c.name, flen: c.flen, senw: c.senw, senh: c.senh, imgw: c.imgw, imgh: c.imgh } : null; }
  function camFor(v) { var f = fvOf(v), c = camOf(v); return f.cam === GIMBAL ? gimbalCam(c.fov, S.o.gTilt != null ? S.o.gTilt : c.pitch) : camByName(f.cam); }
  function anyGimbal() { return S.o.fleet && vehicles().some(function (v) { return fvOf(v).on && fvOf(v).cam === GIMBAL; }); }
  function requestFleet() {
    var o = S.o, id = ++S.req, vs = vehicles().filter(function (v) { return fvOf(v).on; });
    S.reqRev = S.rev;
    if (!vs.length) { S.res = { ok: false, fleet: 1, why: 'Tick the vehicles to fly with' }; S.resRev = S.rev; render(); draw(); return; }
    send({ type: 'planFleetSurvey', id: id, area: S.pts, gsdCm: o.gsd, gapSec: startGap(),
      patrol: o.patrol ? patrolMsg() : undefined, priority: o.patrol && Ops.zones && Ops.zones.priorityAreas ? Ops.zones.priorityAreas() : undefined,
      options: { angle: o.angleMode === 'long' ? null : o.angle, frame: o.frame, camForward: o.camForward, overlap: o.overlap, sidelap: o.sidelap,
        overshoot1: o.overshoot1, overshoot2: o.overshoot2, leadIn1: o.leadIn1, leadIn2: o.leadIn2, delay: o.delay, headingHold: o.hold ? o.holdDeg : null, spline: o.spline,
        trigger: o.trigger, breakStarts: o.breakStarts, repServo: o.repServo, repPwm: o.repPwm, repCycle: o.repCycle, setServo: o.setServo, setLow: o.setLow, setHigh: o.setHigh },
      vehicles: vs.map(function (v) {
        var p = v.perf || {}, b = v.det && v.det.maxBank, h = v.home || Ops.planHome();
        return { key: v.key, name: v.name, airframe: frameOf(v), camera: camFor(v), landing: v.landing || null, cruise: Ops.endu.cruiseOf(v), enduranceMin: p.enduranceMin, reservePct: Ops.endu.reservePct(v),
          ceilingM: p.ceilingM, linkRangeKm: p.linkRangeKm, bank: b >= 10 && b <= 70 ? b : 45, windFrom: v.windMs > 2 ? v.windFrom : null, home: h ? { lat: h.lat, lon: h.lon, alt: h.alt != null ? h.alt : null } : null };
      }) });
  }
  Ops.on('planFleetSurvey', function (m) {
    if (m.id !== S.req || !S.open) return;
    m.fleet = 1;
    S.res = m; S.resRev = S.reqRev;
    if (m.ok && S.o.angleMode === 'long') S.o.angle = m.angle;
    if (m.terrainMissing) { if ((S.tries = (S.tries || 0) + 1) < 12) again = setTimeout(request, 3000); } else S.tries = 0;
    render(); draw();
  });
  function fleetTable() {
    var ok = S.res && S.res.ok && S.res.fleet, names = S.cams.map(function (c) { return c.name; });
    return '<div class="sv-fl full">' + vehicles().map(function (v) {
      var f = fvOf(v), r = ok && f.on ? S.res.vehicles.filter(function (x) { return x.key === v.key; })[0] : null, p = v.perf || {}, no = frameOf(v) === 'rover' || !frameOf(v);
      var pc = r && r.used && S.res.patrol ? (S.res.patrol.cells || []).filter(function (c) { return c.key === v.key; })[0] : null;
      var say = no ? 'not an aircraft' : !f.on ? 'left out' : pc ? 'P' + pc.level + ' cell · loop ' + Ops.fmtDur(pc.loopSec) + ' · ' + U.a(r.altM) + ' · ' + Ops.fmtDur(pc.onStationSec) + ' on station' + (pc.reliefs.length ? ' · relief ' + pc.reliefs.map(function (x) { return x.name; }).join(', ') : '')
        : r ? r.used ? Math.round(r.areaM2 / S.res.areaM2 * 100) + ' % · ' + U.a(r.altM) + ' · ' + Ops.fmtDur(r.durSec) + ' of ' + Ops.fmtDur(r.usableSec) : r.why
        : !f.cam ? 'no survey camera chosen' : p.enduranceMin ? U.s(Ops.endu.cruiseOf(v), 0) + ' · ' + p.enduranceMin + ' min' : 'no endurance figure: give it a FLEET role';
      return '<div class="fv' + (r && !r.used ? ' out' : '') + '"><label class="chkrow"><input type="checkbox" data-fv="' + esc(v.key) + '" id="fv-' + esc(v.sysid) + '"' + (f.on && !no ? ' checked' : '') + (no ? ' disabled' : '') + '><i style="background:' + colorOf(v.key) + '"></i><b>' + esc(v.name) + '</b></label>' +
        '<select data-fc="' + esc(v.key) + '" id="fc-' + esc(v.sysid) + '"' + (no || !f.on ? ' disabled' : '') + '><option value="">Choose its camera…</option><option value="' + GIMBAL + '"' + (f.cam === GIMBAL ? ' selected' : '') + '>' + GIMBAL + ' · ' + camOf(v).fov + '° FOV</option>' + (f.cam && f.cam !== GIMBAL && names.indexOf(f.cam) < 0 ? '<option value="' + esc(f.cam) + '" selected>' + esc(f.cam) + ' (not in the list)</option>' : '') +
        names.map(function (c) { return '<option value="' + esc(c) + '"' + (c === f.cam ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select><span>' + esc(say) + '</span></div>';
    }).join('') + '</div>';
  }
  function setFleet(on) {
    if (S.o.fleet === on) return;
    S.o.fleet = on;
    if (on) {
      S.o.pattern = 'grid'; S.tab = 'simple';
      if (S.o.gsd == null) S.o.gsd = Math.round((gsdAt(S.o.alt) || 3) * 10) / 10;
      S.o.frame = 10;                                       // one resolution for all needs one height over the ground
      S.o.split = 1; S.o.part = 1;
    }
    S.res = null; sig = '';
    keep(); changed();
  }

  Ops.on('planSurveyCams', function (m) {
    S.cams = m.cameras || [];
    if (m.error) Ops.toast('Camera not saved: ' + m.error, 7000);
    if (m.saved) { Ops.toast('Camera "' + m.saved + '" saved. Mission Planner\'s own survey screen lists it too.'); pickCam(m.saved); return; }
    if (S.open && S.o.fleet) { S.rev++; request(); }          // the vehicles' cameras are known by name
    render();
  });
  function pickCam(name) {
    var c = S.cams.filter(function (x) { return x.name === name; })[0];
    if (!c) return;
    S.o.camera = { name: c.name, flen: c.flen, senw: c.senw, senh: c.senh, imgw: c.imgw, imgh: c.imgh };
    S.o.manual = false;
    S.camName = c.name;
    keep(); changed();
  }

  // ---------------------------------------------------------------- drawing the area
  function startDraw() {
    S.draw = { pts: [], mouse: null };
    S.res = null;
    map.doubleClickZoom.disable();
    $('mapwrap').classList.add('z-drawing');
    render(); draw();
  }
  function stopDraw() {
    if (!S.draw) return;
    S.draw = null;
    map.doubleClickZoom.enable();
    $('mapwrap').classList.remove('z-drawing');
  }
  function finishDraw() {
    var d = S.draw;
    if (!d) return;
    if (d.pts.length < least()) { Ops.toast(corridor() ? 'A corridor needs at least 2 points' : 'An area needs at least 3 corners'); return; }
    S.pts = d.pts;
    stopDraw();
    changed();
  }
  function undoPoint() { if (S.draw && S.draw.pts.length) { S.draw.pts.pop(); render(); draw(); } }
  function cancelDraw() {
    stopDraw();
    if (S.pts.length < least()) close(); else { render(); draw(); request(); }
  }
  map.on('click', function (e) {
    var d = S.draw;
    if (!d) return;
    if (d.pts.length >= 3 && !corridor() && map.latLngToContainerPoint(d.pts[0]).distanceTo(e.containerPoint) < 12) { finishDraw(); return; }
    var last = d.pts[d.pts.length - 1];
    if (last && map.latLngToContainerPoint(last).distanceTo(e.containerPoint) < 4) return;       // second click of a double-click
    d.pts.push([e.latlng.lat, e.latlng.lng]);
    render(); draw();
  });
  map.on('dblclick', function () { if (S.draw && S.draw.pts.length >= least()) finishDraw(); });
  map.on('mousemove', function (e) { if (S.draw) { S.draw.mouse = [e.latlng.lat, e.latlng.lng]; drawDraft(); } });
  document.addEventListener('keydown', function (e) {
    if (!S.draw || !$('modal').hidden) return;
    if (/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || '')) return;
    if (e.key === 'Escape') { cancelDraw(); e.stopPropagation(); }
    else if (e.key === 'Enter') { finishDraw(); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'Backspace') { undoPoint(); e.preventDefault(); e.stopPropagation(); }
  }, true);

  /** The reply to our own KML request (zones.js asks first); false when zones should take it. */
  function takeImport(m) {
    if (!S.open || !S.importing) return false;
    S.importing = 0;
    if (!m.ok) { Ops.toast(m.text || 'Import failed', 8000); return true; }
    var polys = (m.items || []).filter(function (x) { return x.shape === 'polygon' || x.shape === 'circle'; });
    if (!polys.length) { Ops.toast('No area in ' + m.file, 6000); return true; }
    S.kml = polys.map(function (x, i) {
      var pts = x.points || [];
      if (x.shape === 'circle') { pts = []; for (var a = 0; a < 360; a += 15) pts.push(off([x.lat, x.lon], a, x.radius)); }
      return { id: 'k' + i, name: x.name, kind: 'KML', points: pts, holes: (x.holes || []).length };
    });
    if (polys.length === 1) useArea(S.kml[0]);
    else { Ops.toast(polys.length + ' areas in ' + m.file + ': choose one under AREA FROM', 6000); render(); }
    return true;
  }
  function useArea(a) {
    if (corridor()) S.o.pattern = 'grid';
    stopDraw();
    S.pts = clone(a.points);
    if (S.isNew) S.name = a.name;
    if (a.holes) Ops.toast('"' + a.name + '" has holes: the survey flies over them. Draw them as keep-out zones to have the route checked.', 7000);
    changed();
    map.fitBounds(L.latLngBounds(S.pts).pad(.15));
  }
  function areas() { return (S.kml || []).concat(Ops.zones ? Ops.zones.areas() : []); }

  // ---------------------------------------------------------------- map
  Ops.vectorPane('svPane').style.zIndex = 395;
  var cv = L.canvas({ pane: 'svPane', padding: .3 }), lyr = L.layerGroup(), lyrH = L.layerGroup(), lyrD = L.layerGroup(), outline = null;
  function off(p, brg, m) { return [p[0] + m * Math.cos(brg * D2R) / (R * D2R), p[1] + m * Math.sin(brg * D2R) / (R * D2R * Math.cos(p[0] * D2R))]; }
  function line(pts, o) { return L.polyline(pts, Object.assign({ pane: 'svPane', renderer: cv, color: COL, weight: 2, interactive: false }, o)); }
  function drawDraft() {
    lyrD.clearLayers();
    var d = S.draw;
    if (!d) return;
    var l = d.mouse ? d.pts.concat([d.mouse]) : d.pts;
    if (l.length > 1) line(corridor() || l.length < 3 ? l : l.concat([l[0]]), { dashArray: '5 5' }).addTo(lyrD);
    d.pts.forEach(function (p, i) { L.circleMarker(p, { pane: 'svPane', renderer: cv, radius: i ? 4 : 6, color: COL, weight: 2, fillColor: '#0B1017', fillOpacity: 1, interactive: false }).addTo(lyrD); });
  }
  function flag(p, t, left) { L.marker(p, { pane: 'zoneHandles', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="svflag' + (left ? ' l' : '') + '">' + t + '</div>' }) }).addTo(lyr); }
  function draw() {
    lyr.clearLayers(); lyrH.clearLayers();
    drawDraft();
    var on = S.open && Ops.screen() === 'PLAN';
    [lyr, lyrH, lyrD].forEach(function (x) { if (on) x.addTo(map); else map.removeLayer(x); });
    if (!on || S.draw || S.pts.length < least()) return;
    var ring = corridor() ? S.pts : S.pts.concat([S.pts[0]]), r = S.res && S.res.ok ? S.res : null, st = r && r.stats;
    if (r && r.fleet) drawFleet(r);
    else if (r) {
      if (S.o.footprints && st.footW > 0) {
        var al = (S.o.camForward ? st.footH : st.footW) / 2, ac = (S.o.camForward ? st.footW : st.footH) / 2, held = S.o.hold && vclass() !== 'Plane';
        r.shots.slice(0, 600).forEach(function (s) {
          if (oblique(S.o.camera)) { L.polygon(trapezium(s), { pane: 'svPane', renderer: cv, color: COL, weight: .5, opacity: .5, fillColor: COL, fillOpacity: .03, interactive: false }).addTo(lyr); return; }
          var h = held ? S.o.holdDeg : s[2], f = off(s, h, al), b = off(s, h, -al);
          L.polygon([off(f, h + 90, ac), off(f, h - 90, ac), off(b, h - 90, ac), off(b, h + 90, ac)], { pane: 'svPane', renderer: cv, color: COL, weight: .5, opacity: .5, fillColor: COL, fillOpacity: .05, interactive: false }).addTo(lyr);
        });
      }
      (r.others || []).forEach(function (t) { line(t, { color: '#AEB8C4', weight: 1.5, opacity: .7, dashArray: '3 5' }).addTo(lyr); });
      line(r.track, { color: '#0B1017', weight: 5, opacity: .55 }).addTo(lyr);
      line(r.track, { weight: 2.5 }).addTo(lyr);
      if (S.o.photos) r.shots.forEach(function (s) { L.circleMarker([s[0], s[1]], { pane: 'svPane', renderer: cv, radius: 2, stroke: false, fillColor: '#FFFFFF', fillOpacity: .9, interactive: false }).addTo(lyr); });
      var h0 = home();
      if (h0 && !S.draw) line([[h0.lat, h0.lon], r.track[0]], { weight: 1.5, opacity: .6, dashArray: '2 6' }).addTo(lyr);
      flag(r.track[0], 'START'); flag(r.track[r.track.length - 1], 'END', 1);
    }
    outline = line(ring, { color: '#F4F7FA', weight: 1.5, dashArray: '7 5', opacity: .9 }).addTo(lyr);
    var handle = function (p, cls, tip) {
      return L.marker(p, { pane: 'zoneHandles', draggable: true, keyboard: false, title: tip, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="zh sv ' + cls + '"></div>' }) }).addTo(lyrH);
    };
    S.pts.forEach(function (p, i) {
      var h = handle(p, 'v', 'Corner ' + (i + 1) + ' · drag to move, double-click to delete');
      h.on('drag', function (e) { var ll = e.target.getLatLng(); S.pts[i] = [ll.lat, ll.lng]; outline.setLatLngs(corridor() ? S.pts : S.pts.concat([S.pts[0]])); });
      h.on('dragend', changed);
      h.on('dblclick', function (e) {
        L.DomEvent.stopPropagation(e);
        if (S.pts.length <= least()) { Ops.toast('At least ' + least() + ' points'); return; }
        S.pts.splice(i, 1); changed();
      });
      var q = S.pts[(i + 1) % S.pts.length];
      if (corridor() && i === S.pts.length - 1) return;
      handle([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], 'm', 'Drag to add a corner').on('dragend', function (e) { var ll = e.target.getLatLng(); S.pts.splice(i + 1, 0, [ll.lat, ll.lng]); changed(); });
    });
  }

  /** What an oblique photo taken at s sees on flat ground: ahead of the aircraft, wider at the far edge. */
  function trapezium(s) {
    var c = S.o.camera, t = c.tilt * D2R, half = Math.atan(c.senh / 2 / c.flen), H = S.res.stats.heightM, p = [s[0], s[1]];
    var edge = function (a) { return { d: H / Math.tan(a), w: c.senw / 2 / c.flen * H / Math.sin(a) * Math.cos(half) }; };
    var n = edge(t + half), f = edge(Math.max(5 * D2R, t - half)), a = off(p, s[2], n.d), b = off(p, s[2], f.d);
    return [off(a, s[2] - 90, n.w), off(b, s[2] - 90, f.w), off(b, s[2] + 90, f.w), off(a, s[2] + 90, n.w)];
  }
  function drawFleet(r) {
    if (r.left && r.left.length > 2) L.polygon(r.left, { pane: 'svPane', renderer: cv, color: '#E5484D', weight: 1.5, dashArray: '4 4', fillColor: '#E5484D', fillOpacity: .18, interactive: false }).addTo(lyr);
    r.vehicles.forEach(function (v) {
      if (!v.used) return;
      var c = colorOf(v.key);
      L.polygon(v.strip, { pane: 'svPane', renderer: cv, interactive: false, color: c, weight: 1, opacity: .8, fillColor: c, fillOpacity: .1 }).addTo(lyr);
      line(v.track, { color: c, weight: 2 }).addTo(lyr);
      line([[v.home.lat, v.home.lon], v.track[0]], { color: c, weight: 1.5, opacity: .7, dashArray: '2 6' }).addTo(lyr);
      L.marker(L.latLngBounds(v.strip).getCenter(), { pane: 'zoneHandles', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0],
        html: '<div class="svflag c" style="border-color:' + c + '">' + esc(nameOf(v.key)) + ' · ' + Math.round(v.areaM2 / r.areaM2 * 100) + ' %</div>' }) }).addTo(lyr);
    });
    (r.conflicts || []).forEach(function (c) { L.circleMarker([c.lat, c.lon], { pane: 'svPane', renderer: cv, radius: 10, color: '#E5484D', weight: 3, fill: false, interactive: false }).addTo(lyr); });
  }

  // ---------------------------------------------------------------- fleet patrol (18 Dec)
  var TASKS = [['Detection', 'Detect'], ['Orientation', 'Orientation'], ['Recognition', 'Recognise'], ['Identification', 'Identify']];
  var CHANCES = [[50, '50 %'], [80, '80 %'], [90, '90 %'], [95, '95 %']];
  function patrolFields() {
    var l = [f('patrol', 'Continuous patrol: revisit the area for ever', { t: 'c', w: 1 }),
      f('pTarL', 'TARGET LENGTH m', { min: .1, max: 500 }), f('pTarW', 'TARGET WIDTH m', { min: .1, max: 500 }),
      f('pGrid', 'SQUARES', { t: 's', num: 1, o: [[100, '100 m'], [300, '300 m'], [500, '500 m']], tip: 'Revisit times are kept per square' }),
      f('pSwap', 'BATTERY SWAP min', { min: 0, max: 240, tip: 'Landing, new battery, take-off: the time a relief needs on the ground' })];
    [1, 2, 3].forEach(function (k) {
      l.push({ html: '<div class="sv-sec full">P' + k + (k === 3 ? ' · REST OF THE AREA' : ' · ZONES · PRIORITY AREAS') + '</div>' },
        f('p' + k + 'Task', 'TASK', { t: 's', o: TASKS, tip: 'Johnson criteria: detect 1, orientation 1.4, recognise 4, identify 6.4 cycles across the target' }),
        f('p' + k + 'Prob', 'CHANCE', { t: 's', num: 1, o: CHANCES }), f('p' + k + 'Min', 'REVISIT min', { min: 1, max: 1440 }));
    });
    l.push(f('frame', 'HEIGHTS', { t: 's', num: 1, o: [[10, 'Above terrain'], [3, 'Above home']] }), f('pMaxAlt', 'MAX HEIGHT m', { min: 20, max: 5000 }),
      f('angleMode', 'LANE ANGLE', { t: 's', o: [['long', 'Longest side'], ['wind', 'Across the wind'], ['set', 'Set by hand']] }), angleRow(),
      { html: '<div class="hint full">Each aircraft flies its own cell as a closed loop at the height its camera needs for the task. Draw P1 / P2 areas in ZONES · + Priority.</div>' });
    return l;
  }
  function patrolMsg() {
    var o = S.o;
    return { targetL: o.pTarL, targetW: o.pTarW, gridM: o.pGrid, swapMin: o.pSwap, maxAltM: o.pMaxAlt, pxPerCycle: o.pPx, defaultLevel: 3, overlap: 10,
      levels: [1, 2, 3].map(function (k) { return { task: o['p' + k + 'Task'], prob: o['p' + k + 'Prob'] / 100, revisitMin: o['p' + k + 'Min'] }; }) };
  }
  // ---------------------------------------------------------------- fields
  // k: option · l: label · u: a (altitude and ground distances), s (speed) · t: n number, c tick, s list · w: full width
  function f(k, l, x) { return Object.assign({ k: k, l: l, t: 'n' }, x); }
  var FRAMES = [[3, 'Above home'], [10, 'Above terrain'], [0, 'AMSL']];
  function cornerNames() { return corridor() ? [['home', 'End nearer home'], ['bl', 'First point'], ['point', 'Last point']] : [['home', 'Corner nearest home'], ['bl', 'Bottom left'], ['tl', 'Top left'], ['br', 'Bottom right'], ['tr', 'Top right'], ['point', 'Corner number…']]; }
  function fields() {
    var o = S.o, p = o.pattern, cls = vclass(), fw = cls === 'Plane' || !cls, cop = cls !== 'Plane' && cls !== 'Rover', lanes = p === 'grid' || p === 'cross', man = o.manual || !o.camera;
    if (o.fleet && o.patrol && S.tab === 'simple') return patrolFields();
    if (o.fleet && S.tab === 'simple') return [
      f('patrol', 'Continuous patrol: revisit the area for ever', { t: 'c', w: 1, tip: 'Each aircraft loops its own cell; spare aircraft relieve them for battery swaps' }),
      f('gsd', 'GROUND RES. cm/px', { min: .1, max: 200, tip: 'The same for every vehicle: each flies at the height its own camera needs' }), f('frame', 'HEIGHTS', { t: 's', num: 1, o: [[10, 'Above terrain'], [3, 'Above home']] }),
      f('overlap', 'OVERLAP %', { min: 0, max: 95 }), f('sidelap', 'SIDELAP %', { min: 0, max: 95 }),
      f('angleMode', 'LANE ANGLE', { t: 's', o: [['long', 'Longest side'], ['wind', 'Across the wind'], ['set', 'Set by hand']] }), f('camForward', 'Camera top forward', { t: 'c' }), angleRow(),
      anyGimbal() ? f('gTilt', 'GIMBAL ANGLE ° (-90 = DOWN)', { min: -90, max: -15, w: 1, dflt: -30, tip: 'For every vehicle flying with its gimbal camera. CAM assumes the same angle' }) : null
    ].filter(Boolean);
    if (o.fleet && S.tab === 'grid') return [
      f('overshoot1', 'OVERSHOOT, OUTBOUND', { u: 'a', min: -999 }), f('overshoot2', 'OVERSHOOT, RETURN', { u: 'a', min: -999 }), f('leadIn1', 'LEAD-IN, OUTBOUND', { u: 'a', min: -999 }), f('leadIn2', 'LEAD-IN, RETURN', { u: 'a', min: -999 }),
      { html: '<div class="sv-sec full">COPTERS</div>' }, f('delay', 'HOLD AT EACH WP s', { min: 0 }), f('spline', 'Spline lane entry', { t: 'c', dis: o.delay > 0 }), f('hold', 'Hold one heading', { t: 'c' }), f('holdDeg', 'HEADING °', { min: 0, max: 360, dis: !o.hold }),
      { html: '<div class="hint">Altitude, lane gap and lanes to skip follow from each vehicle\'s camera, speed and bank.</div>' }
    ];
    if (S.tab === 'simple') return [
      f('alt', 'ALTITUDE', { u: 'a', min: 1 }), f('frame', 'REFERENCE', { t: 's', num: 1, o: FRAMES }),
      f('gsd', 'GROUND RES. cm/px', { calc: 1, min: .01, dis: !o.camera, tip: 'Type the resolution you need: the altitude follows' }),
      p === 'corridor' ? f('corridorW', 'CORRIDOR WIDTH', { u: 'a', min: 1 }) : f('angleMode', 'LANE ANGLE', { t: 's', o: [['long', 'Longest side'], ['wind', 'Across the wind'], ['set', 'Set by hand']] }),
      lanes ? angleRow() : null,
      isGimbal(o.camera) ? f('gPitch', 'CAMERA ANGLE ° (-90 = DOWN)', { gim: 1, min: -90, max: -15, tip: 'Below the horizon, ahead of the aircraft. Starts at the angle CAM assumes' }) : null,
      isGimbal(o.camera) ? f('gFov', 'FIELD OF VIEW °', { gim: 1, min: 5, max: 150, tip: 'From ' + camOf(act()).from }) : null,
      f('overlap', 'OVERLAP %', { min: 0, max: 95, dis: man }), f('sidelap', 'SIDELAP %', { min: 0, max: 95, dis: man }),
      f('camForward', 'Camera top facing forward', { t: 'c', w: 1, dis: oblique(o.camera), force: oblique(o.camera) }),
      f('speed', 'FLYING SPEED', { u: 's', min: .1, w: 0 }), f('useSpeed', 'Set it in the mission', { t: 'c', tip: 'DO_CHANGE_SPEED before the survey, and back to the cruise speed after it' }),
      cls === 'Rover' ? null : f('ends', 'TAKE-OFF AND LANDING', { t: 's', w: 1, o: [['land', 'Add take-off and landing'], ['rtl', 'Add take-off and RTL'], ['none', 'Survey lanes only']], tip: 'Added only when the mission has none. The landing is the airframe\'s own: RTL for a copter, VTOL_LAND for a QuadPlane, an approach and LAND for a plane' }),
      f('split', 'SPLIT INTO PARTS', { min: 1, max: 300, int: 1, tip: 'One part per sortie or per vehicle' }), o.split > 1 ? f('part', 'PART TO ADD', { t: 's', num: 1, o: range(o.split) }) : { html: '<span></span>' },
      f('photos', 'Show photo points', { t: 'c' }), f('footprints', 'Show footprints' + (S.res && S.res.ok && S.res.shots.length > 600 ? ' (first 600)' : ''), { t: 'c', dis: !o.camera })
    ];
    if (S.tab === 'grid') return [
      f('manual', 'Set the spacing by hand', { t: 'c', w: 1, dis: !o.camera, force: !o.camera }),
      f('laneM', 'BETWEEN LANES', { u: 'a', dec: 1, min: .3, dis: !man, live: 'laneM' }), f('shotM', 'PHOTO EVERY', { u: 'a', dec: 1, min: 0, dis: !man, live: 'shotM' }),
      p === 'spiral' ? null : f('overshoot1', 'OVERSHOOT, OUTBOUND', { u: 'a', min: -999 }), p === 'spiral' ? null : f('overshoot2', 'OVERSHOOT, RETURN', { u: 'a', min: -999 }),
      p === 'spiral' ? null : f('leadIn1', 'LEAD-IN, OUTBOUND', { u: 'a', min: -999 }), p === 'spiral' ? null : f('leadIn2', 'LEAD-IN, RETURN', { u: 'a', min: -999 }),
      f('startFrom', 'START FROM', { t: 's', o: cornerNames(), w: o.startFrom === 'point' && p !== 'corridor' ? 0 : 1 }),
      o.startFrom === 'point' && p !== 'corridor' ? f('startPoint', 'CORNER', { min: 1, max: S.pts.length, int: 1 }) : null,
      p === 'spiral' ? f('laps', 'LAPS (0 = all)', { min: 0, int: 1 }) : null, p === 'spiral' ? f('clockwiseLaps', 'CLOCKWISE LAPS (-1 = all)', { min: -1, int: 1 }) : null,
      p === 'spiral' ? f('matchPerimeter', 'Fly the whole perimeter first', { t: 'c', w: 1 }) : null,
      lanes && fw ? { html: '<div class="sv-sec full">PLANE</div>' } : null,
      lanes && fw ? f('minLaneSep', 'LANES TO SKIP', { min: 0, int: 1, tip: 'Minimum lane separation: the plane turns onto a lane this many further on and fills the gaps later' }) : null,
      lanes && fw ? f('optimise', 'Optimise for distance', { t: 'c', tip: 'Choose the next lane from the end of the overshoot' }) : null,
      cop ? { html: '<div class="sv-sec full">COPTER</div>' } : null,
      cop ? f('delay', 'HOLD AT EACH WP s', { min: 0 }) : null, cop ? f('spline', 'Spline lane entry', { t: 'c', dis: o.delay > 0 }) : null,
      cop ? f('hold', 'Hold one heading', { t: 'c', dis: oblique(o.camera) }) : null, cop ? f('holdDeg', 'HEADING °', { min: 0, max: 360, dis: !o.hold || oblique(o.camera) }) : null
    ];
    var c = o.camera || {}, t = o.trigger;
    var figs = o.fleet ? [{ html: '<div class="hint">Each vehicle has its own camera, chosen in the list. To add one, switch to One vehicle, enter its figures here and save it.</div>' }] : isGimbal(c) ? [
      f('gFov', 'FIELD OF VIEW °', { gim: 1, min: 5, max: 150 }), f('gPitch', 'ANGLE ° (-90 = DOWN)', { gim: 1, min: -90, max: -15 }), f('gImgw', 'IMAGE WIDTH px', { gim: 1, min: 320, max: 20000, int: 1 }),
      { html: '<div class="hint full">The resolution comes from the image width; 1920 px is assumed until you change it.</div>' }] : [
      f('flen', 'FOCAL LENGTH mm', { cam: 1 }), { html: '<span></span>' },
      f('senw', 'SENSOR WIDTH mm', { cam: 1 }), f('senh', 'SENSOR HEIGHT mm', { cam: 1 }),
      f('imgw', 'IMAGE WIDTH px', { cam: 1 }), f('imgh', 'IMAGE HEIGHT px', { cam: 1 }),
      { html: '<div class="sv-save full"><label>SAVE THESE FIGURES AS<input id="sv-camname" autocomplete="off" spellcheck="false" value="' + esc(S.camName || c.name || '') + '"></label><button class="pbtn" id="sv-camsave">Save camera</button></div>' }];
    return figs.concat([
      { html: '<div class="sv-sec full">TRIGGER</div>' },
      f('trigger', 'METHOD', { t: 's', w: 1, o: [['dist', 'By distance · CAM_TRIGG_DIST'], ['digicam', 'At each photo point · DO_DIGICAM_CONTROL'], ['repeat', 'Pulse a servo · DO_REPEAT_SERVO'], ['servo', 'Servo on along the lane · DO_SET_SERVO'], ['none', 'None (video or continuous recording)']] }),
      (t === 'dist' || t === 'repeat') && p !== 'spiral' ? f('breakStarts', 'Stop between lanes (no photos in the turns)', { t: 'c', w: 1 }) : null,
      t === 'repeat' ? f('repServo', 'SERVO', { min: 1, max: 32, int: 1 }) : null, t === 'repeat' ? f('repPwm', 'PWM', { min: 0, max: 5000, int: 1 }) : null, t === 'repeat' ? f('repCycle', 'CYCLE s', { min: .1 }) : null,
      t === 'servo' ? f('setServo', 'SERVO', { min: 1, max: 32, int: 1, w: 1 }) : null, t === 'servo' ? f('setLow', 'PWM ON THE LANE', { min: 0, max: 5000, int: 1 }) : null, t === 'servo' ? f('setHigh', 'PWM IN THE TURN', { min: 0, max: 5000, int: 1 }) : null
    ]);
  }
  function angleRow() { return { html: '<label class="full sv-ang">ANGLE °<span><input type="range" min="0" max="359" step="1" id="sv-rng" value="' + Math.round(S.o.angle) + '"><input id="sv-angle" inputmode="decimal" value="' + Math.round(S.o.angle * 10) / 10 + '"></span></label>' }; }
  function range(n) { var r = []; for (var i = 1; i <= n; i++) r.push([i, i + ' of ' + n]); return r; }
  function gsdAt(alt) { var c = S.o.camera; return c ? c.senh * alt / sinTilt(c) / c.flen / c.imgh * 100 : null; }
  function unitOf(x) { return x.u === 'a' ? ' ' + U.aL() : x.u === 's' ? ' ' + U.sL() : ''; }
  function shown(x) {
    var o = S.o, v;
    if (x.k === 'gsd' && !o.fleet) { v = S.res && S.res.ok && S.resRev === S.rev && o.frame === 0 ? S.res.stats.gsdCm : gsdAt(o.alt); return v == null ? '' : +v.toFixed(2); }
    if (x.cam) return o.camera ? o.camera[x.k] : '';
    if (x.gim) return Math.round((x.k === 'gPitch' ? -o.camera.tilt : x.k === 'gFov' ? o.camera.fov : o.camera.imgw) * 10) / 10;
    if (x.dflt != null && o[x.k] == null) return x.dflt;
    v = x.live && x.dis && S.res && S.res.ok ? S.res.stats[x.live] : o[x.k];
    if (x.u === 'a') v = U.aN(v); else if (x.u === 's') v = U.sN(v);
    return Math.round(v * 100) / 100;
  }
  function html(x) {
    if (!x) return '';
    if (x.html) return x.html;
    var id = 'sf-' + x.k, tip = x.tip ? ' title="' + esc(x.tip) + '"' : '', dis = x.dis ? ' disabled' : '', w = x.w ? ' full' : '';
    if (x.t === 'c') return '<label class="chkrow' + w + '"' + tip + '><input type="checkbox" id="' + id + '"' + (S.o[x.k] || x.force ? ' checked' : '') + dis + '> ' + esc(x.l) + '</label>';
    if (x.t === 's') return '<label class="' + w + '"' + tip + '>' + esc(x.l) + '<select id="' + id + '"' + dis + '>' + x.o.map(function (q) { return '<option value="' + esc(q[0]) + '"' + (String(S.o[x.k]) === String(q[0]) ? ' selected' : '') + '>' + esc(q[1]) + '</option>'; }).join('') + '</select></label>';
    return '<label class="' + w + '"' + tip + '>' + esc(x.l + unitOf(x)) + '<input id="' + id + '" inputmode="decimal" autocomplete="off" value="' + esc(shown(x)) + '"' + dis + '></label>';
  }
  /** After a field's change event: the focus has reached the next field by then, and the rebuild can keep it there. */
  function later() { setTimeout(function () { if (!S.open) return; sig = ''; keep(); changed(); }, 0); }
  function bind(x) {
    if (!x || x.html) return;
    var el = $('sf-' + x.k);
    if (!el) return;
    el.onchange = function () {
      var o = S.o, v;
      if (x.t === 'c') o[x.k] = this.checked;
      else if (x.t === 's') o[x.k] = x.num ? +this.value : this.value;
      else {
        v = parseFloat(String(this.value).replace(',', '.'));
        if (!isFinite(v)) { sig = ''; render(); return; }
        if (x.u === 'a') v = U.aIn(v); else if (x.u === 's') v = U.sIn(v);
        if (x.min != null) v = Math.max(x.min, v);
        if (x.max != null) v = Math.min(x.max, v);
        if (x.int) v = Math.round(v);
        if (x.gim) {
          var g = o.camera;
          o.camera = gimbalCam(x.k === 'gFov' ? v : g.fov, x.k === 'gPitch' ? v : -g.tilt, x.k === 'gImgw' ? v : g.imgw);
        } else if (x.k === 'gsd' && !o.fleet) {
          // the altitude that gives this resolution; for AMSL, on top of the ground it was worked out over
          var h = v / 100 * o.camera.imgh * o.camera.flen / o.camera.senh * sinTilt(o.camera), st = S.res && S.res.ok ? S.res.stats : null;
          if (o.frame === 0 && !st) { sig = ''; render(); return; }
          o.alt = Math.max(1, Math.round((o.frame === 0 ? o.alt - st.heightM + h : h) * 10) / 10);
        } else if (x.cam) {
          if (v <= 0) { sig = ''; render(); return; }
          o.camera = Object.assign({ name: 'Custom', flen: 16, senw: 23.5, senh: 15.6, imgw: 6000, imgh: 4000 }, o.camera);
          o.camera[x.k] = v; o.camera.name = 'Custom';
        } else o[x.k] = v;
      }
      if (!o.fleet && x.k === 'frame' && S.prevFrame !== o.frame) reframe(S.prevFrame, o.frame);
      if (x.k === 'split') o.part = Math.min(o.part, o.split);
      if (x.k === 'angleMode' && o.angleMode === 'wind') {
        var a = act();
        if (a && a.windFrom != null && a.windMs > 0) o.angle = Math.round((a.windFrom + 90) % 180);
        else { Ops.toast('No wind from the selected vehicle: set the angle by hand'); o.angleMode = 'set'; }
      }
      later();
    };
    if (x.t === 'n') el.onkeydown = function (e) { if (e.key === 'Enter') this.blur(); };
  }
  /** Changing the reference keeps the height over the ground: an AMSL figure is not an above-ground one. */
  function reframe(from, to) {
    var st = S.res && S.res.ok ? S.res.stats : null;
    if (!st || st.groundMin == null || (from !== 0 && to !== 0)) return;
    var g = (st.groundMin + st.groundMax) / 2;
    S.o.alt = Math.max(1, Math.round(to === 0 ? S.o.alt + g : st.heightM));
    Ops.toast('Altitude now ' + U.a(S.o.alt) + (to === 0 ? ' AMSL' : '') + ', the same height over the ground');
  }

  // ---------------------------------------------------------------- figures and warnings
  function figures() {
    var r = S.res, st = r.stats, o = S.o, h = home(), a = r.track[0], z = r.track[r.track.length - 1];
    var way = h ? Ops.endu.dist([h.lat, h.lon], a) + Ops.endu.dist([h.lat, h.lon], z) : 0, sp = o.speed, total = st.lengthM + way;
    var held = vclass() !== 'Plane' && vclass() !== 'Rover' && o.delay > 0 ? o.delay * r.items.filter(function (x) { return x.cmd === 16; }).length : 0;
    var ha = st.areaM2 / 1e4, big = Math.pow(U.dIn(1), 2), turn = 2 * sp * sp / (9.80665 * Math.tan(bankDeg() * D2R));
    var q = [['AREA', U.dL() === 'km' && ha < 100 ? ha.toFixed(ha < 10 ? 2 : 1) + ' ha' : (st.areaM2 / big).toFixed(2) + ' ' + U.dL() + '²'],
      ['LANES', o.pattern === 'spiral' ? '~' + st.lanes + ' laps' : st.lanes], ['PHOTOS', o.trigger === 'none' ? 'none' : st.shots],
      ['ITEMS', r.items.length],
      ['DISTANCE', Ops.fmtDist(total), 'With the way from and to home'], ['FLIGHT TIME', Ops.fmtDur(total / (sp * .8) + held), 'At 80 % of the flying speed, to allow for the turns (as Mission Planner)'],
      ['LANE GAP', U.aN(st.laneM).toFixed(1) + ' ' + U.aL()], ['PHOTO GAP', st.shotM > 0 && o.trigger !== 'none' ? U.aN(st.shotM).toFixed(0) + ' ' + U.aL() + ' ' + (st.shotM / sp).toFixed(1) + ' s' : '--', 'Distance and time between photos'],
      ['FOOTPRINT', st.footW ? U.aR(st.footW) + ' × ' + U.a(st.footH) : '--'], ['RESOLUTION', st.gsdCm ? st.gsdCm.toFixed(1) + (st.gsdMaxCm && st.gsdMaxCm > st.gsdCm * 1.05 ? '–' + st.gsdMaxCm.toFixed(1) : '') + ' cm' : '--', 'Centimetres per pixel: at the planned height, and over the lowest ground'],
      ['GROUND', st.groundMin != null ? U.aR(st.groundMin) + '–' + U.a(st.groundMax) : st.terrainMissing ? 'loading…' : '--', 'Terrain height under the track, AMSL'],
      ['MIN SHUTTER', st.gsdCm ? '1/' + Math.floor(sp / (st.gsdCm / 200)) : '--', 'Slowest shutter for half a pixel of motion blur']];
    if (vclass() === 'Plane') q.push(['TURN DIA.', U.a(turn), 'At ' + bankDeg() + '° of bank and the flying speed']);
    return { q: q, turn: turn };
  }
  function warnings(turn) {
    var r = S.res, st = r.stats, o = S.o, w = [], lanes = o.pattern === 'grid' || o.pattern === 'cross';
    var n = PS.othersCount(S.isNew ? null : S.id) + r.items.length;
    var add = function (t, fix, bad) { w.push({ t: t, fix: fix, bad: bad }); };
    if (n > PS.max) add(n + ' mission items with this survey; a vehicle holds at most ' + PS.max + '.',
      o.trigger === 'digicam' || (o.trigger === 'repeat' && !o.breakStarts) ? ['Trigger by distance', function () { o.trigger = 'dist'; }] : ['Split into ' + Math.ceil(n / PS.max * o.split * 1.1 + .5), function () { o.split = Math.ceil(n / PS.max * o.split * 1.1 + .5); o.part = 1; }], 1);
    if (st.aglMin != null && st.aglMin < 1) add('The track goes into the ground: up to ' + U.a(-st.aglMin) + ' below the surface.', ['Follow the terrain', follow], 1);
    else if (st.sidelapMin != null && o.frame !== 10 && st.sidelapMin <= 0) add('Gaps between the photos over the highest ground: the camera is only ' + U.a(st.aglMin) + ' above it.', ['Follow the terrain', follow], 1);
    else if (st.sidelapMin != null && o.frame !== 10 && (1 - st.laneM / (o.camForward ? st.footW : st.footH)) * 100 - st.sidelapMin > 8)
      add('Over the highest ground the sidelap drops to ' + st.sidelapMin + ' %' + (st.overlapMin != null ? ' and the overlap to ' + st.overlapMin + ' %' : '') + '.', ['Follow the terrain', follow]);
    if (vclass() === 'Plane' && lanes && st.lanes > 2 && turn > st.laneM * ((o.minLaneSep || 0) + 1) * 1.02) {
      var skip = Math.ceil(turn / st.laneM) - 1;
      add('The turn needs ' + U.a(turn) + ', the next lane is ' + U.a(st.laneM * ((o.minLaneSep || 0) + 1)) + ' away: the plane swings wide and joins the lane late.',
        skip < st.lanes / 2 ? ['Skip ' + skip + ' lane' + (skip > 1 ? 's' : '') + ' at each turn', function () { o.minLaneSep = skip; }] :
          ['Overshoot and lead-in ' + U.a(Math.ceil(turn / 2 / 10) * 10), function () { o.overshoot1 = o.overshoot2 = o.leadIn1 = o.leadIn2 = Math.ceil(turn / 2 / 10) * 10; }, o.overshoot1 >= turn / 2 - 10 && o.leadIn1 >= turn / 2 - 10]);
    }
    if (oblique(o.camera)) add('The camera looks ahead at -' + Math.round(o.camera.tilt) + '°: the photos are oblique. Good for looking at things, not for a map or orthophoto.', ['Straight down (-90°)', function () { o.camera = gimbalCam(o.camera.fov, -90, o.camera.imgw); }]);
    if (isGimbal(o.camera) && mountNote(act())) add(mountNote(act()));
    if (o.trigger !== 'none' && o.trigger !== 'servo' && st.shotM > 0 && st.shotM / o.speed < 1) add('A photo every ' + (st.shotM / o.speed).toFixed(1) + ' s: check the camera can keep up.');
    if (o.frame === 3 && st.aglMin == null && !st.terrainMissing) add('The height of home is not known yet: the height over the ground is not checked.');
    if (st.terrainMissing) add('Terrain data is incomplete here: overlap over high ground is not fully checked.');
    return w;
  }
  function fleetFigures() {
    if (S.res.patrol) return patrolFigures();
    var r = S.res, used = r.vehicles.filter(function (v) { return v.used; }), big = Math.pow(U.dIn(1), 2), sum = function (k) { return used.reduce(function (s, v) { return s + v[k]; }, 0); };
    return [['AREA', U.dL() === 'km' && r.areaM2 < 1e6 ? (r.areaM2 / 1e4).toFixed(1) + ' ha' : (r.areaM2 / big).toFixed(2) + ' ' + U.dL() + '²'], ['COVERED', Math.floor((1 - r.leftM2 / r.areaM2) * 100) + ' %'],
      ['VEHICLES', used.length + ' of ' + vehicles().length], ['PHOTOS', S.o.trigger === 'none' ? 'none' : sum('shots')], ['ALL DOWN', 'T+' + Ops.fmtDur(r.endSec), 'From the first START to the last landing'],
      ['START GAP', startGap() + ' s', 'PREFERENCES · SEVERAL VEHICLES'], ['LANES', sum('lanes')], ['RESOLUTION', S.o.gsd + ' cm']];
  }
  function patrolFigures() {
    var r = S.res, P = r.patrol, used = r.vehicles.filter(function (v) { return v.used; });
    var rv = function (k) { var a = P.revisitSec[k], t = P.targetSec[k]; return a == null ? '--' : Math.round(a / 60) + '/' + Math.round(t / 60) + ' min'; };
    return [['CELLS', used.length + ' of ' + vehicles().length, 'One aircraft per cell in the air; the rest relieve them'],
      ['AIRCRAFT', P.airframes + (P.shortfall ? ' · short' : ''), 'Needed in the air and on the ground to keep every cell covered through battery swaps'],
      ['P1 EVERY', rv(0), 'Seen every … / wanted every …'], ['P2 EVERY', rv(1), 'Seen every … / wanted every …'], ['P3 EVERY', rv(2), 'Seen every … / wanted every …'],
      ['P1 RES.', P.gsdM[0] + ' m', 'Johnson: the coarsest ground resolution for the P1 task and chance (' + P.px[0] + ' px across the target)'], ['P3 RES.', P.gsdM[2] + ' m', P.px[2] + ' px across the target']];
  }
  function fleetWarnings() {
    var r = S.res, w = [], used = r.vehicles.filter(function (v) { return v.used; }), add = function (t, fix, bad) { w.push({ t: t, fix: fix, bad: bad }); };
    var terrain = ['Follow the terrain', function () { S.o.frame = 10; }];
    if (r.patrol) (r.patrol.notes || []).forEach(function (t) { add(t); });
    if (r.leftM2 > 0) add('One battery each covers ' + Math.floor((1 - r.leftM2 / r.areaM2) * 100) + ' %. The red part is left: ' + (r.leftM2 / 1e6).toFixed(2) + ' km².', ['Coarser: ' + (S.o.gsd * 1.25).toFixed(1) + ' cm', function () { S.o.gsd = Math.round(S.o.gsd * 12.5) / 10; }]);
    (r.conflicts || []).forEach(function (c) { add(nameOf(c.a) + ' and ' + nameOf(c.b) + ' may come within ' + U.d(c.h) + ' and ' + U.a(c.v) + ' of height at T+' + Ops.fmtDur(c.t) + '. ' + (r.gapOk ? 'A longer START interval clears it.' : 'Turn the lane angle or leave one out.'), r.gapOk ? ['START ' + r.gapOk + ' s apart', function () { Ops.setStartGap(r.gapOk); }] : null, 1); });
    if (anyGimbal() && (S.o.gTilt != null ? S.o.gTilt : -30) > -89.5) add('The gimbal cameras look ahead at ' + (S.o.gTilt != null ? S.o.gTilt : -30) + '°: oblique photos, not for a map.', ['Straight down (-90°)', function () { S.o.gTilt = -90; }]);
    used.forEach(function (v) { var x = vehOf(v.key); if (x && fvOf(x).cam === GIMBAL && mountNote(x)) add(mountNote(x)); });
    used.forEach(function (v) {
      var o = vehOf(v.key), p = o && o.perf || {}, n = nameOf(v.key), every = o ? v.shotM / Ops.endu.cruiseOf(o) : 9;
      if (v.items.length > PS.max) add(n + ' would carry ' + v.items.length + ' items; a vehicle holds at most ' + PS.max + '.', S.o.trigger === 'digicam' ? ['Trigger by distance', function () { S.o.trigger = 'dist'; }] : null, 1);
      if (v.aglMin != null && v.aglMin < 1) add(n + '\'s track goes into the ground.', terrain, 1);
      else if (v.sidelapMin != null && S.o.frame !== 10 && S.o.sidelap - v.sidelapMin > 8) add(n + ': the sidelap drops to ' + v.sidelapMin + ' % over the highest ground.', terrain);
      if (p.linkRangeKm && v.farKm > p.linkRangeKm) add(n + ' goes ' + v.farKm + ' km from home; its link reaches ' + p.linkRangeKm + ' km.');
      if (S.o.trigger !== 'none' && S.o.trigger !== 'servo' && every < 1) add(n + ' takes a photo every ' + every.toFixed(1) + ' s: check its camera can keep up.');
    });
    if (r.terrainMissing) add('Terrain data is still loading: heights are not final.', null, 1);
    return w;
  }
  function follow() {
    var st = S.res.stats;
    S.o.alt = Math.max(1, Math.round(S.o.frame === 0 ? st.heightM : S.o.alt)); S.o.frame = 10;
    Ops.toast('Altitude ' + U.a(S.o.alt) + ' above terrain. The vehicle needs terrain following on (TERRAIN_ENABLE 1).', 5000);
  }

  // ---------------------------------------------------------------- panel
  var sig = '', W = [];
  function camSelect() {
    var c = S.o.camera, names = S.cams.map(function (x) { return x.name; }), known = c && names.indexOf(c.name) >= 0;
    var group = function (l, list) { return list.length ? '<optgroup label="' + l + '">' + list.map(function (x) { return '<option value="n:' + esc(x.name) + '"' + (known && c.name === x.name ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</optgroup>' : ''; };
    return '<label class="full">CAMERA<select id="sv-cam"><option value="">No camera: set the spacing by hand</option><option value="g"' + (isGimbal(c) ? ' selected' : '') + '>' + GIMBAL + ' · ' + camOf(act()).fov + '° FOV, ' + camOf(act()).pitch + '°</option>' + (c && !known && !isGimbal(c) ? '<option value="c" selected>' + esc(c.name) + '</option>' : '') +
      group('My cameras', S.cams.filter(function (x) { return x.user; })) + group('Built in', S.cams.filter(function (x) { return !x.user; })) + '</select></label>';
  }
  function render() {
    if (!S.open) return;
    $('sv-title').textContent = (S.isNew ? 'NEW ' : '') + (S.o.fleet ? 'FLEET SURVEY' : 'SURVEY') + ' · ' + S.name;
    var body = $('sv-body'), o = S.o, fs = fields();
    S.prevFrame = o.frame;
    var ar = areas(), fresh = S.res && S.resRev === S.rev;
    var s = JSON.stringify([S.tab, o, S.draw ? S.draw.pts.length : -1, S.pts.length, S.cams.length, S.camName, ar.map(function (a) { return a.id + a.name; }), vclass(), U.units, vehicles().length > 1, o.fleet ? [S.fv, vehicles().map(function (v) { return [v.key, v.name, v.surveyCam, v.perf]; }), S.res && (S.res.ok ? S.res.vehicles.map(function (v) { return [v.used, v.areaM2, v.altM, v.durSec, v.why]; }).concat([S.res.patrol ? S.res.patrol.cells : 0]) : S.res.why)] : fresh && S.tab === 'grid' && S.res.ok ? [S.res.stats.laneM, S.res.stats.shotM] : 0]);
    // a field being typed in (or the angle slider being dragged) is left alone; otherwise the focus survives the rebuild
    var el = body.contains(document.activeElement) ? document.activeElement : null, typing = el && el.tagName === 'INPUT' && el.type !== 'checkbox' && el.value !== el.defaultValue;
    if (s !== sig && !typing) {
      sig = s;
      var pats = [['grid', 'Grid'], ['cross', 'Cross'], ['corridor', 'Corridor'], ['spiral', 'Spiral']];
      var src = '<label class="full">AREA FROM<select id="sv-src"><option value="">' + (S.draw ? 'Drawing on the map' : S.pts.length + (corridor() ? ' points' : ' corners') + ' on the map') + '</option><option value="draw">Draw it again</option><option value="kml">Import KML / KMZ…</option>' +
        (ar.length ? '<optgroup label="Zones">' + ar.map(function (a, i) { return '<option value="' + i + '">' + esc(a.name) + ' · ' + esc(a.kind) + '</option>'; }).join('') + '</optgroup>' : '') + '</select></label>';
      var top = body.scrollTop;
      body.innerHTML = '<div class="seg full" id="sv-pat">' + pats.map(function (p) { return '<button data-p="' + p[0] + '" class="' + (o.pattern === p[0] ? 'on' : '') + '"' + (o.fleet && p[0] !== 'grid' ? ' disabled title="A fleet flies a plain grid"' : '') + '>' + p[1] + '</button>'; }).join('') + '</div>' + src +
        (S.draw ? '<div class="sv-draw full"><b>' + (corridor() ? 'Draw the centre line' : 'Draw the area') + '</b><span>Click the map for each ' + (corridor() ? 'point' : 'corner') + ' (' + S.draw.pts.length + ' so far). ' +
          (corridor() ? 'Double-click or Enter finishes.' : 'Click the first corner, double-click or Enter to finish.') + ' Backspace removes the last one.</span><div class="row"><button class="pbtn" id="sv-done"' + (S.draw.pts.length < least() ? ' disabled' : '') + '>Finish</button><button class="pbtn" id="sv-undo"' + (S.draw.pts.length ? '' : ' disabled') + '>Undo point</button><button class="pbtn" id="sv-stop">Cancel</button></div></div>' : '') +
        (vehicles().length > 1 || o.fleet ? '<div class="seg full" id="sv-who"><button data-w="0" class="' + (o.fleet ? '' : 'on') + '">One vehicle</button><button data-w="1" class="' + (o.fleet ? 'on' : '') + '">Whole fleet</button></div>' : '') +
        (o.fleet ? fleetTable() : camSelect()) + '<div class="seg full" id="sv-tabs">' + [['simple', 'Simple'], ['grid', 'Grid options'], ['camera', 'Camera config']].map(function (t) { return '<button data-t="' + t[0] + '" class="' + (S.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>'; }).join('') + '</div>' +
        fs.map(html).join('');
      body.scrollTop = top;
      fs.forEach(bind);
      wire();
      if (el && el.id && $(el.id)) { $(el.id).focus({ preventScroll: true }); if (el.tagName === 'INPUT' && el.type === 'text') $(el.id).select(); }
    }
    var foot = '', can = false, r = S.res;
    W = [];
    if (S.draw) foot = '';
    else if (!r) foot = '<div class="hint">Computing…</div>';
    else if (!r.ok) foot = '<div class="sv-w bad">' + esc(r.why || 'No survey') + '</div>';
    else {
      var fg = r.fleet ? { q: fleetFigures() } : figures();
      W = r.fleet ? fleetWarnings() : warnings(fg.turn);
      can = fresh && !W.some(function (x) { return x.bad && /at most|still loading/.test(x.t); });
      foot = '<div class="sv-st">' + fg.q.map(function (x) { return '<span' + (x[2] ? ' title="' + esc(x[2]) + '"' : '') + '>' + x[0] + '</span><b class="mono">' + esc(x[1]) + '</b>'; }).join('') + '</div>' +
        W.map(function (x, i) { return '<div class="sv-w' + (x.bad ? ' bad' : '') + '">' + esc(x.t) + (x.fix && !x.fix[2] ? '<button class="fix" data-w="' + i + '">' + esc(x.fix[0]) + '</button>' : '') + '</div>'; }).join('');
    }
    Ops.setHtml($('sv-foot'), foot);
    $('sv-acts').hidden = !!S.draw;
    $('sv-new').hidden = S.isNew;
    $('sv-add').disabled = !can;
    if (o.fleet) { var nu = r && r.ok && r.fleet ? r.vehicles.filter(function (v) { return v.used; }).length : 0; $('sv-add').textContent = (S.isNew ? 'Make ' : 'Update ') + (nu || '') + ' mission' + (nu === 1 ? '' : 's'); }
    else $('sv-add').textContent = (S.isNew ? 'Add to mission' : 'Update survey') + (o.split > 1 ? ' · part ' + o.part : '');
    setTimeout(fly.place, 0);
  }
  function wire() {
    $('sv-pat').onclick = function (e) {
      var b = e.target.closest('button[data-p]');
      if (!b || b.dataset.p === S.o.pattern) return;
      var was = corridor();
      S.o.pattern = b.dataset.p;
      if (S.o.startFrom !== 'home' && was !== corridor()) S.o.startFrom = 'home';
      keep();
      // a centre line is not an area: draw again when going between the two
      if (was !== corridor() && !S.draw) { if (was && S.pts.length < 3 || corridor()) { startDraw(); return; } }
      changed();
    };
    $('sv-tabs').onclick = function (e) { var b = e.target.closest('button[data-t]'); if (b) { S.tab = b.dataset.t; $('sv-body').scrollTop = 0; render(); } };
    $('sv-src').onchange = function () {
      var v = this.value;
      this.value = '';
      if (v === 'draw') startDraw();
      else if (v === 'kml') { S.importing = Date.now(); send({ type: 'zonesImport' }); }
      else if (v !== '') useArea(areas()[+v]);
    };
    if ($('sv-who')) $('sv-who').onclick = function (e) { var b = e.target.closest('button[data-w]'); if (b) setFleet(b.dataset.w === '1'); };
    $('sv-body').querySelectorAll('[data-fv]').forEach(function (x) { x.onchange = function () { S.fv[x.dataset.fv].on = x.checked; later(); }; });
    $('sv-body').querySelectorAll('[data-fc]').forEach(function (x) {
      x.onchange = function () {
        var v = vehOf(x.dataset.fc);
        S.fv[x.dataset.fc].cam = x.value;
        // a vehicle with a FLEET role keeps its camera in fleet.json, any other on this laptop
        if (v && v.fleetRole) send({ type: 'fleetCamera', sysid: v.sysid, camera: x.value });
        else if (v) { var m = myCams(); m[v.sysid] = x.value; Ops.store('opsgcs.survey.cams', JSON.stringify(m)); }
        later();
      };
    });
    if ($('sv-cam')) $('sv-cam').onchange = function () {
      if (this.value === 'g') { var gc = camOf(act()); S.o.camera = gimbalCam(gc.fov, gc.pitch); S.o.manual = false; S.o.camForward = true; keep(); changed(); }
      else if (this.value.indexOf('n:') === 0) pickCam(this.value.slice(2));
      else if (this.value === '') { if (S.res && S.res.ok) { S.o.laneM = S.res.stats.laneM; S.o.shotM = S.res.stats.shotM || S.o.shotM; } S.o.camera = null; S.o.footprints = false; S.tab = 'grid'; keep(); changed(); }
    };
    if ($('sv-done')) { $('sv-done').onclick = finishDraw; $('sv-undo').onclick = undoPoint; $('sv-stop').onclick = cancelDraw; }
    if ($('sv-rng')) {
      var set = function (v) { S.o.angleMode = 'set'; S.o.angle = ((v % 360) + 360) % 360; };
      $('sv-rng').oninput = function () { set(+this.value); $('sv-angle').value = this.value; $('sf-angleMode').value = 'set'; S.rev++; request(); };
      $('sv-rng').onchange = function () { this.blur(); sig = ''; changed(); };
      $('sv-angle').onchange = function () { var v = parseFloat(this.value); if (isFinite(v)) set(v); later(); };
      $('sv-angle').onkeydown = function (e) { if (e.key === 'Enter') this.blur(); };
    }
    if ($('sv-camsave')) {
      $('sv-camname').onchange = function () { S.camName = this.value.trim(); };
      $('sv-camsave').onclick = function () {
        var n = $('sv-camname').value.trim();
        if (!S.o.camera) { Ops.toast('Fill in the camera figures first'); return; }
        if (!n || n === 'Custom') { Ops.toast('Give the camera a name'); $('sv-camname').focus(); return; }
        send({ type: 'planSurveyCamSave', camera: Object.assign({}, S.o.camera, { name: n }) });
      };
    }
  }
  var foot = $('sv-foot');
  foot.addEventListener('pointerdown', function (e) {
    var b = e.button === 0 && e.target.closest('button.fix');
    if (!b || !W[+b.dataset.w]) return;
    W[+b.dataset.w].fix[1]();
    sig = ''; keep(); changed();
  });
  $('sv-cancel').onclick = function () {
    if (S.isNew) { S.pts = []; S.id = null; }
    close();
  };
  $('sv-new').onclick = function () { PS.editing(null); start(); };
  $('sv-add').onclick = function () {
    var r = S.res;
    if (!r || !r.ok || S.resRev !== S.rev) return;
    if (r.fleet) {
      var was = S.isNew, ps = r.vehicles.filter(function (v) { return v.used; }).sort(function (a, b) { return a.slot - b.slot; }).map(function (v) {
        var q = vehOf(v.key);
        return { key: v.key, name: q ? q.name : v.key, color: colorOf(v.key), airframe: q ? frameOf(q) : '', cruise: q ? Ops.endu.cruiseOf(q) : 10, home: v.home, items: v.items };
      });
      PS.putFleet(S.id, S.name, { pts: S.pts, o: S.o, fv: S.fv }, ps);
      S.isNew = false;
      close();
      Ops.toast(S.name + ': ' + ps.length + (was ? ' missions made' : ' missions updated') + ', one for each vehicle. Write all sends them with one confirm; Ctrl+Z undoes it.', 7000);
      return;
    }
    var isNew = S.isNew, name = S.name, part = S.o.split > 1 ? ', part ' + S.o.part + ' of ' + S.o.split : '';
    var out = PS.put(S.id, { name: name, pts: S.pts, o: S.o }, r.items, S.o.ends === 'none' ? null : S.o.ends);
    S.isNew = false;
    close();
    Ops.toast(name + part + (isNew ? ' added' : ' updated') + ': ' + r.items.length + ' items from item ' + out.at + (out.added.length ? ', with ' + out.added.join(' and ') : '') + '. Ctrl+Z undoes it.', 6000);
  };

  U.onChange(function () { sig = ''; render(); });
  Ops.onScreen(function () { close(); });
  var lastV = null;
  Ops.onState(function () { if (!S.open) return; var v = act(), k = v ? v.key : null; if (S.o && S.o.fleet) { // a vehicle came, left, or got another role, camera or START interval
      var fk = JSON.stringify([vehicles().map(function (x) { return [x.key, x.name, x.surveyCam, x.perf, x.home]; }), startGap()]);
      if (fk !== S.fk) { S.fk = fk; S.rev++; request(); render(); }
      return;
    }
    if (k !== lastV) { lastV = k; sig = ''; request(); render(); } });

  Ops.survey = { edit: edit, close: close,
    /** New mission: an area drawn and not yet added, or imported shapes, do not come back with the next survey. */
    forget: function () { close(); S.id = null; S.pts = []; S.kml = null; S.res = null; S.isNew = true; },
    takeImport: takeImport, isOpen: function () { return S.open; } };
})();
