// HCDI GCS · FLY: orbit a point and point the camera.
// - Right-click on the FLY map: Go to here · Orbit here (camera on the centre) · Point camera here · Camera free.
// - Mode bar TARGET: zone objects (threats, units, no-fly centres) within sensor range, with terrain line of
//   sight from the vehicle; ORBIT or CAMERA on each. Orbiting inside a threat's reach is flagged.
// - Mode bar ORBIT (LOITER / CIRCLE): the camera goes to the orbit's centre on the ground.
// The host does the MAVLink (OpsGcsPlugin.Actions.cs: orbit, roi, roiNone, targets).
(function () {
  'use strict';
  var Ops = window.Ops;
  if (!Ops) return;
  var $ = Ops.$, esc = Ops.esc, map = Ops.map, U = Ops.u;
  var menu = $('ctxmenu'), marks = L.layerGroup().addTo(map);

  function veh() { var v = Ops.active(); return v && v.connected ? v : null; }
  function air(v) { return v && v.vclass !== 'Rover' && v.vclass !== 'Other'; }
  function hide() { menu.hidden = true; }
  function show(x, y, html) {
    menu.innerHTML = html;
    menu.hidden = false;
    menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + 'px';
    menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 8) + 'px';
  }
  document.addEventListener('mousedown', function (e) { if (!e.target.closest('#ctxmenu')) hide(); });
  addEventListener('keydown', function (e) { if (e.key === 'Escape') hide(); });

  /** Orbit radius: the ACTIONS ORBIT R field, else the vehicle's present one, else 100 m. */
  function radius(v) {
    var si = parseFloat(Ops.store('opsgcs.act.orbitRadius.si'));
    if (isFinite(si) && si >= 10) return si;
    var now = v.settings && v.settings.orbitRadius;
    return now >= 10 ? now : 100;
  }
  function mark(ll, r) {
    marks.clearLayers();
    L.circleMarker(ll, { radius: 6, color: '#8FD3FF', weight: 2, fillOpacity: .3, interactive: false }).addTo(marks);
    if (r) L.circle(ll, { radius: r, color: '#8FD3FF', weight: 1.5, dashArray: '6 6', fill: false, interactive: false }).addTo(marks);
    setTimeout(function () { marks.clearLayers(); }, 12000);
  }
  function vdet(v) { return esc(v.firmware) + ' · sysid ' + esc(v.sysid) + '<br><span class="muted">Only this vehicle receives the command.</span>'; }
  function dist(v, ll) { return map.distance([v.lat, v.lon], ll); }
  Ops.orbitRadius = function (v) { return radius(v); };
  // through commands.json when the host sends verbs (phase 2/3): the host also runs the terrain check on GO TO / ORBIT
  function sendVerb(v, verb, args, act) {
    if (v.verbs && v.verbs[verb]) Ops.send({ type: 'verb', verb: verb, keys: [v.key], args: args });
    else Ops.send(Object.assign({ type: 'action', key: v.key, act: act }, args));
  }

  // ---------------------------------------------------------------- commands (each behind the 1.5 s hold)
  function orbit(v, ll, name, reachM) {
    var r = radius(v), alt = Math.max(v.vclass === 'Plane' ? 30 : 5, Math.round(v.alt));
    mark(ll, r);
    var facts = [['Centre', (name ? name + ' · ' : '') + ll.lat.toFixed(6) + ', ' + ll.lng.toFixed(6)],
      ['Distance', Ops.fmtDist(dist(v, ll))], ['Radius', U.a(r) + ' (ACTIONS · ORBIT R)'], ['Altitude', U.a(alt) + ' rel (present height)'],
      ['Camera', 'on the centre, on the ground'],
      ['How', v.vclass === 'Plane' ? 'GUIDED to the centre; circles at the radius' : 'GUIDED to the circle edge, face the centre, then CIRCLE']];
    if (reachM > 0 && r < reachM) facts.push(['WARNING', 'Orbit is inside this threat\'s reach (' + U.a(reachM) + ')', 'warning']);
    Ops.confirmHold({
      title: 'Orbit ' + (name || 'this point'), veh: v.name, facts: facts, hold: 'Hold to send ORBIT', vdet: vdet(v),
      onConfirm: function () { if (Ops.orbitSent) Ops.orbitSent(v.key, ll.lat, ll.lng, r); sendVerb(v, 'orbit', { lat: ll.lat, lon: ll.lng, value: r, alt: alt, cam: true }, 'orbit'); },
      onCancel: function () { marks.clearLayers(); }
    });
  }
  function camera(v, ll, name) {
    mark(ll, 0);
    Ops.confirmHold({
      title: 'Point camera at ' + (name || 'this point'), veh: v.name, hold: 'Hold to send CAMERA', vdet: vdet(v),
      facts: [['Point', ll.lat.toFixed(6) + ', ' + ll.lng.toFixed(6) + ' · on the ground'], ['Distance', Ops.fmtDist(dist(v, ll))],
        ['Holds', 'until CAMERA FREE, a new point, or a mission ROI']],
      onConfirm: function () { sendVerb(v, 'lookAt', { lat: ll.lat, lon: ll.lng, name: name || null }, 'roi'); },
      onCancel: function () { marks.clearLayers(); }
    });
  }
  function cameraFree(v) {
    Ops.confirmHold({
      title: 'Camera free', veh: v.name, hold: 'Hold to send CAMERA FREE', vdet: vdet(v),
      facts: [['Effect', 'clears the camera point (DO_SET_ROI_NONE); the gimbal returns to its default']],
      onConfirm: function () { Ops.send({ type: 'action', key: v.key, act: 'roiNone' }); }
    });
  }

  // ---------------------------------------------------------------- right-click on the FLY map
  var ctxLL = null;
  map.on('contextmenu', function (e) {
    if (Ops.screen() !== 'FLY') return;
    var v = veh();
    if (!v) { Ops.toast('Select a connected vehicle first', 2500); return; }
    ctxLL = e.latlng;
    var oe = e.originalEvent;
    show(oe.clientX, oe.clientY,
      '<div class="hd">' + esc(v.name) + ' · ' + Ops.fmtDist(dist(v, e.latlng)) + ' away</div>' +
      '<button class="it" data-a="goto">Go to here<small>GUIDED at the present height</small></button>' +
      (air(v) ? '<button class="it" data-a="orbit">Orbit here<small>radius ' + U.a(radius(v)) + ', camera on the centre</small></button>' : '') +
      '<button class="it" data-a="cam">Point camera here<small>camera on this ground point</small></button>' +
      '<button class="it" data-a="free">Camera free<small>clear the camera point</small></button>');
  });
  menu.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-a]');
    if (!b) return;
    var v = veh(), a = b.dataset.a;
    hide();
    if (!v) return;
    var t = b.dataset.lat ? L.latLng(+b.dataset.lat, +b.dataset.lon) : ctxLL;
    var name = b.dataset.name || null, reach = +(b.dataset.reach || 0);
    if (a === 'goto') gotoHere(v, t);
    if (a === 'orbit') orbit(v, t, name, reach);
    if (a === 'cam') camera(v, t, name);
    if (a === 'free') cameraFree(v);
    if (a === 'gim' && Ops.actionConfirm) Ops.actionConfirm(v.gimLock ? 'gimbalFollow' : 'gimbalLock');
  });
  function gotoHere(v, ll) {
    var alt = v.vclass === 'Rover' ? 0 : Math.max(v.vclass === 'Plane' ? 30 : 5, Math.round(v.alt));
    mark(ll, 0);
    Ops.confirmHold({
      title: 'Go to this point', veh: v.name, hold: 'Hold to send GO TO', vdet: vdet(v),
      facts: [['Target', ll.lat.toFixed(6) + ', ' + ll.lng.toFixed(6)], ['Distance', Ops.fmtDist(dist(v, ll))],
        ['Mode', (v.mode || '?').toUpperCase() + '  →  GUIDED']].concat(v.vclass === 'Rover' ? [] : [['Altitude', U.a(alt) + ' rel (present height)']]),
      onConfirm: function () { sendVerb(v, 'goto', { lat: ll.lat, lon: ll.lng, value: alt }, 'goto'); },
      onCancel: function () { marks.clearLayers(); }
    });
  }

  // ---------------------------------------------------------------- TARGET list (mode bar)
  var tgAt = null;
  function showTargets(b, only) {
    var v = veh();
    if (!v) return;
    var r = b.getBoundingClientRect();
    tgAt = { x: r.left, y: r.top, key: v.key, only: only || null };
    show(r.left, r.top - 60, '<div class="hd">TARGETS · ' + esc(v.name) + '</div><div class="empty">Checking zones in sensor range…</div>');
    Ops.send({ type: 'targets', key: v.key });
  }
  Ops.showTargets = showTargets;   // ORBIT / LOOK AT on the verb bar list the targets beside the map pick
  $('modebar').addEventListener('click', function (e) {
    var b = e.target.closest('#mb-target');
    if (b) showTargets(b, null);
  });
  Ops.on('targetsData', function (m) {
    if (!tgAt || m.key !== tgAt.key || menu.hidden) return;
    var v = veh();
    if (!v) return;
    var items = m.items || [];
    var html = '<div class="hd">TARGETS · ' + esc(v.name) + ' · within ' + Ops.fmtDist(m.rangeM) + (tgAt.only ? ' · or press and hold a map point' : '') + '</div>';
    if (tgAt.only === 'cam') {
      // LOOK AT carries every camera control: heading lock, and freeing the camera from a point
      var gl = !!v.gimLock, cp = Ops.camPointOf && Ops.camPointOf(v.key);
      html += '<div class="camctl"><span class="k">CAMERA</span>' +
        '<button data-a="gim" class="' + (gl ? 'on' : '') + '" title="' + (gl ? 'Camera holds its compass heading while the vehicle turns. Press: turn with the nose' : 'Camera turns with the nose. Press: hold its present compass heading') + '">HEADING LOCK · ' + (gl ? 'ON' : 'OFF') + '</button>' +
        '<button data-a="free"' + (cp ? '' : ' disabled') + ' title="Clear the camera point (DO_SET_ROI_NONE)">CAMERA FREE</button></div>';
    }
    if (!items.length) html += '<div class="empty">No zone objects within sensor range (' + Ops.fmtDist(m.rangeM) + ').</div>';
    items.forEach(function (t) {
      var los = t.los === true ? '<span class="ok">line of sight</span>' : t.los === false ? '<span class="no">masked by terrain</span>' : 'terrain loading';
      var d = ' data-lat="' + t.lat + '" data-lon="' + t.lon + '" data-name="' + esc(t.name) + '" data-reach="' + (t.reachM || 0) + '"';
      html += '<div class="tg"><span><b>' + esc(t.name) + '</b><small>' + esc(t.kind) + ' · ' + Ops.fmtDist(t.distM) + ' · ' + los +
        (t.reachM > 0 ? ' · reach ' + U.a(t.reachM) : '') + '</small></span>' +
        (air(v) && tgAt.only !== 'cam' ? '<button data-a="orbit"' + d + '>ORBIT</button>' : '<span></span>') + (tgAt.only !== 'orbit' ? '<button data-a="cam"' + d + '>LOOK AT</button>' : '<span></span>') + '</div>';
    });
    // keep the menu above the mode bar
    menu.innerHTML = html;
    menu.style.left = Math.min(tgAt.x, innerWidth - menu.offsetWidth - 8) + 'px';
    menu.style.top = Math.max(8, tgAt.y - menu.offsetHeight - 8) + 'px';
  });

  // ---------------------------------------------------------------- circling modes from the mode bar: camera on the centre
  // Plane LOITER (the hold) and Copter CIRCLE circle a point, so the camera is put on it. Hover holds leave it alone.
  Ops.onModeSent = function (label, mode, key) {
    var v = veh();
    if (!v || v.key !== key) return;
    if (!(label === 'CIRCLE' || (label === 'LOITER' && v.vclass === 'Plane' && /^loiter$/i.test(mode)))) return;
    var c = L.latLng(v.lat, v.lon);
    if (/circle/i.test(mode)) {
      // Copter CIRCLE centres CIRCLE_RADIUS ahead of the nose
      var r = (v.settings && v.settings.orbitRadius) || 0, h = (v.hdg || 0) * Math.PI / 180;
      c = L.latLng(v.lat + r * Math.cos(h) / 111195, v.lon + r * Math.sin(h) / (111195 * Math.cos(v.lat * Math.PI / 180)));
    }
    setTimeout(function () { Ops.send({ type: 'action', key: key, act: 'roi', lat: c.lat, lon: c.lng }); }, 800);
  };
})();
