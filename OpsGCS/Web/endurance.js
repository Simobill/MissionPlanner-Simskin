// HCDI GCS · endurance and ETA (decision 14 Dec).
// - Flight time left before the battery reserve, per vehicle. FLY: mAh left (BATT_CAPACITY − used − reserve) at the
//   smoothed current draw; without a capacity, the FLEET role's endurance minutes × battery %. PLAN (plan.js): the
//   FLEET role's endurance minutes and cruise speed.
// - Along the selected vehicle's route: an X where the battery reaches its reserve, the rest of the route painted red,
//   an amber tick at the point of no return (beyond it, home is out of reach with the reserve kept).
// - Vehicles short of endurance get a ring (red: the route needs more than is left; amber: within 20 %), their card an
//   END figure in the same colour, and an alert when they turn red.
// - ETA on every waypoint as a hover label (FLY from now; PLAN from takeoff).
(function () {
  'use strict';
  var Ops = window.Ops;
  if (!Ops) return;
  var esc = Ops.esc, map = Ops.map, U = Ops.u;

  function dist(a, b) {
    var R = 6371000, r = Math.PI / 180, dLa = (b[0] - a[0]) * r, dLo = (b[1] - a[1]) * r;
    var h = Math.sin(dLa / 2) * Math.sin(dLa / 2) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function lerp(a, b, f) { return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; }
  function cruiseOf(v) {
    return (v && v.det && v.det.cruise) || (v && v.perf && v.perf.cruiseMs) || ({ Plane: 20, Copter: 10, Rover: 3 })[v && v.vclass] || 10;
  }
  function reservePct(v) { var r = v && v.perf && v.perf.reservePct; return r >= 0 && r < 90 ? r : 20; }

  // smoothed current per vehicle (about a 12 s time constant at 4 Hz), so a climb does not swing the figure
  var ema = {};
  function remaining(v) {
    if (!v || !v.connected) return null;
    var d = v.det || {}, rp = reservePct(v);
    if (d.battA != null && d.battA >= 0) { var e = ema[v.key]; ema[v.key] = e == null ? d.battA : e + 0.02 * (d.battA - e); }
    var a = ema[v.key];
    if (d.battCap > 0 && d.battUsed != null && a > 0.5) {
      var perSec = a * 1000 / 3600;   // mAh per second
      return { sec: Math.max(0, d.battCap * (1 - rp / 100) - d.battUsed) / perSec, resSec: d.battCap * rp / 100 / perSec, src: 'battery mAh at ' + a.toFixed(1) + ' A' };
    }
    var em = v.perf && v.perf.enduranceMin;
    if (em > 0 && v.battPct >= 0) return { sec: Math.max(0, em * 60 * (v.battPct - rp) / 100), resSec: em * 60 * rp / 100, src: 'FLEET role ' + em + ' min × battery %' };
    return null;
  }

  /**
   * Walks pts ([[lat, lon], …]) at speed (m/s) with usable seconds. Returns times at each point, the X where usable
   * runs out (with the rest of the path), and the point of no return when home is given. leg (PLAN) gives a speed and
   * a wait before departure for each leg, by the index of its end point.
   */
  function walk(pts, speed, usable, home, t0, leg) {
    var t = t0 || 0, d = 0, out = { times: [t], dists: [0], x: null, xi: -1, red: null, pnr: null, total: 0 };
    for (var i = 1; i < pts.length; i++) {
      var len = dist(pts[i - 1], pts[i]), dt = len / (leg ? leg.sp[i] : speed);
      if (leg && leg.dwell[i] > 0) {
        t += leg.dwell[i];
        if (usable != null && !out.x && t > usable) { out.x = pts[i - 1].slice(); out.xi = i; out.red = pts.slice(i - 1); }
      }
      d += len;
      out.dists.push(d);
      if (usable != null && !out.x && t + dt > usable) {
        var f = Math.max(0, (usable - t) / dt);
        out.x = lerp(pts[i - 1], pts[i], f); out.xi = i;
        out.red = [out.x].concat(pts.slice(i));
      }
      // point of no return: the first point from which home cannot be reached before the reserve
      if (usable != null && home && !out.pnr) {
        for (var k = 0; k <= 8; k++) {
          var p = lerp(pts[i - 1], pts[i], k / 8), tp = t + dt * k / 8;
          if (tp + dist(p, home) / speed > usable) { out.pnr = p; break; }
        }
      }
      t += dt;
      out.times.push(t);
    }
    out.total = t;
    return out;
  }

  // ---------------------------------------------------------------- FLY
  var lyr = L.layerGroup().addTo(map), status = {}, last = {}, streak = {}, alerted = {}, sig = '', route = null;
  Ops.enduOf = function (v) { return v && last[v.key] ? last[v.key] : null; };

  function pathFor(v, m) {
    var pts = [[v.lat, v.lon]], seqs = [null];
    if (m && m.items && v.wpCount > 1 && v.wp > 0) {
      m.items.forEach(function (w) { if (w.nav && w.seq > 0 && w.seq >= v.wp && (w.lat || w.lon)) { pts.push([w.lat, w.lon]); seqs.push(w.seq); } });
    }
    if (v.home) { pts.push([v.home.lat, v.home.lon]); seqs.push('home'); }
    return { pts: pts, seqs: seqs };
  }

  function redraw(v, w, sp) {
    var s = v ? v.key + '|' + (w && w.x ? w.x.map(function (n) { return n.toFixed(4); }).join(',') : '-') + '|' + (w && w.pnr ? w.pnr.map(function (n) { return n.toFixed(4); }).join(',') : '-') : '';
    if (s === sig) return;
    sig = s;
    lyr.clearLayers();
    if (!v || !w) return;
    if (w.red && w.red.length > 1) L.polyline(w.red, { color: '#E5484D', weight: 5, opacity: .9, dashArray: '10 8', interactive: false }).addTo(lyr);
    if (w.pnr) L.marker(w.pnr, { interactive: true, keyboard: false, icon: L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="pnrmk" aria-hidden="true"></div>' }) })
      .bindTooltip('Point of no return: beyond here ' + esc(v.name) + ' cannot get home before the battery reserve', { direction: 'top', className: 'ptip bad' }).addTo(lyr);
    if (w.x) L.marker(w.x, { interactive: true, keyboard: false, zIndexOffset: 800, icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13], html: '<div class="endx">✕</div>' }) })
      .bindTooltip(esc(v.name) + ': battery reaches its reserve here at ' + U.s(sp, 0) + '. The red part of the route is beyond it', { direction: 'top', className: 'ptip bad' }).addTo(lyr);
  }

  Ops.onState(function (s) {
    var act = Ops.active(), m = s.mission;
    route = null;
    (s.vehicles || []).forEach(function (v) {
      var r = remaining(v);
      if (!r || !v.armed) { delete last[v.key]; streak[v.key] = 0; return; }
      var sp = v.gs > 3 ? v.gs : cruiseOf(v), need, w = null;
      if (act && v.key === act.key && v.hasPos) {
        var p = pathFor(v, m);
        w = walk(p.pts, sp, r.sec, v.home ? [v.home.lat, v.home.lon] : null, 0);
        need = w.total;
        route = { key: v.key, w: w, seqs: p.seqs, sp: sp, r: r, v: v };
      } else need = v.distHome / sp;
      var st = need > r.sec ? 'red' : need > 0.8 * r.sec ? 'amber' : 'ok';
      last[v.key] = { sec: r.sec, status: st, src: r.src, need: need };
      // alert once it has held for 3 s (12 ticks), and again only after it recovers
      streak[v.key] = st === 'red' ? (streak[v.key] || 0) + 1 : 0;
      if (streak[v.key] === 12 && !alerted[v.key]) {
        alerted[v.key] = true;
        Ops.send({ type: 'pageAlert', veh: v.name, level: 3, text: 'ENDURANCE: ' + Ops.fmtDur(r.sec) + ' left before the battery reserve, the ' + (route && route.key === v.key ? 'route and return need ' : 'way home needs ') + Ops.fmtDur(need) + (route && route.key === v.key && w.x ? '. X on the route marks where it runs out' : '') });
      }
      if (st === 'ok' && alerted[v.key]) { alerted[v.key] = false; Ops.send({ type: 'pageAlert', veh: v.name, level: 1, text: 'Endurance back within limits' }); }
    });
    redraw(route ? route.v : null, route ? route.w : null, route ? route.sp : 0);
  });

  /** FLY hover label on a waypoint: ETA from now along the remaining route, distance, battery at arrival. */
  Ops.etaFor = function (seq) {
    var v = Ops.active();
    if (!v) return 'WP ' + seq;
    if (v.wp > 0 && seq < v.wp) return '<b>WP ' + seq + '</b> · passed';
    var p = pathFor(v, (Ops.state() || {}).mission), sp = v.gs > 3 ? v.gs : cruiseOf(v), r = last[v.key];
    var i = p.seqs.indexOf(seq);
    if (i < 0) return '<b>WP ' + seq + '</b>';
    var w = walk(p.pts, sp, null, null, 0), t = w.times[i], dsum = t * sp;
    var at = new Date(Date.now() + t * 1000), hh = function (n) { return (n < 10 ? '0' : '') + n; };
    var txt = '<b>WP ' + seq + '</b> · ETA ' + hh(at.getUTCHours()) + ':' + hh(at.getUTCMinutes()) + ':' + hh(at.getUTCSeconds()) + 'Z (+' + Ops.fmtDur(t) + ')' +
      ' · ' + Ops.fmtDist(dsum) + ' at ' + U.s(sp, 0);
    if (r && v.battPct >= 0 && r.sec > 0) {
      var rp = reservePct(v), pct = Math.round(v.battPct - (v.battPct - rp) * Math.min(t, r.sec * 2) / r.sec);
      txt += ' · battery ≈ ' + pct + ' %' + (t > r.sec ? ' <span class="bad">past the reserve</span>' : '');
    }
    return txt;
  };

  Ops.endu = { walk: walk, dist: dist, cruiseOf: cruiseOf, reservePct: reservePct, remaining: remaining };
})();
