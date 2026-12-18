/* Demo data for reviewing the operator UI in a plain browser. Not used inside Mission Planner,
   where app.js receives real state over the WebView2 bridge. */
window.OpsDemo = (function () {
  var cb, t0 = Date.now(), layers = { viewshed: false, source: 'Sensor', weather: false }, active = '1:1';
  var role = 'OPERATOR', ovr = { '2:1': { armed: false, alt: 0, mode: 'Stabilize' } };   // demo ACTIONS: MR-2 starts disarmed on the ground
  function H(k, l, v, d, x) { return { key: k, level: l, value: v, detail: d, extra: x }; }
  var route = [[37.990, 23.640], [38.030, 23.700], [38.060, 23.760], [38.040, 23.830], [38.000, 23.860], [37.970, 23.800], [37.975, 23.730]];
  function mission() {
    var items = route.map(function (p, i) { return { seq: i, lat: p[0], lon: p[1], alt: i ? 300 : 0, nav: true }; });
    var legs = [], prof = [], marks = [], d = 0;
    for (var i = 1; i < route.length; i++) {
      var a = route[i - 1], b = route[i];
      var len = Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 87700);
      legs.push({ to: i, len: len });
      for (var k = 0; k < 20; k++) {
        var f = k / 20, dd = d + len * f;
        prof.push({ d: dd, amsl: i === 1 ? 120 + 380 * f : 500 - (i === route.length - 1 ? 200 * f : 0), terrain: 140 + 120 * Math.sin(dd / 1800) + 90 * Math.sin(dd / 700) + (dd > 9000 && dd < 11000 ? 180 : 0) });
      }
      d += len;
      marks.push({ d: d, amsl: 500 });
    }
    prof.push({ d: d, amsl: 300, terrain: 150 });
    return { ver: 1, items: items, legs: legs, profile: prof, wpMarks: marks, minClearance: 60 };
  }
  var M = mission();
  function veh(key, name, fw, mode, armed, lat, lon, alt, gs, hdg, batt, link, health, wp) {
    var worst = 0; health.forEach(function (h) { worst = Math.max(worst, h.level); });
    return { key: key, name: name, mavType: ({ ArduPlane: 1, ArduCopter2: 2, ArduRover: 10 })[fw] || 0, link: key[0] === '3' ? 'UDP :14551' : 'COM6 · 57600', sysid: +key[0], firmware: fw, connected: true, active: key === active, mode: mode, armed: armed, failsafe: false,
      hasPos: true, lat: lat, lon: lon, alt: alt, altAmsl: alt + 150, gs: gs, as: gs + 1.5, vs: 0.4, hdg: hdg, roll: 8, pitch: 3,
      battPct: batt, battV: 23.9, linkPct: link, wp: wp, wpCount: wp ? 7 : 0, wpDist: 640, distHome: 7420, distTrav: 18650, timeInAir: 1384,
      windFrom: 284, windMs: 10.8, home: { lat: 37.990, lon: 23.640 }, health: health, worst: worst };
  }
  var liveOn = false, pageAlerts = [];
  function liveItems(v) {
    var o = [], add = function (k, x) { o.push([k, String(x)]); };
    ['alt', 'altAmsl', 'gs', 'as', 'vs', 'hdg', 'roll', 'pitch', 'battPct', 'battV', 'linkPct', 'wp', 'wpDist', 'distHome', 'timeInAir', 'windFrom', 'windMs', 'lat', 'lon'].forEach(function (k) { add(k, v[k]); });
    var d = v.det || {};
    add('current', d.battA); add('battery_usedmah', Math.round(d.battUsed)); add('satcount', d.sats); add('gpshdop', d.hdop);
    ['vibex', 'vibey', 'vibez'].forEach(function (k, i) { add(k, (d.vibe || [])[i]); });
    ['ekfvelv', 'ekfposhor', 'ekfposvert', 'ekfcompv'].forEach(function (k, i) { add(k, [d.ekf.vel, d.ekf.posH, d.ekf.posV, d.ekf.comp][i]); });
    for (var i = 0; i < 40; i++) add('ch' + (i % 16 + 1) + (i < 16 ? 'in' : i < 32 ? 'out' : 'trim'), 1500 + ((i * 37) % 400));
    return o.sort(function (a, b) { return a[0].toLowerCase() < b[0].toLowerCase() ? -1 : 1; });
  }
  function state() {
    var t = (Date.now() - t0) / 1000;
    var vs = [
      veh('1:1', 'FW-1', 'ArduPlane', 'Auto', true, 38.052 - 0.002 * Math.sin(t / 20), 23.788 + 0.003 * Math.cos(t / 20), 320, 22.2, 117, 62, 96,
        [H('LINK', 1, '96%', 'GCS packet reception'), H('BATT', 1, '62%', '23.9 V, 14.2 A', '23.9 V · 14.2 A'), H('GPS', 1, '3D', '17 sats, HDOP 0.8', '17 sats · HDOP 0.8'), H('EKF', 1, '0.12', 'Max EKF variance ratio'), H('VIBE', 1, '14', 'X 8 Y 9 Z 14 m/s²', 'X 8 Y 9 Z 14')], 3),
      veh('2:1', 'MR-2', 'ArduCopter2', 'Loiter', true, 38.015, 23.690, 180, 0.4, 40, 31, 74,
        [H('LINK', 2, '74%', 'GCS packet reception'), H('BATT', 2, '31%', '22.1 V, 18.0 A', '22.1 V · 18.0 A'), H('GPS', 1, '3D', '14 sats, HDOP 0.9', '14 sats · HDOP 0.9'), H('EKF', 1, '0.21', 'Max EKF variance ratio'), H('VIBE', 1, '22', 'X 12 Y 15 Z 22 m/s²', 'X 12 Y 15 Z 22')], 0),
      veh('3:1', 'UGV-3', 'ArduRover', 'RTL', true, 37.985, 23.660, 0, 2.1, 250, 18, 45,
        [H('LINK', 3, '45%', 'GCS packet reception'), H('BATT', 3, '18%', '21.2 V, 6.0 A', '21.2 V · 6.0 A'), H('GPS', 1, '3D', '12 sats, HDOP 1.1', '12 sats · HDOP 1.1'), H('EKF', 1, '0.30', 'Max EKF variance ratio'), H('VIBE', 1, '9', 'X 4 Y 6 Z 9 m/s²', 'X 4 Y 6 Z 9')], 0)
    ];
    vs[1].zones = ['Exposed to MANPADS 1 · 2.4 km, line of sight'];
    // 14 Dec: card drop-down details and endurance inputs as the host sends them
    var DET = {
      '1:1': { battA: 14.2, battUsed: 15500 + t * 4, battCap: 22000, sats: 17, hdop: 0.8, fix: 3, vibe: [8, 9, 14], clip: [0, 0, 0], ekf: { vel: 0.12, posH: 0.08, posV: 0.10, comp: 0.05, terr: 0 }, rssi: 182, prearm: true, linkAge: 0.2, maxBank: 45, cruise: 22 },
      '2:1': { battA: 18.0, battUsed: 3600, battCap: 5200, sats: 14, hdop: 0.9, fix: 3, vibe: [12, 15, 22], clip: [0, 0, 3], ekf: { vel: 0.21, posH: 0.15, posV: 0.18, comp: 0.09, terr: 0 }, rssi: 150, prearm: false, linkAge: 1.4, maxBank: 30, cruise: 10 },
      '3:1': { battA: 6.0, battUsed: 8100, battCap: 10000, sats: 12, hdop: 1.1, fix: 3, vibe: [4, 6, 9], clip: [0, 0, 0], ekf: { vel: 0.3, posH: 0.2, posV: 0.2, comp: 0.1, terr: 0 }, rssi: 120, prearm: true, linkAge: 6.3, cruise: 3 }
    };
    var PERF = { '1:1': { cruiseMs: 22, enduranceMin: 120, reservePct: 20 }, '2:1': { cruiseMs: 10, enduranceMin: 35, reservePct: 25 }, '3:1': { cruiseMs: 3, enduranceMin: 240, reservePct: 20 } };
    vs.forEach(function (v) {
      v.det = DET[v.key]; v.perf = PERF[v.key]; v.cog = v.hdg; v.agl = v.alt ? v.alt - 40 : 0;
      var clips = v.det.clip || [0, 0, 0], clipTotal = clips.reduce(function (a, n) { return a + (+n || 0); }, 0);
      var signals = v.health.filter(function (h) { return ['BATT', 'EKF', 'VIBE'].indexOf(h.key) >= 0; });
      var findings = signals.filter(function (h) { return h.level === 2 || h.level === 3; });
      if (clipTotal > 0) findings.push(H('VIBE_CLIP', 2, String(clipTotal), 'X ' + clips[0] + ', Y ' + clips[1] + ', Z ' + clips[2] + ' clipping events'));
      v.hums = { available: v.connected, batteryUsedMah: v.det.battUsed, vibrationClips: clips, signals: signals, findings: findings };
    });
    if (window.__demoTerr) {
      var ph = ((Date.now() - window.__demoTerr) / 1000);
      vs[0].terrWarn = { lvl: 'warning', text: 'TERRAIN: ground contact in ' + Math.max(1, Math.round(14 - ph)) + ' s on present track · 210 m above the ground', agl: 210,
        escape: { in: Math.max(0, 6 - ph), cancelled: !!window.__demoEscCancel, done: ph >= 6 && !window.__demoEscCancel } };
    }
    vs.forEach(function (v) {   // task state as the host's TaskState gives it
      var m = String(v.mode || '').toUpperCase(), items = Math.max(0, (v.wpCount || 0) - 1);
      v.task = paused[v.key] ? { group: 'Mission', text: 'PAUSED at WP ' + v.wp, basis: 'pause sent from this GCS' }
        : /RTL/.test(m) ? { group: 'Recovery', text: 'RETURNING', basis: 'mode ' + m }
        : !v.armed ? { group: 'Ground', text: 'SAFE', basis: 'disarmed' }
        : m === 'AUTO' ? { group: 'Mission', text: 'EXECUTING WP ' + v.wp + '/' + items, basis: 'mission state from the vehicle' }
        : m === 'GUIDED' ? { group: 'OffMission', text: 'GOING TO', basis: 'mode GUIDED' }
        : { group: 'Ground', text: 'MANUAL · ' + m, basis: 'pilot mode ' + m };
      var tk = v.task.text.split(' ')[0];
      var ok = function (from) { return from.indexOf(tk) >= 0; };
      v.verbs = {
        start: ok(['READY']) ? { ok: true, label: 'START', sends: 'mode AUTO' } : { ok: false, label: 'START', why: 'not from ' + tk + ': START is for an armed vehicle on the ground' },
        'continue': ok(['PAUSED', 'HOLDING', 'GOING', 'MANUAL']) ? { ok: true, label: 'CONTINUE', sends: paused[v.key] ? 'undo the pause (continue, previous mode or last GO TO)' : 'mode AUTO' } : { ok: false, label: 'CONTINUE', why: 'not from ' + tk },
        hold: ok(['EXECUTING', 'GOING']) ? { ok: true, label: 'HOLD', sends: 'DO_PAUSE_CONTINUE 0, else the hold mode' } : { ok: false, label: 'HOLD', why: 'not from ' + tk + ': HOLD pauses a mission or a GO TO' },
        loiter: ok(['EXECUTING', 'PAUSED', 'COMPLETE', 'GOING', 'ORBITING', 'RETURNING', 'MANUAL']) ? { ok: true, label: 'LOITER', sends: 'the hold mode (plane LOITER, copter BRAKE, rover HOLD)' } : { ok: false, label: 'LOITER', why: 'not from ' + tk },
        goto: { ok: true, label: 'GO TO', sends: 'GCS GOTO (GUIDED to the point)' },
        orbit: v.vclass === 'Rover' ? { ok: false, label: 'ORBIT AT', why: 'not offered for rovers' } : { ok: true, label: 'ORBIT AT', sends: 'GCS ORBIT (loiter / DO_ORBIT round the point)' },
        lookAt: { ok: true, label: 'LOOK AT', sends: 'GCS ROI (DO_SET_ROI_LOCATION)' },
        circle: v.vclass === 'Copter' ? { ok: true, label: 'CIRCLE', sends: 'mode CIRCLE' } : { ok: false, label: 'CIRCLE', why: 'not offered for ' + String(v.vclass || 'other').toLowerCase() + 's' },
        restart: { ok: ok(['EXECUTING', 'PAUSED', 'HOLDING', 'GOING', 'COMPLETE']), label: 'RESTART', sends: 'MISSION_SET_CURRENT 1, then mode AUTO', why: 'not from ' + tk },
        skip: { ok: ok(['EXECUTING', 'PAUSED']), label: 'SKIP TO WP', sends: 'MISSION_SET_CURRENT $wp', why: 'not from ' + tk },
        'return': tk === 'RETURNING' ? { ok: false, label: 'RETURN', why: 'not from RETURNING' } : { ok: true, label: 'RETURN', sends: 'mode RTL' },
        land: v.vclass === 'Rover' ? { ok: false, label: 'LAND', why: 'not offered for rovers' } : v.armed ? { ok: true, label: 'LAND', sends: 'GCS LAND' } : { ok: false, label: 'LAND', why: 'not from SAFE' }
      };
      if (demoCmd[v.key]) { var c = demoCmd[v.key], age = (Date.now() - c.t) / 1000; v.cmd = { label: c.label, stage: age > 4 ? 'effect' : age > 1.5 ? 'accepted' : 'sent', age: Math.round(age) }; if (age > 20) delete demoCmd[v.key]; }
    });
    vs.forEach(function (v) { if (paused[v.key]) v.paused = { how: 'pause command, still AUTO', prev: 'AUTO', min: (Date.now() - paused[v.key]) / 60000 }; });
    vs.forEach(function (v) { // FLEET bindings: callsign and role tag, as the host sends them
      var b = fleet.bindings.filter(function (x) { return x.sysid === v.sysid; })[0];
      var r = b && fleet.roles.filter(function (x) { return x.id === b.role; })[0];
      if (r) { v.surveyCam = b.camera || r.surveyCamera; v.name = fleetName(b); v.fleetRole = r.id; v.roleName = r.name; v.roleTag = r.role; }
    });
    vs.forEach(function (v) {
      var o = ovr[v.key] || {};
      for (var k in o) v[k] = o[k];
      if (!v.armed) { v.alt = o.alt || 0; v.gs = 0; v.as = 0; v.timeInAir = 0; }
      v.vclass = ({ ArduPlane: 'Plane', ArduCopter2: 'Copter', ArduRover: 'Rover' })[v.firmware] || 'Other';
      v.inAir = v.armed && v.vclass !== 'Rover' && (v.alt > 3 || v.gs > 3);
      if (!v.settings) v.settings = v.vclass === 'Plane' ? { orbitRadius: 80, orbitRadiusParam: 'WP_LOITER_RAD', rtlAlt: 100, rtlAltParam: 'RTL_ALTITUDE' } : v.vclass === 'Copter' ? { orbitRadius: 10, orbitRadiusParam: 'CIRCLE_RADIUS', rtlAlt: 15, rtlAltParam: 'RTL_ALT' } : null;
      if (!v.landing) v.landing = v.vclass === 'Plane' ? { RTL_AUTOLAND: 0, WP_LOITER_RAD: 80, Q_ENABLE: 0, vtol: false, landStart: null, AIRSPEED_CRUISE: 22, TECS_LAND_ARSPD: 17, ROLL_LIMIT_DEG: 45, LAND_FLARE_ALT: 2, LAND_ABORT_THR: 90 } : v.vclass === 'Copter' ? { LAND_SPEED: 50, vtol: false, WPNAV_SPEED: 1000, PLND_ENABLED: 0 } : v.vclass === 'Rover' ? { WP_SPEED: 3, MIS_DONE_BEHAVE: 0 } : null;
      // parameters set from the page (PLAN's landing fixes) and the fence a vehicle may still hold (window.__demoFence)
      if (v.landing && demoPar[v.key]) v.landing = Object.assign({}, v.landing, demoPar[v.key]);
      v.fence = window.__demoFence && v.key === '1:1' ? { type: 4, total: 7 } : null;
      var fr = fleet.roles.filter(function (x) { return x.id === v.fleetRole; })[0], ff = fr && fr.sensors && fr.sensors[0] && fr.sensors[0].hfovDeg;
      v.cam = { fov: ff || 60, pitch: -30, from: ff ? 'FLEET role' : 'PREFERENCES', mount: v.key === '1:1' ? 1 : 0 };
      if (v.vclass === 'Plane') v.terrain = { TERRAIN_ENABLE: 1, TERRAIN_FOLLOW: (ovr[v.key] || {}).tf != null ? ovr[v.key].tf : 0, RTL_ALTITUDE: 150 };
    });
    var grid = [];
    for (var r = 0; r < 6; r++) for (var c = 0; c < 6; c++)
      grid.push({ lat: 38.13 - r * 0.036, lon: 23.58 + c * 0.0455, windDir: 285 + r * 3, windKt: 10 + c * 2 + r, precip: (r < 2 && c < 3) ? 1.4 + r : 0 });
    return {
      type: 'state', product: 'HCDI GCS', role: role,
      traffic: window.__demoPrefs && window.__demoPrefs.traffic.enabled ? [
        { id: '4691d2', lat: 37.99 + Math.sin(t / 90) * 0.05, lon: 23.55 + t * 0.0004 % 0.3, alt: 3350, hdg: 78, spd: 120, cs: 'AEE602', sq: 2301, thr: 0, age: 1 },
        { id: '468a13', lat: 38.06, lon: 23.70 - t * 0.0003 % 0.2, alt: 610, hdg: 265, spd: 55, cs: 'SXHAN', sq: 7000, thr: 1, age: 2 }] : [], sim: sim, simLog: simLog.splice(0), planDefaults: { minClearance: 60, defaultAlt: 120, defaultFrame: 'REL' }, links: demoLinks(),
      link: { connected: true, port: 'COM6', baud: '57600', ports: ['COM6', 'UDP', 'TCP', 'AUTO'], bauds: ['57600', '115200'] },
      vehicles: vs,
      commands: [{ label: 'Loiter here', mode: 'Loiter' }, { label: 'Return (RTL)', mode: 'RTL', caution: true }, { label: 'Resume mission', mode: 'Auto' }],
      modes: ['Manual', 'Circle', 'Stabilize', 'FBWA', 'FBWB', 'Cruise', 'Auto', 'RTL', 'Loiter', 'Guided', 'QHover', 'QLoiter', 'QLand', 'QRTL'],
      live: liveOn ? { key: active, name: (vs.filter(function (x) { return x.key === active; })[0] || vs[0]).name, items: liveItems(vs.filter(function (x) { return x.key === active; })[0] || vs[0]) } : undefined,
      alerts: pageAlerts.concat([
        { t: '14:31:02Z', veh: 'UGV-3', level: 3, text: 'BATT 18% - 21.2 V, 6.0 A' },
        { t: '14:29:40Z', veh: 'MR-2', level: 2, text: 'LINK 74% - GCS packet reception' },
        { t: '14:28:15Z', veh: 'FW-1', level: 0, text: 'Mode AUTO' }]),
      layers: { viewshed: layers.viewshed && !layers.camera, camera: !!layers.camera, source: 'Radio', weather: layers.weather, vsStatus: layers.camera ? 'Off: the camera view (CAM) is on' : 'GCS radio: 58% covered · 15 km · 212 ms' },
      weather: layers.weather ? { ver: 1, fetched: new Date(Date.now() - 6 * 60000).toISOString(), staleMin: 30, cellLat: 0.036, cellLon: 0.0455, grid: grid,
        lines: [['Wind sfc (model)', '290° / 14 kt G22'], ['Wind LGAV', '290 / 14 kt G22'], ['Wind @ vehicle', '284° / 21 kt (EKF)'], ['Ceiling', 'BKN 2400 ft (LGAV)'], ['Visibility', '9.7+ km (LGAV) -RA'], ['Temp / QNH', '14 °C / 1012 hPa']],
        alert: 'Precipitation 2.4 mm, 9 km NW', errors: null } : undefined,
      camView: demoCam(vs),
      routes: routesOn ? { ver: routesVer, list: vs.map(function (v) { var m0 = wrote[v.key] || (v.key === '1:1' ? route : []); return { key: v.key, name: v.name, n: m0.length, unread: v.key === '3:1' && !m0.length, pts: m0 }; }) } : undefined,
      mission: M
    };
  }
  // CAM: one footprint per selected vehicle (host: CameraObserve). A wedge along the heading stands in for the terrain cut.
  var routesOn = false, routesVer = 1, wrote = {}, demoPar = {};   // MSN: what was written to each vehicle in this demo
  var camKeys = [], camVer = 0, camSig = '', camLast = null;
  function demoCam(vs) {
    if (!layers.camera) { if (camLast && camLast.views.length) { camSig = ''; camLast = { ver: ++camVer, views: [] }; return camLast; } return undefined; }
    var keys = camKeys.length > 1 ? camKeys : [active];
    var on = vs.filter(function (v) { return keys.indexOf(v.key) >= 0 && v.lat; });
    var sig = on.map(function (v) { return v.key + Math.round(v.lat * 500) + Math.round(v.lon * 500) + Math.round(v.hdg / 10); }).join('|');
    if (sig === camSig) return camLast;
    camSig = sig;
    camLast = { ver: ++camVer, views: on.map(function (v) {
      var c = document.createElement('canvas'); c.width = c.height = 128;
      var g = c.getContext('2d'), a = (v.hdg - 90) * Math.PI / 180, h = 30 * Math.PI / 180;
      g.fillStyle = 'rgba(198,244,50,0.43)'; g.beginPath(); g.moveTo(64, 64); g.arc(64, 64, 62, a - h, a + h); g.closePath(); g.fill();
      var d = 0.03;
      return { key: v.key, veh: v.name, png: c.toDataURL('image/png').split(',')[1], bounds: { n: v.lat + d, s: v.lat - d, e: v.lon + d / Math.cos(v.lat * Math.PI / 180), w: v.lon - d / Math.cos(v.lat * Math.PI / 180) }, fov: 60, specs: false, auto: true, name: 'nose, assumed' };
    }) };
    return camLast;
  }
  // ---- links
  var links = [{ id: 'L1', name: 'COM6 · 57600', kind: 'serial', active: true, vehicles: ['FW-1', 'QC-2'], lastRx: 0.2 },
    { id: 'L2', name: 'UDP :14551', kind: 'udp', active: false, vehicles: ['RV-3'], lastRx: 0.4 }];
  function demoLinks() { return links.map(function (l) { var c = {}; for (var k in l) c[k] = l[k]; if (!l.connecting && l.id === 'L2') c.lastRx = 0.2 + Math.random() * 0.5; return c; }); }
  var linkSeq = 3;
  function linkMsg(m) {
    if (m.type === 'linkAdd') {
      var name = m.kind === 'udp' ? 'UDP :' + m.port : m.kind === 'tcp' ? 'TCP ' + m.host + ':' + m.port : m.kind === 'udpclient' ? 'UDP → ' + m.host + ':' + m.port : m.port + ' · ' + m.baud;
      var pend = { id: 'P' + (linkSeq++), name: name, kind: m.kind, connecting: true, status: 'Waiting for heartbeat' };
      links.push(pend);
      setTimeout(function () {
        links.splice(links.indexOf(pend), 1);
        links.push({ id: 'L' + (linkSeq++), name: name, kind: m.kind, active: false, vehicles: [], lastRx: null });
        if (reply) reply({ type: 'linkResult', ok: true, text: 'Link ' + name + ' open' });
      }, 1500);
    } else if (m.type === 'linkClose' || m.type === 'linkCancel') {
      links = links.filter(function (l) { return l.id !== m.id; });
      if (reply) reply({ type: 'linkResult', ok: true, text: 'Link closed' });
    }
  }

  // ---- mission library
  var lib = [], libN = 1;
  function libList() { later(30, { type: 'missionList', root: 'C:\\Users\\you\\Documents\\Mission Planner\\OpsGCS\\missions', items: lib.slice().reverse() }); }
  function libMsg(m) {
    if (m.type === 'missionList') return libList();
    if (m.type === 'missionSave') {
      var e = m.replaceId && lib.filter(function (x) { return x.id === m.replaceId; })[0];
      if (!e) { e = { id: (m.source === 'saved' ? '' : m.source + ' ') + m.name + ' ' + (libN++) + '.waypoints' }; lib.push(e); }
      e.name = m.name; e.source = m.source; e.vehicle = m.vehicle; e.items = m.items; e.routeM = m.routeM; e.text = m.text; e.savedUtc = new Date().toISOString();
      if (m.source === 'saved') later(40, { type: 'missionResult', op: 'save', ok: true, id: e.id, text: 'Saved "' + m.name + '" to the mission library' });
      return libList();
    }
    if (m.type === 'missionLoad') { var x = lib.filter(function (y) { return y.id === m.id; })[0]; if (x) later(30, { type: 'missionData', id: x.id, name: x.name, source: x.source, text: x.text }); return; }
    if (m.type === 'missionRemove') { lib = lib.filter(function (y) { return y.id !== m.id; }); later(30, { type: 'missionResult', op: 'remove', ok: true, text: 'Removed from the library' }); return libList(); }
    later(30, { type: 'missionResult', op: m.type, ok: true, text: m.type + ' needs Mission Planner (native dialog)' });
  }

  // ---- PLAN replies (the host computes these from SRTM; the demo uses synthetic terrain)
  var reply = null;
  function terrain(la, lo) { return Math.max(0, 160 + 130 * Math.sin(la * 310) * Math.cos(lo * 260) + 70 * Math.sin(lo * 900)); }
  function dist(a, b, c, d) { var R = 6371000, r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return Math.sqrt(x * x + y * y) * R; }
  var NAVPOS = { 16: 1, 17: 1, 18: 1, 19: 1, 21: 1, 22: 1, 31: 1, 82: 1, 84: 1, 85: 1 };
  function planned(it, homeAmsl, g) { return it.frame === 0 ? it.alt : it.frame === 10 ? g + it.alt : homeAmsl + it.alt; }
  function profile(m) {
    var home = m.home, homeAmsl = home.alt != null ? home.alt : terrain(home.lat, home.lon);
    var nav = [{ seq: 0, cmd: 16, frame: 0, lat: home.lat, lon: home.lon, alt: homeAmsl }];
    (m.items || []).forEach(function (it, i) { if (NAVPOS[it.cmd] && (it.lat || it.lon)) nav.push({ seq: i + 1, cmd: it.cmd, frame: it.frame, lat: it.lat, lon: it.lon, alt: it.alt }); });
    var r = { type: 'planProfile', id: m.id, minClearance: 60, homeAmsl: homeAmsl, terrainMissing: 0, legs: [], profile: [], wpMarks: [], totalM: 0 };
    if (nav.length < 2) return r;
    for (var i = 1; i < nav.length; i++) r.legs.push({ to: nav[i].seq, len: dist(nav[i - 1].lat, nav[i - 1].lon, nav[i].lat, nav[i].lon), checked: nav[i - 1].seq !== 0 && nav[i].cmd !== 21 && nav[i].cmd !== 85, minClear: 1e9, minClearD: 0 });
    var total = r.legs.reduce(function (s, l) { return s + l.len; }, 0), step = Math.max(30, total / 400), d0 = 0;
    for (i = 0; i < nav.length; i++) {
      var a = nav[i], ga = terrain(a.lat, a.lon), aAlt = a.seq === 0 ? homeAmsl : planned(a, homeAmsl, ga);
      r.wpMarks.push({ seq: a.seq, d: d0, amsl: aAlt, terrain: ga, lat: a.lat, lon: a.lon });
      if (i === nav.length - 1) break;
      var b = nav[i + 1], leg = r.legs[i], gb = terrain(b.lat, b.lon), bAlt = planned(b, homeAmsl, gb);
      var follow = a.seq !== 0 && a.frame === 10 && b.frame === 10, n = Math.max(1, Math.ceil(leg.len / step));
      for (var k = 0; k <= n; k++) {
        var f = k / n, g = terrain(a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f);
        var amsl = follow ? g + a.alt + (b.alt - a.alt) * f : aAlt + (bAlt - aAlt) * f;
        if (k < n) r.profile.push({ d: d0 + leg.len * f, amsl: amsl, terrain: g, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
        if (amsl - g < leg.minClear) { leg.minClear = amsl - g; leg.minClearD = d0 + leg.len * f; }
      }
      d0 += leg.len;
    }
    var last = nav[nav.length - 1], gl = terrain(last.lat, last.lon);
    r.profile.push({ d: total, amsl: planned(last, homeAmsl, gl), terrain: gl, lat: last.lat, lon: last.lon });
    r.totalM = total;
    return r;
  }
  function demoLos(pr, m) {
    if (!m.los) return;
    var g = terrain(m.home.lat, m.home.lon) + (+m.los.mast || 0), R = 6371000 / 0.75, lam = m.los.mhz > 0 ? 299.79 / m.los.mhz : 0;
    pr.losAntenna = { lat: m.home.lat, lon: m.home.lon, amsl: g, mast: m.los.mast, mhz: m.los.mhz, fresnel: m.los.fresnel };
    pr.profile.forEach(function (p) {
      if (p.lat == null) return;
      var tot = dist(m.home.lat, m.home.lon, p.lat, p.lon), n = Math.max(2, Math.min(100, Math.ceil(tot / 60))), blocked = false, worst = 1e9, at = null;
      for (var k = 1; k < n; k++) {
        var f = k / n, la = m.home.lat + (p.lat - m.home.lat) * f, lo = m.home.lon + (p.lon - m.home.lon) * f;
        var d1 = tot * f, d2 = tot - d1, over = g + (p.amsl - g) * f - (terrain(la, lo) + d1 * d2 / (2 * R));
        if (over < 0) blocked = true;
        var mg = over - (m.los.fresnel && lam ? 0.6 * Math.sqrt(lam * d1 * d2 / tot) : 0);
        if (mg < worst) { worst = mg; at = [la, lo]; }
      }
      p.los = blocked ? 0 : worst < 0 ? 1 : 2;
      p.losM = Math.round(worst);
      if (p.los !== 2) p.losAt = at;
    });
  }
  function demoMission() {
    var items = [{ cmd: 22, frame: 3, lat: 0, lon: 0, alt: 80, p1: 15, p2: 0, p3: 0, p4: 0 }];
    route.slice(1).forEach(function (p) { items.push({ cmd: 16, frame: 3, lat: p[0], lon: p[1], alt: 300, p1: 0, p2: 0, p3: 0, p4: 0 }); });
    items.splice(3, 0, { cmd: 206, frame: 3, lat: 0, lon: 0, alt: 0, p1: 25, p2: 0, p3: 1, p4: 0 });
    items[5].alt = 180;
    items.push({ cmd: 20, frame: 3, lat: 0, lon: 0, alt: 0, p1: 0, p2: 0, p3: 0, p4: 0 });
    return items;
  }
  function later(ms, msg) { setTimeout(function () { if (reply) reply(msg); }, ms); }
  // ---- zones: the host keeps them in zones.json and computes reach from SRTM; the demo uses synthetic terrain
  var dzones = [
    { id: 'dz1', kind: 'nfz', shape: 'circle', name: 'Airfield CTR', lat: route[2][0] + 0.02, lon: route[2][1] - 0.03, radius: 2500, enforce: false },
    { id: 'dz2', kind: 'threat', shape: 'circle', name: 'MANPADS 1', preset: 'manpads', lat: route[3][0] - 0.03, lon: route[3][1] + 0.01, radius: 5000, siteH: 250, effCeil: 3500, effFloor: 0, los: true },
    { id: 'dz3', kind: 'unit', shape: 'circle', name: 'Infantry 1', utype: 'inf', ech: '15', ident: 'hostile', hq: false, lat: route[1][0] + 0.03, lon: route[1][1] + 0.015,
      radius: 2000, airR: 1000, effCeil: 700, effFloor: 0, siteH: 2, los: true },
    { id: 'dz4', kind: 'unit', shape: 'circle', name: 'Armour 1', utype: 'armour', ech: '14', ident: 'friend', hq: false, lat: route[0][0] + 0.01, lon: route[0][1] + 0.04,
      radius: 3000, airR: 1500, effCeil: 1000, effFloor: 0, siteH: 2, los: true },
    { id: 'dz5', kind: 'unit', shape: 'circle', name: 'Field artillery 1', utype: 'arty', ech: '16', ident: 'hostile', hq: true, lat: route[4][0] - 0.06, lon: route[4][1] - 0.02,
      radius: 24000, airR: 600, effCeil: 500, effFloor: 0, siteH: 2, los: true }
  ];
  function dest(lat, lon, az, d) { var r = Math.PI / 180, dr = d / 6371000; return [lat + dr * Math.cos(az * r) / r, lon + dr * Math.sin(az * r) / r / Math.cos(lat * r)]; }
  function seen(z, g0, la, lo, amsl) {
    var tot = dist(z.lat, z.lon, la, lo); if (tot > z.radius) return false;
    var h = amsl - g0; if (h < (z.effFloor || 0) || (z.effCeil > 0 && h > z.effCeil)) return false;
    if (z.los === false) return true;
    var z0 = g0 + (+z.siteH || 0), n = Math.max(2, Math.min(80, Math.ceil(tot / 80)));
    for (var k = 1; k < n; k++) { var f = k / n; if (terrain(z.lat + (la - z.lat) * f, z.lon + (lo - z.lon) * f) > z0 + (amsl - z0) * f) return false; }
    return true;
  }
  // KML import: the host reads KML and KMZ; the demo reads plain KML only, with a sample for the Import button
  function demoKml() {
    var c = route[2], ring = function (la, lo, dl, dn) { return [[lo, la], [lo + dn, la], [lo + dn, la + dl], [lo, la + dl], [lo, la]].map(function (p) { return p[0] + ',' + p[1] + ',0'; }).join(' '); };
    var circ = []; for (var a = 0; a <= 360; a += 10) { var q = dest(c[0] - 0.05, c[1] + 0.05, a, 1200); circ.push(q[1] + ',' + q[0] + ',0'); }
    return '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Sample airspace</name><Folder><name>Restricted</name>' +
      '<Placemark><name>Range R-12</name><ExtendedData><Data name="lower"><value>SFC</value></Data><Data name="upper"><value>FL95</value></Data></ExtendedData>' +
      '<Polygon><outerBoundaryIs><LinearRing><coordinates>' + ring(c[0] + 0.03, c[1] + 0.02, 0.025, 0.04) + '</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>' +
      '<Placemark><name>Prison</name><Polygon><outerBoundaryIs><LinearRing><coordinates>' + circ.join(' ') + '</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Folder>' +
      '<Folder><name>Ops box</name><Placemark><name>Ops area</name><Polygon><outerBoundaryIs><LinearRing><coordinates>' + ring(c[0] - 0.12, c[1] - 0.12, 0.24, 0.26) +
      '</coordinates></LinearRing></outerBoundaryIs><innerBoundaryIs><LinearRing><coordinates>' + ring(c[0] - 0.01, c[1] - 0.09, 0.02, 0.03) + '</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark>' +
      '<Placemark><name>Reported SAM</name><Point><coordinates>' + (c[1] - 0.06) + ',' + (c[0] + 0.07) + ',0</coordinates></Point></Placemark>' +
      '<Placemark><name>Route in</name><LineString><coordinates>' + c[1] + ',' + c[0] + ' ' + (c[1] + 0.1) + ',' + (c[0] + 0.1) + '</coordinates></LineString></Placemark></Folder></Document></kml>';
  }
  function parseKml(text, file) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length || doc.documentElement.localName !== 'kml') return { type: 'zonesImportResult', ok: false, file: file, text: 'Could not import ' + file + ': not a KML document' };
    var kids = function (e, n) { return Array.prototype.filter.call(e.children, function (x) { return x.localName === n; }); };
    var val = function (e, n) { var k = kids(e, n)[0]; return k ? k.textContent.trim() : null; };
    var coords = function (t) { return (t || '').trim().split(/\s+/).map(function (x) { var p = x.split(','); return [+p[1], +p[0]]; }).filter(function (p) { return isFinite(p[0]) && isFinite(p[1]); }); };
    var clean = function (r) { if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop(); return r; };
    var lim = function (v) { if (!v) return null; v = v.toUpperCase(); if (v === 'SFC' || v === 'GND' || v === 'UNL') return null; var fl = /^FL(\d+)$/.exec(v); return fl ? +fl[1] * 30.48 : parseFloat(v); };
    var items = [], skipped = {};
    Array.prototype.forEach.call(doc.getElementsByTagNameNS('*', 'Placemark'), function (pm) {
      var name = val(pm, 'name') || 'Placemark', fe = pm.parentElement && pm.parentElement.localName === 'Folder' ? val(pm.parentElement, 'name') : null;
      var ext = {}; Array.prototype.forEach.call(pm.getElementsByTagNameNS('*', 'Data'), function (d) { ext[d.getAttribute('name').toLowerCase()] = val(d, 'value'); });
      var it = { name: name, folder: fe || undefined };
      var poly = pm.getElementsByTagNameNS('*', 'Polygon')[0], pt = pm.getElementsByTagNameNS('*', 'Point')[0];
      if (poly) {
        var ob = poly.getElementsByTagNameNS('*', 'outerBoundaryIs')[0];
        it.shape = 'polygon'; it.points = clean(coords(ob.getElementsByTagNameNS('*', 'coordinates')[0].textContent));
        var holes = Array.prototype.map.call(poly.getElementsByTagNameNS('*', 'innerBoundaryIs'), function (ib) { return clean(coords(ib.getElementsByTagNameNS('*', 'coordinates')[0].textContent)); });
        if (holes.length) it.holes = holes;
        if (it.points.length >= 12 && !holes.length) { // circle detection, as the host does
          var la = 0, lo = 0; it.points.forEach(function (p) { la += p[0]; lo += p[1]; }); la /= it.points.length; lo /= it.points.length;
          var rs = it.points.map(function (p) { return dist(la, lo, p[0], p[1]); }), mr = rs.reduce(function (a, b) { return a + b; }, 0) / rs.length;
          if (rs.every(function (r) { return Math.abs(r - mr) / mr < 0.02; })) { it = { name: name, folder: it.folder, shape: 'circle', lat: la, lon: lo, radius: Math.round(mr), notes: ['read as a circle (' + it.points.length + ' corners in the file)'] }; }
        }
        var f = lim(ext.lower || ext.floor), cc = lim(ext.upper || ext.ceiling);
        if (f != null) it.floor = Math.round(f); if (cc != null) it.ceiling = Math.round(cc);
        if (/^FL/i.test(ext.upper || '')) it.notes = (it.notes || []).concat(['ceiling "' + ext.upper + '": flight level read as pressure altitude']);
      } else if (pt) { var q = coords(val(pt, 'coordinates'))[0]; it.shape = 'point'; it.lat = q[0]; it.lon = q[1]; }
      else { var k = pm.getElementsByTagNameNS('*', 'LineString').length ? 'open line (path)' : 'placemark without a shape'; skipped[k] = (skipped[k] || 0) + 1; return; }
      items.push(it);
    });
    return { type: 'zonesImportResult', ok: true, file: file, title: val(doc.documentElement.children[0], 'name'), items: items,
      skipped: Object.keys(skipped).map(function (k) { return skipped[k] + ' ' + k; }), warnings: [] };
  }
  var dparams = null, pinFor = null;
  function paramsMsg(m) {
    if (!dparams) {
      dparams = [
        ['ARMING_CHECK', 1, 'Arming and failsafe', 'Arm Checks to Perform (bitmask)', 'Checks prior to arming motor.', '', '', '', 1],
        ['BATT_CAPACITY', 22000, 'Battery and power', 'Battery capacity', 'Capacity of the battery in mAh when full', 'mAh', '', '', 3300],
        ['FS_LONG_TIMEOUT', 5, 'Arming and failsafe', 'Long failsafe timeout', 'The time in seconds that a failsafe condition has to persist before a long failsafe event will occur.', 's', '1 300', '', 5],
        ['FS_LONG_ACTN', 1, 'Arming and failsafe', 'Long failsafe action', 'The action to take on a long (FS_LONG_TIMEOUT seconds) failsafe event.', '', '', '0:Continue,1:ReturnToLaunch,2:Glide,3:Deploy Parachute', 0],
        ['RTL_ALTITUDE', 100, 'Navigation and mission', 'RTL altitude', 'Target altitude above home for RTL mode.', 'm', '-1 1000', '', 100],
        ['AIRSPEED_CRUISE', 22, 'Fixed-wing control', 'Target cruise airspeed', 'Target cruise airspeed in m/s in automatic throttle modes.', 'm/s', '5 100', '', 15],
        ['Q_ENABLE', 1, 'VTOL (QuadPlane)', 'Enable QuadPlane', 'This enables QuadPlane functionality, assuming multicopter motors start on output 5.', '', '', '0:Disable,1:Enable,2:Enable VTOL AUTO', 0, 1],
        ['SYSID_THISMAV', 1, 'Serial ports and telemetry', 'MAVLink system ID of this vehicle', 'Allows setting an individual MAVLink system id for this vehicle.', '', '1 255', '', 1],
        ['SERIAL1_BAUD', 57, 'Serial ports and telemetry', 'Telem1 Baud Rate', 'The baud rate used on the Telem1 port.', '', '', '1:1200,2:2400,4:4800,9:9600,19:19200,38:38400,57:57600,111:111100,115:115200', 57],
        ['LOG_BITMASK', 65535, 'Logging', 'Log bitmask', 'Bitmap of what log types to enable in on-board logging.', '', '', '', 65535]
      ].map(function (r) { return { n: r[0], v: r[1], g: r[2], dn: r[3], d: r[4], u: r[5] || undefined, r: r[6] || undefined, o: r[7] || undefined, def: r[8], rb: r[9] ? true : undefined }; });
    }
    if (m.type === 'paramsGet' || m.type === 'paramsRefresh') {
      if (m.type === 'paramsRefresh') later(20, { type: 'paramsProgress', text: 'Reading parameters (demo)…' });
      return later(m.type === 'paramsRefresh' ? 600 : 60, { type: 'paramsData', key: active, name: 'FW-1', fw: 'ArduPlane', count: dparams.length, total: dparams.length, engineer: role === 'ENGINEER', params: JSON.parse(JSON.stringify(dparams)) });
    }
    if (m.type === 'paramSet') {
      if (role !== 'ENGINEER') return later(30, { type: 'paramResult', name: m.name, ok: false, text: 'Not written: engineer only (unlock with the engineer PIN)' });
      var p = dparams.filter(function (x) { return x.n === m.name; })[0];
      if (p && p.r) { var lh = p.r.split(' '); if (m.value < +lh[0] || m.value > +lh[1]) return later(30, { type: 'paramResult', name: m.name, ok: false, text: 'Not written: ' + m.name + ' ' + m.value + ' is outside the documented range ' + lh[0] + ' to ' + lh[1], value: p.v }); }
      if (p) p.v = m.value;
      (demoPar[m.key] = demoPar[m.key] || {})[m.name] = m.value;
      if (m.name === 'TERRAIN_FOLLOW') (ovr[m.key] = ovr[m.key] || {}).tf = m.value;
      return later(120, { type: 'paramResult', key: m.key, name: m.name, ok: true, text: 'FW-1: ' + m.name + ' = ' + m.value + (p && p.rb ? ' · takes effect after a reboot' : ''), value: m.value, reboot: !!(p && p.rb) });
    }
  }
  // ---- PAUSE / GO TO terrain mask (demo)
  var paused = {};
  var demoCmd = {};
  function holdMsg(m) {
    if (m.type === 'pause' || m.type === 'resume') demoCmd[m.key] = { label: m.type.toUpperCase(), t: Date.now() };
    if (m.type === 'pause') { paused[m.key] = Date.now(); later(200, { type: 'actionResult', key: m.key, act: 'pause', ok: true }); }
    if (m.type === 'resume') { delete paused[m.key]; later(200, { type: 'actionResult', key: m.key, act: 'resume', ok: true }); }
    if (m.type === 'gotoMask') {
      // demo terrain: a ridge running north-south 40 % across the view, higher than the vehicle
      var g = '';
      for (var r = 0; r < m.ny; r++) for (var c = 0; c < m.nx; c++) {
        var x = c / m.nx, ridge = x > 0.62 && x < 0.70 && r > m.ny * 0.15;
        g += ridge ? '2' : (x >= 0.70 && r > m.ny * 0.3 && r < m.ny * 0.85 ? '1' : '0');
      }
      later(150, { type: 'gotoMask', key: m.key, seq: m.seq, s: m.s, w: m.w, n: m.n, e: m.e, nx: m.nx, ny: m.ny, grid: g, alt: 420, clr: 30 });
    }
  }

  // ---- FLEET (demo: roles kept in memory)
  var fleet = { roles: [
    { id: 'isr-fw', name: 'ISR fixed wing', role: 'ISR', class: 'FW', callsign: 'HAWK', istar: ['EO day imagery', 'IR night imagery', 'Target location', 'Wide-area search'], sensors: [{ type: 'EO/IR gimbal', hfovDeg: 60, zoom: '30x' }], payloads: ['EO/IR gimbal'], cargo: { kg: 0 }, cruiseMs: 22, enduranceMin: 120, linkRangeKm: 30, ceilingM: 3000, notes: 'notional' },
    { id: 'relay-vtol', name: 'Relay VTOL', role: 'RELAY', class: 'VTOL', callsign: 'ECHO', istar: ['Communications relay', 'EO overwatch'], sensors: [{ type: 'EO', hfovDeg: 70 }], payloads: ['Mesh radio relay', 'EO camera'], cargo: { kg: 0 }, cruiseMs: 20, enduranceMin: 90, linkRangeKm: 25, ceilingM: 2500, notes: 'notional' },
    { id: 'close-mr', name: 'Close-look multirotor', role: 'RECCE', class: 'MR', callsign: 'WASP', istar: ['EO zoom', 'Close inspection', 'Battle damage assessment'], sensors: [{ type: 'EO zoom', hfovDeg: 55, zoom: '10x' }], payloads: ['EO zoom camera'], cargo: { kg: 0 }, cruiseMs: 12, enduranceMin: 35, linkRangeKm: 8, ceilingM: 1500, notes: 'notional' },
    { id: 'cargo-mr', name: 'Cargo multirotor', role: 'LOGISTICS', class: 'MR', callsign: 'MULE', istar: [], sensors: [{ type: 'FPV', hfovDeg: 90 }], payloads: ['Cargo hook', 'Winch'], cargo: { kg: 5, volumeL: 20, release: 'winch / drop' }, cruiseMs: 10, enduranceMin: 25, linkRangeKm: 8, ceilingM: 1000, notes: 'notional' },
    { id: 'recce-ugv', name: 'Recce UGV', role: 'RECCE', class: 'ROVER', callsign: 'BADGER', istar: ['EO day imagery', 'CBRN sensing'], sensors: [{ type: 'EO pan-tilt', hfovDeg: 65 }], payloads: ['Pan-tilt camera', 'CBRN detector'], cargo: { kg: 30 }, cruiseMs: 3, enduranceMin: 240, linkRangeKm: 3, notes: 'notional' }
  ], bindings: [] };
  function fleetName(b) {
    if (b.callsign) return b.callsign;
    var r = fleet.roles.filter(function (x) { return x.id === b.role; })[0];
    var same = fleet.bindings.filter(function (x) { return x.role === b.role; }).sort(function (a, c) { return a.sysid - c.sysid; });
    return r.callsign + '-' + (same.indexOf(b) + 1);
  }
  function fleetMsg(m) {
    var done = null;
    if (m.type === 'fleetCamera') { fleet.bindings.forEach(function (x) { if (x.sysid === m.sysid) x.camera = m.camera || undefined; }); return; }
    if (m.type === 'fleetBind') {
      fleet.bindings = fleet.bindings.filter(function (x) { return x.sysid !== m.sysid; });
      var b = { sysid: m.sysid, role: m.role, callsign: m.callsign || '' };
      fleet.bindings.push(b);
      done = 'Vehicle ' + m.sysid + ' → ' + fleet.roles.filter(function (x) { return x.id === m.role; })[0].name + ' as ' + fleetName(b);
    }
    if (m.type === 'fleetUnbind') { fleet.bindings = fleet.bindings.filter(function (x) { return x.sysid !== m.sysid; }); done = 'Vehicle ' + m.sysid + ' released from its role'; }
    if (m.type === 'fleetReload') done = 'Reloaded fleet.json';
    if (m.type === 'fleetOpen') done = 'Demo: would open fleet.json';
    var vs = state().vehicles.map(function (v) {
      var b = fleet.bindings.filter(function (x) { return x.sysid === v.sysid; })[0];
      return { key: v.key, sysid: v.sysid, name: v.name, type: ({ Plane: 'FW', Copter: 'MR', Rover: 'UGV' })[v.vclass] || '?', firmware: v.firmware, link: v.link, connected: true, role: b ? b.role : null, callsign: b ? b.callsign : '' };
    });
    later(40, { type: 'fleetData', path: 'C:\\Users\\demo\\Documents\\Mission Planner\\OpsGCS\\fleet.json', error: null, roles: fleet.roles,
      bindings: fleet.bindings.map(function (b) { return { sysid: b.sysid, role: b.role, callsign: b.callsign, name: fleetName(b) }; }), vehicles: vs, done: done });
  }
  function prefs(m) {
    if (m.type === 'prefsGet' || m.type === 'prefsSet') {
      var dp = window.__demoPrefs = window.__demoPrefs || { camera: { fov: 60, specs: false, maxRange: 15000 }, terrain: { enabled: true, lookahead: 30, warn: 15, clearance: 30, escape: '1', escapeSec: 5 },
        link: { gcsId: 255, rates: { attitude: 4, position: 2, status: 2, rc: 2, sensors: 2 } }, map: { mode: 'ServerAndCache', modes: ['ServerOnly', 'ServerAndCache', 'CacheOnly'] },
        traffic: { enabled: false, server: '192.168.1.20', port: '30003' }, connect: { loadWps: true, paramsBg: true, resetOnConnect: false, slow: false } };
      var res = null;
      if (m.type === 'prefsSet') {
        if (m.section === 'openLogs') res = { type: 'prefsResult', section: m.section, ok: true, text: 'Opened the log folder (demo)' };
        else if (m.section !== 'map' && m.section !== 'traffic' && role !== 'ENGINEER') res = { type: 'prefsResult', section: m.section, ok: false, text: 'Not saved: engineer only: unlock with the engineer PIN first' };
        else {
          if (m.section === 'map') dp.map.mode = m.values.mode;
          else if (m.section === 'link') { dp.link.gcsId = m.values.gcsId; Object.keys(m.values.rates).forEach(function (k) { if (m.values.rates[k] != null) dp.link.rates[k] = m.values.rates[k]; }); }
          else Object.keys(m.values).forEach(function (k) { if (m.values[k] != null) dp[m.section][k] = m.values[k]; });
          res = { type: 'prefsResult', section: m.section, ok: true, text: 'Saved (demo)' };
        }
      }
      if (res) later(30, res);
      return later(40, Object.assign({ type: 'prefsData', engineer: role === 'ENGINEER', files: { prefs: 'Documents\\Mission Planner\\opsgcs-prefs.json', logs: 'Documents\\Mission Planner\\logs' } }, JSON.parse(JSON.stringify(dp))));
    }
    if (m.type === 'engScreen' && role !== 'ENGINEER') { pinFor = m.screen; return later(30, { type: 'pinAsk', mode: 'enter', for: m.screen, lockSec: 0 }); }
    if (m.type === 'engScreen' && m.screen === 'SIM') return later(30, { type: 'engOpen', screen: 'SIM' });
  }
  function zones(m) {
    if (m.type === 'zonesImport') return later(150, parseKml(demoKml(), 'sample-airspace.kml'));
    if (m.type === 'zonesImportData') {
      if (/\.kmz$/i.test(m.name)) return later(60, { type: 'zonesImportResult', ok: false, file: m.name, text: 'Could not import ' + m.name + ': KMZ needs the host (demo reads KML only)' });
      var txt; try { txt = decodeURIComponent(escape(atob(m.b64))); } catch (e) { txt = ''; }
      return later(60, parseKml(txt, m.name));
    }
    if (m.type === 'zonesPrevious') { dzones = [{ id: 'prev1', kind: 'nfz', shape: 'circle', name: 'Airfield (last session)', lat: 38.03, lon: 23.72, radius: 1500 }]; later(60, { type: 'zonesResult', ok: true, text: '1 zone of the last session brought back' }); return later(40, { type: 'zonesData', zones: dzones, rev: 3, previous: 1, file: 'zones.json' }); }
    if (m.type === 'zonesGet') return later(40, { type: 'zonesData', zones: window.__demoNewStart ? (dzones = []) : dzones, previous: window.__demoNewStart ? 1 : 0, rev: 1, file: 'Documents\\Mission Planner\\OpsGCS\\zones.json' });
    if (m.type === 'zonesSave') { dzones = JSON.parse(JSON.stringify(m.zones)); return later(40, { type: 'zonesData', zones: dzones, rev: 2, file: 'zones.json' }); }
    if (m.type === 'zoneCoverage') {
      var z = m.zone, g0 = terrain(z.lat, z.lon), rays = [], n = 120, step = Math.max(60, z.radius / 120), hit = 0, tot = 0;
      for (var a = 0; a < n; a++) {
        var az = a * 360 / n, segs = [], s0 = -1, s1 = -1;
        for (var d = step; d <= z.radius; d += step) {
          var p = dest(z.lat, z.lon, az, d), vis = seen(z, g0, p[0], p[1], terrain(p[0], p[1]) + m.against);
          tot += d; if (vis) hit += d;
          if (vis) { if (s0 < 0) s0 = d - step / 2; s1 = Math.min(z.radius, d + step / 2); } else if (s0 >= 0) { segs.push([s0, s1]); s0 = -1; }
        }
        if (s0 >= 0) segs.push([s0, s1]);
        rays.push([az, segs]);
      }
      return later(300, { type: 'zoneCoverage', req: m.req, id: z.id, against: m.against, siteGround: g0, covered: hit / tot, terrainMissing: false, rays: rays });
    }
  }
  // ---- SURVEY (the host runs Mission Planner's grid; the demo lays plain lanes, rings or offsets, enough to review the panel)
  var surveyCams = [['Canon S110-S120', 5.2, 4000, 3000, 7.44, 5.58], ['Nex5 16mm', 16, 4592, 3056, 23.4, 15.6], ['Nex7 16mm', 16, 6000, 4000, 23.5, 15.6]].map(function (c) { return { name: c[0], flen: c[1], imgw: c[2], imgh: c[3], senw: c[4], senh: c[5], user: false }; });
  function survey(m) {
    if (m.type === 'planSurveyCamSave') {
      surveyCams = surveyCams.filter(function (c) { return c.name !== m.camera.name; });
      surveyCams.unshift(Object.assign({}, m.camera, { user: true }));
    }
    if (m.type === 'planSurveyCams' || m.type === 'planSurveyCamSave') return later(60, { type: 'planSurveyCams', cameras: surveyCams, saved: m.camera ? m.camera.name : null });
    later(60, surveyCalc(m));
  }
  // a fleet survey in the demo: strips in proportion to lane gap × speed × endurance; the host also solves for endurance and separation
  function fleetSurvey(m) {
    var o = m.options, use = m.vehicles.filter(function (v) { return v.airframe !== 'rover' && v.camera && v.enduranceMin > 0; }), P0 = m.area;
    var whyNot = function (v) { return v.airframe === 'rover' ? 'not an aircraft' : !v.camera ? 'no survey camera chosen' : 'no endurance figure in its FLEET role'; };
    if (!use.length) return later(80, { type: 'planFleetSurvey', id: m.id, ok: false, why: 'No vehicle can fly this survey: ' + m.vehicles.map(function (v) { return v.name + ', ' + whyNot(v); }).join('; ') });
    var opt = function (v, more) { return Object.assign({ pattern: 'grid', split: 1, part: 1, laps: 0, clockwiseLaps: 0, minLaneSep: v.airframe === 'copter' ? 0 : 1 }, o, { camera: v.camera, alt: Math.round(m.gsdCm / 100 * v.camera.imgh * v.camera.flen / v.camera.senh * (v.camera.gimbal ? Math.sin(v.camera.tilt * Math.PI / 180) : 1) * 10) / 10 }, more); };
    var whole = surveyCalc({ id: 0, area: P0, home: use[0].home, options: opt(use[0]) }), ang = whole.ok ? whole.stats.angle : 0;
    var s = Math.sin(ang * Math.PI / 180), k = Math.cos(ang * Math.PI / 180), my = 110990, mx = 111320 * Math.cos(P0[0][0] * Math.PI / 180);
    var across = function (p) { return (p[1] - P0[0][1]) * mx * k - (p[0] - P0[0][0]) * my * s; };
    var clip = function (pts, at, side) { var r = []; pts.forEach(function (p, i) { var q = pts[(i + 1) % pts.length], a = (across(p) - at) * side, b = (across(q) - at) * side; if (a >= 0) r.push(p); if ((a >= 0) !== (b >= 0)) { var f = a / (a - b); r.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]); } }); return r; };
    var us = P0.map(across), lo = Math.min.apply(null, us), hi = Math.max.apply(null, us);
    var rate = use.map(function (v) { var a = opt(v).alt, c = v.camera; return (o.camForward ? c.senw : c.senh) * a / c.flen * v.cruise * v.enduranceMin * (100 - v.reservePct); }), sum = rate.reduce(function (x, y) { return x + y; }, 0), at = lo, end = 0, arr = [], out = {};
    use.forEach(function (v, i) {
      var b = i === use.length - 1 ? hi : at + (hi - lo) * rate[i] / sum, strip = clip(clip(P0, at, 1), b, -1), r = surveyCalc({ id: 0, area: strip, home: v.home, options: opt(v, { angle: ang }) });
      at = b;
      if (!r.ok) { out[v.key] = { key: v.key, used: false, why: r.why }; return; }
      var T = r.track, h = v.home, way = dist(h.lat, h.lon, T[0][0], T[0][1]) + dist(h.lat, h.lon, T[T.length - 1][0], T[T.length - 1][1]), dur = 12 + way / v.cruise + r.stats.lengthM / v.cruise / .8, tr = opt(v).alt + 40 * (i + 1);
      var nav = function (c, la, lon, alt, f, p1) { return { cmd: c, frame: f, lat: la, lon: lon, alt: alt, p1: p1 || 0, p2: 0, p3: 0, p4: 0 }; }, q = function (p, f) { return [h.lat + (p[0] - h.lat) * f, h.lon + (p[1] - h.lon) * f]; };
      var items = [nav(v.airframe === 'quad' ? 84 : 22, 0, 0, 30, 3, v.airframe === 'fw' ? 15 : 0), nav(16, q(T[0], .3)[0], q(T[0], .3)[1], tr, o.frame), nav(16, q(T[0], .8)[0], q(T[0], .8)[1], tr, o.frame)]
        .concat(r.items.map(function (x) { return Object.assign({ sv: true }, x); }), [nav(16, q(T[T.length - 1], .7)[0], q(T[T.length - 1], .7)[1], tr, o.frame)]);
      if (v.airframe === 'fw') items.push(nav(189, h.lat + .0135, h.lon, 0, 3), nav(16, h.lat + .0135, h.lon, 130, 3), nav(16, h.lat + .00675, h.lon, 65, 3), nav(21, h.lat, h.lon, 0, 3));
      else items.push(nav(16, h.lat, h.lon, tr, o.frame), v.airframe === 'quad' ? nav(85, h.lat, h.lon, 0, 3) : nav(20, 0, 0, 0, 3));
      arr.push({ key: v.key, start: i * m.gapSec, t: Math.round(i * m.gapSec + dur) });
      end = Math.max(end, i * m.gapSec + dur);
      out[v.key] = { key: v.key, used: true, items: items, strip: strip, track: T.map(function (p) { return [p[0], p[1]]; }), home: { lat: h.lat, lon: h.lon, alt: h.alt != null ? h.alt : terrain(h.lat, h.lon) }, slot: i, altM: opt(v).alt, transitM: tr,
        laneM: r.stats.laneM, shotM: r.stats.shotM, lanes: r.stats.lanes, shots: r.stats.shots, skip: opt(v).minLaneSep, areaM2: r.stats.areaM2, lengthM: r.stats.lengthM, durSec: Math.round(dur), usableSec: v.enduranceMin * 60 * (1 - v.reservePct / 100), farKm: 8, sidelapMin: o.sidelap, aglMin: 60 };
    });
    var reply = { type: 'planFleetSurvey', id: m.id, ok: true, angle: ang, areaM2: whole.stats.areaM2, leftM2: 0, left: [], endSec: Math.round(end), conflicts: [], arrivals: arr,
      vehicles: m.vehicles.map(function (v) { return out[v.key] || { key: v.key, used: false, why: whyNot(v) }; }) };
    if (m.patrol) demoPatrol(m, reply, use);
    later(150, reply);
  }
  // fleet patrol (18 Dec): the demo reuses the strips, makes each lane set a loop and adds Core/FleetPatrol's figures
  function demoPatrol(m, reply, use) {
    var P = m.patrol, N50 = { Detection: 1, Orientation: 1.4, Recognition: 4, Identification: 6.4 };
    var fac = function (p) { var lo = .05, hi = 6; for (var i = 0; i < 50; i++) { var x = (lo + hi) / 2, e = Math.pow(x, 2.7 + .7 * x); if (e / (1 + e) < p) lo = x; else hi = x; } return (lo + hi) / 2; };
    var px = P.levels.map(function (l) { return 2 * N50[l.task] * fac(l.prob); }), lc = Math.sqrt(P.targetL * P.targetW);
    var cells = [], spare = m.vehicles.filter(function (v) { return !reply.vehicles.some(function (x) { return x.key === v.key && x.used; }); });
    reply.vehicles.forEach(function (x, i) {
      if (!x.used) return;
      var v = use.filter(function (u) { return u.key === x.key; })[0], loop = Math.round(x.lengthM / (v.cruise * .85) * 1.15);
      var first = -1, last = -1;
      x.items.forEach(function (it, k) { if (it.sv && it.cmd === 16) { if (first < 0) first = k; last = k; } });
      if (first >= 0) x.items.splice(last + 1, 0, { cmd: 177, frame: 3, lat: 0, lon: 0, alt: 0, p1: first + 1, p2: -1, p3: 0, p4: 0 }, { cmd: 189, frame: 3, lat: 0, lon: 0, alt: 0, p1: 0, p2: 0, p3: 0, p4: 0 });
      var on = Math.round(v.enduranceMin * 60 * (1 - v.reservePct / 100) - 600), air = Math.ceil((on + 600 + P.swapMin * 60) / Math.max(60, on));
      var rel = spare.splice(0, Math.max(0, air - 1)).map(function (s) { return { key: s.key, name: s.name, onStationSec: on }; });
      cells.push({ key: x.key, level: i === 0 && (m.priority || []).length ? 1 : 3, levels: i === 0 && (m.priority || []).length ? [1, 3] : [3], loopSec: loop, onStationSec: on, airframes: air, gsdM: 0, altM: x.altM, reliefs: rel });
      rel.forEach(function (r) { reply.vehicles.forEach(function (y) { if (y.key === r.key) { y.used = false; y.why = 'relief for ' + v.name; } }); });
    });
    var need = cells.reduce(function (a, c) { return a + c.airframes; }, 0), worst = function (lv) { var h = cells.filter(function (c) { return c.levels.indexOf(lv) >= 0; }); return h.length ? Math.max.apply(null, h.map(function (c) { return c.loopSec; })) : null; };
    reply.patrol = { revisitSec: [worst(1), worst(2), worst(3)], targetSec: P.levels.map(function (l) { return l.revisitMin * 60; }), gsdM: px.map(function (n) { return Math.round(lc / n * 1000) / 1000; }), px: px.map(function (n) { return Math.round(n * 10) / 10; }),
      airframes: need, fleet: m.vehicles.length, shortfall: need > m.vehicles.length, cells: cells,
      notes: (need > m.vehicles.length ? ['The fleet cannot keep every cell covered through battery swaps: ' + need + ' aircraft needed, ' + m.vehicles.length + ' able'] : []).concat(['Every square is seen once per loop; a loop that visits P1 squares more often than the rest is the next step.']) };
  }
  function surveyCalc(m) {
    if (m.homeAmsl == null && m.home) m.homeAmsl = terrain(m.home.lat, m.home.lon);
    var o = m.options, A = m.area, my = 110990, mx = 111320 * Math.cos(A[0][0] * Math.PI / 180), fail = function (w) { return { type: 'planSurvey', id: m.id, ok: false, why: w }; };
    var gs = A.map(function (p) { return terrain(p[0], p[1]); }), mean = gs.reduce(function (s, g) { return s + g; }, 0) / gs.length, H = o.frame === 0 ? o.alt - mean : o.alt, c = o.camera;
    var fw = c ? c.senw * H / c.flen : 0, fh = c ? c.senh * H / c.flen : 0, sinT = c && c.gimbal ? Math.sin(c.tilt * Math.PI / 180) : 1;
    if (sinT < .9999) { var tl = c.tilt * Math.PI / 180, hf = Math.atan(c.senh / 2 / c.flen); fw = c.senw / c.flen * H / Math.sin(tl + hf) * Math.cos(hf); fh = H / Math.tan(Math.max(.0873, tl - hf)) - H / Math.tan(tl + hf); }   // as SurveyGrid.Footprint
    var lane = o.laneM, shot = o.shotM;
    if (H < 1) return fail('The survey altitude is at or below the ground of the area');
    if (c && !o.manual) { shot = (1 - o.overlap / 100) * (o.camForward ? fh : fw); lane = (1 - o.sidelap / 100) * (o.camForward ? fw : fh); }
    lane = Math.max(1, lane);
    var P = A.map(function (p) { return [(p[1] - A[0][1]) * mx, (p[0] - A[0][0]) * my]; }), n = P.length, best = -1, ang = o.angle, areaM = 0, i;
    for (i = 0; i < n; i++) {
      var q = P[(i + 1) % n], len = Math.hypot(q[0] - P[i][0], q[1] - P[i][1]);
      areaM += P[i][0] * q[1] - q[0] * P[i][1];
      if (len > best) { best = len; if (o.angle == null) ang = (Math.atan2(q[0] - P[i][0], q[1] - P[i][1]) * 180 / Math.PI + 360) % 180; }
    }
    areaM = Math.abs(areaM / 2);
    if (areaM / lane / Math.max(1, shot) > 20000) return fail('Too many lanes or photos for this area: fly higher, lower the overlap or draw a smaller area');
    var blocks = [];
    var lanes = function (deg) {
      var s = Math.sin(deg * Math.PI / 180), k = Math.cos(deg * Math.PI / 180), Q = P.map(function (p) { return [p[0] * k - p[1] * s, p[0] * s + p[1] * k]; });   // x across, y along
      var xs = Q.map(function (p) { return p[0]; }), lo = Math.min.apply(null, xs), hi = Math.max.apply(null, xs), list = [];
      for (var x = lo + ((hi - lo) % lane) / 2 || lo + lane / 2; x <= hi; x += lane) {
        var ys = [];
        for (var j = 0; j < n; j++) { var a = Q[j], b = Q[(j + 1) % n]; if ((a[0] > x) !== (b[0] > x)) ys.push(a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])); }
        if (ys.length > 1) list.push([x, Math.min.apply(null, ys), Math.max.apply(null, ys)]);
      }
      var skip = (o.minLaneSep || 0) + 1, order = [];
      for (var g = 0; g < skip; g++) for (var z = g; z < list.length; z += skip) order.push(list[z]);
      order.forEach(function (l, i) {
        var up = i % 2 === 0, d = up ? 1 : -1, y0 = up ? l[1] : l[2], y1 = up ? l[2] : l[1], at = function (y, t) { return [l[0] * k + y * s, -l[0] * s + y * k, t, (deg + (up ? 0 : 180)) % 360]; };
        var b = [at(y0 - d * (up ? o.leadIn1 : o.leadIn2), 'S'), at(y0, 'SM')];
        if (shot > 0) for (var y = shot / 2; y < l[2] - l[1]; y += shot) b.push(at(y0 + d * y, 'M'));
        b.push(at(y1, 'ME'), at(y1 + d * (up ? o.overshoot1 : o.overshoot2), 'E'));
        blocks.push(b);
      });
    };
    if (o.pattern === 'corridor') {
      var side = Math.floor(o.corridorW / lane / 2);
      for (var w = -side; w <= side; w++) {
        var L1 = P.map(function (p, i) { var a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)], e = Math.hypot(b[0] - a[0], b[1] - a[1]); return [p[0] + (b[1] - a[1]) / e * w * lane, p[1] - (b[0] - a[0]) / e * w * lane]; });
        if ((w + side) % 2) L1.reverse();
        blocks.push([L1[0].concat('S', 0), L1[0].concat('SM', 0)].concat(L1.slice(1, -1).map(function (p) { return p.concat('C', 0); }), [L1[n - 1].concat('ME', 0), L1[n - 1].concat('E', 0)]));
      }
    } else if (o.pattern === 'spiral') {
      var cx = 0, cy = 0, rad = 0; P.forEach(function (p) { cx += p[0] / n; cy += p[1] / n; }); P.forEach(function (p) { rad = Math.max(rad, Math.hypot(p[0] - cx, p[1] - cy)); });
      var sp = []; for (var r = 0; r * lane < rad && (!o.laps || r < o.laps); r++) P.forEach(function (p) { var f = 1 - r * lane / rad; sp.push([cx + (p[0] - cx) * f, cy + (p[1] - cy) * f, 'C', 0]); });
      sp[0][2] = 'S'; sp[sp.length - 1][2] = 'E'; blocks.push(sp);
    } else { lanes(ang); if (o.pattern === 'cross') lanes(ang + 90); }
    if (!blocks.length) return fail('No lane fits inside this area: lower the lane spacing or turn the angle');
    if (o.split > blocks.length) return fail('Only ' + blocks.length + ' parts possible: the survey has ' + blocks.length + ' lanes');
    var parts = []; for (i = 0; i < o.split; i++) parts.push([].concat.apply([], blocks.slice(Math.round(i * blocks.length / o.split), Math.round((i + 1) * blocks.length / o.split))));
    var ll = function (p) { return [A[0][0] + p[1] / my, A[0][1] + p[0] / mx]; }, T = parts[o.part - 1], items = [], lastP = null, length = 0, gLo = 1e9, gHi = -1e9, on = false, per = o.breakStarts && o.pattern !== 'spiral';
    var cmd = function (k, p1, p2, p3, p4, la) { items.push({ cmd: k, frame: 3, lat: la || 0, lon: 0, alt: 0, p1: p1, p2: p2, p3: p3, p4: p4 || 0 }); };
    var wp = function (p) { var e = ll(p); if (lastP && Math.hypot(lastP[0] - p[0], lastP[1] - p[1]) < .01) return; if (o.headingHold != null) cmd(115, o.headingHold, 0, 0); items.push({ cmd: o.spline && /^S/.test(p[2]) && !o.delay ? 82 : 16, frame: o.frame, lat: e[0], lon: e[1], alt: o.alt, p1: o.delay, p2: 0, p3: 0, p4: 0 }); if (lastP) length += Math.hypot(lastP[0] - p[0], lastP[1] - p[1]); lastP = p; };
    if (o.useSpeed) cmd(178, o.speedType, o.speed, -1);
    T.forEach(function (p) {
      var e = ll(p), g = terrain(e[0], e[1]), t = p[2]; gLo = Math.min(gLo, g); gHi = Math.max(gHi, g);
      if (t === 'M') { if (o.trigger === 'digicam') { wp(p); cmd(203, 1, 0, 0, 0, 1); } else if (o.trigger === 'repeat' && !per) { wp(p); cmd(184, o.repServo, o.repPwm, 1, o.repCycle); } return; }
      if (t !== 'SM' && t !== 'ME') wp(p);
      if (o.trigger === 'dist') { if (per ? t === 'SM' : !on) { wp(p); cmd(206, shot, 0, 1); on = true; } else if (t === 'ME') { wp(p); if (per) cmd(206, 0, 0, 1); } }
      else if ((o.trigger === 'servo' || (o.trigger === 'repeat' && per)) && (t === 'SM' || t === 'ME')) { wp(p); if (o.trigger === 'servo') cmd(183, o.setServo, t === 'SM' ? o.setLow : o.setHigh, 0); else cmd(184, o.repServo, o.repPwm, t === 'SM' ? 999 : 0, o.repCycle); }
    });
    if (o.trigger === 'dist' && !per) cmd(206, 0, 0, 1);
    if (o.useSpeed && o.restoreSpeed > 0) cmd(178, o.speedType, o.restoreSpeed, -1);
    var hi = o.frame === 10 ? o.alt : o.frame === 0 ? o.alt - gHi : m.homeAmsl != null ? m.homeAmsl + o.alt - gHi : null, low = hi == null || o.frame === 10 ? hi : hi + gHi - gLo, acr = o.camForward ? fw : fh, alo = o.camForward ? fh : fw;
    var shots = T.filter(function (p) { return p[2] === 'M'; }), rnd = Math.round;
    return { type: 'planSurvey', id: m.id, ok: true, items: items, track: T.filter(function (p) { return p[2] !== 'M'; }).map(function (p) { return ll(p).concat(p[2]); }), shots: shots.map(function (p) { return ll(p).concat(p[3]); }),
      others: parts.filter(function (p) { return p !== T; }).map(function (t) { return t.filter(function (p) { return p[2] !== 'M'; }).map(ll); }),
      stats: { angle: rnd(ang * 10) / 10, laneM: lane, shotM: shot, footW: fw, footH: fh, gsdCm: c ? c.senh * H / sinT / c.flen / c.imgh * 100 : 0, areaM2: areaM, lengthM: length, lanes: o.pattern === 'spiral' ? rnd(T.length / n) : T.filter(function (p) { return p[2] === 'S'; }).length,
        shots: o.trigger === 'none' ? 0 : shots.length || rnd(length / Math.max(1, shot)), heightM: H, groundMin: rnd(gLo), groundMax: rnd(gHi), aglMin: hi == null ? null : rnd(hi), aglMax: low == null ? null : rnd(low),
        sidelapMin: hi == null || !c ? null : rnd((1 - lane * H / (acr * Math.max(.1, hi))) * 100), overlapMin: hi == null || !c ? null : rnd((1 - shot * H / (alo * Math.max(.1, hi))) * 100), gsdMaxCm: low == null || !c ? null : fh / c.imgh * 100 * low / H, terrainMissing: false } };
  }
  var demoHeld = {};
  function plan(m) {
    if (/^planSurvey/.test(m.type)) return survey(m);
    if (m.type === 'planFleetSurvey') return fleetSurvey(m);
    if (m.type === 'planFleetCheck') return later(100, { type: 'planFleetCheck', id: m.id, conflicts: m.gapSec < 30 && m.routes.length > 1 ? [{ a: m.routes[0].key, b: m.routes[1].key, t: 12, h: 39, v: 0, lat: m.routes[0].home.lat, lon: m.routes[0].home.lon, sec: 8 }] : [], gapOk: m.gapSec < 30 ? 30 : undefined, arrivals: m.routes.map(function (r, i) { return { key: r.key, start: i * m.gapSec, t: 2400 + i * m.gapSec }; }) });
    if (m.type === 'planGet') {
      var v = state().vehicles.filter(function (x) { return x.key === (m.key || active); })[0];
      var data = { type: 'planData', key: v.key, vehicle: v.name, source: m.fromVehicle ? 'vehicle' : 'cache', home: { lat: v.home.lat, lon: v.home.lon, alt: 112 }, items: v.key === '1:1' ? demoMission() : [], defaults: { minClearance: 60, defaultAlt: 120, defaultFrame: 'REL' } };
      if (!m.fromVehicle) return later(50, data);
      for (var i = 0; i <= 5; i++) later(i * 120, { type: 'planProgress', op: 'read', pct: i * 20, text: 'Getting WP ' + i });
      later(700, data);
      later(720, { type: 'planResult', op: 'read', ok: true, text: 'Read ' + data.items.length + ' items from ' + v.name });
    } else if (m.type === 'planProfile') {
      var pr = profile(m); pr.homeTerrain = terrain(m.home.lat, m.home.lon); demoLos(pr, m);
      (m.threats || []).forEach(function (z) {
        var g0 = terrain(z.lat, z.lon);
        pr.profile.forEach(function (p) { if (p.lat != null && seen(z, g0, p.lat, p.lon, p.amsl)) (p.thr = p.thr || []).push(z.id); });
      });
      later(120, pr);
    } else if (m.type === 'planDiff') {
      // 18 Dec in-flight edits: what the vehicle holds (the demo mission on FW-1 until something is written)
      var dv = state().vehicles.filter(function (x) { return x.key === m.key; })[0], held = demoHeld[m.key] || (m.key === '1:1' ? demoMission() : []);
      var same = function (a, b) { return a && b && a.cmd === b.cmd && Math.abs(a.lat - b.lat) < 2e-7 && Math.abs(a.lon - b.lon) < 2e-7 && Math.abs(a.alt - b.alt) < 0.01 && (a.p1 || 0) === (b.p1 || 0); };
      var cur = dv ? dv.wp : 1, d = { type: 'planDiff', id: m.id, key: m.key, ok: true, current: cur, newCurrent: cur, known: !!held.length };
      if (held.length === m.items.length) {
        var ch = []; m.items.forEach(function (it, i) { if (!same(it, held[i])) ch.push(i + 1); });
        var rg = []; ch.forEach(function (i) { var l = rg[rg.length - 1]; if (l && i - l[1] <= 3) l[1] = i; else rg.push([i, i]); });
        d.method = ch.length ? 'Partial' : 'None'; d.ranges = rg; d.sent = rg.reduce(function (a, r) { return a + r[1] - r[0] + 1; }, 0); d.resend = ch.indexOf(cur) >= 0;
        d.why = ch.length + ' items changed, the count is the same';
      } else {
        var f = 0; while (f < m.items.length && same(m.items[f], held[f])) f++;
        d.method = 'HoldAndRewrite'; d.sent = m.items.length + 1; d.ranges = []; d.resend = true; d.newCurrent = Math.max(1, Math.min(cur, m.items.length));
        d.why = (m.items.length > held.length ? 'items inserted' : 'items deleted') + ' from item ' + (f + 1) + ': everything after it is renumbered';
      }
      later(150, d);
    } else if (m.type === 'planWrite') {
      demoHeld[m.key] = JSON.parse(JSON.stringify(m.items));
      var n = m.items.length;
      wrote[m.key] = [[m.home.lat, m.home.lon]].concat(m.items.filter(function (x) { return x.cmd !== 189 && Math.abs(x.lat) > 1e-6 && [16, 17, 18, 19, 21, 22, 31, 82, 84, 85].indexOf(x.cmd) >= 0; }).map(function (x) { return [x.lat, x.lon]; })); routesVer++;
      if (m.fence && m.fence.clear) window.__demoFence = false;
      for (var j = 0; j <= 10; j++) later(j * 90, { type: 'planProgress', op: 'write', pct: j * 10, text: 'Uploading WP ' + Math.round(n * j / 10) });
      later(1000, { type: 'planResult', op: 'write', ok: true, text: 'Mission written to ' + m.key + ': ' + n + ' items' + (m.fence && m.fence.clear ? '; fence removed and switched off (FENCE_ENABLE 0)' : m.fence ? '; fence written (' + m.fence.zones.length + ' zones)' + (m.fence.enable ? '; fence enabled' : '') : '') });
    }
  }
  // ---- SIM (demo: phases only, no vehicles are added)
  var sim = { phase: 'idle', msg: 'Idle', running: false, instances: [] }, simLog = [];
  function simStart(m) {
    var t = 0;
    [['downloading', 'Downloading Ardu' + (m.model === 'rover' ? 'Rover' : /copter|heli/.test(m.model) ? 'Copter' : 'Plane') + ' (' + m.version + ')'],
     ['starting', 'Getting default parameters'], ['connecting', 'Connecting ' + m.count + ' vehicle(s)'], ['running', m.model + ' × ' + m.count + ' running']].forEach(function (ph, k) {
      setTimeout(function () {
        if (k === 3) { wrote = {}; window.__demoFence = false; routesVer++; reply({ type: 'planCleared', keys: ['1:1', '2:1', '3:1'] }); }
        sim = { phase: ph[0], msg: ph[1], running: k >= 2, instances: [] };
        if (k >= 2) for (var i = 0; i < m.count; i++) sim.instances.push({ i: i, sysid: i + 1, port: 5760 + 10 * i, alive: true, lat: m.lat - i * 0.00018, lon: m.lon });
        simLog.push('· ' + ph[1]);
        if (k === 2) for (var j = 0; j < m.count; j++) simLog.push('#' + (j + 1) + ' Starting sketch \'Ardu\'', '#' + (j + 1) + ' bind port 5760 for SERIAL0');
      }, 600 * (k + 1));
    });
  }

  // ---- ACTIONS (demo: the vehicle accepts after 0.7 s; takeoff climbs to the asked altitude)
  function action(m) {
    var o = ovr[m.key] = ovr[m.key] || {};
    setTimeout(function () {
      if (m.act === 'arm') o.armed = true;
      if (m.act === 'disarm') { o.armed = false; o.alt = 0; }
      if (m.act === 'takeoff') { o.mode = 'Guided'; o.alt = m.value; }
      if (m.act === 'goto') { o.mode = 'Guided'; }
      if (m.act === 'orbitRadius' || m.act === 'rtlAlt') { o.settings = Object.assign({}, o.settings || { orbitRadius: 80, orbitRadiusParam: 'WP_LOITER_RAD', rtlAlt: 100, rtlAltParam: 'RTL_ALTITUDE' }); o.settings[m.act] = m.value; }
      if (m.act === 'alt') o.alt = m.value;
      if (m.act === 'setWp') o.wp = m.value;
      if (m.act === 'missionStart') { o.mode = 'Auto'; o.wp = 1; }
      reply({ type: 'actionResult', key: m.key, act: m.act, ok: true });
    }, 700);
  }
  return {
    start: function (f, r) { cb = f; reply = r; f(state()); setInterval(function () { f(state()); }, 250); },
    handle: function (m) {
      if (/^plan/.test(m.type)) return plan(m);
      if (/^zone/.test(m.type)) return zones(m);
      if (/^fleet/.test(m.type)) return fleetMsg(m);
      if (/^(pause|resume|holdPrefs|holdExtend|gotoMask)$/.test(m.type)) return holdMsg(m);
      if (m.type === 'verb') { (m.keys || []).forEach(function (k) { if (m.verb === 'hold') { paused[k] = Date.now(); } if (m.verb === 'continue') delete paused[k]; demoCmd[k] = { label: m.verb.toUpperCase(), t: Date.now() }; }); later(100, { type: 'verbResult', verb: m.verb, sent: (m.keys || []).length, skipped: 0, text: m.verb.toUpperCase() + ': sent to ' + (m.keys || []).join(', ') }); return; }
      if (/^cmdTable/.test(m.type)) { later(50, { type: 'cmdTable', path: 'C:\\Users\\demo\\Documents\\Mission Planner\\OpsGCS\\commands.json', error: null, verbs: [{ id: 'start' }, { id: 'continue' }, { id: 'hold' }, { id: 'goto' }, { id: 'return' }, { id: 'land' }], done: m.type === 'cmdTableReload' ? 'Reloaded commands.json' : null }); return; }
      if (m.type === 'tilesGet' || m.type === 'tilesSet' || m.type === 'tilesPick' || m.type === 'tilesClear') { later(50, { type: 'tilesData', folder: 'D:\\Maps\\HCDI', exists: true, source: 'mbtiles:attica_ortho.mbtiles', cache: true, sources: [{ id: 'dir:esri-img', label: 'esri-img (z/x/y)', kind: 'folder' }, { id: 'mbtiles:attica_ortho.mbtiles', label: 'attica_ortho.mbtiles', kind: 'MBTiles' }], done: m.type === 'tilesPick' ? 'Demo: would open a folder picker' : null }); return; }
      if (/^prefs/.test(m.type) || m.type === 'engScreen') return prefs(m);
      if (/^param/.test(m.type)) return paramsMsg(m);
      if (/^link/.test(m.type)) return linkMsg(m);
      if (/^mission/.test(m.type)) return libMsg(m);
      if (m.type === 'layers') { if (m.camKeys) { camKeys = m.camKeys.slice(); camSig = ''; } if (m.camera != null) { layers.camera = m.camera; if (m.camera) layers.viewshed = false; } if (m.viewshed != null) layers.viewshed = m.viewshed && !layers.camera; if (m.weather != null) layers.weather = m.weather; if (m.source) layers.source = m.source; }
      if (m.type === 'select') active = m.key;
      if (m.type === 'routes') { routesOn = !!m.on; routesVer++; }
      if (m.type === 'liveData') liveOn = !!m.on;
      if (m.type === 'pageAlert') { var n = new Date(); pageAlerts.unshift({ t: n.toISOString().substr(11, 8) + 'Z', veh: m.veh, level: m.level, text: m.text }); pageAlerts = pageAlerts.slice(0, 20); }
      if (m.type === 'terrEscapeCancel') window.__demoEscCancel = true;
      // demo PIN: 1234
      if (m.type === 'engineer') { if (role !== 'ENGINEER') { pinFor = m.for || null; later(30, { type: 'pinAsk', mode: 'enter', for: pinFor, lockSec: 0 }); } return; }
      if (m.type === 'pinTry') {
        if (m.pin !== '1234') return later(80, { type: 'pinResult', ok: false, text: 'Wrong PIN (demo PIN is 1234)' });
        role = 'ENGINEER';
        later(60, { type: 'pinResult', ok: true, text: 'Engineer mode on · locks again after 10 min idle' });
        if (pinFor === 'SIM') later(90, { type: 'engOpen', screen: 'SIM' });
        pinFor = null;
        return;
      }
      if (m.type === 'simStart') simStart(m);
      if (m.type === 'targets') setTimeout(function () {
        reply({ type: 'targetsData', key: m.key, rangeM: 5000, items: [
          { id: 'z1', name: 'MANPADS 1', kind: 'threat', lat: 38.012, lon: 23.62, ground: 140, distM: 2400, los: true, reachM: 5000 },
          { id: 'z2', name: 'Armour 1', kind: 'unit', lat: 38.0, lon: 23.58, ground: 90, distM: 3900, los: false, reachM: 0 }] });
      }, 300);
      if (m.type === 'simStop') { sim = { phase: 'idle', msg: 'Stopped', running: false, instances: [] }; simLog.push('· Stopped'); }
      if (m.type === 'simLogGet') reply({ type: 'simLogAll', lines: ['(demo) simulator console'] });
      if (m.type === 'action') action(m);
      if (cb) cb(state());
    }
  };
})();
